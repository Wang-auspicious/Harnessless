const blockSize = 128;
export const sourceLineHeight = 20;

/** Keep newline offsets sparse, including for a 50 MB file of one-character lines. */
export function sourceLines(content: string) {
  const offsets = [0];
  let count = 1;
  for (
    let at = content.indexOf('\n');
    at >= 0;
    at = content.indexOf('\n', at + 1)
  ) {
    if (count++ % blockSize === 0) offsets.push(at + 1);
  }
  function range(first: number, last: number) {
    const block = Math.floor(first / blockSize);
    let at = offsets[block] ?? content.length;
    const rows: string[] = [];
    for (let i = block * blockSize; i < last && i < count; i++) {
      const next = content.indexOf('\n', at);
      const end = next < 0 ? content.length : next;
      if (i >= first)
        rows.push(
          content.slice(
            at,
            end > at && content.charCodeAt(end - 1) === 13 ? end - 1 : end,
          ),
        );
      at = end + 1;
    }
    return rows;
  }
  return {count, offsets, length: content.length, range};
}

/** A Fenwick tree over 128-line blocks tracks wrapped heights without mounting the document. */
export class SourceRowHeights {
  private sums: Float64Array;
  private predicted: Float64Array;
  private measured = new Map<number, number>();
  readonly count: number;
  constructor(lines: ReturnType<typeof sourceLines>, columns: number) {
    this.count = lines.count;
    this.sums = new Float64Array(lines.offsets.length + 1);
    this.predicted = new Float64Array(lines.offsets.length);
    for (let b = 0; b < this.predicted.length; b++) {
      const n = Math.min(blockSize, this.count - b * blockSize);
      const characters =
        (lines.offsets[b + 1] ?? lines.length) - lines.offsets[b]!;
      // The browser supplies exact heights when a block enters view (including CJK and soft breaks).
      const h =
        sourceLineHeight * Math.max(1, Math.ceil(characters / n / columns));
      this.predicted[b] = h;
      const i = b + 1;
      this.sums[i]! += n * h;
      const parent = i + (i & -i);
      if (parent < this.sums.length) this.sums[parent]! += this.sums[i]!;
    }
  }
  private lineHeight(line: number) {
    return (
      this.measured.get(line) ??
      this.predicted[Math.floor(line / blockSize)] ??
      sourceLineHeight
    );
  }
  offset(line: number): number {
    const end = Math.min(this.count, Math.max(line, 0));
    const block = Math.floor(end / blockSize);
    let height = 0;
    for (let i = block; i > 0; i -= i & -i) height += this.sums[i]!;
    for (let i = block * blockSize; i < end; i++) height += this.lineHeight(i);
    return height;
  }
  at(pixel: number): number {
    let block = 0,
      before = 0;
    for (
      let step = 2 ** Math.floor(Math.log2(this.predicted.length));
      step >= 1;
      step = Math.floor(step / 2)
    ) {
      const next = block + step;
      if (next < this.sums.length && before + this.sums[next]! <= pixel) {
        block = next;
        before += this.sums[next]!;
      }
    }
    let i = block * blockSize;
    const end = Math.min(this.count, i + blockSize);
    while (i < end && before + this.lineHeight(i) <= pixel)
      before += this.lineHeight(i++);
    return Math.min(i, this.count - 1);
  }
  measure(line: number, height: number) {
    const delta = height - this.lineHeight(line);
    if (!height || Math.abs(delta) < 0.25) return false;
    this.measured.set(line, height);
    for (
      let i = Math.floor(line / blockSize) + 1;
      i < this.sums.length;
      i += i & -i
    )
      this.sums[i]! += delta;
    return true;
  }
}

export function leadingColumns(text: string, tabSize: number) {
  let columns = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 32) columns++;
    else if (c === 9) columns += tabSize - (columns % tabSize);
    else return columns;
  }
  return 0;
}

/** Chromium clamps individual layout boxes well before worst-case supported files reach their full height. */
export function scrollScale(total: number, viewport: number) {
  const physical = Math.min(total, 8_000_000);
  return {
    physical,
    scale: physical > viewport ? (total - viewport) / (physical - viewport) : 1,
  };
}
