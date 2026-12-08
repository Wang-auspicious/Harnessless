export interface RendererRecoveryOptions {
  readonly maxAutoReloads?: number;
  readonly windowMs?: number;
  readonly suspendGraceMs?: number;
  readonly loadTimeoutMs?: number;
}

export type RendererFailureKind =
  'render-process-gone' | 'did-fail-load' | 'unresponsive' | 'load-timeout';

export interface RendererRecoveryDecision {
  readonly action: 'reload' | 'exhausted' | 'ignored';
  readonly attempt: number;
  readonly delayMs: number;
  readonly reason: string;
}

/**
 * Bounded auto-recovery state machine for Electron renderer crashes, load
 * failures, and blank hangs. Prevents infinite reload loops while automatically
 * healing transient OOM/GPU/navigation failures and ignoring OS wake stalls.
 */
export class RendererRecoveryWatchdog {
  private readonly maxAutoReloads: number;
  private readonly windowMs: number;
  private readonly suspendGraceMs: number;
  readonly loadTimeoutMs: number;

  private readonly recentFailureTimes: number[] = [];
  private lastSuspendMs = -Infinity;
  private disposed = false;
  private closing = false;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: RendererRecoveryOptions = {}) {
    this.maxAutoReloads = Math.max(0, options.maxAutoReloads ?? 2);
    this.windowMs = Math.max(5_000, options.windowMs ?? 120_000);
    this.suspendGraceMs = Math.max(1_000, options.suspendGraceMs ?? 15_000);
    this.loadTimeoutMs = Math.max(5_000, options.loadTimeoutMs ?? 45_000);
  }

  markClosing(): void {
    this.closing = true;
    this.clearLoadDeadline();
  }

  dispose(): void {
    this.disposed = true;
    this.clearLoadDeadline();
  }

  recordSuspend(nowMs = Date.now()): void {
    this.lastSuspendMs = nowMs;
  }

  armLoadDeadline(onTimeout: () => void): void {
    this.clearLoadDeadline();
    if (this.disposed || this.closing) return;
    this.loadTimer = setTimeout(() => {
      this.loadTimer = null;
      if (this.disposed || this.closing) return;
      onTimeout();
    }, this.loadTimeoutMs);
    this.loadTimer.unref?.();
  }

  clearLoadDeadline(): void {
    if (this.loadTimer) {
      clearTimeout(this.loadTimer);
      this.loadTimer = null;
    }
  }

  recordFailure(
    kind: RendererFailureKind,
    detail: string,
    nowMs = Date.now(),
  ): RendererRecoveryDecision {
    if (this.disposed || this.closing) {
      return {action: 'ignored', attempt: 0, delayMs: 0, reason: detail};
    }

    if (
      (kind === 'unresponsive' || kind === 'load-timeout') &&
      nowMs - this.lastSuspendMs <= this.suspendGraceMs
    ) {
      return {
        action: 'ignored',
        attempt: 0,
        delayMs: 0,
        reason: `Skipped post-sleep ${kind}: ${detail}`,
      };
    }

    const cutoff = nowMs - this.windowMs;
    while (
      this.recentFailureTimes.length > 0 &&
      this.recentFailureTimes[0]! < cutoff
    ) {
      this.recentFailureTimes.shift();
    }

    this.recentFailureTimes.push(nowMs);
    const attempt = this.recentFailureTimes.length;
    if (attempt > this.maxAutoReloads) {
      return {
        action: 'exhausted',
        attempt,
        delayMs: 0,
        reason: `${kind}: ${detail}`,
      };
    }

    const delayMs = attempt === 1 ? 400 : 1200;
    return {
      action: 'reload',
      attempt,
      delayMs,
      reason: `${kind}: ${detail}`,
    };
  }
}
