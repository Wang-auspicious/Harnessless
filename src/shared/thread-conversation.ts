import type {UnifiedThreadEventItem} from './v4-types.ts';

/** A lightweight worker updates its original streamed reply in place after journaling its tool results. */
export function orderedThreadReplies(
  events: readonly UnifiedThreadEventItem[],
): UnifiedThreadEventItem[] {
  const result = [...events];
  for (let i = 0; i < result.length; i++) {
    const reply = result[i]!;
    const worker = reply.data.workerId;
    if (
      reply.kind !== 'assistant-message' ||
      reply.data.partial === true ||
      typeof worker !== 'string' ||
      !worker.endsWith(':bot')
    )
      continue;
    let after = i;
    for (let j = i + 1; j < result.length; j++) {
      const event = result[j]!;
      if (
        event.createdAt > reply.createdAt ||
        [
          'instruction',
          'steer',
          'user_message',
          'worker-start',
          'worker-end',
          'assistant-message',
        ].includes(event.kind)
      )
        break;
      if (
        event.kind === 'tool-result' &&
        (event.data.workerId === undefined || event.data.workerId === worker)
      )
        after = j;
    }
    if (after > i) {
      result.splice(i, 1);
      result.splice(after, 0, reply);
      i = after;
    }
  }
  return result;
}

const LEGACY_BOILERPLATE_ONLY =
  /^(?:[，,。.:：\s]*(?:小队正在独立工作区内推进|Working inside isolated scope)[。.]?)+$/i;

export function cleanThreadInstruction(text: string) {
  const stripped = text
    .replace(/^已派发(?:只读分析|线程|任务)「[^」]+」[，,。.:：\s]*/u, '')
    .replace(
      /^Dispatched\s+(?:read-only\s+)?(?:thread|analysis)\s+["“][^"”]+["”][,.\s:]*?/i,
      '',
    )
    .replace(/^在你的工作树中执行[:：]\s*/u, '')
    .trim();
  if (!stripped || LEGACY_BOILERPLATE_ONLY.test(stripped)) {
    return '';
  }
  return stripped;
}

export function threadMessage(event: UnifiedThreadEventItem) {
  const {id, kind, data, summary, createdAt} = event;
  const human = ['instruction', 'steer', 'user_message'].includes(kind);
  if (human && (data.action === 'pause' || data.action === 'switch_mode'))
    return null;
  // Lightweight workers journal a second completion receipt after their reply.
  if (
    kind === 'worker-end' &&
    typeof data.workerId === 'string' &&
    data.workerId.endsWith(':bot') &&
    !data.text &&
    !data.reply
  )
    return null;
  if (
    !human &&
    !['assistant-message', 'bot_reply', 'worker-end', 'completed'].includes(
      kind,
    )
  )
    return null;
  const raw = human
    ? (data.instruction ?? data.text ?? summary)
    : (data.text ?? data.reply ?? data.content ?? summary);
  if (typeof raw !== 'string') return null;
  const content = human ? cleanThreadInstruction(raw) : raw.trim();
  if (!content) return null;
  return {
    id: String(id),
    authorKind: human ? ('human' as const) : ('agent' as const),
    content,
    createdAt,
  };
}
