import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it} from 'node:test';
import {
  buildMagpieDiscoveryFromModels,
  normalizeSupportedEfforts,
} from '../../src/main/providers/magpie-sync.ts';
import {
  classifyModelFailure,
  ModelGatewayCallError,
  retryWithBackoff,
} from '../../src/main/providers/gateway-resilience.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

it('maps per-model reasoning efforts strictly from user-selected gateway models', () => {
  assert.deepEqual(normalizeSupportedEfforts(['high']), ['high']);
  assert.deepEqual(normalizeSupportedEfforts(['none', 'low', 'high', 'max']), [
    'low',
    'high',
    'max',
  ]);

  const selected = new Map<string, Set<string>>([
    ['workbuddy', new Set(['hy4flash', 'deepseek-v4.1-flash'])],
  ]);
  const discovery = buildMagpieDiscoveryFromModels({
    gatewayUrl: 'http://127.0.0.1:3425',
    reachable: true,
    rawModels: [
      {
        id: 'workbuddy/hy4flash',
        magpie_label: 'Hy4 flash · WorkBuddy',
        owned_by: 'workbuddy',
        context_window: 960000,
        reasoning: true,
        reasoning_levels: ['high'],
        tool_call: true,
      },
      {
        id: 'workbuddy/deepseek-v4.1-flash',
        magpie_label: 'DeepSeek-V4.1-Flash · WorkBuddy',
        owned_by: 'workbuddy',
        context_window: 512000,
        reasoning: true,
        reasoning_levels: ['none', 'low', 'high', 'max'],
        tool_call: true,
      },
      {
        id: 'workbuddy/unselected-candidate',
        magpie_label: 'Unselected · WorkBuddy',
        owned_by: 'workbuddy',
        context_window: 128000,
        reasoning_levels: ['low', 'medium'],
      },
      {
        id: 'auto/glm-5.3-flash',
        magpie_label: 'GLM-5.3-Flash · routing group',
        owned_by: 'zcode',
        context_window: 1000000,
        reasoning: true,
        reasoning_levels: ['low', 'high', 'max'],
      },
    ],
    selectedByProvider: selected,
  });

  const wb = discovery.providers.find(p => p.id === 'magpie-workbuddy');
  assert.ok(wb);
  assert.deepEqual(
    wb.models.map(m => m.id),
    ['workbuddy/hy4flash', 'workbuddy/deepseek-v4.1-flash'],
  );
  assert.deepEqual(wb.models[0]?.supportedEfforts, ['high']);
  assert.deepEqual(wb.models[1]?.supportedEfforts, ['low', 'high', 'max']);
  assert.equal(discovery.routingGroups.length, 1);
  assert.equal(discovery.routingGroups[0]?.routeModelId, 'auto/glm-5.3-flash');
});

it('classifies usage limits vs transient retries up to maxRetries=10 cleanly', async () => {
  const usageNotice = classifyModelFailure({
    statusCode: 429,
    rawBody: JSON.stringify({
      error: {
        message:
          'OpenCode Zen Free: Free usage limit reached (reset after 1h0m0s)',
        type: 'FreeUsageLimitError',
      },
    }),
    providerName: 'OpenCode Zen Free',
    modelId: 'opencode-zen-free/hy4-flash-free',
  });
  assert.equal(usageNotice.kind, 'usage_limit');
  assert.equal(usageNotice.retryable, false);
  const codex = classifyModelFailure({
    error: new Error('You’ve hit your usage limit. Try again later.'),
  });
  assert.equal(codex.kind, 'usage_limit');
  assert.equal(codex.retryable, false);
  assert.equal(usageNotice.label, 'Usage limit reached');

  const retries: number[] = [];
  let calls = 0;
  const value = await retryWithBackoff(
    async () => {
      calls += 1;
      if (calls <= 2) {
        throw new ModelGatewayCallError(
          classifyModelFailure({
            statusCode: 502,
            rawBody: 'Bad Gateway',
            providerName: 'WorkBuddy',
          }),
        );
      }
      return 'recovered';
    },
    {
      maxRetries: 10,
      computeDelayMs: () => 1,
      onRetry: r => retries.push(r.attempt),
    },
  );
  assert.equal(value, 'recovered');
  assert.deepEqual(retries, [1, 2]);
});

it('preserves incomplete plan state across interrupted turns when continuing on a new model', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forge-plan-continue-'));
  const workspace = join(root, 'project');
  mkdirSync(workspace);
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    const {session, channels} = await runtime.master.onboardFolder({
      folderPath: workspace,
      mode: 'team',
      title: 'Continue Plan',
      language: 'en',
    });
    const channelId = channels?.[0]?.id ?? 'ch-general';
    const collab = runtime.master.collab;
    let firstTurn = true;
    const seenPrompts: string[] = [];

    t.mock.method(
      runtime.master.sessionRunner,
      'runCli',
      async (input: {
        cliId: 'pi' | 'codex' | 'claude' | 'agy' | 'opencode' | 'gemini';
        model?: string;
        userPrompt: string;
        onPlan?: (
          items: readonly {
            content: string;
            status: 'pending' | 'in_progress' | 'completed';
          }[],
        ) => void;
      }) => {
        seenPrompts.push(input.userPrompt);
        if (firstTurn) {
          firstTurn = false;
          throw new Error('Request rejected (429): Usage limit reached');
        }
        input.onPlan?.([
          {content: 'Inspect gateway logs', status: 'completed'},
          {content: 'Verify build gates', status: 'completed'},
        ]);
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model ?? 'mock',
          text: 'Continued and finished remaining steps.',
          stderr: '',
          durationMs: 1,
          exitCode: 0,
          timedOut: false,
        };
      },
    );

    const p1 = await collab.postToChannel(session.id, {
      channelId,
      content: '@coordinator Start multi-step task',
      language: 'en',
      allowCli: true,
    });
    const planItems = [
      {content: 'Inspect gateway logs', status: 'pending' as const},
      {content: 'Verify build gates', status: 'pending' as const},
    ];
    runtime.master.sessionRunner.journalStore.upsertStreamItem({
      sessionId: session.id,
      channelId,
      turnId: p1.post.id,
      attemptId: 1,
      kind: 'plan_snapshot',
      itemKey: `plan_snapshot:${p1.post.id}:1`,
      status: 'completed',
      payload: {items: planItems},
    });

    writeFileSync(
      join(workspace, 'tasks.md'),
      '## Recovery\n- [x] **T1** Inspect gateway logs\n- [ ] **T2** Verify build gates\n',
    );
    const p2 = await collab.postToChannel(session.id, {
      channelId,
      content: '@coordinator Continue with new model',
      language: 'en',
      allowCli: true,
    });
    assert.equal(p2.spawnedCount, 1);
    assert.match(
      seenPrompts.at(-1) ?? '',
      /\[completed\][^\n]*Inspect gateway logs/,
    );
    assert.match(
      seenPrompts.at(-1) ?? '',
      /\[pending\][^\n]*Verify build gates/,
    );
    await collab.postToChannel(session.id, {
      channelId,
      content: '@coordinator What changed?',
      language: 'en',
      allowCli: true,
    });
    assert.doesNotMatch(seenPrompts.at(-1) ?? '', /Current active plan/);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
