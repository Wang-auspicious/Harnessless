import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  formatDoctorReport,
  runEnvironmentDoctor,
} from '../../src/cli/environment-doctor.ts';
import {runForgeOrchCli} from '../../src/cli/harnessless.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

test('harnessless doctor inspects Git repo, stale index.lock pruning, non-Git workspace, SQLite WAL, and live daemon eventLoop', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-doctor-'));
  const gitRepo = join(scratch, 'git-repo');
  const plainDir = join(scratch, 'non-git-folder');
  const dataDir = join(scratch, 'data');
  mkdirSync(gitRepo, {recursive: true});
  mkdirSync(plainDir, {recursive: true});
  mkdirSync(dataDir, {recursive: true});

  execFileSync('git', ['-c', 'gc.auto=0', 'init'], {
    cwd: gitRepo,
    stdio: 'ignore',
  });

  const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    const dbPath = join(dataDir, 'harnessless.sqlite');

    // 1. Healthy Git repo + live SQLite + live daemon eventLoop
    const healthy = await runEnvironmentDoctor({
      workspacePath: gitRepo,
      dbPath,
      apiUrl: runtime.httpServer.apiBaseUrl,
      apiToken: runtime.httpServer.sessionToken,
      skipCliProbe: true,
    });
    assert.equal(healthy.ok, true, formatDoctorReport(healthy));
    assert.equal(healthy.summary.fail, 0);
    assert.equal(
      healthy.checks.find(c => c.id === 'git-workspace')?.status,
      'pass',
    );
    assert.equal(
      healthy.checks.find(c => c.id === 'sqlite-store')?.status,
      'pass',
    );
    assert.equal(
      healthy.checks.find(c => c.id === 'daemon-runtime')?.status,
      'pass',
    );

    // 2. Non-Git folder workspace passes cleanly
    const nonGit = await runEnvironmentDoctor({
      workspacePath: plainDir,
      skipCliProbe: true,
    });
    assert.equal(nonGit.ok, true);
    assert.match(
      nonGit.checks.find(c => c.id === 'git-workspace')?.detail ?? '',
      /Non-Git folder workspace/,
    );

    // 3. Stale .git/index.lock warns by default and prunes when --prune-stale-git-lock is set
    const lockPath = join(gitRepo, '.git', 'index.lock');
    writeFileSync(lockPath, 'stale', 'utf8');
    const oldDate = new Date(Date.now() - 60_000);
    utimesSync(lockPath, oldDate, oldDate);

    const warned = await runEnvironmentDoctor({
      workspacePath: gitRepo,
      skipCliProbe: true,
    });
    assert.equal(
      warned.checks.find(c => c.id === 'git-workspace')?.status,
      'warn',
    );
    assert.equal(existsSync(lockPath), true);

    const pruned = await runEnvironmentDoctor({
      workspacePath: gitRepo,
      pruneStaleGitLock: true,
      skipCliProbe: true,
    });
    assert.equal(
      pruned.checks.find(c => c.id === 'git-workspace')?.status,
      'pass',
    );
    assert.equal(existsSync(lockPath), false);

    // 4. CLI exit code returns 1 on failing DB check and 0 on healthy check
    const origWrite = process.stdout.write.bind(process.stdout);
    const chunks: string[] = [];
    process.stdout.write = ((chunk: string) => {
      chunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const badCode = await runForgeOrchCli([
        'doctor',
        '--workspace',
        gitRepo,
        '--db',
        join(scratch, 'missing.sqlite'),
        '--skip-cli-probe',
        '--json',
      ]);
      assert.equal(badCode, 1);

      const goodCode = await runForgeOrchCli([
        'doctor',
        '--workspace',
        gitRepo,
        '--db',
        dbPath,
        '--skip-cli-probe',
        '--json',
      ]);
      assert.equal(goodCode, 0);
    } finally {
      process.stdout.write = origWrite;
    }
    const parsedGood = JSON.parse(chunks.at(-1) ?? '{}') as {ok?: boolean};
    assert.equal(parsedGood.ok, true);
  } finally {
    await runtime.stop();
    await rm(scratch, {recursive: true, force: true});
  }
});
