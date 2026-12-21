import {DatabaseSync} from 'node:sqlite';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {
  grantReportRevision,
  reserveReportRead,
} from '../../src/main/verification/testing/qa-report-revision.ts';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import {
  authorizeVerificationRetry,
  pendingVerificationRetry,
  ReturnVerification,
  settleVerification,
  verificationBudget,
  verificationFailure,
} from '../../src/main/orchestration/verification-budget.ts';

test('one graph reserves atomically, retains protocol failures on restart and binds a single recovery to the latest failed dispatch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'verification-budget-'));
  const path = join(dir, 'db.sqlite');
  let db = new DatabaseSync(path);
  const other = new DatabaseSync(path);
  try {
    const open = (db: DatabaseSync) => {
      const store = new OrchestrationStore(db);
      store.qualityAdmission = () => 1;
      return store;
    };
    let orch = open(db);
    const second = open(other);
    const graph = (
      store: OrchestrationStore,
      session = 'one',
      requested?: string,
    ) =>
      store.verificationGraph(
        session,
        'wf',
        'check',
        [
          {
            binding: {workflowId: 'wf', stage: 'review'},
            title: 'review',
            dependencies: [],
          },
          {
            binding: {workflowId: 'wf', stage: 'system'},
            title: 'QA',
            dependencies: [0],
          },
        ],
        requested,
      );
    const {runId, tasks} = graph(orch);
    assert.equal(graph(second).runId, runId);
    assert.throws(() => graph(second, 'two', runId), /original/);
    const taskId = tasks[0]!.id;
    const dispatch = (store: OrchestrationStore) =>
      store.dispatchTask({
        runId,
        taskId,
        providerKey: 'codex',
        assigneeHandle: 'reviewer',
        retryFailed: true,
        immediateStart: true,
      });
    const fail = () => {
      const {dispatch: d, dispatchCapability} = dispatch(orch);
      assert.throws(() => dispatch(second));
      orch.settleWorkerReport({
        dispatchCapability,
        taskId,
        dispatchId: d.id,
        outcome: 'failed',
        result: {reason: 'no response'},
      });
      return d.id;
    };
    const first = fail();
    fail();
    const last = fail();
    assert.equal(verificationBudget(db, taskId)?.valid, 0);
    assert.equal(verificationBudget(db, taskId)?.used.protocol, 3);
    assert.throws(() => dispatch(orch), /RECOVERY_LIMIT/);
    assert.equal(pendingVerificationRetry(db, 'one', 'wf'), undefined);
    assert.equal(
      authorizeVerificationRetry(db, 'two', taskId, last, 'other session'),
      false,
    );
    assert.equal(
      authorizeVerificationRetry(db, 'one', taskId, first, 'stale'),
      false,
    );
    assert.equal(
      authorizeVerificationRetry(db, 'one', taskId, last, 'evidence'),
      true,
    );
    assert.equal(
      authorizeVerificationRetry(other, 'one', taskId, last, 'again'),
      false,
    );
    db.close();
    db = new DatabaseSync(path);
    orch = open(db);
    assert.equal(graph(orch).tasks[0]?.id, taskId);
    assert.equal(verificationBudget(db, taskId)?.reason, null);
    assert.equal(pendingVerificationRetry(db, 'two', 'wf'), undefined);
    assert.equal(pendingVerificationRetry(db, 'one', 'other'), undefined);
    const retry = pendingVerificationRetry(db, 'one', 'wf');
    assert.equal(retry?.priorFailure.dispatch, last);
    assert.equal(retry?.priorFailure.charge, 'protocol');
    assert.deepEqual(retry?.args, {
      mode: 'run',
      workflowId: 'wf',
      retryRunId: runId,
    });
    const {dispatch: d, dispatchCapability} = dispatch(orch);
    assert.equal(pendingVerificationRetry(other, 'one', 'wf'), undefined);
    const proof = {id: 'proof', revision: 'a'};
    settleVerification(db, taskId, d.id, 'formal', proof);
    assert.throws(
      () => settleVerification(db, taskId, d.id, 'formal', proof),
      /Duplicate/,
    );
    orch.settleWorkerReport({
      dispatchCapability,
      taskId,
      dispatchId: d.id,
      outcome: 'failed',
      result: {reason: 'no response'},
    });
    assert.throws(() => dispatch(orch), /FORMAL_LIMIT/);
    assert.equal(pendingVerificationRetry(db, 'one', 'wf'), undefined);
    assert.equal(verificationBudget(db, taskId)?.candidates, 1);
    assert.equal(verificationBudget(db, taskId)?.used.formal, 1);
    assert.equal(verificationBudget(db, taskId)?.remaining.workflow, 76);
  } finally {
    db.close();
    other.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('a return can reserve only its own next verification dispatch, once, even after a failed retry', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = new OrchestrationStore(db);
    const {runId, tasks} = store.verificationGraph('session', 'wf', 'verify', [
      {
        binding: {workflowId: 'wf', stage: 'review'},
        title: 'review',
        dependencies: [],
      },
      {
        binding: {workflowId: 'wf', stage: 'system'},
        title: 'QA',
        dependencies: [0],
      },
    ]);
    const review = tasks[0]!.id;
    const system = tasks[1]!.id;
    const dispatch = (taskId: string) =>
      store.dispatchTask({
        taskId,
        runId,
        providerKey: 'codex',
        assigneeHandle: 'reviewer',
        retryFailed: true,
        immediateStart: true,
        enqueueOutbox: false,
      });
    store.qualityAdmission = () => 3;
    function exhaust(taskId: string) {
      for (let i = 0; i < 3; i++) {
        const {dispatch: d, dispatchCapability} = dispatch(taskId);
        const proof = {id: taskId + i, revision: 'original'};
        const decision = i === 2 ? 'PASS' : 'FAIL';
        db.prepare('INSERT INTO orch_quality_attempts VALUES (?,?,?,?,?)').run(
          proof.id,
          taskId,
          d.id,
          decision,
          JSON.stringify(proof),
        );
        settleVerification(db, taskId, d.id, 'formal', proof);
        store.settleWorkerReport({
          dispatchCapability,
          taskId,
          dispatchId: d.id,
          outcome: i === 2 ? 'succeeded' : 'failed',
          result: {},
        });
      }
      return store.getLatestDispatchForTask(taskId)!.id;
    }
    const reviewDispatchId = exhaust(review);
    const systemDispatchId = exhaust(system);
    const evidence = system + '2';
    const markReturned = db.prepare(
      "UPDATE orch_tasks SET status='failed' WHERE id=? AND status='completed'",
    );
    markReturned.run(system);
    markReturned.run(review);
    const permit = new ReturnVerification(reviewDispatchId, evidence);
    store.qualityAdmission = () => permit;
    assert.throws(() => dispatch(review), /FORMAL_LIMIT/);
    db.prepare('INSERT INTO orch_quality_decisions VALUES (?,?)').run(
      evidence,
      JSON.stringify({
        action: 'return',
        evidenceId: evidence,
        allowance: {reviewDispatchId, systemDispatchId},
      }),
    );
    for (const invalid of [
      {previous: reviewDispatchId, evidenceId: evidence},
      new ReturnVerification(systemDispatchId, evidence),
      new ReturnVerification(reviewDispatchId, review + '2'),
    ]) {
      store.qualityAdmission = () => invalid;
      assert.throws(() => dispatch(review), /FORMAL_LIMIT/);
    }
    assert.equal(verificationBudget(db, review)?.dispatches, 3);
    store.qualityAdmission = () => permit;
    const {dispatch: d, dispatchCapability} = dispatch(review);
    assert.equal(
      db
        .prepare(
          'SELECT retry_of_dispatch_id AS prior FROM orch_dispatches WHERE id=?',
        )
        .get(d.id)?.prior,
      reviewDispatchId,
    );
    assert.equal(d.attemptNumber, 4);
    store.settleWorkerReport({
      dispatchCapability,
      taskId: review,
      dispatchId: d.id,
      outcome: 'failed',
      result: {reason: 'interrupted'},
    });
    assert.throws(() => dispatch(review), /FORMAL_LIMIT/);
    assert.throws(() => dispatch(system), /incomplete dependencies/);
    assert.equal(verificationBudget(db, review)?.dispatches, 4);
    assert.equal(verificationBudget(db, system)?.dispatches, 3);
  } finally {
    db.close();
  }
});

test('a rejected QA report has at most one authorized observation and one pair across restarts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-supplement-'));
  const file = join(dir, 'db.sqlite');
  const revision = {
    code: '1.2.2',
    scope: 'project-A',
    rejected: 'refused',
    report: 'report-v1',
    tree: 'tree-A',
    revision: 'commit-A',
    evidenceId: 'run-A',
  };
  let store = new ForgeStore(file, {enableWalWorker: false});
  try {
    const reserve = (step: 'author' | 'review', overrides = {}) =>
      reserveReportRead(store, {...revision, ...overrides}, 'binding', step);
    assert.throws(() => reserve('author'), /单次授权/);
    grantReportRevision(store, revision, 'One read-only report');
    assert.throws(() => reserve('review'), /单次授权/);
    assert.throws(() => reserve('author', {scope: 'other'}), /单次授权/);
    assert.throws(() => reserve('author', {report: 'changed'}), /单次授权/);
    assert.throws(() => reserve('author', {tree: 'changed'}), /单次授权/);
    reserve('author');
    store.close();
    store = new ForgeStore(file, {enableWalWorker: false});
    assert.throws(
      () => grantReportRevision(store, revision, 'duplicate'),
      /不能重复追加/,
    );
    assert.throws(() => reserve('author'), /单次授权/);
    assert.throws(() => reserve('review', {rejected: 'new'}), /单次授权/);
    reserve('review');
    assert.throws(() => reserve('review'), /单次授权/);
  } finally {
    store.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('unknown browser timeout is diagnostic, host PNG read and browser launch have distinct recovery paths', () => {
  assert.equal(
    verificationFailure('Timed out waiting for feedback'),
    'diagnosis',
  );
  assert.equal(
    verificationFailure('PNG_CONTEXT: settings-1280.png'),
    'context',
  );
  assert.equal(
    verificationFailure('browserType.launch: spawn msedge ENOENT'),
    'infrastructure',
  );
});
