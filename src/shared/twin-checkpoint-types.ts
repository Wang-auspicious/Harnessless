/**
 * Domain types for Harnessless Single-Executor Fine-Grained Twin Checkpoint Graphs
 * and DeepSeek Super-Agent / Accordee-inspired Attention & Parallel Workflow Overview.
 *
 * Core architectural invariant:
 * - PM Agent decomposes a software workflow into fine-grained atomic Checkpoint Nodes
 *   grouped inside Phase Containers, interspersed with Gate, Decision, Checkpoint,
 *   and Restore nodes.
 * - A SINGLE persistent Worker Agent (not 1 agent per small node) traverses the graph
 *   step-by-step. Each node anchors progress, enforces bounded context compaction for
 *   long-horizon stability, and enables clean checkpoint rollback with Ghost revisions.
 */

import type {
  KernelId,
  MasterStage,
  UnifiedThreadKind,
  UnifiedThreadProjection,
  UnifiedThreadStatus,
} from './v4-types.ts';
import type {MorandiTint, SwarmThreadStatus} from './swarm-types.ts';

export type TwinExecutionModel = 'single-executor-checkpoints';

export type TwinCheckpointNodeKind =
  | 'start'
  | 'phase'
  | 'task'
  | 'gate'
  | 'decision'
  | 'checkpoint'
  | 'restore'
  | 'archive';

export type TwinCheckpointStatus =
  | 'pending'
  | 'active'
  | 'passed'
  | 'failed'
  | 'awaiting_human'
  | 'rolled_back'
  | 'ghost';

export interface TwinExecutorBinding {
  readonly executorId: string;
  readonly displayName: string;
  readonly kernelId: KernelId;
  readonly modelLabel: string;
  readonly contextBudgetPct: number;
  readonly maxContextTokens: number;
  readonly compactionCount: number;
  readonly status: 'idle' | 'working' | 'awaiting_human' | 'paused';
}

export interface TwinCheckpointNode {
  readonly routingHistory?: readonly NonNullable<
    TwinCheckpointNode['routing']
  >[];
  readonly routing?: {
    readonly decisionId: string;
    readonly topology: string;
    readonly reasonCodes: readonly string[];
    readonly effect: string;
    readonly admitted: number;
    readonly queued: boolean;
  };
  readonly id: string;
  readonly code: string;
  readonly parentPhaseId: string | null;
  readonly kind: TwinCheckpointNodeKind;
  readonly title: string;
  readonly description: string;
  readonly status: TwinCheckpointStatus;
  readonly fileScope: readonly string[];
  readonly acceptanceChecks: readonly string[];
  readonly inputContract: string;
  readonly outputContract: string;
  readonly checkpointHash: string | null;
  readonly contextDigest: string;
  readonly contextBudgetPct: number;
  readonly compactionReset: boolean;
  readonly attempt: number;
  readonly revision: number;
  readonly ghostOfNodeId: string | null;
  readonly restoreTargetId: string | null;
  readonly collapsed?: boolean;
  readonly updatedAt: string;
  readonly taskId?: string;
  readonly confirmedBy?: 'execution' | 'human';
}

export interface TwinCheckpointEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly kind: 'sequence' | 'gate_pass' | 'rollback' | 'ghost_branch';
  readonly label: string;
}

export interface TwinRollbackRecord {
  readonly id: string;
  readonly fromNodeId: string;
  readonly targetCheckpointId: string;
  readonly reason: string;
  readonly ghostedNodeIds: readonly string[];
  readonly restoredRevision: number;
  readonly createdAt: string;
}

export interface TwinWorkflowGraph {
  readonly graphId: string;
  readonly sessionId: string;
  readonly title: string;
  readonly executionModel: TwinExecutionModel;
  readonly plannerRole: 'pm-agent';
  readonly executor: TwinExecutorBinding;
  readonly activeNodeId: string | null;
  readonly totalCheckpoints: number;
  readonly passedCheckpoints: number;
  readonly contextStabilityScore: number;
  readonly revision: number;
  readonly nodes: readonly TwinCheckpointNode[];
  readonly edges: readonly TwinCheckpointEdge[];
  readonly rollbackHistory: readonly TwinRollbackRecord[];
  readonly updatedAt: string;
  readonly source?: 'project' | 'demo';
  readonly planId?: string;
}

/* -------------------------------------------------------------------------- */
/* Super-Agent Cross-Workflow Attention, Memory & Proactive Rules             */
/* -------------------------------------------------------------------------- */

export type AttentionStage =
  'person_answer' | 'person_review' | 'person_blocked' | 'person_delivery';

export type AttentionImpact = 'one_way_door' | 'two_way_door' | 'unknown';

export interface AttentionOption {
  readonly id: string;
  readonly label: string;
  readonly tone?: 'primary' | 'default' | 'danger';
}

export interface SuperAgentAttentionItem {
  readonly id: string;
  readonly sessionId: string;
  readonly workflowTitle: string;
  readonly threadId?: string;
  readonly approvalId?: string;
  readonly nodeId?: string;
  readonly decision?: import('./command-types.ts').DecisionLedgerItem;
  readonly prompt?: {readonly entryId: string; readonly channelId: string};
  readonly stage: AttentionStage;
  readonly impact: AttentionImpact;
  readonly title: string;
  readonly question: string;
  readonly options: readonly AttentionOption[];
  readonly recommendedOptionId: string;
  readonly sourceLabel: string;
  readonly createdAt: string;
}

export interface ParallelSubThreadDigest {
  readonly threadId: string;
  readonly rootPostId: string;
  readonly title: string;
  readonly status: SwarmThreadStatus | UnifiedThreadStatus;
  readonly colorToken: MorandiTint;
  readonly activeAgentId: string;
  readonly summary: string;
  readonly source?: 'chief' | 'swarm';
  readonly threadKind?: UnifiedThreadKind;
  readonly botId?: string;
  readonly botName?: string;
  readonly vendorBrand?: string;
  readonly modelLabel?: string;
  readonly activeTool?: string | null;
  readonly isStalled?: boolean;
  readonly heartbeatAt?: string;
  readonly eventCount?: number;
  readonly parentThreadId?: string | null;
}

export interface ParallelWorkflowSummary {
  readonly sessionId: string;
  readonly title: string;
  readonly stage: MasterStage;
  readonly workspaceLabel: string;
  readonly executorLabel: string;
  readonly totalCheckpoints: number;
  readonly passedCheckpoints: number;
  readonly contextStabilityScore: number;
  readonly activeThreadCount: number;
  readonly needsYouCount: number;
  readonly threads: readonly ParallelSubThreadDigest[];
  readonly updatedAt: string;
  readonly source?: TwinWorkflowGraph['source'];
}

export interface WorkspaceMemoryItem {
  readonly id: string;
  readonly sessionId: string;
  readonly workflowTitle: string;
  readonly agentRole: 'master' | 'pm' | 'architect' | 'worker' | 'qa';
  readonly kind: 'decision' | 'checkpoint' | 'finding' | 'handoff';
  readonly title: string;
  readonly summary: string;
  readonly createdAt: string;
}

export type ProactiveTrustMode = 'off' | 'observe' | 'auto';

export interface ProactiveRuleRecord {
  readonly id: string;
  readonly name: string;
  readonly sourceKind: 'github_pr' | 'ci_gate' | 'spec_drift' | 'schedule';
  readonly triggerExpr: string;
  readonly trustMode: ProactiveTrustMode;
  readonly actionSummary: string;
  readonly lastTriggeredAt: string | null;
  readonly hitCount24h: number;
}

export interface SuperAgentOverviewPayload {
  readonly needsYou: readonly SuperAgentAttentionItem[];
  readonly workflows: readonly ParallelWorkflowSummary[];
  readonly threads?: readonly UnifiedThreadProjection[];
  readonly memoryItems: readonly WorkspaceMemoryItem[];
  readonly proactiveRules: readonly ProactiveRuleRecord[];
  readonly stats24h: {
    readonly activeWorkflows: number;
    readonly activeSubThreads: number;
    readonly checkpointsPassed: number;
    readonly rollbacks: number;
    readonly healthyExecutors: number;
    readonly totalNeedsYou: number;
  };
  readonly generatedAt: string;
}
