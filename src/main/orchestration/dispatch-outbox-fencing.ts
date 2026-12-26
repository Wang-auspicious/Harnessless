import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';
import {scopesOverlap} from '../core/glob-scope.ts';

function ensureColumn(
  db: DatabaseSync,
  table: string,
  column: string,
  definition: string,
): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  if (!cols.some(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function sameWorktreePath(
  left?: string | null,
  right?: string | null,
): boolean {
  const a = left?.trim();
  const b = right?.trim();
  if (!a || !b) return false;
  const resolvedA = resolve(a);
  const resolvedB = resolve(b);
  return process.platform === 'win32'
    ? resolvedA.toLowerCase() === resolvedB.toLowerCase()
    : resolvedA === resolvedB;
}

export type OutboxDispatchState =
  'queued' | 'running' | 'interrupted' | 'unverifiable' | 'ended' | 'cancelled';

export type TeardownSettlement = 'pending' | 'succeeded' | 'failed';
export type ProcessDestructionState = 'alive' | 'destroyed' | 'stop_unknown';

export interface FencedDispatchRecord {
  readonly dispatchId: string;
  readonly runId?: string | null;
  readonly taskId: string;
  readonly parentDispatchId: string | null;
  readonly retryOfDispatchId: string | null;
  readonly executionGroupId?: string | null;
  readonly groupSeq?: number | null;
  readonly followUpOfDispatchId?: string | null;
  readonly worktreePath?: string | null;
  readonly dispatchEpoch: number;
  readonly specVersion: string;
  readonly fileScope: readonly string[];
  readonly outboxState: OutboxDispatchState;
  readonly settledOutcome: TeardownSettlement;
  readonly processState: ProcessDestructionState;
  readonly launchStrikeCount: number;
  readonly circuitBroken: boolean;
  readonly lastHeartbeatAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const MAX_LAUNCH_STRIKES = 3;

export class DispatchOutboxFencing {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS orch_dispatch_outbox (
        dispatch_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        parent_dispatch_id TEXT,
        retry_of_dispatch_id TEXT,
        dispatch_epoch INTEGER NOT NULL,
        spec_version TEXT NOT NULL,
        file_scope_json TEXT NOT NULL,
        outbox_state TEXT NOT NULL,
        settled_outcome TEXT NOT NULL DEFAULT 'pending',
        process_state TEXT NOT NULL DEFAULT 'alive',
        launch_strike_count INTEGER NOT NULL DEFAULT 0,
        circuit_broken INTEGER NOT NULL DEFAULT 0,
        last_heartbeat_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_orch_dispatch_outbox_task
        ON orch_dispatch_outbox (task_id, dispatch_epoch DESC);
    `);
    ensureColumn(this.db, 'orch_dispatch_outbox', 'run_id', 'TEXT');
    ensureColumn(this.db, 'orch_dispatch_outbox', 'execution_group_id', 'TEXT');
    ensureColumn(this.db, 'orch_dispatch_outbox', 'group_seq', 'INTEGER');
    ensureColumn(
      this.db,
      'orch_dispatch_outbox',
      'follow_up_of_dispatch_id',
      'TEXT',
    );
    ensureColumn(this.db, 'orch_dispatch_outbox', 'worktree_path', 'TEXT');
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_orch_dispatch_outbox_group
        ON orch_dispatch_outbox (execution_group_id, group_seq ASC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_orch_dispatch_outbox_unique_followup
        ON orch_dispatch_outbox (follow_up_of_dispatch_id)
        WHERE follow_up_of_dispatch_id IS NOT NULL AND outbox_state <> 'cancelled';
    `);
  }

  private lookupOrchDispatchRunId(dispatchId: string): string | null {
    try {
      const row = this.db
        .prepare('SELECT run_id FROM orch_dispatches WHERE id = ? LIMIT 1')
        .get(dispatchId) as {readonly run_id?: unknown} | undefined;
      return typeof row?.run_id === 'string' && row.run_id.trim()
        ? row.run_id.trim()
        : null;
    } catch {
      return null;
    }
  }

  private mapRow(row: Record<string, unknown>): FencedDispatchRecord {
    let fileScope: string[] = [];
    try {
      fileScope = JSON.parse(String(row.file_scope_json ?? '[]')) as string[];
    } catch {
      fileScope = [];
    }
    return {
      dispatchId: String(row.dispatch_id),
      runId: row.run_id ? String(row.run_id) : null,
      taskId: String(row.task_id),
      parentDispatchId: row.parent_dispatch_id
        ? String(row.parent_dispatch_id)
        : null,
      retryOfDispatchId: row.retry_of_dispatch_id
        ? String(row.retry_of_dispatch_id)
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
      worktreePath: row.worktree_path ? String(row.worktree_path) : null,
      dispatchEpoch: Number(row.dispatch_epoch),
      specVersion: String(row.spec_version),
      fileScope,
      outboxState: String(row.outbox_state) as OutboxDispatchState,
      settledOutcome: String(row.settled_outcome) as TeardownSettlement,
      processState: String(row.process_state) as ProcessDestructionState,
      launchStrikeCount: Number(row.launch_strike_count ?? 0),
      circuitBroken: Number(row.circuit_broken ?? 0) === 1,
      lastHeartbeatAt: String(row.last_heartbeat_at),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  getOrThrow(dispatchId: string): FencedDispatchRecord {
    const row = this.db
      .prepare('SELECT * FROM orch_dispatch_outbox WHERE dispatch_id=?')
      .get(dispatchId) as Record<string, unknown> | undefined;
    if (!row) {
      throw new ForgeError(
        'NOT_FOUND',
        `Dispatch not found: ${dispatchId}`,
        404,
      );
    }
    return this.mapRow(row);
  }

  currentEpoch(taskId: string): number {
    const row = this.db
      .prepare(
        'SELECT MAX(dispatch_epoch) AS max_epoch FROM orch_dispatch_outbox WHERE task_id=?',
      )
      .get(taskId) as {readonly max_epoch?: number | null} | undefined;
    return Number(row?.max_epoch ?? 0);
  }

  /**
   * Transactional Outbox enqueue using BEGIN IMMEDIATE:
   * - Enforces circuit breaker (blocks bypass after 3 consecutive launch failures)
   * - Blocks overlapping fileScope while any prior writer is running or unverifiable
   * - Increments monotonic dispatch_epoch
   */
  enqueueDispatch(input: {
    readonly dispatchId?: string;
    readonly runId?: string | null;
    readonly taskId: string;
    readonly fileScope: readonly string[];
    readonly specVersion: string;
    readonly worktreePath?: string | null;
    readonly parentDispatchId?: string | null;
    readonly retryOfDispatchId?: string | null;
    readonly executionGroupId?: string | null;
    readonly groupSeq?: number | null;
    readonly followUpOfDispatchId?: string | null;
  }): FencedDispatchRecord {
    const now = new Date().toISOString();
    const dispatchId =
      input.dispatchId?.trim() || `DSP-${randomUUID().slice(0, 8)}`;
    const executionGroupId = input.executionGroupId?.trim() || null;
    const followUpOfDispatchId = input.followUpOfDispatchId?.trim() || null;
    const inputRunId = input.runId?.trim() || null;
    const groupSeq =
      typeof input.groupSeq === 'number' && Number.isInteger(input.groupSeq)
        ? input.groupSeq
        : null;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const broken = this.db
        .prepare(
          'SELECT dispatch_id FROM orch_dispatch_outbox WHERE task_id=? AND circuit_broken=1 LIMIT 1',
        )
        .get(input.taskId) as {readonly dispatch_id?: string} | undefined;
      if (broken) {
        throw new ForgeError(
          'CONFLICT',
          `Task ${input.taskId} 已触发熔断 (circuit_broken)，禁止绕过重派，需人工显式复位。`,
          409,
        );
      }

      // Fail-closed validation for ExecutionGroup follow-up custody transfer.
      let validatedPredecessor: FencedDispatchRecord | null = null;
      let effectiveWorktreePath: string | null =
        input.worktreePath?.trim() || null;

      if (followUpOfDispatchId) {
        if (!executionGroupId) {
          throw new ForgeError(
            'CONFLICT',
            `followUpOfDispatchId (${followUpOfDispatchId}) 必须绑定有效 executionGroupId。`,
            409,
          );
        }
        const predRow = this.db
          .prepare('SELECT * FROM orch_dispatch_outbox WHERE dispatch_id=?')
          .get(followUpOfDispatchId) as Record<string, unknown> | undefined;
        if (!predRow) {
          throw new ForgeError(
            'CONFLICT',
            `伪造或不存在的 followUpOfDispatchId：${followUpOfDispatchId}。`,
            409,
          );
        }
        const pred = this.mapRow(predRow);
        if (
          !pred.executionGroupId ||
          pred.executionGroupId !== executionGroupId
        ) {
          throw new ForgeError(
            'CONFLICT',
            `跨执行组伪造的 followUpOfDispatchId：${followUpOfDispatchId} 属于 ${pred.executionGroupId ?? 'none'}，而非 ${executionGroupId}。`,
            409,
          );
        }
        if (!inputRunId) {
          throw new ForgeError(
            'CONFLICT',
            `followUpOfDispatchId (${followUpOfDispatchId}) 必须提供有效的 run_id。`,
            409,
          );
        }
        const predRunId =
          pred.runId ?? this.lookupOrchDispatchRunId(pred.dispatchId);
        if (!predRunId || predRunId !== inputRunId) {
          throw new ForgeError(
            'CONFLICT',
            `跨 Run 或缺失 run_id 的 followUpOfDispatchId：${followUpOfDispatchId} 所属 run_id (${predRunId ?? 'none'}) 与当前 (${inputRunId}) 不一致。`,
            409,
          );
        }
        if (
          pred.settledOutcome !== 'succeeded' ||
          pred.outboxState !== 'ended' ||
          pred.processState === 'stop_unknown'
        ) {
          throw new ForgeError(
            'CONFLICT',
            `前驱派发 ${followUpOfDispatchId} 尚未终态成功（state=${pred.outboxState}, outcome=${pred.settledOutcome}, process=${pred.processState}），禁止继承工作树写锁。`,
            409,
          );
        }
        if (
          groupSeq === null ||
          pred.groupSeq === null ||
          pred.groupSeq === undefined ||
          groupSeq <= pred.groupSeq
        ) {
          throw new ForgeError(
            'CONFLICT',
            `组内续接派发必须提供严格递增的 groupSeq（当前=${groupSeq ?? 'null'}，前驱=${pred.groupSeq ?? 'null'}）。`,
            409,
          );
        }
        const siblingActive = this.db
          .prepare(
            "SELECT dispatch_id FROM orch_dispatch_outbox WHERE execution_group_id=? AND dispatch_id<>? AND outbox_state IN ('queued','running','unverifiable') LIMIT 1",
          )
          .get(executionGroupId, pred.dispatchId) as
          {readonly dispatch_id?: string} | undefined;
        if (siblingActive?.dispatch_id) {
          throw new ForgeError(
            'CONFLICT',
            `同执行组 ${executionGroupId} 内仍有未结算活跃派发 ${siblingActive.dispatch_id}，禁止并发推进后续子卡。`,
            409,
          );
        }
        const alreadyFollowed = this.db
          .prepare(
            "SELECT dispatch_id FROM orch_dispatch_outbox WHERE follow_up_of_dispatch_id=? AND outbox_state<>'cancelled' LIMIT 1",
          )
          .get(pred.dispatchId) as {readonly dispatch_id?: string} | undefined;
        if (alreadyFollowed?.dispatch_id) {
          throw new ForgeError(
            'CONFLICT',
            `前驱派发 ${pred.dispatchId} 已被后续派发 ${alreadyFollowed.dispatch_id} 续接，禁止分叉或重放复用。`,
            409,
          );
        }
        if (
          effectiveWorktreePath &&
          pred.worktreePath &&
          !sameWorktreePath(effectiveWorktreePath, pred.worktreePath)
        ) {
          throw new ForgeError(
            'CONFLICT',
            `续接派发工作树路径 (${effectiveWorktreePath}) 与前驱工作树 (${pred.worktreePath}) 不一致。`,
            409,
          );
        }
        effectiveWorktreePath =
          effectiveWorktreePath ?? pred.worktreePath ?? null;
        validatedPredecessor = pred;
      }

      const activeRows = this.db
        .prepare(
          `SELECT * FROM orch_dispatch_outbox
            WHERE outbox_state IN ('queued','running','unverifiable')
               OR (execution_group_id IS NOT NULL
                   AND outbox_state='ended'
                   AND settled_outcome='succeeded'
                   AND process_state='alive')`,
        )
        .all() as Record<string, unknown>[];
      for (const row of activeRows) {
        const active = this.mapRow(row);
        if (
          validatedPredecessor &&
          active.dispatchId === validatedPredecessor.dispatchId
        ) {
          continue;
        }
        const overlapping =
          input.fileScope.length > 0 &&
          active.fileScope.length > 0 &&
          scopesOverlap(input.fileScope, active.fileScope);
        if (overlapping) {
          throw new ForgeError(
            'CONFLICT',
            `文件域冲突：${active.dispatchId} (${active.outboxState}) 仍持有重叠 fileScope，确认进程退出前禁止重派写线程。`,
            409,
          );
        }
      }

      const latest = this.db
        .prepare(
          'SELECT * FROM orch_dispatch_outbox WHERE task_id=? ORDER BY dispatch_epoch DESC LIMIT 1',
        )
        .get(input.taskId);
      const prior = latest && this.mapRow(latest);
      if (
        (input.retryOfDispatchId &&
          input.retryOfDispatchId !== prior?.dispatchId) ||
        (prior &&
          (prior.processState !== 'destroyed' ||
            (prior.outboxState !== 'ended' &&
              prior.outboxState !== 'cancelled')))
      ) {
        throw new ForgeError(
          'CONFLICT',
          'Retry requires the latest stopped dispatch of the same task.',
          409,
        );
      }
      const prevStrikes = prior?.launchStrikeCount ?? 0;
      const nextEpoch = this.currentEpoch(input.taskId) + 1;

      if (
        validatedPredecessor &&
        validatedPredecessor.processState === 'alive'
      ) {
        this.db
          .prepare(
            "UPDATE orch_dispatch_outbox SET process_state='destroyed', updated_at=? WHERE dispatch_id=? AND process_state='alive'",
          )
          .run(now, validatedPredecessor.dispatchId);
      }

      this.db
        .prepare(
          `INSERT INTO orch_dispatch_outbox (
            dispatch_id, run_id, task_id, parent_dispatch_id, retry_of_dispatch_id,
            execution_group_id, group_seq, follow_up_of_dispatch_id, worktree_path,
            dispatch_epoch, spec_version, file_scope_json, outbox_state,
            settled_outcome, process_state, launch_strike_count, circuit_broken,
            last_heartbeat_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'pending', 'alive', ?, 0, ?, ?, ?)`,
        )
        .run(
          dispatchId,
          inputRunId,
          input.taskId,
          input.parentDispatchId ?? null,
          prior?.dispatchId ?? null,
          executionGroupId,
          groupSeq,
          followUpOfDispatchId,
          effectiveWorktreePath,
          nextEpoch,
          input.specVersion,
          JSON.stringify(input.fileScope),
          prevStrikes,
          now,
          now,
          now,
        );

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return this.getOrThrow(dispatchId);
  }

  markRunning(dispatchId: string): FencedDispatchRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE orch_dispatch_outbox SET outbox_state='running', launch_strike_count=0,last_heartbeat_at=?, updated_at=? WHERE dispatch_id=? AND outbox_state='queued'",
      )
      .run(now, now, dispatchId);
    return this.getOrThrow(dispatchId);
  }

  recordHeartbeat(
    dispatchId: string,
    expectedEpoch: number,
  ): FencedDispatchRecord {
    const rec = this.getOrThrow(dispatchId);
    if (
      rec.dispatchEpoch !== this.currentEpoch(rec.taskId) ||
      rec.dispatchEpoch !== expectedEpoch
    ) {
      throw new ForgeError(
        'CONFLICT',
        'EPOCH_STALE: stale dispatch heartbeat ignored.',
        409,
      );
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE orch_dispatch_outbox SET last_heartbeat_at=?, updated_at=? WHERE dispatch_id=?',
      )
      .run(now, now, dispatchId);
    return this.getOrThrow(dispatchId);
  }

  /**
   * Three-state teardown dimension 1: Settled.
   * Rejects stale epoch receipts and NEVER rewrites a failed outcome to succeeded.
   */
  settleDispatch(
    dispatchId: string,
    expectedEpoch: number,
    outcome: 'succeeded' | 'failed',
  ): FencedDispatchRecord {
    const rec = this.getOrThrow(dispatchId);
    const activeEpoch = this.currentEpoch(rec.taskId);
    if (
      rec.dispatchEpoch !== activeEpoch ||
      rec.dispatchEpoch !== expectedEpoch
    ) {
      throw new ForgeError(
        'CONFLICT',
        `EPOCH_STALE: dispatch ${dispatchId} epoch=${rec.dispatchEpoch} superseded by ${activeEpoch}.`,
        409,
      );
    }
    if (rec.settledOutcome === outcome) return rec;
    if (
      rec.settledOutcome !== 'pending' ||
      !['running', 'queued'].includes(rec.outboxState)
    ) {
      throw new ForgeError(
        'CONFLICT',
        'Settled failed outcome cannot be rewritten to succeeded.',
        409,
      );
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE orch_dispatch_outbox SET settled_outcome=?, launch_strike_count=0,outbox_state='ended', updated_at=? WHERE dispatch_id=?",
      )
      .run(outcome, now, dispatchId);
    return this.getOrThrow(dispatchId);
  }

  /**
   * Three-state teardown dimension 3: Destroyed vs stop_unknown.
   */
  markProcessDestroyed(
    dispatchId: string,
    verifiedExited: boolean,
  ): FencedDispatchRecord {
    const nextState: ProcessDestructionState = verifiedExited
      ? 'destroyed'
      : 'stop_unknown';
    const nextOutbox: OutboxDispatchState = verifiedExited
      ? 'ended'
      : 'unverifiable';
    const now = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE orch_dispatch_outbox SET process_state=?, outbox_state=?, updated_at=? WHERE dispatch_id=?',
      )
      .run(nextState, nextOutbox, now, dispatchId);
    return this.getOrThrow(dispatchId);
  }

  /**
   * Records launch/scheduling infrastructure failure (NOT valid worker --outcome failed).
   * Trips circuit_broken at 3 consecutive strikes.
   */
  recordLaunchFailure(dispatchId: string): FencedDispatchRecord {
    const rec = this.getOrThrow(dispatchId);
    if (
      rec.outboxState !== 'queued' ||
      rec.dispatchEpoch !== this.currentEpoch(rec.taskId)
    )
      return rec;
    const strikes = rec.launchStrikeCount + 1;
    const broken = strikes >= MAX_LAUNCH_STRIKES ? 1 : 0;
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE orch_dispatch_outbox SET launch_strike_count=?, circuit_broken=?, outbox_state='ended', process_state='destroyed', updated_at=? WHERE dispatch_id=? AND outbox_state='queued'",
      )
      .run(strikes, broken, now, dispatchId);
    return this.getOrThrow(dispatchId);
  }

  resetCircuitBreakerByHuman(
    taskId: string,
    expectedDispatchId: string,
  ): number {
    const res = this.db
      .prepare(
        'UPDATE orch_dispatch_outbox SET circuit_broken=0, launch_strike_count=0 WHERE task_id=? AND dispatch_id=? AND circuit_broken=1 AND dispatch_epoch=(SELECT MAX(dispatch_epoch) FROM orch_dispatch_outbox WHERE task_id=?)',
      )
      .run(taskId, expectedDispatchId, taskId);
    return Number(res.changes ?? 0);
  }

  sweepStaleLiveness(
    staleAfterMs: number,
    nowMs = Date.now(),
  ): readonly string[] {
    const cutoff = new Date(
      nowMs - Math.max(1_000, staleAfterMs),
    ).toISOString();
    const staleRows = this.db
      .prepare(
        "SELECT dispatch_id FROM orch_dispatch_outbox WHERE outbox_state='running' AND last_heartbeat_at <= ?",
      )
      .all(cutoff) as {readonly dispatch_id: string}[];
    const nowIso = new Date(nowMs).toISOString();
    for (const r of staleRows) {
      this.db
        .prepare(
          "UPDATE orch_dispatch_outbox SET outbox_state='unverifiable', updated_at=? WHERE dispatch_id=?",
        )
        .run(nowIso, r.dispatch_id);
    }
    return staleRows.map(r => r.dispatch_id);
  }

  cascadeCancelChildren(parentDispatchId: string): readonly string[] {
    const children = this.db
      .prepare(
        "SELECT dispatch_id FROM orch_dispatch_outbox WHERE parent_dispatch_id=? AND outbox_state IN ('queued','running','unverifiable')",
      )
      .all(parentDispatchId) as {readonly dispatch_id: string}[];
    const now = new Date().toISOString();
    for (const c of children) {
      this.db
        .prepare(
          "UPDATE orch_dispatch_outbox SET outbox_state='cancelled', process_state='destroyed', updated_at=? WHERE dispatch_id=?",
        )
        .run(now, c.dispatch_id);
    }
    return children.map(c => c.dispatch_id);
  }

  /**
   * Releases any resident persistent-worker write locks held by a finished,
   * failed, suspended, or aborted ExecutionGroup so external tasks are never deadlocked.
   */
  releaseExecutionGroupLock(executionGroupId: string): number {
    const gid = executionGroupId.trim();
    if (!gid) return 0;
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE orch_dispatch_outbox
            SET process_state='destroyed', updated_at=?
          WHERE execution_group_id=?
            AND outbox_state='ended'
            AND settled_outcome='succeeded'
            AND process_state='alive'`,
      )
      .run(now, gid);
    return Number(res.changes ?? 0);
  }

  /**
   * Marks an active dispatch as cleanly cancelled/destroyed when suspended on an escalation,
   * preventing stale-liveness decay to 'unverifiable' and allowing follow-up resumption.
   */
  cancelSuspendedDispatch(dispatchId: string): FencedDispatchRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE orch_dispatch_outbox
            SET outbox_state='cancelled',
                process_state='destroyed',
                updated_at=?
          WHERE dispatch_id=?
            AND outbox_state IN ('queued','running','interrupted')`,
      )
      .run(now, dispatchId);
    return this.getOrThrow(dispatchId);
  }

  /**
   * Daemon restart safe recovery:
   * flips leftover running dispatches to interrupted (never blindly replaying side effects),
   * releases stale resident ExecutionGroup locks whose worker process died across restart,
   * and returns only queued items matching each task's current epoch.
   */
  recoverOnDaemonRestart(): {
    readonly interruptedIds: readonly string[];
    readonly safeQueuedIds: readonly string[];
    readonly releasedResidentGroupIds: readonly string[];
  } {
    const now = new Date().toISOString();
    const running = this.db
      .prepare(
        "SELECT dispatch_id FROM orch_dispatch_outbox WHERE outbox_state='running'",
      )
      .all() as {readonly dispatch_id: string}[];
    for (const r of running) {
      this.db
        .prepare(
          "UPDATE orch_dispatch_outbox SET outbox_state='interrupted', updated_at=? WHERE dispatch_id=?",
        )
        .run(now, r.dispatch_id);
    }
    const resident = this.db
      .prepare(
        `SELECT dispatch_id FROM orch_dispatch_outbox
          WHERE execution_group_id IS NOT NULL
            AND outbox_state='ended'
            AND settled_outcome='succeeded'
            AND process_state='alive'`,
      )
      .all() as {readonly dispatch_id: string}[];
    for (const r of resident) {
      this.db
        .prepare(
          "UPDATE orch_dispatch_outbox SET process_state='destroyed', updated_at=? WHERE dispatch_id=?",
        )
        .run(now, r.dispatch_id);
    }
    const queued = this.db
      .prepare(
        "SELECT dispatch_id, task_id, dispatch_epoch FROM orch_dispatch_outbox WHERE outbox_state='queued'",
      )
      .all() as {
      readonly dispatch_id: string;
      readonly task_id: string;
      readonly dispatch_epoch: number;
    }[];
    const safeQueuedIds = queued
      .filter(q => q.dispatch_epoch === this.currentEpoch(q.task_id))
      .map(q => q.dispatch_id);
    return {
      interruptedIds: running.map(r => r.dispatch_id),
      safeQueuedIds,
      releasedResidentGroupIds: resident.map(r => r.dispatch_id),
    };
  }
}
