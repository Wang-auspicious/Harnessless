import {
  browserLock,
  missingBrowserLock,
} from '../verification/sandbox/browser-lock.ts';
import type {
  TestExtension,
  QualityHumanDecision,
  ReturnFile,
} from '../../shared/quality-acceptance.ts';
import type {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {sha256Canonical} from '../core/canonical-json.ts';
import {mentionsFile} from '../spec-workflow/local-task-files.ts';
import {isHardCeilingFailure} from '../../shared/turn-notice-classifier.ts';

export type FrozenCard = {
  repo: string;
  workflow: string;
  card: string;
  fingerprint: string;
  owner: string;
  lane: 'business' | 'acceptance';
};
export type FailureClass =
  | 'context'
  | 'protocol'
  | 'edit'
  | 'infrastructure'
  | 'verification'
  | 'blocked'
  | 'interrupted'
  | 'diagnosis';
export function classifyFailure(
  error: string,
  verified: boolean,
): FailureClass {
  if (!verified && isHardCeilingFailure(undefined, error)) return 'blocked';
  if (/NO_PROGRESS|ANCHOR_MISMATCH/.test(error) && !verified) return 'edit';
  if (verified) return 'verification';
  if (error.startsWith('TEST_QUALITY: ')) return 'protocol';
  if (/NO_CHANGE_NEEDED/.test(error)) return 'edit';
  if (
    /MISSING_CONTEXT|MISSING_SOURCE_FILE|SOURCE_LIMIT|128,000|超过体积限制|PNG_CONTEXT/.test(
      error,
    )
  )
    return 'context';
  if (/原仓库基线相同|提案没有修改/.test(error)) return 'edit';
  if (
    /EMPTY_PROPOSAL|INVALID_EDIT_FORMAT|OUTPUT_TRUNCATED|INVALID_JSON/.test(
      error,
    )
  )
    return 'protocol';
  if (
    /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|connection error|fetch failed|network error|spawn .*ENOENT|PROVIDER_FAILURE:|workspace routing discovery failed|socket hang up|\b(?:429|502|503|504)\b|rate limit|overloaded/i.test(
      error,
    )
  )
    return 'infrastructure';
  return 'blocked';
}

export function installCodingBudget(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS orch_coding_budget (
 dispatch TEXT PRIMARY KEY REFERENCES orch_dispatches(id) ON DELETE CASCADE,
 task TEXT NOT NULL, project TEXT NOT NULL, workflow TEXT NOT NULL, card TEXT NOT NULL,
 fingerprint TEXT NOT NULL,owner TEXT NOT NULL,lane TEXT NOT NULL,
 candidate TEXT, tree TEXT, failure TEXT, grant_reason TEXT, grant_detail TEXT,
 UNIQUE(project,workflow,card,candidate));
 CREATE INDEX IF NOT EXISTS coding_budget_task ON orch_coding_budget(task);`);
}

type Attempt = {
  dispatch: string;
  task: string;
  lane: FrozenCard['lane'];
  candidate: string | null;
  failure: FailureClass | null;
  grant_reason: string | null;
  status: string;
};
function workflowDispatchLimit(db: DatabaseSync, workflow: string) {
  try {
    const row = db
      .prepare(
        "SELECT json_array_length(json_extract(record_json,'$.taskBindings')) AS n FROM req_spec_workflows WHERE id=?",
      )
      .get(workflow);
    const cards = Number(row?.n ?? 0);
    return Math.max(80, cards * 3);
  } catch {
    return 80;
  }
}

function operatorReopenCount(db: DatabaseSync, task: string) {
  try {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n
         FROM chief_thread_events e
         JOIN chief_threads t ON t.id = e.thread_id
         WHERE t.orca_task_id = ? AND t.bot_id = 'core-builder' AND e.kind = 'operator-reopen'`,
      )
      .get(task);
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

function workflowOperatorReopenCount(
  db: DatabaseSync,
  project: string,
  workflow: string,
) {
  try {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n
         FROM chief_thread_events e
         JOIN chief_threads t ON t.id = e.thread_id
         WHERE t.repo_id = ? AND t.bot_id = 'core-builder' AND e.kind = 'operator-reopen'
           AND EXISTS (
             SELECT 1 FROM orch_coding_budget b
             WHERE b.task = t.orca_task_id AND b.project = ? AND b.workflow = ?
           )`,
      )
      .get(project, project, workflow);
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

export const taskLimit = 10;
export function budgetState(
  rows: Attempt[],
  total: number,
  workflowLimit = 80,
  operatorReopens = 0,
) {
  const last = rows.at(-1);
  const revisions = rows.filter(
    (r, i) =>
      r.candidate &&
      // A byte-identical verification replay is a dispatch, not another business revision.
      rows[i - 1]?.grant_reason !== 'replay' &&
      r.failure !== 'infrastructure' &&
      r.failure !== 'diagnosis' &&
      r.failure !== 'context' &&
      r.failure !== 'interrupted',
  );
  const candidates = revisions.length;
  const lane = last?.lane ?? 'business';
  const failures = (kind: FailureClass) =>
    rows.filter(r => r.failure === kind).length;
  const extra =
    rows.filter(r => r.grant_reason === 'revision').length + operatorReopens;
  const effectiveTaskLimit = taskLimit + operatorReopens * 2;
  const remaining = {
    initial: Number(!candidates),
    business: 3,
    acceptance: 2,
    context: Math.max(0, 2 - failures('context')),
    infrastructure: Math.max(0, 2 - failures('infrastructure')),
    task: Math.max(0, effectiveTaskLimit - rows.length),
    workflow: Math.max(0, workflowLimit - total),
  };
  const additions = revisions.filter(
    r => r.grant_reason === 'test_append',
  ).length;
  remaining[lane] = Math.max(
    0,
    remaining[lane] + extra - Math.max(0, candidates - additions - 1),
  );
  if (
    rows.length === effectiveTaskLimit &&
    last?.status === 'failed' &&
    ((last.grant_reason === 'task_limit' &&
      ((last.failure === 'verification' && last.candidate) ||
        (last.failure === 'context' &&
          !last.candidate &&
          rows.some(r => r.status === 'completed' && r.candidate)))) ||
      (last.grant_reason === 'replay' &&
        last.failure === 'blocked' &&
        !last.candidate)) &&
    remaining[lane] > 0
  )
    remaining.task = 1;
  const repeated =
    last?.failure &&
    ['protocol', 'edit', 'context', 'diagnosis'].includes(last.failure) &&
    rows.at(-2)?.failure === last.failure &&
    !rows.at(-2)?.grant_reason;
  const stalled =
    rows.length >= 3 &&
    rows
      .slice(-3)
      .every(
        r =>
          r.status === 'failed' &&
          !r.candidate &&
          !r.grant_reason &&
          (r.failure === 'context' ||
            r.failure === 'protocol' ||
            r.failure === 'edit'),
      );
  const reason =
    !remaining.workflow || !remaining.task
      ? 'RESOURCE_LIMIT'
      : last && ['pending', 'dispatched'].includes(last.status)
        ? 'ACTIVE_DISPATCH'
        : (last?.failure === 'blocked' ||
              (last?.failure === 'infrastructure' &&
                failures('infrastructure') >= 3)) &&
            !last?.grant_reason &&
            last?.status !== 'circuit_broken'
          ? 'MANUAL_DIAGNOSIS'
          : (repeated || stalled) && !last?.grant_reason
            ? 'NO_PROGRESS'
            : candidates && !remaining[lane]
              ? 'REVISION_LIMIT'
              : null;
  return {lane, remaining, candidates, reason};
}

function attempts(db: DatabaseSync, task: string) {
  return db
    .prepare(
      'SELECT b.*,d.status FROM orch_coding_budget b JOIN orch_dispatches d ON d.id=b.dispatch WHERE b.task=? ORDER BY d.attempt_number',
    )
    .all(task) as unknown as Attempt[];
}
function integratedDependency(db: DatabaseSync, last: Attempt) {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_thread_events'",
      )
      .get()
  )
    return;
  // Frozen cards can have separate orchestration runs within the same project session.
  const changes = db
    .prepare(
      `SELECT u.id,changed.value file,json_extract(d.last_failure,'$.reason') reason
    FROM orch_dispatches d
    JOIN orch_coding_budget b ON b.dispatch=d.id AND b.task=d.task_id
    JOIN v4_visible_chief_threads t ON t.dispatch_id=d.id AND t.orca_task_id=b.task AND t.repo_id=b.project AND t.bot_id=b.owner
    JOIN orch_runs r ON r.id=d.run_id AND r.session_id=t.session_id
    JOIN chief_thread_events f ON f.thread_id=t.id AND f.kind='worker-failed' AND json_extract(f.data_json,'$.dispatchId')=d.id
    JOIN v4_visible_chief_threads u ON u.session_id=t.session_id AND u.repo_id=t.repo_id AND u.id<>t.id
    JOIN orch_coding_budget p ON p.dispatch=u.dispatch_id AND p.task=u.orca_task_id AND p.owner=u.bot_id
      AND (p.workflow,p.fingerprint,p.project)=(b.workflow,b.fingerprint,b.project) AND p.card<>b.card
    JOIN orch_dispatches done ON done.id=p.dispatch AND done.task_id=p.task AND done.status='completed'
      AND done.capability_revoked_at IS NOT NULL AND done.completed_at>d.completed_at
    JOIN orch_runs producer ON producer.id=done.run_id AND producer.session_id=t.session_id
    JOIN orch_tasks a ON a.id=p.task AND a.run_id=done.run_id AND a.status='completed'
    JOIN chief_thread_events e ON e.id=(SELECT max(id) FROM chief_thread_events WHERE thread_id=u.id AND kind='frozen-integration')
      AND e.id>f.id AND e.created_at>d.completed_at AND e.created_at BETWEEN done.created_at AND done.completed_at
    JOIN json_each(e.data_json,'$.changedFiles') changed
    WHERE d.id=? AND d.status='failed' AND d.capability_revoked_at IS NOT NULL
      AND json_valid(d.last_failure) AND json_extract(d.last_failure,'$.threadId')=t.id
      AND json_extract(e.data_json,'$.workflowId')=p.workflow AND json_extract(e.data_json,'$.taskId')=p.card
      AND json_extract(e.data_json,'$.fingerprint')=p.fingerprint AND json_extract(e.data_json,'$.verification.exitCode')=0
      AND json_extract(e.data_json,'$.candidateTree')=p.tree AND p.candidate IS NOT NULL AND p.failure IS NULL
      AND json_extract(e.data_json,'$.code') IN (SELECT value FROM json_each(f.data_json,'$.dependencies'))
      AND changed.value IN (SELECT value FROM json_each(u.scope_json))
      AND changed.value NOT IN (SELECT value FROM json_each(t.scope_json))
      AND (b.failure='context' OR json_extract(e.data_json,'$.systemRepair.issueId') GLOB 'qa-*')`,
    )
    .all(last.dispatch);
  return changes.find(row => {
    const issue = String(row.reason)
      .split(/\r?\n/, 1)[0]!
      .replace(/[\\/]+/g, '/');
    return (
      /^(?:未能应用本次修改：|Could not apply the scoped edit: )(?:SCOPE_CONFLICT|MISSING_CONTEXT|MISSING_SOURCE_FILE):/.test(
        issue,
      ) &&
      typeof row.file === 'string' &&
      mentionsFile(issue, row.file)
    );
  });
}

export function codingBudget(db: DatabaseSync, task: string) {
  const rows = attempts(db, task);
  if (!rows.length) return;
  const meta = db
    .prepare(
      'SELECT project, workflow FROM orch_coding_budget WHERE task=? LIMIT 1',
    )
    .get(task);
  const workflow = typeof meta?.workflow === 'string' ? meta.workflow : '';
  const total = Number(
    db
      .prepare(
        'SELECT count(*) n FROM orch_coding_budget WHERE project=? AND workflow=?',
      )
      .get(meta?.project ?? '', workflow)?.n,
  );
  const project = typeof meta?.project === 'string' ? meta.project : '';
  const reopens = operatorReopenCount(db, task);
  const wfReopens = workflowOperatorReopenCount(db, project, workflow);
  const state = budgetState(
    rows,
    total,
    workflowDispatchLimit(db, workflow) + wfReopens * 2,
    reopens,
  );
  const last = rows.at(-1)!;
  if (
    state.reason === 'NO_PROGRESS' &&
    state.remaining[state.lane] &&
    last.failure === 'protocol' &&
    rows.at(-2)?.failure === 'protocol' &&
    rows.filter(r => r.failure === 'protocol').length === 2
  ) {
    const progress = db
      .prepare(
        `SELECT json_extract(first.last_failure,'$.reason') previous,json_extract(second.last_failure,'$.reason') current
      FROM orch_dispatches first
      JOIN orch_dispatches second ON first.task_id=second.task_id
        AND first.run_id=second.run_id
        AND first.attempt_number+1=second.attempt_number
      JOIN orch_coding_budget a ON a.dispatch=first.id
      JOIN orch_coding_budget b ON b.dispatch=second.id
        AND (a.project,a.workflow,a.card,a.fingerprint,a.owner,a.lane)=(b.project,b.workflow,b.card,b.fingerprint,b.owner,b.lane)
      WHERE first.id=?
        AND second.id=?
        AND first.status='failed'
        AND second.status='failed'
        AND first.capability_revoked_at IS NOT NULL
        AND second.capability_revoked_at IS NOT NULL
        AND a.candidate IS NULL
        AND b.candidate IS NULL
        AND a.grant_reason IS NULL
        AND b.grant_reason IS NULL
        AND json_valid(first.last_failure)
        AND json_valid(second.last_failure)`,
      )
      .get(rows.at(-2)!.dispatch, last.dispatch);
    if (
      typeof progress?.previous === 'string' &&
      /^(?:未能应用本次修改：|Could not apply the scoped edit: )?INVALID_EDIT_FORMAT: invalid JSON。?$/.test(
        progress.previous,
      ) &&
      typeof progress.current === 'string' &&
      /^(?:未能应用本次修改：|Could not apply the scoped edit: )?INVALID_EDIT_FORMAT: Missing required CREATE entry for [\w./-]+\. Supply complete content\. The file is intentionally absent\.。?$/.test(
        progress.current,
      )
    )
      return {
        ...state,
        reason: null,
        protocolProgress: 'missing_create' as const,
      };
  }
  if (
    state.reason === 'MANUAL_DIAGNOSIS' &&
    last.failure === 'blocked' &&
    !last.candidate &&
    last.status === 'failed' &&
    state.remaining[state.lane] &&
    rows.filter(r => r.failure === 'blocked').length === 1 &&
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_threads'",
      )
      .get() &&
    db
      .prepare(
        `SELECT 1 FROM orch_dispatches d JOIN chief_threads t ON t.dispatch_id=d.id AND t.orca_task_id=d.task_id
      JOIN orch_coding_budget b ON b.dispatch=d.id AND b.task=t.orca_task_id AND b.project=t.repo_id AND b.owner=t.bot_id
      WHERE d.id=? AND d.capability_revoked_at IS NOT NULL AND b.tree IS NULL
      AND json_valid(d.last_failure) AND json_extract(d.last_failure,'$.threadId')=t.id
      AND json_extract(d.last_failure,'$.reason')=?
      AND EXISTS (SELECT 1 FROM json_each(t.scope_json) WHERE value LIKE 'tests/%.spec.%js')`,
      )
      .get(
        last.dispatch,
        '未能应用本次修改：修改超出授权文件范围：test-results/.last-run.json。',
      )
  )
    return {...state, reason: null};

  if (
    ((state.reason === 'MANUAL_DIAGNOSIS' &&
      last.failure === 'blocked' &&
      rows.some(r => r.failure === 'verification' && r.candidate)) ||
      (state.reason === 'NO_PROGRESS' && last.failure === 'context')) &&
    last.status === 'failed' &&
    !last.candidate &&
    state.remaining[state.lane]
  ) {
    const upstream = integratedDependency(db, last);
    if (upstream)
      return {...state, reason: null, completedDependency: String(upstream.id)};
  }
  if (
    state.reason === 'NO_PROGRESS' &&
    last.failure === 'diagnosis' &&
    last.candidate &&
    state.remaining[state.lane] &&
    process.env.HARNESSLESS_TESTPILOT_NPM_PIN
  ) {
    const failure = db
      .prepare(
        `SELECT d.worktree_path, json_extract(d.last_failure,'$.reason') fault FROM orch_dispatches d
    WHERE d.id=? AND json_valid(d.last_failure) AND d.status='failed' AND d.capability_revoked_at IS NOT NULL`,
      )
      .get(last.dispatch);
    if (
      typeof failure?.worktree_path === 'string' &&
      typeof failure.fault === 'string' &&
      failure.fault.split(/\r?\n/).includes(missingBrowserLock) &&
      browserLock(failure.worktree_path)
    )
      return {...state, reason: null};
  }
  if (
    state.reason !== 'NO_PROGRESS' ||
    last.failure !== 'context' ||
    last.candidate ||
    last.status !== 'failed' ||
    !state.remaining[state.lane]
  )
    return state;
  const dependency = db
    .prepare(
      `SELECT u.id FROM orch_dispatches d
    JOIN orch_tasks t ON t.id=d.task_id AND t.run_id=d.run_id
    JOIN json_each(t.deps_json) dep
    JOIN orch_tasks u ON u.id=dep.value AND u.run_id=t.run_id AND u.status='completed'
    JOIN orch_coding_budget original ON original.dispatch=d.id AND original.task=t.id
    JOIN orch_coding_budget b ON b.task=u.id AND b.project=original.project AND b.workflow=original.workflow AND b.fingerprint=original.fingerprint
    JOIN orch_dispatches done ON done.id=b.dispatch AND done.task_id=u.id AND done.status='completed'
    WHERE d.id=? AND b.candidate IS NOT NULL AND b.tree IS NOT NULL AND b.failure IS NULL
    AND done.run_id=d.run_id AND done.completed_at>d.completed_at
    AND d.capability_revoked_at IS NOT NULL AND done.capability_revoked_at IS NOT NULL LIMIT 1`,
    )
    .get(last.dispatch);
  return dependency
    ? {...state, reason: null, completedDependency: String(dependency.id)}
    : state;
}

// A projected frozen card and the scheduling task have distinct IDs. The
// reservation binds them to the original thread and its current dispatch.
export function frozenDispatch(
  db: DatabaseSync,
  session: string,
  project: string,
  workflow: string,
  card: string,
) {
  return db
    .prepare(
      `SELECT c.id,c.scope_json,b.fingerprint,b.dispatch,b.task,d.status,t.status AS task_status
 FROM orch_coding_budget b
 JOIN chief_threads c ON c.dispatch_id=b.dispatch AND c.orca_task_id=b.task AND c.repo_id=b.project AND c.bot_id=b.owner
 JOIN orch_tasks t ON t.id=b.task JOIN orch_runs r ON r.id=t.run_id AND r.session_id=c.session_id AND r.status='active'
 JOIN orch_task_quality q ON q.task_id=t.id AND json_extract(q.binding_json,'$.stage')='coding' AND json_extract(q.binding_json,'$.workflowId')=b.workflow
 JOIN orch_dispatches d ON d.id=b.dispatch AND d.task_id=b.task AND d.run_id=r.id AND d.worktree_path=c.worktree_path
 WHERE c.session_id=? AND c.source_session_id=c.session_id AND c.bot_id='core-builder'
 AND b.project=? AND b.workflow=? AND b.card=?
 AND NOT EXISTS (SELECT 1 FROM orch_dispatches newer WHERE newer.task_id=t.id AND newer.attempt_number>d.attempt_number)`,
    )
    .get(session, project, workflow, card);
}

export class ReturnedEdit {
  readonly scope: ReturnFile;
  readonly evidenceId: string;
  constructor(scope: ReturnFile, evidenceId: string) {
    this.scope = scope;
    this.evidenceId = evidenceId;
  }
}

export function failedReturnContext(
  db: DatabaseSync,
  task: string,
  previous: string,
  failed: string,
  evidence: string,
  revision: string,
) {
  return db
    .prepare(
      `SELECT d.completed_at FROM orch_dispatches d
 JOIN orch_dispatches p ON p.id=d.retry_of_dispatch_id AND p.run_id=d.run_id AND p.task_id=d.task_id AND p.status='completed'
 JOIN orch_coding_budget b ON b.task=d.task_id AND b.dispatch=d.id AND b.failure='context'
 JOIN orch_coding_budget old ON old.dispatch=p.id AND old.task=b.task AND old.fingerprint=b.fingerprint AND old.owner=b.owner
 JOIN chief_threads t ON t.orca_task_id=b.task AND t.repo_id=b.project AND t.bot_id=b.owner
 JOIN chief_thread_events e ON e.thread_id=t.id AND e.kind='worker-response' AND json_extract(e.data_json,'$.dispatchId')=d.id
 JOIN chief_thread_events f ON f.thread_id=t.id AND f.kind='worker-failed' AND f.id>e.id AND json_extract(f.data_json,'$.dispatchId')=d.id
 WHERE d.id=? AND d.task_id=? AND p.id=? AND d.attempt_number=? AND p.attempt_number=d.attempt_number-1
 AND d.status='failed' AND d.failure_count=0 AND d.capability_revoked_at IS NOT NULL AND d.completed_at IS NOT NULL
 AND p.provider_key=d.provider_key AND p.assignee_handle=d.assignee_handle AND p.worktree_path=d.worktree_path
 AND b.candidate IS NULL AND b.tree IS NULL AND b.grant_reason='scoped_return' AND b.grant_detail=?
 AND old.grant_reason=b.grant_reason AND old.grant_detail=b.grant_detail AND old.failure IS NULL AND old.candidate IS NOT NULL
 AND json_extract(e.data_json,'$.workerId')=json_extract(f.data_json,'$.workerId')
 AND json_extract(e.data_json,'$.receipt.toolFree')=1 AND json_extract(e.data_json,'$.receipt.baseCommit')=?
 AND json_extract(e.data_json,'$.receipt.actualModel') IS NOT NULL
 AND CASE WHEN json_valid(json_extract(e.data_json,'$.text')) THEN json_extract(json_extract(e.data_json,'$.text'),'$.status') END='MISSING_CONTEXT'
 AND NOT EXISTS(SELECT 1 FROM v4_scoped_edit_receipts s WHERE s.thread_id=json_extract(e.data_json,'$.workerId'))
 AND NOT EXISTS(SELECT 1 FROM chief_thread_events x WHERE x.thread_id=t.id AND x.kind='worker-end' AND json_extract(x.data_json,'$.dispatchId')=d.id)`,
    )
    .get(failed, task, previous, taskLimit + 3, evidence, revision);
}

function observedPredecessor(
  db: DatabaseSync,
  scope: ReturnFile,
  evidenceId: string,
) {
  const row = db
    .prepare(
      `SELECT d.retry_of_dispatch_id previous FROM orch_dispatches d
 JOIN orch_coding_budget b ON b.dispatch=d.id AND b.task=d.task_id AND b.failure IS NULL AND b.candidate IS NOT NULL
 JOIN orch_dispatches p ON p.id=d.retry_of_dispatch_id AND p.task_id=d.task_id AND p.run_id=d.run_id AND p.attempt_number=d.attempt_number-1
 JOIN orch_runs r ON r.id=d.run_id AND r.status='active'
 JOIN chief_threads t ON t.session_id=r.session_id AND t.repo_id=b.project AND t.orca_task_id=d.task_id AND t.bot_id=b.owner AND t.dispatch_id=d.id
 JOIN meta_kv g ON g.key='return-observation:'||b.grant_detail
 JOIN meta_kv h ON h.key='return-context:'||b.grant_detail AND json_extract(h.value_json,'$.regression.retryOf')=p.id
 JOIN chief_thread_events e ON e.id=(SELECT max(id) FROM chief_thread_events WHERE thread_id=t.id AND kind='frozen-integration')
 WHERE d.id=? AND d.task_id=? AND d.attempt_number=? AND d.status='completed' AND d.completed_at IS NOT NULL AND d.capability_revoked_at IS NOT NULL
 AND b.grant_reason='scoped_return' AND b.grant_detail=? AND b.lane='business'
 AND p.provider_key=d.provider_key AND p.worktree_path=d.worktree_path AND p.assignee_handle=d.assignee_handle
 AND json_extract(g.value_json,'$.via')='trusted-window' AND length(trim(json_extract(g.value_json,'$.note')))>0
 AND json_extract(g.value_json,'$.regression.dispatchId')=d.id AND json_extract(g.value_json,'$.regression.file')=?
 AND json_extract(g.value_json,'$.regression.workflowId')=b.workflow AND json_extract(g.value_json,'$.regression.repoId')=b.project
 AND json_extract(g.value_json,'$.regression.sessionId')=r.session_id AND json_extract(g.value_json,'$.regression.evidenceId')=b.grant_detail
 AND json_extract(g.value_json,'$.regression.tree')=b.tree AND json_extract(g.value_json,'$.proof.tree')=b.tree
 AND json_extract(g.value_json,'$.regression.revision')=json_extract(e.data_json,'$.commit')
 AND json_extract(g.value_json,'$.proof.revision')=json_extract(e.data_json,'$.commit')
 AND json_extract(g.value_json,'$.proof.suite')=json_extract(g.value_json,'$.regression.comparison.suite')
 AND json_array_length(g.value_json,'$.proof.failedCases')>0
 AND json_extract(g.value_json,'$.proof.passed')+json_array_length(g.value_json,'$.proof.failedCases')=json_extract(g.value_json,'$.regression.comparison.total')
 AND json_extract(e.data_json,'$.base')=json_extract(h.value_json,'$.regression.revision')
 AND json_extract(e.data_json,'$.tree')=b.tree AND json_extract(e.data_json,'$.systemRepair.browserRegression.tree')=b.tree
 AND json_extract(e.data_json,'$.systemRepair.evidenceId')=b.grant_detail AND json_extract(e.data_json,'$.systemRepair.lane')='business'`,
    )
    .get(
      scope.dispatchId,
      scope.taskId,
      scope.attempt - 1,
      evidenceId,
      scope.file,
    );
  if (!row) throw Error('Invalid return observation');
  return String(row.previous);
}

function replayPredecessor(
  db: DatabaseSync,
  scope: ReturnFile,
  evidenceId: string,
) {
  const row = db
    .prepare(
      `SELECT d.retry_of_dispatch_id previous
    FROM orch_dispatches d JOIN orch_coding_budget b ON b.dispatch=d.id AND b.task=d.task_id
    JOIN meta_kv g ON g.key='return-test-replay:'||b.grant_detail
    JOIN chief_threads t ON t.orca_task_id=b.task AND t.dispatch_id=d.id AND t.bot_id=b.owner
    JOIN chief_thread_events w ON w.thread_id=t.id AND w.id=json_extract(g.value_json,'$.proposal.test.eventId') AND w.kind='worker-response'
      AND json_extract(w.data_json,'$.dispatchId')=d.id AND json_extract(w.data_json,'$.workerId')=json_extract(g.value_json,'$.proposal.workerId')
    JOIN v4_scoped_edit_receipts s ON s.thread_id=json_extract(w.data_json,'$.workerId') AND s.session_id=t.session_id
    WHERE d.id=? AND d.task_id=? AND d.attempt_number=? AND d.status='failed' AND d.failure_count=0
     AND d.completed_at IS NOT NULL AND d.capability_revoked_at IS NOT NULL
     AND b.grant_reason='scoped_return' AND b.grant_detail=? AND b.failure='protocol' AND b.tree IS NULL AND b.candidate IS NULL
     AND json_extract(g.value_json,'$.via')='trusted-window' AND length(trim(json_extract(g.value_json,'$.note')))>0
     AND json_extract(g.value_json,'$.proposal.dispatchId')=d.id AND json_extract(g.value_json,'$.proposal.test.attempt')=d.attempt_number+1
     AND json_extract(g.value_json,'$.proposal.test.evidenceId')=b.grant_detail AND json_extract(g.value_json,'$.proposal.files[0]')=?
     AND json_extract(g.value_json,'$.proposal.test.sha256')=json_extract(s.receipt_json,'$.edits[0].sha256')
     AND json_extract(g.value_json,'$.proposal.test.base')=json_extract(s.receipt_json,'$.baseCommit')`,
    )
    .get(
      scope.dispatchId,
      scope.taskId,
      scope.attempt - 1,
      evidenceId,
      scope.file,
    );
  if (!row) throw Error('Invalid test proposal replay');
  return String(row.previous);
}

function validateSuiteRepair(
  db: DatabaseSync,
  task: string,
  dispatch: string,
  attempt: number,
  key: FrozenCard,
  grant: ReturnedEdit,
  decision: QualityHumanDecision,
) {
  const {scope, evidenceId} = grant;
  const gap = decision.allowance?.testGap;
  const target = decision.targets?.[0];
  const replay = !!gap && attempt === gap.attempt + 1;
  const original = replay
    ? replayPredecessor(db, scope, evidenceId)
    : scope.dispatchId;
  if (
    !gap ||
    !target ||
    decision.targets?.length !== 1 ||
    decision.action !== 'return' ||
    decision.evidenceId !== evidenceId ||
    decision.allowance?.systemDispatchId !== gap.systemDispatch ||
    !decision.allowance.note.trim() ||
    decision.allowance.nodes.length !== 1 ||
    scope.lane !== 'acceptance' ||
    scope.taskId !== task ||
    scope.attempt !== attempt ||
    gap.attempt + Number(replay) !== attempt ||
    original !== target.dispatchId ||
    target.taskId !== key.card ||
    scope.criterionId !== target.criterionId ||
    !gap.criteria.includes(scope.criterionId) ||
    sha256Canonical(decision.allowance.nodes[0]?.restriction ?? null) !==
      sha256Canonical({...scope, dispatchId: original, attempt: gap.attempt})
  )
    throw Error('Invalid node test grant');
  const row = db
    .prepare(
      `SELECT n.proof,m.value_json,sys.report_json FROM orch_dispatches d
    JOIN orch_dispatches last ON last.id=d.retry_of_dispatch_id AND last.run_id=d.run_id AND last.task_id=d.task_id
      AND last.attempt_number=d.attempt_number-1 AND last.id=?
      AND last.provider_key=d.provider_key AND last.worktree_path=d.worktree_path AND last.assignee_handle=d.assignee_handle
    JOIN orch_dispatches p ON p.id=? AND p.run_id=d.run_id AND p.task_id=d.task_id
    JOIN orch_runs r ON r.id=d.run_id AND r.status='active'
    JOIN orch_coding_budget b ON b.dispatch=p.id AND b.task=p.task_id AND b.failure IS NULL AND b.candidate IS NOT NULL
    JOIN chief_threads t ON t.id=? AND t.session_id=r.session_id AND t.source_session_id=t.session_id
      AND t.repo_id=b.project AND t.orca_task_id=p.task_id AND t.dispatch_id=last.id AND t.bot_id=b.owner
    JOIN orch_quality_attempts sys ON sys.id=? AND sys.dispatch_id=? AND sys.decision='PASS'
    JOIN orch_tasks st ON st.id=sys.task_id AND st.status='failed'
    JOIN orch_runs sr ON sr.id=st.run_id AND sr.session_id=r.session_id AND sr.status='active'
    JOIN orch_verification_budget v ON v.dispatch=sys.dispatch_id AND v.evidence=sys.id AND v.stage='system' AND v.session=r.session_id AND v.workflow=b.workflow
    JOIN session_node_checks n ON n.scope=? AND n.task_id=? AND n.seq=(SELECT MAX(seq) FROM session_node_checks WHERE scope=n.scope AND task_id=n.task_id)
    JOIN meta_kv m ON m.key='node-proof:'||?
    WHERE d.id=? AND d.task_id=? AND d.attempt_number=? AND d.status='dispatched'
      AND p.attempt_number=? AND p.status='completed' AND p.completed_at IS NOT NULL AND p.capability_revoked_at IS NOT NULL
      AND p.provider_key=d.provider_key AND p.worktree_path=d.worktree_path AND p.assignee_handle=d.assignee_handle
      AND b.project=? AND b.workflow=? AND b.card=? AND b.fingerprint=? AND b.tree=? AND b.owner=?
      AND (SELECT count(*) FROM chief_thread_events e WHERE e.thread_id=t.id AND e.kind='node-repair')=?
      AND NOT EXISTS(SELECT 1 FROM orch_quality_attempts newer WHERE newer.task_id=st.id AND newer.rowid>sys.rowid)
      AND NOT EXISTS(SELECT 1 FROM orch_coding_budget used WHERE used.grant_detail=sys.id AND used.dispatch<>?)`,
    )
    .get(
      scope.dispatchId,
      original,
      target.threadId,
      evidenceId,
      gap.systemDispatch,
      gap.scope,
      target.code,
      gap.receipt,
      dispatch,
      task,
      attempt,
      gap.attempt - 1,
      key.repo,
      key.workflow,
      key.card,
      key.fingerprint,
      gap.executionTree,
      key.owner,
      gap.repairs + Number(replay),
      replay ? scope.dispatchId : '',
    );
  if (!row) throw Error('Stale or used test repair');
  const proof = JSON.parse(String(row.proof));
  const system = JSON.parse(String(row.report_json));
  if (
    JSON.parse(String(row.value_json)) !== gap.digest ||
    sha256Canonical([gap.scope, target.code, proof]) !== gap.digest ||
    proof.result !== 'failed' ||
    proof.id !== gap.receipt ||
    proof.thread !== target.threadId ||
    proof.bindingId !== key.card ||
    proof.workflowId !== key.workflow ||
    proof.executionTree !== gap.executionTree ||
    proof.systemEvidence !== system.id ||
    system.id !== evidenceId ||
    proof.systemTree !== system.tree ||
    !proof.verdicts?.some(
      (v: {output?: {file?: string}; result: string}) =>
        v.result === 'failed' && v.output?.file === scope.file,
    )
  )
    throw Error('Node rejection no longer matches the frozen suite');
}

function checkReturnedEdit(
  db: DatabaseSync,
  task: string,
  dispatch: string,
  attempt: number,
  key: FrozenCard,
  grant: ReturnedEdit,
) {
  const {scope, evidenceId} = grant;
  const saved =
    scope.lane === 'acceptance' &&
    db
      .prepare(
        'SELECT decision_json FROM orch_quality_decisions WHERE evidence_id=?',
      )
      .get(evidenceId);
  const decision = saved && JSON.parse(String(saved.decision_json));
  if (decision?.allowance?.testGap)
    return validateSuiteRepair(
      db,
      task,
      dispatch,
      attempt,
      key,
      grant,
      decision,
    );
  const observed = attempt === taskLimit + 5 && scope.lane === 'business';
  const retry =
    observed || (attempt === taskLimit + 4 && scope.lane === 'business');
  const previous = observed
    ? observedPredecessor(db, scope, evidenceId)
    : scope.dispatchId;
  const regression =
    (attempt === taskLimit + 3 || retry) && scope.lane === 'business';
  const testReplay = attempt === taskLimit + 3 && scope.lane === 'acceptance';
  let predecessor = testReplay
    ? replayPredecessor(db, scope, evidenceId)
    : scope.dispatchId;
  if (retry) {
    const extra = db
      .prepare(
        `SELECT json_extract(g.value_json,'$.regression.dispatchId') source, json_extract(g.value_json,'$.regression.revision') revision
     FROM meta_kv g JOIN meta_kv h ON h.key='return-context:'||? AND json_extract(h.value_json,'$.regression.retryOf')=?
     WHERE g.key='return-regression:'||? AND json_extract(h.value_json,'$.via')='trusted-window'
     AND length(trim(json_extract(h.value_json,'$.note')))>0
     AND json_extract(h.value_json,'$.regression.dispatchId')=json_extract(g.value_json,'$.regression.dispatchId')
     AND json_extract(h.value_json,'$.proof.tree')=json_extract(g.value_json,'$.regression.tree')
     AND json_extract(h.value_json,'$.proof.revision')=json_extract(g.value_json,'$.regression.revision')
     AND json_extract(h.value_json,'$.proof.exitCode')=1`,
      )
      .get(evidenceId, previous, evidenceId);
    if (
      !extra ||
      !failedReturnContext(
        db,
        task,
        String(extra.source),
        previous,
        evidenceId,
        String(extra.revision),
      )
    )
      throw Error('Invalid return context retry');
    predecessor = String(extra.source);
  }
  if (
    (!regression && !testReplay && attempt !== taskLimit + 2) ||
    scope.attempt !== attempt ||
    scope.taskId !== task ||
    key.lane !== 'business' ||
    !db
      .prepare(
        `SELECT 1 FROM orch_dispatches d
     JOIN orch_dispatches p ON p.id=? AND p.task_id=d.task_id AND p.run_id=d.run_id AND p.status='completed'
     JOIN orch_coding_budget b ON b.dispatch=p.id AND b.task=p.task_id AND b.failure IS NULL
     JOIN orch_runs r ON r.id=d.run_id AND r.status='active'
     JOIN chief_threads t ON t.session_id=r.session_id AND t.repo_id=b.project AND t.dispatch_id=d.retry_of_dispatch_id AND t.orca_task_id=p.task_id
     JOIN orch_quality_decisions h ON h.evidence_id=?
     JOIN orch_quality_attempts a ON a.id=h.evidence_id AND a.decision='PASS'
     JOIN orch_verification_budget v ON v.dispatch=a.dispatch_id AND v.evidence=a.id AND v.workflow=b.workflow AND v.session=r.session_id AND v.stage='system'
     JOIN orch_tasks s ON s.id=v.task AND s.status='failed'
     JOIN orch_runs sr ON sr.id=s.run_id AND sr.session_id=r.session_id AND sr.status='active'
     JOIN json_each(h.decision_json,'$.allowance.nodes') n
     LEFT JOIN meta_kv g ON g.key='return-regression:'||h.evidence_id AND ?=1
     JOIN json_each(h.decision_json,'$.targets') x ON json_extract(x.value,'$.dispatchId')=
       CASE WHEN g.key IS NULL THEN p.id ELSE p.retry_of_dispatch_id END
     WHERE d.id=? AND d.task_id=? AND d.attempt_number=? AND d.retry_of_dispatch_id=? AND p.attempt_number=?
      AND d.status='dispatched' AND d.provider_key=p.provider_key AND d.assignee_handle=p.assignee_handle AND d.worktree_path=p.worktree_path
      AND p.completed_at IS NOT NULL AND p.capability_revoked_at IS NOT NULL
      AND b.project=? AND b.workflow=? AND b.card=? AND b.fingerprint=? AND b.owner=t.bot_id
      AND json_extract(h.decision_json,'$.action')='return'
      AND json_extract(h.decision_json,'$.allowance.systemDispatchId')=v.dispatch
      AND json_extract(n.value,'$.dispatchId')=json_extract(x.value,'$.dispatchId') AND json_extract(n.value,'$.code')=json_extract(x.value,'$.code')
      AND json_extract(x.value,'$.threadId')=t.id AND json_extract(x.value,'$.taskId')=b.card
      AND json_extract(x.value,'$.criterionId')=? AND json_extract(n.value,'$.restriction.criterionId')=json_extract(x.value,'$.criterionId')
      AND json_extract(n.value,'$.restriction.taskId')=b.task AND json_extract(n.value,'$.restriction.dispatchId')=json_extract(x.value,'$.dispatchId')
      AND json_extract(n.value,'$.restriction.file')=? AND json_extract(n.value,'$.restriction.lane')=?
      AND json_extract(n.value,'$.restriction.attempt')=?
      AND ((?=0 AND b.grant_reason IS NULL) OR (
        json_extract(g.value_json,'$.via')='trusted-window' AND length(trim(json_extract(g.value_json,'$.note')))>0
        AND json_extract(g.value_json,'$.regression.dispatchId')=p.id
        AND json_extract(g.value_json,'$.regression.tree')=b.tree
        AND json_extract(g.value_json,'$.regression.file')=json_extract(n.value,'$.restriction.file')
        AND json_extract(g.value_json,'$.regression.sessionId')=r.session_id
        AND json_extract(g.value_json,'$.regression.workflowId')=b.workflow
        AND json_extract(g.value_json,'$.regression.repoId')=b.project
        AND json_extract(g.value_json,'$.regression.evidenceId')=a.id
        AND b.grant_reason='scoped_return' AND b.grant_detail=a.id
        AND json_extract(n.value,'$.extraNodeRepair')=1
        AND EXISTS(SELECT 1 FROM chief_thread_events e WHERE e.thread_id=t.id AND e.kind='frozen-integration'
          AND e.id=(SELECT id FROM chief_thread_events WHERE thread_id=t.id AND kind='frozen-integration' ORDER BY id DESC LIMIT 1 OFFSET ?)
          AND json_extract(e.data_json,'$.commit')=json_extract(g.value_json,'$.regression.revision')
          AND json_extract(e.data_json,'$.tree')=b.tree AND json_extract(e.data_json,'$.base')=json_extract(a.report_json,'$.revision')
          AND json_extract(e.data_json,'$.systemRepair.issueId')=json_extract(x.value,'$.issueId'))))
      AND NOT EXISTS(SELECT 1 FROM orch_quality_attempts newer WHERE newer.task_id=s.id AND newer.rowid>a.rowid)
      AND NOT EXISTS(SELECT 1 FROM orch_coding_budget used WHERE used.task=b.task AND used.grant_reason='scoped_return' AND used.dispatch NOT IN (p.id,d.retry_of_dispatch_id,?))`,
      )
      .get(
        predecessor,
        evidenceId,
        Number(regression),
        dispatch,
        task,
        attempt,
        scope.dispatchId,
        attempt - 1 - Number(retry) - Number(observed) - Number(testReplay),
        key.repo,
        key.workflow,
        key.card,
        key.fingerprint,
        scope.criterionId,
        scope.file,
        scope.lane,
        taskLimit + 2,
        Number(regression),
        Number(observed),
        previous,
      )
  )
    throw Error('Invalid scoped return');
}

function checkSourceRepair(
  db: DatabaseSync,
  scope: TestExtension,
  attempt: number,
) {
  const pair = scope.paired!;
  const source = pair.source!;
  const approved = db
    .prepare(
      `SELECT g.value_json FROM orch_coding_budget p
    JOIN orch_dispatches old ON old.id=p.dispatch AND old.task_id=p.task AND old.status='completed'
    JOIN orch_quality_decisions h ON h.evidence_id=p.grant_detail AND json_extract(h.decision_json,'$.action')='return'
    JOIN orch_dispatches review ON review.id=? AND review.status='failed'
    JOIN orch_runs sr ON sr.id=review.run_id AND sr.status='active'
    JOIN orch_runs cr ON cr.id=old.run_id AND cr.status='active' AND cr.session_id=sr.session_id
    JOIN orch_verification_budget v ON v.dispatch=review.id AND v.task=review.task_id AND v.workflow=p.workflow AND v.session=sr.session_id AND v.grant_reason='source_repair'
    JOIN orch_verification_budget a ON a.dispatch=review.retry_of_dispatch_id AND a.task=v.task AND a.workflow=v.workflow AND a.session=v.session
    JOIN orch_coding_budget b ON b.grant_detail=a.dispatch AND b.grant_reason='test_append' AND b.workflow=v.workflow AND b.project=p.project
    JOIN orch_dispatches t ON t.id=b.dispatch AND t.status='completed' AND t.task_id=b.task
    JOIN orch_runs tr ON tr.id=t.run_id AND tr.session_id=sr.session_id AND tr.status='active'
    JOIN meta_kv g ON g.key='return-observation:'||v.evidence
    WHERE p.dispatch=? AND p.task=? AND p.grant_reason='scoped_return' AND p.grant_detail=? AND p.failure IS NULL
    AND old.attempt_number=? AND a.grant_reason='test_append' AND json_extract(a.grant_detail,'$.extension.paired.returnId')=p.grant_detail
    AND b.dispatch=? AND b.tree=? AND b.failure IS NULL AND b.task<>p.task AND b.candidate IS NOT NULL
    AND v.granted_at IS NOT NULL AND v.needs_recheck=1 AND v.charge='recheck' AND v.stage='review'
    AND json_extract(g.value_json,'$.via')='trusted-window' AND json_extract(g.value_json,'$.regression.dispatchId')=p.dispatch
    AND json_extract(g.value_json,'$.regression.revision')=v.revision AND json_extract(g.value_json,'$.regression.tree')=b.tree
    AND json_extract(g.value_json,'$.proof.tree')=b.tree AND json_array_length(g.value_json,'$.proof.failedCases')>0`,
    )
    .get(
      scope.reviewDispatch,
      scope.dispatchId,
      scope.taskId,
      pair.returnId,
      attempt - 1,
      source.testDispatch,
      scope.tree,
    );
  return (
    !!approved &&
    source.testTree === scope.tree &&
    pair.implementation === scope.file &&
    sha256Canonical(JSON.parse(String(approved.value_json)).regression) ===
      source.requestHash
  );
}

function checkSourceContinuation(
  db: DatabaseSync,
  scope: TestExtension,
  dispatch: string,
  attempt: number,
  key: FrozenCard,
) {
  const continuation = scope.continuation;
  if (
    !continuation ||
    !scope.paired?.source ||
    scope.paired.attempt !== attempt
  )
    return false;
  const row = db
    .prepare(
      `SELECT v.grant_detail, g.value_json FROM orch_dispatches d
    JOIN orch_dispatches f ON f.id=d.retry_of_dispatch_id AND f.task_id=d.task_id AND f.run_id=d.run_id
    JOIN orch_runs r ON r.id=d.run_id AND r.status='active'
    JOIN orch_coding_budget b ON b.dispatch=f.id AND b.task=f.task_id AND b.grant_reason='source_repair' AND b.failure='verification'
    JOIN orch_verification_budget v ON v.dispatch=b.grant_detail AND v.session=r.session_id AND v.workflow=b.workflow
    JOIN meta_kv g ON g.key='source-continuation:'||v.evidence
    WHERE d.id=? AND d.task_id=? AND d.status='dispatched' AND d.attempt_number=? AND f.id=? AND f.attempt_number=d.attempt_number-1
    AND f.status='failed' AND f.failure_count=0 AND f.capability_revoked_at IS NOT NULL AND f.retry_of_dispatch_id=?
    AND f.provider_key=d.provider_key AND f.assignee_handle=d.assignee_handle AND f.worktree_path=d.worktree_path
    AND b.candidate IS NOT NULL AND b.tree=? AND b.workflow=? AND b.project=? AND b.card=? AND b.fingerprint=? AND b.owner=?
    AND v.grant_reason='source_repair' AND v.dispatch=? AND v.evidence=? AND v.revision=? AND v.needs_recheck=1
    AND NOT EXISTS(SELECT 1 FROM orch_dispatches other WHERE other.retry_of_dispatch_id=f.id AND other.id<>d.id)`,
    )
    .get(
      dispatch,
      scope.taskId,
      attempt,
      scope.dispatchId,
      continuation.original,
      continuation.tree,
      key.workflow,
      key.repo,
      key.card,
      key.fingerprint,
      key.owner,
      scope.reviewDispatch,
      scope.evidenceId,
      scope.revision,
    );
  if (!row) return false;
  const prior = JSON.parse(String(row.grant_detail));
  const saved = JSON.parse(String(row.value_json));
  return (
    prior.via === 'trusted-window' &&
    prior.extension?.paired?.attempt === attempt - 1 &&
    !prior.extension.continuation &&
    checkSourceRepair(db, prior.extension, attempt - 1) &&
    saved.via === 'trusted-window' &&
    !!saved.note?.trim() &&
    sha256Canonical(saved.extension) === sha256Canonical(scope) &&
    sha256Canonical({
      ...prior.extension,
      continuation,
      dispatchId: scope.dispatchId,
      nodeRepairs: prior.extension.nodeRepairs + 1,
      paired: {...prior.extension.paired, attempt},
    }) === sha256Canonical(scope)
  );
}

export class TestAppend {
  readonly scope: TestExtension;
  constructor(scope: TestExtension) {
    this.scope = scope;
  }
}

export function reserveCoding(
  db: DatabaseSync,
  task: string,
  dispatch: string,
  attempt: number,
  key?: FrozenCard,
  append?: TestAppend | ReturnedEdit,
) {
  const prior = db
    .prepare('SELECT * FROM orch_coding_budget WHERE task=? LIMIT 1')
    .get(task);
  if (!key) {
    if (prior) throw Error('Frozen coding identity required');
    return;
  }
  const bound = db
    .prepare(
      'SELECT task FROM orch_coding_budget WHERE project=? AND workflow=? AND card=? LIMIT 1',
    )
    .get(key.repo, key.workflow, key.card);
  if (bound && bound.task !== task)
    throw Error('Resume the original frozen task');
  if (attempt > 1 && !prior) return;
  if (
    prior &&
    (prior.project !== key.repo ||
      prior.workflow !== key.workflow ||
      prior.card !== key.card ||
      prior.fingerprint !== key.fingerprint ||
      prior.owner !== key.owner ||
      prior.lane !== key.lane)
  )
    throw Error('Frozen coding identity changed');
  const limit = codingBudget(db, task);
  const scoped = append instanceof ReturnedEdit;
  if (scoped) {
    if (
      (limit?.reason !== 'RESOURCE_LIMIT' &&
        !(
          limit?.reason === 'REVISION_LIMIT' &&
          append.scope.lane === 'acceptance'
        )) ||
      !limit.remaining.workflow ||
      !prior
    )
      throw Error('RESOURCE_LIMIT');
    checkReturnedEdit(db, task, dispatch, attempt, key, append);
  } else if (append?.scope.continuation) {
    if (
      !(append instanceof TestAppend) ||
      attempt !== taskLimit + 7 ||
      !prior ||
      task !== append.scope.taskId ||
      key.lane !== 'business' ||
      limit?.reason !== 'RESOURCE_LIMIT' ||
      !!limit.remaining.task ||
      !limit.remaining.workflow ||
      !checkSourceContinuation(db, append.scope, dispatch, attempt, key)
    )
      throw Error('Invalid source continuation');
  } else if (append) {
    const paired = append.scope.paired;
    if (
      !(append instanceof TestAppend) ||
      !limit ||
      (paired
        ? limit.reason !== 'RESOURCE_LIMIT' ||
          limit.remaining.task !== 0 ||
          paired.attempt !== attempt ||
          !prior ||
          (paired.source
            ? attempt !== taskLimit + 6 ||
              !checkSourceRepair(db, append.scope, attempt)
            : attempt !== taskLimit + 4 ||
              !db
                .prepare(
                  `SELECT 1 FROM orch_coding_budget p
          JOIN orch_dispatches old ON old.id=p.dispatch AND old.task_id=p.task AND old.status='completed'
          JOIN orch_verification_budget v ON v.dispatch=? AND v.workflow=p.workflow AND v.stage='review' AND v.granted_at IS NOT NULL
          JOIN orch_dispatches review ON review.id=v.dispatch AND review.status='failed' AND review.task_id=v.task
          JOIN orch_quality_decisions h ON h.evidence_id=p.grant_detail
          JOIN orch_verification_budget c ON c.dispatch=review.retry_of_dispatch_id AND c.task=v.task AND c.grant_reason='review_coverage'
          WHERE p.dispatch=? AND p.task=? AND p.tree=? AND p.grant_reason='scoped_return' AND p.grant_detail=?
          AND p.failure IS NULL AND old.attempt_number=? AND c.revision=v.revision
          AND json_extract(c.grant_detail,'$.scope.returnId')=p.grant_detail AND json_extract(h.decision_json,'$.action')='return'
          AND json_extract(v.grant_detail,'$.via')='trusted-window' AND json_extract(v.grant_detail,'$.extension.paired.returnId')=p.grant_detail
          AND json_extract(v.grant_detail,'$.extension.paired.attempt')=?`,
                )
                .get(
                  append.scope.reviewDispatch,
                  append.scope.dispatchId,
                  task,
                  append.scope.tree,
                  paired.returnId,
                  attempt - 1,
                  attempt,
                ))
        : limit.reason !== 'REVISION_LIMIT' || !limit.remaining.task) ||
      !limit.remaining.workflow ||
      task !== append.scope.taskId ||
      key.lane !== 'business' ||
      !db
        .prepare(
          `SELECT v.grant_detail FROM orch_dispatches d
          JOIN orch_dispatches p ON p.id=d.retry_of_dispatch_id AND p.run_id=d.run_id AND p.task_id=d.task_id AND p.status='completed'
          JOIN orch_runs r ON r.id=d.run_id AND r.status='active'
          JOIN orch_verification_budget v ON v.session=r.session_id AND v.workflow=? AND v.stage='review'
          JOIN orch_dispatches a ON a.id=v.dispatch AND a.task_id=v.task AND a.status='failed'
          WHERE d.id=? AND d.task_id=? AND d.attempt_number=? AND d.status='dispatched' AND p.id=?
           AND p.provider_key=d.provider_key AND p.assignee_handle=d.assignee_handle AND p.worktree_path=d.worktree_path
           AND v.dispatch=? AND v.grant_reason=? AND v.evidence=? AND v.revision=?
           AND json_extract(v.grant_detail,'$.extension.dispatchId')=p.id AND json_extract(v.grant_detail,'$.extension.taskId')=d.task_id
           AND NOT EXISTS(SELECT 1 FROM orch_coding_budget other WHERE other.grant_reason IN ('test_append','source_repair') AND other.grant_detail=v.dispatch)`,
        )
        .get(
          key.workflow,
          dispatch,
          task,
          attempt,
          append.scope.dispatchId,
          append.scope.reviewDispatch,
          paired?.source ? 'source_repair' : 'test_append',
          append.scope.evidenceId,
          append.scope.revision,
        )
    )
      throw Error('Invalid review-bound recovery');
    const detail = db
      .prepare(
        'SELECT grant_detail FROM orch_verification_budget WHERE dispatch=?',
      )
      .get(append.scope.reviewDispatch);
    const grant = JSON.parse(String(detail?.grant_detail));
    if (
      grant?.via !== 'trusted-window' ||
      !grant.note?.trim() ||
      sha256Canonical(grant.extension) !== sha256Canonical(append.scope)
    )
      throw Error('Review-bound authorization changed');
  } else if (limit?.reason) throw Error(JSON.stringify(limit));
  const effectiveTaskLimit = taskLimit + operatorReopenCount(db, task) * 2;
  if (
    !scoped &&
    !append?.scope.paired &&
    attempt > effectiveTaskLimit &&
    (attempt !== effectiveTaskLimit + 1 ||
      !db
        .prepare(
          `SELECT 1 FROM orch_dispatches d
           JOIN orch_dispatches p ON p.id=d.retry_of_dispatch_id AND p.task_id=d.task_id AND p.run_id=d.run_id
           JOIN orch_coding_budget b ON b.task=p.task_id AND b.dispatch=p.id
           WHERE d.id=? AND d.task_id=? AND p.attempt_number=? AND p.status='failed'
           AND p.worktree_path=d.worktree_path AND p.assignee_handle=d.assignee_handle
           AND ((b.grant_reason='task_limit' AND (
              (b.failure='verification' AND b.candidate IS NOT NULL AND b.tree IS NOT NULL) OR
              (b.failure='context' AND b.candidate IS NULL AND b.tree IS NULL))) OR
             (b.grant_reason='replay' AND b.failure='blocked' AND b.candidate IS NULL AND d.status='dispatched'
              AND p.provider_key=d.provider_key AND json_valid(b.grant_detail)
              AND EXISTS (SELECT 1 FROM orch_coding_budget s WHERE s.task=b.task AND s.dispatch=p.retry_of_dispatch_id
                AND s.failure='verification' AND s.dispatch=json_extract(b.grant_detail,'$.source')
                AND s.tree=json_extract(b.grant_detail,'$.tree'))))`,
        )
        .get(dispatch, task, effectiveTaskLimit))
  )
    throw Error('RESOURCE_LIMIT');
  const effectiveWorkflowLimit =
    workflowDispatchLimit(db, key.workflow) +
    workflowOperatorReopenCount(db, key.repo, key.workflow) * 2;
  if (
    Number(
      db
        .prepare(
          'SELECT count(*) n FROM orch_coding_budget WHERE project=? AND workflow=?',
        )
        .get(key.repo, key.workflow)?.n,
    ) >= effectiveWorkflowLimit
  )
    throw Error('RESOURCE_LIMIT');
  db.prepare(
    'INSERT INTO orch_coding_budget(dispatch,task,project,workflow,card,fingerprint,owner,lane,grant_reason,grant_detail) VALUES(?,?,?,?,?,?,?,?,?,?)',
  ).run(
    dispatch,
    task,
    key.repo,
    key.workflow,
    key.card,
    key.fingerprint,
    key.owner,
    key.lane,
    scoped
      ? 'scoped_return'
      : append?.scope.continuation
        ? 'source_continuation'
        : append?.scope.paired?.source
          ? 'source_repair'
          : append
            ? 'test_append'
            : null,
    scoped ? append.evidenceId : (append?.scope.reviewDispatch ?? null),
  );
}

export function verificationStarted(
  db: DatabaseSync,
  dispatch: string,
  tree: string,
  content: string,
) {
  if (!content.trim() || !tree.trim())
    throw Error('NO_PROGRESS: missing candidate');
  const digest = createHash('sha256').update(content).digest('hex');
  const row = db
    .prepare('SELECT * FROM orch_coding_budget WHERE dispatch=?')
    .get(dispatch);
  if (!row) return;
  if (
    (row.candidate === digest || row.candidate === digest + ':' + dispatch) &&
    row.tree === tree &&
    !row.failure
  )
    return;
  const replay = db
    .prepare(
      `SELECT s.candidate,s.tree FROM orch_dispatches d
      JOIN orch_dispatches p ON p.id=d.retry_of_dispatch_id AND p.task_id=d.task_id AND p.run_id=d.run_id
      JOIN orch_coding_budget b ON b.dispatch=p.id AND b.task=d.task_id AND b.grant_reason='replay'
      JOIN orch_coding_budget s ON s.task=d.task_id AND s.dispatch=CASE
        WHEN d.attempt_number<=? AND json_valid(b.grant_detail) THEN json_extract(b.grant_detail,'$.source')
        ELSE p.retry_of_dispatch_id END
      WHERE d.id=? AND d.status='dispatched' AND
        (d.attempt_number=? OR (d.attempt_number<=? AND json_valid(b.grant_detail)
         AND json_extract(b.grant_detail,'$.browserTest') IS NOT NULL
         AND json_extract(b.grant_detail,'$.source')=s.dispatch AND json_extract(b.grant_detail,'$.tree')=s.tree
         AND s.failure='verification' AND b.failure='blocked' AND b.candidate IS NULL))`,
    )
    .get(taskLimit, dispatch, taskLimit + 1, taskLimit);
  if (replay && (replay.tree !== tree || replay.candidate !== digest))
    throw Error('NO_PROGRESS: replay must match the saved tree and content');
  const prior = db
    .prepare(
      'SELECT candidate,tree,failure FROM orch_coding_budget WHERE task=? AND (candidate=? OR candidate GLOB ?) ORDER BY rowid DESC LIMIT 1',
    )
    .get(row.task!, digest, digest + ':*');
  if (
    prior &&
    (prior.tree !== tree ||
      (!(
        replay &&
        prior.candidate === digest &&
        prior.failure === 'verification'
      ) &&
        !['infrastructure', 'context', 'diagnosis', 'interrupted'].includes(
          String(prior.failure),
        )))
  )
    throw Error('NO_PROGRESS: repeated or stale candidate');
  const result = db
    .prepare(
      "UPDATE OR IGNORE orch_coding_budget SET candidate=?,tree=? WHERE dispatch=? AND candidate IS NULL AND failure IS NULL AND EXISTS(SELECT 1 FROM orch_dispatches WHERE id=? AND status='dispatched')",
    )
    .run(prior ? digest + ':' + dispatch : digest, tree, dispatch, dispatch);
  if (!result.changes) throw Error('NO_PROGRESS: repeated or stale candidate');
}

export function incompleteCheck(
  db: DatabaseSync,
  dispatch: string,
  category: 'infrastructure' | 'context' | 'diagnosis',
) {
  db.prepare(
    `UPDATE orch_coding_budget SET failure=? WHERE dispatch=? AND candidate IS NOT NULL AND failure IS NULL
  AND EXISTS(SELECT 1 FROM orch_dispatches WHERE id=? AND status='dispatched')`,
  ).run(category, dispatch, dispatch);
}

export function codingFailure(
  db: DatabaseSync,
  dispatch: string,
  error: string,
) {
  const row = db
    .prepare(
      'SELECT candidate,failure FROM orch_coding_budget WHERE dispatch=?',
    )
    .get(dispatch);
  if (!row) return;
  if (row.failure) return row.failure as FailureClass;
  const failure = classifyFailure(error, !!row.candidate);
  db.prepare(
    'UPDATE orch_coding_budget SET failure=? WHERE dispatch=? AND failure IS NULL',
  ).run(failure, dispatch);
  return failure;
}

export function taskLimitRequest(
  db: DatabaseSync,
  task: string,
  expected: string,
  retained?: {taskId: string; integratedTree?: string},
) {
  if (
    !/^dsp_[a-f0-9]{12}$/.test(expected) ||
    process.env.HARNESSLESS_TASK_LIMIT_DISPATCH !== expected
  )
    return false;
  const state = codingBudget(db, task);
  return !!(
    state?.reason === 'RESOURCE_LIMIT' &&
    state.remaining.workflow > 0 &&
    state.remaining[state.lane] > 0 &&
    db
      .prepare(
        `SELECT 1 FROM orch_coding_budget b JOIN orch_dispatches d ON d.id=b.dispatch AND d.task_id=b.task
         WHERE b.task=? AND b.dispatch=? AND d.status='failed' AND d.attempt_number=?
         AND d.completed_at IS NOT NULL AND d.capability_revoked_at IS NOT NULL AND d.failure_count<3
         AND b.grant_reason IS NULL AND (
           (b.failure='verification' AND b.tree IS NOT NULL AND b.candidate IS NOT NULL)
           OR (b.failure='context' AND b.tree IS NULL AND b.candidate IS NULL AND b.card=? AND EXISTS (
             SELECT 1 FROM orch_dispatches p JOIN orch_coding_budget old ON old.dispatch=p.id AND old.task=p.task_id
             WHERE p.task_id=d.task_id AND p.run_id=d.run_id AND p.status='completed'
             AND p.worktree_path=d.worktree_path AND p.assignee_handle=d.assignee_handle
             AND old.fingerprint=b.fingerprint AND old.card=b.card AND old.tree=? AND old.candidate IS NOT NULL AND old.failure IS NULL
             AND old.project=b.project AND old.workflow=b.workflow AND old.owner=b.owner
             AND NOT EXISTS (SELECT 1 FROM orch_dispatches later JOIN orch_coding_budget l ON l.dispatch=later.id
               WHERE later.task_id=d.task_id AND later.attempt_number>p.attempt_number
               AND (l.candidate IS NOT NULL OR l.tree IS NOT NULL)))))
         AND (SELECT COUNT(*) FROM orch_coding_budget WHERE task=b.task)=?
         AND NOT EXISTS (SELECT 1 FROM orch_dispatches x WHERE x.task_id=b.task AND
           (x.attempt_number>d.attempt_number OR x.status IN ('pending','dispatched')))`,
      )
      .get(
        task,
        expected,
        taskLimit,
        retained?.taskId ?? null,
        retained?.integratedTree ?? null,
        taskLimit,
      )
  );
}

export function authorizeCodingRetry(
  db: DatabaseSync,
  session: string,
  task: string,
  expected: string,
  reason: string,
  extendTaskLimit = false,
  retained?: {taskId: string; integratedTree?: string},
) {
  const state = codingBudget(db, task);
  if (
    !reason.trim() ||
    !state ||
    !(extendTaskLimit
      ? taskLimitRequest(db, task, expected, retained)
      : ['NO_PROGRESS', 'REVISION_LIMIT', 'MANUAL_DIAGNOSIS'].includes(
          state.reason ?? '',
        ))
  )
    return false;
  return (
    db
      .prepare(
        `UPDATE orch_coding_budget SET grant_reason=?,grant_detail=? WHERE dispatch=? AND task=? AND grant_reason IS NULL AND dispatch=(
 SELECT d.id FROM orch_dispatches d JOIN orch_runs r ON r.id=d.run_id WHERE d.task_id=? AND r.session_id=? AND r.status='active' ORDER BY d.attempt_number DESC LIMIT 1)
 AND EXISTS(SELECT 1 FROM orch_dispatches WHERE id=? AND status='failed')`,
      )
      .run(
        extendTaskLimit
          ? 'task_limit'
          : state.reason === 'REVISION_LIMIT'
            ? 'revision'
            : 'progress',
        reason.trim().slice(0, 512),
        expected,
        task,
        task,
        session,
        expected,
      ).changes === 1
  );
}
export function recoveryStep(
  category: string,
  error: string,
  candidate: boolean,
) {
  if (
    category === 'protocol' &&
    !candidate &&
    error.includes('INVALID_EDIT_FORMAT: Missing required CREATE entry for ')
  )
    return '编辑协议已识别缺失的新文件。逐项核对当前授权文件中标记为空的目标，补齐完整新文件，保持已有测试及只读输入不变。';
  if (
    category === 'protocol' &&
    !candidate &&
    error.startsWith('TEST_QUALITY: ')
  )
    return '按原测试契约补齐真实断言，覆盖拒绝输入、边界或异常行为，保留已有测试和断言。不得仅修改标题、注释或重发原提案。';
  if (
    category === 'verification' &&
    candidate &&
    /^(验证失败。分支|Verification failed on )/.test(error) &&
    !/超时：是|timeout true/.test(error)
  )
    return '沿用原提案和通过项，定位失败原因。仅修复授权实现或新测试草稿中已证实错误的前置条件，保留所有断言，重新执行原验证。';
  if (category === 'edit' && !candidate && /ANCHOR_MISMATCH/.test(error))
    return '重新读取当前基线，改用唯一完整锚点，保留其余内容。';
  if (
    category === 'protocol' &&
    !candidate &&
    error.includes('INVALID_EDIT_FORMAT: DRAFT_CASE ')
  )
    return '回到已保存的失败候选，按宿主指出的断言序号和用例范围逐项核对。保留每条原断言及动作顺序，只修正已证实的测试准备或时序错误。不得重发被拒提案。';
  if (
    category === 'protocol' &&
    !candidate &&
    /EMPTY_PROPOSAL|INVALID_EDIT_FORMAT/.test(error)
  )
    return '核对只读依赖，按编辑协议仅提交必要修改，缺少材料时列出路径。';
  return null;
}
