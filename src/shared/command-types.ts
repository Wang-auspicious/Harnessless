/**
 * Authoritative shared types for Upstream Change Lifecycle (`ChangePacket`,
 * `DecisionLedgerItem`) and the Unified Typed Command Registry with 3-tier
 * Progressive Disclosure.
 */

export type ChangeOriginMode = 'greenfield' | 'brownfield';

export type ChangeTier = 'T0' | 'T1' | 'T2' | 'T3';

export type ChangeStage =
  'intake' | 'framed' | 'prd_review' | 'spec_frozen' | 'handoff';

export type DecisionReversibility = 'one_way_door' | 'two_way_door';

export type DecisionStatus = 'open' | 'decided' | 'deferred';

export interface TierClassificationSignals {
  readonly originMode: ChangeOriginMode;
  readonly touchesSchema?: boolean;
  readonly touchesPublicApi?: boolean;
  readonly touchesAuthOrPermissions?: boolean;
  readonly touchesBilling?: boolean;
  readonly estimatedModulesTouched: number;
  readonly isCopyOrFlagOrLocalFix?: boolean;
  readonly isNewProductBet?: boolean;
}

export interface TierClassificationResult {
  readonly tier: ChangeTier;
  readonly reasons: readonly string[];
  readonly allowedStages: readonly ChangeStage[];
}

export interface ChangePacketRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly originMode: ChangeOriginMode;
  readonly tier: ChangeTier;
  readonly stage: ChangeStage;
  readonly title: string;
  readonly rawIntent: string;
  readonly revision: number;
  readonly groundingSnapshotId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DecisionOption {
  readonly id: string;
  readonly label: string;
  readonly tradeoff: string;
}

export interface DecisionLedgerItem {
  readonly id: string;
  readonly sessionId: string;
  readonly packetId: string;
  readonly question: string;
  readonly options: readonly DecisionOption[];
  readonly recommendedOptionId: string;
  readonly reversibility: DecisionReversibility;
  readonly status: DecisionStatus;
  readonly chosenOptionId?: string;
  readonly rationale?: string;
  readonly docAnchor?: string;
  readonly source?: {
    readonly postId: string;
    readonly choiceKey: string;
    readonly channelId?: string;
    readonly parentPostId?: string;
  };
  readonly decidedBy?: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type CommandDomain =
  | 'ui'
  | 'feed'
  | 'packet'
  | 'decision'
  | 'doc'
  | 'grounding'
  | 'spec'
  | 'agent'
  | 'model'
  | 'repo'
  | 'exec'
  | 'policy'
  | 'system';

export type CommandActorKind = 'human' | 'agent' | 'system';

export type CommandActorScope =
  'human_only' | 'human_and_agent' | 'system_internal';

export type CommandRiskTier =
  | 'R0_VIEW_OR_READ'
  | 'R1_REVERSIBLE_MUTATION'
  | 'R2_MILESTONE_CONFIRM'
  | 'R3_EXTERNAL_OR_DESTRUCTIVE';

/**
 * Three-tier Progressive Disclosure exposure levels:
 * - `hot`: included directly in matching Agent role's compact tool list (<= 8).
 * - `catalog`: omitted from default Agent prompt; discovered via `command.search`.
 * - `human_only`: structurally hidden from Agents and rejected at dispatch gate.
 */
export type CommandExposure = 'hot' | 'catalog' | 'human_only';

export type TimelineProjection =
  'silent' | 'receipt_with_undo' | 'inline_approval';

export interface CommandArgProperty {
  readonly type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  readonly description: string;
  readonly required?: boolean;
  readonly enum?: readonly string[];
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
}

export type CommandArgSchema = Readonly<Record<string, CommandArgProperty>>;

export interface CommandCatalogEntry {
  readonly id: string;
  readonly domain: CommandDomain;
  readonly summary: string;
  readonly keywords: readonly string[];
  readonly actorScope: CommandActorScope;
  readonly riskTier: CommandRiskTier;
  readonly exposure: CommandExposure;
  readonly roles?: readonly string[];
  readonly timelineProjection: TimelineProjection;
  readonly argSchema: CommandArgSchema;
}

export interface AgentToolSpec {
  readonly name: string;
  readonly description: string;
  readonly parameters: {
    readonly type: 'object';
    readonly properties: Readonly<Record<string, Record<string, unknown>>>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
}

export interface AgentToolBundle {
  readonly role: string;
  readonly maxHotTools: number;
  readonly hotTools: readonly AgentToolSpec[];
  readonly metaTools: readonly AgentToolSpec[];
  readonly totalCatalogCount: number;
  readonly omittedCatalogCount: number;
}

export interface CommandActor {
  readonly id: string;
  readonly kind: CommandActorKind;
  readonly name?: string;
  readonly role?: string;
}

export interface CommandDispatchRequest {
  readonly sessionId: string;
  readonly commandId: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly actor: CommandActor;
  readonly threadId?: string;
  readonly sourcePostId?: string;
  readonly expectedRevision?: number;
  readonly idempotencyKey?: string;
  readonly confirmed?: boolean;
}

export interface InverseCommandRef {
  readonly commandId: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly targetLockKey?: string;
}

export type ApprovalStatus =
  'pending' | 'approved' | 'rejected' | 'expired' | 'stale';

export type ApprovalAnswer = 'approve' | 'reject';

export interface ApprovalReplyInput {
  readonly sessionId: string;
  readonly approvalId: string;
  readonly action: ApprovalAnswer;
  readonly expectedApprovalRevision?: number;
  readonly note?: string;
}

export interface PendingApprovalRecord {
  readonly revision: number;
  readonly sourcePostId?: string;
  readonly answeredBy?: 'person' | 'coordinator' | 'auto' | 'worker-ended';
  readonly expiresAt?: string;
  readonly coordinatorMayAllow: boolean;
  readonly approvalId: string;
  readonly sessionId: string;
  readonly commandId: string;
  readonly actorId: string;
  readonly threadId?: string;
  readonly postId?: string;
  readonly targetLockKey: string;
  readonly expectedRevision: number;
  readonly payloadHash: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly summary: string;
  readonly riskTier: CommandRiskTier;
  readonly status: ApprovalStatus;
  readonly decidedBy?: string;
  readonly decisionNote?: string;
  readonly executedExecutionId?: string;
  readonly createdAt: string;
  readonly decidedAt?: string;
}

export interface CommandAuditRecord {
  readonly executionId: string;
  readonly sessionId: string;
  readonly commandId: string;
  readonly domain: CommandDomain;
  readonly actorId: string;
  readonly actorKind: CommandActorKind;
  readonly threadId?: string;
  readonly riskTier: CommandRiskTier;
  readonly status: 'executed' | 'pending_approval' | 'rejected' | 'replayed';
  readonly idempotencyKey?: string;
  readonly targetLockKey: string;
  readonly expectedRevision?: number;
  readonly resultRevision?: number;
  readonly inputHash: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly output?: unknown;
  readonly inverseCommand?: InverseCommandRef;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly undoneAt?: string;
  readonly createdAt: string;
}

export type CommandDispatchResult =
  | {
      readonly status: 'executed';
      readonly executionId: string;
      readonly commandId: string;
      readonly targetLockKey: string;
      readonly resultRevision: number;
      readonly output: unknown;
      readonly undoable: boolean;
      readonly timelineProjection: TimelineProjection;
    }
  | {
      readonly status: 'replayed';
      readonly executionId: string;
      readonly commandId: string;
      readonly targetLockKey: string;
      readonly resultRevision: number;
      readonly output: unknown;
      readonly undoable: boolean;
    }
  | {
      readonly status: 'pending_approval';
      readonly executionId: string;
      readonly commandId: string;
      readonly approval: PendingApprovalRecord;
    }
  | {
      readonly status: 'rejected';
      readonly executionId: string;
      readonly commandId: string;
      readonly errorCode: string;
      readonly errorMessage: string;
    };

export interface CommandBatchItem {
  readonly commandId: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly expectedRevision?: number;
  readonly idempotencyKey?: string;
}

export interface CommandBatchRequest {
  readonly sessionId: string;
  readonly actor: CommandActor;
  readonly threadId?: string;
  readonly commands: readonly CommandBatchItem[];
}

export interface CommandBatchResult {
  readonly status: 'executed' | 'rejected' | 'rolled_back';
  readonly results: readonly CommandDispatchResult[];
  readonly rolledBackCount: number;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}
