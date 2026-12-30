import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {sha256Text} from '../../src/main/core/canonical-json.ts';
import {projectPermission} from '../../src/main/session/project-operation-permission.ts';
import {nextDraftDocument} from '../../src/main/spec-workflow/draft-document-gate.ts';
import {
  DEFAULT_MODEL_SILENCE_TIMEOUT_MS,
  DEFAULT_UNSETTLED_QUIET_WINDOW_MS,
  UnifiedExecutionSupervisor,
  computeErrorDiffFingerprint,
  isWriteLockPhaseActive,
  type ProcessLivenessVerdict,
  type SupervisorDecision,
} from '../../src/main/daemon/unified-execution-supervisor.ts';
import {listChiefThreads} from '../../src/main/bots/chief-thread-tools.ts';
import {
  codingBudget,
  installCodingBudget,
} from '../../src/main/orchestration/coding-budget.ts';
import {DispatchOutboxFencing} from '../../src/main/orchestration/dispatch-outbox-fencing.ts';
import {
  COORDINATOR_ZERO_PROGRESS_LIMIT,
  MAX_COORDINATOR_STEPS,
  computeCoordinatorStateDigest,
  shouldCoordinatorYieldAfterDispatch,
} from '../../src/main/session/native-session-runner.ts';

async function callHostBridgeTool(
  bridge: {readonly daemonUrl: string; readonly token?: string},
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const response = await fetch(`${bridge.daemonUrl}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(bridge.token ? {'x-harnessless-bridge-token': bridge.token} : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {name, arguments: args},
    }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

test('a delegated convention goes back to the team while contradictory product outcomes reach the user once', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hl-convention-'));
  const workspacePath = join(root, 'project');
  mkdirSync(workspacePath);
  const host = new ForgeRuntime({
    dataDir: join(root, 'state'),
    seedDemoOnEmpty: false,
  });
  try {
    const {master} = host;
    const {session} = await master.onboardFolder({
      folderPath: workspacePath,
      mode: 'team',
    });
    const channelId = master.collab.getPrimaryChannelId(session.id);
    const {post} = await master.collab.postToChannel(session.id, {
      channelId,
      content:
        '完成项目开发与最终交付。普通技术选型和测试方案由团队自主决定。只在重大业务取舍时联系我。',
      allowCli: false,
    });
    const wf = await master.specWorkflows.startWorkflow({
      workspacePath,
      repoId: session.repoId,
      rawRequest: post.content,
      changeId: 'convention',
      sourcePost: {sessionId: session.id, channelId, messageId: post.id},
    });
    const conflict =
      '业务要求同时规定记录必须永久保留和必须立即删除，哪条优先？';
    t.mock.method(
      master.sessionRunner,
      'runCli',
      async (input: Parameters<typeof master.sessionRunner.runCli>[0]) => {
        const bridge = input.hostBridge!;
        await callHostBridgeTool(bridge, 'spec_workflow_run', {
          action: 'status',
          workflowId: wf.id,
        });
        const ask = (question: string, summary: string, labels: string[]) =>
          callHostBridgeTool(bridge, 'decision_ask', {
            kind: 'product',
            question,
            summary,
            options: labels.map((label, n) => ({
              id: 'choice-' + n,
              label,
              recommended: n === 0,
            })),
          });
        await ask(
          '统计比例应如何定义？',
          '原文没有指定分类口径，需要在规格中明确验收方法。',
          ['按项目数分配', '按分组数分配'],
        );
        await ask(conflict, '两个明确要求冲突，删除后无法找回。', [
          '保留',
          '删除',
        ]);
        const journal = master.sessionRunner.journalStore;
        const open = journal.pendingDecisions(session.id, channelId);
        assert.deepEqual(
          open.map(e => [e.payload.workflowId, e.payload.question]),
          [[wf.id, conflict]],
        );
        master.collab.queueDecision(
          session.id,
          open[0]!.entryId,
          {optionId: 'choice-0'},
          {mode: 'local'},
        );
        await ask(conflict, '两个明确要求冲突，删除后无法找回。', [
          '保留',
          '删除',
        ]);
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model,
          text: '等待业务取舍。',
          stderr: '',
          durationMs: 1,
          exitCode: 0,
          timedOut: false,
        };
      },
    );
    await master.sessionRunner.respond({
      session,
      post,
      language: 'zh-CN',
      binding: {
        kind: 'cli',
        cliId: 'pi',
        model: 'opencode-go/deepseek-v4.1-flash',
      },
    });
    const journal = master.sessionRunner.journalStore;
    assert.deepEqual(
      journal
        .listTurnEntries(post.id)
        .filter(e => e.kind === 'decision_prompt')
        .map(e => [e.status, e.payload.decidedBy, e.payload.chosenOptionId]),
      [['resolved', 'user', 'choice-0']],
    );
    assert.deepEqual(journal.pendingDecisions(session.id, channelId), []);
    assert.equal(
      journal
        .listTurnEntries(post.id)
        .some(
          e =>
            e.kind === 'dispatch_notice' &&
            e.payload.event === 'delegated-convention' &&
            e.payload.workflowId === wf.id,
        ),
      true,
    );
    assert.equal(journal.getTurn(post.id)?.state, 'completed');
  } finally {
    await host.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('verified publications separated by diagnostic steps reach review, consecutive polling still stops', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hl-planning-steps-'));
  const workspacePath = join(root, 'project');
  mkdirSync(workspacePath);
  const host = new ForgeRuntime({
    dataDir: join(root, 'state'),
    seedDemoOnEmpty: false,
  });
  try {
    const {master} = host;
    const detail = await master.onboardFolder({
      folderPath: workspacePath,
      mode: 'team',
    });
    const session = await master.updateSessionPermissionMode(
      detail.session.id,
      'auto',
    );
    assert.ok(projectPermission(host.store, session, 'grant'));
    const channelId = master.collab.getPrimaryChannelId(session.id);
    const {post} = await master.collab.postToChannel(session.id, {
      channelId,
      content:
        'Build and deliver a clock with alarms, timers, zones, settings and reminders.',
      allowCli: false,
    });
    const service = master.specWorkflows;
    const wf = await service.startWorkflow({
      workspacePath,
      changeId: 'clock',
      repoId: session.repoId,
      modules: ['alarms', 'timers', 'zones', 'settings', 'reminders'],
      rawRequest: post.content,
      sourcePost: {sessionId: session.id, channelId, messageId: post.id},
    });
    const prefix = 'docs/changes/clock/';
    const next = () => nextDraftDocument(service.getWorkflow(wf.id));
    t.mock.method(
      master.chiefTools,
      'execute',
      async (name: string, args: {targetFiles: string[]}) => {
        assert.equal(name, 'thread_spawn');
        const {file, botId} = next();
        assert.ok(file);
        const path = prefix + file;
        assert.deepEqual(args.targetFiles, [path]);
        const content =
          file === 'prd.md'
            ? 'REQ-01 SHALL deliver a clock.\n```source-map\nS1.1 REQ-01 must ' +
              post.content +
              '\n```'
            : 'REQ-01 ' + file + ' ' + post.content;
        mkdirSync(dirname(join(workspacePath, path)), {recursive: true});
        writeFileSync(join(workspacePath, path), content);
        service.recordDraftDocuments(wf.id, [path]);
        return {
          draftPublication: {
            workflowId: wf.id,
            files: [path],
            documentCheck: {
              status: 'passed',
              sourceDigest: wf.userInput!.digest,
              author: botId,
              verified: [{file: path, sha256: sha256Text(content)}],
            },
          },
        };
      },
    );
    const inspected = new Set(['proposal.md']);
    t.mock.method(
      master.sessionRunner,
      'runCli',
      async (input: Parameters<typeof master.sessionRunner.runCli>[0]) => {
        const {botId, file} = next();
        if (file && inspected.has(file)) {
          const reply = await callHostBridgeTool(
            input.hostBridge!,
            'thread_spawn',
            {
              repoId: session.repoId,
              botId,
              threadKind: 'engineering',
              autoStart: true,
              title: 'Clock ' + file,
              goal: 'Publish ' + file,
              targetFiles: [prefix + file],
            },
          );
          assert.ok(
            JSON.stringify(reply).includes('draftPublication'),
            JSON.stringify(reply).slice(0, 350),
          );
        } else {
          if (file) inspected.add(file);
          await callHostBridgeTool(input.hostBridge!, 'spec_workflow_run', {
            action: 'status',
            workflowId: wf.id,
          });
        }
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model,
          providerSessionId: 'clock-steps',
          text: 'Checking progress.',
          stderr: '',
          durationMs: 1,
          exitCode: 0,
          timedOut: false,
        };
      },
    );
    const result = await master.sessionRunner.respond({
      session,
      post,
      language: 'zh-CN',
      binding: {kind: 'cli', cliId: 'codex', model: 'gpt-6-luna'},
      signal: AbortSignal.timeout(20000),
    });
    assert.deepEqual(next(), {reviewStage: 'spec'}, result.content);
    assert.match(result.content, /连续两步账本状态无跃迁/);
    const evidence = master.sessionRunner.journalStore
      .listTurnEntries(post.id)
      .filter(
        e =>
          e.kind === 'dispatch_notice' &&
          e.payload.event === 'planning-progress',
      );
    assert.equal(
      evidence.every(
        e => e.payload.actor === 'host' && e.payload.workflowId === wf.id,
      ),
      true,
    );
    assert.deepEqual(
      evidence.map(e => e.payload.file).sort(),
      [...service.getWorkflow(wf.id).generatedFiles].sort(),
    );
    assert.equal(service.getWorkflow(wf.id).freezeManifest, null);
  } finally {
    await host.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('Invariant 1: 400s root tool execution pauses model silence stopwatch with zero false stalls in supervisor and HeartbeatWatchdog', async () => {
  let clockMs = 1_000;
  const decisions: SupervisorDecision[] = [];
  const supervisor = new UnifiedExecutionSupervisor({
    modelSilenceTimeoutMs: DEFAULT_MODEL_SILENCE_TIMEOUT_MS,
    now: () => clockMs,
    enableWallTimers: false,
    onDecision: d => decisions.push(d),
  });

  supervisor.transition({
    threadId: 'thr-long-build',
    dispatchId: 'dsp-long-build',
    edge: 'spawn_queued',
    atMs: clockMs,
  });
  supervisor.transition({
    threadId: 'thr-long-build',
    dispatchId: 'dsp-long-build',
    edge: 'session_ready',
    atMs: clockMs,
  });

  clockMs += 20_000;
  assert.equal(
    supervisor.getSnapshot('thr-long-build', clockMs)?.modelSilenceMs,
    20_000,
  );

  // Start two overlapping root-level tool executions (e.g. 400s Python index build + pytest).
  supervisor.transition({
    threadId: 'thr-long-build',
    dispatchId: 'dsp-long-build',
    edge: 'root_tool_start',
    toolCallId: 'tool-index-build',
    atMs: clockMs,
  });
  clockMs += 5_000;
  supervisor.transition({
    threadId: 'thr-long-build',
    dispatchId: 'dsp-long-build',
    edge: 'root_tool_start',
    toolCallId: 'tool-pytest-suite',
    atMs: clockMs,
  });

  // Advance 400 seconds while tools are executing (far beyond 180s model silence threshold).
  clockMs += 400_000;
  assert.deepEqual(supervisor.evaluateAll(clockMs), []);
  const midBuild = supervisor.getSnapshot('thr-long-build', clockMs)!;
  assert.equal(midBuild.phase, 'working_tool');
  assert.equal(midBuild.modelSilencePaused, true);
  assert.equal(midBuild.modelSilenceMs, 20_000);
  assert.equal(decisions.length, 0);

  // Closing only the first tool keeps stopwatch paused until ALL active root tools finish.
  supervisor.transition({
    threadId: 'thr-long-build',
    dispatchId: 'dsp-long-build',
    edge: 'root_tool_end',
    toolCallId: 'tool-index-build',
    atMs: clockMs,
  });
  clockMs += 120_000;
  assert.deepEqual(supervisor.evaluateAll(clockMs), []);
  assert.equal(
    supervisor.getSnapshot('thr-long-build', clockMs)?.phase,
    'working_tool',
  );

  // Closing the last active tool resumes working_model with a fresh silence window.
  supervisor.transition({
    threadId: 'thr-long-build',
    dispatchId: 'dsp-long-build',
    edge: 'root_tool_end',
    toolCallId: 'tool-pytest-suite',
    atMs: clockMs,
  });
  const resumed = supervisor.getSnapshot('thr-long-build', clockMs)!;
  assert.equal(resumed.phase, 'working_model');
  assert.equal(resumed.modelSilencePaused, false);
  assert.equal(resumed.modelSilenceMs, 0);

  // Approval and question gates also pause the model silence stopwatch.
  clockMs += 30_000;
  supervisor.transition({
    threadId: 'thr-long-build',
    dispatchId: 'dsp-long-build',
    edge: 'approval_opened',
    atMs: clockMs,
  });
  clockMs += 300_000;
  assert.deepEqual(supervisor.evaluateAll(clockMs), []);
  assert.equal(
    supervisor.getSnapshot('thr-long-build', clockMs)?.phase,
    'waiting_approval',
  );
  supervisor.transition({
    threadId: 'thr-long-build',
    dispatchId: 'dsp-long-build',
    edge: 'approval_closed',
    atMs: clockMs,
  });
  supervisor.transition({
    threadId: 'thr-long-build',
    dispatchId: 'dsp-long-build',
    edge: 'question_opened',
    atMs: clockMs,
  });
  clockMs += 300_000;
  assert.deepEqual(supervisor.evaluateAll(clockMs), []);
  assert.equal(
    supervisor.getSnapshot('thr-long-build', clockMs)?.phase,
    'waiting_answer',
  );
  supervisor.transition({
    threadId: 'thr-long-build',
    dispatchId: 'dsp-long-build',
    edge: 'question_answered',
    atMs: clockMs,
  });

  // Once back in working_model with no output past 180s, stall is detected cleanly.
  clockMs += DEFAULT_MODEL_SILENCE_TIMEOUT_MS + 1;
  const silenceDecisions = supervisor.evaluateAll(clockMs);
  assert.equal(silenceDecisions.length, 1);
  assert.equal(
    supervisor.getSnapshot('thr-long-build', clockMs)?.phase,
    'stalled_or_lost',
  );
  assert.equal(
    supervisor.getSnapshot('thr-long-build', clockMs)?.lastStallReason,
    'model_silence_timeout',
  );
  supervisor.dispose();

  // Also verify live HeartbeatWatchdog honors active root tool pause even when last_progress is 400s old.
  const root = mkdtempSync(join(tmpdir(), 'hl-sup-400s-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {store, master} = runtime;
    const repoDir = join(root, 'repo');
    mkdirSync(repoDir);
    writeFileSync(join(repoDir, 'index.ts'), 'export const ok = true;\n');
    const {session} = await master.onboardFolder({
      folderPath: repoDir,
      title: 'LongTool',
    });
    const channelId = master.collab.getPrimaryChannelId(session.id);
    const {post} = await master.collab.postToChannel(session.id, {
      content: '/projects',
      channelId,
      allowCli: false,
    });
    listChiefThreads(store);
    const staleIso = new Date(Date.now() - 400_000).toISOString();
    store.db
      .prepare(
        `INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,source_session_id,source_post_id,channel_id)
         VALUES (?,?,?,'core-builder','索引构建','执行400s构建','single_worker','running','[]',?,?,?,?)`,
      )
      .run(
        'thr-hb-400s',
        session.id,
        session.repoId,
        staleIso,
        session.id,
        post.id,
        channelId,
      );
    store.db
      .prepare(
        "INSERT INTO chief_heartbeat_threads(id,last_progress,last_signal) VALUES (?,?,'progress')",
      )
      .run('thr-hb-400s', staleIso);
    master.chiefHeartbeat.transition({
      threadId: 'thr-hb-400s',
      dispatchId: null,
      edge: 'root_tool_start',
      toolCallId: 'long-python-index',
    });
    const inboxBefore = store.suite.listInbox().length;
    await master.chiefHeartbeat.trigger();
    assert.equal(master.chiefHeartbeat.status().lastResult, 'HEARTBEAT_OK');
    assert.equal(store.suite.listInbox().length, inboxBefore);
    assert.equal(
      master.chiefHeartbeat.diagnostics().workingToolCount >= 1,
      true,
    );

    // P1-3 regression: once the 400s root tool finishes (working_tool -> working_model),
    // syncObservedSignals receiving stale pre-tool lastProgressAtMs MUST NOT roll stopwatch backward or trigger false timeout.
    const endedAtMs = Date.now();
    master.chiefHeartbeat.transition({
      threadId: 'thr-hb-400s',
      dispatchId: null,
      edge: 'root_tool_end',
      toolCallId: 'long-python-index',
      atMs: endedAtMs,
    });
    const afterSync = master.chiefHeartbeat.supervisor.syncObservedSignals(
      'thr-hb-400s',
      {
        status: 'running',
        lastProgressAtMs: Date.parse(staleIso),
        hasActiveToolOrTerminal: false,
        atMs: endedAtMs + 500,
      },
    );
    assert.equal(afterSync.phase, 'working_model');
    assert.ok(
      afterSync.modelSilenceMs < 5_000,
      `Stopwatch must not roll back to stale pre-tool timestamp, got ${afterSync.modelSilenceMs}ms`,
    );
    await master.chiefHeartbeat.trigger();
    assert.equal(master.chiefHeartbeat.status().lastResult, 'HEARTBEAT_OK');
    assert.equal(store.suite.listInbox().length, inboxBefore);

    // Also verify DB-driven tool completion (working_tool -> working_model via syncObservedSignals) starts stopwatch at atMs, not stale pre-tool lastProgressAtMs.
    const toolSyncSup = new UnifiedExecutionSupervisor({
      modelSilenceTimeoutMs: DEFAULT_MODEL_SILENCE_TIMEOUT_MS,
      now: () => 500_000,
      enableWallTimers: false,
    });
    toolSyncSup.syncObservedSignals('thr-db-tool', {
      status: 'running',
      lastProgressAtMs: 10_000,
      hasActiveToolOrTerminal: true,
      atMs: 410_000,
    });
    const afterDbToolEnd = toolSyncSup.syncObservedSignals('thr-db-tool', {
      status: 'running',
      lastProgressAtMs: 10_000,
      hasActiveToolOrTerminal: false,
      atMs: 500_000,
    });
    assert.equal(afterDbToolEnd.phase, 'working_model');
    assert.equal(afterDbToolEnd.modelSilenceMs, 0);
    assert.equal(toolSyncSup.evaluateThread('thr-db-tool', 501_000), null);
    toolSyncSup.dispose();
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('Invariant 2: Unsettled turn_stopped traps within 1.5s-2s, distinguishes exited single resume vs unverifiable escalation, enforces diff breaker and active write-lock bounds', async () => {
  let clockMs = 10_000;
  let probedLiveness: ProcessLivenessVerdict = 'exited';
  const supervisor = new UnifiedExecutionSupervisor({
    unsettledQuietWindowMs: DEFAULT_UNSETTLED_QUIET_WINDOW_MS,
    now: () => clockMs,
    enableWallTimers: false,
    probeLiveness: () => probedLiveness,
  });

  // Case A: exited process stops turn without worker_settled -> trapped at 1,500ms, max 1 in-place resume.
  supervisor.transition({
    threadId: 'thr-exited',
    dispatchId: 'dsp-exited',
    edge: 'session_ready',
    atMs: clockMs,
  });
  clockMs += 1_000;
  supervisor.transition({
    threadId: 'thr-exited',
    dispatchId: 'dsp-exited',
    edge: 'process_exited',
    atMs: clockMs,
  });
  supervisor.transition({
    threadId: 'thr-exited',
    dispatchId: 'dsp-exited',
    edge: 'turn_stopped',
    atMs: clockMs,
  });

  clockMs += 1_499;
  assert.equal(supervisor.evaluateThread('thr-exited', clockMs), null);
  assert.notEqual(
    supervisor.getSnapshot('thr-exited', clockMs)?.phase,
    'stalled_or_lost',
  );

  clockMs += 1; // exactly 1,500ms after turn_stopped
  const firstTrap = supervisor.evaluateThread('thr-exited', clockMs);
  assert.ok(firstTrap);
  assert.equal(firstTrap.action, 'resume');
  assert.equal(firstTrap.attempt, 1);
  assert.equal(firstTrap.liveness, 'exited');
  assert.equal(firstTrap.allowWriteRedispatch, false);
  assert.equal(
    supervisor.getSnapshot('thr-exited', clockMs)?.phase,
    'stalled_or_lost',
  );

  // Second premature stop after 1 resume exhausts auto-resume budget and escalates.
  clockMs += 500;
  supervisor.transition({
    threadId: 'thr-exited',
    dispatchId: 'dsp-exited',
    edge: 'session_ready',
    atMs: clockMs,
  });
  clockMs += 500;
  supervisor.transition({
    threadId: 'thr-exited',
    dispatchId: 'dsp-exited',
    edge: 'process_exited',
    atMs: clockMs,
  });
  supervisor.transition({
    threadId: 'thr-exited',
    dispatchId: 'dsp-exited',
    edge: 'turn_stopped',
    atMs: clockMs,
  });
  clockMs += 1_500;
  const secondTrap = supervisor.evaluateThread('thr-exited', clockMs);
  assert.ok(secondTrap);
  assert.equal(secondTrap.action, 'escalate');
  assert.equal(secondTrap.severity, 'high');
  assert.equal(secondTrap.reason, 'resume_budget_exhausted');
  assert.equal(secondTrap.allowWriteRedispatch, false);

  // Case B: unverifiable liveness MUST NEVER auto-resume/redispatch write thread; immediate high escalation.
  probedLiveness = 'unverifiable';
  supervisor.transition({
    threadId: 'thr-unverifiable',
    dispatchId: 'dsp-unverifiable',
    edge: 'session_ready',
    atMs: clockMs,
  });
  clockMs += 500;
  supervisor.transition({
    threadId: 'thr-unverifiable',
    dispatchId: 'dsp-unverifiable',
    edge: 'turn_stopped',
    atMs: clockMs,
  });
  clockMs += 1_500;
  const unverifiableTrap = supervisor.evaluateThread(
    'thr-unverifiable',
    clockMs,
  );
  assert.ok(unverifiableTrap);
  assert.equal(unverifiableTrap.action, 'escalate');
  assert.equal(unverifiableTrap.severity, 'high');
  assert.equal(unverifiableTrap.liveness, 'unverifiable');
  assert.equal(unverifiableTrap.reason, 'unverifiable_process_liveness');
  assert.equal(unverifiableTrap.allowWriteRedispatch, false);

  // Case C: deliberate rest (waiting_answer) and timely worker_settled cancel the trap.
  supervisor.transition({
    threadId: 'thr-deliberate',
    dispatchId: 'dsp-deliberate',
    edge: 'session_ready',
    atMs: clockMs,
  });
  supervisor.transition({
    threadId: 'thr-deliberate',
    dispatchId: 'dsp-deliberate',
    edge: 'question_opened',
    atMs: clockMs,
  });
  supervisor.transition({
    threadId: 'thr-deliberate',
    dispatchId: 'dsp-deliberate',
    edge: 'turn_stopped',
    atMs: clockMs,
  });
  clockMs += 2_000;
  assert.equal(supervisor.evaluateThread('thr-deliberate', clockMs), null);
  assert.equal(
    supervisor.getSnapshot('thr-deliberate', clockMs)?.phase,
    'waiting_answer',
  );

  // Case D: Rolling (errorHead, treeSha) fingerprint & diff ping-pong circuit breaker.
  assert.notEqual(
    computeErrorDiffFingerprint('TypeError: x', 'sha-a'),
    computeErrorDiffFingerprint('TypeError: x', 'sha-b'),
  );
  supervisor.transition({
    threadId: 'thr-loop',
    dispatchId: 'dsp-loop',
    edge: 'session_ready',
    atMs: clockMs,
  });
  assert.equal(
    supervisor.transition({
      threadId: 'thr-loop',
      dispatchId: 'dsp-loop',
      edge: 'gate_failed',
      errorHead: 'AssertionError: expected 1 to equal 2',
      treeSha: 'tree-aaa',
      atMs: clockMs,
    }),
    null,
  );
  const firstBreak = supervisor.transition({
    threadId: 'thr-loop',
    dispatchId: 'dsp-loop',
    edge: 'gate_failed',
    errorHead: 'AssertionError: expected 1 to equal 2',
    treeSha: 'tree-aaa',
    atMs: clockMs + 100,
  });
  assert.equal(firstBreak?.action, 'corrective_steer');
  assert.equal(firstBreak?.reason, 'repeated_error_fingerprint');

  // Diff ping-pong back to tree-aaa trips circuit breaker to high escalation.
  supervisor.transition({
    threadId: 'thr-loop',
    dispatchId: 'dsp-loop',
    edge: 'gate_failed',
    errorHead: 'Different error after tweak',
    treeSha: 'tree-bbb',
    atMs: clockMs + 200,
  });
  const secondBreak = supervisor.transition({
    threadId: 'thr-loop',
    dispatchId: 'dsp-loop',
    edge: 'gate_failed',
    errorHead: 'Reverted back to broken snapshot',
    treeSha: 'tree-aaa',
    atMs: clockMs + 300,
  });
  assert.equal(secondBreak?.action, 'escalate');
  assert.equal(secondBreak?.reason, 'diff_ping_pong');
  assert.equal(
    supervisor.getSnapshot('thr-loop', clockMs + 300)?.circuitBroken,
    true,
  );

  // P1-2 regression: unclosed root_tool_start followed directly by process_exited or turn_stopped
  // MUST clear dangling tool IDs and trap cleanly instead of freezing in working_tool forever.
  probedLiveness = 'exited';
  supervisor.transition({
    threadId: 'thr-unclosed-exit',
    dispatchId: 'dsp-unclosed-exit',
    edge: 'session_ready',
    atMs: clockMs,
  });
  supervisor.transition({
    threadId: 'thr-unclosed-exit',
    dispatchId: 'dsp-unclosed-exit',
    edge: 'root_tool_start',
    toolCallId: 'dangling-tool-1',
    atMs: clockMs + 100,
  });
  supervisor.transition({
    threadId: 'thr-unclosed-exit',
    dispatchId: 'dsp-unclosed-exit',
    edge: 'process_exited',
    atMs: clockMs + 200,
  });
  assert.deepEqual(
    supervisor.getSnapshot('thr-unclosed-exit', clockMs + 200)
      ?.activeToolCallIds,
    [],
  );
  const unclosedExitDecision = supervisor.evaluateThread(
    'thr-unclosed-exit',
    clockMs + 1_700,
  );
  assert.equal(unclosedExitDecision?.action, 'resume');
  assert.equal(unclosedExitDecision?.reason, 'unsettled_turn_stop');

  probedLiveness = 'unverifiable';
  supervisor.transition({
    threadId: 'thr-unclosed-stop',
    dispatchId: 'dsp-unclosed-stop',
    edge: 'session_ready',
    atMs: clockMs,
  });
  supervisor.transition({
    threadId: 'thr-unclosed-stop',
    dispatchId: 'dsp-unclosed-stop',
    edge: 'root_tool_start',
    toolCallId: 'dangling-tool-2',
    atMs: clockMs + 100,
  });
  supervisor.transition({
    threadId: 'thr-unclosed-stop',
    dispatchId: 'dsp-unclosed-stop',
    edge: 'turn_stopped',
    atMs: clockMs + 200,
  });
  assert.deepEqual(
    supervisor.getSnapshot('thr-unclosed-stop', clockMs + 200)
      ?.activeToolCallIds,
    [],
  );
  const unclosedStopDecision = supervisor.evaluateThread(
    'thr-unclosed-stop',
    clockMs + 1_700,
  );
  assert.equal(unclosedStopDecision?.action, 'escalate');
  assert.equal(unclosedStopDecision?.reason, 'unverifiable_process_liveness');

  // P2-7 regression: gate_failed clears any pending unsettled quiet window so it never spuriously fires later.
  supervisor.transition({
    threadId: 'thr-gate-clears-quiet',
    dispatchId: 'dsp-gate-clears-quiet',
    edge: 'session_ready',
    atMs: clockMs,
  });
  supervisor.transition({
    threadId: 'thr-gate-clears-quiet',
    dispatchId: 'dsp-gate-clears-quiet',
    edge: 'turn_stopped',
    atMs: clockMs + 100,
  });
  assert.ok(
    supervisor.getSnapshot('thr-gate-clears-quiet', clockMs + 200)
      ?.unsettledQuietDeadlineMs !== null,
  );
  supervisor.transition({
    threadId: 'thr-gate-clears-quiet',
    dispatchId: 'dsp-gate-clears-quiet',
    edge: 'gate_failed',
    errorHead: 'Single lint failure',
    treeSha: 'tree-single',
    atMs: clockMs + 300,
  });
  assert.equal(
    supervisor.getSnapshot('thr-gate-clears-quiet', clockMs + 300)
      ?.unsettledQuietDeadlineMs,
    null,
  );
  assert.equal(
    supervisor.evaluateThread('thr-gate-clears-quiet', clockMs + 5_000),
    null,
  );

  // Case E: Active write-lock phase invariant excludes settled, in_review, and blocked tasks.
  for (const activePhase of [
    'queued',
    'starting',
    'working_model',
    'working_tool',
    'waiting_approval',
    'waiting_answer',
  ] as const) {
    assert.equal(isWriteLockPhaseActive({phase: activePhase}), true);
  }
  for (const inactivePhase of [
    'deliberate_rest',
    'settled',
    'stalled_or_lost',
  ] as const) {
    assert.equal(isWriteLockPhaseActive({phase: inactivePhase}), false);
  }
  assert.equal(
    isWriteLockPhaseActive({phase: 'working_model', taskStatus: 'in_review'}),
    false,
  );
  assert.equal(
    isWriteLockPhaseActive({phase: 'queued', taskStatus: 'blocked'}),
    false,
  );
  assert.equal(isWriteLockPhaseActive({dispatchStatus: 'completed'}), false);
  supervisor.dispose();

  // Real wall-clock quiet-window verification: fires automatically within 1.5s-2s without polling.
  const wallStartMs = Date.now();
  const wallCaptured = await new Promise<{
    readonly decision: SupervisorDecision;
    readonly elapsedMs: number;
  }>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Quiet-window trap did not fire within 2.5s')),
      2_500,
    );
    const liveSup = new UnifiedExecutionSupervisor({
      unsettledQuietWindowMs: DEFAULT_UNSETTLED_QUIET_WINDOW_MS,
      probeLiveness: () => 'unverifiable',
      onDecision: decision => {
        clearTimeout(timer);
        const elapsedMs = Date.now() - wallStartMs;
        liveSup.dispose();
        resolve({decision, elapsedMs});
      },
    });
    liveSup.transition({
      threadId: 'thr-wall-trap',
      dispatchId: 'dsp-wall-trap',
      edge: 'session_ready',
    });
    liveSup.transition({
      threadId: 'thr-wall-trap',
      dispatchId: 'dsp-wall-trap',
      edge: 'turn_stopped',
    });
  });
  assert.equal(wallCaptured.decision.action, 'escalate');
  assert.equal(wallCaptured.decision.severity, 'high');
  assert.equal(wallCaptured.decision.allowWriteRedispatch, false);
  assert.ok(
    wallCaptured.elapsedMs >= 1_400 && wallCaptured.elapsedMs <= 2_200,
    `Expected wall-clock unsettled trap within 1.5s-2s, got ${wallCaptured.elapsedMs}ms`,
  );

  // Case F: HeartbeatWatchdog removes boundTask blind skip (1 in-place resume when exited, zero redispatch + immediate coordinator escalation when unverifiable).
  const root = mkdtempSync(join(tmpdir(), 'hl-hb-bound-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {store, master} = runtime;
    master.chiefHeartbeat.setPaused(true);
    const repoDir = join(root, 'repo');
    mkdirSync(repoDir);
    writeFileSync(join(repoDir, 'app.ts'), 'export const v = 1;\n');
    const {session} = await master.onboardFolder({
      folderPath: repoDir,
      title: 'BoundRecovery',
    });
    const channelId = master.collab.getPrimaryChannelId(session.id);
    const {post} = await master.collab.postToChannel(session.id, {
      content: '/projects',
      channelId,
      allowCli: false,
    });
    listChiefThreads(store);

    const run = runtime.orchestration.createRun({
      sessionId: session.id,
      objective: 'Bound recovery verification',
    });
    store.db
      .prepare("INSERT INTO orch_chief_batches VALUES (?,?,'waiting','zh-CN')")
      .run(post.id, run.id);
    const taskExited = runtime.orchestration.createTask({
      runId: run.id,
      title: 'Bound Exited Task',
      spec: 'Implement feature A',
    });
    const {dispatch: dspExited} = runtime.orchestration.dispatchTask({
      runId: run.id,
      taskId: taskExited.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:core-builder',
      immediateStart: true,
      enqueueOutbox: false,
    });
    const taskUnv = runtime.orchestration.createTask({
      runId: run.id,
      title: 'Bound Unverifiable Task',
      spec: 'Implement feature B',
    });
    const {dispatch: dspUnv} = runtime.orchestration.dispatchTask({
      runId: run.id,
      taskId: taskUnv.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:core-builder',
      immediateStart: true,
      enqueueOutbox: false,
    });

    const fencing = new DispatchOutboxFencing(store.db);
    // Mark unverifiable outbox record for dspUnv.
    const nowStr = new Date().toISOString();
    store.db
      .prepare(
        `INSERT INTO orch_dispatch_outbox (
          dispatch_id, task_id, dispatch_epoch, spec_version, file_scope_json,
          outbox_state, settled_outcome, process_state, launch_strike_count, circuit_broken,
          last_heartbeat_at, created_at, updated_at
        ) VALUES (?, ?, 1, 'v1', '["app.ts"]', 'unverifiable', 'pending', 'stop_unknown', 0, 0, ?, ?, ?)`,
      )
      .run(dspUnv.id, taskUnv.id, nowStr, nowStr, nowStr);
    assert.equal(fencing.getOrThrow(dspUnv.id).outboxState, 'unverifiable');

    const staleIso = new Date(Date.now() - 400_000).toISOString();
    store.db
      .prepare(
        `INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,source_session_id,source_post_id,channel_id,dispatch_id,orca_task_id)
         VALUES (?,?,?,'core-builder','正式绑定已退出任务','修复模块A','single_worker','failed','["app.ts"]',?,?,?,?,?,?)`,
      )
      .run(
        'thr-bound-exited',
        session.id,
        session.repoId,
        nowStr,
        session.id,
        post.id,
        channelId,
        dspExited.id,
        taskExited.id,
      );
    store.db
      .prepare(
        "INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES (?,'frozen-task-binding','{}',?)",
      )
      .run('thr-bound-exited', nowStr);

    store.db
      .prepare(
        `INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,source_session_id,source_post_id,channel_id,dispatch_id,orca_task_id)
         VALUES (?,?,?,'core-builder','正式绑定不可核验任务','修复模块B','single_worker','running','["app.ts"]',?,?,?,?,?,?)`,
      )
      .run(
        'thr-bound-unverifiable',
        session.id,
        session.repoId,
        staleIso,
        session.id,
        post.id,
        channelId,
        dspUnv.id,
        taskUnv.id,
      );
    store.db
      .prepare(
        "INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES (?,'frozen-task-binding','{}',?)",
      )
      .run('thr-bound-unverifiable', staleIso);
    store.db
      .prepare(
        "INSERT INTO chief_heartbeat_threads(id,last_progress,last_signal) VALUES (?,?,'progress')",
      )
      .run('thr-bound-unverifiable', staleIso);

    const steered: Array<{threadId: string; action: string}> = [];
    const originalExecute = master.chiefTools.execute.bind(master.chiefTools);
    master.chiefTools.execute = async (name, args, ctx) => {
      if (name === 'thread_steer') {
        const input = args as {threadId: string; action: string};
        steered.push({threadId: input.threadId, action: input.action});
        return {ok: true, asyncDispatched: true};
      }
      return originalExecute(name, args, ctx);
    };

    const wokenRuns: string[] = [];
    master.collab.onChiefBatchReady = runId => {
      if (runId) wokenRuns.push(runId);
    };

    master.chiefHeartbeat.observe({
      threadId: 'thr-bound-exited',
      dispatchId: dspExited.id,
      kind: 'failed',
      detail: 'Transient provider disconnect',
      liveness: 'exited',
    });
    master.chiefHeartbeat.setPaused(false);
    await master.chiefHeartbeat.trigger();

    // Formal boundTask with exited liveness gets 1 in-place continue resume (blind skip removed).
    assert.deepEqual(steered, [
      {threadId: 'thr-bound-exited', action: 'continue'},
    ]);
    const exitedRow = store.db
      .prepare(
        "SELECT retries FROM chief_heartbeat_threads WHERE id='thr-bound-exited'",
      )
      .get() as {retries?: number};
    assert.equal(exitedRow.retries, 1);

    // Formal boundTask with unverifiable liveness MUST NOT be steered/redispatched; must escalate to Inbox + orch_messages + coordinator wakeup.
    const unvAlert = store.suite.getInboxItem('health-thr-bound-unverifiable');
    assert.ok(unvAlert);
    assert.match(unvAlert.body, /unverifiable/i);
    const escMsg = store.db
      .prepare(
        "SELECT type, priority, thread_id FROM orch_messages WHERE run_id=? AND thread_id='thr-bound-unverifiable' AND type='escalation'",
      )
      .get(run.id) as {type?: string; priority?: string; thread_id?: string};
    assert.equal(escMsg?.type, 'escalation');
    assert.equal(escMsg?.priority, 'high');
    assert.ok(wokenRuns.includes(run.id));

    // P1-4 & P2-8 regression: boundTask at REVISION_LIMIT skips auto-resume (never calls thread_steer),
    // and emitCoordinatorEscalation still fires even when batch phase is 'resuming'.
    installCodingBudget(store.db);
    const taskRevLimit = runtime.orchestration.createTask({
      runId: run.id,
      title: 'Bound Revision Limited Task',
      spec: 'Exhausted coding budget',
    });
    let lastRevDispatchId = '';
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const revDispatchId = `dsp-rev-limit-${attempt}`;
      const status = attempt < 4 ? 'completed' : 'failed';
      store.db
        .prepare(
          `INSERT INTO orch_dispatches(
            id, run_id, task_id, attempt_number, provider_key, assignee_handle, status, failure_count, created_at
          ) VALUES (?, ?, ?, ?, 'pi', 'bot:core-builder', ?, 0, ?)`,
        )
        .run(revDispatchId, run.id, taskRevLimit.id, attempt, status, nowStr);
      store.db
        .prepare(
          `INSERT INTO orch_coding_budget(dispatch,task,project,workflow,card,fingerprint,owner,lane,candidate,tree,failure)
           VALUES (?,?,?,?,?,?,?,'business',?,?,'verification')`,
        )
        .run(
          revDispatchId,
          taskRevLimit.id,
          session.repoId,
          'wf-budget',
          'T-1',
          'fp-1',
          'core-builder',
          `cand-${attempt}`,
          `tree-${attempt}`,
        );
      lastRevDispatchId = revDispatchId;
    }
    assert.equal(
      codingBudget(store.db, taskRevLimit.id)?.reason,
      'REVISION_LIMIT',
    );
    // Keep batch in 'resuming' phase to verify P2-8 does not drop escalation during resuming.
    store.db
      .prepare("UPDATE orch_chief_batches SET phase='resuming' WHERE run_id=?")
      .run(run.id);
    // Set the last dispatch back to dispatched so settledDispatch is false and codingBudget guard is what blocks resume.
    store.db
      .prepare(
        "INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,source_session_id,source_post_id,channel_id,dispatch_id,orca_task_id) VALUES (?,?,?,'core-builder','预算耗尽任务','修复','single_worker','failed','[\"app.ts\"]',?,?,?,?,?,?)",
      )
      .run(
        'thr-bound-revlimit',
        session.id,
        session.repoId,
        nowStr,
        session.id,
        post.id,
        channelId,
        lastRevDispatchId,
        taskRevLimit.id,
      );
    store.db
      .prepare(
        "INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES (?,'frozen-task-binding','{}',?)",
      )
      .run('thr-bound-revlimit', nowStr);
    // Detach settledDispatch by pointing dispatch status to 'failed' without matching orch_chief_batches? No, keep settledDispatch false by checking non-settled status or non-batch—wait: codingBudget checks last.status !== pending/dispatched, so let's verify via non-settled thread dispatch_id pointing to a fresh task or verify settledDispatch is false when dispatch status is 'failed' on a run with no batch? Even better: in codingBudget, settledDispatch is checked via orch_dispatches.status IN ('completed','failed','circuit_broken') JOIN orch_chief_batches. Let's point the thread's dispatch_id to NULL while keeping orca_task_id = taskRevLimit.id so settledDispatch is false and ONLY codingBudget blocks resume!
    store.db
      .prepare(
        "UPDATE chief_threads SET dispatch_id=NULL WHERE id='thr-bound-revlimit'",
      )
      .run();
    steered.length = 0;
    master.chiefHeartbeat.observe({
      threadId: 'thr-bound-revlimit',
      kind: 'failed',
      detail: 'Budget exhausted test failure',
      liveness: 'exited',
    });
    await master.chiefHeartbeat.trigger();
    assert.deepEqual(
      steered,
      [],
      'HeartbeatWatchdog must skip thread_steer when codingBudget reports REVISION_LIMIT',
    );
    const revRow = store.db
      .prepare(
        "SELECT retries FROM chief_heartbeat_threads WHERE id='thr-bound-revlimit'",
      )
      .get() as {retries?: number};
    assert.equal(revRow.retries, 0);
    const revAlert = store.suite.getInboxItem('health-thr-bound-revlimit');
    assert.ok(revAlert);
    assert.match(revAlert.body, /REVISION_LIMIT/);

    // Verify P2-8: escalation during batch phase='resuming' still writes orch_messages & wakes coordinator.
    wokenRuns.length = 0;
    store.db
      .prepare(
        `INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,source_session_id,source_post_id,channel_id,dispatch_id)
         VALUES ('thr-resuming-esc',?,?,'core-builder','恢复期告警','检查','single_worker','running','["app.ts"]',?,?,?,?,?)`,
      )
      .run(
        session.id,
        session.repoId,
        staleIso,
        session.id,
        post.id,
        channelId,
        dspUnv.id,
      );
    store.db
      .prepare(
        "INSERT INTO chief_heartbeat_threads(id,last_progress,last_signal) VALUES ('thr-resuming-esc',?,'progress')",
      )
      .run(staleIso);
    await master.chiefHeartbeat.trigger();
    const resumingEsc = store.db
      .prepare(
        "SELECT id FROM orch_messages WHERE run_id=? AND thread_id='thr-resuming-esc' AND type='escalation'",
      )
      .get(run.id) as {id?: string} | undefined;
    assert.ok(
      resumingEsc?.id,
      'Escalation emitted during batch resuming phase must not be dropped',
    );
    assert.ok(wokenRuns.includes(run.id));
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('Invariant 3: computeCoordinatorStateDigest detects real ledger transitions only, stops 2-step read-only spin, caps coordinator at 6 steps, and enforces Dispatch-and-Yield', async t => {
  assert.equal(MAX_COORDINATOR_STEPS, 6);
  assert.equal(COORDINATOR_ZERO_PROGRESS_LIMIT, 2);

  const root = mkdtempSync(join(tmpdir(), 'hl-anti-spin-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {store, master} = runtime;
    master.chiefHeartbeat.setPaused(true);
    const repoDir = join(root, 'repo');
    mkdirSync(repoDir);
    writeFileSync(join(repoDir, 'main.ts'), 'export const x = 1;\n');
    const {session} = await master.onboardFolder({
      folderPath: repoDir,
      title: 'AntiSpin',
    });
    const channelId = master.collab.getPrimaryChannelId(session.id);

    const run = runtime.orchestration.createRun({
      sessionId: session.id,
      objective: 'Verify coordinator anti-spin digest',
    });
    const t1 = runtime.orchestration.createTask({
      runId: run.id,
      title: 'Task 1',
      spec: 'Do task 1',
    });
    const t2 = runtime.orchestration.createTask({
      runId: run.id,
      title: 'Task 2',
      spec: 'Do task 2',
    });
    store.db
      .prepare("UPDATE orch_tasks SET status='ready' WHERE id IN (?, ?)")
      .run(t1.id, t2.id);

    const d0 = computeCoordinatorStateDigest(store.db, session.id, run.id);
    const d0Repeat = computeCoordinatorStateDigest(
      store.db,
      session.id,
      run.id,
    );
    assert.equal(d0, d0Repeat);

    // Mutating orch_dispatches changes digest.
    const {dispatch: d1} = runtime.orchestration.dispatchTask({
      runId: run.id,
      taskId: t1.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:core-builder',
      immediateStart: true,
      enqueueOutbox: false,
    });
    const dAfterDispatch = computeCoordinatorStateDigest(
      store.db,
      session.id,
      run.id,
    );
    assert.notEqual(dAfterDispatch, d0);

    // Dispatch-and-Yield: t2 is still ready and conflict-free -> do NOT yield yet.
    assert.equal(
      shouldCoordinatorYieldAfterDispatch({
        db: store.db,
        sessionId: session.id,
        runId: run.id,
        dispatchedThisStep: true,
      }),
      false,
    );

    // Once t2 is also dispatched (0 conflict-free ready tasks, 0 pending questions) -> yield immediately.
    runtime.orchestration.dispatchTask({
      runId: run.id,
      taskId: t2.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:independent-critic',
      immediateStart: true,
      enqueueOutbox: false,
    });
    assert.equal(
      shouldCoordinatorYieldAfterDispatch({
        db: store.db,
        sessionId: session.id,
        runId: run.id,
        dispatchedThisStep: true,
      }),
      true,
    );

    // If a worker opens a pending question, digest changes AND Dispatch-and-Yield holds off so question is handled.
    const dBeforeQuestion = computeCoordinatorStateDigest(
      store.db,
      session.id,
      run.id,
    );
    store.db
      .prepare(
        `INSERT INTO orch_questions(message_id,run_id,dispatch_id,asker_handle,question,options_json,status,created_at)
         VALUES ('q-1', ?, ?, 'bot:core-builder', 'Need API schema choice?', '[]', 'pending', ?)`,
      )
      .run(run.id, d1.id, new Date().toISOString());
    const dAfterQuestion = computeCoordinatorStateDigest(
      store.db,
      session.id,
      run.id,
    );
    assert.notEqual(dAfterQuestion, dBeforeQuestion);
    assert.equal(
      shouldCoordinatorYieldAfterDispatch({
        db: store.db,
        sessionId: session.id,
        runId: run.id,
        dispatchedThisStep: true,
      }),
      false,
    );

    // Clear pending question and test frozen-integration event sensitivity.
    store.db
      .prepare(
        "UPDATE orch_questions SET status='answered' WHERE message_id='q-1'",
      )
      .run();
    listChiefThreads(store);
    const nowIso = new Date().toISOString();
    store.db
      .prepare(
        `INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,source_session_id,source_post_id,channel_id)
         VALUES ('thr-digest',?,?,'core-builder','T1','Goal','single_worker','running','[]',?,?,?,'')`,
      )
      .run(session.id, session.repoId, nowIso, session.id, 'p-seed');
    const dWithThread = computeCoordinatorStateDigest(
      store.db,
      session.id,
      run.id,
    );
    store.db
      .prepare(
        "INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES ('thr-digest','frozen-integration','{\"commitSha\":\"abc\"}',?)",
      )
      .run(nowIso);
    const dAfterFrozen = computeCoordinatorStateDigest(
      store.db,
      session.id,
      run.id,
    );
    assert.notEqual(dAfterFrozen, dWithThread);

    // P1-5 & P2-6 regression: Project A's orch_dispatch_outbox lock on src/shared.ts MUST NOT block Project B's ready task on src/shared.ts,
    // and readyFrozenTaskCount > 0 must hold off premature Dispatch-and-Yield.
    const repoBDir = join(root, 'repo-b');
    mkdirSync(repoBDir);
    writeFileSync(join(repoBDir, 'shared.ts'), 'export const b = 2;\n');
    const {session: sessionB} = await master.onboardFolder({
      folderPath: repoBDir,
      title: 'ProjectB',
    });
    const runB = runtime.orchestration.createRun({
      sessionId: sessionB.id,
      objective: 'Project B isolated wave',
    });
    const bTask1 = runtime.orchestration.createTask({
      runId: runB.id,
      title: 'B1',
      spec: 'B1',
    });
    const bTask2 = runtime.orchestration.createTask({
      runId: runB.id,
      title: 'B2',
      spec: 'B2',
    });
    store.db
      .prepare("UPDATE orch_tasks SET status='ready' WHERE id IN (?, ?)")
      .run(bTask1.id, bTask2.id);
    runtime.orchestration.dispatchTask({
      runId: runB.id,
      taskId: bTask1.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:core-builder',
      immediateStart: true,
      enqueueOutbox: false,
    });
    store.db
      .prepare(
        'INSERT INTO orch_task_quality(task_id, binding_json) VALUES (?, ?)',
      )
      .run(bTask2.id, JSON.stringify({fileScope: ['src/shared.ts']}));
    // Project A holds an active outbox write lock on src/shared.ts.
    new DispatchOutboxFencing(store.db);
    store.db
      .prepare(
        `INSERT INTO orch_dispatch_outbox (
          dispatch_id, task_id, dispatch_epoch, spec_version, file_scope_json,
          outbox_state, settled_outcome, process_state, launch_strike_count, circuit_broken,
          last_heartbeat_at, created_at, updated_at
        ) VALUES ('dsp-proj-a-lock', ?, 1, 'v1', '["src/shared.ts"]', 'running', 'pending', 'alive', 0, 0, ?, ?, ?)`,
      )
      .run(t1.id, nowIso, nowIso, nowIso);
    assert.equal(
      shouldCoordinatorYieldAfterDispatch({
        db: store.db,
        sessionId: sessionB.id,
        runId: runB.id,
        dispatchedThisStep: true,
      }),
      false,
      'Project A outbox write lock must not cross-project block Project B ready task',
    );
    assert.equal(
      shouldCoordinatorYieldAfterDispatch({
        db: store.db,
        sessionId: session.id,
        runId: run.id,
        dispatchedThisStep: true,
        readyFrozenTaskCount: 1,
      }),
      false,
      'Remaining conflict-free ready frozen tasks must hold off premature Dispatch-and-Yield',
    );

    // P1-5 regression: Plain direct single-thread coding (even when a stale historical active orch_runs row exists
    // and the model calls read-only bot_list once) MUST preserve 24-step direct mode and NOT cap at 6 steps.
    const {post: directPost} = await master.collab.postToChannel(session.id, {
      content: '继续直接编码完成本地 8 个步骤直到完成',
      channelId,
      allowCli: false,
    });
    let directSteps = 0;
    const directMock = t.mock.method(
      master.sessionRunner,
      'runCli',
      async (input: Parameters<typeof master.sessionRunner.runCli>[0]) => {
        directSteps += 1;
        assert.ok(input.hostBridge, 'hostBridge must be active');
        if (directSteps === 1) {
          await callHostBridgeTool(input.hostBridge, 'bot_list', {});
        }
        await callHostBridgeTool(input.hostBridge, 'plan_update', {
          items: [
            ...Array.from({length: directSteps}, (_, idx) => ({
              content: `直接编码步骤 ${idx + 1}`,
              status: 'completed',
            })),
            ...(directSteps < 8
              ? [
                  {
                    content: `直接编码步骤 ${directSteps + 1}`,
                    status: 'in_progress',
                  },
                ]
              : []),
          ],
        });
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model ?? 'opencode-go/deepseek-v4.1-flash',
          providerSessionId: 'prov-direct-coding-24',
          text: `直接编码第 ${directSteps} 步完成`,
          stderr: '',
          durationMs: 5,
          exitCode: 0,
          timedOut: false,
        };
      },
    );
    await master.sessionRunner.respond({
      session,
      post: directPost,
      language: 'zh-CN',
      binding: {
        kind: 'cli',
        cliId: 'pi',
        model: 'opencode-go/deepseek-v4.1-flash',
      },
    });
    directMock.mock.restore();
    assert.equal(
      directSteps,
      8,
      `Plain direct coding mode must not be capped at 6 steps even with stale active orch_runs, got ${directSteps}`,
    );

    // End-to-end NativeSessionRunner: 2 consecutive read-only steps (thread_list_status -> thread_inspect_trace) terminate immediately at step 2.
    const {post: spinPost} = await master.collab.postToChannel(session.id, {
      content: '继续推进当前所有未完成任务直到完成',
      channelId,
      allowCli: false,
    });
    let spinSteps = 0;
    const spinMock = t.mock.method(
      master.sessionRunner,
      'runCli',
      async (input: Parameters<typeof master.sessionRunner.runCli>[0]) => {
        spinSteps += 1;
        assert.ok(input.hostBridge, 'hostBridge must be active');
        if (spinSteps === 1) {
          await callHostBridgeTool(input.hostBridge, 'plan_update', {
            items: [{content: '核查所有线程进展', status: 'in_progress'}],
          });
          await callHostBridgeTool(input.hostBridge, 'thread_list_status', {});
        } else {
          await callHostBridgeTool(input.hostBridge, 'thread_inspect_trace', {
            threadId: 'thr-digest',
            limit: spinSteps + 5,
          });
        }
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model ?? 'opencode-go/deepseek-v4.1-flash',
          providerSessionId: 'prov-anti-spin-read-only',
          text: `我会继续检查状态（第 ${spinSteps} 步）`,
          stderr: '',
          durationMs: 5,
          exitCode: 0,
          timedOut: false,
        };
      },
    );
    const spinReply = await master.sessionRunner.respond({
      session,
      post: spinPost,
      language: 'zh-CN',
      binding: {
        kind: 'cli',
        cliId: 'pi',
        model: 'opencode-go/deepseek-v4.1-flash',
      },
    });
    spinMock.mock.restore();
    assert.equal(
      spinSteps,
      2,
      `Expected read-only spin to stop immediately on step 2, got ${spinSteps}`,
    );
    assert.match(spinReply.content, /连续两步账本状态无跃迁/);

    // End-to-end NativeSessionRunner: even with genuine ledger mutation on every step, coordinator hard-caps at MAX_COORDINATOR_STEPS (6).
    const {post: capPost} = await master.collab.postToChannel(session.id, {
      content: '继续推进并验证步数上限',
      channelId,
      allowCli: false,
    });
    // Mark run as an active coordinator batch with live assignments so the turn is genuinely in coordinator mode.
    store.db
      .prepare(
        "INSERT OR REPLACE INTO orch_chief_batches(post_id, run_id, phase, language) VALUES ('post-live-batch', ?, 'waiting', 'zh-CN')",
      )
      .run(run.id);
    let capSteps = 0;
    const capMock = t.mock.method(
      master.sessionRunner,
      'runCli',
      async (input: Parameters<typeof master.sessionRunner.runCli>[0]) => {
        capSteps += 1;
        assert.ok(input.hostBridge, 'hostBridge must be active');
        if (capSteps === 1) {
          await callHostBridgeTool(input.hostBridge, 'plan_update', {
            items: [{content: '持续推进任务', status: 'in_progress'}],
          });
        }
        // Mutate real ledger (frozen-integration event) on every step so zeroDigestSteps stays 0.
        store.db
          .prepare(
            "INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES ('thr-digest','frozen-integration',?,?)",
          )
          .run(JSON.stringify({step: capSteps}), new Date().toISOString());
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model ?? 'opencode-go/deepseek-v4.1-flash',
          providerSessionId: 'prov-anti-spin-cap',
          text: `步骤 ${capSteps} 已推进账本状态`,
          stderr: '',
          durationMs: 5,
          exitCode: 0,
          timedOut: false,
        };
      },
    );
    const capReply = await master.sessionRunner.respond({
      session,
      post: capPost,
      language: 'zh-CN',
      binding: {
        kind: 'cli',
        cliId: 'pi',
        model: 'opencode-go/deepseek-v4.1-flash',
      },
    });
    capMock.mock.restore();
    assert.equal(
      capSteps,
      MAX_COORDINATOR_STEPS,
      `Expected coordinator loop hard cap at ${MAX_COORDINATOR_STEPS} steps, got ${capSteps}`,
    );
    assert.match(capReply.content, /管家步数上限（6 步）/);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('Invariant 4: requirements-collab fixes orch_messages enum and preemptively wakes chief on worker question while sibling workers remain running', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hl-collab-preempt-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {store, master} = runtime;
    master.chiefHeartbeat.setPaused(true);
    const repoDir = join(root, 'repo');
    mkdirSync(repoDir);
    writeFileSync(join(repoDir, 'server.ts'), 'export const port = 3000;\n');
    const {session} = await master.onboardFolder({
      folderPath: repoDir,
      title: 'PreemptWakeup',
    });
    const channelId = master.collab.getPrimaryChannelId(session.id);

    const posted = await master.collab.postToChannel(session.id, {
      content: '并行执行 3 个子任务并立即响应小工提问',
      channelId,
      allowCli: false,
    });
    store.db
      .prepare(
        "UPDATE v4_collab_unread_queue SET status='queued', processed_at=NULL WHERE post_id=?",
      )
      .run(posted.post.id);

    const run = runtime.orchestration.createRun({
      sessionId: session.id,
      objective: '3 concurrent workers with mid-flight question',
    });
    const tasks = [1, 2, 3].map(idx =>
      runtime.orchestration.createTask({
        runId: run.id,
        title: `Worker Task ${idx}`,
        spec: `Execute slice ${idx}`,
      }),
    );
    const dispatches = tasks.map((task, idx) =>
      runtime.orchestration.dispatchTask({
        runId: run.id,
        taskId: task.id,
        providerKey: 'pi',
        assigneeHandle: `bot:worker-${idx + 1}`,
        immediateStart: true,
        enqueueOutbox: false,
      }),
    );

    const woken: Array<{runId: string; atMs: number}> = [];
    master.collab.onChiefBatchReady = runId => {
      if (runId) woken.push({runId, atMs: Date.now()});
    };

    const runCliMock = t.mock.method(
      master.sessionRunner,
      'runCli',
      async (input: Parameters<typeof master.sessionRunner.runCli>[0]) => {
        // Parent turn sets up collecting batch; Worker 1 emits a question while Workers 2 and 3 remain running (dispatched).
        const existingBatch = store.db
          .prepare('SELECT phase FROM orch_chief_batches WHERE post_id=?')
          .get(posted.post.id) as {phase?: string} | undefined;
        if (!existingBatch) {
          store.db
            .prepare(
              "INSERT INTO orch_chief_batches(post_id, run_id, phase, language) VALUES (?, ?, 'collecting', 'zh-CN')",
            )
            .run(posted.post.id, run.id);
          // Mark Worker 1 completed/asked while Workers 2 and 3 stay 'dispatched' (waitingWorkers === 2).
          store.db
            .prepare("UPDATE orch_dispatches SET status='completed' WHERE id=?")
            .run(dispatches[0]!.dispatch.id);
          const nowIso = new Date().toISOString();
          store.db
            .prepare(
              `INSERT INTO orch_messages(
                id, run_id, from_handle, to_handle, type, priority, subject, body, read, delivered_at, created_at
              ) VALUES ('msg-q-1', ?, 'bot:worker-1', 'coordinator', 'question', 'normal', '接口字段确认', '是否兼容旧字段？', 0, NULL, ?)`,
            )
            .run(run.id, nowIso);
          store.db
            .prepare(
              `INSERT INTO orch_questions(message_id, run_id, dispatch_id, asker_handle, question, options_json, status, created_at)
               VALUES ('msg-q-1', ?, ?, 'bot:worker-1', '是否兼容旧字段？', '[]', 'pending', ?)`,
            )
            .run(run.id, dispatches[0]!.dispatch.id, nowIso);
        }
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model ?? 'opencode-go/deepseek-v4.1-flash',
          text: existingBatch
            ? '已收到 Worker 1 提问并给出兼容决策，继续等待其余 2 个 Worker 完成。'
            : '已派发 3 个并发子任务。',
          stderr: '',
          durationMs: 5,
          exitCode: 0,
          timedOut: false,
        };
      },
    );

    const startMs = Date.now();
    await master.collab.drainUnreadQueue(
      session.id,
      posted.post.id,
      false,
      true,
    );

    const waitingWorkers = Number(
      (
        store.db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM orch_dispatches WHERE run_id=? AND status IN ('pending','dispatched')",
          )
          .get(run.id) as {cnt?: number}
      ).cnt,
    );
    assert.equal(
      waitingWorkers,
      2,
      'Two sibling workers must still be running',
    );
    assert.equal(
      woken.length,
      1,
      'High-priority worker question must preemptively fire onChiefBatchReady even with waitingWorkers === 2',
    );
    assert.equal(woken[0]!.runId, run.id);
    assert.ok(
      woken[0]!.atMs - startMs < 2000,
      'Preemptive wakeup must trigger immediately without blocking on sibling workers',
    );

    // P0-1 regression: Calling resumeChiefBatches while Workers 2 and 3 are STILL running wakes the chief immediately,
    // marks ONLY the messages actually injected into chief.respond(workerEscalations) as delivered_at,
    // and NEVER silently swallows uninjected question / decision_gate / urgent messages.
    const blockerNowIso = new Date().toISOString();
    store.db
      .prepare(
        `INSERT INTO orch_messages(
          id, run_id, from_handle, to_handle, type, priority, subject, body, read, delivered_at, created_at
        ) VALUES ('msg-dg-1', ?, 'bot:worker-1', 'coordinator', 'decision_gate', 'high', '架构拍板', '是否启用新协议？', 0, NULL, ?)`,
      )
      .run(run.id, blockerNowIso);
    store.db
      .prepare(
        `INSERT INTO orch_messages(
          id, run_id, from_handle, to_handle, type, priority, subject, body, read, delivered_at, created_at
        ) VALUES ('msg-urg-1', ?, 'bot:worker-1', 'coordinator', 'escalation', 'urgent', '紧急阻塞', '端口冲突', 0, NULL, ?)`,
      )
      .run(run.id, blockerNowIso);
    store.db
      .prepare(
        `INSERT INTO orch_messages(
          id, run_id, from_handle, to_handle, type, priority, subject, body, read, delivered_at, created_at
        ) VALUES ('msg-esc-hi-1', ?, 'bot:worker-1', 'coordinator', 'escalation', 'high', '编译错误升级', '缺少环境变量', 0, NULL, ?)`,
      )
      .run(run.id, blockerNowIso);
    const injectedIdsPerCall: Array<readonly string[]> = [];
    const originalRespond = master.sessionRunner.respond.bind(
      master.sessionRunner,
    );
    const respondSpy = t.mock.method(
      master.sessionRunner,
      'respond',
      async (turnInput: Parameters<typeof master.sessionRunner.respond>[0]) => {
        injectedIdsPerCall.push(
          (turnInput.workerEscalations ?? []).map(e => e.messageId),
        );
        return originalRespond(turnInput);
      },
    );
    woken.length = 0;
    await master.collab.resumeChiefBatches(run.id);
    respondSpy.mock.restore();
    assert.equal(runCliMock.mock.callCount(), 2);
    assert.equal(injectedIdsPerCall.length, 1);
    const injectedSet = new Set(injectedIdsPerCall[0]!);
    assert.ok(
      injectedSet.has('msg-esc-hi-1'),
      'High-priority escalation must be injected into chief.respond',
    );
    for (const msgId of ['msg-esc-hi-1', 'msg-q-1', 'msg-dg-1', 'msg-urg-1']) {
      const row = store.db
        .prepare('SELECT delivered_at FROM orch_messages WHERE id=?')
        .get(msgId) as {delivered_at?: string | null};
      if (injectedSet.has(msgId)) {
        assert.ok(
          row.delivered_at,
          `Injected message ${msgId} must be marked delivered_at`,
        );
      } else {
        assert.equal(
          row.delivered_at,
          null,
          `Uninjected high-priority message ${msgId} must NEVER be silently marked delivered_at`,
        );
      }
    }
    assert.equal(
      woken.length,
      0,
      'Resuming turn must not spin-wake when no brand-new blocker arrived during the turn',
    );

    // Verify collecting->waiting SQL recognizes valid 'worker_done' schema enum (not non-existent 'report').
    const postDone = await master.collab.postToChannel(session.id, {
      content: '测试 worker_done 枚举识别',
      channelId,
      allowCli: false,
    });
    store.db
      .prepare(
        "UPDATE v4_collab_unread_queue SET status='queued', processed_at=NULL WHERE post_id=?",
      )
      .run(postDone.post.id);
    const runDone = runtime.orchestration.createRun({
      sessionId: session.id,
      objective: 'worker_done enum recognition',
    });
    const doneWoken: string[] = [];
    master.collab.onChiefBatchReady = runId => {
      if (runId) doneWoken.push(runId);
    };
    runCliMock.mock.restore();
    const doneMock = t.mock.method(
      master.sessionRunner,
      'runCli',
      async (input: Parameters<typeof master.sessionRunner.runCli>[0]) => {
        store.db
          .prepare(
            "INSERT INTO orch_chief_batches(post_id, run_id, phase, language) VALUES (?, ?, 'collecting', 'zh-CN')",
          )
          .run(postDone.post.id, runDone.id);
        store.db
          .prepare(
            `INSERT INTO orch_messages(
              id, run_id, from_handle, to_handle, type, priority, subject, body, read, delivered_at, created_at
            ) VALUES ('msg-wd-1', ?, 'bot:worker-1', 'coordinator', 'worker_done', 'normal', '完成', 'done', 0, NULL, ?)`,
          )
          .run(runDone.id, new Date().toISOString());
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model ?? 'opencode-go/deepseek-v4.1-flash',
          text: '已派发。',
          stderr: '',
          durationMs: 5,
          exitCode: 0,
          timedOut: false,
        };
      },
    );
    await master.collab.drainUnreadQueue(
      session.id,
      postDone.post.id,
      false,
      true,
    );
    doneMock.mock.restore();
    const doneBatch = store.db
      .prepare('SELECT phase FROM orch_chief_batches WHERE run_id=?')
      .get(runDone.id) as {phase?: string};
    assert.equal(doneBatch.phase, 'waiting');
    assert.ok(doneWoken.includes(runDone.id));
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
