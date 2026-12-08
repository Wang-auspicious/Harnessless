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
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {chiefToolSchemas} from '../../src/main/bots/chief-tool-contract.ts';
import {listChiefThreads} from '../../src/main/bots/chief-thread-tools.ts';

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
