import {
  needsReviewerSignature,
  ownsDecisionContinuation,
} from '../../../../shared/session-journal-types.ts';
import type {
  SessionJournalEntry,
  SessionJournalSupersededEvent,
  SessionTurnSnapshot,
  TurnState,
} from '../../../../shared/session-journal-types.ts';
import type {
  ConversationPlanItem,
  ShellToolTrace,
  TurnNoticeRecord,
} from '../../../../shared/v4-types.ts';
import type {NativeProviderPrompt} from '../../../../shared/native-provider-prompt.ts';
import {
  classifyTurnFailureText,
  isHardCeilingFailure,
  codexThreadHasActiveWriter,
  isProviderUsageLimit,
  isTruncatedOrProtocolFailureText,
  readStoredTurnNotice,
} from '../../../../shared/turn-notice-classifier.ts';
import {
  readFileChange,
  readFileOutput,
  type ConversationFileChange,
  type ConversationFileRead,
} from '../../../../shared/conversation-files.ts';
import {readWebFetchInput} from '../../../../shared/web-fetch-input.ts';
import {readProviderPlan} from '../../../../main/orchestration/conversation-plan.ts';
import type {
  CollabPostRecord,
  PostAttachment,
  UnifiedThreadEventItem,
  UnifiedThreadProjection,
} from '../../api/v4-types.ts';
import {
  orderedThreadReplies,
  threadMessage,
} from '../../../../shared/thread-conversation.ts';
import type {StudioLang} from '../v4/studioLocale.ts';

export interface TimelineToolItem extends Partial<ShellToolTrace> {
  readonly delegations?: SessionJournalEntry['delegations'];
  readonly id: string;
  readonly callId?: string;
  readonly name: string;
  readonly kind?: 'read' | 'edit' | 'bash' | 'search' | 'agent' | 'mcp';
  readonly target?: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly output?: string;
  readonly fileChange?: ConversationFileChange;
  readonly fileEvidence?: 'archived-base' | 'archived-diff';
  readonly fileRead?: ConversationFileRead;
  readonly publication?: PostAttachment;
  readonly sessionMeta?: {
    readonly title?: string;
    readonly caption?: string;
    readonly modelLabel?: string;
    readonly threadId?: string;
    readonly pullRequest?:
      import('../../../../shared/swarm-types.ts').ThreadPullRequestMeta | null;
  };
  readonly addedLines?: number;
  readonly removedLines?: number;
  readonly durationMs?: number;
  readonly precedingThinking?: readonly string[];
  readonly followingThinking?: readonly string[];
  readonly batchLabel?: string;
  readonly state: 'pending' | 'busy' | 'done' | 'failed';
}

export interface TimelineDecisionOption {
  readonly requiresSignature?: boolean;
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly recommended?: boolean;
}

export interface TimelineDecisionPrompt {
  readonly decisionId: string;
  readonly question: string;
  readonly summary?: string;
  readonly options: readonly TimelineDecisionOption[];
  readonly status: 'pending' | 'resolved';
  readonly chosenOptionId?: string;
  readonly chosenLabel?: string;
  readonly rationale?: string;
  readonly decidedBy?: string;
  readonly threadId?: string;
}

export interface TimelineMailReceipt {
  readonly id?: string;
  readonly fromHandle?: string;
  readonly senderName?: string;
  readonly subject?: string;
  readonly type?: string;
  readonly outcome?: 'succeeded' | 'failed';
  readonly body: string;
  readonly threadId?: string;
}

export type SessionTimelineBlock =
  | {
      readonly kind: 'user_message';
      readonly key: string;
      readonly seq: number;
      readonly turnId: string;
      readonly postId: string;
      readonly content: string;
      readonly authorName?: string;
      readonly createdAt: string;
      readonly post?: CollabPostRecord;
      readonly senderKind?: 'human' | 'bot' | 'mail_wake';
      readonly senderName?: string;
      readonly mailReceipts?: readonly TimelineMailReceipt[];
    }
  | {
      readonly kind: 'thinking';
      readonly key: string;
      readonly seq: number;
      readonly turnId: string;
      readonly attemptId: number;
      readonly text: string;
      readonly isStreaming: boolean;
      readonly authorName?: string;
      readonly botId?: string;
      readonly modelLabel?: string;
      readonly isGroupRoom?: boolean;
      readonly hideAuthorHeader?: boolean;
      readonly createdAt: string;
    }
  | {
      readonly kind: 'tool_batch';
      readonly key: string;
      readonly seq: number;
      readonly turnId: string;
      readonly attemptId: number;
      readonly authorName?: string;
      readonly botId?: string;
      readonly modelLabel?: string;
      readonly isGroupRoom?: boolean;
      readonly hideAuthorHeader?: boolean;
      readonly items: readonly TimelineToolItem[];
    }
  | {
      readonly kind: 'assistant_text';
      readonly key: string;
      readonly seq: number;
      readonly turnId: string;
      readonly attemptId: number;
      readonly text: string;
      readonly isStreaming: boolean;
      readonly intermediate?: boolean;
      readonly modelLabel?: string;
      readonly authorName?: string;
      readonly botId?: string;
      readonly isGroupRoom?: boolean;
      readonly hideAuthorHeader?: boolean;
      readonly postId?: string;
      readonly createdAt: string;
      readonly post?: CollabPostRecord;
    }
  | {
      readonly kind: 'dispatch_notice';
      readonly key: string;
      readonly seq: number;
      readonly turnId: string;
      readonly attemptId: number;
      readonly runId?: string;
      readonly threadId?: string;
      readonly title?: string;
      readonly caption?: string;
      readonly workers: number;
      readonly content: string;
      readonly modelLabel?: string;
      readonly createdAt: string;
    }
  | {
      readonly kind: 'child_result';
      readonly key: string;
      readonly seq: number;
      readonly turnId: string;
      readonly attemptId: number;
      readonly variant: 'worker_report' | 'worker_escalation';
      readonly title: string;
      readonly summary: string;
      readonly status?: string;
      readonly threadId?: string;
      readonly botName?: string;
      readonly createdAt: string;
    }
  | {
      readonly kind: 'plan_snapshot';
      readonly key: string;
      readonly seq: number;
      readonly turnId: string;
      readonly attemptId: number;
      readonly items: readonly ConversationPlanItem[];
      readonly completedCount: number;
      readonly totalCount: number;
      readonly createdAt: string;
    }
  | {
      readonly kind: 'decision_prompt';
      readonly key: string;
      readonly seq: number;
      readonly turnId: string;
      readonly attemptId: number;
      readonly prompt: TimelineDecisionPrompt;
      readonly createdAt: string;
    }
  | {
      readonly kind: 'turn_notice';
      readonly key: string;
      readonly seq: number;
      readonly turnId: string;
      readonly attemptId: number;
      readonly notice: TurnNoticeRecord;
      readonly canRetry: boolean;
      readonly sourcePostId?: string;
      readonly noticePostId?: string;
      readonly createdAt: string;
    }
  | {
      readonly kind: 'native_prompt';
      readonly key: string;
      readonly seq: number;
      readonly prompt: NativeProviderPrompt;
    }
  | {
      readonly kind: 'native_image';
      readonly key: string;
      readonly seq: number;
      readonly url: string;
      readonly alt?: string;
    }
  | {
      readonly kind: 'file_receipts';
      readonly key: string;
      readonly seq: number;
      readonly attachments: readonly PostAttachment[];
    }
  | {
      readonly kind: 'legacy_post';
      readonly historical?: boolean;
      readonly key: string;
      readonly seq: number;
      readonly post: CollabPostRecord;
    };

export function isActiveTurnState(
  state: TurnState | null | undefined,
): boolean {
  return state === 'running' || state === 'waiting_children';
}

export function projectTurnWait(
  turn: SessionTurnSnapshot | null,
  entries: readonly SessionJournalEntry[],
) {
  const wait = {elapsedMs: 0, since: null as number | null, signoff: false};
  if (turn?.state !== 'running' || turn.waitingForChannel) return wait;
  const windows: [number, number][] = [];
  for (const e of entries) {
    if (
      e.kind !== 'native_prompt' ||
      e.sessionId !== turn.sessionId ||
      e.channelId !== turn.channelId ||
      e.turnId !== turn.turnId ||
      e.attemptId !== turn.attemptId ||
      e.supersededByAttemptId !== null
    )
      continue;
    const prompt = e.payload.prompt as NativeProviderPrompt | undefined;
    if (
      prompt?.source !== 'host' ||
      prompt.sessionId !== turn.sessionId ||
      prompt.answeredBy === 'coordinator'
    )
      continue;
    const start = Date.parse(e.createdAt);
    if (!Number.isFinite(start)) continue;
    if (e.status === 'running' && prompt.status === 'pending') {
      wait.since = Math.min(wait.since ?? start, start);
      wait.signoff ||=
        prompt.toolName === 'spec_signoff' && !!prompt.personOnly;
    } else if (e.status === 'completed' && prompt.status !== 'pending') {
      const end = Date.parse(e.updatedAt);
      if (end > start) windows.push([start, end]);
    }
  }
  let until = 0;
  for (const [start, end] of windows.sort((a, b) => a[0] - b[0])) {
    wait.elapsedMs += Math.max(0, end - Math.max(until, start));
    until = Math.max(until, end);
  }
  return wait;
}

export function isTerminalTurnState(
  state: TurnState | null | undefined,
): boolean {
  return state === 'completed' || state === 'failed' || state === 'interrupted';
}

/**
 * Pure state rule for auto-collapsing thinking cards:
 * - Expands automatically while streaming.
 * - Smoothly collapses once streaming ends unless the user manually toggled it.
 */
export function resolveThinkingCardExpanded(
  isStreaming: boolean,
  manualOpen: boolean | null,
): boolean {
  return manualOpen !== null ? manualOpen : isStreaming;
}

/**
 * Rejects stale attempt updates and prevents delayed heartbeats from
 * resurrecting a completed, failed, or interrupted turn.
 */
export function shouldAcceptTurnStateUpdate(
  current: SessionTurnSnapshot | null,
  incoming: SessionTurnSnapshot,
): boolean {
  if (!current) return true;
  if (current.sessionId !== incoming.sessionId) return true;
  if (current.turnId !== incoming.turnId) {
    if (isTerminalTurnState(current.state)) return true;
    const currentMs = Date.parse(current.startedAt);
    const incomingMs = Date.parse(incoming.startedAt);
    if (Number.isFinite(currentMs) && Number.isFinite(incomingMs)) {
      return incomingMs >= currentMs;
    }
    return true;
  }
  if (incoming.attemptId < current.attemptId) return false;
  if (incoming.attemptId > current.attemptId) return true;
  if (isTerminalTurnState(current.state) && isActiveTurnState(incoming.state)) {
    return false;
  }
  return true;
}

/**
 * Guards journal SSE stream ingestion against superseded attempts and stale
 * streaming deltas arriving after a turn has already terminated.
 */
export function shouldAcceptJournalEntry(
  activeTurn: SessionTurnSnapshot | null,
  incoming: SessionJournalEntry,
  supersededByTurn?: ReadonlyMap<string, number>,
): boolean {
  if (incoming.supersededByAttemptId !== null) return false;
  if (incoming.kind !== 'user_message') {
    const supersededMax = supersededByTurn?.get(incoming.turnId);
    if (supersededMax !== undefined && incoming.attemptId <= supersededMax) {
      return false;
    }
    if (activeTurn && activeTurn.turnId === incoming.turnId) {
      if (incoming.attemptId > 0 && incoming.attemptId < activeTurn.attemptId) {
        return false;
      }
      if (
        incoming.attemptId === activeTurn.attemptId &&
        isTerminalTurnState(activeTurn.state) &&
        (incoming.status === 'streaming' || incoming.status === 'running')
      ) {
        return false;
      }
    }
  }
  return true;
}

export function upsertSessionJournalEntry(
  entries: readonly SessionJournalEntry[],
  incoming: SessionJournalEntry,
): readonly SessionJournalEntry[] {
  const existingIdx = entries.findIndex(
    item =>
      item.entryId === incoming.entryId ||
      (item.turnId === incoming.turnId &&
        item.attemptId === incoming.attemptId &&
        item.itemKey === incoming.itemKey),
  );
  let next: SessionJournalEntry[];
  if (existingIdx >= 0) {
    const previous = entries[existingIdx]!;
    if (
      previous.kind === 'decision_prompt' &&
      previous.entryId === incoming.entryId &&
      previous.status === 'resolved' &&
      (incoming.status !== 'resolved' ||
        incoming.updatedAt < previous.updatedAt)
    )
      return entries;
    next = entries.slice();
    next[existingIdx] = incoming;
  } else {
    next = [...entries, incoming];
  }
  next.sort((a, b) => a.seq - b.seq);
  return next;
}

export function applySupersededAttempt(
  entries: readonly SessionJournalEntry[],
  event: SessionJournalSupersededEvent,
): readonly SessionJournalEntry[] {
  let changed = false;
  const next = entries.map(entry => {
    if (
      entry.turnId === event.turnId &&
      entry.kind !== 'user_message' &&
      entry.attemptId <= event.supersededAttemptId &&
      entry.supersededByAttemptId === null
    ) {
      changed = true;
      return {
        ...entry,
        status:
          entry.status === 'streaming' || entry.status === 'running'
            ? ('interrupted' as const)
            : entry.status,
        supersededByAttemptId: event.nextAttemptId,
      };
    }
    return entry;
  });
  return changed ? next : entries;
}

export function createOptimisticRetryState(input: {
  readonly currentTurn: SessionTurnSnapshot | null;
  readonly sessionId: string;
  readonly channelId: string;
  readonly turnId: string;
  readonly sourcePostId: string;
  readonly failedAttemptId?: number;
  readonly modelLabel?: string | null;
}): {
  readonly turn: SessionTurnSnapshot;
  readonly supersededEvent: SessionJournalSupersededEvent;
} {
  const previousAttemptId = Math.max(
    input.failedAttemptId ?? 0,
    input.currentTurn?.turnId === input.turnId
      ? input.currentTurn.attemptId
      : 0,
  );
  const nextAttemptId = previousAttemptId + 1;
  const now = new Date().toISOString();
  return {
    turn: {
      sessionId: input.sessionId,
      channelId: input.channelId,
      turnId: input.turnId,
      sourcePostId: input.sourcePostId,
      attemptId: nextAttemptId,
      state: 'running',
      modelLabel: input.modelLabel ?? input.currentTurn?.modelLabel ?? null,
      provider: input.currentTurn?.provider ?? null,
      startedAt: now,
      updatedAt: now,
      completedAt: null,
      elapsedMs: 0,
      errorReason: null,
      errorKind: null,
      activeToolCount: 0,
      activeToolName: null,
      waitingRunId: null,
      waitingChildrenCount: 0,
      stepCount: 0,
      errorCount: 0,
    },
    supersededEvent: {
      sessionId: input.sessionId,
      channelId: input.channelId,
      turnId: input.turnId,
      supersededAttemptId: previousAttemptId,
      nextAttemptId,
    },
  };
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseJsonRecord(raw?: string): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return undefined;
  }
}

function normalizeToolKey(name: string): string {
  const leaf = name.trim().replace(/^mcp__[^_]+__/, '');
  return leaf.toLowerCase();
}

export function isThreadLaunchToolName(name: string): boolean {
  const key = normalizeToolKey(name);
  return key === 'thread_spawn' || key === 'start_session';
}

export function isMessageTraceToolName(name: string): boolean {
  const key = normalizeToolKey(name);
  return (
    key === 'bot_message' ||
    key === 'bot_wake' ||
    key === 'group_convene' ||
    key === 'group_message' ||
    key === 'thread_mailbox_check' ||
    key === 'thread_steer' ||
    key === 'mail_send' ||
    key === 'send_mail' ||
    key === 'send_message' ||
    key.endsWith('_mail') ||
    key.endsWith('_message') ||
    key.startsWith('mail_') ||
    key.startsWith('mailbox_')
  );
}

function mapToolEntry(entry: SessionJournalEntry): TimelineToolItem {
  const payload = entry.payload;
  const tool = asString(payload.tool) || asString(payload.name) || 'tool';
  const callId = asString(payload.callId) || entry.entryId;
  const target = asString(payload.target) || undefined;
  const output = asString(payload.output) || undefined;
  const summary = asString(payload.summary) || undefined;
  const command = asString(payload.command) || undefined;
  const durationMs =
    typeof payload.durationMs === 'number' ? payload.durationMs : undefined;
  const inputObj = asRecord(payload.input) ?? asRecord(payload.toolInput);
  const description =
    asString(payload.description).trim() ||
    asString(inputObj?.description).trim() ||
    asString(inputObj?.toolSummary).trim() ||
    undefined;
  const batchLabel = asString(payload.batchLabel).trim() || undefined;
  const busy = entry.status === 'running' || entry.status === 'streaming';
  const failed =
    entry.status === 'failed' ||
    entry.status === 'interrupted' ||
    (!busy && payload.ok === false);
  const fileChange =
    failed || busy ? undefined : readFileChange(payload.fileChange);

  let sessionMeta: TimelineToolItem['sessionMeta'];
  if (isThreadLaunchToolName(tool)) {
    const parsedOut = parseJsonRecord(output);
    const threadId =
      asString(payload.threadId) ||
      asString(parsedOut?.threadId) ||
      asString(parsedOut?.id) ||
      asString(inputObj?.threadId) ||
      undefined;
    const launchTitle =
      asString(payload.title) ||
      asString(inputObj?.title) ||
      asString(parsedOut?.title) ||
      target ||
      tool;
    const rawCaption =
      asString(inputObj?.goal) ||
      description ||
      asString(parsedOut?.lastSummary) ||
      '';
    const launchCaption = rawCaption
      ? rawCaption.replace(/\s+/g, ' ').trim().slice(0, 140)
      : undefined;
    const launchModel =
      asString(parsedOut?.modelLabel) ||
      [asString(inputObj?.cliId), asString(inputObj?.model)]
        .filter(Boolean)
        .join(' · ') ||
      undefined;
    sessionMeta = {
      threadId,
      title: launchTitle,
      caption: launchCaption,
      modelLabel: launchModel,
    };
  }

  return {
    id: entry.entryId,
    delegations: entry.delegations,
    callId,
    name: tool,
    target:
      fileChange?.path ||
      target ||
      (summary && summary !== tool ? summary : undefined),
    input: readWebFetchInput(tool, payload.webFetch ?? inputObj) ?? inputObj,
    output: fileChange?.patch ?? output,
    fileChange,
    fileRead: readFileOutput(payload.fileRead),
    sessionMeta,
    command,
    description,
    batchLabel,
    addedLines: fileChange?.added,
    removedLines: fileChange?.removed,
    durationMs,
    state: failed ? 'failed' : busy ? 'busy' : 'done',
  };
}

function isLegacyCodexTimeout(entry: SessionJournalEntry): boolean {
  return (
    entry.kind === 'turn_error' &&
    entry.payload.errorKind === 'transport_unavailable' &&
    /^(?:Model gateway: )?codex · [^\n]+ 未返回有效答复（请求超时）。$/.test(
      asString(entry.payload.reason).trim(),
    )
  );
}

function mapNoticeEntry(
  entry: SessionJournalEntry,
  language: StudioLang,
  modelLabel?: string | null,
): TurnNoticeRecord {
  const payload = entry.payload;
  if (
    entry.kind === 'turn_error' &&
    codexThreadHasActiveWriter(asString(payload.reason))
  ) {
    return classifyTurnFailureText({
      rawText: asString(payload.reason),
      isEn: language === 'en',
      modelLabel: modelLabel ?? undefined,
    });
  }
  const stored = readStoredTurnNotice(payload.notice);
  if (stored) return stored;
  const isEn = language === 'en';
  const reason =
    asString(payload.reason).trim() ||
    (entry.kind === 'turn_interrupted'
      ? isEn
        ? 'Turn was interrupted'
        : '本次响应已中断'
      : isEn
        ? 'Turn failed'
        : '本次响应失败');
  const errorKind = asString(payload.errorKind);
  if (isHardCeilingFailure(errorKind, reason)) {
    return {
      kind: 'error',
      errorType: 'hard_ceiling_timeout',
      label: isEn
        ? 'Native request time limit reached'
        : '原生请求已达到硬时限',
      details: reason,
      retryable: false,
      modelId: modelLabel ?? undefined,
      hint: isEn
        ? 'Completed work is preserved. This request will not restart automatically.'
        : '已保留完成的工作，本次请求不会自动重启。',
    };
  }
  if (isLegacyCodexTimeout(entry)) {
    return {
      kind: 'error',
      label: isEn ? 'Codex request timed out' : 'Codex 请求超时',
      details: reason,
      retryable: true,
      modelId: modelLabel ?? undefined,
    };
  }
  if (entry.kind === 'turn_interrupted' || errorKind === 'user_stopped') {
    return {
      kind: 'interrupted',
      label: isEn ? 'Interrupted' : '已停止生成',
      details: reason,
      retryable: true,
      modelId: modelLabel ?? undefined,
    };
  }
  if (errorKind === 'idle_timeout') {
    return {
      kind: 'error',
      label: isEn ? 'Request timed out' : '请求超时',
      details: reason,
      retryable: payload.retryable !== false,
      modelId: modelLabel ?? undefined,
      hint: isEn
        ? 'Retry with the selected model. Earlier replies and tool activity will stay in the conversation.'
        : '可使用当前模型重试，之前的回复和工具记录会保留在对话中。',
    };
  }
  const classified = classifyTurnFailureText({
    rawText: reason,
    isEn,
    modelLabel: modelLabel ?? undefined,
  });
  return {
    ...classified,
    ...(typeof payload.retryable === 'boolean'
      ? {retryable: payload.retryable}
      : {}),
    ...(asString(payload.hint).trim()
      ? {hint: asString(payload.hint).trim()}
      : {}),
  };
}

export function needsSignatureSupplement(prompt: TimelineDecisionPrompt) {
  return (
    prompt.status === 'resolved' &&
    !prompt.rationale &&
    prompt.decidedBy === 'user' &&
    prompt.options.some(
      o => o.requiresSignature && o.id === prompt.chosenOptionId,
    )
  );
}

function parseDecisionPromptFromPayload(
  entryId: string,
  payload: Record<string, unknown>,
  status: SessionJournalEntry['status'],
  threadId?: string,
): TimelineDecisionPrompt | null {
  if (
    status === 'resolved' &&
    asString(payload.supersededByDispatchId) &&
    !payload.chosenOptionId
  )
    return null;
  const question = asString(payload.question).trim();
  if (!question) return null;
  const rawOptions = Array.isArray(payload.options) ? payload.options : [];
  const options: TimelineDecisionOption[] = [];
  rawOptions.forEach((raw, idx) => {
    if (typeof raw === 'string' && raw.trim()) {
      options.push({id: `opt-${idx}`, label: raw.trim()});
      return;
    }
    const obj = asRecord(raw);
    if (!obj) return;
    const label = asString(obj.label || obj.title).trim();
    if (!label) return;
    options.push({
      id: asString(obj.id).trim() || `opt-${idx}`,
      label,
      description:
        asString(obj.description || obj.tradeoff || obj.rationale).trim() ||
        undefined,
      ...(needsReviewerSignature(obj) ? {requiresSignature: true} : {}),
      recommended: obj.recommended === true,
    });
  });
  const decisionId = asString(payload.decisionId).trim() || entryId;
  const decided =
    status === 'resolved' || asString(payload.status) === 'decided';
  return {
    decisionId,
    question,
    summary: asString(payload.summary).trim() || undefined,
    options,
    status: decided ? 'resolved' : 'pending',
    chosenOptionId: asString(payload.chosenOptionId).trim() || undefined,
    chosenLabel: asString(payload.chosenLabel).trim() || undefined,
    rationale: asString(payload.rationale).trim() || undefined,
    decidedBy: asString(payload.decidedBy).trim() || undefined,
    threadId,
  };
}

function extractPlanItems(
  payload: Record<string, unknown>,
): readonly ConversationPlanItem[] {
  const direct = readProviderPlan(payload.items);
  if (direct?.length) return direct;
  if (Array.isArray(payload.phases)) {
    const flattened: ConversationPlanItem[] = [];
    for (const rawPhase of payload.phases) {
      const phase = asRecord(rawPhase);
      if (!phase || !Array.isArray(phase.tasks)) continue;
      for (const rawTask of phase.tasks) {
        const task = asRecord(rawTask);
        if (!task) continue;
        const content = asString(task.title || task.content).trim();
        if (!content) continue;
        const rawStatus = asString(task.status);
        const status: ConversationPlanItem['status'] =
          rawStatus === 'completed' || rawStatus === 'done'
            ? 'completed'
            : rawStatus === 'in_progress' || rawStatus === 'running'
              ? 'in_progress'
              : 'pending';
        flattened.push({content, status});
      }
    }
    return flattened;
  }
  return [];
}

function parseStructuredMailReceipts(
  raw: unknown,
): readonly TimelineMailReceipt[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: TimelineMailReceipt[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const body = asString(rec.body);
    const subject = asString(rec.subject) || undefined;
    const senderName = asString(rec.senderName) || undefined;
    const fromHandle = asString(rec.fromHandle) || undefined;
    if (!body && !subject && !senderName) continue;
    out.push({
      id: asString(rec.id) || undefined,
      fromHandle,
      senderName: senderName || fromHandle,
      subject,
      type: asString(rec.type) || undefined,
      outcome: rec.outcome === 'failed' ? 'failed' : 'succeeded',
      body,
      threadId: asString(rec.threadId) || undefined,
    });
  }
  return out.length > 0 ? out : undefined;
}

function stripWakeFooterBoilerplate(body: string): string {
  return body
    .replace(
      /\n+请基于以上(?:真实结果核查并给出你的汇总结论；如需继续推进请直接行动|回执继续处理或给出汇总结论)[。.]?\s*$/,
      '',
    )
    .trim();
}

export function parseLegacyMailboxWakeReceipts(
  content: string,
  senderName?: string,
): readonly TimelineMailReceipt[] | undefined {
  const trimmed = content.trim();
  if (!trimmed) return undefined;
  const isLegacyWake =
    /^收到\s+\d+\s+条新回执（事件边沿唤醒延迟\s+\d+ms）[:：]/.test(trimmed) ||
    /^Mailbox\s*\(\d+\s*回执/i.test(senderName ?? '');
  if (!isLegacyWake) return undefined;

  const cleaned = stripWakeFooterBoilerplate(
    trimmed.replace(
      /^收到\s+\d+\s+条新回执（事件边沿唤醒延迟\s+\d+ms）[:：]\s*/,
      '',
    ),
  );
  if (!cleaned) return undefined;

  const itemRegex =
    /(?:^|\n)\d+\.\s+\*\*([^*]+)\*\*（来自\s*`([^`]+)`）\s*\n?/g;
  const matches = [...cleaned.matchAll(itemRegex)];
  if (matches.length === 0) {
    return [
      {
        senderName:
          senderName && !/^Mailbox\s*\(/i.test(senderName)
            ? senderName
            : '线程回执',
        subject: '线程回执',
        outcome: /失败|error|failed/i.test(cleaned.slice(0, 120))
          ? 'failed'
          : 'succeeded',
        body: cleaned,
      },
    ];
  }

  const out: TimelineMailReceipt[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i]!;
    const subject = (m[1] ?? '').trim();
    const fromHandle = (m[2] ?? '').trim();
    const startIdx = (m.index ?? 0) + m[0].length;
    const endIdx =
      i + 1 < matches.length
        ? (matches[i + 1]!.index ?? cleaned.length)
        : cleaned.length;
    const body = stripWakeFooterBoilerplate(cleaned.slice(startIdx, endIdx));
    const displaySubject = subject
      .replace(/^[^\s]+(?:\s+Bot)?\s+完成[:：]\s*/i, '')
      .trim();
    out.push({
      fromHandle,
      senderName: subject.match(/^(.+?\s+Bot)\s+完成[:：]/)?.[1] || fromHandle,
      subject: displaySubject || subject || '线程回执',
      outcome: /失败|error|failed/i.test(subject) ? 'failed' : 'succeeded',
      body,
    });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Pure monotonic timeline projection from `SessionJournalEntry[]`.
 *
 * Invariants:
 * 1. Output blocks are strictly ordered by `seq ASC` (never reordered across seq).
 * 2. Retried work stays visible, but earlier prompts and notices are inert.
 * 3. Only immediately consecutive `tool_call` entries within the same `(turnId, attemptId)`
 *    are grouped into a `tool_batch`; tool calls after a `dispatch_notice` or `child_result`
 *    stay strictly below them.
 * 4. Thinking cards stream only while `entry.status === 'streaming'` AND the turn is actively running.
 * 5. Retry notices are shown only for the latest non-superseded failed/interrupted attempt
 *    when the turn is not currently running.
 */
export function projectSessionTimeline(input: {
  readonly entries: readonly SessionJournalEntry[];
  readonly activeTurn: SessionTurnSnapshot | null;
  readonly latestTurn?: SessionTurnSnapshot | null;
  readonly posts?: readonly CollabPostRecord[];
  readonly language: StudioLang;
  readonly supersededByTurn?: ReadonlyMap<string, number>;
}): readonly SessionTimelineBlock[] {
  const {
    entries,
    activeTurn,
    latestTurn,
    posts = [],
    language,
    supersededByTurn,
  } = input;

  const postById = new Map<string, CollabPostRecord>();
  for (const post of posts) {
    postById.set(post.id, post);
  }

  // Track highest active/present attempt per turnId so older error attempts stay hidden.
  const maxAttemptByTurn = new Map<string, number>();
  const failedAttempts = new Set<string>();
  const closedDecisions = new Set<string>();
  const decisionAttempts = new Set<string>();
  for (const entry of entries) {
    if (entry.supersededByAttemptId !== null) continue;
    if (entry.kind === 'user_message') continue;
    const key = `${entry.turnId}:${entry.attemptId}`;
    if (ownsDecisionContinuation(entry)) decisionAttempts.add(key);
    if (entry.kind === 'turn_error' || entry.kind === 'turn_interrupted') {
      failedAttempts.add(key);
      if (
        entry.kind === 'turn_error' ||
        entry.payload.errorKind !== 'runtime_restarted'
      )
        closedDecisions.add(key);
    }
    const prev = maxAttemptByTurn.get(entry.turnId) ?? 0;
    if (entry.attemptId > prev)
      maxAttemptByTurn.set(entry.turnId, entry.attemptId);
  }
  if (activeTurn) {
    const prev = maxAttemptByTurn.get(activeTurn.turnId) ?? 0;
    if (activeTurn.attemptId > prev) {
      maxAttemptByTurn.set(activeTurn.turnId, activeTurn.attemptId);
    }
  }

  const isHistory = (entry: SessionJournalEntry) =>
    entry.supersededByAttemptId !== null ||
    entry.attemptId <= (supersededByTurn?.get(entry.turnId) ?? -1);
  const visibleEntries = entries
    .filter(entry => {
      if (entry.kind === 'user_message') return true;
      if (isHistory(entry)) {
        return (
          entry.kind === 'assistant_text' ||
          entry.kind === 'thinking' ||
          entry.kind === 'tool_call' ||
          entry.kind === 'dispatch_notice' ||
          entry.kind === 'child_result' ||
          entry.kind === 'plan_snapshot'
        );
      }
      const turnMax = maxAttemptByTurn.get(entry.turnId) ?? entry.attemptId;
      if (
        (entry.kind === 'turn_error' || entry.kind === 'turn_interrupted') &&
        entry.attemptId < turnMax
      ) {
        return false;
      }
      if (
        (entry.kind === 'turn_error' || entry.kind === 'turn_interrupted') &&
        activeTurn &&
        activeTurn.turnId === entry.turnId &&
        isActiveTurnState(activeTurn.state)
      ) {
        return false;
      }
      return true;
    })
    .slice()
    .sort((a, b) => a.seq - b.seq);

  const representedPostIds = new Set<string>();
  const blocks: SessionTimelineBlock[] = [];
  const nativePromptIdxById = new Map<string, number>();
  const lastTurnId =
    visibleEntries.at(-1)?.turnId ?? activeTurn?.turnId ?? latestTurn?.turnId;

  for (const entry of visibleEntries) {
    const payload = entry.payload;
    if (entry.kind === 'turn_completed') {
      const postId = asString(payload.postId);
      if (postId) {
        representedPostIds.add(postId);
        const linkedPost = postById.get(postId);
        for (let bi = blocks.length - 1; bi >= 0; bi -= 1) {
          const blk = blocks[bi];
          if (
            blk &&
            blk.kind === 'assistant_text' &&
            blk.turnId === entry.turnId &&
            blk.attemptId === entry.attemptId
          ) {
            if (!blk.postId || !blk.post) {
              blocks[bi] = {
                ...blk,
                postId: blk.postId ?? postId,
                post: blk.post ?? linkedPost,
              };
            }
            break;
          }
        }
      }
      continue;
    }

    if (entry.kind === 'user_message') {
      const postId = asString(payload.postId) || entry.turnId;
      representedPostIds.add(postId);
      const linkedPost = postById.get(postId);
      const content = asString(payload.content) || linkedPost?.content || '';
      const rawSenderName =
        asString(payload.senderName) ||
        asString(payload.authorName) ||
        linkedPost?.authorName;
      const rawSenderKind = asString(payload.senderKind);
      const structuredReceipts = parseStructuredMailReceipts(
        payload.mailReceipts,
      );
      const parsedReceipts =
        structuredReceipts ??
        parseLegacyMailboxWakeReceipts(content, rawSenderName);
      const senderKind: 'human' | 'bot' | 'mail_wake' | undefined =
        parsedReceipts?.length || rawSenderKind === 'mail_wake'
          ? 'mail_wake'
          : rawSenderKind === 'bot'
            ? 'bot'
            : rawSenderKind === 'human'
              ? 'human'
              : undefined;
      blocks.push({
        kind: 'user_message',
        key: `entry-${entry.entryId}`,
        seq: entry.seq,
        turnId: entry.turnId,
        postId,
        content,
        authorName: rawSenderName,
        senderName: rawSenderName,
        senderKind,
        mailReceipts: parsedReceipts,
        createdAt: linkedPost?.createdAt ?? entry.createdAt,
        post: linkedPost,
      });
      continue;
    }

    if (entry.kind === 'thinking') {
      const text = asString(payload.text).trim();
      if (!text) continue;
      const isStreaming =
        entry.status === 'streaming' &&
        activeTurn !== null &&
        activeTurn.turnId === entry.turnId &&
        activeTurn.attemptId === entry.attemptId &&
        activeTurn.state === 'running';
      blocks.push({
        kind: 'thinking',
        key: `entry-${entry.entryId}`,
        seq: entry.seq,
        turnId: entry.turnId,
        attemptId: entry.attemptId,
        text,
        isStreaming,
        authorName: asString(payload.authorName) || undefined,
        botId: asString(payload.botId) || undefined,
        isGroupRoom: payload.isGroupRoom === true,
        createdAt: entry.createdAt,
      });
      continue;
    }

    if (entry.kind === 'tool_call') {
      const toolItem = mapToolEntry(entry);
      const isStandaloneTool =
        isThreadLaunchToolName(toolItem.name) ||
        isMessageTraceToolName(toolItem.name);
      const prev = blocks.at(-1);
      const prevHasStandalone =
        prev?.kind === 'tool_batch' &&
        prev.items.some(
          item =>
            isThreadLaunchToolName(item.name) ||
            isMessageTraceToolName(item.name),
        );
      const sameBatch =
        prev?.kind === 'tool_batch' &&
        prev.turnId === entry.turnId &&
        prev.attemptId === entry.attemptId &&
        (prev.botId ?? '') === asString(payload.botId);
      const matchingExistingIdx = sameBatch
        ? prev.items.findIndex(
            item =>
              item.callId && toolItem.callId && item.callId === toolItem.callId,
          )
        : -1;
      if (
        sameBatch &&
        (matchingExistingIdx >= 0 || (!isStandaloneTool && !prevHasStandalone))
      ) {
        const nextItems =
          matchingExistingIdx >= 0
            ? prev.items.map((item, i) =>
                i === matchingExistingIdx ? toolItem : item,
              )
            : [...prev.items, toolItem];
        blocks[blocks.length - 1] = {
          ...prev,
          items: nextItems,
        };
      } else {
        blocks.push({
          kind: 'tool_batch',
          key: `toolbatch-${entry.entryId}`,
          seq: entry.seq,
          turnId: entry.turnId,
          attemptId: entry.attemptId,
          authorName: asString(payload.authorName) || undefined,
          botId: asString(payload.botId) || undefined,
          isGroupRoom: payload.isGroupRoom === true,
          items: [toolItem],
        });
      }
      continue;
    }

    if (entry.kind === 'assistant_text') {
      const text = asString(payload.text).trim();
      if (!text) continue;
      if (
        /已就绪\s*[（(][^）)]+[）)][。.]?\s*(?:\r?\n)?你可以直接在这里发跨项目指令/.test(
          text,
        )
      ) {
        continue;
      }
      const postId = asString(payload.postId) || undefined;
      if (postId) representedPostIds.add(postId);
      const isStreaming =
        entry.status === 'streaming' &&
        activeTurn !== null &&
        activeTurn.turnId === entry.turnId &&
        activeTurn.attemptId === entry.attemptId &&
        activeTurn.state === 'running';
      blocks.push({
        kind: 'assistant_text',
        key: `entry-${entry.entryId}`,
        seq: entry.seq,
        turnId: entry.turnId,
        attemptId: entry.attemptId,
        text,
        isStreaming,
        intermediate:
          isHistory(entry) ||
          entry.status !== 'completed' ||
          failedAttempts.has(`${entry.turnId}:${entry.attemptId}`) ||
          (activeTurn?.turnId === entry.turnId &&
            isActiveTurnState(activeTurn.state)) ||
          (latestTurn?.turnId === entry.turnId &&
            (latestTurn.state === 'failed' ||
              latestTurn.state === 'interrupted')),
        modelLabel: asString(payload.modelLabel) || undefined,
        authorName: asString(payload.authorName) || undefined,
        botId: asString(payload.botId) || undefined,
        isGroupRoom: payload.isGroupRoom === true,
        postId,
        createdAt: entry.createdAt,
        post: postId ? postById.get(postId) : undefined,
      });
      continue;
    }

    if (entry.kind === 'dispatch_notice') {
      if (payload.event === 'review-recovery') continue;
      const postId = asString(payload.postId);
      if (postId) representedPostIds.add(postId);
      const threadId = asString(payload.threadId) || undefined;
      const title = asString(payload.title) || undefined;
      const caption = asString(payload.caption) || undefined;
      const modelLabel = asString(payload.modelLabel) || undefined;
      if (threadId) {
        let mergedIntoExisting = false;
        for (let bi = blocks.length - 1; bi >= 0; bi -= 1) {
          const blk = blocks[bi];
          if (
            !blk ||
            blk.kind !== 'tool_batch' ||
            blk.turnId !== entry.turnId ||
            blk.attemptId !== entry.attemptId
          )
            continue;
          const idx = blk.items.findIndex(
            it =>
              isThreadLaunchToolName(it.name) &&
              (it.sessionMeta?.threadId === threadId ||
                (!it.sessionMeta?.threadId &&
                  title &&
                  it.sessionMeta?.title?.trim() === title.trim())),
          );
          if (idx >= 0) {
            const matched = blk.items[idx]!;
            const nextItems = blk.items.map((it, i) =>
              i === idx
                ? {
                    ...matched,
                    sessionMeta: {
                      ...matched.sessionMeta,
                      threadId,
                      title: matched.sessionMeta?.title || title,
                      caption: matched.sessionMeta?.caption || caption,
                      modelLabel: matched.sessionMeta?.modelLabel || modelLabel,
                    },
                  }
                : it,
            );
            blocks[bi] = {...blk, items: nextItems};
            mergedIntoExisting = true;
            break;
          }
        }
        if (mergedIntoExisting) {
          continue;
        }
      }
      const workers = typeof payload.workers === 'number' ? payload.workers : 1;
      const content =
        asString(payload.content).trim() ||
        asString(payload.text).trim() ||
        (language === 'en'
          ? `Dispatched ${workers} thread(s).`
          : `已派发 ${workers} 条线程。`);
      blocks.push({
        kind: 'dispatch_notice',
        key: `entry-${entry.entryId}`,
        seq: entry.seq,
        turnId: entry.turnId,
        attemptId: entry.attemptId,
        runId: asString(payload.runId) || undefined,
        threadId,
        title,
        caption,
        workers,
        content,
        modelLabel,
        createdAt: entry.createdAt,
      });
      continue;
    }

    if (entry.kind === 'child_result') {
      const variant =
        asString(payload.kind) === 'worker_escalation'
          ? 'worker_escalation'
          : 'worker_report';
      const detailObj =
        variant === 'worker_escalation'
          ? asRecord(payload.escalation)
          : asRecord(payload.report);
      const title =
        asString(detailObj?.title) ||
        asString(detailObj?.botName) ||
        asString(payload.title) ||
        (language === 'en' ? 'Child thread update' : '线程回执');
      const summary =
        asString(detailObj?.summary) ||
        asString(detailObj?.content) ||
        asString(detailObj?.message) ||
        asString(payload.summary) ||
        '';
      blocks.push({
        kind: 'child_result',
        key: `entry-${entry.entryId}`,
        seq: entry.seq,
        turnId: entry.turnId,
        attemptId: entry.attemptId,
        variant,
        title,
        summary,
        status:
          asString(detailObj?.status) || asString(payload.status) || undefined,
        threadId:
          asString(detailObj?.threadId) ||
          asString(payload.threadId) ||
          undefined,
        botName:
          asString(detailObj?.botName) ||
          asString(payload.botName) ||
          undefined,
        createdAt: entry.createdAt,
      });
      continue;
    }

    if (entry.kind === 'plan_snapshot') {
      const items = extractPlanItems(payload);
      if (items.length === 0) continue;
      const completedCount = items.filter(i => i.status === 'completed').length;
      blocks.push({
        kind: 'plan_snapshot',
        key: `entry-${entry.entryId}`,
        seq: entry.seq,
        turnId: entry.turnId,
        attemptId: entry.attemptId,
        items,
        completedCount,
        totalCount: items.length,
        createdAt: entry.createdAt,
      });
      continue;
    }

    if (entry.kind === 'decision_prompt') {
      if (
        entry.status === 'pending' &&
        closedDecisions.has(`${entry.turnId}:${entry.attemptId}`)
      )
        continue;
      const prompt = parseDecisionPromptFromPayload(
        entry.entryId,
        payload,
        entry.status,
      );
      if (!prompt) continue;
      blocks.push({
        kind: 'decision_prompt',
        key: `entry-${entry.entryId}`,
        seq: entry.seq,
        turnId: entry.turnId,
        attemptId: entry.attemptId,
        prompt,
        createdAt: entry.createdAt,
      });
      continue;
    }

    if (entry.kind === 'native_prompt') {
      const prompt = payload.prompt as NativeProviderPrompt | undefined;
      if (!prompt || typeof prompt.id !== 'string') continue;
      const nextBlock: SessionTimelineBlock = {
        kind: 'native_prompt',
        key: `entry-${entry.entryId}`,
        seq: entry.seq,
        prompt,
      };
      const existingIdx = nativePromptIdxById.get(prompt.id);
      if (existingIdx !== undefined) {
        blocks[existingIdx] = nextBlock;
      } else {
        nativePromptIdxById.set(prompt.id, blocks.length);
        blocks.push(nextBlock);
      }
      continue;
    }

    if (entry.kind === 'turn_error' || entry.kind === 'turn_interrupted') {
      const postId = asString(payload.postId) || undefined;
      if (postId) representedPostIds.add(postId);
      const turnModel =
        (activeTurn?.turnId === entry.turnId ? activeTurn.modelLabel : null) ??
        (latestTurn?.turnId === entry.turnId ? latestTurn.modelLabel : null);
      const notice = mapNoticeEntry(entry, language, turnModel);
      const isTurnRunning =
        activeTurn !== null &&
        activeTurn.turnId === entry.turnId &&
        isActiveTurnState(activeTurn.state);
      const isTurnCompleted = latestTurn?.state === 'completed';
      // A provider quota blocks automatic retries, but the user can resume after reset.
      const manualQuotaRetry =
        entry.kind === 'turn_error' &&
        latestTurn?.state === 'failed' &&
        latestTurn.attemptId === entry.attemptId &&
        (payload.errorKind === 'usage_limit' ||
          (payload.errorKind === 'transport_unavailable' &&
            isProviderUsageLimit(asString(payload.reason))));
      const retryable =
        manualQuotaRetry ||
        payload.retryable !== false ||
        isLegacyCodexTimeout(entry) ||
        notice.errorType === 'active_writer';
      const canRetry =
        !(
          payload.errorKind === 'runtime_restarted' &&
          decisionAttempts.has(`${entry.turnId}:${entry.attemptId}`)
        ) &&
        !isHardCeilingFailure(payload.errorKind, payload.reason) &&
        !isTurnRunning &&
        !isTurnCompleted &&
        retryable &&
        !notice.settled &&
        entry.turnId === lastTurnId;
      blocks.push({
        kind: 'turn_notice',
        key: `entry-${entry.entryId}`,
        seq: entry.seq,
        turnId: entry.turnId,
        attemptId: entry.attemptId,
        notice,
        canRetry,
        sourcePostId: entry.turnId,
        noticePostId: postId ?? entry.turnId,
        createdAt: entry.createdAt,
      });
    }
  }

  // Interleave any historical posts (pre-journal sessions or special rich attachments
  // such as polls, approval receipts, mockups, wrap-up cards) without string-ID hacks.
  if (posts.length > 0) {
    interface JournalMatchCandidate {
      readonly blockIndex: number;
      readonly authorKind: 'human' | 'agent';
      readonly text: string;
      readonly createdAtMs: number;
      readonly postId?: string;
      consumed: boolean;
    }
    const journalCandidates: JournalMatchCandidate[] = [];
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
      const block = blocks[blockIndex]!;
      if (block.kind === 'assistant_text') {
        const text = block.text.trim();
        if (text) {
          journalCandidates.push({
            blockIndex,
            authorKind: 'agent',
            text,
            createdAtMs: Date.parse(block.createdAt),
            postId: block.postId,
            consumed: Boolean(
              block.postId && representedPostIds.has(block.postId),
            ),
          });
        }
      } else if (block.kind === 'dispatch_notice') {
        const text = block.content.trim();
        if (text) {
          journalCandidates.push({
            blockIndex,
            authorKind: 'agent',
            text,
            createdAtMs: Date.parse(block.createdAt),
            consumed: false,
          });
        }
      } else if (block.kind === 'user_message') {
        const text = block.content.trim();
        if (text) {
          journalCandidates.push({
            blockIndex,
            authorKind: block.senderKind === 'bot' ? 'agent' : 'human',
            text,
            createdAtMs: Date.parse(block.createdAt),
            postId: block.postId,
            consumed: Boolean(
              block.postId && representedPostIds.has(block.postId),
            ),
          });
        }
      }
    }

    const legacyPosts: CollabPostRecord[] = [];
    const LEGACY_MATCH_WINDOW_MS = 120_000;
    for (const post of posts) {
      if (representedPostIds.has(post.id)) continue;
      if (post.modelLabel?.startsWith('Approval Gate ·')) continue;
      const hasNoticeAtt = post.attachments.some(
        a => a.kind === 'turn_notice' && Boolean(a.notice),
      );
      if (
        hasNoticeAtt &&
        blocks.some(
          b =>
            b.kind === 'turn_notice' ||
            (activeTurn !== null && isActiveTurnState(activeTurn.state)),
        )
      ) {
        continue;
      }
      const trimmed = post.content.trim();
      const hasRichNonTraceAttachment = post.attachments.some(
        a =>
          a.kind !== 'tool_trace' &&
          a.kind !== 'turn_notice' &&
          a.kind !== 'swarm_thread' &&
          a.kind !== 'bot_summary' &&
          a.kind !== 'prompt_suggestions',
      );
      if (blocks.length > 0 && trimmed && !hasRichNonTraceAttachment) {
        const postAuthorKind = post.authorKind === 'human' ? 'human' : 'agent';
        const postTimeMs = Date.parse(post.createdAt);
        let bestCandidate: JournalMatchCandidate | null = null;
        let bestDelta = Number.POSITIVE_INFINITY;
        for (const candidate of journalCandidates) {
          if (candidate.consumed) continue;
          if (candidate.authorKind !== postAuthorKind) continue;
          if (candidate.text !== trimmed) continue;
          if (
            Number.isFinite(postTimeMs) &&
            Number.isFinite(candidate.createdAtMs)
          ) {
            const delta = Math.abs(postTimeMs - candidate.createdAtMs);
            if (delta <= LEGACY_MATCH_WINDOW_MS && delta < bestDelta) {
              bestDelta = delta;
              bestCandidate = candidate;
            }
          } else if (!bestCandidate) {
            bestCandidate = candidate;
          }
        }
        if (bestCandidate) {
          bestCandidate.consumed = true;
          const targetBlk = blocks[bestCandidate.blockIndex];
          if (
            targetBlk &&
            (targetBlk.kind === 'assistant_text' ||
              targetBlk.kind === 'user_message') &&
            !targetBlk.post
          ) {
            blocks[bestCandidate.blockIndex] = {
              ...targetBlk,
              postId: targetBlk.postId ?? post.id,
              post,
            };
          }
          continue;
        }
      }
      if (
        blocks.length > 0 &&
        !trimmed &&
        !hasRichNonTraceAttachment &&
        !hasNoticeAtt
      ) {
        continue;
      }
      legacyPosts.push(post);
    }

    if (legacyPosts.length > 0) {
      // Journal sequence is authoritative. Place unmatched receipts at their original time.
      const times = new Map(
        visibleEntries.map(e => [e.seq, Date.parse(e.createdAt)]),
      );
      const lastRequest = [...visibleEntries]
        .reverse()
        .find(e => e.kind === 'user_message');
      const cutoff = lastRequest
        ? Date.parse(lastRequest.createdAt)
        : -Infinity;
      const merged: SessionTimelineBlock[] = [];
      let cursor = 0;
      legacyPosts.sort(
        (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
      );
      for (const [idx, post] of legacyPosts.entries()) {
        const at = Date.parse(post.createdAt);
        while (
          cursor < blocks.length &&
          (times.get(blocks[cursor]!.seq) ?? 0) <= at
        )
          merged.push(blocks[cursor++]!);
        merged.push({
          kind: 'legacy_post',
          key: 'post-' + post.id,
          seq: blocks.length ? -legacyPosts.length + idx : idx + 1,
          historical: post.authorKind !== 'human' && at < cutoff,
          post,
        });
      }
      return finalizeTimelineBlocks(
        [...merged, ...blocks.slice(cursor)],
        activeTurn,
      );
    }
  }

  return finalizeTimelineBlocks(blocks, activeTurn);
}

function normalizeTurnIntermediateAndThinking(
  blocks: readonly SessionTimelineBlock[],
  activeTurn: SessionTurnSnapshot | null,
): SessionTimelineBlock[] {
  const out = [...blocks];
  const isTurnRunning = isActiveTurnState(activeTurn?.state);

  const turnKeyOf = (
    b: Extract<
      SessionTimelineBlock,
      {
        kind: 'assistant_text' | 'tool_batch' | 'thinking' | 'dispatch_notice';
      }
    >,
  ): string => {
    const bot =
      'botId' in b && typeof b.botId === 'string' && b.botId ? b.botId : '';
    const attempt = 'attemptId' in b ? b.attemptId : 0;
    return `${b.turnId}:${attempt}:${bot}`;
  };

  const lastAssistantIdxByTurn = new Map<string, number>();
  const lastActivityIdxByTurn = new Map<string, number>();
  for (let i = 0; i < out.length; i += 1) {
    const b = out[i]!;
    if (b.kind === 'assistant_text') {
      const tk = turnKeyOf(b);
      lastAssistantIdxByTurn.set(tk, i);
      lastActivityIdxByTurn.set(tk, i);
    } else if (
      b.kind === 'tool_batch' ||
      b.kind === 'thinking' ||
      b.kind === 'dispatch_notice'
    ) {
      const tk = turnKeyOf(b);
      lastActivityIdxByTurn.set(tk, i);
    }
  }

  for (let i = 0; i < out.length; i += 1) {
    const b = out[i]!;
    if (b.kind === 'assistant_text') {
      const tk = turnKeyOf(b);
      const lastAsst = lastAssistantIdxByTurn.get(tk) ?? i;
      const lastAct = lastActivityIdxByTurn.get(tk) ?? i;
      if (i < lastAsst || i < lastAct) {
        if (!b.intermediate || b.post) {
          out[i] = {...b, intermediate: true, post: undefined};
        }
      }
    } else if (b.kind === 'thinking') {
      const tk = turnKeyOf(b);
      const lastAct = lastActivityIdxByTurn.get(tk) ?? i;
      const isTrailingActive =
        isTurnRunning &&
        activeTurn !== null &&
        b.turnId === activeTurn.turnId &&
        b.attemptId === activeTurn.attemptId &&
        i === lastAct;
      if (b.isStreaming && !isTrailingActive) {
        out[i] = {...b, isStreaming: false};
      }
    }
  }

  return out;
}

function isStandaloneRichToolBatch(
  batch: Extract<SessionTimelineBlock, {kind: 'tool_batch'}>,
): boolean {
  if (batch.items.length !== 1) return false;
  const only = batch.items[0]!;
  return isThreadLaunchToolName(only.name) || isMessageTraceToolName(only.name);
}

function fuseThinkingIntoAdjacentToolBatches(
  blocks: readonly SessionTimelineBlock[],
): SessionTimelineBlock[] {
  type ScopedBlock = Extract<
    SessionTimelineBlock,
    {kind: 'thinking' | 'tool_batch'}
  >;
  const sameScope = (a: ScopedBlock, b: ScopedBlock): boolean =>
    a.turnId === b.turnId &&
    a.attemptId === b.attemptId &&
    (a.botId ?? '') === (b.botId ?? '');

  const out: SessionTimelineBlock[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const cur = blocks[i]!;
    if (cur.kind === 'thinking') {
      const prevOut = out.at(-1);
      const next = blocks[i + 1];
      const nextMergeable =
        next &&
        next.kind === 'tool_batch' &&
        sameScope(cur, next) &&
        !isStandaloneRichToolBatch(next) &&
        next.items.length > 0;
      const prevMergeable =
        prevOut &&
        prevOut.kind === 'tool_batch' &&
        sameScope(cur, prevOut) &&
        !isStandaloneRichToolBatch(prevOut) &&
        prevOut.items.length > 0;

      if (nextMergeable) {
        const firstNextItem = next.items[0]!;
        const annotatedFirst: TimelineToolItem = {
          ...firstNextItem,
          precedingThinking: [
            cur.text,
            ...(firstNextItem.precedingThinking ?? []),
          ],
        };
        const annotatedItems: TimelineToolItem[] = [
          annotatedFirst,
          ...next.items.slice(1),
        ];
        if (prevMergeable) {
          out[out.length - 1] = {
            ...prevOut,
            items: [...prevOut.items, ...annotatedItems],
          };
        } else {
          out.push({
            ...next,
            seq: Math.min(cur.seq, next.seq),
            hideAuthorHeader: cur.hideAuthorHeader ?? next.hideAuthorHeader,
            items: annotatedItems,
          });
        }
        i += 1;
        continue;
      }

      if (prevMergeable) {
        const lastPrev = prevOut.items[prevOut.items.length - 1]!;
        const annotatedLast: TimelineToolItem = {
          ...lastPrev,
          followingThinking: [...(lastPrev.followingThinking ?? []), cur.text],
        };
        out[out.length - 1] = {
          ...prevOut,
          items: [...prevOut.items.slice(0, -1), annotatedLast],
        };
        continue;
      }
    }

    if (cur.kind === 'tool_batch' && !isStandaloneRichToolBatch(cur)) {
      const prevOut = out.at(-1);
      if (
        prevOut &&
        prevOut.kind === 'tool_batch' &&
        sameScope(cur, prevOut) &&
        !isStandaloneRichToolBatch(prevOut)
      ) {
        out[out.length - 1] = {
          ...prevOut,
          items: [...prevOut.items, ...cur.items],
        };
        continue;
      }
    }

    out.push(cur);
  }
  return out;
}

function finalizeTimelineBlocks(
  blocks: readonly SessionTimelineBlock[],
  activeTurn: SessionTurnSnapshot | null,
): SessionTimelineBlock[] {
  const clustered = clusterParallelGroupRoomBlocks(blocks);
  const normalized = normalizeTurnIntermediateAndThinking(
    clustered,
    activeTurn,
  );
  return fuseThinkingIntoAdjacentToolBatches(normalized);
}

function clusterParallelGroupRoomBlocks(
  blocks: readonly SessionTimelineBlock[],
): SessionTimelineBlock[] {
  const hasGroupBlocks = blocks.some(
    b =>
      (b.kind === 'thinking' ||
        b.kind === 'tool_batch' ||
        b.kind === 'assistant_text') &&
      b.isGroupRoom === true,
  );
  if (!hasGroupBlocks) return [...blocks];

  const out: SessionTimelineBlock[] = [];
  let segStart = 0;

  const flushSegment = (endIdx: number) => {
    if (endIdx <= segStart) return;
    const seg = blocks.slice(segStart, endIdx);
    const byTurn = new Map<string, SessionTimelineBlock[]>();
    const order: string[] = [];
    for (const b of seg) {
      const key =
        'turnId' in b && typeof b.turnId === 'string' && b.turnId
          ? b.turnId
          : b.key;
      let list = byTurn.get(key);
      if (!list) {
        list = [];
        byTurn.set(key, list);
        order.push(key);
      }
      list.push(b);
    }
    // Order turns by completion (assistant_text seq) if present, else first-seen order.
    order.sort((a, b) => {
      const aList = byTurn.get(a)!;
      const bList = byTurn.get(b)!;
      const aDone =
        aList.find(x => x.kind === 'assistant_text')?.seq ?? Infinity;
      const bDone =
        bList.find(x => x.kind === 'assistant_text')?.seq ?? Infinity;
      if (aDone !== bDone) return aDone - bDone;
      return (aList[0]?.seq ?? 0) - (bList[0]?.seq ?? 0);
    });
    for (const key of order) {
      const turnBlocks = byTurn.get(key)!;
      const turnModelLabel = turnBlocks.find(
        (x): x is Extract<SessionTimelineBlock, {kind: 'assistant_text'}> =>
          x.kind === 'assistant_text' && Boolean(x.modelLabel),
      )?.modelLabel;
      let authorShown = false;
      for (const b of turnBlocks) {
        if (
          (b.kind === 'thinking' ||
            b.kind === 'tool_batch' ||
            b.kind === 'assistant_text') &&
          b.isGroupRoom &&
          b.authorName
        ) {
          if (authorShown) {
            out.push({...b, hideAuthorHeader: true});
          } else {
            authorShown = true;
            out.push({
              ...b,
              modelLabel: b.modelLabel ?? turnModelLabel,
              hideAuthorHeader: false,
            });
          }
        } else {
          out.push(b);
        }
      }
    }
  };

  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i]!;
    if (b.kind === 'user_message' || b.kind === 'legacy_post') {
      flushSegment(i);
      out.push(b);
      segStart = i + 1;
    }
  }
  flushSegment(blocks.length);
  return out;
}

function isThinkingThreadEvent(ev: UnifiedThreadEventItem): boolean {
  const kind = (ev.kind || '').toLowerCase();
  return (
    kind === 'thinking' ||
    kind === 'reasoning' ||
    kind === 'thought' ||
    kind === 'reasoning-delta' ||
    kind === 'assistant-thinking' ||
    kind === 'summary'
  );
}

function isToolThreadEvent(ev: UnifiedThreadEventItem): boolean {
  const kind = (ev.kind || '').toLowerCase();
  const summary = (ev.summary || '').trim().toLowerCase();
  if (
    ev.data.tool === 'model_invoke' ||
    ev.data.toolName === 'model_invoke' ||
    kind === 'checkpoint' ||
    kind === 'topology' ||
    kind === 'workers-admitted' ||
    kind === 'instruction' ||
    kind === 'worker-start' ||
    kind === 'started' ||
    kind === 'queued' ||
    kind === 'heartbeat' ||
    kind === 'status' ||
    kind === 'mode' ||
    summary === 'persistent-worker' ||
    summary.startsWith('启动执行:') ||
    summary.startsWith('启动执行：') ||
    summary.startsWith('在你的工作树中执行:') ||
    summary.startsWith('在你的工作树中执行：')
  ) {
    return false;
  }
  return (
    kind === 'tool' ||
    kind === 'tool-call' ||
    kind === 'tool_call' ||
    kind === 'tool-start' ||
    kind === 'tool_start' ||
    kind === 'tool-end' ||
    kind === 'tool_end' ||
    kind === 'tool-result' ||
    kind === 'tool_result' ||
    kind === 'command' ||
    kind === 'bash' ||
    kind === 'shell' ||
    kind === 'read' ||
    kind === 'edit' ||
    kind === 'write' ||
    kind === 'search' ||
    kind === 'gate' ||
    kind === 'verify' ||
    kind === 'failed' ||
    kind === 'stalled' ||
    typeof ev.data?.['command'] === 'string' ||
    typeof ev.data?.['toolName'] === 'string' ||
    typeof ev.data?.['tool'] === 'string'
  );
}

function threadEventFiles(event?: UnifiedThreadEventItem): PostAttachment[] {
  if (!event || !Array.isArray(event.data.attachments)) return [];
  return event.data.attachments.filter(
    (att): att is PostAttachment =>
      Boolean(att) &&
      typeof att === 'object' &&
      typeof (att as PostAttachment).id === 'string' &&
      typeof (att as PostAttachment).title === 'string',
  );
}

/**
 * Projects a child/subagent thread's event stream into the exact same
 * `SessionTimelineBlock[]` structure so ThreadDrawerTab and MasterChatPane
 * share one unified rendering engine.
 */
export function projectThreadEventsToTimeline(input: {
  readonly thread: UnifiedThreadProjection;
  readonly steerError?: string;
  readonly events: readonly UnifiedThreadEventItem[];
  readonly rootPost?: CollabPostRecord | null;
  readonly replies?: readonly CollabPostRecord[];
  readonly language: StudioLang;
}): {
  readonly blocks: readonly SessionTimelineBlock[];
  readonly pendingNativePrompt?: NativeProviderPrompt;
} {
  const {thread, events, rootPost, replies = [], language} = input;
  const isRunning =
    thread.status === 'running' ||
    thread.status === 'starting' ||
    thread.status === 'monitoring';
  const ordered = orderedThreadReplies(
    events.filter(ev => ev.threadId === thread.threadId),
  );

  const blocks: SessionTimelineBlock[] = [];
  const seenToolPos = new Map<string, {blockIdx: number; itemIdx: number}>();
  const seenMessageIds = new Set<string>();
  const noticeIndexes = new Map<string, number>();
  let retryIndex: number | undefined;
  const decisionIdxById = new Map<string, number>();
  const pendingNativePromptsById = new Map<string, NativeProviderPrompt>();
  let seq = 0;

  // One failed attempt can arrive via events, the thread snapshot and the steer request.
  const pushNotice = (
    key: string,
    notice: TurnNoticeRecord,
    createdAt: string,
  ): void => {
    const identity = notice.details?.trim() || notice.label;
    const existing = noticeIndexes.get(identity);
    if (existing !== undefined) {
      const block = blocks[existing];
      if (block?.kind !== 'turn_notice' || notice.settled) return;
      if (block.notice.settled) {
        blocks[existing] = {...block, notice};
      }
      retryIndex = existing;
      return;
    }
    noticeIndexes.set(identity, blocks.length);
    noticeIndexes.set(notice.label, blocks.length);
    if (!notice.settled) retryIndex = blocks.length;
    blocks.push({
      kind: 'turn_notice',
      key,
      seq: ++seq,
      turnId: thread.threadId,
      attemptId: 1,
      notice,
      canRetry: false,
      createdAt,
    });
  };

  const pushTool = (item: TimelineToolItem): void => {
    const key = item.callId || item.id;
    const existing = seenToolPos.get(key);
    if (existing) {
      const targetBlock = blocks[existing.blockIdx];
      if (targetBlock && targetBlock.kind === 'tool_batch') {
        const prior = targetBlock.items[existing.itemIdx];
        if (prior && (prior.state !== 'done' || item.state === 'done')) {
          const nextItems = targetBlock.items.slice();
          nextItems[existing.itemIdx] = {...prior, ...item};
          blocks[existing.blockIdx] = {...targetBlock, items: nextItems};
        }
      }
      return;
    }
    const last = blocks.at(-1);
    if (last && last.kind === 'tool_batch') {
      const itemIdx = last.items.length;
      blocks[blocks.length - 1] = {...last, items: [...last.items, item]};
      seenToolPos.set(key, {blockIdx: blocks.length - 1, itemIdx});
    } else {
      const blockIdx = blocks.length;
      blocks.push({
        kind: 'tool_batch',
        key: `thread-tools-${item.id}`,
        seq: ++seq,
        turnId: thread.threadId,
        attemptId: 1,
        items: [item],
      });
      seenToolPos.set(key, {blockIdx, itemIdx: 0});
    }
  };

  const pushMessage = (
    id: string,
    role: 'user' | 'assistant',
    rawText: string,
    createdAt: string,
    meta?: {
      readonly senderKind?: 'human' | 'bot';
      readonly senderName?: string;
      readonly intermediate?: boolean;
    },
  ): void => {
    let cleaned = rawText.trim();
    const thinkMatch = cleaned.match(/<think>([\s\S]*?)<\/think>/i);
    if (thinkMatch?.[1]?.trim()) {
      blocks.push({
        kind: 'thinking',
        key: `thread-think-${id}`,
        seq: ++seq,
        turnId: thread.threadId,
        attemptId: 1,
        text: thinkMatch[1].trim(),
        isStreaming: false,
        createdAt,
      });
      cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    }
    if (!cleaned || seenMessageIds.has(id)) return;
    if (
      role === 'assistant' &&
      (cleaned.startsWith('已派发只读分析「') ||
        cleaned.startsWith('已派发线程「') ||
        cleaned === '已发起实时模型调用。' ||
        cleaned === 'Requested a live model response.')
    ) {
      return;
    }
    const last = blocks.at(-1);
    if (
      (role === 'user' &&
        last?.kind === 'user_message' &&
        last.content.trim() === cleaned) ||
      (role === 'assistant' &&
        blocks.some(
          b =>
            b.kind === 'assistant_text' &&
            !b.intermediate &&
            b.text.trim() === cleaned,
        ))
    ) {
      return;
    }
    seenMessageIds.add(id);
    if (role === 'user') {
      noticeIndexes.clear();
      retryIndex = undefined;
      blocks.push({
        kind: 'user_message',
        key: `thread-user-${id}`,
        seq: ++seq,
        turnId: thread.threadId,
        postId: id,
        content: cleaned,
        createdAt,
        senderKind: meta?.senderKind,
        senderName: meta?.senderName,
      });
    } else {
      blocks.push({
        kind: 'assistant_text',
        key: `thread-asst-${id}`,
        seq: ++seq,
        turnId: thread.threadId,
        attemptId: 1,
        text: cleaned,
        isStreaming: false,
        intermediate: meta?.intermediate,
        modelLabel: thread.modelLabel || undefined,
        postId: id,
        createdAt,
      });
    }
  };

  for (const ev of ordered) {
    const id = String(ev.id);
    if (
      ev.kind === 'turn-notice' ||
      ev.kind === 'worker-failed' ||
      ev.kind === 'interrupted' ||
      ev.kind === 'stalled'
    ) {
      const storedNotice = readStoredTurnNotice(ev.data.notice);
      const rawErr =
        asString(ev.data.error).trim() ||
        asString(ev.data.message).trim() ||
        ev.summary ||
        ev.kind;
      const notice =
        storedNotice ??
        classifyTurnFailureText({
          rawText:
            ev.kind === 'interrupted' && rawErr === 'interrupted'
              ? language === 'en'
                ? 'Session was interrupted'
                : '会话已中断'
              : rawErr,
          isEn: language === 'en',
          modelLabel: thread.modelLabel || undefined,
          settled: ev.kind !== 'worker-failed' && !isRunning,
        });
      pushNotice('thread-notice-' + id, notice, ev.createdAt);
      continue;
    }

    if (
      ev.kind === 'instruction' ||
      ev.kind === 'steer' ||
      ev.kind === 'user_message'
    ) {
      const msg = threadMessage(ev);
      if (msg?.content) {
        pushMessage(id, 'user', msg.content, ev.createdAt, {
          senderKind:
            ev.data.senderKind === 'bot' || ev.data.senderKind === 'human'
              ? ev.data.senderKind
              : undefined,
          senderName: asString(ev.data.senderName) || undefined,
        });
      }
      continue;
    }

    if (ev.kind === 'plan-updated') {
      const items = readProviderPlan(ev.data.items);
      if (items?.length) {
        blocks.push({
          kind: 'plan_snapshot',
          key: `thread-plan-${id}`,
          seq: ++seq,
          turnId: thread.threadId,
          attemptId: 1,
          items,
          completedCount: items.filter(i => i.status === 'completed').length,
          totalCount: items.length,
          createdAt: ev.createdAt,
        });
      }
      continue;
    }

    if (ev.kind === 'native-prompt') {
      const prompt = ev.data.prompt as NativeProviderPrompt | undefined;
      if (prompt?.id) {
        if (prompt.status === 'pending') {
          pendingNativePromptsById.set(prompt.id, prompt);
        } else {
          pendingNativePromptsById.delete(prompt.id);
          blocks.push({
            kind: 'native_prompt',
            key: `thread-prompt-${id}`,
            seq: ++seq,
            prompt,
          });
        }
      }
      continue;
    }

    if (ev.kind === 'decision-card') {
      const prompt = parseDecisionPromptFromPayload(
        id,
        ev.data,
        asString(ev.data.status) === 'decided' ? 'resolved' : 'pending',
        thread.threadId,
      );
      if (prompt) {
        const block: SessionTimelineBlock = {
          kind: 'decision_prompt',
          key: `thread-decision-${prompt.decisionId}`,
          seq: ++seq,
          turnId: thread.threadId,
          attemptId: 1,
          prompt,
          createdAt: ev.createdAt,
        };
        const existingIdx = decisionIdxById.get(prompt.decisionId);
        if (existingIdx !== undefined) {
          blocks[existingIdx] = block;
        } else {
          decisionIdxById.set(prompt.decisionId, blocks.length);
          blocks.push(block);
        }
      }
      continue;
    }

    if (ev.kind === 'native-image') {
      const image = asRecord(ev.data.image);
      const url = asString(image?.url);
      if (/^data:image\/(?:png|jpeg|gif|webp);base64,/.test(url)) {
        blocks.push({
          kind: 'native_image',
          key: `thread-img-${id}`,
          seq: ++seq,
          url,
          alt: asString(image?.alt) || undefined,
        });
      }
      continue;
    }

    if (isThinkingThreadEvent(ev)) {
      const thought =
        asString(ev.data.text).trim() ||
        asString(ev.data.reply).trim() ||
        ev.summary.trim();
      if (
        thought &&
        !blocks.some(b => b.kind === 'thinking' && b.text.trim() === thought)
      ) {
        blocks.push({
          kind: 'thinking',
          key: `thread-think-${id}`,
          seq: ++seq,
          turnId: thread.threadId,
          attemptId: 1,
          text: thought,
          isStreaming: false,
          createdAt: ev.createdAt,
        });
      }
      continue;
    }

    if (
      ev.kind === 'worker-end' ||
      ev.kind === 'assistant-message' ||
      ev.kind === 'bot_reply' ||
      ev.kind === 'completed'
    ) {
      const storedNotice = readStoredTurnNotice(ev.data.notice);
      const body = threadMessage(ev)?.content ?? '';
      if (storedNotice) {
        pushNotice('thread-notice-' + id, storedNotice, ev.createdAt);
      } else if (
        body &&
        (ev.data.isError === true || isTruncatedOrProtocolFailureText(body))
      ) {
        pushNotice(
          'thread-notice-' + id,
          classifyTurnFailureText({
            rawText: body,
            isEn: language === 'en',
            modelLabel: thread.modelLabel || undefined,
          }),
          ev.createdAt,
        );
      } else if (body) {
        pushMessage(id, 'assistant', body, ev.createdAt, {
          intermediate: ev.data.phase === 'commentary',
        });
      } else {
        const files = threadEventFiles(ev);
        if (files.length > 0) {
          blocks.push({
            kind: 'file_receipts',
            key: `thread-files-${id}`,
            seq: ++seq,
            attachments: files,
          });
        }
      }
      continue;
    }

    if (isToolThreadEvent(ev)) {
      const toolName =
        asString(ev.data.toolName) ||
        asString(ev.data.tool) ||
        ev.summary ||
        ev.kind;
      const callId =
        asString(ev.data.callId) || asString(ev.data.toolCallId) || id;
      const failed =
        ev.kind === 'failed' ||
        ev.kind === 'stalled' ||
        ev.data.status === 'failed' ||
        ev.data.passed === false ||
        ev.data.ok === false ||
        ev.data.isError === true;
      const running =
        ev.data.status === 'started' ||
        ev.data.status === 'running' ||
        ev.kind === 'tool-start' ||
        ev.kind === 'tool_start';
      const fileChange =
        failed || running ? undefined : readFileChange(ev.data.fileChange);
      const shellObj = asRecord(ev.data.shell);
      const rawOutput =
        asString(ev.data.output) ||
        asString(ev.data.detail) ||
        asString(ev.data.summary) ||
        asString(ev.data.text) ||
        undefined;
      pushTool({
        id,
        callId,
        name: toolName,
        fileChange,
        fileEvidence:
          ev.data.fileEvidence === 'archived-base' ||
          ev.data.fileEvidence === 'archived-diff'
            ? ev.data.fileEvidence
            : undefined,
        fileRead: readFileOutput(ev.data.fileRead),
        input:
          readWebFetchInput(toolName, ev.data.webFetch ?? ev.data.input) ??
          asRecord(ev.data.toolInput ?? ev.data.input),
        target:
          fileChange?.path ||
          asString(ev.data.path) ||
          (ev.summary && ev.summary !== toolName && ev.summary !== ev.kind
            ? ev.summary
            : undefined),
        output: fileChange?.patch ?? rawOutput,
        ...(shellObj && typeof shellObj.command === 'string'
          ? (shellObj as unknown as ShellToolTrace)
          : {
              command: asString(ev.data.command) || undefined,
              description: asString(ev.data.description) || undefined,
            }),
        addedLines:
          fileChange?.added ??
          (typeof ev.data.diffAdd === 'number' ? ev.data.diffAdd : undefined),
        removedLines:
          fileChange?.removed ??
          (typeof ev.data.diffDel === 'number' ? ev.data.diffDel : undefined),
        state: failed ? 'failed' : running ? 'busy' : 'done',
      });
    }
  }

  // Merge any persisted reply messages not already reflected in thread events.
  if (rootPost && replies.length > 0) {
    for (const r of replies) {
      if (r.hiddenInThread || !r.content.trim()) continue;
      pushMessage(
        r.id,
        r.authorKind === 'human' ? 'user' : 'assistant',
        r.content,
        r.createdAt,
      );
    }
  }

  // Mark intermediate commentary within each user turn while keeping the final reply prominent.
  let turnStart = 0;
  while (turnStart < blocks.length) {
    let turnEnd = turnStart + 1;
    while (
      turnEnd < blocks.length &&
      blocks[turnEnd]!.kind !== 'user_message'
    ) {
      turnEnd += 1;
    }
    let lastAssistantIdx = -1;
    for (let i = turnStart; i < turnEnd; i += 1) {
      const b = blocks[i]!;
      if (b.kind === 'assistant_text') {
        lastAssistantIdx = i;
      }
    }
    for (let i = turnStart; i < turnEnd; i += 1) {
      const b = blocks[i]!;
      if (b.kind !== 'assistant_text') continue;
      const shouldBeIntermediate =
        i < lastAssistantIdx || (isRunning && turnEnd === blocks.length);
      if (shouldBeIntermediate && !b.intermediate) {
        blocks[i] = {...b, intermediate: true};
      } else if (
        !shouldBeIntermediate &&
        i === lastAssistantIdx &&
        b.intermediate &&
        !isRunning
      ) {
        blocks[i] = {...b, intermediate: false};
      }
    }
    turnStart = turnEnd;
  }

  // Mark only the trailing thinking block as streaming when the thread is actively running.
  if (isRunning && blocks.length > 0) {
    const last = blocks[blocks.length - 1]!;
    if (last.kind === 'thinking') {
      blocks[blocks.length - 1] = {...last, isStreaming: true};
    }
  }

  for (const [source, error] of [
    ['err', thread.error],
    ['steer', input.steerError],
  ] as const) {
    if (!error?.trim()) continue;
    if (source === 'err' && noticeIndexes.has(error.trim())) continue;
    pushNotice(
      'thread-' + source + '-' + thread.threadId,
      classifyTurnFailureText({
        rawText: error,
        isEn: language === 'en',
        modelLabel: thread.modelLabel || undefined,
      }),
      thread.updatedAt,
    );
  }

  if (
    !isRunning &&
    (thread.status !== 'done' || input.steerError) &&
    retryIndex !== undefined
  ) {
    const block = blocks[retryIndex];
    if (block?.kind === 'turn_notice') {
      blocks[retryIndex] = {...block, canRetry: true};
    }
  }

  const pendingNativePrompt = pendingNativePromptsById.values().next().value;
  return {
    blocks: fuseThinkingIntoAdjacentToolBatches(blocks),
    pendingNativePrompt,
  };
}
