const sniffLength = 24_576;
const maxText = 52_428_800;

function hasControls(text: string) {
  let count = 0;
  for (const character of text) {
    const n = character.charCodeAt(0);
    if (
      (n < 32 && !'\t\n\f\r\x1b'.includes(character)) ||
      (n >= 127 && n <= 159)
    )
      count++;
  }
  return count * 50 > text.length;
}

/** Claude Code cd2efac6e ch/ah/lh. The sampler and complete-body check have different bounds. */
export function decodeWorkspaceText(bytes: Uint8Array): string | undefined {
  if (bytes.length > maxText) return;
  const head = bytes.subarray(0, sniffLength);
  let evenNul = 0,
    oddNul = 0,
    nulPairs = 0,
    high = 0,
    highPairs = 0;
  for (let i = 0; i < head.length; i++) {
    if (head[i] === 0) {
      if (i % 2 === 0) evenNul++;
      else {
        oddNul++;
        if (head[i - 1] === 0) nulPairs++;
      }
    } else if (head[i]! >= 128) {
      high++;
      if ((head[i - 1] ?? 0) >= 128) highPairs++;
    }
  }
  let encoding: string;
  if (head[0] === 255 && head[1] === 254) encoding = 'utf-16le';
  else if (head[0] === 254 && head[1] === 255) encoding = 'utf-16be';
  else if (
    head.length >= 16 &&
    !nulPairs &&
    Math.max(evenNul, oddNul) * 4 >= head.length
  )
    encoding = oddNul > evenNul ? 'utf-16le' : 'utf-16be';
  else {
    const sample = new TextDecoder('utf-8', {ignoreBOM: true}).decode(head, {
      stream: head.length >= sniffLength,
    });
    if (sample.includes('\0')) return;
    if (
      sample.includes('\uFFFD') &&
      !/[\u0080-\ufffc\ufffe\uffff]/.test(sample) &&
      high * 5 <= head.length &&
      highPairs * 2 < high &&
      !hasControls(new TextDecoder('windows-1252').decode(head))
    )
      encoding = 'windows-1252';
    else {
      const prefix = sample.slice(0, 8192);
      if ((prefix.match(/\ufffd/g)?.length ?? 0) > prefix.length * 0.02) return;
      encoding = 'utf-8';
    }
  }
  if (
    encoding !== 'utf-8' &&
    hasControls(new TextDecoder(encoding).decode(head))
  )
    return;
  const text = new TextDecoder(encoding).decode(bytes);
  return text.includes('\0') || (encoding !== 'utf-8' && hasControls(text))
    ? undefined
    : text;
}
