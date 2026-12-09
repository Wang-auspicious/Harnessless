import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import type {BotTurnSettledEvent} from '../../src/main/bots/bot-group-runtime.ts';
import {
  BotMailboxWakeup,
  type WakeLatencyReceipt,
} from '../../src/main/bots/bot-mailbox-wakeup.ts';

function makeHarness(options?: {
  busy?: boolean;
  activeWorkersByBot?: Set<string>;
  burstWindowMs?: number;
}) {
  const db = new DatabaseSync(':memory:');
  const orchestration = new OrchestrationStore(db);
  const busyGroups = new Set<string>(
    options?.busy ? ['home-architect-lead'] : [],
  );
  const activeWorkersByBot = options?.activeWorkersByBot ?? new Set<string>();
  const delivered: Array<{
    botId: string;
    text: string;
    batchCount: number;
    latencyMs: number;
  }> = [];
  const projectWakes: string[] = [];
  const receipts: WakeLatencyReceipt[] = [];
  const settledListeners = new Set<(ev: BotTurnSettledEvent) => void>();

  const wakeup = new BotMailboxWakeup({
    orchestration,
    botGroups: {
      isGroupBusy: groupId => busyGroups.has(groupId),
      deliverMailboxWake: async input => {
        delivered.push({
          botId: input.botId,
          text: input.text,
          batchCount: input.batchCount,
          latencyMs: input.latencyMs,
        });
        return {
          message: {
            id: `msg-${delivered.length}`,
            groupId: `home-${input.botId}`,
            threadId: '',
            sequence: delivered.length,
            rootRequestId: `msg-${delivered.length}`,
            rootSequence: delivered.length,
            author: {kind: 'owner', name: 'Mailbox'},
            text: input.text,
            handoffDepth: 0,
            turns: [],
            createdAt: new Date().toISOString(),
          },
          wokenBotIds: [input.botId],
        };
      },
      onTurnSettled: listener => {
        settledListeners.add(listener);
        return () => settledListeners.delete(listener);
      },
    },
    hasActiveWorkersForBot: botId => activeWorkersByBot.has(botId),
    onWakeProjectRun: runId => projectWakes.push(runId),
    burstWindowMs: options?.burstWindowMs ?? 30,
    onWakeRecorded: r => receipts.push(r),
  });
  wakeup.start();

  return {
    db,
    orchestration,
    busyGroups,
    activeWorkersByBot,
    delivered,
    projectWakes,
    receipts,
    emitSettled: (ev: BotTurnSettledEvent) => {
      for (const fn of settledListeners) fn(ev);
    },
    close: () => {
      wakeup.stop();
      db.close();
    },
  };
}

test('burst coalescing collapses simultaneous worker_done mails into one specialist wakeup in <200ms', async () => {
  const h = makeHarness({burstWindowMs: 25});
  try {
    const run = h.orchestration.createRun({
      sessionId: 'home-architect-lead',
      objective: 'Parallel audit',
      coordinatorHandle: 'bot:architect-lead',
    });
    h.orchestration.sendMessage({
      runId: run.id,
      fromHandle: 'bot:architect-lead:w1',
      toHandle: 'bot:architect-lead',
      type: 'worker_done',
      subject: 'Worker 1 done',
      body: 'Module A clean',
    });
    h.orchestration.sendMessage({
      runId: run.id,
      fromHandle: 'bot:architect-lead:w2',
      toHandle: 'bot:architect-lead',
      type: 'worker_done',
      subject: 'Worker 2 done',
      body: 'Module B clean',
    });

    await new Promise(r => setTimeout(r, 70));
    assert.equal(h.delivered.length, 1);
    assert.equal(h.delivered[0]?.botId, 'architect-lead');
    assert.equal(h.delivered[0]?.batchCount, 2);
    assert.ok(h.delivered[0]!.text.includes('Module A clean'));
    assert.ok(h.delivered[0]!.text.includes('Module B clean'));
    assert.ok(h.receipts[0]!.latencyMs < 200);
  } finally {
    h.close();
  }
});

test('busy Bot parks arriving mail and flushes immediately on turn-settled idle edge without polling', async () => {
  const h = makeHarness({busy: true, burstWindowMs: 20});
  try {
    const run = h.orchestration.createRun({
      sessionId: 'home-architect-lead',
      objective: 'Busy park test',
      coordinatorHandle: 'bot:architect-lead',
    });
    h.orchestration.sendMessage({
      runId: run.id,
      fromHandle: 'bot:architect-lead:w1',
      toHandle: 'bot:architect-lead',
      type: 'worker_done',
      subject: 'Worker finished while bot busy',
      body: 'Ready to synthesize',
    });
    await new Promise(r => setTimeout(r, 50));
    assert.equal(h.delivered.length, 0);

    h.busyGroups.delete('home-architect-lead');
    const edgeStart = Date.now();
    h.emitSettled({
      groupId: 'home-architect-lead',
      messageId: 'm1',
      operationId: 'op1',
      botId: 'architect-lead',
      botName: '架构与规格 Bot',
      status: 'completed',
      reply: 'Done initial turn',
      durationMs: 100,
      toolCallsCount: 2,
      settledAtMs: edgeStart,
    });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(h.delivered.length, 1);
    assert.equal(h.delivered[0]?.botId, 'architect-lead');
    assert.ok(Date.now() - edgeStart < 150);
  } finally {
    h.close();
  }
});

test('delegated specialist Bot holds Master wakeup while its child worker runs, then settles Master in milliseconds', async () => {
  const activeWorkers = new Set<string>(['architect-lead']);
  const h = makeHarness({activeWorkersByBot: activeWorkers, burstWindowMs: 15});
  try {
    const masterRun = h.orchestration.createRun({
      sessionId: 'v4s-proj-1',
      objective: 'Complex repo review',
      coordinatorHandle: 'bot:chief-supervisor',
    });
    const task = h.orchestration.createTask({
      runId: masterRun.id,
      title: 'Architect review',
      spec: 'Review architecture',
      assignedProvider: 'pi',
    });
    const dispatched = h.orchestration.dispatchTask({
      runId: masterRun.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:architect-lead',
      appThreadId: 'home-architect-lead',
      immediateStart: true,
      enqueueOutbox: false,
    });

    // Turn 1 ends while architect-lead's worker is still running -> Master NOT woken prematurely.
    h.emitSettled({
      groupId: 'home-architect-lead',
      messageId: 'm-del',
      operationId: 'op-del',
      botId: 'architect-lead',
      botName: '架构与规格 Bot',
      status: 'completed',
      reply: 'Spawned pure native worker, awaiting report.',
      durationMs: 200,
      toolCallsCount: 3,
      settledAtMs: Date.now(),
      requester: {
        handle: 'bot:chief-supervisor',
        runId: masterRun.id,
        taskId: task.id,
        dispatchId: dispatched.dispatch.id,
        dispatchCapability: dispatched.dispatchCapability,
      },
    });
    assert.equal(h.projectWakes.length, 0);

    // Worker finishes -> Turn 2 synthesis completes with 0 active workers -> Master wakes immediately!
    activeWorkers.delete('architect-lead');
    const t0 = Date.now();
    h.emitSettled({
      groupId: 'home-architect-lead',
      messageId: 'm-synth',
      operationId: 'op-synth',
      botId: 'architect-lead',
      botName: '架构与规格 Bot',
      status: 'completed',
      reply: 'Final synthesized architecture report with file:line citations.',
      durationMs: 300,
      toolCallsCount: 4,
      settledAtMs: t0,
    });
    assert.equal(h.projectWakes.length, 1);
    assert.equal(h.projectWakes[0], masterRun.id);
    assert.ok(Date.now() - t0 < 100);
    const updatedDispatch = h.orchestration.getDispatch(dispatched.dispatch.id);
    assert.equal(updatedDispatch?.status, 'completed');
  } finally {
    h.close();
  }
});
