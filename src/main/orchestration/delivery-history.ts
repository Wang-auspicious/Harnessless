import {lstat, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {ForgeStore} from '../persistence/database.ts';
import {listChiefThreads} from '../bots/chief-thread-tools.ts';
import {ForgeError} from '../../shared/errors.ts';

export function listLiveDeliveries(store: ForgeStore) {
  const sources = new Map<
    string,
    {id: string; updatedAt: string; title: string}
  >();
  for (const thread of listChiefThreads(store)) {
    if (!thread.sourcePostId || sources.has(thread.sourcePostId)) continue;
    sources.set(thread.sourcePostId, {
      id: 'live-' + thread.sourcePostId,
      updatedAt: thread.updatedAt,
      title: thread.title,
    });
  }
  return [...sources.values()];
}

type PublicWorkerMessage = {
  id: string;
  at: string;
  kind: string;
  model: string;
  speaker: string;
  text: string;
};
async function readWorkerMessages(
  dataDir: string,
  threadId: string,
): Promise<PublicWorkerMessage[]> {
  if (!/^chief-[a-z0-9-]+$/i.test(threadId)) return [];
  const path = join(dataDir, 'chief-pi-sessions', threadId + '.jsonl');
  let contents: string;
  try {
    if (!(await lstat(path)).isFile()) return [];
    contents = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const lines = contents.split('\n');
  const visible: PublicWorkerMessage[] = [];
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch (error) {
      if (i === lines.length - 1) break;
      throw error;
    }
    const message = entry.message;
    if (
      entry.type !== 'message' ||
      !['user', 'assistant', 'toolResult'].includes(message?.role) ||
      !Array.isArray(message.content)
    )
      continue;
    for (const [j, block] of message.content.entries()) {
      if (!block || typeof block !== 'object') continue;
      const call = message.role === 'assistant' && block.type === 'toolCall';
      if (
        !call &&
        (block.type !== 'text' ||
          typeof block.text !== 'string' ||
          !block.text.trim())
      )
        continue;
      const speaker = call
        ? '实现工人调用 ' + block.name
        : message.role === 'toolResult'
          ? '工具返回 · ' + message.toolName
          : message.role === 'user'
            ? '实现工人 · 收到的原始委托'
            : '实现工人 · 公开答复';
      visible.push({
        id: threadId + '-pi-' + i + '-' + j,
        at: entry.timestamp,
        model: message.model ?? '',
        kind: 'agent',
        speaker,
        text: call
          ? JSON.stringify(block.arguments ?? {}, null, 2)
          : block.text,
      });
    }
  }
  return visible;
}

export async function readLiveDelivery(
  store: ForgeStore,
  source: string,
  dataDir: string,
) {
  const threads = listChiefThreads(store).filter(
    t => t.sourcePostId === source,
  );
  const first = threads[0];
  if (!first) throw new ForgeError('NOT_FOUND', '没有找到这条派工记录', 404);
  const db = store.db;
  const messageFields =
    'id,created_at AS at,author_kind AS kind,author_name AS speaker,model_label AS model,content AS text,parent_post_id AS parent';
  const root = db
    .prepare('SELECT ' + messageFields + ' FROM v4_collab_posts WHERE id=?')
    .get(source);
  if (!root) throw new ForgeError('NOT_FOUND', '派工源帖不存在', 404);
  const next = db
    .prepare(
      "SELECT created_at FROM v4_collab_posts WHERE session_id=? AND author_kind='human' AND created_at>? ORDER BY created_at LIMIT 1",
    )
    .get(first.sourceSessionId, root.at!);
  const end = next?.created_at ?? '9999';
  const messages = db
    .prepare(
      'SELECT ' +
        messageFields +
        ' FROM v4_collab_posts WHERE session_id=? AND (id=? OR parent_post_id=? OR (parent_post_id IS NULL AND created_at>=? AND created_at<?)) ORDER BY created_at,rowid',
    )
    .all(first.sourceSessionId, source, source, root.at!, end);
  const tools = db
    .prepare(
      'SELECT id,name,state,created_at AS at,result_json FROM v4_chief_tool_calls WHERE post_id=? ORDER BY rowid',
    )
    .all(source)
    .map(({result_json, ...r}) => ({
      ...r,
      result: JSON.parse(String(result_json ?? 'null')),
    }));
  const sessionCounts = new Map<string, number>();
  for (const t of threads) {
    sessionCounts.set(t.sessionId, (sessionCounts.get(t.sessionId) ?? 0) + 1);
  }
  const projects = await Promise.all(
    threads.map(async (t, idx) => {
      const events = db
        .prepare(
          'SELECT id,kind,created_at AS at,data_json FROM chief_thread_events WHERE thread_id=? ORDER BY id',
        )
        .all(t.id)
        .map(({data_json, ...r}) => ({
          ...r,
          data: JSON.parse(String(data_json)),
        }));
      const ids = events
        .filter(e => e.data.workerId)
        .map(e => String(e.data.workerId));
      const receipts = [...new Set(ids)].flatMap(id => {
        const row = db
          .prepare(
            'SELECT receipt_json,artifact_json FROM v4_scoped_edit_receipts WHERE thread_id=?',
          )
          .get(id);
        if (!row) return [];
        const receipt = JSON.parse(String(row.receipt_json));
        return [
          {
            worker: id,
            edits: receipt.edits,
            artifact: JSON.parse(String(row.artifact_json ?? 'null')),
          },
        ];
      });
      const documents = db
        .prepare(
          'SELECT id,title,kind,author_name AS author,created_at AS at,content_markdown AS text FROM v4_notes WHERE session_id=? AND created_at>=? AND created_at<? ORDER BY created_at',
        )
        .all(t.sessionId, root.at!, end);
      const meetings = db
        .prepare(
          'SELECT id,title,status,created_at AS at FROM v4_meetings WHERE session_id=? AND created_at>=? AND created_at<? ORDER BY created_at',
        )
        .all(t.sessionId, root.at!, end)
        .map(m => ({
          ...m,
          turns: db
            .prepare(
              'SELECT id,created_at AS at,speaker_name AS speaker,model_label AS model,kind,content AS text FROM v4_meeting_turns WHERE meeting_id=? ORDER BY seq',
            )
            .all(m.id!),
        }));
      const boards = db
        .prepare(
          'SELECT id,title,summary,created_at AS at,template,updated_at AS updatedAt,elements_json,embedded_entities_json,excalidraw_json AS scene FROM v4_whiteboards WHERE session_id=? AND created_at>=? AND created_at<? ORDER BY created_at',
        )
        .all(t.sessionId, root.at!, end)
        .map(({elements_json, embedded_entities_json, ...b}) => ({
          ...b,
          elements: JSON.parse(String(elements_json)),
          entities: JSON.parse(String(embedded_entities_json)),
        }));
      const sessionTitle =
        store.v4.getSession(t.sessionId)?.title?.trim() ?? '';
      const sharedSession = (sessionCounts.get(t.sessionId) ?? 0) > 1;
      const cleanName = sharedSession
        ? t.title?.trim() || `${sessionTitle || '线程'} #${idx + 1}`
        : sessionTitle || t.title?.trim() || `线程 #${idx + 1}`;
      return {
        id: t.id,
        name: cleanName,
        goal: t.goal,
        base: t.baseCommit,
        events,
        messages: [
          ...db
            .prepare(
              'SELECT ' +
                messageFields +
                ' FROM v4_collab_posts WHERE session_id=? AND created_at>=? AND created_at<? ORDER BY created_at,rowid',
            )
            .all(t.sessionId, root.at!, end),
          ...(await readWorkerMessages(dataDir, t.id)),
        ],
        receipts,
        documents,
        meetings,
        boards,
        evidence: {},
        diff: '',
        log: '',
      };
    }),
  );
  return {
    source,
    start: root.at,
    end: null,
    live: true,
    messages,
    tools,
    projects,
  };
}
