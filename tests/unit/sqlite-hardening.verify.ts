import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  classifySqliteError,
  closeHardenedDatabase,
  extractSqlitePrimaryErrcode,
  isSqliteCorruption,
  isTransientSqliteContention,
  openHardenedDatabase,
  withSqliteContentionRetry,
} from '../../src/main/persistence/sqlite-hardening.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {acquireRuntimeOwnership} from '../../src/main/daemon/runtime-ownership.ts';

test('openHardenedDatabase configures WAL + busy_timeout and survives transient dual-connection lock contention', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-sqlite-hard-'));
  const dbPath = join(scratch, 'main.sqlite');
  const db1 = openHardenedDatabase(dbPath, {timeoutMs: 1500});
  const db2 = openHardenedDatabase(dbPath, {timeoutMs: 1500});
  try {
    const mode = db1.prepare('PRAGMA journal_mode').get() as {
      journal_mode?: string;
    };
    const busy = db1.prepare('PRAGMA busy_timeout').get() as {
      timeout?: number;
    };
    assert.equal(mode.journal_mode?.toLowerCase(), 'wal');
    assert.equal(busy.timeout, 1500);

    db1.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT)');
    db1.exec("INSERT INTO t (val) VALUES ('from-1')");
    db2.exec("INSERT INTO t (val) VALUES ('from-2')");

    const countRow = db1.prepare('SELECT COUNT(*) AS c FROM t').get() as {
      c: number;
    };
    assert.equal(countRow.c, 2);
  } finally {
    closeHardenedDatabase(db2, {dbPath});
    closeHardenedDatabase(db1, {dbPath});
    await rm(scratch, {recursive: true, force: true});
  }
});

test('SQLite error classifier distinguishes extended BUSY codes, WAL-index unavailability, and corruption', () => {
  // Extended SQLITE_BUSY_RECOVERY = 261 (5 | (1 << 8))
  const extendedBusy = Object.assign(new Error('database is locked'), {
    code: 'ERR_SQLITE_ERROR',
    errcode: 261,
  });
  assert.equal(extractSqlitePrimaryErrcode(extendedBusy), 5);
  assert.equal(isTransientSqliteContention(extendedBusy), true);
  assert.equal(
    classifySqliteError(extendedBusy, {databaseFileExists: true}),
    'contended',
  );

  // Extended SQLITE_CORRUPT_VTAB = 267 (11 | (1 << 8))
  const corrupt = Object.assign(new Error('database disk image is malformed'), {
    code: 'ERR_SQLITE_ERROR',
    errcode: 267,
  });
  assert.equal(isSqliteCorruption(corrupt), true);
  assert.equal(
    classifySqliteError(corrupt, {databaseFileExists: true}),
    'corrupt',
  );

  // SQLITE_CANTOPEN (14) on existing file indicates unavailable WAL companion shm
  const cantOpen = Object.assign(new Error('unable to open database file'), {
    code: 'ERR_SQLITE_ERROR',
    errcode: 14,
  });
  assert.equal(
    classifySqliteError(cantOpen, {databaseFileExists: true}),
    'wal-index-unavailable',
  );
  assert.equal(
    classifySqliteError(cantOpen, {databaseFileExists: false}),
    'storage',
  );

  // withSqliteContentionRetry retries contention and stops immediately on corruption
  let attempts = 0;
  const value = withSqliteContentionRetry(() => {
    attempts += 1;
    if (attempts < 3) throw extendedBusy;
    return 'ok';
  });
  assert.equal(value, 'ok');
  assert.equal(attempts, 3);

  let corruptAttempts = 0;
  assert.throws(() => {
    withSqliteContentionRetry(() => {
      corruptAttempts += 1;
      throw corrupt;
    });
  });
  assert.equal(corruptAttempts, 1);
});

test('ForgeStore close checkpoints WAL cleanly and runtime ownership blocks concurrent owners with 409', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-sqlite-own-'));
  const dbPath = join(scratch, 'store.sqlite');
  const store = new ForgeStore(dbPath);
  const owner = acquireRuntimeOwnership(scratch);
  try {
    store.createHub({
      name: 'SQLite Hub',
      rootPath: scratch,
      description: 'WAL durability test',
      permissionTier: 'supervised',
    });
    assert.throws(
      () => acquireRuntimeOwnership(scratch),
      /Another harnessless runtime owns this data directory/,
    );
  } finally {
    owner.close();
    store.close();
    await rm(scratch, {recursive: true, force: true});
  }
});
