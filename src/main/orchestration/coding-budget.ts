import type {TestExtension} from '../../shared/quality-acceptance.ts';
import type {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';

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
  if (/NO_PROGRESS|ANCHOR_MISMATCH/.test(error) && !verified) return 'edit';
  if (verified) return 'verification';
  if (error.startsWith('TEST_QUALITY: ')) return 'protocol';
  if (/NO_CHANGE_NEEDED/.test(error)) return 'edit';
  if (
    /MISSING_CONTEXT|MISSING_SOURCE_FILE|SOURCE_LIMIT|128,000|PNG_CONTEXT/.test(
      error,
    )
  )
    return 'context';
  if (/原仓库基线相同|提案没有修改/.test(error)) return 'edit';
  if (/EMPTY_PROPOSAL|INVALID_EDIT_FORMAT|OUTPUT_TRUNCATED/.test(error))
    return 'protocol';
  if (/ECONNRESET|ETIMEDOUT|EAI_AGAIN|spawn .*ENOENT/.test(error))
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
export const taskLimit = 10;
export function budgetState(rows: Attempt[], total: number) {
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
  const extra = rows.filter(r => r.grant_reason === 'revision').length;
  const remaining = {
    initial: Number(!candidates),
    business: 3,
    acceptance: 2,
    context: Math.max(0, 2 - failures('context')),
    infrastructure: Math.max(0, 2 - failures('infrastructure')),
    task: Math.max(0, taskLimit - rows.length),
    workflow: Math.max(0, 80 - total),
  };
  const additions = revisions.filter(
    r => r.grant_reason === 'test_append',
  ).length;
  remaining[lane] = Math.max(
    0,
    remaining[lane] + extra - Math.max(0, candidates - additions - 1),
  );
  if (
    rows.length === taskLimit &&
    last?.status === 'failed' &&
    ((last.grant_reason === 'task_limit' &&
      last.failure === 'verification' &&
      last.candidate) ||
      (last.grant_reason === 'replay' &&
        last.failure === 'blocked' &&
        !last.candidate)) &&
    remaining[lane] > 0
  )
    remaining.task = 1;
  const repeated =
    last?.failure &&
    ['protocol', 'edit', 'context', 'diagnosis'].includes(last.failure) &&
    rows.at(-2)?.failure === last.failure;
  const stalled =
    rows.length >= 3 &&
    rows
      .slice(-3)
      .every(
        r =>
          r.status === 'failed' &&
          !r.candidate &&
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
export function codingBudget(db: DatabaseSync, task: string) {
  const rows = attempts(db, task);
  if (!rows.length) return;
  const total = Number(
    db
      .prepare(
        'SELECT count(*) n FROM orch_coding_budget WHERE (project,workflow)=(SELECT project,workflow FROM orch_coding_budget WHERE task=? LIMIT 1)',
      )
      .get(task)?.n,
  );
  return budgetState(rows, total);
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
  append?: TestAppend,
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
  if (append) {
    if (
      !(append instanceof TestAppend) ||
      limit?.reason !== 'REVISION_LIMIT' ||
      !limit.remaining.task ||
      !limit.remaining.workflow ||
      task !== append.scope.taskId ||
      key.lane !== 'business' ||
      !db
        .prepare(
          `SELECT 1 FROM orch_dispatches d
          JOIN orch_dispatches p ON p.id=d.retry_of_dispatch_id AND p.run_id=d.run_id AND p.task_id=d.task_id AND p.status='completed'
          JOIN orch_runs r ON r.id=d.run_id AND r.status='active'
          JOIN orch_verification_budget v ON v.session=r.session_id AND v.workflow=? AND v.stage='review'
          JOIN orch_dispatches a ON a.id=v.dispatch AND a.task_id=v.task AND a.status='failed'
          WHERE d.id=? AND d.task_id=? AND d.attempt_number=? AND d.status='dispatched' AND p.id=?
           AND p.provider_key=d.provider_key AND p.assignee_handle=d.assignee_handle AND p.worktree_path=d.worktree_path
           AND v.dispatch=? AND v.grant_reason='test_append' AND v.evidence=? AND v.revision=?
           AND json_extract(v.grant_detail,'$.extension.dispatchId')=p.id AND json_extract(v.grant_detail,'$.extension.taskId')=d.task_id
           AND NOT EXISTS(SELECT 1 FROM orch_coding_budget other WHERE other.grant_reason='test_append' AND other.grant_detail=v.dispatch)`,
        )
        .get(
          key.workflow,
          dispatch,
          task,
          attempt,
          append.scope.dispatchId,
          append.scope.reviewDispatch,
          append.scope.evidenceId,
          append.scope.revision,
        )
    )
      throw Error('Invalid test-only recovery');
  } else if (limit?.reason) throw Error(JSON.stringify(limit));
  if (
    attempt > taskLimit &&
    (attempt !== taskLimit + 1 ||
      !db
        .prepare(
          `SELECT 1 FROM orch_dispatches d
           JOIN orch_dispatches p ON p.id=d.retry_of_dispatch_id AND p.task_id=d.task_id AND p.run_id=d.run_id
           JOIN orch_coding_budget b ON b.task=p.task_id AND b.dispatch=p.id
           WHERE d.id=? AND d.task_id=? AND p.attempt_number=? AND p.status='failed'
           AND p.worktree_path=d.worktree_path AND p.assignee_handle=d.assignee_handle
           AND ((b.grant_reason='task_limit' AND b.failure='verification') OR
             (b.grant_reason='replay' AND b.failure='blocked' AND b.candidate IS NULL AND d.status='dispatched'
              AND p.provider_key=d.provider_key AND json_valid(b.grant_detail)
              AND EXISTS (SELECT 1 FROM orch_coding_budget s WHERE s.task=b.task AND s.dispatch=p.retry_of_dispatch_id
                AND s.failure='verification' AND s.dispatch=json_extract(b.grant_detail,'$.source')
                AND s.tree=json_extract(b.grant_detail,'$.tree'))))`,
        )
        .get(dispatch, task, taskLimit))
  )
    throw Error('RESOURCE_LIMIT');
  if (
    Number(
      db
        .prepare(
          'SELECT count(*) n FROM orch_coding_budget WHERE project=? AND workflow=?',
        )
        .get(key.repo, key.workflow)?.n,
    ) >= 80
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
    append ? 'test_append' : null,
    append?.scope.reviewDispatch ?? null,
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
      JOIN orch_coding_budget s ON s.dispatch=p.retry_of_dispatch_id AND s.task=d.task_id
      WHERE d.id=? AND d.attempt_number=? AND d.status='dispatched'`,
    )
    .get(dispatch, taskLimit + 1);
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
         AND b.failure='verification' AND b.tree IS NOT NULL AND b.candidate IS NOT NULL AND b.grant_reason IS NULL
         AND (SELECT COUNT(*) FROM orch_coding_budget WHERE task=b.task)=?
         AND NOT EXISTS (SELECT 1 FROM orch_dispatches x WHERE x.task_id=b.task AND
           (x.attempt_number>d.attempt_number OR x.status IN ('pending','dispatched')))`,
      )
      .get(task, expected, taskLimit, taskLimit)
  );
}

export function authorizeCodingRetry(
  db: DatabaseSync,
  session: string,
  task: string,
  expected: string,
  reason: string,
  extendTaskLimit = false,
) {
  const state = codingBudget(db, task);
  if (
    !reason.trim() ||
    !state ||
    !(extendTaskLimit
      ? taskLimitRequest(db, task, expected)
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
