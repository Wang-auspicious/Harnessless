import {requireTrace, extractAtoms} from './requirement-trace.ts';
import {suiteIssues} from '../verification/testing/qa-lead.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import {ForgeError} from '../../shared/errors.ts';
import {sha256Canonical} from '../core/canonical-json.ts';
import {parseTasksMarkdown} from '../orchestration/spec-task-graph.ts';
import {readAcceptancePlan} from '../verification/testing/acceptance-plan.ts';
import {
  currentSpecificationApproved,
  reviewDocuments,
} from './change-package-documents.ts';
import {requiredAcceptance, requiredBindings} from './review-scope.ts';

export const planInstructions =
  'QA: preserve existing test.md. Include one fenced acceptance-plan JSON block (opening line three backticks immediately followed by acceptance-plan). Shape: {"criteria":[{"id":"AC-01","requirementId":"REQ-01","taskId":"1.1.1","required":true,"kind":"ui","condition":"observable assertion"}],"policy":{"schemaVersion":2,"tasks":{"Browser/Visual":{"framework":"playwright","level":"acceptance","files":["tests/visual.spec.mjs"],"acceptanceCases":{"AC-01":"exact test title"}}},"integrationGroups":[]}}. Replace example values with current IDs and real assertions. Cover EVERY registered requirement, link each AC to a card for that requirement. Preserve existing AC IDs and REQUIRED rows. Use functional, integration, nonfunctional, ui or human_visual. Use framework exactly playwright for UI (@playwright/test), node for node:test, or pytest/vitest/jest. Suite keys Module/Name without spaces, files only under tests/, test/, __tests__/ or e2e/. Manual checks remain in the narrative. No manual framework, no human_visual in automated mappings. Only when no browser suite exists, supply a top-level visualNotApplicable string. No commands or setup fields. Register with revise acceptancePlan={"fromTest":true}.';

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
function keys(obj: Fields, allowed: string, path: string) {
  const invalid = Object.keys(obj).find(k => !allowed.split(' ').includes(k));
  if (invalid !== undefined)
    reject('UNSUPPORTED_FIELD', path + '.' + invalid, {
      allowedFields: allowed,
      expectedSchema: planInstructions,
    });
}
type DraftFiles = ReturnType<typeof reviewDocuments>;
function linkedCards(w: RequirementSpecWorkflow, docs: DraftFiles) {
  const tasks = parseTasksMarkdown(
    docs.find(d => d.file.endsWith('/tasks.md'))?.content ?? '',
    w.changeId,
  );
  const cards = tasks.tasks.filter(t =>
    docs.some(d =>
      d.file.endsWith(
        '/' +
          (t.specFile ||
            'tasks/' + (/^T/i.test(t.id) ? t.id : 'Task-' + t.id) + '.md'),
      ),
    ),
  );
  return {tasks, cards};
}
export function planReferences(w: RequirementSpecWorkflow, docs: DraftFiles) {
  const {cards} = linkedCards(w, docs);
  const {atoms} = extractAtoms(
    w,
    docs.find(d => d.file.endsWith('/prd.md'))?.content ?? '',
  );
  return {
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
export function disputedChecks(w: RequirementSpecWorkflow) {
  const last = w.reviewRounds.at(-1);
  const ids = new Map<string, string>();
  if (
    !draftScope(w) ||
    w.status !== 'changes_requested' ||
    !w.userInput ||
    !last?.sourceCheck?.operationId ||
    !last.sourceCheck.sessionId ||
    !last.sourceCheck.actualModel ||
    last.reviewStage !== 'tasks_and_test' ||
    last.outcome !== 'changes_requested' ||
    !last.replies.some(
      r => r.botId === 'independent-critic' && r.status === 'completed',
    ) ||
    w.reviewRounds.some(
      r => r.reviewStage === 'tasks_and_test' && r.outcome === 'approved',
    )
  )
    return ids;
  for (const f of w.critiqueFindings) {
    if (
      !w.reviewRounds.some(
        r =>
          r.round === f.round &&
          r.reviewStage === 'tasks_and_test' &&
          r.outcome === 'changes_requested' &&
          r.effectiveDigest &&
          r.effectiveDigest === last.effectiveDigest &&
          r.sourceCheck?.sessionId &&
          r.sourceCheck.operationId &&
          r.replies.some(
            reply =>
              reply.botId === 'independent-critic' &&
              reply.status === 'completed',
          ),
      ) ||
      f.status !== 'open' ||
      f.severity !== 'blocking' ||
      f.authorBotId !== 'independent-critic' ||
      f.targetDoc.split('#')[0] !== 'docs/changes/' + w.changeId + '/test.md' ||
      f.contract?.category !== 'test' ||
      f.contract.owner !== 'qa-visual-verifier' ||
      !f.contract.closure.trim()
    )
      continue;
    for (const ac of f.contract.evidence.match(/\bAC-[\w-]+(?:\.[\w-]+)*/g) ??
      [])
      ids.set(ac, f.contract.requirement);
  }
  return ids;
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
      'Check approval and perform impact analysis before revising.',
      false,
    );
  const test = docs.find(d => d.file.endsWith('/test.md'))?.content ?? '';
  if (!test.trim())
    reject('MISSING_TEST', 'test.md', {expectedSchema: planInstructions});
  const blocks = [
    ...test.matchAll(
      /^\s*\x60{3}acceptance-plan[ \t]*\r?\n([\s\S]*?)^\s*\x60{3}[ \t]*\r?$/gm,
    ),
  ];
  const fromTest = record(input).fromTest === true;
  if (fromTest) keys(record(input), 'fromTest', 'acceptancePlan');
  let source: unknown;
  if (blocks.length === 1) {
    try {
      source = JSON.parse(blocks[0]![1]!);
    } catch {
      reject('INVALID_JSON', 'test.md', {expectedSchema: planInstructions});
    }
  }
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
  const issues = suiteIssues(record(policy.tasks));
  if ('visualNotApplicable' in policy)
    issues.push(
      'Remove policy.visualNotApplicable. Only use a top-level string when no browser suite exists.',
    );
  if (
    plan.visualNotApplicable !== undefined &&
    suites.some(s => s.framework === 'playwright')
  )
    issues.push('Remove visualNotApplicable when a Playwright suite exists.');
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
    const {cards} = linkedCards(w, docs);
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
      expectedSchema: planInstructions,
    });

  if (
    plan.visualNotApplicable !== undefined &&
    typeof plan.visualNotApplicable !== 'string'
  )
    reject('INVALID_VISUAL_REASON', 'visualNotApplicable', {
      expectedSchema: planInstructions,
    });
  const reqs = w.requirements.map(r => r.reqId);
  const {tasks, cards} = linkedCards(w, docs);
  const allowedIds = cards.map(t => t.id);
  if (
    tasks.errors.length ||
    !cards.length ||
    !reqs.length ||
    tasks.tasks.some(
      t => !t.checked && (!t.parentId || t.specFile) && !cards.includes(t),
    )
  )
    reject('INCOMPLETE_TASKS', 'tasks.md', {allowedIds});
  keys(plan, 'criteria policy visualNotApplicable', 'acceptancePlan');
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
  keys(policy, 'schemaVersion tasks integrationGroups strategy', 'policy');
  if (policy.schemaVersion !== 2)
    reject('INVALID_POLICY', 'policy.schemaVersion', {expectedSchema: 2});
  for (const suite of suites)
    keys(
      suite,
      'framework level files timeoutMs afterCoding scenario expectedBehavior acceptanceCases minLineCoverage minBranchCoverage',
      'policy.tasks',
    );
  for (const group of groups)
    keys(
      record(group),
      'id tasks dependsOn earlyCoding maxAttempts suite',
      'policy.integrationGroups',
    );
  let links;
  try {
    links = requiredBindings(w.critiqueFindings, docs);
  } catch (e) {
    reject('REQUIRED_TRACE', 'test.md', {
      missingRequiredIds: w.critiqueFindings
        .filter(f => f.severity === 'required')
        .map(f => f.id),
      reason: String(e),
    });
  }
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
  const missingRequiredIds = links
    .filter(
      l =>
        !criteria.some(
          c =>
            c.id === l.test &&
            c.required === true &&
            c.taskId === l.task &&
            c.requirementId ===
              w.critiqueFindings.find(f => f.id === l.id)?.contract
                ?.requirement &&
            suites.some(s => Object.hasOwn(record(s.acceptanceCases), l.test)),
        ),
    )
    .map(l => l.id);
  const missingConfiguration = criteria.some(
    c =>
      (c.kind === 'ui' || c.kind === 'human_visual') &&
      !suites.some(
        s =>
          s.framework === 'playwright' &&
          Array.isArray(s.files) &&
          s.files.length &&
          (c.kind === 'human_visual' ||
            Object.hasOwn(record(s.acceptanceCases), String(c.id))),
      ),
  )
    ? [
        'policy.tasks.<Module/Name>.framework=playwright',
        'files',
        'acceptanceCases',
      ]
    : [];
  const gaps = {
    missingRequirementIds,
    missingRequiredIds,
    missingConfiguration,
  };
  for (const [i, c] of criteria.entries()) {
    const path = 'criteria[' + i + ']';
    if (c.tableCheck !== undefined)
      keys(
        record(c.tableCheck),
        'file operation expected addends column',
        path + '.tableCheck',
      );
    keys(
      c,
      'id taskId requirementId required kind condition tableCheck sourceIds',
      path,
    );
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
  if (
    missingRequirementIds.length ||
    missingRequiredIds.length ||
    missingConfiguration.length
  )
    reject('INCOMPLETE_COVERAGE', 'criteria', {
      ...gaps,
      allowedIds: reqs,
      expectedSchema: planInstructions,
    });
  try {
    readAcceptancePlan(plan, reqs);
    requiredAcceptance({...w, acceptancePlan: plan}, docs);
  } catch (e) {
    reject('INVALID_MAPPING', 'policy', {
      reason: String(e),
      expectedSchema: planInstructions,
    });
  }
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
    const scoped = (id: string, s: Fields) =>
      cards.some(
        t =>
          t.id === criteria.find(c => c.id === id)?.taskId &&
          Array.isArray(s.files) &&
          s.files.every(file => t.scope?.includes(file)),
      );
    const changed = entries.some(([id, old]) => {
      if (
        sha256Canonical(old) ===
        sha256Canonical(record(policy.tasks)[id] ?? null)
      )
        return false;
      const prior = record(old);
      const cases = Object.keys(record(prior.acceptanceCases));
      if (!remap || !cases.length) return true;
      return cases.some(
        ac =>
          !suites.some(s => {
            if (!hasCase(s, ac) || !scoped(ac, s)) return false;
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
    });
    const disputed = disputedChecks(w);
    const preserve = Array.isArray(previous.criteria)
      ? previous.criteria.map(record).flatMap(old => {
          const current = criteria.find(c => c.id === old.id);
          if (current && sha256Canonical(current) === sha256Canonical(old))
            return [];
          const before = {...old};
          if (remap && current && typeof old.id === 'string') {
            const ac = old.id;
            const dest = suites.find(s => hasCase(s, ac) && scoped(ac, s));
            if (dest) {
              if (
                disputed.get(ac) === old.requirementId &&
                old.taskId === current.taskId &&
                current.required === true &&
                typeof current.condition === 'string' &&
                current.condition.trim() &&
                !/\b(?:skip|waive|disable|ignore)\b|跳过|豁免|无需验收/i.test(
                  current.condition,
                )
              )
                before.condition = current.condition;
              before.taskId = current.taskId;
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
      changed ||
      sha256Canonical(oldPolicy.integrationGroups ?? []) !==
        sha256Canonical(policy.integrationGroups ?? [])
    )
      reject(
        'CONTRACT_CHANGE',
        'acceptancePlan',
        {
          preserve,
          changedSuites: changed,
          disputedConditions: [...disputed.keys()],
        },
        remap
          ? 'Restore the listed criteria. A current independent rejection permits QA to correct only its disputed condition and executable check in this unapproved draft. Keep all obligations and bindings. Only rebind cases to authorized task files with equivalent or stronger execution. For genuine requirement conflicts use impact analysis.'
          : 'Use impact analysis and explicit change review before replacing existing checks.',
        remap,
      );
  }
  requireTrace({...w, acceptancePlan: plan}, docs, 'tasks_and_test');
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

export function draftDiagnostic(
  w: RequirementSpecWorkflow,
  docs: DraftFiles = reviewDocuments(w),
) {
  try {
    compileDraft(w, {fromTest: true}, docs);
  } catch (e) {
    if (e instanceof ForgeError && e.details?.errorCode) return e.details;
    throw e;
  }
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
  if (attempts.includes(stamp))
    reject(
      'REPAIR_REQUIRED',
      'acceptancePlan',
      {},
      'Stop retrying. Delegate targeted test.md correction to qa-visual-verifier before resubmitting.',
      false,
    );
  try {
    return compileDraft(wf, input, docs);
  } catch (error) {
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
