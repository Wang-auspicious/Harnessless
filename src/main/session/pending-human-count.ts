import type {ForgeRuntime} from '../daemon/runtime.ts';
import type {DatabaseSync} from 'node:sqlite';
import {liveNativePromptIds} from '../providers/native-provider-prompts.ts';

export async function pendingAcceptanceCount(runtime: ForgeRuntime) {
  const candidates = runtime.store.db
    .prepare(
      `SELECT t.id,r.session_id FROM orch_tasks t JOIN orch_runs r ON r.id=t.run_id
 JOIN orch_task_quality q ON q.task_id=t.id
 JOIN orch_quality_attempts a ON a.rowid=(SELECT max(rowid) FROM orch_quality_attempts WHERE task_id=t.id)
 WHERE t.status='completed' AND json_extract(q.binding_json,'$.stage')='system'
 AND a.decision='PASS' AND NOT EXISTS(SELECT 1 FROM orch_quality_decisions WHERE evidence_id=a.id)
 AND NOT EXISTS(SELECT 1 FROM v4_removed_conversations WHERE session_id=r.session_id)`,
    )
    .all();
  let n = runtime.master.runAcceptance.pendingRecoveries({all: true}).length;
  for (const task of candidates) {
    const card = await runtime.master.runAcceptance
      .card(String(task.session_id), String(task.id))
      .catch(() => null);
    if (card?.status === 'REVIEW_REQUIRED') n++;
  }
  return n;
}

export function pendingHumanCount(db: DatabaseSync) {
  const row = db
    .prepare(
      `SELECT
    (SELECT count(*) FROM v4_command_approvals a
      JOIN v4_master_sessions s ON s.id=a.session_id
      WHERE a.status='pending' AND NOT EXISTS(SELECT 1 FROM v4_removed_conversations c WHERE c.session_id=a.session_id)
      AND NOT EXISTS(SELECT 1 FROM v4_rewound_posts r WHERE r.post_id=a.source_post_id)
      AND (a.expires_at IS NULL OR a.expires_at > ?))
    + (SELECT count(*) FROM session_journal_entries j
      WHERE j.kind='decision_prompt' AND j.status='pending'
      AND j.superseded_by_attempt_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM v4_removed_conversations c WHERE c.session_id=j.session_id)
      AND NOT EXISTS(SELECT 1 FROM session_turns t WHERE t.turn_id=j.turn_id AND t.state IN ('interrupted','failed'))
      AND EXISTS (SELECT 1 FROM v4_master_sessions s WHERE s.id=j.session_id))
    + (SELECT count(DISTINCT entity_id) FROM v4_visible_inbox_items i
      WHERE entity_type='decision' AND resolved=0
      AND NOT EXISTS(SELECT 1 FROM v4_removed_conversations c WHERE c.session_id=i.session_id)
      AND NOT EXISTS(SELECT 1 FROM v4_decision_items d WHERE d.id=i.entity_id AND d.status!='open')
      AND NOT EXISTS(SELECT 1 FROM session_journal_entries j WHERE j.entry_id=i.entity_id AND j.kind='decision_prompt')
      AND EXISTS (SELECT 1 FROM v4_master_sessions s WHERE s.id=i.session_id))
    AS total`,
    )
    .get(new Date().toISOString());
  return Number(row?.total ?? 0) + liveNativePromptIds().length;
}
