import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {ForgeError} from '../../shared/errors.ts';
import {atomicWriteFileSync} from '../persistence/atomic-file-write.ts';
import {isSafeReapPid, reapProcessTree} from './process-tree-reap.ts';

export interface ProcessGrowthBreakerOptions {
  readonly maxSpawnsInWindow?: number;
  readonly windowMs?: number;
  readonly cooldownMs?: number;
}

export interface ProcessGrowthSnapshot {
  readonly state: 'closed' | 'open';
  readonly recentSpawnCount: number;
  readonly maxSpawnsInWindow: number;
  readonly windowMs: number;
  readonly tripCount: number;
  readonly openUntilMs: number | null;
  readonly lastTripReason: string | null;
}

/**
 * Sliding-window spawn-rate circuit breaker that halts runaway recursive
 * subprocess storms before exhausting OS process limits.
 */
export class ProcessGrowthCircuitBreaker {
  private readonly maxSpawnsInWindow: number;
  private readonly windowMs: number;
  private readonly cooldownMs: number;
  private readonly spawnTimestamps: number[] = [];
  private openUntilMs: number | null = null;
  private tripCount = 0;
  private lastTripReason: string | null = null;

  constructor(options: ProcessGrowthBreakerOptions = {}) {
    this.maxSpawnsInWindow = Math.max(4, options.maxSpawnsInWindow ?? 200);
    this.windowMs = Math.max(500, options.windowMs ?? 10_000);
    this.cooldownMs = Math.max(500, options.cooldownMs ?? 10_000);
  }

  delayForHeadroom(nowMs = Date.now()): number {
    if (this.openUntilMs !== null) return 0;
    const budget = Math.floor(this.maxSpawnsInWindow * 0.9);
    const oldest = this.spawnTimestamps[this.spawnTimestamps.length - budget];
    return oldest === undefined
      ? 0
      : Math.max(0, oldest + this.windowMs + 1 - nowMs);
  }

  recordSpawn(label: string, nowMs = Date.now()): void {
    if (this.openUntilMs !== null) {
      if (nowMs < this.openUntilMs) {
        throw new ForgeError(
          'CONFLICT',
          `Process growth circuit breaker open (${this.lastTripReason ?? label}); retry in ${Math.ceil((this.openUntilMs - nowMs) / 1000)}s.`,
          429,
        );
      }
      this.openUntilMs = null;
      this.spawnTimestamps.length = 0;
    }

    const cutoff = nowMs - this.windowMs;
    while (
      this.spawnTimestamps.length > 0 &&
      this.spawnTimestamps[0]! < cutoff
    ) {
      this.spawnTimestamps.shift();
    }

    this.spawnTimestamps.push(nowMs);
    if (this.spawnTimestamps.length > this.maxSpawnsInWindow) {
      this.tripCount += 1;
      this.openUntilMs = nowMs + this.cooldownMs;
      this.lastTripReason = `${this.spawnTimestamps.length} spawns in ${this.windowMs}ms (last=${label})`;
      throw new ForgeError(
        'CONFLICT',
        `Process growth circuit breaker tripped: ${this.lastTripReason}.`,
        429,
      );
    }
  }

  reset(): void {
    this.spawnTimestamps.length = 0;
    this.openUntilMs = null;
    this.lastTripReason = null;
  }

  snapshot(nowMs = Date.now()): ProcessGrowthSnapshot {
    const cutoff = nowMs - this.windowMs;
    const recentSpawnCount = this.spawnTimestamps.filter(
      t => t >= cutoff,
    ).length;
    const isOpen = this.openUntilMs !== null && nowMs < this.openUntilMs;
    return {
      state: isOpen ? 'open' : 'closed',
      recentSpawnCount,
      maxSpawnsInWindow: this.maxSpawnsInWindow,
      windowMs: this.windowMs,
      tripCount: this.tripCount,
      openUntilMs: isOpen ? this.openUntilMs : null,
      lastTripReason: this.lastTripReason,
    };
  }
}

export const sharedProcessGrowthBreaker = new ProcessGrowthCircuitBreaker();

export interface TrackedChildProcess {
  readonly pid: number;
  readonly imageHint: string;
  readonly label: string;
  readonly startedAt: string;
}

function normalizeImageName(executable: string): string {
  const base = basename(executable.trim()).toLowerCase();
  return base.replace(/\.(exe|cmd|bat)$/i, '');
}

function readLiveProcessImageName(pid: number): string | null {
  try {
    process.kill(pid, 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EPERM') {
      return null;
    }
  }
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'tasklist',
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        {encoding: 'utf8', windowsHide: true, shell: false, timeout: 1_500},
      ).trim();
      const match = /^"([^"]+)"/.exec(out);
      return match?.[1] ? normalizeImageName(match[1]) : null;
    }
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'comm='], {
      encoding: 'utf8',
      shell: false,
      timeout: 1_500,
    }).trim();
    return out ? normalizeImageName(out) : null;
  } catch {
    return null;
  }
}

/**
 * Persists live spawned CLI/sandbox child PIDs with executable image hints so
 * restarts can clean orphaned descendant trees without touching unrelated OS PIDs.
 */
export class ChildProcessRegistry {
  private filePath?: string;
  private readonly entries = new Map<number, TrackedChildProcess>();

  constructor(filePath?: string) {
    this.filePath = filePath;
  }

  configureDiskPath(filePath: string | undefined): void {
    this.filePath = filePath;
  }

  register(pid: number | undefined, executable: string, label: string): void {
    if (
      typeof pid !== 'number' ||
      !Number.isInteger(pid) ||
      !isSafeReapPid(pid)
    ) {
      return;
    }
    this.entries.set(pid, {
      pid,
      imageHint: normalizeImageName(executable),
      label: label.slice(0, 120),
      startedAt: new Date().toISOString(),
    });
    this.flush();
  }

  unregister(pid: number | undefined): void {
    if (typeof pid !== 'number') return;
    if (this.entries.delete(pid)) {
      this.flush();
    }
  }

  listTracked(): readonly TrackedChildProcess[] {
    return [...this.entries.values()];
  }

  async reapOrphansFromDisk(
    verifyImage: (pid: number) => string | null = readLiveProcessImageName,
  ): Promise<number> {
    if (!this.filePath || !existsSync(this.filePath)) return 0;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
    } catch {
      return 0;
    }
    if (!Array.isArray(parsed)) return 0;

    let reaped = 0;
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Partial<TrackedChildProcess>;
      if (
        typeof entry.pid !== 'number' ||
        !Number.isInteger(entry.pid) ||
        entry.pid <= 0 ||
        entry.pid === process.pid ||
        entry.pid === process.ppid
      ) {
        continue;
      }
      const liveImage = verifyImage(entry.pid);
      if (!liveImage) continue;
      const expectedHint =
        typeof entry.imageHint === 'string'
          ? normalizeImageName(entry.imageHint)
          : '';
      if (expectedHint && liveImage !== expectedHint) {
        // PID was recycled by the OS for a different executable; skip safely.
        continue;
      }
      const killed = await reapProcessTree({
        pid: entry.pid,
        exitCode: null,
        signalCode: null,
        kill: signal => process.kill(entry.pid!, signal),
      }).catch(() => false);
      if (killed) reaped += 1;
    }
    this.entries.clear();
    this.flush();
    return reaped;
  }

  private flush(): void {
    if (!this.filePath) return;
    try {
      atomicWriteFileSync(
        this.filePath,
        JSON.stringify([...this.entries.values()], null, 2),
      );
    } catch {
      // Registry write must never crash caller spawn path.
    }
  }
}

export const sharedChildProcessRegistry = new ChildProcessRegistry();
