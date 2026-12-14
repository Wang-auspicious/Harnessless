import type {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';

// Keep the combined handoff bounded. SQLite length/substr count Unicode code points.
const handoffChars = 48_000;
const pageChars = 2_000;
const settled = `SELECT d.id AS dispatchId, d.status, d.created_at, t.title,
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

export function loadChiefWorkerReports(db: DatabaseSync, postId: string) {
  return db
    .prepare(
      `WITH settled AS (${settled}), sizes AS (
    SELECT *, length(body) AS totalChars, sum(length(body)) OVER () AS total,
      count(*) OVER () AS members FROM settled
  ), limits AS (
    SELECT *, CASE WHEN total<=? THEN totalChars ELSE min(totalChars,?/members) END AS chars FROM sizes
  ) SELECT dispatchId,threadId,status,title,totalChars,followUp,canAutoContinue,
      CASE WHEN chars<totalChars THEN chars END AS nextOffset,substr(body,1,chars) AS result
    FROM limits ORDER BY created_at,dispatchId`,
    )
    .all(postId, handoffChars, handoffChars);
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
      '当前来源消息没有这段已结算的回执。',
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
