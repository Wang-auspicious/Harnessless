import {acceptanceKinds} from '../../shared/quality-acceptance.ts';
import {
  dslArray,
  dslBoolean,
  dslChoice,
  dslObject,
  dslString,
} from '../core/schema-dsl.ts';
import {
  bootstrapTaskIssues,
  taskDependencies,
  usesNodeBootstrap,
  formalBootstrap,
  frozenTestFiles,
  initialTask,
  initialScriptIssues,
  initialVerification,
} from './initial-verification.ts';
import {
  backgroundAcceptanceInstructions,
  backgroundPlanIssues,
  compactInspectionTask,
  compactPlanIssues,
  compactCardIssues,
  compactTestIssues,
} from './compact-acceptance.ts';
import {requireTrace, extractAtoms} from './requirement-trace.ts';
import {reviewToken} from './source-review.ts';
import {
  readJointTestPolicy,
  suiteIssues,
} from '../verification/testing/qa-lead.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import {ForgeError} from '../../shared/errors.ts';
import {sha256Canonical} from '../core/canonical-json.ts';
import {
  parseTasksMarkdown,
  taskCardFile,
} from '../orchestration/spec-task-graph.ts';
import {
  invalidCaseBinding,
  readAcceptancePlan,
} from '../verification/testing/acceptance-plan.ts';
import {
  acceptanceReviewDigest,
  currentSpecificationApproved,
  requirementDigest,
  reviewDocuments,
} from './change-package-documents.ts';
import {requiredAcceptance, requiredBindingRows} from './review-scope.ts';
import {
  blockingAnnotation,
  currentReviewNotes,
  currentReviewVotes,
  extractLineRangeFromAnchor,
  needsAnnotationDecision,
  pendingAnnotations,
  reviewBotByRole,
} from './doc-review-annotations.ts';

export const planInstructions =
  'For a restart check, close and reopen the application against the same isolated durable state and origin. A fresh independent test context does not retain prior data. Preserve coordination and escalation rules in the narrative, with the responsible reviewer and actual workflow receipts. Application tests may assert only observable behavior. ' +
  'Every registered requirement needs at least one required:true executable criterion. For may or should clauses, require the applicability check, retain the original choice and test the selected behavior only when applicable. Missing output cannot decide applicability. ' +
  'QA: preserve existing test.md. Include one fenced acceptance-plan JSON block (opening line three backticks immediately followed by acceptance-plan, closing line three backticks alone). Each file belongs to a single suite. Keep exact executable task commands in the narrative, outside the JSON. Shape: {"criteria":[{"id":"AC-01","requirementId":"REQ-01","taskId":"1.1.1","required":true,"kind":"ui","condition":"observable assertion"}],"policy":{"schemaVersion":2,"tasks":{"Browser/Visual":{"framework":"playwright","level":"acceptance","files":["tests/visual.spec.mjs"],"acceptanceCases":{"AC-01":"exact test title"}}},"integrationGroups":[]}}. Replace example values with current IDs and real assertions. Cover EVERY registered requirement, link each AC to a card for that requirement. Preserve existing AC IDs and REQUIRED rows. Use functional, integration, nonfunctional or ui. Use framework exactly playwright for UI (@playwright/test), node for node:test, or pytest/vitest/jest. Suite keys Module/Name without spaces, files only under tests/, test/, __tests__/ or e2e/. Use automated assertions only. Passing the registered tests is sufficient. No manual checks, evidence files, screenshots or replay steps are required. No commands or setup fields. Register with revise acceptancePlan={"fromTest":true}. ' +
  backgroundAcceptanceInstructions;

export function draftScope(w: RequirementSpecWorkflow) {
  return (
    !w.freezeManifest &&
    (!w.humanConfirmed ||
      (w.triage?.requiresHumanSignOff === false && !w.acceptancePlan)) &&
    !w.handedOffTaskIds.length &&
    ['drafting', 'changes_requested'].includes(w.status) &&
    /^[\w-][\w.-]*$/.test(w.changeId)
  );
}
type Fields = Record<string, unknown>;
function record(x: unknown): Fields {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Fields) : {};
}
function reject(
  errorCode: string,
  fieldPath: string,
  details: Fields = {},
  suggestedRepair = 'Send these fields to qa-visual-verifier for a targeted test.md correction. Preserve valid cases. Retry fromTest only after correction.',
  recoverable = true,
): never {
  const diagnostic = {
    errorCode,
    fieldPath,
    recoverable,
    suggestedRepair,
    ...details,
  };
  throw new ForgeError(
    'VALIDATION_ERROR',
    JSON.stringify(diagnostic),
    400,
    diagnostic,
  );
}
export function planIds(text: string) {
  const reserved = new Set(text.match(/\bAC-[a-zA-Z0-9][\w.-]*/g) ?? []);
  const available: string[] = [];
  for (let i = 1; available.length < 8; i++) {
    const id = 'AC-' + String(i).padStart(2, '0');
    if (!reserved.has(id)) available.push(id);
  }
  return {reserved: [...reserved], available};
}
function unsupportedFields(obj: Fields, allowed: string, path: string) {
  const names = allowed.split(' ');
  return Object.keys(obj)
    .filter(key => !names.includes(key))
    .map(key => ({field: path + '.' + key, reason: 'unsupported_field'}));
}
type DraftFiles = ReturnType<typeof reviewDocuments>;
function linkedCards(w: RequirementSpecWorkflow, docs: DraftFiles) {
  const tasks = parseTasksMarkdown(
    docs.find(d => d.file.endsWith('/tasks.md'))?.content ?? '',
    w.changeId,
  );
  const card = (t: (typeof tasks.tasks)[number]) =>
    docs.find(d => d.file.endsWith('/' + taskCardFile(t.id, t.specFile)))
      ?.content;
  const cards = tasks.tasks.filter(t => card(t) !== undefined);
  const finalInspectionTaskId =
    w.triage?.tier === 'T1'
      ? compactInspectionTask(tasks.tasks, card)
      : undefined;
  return {tasks, cards, card, finalInspectionTaskId};
}
export function planReferences(w: RequirementSpecWorkflow, docs: DraftFiles) {
  const {cards, finalInspectionTaskId} = linkedCards(w, docs);
  const {atoms} = extractAtoms(
    w,
    docs.find(d => d.file.endsWith('/prd.md'))?.content ?? '',
  );
  return {
    ...(finalInspectionTaskId ? {finalInspectionTaskId} : {}),
    tasks: cards.map(t => ({
      taskId: t.id,
      requirements: t.reqIds,
      scope: t.scope,
      verify: t.verifyCommand,
    })),
    requirements: w.requirements.map(({reqId}) => ({
      requirementId: reqId,
      sourceIds: [
        ...new Set(
          atoms.filter(a => a.requirement === reqId).map(a => a.source),
        ),
      ],
    })),
  };
}
function citedChecks(text: string): string[] {
  return text.match(/\bAC-[\w-]+(?:\.[\w-]+)*/g) ?? [];
}

type JointReview = RequirementSpecWorkflow['reviewRounds'][number];

function jointRejection(round: JointReview) {
  const check = round.sourceCheck;
  return (
    round.reviewStage === 'tasks_and_test' &&
    round.outcome === 'changes_requested' &&
    round.effectiveDigest &&
    round.documentDigest &&
    check?.operationId &&
    check.sessionId &&
    check.actualModel &&
    check.token ===
      reviewToken(
        'tasks_and_test',
        round.effectiveDigest,
        round.documentDigest,
      ) &&
    round.replies.some(
      r => r.botId === 'independent-critic' && r.status === 'completed',
    )
  );
}

function sameReviewedCheck(
  w: RequirementSpecWorkflow,
  review: JointReview,
  id: string,
  rechecked: boolean,
) {
  const test = review.baseline?.find(
    d => d.file === 'docs/changes/' + w.changeId + '/test.md',
  );
  if (!test) return false;
  try {
    const prior = record(acceptancePlanBlock(test.content));
    const current = record(w.acceptancePlan);
    const criterion = (plan: Fields) =>
      Array.isArray(plan.criteria)
        ? plan.criteria.find(row => record(row).id === id)
        : undefined;
    const old = criterion(prior);
    const next = criterion(current);
    const {condition: beforeCondition, ...priorBinding} = record(old);
    const {condition, ...binding} = record(next);
    if (
      !priorBinding.required ||
      (!rechecked && condition !== beforeCondition) ||
      sha256Canonical(priorBinding) !== sha256Canonical(binding)
    )
      return false;
    const suites = (plan: Fields) => record(record(plan.policy).tasks);
    const original = Object.entries(suites(prior)).filter(([, suite]) =>
      Object.hasOwn(record(record(suite).acceptanceCases), id),
    );
    return (
      original.length > 0 &&
      original.every(([key, suite]) => {
        const {acceptanceCases: before, ...settings} = record(suite);
        const {acceptanceCases: after, ...now} = record(suites(current)[key]);
        return (
          record(before)[id] === record(after)[id] &&
          sha256Canonical(settings) === sha256Canonical(now)
        );
      })
    );
  } catch {
    return false;
  }
}

function citedAcceptanceCondition(
  review: JointReview,
  finding: RequirementSpecWorkflow['critiqueFindings'][number],
  criteria: readonly unknown[],
) {
  const contract = finding.contract;
  if (!contract) return;
  const ids = new Set(citedChecks(contract.evidence));
  const [id] = ids;
  if (ids.size !== 1 || !id || !citedChecks(contract.closure).includes(id))
    return;
  const criterion = criteria.map(record).find(r => r.id === id);
  const condition = criterion?.condition;
  if (
    !criterion?.required ||
    criterion.requirementId !== contract.requirement ||
    typeof condition !== 'string'
  )
    return;
  if (!citesCondition(review, finding.targetDoc, id, condition)) return;
  for (const [, text] of contract.evidence.matchAll(
    /[“"\x60]([^”"\x60\r\n]{4,500})[”"\x60]/gu,
  )) {
    const quote = text!.replace(/[,，.。]$/u, '').trim();
    if (quote.length >= 4 && condition.includes(quote)) return id;
  }
}

function citesCondition(
  review: JointReview,
  anchor: string,
  id: string,
  condition: string,
) {
  if (!/#L[1-9]\d*(?:-L?[1-9]\d*)?$/.test(anchor)) return false;
  const lines = review.baseline
    ?.find(d => d.file === anchor.split('#')[0])
    ?.content.split(/\r?\n/);
  const {lineStart, lineEnd} = extractLineRangeFromAnchor(anchor);
  if (!lines || lineEnd > lines.length) return false;
  const citation = lines.slice(lineStart - 1, lineEnd).join('\n');
  return (
    citation.includes(JSON.stringify(id)) &&
    citation.includes(JSON.stringify(condition))
  );
}

function implementsReviewedCase(
  w: RequirementSpecWorkflow,
  review: JointReview,
  id: string,
  related?: {requirement: string; evidence: string},
) {
  if (!review.baseline || !formalBootstrap(w)) return false;
  const {tasks, cards, card} = linkedCards(w, [...review.baseline]);
  if (tasks.errors.length) return false;
  let plan;
  try {
    plan = readAcceptancePlan(
      w.acceptancePlan,
      w.requirements.map(r => r.reqId),
    );
  } catch (error) {
    if (error instanceof ForgeError && error.code === 'VALIDATION_ERROR')
      return false;
    throw error;
  }
  const criterion = plan.criteria.find(c => c.id === id && c.required);
  const task = cards.find(t => t.id === criterion?.taskId);
  if (
    !criterion ||
    !task ||
    task.parentId ||
    task.owner !== 'core-builder' ||
    !task.reqIds.includes(criterion.requirementId) ||
    !task.verifyCommand ||
    !card(task)?.includes(task.verifyCommand)
  )
    return false;
  const files = frozenTestFiles(task.verifyCommand);
  const suites = [...plan.suites.values()].filter(s =>
    Object.hasOwn(s.acceptanceCases, id),
  );
  return (
    suites.length === 1 &&
    (!related ||
      (task.reqIds.includes(related.requirement) &&
        plan.criteria.some(
          c =>
            c.required &&
            c.taskId === task.id &&
            c.requirementId === related.requirement &&
            citedChecks(related.evidence).includes(c.id) &&
            Object.hasOwn(suites[0]!.acceptanceCases, c.id),
        ))) &&
    suites[0]!.files.length > 0 &&
    suites[0]!.files.every(
      file => task.scope?.includes(file) && files.includes(file),
    )
  );
}

function conditionReview(w: RequirementSpecWorkflow, docs?: DraftFiles) {
  const head = w.reviewRounds.at(-1);
  const last = w.reviewRounds
    .filter(r => r.reviewStage === 'tasks_and_test')
    .at(-1);
  const ids = new Map<string, string>();
  const corrections = new Set<string>();
  const supplements = new Map<string, string>();
  const carried = new Map<string, ReturnType<typeof currentReviewNotes>>();
  const result = {ids, corrections, carried, supplements};
  if (
    !draftScope(w) ||
    w.status !== 'changes_requested' ||
    !w.userInput ||
    !last ||
    !jointRejection(last) ||
    (last.acceptanceDigest &&
      last.acceptanceDigest !== acceptanceReviewDigest(w)) ||
    (last.requirementDigest &&
      last.requirementDigest !== requirementDigest(w)) ||
    (last !== head &&
      (head?.reviewStage !== 'spec' ||
        head.outcome !== 'approved' ||
        head.effectiveDigest !== last.effectiveDigest ||
        head.requirementDigest !== last.requirementDigest ||
        (head.acceptanceDigest ?? last.acceptanceDigest) !==
          acceptanceReviewDigest(w) ||
        !currentSpecificationApproved(w, docs))) ||
    w.reviewRounds.some(
      r => r.reviewStage === 'tasks_and_test' && r.outcome === 'approved',
    )
  )
    return result;
  const criteria = record(w.acceptancePlan).criteria;
  if (!Array.isArray(criteria)) return result;
  const bindings = new Map(
    criteria.map(c => [record(c).id, record(c).requirementId]),
  );
  // Earlier records lack panelComplete. Reconstruct draft edit eligibility only, never approval.
  const legacyPanel =
    last.panelComplete === undefined &&
    last.participants.length === 4 &&
    last.replies.length === 4 &&
    Object.entries(reviewBotByRole).every(
      ([role, botId]) =>
        last.participants.some(p => p.role === role && p.botId === botId) &&
        last.replies.some(r => r.botId === botId && r.status === 'completed'),
    );
  let pending: ReturnType<typeof pendingAnnotations> | undefined;
  for (const f of w.critiqueFindings) {
    const origin = w.reviewRounds.find(r => r.round === f.round);
    if (
      !origin ||
      !jointRejection(origin) ||
      origin.effectiveDigest !== last.effectiveDigest ||
      origin.requirementDigest !== last.requirementDigest ||
      !origin.replies.some(
        reply => reply.botId === f.authorBotId && reply.status === 'completed',
      ) ||
      f.status !== 'open' ||
      f.severity !== 'blocking' ||
      !w.generatedFiles.some(
        path =>
          path === f.targetDoc.split('#')[0] &&
          path.startsWith('docs/changes/' + w.changeId + '/') &&
          /\/(?:test|tasks\/T[\w.-]+)\.md$/.test(path),
      ) ||
      !f.contract ||
      !['test', 'risk', 'boundary', 'business'].includes(f.contract.category) ||
      !f.contract.closure.trim()
    )
      continue;
    pending ??= pendingAnnotations(w.workspacePath, w.changeId);
    const item = blockingAnnotation(pending, f, f.targetDoc.split('#')[0]!);
    if (!item) continue;
    const citedByOwner =
      (f.contract.category === 'test' &&
        f.authorBotId === reviewBotByRole.qa) ||
      (f.contract.category === 'business' &&
        f.authorBotId === reviewBotByRole.pm);
    const votes = currentReviewVotes(w, item, last);
    const ownerReview =
      citedByOwner &&
      last.panelComplete &&
      last.sourceCheck?.verdict === 'GAP' &&
      !last.diagnostics?.invalid.length &&
      !last.diagnostics?.missing.length &&
      last.requirementDigest === requirementDigest(w) &&
      last.acceptanceDigest === acceptanceReviewDigest(w) &&
      item.filePath.endsWith('/test.md') &&
      !needsAnnotationDecision(item) &&
      item.requiredRoles.includes('critic') &&
      item.requiredRoles.includes(
        f.authorBotId === reviewBotByRole.qa ? 'qa' : 'pm',
      ) &&
      !w.openQuestions.some(q => q.requiresHuman && q.status === 'open') &&
      !votes.some(v => v.stance !== 'revise');
    if (ownerReview && origin === last) {
      const id = citedAcceptanceCondition(last, f, criteria);
      if (
        id &&
        sameReviewedCheck(w, last, id, false) &&
        (f.contract.owner === f.authorBotId ||
          (f.authorBotName === item.raisedByName &&
            f.contract.owner === item.raisedByName) ||
          (f.contract.category === 'test' &&
            f.contract.owner === 'core-builder' &&
            implementsReviewedCase(w, last, id)))
      ) {
        ids.set(id, f.contract.requirement);
        corrections.add(id);
      }
    }
    // A single integration test can exercise two requirements. Only extend its registered assertion.
    if (
      ownerReview &&
      origin !== last &&
      origin.panelComplete &&
      last === head &&
      f.contract.owner === 'core-builder'
    ) {
      const targets = new Set(citedChecks(f.contract.fix));
      const [id] = targets;
      const check = criteria.map(record).find(c => c.id === id);
      const author = f.authorBotId === reviewBotByRole.qa ? 'qa' : 'pm';
      if (
        id &&
        targets.size === 1 &&
        check?.required &&
        typeof check.condition === 'string' &&
        typeof check.requirementId === 'string' &&
        check.requirementId !== f.contract.requirement &&
        citedChecks(f.contract.evidence).includes(id) &&
        citesCondition(origin, f.targetDoc, id, check.condition) &&
        ([author, 'critic'] as const).every(
          role =>
            last.replies.some(
              r =>
                r.botId === reviewBotByRole[role] && r.status === 'completed',
            ) &&
            votes.some(
              v =>
                v.role === role &&
                v.actorId === reviewBotByRole[role] &&
                /\b(?:JSON|acceptance-plan)\b|结构化(?:验收)?(?:条件|计划|断言)/i.test(
                  v.note,
                ) &&
                citedChecks(v.note).includes(id),
            ),
        ) &&
        sameReviewedCheck(w, origin, id, false) &&
        sameReviewedCheck(w, last, id, false) &&
        implementsReviewedCase(w, last, id, f.contract)
      ) {
        ids.set(id, check.requirementId);
        corrections.add(id);
        supplements.set(f.id, id);
      }
    }
    if (f.contract.category === 'business') continue;
    const originalReview =
      f.contract.category === 'test' &&
      ['independent-critic', 'pm-analyst'].includes(f.authorBotId);
    const namedReviewer =
      originalReview &&
      item.filePath.endsWith('/test.md') &&
      (f.contract.owner === f.authorBotId ||
        (item.raisedByName === f.authorBotName &&
          f.contract.owner === f.authorBotName));
    if (
      !namedReviewer &&
      !['qa-visual-verifier', 'core-builder'].includes(f.contract.owner)
    )
      continue;
    const vote = votes.find(
      v => v.role === 'critic' && v.actorId === reviewBotByRole.critic,
    );
    if (vote && vote.stance !== 'revise') continue;
    const references = citedChecks(
      [f.contract.evidence, f.contract.closure].join(' '),
    ).filter(
      ac =>
        bindings.get(ac) === f.contract?.requirement &&
        (!(namedReviewer || last !== head || origin.baseline) ||
          (sameReviewedCheck(
            w,
            origin,
            ac,
            origin !== last && !!vote && citedChecks(vote.note).includes(ac),
          ) &&
            (origin === last || sameReviewedCheck(w, last, ac, false)))),
    );
    if (originalReview)
      for (const ac of references) ids.set(ac, f.contract.requirement);
    if (
      (!last.panelComplete && !legacyPanel) ||
      last.sourceCheck?.verdict !== 'GAP'
    )
      continue;
    // A recheck can substantiate an earlier finding without changing its author or risk classification.
    if (!vote) continue;
    const machine =
      /acceptance-plan|结构化(?:验收)?(?:条件|计划|断言|\s*AC-)|机器(?:验收)?(?:条件|计划|断言)|machine[- ](?:readable|condition|assertion)/i;
    for (const ac of citedChecks(vote.note).filter(id =>
      references.includes(id),
    )) {
      const needsCondition =
        item.filePath.endsWith('/test.md') &&
        machine.test(vote.note) &&
        ((machine.test(f.contract.fix) &&
          citedChecks(f.contract.fix).includes(ac)) ||
          ((legacyPanel || originalReview) &&
            f.contract.category === 'test' &&
            citedChecks(f.contract.evidence).includes(ac)));
      if (
        f.contract.category === 'boundary' &&
        (!needsCondition || !citedChecks(f.contract.evidence).includes(ac))
      )
        continue;
      ids.set(ac, f.contract.requirement);
      if (last !== head && item.filePath.endsWith('/test.md')) {
        carried.set(
          item.id,
          currentReviewNotes(w, item, last).filter(v => v.stance === 'revise'),
        );
      }
      if (needsCondition) corrections.add(ac);
    }
  }
  return result;
}

export function carriedTestObjections(w: RequirementSpecWorkflow) {
  const last = w.reviewRounds.at(-1);
  if (last?.reviewStage === 'spec' && last.outcome === 'approved')
    return conditionReview(w).carried;
}

export function disputedChecks(w: RequirementSpecWorkflow) {
  return conditionReview(w).ids;
}

export function acceptanceResolutions(
  before: RequirementSpecWorkflow,
  registered: RequirementSpecWorkflow,
) {
  if (
    !before.acceptancePlan ||
    !registered.acceptancePlan ||
    before.id !== registered.id ||
    before.reviewRounds.at(-1)?.round !==
      registered.reviewRounds.at(-1)?.round ||
    !registered.revisionDigest
  )
    return;
  const requirements = before.requirements.map(r => r.reqId);
  const original = readAcceptancePlan(
    before.acceptancePlan,
    requirements,
  ).criteria;
  const current = readAcceptancePlan(
    registered.acceptancePlan,
    requirements,
  ).criteria;
  const {ids: disputed, supplements} = conditionReview(before);
  const changed = current.filter(
    c =>
      c.required &&
      disputed.get(c.id) === c.requirementId &&
      original.some(old => old.id === c.id && old.condition !== c.condition),
  );
  const resolutions: Record<string, string> = {};
  for (const finding of before.critiqueFindings) {
    if (finding.status !== 'open' || finding.severity !== 'blocking') continue;
    const contract = finding.contract;
    if (
      !contract ||
      finding.targetDoc.split('#')[0] !==
        'docs/changes/' + before.changeId + '/test.md'
    )
      return;
    const cited = citedChecks(contract.evidence + ' ' + contract.closure);
    const extended = supplements.get(finding.id);
    const edits = changed.filter(c =>
      extended
        ? c.id === extended &&
          original.some(
            old =>
              old.id === c.id && c.condition.startsWith(old.condition + '\n'),
          )
        : c.requirementId === contract.requirement && cited.includes(c.id),
    );
    if (!edits.length) return;
    resolutions[finding.id] = edits
      .map(c => 'test.md · ' + c.id + ' ' + c.condition)
      .join('\n');
  }
  if (Object.keys(resolutions).length) return resolutions;
}

function checkBootstrapBindings(
  w: RequirementSpecWorkflow,
  docs: DraftFiles,
  test: string,
  suites: Fields[],
  {tasks, cards, card: cardText}: ReturnType<typeof linkedCards>,
) {
  if (!formalBootstrap(w)) return;
  const markdown = docs.find(d => d.file.endsWith('/tasks.md'))?.content ?? '';
  if (!usesNodeBootstrap(tasks.tasks)) return;
  const structural = bootstrapTaskIssues(markdown, tasks.tasks, true, docs);
  if (structural.length)
    reject(
      'INVALID_TASK_PLAN',
      'tasks.md',
      {issues: structural},
      'Send the task errors to the architect. Recompile affected cards before retrying QA.',
    );
  const rows = cards.filter(t => !t.parentId);
  const first = initialTask(rows);
  const card = first && cardText(first);
  const issues: string[] = [];
  if (
    !first?.scope ||
    !card ||
    !initialVerification(markdown, first.scope, card, test)
  )
    issues.push(
      'Match the exact bootstrap command in tasks.md, its card and the test.md environment section: ' +
        first?.verifyCommand,
    );
  if (first?.scope?.includes('package.json') && card && first.verifyCommand) {
    const scriptIssues = initialScriptIssues(
      markdown,
      first.scope,
      card,
      first.verifyCommand,
      docs,
    );
    if (scriptIssues.length)
      reject(
        'INVALID_TASK_PLAN',
        taskCardFile(first.id, first.specFile),
        {issues: scriptIssues},
        'Ask the architect to align the initial task card with the declared verification commands.',
      );
  }
  const files = new Map<string, string>();
  const testsByTask = new Map<string, string[]>();
  for (const t of rows) {
    const command = t.verifyCommand ?? '';
    if (
      t.scope?.every(file => file.endsWith('.md')) &&
      command
        .split(' && ')
        .some(step => !test.includes(step) || !cardText(t)?.includes(step))
    )
      issues.push(
        t.id +
          ' requires inherited test steps in both the task card and QA plan: ' +
          command,
      );
    const owned = frozenTestFiles(command).filter(file =>
      t.scope?.includes(file),
    );
    testsByTask.set(t.id, owned);
    for (const file of owned)
      files.set(file, file.includes('.spec.') ? 'playwright' : 'node');
  }
  for (const suite of suites) {
    if (!Array.isArray(suite.files)) continue;
    for (const file of suite.files) {
      if (typeof file !== 'string') continue;
      const expected = files.get(file);
      if (!expected || expected !== suite.framework)
        issues.push(
          file + ' must match a scoped frozen test and its framework.',
        );
      else files.delete(file);
    }
  }
  const missingTests = [...files].map(([file, framework]) => ({
    file,
    framework,
    tasks: rows
      .filter(t => testsByTask.get(t.id)?.includes(file))
      .map(t => t.id),
  }));
  for (const {file} of missingTests)
    issues.push('No TestPilot suite for ' + file);
  return {testsByTask, missingTests, issues};
}

export function acceptancePlanBlock(test: string) {
  const blocks = [
    ...test.matchAll(
      /^\s*\x60{3}acceptance-plan[ \t]*\r?\n([\s\S]*?)^\s*\x60{3}[ \t]*\r?$/gm,
    ),
  ];
  const openings =
    test.match(/^[ \t]*\x60{3}acceptance-plan[ \t]*\r?$/gm)?.length ?? 0;
  if (openings > 1)
    reject(
      'MULTIPLE_PLANS',
      'test.md',
      {openings},
      'Keep exactly one authoritative acceptance-plan block. Preserve the existing cases.',
    );
  if (openings === 1 && !blocks.length)
    reject(
      'UNCLOSED_PLAN',
      'test.md',
      {},
      'End the acceptance-plan JSON with a separate line of three backticks. Preserve all assertions.',
    );
  let source: unknown;
  if (blocks.length === 1) {
    try {
      source = JSON.parse(blocks[0]![1]!);
    } catch (error) {
      const position =
        error instanceof SyntaxError
          ? /position (\d+)/.exec(error.message)?.[1]
          : undefined;
      const length = blocks[0]![1]!.length;
      reject(
        'INVALID_JSON',
        'test.md',
        {
          position: position === undefined ? undefined : Number(position),
          atEnd:
            Number(position) === length ||
            (error instanceof SyntaxError &&
              /unexpected end/i.test(error.message)),
          length,
        },
        'Correct the JSON syntax in the acceptance-plan block. Check balanced braces, arrays and quotes' +
          (Number(position) === length ? ' at the end of the block' : '') +
          '. Preserve the existing plan and assertion text.',
      );
    }
  }
  return source;
}

export function inheritDraftCoverage(before: string, after: string) {
  let prior: Fields, next: Fields;
  try {
    prior = record(acceptancePlanBlock(before));
    next = record(acceptancePlanBlock(after));
  } catch {
    return after;
  }
  if (
    !Array.isArray(prior.criteria) ||
    !Array.isArray(next.criteria) ||
    !next.criteria.length
  )
    return after;
  const incoming = new Set(next.criteria.map(c => record(c).id));
  const ids = prior.criteria.map(c => record(c).id);
  if (
    !ids.some(id => incoming.has(id)) ||
    new Set(ids).size !== ids.length ||
    ids.some(id => typeof id !== 'string')
  )
    return after;
  const omitted = prior.criteria.filter(c => !incoming.has(record(c).id));
  if (!omitted.length) return after;
  const tasks = record(record(next.policy).tasks);
  const oldTasks = record(record(prior.policy).tasks);
  for (const c of omitted) {
    const id = String(record(c).id);
    for (const [name, suite] of Object.entries(oldTasks)) {
      const old = record(suite);
      const cases = record(old.acceptanceCases);
      if (!Object.hasOwn(cases, id)) continue;
      if (!Object.hasOwn(tasks, name)) {
        if (!/^[\w.-]+\/[\w.-]+$/.test(name)) return after;
        tasks[name] = {...old, acceptanceCases: {}};
      }
      const target = record(tasks[name]);
      const bindings = record(target.acceptanceCases);
      if (!Object.hasOwn(bindings, id))
        target.acceptanceCases = {...bindings, [id]: cases[id]};
    }
  }
  next.criteria.push(...omitted);
  return after.replace(
    /^([ \t]*\x60{3}acceptance-plan[ \t]*\r?\n)[\s\S]*?^([ \t]*\x60{3}[ \t]*\r?$)/m,
    (_, start, end) =>
      start +
      JSON.stringify(next) +
      (start.endsWith('\r\n') ? '\r\n' : '\n') +
      end,
  );
}

const ac = dslString(64, 1, /^AC-[A-Za-z0-9][\w.-]*$/);
const condition = dslString(1000, 1);
const narrativeField = dslString(64000, 1);
const narrativePatch = dslObject({narrative: narrativeField});
const planRevision = (allowed?: string[]) =>
  dslObject({
    narrative: narrativeField,
    conditions: dslArray(
      dslObject({id: allowed?.length ? dslChoice(...allowed) : ac, condition}),
      0,
      allowed?.length ?? 100,
    ),
    additions: dslArray(
      dslObject({
        id: ac,
        condition,
        taskId: dslString(80, 1),
        requirementId: dslString(80, 1),
        sourceIds: dslArray(
          dslString(
            80,
            1,
            /^(S[1-9]\d*\.[1-9]\d*|U[1-9]\d*\.[1-9]\d*\.[1-9]\d*)$/,
          ),
          1,
          512,
        ),
        required: dslBoolean,
        kind: dslChoice(...acceptanceKinds),
      }),
      0,
      100,
    ),
    suites: dslArray(
      dslObject({
        name: dslString(120, 1, /^[\w.-]+\/[\w.-]+$/),
        framework: dslChoice('node', 'playwright'),
        level: dslChoice(
          'unit',
          'integration',
          'system',
          'acceptance',
          'regression',
        ),
        files: dslArray(dslString(200, 1), 1, 20),
        cases: dslArray(dslObject({id: ac, title: dslString(250, 1)}), 0, 100),
      }),
      0,
      40,
    ),
  });

export function acceptanceRevision(w: RequirementSpecWorkflow, text: string) {
  if (!draftScope(w) || !w.acceptancePlan) return;
  const last = w.reviewRounds.at(-1);
  const afterApproval = w.userInput && last?.outcome === 'approved';
  const repair =
    w.status === 'changes_requested' &&
    formalBootstrap(w) &&
    last?.reviewStage === 'tasks_and_test' &&
    last.outcome === 'changes_requested';
  if (!afterApproval && !repair) return;
  const header = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(text)?.[0];
  if (!header) return;
  let prior: unknown;
  try {
    prior = acceptancePlanBlock(text);
  } catch {
    return;
  }
  if (!prior || sha256Canonical(prior) !== sha256Canonical(w.acceptancePlan))
    return;
  const previous = record(prior);
  const policy = record(previous.policy);
  const tasks = record(policy.tasks);
  const criteria = previous.criteria;
  if (
    !Array.isArray(criteria) ||
    !criteria.every(
      c =>
        typeof record(c).id === 'string' &&
        typeof record(c).requirementId === 'string',
    ) ||
    !Array.isArray(policy.integrationGroups) ||
    policy.integrationGroups.length ||
    !Object.values(tasks).every(s =>
      ['node', 'playwright'].includes(String(record(s).framework)),
    )
  )
    return;
  const {
    ids: disputed,
    corrections: requested,
    supplements,
  } = conditionReview(w);
  const extend = new Set(supplements.values());
  const schema = planRevision([...disputed.keys()]).json;
  return {
    schema,
    narrativeCorrection: {
      schema: narrativePatch.json,
      instructions:
        'Correct only the REQUIRED mappings in the previous Markdown narrative. Return a JSON object with one field, narrative, containing the complete corrected narrative without YAML or an acceptance-plan block. The host retains the proposed conditions, additions and suites and rechecks the entire draft.',
      complete(prior: unknown, reply: unknown) {
        return {...planRevision().parse(prior), ...narrativePatch.parse(reply)};
      },
    },
    editableConditions: [...disputed.keys()],
    instructions:
      'Include a Runtime Environment section (运行环境), working directory and concrete setup for the verification commands. ' +
      (w.critiqueFindings.some(f => f.severity === 'required')
        ? 'Before summaries, dedicate one narrative line to each REQUIRED finding with exactly one AC, finding ID, requirement ID, task ID and assertion. '
        : '') +
      (extend.size
        ? 'For checks spanning multiple requirements ' +
          JSON.stringify([...extend]) +
          ' put the original condition followed by a newline and the missing assertion in conditions. The host preserves the original condition and all existing requirement, source and suite bindings. '
        : '') +
      (requested.size
        ? 'Review requires machine corrections for ' +
          JSON.stringify([...requested]) +
          '. For condition-only repairs keep the original task, requirement and suite bindings, including shared suites. Return suites:[] and additions:[] when no new check is needed. Do not bind an existing check to an upstream task merely because it consumes its output. '
        : '') +
      (afterApproval
        ? 'Keep all registered suite files and settings unchanged. For newly required source lines append a required criterion under additions and a matching executable case in the owning suite. Group compatible sourceIds on the new criterion. '
        : '') +
      'Revise the existing QA draft as structured JSON. Author the complete Markdown narrative without YAML or an acceptance-plan block. Include exact verification commands, independent responsibilities, executable assertions and evidence. The host preserves the header, IDs, original source links, all registered criteria and policy settings. Supply conditions only for disputed AC IDs ' +
      JSON.stringify([...disputed.keys()]) +
      '. For each disputed machine assertion put the full strengthened condition in conditions. A narrative change alone leaves the executable contract unchanged. Keep each existing test title verbatim. A title is a stable lookup key, not a description to rewrite. If a separate test is needed, add a new required criterion and bind the new title to its new ID. An AC can have additional checks in downstream integration suites for the same requirement. Use [] when unchanged. For a new obligation add an explicit criterion with sourceIds under additions, otherwise []. Omitted suites are inherited unchanged. Return only changed suites under their exact names, framework and level with the current task file paths. The host retains their original AC mappings and titles in each suite. Use cases:[] for no additions; list only additional checks with exact IDs and test titles. Additional Module/Name suites may have empty cases for supplementary checks. Map ui only to Playwright. Retain legacy human_visual entries as context only. Use executable assertions for new acceptance checks. Never add a manual replay, screenshot or recording requirement. Do not move or rename existing assertions. Never invent evidence. No tools. Schema: ' +
      JSON.stringify(schema),
    render(raw: unknown) {
      const {narrative, conditions, additions, suites} =
        planRevision().parse(raw);
      if (
        /^---\s*$/m.test(narrative.split('\n')[0]!) ||
        /^\s*\x60{3}acceptance-plan/m.test(narrative)
      )
        throw Error(
          'Return only the narrative in narrative. The host renders the acceptance plan.',
        );
      const issues: string[] = [];
      const corrections = new Map<string, string>();
      for (const [index, c] of conditions.entries()) {
        const field = 'conditions[' + index + '].id ' + c.id;
        if (corrections.has(c.id))
          issues.push(
            field +
              ' duplicates an earlier condition. Supply one complete assertion per ID.',
          );
        if (!disputed.has(c.id)) {
          const original = criteria.find(old => old.id === c.id);
          issues.push(
            field +
              (original
                ? ' is bound to ' +
                  original.requirementId +
                  ' and is not disputed. Preserve it.'
                : ' is not registered. Use additions for a new criterion.'),
          );
        }
        const original = criteria.find(old => old.id === c.id)?.condition;
        let value = c.condition;
        if (extend.has(c.id) && typeof original === 'string') {
          value = value.trim();
          if (value.startsWith(original))
            value = value.slice(original.length).trim();
          if (!value || original.includes(value))
            issues.push(
              field + ' needs a new assertion beyond the registered condition.',
            );
          if (original.length + 1 + value.length > 1000)
            issues.push(
              field +
                ' supplement exceeds the 1000 character total limit. Keep the registered text and add a separate executable criterion if necessary.',
            );
          value = original + '\n' + value;
        }
        corrections.set(c.id, value);
      }
      if (issues.length)
        issues.push(
          'Only explicitly disputed draft conditions can be corrected: ' +
            JSON.stringify([...disputed.keys()]) +
            '. Leave conditions empty when no IDs are listed. To check the same obligation at a downstream boundary, add its case under the downstream suite. Use additions for a distinct requirement assertion.',
        );
      const missingCorrections = criteria.filter(
        c =>
          requested.has(c.id) &&
          c.requirementId === disputed.get(c.id) &&
          (!corrections.has(c.id) ||
            corrections.get(c.id)?.trim() === c.condition),
      );
      if (missingCorrections.length)
        issues.push(
          'The independent recheck still requires machine assertions. Supply the complete updated condition under conditions for ' +
            missingCorrections.map(c => c.id).join(', ') +
            '. Editing only the narrative leaves the same gap.',
        );
      const entries = suites.map(({name, framework, level, files, cases}) => {
        const prior = record(tasks[name]);
        if (
          Object.hasOwn(tasks, name) &&
          (prior.framework !== framework || prior.level !== level)
        )
          issues.push(
            'Retain the registered suite framework and level: ' +
              JSON.stringify({
                name,
                framework: prior.framework,
                level: prior.level,
              }),
          );
        const previousCases = record(prior.acceptanceCases);
        const updates = Object.fromEntries(cases.map(c => [c.id, c.title]));
        if (Object.keys(updates).length !== cases.length)
          issues.push('Duplicate case ID in ' + name);
        for (const {id, title} of cases) {
          if (Object.hasOwn(previousCases, id) && previousCases[id] !== title)
            issues.push(
              'Keep the original test title. Omit existing mappings from cases. For a separate new assertion use additions with a new ID and bind its exact title in the owning suite. Original: ' +
                JSON.stringify({name, id, title: previousCases[id]}),
            );
        }
        return [
          name,
          {
            ...prior,
            framework,
            level,
            files,
            acceptanceCases: {...previousCases, ...updates},
          },
        ];
      });
      const replacement = Object.fromEntries(entries);
      if (Object.keys(replacement).length !== suites.length)
        issues.push('Duplicate suite name.');
      const merged = {...policy, tasks: {...tasks, ...replacement}};
      try {
        readJointTestPolicy(JSON.stringify(merged));
      } catch (error) {
        issues.push(
          'Retain valid suite settings and a single owner per executable file. ' +
            String(error),
        );
      }
      if (issues.length) throw Error(issues.join('\n'));
      const plan = {
        ...previous,
        criteria: [
          ...criteria.map(c =>
            corrections.has(c.id)
              ? {...c, condition: corrections.get(c.id)}
              : c,
          ),
          ...additions,
        ],
        policy: merged,
      };
      const nl = header.includes('\r\n') ? '\r\n' : '\n';
      return (
        header +
        [
          narrative,
          '',
          '\x60\x60\x60acceptance-plan',
          JSON.stringify(plan),
          '\x60\x60\x60',
          '',
        ]
          .join('\n')
          .replace(/\r?\n/g, nl)
      );
    },
  };
}

export function compileDraft(
  w: RequirementSpecWorkflow,
  input: unknown,
  docs: ReturnType<typeof reviewDocuments>,
) {
  if (!currentSpecificationApproved(w, docs))
    reject(
      'UPSTREAM_CHANGED',
      'workflowId',
      {},
      'Check the changed upstream files and obtain a current independent spec review before registering the plan. Preserve the QA draft.',
      false,
    );
  const test = docs.find(d => d.file.endsWith('/test.md'))?.content ?? '';
  if (!test.trim())
    reject('MISSING_TEST', 'test.md', {expectedSchema: planInstructions});
  const fromTest = record(input).fromTest === true;
  if (fromTest) {
    const extra = unsupportedFields(
      record(input),
      'fromTest',
      'acceptancePlan',
    );
    if (extra.length)
      reject('UNSUPPORTED_FIELD', extra[0]!.field, {
        allowedFields: 'fromTest',
        invalidFields: extra,
      });
  }
  const source = acceptancePlanBlock(test);
  const plan = record(fromTest ? source : structuredClone(input));
  const policy = record(plan.policy);
  const groups = Array.isArray(policy.integrationGroups)
    ? policy.integrationGroups.map(record)
    : [];
  const suites = [
    ...Object.values(record(policy.tasks)),
    ...groups.map(g => g.suite),
  ].map(record);
  for (const suite of suites) {
    if (suite.framework === '@playwright/test') suite.framework = 'playwright';
    if (suite.framework === 'node:test') suite.framework = 'node';
  }
  const linked = linkedCards(w, docs);
  const {tasks, cards, card, finalInspectionTaskId} = linked;
  const suiteNames = Object.keys(record(policy.tasks));
  const suitePath = (i: number) =>
    i < suiteNames.length
      ? 'policy.tasks.' + suiteNames[i]
      : 'policy.integrationGroups[' + (i - suiteNames.length) + '].suite';
  const invalidFields = [
    ...unsupportedFields(
      plan,
      'criteria policy visualNotApplicable',
      'acceptancePlan',
    ),
    ...unsupportedFields(
      policy,
      'schemaVersion tasks integrationGroups strategy',
      'policy',
    ),
    ...suites.flatMap((suite, i) =>
      unsupportedFields(
        suite,
        'framework level files timeoutMs afterCoding scenario expectedBehavior acceptanceCases minLineCoverage minBranchCoverage',
        suitePath(i),
      ),
    ),
    ...groups.flatMap((group, i) =>
      unsupportedFields(
        group,
        'id tasks dependsOn earlyCoding maxAttempts suite',
        'policy.integrationGroups[' + i + ']',
      ),
    ),
  ];
  if (Array.isArray(plan.criteria)) {
    for (const [index, item] of plan.criteria.slice(0, 100).entries()) {
      const c = record(item);
      const path = 'criteria[' + index + ']';
      invalidFields.push(
        ...unsupportedFields(
          c,
          'id taskId requirementId required kind condition tableCheck sourceIds',
          path,
        ),
      );
      if (c.tableCheck === undefined) continue;
      const field = path + '.tableCheck';
      if (
        !c.tableCheck ||
        typeof c.tableCheck !== 'object' ||
        Array.isArray(c.tableCheck)
      )
        invalidFields.push({field, reason: 'expected_object'});
      else
        invalidFields.push(
          ...unsupportedFields(
            record(c.tableCheck),
            'file operation expected addends column',
            field,
          ),
        );
    }
  }
  const reqs = w.requirements.map(r => r.reqId);
  const tasksComplete =
    !tasks.errors.length &&
    cards.length > 0 &&
    reqs.length > 0 &&
    tasks.tasks.every(
      t => t.checked || (t.parentId && !t.specFile) || cards.includes(t),
    );
  const execution = tasksComplete
    ? checkBootstrapBindings(w, docs, test, suites, linked)
    : undefined;
  const diagnostics = {
    ...(invalidFields.length ? {invalidFields} : {}),
    ...(execution?.missingTests.length
      ? {missingTests: execution.missingTests}
      : {}),
    ...(execution?.issues.length ? {executionIssues: execution.issues} : {}),
  };
  const issues = suiteIssues(record(policy.tasks));
  if ('visualNotApplicable' in policy)
    issues.push(
      'Remove policy.visualNotApplicable. Only use a top-level string when no browser suite exists.',
    );
  if (
    groups.some(
      g =>
        typeof g.suite !== 'object' ||
        !Array.isArray(g.tasks) ||
        g.tasks.some(t => !Object.hasOwn(record(policy.tasks), String(t))),
    )
  )
    issues.push(
      'integrationGroups is [] unless grouping existing unit suites. Each group requires tasks:[Module/Name,...], earlyCoding:[] and a distinct suite object. Keep integration cases in ordinary integration suites when no bottom-up group is needed.',
    );
  if (w.userInput && Array.isArray(plan.criteria)) {
    const unmapped: string[] = [];
    const invalidTasks: string[] = [];
    for (const item of plan.criteria.slice(0, 100)) {
      const c = record(item);
      if (typeof c.id !== 'string') continue;
      if (
        c.required === true &&
        c.kind !== 'human_visual' &&
        !suites.some(s =>
          Object.hasOwn(record(s.acceptanceCases), String(c.id)),
        )
      )
        unmapped.push(c.id);
      if (
        typeof c.taskId === 'string' &&
        !cards.some(
          t =>
            t.id ===
              String(c.taskId)
                .trim()
                .replace(/^Task-(?=\d)/i, '') &&
            t.reqIds.includes(String(c.requirementId)),
        )
      )
        invalidTasks.push(c.id);
    }
    if (issues.length || unmapped.length > 0) {
      if (unmapped.length)
        issues.push(
          'Missing executable acceptanceCases for ' + unmapped.join(', '),
        );
      if (invalidTasks.length)
        issues.push(
          'Use registered task/requirement pairs for ' +
            invalidTasks.join(', '),
        );
    }
  }
  if (issues.length)
    reject('INVALID_MAPPING', 'policy.tasks', {
      issues,
      ...diagnostics,
      bindings: Array.isArray(plan.criteria)
        ? plan.criteria.slice(0, 100).map((item, i) => {
            const c = record(item);
            return {
              field: 'criteria[' + i + ']',
              ac: c.id,
              task: c.taskId,
              requirement: c.requirementId,
              sourceIds: c.sourceIds,
              suites: suites.flatMap((s, index) =>
                Object.hasOwn(record(s.acceptanceCases), String(c.id))
                  ? [
                      {
                        name:
                          Object.keys(record(policy.tasks))[index] ??
                          'integration',
                        files: s.files,
                        title: record(s.acceptanceCases)[String(c.id)],
                      },
                    ]
                  : [],
              ),
            };
          })
        : [],
      expectedSchema: planInstructions,
    });

  if (
    plan.visualNotApplicable !== undefined &&
    typeof plan.visualNotApplicable !== 'string'
  )
    reject('INVALID_VISUAL_REASON', 'visualNotApplicable', {
      expectedSchema: planInstructions,
    });
  const allowedIds = cards.map(t => t.id);
  if (!tasksComplete) reject('INCOMPLETE_TASKS', 'tasks.md', {allowedIds});
  const compact = w.userInput && w.triage?.tier === 'T1' && !w.freezeManifest;
  if (!w.freezeManifest) {
    const issues = docs.flatMap(d =>
      /\/(?:test\.md|tasks\.md|tasks\/[^/]+\.md)$/.test(d.file)
        ? backgroundPlanIssues(d.file, d.content)
        : [],
    );
    if (issues.length)
      reject(
        'INVALID_TASK_PLAN',
        'test.md',
        {issues},
        backgroundAcceptanceInstructions,
      );
  }
  if (compact) {
    const markdown = docs.find(d => d.file.endsWith('/tasks.md'))!.content;
    const issues = [
      ...compactPlanIssues(markdown, tasks.tasks),
      ...cards
        .filter(t => !t.checked)
        .flatMap(t => compactCardIssues(markdown, t, card(t)!)),
    ];
    if (issues.length)
      reject(
        'INVALID_TASK_PLAN',
        'tasks.md',
        {issues},
        'Ask the architect to keep module automation and consolidate all background checks in the final task. Synchronize its card before QA.',
      );
    const duplicates = compactTestIssues(
      test,
      tasks.tasks,
      finalInspectionTaskId,
    );
    if (duplicates.length)
      reject(
        'INVALID_MAPPING',
        'test.md',
        {issues: duplicates, finalInspectionTaskId},
        'Keep module commands and automated assertions. Move repeated browser procedures to the final integrated inspection in test.md. Preserve every scenario and AC binding.',
      );
  }
  if (
    !Array.isArray(plan.criteria) ||
    !plan.criteria.length ||
    plan.criteria.length > 100
  )
    reject('INVALID_PLAN', 'criteria', {
      expectedSchema: planInstructions,
      allowedIds: reqs,
    });
  const criteria = plan.criteria.map(item => {
    const c = record(item);
    if (typeof c.taskId === 'string')
      c.taskId = c.taskId.trim().replace(/^Task-(?=\d)/i, '');
    return c;
  });
  if (policy.schemaVersion !== 2)
    reject('INVALID_POLICY', 'policy.schemaVersion', {expectedSchema: 2});
  const rows = requiredBindingRows(w.critiqueFindings, docs);
  const links = rows.flatMap(r => (r.binding ? [r.binding] : []));
  for (const link of links) {
    if (!/^AC-\d+$/.test(link.test)) continue;
    const sameId = (id: unknown) =>
      typeof id === 'string' &&
      id.trim().replace(/^ac-?(\d+)$/i, 'AC-$1') === link.test;
    const matches = criteria.filter(c => sameId(c.id));
    if (matches.length !== 1 || matches[0]?.taskId !== link.task) continue;
    const criterion = matches[0]!;
    criterion.id = link.test;
    for (const suite of suites) {
      const cases = record(suite.acceptanceCases);
      const ids = Object.keys(cases).filter(sameId);
      if (ids.length === 1 && ids[0] !== link.test) {
        cases[link.test] = cases[ids[0]!];
        delete cases[ids[0]!];
      }
    }
  }
  const missingRequirementIds = reqs.filter(
    id => !criteria.some(c => c.required === true && c.requirementId === id),
  );
  const requiredRows = rows.flatMap(
    ({id, requirement, task, references, misplaced, assigned, binding}) => {
      const ambiguous =
        draftScope(w) &&
        (references[0]?.inPlan ||
          references[0]?.acs.length !== 1 ||
          references.some(
            r => !r.inPlan && r.acs.length === 1 && r.acs[0] !== binding?.test,
          ));
      const candidates = criteria.flatMap(c => {
        if (
          !assigned ||
          c.required !== true ||
          c.taskId !== task ||
          c.requirementId !== requirement ||
          typeof c.id !== 'string'
        )
          return [];
        const ac = c.id;
        const cases = suites.flatMap((s, i) => {
          const titles = record(s.acceptanceCases);
          return Object.hasOwn(titles, ac)
            ? [{suite: suiteNames[i] ?? suitePath(i), title: titles[ac]}]
            : [];
        });
        return cases.length
          ? [{id: ac, ...(c.sourceIds ? {sourceIds: c.sourceIds} : {}), cases}]
          : [];
      });
      if (binding && !ambiguous && candidates.some(c => c.id === binding.test))
        return [];
      const reason = !assigned
        ? 'task_card'
        : !binding
          ? 'missing'
          : ambiguous
            ? 'ambiguous'
            : 'criterion';
      return [
        {
          id,
          requirement,
          task,
          reason,
          references,
          ...(misplaced.length ? {misplaced} : {}),
          candidates,
        },
      ];
    },
  );
  const missingRequiredIds = requiredRows.map(r => r.id);
  const missingBrowser = criteria.filter(
    c =>
      c.kind === 'ui' &&
      !suites.some(
        s =>
          s.framework === 'playwright' &&
          Array.isArray(s.files) &&
          s.files.length &&
          Object.hasOwn(record(s.acceptanceCases), String(c.id)),
      ),
  );
  const missingConfiguration = missingBrowser.length
    ? [
        'policy.tasks.<Module/Name>.framework=playwright',
        'files',
        'acceptanceCases',
      ]
    : [];
  const invalidMappings = suites.flatMap((suite, i) => {
    const path = suitePath(i);
    return Object.entries(record(suite.acceptanceCases)).flatMap(
      ([ac, title]) => {
        const reason = invalidCaseBinding(
          criteria.find(c => c.id === ac),
          suite.framework,
        );
        return reason
          ? [
              {
                field: path + '.acceptanceCases.' + ac,
                ac,
                framework: suite.framework,
                title,
                reason,
              },
            ]
          : [];
      },
    );
  });
  const gaps = {
    ...diagnostics,
    ...(invalidMappings.length ? {invalidMappings} : {}),
    missingRequirementIds,
    ...(missingRequirementIds.length
      ? {
          optionalOnly: criteria
            .filter(
              c =>
                c.required === false &&
                missingRequirementIds.includes(String(c.requirementId)),
            )
            .map(c => ({
              requirementId: c.requirementId,
              id: c.id,
              taskId: c.taskId,
            })),
        }
      : {}),
    missingRequiredIds,
    ...(requiredRows.length ? {requiredRows} : {}),
    missingConfiguration,
    affected: missingBrowser.map(c => ({
      field: 'criteria[' + criteria.indexOf(c) + '].id',
      ac: c.id,
      requirement: c.requirementId,
      task: c.taskId,
      sourceIds: c.sourceIds,
      actual: suites.flatMap((s, i) =>
        Object.hasOwn(record(s.acceptanceCases), String(c.id))
          ? [
              {
                suite:
                  Object.keys(record(policy.tasks))[i] ??
                  'integrationGroups[' +
                    (i - Object.keys(record(policy.tasks)).length) +
                    '].suite',
                framework: s.framework,
                files: s.files,
                title: record(s.acceptanceCases)[String(c.id)],
              },
            ]
          : [],
      ),
      expected:
        'Map this ID to its exact executable title in the owning Playwright suite with task test files. Preserve other mappings.',
    })),
  };
  if (invalidFields.length)
    reject(
      invalidFields[0]!.reason === 'unsupported_field'
        ? 'UNSUPPORTED_FIELD'
        : 'INVALID_MAPPING',
      invalidFields[0]!.field,
      {...gaps, expectedSchema: planInstructions},
      'Repair all listed fields and test mappings together. Put task commands in the narrative. tableCheck is an object only for actual table assertions, otherwise omit it. Keep exact titles, source links and prior assertions. Map each missing test file once to its framework. UI cases stay in Playwright. Use separate module checks for Node.',
    );
  for (const [i, c] of criteria.entries()) {
    const path = 'criteria[' + i + ']';
    if (
      typeof c.id !== 'string' ||
      !/^AC-(?!ID$)[A-Za-z0-9][\w.-]*$/i.test(c.id) ||
      criteria.some(other => other !== c && other.id === c.id)
    )
      reject('INVALID_AC', path + '.id', {
        ...gaps,
        invalidId: c.id,
        allowedIds: [...links.map(l => l.test), ...planIds(test).available],
        expectedSchema: 'AC-01, AC-02, ...',
      });
    if (typeof c.requirementId !== 'string' || !reqs.includes(c.requirementId))
      reject('INVALID_REQUIREMENT', path + '.requirementId', {
        ...gaps,
        invalidId: c.requirementId,
        allowedIds: reqs,
      });
    const valid = cards
      .filter(t => t.reqIds.includes(String(c.requirementId)))
      .map(t => t.id);
    if (typeof c.taskId !== 'string' || !valid.includes(c.taskId))
      reject('INVALID_TASK', path + '.taskId', {
        ...gaps,
        invalidId: c.taskId,
        allowedIds: valid,
      });
  }
  const narrativeOnly =
    requiredRows.length > 0 &&
    requiredRows.every(
      r =>
        (r.reason === 'missing' || r.reason === 'ambiguous') &&
        r.candidates.length,
    );
  const rejectRows = () =>
    reject(
      'REQUIRED_TRACE',
      'test.md',
      {...gaps, narrativeOnly},
      'Use one dedicated narrative line per REQUIRED finding before any summaries. Include the single intended AC, finding ID, exact requirement and task ID, and the assertion. Keep distinct findings on separate lines. Do not infer the mapping from mention order. Preserve valid criteria, source IDs, suites and titles. ' +
        (requiredRows.some(r => r.reason === 'task_card')
          ? 'Have the architect link the finding on its implementation task card with the required owner and requirement.'
          : 'Do not embed the acceptance-plan block in the narrative field.'),
    );
  if (!narrativeOnly && requiredRows.some(r => r.reason !== 'criterion'))
    rejectRows();
  if (
    missingRequirementIds.length ||
    (!narrativeOnly && missingRequiredIds.length) ||
    missingConfiguration.length
  )
    reject('INCOMPLETE_COVERAGE', 'criteria', {
      ...gaps,
      allowedIds: reqs,
      expectedSchema: planInstructions,
    });
  if (invalidMappings.length)
    reject(
      'INVALID_MAPPING',
      invalidMappings[0]!.field,
      gaps,
      'Repair each listed mapping. A UI criterion may appear only in Playwright suites. Keep its valid browser case and exact title. Preserve separate module checks with their own executable criteria. Do not remove coverage or weaken an assertion.',
    );
  try {
    readAcceptancePlan(plan, reqs);
    if (!narrativeOnly) requiredAcceptance({...w, acceptancePlan: plan}, docs);
  } catch (e) {
    reject('INVALID_MAPPING', 'policy', {
      ...gaps,
      reason: String(e),
      expectedSchema: planInstructions,
    });
  }
  if (execution?.issues.length)
    reject(
      'INCOMPATIBLE_EXECUTION',
      'test.md',
      {
        ...gaps,
        issues: execution.issues,
        missingTests: execution.missingTests,
        tasks: planReferences(w, docs).tasks,
      },
      'Keep required criteria and exact titles. Map every test file once under the matching framework. Keep UI criteria in Playwright and use independent module assertions for Node. Align the narrative with the approved task commands.',
    );
  const testsByTask = execution?.testsByTask;
  if (
    !source ||
    (!fromTest && sha256Canonical(source) !== sha256Canonical(input))
  )
    reject('STALE_SOURCE', 'test.md', {expectedSchema: planInstructions});
  if (w.acceptancePlan) {
    const previous = record(w.acceptancePlan);
    const oldPolicy = record(previous.policy);
    const entries = Object.entries(record(oldPolicy.tasks));
    const last = w.reviewRounds.at(-1);
    const remap =
      w.status === 'changes_requested' &&
      last?.reviewStage === 'tasks_and_test' &&
      last.outcome === 'changes_requested' &&
      w.critiqueFindings.some(
        f =>
          f.status === 'open' &&
          f.severity === 'blocking' &&
          f.targetDoc.split('#')[0]?.endsWith('/test.md'),
      );
    const hasCase = (suite: Fields, id: string) =>
      Object.hasOwn(record(suite.acceptanceCases), id);
    const scoped = (id: string, s: Fields) => {
      const check = criteria.find(c => c.id === id);
      const files = s.files;
      return (
        !!check &&
        Array.isArray(files) &&
        files.length > 0 &&
        cards.some(
          t =>
            (t.id === check.taskId ||
              (formalBootstrap(w) &&
                t.reqIds.includes(String(check.requirementId)) &&
                taskDependencies(t, cards).has(String(check.taskId)))) &&
            files.every(file => t.scope?.includes(file)),
        )
      );
    };
    const originalChecks: Fields[] = [];
    const {ids: disputed, corrections, supplements} = conditionReview(w, docs);
    const extend = new Set(supplements.values());
    const groupedConditions = new Set<string>();
    for (const [id, old] of entries) {
      const prior = record(old);
      const current = record(record(policy.tasks)[id]);
      const {acceptanceCases: before, ...settings} = prior;
      const {acceptanceCases: after, ...nextSettings} = current;
      const cases = Object.keys(record(before));
      if (
        sha256Canonical(settings) === sha256Canonical(nextSettings) &&
        cases.every(ac => record(before)[ac] === record(after)[ac]) &&
        Object.keys(record(after)).every(
          ac => hasCase(prior, ac) || (draftScope(w) && scoped(ac, current)),
        )
      ) {
        const files = current.files;
        if (
          (remap || corrections.size > 0) &&
          testsByTask &&
          Array.isArray(files) &&
          files.length > 1 &&
          sha256Canonical(prior) === sha256Canonical(current)
        ) {
          const owners = cases.map(ac => {
            const task = criteria.find(c => c.id === ac)?.taskId;
            const tests = typeof task === 'string' && testsByTask.get(task);
            return {
              ac,
              files: tests ? tests.filter(file => files.includes(file)) : [],
            };
          });
          if (files.every(file => owners.some(o => o.files.includes(file))))
            for (const owner of owners)
              if (
                owner.files.length &&
                corrections.has(owner.ac) &&
                suites.filter(s => hasCase(s, owner.ac)).length === 1
              )
                groupedConditions.add(owner.ac);
        }
        continue;
      }
      const missing = !remap
        ? cases
        : cases.filter(
            ac =>
              !suites.some(s => {
                if (!hasCase(s, ac) || !scoped(ac, s)) return false;
                if (
                  formalBootstrap(w) &&
                  record(s.acceptanceCases)[ac] !==
                    record(prior.acceptanceCases)[ac]
                )
                  return false;
                const {
                  files: _files,
                  acceptanceCases: _cases,
                  framework,
                  ...constraints
                } = prior;
                return (
                  (s.framework === framework ||
                    (framework === 'node' && s.framework === 'playwright')) &&
                  Object.entries(constraints).every(([k, v]) => s[k] === v)
                );
              }),
          );
      if (!cases.length || missing.length)
        originalChecks.push({
          suite: id,
          framework: prior.framework,
          level: prior.level,
          cases: missing.map(ac => ({
            id: ac,
            title: record(prior.acceptanceCases)[ac],
          })),
        });
    }
    const preserve = Array.isArray(previous.criteria)
      ? previous.criteria.map(record).flatMap(old => {
          const current = criteria.find(c => c.id === old.id);
          if (current && sha256Canonical(current) === sha256Canonical(old))
            return [];
          const before = {...old};
          if (
            current &&
            typeof old.id === 'string' &&
            (remap || disputed.has(old.id))
          ) {
            const ac = old.id;
            const dest = suites.find(s => hasCase(s, ac) && scoped(ac, s));
            if (
              (dest || groupedConditions.has(ac)) &&
              disputed.get(ac) === old.requirementId &&
              old.taskId === current.taskId &&
              current.required === true &&
              typeof current.condition === 'string' &&
              current.condition.trim() &&
              (!extend.has(ac) ||
                (typeof old.condition === 'string' &&
                  current.condition.startsWith(old.condition + '\n') &&
                  current.condition.slice(old.condition.length).trim())) &&
              !/\b(?:skip|waive|disable|ignore)\b|跳过|豁免|无需验收/i.test(
                current.condition,
              )
            )
              before.condition = current.condition;
            if (dest && remap) {
              if (!formalBootstrap(w)) before.taskId = current.taskId;
              const files = dest.files;
              if (
                Array.isArray(files) &&
                typeof before.condition === 'string'
              ) {
                for (const file of files)
                  if (
                    typeof file === 'string' &&
                    /\.(spec|test)\.[^.]+$/.test(file)
                  ) {
                    const alias = file.replace(
                      /\.(spec|test)(?=\.[^.]+$)/,
                      file.includes('.spec.') ? '.test' : '.spec',
                    );
                    before.condition = String(before.condition).replaceAll(
                      alias,
                      file,
                    );
                  }
              }
            }
          }
          return current && sha256Canonical(current) === sha256Canonical(before)
            ? []
            : [before];
        })
      : [];
    if (
      preserve.length ||
      originalChecks.length ||
      sha256Canonical(oldPolicy.integrationGroups ?? []) !==
        sha256Canonical(policy.integrationGroups ?? [])
    )
      reject(
        'CONTRACT_CHANGE',
        'acceptancePlan',
        {
          ...gaps,
          preserve,
          changedSuites: originalChecks.length > 0,
          originalChecks,
          disputedConditions: [...disputed.keys()],
        },
        remap
          ? 'Restore the listed criteria. A current independent rejection permits QA to correct only its disputed condition and executable check in this unapproved draft. Keep all obligations and bindings. Only rebind cases to authorized task files with equivalent or stronger execution. For genuine requirement conflicts use impact analysis.'
          : 'Append new obligations as separate required criteria with sourceIds and executable cases in their scoped suites. Preserve registered criteria, titles, files and settings. Replacing checks requires impact analysis and explicit change review.',
        remap,
      );
  }
  requireTrace({...w, acceptancePlan: plan}, docs, 'tasks_and_test');
  if (narrativeOnly) rejectRows();
  return plan;
}

export function validDraft(w: RequirementSpecWorkflow, input: unknown) {
  if (!draftScope(w)) return false;
  try {
    compileDraft(w, input, reviewDocuments(w));
    return true;
  } catch {
    return false;
  }
}

export function inspectDraft(
  w: RequirementSpecWorkflow,
  docs: DraftFiles = reviewDocuments(w),
) {
  try {
    const plan = compileDraft(w, {fromTest: true}, docs);
    return {
      diagnostic: undefined,
      needsRegistration:
        sha256Canonical(plan) !== sha256Canonical(w.acceptancePlan ?? null),
    };
  } catch (e) {
    if (e instanceof ForgeError && e.details?.errorCode)
      return {diagnostic: e.details, needsRegistration: false};
    throw e;
  }
}
export function draftDiagnostic(w: RequirementSpecWorkflow, docs?: DraftFiles) {
  return inspectDraft(w, docs).diagnostic;
}
export function preflightDraft(
  store: Pick<ForgeStore, 'getMeta' | 'setMeta'>,
  wf: RequirementSpecWorkflow,
  input: unknown,
) {
  if (!draftScope(wf))
    reject(
      'PROTECTED_PLAN',
      'workflowId',
      {},
      'Use formal change control.',
      false,
    );
  const docs = reviewDocuments(wf);
  const key = 'acceptance-repairs:' + wf.id;
  const digest = sha256Canonical([docs, wf.acceptancePlan ?? null]);
  const history = store.getMeta<{digest: string; attempts: string[]}>(key);
  const attempts = history?.digest === digest ? history.attempts : [];
  const stamp = sha256Canonical(input ?? null);
  try {
    return compileDraft(wf, input, docs);
  } catch (error) {
    if (
      error instanceof ForgeError &&
      error.details?.errorCode === 'UPSTREAM_CHANGED'
    )
      throw error;
    if (attempts.includes(stamp))
      reject(
        'REPAIR_REQUIRED',
        'acceptancePlan',
        {},
        'Stop retrying. Delegate targeted test.md correction to qa-visual-verifier before resubmitting.',
        false,
      );
    if (attempts.length >= 3)
      reject(
        'REPAIR_LIMIT',
        'acceptancePlan',
        {},
        'Stop re-submission. Inspect the current QA draft and change only the invalid fields.',
        false,
      );
    store.setMeta(key, {digest, attempts: [...attempts, stamp]});
    throw error;
  }
}
