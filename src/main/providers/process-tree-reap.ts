import {spawn, type ChildProcess} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';

export type ProcessHandle = Pick<
  ChildProcess,
  'pid' | 'kill' | 'exitCode' | 'signalCode'
> & {
  readonly stdin?: NodeJS.WritableStream | null;
  once?(event: 'exit' | 'close', listener: () => void): unknown;
  off?(event: 'exit' | 'close', listener: () => void): unknown;
};

export interface ProcessTreeReapOptions {
  readonly platform?: NodeJS.Platform;
  readonly timeoutMs?: number;
  readonly spawnImpl?: typeof spawn;
  readonly killImpl?: (
    pid: number,
    signal?: NodeJS.Signals | number,
  ) => boolean;
}

const DEFAULT_REAP_TIMEOUT_MS = 3_000;

function hasChildExited(
  child: Pick<ProcessHandle, 'exitCode' | 'signalCode'>,
): boolean {
  return (
    (child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null
  );
}

export function isSafeReapPid(pid: number | undefined): pid is number {
  return (
    typeof pid === 'number' &&
    Number.isInteger(pid) &&
    pid > 0 &&
    pid !== process.pid &&
    pid !== process.ppid
  );
}

function resolveWindowsTaskkill(): string {
  const systemRoot = process.env['SystemRoot'] || 'C:\\Windows';
  const candidate = join(systemRoot, 'System32', 'taskkill.exe');
  return existsSync(candidate) ? candidate : 'taskkill';
}

function endChildStdinQuietly(child: ProcessHandle): void {
  try {
    if (child.stdin && 'destroyed' in child.stdin && !child.stdin.destroyed) {
      child.stdin.end();
    }
  } catch {
    // Best-effort stdin closure before teardown.
  }
}

function killDirectChild(
  child: ProcessHandle,
  signal: NodeJS.Signals,
): boolean {
  try {
    return child.kill(signal);
  } catch {
    return false;
  }
}

function isPidAlive(
  pid: number,
  killImpl: (pid: number, signal?: NodeJS.Signals | number) => boolean,
): boolean {
  try {
    killImpl(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/**
 * Terminates a spawned process and its entire descendant tree.
 * On Windows, invokes `taskkill /PID <pid> /T /F` so `.cmd` shims and nested
 * child processes cannot survive and hold file locks; on POSIX, signals the
 * detached process group (`-pid`) with `pkill -P` fallback.
 */
export async function reapProcessTree(
  child: ProcessHandle,
  options: ProcessTreeReapOptions = {},
): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  const timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_REAP_TIMEOUT_MS);
  const spawnImpl = options.spawnImpl ?? spawn;
  const killImpl = options.killImpl ?? process.kill.bind(process);

  endChildStdinQuietly(child);

  const pid = child.pid;
  if (!isSafeReapPid(pid)) {
    killDirectChild(child, 'SIGKILL');
    return hasChildExited(child);
  }

  if (platform === 'win32') {
    const taskkillOk = await new Promise<boolean>(resolve => {
      let settled = false;
      const done = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!ok && !hasChildExited(child)) {
          killDirectChild(child, 'SIGKILL');
        }
        resolve(ok || hasChildExited(child));
      };

      const timer = setTimeout(() => done(false), timeoutMs);
      timer.unref?.();

      try {
        const killer = spawnImpl(
          resolveWindowsTaskkill(),
          ['/PID', String(pid), '/T', '/F'],
          {stdio: 'ignore', windowsHide: true, shell: false},
        );
        killer.once('error', () => done(false));
        killer.once('exit', code => done(code === 0));
        killer.unref?.();
      } catch {
        done(false);
      }
    });
    return taskkillOk;
  }

  let groupSignaled = false;
  try {
    killImpl(-pid, 'SIGKILL');
    groupSignaled = true;
  } catch {
    // Child may not own a distinct process group; fall through to direct cleanup.
  }

  if (!groupSignaled) {
    try {
      const descendants = spawnImpl('pkill', ['-KILL', '-P', String(pid)], {
        stdio: 'ignore',
        shell: false,
      });
      descendants.on('error', () => undefined);
      descendants.unref?.();
    } catch {
      // Ignore missing pkill; direct kill follows.
    }
    try {
      killImpl(pid, 'SIGKILL');
    } catch {
      // Process may already be gone.
    }
    killDirectChild(child, 'SIGKILL');
  }

  return groupSignaled || !isPidAlive(pid, killImpl);
}

/**
 * Requests graceful termination first, then escalates to full tree reap if the
 * child does not exit within `graceMs`.
 */
export async function stopProcessTree(
  child: ProcessHandle,
  options: ProcessTreeReapOptions & {readonly graceMs?: number} = {},
): Promise<boolean> {
  if (hasChildExited(child)) {
    return true;
  }

  const platform = options.platform ?? process.platform;
  const graceMs = Math.max(0, options.graceMs ?? 250);
  const killImpl = options.killImpl ?? process.kill.bind(process);

  endChildStdinQuietly(child);

  if (graceMs > 0) {
    const pid = child.pid;
    if (platform !== 'win32') {
      if (isSafeReapPid(pid)) {
        try {
          killImpl(-pid, 'SIGTERM');
        } catch {
          killDirectChild(child, 'SIGTERM');
        }
      } else {
        killDirectChild(child, 'SIGTERM');
      }
    }

    await new Promise<void>(resolve => {
      if (hasChildExited(child)) {
        resolve();
        return;
      }
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.off?.('exit', finish);
        child.off?.('close', finish);
        resolve();
      };
      const timer = setTimeout(finish, graceMs);
      timer.unref?.();
      child.once?.('exit', finish);
      child.once?.('close', finish);
    });
  }

  if (hasChildExited(child) && platform !== 'win32') {
    return true;
  }
  return reapProcessTree(child, options);
}
