import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {ChiefSupervisor} from '../../src/main/bots/chief-supervisor.ts';
import {BENCHMARK_PI_MODEL} from '../../src/main/providers/benchmark-model-lock.ts';
import type {LocalCliInvokeRequest} from '../../src/main/providers/local-cli-discovery.ts';
import type {
  CollabPostRecord,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

test('Chief receives ordinary Chinese via HTTP, feeds back validated receipts and persists an idempotent source post', async t => {
  const root = mkdtempSync(join(tmpdir(), 'chief-natural-http-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  const post = async <T>(path: string, body: object): Promise<T> => {
    const response = await fetch(
      runtime.httpServer.apiBaseUrl + '/api/v4/' + path,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    );
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result as T;
  };
  try {
    await runtime.start();
    const repo = join(root, 'ledger');
    mkdirSync(repo);
    writeFileSync(join(repo, 'balance.ts'), 'export const balance = 0;');
    const {session: project} = await post<V4SessionDetail>('onboard-folder', {
      folderPath: repo,
      title: '结算工程',
    });
    const {session} = await post<V4SessionDetail>('bot/inbox', {
      language: 'zh-CN',
    });
    const goal = '查一下结算仓里与余额相关的代码，再记下金额必须保留两位小数。';
    runtime.master.gateway.updateAgentBinding('agent-coordinator', {
      bindingKind: 'cli_harness',
      harnessId: 'codex',
      modelId: 'gpt-6.2-sol',
    });
    const broadcasts = t.mock.method(runtime.httpServer, 'broadcast');
    const order: string[] = [];
    t.mock.method(
      runtime.master.chiefSupervisor,
      'askModel',
      async (req: LocalCliInvokeRequest) => {
        assert.equal(req.cliId, 'codex');
        assert.equal(req.model, 'gpt-6.2-sol');
        assert.equal(req.thinkingLevel, 'high');
        req.onProgress?.('summary', '正在核对金额精度');
        assert.equal(req.enableTools, false);
        assert.ok(req.timeoutMs && req.timeoutMs <= 180000);
        const state = JSON.parse(req.userPrompt);
        assert.equal(state.latestInstruction, goal);
        const layers = [
          'SOUL.md',
          'IDENTITY.md',
          'AGENTS.md',
          'TOOLS.md',
          'HEARTBEAT.md',
          'MEMORY.md',
          'REGISTERED_TOOLS',
        ];
        let offset = -1;
        for (const layer of layers) {
          const index = req.systemPrompt!.indexOf(layer);
          assert.ok(index > offset);
          offset = index;
        }
        const prev = state.observations.at(-1);
        if (!prev)
          return JSON.stringify({tool: 'workspace_list_projects', args: {}});
        order.push(prev.tool);
        assert.equal(prev.ok, true);
        if (prev.tool === 'workspace_list_projects') {
          assert.ok(prev.result.includes(project.repoId));
          return JSON.stringify({
            tool: 'workspace_probe_repo',
            args: {repoId: project.repoId, focusQuery: 'balance.ts'},
          });
        }
        if (prev.tool === 'workspace_probe_repo') {
          assert.ok(prev.result.includes('balance.ts'));
          return JSON.stringify({
            tool: 'memory_record',
            authorization: '记下金额必须保留两位小数',
            args: {
              botId: 'chief-supervisor',
              title: '金额精度',
              kind: 'rule',
              summary: '金额必须保留两位小数',
              pinned: true,
            },
          });
        }
        return JSON.stringify({final: '已查到 balance.ts，并记录金额精度。'});
      },
    );
    const input = {
      content: goal,
      composerRun: {mode: 'live', cliId: 'codex', model: 'gpt-6.2-sol'},
      thinkingLevel: 'high',
      language: 'zh-CN',
      requestId: randomUUID(),
    };
    const path = 'sessions/' + session.id + '/collab/posts';
    const send = () =>
      post<{post: CollabPostRecord; detail: V4SessionDetail}>(path, input);
    const [first, second] = await Promise.all([send(), send()]);
    assert.equal(first.post.id, second.post.id);
    const events = broadcasts.mock.calls
      .map(c => c.arguments[0])
      .filter(e => e.type === 'v4.chief.status')
      .map(e => e.status);
    assert.ok(events.some(e => e.summary === '正在核对金额精度'));
    assert.ok(events.every(e => !e.message.includes('/48')));
    assert.equal(events.at(-1)?.phase, 'done');
    assert.deepEqual(order, [
      'workspace_list_projects',
      'workspace_probe_repo',
      'memory_record',
    ]);
    assert.ok(
      first.detail.posts?.some(
        p =>
          p.modelLabel === 'codex · gpt-6.2-sol' &&
          p.content.includes('已查到 balance.ts'),
      ),
    );
    assert.equal(
      runtime.store.suite.listMemories().filter(m => m.title === '金额精度')
        .length,
      1,
    );
    const postedReceipt = first.detail.posts
      ?.flatMap(p => p.attachments)
      .find(a => a.id === 'chief-receipts-' + first.post.id);
    assert.equal(postedReceipt?.reasoningSummary, '正在核对金额精度');
    assert.deepEqual(
      postedReceipt?.traceSteps?.map(step => step.label),
      order,
    );
    const calls = runtime.store.db
      .prepare('SELECT name,state FROM v4_chief_tool_calls WHERE post_id=?')
      .all(first.post.id);
    assert.ok(calls.some(c => c.name === 'memory_record'));
    const again = await send();
    assert.equal(again.post.id, first.post.id);
    assert.equal(order.length, 3);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('invalid, unauthorized or expired chief turns cannot dispatch actions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chief-bounded-'));
  const runtime = new ForgeRuntime({dataDir: root, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    const detail = runtime.master.openBotInbox('zh-CN');
    // Create a human source with the explicit local read-only command, requiring no model.
    const fresh = async () => ({
      session: detail.session,
      language: 'zh-CN' as const,
      post: (
        await runtime.master.collab.postToChannel(detail.session.id, {
          content: '/projects',
          language: 'zh-CN',
        })
      ).post,
    });
    const fake = (text: string) => async (req: LocalCliInvokeRequest) => ({
      ok: true,
      text,
      cliId: req.cliId,
      model: req.model!,
      stderr: '',
      durationMs: 1,
      exitCode: 0,
      timedOut: false,
    });
    for (const [text, readOnly] of [
      ['{"tool":"not_registered","args":{}}', false],
      [
        '{"tool":"memory_record","args":{},"authorization":"not in user post"}',
        false,
      ],
      ['{"tool":"memory_record","args":{},"authorization":"/projects"}', true],
      ['{"tool":"workspace_probe_repo","args":{"repoId":null}}', false],
    ] as const) {
      const chief = new ChiefSupervisor(
        runtime.store,
        runtime.master.botWorkspaces,
        runtime.master.chiefTools,
        {invoke: fake(text), maxSteps: 4},
      );
      await assert.rejects(
        chief.respond({...(await fresh()), readOnly}),
        /错误预算/,
      );
    }
    const limited = new ChiefSupervisor(
      runtime.store,
      runtime.master.botWorkspaces,
      runtime.master.chiefTools,
      {
        invoke: fake('{"tool":"workspace_list_projects","args":{}}'),
        maxSteps: 1,
        maxSlices: 1,
      },
    );
    await assert.rejects(limited.respond(await fresh()), /步数上限/);
    let calls = 0;
    let initialSystem: string | undefined;
    const repaired = new ChiefSupervisor(
      runtime.store,
      runtime.master.botWorkspaces,
      runtime.master.chiefTools,
      {
        invoke: async req => {
          calls++;
          if (calls === 1) initialSystem = req.systemPrompt;
          if (calls === 2) {
            assert.ok(initialSystem);
            assert.equal(req.systemPrompt, initialSystem);
            const delta = JSON.parse(req.decisionDelta!);
            assert.equal(delta.observations.length, 1);
            assert.equal(delta.observations[0].tool, 'protocol');
            assert.equal(delta.observations[0].ok, false);
            assert.match(
              delta.observations[0].result,
              /上一轮的整条输出未被执行/,
            );
            assert.deepEqual(
              JSON.parse(req.userPrompt).observations.at(-1),
              delta.observations[0],
            );
          }
          return fake(
            calls === 1
              ? '{"tool":"memory_record","args":{}}{"final":"已保存"}'
              : '{"final":"已收到。"}',
          )(req);
        },
      },
    );
    assert.equal((await repaired.respond(await fresh())).content, '已收到。');
    assert.equal(calls, 2);
    const wait = new ChiefSupervisor(
      runtime.store,
      runtime.master.botWorkspaces,
      runtime.master.chiefTools,
      {invoke: () => new Promise(() => {}), maxSteps: 2, timeoutMs: 50},
    );
    await assert.rejects(wait.respond(await fresh()), {name: 'TimeoutError'});
    assert.deepEqual(runtime.store.suite.listMemories(), []);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
test('normal runs use the configured official CLI while locked runs use Pi and only host-registered benchmark repositories', async t => {
  const root = mkdtempSync(join(tmpdir(), 'chief-config-contract-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  const old = process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK;
  try {
    delete process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK;
    await runtime.start();
    const {session} = runtime.master.openBotInbox('zh-CN');
    const human = (
      await runtime.master.collab.postToChannel(session.id, {
        content: '/projects',
      })
    ).post;
    const source = {session, post: human, language: 'zh-CN' as const};
    const sources = [source];
    for (let i = 0; i < 3; i++)
      sources.push({
        ...source,
        post: (
          await runtime.master.collab.postToChannel(session.id, {
            content: '/projects',
          })
        ).post,
      });

    runtime.master.botWorkspaces.update('chief-supervisor', {
      primaryCli: 'claude',
      model: 'sonnet',
    });
    let locked = false;
    const observed: string[] = [];
    t.mock.method(
      runtime.master.chiefSupervisor,
      'askModel',
      async (input: LocalCliInvokeRequest) => {
        assert.equal(input.strictToolFree, true);
        assert.equal(input.enableTools, false);
        if (!locked) {
          assert.equal(input.cliId, 'claude');
          assert.equal(input.model, 'sonnet');
          assert.ok(!('requirePinnedPi' in input) || !input.requirePinnedPi);
          return '{"final":"配置已载入。"}';
        }
        assert.equal(input.cliId, 'pi');
        assert.equal(input.model, BENCHMARK_PI_MODEL);
        assert.ok('requirePinnedPi' in input && input.requirePinnedPi === true);
        const last = JSON.parse(input.userPrompt).observations.at(-1);
        if (!last) return '{"tool":"workspace_list_projects","args":{}}';
        assert.equal(last.ok, true);
        const rows = JSON.parse(last.result);
        observed.push(...rows.map((r: {repoId: string}) => r.repoId));
        return '{"final":"已盘点。"}';
      },
    );
    assert.equal(
      (await runtime.master.chiefSupervisor.respond(source)).modelLabel,
      'claude · sonnet',
    );
    runtime.master.botWorkspaces.update('chief-supervisor', {
      fallbackCli: 'pi',
    });
    const tries: string[] = [];
    const fallback = new ChiefSupervisor(
      runtime.store,
      runtime.master.botWorkspaces,
      runtime.master.chiefTools,
      {
        invoke: async request => {
          tries.push(request.cliId);
          return {
            ok: request.cliId === 'pi',
            cliId: request.cliId,
            model: request.model!,
            text:
              request.cliId === 'pi'
                ? '{"final":"已切到配置的备用模型。"}'
                : '',
            stderr: request.cliId === 'claude' ? 'offline' : '',
            durationMs: 1,
            exitCode: request.cliId === 'pi' ? 0 : 1,
            timedOut: false,
          };
        },
      },
    );
    await assert.rejects(
      fallback.respond(sources[1]!),
      /claude · sonnet.*offline/,
    );
    assert.deepEqual(tries, ['claude']);
    process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK = 'pi@' + BENCHMARK_PI_MODEL;
    locked = true;
    const refs = [];
    for (const title of ['本轮允许', '未登记本轮']) {
      const path = join(root, title);
      mkdirSync(path);
      writeFileSync(join(path, 'project.txt'), title);
      const detail = await runtime.master.onboardFolder({
        title,
        folderPath: path,
        language: 'zh-CN',
      });
      assert.equal(detail.session.sessionKind, 'benchmark');
      refs.push(detail.session);
    }
    runtime.master.registerChiefBenchmarkSession(refs[0]!.id);
    runtime.master.botWorkspaces.update('chief-supervisor', {
      fallbackCli: 'gemini',
    });
    const lockedAttempts: string[] = [];
    const unavailable = new ChiefSupervisor(
      runtime.store,
      runtime.master.botWorkspaces,
      runtime.master.chiefTools,
      {
        invoke: async request => {
          lockedAttempts.push(request.cliId);
          return {
            ok: false,
            cliId: request.cliId,
            model: request.model!,
            text: '',
            stderr: 'offline',
            durationMs: 1,
            exitCode: 1,
            timedOut: false,
          };
        },
      },
    );
    await assert.rejects(unavailable.respond(sources[2]!), /未返回/);
    assert.deepEqual(lockedAttempts, ['pi']);

    assert.equal(
      (await runtime.master.chiefSupervisor.respond(sources[3]!)).modelLabel,
      'pi · ' + BENCHMARK_PI_MODEL,
    );
    assert.deepEqual(observed, [refs[0]!.repoId]);
  } finally {
    if (old === undefined) delete process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK;
    else process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK = old;
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
