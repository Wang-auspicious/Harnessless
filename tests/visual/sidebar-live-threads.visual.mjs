import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {setTimeout as delay} from 'node:timers/promises';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {BOT_INBOX_SESSION_ID} from '../../src/shared/bot-chat.ts';
import {
  CdpClient,
  createStaticAndApiProxyServer,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
} from '../../scripts/verify-ui-probe.mjs';

const data = mkdtempSync(join(tmpdir(), 'forge-orca-ui-e2e-'));
const appDataDir = join(data, 'store');
const promptText = '让每个 bot 安排三个线程，分别给我发一句早上好';
let chiefStep = 0;
let botsCache = [];

const runtime = new ForgeRuntime({
  dataDir: appDataDir,
  seedDemoOnEmpty: false,
  guestBackend: {
    arm: 'A1',
    accepts: () => false,
    bindThread: () => undefined,
    profile: {
      identity: 'ui-e2e-mock',
      extensionFile: '',
      controllerCwd: process.cwd(),
      remainingMs: () => 120_000,
      observeModel: () => undefined,
    },
    invokeChief: async req => {
      chiefStep += 1;
      await delay(220);
      if (chiefStep === 1) {
        const calls = botsCache.flatMap(bot =>
          [1, 2, 3].map(slot => ({
            tool: 'thread_spawn',
            args: {
              botId: bot.id,
              threadKind: 'bot_task',
              slot: `ui-morning-${slot}`,
              title: `${bot.name} · 早安 #${slot}`,
              goal: `作为 ${bot.name} 第 ${slot} 个线程发送早上好。`,
              autoStart: true,
            },
            authorization: promptText,
          })),
        );
        return {
          ok: true,
          cliId: req.cliId,
          model: req.model,
          text: JSON.stringify({parallel: calls}),
          stderr: '',
          durationMs: 12,
          exitCode: 0,
          timedOut: false,
        };
      }
      if (chiefStep === 2) {
        return {
          ok: true,
          cliId: req.cliId,
          model: req.model,
          text: JSON.stringify({
            tool: 'thread_list_status',
            args: {sessionId: BOT_INBOX_SESSION_ID},
          }),
          stderr: '',
          durationMs: 8,
          exitCode: 0,
          timedOut: false,
        };
      }
      return {
        ok: true,
        cliId: req.cliId,
        model: req.model,
        text: JSON.stringify({
          final: `全部 ${botsCache.length} 个 Bot 共 ${botsCache.length * 3} 个线程已在左侧栏上线并问候早上好。`,
        }),
        stderr: '',
        durationMs: 8,
        exitCode: 0,
        timedOut: false,
      };
    },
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
  },
});

let proxy;
let chrome;
let cdp;

try {
  await runtime.start();
  const botStore = new BotWorkspaceStore(runtime.dataDir);
  botStore.update('chief-supervisor', {model: 'claude-sonnet-4-6'});
  const bots = botStore.list().filter(bot => bot.status === 'enabled');
  botsCache = bots.map(b => ({id: b.id, name: b.name}));
  const expectedCount = bots.length * 3;
  assert.ok(expectedCount >= 12);

  const originalInvoke = runtime.master.gateway.invokeAgentModel.bind(
    runtime.master.gateway,
  );
  runtime.master.gateway.invokeAgentModel = async input => {
    if (input.enableTools === false) {
      await delay(35);
      const isSteer = input.userPrompt.includes('晚安');
      return {
        mode: 'live-cli',
        modelLabel: input.cliOverride ?? 'claude',
        providerName: 'local-cli',
        text: isSteer
          ? `收到追加指令，晚安！来自 [${input.agentId}]`
          : `早上好！来自 [${input.agentId}] 的问候`,
      };
    }
    return originalInvoke(input);
  };

  const api = runtime.httpServer.apiBaseUrl;
  const token = runtime.httpServer.sessionToken;
  proxy = createStaticAndApiProxyServer(
    api,
    resolve(process.argv[2] ?? 'dist/renderer'),
  );
  await new Promise(done => proxy.server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + proxy.server.address().port;
  chrome = await launchHeadlessChrome(
    findChromiumBinary(),
    join(data, 'chrome'),
  );
  cdp = new CdpClient(chrome.wsUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');

  const pageErrors = [];
  const consoleErrors = [];
  cdp.on('Runtime.exceptionThrown', ({exceptionDetails}) =>
    pageErrors.push(
      exceptionDetails.exception?.description ?? exceptionDetails.text,
    ),
  );
  cdp.on('Runtime.consoleAPICalled', e => {
    if (e.type === 'error')
      consoleErrors.push(e.args.map(a => a.value ?? a.description).join(' '));
  });
  cdp.on('Log.entryAdded', ({entry}) => {
    if (entry.level === 'error') consoleErrors.push(entry.text);
  });

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  await cdp.send('Page.navigate', {
    url: `${origin}/?apiBaseUrl=${encodeURIComponent(origin)}&token=${encodeURIComponent(token)}`,
  });

  const wait = (expr, label, timeout = 30000) =>
    waitForCondition(cdp, label, expr, timeout);

  await wait(
    'Boolean(document.querySelector(\'[data-testid="v4-composer-input"]\') && document.getElementById("composer-model") && document.getElementById("composer-effort") && document.getElementById("composer-permission"))',
    'home composer & DOM contracts',
  );

  // Fill Home composer and submit
  await cdp.evaluate(`(() => {
    const el = document.querySelector('[data-testid="v4-composer-input"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
      .set.call(el, ${JSON.stringify(promptText)});
    el.dispatchEvent(new Event('input', {bubbles: true}));
    el.focus();
  })()`);
  await delay(50);
  await cdp.evaluate(`(() => {
    const btn = document.querySelector('[data-testid="v4-composer-send"]');
    if (btn) btn.click();
    else {
      const el = document.querySelector('[data-testid="v4-composer-input"]');
      el.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
    }
  })()`);

  // Telemetry card appears while orchestrating (no silent black box)
  await wait(
    'Boolean(document.querySelector(\'[data-testid="chief-live-telemetry"]\'))',
    'chief live telemetry banner',
  );

  // Sidebar renders all spawned live threads in real time via SSE
  await wait(
    `document.querySelectorAll('[data-testid^="sidebar-live-thread-"]').length === ${expectedCount}`,
    `all ${expectedCount} live threads projected in left sidebar`,
  );

  await wait(
    "[...document.querySelectorAll('[data-testid^=\"sidebar-live-thread-\"]')].every(el => el.getAttribute('data-thread-status') === 'done')",
    'all sidebar live threads reached done state',
  );
  const runsCount = await cdp.evaluate(
    "document.querySelectorAll('.cds-wf-row').length",
  );
  assert.equal(
    runsCount,
    0,
    'Home Bot Inbox request must not create phantom workspace projects',
  );

  // Click first live thread in left sidebar -> inspect streaming drawer & steer
  await cdp.evaluate(
    'document.querySelector(\'[data-testid^="sidebar-live-thread-"]\')?.click()',
  );
  await wait(
    'Boolean(document.querySelector(\'[data-testid="live-thread-drawer"]\')) && Boolean(document.querySelector(\'[data-testid="live-thread-events-list"]\'))',
    'right drawer opens live thread stream',
  );
  await wait(
    'document.querySelector(\'[data-testid="live-thread-events-list"]\')?.textContent?.includes("早上好")',
    'live thread drawer displays morning greeting event',
  );

  // Send follow-up instruction via inline Steer composer
  await cdp.evaluate(`(() => {
    const inp = document.querySelector('[data-testid="live-thread-steer-input"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
      .set.call(inp, '请再发一句晚安');
    inp.dispatchEvent(new Event('input', {bubbles: true}));
  })()`);
  await delay(50);
  await cdp.evaluate(`(() => {
    const inp = document.querySelector('[data-testid="live-thread-steer-input"]');
    inp.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
  })()`);
  await wait(
    'document.querySelector(\'[data-testid="live-thread-events-list"]\')?.textContent?.includes("晚安")',
    'live thread steer delivers follow-up response',
  );

  assert.deepEqual(
    pageErrors,
    [],
    `Unexpected page errors: ${pageErrors.join('; ')}`,
  );
  assert.deepEqual(
    consoleErrors,
    [],
    `Unexpected console errors: ${consoleErrors.join('; ')}`,
  );
  globalThis.console.log(
    `[Orca UI E2E] PASS: ${expectedCount} live sidebar threads verified, drawer steer verified, 0 phantom projects`,
  );
} finally {
  cdp?.close();
  chrome?.proc.kill();
  if (proxy) {
    for (const socket of proxy.tunnels) socket.destroy();
    for (const response of proxy.openRes) response.end();
    proxy.server.closeAllConnections();
    await new Promise(done => proxy.server.close(done));
  }
  await runtime.stop();
  cleanupDir(data);
}

function cleanupDir(targetDir) {
  try {
    rmSync(targetDir, {
      force: true,
      recursive: true,
      maxRetries: 6,
      retryDelay: 160,
    });
  } catch (e) {
    if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(e.code)) throw e;
  }
}
