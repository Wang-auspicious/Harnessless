import {randomUUID} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';
import type {PersistentCliPool} from './persistent-cli/persistent-cli-pool.ts';
import type {
  NativeForkOutcome,
  NativeRewindOutcome,
  PersistentCliId,
} from './persistent-cli/persistent-cli-types.ts';
import {
  getNativeCliHistoryCapabilities,
  type NativeHistoryCapabilities,
} from '../../shared/cli-history-capabilities.ts';

function atomicWriteText(targetPath: string, content: string): void {
  mkdirSync(dirname(targetPath), {recursive: true});
  const tmpPath = `${targetPath}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmpPath, content, {encoding: 'utf8', mode: 0o600});
  renameSync(tmpPath, targetPath);
}

function normalizePromptCompare(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

function extractPiMessageText(entry: Record<string, unknown>): string {
  const msg =
    entry.message && typeof entry.message === 'object'
      ? (entry.message as Record<string, unknown>)
      : null;
  if (!msg) return '';
  const content = msg.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(block => {
        if (!block || typeof block !== 'object') return '';
        const rec = block as Record<string, unknown>;
        return rec.type === 'text' && typeof rec.text === 'string'
          ? rec.text
          : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function extractPiMessageRole(entry: Record<string, unknown>): string {
  if (entry.type !== 'message') return '';
  const msg =
    entry.message && typeof entry.message === 'object'
      ? (entry.message as Record<string, unknown>)
      : null;
  return typeof msg?.role === 'string' ? msg.role : '';
}

function extractClaudeMessageText(entry: Record<string, unknown>): string {
  const msg =
    entry.message && typeof entry.message === 'object'
      ? (entry.message as Record<string, unknown>)
      : null;
  if (!msg) return '';
  const content = msg.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(block => {
        if (!block || typeof block !== 'object') return '';
        const rec = block as Record<string, unknown>;
        return rec.type === 'text' && typeof rec.text === 'string'
          ? rec.text
          : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function isClaudeSyntheticMetaEntry(entry: Record<string, unknown>): boolean {
  if (entry.isMeta === true) return true;
  const text = extractClaudeMessageText(entry).trim();
  return text.startsWith('<local-command-caveat>');
}

export interface JsonlSliceResult {
  readonly ok: boolean;
  readonly outputFile?: string;
  readonly newSessionId?: string;
  readonly keptEntries: number;
  readonly matchedEntryId?: string;
  readonly removedText?: string;
  readonly reason?: string;
}

/**
 * Slices a native Pi CLI `.jsonl` session tree cleanly:
 * - `mode: 'before'` keeps only ancestors strictly before the matched user entry (Rewind).
 * - `mode: 'at'` keeps ancestors through the matched entry and its turn tail (Fork).
 */
export function slicePiJsonlSession(input: {
  readonly sessionFile: string;
  readonly mode: 'before' | 'at';
  readonly targetText?: string;
  readonly entryId?: string;
  readonly userTurnIndex?: number;
  readonly outputFile: string;
}): JsonlSliceResult {
  if (!input.sessionFile || !existsSync(input.sessionFile)) {
    return {ok: false, keptEntries: 0, reason: 'Pi session file not found.'};
  }
  const rawLines = readFileSync(input.sessionFile, 'utf8')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  let header: Record<string, unknown> | null = null;
  const entries: Array<Record<string, unknown>> = [];
  const byId = new Map<string, Record<string, unknown>>();
  for (const line of rawLines) {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (parsed.type === 'session') {
        header = parsed;
      } else {
        entries.push(parsed);
        if (typeof parsed.id === 'string' && parsed.id) {
          byId.set(parsed.id, parsed);
        }
      }
    } catch {
      // Skip malformed trailing partial frame.
    }
  }

  if (entries.length === 0) {
    return {
      ok: false,
      keptEntries: 0,
      reason: 'Pi session file has no entries.',
    };
  }

  // Reconstruct active branch from latest entry back to root so old dead branches never confuse matching.
  const activeBranch: Array<Record<string, unknown>> = [];
  const seenIds = new Set<string>();
  let cursor: Record<string, unknown> | undefined = entries[entries.length - 1];
  while (cursor) {
    const cid = typeof cursor.id === 'string' ? cursor.id : '';
    if (cid && seenIds.has(cid)) break;
    if (cid) seenIds.add(cid);
    activeBranch.push(cursor);
    const parentId =
      typeof cursor.parentId === 'string' && cursor.parentId
        ? cursor.parentId
        : '';
    cursor = parentId ? byId.get(parentId) : undefined;
  }
  activeBranch.reverse();
  const branch = activeBranch.length > 0 ? activeBranch : entries;

  const wantedText = input.targetText
    ? normalizePromptCompare(input.targetText)
    : '';
  let targetIdx = -1;

  if (input.entryId) {
    targetIdx = branch.findIndex(e => e.id === input.entryId);
  }
  if (targetIdx < 0 && wantedText) {
    for (let i = branch.length - 1; i >= 0; i -= 1) {
      const e = branch[i]!;
      const role = extractPiMessageRole(e);
      if (input.mode === 'before' && role !== 'user') continue;
      if (input.mode === 'at' && role !== 'user' && role !== 'assistant') {
        continue;
      }
      const txt = normalizePromptCompare(extractPiMessageText(e));
      if (!txt) continue;
      if (
        txt === wantedText ||
        txt.endsWith(wantedText) ||
        wantedText.endsWith(txt)
      ) {
        targetIdx = i;
        break;
      }
    }
  }
  if (targetIdx < 0 && typeof input.userTurnIndex === 'number') {
    let seenUsers = 0;
    for (let i = 0; i < branch.length; i += 1) {
      if (extractPiMessageRole(branch[i]!) === 'user') {
        if (seenUsers === input.userTurnIndex) {
          targetIdx = i;
          break;
        }
        seenUsers += 1;
      }
    }
  }

  if (targetIdx < 0) {
    return {
      ok: false,
      keptEntries: 0,
      reason: 'Could not locate target message in Pi native transcript.',
    };
  }

  const targetEntry = branch[targetIdx]!;
  let kept: Array<Record<string, unknown>>;
  if (input.mode === 'before') {
    kept = branch.slice(0, targetIdx);
  } else {
    // Inclusive fork: if anchoring on an assistant message, include up to right before the next user message.
    const role = extractPiMessageRole(targetEntry);
    let endIdx = targetIdx + 1;
    if (role === 'assistant') {
      while (
        endIdx < branch.length &&
        extractPiMessageRole(branch[endIdx]!) !== 'user'
      ) {
        endIdx += 1;
      }
    }
    kept = branch.slice(0, endIdx);
  }

  const newSessionId = randomUUID();
  const nextHeader: Record<string, unknown> = {
    type: 'session',
    version: typeof header?.version === 'number' ? header.version : 3,
    id: newSessionId,
    timestamp: new Date().toISOString(),
    cwd: typeof header?.cwd === 'string' ? header.cwd : process.cwd(),
    parentSession: input.sessionFile,
  };
  const outLines = [
    JSON.stringify(nextHeader),
    ...kept.map(e => JSON.stringify(e)),
  ];
  atomicWriteText(input.outputFile, outLines.join('\n') + '\n');

  return {
    ok: true,
    outputFile: input.outputFile,
    newSessionId,
    keptEntries: kept.length,
    matchedEntryId:
      typeof targetEntry.id === 'string' ? targetEntry.id : undefined,
    removedText: extractPiMessageText(targetEntry),
  };
}

/**
 * Slices a native Claude CLI `.jsonl` session by its `uuid`/`parentUuid` chain
 * into a fresh `<newUuid>.jsonl` file so `--resume <newUuid>` restores exact context.
 */
export function sliceClaudeJsonlSession(input: {
  readonly sessionFile: string;
  readonly mode: 'before' | 'at';
  readonly targetText?: string;
  readonly entryId?: string;
  readonly userTurnIndex?: number;
  readonly outputDir?: string;
}): JsonlSliceResult {
  if (!input.sessionFile || !existsSync(input.sessionFile)) {
    return {
      ok: false,
      keptEntries: 0,
      reason: 'Claude session file not found.',
    };
  }
  const rawLines = readFileSync(input.sessionFile, 'utf8')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  const entries: Array<Record<string, unknown>> = [];
  const byUuid = new Map<string, Record<string, unknown>>();
  for (const line of rawLines) {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      entries.push(parsed);
      if (typeof parsed.uuid === 'string' && parsed.uuid) {
        byUuid.set(parsed.uuid, parsed);
      }
    } catch {
      // Skip partial trailing frame.
    }
  }
  if (entries.length === 0) {
    return {
      ok: false,
      keptEntries: 0,
      reason: 'Claude session file has no entries.',
    };
  }

  const wantedText = input.targetText
    ? normalizePromptCompare(input.targetText)
    : '';
  let targetIdx = -1;
  if (input.entryId) {
    targetIdx = entries.findIndex(e => e.uuid === input.entryId);
  }
  if (targetIdx < 0 && wantedText) {
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const e = entries[i]!;
      if (isClaudeSyntheticMetaEntry(e)) continue;
      const type = typeof e.type === 'string' ? e.type : '';
      if (input.mode === 'before' && type !== 'user') continue;
      if (input.mode === 'at' && type !== 'user' && type !== 'assistant') {
        continue;
      }
      const txt = normalizePromptCompare(extractClaudeMessageText(e));
      if (!txt) continue;
      if (
        txt === wantedText ||
        txt.endsWith(wantedText) ||
        wantedText.endsWith(txt)
      ) {
        targetIdx = i;
        break;
      }
    }
  }
  if (targetIdx < 0 && typeof input.userTurnIndex === 'number') {
    let seenUsers = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i]!;
      if (e.type === 'user' && !isClaudeSyntheticMetaEntry(e)) {
        if (seenUsers === input.userTurnIndex) {
          targetIdx = i;
          break;
        }
        seenUsers += 1;
      }
    }
  }
  if (targetIdx < 0) {
    return {
      ok: false,
      keptEntries: 0,
      reason: 'Could not locate target message in Claude native transcript.',
    };
  }

  const target = entries[targetIdx]!;
  let kept: Array<Record<string, unknown>>;
  if (input.mode === 'before') {
    const parentUuid =
      typeof target.parentUuid === 'string' && target.parentUuid
        ? target.parentUuid
        : null;
    if (parentUuid && byUuid.has(parentUuid)) {
      const chain: Array<Record<string, unknown>> = [];
      const seen = new Set<string>();
      let cur: Record<string, unknown> | undefined = byUuid.get(parentUuid);
      while (cur) {
        const u = typeof cur.uuid === 'string' ? cur.uuid : '';
        if (u && seen.has(u)) break;
        if (u) seen.add(u);
        chain.push(cur);
        const parentUuid: string =
          typeof cur.parentUuid === 'string' && cur.parentUuid
            ? cur.parentUuid
            : '';
        cur = parentUuid ? byUuid.get(parentUuid) : undefined;
      }
      chain.reverse();
      kept = chain;
    } else {
      kept = entries.slice(0, targetIdx);
    }
  } else {
    let endIdx = targetIdx + 1;
    if (target.type === 'assistant') {
      while (
        endIdx < entries.length &&
        !(
          entries[endIdx]!.type === 'user' &&
          !isClaudeSyntheticMetaEntry(entries[endIdx]!)
        )
      ) {
        endIdx += 1;
      }
    }
    kept = entries.slice(0, endIdx);
  }

  const newSessionId = randomUUID();
  const destDir = input.outputDir || dirname(input.sessionFile);
  const outputFile = join(destDir, `${newSessionId}.jsonl`);
  const rewritten = kept.map(e =>
    JSON.stringify({
      ...e,
      sessionId: newSessionId,
    }),
  );
  atomicWriteText(
    outputFile,
    rewritten.join('\n') + (rewritten.length ? '\n' : ''),
  );
  return {
    ok: true,
    outputFile,
    newSessionId,
    keptEntries: kept.length,
    matchedEntryId: typeof target.uuid === 'string' ? target.uuid : undefined,
    removedText: extractClaudeMessageText(target),
  };
}

export async function executeNativeRewind(input: {
  readonly pool?: PersistentCliPool | null;
  readonly poolKey?: string;
  readonly sessionPrefix?: string;
  readonly cliId?: string | null;
  readonly sessionFile?: string | null;
  readonly providerSessionId?: string | null;
  readonly targetText?: string;
  readonly entryId?: string;
  readonly userTurnIndex?: number;
  readonly outputDir: string;
}): Promise<NativeRewindOutcome> {
  const cli = (input.cliId ?? '').trim().toLowerCase() as PersistentCliId | '';
  const caps: NativeHistoryCapabilities = getNativeCliHistoryCapabilities(cli);
  if (!caps.rewind) {
    return {
      ok: false,
      reason: `CLI ${cli || 'unknown'} does not support rewind.`,
    };
  }

  const liveHandle = input.pool
    ? ((input.poolKey ? input.pool.getAliveHandle(input.poolKey) : null) ??
      (input.sessionPrefix
        ? input.pool.findAliveHandleByPrefix(input.sessionPrefix)
        : null))
    : null;

  if (liveHandle && !liveHandle.isRunning && liveHandle.rewindBeforeMessage) {
    const rpcOutcome = await liveHandle.rewindBeforeMessage({
      targetText: input.targetText,
      entryId: input.entryId,
      turnIndex: input.userTurnIndex,
    });
    if (rpcOutcome.ok) {
      return rpcOutcome;
    }
  }

  if (input.pool) {
    if (input.poolKey) {
      await input.pool.invalidate(input.poolKey).catch(() => {});
    }
    if (input.sessionPrefix) {
      await input.pool
        .invalidateBySessionPrefix(input.sessionPrefix)
        .catch(() => {});
    }
  }

  if (cli === 'pi' && input.sessionFile && existsSync(input.sessionFile)) {
    const outputFile = join(
      input.outputDir,
      `pi-rewind-${randomUUID().slice(0, 12)}.jsonl`,
    );
    const sliced = slicePiJsonlSession({
      sessionFile: input.sessionFile,
      mode: 'before',
      targetText: input.targetText,
      entryId: input.entryId,
      userTurnIndex: input.userTurnIndex,
      outputFile,
    });
    return sliced.ok
      ? {
          ok: true,
          newSessionFile: sliced.outputFile,
          newProviderSessionId: sliced.newSessionId,
          removedText: sliced.removedText,
        }
      : {ok: false, reason: sliced.reason};
  }

  if (cli === 'claude') {
    if (!input.sessionFile || !existsSync(input.sessionFile)) {
      return {
        ok: false,
        reason:
          'Claude offline rewind requires an existing native transcript file.',
      };
    }
    const sliced = sliceClaudeJsonlSession({
      sessionFile: input.sessionFile,
      mode: 'before',
      targetText: input.targetText,
      entryId: input.entryId,
      userTurnIndex: input.userTurnIndex,
    });
    return sliced.ok
      ? {
          ok: true,
          newSessionFile: sliced.outputFile,
          newProviderSessionId: sliced.newSessionId,
          removedText: sliced.removedText,
        }
      : {ok: false, reason: sliced.reason};
  }

  // Codex offline / no live transcript file: clear binding so next turn starts cleanly.
  return {
    ok: true,
    resetSession: true,
  };
}

export async function executeNativeFork(input: {
  readonly pool?: PersistentCliPool | null;
  readonly poolKey?: string;
  readonly sessionPrefix?: string;
  readonly cliId?: string | null;
  readonly sessionFile?: string | null;
  readonly providerSessionId?: string | null;
  readonly targetText?: string;
  readonly entryId?: string;
  readonly userTurnIndex?: number;
  readonly outputDir: string;
}): Promise<NativeForkOutcome> {
  const cli = (input.cliId ?? '').trim().toLowerCase() as PersistentCliId | '';
  const caps = getNativeCliHistoryCapabilities(cli);
  if (!caps.fork) {
    return {
      ok: false,
      reason: `CLI ${cli || 'unknown'} does not support fork.`,
    };
  }

  if (cli === 'pi' && input.sessionFile && existsSync(input.sessionFile)) {
    const outputFile = join(
      input.outputDir,
      `pi-fork-${randomUUID().slice(0, 12)}.jsonl`,
    );
    const sliced = slicePiJsonlSession({
      sessionFile: input.sessionFile,
      mode: 'at',
      targetText: input.targetText,
      entryId: input.entryId,
      userTurnIndex: input.userTurnIndex,
      outputFile,
    });
    return sliced.ok
      ? {
          ok: true,
          newSessionFile: sliced.outputFile,
          newProviderSessionId: sliced.newSessionId,
        }
      : {ok: false, reason: sliced.reason};
  }

  if (cli === 'claude' && input.sessionFile && existsSync(input.sessionFile)) {
    const sliced = sliceClaudeJsonlSession({
      sessionFile: input.sessionFile,
      mode: 'at',
      targetText: input.targetText,
      entryId: input.entryId,
      userTurnIndex: input.userTurnIndex,
    });
    return sliced.ok
      ? {
          ok: true,
          newSessionFile: sliced.outputFile,
          newProviderSessionId: sliced.newSessionId,
        }
      : {ok: false, reason: sliced.reason};
  }

  const liveHandle = input.pool
    ? ((input.poolKey ? input.pool.getAliveHandle(input.poolKey) : null) ??
      (input.sessionPrefix
        ? input.pool.findAliveHandleByPrefix(input.sessionPrefix)
        : null))
    : null;
  if (liveHandle && !liveHandle.isRunning && liveHandle.forkAtMessage) {
    const outcome = await liveHandle.forkAtMessage({
      targetText: input.targetText,
      entryId: input.entryId,
    });
    if (outcome.ok) return outcome;
  }

  return {ok: false, reason: 'No native transcript available for fork.'};
}

/**
 * Forks an entire existing native CLI session up to its latest active tip into a
 * fresh isolated session file/UUID so a discussion group member inherits all prior
 * project-home exploration without ever mutating the original home transcript.
 */
export function cloneNativeSessionAtTail(input: {
  readonly cliId?: string | null;
  readonly sourceSessionFile?: string | null;
  readonly outputFile?: string;
  readonly outputDir?: string;
}): NativeForkOutcome {
  const cli = (input.cliId ?? '').trim().toLowerCase();
  const sourceFile = (input.sourceSessionFile ?? '').trim();
  if (!sourceFile || !existsSync(sourceFile)) {
    return {ok: false, reason: 'Source native session file does not exist.'};
  }

  if (cli === 'pi') {
    const raw = readFileSync(sourceFile, 'utf8');
    const lines = raw
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean);
    let header: Record<string, unknown> | null = null;
    const entries: Array<Record<string, unknown>> = [];
    const byId = new Map<string, Record<string, unknown>>();
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (!header && parsed.type === 'session') {
          header = parsed;
        } else {
          entries.push(parsed);
          if (typeof parsed.id === 'string' && parsed.id) {
            byId.set(parsed.id, parsed);
          }
        }
      } catch {
        // Ignore trailing truncated frame.
      }
    }
    if (entries.length === 0) {
      return {ok: false, reason: 'Source Pi session has no entries.'};
    }

    const activeBranch: Array<Record<string, unknown>> = [];
    const seenIds = new Set<string>();
    let cursor: Record<string, unknown> | undefined =
      entries[entries.length - 1];
    while (cursor) {
      const cid = typeof cursor.id === 'string' ? cursor.id : '';
      if (cid && seenIds.has(cid)) break;
      if (cid) seenIds.add(cid);
      activeBranch.push(cursor);
      const parentId =
        typeof cursor.parentId === 'string' && cursor.parentId
          ? cursor.parentId
          : '';
      cursor = parentId ? byId.get(parentId) : undefined;
    }
    activeBranch.reverse();
    const kept = activeBranch.length > 0 ? activeBranch : entries;

    const newSessionId = randomUUID();
    const targetFile =
      input.outputFile?.trim() ||
      join(
        input.outputDir?.trim() || dirname(sourceFile),
        `pi-fork-${newSessionId.slice(0, 12)}.jsonl`,
      );
    const nextHeader: Record<string, unknown> = {
      type: 'session',
      version: typeof header?.version === 'number' ? header.version : 3,
      id: newSessionId,
      timestamp: new Date().toISOString(),
      cwd: typeof header?.cwd === 'string' ? header.cwd : process.cwd(),
      parentSession: sourceFile,
    };
    const outLines = [
      JSON.stringify(nextHeader),
      ...kept.map(e => JSON.stringify(e)),
    ];
    atomicWriteText(targetFile, outLines.join('\n') + '\n');
    return {
      ok: true,
      newSessionFile: targetFile,
      newProviderSessionId: newSessionId,
    };
  }

  if (cli === 'claude' || cli === 'claude-code') {
    const raw = readFileSync(sourceFile, 'utf8');
    const lines = raw
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean);
    const entries: Array<Record<string, unknown>> = [];
    const byUuid = new Map<string, Record<string, unknown>>();
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        entries.push(parsed);
        if (typeof parsed.uuid === 'string' && parsed.uuid) {
          byUuid.set(parsed.uuid, parsed);
        }
      } catch {
        // Ignore partial line.
      }
    }
    if (entries.length === 0) {
      return {ok: false, reason: 'Source Claude session has no entries.'};
    }

    let tip: Record<string, unknown> | undefined;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const e = entries[i]!;
      if (typeof e.uuid === 'string' && e.uuid) {
        tip = e;
        break;
      }
    }
    let kept: Array<Record<string, unknown>>;
    if (tip) {
      const chain: Array<Record<string, unknown>> = [];
      const seen = new Set<string>();
      let cur: Record<string, unknown> | undefined = tip;
      while (cur) {
        const u = typeof cur.uuid === 'string' ? cur.uuid : '';
        if (u && seen.has(u)) break;
        if (u) seen.add(u);
        chain.push(cur);
        const parentUuid: string =
          typeof cur.parentUuid === 'string' && cur.parentUuid
            ? cur.parentUuid
            : '';
        cur = parentUuid ? byUuid.get(parentUuid) : undefined;
      }
      chain.reverse();
      kept = chain;
    } else {
      kept = entries;
    }

    const newSessionId = randomUUID();
    const targetDir = input.outputDir?.trim() || dirname(sourceFile);
    const targetFile =
      input.outputFile?.trim() || join(targetDir, `${newSessionId}.jsonl`);
    const rewritten = kept.map(e => ({...e, sessionId: newSessionId}));
    atomicWriteText(
      targetFile,
      rewritten.map(e => JSON.stringify(e)).join('\n') + '\n',
    );
    return {
      ok: true,
      newSessionFile: targetFile,
      newProviderSessionId: newSessionId,
    };
  }

  return {
    ok: false,
    reason: `CLI ${cli || 'unknown'} does not support offline tail-fork.`,
  };
}
