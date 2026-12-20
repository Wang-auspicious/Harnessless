import type {
  RequirementSpecWorkflow,
  SpecCritiqueFinding,
  SpecReviewRound,
} from '../../shared/spec-workflow.ts';
import {basename} from 'node:path';
import {ForgeError} from '../../shared/errors.ts';
import {existingVerificationScripts} from './change-package-documents.ts';
import {extractLineRangeFromAnchor} from './doc-review-annotations.ts';
import {mentionsFile} from './local-task-files.ts';
import {
  parseTasksMarkdown,
  taskCardFile,
} from '../orchestration/spec-task-graph.ts';
import type {QualityExecution} from '../../shared/quality-acceptance.ts';
import {readAcceptancePlan} from '../verification/testing/acceptance-plan.ts';

export function findingFile(changeId: string, finding: SpecCritiqueFinding) {
  const target = (finding.targetDoc || 'prd.md')
    .trim()
    .split('#')[0]!
    .replaceAll('\\', '/');
  return target.startsWith('docs/')
    ? target
    : 'docs/changes/' + changeId + '/' + target;
}

export function taskFindingScope(
  wf: RequirementSpecWorkflow,
  finding: SpecCritiqueFinding,
): {file: string; requirement?: string; script?: string} {
  const file = findingFile(wf.changeId, finding);
  const contract = finding.contract;
  const scope = {file, requirement: contract?.requirement};
  if (
    file !== 'docs/changes/' + wf.changeId + '/test.md' ||
    contract?.category !== 'test' ||
    !contract.requirement ||
    !/#L[1-9]\d*(?:-L?[1-9]\d*)?$/i.test(finding.targetDoc) ||
    !/(?:^|[^\w-])--(?:out|site-out)\b|\.isolated[/\\]/i.test(contract.evidence)
  )
    return scope;

  const round = wf.reviewRounds.find(r => r.round === finding.round);
  if (
    round?.reviewStage !== 'tasks_and_test' ||
    !round.replies.some(
      reply => reply.botId === finding.authorBotId && reply.status !== 'failed',
    )
  )
    return scope;
  const lines = round.baseline
    ?.find(d => d.file === file)
    ?.content.split(/\r?\n/);
  const {lineStart, lineEnd} = extractLineRangeFromAnchor(finding.targetDoc);
  if (!lines || lineEnd > lines.length) return scope;
  const cited = lines.slice(lineStart - 1, lineEnd).join('\n');
  const scripts = existingVerificationScripts(wf.workspacePath, cited);
  if (scripts.length !== 1) return scope;
  const script = scripts[0]!;
  return mentionsFile(contract.evidence, script) ||
    mentionsFile(contract.evidence, basename(script))
    ? {...scope, script}
    : scope;
}

type Snapshot = NonNullable<SpecReviewRound['baseline']>;
export function reviewScope(
  last: SpecReviewRound | undefined,
  stage: SpecReviewRound['reviewStage'],
  docs: Snapshot,
  request: string,
  acceptance?: string,
) {
  const before = last?.baseline ?? [];
  const lines = (content: string | undefined) =>
    content
      ?.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, header =>
        header.replace(
          /^updated_at:[ \t]*\d{4}-\d{2}-\d{2}T[\d:.+-]+Z?[ \t]*\r?$/m,
          'updated_at:',
        ),
      )
      .split(/\r?\n/) ?? [];
  const changes = [];
  let size = 0,
    total = 0;
  for (const file of new Set([...before, ...docs].map(d => d.file))) {
    const old = lines(before.find(d => d.file === file)?.content);
    const next = lines(docs.find(d => d.file === file)?.content);
    total += Math.max(old.length, next.length);
    let i = 0,
      end = 0;
    while (i < old.length && old[i] === next[i]) i++;
    if (i === old.length && i === next.length) continue;
    while (
      end < Math.min(old.length, next.length) - i &&
      old[old.length - 1 - end] === next[next.length - 1 - end]
    )
      end++;
    const removed = old.slice(i, old.length - end),
      added = next.slice(i, next.length - end);
    size += Math.max(removed.length, added.length);
    const ids = [
      ...new Set(
        [...removed, ...added]
          .join(' ')
          .match(/\b(?:REQ-[\w.-]+|T\d[\w.-]*)/g) ?? [],
      ),
    ];
    changes.push({
      file,
      line: i + 1,
      removed,
      added,
      ids,
      affected: docs
        .filter(d => ids.some(id => d.content.includes(id)))
        .map(d => d.file),
    });
  }
  const focused =
    !!last &&
    !!before.length &&
    last.reviewStage === stage &&
    last.requirementDigest === request &&
    last.acceptanceDigest === acceptance &&
    last.outcome !== 'approved' &&
    size <= total / 2 &&
    !changes.some(c =>
      /\b(?:BREAKING CHANGE|incompatible migration)\b/i.test(c.added.join(' ')),
    );
  return {focused, changes};
}

export function reviewRoles(category: string | undefined) {
  switch (category) {
    case 'business':
      return ['pm', 'critic'] as const;
    case 'technical':
    case 'boundary':
      return ['critic'] as const;
    case 'verification':
    case 'test':
      return ['qa', 'critic'] as const;
    case 'risk':
      return ['pm', 'architect', 'qa', 'critic'] as const;
  }
}

export function requiredBindings(
  findings: readonly SpecCritiqueFinding[],
  docs: Snapshot,
) {
  const required = findings.filter(f => f.severity === 'required');
  if (!required.length) return [];
  const tasks = parseTasksMarkdown(
    docs.find(d => d.file.endsWith('/tasks.md'))?.content ?? '',
  ).tasks;
  const tokens = (line: string) =>
    line
      .replace(/[*\x60|，；：、。()（）]/g, ' ')
      .split(/\s+/)
      .map(v => v.replace(/^Task-(?=\d)/i, ''));
  const tests =
    docs.find(d => d.file.endsWith('/test.md'))?.content.split('\n') ?? [];
  return required.map(f => {
    const c = f.contract;
    const task = tasks.find(t =>
      docs.some(
        d =>
          d.file.endsWith('/' + taskCardFile(t.id, t.specFile)) &&
          tokens(d.content).includes(f.id),
      ),
    );
    const test = tests
      .find(
        l =>
          tokens(l).includes(f.id) &&
          tokens(l).includes(c?.requirement ?? '') &&
          tokens(l).includes(task?.id ?? ''),
      )
      ?.match(/\bAC-[\w.-]+/)?.[0];
    if (
      !c ||
      !task ||
      !task.owner ||
      (task.owner !== c.owner &&
        !['qa-visual-verifier', 'QA 验收 Bot'].includes(c.owner)) ||
      !task.reqIds.includes(c.requirement) ||
      !test
    )
      throw new ForgeError(
        'CONFLICT',
        f.id +
          ' requires implementation owner core-builder, responsible reviewer or builder ' +
          c?.owner +
          ', linked task card and test.md row, e.g. AC-01 ' +
          f.id +
          ' ' +
          c?.requirement +
          ' <task-id> <assertion>. Use a concrete AC identifier. Register it with revise(acceptancePlan) as required for this requirement and a real suite.',
        409,
      );
    return {
      id: f.id,
      task: task.id,
      implementer: task.owner,
      owner: c.owner,
      test,
    };
  });
}

export function requiredAcceptance(w: RequirementSpecWorkflow, docs: Snapshot) {
  const bindings = requiredBindings(w.critiqueFindings, docs);
  if (!bindings.length) return bindings;
  if (!w.acceptancePlan)
    throw new ForgeError(
      'CONFLICT',
      'Use revise with acceptancePlan before Task + Test review. Map each linked AC to a required criterion for the same REQ-ID and exact suite acceptanceCases. UI requires Playwright. ' +
        JSON.stringify(bindings),
      409,
    );
  const plan = readAcceptancePlan(
    w.acceptancePlan,
    w.requirements.map(r => r.reqId),
  );
  for (const link of bindings) {
    const req = w.critiqueFindings.find(f => f.id === link.id)?.contract
      ?.requirement;
    if (
      !plan.criteria.some(
        c => c.required && c.id === link.test && c.requirementId === req,
      ) ||
      ![...plan.suites.values()].some(s =>
        Object.hasOwn(s.acceptanceCases, link.test),
      )
    )
      throw new ForgeError(
        'CONFLICT',
        link.id + ' needs required TestPilot criterion ' + link.test,
        409,
      );
  }
  return bindings;
}

export function verifyObligations(
  w: RequirementSpecWorkflow,
  docs: Snapshot,
  evidence: QualityExecution,
) {
  const bindings = requiredAcceptance(w, docs);
  if (!bindings.length) return w;
  if (
    !w.freezeManifest ||
    !w.integrity?.ok ||
    evidence.decision !== 'PASS' ||
    !evidence.revision ||
    !evidence.tree ||
    !(Date.parse(evidence.startedAt) >= Date.parse(w.freezeManifest.frozenAt))
  )
    throw new ForgeError(
      'CONFLICT',
      'REQUIRED needs passing current candidate evidence',
      409,
    );
  const critiqueFindings = w.critiqueFindings.map(f => {
    const link = bindings.find(b => b.id === f.id);
    if (!link) return f;
    const plan = readAcceptancePlan(
      w.acceptancePlan,
      w.requirements.map(r => r.reqId),
    );
    const criterion = plan.criteria.find(c => c.id === link.test);
    if (
      criterion?.kind === 'ui' &&
      !evidence.files.some(
        file =>
          file.mediaType === 'image/png' && file.criteria.includes(link.test),
      )
    )
      throw new ForgeError(
        'CONFLICT',
        'Missing screenshot for ' + link.test,
        409,
      );
    const reports = evidence.reports.filter(r =>
      Object.hasOwn(r.report.acceptance, link.test),
    );
    if (
      !reports.length ||
      reports.some(
        ({report, testDigest}) =>
          !testDigest ||
          !report.passed ||
          report.exitCode !== 0 ||
          report.timedOut ||
          report.acceptance[link.test] !== 'passed',
      )
    )
      throw new ForgeError(
        'CONFLICT',
        'Missing regression receipt ' + link.test,
        409,
      );
    return {
      ...f,
      status: 'resolved' as const,
      delivery: {
        ...link,
        commit: evidence.revision,
        job: evidence.id,
        ranAt: evidence.finishedAt,
      },
      resolution:
        'TestPilot ' + evidence.id + ' ' + link.test + ' ' + evidence.tree,
    };
  });
  return {...w, critiqueFindings};
}
