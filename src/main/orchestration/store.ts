import {
  installVerificationBudget,
  reserveVerification,
  ReturnVerification,
  settleVerification,
} from './verification-budget.ts';
import {
  installCodingBudget,
  TestAppend,
  ReturnedEdit,
  reserveCoding,
  authorizeCodingRetry,
  type FrozenCard,
} from './coding-budget.ts';
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {QualityTaskBinding} from '../../shared/quality-acceptance.ts';
import {buildDispatchPreamble} from './preamble.ts';
import {initOrchestrationSchema} from './schema.ts';
import {
  DEFAULT_PROMPT_CACHE_TTL_MS,
  type AppThreadTurnRecord,
  type BotDelegationSpan,
  type ContextHandoffPlan,
  type DecisionPacketRecord,
  type ExecutionGroupCardState,
  type ExecutionGroupStatus,
  type MailWakeAttemptRecord,
  type OrchDeliveryRecord,
  type OrchDeliveryStatus,
  type OrchDispatchOutboxPayload,
  type OrchDispatchRecord,
  type OrchDispatchStatus,
  type OrchExecutionGroupRecord,
  type OrchestrationHistoryHit,
  type OrchMessagePriority,
  type OrchMessageRecord,
  type OrchMessageType,
  type OrchQuestionRecord,
  type OrchQuestionStatus,
  type OrchRunRecord,
  type OrchRunSnapshot,
  type OrchRunStatus,
  type OrchTaskRecord,
  type OrchTaskStatus,
  type ProviderKey,
  type ProviderThreadBinding,
  type StructuredWorkerReceipt,
  type WorkerReportOutcome,
  type WorkerReportSettlement,
} from './types.ts';

const CIRCUIT_BREAKER_LIMIT = 3;
const WAKING_MESSAGE_TYPES: ReadonlySet<OrchMessageType> = new Set([
  'question',
  'handoff',
  'worker_done',
  'escalation',
  'decision_gate',
]);
const NATURAL_SUMMARY_INLINE_LIMIT = 1500;

export function buildStructuredWorkerReceipt(input: {
  readonly status: WorkerReportOutcome;
  readonly taskId: string;
  readonly dispatchId: string;
  readonly filesTouched?: readonly string[];
  readonly commitSha?: string | null;
  readonly verifiedCommands?: readonly string[];
  readonly artifactPaths?: readonly string[];
  readonly body: string;
  readonly spilloverPath?: string | null;
}): StructuredWorkerReceipt {
  const normalized = input.body.trim();
  const summary =
    normalized.length <= NATURAL_SUMMARY_INLINE_LIMIT
      ? normalized
      : `${normalized.slice(0, NATURAL_SUMMARY_INLINE_LIMIT)}…`;
  return {
    header: {
      status: input.status,
      taskId: input.taskId,
      dispatchId: input.dispatchId,
      filesTouched: [...(input.filesTouched ?? [])],
      commitSha: input.commitSha ?? null,
      verifiedCommands: [...(input.verifiedCommands ?? [])],
      artifactPaths: [...(input.artifactPaths ?? [])],
    },
    summary,
    spilloverPath:
      input.spilloverPath ??
      (normalized.length > NATURAL_SUMMARY_INLINE_LIMIT
        ? `artifacts/${input.dispatchId}.log`
        : null),
    totalChars: normalized.length,
  };
}

const PROVIDER_LABELS: Readonly<Record<ProviderKey, string>> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  'gemini-cli': 'Gemini CLI',
  opencode: 'OpenCode',
  pi: 'Pi',
  deepseek: 'DeepSeek',
  'native-api': 'Native API',
};

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString('hex')}`;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function capabilityMatches(
  storedHash: string | null,
  providedCapability: string | undefined,
): boolean {
  if (!storedHash) return true;
  if (!providedCapability) return false;
  const computed = Buffer.from(sha256Hex(providedCapability), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (computed.length !== expected.length) return false;
  return timingSafeEqual(computed, expected);
}

function parseJsonArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseUnknownJson(raw: unknown): unknown {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function normalizeProviderKey(
  raw: string | null | undefined,
): ProviderKey {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'codex' || s === 'openai') return 'codex';
  if (s === 'claude' || s === 'claude-code' || s === 'anthropic')
    return 'claude-code';
  if (s === 'gemini' || s === 'gemini-cli') return 'gemini-cli';
  if (s === 'opencode') return 'opencode';
  if (s === 'pi') return 'pi';
  if (s === 'deepseek') return 'deepseek';
  return 'native-api';
}

export function providerDisplayLabel(provider: ProviderKey): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

function mapRun(row: Record<string, unknown>): OrchRunRecord {
  return {
    id: String(row.id),
    sessionId: row.session_id ? String(row.session_id) : null,
    objective: String(row.objective),
    coordinatorBotId: String(row.coordinator_bot_id),
    coordinatorHandle: String(row.coordinator_handle),
    consumerGeneration: Number(row.consumer_generation ?? 1),
    status: String(row.status) as OrchRunStatus,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapTask(row: Record<string, unknown>): OrchTaskRecord {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    parentTaskId: row.parent_task_id ? String(row.parent_task_id) : null,
    title: String(row.title),
    spec: String(row.spec),
    status: String(row.status) as OrchTaskStatus,
    deps: parseJsonArray(row.deps_json),
    ...(typeof row.quality_json === 'string'
      ? {quality: JSON.parse(row.quality_json) as QualityTaskBinding}
      : {}),
    assignedProvider: row.assigned_provider
      ? normalizeProviderKey(String(row.assigned_provider))
      : null,
    result: parseJsonObject(row.result_json),
    createdAt: String(row.created_at),
    completedAt: row.completed_at ? String(row.completed_at) : null,
  };
}

function mapDispatch(row: Record<string, unknown>): OrchDispatchRecord {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    taskId: String(row.task_id),
    creatorDispatchId: row.creator_dispatch_id
      ? String(row.creator_dispatch_id)
      : null,
    executionGroupId: row.execution_group_id
      ? String(row.execution_group_id)
      : null,
    groupSeq:
      row.group_seq === null || row.group_seq === undefined
        ? null
        : Number(row.group_seq),
    followUpOfDispatchId: row.follow_up_of_dispatch_id
      ? String(row.follow_up_of_dispatch_id)
      : null,
    attemptNumber: Number(row.attempt_number ?? 1),
    providerKey: normalizeProviderKey(String(row.provider_key)),
    assigneeHandle: String(row.assignee_handle),
    worktreePath: row.worktree_path ? String(row.worktree_path) : null,
    capabilityHash: row.capability_hash ? String(row.capability_hash) : null,
    capabilityRevokedAt: row.capability_revoked_at
      ? String(row.capability_revoked_at)
      : null,
    status: String(row.status) as OrchDispatchStatus,
    failureCount: Number(row.failure_count ?? 0),
    lastFailure: row.last_failure ? String(row.last_failure) : null,
    dispatchedAt: row.dispatched_at ? String(row.dispatched_at) : null,
    lastHeartbeatAt: row.last_heartbeat_at
      ? String(row.last_heartbeat_at)
      : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    createdAt: String(row.created_at),
  };
}

function mapMessage(row: Record<string, unknown>): OrchMessageRecord {
  return {
    sequence: Number(row.sequence),
    id: String(row.id),
    runId: String(row.run_id),
    fromHandle: String(row.from_handle),
    toHandle: String(row.to_handle),
    type: String(row.type) as OrchMessageType,
    priority: String(row.priority) as OrchMessagePriority,
    subject: String(row.subject),
    body: String(row.body ?? ''),
    threadId: row.thread_id ? String(row.thread_id) : null,
    payload: parseJsonObject(row.payload_json),
    read: Number(row.read ?? 0) === 1,
    deliveredAt: row.delivered_at ? String(row.delivered_at) : null,
    createdAt: String(row.created_at),
  };
}

function mapQuestion(row: Record<string, unknown>): OrchQuestionRecord {
  return {
    messageId: String(row.message_id),
    runId: String(row.run_id),
    dispatchId: String(row.dispatch_id),
    askerHandle: String(row.asker_handle),
    question: String(row.question),
    options: parseJsonArray(row.options_json),
    status: String(row.status) as OrchQuestionStatus,
    takenBy: row.taken_by ? String(row.taken_by) : null,
    contextSummary: row.context_summary ? String(row.context_summary) : null,
    recommendedDefault: row.recommended_default
      ? String(row.recommended_default)
      : null,
    answerMessageId: row.answer_message_id
      ? String(row.answer_message_id)
      : null,
    answerBody: row.answer_body ? String(row.answer_body) : null,
    answeredByGeneration:
      row.answered_by_generation === null ||
      row.answered_by_generation === undefined
        ? null
        : Number(row.answered_by_generation),
    createdAt: String(row.created_at),
    answeredAt: row.answered_at ? String(row.answered_at) : null,
    closedAt: row.closed_at ? String(row.closed_at) : null,
  };
}

function mapAppTurn(row: Record<string, unknown>): AppThreadTurnRecord {
  return {
    appThreadId: String(row.app_thread_id),
    turnSeq: Number(row.turn_seq),
    role: String(row.role) as AppThreadTurnRecord['role'],
    providerKey: row.provider_key
      ? normalizeProviderKey(String(row.provider_key))
      : null,
    botId: row.bot_id ? String(row.bot_id) : null,
    dispatchId: row.dispatch_id ? String(row.dispatch_id) : null,
    postId: row.post_id ? String(row.post_id) : null,
    content: String(row.content),
    summary: String(row.summary ?? ''),
    createdAt: String(row.created_at),
  };
}

function mapProviderThread(
  row: Record<string, unknown>,
): ProviderThreadBinding {
  return {
    appThreadId: String(row.app_thread_id),
    providerKey: normalizeProviderKey(String(row.provider_key)),
    nativeSessionId: row.native_session_id
      ? String(row.native_session_id)
      : null,
    resumeCursor: parseUnknownJson(row.resume_cursor_json),
    lastSyncedTurnSeq: Number(row.last_synced_turn_seq ?? 0),
    promptCacheTtlMs: Number(row.prompt_cache_ttl_ms ?? 300_000),
    lastActiveAt: String(row.last_active_at),
    updatedAt: String(row.updated_at),
  };
}

function mapExecutionGroup(
  row: Record<string, unknown>,
): OrchExecutionGroupRecord {
  const taskIds = parseJsonArray(row.task_ids_json);
  let cardStates: ExecutionGroupCardState[] = [];
  if (typeof row.card_states_json === 'string' && row.card_states_json.trim()) {
    try {
      const parsed: unknown = JSON.parse(row.card_states_json);
      if (Array.isArray(parsed)) {
        cardStates = parsed
          .filter(
            (item): item is Record<string, unknown> =>
              Boolean(item) && typeof item === 'object',
          )
          .map((item, idx) => ({
            taskId: String(item.taskId ?? taskIds[idx] ?? ''),
            groupSeq: Number(item.groupSeq ?? idx + 1),
            dispatchId: item.dispatchId ? String(item.dispatchId) : null,
            checkpointId: item.checkpointId ? String(item.checkpointId) : null,
            commitSha: item.commitSha ? String(item.commitSha) : null,
            status: String(
              item.status ?? 'pending',
            ) as ExecutionGroupCardState['status'],
            error: item.error ? String(item.error) : null,
          }));
      }
    } catch {
      cardStates = [];
    }
  }
  const currentIndex = Number(row.current_index ?? 0);
  if (cardStates.length === 0 && taskIds.length > 0) {
    cardStates = taskIds.map((taskId, idx) => ({
      taskId,
      groupSeq: idx + 1,
      dispatchId: null,
      checkpointId: null,
      commitSha: null,
      status: idx < currentIndex ? 'completed' : 'pending',
      error: null,
    }));
  }
  return {
    id: String(row.id),
    runId: String(row.run_id),
    workflowId: row.workflow_id ? String(row.workflow_id) : null,
    ownerBotId: String(row.owner_bot_id),
    threadId: row.thread_id ? String(row.thread_id) : null,
    worktreePath: row.worktree_path ? String(row.worktree_path) : null,
    taskIds,
    currentIndex,
    status: String(row.status) as ExecutionGroupStatus,
    baselineCommitSha: row.baseline_commit_sha
      ? String(row.baseline_commit_sha)
      : null,
    cardStates,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function formatHandoffDelta(
  appThreadId: string,
  targetProvider: ProviderKey,
  lastSyncedTurnSeq: number,
  deltaTurns: readonly AppThreadTurnRecord[],
): string {
  if (deltaTurns.length === 0) return '';
  const firstSeq = deltaTurns[0]!.turnSeq;
  const lastSeq = deltaTurns[deltaTurns.length - 1]!.turnSeq;
  const lines = [
    `[Delta Context Sync for ${providerDisplayLabel(targetProvider)} on thread ${appThreadId}: synced through turn ${lastSyncedTurnSeq}, replaying turns ${firstSeq}-${lastSeq}]`,
  ];
  for (const turn of deltaTurns) {
    const speaker =
      turn.role === 'user'
        ? 'User'
        : turn.providerKey
          ? `Assistant (${providerDisplayLabel(turn.providerKey)})`
          : 'Assistant';
    const text = (turn.summary || turn.content).trim();
    lines.push(`- Turn ${turn.turnSeq} [${speaker}]: ${text}`);
  }
  return lines.join('\n');
}

export interface OrchestrationStoreOptions {
  readonly onWorkerReport?: (runId: string) => void;
  readonly onOutboxEnqueued?: () => void;
  readonly onMailArrived?: (message: OrchMessageRecord) => void;
  readonly cliCommand?: string;
}

export interface VerificationStep {
  readonly binding: QualityTaskBinding;
  readonly title: string;
  readonly dependencies: readonly number[];
}
export class OrchestrationStore {
  readonly db: DatabaseSync;
  private readonly onWorkerReport?: (runId: string) => void;
  private readonly onOutboxEnqueued?: () => void;
  private readonly mailListeners = new Set<
    (message: OrchMessageRecord) => void
  >();
  private readonly cliCommand: string;
  private hasEffectsOutboxTable: boolean | null = null;
  qualityAdmission?: (
    task: OrchTaskRecord,
    binding: QualityTaskBinding,
  ) => unknown;

  constructor(db: DatabaseSync, options: OrchestrationStoreOptions = {}) {
    this.db = db;
    this.onOutboxEnqueued = options.onOutboxEnqueued;
    this.onWorkerReport = options.onWorkerReport;
    if (options.onMailArrived) this.mailListeners.add(options.onMailArrived);
    this.cliCommand = options.cliCommand ?? 'harnessless';
    initOrchestrationSchema(this.db);
    installCodingBudget(this.db);
    installVerificationBudget(this.db);
  }

  subscribeMailArrived(
    listener: (message: OrchMessageRecord) => void,
  ): () => void {
    this.mailListeners.add(listener);
    return () => {
      this.mailListeners.delete(listener);
    };
  }

  private emitMailIfWaking(message: OrchMessageRecord, force = false): void {
    if (!force && !WAKING_MESSAGE_TYPES.has(message.type)) return;
    for (const listener of this.mailListeners) {
      try {
        listener(message);
      } catch {
        // Isolate subscriber errors so mailbox delivery never aborts.
      }
    }
  }

  private withImmediateTxn<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if connection already aborted.
      }
      throw err;
    }
  }

  private effectsOutboxAvailable(): boolean {
    if (this.hasEffectsOutboxTable !== null) return this.hasEffectsOutboxTable;
    const row = this.db
      .prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'effects_outbox'",
      )
      .get();
    this.hasEffectsOutboxTable = Boolean(row);
    return this.hasEffectsOutboxTable;
  }

  // ── Idempotent CLI Mutation Receipts ─────────────────────────────────────────

  runIdempotent<T>(params: {
    readonly callerId: string;
    readonly requestId?: string | null;
    readonly method: string;
    readonly payload: unknown;
    readonly execute: () => T;
  }): {readonly replayed: boolean; readonly result: T} {
    if (!params.requestId) {
      return {replayed: false, result: params.execute()};
    }
    const payloadHash = sha256Hex(JSON.stringify(params.payload ?? null));
    const existing = this.db
      .prepare(
        'SELECT payload_hash, response_json FROM orch_mutation_receipts WHERE caller_id = ? AND request_id = ?',
      )
      .get(params.callerId, params.requestId) as
      {payload_hash: string; response_json: string} | undefined;
    if (existing) {
      if (existing.payload_hash !== payloadHash) {
        throw new Error(
          `Idempotency conflict for request_id=${params.requestId}: payload hash mismatch.`,
        );
      }
      return {
        replayed: true,
        result: JSON.parse(existing.response_json) as T,
      };
    }
    const result = params.execute();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO orch_mutation_receipts
          (caller_id, request_id, method, payload_hash, response_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.callerId,
        params.requestId,
        params.method,
        payloadHash,
        JSON.stringify(result),
        nowIso(),
      );
    return {replayed: false, result};
  }

  // ── Runs ─────────────────────────────────────────────────────────────────────

  createRun(params: {
    readonly objective: string;
    readonly sessionId?: string | null;
    readonly coordinatorBotId?: string;
    readonly coordinatorHandle?: string;
  }): OrchRunRecord {
    const id = makeId('run');
    const ts = nowIso();
    const botId = params.coordinatorBotId?.trim() || 'chief-supervisor';
    const handle = params.coordinatorHandle?.trim() || `bot:${botId}`;
    this.db
      .prepare(
        `INSERT INTO orch_runs
          (id, session_id, objective, coordinator_bot_id, coordinator_handle, consumer_generation, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 'active', ?, ?)`,
      )
      .run(
        id,
        params.sessionId ?? null,
        params.objective,
        botId,
        handle,
        ts,
        ts,
      );
    return this.getRun(id)!;
  }

  getRun(runId: string): OrchRunRecord | null {
    const row = this.db
      .prepare('SELECT * FROM orch_runs WHERE id = ?')
      .get(runId) as Record<string, unknown> | undefined;
    return row ? mapRun(row) : null;
  }

  listRuns(sessionId?: string | null): OrchRunRecord[] {
    const rows = sessionId
      ? (this.db
          .prepare(
            'SELECT * FROM orch_runs WHERE session_id = ? ORDER BY updated_at DESC, created_at DESC',
          )
          .all(sessionId) as Record<string, unknown>[])
      : (this.db
          .prepare(
            'SELECT * FROM orch_runs ORDER BY updated_at DESC, created_at DESC LIMIT 100',
          )
          .all() as Record<string, unknown>[]);
    return rows.map(mapRun);
  }

  takeoverRun(params: {
    readonly runId: string;
    readonly newCoordinatorHandle: string;
    readonly newCoordinatorBotId?: string;
  }): OrchRunRecord {
    return this.withImmediateTxn(() => {
      const existing = this.getRun(params.runId);
      if (!existing) {
        throw new Error(`Unknown orchestration run ${params.runId}.`);
      }
      const nextGen = existing.consumerGeneration + 1;
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE orch_deliveries
           SET status = 'fenced'
           WHERE run_id = ? AND status = 'outstanding'`,
        )
        .run(params.runId);
      this.db
        .prepare(
          `UPDATE orch_runs
           SET coordinator_handle = ?,
               coordinator_bot_id = COALESCE(?, coordinator_bot_id),
               consumer_generation = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          params.newCoordinatorHandle,
          params.newCoordinatorBotId ?? null,
          nextGen,
          ts,
          params.runId,
        );
      return this.getRun(params.runId)!;
    });
  }

  // ── Task DAG ─────────────────────────────────────────────────────────────────

  createTask(params: {
    readonly runId: string;
    readonly title: string;
    readonly spec: string;
    readonly deps?: readonly string[];
    readonly parentTaskId?: string | null;
    readonly assignedProvider?: ProviderKey | null;
    readonly quality?: QualityTaskBinding;
  }): OrchTaskRecord {
    return this.withImmediateTxn(() => this.insertTask(params));
  }
  private insertTask(params: Parameters<OrchestrationStore['createTask']>[0]) {
    const run = this.getRun(params.runId);
    if (!run) throw new Error(`Unknown orchestration run ${params.runId}.`);
    const deps = [...new Set((params.deps ?? []).filter(Boolean))];
    for (const depId of deps) {
      if (this.getTask(depId)?.runId !== run.id)
        throw new Error(
          `Dependency ${depId} does not belong to run ${run.id}.`,
        );
    }
    let initialStatus: OrchTaskStatus = 'ready';
    if (deps.length > 0) {
      const allCompleted = deps.every(depId => {
        const dep = this.getTask(depId);
        return dep?.status === 'completed' && dep.quality?.stage !== 'system';
      });
      initialStatus = allCompleted ? 'ready' : 'pending';
    }
    const id = makeId('task');
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO orch_tasks
            (id, run_id, parent_task_id, title, spec, status, deps_json, assigned_provider, result_json, created_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)`,
      )
      .run(
        id,
        params.runId,
        params.parentTaskId ?? null,
        params.title,
        params.spec,
        initialStatus,
        JSON.stringify(deps),
        params.assignedProvider ?? null,
        ts,
      );
    if (params.quality)
      this.db
        .prepare('INSERT INTO orch_task_quality VALUES (?, ?)')
        .run(id, JSON.stringify(params.quality));
    return this.getTask(id)!;
  }

  verificationGraph(
    sessionId: string,
    workflowId: string,
    objective: string,
    steps: readonly VerificationStep[],
    requested?: string,
  ) {
    return this.withImmediateTxn(() => {
      const prior = this.db
        .prepare(
          `SELECT DISTINCT r.id FROM orch_runs r JOIN orch_tasks t ON t.run_id=r.id JOIN orch_task_quality q ON q.task_id=t.id
    WHERE r.session_id=? AND json_extract(q.binding_json,'$.workflowId')=? AND json_extract(q.binding_json,'$.stage')='system' AND json_extract(q.binding_json,'$.candidateThreadId') IS NULL`,
        )
        .all(sessionId, workflowId);
      if (prior.length > 1 && !requested)
        throw Error('Select the original acceptance run for this workflow.');
      if (requested && !prior.some(r => r.id === requested))
        throw Error(
          'The retry must match the original acceptance workflow and dependency graph.',
        );
      const existing =
        requested ?? (prior.length ? String(prior[0]!.id) : undefined);
      const runId = existing ?? this.createRun({sessionId, objective}).id;
      const known = existing ? this.listTasks(runId) : [];
      if (existing && known.length !== steps.length)
        throw Error('Unexpected tasks in this acceptance run.');
      const tasks: OrchTaskRecord[] = [];
      for (const {binding, title, dependencies} of steps) {
        const deps = dependencies.map(index => tasks[index]!.id);
        const task =
          known[tasks.length] ??
          this.insertTask({runId, title, spec: title, deps, quality: binding});
        if (
          binding.workflowId !== workflowId ||
          task.quality?.workflowId !== workflowId ||
          task.quality?.stage !== binding.stage ||
          task.quality.candidateThreadId ||
          task.quality.suite !== binding.suite ||
          task.deps.length !== deps.length ||
          deps.some(d => !task.deps.includes(d))
        )
          throw Error(
            'The retry must match the original acceptance workflow and dependency graph.',
          );
        tasks.push(task);
      }
      return {tasks, runId};
    });
  }

  getTaskQuality(taskId: string): QualityTaskBinding | null {
    const row = this.db
      .prepare('SELECT binding_json FROM orch_task_quality WHERE task_id=?')
      .get(taskId);
    return row
      ? (JSON.parse(String(row.binding_json)) as QualityTaskBinding)
      : null;
  }

  getTask(taskId: string): OrchTaskRecord | null {
    const row = this.db
      .prepare(
        'SELECT t.*, q.binding_json AS quality_json FROM orch_tasks t LEFT JOIN orch_task_quality q ON q.task_id=t.id WHERE t.id=?',
      )
      .get(taskId) as Record<string, unknown> | undefined;
    return row ? mapTask(row) : null;
  }

  listTasks(
    runId: string,
    filter?: {readonly status?: OrchTaskStatus; readonly readyOnly?: boolean},
  ): OrchTaskRecord[] {
    const status = filter?.readyOnly ? 'ready' : filter?.status;
    const rows = status
      ? (this.db
          .prepare(
            'SELECT t.*, q.binding_json AS quality_json FROM orch_tasks t LEFT JOIN orch_task_quality q ON q.task_id=t.id WHERE t.run_id=? AND t.status=? ORDER BY t.rowid ASC',
          )
          .all(runId, status) as Record<string, unknown>[])
      : (this.db
          .prepare(
            'SELECT t.*, q.binding_json AS quality_json FROM orch_tasks t LEFT JOIN orch_task_quality q ON q.task_id=t.id WHERE t.run_id=? ORDER BY t.rowid ASC',
          )
          .all(runId) as Record<string, unknown>[]);
    return rows.map(mapTask);
  }

  private promoteReadyTasksInTxn(runId: string): string[] {
    const pendingRows = this.db
      .prepare(
        "SELECT * FROM orch_tasks WHERE run_id = ? AND status = 'pending' ORDER BY rowid ASC",
      )
      .all(runId) as Record<string, unknown>[];
    if (pendingRows.length === 0) return [];
    const completedRows = this.db
      .prepare(
        "SELECT id FROM orch_tasks WHERE run_id = ? AND status = 'completed'",
      )
      .all(runId) as Array<{id: string}>;
    const completedIds = new Set(completedRows.map(r => r.id));
    const promoted: string[] = [];
    const updateStmt = this.db.prepare(
      "UPDATE orch_tasks SET status = 'ready' WHERE id = ? AND status = 'pending'",
    );
    for (const row of pendingRows) {
      const deps = parseJsonArray(row.deps_json);
      if (
        deps.every(
          depId =>
            completedIds.has(depId) &&
            this.getTaskQuality(depId)?.stage !== 'system',
        )
      ) {
        const res = updateStmt.run(String(row.id));
        if (res.changes === 1) {
          promoted.push(String(row.id));
        }
      }
    }
    return promoted;
  }

  // ── Transactional Outbox Dispatch & Fencing ──────────────────────────────────

  resetCircuitBreakerByHuman(
    sessionId: string,
    taskId: string,
    dispatchId: string,
  ) {
    return Number(
      this.db
        .prepare(
          `UPDATE orch_dispatches SET breaker_reset_at=?
      WHERE id=? AND task_id=? AND status='circuit_broken' AND breaker_reset_at IS NULL
      AND completed_at IS NOT NULL AND capability_revoked_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM orch_tasks t JOIN orch_runs r ON r.id=t.run_id
        WHERE t.id=orch_dispatches.task_id AND t.status='failed' AND r.id=orch_dispatches.run_id
        AND r.status='active' AND r.session_id=?)
      AND id=(SELECT id FROM orch_dispatches WHERE task_id=? ORDER BY attempt_number DESC,rowid DESC LIMIT 1)`,
        )
        .run(nowIso(), dispatchId, taskId, sessionId, taskId).changes,
    );
  }

  lastBreakerReset(taskId: string) {
    return Number(
      this.db
        .prepare(
          'SELECT MAX(attempt_number) AS n FROM orch_dispatches WHERE task_id=? AND breaker_reset_at IS NOT NULL',
        )
        .get(taskId)?.n ?? 0,
    );
  }

  authorizeCodingRetry(
    session: string,
    task: string,
    expected: string,
    reason: string,
  ) {
    return this.withImmediateTxn(() =>
      authorizeCodingRetry(this.db, session, task, expected, reason),
    );
  }
  dispatchTask(params: {
    readonly frozenCard?: FrozenCard;
    readonly runId: string;
    readonly taskId: string;
    readonly providerKey: ProviderKey;
    readonly assigneeHandle: string;
    readonly creatorDispatchId?: string | null;
    readonly executionGroupId?: string | null;
    readonly groupSeq?: number | null;
    readonly followUpOfDispatchId?: string | null;
    readonly worktreePath?: string | null;
    readonly appThreadId?: string | null;
    readonly immediateStart?: boolean;
    readonly enqueueOutbox?: boolean;
    readonly retryFailed?: boolean;
    readonly repairCompletedDispatch?: string;
  }): {
    readonly dispatch: OrchDispatchRecord;
    readonly dispatchCapability: string;
    readonly preamble: string;
    readonly outboxEffectId: string | null;
  } {
    let outboxEnqueued = false;
    const result = this.withImmediateTxn(() => {
      const run = this.getRun(params.runId);
      if (!run) throw new Error(`Unknown orchestration run ${params.runId}.`);
      const task = this.getTask(params.taskId);
      if (!task || task.runId !== params.runId) {
        throw new Error(
          `Task ${params.taskId} does not belong to run ${params.runId}.`,
        );
      }
      const quality = this.getTaskQuality(task.id);
      let verificationLimit: number | undefined;
      let returned: ReturnVerification | undefined;
      let append: TestAppend | ReturnedEdit | undefined;
      if (quality) {
        if (!this.qualityAdmission)
          throw new Error('Quality admission is unavailable.');
        const admitted = this.qualityAdmission(task, quality);
        if (typeof admitted === 'number') verificationLimit = admitted;
        if (admitted instanceof ReturnVerification) returned = admitted;
        if (admitted instanceof TestAppend || admitted instanceof ReturnedEdit)
          append = admitted;
      }
      if (
        task.deps.some(
          id =>
            this.getTask(id)?.status !== 'completed' ||
            this.getTaskQuality(id)?.stage === 'system',
        )
      )
        throw new Error(`Task ${task.id} has incomplete dependencies.`);
      const previous = this.getLatestDispatchForTask(task.id);
      const reset =
        previous?.status === 'circuit_broken' &&
        this.lastBreakerReset(task.id) === previous.attemptNumber;
      const retry =
        params.retryFailed &&
        task.status === 'failed' &&
        previous?.completedAt &&
        (reset ||
          previous.status === 'failed' ||
          (quality && previous.status === 'completed'));
      const repair =
        quality?.stage === 'coding' &&
        task.status === 'completed' &&
        previous?.status === 'completed' &&
        previous.id === params.repairCompletedDispatch &&
        previous.worktreePath === params.worktreePath;
      if (
        (previous?.status === 'circuit_broken' && !reset) ||
        (task.status !== 'ready' && !retry && !repair)
      ) {
        throw new Error(
          `Task ${params.taskId} cannot be dispatched from status "${task.status}" (must be "ready").`,
        );
      }
      const attemptNumber = (previous?.attemptNumber ?? 0) + 1;
      if (
        params.frozenCard &&
        (quality?.stage !== 'coding' ||
          quality.workflowId !== params.frozenCard.workflow)
      )
        throw Error('Frozen workflow mismatch');
      const priorFailures =
        previous?.status === 'failed' ? previous.failureCount : 0;

      const dispatchId = makeId('dsp');
      const dispatchCapability = randomBytes(24).toString('hex');
      const capabilityHash = sha256Hex(dispatchCapability);
      const ts = nowIso();
      const initialDispatchStatus: OrchDispatchStatus = params.immediateStart
        ? 'dispatched'
        : 'pending';

      const handoffPlan = params.appThreadId
        ? this.prepareProviderHandoff({
            appThreadId: params.appThreadId,
            targetProvider: params.providerKey,
          })
        : null;

      const preamble = buildDispatchPreamble({
        runId: params.runId,
        taskId: params.taskId,
        dispatchId,
        dispatchCapability,
        taskSpec: task.spec,
        coordinatorHandle: run.coordinatorHandle,
        workerHandle: params.assigneeHandle,
        cliCommand: this.cliCommand,
        handoffDelta: handoffPlan?.promptDeltaText,
      });

      // Revoke any earlier non-revoked dispatch capabilities for this task.
      this.db
        .prepare(
          `UPDATE orch_dispatches
           SET capability_revoked_at = COALESCE(capability_revoked_at, ?)
           WHERE task_id = ?`,
        )
        .run(ts, params.taskId);

      this.db
        .prepare(
          `INSERT INTO orch_dispatches
            (id, run_id, task_id, creator_dispatch_id, retry_of_dispatch_id,
             execution_group_id, group_seq, follow_up_of_dispatch_id,
             attempt_number, provider_key, assignee_handle, worktree_path,
             capability_hash, capability_revoked_at, status, failure_count, last_failure,
             dispatched_at, last_heartbeat_at, completed_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, NULL, NULL, ?)`,
        )
        .run(
          dispatchId,
          params.runId,
          params.taskId,
          params.creatorDispatchId ?? null,
          previous?.id ?? null,
          params.executionGroupId ?? null,
          params.groupSeq ?? null,
          params.followUpOfDispatchId ?? null,
          attemptNumber,
          params.providerKey,
          params.assigneeHandle,
          params.worktreePath ?? null,
          capabilityHash,
          initialDispatchStatus,
          priorFailures,
          params.immediateStart ? ts : null,
          ts,
        );

      if (quality?.stage === 'coding')
        reserveCoding(
          this.db,
          task.id,
          dispatchId,
          attemptNumber,
          params.frozenCard,
          append,
        );
      else if (quality)
        reserveVerification(
          this.db,
          run.sessionId,
          task.id,
          dispatchId,
          attemptNumber,
          quality,
          verificationLimit,
          returned,
        );
      this.db
        .prepare(
          "UPDATE orch_tasks SET status = 'dispatched', completed_at=NULL,result_json=NULL, assigned_provider = ? WHERE id = ?",
        )
        .run(params.providerKey, params.taskId);

      // Record dispatch event in mailbox for full auditability.
      this.db
        .prepare(
          `INSERT INTO orch_messages
            (id, run_id, from_handle, to_handle, type, priority, subject, body, thread_id, payload_json, read, delivered_at, created_at)
           VALUES (?, ?, ?, ?, 'dispatch', 'normal', ?, ?, ?, ?, 0, NULL, ?)`,
        )
        .run(
          makeId('msg'),
          params.runId,
          run.coordinatorHandle,
          params.assigneeHandle,
          `Dispatched task ${task.title} (attempt #${attemptNumber})`,
          preamble,
          params.appThreadId ?? null,
          JSON.stringify({
            taskId: params.taskId,
            dispatchId,
            retryOfDispatchId: previous?.id ?? null,
            executionGroupId: params.executionGroupId ?? null,
            groupSeq: params.groupSeq ?? null,
            followUpOfDispatchId: params.followUpOfDispatchId ?? null,
            attemptNumber,
            providerKey: params.providerKey,
          }),
          ts,
        );

      let outboxEffectId: string | null = null;
      const shouldEnqueue =
        (params.enqueueOutbox ?? !params.immediateStart) &&
        this.effectsOutboxAvailable();
      if (shouldEnqueue) {
        outboxEffectId = makeId('eff');
        const outboxPayload: OrchDispatchOutboxPayload = {
          runId: params.runId,
          taskId: params.taskId,
          dispatchId,
          providerKey: params.providerKey,
          assigneeHandle: params.assigneeHandle,
          worktreePath: params.worktreePath ?? null,
          preamble,
          appThreadId: params.appThreadId ?? null,
          executionGroupId: params.executionGroupId ?? null,
          groupSeq: params.groupSeq ?? null,
          followUpOfDispatchId: params.followUpOfDispatchId ?? null,
        };
        this.db
          .prepare(
            `INSERT INTO effects_outbox
              (id, kind, dedupe_key, payload_json, status, lease_token, leased_until, payload_version, max_attempts, attempts, next_due_at, last_error, created_at)
             VALUES (?, 'orch.dispatch_worker', ?, ?, 'pending', NULL, NULL, 1, 5, 0, ?, '', ?)`,
          )
          .run(
            outboxEffectId,
            `orch.dispatch_worker:${dispatchId}`,
            JSON.stringify(outboxPayload),
            ts,
            ts,
          );
        outboxEnqueued = true;
      }

      return {
        dispatch: this.getDispatch(dispatchId)!,
        dispatchCapability,
        preamble,
        outboxEffectId,
      };
    });

    if (outboxEnqueued && this.onOutboxEnqueued) {
      queueMicrotask(this.onOutboxEnqueued);
    }
    return result;
  }

  markDispatchStarted(dispatchId: string): OrchDispatchRecord | null {
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE orch_dispatches
         SET status = 'dispatched', dispatched_at = COALESCE(dispatched_at, ?)
         WHERE id = ? AND status = 'pending'`,
      )
      .run(ts, dispatchId);
    return this.getDispatch(dispatchId);
  }

  getDispatch(dispatchId: string): OrchDispatchRecord | null {
    const row = this.db
      .prepare('SELECT * FROM orch_dispatches WHERE id = ?')
      .get(dispatchId) as Record<string, unknown> | undefined;
    return row ? mapDispatch(row) : null;
  }

  getActiveWorkerDispatch(
    runId: string,
    dispatchId: string,
    capability: string,
  ): OrchDispatchRecord | null {
    const dispatch = this.getDispatch(dispatchId);
    return dispatch?.runId === runId &&
      dispatch.status === 'dispatched' &&
      dispatch.capabilityHash &&
      !dispatch.capabilityRevokedAt &&
      capabilityMatches(dispatch.capabilityHash, capability) &&
      this.getLatestDispatchForTask(dispatch.taskId)?.id === dispatch.id
      ? dispatch
      : null;
  }

  getLatestDispatchForTask(taskId: string): OrchDispatchRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM orch_dispatches WHERE task_id = ? ORDER BY attempt_number DESC, rowid DESC LIMIT 1',
      )
      .get(taskId) as Record<string, unknown> | undefined;
    return row ? mapDispatch(row) : null;
  }

  listDispatches(runId: string): OrchDispatchRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM orch_dispatches WHERE run_id = ? ORDER BY created_at ASC, rowid ASC',
      )
      .all(runId) as Record<string, unknown>[];
    return rows.map(mapDispatch);
  }

  listDispatchesByExecutionGroup(
    executionGroupId: string,
  ): OrchDispatchRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM orch_dispatches WHERE execution_group_id = ? ORDER BY COALESCE(group_seq, 2147483647) ASC, created_at ASC, rowid ASC',
      )
      .all(executionGroupId) as Record<string, unknown>[];
    return rows.map(mapDispatch);
  }

  // ── Execution Groups (Decoupled Task Cards on Persistent Worker) ─────────────

  createExecutionGroup(params: {
    readonly id?: string;
    readonly runId: string;
    readonly workflowId?: string | null;
    readonly ownerBotId: string;
    readonly threadId?: string | null;
    readonly worktreePath?: string | null;
    readonly taskIds: readonly string[];
    readonly currentIndex?: number;
    readonly status?: ExecutionGroupStatus;
    readonly baselineCommitSha?: string | null;
    readonly cardStates?: readonly ExecutionGroupCardState[];
  }): OrchExecutionGroupRecord {
    const id = params.id?.trim() || makeId('eg');
    const ts = nowIso();
    const taskIds = [...params.taskIds];
    const currentIndex = Math.max(
      0,
      Math.min(params.currentIndex ?? 0, taskIds.length),
    );
    const status: ExecutionGroupStatus = params.status ?? 'pending';
    const cardStates: ExecutionGroupCardState[] =
      params.cardStates && params.cardStates.length > 0
        ? params.cardStates.map(c => ({...c}))
        : taskIds.map((taskId, idx) => ({
            taskId,
            groupSeq: idx + 1,
            dispatchId: null,
            checkpointId: null,
            commitSha: null,
            status: idx < currentIndex ? 'completed' : 'pending',
            error: null,
          }));
    this.db
      .prepare(
        `INSERT INTO orch_execution_groups
          (id, run_id, workflow_id, owner_bot_id, thread_id, worktree_path,
           task_ids_json, current_index, status, baseline_commit_sha, card_states_json,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        params.runId,
        params.workflowId ?? null,
        params.ownerBotId,
        params.threadId ?? null,
        params.worktreePath ?? null,
        JSON.stringify(taskIds),
        currentIndex,
        status,
        params.baselineCommitSha ?? null,
        JSON.stringify(cardStates),
        ts,
        ts,
      );
    return this.getExecutionGroup(id)!;
  }

  getExecutionGroup(groupId: string): OrchExecutionGroupRecord | null {
    const row = this.db
      .prepare('SELECT * FROM orch_execution_groups WHERE id = ?')
      .get(groupId) as Record<string, unknown> | undefined;
    return row ? mapExecutionGroup(row) : null;
  }

  listExecutionGroups(runId: string): OrchExecutionGroupRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM orch_execution_groups WHERE run_id = ? ORDER BY created_at ASC, rowid ASC',
      )
      .all(runId) as Record<string, unknown>[];
    return rows.map(mapExecutionGroup);
  }

  findExecutionGroupByThread(
    threadId: string,
  ): OrchExecutionGroupRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM orch_execution_groups WHERE thread_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1',
      )
      .get(threadId) as Record<string, unknown> | undefined;
    return row ? mapExecutionGroup(row) : null;
  }

  updateExecutionGroup(
    groupId: string,
    patch: {
      readonly threadId?: string | null;
      readonly worktreePath?: string | null;
      readonly currentIndex?: number;
      readonly status?: ExecutionGroupStatus;
      readonly baselineCommitSha?: string | null;
      readonly cardStates?: readonly ExecutionGroupCardState[];
    },
  ): OrchExecutionGroupRecord | null {
    return this.withImmediateTxn(() => {
      const existing = this.getExecutionGroup(groupId);
      if (!existing) return null;
      const nextThreadId =
        patch.threadId !== undefined ? patch.threadId : existing.threadId;
      const nextWorktreePath =
        patch.worktreePath !== undefined
          ? patch.worktreePath
          : existing.worktreePath;
      const nextIndex =
        patch.currentIndex !== undefined
          ? Math.max(0, Math.min(patch.currentIndex, existing.taskIds.length))
          : existing.currentIndex;
      const nextStatus = patch.status ?? existing.status;
      const nextBaseline =
        patch.baselineCommitSha !== undefined
          ? patch.baselineCommitSha
          : existing.baselineCommitSha;
      const nextCardStates = patch.cardStates ?? existing.cardStates;
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE orch_execution_groups
             SET thread_id = ?,
                 worktree_path = ?,
                 current_index = ?,
                 status = ?,
                 baseline_commit_sha = ?,
                 card_states_json = ?,
                 updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextThreadId,
          nextWorktreePath,
          nextIndex,
          nextStatus,
          nextBaseline,
          JSON.stringify(nextCardStates),
          ts,
          groupId,
        );
      return this.getExecutionGroup(groupId);
    });
  }

  /**
   * Re-opens a task whose active dispatch was suspended on a worker escalation,
   * revoking the paused dispatch without incrementing failure_count / circuit breaker
   * so the ExecutionGroup can cleanly resume the exact same task after resolution.
   */
  reopenSuspendedTaskForResume(
    taskId: string,
    suspendedDispatchId: string,
  ): boolean {
    return this.withImmediateTxn(() => {
      const task = this.getTask(taskId);
      const dispatch = this.getDispatch(suspendedDispatchId);
      if (
        !task ||
        !dispatch ||
        dispatch.taskId !== task.id ||
        (dispatch.status !== 'dispatched' && dispatch.status !== 'pending')
      ) {
        return false;
      }
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE orch_dispatches
              SET status='failed',
                  completed_at=COALESCE(completed_at, ?),
                  capability_revoked_at=COALESCE(capability_revoked_at, ?),
                  last_failure=COALESCE(last_failure, 'suspended_escalation_resumed')
            WHERE id=? AND status IN ('pending','dispatched')`,
        )
        .run(ts, ts, suspendedDispatchId);
      this.db
        .prepare(
          `UPDATE orch_tasks
              SET status='ready',
                  completed_at=NULL
            WHERE id=? AND status='dispatched'`,
        )
        .run(taskId);
      return true;
    });
  }

  advanceExecutionGroup(
    groupId: string,
    params: {
      readonly cardState?: ExecutionGroupCardState;
      readonly nextIndex?: number;
      readonly status?: ExecutionGroupStatus;
    } = {},
  ): OrchExecutionGroupRecord | null {
    return this.withImmediateTxn(() => {
      const existing = this.getExecutionGroup(groupId);
      if (!existing) return null;
      const nextCards = existing.cardStates.map(card =>
        params.cardState && card.taskId === params.cardState.taskId
          ? {...params.cardState}
          : {...card},
      );
      const nextIndex =
        params.nextIndex !== undefined
          ? Math.max(0, Math.min(params.nextIndex, existing.taskIds.length))
          : Math.min(existing.currentIndex + 1, existing.taskIds.length);
      const nextStatus: ExecutionGroupStatus =
        params.status ??
        (nextIndex >= existing.taskIds.length ? 'completed' : 'running');
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE orch_execution_groups
             SET current_index = ?,
                 status = ?,
                 card_states_json = ?,
                 updated_at = ?
           WHERE id = ?`,
        )
        .run(nextIndex, nextStatus, JSON.stringify(nextCards), ts, groupId);
      return this.getExecutionGroup(groupId);
    });
  }

  recordHeartbeat(params: {
    readonly dispatchId: string;
    readonly at?: string;
    readonly dispatchCapability?: string;
  }): {readonly accepted: boolean; readonly reason?: string} {
    const dispatch = this.getDispatch(params.dispatchId);
    if (!dispatch) {
      return {
        accepted: false,
        reason: `Unknown dispatch ${params.dispatchId}.`,
      };
    }
    if (dispatch.status !== 'dispatched' && dispatch.status !== 'pending') {
      return {
        accepted: false,
        reason: `Heartbeat suppressed for inactive dispatch ${params.dispatchId} (${dispatch.status}).`,
      };
    }
    if (
      !capabilityMatches(dispatch.capabilityHash, params.dispatchCapability)
    ) {
      return {
        accepted: false,
        reason: `Invalid dispatch capability for ${params.dispatchId}.`,
      };
    }
    const latest = this.getLatestDispatchForTask(dispatch.taskId);
    if (latest?.id !== dispatch.id) {
      return {
        accepted: false,
        reason: `Heartbeat rejected for stale dispatch ${params.dispatchId}.`,
      };
    }
    const res = this.db
      .prepare(
        `UPDATE orch_dispatches
         SET last_heartbeat_at = ?, status = 'dispatched', dispatched_at = COALESCE(dispatched_at, ?)
         WHERE id = ? AND status IN ('pending', 'dispatched')`,
      )
      .run(params.at ?? nowIso(), params.at ?? nowIso(), params.dispatchId);
    return {accepted: res.changes === 1};
  }

  getStaleDispatches(
    runId: string,
    thresholdIso: string,
  ): OrchDispatchRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM orch_dispatches
         WHERE run_id = ?
           AND status = 'dispatched'
           AND dispatched_at IS NOT NULL
           AND dispatched_at < ?
           AND (last_heartbeat_at IS NULL OR last_heartbeat_at < ?)`,
      )
      .all(runId, thresholdIso, thresholdIso) as Record<string, unknown>[];
    return rows.map(mapDispatch);
  }

  failDispatch(
    dispatchId: string,
    error: string,
    kind: 'launch' | 'interrupted' = 'launch',
  ): {
    readonly dispatch: OrchDispatchRecord;
    readonly task: OrchTaskRecord;
    readonly circuitBroken: boolean;
  } {
    return this.withImmediateTxn(() => {
      const dispatch = this.getDispatch(dispatchId);
      if (!dispatch) {
        throw new Error(`Unknown dispatch ${dispatchId}.`);
      }
      const task = this.getTask(dispatch.taskId)!;
      if (
        !['pending', 'dispatched'].includes(dispatch.status) ||
        task.status !== 'dispatched' ||
        this.getLatestDispatchForTask(task.id)?.id !== dispatch.id
      )
        return {
          dispatch,
          task,
          circuitBroken: dispatch.status === 'circuit_broken',
        };
      const nextFailureCount =
        kind === 'launch' ? dispatch.failureCount + 1 : 0;
      const circuitBroken = nextFailureCount >= CIRCUIT_BREAKER_LIMIT;
      const nextDispatchStatus: OrchDispatchStatus = circuitBroken
        ? 'circuit_broken'
        : 'failed';
      const nextTaskStatus: OrchTaskStatus = circuitBroken ? 'failed' : 'ready';
      const ts = nowIso();

      this.db
        .prepare(
          `UPDATE orch_dispatches
           SET status = ?,
               failure_count = ?,
               last_failure = ?,
               completed_at = COALESCE(completed_at, ?),
               capability_revoked_at = COALESCE(capability_revoked_at, ?)
           WHERE id = ?`,
        )
        .run(nextDispatchStatus, nextFailureCount, error, ts, ts, dispatchId);

      settleVerification(
        this.db,
        task.id,
        dispatchId,
        kind === 'launch' ? 'infrastructure' : 'diagnosis',
      );
      // Reset to 'ready' (never 'pending') when retryable so it never strands waiting on deps.
      this.db
        .prepare('UPDATE orch_tasks SET status = ? WHERE id = ?')
        .run(nextTaskStatus, dispatch.taskId);

      this.db
        .prepare(
          `UPDATE orch_questions
           SET status = 'closed', closed_at = COALESCE(closed_at, ?)
           WHERE dispatch_id = ? AND status = 'pending'`,
        )
        .run(ts, dispatchId);

      return {
        dispatch: this.getDispatch(dispatchId)!,
        task: this.getTask(dispatch.taskId)!,
        circuitBroken,
      };
    });
  }

  settleWorkerReport(params: {
    readonly taskId: string;
    readonly dispatchId: string;
    readonly outcome: WorkerReportOutcome;
    readonly dispatchCapability?: string;
    readonly result: Record<string, unknown>;
  }): WorkerReportSettlement {
    return this.withImmediateTxn(() => this.settleWorkerReportInTxn(params));
  }

  private settleWorkerReportInTxn(params: {
    readonly taskId: string;
    readonly dispatchId: string;
    readonly outcome: WorkerReportOutcome;
    readonly dispatchCapability?: string;
    readonly result: Record<string, unknown>;
  }): WorkerReportSettlement {
    const task = this.getTask(params.taskId);
    if (!task) {
      return {
        action: 'rejected',
        code: 'unknown_task',
        reason: `Unknown task ${params.taskId}.`,
      };
    }
    const dispatch = this.getDispatch(params.dispatchId);
    if (!dispatch) {
      return {
        action: 'rejected',
        code: 'unknown_dispatch',
        reason: `Unknown dispatch ${params.dispatchId}.`,
      };
    }
    if (dispatch.taskId !== params.taskId) {
      return {
        action: 'rejected',
        code: 'task_dispatch_mismatch',
        reason: `Dispatch ${params.dispatchId} belongs to task ${dispatch.taskId}, not ${params.taskId}.`,
      };
    }
    if (
      !capabilityMatches(dispatch.capabilityHash, params.dispatchCapability)
    ) {
      return {
        action: 'rejected',
        code: 'capability_invalid',
        reason: `Invalid dispatch capability for ${params.dispatchId}.`,
      };
    }

    const expectedDispatchStatus: OrchDispatchStatus =
      params.outcome === 'succeeded' ? 'completed' : 'failed';
    const quality = this.getTaskQuality(task.id);
    const evidence =
      quality && quality.stage !== 'coding'
        ? this.db
            .prepare(
              'SELECT id, decision FROM orch_quality_attempts WHERE dispatch_id=?',
            )
            .get(dispatch.id)
        : undefined;
    const accepted =
      params.outcome === 'succeeded' &&
      (!quality || quality.stage === 'coding' || evidence?.decision === 'PASS');
    const expectedTaskStatus: OrchTaskStatus = accepted
      ? 'completed'
      : 'failed';

    // Idempotent duplicate check before stale/inactive checks.
    if (
      dispatch.status === expectedDispatchStatus &&
      task.status === expectedTaskStatus
    ) {
      return {
        action: 'settled',
        outcome: params.outcome,
        duplicate: true,
        promotedTaskIds: [],
      };
    }

    const latest = this.getLatestDispatchForTask(params.taskId);
    if (latest?.id !== params.dispatchId) {
      return {
        action: 'rejected',
        code: 'stale_dispatch',
        reason: `Dispatch ${params.dispatchId} is stale; current dispatch for task ${params.taskId} is ${latest?.id ?? 'none'}.`,
      };
    }

    if (
      (dispatch.status !== 'dispatched' && dispatch.status !== 'pending') ||
      task.status !== 'dispatched'
    ) {
      return {
        action: 'rejected',
        code: 'inactive_dispatch',
        reason: `Dispatch ${params.dispatchId} (${dispatch.status}) or task ${params.taskId} (${task.status}) is already settled.`,
      };
    }

    const ts = nowIso();
    const resultJson = JSON.stringify({
      ...params.result,
      ...(quality && quality.stage !== 'coding'
        ? {
            qualityDecision: evidence?.decision ?? 'NOT_RUN',
            evidenceId: evidence?.id ?? null,
          }
        : {}),
    });

    this.db.exec('SAVEPOINT settle_worker_report');
    const dispatchUpdate = this.db
      .prepare(
        `UPDATE orch_dispatches
         SET status = ?, failure_count=0,
             completed_at = ?,
             last_failure = CASE WHEN ? = 'failed' THEN ? ELSE last_failure END,
             capability_revoked_at = COALESCE(capability_revoked_at, ?)
         WHERE id = ? AND status IN ('pending', 'dispatched')`,
      )
      .run(
        expectedDispatchStatus,
        ts,
        expectedDispatchStatus,
        resultJson,
        ts,
        params.dispatchId,
      );
    const taskUpdate = this.db
      .prepare(
        `UPDATE orch_tasks
         SET status = ?, result_json = ?, completed_at = ?
         WHERE id = ? AND status = 'dispatched'`,
      )
      .run(expectedTaskStatus, resultJson, ts, params.taskId);

    if (dispatchUpdate.changes !== 1 || taskUpdate.changes !== 1) {
      this.db.exec('ROLLBACK TO settle_worker_report');
      this.db.exec('RELEASE settle_worker_report');
      return {
        action: 'rejected',
        code: 'inactive_dispatch',
        reason: `Concurrent settlement raced dispatch ${params.dispatchId}.`,
      };
    }

    this.db
      .prepare(
        `UPDATE orch_questions
         SET status = 'closed', closed_at = COALESCE(closed_at, ?)
         WHERE dispatch_id = ? AND status = 'pending'`,
      )
      .run(ts, params.dispatchId);

    if (quality && quality.stage !== 'coding' && !evidence)
      settleVerification(
        this.db,
        task.id,
        params.dispatchId,
        quality.stage === 'review' ? 'protocol' : 'diagnosis',
      );
    const promotedTaskIds = accepted
      ? this.promoteReadyTasksInTxn(task.runId)
      : [];
    this.db.exec('RELEASE settle_worker_report');

    return {
      action: 'settled',
      outcome: params.outcome,
      duplicate: false,
      promotedTaskIds,
    };
  }

  // ── Persistent SQLite Actor Mailbox ──────────────────────────────────────────

  resolveReportMailbox(runId: string, dispatchId?: string | null): string {
    const run = this.getRun(runId);
    if (!run) throw new Error(`Unknown orchestration run ${runId}.`);
    if (dispatchId) {
      const dispatch = this.getDispatch(dispatchId);
      if (dispatch?.creatorDispatchId) {
        const creator = this.getDispatch(dispatch.creatorDispatchId);
        if (
          creator &&
          creator.runId === runId &&
          (creator.status === 'pending' || creator.status === 'dispatched')
        ) {
          return `dispatch:${creator.id}`;
        }
      }
    }
    return run.coordinatorHandle;
  }

  sendMessage(params: {
    readonly runId: string;
    readonly fromHandle: string;
    readonly toHandle?: string;
    readonly type: OrchMessageType;
    readonly priority?: OrchMessagePriority;
    readonly subject: string;
    readonly body?: string;
    readonly threadId?: string | null;
    readonly payload?: Record<string, unknown> | null;
    readonly dispatchCapability?: string;
  }): {
    readonly message: OrchMessageRecord;
    readonly settlement?: WorkerReportSettlement;
    readonly heartbeatAccepted?: boolean;
  } {
    const result = this.withImmediateTxn(() => {
      const run = this.getRun(params.runId);
      if (!run) throw new Error(`Unknown orchestration run ${params.runId}.`);
      const id = makeId('msg');
      const ts = nowIso();
      const payload = params.payload ?? null;
      const reportDispatchId =
        typeof payload?.dispatchId === 'string' ? payload.dispatchId : null;
      const toHandle =
        params.toHandle?.trim() ||
        (params.type === 'worker_done' ||
        params.type === 'escalation' ||
        params.type === 'heartbeat' ||
        params.type === 'status'
          ? this.resolveReportMailbox(params.runId, reportDispatchId)
          : run.coordinatorHandle);

      this.db
        .prepare(
          `INSERT INTO orch_messages
            (id, run_id, from_handle, to_handle, type, priority, subject, body, thread_id, payload_json, read, delivered_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)`,
        )
        .run(
          id,
          params.runId,
          params.fromHandle,
          toHandle,
          params.type,
          params.priority ?? 'normal',
          params.subject,
          params.body ?? '',
          params.threadId ?? null,
          payload ? JSON.stringify(payload) : null,
          ts,
        );

      const message = this.getMessageById(id)!;

      if (params.type === 'worker_done' && payload) {
        const taskId = typeof payload.taskId === 'string' ? payload.taskId : '';
        const dispatchId =
          typeof payload.dispatchId === 'string' ? payload.dispatchId : '';
        const outcome: WorkerReportOutcome =
          payload.outcome === 'succeeded' ? 'succeeded' : 'failed';
        if (this.getDispatch(dispatchId)?.runId !== run.id)
          throw new Error('Worker report does not belong to this run.');
        const receipt = buildStructuredWorkerReceipt({
          status: outcome,
          taskId,
          dispatchId,
          filesTouched: Array.isArray(payload.filesModified)
            ? payload.filesModified.filter(
                (item): item is string => typeof item === 'string',
              )
            : [],
          commitSha:
            typeof payload.commitSha === 'string' ? payload.commitSha : null,
          verifiedCommands: Array.isArray(payload.verifiedCommands)
            ? payload.verifiedCommands.filter(
                (item): item is string => typeof item === 'string',
              )
            : [],
          artifactPaths: Array.isArray(payload.artifactPaths)
            ? payload.artifactPaths.filter(
                (item): item is string => typeof item === 'string',
              )
            : [],
          body: params.body ?? '',
          spilloverPath:
            typeof payload.reportPath === 'string' ? payload.reportPath : null,
        });
        const settlement = this.settleWorkerReportInTxn({
          taskId,
          dispatchId,
          outcome,
          dispatchCapability: params.dispatchCapability,
          result: {
            messageId: id,
            reportedBy: params.fromHandle,
            subject: params.subject,
            body: params.body ?? '',
            outcome,
            ...(outcome === 'failed' && payload.supervisionAudit
              ? {supervisionAudit: payload.supervisionAudit}
              : {}),
            filesModified: receipt.header.filesTouched,
            reportPath: receipt.spilloverPath,
            receipt,
            completedAt: ts,
          },
        });
        return {message, settlement};
      }

      if (params.type === 'heartbeat' && payload) {
        const dispatchId =
          typeof payload.dispatchId === 'string' ? payload.dispatchId : '';
        const hb = this.recordHeartbeat({
          dispatchId,
          at: ts,
          dispatchCapability: params.dispatchCapability,
        });
        return {message, heartbeatAccepted: hb.accepted};
      }

      return {message};
    });
    if (result.settlement?.action === 'settled')
      this.onWorkerReport?.(params.runId);
    this.emitMailIfWaking(result.message);
    return result;
  }

  getMessageById(messageId: string): OrchMessageRecord | null {
    const row = this.db
      .prepare('SELECT * FROM orch_messages WHERE id = ?')
      .get(messageId) as Record<string, unknown> | undefined;
    return row ? mapMessage(row) : null;
  }

  peekInbox(params: {
    readonly runId: string;
    readonly toHandle?: string;
    readonly unreadOnly?: boolean;
    readonly types?: readonly OrchMessageType[];
    readonly limit?: number;
  }): OrchMessageRecord[] {
    const run = this.getRun(params.runId);
    if (!run) return [];
    const target = params.toHandle?.trim() || run.coordinatorHandle;
    const limit = Math.max(1, Math.min(200, params.limit ?? 50));
    const clauses = ['run_id = ?', 'to_handle = ?'];
    const args: Array<string | number> = [params.runId, target];
    if (params.unreadOnly ?? true) {
      clauses.push('read = 0');
    }
    if (params.types && params.types.length > 0) {
      clauses.push(`type IN (${params.types.map(() => '?').join(',')})`);
      args.push(...params.types);
    }
    args.push(limit);
    const rows = this.db
      .prepare(
        `SELECT * FROM orch_messages WHERE ${clauses.join(' AND ')} ORDER BY sequence ASC LIMIT ?`,
      )
      .all(...args) as Record<string, unknown>[];
    return rows.map(mapMessage);
  }

  claimDelivery(params: {
    readonly runId: string;
    readonly limit?: number;
    readonly takerKey?: string;
  }): OrchDeliveryRecord | null {
    return this.withImmediateTxn(() => {
      const run = this.getRun(params.runId);
      if (!run) throw new Error(`Unknown orchestration run ${params.runId}.`);

      const existing = this.db
        .prepare(
          "SELECT * FROM orch_deliveries WHERE run_id = ? AND status = 'outstanding' LIMIT 1",
        )
        .get(params.runId) as Record<string, unknown> | undefined;

      if (existing) {
        if (Number(existing.consumer_generation) !== run.consumerGeneration) {
          this.db
            .prepare(
              "UPDATE orch_deliveries SET status = 'fenced' WHERE id = ?",
            )
            .run(String(existing.id));
        } else {
          const messageIds = parseJsonArray(existing.message_ids_json);
          const messages = messageIds
            .map(mid => this.getMessageById(mid))
            .filter((m): m is OrchMessageRecord => m !== null);
          return {
            id: String(existing.id),
            runId: String(existing.run_id),
            consumerGeneration: Number(existing.consumer_generation),
            messageIds,
            messages,
            status: String(existing.status) as OrchDeliveryStatus,
            createdAt: String(existing.created_at),
            acknowledgedAt: existing.acknowledged_at
              ? String(existing.acknowledged_at)
              : null,
          };
        }
      }

      const unread = this.peekInbox({
        runId: params.runId,
        toHandle: run.coordinatorHandle,
        unreadOnly: true,
        limit: params.limit ?? 50,
      });
      if (unread.length === 0) return null;

      const deliveryId = makeId('dlv');
      const ts = nowIso();
      const messageIds = unread.map(m => m.id);
      this.db
        .prepare(
          `INSERT INTO orch_deliveries
            (id, run_id, consumer_generation, message_ids_json, status, created_at, acknowledged_at)
           VALUES (?, ?, ?, ?, 'outstanding', ?, NULL)`,
        )
        .run(
          deliveryId,
          params.runId,
          run.consumerGeneration,
          JSON.stringify(messageIds),
          ts,
        );

      // Atomically stamp taken_by on unread questions claimed in this batch (Orca mail-taker invariant).
      const taker =
        params.takerKey?.trim() || `handle:${run.coordinatorHandle}`;
      const stampStmt = this.db.prepare(
        `UPDATE orch_questions
         SET taken_by = ?
         WHERE taken_by IS NULL AND status = 'pending' AND message_id = ?`,
      );
      for (const mid of messageIds) {
        stampStmt.run(taker, mid);
      }

      return {
        id: deliveryId,
        runId: params.runId,
        consumerGeneration: run.consumerGeneration,
        messageIds,
        messages: unread,
        status: 'outstanding',
        createdAt: ts,
        acknowledgedAt: null,
      };
    });
  }

  ackDelivery(params: {
    readonly deliveryId: string;
    readonly consumerGeneration?: number;
  }): {
    readonly acknowledged: boolean;
    readonly reason?: string;
    readonly messageCount: number;
  } {
    return this.withImmediateTxn(() => {
      const row = this.db
        .prepare('SELECT * FROM orch_deliveries WHERE id = ?')
        .get(params.deliveryId) as Record<string, unknown> | undefined;
      if (!row) {
        return {
          acknowledged: false,
          reason: `Unknown delivery ${params.deliveryId}.`,
          messageCount: 0,
        };
      }
      if (row.status === 'acknowledged') {
        return {
          acknowledged: true,
          messageCount: parseJsonArray(row.message_ids_json).length,
        };
      }
      if (row.status === 'fenced') {
        return {
          acknowledged: false,
          reason: `Delivery ${params.deliveryId} was fenced by a coordinator takeover.`,
          messageCount: 0,
        };
      }
      const run = this.getRun(String(row.run_id));
      const expectedGen = Number(row.consumer_generation);
      if (
        (params.consumerGeneration !== undefined &&
          params.consumerGeneration !== expectedGen) ||
        (run && run.consumerGeneration !== expectedGen)
      ) {
        return {
          acknowledged: false,
          reason: `Consumer generation mismatch for delivery ${params.deliveryId}.`,
          messageCount: 0,
        };
      }

      const ts = nowIso();
      const messageIds = parseJsonArray(row.message_ids_json);
      this.db
        .prepare(
          "UPDATE orch_deliveries SET status = 'acknowledged', acknowledged_at = ? WHERE id = ?",
        )
        .run(ts, params.deliveryId);
      const markRead = this.db.prepare(
        'UPDATE orch_messages SET read = 1, delivered_at = COALESCE(delivered_at, ?) WHERE id = ?',
      );
      for (const mid of messageIds) {
        markRead.run(ts, mid);
      }
      return {acknowledged: true, messageCount: messageIds.length};
    });
  }

  // ── Blocking Ask / Resume / Reply ────────────────────────────────────────────

  askQuestion(params: {
    readonly runId: string;
    readonly dispatchId: string;
    readonly askerHandle: string;
    readonly question: string;
    readonly options?: readonly string[];
    readonly contextSummary?: string | null;
    readonly recommendedDefault?: string | null;
  }): OrchQuestionRecord {
    const out = this.withImmediateTxn(() => {
      const run = this.getRun(params.runId);
      if (!run) throw new Error(`Unknown orchestration run ${params.runId}.`);
      const dispatch = this.getDispatch(params.dispatchId);
      if (!dispatch || dispatch.runId !== params.runId) {
        throw new Error(
          `Unknown dispatch ${params.dispatchId} for run ${params.runId}.`,
        );
      }
      const messageId = makeId('msg');
      const ts = nowIso();
      const options = [...(params.options ?? [])];

      this.db
        .prepare(
          `INSERT INTO orch_messages
            (id, run_id, from_handle, to_handle, type, priority, subject, body, thread_id, payload_json, read, delivered_at, created_at)
           VALUES (?, ?, ?, ?, 'question', 'high', ?, ?, ?, ?, 0, NULL, ?)`,
        )
        .run(
          messageId,
          params.runId,
          params.askerHandle,
          run.coordinatorHandle,
          `Question from ${params.askerHandle}`,
          params.question,
          messageId,
          JSON.stringify({
            dispatchId: params.dispatchId,
            taskId: dispatch.taskId,
            options,
            contextSummary: params.contextSummary ?? null,
            recommendedDefault: params.recommendedDefault ?? null,
          }),
          ts,
        );

      this.db
        .prepare(
          `INSERT INTO orch_questions
            (message_id, run_id, dispatch_id, asker_handle, question, options_json, status,
             taken_by, context_summary, recommended_default,
             answer_message_id, answer_body, answered_by_generation, created_at, answered_at, closed_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL, NULL, NULL, ?, NULL, NULL)`,
        )
        .run(
          messageId,
          params.runId,
          params.dispatchId,
          params.askerHandle,
          params.question,
          JSON.stringify(options),
          params.contextSummary ?? null,
          params.recommendedDefault ?? null,
          ts,
        );

      return {
        question: this.getQuestion(messageId)!,
        message: this.getMessageById(messageId)!,
      };
    });
    this.emitMailIfWaking(out.message, true);
    return out.question;
  }

  getQuestion(messageId: string): OrchQuestionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM orch_questions WHERE message_id = ?')
      .get(messageId) as Record<string, unknown> | undefined;
    return row ? mapQuestion(row) : null;
  }

  listPendingQuestions(runId: string): OrchQuestionRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM orch_questions WHERE run_id = ? AND status = 'pending' ORDER BY created_at ASC",
      )
      .all(runId) as Record<string, unknown>[];
    return rows.map(mapQuestion);
  }

  answerQuestion(params: {
    readonly messageId: string;
    readonly responderHandle: string;
    readonly answerBody: string;
    readonly consumerGeneration?: number;
  }): OrchQuestionRecord {
    const out = this.withImmediateTxn(() => {
      const existing = this.getQuestion(params.messageId);
      if (!existing) {
        throw new Error(`Unknown question ${params.messageId}.`);
      }
      if (existing.status === 'answered') {
        return {answered: existing, answerMsg: null};
      }
      if (existing.status === 'closed') {
        throw new Error(
          `Question ${params.messageId} is already closed and cannot be answered.`,
        );
      }
      const run = this.getRun(existing.runId);
      if (
        run &&
        params.consumerGeneration !== undefined &&
        params.consumerGeneration !== run.consumerGeneration
      ) {
        throw new Error(
          `Consumer generation ${params.consumerGeneration} is stale for run ${run.id} (current ${run.consumerGeneration}).`,
        );
      }

      const answerMessageId = makeId('msg');
      const ts = nowIso();
      this.db
        .prepare(
          `INSERT INTO orch_messages
            (id, run_id, from_handle, to_handle, type, priority, subject, body, thread_id, payload_json, read, delivered_at, created_at)
           VALUES (?, ?, ?, ?, 'status', 'high', ?, ?, ?, ?, 0, NULL, ?)`,
        )
        .run(
          answerMessageId,
          existing.runId,
          params.responderHandle,
          existing.askerHandle,
          `Reply to ${params.messageId}`,
          params.answerBody,
          existing.messageId,
          JSON.stringify({
            inReplyTo: existing.messageId,
            dispatchId: existing.dispatchId,
          }),
          ts,
        );

      this.db
        .prepare(
          `UPDATE orch_questions
           SET status = 'answered',
               taken_by = COALESCE(taken_by, ?),
               answer_message_id = ?,
               answer_body = ?,
               answered_by_generation = ?,
               answered_at = ?
           WHERE message_id = ? AND status = 'pending'`,
        )
        .run(
          `reply:${params.responderHandle}`,
          answerMessageId,
          params.answerBody,
          run?.consumerGeneration ?? 1,
          ts,
          params.messageId,
        );

      const answered = this.getQuestion(params.messageId)!;
      const answerMsg = this.getMessageById(answerMessageId);
      return {answered, answerMsg};
    });
    if (out.answerMsg) {
      this.emitMailIfWaking(out.answerMsg, true);
    }
    return out.answered;
  }

  // ── Idempotent Mail Wake Claims (Orca Parity) ──────────────────────────────

  claimMailWake(params: {
    readonly targetKey: string;
    readonly runId: string;
    readonly wakeId?: string;
    readonly startedAt?: number;
  }): {readonly claimed: boolean; readonly wakeId: string} {
    const wakeId = params.wakeId ?? makeId('wake');
    const startedAt = params.startedAt ?? Date.now();
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO orch_mail_wake_attempts
          (target_key, wake_id, run_id, started_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(params.targetKey, wakeId, params.runId, startedAt);
    return {claimed: res.changes === 1, wakeId};
  }

  settleMailWake(targetKey: string, wakeId: string): boolean {
    const res = this.db
      .prepare(
        'DELETE FROM orch_mail_wake_attempts WHERE target_key = ? AND wake_id = ?',
      )
      .run(targetKey, wakeId);
    return res.changes === 1;
  }

  listActiveMailWakes(): MailWakeAttemptRecord[] {
    const rows = this.db
      .prepare(
        'SELECT target_key, wake_id, run_id, started_at FROM orch_mail_wake_attempts ORDER BY started_at ASC',
      )
      .all() as Record<string, unknown>[];
    return rows.map(row => ({
      targetKey: String(row.target_key),
      wakeId: String(row.wake_id),
      runId: String(row.run_id),
      startedAt: Number(row.started_at),
    }));
  }

  // ── Coordinator Home-Chat Handover (Orca botMailSession parity) ────────────

  handOverCoordinatorRuns(params: {
    readonly fromHandle: string;
    readonly toHandle: string;
    readonly toBotId?: string;
  }): {
    readonly transferredRunIds: readonly string[];
    readonly reroutedMessages: number;
    readonly fencedDeliveries: number;
  } {
    return this.withImmediateTxn(() => {
      const ts = nowIso();
      const runs = this.db
        .prepare(
          "SELECT id FROM orch_runs WHERE coordinator_handle = ? AND status IN ('active', 'paused')",
        )
        .all(params.fromHandle) as Array<{id: string}>;
      const runIds = runs.map(r => r.id);
      if (runIds.length === 0) {
        return {
          transferredRunIds: [],
          reroutedMessages: 0,
          fencedDeliveries: 0,
        };
      }
      let reroutedMessages = 0;
      let fencedDeliveries = 0;
      for (const runId of runIds) {
        if (params.toBotId) {
          this.db
            .prepare(
              `UPDATE orch_runs
               SET coordinator_handle = ?, coordinator_bot_id = ?, consumer_generation = consumer_generation + 1, updated_at = ?
               WHERE id = ?`,
            )
            .run(params.toHandle, params.toBotId, ts, runId);
        } else {
          this.db
            .prepare(
              `UPDATE orch_runs
               SET coordinator_handle = ?, consumer_generation = consumer_generation + 1, updated_at = ?
               WHERE id = ?`,
            )
            .run(params.toHandle, ts, runId);
        }
        const fenceRes = this.db
          .prepare(
            "UPDATE orch_deliveries SET status = 'fenced' WHERE run_id = ? AND status = 'outstanding'",
          )
          .run(runId);
        fencedDeliveries += Number(fenceRes.changes);
        const msgRes = this.db
          .prepare(
            'UPDATE orch_messages SET to_handle = ? WHERE run_id = ? AND to_handle = ? AND read = 0',
          )
          .run(params.toHandle, runId, params.fromHandle);
        reroutedMessages += Number(msgRes.changes);
      }
      return {
        transferredRunIds: runIds,
        reroutedMessages,
        fencedDeliveries,
      };
    });
  }

  // ── Anti-Factory-Trap: Self-Contained Decision Packets ─────────────────────

  listDecisionPackets(params?: {
    readonly runId?: string;
    readonly staleAfterMs?: number;
    readonly nowMs?: number;
  }): DecisionPacketRecord[] {
    const staleAfterMs = params?.staleAfterMs ?? 24 * 60 * 60 * 1000;
    const nowMs = params?.nowMs ?? Date.now();
    const rows = params?.runId
      ? (this.db
          .prepare(
            "SELECT * FROM orch_questions WHERE run_id = ? AND status = 'pending' ORDER BY created_at ASC",
          )
          .all(params.runId) as Record<string, unknown>[])
      : (this.db
          .prepare(
            "SELECT * FROM orch_questions WHERE status = 'pending' ORDER BY created_at ASC LIMIT 50",
          )
          .all() as Record<string, unknown>[]);
    return rows.map(row => {
      const q = mapQuestion(row);
      const createdMs = Date.parse(q.createdAt);
      const ageMs = Number.isFinite(createdMs)
        ? Math.max(0, nowMs - createdMs)
        : 0;
      const run = this.getRun(q.runId);
      const fallbackContext = run
        ? `Run "${run.objective}" (dispatch ${q.dispatchId})`
        : `Dispatch ${q.dispatchId}`;
      return {
        messageId: q.messageId,
        runId: q.runId,
        dispatchId: q.dispatchId,
        askerHandle: q.askerHandle,
        question: q.question,
        contextSummary: q.contextSummary?.trim() || fallbackContext,
        options: q.options,
        recommendedDefault: q.recommendedDefault ?? q.options[0] ?? null,
        takenBy: q.takenBy ?? null,
        ageMs,
        stale: ageMs >= staleAfterMs,
        createdAt: q.createdAt,
      };
    });
  }

  // ── History Search for Resume ──────────────────────────────────────────────

  searchOrchestrationHistory(params: {
    readonly query: string;
    readonly sessionId?: string;
    readonly limit?: number;
  }): OrchestrationHistoryHit[] {
    const q = params.query.trim().toLowerCase();
    const like = `%${q}%`;
    const limit = Math.max(1, Math.min(50, params.limit ?? 20));
    const hits: OrchestrationHistoryHit[] = [];

    const runRows = params.sessionId
      ? (this.db
          .prepare(
            `SELECT * FROM orch_runs
             WHERE session_id = ? AND (? = '' OR lower(objective) LIKE ? OR lower(id) LIKE ?)
             ORDER BY updated_at DESC LIMIT ?`,
          )
          .all(params.sessionId, q, like, like, limit) as Record<
          string,
          unknown
        >[])
      : (this.db
          .prepare(
            `SELECT * FROM orch_runs
             WHERE (? = '' OR lower(objective) LIKE ? OR lower(id) LIKE ?)
             ORDER BY updated_at DESC LIMIT ?`,
          )
          .all(q, like, like, limit) as Record<string, unknown>[]);
    for (const r of runRows) {
      hits.push({
        kind: 'run',
        runId: String(r.id),
        sessionId: r.session_id ? String(r.session_id) : null,
        threadId: null,
        refId: String(r.id),
        title: String(r.objective).slice(0, 120),
        snippet: `coordinator=${String(r.coordinator_handle)} gen=${Number(r.consumer_generation)}`,
        status: String(r.status),
        updatedAt: String(r.updated_at),
      });
    }

    const msgRows = this.db
      .prepare(
        `SELECT m.*, r.session_id
         FROM orch_messages m
         JOIN orch_runs r ON r.id = m.run_id
         WHERE (? = '' OR r.session_id = ?)
           AND (? = '' OR lower(m.subject) LIKE ? OR lower(m.body) LIKE ? OR lower(m.from_handle) LIKE ?)
         ORDER BY m.sequence DESC LIMIT ?`,
      )
      .all(
        params.sessionId ?? '',
        params.sessionId ?? '',
        q,
        like,
        like,
        like,
        limit,
      ) as Record<string, unknown>[];
    for (const m of msgRows) {
      hits.push({
        kind: 'message',
        runId: String(m.run_id),
        sessionId: m.session_id ? String(m.session_id) : null,
        threadId: m.thread_id ? String(m.thread_id) : null,
        refId: String(m.id),
        title: `[${String(m.type)}] ${String(m.subject)}`.slice(0, 120),
        snippet: String(m.body ?? '').slice(0, 240),
        status: Number(m.read ?? 0) === 1 ? 'read' : 'unread',
        updatedAt: String(m.created_at),
      });
    }

    return hits
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  }

  // ── Dual-Layer Thread Ledger (AppThread <-> ProviderThread) ──────────────────

  appendAppTurn(params: {
    readonly appThreadId: string;
    readonly role: 'user' | 'assistant' | 'system';
    readonly content: string;
    readonly summary?: string;
    readonly providerKey?: ProviderKey | null;
    readonly botId?: string | null;
    readonly dispatchId?: string | null;
    readonly postId?: string | null;
  }): AppThreadTurnRecord {
    return this.withImmediateTxn(() => {
      const row = this.db
        .prepare(
          'SELECT COALESCE(MAX(turn_seq), 0) AS max_seq FROM orch_app_turns WHERE app_thread_id = ?',
        )
        .get(params.appThreadId) as {max_seq: number};
      const turnSeq = Number(row.max_seq) + 1;
      const ts = nowIso();
      this.db
        .prepare(
          `INSERT INTO orch_app_turns
            (app_thread_id, turn_seq, role, provider_key, bot_id, dispatch_id, post_id, content, summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          params.appThreadId,
          turnSeq,
          params.role,
          params.providerKey ?? null,
          params.botId ?? null,
          params.dispatchId ?? null,
          params.postId ?? null,
          params.content,
          params.summary ?? '',
          ts,
        );
      return this.getAppTurn(params.appThreadId, turnSeq)!;
    });
  }

  getAppTurn(appThreadId: string, turnSeq: number): AppThreadTurnRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM orch_app_turns WHERE app_thread_id = ? AND turn_seq = ?',
      )
      .get(appThreadId, turnSeq) as Record<string, unknown> | undefined;
    return row ? mapAppTurn(row) : null;
  }

  listAppTurns(appThreadId: string, afterTurnSeq = 0): AppThreadTurnRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM orch_app_turns WHERE app_thread_id = ? AND turn_seq > ? ORDER BY turn_seq ASC',
      )
      .all(appThreadId, afterTurnSeq) as Record<string, unknown>[];
    return rows.map(mapAppTurn);
  }

  getProviderThread(
    appThreadId: string,
    providerKey: ProviderKey,
  ): ProviderThreadBinding | null {
    const row = this.db
      .prepare(
        'SELECT * FROM orch_provider_threads WHERE app_thread_id = ? AND provider_key = ?',
      )
      .get(appThreadId, providerKey) as Record<string, unknown> | undefined;
    return row ? mapProviderThread(row) : null;
  }

  listProviderThreads(appThreadId: string): ProviderThreadBinding[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM orch_provider_threads WHERE app_thread_id = ? ORDER BY updated_at DESC',
      )
      .all(appThreadId) as Record<string, unknown>[];
    return rows.map(mapProviderThread);
  }

  prepareProviderHandoff(params: {
    readonly appThreadId: string;
    readonly targetProvider: ProviderKey;
    readonly nowMs?: number;
  }): ContextHandoffPlan {
    const binding = this.getProviderThread(
      params.appThreadId,
      params.targetProvider,
    );
    const lastSyncedTurnSeq = binding?.lastSyncedTurnSeq ?? 0;
    const deltaTurns = this.listAppTurns(params.appThreadId, lastSyncedTurnSeq);
    const latestTurnSeq =
      deltaTurns.length > 0
        ? deltaTurns[deltaTurns.length - 1]!.turnSeq
        : lastSyncedTurnSeq;

    const nowMs = params.nowMs ?? Date.now();
    const ttlMs =
      binding?.promptCacheTtlMs ??
      DEFAULT_PROMPT_CACHE_TTL_MS[params.targetProvider];
    const lastActiveMs = binding ? Date.parse(binding.lastActiveAt) : 0;
    const cacheRemainingMs =
      binding && Number.isFinite(lastActiveMs)
        ? Math.max(0, lastActiveMs + ttlMs - nowMs)
        : 0;
    const cacheWarm = Boolean(binding?.nativeSessionId) && cacheRemainingMs > 0;
    const mode: ContextHandoffPlan['mode'] = binding?.nativeSessionId
      ? cacheWarm
        ? 'reuse_warm'
        : 'reuse_cold'
      : 'bootstrap';

    return {
      appThreadId: params.appThreadId,
      targetProvider: params.targetProvider,
      mode,
      nativeSessionId: binding?.nativeSessionId ?? null,
      resumeCursor: binding?.resumeCursor ?? null,
      lastSyncedTurnSeq,
      latestTurnSeq,
      cacheWarm,
      cacheRemainingMs,
      deltaTurns,
      promptDeltaText: formatHandoffDelta(
        params.appThreadId,
        params.targetProvider,
        lastSyncedTurnSeq,
        deltaTurns,
      ),
    };
  }

  commitProviderTurnSync(params: {
    readonly appThreadId: string;
    readonly providerKey: ProviderKey;
    readonly nativeSessionId: string | null;
    readonly resumeCursor?: unknown;
    readonly syncedThroughTurnSeq: number;
    readonly promptCacheTtlMs?: number;
    readonly activeAt?: string;
  }): ProviderThreadBinding {
    const ts = params.activeAt ?? nowIso();
    const ttlMs =
      params.promptCacheTtlMs ??
      DEFAULT_PROMPT_CACHE_TTL_MS[params.providerKey];
    this.db
      .prepare(
        `INSERT INTO orch_provider_threads
          (app_thread_id, provider_key, native_session_id, resume_cursor_json, last_synced_turn_seq, prompt_cache_ttl_ms, last_active_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(app_thread_id, provider_key) DO UPDATE SET
          native_session_id = COALESCE(excluded.native_session_id, orch_provider_threads.native_session_id),
          resume_cursor_json = COALESCE(excluded.resume_cursor_json, orch_provider_threads.resume_cursor_json),
          last_synced_turn_seq = MAX(orch_provider_threads.last_synced_turn_seq, excluded.last_synced_turn_seq),
          prompt_cache_ttl_ms = excluded.prompt_cache_ttl_ms,
          last_active_at = excluded.last_active_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        params.appThreadId,
        params.providerKey,
        params.nativeSessionId,
        params.resumeCursor === undefined
          ? null
          : JSON.stringify(params.resumeCursor),
        params.syncedThroughTurnSeq,
        ttlMs,
        ts,
        ts,
      );
    return this.getProviderThread(params.appThreadId, params.providerKey)!;
  }

  getDelegationSpans(appThreadId: string): BotDelegationSpan[] {
    const turns = this.listAppTurns(appThreadId, 0).filter(
      turn => turn.providerKey !== null,
    );
    const spans: Array<{
      providerKey: ProviderKey;
      startTurn: number;
      endTurn: number;
      agentLabel: string;
      dispatchIds: string[];
    }> = [];

    let roundIndex = 0;
    for (const turn of turns) {
      const providerKey = turn.providerKey!;
      roundIndex += 1;
      const last = spans[spans.length - 1];
      if (last && last.providerKey === providerKey) {
        last.endTurn = roundIndex;
        if (turn.dispatchId && !last.dispatchIds.includes(turn.dispatchId)) {
          last.dispatchIds.push(turn.dispatchId);
        }
      } else {
        spans.push({
          providerKey,
          startTurn: roundIndex,
          endTurn: roundIndex,
          agentLabel: providerDisplayLabel(providerKey),
          dispatchIds: turn.dispatchId ? [turn.dispatchId] : [],
        });
      }
    }
    return spans;
  }

  getRunSnapshot(runId: string): OrchRunSnapshot | null {
    const run = this.getRun(runId);
    if (!run) return null;
    const tasks = this.listTasks(runId);
    const dispatches = this.listDispatches(runId);
    const pendingQuestions = this.listPendingQuestions(runId);
    const unread = this.peekInbox({
      runId,
      toHandle: run.coordinatorHandle,
      unreadOnly: true,
      limit: 200,
    });
    const appThreadId = run.sessionId ?? run.id;
    const delegationSpans = this.getDelegationSpans(appThreadId);
    return {
      run,
      tasks,
      dispatches,
      pendingQuestions,
      unreadMessageCount: unread.length,
      delegationSpans,
    };
  }
}
