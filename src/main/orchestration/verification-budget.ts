import type {DatabaseSync} from 'node:sqlite';
import type {
  QualityTaskBinding,
  QualityExecution,
  VerificationCharge,
  VerificationBudget,
} from '../../shared/quality-acceptance.ts';
import {sha256Canonical} from '../core/canonical-json.ts';

export function installVerificationBudget(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS orch_verification_budget(
  dispatch TEXT PRIMARY KEY REFERENCES orch_dispatches(id) ON DELETE CASCADE,
  task TEXT NOT NULL, session TEXT NOT NULL, workflow TEXT NOT NULL,
  scope TEXT NOT NULL, stage TEXT NOT NULL, formal_limit INTEGER NOT NULL, charge TEXT,
  evidence TEXT,revision TEXT,needs_recheck INTEGER,detail TEXT,grant_reason TEXT,grant_detail TEXT,granted_at TEXT);
  CREATE INDEX IF NOT EXISTS verification_budget_scope ON orch_verification_budget(session,workflow,scope);
  CREATE INDEX IF NOT EXISTS verification_budget_task ON orch_verification_budget(task);`);
}

const key = (binding: QualityTaskBinding) =>
  sha256Canonical([
    binding.stage,
    binding.suite ?? null,
    binding.candidateThreadId ?? null,
  ]);
export function verificationBudget(
  db: DatabaseSync,
  task: string,
): VerificationBudget | undefined {
  const row = db
    .prepare(
      'SELECT * FROM orch_verification_budget WHERE task=? ORDER BY rowid DESC LIMIT 1',
    )
    .get(task);
  if (!row) return;
  return state(
    db,
    String(row.session),
    String(row.workflow),
    String(row.scope),
    Number(row.formal_limit),
  );
}

function state(
  db: DatabaseSync,
  session: string,
  workflow: string,
  scope: string,
  limit: number,
): VerificationBudget {
  const rows = db
    .prepare(
      'SELECT b.*, d.status FROM orch_verification_budget b JOIN orch_dispatches d ON d.id=b.dispatch WHERE b.session=? AND b.workflow=? AND b.scope=? ORDER BY b.rowid',
    )
    .all(session, workflow, scope);
  const total = Number(
    db
      .prepare(
        'SELECT count(*) n FROM orch_verification_budget WHERE session=? AND workflow=?',
      )
      .get(session, workflow)?.n,
  );
  const used = {
    formal: 0,
    recheck: 0,
    context: 0,
    infrastructure: 0,
    protocol: 0,
    diagnosis: 0,
    business: 0,
    acceptance: 0,
  };
  let valid = 0,
    grants = 0;
  const versions = new Set<string>();
  for (const row of rows) {
    if (!row.charge) continue;
    const charge = String(row.charge) as VerificationCharge;
    used[charge]++;
    if (['formal', 'recheck', 'business', 'acceptance'].includes(charge)) {
      valid++;
      if (row.revision) versions.add(String(row.revision));
    }
    if (row.grant_reason) grants++;
  }
  const last = rows.at(-1);
  const recheck =
    last?.stage === 'review' &&
    !![...rows].reverse().find(row => row.needs_recheck !== null)
      ?.needs_recheck;
  const formal =
    Math.max(0, limit - (valid - used.recheck)) +
    Number(last?.grant_reason === 'formal');
  const remainingRecheck =
    Math.max(0, limit - used.recheck) +
    Number(last?.grant_reason === 'recheck');
  const active = rows.some(r =>
    ['pending', 'dispatched'].includes(String(r.status)),
  );
  const cap = limit + 6;
  // The first fault opens a recovery track. At most two failed repairs can follow.
  const reason =
    total >= 80 || rows.length >= cap
      ? 'RESOURCE_LIMIT'
      : active
        ? 'ACTIVE_DISPATCH'
        : last &&
            !last.grant_reason &&
            ['context', 'protocol', 'infrastructure', 'diagnosis'].includes(
              String(last.charge),
            ) &&
            used[String(last.charge) as VerificationCharge] >= 3
          ? 'RECOVERY_LIMIT'
          : (recheck ? !remainingRecheck : !formal)
            ? 'FORMAL_LIMIT'
            : null;
  return {
    reason,
    used,
    valid,
    grants,
    candidates: versions.size,
    dispatches: rows.length,
    lane: recheck ? 'recheck' : 'formal',
    latest: String(last?.dispatch ?? ''),
    remaining: {
      formal,
      recheck: remainingRecheck,
      task: Math.max(0, cap - rows.length),
      workflow: Math.max(0, 80 - total),
    },
  };
}
export function pendingVerificationRetry(
  db: DatabaseSync,
  session: string,
  workflow: string,
) {
  const rows = db
    .prepare(
      `SELECT r.id AS runId, v.task, v.dispatch, v.stage, v.charge, v.evidence, v.revision
       FROM orch_verification_budget v
       JOIN orch_dispatches d ON d.id=v.dispatch AND d.task_id=v.task AND d.status='failed'
       JOIN orch_tasks t ON t.id=v.task AND t.run_id=d.run_id AND t.status IN ('failed','ready')
       JOIN orch_runs r ON r.id=t.run_id AND r.session_id=v.session AND r.status='active'
       JOIN orch_task_quality q ON q.task_id=t.id
       WHERE v.session=? AND v.workflow=? AND v.granted_at IS NOT NULL AND v.grant_reason IS NOT NULL
       AND json_extract(q.binding_json,'$.workflowId')=v.workflow
       AND json_extract(q.binding_json,'$.stage')=v.stage
       AND json_extract(q.binding_json,'$.candidateThreadId') IS NULL
       AND NOT EXISTS (SELECT 1 FROM orch_dispatches newer WHERE newer.task_id=v.task AND newer.attempt_number>d.attempt_number)
       AND NOT EXISTS (SELECT 1 FROM orch_dispatches busy WHERE busy.run_id=r.id AND busy.status IN ('pending','dispatched'))
       LIMIT 2`,
    )
    .all(session, workflow);
  const row = rows[0];
  if (!row || rows.length !== 1) return;
  const budget = verificationBudget(db, String(row.task));
  if (!budget || budget.reason || budget.latest !== row.dispatch) return;
  return {
    tool: 'qa_acceptance_run',
    args: {mode: 'run', workflowId: workflow, retryRunId: String(row.runId)},
    priorFailure: {
      task: row.task,
      dispatch: row.dispatch,
      stage: row.stage,
      charge: row.charge,
      evidence: row.evidence,
      revision: row.revision,
    },
  };
}

// Constructed by the host only after the returned candidate and its repair chain have been verified.
export class ReturnVerification {
  readonly previous: string;
  readonly evidenceId: string;
  constructor(previous: string, evidenceId: string) {
    this.previous = previous;
    this.evidenceId = evidenceId;
  }
}

export function reserveVerification(
  db: DatabaseSync,
  session: string | null | undefined,
  task: string,
  dispatch: string,
  attempt: number,
  binding: QualityTaskBinding,
  limit = 3,
  returned?: ReturnVerification,
) {
  if (binding.stage === 'coding' || !session) return;
  const prior = db
    .prepare('SELECT * FROM orch_verification_budget WHERE task=? LIMIT 1')
    .get(task);
  if (attempt > 1 && !prior) return;
  const scope = key(binding);
  if (
    prior &&
    (prior.workflow !== binding.workflowId ||
      prior.session !== session ||
      prior.scope !== scope ||
      prior.formal_limit !== limit)
  )
    throw Error('Verification scope changed');
  const snapshot = state(db, session, binding.workflowId, scope, limit);
  if (snapshot.reason) {
    const stage = binding.stage;
    // Standalone orchestration stores do not carry the desktop approval ledger.
    const continuation =
      returned &&
      stage === 'review' &&
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta_kv'",
        )
        .get()
        ? db
            .prepare(
              `SELECT m.value_json FROM orch_verification_budget v
          JOIN meta_kv m ON m.key='source-continuation:'||v.evidence
          WHERE v.dispatch=? AND v.session=? AND v.workflow=? AND v.grant_reason='source_repair'`,
            )
            .get(returned.previous, session, binding.workflowId)?.value_json
        : null;
    if (
      !(returned instanceof ReturnVerification) ||
      (stage !== 'review' && stage !== 'system') ||
      binding.candidateThreadId ||
      binding.suite ||
      snapshot.latest !== returned.previous ||
      snapshot.remaining.workflow <= 0 ||
      !['RESOURCE_LIMIT', 'FORMAL_LIMIT'].includes(snapshot.reason) ||
      !db
        .prepare(
          `SELECT 1 FROM orch_quality_decisions h
          JOIN orch_quality_attempts a ON a.id=h.evidence_id AND a.decision='PASS'
          JOIN orch_tasks s ON s.id=a.task_id
          JOIN orch_runs r ON r.id=s.run_id AND r.session_id=? AND r.status='active'
          JOIN orch_dispatches d ON d.run_id=r.id AND d.id=? AND d.task_id=? AND d.retry_of_dispatch_id=?
          JOIN orch_verification_budget v ON v.task=d.task_id AND v.dispatch=d.retry_of_dispatch_id AND v.workflow=? AND v.stage=?
          WHERE h.evidence_id=? AND json_extract(h.decision_json,'$.action')='return'
          AND (json_extract(h.decision_json,?)=v.dispatch OR
           (v.stage='review' AND v.granted_at IS NOT NULL
            AND json_extract(v.grant_detail,'$.via')='trusted-window'
            AND json_extract(v.grant_detail,'$.scope.returnId')=h.evidence_id
            AND json_extract(v.grant_detail,'$.scope.evidenceId')=v.evidence
            AND json_extract(v.grant_detail,'$.scope.revision')=v.revision
            AND EXISTS(SELECT 1 FROM orch_dispatches last JOIN orch_quality_attempts failed ON failed.id=v.evidence
              WHERE last.id=v.dispatch AND last.status='failed' AND last.run_id=r.id AND last.task_id=d.task_id
              AND ((v.grant_reason='review_protocol' AND v.charge='protocol'
                  AND last.retry_of_dispatch_id=json_extract(h.decision_json,'$.allowance.reviewDispatchId'))
                OR (v.grant_reason='review_coverage' AND v.charge='recheck' AND v.needs_recheck=1 AND EXISTS(
                  SELECT 1 FROM orch_dispatches original JOIN orch_verification_budget p ON p.dispatch=original.id
                  WHERE original.id=last.retry_of_dispatch_id AND original.run_id=last.run_id AND p.task=v.task
                    AND original.retry_of_dispatch_id=json_extract(h.decision_json,'$.allowance.reviewDispatchId')
                    AND p.grant_reason='review_protocol' AND p.charge='protocol' AND p.revision=v.revision
                    AND json_extract(p.grant_detail,'$.scope.returnId')=h.evidence_id)))
              AND failed.task_id=last.task_id AND failed.dispatch_id=last.id AND failed.decision='REVIEW_REQUIRED'
              AND json_extract(failed.report_json,'$.tree')=json_extract(v.grant_detail,'$.scope.tree'))) OR
           (v.stage='review' AND v.grant_reason IN ('test_append','source_repair') AND v.needs_recheck=1 AND EXISTS(
             SELECT 1 FROM orch_dispatches last JOIN orch_coding_budget b ON b.grant_detail=last.id AND (b.grant_reason=v.grant_reason OR (v.grant_reason='source_repair' AND b.grant_reason='source_continuation'))
             JOIN orch_dispatches c ON c.id=b.dispatch AND c.status='completed' AND c.task_id=b.task
             WHERE last.id=v.dispatch AND last.status='failed' AND last.run_id=r.id
               AND ((v.grant_reason='test_append' AND last.retry_of_dispatch_id=json_extract(h.decision_json,'$.allowance.reviewDispatchId'))
                 OR (json_extract(v.grant_detail,'$.extension.paired.returnId')=h.evidence_id
                   AND json_extract(v.grant_detail,'$.extension.paired.attempt')+(b.grant_reason='source_continuation')=c.attempt_number
                   AND json_extract(v.grant_detail,'$.extension.evidenceId')=v.evidence
                   AND json_extract(v.grant_detail,'$.extension.revision')=v.revision
                   AND json_extract(v.grant_detail,'$.via')='trusted-window'
                   AND EXISTS (SELECT 1 FROM orch_verification_budget prior WHERE prior.dispatch=last.retry_of_dispatch_id
                     AND prior.task=v.task AND prior.session=v.session AND prior.workflow=v.workflow
                     AND ((v.grant_reason='test_append' AND prior.grant_reason='review_coverage' AND prior.revision=v.revision
                     AND json_extract(prior.grant_detail,'$.scope.returnId')=h.evidence_id)
                     OR (v.grant_reason='source_repair' AND prior.grant_reason='test_append'
                     AND json_extract(prior.grant_detail,'$.extension.paired.returnId')=h.evidence_id
                     AND EXISTS(SELECT 1 FROM orch_coding_budget tc WHERE tc.grant_detail=prior.dispatch
                      AND tc.grant_reason='test_append' AND tc.dispatch=json_extract(v.grant_detail,'$.extension.paired.source.testDispatch')
                      AND tc.tree=json_extract(v.grant_detail,'$.extension.tree') AND tc.failure IS NULL))))))
               AND ((b.grant_reason=v.grant_reason AND c.retry_of_dispatch_id=json_extract(v.grant_detail,'$.extension.dispatchId'))
                 OR (b.grant_reason='source_continuation' AND EXISTS(
                 SELECT 1 FROM orch_dispatches f JOIN orch_coding_budget paid ON paid.dispatch=f.id AND paid.task=f.task_id
                 JOIN (SELECT ? AS value_json) g ON json_extract(g.value_json,'$.extension.evidenceId')=v.evidence
                 WHERE f.id=c.retry_of_dispatch_id AND f.status='failed' AND f.run_id=c.run_id AND f.task_id=c.task_id
                 AND paid.grant_reason='source_repair' AND paid.grant_detail=v.dispatch AND paid.failure='verification'
                 AND f.retry_of_dispatch_id=json_extract(v.grant_detail,'$.extension.dispatchId')
                 AND json_extract(g.value_json,'$.via')='trusted-window' AND json_extract(g.value_json,'$.extension.dispatchId')=f.id
                 AND json_extract(g.value_json,'$.extension.paired.attempt')=c.attempt_number
                 AND json_extract(g.value_json,'$.extension.continuation.tree')=paid.tree)))
               AND b.workflow=v.workflow AND b.task=json_extract(v.grant_detail,'$.extension.taskId')
               AND b.tree IS NOT NULL AND b.failure IS NULL)))`,
        )
        .get(
          session,
          dispatch,
          task,
          returned.previous,
          binding.workflowId,
          stage,
          returned.evidenceId,
          '$.allowance.' + stage + 'DispatchId',
          continuation ?? null,
        )
    )
      throw Error(JSON.stringify(snapshot));
  }
  if (snapshot.latest && !prior)
    throw Error('Resume the original verification task for this workflow');
  db.prepare(
    'INSERT INTO orch_verification_budget(dispatch,task,session,workflow,scope,stage,formal_limit) VALUES(?,?,?,?,?,?,?)',
  ).run(
    dispatch,
    task,
    session,
    binding.workflowId,
    scope,
    binding.stage,
    limit,
  );
}
export function classifyVerification(
  report: Pick<
    QualityExecution,
    'reports' | 'decision' | 'reason' | 'findings' | 'measurements'
  >,
): VerificationCharge {
  if (report.decision === 'PASS') return 'formal';
  if (report.measurements?.some(m => m.decision === 'FAIL')) return 'business';
  const failed = report.reports
    .filter(r => !r.report.passed)
    .map(r => r.report);
  const actual = failed.filter(r => r.cases.some(c => c.status === 'failed'));
  if (actual.some(r => r.defect?.category === 'SOURCE_BUG')) return 'business';
  if (actual.some(r => r.defect?.category === 'TEST_BUG')) return 'acceptance';
  if (
    failed.some(r => r.timedOut || r.browserDiagnostics?.networkErrors.length)
  )
    return 'diagnosis';
  if (
    failed.length &&
    failed.every(
      r =>
        r.defect?.category === 'ENVIRONMENT_ERROR' &&
        !r.cases.some(c => c.status === 'failed'),
    )
  )
    return 'infrastructure';
  if (actual.length) {
    const diagnosed = report.findings?.find(
      f => f.diagnosisId && !f.verification,
    );
    if (diagnosed?.kind === 'implementation') return 'business';
    if (diagnosed?.kind === 'verification') return 'acceptance';
    return 'formal';
  }
  if (
    failed.some(
      r =>
        r.defect?.category === 'TEST_BUG' ||
        r.defect?.category === 'COVERAGE_GAP',
    )
  )
    return 'acceptance';
  if (report.findings?.some(f => !f.verification && f.kind === 'verification'))
    return 'acceptance';
  return verificationFailure(report.reason);
}
export function verificationFailure(
  reason: string,
): 'context' | 'infrastructure' | 'diagnosis' {
  if (
    /MISSING_CONTEXT|PNG_CONTEXT|SOURCE_LIMIT|128,000|oversized file diff|batch budget|evidence (?:file|format)|screenshot (?:read|format)/i.test(
      reason,
    )
  )
    return 'context';
  if (
    /spawn .*ENOENT|browserType.launch:|Failed to launch browser|EADDRINUSE|local test server failed to start|ECONNREFUSED (?:127\.0\.0\.1|::1)[: ]/i.test(
      reason,
    )
  )
    return 'infrastructure';
  return 'diagnosis';
}
export function settleVerification(
  db: DatabaseSync,
  task: string,
  dispatch: string,
  charge: VerificationCharge,
  evidence?: Pick<QualityExecution, 'revision' | 'id' | 'findings'>,
  detail?: string,
) {
  const changed = db
    .prepare(
      'UPDATE orch_verification_budget SET charge=?,evidence=?,revision=?,needs_recheck=?,detail=? WHERE task=? AND dispatch=? AND charge IS NULL',
    )
    .run(
      charge,
      evidence?.id ?? null,
      evidence?.revision ?? null,
      evidence && (charge === 'formal' || charge === 'recheck')
        ? Number(evidence.findings?.some(f => !f.verification) ?? false)
        : null,
      detail?.slice(0, 600) ?? null,
      task,
      dispatch,
    );
  if (
    evidence &&
    !changed.changes &&
    db
      .prepare(
        'SELECT 1 FROM orch_verification_budget WHERE dispatch=? OR task=?',
      )
      .get(dispatch, task)
  )
    throw Error('Duplicate or stale verification evidence');
}

export function authorizeVerificationRetry(
  db: DatabaseSync,
  session: string,
  task: string,
  expected: string,
  note: string,
) {
  const budget = verificationBudget(db, task);
  if (
    !note.trim() ||
    !budget ||
    budget.latest !== expected ||
    !['RECOVERY_LIMIT', 'FORMAL_LIMIT'].includes(budget.reason ?? '')
  )
    return false;
  return (
    db
      .prepare(
        `UPDATE orch_verification_budget SET grant_reason=?,grant_detail=?,granted_at=? WHERE task=? AND session=? AND dispatch=? AND grant_reason IS NULL AND charge IS NOT NULL AND EXISTS(
 SELECT 1 FROM orch_dispatches d JOIN orch_runs r ON d.run_id=r.id JOIN orch_tasks t ON t.id=d.task_id WHERE d.id=? AND d.task_id=? AND r.session_id=? AND r.status='active' AND d.status='failed' AND t.status IN('failed','ready')
 AND NOT EXISTS(SELECT 1 FROM orch_dispatches later WHERE later.task_id=t.id AND later.attempt_number>d.attempt_number))`,
      )
      .run(
        budget.reason === 'FORMAL_LIMIT' ? budget.lane : 'recovery',
        note.slice(0, 512),
        new Date().toISOString(),
        task,
        session,
        expected,
        expected,
        task,
        session,
      ).changes === 1
  );
}
