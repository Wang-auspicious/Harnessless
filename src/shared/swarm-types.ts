/**
 * Modified AG2 Actor-Swarm & 3-Scope Versioned Blackboard domain types.
 * Upgrades stock AG2 Swarm for multi-task, multi-thread parallel SE workloads:
 * 1. Hierarchical async thread fan-out + intra-thread handoffs
 * 2. 3-scope versioned blackboard (decision_ledger / module_contract / thread_local)
 *    with optimistic concurrency (expectedVersion) and disjoint fileScope leases
 * 3. Durable SQLite awaiting_human pause/resume across restarts
 * 4. Deterministic handoff gates & anti-self-review enforcement
 */

export type TaskPhaseId =
  'intake' | 'architecture' | 'implementation' | 'review';

export type MorandiTint = 'sage' | 'mist' | 'sand' | 'lavender';

export type BlackboardScope =
  'decision_ledger' | 'module_contract' | 'thread_local';

export type SwarmThreadStatus =
  'queued' | 'running' | 'awaiting_human' | 'done' | 'failed';

export interface BlackboardEntry {
  readonly id: string;
  readonly sessionId: string;
  readonly scope: BlackboardScope;
  readonly threadId: string | null;
  readonly key: string;
  readonly value: string;
  readonly version: number;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

export interface FileScopeLease {
  readonly leaseId: string;
  readonly sessionId: string;
  readonly threadId: string;
  readonly ownerAgentId: string;
  readonly patterns: readonly string[];
  readonly status: 'active' | 'released';
  readonly acquiredAt: string;
  readonly releasedAt: string | null;
}

export type ThreadPullRequestState =
  'open' | 'draft' | 'queued' | 'merged' | 'closed';

export interface ThreadPullRequestMeta {
  readonly number: number;
  readonly state: ThreadPullRequestState;
  readonly url: string;
  readonly title?: string;
  readonly branch?: string;
}

export interface SwarmThreadRecord {
  readonly threadId: string;
  readonly sessionId: string;
  readonly rootPostId: string;
  readonly sourcePostId: string | null;
  readonly title: string;
  readonly phaseId: TaskPhaseId;
  readonly colorToken: MorandiTint;
  readonly status: SwarmThreadStatus;
  readonly activeAgentId: string;
  readonly modelLabel?: string;
  readonly pullRequest?: ThreadPullRequestMeta | null;
  readonly subagents: readonly string[];
  readonly fileScope: readonly string[];
  readonly resumePaths?: readonly string[];
  readonly scopedCandidateAvailable?: boolean;
  readonly blackboardRev: number;
  readonly pendingApprovalId: string | null;
  readonly humanGatePrompt: string | null;
  readonly summary: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BotCandidateReviewPage {
  readonly threadId: string;
  readonly sourcePostId: string;
  readonly commitSha: string;
  readonly parentSha: string;
  readonly branch: string;
  readonly verificationCommand: string;
  readonly verificationCurrent: boolean;
  readonly worktreeState: 'at_base' | 'contains_candidate' | 'different_head';
  readonly changedFiles: readonly string[];
  readonly file: string;
  readonly offset: number;
  readonly nextOffset: number | null;
  readonly totalLength: number;
  readonly patch: string;
}

export interface SwarmHandoffRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly threadId: string;
  readonly fromAgentId: string;
  readonly toAgentId: string;
  readonly reason: string;
  readonly gateStatus: 'passed' | 'blocked' | 'skipped';
  readonly gateDetail: string;
  readonly blackboardRev: number;
  readonly createdAt: string;
}

export interface TaskMilestoneItem {
  readonly phaseId: TaskPhaseId;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly status: 'done' | 'active' | 'pending';
  readonly threadCount: number;
  readonly awaitingCount: number;
}

export interface SwarmSnapshot {
  readonly sessionId: string;
  readonly activePhase: TaskPhaseId;
  readonly milestones: readonly TaskMilestoneItem[];
  readonly threads: readonly SwarmThreadRecord[];
  readonly blackboard: readonly BlackboardEntry[];
  readonly leases: readonly FileScopeLease[];
  readonly handoffs: readonly SwarmHandoffRecord[];
}

export interface DispatchSwarmThreadInput {
  readonly title: string;
  readonly goal: string;
  readonly phaseId?: TaskPhaseId;
  readonly fileScope?: readonly string[];
  readonly colorToken?: MorandiTint;
  readonly requiresHumanGate?: boolean;
  readonly humanGatePrompt?: string;
  readonly subagents?: readonly string[];
}
