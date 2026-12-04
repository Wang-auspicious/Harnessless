import {randomUUID} from 'node:crypto';
import type {ForgeStore} from '../persistence/database.ts';
import type {MasterAgentEngine} from '../bots/master-agent.ts';
import {ForgeError} from '../../shared/errors.ts';
function ensure(store: ForgeStore) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS chief_checkpoint_memory_sources(
    id TEXT PRIMARY KEY,thread_id TEXT NOT NULL,checkpoint_event_id INTEGER NOT NULL,checkpoint_id TEXT NOT NULL,
    commit_sha TEXT NOT NULL,bot_id TEXT NOT NULL,document_id TEXT NOT NULL,memory_date TEXT NOT NULL,
    retracted_at TEXT,rollback_event_id INTEGER,files_updated INTEGER NOT NULL DEFAULT 0)`);
}
export function checkpointMemorySource(
  store: ForgeStore,
  threadId: string,
  checkpointId: string,
) {
  const rows = store.db
    .prepare(
      "SELECT id,kind,data_json FROM chief_thread_events WHERE thread_id=? AND kind IN ('checkpoint','rollback') ORDER BY id",
    )
    .all(threadId);
  const active: {id: number; name: string; commit: string}[] = [];
  for (const row of rows) {
    const data = JSON.parse(String(row.data_json));
    if (row.kind === 'checkpoint')
      active.push({
        id: Number(row.id),
        name: String(data.nodeId),
        commit: String(data.commitSha),
      });
    else {
      const at = active.findIndex(n => n.name === data.nodeId);
      if (at >= 0) active.splice(at + 1);
    }
  }
  const target = active.find(n => n.name === checkpointId);
  if (!target)
    throw new ForgeError(
      'CONFLICT',
      '无法将记忆绑定到已封板且仍有效的检查点。',
      409,
    );
  return target;
}
export function recordCheckpointMemory(
  store: ForgeStore,
  master: MasterAgentEngine,
  thread: {id: string; sessionId: string; repoId: string},
  botId: string,
  checkpointId: string,
  title: string,
  summary: string,
) {
  ensure(store);
  const anchor = checkpointMemorySource(store, thread.id, checkpointId);
  const session = store.v4.getSessionOrThrow(thread.sessionId);
  if (!master.checkpointHindsight)
    throw new ForgeError('ADAPTER_UNAVAILABLE', 'Hindsight 未就绪。', 503);
  const id = randomUUID(),
    date = new Date().toISOString().slice(0, 10);
  const marker = '<!-- chief-active:' + id + ' -->';
  const document = store.atomic(() => {
    const doc = master.checkpointHindsight!.retain({
      hubId: session.hubId,
      repoId: thread.repoId,
      sourceType: 'chief_checkpoint',
      executionMode: 'live',
      rawText: title + '\n' + summary + '\nreceipt ' + id,
      metadata: {
        receiptId: id,
        threadId: thread.id,
        checkpointEvent: anchor.id,
        commitSha: anchor.commit,
      },
      structuredFacts: [
        {
          kind: 'experience',
          subjectKey: 'checkpoint-memory:' + id,
          claim: summary,
        },
      ],
    });
    store.db
      .prepare(
        'INSERT INTO chief_checkpoint_memory_sources(id,thread_id,checkpoint_event_id,checkpoint_id,commit_sha,bot_id,document_id,memory_date) VALUES (?,?,?,?,?,?,?,?)',
      )
      .run(
        id,
        thread.id,
        anchor.id,
        anchor.name,
        anchor.commit,
        botId,
        doc.documentId,
        date,
      );
    return doc;
  });
  const line = (title + ' — ' + summary)
    .replace(/[\r\n]+/g, ' ')
    .replaceAll('<!--', '‹!--');
  master.botWorkspaces.appendDailyMemory(botId, line + ' ' + marker, date);
  return {id, marker, documentId: document.documentId, checkpointId};
}
export function retractCheckpointMemories(
  store: ForgeStore,
  master: MasterAgentEngine,
  threadId: string,
  _targetId: string,
  rollbackId: number,
) {
  ensure(store);
  return replayCheckpointRetractions(store, master, threadId, rollbackId);
}
export function replayCheckpointRetractions(
  store: ForgeStore,
  master: MasterAgentEngine,
  threadId?: string,
  onlyRollbackId?: number,
) {
  ensure(store);
  const candidates = store.db
    .prepare(
      `SELECT id,document_id,thread_id,checkpoint_event_id FROM chief_checkpoint_memory_sources WHERE retracted_at IS NULL ${threadId ? 'AND thread_id=?' : ''}`,
    )
    .all(...(threadId ? [threadId] : []));
  const streams = new Map<string, Map<number, {id: number; time: string}>>();
  for (const id of new Set(candidates.map(c => String(c.thread_id)))) {
    const retired = new Map<number, {id: number; time: string}>();
    const active: {id: number; name: string}[] = [];
    const events = store.db
      .prepare(
        "SELECT id,kind,data_json,created_at FROM chief_thread_events WHERE thread_id=? AND kind IN ('checkpoint','rollback') ORDER BY id",
      )
      .all(id);
    for (const event of events) {
      const payload = JSON.parse(String(event.data_json));
      if (event.kind === 'checkpoint')
        active.push({id: Number(event.id), name: String(payload.nodeId)});
      else {
        const i = active.findIndex(c => c.name === payload.nodeId);
        if (i < 0) continue;
        for (const lost of active.splice(i + 1))
          retired.set(lost.id, {
            id: Number(event.id),
            time: String(event.created_at),
          });
      }
    }
    streams.set(id, retired);
  }
  store.atomic(() => {
    for (const source of candidates) {
      const rollback = streams
        .get(String(source.thread_id))
        ?.get(Number(source.checkpoint_event_id));
      if (
        !rollback ||
        (onlyRollbackId !== undefined && rollback.id !== onlyRollbackId)
      )
        continue;
      if (!master.checkpointHindsight)
        throw new ForgeError('ADAPTER_UNAVAILABLE', 'Hindsight 未就绪。', 503);
      master.checkpointHindsight.retractCheckpointDocument(
        String(source.document_id),
        String(source.id),
        rollback.time,
      );
      store.db
        .prepare(
          'UPDATE chief_checkpoint_memory_sources SET retracted_at=?,rollback_event_id=? WHERE id=?',
        )
        .run(rollback.time, rollback.id, String(source.id));
    }
  });
  const pending = store.db
    .prepare(
      `SELECT id,bot_id,memory_date,rollback_event_id FROM chief_checkpoint_memory_sources WHERE retracted_at IS NOT NULL AND files_updated=0 ${threadId ? 'AND thread_id=?' : ''}`,
    )
    .all(...(threadId ? [threadId] : []));
  for (const row of pending) {
    master.botWorkspaces.retractCheckpointMemory(
      String(row.bot_id),
      String(row.memory_date),
      String(row.id),
      Number(row.rollback_event_id),
    );
    store.db
      .prepare(
        'UPDATE chief_checkpoint_memory_sources SET files_updated=1 WHERE id=?',
      )
      .run(String(row.id));
  }
  return pending.length;
}
