import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import type {V4SessionDetail} from '../../src/shared/v4-types.ts';
import type {InboxItemRecord} from '../../src/shared/workspace-suite-types.ts';

test('demo records stay in their session across reads, writes, restart and pruning', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'forge-demo-suite-'));
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  const orig = process.env.HARNESSLESS_OFFLINE_DETERMINISTIC;
  process.env.HARNESSLESS_OFFLINE_DETERMINISTIC = '1';
  async function api<T>(
    path: string,
    body?: object,
    status?: number,
  ): Promise<T> {
    const response = await fetch(
      runtime.httpServer.apiBaseUrl + '/api/v4/' + path,
      {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
      },
    );
    const data = await response.json();
    assert.ok(
      status ? response.status === status : response.ok,
      JSON.stringify(data),
    );
    return data as T;
  }
  const inbox = (scope = '') =>
    api<{items: InboxItemRecord[]}>('inbox' + scope);
  try {
    await runtime.start();
    const {item: user} = await api<{item: InboxItemRecord}>('inbox', {
      title: '用户签发的验收',
      body: '真实审批内容',
      category: 'approvals',
      severity: 'high',
    });
    const {session} = await api<V4SessionDetail>('demo-run', {language: 'en'});
    const scope = '?suiteSessionId=' + session.id;
    assert.deepEqual((await inbox()).items, [user]);
    assert.ok((await inbox(scope)).items.some(item => item.id === 'inb-01'));
    assert.ok(!(await inbox(scope)).items.some(item => item.id === user.id));
    const {item: demo} = await api<{item: InboxItemRecord}>('inbox' + scope, {
      title: '仅演练的记录',
    });
    const model = t.mock.method(
      runtime.master.gateway,
      'invokeAgentModel',
      async (
        input: Parameters<typeof runtime.master.gateway.invokeAgentModel>[0],
      ) => {
        assert.equal(input.agentId, 'agent-coordinator');
        assert.equal(input.toolFree, true);
        assert.equal(input.enableTools, false);
        assert.equal(input.cwd, undefined);
        assert.match(input.userPrompt, /仅演练的记录/);
        assert.doesNotMatch(input.userPrompt, /用户签发的验收/);
        return {
          mode: 'live-api' as const,
          modelLabel: 'Fixture',
          providerName: 'Fixture',
          text: 'Demo reply',
        };
      },
    );
    const reply = await api<{content: string}>('bot/quick-chat', {
      sourceSessionId: session.id,
      page: 'attention',
      recordId: demo.id,
      content: '概括这条记录',
      language: 'zh-CN',
    });
    assert.equal(reply.content, 'Demo reply');
    assert.equal(model.mock.callCount(), 1);
    const dashboard = await api<{
      recentPosts: {sessionId: string}[];
      queuedItems: {sessionId: string}[];
    }>('dashboard');
    assert.ok(
      [...dashboard.recentPosts, ...dashboard.queuedItems].every(
        record => record.sessionId !== session.id,
      ),
    );
    await runtime.stop();
    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await runtime.start();
    assert.deepEqual((await inbox()).items, [user]);
    assert.ok((await inbox(scope)).items.some(item => item.id === demo.id));
    const refs = await api<V4SessionDetail>('sessions/' + session.id);
    assert.ok(refs.posts?.length);
    await api('sessions/prune-demos', {});
    await api('inbox' + scope, undefined, 404);
    assert.deepEqual((await inbox()).items, [user]);
  } finally {
    await runtime.stop();
    if (orig === undefined)
      delete process.env.HARNESSLESS_OFFLINE_DETERMINISTIC;
    else process.env.HARNESSLESS_OFFLINE_DETERMINISTIC = orig;
    rmSync(dataDir, {recursive: true, force: true});
  }
});

test('an old global sample requires matching fixture content; changed records and user records remain visible', () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-legacy-suite-'));
  const path = join(root, 'data.sqlite');
  let store = new ForgeStore(path);
  try {
    store.suite.loadDemoWorkspace();
    store.db
      .prepare(
        "UPDATE v4_inbox_items SET title='我的签收凭证' WHERE id='inb-01'",
      )
      .run();
    const real = store.suite.createInboxItem({
      title: 'PR #418 requires independent cross-model review sign-off',
      category: 'reviews',
      body: 'Actual delivery',
      sourceLabel: 'team',
    });
    // Simulate opening a database from a release that installed the samples globally.
    store.db
      .prepare(
        "DELETE FROM v4_settings_kv WHERE key='workspace_suite_samples_isolated_v1'",
      )
      .run();
    store.close();
    store = new ForgeStore(path);
    assert.deepEqual(
      store.suite
        .listInbox()
        .map(item => item.id)
        .sort(),
      ['inb-01', real.id].sort(),
    );
    assert.equal(store.suite.markAllInboxRead(), 2);
    assert.equal(store.suite.listInbox().length, 2);
    assert.ok(store.suite.getInboxItem('inb-02'));
    assert.equal(store.suite.listTasks().length, 0);
    assert.equal(store.suite.listMeetings().length, 0);
    assert.equal(store.suite.listWhiteboards().length, 0);
    assert.equal(store.suite.listNotes().length, 0);
    assert.equal(store.suite.listWorkflows().length, 0);
    assert.equal(store.suite.listMessageThreads().length, 0);
    assert.equal(store.suite.listMemories().length, 0);
  } finally {
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});
