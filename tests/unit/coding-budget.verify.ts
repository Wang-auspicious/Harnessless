import {
  protectTest,
  semanticEdits,
} from '../../src/main/bots/scoped-bot-edit.ts';
import {
  budgetState,
  recoveryStep,
} from '../../src/main/orchestration/coding-budget.ts';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import {
  codingBudget,
  codingFailure,
  verificationStarted,
} from '../../src/main/orchestration/coding-budget.ts';

test('frozen reservations survive restart, reject stale grants and charge only distinct verified attempts', () => {
  const root = mkdtempSync(join(tmpdir(), 'coding-budget-'));
  const path = join(root, 'state.sqlite');
  let db = new DatabaseSync(path);
  const other = new DatabaseSync(path);
  try {
    let orch = new OrchestrationStore(db);
    const run = orch.createRun({sessionId: 's', objective: 'test'});
    const task = orch.createTask({
      runId: run.id,
      title: 'task',
      spec: 'test',
      quality: {workflowId: 'w', stage: 'coding'},
    });
    const params = {
      taskId: task.id,
      runId: run.id,
      providerKey: 'codex',
      assigneeHandle: 'worker',
      immediateStart: true,
      retryFailed: true,
      frozenCard: {
        repo: 'r',
        workflow: 'w',
        fingerprint: 'f',
        card: '1',
        owner: 'worker',
        lane: 'business',
      },
    } as const;
    function dispatch() {
      orch.qualityAdmission = () => {};
      return orch.dispatchTask(params);
    }
    function fail(reason: string, content?: string) {
      const {dispatch: d, dispatchCapability} = dispatch();
      const concurrent = new OrchestrationStore(other);
      concurrent.qualityAdmission = () => {};
      assert.throws(() => concurrent.dispatchTask(params));
      if (content) {
        verificationStarted(db, d.id, 'tree' + content, content);
        verificationStarted(db, d.id, 'tree' + content, content);
      }
      const category = codingFailure(db, d.id, reason);
      orch.settleWorkerReport({
        dispatchCapability,
        taskId: task.id,
        dispatchId: d.id,
        outcome: 'failed',
        result: {reason},
      });
      return {category, id: d.id};
    }
    assert.equal(fail('128,000 bytes settings-1280.png').category, 'context');
    assert.equal(fail('EMPTY_PROPOSAL').category, 'protocol');
    const empty = fail('EMPTY_PROPOSAL: changed text');
    assert.throws(dispatch, /NO_PROGRESS/);
    assert.equal(
      orch.authorizeCodingRetry('other', task.id, empty.id, 'new evidence'),
      false,
    );
    assert.equal(
      orch.authorizeCodingRetry('s', task.id, empty.id, 'new evidence'),
      true,
    );
    assert.equal(
      orch.authorizeCodingRetry('s', task.id, empty.id, 'duplicate'),
      false,
    );
    assert.equal(fail('failed assertion', 'A').category, 'verification');
    fail('failed assertion', 'B');
    db.close();
    db = new DatabaseSync(path);
    orch = new OrchestrationStore(db);
    assert.equal(codingBudget(db, task.id)?.remaining.business, 2);
    const next = dispatch();
    assert.throws(
      () => verificationStarted(db, next.dispatch.id, 'new', 'A'),
      /NO_PROGRESS/,
    );
    assert.equal(codingBudget(db, task.id)?.candidates, 2);
  } finally {
    other.close();
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('test edits cannot remove assertions, lower thresholds or skip failures', () => {
  const test = "test('AC-1',()=>{\nexpect(count).toBe(8);\n});";
  for (const changed of [
    test.replace('8', '7'),
    test.replace('test(', 'test.skip('),
    '',
    test.replace('expect(count).toBe(8);', ''),
  ])
    assert.equal(protectTest(test, changed), false);
  assert.ok(protectTest(test, test + '\n// retain'));
  const source = new Map([['src/a.js', 'const n=1;']]);
  assert.equal(
    semanticEdits(
      new Map([['src/a.js', '// fake progress\nconst n = 1;']]),
      source,
    ),
    '',
  );
  assert.ok(semanticEdits(new Map([['src/a.js', 'const n = 2;']]), source));
  assert.equal(
    recoveryStep(
      'verification',
      'Verification failed on test: timeout true',
      true,
    ),
    null,
  );
});
test('acceptance corrections and workflow ceiling remain separate from business', () => {
  const rows = ['initial', 'one', 'two'].map(candidate => ({
    dispatch: candidate,
    candidate,
    task: 'a',
    lane: 'acceptance' as const,
    status: 'failed',
    failure: 'verification' as const,
    grant_reason: null,
  }));
  assert.equal(budgetState(rows, 3).reason, 'REVISION_LIMIT');
  assert.equal(budgetState(rows, 3).remaining.business, 3);
  assert.equal(budgetState(rows.slice(0, 1), 80).reason, 'RESOURCE_LIMIT');
});
