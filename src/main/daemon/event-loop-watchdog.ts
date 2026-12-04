import {performance} from 'node:perf_hooks';

export type EventLoopStallTier = 'stall' | 'hang';

export interface EventLoopStallEpisode {
  readonly id: number;
  readonly tier: EventLoopStallTier;
  readonly lagMs: number;
  readonly detectedAt: string;
  readonly lastSyncCall: string | null;
}

export interface EventLoopHealthSnapshot {
  readonly running: boolean;
  readonly healthy: boolean;
  readonly intervalMs: number;
  readonly stallThresholdMs: number;
  readonly hangThresholdMs: number;
  readonly uptimeMs: number;
  readonly sampleCount: number;
  readonly maxLagMs: number;
  readonly stallCount: number;
  readonly hangCount: number;
  readonly recentEpisodes: readonly EventLoopStallEpisode[];
}

export interface EventLoopWatchdogOptions {
  readonly intervalMs?: number;
  readonly stallThresholdMs?: number;
  readonly hangThresholdMs?: number;
  readonly maxEpisodes?: number;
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

export function trackSyncOperation<T>(
  source: string,
  label: string,
  fn: () => T,
): T {
  const fullLabel = `${source}:${label}`.slice(0, 140);
  const startedAtMonotonic = performance.now();
  const prev = activeSyncCall;
  activeSyncCall = {label: fullLabel, startedAtMonotonic};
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

export class EventLoopWatchdog {
  private readonly intervalMs: number;
  private readonly stallThresholdMs: number;
  private readonly hangThresholdMs: number;
  private readonly maxEpisodes: number;
  private readonly onEpisode?: (episode: EventLoopStallEpisode) => void;

  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAtMonotonic = 0;
  private lastTickMonotonic = 0;
  private lastSuspendMonotonic = -Infinity;
  private sampleCount = 0;
  private maxLagMs = 0;
  private stallCount = 0;
  private hangCount = 0;
  private episodeSeq = 0;
  private readonly episodes: EventLoopStallEpisode[] = [];

  constructor(options: EventLoopWatchdogOptions = {}) {
    this.intervalMs = Math.max(20, options.intervalMs ?? 250);
    this.stallThresholdMs = Math.max(50, options.stallThresholdMs ?? 400);
    this.hangThresholdMs = Math.max(
      this.stallThresholdMs + 50,
      options.hangThresholdMs ?? 2000,
    );
    this.maxEpisodes = Math.max(4, options.maxEpisodes ?? 24);
    this.onEpisode = options.onEpisode;
  }

  start(): void {
    if (this.timer) return;
    const now = performance.now();
    this.startedAtMonotonic = now;
    this.lastTickMonotonic = now;
    this.timer = setInterval(() => this.sample(), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** Marks an OS sleep/suspend boundary so post-wake gaps are never misclassified as hangs. */
  recordSuspend(): void {
    this.lastSuspendMonotonic = performance.now();
  }

  private sample(): void {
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

    const episode: EventLoopStallEpisode = {
      id: ++this.episodeSeq,
      tier,
      lagMs,
      detectedAt: new Date().toISOString(),
      lastSyncCall: recentSync,
    };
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
      intervalMs: this.intervalMs,
      stallThresholdMs: this.stallThresholdMs,
      hangThresholdMs: this.hangThresholdMs,
      uptimeMs,
      sampleCount: this.sampleCount,
      maxLagMs: this.maxLagMs,
      stallCount: this.stallCount,
      hangCount: this.hangCount,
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
