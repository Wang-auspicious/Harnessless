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
  classifyGitArgs,
  isGitWorktreeMutationInFlight,
  isTransientGitLockError,
  pruneStaleIndexLock,
  resolveDotGitDir,
  trackGitWorktreeMutation,
} from '../../src/main/git/worktree-mutation-tracker.ts';

test('classifyGitArgs distinguishes read, neutral, and mutating git commands', () => {
  assert.equal(classifyGitArgs(['status', '--porcelain']), 'read');
  assert.equal(
    classifyGitArgs(['-c', 'gc.auto=0', 'rev-parse', 'HEAD']),
    'read',
  );
  assert.equal(classifyGitArgs(['worktree', 'list', '--porcelain']), 'read');
  assert.equal(
    classifyGitArgs(['merge-tree', '--write-tree', 'main', 'feat']),
    'neutral',
  );
  assert.equal(
    classifyGitArgs(['worktree', 'add', '-B', 'feat', 'dir', 'HEAD']),
    'mutating',
  );
  assert.equal(
    classifyGitArgs(['-c', 'user.name=bot', 'commit', '-m', 'x']),
    'mutating',
  );
  assert.equal(
    isTransientGitLockError(
      "fatal: Unable to create '/repo/.git/index.lock': File exists.",
    ),
    true,
  );
  assert.equal(isTransientGitLockError('fatal: not a git repository'), false);
});

test('pruneStaleIndexLock protects fresh or in-flight locks and removes genuinely stale locks in both main repo and linked worktree', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-git-lock-'));
  const repoDir = join(scratch, 'main-repo');
  const wtDir = join(scratch, 'linked-wt');
  mkdirSync(repoDir, {recursive: true});

  try {
    execFileSync('git', ['init', '-b', 'main'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    execFileSync('git', ['config', 'user.name', 'Test'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    execFileSync('git', ['config', 'user.email', 'test@local'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    writeFileSync(join(repoDir, 'README.md'), '# demo\n', 'utf8');
    execFileSync('git', ['-c', 'gc.auto=0', 'add', '-A'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    execFileSync('git', ['-c', 'gc.auto=0', 'commit', '-m', 'init'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    execFileSync(
      'git',
      ['-c', 'gc.auto=0', 'worktree', 'add', '-b', 'feat-wt', wtDir, 'HEAD'],
      {cwd: repoDir, stdio: 'ignore'},
    );

    const mainGitDir = resolveDotGitDir(repoDir);
    const wtGitDir = resolveDotGitDir(wtDir);
    assert.ok(mainGitDir && wtGitDir);
    assert.notEqual(mainGitDir, wtGitDir);

    // 1. Fresh lock must NOT be removed
    const wtLock = join(wtGitDir, 'index.lock');
    writeFileSync(wtLock, '', 'utf8');
    const freshCheck = pruneStaleIndexLock(wtDir, {staleThresholdMs: 30_000});
    assert.equal(freshCheck.removed, false);
    assert.equal(existsSync(wtLock), true);

    // 2. Make lock 120s old, but hold an active mutation -> MUST refuse removal
    const oldTime = new Date(Date.now() - 120_000);
    utimesSync(wtLock, oldTime, oldTime);
    const release = trackGitWorktreeMutation(wtDir, ['commit', '-m', 'live']);
    assert.equal(isGitWorktreeMutationInFlight(wtDir), true);
    const inFlightCheck = pruneStaleIndexLock(wtDir, {
      staleThresholdMs: 30_000,
    });
    assert.equal(inFlightCheck.removed, false);
    assert.equal(existsSync(wtLock), true);
    release();
    assert.equal(isGitWorktreeMutationInFlight(wtDir), false);

    // 3. Once no mutation is active, stale lock IS safely removed
    const staleCheck = pruneStaleIndexLock(wtDir, {staleThresholdMs: 30_000});
    assert.equal(staleCheck.removed, true);
    assert.equal(existsSync(wtLock), false);
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
});
