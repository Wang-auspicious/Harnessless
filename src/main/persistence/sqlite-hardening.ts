import {chmodSync, existsSync, mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_NOMEM = 7;
const SQLITE_READONLY = 8;
const SQLITE_IOERR = 10;
const SQLITE_CORRUPT = 11;
const SQLITE_FULL = 13;
const SQLITE_CANTOPEN = 14;
const SQLITE_NOTADB = 26;

const STORAGE_ERRCODES = new Set([
  SQLITE_BUSY,
  SQLITE_LOCKED,
  SQLITE_NOMEM,
  SQLITE_READONLY,
  SQLITE_IOERR,
  SQLITE_FULL,
  SQLITE_CANTOPEN,
]);

const CONTENTION_MESSAGE_RE =
  /SQLITE_(?:BUSY|LOCKED)|database (?:is )?(?:busy|locked)/i;

export const DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 5000;

export type SqliteErrorKind =
  'contended' | 'corrupt' | 'wal-index-unavailable' | 'storage' | 'unknown';

export interface OpenHardenedDatabaseOptions {
  readonly readOnly?: boolean;
  readonly timeoutMs?: number;
  readonly walMode?: boolean;
  readonly foreignKeys?: boolean;
}

export function extractSqlitePrimaryErrcode(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const raw = 'errcode' in error ? error.errcode : undefined;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw & 0xff : null;
}

export function isSqliteDriverError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'ERR_SQLITE_ERROR'
  );
}

export function isSqliteCorruption(error: unknown): boolean {
  if (!isSqliteDriverError(error)) return false;
  const primary = extractSqlitePrimaryErrcode(error);
  return primary === SQLITE_CORRUPT || primary === SQLITE_NOTADB;
}

export function isTransientSqliteContention(error: unknown): boolean {
  const primary = extractSqlitePrimaryErrcode(error);
  if (primary === SQLITE_BUSY || primary === SQLITE_LOCKED) return true;
  const msg = error instanceof Error ? error.message : String(error);
  return CONTENTION_MESSAGE_RE.test(msg);
}

export function classifySqliteError(
  error: unknown,
  context: {readonly databaseFileExists?: boolean} = {},
): SqliteErrorKind {
  if (isSqliteCorruption(error)) return 'corrupt';
  if (isTransientSqliteContention(error)) return 'contended';
  const primary = extractSqlitePrimaryErrcode(error);
  if (primary === SQLITE_CANTOPEN && context.databaseFileExists) {
    return 'wal-index-unavailable';
  }
  if (primary !== null && STORAGE_ERRCODES.has(primary)) return 'storage';
  return 'unknown';
}

export function hardenSqliteDatabaseFiles(dbPath: string): void {
  if (dbPath === ':memory:' || process.platform === 'win32') {
    return;
  }
  for (const filePath of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (existsSync(filePath)) {
        chmodSync(filePath, 0o600);
      }
    } catch {
      // Network filesystems may reject chmod; never block database startup.
    }
  }
}

export function openHardenedDatabase(
  dbPath: string,
  options: OpenHardenedDatabaseOptions = {},
): DatabaseSync {
  const readOnly = options.readOnly === true;
  const timeoutMs = Math.max(
    0,
    options.timeoutMs ?? DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
  );
  if (dbPath !== ':memory:' && !readOnly) {
    mkdirSync(dirname(dbPath), {recursive: true});
  }

  const db = new DatabaseSync(dbPath, {
    readOnly,
    timeout: timeoutMs,
  });

  try {
    if (!readOnly) {
      db.exec(`PRAGMA busy_timeout = ${timeoutMs};`);
      if (options.walMode !== false && dbPath !== ':memory:') {
        db.exec('PRAGMA journal_mode = WAL;');
        db.exec('PRAGMA synchronous = NORMAL;');
      }
      if (options.foreignKeys !== false) {
        db.exec('PRAGMA foreign_keys = ON;');
      }
      hardenSqliteDatabaseFiles(dbPath);
    }
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // Ignore secondary close failure during init cleanup.
    }
    throw error;
  }
}

export function closeHardenedDatabase(
  db: DatabaseSync,
  options: {readonly readOnly?: boolean; readonly dbPath?: string} = {},
): void {
  if (!options.readOnly) {
    try {
      db.exec('PRAGMA wal_checkpoint(PASSIVE);');
    } catch {
      // Best-effort WAL reclaim; active readers or non-WAL databases may skip.
    }
    try {
      db.exec('PRAGMA optimize;');
    } catch {
      // Best-effort planner statistics refresh.
    }
  }
  try {
    db.close();
  } finally {
    if (options.dbPath && !options.readOnly) {
      hardenSqliteDatabaseFiles(options.dbPath);
    }
  }
}

export function withSqliteContentionRetry<T>(
  fn: () => T,
  options: {readonly maxAttempts?: number; readonly baseDelayMs?: number} = {},
): T {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 4);
  const baseDelayMs = Math.max(5, options.baseDelayMs ?? 15);
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return fn();
    } catch (error) {
      lastError = error;
      if (!isTransientSqliteContention(error) || attempt >= maxAttempts) {
        throw error;
      }
      const waitMs = baseDelayMs * attempt;
      const deadline = Date.now() + waitMs;
      while (Date.now() < deadline) {
        // Bounded short synchronous backoff for node:sqlite contention.
      }
    }
  }
  throw lastError;
}
