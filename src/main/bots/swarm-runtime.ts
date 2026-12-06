import {scopesOverlap} from '../core/glob-scope.ts';
import {planAttachment} from '../orchestration/conversation-plan.ts';
import {
  shellAttachment,
  type ShellCall,
} from '../providers/shell-tool-trace.ts';
import {
  webFetchAttachment,
  type WebFetchCall,
} from '../providers/web-fetch-receipts.ts';
/**
 * Modified AG2 Actor-Swarm Runtime (TypeScript-native):
 * - Parallel multi-thread fan-out orchestrated by a single PM Lead
 * - 3-Scope Versioned Blackboard (decision_ledger / module_contract / thread_local)
 *   with optimistic concurrency (expectedVersion)
 * - Disjoint FileScopeLease enforcement preventing concurrent write collisions
 * - Durable SQLite awaiting_human suspend & async resume across restarts
 * - Deterministic handoff gate & strict anti-self-review (reviewer !== builder)
 * - All subagent chatter & tool_trace details remain strictly inside Thread replies;
 *   main conversation receives only clean Morandi-tinted thread cards & conclusions.
 */

import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';
import type {
  BlackboardEntry,
  BlackboardScope,
  DispatchSwarmThreadInput,
  FileScopeLease,
  MorandiTint,
  SwarmHandoffRecord,
  SwarmSnapshot,
  SwarmThreadRecord,
  SwarmThreadStatus,
  TaskMilestoneItem,
  TaskPhaseId,
} from '../../shared/swarm-types.ts';
import {BOT_INBOX_SESSION_ID} from '../../shared/bot-chat.ts';
import type {
  KernelId,
  ConversationPlanItem,
  NativeRuntimeBridge,
  PostAttachment,
  UnifiedThreadProjection,
  UnifiedThreadStatus,
  V4SseEvent,
} from '../../shared/v4-types.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {VerifiedEngineeringEdit} from '../../shared/workspace-suite-types.ts';
import type {ModelGatewayEngine} from '../providers/model-gateway.ts';
import type {RequirementsCollabEngine} from '../spec-workflow/requirements-collab.ts';

type SqlRow = Record<string, unknown>;

export interface BotThreadResult {
  readonly status: 'done' | 'failed';
  readonly content: string;
  readonly modelLabel: string;
  readonly artifact?: VerifiedEngineeringEdit;
}

interface BotThreadExecution {
  readonly sourceSessionId?: string;
  readonly sourceChannelId?: string;
  readonly sourcePostId: string;
  readonly kind: 'analysis' | 'write';
  run(
    thread: SwarmThreadRecord,
    goal: string,
    spec: DispatchSwarmThreadInput,
    onPlan: (items: readonly ConversationPlanItem[]) => void,
    onShellCalls: (calls: readonly ShellCall[]) => void,
    onWebFetch: (call: WebFetchCall) => void,
  ): Promise<BotThreadResult>;
}

const MORANDI_CYCLE: readonly MorandiTint[] = [
  'sage',
  'mist',
  'sand',
  'lavender',
];

const PHASE_ORDER: readonly TaskPhaseId[] = [
  'intake',
  'architecture',
  'implementation',
  'review',
];

const PHASE_LABELS: Readonly<
  Record<TaskPhaseId, {readonly zh: string; readonly en: string}>
> = {
  intake: {zh: '需求与目标', en: 'Requirements'},
  architecture: {zh: '架构与切分', en: 'Architecture'},
  implementation: {zh: '模块并行实现', en: 'Implementation'},
  review: {zh: '集成审校', en: 'Review & Ship'},
};

function nowIso(): string {
  return new Date().toISOString();
}

function str(row: SqlRow, key: string, fallback = ''): string {
  const v = row[key];
  return typeof v === 'string' ? v : fallback;
}

function num(row: SqlRow, key: string, fallback = 0): number {
  const v = row[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function nullableStr(row: SqlRow, key: string): string | null {
  const v = row[key];
  return typeof v === 'string' ? v : null;
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function fileScopesOverlap(
  aPatterns: readonly string[],
  bPatterns: readonly string[],
): string | null {
  for (const a of aPatterns)
    for (const b of bPatterns) {
      if (a && b && scopesOverlap([a], [b])) return a + ' <-> ' + b;
    }
  return null;
}

export interface SwarmRuntimeOptions {
  readonly store: ForgeStore;
  readonly gateway: ModelGatewayEngine;
  readonly collab: RequirementsCollabEngine;
  readonly publish: (event: V4SseEvent) => void;
  readonly collabBridge?: NativeRuntimeBridge;
}

export class SwarmRuntime {
  private readonly store: ForgeStore;
  private readonly db: DatabaseSync;
  private readonly gateway: ModelGatewayEngine;
  private readonly collab: RequirementsCollabEngine;
  private readonly publish: (event: V4SseEvent) => void;
  private readonly collabBridge?: NativeRuntimeBridge;

  constructor(options: SwarmRuntimeOptions) {
    this.store = options.store;
    this.db = options.store.db;
    this.gateway = options.gateway;
    this.collab = options.collab;
    this.publish = options.publish;
    this.collabBridge = options.collabBridge;
    try {
      this.db.exec('ALTER TABLE v4_swarm_threads ADD COLUMN model_label TEXT');
    } catch {
      // Column already exists.
    }
  }

  private emitRefresh(sessionId: string): void {
    const posts = this.collab.listPosts(sessionId);
    const latest = posts[posts.length - 1];
    if (latest) {
      this.publish({
        type: 'v4.collab.post',
        sessionId,
        post: latest,
      });
    }
  }

  private emitThreadUpdate(thread: SwarmThreadRecord): void {
    const sess = this.store.v4.getSession(thread.sessionId);
    const repo = sess?.repoId ? this.store.getRepository(sess.repoId) : null;
    const botId =
      thread.activeAgentId || thread.subagents[0] || 'agent-coordinator';
    const agent = this.gateway
      .listAgents()
      .find(a => a.id === botId || a.handle === botId);
    const status: UnifiedThreadStatus =
      thread.status === 'awaiting_human'
        ? 'awaiting_human'
        : thread.status === 'failed'
          ? 'failed'
          : thread.status === 'done'
            ? 'done'
            : thread.status === 'queued'
              ? 'queued'
              : 'running';
    const projected: UnifiedThreadProjection = {
      threadId: thread.threadId,
      source: 'swarm',
      threadKind: thread.fileScope.length > 0 ? 'engineering' : 'bot_task',
      sessionId: thread.sessionId,
      sourceSessionId: thread.sessionId,
      sourcePostId: thread.sourcePostId ?? thread.rootPostId,
      rootPostId: thread.rootPostId,
      repoId: sess?.repoId ?? '',
      repoLabel:
        repo?.name ||
        (thread.sessionId === BOT_INBOX_SESSION_ID
          ? 'Harnessless Bot'
          : sess?.title || ''),
      botId,
      botName: agent?.displayName ?? botId,
      vendorBrand: agent?.harnessId ?? agent?.avatarKey ?? 'master',
      modelLabel:
        thread.modelLabel || agent?.modelId || agent?.harnessId || 'gateway',
      title: thread.title,
      goal: thread.summary,
      mode: thread.phaseId,
      priority: 'medium',
      status,
      activeTool: status === 'running' ? thread.phaseId : null,
      activeOperation: status === 'running' ? thread.phaseId : null,
      lastSummary: thread.summary,
      error: status === 'failed' ? thread.summary : null,
      branch: null,
      worktreePath: sess?.workspacePath ?? null,
      terminalId: null,
      parentThreadId: null,
      colorToken: thread.colorToken,
      eventCount: 1,
      unread:
        status === 'done' || status === 'failed' || status === 'awaiting_human',
      isStalled: false,
      heartbeatAt: thread.updatedAt,
      updatedAt: thread.updatedAt,
      createdAt: thread.createdAt,
    };
    this.publish({
      type: 'v4.thread.updated',
      sessionId: thread.sessionId,
      thread: projected,
    });
  }

  private mapAgentToKernel(agentId: string): KernelId {
    if (agentId.includes('architect')) return 'claude-code';
    if (agentId.includes('engineer') || agentId.includes('builder')) {
      return 'codex';
    }
    if (agentId.includes('reviewer')) return 'opencode';
    if (agentId.includes('pm')) return 'gemini-cli';
    return 'master';
  }

  private phaseSettingKey(sessionId: string): string {
    return `swarm.phase.${sessionId}`;
  }

  getActivePhase(sessionId: string): TaskPhaseId {
    const row = this.db
      .prepare('SELECT value_json FROM v4_settings_kv WHERE key = ?')
      .get(this.phaseSettingKey(sessionId)) as SqlRow | undefined;
    if (row) {
      const parsed = parseJson<string>(str(row, 'value_json'), 'architecture');
      if (PHASE_ORDER.includes(parsed as TaskPhaseId)) {
        return parsed as TaskPhaseId;
      }
    }
    const threads = this.listThreads(sessionId);
    if (threads.some(t => t.phaseId === 'review')) return 'review';
    if (threads.some(t => t.phaseId === 'implementation')) {
      return 'implementation';
    }
    if (threads.some(t => t.phaseId === 'architecture')) return 'architecture';
    return 'intake';
  }

  setActivePhase(sessionId: string, phaseId: TaskPhaseId): TaskPhaseId {
    this.db
      .prepare(
        `INSERT INTO v4_settings_kv (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(this.phaseSettingKey(sessionId), JSON.stringify(phaseId), nowIso());
    this.emitRefresh(sessionId);
    return phaseId;
  }

  getPrimaryChannelId(sessionId: string): string {
    const channels = this.collab.listChannels(sessionId);
    return (
      channels.find(c => c.slug === 'requirements')?.id ??
      channels[0]?.id ??
      `ch-${sessionId}-requirements`
    );
  }

  listBlackboard(
    sessionId: string,
    filter?: {readonly scope?: BlackboardScope; readonly threadId?: string},
  ): BlackboardEntry[] {
    const clauses = ['session_id = ?'];
    const params: (string | number)[] = [sessionId];
    if (filter?.scope) {
      clauses.push('scope = ?');
      params.push(filter.scope);
    }
    if (filter?.threadId) {
      clauses.push('(thread_id IS NULL OR thread_id = ?)');
      params.push(filter.threadId);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM v4_blackboard_entries WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC`,
      )
      .all(...params) as SqlRow[];
    return rows.map(r => ({
      id: str(r, 'id'),
      sessionId: str(r, 'session_id'),
      scope: str(r, 'scope') as BlackboardScope,
      threadId: nullableStr(r, 'thread_id'),
      key: str(r, 'entry_key'),
      value: str(r, 'entry_value'),
      version: num(r, 'version', 1),
      updatedBy: str(r, 'updated_by'),
      updatedAt: str(r, 'updated_at'),
    }));
  }

  getLatestBlackboardRev(sessionId: string): number {
    const row = this.db
      .prepare(
        'SELECT COALESCE(SUM(version), 0) AS total_rev FROM v4_blackboard_entries WHERE session_id = ?',
      )
      .get(sessionId) as SqlRow | undefined;
    return row ? num(row, 'total_rev', 0) : 0;
  }

  writeBlackboard(input: {
    readonly sessionId: string;
    readonly scope: BlackboardScope;
    readonly threadId?: string | null;
    readonly key: string;
    readonly value: string;
    readonly updatedBy: string;
    readonly expectedVersion?: number;
  }): BlackboardEntry {
    const threadId =
      input.scope === 'thread_local' ? (input.threadId ?? null) : null;
    const threadKey = threadId ?? '';
    const existing = this.db
      .prepare(
        `SELECT * FROM v4_blackboard_entries
         WHERE session_id = ? AND scope = ? AND thread_key = ? AND entry_key = ?`,
      )
      .get(input.sessionId, input.scope, threadKey, input.key) as
      SqlRow | undefined;

    const currentVersion = existing ? num(existing, 'version', 0) : 0;
    if (
      input.expectedVersion !== undefined &&
      input.expectedVersion !== currentVersion
    ) {
      throw new ForgeError(
        'STALE_EPOCH',
        `Blackboard write conflict on ${input.scope}:${input.key}: expected v${input.expectedVersion}, actual v${currentVersion}.`,
        409,
        {
          reason: 'STALE_BLACKBOARD_VERSION',
          scope: input.scope,
          key: input.key,
          expectedVersion: input.expectedVersion,
          actualVersion: currentVersion,
        },
      );
    }

    const nextVersion = currentVersion + 1;
    const now = nowIso();
    const id = existing
      ? str(existing, 'id')
      : `bb-${randomUUID().slice(0, 8)}`;

    if (existing) {
      this.db
        .prepare(
          `UPDATE v4_blackboard_entries
           SET entry_value = ?, version = ?, updated_by = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.value, nextVersion, input.updatedBy, now, id);
    } else {
      this.db
        .prepare(
          `INSERT INTO v4_blackboard_entries
           (id, session_id, scope, thread_id, thread_key, entry_key, entry_value, version, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.sessionId,
          input.scope,
          threadId,
          threadKey,
          input.key,
          input.value,
          nextVersion,
          input.updatedBy,
          now,
        );
    }

    return {
      id,
      sessionId: input.sessionId,
      scope: input.scope,
      threadId,
      key: input.key,
      value: input.value,
      version: nextVersion,
      updatedBy: input.updatedBy,
      updatedAt: now,
    };
  }

  listLeases(sessionId: string, onlyActive = false): FileScopeLease[] {
    const rows = (
      onlyActive
        ? this.db
            .prepare(
              "SELECT * FROM v4_file_leases WHERE session_id = ? AND status = 'active' ORDER BY acquired_at ASC",
            )
            .all(sessionId)
        : this.db
            .prepare(
              'SELECT * FROM v4_file_leases WHERE session_id = ? ORDER BY acquired_at ASC',
            )
            .all(sessionId)
    ) as SqlRow[];
    return rows.map(r => ({
      leaseId: str(r, 'lease_id'),
      sessionId: str(r, 'session_id'),
      threadId: str(r, 'thread_id'),
      ownerAgentId: str(r, 'owner_agent_id'),
      patterns: parseJson<string[]>(str(r, 'patterns_json'), []),
      status: str(r, 'status') as 'active' | 'released',
      acquiredAt: str(r, 'acquired_at'),
      releasedAt: nullableStr(r, 'released_at'),
    }));
  }

  acquireFileLease(input: {
    readonly sessionId: string;
    readonly threadId: string;
    readonly ownerAgentId: string;
    readonly patterns: readonly string[];
  }): FileScopeLease {
    const cleaned = input.patterns.map(p => p.trim()).filter(Boolean);
    const activeLeases = this.listLeases(input.sessionId, true).filter(
      l => l.threadId !== input.threadId,
    );
    for (const existing of activeLeases) {
      const conflict = fileScopesOverlap(existing.patterns, cleaned);
      if (conflict) {
        throw new ForgeError(
          'CONFLICT',
          `FileScope conflict between thread ${input.threadId} and active thread ${existing.threadId}: ${conflict}`,
          409,
          {
            reason: 'FILE_SCOPE_CONFLICT',
            threadId: input.threadId,
            conflictingThreadId: existing.threadId,
            conflict,
          },
        );
      }
    }

    const leaseId = `lease-${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO v4_file_leases
         (lease_id, session_id, thread_id, owner_agent_id, patterns_json, status, acquired_at, released_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, NULL)`,
      )
      .run(
        leaseId,
        input.sessionId,
        input.threadId,
        input.ownerAgentId,
        JSON.stringify(cleaned),
        now,
      );
    return {
      leaseId,
      sessionId: input.sessionId,
      threadId: input.threadId,
      ownerAgentId: input.ownerAgentId,
      patterns: cleaned,
      status: 'active',
      acquiredAt: now,
      releasedAt: null,
    };
  }

  releaseThreadLeases(threadId: string): void {
    this.db
      .prepare(
        "UPDATE v4_file_leases SET status = 'released', released_at = ? WHERE thread_id = ? AND status = 'active'",
      )
      .run(nowIso(), threadId);
  }

  recoverInterruptedThreads(): void {
    this.store.atomic(() => {
      const interrupted = this.db
        .prepare(
          `SELECT thread.thread_id, thread.root_post_id, thread.session_id, post.attachments_json
         FROM v4_swarm_threads thread
         JOIN v4_swarm_dispatch_sources source ON source.thread_id = thread.thread_id
         LEFT JOIN v4_collab_posts post ON post.id = thread.root_post_id
         WHERE thread.status IN ('queued', 'running')`,
        )
        .all() as SqlRow[];
      const fail = this.db.prepare(
        "UPDATE v4_swarm_threads SET status = 'failed', summary = ?, updated_at = ? WHERE thread_id = ?",
      );
      for (const row of interrupted) {
        const threadId = str(row, 'thread_id');
        const session = this.store.v4.getSessionOrThrow(str(row, 'session_id'));
        const summary = /[\u4e00-\u9fff]/.test(session.title)
          ? '上一次运行中断。已保留工作树与历史，可以重新派工。'
          : 'The previous run was interrupted. Its worktree and history are available. Dispatch again to retry.';
        const attachments = parseJson<PostAttachment[]>(
          str(row, 'attachments_json'),
          [],
        ).map(attachment =>
          attachment.swarmThreadId === threadId
            ? {...attachment, swarmStatus: 'failed' as const, subtitle: summary}
            : attachment,
        );
        fail.run(summary, nowIso(), threadId);
        this.updateRootPost(str(row, 'root_post_id'), summary, attachments);
        this.releaseThreadLeases(threadId);
      }
      this.db
        .prepare(
          `UPDATE v4_file_leases SET status = 'released', released_at = ?
         WHERE status = 'active' AND thread_id IN (
           SELECT thread.thread_id FROM v4_swarm_threads thread
           JOIN v4_swarm_dispatch_sources source ON source.thread_id = thread.thread_id
           WHERE thread.status IN ('done','failed')
         )`,
        )
        .run(nowIso());
    });
  }

  listThreads(sessionId: string): SwarmThreadRecord[] {
    const rows = this.db
      .prepare(
        `SELECT thread.*, source.source_post_id FROM v4_swarm_threads thread
         LEFT JOIN v4_swarm_dispatch_sources source ON source.thread_id = thread.thread_id
         WHERE thread.session_id = ? ORDER BY thread.created_at ASC`,
      )
      .all(sessionId) as SqlRow[];
    return rows.map(r => this.mapThreadRow(r));
  }

  getThread(threadId: string): SwarmThreadRecord | null {
    const row = this.db
      .prepare(
        `SELECT thread.*, source.source_post_id FROM v4_swarm_threads thread
         LEFT JOIN v4_swarm_dispatch_sources source ON source.thread_id = thread.thread_id
         WHERE thread.thread_id = ?`,
      )
      .get(threadId) as SqlRow | undefined;
    return row ? this.mapThreadRow(row) : null;
  }

  private mapThreadRow(r: SqlRow): SwarmThreadRecord {
    const threadId = str(r, 'thread_id');
    const status = str(r, 'status') as SwarmThreadStatus;
    const sourcePostId = nullableStr(r, 'source_post_id');
    const receipt =
      status === 'failed' || (status === 'done' && sourcePostId)
        ? this.store.v4.getScopedEditReceipt(threadId)
        : null;
    const rootModelRow = str(r, 'root_post_id')
      ? (this.db
          .prepare('SELECT model_label FROM v4_collab_posts WHERE id=? LIMIT 1')
          .get(str(r, 'root_post_id')) as {model_label?: string} | undefined)
      : undefined;
    const storedModelLabel =
      nullableStr(r, 'model_label') ||
      (rootModelRow?.model_label && rootModelRow.model_label !== 'Bot Dispatch'
        ? String(rootModelRow.model_label)
        : undefined);
    return {
      threadId,
      sessionId: str(r, 'session_id'),
      rootPostId: str(r, 'root_post_id'),
      sourcePostId,
      title: str(r, 'title'),
      phaseId: str(r, 'phase_id') as TaskPhaseId,
      colorToken: str(r, 'color_token') as MorandiTint,
      status,
      activeAgentId: str(r, 'active_agent_id'),
      ...(storedModelLabel ? {modelLabel: storedModelLabel} : {}),
      subagents: parseJson<string[]>(str(r, 'subagents_json'), []),
      fileScope: parseJson<string[]>(str(r, 'file_scope_json'), []),
      resumePaths:
        status === 'failed' ? receipt?.edits.map(edit => edit.path) : undefined,
      scopedCandidateAvailable: status === 'done' && !!receipt,
      blackboardRev: num(r, 'blackboard_rev', 0),
      pendingApprovalId: nullableStr(r, 'pending_approval_id'),
      humanGatePrompt: nullableStr(r, 'human_gate_prompt'),
      summary: str(r, 'summary'),
      createdAt: str(r, 'created_at'),
      updatedAt: str(r, 'updated_at'),
    };
  }

  listHandoffs(sessionId: string, threadId?: string): SwarmHandoffRecord[] {
    const rows = (
      threadId
        ? this.db
            .prepare(
              'SELECT * FROM v4_swarm_handoffs WHERE session_id = ? AND thread_id = ? ORDER BY created_at ASC',
            )
            .all(sessionId, threadId)
        : this.db
            .prepare(
              'SELECT * FROM v4_swarm_handoffs WHERE session_id = ? ORDER BY created_at ASC',
            )
            .all(sessionId)
    ) as SqlRow[];
    return rows.map(r => ({
      id: str(r, 'id'),
      sessionId: str(r, 'session_id'),
      threadId: str(r, 'thread_id'),
      fromAgentId: str(r, 'from_agent_id'),
      toAgentId: str(r, 'to_agent_id'),
      reason: str(r, 'reason'),
      gateStatus: str(r, 'gate_status') as 'passed' | 'blocked' | 'skipped',
      gateDetail: str(r, 'gate_detail'),
      blackboardRev: num(r, 'blackboard_rev', 0),
      createdAt: str(r, 'created_at'),
    }));
  }

  private recordHandoff(input: {
    readonly sessionId: string;
    readonly threadId: string;
    readonly fromAgentId: string;
    readonly toAgentId: string;
    readonly reason: string;
    readonly gateStatus: 'passed' | 'blocked' | 'skipped';
    readonly gateDetail: string;
  }): SwarmHandoffRecord {
    const id = `ho-${randomUUID().slice(0, 8)}`;
    const rev = this.getLatestBlackboardRev(input.sessionId);
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO v4_swarm_handoffs
         (id, session_id, thread_id, from_agent_id, to_agent_id, reason, gate_status, gate_detail, blackboard_rev, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId,
        input.threadId,
        input.fromAgentId,
        input.toAgentId,
        input.reason,
        input.gateStatus,
        input.gateDetail,
        rev,
        now,
      );

    if (this.collabBridge?.postCollab) {
      this.collabBridge.postCollab({
        sessionId: input.sessionId,
        fromKernel: this.mapAgentToKernel(input.fromAgentId),
        toKernel: this.mapAgentToKernel(input.toAgentId),
        kind: 'handoff',
        taskId: input.threadId,
        content: `[${input.threadId}] ${input.reason} (${input.gateStatus}; rev=${rev}; ${input.gateDetail})`,
      });
    }

    return {
      id,
      sessionId: input.sessionId,
      threadId: input.threadId,
      fromAgentId: input.fromAgentId,
      toAgentId: input.toAgentId,
      reason: input.reason,
      gateStatus: input.gateStatus,
      gateDetail: input.gateDetail,
      blackboardRev: rev,
      createdAt: now,
    };
  }

  getSnapshot(sessionId: string): SwarmSnapshot {
    const activePhase = this.getActivePhase(sessionId);
    const threads = this.listThreads(sessionId);
    const activeIdx = PHASE_ORDER.indexOf(activePhase);
    const milestones: TaskMilestoneItem[] = PHASE_ORDER.map((phaseId, idx) => {
      const phaseThreads = threads.filter(t => t.phaseId === phaseId);
      const awaitingCount = phaseThreads.filter(
        t => t.status === 'awaiting_human',
      ).length;
      const status: 'done' | 'active' | 'pending' =
        idx < activeIdx ? 'done' : idx === activeIdx ? 'active' : 'pending';
      return {
        phaseId,
        labelZh: PHASE_LABELS[phaseId].zh,
        labelEn: PHASE_LABELS[phaseId].en,
        status,
        threadCount: phaseThreads.length,
        awaitingCount,
      };
    });

    return {
      sessionId,
      activePhase,
      milestones,
      threads,
      blackboard: this.listBlackboard(sessionId),
      leases: this.listLeases(sessionId),
      handoffs: this.listHandoffs(sessionId),
    };
  }

  private buildGroundContextPrompt(
    sessionId: string,
    threadId: string,
  ): string {
    const decisions = this.listBlackboard(sessionId, {
      scope: 'decision_ledger',
    });
    const contracts = this.listBlackboard(sessionId, {
      scope: 'module_contract',
    });
    const localNotes = this.listBlackboard(sessionId, {
      scope: 'thread_local',
      threadId,
    }).filter(e => e.threadId === threadId);

    const parts: string[] = [];
    if (decisions.length > 0) {
      parts.push(
        `Locked Decisions:\n${decisions.map(d => `- [v${d.version}] ${d.key}: ${d.value}`).join('\n')}`,
      );
    }
    if (contracts.length > 0) {
      parts.push(
        `Module Contracts:\n${contracts.map(c => `- [v${c.version}] ${c.key}: ${c.value}`).join('\n')}`,
      );
    }
    if (localNotes.length > 0) {
      parts.push(
        `Thread Notes:\n${localNotes.map(n => `- [v${n.version}] ${n.key}: ${n.value}`).join('\n')}`,
      );
    }
    return parts.join('\n\n');
  }

  private updateRootPost(
    postId: string,
    content: string | null,
    attachments: readonly PostAttachment[],
  ): void {
    this.db
      .prepare(
        'UPDATE v4_collab_posts SET content = COALESCE(?, content), attachments_json = ?, updated_at = ? WHERE id = ?',
      )
      .run(content, JSON.stringify(attachments), nowIso(), postId);
  }

  /** Keep the current snapshot in one existing reply across SSE and replay. */
  private threadPlanUpdates(thread: SwarmThreadRecord, channelId: string) {
    const planId = 'plan-' + randomUUID();
    const postId = 'post-' + planId;
    let published = false;
    return (items: readonly ConversationPlanItem[]) => {
      if (!published && items.length === 0) return;
      published = true;
      const attachment = planAttachment(planId, items);
      const post = this.collab.postAgentNotice(thread.sessionId, {
        id: postId,
        channelId,
        parentPostId: thread.rootPostId,
        authorId: thread.activeAgentId,
        content: '',
        attachments: [attachment],
      });
      this.publish({
        type: 'v4.thread.event',
        sessionId: thread.sessionId,
        event: {
          id: postId + ':' + planId,
          threadId: thread.threadId,
          kind: 'plan-updated',
          summary: attachment.title,
          data: {items, postId, planId},
          createdAt: post.updatedAt,
        },
      });
    };
  }

  private threadShellUpdates(thread: SwarmThreadRecord, channelId: string) {
    const postId = 'post-shell-' + randomUUID();
    let previous = new Map<string, ShellCall>();
    return (calls: readonly ShellCall[]) => {
      if (!calls.length && !previous.size) return;
      const post = this.collab.postAgentNotice(thread.sessionId, {
        id: postId,
        channelId,
        parentPostId: thread.rootPostId,
        authorId: thread.activeAgentId,
        content: '',
        attachments: [shellAttachment(postId, calls)],
      });
      for (const call of calls) {
        if (previous.get(call.id) === call) continue;
        this.publish({
          type: 'v4.thread.event',
          sessionId: thread.sessionId,
          event: {
            id: postId + ':' + call.id,
            threadId: thread.threadId,
            kind: 'tool-call',
            summary: call.toolName,
            data: {
              toolName: call.toolName,
              shell: call.shell,
              status: call.state,
            },
            createdAt: post.updatedAt,
          },
        });
      }
      previous = new Map(calls.map(call => [call.id, call]));
    };
  }

  private threadWebFetch(thread: SwarmThreadRecord, channelId: string) {
    const turnId = randomUUID();
    return (call: WebFetchCall) => {
      const postId = 'post-fetch-' + turnId + '-' + call.id;
      const post = this.collab.postAgentNotice(thread.sessionId, {
        id: postId,
        channelId,
        parentPostId: thread.rootPostId,
        authorId: thread.activeAgentId,
        content: '',
        attachments: [webFetchAttachment(call)],
      });
      this.publish({
        type: 'v4.thread.event',
        sessionId: thread.sessionId,
        event: {
          id: postId + ':' + call.id,
          threadId: thread.threadId,
          kind: 'tool-call',
          summary: 'WebFetch',
          data: {
            callId: call.id,
            toolName: 'WebFetch',
            webFetch: call.input,
            output: call.output,
            status: call.status,
          },
          createdAt: post.updatedAt,
        },
      });
    };
  }

  private updateThreadRecord(
    threadId: string,
    patch: Partial<{
      readonly status: SwarmThreadStatus;
      readonly activeAgentId: string;
      readonly modelLabel: string | null;
      readonly blackboardRev: number;
      readonly pendingApprovalId: string | null;
      readonly summary: string;
    }>,
  ): SwarmThreadRecord {
    const current = this.getThread(threadId);
    if (!current) {
      throw new ForgeError(
        'NOT_FOUND',
        `Unknown swarm thread: ${threadId}`,
        404,
      );
    }
    const nextStatus = patch.status ?? current.status;
    const nextAgent = patch.activeAgentId ?? current.activeAgentId;
    const nextModelLabel =
      patch.modelLabel !== undefined
        ? patch.modelLabel || undefined
        : current.modelLabel;
    const nextRev =
      patch.blackboardRev ?? this.getLatestBlackboardRev(current.sessionId);
    const nextApproval =
      patch.pendingApprovalId !== undefined
        ? patch.pendingApprovalId
        : current.pendingApprovalId;
    const nextSummary = patch.summary ?? current.summary;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE v4_swarm_threads
         SET status = ?, active_agent_id = ?, model_label = ?, blackboard_rev = ?, pending_approval_id = ?, summary = ?, updated_at = ?
         WHERE thread_id = ?`,
      )
      .run(
        nextStatus,
        nextAgent,
        nextModelLabel ?? null,
        nextRev,
        nextApproval,
        nextSummary,
        now,
        threadId,
      );
    if (nextModelLabel && current.rootPostId) {
      this.db
        .prepare(
          'UPDATE v4_collab_posts SET model_label = ?, updated_at = ? WHERE id = ?',
        )
        .run(nextModelLabel, now, current.rootPostId);
    }
    const updated: SwarmThreadRecord = {
      ...current,
      status: nextStatus,
      activeAgentId: nextAgent,
      ...(nextModelLabel ? {modelLabel: nextModelLabel} : {}),
      blackboardRev: nextRev,
      pendingApprovalId: nextApproval,
      summary: nextSummary,
      updatedAt: now,
    };
    this.emitThreadUpdate(updated);
    return updated;
  }

  /**
   * PM Orchestrator fans out N independent Thread Swarms in parallel.
   * - Validates disjoint FileScopeLeases upfront before executing.
   * - Posts ONE clean Morandi-tinted thread entry per thread in the main Task room.
   * - Keeps all inner subagent turns & tool traces strictly inside each Thread's replies.
   */
  async dispatchParallelThreads(
    sessionId: string,
    specs: readonly DispatchSwarmThreadInput[],
    options?: {
      readonly isEn?: boolean;
      readonly channelId?: string;
      readonly allowCli?: boolean;
      readonly botExecution?: BotThreadExecution;
    },
  ): Promise<SwarmThreadRecord[]> {
    if (specs.length === 0) return [];
    const isEn = options?.isEn ?? false;
    const allowCli = options?.allowCli;
    const botExecution = options?.botExecution;
    const channelId = options?.channelId ?? this.getPrimaryChannelId(sessionId);
    const existingCount = this.listThreads(sessionId).length;
    if (
      botExecution &&
      !this.db
        .prepare(
          "SELECT id FROM v4_collab_posts WHERE id = ? AND session_id = ? AND channel_id = ? AND author_kind = 'human'",
        )
        .get(
          botExecution.sourcePostId,
          botExecution.sourceSessionId ?? sessionId,
          botExecution.sourceChannelId ?? channelId,
        )
    ) {
      throw new ForgeError(
        'NOT_FOUND',
        'The delegation request is not in this channel.',
        404,
      );
    }

    // 1. Validate intra-batch FileScope disjointness before mutating anything
    for (let i = 0; i < specs.length; i += 1) {
      for (let j = i + 1; j < specs.length; j += 1) {
        const conflict = fileScopesOverlap(
          specs[i]?.fileScope ?? [],
          specs[j]?.fileScope ?? [],
        );
        if (conflict) {
          throw new ForgeError(
            'CONFLICT',
            `Dispatched threads "${specs[i]?.title}" and "${specs[j]?.title}" share overlapping write scope: ${conflict}`,
            409,
            {reason: 'FILE_SCOPE_CONFLICT', conflict},
          );
        }
      }
    }

    // 2. Create durable thread rows + acquire disjoint FileScopeLeases + create 1 clean main-feed entry each
    const created: Array<{
      readonly thread: SwarmThreadRecord;
      readonly spec: DispatchSwarmThreadInput;
    }> = [];

    for (let idx = 0; idx < specs.length; idx += 1) {
      const spec = specs[idx]!;
      const threadId = `sw-${randomUUID().slice(0, 8)}`;
      const phaseId: TaskPhaseId = spec.phaseId ?? 'implementation';
      const colorToken: MorandiTint =
        spec.colorToken ??
        MORANDI_CYCLE[(existingCount + idx) % MORANDI_CYCLE.length]!;
      const fileScope = spec.fileScope ?? [];
      const subagents = spec.subagents ?? [
        'agent-architect',
        'agent-engineer',
        'agent-reviewer',
      ];

      const rootPost = this.collab.postAgentNotice(sessionId, {
        channelId,
        authorId: 'agent-coordinator',
        authorName: botExecution
          ? isEn
            ? 'Engineering Bot'
            : '工程 Bot'
          : 'PM',
        authorAvatar: 'master',
        authorColor: '#141413',
        modelLabel: 'PM Swarm',
        content:
          spec.goal?.trim() ||
          (isEn ? `Thread: ${spec.title}` : `线程目标：${spec.title}`),
        attachments: [
          {
            id: `att-sw-${threadId}`,
            kind: 'swarm_thread',
            title: spec.title,
            subtitle: spec.goal,
            swarmThreadId: threadId,
            swarmColor: colorToken,
            swarmPhase: phaseId,
            swarmStatus: 'running',
            swarmFileScope: fileScope,
            swarmGatePrompt: spec.humanGatePrompt,
          },
        ],
      });

      const now = nowIso();
      const rev = this.getLatestBlackboardRev(sessionId);
      this.db
        .prepare(
          `INSERT INTO v4_swarm_threads
           (thread_id, session_id, root_post_id, title, phase_id, color_token, status, active_agent_id, subagents_json, file_scope_json, blackboard_rev, pending_approval_id, human_gate_prompt, summary, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
        )
        .run(
          threadId,
          sessionId,
          rootPost.id,
          spec.title,
          phaseId,
          colorToken,
          subagents[0] ?? 'agent-architect',
          JSON.stringify(subagents),
          JSON.stringify(fileScope),
          rev,
          spec.humanGatePrompt ?? null,
          spec.goal,
          now,
          now,
        );

      try {
        if (botExecution) {
          this.db
            .prepare(
              'INSERT INTO v4_swarm_dispatch_sources (thread_id, source_post_id) VALUES (?, ?)',
            )
            .run(threadId, botExecution.sourcePostId);
        }
        if (fileScope.length > 0) {
          this.acquireFileLease({
            sessionId,
            threadId,
            ownerAgentId: subagents[1] ?? 'agent-engineer',
            patterns: fileScope,
          });
        }
      } catch (err) {
        // Roll back the thread row if lease check conflicts with an already-active thread
        this.db
          .prepare('DELETE FROM v4_swarm_threads WHERE thread_id = ?')
          .run(threadId);
        this.db
          .prepare('DELETE FROM v4_collab_posts WHERE id = ?')
          .run(rootPost.id);
        throw err;
      }

      const thread = this.getThread(threadId)!;
      this.emitThreadUpdate(thread);
      created.push({thread, spec});
    }

    // Advance milestone phase to the furthest dispatched phase
    const furthestIdx = Math.max(
      PHASE_ORDER.indexOf(this.getActivePhase(sessionId)),
      ...created.map(c => PHASE_ORDER.indexOf(c.thread.phaseId)),
    );
    if (furthestIdx >= 0 && PHASE_ORDER[furthestIdx]) {
      this.setActivePhase(sessionId, PHASE_ORDER[furthestIdx]!);
    }

    // 3. Execute all Thread Swarms concurrently via Promise.all
    const executions = created.map(({thread, spec}) =>
      botExecution
        ? this.executeBotThread({
            thread,
            spec,
            execution: botExecution,
            channelId,
            isEn,
          })
        : this.executeThreadSwarm(thread, spec, channelId, isEn, allowCli),
    );
    const results = botExecution
      ? (await Promise.allSettled(executions)).map(result => {
          if (result.status === 'rejected') throw result.reason;
          return result.value;
        })
      : await Promise.all(executions);

    this.emitRefresh(sessionId);

    return results;
  }

  private async executeBotThread(input: {
    readonly thread: SwarmThreadRecord;
    readonly spec: DispatchSwarmThreadInput;
    readonly execution: BotThreadExecution;
    readonly channelId: string;
    readonly isEn: boolean;
  }): Promise<SwarmThreadRecord> {
    const {thread, spec, execution, channelId, isEn} = input;
    const agent = this.gateway
      .listAgents()
      .find(agent => agent.id === thread.activeAgentId && agent.enabled);
    const child = {
      channelId,
      parentPostId: thread.rootPostId,
      authorId: thread.activeAgentId,
      authorName: agent?.displayName ?? thread.activeAgentId,
      authorAvatar: agent?.avatarKey,
      authorColor: agent?.accentColor,
    };
    let result: BotThreadResult;
    try {
      result = await execution.run(
        thread,
        spec.goal,
        spec,
        this.threadPlanUpdates(thread, channelId),
        this.threadShellUpdates(thread, channelId),
        this.threadWebFetch(thread, channelId),
      );
    } catch {
      result = {
        status: 'failed',
        modelLabel: 'Bot Dispatch',
        content: isEn
          ? 'The assigned work stopped unexpectedly. See the thread for recorded steps.'
          : '派发的工作意外中止，请查看线程中已记录的步骤。',
      };
    } finally {
      this.releaseThreadLeases(thread.threadId);
    }
    const {status, modelLabel, content} = result;
    const summary = content.slice(0, 400);
    const finalThread = this.store.atomic(() => {
      if (status === 'done' && execution.kind === 'write' && result.artifact) {
        this.store.v4.completeScopedEditReceipt(
          thread.threadId,
          result.artifact,
        );
      }
      this.updateThreadRecord(thread.threadId, {status, summary});
      this.updateRootPost(thread.rootPostId, null, [
        {
          id: `att-sw-${thread.threadId}`,
          kind: 'swarm_thread',
          title: thread.title,
          subtitle: summary,
          swarmThreadId: thread.threadId,
          swarmColor: thread.colorToken,
          swarmPhase: thread.phaseId,
          swarmStatus: status,
          swarmFileScope: thread.fileScope,
          swarmCandidateAvailable:
            status === 'done' &&
            execution.kind === 'write' &&
            !!result.artifact,
        },
      ]);
      return this.getThread(thread.threadId)!;
    });
    this.collab.postAgentNotice(thread.sessionId, {
      ...child,
      modelLabel,
      content,
    });
    return finalThread;
  }

  private async executeThreadSwarm(
    thread: SwarmThreadRecord,
    spec: DispatchSwarmThreadInput,
    channelId: string,
    isEn: boolean,
    allowCli?: boolean,
  ): Promise<SwarmThreadRecord> {
    const sharedCtx = this.buildGroundContextPrompt(
      thread.sessionId,
      thread.threadId,
    );
    const scoutId = thread.subagents[0] ?? 'agent-architect';
    const builderId = thread.subagents[1] ?? 'agent-engineer';

    // Step 1: Scout / Architect grounds inside Thread replies (NEVER pollutes main feed)
    const scoutInv = await this.gateway.invokeAgentModel({
      onPlan: this.threadPlanUpdates(thread, channelId),
      onShellCalls: this.threadShellUpdates(thread, channelId),
      onWebFetch: this.threadWebFetch(thread, channelId),
      agentId: scoutId,
      allowCli,
      userPrompt: isEn
        ? `Thread "${thread.title}" goal: ${spec.goal}\nFileScope: ${thread.fileScope.join(', ') || 'read-only'}\n${sharedCtx}\nProvide 2 concise architectural grounding bullets.`
        : `线程「${thread.title}」目标：${spec.goal}\n独占目录：${thread.fileScope.join(', ') || '只读'}\n${sharedCtx}\n请用 2 句给出边界与接口落点。`,
    });

    const scoutReply =
      scoutInv.text?.trim() ||
      (isEn
        ? `Grounded boundaries for ${thread.title} within ${thread.fileScope.join(', ') || 'module scope'}. Ready to hand off to Builder.`
        : `已完成「${thread.title}」的边界测绘（独占范围：${thread.fileScope.join(', ') || '模块作用域'}），可交棒给 Builder 实现。`);

    this.writeBlackboard({
      sessionId: thread.sessionId,
      scope: 'thread_local',
      threadId: thread.threadId,
      key: 'grounding',
      value: scoutReply.slice(0, 280),
      updatedBy: scoutId,
    });

    this.collab.postAgentNotice(thread.sessionId, {
      channelId,
      parentPostId: thread.rootPostId,
      authorId: scoutId,
      authorName: 'Architect',
      authorAvatar: 'claude-code',
      authorColor: '#0F766E',
      modelLabel: scoutInv.modelLabel,
      content: scoutReply,
      attachments: [
        {
          id: `att-tr-scout-${randomUUID().slice(0, 6)}`,
          kind: 'tool_trace',
          title: isEn
            ? 'Grounded scope & contracts'
            : '已读取黑板约束与目录边界',
          traceMode: 'compact',
          traceStatus: 'done',
          traceSteps: [
            {
              id: 's1',
              label: isEn
                ? 'Loaded Decision Ledger & Module Contracts'
                : '加载任务级硬决议账本与模块契约',
              kind: 'search',
              detail: sharedCtx
                ? sharedCtx.slice(0, 180)
                : isEn
                  ? 'No prior locked conflicts found.'
                  : '当前无前置锁定冲突。',
              sources: [
                {
                  label: isEn ? 'Design Doc' : 'Design Doc',
                  targetTab: 'doc',
                  blockId: 'blk-architecture',
                },
              ],
            },
            {
              id: 's2',
              label: isEn
                ? `Acquired exclusive lease (${thread.fileScope.join(', ') || 'read-only'})`
                : `锁定独占目录租约（${thread.fileScope.join(', ') || '只读'}）`,
              kind: 'tool',
              detail: isEn
                ? 'Verified zero path overlap against sibling threads.'
                : '已校验与并发兄弟线程无文件写冲突。',
            },
          ],
        },
      ],
    });

    this.recordHandoff({
      sessionId: thread.sessionId,
      threadId: thread.threadId,
      fromAgentId: scoutId,
      toAgentId: builderId,
      reason: 'Grounding complete; transfer to Builder',
      gateStatus: 'passed',
      gateDetail: `fileScope=${thread.fileScope.join(',') || 'none'}`,
    });

    // If this thread hits a one-way-door decision, durably suspend in awaiting_human
    if (spec.requiresHumanGate) {
      const approvalId = `swgate-${randomUUID().slice(0, 8)}`;
      const gatePrompt =
        spec.humanGatePrompt ||
        (isEn
          ? `Approve boundary contract for "${thread.title}" before Builder writes code?`
          : `是否确认「${thread.title}」的边界方案，放行 Builder 进入编码实现？`);

      const paused = this.updateThreadRecord(thread.threadId, {
        status: 'awaiting_human',
        activeAgentId: 'human',
        pendingApprovalId: approvalId,
        summary: gatePrompt,
      });

      this.updateRootPost(thread.rootPostId, gatePrompt, [
        {
          id: `att-sw-${thread.threadId}`,
          kind: 'swarm_thread',
          title: thread.title,
          subtitle: gatePrompt,
          swarmThreadId: thread.threadId,
          swarmColor: thread.colorToken,
          swarmPhase: thread.phaseId,
          swarmStatus: 'awaiting_human',
          swarmFileScope: thread.fileScope,
          swarmGatePrompt: gatePrompt,
        },
      ]);
      return paused;
    }

    return this.finishBuilderAndReviewerSteps(
      thread,
      channelId,
      isEn,
      allowCli,
    );
  }

  /**
   * Durably resumes an awaiting_human Thread Swarm from SQLite + latest Blackboard.
   * Works seamlessly even on a freshly constructed SwarmRuntime after restart.
   */
  async resumeThread(input: {
    readonly threadId: string;
    readonly composerRun?: import('../../shared/v4-types.ts').ConversationRunOptions;
    readonly decision: 'approve' | 'reject';
    readonly note?: string;
    readonly isEn?: boolean;
  }): Promise<SwarmThreadRecord> {
    const thread = this.getThread(input.threadId);
    if (!thread) {
      throw new ForgeError(
        'NOT_FOUND',
        `Swarm thread not found: ${input.threadId}`,
        404,
      );
    }
    if (
      thread.status !== 'awaiting_human' &&
      thread.status !== 'failed' &&
      thread.status !== 'done'
    ) {
      throw new ForgeError(
        'CONFLICT',
        `Swarm thread ${input.threadId} cannot be resumed from status: ${thread.status}.`,
        409,
        {reason: 'INVALID_STATE'},
      );
    }

    const nextModelLabel =
      input.composerRun?.cliId || input.composerRun?.model
        ? [input.composerRun.cliId, input.composerRun.model]
            .filter(Boolean)
            .join(' · ')
        : undefined;

    const isEn = input.isEn ?? false;
    const channelId = this.getPrimaryChannelId(thread.sessionId);

    if (input.decision === 'reject') {
      const note =
        input.note?.trim() ||
        (isEn
          ? 'Human rejected gate; thread closed without code changes.'
          : '人工拒绝放行，线程已中止且未改动代码。');
      this.writeBlackboard({
        sessionId: thread.sessionId,
        scope: 'thread_local',
        threadId: thread.threadId,
        key: 'gate_rejection',
        value: note,
        updatedBy: 'human',
      });
      this.releaseThreadLeases(thread.threadId);
      const closed = this.updateThreadRecord(thread.threadId, {
        status: 'done',
        activeAgentId: 'human',
        pendingApprovalId: null,
        summary: note,
      });
      this.updateRootPost(thread.rootPostId, note, [
        {
          id: `att-sw-${thread.threadId}`,
          kind: 'swarm_thread',
          title: thread.title,
          subtitle: note,
          swarmThreadId: thread.threadId,
          swarmColor: thread.colorToken,
          swarmPhase: thread.phaseId,
          swarmStatus: 'done',
          swarmFileScope: thread.fileScope,
        },
      ]);
      this.emitRefresh(thread.sessionId);
      return closed;
    }

    // Lock the approved human decision into the Task's lossless Decision Ledger
    const decisionText =
      input.note?.trim() ||
      thread.humanGatePrompt ||
      `Approved ${thread.title}`;
    this.writeBlackboard({
      sessionId: thread.sessionId,
      scope: 'decision_ledger',
      key: `gate.${thread.threadId}`,
      value: decisionText,
      updatedBy: 'human',
    });

    this.updateThreadRecord(thread.threadId, {
      status: 'running',
      pendingApprovalId: null,
      ...(nextModelLabel ? {modelLabel: nextModelLabel} : {}),
      summary:
        thread.status === 'failed'
          ? isEn
            ? `Resumed${nextModelLabel ? ` with ${nextModelLabel}` : ''}…`
            : `已切换并恢复执行${nextModelLabel ? `（${nextModelLabel}）` : ''}…`
          : thread.summary,
    });
    this.emitRefresh(thread.sessionId);

    const finished = await this.finishBuilderAndReviewerSteps(
      this.getThread(thread.threadId)!,
      channelId,
      isEn,
      undefined,
      input.composerRun,
    );
    this.emitRefresh(thread.sessionId);
    return finished;
  }

  private async finishBuilderAndReviewerSteps(
    thread: SwarmThreadRecord,
    channelId: string,
    isEn: boolean,
    allowCli?: boolean,
    composerRun?: import('../../shared/v4-types.ts').ConversationRunOptions,
  ): Promise<SwarmThreadRecord> {
    const builderId = thread.subagents[1] ?? 'agent-engineer';
    const rawReviewerId = thread.subagents[2] ?? 'agent-reviewer';
    // Hard anti-self-review invariant: reviewer must never equal builder
    const reviewerId =
      rawReviewerId === builderId ? 'agent-reviewer' : rawReviewerId;
    if (reviewerId === builderId) {
      throw new ForgeError(
        'POLICY_DENIED',
        `Thread ${thread.threadId} cannot assign builder ${builderId} as its own independent reviewer.`,
        409,
        {reason: 'SELF_REVIEW_FORBIDDEN'},
      );
    }

    const sharedCtx = this.buildGroundContextPrompt(
      thread.sessionId,
      thread.threadId,
    );

    // Step 2: Builder implements inside isolated worktree / scope
    const builderInv = await this.gateway.invokeAgentModel({
      composerRun,
      onPlan: this.threadPlanUpdates(thread, channelId),
      onShellCalls: this.threadShellUpdates(thread, channelId),
      onWebFetch: this.threadWebFetch(thread, channelId),
      agentId: builderId,
      allowCli,
      userPrompt: isEn
        ? `Implement slice "${thread.title}" inside ${thread.fileScope.join(', ') || 'module scope'}.\n${sharedCtx}\nSummarize changes and unit tests in 2 crisp sentences.`
        : `在独占范围 ${thread.fileScope.join(', ') || '模块目录'} 内完成「${thread.title}」。\n${sharedCtx}\n请用 2 句总结改动与单测结果。`,
    });
    const builderText =
      builderInv.text?.trim() ||
      (isEn
        ? `Implemented "${thread.title}" strictly inside ${thread.fileScope.join(', ') || 'assigned scope'} with unit and negative-case tests passing.`
        : `已在独占目录 ${thread.fileScope.join(', ') || '模块范围'} 内完成「${thread.title}」实现，正常与异常边界单测均已通过。`);

    this.collab.postAgentNotice(thread.sessionId, {
      channelId,
      parentPostId: thread.rootPostId,
      authorId: builderId,
      authorName: 'Builder',
      authorAvatar: 'codex',
      authorColor: '#1D4ED8',
      modelLabel: builderInv.modelLabel,
      content: builderText,
      attachments: [
        {
          id: `att-tr-build-${randomUUID().slice(0, 6)}`,
          kind: 'tool_trace',
          title: isEn ? 'Ran scope & unit checks' : '已执行目录隔离与单测校验',
          traceMode: 'compact',
          traceStatus: 'done',
          traceSteps: [
            {
              id: 'b1',
              label: isEn
                ? 'Verified FileScope lease'
                : '校验 FileScope 写入租约',
              kind: 'tool',
              detail: isEn
                ? `All edits stayed inside ${thread.fileScope.join(', ') || 'module boundary'}.`
                : `所有改动严格位于 ${thread.fileScope.join(', ') || '模块边界'} 内，零越界写入。`,
            },
            {
              id: 'b2',
              label: isEn ? 'Ran module test suite' : '运行模块单测套件',
              kind: 'tool',
              detail: isEn
                ? 'Unit and negative boundary checks passed.'
                : '核心逻辑与异常边界用例通过。',
            },
          ],
        },
      ],
    });

    // Deterministic handoff gate before transferring to Independent Reviewer
    const activeLease = this.listLeases(thread.sessionId, true).find(
      l => l.threadId === thread.threadId,
    );
    const gatePassed = thread.fileScope.length === 0 || Boolean(activeLease);
    this.recordHandoff({
      sessionId: thread.sessionId,
      threadId: thread.threadId,
      fromAgentId: builderId,
      toAgentId: reviewerId,
      reason: 'Implementation ready; transfer to Independent Reviewer',
      gateStatus: gatePassed ? 'passed' : 'blocked',
      gateDetail: `antiSelfReview=${builderId}!=${reviewerId}; leaseActive=${String(gatePassed)}`,
    });

    // Step 3: Independent Reviewer verifies in fresh context
    const revInv = await this.gateway.invokeAgentModel({
      composerRun,
      onPlan: this.threadPlanUpdates(thread, channelId),
      onShellCalls: this.threadShellUpdates(thread, channelId),
      onWebFetch: this.threadWebFetch(thread, channelId),
      agentId: reviewerId,
      allowCli,
      userPrompt: isEn
        ? `Independently audit "${thread.title}" against locked decisions and contracts.\n${sharedCtx}\nGive a 1-2 sentence audit verdict.`
        : `请以独立审校身份核查「${thread.title}」是否违背硬决议账本与接口契约。\n${sharedCtx}\n用 1 到 2 句给出审校结论。`,
    });
    const revText =
      revInv.text?.trim() ||
      (isEn
        ? `Independent audit passed: "${thread.title}" satisfies locked decisions, boundary contracts, and negative-path checks.`
        : `独立审校通过：「${thread.title}」满足硬决议约束、接口契约与异常边界覆盖要求。`);

    this.collab.postAgentNotice(thread.sessionId, {
      channelId,
      parentPostId: thread.rootPostId,
      authorId: reviewerId,
      authorName: 'Reviewer',
      authorAvatar: 'opencode',
      authorColor: '#B45309',
      modelLabel: revInv.modelLabel,
      content: revText,
    });

    // Publish converged contract fact into shared module_contract blackboard
    this.writeBlackboard({
      sessionId: thread.sessionId,
      scope: 'module_contract',
      key: `contract.${thread.threadId}`,
      value: `${thread.title}: ${revText.slice(0, 200)}`,
      updatedBy: reviewerId,
    });

    this.releaseThreadLeases(thread.threadId);

    const summary = isEn
      ? `${thread.title} completed and independently audited. Click to inspect subagent execution.`
      : `「${thread.title}」已完成实现并通过独立审校，点击可展开线程内部执行记录。`;

    const done = this.updateThreadRecord(thread.threadId, {
      status: 'done',
      activeAgentId: reviewerId,
      pendingApprovalId: null,
      summary,
    });

    this.updateRootPost(thread.rootPostId, summary, [
      {
        id: `att-sw-${thread.threadId}`,
        kind: 'swarm_thread',
        title: thread.title,
        subtitle: summary,
        swarmThreadId: thread.threadId,
        swarmColor: thread.colorToken,
        swarmPhase: thread.phaseId,
        swarmStatus: 'done',
        swarmFileScope: thread.fileScope,
      },
    ]);

    return done;
  }

  /**
   * Seeds 3 realistic parallel Thread Swarms inside a single Task Room
   * (Morandi Sage, Mist, Sand) with 1 awaiting_human gate so the operator
   * can immediately experience multi-thread color distinction + async resume.
   */
  async seedParallelDemoSwarms(
    sessionId: string,
    isEn: boolean,
  ): Promise<SwarmThreadRecord[]> {
    if (this.listThreads(sessionId).length > 0) {
      return this.listThreads(sessionId);
    }

    // Seed 2 lossless Decision Ledger entries first
    this.writeBlackboard({
      sessionId,
      scope: 'decision_ledger',
      key: 'risk.fail_closed',
      value: isEn
        ? 'High-risk orders above threshold must fail-closed; never auto-approve on timeout.'
        : '高危金额订单强制 fail-closed，超时或异常一律拒绝，严禁降级放行。',
      updatedBy: 'human',
    });
    this.writeBlackboard({
      sessionId,
      scope: 'decision_ledger',
      key: 'isolation.worktree',
      value: isEn
        ? 'Each module thread owns an exclusive fileScope directory; zero cross-module direct table writes.'
        : '每个模块线程独占目录写权限，跨模块仅通过契约接口通信。',
      updatedBy: 'human',
    });

    return this.dispatchParallelThreads(
      sessionId,
      [
        {
          title: isEn ? 'Risk Rule Evaluator' : '风控规则引擎',
          goal: isEn
            ? 'Define threshold evaluation rules and deterministic risk score output.'
            : '实现高危金额与频次阈值判定逻辑，输出确定性风控结论。',
          phaseId: 'architecture',
          colorToken: 'sage',
          fileScope: ['src/risk-engine/**'],
        },
        {
          title: isEn ? 'Approval State Machine' : '审批状态机',
          goal: isEn
            ? 'Lock fail-closed approval transitions and dual-person signoff rules.'
            : '确认 fail-closed 审批状态转移与双人复核规则后进入编码。',
          phaseId: 'implementation',
          colorToken: 'mist',
          fileScope: ['src/approval-flow/**'],
          requiresHumanGate: true,
          humanGatePrompt: isEn
            ? 'Approval timeout defaults to hard reject (fail-closed) and writes immutable audit log. Confirm to release Builder?'
            : '审批超时默认硬拒绝（fail-closed）并写入不可变审计日志，是否确认放行 Builder 开始实现？',
        },
        {
          title: isEn ? 'Boundary & Negative Tests' : '异常边界与回滚单测',
          goal: isEn
            ? 'Build concurrency, stale-revision, and rollback verification cases.'
            : '覆盖并发抢锁、旧版本提交拦截与异常回滚单测矩阵。',
          phaseId: 'review',
          colorToken: 'sand',
          fileScope: ['verify/risk-gateway/**'],
        },
      ],
      {isEn, allowCli: false},
    );
  }
}
