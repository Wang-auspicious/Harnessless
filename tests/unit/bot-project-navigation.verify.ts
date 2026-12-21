import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {resolveBotBridgeForHost} from '../../src/main/bots/bot-bridge.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {upsertThreadUserMeta} from '../../src/main/daemon/runtime-media-and-thread-routes.ts';
import type {
  CollabPostRecord,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

test('global Bot Home sees its visible work and refreshes it after archival', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-home-summary-'));
  const app = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    const {master, store} = app;
    const workspace = join(root, 'maple');
    mkdirSync(workspace);
    const {session} = await master.onboardFolder({
      folderPath: workspace,
      executionMode: 'local',
    });
    const bridge = resolveBotBridgeForHost(store.db, master.botWorkspaces);
    const assign = (botId: string, title: string) =>
      bridge.dispatchThreadFromBot({
        bots: master.botWorkspaces,
        hostStore: store,
        sessionId: session.id,
        repoId: session.repoId,
        botId,
        title,
        goal: 'Review delivery',
      }).threadId;
    const threadId = assign('pm-analyst', 'Maple schedule');
    assign('architect-lead', 'Maple interfaces');
    const groups = master.botGroups;
    const ask = async (project?: string) => {
      let prompt: string | undefined;
      master.gateway.invokeAgentModel = async input => {
        prompt = input.systemPrompt;
        return {
          mode: 'live-api',
          modelLabel: 'fixture',
          providerName: 'fixture',
          text: 'Ready',
        };
      };
      const room = groups.openHome('pm-analyst', project);
      await groups.sendMessage({
        groupId: room.id,
        text: 'What is in progress?',
      });
      await groups.waitForIdle();
      assert.ok(prompt);
      return prompt;
    };

    const fresh = await ask();
    assert.ok(fresh.includes(session.workspacePath));
    assert.match(fresh, /Maple schedule/);
    assert.doesNotMatch(fresh, /Maple interfaces/);
    assert.doesNotMatch(await ask(workspace), /Maple schedule/);

    upsertThreadUserMeta(store.db, threadId, {archived: true});
    const after = await ask();
    assert.doesNotMatch(after, /Maple schedule/);
    assert.ok(after.includes(session.workspacePath));
  } finally {
    await app.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('Bot inventory and its read-only delegation reference exact registered conversations for same-name repositories', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-bot-project-reference-'));
  const dataDir = join(root, 'data');
  let app = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await app.start();
    const request = async <T>(path: string, input?: object): Promise<T> => {
      const response = await fetch(app.httpServer.apiBaseUrl + path, {
        method: input ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${app.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: input && JSON.stringify(input),
      });
      const data: unknown = await response.json();
      assert.ok(response.ok, JSON.stringify(data));
      return data as T;
    };
    const projects: V4SessionDetail[] = [];
    for (const parent of ['east', 'west']) {
      const repo = join(root, parent, 'Desk');
      mkdirSync(repo, {recursive: true});
      writeFileSync(join(repo, 'data.txt'), parent);
      projects.push(
        await request<V4SessionDetail>('/api/v4/onboard-folder', {
          folderPath: repo,
          title: 'Same engineering project',
          language: 'en',
        }),
      );
    }
    assert.notEqual(projects[0]?.session.id, projects[1]?.session.id);
    assert.notEqual(projects[0]?.session.repoId, projects[1]?.session.repoId);
    const {session: inbox} = await request<V4SessionDetail>(
      '/api/v4/bot/inbox',
      {language: 'en'},
    );
    const path = `/api/v4/sessions/${inbox.id}/collab/posts`;
    let modelCalls = 0;
    app.master.gateway.invokeAgentModel = async input => {
      modelCalls++;
      assert.equal(input.toolFree, true);
      return {
        mode: 'live-api',
        modelLabel: 'fixture',
        providerName: 'fixture',
        text: input.systemPrompt?.startsWith('Decompose the engineering goal')
          ? JSON.stringify([
              {
                role: 'agent-pm',
                title: 'Acceptance',
                goal: 'Review acceptance gates',
              },
              {
                role: 'agent-architect',
                title: 'Interfaces',
                goal: 'Review deployment boundaries',
              },
            ])
          : 'A fabricated project name should not become a route.',
      };
    };
    type Outcome = {
      readonly detail: V4SessionDetail;
      readonly post: CollabPostRecord;
      readonly spawnedCount: number;
    };
    const inventory = await request<Outcome>(path, {
      content: '/projects',
      language: 'en',
    });
    const answer = inventory.detail.posts?.find(
      post => post.modelLabel === 'Local Workspace Records',
    );
    assert.ok(answer);
    assert.match(answer.content, /2 projects in progress/);
    assert.equal(modelCalls, 0);
    const expected = (sourcePostId: string) =>
      projects
        .map(({session}) => ({
          sessionId: session.id,
          repositoryId: session.repoId,
          workspacePath: session.workspacePath,
          sourcePostId,
        }))
        .sort((a, b) => a.sessionId.localeCompare(b.sessionId));
    const references = (post: CollabPostRecord) =>
      post.attachments
        .flatMap(attachment =>
          attachment.kind === 'workspace_project' && attachment.workspaceProject
            ? [attachment.workspaceProject]
            : [],
        )
        .sort((a, b) => a.sessionId.localeCompare(b.sessionId));
    assert.deepEqual(references(answer), expected(inventory.post.id));

    const delegated = await request<Outcome>(path, {
      content: '/delegate Inventory the engineering work',
      language: 'en',
    });
    assert.equal(delegated.spawnedCount, 2);
    assert.equal(modelCalls, 4);
    const combined = delegated.detail.posts?.find(
      post =>
        post.parentPostId === delegated.post.id &&
        post.attachments.some(attachment => attachment.kind === 'bot_summary'),
    );
    assert.ok(combined);
    assert.match(combined.content, /fabricated project name/);
    assert.deepEqual(references(combined), expected(delegated.post.id));

    const injected = await request<Outcome>(path, {
      content: 'An attachment supplied by a human',
      language: 'en',
      attachments: [
        {
          id: 'spoof',
          kind: 'workspace_project',
          title: 'Fake',
          workspaceProject: references(answer)[0],
        },
      ],
    });
    assert.deepEqual(references(injected.post), []);

    await app.stop();
    app = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await app.start();
    const persisted = await request<{posts: readonly CollabPostRecord[]}>(path);
    assert.deepEqual(
      references(persisted.posts.find(post => post.id === answer.id)!),
      expected(inventory.post.id),
    );
    assert.deepEqual(
      references(persisted.posts.find(post => post.id === combined.id)!),
      expected(delegated.post.id),
    );
    for (const project of projects) {
      const original = await request<V4SessionDetail>(
        `/api/v4/sessions/${project.session.id}`,
      );
      assert.equal(original.session.repoId, project.session.repoId);
      assert.equal(
        original.session.workspacePath,
        project.session.workspacePath,
      );
      assert.equal(
        readFileSync(join(original.session.workspacePath, 'data.txt'), 'utf8'),
        project.session.workspacePath.includes('east') ? 'east' : 'west',
      );
    }
  } finally {
    await app.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
test('Bot inbox read-only dispatch excludes demo and benchmark registrations and accepts a registration without a session', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forge-inbox-delegation-'));
  const app = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await app.start();
    async function post<T>(path: string, body: object): Promise<T> {
      const response = await fetch(app.httpServer.apiBaseUrl + path, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + app.httpServer.sessionToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      assert.ok(response.ok, JSON.stringify(data));
      return data as T;
    }
    const {session} = await post<V4SessionDetail>('/api/v4/bot/inbox', {
      language: 'zh-CN',
    });
    const chat = (content: string) =>
      post<{spawnedCount: number; detail: V4SessionDetail}>(
        `/api/v4/sessions/${session.id}/collab/posts`,
        {language: 'zh-CN', content},
      );
    const ask = () => chat('/delegate 请只读盘点当前工程');
    const model = t.mock.method(
      app.master.gateway,
      'invokeAgentModel',
      async (
        input: Parameters<typeof app.master.gateway.invokeAgentModel>[0],
      ) => {
        assert.ok(input.toolFree);
        if (input.systemPrompt?.startsWith('Decompose the engineering goal')) {
          assert.match(input.userPrompt, /真实仓库.*已登记，尚无活跃线程/);
          assert.doesNotMatch(input.userPrompt, /临时仓库|基准仓库|失效仓库/);
          return {
            mode: 'live-api' as const,
            modelLabel: 'fixture',
            providerName: 'fixture',
            text: JSON.stringify([
              {role: 'agent-pm', title: '范围', goal: '审阅目标'},
              {role: 'agent-architect', title: '接口', goal: '审阅接口'},
            ]),
          };
        }
        return {
          mode: 'live-api' as const,
          modelLabel: 'fixture',
          providerName: 'fixture',
          text: 'fixture',
        };
      },
    );
    const assertEmpty = async () => {
      const out = await ask();
      assert.equal(out.spawnedCount, 0);
      assert.match(
        out.detail.posts?.at(-1)?.content ?? '',
        /请选择一个工程项目/,
      );
      assert.equal(model.mock.callCount(), 0);
    };
    const demoPath = join(root, 'demo-workspaces', 'sdlc-v4-demo-audit');
    mkdirSync(demoPath, {recursive: true});
    const demo = await post<V4SessionDetail>('/api/v4/onboard-folder', {
      folderPath: demoPath,
      title: '临时仓库',
    });
    assert.equal(demo.session.sessionKind, 'demo');
    await assertEmpty();
    assert.ok(
      !app.store.v4.listWorkspaceSessions().some(s => s.id === demo.session.id),
    );
    async function register(name: string) {
      const path = join(root, name);
      mkdirSync(path);
      const hub = app.store.createHub({
        name,
        rootPath: path,
        description: name,
        permissionTier: 'supervised',
      });
      return app.store.registerRepository({
        hubId: hub.id,
        localPath: path,
        name,
        tier: 'service',
        boundedContext: name,
        contractSummary: name,
        verifyCommand: 'node --test',
      });
    }
    const benchmark = await register('基准仓库');
    app.store.v4.createSession({
      sessionKind: 'benchmark',
      title: '基准仓库',
      repoId: benchmark.id,
      hubId: benchmark.hubId,
      workspacePath: benchmark.localPath,
      mode: 'solo',
      executionMode: 'local',
    });
    await assertEmpty();
    const missing = await register('失效仓库');
    // Moving the repository makes its registered path unavailable immediately,
    // including on Windows when recursive deletion can still leave it visible.
    renameSync(missing.localPath, join(root, 'moved-repository'));
    assert.equal(existsSync(missing.localPath), false, missing.localPath);
    await assertEmpty();
    await register('真实仓库');
    const list = await chat('/projects');
    assert.match(list.detail.posts?.at(-1)?.content ?? '', /0 个项目在推进/);
    const result = await ask();
    assert.equal(result.spawnedCount, 2);
    assert.equal(model.mock.callCount(), 4);
    assert.ok(
      !result.detail.posts
        ?.at(-1)
        ?.attachments.some(a => a.kind === 'workspace_project'),
    );
  } finally {
    await app.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
