import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {
  ChiefSupervisor,
  ChiefTurnStopped,
} from '../../src/main/bots/chief-supervisor.ts';
import type {
  LocalCliId,
  LocalCliInvokeResult,
} from '../../src/main/providers/local-cli-discovery.ts';
import type {ProductGuestBackend} from '../../src/main/orchestration/product-guest-backend.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {BOT_INBOX_SESSION_ID} from '../../src/shared/bot-chat.ts';
import type {SuperAgentOverviewPayload} from '../../src/shared/twin-checkpoint-types.ts';
import type {
  UnifiedThreadEventItem,
  UnifiedThreadProjection,
  V4SessionDetail,
  V4SseEvent,
} from '../../src/shared/v4-types.ts';

interface ParsedSseFrame {
  readonly event: string;
  readonly data: V4SseEvent;
}

function makeCliOk(
  text: string,
  cliId: LocalCliId = 'claude',
  model = 'claude-sonnet-4-6',
): LocalCliInvokeResult {
  return {
    ok: true,
    cliId,
    model,
    text,
    stderr: '',
    durationMs: 12,
    exitCode: 0,
    timedOut: false,
  };
}

function makeMockGuestBackend(
  invokeChief: ProductGuestBackend['invokeChief'],
): ProductGuestBackend {
  return {
    arm: 'A1',
    accepts: () => false,
    bindThread: () => undefined,
    profile: {
      identity: 'test-mock',
      extensionFile: '',
      controllerCwd: process.cwd(),
      remainingMs: () => 120_000,
      observeModel: () => undefined,
    },
    invokeChief,
    probe: async () => ({ok: true}),
    exportCandidate: async () => ({
      commit: '0000000',
      tree: '0000000',
      parent: null,
      packSha256: '0',
      packBytes: 0,
    }),
    current: () => ({
      commit: '0000000',
      tree: '0000000',
      parent: null,
      packSha256: '0',
      packBytes: 0,
    }),
    verify: async () => ({
      passed: false,
      exitCode: 1,
      commitSha: '0000000',
      treeSha: '0000000',
      command: '',
      stdout: '',
      stderr: '',
      timedOut: false,
      inputsChanged: false,
      durationMs: 0,
    }),
  };
}

async function openSseCapture(
  apiBaseUrl: string,
  sessionToken: string,
  signal: AbortSignal,
): Promise<{
  readonly events: ParsedSseFrame[];
  readonly done: Promise<void>;
}> {
  const events: ParsedSseFrame[] = [];
  const res = await fetch(
    `${apiBaseUrl}/api/events?token=${encodeURIComponent(sessionToken)}`,
    {
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        Accept: 'text/event-stream',
      },
      signal,
    },
  );
  assert.ok(res.ok && res.body, 'SSE /api/events must connect with 200');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const done = (async () => {
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, {stream: true});
        let sepIdx = buffer.indexOf('\n\n');
        while (sepIdx >= 0) {
          const frame = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          sepIdx = buffer.indexOf('\n\n');
          let evName = 'message';
          const dataLines: string[] = [];
          for (const rawLine of frame.split(/\r?\n/)) {
            if (rawLine.startsWith(':')) continue;
            if (rawLine.startsWith('event:')) {
              evName = rawLine.slice(6).trim();
            } else if (rawLine.startsWith('data:')) {
              dataLines.push(rawLine.slice(5).trim());
            }
          }
          if (dataLines.length > 0) {
            try {
              const parsed = JSON.parse(dataLines.join('\n')) as V4SseEvent;
              events.push({event: evName, data: parsed});
            } catch {
              // Ignore non-JSON keepalive frames.
            }
          }
        }
      }
    } catch {
      // Aborted when test closes.
    }
  })();
  return {events, done};
}

test('multi-bot x 3 concurrent morning threads execute via ChiefSupervisor without error-budget failure and stream full Orca telemetry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-orca-chief-'));
  const appDataDir = join(root, 'app');
  let chiefStep = 0;
  let markEntered!: () => void;
  let releaseChief!: () => void;
  const entered = new Promise<void>(resolve => {
    markEntered = resolve;
  });
  const busy = new Promise<void>(resolve => {
    releaseChief = resolve;
  });
  let enabledBotsCache: readonly {
    readonly id: string;
    readonly name: string;
  }[] = [];
  const userInstruction = '让每个 bot 安排三个线程，分别给我发一句早上好';

  const runtime = new ForgeRuntime({
    dataDir: appDataDir,
    seedDemoOnEmpty: false,
    guestBackend: makeMockGuestBackend(async req => {
      if (
        JSON.parse(req.userPrompt).latestInstruction ===
        'hold this conversation'
      ) {
        markEntered();
        await busy;
        return makeCliOk('{"final":"done"}', req.cliId, req.model);
      }
      chiefStep += 1;
      if (chiefStep === 1) {
        const calls = enabledBotsCache.flatMap(bot =>
          [1, 2, 3].map(slot => ({
            tool: 'thread_spawn',
            args: {
              botId: bot.id,
              threadKind: 'bot_task',
              slot: `morning-${slot}`,
              title: `${bot.name} · 早安线程 #${slot}`,
              goal: `请仅以 ${bot.name}（第 ${slot} 号线程）的身份给用户发送一句早上好问候。`,
              autoStart: true,
            },
            authorization: userInstruction,
          })),
        );
        return makeCliOk(
          JSON.stringify({parallel: calls}),
          req.cliId,
          req.model,
        );
      }
      const prompt = JSON.parse(req.userPrompt);
      assert.equal(prompt.workerReports.length, enabledBotsCache.length * 3);
      assert.ok(
        prompt.workerReports.every((row: {result: string}) =>
          row.result.includes('早上好'),
        ),
      );
      return makeCliOk(
        JSON.stringify({
          final: `已为全部 ${enabledBotsCache.length} 个 Bot 各自并发安排 3 个独立工作线程（共 ${enabledBotsCache.length * 3} 个），并全部向你发送了早上好问候。`,
        }),
        req.cliId,
        req.model,
      );
    }),
  });

  try {
    await runtime.start();
    const botStore = new BotWorkspaceStore(runtime.dataDir);
    botStore.update('chief-supervisor', {model: 'claude-sonnet-4-6'});
    const enabledBots = botStore.list().filter(bot => bot.status === 'enabled');
    assert.ok(enabledBots.length >= 4, 'Expected default bots to be enabled');
    enabledBotsCache = enabledBots.map(b => ({id: b.id, name: b.name}));

    const abortCtrl = new AbortController();
    const sse = await openSseCapture(
      runtime.httpServer.apiBaseUrl,
      runtime.httpServer.sessionToken,
      abortCtrl.signal,
    );

    const request = async <T>(
      path: string,
      method = 'GET',
      body?: object,
    ): Promise<T> => {
      const res = await fetch(`${runtime.httpServer.apiBaseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const json: unknown = await res.json();
      assert.ok(res.ok, `${method} ${path} failed: ${JSON.stringify(json)}`);
      return json as T;
    };

    const inboxDetail = await request<V4SessionDetail>(
      '/api/v4/bot/inbox',
      'POST',
      {language: 'zh-CN'},
    );
    assert.equal(inboxDetail.session.id, BOT_INBOX_SESSION_ID);

    const releases: Array<() => void> = [];
    runtime.master.gateway.invokeAgentModel = async input => {
      await new Promise<void>(resolve => releases.push(resolve));
      return {
          mode: 'live-cli',
          modelLabel: input.cliOverride ?? 'claude',
          providerName: 'local-cli',
          text: `早上好！来自 [${input.agentId}] 线程的问候 (${input.userPrompt.slice(0, 36)}…)`,
        };
    };

    const posted = await request<{
      readonly post: {readonly id: string; readonly channelId: string};
      readonly spawnedCount: number;
    }>(`/api/v4/sessions/${BOT_INBOX_SESSION_ID}/collab/posts`, 'POST', {
      requestId: randomUUID(),
      content: userInstruction,
      composerRun: {mode: 'live', cliId: 'claude', model: 'claude-sonnet-4-6'},
      language: 'zh-CN',
    });
    assert.ok(posted.spawnedCount >= 1);

    // Wait briefly for ChiefSupervisor reply if queued asynchronously
    let chiefReplies: {
      readonly id: string;
      readonly authorId: string;
      readonly authorKind: string;
      readonly authorName: string;
      readonly content: string;
      readonly parentPostId: string | null;
    }[] = [];
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const afterPosts = await request<{
        readonly posts: readonly {
          readonly id: string;
          readonly authorId: string;
          readonly authorKind: string;
          readonly authorName: string;
          readonly content: string;
          readonly parentPostId: string | null;
        }[];
      }>(`/api/v4/sessions/${BOT_INBOX_SESSION_ID}/collab/posts`);
      chiefReplies = afterPosts.posts.filter(
        p =>
          p.id !== posted.post.id &&
          p.authorKind === 'agent' &&
          p.authorId === 'agent-coordinator' &&
          (p.authorName === 'Harnessless Bot' ||
            p.authorName === 'Forge Bot' ||
            p.authorName === '工程总管' ||
            p.authorName === 'Chief Supervisor'),
      );
      if (chiefReplies.length >= 1) break;
      await delay(100);
    }

    assert.ok(chiefReplies.length >= 1, 'Chief reply must be posted in inbox');
    const combinedReply = chiefReplies.map(p => p.content).join('\n');
    assert.ok(
      !combinedReply.includes('错误预算已用尽'),
      `Unexpected error-budget exhaustion in Chief reply: ${combinedReply}`,
    );
    assert.ok(
      !combinedReply.includes('总管已停止'),
      `Chief should not stop with failure: ${combinedReply}`,
    );

    assert.equal(chiefStep, 1, combinedReply);
    assert.match(combinedReply, /已派发/);
    assert.equal(releases.length, enabledBotsCache.length * 3);
    const lastWorker = releases.pop()!;
    for (const release of releases) release();
    await delay(40);
    assert.equal(chiefStep, 1);
    const anotherTurn = runtime.master.collab.postToChannel(
      BOT_INBOX_SESSION_ID,
      {
        content: 'hold this conversation',
        language: 'en',
        composerRun: {mode: 'live', cliId: 'claude', model: 'test'},
      },
    );
    await entered;
    lastWorker();
    await delay(40);
    assert.equal(
      chiefStep,
      1,
      'the final receipt must wait for the busy chief',
    );
    releaseChief();
    await anotherTurn;
    for (let i = 0; i < 50 && chiefStep === 1; i++) await delay(20);
    assert.equal(chiefStep, 2);
    await Promise.all([
      runtime.master.collab.resumeChiefBatches(),
      runtime.master.collab.resumeChiefBatches(),
    ]);
    assert.equal(chiefStep, 2);
    runtime.master.gateway.invokeAgentModel = async () => ({
      mode: 'live-cli',
      modelLabel: 'test',
      providerName: 'local-cli',
      text: '工作顺利',
    });

    const threadsRes = await request<{
      readonly threads: readonly UnifiedThreadProjection[];
    }>('/api/v4/threads');
    assert.equal(
      threadsRes.threads.length,
      enabledBots.length * 3,
      `Expected ${enabledBots.length * 3} unified threads, got ${threadsRes.threads.length}`,
    );
    const distinctIds = new Set(threadsRes.threads.map(th => th.threadId));
    assert.equal(distinctIds.size, enabledBots.length * 3);
    for (const th of threadsRes.threads) {
      assert.equal(th.status, 'done');
      assert.equal(th.threadKind, 'bot_task');
      assert.equal(th.sessionId, BOT_INBOX_SESSION_ID);
      assert.ok(th.botId.length > 0 && th.botName.length > 0);
      assert.ok(
        th.lastSummary.includes('早上好'),
        `Thread ${th.threadId} summary missing greeting: ${th.lastSummary}`,
      );
    }

    const overview = await request<SuperAgentOverviewPayload>(
      '/api/v4/superagent/overview',
    );
    assert.ok(
      (overview.threads?.length ?? 0) >= enabledBots.length * 3,
      'SuperAgent overview must expose unified threads',
    );

    const firstThread = threadsRes.threads[0]!;
    const evRes = await request<{
      readonly thread: UnifiedThreadProjection;
      readonly events: readonly UnifiedThreadEventItem[];
    }>(`/api/v4/threads/${encodeURIComponent(firstThread.threadId)}/events`);
    assert.equal(evRes.thread.threadId, firstThread.threadId);
    assert.ok(
      evRes.events.some(
        ev => ev.kind === 'assistant-message' && ev.summary.includes('早上好'),
      ),
      'Thread events must record bot greeting reply',
    );

    const steerRes = await request<{
      readonly thread: UnifiedThreadProjection | null;
    }>(
      `/api/v4/threads/${encodeURIComponent(firstThread.threadId)}/steer`,
      'POST',
      {
        action: 'continue',
        instruction: '请再补充一句祝今天工作顺利。',
        language: 'zh-CN',
      },
    );
    assert.equal(steerRes.thread?.threadId, firstThread.threadId);
    const evAfterSteer = await request<{
      readonly events: readonly UnifiedThreadEventItem[];
    }>(`/api/v4/threads/${encodeURIComponent(firstThread.threadId)}/events`);
    assert.ok(
      evAfterSteer.events.length > evRes.events.length,
      'Manual thread steer should append a follow-up turn event',
    );

    const boot = await request<{
      readonly sessions: readonly {
        readonly sessionKind: string;
        readonly id: string;
      }[];
    }>('/api/v4/bootstrap');
    const phantomWorkspaces = boot.sessions.filter(
      s => s.id !== BOT_INBOX_SESSION_ID && s.sessionKind === 'workspace',
    );
    assert.equal(
      phantomWorkspaces.length,
      0,
      'Bot Inbox orchestration must not create duplicate empty workspace projects',
    );

    const eventTypes = new Set(sse.events.map(e => e.data.type));
    assert.ok(
      eventTypes.has('v4.chief.status'),
      `Missing v4.chief.status in SSE stream: ${[...eventTypes].join(', ')}`,
    );
    assert.ok(
      eventTypes.has('v4.chief.tool'),
      'Missing v4.chief.tool in SSE stream',
    );
    assert.ok(
      eventTypes.has('v4.thread.updated'),
      'Missing v4.thread.updated in SSE stream',
    );
    assert.ok(
      eventTypes.has('v4.thread.event'),
      'Missing v4.thread.event in SSE stream',
    );

    abortCtrl.abort();
    await sse.done;
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('restart delivers a four-worker batch with an interrupted final worker exactly once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chief-restart-'));
  const instruction =
    'Collect four independent reviews and write a specification.';
  const workers: Array<(text: string) => void> = [];
  let steps = 0;
  const options = {
    dataDir: root,
    seedDemoOnEmpty: false,
    guestBackend: makeMockGuestBackend(async req => {
      steps++;
      const prompt = JSON.parse(req.userPrompt);
      if (steps === 1)
        return makeCliOk(
          JSON.stringify({
            parallel: [1, 2, 3, 4].map(slot => ({
              tool: 'thread_spawn',
              authorization: instruction,
              args: {
                threadKind: 'bot_task',
                title: 'Review ' + slot,
                goal: instruction,
                slot: String(slot),
                autoStart: true,
              },
            })),
          }),
          req.cliId,
          req.model,
        );
      assert.deepEqual(
        prompt.workerReports.map((row: {status: string}) => row.status).sort(),
        ['completed', 'completed', 'completed', 'failed'],
      );
      if (steps === 2)
        return makeCliOk(
          JSON.stringify({
            tool: 'note_or_adr_write',
            authorization: instruction,
            args: {
              threadId: prompt.workerReports[0].threadId,
              kind: 'ai_spec',
              title: 'Review specification',
              markdown: 'Three reviews received. Fourth interrupted.',
            },
          }),
          req.cliId,
          req.model,
        );
      return makeCliOk(
        JSON.stringify({final: 'Three reviews received. Fourth interrupted.'}),
        req.cliId,
        req.model,
      );
    }),
  };
  let runtime = new ForgeRuntime(options);
  try {
    await runtime.start();
    const inbox = runtime.master.openBotInbox('en');
    runtime.master.gateway.invokeAgentModel = async () => ({
      mode: 'live-cli',
      modelLabel: 'test',
      providerName: 'local-cli',
      text: await new Promise<string>(resolve => workers.push(resolve)),
    });
    const {post} = await runtime.master.collab.postToChannel(inbox.session.id, {
      content: instruction,
      language: 'en',
      composerRun: {mode: 'live', cliId: 'claude', model: 'test'},
    });
    assert.equal(workers.length, 4);
    workers.slice(0, 3).forEach(resolve => resolve('review finished'));
    await delay(40);
    assert.equal(steps, 1);
    await runtime.stop();
    runtime = new ForgeRuntime(options);
    await runtime.start();
    for (let i = 0; i < 100 && steps < 3; i++) await delay(20);
    const answer = runtime.store.db
      .prepare('SELECT content FROM v4_collab_posts WHERE id=?')
      .get('chief-reply-' + post.id);
    assert.match(String(answer?.content), /Fourth interrupted/);
    await runtime.master.collab.resumeChiefBatches(undefined, true);
    assert.equal(steps, 3);
    const specs = runtime.store.suite
      .listNotes()
      .filter(note => note.title === 'Review specification');
    assert.equal(specs.length, 1);
    assert.match(specs[0]!.contentMarkdown, /Fourth interrupted/);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('ChiefSupervisor duplicate call replay does not burn error budget while invalid calls still fail safely', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-orca-replay-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'app'),
    seedDemoOnEmpty: false,
  });

  try {
    await runtime.start();
    const botStore = new BotWorkspaceStore(runtime.dataDir);
    botStore.update('chief-supervisor', {model: 'claude-sonnet-4-6'});

    const inbox = runtime.master.openBotInbox('zh-CN');
    const {post} = await runtime.master.collab.postToChannel(inbox.session.id, {
      content: '查看当前线程状态',
      language: 'zh-CN',
      allowCli: false,
    });

    let turnIndex = 0;
    const replaySupervisor = new ChiefSupervisor(
      runtime.store,
      botStore,
      runtime.master.chiefTools,
      {
        publish: ev => runtime.master.publish(ev),
        invoke: async req => {
          turnIndex += 1;
          if (turnIndex === 1 || turnIndex === 2) {
            return makeCliOk(
              JSON.stringify({
                tool: 'thread_list_status',
                args: {sessionId: BOT_INBOX_SESSION_ID},
              }),
              req.cliId,
              req.model,
            );
          }
          return makeCliOk(
            JSON.stringify({
              final: '重放去重回执已成功复用，未消耗错误预算。',
            }),
            req.cliId,
            req.model,
          );
        },
      },
    );

    const receipt = await replaySupervisor.respond({
      session: inbox.session,
      post,
      language: 'zh-CN',
      readOnly: true,
    });
    assert.ok(!receipt.content.includes('错误预算已用尽'));
    assert.ok(receipt.content.includes('重放去重回执已成功复用'));

    // Also confirm real unauthorized mutations still trigger ChiefTurnStopped / error budget
    const {post: post2} = await runtime.master.collab.postToChannel(
      inbox.session.id,
      {
        content: '随便聊两句',
        language: 'zh-CN',
        allowCli: false,
      },
    );
    const badSupervisor = new ChiefSupervisor(
      runtime.store,
      botStore,
      runtime.master.chiefTools,
      {
        invoke: async req =>
          makeCliOk(
            JSON.stringify({
              tool: 'thread_spawn',
              args: {title: '未授权尝试', goal: '测试'},
              authorization: '不存在的授权文本',
            }),
            req.cliId,
            req.model,
          ),
      },
    );
    await assert.rejects(
      () =>
        badSupervisor.respond({
          session: inbox.session,
          post: post2,
          language: 'zh-CN',
          readOnly: true,
        }),
      err =>
        err instanceof ChiefTurnStopped &&
        err.message.includes('错误预算已用尽'),
    );
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
