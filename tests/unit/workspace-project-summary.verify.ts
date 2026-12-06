import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {
  CollabPostRecord,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

test('Home answers the first workspace-wide project query from local records', async t => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-project-summary-'));
  const dataDir = join(root, 'data');
  const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  const question = '你能给我解答一下，我目前正在同步推进的项目有什么吗？';
  const chatPath = join(root, 'home-chat');
  mkdirSync(chatPath);

  try {
    await runtime.start();
    async function post(
      path: string,
      body: object,
      status: number,
    ): Promise<unknown> {
      const response = await fetch(`${runtime.httpServer.apiBaseUrl}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      const json = await response.json();
      assert.equal(response.status, status, JSON.stringify(json));
      return json;
    }

    // Home onboards a session using the opening prompt as its title.
    const home = (await post(
      '/api/v4/onboard-folder',
      {
        folderPath: chatPath,
        title: question.slice(0, 44),
        mode: 'solo',
        executionMode: 'auto',
        language: 'zh-CN',
      },
      201,
    )) as V4SessionDetail;
    const base = `/api/v4/sessions/${home.session.id}`;

    function repository(name: string, path = join(root, name)) {
      const hub = runtime.store.createHub({
        name,
        rootPath: path,
        description: '',
        permissionTier: 'supervised',
      });
      return runtime.store.registerRepository({
        hubId: hub.id,
        localPath: path,
        name,
        tier: 'service',
        defaultBranch: 'main',
        verifyCommand: 'node --test',
        contractSummary: '',
        boundedContext: name,
      });
    }
    const atlas = repository('Atlas');
    const atlasDuplicate = repository(
      'Atlas duplicate registration',
      atlas.localPath,
    );
    const beacon = repository('Beacon');
    const completed = repository('Delivered-only');
    const compass = repository('Compass');
    const archived = repository('Archived-mission');
    const missing = repository('Missing-folder');
    const sample = repository(
      'Legacy-sample',
      join(dataDir, 'federation-hub', 'Legacy-sample'),
    );
    function mission(repo: ReturnType<typeof repository>) {
      return runtime.store.missions.createMission({
        hubId: repo.hubId,
        projectId: repo.hubId,
        title: `${repo.name} workflow`,
        rawIntent: 'Verify active project summary',
        status: 'executing',
        stage: 'build_verify',
        triageTrack: 'standard',
        triageRationale: '',
        preset: 'guided',
        executionMode: 'live',
        budgetUsdLimit: 1,
        maxOvernightHours: 1,
        configOverrides: {targetRepoIds: [repo.id]},
      });
    }
    for (const repo of [atlas, compass, archived, sample]) {
      mkdirSync(repo.localPath, {recursive: true});
    }
    for (const repo of [atlas, compass, sample, missing]) mission(repo);
    const archivedMission = mission(archived);
    runtime.store.missions.updateMissionCas(
      archivedMission.id,
      archivedMission.version,
      {
        archivedAt: new Date().toISOString(),
      },
    );
    const earlierQuery = repository('Earlier-query-only');
    const demo = repository(
      'Renamed demo',
      join(dataDir, 'demo-workspaces', 'generated'),
    );
    const earlierQuestion =
      'Could you tell me what projects am I currently working on in parallel?';
    const querySession = runtime.store.v4.createSession({
      title: earlierQuestion.slice(0, 44),
      repoId: earlierQuery.id,
      hubId: earlierQuery.hubId,
      workspacePath: earlierQuery.localPath,
      mode: 'solo',
      executionMode: 'local',
    });
    runtime.store.v4.appendMessage({
      sessionId: querySession.id,
      role: 'human',
      agentKernel: 'master',
      kind: 'text',
      content: earlierQuestion,
    });
    for (const [repo, stage] of [
      [atlas, 'spec'],
      [atlasDuplicate, 'executing'],
      [atlas, 'delivered'],
      [beacon, 'review'],
      [completed, 'delivered'],
      [demo, 'executing'],
    ] as const) {
      runtime.store.v4.createSession({
        title: `${repo.name} ${stage}`,
        repoId: repo.id,
        hubId: repo.hubId,
        workspacePath: repo.localPath,
        mode: 'solo',
        executionMode: 'local',
        stage,
      });
    }

    async function postChat(content: string) {
      return (await post(
        `${base}/collab/posts`,
        {
          channelId: home.channels?.[0]?.id,
          content,
          language: 'zh-CN',
        },
        201,
      )) as {
        detail: V4SessionDetail;
        spawnedCount: number;
        triggeredCommand: string | null;
      };
    }
    const response = await postChat(question);
    const reply = response.detail.posts?.find(
      post =>
        post.authorKind === 'agent' &&
        post.content.includes('这个工作区目前有 3 个项目'),
    );
    assert.ok(reply);
    assert.equal(reply.parentPostId, null);
    assert.equal(response.spawnedCount, 0);
    assert.equal(response.detail.session.stage, 'intent');
    assert.equal(response.detail.unreadQueue?.length, 0);
    assert.deepEqual(response.detail.collabDoc?.blocks, home.collabDoc?.blocks);
    assert.equal(
      reply.content.split('\n').filter(line => /^- Atlas/.test(line)).length,
      1,
    );
    assert.match(
      reply.content,
      /- Atlas.*(?:Spec 共识.*并行开发中|并行开发中.*Spec 共识)/,
    );
    assert.match(reply.content, /- Beacon.*交叉审校中/);
    assert.match(reply.content, /- Atlas.*构建与验证/);
    assert.match(reply.content, /- Compass.*构建与验证/);
    assert.match(reply.content, /本地工作区的仓库登记与会话阶段记录/);
    assert.doesNotMatch(
      reply.content,
      /home-chat|Delivered-only|Earlier-query-only|generated|已交付|Archived-mission|Legacy-sample|Missing-folder/,
    );

    const turn = (await post(
      `${base}/turn`,
      {
        text: 'What projects am I currently working on?',
        action: 'chat',
        executionMode: 'live',
        language: 'en',
      },
      200,
    )) as V4SessionDetail;
    const answer = turn.messages.at(-1);
    assert.equal(turn.session.executionMode, 'auto');
    assert.equal(turn.session.stage, 'intent');
    assert.equal(answer?.role, 'master');
    assert.match(
      answer?.content ?? '',
      /3 projects in progress in this workspace/,
    );
    assert.doesNotMatch(
      answer?.content ?? '',
      /home-chat|Delivered-only|Earlier-query-only|generated/,
    );
    assert.equal(turn.consensusLog.length, home.consensusLog.length);
    assert.deepEqual(
      runtime.store.db.prepare('SELECT session_id FROM v4_twin_graphs').all(),
      [],
    );
    const replies = new Set([reply.id]);
    for (const prompt of [
      `@coordinator ${question}`,
      '我手上有哪些正在做的项目？',
      '/projects',
    ]) {
      const queried = await postChat(prompt);
      const agentReply: CollabPostRecord | undefined =
        queried.detail.posts?.find(
          post =>
            post.authorKind === 'agent' &&
            post.content === reply.content &&
            !replies.has(post.id),
        );
      assert.ok(agentReply, prompt);
      replies.add(agentReply.id);
      assert.equal(queried.spawnedCount, 0);
      assert.equal(
        queried.triggeredCommand,
        prompt === '/projects' ? 'projects' : null,
      );
    }
    const model = t.mock.method(
      runtime.master.sessionRunner,
      'runCli',
      async (input: {
        cliId: 'pi' | 'codex' | 'claude' | 'agy' | 'opencode' | 'gemini';
        model?: string;
      }) => ({
        ok: true,
        cliId: input.cliId,
        model: input.model ?? 'mock',
        text: '可以，请说明验收条目所属的工程。',
        stderr: '',
        durationMs: 1,
        exitCode: 0,
        timedOut: false,
      }),
    );
    const compound = await postChat(
      '我手上有哪些正在做的项目？然后新增一个验收条目。',
    );
    assert.ok(compound.spawnedCount > 0);
    assert.equal(model.mock.callCount(), 1);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
