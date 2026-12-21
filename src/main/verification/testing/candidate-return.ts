import {ForgeError} from '../../../shared/errors.ts';
import type {
  QualityCriterion,
  QualityExecution,
  QualityFinding,
  QualityHumanDecision,
  ReturnTarget,
  ReturnAllowance,
  TestExtension,
} from '../../../shared/quality-acceptance.ts';
import type {RequirementSpecWorkflow} from '../../../shared/spec-workflow.ts';
import type {ForgeStore} from '../../persistence/database.ts';
import {verificationBudget} from '../../orchestration/verification-budget.ts';
import {dependencySource} from '../../bots/frozen-recovery.ts';
import {sha256Canonical, sha256Text} from '../../core/canonical-json.ts';
import {scopesOverlap} from '../../core/glob-scope.ts';
import {
  codingBudget,
  frozenDispatch,
  taskLimit,
} from '../../orchestration/coding-budget.ts';
import {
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

function owner(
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
    !frozen.task.scope?.some(dependencySource)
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
  const prior = state.checkpoints.findLast(cp => cp.taskId === binding.taskId);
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
    const {row, frozen, state, prior, threadId, scope} = owner(
      store,
      session,
      wf,
      criterion.taskId,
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

function nodeRepairCount(store: ForgeStore, thread: string) {
  return Number(
    store.db
      .prepare(
        "SELECT count(*) n FROM chief_thread_events WHERE thread_id=? AND kind='node-repair'",
      )
      .get(thread)?.n,
  );
}

export function returnOptions(
  store: ForgeStore,
  session: string,
  wf: RequirementSpecWorkflow,
  evidence: QualityExecution,
  criteria: readonly QualityCriterion[],
  review: QualityExecution | undefined,
) {
  const eligible = new Map<string, readonly string[]>();
  const nodes: ReturnAllowance['nodes'][number][] = [];
  const returnableCriteria = criteria.flatMap(c => {
    if (!c.required || !c.taskId) return [];
    if (!eligible.has(c.taskId)) {
      eligible.set(c.taskId, []);
      try {
        const {row, state, frozen, threadId} = owner(
          store,
          session,
          wf,
          c.taskId,
        );
        if (
          row.task_status !== 'completed' ||
          row.status !== 'completed' ||
          state.latest?.commit !== evidence.revision ||
          state.latest.tree !== evidence.tree
        )
          return [];
        eligible.set(c.taskId, frozen.task.reqIds);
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
            code: c.taskId,
            dispatchId: String(row.dispatch),
            extraNodeRepair: used === 2,
          });
      } catch {
        return [];
      }
    }
    return eligible.get(c.taskId)?.includes(c.requirementId) ? [c.id] : [];
  });
  const reviewBudget = review && verificationBudget(store.db, review.taskId);
  const systemBudget = verificationBudget(store.db, evidence.taskId);
  const limited = (budget: typeof reviewBudget) =>
    budget &&
    budget.remaining.workflow >= 2 &&
    (budget.reason === 'RESOURCE_LIMIT' || budget.reason === 'FORMAL_LIMIT');
  if (
    !nodes.length ||
    !review ||
    review.decision !== 'PASS' ||
    review.revision !== evidence.revision ||
    review.tree !== evidence.tree ||
    review.specDigest !== evidence.specDigest ||
    review.environment !== evidence.environment ||
    reviewBudget?.latest !== review.dispatchId ||
    systemBudget?.latest !== evidence.dispatchId ||
    !limited(reviewBudget) ||
    !limited(systemBudget) ||
    store.db
      .prepare(
        `SELECT 1 FROM orch_quality_decisions d JOIN orch_quality_attempts a ON a.id=d.evidence_id
          JOIN orch_verification_budget v ON v.dispatch=a.dispatch_id WHERE v.session=? AND v.workflow=?
          AND json_type(d.decision_json,'$.allowance')='object'`,
      )
      .get(session, wf.id)
  )
    return {returnableCriteria};
  return {
    returnableCriteria,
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
  if (
    !row ||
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
    saved.previousThreadId ||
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
        dependencySource(e.path) &&
        e.sha256 === sha256Text(e.content),
    )
  )
    return;
  const digest = sha256Canonical([
    target,
    evidence.id,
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
    dispatchId: String(row.source),
    workerId,
    tree: row.tree,
    digest,
    files: saved.edits.map(e => e.path),
  };
  const blocked = String(row.blocked);
  if (
    row.grant_reason === null &&
    !active &&
    process.env.HARNESSLESS_TASK_LIMIT_DISPATCH === blocked
  )
    return {blocked, proposal};
  if (row.grant_reason !== 'replay') return;
  const grant = JSON.parse(String(row.grant_detail));
  if (
    grant.digest !== digest ||
    grant.source !== row.source ||
    grant.tree !== row.tree
  )
    return invalid();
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
  // Only earlier, disjoint repairs on this return can advance the shared baseline.
  const repairs = checkpoints.slice(start + 1, start + 1 + targets.length);
  for (const [i, cp] of repairs.entries()) {
    const target = targets[i]!;
    if (
      cp.taskId !== target.taskId ||
      cp.code !== target.code ||
      cp.systemRepair?.evidenceId !== evidence.id ||
      cp.systemRepair.issueId !== target.issueId ||
      cp.systemRepair.lane !== 'business' ||
      cp.commit === cp.base ||
      cp.tree === checkpoints[start + i]!.tree
    )
      return invalid();
  }
  const next = targets[repairs.length];
  if (!next)
    return {
      evidence,
      targets,
      repairs,
      allowance: decision.allowance,
      head: first.state.latest,
    };
  const {state, prior, row, threadId} =
    next === targets[0] ? first : owner(store, session, wf, next.code);
  if (
    !state.latest ||
    prior.taskId !== next.taskId ||
    prior.commit !== next.previousCommit ||
    next.threadId !== threadId
  )
    return invalid();
  const replay =
    decision.allowance &&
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
      : undefined;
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
  const extraNodeRepair =
    decision.allowance?.nodes.some(
      n =>
        n.extraNodeRepair &&
        n.code === next.code &&
        n.dispatchId === next.dispatchId,
    ) === true;
  const eligible =
    active ||
    (replay?.attestation &&
      row.status === 'failed' &&
      (row.task_status === 'failed' || row.task_status === 'ready') &&
      codingBudget(store.db, String(row.task))?.reason === null) ||
    (row.dispatch === next.dispatchId &&
      row.task_status === 'completed' &&
      row.status === 'completed' &&
      codingBudget(store.db, String(row.task))?.reason === null &&
      nodeRepairCount(store, threadId) < 2 + Number(extraNodeRepair));
  const repair =
    eligible &&
    state.checkpoints.filter(cp => cp.taskId === next.taskId).length <
      3 + Number(extraNodeRepair)
      ? {
          threadId,
          ...(replay?.attestation && {replay: replay.attestation}),
          extraNodeRepair,
          taskId: next.taskId,
          code: next.code,
          commit: state.latest.commit,
          tree: state.latest.tree,
          previousCommit: prior.commit,
          stageTaskId: evidence.taskId,
          evidenceId: evidence.id,
          issueId: next.issueId,
          criterionId: next.criterionId,
          lane: 'business' as const,
          reason: next.observation,
        }
      : undefined;
  return {
    evidence,
    targets,
    next,
    replay,
    active: !!active,
    repair,
    repairs,
    allowance: decision.allowance,
    head: state.latest,
  };
}

// Only the first independent review after a bounded return can request this extension.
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
  const head = returned?.head;
  if (
    !returned ||
    !allowance ||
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
     WHERE old.id=? AND v.session=? AND v.workflow=? AND v.stage='review' AND v.needs_recheck=1
      AND v.revision=? AND v.charge='recheck' AND a.decision='REVIEW_REQUIRED'`,
    )
    .get(
      allowance.systemDispatchId,
      returned.evidence.taskId,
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
    issue.owner !== 'qa-visual-verifier' ||
    issue.openedBy !== review.id ||
    issue.openedRevision !== base.commit ||
    review.tree !== base.tree ||
    review.revision !== base.commit ||
    review.environment !== environment ||
    review.specDigest !== specDigest ||
    review.dispatchId !== record.dispatch ||
    !returned.targets.every(t =>
      review.findings?.some(
        f => f.id === t.issueId && f.verification?.evidenceId === review.id,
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
    !(
      issue.summary.replace(/^`/, '').startsWith(file) &&
      /^`?\s*[:：—-]/u.test(issue.summary.replace(/^`/, '').slice(file.length))
    ) ||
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
  const original = store.db
    .prepare(
      `SELECT b.dispatch,d.attempt_number FROM orch_coding_budget b
      JOIN orch_dispatches d ON d.id=b.dispatch AND d.task_id=b.task AND d.status='completed'
      WHERE b.task=? AND b.card=? AND b.tree=? AND b.fingerprint=? AND b.lane='business'
        AND b.candidate IS NOT NULL AND b.failure IS NULL AND b.grant_reason IS NULL AND d.retry_of_dispatch_id=?`,
    )
    .get(
      row.task!,
      target.taskId,
      previous.tree,
      frozen.fingerprint,
      target.dispatchId,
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
    nodeRepairs: repairs,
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
      nodeRepairCount(store, threadId) !== repairs ||
      budget?.reason !== 'REVISION_LIMIT' ||
      !budget.remaining.task ||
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
  return {
    scope: scopeData,
    granted,
    active,
    integrated,
    review,
    issue,
    files: scope,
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
            reason: issue.summary.slice(0, 1000),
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
    kind: 'implementation',
    owner: 'core-builder',
    summary: target.observation,
    criterionId: target.criterionId,
    openedBy: report.evidence.id,
    openedRevision: report.repairs[i]!.base,
  }));
}
