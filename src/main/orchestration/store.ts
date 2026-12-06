import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {buildDispatchPreamble} from './preamble.ts';
import {initOrchestrationSchema} from './schema.ts';
import {
  DEFAULT_PROMPT_CACHE_TTL_MS,
  type AppThreadTurnRecord,
  type BotDelegationSpan,
  type ContextHandoffPlan,
  type OrchDeliveryRecord,
  type OrchDeliveryStatus,
  type OrchDispatchOutboxPayload,
  type OrchDispatchRecord,
  type OrchDispatchStatus,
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
  type WorkerReportOutcome,
  type WorkerReportSettlement,
} from './types.ts';

const CIRCUIT_BREAKER_LIMIT = 3;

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
  readonly cliCommand?: string;
}

export class OrchestrationStore {
  readonly db: DatabaseSync;
  private readonly onWorkerReport?: (runId: string) => void;
  private readonly onOutboxEnqueued?: () => void;
  private readonly cliCommand: string;
  private hasEffectsOutboxTable: boolean | null = null;

  constructor(db: DatabaseSync, options: OrchestrationStoreOptions = {}) {
    this.db = db;
    this.onOutboxEnqueued = options.onOutboxEnqueued;
    this.onWorkerReport = options.onWorkerReport;
    this.cliCommand = options.cliCommand ?? 'harnessless';
    initOrchestrationSchema(this.db);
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
  }): OrchTaskRecord {
    return this.withImmediateTxn(() => {
      const run = this.getRun(params.runId);
      if (!run) throw new Error(`Unknown orchestration run ${params.runId}.`);
      const deps = [...new Set((params.deps ?? []).filter(Boolean))];
      let initialStatus: OrchTaskStatus = 'ready';
      if (deps.length > 0) {
        const allCompleted = deps.every(depId => {
          const dep = this.getTask(depId);
          return dep?.status === 'completed';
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
      return this.getTask(id)!;
    });
  }

  getTask(taskId: string): OrchTaskRecord | null {
    const row = this.db
      .prepare('SELECT * FROM orch_tasks WHERE id = ?')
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
            'SELECT * FROM orch_tasks WHERE run_id = ? AND status = ? ORDER BY rowid ASC',
          )
          .all(runId, status) as Record<string, unknown>[])
      : (this.db
          .prepare(
            'SELECT * FROM orch_tasks WHERE run_id = ? ORDER BY rowid ASC',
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
      if (deps.every(depId => completedIds.has(depId))) {
        const res = updateStmt.run(String(row.id));
        if (res.changes === 1) {
          promoted.push(String(row.id));
        }
      }
    }
    return promoted;
  }

  // ── Transactional Outbox Dispatch & Fencing ──────────────────────────────────

  dispatchTask(params: {
    readonly runId: string;
    readonly taskId: string;
    readonly providerKey: ProviderKey;
    readonly assigneeHandle: string;
    readonly worktreePath?: string | null;
    readonly appThreadId?: string | null;
    readonly immediateStart?: boolean;
    readonly enqueueOutbox?: boolean;
    readonly retryFailed?: boolean;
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
      const previous =
        params.retryFailed && task.status === 'failed'
          ? this.getLatestDispatchForTask(task.id)
          : null;
      if (
        task.status !== 'ready' &&
        !(previous?.status === 'failed' && previous.completedAt)
      ) {
        throw new Error(
          `Task ${params.taskId} cannot be dispatched from status "${task.status}" (must be "ready").`,
        );
      }

      const prevRow = this.db
        .prepare(
          'SELECT COUNT(*) AS cnt, COALESCE(SUM(failure_count), 0) AS fails FROM orch_dispatches WHERE task_id = ?',
        )
        .get(params.taskId) as {cnt: number; fails: number};
      const attemptNumber = Number(prevRow.cnt) + 1;
      const priorFailures = Number(prevRow.fails);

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
            (id, run_id, task_id, attempt_number, provider_key, assignee_handle, worktree_path,
             capability_hash, capability_revoked_at, status, failure_count, last_failure,
             dispatched_at, last_heartbeat_at, completed_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, NULL, NULL, ?)`,
        )
        .run(
          dispatchId,
          params.runId,
          params.taskId,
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

      this.db
        .prepare(
          "UPDATE orch_tasks SET status = 'dispatched', assigned_provider = ? WHERE id = ?",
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
      const nextFailureCount = dispatch.failureCount + 1;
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
    const expectedTaskStatus: OrchTaskStatus =
      params.outcome === 'succeeded' ? 'completed' : 'failed';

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
    const resultJson = JSON.stringify(params.result);

    this.db.exec('SAVEPOINT settle_worker_report');
    const dispatchUpdate = this.db
      .prepare(
        `UPDATE orch_dispatches
         SET status = ?,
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

    const promotedTaskIds =
      params.outcome === 'succeeded'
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
      const toHandle = params.toHandle?.trim() || run.coordinatorHandle;
      const payload = params.payload ?? null;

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
          payload.outcome === 'failed' ? 'failed' : 'succeeded';
        if (this.getDispatch(dispatchId)?.runId !== run.id)
          throw new Error('Worker report does not belong to this run.');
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
            filesModified: Array.isArray(payload.filesModified)
              ? payload.filesModified
              : [],
            reportPath:
              typeof payload.reportPath === 'string'
                ? payload.reportPath
                : null,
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
  }): OrchQuestionRecord {
    return this.withImmediateTxn(() => {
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
          }),
          ts,
        );

      this.db
        .prepare(
          `INSERT INTO orch_questions
            (message_id, run_id, dispatch_id, asker_handle, question, options_json, status,
             answer_message_id, answer_body, answered_by_generation, created_at, answered_at, closed_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?, NULL, NULL)`,
        )
        .run(
          messageId,
          params.runId,
          params.dispatchId,
          params.askerHandle,
          params.question,
          JSON.stringify(options),
          ts,
        );

      return this.getQuestion(messageId)!;
    });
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
    return this.withImmediateTxn(() => {
      const existing = this.getQuestion(params.messageId);
      if (!existing) {
        throw new Error(`Unknown question ${params.messageId}.`);
      }
      if (existing.status === 'answered') {
        return existing;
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
               answer_message_id = ?,
               answer_body = ?,
               answered_by_generation = ?,
               answered_at = ?
           WHERE message_id = ? AND status = 'pending'`,
        )
        .run(
          answerMessageId,
          params.answerBody,
          run?.consumerGeneration ?? 1,
          ts,
          params.messageId,
        );

      return this.getQuestion(params.messageId)!;
    });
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
