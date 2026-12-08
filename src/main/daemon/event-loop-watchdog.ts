import {existsSync, mkdirSync, readFileSync, rmSync} from 'node:fs';
import {dirname} from 'node:path';
import {performance} from 'node:perf_hooks';
import {Worker} from 'node:worker_threads';

export type EventLoopStallTier = 'stall' | 'hang';

export interface EventLoopStallEpisode {
  readonly id: number;
  readonly tier: EventLoopStallTier;
  readonly lagMs: number;
  readonly detectedAt: string;
  readonly lastSyncCall: string | null;
  readonly source: 'timer' | 'worker';
}

export interface UnrecoveredHangRecord {
  readonly detectedAt: string;
  readonly stallDurationMs: number;
  readonly lastSyncCall: string | null;
}

export interface EventLoopHealthSnapshot {
  readonly running: boolean;
  readonly healthy: boolean;
  readonly workerActive: boolean;
  readonly intervalMs: number;
  readonly stallThresholdMs: number;
  readonly hangThresholdMs: number;
  readonly uptimeMs: number;
  readonly sampleCount: number;
  readonly maxLagMs: number;
  readonly stallCount: number;
  readonly hangCount: number;
  readonly workerHangCount: number;
  readonly unrecoveredPreviousHang: UnrecoveredHangRecord | null;
  readonly recentEpisodes: readonly EventLoopStallEpisode[];
}

export interface EventLoopWatchdogOptions {
  readonly intervalMs?: number;
  readonly stallThresholdMs?: number;
  readonly hangThresholdMs?: number;
  readonly maxEpisodes?: number;
  readonly enableWorkerMonitor?: boolean;
  readonly hangMarkerPath?: string;
  readonly onEpisode?: (episode: EventLoopStallEpisode) => void;
}

let activeSyncCall: {
  readonly label: string;
  readonly startedAtMonotonic: number;
} | null = null;

let lastSlowSyncCall: {
  readonly label: string;
  readonly endedAtMonotonic: number;
} | null = null;

// SharedArrayBuffer layout (Int32Array):
// [0] heartbeatSeq (incremented each main-thread interval tick)
// [1] suspendEpoch (incremented on OS suspend/resume so wake gaps are ignored)
// [2] activeSyncSeq (odd while synchronous tracked operation runs on main thread)
const SAB_SLOT_HEARTBEAT_SEQ = 0;
const SAB_SLOT_SUSPEND_EPOCH = 1;
const SAB_SLOT_ACTIVE_SYNC_SEQ = 2;

const OFF_THREAD_WORKER_SOURCE = `
'use strict';
const {workerData, parentPort} = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');

const slots = new Int32Array(workerData.sharedBuffer);
const checkIntervalMs = Math.max(50, Math.min(1000, Math.floor(workerData.hangThresholdMs / 4)));
const hangThresholdMs = workerData.hangThresholdMs;
const markerPath = workerData.hangMarkerPath || '';

let lastSeq = Atomics.load(slots, 0);
let lastSuspendEpoch = Atomics.load(slots, 1);
let lastProgressAt = Date.now();
let emittedForCurrentStall = false;

function writeMarker(stallDurationMs) {
  if (!markerPath) return;
  try {
    fs.mkdirSync(path.dirname(markerPath), {recursive: true});
    fs.writeFileSync(
      markerPath,
      JSON.stringify({
        detectedAt: new Date().toISOString(),
        stallDurationMs,
        lastSyncCall: null,
      }),
      'utf8',
    );
  } catch {
    // Best-effort crash forensics write from off-thread monitor.
  }
}

const timer = setInterval(() => {
  const now = Date.now();
  const seq = Atomics.load(slots, 0);
  const suspendEpoch = Atomics.load(slots, 1);

  if (suspendEpoch !== lastSuspendEpoch) {
    lastSuspendEpoch = suspendEpoch;
    lastSeq = seq;
    lastProgressAt = now;
    emittedForCurrentStall = false;
    return;
  }

  if (seq !== lastSeq) {
    lastSeq = seq;
    lastProgressAt = now;
    emittedForCurrentStall = false;
    return;
  }

  const blockedMs = now - lastProgressAt;
  if (blockedMs >= hangThresholdMs && !emittedForCurrentStall) {
    emittedForCurrentStall = true;
    const syncActive = (Atomics.load(slots, 2) & 1) === 1;
    writeMarker(blockedMs);
    parentPort?.postMessage({
      type: 'hang',
      blockedMs,
      syncActive,
      detectedAt: new Date().toISOString(),
    });
  }
}, checkIntervalMs);
`;

export function trackSyncOperation<T>(
  source: string,
  label: string,
  fn: () => T,
): T {
  const fullLabel = `${source}:${label}`.slice(0, 140);
  const startedAtMonotonic = performance.now();
  const prev = activeSyncCall;
  activeSyncCall = {label: fullLabel, startedAtMonotonic};
  activeRuntimeWatchdog?.markSyncBoundary(true);
  try {
    return fn();
  } finally {
    const elapsed = performance.now() - startedAtMonotonic;
    if (elapsed >= 25) {
      lastSlowSyncCall = {
        label: `${fullLabel} (${Math.round(elapsed)}ms)`,
        endedAtMonotonic: performance.now(),
      };
    }
    activeSyncCall = prev;
    activeRuntimeWatchdog?.markSyncBoundary(prev !== null);
  }
}

export function classifyEventLoopLag(
  lagMs: number,
  stallThresholdMs: number,
  hangThresholdMs: number,
): EventLoopStallTier | null {
  if (lagMs >= hangThresholdMs) return 'hang';
  if (lagMs >= stallThresholdMs) return 'stall';
  return null;
}

function readPreviousHangMarker(
  markerPath?: string,
): UnrecoveredHangRecord | null {
  if (!markerPath || !existsSync(markerPath)) return null;
  try {
    const parsed = JSON.parse(
      readFileSync(markerPath, 'utf8'),
    ) as Partial<UnrecoveredHangRecord>;
    if (
      typeof parsed.detectedAt === 'string' &&
      typeof parsed.stallDurationMs === 'number'
    ) {
      return {
        detectedAt: parsed.detectedAt,
        stallDurationMs: parsed.stallDurationMs,
        lastSyncCall:
          typeof parsed.lastSyncCall === 'string' ? parsed.lastSyncCall : null,
      };
    }
  } catch {
    // Ignore malformed crash marker file.
  }
  return null;
}

export class EventLoopWatchdog {
  private readonly intervalMs: number;
  private readonly stallThresholdMs: number;
  private readonly hangThresholdMs: number;
  private readonly maxEpisodes: number;
  private readonly enableWorkerMonitor: boolean;
  private readonly hangMarkerPath?: string;
  private readonly onEpisode?: (episode: EventLoopStallEpisode) => void;
  private readonly sharedBuffer = new SharedArrayBuffer(12);
  private readonly sharedSlots = new Int32Array(this.sharedBuffer);

  private timer: ReturnType<typeof setInterval> | null = null;
  private worker: Worker | null = null;
  private startedAtMonotonic = 0;
  private lastTickMonotonic = 0;
  private lastSuspendMonotonic = -Infinity;
  private sampleCount = 0;
  private maxLagMs = 0;
  private stallCount = 0;
  private hangCount = 0;
  private workerHangCount = 0;
  private episodeSeq = 0;
  private unrecoveredPreviousHang: UnrecoveredHangRecord | null = null;
  private readonly episodes: EventLoopStallEpisode[] = [];

  constructor(options: EventLoopWatchdogOptions = {}) {
    this.intervalMs = Math.max(20, options.intervalMs ?? 250);
    this.stallThresholdMs = Math.max(50, options.stallThresholdMs ?? 400);
    this.hangThresholdMs = Math.max(
      this.stallThresholdMs + 50,
      options.hangThresholdMs ?? 2000,
    );
    this.maxEpisodes = Math.max(4, options.maxEpisodes ?? 24);
    this.enableWorkerMonitor = options.enableWorkerMonitor !== false;
    this.hangMarkerPath = options.hangMarkerPath;
    this.onEpisode = options.onEpisode;
    this.unrecoveredPreviousHang = readPreviousHangMarker(this.hangMarkerPath);
  }

  start(): void {
    if (this.timer) return;
    if (this.hangMarkerPath) {
      try {
        mkdirSync(dirname(this.hangMarkerPath), {recursive: true});
        rmSync(this.hangMarkerPath, {force: true});
      } catch {
        // Ignore cleanup failure for stale hang marker.
      }
    }
    const now = performance.now();
    this.startedAtMonotonic = now;
    this.lastTickMonotonic = now;
    Atomics.store(this.sharedSlots, SAB_SLOT_HEARTBEAT_SEQ, 1);
    this.timer = setInterval(() => this.sample(), this.intervalMs);
    this.timer.unref();
    if (this.enableWorkerMonitor) {
      this.startWorkerMonitor();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.worker) {
      const activeWorker = this.worker;
      this.worker = null;
      void activeWorker.terminate().catch(() => undefined);
    }
    if (this.hangMarkerPath) {
      try {
        rmSync(this.hangMarkerPath, {force: true});
      } catch {
        // Ignore marker removal errors during teardown.
      }
    }
  }

  /** Marks an OS sleep/suspend boundary so post-wake gaps are never misclassified as hangs. */
  recordSuspend(): void {
    this.lastSuspendMonotonic = performance.now();
    Atomics.add(this.sharedSlots, SAB_SLOT_SUSPEND_EPOCH, 1);
  }

  markSyncBoundary(entering: boolean): void {
    const cur = Atomics.load(this.sharedSlots, SAB_SLOT_ACTIVE_SYNC_SEQ);
    const isCurrentlyOdd = (cur & 1) === 1;
    if (entering && !isCurrentlyOdd) {
      Atomics.add(this.sharedSlots, SAB_SLOT_ACTIVE_SYNC_SEQ, 1);
    } else if (!entering && isCurrentlyOdd) {
      Atomics.add(this.sharedSlots, SAB_SLOT_ACTIVE_SYNC_SEQ, 1);
    }
  }

  private startWorkerMonitor(): void {
    if (this.worker) return;
    try {
      const worker = new Worker(OFF_THREAD_WORKER_SOURCE, {
        eval: true,
        workerData: {
          sharedBuffer: this.sharedBuffer,
          hangThresholdMs: this.hangThresholdMs,
          hangMarkerPath: this.hangMarkerPath ?? '',
        },
      });
      worker.unref();
      worker.on('message', (msg: unknown) => {
        if (!msg || typeof msg !== 'object') return;
        const payload = msg as {
          readonly type?: unknown;
          readonly blockedMs?: unknown;
          readonly syncActive?: unknown;
          readonly detectedAt?: unknown;
        };
        if (payload.type !== 'hang') return;
        const lagMs =
          typeof payload.blockedMs === 'number' &&
          Number.isFinite(payload.blockedMs)
            ? Math.round(payload.blockedMs)
            : this.hangThresholdMs;
        this.workerHangCount += 1;
        this.hangCount += 1;
        if (lagMs > this.maxLagMs) this.maxLagMs = lagMs;
        const syncContext =
          activeSyncCall?.label ??
          (payload.syncActive ? 'synchronous main-thread operation' : null);
        this.pushEpisode({
          id: ++this.episodeSeq,
          tier: 'hang',
          lagMs,
          detectedAt:
            typeof payload.detectedAt === 'string'
              ? payload.detectedAt
              : new Date().toISOString(),
          lastSyncCall: syncContext,
          source: 'worker',
        });
      });
      worker.on('error', () => {
        if (this.worker === worker) {
          this.worker = null;
        }
      });
      worker.on('exit', () => {
        if (this.worker === worker) {
          this.worker = null;
        }
      });
      this.worker = worker;
    } catch {
      // Fall back silently to main-loop sampling when workers are disabled.
      this.worker = null;
    }
  }

  private sample(): void {
    Atomics.add(this.sharedSlots, SAB_SLOT_HEARTBEAT_SEQ, 1);
    const now = performance.now();
    const expectedDelta = this.intervalMs;
    const actualDelta = now - this.lastTickMonotonic;
    const lagMs = Math.max(0, Math.round(actualDelta - expectedDelta));
    const hadSuspend = this.lastSuspendMonotonic >= this.lastTickMonotonic;
    this.lastTickMonotonic = now;
    this.sampleCount += 1;

    if (hadSuspend) return;
    if (lagMs > this.maxLagMs) this.maxLagMs = lagMs;

    const tier = classifyEventLoopLag(
      lagMs,
      this.stallThresholdMs,
      this.hangThresholdMs,
    );
    if (!tier) return;

    if (tier === 'hang') this.hangCount += 1;
    else this.stallCount += 1;

    const recentSync =
      activeSyncCall?.label ??
      (lastSlowSyncCall && now - lastSlowSyncCall.endedAtMonotonic <= 2000
        ? lastSlowSyncCall.label
        : null);

    this.pushEpisode({
      id: ++this.episodeSeq,
      tier,
      lagMs,
      detectedAt: new Date().toISOString(),
      lastSyncCall: recentSync,
      source: 'timer',
    });
  }

  private pushEpisode(episode: EventLoopStallEpisode): void {
    this.episodes.push(episode);
    if (this.episodes.length > this.maxEpisodes) {
      this.episodes.shift();
    }
    this.onEpisode?.(episode);
  }

  snapshot(): EventLoopHealthSnapshot {
    const running = this.timer !== null;
    const uptimeMs =
      this.startedAtMonotonic > 0
        ? Math.max(0, Math.round(performance.now() - this.startedAtMonotonic))
        : 0;
    return {
      running,
      healthy: this.hangCount === 0,
      workerActive: this.worker !== null,
      intervalMs: this.intervalMs,
      stallThresholdMs: this.stallThresholdMs,
      hangThresholdMs: this.hangThresholdMs,
      uptimeMs,
      sampleCount: this.sampleCount,
      maxLagMs: this.maxLagMs,
      stallCount: this.stallCount,
      hangCount: this.hangCount,
      workerHangCount: this.workerHangCount,
      unrecoveredPreviousHang: this.unrecoveredPreviousHang,
      recentEpisodes: [...this.episodes],
    };
  }
}

let activeRuntimeWatchdog: EventLoopWatchdog | null = null;

export function setActiveEventLoopWatchdog(
  watchdog: EventLoopWatchdog | null,
): void {
  activeRuntimeWatchdog = watchdog;
}

export function getEventLoopWatchdogSnapshot(): EventLoopHealthSnapshot | null {
  return activeRuntimeWatchdog?.snapshot() ?? null;
}
