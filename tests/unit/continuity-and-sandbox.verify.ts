/**
 * Verification Gate 2: Real Git Worktree Isolation, Rescue-Backed Physical
 * Checkpoint Rewind, Scoped `forge_station` MCP Token Auth, and Secret Scrubbing.
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {GitWorktreeManager} from '../../src/main/git/git-worktree.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';

import {withVerificationDirectory} from '../../src/main/verification/sandbox/verification-directory.ts';

it('checks the whole verification chain before starting a project script', async () => {
  await withVerificationDirectory('task-check', async root => {
    const runner = new SandboxProcessRunner();
    const verify = (cmd: string) =>
      runner.runCommandString(cmd, root, 12000, [], undefined, {
        repositoryRoot: root,
      });
    const source = join(root, 'entry.cjs');
    const marker = join(root, 'ran');
    writeFileSync(
      source,
      "require('node:fs').writeFileSync('ran',process.env.BROWSER+' '+process.env.PLAYWRIGHT_HTML_OPEN)",
    );
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({scripts: {qa: 'node entry.cjs --headed'}}),
    );
    await assert.rejects(verify('node entry.cjs && npm run qa'), /后台运行/);
    assert.ok(!existsSync(marker));
    const result = await verify('node entry.cjs');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(readFileSync(marker, 'utf8'), 'none never');
  });
});

it(
  'a finished Windows browser check releases a server orphaned by its launcher',
  {
    skip: process.platform !== 'win32',
  },
  async () => {
    await withVerificationDirectory('task-check', async root => {
      const project = join(root, '测试 & server');
      const held = join(project, 'held');
      mkdirSync(held, {recursive: true});
      writeFileSync(
        join(held, 'server.cjs'),
        "require('node:fs').writeFileSync('child.pid', String(process.pid)); setTimeout(() => {}, 7000);",
      );
      writeFileSync(
        join(project, 'launch.cjs'),
        [
          "const {spawn} = require('node:child_process');",
          "const child = spawn(process.env.ComSpec, ['/d','/c','node','server.cjs'], {cwd: 'held', stdio: 'ignore', windowsHide: true});",
          "const probe = setInterval(() => { if (require('node:fs').existsSync('held/child.pid')) { clearInterval(probe); child.kill(); } }, 20);",
          'console.log(JSON.stringify(process.argv.slice(2)));',
          "console.error('failed browser check');",
          'process.exitCode = 7;',
        ].join('\n'),
      );
      const args = ['测试 空格', 'a&b', 'value"arg', 'end\\', '', 'x%TEMP%'];
      const result = await new SandboxProcessRunner().run({
        executable: process.execPath,
        args: ['launch.cjs', ...args],
        cwd: project,
        browserTest: true,
        timeoutMs: 12000,
      });
      assert.equal(result.exitCode, 7, result.stderr);
      assert.match(result.stderr, /failed browser check/);
      assert.deepEqual(JSON.parse(result.stdout), args);
      const pid = Number(readFileSync(join(held, 'child.pid'), 'utf8'));
      assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'});
      rmSync(held, {recursive: true, maxRetries: 3, retryDelay: 80});
    });
  },
);

it('retires the finished check without deleting another check or a nested working tree', async t => {
  await withVerificationDirectory('task-check', async active => {
    const input = join(active, 'source.ts');
    writeFileSync(input, 'active');
    let finished = '';
    await assert.rejects(
      withVerificationDirectory('source-check', async dir => {
        finished = dir;
        writeFileSync(join(dir, 'diagnostics'), 'check failed');
        throw Error('check failed');
      }),
      /check failed/,
    );
    assert.equal(existsSync(finished), false);
    assert.equal(readFileSync(input, 'utf8'), 'active');
  });

  const path = await withVerificationDirectory('task-check', async dir => {
    const checkout = join(dir, 'project');
    mkdirSync(checkout);
    writeFileSync(join(checkout, '.git'), 'gitdir: ../../metadata');
    writeFileSync(join(checkout, 'work.ts'), 'uncommitted');
    return dir;
  });
  t.after(() => rmSync(path, {recursive: true, force: true}));
  assert.equal(
    readFileSync(join(path, 'project', 'work.ts'), 'utf8'),
    'uncommitted',
  );
});

describe('Git Worktree Sandbox & Rescue Rollback', () => {
  it('keeps a complete Git tree when drafting a single document beside large assets', async t => {
    const root = mkdtempSync(join(tmpdir(), 'draft-checkout-'));
    t.after(() => rmSync(root, {recursive: true, force: true}));
    const repoPath = join(root, 'project');
    const worktreesRoot = join(root, 'trees');
    const runner = new SandboxProcessRunner();
    const version = await runner.run({
      executable: 'git',
      args: ['version'],
      cwd: root,
    });
    if (/^git version 2\.(?:[0-9]|[12][0-9]|3[0-5])\./.test(version.stdout)) {
      t.skip('Sparse draft checkout requires Git 2.36 or newer');
      return;
    }
    const manager = new GitWorktreeManager(runner);
    const file = 'docs/changes/demo/tasks.md';
    const asset = 'art/卷一/scan 01.png';
    mkdirSync(join(repoPath, 'docs/changes/demo'), {recursive: true});
    mkdirSync(join(repoPath, 'art/卷一'), {recursive: true});
    writeFileSync(join(repoPath, '.gitattributes'), '*.md text eol=lf\n');
    writeFileSync(join(repoPath, file), 'Draft\n');
    writeFileSync(join(repoPath, asset), Buffer.alloc(1024 * 1024, 42));
    const provision = (changeCode: string, checkout: 'draft' | 'full') =>
      manager.provisionWorktree({
        repoPath,
        worktreesRoot,
        repoId: 'project',
        changeCode,
        checkout,
      });
    const draft = await provision('plan', 'draft');
    assert.equal(existsSync(join(draft.worktreePath, asset)), false);
    assert.equal(
      readFileSync(join(draft.worktreePath, file), 'utf8'),
      'Draft\n',
    );
    writeFileSync(join(draft.worktreePath, file), 'Revised\n');
    const change = await manager.createCheckpoint({
      worktreePath: draft.worktreePath,
      changeCode: 'plan',
      nodeCode: 'draft',
      message: 'docs: revise tasks',
    });
    assert.deepEqual(change.changedFiles, [file]);
    const full = await provision('code', 'full');
    assert.equal(existsSync(join(full.worktreePath, asset)), true);
    assert.equal(readFileSync(join(repoPath, file), 'utf8'), 'Draft\n');
    mkdirSync(join(draft.worktreePath, 'art/卷一'), {recursive: true});
    writeFileSync(join(draft.worktreePath, asset), 'external edit');
    assert.ok(
      (await manager.snapshotWorkingTree(draft.worktreePath)).includes(asset),
    );
  });

  it('provisions isolated worktrees, blocks path traversal, and preserves rescue ref on rewind', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'harnessless-verify-sbx-'));
    const repoPath = join(tempRoot, 'service-repo');
    const wtRoot = join(tempRoot, 'worktrees');
    const runner = new SandboxProcessRunner();
    const worktrees = new GitWorktreeManager(runner);

    try {
      // Verify symlink/traversal confinement rejects ../ escape
      assert.throws(
        () => worktrees.resolveInside(wtRoot, '../../outside-secret.txt'),
        /SANDBOX_ESCAPE/,
      );

      // Verify secret scrubbing strips host API_KEYs unless allowlisted
      process.env['TEST_EPHEMERAL_SECRET_TOKEN'] = 'top-secret-value-123';
      const envCheck = await runner.run({
        executable: process.execPath,
        args: [
          '-e',
          'process.stdout.write(process.env.TEST_EPHEMERAL_SECRET_TOKEN ?? "SCRUBBED")',
        ],
        cwd: tempRoot,
      });
      assert.equal(envCheck.stdout, 'SCRUBBED');
      delete process.env['TEST_EPHEMERAL_SECRET_TOKEN'];

      const baseSha = await worktrees.ensureGitRepoInitialized(
        repoPath,
        'main',
      );
      assert.equal(baseSha.length, 40);

      const handle = await worktrees.provisionWorktree({
        repoPath,
        worktreesRoot: wtRoot,
        repoId: 'repo-settlement',
        changeCode: 'CHG-001',
      });
      assert.equal(existsSync(handle.worktreePath), true);

      // Create CP-1 with clean file
      const goodFile = join(handle.worktreePath, 'voucher.ts');
      writeFileSync(goodFile, 'export const v = 1;\n', 'utf8');
      const cp1 = await worktrees.createCheckpoint({
        worktreePath: handle.worktreePath,
        changeCode: 'CHG-001',
        nodeCode: 'CP-1',
        message: 'feat: add voucher v1',
      });
      assert.ok(cp1.changedFiles.includes('voucher.ts'));

      // Introduce broken file after CP-1, commit it, then rewind to CP-1
      const badFile = join(handle.worktreePath, 'broken.ts');
      writeFileSync(badFile, 'SYNTAX_ERROR!!!\n', 'utf8');
      await worktrees.createCheckpoint({
        worktreePath: handle.worktreePath,
        changeCode: 'CHG-001',
        nodeCode: 'BROKEN',
        message: 'wip: broken attempt',
      });
      assert.equal(existsSync(badFile), true);

      const rewound = await worktrees.rewindToCheckpoint({
        worktreePath: handle.worktreePath,
        changeCode: 'CHG-001',
        targetCommitSha: cp1.commitSha,
      });
      assert.equal(rewound.restoredCommitSha, cp1.commitSha);
      assert.equal(existsSync(badFile), false);
      assert.match(rewound.rescueRef, /^refs\/harnessless-backup\/chg-001\//);

      // Verify rescue ref actually exists in Git so zero work is ever permanently lost!
      const verifyRef = await runner.run({
        executable: 'git',
        args: ['rev-parse', '--verify', rewound.rescueRef],
        cwd: handle.worktreePath,
      });
      assert.equal(verifyRef.exitCode, 0);
    } finally {
      rmSync(tempRoot, {recursive: true, force: true});
    }
  });
});
