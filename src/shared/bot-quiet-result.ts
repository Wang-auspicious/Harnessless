export const BOT_QUIET_MARKER = 'NO_REPLY';

const ONLY_MARKER = new RegExp(`^[\`*_]*${BOT_QUIET_MARKER}[\`*_.!]*$`);
const INLINE_MARKER_START = /^NO_REPLY[ \t]+/;
const INLINE_MARKER_END = /[.!?。！？][ \t]+([`*_]*N\S*)$/;
const LEADING_MARKER_LINES =
  /^(?:[ \t]*[`*_]*NO_REPLY[`*_.!]*[ \t]*\r?\n(?:[ \t]*\r?\n)*)+/;
const MARKER_DRESSING = /^[`*_]*/;
const MARKER_TRAILING_DRESSING = /^[`*_.!]*$/;

export function isQuietBotResult(message: string): boolean {
  return ONLY_MARKER.test(message.trim());
}

function withoutLeadingMarker(message: string): string {
  const start = message.trimStart();
  const prefix =
    LEADING_MARKER_LINES.exec(start) ?? INLINE_MARKER_START.exec(start);
  return prefix ? start.slice(prefix[0].length) : message;
}

function withoutTrailingMarker(
  message: string,
  matches: (text: string) => boolean,
): string {
  let end = message.trimEnd().length;
  const lastLineMatches = message.includes('\n', end)
    ? isQuietBotResult
    : matches;
  let skippedMarker = false;
  while (end > 0) {
    const start = message.lastIndexOf('\n', end - 1) + 1;
    const line = message.slice(start, end).trimEnd();
    const words = line.trimStart();
    const matchesMarker = skippedMarker ? isQuietBotResult : lastLineMatches;
    if (matchesMarker(words) || (skippedMarker && !words)) {
      skippedMarker = true;
      end = start - 1;
      continue;
    }
    const inline = INLINE_MARKER_END.exec(line);
    if (inline && matchesMarker(inline[1]!)) {
      return message.slice(0, start + inline.index + 1);
    }
    return skippedMarker ? message.slice(0, start + line.length) : message;
  }
  return skippedMarker ? '' : message;
}

export function stripQuietBotMarker(message: string): string {
  if (!message.includes(BOT_QUIET_MARKER)) {
    return message;
  }
  const cleaned = withoutTrailingMarker(
    withoutLeadingMarker(message),
    isQuietBotResult,
  );
  return cleaned.trim() && !isQuietBotResult(cleaned) ? cleaned : message;
}

export function quietBotResultText(message: string): string {
  return isQuietBotResult(message) ? '' : stripQuietBotMarker(message);
}

function isGrowingMarker(words: string): boolean {
  const bare = words.replace(MARKER_DRESSING, '');
  return (
    bare.length > 0 &&
    (BOT_QUIET_MARKER.startsWith(bare) ||
      (bare.startsWith(BOT_QUIET_MARKER) &&
        MARKER_TRAILING_DRESSING.test(bare.slice(BOT_QUIET_MARKER.length))))
  );
}

export interface QuietBotAnswerRow {
  readonly botAnswer: boolean;
  readonly streaming: boolean;
  readonly inAutomationTurn: boolean;
  readonly inActingTurn: boolean;
}

export function quietBotAnswer(
  words: string,
  row: QuietBotAnswerRow,
): {
  readonly quiet: boolean;
  readonly words: string;
  readonly nothingToReport: boolean;
} {
  if (!row.botAnswer) {
    return {quiet: false, words, nothingToReport: false};
  }
  if (row.streaming) {
    return {
      quiet: false,
      words: withoutTrailingMarker(
        withoutLeadingMarker(words),
        isGrowingMarker,
      ),
      nothingToReport: false,
    };
  }
  if (!isQuietBotResult(words)) {
    return {
      quiet: false,
      words: stripQuietBotMarker(words),
      nothingToReport: false,
    };
  }
  return {
    quiet: true,
    words: '',
    nothingToReport: !row.inAutomationTurn && !row.inActingTurn,
  };
}
