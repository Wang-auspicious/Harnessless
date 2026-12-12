import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createChiefThreadHandlers} from '../../src/main/bots/chief-thread-tools.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {LocalCliInvokeRequest} from '../../src/main/providers/local-cli-discovery.ts';
import {
  buildHostToolDefinitions,
  startHostToolBridgeServer,
} from '../../src/main/session/host-tool-bridge-server.ts';
import type {V4SseEvent} from '../../src/shared/v4-types.ts';

function initTempGitRepo(root: string, name: string): string {
  const dir = join(root, name);
  mkdirSync(dir, {recursive: true});
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Verifier', '-c', 'user.email=test@localhost', ...args],
      {cwd: dir, encoding: 'utf8', windowsHide: true},
    );
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), `# ${name}\ninitial\n`, 'utf8');
  git('add', '.');
  git('commit', '-qm', 'init');
  return dir;
}

test('HostToolBridgeServer enforces token auth and serves both /tool-call and /mcp JSON-RPC', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-d2-bridge-'));
  try {
    const calls: Array<{tool: string; args: Record<string, unknown>}> = [];
    const bridge = await startHostToolBridgeServer({
      dataDir: root,
      sessionId: 'sess-bridge',
      cliId: 'pi',
      tools: [
        {
          name: 'plan_update',
          description: 'Update plan',
          inputSchema: {type: 'object', properties: {}},
        },
      ],
      onToolCall: async (tool, args) => {
        calls.push({tool, args});
        return {accepted: true, tool};
      },
    });
    try {
      const unauth = await fetch(`${bridge.url}/tool-call`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({tool: 'plan_update', args: {}}),
      });
      assert.equal(unauth.status, 401);

      const okRes = await fetch(`${bridge.url}/tool-call`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Harnessless-Bridge-Token': bridge.token,
        },
        body: JSON.stringify({
          tool: 'plan_update',
          args: {items: [{content: 'Phase 1', status: 'in_progress'}]},
          callId: 'c1',
        }),
      });
      const okJson = (await okRes.json()) as {ok: boolean; result: unknown};
      assert.equal(okJson.ok, true);
      assert.equal(calls.length, 1);

      const mcpList = await fetch(`${bridge.url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Harnessless-Bridge-Token': bridge.token,
        },
        body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'}),
      });
      const listJson = (await mcpList.json()) as {
        result: {tools: Array<{name: string}>};
      };
      assert.deepEqual(
        listJson.result.tools.map(t => t.name),
        ['plan_update'],
      );

      const request = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Harnessless-Bridge-Token': bridge.token,
          'X-Harnessless-Request': '182b5c46-8451-49b1-93e4-69560d32dbf5',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {name: 'plan_update', arguments: {tag: 'mcp'}},
        }),
      };
      const lost = await fetch(`${bridge.url}/mcp`, request);
      await lost.body?.cancel();
      const mcpCall = await fetch(`${bridge.url}/mcp-receipt`, request);
      const callJson = (await mcpCall.json()) as {
        result: {content: Array<{text: string}>};
      };
      assert.match(callJson.result.content[0]!.text, /"accepted":true/);
      assert.equal(calls.length, 2);
    } finally {
      await bridge.close();
    }
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('NativeSessionRunner launches persistent tool-enabled CLI, bridges host tools & native events, and filters finished batches', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hl-d2-runner-'));
  const repoDir = initTempGitRepo(root, 'alpha');
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {session, channels} = await runtime.master.onboardFolder({
      folderPath: repoDir,
      title: 'Alpha',
      language: 'en',
    });
    const channelId = channels?.[0]?.id ?? 'ch-general';
    const events: V4SseEvent[] = [];
    t.mock.method(runtime.httpServer, 'broadcast', (ev: V4SseEvent) => {
      events.push(ev);
    });

    const hostToolList = buildHostToolDefinitions(runtime.master.chiefTools);
    assert.ok(hostToolList.some(d => d.name === 'plan_update'));
    assert.ok(hostToolList.some(d => d.name === 'thread_spawn'));
    assert.ok(hostToolList.some(d => d.name === 'thread_inspect_trace'));

    let capturedReq: LocalCliInvokeRequest | undefined;
    t.mock.method(
      runtime.master.sessionRunner,
      'runCli',
      async (req: LocalCliInvokeRequest) => {
        capturedReq = req;
        assert.equal(req.enableTools, true);
        assert.notEqual(req.strictToolFree, true);
        assert.equal(req.cwd, repoDir);
        assert.ok(req.sessionFile?.endsWith('.jsonl'));
        assert.ok(req.extraEnv?.HARNESSLESS_BRIDGE_URL);
        assert.ok(req.extraEnv?.HARNESSLESS_BRIDGE_TOKEN);

        req.onProgress?.('summary', 'Analyzing README and planning work.');
        req.onToolEvent?.({
          phase: 'start',
          callId: 'native-read-1',
          toolName: 'Read',
          args: {path: 'README.md'},
        });
        req.onToolEvent?.({
          phase: 'end',
          callId: 'native-read-1',
          toolName: 'Read',
          ok: true,
          summary: '# alpha',
        });

        const planRes = await fetch(
          `${req.extraEnv!.HARNESSLESS_BRIDGE_URL}/tool-call`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Harnessless-Bridge-Token':
                req.extraEnv!.HARNESSLESS_BRIDGE_TOKEN!,
            },
            body: JSON.stringify({
              tool: 'plan_update',
              callId: 'host-plan-1',
              args: {
                items: [
                  {
                    phase: 'Phase 1',
                    content: 'Read README.md',
                    status: 'completed',
                  },
                  {
                    phase: 'Phase 2',
                    content: 'Verify output',
                    status: 'completed',
                  },
                ],
              },
            }),
          },
        );
        const planData = (await planRes.json()) as {ok: boolean};
        assert.equal(planData.ok, true);

        req.onProgress?.('text', 'Inspected README.md directly.');
        return {
          ok: true,
          cliId: req.cliId,
          model: 'mock-pi',
          text: 'Inspected README.md directly.',
          thinking: 'Analyzing README and planning work.',
          transcriptPath: req.sessionFile,
          stderr: '',
          durationMs: 12,
          exitCode: 0,
          timedOut: false,
        };
      },
    );

    const posted = await runtime.master.collab.postToChannel(session.id, {
      channelId,
      content: 'Read README.md and summarize it.',
      language: 'en',
      allowCli: true,
      composerRun: {mode: 'live', cliId: 'pi'},
    });
    assert.ok(capturedReq);
    assert.equal(posted.spawnedCount, 1);

    const binding = runtime.master.sessionRunner.getBinding(
      session.id,
      channelId,
    );
    assert.ok(binding?.sessionFile?.endsWith('.jsonl'));

    const journalEntries = events
      .filter(e => e.type === 'session.journal.entry')
      .map(e => e.entry);
    const toolEntries = journalEntries.filter(e => e.kind === 'tool_call');
    assert.ok(
      toolEntries.some(
        e => e.payload['tool'] === 'Read' && e.status === 'completed',
      ),
    );
    assert.ok(
      toolEntries.some(
        e => e.payload['tool'] === 'plan_update' && e.status === 'completed',
      ),
    );
    assert.ok(!toolEntries.some(e => e.payload['tool'] === 'protocol'));

    const thinkingEntry = journalEntries.find(
      e =>
        e.kind === 'thinking' &&
        String(e.payload['text'] ?? '').includes('Analyzing README'),
    );
    assert.ok(thinkingEntry);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('chief-thread-tools fixes: trace transcript lookup, repo.localPath diff/audit fallback, non-blocking project steer, finished batch remount, and cross-run orchTaskId', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-d2-thread-tools-'));
  const repoA = initTempGitRepo(root, 'proj-a');
  const repoB = initTempGitRepo(root, 'proj-b');
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const onboardA = await runtime.master.onboardFolder({
      folderPath: repoA,
      title: 'Project A',
      language: 'en',
    });
    const onboardB = await runtime.master.onboardFolder({
      folderPath: repoB,
      title: 'Project B',
      language: 'en',
    });
    const sessionA = onboardA.session;
    const sessionB = onboardB.session;
    const postA = await runtime.master.collab.postToChannel(sessionA.id, {
      content: 'Coordinate tasks on Project A',
      language: 'en',
      allowCli: false,
    });

    const handlers = createChiefThreadHandlers({
      master: runtime.master,
      store: runtime.store,
      runner: runtime.runner,
      worktrees: runtime.worktrees,
      dataDir: runtime.dataDir,
      invocationSource: {
        sourcePostId: postA.post.id,
        sourceSessionId: sessionA.id,
        channelId: postA.post.channelId,
        authorizedRepoIds: [sessionA.repoId],
        language: 'en',
        readOnly: false,
      },
    });

    // 1. Spawn a lightweight thread (no worktreePath) and write a real transcript JSONL file
    const light = await handlers.thread_spawn({
      repoId: sessionA.repoId,
      botId: 'pm-analyst',
      threadKind: 'bot_task',
      title: 'Inspect Project A',
      goal: 'Review README changes',
      autoStart: false,
    });
    const nativeSessionsDir = join(runtime.dataDir, 'native-sessions');
    mkdirSync(nativeSessionsDir, {recursive: true});
    const fakeTranscript = join(nativeSessionsDir, `${light.id}.jsonl`);
    writeFileSync(
      fakeTranscript,
      `${JSON.stringify({type: 'message_end', message: {role: 'assistant', content: [{type: 'text', text: 'trace line ok'}]}})}\n`,
      'utf8',
    );
    runtime.store.db
      .prepare('UPDATE chief_threads SET transcript_path=? WHERE id=?')
      .run(fakeTranscript, light.id);

    // Fix #1: thread_inspect_trace must NOT crash on missing native_session_file column and must read real JSONL tail
    const trace = handlers.thread_inspect_trace({
      threadId: light.id,
      includeNativeTailLines: 5,
    });
    assert.equal(trace.threadId, light.id);
    assert.ok(
      trace.nativeSessionTail.some(line => line.includes('trace line ok')),
      JSON.stringify(trace),
    );

    // Fix #2: thread_inspect_diff & thread_audit_turn fall back to repo.localPath when worktreePath is empty
    writeFileSync(join(repoA, 'README.md'), '# proj-a\nupdated line\n', 'utf8');
    const diff = handlers.thread_inspect_diff({threadId: light.id});
    assert.equal(diff.worktreePath, repoA);
    assert.ok(diff.changedFiles.includes('README.md'), JSON.stringify(diff));
    const audit = handlers.thread_audit_turn({threadId: light.id});
    assert.equal(audit.changedFilesCount, 1);

    // Fix #3 & #4: orch_chief_batches remounts from 'finished' -> 'collecting' and project main session thread_steer dispatches asynchronously
    const run = runtime.master.orchestration.createRun({
      sessionId: sessionA.id,
      objective: 'Wave 1',
    });
    const prevTask = runtime.master.orchestration.createTask({
      runId: run.id,
      title: 'Old finished task',
      spec: 'Done',
      assignedProvider: 'pi',
    });
    const prevDispatch = runtime.master.orchestration.dispatchTask({
      runId: run.id,
      taskId: prevTask.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:pm-analyst:old',
      appThreadId: light.id,
      immediateStart: true,
      enqueueOutbox: false,
    });
    runtime.store.db
      .prepare("UPDATE orch_dispatches SET status='completed' WHERE id=?")
      .run(prevDispatch.dispatch.id);
    runtime.store.db
      .prepare("INSERT INTO orch_chief_batches VALUES (?, ?, 'finished', 'en')")
      .run(postA.post.id, run.id);

    // Steer from a project main session (not bot inbox) must return asyncDispatched immediately
    const steerResult = (await handlers.thread_steer({
      threadId: light.id,
      action: 'continue',
      instruction: 'Follow up on README changes',
    })) as {asyncDispatched?: boolean; orchRunId?: string};
    assert.equal(steerResult.asyncDispatched, true);
    assert.equal(steerResult.orchRunId, run.id);

    const batchRow = runtime.store.db
      .prepare('SELECT phase FROM orch_chief_batches WHERE post_id=?')
      .get(postA.post.id) as {phase?: string} | undefined;
    assert.equal(batchRow?.phase, 'collecting');

    // Active dispatch count must exclude the already-completed historical dispatch
    const activeCount = runtime.store.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM orch_dispatches WHERE run_id=? AND status IN ('pending','dispatched')",
      )
      .get(run.id) as {cnt?: number} | undefined;
    const totalCount = runtime.store.db
      .prepare('SELECT COUNT(*) AS cnt FROM orch_dispatches WHERE run_id=?')
      .get(run.id) as {cnt?: number} | undefined;
    assert.equal(Number(totalCount?.cnt), 2);
    assert.ok(Number(activeCount?.cnt) <= 1);

    // Fix #5: thread_spawn admits orchTaskId from another run of the same project, rejects unauthorized project
    const secondRunA = runtime.master.orchestration.createRun({
      sessionId: sessionA.id,
      objective: 'Second run on Project A',
    });
    const crossRunTaskA = runtime.master.orchestration.createTask({
      runId: secondRunA.id,
      title: 'Cross-run task A',
      spec: 'Review A',
      assignedProvider: 'pi',
    });
    const spawnedSameProj = await handlers.thread_spawn({
      repoId: sessionA.repoId,
      botId: 'pm-analyst',
      threadKind: 'bot_task',
      orchTaskId: crossRunTaskA.id,
      title: 'Bound cross-run task',
      goal: 'Continue cross-run task',
      autoStart: false,
    });
    assert.ok(spawnedSameProj.id);

    const runB = runtime.master.orchestration.createRun({
      sessionId: sessionB.id,
      objective: 'Unauthorized Project B run',
    });
    const taskB = runtime.master.orchestration.createTask({
      runId: runB.id,
      title: 'Task B',
      spec: 'Secret',
      assignedProvider: 'pi',
    });
    await assert.rejects(
      () =>
        handlers.thread_spawn({
          repoId: sessionA.repoId,
          botId: 'pm-analyst',
          threadKind: 'bot_task',
          orchTaskId: taskB.id,
          title: 'Cross-project steal',
          goal: 'Should be rejected',
          autoStart: false,
        }),
      /source project/i,
    );
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
