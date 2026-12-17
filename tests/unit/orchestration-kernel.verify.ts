import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {OutboxWorker} from '../../src/main/daemon/outbox-worker.ts';
import {
  ORCHESTRATION_CLI_VERSION,
  OrchestrationStore,
  type OrchDispatchOutboxPayload,
} from '../../src/main/orchestration/index.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {HindsightEngine} from '../../src/main/memory/hindsight-engine.ts';

const execFileAsync = promisify(execFile);

test('retry keeps the failed dispatch receipt and fences it from settling the new route', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-dispatch-retry-'));
  const store = new ForgeStore(join(dir, 'harnessless.sqlite'));
  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: 'Read-only inspection'});
    const task = orch.createTask({
      runId: run.id,
      title: 'Inspect',
      spec: 'Read tests',
      assignedProvider: 'pi',
    });
    const first = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'pm',
      immediateStart: true,
    });
    const report = {
      taskId: task.id,
      dispatchId: first.dispatch.id,
      dispatchCapability: first.dispatchCapability,
      result: {reason: 'Pi executable missing'},
    };
    assert.equal(
      orch.settleWorkerReport({...report, outcome: 'failed'}).action,
      'settled',
    );
    const retry = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'codex',
      assigneeHandle: 'pm',
      immediateStart: true,
      retryFailed: true,
    });
    assert.equal(retry.dispatch.taskId, task.id);
    assert.equal(retry.dispatch.attemptNumber, 2);
    assert.equal(orch.getDispatch(first.dispatch.id)?.status, 'failed');
    assert.equal(
      orch.getDispatch(first.dispatch.id)?.lastFailure,
      '{"reason":"Pi executable missing"}',
    );
    assert.equal(
      orch.settleWorkerReport({...report, outcome: 'succeeded'}).action,
      'rejected',
    );
    assert.equal(orch.getTask(task.id)?.status, 'dispatched');
  } finally {
    store.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

async function runCli(args: readonly string[]): Promise<unknown> {
  const cliPath = resolve('dist/cli/harnessless.mjs');
  const target = existsSync(cliPath)
    ? [cliPath, ...args]
    : [
        '--experimental-strip-types',
        resolve('src/cli/harnessless.ts'),
        ...args,
      ];
  const {stdout} = await execFileAsync(process.execPath, target, {
    encoding: 'utf8',
    timeout: 15_000,
  });
  return JSON.parse(stdout);
}

test('pre-dispatch transactional outbox recovers crashed dispatch without creating zombie tasks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-cli-outbox-'));
  try {
    const store = new ForgeStore(join(dir, 'harnessless.sqlite'));
    const orch = new OrchestrationStore(store.db);

    const run = orch.createRun({objective: 'Recover crashed dispatch'});
    const task = orch.createTask({
      runId: run.id,
      title: 'Implement auth guard',
      spec: 'Add JWT middleware to API routes',
      assignedProvider: 'codex',
    });
    assert.equal(task.status, 'ready');

    // Commit dispatch + outbox effect in one SQLite transaction, simulating crash before worker spawn.
    const {dispatch, outboxEffectId} = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'codex',
      assigneeHandle: 'worker-codex-1',
      immediateStart: false,
      enqueueOutbox: true,
    });
    assert.ok(outboxEffectId, 'outbox effect must be atomically enqueued');
    assert.equal(dispatch.status, 'pending');
    assert.equal(orch.getTask(task.id)?.status, 'dispatched');

    // Restarted OutboxWorker drains the pending effect and launches the worker.
    const launched: OrchDispatchOutboxPayload[] = [];
    const worker = new OutboxWorker({
      store,
      hindsight: {} as HindsightEngine,
      orchestration: orch,
      onDispatchWorker: payload => {
        launched.push(payload);
      },
      publish: () => undefined,
    });

    const processed = await worker.drainOnce();
    assert.equal(processed, 1);
    assert.equal(launched.length, 1);
    assert.equal(launched[0]!.dispatchId, dispatch.id);
    assert.equal(launched[0]!.providerKey, 'codex');
    assert.ok(launched[0]!.preamble.includes(`--dispatch-id ${dispatch.id}`));
    assert.equal(orch.getDispatch(dispatch.id)?.status, 'dispatched');
    assert.ok(orch.getDispatch(dispatch.id)?.dispatchedAt);

    store.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('task vs dispatch fencing rejects stale worker completions/heartbeats, promotes DAG deps, and circuit-breaks after 3 failures', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-cli-fence-'));
  try {
    const store = new ForgeStore(join(dir, 'harnessless.sqlite'));
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({
      objective: 'Fencing and DAG promotion',
      sessionId: 's',
    });

    const taskA = orch.createTask({
      runId: run.id,
      title: 'Build schema',
      spec: 'Create SQLite tables',
    });
    const taskB = orch.createTask({
      runId: run.id,
      title: 'Build API',
      spec: 'Expose endpoints',
      deps: [taskA.id],
    });
    assert.equal(taskA.status, 'ready');
    assert.equal(taskB.status, 'pending');

    // Attempt 1 on taskA fails -> taskA returns to 'ready' (not 'pending').
    const attempt1 = orch.dispatchTask({
      runId: run.id,
      taskId: taskA.id,
      providerKey: 'codex',
      assigneeHandle: 'worker-a',
      immediateStart: true,
    });
    const failed1 = orch.failDispatch(attempt1.dispatch.id, 'timeout');
    assert.equal(failed1.circuitBroken, false);
    assert.equal(failed1.task.status, 'ready');

    // Attempt 2 on taskA starts on worker-b.
    const attempt2 = orch.dispatchTask({
      runId: run.id,
      taskId: taskA.id,
      providerKey: 'claude-code',
      assigneeHandle: 'worker-b',
      immediateStart: true,
    });
    assert.equal(attempt2.dispatch.attemptNumber, 2);

    // Zombie worker-a from attempt 1 wakes up and tries to heartbeat & settle -> REJECTED!
    const staleHb = orch.recordHeartbeat({
      dispatchId: attempt1.dispatch.id,
      dispatchCapability: attempt1.dispatchCapability,
    });
    assert.equal(staleHb.accepted, false);

    const staleSettle = orch.sendMessage({
      runId: run.id,
      fromHandle: 'worker-a',
      type: 'worker_done',
      subject: 'Late finish from stale worker',
      body: 'Should be rejected',
      payload: {
        taskId: taskA.id,
        dispatchId: attempt1.dispatch.id,
        outcome: 'succeeded',
      },
      dispatchCapability: attempt1.dispatchCapability,
    });
    assert.equal(staleSettle.settlement?.action, 'rejected');
    assert.equal(
      staleSettle.settlement?.action === 'rejected'
        ? staleSettle.settlement.code
        : null,
      'stale_dispatch',
    );
    assert.equal(orch.getTask(taskA.id)?.status, 'dispatched');

    // Wrong capability on current dispatch is rejected.
    const badCap = orch.settleWorkerReport({
      taskId: taskA.id,
      dispatchId: attempt2.dispatch.id,
      outcome: 'succeeded',
      dispatchCapability: 'forged-token',
      result: {summary: 'forged'},
    });
    assert.equal(badCap.action, 'rejected');
    assert.equal(
      badCap.action === 'rejected' ? badCap.code : null,
      'capability_invalid',
    );

    // Valid completion from attempt 2 settles taskA AND promotes taskB to ready!
    const validSettle = orch.sendMessage({
      runId: run.id,
      fromHandle: 'worker-b',
      type: 'worker_done',
      subject: 'Schema complete',
      body: 'Created and migrated tables.',
      payload: {
        taskId: taskA.id,
        dispatchId: attempt2.dispatch.id,
        outcome: 'succeeded',
        filesModified: ['src/schema.ts'],
      },
      dispatchCapability: attempt2.dispatchCapability,
    });
    assert.equal(validSettle.settlement?.action, 'settled');
    if (validSettle.settlement?.action === 'settled') {
      assert.equal(validSettle.settlement.duplicate, false);
      assert.deepEqual(validSettle.settlement.promotedTaskIds, [taskB.id]);
    }
    assert.equal(orch.getTask(taskA.id)?.status, 'completed');
    assert.equal(orch.getTask(taskB.id)?.status, 'ready');

    // Duplicate same-outcome report is idempotent.
    const dupSettle = orch.settleWorkerReport({
      taskId: taskA.id,
      dispatchId: attempt2.dispatch.id,
      outcome: 'succeeded',
      dispatchCapability: attempt2.dispatchCapability,
      result: {summary: 'dup'},
    });
    assert.equal(dupSettle.action, 'settled');
    if (dupSettle.action === 'settled') {
      assert.equal(dupSettle.duplicate, true);
    }

    // Circuit breaker trips after 3 consecutive failures on taskB.
    for (let i = 1; i <= 3; i += 1) {
      const d = orch.dispatchTask({
        runId: run.id,
        taskId: taskB.id,
        providerKey: 'codex',
        assigneeHandle: `worker-b-${i}`,
        immediateStart: true,
      });
      const res = orch.failDispatch(d.dispatch.id, `fail #${i}`);
      assert.equal(
        orch.failDispatch(d.dispatch.id, 'duplicate').dispatch.failureCount,
        i,
      );
      assert.equal(res.circuitBroken, i === 3);
      assert.equal(res.dispatch.status, i === 3 ? 'circuit_broken' : 'failed');
      assert.equal(res.task.status, i === 3 ? 'failed' : 'ready');
    }
    const broken = orch.getLatestDispatchForTask(taskB.id)!;
    const retry = () =>
      orch.dispatchTask({
        runId: run.id,
        taskId: taskB.id,
        providerKey: 'codex',
        assigneeHandle: 'worker',
        retryFailed: true,
        immediateStart: true,
      });
    assert.throws(retry, /cannot be dispatched/);
    assert.equal(
      orch.resetCircuitBreakerByHuman('other', taskB.id, broken.id),
      0,
    );
    assert.equal(orch.resetCircuitBreakerByHuman('s', taskB.id, broken.id), 1);
    const reopened = new OrchestrationStore(store.db);
    assert.equal(reopened.lastBreakerReset(taskB.id), 3);
    assert.equal(
      reopened.resetCircuitBreakerByHuman('s', taskB.id, broken.id),
      0,
    );
    const fourth = retry();
    assert.equal(fourth.dispatch.failureCount, 0);
    assert.equal(orch.getDispatch(broken.id)?.failureCount, 3);
    orch.failDispatch(fourth.dispatch.id, 'launch');
    const fifth = retry();
    assert.equal(fifth.dispatch.failureCount, 1);
    assert.equal(
      orch.settleWorkerReport({
        taskId: taskB.id,
        dispatchId: fifth.dispatch.id,
        dispatchCapability: fifth.dispatchCapability,
        outcome: 'failed',
        result: {reason: 'test failure'},
      }).action,
      'settled',
    );
    assert.equal(
      orch.failDispatch(fifth.dispatch.id, 'late').dispatch.failureCount,
      0,
    );
    assert.equal(retry().dispatch.failureCount, 0);

    store.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('persistent SQLite actor mailbox enforces FIFO delivery fencing, takeover, and blocking ask/resume/reply', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-cli-mailbox-'));
  try {
    const store = new ForgeStore(join(dir, 'harnessless.sqlite'));
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({
      objective: 'Mailbox actor test',
      coordinatorHandle: 'bot:coord-1',
    });
    const task = orch.createTask({
      runId: run.id,
      title: 'Backend endpoint',
      spec: 'Clarify response schema then implement',
    });
    const {dispatch} = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'codex',
      assigneeHandle: 'worker-backend',
      immediateStart: true,
    });

    // Worker asks a blocking question instead of exiting.
    const q = orch.askQuestion({
      runId: run.id,
      dispatchId: dispatch.id,
      askerHandle: 'worker-backend',
      question: 'Should user_id be UUID string or integer?',
      options: ['uuid', 'int64'],
    });
    assert.equal(q.status, 'pending');

    // Coordinator claims FIFO delivery -> replays exact same delivery ID until acked.
    const d1 = orch.claimDelivery({runId: run.id});
    const d1Replay = orch.claimDelivery({runId: run.id});
    assert.ok(d1 && d1Replay);
    assert.equal(d1.id, d1Replay.id);
    assert.equal(d1.consumerGeneration, 1);
    assert.equal(d1.messages.length, 1);
    assert.equal(d1.messages[0]!.id, q.messageId);

    // Takeover fences old delivery and increments generation.
    const taken = orch.takeoverRun({
      runId: run.id,
      newCoordinatorHandle: 'bot:coord-2',
    });
    assert.equal(taken.consumerGeneration, 2);

    const staleAck = orch.ackDelivery({
      deliveryId: d1.id,
      consumerGeneration: 1,
    });
    assert.equal(staleAck.acknowledged, false);

    // New coordinator replies to the pending question, waking worker's inbox.
    const answered = orch.answerQuestion({
      messageId: q.messageId,
      responderHandle: 'bot:coord-2',
      answerBody: 'Use UUID string.',
      consumerGeneration: 2,
    });
    assert.equal(answered.status, 'answered');
    assert.equal(answered.answerBody, 'Use UUID string.');
    assert.equal(answered.answeredByGeneration, 2);

    // Resuming question by messageId returns the persisted answer without creating duplicates.
    const resumed = orch.getQuestion(q.messageId);
    assert.equal(resumed?.answerBody, 'Use UUID string.');

    // Worker mailbox contains the reply message.
    const workerMail = orch.peekInbox({
      runId: run.id,
      toHandle: 'worker-backend',
      unreadOnly: true,
    });
    assert.ok(
      workerMail.some(
        m => m.threadId === q.messageId && m.body === 'Use UUID string.',
      ),
    );

    store.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('dual-layer AppThread/ProviderThread ledger replays only missing delta turns across Codex -> Claude -> Codex switches', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-cli-handoff-'));
  try {
    const store = new ForgeStore(join(dir, 'harnessless.sqlite'));
    const orch = new OrchestrationStore(store.db);
    const threadId = 'thread-dual-1';
    const t0 = Date.parse('2026-12-02T00:00:00.000Z');

    // Turns 1-3 on Codex
    for (let i = 1; i <= 3; i += 1) {
      orch.appendAppTurn({
        appThreadId: threadId,
        role: 'assistant',
        providerKey: 'codex',
        content: `Codex implementation turn ${i}`,
        summary: `Codex turn ${i}`,
      });
    }
    orch.commitProviderTurnSync({
      appThreadId: threadId,
      providerKey: 'codex',
      nativeSessionId: 'cx_session_01',
      resumeCursor: {offset: 3},
      syncedThroughTurnSeq: 3,
      promptCacheTtlMs: 600_000,
      activeAt: new Date(t0).toISOString(),
    });

    // Switch to Claude Code for turns 4-5 -> bootstrap plan replays turns 1-3.
    const claudePlan = orch.prepareProviderHandoff({
      appThreadId: threadId,
      targetProvider: 'claude-code',
      nowMs: t0 + 60_000,
    });
    assert.equal(claudePlan.mode, 'bootstrap');
    assert.equal(claudePlan.nativeSessionId, null);
    assert.deepEqual(
      claudePlan.deltaTurns.map(t => t.turnSeq),
      [1, 2, 3],
    );

    orch.appendAppTurn({
      appThreadId: threadId,
      role: 'assistant',
      providerKey: 'claude-code',
      content: 'Claude refactor architecture turn 4',
      summary: 'Claude design turn 4',
    });
    orch.appendAppTurn({
      appThreadId: threadId,
      role: 'assistant',
      providerKey: 'claude-code',
      content: 'Claude interface contract turn 5',
      summary: 'Claude contract turn 5',
    });
    orch.commitProviderTurnSync({
      appThreadId: threadId,
      providerKey: 'claude-code',
      nativeSessionId: 'cl_session_01',
      syncedThroughTurnSeq: 5,
      promptCacheTtlMs: 300_000,
      activeAt: new Date(t0 + 120_000).toISOString(),
    });

    // Switch BACK to Codex on turn 6 within cache TTL -> reuses cx_session_01 with ONLY turns 4-5!
    const codexWarmPlan = orch.prepareProviderHandoff({
      appThreadId: threadId,
      targetProvider: 'codex',
      nowMs: t0 + 180_000,
    });
    assert.equal(codexWarmPlan.mode, 'reuse_warm');
    assert.equal(codexWarmPlan.cacheWarm, true);
    assert.equal(codexWarmPlan.nativeSessionId, 'cx_session_01');
    assert.equal(codexWarmPlan.lastSyncedTurnSeq, 3);
    assert.deepEqual(
      codexWarmPlan.deltaTurns.map(t => t.turnSeq),
      [4, 5],
    );
    assert.ok(codexWarmPlan.promptDeltaText.includes('replaying turns 4-5'));
    assert.ok(!codexWarmPlan.promptDeltaText.includes('Turn 1'));

    // Past cache TTL -> mode degrades honestly to reuse_cold.
    const codexColdPlan = orch.prepareProviderHandoff({
      appThreadId: threadId,
      targetProvider: 'codex',
      nowMs: t0 + 900_000,
    });
    assert.equal(codexColdPlan.mode, 'reuse_cold');
    assert.equal(codexColdPlan.cacheWarm, false);

    // Record turn 6 on Codex and verify contiguous delegation spans for Bot avatar stack.
    orch.appendAppTurn({
      appThreadId: threadId,
      role: 'assistant',
      providerKey: 'codex',
      content: 'Codex applied refactor turn 6',
      summary: 'Codex apply turn 6',
    });
    const spans = orch.getDelegationSpans(threadId);
    assert.deepEqual(
      spans.map(s => [s.providerKey, s.startTurn, s.endTurn]),
      [
        ['codex', 1, 3],
        ['claude-code', 4, 5],
        ['codex', 6, 6],
      ],
    );

    store.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('harnessless CLI drives live HTTP runtime and serves version-matched skill guide', async () => {
  const stub = readFileSync(resolve('skills/orchestration/SKILL.md'), 'utf8');
  assert.ok(stub.includes('harnessless skills get orchestration'));

  const skillRes = (await runCli([
    'skills',
    'get',
    'orchestration',
    '--json',
  ])) as {
    version: string;
    guide: string;
  };
  assert.equal(skillRes.version, ORCHESTRATION_CLI_VERSION);
  assert.ok(skillRes.guide.includes('harnessless dispatch'));

  const dir = mkdtempSync(join(tmpdir(), 'harnessless-cli-http-'));
  const runtime = new ForgeRuntime({
    dataDir: dir,
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const baseFlags = [
      '--api-url',
      runtime.httpServer.apiBaseUrl,
      '--token',
      runtime.httpServer.sessionToken,
      '--json',
    ];

    const status = (await runCli(['status', ...baseFlags])) as {
      ok: boolean;
      version: string;
    };
    assert.equal(status.ok, true);
    assert.equal(status.version, ORCHESTRATION_CLI_VERSION);

    const createdRun = (await runCli([
      'run',
      'create',
      '--objective',
      'CLI end-to-end orchestration',
      '--handle',
      'cli-test-coordinator',
      '--request-id',
      'req-idem-1',
      ...baseFlags,
    ])) as {run: {id: string}; replayed: boolean};
    assert.equal(createdRun.replayed, false);

    // Same request-id replays idempotently without creating a second run.
    const replayedRun = (await runCli([
      'run',
      'create',
      '--objective',
      'CLI end-to-end orchestration',
      '--handle',
      'cli-test-coordinator',
      '--request-id',
      'req-idem-1',
      ...baseFlags,
    ])) as {run: {id: string}; replayed: boolean};
    assert.equal(replayedRun.replayed, true);
    assert.equal(replayedRun.run.id, createdRun.run.id);

    const createdTask = (await runCli([
      'task',
      'create',
      '--run',
      createdRun.run.id,
      '--title',
      'CLI task',
      '--spec',
      'Execute via CLI',
      '--provider',
      'codex',
      ...baseFlags,
    ])) as {task: {id: string; status: string}};
    assert.equal(createdTask.task.status, 'ready');

    const dispatched = (await runCli([
      'dispatch',
      '--run',
      createdRun.run.id,
      '--task',
      createdTask.task.id,
      '--provider',
      'codex',
      '--to',
      'worker-cli-1',
      '--immediate',
      ...baseFlags,
    ])) as {dispatch: {id: string}; dispatchCapability: string};

    const settled = (await runCli([
      'send',
      '--run',
      createdRun.run.id,
      '--from',
      'worker-cli-1',
      '--type',
      'worker_done',
      '--subject',
      'CLI finished',
      '--body',
      'Done cleanly via CLI.',
      '--task-id',
      createdTask.task.id,
      '--dispatch-id',
      dispatched.dispatch.id,
      '--dispatch-capability',
      dispatched.dispatchCapability,
      '--outcome',
      'succeeded',
      ...baseFlags,
    ])) as {settlement: {action: string; outcome: string}};
    assert.equal(settled.settlement.action, 'settled');
    assert.equal(settled.settlement.outcome, 'succeeded');

    // Handoff spans via CLI over HTTP
    await runCli([
      'handoff',
      'append',
      '--thread',
      'cli-thread-1',
      '--role',
      'assistant',
      '--provider',
      'codex',
      '--content',
      'Round 1',
      ...baseFlags,
    ]);
    await runCli([
      'handoff',
      'append',
      '--thread',
      'cli-thread-1',
      '--role',
      'assistant',
      '--provider',
      'claude-code',
      '--content',
      'Round 2',
      ...baseFlags,
    ]);
    const spansRes = (await runCli([
      'handoff',
      'spans',
      '--thread',
      'cli-thread-1',
      ...baseFlags,
    ])) as {
      spans: Array<{providerKey: string; startTurn: number; endTurn: number}>;
    };
    assert.deepEqual(
      spansRes.spans.map(s => [s.providerKey, s.startTurn, s.endTurn]),
      [
        ['codex', 1, 1],
        ['claude-code', 2, 2],
      ],
    );
  } finally {
    await runtime.stop();
    rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
});
