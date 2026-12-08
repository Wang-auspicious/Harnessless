import {statSync} from 'node:fs';
import {Worker} from 'node:worker_threads';

export interface WalCheckpointWorkerOptions {
  readonly dbPath: string;
  readonly pollIntervalMs?: number;
  readonly walThresholdBytes?: number;
  readonly busyTimeoutMs?: number;
}

export interface WalCheckpointResult {
  readonly ok: boolean;
  readonly busy: number;
  readonly logPages: number;
  readonly checkpointedPages: number;
  readonly durationMs: number;
  readonly error?: string;
}

export interface WalCheckpointDiagnostics {
  readonly enabled: boolean;
  readonly inFlight: boolean;
  readonly pollIntervalMs: number;
  readonly walThresholdBytes: number;
  readonly checkpointsCompleted: number;
  readonly checkpointsFailed: number;
  readonly lastCheckpointDurationMs: number;
  readonly lastWalBytes: number;
}

const DEFAULT_POLL_INTERVAL_MS = 30_000;
const DEFAULT_WAL_THRESHOLD_BYTES = 4 * 1024 * 1024;
const DEFAULT_WORKER_BUSY_TIMEOUT_MS = 1_500;

const WAL_WORKER_SOURCE = `
'use strict';
const {workerData, parentPort} = require('node:worker_threads');
const {DatabaseSync} = require('node:sqlite');

const startedAt = Date.now();
let db = null;
try {
  db = new DatabaseSync(workerData.dbPath, {timeout: workerData.busyTimeoutMs});
  db.exec('PRAGMA busy_timeout = ' + String(workerData.busyTimeoutMs) + ';');
  const row = db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get() || {};
  parentPort?.postMessage({
    ok: true,
    busy: Number(row.busy ?? 0),
    logPages: Number(row.log ?? 0),
    checkpointedPages: Number(row.checkpointed ?? 0),
    durationMs: Math.max(0, Date.now() - startedAt),
  });
} catch (err) {
  parentPort?.postMessage({
    ok: false,
    busy: 1,
    logPages: 0,
    checkpointedPages: 0,
    durationMs: Math.max(0, Date.now() - startedAt),
    error: err instanceof Error ? err.message : String(err),
  });
} finally {
  try {
    db?.close();
  } catch {
    // Ignore secondary close error inside checkpoint worker.
  }
}
`;

/**
 * Offloads SQLite `PRAGMA wal_checkpoint(PASSIVE)` to a short-lived Worker
 * thread whenever the `-wal` companion file exceeds `walThresholdBytes`,
 * preventing synchronous main-thread stalls during heavy writes.
 */
export class WalCheckpointWorker {
  private readonly dbPath: string;
  private readonly enabled: boolean;
  private readonly pollIntervalMs: number;
  private readonly walThresholdBytes: number;
  private readonly busyTimeoutMs: number;

  private timer: ReturnType<typeof setInterval> | null = null;
  private activePromise: Promise<WalCheckpointResult> | null = null;
  private activeWorker: Worker | null = null;
  private stopped = false;

  private checkpointsCompleted = 0;
  private checkpointsFailed = 0;
  private lastCheckpointDurationMs = 0;
  private lastWalBytes = 0;

  constructor(options: WalCheckpointWorkerOptions) {
    this.dbPath = options.dbPath;
    this.enabled = options.dbPath !== ':memory:';
    this.pollIntervalMs = Math.max(
      1_000,
      options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    );
    this.walThresholdBytes = Math.max(
      4_096,
      options.walThresholdBytes ?? DEFAULT_WAL_THRESHOLD_BYTES,
    );
    this.busyTimeoutMs = Math.max(
      250,
      options.busyTimeoutMs ?? DEFAULT_WORKER_BUSY_TIMEOUT_MS,
    );
  }

  start(): void {
    if (!this.enabled || this.stopped || this.timer) return;
    this.timer = setInterval(() => {
      void this.maybeCheckpointOnThreshold();
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  private maybeCheckpointOnThreshold(): void {
    if (!this.enabled || this.stopped || this.activePromise) return;
    try {
      const size = statSync(`${this.dbPath}-wal`).size;
      this.lastWalBytes = size;
      if (size >= this.walThresholdBytes) {
        void this.checkpointNow();
      }
    } catch {
      // Missing `-wal` means no pending frames to flush.
    }
  }

  async checkpointNow(): Promise<WalCheckpointResult> {
    if (!this.enabled || this.stopped) {
      return {
        ok: true,
        busy: 0,
        logPages: 0,
        checkpointedPages: 0,
        durationMs: 0,
      };
    }
    if (this.activePromise) {
      return await this.activePromise;
    }

    const runPromise = new Promise<WalCheckpointResult>(resolve => {
      let settled = false;
      const done = (result: WalCheckpointResult): void => {
        if (settled) return;
        settled = true;
        this.activeWorker = null;
        this.activePromise = null;
        this.lastCheckpointDurationMs = result.durationMs;
        if (result.ok) this.checkpointsCompleted += 1;
        else this.checkpointsFailed += 1;
        resolve(result);
      };

      try {
        const worker = new Worker(WAL_WORKER_SOURCE, {
          eval: true,
          workerData: {
            dbPath: this.dbPath,
            busyTimeoutMs: this.busyTimeoutMs,
          },
        });
        this.activeWorker = worker;
        worker.unref();
        worker.once('message', (msg: unknown) => {
          if (msg && typeof msg === 'object') {
            done(msg as WalCheckpointResult);
          } else {
            done({
              ok: false,
              busy: 1,
              logPages: 0,
              checkpointedPages: 0,
              durationMs: 0,
              error: 'Invalid checkpoint worker payload',
            });
          }
        });
        worker.once('error', err => {
          done({
            ok: false,
            busy: 1,
            logPages: 0,
            checkpointedPages: 0,
            durationMs: 0,
            error: err instanceof Error ? err.message : String(err),
          });
        });
        worker.once('exit', code => {
          if (!settled) {
            done({
              ok: code === 0,
              busy: code === 0 ? 0 : 1,
              logPages: 0,
              checkpointedPages: 0,
              durationMs: 0,
              ...(code === 0 ? {} : {error: `Worker exited with code ${code}`}),
            });
          }
        });
      } catch (err) {
        done({
          ok: false,
          busy: 1,
          logPages: 0,
          checkpointedPages: 0,
          durationMs: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    this.activePromise = runPromise;
    return await runPromise;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activePromise) {
      await Promise.race([
        this.activePromise,
        new Promise<void>(resolve => setTimeout(resolve, 2_000)),
      ]);
    }
    if (this.activeWorker) {
      const worker = this.activeWorker;
      this.activeWorker = null;
      await worker.terminate().catch(() => undefined);
    }
  }

  stopSync(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeWorker) {
      const worker = this.activeWorker;
      this.activeWorker = null;
      void worker.terminate().catch(() => undefined);
    }
  }

  snapshot(): WalCheckpointDiagnostics {
    return {
      enabled: this.enabled,
      inFlight: this.activePromise !== null,
      pollIntervalMs: this.pollIntervalMs,
      walThresholdBytes: this.walThresholdBytes,
      checkpointsCompleted: this.checkpointsCompleted,
      checkpointsFailed: this.checkpointsFailed,
      lastCheckpointDurationMs: this.lastCheckpointDurationMs,
      lastWalBytes: this.lastWalBytes,
    };
  }
}

let activeWalWorker: WalCheckpointWorker | null = null;

export function setActiveWalCheckpointWorker(
  worker: WalCheckpointWorker | null,
): void {
  activeWalWorker = worker;
}

export function getActiveWalDiagnostics(): WalCheckpointDiagnostics | null {
  return activeWalWorker?.snapshot() ?? null;
}
