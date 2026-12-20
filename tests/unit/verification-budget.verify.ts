import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import {
  authorizeVerificationRetry,
  pendingVerificationRetry,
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
