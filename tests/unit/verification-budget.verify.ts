import {DatabaseSync} from 'node:sqlite';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {SessionJournalStore} from '../../src/main/session/session-journal-store.ts';
import {
  nativeAttempt,
  nativeScope,
} from '../../src/main/providers/native-usage.ts';
import {sha256Canonical} from '../../src/main/core/canonical-json.ts';
import {
  grantReportRevision,
  interruptedReportRead,
  linkReportReview,
  linkedReportReview,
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
    const citation = {
      ...revision,
      evidenceId: 'run-B',
      citationReview: {images: 15, digest: 'a'.repeat(64)},
    };
    const post = {
      id: 'post-citation',
      authorKind: 'human' as const,
      parentPostId: null,
      sessionId: 'session',
      channelId: 'channel',
      content: 'Review the stored evidence only.',
    };
    assert.throws(() => linkReportReview(store, post, 'workflow', citation));
    grantReportRevision(store, citation, 'One unchanged report review');
    assert.equal(linkedReportReview(store, post), undefined);
    linkReportReview(store, post, 'workflow', citation);
    store.close();
    store = new ForgeStore(file, {enableWalWorker: false});
    assert.deepEqual(linkedReportReview(store, post), {
      revision: citation,
      workflowId: 'workflow',
    });
    assert.equal(
      linkedReportReview(store, {...post, id: 'other-post'}),
      undefined,
    );
    for (const changed of [
      {channelId: 'elsewhere'},
      {content: 'changed'},
      {sessionId: 'other'},
    ])
      assert.throws(() => linkedReportReview(store, {...post, ...changed}));
    assert.throws(() => linkReportReview(store, post, 'workflow', citation));
    const review = () =>
      reserveReportRead(store, citation, 'second-binding', 'review');
    assert.throws(
      () => reserveReportRead(store, citation, 'author-binding', 'author'),
      /单次授权/,
    );
    assert.throws(
      () =>
        reserveReportRead(
          store,
          {...citation, report: 'changed'},
          'binding',
          'review',
        ),
      /单次授权/,
    );
    review();
    store.close();
    store = new ForgeStore(file, {enableWalWorker: false});
    assert.throws(review, /单次授权/);
    assert.throws(() => linkedReportReview(store, post), /已预约/);
  } finally {
    store.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('only a shutdown with no decision from either independent reader permits a single bound recovery', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'qa-interruption-'));
  const file = join(workspace, 'test.sqlite');
  const scope = {workspace, sessionId: 's', channelId: 'c'};
  const revision = {
    code: 'task',
    scope: 'scope',
    rejected: 'proof',
    report: 'report',
    tree: 'tree',
    revision: 'version',
    evidenceId: 'run',
    citationReview: {images: 2, digest: 'b'.repeat(64)},
  };
  let store = new ForgeStore(file, {enableWalWorker: false});
  try {
    new SessionJournalStore(store);
    grantReportRevision(store, revision, 'original pair');
    reserveReportRead(store, revision, 'operation', 'review');
    const recover = () => interruptedReportRead(store, revision, scope, 'wf');
    const event = (output: string) =>
      JSON.stringify({
        tool: 'qa_acceptance_run',
        input: {mode: 'node', workflowId: 'wf', taskId: 'task'},
        output,
      });
    store.db
      .exec(`INSERT INTO session_turns(turn_id,session_id,channel_id,source_post_id,state,started_at,updated_at)
     VALUES('turn','s','c','post','interrupted','2020-01-01','2099-01-01')`);
    store.db
      .prepare(
        `INSERT INTO session_journal_entries(entry_id,session_id,channel_id,turn_id,kind,item_key,status,payload_json,created_at,updated_at)
       VALUES('event','s','c','turn','tool_call','call','failed',?,'2020-01-01','2099-01-01')`,
      )
      .run(event('User cancelled'));
    for (const role of ['independent-critic', 'qa-visual-verifier']) {
      await nativeScope(
        store.db,
        {role, operation: 'operation', workspace, session: 's'},
        () =>
          nativeAttempt('codex', 'model', async () => ({
            cliId: 'codex',
            model: 'model',
            text: '',
            stderr: '',
            ok: false,
            timedOut: false,
            exitCode: 1,
            durationMs: 12,
            isolatedSessionHash: sha256Canonical(role),
          })),
      );
    }
    store.db.exec('UPDATE native_attempts SET duration=12');
    assert.equal(recover(), undefined);
    store.db
      .prepare(
        "UPDATE session_journal_entries SET payload_json=? WHERE entry_id='event'",
      )
      .run(event('Runtime shutting down'));
    store.close();
    store = new ForgeStore(file, {enableWalWorker: false});
    const interruption = recover();
    assert.ok(interruption);
    assert.equal(
      interruptedReportRead(
        store,
        revision,
        {...scope, channelId: 'other'},
        'wf',
      ),
      undefined,
    );
    assert.equal(
      interruptedReportRead(store, revision, scope, 'other'),
      undefined,
    );
    store.db.exec('SAVEPOINT partial');
    store.db.exec(
      "UPDATE native_attempts SET ok=1,attested=model WHERE role='qa-visual-verifier'",
    );
    assert.equal(recover(), undefined);
    store.db.exec('ROLLBACK TO partial; RELEASE partial');
    const retry = {...revision, interruption};
    grantReportRevision(store, retry, 'explicit recovery');
    assert.throws(() => reserveReportRead(store, retry, 'unrelated', 'review'));
    const read = () =>
      reserveReportRead(
        store,
        retry,
        sha256Canonical(['operation', interruption]),
        'review',
      );
    read();
    assert.throws(read, /单次授权/);
    assert.equal(interruptedReportRead(store, retry, scope, 'wf'), undefined);
  } finally {
    store.close();
    rmSync(workspace, {recursive: true, force: true});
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
