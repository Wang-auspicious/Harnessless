export const TURN_STATES = [
  'idle',
  'running',
  'waiting_children',
  'failed',
  'interrupted',
  'completed',
] as const;

export type TurnState = (typeof TURN_STATES)[number];

export const TURN_FAILURE_REASON_KINDS = [
  'user_stopped',
  'runtime_restarted',
  'idle_timeout',
  'hard_ceiling_timeout',
  'transient_error',
  'usage_limit',
  'auth_error',
  'model_unavailable',
  'transport_unavailable',
  'unknown_error',
] as const;

export type TurnFailureReasonKind = (typeof TURN_FAILURE_REASON_KINDS)[number];

export const SESSION_JOURNAL_ENTRY_KINDS = [
  'user_message',
  'thinking',
  'tool_call',
  'assistant_text',
  'dispatch_notice',
  'child_result',
  'plan_snapshot',
  'decision_prompt',
  'native_prompt',
  'turn_error',
  'turn_interrupted',
  'turn_completed',
] as const;

export type SessionJournalEntryKind =
  (typeof SESSION_JOURNAL_ENTRY_KINDS)[number];

export const SESSION_JOURNAL_ENTRY_STATUSES = [
  'streaming',
  'running',
  'completed',
  'failed',
  'interrupted',
  'pending',
  'resolved',
] as const;

export type SessionJournalEntryStatus =
  (typeof SESSION_JOURNAL_ENTRY_STATUSES)[number];

export interface JournalDelegation {
  readonly bot: string;
  readonly status: string;
  readonly reply?: string;
  readonly error?: string;
  readonly actions: readonly {
    readonly label: string;
    readonly status: string;
  }[];
}

export interface SessionJournalEntry {
  readonly delegations?: readonly JournalDelegation[];
  readonly seq: number;
  readonly entryId: string;
  readonly sessionId: string;
  readonly channelId: string;
  readonly turnId: string;
  readonly attemptId: number;
  readonly kind: SessionJournalEntryKind;
  readonly itemKey: string;
  readonly status: SessionJournalEntryStatus;
  readonly payload: Record<string, unknown>;
  readonly supersededByAttemptId: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SessionTurnSnapshot {
  readonly sessionId: string;
  readonly channelId: string;
  readonly turnId: string;
  readonly sourcePostId: string;
  readonly attemptId: number;
  readonly state: TurnState;
  readonly modelLabel: string | null;
  readonly provider: string | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly elapsedMs: number;
  readonly errorReason: string | null;
  readonly errorKind: TurnFailureReasonKind | null;
  readonly waitingForChannel?: boolean;
  readonly activeToolCount: number;
  readonly activeToolName: string | null;
  readonly waitingRunId: string | null;
  readonly waitingChildrenCount: number;
  readonly stepCount: number;
  readonly errorCount: number;
}

export interface SessionJournalSupersededEvent {
  readonly sessionId: string;
  readonly channelId: string;
  readonly turnId: string;
  readonly supersededAttemptId: number;
  readonly nextAttemptId: number;
}

const KEY_DELIMITER = ':';
const MAX_KEY_PART_LENGTH = 256;

function encodeKeyPart(part: string | number): string {
  const raw = String(part);
  const bounded =
    raw.length <= MAX_KEY_PART_LENGTH
      ? raw
      : `${raw.slice(0, 64)}~${raw.length}~${fnv1a32(raw)}`;
  return encodeURIComponent(bounded);
}

function fnv1a32(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function buildJournalItemKey(
  kind: SessionJournalEntryKind,
  ...parts: readonly (string | number)[]
): string {
  return [kind, ...parts.map(encodeKeyPart)].join(KEY_DELIMITER);
}

export const ALLOWED_TURN_TRANSITIONS: Readonly<
  Record<TurnState, readonly TurnState[]>
> = {
  idle: ['running'],
  running: ['waiting_children', 'completed', 'failed', 'interrupted'],
  waiting_children: ['running', 'completed', 'failed', 'interrupted'],
  failed: ['running'],
  interrupted: ['running'],
  completed: ['running'],
};

export function canTransitionTurnState(
  from: TurnState,
  to: TurnState,
): boolean {
  return ALLOWED_TURN_TRANSITIONS[from].includes(to);
}

export function ownsDecisionContinuation(entry: SessionJournalEntry) {
  return (
    entry.kind === 'decision_prompt' &&
    entry.supersededByAttemptId === null &&
    (entry.status === 'pending' ||
      (entry.status === 'resolved' && entry.payload.decidedBy === 'user'))
  );
}

export function needsReviewerSignature(option: Record<string, unknown>) {
  return (
    option.requiresSignature === true ||
    (option.requiresSignature === undefined &&
      typeof option.prompt === 'string' &&
      /(?:请|需).{0,15}(?:提供|填写).{0,12}署名/.test(option.prompt))
  );
}
