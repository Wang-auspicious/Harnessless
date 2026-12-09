/**
 * Unified Visual-Width Naming Budget across Harnessless (Chinese & English agnostic).
 *
 * Rule:
 * - Every entity title (Session, Thread, Phase, Task, Loop, Tab) obeys a single
 *   visual display width cap of 15 CJK characters (= 30 half-width visual units).
 * - Full-width / CJK / Emoji graphemes count as 2 visual units; ASCII / half-width
 *   characters count as 1 visual unit.
 */

export const MAX_NAME_VISUAL_UNITS = 30; // 15 Chinese chars OR 30 ASCII chars

export const NAMING_BUDGET_PROMPT_RULE =
  '命名硬约束：所有会话名、阶段名、任务名与线程标题不区分中英文，统一按视觉宽度封顶为 15 个中文字宽（即 30 个半角字符宽，中文计 2、英文数字计 1）。直书核心工程对象与动作，严禁冗余前缀、标点堆砌或长句标题。';

function isFullWidthCodePoint(code: number): boolean {
  if (code <= 0x007f) return false;
  return (
    code >= 0x1100 &&
    (code <= 0x115f || // Hangul Jamo
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) || // CJK..Yi
      (code >= 0xac00 && code <= 0xd7a3) || // Hangul Syllables
      (code >= 0xf900 && code <= 0xfaff) || // CJK Compatibility Ideographs
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) || // Fullwidth Forms
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1faff) || // Symbols & Emoji
      (code >= 0x20000 && code <= 0x3fffd))
  );
}

export function measureVisualUnits(input: string): number {
  let units = 0;
  for (const ch of input) {
    const cp = ch.codePointAt(0) ?? 0;
    units += isFullWidthCodePoint(cp) ? 2 : 1;
  }
  return units;
}

/**
 * Normalizes and clamps any title (Chinese, English, or mixed) to `maxUnits`
 * (default 30 units = 15 CJK characters visual width).
 */
export function clampVisualName(
  raw: string | null | undefined,
  maxUnits: number = MAX_NAME_VISUAL_UNITS,
): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:工作者回执|需要复核|待复核|协同会话|工程会话)\s*[·:：-]\s*/i,
      '',
    )
    .replace(/\s*\(fork(?:\s*\d+)?\)\s*$/i, '')
    .replace(/\s*（分叉）\s*$/i, '')
    .trim();

  if (!cleaned) return '';
  if (measureVisualUnits(cleaned) <= maxUnits) {
    return cleaned;
  }

  const budget = Math.max(4, maxUnits - 1); // reserve 1 unit for '…'
  let acc = '';
  let used = 0;
  for (const ch of cleaned) {
    const w = isFullWidthCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1;
    if (used + w > budget) break;
    acc += ch;
    used += w;
  }
  return `${acc.trimEnd()}…`;
}

function takeLeadingVisualUnits(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return '';
  let acc = '';
  let used = 0;
  for (const ch of text) {
    const w = isFullWidthCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1;
    if (used + w > maxUnits) break;
    acc += ch;
    used += w;
  }
  return acc.trimEnd();
}

function takeTrailingVisualUnits(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return '';
  const chars = [...text];
  const kept: string[] = [];
  let used = 0;
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const ch = chars[i]!;
    const w = isFullWidthCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1;
    if (used + w > maxUnits) break;
    kept.push(ch);
    used += w;
  }
  return kept.reverse().join('').trimStart();
}

/**
 * Middle-ellipsis clamp preserving BOTH opening and closing characters.
 * Protected suffixes such as `(fork)`, `(fork 2)`, `（分叉）`, or `Bot` stay
 * visible at the end instead of being clipped by trailing ellipsis.
 */
export function clampMiddleVisualName(
  raw: string | null | undefined,
  maxUnits: number = MAX_NAME_VISUAL_UNITS,
  options?: {readonly preserveFork?: boolean},
): string {
  if (!raw) return '';
  const preserveFork = options?.preserveFork ?? true;
  let cleaned = raw
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:工作者回执|需要复核|待复核|协同会话|工程会话)\s*[·:：-]\s*/i,
      '',
    )
    .trim();
  if (!preserveFork) {
    cleaned = cleaned
      .replace(/\s*\(fork(?:\s*\d+)?\)\s*$/i, '')
      .replace(/\s*（分叉）\s*$/i, '')
      .trim();
  }
  if (!cleaned) return '';
  if (measureVisualUnits(cleaned) <= maxUnits) {
    return cleaned;
  }

  // Keep short labels intact when budget cannot safely show prefix + ellipsis + suffix.
  const effectiveMax = Math.max(7, maxUnits);
  if (measureVisualUnits(cleaned) <= effectiveMax) {
    return cleaned;
  }

  // Extract a protected suffix (` (fork)`, ` (fork 2)`, `（分叉）`, or ` Bot`) if present.
  const forkSuffixMatch = cleaned.match(
    /(\s*\(fork(?:\s*\d+)?\)|\s*（分叉）)$/i,
  );
  const botSuffixMatch = !forkSuffixMatch ? cleaned.match(/(\s+Bot)$/i) : null;
  const protectedSuffix = forkSuffixMatch?.[1] ?? botSuffixMatch?.[1] ?? '';

  if (protectedSuffix) {
    const base = cleaned
      .slice(0, cleaned.length - protectedSuffix.length)
      .trim();
    const suffixUnits = measureVisualUnits(protectedSuffix);
    const availableForBase = effectiveMax - suffixUnits - 1; // 1 unit for '…'
    if (base && availableForBase >= 4) {
      // Reserve leading + trailing parts of base when there is enough room, else leading + … + suffix.
      if (availableForBase >= 8) {
        const leadBudget = Math.max(4, Math.ceil(availableForBase * 0.56));
        const tailBudget = Math.max(2, availableForBase - leadBudget);
        const lead = takeLeadingVisualUnits(base, leadBudget);
        const tail = takeTrailingVisualUnits(base, tailBudget);
        if (lead && tail) {
          return `${lead}…${tail}${protectedSuffix}`;
        }
      }
      const lead = takeLeadingVisualUnits(base, availableForBase);
      if (lead) {
        return `${lead}…${protectedSuffix}`;
      }
    }
  }

  const innerBudget = Math.max(6, effectiveMax - 1);
  const leadBudget = Math.max(3, Math.ceil(innerBudget * 0.55));
  const tailBudget = Math.max(3, innerBudget - leadBudget);
  const lead = takeLeadingVisualUnits(cleaned, leadBudget);
  const tail = takeTrailingVisualUnits(cleaned, tailBudget);
  if (!lead || !tail) {
    return `${takeLeadingVisualUnits(cleaned, innerBudget)}…`;
  }
  return `${lead}…${tail}`;
}
