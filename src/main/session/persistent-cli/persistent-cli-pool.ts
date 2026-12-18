import {resolve} from 'node:path';
import type {HostControlToolDefinition} from '../../providers/host-control-plane-bridge.ts';
import type {LocalCliId} from '../../providers/local-cli-discovery.ts';
import {sharedProcessGrowthBreaker} from '../../providers/process-growth-breaker.ts';
import {
  startHostToolBridgeServer,
  type HostToolBridgeHandle,
  type StartHostToolBridgeOptions,
} from '../host-tool-bridge-server.ts';
import {ClaudePersistentSession} from './claude-persistent-session.ts';
import {
  CodexAppServerSession,
  PersistentCliUnsupportedError,
} from '../../codex/codex-app-server-session.ts';
import {
  buildPersistentIdentity,
  type PersistentCliHandle,
  type PersistentCliId,
  type PersistentCliLaunchSpec,
} from './persistent-cli-types.ts';
import {PiPersistentSession} from './pi-persistent-session.ts';

export function isPersistentCliId(cliId: LocalCliId): cliId is PersistentCliId {
  return cliId === 'pi' || cliId === 'codex' || cliId === 'claude';
}

interface PooledEntry {
  readonly key: string;
  readonly cwd: string;
  readonly handle: PersistentCliHandle;
  readonly bridge: HostToolBridgeHandle | null;
}

export interface PersistentCliPoolOptions {
  readonly idleTtlMs?: number;
  readonly sweepIntervalMs?: number;
  readonly createHandle?: (
    spec: PersistentCliLaunchSpec,
  ) => PersistentCliHandle;
  readonly startBridge?: typeof startHostToolBridgeServer;
}

export interface AcquirePersistentCliInput {
  readonly spec: Omit<PersistentCliLaunchSpec, 'hostBridge' | 'extraEnv'>;
  readonly dataDir: string;
  readonly sessionId: string;
  readonly hostTools: readonly HostControlToolDefinition[];
  readonly onToolCall: StartHostToolBridgeOptions['onToolCall'];
  readonly extraEnv?: Readonly<Record<string, string>>;
}

export interface AcquiredPersistentCli {
  readonly handle: PersistentCliHandle;
  readonly bridge: HostToolBridgeHandle | null;
  readonly reused: boolean;
}

const DEFAULT_IDLE_TTL_MS = 15 * 60_000;
const DEFAULT_SWEEP_INTERVAL_MS = 60_000;

function defaultCreateHandle(
  spec: PersistentCliLaunchSpec,
): PersistentCliHandle {
  if (spec.cliId === 'pi') return new PiPersistentSession(spec);
  if (spec.cliId === 'codex') return new CodexAppServerSession(spec);
  return new ClaudePersistentSession(spec);
}

export class NativeWriterBusyError extends Error {}

/**
 * Manages long-lived native CLI connections (Pi RPC, Codex app-server, Claude
 * stream-json) alongside their turn-routed host tool bridges.
 * Handles reuse, identity change rebuilds, live steering, graceful interrupts,
 * idle TTL eviction, protocol-unsupported fallback tracking, and clean shutdown.
 */
export class PersistentCliPool {
  private readonly acquiring = new Map<string, Promise<void>>();
  private readonly entries = new Map<string, PooledEntry>();
  private readonly unsupportedClis = new Set<PersistentCliId>();
  private readonly idleTtlMs: number;
  private readonly createHandle: (
    spec: PersistentCliLaunchSpec,
  ) => PersistentCliHandle;
  private readonly startBridge: typeof startHostToolBridgeServer;
  private readonly sweepTimer: ReturnType<typeof setInterval>;
  private disposed = false;
  private closing?: Promise<void>;

  constructor(options: PersistentCliPoolOptions = {}) {
    this.idleTtlMs = Math.max(5_000, options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS);
    this.createHandle = options.createHandle ?? defaultCreateHandle;
    this.startBridge = options.startBridge ?? startHostToolBridgeServer;
    const sweepMs = Math.max(
      1_000,
      options.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS,
    );
    this.sweepTimer = setInterval(() => {
      void this.evictIdle();
    }, sweepMs);
    this.sweepTimer.unref?.();
  }

  isProtocolUnsupported(cliId: PersistentCliId): boolean {
    return this.unsupportedClis.has(cliId);
  }

  markProtocolUnsupported(cliId: PersistentCliId): void {
    this.unsupportedClis.add(cliId);
  }

  getActive(key: string): PersistentCliHandle | null {
    const entry = this.entries.get(key);
    if (!entry || !entry.handle.isAlive) return null;
    return entry.handle;
  }

  listDiagnostics(): readonly {
    readonly key: string;
    readonly cwd: string;
    readonly cliId: PersistentCliId;
    readonly isAlive: boolean;
    readonly isRunning: boolean;
    readonly providerSessionId?: string;
    readonly lastUsedAt: number;
  }[] {
    return [...this.entries.values()].map(entry => ({
      key: entry.key,
      cwd: entry.cwd,
      cliId: entry.handle.cliId,
      isAlive: entry.handle.isAlive,
      isRunning: entry.handle.isRunning,
      providerSessionId: entry.handle.providerSessionId,
      lastUsedAt: entry.handle.lastUsedAt,
    }));
  }

  hasRunningSessionInside(dirPath: string): boolean {
    const normalize = (p: string): string => {
      const resolved = resolve(p);
      return process.platform === 'win32'
        ? resolved.replace(/\\/g, '/').toLowerCase()
        : resolved;
    };
    const rootKey = normalize(dirPath);
    for (const entry of this.entries.values()) {
      if (!entry.handle.isAlive || !entry.handle.isRunning) continue;
      const entryKey = normalize(entry.cwd);
      if (entryKey === rootKey || entryKey.startsWith(`${rootKey}/`)) {
        return true;
      }
    }
    return false;
  }

  async acquire(
    input: AcquirePersistentCliInput,
  ): Promise<AcquiredPersistentCli> {
    const key = input.spec.key;
    if (this.acquiring.has(key) || this.getActive(key)?.isRunning)
      throw new NativeWriterBusyError(
        'Native thread busy: already has an active writer. Wait for its receipt before retrying.',
      );
    let release!: () => void;
    this.acquiring.set(
      key,
      new Promise<void>(resolve => {
        release = resolve;
      }),
    );
    try {
      return await this.acquireIdle(input);
    } finally {
      this.acquiring.delete(key);
      release();
    }
  }

  private async acquireIdle(
    input: AcquirePersistentCliInput,
  ): Promise<AcquiredPersistentCli> {
    if (this.disposed) {
      throw new Error('Persistent CLI pool has been disposed.');
    }
    const {spec} = input;
    if (this.unsupportedClis.has(spec.cliId)) {
      throw new PersistentCliUnsupportedError(
        spec.cliId,
        `Persistent transport disabled for ${spec.cliId} after earlier unsupported probe.`,
      );
    }

    const expectedIdentity = buildPersistentIdentity({
      ...spec,
      hostBridge:
        input.hostTools.length > 0
          ? {daemonUrl: '', sessionId: input.sessionId}
          : undefined,
    });

    const existing = this.entries.get(spec.key);
    if (
      existing &&
      existing.handle.isAlive &&
      existing.handle.identity === expectedIdentity &&
      !existing.handle.isRunning
    ) {
      existing.bridge?.setToolCallHandler(input.onToolCall);
      return {
        handle: existing.handle,
        bridge: existing.bridge,
        reused: true,
      };
    }

    if (existing) {
      await this.invalidate(spec.key);
    }

    let bridge: HostToolBridgeHandle | null = null;
    if (input.hostTools.length > 0) {
      bridge = await this.startBridge({
        dataDir: input.dataDir,
        sessionId: input.sessionId,
        cliId: spec.cliId,
        tools: input.hostTools,
        onToolCall: input.onToolCall,
      });
    }

    try {
      if (this.disposed)
        throw new Error('Persistent CLI pool has been disposed.');
      sharedProcessGrowthBreaker.recordSpawn(`persistent:${spec.cliId}`);
      const fullSpec: PersistentCliLaunchSpec = {
        ...spec,
        ...(bridge ? {hostBridge: bridge.config} : {}),
        extraEnv: {
          ...(bridge ? bridge.env : {}),
          ...(input.extraEnv ?? {}),
        },
      };
      const handle = this.createHandle(fullSpec);
      this.entries.set(spec.key, {
        key: spec.key,
        cwd: spec.cwd,
        handle,
        bridge,
      });
      return {handle, bridge, reused: false};
    } catch (error) {
      if (bridge) {
        await bridge.close().catch(() => {});
      }
      if (error instanceof PersistentCliUnsupportedError) {
        this.unsupportedClis.add(spec.cliId);
      }
      throw error;
    }
  }

  getAliveHandle(key: string): PersistentCliHandle | null {
    const entry = this.entries.get(key);
    return entry && entry.handle.isAlive ? entry.handle : null;
  }

  findAliveHandleByPrefix(sessionId: string): PersistentCliHandle | null {
    const prefix = `${sessionId}::`;
    for (const [key, entry] of this.entries.entries()) {
      if (
        (key === sessionId || key.startsWith(prefix)) &&
        entry.handle.isAlive
      ) {
        return entry.handle;
      }
    }
    return null;
  }

  async steer(key: string, text: string): Promise<boolean> {
    const entry = this.entries.get(key);
    if (!entry || !entry.handle.isAlive || !entry.handle.isRunning) {
      return false;
    }
    return await entry.handle.steer(text);
  }

  async interrupt(
    key: string,
    graceMs = 2_500,
  ): Promise<'graceful' | 'reaped' | 'idle'> {
    const entry = this.entries.get(key);
    if (!entry) return 'idle';
    const outcome = await entry.handle.interrupt(graceMs);
    if (outcome === 'reaped' || !entry.handle.isAlive) {
      await this.invalidate(key);
    }
    return outcome;
  }

  async interruptBySessionPrefix(
    sessionId: string,
    graceMs = 2_500,
  ): Promise<boolean> {
    const prefix = `${sessionId}::`;
    const matchingKeys = [...this.entries.keys()].filter(
      key => key === sessionId || key.startsWith(prefix),
    );
    if (matchingKeys.length === 0) return false;
    const results = await Promise.all(
      matchingKeys.map(key => this.interrupt(key, graceMs)),
    );
    return results.some(outcome => outcome !== 'idle');
  }

  async invalidate(key: string): Promise<void> {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    await Promise.allSettled([
      entry.handle.close(),
      entry.bridge?.close() ?? Promise.resolve(),
    ]);
  }

  async invalidateBySessionPrefix(sessionId: string): Promise<number> {
    const prefix = `${sessionId}::`;
    const matchingKeys = [...this.entries.keys()].filter(
      key => key === sessionId || key.startsWith(prefix),
    );
    if (matchingKeys.length === 0) return 0;
    await Promise.allSettled(matchingKeys.map(key => this.invalidate(key)));
    return matchingKeys.length;
  }

  /**
   * Live-switches permission mode on matching warm CLI handles when supported
   * (e.g. Claude `set_permission_mode` control request, Codex per-turn policy);
   * otherwise cleanly invalidates the handle so the next turn respawns with
   * the new native CLI flags while preserving session resume history.
   */
  async applyPermissionModeByPrefix(
    sessionId: string,
    mode: import('../../../shared/cli-permission-mode.ts').CliPermissionMode,
  ): Promise<{readonly appliedLive: number; readonly invalidated: number}> {
    const prefix = `${sessionId}::`;
    const matchingKeys = [...this.entries.keys()].filter(
      key => key === sessionId || key.startsWith(prefix),
    );
    let appliedLive = 0;
    let invalidated = 0;
    for (const key of matchingKeys) {
      const entry = this.entries.get(key);
      if (!entry) continue;
      if (
        entry.handle.isAlive &&
        typeof entry.handle.setPermissionMode === 'function'
      ) {
        const ok = await entry.handle
          .setPermissionMode(mode)
          .catch(() => false);
        if (ok) {
          appliedLive += 1;
          continue;
        }
      }
      await this.invalidate(key);
      invalidated += 1;
    }
    return {appliedLive, invalidated};
  }

  async invalidateAll(): Promise<number> {
    const keys = [...this.entries.keys()];
    if (keys.length === 0) return 0;
    await Promise.allSettled(keys.map(key => this.invalidate(key)));
    return keys.length;
  }

  async evictIdle(nowMs = Date.now()): Promise<number> {
    const staleKeys: string[] = [];
    for (const [key, entry] of this.entries.entries()) {
      if (!entry.handle.isAlive) {
        staleKeys.push(key);
        continue;
      }
      if (
        !entry.handle.isRunning &&
        nowMs - entry.handle.lastUsedAt >= this.idleTtlMs
      ) {
        staleKeys.push(key);
      }
    }
    for (const key of staleKeys) {
      await this.invalidate(key);
    }
    return staleKeys.length;
  }

  closeAll(): Promise<void> {
    if (this.closing) return this.closing;
    this.disposed = true;
    clearInterval(this.sweepTimer);
    this.closing = Promise.allSettled([
      ...this.acquiring.values(),
      ...[...this.entries.keys()].map(key => this.invalidate(key)),
    ]).then(() => undefined);
    return this.closing;
  }
}
