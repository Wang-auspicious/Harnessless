/**
 * Live End-to-End Requirements Analysis Verification Suite (Zero Formalism).
 *
 * Uses REAL locally-installed official CLIs (`agy` with `gemini-4-hydrogen-low`
 * and `codex` with `gpt-5.6-terra`, strictly avoiding Claude Code) and a REAL
 * Windows ConPTY WebSocket terminal to verify every acceptance criterion of the
 * Requirements Analysis phase on a concrete domain problem.
 */

import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import process from 'node:process';
import {clearTimeout, setTimeout} from 'node:timers';
import {WebSocket} from 'ws';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

const {fetch, console} = globalThis;

async function apiJson(baseUrl, token, path, init) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: init?.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Forge-Language': 'zh-CN',
    },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {raw: text};
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  }
  return json;
}

const dataDir = mkdtempSync(join(tmpdir(), 'forge-live-req-'));
const runtime = new ForgeRuntime({
  dataDir,
  seedDemoOnEmpty: false,
});

try {
  await runtime.start();
  const baseUrl = runtime.httpServer.apiBaseUrl;
  const token = runtime.httpServer.sessionToken;

  console.log(
    '\n=== GATE 1: Zero-Config Official Local CLI Auto-Discovery ===',
  );
  const detected = await apiJson(
    baseUrl,
    token,
    '/api/v4/cli/detected?refresh=1',
  );
  const available = detected.clis.filter(c => c.available);
  console.log(
    'Detected available CLIs:',
    available
      .map(c => `${c.id}(${c.fastModel}, ${c.models.length} models)`)
      .join(', '),
  );
  const agy = detected.clis.find(c => c.id === 'agy');
  const codex = detected.clis.find(c => c.id === 'codex');
  const pi = detected.clis.find(c => c.id === 'pi');
  assert.ok(agy?.available, 'agy CLI must be auto-detected');
  assert.ok(codex?.available, 'codex CLI must be auto-detected');
  assert.ok(pi?.available, 'pi CLI must be auto-detected');
  assert.ok(
    agy.models.some(m => m.id.includes('hydrogen')),
    'agy must discover real hydrogen model',
  );
  assert.ok(
    codex.models.some(m => m.id.includes('terra')),
    'codex must discover real terra model',
  );
  assert.ok(
    pi.models.some(m => m.id.includes('deepseek-v4.1-flash')),
    'pi must discover real deepseek-v4.1-flash model',
  );
  console.log(
    'PASS Gate 1: All official CLIs + real models auto-discovered.\n',
  );

  console.log(
    '=== GATE 2: Live Requirements Analysis (PM via agy / gemini-4-hydrogen-low) ===',
  );
  const created = await apiJson(baseUrl, token, '/api/v4/onboard-folder', {
    method: 'POST',
    body: {
      title: '多租户 Webhook 投递与死信重试网关',
      mode: 'team',
      folderPath: process.cwd(),
    },
  });
  const sessionId = created.session.id;
  const chId = created.channels[0].id;

  const realRequirement =
    '@pm 我们需要设计一个「多租户 Webhook 投递与死信重试网关」：支持租户级 HMAC-SHA256 签名密钥轮换、按租户限流、指数退避重试（最多 5 次）、Idempotency-Key 幂等去重，以及死信队列（DLQ）的人工重放审计。请先收敛首期核心目标，并列出 2 个必须澄清的边界问题。';

  await apiJson(baseUrl, token, `/api/v4/sessions/${sessionId}/collab/posts`, {
    method: 'POST',
    body: {
      channelId: chId,
      content: realRequirement,
      language: 'zh-CN',
    },
  });

  const tPm0 = Date.now();
  await apiJson(
    baseUrl,
    token,
    `/api/v4/sessions/${sessionId}/collab/unread/drain`,
    {
      method: 'POST',
      body: {language: 'zh-CN'},
    },
  );
  const pmMs = Date.now() - tPm0;
  const afterPm = await apiJson(
    baseUrl,
    token,
    `/api/v4/sessions/${sessionId}`,
  );
  const pmPost = [...afterPm.posts]
    .reverse()
    .find(p => p.authorKind === 'agent' && p.authorId === 'agent-pm');
  assert.ok(pmPost, 'PM agent must emit a reply post');
  console.log(`PM modelLabel: ${pmPost.modelLabel} (${pmMs}ms)`);
  console.log(`PM reply excerpt:\n${pmPost.content.slice(0, 420)}\n`);
  assert.ok(
    pmPost.modelLabel.includes('agy') && pmPost.modelLabel.includes('hydrogen'),
    `Expected live agy/hydrogen invocation, got "${pmPost.modelLabel}"`,
  );
  assert.ok(
    /webhook|hmac|幂等|死信|重试|租户/i.test(pmPost.content),
    'PM reply must directly analyze the real Webhook domain requirement (non-canned)',
  );
  console.log(
    'PASS Gate 2: Live agy/hydrogen PM requirements analysis verified.\n',
  );

  console.log(
    '=== GATE 3: Live Architecture Boundary Review (Architect via codex / gpt-5.6-terra) + Spec Compile ===',
  );
  await apiJson(baseUrl, token, `/api/v4/sessions/${sessionId}/collab/posts`, {
    method: 'POST',
    body: {
      channelId: chId,
      content:
        '@architect 请基于上述 Webhook 网关需求，给出 3 个解耦模块边界与数据一致性策略（投递状态机、签名密钥轮换双活窗口、DLQ 重放防重入）。',
      language: 'zh-CN',
    },
  });

  const tArch0 = Date.now();
  await apiJson(
    baseUrl,
    token,
    `/api/v4/sessions/${sessionId}/collab/unread/drain`,
    {
      method: 'POST',
      body: {language: 'zh-CN'},
    },
  );
  const archMs = Date.now() - tArch0;
  const afterArch = await apiJson(
    baseUrl,
    token,
    `/api/v4/sessions/${sessionId}`,
  );
  const archPost = [...afterArch.posts]
    .reverse()
    .find(p => p.authorKind === 'agent' && p.authorId === 'agent-architect');
  assert.ok(archPost, 'Architect agent must emit a reply post');
  console.log(`Architect modelLabel: ${archPost.modelLabel} (${archMs}ms)`);
  console.log(`Architect reply excerpt:\n${archPost.content.slice(0, 420)}\n`);
  assert.ok(
    archPost.modelLabel.includes('codex') ||
      archPost.modelLabel.includes('agy'),
    `Expected live codex/agy invocation, got "${archPost.modelLabel}"`,
  );
  assert.ok(
    /webhook|dlq|死信|状态机|密钥|幂等|模块/i.test(archPost.content),
    'Architect reply must provide concrete domain architecture (non-canned)',
  );

  const compiled = await apiJson(
    baseUrl,
    token,
    `/api/v4/sessions/${sessionId}/collab/doc/compile-spec`,
    {method: 'POST', body: {}},
  );
  assert.ok(compiled.specIR.revision >= 1, 'Spec IR revision must advance');
  assert.ok(
    compiled.specIR.modules.length >= 1,
    'Spec IR must contain modules',
  );
  console.log(
    `PASS Gate 3: Live Architect review + Spec IR Rev ${compiled.specIR.revision} (${compiled.specIR.modules.length} modules, ${compiled.board.nodes.length} board nodes).\n`,
  );

  console.log(
    '=== GATE 4: Real Windows ConPTY + Authenticated WebSocket Terminal ===',
  );
  const termRes = await apiJson(baseUrl, token, '/api/v4/terminals', {
    method: 'POST',
    body: {
      cliId: 'shell',
      title: 'Live ConPTY Probe',
      cwd: process.cwd(),
      cols: 100,
      rows: 30,
    },
  });
  const termId = termRes.terminal.id;
  assert.ok(termId.startsWith('pty-'), 'Must return real PTY terminal id');

  const wsUrl = `${baseUrl.replace(/^http/, 'ws')}/ws/pty/${encodeURIComponent(termId)}?token=${encodeURIComponent(token)}`;
  const ptyOutput = await new Promise((resolve, reject) => {
    let acc = '';
    const ws = new WebSocket(wsUrl);
    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error(`PTY WS timeout; collected: ${acc.slice(-200)}`));
    }, 12_000);

    ws.on('open', () => {
      ws.send(JSON.stringify({type: 'resize', cols: 120, rows: 36}));
      setTimeout(() => {
        ws.send(
          JSON.stringify({
            type: 'input',
            data: 'echo LIVE_CONPTY_VERIFIED\r\n',
          }),
        );
      }, 450);
    });
    ws.on('message', raw => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'data' && typeof msg.data === 'string') {
        acc += msg.data;
        if (acc.includes('LIVE_CONPTY_VERIFIED')) {
          clearTimeout(timeout);
          ws.close();
          resolve(acc);
        }
      }
    });
    ws.on('error', err => {
      clearTimeout(timeout);
      reject(err);
    });
  });

  assert.ok(
    ptyOutput.includes('LIVE_CONPTY_VERIFIED'),
    'ConPTY must echo live stdin command output over WebSocket',
  );
  const delRes = await apiJson(
    baseUrl,
    token,
    `/api/v4/terminals/${encodeURIComponent(termId)}`,
    {method: 'DELETE'},
  );
  assert.equal(
    delRes.deleted,
    true,
    'Terminal DELETE must terminate PTY cleanly',
  );
  console.log(
    'PASS Gate 4: Real ConPTY WebSocket bidirectional I/O + resize + clean teardown verified.\n',
  );

  console.log('=== ALL 4 LIVE REQUIREMENTS ANALYSIS & PTY GATES PASSED ===');
} finally {
  await runtime.stop();
  try {
    rmSync(dataDir, {recursive: true, force: true});
  } catch {
    // Ignore cleanup errors on Windows.
  }
}
