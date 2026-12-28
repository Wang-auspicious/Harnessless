export const ORCH_MESSAGE_TYPES = [
  'status',
  'dispatch',
  'worker_done',
  'merge_ready',
  'escalation',
  'handoff',
  'decision_gate',
  'question',
  'heartbeat',
] as const;

export type OrchMessageType = (typeof ORCH_MESSAGE_TYPES)[number];

export type OrchMessagePriority = 'normal' | 'high' | 'urgent';

export type OrchTaskStatus =
  'pending' | 'ready' | 'dispatched' | 'completed' | 'failed' | 'blocked';

export type OrchDispatchStatus =
  'pending' | 'dispatched' | 'completed' | 'failed' | 'circuit_broken';

export type OrchDeliveryStatus = 'outstanding' | 'acknowledged' | 'fenced';

export type OrchQuestionStatus = 'pending' | 'answered' | 'closed';

export type OrchRunStatus = 'active' | 'completed' | 'failed' | 'paused';

export type ExecutionGroupStatus =
  'pending' | 'running' | 'suspended' | 'failed' | 'completed';

export type ExecutionGroupCardStatus =
  'pending' | 'running' | 'completed' | 'suspended' | 'failed' | 'skipped';

export interface ExecutionGroupCardState {
  readonly taskId: string;
  readonly groupSeq: number;
  readonly dispatchId: string | null;
  readonly checkpointId: string | null;
  readonly commitSha: string | null;
  readonly status: ExecutionGroupCardStatus;
  readonly error?: string | null;
}

export interface OrchExecutionGroupRecord {
  readonly id: string;
  readonly runId: string;
  readonly workflowId: string | null;
  readonly ownerBotId: string;
  readonly threadId: string | null;
  readonly worktreePath: string | null;
  readonly taskIds: readonly string[];
  readonly currentIndex: number;
  readonly status: ExecutionGroupStatus;
  readonly baselineCommitSha: string | null;
  readonly cardStates: readonly ExecutionGroupCardState[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type WorkerReportOutcome = 'succeeded' | 'failed';

export type ProviderKey =
  | 'codex'
  | 'claude-code'
  | 'gemini-cli'
  | 'opencode'
  | 'pi'
  | 'deepseek'
  | 'native-api';

export const DEFAULT_PROMPT_CACHE_TTL_MS: Readonly<
  Record<ProviderKey, number>
> = {
  'claude-code': 5 * 60 * 1000,
  codex: 10 * 60 * 1000,
  'gemini-cli': 60 * 60 * 1000,
  opencode: 5 * 60 * 1000,
  pi: 5 * 60 * 1000,
  deepseek: 10 * 60 * 1000,
  'native-api': 5 * 60 * 1000,
};

export type WorkerReportRejectionCode =
  | 'unknown_task'
  | 'unknown_dispatch'
  | 'task_dispatch_mismatch'
  | 'capability_invalid'
  | 'inactive_dispatch'
  | 'stale_dispatch';

export type WorkerReportSettlement =
  | {
      readonly action: 'settled';
      readonly outcome: WorkerReportOutcome;
      readonly duplicate: boolean;
      readonly promotedTaskIds: readonly string[];
    }
  | {
      readonly action: 'rejected';
      readonly code: WorkerReportRejectionCode;
      readonly reason: string;
    };

export interface OrchRunRecord {
  readonly id: string;
  readonly sessionId: string | null;
  readonly objective: string;
  readonly coordinatorBotId: string;
  readonly coordinatorHandle: string;
  readonly consumerGeneration: number;
  readonly status: OrchRunStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OrchTaskRecord {
  readonly id: string;
  readonly runId: string;
  readonly parentTaskId: string | null;
  readonly title: string;
  readonly spec: string;
  readonly status: OrchTaskStatus;
  readonly deps: readonly string[];
  readonly quality?: import('../../shared/quality-acceptance.ts').QualityTaskBinding;
  readonly assignedProvider: ProviderKey | null;
  readonly result: Record<string, unknown> | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

export interface OrchDispatchRecord {
  readonly id: string;
  readonly runId: string;
  readonly taskId: string;
  readonly creatorDispatchId?: string | null;
  readonly executionGroupId?: string | null;
  readonly groupSeq?: number | null;
  readonly followUpOfDispatchId?: string | null;
  readonly attemptNumber: number;
  readonly providerKey: ProviderKey;
  readonly assigneeHandle: string;
  readonly worktreePath: string | null;
  readonly capabilityHash: string | null;
  readonly capabilityRevokedAt: string | null;
  readonly status: OrchDispatchStatus;
  readonly failureCount: number;
  readonly lastFailure: string | null;
  readonly dispatchedAt: string | null;
  readonly lastHeartbeatAt: string | null;
  readonly completedAt: string | null;
  readonly createdAt: string;
}

export interface OrchMessageRecord {
  readonly sequence: number;
  readonly id: string;
  readonly runId: string;
  readonly fromHandle: string;
  readonly toHandle: string;
  readonly type: OrchMessageType;
  readonly priority: OrchMessagePriority;
  readonly subject: string;
  readonly body: string;
  readonly threadId: string | null;
  readonly payload: Record<string, unknown> | null;
  readonly read: boolean;
  readonly deliveredAt: string | null;
  readonly createdAt: string;
}

export interface OrchDeliveryRecord {
  readonly id: string;
  readonly runId: string;
  readonly consumerGeneration: number;
  readonly messageIds: readonly string[];
  readonly messages: readonly OrchMessageRecord[];
  readonly status: OrchDeliveryStatus;
  readonly createdAt: string;
  readonly acknowledgedAt: string | null;
}

export interface OrchQuestionRecord {
  readonly messageId: string;
  readonly runId: string;
  readonly dispatchId: string;
  readonly askerHandle: string;
  readonly question: string;
  readonly options: readonly string[];
  readonly status: OrchQuestionStatus;
  readonly takenBy?: string | null;
  readonly contextSummary?: string | null;
  readonly recommendedDefault?: string | null;
  readonly answerMessageId: string | null;
  readonly answerBody: string | null;
  readonly answeredByGeneration: number | null;
  readonly createdAt: string;
  readonly answeredAt: string | null;
  readonly closedAt: string | null;
}

export interface MailWakeAttemptRecord {
  readonly targetKey: string;
  readonly wakeId: string;
  readonly runId: string;
  readonly startedAt: number;
}

export interface DecisionPacketRecord {
  readonly messageId: string;
  readonly runId: string;
  readonly dispatchId: string;
  readonly askerHandle: string;
  readonly question: string;
  readonly contextSummary: string;
  readonly options: readonly string[];
  readonly recommendedDefault: string | null;
  readonly takenBy: string | null;
  readonly ageMs: number;
  readonly stale: boolean;
  readonly createdAt: string;
}

export interface StructuredWorkerReceipt {
  readonly header: {
    readonly status: WorkerReportOutcome;
    readonly taskId: string;
    readonly dispatchId: string;
    readonly filesTouched: readonly string[];
    readonly commitSha: string | null;
    readonly verifiedCommands: readonly string[];
    readonly artifactPaths: readonly string[];
  };
  readonly summary: string;
  readonly spilloverPath: string | null;
  readonly totalChars: number;
}

export interface OrchestrationHistoryHit {
  readonly kind: 'run' | 'task' | 'message' | 'turn';
  readonly runId: string | null;
  readonly sessionId: string | null;
  readonly threadId: string | null;
  readonly refId: string;
  readonly title: string;
  readonly snippet: string;
  readonly status: string;
  readonly updatedAt: string;
}

export interface AppThreadTurnRecord {
  readonly appThreadId: string;
  readonly turnSeq: number;
  readonly role: 'user' | 'assistant' | 'system';
  readonly providerKey: ProviderKey | null;
  readonly botId: string | null;
  readonly dispatchId: string | null;
  readonly postId: string | null;
  readonly content: string;
  readonly summary: string;
  readonly createdAt: string;
}

export interface ProviderThreadBinding {
  readonly appThreadId: string;
  readonly providerKey: ProviderKey;
  readonly nativeSessionId: string | null;
  readonly resumeCursor: unknown;
  readonly lastSyncedTurnSeq: number;
  readonly promptCacheTtlMs: number;
  readonly lastActiveAt: string;
  readonly updatedAt: string;
}

export interface ContextHandoffPlan {
  readonly appThreadId: string;
  readonly targetProvider: ProviderKey;
  readonly mode: 'reuse_warm' | 'reuse_cold' | 'bootstrap';
  readonly nativeSessionId: string | null;
  readonly resumeCursor: unknown;
  readonly lastSyncedTurnSeq: number;
  readonly latestTurnSeq: number;
  readonly cacheWarm: boolean;
  readonly cacheRemainingMs: number;
  readonly deltaTurns: readonly AppThreadTurnRecord[];
  readonly promptDeltaText: string;
}

export interface BotDelegationSpan {
  readonly providerKey: ProviderKey;
  readonly startTurn: number;
  readonly endTurn: number;
  readonly agentLabel: string;
  readonly dispatchIds: readonly string[];
}

export interface OrchDispatchOutboxPayload {
  readonly runId: string;
  readonly taskId: string;
  readonly dispatchId: string;
  readonly providerKey: ProviderKey;
  readonly assigneeHandle: string;
  readonly worktreePath: string | null;
  readonly preamble: string;
  readonly appThreadId: string | null;
  readonly executionGroupId?: string | null;
  readonly groupSeq?: number | null;
  readonly followUpOfDispatchId?: string | null;
}

export interface OrchRunSnapshot {
  readonly run: OrchRunRecord;
  readonly tasks: readonly OrchTaskRecord[];
  readonly dispatches: readonly OrchDispatchRecord[];
  readonly pendingQuestions: readonly OrchQuestionRecord[];
  readonly unreadMessageCount: number;
  readonly delegationSpans: readonly BotDelegationSpan[];
}

export type CompactReceiptOutcome =
  | 'succeeded'
  | 'failed_verifiable'
  | 'blocked_question'
  | 'blocked_permission'
  | 'blocked_spec_conflict'
  | 'stalled_recovered'
  | 'circuit_broken';

export interface WorkerTranscriptPointer {
  readonly sessionFile: string | null;
  readonly providerSessionId: string | null;
  readonly startByteOffset?: number;
  readonly totalChars: number;
}

export type CompactReceiptNextAction =
  | 'promote_downstream'
  | 'advance_group_next_card'
  | 'steer_retry_once'
  | 'answer_question'
  | 'review_permission_card'
  | 'open_spec_amendment_card'
  | 'await_human_breaker_reset';

export interface CompactDispatchReceipt {
  readonly dispatchId: string;
  readonly taskId: string;
  readonly taskCode: string | null;
  readonly executionGroupId: string | null;
  readonly threadId: string | null;
  readonly assigneeBotId: string;
  readonly outcome: CompactReceiptOutcome;
  readonly commitSha: string | null;
  readonly checkpointId: string | null;
  readonly changedFilesCount: number;
  readonly outOfScopeCount: number;
  readonly diffStat: string;
  readonly verifyCommand: string | null;
  readonly verifyExitCode: number | null;
  readonly diagnosticHead: string | null;
  readonly remainingBudget: {
    readonly business: number;
    readonly acceptance: number;
    readonly task: number;
  } | null;
  readonly nextAction: CompactReceiptNextAction;
  readonly transcriptRef: WorkerTranscriptPointer;
}

export type WorkerEscalationKind =
  'question' | 'permission' | 'spec_conflict' | 'env_blocker';

export interface WorkerEscalationOption {
  readonly id: string;
  readonly label: string;
  readonly tradeoff: string;
  readonly specPatch?: unknown;
}

export interface WorkerEscalationRequest {
  readonly runId: string;
  readonly dispatchId: string;
  readonly threadId: string;
  readonly dispatchCapability: string;
  readonly kind: WorkerEscalationKind;
  readonly title: string;
  readonly detail: string;
  readonly inspectedFiles?: readonly string[];
  readonly conflictingReqIds?: readonly string[];
  readonly requestedScope?: readonly string[];
  readonly requestedCommand?: string;
  readonly options?: readonly WorkerEscalationOption[];
  readonly recommendedOption?: string;
  readonly safeDefaultAction?: string;
}

export type SupervisedWorkerPhase =
  | 'queued'
  | 'starting'
  | 'working_model'
  | 'working_tool'
  | 'waiting_approval'
  | 'waiting_answer'
  | 'deliberate_rest'
  | 'settled'
  | 'stalled_or_lost';

export type ProcessLivenessVerdict = 'live' | 'exited' | 'unverifiable';

export interface SupervisorTransitionEvent {
  readonly threadId: string;
  readonly dispatchId: string | null;
  readonly edge:
    | 'spawn_queued'
    | 'session_ready'
    | 'model_stream_delta'
    | 'root_tool_start'
    | 'root_tool_end'
    | 'approval_opened'
    | 'approval_closed'
    | 'question_opened'
    | 'question_answered'
    | 'turn_stopped'
    | 'worker_settled'
    | 'process_exited'
    | 'gate_failed';
  readonly toolCallId?: string;
  readonly errorHead?: string;
  readonly treeSha?: string;
  readonly atMs?: number;
}
