const artifactHosts = new Map([
  ['claude.ai', 'claude.ai'],
  ['claude.com', 'claude.com'],
  ['preview.claude.ai', 'claude.ai'],
  ['preview.claude.com', 'claude.com'],
]);
const base58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const artifactPath =
  /^\/(?:code\/(?:artifact|frame)|artifact)\/(?:[A-Za-z0-9_-]*-)?([\da-fA-F]{8}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{12}|[1-9A-HJ-NP-Za-km-z]{22})$/;

/** Code's artifact ID denotes the same page through vanity, frame, and short URLs. */
export function artifactUrl(
  raw: unknown,
): {url: string; id: string} | undefined {
  if (typeof raw !== 'string') return;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  const host = artifactHosts.get(url.host);
  if (url.protocol !== 'https:' || !host || url.username || url.password)
    return;
  const token = artifactPath.exec(url.pathname)?.[1];
  if (!token) return;
  let id = token.toLowerCase();
  if (token.length === 22) {
    let num = 0n;
    for (const char of token) {
      const index = base58.indexOf(char);
      if (index < 0) return;
      num = num * 58n + BigInt(index);
    }
    if (num >= 1n << 128n) return;
    const h = num.toString(16).padStart(32, '0');
    id = [
      h.slice(0, 8),
      h.slice(8, 12),
      h.slice(12, 16),
      h.slice(16, 20),
      h.slice(20),
    ].join('-');
  }
  return {url: 'https://' + host + url.pathname, id};
}

export interface ConversationFileTarget {
  path: string;
  line?: number;
  endLine?: number;
}
export interface ConversationFileRead {
  path: string;
  content: string;
  firstLine: number;
  endLine?: number;
  imageUrl?: string;
  fileName?: string;
}

export function fileReadOutput(
  path: string,
  output: string,
): ConversationFileRead {
  const text = output
    .replace(/\n<system-reminder>[\s\S]*$/, '')
    .replace(/\n+$/, '');
  const lines = text.split('\n');
  const prefix = /^ *\d+(?:[:|] ?|\u2192|\t)/;
  if (!lines.every(line => !line || prefix.test(line)))
    return {path, content: text, firstLine: 1};
  const first = Number.parseInt(lines[0] ?? '', 10);
  const startLine = Number.isSafeInteger(first) && first > 0 ? first : 1;
  const nonEmptyCount = lines.filter(
    (line, idx) => idx < lines.length - 1 || Boolean(line),
  ).length;
  const endLine = nonEmptyCount > 0 ? startLine + nonEmptyCount - 1 : undefined;
  return {
    path,
    content: lines.map(line => line.replace(prefix, '')).join('\n'),
    firstLine: startLine,
    ...(endLine && endLine >= startLine ? {endLine} : {}),
  };
}

export function readFileOutput(raw: unknown): ConversationFileRead | undefined {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('path' in raw) ||
    typeof raw.path !== 'string' ||
    !('content' in raw) ||
    typeof raw.content !== 'string'
  )
    return;
  const record = raw as Record<string, unknown>;
  const first = record.firstLine;
  const firstLine =
    typeof first === 'number' && Number.isSafeInteger(first) && first > 0
      ? first
      : 1;
  const end = record.endLine;
  const endLine =
    typeof end === 'number' && Number.isSafeInteger(end) && end >= firstLine
      ? end
      : undefined;
  return {
    path: raw.path,
    content: raw.content,
    firstLine,
    ...(endLine !== undefined ? {endLine} : {}),
    ...(typeof record.imageUrl === 'string' && record.imageUrl
      ? {imageUrl: record.imageUrl}
      : {}),
    ...(typeof record.fileName === 'string' && record.fileName
      ? {fileName: record.fileName}
      : {}),
  };
}
export interface PublishedArtifactReceipt {
  readonly toolCallId?: string;
  id: string;
  title: string;
  path?: string;
  url?: string;
  patch?: string;
  added?: number;
  removed?: number;
}
export function fileTarget(raw: string): ConversationFileTarget | null {
  let value = raw.trim().replace(/^file:\/\//i, '');
  if (!value || value.length > 1024 || /[\0\r\n]/.test(value)) return null;
  try {
    value = decodeURIComponent(value);
  } catch {
    return null;
  }
  value = value.replace(/^\/([a-z]:\/)/i, '$1').replaceAll('\\', '/');
  const match = /(?:#L(\d+)(?:-L?(\d+))?|:(\d+)(?::\d+|-(\d+))?)$/i.exec(value);
  const line = match ? Number(match[1] ?? match[3]) : undefined;
  const endLine =
    match?.[2] || match?.[4] ? Number(match[2] ?? match[4]) : undefined;
  if (match) value = value.slice(0, match.index);
  if (
    !value ||
    value.startsWith('//') ||
    /^(?![a-z]:\/)[a-z][a-z\d+.-]*:/i.test(value)
  )
    return null;
  return {
    path: value,
    ...(line && Number.isSafeInteger(line) ? {line} : {}),
    ...(endLine && line && endLine >= line ? {endLine} : {}),
  };
}

export function patchStats(
  patch: string,
): {added: number; removed: number} | undefined {
  let added = 0,
    removed = 0,
    inHunk = false,
    found = false;
  for (const line of patch.split(/\r?\n/)) {
    if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)) {
      inHunk = true;
      found = true;
      continue;
    }
    if (line.startsWith('diff --git ')) {
      inHunk = false;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('+')) added++;
    else if (line.startsWith('-')) removed++;
  }
  return found ? {added, removed} : undefined;
}

export interface ConversationFileChange {
  operation?: 'edit' | 'write';
  created?: boolean;
  fromSidecar?: boolean;
  separateText?: {before: string; after: string};
  path: string;
  patch?: string;
  added?: number;
  removed?: number;
}

export function readFileChange(
  raw: unknown,
): ConversationFileChange | undefined {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('path' in raw) ||
    typeof raw.path !== 'string' ||
    !raw.path.trim()
  )
    return;
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? value
      : undefined;
  return {
    ...('separateText' in raw &&
    raw.separateText &&
    typeof raw.separateText === 'object' &&
    'before' in raw.separateText &&
    typeof raw.separateText.before === 'string' &&
    'after' in raw.separateText &&
    typeof raw.separateText.after === 'string'
      ? {
          separateText: {
            before: raw.separateText.before,
            after: raw.separateText.after,
          },
        }
      : {}),
    path: raw.path,
    created:
      'created' in raw && typeof raw.created === 'boolean'
        ? raw.created
        : undefined,
    operation:
      'operation' in raw &&
      (raw.operation === 'edit' || raw.operation === 'write')
        ? raw.operation
        : undefined,
    fromSidecar:
      'fromSidecar' in raw && typeof raw.fromSidecar === 'boolean'
        ? raw.fromSidecar
        : undefined,
    patch:
      'patch' in raw && typeof raw.patch === 'string' ? raw.patch : undefined,
    added: 'added' in raw ? count(raw.added) : undefined,
    removed: 'removed' in raw ? count(raw.removed) : undefined,
  };
}
