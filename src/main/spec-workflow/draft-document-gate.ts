import {bootstrapTaskIssues, formalBootstrap} from './initial-verification.ts';
import {extractAtoms, sourceMapRepair} from './requirement-trace.ts';
import {
  backgroundPlanIssues,
  compactCardIssues,
  compactPlanIssues,
} from './compact-acceptance.ts';
import {draftScope} from './acceptance-draft.ts';
import type {SessionJournalEntry} from '../../shared/session-journal-types.ts';
import {sourceMessages} from './user-input.ts';
import {findingFile} from './review-scope.ts';
import {
  parseDocFrontmatter,
  testEnvironmentIssue,
} from './doc-consistency-gate.ts';
import {
  taskOwnership,
  taskDispatchErrors,
  taskPlanErrors,
  taskCardUpdates,
  taskCardDigest,
} from './task-plan.ts';
import {sha256Canonical, sha256Text} from '../core/canonical-json.ts';
import {
  reviewDocuments,
  currentSpecificationApproved,
  listChangePackageFiles,
} from './change-package-documents.ts';
import {readFileSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {
  parseTasksMarkdown,
  taskCardFile,
} from '../orchestration/spec-task-graph.ts';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import {
  extractFrontmatterMap,
  validateOpenSpecDocumentContent,
} from './openspec-write-guard.ts';

export function isDraftDocumentPath(changeId: string, path: string) {
  const prefix = 'docs/changes/' + changeId + '/';
  return (
    path.startsWith(prefix) &&
    /^(?:(?:proposal|prd|design|tasks|test)\.md|specs\/[a-zA-Z0-9_-]+\/spec\.md|tasks\/T(?!.*\.\.)[a-zA-Z0-9_.-]+\.md)$/.test(
      path.slice(prefix.length),
    )
  );
}
export function draftDocumentWorkflow<
  W extends Pick<
    RequirementSpecWorkflow,
    'id' | 'changeId' | 'status' | 'freezeManifest'
  >,
>(workflows: readonly W[], paths: readonly string[]) {
  if (!paths.length) return undefined;
  return workflows.find(
    workflow =>
      !workflow.freezeManifest &&
      ['drafting', 'changes_requested'].includes(workflow.status) &&
      paths.every(path => isDraftDocumentPath(workflow.changeId, path)),
  );
}

type ReviewHistory = readonly (Pick<
  RequirementSpecWorkflow['reviewRounds'][number],
  | 'reviewStage'
  | 'outcome'
  | 'documentDigest'
  | 'specDigest'
  | 'round'
  | 'requirementDigest'
  | 'panelComplete'
> & {
  baseline?: readonly {file: string; content: string}[];
  diagnostics?: {closed: number; changed: readonly string[]; stalled: boolean};
})[];

const REVIEW_DIAGNOSTIC_THRESHOLD = 2;
const MAX_RECOVERY_SNAPSHOTS = 8;

function revisionCount(value: string) {
  if (value === '两') return 2;
  const digit = '零一二三四五六七八九十'.indexOf(value);
  return digit < 0 ? Number(value) : digit;
}

export function reviewContent(baseline: ReviewHistory[number]['baseline']) {
  if (!baseline?.length) return;
  return sha256Canonical(
    baseline.map(({file, content}) => [
      file,
      content
        .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
        .replace(/\b(?:CRIT-R\d+-\d+|ANN-[\da-f]+)\b/gi, '')
        .replace(/[。，；、！？]/gu, '')
        .replace(/[.!?]+(?=\s|$)|\s/gu, ''),
    ]),
  );
}

function rejectionHistory(rounds: ReviewHistory) {
  const last = rounds.at(-1);
  if (last?.outcome !== 'changes_requested') return {repairs: 0, fresh: false};
  const rejected = new Set<string | number>();
  const key = (r: ReviewHistory[number]) =>
    r.reviewStage === 'spec'
      ? (r.specDigest ?? r.documentDigest)
      : r.documentDigest;
  const current = key(last);
  let fresh = !!current;
  for (let i = rounds.length - 1; i >= 0; i--) {
    const r = rounds[i]!;
    if (r.requirementDigest !== last.requirementDigest) break;
    if (r.reviewStage !== last.reviewStage || r.outcome === 'partial') continue;
    if (
      i < rounds.length - 1 &&
      r.outcome === 'changes_requested' &&
      key(r) === current
    )
      fresh = false;
    if (r.panelComplete === false) continue;
    if (r.outcome === 'approved') break;
    rejected.add(key(r) ?? r.round);
  }
  return {repairs: Math.max(0, rejected.size - 1), fresh};
}

export function reviewRepairCount(rounds: ReviewHistory) {
  return rejectionHistory(rounds).repairs;
}

export function reviewNeedsDiagnosis(rounds: ReviewHistory) {
  return reviewRepairCount(rounds) >= REVIEW_DIAGNOSTIC_THRESHOLD;
}

export function newDraftRejection(rounds: ReviewHistory) {
  const {fresh, repairs} = rejectionHistory(rounds);
  if (!fresh) return false;
  const last = rounds.at(-1)!;
  const history = rounds.filter(
    r =>
      r.reviewStage === last.reviewStage && r.outcome === 'changes_requested',
  );
  const key = reviewContent(last.baseline);
  if (key && history.slice(0, -1).some(r => reviewContent(r.baseline) === key))
    return false;
  if (repairs < REVIEW_DIAGNOSTIC_THRESHOLD) return true;
  const evidence = last.diagnostics;
  if (
    !key ||
    !evidence ||
    !last.panelComplete ||
    !evidence.changed.length ||
    evidence.stalled
  )
    return false;
  // One changed approach after a failed fix. Further work needs an independent closure.
  return evidence.closed > 0 || (history.at(-2)?.diagnostics?.closed ?? 0) > 0;
}

export function reviewHold(workflow: RequirementSpecWorkflow) {
  const last = workflow.reviewRounds.at(-1);
  if (!last || last.outcome !== 'changes_requested' || workflow.freezeManifest)
    return;
  const history = workflow.reviewRounds.filter(
    r =>
      r.reviewStage === last.reviewStage && r.outcome === 'changes_requested',
  );
  const limits = sourceMessages(workflow).flatMap(({text}) =>
    Array.from(
      text.matchAll(
        /修订(?:次数)?(?:最多|不得超过|上限(?:为)?)\s*(\d+|[零一二两三四五六七八九十])\s*(?:次|轮)|(?:最多|至多)\s*(?:自动)?修订\s*(\d+|[零一二两三四五六七八九十])\s*(?:次|轮)|(?:最多|至多)\s*(\d+|[零一二两三四五六七八九十])\s*(?:次|轮)(?:自动)?修订|(?:at most|max(?:imum)?(?: of)?)\s*(\d+)\s+(?:review )?revisions?\b/gi,
      ),
      m => ({
        limit: revisionCount((m[1] ?? m[2] ?? m[3] ?? m[4])!),
        perStage:
          /(?:每(?:个)?阶段|各阶段|per stage)\s*(?:自动)?$/i.test(
            text.slice(0, m.index),
          ) || /^\s*per stage\b/i.test(text.slice(m.index! + m[0].length)),
      }),
    ),
  );
  if (limits.length) {
    const previous = new Map<
      RequirementSpecWorkflow['reviewRounds'][number]['reviewStage'],
      RequirementSpecWorkflow['reviewRounds'][number]
    >();
    let total = 0,
      stage = 0;
    for (const round of workflow.reviewRounds) {
      const prior = previous.get(round.reviewStage);
      if (
        prior?.outcome === 'changes_requested' &&
        (prior.documentDigest !== round.documentDigest ||
          prior.acceptanceDigest !== round.acceptanceDigest ||
          !prior.documentDigest)
      ) {
        total++;
        if (round.reviewStage === last.reviewStage) stage++;
      }
      if (
        round.outcome !== 'partial' ||
        prior?.documentDigest !== round.documentDigest
      )
        previous.set(round.reviewStage, round);
    }
    if (limits.some(({perStage, limit}) => (perStage ? stage : total) >= limit))
      return 'explicit_limit';
  }
  if (history.length >= MAX_RECOVERY_SNAPSHOTS) return 'recovery_window';
  if (!reviewNeedsDiagnosis(workflow.reviewRounds)) return;
  if (!newDraftRejection(workflow.reviewRounds)) return 'no_progress';
  const open = workflow.critiqueFindings.filter(
    f => f.status === 'open' && f.severity === 'blocking',
  );
  if (
    !open.length ||
    open.some(
      f =>
        !f.annotationId ||
        /\bVETO\b/i.test(f.summary) ||
        (!f.contract &&
          !last.diagnostics?.invalid.includes(
            f.authorBotId + ':contract:' + f.id,
          )),
    )
  )
    return 'missing_evidence';

  return;
}

export function reviewResumePoint(
  workflow: RequirementSpecWorkflow,
  entries: readonly Pick<
    SessionJournalEntry,
    'kind' | 'status' | 'payload' | 'createdAt' | 'updatedAt'
  >[],
) {
  const round = workflow.reviewRounds.at(-1);
  if (
    !round?.panelComplete ||
    !round.documentDigest ||
    workflow.freezeManifest ||
    workflow.pendingReview ||
    workflow.pendingAnnotationFreeze ||
    workflow.handedOffTaskIds.length ||
    workflow.openQuestions.some(q => q.status === 'open' && q.requiresHuman) ||
    (round.outcome !== 'approved' && round.outcome !== 'changes_requested') ||
    reviewHold(workflow)
  )
    return;
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i]!;
    if (item.kind === 'native_prompt' || item.kind === 'decision_prompt')
      return;
    if (item.kind !== 'tool_call') continue;
    if (item.status !== 'completed') return;
    if (item.payload.tool === 'review_read_file') continue;
    const input = item.payload.input as
      {action?: string; workflowId?: string; reviewStage?: string} | undefined;
    if (
      item.payload.tool !== 'spec_workflow_run' ||
      input?.action !== 'review' ||
      input.workflowId !== workflow.id ||
      (input.reviewStage && input.reviewStage !== round.reviewStage) ||
      round.startedAt < item.createdAt ||
      round.completedAt > item.updatedAt ||
      sha256Canonical(reviewDocuments(workflow)) !== round.documentDigest
    )
      return;
    return round;
  }
}

export function draftInputs(workflow: RequirementSpecWorkflow, target: string) {
  const prefix = 'docs/changes/' + workflow.changeId + '/';
  const rel = target.slice(prefix.length);
  if (rel === 'proposal.md') return [];
  return reviewDocuments(
    workflow,
    file => {
      const name = file.slice(prefix.length);
      if (file === target) return false;
      if (name === 'test.md')
        return (
          !!workflow.acceptancePlan &&
          (rel === 'tasks.md' || rel.startsWith('tasks/'))
        );
      if (rel === 'test.md') return true;
      if (name.startsWith('tasks/')) return false;
      if (name === 'tasks.md') return rel.startsWith('tasks/');
      if (rel === 'prd.md') return name === 'proposal.md';
      if (rel === 'design.md')
        return (
          ['proposal.md', 'prd.md', 'spec.md'].includes(name) ||
          name.startsWith('specs/')
        );
      return true;
    },
    {trimForTaskStage: rel === 'test.md'},
  );
}

function reviewedTemplates(workflow: RequirementSpecWorkflow, prefix: string) {
  const templates = new Map<string, string[]>();
  const plans = new Set<string>();
  for (const round of workflow.reviewRounds) {
    const plan = round.baseline?.find(d => d.file === prefix + 'tasks.md');
    if (!plan || plans.has(plan.content)) continue;
    plans.add(plan.content);
    for (const card of taskCardUpdates(plan.content, workflow.changeId)) {
      const versions = templates.get(card.file) ?? [];
      versions.push(card.content);
      templates.set(card.file, versions);
    }
  }
  return templates;
}

export function cardCompilation(workflow: RequirementSpecWorkflow) {
  if (
    !draftScope(workflow) ||
    workflow.pendingReview ||
    workflow.pendingAnnotationFreeze
  )
    return;
  const prefix = 'docs/changes/' + workflow.changeId + '/';
  const existing = listChangePackageFiles(
    workflow.workspacePath,
    workflow.changeId,
  ).map(file => file.slice(prefix.length));
  if (!existing.includes('tasks.md') || !currentSpecificationApproved(workflow))
    return;
  const [plan] = reviewDocuments(
    workflow,
    file => file === prefix + 'tasks.md',
  );
  if (!plan) return;
  const known = new Set(existing);
  let templates: ReturnType<typeof reviewedTemplates> | undefined;
  const cards = taskCardUpdates(plan.content, workflow.changeId, file => {
    if (!known.has(file)) return;
    const path = prefix + file;
    const content = readFileSync(join(workflow.workspacePath, path), 'utf8');
    const saved = workflow.derivedTaskCards?.[path];
    const generated =
      saved === taskCardDigest(content) || saved === sha256Text(content);
    if (!generated) templates ??= reviewedTemplates(workflow, prefix);
    return {content, generated, previousTemplates: templates?.get(file)};
  });
  if (!cards.length) return;
  const inputs = cards.map(c => [c.file, c.previous ?? null]);
  return {cards, digest: sha256Canonical([plan, inputs])};
}

export function currentCardCompilation(
  workflow: RequirementSpecWorkflow,
  digest: unknown,
  decision?: 'pending' | 'pause' | 'repair-once',
) {
  if (
    typeof digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(digest) ||
    decision === 'pending' ||
    decision === 'pause' ||
    reviewHold(workflow) === 'explicit_limit' ||
    (reviewHold(workflow) &&
      workflow.reviewRounds.at(-1)?.chiefDecision?.verdict !== 'repair' &&
      decision !== 'repair-once')
  )
    return false;
  return cardCompilation(workflow)?.digest === digest;
}

function draftTaskCoverage(
  workflow: RequirementSpecWorkflow | undefined,
  tasks: ReturnType<typeof parseTasksMarkdown>['tasks'],
) {
  if (!workflow?.userInput || !tasks.length) return [];
  const assigned = new Set(
    tasks.flatMap(t => (!t.parentId || t.specFile ? t.reqIds : [])),
  );
  const missing = workflow.requirements
    .map(r => r.reqId)
    .filter(id => !assigned.has(id));
  return missing.length
    ? [
        'MISSING_TASK_LINK Unassigned requirements: ' +
          missing.join(', ') +
          '. Complete the implementation plan before QA. Preserve existing tasks. Give each uncovered deliverable actual owned files, dependencies and executable verification. Adding labels alone cannot supply missing behavior.',
      ]
    : [];
}

function draftTaskPlan(workflow: RequirementSpecWorkflow) {
  const path = join(
    workflow.workspacePath,
    'docs',
    'changes',
    workflow.changeId,
    'tasks.md',
  );
  const markdown = readFileSync(path, 'utf8');
  const parsed = parseTasksMarkdown(markdown, workflow.changeId);
  const issues = taskDispatchErrors(parsed);
  issues.push(...draftTaskCoverage(workflow, parsed.tasks));
  if (formalBootstrap(workflow))
    issues.push(...bootstrapTaskIssues(markdown, parsed.tasks, true));
  if (workflow.triage?.tier === 'T1')
    issues.push(...compactPlanIssues(markdown, parsed.tasks));
  return {tasks: parsed.tasks, issues, markdown};
}

export function nextDraftDocument(workflow: RequirementSpecWorkflow) {
  const prefix = 'docs/changes/' + workflow.changeId + '/';
  const files = listChangePackageFiles(
    workflow.workspacePath,
    workflow.changeId,
  ).map(path => path.slice(prefix.length));
  if (!files.includes('proposal.md'))
    return {botId: 'pm-analyst', file: 'proposal.md'};
  if (!files.includes('prd.md')) return {botId: 'pm-analyst', file: 'prd.md'};
  if (workflow.userInput) {
    const [prd] = reviewDocuments(workflow, file => file === prefix + 'prd.md');
    const result = extractAtoms(workflow, prd!.content);
    if (result.issues.length)
      return {
        botId: 'pm-analyst',
        file: 'prd.md',
        issues: result.issues
          .slice(0, 12)
          .map(i => [i.code, i.source, i.detail].join(' ')),
      };
  }
  if (workflow.triage?.requiresDesignDoc && !files.includes('design.md'))
    return {botId: 'architect-lead', file: 'design.md'};
  const needSpec = workflow.modules.find(
    name => !files.includes('specs/' + name + '/spec.md'),
  );
  if (
    needSpec ||
    !files.some(path => path === 'spec.md' || path.endsWith('/spec.md'))
  ) {
    return {
      botId: 'architect-lead',
      file: 'specs/' + (needSpec || workflow.changeId) + '/spec.md',
    };
  }
  if (!currentSpecificationApproved(workflow))
    return {reviewStage: 'spec'} as const;
  if (!files.includes('tasks.md'))
    return {botId: 'architect-lead', file: 'tasks.md'};
  const {tasks, issues, markdown} = draftTaskPlan(workflow);
  if (issues.length)
    return {
      botId: 'architect-lead',
      file: 'tasks.md',
      issues: issues.slice(0, 8),
    };
  for (const task of tasks) {
    if (task.checked || (task.parentId && !task.specFile)) continue;
    const file = taskCardFile(task.id, task.specFile);
    if (!files.includes(file)) return {botId: 'architect-lead', file};
    if (workflow.triage?.tier === 'T1') {
      const card = readFileSync(
        join(workflow.workspacePath, prefix, file),
        'utf8',
      );
      const corrections = compactCardIssues(markdown, task, card);
      if (corrections.length)
        return {botId: 'architect-lead', file, issues: corrections};
    }
  }
  if (!files.includes('test.md'))
    return {botId: 'qa-visual-verifier', file: 'test.md'};
  const environment = workflow.consistencyReport?.issues.find(
    issue => issue.code === 'WEAK_TEST_ENV' && issue.file === 'test.md',
  );
  if (environment)
    return {
      botId: 'qa-visual-verifier',
      file: 'test.md',
      issues: [environment.fixHint],
    };
  return {reviewStage: 'tasks_and_test'} as const;
}

export function draftDocumentAuthor(relative: string) {
  if (/^(?:proposal|prd)\.md$/.test(relative)) return 'pm-analyst';
  if (relative === 'test.md') return 'qa-visual-verifier';
  if (
    /^(?:design|tasks|specs\/[\w-]+\/spec|tasks\/[\w.-]+)\.md$/.test(relative)
  )
    return 'architect-lead';
  return undefined;
}

export function pendingTaskRevision(
  workflow: RequirementSpecWorkflow,
  target: string,
) {
  const last = workflow.reviewRounds.at(-1);
  if (
    workflow.status !== 'changes_requested' ||
    last?.reviewStage !== 'tasks_and_test' ||
    last.outcome !== 'changes_requested'
  )
    return;
  const prefix = 'docs/changes/' + workflow.changeId + '/';
  const qa = target === prefix + 'test.md';
  if (!qa && !target.startsWith(prefix + 'tasks/')) return;
  for (const f of workflow.critiqueFindings) {
    if (f.severity !== 'blocking' || f.status !== 'open' || f.resolution)
      continue;
    const file = findingFile(workflow.changeId, f);
    if (last.authorEdits?.[file]) continue;
    if (
      file === prefix + 'tasks.md' ||
      (qa && file.startsWith(prefix + 'tasks/'))
    )
      return file;
  }
}

export function draftAuthorScope(
  workflow: RequirementSpecWorkflow,
  bot: unknown,
  files: readonly string[],
) {
  if (files.length !== 1 || !draftDocumentWorkflow([workflow], files))
    return false;
  const last = workflow.reviewRounds?.at(-1);
  if (last && reviewHold(workflow) === 'explicit_limit') return false;
  if (
    workflow.status === 'changes_requested' &&
    last?.chiefDecision?.verdict === 'repair' &&
    last.authorEdits?.[files[0]!]
  )
    return false;
  const prefix = 'docs/changes/' + workflow.changeId + '/';
  const path = files[0]!.slice(prefix.length);
  const existing = listChangePackageFiles(
    workflow.workspacePath,
    workflow.changeId,
  );
  const has = (file: string) => existing.includes(prefix + file);
  if (path === 'proposal.md') return bot === 'pm-analyst';
  if (!has('proposal.md')) return false;
  if (path === 'prd.md') return bot === 'pm-analyst';
  if (!has('prd.md')) return false;
  if (path === 'design.md') return bot === 'architect-lead';
  if (workflow.triage?.requiresDesignDoc && !has('design.md')) return false;
  if (path.startsWith('specs/')) return bot === 'architect-lead';
  if (pendingTaskRevision(workflow, files[0]!)) return false;
  if (
    !existing.some(file => file.endsWith('/spec.md')) ||
    !currentSpecificationApproved(workflow)
  )
    return false;
  if (path === 'test.md') {
    const next = nextDraftDocument(workflow);
    return (
      bot === 'qa-visual-verifier' &&
      (next.file === 'test.md' || next.reviewStage === 'tasks_and_test')
    );
  }
  if (bot !== 'architect-lead' && bot !== 'pm-analyst') return false;
  return (
    path === 'tasks.md' ||
    (path.startsWith('tasks/') &&
      has('tasks.md') &&
      !draftTaskPlan(workflow).issues.length)
  );
}

export function normalizeDraftHeader(
  text: string,
  file?: string,
  newDocument = false,
): string {
  const match = /^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(text);
  if (!match) return text;
  const keys = new Set<string>();
  let dependencyList = false;
  for (const line of match[2]!.split(/\r?\n/)) {
    if (!line.trim() || (dependencyList && /^\s+-\s+\S/.test(line))) continue;
    const field =
      /^\s*(id|project|description|type|version|status|owner|depends_on|updated_at):\s*(.*)$/.exec(
        line,
      );
    if (!field || keys.has(field[1]!)) return text;
    dependencyList = field[1] === 'depends_on' && !field[2];
    // Nested maps and block scalars need a real author's revision.
    if (!dependencyList && (!field[2] || /^[|>]/.test(field[2]))) return text;
    keys.add(field[1]!);
  }
  let header = match[2]!.replace(/^[ \t]+(?=[a-z_]+:)/gm, '');
  const root = file?.match(/^docs\/changes\/[\w-]+\//)?.[0];
  if (root && file) {
    const relative = file.slice(root.length);
    const changeId = root.split('/')[2]!;
    if (
      newDocument &&
      /^(?:prd|design|tasks|test|specs\/[\w-]+\/spec)\.md$/.test(relative)
    ) {
      const suffix = relative
        .slice(0, -3)
        .replace(/^specs\//, '')
        .replaceAll('/', '-');
      header = header.replace(/^id:[ \t]*([\w-]+)[ \t]*$/m, (line, id) =>
        id === changeId ? 'id: ' + changeId + '-' + suffix : line,
      );
    }
    const modular = /^specs\/[\w-]+\/spec\.md$/.test(file.slice(root.length));
    header = header.replace(/^depends_on:\s*\[[^\r\n]*\]$/gm, list =>
      list.replace(
        /([[,][ \t]*['"]?)(\.\.\/\.\.\/|docs\/changes\/[\w-]+\/)(?=(?:proposal|prd|design)\.md(?:@\d+\.\d+\.\d+)?['"]?\s*[,\]])/g,
        (match, start, prefix) =>
          prefix === root || (modular && prefix === '../../') ? start : match,
      ),
    );
  }
  return match[1] + header + match[3] + text.slice(match[0].length);
}

export function draftCorrection(
  workflow: RequirementSpecWorkflow,
  file: string,
  content: string,
  errors: readonly string[],
  previous?: readonly string[],
) {
  if (!errors.length || !draftDocumentWorkflow([workflow], [file])) return;
  const prefix = file + ' · ';
  const codes = (items: readonly string[]) => {
    const result = new Set<string>();
    for (const s of items) {
      const detail = s.startsWith(prefix) ? s.slice(prefix.length) : s;
      if (file.endsWith('/test.md') && detail.startsWith('{')) {
        try {
          const diagnostic = JSON.parse(detail);
          if (
            diagnostic.recoverable !== true ||
            typeof diagnostic.errorCode !== 'string' ||
            !/^[A-Z][A-Z_]+$/.test(diagnostic.errorCode)
          )
            return;
          result.add(diagnostic.errorCode);
        } catch {
          return;
        }
      } else {
        result.add(/^([A-Z][A-Z_]+)(?:\s|$)/.exec(detail)?.[1] ?? 'DOCUMENT');
      }
    }
    return result;
  };
  const current = codes(errors);
  if (!current || current.has('SOURCE_CONFLICT')) return;
  if (previous) {
    // A second correction needs evidence that the preceding failure cleared.
    const prior = codes(previous);
    if (!prior || [...current].some(code => prior.has(code))) return;
  }
  const sourceMap =
    file.endsWith('/prd.md') && workflow.userInput
      ? sourceMapRepair(workflow, content)
      : undefined;
  if (sourceMap?.needsDecision) return;
  return {
    workflowId: workflow.id,
    file,
    sourceDigest: workflow.userInput?.digest,
    issues: [...current],
    instruction:
      'Correct the reported defects in this file only. Keep valid content and upstream contracts intact. Do not invent a decision. The host will validate the full replacement against the original inputs before publication.',
    sourceMap,
  };
}

export function checkDraftDocument(
  path: string,
  text: string,
  sourcePaths?: readonly string[],
  workflow?: RequirementSpecWorkflow,
) {
  const type = draftDocumentType(path);
  const errors = [...validateOpenSpecDocumentContent(text, type).errors];
  const status = extractFrontmatterMap(text)?.fields.status;
  if (
    !workflow?.freezeManifest &&
    (type === 'test' || path.endsWith('/tasks.md') || path.includes('/tasks/'))
  )
    errors.push(...backgroundPlanIssues(path, text));
  if (type === 'test') {
    const issue = testEnvironmentIssue(path, parseDocFrontmatter(text).body);
    if (issue) errors.push(issue.code + ' · ' + issue.fixHint);
  }
  if (path.includes('/tasks/') && formalBootstrap(workflow)) {
    for (const [, meta] of text.matchAll(
      /^\s*<!--\s*(id:[^\r\n]*?)\s*-->[ \t]*$/gm,
    )) {
      if (
        /\sowner:(?!core-builder(?:\s|$))|\sverifier:(?!qa-visual-verifier(?:\s|$))/.test(
          meta!,
        )
      )
        errors.push(
          taskOwnership +
            ' Omit duplicate task row metadata from individual cards.',
        );
    }
  }
  if (path.endsWith('/tasks.md')) {
    const parsed = parseTasksMarkdown(text, basename(dirname(path)));
    const last = workflow?.reviewRounds.at(-1);
    if (
      workflow?.status === 'changes_requested' &&
      last?.reviewStage === 'tasks_and_test' &&
      last.outcome === 'changes_requested' &&
      formalBootstrap(workflow)
    ) {
      const original = last.baseline?.find(d => d.file === path);
      if (original) {
        const prior = parseTasksMarkdown(original.content, workflow.changeId);
        const retained = new Set(parsed.tasks.map(t => t.id));
        const missing = prior.tasks.filter(t => !retained.has(t.id));
        if (!prior.errors.length && missing.length)
          errors.push(
            '修订遗漏了已评审任务 ' +
              missing.map(t => t.id).join('、') +
              '。请基于完整清单定向修改，保留其余任务及依赖关系。',
          );
      }
    }
    if (workflow?.triage?.tier === 'T1')
      errors.push(...compactPlanIssues(text, parsed.tasks));
    errors.push(
      ...draftTaskCoverage(workflow, parsed.tasks),
      ...taskPlanErrors(
        parsed,
        sourcePaths,
        formalBootstrap(workflow) ? {markdown: text, formal: true} : undefined,
      ),
    );
  }
  const failures = [
    ...errors,
    ...(status && status !== 'draft' ? ['草稿写入要求 status: draft。'] : []),
  ].map(message => path + ' · ' + message);
  if (workflow?.userInput && type === 'prd')
    failures.push(
      ...extractAtoms(workflow, text)
        .issues.slice(0, 12)
        .map(i => [i.code, i.source, i.detail].join(' ')),
    );
  return failures;
}

export function draftDocumentType(path: string) {
  return path.includes('/tasks/')
    ? 'tasks'
    : path.split('/').at(-1)?.replace(/\.md$/, '');
}
