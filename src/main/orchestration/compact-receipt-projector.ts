import type {DatabaseSync} from 'node:sqlite';
import {checkDiagnostic} from '../verification/testing/check-diagnostic.ts';
import type {
  CompactDispatchReceipt,
  CompactReceiptNextAction,
  CompactReceiptOutcome,
  WorkerTranscriptPointer,
} from './types.ts';

export const COMPACT_DIAGNOSTIC_MAX_CHARS = 180;
export const COMPACT_RECEIPT_MAX_CHARS = 450;
export const COMPACT_BATCH_MAX_CHARS = 4_000;
export const COMPACT_BATCH_FOLD_THRESHOLD = 8;
export const COMPACT_LEGACY_BODY_EXCERPT_CHARS = 300;
export const DOMAIN_EVENTS_DIGEST_MAX_CHARS = 1_200;

const DIAGNOSTIC_ERROR_LINE_RE =
  /\b(?:AssertionError|TypeError|ReferenceError|SyntaxError|RangeError|Error|FAIL|FAILED|ERR_[A-Z0-9_]+|TS\d{4,5}|Exception)\b|^\s*(?:✗|×|error:|fatal:)/i;

const VALID_OUTCOMES: ReadonlySet<CompactReceiptOutcome> = new Set([
  'succeeded',
  'failed_verifiable',
  'blocked_question',
  'blocked_permission',
  'blocked_spec_conflict',
  'stalled_recovered',
  'circuit_broken',
]);

const VALID_NEXT_ACTIONS: ReadonlySet<CompactReceiptNextAction> = new Set([
  'promote_downstream',
  'advance_group_next_card',
  'steer_retry_once',
  'answer_question',
  'review_permission_card',
  'open_spec_amendment_card',
  'await_human_breaker_reset',
]);

export interface BuildCompactDispatchReceiptInput {
  readonly dispatchId: string;
  readonly taskId: string;
  readonly taskCode?: string | null;
  readonly executionGroupId?: string | null;
  readonly threadId?: string | null;
  readonly assigneeBotId: string;
  readonly outcome: CompactReceiptOutcome;
  readonly commitSha?: string | null;
  readonly checkpointId?: string | null;
  readonly changedFiles?: readonly string[];
  readonly changedFilesCount?: number;
  readonly outOfScopeFiles?: readonly string[];
  readonly outOfScopeCount?: number;
  readonly diffStat?: string | null;
  readonly verifyCommand?: string | null;
  readonly verifyExitCode?: number | null;
  readonly verifyOutput?: string | null;
  readonly verifyStdout?: string | null;
  readonly verifyStderr?: string | null;
  readonly diagnosticHead?: string | null;
  readonly remainingBudget?: {
    readonly business: number;
    readonly acceptance: number;
    readonly task: number;
  } | null;
  readonly nextAction?: CompactReceiptNextAction;
  readonly hasMoreGroupCards?: boolean;
  readonly canAutoContinue?: boolean;
  readonly transcriptRef?: Partial<WorkerTranscriptPointer> | null;
  readonly totalChars?: number;
}

export interface SynthesizeLegacyCompactReceiptInput {
  readonly dispatchId: string;
  readonly taskId: string;
  readonly title?: string | null;
  readonly threadId?: string | null;
  readonly assigneeHandle: string;
  readonly status: string;
  readonly resultJson?: string | null;
  readonly lastFailure?: string | null;
  readonly body?: string | null;
  readonly bodyCodePoints?: number;
}

export interface CompactBatchFoldedSummary {
  readonly kind: 'folded_succeeded_summary';
  readonly outcome: 'succeeded';
  readonly count: number;
  readonly taskCodes: readonly string[];
  readonly dispatchIds: readonly string[];
  readonly changedFilesTotal: number;
  readonly nextAction: CompactReceiptNextAction;
  readonly summary: string;
}

export interface CompactBatchOverflowFailedSummary {
  readonly kind: 'overflow_failed_summary';
  readonly outcome: 'failed_verifiable';
  readonly overflowFailedCount: number;
  readonly sampleDispatchIds: readonly string[];
  readonly summary: string;
}

export interface ProjectedCompactBatch {
  readonly items: readonly CompactDispatchReceipt[];
  readonly foldedSummary: CompactBatchFoldedSummary | null;
  readonly overflowFailedSummary?: CompactBatchOverflowFailedSummary | null;
  readonly serialized: string;
  readonly totalChars: number;
  readonly totalCount: number;
  readonly failedCount: number;
  readonly succeededCount: number;
  readonly foldedCount: number;
}

export interface AppendDomainEventInput {
  readonly sessionId?: string | null;
  readonly changeId?: string | null;
  readonly taskCode?: string | null;
  readonly domainTags?: readonly string[];
  readonly files?: readonly string[];
  readonly eventKind: string;
  readonly summary: string;
  readonly commitSha?: string | null;
  readonly createdAt?: string;
}

export interface DomainEventRecord {
  readonly seq: number;
  readonly sessionId: string | null;
  readonly changeId: string | null;
  readonly taskCode: string | null;
  readonly domainTags: readonly string[];
  readonly eventKind: string;
  readonly summary: string;
  readonly commitSha: string | null;
  readonly createdAt: string;
}

export interface BotDomainEventsDelta {
  readonly botId: string;
  readonly sessionId: string;
  readonly previousCursorSeq: number;
  readonly latestSeq: number;
  readonly events: readonly DomainEventRecord[];
  readonly digest: string;
  readonly readOnly: true;
}

interface CompactWireObject {
  dispatchId: string;
  taskId?: string;
  taskCode?: string;
  executionGroupId?: string;
  threadId?: string;
  assigneeBotId?: string;
  outcome: CompactReceiptOutcome;
  commitSha?: string;
  checkpointId?: string;
  changedFilesCount?: number;
  outOfScopeCount?: number;
  diffStat?: string;
  verifyCommand?: string;
  verifyExitCode?: number;
  diagnosticHead?: string;
  remainingBudget?: {
    business: number;
    acceptance: number;
    task: number;
  };
  nextAction: CompactReceiptNextAction;
  transcriptRef?: {
    sessionFile?: string;
    providerSessionId?: string;
    startByteOffset?: number;
    totalChars: number;
  };
}

export function countCodePoints(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
    count += 1;
  }
  return count;
}

export function sliceCodePoints(
  text: string,
  start: number,
  count: number,
): string {
  if (count <= 0 || !text) return '';
  const safeStart = Math.max(0, start);
  let cpIndex = 0;
  let startUnit = text.length;
  let endUnit = text.length;
  const targetEnd = safeStart + count;
  for (let i = 0; i < text.length; i += 1) {
    if (cpIndex === safeStart) startUnit = i;
    if (cpIndex === targetEnd) {
      endUnit = i;
      break;
    }
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
    cpIndex += 1;
  }
  if (cpIndex <= safeStart) return '';
  return text.slice(startUnit, endUnit);
}

export function truncateUnicodeSafe(
  text: string,
  maxUnits: number,
  suffix = '…',
): string {
  if (maxUnits <= 0) return '';
  if (text.length <= maxUnits) return text;
  if (maxUnits <= suffix.length) {
    return sliceCodePoints(suffix, 0, maxUnits);
  }
  let end = maxUnits - suffix.length;
  if (end > 0) {
    const lastCode = text.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1;
    }
  }
  return text.slice(0, Math.max(0, end)).trimEnd() + suffix;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function normalizeBotId(handleOrId: string): string {
  const trimmed = handleOrId.trim();
  if (!trimmed) return 'worker';
  if (trimmed.startsWith('bot:')) {
    const rest = trimmed.slice(4);
    const firstSegment = rest.split(':')[0]?.trim();
    return firstSegment || rest || 'worker';
  }
  return trimmed;
}

export function extractTaskCodeFromText(
  text: string | null | undefined,
): string | null {
  if (!text) return null;
  const match = text.match(/\b(?:Task\s+|T)?(\d+(?:\.\d+){1,3})\b/i);
  return match?.[1] ?? null;
}

export function normalizeDiffStat(
  diffStat: string | null | undefined,
  changedFilesCount: number,
): string {
  const raw = (diffStat ?? '').trim();
  if (raw) {
    const summaryLine = raw
      .split(/\r?\n/)
      .map(line => line.trim())
      .reverse()
      .find(
        line =>
          /\d+\s+files?\s+changed/i.test(line) || /\+\d+\s+-\d+/.test(line),
      );
    if (summaryLine) {
      const filesMatch = summaryLine.match(/(\d+)\s+files?\s+changed/i);
      const insMatch = summaryLine.match(/(\d+)\s+insertions?\(\+\)/i);
      const delMatch = summaryLine.match(/(\d+)\s+deletions?\(-\)/i);
      if (filesMatch) {
        const files = Number(filesMatch[1]);
        const ins = insMatch ? Number(insMatch[1]) : 0;
        const del = delMatch ? Number(delMatch[1]) : 0;
        return `+${ins} -${del} across ${files} ${files === 1 ? 'file' : 'files'}`;
      }
      return truncateUnicodeSafe(collapseWhitespace(summaryLine), 48);
    }
    return truncateUnicodeSafe(collapseWhitespace(raw), 48);
  }
  return `${Math.max(0, changedFilesCount)} ${changedFilesCount === 1 ? 'file' : 'files'}`;
}

export function extractDiagnosticHead(
  input: {
    readonly diagnosticHead?: string | null;
    readonly verifyStderr?: string | null;
    readonly verifyStdout?: string | null;
    readonly verifyOutput?: string | null;
    readonly fallbackText?: string | null;
  },
  maxChars = COMPACT_DIAGNOSTIC_MAX_CHARS,
): string | null {
  const explicit = collapseWhitespace(input.diagnosticHead ?? '');
  if (explicit) {
    return truncateUnicodeSafe(explicit, maxChars);
  }

  const combined = checkDiagnostic(
    {
      stderr: input.verifyStderr,
      stdout: input.verifyStdout ?? input.verifyOutput,
    },
    maxChars * 4,
  );
  const candidatePool = combined || (input.fallbackText ?? '').trim();
  if (!candidatePool) return null;

  const lines = candidatePool
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const prioritized =
    lines.find(line => DIAGNOSTIC_ERROR_LINE_RE.test(line)) ??
    lines[0] ??
    candidatePool;
  const cleaned = collapseWhitespace(prioritized);
  if (!cleaned) return null;
  return truncateUnicodeSafe(cleaned, maxChars);
}

export function computeCompactNextAction(input: {
  readonly outcome: CompactReceiptOutcome;
  readonly executionGroupId?: string | null;
  readonly hasMoreGroupCards?: boolean;
  readonly remainingBudget?: CompactDispatchReceipt['remainingBudget'];
  readonly canAutoContinue?: boolean;
}): CompactReceiptNextAction {
  switch (input.outcome) {
    case 'succeeded':
    case 'stalled_recovered':
      return input.executionGroupId && input.hasMoreGroupCards
        ? 'advance_group_next_card'
        : 'promote_downstream';
    case 'blocked_question':
      return 'answer_question';
    case 'blocked_permission':
      return 'review_permission_card';
    case 'blocked_spec_conflict':
      return 'open_spec_amendment_card';
    case 'circuit_broken':
      return 'await_human_breaker_reset';
    case 'failed_verifiable': {
      const budgetExhausted =
        input.remainingBudget !== null &&
        input.remainingBudget !== undefined &&
        (input.remainingBudget.task <= 0 ||
          (input.remainingBudget.business <= 0 &&
            input.remainingBudget.acceptance <= 0));
      if (input.canAutoContinue === false || budgetExhausted) {
        return 'await_human_breaker_reset';
      }
      return 'steer_retry_once';
    }
  }
}

export function buildCompactDispatchReceipt(
  input: BuildCompactDispatchReceiptInput,
): CompactDispatchReceipt {
  const changedFilesCount = Math.max(
    0,
    Math.floor(input.changedFilesCount ?? input.changedFiles?.length ?? 0),
  );
  const outOfScopeCount = Math.max(
    0,
    Math.floor(input.outOfScopeCount ?? input.outOfScopeFiles?.length ?? 0),
  );
  const rawSha = (input.commitSha ?? '').trim();
  const commitSha = rawSha ? rawSha.slice(0, 8) : null;
  const verifyCommandRaw = collapseWhitespace(input.verifyCommand ?? '');
  const verifyCommand = verifyCommandRaw
    ? truncateUnicodeSafe(verifyCommandRaw, 96)
    : null;
  const verifyExitCode =
    typeof input.verifyExitCode === 'number' &&
    Number.isFinite(input.verifyExitCode)
      ? Math.trunc(input.verifyExitCode)
      : null;
  const diagnosticHead =
    input.outcome === 'succeeded' && !input.diagnosticHead
      ? null
      : extractDiagnosticHead({
          diagnosticHead: input.diagnosticHead,
          verifyStderr: input.verifyStderr,
          verifyStdout: input.verifyStdout,
          verifyOutput: input.verifyOutput,
        });
  const remainingBudget = input.remainingBudget
    ? {
        business: Math.max(0, Math.floor(input.remainingBudget.business)),
        acceptance: Math.max(0, Math.floor(input.remainingBudget.acceptance)),
        task: Math.max(0, Math.floor(input.remainingBudget.task)),
      }
    : null;
  const nextAction =
    input.nextAction ??
    computeCompactNextAction({
      outcome: input.outcome,
      executionGroupId: input.executionGroupId,
      hasMoreGroupCards: input.hasMoreGroupCards,
      remainingBudget,
      canAutoContinue: input.canAutoContinue,
    });
  const transcriptRef: WorkerTranscriptPointer = {
    sessionFile: input.transcriptRef?.sessionFile?.trim() || null,
    providerSessionId: input.transcriptRef?.providerSessionId?.trim() || null,
    ...(typeof input.transcriptRef?.startByteOffset === 'number' &&
    Number.isFinite(input.transcriptRef.startByteOffset)
      ? {
          startByteOffset: Math.max(
            0,
            Math.floor(input.transcriptRef.startByteOffset),
          ),
        }
      : {}),
    totalChars: Math.max(
      0,
      Math.floor(input.transcriptRef?.totalChars ?? input.totalChars ?? 0),
    ),
  };

  return {
    dispatchId: input.dispatchId,
    taskId: input.taskId,
    taskCode: input.taskCode?.trim() || null,
    executionGroupId: input.executionGroupId?.trim() || null,
    threadId: input.threadId?.trim() || null,
    assigneeBotId: normalizeBotId(input.assigneeBotId),
    outcome: input.outcome,
    commitSha,
    checkpointId: input.checkpointId?.trim() || null,
    changedFilesCount,
    outOfScopeCount,
    diffStat: normalizeDiffStat(input.diffStat, changedFilesCount),
    verifyCommand,
    verifyExitCode,
    diagnosticHead,
    remainingBudget,
    nextAction,
    transcriptRef,
  };
}

function shortFileName(filePath: string): string {
  const match = filePath.match(/[/\\]([^/\\]+)$/);
  return match?.[1] ?? filePath;
}

function toWireObject(receipt: CompactDispatchReceipt): CompactWireObject {
  const wire: CompactWireObject = {
    dispatchId: receipt.dispatchId,
    taskId: receipt.taskId,
    assigneeBotId: receipt.assigneeBotId,
    outcome: receipt.outcome,
    nextAction: receipt.nextAction,
  };
  if (receipt.taskCode) wire.taskCode = receipt.taskCode;
  if (receipt.executionGroupId)
    wire.executionGroupId = receipt.executionGroupId;
  if (receipt.threadId) wire.threadId = receipt.threadId;
  if (receipt.commitSha) wire.commitSha = receipt.commitSha;
  if (receipt.checkpointId) wire.checkpointId = receipt.checkpointId;
  if (receipt.changedFilesCount > 0) {
    wire.changedFilesCount = receipt.changedFilesCount;
  }
  if (receipt.outOfScopeCount > 0) {
    wire.outOfScopeCount = receipt.outOfScopeCount;
  }
  if (receipt.diffStat && receipt.diffStat !== '0 files') {
    wire.diffStat = receipt.diffStat;
  }
  if (receipt.verifyCommand) wire.verifyCommand = receipt.verifyCommand;
  if (receipt.verifyExitCode !== null) {
    wire.verifyExitCode = receipt.verifyExitCode;
  }
  if (receipt.diagnosticHead) wire.diagnosticHead = receipt.diagnosticHead;
  if (receipt.remainingBudget) {
    wire.remainingBudget = {
      business: receipt.remainingBudget.business,
      acceptance: receipt.remainingBudget.acceptance,
      task: receipt.remainingBudget.task,
    };
  }
  const ref = receipt.transcriptRef;
  if (ref.sessionFile || ref.providerSessionId || ref.totalChars > 0) {
    wire.transcriptRef = {
      ...(ref.sessionFile ? {sessionFile: ref.sessionFile} : {}),
      ...(ref.providerSessionId
        ? {providerSessionId: ref.providerSessionId}
        : {}),
      ...(typeof ref.startByteOffset === 'number'
        ? {startByteOffset: ref.startByteOffset}
        : {}),
      totalChars: ref.totalChars,
    };
  }
  return wire;
}

function shrinkWireDiagnosticToFit(
  wire: CompactWireObject,
  maxChars: number,
  minDiagnosticChars: number,
): string {
  let json = JSON.stringify(wire);
  if (json.length <= maxChars || !wire.diagnosticHead) return json;

  let current = wire.diagnosticHead;
  while (json.length > maxChars && current.length > minDiagnosticChars) {
    const excess = json.length - maxChars;
    const nextLimit = Math.max(
      minDiagnosticChars,
      current.length - Math.max(1, Math.ceil(excess * 0.85)),
    );
    if (nextLimit >= current.length) break;
    current = truncateUnicodeSafe(current, nextLimit);
    wire.diagnosticHead = current;
    json = JSON.stringify(wire);
  }
  return json;
}

function shortenIdentifierPreserveEnds(id: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (id.length <= maxLen) return id;
  if (maxLen <= 6) return truncateUnicodeSafe(id, maxLen);
  const tailLen = Math.min(12, Math.max(3, Math.floor((maxLen - 1) * 0.25)));
  const headLen = Math.max(1, maxLen - 1 - tailLen);
  let headEnd = headLen;
  if (headEnd > 0) {
    const code = id.charCodeAt(headEnd - 1);
    if (code >= 0xd800 && code <= 0xdbff) headEnd -= 1;
  }
  let tailStart = id.length - tailLen;
  if (tailStart < id.length) {
    const code = id.charCodeAt(tailStart);
    if (code >= 0xdc00 && code <= 0xdfff) tailStart += 1;
  }
  return `${id.slice(0, Math.max(1, headEnd))}…${id.slice(tailStart)}`;
}

export function serializeCompactReceipt(
  receipt: CompactDispatchReceipt,
  maxChars = COMPACT_RECEIPT_MAX_CHARS,
): string {
  const limit = Math.max(2, Math.floor(maxChars));
  const wire = toWireObject(receipt);
  let json = JSON.stringify(wire);
  if (json.length <= limit) return json;

  // Stage 0.5: shorten overly long identifiers before touching diagnosticHead or metadata.
  if (wire.dispatchId.length > 48) {
    wire.dispatchId = shortenIdentifierPreserveEnds(wire.dispatchId, 48);
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;
  }
  if (wire.taskId && wire.taskId.length > 48) {
    wire.taskId = shortenIdentifierPreserveEnds(wire.taskId, 48);
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;
  }
  if (wire.threadId && wire.threadId.length > 48) {
    wire.threadId = shortenIdentifierPreserveEnds(wire.threadId, 48);
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;
  }

  // Stage 1: shorten external session path to basename so local paths never consume budget.
  if (wire.transcriptRef?.sessionFile) {
    wire.transcriptRef.sessionFile = truncateUnicodeSafe(
      shortFileName(wire.transcriptRef.sessionFile),
      32,
    );
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;
  }

  // Stage 2: compact diffStat and verifyCommand.
  if (wire.diffStat && wire.diffStat.length > 28) {
    wire.diffStat = truncateUnicodeSafe(wire.diffStat, 28);
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;
  }
  if (wire.verifyCommand && wire.verifyCommand.length > 36) {
    wire.verifyCommand = truncateUnicodeSafe(wire.verifyCommand, 36);
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;
  }

  // Stage 3: simplify transcript pointer before sacrificing diagnostic content.
  if (wire.transcriptRef) {
    delete wire.transcriptRef.providerSessionId;
    delete wire.transcriptRef.startByteOffset;
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;

    delete wire.transcriptRef.sessionFile;
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;

    delete wire.transcriptRef;
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;
  }

  // Stage 4: drop secondary identifiers and trim diffStat/verifyCommand further.
  delete wire.checkpointId;
  delete wire.executionGroupId;
  json = JSON.stringify(wire);
  if (json.length <= limit) return json;

  if (wire.verifyCommand && wire.verifyCommand.length > 24) {
    wire.verifyCommand = truncateUnicodeSafe(wire.verifyCommand, 24);
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;
  }
  if (wire.diffStat && wire.diffStat.length > 18) {
    wire.diffStat = truncateUnicodeSafe(wire.diffStat, 18);
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;
  }

  // Stage 5: trim diagnosticHead down to at least 64 chars if that makes it fit.
  if (wire.diagnosticHead) {
    json = shrinkWireDiagnosticToFit(wire, limit, 64);
    if (json.length <= limit) return json;
  }

  // Stage 6: drop lower-priority metadata while keeping verifyExitCode, diagnosticHead, nextAction.
  const droppableKeys: Array<keyof CompactWireObject> = [
    'diffStat',
    'commitSha',
    'remainingBudget',
    'verifyCommand',
    'changedFilesCount',
    'outOfScopeCount',
    'taskCode',
    'threadId',
    'assigneeBotId',
    'taskId',
  ];
  for (const key of droppableKeys) {
    if (wire[key] !== undefined) {
      delete wire[key];
      json = JSON.stringify(wire);
      if (json.length <= limit) return json;
    }
  }

  // Stage 6.5: tighten dispatchId further before eroding diagnosticHead.
  if (wire.dispatchId.length > 24) {
    wire.dispatchId = shortenIdentifierPreserveEnds(wire.dispatchId, 24);
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;
  }

  // Stage 7: tighten diagnosticHead down to whatever fits strictly inside `limit`.
  if (wire.diagnosticHead) {
    json = shrinkWireDiagnosticToFit(wire, limit, 8);
    if (json.length <= limit) return json;
    delete wire.diagnosticHead;
    json = JSON.stringify(wire);
    if (json.length <= limit) return json;
  }

  // Final guaranteed-valid JSON fallback strictly bounded by `limit`.
  const candidates: Array<Record<string, unknown>> = [
    {
      dispatchId: shortenIdentifierPreserveEnds(receipt.dispatchId, 24),
      outcome: receipt.outcome,
      ...(receipt.verifyExitCode !== null
        ? {verifyExitCode: receipt.verifyExitCode}
        : {}),
      nextAction: receipt.nextAction,
    },
    {
      dispatchId: shortenIdentifierPreserveEnds(receipt.dispatchId, 12),
      outcome: receipt.outcome,
      ...(receipt.verifyExitCode !== null
        ? {verifyExitCode: receipt.verifyExitCode}
        : {}),
      nextAction: receipt.nextAction,
    },
    {
      dispatchId: shortenIdentifierPreserveEnds(receipt.dispatchId, 12),
      outcome: receipt.outcome,
      ...(receipt.verifyExitCode !== null
        ? {verifyExitCode: receipt.verifyExitCode}
        : {}),
    },
    {
      dispatchId: shortenIdentifierPreserveEnds(receipt.dispatchId, 8),
      outcome: receipt.outcome,
    },
    {
      d: shortenIdentifierPreserveEnds(receipt.dispatchId, 8),
      o: receipt.outcome,
    },
    {o: receipt.outcome},
    {},
  ];
  for (const candidate of candidates) {
    const out = JSON.stringify(candidate);
    if (out.length <= limit) return out;
  }
  return '{}';
}

export function parseCompactDispatchReceipt(
  raw: string | null | undefined,
): CompactDispatchReceipt | null {
  if (!raw || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const rec = parsed as Record<string, unknown>;
  if (
    typeof rec.dispatchId !== 'string' ||
    !rec.dispatchId.trim() ||
    typeof rec.outcome !== 'string' ||
    !VALID_OUTCOMES.has(rec.outcome as CompactReceiptOutcome)
  ) {
    return null;
  }
  const outcome = rec.outcome as CompactReceiptOutcome;
  const nextAction =
    typeof rec.nextAction === 'string' &&
    VALID_NEXT_ACTIONS.has(rec.nextAction as CompactReceiptNextAction)
      ? (rec.nextAction as CompactReceiptNextAction)
      : computeCompactNextAction({outcome});

  const budgetRaw =
    rec.remainingBudget &&
    typeof rec.remainingBudget === 'object' &&
    !Array.isArray(rec.remainingBudget)
      ? (rec.remainingBudget as Record<string, unknown>)
      : null;
  const remainingBudget =
    budgetRaw &&
    typeof budgetRaw.business === 'number' &&
    typeof budgetRaw.acceptance === 'number' &&
    typeof budgetRaw.task === 'number'
      ? {
          business: budgetRaw.business,
          acceptance: budgetRaw.acceptance,
          task: budgetRaw.task,
        }
      : null;

  const refRaw =
    rec.transcriptRef &&
    typeof rec.transcriptRef === 'object' &&
    !Array.isArray(rec.transcriptRef)
      ? (rec.transcriptRef as Record<string, unknown>)
      : null;
  const transcriptRef: WorkerTranscriptPointer = {
    sessionFile:
      typeof refRaw?.sessionFile === 'string' && refRaw.sessionFile.trim()
        ? refRaw.sessionFile
        : null,
    providerSessionId:
      typeof refRaw?.providerSessionId === 'string' &&
      refRaw.providerSessionId.trim()
        ? refRaw.providerSessionId
        : null,
    ...(typeof refRaw?.startByteOffset === 'number' &&
    Number.isFinite(refRaw.startByteOffset)
      ? {startByteOffset: Math.max(0, Math.floor(refRaw.startByteOffset))}
      : {}),
    totalChars:
      typeof refRaw?.totalChars === 'number' &&
      Number.isFinite(refRaw.totalChars)
        ? Math.max(0, Math.floor(refRaw.totalChars))
        : 0,
  };

  const changedFilesCount =
    typeof rec.changedFilesCount === 'number' &&
    Number.isFinite(rec.changedFilesCount)
      ? Math.max(0, Math.floor(rec.changedFilesCount))
      : 0;
  const outOfScopeCount =
    typeof rec.outOfScopeCount === 'number' &&
    Number.isFinite(rec.outOfScopeCount)
      ? Math.max(0, Math.floor(rec.outOfScopeCount))
      : 0;

  return {
    dispatchId: rec.dispatchId,
    taskId: typeof rec.taskId === 'string' ? rec.taskId : '',
    taskCode:
      typeof rec.taskCode === 'string' && rec.taskCode.trim()
        ? rec.taskCode
        : null,
    executionGroupId:
      typeof rec.executionGroupId === 'string' && rec.executionGroupId.trim()
        ? rec.executionGroupId
        : null,
    threadId:
      typeof rec.threadId === 'string' && rec.threadId.trim()
        ? rec.threadId
        : null,
    assigneeBotId:
      typeof rec.assigneeBotId === 'string' && rec.assigneeBotId.trim()
        ? normalizeBotId(rec.assigneeBotId)
        : 'worker',
    outcome,
    commitSha:
      typeof rec.commitSha === 'string' && rec.commitSha.trim()
        ? rec.commitSha.slice(0, 8)
        : null,
    checkpointId:
      typeof rec.checkpointId === 'string' && rec.checkpointId.trim()
        ? rec.checkpointId
        : null,
    changedFilesCount,
    outOfScopeCount,
    diffStat:
      typeof rec.diffStat === 'string' && rec.diffStat.trim()
        ? rec.diffStat
        : normalizeDiffStat(null, changedFilesCount),
    verifyCommand:
      typeof rec.verifyCommand === 'string' && rec.verifyCommand.trim()
        ? rec.verifyCommand
        : null,
    verifyExitCode:
      typeof rec.verifyExitCode === 'number' &&
      Number.isFinite(rec.verifyExitCode)
        ? Math.trunc(rec.verifyExitCode)
        : null,
    diagnosticHead:
      typeof rec.diagnosticHead === 'string' && rec.diagnosticHead.trim()
        ? truncateUnicodeSafe(
            collapseWhitespace(rec.diagnosticHead),
            COMPACT_DIAGNOSTIC_MAX_CHARS,
          )
        : null,
    remainingBudget,
    nextAction,
    transcriptRef,
  };
}

function tryParseRecord(
  raw: string | null | undefined,
): Record<string, unknown> | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function synthesizeLegacyCompactReceipt(
  input: SynthesizeLegacyCompactReceiptInput,
): CompactDispatchReceipt {
  const resultRec = tryParseRecord(input.resultJson);
  const failureRec = tryParseRecord(input.lastFailure);
  const sourceRec = input.status === 'completed' ? resultRec : failureRec;

  const rawBody =
    input.body ??
    (typeof sourceRec?.body === 'string'
      ? sourceRec.body
      : typeof sourceRec?.reason === 'string'
        ? sourceRec.reason
        : input.status === 'completed'
          ? (input.resultJson ?? '')
          : (input.lastFailure ?? ''));
  const boundedBody = sliceCodePoints(
    rawBody,
    0,
    COMPACT_LEGACY_BODY_EXCERPT_CHARS,
  );
  const totalChars =
    typeof input.bodyCodePoints === 'number' &&
    Number.isFinite(input.bodyCodePoints)
      ? Math.max(0, Math.floor(input.bodyCodePoints))
      : countCodePoints(rawBody);

  const filesRaw = Array.isArray(sourceRec?.filesModified)
    ? sourceRec.filesModified.filter(
        (item): item is string => typeof item === 'string',
      )
    : [];
  const receiptHeader =
    sourceRec?.receipt &&
    typeof sourceRec.receipt === 'object' &&
    !Array.isArray(sourceRec.receipt) &&
    (sourceRec.receipt as Record<string, unknown>).header &&
    typeof (sourceRec.receipt as Record<string, unknown>).header === 'object'
      ? ((sourceRec.receipt as Record<string, unknown>).header as Record<
          string,
          unknown
        >)
      : null;
  const verifiedCommands = Array.isArray(receiptHeader?.verifiedCommands)
    ? receiptHeader.verifiedCommands.filter(
        (item): item is string =>
          typeof item === 'string' && Boolean(item.trim()),
      )
    : [];
  const auditRec =
    failureRec?.supervisionAudit &&
    typeof failureRec.supervisionAudit === 'object' &&
    !Array.isArray(failureRec.supervisionAudit)
      ? (failureRec.supervisionAudit as Record<string, unknown>)
      : null;
  const canAutoContinue =
    typeof auditRec?.canAutoContinue === 'boolean'
      ? auditRec.canAutoContinue
      : undefined;
  const auditDiag =
    typeof auditRec?.escalationSummary === 'string' &&
    auditRec.escalationSummary.trim()
      ? auditRec.escalationSummary
      : typeof auditRec?.autoFollowUpPrompt === 'string' &&
          auditRec.autoFollowUpPrompt.trim()
        ? auditRec.autoFollowUpPrompt
        : null;

  const outcome: CompactReceiptOutcome =
    input.status === 'completed'
      ? 'succeeded'
      : input.status === 'circuit_broken'
        ? 'circuit_broken'
        : 'failed_verifiable';

  return buildCompactDispatchReceipt({
    dispatchId: input.dispatchId,
    taskId: input.taskId,
    taskCode: extractTaskCodeFromText(input.title),
    threadId: input.threadId ?? null,
    assigneeBotId: input.assigneeHandle,
    outcome,
    commitSha:
      typeof receiptHeader?.commitSha === 'string'
        ? receiptHeader.commitSha
        : null,
    changedFiles: filesRaw,
    verifyCommand: verifiedCommands[0] ?? null,
    verifyExitCode: outcome === 'succeeded' ? 0 : null,
    diagnosticHead:
      outcome === 'succeeded'
        ? null
        : (auditDiag ??
          (typeof failureRec?.reason === 'string' && failureRec.reason.trim()
            ? failureRec.reason
            : boundedBody || null)),
    canAutoContinue,
    transcriptRef: {
      sessionFile:
        typeof sourceRec?.reportPath === 'string' ? sourceRec.reportPath : null,
      providerSessionId: null,
      totalChars,
    },
  });
}

export function persistCompactDispatchReceipt(
  db: DatabaseSync,
  dispatchId: string,
  receipt: CompactDispatchReceipt,
): string {
  const serialized = serializeCompactReceipt(
    receipt,
    COMPACT_RECEIPT_MAX_CHARS,
  );
  db.prepare(
    'UPDATE orch_dispatches SET compact_receipt_json = ? WHERE id = ?',
  ).run(serialized, dispatchId);
  return serialized;
}

export function updateDispatchProgressNote(
  db: DatabaseSync,
  dispatchId: string,
  note: string,
  at = new Date().toISOString(),
): void {
  const compactNote = truncateUnicodeSafe(collapseWhitespace(note), 160);
  db.prepare(
    'UPDATE orch_dispatches SET progress_note = ?, progress_updated_at = ? WHERE id = ?',
  ).run(compactNote, at, dispatchId);
}

const DOMAIN_TAG_RULES: ReadonlyArray<{
  readonly tag: string;
  readonly pattern: RegExp;
}> = [
  {
    tag: 'frontend',
    pattern:
      /(?:^|[/\\])(?:renderer|ui|components|pages|views|styles|web)[/\\]|\.(?:tsx|jsx|css|scss|less|html|vue|svelte)$/i,
  },
  {
    tag: 'data',
    pattern:
      /(?:^|[/\\])(?:persistence|database|db|migrations?|data|datasets?|etl|models?)[/\\]|(?:schema|sqlite|store)\.[cm]?[jt]s$|\.sql$/i,
  },
  {
    tag: 'security',
    pattern:
      /(?:auth|security|permission|sandbox|capability|secret|token|crypto|approval|guard|policy)/i,
  },
  {
    tag: 'spec',
    pattern:
      /(?:^|[/\\])(?:docs[/\\]changes|spec-workflow|openspec|specs?)[/\\]|(?:proposal|design|tasks|requirements|spec)\.md$/i,
  },
  {
    tag: 'arch',
    pattern:
      /(?:^|[/\\])(?:orchestration|daemon|runtime|protocol|ipc|preload|core)[/\\]/i,
  },
  {
    tag: 'qa',
    pattern:
      /(?:^|[/\\])(?:tests?|verification|e2e|acceptance)[/\\]|\.(?:test|spec|verify)\.[cm]?[jt]sx?$/i,
  },
];

export function inferDomainTags(input: {
  readonly files?: readonly string[];
  readonly text?: string | null;
  readonly explicitTags?: readonly string[];
}): string[] {
  const tags = new Set<string>();
  for (const tag of input.explicitTags ?? []) {
    const normalized = tag.trim().toLowerCase();
    if (normalized) tags.add(normalized);
  }
  const files = input.files ?? [];
  for (const file of files) {
    for (const rule of DOMAIN_TAG_RULES) {
      if (rule.pattern.test(file)) {
        tags.add(rule.tag);
      }
    }
  }
  if (tags.size === 0 && input.text) {
    for (const rule of DOMAIN_TAG_RULES) {
      if (rule.pattern.test(input.text)) {
        tags.add(rule.tag);
      }
    }
  }
  if (tags.size === 0) tags.add('general');
  return Array.from(tags).sort();
}

export function appendDomainEvent(
  db: DatabaseSync,
  event: AppendDomainEventInput,
): DomainEventRecord {
  const domainTags = inferDomainTags({
    files: event.files,
    text: event.summary,
    explicitTags: event.domainTags,
  });
  const createdAt = event.createdAt ?? new Date().toISOString();
  const summary = truncateUnicodeSafe(collapseWhitespace(event.summary), 280);
  const commitSha = event.commitSha?.trim()
    ? event.commitSha.trim().slice(0, 8)
    : null;
  const sessionId = event.sessionId?.trim() || null;
  const changeId = event.changeId?.trim() || null;
  const taskCode = event.taskCode?.trim() || null;

  const info = db
    .prepare(
      `INSERT INTO orch_domain_events
        (session_id, change_id, task_code, domain_tags_json, event_kind, summary, commit_sha, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      sessionId,
      changeId,
      taskCode,
      JSON.stringify(domainTags),
      event.eventKind.trim() || 'progress',
      summary,
      commitSha,
      createdAt,
    );

  return {
    seq: Number(info.lastInsertRowid),
    sessionId,
    changeId,
    taskCode,
    domainTags,
    eventKind: event.eventKind.trim() || 'progress',
    summary,
    commitSha,
    createdAt,
  };
}

export function readBotDomainEventsSinceCursor(
  db: DatabaseSync,
  botId: string,
  sessionId: string,
  tags?: readonly string[],
  options?: {readonly maxChars?: number; readonly limit?: number},
): BotDomainEventsDelta {
  const normalizedBotId = normalizeBotId(botId);
  const cursorRow = db
    .prepare(
      `SELECT last_seen_seq FROM orch_bot_domain_cursors
       WHERE bot_id = ? AND session_id = ?`,
    )
    .get(normalizedBotId, sessionId) as {last_seen_seq?: number} | undefined;
  const previousCursorSeq = Number(cursorRow?.last_seen_seq ?? 0);

  const normalizedTags = new Set(
    (tags ?? []).map(t => t.trim().toLowerCase()).filter(Boolean),
  );
  const limit = Math.max(1, Math.min(500, Math.floor(options?.limit ?? 100)));
  const maxChars = Math.max(
    120,
    Math.floor(options?.maxChars ?? DOMAIN_EVENTS_DIGEST_MAX_CHARS),
  );

  const rows = db
    .prepare(
      `SELECT seq, session_id, change_id, task_code, domain_tags_json, event_kind, summary, commit_sha, created_at
       FROM orch_domain_events
       WHERE session_id = ? AND seq > ?
       ORDER BY seq ASC
       LIMIT ?`,
    )
    .all(sessionId, previousCursorSeq, limit) as Array<Record<string, unknown>>;

  const events: DomainEventRecord[] = [];
  for (const row of rows) {
    let parsedTags: string[] = [];
    if (typeof row.domain_tags_json === 'string') {
      try {
        const arr = JSON.parse(row.domain_tags_json);
        if (Array.isArray(arr)) {
          parsedTags = arr
            .filter((item): item is string => typeof item === 'string')
            .map(item => item.trim().toLowerCase())
            .filter(Boolean);
        }
      } catch {
        parsedTags = [];
      }
    }
    if (
      normalizedTags.size > 0 &&
      !parsedTags.some(tag => normalizedTags.has(tag))
    ) {
      continue;
    }
    events.push({
      seq: Number(row.seq),
      sessionId: typeof row.session_id === 'string' ? row.session_id : null,
      changeId: typeof row.change_id === 'string' ? row.change_id : null,
      taskCode: typeof row.task_code === 'string' ? row.task_code : null,
      domainTags: parsedTags,
      eventKind: String(row.event_kind ?? ''),
      summary: String(row.summary ?? ''),
      commitSha: typeof row.commit_sha === 'string' ? row.commit_sha : null,
      createdAt: String(row.created_at ?? ''),
    });
  }

  const lines: string[] = [];
  let usedChars = 0;
  for (const ev of events) {
    const label = ev.taskCode || ev.eventKind;
    const tagStr = ev.domainTags.length ? ` [${ev.domainTags.join(',')}]` : '';
    const shaStr = ev.commitSha ? ` @${ev.commitSha}` : '';
    const line = `- #${ev.seq} ${label}${tagStr}${shaStr}: ${ev.summary}`;
    const sepLen = lines.length > 0 ? 1 : 0;
    if (usedChars + sepLen + line.length > maxChars) {
      const remaining = maxChars - usedChars - sepLen;
      if (remaining >= 24) {
        lines.push(truncateUnicodeSafe(line, remaining));
      }
      break;
    }
    lines.push(line);
    usedChars += sepLen + line.length;
  }

  const latestSeq =
    events.length > 0 ? events[events.length - 1]!.seq : previousCursorSeq;

  return {
    botId: normalizedBotId,
    sessionId,
    previousCursorSeq,
    latestSeq,
    events,
    digest: lines.join('\n'),
    readOnly: true,
  };
}

export function advanceBotDomainCursor(
  db: DatabaseSync,
  botId: string,
  sessionId: string,
  seq: number,
): number {
  const normalizedBotId = normalizeBotId(botId);
  const safeSeq = Math.max(0, Math.floor(seq));
  db.prepare(
    `INSERT INTO orch_bot_domain_cursors (bot_id, session_id, last_seen_seq)
     VALUES (?, ?, ?)
     ON CONFLICT(bot_id, session_id)
     DO UPDATE SET last_seen_seq = MAX(last_seen_seq, excluded.last_seen_seq)`,
  ).run(normalizedBotId, sessionId, safeSeq);

  const row = db
    .prepare(
      `SELECT last_seen_seq FROM orch_bot_domain_cursors
       WHERE bot_id = ? AND session_id = ?`,
    )
    .get(normalizedBotId, sessionId) as {last_seen_seq?: number} | undefined;
  return Number(row?.last_seen_seq ?? safeSeq);
}

function buildFoldedSummary(
  folded: readonly CompactDispatchReceipt[],
  options?: {readonly maxIds?: number; readonly maxTaskCodes?: number},
): CompactBatchFoldedSummary {
  const maxIds = options?.maxIds ?? folded.length;
  const maxTaskCodes = options?.maxTaskCodes ?? folded.length;
  const taskCodes = folded
    .map(r => r.taskCode)
    .filter((code): code is string => Boolean(code))
    .slice(0, maxTaskCodes);
  const dispatchIds = folded.map(r => r.dispatchId).slice(0, maxIds);
  const changedFilesTotal = folded.reduce(
    (sum, r) => sum + r.changedFilesCount,
    0,
  );
  const nextAction: CompactReceiptNextAction = folded.some(
    r => r.nextAction === 'advance_group_next_card',
  )
    ? 'advance_group_next_card'
    : 'promote_downstream';
  const codeSample = taskCodes.length
    ? ` (${taskCodes.slice(0, 6).join(', ')}${taskCodes.length > 6 ? ', …' : ''})`
    : '';
  return {
    kind: 'folded_succeeded_summary',
    outcome: 'succeeded',
    count: folded.length,
    taskCodes,
    dispatchIds,
    changedFilesTotal,
    nextAction,
    summary: `${folded.length} succeeded tasks folded${codeSample}; ${changedFilesTotal} changed files total.`,
  };
}

function buildOverflowFailedSummary(
  overflow: readonly CompactDispatchReceipt[],
  maxSampleIds = 4,
): CompactBatchOverflowFailedSummary {
  const sampleDispatchIds = overflow
    .slice(0, maxSampleIds)
    .map(r => shortenIdentifierPreserveEnds(r.dispatchId, 28));
  return {
    kind: 'overflow_failed_summary',
    outcome: 'failed_verifiable',
    overflowFailedCount: overflow.length,
    sampleDispatchIds,
    summary: `${overflow.length} more failed/blocked dispatches deferred; inspect via thread_read_report(dispatchId, 0) or settle current batch.`,
  };
}

export function projectCompactBatchForCoordinator(
  receipts: readonly CompactDispatchReceipt[],
  maxChars = COMPACT_BATCH_MAX_CHARS,
): ProjectedCompactBatch {
  const limit = Math.max(256, Math.floor(maxChars));
  if (receipts.length === 0) {
    return {
      items: [],
      foldedSummary: null,
      overflowFailedSummary: null,
      serialized: '[]',
      totalChars: 2,
      totalCount: 0,
      failedCount: 0,
      succeededCount: 0,
      foldedCount: 0,
    };
  }

  const priority: CompactDispatchReceipt[] = [];
  const succeeded: CompactDispatchReceipt[] = [];
  for (const r of receipts) {
    if (r.outcome === 'succeeded') {
      succeeded.push(r);
    } else {
      priority.push(r);
    }
  }

  const serializeEntry = (r: CompactDispatchReceipt, cap: number): unknown =>
    JSON.parse(serializeCompactReceipt(r, cap));

  // If count is within fold threshold, try keeping every receipt uncompressed past per-item cap.
  if (receipts.length <= COMPACT_BATCH_FOLD_THRESHOLD) {
    const ordered = [...priority, ...succeeded];
    const wireEntries = ordered.map(r =>
      serializeEntry(r, COMPACT_RECEIPT_MAX_CHARS),
    );
    const serialized = JSON.stringify(wireEntries);
    if (serialized.length <= limit) {
      return {
        items: ordered,
        foldedSummary: null,
        overflowFailedSummary: null,
        serialized,
        totalChars: serialized.length,
        totalCount: receipts.length,
        failedCount: priority.length,
        succeededCount: succeeded.length,
        foldedCount: 0,
      };
    }
  }

  const priorityWire = priority.map(r =>
    serializeEntry(r, COMPACT_RECEIPT_MAX_CHARS),
  );
  const initialKeepSucceeded =
    receipts.length > COMPACT_BATCH_FOLD_THRESHOLD
      ? Math.max(
          0,
          Math.min(
            succeeded.length - 1,
            COMPACT_BATCH_FOLD_THRESHOLD - 1 - priority.length,
          ),
        )
      : Math.max(0, succeeded.length - 1);

  for (
    let keepSucceeded = initialKeepSucceeded;
    keepSucceeded >= 0;
    keepSucceeded -= 1
  ) {
    const keptSucceeded = succeeded.slice(0, keepSucceeded);
    const foldedTail = succeeded.slice(keepSucceeded);
    const keptSucceededWire = keptSucceeded.map(r =>
      serializeEntry(r, COMPACT_RECEIPT_MAX_CHARS),
    );
    const foldedSummary =
      foldedTail.length > 0 ? buildFoldedSummary(foldedTail) : null;
    const payload = [
      ...priorityWire,
      ...keptSucceededWire,
      ...(foldedSummary ? [foldedSummary] : []),
    ];
    const serialized = JSON.stringify(payload);
    if (serialized.length <= limit) {
      return {
        items: [...priority, ...keptSucceeded],
        foldedSummary,
        overflowFailedSummary: null,
        serialized,
        totalChars: serialized.length,
        totalCount: receipts.length,
        failedCount: priority.length,
        succeededCount: succeeded.length,
        foldedCount: foldedTail.length,
      };
    }
  }

  // All succeeded receipts are folded, yet priority items + folded summary still exceed `limit`.
  // Never mismatch foldedSummary.count and foldedSummary.dispatchIds; shrink per-priority cap first.
  const fullFoldedSummary =
    succeeded.length > 0
      ? buildFoldedSummary(succeeded, {
          maxIds: succeeded.length,
          maxTaskCodes: 4,
        })
      : null;
  let foldedSummary = fullFoldedSummary;
  let foldedSliceCount = succeeded.length;

  const tryFitAllPriority = (
    summary: CompactBatchFoldedSummary | null,
  ): {readonly serialized: string} | null => {
    const summaryLen = summary ? JSON.stringify(summary).length + 4 : 4;
    if (summaryLen >= limit - 64 && priority.length > 0) return null;
    const budgetForPriority = Math.max(80, limit - summaryLen - 8);
    let perPriorityCap = Math.max(
      96,
      Math.floor(
        (budgetForPriority - priority.length * 2) /
          Math.max(1, priority.length),
      ),
    );
    while (perPriorityCap >= 84) {
      const compactedPriority = priority.map(r =>
        serializeEntry(r, perPriorityCap),
      );
      const serialized = JSON.stringify([
        ...compactedPriority,
        ...(summary ? [summary] : []),
      ]);
      if (serialized.length <= limit) return {serialized};
      if (perPriorityCap === 84) break;
      perPriorityCap = Math.max(84, perPriorityCap - 16);
    }
    return null;
  };

  const fitWithFullFold = tryFitAllPriority(foldedSummary);
  if (fitWithFullFold) {
    return {
      items: priority,
      foldedSummary,
      overflowFailedSummary: null,
      serialized: fitWithFullFold.serialized,
      totalChars: fitWithFullFold.serialized.length,
      totalCount: receipts.length,
      failedCount: priority.length,
      succeededCount: succeeded.length,
      foldedCount: foldedSliceCount,
    };
  }

  // If huge succeeded ID list pushed over limit, fit the largest prefix of succeeded with intact IDs.
  if (succeeded.length > 0) {
    let lo = 0;
    let hi = succeeded.length;
    let bestK = 0;
    let bestSerialized: string | null = null;
    let bestSummary: CompactBatchFoldedSummary | null = null;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const candidateSummary =
        mid > 0
          ? buildFoldedSummary(succeeded.slice(0, mid), {
              maxIds: mid,
              maxTaskCodes: 0,
            })
          : null;
      const attempt = tryFitAllPriority(candidateSummary);
      if (attempt) {
        bestK = mid;
        bestSerialized = attempt.serialized;
        bestSummary = candidateSummary;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (bestSerialized !== null) {
      return {
        items: priority,
        foldedSummary: bestSummary,
        overflowFailedSummary: null,
        serialized: bestSerialized,
        totalChars: bestSerialized.length,
        totalCount: receipts.length,
        failedCount: priority.length,
        succeededCount: succeeded.length,
        foldedCount: bestK,
      };
    }
  }

  // Extreme multi-failure overflow (e.g. 20/45 failed cards): keep as many leading failed cards as fit
  // with readable diagnostics + one compact overflow_failed_summary so totalChars <= limit always holds.
  foldedSummary = null;
  foldedSliceCount = 0;
  for (let keepFailed = priority.length - 1; keepFailed >= 0; keepFailed -= 1) {
    const kept = priority.slice(0, keepFailed);
    const overflow = priority.slice(keepFailed);
    const overflowSummary = buildOverflowFailedSummary(
      overflow,
      keepFailed > 0 ? 4 : 2,
    );
    const overflowLen = JSON.stringify(overflowSummary).length + 4;
    const perCap =
      kept.length > 0
        ? Math.max(
            84,
            Math.min(
              220,
              Math.floor((limit - overflowLen - kept.length * 2) / kept.length),
            ),
          )
        : 84;
    const wire = kept.map(r => serializeEntry(r, perCap));
    const serialized = JSON.stringify([...wire, overflowSummary]);
    if (serialized.length <= limit) {
      return {
        items: kept,
        foldedSummary: null,
        overflowFailedSummary: overflowSummary,
        serialized,
        totalChars: serialized.length,
        totalCount: receipts.length,
        failedCount: priority.length,
        succeededCount: succeeded.length,
        foldedCount: 0,
      };
    }
  }

  const minimalOverflow = buildOverflowFailedSummary(priority, 0);
  const minimalSerialized = JSON.stringify([minimalOverflow]);
  return {
    items: [],
    foldedSummary: null,
    overflowFailedSummary: minimalOverflow,
    serialized: minimalSerialized,
    totalChars: minimalSerialized.length,
    totalCount: receipts.length,
    failedCount: priority.length,
    succeededCount: succeeded.length,
    foldedCount: 0,
  };
}
