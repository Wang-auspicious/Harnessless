import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {DispatchOutboxFencing} from '../../src/main/orchestration/dispatch-outbox-fencing.ts';
import {buildThreeTierReceipt} from '../../src/main/orchestration/three-tier-receipt.ts';
import {
  restoreSingleTaskFileScope,
  rewindPhaseBarrierCheckpoint,
} from '../../src/main/git/checkpoint-rewind.ts';
import {
  computeIncrementalInvalidation,
  runTierBProjectConsistency,
} from '../../src/main/spec-workflow/self-healing-consistency.ts';
import {evaluateExternalPrTriage} from '../../src/main/git/pr-issue-triage.ts';

test('DispatchOutboxFencing enforces epoch fencing, unverifiable fileScope lock, 3-strike circuit breaker, cascade cancel, and crash recovery', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const outbox = new DispatchOutboxFencing(db);
    const d1 = outbox.enqueueDispatch({
      taskId: 'T-1.1',
      fileScope: ['src/core/**'],
      specVersion: '1.0.0',
    });
    assert.equal(d1.dispatchEpoch, 1);
    outbox.markRunning(d1.dispatchId);

    // Overlapping writer while running is blocked
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          taskId: 'T-1.2',
          fileScope: ['src/core/parser.ts'],
          specVersion: '1.0.0',
        }),
      /文件域冲突/,
    );

    // Child sub-agent bound to d1 gets cascade cancelled
    const child = outbox.enqueueDispatch({
      taskId: 'T-1.1-sub',
      parentDispatchId: d1.dispatchId,
      fileScope: [],
      specVersion: '1.0.0',
    });
    outbox.markRunning(child.dispatchId);
    const cancelled = outbox.cascadeCancelChildren(d1.dispatchId);
    assert.deepEqual(cancelled, [child.dispatchId]);

    // Stale liveness decays running -> unverifiable, still blocking overlapping re-dispatch
    const staleIds = outbox.sweepStaleLiveness(1_000, Date.now() + 60_000);
    assert.deepEqual(staleIds, [d1.dispatchId]);
    assert.equal(outbox.getOrThrow(d1.dispatchId).outboxState, 'unverifiable');
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          taskId: 'T-1.1',
          fileScope: ['src/core/**'],
          specVersion: '1.0.0',
        }),
      /文件域冲突/,
    );

    // Unverified stop yields stop_unknown; verified stop frees scope
    assert.equal(
      outbox.markProcessDestroyed(d1.dispatchId, false).processState,
      'stop_unknown',
    );
    assert.equal(
      outbox.markProcessDestroyed(d1.dispatchId, true).processState,
      'destroyed',
    );

    // Next attempt gets epoch=2; late epoch=1 receipt is rejected
    const d2 = outbox.enqueueDispatch({
      taskId: 'T-1.1',
      fileScope: ['src/core/**'],
      specVersion: '1.0.0',
      retryOfDispatchId: d1.dispatchId,
    });
    assert.equal(d2.dispatchEpoch, 2);
    assert.throws(
      () => outbox.settleDispatch(d1.dispatchId, 1, 'succeeded'),
      /EPOCH_STALE/,
    );

    // Authoritative failed outcome cannot be rewritten to succeeded
    outbox.settleDispatch(d2.dispatchId, 2, 'failed');
    assert.throws(
      () => outbox.settleDispatch(d2.dispatchId, 2, 'succeeded'),
      /cannot be rewritten/,
    );

    // 3 consecutive launch failures trip circuit_broken
    const s1 = outbox.enqueueDispatch({
      taskId: 'T-CB',
      fileScope: ['a.ts'],
      specVersion: '1.0.0',
    });
    outbox.recordLaunchFailure(s1.dispatchId);
    const s2 = outbox.enqueueDispatch({
      taskId: 'T-CB',
      fileScope: ['a.ts'],
      specVersion: '1.0.0',
      retryOfDispatchId: s1.dispatchId,
    });
    outbox.recordLaunchFailure(s2.dispatchId);
    const s3 = outbox.enqueueDispatch({
      taskId: 'T-CB',
      fileScope: ['a.ts'],
      specVersion: '1.0.0',
      retryOfDispatchId: s2.dispatchId,
    });
    const tripped = outbox.recordLaunchFailure(s3.dispatchId);
    assert.equal(tripped.circuitBroken, true);
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          taskId: 'T-CB',
          fileScope: ['a.ts'],
          specVersion: '1.0.0',
        }),
      /circuit_broken/,
    );

    // Daemon restart recovery flips running -> interrupted without replaying
    const r = outbox.enqueueDispatch({
      taskId: 'T-REC',
      fileScope: ['b.ts'],
      specVersion: '1.0.0',
    });
    outbox.markRunning(r.dispatchId);
    const q = outbox.enqueueDispatch({
      taskId: 'T-Q',
      fileScope: ['c.ts'],
      specVersion: '1.0.0',
    });
    const recovery = outbox.recoverOnDaemonRestart();
    assert.deepEqual(recovery.interruptedIds, [r.dispatchId]);
    assert.ok(recovery.safeQueuedIds.includes(q.dispatchId));
  } finally {
    db.close();
  }
});

test('Three-tier receipt spills oversized raw logs to artifacts/<dispatchId>.log', () => {
  const ws = mkdtempSync(join(tmpdir(), 'harnessless-receipt-'));
  try {
    const receipt = buildThreeTierReceipt({
      workspacePath: ws,
      dispatchId: 'DSP-999',
      header: {
        status: 'succeeded',
        filesTouched: ['src/index.ts'],
        commitSha: 'abc1234',
        evidenceRefs: ['src/index.ts:10'],
        openConflict: null,
      },
      summary: 'Implemented feature cleanly.',
      rawOutput: 'x'.repeat(3000),
    });
    assert.equal(receipt.spilloverLogPath, 'artifacts/DSP-999.log');
    assert.ok(existsSync(join(ws, 'artifacts/DSP-999.log')));
  } finally {
    rmSync(ws, {recursive: true, force: true});
  }
});

test('Single-task fileScope restore preserves sibling files and phase-barrier rewind writes backup ref', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'harnessless-rewind-'));
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo, ...args], {encoding: 'utf8'}).trim();
    git('init');
    git('config', 'user.email', 'test@harnessless.local');
    git('config', 'user.name', 'Harnessless Test');
    writeFileSync(join(repo, 'a.txt'), 'v1\n', 'utf8');
    writeFileSync(join(repo, 'b.txt'), 'v1\n', 'utf8');
    git('add', '.');
    git('commit', '-m', 'base');
    const baseSha = git('rev-parse', 'HEAD');

    writeFileSync(join(repo, 'a.txt'), 'broken-a\n', 'utf8');
    writeFileSync(join(repo, 'b.txt'), 'sibling-b\n', 'utf8');
    await restoreSingleTaskFileScope({
      repoPath: repo,
      targetSha: baseSha,
      filePaths: ['a.txt'],
    });
    assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8').trim(), 'v1');
    assert.equal(readFileSync(join(repo, 'b.txt'), 'utf8').trim(), 'sibling-b');

    git('add', '.');
    git('commit', '-m', 'step2');
    const rewound = await rewindPhaseBarrierCheckpoint({
      repoPath: repo,
      targetSha: baseSha,
    });
    assert.equal(rewound.rewoundToSha, baseSha);
    assert.ok(rewound.backupRef.startsWith('refs/harnessless-backup/'));
    assert.equal(git('rev-parse', rewound.backupRef), rewound.previousHeadSha);
  } finally {
    rmSync(repo, {recursive: true, force: true});
  }
});

test('Tier-B consistency catches cross-change REQ collisions, incremental invalidation keeps unrelated lanes green, and PR triage routes A/B/C', () => {
  const ws = mkdtempSync(join(tmpdir(), 'harnessless-tierb-'));
  try {
    mkdirSync(join(ws, 'docs', 'changes', 'chg-a', 'specs', 'auth'), {
      recursive: true,
    });
    mkdirSync(join(ws, 'docs', 'changes', 'chg-b', 'specs', 'Auth'), {
      recursive: true,
    });
    writeFileSync(
      join(ws, 'docs', 'changes', 'chg-a', 'prd.md'),
      'REQ-01 login',
      'utf8',
    );
    writeFileSync(
      join(ws, 'docs', 'changes', 'chg-b', 'prd.md'),
      'REQ-01 oauth',
      'utf8',
    );
    const rep = runTierBProjectConsistency(ws);
    assert.equal(rep.ok, false);
    assert.equal(rep.collisions.length, 2);
  } finally {
    rmSync(ws, {recursive: true, force: true});
  }

  const plan = computeIncrementalInvalidation({
    tasks: [
      {taskId: 'T1', reqIds: ['REQ-01'], deps: []},
      {taskId: 'T2', reqIds: ['REQ-02'], deps: []},
      {taskId: 'T3', reqIds: ['REQ-03'], deps: ['T2']},
      {taskId: 'T4', reqIds: ['REQ-04'], deps: []},
    ],
    modifiedReqIds: ['REQ-02'],
    removedReqIds: ['REQ-04'],
  });
  assert.deepEqual(plan.greenCutoffTaskIds, ['T1']);
  assert.deepEqual([...plan.pausedOnSpecTaskIds].sort(), ['T2', 'T3']);
  assert.deepEqual(plan.abortedScopeCutTaskIds, ['T4']);

  const routeC = evaluateExternalPrTriage({
    prNumber: 42,
    title: 'Add webhook support',
    authorName: 'Alice Dev',
    problemSummary: 'Need local webhook sink',
    fitsProjectConstraints: true,
    hasReproducibleValue: true,
    independentDerivationSummary: 'Use isolated ephemeral http.Server sink',
    designAlignedWithDerivation: false,
    hasMinorEdgeOrTestGaps: false,
    introducesExcessiveCouplingOrScope: true,
  });
  assert.equal(routeC.route, 'C_reimplement_with_coauthor');
  assert.ok(routeC.coAuthorTrailer?.includes('Co-authored-by: Alice Dev'));
});
