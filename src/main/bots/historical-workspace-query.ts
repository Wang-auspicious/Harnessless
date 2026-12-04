import {isWorkspaceProjectQuery} from '../../shared/bot-chat.ts';
import type {CollabPostRecord} from '../../shared/v4-types.ts';

export function historicalCoordinatorFailure(
  authorId: string,
  label: string,
  text: string,
): boolean {
  return (
    authorId === 'agent-coordinator' &&
    label.startsWith('本地规则引擎') &&
    /^(?:当前未能收到实时模型响应（|No live model response \()/.test(text)
  );
}

/** Only identify requests with one unambiguous human turn in the same channel and thread. */
export function locateHistoricalQueries(
  posts: readonly CollabPostRecord[],
): Map<string, string> {
  const matched = new Map<string, string>();
  if (!posts.some(post => post.historicalFailure)) return matched;
  const pending = new Map<string, string | null>();
  for (const post of posts) {
    const key = JSON.stringify([post.channelId, post.parentPostId ?? null]);
    if (post.authorKind === 'human') {
      const singleQuery =
        !pending.has(key) &&
        !post.attachments.length &&
        isWorkspaceProjectQuery(post.content);
      pending.set(key, singleQuery ? post.id : null);
    } else if (post.authorId === 'agent-coordinator') {
      const source = pending.get(key);
      if (source && post.historicalFailure) matched.set(post.id, source);
      pending.delete(key);
    }
  }
  return matched;
}
