import {
  canObserve,
  matchesObservation,
  type ObservationProof,
} from './return-observation.ts';
import {returnedTestReplay, testReturnFile} from './returned-test-replay.ts';
import {browserLock, missingBrowserLock} from '../sandbox/browser-lock.ts';
import {testPilotDisabled} from './executor.ts';
import {testPilotEnabled} from './bot-verification.ts';
import {verifiedWorker} from '../independent-review.ts';
import {ForgeError} from '../../../shared/errors.ts';
import type {
  ReviewRecovery,
  QualityCriterion,
  QualityAcceptanceCard,
  QualityExecution,
  QualityFinding,
  QualityHumanDecision,
  ReturnTarget,
  ReturnAllowance,
  ReturnFile,
  ReturnRegression,
  TestExtension,
} from '../../../shared/quality-acceptance.ts';
import type {RequirementSpecWorkflow} from '../../../shared/spec-workflow.ts';
import type {ForgeStore} from '../../persistence/database.ts';
import {verificationBudget} from '../../orchestration/verification-budget.ts';
import {dependencySource} from '../../bots/frozen-recovery.ts';
import {
  projectFilesCurrent,
  readLocalSource,
} from '../../spec-workflow/local-task-files.ts';
import {
  frozenTestFiles,
  nodeTestFiles,
} from '../../spec-workflow/initial-verification.ts';
import {
  browserCheckRuntime,
  projectManagesDependencies,
} from '../sandbox/chromium.ts';
import {sha256Canonical, sha256Text} from '../../core/canonical-json.ts';
import {scopesOverlap} from '../../core/glob-scope.ts';
import {
  codingBudget,
  frozenDispatch,
  failedReturnContext,
  taskLimit,
} from '../../orchestration/coding-budget.ts';
import {
  type IntegrationCheckpoint,
  boundTaskExecution,
  frozenExecution,
  integrationState,
} from '../../spec-workflow/frozen-execution.ts';

function invalid(): never {
  throw new ForgeError(
    'CONFLICT',
    '退回依据与当前候选、冻结验收项或原责任线程不一致。',
    409,
  );
}

function integratedTask(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  code: string,
) {
  const manifest = wf.freezeManifest;
  const repo = wf.repoId && store.getRepository(wf.repoId);
  const bindings = wf.taskBindings?.filter(
    b => b.code === code && b.frozenAt === manifest?.frozenAt,
  );
  const binding = bindings?.length === 1 && bindings[0];
  if (
    !repo ||
    !binding ||
    !manifest?.sourceDigest ||
    wf.userInput?.sessionId !== session ||
    wf.status !== 'handed_off' ||
    !wf.integrity?.ok ||
    !wf.handedOffTaskIds.includes(binding.taskId)
  )
    return invalid();
  const row = frozenDispatch(store.db, session, repo.id, wf.id, binding.taskId);
  const execution = boundTaskExecution(store, session, {
    ...binding,
    workflowId: wf.id,
  });
  if (!execution?.receipt || row?.id !== execution.id) return invalid();
  const frozen = frozenExecution(
    wf,
    binding.taskId,
    JSON.parse(String(row.scope_json)),
    repo.verifyCommand,
  );
  if (
    !frozen.entry ||
    frozen.fingerprint !== row.fingerprint ||
    frozen.task.owner !== 'core-builder' ||
    !frozen.task.scope?.length
  )
    return invalid();
  const state = integrationState(
    store,
    repo.id,
    session,
    frozen,
    repo.verifyCommandRevision ?? 0,
    repo.verifyCommand,
  );
  const prior = state.checkpoints
    .filter(cp => cp.taskId === binding.taskId)
    .at(-1);
  if (
    !prior ||
    prior.commit !== execution.receipt.commitSha ||
    prior.tree !== execution.receipt.tree
  )
    return invalid();
  return {
    row,
    frozen,
    state,
    prior,
    threadId: execution.id,
    scope: frozen.task.scope,
  };
}

function owner(...args: Parameters<typeof integratedTask>) {
  const task = integratedTask(...args);
  if (!task.scope.some(file => dependencySource(file))) return invalid();
  return task;
}

function returnOwner(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  c: QualityCriterion,
  cache = new Map<string, ReturnType<typeof integratedTask>>(),
) {
  const read = (code: string) => {
    const existing = cache.get(code);
    if (existing) return existing;
    const task = integratedTask(store, session, wf, code);
    cache.set(code, task);
    return task;
  };
  if (!c.taskId) return invalid();
  const assigned = read(c.taskId);
  if (assigned.scope.some(file => dependencySource(file))) return assigned;
  const {frozen, row} = assigned;
  if (
    c.kind !== 'ui' ||
    row.status !== 'completed' ||
    row.task_status !== 'completed' ||
    !frozen.task.reqIds.includes(c.requirementId) ||
    !frozen.taskTest?.includes('npx playwright test ') ||
    !frozen.testCases.some(s => Object.hasOwn(s.acceptanceCases, c.id))
  )
    return invalid();
  const sources = frozen.rows.filter(
    r =>
      frozen.task.deps.includes(r.id) &&
      r.reqIds.includes(c.requirementId) &&
      r.scope?.some(file => dependencySource(file)),
  );
  if (sources.length !== 1) return invalid();
  const resolved = read(sources[0]!.id);
  if (!resolved.scope.some(file => dependencySource(file))) return invalid();
  return resolved;
}

export function bindReturnTargets(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  evidence: QualityExecution,
  criteria: readonly QualityCriterion[],
  observations: unknown,
): ReturnTarget[] {
  if (
    !Array.isArray(observations) ||
    !observations.length ||
    observations.length > criteria.length ||
    evidence.decision !== 'PASS'
  )
    return invalid();
  const scopes: (readonly string[])[] = [];
  let remaining = 4000;
  const selected = observations.map(item => {
    if (
      !item ||
      Object.keys(item).some(k => k !== 'criterionId' && k !== 'observation') ||
      typeof item.observation !== 'string' ||
      !item.observation.trim() ||
      item.observation.length > Math.min(1000, remaining)
    )
      return invalid();
    remaining -= item.observation.length;
    const criterion = criteria.find(
      c => c.required && c.id === item.criterionId,
    );
    if (!criterion?.taskId) return invalid();
    const {row, frozen, state, prior, threadId, scope} = returnOwner(
      store,
      session,
      wf,
      criterion,
    );
    if (
      !frozen.task.reqIds.includes(criterion.requirementId) ||
      row.task_status !== 'completed' ||
      row.status !== 'completed' ||
      state.latest?.commit !== evidence.revision ||
      state.latest.tree !== evidence.tree ||
      scopes.some(s => scopesOverlap(s, scope))
    )
      return invalid();
    scopes.push(scope);
    return {
      order: state.checkpoints.findIndex(cp => cp.taskId === prior.taskId),
      target: {
        code: prior.code,
        taskId: prior.taskId,
        threadId,
        previousCommit: prior.commit,
        dispatchId: String(row.dispatch),
        criterionId: criterion.id,
        observation: item.observation.trim(),
        issueId:
          'return-' +
          sha256Canonical([evidence.id, prior.taskId, criterion.id]).slice(
            0,
            24,
          ),
      },
    };
  });
  return selected.sort((a, b) => a.order - b.order).map(s => s.target);
}

export function suiteRepairOffer(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  criteria: readonly QualityCriterion[],
  code: string,
  rejection: {
    scope: string;
    receipt: string;
    digest: string;
    file: string;
    executionTree: string;
    observation: string;
  },
  execution: QualityExecution,
  review: QualityExecution | undefined,
) {
  if (
    !review ||
    review.decision !== 'PASS' ||
    execution.decision !== 'PASS' ||
    review.tree !== execution.tree ||
    review.revision !== execution.revision ||
    review.specDigest !== execution.specDigest ||
    review.environment !== execution.environment ||
    review.findings?.some(f => !f.verification) ||
    execution.findings?.some(f => !f.verification)
  )
    return;
  const {row, threadId, state, prior, frozen} = owner(store, session, wf, code);
  const file = rejection.file;
  const reports = execution.reports.filter(
    r =>
      r.report.framework === 'playwright' &&
      r.report.cases.some(c => c.file === file),
  );
  const report = reports.length === 1 ? reports[0] : undefined;
  const suite = frozen.testCases.find(
    s => s.key === report?.key && s.files.length === 1 && s.files[0] === file,
  );
  if (
    !suite ||
    !report ||
    !report.testDigest ||
    !report.report.passed ||
    report.report.double ||
    report.report.timedOut ||
    report.report.exitCode !== 0 ||
    report.report.cases.some(c => c.status !== 'passed' || c.file !== file) ||
    !/^tests\/[\w-]+\.spec\.[cm]?[jt]s$/.test(file) ||
    !frozen.task.scope?.includes(file) ||
    !frozen.taskTest ||
    !frozenTestFiles(frozen.taskTest).includes(file) ||
    state.latest?.commit !== execution.revision ||
    state.latest.tree !== execution.tree ||
    prior.tree !== rejection.executionTree ||
    row.status !== 'completed' ||
    row.task_status !== 'completed'
  )
    return;
  const assigned = criteria.filter(
    c =>
      c.required &&
      c.taskId === code &&
      frozen.task.reqIds.includes(c.requirementId) &&
      Object.hasOwn(suite.acceptanceCases, c.id) &&
      report.report.acceptance[c.id] === 'passed',
  );
  const anchors = assigned.filter(c => c.kind === 'ui');
  const anchor =
    anchors.length === 1
      ? anchors[0]
      : assigned.length === 1
        ? assigned[0]
        : undefined;
  if (!anchor) return;
  const task = String(row.task);
  const budget = codingBudget(store.db, task);
  const codeReview = verificationBudget(store.db, review.taskId);
  const system = verificationBudget(store.db, execution.taskId);
  const latest = store.db
    .prepare(
      "SELECT attempt_number FROM orch_dispatches WHERE id=? AND task_id=? AND status='completed'",
    )
    .get(String(row.dispatch), task);
  if (
    !budget ||
    !budget.remaining.workflow ||
    !latest ||
    !system ||
    !codeReview ||
    !['RESOURCE_LIMIT', 'REVISION_LIMIT'].includes(budget.reason ?? '') ||
    codeReview.latest !== review.dispatchId ||
    system.latest !== execution.dispatchId ||
    codeReview.remaining.workflow < 2 ||
    [codeReview, system].some(
      b => b.reason && !['RESOURCE_LIMIT', 'FORMAL_LIMIT'].includes(b.reason),
    ) ||
    store.db
      .prepare(
        "SELECT 1 FROM orch_dispatches d JOIN orch_runs r ON r.id=d.run_id WHERE r.session_id=? AND d.status IN ('pending','dispatched')",
      )
      .get(session)
  )
    return;
  const {scope, receipt, digest, executionTree} = rejection;
  const extension: TestExtension = {
    nodeGap: {
      repairs: nodeRepairCount(store, threadId),
      scope,
      receipt,
      digest,
      executionTree,
      previousCommit: prior.commit,
      systemDispatch: execution.dispatchId,
      attempt: Number(latest.attempt_number) + 1,
      suite: suite.key,
      passed: report.report.cases.length,
      criteria: assigned.map(c => c.id),
    },
    reviewDispatch: review.dispatchId,
    evidenceId: execution.id,
    revision: execution.revision,
    tree: execution.tree,
    criterionId: anchor.id,
    issueId:
      'return-' +
      sha256Canonical([execution.id, prior.taskId, anchor.id]).slice(0, 24),
    taskId: task,
    code,
    threadId,
    dispatchId: String(row.dispatch),
    file,
    nodeRepairs: nodeRepairCount(store, threadId),
  };
  return {extension, budget};
}

export function grantSuiteRepair(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  execution: QualityExecution,
  criteria: readonly QualityCriterion[],
  extension: TestExtension,
  observation: string,
  note?: string,
) {
  const gap = extension.nodeGap;
  if (
    !gap ||
    !note?.trim() ||
    note.length > 500 ||
    extension.evidenceId !== execution.id ||
    gap.systemDispatch !== execution.dispatchId ||
    extension.revision !== execution.revision ||
    extension.tree !== execution.tree
  )
    return invalid();
  const [target] = bindReturnTargets(store, session, wf, execution, criteria, [
    {criterionId: extension.criterionId, observation},
  ]);
  if (
    !target ||
    target.issueId !== extension.issueId ||
    target.code !== extension.code ||
    target.threadId !== extension.threadId ||
    target.dispatchId !== extension.dispatchId ||
    target.previousCommit !== gap.previousCommit
  )
    return invalid();
  const restriction: ReturnFile = {
    taskId: extension.taskId,
    dispatchId: extension.dispatchId,
    file: extension.file,
    criterionId: extension.criterionId,
    attempt: gap.attempt,
    lane: 'acceptance',
  };
  const decision: QualityHumanDecision = {
    action: 'return',
    note: observation,
    at: new Date().toISOString(),
    evidenceId: execution.id,
    targets: [target],
    allowance: {
      note: note.trim(),
      reviewDispatchId: extension.reviewDispatch,
      systemDispatchId: execution.dispatchId,
      testGap: gap,
      nodes: [
        {
          code: target.code,
          dispatchId: target.dispatchId,
          extraNodeRepair: extension.nodeRepairs >= 2,
          restriction,
        },
      ],
    },
  };
  if (
    !store.db
      .prepare('INSERT OR IGNORE INTO orch_quality_decisions VALUES (?,?)')
      .run(execution.id, JSON.stringify(decision)).changes ||
    !store.db
      .prepare(
        "UPDATE orch_tasks SET status='failed' WHERE id=? AND status='completed'",
      )
      .run(execution.taskId).changes
  )
    return invalid();
}

function nodeRepairCount(store: ForgeStore, thread: string) {
  return Number(
    store.db
      .prepare(
        "SELECT count(*) n FROM chief_thread_events WHERE thread_id=? AND kind='node-repair'",
      )
      .get(thread)?.n,
  );
}

function scopedReturn(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  evidence: QualityExecution,
  criteria: readonly QualityCriterion[],
  review: QualityExecution,
): ReturnAllowance | undefined {
  const pin = process.env.HARNESSLESS_RETURN_SCOPE;
  if (!pin || pin.length > 4096) return;
  // A process pin can propose a narrower scope. Only the trusted decision can reserve it.
  try {
    const request = JSON.parse(pin);
    const files: ReturnFile[] = request.files;
    if (
      !Array.isArray(files) ||
      files.length !== 2 ||
      files[0]?.lane !== 'business' ||
      files[1]?.lane !== 'acceptance' ||
      store.db
        .prepare(
          `SELECT 1 FROM orch_dispatches d JOIN orch_runs r ON r.id=d.run_id
       WHERE r.session_id=? AND d.status IN ('pending','dispatched')`,
        )
        .get(session)
    )
      return;
    const nodes = files.map(({file, criterionId, lane}) => {
      const criterion = criteria.find(c => c.required && c.id === criterionId);
      if (!criterion?.taskId || typeof file !== 'string') return invalid();
      const {row, threadId, state, frozen, scope} = owner(
        store,
        session,
        wf,
        criterion.taskId,
      );
      const used = nodeRepairCount(store, threadId);
      const budget = codingBudget(store.db, String(row.task));
      if (
        !scope.includes(file) ||
        !frozen.task.reqIds.includes(criterion.requirementId) ||
        row.status !== 'completed' ||
        row.task_status !== 'completed' ||
        state.latest?.commit !== evidence.revision ||
        state.latest.tree !== evidence.tree ||
        !budget ||
        budget.reason !== 'RESOURCE_LIMIT' ||
        budget.remaining.workflow < files.length ||
        used > 2 ||
        state.checkpoints.filter(cp => cp.taskId === frozen.taskId).length !==
          used + 1 ||
        !store.db
          .prepare(
            `SELECT 1 FROM orch_dispatches d
           JOIN orch_coding_budget b ON b.dispatch=d.id AND b.task=d.task_id
           JOIN orch_dispatches p ON p.id=d.retry_of_dispatch_id AND p.run_id=d.run_id AND p.task_id=d.task_id
           JOIN orch_coding_budget prior ON prior.dispatch=p.id AND prior.task=b.task
           WHERE d.id=? AND d.attempt_number=? AND p.attempt_number=? AND p.status='failed'
            AND prior.grant_reason IN ('task_limit','replay') AND b.failure IS NULL AND b.grant_reason IS NULL
            AND b.candidate IS NOT NULL AND b.tree IS NOT NULL
            AND d.capability_revoked_at IS NOT NULL AND d.completed_at IS NOT NULL
            AND (SELECT count(*) FROM orch_coding_budget WHERE task=d.task_id)=d.attempt_number`,
          )
          .get(row.dispatch!, taskLimit + 1, taskLimit) ||
        (lane === 'business'
          ? !file.startsWith('src/') || !dependencySource(file)
          : !protectedBrowserCommand(frozen, evidence, file, criterionId))
      )
        return invalid();
      const restriction: ReturnFile = {
        criterionId,
        file,
        lane,
        taskId: String(row.task),
        dispatchId: String(row.dispatch),
        attempt: taskLimit + 2,
      };
      return {
        code: criterion.taskId,
        dispatchId: restriction.dispatchId,
        extraNodeRepair: used === 2,
        restriction,
      };
    });
    if (
      new Set(nodes.map(n => n.code)).size !== nodes.length ||
      sha256Canonical(request) !==
        sha256Canonical({
          session,
          project: wf.repoId,
          workflow: wf.id,
          revision: evidence.revision,
          tree: evidence.tree,
          evidence: evidence.id,
          review: review.dispatchId,
          system: evidence.dispatchId,
          files: nodes.map(n => n.restriction),
        })
    )
      return;
    return {
      reviewDispatchId: review.dispatchId,
      systemDispatchId: evidence.dispatchId,
      nodes,
    };
  } catch {
    return;
  }
}

export function returnOptions(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  evidence: QualityExecution,
  criteria: readonly QualityCriterion[],
  review: QualityExecution | undefined,
) {
  const cache = new Map<string, ReturnType<typeof integratedTask>>();
  const returnTaskCodes: Record<string, string> = {};
  const nodes: ReturnAllowance['nodes'][number][] = [];
  const returnableCriteria = criteria.flatMap(c => {
    if (!c.required || !c.taskId) return [];
    try {
      const {row, state, frozen, threadId} = returnOwner(
        store,
        session,
        wf,
        c,
        cache,
      );
      if (
        row.task_status !== 'completed' ||
        row.status !== 'completed' ||
        state.latest?.commit !== evidence.revision ||
        state.latest.tree !== evidence.tree ||
        !frozen.task.reqIds.includes(c.requirementId)
      )
        return [];
      const code = frozen.task.id;
      if (code !== c.taskId) returnTaskCodes[c.id] = code;
      if (!nodes.some(n => n.code === code)) {
        const budget = codingBudget(store.db, String(row.task));
        const used = nodeRepairCount(store, threadId);
        if (
          budget &&
          !budget.reason &&
          budget.lane === 'business' &&
          budget.remaining.business > 0 &&
          used <= 2 &&
          state.checkpoints.filter(cp => cp.taskId === frozen.taskId).length <=
            3
        )
          nodes.push({
            code,
            dispatchId: String(row.dispatch),
            extraNodeRepair: used === 2,
          });
      }
      return [c.id];
    } catch {
      return [];
    }
  });
  const choices: Pick<
    QualityAcceptanceCard,
    'returnTaskCodes' | 'returnableCriteria' | 'returnAllowance'
  > = {
    returnableCriteria,
    ...(Object.keys(returnTaskCodes).length ? {returnTaskCodes} : {}),
  };
  const reviewBudget = review && verificationBudget(store.db, review.taskId);
  const systemBudget = verificationBudget(store.db, evidence.taskId);
  const limited = (budget: typeof reviewBudget) =>
    budget &&
    budget.remaining.workflow >= 2 &&
    (budget.reason === 'RESOURCE_LIMIT' || budget.reason === 'FORMAL_LIMIT');
  if (
    !review ||
    review.decision !== 'PASS' ||
    review.revision !== evidence.revision ||
    review.tree !== evidence.tree ||
    review.specDigest !== evidence.specDigest ||
    review.environment !== evidence.environment ||
    reviewBudget?.latest !== review.dispatchId ||
    systemBudget?.latest !== evidence.dispatchId ||
    !limited(reviewBudget) ||
    !limited(systemBudget)
  )
    return choices;
  const prior = store.db
    .prepare(
      `SELECT a.id, a.dispatch_id FROM orch_quality_decisions d JOIN orch_quality_attempts a ON a.id=d.evidence_id
          JOIN orch_verification_budget v ON v.dispatch=a.dispatch_id WHERE v.session=? AND v.workflow=?
          AND json_type(d.decision_json,'$.allowance')='object'`,
    )
    .all(session, wf.id);
  if (prior.length) {
    const offer =
      prior.length === 1 &&
      prior[0]!.id !== evidence.id &&
      scopedReturn(store, session, wf, evidence, criteria, review);
    return offer
      ? {
          returnableCriteria: offer.nodes.map(n => n.restriction!.criterionId),
          returnAllowance: offer,
        }
      : choices;
  }
  if (!nodes.length) return choices;
  return {
    ...choices,
    returnAllowance: {
      reviewDispatchId: review.dispatchId,
      systemDispatchId: evidence.dispatchId,
      nodes,
    },
  };
}

export function confirmReturnAllowance(
  expected: ReturnAllowance | undefined,
  targets: readonly ReturnTarget[] | undefined,
  confirmation: unknown,
) {
  if (
    !expected ||
    !targets?.length ||
    !confirmation ||
    typeof confirmation !== 'object' ||
    !('note' in confirmation) ||
    typeof confirmation.note !== 'string' ||
    !confirmation.note.trim() ||
    confirmation.note.length > 500
  )
    return invalid();
  const nodes = expected.nodes.filter(n =>
    targets.some(t => n.code === t.code && n.dispatchId === t.dispatchId),
  );
  const actual = {...expected, nodes, note: confirmation.note};
  if (
    nodes.length !== targets.length ||
    (expected.nodes.some(n => n.restriction) &&
      (nodes.length !== expected.nodes.length ||
        nodes.some(
          (n, i) =>
            n.restriction?.criterionId !== targets[i]?.criterionId ||
            n.dispatchId !== targets[i]?.dispatchId,
        ))) ||
    nodes.filter(n => n.extraNodeRepair).length > 1 ||
    sha256Canonical(actual) !== sha256Canonical(confirmation)
  )
    return invalid();
  return actual;
}

function savedReturnReplay(
  store: ForgeStore,
  target: ReturnTarget,
  evidence: QualityExecution,
  base: string,
  current: string,
  active: boolean,
) {
  const row = store.db
    .prepare(
      `SELECT d.id blocked,d.attempt_number,b.grant_reason,b.grant_detail,d.worktree_path,
       p.id source,s.tree,s.candidate,s.fingerprint,t.repo_id,t.session_id,t.scope_json,
       w.id event_id,w.data_json response
     FROM chief_threads t
     JOIN orch_dispatches d ON d.task_id=t.orca_task_id AND d.attempt_number=? AND d.status='failed'
       AND d.worktree_path=t.worktree_path AND d.completed_at IS NOT NULL AND d.capability_revoked_at IS NOT NULL
       AND d.failure_count<3
     JOIN orch_coding_budget b ON b.dispatch=d.id AND b.task=d.task_id AND b.owner=t.bot_id
       AND b.failure='blocked' AND b.candidate IS NULL AND b.tree IS NULL AND b.lane='business'
     JOIN orch_dispatches p ON p.id=d.retry_of_dispatch_id AND p.task_id=d.task_id AND p.run_id=d.run_id
       AND p.attempt_number=d.attempt_number-1 AND p.worktree_path=d.worktree_path AND p.assignee_handle=d.assignee_handle
       AND p.provider_key=d.provider_key AND p.status='failed' AND p.capability_revoked_at IS NOT NULL
     JOIN orch_coding_budget s ON s.dispatch=p.id AND s.task=b.task AND s.project=t.repo_id
       AND s.workflow=b.workflow AND s.card=b.card AND s.fingerprint=b.fingerprint AND s.owner=b.owner
       AND s.failure='verification' AND s.grant_reason IS NULL
     JOIN chief_thread_events r ON r.thread_id=t.id AND r.kind='node-repair'
       AND json_extract(r.data_json,'$.dispatchId')=p.id AND json_extract(r.data_json,'$.base')=?
       AND json_extract(r.data_json,'$.evidence')=?
     JOIN chief_thread_events w ON w.thread_id=t.id AND w.kind='worker-response' AND w.id>r.id
       AND json_extract(w.data_json,'$.dispatchId')=p.id AND json_extract(w.data_json,'$.agent')=b.owner
     JOIN chief_thread_events f ON f.thread_id=t.id AND f.kind='worker-failed' AND f.id>w.id
       AND json_extract(f.data_json,'$.dispatchId')=p.id
       AND json_extract(f.data_json,'$.workerId')=json_extract(w.data_json,'$.workerId')
     JOIN native_attempts n ON n.session=t.session_id AND n.thread=t.id AND n.role=b.owner AND n.ok=1
       AND n.model=n.attested AND n.attested=json_extract(w.data_json,'$.receipt.actualModel')
       AND n.session_hash=json_extract(w.data_json,'$.receipt.sessionHash')
       AND n.cli=json_extract(w.data_json,'$.receipt.provider')
     WHERE t.id=? AND p.retry_of_dispatch_id=? AND t.dispatch_id=?
       AND NOT EXISTS(SELECT 1 FROM chief_thread_events x WHERE x.thread_id=t.id AND
          ((x.kind='worker-start' AND x.created_at BETWEEN d.dispatched_at AND d.completed_at)
           OR (x.kind IN ('worker-response','worker-end','worker-failed','worker-request') AND x.id>w.id AND x.id<>f.id AND x.created_at<=d.completed_at)))
       AND (d.id=t.dispatch_id OR EXISTS(SELECT 1 FROM orch_dispatches x
          WHERE x.id=t.dispatch_id AND x.task_id=d.task_id AND x.retry_of_dispatch_id=d.id
           AND x.run_id=d.run_id AND x.attempt_number=d.attempt_number+1 AND x.status='dispatched'))`,
    )
    .get(
      taskLimit,
      base,
      evidence.id,
      target.threadId,
      target.dispatchId,
      current,
    );
  if (!row) return;
  return savedProposalReplay(
    store,
    row,
    base,
    [target, evidence.id],
    !active && process.env.HARNESSLESS_TASK_LIMIT_DISPATCH === row.blocked,
  );
}

export function pendingTestPilotReplay(
  store: ForgeStore,
  workflow: RequirementSpecWorkflow,
  taskId: string,
  sessionId: string,
) {
  if (workflow.userInput?.sessionId !== sessionId || !workflow.repoId) return;
  const repo = store.getRepository(workflow.repoId);
  const dispatch = frozenDispatch(
    store.db,
    sessionId,
    workflow.repoId,
    workflow.id,
    taskId,
  );
  if (
    !repo ||
    !dispatch ||
    dispatch.status !== 'failed' ||
    typeof dispatch.id !== 'string' ||
    typeof dispatch.dispatch !== 'string' ||
    codingBudget(store.db, String(dispatch.task))?.reason !== null
  )
    return;
  const plan = frozenExecution(
    workflow,
    taskId,
    JSON.parse(String(dispatch.scope_json)),
    repo.verifyCommand,
  );
  if (!plan.testPilot || !plan.taskTest?.startsWith('npx playwright test '))
    return;
  const proof = browserDependencyReplay(
    store,
    dispatch.id,
    dispatch.dispatch,
    plan,
    {preview: true},
  )?.attestation;
  if (proof)
    return {
      threadId: dispatch.id,
      blocked: proof.blocked,
      workerId: proof.workerId,
      tree: proof.tree,
    };
}

export function browserDependencyReplay(
  store: ForgeStore,
  thread: string,
  blocked: string,
  plan: ReturnType<typeof frozenExecution>,
  retry?: string | {preview: true},
) {
  const active = typeof retry === 'string' ? retry : undefined;
  const pilot =
    !!retry && plan.taskTest?.startsWith('npx playwright test ') === true;
  const files = pilot
    ? frozenTestFiles(plan.taskTest!)
    : nodeTestFiles(plan.taskTest ?? '');
  if (files.length !== 1) return;
  if (
    pilot &&
    !testPilotEnabled(plan.testPilot, {framework: 'playwright', files})
  )
    return;
  const file = files[0]!;
  const row = store.db
    .prepare(
      `WITH mode(pilot,preview) AS (VALUES (?,?))
       SELECT d.id blocked,b.grant_reason,b.grant_detail,d.worktree_path,
       p.id source,s.tree,s.candidate,s.fingerprint,t.repo_id,t.session_id,t.scope_json,t.base_commit,
       f.id failure_id,b.failure current_failure,
       w.id event_id,w.data_json response,json_extract(f.data_json,'$.error') fault
     FROM mode CROSS JOIN chief_threads t
     JOIN orch_dispatches d ON d.id=? AND d.task_id=t.orca_task_id AND d.status='failed'
       AND d.attempt_number<? AND d.worktree_path=t.worktree_path
       AND d.completed_at IS NOT NULL AND d.capability_revoked_at IS NOT NULL
     JOIN orch_coding_budget b ON b.dispatch=d.id AND b.task=d.task_id AND b.owner=t.bot_id
       AND (mode.pilot OR (b.failure='blocked' AND b.candidate IS NULL AND b.tree IS NULL AND b.lane='business'))
       AND b.project=t.repo_id AND b.workflow=? AND b.card=? AND b.fingerprint=?
     JOIN orch_dispatches p ON p.task_id=d.task_id AND p.run_id=d.run_id
       AND (p.attempt_number<d.attempt_number OR (mode.pilot AND p.id=d.id))
       AND p.worktree_path=d.worktree_path AND p.assignee_handle=d.assignee_handle
       AND p.provider_key=d.provider_key AND p.status='failed' AND p.capability_revoked_at IS NOT NULL
     JOIN orch_coding_budget s ON s.dispatch=p.id AND s.task=b.task AND s.project=b.project
       AND s.workflow=b.workflow AND s.card=b.card AND s.fingerprint=b.fingerprint AND s.owner=b.owner
       AND s.failure=CASE WHEN mode.pilot THEN 'diagnosis' ELSE 'verification' END AND s.grant_reason IS NULL
     JOIN chief_thread_events w ON w.thread_id=t.id AND w.kind='worker-response'
       AND json_extract(w.data_json,'$.dispatchId')=p.id AND json_extract(w.data_json,'$.agent')=b.owner
     JOIN chief_thread_events f ON f.thread_id=t.id AND f.kind='worker-failed' AND f.id>w.id
       AND json_extract(f.data_json,'$.dispatchId')=p.id
       AND json_extract(f.data_json,'$.workerId')=json_extract(w.data_json,'$.workerId')
     JOIN native_attempts n ON n.session=t.session_id AND n.thread=t.id AND n.role=b.owner AND n.ok=1
       AND n.model=n.attested AND n.attested=json_extract(w.data_json,'$.receipt.actualModel')
       AND n.session_hash=json_extract(w.data_json,'$.receipt.sessionHash')
       AND n.cli=json_extract(w.data_json,'$.receipt.provider')
      WHERE t.id=? AND t.session_id=t.source_session_id AND t.dispatch_id=?
        AND (NOT mode.preview OR (t.operation IS NULL AND t.status='failed'))
       AND d.attempt_number-p.attempt_number=(
         SELECT COUNT(*) FROM orch_dispatches x JOIN orch_dispatches prev ON prev.id=x.retry_of_dispatch_id
           AND prev.task_id=x.task_id AND prev.attempt_number=x.attempt_number-1
          JOIN orch_coding_budget gap ON gap.dispatch=x.id AND gap.task=x.task_id
            AND gap.project=b.project AND gap.workflow=b.workflow AND gap.card=b.card AND gap.owner=b.owner
         WHERE x.task_id=d.task_id AND x.run_id=d.run_id AND x.attempt_number BETWEEN p.attempt_number+1 AND d.attempt_number
           AND x.status='failed' AND x.provider_key=d.provider_key AND x.worktree_path=d.worktree_path
           AND x.assignee_handle=d.assignee_handle AND x.capability_revoked_at IS NOT NULL
            AND (gap.failure='blocked' OR (mode.pilot AND (gap.failure='edit'
              OR (gap.failure='protocol' AND x.id=d.id AND prev.id=p.id AND gap.grant_reason IS NULL
                AND CASE WHEN json_valid(x.last_failure) THEN json_extract(x.last_failure,'$.threadId')=t.id
                AND json_extract(x.last_failure,'$.reason') LIKE '%INVALID_EDIT_FORMAT: BROWSER_DRAFT The saved test has no failed runtime check.%' END))))
            AND gap.tree IS NULL AND gap.candidate IS NULL AND gap.fingerprint=b.fingerprint
            AND (x.id=d.id OR gap.grant_reason='progress' OR (mode.pilot AND gap.grant_reason IS NULL)))
       AND NOT EXISTS(SELECT 1 FROM chief_thread_events e WHERE e.thread_id=t.id
         AND e.kind IN ('worker-end','frozen-integration','node-repair'))
        AND (d.id=t.dispatch_id OR EXISTS(SELECT 1 FROM orch_dispatches x
         JOIN orch_coding_budget active ON active.dispatch=x.id AND active.task=x.task_id
          AND active.project=b.project AND active.workflow=b.workflow AND active.card=b.card
          AND active.owner=b.owner AND active.fingerprint=b.fingerprint
         WHERE x.id=t.dispatch_id AND x.task_id=d.task_id AND x.retry_of_dispatch_id=d.id
         AND x.run_id=d.run_id AND x.attempt_number=d.attempt_number+1 AND x.status='dispatched'
          AND x.capability_revoked_at IS NULL AND x.assignee_handle=d.assignee_handle
          AND x.provider_key=d.provider_key AND x.worktree_path=d.worktree_path))`,
    )
    .get(
      Number(pilot),
      Number(typeof retry === 'object'),
      blocked,
      taskLimit,
      plan.workflowId,
      plan.taskId,
      plan.fingerprint,
      thread,
      active ?? blocked,
    );
  if (
    !row ||
    typeof row.base_commit !== 'string' ||
    typeof row.fault !== 'string'
  )
    return;
  const cleanup =
    pilot &&
    process.platform === 'win32' &&
    /^(?:隔离候选验证未能完成：|Isolated candidate verification did not finish: )隔离验证目录清理失败（文件被占用或访问受限）。(?: 原提案可从本线程续修。)?$/.test(
      row.fault,
    );
  if (
    !cleanup &&
    (!row.fault.includes(plan.taskTest!) || row.current_failure === 'protocol')
  )
    return;
  if (pilot) {
    const lines = row.fault.split(/\r?\n/);
    const pinned =
      lines.includes(missingBrowserLock) &&
      browserLock(String(row.worktree_path));
    if (cleanup) {
      if (
        row.grant_reason ||
        (row.source !== row.blocked && row.current_failure !== 'protocol') ||
        plan.taskTest !== 'npx playwright test ' + file ||
        sha256Canonical(plan.task.scope) !==
          sha256Canonical(JSON.parse(String(row.scope_json))) ||
        !store.db
          .prepare(
            `SELECT 1 FROM chief_thread_events e
           WHERE e.thread_id=? AND e.kind='worker-progress' AND e.id>? AND e.id<?
             AND json_extract(e.data_json,'$.workerId')=?
             AND (json_extract(e.data_json,'$.summary') LIKE '仓库命令已结束（exit=1, timeout=false, durationMs=%）。'
               OR json_extract(e.data_json,'$.summary') LIKE 'Repository command finished (exit=1, timeout=false, durationMs=%).')
             AND NOT EXISTS (SELECT 1 FROM chief_thread_events r WHERE r.thread_id=e.thread_id
               AND r.kind='worker-replay' AND json_extract(r.data_json,'$.source.dispatchId')=?
               AND json_extract(r.data_json,'$.dispatchId') IS NOT ?)`,
          )
          .get(
            thread,
            row.event_id!,
            row.failure_id!,
            JSON.parse(String(row.response)).workerId,
            row.source!,
            active ?? null,
          )
      )
        return;
    } else if (!lines.includes(testPilotDisabled) && !pinned) return;
    return savedProposalReplay(
      store,
      row,
      row.base_commit,
      ['trusted-testpilot', thread, active, plan.taskTest, row.fault],
      false,
      {
        browserTest: file,
        pilot: true,
        provisionedPin: pinned ? pinned.pin : undefined,
        cleanup,
      },
    );
  }
  if (projectManagesDependencies(String(row.worktree_path))) return;
  const missing =
    /^Error \[ERR_MODULE_NOT_FOUND\]: Cannot find package '(@playwright\/test|playwright|playwright-core)' imported from (.+)$/m.exec(
      row.fault,
    );
  if (
    !missing ||
    !missing[2]!
      .replaceAll('\\', '/')
      .trim()
      .endsWith('/' + file)
  )
    return;
  return savedProposalReplay(
    store,
    row,
    row.base_commit,
    ['browser-dependency', thread, row.fault],
    !active,
    {browserTest: file},
  );
}

function savedProposalReplay(
  store: ForgeStore,
  row: Record<string, unknown>,
  base: string,
  basis: readonly unknown[],
  offer: boolean,
  {
    browserTest,
    pilot,
    provisionedPin,
    cleanup,
  }: {
    browserTest?: string;
    pilot?: boolean;
    provisionedPin?: string;
    cleanup?: boolean;
  } = {},
) {
  if (
    typeof row.tree !== 'string' ||
    typeof row.candidate !== 'string' ||
    !/^[0-9a-f]{64}$/.test(row.candidate) ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(row.tree)
  )
    return;
  const {workerId, receipt, text} = JSON.parse(String(row.response));
  if (
    typeof workerId !== 'string' ||
    !receipt?.toolFree ||
    receipt.error ||
    receipt.baseCommit !== base ||
    typeof text !== 'string' ||
    receipt.diagnostics?.finalHash !== sha256Text(text) ||
    !/^[0-9a-f]{64}$/.test(receipt.sessionHash)
  )
    return;
  const saved = store.v4.getScopedEditReceipt(workerId);
  const repo = store.getRepository(String(row.repo_id));
  if (
    !repo ||
    !saved ||
    (saved.previousThreadId && !provisionedPin && !cleanup) ||
    saved.baseCommit !== base ||
    saved.repoId !== repo.id ||
    saved.sessionId !== row.session_id ||
    saved.repositoryRoot !== row.worktree_path ||
    saved.verifyCommand !== repo.verifyCommand.trim() ||
    saved.verifyCommandRevision !== (repo.verifyCommandRevision ?? 0) ||
    sha256Canonical(saved.authorizedPaths) !==
      sha256Canonical(JSON.parse(String(row.scope_json))) ||
    !saved.edits.length ||
    !saved.edits.every(
      e =>
        saved.authorizedPaths.includes(e.path) &&
        (e.path === browserTest ||
          dependencySource(e.path) ||
          (cleanup &&
            (e.path === 'README.md' ||
              /^styles\/(?:[\w-]+\/)*[\w-]+\.css$/.test(e.path))) ||
          (pilot && !cleanup && e.path === 'test.md') ||
          (provisionedPin &&
            (e.path === 'README.md' ||
              /^scripts\/[\w-]+\.[cm]?js$/.test(e.path)))) &&
        e.sha256 === sha256Text(e.content),
    )
  )
    return;
  if (browserTest) {
    const script = saved.edits.find(e => e.path === browserTest);
    if (!script || saved.edits.some(e => e.path === 'package.json')) return;
    try {
      if (
        readLocalSource(repo.localPath, browserTest) !== null &&
        !projectFilesCurrent(
          repo.localPath,
          Object.fromEntries(saved.edits.map(edit => [edit.path, edit.sha256])),
        )
      )
        return;
      if (!pilot) {
        const runtime = browserCheckRuntime(script.content);
        if (!runtime) return;
        basis = [...basis, browserTest, runtime.identity];
      }
    } catch {
      return;
    }
  }
  const digest = sha256Canonical([
    ...basis,
    ...(provisionedPin ? [provisionedPin] : []),
    base,
    row.blocked,
    row.source,
    row.candidate,
    row.tree,
    row.fingerprint,
    row.event_id,
    receipt,
    saved,
  ]);
  const proposal = {
    ...(browserTest ? {browserTest} : {}),
    dispatchId: String(row.source),
    workerId,
    tree: row.tree,
    digest,
    files: saved.edits.map(e => e.path),
  };
  const blocked = String(row.blocked);
  if (row.grant_reason === null && offer) return {blocked, proposal};
  if (!pilot) {
    if (row.grant_reason !== 'replay') return;
    const grant = JSON.parse(String(row.grant_detail));
    if (
      grant.digest !== digest ||
      grant.source !== row.source ||
      grant.browserTest !== browserTest ||
      grant.tree !== row.tree
    )
      return invalid();
  }
  return {
    blocked,
    proposal,
    attestation: {
      ...proposal,
      blocked,
      model: String(receipt.actualModel),
      cli: String(receipt.provider),
      sessionHash: String(receipt.sessionHash),
    },
  };
}

export function protectedBrowserCommand(
  frozen: Pick<ReturnType<typeof frozenExecution>, 'taskTest' | 'testCases'>,
  evidence: QualityExecution,
  file: string,
  criterion: string,
) {
  if (
    evidence.decision !== 'PASS' ||
    frozen.taskTest !== 'npx playwright test ' + file ||
    frozenTestFiles(frozen.taskTest)[0] !== file
  )
    return invalid();
  const test = frozen.testCases.find(
    s =>
      s.files.length === 1 &&
      s.files[0] === file &&
      Object.hasOwn(s.acceptanceCases, criterion),
  );
  const result = test && evidence.reports.find(r => r.key === test.key)?.report;
  if (
    !result ||
    result.framework !== 'playwright' ||
    !result.passed ||
    result.acceptance[criterion] !== 'passed' ||
    !result.cases.some(c => c.file === file) ||
    result.cases.some(c => c.status !== 'passed')
  )
    return invalid();
  return frozen.taskTest;
}

function returnedBrowserCommand(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  decision: QualityHumanDecision,
  evidence: QualityExecution,
) {
  const target = decision.targets?.[1];
  const check = decision.allowance?.nodes[1]?.restriction;
  if (
    !target ||
    check?.lane !== 'acceptance' ||
    check.dispatchId !== target.dispatchId
  )
    return invalid();
  const {row, threadId, prior, frozen} = owner(store, session, wf, target.code);
  if (
    row.dispatch !== check.dispatchId ||
    row.task !== check.taskId ||
    row.status !== 'completed' ||
    row.task_status !== 'completed' ||
    threadId !== target.threadId ||
    prior.commit !== target.previousCommit ||
    check.criterionId !== target.criterionId
  )
    return invalid();
  return protectedBrowserCommand(
    frozen,
    evidence,
    check.file,
    target.criterionId,
  );
}

export interface ReturnComparison {
  request: ReturnRegression;
  baseline: ObservationProof;
  original: NonNullable<
    NonNullable<IntegrationCheckpoint['systemRepair']>['browserRegression']
  >;
}

export function hasReturnedRegression(
  repair:
    | (Pick<IntegrationCheckpoint, 'tree' | 'systemRepair'> & {
        candidate?: string;
      })
    | undefined,
  file: string,
  comparison?: ReturnComparison,
) {
  const proof = repair?.systemRepair?.browserRegression;
  return (
    !!proof &&
    repair?.systemRepair?.lane === 'business' &&
    proof.tree === repair.tree &&
    proof.command === 'npx playwright test ' + file &&
    Number.isSafeInteger(proof.passed) &&
    proof.passed > 0 &&
    /^[0-9a-f]{64}$/.test(proof.casesDigest) &&
    (comparison
      ? proof.comparison?.revision === repair.candidate &&
        comparison.original.tree === comparison.request.tree &&
        comparison.original.command === proof.command &&
        proof.passed === comparison.original.passed &&
        proof.casesDigest === comparison.original.casesDigest &&
        matchesObservation(
          comparison.request,
          proof.comparison,
          proof.tree,
          comparison.baseline,
        )
      : !proof.comparison)
  );
}

export type RegressionProof =
  | ObservationProof
  | {
      revision: string;
      tree: string;
      command: string;
      testDigest: string;
      exitCode: 1;
      decision: 'REVIEW_REQUIRED';
      failedCases: readonly string[];
      skipped: number;
      step?: string;
      durationMs: number;
      logDigest: string;
    };

type RegressionGrant = {
  via: 'trusted-window';
  note: string;
  at: string;
  regression: ReturnRegression;
  proof?: RegressionProof;
};

export function grantReturnRegression(
  store: ForgeStore,
  regression: ReturnRegression,
  proof: RegressionProof,
  note?: string,
) {
  const key =
    (regression.comparison
      ? 'return-observation:'
      : regression.retryOf
        ? 'return-context:'
        : 'return-regression:') + regression.evidenceId;
  if (
    proof.tree !== regression.tree ||
    proof.revision !== regression.revision ||
    (regression.comparison
      ? !(
          'suite' in proof &&
          canObserve(regression) &&
          matchesObservation(regression, proof, regression.tree)
        )
      : !('exitCode' in proof && proof.exitCode === 1)) ||
    !proof.failedCases.length ||
    !note?.trim() ||
    note.length > 500 ||
    store.getMeta(key)
  )
    return invalid();
  store.setMeta(key, {
    via: 'trusted-window',
    at: new Date().toISOString(),
    regression,
    proof,
    note: note.trim(),
  } satisfies RegressionGrant);
}

export function proposedRegression() {
  const pin = process.env.HARNESSLESS_RETURN_REGRESSION;
  if (!pin || pin.length > 4096) return;
  try {
    const request = JSON.parse(pin);
    if (
      typeof request?.sessionId === 'string' &&
      typeof request.workflowId === 'string' &&
      typeof request.observation === 'string' &&
      request.observation.trim().length > 0 &&
      request.observation.length <= 1000 &&
      /^[a-f0-9]{64}$/.test(request.digest) &&
      (!request.comparison || canObserve(request))
    )
      return request as ReturnRegression;
  } catch {
    return;
  }
}

export function recordedRepair(
  store: ForgeStore,
  session: string,
  workflow: string,
  target: ReturnTarget,
  origin: string,
  original: ReturnFile,
  evidenceId: string,
) {
  const row = store.db
    .prepare(
      `SELECT b.project,b.dispatch,b.tree,b.fingerprint,e.id,e.data_json,d.completed_at,d.run_id, t.bot_id, w.data_json worker
 FROM orch_coding_budget b
 JOIN orch_dispatches d ON d.id=b.dispatch AND d.task_id=b.task AND d.status='completed'
 JOIN orch_dispatches p ON p.id=d.retry_of_dispatch_id AND p.task_id=d.task_id AND p.run_id=d.run_id
 JOIN orch_runs r ON r.id=d.run_id AND r.session_id=?
 JOIN chief_threads t ON t.id=? AND t.session_id=r.session_id AND t.orca_task_id=b.task AND t.repo_id=b.project AND t.bot_id=b.owner
 JOIN chief_thread_events e ON e.thread_id=t.id AND e.kind='frozen-integration'
 AND json_extract(e.data_json,'$.tree')=b.tree AND json_extract(e.data_json,'$.base')=?
 JOIN chief_thread_events w ON w.id=(SELECT max(id) FROM chief_thread_events WHERE thread_id=t.id AND kind='worker-end' AND id<e.id AND json_extract(data_json,'$.readOnly')=0)
 WHERE d.attempt_number=? AND p.id=? AND p.attempt_number=d.attempt_number-1 AND d.completed_at IS NOT NULL AND d.capability_revoked_at IS NOT NULL
 AND b.task=? AND b.card=? AND b.workflow=? AND b.failure IS NULL AND b.candidate IS NOT NULL
 AND b.grant_reason='scoped_return' AND b.grant_detail=?`,
    )
    .all(
      session,
      target.threadId,
      origin,
      original.attempt,
      original.dispatchId,
      original.taskId,
      target.taskId,
      workflow,
      evidenceId,
    );
  if (row.length !== 1) return invalid();
  const event = row[0]!;
  const cp: IntegrationCheckpoint & {candidate: string} = JSON.parse(
    String(event.data_json),
  );
  const executor = verifiedWorker(
    JSON.parse(String(event.worker)),
    String(event.bot_id),
    cp.candidate,
  );
  if (!executor) return invalid();

  if (
    cp.workflowId !== workflow ||
    cp.fingerprint !== event.fingerprint ||
    cp.code !== target.code ||
    cp.taskId !== target.taskId ||
    cp.systemRepair?.evidenceId !== evidenceId ||
    cp.systemRepair.issueId !== target.issueId ||
    cp.systemRepair.lane !== 'business' ||
    cp.commit === origin
  )
    return invalid();
  return {cp, event, executor};
}

// Read the historical intermediate commit separately. It can never satisfy current acceptance.
export function regressionRecord(
  store: ForgeStore,
  session: string,
  workflow: string,
  decision: QualityHumanDecision,
  origin: string,
  proposed?: ReturnRegression,
) {
  const grant = store.getMeta<RegressionGrant>(
    'return-regression:' + decision.evidenceId,
  );
  if (!grant && !proposed) {
    if (
      store.getMeta('return-observation:' + decision.evidenceId) ||
      store.getMeta('return-context:' + decision.evidenceId)
    )
      return invalid();
    return;
  }
  const extra =
    grant &&
    store.getMeta<RegressionGrant>('return-context:' + decision.evidenceId);
  const request = grant?.regression ?? proposed;
  const observed = store.getMeta<RegressionGrant>(
    'return-observation:' + decision.evidenceId,
  );
  const comparison =
    observed?.regression ?? (proposed?.comparison ? proposed : undefined);
  if (
    (observed && proposed) ||
    (comparison && (!extra || !comparison.comparison || comparison.retryOf))
  )
    return invalid();
  const node = decision.allowance?.nodes[0];
  const original = node?.restriction;
  const target = decision.targets?.[0];
  if (
    !request ||
    !target ||
    !original ||
    original.lane !== 'business' ||
    !node.extraNodeRepair ||
    decision.allowance?.nodes.length !== 2 ||
    decision.allowance.nodes[1]?.restriction?.lane !== 'acceptance' ||
    original.dispatchId !== target.dispatchId ||
    original.criterionId !== target.criterionId ||
    original.attempt !== taskLimit + 2 ||
    decision.action !== 'return' ||
    (grant &&
      ((proposed && !proposed.retryOf && !comparison) ||
        grant.via !== 'trusted-window' ||
        !grant.note?.trim()))
  )
    return invalid();
  const {cp, event, executor} = recordedRepair(
    store,
    session,
    workflow,
    target,
    origin,
    original,
    decision.evidenceId,
  );
  const expected: ReturnRegression = {
    repoId: String(event.project),
    sessionId: session,
    workflowId: workflow,
    evidenceId: decision.evidenceId,
    revision: cp.commit,
    tree: cp.tree,
    dispatchId: String(event.dispatch),
    file: original.file,
    digest: request.digest,
    observation: request.observation,
  };
  if (
    cp.systemRepair?.browserRegression ||
    cp.commit === origin ||
    sha256Canonical(expected) !== sha256Canonical(request)
  )
    return invalid();
  const current = extra?.regression ?? proposed ?? request;
  const failed =
    current.retryOf &&
    failedReturnContext(
      store.db,
      original.taskId,
      request.dispatchId,
      current.retryOf,
      decision.evidenceId,
      request.revision,
    );
  if (
    current.retryOf &&
    (!grant ||
      !failed ||
      sha256Canonical({...expected, retryOf: current.retryOf}) !==
        sha256Canonical(current))
  )
    return invalid();
  if (
    extra &&
    ((proposed && !comparison) ||
      !extra.regression.retryOf ||
      extra.via !== 'trusted-window' ||
      !extra.note?.trim() ||
      extra.proof?.tree !== expected.tree ||
      extra.proof.revision !== expected.revision ||
      !('exitCode' in extra.proof) ||
      extra.proof.exitCode !== 1 ||
      !extra.proof.failedCases.length)
  )
    return invalid();
  const record = {
    request: current,
    proof: extra?.proof ?? grant?.proof,
    executor,
    eventId: Number(event.id),
    runId: String(event.run_id),
    createdAt: String(failed ? failed.completed_at : event.completed_at),
    scope: {
      ...original,
      attempt: original.attempt + 1 + Number(!!failed),
      dispatchId: current.retryOf ?? request.dispatchId,
    },
  };
  if (!comparison) return {...record, prior: undefined, comparison: undefined};
  const next = recordedRepair(
    store,
    session,
    workflow,
    target,
    request.revision,
    record.scope,
    decision.evidenceId,
  );
  const expectedNext: ReturnRegression = {
    ...expected,
    revision: next.cp.commit,
    tree: next.cp.tree,
    dispatchId: String(next.event.dispatch),
    comparison: comparison.comparison,
    observation: comparison.observation,
    digest: comparison.digest,
  };
  const proof = observed?.proof;
  if (
    next.event.run_id !== event.run_id ||
    next.event.project !== event.project ||
    next.event.fingerprint !== event.fingerprint ||
    Number(next.event.id) <= Number(event.id) ||
    !hasReturnedRegression(
      next.cp,
      decision.allowance!.nodes[1]!.restriction!.file,
    ) ||
    sha256Canonical(expectedNext) !== sha256Canonical(comparison) ||
    (observed &&
      (observed.via !== 'trusted-window' ||
        !observed.note?.trim() ||
        !proof ||
        !('suite' in proof) ||
        !matchesObservation(comparison, proof, comparison.tree)))
  )
    return invalid();
  return {
    ...record,
    prior: record,
    request: comparison,
    proof,
    comparison:
      proof && 'suite' in proof
        ? {
            request: comparison,
            baseline: proof,
            original: next.cp.systemRepair!.browserRegression!,
          }
        : undefined,
    executor: next.executor,
    eventId: Number(next.event.id),
    createdAt: String(next.event.completed_at),
    scope: {
      ...record.scope,
      attempt: record.scope.attempt + 1,
      dispatchId: comparison.dispatchId,
    },
  };
}

export function candidateReturn(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  runId?: string,
) {
  const rows = store.db
    .prepare(
      `SELECT a.report_json,h.decision_json FROM orch_quality_decisions h
    JOIN orch_quality_attempts a ON a.id=h.evidence_id AND a.decision='PASS'
    JOIN orch_tasks t ON t.id=a.task_id JOIN orch_runs r ON r.id=t.run_id
    JOIN orch_task_quality q ON q.task_id=t.id
    JOIN orch_dispatches d ON d.id=a.dispatch_id AND d.task_id=t.id AND d.run_id=r.id
    WHERE r.session_id=? AND r.status='active' AND (? IS NULL OR r.id=?)
      AND json_extract(q.binding_json,'$.workflowId')=? AND json_extract(q.binding_json,'$.stage')='system'
      AND json_extract(q.binding_json,'$.candidateThreadId') IS NULL
      AND json_extract(h.decision_json,'$.action')='return' AND d.status='completed'
      AND NOT EXISTS (SELECT 1 FROM orch_quality_attempts n WHERE n.task_id=t.id AND n.rowid>a.rowid)`,
    )
    .all(session, runId ?? null, runId ?? null, wf.id);
  if (!rows.length) return;
  if (rows.length !== 1) return invalid();
  const decision: QualityHumanDecision = JSON.parse(
    String(rows[0]!.decision_json),
  );
  const evidence: QualityExecution = JSON.parse(String(rows[0]!.report_json));
  const targets = decision.targets;
  if (!targets?.length) return;
  const first = owner(store, session, wf, targets[0]!.code);
  const checkpoints = first.state.checkpoints;
  const start = checkpoints.findIndex(
    cp => cp.commit === evidence.revision && cp.tree === evidence.tree,
  );
  if (start < 0 || decision.evidenceId !== evidence.id) return invalid();
  const gap = decision.allowance?.testGap;
  if (
    gap &&
    (targets.length !== 1 ||
      decision.allowance?.nodes.length !== 1 ||
      decision.allowance.systemDispatchId !== evidence.dispatchId ||
      gap.systemDispatch !== evidence.dispatchId ||
      gap.previousCommit !== targets[0]?.previousCommit ||
      decision.allowance.nodes[0]?.restriction?.lane !== 'acceptance' ||
      gap.attempt !== decision.allowance.nodes[0]?.restriction?.attempt)
  )
    return invalid();
  const extension =
    (gap ? undefined : decision.allowance?.nodes[0]?.restriction) &&
    regressionRecord(store, session, wf.id, decision, evidence.revision);
  const previous = extension?.prior;
  if (
    previous &&
    (checkpoints[start + 1]?.commit !== previous.request.revision ||
      checkpoints[start + 1]?.tree !== previous.request.tree ||
      !extension?.comparison)
  )
    return invalid();
  const intermediate = checkpoints[start + 1 + Number(!!previous)];
  if (
    extension &&
    (intermediate?.commit !== extension.request.revision ||
      intermediate.tree !== extension.request.tree)
  )
    return invalid();
  const offset = start + Number(!!extension) + Number(!!previous);
  const repairs = checkpoints.slice(offset + 1, offset + 1 + targets.length);
  const testFile = decision.allowance?.nodes[1]?.restriction?.file;
  const upstreamPassed =
    !!testFile &&
    hasReturnedRegression(repairs[0], testFile, extension?.comparison);
  for (const [i, cp] of repairs.entries()) {
    const target = targets[i]!;
    if (
      cp.taskId !== target.taskId ||
      cp.code !== target.code ||
      cp.systemRepair?.evidenceId !== evidence.id ||
      cp.systemRepair.issueId !== target.issueId ||
      cp.systemRepair.lane !==
        (decision.allowance?.nodes.find(n => n.dispatchId === target.dispatchId)
          ?.restriction?.lane ?? 'business') ||
      cp.commit === cp.base ||
      (gap &&
        (!cp.systemRepair.browserRegression ||
          cp.systemRepair.browserRegression.command !== first.frozen.taskTest ||
          cp.systemRepair.browserRegression.tree !== cp.tree ||
          cp.systemRepair.browserRegression.passed <= gap.passed)) ||
      cp.tree === checkpoints[offset + i]!.tree ||
      (extension && i === 0 && !upstreamPassed)
    )
      return invalid();
  }
  const retry = repairs.length === 0 ? extension : undefined;
  const next = retry
    ? {
        ...targets[0]!,
        dispatchId: retry.scope.dispatchId,
        previousCommit: retry.request.revision,
        observation: retry.request.observation,
      }
    : targets[repairs.length];
  if (!next)
    return {
      evidence,
      targets,
      extension,
      repairs,
      followups: checkpoints.slice(offset + 1 + targets.length),
      allowance: decision.allowance,
      head: first.state.latest,
    };
  const {state, prior, row, threadId} =
    next.code === targets[0]!.code
      ? first
      : owner(store, session, wf, next.code);
  if (
    !state.latest ||
    prior.taskId !== next.taskId ||
    prior.commit !== next.previousCommit ||
    next.threadId !== threadId
  )
    return invalid();
  const testScope = testReturnFile(decision.allowance, next);
  const testReplay =
    testScope &&
    (gap
      ? next === targets[0] &&
        state.latest.commit === evidence.revision &&
        state.latest.tree === evidence.tree &&
        prior.tree === gap.executionTree
      : next === targets[1] &&
        upstreamPassed &&
        state.latest.commit === repairs[0]?.commit)
      ? returnedTestReplay(
          store,
          session,
          wf.id,
          evidence.id,
          next,
          testScope,
          state.latest.commit,
        )
      : undefined;
  const replay =
    testReplay ??
    (decision.allowance &&
    row.dispatch !== next.dispatchId &&
    (row.status === 'failed' || row.status === 'dispatched') &&
    store.db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='native_attempts'")
      .get()
      ? savedReturnReplay(
          store,
          next,
          evidence,
          state.latest.commit,
          String(row.dispatch),
          row.status === 'dispatched',
        )
      : undefined);
  const active =
    row.status === 'dispatched' &&
    store.db
      .prepare(
        "SELECT 1 FROM orch_dispatches WHERE id=? AND task_id=? AND retry_of_dispatch_id=? AND status='dispatched'",
      )
      .get(
        String(row.dispatch),
        String(row.task),
        replay?.attestation?.blocked ?? next.dispatchId,
      );
  const permit = decision.allowance?.nodes.find(
    n => n.code === next.code && (retry || n.dispatchId === next.dispatchId),
  );
  const savedTest = testReplay?.attestation;
  const contextRetry = !!retry?.request.retryOf || !!savedTest;
  const extraNodeRepairs = gap
    ? Math.max(0, gap.repairs + Number(!!savedTest) - 1)
    : Number(!!permit?.extraNodeRepair) +
      Number(!!savedTest) +
      (retry ? retry.scope.attempt - taskLimit - 2 : 0);
  const restriction =
    savedTest && testScope
      ? {
          ...testScope,
          dispatchId: savedTest.blocked,
          attempt: testScope.attempt + 1,
        }
      : (retry?.scope ?? permit?.restriction);
  const budget = codingBudget(store.db, String(row.task));
  if (
    restriction &&
    (restriction.taskId !== row.task ||
      restriction.dispatchId !== (savedTest?.blocked ?? next.dispatchId) ||
      restriction.criterionId !== next.criterionId ||
      !JSON.parse(String(row.scope_json)).includes(restriction.file) ||
      (active &&
        !store.db
          .prepare(
            "SELECT 1 FROM orch_coding_budget WHERE dispatch=? AND task=? AND grant_reason='scoped_return' AND grant_detail=?",
          )
          .get(row.dispatch!, row.task!, evidence.id)))
  )
    return invalid();
  const eligible =
    active ||
    (replay?.attestation &&
      !savedTest &&
      row.status === 'failed' &&
      (row.task_status === 'failed' || row.task_status === 'ready') &&
      codingBudget(store.db, String(row.task))?.reason === null) ||
    (row.dispatch === (savedTest?.blocked ?? next.dispatchId) &&
      row.task_status === (contextRetry ? 'failed' : 'completed') &&
      row.status === (contextRetry ? 'failed' : 'completed') &&
      (restriction
        ? (budget?.reason === 'RESOURCE_LIMIT' ||
            (!!gap && budget?.reason === 'REVISION_LIMIT')) &&
          budget.remaining.workflow > 0
        : budget?.reason === null) &&
      nodeRepairCount(store, threadId) < 2 + extraNodeRepairs);
  const missingRegression =
    !gap &&
    restriction?.lane === 'acceptance' &&
    (restriction.file !== testFile || !upstreamPassed);
  const repair =
    eligible &&
    (!gap ||
      (prior.tree === gap.executionTree &&
        state.latest.commit === evidence.revision &&
        state.latest.tree === evidence.tree &&
        (active ||
          nodeRepairCount(store, threadId) ===
            gap.repairs + Number(!!savedTest)))) &&
    !missingRegression &&
    (!retry?.comparison || canObserve(retry.request)) &&
    state.checkpoints.filter(cp => cp.taskId === next.taskId).length <
      3 + extraNodeRepairs
      ? {
          threadId,
          ...(replay?.attestation && {replay: replay.attestation}),
          extraNodeRepairs,
          contextRetry,
          reproduction: retry?.proof,
          comparison: retry?.comparison,
          taskId: next.taskId,
          code: next.code,
          commit: state.latest.commit,
          tree: state.latest.tree,
          previousCommit: prior.commit,
          stageTaskId: evidence.taskId,
          evidenceId: evidence.id,
          issueId: next.issueId,
          criterionId: next.criterionId,
          restriction,
          ...(gap && {
            browserRegression: first.frozen.taskTest,
            protectedCases: evidence.reports
              .find(item => item.key === gap.suite)!
              .report.cases.map(c => c.name),
          }),
          ...(restriction?.lane === 'business' && {
            browserRegression: returnedBrowserCommand(
              store,
              session,
              wf,
              decision,
              evidence,
            ),
          }),
          lane: restriction?.lane ?? ('business' as const),
          reason: next.observation,
        }
      : undefined;
  let offer;
  const proposed = gap ? undefined : proposedRegression();
  if (
    proposed &&
    (proposed.comparison
      ? extension?.request.retryOf &&
        !previous &&
        repairs.length === 1 &&
        !missingRegression &&
        eligible &&
        first.row.status === 'completed' &&
        first.row.task_status === 'completed' &&
        proposed.dispatchId === first.row.dispatch
      : proposed.retryOf
        ? extension &&
          !extension.request.retryOf &&
          !repairs.length &&
          first.row.dispatch === proposed.retryOf &&
          first.row.status === 'failed' &&
          first.row.task_status === 'failed'
        : missingRegression &&
          !extension &&
          repairs.length === 1 &&
          eligible &&
          first.row.status === 'completed' &&
          first.row.task_status === 'completed' &&
          proposed.dispatchId === first.row.dispatch) &&
    proposed.workflowId === wf.id &&
    proposed.sessionId === session &&
    proposed.evidenceId === evidence.id &&
    state.latest.commit === proposed.revision &&
    first.scope.includes(proposed.file) &&
    nodeRepairCount(store, first.threadId) ===
      3 + Number(!!proposed.retryOf) + (proposed.comparison ? 2 : 0) &&
    checkpoints.filter(c => c.taskId === first.prior.taskId).length ===
      4 + Number(!!proposed.comparison) &&
    !store.db
      .prepare(
        "SELECT 1 FROM orch_dispatches d JOIN orch_runs r ON r.id=d.run_id WHERE r.session_id=? AND d.status IN ('pending','dispatched')",
      )
      .get(session)
  ) {
    const limit = codingBudget(store.db, String(first.row.task));
    if (limit?.reason === 'RESOURCE_LIMIT' && limit.remaining.workflow >= 2) {
      const command = returnedBrowserCommand(
        store,
        session,
        wf,
        decision,
        evidence,
      );
      const record = regressionRecord(
        store,
        session,
        wf.id,
        decision,
        evidence.revision,
        proposed,
      );
      if (record) offer = {...record, command};
    }
  }
  return {
    evidence,
    targets,
    extension,
    offer,
    next,
    missingRegression,
    replay,
    active: !!active,
    repair: offer?.request.comparison ? undefined : repair,
    repairs,
    allowance: decision.allowance,
    head: state.latest,
  };
}

// A coverage dispute can follow the single protocol retry, never another dispute.
export function returnedReviewRecovery(
  store: ForgeStore,
  session: string,
  workflow: string,
  returned: ReturnType<typeof candidateReturn>,
  task: string,
  environment: string,
  specDigest: string,
  coverageFor: (report: QualityExecution) => ReviewRecovery['coverage'],
) {
  const head = returned?.head;
  const allowance = returned?.allowance;
  if (
    !head ||
    !allowance ||
    returned.next ||
    !allowance.nodes.some(n => n.restriction) ||
    head.commit !== returned.repairs.at(-1)?.commit ||
    returned.evidence.environment !== environment ||
    returned.evidence.specDigest !== specDigest
  )
    return;
  const record = store.db
    .prepare(
      `SELECT d.id,d.run_id,v.grant_reason,v.grant_detail,v.charge,a.report_json
       FROM orch_verification_budget v
       JOIN orch_dispatches d ON d.id=v.dispatch AND d.task_id=v.task AND d.status='failed'
       JOIN orch_dispatches prior ON prior.id=d.retry_of_dispatch_id AND prior.task_id=d.task_id AND prior.run_id=d.run_id
       JOIN orch_runs r ON r.id=d.run_id AND r.session_id=v.session AND r.status='active'
       JOIN orch_quality_attempts a ON a.id=v.evidence AND a.task_id=d.task_id AND a.dispatch_id=d.id
       JOIN orch_dispatches sys ON sys.id=? AND sys.task_id=? AND sys.run_id=d.run_id
       WHERE v.session=? AND v.workflow=? AND v.task=? AND v.stage='review'
         AND ((v.charge='protocol' AND prior.id=?) OR
           (v.charge='recheck' AND prior.status='failed' AND prior.retry_of_dispatch_id=? AND EXISTS(
             SELECT 1 FROM orch_verification_budget p WHERE p.dispatch=prior.id AND p.task=v.task AND p.charge='protocol'
             AND p.grant_reason='review_protocol' AND p.revision=v.revision AND p.stage='review' AND p.workflow=v.workflow
             AND json_extract(p.grant_detail,'$.scope.returnId')=?)))
         AND v.revision=? AND a.decision='REVIEW_REQUIRED' AND d.capability_revoked_at IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM orch_dispatches later WHERE later.task_id IN(d.task_id,sys.task_id) AND
           later.attempt_number>CASE WHEN later.task_id=d.task_id THEN d.attempt_number ELSE sys.attempt_number END)
         AND NOT EXISTS (SELECT 1 FROM orch_dispatches busy WHERE busy.run_id=r.id AND busy.status IN ('pending','dispatched'))`,
    )
    .get(
      allowance.systemDispatchId,
      returned.evidence.taskId,
      session,
      workflow,
      task,
      allowance.reviewDispatchId,
      allowance.reviewDispatchId,
      returned.evidence.id,
      head.commit,
    );
  if (!record) return;
  const review: QualityExecution = JSON.parse(String(record.report_json));
  const coverage =
    record.charge === 'recheck' ? coverageFor(review) : undefined;
  const originals = returnFindings(returned);
  const carried =
    review.findings?.filter(f => f.id !== coverage?.issueId) ?? [];
  if (
    review.charge !== record.charge ||
    (record.charge === 'recheck' &&
      (!coverage ||
        carried.length !== 2 ||
        carried[0]?.verification?.evidenceId !== review.id ||
        carried[1]?.verification)) ||
    review.decision !== 'REVIEW_REQUIRED' ||
    review.dispatchId !== record.id ||
    review.taskId !== task ||
    review.revision !== head.commit ||
    review.tree !== head.tree ||
    review.environment !== environment ||
    review.specDigest !== specDigest ||
    sha256Canonical(
      carried.map(f => {
        const copy = {...f};
        delete copy.verification;
        return copy;
      }),
    ) !== sha256Canonical(originals) ||
    (!coverage && carried.some(f => f.verification))
  )
    return;
  const scope: ReviewRecovery = {
    ...(coverage && {coverage}),
    evidenceId: review.id,
    returnId: returned.evidence.id,
    revision: head.commit,
    tree: head.tree,
    digest: sha256Canonical([
      session,
      workflow,
      record.run_id,
      allowance,
      review,
      head,
    ]),
  };
  const granted =
    record.grant_reason === (coverage ? 'review_coverage' : 'review_protocol');
  if (granted) {
    const detail = JSON.parse(String(record.grant_detail));
    if (
      detail?.via !== 'trusted-window' ||
      !detail.note?.trim() ||
      sha256Canonical(detail.scope) !== sha256Canonical(scope)
    )
      return invalid();
  } else if (
    record.grant_reason ||
    record.id !==
      (coverage
        ? process.env.HARNESSLESS_REVIEW_COVERAGE_DISPATCH
        : process.env.HARNESSLESS_REVIEW_PROTOCOL_DISPATCH)
  )
    return;
  return {scope, granted, dispatch: String(record.id)};
}

// Retain the actual final-batch refusal, not the supervisor's summary of earlier findings.
function returnedReviewReason(
  store: ForgeStore,
  session: string,
  workflow: string,
  review: QualityExecution,
) {
  const rows = store.db
    .prepare(
      `SELECT m.value_json FROM native_attempts n JOIN meta_kv m
    ON m.key='candidate-review:'||n.operation||':'||n.session_hash
    WHERE n.role='system-review' AND n.session=? AND n.operation=? AND n.ok=1 AND n.model=n.attested
    AND n.started BETWEEN ? AND ? AND json_extract(m.value_json,'$.bot')=n.thread
    AND json_extract(m.value_json,'$.model')=n.attested AND json_extract(m.value_json,'$.cli')=n.cli
    AND json_extract(m.value_json,'$.sessionHash')=n.session_hash
    AND json_extract(m.value_json,'$.part')=json_extract(m.value_json,'$.total')
    ORDER BY n.started DESC LIMIT 1`,
    )
    .get(
      session,
      review.revision,
      Date.parse(review.startedAt),
      Date.parse(review.finishedAt),
    );
  if (!rows) return;
  const receipt = JSON.parse(String(rows.value_json));
  if (
    receipt.workflowId !== workflow ||
    receipt.sessionId !== session ||
    receipt.tree !== review.tree ||
    receipt.revision !== review.revision ||
    receipt.specDigest !== review.specDigest ||
    typeof receipt.text !== 'string' ||
    receipt.diagnostics?.finalHash !== sha256Text(receipt.text)
  )
    return;
  let value;
  try {
    value = JSON.parse(
      receipt.text.trim().replace(/^`{3}(?:json)?\s*|\s*`{3}$/gi, ''),
    );
  } catch {
    return;
  }
  if (
    value?.revision !== review.revision ||
    value.approved !== false ||
    !Array.isArray(value.findings) ||
    value.findings.length ||
    typeof value.unresolvedReason !== 'string' ||
    value.unresolvedReason.trim().length < 16 ||
    value.unresolvedReason.length > 1000
  )
    return;
  return {
    reason: value.unresolvedReason.trim() as string,
    receiptHash: sha256Canonical(receipt),
  };
}

export function sourceContinuation(
  store: ForgeStore,
  scope: TestExtension,
  comparison: ReturnComparison,
) {
  const pair = scope.paired,
    source = pair?.source;
  if (!source || !pair || scope.continuation) return;
  const pin = comparison.request;
  const saved = store.getMeta<{
    via: string;
    note: string;
    extension: TestExtension;
  }>('source-continuation:' + scope.evidenceId);
  const requested = process.env.HARNESSLESS_SOURCE_CONTINUATION;
  if (!saved && (!requested || requested.length > 4096)) return;
  const entry = saved?.extension.continuation;
  let offer;
  try {
    offer = saved
      ? {...entry, dispatchId: saved.extension.dispatchId}
      : JSON.parse(requested!);
  } catch {
    return;
  }
  if (
    typeof offer?.dispatchId !== 'string' ||
    typeof offer.observation !== 'string' ||
    !offer.observation.trim() ||
    offer.observation.length > 1000
  )
    return;
  const row = store.db
    .prepare(
      `SELECT d.worktree_path,t.scope_json,b.tree,b.candidate,e.id,e.data_json worker,o.id observed,o.data_json details,w.data_json response
    FROM orch_dispatches d
    JOIN orch_dispatches prior ON prior.id=d.retry_of_dispatch_id AND prior.run_id=d.run_id AND prior.task_id=d.task_id
    JOIN orch_coding_budget b ON b.dispatch=d.id AND b.task=d.task_id AND b.grant_reason='source_repair' AND b.failure='verification'
    JOIN orch_runs r ON r.id=d.run_id AND r.session_id=? AND r.status='active'
    JOIN chief_threads t ON t.id=? AND t.session_id=r.session_id AND t.orca_task_id=b.task AND t.repo_id=b.project AND t.bot_id=b.owner AND t.worktree_path=d.worktree_path
    JOIN chief_thread_events w ON w.thread_id=t.id AND w.kind='worker-response' AND json_extract(w.data_json,'$.dispatchId')=d.id
    JOIN chief_thread_events e ON e.thread_id=t.id AND e.kind='worker-end' AND e.id>w.id AND json_extract(e.data_json,'$.workerId')=json_extract(w.data_json,'$.workerId')
    JOIN native_attempts n ON n.thread=t.id AND n.session=r.session_id AND n.role=b.owner AND n.ok=1 AND n.model=n.attested
     AND n.session_hash=json_extract(w.data_json,'$.receipt.sessionHash') AND n.cli=json_extract(w.data_json,'$.receipt.provider')
    JOIN chief_thread_events o ON o.thread_id=t.id AND o.id>e.id AND o.kind='return-observation' AND json_extract(o.data_json,'$.proof.tree')=b.tree
    WHERE d.id=? AND d.status='failed' AND d.failure_count=0 AND d.capability_revoked_at IS NOT NULL AND d.completed_at IS NOT NULL
    AND prior.id=? AND prior.status='completed' AND d.attempt_number=? AND d.task_id=?
    AND b.workflow=? AND b.project=? AND b.grant_detail=? AND b.candidate IS NOT NULL`,
    )
    .all(
      pin.sessionId,
      scope.threadId,
      offer.dispatchId,
      scope.dispatchId,
      pair.attempt,
      scope.taskId,
      pin.workflowId,
      pin.repoId,
      scope.reviewDispatch,
    );
  if (row.length !== 1) return;
  const result = row[0]!;
  const end = JSON.parse(String(result.worker)),
    response = JSON.parse(String(result.response)),
    details = JSON.parse(String(result.details));
  const artifact = end.artifact,
    proof: ObservationProof = details.proof;
  const executor = verifiedWorker(end, 'core-builder', offer.revision);
  const draft = store.v4.getScopedEditReceipt(end.workerId);
  const file = draft?.edits[0];
  if (
    !executor ||
    !draft ||
    !file ||
    draft.previousThreadId ||
    draft.edits.length !== 1 ||
    file.path !== scope.file ||
    draft.baseCommit !== scope.revision ||
    draft.repositoryRoot !== result.worktree_path ||
    draft.repoId !== pin.repoId ||
    draft.sessionId !== pin.sessionId ||
    draft.threadId !== end.workerId ||
    sha256Canonical(draft.authorizedPaths) !==
      sha256Canonical(JSON.parse(String(result.scope_json))) ||
    file.sha256 !== sha256Text(file.content) ||
    !response.receipt?.toolFree ||
    response.receipt.baseCommit !== scope.revision ||
    response.receipt.actualModel !== executor.model ||
    response.receipt.sessionHash !== executor.sessionHash ||
    response.receipt.diagnostics?.finalHash !== sha256Text(response.text) ||
    artifact.treeSha !== result.tree ||
    result.tree !== offer.tree ||
    artifact.commitSha !== offer.revision ||
    artifact.changedFiles.length !== 1 ||
    artifact.changedFiles[0] !== scope.file ||
    artifact.verification.exitCode !== 0 ||
    details.inputsChanged !== false ||
    details.original.tree !== result.tree ||
    details.original.casesDigest !== source.casesDigest ||
    details.original.passed !== source.passed ||
    details.original.command !== comparison.original.command ||
    proof.revision !== offer.revision ||
    proof.tree !== offer.tree ||
    proof.logDigest !== offer.logDigest ||
    proof.suite !== pin.comparison?.suite ||
    proof.casesDigest !== comparison.baseline.casesDigest ||
    !proof.failedCases.length ||
    proof.passed <= comparison.baseline.passed ||
    proof.passed + proof.failedCases.length !== pin.comparison.total ||
    proof.failedCases.some(c => !comparison.baseline.failedCases.includes(c))
  )
    return;
  const extension: TestExtension = {
    ...scope,
    dispatchId: offer.dispatchId,
    nodeRepairs: scope.nodeRepairs + 1,
    paired: {...pair, attempt: pair.attempt + 1},
    continuation: {
      original: scope.dispatchId,
      worker: end.workerId,
      revision: offer.revision,
      tree: offer.tree,
      sha256: file.sha256,
      logDigest: proof.logDigest,
      observation: offer.observation,
      digest: sha256Canonical([
        scope,
        result.id,
        result.observed,
        result.candidate,
        executor,
        draft,
        response.receipt,
        details,
      ]),
    },
  };
  if (
    saved &&
    (saved.via !== 'trusted-window' ||
      !saved.note?.trim() ||
      sha256Canonical(saved.extension) !== sha256Canonical(extension))
  )
    return invalid();
  return {extension, granted: !!saved, proof, executor};
}

// Recover only a still-open source finding after its paired browser test was accepted.
function sourceAfterTest(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  returned: NonNullable<ReturnType<typeof candidateReturn>>,
  test: TestExtension,
  criteria: readonly QualityCriterion[],
) {
  const {evidence, targets, extension, followups, head, allowance} = returned;
  const base = followups?.[0];
  const target = targets[0];
  const downstream = targets[1];
  if (
    !head ||
    !test.paired ||
    !extension?.comparison ||
    !allowance ||
    !target ||
    !downstream ||
    !base ||
    followups.length > 2 ||
    base.systemRepair?.lane !== 'acceptance' ||
    sha256Canonical(base.systemRepair.testExtension ?? null) !==
      sha256Canonical(test)
  )
    return;
  const record = store.db
    .prepare(
      `SELECT v.grant_reason,v.grant_detail,v.dispatch,v.evidence,a.report_json,b.dispatch test_dispatch,
    NOT EXISTS(SELECT 1 FROM orch_dispatches n WHERE n.task_id=d.task_id AND n.attempt_number>d.attempt_number) latest
    FROM orch_verification_budget v
    JOIN orch_dispatches d ON d.id=v.dispatch AND d.task_id=v.task AND d.status='failed'
    JOIN orch_quality_attempts a ON a.dispatch_id=d.id AND a.id=v.evidence AND a.task_id=v.task AND a.decision='REVIEW_REQUIRED'
    JOIN orch_dispatches t ON t.task_id=? AND t.retry_of_dispatch_id=? AND t.status='completed'
    JOIN orch_runs tr ON tr.id=t.run_id AND tr.session_id=v.session AND tr.status='active'
    JOIN orch_dispatches prev ON prev.id=t.retry_of_dispatch_id AND prev.run_id=tr.id AND prev.task_id=t.task_id
    JOIN orch_dispatches rv ON rv.id=d.retry_of_dispatch_id AND rv.run_id=d.run_id AND rv.task_id=d.task_id
    JOIN orch_coding_budget b ON b.dispatch=t.id AND b.task=t.task_id AND b.tree=? AND b.grant_reason='test_append' AND b.grant_detail=? AND b.failure IS NULL
    WHERE v.workflow=? AND v.session=? AND v.revision=? AND v.stage='review' AND v.charge='recheck' AND v.needs_recheck=1 AND d.retry_of_dispatch_id=b.grant_detail`,
    )
    .get(
      test.taskId,
      test.dispatchId,
      base.tree,
      test.reviewDispatch,
      wf.id,
      session,
      base.commit,
    );
  if (!record) return;
  const granted = record.grant_reason === 'source_repair';
  const saved = store.getMeta<RegressionGrant>(
    'return-observation:' + record.evidence,
  );
  const pin = granted ? saved?.regression : proposedRegression();
  if (
    !pin?.comparison ||
    pin.evidenceId !== record.evidence ||
    (!granted &&
      (record.grant_reason ||
        saved ||
        !record.latest ||
        process.env.HARNESSLESS_TEST_EXTENSION_DISPATCH !== record.dispatch))
  )
    return;
  const review: QualityExecution = JSON.parse(String(record.report_json));
  const issue = review.findings?.find(f => f.id === target.issueId);
  const closed = review.findings?.find(f => f.id === test.issueId);
  const refusal = returnedReviewReason(store, session, wf.id, review);
  const prior = recordedRepair(
    store,
    session,
    wf.id,
    target,
    extension.request.revision,
    extension.scope,
    evidence.id,
  );
  const {row, threadId, scope, frozen, state} = owner(
    store,
    session,
    wf,
    target.code,
  );
  const file = extension.scope.file;
  if (
    !issue ||
    issue.kind !== 'implementation' ||
    issue.verification ||
    issue.owner !== 'core-builder' ||
    issue.criterionId !== target.criterionId ||
    issue.openedBy !== evidence.id ||
    issue.openedRevision !== evidence.revision ||
    !criteria.some(
      c => c.id === issue.criterionId && c.required && c.taskId === target.code,
    ) ||
    review.findings?.length !== 2 ||
    closed?.verification?.evidenceId !== review.id ||
    closed.criterionId !== test.criterionId ||
    !refusal ||
    review.id !== pin.evidenceId ||
    review.dispatchId !== record.dispatch ||
    review.revision !== base.commit ||
    review.tree !== base.tree ||
    review.specDigest !== evidence.specDigest ||
    review.environment !== evidence.environment ||
    review.charge !== 'recheck' ||
    review.decision !== 'REVIEW_REQUIRED' ||
    test.paired.returnId !== evidence.id ||
    test.paired.implementation !== file ||
    threadId !== target.threadId ||
    row.task !== extension.scope.taskId ||
    !scope.includes(file) ||
    prior.cp.commit !== returned.repairs[0]?.commit ||
    prior.cp.fingerprint !== frozen.fingerprint ||
    !hasReturnedRegression(prior.cp, test.file, extension.comparison) ||
    pin.dispatchId !== prior.event.dispatch ||
    pin.file !== file ||
    pin.revision !== base.commit ||
    pin.tree !== base.tree ||
    pin.workflowId !== wf.id ||
    pin.repoId !== wf.repoId ||
    pin.sessionId !== session ||
    pin.retryOf
  )
    return invalid();
  const suite = protectedTestCases(
    store,
    session,
    wf.id,
    downstream,
    test.file,
    base.commit,
    base.tree,
  );
  const attempt = extension.scope.attempt + 1;
  const integrated = head.commit !== base.commit;
  const scopeData: TestExtension = {
    reviewDispatch: review.dispatchId,
    evidenceId: review.id,
    issueId: issue.id,
    criterionId: target.criterionId,
    revision: base.commit,
    tree: base.tree,
    code: target.code,
    threadId,
    taskId: extension.scope.taskId,
    dispatchId: pin.dispatchId,
    file,
    nodeRepairs:
      state.checkpoints.filter(cp => cp.taskId === target.taskId).length -
      Number(integrated),
    paired: {
      ...refusal,
      returnId: evidence.id,
      reviewBase: evidence.revision,
      implementation: file,
      attempt,
      source: {
        testDispatch: String(record.test_dispatch),
        testFile: test.file,
        testTree: base.tree,
        casesDigest: suite.casesDigest,
        passed: suite.passed,
        requestHash: sha256Canonical(pin),
      },
    },
  };
  const proof = saved?.proof;
  const comparison =
    proof && 'suite' in proof
      ? {request: pin, baseline: proof, original: suite}
      : undefined;
  if (granted) {
    const grant = JSON.parse(String(record.grant_detail));
    if (
      !comparison ||
      !matchesObservation(pin, comparison.baseline, pin.tree) ||
      saved?.via !== 'trusted-window' ||
      grant.via !== saved.via ||
      !grant.note?.trim() ||
      grant.note !== saved.note ||
      sha256Canonical(grant.extension) !== sha256Canonical(scopeData)
    )
      return invalid();
  }
  const continuation =
    granted && comparison
      ? sourceContinuation(store, scopeData, comparison)
      : undefined;
  const effective = continuation?.extension ?? scopeData;
  const authorized = continuation ? continuation.granted : granted;
  const before = row.dispatch === effective.dispatchId;
  const active = !before && row.status === 'dispatched';
  if (before) {
    const budget = codingBudget(store.db, effective.taskId);
    const verification = verificationBudget(store.db, review.taskId);
    if (
      !record.latest ||
      integrated ||
      !canObserve(pin) ||
      row.status !== (continuation ? 'failed' : 'completed') ||
      row.task_status !== (continuation ? 'failed' : 'completed') ||
      nodeRepairCount(store, threadId) !== effective.nodeRepairs ||
      budget?.reason !== 'RESOURCE_LIMIT' ||
      budget.remaining.task !== 0 ||
      !budget.remaining.workflow ||
      verification?.latest !== review.dispatchId ||
      verification.reason !== 'RESOURCE_LIMIT' ||
      verification.remaining.workflow < 2 ||
      verificationBudget(store.db, evidence.taskId)?.latest !==
        allowance.systemDispatchId ||
      store.db
        .prepare(
          "SELECT 1 FROM orch_dispatches d JOIN orch_runs r ON r.id=d.run_id WHERE r.session_id=? AND d.status IN ('pending','dispatched')",
        )
        .get(session)
    )
      return;
  } else if (
    !authorized ||
    !comparison ||
    !store.db
      .prepare(
        `SELECT 1 FROM orch_dispatches d JOIN orch_coding_budget b ON b.task=d.task_id AND b.dispatch=d.id
      WHERE d.id=? AND d.retry_of_dispatch_id=? AND d.task_id=? AND d.attempt_number=? AND b.grant_reason=? AND b.grant_detail=?
      AND (d.status='dispatched' OR (d.status='completed' AND b.tree=? AND b.candidate IS NOT NULL AND b.failure IS NULL))`,
      )
      .get(
        row.dispatch!,
        effective.dispatchId,
        effective.taskId,
        effective.paired!.attempt,
        continuation ? 'source_continuation' : 'source_repair',
        review.dispatchId,
        head.tree,
      ) ||
    (integrated
      ? active ||
        head.base !== base.commit ||
        head.taskId !== target.taskId ||
        head.systemRepair?.evidenceId !== review.id ||
        head.systemRepair.issueId !== issue.id ||
        sha256Canonical(head.systemRepair.testExtension ?? null) !==
          sha256Canonical(effective) ||
        !hasReturnedRegression(head, test.file, comparison)
      : !active || !canObserve(pin))
  )
    return;
  const reason =
    refusal.reason +
    '\n' +
    (effective.continuation?.observation ?? pin.observation);
  return {
    scope: effective,
    granted: authorized,
    active,
    integrated,
    review,
    issue: {...issue, summary: reason},
    files: [file, test.file],
    regression: continuation ? undefined : pin,
    repair:
      authorized && !integrated && comparison
        ? {
            threadId,
            taskId: target.taskId,
            code: target.code,
            commit: base.commit,
            tree: base.tree,
            previousCommit: prior.cp.commit,
            stageTaskId: review.taskId,
            evidenceId: review.id,
            issueId: issue.id,
            criterionId: target.criterionId,
            lane: 'business' as const,
            comparison,
            observationRetry: !!continuation,
            browserRegression: suite.command,
            testExtension: effective,
            reason,
          }
        : undefined,
  };
}

export function protectedTestCases(
  store: ForgeStore,
  session: string,
  workflow: string,
  target: ReturnTarget,
  file: string,
  revision: string,
  tree: string,
) {
  const match = boundTaskExecution(store, session, {
    ...target,
    workflowId: workflow,
  });
  const cp = match?.receipt;
  if (
    !cp ||
    match.id !== target.threadId ||
    cp.commitSha !== revision ||
    cp.tree !== tree ||
    cp.taskTest !== 'npx playwright test ' + file
  )
    return invalid();
  const snapshot = store.getMeta<{
    threadId: string;
    command: string;
    cases: {file: string; name: string; status: string}[];
  }>('node-browser:' + cp.executor.workerId + ':' + tree);
  if (
    !snapshot ||
    snapshot.threadId !== match.id ||
    snapshot.command !== cp.taskTest ||
    !Array.isArray(snapshot.cases) ||
    !snapshot.cases.length ||
    snapshot.cases.some(
      c => c.file !== file || c.status !== 'passed' || !c.name,
    ) ||
    !cp.output
      ?.replace(/\r\n/g, '\n')
      .includes(snapshot.command + '\n' + JSON.stringify(snapshot.cases))
  )
    return invalid();
  return {
    command: snapshot.command,
    tree,
    passed: snapshot.cases.length,
    casesDigest: sha256Text(JSON.stringify(snapshot.cases)),
  };
}

// Match a single test-only extension to its source review, never to a later retry.
export function returnedTestExtension(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  returned: ReturnType<typeof candidateReturn>,
  criteria: readonly QualityCriterion[],
  environment: string,
  specDigest: string,
) {
  const allowance = returned?.allowance;
  const base = returned?.repairs.at(-1);
  const head = returned?.followups?.[0] ?? returned?.head;
  const restriction = allowance?.nodes[1]?.restriction;
  const implementation = allowance?.nodes[0]?.restriction;
  if (
    !returned ||
    !allowance ||
    allowance.testGap ||
    !!restriction !== !!implementation ||
    !base ||
    !head ||
    returned.next ||
    specDigest !== returned.evidence.specDigest ||
    environment !== returned.evidence.environment
  )
    return;
  const record = store.db
    .prepare(
      `SELECT v.task, v.dispatch, v.grant_reason, v.grant_detail, a.report_json, d.run_id,
     NOT EXISTS(SELECT 1 FROM orch_dispatches newer WHERE newer.task_id=v.task AND newer.attempt_number>d.attempt_number) latest
     FROM orch_verification_budget v
     JOIN orch_dispatches d ON d.id=v.dispatch AND d.task_id=v.task AND d.status='failed'
     JOIN orch_dispatches old ON old.id=d.retry_of_dispatch_id AND old.run_id=d.run_id AND old.task_id=d.task_id
     JOIN orch_dispatches sys ON sys.id=? AND sys.run_id=d.run_id AND sys.task_id=?
     JOIN orch_quality_attempts a ON a.dispatch_id=d.id AND a.task_id=d.task_id AND a.id=v.evidence
     WHERE ((?=0 AND old.id=?) OR (?=1 AND EXISTS(
       SELECT 1 FROM orch_verification_budget c
       JOIN orch_dispatches p ON p.id=old.retry_of_dispatch_id AND p.task_id=d.task_id AND p.run_id=d.run_id
       JOIN orch_verification_budget b ON b.dispatch=p.id AND b.task=v.task AND b.workflow=v.workflow AND b.session=v.session
       WHERE c.dispatch=old.id AND c.task=v.task AND c.workflow=v.workflow AND c.session=v.session
        AND c.charge='recheck' AND c.grant_reason='review_coverage' AND c.revision=v.revision
        AND json_extract(c.grant_detail,'$.scope.returnId')=?
        AND b.charge='protocol' AND b.grant_reason='review_protocol' AND b.revision=v.revision AND p.retry_of_dispatch_id=?
        AND json_extract(b.grant_detail,'$.scope.returnId')=json_extract(c.grant_detail,'$.scope.returnId'))))
     AND v.session=? AND v.workflow=? AND v.stage='review' AND v.needs_recheck=1
      AND v.revision=? AND v.charge='recheck' AND a.decision='REVIEW_REQUIRED'`,
    )
    .get(
      allowance.systemDispatchId,
      returned.evidence.taskId,
      Number(!!restriction),
      allowance.reviewDispatchId,
      Number(!!restriction),
      returned.evidence.id,
      allowance.reviewDispatchId,
      session,
      wf.id,
      base.commit,
    );
  if (!record) return;
  const granted = record.grant_reason === 'test_append';
  if (
    !granted &&
    (record.grant_reason ||
      !record.latest ||
      process.env.HARNESSLESS_TEST_EXTENSION_DISPATCH !== record.dispatch)
  )
    return;
  const review: QualityExecution = JSON.parse(String(record.report_json));
  const open = review.findings?.filter(f => !f.verification);
  const issue = open?.length === 1 && open[0];
  const criterion =
    issue && criteria.find(c => c.required && c.id === issue.criterionId);
  if (
    !issue ||
    !criterion ||
    !criterion.taskId ||
    issue.kind !== 'verification' ||
    (!restriction &&
      (issue.owner !== 'qa-visual-verifier' ||
        issue.openedBy !== review.id ||
        issue.openedRevision !== base.commit)) ||
    review.taskId !== record.task ||
    review.decision !== 'REVIEW_REQUIRED' ||
    review.charge !== 'recheck' ||
    review.tree !== base.tree ||
    review.revision !== base.commit ||
    review.environment !== environment ||
    review.specDigest !== specDigest ||
    review.dispatchId !== record.dispatch ||
    !returned.targets.every(t =>
      review.findings?.some(
        f =>
          f.id === t.issueId &&
          (f.verification?.evidenceId === review.id ||
            (!!restriction &&
              f === issue &&
              t === returned.targets[1] &&
              f.owner === 'core-builder' &&
              f.openedBy === returned.evidence.id &&
              f.openedRevision === base.base)),
      ),
    )
  )
    return;
  const target = returned.targets.find(t => t.code === criterion.taskId);
  if (!target) return;
  const {row, threadId, frozen, state, scope} = owner(
    store,
    session,
    wf,
    target.code,
  );
  const tests = scope.filter(f => f.startsWith('tests/'));
  const file = tests.length === 1 && tests[0];
  const previous = returned.repairs.find(cp => cp.taskId === target.taskId);
  if (
    !previous ||
    !file ||
    !/^tests\/[\w-]+\.(?:test|spec)\.[cm]?js$/.test(file) ||
    !(restriction
      ? target === returned.targets[1] &&
        file === restriction.file &&
        issue.id === target.issueId &&
        restriction.lane === 'acceptance' &&
        restriction.taskId === row.task &&
        restriction.criterionId === criterion.id &&
        previous === base &&
        base.systemRepair?.testReplay?.test &&
        implementation?.lane === 'business'
      : issue.summary.replace(/^`/, '').startsWith(file) &&
        /^`?\s*[:：—-]/u.test(
          issue.summary.replace(/^`/, '').slice(file.length),
        )) ||
    !frozen.testCases.some(
      s =>
        s.files.includes(file) &&
        Object.hasOwn(s.acceptanceCases, criterion.id),
    ) ||
    !frozen.task.reqIds.includes(criterion.requirementId) ||
    threadId !== target.threadId ||
    target.taskId !== frozen.taskId
  )
    return;
  const replay =
    restriction &&
    returnedTestReplay(
      store,
      session,
      wf.id,
      returned.evidence.id,
      target,
      restriction,
      base.base,
    )?.attestation;
  const refusal =
    restriction && returnedReviewReason(store, session, wf.id, review);
  if (
    restriction &&
    (!refusal ||
      !replay?.test ||
      replay.digest !== base.systemRepair?.testReplay?.digest ||
      replay.tree !== base.tree ||
      replay.test.attempt !== taskLimit + 3 ||
      returned.repairs[0]?.commit !== base.base)
  )
    return;
  const original = store.db
    .prepare(
      `SELECT b.dispatch,d.attempt_number FROM orch_coding_budget b
      JOIN orch_dispatches d ON d.id=b.dispatch AND d.task_id=b.task AND d.status='completed'
      WHERE b.task=? AND b.card=? AND b.tree=? AND b.fingerprint=? AND b.lane='business'
        AND b.candidate IS NOT NULL AND b.failure IS NULL AND d.retry_of_dispatch_id=?
        AND ((? IS NULL AND b.grant_reason IS NULL) OR (b.grant_reason='scoped_return' AND b.grant_detail=? AND d.attempt_number=?))`,
    )
    .get(
      row.task!,
      target.taskId,
      previous.tree,
      frozen.fingerprint,
      replay?.blocked ?? target.dispatchId,
      replay?.blocked ?? null,
      returned.evidence.id,
      replay?.test?.attempt ?? null,
    );
  if (!original) return;
  const integrated = head.commit !== base.commit;
  const before = original.dispatch === row.dispatch;
  const active = !before && row.status === 'dispatched';
  if (
    !before &&
    (!granted ||
      !store.db
        .prepare(
          `SELECT 1 FROM orch_dispatches d JOIN orch_coding_budget b ON b.dispatch=d.id AND b.task=d.task_id
    WHERE d.id=? AND d.retry_of_dispatch_id=? AND d.task_id=? AND b.grant_reason='test_append' AND b.grant_detail=?
       AND (d.status='dispatched' OR (d.status='completed' AND b.tree=? AND b.candidate IS NOT NULL AND b.failure IS NULL))`,
        )
        .get(
          row.dispatch!,
          original.dispatch!,
          row.task!,
          record.dispatch!,
          head.tree,
        ))
  )
    return;
  if (
    integrated
      ? before ||
        active ||
        head.base !== base.commit ||
        head.tree === base.tree ||
        head.taskId !== target.taskId ||
        head.systemRepair?.lane !== 'acceptance' ||
        head.systemRepair.evidenceId !== review.id ||
        head.systemRepair.issueId !== issue.id
      : !record.latest || (!before && !active)
  )
    return;
  const repairs =
    state.checkpoints.filter(c => c.taskId === target.taskId).length -
    1 -
    Number(integrated);
  const paired =
    refusal && implementation && replay?.test
      ? {
          ...refusal,
          returnId: returned.evidence.id,
          reviewBase: returned.evidence.revision,
          implementation: implementation.file,
          attempt: replay.test.attempt + 1,
        }
      : undefined;
  const scopeData: TestExtension = {
    reviewDispatch: review.dispatchId,
    evidenceId: review.id,
    issueId: issue.id,
    criterionId: criterion.id,
    revision: base.commit,
    tree: base.tree,
    code: target.code,
    threadId,
    taskId: String(row.task),
    dispatchId: String(original.dispatch),
    file,
    nodeRepairs: repairs + Number(!!paired),
    ...(paired && {paired}),
  };
  if (granted) {
    const grant = JSON.parse(String(record.grant_detail));
    if (
      grant.via !== 'trusted-window' ||
      sha256Canonical(grant.extension) !== sha256Canonical(scopeData)
    )
      return invalid();
  }
  if (before) {
    const budget = codingBudget(store.db, scopeData.taskId);
    const verification = verificationBudget(store.db, review.taskId);
    if (
      row.status !== 'completed' ||
      row.task_status !== 'completed' ||
      nodeRepairCount(store, threadId) !== scopeData.nodeRepairs ||
      !budget ||
      (paired
        ? budget.reason !== 'RESOURCE_LIMIT' || budget.remaining.task !== 0
        : budget.reason !== 'REVISION_LIMIT' || !budget.remaining.task) ||
      !budget.remaining.workflow ||
      verification?.latest !== review.dispatchId ||
      verification.reason !== 'RESOURCE_LIMIT' ||
      verification.remaining.workflow < 2 ||
      verificationBudget(store.db, returned.evidence.taskId)?.latest !==
        allowance.systemDispatchId ||
      store.db
        .prepare(
          "SELECT 1 FROM orch_dispatches d JOIN orch_runs r ON r.id=d.run_id WHERE r.session_id=? AND d.status IN ('pending','dispatched')",
        )
        .get(session)
    )
      return;
  }
  if (integrated && granted && paired) {
    const source = sourceAfterTest(
      store,
      session,
      wf,
      returned,
      scopeData,
      criteria,
    );
    if (source) return source;
    if (head.commit !== returned.head?.commit) return invalid();
  }
  return {
    regression: undefined,
    scope: scopeData,
    granted,
    active,
    integrated,
    review,
    issue: paired ? {...issue, summary: paired.reason} : issue,
    files: paired ? [paired.implementation, file] : scope,
    repair:
      granted && !integrated
        ? {
            threadId,
            taskId: target.taskId,
            code: target.code,
            commit: base.commit,
            tree: base.tree,
            previousCommit: previous.commit,
            stageTaskId: review.taskId,
            evidenceId: review.id,
            issueId: issue.id,
            criterionId: criterion.id,
            lane: 'acceptance' as const,
            testExtension: scopeData,
            reason: paired?.reason ?? issue.summary.slice(0, 1000),
          }
        : undefined,
  };
}

export function returnFindings(
  report: NonNullable<ReturnType<typeof candidateReturn>>,
): QualityFinding[] {
  if (report.next) return invalid();
  return report.targets.map((target, i) => ({
    id: target.issueId,
    kind:
      report.repairs[i]!.systemRepair?.lane === 'acceptance'
        ? 'verification'
        : 'implementation',
    owner: 'core-builder',
    summary:
      i === 0 && report.extension
        ? target.observation + '\n' + report.extension.request.observation
        : target.observation,
    criterionId: target.criterionId,
    openedBy: report.evidence.id,
    openedRevision:
      i === 0 ? report.evidence.revision : report.repairs[i]!.base,
  }));
}
