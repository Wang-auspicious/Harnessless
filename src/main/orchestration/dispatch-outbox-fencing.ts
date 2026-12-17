import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';
import {scopesOverlap} from '../core/glob-scope.ts';

export type OutboxDispatchState =
  'queued' | 'running' | 'interrupted' | 'unverifiable' | 'ended' | 'cancelled';

export type TeardownSettlement = 'pending' | 'succeeded' | 'failed';
export type ProcessDestructionState = 'alive' | 'destroyed' | 'stop_unknown';

export interface FencedDispatchRecord {
  readonly dispatchId: string;
  readonly taskId: string;
  readonly parentDispatchId: string | null;
  readonly retryOfDispatchId: string | null;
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
      taskId: String(row.task_id),
      parentDispatchId: row.parent_dispatch_id
        ? String(row.parent_dispatch_id)
        : null,
      retryOfDispatchId: row.retry_of_dispatch_id
        ? String(row.retry_of_dispatch_id)
        : null,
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
    readonly taskId: string;
    readonly fileScope: readonly string[];
    readonly specVersion: string;
    readonly parentDispatchId?: string | null;
    readonly retryOfDispatchId?: string | null;
  }): FencedDispatchRecord {
    const now = new Date().toISOString();
    const dispatchId = `DSP-${randomUUID().slice(0, 8)}`;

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

      const activeRows = this.db
        .prepare(
          "SELECT * FROM orch_dispatch_outbox WHERE outbox_state IN ('queued','running','unverifiable')",
        )
        .all() as Record<string, unknown>[];
      for (const row of activeRows) {
        const active = this.mapRow(row);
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
          (prior.processState !== 'destroyed' || prior.outboxState !== 'ended'))
      ) {
        throw new ForgeError(
          'CONFLICT',
          'Retry requires the latest stopped dispatch of the same task.',
          409,
        );
      }
      const prevStrikes = prior?.launchStrikeCount ?? 0;
      const nextEpoch = this.currentEpoch(input.taskId) + 1;

      this.db
        .prepare(
          `INSERT INTO orch_dispatch_outbox (
            dispatch_id, task_id, parent_dispatch_id, retry_of_dispatch_id,
            dispatch_epoch, spec_version, file_scope_json, outbox_state,
            settled_outcome, process_state, launch_strike_count, circuit_broken,
            last_heartbeat_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', 'pending', 'alive', ?, 0, ?, ?, ?)`,
        )
        .run(
          dispatchId,
          input.taskId,
          input.parentDispatchId ?? null,
          prior?.dispatchId ?? null,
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
   * Daemon restart safe recovery:
   * flips leftover running dispatches to interrupted (never blindly replaying side effects)
   * and returns only queued items matching each task's current epoch.
   */
  recoverOnDaemonRestart(): {
    readonly interruptedIds: readonly string[];
    readonly safeQueuedIds: readonly string[];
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
    };
  }
}
