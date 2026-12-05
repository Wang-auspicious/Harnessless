/**
 * Native CLI JSONL transcript decoders & incremental byte-offset reader
 * for Pi, Codex, and Claude Code session files.
 */

import {closeSync, existsSync, openSync, readSync, statSync} from 'node:fs';

export type NativeTranscriptBlock =
  | {readonly type: 'text'; readonly text: string}
  | {readonly type: 'thinking'; readonly text: string}
  | {
      readonly type: 'tool-call';
      readonly name: string;
      readonly input?: unknown;
      readonly toolCallId?: string;
    }
  | {
      readonly type: 'tool-result';
      readonly output: string;
      readonly isError?: boolean;
      readonly toolCallId?: string;
    };

export interface NativeTranscriptMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'tool' | 'reasoning' | 'system';
  readonly blocks: readonly NativeTranscriptBlock[];
  readonly timestamp: number | null;
  readonly source: 'transcript';
  readonly stopReason?: string;
  readonly errorMessage?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function toolResultToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(item => {
        const rec = asRecord(item);
        if (!rec) return typeof item === 'string' ? item : '';
        if (typeof rec.text === 'string') return rec.text;
        return JSON.stringify(rec);
      })
      .filter(Boolean)
      .join('\n');
  }
  if (content && typeof content === 'object') return JSON.stringify(content);
  return '';
}

/**
 * Decodes one Pi JSONL session line into a structured NativeTranscriptMessage.
 */
export function decodePiTranscriptLine(
  line: string,
  fallbackId: string,
): NativeTranscriptMessage | null {
  let record: Record<string, unknown> | null = null;
  try {
    record = asRecord(JSON.parse(line));
  } catch {
    return null;
  }
  if (
    !record ||
    (record.type !== 'message' && record.type !== 'custom_message')
  ) {
    return null;
  }

  const id = extractString(record.id) ?? fallbackId;
  const timestamp = parseTimestamp(record.timestamp);

  if (record.type === 'custom_message') {
    if (record.display !== true) return null;
    const text = toolResultToText(record.content).trim();
    if (!text) return null;
    return {
      id,
      role: 'system',
      blocks: [{type: 'text', text}],
      timestamp,
      source: 'transcript',
    };
  }

  const message = asRecord(record.message);
  if (!message) return null;
  const role = extractString(message.role);

  if (role === 'toolResult') {
    return {
      id,
      role: 'tool',
      blocks: [
        {
          type: 'tool-result',
          output: toolResultToText(message.content),
          ...(message.isError === true ? {isError: true} : {}),
          ...(typeof message.toolCallId === 'string'
            ? {toolCallId: message.toolCallId}
            : {}),
        },
      ],
      timestamp,
      source: 'transcript',
    };
  }

  if (role === 'bashExecution' || role === 'pythonExecution') {
    const isBash = role === 'bashExecution';
    const source = isBash ? message.command : message.code;
    const failed =
      message.cancelled === true ||
      (typeof message.exitCode === 'number' && message.exitCode !== 0);
    return {
      id,
      role: 'tool',
      blocks: [
        {
          type: 'tool-call',
          name: isBash ? 'bash' : 'python',
          input: source,
        },
        {
          type: 'tool-result',
          output: typeof message.output === 'string' ? message.output : '',
          ...(failed ? {isError: true} : {}),
        },
      ],
      timestamp,
      source: 'transcript',
    };
  }

  const blocks: NativeTranscriptBlock[] = [];
  if (typeof message.content === 'string' && message.content.trim()) {
    blocks.push({type: 'text', text: message.content});
  } else if (Array.isArray(message.content)) {
    for (const raw of message.content) {
      const part = asRecord(raw);
      if (!part) continue;
      if (
        part.type === 'text' &&
        typeof part.text === 'string' &&
        part.text.trim()
      ) {
        blocks.push({type: 'text', text: part.text});
      } else if (
        part.type === 'thinking' &&
        typeof part.thinking === 'string' &&
        part.thinking.trim()
      ) {
        blocks.push({type: 'thinking', text: part.thinking});
      } else if (part.type === 'toolCall' && typeof part.name === 'string') {
        blocks.push({
          type: 'tool-call',
          name: part.name,
          input: part.arguments ?? part.input,
          ...(typeof part.id === 'string' ? {toolCallId: part.id} : {}),
        });
      }
    }
  }

  const stopReason = extractString(message.stopReason) ?? undefined;
  const errorMessage = extractString(message.errorMessage) ?? undefined;

  if (blocks.length === 0) {
    if (
      role === 'assistant' &&
      (stopReason === 'aborted' || stopReason === 'error')
    ) {
      return {
        id,
        role: 'system',
        blocks: [
          {
            type: 'text',
            text: errorMessage || `Turn ${stopReason}`,
          },
        ],
        timestamp,
        source: 'transcript',
        stopReason,
        errorMessage,
      };
    }
    return null;
  }

  const messageRole =
    role === 'assistant' ? 'assistant' : role === 'user' ? 'user' : 'system';
  return {
    id,
    role: messageRole,
    blocks,
    timestamp,
    source: 'transcript',
    ...(stopReason ? {stopReason} : {}),
    ...(errorMessage ? {errorMessage} : {}),
  };
}

/**
 * Decodes one Codex JSONL rollout line into a structured NativeTranscriptMessage.
 * Mirrors Orca `decodeCodexTranscriptLine` (`transcript-line-decoders-codex.ts:17-140`).
 */
export function decodeCodexTranscriptLine(
  line: string,
  fallbackId: string,
): NativeTranscriptMessage | null {
  let record: Record<string, unknown> | null = null;
  try {
    record = asRecord(JSON.parse(line));
  } catch {
    return null;
  }
  if (!record) return null;

  const timestamp = parseTimestamp(record.timestamp);
  const payload = asRecord(record.payload) ?? record;
  const id =
    extractString(payload.id) ?? extractString(record.id) ?? fallbackId;

  if (record.type === 'response_item' || !record.payload) {
    if (payload.type === 'message') {
      const role =
        payload.role === 'assistant'
          ? 'assistant'
          : payload.role === 'user'
            ? 'user'
            : null;
      if (!role) return null;
      const text = toolResultToText(payload.content).trim();
      if (!text) return null;
      return {
        id,
        role,
        blocks: [{type: 'text', text}],
        timestamp,
        source: 'transcript',
      };
    }
    if (payload.type === 'reasoning') {
      const text =
        extractString(payload.text) ??
        (Array.isArray(payload.summary)
          ? payload.summary
              .map(s => extractString(asRecord(s)?.text))
              .filter(Boolean)
              .join('\n')
          : null);
      if (!text) return null;
      return {
        id,
        role: 'reasoning',
        blocks: [{type: 'thinking', text}],
        timestamp,
        source: 'transcript',
      };
    }
    if (
      payload.type === 'function_call' ||
      payload.type === 'local_shell_call' ||
      payload.type === 'custom_tool_call'
    ) {
      const name = extractString(payload.name) ?? 'shell';
      return {
        id,
        role: 'assistant',
        blocks: [
          {
            type: 'tool-call',
            name,
            input: payload.arguments ?? payload.action ?? payload.input,
            ...(typeof payload.call_id === 'string'
              ? {toolCallId: payload.call_id}
              : {}),
          },
        ],
        timestamp,
        source: 'transcript',
      };
    }
    if (
      payload.type === 'function_call_output' ||
      payload.type === 'custom_tool_call_output'
    ) {
      return {
        id,
        role: 'tool',
        blocks: [
          {
            type: 'tool-result',
            output: toolResultToText(payload.output),
            ...(typeof payload.call_id === 'string'
              ? {toolCallId: payload.call_id}
              : {}),
          },
        ],
        timestamp,
        source: 'transcript',
      };
    }
    return null;
  }

  if (record.type === 'event_msg') {
    if (payload.type === 'turn_aborted') {
      return {
        id,
        role: 'system',
        blocks: [{type: 'text', text: 'Turn interrupted'}],
        timestamp,
        source: 'transcript',
        stopReason: 'aborted',
      };
    }
    if (payload.type === 'user_message' || payload.type === 'agent_message') {
      const text = extractString(payload.message);
      if (!text) return null;
      return {
        id,
        role: payload.type === 'user_message' ? 'user' : 'assistant',
        blocks: [{type: 'text', text}],
        timestamp,
        source: 'transcript',
      };
    }
  }

  return null;
}

export interface IncrementalTranscriptReadResult {
  readonly messages: readonly NativeTranscriptMessage[];
  readonly nextByteOffset: number;
  readonly totalBytes: number;
}

/**
 * Decodes one Claude Code JSONL session line into a structured NativeTranscriptMessage.
 */
export function decodeClaudeTranscriptLine(
  line: string,
  fallbackId: string,
): NativeTranscriptMessage | null {
  let record: Record<string, unknown> | null = null;
  try {
    record = asRecord(JSON.parse(line));
  } catch {
    return null;
  }
  if (!record || record.isMeta === true) return null;
  const type = extractString(record.type);
  if (type !== 'user' && type !== 'assistant') return null;

  const id = extractString(record.uuid) ?? fallbackId;
  const timestamp = parseTimestamp(record.timestamp);
  const message = asRecord(record.message);
  if (!message) return null;

  const blocks: NativeTranscriptBlock[] = [];
  if (typeof message.content === 'string' && message.content.trim()) {
    blocks.push({type: 'text', text: message.content});
  } else if (Array.isArray(message.content)) {
    for (const raw of message.content) {
      const item = asRecord(raw);
      if (!item) continue;
      if (
        item.type === 'text' &&
        typeof item.text === 'string' &&
        item.text.trim()
      ) {
        blocks.push({type: 'text', text: item.text});
      } else if (
        item.type === 'thinking' &&
        typeof item.thinking === 'string' &&
        item.thinking.trim()
      ) {
        blocks.push({type: 'thinking', text: item.thinking});
      } else if (item.type === 'tool_use') {
        blocks.push({
          type: 'tool-call',
          name: extractString(item.name) ?? 'tool',
          input: item.input,
          ...(typeof item.id === 'string' ? {toolCallId: item.id} : {}),
        });
      } else if (item.type === 'tool_result') {
        blocks.push({
          type: 'tool-result',
          output: toolResultToText(item.content),
          ...(item.is_error === true ? {isError: true} : {}),
          ...(typeof item.tool_use_id === 'string'
            ? {toolCallId: item.tool_use_id}
            : {}),
        });
      }
    }
  }
  if (blocks.length === 0) return null;
  const hasOnlyToolResults = blocks.every(b => b.type === 'tool-result');
  return {
    id,
    role: hasOnlyToolResults ? 'tool' : type,
    blocks,
    timestamp,
    source: 'transcript',
  };
}

/**
 * Incremental byte-offset JSONL reader.
 * Reads only newly appended complete lines since `fromByteOffset`.
 */
export function readNativeTranscriptIncremental(
  filePath: string,
  cliId: 'pi' | 'codex' | 'claude',
  fromByteOffset = 0,
): IncrementalTranscriptReadResult {
  if (!filePath || !existsSync(filePath)) {
    return {messages: [], nextByteOffset: fromByteOffset, totalBytes: 0};
  }
  const stat = statSync(filePath);
  const start = fromByteOffset > stat.size ? 0 : Math.max(0, fromByteOffset);
  if (start >= stat.size) {
    return {messages: [], nextByteOffset: start, totalBytes: stat.size};
  }

  const fd = openSync(filePath, 'r');
  let rawBuf: Buffer;
  try {
    const len = stat.size - start;
    rawBuf = Buffer.allocUnsafe(len);
    const bytesRead = readSync(fd, rawBuf, 0, len, start);
    rawBuf = rawBuf.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }

  const lastNewline = rawBuf.lastIndexOf(0x0a);
  if (lastNewline === -1) {
    return {messages: [], nextByteOffset: start, totalBytes: stat.size};
  }

  const completeSlice = rawBuf.subarray(0, lastNewline + 1).toString('utf8');
  const nextByteOffset = start + lastNewline + 1;
  const decoder =
    cliId === 'codex'
      ? decodeCodexTranscriptLine
      : cliId === 'claude'
        ? decodeClaudeTranscriptLine
        : decodePiTranscriptLine;
  const messages: NativeTranscriptMessage[] = [];
  const lines = completeSlice.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]?.trim();
    if (!line) continue;
    const msg = decoder(line, `line-${start}-${idx}`);
    if (msg) messages.push(msg);
  }
  return {messages, nextByteOffset, totalBytes: stat.size};
}

export function detectNativeTranscriptCli(
  modelLabel: string,
  filePath: string,
): 'pi' | 'codex' | 'claude' {
  const raw = `${modelLabel} ${filePath}`.toLowerCase();
  if (raw.includes('codex') || raw.includes('rollout')) return 'codex';
  if (raw.includes('claude')) return 'claude';
  return 'pi';
}
