import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {chiefToolSchemas} from '../../src/main/bots/chief-tool-contract.ts';
import {listChiefThreads} from '../../src/main/bots/chief-thread-tools.ts';
import {
  answerNativeProviderPrompt,
  isNativeProviderPromptLive,
} from '../../src/main/providers/native-provider-prompts.ts';
import type {NativeProviderPrompt} from '../../src/shared/native-provider-prompt.ts';

test('upgrading built-in procedures preserves short user edits and shared guidance', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-guidance-'));
  try {
    const store = new BotWorkspaceStore(dir);
    const files = [
      join(store.root, 'core-builder', 'AGENTS.md'),
      join(store.root, '_playbooks', 'openspec-writing-playbook.md'),
    ];
    store.close();
    for (const file of files)
      writeFileSync(file, 'Keep the local release checklist.\n');
    new BotWorkspaceStore(dir).close();
    assert.deepEqual(
      files.map(file => readFileSync(file, 'utf8')),
      [
        'Keep the local release checklist.\n',
        'Keep the local release checklist.\n',
      ],
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test(
  'Bot model overrides only take effect after the person approves the unchanged route',
  {timeout: 10_000},
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'hl-model-'));
    const runtime = new ForgeRuntime({dataDir: root, seedDemoOnEmpty: false});
    try {
      const {master} = runtime;
      const home = master.botGroups.openHome('chief-supervisor');
      const {message} = master.botGroups.store.appendMessageWithPending({
        groupId: home.id,
        threadId: '',
        author: {kind: 'owner', name: 'Person'},
        text: 'Review performance options',
        handoffDepth: 0,
        turns: [],
        pendingContexts: new Map(),
      });
      const target = 'architect-lead';
      const settings = () => master.botWorkspaces.get(target);
      master.botWorkspaces.update(target, {
        primaryCli: 'codex',
        model: 'gpt-6.1-sol',
      });
      const ctx = {
        sourceSessionId: home.id,
        sourcePostId: message.id,
        channelId: home.id,
        botId: 'chief-supervisor',
        language: 'zh-CN' as const,
        readOnly: false,
        authorizedRepoIds: [],
      };
      const input = {
        botId: target,
        cliId: 'codex',
        model: 'gpt-6-astra',
        modelChangeReason: '需要多角度审校',
      };
      function propose(callId: string) {
        let publish!: (prompt: NativeProviderPrompt) => void;
        const pending = new Promise<NativeProviderPrompt>(resolve => {
          publish = resolve;
        });
        const call = master.chiefTools.execute('bot_wake', input, {
          ...ctx,
          callId,
          publishModelApproval: prompt => {
            if (prompt.status === 'pending') publish(prompt);
          },
        });
        return {
          call,
          pending: Promise.race([
            pending,
            call.then(() => {
              throw new Error('Model change completed without approval');
            }),
          ]),
        };
      }

      await assert.rejects(
        master.chiefTools.execute('bot_wake', input, ctx),
        /requires confirmation/,
      );
      const rejected = propose('deny-change');
      const pending = await rejected.pending;
      assert.equal(pending.personOnly, true);
      assert.match(pending.detail ?? '', /gpt-6\.1-sol → codex · gpt-6-astra/);
      assert.equal(settings().model, 'gpt-6.1-sol');
      await answerNativeProviderPrompt(pending.id, {action: 'deny'});
      await assert.rejects(rejected.call, /deny/);
      assert.equal(settings().model, 'gpt-6.1-sol');
      assert.equal(isNativeProviderPromptLive(pending.id), false);

      const stale = propose('stale-change');
      const stalePrompt = await stale.pending;
      master.botWorkspaces.update(target, {model: 'gpt-6-luna'});
      await answerNativeProviderPrompt(stalePrompt.id, {action: 'allow'});
      await assert.rejects(stale.call, /模型配置已改变/);
      assert.equal(settings().model, 'gpt-6-luna');

      const approved = propose('allow-change');
      await answerNativeProviderPrompt((await approved.pending).id, {
        action: 'allow',
      });
      await approved.call;
      assert.equal(settings().model, 'gpt-6-astra');
      master.botWorkspaces.update(target, {model: 'gpt-6-luna'});
      await master.chiefTools.execute('bot_wake', input, {
        ...ctx,
        callId: 'allow-change',
      });
      assert.equal(settings().model, 'gpt-6-luna');
    } finally {
      await runtime.stop();
      rmSync(root, {recursive: true, force: true});
    }
  },
);

test('a queued delegation is visible only in its project and clears after delivery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chief-inflight-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  let release!: () => void;
  const hold = new Promise<void>(resolve => {
    release = resolve;
  });
  try {
    const {master} = runtime;
    const open = async (name: string) => {
      const folderPath = join(root, name);
      mkdirSync(folderPath);
      const {session} = await master.onboardFolder({folderPath});
      const channelId = master.collab.getPrimaryChannelId(session.id);
      const {post} = await master.collab.postToChannel(session.id, {
        content: '/projects',
        channelId,
        allowCli: false,
      });
      return {
        sourceSessionId: session.id,
        sourcePostId: post.id,
        channelId,
        language: 'en' as const,
        readOnly: false,
        authorizedRepoIds: [session.repoId],
      };
    };
    const first = await open('first');
    const second = await open('second');
    const botId = 'core-builder';
    let started!: () => void;
    const writing = new Promise<void>(resolve => {
      started = resolve;
    });
    master.gateway.invokeAgentModel = async () => {
      started();
      await hold;
      return {
        mode: 'live-api',
        modelLabel: 'fixture',
        providerName: 'fixture',
        text: 'Reviewed',
      };
    };
    const inspect = async (ctx: typeof first) => {
      const {bots} = (await master.chiefTools.execute('bot_list', {}, ctx)) as {
        bots: {
          botId: string;
          homeGroupId: string;
          messages: {running: number; queued: number};
        }[];
      };
      return bots.find(b => b.botId === botId)!;
    };
    const send = async (message: string) =>
      (await master.chiefTools.execute(
        'bot_message',
        {botId, message},
        first,
      )) as {homeGroupId: string; messages: {running: number; queued: number}};
    const receipt = await send('Check source records.');
    await writing;
    const followUpMessage = 'Check the associated images.';
    const followUp = await send(followUpMessage);
    const queue = await inspect(first);
    const unrelated = await inspect(second);
    const dispatchStates = () =>
      runtime.store.db
        .prepare(
          'SELECT d.status,d.dispatched_at FROM orch_dispatches d JOIN orch_runs r ON r.id=d.run_id WHERE r.session_id=? ORDER BY d.rowid',
        )
        .all(first.sourceSessionId)
        .map(row => [row.status, Boolean(row.dispatched_at)]);
    assert.deepEqual(dispatchStates(), [
      ['dispatched', true],
      ['pending', false],
    ]);
    release();
    await master.botGroups.waitForIdle();
    assert.deepEqual(
      dispatchStates().map(row => row[1]),
      [true, true],
    );
    assert.equal(queue.homeGroupId, receipt.homeGroupId);
    assert.deepEqual(queue.messages, {running: 1, queued: 1});
    assert.deepEqual(followUp.messages, queue.messages);
    assert.deepEqual(unrelated.messages, {running: 0, queued: 0});
    assert.deepEqual((await inspect(first)).messages, {running: 0, queued: 0});
    const replay = await send(followUpMessage);
    assert.deepEqual(replay.messages, {running: 0, queued: 0});
  } finally {
    release();
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('A direct review only reads the source project in a fresh native session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-project-review-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {master} = runtime;
    master.chiefHeartbeat.setPaused(true);
    const project = async (title: string) => {
      const folderPath = join(root, title);
      mkdirSync(folderPath);
      return (await master.onboardFolder({folderPath, title})).session;
    };
    const source = await project('source');
    const other = await project('other');
    const channelId = master.collab.getPrimaryChannelId(source.id);
    const {post} = await master.collab.postToChannel(source.id, {
      content: '/projects',
      channelId,
      allowCli: false,
    });
    const ctx = {
      sourceSessionId: source.id,
      sourcePostId: post.id,
      channelId,
      language: 'zh-CN' as const,
      readOnly: false,
      authorizedRepoIds: [source.repoId, other.repoId],
    };
    const botId = 'independent-critic';
    master.botWorkspaces.update(botId, {
      primaryCli: 'codex',
      model: 'gpt-6-luna',
    });
    const review = {
      botId,
      message: 'Check the project record',
      repoId: source.repoId,
      readOnly: true,
      waitForReply: true,
    };
    let request:
      Parameters<typeof master.gateway.invokeAgentModel>[0] | undefined;
    master.gateway.invokeAgentModel = async input => {
      request = input;
      return {
        mode: 'live-api',
        modelLabel: 'fixture',
        providerName: 'fixture',
        text: 'Reviewed',
      };
    };
    const send = (args: object) =>
      master.chiefTools.execute('bot_message', args, ctx);
    for (const override of [
      {repoId: other.repoId},
      {projectPath: other.workspacePath},
      {model: 'another'},
      {cliId: 'pi'},
    ]) {
      await assert.rejects(send({...review, ...override}), {
        code: 'POLICY_DENIED',
      });
    }
    const direct = {
      botId,
      message: 'Check the project record independently',
      repoId: source.repoId,
      waitForReply: true,
    };
    for (const input of [direct, review]) {
      await send(input);
      assert.equal(request?.cwd, source.workspacePath);
      assert.equal(request?.readOnly, true);
      assert.equal(request?.scopedWorktree, true);
      assert.equal(request?.persistSession, false);
      assert.equal(request?.resumeSessionId, undefined);
      assert.equal(request?.sessionFile, undefined);
      assert.equal(request?.inheritExternalMcp, false);
    }
    await send({...direct, botId: 'core-builder'});
    assert.equal(request?.persistSession, true);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('总管只在需要人处理时发通知，工具归属与重投绑定到真实消息', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chief-health-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {store, master} = runtime;
    const heart = master.chiefHeartbeat;
    heart.setPaused(true);
    const repo = join(root, 'store');
    mkdirSync(repo);
    writeFileSync(join(repo, 'balance.ts'), 'export const balance = 12;\n');
    const {session} = await master.onboardFolder({
      folderPath: repo,
      title: '结算',
    });

    const channel = master.collab.getPrimaryChannelId(session.id);
    const user = await master.collab.postToChannel(session.id, {
      content: '/projects',
      channelId: channel,
      allowCli: false,
    });
    const ctx = {
      sourceSessionId: session.id,
      sourcePostId: user.post.id,
      channelId: channel,
      language: 'zh-CN' as const,
      readOnly: false,
      authorizedRepoIds: [session.repoId],
    };
    assert.deepEqual(
      master.chiefTools.definitions.map(tool => tool.name).sort(),
      Object.keys(chiefToolSchemas).sort(),
    );
    for (const [, schema] of Object.entries(chiefToolSchemas))
      assert.throws(() => schema.parse({extra: '没有登记的参数'}));
    await assert.rejects(
      master.chiefTools.execute(
        'workspace_list_projects',
        {},
        {...ctx, sourcePostId: 'missing-source'},
      ),
    );
    await assert.rejects(
      master.chiefTools.execute(
        'memory_record',
        {
          botId: 'chief-supervisor',
          kind: 'rule',
          title: '读取',
          summary: '无写入权限',
          pinned: false,
        },
        {...ctx, readOnly: true},
      ),
    );
    const source = {
      botId: 'chief-supervisor',
      kind: 'rule',
      title: '结算精度',
      summary: '金额采用两位小数',
      pinned: true,
    };
    const mem = await master.chiefTools.execute('memory_record', source, {
      ...ctx,
      callId: 'confirmed-memory',
    });
    assert.deepEqual(
      await master.chiefTools.execute('memory_record', source, {
        ...ctx,
        callId: 'confirmed-memory',
      }),
      mem,
    );
    assert.deepEqual(
      store.suite
        .listMemories()
        .filter(m => m.title === '结算精度')
        .map(m => m.sessionId),
      [session.id],
    );
    assert.doesNotMatch(
      master.botWorkspaces.readDocument('chief-supervisor', 'MEMORY.md'),
      /结算精度/,
    );
    const initialCount = store.suite.listInbox().length;
    heart.setPaused(false);
    await heart.trigger();
    assert.equal(heart.status().lastResult, 'HEARTBEAT_OK');
    assert.equal(store.suite.listInbox().length, initialCount);
    assert.match(
      readFileSync(
        join(
          runtime.dataDir,
          'bots',
          'chief-supervisor',
          'memory',
          new Date().toISOString().slice(0, 10) + '.md',
        ),
        'utf8',
      ),
      /HEARTBEAT_OK/,
    );
    // Feed a repeated, observed gate failure into the same watchdog used by live workers.
    listChiefThreads(store);
    store.db
      .prepare(
        `INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,source_session_id,source_post_id,channel_id)
    VALUES (?,?,?,'core-builder','结算验收','核对结算','single_worker','failed','[]',?,?,?,?)`,
      )
      .run(
        'health-test',
        session.id,
        session.repoId,
        new Date().toISOString(),
        session.id,
        user.post.id,
        channel,
      );
    const item = store.suite.createTask({
      sessionId: session.id,
      title: '真实任务',
      status: 'blocked',
    });
    const embed = {
      threadId: 'health-test',
      entityType: 'task',
      entityId: item.id,
      title: '模型标题',
      status: 'done',
    };
    await assert.rejects(
      master.chiefTools.execute(
        'whiteboard_sync_entity',
        {...embed, entityId: 'missing'},
        ctx,
      ),
    );
    await master.chiefTools.execute('whiteboard_sync_entity', embed, ctx);
    const projected = store.suite
      .listWhiteboards()
      .find(board => board.sessionId === session.id)
      ?.embeddedEntities.find(e => e.entityId === item.id);
    assert.equal(projected?.title, '真实任务');
    assert.equal(projected?.status, 'blocked');
    for (let i = 0; i < 2; i++)
      heart.observe({
        threadId: 'health-test',
        kind: 'failed',
        detail: '验收命令未通过',
      });
    await heart.trigger();
    await heart.trigger();
    assert.equal(store.suite.listInbox().length, initialCount + 1);
    assert.equal(
      store.suite.getInboxItem('health-health-test')?.sessionId,
      session.id,
    );
    heart.observe({
      threadId: 'health-test',
      kind: 'verified',
      detail: '仓库门禁退出 0',
    });
    assert.equal(
      store.suite.getInboxItem('health-health-test')?.resolved,
      true,
    );

    const run = runtime.orchestration.createRun({
      sessionId: session.id,
      objective: 'Review',
    });
    store.db
      .prepare("INSERT INTO orch_chief_batches VALUES (?,?,'waiting','en')")
      .run(user.post.id, run.id);
    const task = runtime.orchestration.createTask({
      runId: run.id,
      title: 'Review',
      spec: 'Read the workspace',
    });
    const {dispatch} = runtime.orchestration.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'reviewer',
      immediateStart: true,
      enqueueOutbox: false,
    });
    runtime.orchestration.failDispatch(dispatch.id, 'Provider unavailable');
    store.db
      .prepare(
        "UPDATE chief_threads SET dispatch_id=?, status='failed', operation=NULL WHERE id='health-test'",
      )
      .run(dispatch.id);
    heart.observe({
      threadId: 'health-test',
      kind: 'failed',
      detail: 'Provider unavailable',
    });
    await heart.trigger();
    const heartbeat = store.db
      .prepare(
        "SELECT retries FROM chief_heartbeat_threads WHERE id='health-test'",
      )
      .get();
    assert.equal(heartbeat?.retries, 0);
    assert.equal(
      store.suite.getInboxItem('health-health-test')?.resolved,
      false,
    );
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test(
  'workspace continuations use the configured chief route even when the legacy coordinator differs',
  {timeout: 30000},
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'hl-chief-selection-'));
    const runtime = new ForgeRuntime({
      dataDir: join(root, 'data'),
      seedDemoOnEmpty: false,
    });
    try {
      await runtime.start();
      const {master} = runtime;
      master.chiefHeartbeat.setPaused(true);
      const folderPath = join(root, 'project');
      mkdirSync(folderPath);
      const {session} = await master.onboardFolder({
        folderPath,
        title: 'Selection',
      });
      const legacy = master.gateway
        .listAgents()
        .find(a => a.handle === 'coordinator')!;
      master.gateway.updateAgentBinding(legacy.id, {
        bindingKind: 'cli_harness',
        harnessId: 'codex',
        modelId: 'legacy-sentinel',
      });
      master.botWorkspaces.update('chief-supervisor', {
        primaryCli: 'codex',
        model: 'gpt-6-luna',
        thinkingLevel: 'high',
      });
      const channelId = master.collab.getPrimaryChannelId(session.id);
      master.sessionRunner.runCli = async input => {
        assert.equal(input.cliId, 'codex');
        assert.equal(
          input.thinkingLevel,
          input.model === 'explicit-sentinel' ? 'low' : 'high',
        );
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model ?? '',
          attestedModel: input.model,
          providerSessionId: input.resumeSessionId ?? 'native-' + input.model,
          text: 'Selection recorded',
          stderr: '',
          durationMs: 1,
          exitCode: 0,
          timedOut: false,
        };
      };
      const send = async (content: string, explicit = false) => {
        await master.collab.postToChannel(session.id, {
          content,
          channelId,
          ...(explicit
            ? {
                composerRun: {
                  cliId: 'codex' as const,
                  model: 'explicit-sentinel',
                  thinkingLevel: 'low' as const,
                },
              }
            : {}),
        });
        return master.sessionRunner.getBinding(session.id, channelId);
      };
      assert.equal(
        (await send('Review my selection', true))?.model,
        'explicit-sentinel',
      );
      const resumed = await send('Continue the authorized repair');
      assert.equal(resumed?.model, 'gpt-6-luna');
      assert.equal(resumed.providerSessionId, 'native-gpt-6-luna');
      assert.equal(
        master.gateway.listAgents().find(a => a.id === legacy.id)?.modelId,
        'legacy-sentinel',
      );
    } finally {
      await runtime.stop();
      rmSync(root, {recursive: true, force: true});
    }
  },
);
