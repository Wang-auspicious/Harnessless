import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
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
import test from 'node:test';
import {
  captureExecutionCheckpoint,
  getExecutionCheckpoint,
  listExecutionCheckpoints,
  restoreSingleTaskFileScope,
  rewindExecutionCheckpoint,
  rewindPhaseBarrierCheckpoint,
} from '../../src/main/git/checkpoint-rewind.ts';
import {parseTasksMarkdown} from '../../src/main/orchestration/spec-task-graph.ts';
import {
  diffParsedTaskNodes,
  SpecWorkspaceWatcher,
  type SpecWorkspaceChangeEvent,
} from '../../src/main/spec-workflow/spec-file-watcher.ts';
import {buildTaskLiveExecution} from '../../src/renderer/src/components/v4/livingTaskModel.ts';
import type {EngineeringTaskRecord} from '../../src/shared/workspace-suite-types.ts';

function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3000,
): Promise<void> {
  const started = Date.now();
  return new Promise((resolvePromise, reject) => {
    const tick = () => {
      if (predicate()) {
        resolvePromise();
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for event`));
        return;
      }
      setTimeout(tick, 35);
    };
    tick();
  });
}

test('diffParsedTaskNodes and SpecWorkspaceWatcher detect incremental OpenSpec tasks.md and task card updates', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'harnessless-spec-watch-'));
  const changeDir = join(ws, 'docs', 'changes', 'chg-live');
  const cardsDir = join(changeDir, 'tasks');
  mkdirSync(cardsDir, {recursive: true});

  const initialTasksMd = [
    '<!-- stage: S1 | name: 架构设计 -->',
    '- [ ] **T1** 初始化接口契约 <!-- id:T1 parent:- deps:- owner:claude cp:cp-t1 req:REQ-01 -->',
    '- [ ] **T2** 实现增量监听 <!-- id:T2 parent:- deps:T1 owner:codex cp:cp-t2 req:REQ-02 -->',
    '- [ ] **T4** 待移除旧任务 <!-- id:T4 parent:- deps:T1 owner:codex req:REQ-04 -->',
  ].join('\n');

  const initialParsed = parseTasksMarkdown(initialTasksMd, 'chg-live');
  const bootDiff = diffParsedTaskNodes(null, initialParsed);
  assert.deepEqual(bootDiff.addedIds, ['T1', 'T2', 'T4']);
  assert.equal(bootDiff.hasStructuralChange, true);

  writeFileSync(join(changeDir, 'tasks.md'), initialTasksMd, 'utf8');
  writeFileSync(
    join(cardsDir, 'T1.md'),
    '# T1\n\nInitial card details.\n',
    'utf8',
  );

  const events: SpecWorkspaceChangeEvent[] = [];
  const watcher = new SpecWorkspaceWatcher({
    workspacePath: ws,
    debounceMs: 40,
    pollIntervalMs: 80,
    onChange: ev => events.push(ev),
  });

  try {
    const updatedTasksMd = [
      '<!-- stage: S1 | name: 架构设计 -->',
      '- [x] **T1** 初始化接口契约 <!-- id:T1 parent:- deps:- owner:claude cp:cp-t1 req:REQ-01 -->',
      '- [ ] **T2** 实现增量监听（更新） <!-- id:T2 parent:- deps:- owner:codex cp:cp-t2 req:REQ-02 -->',
      '- [ ] **T3** 接入实时回退面板 <!-- id:T3 parent:- deps:T2 owner:codex cp:cp-t3 req:REQ-03 -->',
    ].join('\n');

    writeFileSync(join(changeDir, 'tasks.md'), updatedTasksMd, 'utf8');
    await waitForCondition(() => events.length >= 1);

    const first = events[0]!;
    assert.equal(first.changeId, 'chg-live');
    assert.ok(first.changedFiles.includes('docs/changes/chg-live/tasks.md'));
    assert.deepEqual(first.diff.addedIds, ['T3']);
    assert.deepEqual(first.diff.removedIds, ['T4']);
    assert.deepEqual(first.diff.statusChangedIds, ['T1']);
    assert.deepEqual(first.diff.dependencyChangedIds, ['T2']);
    assert.ok(first.diff.updatedIds.includes('T1'));
    assert.ok(first.diff.updatedIds.includes('T2'));
    assert.equal(first.diff.hasStructuralChange, true);
    assert.equal(first.parsedTasks.tasks.length, 3);

    // Edit only the T1 task card and verify non-structural incremental update
    writeFileSync(
      join(cardsDir, 'T1.md'),
      '# T1\n\nUpdated card details with verification notes.\n',
      'utf8',
    );
    await waitForCondition(() => events.length >= 2);

    const second = events[1]!;
    assert.equal(second.changeId, 'chg-live');
    assert.ok(
      second.changedFiles.includes('docs/changes/chg-live/tasks/T1.md'),
    );
    assert.deepEqual(second.diff.addedIds, []);
    assert.deepEqual(second.diff.removedIds, []);
    assert.deepEqual(second.diff.updatedIds, ['T1']);
    assert.equal(second.diff.hasStructuralChange, false);
    assert.ok(second.taskCards.T1?.includes('Updated card details'));
  } finally {
    watcher.dispose();
    rmSync(ws, {recursive: true, force: true});
  }
});

test('Git checkpoint capture and rewind restore code and OpenSpec byte-for-byte without polluting branch history', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'harnessless-git-cp-'));
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, ...args], {
        encoding: 'utf8',
        windowsHide: true,
      }).trim();

    git('init');
    git('config', 'user.email', 'test@harnessless.local');
    git('config', 'user.name', 'Harnessless Test');

    mkdirSync(join(repo, 'src'), {recursive: true});
    mkdirSync(join(repo, 'docs', 'changes', 'chg-01', 'tasks'), {
      recursive: true,
    });
    writeFileSync(join(repo, '.gitignore'), 'ignored.log\n', 'utf8');
    writeFileSync(
      join(repo, 'src', 'app.ts'),
      'export const ver = 1;\n',
      'utf8',
    );
    writeFileSync(
      join(repo, 'docs', 'changes', 'chg-01', 'tasks.md'),
      '- [ ] **T1** Base task <!-- id:T1 cp:cp-step-1 -->\n',
      'utf8',
    );
    git('add', '.');
    git('commit', '-m', 'base commit');

    const headBefore = git('rev-parse', 'HEAD');
    const logCountBefore = git('rev-list', '--count', 'HEAD');

    // Stage checkpoint state including uncommitted edits + untracked source + ignored file
    const cpAppContent = 'export const ver = 2;\nexport const stable = true;\n';
    const cpFeatureContent = 'export const feature = "checkpointed";\n';
    const cpTasksContent =
      '- [x] **T1** Base task <!-- id:T1 cp:cp-step-1 -->\n- [ ] **T2** Next task <!-- id:T2 deps:T1 -->\n';

    writeFileSync(join(repo, 'src', 'app.ts'), cpAppContent, 'utf8');
    writeFileSync(join(repo, 'src', 'feature.ts'), cpFeatureContent, 'utf8');
    writeFileSync(
      join(repo, 'docs', 'changes', 'chg-01', 'tasks.md'),
      cpTasksContent,
      'utf8',
    );
    writeFileSync(join(repo, 'ignored.log'), 'do not track\n', 'utf8');

    const statusBeforeCapture = git('status', '--porcelain');
    const captured = await captureExecutionCheckpoint({
      repoPath: repo,
      checkpointId: 'cp-step-1',
      label: 'Step 1 verified',
      kind: 'task',
      taskId: 'T1',
      changeId: 'chg-01',
    });

    assert.equal(captured.mode, 'git');
    assert.equal(captured.gitRef, 'refs/harnessless-checkpoints/cp-step-1');
    assert.ok(captured.gitSha && captured.gitSha.length >= 7);
    assert.ok(captured.trackedFiles.includes('src/app.ts'));
    assert.ok(captured.trackedFiles.includes('src/feature.ts'));
    assert.ok(captured.trackedFiles.includes('docs/changes/chg-01/tasks.md'));
    assert.equal(captured.trackedFiles.includes('ignored.log'), false);
    assert.deepEqual(captured.openSpecFiles, ['docs/changes/chg-01/tasks.md']);

    // Main branch history and git status must remain unpolluted
    assert.equal(git('rev-parse', 'HEAD'), headBefore);
    assert.equal(git('rev-list', '--count', 'HEAD'), logCountBefore);
    assert.equal(git('status', '--porcelain'), statusBeforeCapture);
    assert.equal(listExecutionCheckpoints(repo).length, 1);
    assert.equal(
      getExecutionCheckpoint(repo, 'cp-step-1')?.gitSha,
      captured.gitSha,
    );

    // Mutate code + OpenSpec and introduce dirty files after the checkpoint
    writeFileSync(
      join(repo, 'src', 'app.ts'),
      'export const ver = 999; // broken\n',
      'utf8',
    );
    writeFileSync(
      join(repo, 'docs', 'changes', 'chg-01', 'tasks.md'),
      '- [x] **T1** Corrupted\n- [x] **T2** Wrongly checked\n',
      'utf8',
    );
    writeFileSync(
      join(repo, 'src', 'dirty-after-cp.ts'),
      'export const dirty = true;\n',
      'utf8',
    );
    writeFileSync(
      join(repo, 'docs', 'changes', 'chg-01', 'tasks', 'T99.md'),
      '# Extra dirty card\n',
      'utf8',
    );

    const rewound = await rewindExecutionCheckpoint({
      repoPath: repo,
      checkpointId: 'cp-step-1',
    });

    assert.equal(rewound.checkpointId, 'cp-step-1');
    assert.equal(rewound.restoredSha, captured.gitSha);
    assert.equal(rewound.openSpecRestored, true);
    assert.ok(rewound.backupRef.startsWith('refs/harnessless-backup/'));
    assert.ok(rewound.removedFiles.includes('src/dirty-after-cp.ts'));
    assert.ok(
      rewound.removedFiles.includes('docs/changes/chg-01/tasks/T99.md'),
    );

    // Verify byte-for-byte restoration of code & OpenSpec and removal of dirty files
    assert.equal(
      readFileSync(join(repo, 'src', 'app.ts'), 'utf8'),
      cpAppContent,
    );
    assert.equal(
      readFileSync(join(repo, 'src', 'feature.ts'), 'utf8'),
      cpFeatureContent,
    );
    assert.equal(
      readFileSync(join(repo, 'docs', 'changes', 'chg-01', 'tasks.md'), 'utf8'),
      cpTasksContent,
    );
    assert.equal(existsSync(join(repo, 'src', 'dirty-after-cp.ts')), false);
    assert.equal(
      existsSync(join(repo, 'docs', 'changes', 'chg-01', 'tasks', 'T99.md')),
      false,
    );

    // Verify safety backup ref genuinely exists and preserves pre-rewind dirty file
    const backupFiles = git('ls-tree', '-r', '--name-only', rewound.backupRef);
    assert.ok(backupFiles.includes('src/dirty-after-cp.ts'));
    assert.equal(git('rev-parse', 'HEAD'), headBefore);
    assert.equal(git('rev-list', '--count', 'HEAD'), logCountBefore);
  } finally {
    rmSync(repo, {recursive: true, force: true});
  }
});

test('a nested plain workspace cannot write checkpoints or restore files in its parent repository', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-checkpoint-scope-'));
  try {
    const parent = join(root, 'parent');
    const repoPath = join(parent, 'child');
    const sibling = join(parent, 'sibling.txt');
    const file = join(repoPath, 'code.txt');
    const snapshotRoot = join(root, 'snapshots');
    mkdirSync(repoPath, {recursive: true});
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', parent, ...args], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000,
      }).trim();
    git('init', '-q');
    writeFileSync(sibling, 'original');
    writeFileSync(file, 'initial');
    git('add', '.');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-qm',
      'initial',
    );
    const targetSha = git('rev-parse', 'HEAD');
    writeFileSync(sibling, 'pending');
    writeFileSync(file, 'selected');
    const input = {repoPath, snapshotRoot, checkpointId: 'child'};
    const captured = await captureExecutionCheckpoint(input);
    assert.equal(captured.mode, 'snapshot');
    assert.deepEqual(captured.trackedFiles, ['code.txt']);
    writeFileSync(file, 'changed');
    await rewindExecutionCheckpoint(input);
    assert.equal(readFileSync(file, 'utf8'), 'selected');
    await assert.rejects(
      restoreSingleTaskFileScope({
        repoPath,
        targetSha,
        filePaths: ['code.txt'],
      }),
      /worktree root/i,
    );
    await assert.rejects(
      rewindPhaseBarrierCheckpoint({repoPath, targetSha}),
      /worktree root/i,
    );
    await assert.rejects(
      rewindExecutionCheckpoint({...input, checkpointId: '', targetSha}),
      /worktree root/i,
    );
    const metadataPath = join(root, 'old.json');
    writeFileSync(
      metadataPath,
      JSON.stringify({
        version: 1,
        records: [{...captured, mode: 'git', gitSha: targetSha}],
      }),
    );
    await assert.rejects(
      rewindExecutionCheckpoint({...input, metadataPath}),
      /worktree root/i,
    );
    assert.equal(readFileSync(sibling, 'utf8'), 'pending');
    assert.equal(readFileSync(file, 'utf8'), 'selected');
    assert.equal(git('rev-parse', 'HEAD'), targetSha);
    assert.equal(
      git(
        'for-each-ref',
        '--format=%(refname)',
        'refs/harnessless-checkpoints',
        'refs/harnessless-backup',
      ),
      '',
    );
    const linked = join(root, 'linked checkout');
    git('worktree', 'add', '-q', '--detach', linked, targetSha);
    const primary = await captureExecutionCheckpoint({
      repoPath: parent,
      checkpointId: 'same',
    });
    const other = await captureExecutionCheckpoint({
      repoPath: linked,
      checkpointId: 'same',
    });
    assert.equal(other.mode, 'git');
    assert.notEqual(primary.gitSha, other.gitSha);
    assert.equal(git('rev-parse', primary.gitRef!), primary.gitSha);
    writeFileSync(join(linked, 'sibling.txt'), 'modified');
    await rewindExecutionCheckpoint({repoPath: linked, checkpointId: 'same'});
    assert.equal(readFileSync(join(linked, 'sibling.txt'), 'utf8'), 'original');
    assert.equal(readFileSync(sibling, 'utf8'), 'pending');
    const stale = join(root, 'stale-copy');
    mkdirSync(stale);
    writeFileSync(join(stale, '.git'), readFileSync(join(linked, '.git')));
    await assert.rejects(
      captureExecutionCheckpoint({repoPath: stale, checkpointId: 'same'}),
      /worktree root/i,
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('Non-Git folder checkpoint capture and rewind round-trip source and OpenSpec files', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'harnessless-nongit-cp-'));
  const snapshotRoot = mkdtempSync(join(tmpdir(), 'harnessless-nongit-snaps-'));
  try {
    mkdirSync(join(folder, 'docs', 'changes', 'chg-plain'), {recursive: true});
    const initialCode = 'def solve(x):\n    return x * 2\n';
    const initialSpec =
      '- [x] **T1** Build helper <!-- id:T1 cp:cp-plain-1 -->\n';

    writeFileSync(join(folder, 'app.py'), initialCode, 'utf8');
    writeFileSync(
      join(folder, 'docs', 'changes', 'chg-plain', 'tasks.md'),
      initialSpec,
      'utf8',
    );

    const captured = await captureExecutionCheckpoint({
      repoPath: folder,
      checkpointId: 'cp-plain-1',
      label: 'Plain workspace baseline',
      kind: 'phase_barrier',
      snapshotRoot,
    });

    assert.equal(captured.mode, 'snapshot');
    assert.ok(captured.snapshotDir && existsSync(captured.snapshotDir));
    assert.ok(captured.trackedFiles.includes('app.py'));
    assert.deepEqual(captured.openSpecFiles, [
      'docs/changes/chg-plain/tasks.md',
    ]);
    assert.equal(
      getExecutionCheckpoint({
        repoPath: folder,
        checkpointId: 'cp-plain-1',
        snapshotRoot,
      })?.mode,
      'snapshot',
    );

    // Mutate existing files and add extra file
    writeFileSync(
      join(folder, 'app.py'),
      'def solve(x):\n    return -1\n',
      'utf8',
    );
    writeFileSync(
      join(folder, 'docs', 'changes', 'chg-plain', 'tasks.md'),
      '- [ ] **T1** Broken spec\n',
      'utf8',
    );
    mkdirSync(join(folder, 'extra'), {recursive: true});
    writeFileSync(join(folder, 'extra', 'stale.txt'), 'remove me\n', 'utf8');

    const rewound = await rewindExecutionCheckpoint({
      repoPath: folder,
      checkpointId: 'cp-plain-1',
      snapshotRoot,
    });

    assert.equal(rewound.checkpointId, 'cp-plain-1');
    assert.equal(rewound.restoredSha, null);
    assert.equal(rewound.openSpecRestored, true);
    assert.ok(rewound.backupRef.startsWith('snapshot-backup/'));
    assert.deepEqual(rewound.removedFiles, ['extra/stale.txt']);
    assert.equal(readFileSync(join(folder, 'app.py'), 'utf8'), initialCode);
    assert.equal(
      readFileSync(
        join(folder, 'docs', 'changes', 'chg-plain', 'tasks.md'),
        'utf8',
      ),
      initialSpec,
    );
    assert.equal(existsSync(join(folder, 'extra', 'stale.txt')), false);
  } finally {
    rmSync(folder, {recursive: true, force: true});
    rmSync(snapshotRoot, {recursive: true, force: true});
  }
});

test('buildTaskLiveExecution distinguishes blocked waiting tasks from genuine failures', () => {
  const baseTask: EngineeringTaskRecord = {
    id: 'task-wait',
    sessionId: 'sess-1',
    title: '等待上游完成的任务',
    description: '依赖前置接口落盘。',
    status: 'blocked',
    priority: 'medium',
    assigneeName: 'Codex',
    assigneeVendor: 'codex',
    linkedEntityType: 'plan',
    linkedEntityId: 'T2',
    linkedEntityLabel: 'T2',
    repoLabel: 'demo',
    dueLabel: '',
    repoPath: 'd:/workspaces/demo',
    authorizedPaths: ['src/b.ts'],
    proposedPaths: [],
    verifyCommand: '',
    dispatchStatus: 'idle',
    dispatchOutput: '',
    dispatchRun: null,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
  };

  const blockedExec = buildTaskLiveExecution(baseTask, [], 'zh');
  assert.equal(blockedExec.state, 'blocked');
  assert.ok(blockedExec.steps.every(step => step.state !== 'failed'));

  const failedExec = buildTaskLiveExecution(
    {...baseTask, dispatchStatus: 'failed'},
    [],
    'zh',
  );
  assert.equal(failedExec.state, 'failed');
});
