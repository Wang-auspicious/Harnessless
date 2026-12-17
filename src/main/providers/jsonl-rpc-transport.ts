import {reapProcessTree, type ProcessHandle} from './process-tree-reap.ts';

export const DEFAULT_MAX_JSONL_LINE_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_JSON_DEPTH = 128;
const DEFAULT_OVERSIZED_PREFIX_BYTES = 512;
const STDERR_DIAGNOSTIC_MAX_CHARS = 600;

export interface OversizedJsonlLine {
  readonly prefix: string;
  readonly observedBytes: number;
  readonly maxLineBytes: number;
}

export interface OversizedJsonRpcEnvelope {
  readonly id?: string | number;
  readonly method?: string;
  readonly type?: string;
}

export interface NdjsonLineFramerOptions {
  readonly maxLineBytes?: number;
  readonly allowLargeResponse?: (id: number) => boolean;
  readonly maxJsonDepth?: number;
  readonly prefixBytes?: number;
  readonly onRecord: (record: Record<string, unknown>, rawLine: string) => void;
  readonly onOversizedLine?: (info: OversizedJsonlLine) => void;
  readonly onDeepJsonLine?: (rawPrefix: string, maxDepth: number) => void;
  readonly onNonJsonLine?: (line: string) => void;
}

/**
 * Checks whether raw JSON exceeds `maxDepth` nested objects/arrays using a
 * linear string-aware scan before calling `JSON.parse`.
 */
export function jsonStructureExceedsMaxDepth(
  raw: string,
  maxDepth = DEFAULT_MAX_JSON_DEPTH,
): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === 0x5c) {
        escaped = true;
      } else if (ch === 0x22) {
        inString = false;
      }
      continue;
    }
    if (ch === 0x22) {
      inString = true;
    } else if (ch === 0x7b || ch === 0x5b) {
      depth += 1;
      if (depth > maxDepth) return true;
    } else if (ch === 0x7d || ch === 0x5d) {
      if (depth > 0) depth -= 1;
    }
  }
  return false;
}

/**
 * Extracts top-level JSON-RPC `id`/`method`/`type` hints from the truncated
 * prefix of an oversized NDJSON line so callers can settle or skip safely.
 */
export function extractOversizedJsonRpcEnvelope(
  prefix: string,
): OversizedJsonRpcEnvelope {
  const numericIdMatch = /"id"\s*:\s*(\d+)/.exec(prefix);
  const stringIdMatch = numericIdMatch
    ? null
    : /"id"\s*:\s*"([^"]{1,120})"/.exec(prefix);
  const methodMatch = /"method"\s*:\s*"([^"]{1,120})"/.exec(prefix);
  const typeMatch = /"type"\s*:\s*"([^"]{1,120})"/.exec(prefix);
  const id = numericIdMatch
    ? Number.parseInt(numericIdMatch[1]!, 10)
    : stringIdMatch?.[1];
  return {
    ...(id !== undefined && !Number.isNaN(id as number) ? {id} : {}),
    ...(methodMatch?.[1] ? {method: methodMatch[1]} : {}),
    ...(typeMatch?.[1] ? {type: typeMatch[1]} : {}),
  };
}

/**
 * Byte-bounded NDJSON/JSONL line framer.
 * Never buffers unbounded tool outputs into memory and never crashes on
 * non-JSON startup notices (e.g., extension loader warnings on stdout).
 */
export class NdjsonLineFramer {
  private readonly maxLineBytes: number;
  private readonly allowLargeResponse?: (id: number) => boolean;
  private lineLimit: number;
  private readonly maxJsonDepth: number;
  private readonly prefixBytes: number;
  private readonly onRecord: NdjsonLineFramerOptions['onRecord'];
  private readonly onOversizedLine?: NdjsonLineFramerOptions['onOversizedLine'];
  private readonly onDeepJsonLine?: NdjsonLineFramerOptions['onDeepJsonLine'];
  private readonly onNonJsonLine?: NdjsonLineFramerOptions['onNonJsonLine'];

  private chunks: Buffer[] = [];
  private currentBytes = 0;
  private discarding = false;
  private discardedBytes = 0;
  private discardedPrefix = '';

  constructor(options: NdjsonLineFramerOptions) {
    this.maxLineBytes = Math.max(
      128,
      options.maxLineBytes ?? DEFAULT_MAX_JSONL_LINE_BYTES,
    );
    this.allowLargeResponse = options.allowLargeResponse;
    this.lineLimit = this.maxLineBytes;
    this.maxJsonDepth = Math.max(
      8,
      options.maxJsonDepth ?? DEFAULT_MAX_JSON_DEPTH,
    );
    this.prefixBytes = Math.max(
      64,
      Math.min(
        this.maxLineBytes,
        options.prefixBytes ?? DEFAULT_OVERSIZED_PREFIX_BYTES,
      ),
    );
    this.onRecord = options.onRecord;
    this.onOversizedLine = options.onOversizedLine;
    this.onDeepJsonLine = options.onDeepJsonLine;
    this.onNonJsonLine = options.onNonJsonLine;
  }

  push(chunk: Buffer | string): void {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    if (buf.length === 0) return;

    let offset = 0;
    while (offset < buf.length) {
      const nlIndex = buf.indexOf(0x0a, offset);
      const sliceEnd = nlIndex === -1 ? buf.length : nlIndex;
      const segment = buf.subarray(offset, sliceEnd);

      if (
        !this.discarding &&
        this.lineLimit === this.maxLineBytes &&
        this.allowLargeResponse &&
        this.currentBytes + segment.length > this.lineLimit
      ) {
        const response =
          /^\s*\{\s*(?:"jsonrpc"\s*:\s*"2\.0"\s*,\s*)?"id"\s*:\s*(\d+)\s*,\s*"result"\s*:/.exec(
            this.capturePrefix(segment),
          );
        if (response && this.allowLargeResponse(Number(response[1])))
          this.lineLimit = 2 * this.maxLineBytes;
      }
      if (this.discarding) {
        this.discardedBytes += segment.length;
      } else if (this.currentBytes + segment.length > this.lineLimit) {
        const combined = this.capturePrefix(segment);
        this.discarding = true;
        this.discardedBytes = this.currentBytes + segment.length;
        this.discardedPrefix = combined;
        this.chunks = [];
        this.currentBytes = 0;
      } else if (segment.length > 0) {
        this.chunks.push(Buffer.from(segment));
        this.currentBytes += segment.length;
      }

      if (nlIndex === -1) {
        break;
      }

      this.finalizeLine();
      offset = nlIndex + 1;
    }
  }

  flush(): void {
    if (this.discarding || this.currentBytes > 0) {
      this.finalizeLine();
    }
  }

  private capturePrefix(nextSegment: Buffer): string {
    const parts: Buffer[] = [];
    let remaining = this.prefixBytes;
    for (const part of this.chunks) {
      if (remaining <= 0) break;
      const take = Math.min(part.length, remaining);
      parts.push(part.subarray(0, take));
      remaining -= take;
    }
    if (remaining > 0 && nextSegment.length > 0) {
      parts.push(
        nextSegment.subarray(0, Math.min(nextSegment.length, remaining)),
      );
    }
    return Buffer.concat(parts).toString('utf8').replace(/\r$/, '');
  }

  private finalizeLine(): void {
    const maxLineBytes = this.lineLimit;
    this.lineLimit = this.maxLineBytes;
    if (this.discarding) {
      const info: OversizedJsonlLine = {
        prefix: this.discardedPrefix,
        observedBytes: this.discardedBytes,
        maxLineBytes,
      };
      this.discarding = false;
      this.discardedBytes = 0;
      this.discardedPrefix = '';
      this.onOversizedLine?.(info);
      return;
    }

    if (this.currentBytes === 0) return;
    const raw = Buffer.concat(this.chunks, this.currentBytes)
      .toString('utf8')
      .replace(/\r$/, '')
      .trim();
    this.chunks = [];
    this.currentBytes = 0;
    if (!raw) return;

    if (
      (raw.startsWith('{') || raw.startsWith('[')) &&
      jsonStructureExceedsMaxDepth(raw, this.maxJsonDepth)
    ) {
      this.onDeepJsonLine?.(raw.slice(0, this.prefixBytes), this.maxJsonDepth);
      return;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        this.onRecord(parsed as Record<string, unknown>, raw);
        return;
      }
    } catch {
      // Non-JSON line (such as CLI extension warnings or banner output).
    }
    this.onNonJsonLine?.(raw);
  }
}

export type CliExitCategory =
  | 'cli_missing'
  | 'protocol_unsupported'
  | 'mcp_config_refused'
  | 'auth_required'
  | 'aborted'
  | 'timeout'
  | 'spawn_failed'
  | 'unexpected_exit';

export interface CliExitClassification {
  readonly category: CliExitCategory;
  readonly recoverable: boolean;
  readonly detail: string;
}

export function trimDiagnosticTail(
  stderr: string,
  maxChars = STDERR_DIAGNOSTIC_MAX_CHARS,
): string {
  const cleaned = stderr.trim();
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(-maxChars);
}

export function classifyCliExit(input: {
  readonly cliId: string;
  readonly exitCode?: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly spawnError?: Error | null;
  readonly stderr?: string;
  readonly aborted?: boolean;
  readonly timedOut?: boolean;
}): CliExitClassification {
  const detail = trimDiagnosticTail(
    input.stderr || input.spawnError?.message || '',
  );
  const lower = detail.toLowerCase();

  if (input.aborted) {
    return {
      category: 'aborted',
      recoverable: true,
      detail: detail || `${input.cliId} turn interrupted`,
    };
  }
  if (input.timedOut) {
    return {
      category: 'timeout',
      recoverable: true,
      detail: detail || `${input.cliId} turn timed out`,
    };
  }

  const errno = (input.spawnError as NodeJS.ErrnoException | null | undefined)
    ?.code;
  if (
    errno === 'ENOENT' ||
    lower.includes('enoent') ||
    lower.includes('is not recognized as an internal or external command') ||
    lower.includes('command not found')
  ) {
    return {
      category: 'cli_missing',
      recoverable: false,
      detail: detail || `${input.cliId} CLI executable was not found.`,
    };
  }

  if (
    lower.includes('--mcp-config') &&
    (lower.includes('managed') ||
      lower.includes('policy') ||
      lower.includes('disallowed') ||
      lower.includes('refused') ||
      lower.includes('not permitted') ||
      lower.includes('not allowed') ||
      lower.includes('unknown option'))
  ) {
    return {
      category: 'mcp_config_refused',
      recoverable: true,
      detail,
    };
  }

  if (
    lower.includes('unrecognized subcommand') ||
    lower.includes('unknown subcommand') ||
    lower.includes('unknown option') ||
    lower.includes('unexpected argument') ||
    (lower.includes('app-server') &&
      (lower.includes('not found') || lower.includes('invalid')))
  ) {
    return {
      category: 'protocol_unsupported',
      recoverable: true,
      detail,
    };
  }

  if (
    lower.includes('not logged in') ||
    lower.includes('authentication required') ||
    lower.includes('invalid api key') ||
    lower.includes('unauthorized') ||
    lower.includes('401 ')
  ) {
    return {
      category: 'auth_required',
      recoverable: false,
      detail,
    };
  }

  if (input.spawnError) {
    return {
      category: 'spawn_failed',
      recoverable: false,
      detail: detail || input.spawnError.message,
    };
  }

  const exitHint = input.signal
    ? `terminated by ${input.signal}`
    : `exited with code ${String(input.exitCode ?? 'unknown')}`;
  return {
    category: 'unexpected_exit',
    recoverable: true,
    detail: detail
      ? `${input.cliId} ${exitHint}: ${detail}`
      : `${input.cliId} ${exitHint}`,
  };
}

const NESTED_AGENT_ENV_KEYS_TO_STRIP = [
  'CLAUDECODE',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_ENTRYPOINT',
] as const;

export function buildPersistentCliEnv(
  extraEnv?: Readonly<Record<string, string>>,
  envToDelete?: readonly string[],
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = {...process.env};
  for (const key of NESTED_AGENT_ENV_KEYS_TO_STRIP) {
    delete merged[key];
  }
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      merged[key] = value;
    }
  }
  if (envToDelete) {
    for (const key of envToDelete) {
      delete merged[key];
    }
  }
  return merged;
}

/**
 * Attempts a protocol-level graceful interrupt first; escalates to full
 * process-tree termination only if the process does not settle within graceMs.
 */
export async function gracefulInterruptOrReap(options: {
  readonly child: ProcessHandle;
  readonly sendInterrupt: () => boolean | Promise<boolean>;
  readonly waitSettled: Promise<unknown>;
  readonly graceMs?: number;
}): Promise<'graceful' | 'reaped'> {
  const graceMs = Math.max(200, options.graceMs ?? 2_500);
  let sent = false;
  try {
    sent = await options.sendInterrupt();
  } catch {
    sent = false;
  }

  if (sent) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      options.waitSettled.then(
        () => 'graceful' as const,
        () => 'graceful' as const,
      ),
      new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => resolve('timeout'), graceMs);
        timer.unref?.();
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (outcome === 'graceful') {
      return 'graceful';
    }
  }

  await reapProcessTree(options.child).catch(() => false);
  return 'reaped';
}
