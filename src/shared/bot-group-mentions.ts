export interface BotMentionCandidate {
  readonly id: string;
  readonly name: string;
}

export interface BotGroupMention {
  readonly start: number;
  readonly end: number;
  readonly leading: boolean;
  readonly match: 'member' | 'everyone' | 'ambiguous' | 'none';
  readonly ids: readonly string[];
}

export interface BotReplyMentionTarget {
  readonly id: string;
  readonly start: number;
}

const EVERYONE = '@everyone';
const MENTION_START = /(^|[^\p{L}\p{N}_.@])@/gu;
const LEADING_GAP = /^[\s,:;!?，：；！？、]*$/u;
const QUOTED_ROOM_HISTORY =
  /<quoted_room_history>[\s\S]*?(?:<\/quoted_room_history>|(?![\s\S]))/gu;
const UNADDRESSED_PROSE = /^[ \t]*>.*$|\u201c[^\u201d]*\u201d|"[^"\n]*"/gmu;
// A closing fence can extend the opening run (\1) with more of the same marker (\2).
const CODE_FENCE =
  /^[ \t]{0,3}(([`~])\2{2,})[^\n]*\n[\s\S]*?(?:^[ \t]{0,3}\1\2*[ \t]*$|(?![\s\S]))/gmu;
const INLINE_CODE = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/gu;
const FILE_REFERENCE =
  /@"[^"\n]+"|@(?:[\\/~]|[a-zA-Z]:[\\/])\S*|@[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+/gu;
const ASCII_TAIL = /[A-Za-z0-9]$/;
const ASCII_WORD_CONT = /^[A-Za-z0-9_]/;
const GENERAL_BOUNDARY =
  /^(?:$|[\s,:;!?)\]}>，。：；！？、）】》]|\.(?:\s|$))/u;
const CJK_START = /^\p{Script=Han}/u;
const REPLY_GENERAL_BOUNDARY = /^(?![\p{L}\p{N}_])/u;

function blankInPlace(text: string, pattern: RegExp): string {
  return text.replace(pattern, matched =>
    matched
      .split('\n')
      .map(line => ' '.repeat(line.length))
      .join('\n'),
  );
}

export function maskUnaddressedMentionText(text: string): string {
  if (!text.includes('@')) return text;
  let masked = blankInPlace(text, QUOTED_ROOM_HISTORY);
  masked = blankInPlace(masked, CODE_FENCE);
  masked = blankInPlace(masked, INLINE_CODE);
  masked = blankInPlace(masked, FILE_REFERENCE);
  masked = blankInPlace(masked, UNADDRESSED_PROSE);
  return masked;
}

function isBoundaryAfterName(
  name: string,
  after: string,
  mode: 'owner' | 'reply',
): boolean {
  if (!after) return true;
  if (ASCII_TAIL.test(name)) {
    if (ASCII_WORD_CONT.test(after)) return false;
  }
  if (CJK_START.test(after)) {
    return true;
  }
  return mode === 'reply'
    ? REPLY_GENERAL_BOUNDARY.test(after) || GENERAL_BOUNDARY.test(after)
    : GENERAL_BOUNDARY.test(after);
}

export function botGroupMentions(
  rawText: string,
  members: readonly BotMentionCandidate[],
  mode: 'owner' | 'reply' = 'owner',
): BotGroupMention[] {
  if (!rawText.includes('@')) return [];
  const text = maskUnaddressedMentionText(rawText);
  const everyoneIds = members.map(m => m.id);
  const mentions: BotGroupMention[] = [];
  let leadingEnd: number | null = 0;

  for (const found of text.matchAll(MENTION_START)) {
    const start = (found.index ?? 0) + found[1]!.length;
    if (start < (mentions.at(-1)?.end ?? 0)) {
      continue;
    }
    const rest = text.slice(start);
    const leading: boolean =
      leadingEnd !== null && LEADING_GAP.test(text.slice(leadingEnd, start));

    const matchedWithLen: Array<{
      readonly bot: BotMentionCandidate;
      readonly len: number;
    }> = [];
    for (const bot of members) {
      const labels = [bot.name, bot.id].filter(
        (v, idx, arr) => v.trim().length > 0 && arr.indexOf(v) === idx,
      );
      let bestLabelLen = 0;
      for (const label of labels) {
        const head = rest.slice(1, 1 + label.length);
        if (head.toLocaleLowerCase() !== label.toLocaleLowerCase()) continue;
        if (!isBoundaryAfterName(label, rest.slice(1 + label.length), mode)) {
          continue;
        }
        if (label.length > bestLabelLen) bestLabelLen = label.length;
      }
      if (bestLabelLen > 0) {
        matchedWithLen.push({bot, len: bestLabelLen});
      }
    }
    const longest = Math.max(0, ...matchedWithLen.map(m => m.len));
    const best = matchedWithLen.filter(m => m.len === longest).map(m => m.bot);
    const broadcast =
      /^@everyone/iu.test(rest) &&
      isBoundaryAfterName('everyone', rest.slice(EVERYONE.length), mode);
    const clash = broadcast && longest === EVERYONE.length - 1;

    const mention: BotGroupMention =
      broadcast && best.length === 0
        ? {
            start,
            end: start + EVERYONE.length,
            leading,
            match: 'everyone',
            ids: everyoneIds,
          }
        : best.length > 0
          ? {
              start,
              end: start + 1 + longest,
              leading,
              match: best.length > 1 || clash ? 'ambiguous' : 'member',
              ids: best.map(bot => bot.id),
            }
          : {
              start,
              end: start + (/^@[^\s@]*/u.exec(rest)?.[0].length ?? 1),
              leading,
              match: 'none',
              ids: [],
            };
    mentions.push(mention);
    leadingEnd = leading ? mention.end : null;
  }
  return mentions;
}

export function botGroupOwnerTargets(
  text: string,
  members: readonly BotMentionCandidate[],
  replyMode: 'mentions_only' | 'all',
): string[] {
  const mentions = botGroupMentions(text, members, 'owner');
  const seen = new Set<string>();
  const targets: string[] = [];
  for (const mention of mentions) {
    if (mention.match !== 'member' && mention.match !== 'everyone') continue;
    for (const id of mention.ids) {
      if (!seen.has(id)) {
        seen.add(id);
        targets.push(id);
      }
    }
  }
  if (targets.length > 0) return targets;
  if (replyMode === 'all' && mentions.length === 0) {
    return members.map(m => m.id);
  }
  return [];
}

export function botGroupReplyMentions(
  replyText: string,
  members: readonly BotMentionCandidate[],
  speakerBotId: string,
): BotReplyMentionTarget[] {
  const mentions = botGroupMentions(replyText, members, 'reply');
  const seen = new Set<string>();
  const targets: BotReplyMentionTarget[] = [];
  for (const mention of mentions) {
    if (mention.match !== 'member') continue;
    const id = mention.ids[0];
    if (!id || id === speakerBotId || seen.has(id)) continue;
    seen.add(id);
    targets.push({id, start: mention.start});
  }
  return targets;
}
