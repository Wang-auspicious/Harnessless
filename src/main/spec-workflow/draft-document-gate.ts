import {
  bootstrapRequirements,
  bootstrapTaskIssues,
  formalBootstrap,
  scriptContract,
} from './initial-verification.ts';
import {
  draftSourceIssues,
  extractAtoms,
  sourceMapRepair,
} from './requirement-trace.ts';
import {
  backgroundPlanIssues,
  compactCardIssues,
  compactPlanIssues,
} from './compact-acceptance.ts';
import {draftScope} from './acceptance-draft.ts';
import {
  blockingAnnotation,
  pendingAnnotations,
} from './doc-review-annotations.ts';
import type {SessionJournalEntry} from '../../shared/session-journal-types.ts';
import type {DatabaseSync} from 'node:sqlite';
import {sourceMessages} from './user-input.ts';
import {
  findingFile,
  requiredBindingRows,
  staleContracts,
} from './review-scope.ts';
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
  acceptanceReviewDigest,
  requirementDigest,
  reviewDocuments,
  currentSpecificationApproved,
  isSpecificationFile,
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
    /^(?:(?:proposal|prd|design|spec|tasks|test)\.md|specs\/[a-zA-Z0-9_-]+\/spec\.md|tasks\/T(?!.*\.\.)[a-zA-Z0-9_.-]+\.md)$/.test(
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
  diagnostics?: {
    closed: number;
    resolvedBlockers?: readonly string[];
    repairTarget?: NonNullable<
      RequirementSpecWorkflow['reviewRounds'][number]['diagnostics']
    >['repairTarget'];
    boundConflict?: NonNullable<
      RequirementSpecWorkflow['reviewRounds'][number]['diagnostics']
    >['boundConflict'];
    changed: readonly string[];
    stalled: boolean;
  };
})[];

const REVIEW_DIAGNOSTIC_THRESHOLD = 2;
const MAX_RECOVERY_SNAPSHOTS = 8;

function revisionCount(value: string): number {
  if (value.length > 1 && value.includes('十')) {
    const [tens, ones] = value.split('十');
    return (
      (tens ? revisionCount(tens) : 1) * 10 + (ones ? revisionCount(ones) : 0)
    );
  }
  if (value === '两') return 2;
  const digit = '零一二三四五六七八九十'.indexOf(value);
  return digit < 0 ? Number(value) : digit;
}

function compactProse(text: string) {
  return text
    .replace(/\b(?:CRIT-R\d+-\d+|ANN-[\da-f]+)\b/gi, '')
    .replace(/[。，；、！？]/gu, '')
    .replace(/[.!?]+(?=\s|$)|\s/gu, '');
}

function reviewText(content: string) {
  const literals: string[] = [];
  const keep = (value: string) => {
    literals.push(value);
    return '\0';
  };
  let fence = '';
  const prose = content
    .replace(/\r\n/g, '\n')
    .replace(
      /^[ \t]*\x60{3}acceptance-plan[ \t]*\n([\s\S]*?)^[ \t]*\x60{3}[ \t]*$/gm,
      (block, json: string) => {
        try {
          return (
            '\x60\x60\x60acceptance-plan\n' +
            sha256Canonical(JSON.parse(json)) +
            '\n\x60\x60\x60'
          );
        } catch {
          return block;
        }
      },
    )
    .split('\n')
    .map(line => {
      const marker = /^[ \t]*(\x60{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) fence = '';
        return keep(line);
      }
      if (marker) {
        fence = marker[1]!;
        return keep(line);
      }
      return line.replace(
        /\x60\x60[^\x60]*\x60\x60|\x60[^\x60]*\x60|"(?:\\.|[^"\\])*"|(?<!\w)'(?:\\.|[^'\\])*'(?!\w)|“[^“”]*”|‘[^‘’]*’/g,
        span =>
          /^(?:\x60|["'“‘])(?:CRIT-R\d+-\d+|ANN-[\da-f]+)(?:\x60|["'”’])$/i.test(
            span,
          )
            ? span
            : keep(span),
      );
    })
    .join('\n');
  const normalized = compactProse(prose);
  return literals.length ? [normalized, literals] : normalized;
}

function contentDigest(
  baseline: ReviewHistory[number]['baseline'],
  normalize: typeof reviewText,
) {
  if (!baseline?.length) return;
  return sha256Canonical(
    baseline.map(({file, content}) => [
      file,
      normalize(content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')),
    ]),
  );
}

export function reviewContent(baseline: ReviewHistory[number]['baseline']) {
  return contentDigest(baseline, reviewText);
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

export function verifiedReviewProgress(
  diagnostics: ReviewHistory[number]['diagnostics'],
) {
  return (
    (diagnostics?.resolvedBlockers?.length ?? diagnostics?.closed ?? 0) > 0
  );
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
  return (
    !!evidence.boundConflict ||
    !!evidence.repairTarget ||
    verifiedReviewProgress(evidence) ||
    verifiedReviewProgress(history.at(-2)?.diagnostics)
  );
}

const revisionNumber = String.raw`(\d+|[一二两三四五六七八九]?十[一二三四五六七八九]?|[零一二两三四五六七八九])`;
const atMost = String.raw`(?:(?:最多|至多)(?:只|仅)?|只|仅)(?:允许|准许|接受|能|可|准)?(?:进行)?\s*`;
const explicitOverride = new RegExp(
  String.raw`^(?:但)?本次(?:实际|明确)?硬(?:上限|限制)(?:为|是)?\s*[:=]?\s*` +
    revisionNumber +
    String.raw`\s*(?:次|轮)$`,
);
const revisionCaps = new RegExp(
  [
    String.raw`修订(?:次数|轮数)?(?:的)?\s*(?:最多|至多|不(?:得)?(?:超过|多于)|(?:硬)?(?:上限|限制)(?:为|是)?|限于|≤|<=)\s*[:=]?\s*` +
      revisionNumber,
    String.raw`修订\s*,\s*(?:最多|至多)\s*` +
      revisionNumber +
      String.raw`\s*(?:次|轮)`,
    atMost +
      String.raw`(?:自动)?修订\s*` +
      revisionNumber +
      String.raw`\s*(?:次|轮)`,
    atMost + revisionNumber + String.raw`\s*(?:次|轮)(?:自动)?修订`,
    String.raw`(?:硬)?上限(?:为|是)?\s*[:=]?\s*` +
      revisionNumber +
      String.raw`\s*(?:次|轮)(?:自动|技术)?修订`,
    String.raw`\b(?:at most|up to|no more than|max(?:imum)?(?: of)?)\s*(\d+)\s+(?:review )?revisions?\b`,
    String.raw`\b(?:limit (?:review )?revisions? to|(?:review )?revisions? (?:must not exceed|(?:hard )?(?:limit|cap)(?: of| is)?))\s*[:=]?\s*(\d+)\b`,
  ].join('|'),
  'gi',
);

// Omit an internal preset unless the request adopts it. Keep the preceding
// stage selector so an adopted Spec cap cannot consume the joint review.
function revisionRule(before: string, after: string, limit: number) {
  const qualifier = after.replace(
    /^\s*(?:轮|次)?\s*[)”」"]?\s*[,。.:;]?\s*/,
    '',
  );
  if (
    /^(?:(?:不是|不算|不属于|并非|不作为|不能(?:自动)?等同于)(?:用户|明确|资源|的|指定)*(?:硬上限|硬限制)|(?:这|此)?(?:只|仅)(?:是|作为|用于)(?:内部|触发)?诊断)/.test(
      qualifier,
    )
  )
    return;
  const preset =
    /(?:(?:系统(?:内部|内置)?|产品(?:内部)?|内部|内置|平台)(?:设置的|的)?)?默认(?:值|限制|设置|上限)?(?:为|是|的)?(?:修订(?:次数|轮数)?(?:限制|上限))?\s*[:(“"「]?\s*(?:自动)?$|\b(?:(?:internal|system) )?default(?: is| of)?(?: a)?\s*$/i.exec(
      before,
    );
  if (!preset) return {before, limit};
  const prefix = before.slice(0, preset.index);
  if (
    /(?:组织策略|组织规定|组织政策|\borganization(?:al)? policy)\s*$/i.test(
      prefix,
    )
  )
    return {before, limit};
  const adopted =
    /(?:硬上限|硬限制)(?:为|是|按|采用|沿用|设为)?\s*[:=]?\s*$/.exec(prefix);
  if (adopted) return {before: prefix.slice(0, adopted.index), limit};
  const clause = qualifier.split(/[,。.!！;；\n]/, 1)[0]!.trim();
  const replacement = explicitOverride.exec(clause)?.[1];
  if (replacement) return {before: prefix, limit: revisionCount(replacement)};
  if (
    /[?]|(?:硬上限|硬限制)\s*(?:为|是|[:=])?\s*[\d零一二两三四五六七八九十]/.test(
      clause,
    )
  )
    return;
  if (
    /^(?:但)?(?:本次)?(?:我(?:明确)?(?:决定|要求)?)?(?:采用|沿用)?(?:将|把)?(?:其|它|这|此|该(?:限制|上限))?(?:也|就)?(?:是|为|作为|设为|当作|(?:明确)?指定为)(?:本次|我的|用户|明确|资源|的|指定)*(?:硬上限|硬限制)/.test(
      clause,
    ) ||
    /^(?:组织策略要求|组织规定)(?:本次)?(?:必须|严格)*遵守(?:该|此)(?:限制|上限)/.test(
      clause,
    ) ||
    /^(?:i (?:explicitly )?)?(?:use|adopt) (?:it|this) as (?:a |the )?hard (?:limit|cap)\b/i.test(
      clause,
    )
  )
    return {before: prefix, limit};
}

function requestedRevisionLimits(
  workflow: RequirementSpecWorkflow,
  stage: ReviewHistory[number]['reviewStage'],
) {
  return sourceMessages(workflow).flatMap(message => {
    const text = message.text.normalize('NFKC');
    return [...text.matchAll(revisionCaps)].flatMap(m => {
      const after = text.slice(
        m.index + m[0].length,
        m.index + m[0].length + 40,
      );
      if (
        !/(?:次|轮|修订|revisions?)$/i.test(m[0]) &&
        /^\s*(?:个|份|页|行|项|处|条|段|篇|分钟|小时|天|files?\b|pages?\b)/i.test(
          after,
        )
      )
        return [];
      const rule = revisionRule(
        text.slice(Math.max(0, m.index - 50), m.index),
        after,
        revisionCount(m.slice(1).find(v => v !== undefined)!),
      );
      if (!rule) return [];
      const {before, limit} = rule;
      const scoped =
        /(?:规格|\bspec)\s*(?:评审|审查)?(?:阶段|phase|stage)?\s*[:,]?\s*(?:自动)?$/i.test(
          before,
        )
          ? 'spec'
          : /(?:任务\s*(?:与|和|及|\+)?\s*测试|联合评审|\btasks?\s*\+\s*test|\btasks_and_test)\s*(?:评审)?(?:阶段|phase|stage)?\s*[:,]?\s*(?:自动)?$/i.test(
                before,
              )
            ? 'tasks_and_test'
            : undefined;
      if (scoped && stage && stage !== 'full' && scoped !== stage) return [];
      return [
        {
          limit,
          perStage:
            !!scoped ||
            /(?:每(?:个)?阶段|各阶段|per stage)\s*(?:自动)?$/i.test(before) ||
            /^\s*per stage\b/i.test(after),
        },
      ];
    });
  });
}

export function revisionLimitReached(
  workflow: RequirementSpecWorkflow,
  target: ReviewHistory[number]['reviewStage'],
  sameSnapshot = false,
) {
  if (!workflow.reviewRounds.some(r => r.reviewStage === target)) return false;
  const limits = requestedRevisionLimits(workflow, target);
  if (!limits.length) return false;
  type Round = RequirementSpecWorkflow['reviewRounds'][number];
  const previous = new Map<Round['reviewStage'], Round>();
  let charged: Round | undefined;
  let total = 0,
    stage = 0;
  for (const round of workflow.reviewRounds) {
    const prior = previous.get(round.reviewStage);
    previous.set(round.reviewStage, round);
    if (
      charged &&
      (!round.documentDigest ||
        charged.documentDigest !== round.documentDigest ||
        charged.requirementDigest !== round.requirementDigest ||
        charged.acceptanceDigest !== round.acceptanceDigest)
    )
      charged = undefined;
    if (!prior) continue;
    const changed =
      round.reviewStage === 'spec' && prior.specDigest && round.specDigest
        ? prior.specDigest !== round.specDigest
        : !prior.documentDigest ||
          prior.documentDigest !== round.documentDigest ||
          prior.acceptanceDigest !== round.acceptanceDigest;
    if (!changed) continue;
    // Both councils can inspect one unchanged revision.
    if (!charged) total++;
    charged = round;
    if (round.reviewStage === target) stage++;
  }
  return limits.some(({perStage, limit}) =>
    perStage
      ? stage >= limit
      : total >= limit && !(sameSnapshot && charged && total === limit),
  );
}

function rejectedJointReview(workflow: RequirementSpecWorkflow) {
  const prior = workflow.reviewRounds
    .filter(r => r.reviewStage === 'tasks_and_test')
    .at(-1);
  return prior?.outcome === 'changes_requested' ? prior : undefined;
}

export function pendingReviewStage(workflow: RequirementSpecWorkflow) {
  const last = workflow.reviewRounds.at(-1);
  if (last?.outcome !== 'approved') return last?.reviewStage;
  if (
    last.reviewStage === 'spec' &&
    workflow.status === 'changes_requested' &&
    rejectedJointReview(workflow)
  )
    return 'tasks_and_test';
}

export function jointReceiptDue(workflow: RequirementSpecWorkflow) {
  const last = workflow.reviewRounds.at(-1);
  if (
    last?.outcome !== 'approved' ||
    !last.panelComplete ||
    pendingReviewStage(workflow) !== 'tasks_and_test'
  )
    return false;
  const prior = rejectedJointReview(workflow);
  return (
    !!prior?.documentDigest &&
    prior.requirementDigest === last.requirementDigest &&
    prior.documentDigest !== last.documentDigest &&
    !revisionLimitReached(workflow, 'tasks_and_test', true)
  );
}

export function reviewHold(workflow: RequirementSpecWorkflow) {
  const last = workflow.reviewRounds.at(-1);
  if (!last || workflow.freezeManifest) return;
  const stage = pendingReviewStage(workflow);
  if (
    (stage || last.outcome !== 'approved') &&
    revisionLimitReached(workflow, stage)
  )
    return 'explicit_limit';
  if (last.outcome !== 'changes_requested') return;
  const history = workflow.reviewRounds.filter(
    r =>
      r.reviewStage === last.reviewStage && r.outcome === 'changes_requested',
  );
  if (history.length >= MAX_RECOVERY_SNAPSHOTS) return 'recovery_window';
  if (!reviewNeedsDiagnosis(workflow.reviewRounds)) return;
  if (!newDraftRejection(workflow.reviewRounds)) return 'no_progress';
  const open = workflow.critiqueFindings.filter(
    f => f.status === 'open' && f.severity === 'blocking',
  );
  if (!open.length) return 'missing_evidence';
  let pending: ReturnType<typeof pendingAnnotations> | undefined;
  for (const f of open) {
    if (!f.annotationId || /\bVETO\b/i.test(f.summary))
      return 'missing_evidence';
    if (f.contract) continue;
    const origin = workflow.reviewRounds.find(r => r.round === f.round);
    if (
      !origin?.diagnostics?.invalid.includes(
        f.authorBotId + ':contract:' + f.id,
      ) ||
      origin.requirementDigest !== last.requirementDigest ||
      origin.effectiveDigest !== last.effectiveDigest ||
      !origin.replies.some(
        r => r.botId === f.authorBotId && r.status === 'completed',
      )
    )
      return 'missing_evidence';
    pending ??= pendingAnnotations(workflow.workspacePath, workflow.changeId);
    if (!blockingAnnotation(pending, f, findingFile(workflow.changeId, f)))
      return 'missing_evidence';
  }

  return;
}

function resumableReview(
  workflow: RequirementSpecWorkflow,
  receiptOnly = false,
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
    round.requirementDigest !== requirementDigest(workflow) ||
    round.acceptanceDigest !==
      (workflow.acceptancePlan === undefined
        ? undefined
        : acceptanceReviewDigest(workflow)) ||
    workflow.critiqueFindings.some(
      f => f.status === 'open' && /\bVETO\b/i.test(f.summary),
    ) ||
    (reviewHold(workflow) && !(receiptOnly && jointReceiptDue(workflow)))
  )
    return;
  return round;
}

export function draftRestartDigest(workflow: RequirementSpecWorkflow) {
  try {
    const round = resumableReview(workflow);
    if (!round || !workflow.userInput) return;
    return sha256Canonical([
      workflow.id,
      workflow.status,
      round,
      workflow.critiqueFindings,
      reviewDocuments(workflow),
    ]);
  } catch {
    // An incomplete or oversized package disables restart, not its author's repair.
    return;
  }
}

export function verifiedPlanningStep(
  workflow: RequirementSpecWorkflow,
  receipt: unknown,
) {
  if (
    !receipt ||
    typeof receipt !== 'object' ||
    !('workflowId' in receipt) ||
    receipt.workflowId !== workflow.id ||
    !workflow.userInput ||
    workflow.freezeManifest ||
    workflow.pendingReview ||
    workflow.pendingAnnotationFreeze ||
    workflow.handedOffTaskIds.length ||
    workflow.openQuestions.some(q => q.status === 'open' && q.requiresHuman) ||
    reviewHold(workflow)
  )
    return;
  const round = workflow.reviewRounds.at(-1);
  const basis = reviewContent(round?.baseline);
  const source = workflow.userInput.digest;
  const rejection = workflow.reviewRounds
    .filter(r => r.outcome === 'changes_requested')
    .at(-1);
  // Re-approving an edited draft cannot create an unbounded series of coordinator steps.
  const rejectedBasis =
    rejection === round ? basis : reviewContent(rejection?.baseline);
  const key = (action: string, target = '') =>
    sha256Canonical([
      workflow.id,
      source,
      round?.reviewStage,
      round?.outcome,
      rejectedBasis,
      action,
      target,
    ]);
  try {
    if (round && (!basis || !resumableReview(workflow))) return;
    if ('documentCheck' in receipt) {
      const check = receipt.documentCheck as
        | {
            status?: unknown;
            sourceDigest?: unknown;
            author?: unknown;
            verified?: {file?: string; sha256?: string}[];
          }
        | undefined;
      if (
        check?.status !== 'passed' ||
        check.sourceDigest !== source ||
        !Array.isArray(check.verified) ||
        check.verified.length !== 1
      )
        return;
      const {file, sha256} = check.verified[0]!;
      const prefix = 'docs/changes/' + workflow.changeId + '/';
      if (
        !file ||
        !isDraftDocumentPath(workflow.changeId, file) ||
        !workflow.generatedFiles.includes(file) ||
        draftDocumentAuthor(file.slice(prefix.length)) !== check.author
      )
        return;
      const relative = file.slice(prefix.length);
      if (
        relative.startsWith('specs/') &&
        !(
          workflow.modules.length ? workflow.modules : [workflow.changeId]
        ).some(module => relative === 'specs/' + module + '/spec.md')
      )
        return;
      const [current] = reviewDocuments(workflow, path => path === file);
      if (!current || sha256Text(current.content) !== sha256) return;
      const before = round?.baseline?.find(d => d.file === file);
      if (
        before &&
        (reviewContent([before]) === reviewContent([current]) ||
          round?.authorEdits?.[file]?.digest !== sha256)
      )
        return;
      return {
        action: 'publish',
        file,
        digest: sha256,
        key: key('publish', relative.startsWith('tasks/') ? 'cards' : relative),
      };
    }
    if (!round || !('stage' in receipt)) return;
    const documents = reviewDocuments(workflow);
    const digest = sha256Canonical(documents);
    if (
      receipt.stage === 'chief_recheck' &&
      'revisionDigest' in receipt &&
      receipt.revisionDigest === digest &&
      workflow.revisionDigest === digest &&
      digest !== round.documentDigest &&
      reviewContent(documents) !== basis
    )
      return {action: 'register', digest, key: key('register')};
    if (
      receipt.stage === round.reviewStage &&
      'outcome' in receipt &&
      receipt.outcome === round.outcome &&
      digest === round.documentDigest
    )
      return {action: 'review', digest, key: key('review')};
  } catch {
    // A missing or unreadable document cannot establish progress.
    return;
  }
}

export function reviewResumePoint(
  workflow: RequirementSpecWorkflow,
  entries: readonly Pick<
    SessionJournalEntry,
    'kind' | 'status' | 'payload' | 'createdAt' | 'updatedAt'
  >[],
) {
  const round = resumableReview(workflow, true);
  if (!round) return;
  let restarted = false;
  let publication: string | undefined;
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i]!;
    if (item.kind === 'turn_interrupted') {
      if (item.payload.errorKind !== 'runtime_restarted') return;
      restarted = true;
      continue;
    }
    if (
      item.kind === 'native_prompt' ||
      item.kind === 'decision_prompt' ||
      item.kind === 'turn_error'
    )
      return;
    if (item.kind !== 'tool_call') continue;
    if (
      item.status === 'completed' &&
      item.payload.ok === true &&
      ['thread_spawn', 'thread_steer', 'thread_resume'].includes(
        String(item.payload.tool),
      ) &&
      item.payload.draftWorkflowId === workflow.id &&
      typeof item.payload.draftSnapshot === 'string' &&
      item.createdAt >= round.completedAt
    ) {
      if (reviewHold(workflow)) return;
      if (
        !publication &&
        item.payload.draftSnapshot !== draftRestartDigest(workflow)
      )
        return;
      publication ??= item.payload.draftSnapshot;
      continue;
    }
    const input = item.payload.input as
      {action?: string; workflowId?: string; reviewStage?: string} | undefined;
    if (
      item.status === 'completed' &&
      item.payload.ok !== false &&
      (item.payload.tool === 'review_read_file' ||
        item.payload.tool === 'bot_list' ||
        (item.payload.tool === 'spec_workflow_run' &&
          input?.action === 'status' &&
          input.workflowId === workflow.id))
    )
      continue;
    if (
      (item.status !== 'completed' &&
        !(restarted && !publication && item.status === 'interrupted')) ||
      item.payload.ok === false ||
      item.payload.tool !== 'spec_workflow_run' ||
      input?.action !== 'review' ||
      input.workflowId !== workflow.id ||
      (input.reviewStage && input.reviewStage !== round.reviewStage) ||
      round.startedAt < item.createdAt ||
      round.completedAt > item.updatedAt ||
      (!publication &&
        sha256Canonical(reviewDocuments(workflow)) !== round.documentDigest) ||
      (publication &&
        round.outcome === 'approved' &&
        !currentSpecificationApproved(workflow))
    )
      return;
    return {...round, publication};
  }
}

function draftReads(
  workflow: RequirementSpecWorkflow,
  rel: string,
  name: string,
) {
  if (rel === name || rel === 'proposal.md') return false;
  if (name === 'test.md')
    return (
      !!workflow.acceptancePlan &&
      (rel === 'tasks.md' || rel.startsWith('tasks/'))
    );
  if (rel === 'test.md') return true;
  if (name.startsWith('tasks/')) return false;
  if (name === 'tasks.md') return rel.startsWith('tasks/');
  if (rel === 'prd.md')
    return (
      name === 'proposal.md' ||
      (workflow.status === 'changes_requested' &&
        (name === 'design.md' ||
          name === 'spec.md' ||
          name.startsWith('specs/')))
    );
  if (rel === 'design.md')
    return (
      ['proposal.md', 'prd.md', 'spec.md'].includes(name) ||
      name.startsWith('specs/')
    );
  return true;
}

export function draftWritesOverlap(
  workflow: RequirementSpecWorkflow,
  left: string,
  right: string,
) {
  const prefix = 'docs/changes/' + workflow.changeId + '/';
  const a = left.slice(prefix.length);
  const b = right.slice(prefix.length);
  return a === b || draftReads(workflow, a, b) || draftReads(workflow, b, a);
}

export function draftInputs(workflow: RequirementSpecWorkflow, target: string) {
  const prefix = 'docs/changes/' + workflow.changeId + '/';
  const rel = target.slice(prefix.length);
  if (rel === 'proposal.md') {
    const round = workflow.reviewRounds.at(-1);
    const edits = round?.authorEdits;
    const repair = round?.diagnostics?.repairTarget;
    if (
      workflow.status !== 'changes_requested' ||
      round?.reviewStage !== 'spec' ||
      (!edits && repair?.file !== target)
    )
      return [];
    return reviewDocuments(
      workflow,
      file =>
        file !== target &&
        isSpecificationFile(file, prefix) &&
        ((edits && Object.hasOwn(edits, file)) ||
          (repair?.file === target && repair.source === file)),
    ).filter(d =>
      edits?.[d.file]
        ? edits[d.file]?.digest === sha256Text(d.content)
        : round.baseline?.some(
            b => b.file === d.file && b.content === d.content,
          ),
    );
  }
  return reviewDocuments(
    workflow,
    file => draftReads(workflow, rel, file.slice(prefix.length)),
    {trimForTaskStage: rel === 'test.md'},
  );
}

export function draftWriterDigest(
  workflow: RequirementSpecWorkflow,
  file: string,
  current: string | null,
  dependencies: ReadonlyArray<{file: string; content: string}>,
) {
  return sha256Canonical([
    workflow.id,
    workflow.userInput?.digest ?? sha256Text(workflow.rawRequest),
    file,
    // Keep historical writer ceilings comparable across review fingerprint upgrades.
    contentDigest(
      current === null
        ? dependencies
        : [...dependencies, {file, content: current}],
      compactProse,
    ) ?? null,
  ]);
}

export function draftWriterCeiling(
  db: DatabaseSync,
  workflow: RequirementSpecWorkflow,
  file: string,
  digest?: string,
) {
  if (
    !workflow.repoId ||
    workflow.freezeManifest ||
    !isDraftDocumentPath(workflow.changeId, file)
  )
    return;
  const failed = db
    .prepare(
      `
    SELECT t.id, json_extract(e.data_json,'$.draftCeiling') AS digest
    FROM chief_threads t JOIN chief_thread_events e ON t.id=e.thread_id
    WHERE t.repo_id=? AND t.scope_json=? AND e.kind='worker-failed'
      AND json_extract(e.data_json,'$.draftCeiling') IS NOT NULL
  `,
    )
    .all(workflow.repoId, JSON.stringify([file]));
  if (!failed.length) return;
  if (!digest) {
    const current = listChangePackageFiles(
      workflow.workspacePath,
      workflow.changeId,
    ).includes(file)
      ? (reviewDocuments(workflow, f => f === file)[0]?.content ?? null)
      : null;
    digest = draftWriterDigest(
      workflow,
      file,
      current,
      draftInputs(workflow, file),
    );
  }
  const match = failed.find(f => f.digest === digest);
  if (match)
    return {
      workflowId: workflow.id,
      file,
      threadId: String(match.id),
      action: 'paused',
      reason: 'DRAFT_HARD_CEILING',
      instruction:
        'The native request reached its hard limit. Do not repeat this assignment on unchanged documents. Inspect published work read-only, resolve independent dependencies or recheck available evidence. A new thread or rewording provides no new basis.',
    };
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
    workflow.pendingAnnotationFreeze ||
    revisionLimitReached(workflow, 'tasks_and_test')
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

function approvedSpecifications(workflow: RequirementSpecWorkflow) {
  const review = workflow.reviewRounds
    .filter(r => r.reviewStage === 'spec')
    .at(-1);
  return review?.outcome === 'approved' ? review.baseline : undefined;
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
    issues.push(
      ...bootstrapTaskIssues(
        markdown,
        parsed.tasks,
        true,
        approvedSpecifications(workflow),
      ),
    );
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
        issues: draftSourceIssues(result.issues).map(row => row.join(' ')),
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
  const approved = currentSpecificationApproved(workflow);
  const stale = staleContracts(workflow);
  const issuesFor = (file: string) =>
    stale.filter(c => c.file === prefix + file).map(c => c.issue);
  const target = stale.find(c => isSpecificationFile(c.file, prefix));
  if (target) {
    const file = target.file.slice(prefix.length);
    const botId = draftDocumentAuthor(file);
    if (botId) return {botId, file, issues: issuesFor(file)};
  }
  if (!approved) return {reviewStage: 'spec'} as const;
  if (!files.includes('tasks.md'))
    return {botId: 'architect-lead', file: 'tasks.md'};
  const {tasks, issues, markdown} = draftTaskPlan(workflow);
  issues.push(...issuesFor('tasks.md'));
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
    const contractErrors = issuesFor(file);
    if (contractErrors.length)
      return {botId: 'architect-lead', file, issues: contractErrors};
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
  if (
    workflow.critiqueFindings.some(f => f.severity === 'required') &&
    draftScope(workflow)
  ) {
    const plan = reviewDocuments(
      workflow,
      file =>
        file === prefix + 'tasks.md' || file.startsWith(prefix + 'tasks/'),
      {splitStageBudget: true},
    );
    const missing = requiredBindingRows(workflow.critiqueFindings, plan).filter(
      r => !r.assigned,
    );
    if (missing.length) {
      const file = missing.some(r => r.repairFile === 'tasks.md')
        ? 'tasks.md'
        : missing[0]!.repairFile;
      return {
        botId: 'architect-lead',
        file,
        issues: missing
          .filter(r => r.repairFile === file)
          .map(
            r =>
              'REQUIRED_TASK Link ' +
              r.id +
              ' and ' +
              r.requirement +
              ' in the responsible implementation step and its task card. Preserve the implementation owner and separate QA verification.',
          ),
      };
    }
  }
  if (!files.includes('test.md'))
    return {botId: 'qa-visual-verifier', file: 'test.md'};
  const testErrors = issuesFor('test.md');
  if (testErrors.length)
    return {botId: 'qa-visual-verifier', file: 'test.md', issues: testErrors};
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
    /^(?:design|tasks|spec|specs\/[\w-]+\/spec|tasks\/[\w.-]+)\.md$/.test(
      relative,
    )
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
  if (!currentSpecificationApproved(workflow)) return;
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

export function requestedDraftFindings(
  workflow: RequirementSpecWorkflow,
  instruction: string,
) {
  const ids = new Set(instruction.match(/\bCRIT-R\d+-\d+\b/g));
  return workflow.critiqueFindings
    .filter(f => f.status === 'open' && ids.has(f.id))
    .map(f => f.id);
}

export function approvedTaskRequirements(workflow: RequirementSpecWorkflow) {
  if (!formalBootstrap(workflow)) return;
  const required = bootstrapRequirements(approvedSpecifications(workflow));
  if (required.manifests.length || required.sources.length) return required;
}

function excludesManifest(text: string) {
  for (const match of text.matchAll(
    /(?:不(?:创建|需要|设置|包含|写入|使用)|无需(?:创建|设置)?|不要(?:创建|使用)|省略|去掉|(?:^|[，,。；;、:：])\s*无|\b(?:omit|exclude|without|do not create|no)\s+(?:a\s+)?)\s*[\x60"“]?package\.json\b/gi,
  )) {
    const before = text.slice(Math.max(0, match.index - 30), match.index);
    const after = text.slice(match.index + match[0].length);
    if (
      /(?:不要|不得|不许|禁止|不应|不能|不可|无需|避免|勿|\b(?:not(?: to)?|never|don't))\s*$/i.test(
        before,
      ) ||
      /(?:后续|其余|其他|下游|非首|later|downstream)[^，,。；;\n]{0,15}$/i.test(
        before,
      ) ||
      /^[\x60"”]?\s*(?:变更|改动|修改|更新|别名|副本|以外|之外|(?:changes?|edits?|updates?|aliases?)\b)/i.test(
        after,
      )
    )
      continue;
    return true;
  }
  return false;
}

export function draftReadOnlyInstruction(instruction: string) {
  return instruction.split(/[。；;，,！!？?、：:\n.]/).some(part => {
    const directive = part.trim().replace(/^(?:请\s*)?(?:先\s*)?/, '');
    return (
      /^(?:暂停|停止)(?:任何|所有|一切)?(?:文件|文档)?(?:编辑|写入|修改)$/.test(
        directive,
      ) ||
      /^(?:不要|禁止|不得|不允许|勿|不)(?:再)?(?:改|修改|编辑|改动|写入)(?:任何|所有)?(?:文件|文档)$/.test(
        directive,
      ) ||
      /^(?:please\s+)?(?:do not|don't|never)\s+(?:edit|modify|change|write to)\s+(?:(?:any|the)\s+)?(?:files?|documents?)$/i.test(
        directive,
      ) ||
      /^(?:no\s+(?:file\s+)?edits?|read[- ]only(?:\s+review)?|只读(?:核查|诊断|检查)?)$/i.test(
        directive,
      )
    );
  });
}

export function draftWriteConflict(
  workflow: RequirementSpecWorkflow,
  file: string,
  instruction: string,
) {
  if (draftReadOnlyInstruction(instruction))
    return 'DRAFT_READ_ONLY: No author started. Inspect the current draft with review_read_file or continue the existing thread with readOnly:true.';
  const text = instruction.replaceAll('\\', '/');
  const targets = new Set<string>();
  for (const match of text.matchAll(
    /(?:修订|改写|修改|编辑|更新|修复|修正|\b(?:revise|edit|update|fix|modify)\s+)(?:当前|唯一授权文件|the\s+)?\s*[\x60"“]?((?:docs\/changes\/[\w-]+\/)?(?:proposal|prd|design|(?:specs\/[\w-]+\/)?spec|tasks|tasks\/T[\w.-]+|test)\.md)(?![\w-]|\.\w)/gi,
  )) {
    if (
      /(?:不|勿|禁止|避免|不得|无需|不要|不可|不能|不必|严禁|只读|not|don't|never|avoid)\s*$/i.test(
        text.slice(Math.max(0, match.index - 24), match.index),
      )
    )
      continue;
    const target = match[1]!;
    const matches = target.includes('/')
      ? file.endsWith('/' + target)
      : basename(file).toLowerCase() === target.toLowerCase();
    targets.add(matches ? file : target);
  }
  if (targets.size === 1 && !targets.has(file))
    return (
      'DRAFT_TARGET_MISMATCH: ' +
      file +
      ' cannot edit ' +
      [...targets][0] +
      '. Use the matching file in draftDispatch.'
    );
  if (file.endsWith('/tasks.md') && excludesManifest(text)) {
    const required = approvedTaskRequirements(workflow);
    if (required?.manifests.length)
      return (
        'STALE_CONTRACT No author started. The approved specification requires package.json in the first task. Keep the direct first module check. Use the following approved script declarations as data: ' +
        JSON.stringify(required.scriptSteps) +
        '. Correct the assignment or revise the upstream contract and obtain independent review first.'
      );
  }
  const round = workflow.reviewRounds.at(-1);
  const published = round?.authorEdits?.[file];
  if (
    workflow.status !== 'changes_requested' ||
    round?.outcome !== 'changes_requested' ||
    !published?.requestedFindings?.length
  )
    return;
  const ids = requestedDraftFindings(workflow, text);
  if (
    !ids.length ||
    !ids.every(id => published.requestedFindings?.includes(id))
  )
    return;
  const [current] = reviewDocuments(workflow, path => path === file);
  if (!current || sha256Text(current.content) !== published.digest)
    return (
      'DRAFT_PUBLICATION_CHANGED: Check the current document and review evidence before reassigning ' +
      file
    );
  const next = nextDraftDocument(workflow);
  if (
    (next.issues?.length &&
      file === 'docs/changes/' + workflow.changeId + '/' + next.file) ||
    staleContracts(workflow).some(c => c.file === file)
  )
    return;
  return (
    'DRAFT_CORRECTION_PUBLISHED: ' +
    file +
    ' already has a verified publication for ' +
    ids.join(', ') +
    ' in this round. No author started. Inspect reviewEdits, finish other files, register the changes and obtain independent review.'
  );
}

export function draftAuthorScope(
  workflow: RequirementSpecWorkflow,
  bot: unknown,
  files: readonly string[],
) {
  if (files.length !== 1 || !draftDocumentWorkflow([workflow], files))
    return false;
  const last = workflow.reviewRounds?.at(-1);
  const file = files[0]!;
  const prefix = 'docs/changes/' + workflow.changeId + '/';
  const stage = isSpecificationFile(file, prefix) ? 'spec' : 'tasks_and_test';
  if (
    last &&
    (reviewHold(workflow) === 'explicit_limit' ||
      revisionLimitReached(workflow, stage))
  )
    return false;
  const published = last?.authorEdits?.[file];
  if (
    workflow.status === 'changes_requested' &&
    last?.chiefDecision?.verdict === 'repair' &&
    published
  ) {
    if (
      !published.inputDigests ||
      workflow.pendingReview ||
      workflow.pendingAnnotationFreeze ||
      reviewHold(workflow) === 'recovery_window'
    )
      return false;
    const documents = reviewDocuments(workflow);
    const target = documents.find(d => d.file === file);
    if (!target || sha256Text(target.content) !== published.digest)
      return false;
    const inputs = draftInputs(workflow, file);
    const changed = staleContracts(workflow, inputs, target).some(
      ({source}) => {
        const previous = published.inputDigests?.[source];
        const registered = last.authorEdits?.[source]?.digest;
        const current = inputs.find(d => d.file === source);
        const baseline = last.baseline?.find(d => d.file === source);
        return (
          current &&
          baseline &&
          previous !== registered &&
          previous === sha256Text(baseline.content) &&
          registered === sha256Text(current.content)
        );
      },
    );
    if (!changed) return false;
  }
  const path = file.slice(prefix.length);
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
  if (path === 'spec.md') return has(path) && bot === 'architect-lead';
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

export function checkDraftReassignment(
  db: DatabaseSync,
  workflow: RequirementSpecWorkflow,
  files: readonly string[],
  author: string,
  paused: boolean,
) {
  if (paused)
    throw Error(
      'DRAFT_PAUSED: Preserve the pause. Reassignment cannot resume this draft.',
    );
  const file = files[0]!;
  const ceiling = draftWriterCeiling(db, workflow, file);
  if (ceiling) throw Error(JSON.stringify(ceiling));
  if (!draftAuthorScope(workflow, author, files))
    throw Error(
      JSON.stringify({
        errorCode: 'DRAFT_AUTHOR_REQUIRED',
        workflowId: workflow.id,
        file,
        author: draftDocumentAuthor(
          file.slice(('docs/changes/' + workflow.changeId + '/').length),
        ),
        instruction:
          'Check the current document prerequisites and return the finding to the responsible author. Reassignment cannot change the required role or override a review hold.',
      }),
    );
}

export function normalizeDraftHeader(
  text: string,
  file?: string,
  newDocument = false,
): string {
  const marked = newDocument && file && /^\+---\r?\n/.test(text);
  const candidate = marked ? text.slice(1) : text;
  const match = /^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(candidate);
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
  const normalized =
    match[1] + header + match[3] + candidate.slice(match[0].length);
  if (
    marked &&
    (extractFrontmatterMap(normalized)?.fields.status !== 'draft' ||
      !validateOpenSpecDocumentContent(normalized, draftDocumentType(file)).ok)
  )
    return text;
  return normalized;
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
    let narrativeOnly = false;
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
          narrativeOnly =
            items.length === 1 &&
            diagnostic.errorCode === 'REQUIRED_TRACE' &&
            diagnostic.narrativeOnly === true;
        } catch {
          return;
        }
      } else {
        result.add(/^([A-Z][A-Z_]+)(?:\s|$)/.exec(detail)?.[1] ?? 'DOCUMENT');
      }
    }
    return {issues: result, narrativeOnly};
  };
  const current = codes(errors);
  if (!current || current.issues.has('SOURCE_CONFLICT')) return;
  if (previous) {
    // A second correction needs evidence that the preceding failure cleared.
    const prior = codes(previous);
    if (!prior || [...current.issues].some(code => prior.issues.has(code)))
      return;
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
    issues: [...current.issues],
    ...(current.narrativeOnly ? {narrativeOnly: true} : {}),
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
  if ((type === 'spec' || type === 'design') && formalBootstrap(workflow)) {
    const {issue: conflict} = scriptContract(path, text);
    if (conflict) errors.push(conflict);
  }
  const status = extractFrontmatterMap(text)?.fields.status;
  if (
    workflow?.reviewRounds?.length &&
    (type === 'spec' ||
      type === 'design' ||
      text.includes('`') ||
      /\[assumption\]/i.test(text))
  )
    errors.push(
      ...staleContracts(workflow, undefined, {file: path, content: text}).map(
        c => c.issue,
      ),
    );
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
        workflow && formalBootstrap(workflow)
          ? {
              markdown: text,
              formal: true,
              specifications: approvedSpecifications(workflow),
            }
          : undefined,
      ),
    );
  }
  const failures = [
    ...errors,
    ...(status && status !== 'draft' ? ['草稿写入要求 status: draft。'] : []),
  ].map(message => path + ' · ' + message);
  if (workflow?.userInput && type === 'prd')
    failures.push(
      ...draftSourceIssues(extractAtoms(workflow, text).issues).map(row =>
        row.join(' '),
      ),
    );
  return failures;
}

export function draftDocumentType(path: string) {
  return path.includes('/tasks/')
    ? 'tasks'
    : path.split('/').at(-1)?.replace(/\.md$/, '');
}
