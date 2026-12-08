import {execFile, execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import {dirname} from 'node:path';

export interface AtomicWriteOptions {
  readonly mode?: number;
  readonly maxRenameRetries?: number;
  readonly baseRetryDelayMs?: number;
  readonly restrictToOwner?: boolean;
}

const TRANSIENT_RENAME_ERRCODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function waitSyncBounded(ms: number): void {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    // Bounded synchronous backoff for transient Windows AV/indexer file locks.
  }
}

/**
 * Resolves the current Windows user principal (`DOMAIN\User` or `User`) cleanly
 * without invoking a shell.
 */
function resolveWindowsPrincipal(): string | null {
  const username = process.env['USERNAME']?.trim();
  if (!username) return null;
  const domain = process.env['USERDOMAIN']?.trim();
  return domain ? `${domain}\\${username}` : username;
}

/**
 * Tightens file permissions to the current OS user only.
 * POSIX uses mode 0o600; Windows removes inherited ACLs via `icacls` with `shell: false`.
 */
export function restrictFileToCurrentUserSync(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  if (process.platform !== 'win32') {
    try {
      chmodSync(filePath, 0o600);
      return true;
    } catch {
      return false;
    }
  }
  const principal = resolveWindowsPrincipal();
  if (!principal) return false;
  try {
    execFileSync(
      'icacls',
      [filePath, '/inheritance:r', '/grant:r', `${principal}:F`],
      {stdio: 'ignore', windowsHide: true, shell: false, timeout: 3_000},
    );
    return true;
  } catch {
    return false;
  }
}

export function restrictFileToCurrentUserAsync(filePath: string): void {
  if (!existsSync(filePath)) return;
  if (process.platform !== 'win32') {
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Ignore chmod errors on network filesystems.
    }
    return;
  }
  const principal = resolveWindowsPrincipal();
  if (!principal) return;
  try {
    const child = execFile(
      'icacls',
      [filePath, '/inheritance:r', '/grant:r', `${principal}:F`],
      {windowsHide: true, shell: false, timeout: 3_000},
      () => undefined,
    );
    child.unref?.();
  } catch {
    // Best-effort ACL restriction must not break callers.
  }
}

/**
 * Atomically writes `content` via a unique temp file + fd fsync + bounded
 * Windows rename retries so crashes or AV scanners never leave partial files.
 */
export function atomicWriteFileSync(
  targetPath: string,
  content: string | Uint8Array,
  options: AtomicWriteOptions = {},
): void {
  mkdirSync(dirname(targetPath), {recursive: true});
  const mode = options.mode ?? 0o600;
  const maxRetries = Math.max(1, options.maxRenameRetries ?? 5);
  const baseDelayMs = Math.max(5, options.baseRetryDelayMs ?? 20);
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;

  try {
    const fd = openSync(tmpPath, 'w', mode);
    try {
      const buf =
        typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
      let offset = 0;
      while (offset < buf.length) {
        offset += writeSync(fd, buf, offset, buf.length - offset);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }

    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
      try {
        renameSync(tmpPath, targetPath);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException)?.code ?? '';
        if (
          process.platform !== 'win32' ||
          !TRANSIENT_RENAME_ERRCODES.has(code) ||
          attempt >= maxRetries
        ) {
          throw err;
        }
        waitSyncBounded(baseDelayMs * attempt);
      }
    }
    if (lastErr) {
      throw lastErr;
    }

    if (options.restrictToOwner) {
      restrictFileToCurrentUserSync(targetPath);
    }
  } catch (err) {
    try {
      rmSync(tmpPath, {force: true});
    } catch {
      // Ignore cleanup failure for stale temp file.
    }
    throw err;
  }
}
