import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readdirSync} from 'node:fs';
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
import {atomicWriteFileSync} from '../../src/main/persistence/atomic-file-write.ts';
import {
  HostSecretVault,
  registerElectronSafeStorage,
} from '../../src/main/daemon/secret-vault.ts';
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

test('ForgeStore offloads WAL passive checkpoint to worker thread and closes cleanly', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-wal-worker-'));
  const dbPath = join(scratch, 'wal.sqlite');
  const store = new ForgeStore(dbPath, {walThresholdBytes: 4_096});
  try {
    store.db.exec('CREATE TABLE bench_wal (id INTEGER PRIMARY KEY, body TEXT)');
    const stmt = store.db.prepare('INSERT INTO bench_wal (body) VALUES (?)');
    const pad = 'A'.repeat(2048);
    store.atomic(() => {
      for (let i = 0; i < 40; i += 1) {
        stmt.run(`${i}:${pad}`);
      }
    });

    const result = await store.checkpointWalNow();
    assert.equal(result.ok, true, result.error ?? 'checkpoint failed');
    assert.ok(result.checkpointedPages >= 1);
    const diag = store.walDiagnostics();
    assert.equal(diag.enabled, true);
    assert.equal(diag.inFlight, false);
    assert.equal(diag.checkpointsCompleted, 1);
  } finally {
    await store.closeAsync();
    await rm(scratch, {recursive: true, force: true});
  }
});

test('atomicWriteFileSync and HostSecretVault preserve unreadable sealed keys on unrelated updates', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-vault-acl-'));
  const vaultPath = join(scratch, 'secrets.vault.json');

  const sealedPrefix = 'sealed:';
  const sealAdapter = {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) =>
      Buffer.from(`${sealedPrefix}${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => {
      const text = buf.toString('utf8');
      if (!text.startsWith(sealedPrefix)) {
        throw new Error('Foreign profile key');
      }
      return text.slice(sealedPrefix.length);
    },
  };

  try {
    atomicWriteFileSync(join(scratch, 'atomic.txt'), 'hello-atomic', {
      mode: 0o600,
    });
    assert.equal(existsSync(join(scratch, 'atomic.txt')), true);
    assert.equal(
      readdirSync(scratch).some(name => name.endsWith('.tmp')),
      false,
    );

    registerElectronSafeStorage(sealAdapter);
    const vault1 = new HostSecretVault(vaultPath);
    vault1.setApiKey('openai', 'sk-secret-alpha');

    // Simulate temporary decryption mismatch (sealed on another profile/session) while updating another key.
    registerElectronSafeStorage({
      isEncryptionAvailable: () => true,
      encryptString: (plain: string) => Buffer.from(`other:${plain}`, 'utf8'),
      decryptString: () => {
        throw new Error('Cannot decrypt prior entry');
      },
    });
    const vault2 = new HostSecretVault(vaultPath);
    assert.deepEqual(vault2.getUnreadableProviders(), ['openai']);
    vault2.setApiKey('deepseek', 'sk-secret-beta');

    // Restore original seal context: openai must still be recoverable alongside deepseek's raw ciphertext.
    registerElectronSafeStorage(sealAdapter);
    const vault3 = new HostSecretVault(vaultPath);
    assert.equal(vault3.getRawApiKey('openai'), 'sk-secret-alpha');
  } finally {
    registerElectronSafeStorage(null);
    await rm(scratch, {recursive: true, force: true});
  }
});
