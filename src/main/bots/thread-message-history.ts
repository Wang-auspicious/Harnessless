import {randomUUID} from 'node:crypto';
import {ForgeError} from '../../shared/errors.ts';
import {threadMessage} from '../../shared/thread-conversation.ts';
import type {
  PostAttachment,
  UnifiedThreadEventItem,
} from '../../shared/v4-types.ts';
import {forkConversation} from './channel-history.ts';
import {
  planAttachment,
  readProviderPlan,
} from '../orchestration/conversation-plan.ts';
import type {MasterAgentEngine} from './master-agent.ts';
import {getUnifiedThreadEvents} from './thread-projection.ts';

export function changeThreadMessageHistory(
  master: MasterAgentEngine,
  input: {
    threadId: string;
    sessionId: string;
    anchor: string;
    action: 'rewind' | 'fork';
    expectedLastPostId?: string;
    requestId?: string;
  },
) {
  const store = master.getStore(),
    db = store.db;
  const {sessionId, threadId, anchor, action} = input;
  return store.atomic(() => {
    const stream = getUnifiedThreadEvents(store, master, threadId);
    if (stream && stream.thread.sessionId !== sessionId)
      throw new ForgeError(
        'NOT_FOUND',
        'Thread belongs to a different workspace.',
        404,
      );
    const posts = master.collab.listPosts(sessionId);
    const rootId = stream?.thread.rootPostId ?? threadId;
    const root = posts.find(p => p.id === rootId);
    if (!stream && !root)
      throw new ForgeError('NOT_FOUND', 'Unknown conversation thread.', 404);
    const byId = new Map(
      posts
        .filter(p => p.id === rootId || p.parentPostId === rootId)
        .map(p => [p.id, p]),
    );
    const channelId =
      root?.channelId ?? master.collab.getPrimaryChannelId(sessionId);
    const events: UnifiedThreadEventItem[] =
      stream?.events ??
      Array.from(byId.values())
        .filter(p => !p.hiddenInThread)
        .map(p => ({
          id: p.id,
          threadId,
          kind: p.authorKind === 'human' ? 'user_message' : 'assistant-message',
          summary: p.content,
          data: {text: p.content},
          createdAt: p.createdAt,
        }));
    const index = events.findIndex(e => String(e.id) === anchor);
    const message = index >= 0 ? threadMessage(events[index]!) : null;
    if (!message)
      throw new ForgeError(
        'NOT_FOUND',
        'This message is no longer visible in the thread.',
        404,
      );
    const sourceKey = threadId + '/' + anchor;
    if (action === 'fork') {
      if (input.requestId) {
        const receipt = db
          .prepare(
            'SELECT * FROM v4_conversation_forks WHERE source_session_id=? AND request_id=?',
          )
          .get(sessionId, input.requestId);
        if (receipt) {
          if (receipt.source_post_id !== sourceKey)
            throw new ForgeError('CONFLICT', 'Fork target changed.', 409);
          return {
            sessionId: String(receipt.session_id),
            channelId: String(receipt.channel_id),
            draft: '',
          };
        }
      }
      return forkConversation(
        store,
        {sessionId, channelId, postId: sourceKey, requestId: input.requestId},
        (dest, ch) => {
          const insert =
            db.prepare(`INSERT INTO v4_collab_posts(id,session_id,channel_id,author_id,author_name,author_kind,author_avatar,
          author_color,model_label,content,attachments_json,mentions_json,reactions_json,thread_status,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,'[]','[]','open',?,?)`);
          // Project the selected thread only. Copies are conversation records, never executable jobs.
          const put = (
            ev: UnifiedThreadEventItem,
            content: string,
            human: boolean,
            attachments: readonly PostAttachment[],
          ) => {
            const p = byId.get(String(ev.id));
            insert.run(
              randomUUID(),
              dest,
              ch,
              human
                ? 'human'
                : (p?.authorId ?? stream?.thread.botId ?? 'agent-coordinator'),
              human
                ? 'You'
                : (p?.authorName ?? stream?.thread.botName ?? 'Bot'),
              human ? 'human' : 'agent',
              human
                ? 'human'
                : (p?.authorAvatar ?? stream?.thread.vendorBrand ?? 'master'),
              p?.authorColor ?? '#141413',
              human
                ? 'Human Lead'
                : (p?.modelLabel ?? stream?.thread.modelLabel ?? ''),
              content,
              JSON.stringify(attachments),
              ev.createdAt,
              ev.createdAt,
            );
          };
          const prefix: UnifiedThreadEventItem[] = [];
          const planSlots = new Map<string, number>();
          let turn = threadId;
          for (const event of events.slice(0, index + 1)) {
            if (threadMessage(event)?.authorKind === 'human')
              turn = String(event.id);
            if (event.kind === 'plan-updated') {
              const key = String(
                event.data.postId ?? turn + ':' + (event.data.workerId ?? ''),
              );
              const slot = planSlots.get(key);
              if (slot !== undefined) {
                prefix[slot] = {...event, createdAt: prefix[slot]!.createdAt};
                continue;
              }
              planSlots.set(key, prefix.length);
            }
            prefix.push(event);
          }
          for (const ev of prefix) {
            const msg = threadMessage(ev);
            if (msg) {
              put(
                ev,
                msg.content,
                msg.authorKind === 'human',
                byId
                  .get(msg.id)
                  ?.attachments.filter(
                    a => !stream || a.kind !== 'tool_trace',
                  ) ?? [],
              );
              continue;
            }
            if (ev.kind === 'plan-updated') {
              const items = readProviderPlan(ev.data.items);
              if (items?.length)
                put(ev, '', false, [planAttachment('plan-' + ev.id, items)]);
            } else if (
              ['tool', 'tool-call', 'tool-result', 'command'].includes(ev.kind)
            ) {
              put(ev, '', false, [
                {
                  id: 'trace-' + ev.id,
                  kind: 'tool_trace',
                  title: ev.summary,
                  traceMode: 'compact',
                  traceSteps: [
                    {
                      id: String(ev.id),
                      kind: 'tool',
                      label: String(
                        ev.data.toolName ?? ev.data.tool ?? ev.summary,
                      ),
                      detail: String(
                        ev.data.output ?? ev.data.text ?? ev.data.command ?? '',
                      ),
                      status: ev.data.status === 'failed' ? 'failed' : 'done',
                    },
                  ],
                },
              ]);
            }
          }
        },
        stream?.thread.title ?? root?.content.slice(0, 64),
      );
    }
    if (message.authorKind !== 'human')
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Choose a user message to edit.',
        400,
      );
    if (
      stream &&
      ['running', 'monitoring', 'starting'].includes(stream.thread.status)
    )
      throw new ForgeError(
        'CONFLICT',
        'Wait for this thread to finish before editing its history.',
        409,
      );
    if (
      Array.from(events)
        .reverse()
        .map(threadMessage)
        .find(m => m !== null)?.id !== input.expectedLastPostId
    ) {
      throw new ForgeError(
        'CONFLICT',
        'The thread changed. Review its latest message and try again.',
        409,
      );
    }
    const hide = db.prepare(
      'INSERT OR IGNORE INTO v4_thread_hidden_events(thread_id,event_id) VALUES(?,?)',
    );
    for (const ev of events.slice(index)) hide.run(threadId, String(ev.id));
    store.v4.updateSession(sessionId, {});
    return {sessionId, channelId, draft: message.content};
  });
}
