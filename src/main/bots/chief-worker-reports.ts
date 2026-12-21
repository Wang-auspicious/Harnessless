import type {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';

// Keep the combined handoff bounded. SQLite length/substr count Unicode code points.
const handoffChars = 48_000;
const pageChars = 2_000;
const settled = `SELECT d.id AS dispatchId, d.status, d.created_at, d.assignee_handle AS assignee, t.title,
  (SELECT th.id FROM chief_threads th WHERE th.dispatch_id=d.id LIMIT 1) AS threadId,
  CASE WHEN d.status='failed' AND json_valid(d.last_failure)
    AND NOT EXISTS (SELECT 1 FROM orch_dispatches newer WHERE newer.task_id=d.task_id AND newer.rowid>d.rowid)
    THEN substr(coalesce(json_extract(d.last_failure,'$.supervisionAudit.escalationSummary'),
                        json_extract(d.last_failure,'$.supervisionAudit.autoFollowUpPrompt')),1,1200) END AS followUp,
  CASE WHEN d.status='failed' AND json_valid(d.last_failure)
    AND NOT EXISTS (SELECT 1 FROM orch_dispatches newer WHERE newer.task_id=d.task_id AND newer.rowid>d.rowid)
    THEN json_extract(d.last_failure,'$.supervisionAudit.canAutoContinue') END AS canAutoContinue,
  CASE WHEN d.status='completed' THEN coalesce(json_extract(t.result_json,'$.body'),'')
       WHEN json_valid(d.last_failure) THEN coalesce(json_extract(d.last_failure,'$.body'),d.last_failure)
       ELSE coalesce(d.last_failure,'') END AS body
  FROM orch_chief_batches b JOIN orch_dispatches d ON d.run_id=b.run_id
  JOIN orch_tasks t ON t.id=d.task_id WHERE b.post_id=? AND b.phase='resuming'
  AND d.status NOT IN ('pending','dispatched')`;

// A dispatch notice acknowledges the receipts of that attempt, except on interruption.
function consumedDispatches(turn: 'b.post_id' | '?') {
  return `SELECT json_extract(j.payload_json,'$.report.dispatchId')
    FROM session_journal_entries j
    WHERE j.turn_id=${turn} AND j.kind='child_result' AND j.status='completed'
      AND j.superseded_by_attempt_id IS NULL AND json_valid(j.payload_json)
      AND json_extract(j.payload_json,'$.report.dispatchId') IS NOT NULL
      AND j.attempt_id IN (
        SELECT attempt_id FROM session_journal_entries WHERE turn_id=${turn}
        AND kind IN ('dispatch_notice','turn_error','turn_interrupted')
        GROUP BY attempt_id HAVING max(kind='dispatch_notice' AND status='completed')=1
          AND max(kind IN ('turn_error','turn_interrupted'))=0
      )`;
}

export const hasNewWorkerReport = `EXISTS (
  SELECT d.id FROM orch_dispatches d WHERE d.run_id=b.run_id
  AND d.status NOT IN ('pending','dispatched')
  EXCEPT ${consumedDispatches('b.post_id')}
)`;

export function activeChiefAssignments(db: DatabaseSync, sessionId: string) {
  return db
    .prepare(
      `SELECT d.id AS dispatchId, d.assignee_handle AS assignee, t.id AS taskId, substr(t.spec,1,600) AS goal
       FROM orch_runs r JOIN orch_dispatches d ON d.run_id=r.id
       JOIN orch_tasks t ON t.id=d.task_id JOIN orch_chief_batches b ON b.run_id=r.id
       WHERE r.session_id=? AND d.status IN ('pending','dispatched') AND b.phase!='finished'
       ORDER BY d.created_at, d.id`,
    )
    .all(sessionId) as Array<{
    dispatchId: string;
    assignee: string;
    taskId: string;
    goal: string;
  }>;
}

export function batchFindings(
  db: DatabaseSync,
  sessionId: string,
  key: string,
  code: string,
) {
  const rows = db
    .prepare(
      `SELECT d.assignee_handle, json_extract(t.result_json,'$.body') AS body
       FROM orch_runs r JOIN orch_tasks t ON t.run_id=r.id
       JOIN orch_dispatches d ON d.task_id=t.id AND d.run_id=r.id
       WHERE r.session_id=? AND instr(t.spec,?)>0 AND d.status='completed'
       AND d.assignee_handle IN ('bot:architect-lead','bot:pm-analyst','bot:independent-critic')
       AND json_valid(t.result_json) ORDER BY d.created_at DESC LIMIT 3`,
    )
    .all(sessionId, '[batch-review ' + key + ']');
  return rows.flatMap(row => {
    const finding = String(row.body ?? '')
      .split('\n')
      .find(l => l.startsWith('BATCH_FIX ' + code + ' | '));
    return finding
      ? [{source: row.assignee_handle, evidence: finding.slice(0, 650)}]
      : [];
  });
}

export function loadChiefWorkerReports(
  db: DatabaseSync,
  postId: string,
  turnId?: string,
) {
  const unseen = turnId
    ? 'AND d.id NOT IN (' + consumedDispatches('?') + ')'
    : '';
  return db
    .prepare(
      `WITH settled AS (${settled} ${unseen}), sizes AS (
    SELECT *, length(body) AS totalChars, sum(length(body)) OVER () AS total,
      count(*) OVER () AS members FROM settled
  ), limits AS (
    SELECT *, CASE WHEN total<=? THEN totalChars ELSE min(totalChars,?/members) END AS chars FROM sizes
  ) SELECT dispatchId,threadId,status,assignee,title,totalChars,followUp,canAutoContinue,
      CASE WHEN chars<totalChars THEN chars END AS nextOffset,substr(body,1,chars) AS result
    FROM limits ORDER BY created_at,dispatchId`,
    )
    .all(
      postId,
      ...(turnId ? [turnId, turnId] : []),
      handoffChars,
      handoffChars,
    );
}

export function searchDeliveredReports(
  db: DatabaseSync,
  sessionId: string,
  channelId: string,
  query: string,
  limit: number,
) {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  // Return only what was delivered to this conversation. Live pagination stays post-bound.
  return db
    .prepare(
      `WITH delivered AS (
    SELECT seq, created_at, json_extract(payload_json,'$.report') AS report
    FROM session_journal_entries
    WHERE session_id=? AND channel_id=? AND kind='child_result'
      AND status='completed' AND superseded_by_attempt_id IS NULL
      AND json_valid(payload_json) AND json_extract(payload_json,'$.kind')='worker_report'
  ), hits AS (
    SELECT seq, created_at, json_extract(report,'$.dispatchId') AS dispatchId,
      json_extract(report,'$.assignee') AS assignee, json_extract(report,'$.title') AS title,
      json_extract(report,'$.result') AS body, json_extract(report,'$.totalChars') AS totalChars
    FROM delivered WHERE json_extract(report,'$.status')='completed'
  )
  SELECT dispatchId,assignee,title,created_at AS deliveredAt,totalChars,
    substr(body, max(1,instr(lower(body),?)-500), ?) AS excerpt
  FROM hits WHERE instr(lower(dispatchId),?) OR instr(lower(title),?) OR instr(lower(body),?)
  ORDER BY seq DESC LIMIT ?`,
    )
    .all(
      sessionId,
      channelId,
      term,
      pageChars,
      term,
      term,
      term,
      Math.min(limit, 4),
    );
}

export function readChiefWorkerReport(
  db: DatabaseSync,
  postId: string,
  dispatchId: string,
  offset: number,
) {
  const page = db
    .prepare(
      `WITH report AS (${settled} AND d.id=?)
    SELECT dispatchId,length(body) AS totalChars,
      CASE WHEN ?+?<length(body) THEN ?+? END AS nextOffset,substr(body,?+1,?) AS result
    FROM report WHERE ?<=length(body)`,
    )
    .get(
      postId,
      dispatchId,
      offset,
      pageChars,
      offset,
      pageChars,
      offset,
      pageChars,
      offset,
    );
  if (!page)
    throw new ForgeError(
      'NOT_FOUND',
      '当前来源消息没有这段已结算的回执。恢复原工程线程时请用 thread_inspect_trace 核对已知 threadId，不要反复请求其他消息的回执。',
      404,
    );
  return page;
}

export interface ChiefWorkerEscalation {
  readonly messageId: string;
  readonly dispatchId: string | null;
  readonly threadId: string | null;
  readonly botId: string | null;
  readonly subject: string;
  readonly error: string;
  readonly approvalId?: string;
  readonly createdAt: string;
}

export function loadChiefWorkerEscalations(
  db: DatabaseSync,
  runId: string,
): {
  readonly escalations: readonly ChiefWorkerEscalation[];
  readonly inFlightWorkers: number;
} {
  const rows = db
    .prepare(
      `SELECT id, thread_id, subject, body, payload_json, created_at
       FROM orch_messages
       WHERE run_id=? AND type='escalation' AND priority='high' AND delivered_at IS NULL
       ORDER BY created_at ASC, id ASC
       LIMIT 12`,
    )
    .all(runId) as Record<string, unknown>[];

  const escalations: ChiefWorkerEscalation[] = rows.map(row => {
    let payload: Record<string, unknown> = {};
    if (typeof row.payload_json === 'string' && row.payload_json.trim()) {
      try {
        const parsed = JSON.parse(row.payload_json);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        // Ignore malformed JSON payload.
      }
    }
    const approval =
      typeof payload.approvalId === 'string' &&
      typeof payload.dispatchId === 'string'
        ? db
            .prepare(
              `SELECT approval_id FROM v4_command_approvals
          WHERE approval_id=? AND worker_dispatch_id=? AND thread_id=?`,
            )
            .get(payload.approvalId, payload.dispatchId, String(row.thread_id))
        : undefined;
    return {
      messageId: String(row.id),
      approvalId: approval ? String(approval.approval_id) : undefined,
      dispatchId:
        typeof payload.dispatchId === 'string' ? payload.dispatchId : null,
      threadId:
        typeof row.thread_id === 'string' && row.thread_id
          ? row.thread_id
          : typeof payload.threadId === 'string'
            ? payload.threadId
            : null,
      botId: typeof payload.botId === 'string' ? payload.botId : null,
      subject: String(row.subject ?? ''),
      error: String(row.body ?? '').slice(0, 800),
      createdAt: String(row.created_at ?? ''),
    };
  });

  const inFlightRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM orch_dispatches
       WHERE run_id=? AND status IN ('pending','dispatched')`,
    )
    .get(runId) as {cnt?: number} | undefined;

  return {
    escalations,
    inFlightWorkers: Number(inFlightRow?.cnt ?? 0),
  };
}

export function markEscalationsDelivered(
  db: DatabaseSync,
  messageIds: readonly string[],
  at = new Date().toISOString(),
): void {
  if (messageIds.length === 0) return;
  const stmt = db.prepare(
    'UPDATE orch_messages SET read=1, delivered_at=COALESCE(delivered_at, ?) WHERE id=?',
  );
  for (const id of messageIds) {
    stmt.run(at, id);
  }
}
