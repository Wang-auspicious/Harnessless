import type {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';

// Keep the combined handoff bounded. SQLite length/substr count Unicode code points.
const handoffChars = 48_000;
const pageChars = 2_000;
const settled = `SELECT d.id AS dispatchId, d.status, d.created_at, t.title,
  (SELECT th.id FROM chief_threads th WHERE th.dispatch_id=d.id LIMIT 1) AS threadId,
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
  ) SELECT dispatchId,threadId,status,title,totalChars,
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
