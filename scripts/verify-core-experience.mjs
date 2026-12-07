/**
 * Core Experience End-to-End Verification Gate:
 * - Phase 1 (Live Native Persistent CLI + Runtime Invariants):
 *   1. Real `pi` persistent RPC multi-tool turn on an isolated workspace:
 *      verifies real tool execution, closed segmented thinking, strict seq ordering
 *      (`lastToolSeq < lastAssistantTextSeq`), zero `sleep` polling commands, and
 *      exact workspace file token in the final reply.
 *   2. Real `pi` Bot Home Chat turn routed through the shared PersistentCliPool:
 *      verifies monotonic SessionJournalStore entries and TurnStateMachine closure.
 *   3. Runtime invariants: crash/restart interrupted-turn cleanup, decision_prompt
 *      optionId-only resolution + double-click idempotency, and seeded retryable
 *      error + plan drawer state.
 * - Phase 2 (Isolated Real Electron + CDP Rendered UI Audit):
 *   Boots the freshly built `dist/electron/main.cjs` against the exact Phase 1
 *   isolated SQLite dataDir (zero focus stealing, isolated `--user-data-dir`) and
 *   verifies 4 rendered scenarios with 0 console errors, 0 pageerrors, 0 HTTP >= 400,
 *   and 0 horizontal overflow:
 *   1. 1440x900 Light — Project session with real live multi-tool turn
 *   2. 1440x900 Dark  — Real UI theme toggle to dark mode
 *   3. 1024x768 Narrow — Pinned Task Drawer + programmatic bounding-box collision check
 *   4. 1440x900 Bot Home Chat — Real sidebar navigation to Bot Home room
 */

import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {clearTimeout, setTimeout} from 'node:timers';
import {setTimeout as delay} from 'node:timers/promises';
import {URL} from 'node:url';
import {promisify} from 'node:util';
import {WebSocket} from 'ws';
import {ForgeRuntime} from '../src/main/daemon/runtime.ts';
import {botHomeRoomId, botRoomSessionId} from '../src/shared/bot-group.ts';
import {buildJournalItemKey} from '../src/shared/session-journal-types.ts';

function entryText(entry) {
  const payload = entry?.payload ?? {};
  if (typeof payload.text === 'string') return payload.text;
  if (typeof payload.content === 'string') return payload.content;
  if (typeof payload.summary === 'string') return payload.summary;
  return '';
}

const {console, fetch} = globalThis;
const require = createRequire(import.meta.url);
const exec = promisify(execFile);

const LIVE_CLI_ID = 'pi';
const LIVE_MODEL_ID = 'opencode-go/deepseek-v4.1-flash';
const FIXTURE_TOKEN = 'HARNESSLESS-LIVE-TOKEN-9421';
const BOT_TOKEN = 'BOT-HOME-VERIFIED-100';

function parseArgs(argv) {
  let outDir = '';
  let skipLiveCli = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir' && argv[i + 1]) {
      outDir = resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--skip-live-cli') {
      skipLiveCli = true;
    }
  }
  return {outDir, skipLiveCli};
}

async function apiJson(baseUrl, token, path, opts = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = {raw: text};
  }
  return {status: res.status, ok: res.ok, json};
}

async function pollUntil(label, timeoutMs, fn) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await delay(400);
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? `: ${String(lastError)}` : ''}`,
  );
}

async function runPhase1RuntimeAndLiveCli({
  dataDir,
  workspaceDir,
  skipLiveCli,
}) {
  writeFileSync(
    join(workspaceDir, 'fixture-token.txt'),
    `${FIXTURE_TOKEN}\n`,
    'utf8',
  );
  writeFileSync(
    join(workspaceDir, 'README.md'),
    '# Core Experience Fixture\nRead fixture-token.txt to verify tool execution.\n',
    'utf8',
  );

  const runtime = new ForgeRuntime({
    dataDir,
    seedDemoOnEmpty: false,
  });
  await runtime.start();
  const baseUrl = runtime.httpServer.apiBaseUrl;
  const token = runtime.httpServer.sessionToken;

  try {
    // 1. Onboard isolated workspace folder
    const onboard = await apiJson(baseUrl, token, '/api/v4/onboard-folder', {
      method: 'POST',
      body: {
        folderPath: workspaceDir,
        title: 'Core Experience Gate',
        mode: 'solo',
        executionMode: 'auto',
      },
    });
    assert.equal(
      onboard.ok,
      true,
      `onboard-folder failed: ${JSON.stringify(onboard.json)}`,
    );
    const sessionId = onboard.json.session.id;
    const reqChannel =
      onboard.json.channels?.find(c => c.slug === 'requirements') ??
      onboard.json.channels?.[0];
    assert.ok(reqChannel?.id, 'Expected default requirements channel');
    const channelId = reqChannel.id;

    // 2. Live persistent `pi` multi-tool Project turn
    if (!skipLiveCli) {
      console.log(
        `[Phase 1.1] Sending real ${LIVE_CLI_ID} (${LIVE_MODEL_ID}) multi-tool turn...`,
      );
      const postRes = await apiJson(
        baseUrl,
        token,
        `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/posts`,
        {
          method: 'POST',
          body: {
            channelId,
            content:
              'Read the file fixture-token.txt in this workspace using a file/shell tool, then reply with ONLY the exact token string inside that file.',
            composerRun: {
              cliId: LIVE_CLI_ID,
              modelId: LIVE_MODEL_ID,
              mode: 'auto',
            },
          },
        },
      );
      assert.equal(
        postRes.ok,
        true,
        `collab/posts failed: ${JSON.stringify(postRes.json)}`,
      );

      const completedJournal = await pollUntil(
        'live pi project turn completion',
        120_000,
        async () => {
          const j = await apiJson(
            baseUrl,
            token,
            `/api/sessions/${encodeURIComponent(sessionId)}/journal?channelId=${encodeURIComponent(channelId)}`,
          );
          if (!j.ok) return null;
          const turn = j.json.latestTurn ?? j.json.activeTurn;
          if (!turn) return null;
          if (turn.state === 'failed' || turn.state === 'interrupted') {
            return {failed: true, turn, entries: j.json.entries ?? []};
          }
          if (turn.state === 'completed') return j.json;
          return null;
        },
      );
      if (completedJournal.failed) {
        const errEntries = completedJournal.entries.filter(
          e => e.kind === 'turn_error' || e.kind === 'tool_call',
        );
        throw new Error(
          `Live project turn ended in ${completedJournal.turn.state}: turn=${JSON.stringify(completedJournal.turn)} entries=${JSON.stringify(errEntries.slice(-5))}`,
        );
      }

      const entries = completedJournal.entries ?? [];
      const toolEntries = entries.filter(e => e.kind === 'tool_call');
      const textEntries = entries.filter(
        e => e.kind === 'assistant_text' && entryText(e).trim().length > 0,
      );
      const thinkingEntries = entries.filter(e => e.kind === 'thinking');

      assert.ok(
        toolEntries.length >= 1,
        `Expected >= 1 live tool_call entry, got ${toolEntries.length}`,
      );
      assert.ok(
        textEntries.length >= 1,
        'Expected >= 1 non-empty assistant_text entry',
      );
      for (const e of [...thinkingEntries, ...textEntries]) {
        assert.equal(
          e.status,
          'completed',
          `Entry ${e.entryId} (${e.kind}) stayed in status ${e.status}`,
        );
      }
      const maxToolSeq = Math.max(...toolEntries.map(e => e.seq));
      const maxTextSeq = Math.max(...textEntries.map(e => e.seq));
      assert.ok(
        maxToolSeq < maxTextSeq,
        `Final answer must appear after tool calls (maxToolSeq=${maxToolSeq}, maxTextSeq=${maxTextSeq})`,
      );
      for (const tool of toolEntries) {
        const serialized = JSON.stringify(tool.payload ?? {});
        assert.doesNotMatch(
          serialized,
          /\b(?:Start-Sleep|sleep\s+\d+)\b/i,
          `Unexpected sleep polling tool call: ${serialized}`,
        );
      }
      const combinedText = textEntries.map(e => entryText(e)).join('\n');
      assert.ok(
        combinedText.includes(FIXTURE_TOKEN),
        `Expected final answer to contain ${FIXTURE_TOKEN}, got: ${combinedText.slice(0, 300)}`,
      );
      console.log(
        `[Phase 1.1] PASS live pi project turn (${toolEntries.length} tools, maxToolSeq=${maxToolSeq} < maxTextSeq=${maxTextSeq})`,
      );

      // 3. Live persistent `pi` Bot Home Chat turn
      console.log(
        `[Phase 1.2] Sending real ${LIVE_CLI_ID} (${LIVE_MODEL_ID}) Bot Home Chat turn...`,
      );
      const botId = 'core-builder';
      const homeRoom = runtime.master.botGroups.openHome(botId);
      const botSession = botRoomSessionId(homeRoom.id);
      const botSend = await apiJson(
        baseUrl,
        token,
        `/api/v4/bot-groups/${encodeURIComponent(homeRoom.id)}/messages`,
        {
          method: 'POST',
          body: {
            text: `Reply with ONLY the exact token: ${BOT_TOKEN}`,
            composerRun: {
              cliId: LIVE_CLI_ID,
              modelId: LIVE_MODEL_ID,
              mode: 'auto',
            },
          },
        },
      );
      assert.equal(
        botSend.ok,
        true,
        `bot home message failed: ${JSON.stringify(botSend.json)}`,
      );

      const botJournal = await pollUntil(
        'live pi bot home turn completion',
        120_000,
        async () => {
          const j = await apiJson(
            baseUrl,
            token,
            `/api/sessions/${encodeURIComponent(botSession)}/journal?channelId=main`,
          );
          if (!j.ok) return null;
          const turn = j.json.latestTurn ?? j.json.activeTurn;
          if (!turn) return null;
          if (turn.state === 'failed' || turn.state === 'interrupted') {
            return {failed: true, turn, entries: j.json.entries ?? []};
          }
          if (turn.state === 'completed') return j.json;
          return null;
        },
      );
      if (botJournal.failed) {
        throw new Error(
          `Live bot home turn ended in ${botJournal.turn.state}: turn=${JSON.stringify(botJournal.turn)} entries=${JSON.stringify((botJournal.entries ?? []).slice(-5))}`,
        );
      }
      const botReplies = (botJournal.entries ?? []).filter(
        e => e.kind === 'assistant_text',
      );
      assert.ok(
        botReplies.some(e => entryText(e).includes(BOT_TOKEN)),
        `Expected bot home reply containing ${BOT_TOKEN}, got: ${botReplies.map(e => entryText(e)).join(' | ')}`,
      );
      console.log(
        `[Phase 1.2] PASS live pi Bot Home Chat (${botJournal.entries.length} journal entries)`,
      );
    } else {
      // Seed deterministic multi-tool + bot home entries when --skip-live-cli is set
      const journal = runtime.master.sessionRunner.journalStore;
      const turnMachine = runtime.master.sessionRunner.turnMachine;
      const {turn} = turnMachine.startTurn({
        sessionId,
        channelId,
        turnId: 'turn-seeded-1',
        sourcePostId: 'post-seeded-1',
        modelLabel: `${LIVE_CLI_ID} · ${LIVE_MODEL_ID}`,
      });
      journal.appendEntry({
        sessionId,
        channelId,
        turnId: turn.turnId,
        attemptId: turn.attemptId,
        kind: 'user_message',
        itemKey: buildJournalItemKey(
          'user_message',
          turn.turnId,
          turn.attemptId,
        ),
        status: 'completed',
        payload: {content: 'Read fixture-token.txt and report the token.'},
      });
      journal.appendEntry({
        sessionId,
        channelId,
        turnId: turn.turnId,
        attemptId: turn.attemptId,
        kind: 'thinking',
        itemKey: buildJournalItemKey(
          'thinking',
          turn.turnId,
          turn.attemptId,
          '0',
        ),
        status: 'completed',
        payload: {text: 'Inspecting fixture-token.txt in the workspace.'},
      });
      journal.appendEntry({
        sessionId,
        channelId,
        turnId: turn.turnId,
        attemptId: turn.attemptId,
        kind: 'tool_call',
        itemKey: buildJournalItemKey(
          'tool_call',
          turn.turnId,
          turn.attemptId,
          'call-1',
        ),
        status: 'completed',
        payload: {
          callId: 'call-1',
          tool: 'read',
          summary: 'fixture-token.txt',
          ok: true,
        },
      });
      journal.appendEntry({
        sessionId,
        channelId,
        turnId: turn.turnId,
        attemptId: turn.attemptId,
        kind: 'assistant_text',
        itemKey: buildJournalItemKey(
          'assistant_text',
          turn.turnId,
          turn.attemptId,
          '0',
        ),
        status: 'completed',
        payload: {text: FIXTURE_TOKEN},
      });
      turnMachine.completeTurn(turn.turnId, turn.attemptId);

      const homeRoom = runtime.master.botGroups.openHome('core-builder');
      const botSession = botRoomSessionId(homeRoom.id);
      const {turn: bTurn} = turnMachine.startTurn({
        sessionId: botSession,
        channelId: 'main',
        turnId: 'bot-turn-seeded-1',
        sourcePostId: 'bot-msg-seeded-1',
        modelLabel: `${LIVE_CLI_ID} · ${LIVE_MODEL_ID}`,
      });
      journal.appendEntry({
        sessionId: botSession,
        channelId: 'main',
        turnId: bTurn.turnId,
        attemptId: bTurn.attemptId,
        kind: 'user_message',
        itemKey: buildJournalItemKey(
          'user_message',
          bTurn.turnId,
          bTurn.attemptId,
        ),
        status: 'completed',
        payload: {content: `Reply with ${BOT_TOKEN}`},
      });
      journal.appendEntry({
        sessionId: botSession,
        channelId: 'main',
        turnId: bTurn.turnId,
        attemptId: bTurn.attemptId,
        kind: 'assistant_text',
        itemKey: buildJournalItemKey(
          'assistant_text',
          bTurn.turnId,
          bTurn.attemptId,
          '0',
        ),
        status: 'completed',
        payload: {text: BOT_TOKEN},
      });
      turnMachine.completeTurn(bTurn.turnId, bTurn.attemptId);
    }

    // 4. Runtime invariants: crash recovery, decision idempotency, plan & retryable turn seed
    const journal = runtime.master.sessionRunner.journalStore;
    const turnMachine = runtime.master.sessionRunner.turnMachine;

    // 4a. Restart interrupted-turn reconciliation
    const {turn: crashedTurn} = turnMachine.startTurn({
      sessionId,
      channelId: 'other-channel-crash-check',
      turnId: 'turn-crash-check',
      sourcePostId: 'post-crash-check',
      modelLabel: `${LIVE_CLI_ID} · ${LIVE_MODEL_ID}`,
    });
    const {reconciledTurns} = journal.reconcileInterruptedOnStartup();
    assert.ok(
      reconciledTurns.some(t => t.turnId === crashedTurn.turnId),
      'reconcileInterruptedOnStartup must clean stale running turns',
    );
    assert.equal(turnMachine.getTurn(crashedTurn.turnId)?.state, 'interrupted');

    // 4b. Decision prompt optionId-only resolve + double-click idempotency
    const decEntry = journal.appendEntry({
      sessionId,
      channelId,
      turnId: 'turn-decision-check',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: buildJournalItemKey(
        'decision_prompt',
        'turn-decision-check',
        1,
        'deploy',
      ),
      status: 'pending',
      payload: {
        question: 'Choose deployment strategy',
        title: 'Choose deployment strategy',
        options: [
          {id: 'opt-canary', label: 'Canary rollout', recommended: true},
          {id: 'opt-bluegreen', label: 'Blue-green swap'},
        ],
      },
    });
    const dec1 = await apiJson(
      baseUrl,
      token,
      `/api/sessions/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(decEntry.entryId)}/resolve`,
      {
        method: 'POST',
        body: {optionId: 'opt-canary', continueTurn: false},
      },
    );
    assert.equal(
      dec1.status,
      200,
      `optionId-only decision resolve failed: ${JSON.stringify(dec1.json)}`,
    );
    const dec2 = await apiJson(
      baseUrl,
      token,
      `/api/sessions/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(decEntry.entryId)}/resolve`,
      {
        method: 'POST',
        body: {optionId: 'opt-bluegreen', continueTurn: false},
      },
    );
    assert.equal(
      dec2.json?.entry?.payload?.chosenOptionId,
      'opt-canary',
      `Duplicate decision click must not overwrite original selection: ${JSON.stringify(dec2.json)}`,
    );
    assert.equal(
      dec2.json?.alreadyResolved,
      true,
      `Duplicate decision click must report alreadyResolved=true: ${JSON.stringify(dec2.json)}`,
    );

    // 4c. Seed a plan_snapshot + retryable failed turn so Electron narrow-drawer collision check
    // tests real Retry buttons + Task Drawer geometry simultaneously!
    journal.appendEntry({
      sessionId,
      channelId,
      turnId: 'turn-plan-seed',
      attemptId: 1,
      kind: 'plan_snapshot',
      itemKey: buildJournalItemKey('plan_snapshot', 'turn-plan-seed', 1, 'v1'),
      status: 'completed',
      payload: {
        summary: 'Core Experience Verification Plan',
        items: [
          {id: 'p1', title: 'Read workspace fixture', status: 'completed'},
          {
            id: 'p2',
            title: 'Verify narrow drawer layout',
            status: 'in_progress',
          },
          {id: 'p3', title: 'Verify Bot Home Chat room', status: 'pending'},
        ],
      },
    });
    const {turn: failedTurn} = turnMachine.startTurn({
      sessionId,
      channelId,
      turnId: 'turn-retry-ui-seed',
      sourcePostId: 'post-retry-ui-seed',
      modelLabel: `${LIVE_CLI_ID} · ${LIVE_MODEL_ID}`,
    });
    journal.appendEntry({
      sessionId,
      channelId,
      turnId: failedTurn.turnId,
      attemptId: failedTurn.attemptId,
      kind: 'user_message',
      itemKey: buildJournalItemKey(
        'user_message',
        failedTurn.turnId,
        failedTurn.attemptId,
      ),
      status: 'completed',
      payload: {
        content:
          'Retryable verification prompt for narrow drawer collision check',
      },
    });
    turnMachine.failTurn(failedTurn.turnId, failedTurn.attemptId, {
      reason: 'Simulated upstream timeout for Retry UI check',
      kind: 'idle_timeout',
      retryable: true,
      postId: 'notice-retry-ui-seed',
    });

    console.log(
      '[Phase 1.3] PASS restart recovery + decision idempotency + UI fixture seed',
    );
    return {
      sessionId,
      channelId,
      homeRoomId: botHomeRoomId('core-builder'),
    };
  } finally {
    await runtime.stop();
  }
}

async function runPhase2ElectronCdp({
  dataDir,
  workspaceDir,
  outDir,
  sessionId,
}) {
  mkdirSync(outDir, {recursive: true});
  const mainEntry = resolve(import.meta.dirname, '../dist/electron/main.cjs');
  const profileDir = mkdtempSync(join(tmpdir(), 'harnessless-core-profile-'));

  const env = {
    ...process.env,
    HARNESSLESS_DATA_DIR: dataDir,
    HARNESSLESS_OFFLINE_DETERMINISTIC: '1',
    HARNESSLESS_SMOKE_EXIT: '0',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.HARNESSLESS_RENDERER_DEV_URL;

  const app = spawn(
    require('electron'),
    [
      mainEntry,
      '--disable-gpu',
      '--disable-background-timer-throttling',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
    ],
    {
      cwd: workspaceDir,
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    },
  );

  let stderr = '';
  app.stderr.setEncoding('utf8').on('data', chunk => {
    stderr += chunk;
  });

  let socket = null;
  const consoleErrors = [];
  const pageErrors = [];
  const httpErrors = [];

  try {
    const debugUrl = await pollUntil('Electron DevTools URL', 30_000, () => {
      assert.equal(app.exitCode, null, `Electron exited early: ${stderr}`);
      return /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr)?.[1] ?? null;
    });

    const target = await pollUntil(
      'Electron renderer target',
      30_000,
      async () => {
        assert.equal(app.exitCode, null, `Electron exited early: ${stderr}`);
        const {host} = new URL(debugUrl);
        const pages = await (await fetch(`http://${host}/json/list`)).json();
        return (
          pages.find(p => p.type === 'page' && p.url.startsWith('file:')) ??
          null
        );
      },
    );

    socket = new WebSocket(target.webSocketDebuggerUrl);
    await once(socket, 'open');

    let nextId = 0;
    const pending = new Map();
    socket.on('message', bytes => {
      const msg = JSON.parse(bytes.toString());
      if (msg.id) {
        pending.get(msg.id)?.(msg);
        pending.delete(msg.id);
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled') {
        const type = msg.params?.type;
        if (type === 'error') {
          const text = (msg.params?.args ?? [])
            .map(a => a.value ?? a.description ?? '')
            .join(' ');
          consoleErrors.push(text);
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails;
        pageErrors.push(
          details?.exception?.description ??
            details?.text ??
            'Unknown pageerror',
        );
      } else if (msg.method === 'Network.responseReceived') {
        const status = msg.params?.response?.status ?? 0;
        const url = msg.params?.response?.url ?? '';
        if (status >= 400 && !url.includes('favicon.ico')) {
          httpErrors.push(`${status} ${url}`);
        }
      }
    });

    const send = async (method, params = {}) => {
      const id = ++nextId;
      let timer;
      const response = await new Promise((done, reject) => {
        timer = setTimeout(
          () => reject(new Error(`CDP timed out: ${method}`)),
          20_000,
        );
        pending.set(id, done);
        socket.send(JSON.stringify({id, method, params}), err => {
          if (err) reject(err);
        });
      }).finally(() => clearTimeout(timer));
      assert.ok(
        !response.error,
        `CDP error on ${method}: ${JSON.stringify(response.error)}`,
      );
      return response.result;
    };

    const evaluate = async expression => {
      const res = await send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      assert.ok(
        !res.exceptionDetails,
        `Page eval exception: ${res.exceptionDetails?.exception?.description ?? res.exceptionDetails?.text}`,
      );
      return res.result.value;
    };

    const setViewport = async (width, height) => {
      await send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await delay(350);
    };

    const screenshot = async filename => {
      const {data} = await send('Page.captureScreenshot', {format: 'png'});
      const fullPath = join(outDir, filename);
      writeFileSync(fullPath, Buffer.from(data, 'base64'));
      return fullPath;
    };

    await send('Runtime.enable');
    await send('Page.enable');
    await send('Network.enable');
    await setViewport(1440, 900);

    // Wait for sidebar and bridge ready
    await pollUntil('Electron Studio shell ready', 30_000, () =>
      evaluate(
        'Boolean(window.harnessless?.apiBaseUrl && document.querySelector(\'[data-testid="v4-sidebar"]\'))',
      ),
    );

    // Click the seeded project session in the sidebar if not already active
    await evaluate(`(() => {
      const items = Array.from(document.querySelectorAll('[data-testid="v4-sidebar"] button, [data-testid="v4-sidebar"] [role="button"]'));
      const target = items.find(el => (el.textContent || '').includes('Core Experience Gate'));
      if (target) target.click();
    })()`);

    await pollUntil('Project session timeline rendered', 20_000, () =>
      evaluate(`(() => {
        const text = document.body.innerText || '';
        return text.includes(${JSON.stringify(FIXTURE_TOKEN)}) && Boolean(document.querySelector('[data-testid="session-timeline-assistant"]'));
      })()`),
    );

    // Verify tool card appears BEFORE final assistant reply in DOM order
    const orderCheck = await evaluate(`(() => {
      const nodes = Array.from(document.querySelectorAll('[data-testid="session-timeline-tool-batch"], [data-testid="session-timeline-assistant"]'));
      let lastToolIdx = -1;
      let tokenIdx = -1;
      nodes.forEach((el, idx) => {
        const tid = el.getAttribute('data-testid');
        if (tid === 'session-timeline-tool-batch') lastToolIdx = idx;
        if (tid === 'session-timeline-assistant' && (el.textContent || '').includes(${JSON.stringify(FIXTURE_TOKEN)})) {
          tokenIdx = idx;
        }
      });
      return {
        lastToolIdx,
        tokenIdx,
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        theme: document.querySelector('[data-theme]')?.getAttribute('data-theme') || 'unknown',
      };
    })()`);
    assert.ok(
      orderCheck.tokenIdx >= 0,
      `Expected final token in assistant timeline block: ${JSON.stringify(orderCheck)}`,
    );
    if (orderCheck.lastToolIdx >= 0) {
      assert.ok(
        orderCheck.lastToolIdx < orderCheck.tokenIdx,
        `Final answer must render below tool batch: ${JSON.stringify(orderCheck)}`,
      );
    }
    assert.ok(
      orderCheck.overflowX <= 2,
      `1440x900 Light has horizontal overflow: ${orderCheck.overflowX}px`,
    );

    // Scenario 1: 1440x900 Light (scroll top of live turn into view so tool batch + final token are visible)
    await evaluate(`(() => {
      const tool = document.querySelector('[data-testid="session-timeline-tool-batch"]') || document.querySelector('[data-testid="session-timeline-assistant"]');
      tool?.scrollIntoView({block: 'center'});
    })()`);
    await delay(250);
    const shot1 = await screenshot('01-project-light-1440x900.png');
    console.log(`[Phase 2.1] PASS 1440x900 Light -> ${shot1}`);

    // Scenario 2: 1440x900 Dark (click real sidebar footer theme toggle button)
    await evaluate(`(() => {
      const btn = Array.from(document.querySelectorAll('[data-testid="v4-sidebar"] button')).find(b =>
        /dark|深色/i.test(b.getAttribute('title') || b.getAttribute('aria-label') || ''),
      );
      if (!btn) throw new Error('Theme toggle button not found in sidebar');
      btn.click();
    })()`);
    await pollUntil('Dark theme activated', 10_000, () =>
      evaluate('document.querySelector(\'[data-theme="dark"]\') !== null'),
    );
    await delay(350);
    const darkBg = await evaluate(
      'getComputedStyle(document.querySelector(\'[data-theme="dark"]\') || document.body).backgroundColor',
    );
    const shot2 = await screenshot('02-project-dark-1440x900.png');
    console.log(`[Phase 2.2] PASS 1440x900 Dark (bg=${darkBg}) -> ${shot2}`);

    // Switch back to Light for Scenario 3 narrow-drawer collision check
    await evaluate(`(() => {
      const btn = Array.from(document.querySelectorAll('[data-testid="v4-sidebar"] button')).find(b =>
        /light|浅色/i.test(b.getAttribute('title') || b.getAttribute('aria-label') || ''),
      );
      if (btn) btn.click();
    })()`);
    await pollUntil('Light theme restored', 10_000, () =>
      evaluate('document.querySelector(\'[data-theme="light"]\') !== null'),
    );
    await delay(250);

    // Scenario 3: 1024x768 Narrow + Pinned Task Drawer + programmatic bounding-box collision check
    await setViewport(1024, 768);
    await evaluate(`(() => {
      const retry = document.querySelector('[data-testid="session-timeline-notice"]');
      retry?.scrollIntoView({block: 'end'});
    })()`);
    await delay(200);
    await evaluate(`(() => {
      const btn = document.querySelector('[data-testid="center-edge-task-handle"]');
      if (!btn) throw new Error('center-edge-task-handle not found');
      btn.click();
    })()`);
    await pollUntil('Task drawer pinned open', 10_000, () =>
      evaluate(
        "document.querySelector('[data-testid=\"center-edge-task-drawer\"]')?.getAttribute('data-pinned') === 'true'",
      ),
    );
    await delay(400);

    const narrowAudit = await evaluate(`(() => {
      const panel = document.querySelector('[data-testid="center-edge-task-panel"]');
      const panelRect = panel ? panel.getBoundingClientRect() : null;
      const targets = Array.from(document.querySelectorAll('[data-testid="session-timeline-notice"] button, [data-testid="session-timeline-assistant"], [data-testid="session-timeline-decision"]'));
      const collisions = [];
      if (panelRect && panelRect.width > 0 && panelRect.height > 0 && panelRect.left < window.innerWidth) {
        for (const el of targets) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          const ox = Math.max(0, Math.min(panelRect.right, r.right) - Math.max(panelRect.left, r.left));
          const oy = Math.max(0, Math.min(panelRect.bottom, r.bottom) - Math.max(panelRect.top, r.top));
          if (ox > 2 && oy > 2) {
            collisions.push({
              tag: el.tagName,
              testId: el.getAttribute('data-testid'),
              overlapPx: Math.round(ox * oy),
            });
          }
        }
      }
      return {
        hasPanel: Boolean(panelRect && panelRect.width > 0 && panelRect.left < window.innerWidth),
        panelWidth: panelRect ? Math.round(panelRect.width) : 0,
        panelLeft: panelRect ? Math.round(panelRect.left) : 0,
        collisions,
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    })()`);
    assert.equal(
      narrowAudit.hasPanel,
      true,
      `Expected pinned Task Drawer to be visible on screen: ${JSON.stringify(narrowAudit)}`,
    );
    assert.equal(
      narrowAudit.collisions.length,
      0,
      `Narrow pinned Task Drawer overlapped timeline elements: ${JSON.stringify(narrowAudit)}`,
    );
    assert.ok(
      narrowAudit.overflowX <= 2,
      `1024x768 Narrow has horizontal overflow: ${narrowAudit.overflowX}px`,
    );
    const shot3 = await screenshot('03-narrow-drawer-1024x768.png');
    console.log(
      `[Phase 2.3] PASS 1024x768 Narrow (drawer=${narrowAudit.panelWidth}px @ x=${narrowAudit.panelLeft}, collisions=0) -> ${shot3}`,
    );

    // Scenario 4: 1440x900 Bot Home Chat via real sidebar navigation
    await setViewport(1440, 900);
    await evaluate(`(() => {
      const btn = document.querySelector('[data-testid="sidebar-bot-row-core-builder"] button.sbs-row-main');
      if (!btn) throw new Error('Bot sidebar button not found');
      btn.click();
    })()`);
    await pollUntil('Bot Home Chat room rendered', 15_000, () =>
      evaluate(`(() => {
        const room = document.querySelector('[data-testid="bot-group-room-view"]');
        return Boolean(room && (room.innerText || '').includes(${JSON.stringify(BOT_TOKEN)}));
      })()`),
    );
    await delay(300);
    const botOverflow = await evaluate(
      'document.documentElement.scrollWidth - document.documentElement.clientWidth',
    );
    assert.ok(
      botOverflow <= 2,
      `Bot Home Chat has horizontal overflow: ${botOverflow}px`,
    );
    const shot4 = await screenshot('04-bot-home-1440x900.png');
    console.log(`[Phase 2.4] PASS 1440x900 Bot Home Chat -> ${shot4}`);

    // Zero console error / pageerror / HTTP >= 400 gate
    assert.deepEqual(
      consoleErrors,
      [],
      `Unexpected console.error in Electron: ${JSON.stringify(consoleErrors)}`,
    );
    assert.deepEqual(
      pageErrors,
      [],
      `Unexpected pageerror in Electron: ${JSON.stringify(pageErrors)}`,
    );
    assert.deepEqual(
      httpErrors,
      [],
      `Unexpected HTTP >= 400 in Electron: ${JSON.stringify(httpErrors)}`,
    );
    console.log(
      `[Phase 2] PASS 0 console errors, 0 pageerrors, 0 HTTP >= 400 (session=${sessionId})`,
    );
    return [shot1, shot2, shot3, shot4];
  } finally {
    if (app.exitCode === null && app.signalCode === null) {
      const exited = once(app, 'exit');
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({id: 0, method: 'Browser.close'}));
      }
      await Promise.race([exited, delay(2000)]);
      if (app.exitCode === null && app.signalCode === null) {
        if (process.platform === 'win32') {
          await exec('taskkill', ['/PID', String(app.pid), '/T', '/F']).catch(
            () => undefined,
          );
        } else {
          app.kill();
        }
        await Promise.race([exited, delay(2000)]);
      }
    }
    socket?.close();
    rmSync(profileDir, {recursive: true, force: true, maxRetries: 6});
  }
}

async function main() {
  const {outDir: requestedOutDir, skipLiveCli} = parseArgs(
    process.argv.slice(2),
  );
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-core-exp-'));
  const dataDir = join(scratch, 'data');
  const workspaceDir = join(scratch, 'workspace');
  const outDir = requestedOutDir || join(scratch, 'screenshots');
  mkdirSync(dataDir, {recursive: true});
  mkdirSync(workspaceDir, {recursive: true});

  try {
    const seeded = await runPhase1RuntimeAndLiveCli({
      dataDir,
      workspaceDir,
      skipLiveCli,
    });
    const shots = await runPhase2ElectronCdp({
      dataDir,
      workspaceDir,
      outDir,
      sessionId: seeded.sessionId,
    });
    console.log('\nPASS verify:core-experience');
    console.log(`Screenshots (${shots.length}): ${outDir}`);
  } finally {
    if (requestedOutDir) {
      rmSync(scratch, {recursive: true, force: true, maxRetries: 6});
    }
  }
}

await main();
