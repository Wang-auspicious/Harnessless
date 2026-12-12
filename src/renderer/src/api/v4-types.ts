/**
 * SDLC-Studio v4 Renderer Wire Types.
 * Kept 100% aligned with `src/shared/v4-types.ts` and `/api/v4/*` routes.
 */

import type {
  VerifiedTaskCandidate,
  WorkspaceProjectReference,
} from '../../../shared/v4-types.ts';

export type KernelId =
  | 'master'
  | 'claude-code'
  | 'codex'
  | 'gemini-cli'
  | 'opencode'
  | 'pi'
  | 'native-api';

export type TaskNodeRole =
  'architect' | 'coder' | 'tester' | 'reviewer' | 'steward';

export type SessionStage =
  'intent' | 'spec' | 'tasks' | 'executing' | 'review' | 'delivered';

export type SessionMode = 'solo' | 'team';
export type SessionExecutionMode = 'auto' | 'live' | 'local';

export interface MasterSession {
  readonly projectName?: string;
  readonly titleCustomized?: boolean;
  readonly forkParentSessionId?: string;
  readonly forkSourceThreadId?: string;
  readonly sessionKind: 'workspace' | 'demo' | 'benchmark';
  readonly id: string;
  readonly title: string;
  readonly mode: SessionMode;
  readonly executionMode: SessionExecutionMode;
  readonly permissionMode?: import('../../../shared/cli-permission-mode.ts').CliPermissionMode;
  readonly workspacePath: string;
  readonly hubId: string;
  readonly repoId: string;
  readonly stage: SessionStage;
  readonly term: number;
  readonly crPassed: boolean;
  readonly activePlanId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BuzzDecisionCard {
  readonly conclusion: string;
  readonly evidence: readonly string[];
  readonly recommendation: string;
  readonly risk: string;
  readonly decisionNeeded: string;
  readonly actionNeeded: string;
}

export interface GrillingOption {
  readonly id: string;
  readonly label: string;
  readonly rationale: string;
  readonly recommended?: boolean;
}

export interface GrillingQuestion {
  readonly id: string;
  readonly label: string;
  readonly isForkQuestion?: boolean;
  readonly defaultOptionId: string;
  readonly selectedOptionId?: string;
  readonly customAnswer?: string;
  readonly options: readonly GrillingOption[];
}

export interface GrillingCardPayload {
  readonly round: number;
  readonly title: string;
  readonly summary: string;
  readonly settled: readonly string[];
  readonly questions: readonly GrillingQuestion[];
  readonly resolved?: boolean;
}

export type WorkspaceTabId =
  | 'overview'
  | 'browser'
  | 'bot_group'
  | 'delivery'
  | 'doc'
  | 'thread'
  | 'board'
  | 'preview'
  | 'code'
  | 'tasks'
  | 'verify'
  | 'kernels'
  | 'dag'
  | 'profile';

export interface CollabMessageMeta {
  readonly collabId: string;
  readonly fromKernel: KernelId;
  readonly toKernel: KernelId;
  readonly kind: string;
  readonly taskId?: string | null;
  readonly targetTab?: WorkspaceTabId | string;
}

export interface TraceProgressItem {
  readonly fileChange?: import('../../../shared/conversation-files.ts').ConversationFileChange;
  readonly fileEvidence?: 'archived-base' | 'archived-diff';
  readonly fileRead?: import('../../../shared/conversation-files.ts').ConversationFileRead;
  readonly toolInput?: Readonly<Record<string, unknown>>;
  readonly webFetch?: import('../../../shared/web-fetch-input.ts').WebFetchInput;
  readonly shell?: import('../../../shared/v4-types.ts').ShellToolTrace;
  readonly verb: string;
  readonly object: string;
  readonly outcome: string;
  readonly status: 'running' | 'done' | 'failed' | 'pending' | string;
  readonly detail?: string;
  readonly kernelId?: KernelId;
  readonly taskId?: string;
}

export interface MasterChatMessage {
  readonly id: string;
  readonly sessionId: string;
  readonly role: 'human' | 'master' | 'agent' | 'system';
  readonly agentKernel: KernelId;
  readonly kind:
    | 'text'
    | 'decision_card'
    | 'grilling'
    | 'collab_event'
    | 'trace_summary'
    | 'ship_card';
  readonly content: string;
  readonly decisionCard?: BuzzDecisionCard;
  readonly grilling?: GrillingCardPayload;
  readonly collabMeta?: CollabMessageMeta;
  readonly traceItems?: readonly TraceProgressItem[];
  readonly createdAt: string;
}

export interface ConsensusLogEntry {
  readonly id: string;
  readonly sessionId: string;
  readonly term: number;
  readonly logSeq: number;
  readonly authorPrincipalId: string;
  readonly authorKind: string;
  readonly entryType: string;
  readonly specAnchorId: string | null;
  readonly payloadJson: string;
  readonly commitState: string;
  readonly createdAt: string;
}

export type KanoAnswer = 'like' | 'expect' | 'neutral' | 'tolerate' | 'dislike';

export interface BwsMapping {
  readonly fuzzyTerm: string;
  readonly engineeringMetric: string;
  readonly assertion: string;
  readonly bestWorstScore?: number;
}

export interface KanoAhpInputItem {
  readonly reqId: string;
  readonly title: string;
  readonly functional?: KanoAnswer;
  readonly dysfunctional?: KanoAnswer;
  readonly samples?: readonly {
    readonly functional: KanoAnswer;
    readonly dysfunctional: KanoAnswer;
  }[];
  readonly bwsMappings?: readonly BwsMapping[];
}

export interface KanoAhpScoreItem {
  readonly reqId: string;
  readonly title: string;
  readonly kanoCategory: 'M' | 'O' | 'A' | 'I' | 'R' | 'Q';
  readonly betterSI: number;
  readonly worseDSI: number;
  readonly priorityBucket: 'p0_must' | 'p1_compete' | 'backlog' | 'rejected';
  readonly ahpWeight: number;
  readonly bwsMappings: readonly BwsMapping[];
}

export interface QuantizationResult {
  readonly items: readonly KanoAhpScoreItem[];
  readonly ahpWeights: readonly number[];
  readonly lambdaMax: number;
  readonly ci: number;
  readonly cr: number;
  readonly passed: boolean;
  readonly maxConflictPair?: readonly [number, number];
  readonly diagnostic: string;
}

export interface BoardNodeDoc {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly specModuleId: string;
  readonly status: string;
  readonly summary?: string;
}

export interface BoardEdgeDoc {
  readonly id: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly label: string;
}

export interface BoardSceneDoc {
  readonly nodes: readonly BoardNodeDoc[];
  readonly edges: readonly BoardEdgeDoc[];
  readonly revision: number;
}

export interface SpecModuleContract {
  readonly moduleId: string;
  readonly boardNodeId: string;
  readonly title: string;
  readonly ownerPrincipalIds: readonly string[];
  readonly boundaryPseudocode: string;
  readonly allowedPaths: readonly string[];
  readonly verificationChecks: readonly string[];
}

export interface SpecSettledDecision {
  readonly decisionId: string;
  readonly origin: string;
  readonly logSeq: number;
  readonly summary: string;
}

export interface SpecOpenPinRef {
  readonly pinId: string;
  readonly pinNumber: number;
  readonly surfaceType: ArtifactSurfaceType;
  readonly status: ArtifactPinStatus;
}

export interface SpecBoundaryCase {
  readonly id: string;
  readonly trigger: string;
  readonly expectedStatusOrError: string;
  readonly invariant: string;
}

export interface NonFunctionalBudget {
  readonly maxMemoryModel?: string;
  readonly latencyP95Ms?: number;
  readonly concurrencyTarget?: number;
  readonly notes: readonly string[];
}

export interface UiStateTransition {
  readonly viewName: string;
  readonly state:
    'empty' | 'loading' | 'error' | 'ready' | 'modal' | 'collapsed';
  readonly trigger: string;
  readonly expectedBehavior: string;
}

export interface SemanticAnchorContract {
  readonly testId: string;
  readonly role: string;
  readonly purpose: string;
}

export interface SpecIRContract {
  readonly specId: string;
  readonly term: number;
  readonly status: string;
  readonly goals: readonly string[];
  readonly nonGoals: readonly string[];
  readonly kanoSummary: readonly KanoAhpScoreItem[];
  readonly ubiquitousTerms: readonly string[];
  readonly modules: readonly SpecModuleContract[];
  readonly settledDecisions: readonly SpecSettledDecision[];
  readonly openPins: readonly SpecOpenPinRef[];
  readonly boundaryErrorMatrix?: readonly SpecBoundaryCase[];
  readonly nonFunctionalBudget?: NonFunctionalBudget;
  readonly uiStateTransitions?: readonly UiStateTransition[];
  readonly semanticAnchors?: readonly SemanticAnchorContract[];
  readonly compileDiagnostics?: readonly string[];
  readonly revision: number;
}

export type ArtifactSurfaceType =
  'board' | 'spec_ir' | 'code_diff' | 'html_verify';

export type ArtifactPinStatus =
  'waiting_on_agent' | 'waiting_on_human' | 'resolved';

export interface ArtifactPin {
  readonly id: string;
  readonly sessionId: string;
  readonly surfaceType: ArtifactSurfaceType;
  readonly anchorJson: string;
  readonly specNodeId: string | null;
  readonly pinNumber: number;
  readonly promptText: string;
  readonly status: ArtifactPinStatus;
  readonly replyText: string | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

export type DecomposedTaskStatus =
  'pending' | 'ready' | 'running' | 'completed' | 'failed' | 'paused';

export interface DecomposedTaskNode {
  readonly id: string;
  readonly planId: string;
  readonly title: string;
  readonly description: string;
  readonly role: TaskNodeRole;
  readonly assignedKernel: KernelId;
  readonly dependsOn: readonly string[];
  readonly fileScope: readonly string[];
  readonly acceptanceChecks: readonly string[];
  readonly status: DecomposedTaskStatus;
  readonly waveIndex: number;
  readonly worktreeBranch: string | null;
  readonly worktreePath: string | null;
  readonly checkpointId: string | null;
  readonly outputSummary: string | null;
  readonly diffStats: {
    readonly added: number;
    readonly removed: number;
    readonly filesChanged: number;
  };
  readonly beforeTreeSha?: string | null;
  readonly afterTreeSha?: string | null;
  readonly error?: string | null;
}

export interface TaskDecompositionPlan {
  readonly id: string;
  readonly sessionId: string;
  readonly specRevision: number;
  readonly status: string;
  readonly tasks: readonly DecomposedTaskNode[];
  readonly verifiedCandidate?: VerifiedTaskCandidate;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type TaskMutation =
  | {
      readonly op: 'split';
      readonly taskId: string;
      readonly parts: readonly {
        readonly title: string;
        readonly description?: string;
        readonly role?: TaskNodeRole;
        readonly assignedKernel?: KernelId;
        readonly fileScope: readonly string[];
        readonly acceptanceChecks?: readonly string[];
      }[];
    }
  | {
      readonly op: 'merge';
      readonly taskIds: readonly string[];
      readonly title: string;
      readonly description?: string;
      readonly assignedKernel?: KernelId;
    }
  | {
      readonly op: 'reassign_kernel';
      readonly taskId: string;
      readonly assignedKernel: KernelId;
    }
  | {
      readonly op: 'update_deps';
      readonly taskId: string;
      readonly dependsOn: readonly string[];
    }
  | {
      readonly op: 'edit_checks';
      readonly taskId: string;
      readonly acceptanceChecks: readonly string[];
      readonly fileScope?: readonly string[];
    }
  | {
      readonly op: 'add_task';
      readonly title: string;
      readonly description: string;
      readonly role: TaskNodeRole;
      readonly assignedKernel: KernelId;
      readonly dependsOn?: readonly string[];
      readonly fileScope: readonly string[];
      readonly acceptanceChecks: readonly string[];
    }
  | {
      readonly op: 'remove_task';
      readonly taskId: string;
    };

export interface TurnDiffFileEntry {
  readonly status?: 'A' | 'D' | 'M';
  readonly patchUnavailable?: boolean;
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly patch: string;
}

export interface LiveGitDiffFile {
  readonly path: string;
  readonly status: 'M' | 'A' | 'D' | 'R' | 'U' | 'C';
  readonly added: number | null;
  readonly removed: number | null;
  readonly patchUnavailable?: boolean;
  readonly patch?: string;
}

export interface TurnDiffSnapshot {
  readonly id: string;
  readonly sessionId: string;
  readonly taskId: string;
  readonly kernelId: KernelId;
  readonly beforeTreeSha: string;
  readonly afterTreeSha: string;
  readonly files: readonly TurnDiffFileEntry[];
  readonly createdAt: string;
}

export interface ShipReviewFinding {
  readonly id: string;
  readonly severity: 'info' | 'warn' | 'blocker';
  readonly category: 'security' | 'contract' | 'concurrency' | 'quality';
  readonly filePath: string;
  readonly summary: string;
  readonly fixedBySteward: boolean;
}

export interface ShipStewardFix {
  readonly id: string;
  readonly summary: string;
  readonly rollbackRecipe: string;
  readonly filesTouched: readonly string[];
}

export interface ShipReviewBundle {
  readonly id: string;
  readonly sessionId: string;
  readonly planId: string;
  readonly reviewDepth: 'fast' | 'standard' | 'deep';
  readonly reviewerKernel: KernelId;
  readonly coderKernels: readonly KernelId[];
  readonly antiSelfApprovalPassed: boolean;
  readonly findings: readonly ShipReviewFinding[];
  readonly stewardFixes: readonly ShipStewardFix[];
  readonly policyMode: 'shadow' | 'enforced';
  readonly wouldApprove: boolean;
  readonly answerHtml: string;
  readonly verdict: 'pending' | 'passed' | 'rejected';
  readonly createdAt: string;
}

export interface NativeKernelCard {
  readonly kernelId: KernelId;
  readonly displayName: string;
  readonly command: string;
  readonly installed: boolean;
  readonly version: string | null;
  readonly binaryPath: string | null;
  readonly defaultRoles: readonly TaskNodeRole[];
  readonly status: 'ready' | 'missing' | 'degraded' | 'builtin';
  readonly statusDetail?: string;
  readonly lastCheckedAt: string;
}

export interface CollabFeedItem {
  readonly id: string;
  readonly sessionId: string;
  readonly seq: number;
  readonly fromKernel: KernelId;
  readonly toKernel: KernelId;
  readonly kind: string;
  readonly taskId: string | null;
  readonly audienceScope: string;
  readonly content: string;
  readonly createdAt: string;
}

export interface HostedAppCard {
  readonly id: string;
  readonly sessionId: string;
  readonly name: string;
  readonly versionTag: string;
  readonly workspacePath: string;
  readonly entryCommand: string;
  readonly urlOrPort: string;
  readonly status: string;
  readonly commitSha: string;
  readonly npsScore: number | null;
  readonly csatScore: number | null;
  readonly updatedAt: string;
}

export interface CatchupSummaryItem {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly stage: SessionStage;
  readonly pendingPins: number;
  readonly pendingShipReview: boolean;
  readonly latestSummary: string;
  readonly updatedAt: string;
}

export interface WorkspaceFileEntry {
  readonly path: string;
  readonly kind: 'file' | 'dir';
  readonly sizeBytes: number;
}

export interface WorkspaceFileContent {
  readonly path: string;
  readonly content: string;
  readonly lineCount: number;
  readonly truncated: boolean;
}

export interface V4BootstrapPayload {
  readonly sessions: readonly MasterSession[];
  readonly kernels: readonly NativeKernelCard[];
  readonly roleRouting: Record<TaskNodeRole, KernelId>;
  readonly hostedApps: readonly HostedAppCard[];
  readonly pendingApprovalsCount: number;
  readonly activeSessionId: string | null;
  readonly inheritExternalMcp?: boolean;
  readonly gateway?: GatewaySnapshot;
  readonly dashboard?: DashboardSummaryPayload;
}

export interface V4SessionDetail {
  readonly historyMarkers?: readonly import('../../../shared/v4-types.ts').ChannelHistoryMarker[];
  readonly session: MasterSession;
  readonly messages: readonly MasterChatMessage[];
  readonly consensusLog: readonly ConsensusLogEntry[];
  readonly quantization: QuantizationResult | null;
  readonly board: BoardSceneDoc;
  readonly specIR: SpecIRContract;
  readonly pins: readonly ArtifactPin[];
  readonly activePlan: TaskDecompositionPlan | null;
  readonly diffs: readonly TurnDiffSnapshot[];
  readonly latestShip: ShipReviewBundle | null;
  readonly collabFeed: readonly CollabFeedItem[];
  readonly hostedApps: readonly HostedAppCard[];
  readonly channels?: readonly CollabChannelRecord[];
  readonly posts?: readonly CollabPostRecord[];
  readonly collabDoc?: CollabDocSnapshot;
  readonly unreadQueue?: readonly UnreadQueueItem[];
  readonly schedules?: readonly ScheduledTriggerRecord[];
  readonly delegationSpans?: readonly import('../../../main/orchestration/types.ts').BotDelegationSpan[];
}

export type {BotDelegationSpan} from '../../../main/orchestration/types.ts';

export type {
  ChatReasoningEffort,
  GatewayLocalSyncResult,
  TurnNoticeKind,
  TurnNoticeRecord,
  TurnRetryState,
  UnifiedThreadEventItem,
  UnifiedThreadKind,
  UnifiedThreadProjection,
  UnifiedThreadStatus,
} from '../../../shared/v4-types.ts';

export type {
  SessionJournalEntry,
  SessionJournalSupersededEvent,
  SessionTurnSnapshot,
  TurnFailureReasonKind,
  TurnState,
} from '../../../shared/session-journal-types.ts';

export type {
  SessionPlanPhase,
  SessionPlanSource,
  SessionPlanTaskItem,
  SessionPlanTaskStatus,
  SessionPlanView,
} from '../../../shared/session-plan-types.ts';

export interface SessionJournalResponse {
  readonly sessionId: string;
  readonly channelId: string | null;
  readonly entries: readonly import('../../../shared/session-journal-types.ts').SessionJournalEntry[];
  readonly activeTurn:
    | import('../../../shared/session-journal-types.ts').SessionTurnSnapshot
    | null;
  readonly latestTurn:
    | import('../../../shared/session-journal-types.ts').SessionTurnSnapshot
    | null;
  readonly turns: readonly import('../../../shared/session-journal-types.ts').SessionTurnSnapshot[];
}

export interface V4SseEnvelope {
  readonly threadId?: string;
  readonly type: string;
  readonly sessionId?: string;
  readonly channelId?: string;
  readonly payload?: unknown;
  readonly entry?: import('../../../shared/session-journal-types.ts').SessionJournalEntry;
  readonly turn?: import('../../../shared/session-journal-types.ts').SessionTurnSnapshot;
  readonly turnId?: string;
  readonly supersededAttemptId?: number;
  readonly nextAttemptId?: number;
  readonly event?: import('../../../shared/v4-types.ts').UnifiedThreadEventItem;
  readonly thread?: import('../../../shared/v4-types.ts').UnifiedThreadProjection;
  readonly plan?: import('../../../shared/session-plan-types.ts').SessionPlanView;
}

export type ProviderPresetKind =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'deepseek'
  | 'moonshot'
  | 'zhipu'
  | 'openrouter'
  | 'ollama'
  | 'openai-compatible';

export interface ProviderModelEntry {
  readonly id: string;
  readonly label: string;
  readonly contextK: number;
  readonly supportsTools?: boolean;
  readonly supportsReasoning?: boolean;
  readonly supportedEfforts?: readonly import('../../../shared/v4-types.ts').ChatReasoningEffort[];
  readonly defaultEffort?: import('../../../shared/v4-types.ts').ChatReasoningEffort;
  readonly source?: 'magpie' | 'manual' | 'seed';
}

export interface ProviderApiKeyEntry {
  readonly id: string;
  readonly label: string;
  readonly keyPreview: string;
  readonly rawKey?: string;
  readonly enabled: boolean;
  readonly quotaExhausted?: boolean;
}

export interface ModelProviderRecord {
  readonly id: string;
  readonly name: string;
  readonly kind: ProviderPresetKind;
  readonly baseUrl: string;
  readonly apiKeys: readonly ProviderApiKeyEntry[];
  readonly models: readonly ProviderModelEntry[];
  readonly enabled: boolean;
  readonly priority: number;
  readonly healthStatus: 'untested' | 'ok' | 'degraded' | 'error';
  readonly lastError: string | null;
  readonly updatedAt: string;
}

export type RoutingStrategy = 'order' | 'rotate' | 'context-tiered';

export interface RoutingTarget {
  readonly id: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly harnessId?: KernelId;
  readonly maxContextK?: number;
  readonly weight?: number;
}

export interface RoutingGroupRecord {
  readonly id: string;
  readonly name: string;
  readonly strategy: RoutingStrategy;
  readonly targets: readonly RoutingTarget[];
  readonly failoverEnabled: boolean;
  readonly updatedAt: string;
}

export type AgentBindingKind =
  'provider_model' | 'routing_group' | 'cli_harness';

export type AgentRoleKey =
  | 'coordinator'
  | 'pm_analyst'
  | 'architect'
  | 'ui_prototyper'
  | 'engineer'
  | 'reviewer'
  | 'human_teammate'
  | 'custom';

export interface ModelProfileRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly bindings: Readonly<
    Record<
      string,
      {
        readonly bindingKind: AgentBindingKind;
        readonly providerId?: string;
        readonly modelId?: string;
        readonly routingGroupId?: string;
        readonly harnessId?: KernelId;
      }
    >
  >;
  readonly active: boolean;
  readonly updatedAt: string;
}

export interface AgentPersonaRecord {
  readonly id: string;
  readonly displayName: string;
  readonly handle: string;
  readonly roleKey: AgentRoleKey;
  readonly avatarKey: string;
  readonly accentColor: string;
  readonly bindingKind: AgentBindingKind;
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly routingGroupId: string | null;
  readonly harnessId: KernelId | null;
  readonly systemPrompt: string;
  readonly resolvedModelLabel: string;
  readonly enabled: boolean;
  readonly updatedAt: string;
}

export type ConnectorKind = 'slack' | 'github' | 'notion' | 'google_docs';

export interface ExternalConnectorRecord {
  readonly id: string;
  readonly kind: ConnectorKind;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly config: Readonly<Record<string, string>>;
  readonly status: 'disconnected' | 'configured' | 'synced';
  readonly lastSyncAt: string | null;
  readonly updatedAt: string;
}

export interface PrivacyMaskingConfig {
  readonly enabled: boolean;
  readonly maskSecrets: boolean;
  readonly maskEmails: boolean;
  readonly allowDomains: readonly string[];
}

export interface GatewaySnapshot {
  readonly providers: readonly ModelProviderRecord[];
  readonly routingGroups: readonly RoutingGroupRecord[];
  readonly profiles: readonly ModelProfileRecord[];
  readonly agents: readonly AgentPersonaRecord[];
  readonly connectors: readonly ExternalConnectorRecord[];
  readonly privacyMasking: PrivacyMaskingConfig;
}

export interface CollabChannelRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly createdAt: string;
}

export type PostAttachmentKind =
  import('../../../shared/v4-types.ts').PostAttachmentKind;

export interface SlackTraceSourceRef {
  readonly label: string;
  readonly targetTab?: WorkspaceTabId;
  readonly blockId?: string;
  readonly path?: string;
}

export interface SlackTraceStep {
  readonly publication?: import('../../../shared/conversation-files.ts').PublishedArtifactReceipt;
  readonly artifactOpen?: import('../../../shared/conversation-files.ts').PublishedArtifactReceipt;
  readonly fileEvidence?: 'archived-base' | 'archived-diff';
  readonly fileRead?: import('../../../shared/conversation-files.ts').ConversationFileRead;
  readonly toolInput?: Readonly<Record<string, unknown>>;
  readonly webFetch?: import('../../../shared/web-fetch-input.ts').WebFetchInput;
  readonly target?: string;
  readonly fileChange?: import('../../../shared/conversation-files.ts').ConversationFileChange;
  readonly shell?: import('../../../shared/v4-types.ts').ShellToolTrace;
  readonly precedingThinking?: readonly string[];
  readonly backgroundTask?: import('../../../shared/v4-types.ts').BackgroundTaskRecord;
  readonly wrapUp?: import('../../../shared/v4-types.ts').TurnWrapUpPayload;
  readonly id: string;
  readonly label: string;
  readonly kind?: 'thinking' | 'search' | 'tool' | 'calendar' | 'doc';
  readonly detail?: string;
  readonly status?: 'pending' | 'running' | 'done' | 'failed';
  readonly sources?: readonly SlackTraceSourceRef[];
}

export interface MeetingAttendeeRef {
  readonly id: string;
  readonly name: string;
  readonly handle: string;
  readonly avatarKey: string;
  readonly role?: string;
}

export interface PostAttachment {
  readonly workspaceQuote?: string;
  readonly publication?: import('../../../shared/conversation-files.ts').PublishedArtifactReceipt;
  readonly id: string;
  readonly kind: PostAttachmentKind;
  readonly title: string;
  readonly subtitle?: string;
  readonly url?: string;
  readonly htmlContent?: string;
  readonly markdownContent?: string;
  readonly blockId?: string;
  readonly mimeType?: string;
  readonly fileSizeBytes?: number;
  readonly fileName?: string;
  readonly domain?: string;
  readonly previewImageUrl?: string;
  readonly durationLabel?: string;
  readonly pollOptions?: readonly {
    readonly id: string;
    readonly label: string;
    readonly description: string;
    readonly votes: number;
    readonly recommended?: boolean;
  }[];
  readonly selectedPollOptionId?: string;
  readonly meetingTitle?: string;
  readonly meetingTime?: string;
  readonly meetingDuration?: string;
  readonly meetingStatus?: 'live' | 'converged' | 'scheduled';
  readonly attendees?: readonly MeetingAttendeeRef[];
  readonly summaryPoints?: readonly string[];
  readonly reasoningSummary?: string;
  readonly activity?: readonly import('../../../shared/v4-types.ts').ConversationActivity[];
  readonly traceMode?: 'compact' | 'plan';
  readonly traceStatus?: 'running' | 'done';
  readonly traceSteps?: readonly SlackTraceStep[];
  readonly promptLead?: string;
  readonly promptChoices?: readonly string[];
  readonly swarmThreadId?: string;
  readonly swarmColor?: 'sage' | 'mist' | 'sand' | 'lavender';
  readonly swarmPhase?: 'intake' | 'architecture' | 'implementation' | 'review';
  readonly swarmStatus?:
    'queued' | 'running' | 'awaiting_human' | 'done' | 'failed';
  readonly swarmFileScope?: readonly string[];
  readonly swarmGatePrompt?: string;
  readonly swarmCandidateAvailable?: boolean;
  readonly workspaceProject?: WorkspaceProjectReference;
  readonly notice?: import('../../../shared/v4-types.ts').TurnNoticeRecord;
  readonly mediaId?: string;
  readonly wrapUp?: import('../../../shared/v4-types.ts').TurnWrapUpPayload;
  readonly backgroundTask?: import('../../../shared/v4-types.ts').BackgroundTaskRecord;
  readonly compaction?: import('../../../shared/v4-types.ts').CompactionNoticePayload;
}

export interface WorkspaceGitInfo {
  readonly workspacePath: string;
  readonly isGitRepo: boolean;
  readonly currentBranch: string;
  readonly branches: readonly string[];
  readonly recentFolders: readonly string[];
}

export interface UnfurledLinkMeta {
  readonly url: string;
  readonly domain: string;
  readonly title: string;
  readonly subtitle: string;
}

export interface PostReaction {
  readonly emoji: string;
  readonly count: number;
  readonly byViewer: boolean;
  readonly actors: readonly string[];
}

export interface CollabPostRecord {
  readonly hiddenInThread?: boolean;
  readonly readBy?: readonly string[];
  readonly historicalFailure?: import('../../../shared/v4-types.ts').CollabPostRecord['historicalFailure'];
  readonly id: string;
  readonly sessionId: string;
  readonly channelId: string;
  readonly parentPostId: string | null;
  readonly authorId: string;
  readonly authorName: string;
  readonly authorKind: 'human' | 'agent';
  readonly authorAvatar: string;
  readonly authorColor: string;
  readonly modelLabel: string;
  readonly content: string;
  readonly attachments: readonly PostAttachment[];
  readonly mentions: readonly string[];
  readonly reactions: readonly PostReaction[];
  readonly threadStatus: 'open' | 'resolved';
  readonly resolvedBy: string | null;
  readonly replyCount?: number;
  readonly replyAvatars?: readonly string[];
  readonly lastReplyAt?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UnreadQueueItem {
  readonly id: string;
  readonly sessionId: string;
  readonly channelId: string;
  readonly postId: string;
  readonly targetAgentId: string;
  readonly targetAgentName: string;
  readonly fromAuthor: string;
  readonly summary: string;
  readonly status: 'queued' | 'processing' | 'done';
  readonly createdAt: string;
  readonly processedAt: string | null;
}

export interface ScheduledTriggerRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly channelId: string;
  readonly targetAgentId: string;
  readonly targetAgentName: string;
  readonly intervalLabel: string;
  readonly promptText: string;
  readonly enabled: boolean;
  readonly runCount: number;
  readonly lastRunAt: string | null;
  readonly createdAt: string;
}

export type PrdSectionKey =
  | 'overview'
  | 'goals'
  | 'user_stories'
  | 'functional_scope'
  | 'architecture'
  | 'non_functional'
  | 'acceptance_criteria'
  | 'open_questions';

export type DocCommentStatus = 'open' | 'resolved' | 'accepted' | 'dismissed';

export interface DocCommentReply {
  readonly id: string;
  readonly authorName: string;
  readonly authorKind: 'human' | 'agent';
  readonly text: string;
  readonly createdAt: string;
}

export interface DocBlockComment {
  readonly id: string;
  readonly authorName: string;
  readonly authorKind: 'human' | 'agent';
  readonly authorColor: string;
  readonly text: string;
  readonly createdAt: string;
  readonly anchorQuote?: string;
  readonly suggestedReplacement?: string;
  readonly status?: DocCommentStatus;
  readonly queuedForSteering?: boolean;
  readonly replies?: readonly DocCommentReply[];
}

export interface NestedCouncilReport {
  readonly councilId: string;
  readonly sessionId: string;
  readonly rounds: number;
  readonly participants: readonly string[];
  readonly addedCommentsCount: number;
  readonly summary: string;
  readonly createdAt: string;
}

export interface CollabDocBlock {
  readonly id: string;
  readonly sectionKey: PrdSectionKey;
  readonly title: string;
  readonly markdown: string;
  readonly lastAuthorId: string;
  readonly lastAuthorName: string;
  readonly lastAuthorKind: 'human' | 'agent';
  readonly lastAuthorColor: string;
  readonly lastModelLabel: string;
  readonly lastEditedAt: string;
  readonly revision: number;
  readonly comments: readonly DocBlockComment[];
}

export interface DocLineDiffHunk {
  readonly kind: 'context' | 'add' | 'del';
  readonly text: string;
}

export interface CollabDocRevision {
  readonly id: string;
  readonly sessionId: string;
  readonly docKind: 'prd';
  readonly revision: number;
  readonly blockId: string;
  readonly blockTitle: string;
  readonly beforeMarkdown: string;
  readonly afterMarkdown: string;
  readonly diffHunks: readonly DocLineDiffHunk[];
  readonly diffSummary: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly authorKind: 'human' | 'agent';
  readonly authorColor: string;
  readonly modelLabel: string;
  readonly createdAt: string;
}

export interface CollabDocSnapshot {
  readonly sessionId: string;
  readonly docKind: 'prd';
  readonly title: string;
  readonly revision: number;
  readonly blocks: readonly CollabDocBlock[];
  readonly revisions: readonly CollabDocRevision[];
  readonly updatedAt: string;
}

export interface DashboardSummaryPayload {
  readonly agents: readonly (AgentPersonaRecord & {
    readonly state: 'working' | 'queued' | 'idle';
    readonly unreadCount: number;
    readonly editCount: number;
  })[];
  readonly activeSessionsCount: number;
  readonly queuedItems: readonly UnreadQueueItem[];
  readonly schedules: readonly ScheduledTriggerRecord[];
  readonly recentEdits: readonly CollabDocRevision[];
  readonly recentPosts: readonly CollabPostRecord[];
}
