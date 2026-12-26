import {SessionJournalStore} from '../../src/main/session/session-journal-store.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import {
  loadChiefWorkerEscalations,
  loadChiefWorkerReports,
  markEscalationsDelivered,
  readChiefWorkerReport,
  searchDeliveredReports,
} from '../../src/main/bots/chief-worker-reports.ts';

test('a request for rework cannot unlock dependent tasks or lose its evidence on resume', () => {
  const store = new ForgeStore(':memory:');
  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: 'Repair a broken filter'});
    store.db
      .prepare("INSERT INTO orch_chief_batches VALUES (?,?,'resuming','en')")
      .run('source', run.id);
    const task = orch.createTask({
      runId: run.id,
      title: 'Repair',
      spec: 'Restore filtering',
    });
    const next = orch.createTask({
      runId: run.id,
      title: 'Publish',
      spec: 'Deliver',
      deps: [task.id],
    });
    const {dispatch, dispatchCapability} = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'worker',
      immediateStart: true,
      enqueueOutbox: false,
    });
    orch.sendMessage({
      runId: run.id,
      fromHandle: 'worker',
      type: 'worker_done',
      subject: 'Repair',
      body: 'Tests passed',
      dispatchCapability,
      payload: {
        taskId: task.id,
        dispatchId: dispatch.id,
        outcome: 'needs_followup',
        supervisionAudit: {
          healthy: false,
          canAutoContinue: true,
          autoFollowUpPrompt: 'Only test files were changed',
        },
      },
    });
    assert.equal(orch.getTask(task.id)?.status, 'failed');
    assert.equal(orch.getTask(next.id)?.status, 'pending');
    const report = loadChiefWorkerReports(store.db, 'source')[0]!;
    assert.equal(report.status, 'failed');
    assert.equal(report.followUp, 'Only test files were changed');
  } finally {
    store.close();
  }
});

test('the resumed chief receives complete reports or an explicit, source-scoped continuation cursor', () => {
  const store = new ForgeStore(':memory:');
  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: 'Review'});
    store.db
      .prepare("INSERT INTO orch_chief_batches VALUES (?,?,'resuming','en')")
      .run('source', run.id);
    const settle = (body: string, retry = false) => {
      const task = orch.createTask({
        runId: run.id,
        title: 'Review',
        spec: 'Review the workspace',
      });
      const start = () =>
        orch.dispatchTask({
          runId: run.id,
          taskId: task.id,
          providerKey: 'pi',
          assigneeHandle: 'worker',
          immediateStart: true,
          enqueueOutbox: false,
        });
      if (retry)
        orch.failDispatch(start().dispatch.id, 'first attempt interrupted');
      const {dispatch, dispatchCapability} = start();
      orch.sendMessage({
        runId: run.id,
        fromHandle: 'worker',
        type: 'worker_done',
        subject: 'Review complete',
        body,
        dispatchCapability,
        payload: {
          taskId: task.id,
          dispatchId: dispatch.id,
          outcome: 'succeeded',
        },
      });
      return dispatch.id;
    };
    const normal = '审查结果🪨'.repeat(1200) + '结尾的验收标准';
    const previous = settle(normal);
    const first = loadChiefWorkerReports(store.db, 'source')[0]!;
    assert.equal(first.result, [...normal].slice(0, 300).join(''));
    assert.equal(first.nextOffset, 300);
    assert.equal(first.totalChars, [...normal].length);
    const large = '完整🪨'.repeat(20000) + '验收结束';
    const id = settle(large, true);
    const failed = loadChiefWorkerReports(store.db, 'source').find(
      row => row.status === 'failed',
    );
    assert.equal(failed?.result, 'first attempt interrupted');
    const initial = loadChiefWorkerReports(store.db, 'source').find(
      row => row.dispatchId === id,
    )!;
    assert.equal(initial.totalChars, [...large].length);
    assert.equal(typeof initial.nextOffset, 'number');
    let text = String(initial.result);
    let cursor = initial.nextOffset;
    while (typeof cursor === 'number') {
      const page = readChiefWorkerReport(store.db, 'source', id, cursor);
      text += String(page.result);
      cursor = page.nextOffset;
    }
    assert.equal(text, large);
    const journal = new SessionJournalStore(store);
    const entry = {
      sessionId: 'session',
      channelId: 'channel',
      turnId: 'source',
      attemptId: 1,
      status: 'completed' as const,
    };
    journal.upsertStreamItem({
      ...entry,
      kind: 'child_result',
      itemKey: 'prior',
      payload: {kind: 'worker_report', report: first},
    });
    const delivered = (session: string, channel: string) =>
      searchDeliveredReports(store.db, session, channel, '审查结果', 1);
    assert.equal(delivered('session', 'channel')[0]?.dispatchId, previous);
    assert.deepEqual(delivered('other', 'channel'), []);
    assert.deepEqual(delivered('session', 'other'), []);
    const fresh = () =>
      loadChiefWorkerReports(store.db, 'source', 'source').map(
        r => r.dispatchId,
      );
    assert.ok(fresh().includes(previous));
    journal.upsertStreamItem({
      ...entry,
      kind: 'dispatch_notice',
      itemKey: 'next',
      payload: {runId: run.id},
    });
    assert.ok(!fresh().includes(previous));
    assert.ok(fresh().includes(id));
    assert.equal(
      readChiefWorkerReport(store.db, 'source', previous, 0).result,
      [...normal].slice(0, 2000).join(''),
    );
    assert.throws(
      () => readChiefWorkerReport(store.db, 'unrelated', id, 0),
      /回执/,
    );
    store.db
      .prepare(
        "UPDATE orch_chief_batches SET phase='finished' WHERE post_id='source'",
      )
      .run();
    assert.throws(
      () => readChiefWorkerReport(store.db, 'source', id, 0),
      /回执/,
    );
  } finally {
    store.close();
  }
});

test('high-priority worker escalations surface immediately alongside in-flight siblings and mark delivered once', () => {
  const store = new ForgeStore(':memory:');
  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: 'Multi-workspace check'});
    const taskA = orch.createTask({
      runId: run.id,
      title: 'Workspace A',
      spec: 'Check repo A',
    });
    const taskB = orch.createTask({
      runId: run.id,
      title: 'Workspace B',
      spec: 'Check repo B',
    });
    const dispA = orch.dispatchTask({
      runId: run.id,
      taskId: taskA.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:pm-analyst:a',
      immediateStart: true,
      enqueueOutbox: false,
    });
    orch.dispatchTask({
      runId: run.id,
      taskId: taskB.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:pm-analyst:b',
      immediateStart: true,
      enqueueOutbox: false,
    });

    // Worker A fails while Worker B is still dispatched
    orch.failDispatch(dispA.dispatch.id, '502 Connection error');
    orch.sendMessage({
      runId: run.id,
      fromHandle: 'bot:pm-analyst:a',
      toHandle: 'bot:chief-supervisor',
      type: 'escalation',
      priority: 'high',
      subject: '[HIGH] Worker 失败：Workspace A',
      body: '502 Connection error',
      threadId: 'chief-a',
      payload: {
        taskId: taskA.id,
        dispatchId: dispA.dispatch.id,
        threadId: 'chief-a',
        botId: 'pm-analyst',
      },
    });

    const firstRead = loadChiefWorkerEscalations(store.db, run.id);
    assert.equal(firstRead.inFlightWorkers, 1);
    assert.equal(firstRead.escalations.length, 1);
    assert.equal(firstRead.escalations[0]?.dispatchId, dispA.dispatch.id);
    assert.equal(firstRead.escalations[0]?.threadId, 'chief-a');
    assert.match(firstRead.escalations[0]?.error ?? '', /502 Connection error/);

    markEscalationsDelivered(
      store.db,
      firstRead.escalations.map(e => e.messageId),
    );
    const secondRead = loadChiefWorkerEscalations(store.db, run.id);
    assert.equal(secondRead.escalations.length, 0);
    assert.equal(secondRead.inFlightWorkers, 1);
  } finally {
    store.close();
  }
});
