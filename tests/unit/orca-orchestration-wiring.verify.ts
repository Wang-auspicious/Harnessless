import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

const execFileAsync = promisify(execFile);

test('Orca SQLite Orchestration: Task vs Dispatch stale fencing, FIFO mailbox, Outbox, and Dual-Layer ProviderThread handoff', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hl-orca-orch-'));
  const rt = new ForgeRuntime({dataDir: tmpDir, seedDemoOnEmpty: false});
  try {
    const orch = rt.master.orchestration;

    // 1. Run + Task + Dispatch #1 (with transactional Outbox entry)
    const run = orch.createRun({
      objective: 'DiskSentry multi-bot audit',
      coordinatorHandle: 'bot:chief-supervisor',
    });
    const task = orch.createTask({
      runId: run.id,
      title: 'Audit process kill permissions',
      spec: 'Inspect admin guardrails in DiskSentry',
      assignedProvider: 'pi',
    });
    assert.equal(task.status, 'ready');

    const d1 = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:independent-critic:1',
      appThreadId: 'thread-audit-1',
      immediateStart: false,
      enqueueOutbox: true,
    });
    assert.ok(d1.dispatch.id.startsWith('dsp_'));
    assert.ok(d1.preamble.includes(d1.dispatch.id));

    // Simulate failure of Dispatch #1 -> Task returns to ready for retry
    orch.failDispatch(d1.dispatch.id, 'Transient error on attempt #1');
    const d2 = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:independent-critic:2',
      appThreadId: 'thread-audit-1',
      immediateStart: true,
      enqueueOutbox: false,
    });
    assert.equal(d2.dispatch.attemptNumber, 2);

    // 2. Stale Dispatch #1 reporting late MUST BE REJECTED (Orca Task vs Dispatch fencing)
    const staleRes = orch.settleWorkerReport({
      taskId: task.id,
      dispatchId: d1.dispatch.id,
      dispatchCapability: d1.dispatchCapability,
      outcome: 'succeeded',
      result: {
        fromHandle: 'bot:independent-critic:1',
        subject: 'Late stale result',
        body: 'Should never overwrite attempt #2',
      },
    });
    assert.equal(staleRes.action, 'rejected');

    // 3. Active Dispatch #2 reporting succeeds and delivers worker_done into Coordinator mailbox
    const freshRes = orch.settleWorkerReport({
      taskId: task.id,
      dispatchId: d2.dispatch.id,
      dispatchCapability: d2.dispatchCapability,
      outcome: 'succeeded',
      result: {
        fromHandle: 'bot:independent-critic:2',
        subject: 'Audit completed',
        body: 'Found 2 admin-check defects in process list.',
      },
    });
    assert.equal(freshRes.action, 'settled');
    assert.equal(orch.getTask(task.id)?.status, 'completed');

    orch.sendMessage({
      runId: run.id,
      fromHandle: 'bot:independent-critic:2',
      toHandle: 'bot:chief-supervisor',
      type: 'worker_done',
      subject: 'Audit completed',
      body: 'Found 2 admin-check defects in process list.',
    });
    const delivery = orch.claimDelivery({runId: run.id});
    assert.ok(
      delivery && delivery.messages.some(m => m.type === 'worker_done'),
    );
    orch.ackDelivery({deliveryId: delivery.id});

    // 4. Dual-Layer AppThread + ProviderThread delta handoff (T3 Code parity)
    const t1 = orch.appendAppTurn({
      appThreadId: 'app-thread-handoff',
      role: 'user',
      providerKey: 'codex',
      content: 'Turn 1 on Codex',
    });
    const t2 = orch.appendAppTurn({
      appThreadId: 'app-thread-handoff',
      role: 'assistant',
      providerKey: 'codex',
      content: 'Turn 2 reply from Codex',
    });
    orch.commitProviderTurnSync({
      appThreadId: 'app-thread-handoff',
      providerKey: 'codex',
      nativeSessionId: 'codex-sess-001',
      syncedThroughTurnSeq: t2.turnSeq,
    });
    orch.appendAppTurn({
      appThreadId: 'app-thread-handoff',
      role: 'user',
      providerKey: 'pi',
      content: 'Turn 3 design review on Pi',
    });
    const handoff = orch.prepareProviderHandoff({
      appThreadId: 'app-thread-handoff',
      targetProvider: 'codex',
    });
    assert.equal(handoff.nativeSessionId, 'codex-sess-001');
    assert.equal(handoff.deltaTurns.length, 1);
    assert.ok(handoff.promptDeltaText.includes('Turn 3 design review on Pi'));
    assert.ok(!handoff.promptDeltaText.includes(t1.content));
  } finally {
    await rt.httpServer.stop();
    rt.store.close();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

test('Native CLI (scripts/harnessless-cli.mjs, zero MCP) drives live /api/v4/orchestration/* endpoints', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hl-orca-cli-'));
  const rt = new ForgeRuntime({dataDir: tmpDir, seedDemoOnEmpty: false});
  await rt.httpServer.start();
  try {
    const env = {
      ...process.env,
      HARNESSLESS_API_URL: rt.httpServer.apiBaseUrl,
      HARNESSLESS_TOKEN: rt.httpServer.sessionToken,
      HARNESSLESS_HANDLE: 'bot:chief-supervisor',
    };
    const runCli = async (args: string[]) => {
      const {stdout} = await execFileAsync(
        process.execPath,
        ['scripts/harnessless-cli.mjs', ...args],
        {
          cwd: process.cwd(),
          env,
          encoding: 'utf8',
          timeout: 10_000,
        },
      );
      return JSON.parse(stdout) as Record<string, unknown>;
    };

    const status = await runCli(['status', '--json']);
    assert.equal(status.ok, true);

    const skill = await runCli(['skills', 'get', 'orchestration', '--json']);
    assert.ok(String(skill.guide ?? '').length > 50);

    const runRes = await runCli([
      'run-create',
      '--objective',
      'CLI smoke run',
      '--json',
    ]);
    const runId = String((runRes.run as {id?: string})?.id ?? runRes.id ?? '');
    assert.ok(
      runId.startsWith('run_'),
      `Expected run_ id, got: ${JSON.stringify(runRes)}`,
    );

    const taskRes = await runCli([
      'task-create',
      '--run',
      runId,
      '--title',
      'Inspect DiskSentry',
      '--spec',
      'Check delete permissions',
      '--json',
    ]);
    const taskId = String(
      (taskRes.task as {id?: string})?.id ?? taskRes.id ?? '',
    );
    assert.ok(
      taskId.startsWith('task_'),
      `Expected task_ id, got: ${JSON.stringify(taskRes)}`,
    );
  } finally {
    await rt.httpServer.stop();
    rt.store.close();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});
