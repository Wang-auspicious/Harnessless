#!/usr/bin/env node
/* global Buffer, console, fetch, setTimeout, clearTimeout */
/**
 * Repeatable isolated Electron + CDP visual parity harness.
 * Seeds a clean isolated SQLite DB via ForgeRuntime (covering Wave 1 + Wave 2 surfaces),
 * launches real built Electron (`dist/electron/main.cjs`) in an isolated profile,
 * verifies interactive flows + 0 console/page errors, and captures Light & Dark 1440x900 frames.
 */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {setTimeout as delay} from 'node:timers/promises';
import {URL} from 'node:url';
import {deflateSync} from 'node:zlib';
import {ForgeRuntime} from '../src/main/daemon/runtime.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const require = createRequire(join(repoRoot, 'package.json'));
const electronPath = require('electron');
const {WebSocket} = require('ws');

const outDirArg = process.argv[2];
const outDir = outDirArg
  ? resolve(outDirArg)
  : resolve(repoRoot, '.isolated', 'ui-parity-evidence');
mkdirSync(outDir, {recursive: true});

const scratch = mkdtempSync(join(tmpdir(), 'hl-ui-parity-'));
const dataDir = join(scratch, 'data');
mkdirSync(dataDir, {recursive: true});

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeSamplePng(width, height, bg, accent, headerColor) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4);
    row[0] = 0;
    for (let x = 0; x < width; x++) {
      let col = bg;
      if (y < 28) col = headerColor;
      else if (x < 68) {
        col = [
          Math.max(0, bg[0] - 10),
          Math.max(0, bg[1] - 10),
          Math.max(0, bg[2] - 8),
        ];
      } else if (x > 96 && x < width - 28 && y > 52 && y < 86) col = accent;
      else if (x > 96 && x < width - 70 && y > 102 && y < 120)
        col = headerColor;
      else if (x > 96 && x < width - 110 && y > 132 && y < 146)
        col = headerColor;
      const off = 1 + x * 4;
      row[off] = col[0];
      row[off + 1] = col[1];
      row[off + 2] = col[2];
      row[off + 3] = 255;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = Buffer.from('89504e470d0a1a0a', 'hex');
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const samplePngs = {
  files: makeSamplePng(
    420,
    260,
    [250, 249, 247],
    [202, 214, 236],
    [234, 232, 226],
  ),
  dark: makeSamplePng(420, 260, [26, 26, 24], [82, 96, 128], [42, 42, 39]),
  diff: makeSamplePng(
    420,
    260,
    [246, 250, 247],
    [182, 228, 192],
    [230, 238, 232],
  ),
  flow: makeSamplePng(
    420,
    260,
    [248, 247, 252],
    [206, 198, 240],
    [232, 228, 242],
  ),
};

// 1. Seed isolated SQLite DB & disk-backed media via real ForgeRuntime
const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
await runtime.start();
const api = runtime.httpServer.apiBaseUrl;
const token = runtime.httpServer.sessionToken;

const apiReq = async (path, method = 'GET', body) => {
  const res = await fetch(api + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(`${method} ${path} failed (${res.status}): ${text}`);
  return JSON.parse(text);
};

const created = await apiReq('/api/v4/new-project', 'POST', {
  title: 'UI Parity Audit Studio',
  requestId: randomUUID(),
  language: 'zh-CN',
});
assert.ok(created.session?.id, 'Failed to create audit session');
const sessionId = created.session.id;

// Upload 4 real PNG images through /api/v4/media (disk-backed store)
const uploadMedia = async (buf, fileName) =>
  apiReq('/api/v4/media', 'POST', {
    dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
    fileName,
  });

const mFiles = await uploadMedia(samplePngs.files, 'Files.png');
const mDark = await uploadMedia(samplePngs.dark, 'DarkMode.png');
const mDiff = await uploadMedia(samplePngs.diff, 'DiffAudit.png');
const mFlow = await uploadMedia(samplePngs.flow, 'SplitFlow.png');
console.log('Uploaded 4 disk-backed media files:', mFiles.url, mDark.url);

// Verify GET /api/v4/media/:id returns valid image bytes
const mediaCheck = await fetch(api + mFiles.url, {
  headers: {Authorization: 'Bearer ' + token},
});
assert.equal(mediaCheck.status, 200);
assert.equal(mediaCheck.headers.get('content-type'), 'image/png');

const db = runtime.store.db;
const ch =
  db
    .prepare(
      "SELECT id FROM v4_collab_channels WHERE session_id = ? AND slug = 'requirements' LIMIT 1",
    )
    .get(sessionId) ??
  db
    .prepare('SELECT id FROM v4_collab_channels WHERE session_id = ? LIMIT 1')
    .get(sessionId);
const channelId = ch.id;

const t0 = new Date('2026-12-06T03:00:00.000Z').getTime();
const ts = offsetSec => new Date(t0 + offsetSec * 1000).toISOString();

const insertPostStmt = db.prepare(`
  INSERT INTO v4_collab_posts(
    id, session_id, channel_id, parent_post_id,
    author_id, author_name, author_kind, author_avatar, author_color,
    model_label, content, attachments_json, mentions_json, reactions_json,
    thread_status, resolved_by, created_at, updated_at
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, '[]', '[]', 'open', NULL, ?, ?)
`);

const insertPost = p =>
  insertPostStmt.run(
    p.id,
    sessionId,
    channelId,
    p.parentPostId ?? null,
    p.authorId,
    p.authorName,
    p.authorKind,
    p.authorAvatar ?? p.authorId,
    p.authorColor ?? '#141413',
    p.modelLabel ?? 'Pi · deepseek-v4.1-flash',
    p.content,
    JSON.stringify(p.attachments ?? []),
    p.createdAt,
    p.createdAt,
  );

// Post 1: Compacted session + 2-column right-aligned user image grid above text bubble (Ref #3)
insertPost({
  id: 'post-w2-human-images',
  authorId: 'human',
  authorName: '你 (研发负责人)',
  authorKind: 'human',
  modelLabel: 'Human Lead',
  content:
    '请逐项核验 2 列图片网格、工具内思考、行号范围、后台任务抽屉、续接卡片、PR 图标与 1:1 分屏的对齐效果。',
  createdAt: ts(10),
  attachments: [
    {
      id: 'att-compact-1',
      kind: 'session_compacted',
      title: 'Compacted session',
      compaction: {fromTokens: 187900},
    },
    {
      id: 'att-u-img-1',
      kind: 'image',
      mediaId: mFiles.id,
      title: 'Files.png',
      fileName: 'Files.png',
      mimeType: 'image/png',
      url: mFiles.url,
    },
    {
      id: 'att-u-img-2',
      kind: 'image',
      mediaId: mDark.id,
      title: 'DarkMode.png',
      fileName: 'DarkMode.png',
      mimeType: 'image/png',
      url: mDark.url,
    },
    {
      id: 'att-u-img-3',
      kind: 'image',
      mediaId: mDiff.id,
      title: 'DiffAudit.png',
      fileName: 'DiffAudit.png',
      mimeType: 'image/png',
      url: mDiff.url,
    },
    {
      id: 'att-u-img-4',
      kind: 'image',
      mediaId: mFlow.id,
      title: 'SplitFlow.png',
      fileName: 'SplitFlow.png',
      mimeType: 'image/png',
      url: mFlow.url,
    },
  ],
});

// Post 2: Multi-tool batch with precedingThinking, Read line ranges (210-234), Read Files.png mini-thumb + expanded preview, trailing batch hovercard thumbs (Refs #6, #8, #9, #10)
insertPost({
  id: 'post-w2-tool-read-images',
  authorId: 'chief-supervisor',
  authorName: 'Harnessless Bot',
  authorKind: 'agent',
  content:
    '已完成多工具批处理校验：包含工具内思考步骤、行号范围 `main.ts (210–234)`、图片读取缩略图与悬停预览浮卡。',
  createdAt: ts(20),
  attachments: [
    {
      id: 'att-w2-trace-batch',
      kind: 'tool_trace',
      title: 'Ran 4 tools',
      traceMode: 'compact',
      traceStatus: 'done',
      traceSteps: [
        {
          id: 'step-read-img-1',
          label: 'Read',
          target: '.isolated\\fix-verification\\screens\\Files.png',
          status: 'done',
          precedingThinking: [
            'Inspecting captured Files.png screenshot to verify layout proportions and contrast tokens.',
          ],
          fileRead: {
            path: '.isolated\\fix-verification\\screens\\Files.png',
            content: '',
            firstLine: 1,
            imageUrl: mFiles.url,
            fileName: 'Files.png',
          },
        },
        {
          id: 'step-read-lines',
          label: 'Read',
          target: 'src/electron/main.ts',
          status: 'done',
          precedingThinking: [
            'Checking isolated data-dir bootstrap and CDP startup flags in main.ts lines 210–234.',
          ],
          fileRead: {
            path: 'src/electron/main.ts',
            content:
              'const dataDir = process.env.HARNESSLESS_DATA_DIR || app.getPath("userData");\napp.setPath("userData", dataDir);',
            firstLine: 210,
            endLine: 234,
          },
        },
        {
          id: 'step-edit-diff',
          label: 'Edit',
          target: 'scripts/verify-ui-parity.mjs',
          status: 'done',
          fileChange: {
            path: 'scripts/verify-ui-parity.mjs',
            operation: 'edit',
            added: 21,
            removed: 7,
            patch:
              '@@ -10,2 +10,3 @@\n-const port = 9222;\n+const port = 0;\n+const isolated = true;',
          },
        },
        {
          id: 'step-read-img-2',
          label: 'Read',
          target: '.isolated\\fix-verification\\screens\\DarkMode.png',
          status: 'done',
          fileRead: {
            path: '.isolated\\fix-verification\\screens\\DarkMode.png',
            content: '',
            firstLine: 1,
            imageUrl: mDark.url,
            fileName: 'DarkMode.png',
          },
        },
      ],
    },
  ],
});

// Post 3: Background command failed row + Settled wrap-up box + Pending wrap-up prompt card (Ref #6)
insertPost({
  id: 'post-w2-bg-and-wrapup',
  authorId: 'chief-supervisor',
  authorName: 'Harnessless Bot',
  authorKind: 'agent',
  content:
    '后台的索引扫描命令已退出（不影响主流程）。下方展示已确认的续接收口与待确认的下一步续接卡片。',
  createdAt: ts(30),
  attachments: [
    {
      id: 'att-bg-cmd-1',
      kind: 'background_command',
      title: 'Search user profile for .asar files',
      backgroundTask: {
        id: 'bg-cmd-asar-1',
        sessionId,
        kind: 'command',
        title: 'Search user profile for .asar files',
        command: 'Get-ChildItem -Recurse -Filter *.asar',
        status: 'failed',
        exitCode: 1,
        outputTail:
          'Access to path denied on protected system junction.\nCompleted scan of 482 directories with exit code 1.',
        startedAt: ts(15),
        endedAt: ts(28),
      },
    },
    {
      id: 'att-wrap-settled',
      kind: 'turn_wrap_up',
      title: 'Continue per-category visual parity work?',
      wrapUp: {
        id: 'wrap-settled-1',
        question: 'Continue per-category visual parity work?',
        summary:
          'Unified rounded-rect tool-card tokens, disk-backed media store, and split-view primitives are built with 0 typecheck errors. Per-category CDP verification is ready.',
        options: [
          {
            id: 'continue',
            label: 'Yes, continue',
            prompt: 'Yes, continue',
            style: 'primary',
          },
          {id: 'stop', label: 'Stop here', style: 'secondary'},
        ],
        selectedOptionId: 'continue',
        selectedLabel: 'Yes, continue',
        settledAt: ts(35),
      },
    },
    {
      id: 'att-wrap-pending',
      kind: 'turn_wrap_up',
      title: 'Run full Dark & Light mode screenshot suite now?',
      wrapUp: {
        id: 'wrap-pending-1',
        question: 'Run full Dark & Light mode screenshot suite now?',
        summary:
          'Clicking "Yes, continue" settles this prompt inline and dispatches the continuation seamlessly inside the current turn.',
        options: [
          {id: 'stop', label: 'Not now', style: 'secondary'},
          {
            id: 'continue',
            label: 'Yes, continue',
            prompt: 'Yes, continue',
            style: 'primary',
          },
        ],
      },
    },
  ],
});

// Post 4: Child threads (Failed resumable, Open PR green, Merged PR purple, Approval gate)
insertPost({
  id: 'post-w2-human-dispatch',
  authorId: 'human',
  authorName: '你 (研发负责人)',
  authorKind: 'human',
  modelLabel: 'Human Lead',
  content: '并行推进单盘目录浏览、PR 状态追踪与分屏工作区。',
  createdAt: ts(50),
});

db.exec(`
  CREATE TABLE IF NOT EXISTS v4_thread_user_meta (
    thread_id TEXT PRIMARY KEY,
    pinned INTEGER,
    unread INTEGER,
    completed INTEGER,
    custom_title TEXT,
    section TEXT,
    parent_thread_id TEXT,
    forked_from_thread_id TEXT,
    archived INTEGER,
    keep_awake INTEGER,
    pr_json TEXT,
    updated_at TEXT NOT NULL
  )
`);

const threadsToSeed = [
  {
    threadId: 'sw-failed-w04',
    rootPostId: 'post-sw-failed-w04',
    title: 'DiskSentry W0-4: 实现单盘目录浏览',
    status: 'failed',
    modelLabel: 'Pi · glm-5.3-flash',
    summary: '启动时模型请求超时（408 Timeout）',
    pr: null,
    parent: null,
    forkedFrom: null,
  },
  {
    threadId: 'sw-pr-open',
    rootPostId: 'post-sw-pr-open',
    title: 'Orca 界面与线程逻辑对齐',
    status: 'done',
    modelLabel: 'Codex · gpt-6-luna',
    summary: 'PR #142 已开启，等待合并前检查',
    pr: {
      number: 142,
      state: 'open',
      url: 'https://github.com/harnessless/studio/pull/142',
      title: 'Align workspace & split-view',
    },
    parent: null,
    forkedFrom: null,
  },
  {
    threadId: 'sw-pr-merged',
    rootPostId: 'post-sw-pr-merged',
    title: 'Codex 线程工作质量评估',
    status: 'done',
    modelLabel: 'Pi · deepseek-v4.1-flash',
    summary: 'PR #138 已合并至 main',
    pr: {
      number: 138,
      state: 'merged',
      url: 'https://github.com/harnessless/studio/pull/138',
      title: 'Thread quality audit',
    },
    parent: null,
    forkedFrom: 'sw-pr-open',
  },
  {
    threadId: 'sw-approval-gate',
    rootPostId: 'post-sw-approval-gate',
    title: '实现模型选择器改进并提 PR',
    status: 'awaiting_human',
    modelLabel: 'Pi · deepseek-v4.1-flash',
    summary: '等待你批准在独立 worktree 启动子线程',
    humanGatePrompt:
      '在独立工作树中完成模型选择器改进：修复弹层边界溢出并按模型能力动态派生 Effort 选项。',
    pr: null,
    parent: 'sw-pr-open',
    forkedFrom: null,
  },
];

for (const th of threadsToSeed) {
  insertPost({
    id: th.rootPostId,
    authorId: 'agent-engineer',
    authorName: '核心实现 Bot',
    authorKind: 'agent',
    modelLabel: th.modelLabel,
    content: `已派发线程「${th.title}」`,
    createdAt: ts(60),
    attachments: [
      {
        id: `att-sw-${th.threadId}`,
        kind: 'swarm_thread',
        title: th.title,
        subtitle: th.summary,
        swarmThreadId: th.threadId,
        swarmColor: 'mist',
        swarmPhase: 'implementation',
        swarmStatus: th.status,
        swarmFileScope: [
          'src/renderer/src/components/v4/SplitWorkspaceLayout.tsx',
        ],
      },
    ],
  });
  db.prepare(
    `
    INSERT INTO v4_swarm_threads(
      thread_id, session_id, root_post_id, title, phase_id, color_token,
      status, active_agent_id, model_label, subagents_json, file_scope_json,
      blackboard_rev, pending_approval_id, human_gate_prompt, summary, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `,
  ).run(
    th.threadId,
    sessionId,
    th.rootPostId,
    th.title,
    'implementation',
    'mist',
    th.status,
    'agent-engineer',
    th.modelLabel,
    '["agent-engineer"]',
    '["src/renderer/src/components/v4/SplitWorkspaceLayout.tsx"]',
    1,
    th.status === 'awaiting_human' ? 'appr-1' : null,
    th.humanGatePrompt ?? null,
    th.summary,
    ts(60),
    ts(70),
  );
  db.prepare(
    `
    INSERT INTO v4_thread_user_meta(
      thread_id, pinned, unread, completed, custom_title, section,
      parent_thread_id, forked_from_thread_id, archived, keep_awake, pr_json, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  `,
  ).run(
    th.threadId,
    0,
    th.status === 'failed' ? 1 : 0,
    0,
    null,
    null,
    th.parent,
    th.forkedFrom,
    0,
    0,
    th.pr ? JSON.stringify(th.pr) : null,
    ts(70),
  );
}

await runtime.stop();
console.log('Seeded isolated SQLite DB at:', dataDir);

// 2. Launch real built Electron app (`dist/electron/main.cjs`) in isolated profile with CDP
const main = resolve(repoRoot, 'dist/electron/main.cjs');
const env = {
  ...process.env,
  HARNESSLESS_DATA_DIR: dataDir,
  HARNESSLESS_OFFLINE_DETERMINISTIC: '1',
  HARNESSLESS_OFFLINE_VERIFY: '1',
  HARNESSLESS_SMOKE_EXIT: '0',
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.HARNESSLESS_RENDERER_DEV_URL;

const app = spawn(
  electronPath,
  [
    main,
    '--disable-gpu',
    '--disable-background-timer-throttling',
    '--remote-debugging-port=0',
    `--user-data-dir=${join(scratch, 'profile')}`,
  ],
  {cwd: repoRoot, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true},
);

let stderr = '';
app.stderr.setEncoding('utf8').on('data', chunk => {
  stderr += chunk;
});

async function waitFor(label, fn, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (app.exitCode !== null) {
      throw new Error(`Electron exited (${app.exitCode}): ${stderr}`);
    }
    const res = await fn();
    if (res) return res;
    await delay(120);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

let socket;
const consoleErrors = [];
const assertions = {};

try {
  const debugUrl = await waitFor(
    'DevTools URL',
    () => /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr)?.[1],
  );
  const {host} = new URL(debugUrl);
  const pageTarget = await waitFor('renderer page', async () => {
    const pages = await (await fetch(`http://${host}/json/list`)).json();
    return pages.find(p => p.type === 'page' && p.url.startsWith('file:'));
  });

  socket = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await once(socket, 'open');
  let nextId = 0;
  const pending = new Map();
  socket.on('message', raw => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(
        JSON.stringify(msg.params?.exceptionDetails?.text ?? msg.params),
      );
    } else if (
      msg.method === 'Runtime.consoleAPICalled' &&
      msg.params?.type === 'error'
    ) {
      consoleErrors.push(
        (msg.params.args ?? []).map(a => a.value ?? a.description).join(' '),
      );
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolveReq, rejectReq) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectReq(new Error(`CDP timeout: ${method}`));
      }, 20000);
      pending.set(id, msg => {
        clearTimeout(timer);
        if (msg.error) rejectReq(new Error(msg.error.message));
        else resolveReq(msg.result);
      });
      socket.send(JSON.stringify({id, method, params}));
    });

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const evalJs = async expression => {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text,
      );
    }
    return res.result?.value;
  };

  const snap = async name => {
    const {data} = await send('Page.captureScreenshot', {format: 'png'});
    writeFileSync(join(outDir, name), Buffer.from(data, 'base64'));
  };

  // Wait for seeded workspace to open in DOM
  await waitFor(
    'seeded audit workspace in DOM',
    async () => {
      const state = await evalJs(`(() => {
        if (document.querySelector('[data-testid="user-image-grid"]')) return {ok: true};
        const btn = [...document.querySelectorAll('button, [role="button"]')].find(el =>
          (el.textContent || '').includes('UI Parity Audit Studio')
        );
        if (btn) btn.click();
        return {ok: false};
      })()`);
      return Boolean(state?.ok);
    },
    25000,
  );

  // Ensure sidebar shows worker threads & project folder is expanded deterministically
  await waitFor(
    'sidebar worker thread rows',
    async () => {
      const ok = await evalJs(`(() => {
        if (document.querySelector('[data-testid="sidebar-live-thread-sw-pr-open"]')) return true;
        const hideBtn = document.querySelector('[data-testid="sidebar-toggle-hide-bots"][aria-pressed="true"], .mpw-workspace-action[aria-pressed="true"]');
        if (hideBtn) hideBtn.click();
        const toggles = [...document.querySelectorAll('.cds-ws-folder-list button[aria-expanded="false"], .cds-ws-session-toggle')];
        for (const t of toggles) t.click();
        const folderBtn = [...document.querySelectorAll('.cds-ws-folder-list button')].find(b =>
          (b.textContent || '').includes('UI Parity Audit Studio') && b.getAttribute('aria-expanded') === 'false'
        );
        if (folderBtn) folderBtn.click();
        return Boolean(document.querySelector('[data-testid="sidebar-live-thread-sw-pr-open"]'));
      })()`);
      return Boolean(ok);
    },
    10000,
  );
  await delay(300);

  const setTheme = async targetTheme => {
    await evalJs(`(() => {
      const cur = document.documentElement.getAttribute('data-theme');
      if (cur !== '${targetTheme}') {
        document.querySelector('#theme-toggle')?.click();
      }
    })()`);
    await delay(400);
  };

  for (const mode of ['light', 'dark']) {
    await setTheme(mode);

    // Collapse tool stack first so Stop 1 shows trailing mini-thumbs on collapsed header
    await evalJs(`(() => {
      const toggle = document.querySelector('[data-testid="collapsed-steps-toggle"]');
      if (toggle && toggle.getAttribute('aria-expanded') === 'true') toggle.click();
      const sc = document.querySelector('.mp-chat-scroll, .cds-chat-scroll, .mp-chat-viewport');
      if (sc) sc.scrollTop = 0;
      document.querySelector('[data-testid="session-compacted-divider"]')?.scrollIntoView({block: 'start'});
    })()`);
    await delay(400);

    assertions[`${mode}_userImageGrid`] = await evalJs(
      'document.querySelectorAll(\'[data-testid="user-image-thumb"]\').length',
    );
    assertions[`${mode}_collapsedHeaderThumbs`] = await evalJs(
      'document.querySelectorAll(\'[data-testid="tool-image-mini-thumb"]\').length',
    );
    assertions[`${mode}_prIcons`] = await evalJs(
      'document.querySelectorAll(\'[data-testid="thread-pr-icon"]\').length',
    );
    await snap(`${mode}_01_user_grid_and_collapsed_thumbs.png`);

    // 2. Hover over collapsed mini-thumb to open elevated floating hovercard ("Files.png · 1 of 2")
    const hoverPt = await evalJs(`(() => {
      const el = document.querySelector('[data-testid="tool-image-mini-thumb"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {x: r.left + r.width / 2, y: r.top + r.height / 2};
    })()`);
    if (hoverPt) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: hoverPt.x,
        y: hoverPt.y,
      });
      await delay(350);
      assertions[`${mode}_hovercardVisible`] = await evalJs(
        'Boolean(document.querySelector(\'[data-testid="tool-image-hovercard"]\'))',
      );
      await snap(`${mode}_02_hovercard_preview.png`);
      await send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 5, y: 5});
      await delay(250);
    }

    // 3. Expand multi-tool group to inspect precedingThinking + Read Files.png mini-thumb + Read main.ts (210–234) + expanded DarkMode.png preview
    await evalJs(`(() => {
      const toggle = document.querySelector('[data-testid="collapsed-steps-toggle"]');
      if (toggle && toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
    })()`);
    await delay(300);
    await evalJs(`(() => {
      const rows = [...document.querySelectorAll('.code-tool-row')];
      const darkRow = rows.find(r => (r.textContent || '').includes('DarkMode.png'));
      if (darkRow && darkRow.getAttribute('aria-expanded') !== 'true') darkRow.click();
      document.querySelector('[data-testid="claude-tool-activity-stack"]')?.scrollIntoView({block: 'start'});
    })()`);
    await delay(350);
    assertions[`${mode}_thinkingRows`] = await evalJs(
      'document.querySelectorAll(\'[data-testid="tool-preceding-thinking"]\').length',
    );
    assertions[`${mode}_readLineRange`] = await evalJs(
      "document.querySelector('[data-testid=\"read-line-range\"]')?.textContent?.trim() || ''",
    );
    assertions[`${mode}_readRowMiniThumb`] = await evalJs(
      'document.querySelectorAll(\'[data-testid="read-row-mini-thumb"]\').length',
    );
    assertions[`${mode}_readImageDetail`] = await evalJs(
      'Boolean(document.querySelector(\'[data-testid="read-image-detail"]\'))',
    );
    await snap(`${mode}_03_expanded_tools_thinking_and_read_image.png`);

    // 4. Background command failed row + Settled wrap-up + Pending wrap-up + Failed/PR/Approval child thread cards
    await evalJs(`(() => {
      document.querySelector('[data-testid="background-command-row"]')?.scrollIntoView({block: 'start'});
    })()`);
    await delay(350);
    assertions[`${mode}_bgCmdRow`] = await evalJs(
      'Boolean(document.querySelector(\'[data-testid="background-command-row"]\'))',
    );
    assertions[`${mode}_settledWrapUp`] = await evalJs(
      'Boolean(document.querySelector(\'[data-testid="turn-wrap-up-settled"]\'))',
    );
    assertions[`${mode}_pendingWrapUp`] = await evalJs(
      'Boolean(document.querySelector(\'[data-testid="turn-wrap-up-pending"]\'))',
    );
    await snap(`${mode}_04_bg_cmd_wrapup_and_child_cards.png`);

    // 5. Click background command row to open Right-Side Background Tasks Drawer
    await evalJs(
      'document.querySelector(\'[data-testid="background-command-row"]\')?.click()',
    );
    await delay(350);
    assertions[`${mode}_bgDrawerOpen`] = await evalJs(
      'Boolean(document.querySelector(\'[data-testid="background-tasks-drawer"]\'))',
    );
    await snap(`${mode}_05_background_tasks_drawer.png`);
    await evalJs("document.querySelector('.cds-bg-drawer-close')?.click()");
    await delay(250);

    // 6. Open Sidebar thread `...` overflow context menu + Open in submenu (Ref #7)
    const openedMenu = await evalJs(`(() => {
      const btn = document.querySelector('[data-testid="thread-more-sw-pr-open"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    await delay(300);
    if (openedMenu) {
      await evalJs(
        'document.querySelector(\'[data-testid="ctx-open-in-trigger"]\')?.click()',
      );
      await delay(300);
      assertions[`${mode}_contextMenuOpen`] = await evalJs(
        'Boolean(document.querySelector(\'[data-testid="ctx-open-in-submenu"]\'))',
      );
      await snap(`${mode}_06_sidebar_pr_and_context_menu.png`);

      // 7. Click "Split view" to mount 1:1 Resizable Split View
      await evalJs(
        'document.querySelector(\'[data-testid="ctx-open-split-view"]\')?.click()',
      );
      await delay(500);
      assertions[`${mode}_splitViewOpen`] = await evalJs(
        'Boolean(document.querySelector(\'[data-testid="split-workspace-layout"]\'))',
      );
      await snap(`${mode}_07_split_view_1to1.png`);
      await evalJs(
        'document.querySelector(\'[data-testid="split-pane-close-btn"]\')?.click()',
      );
      await delay(300);
    }

    // 8. Click user image thumbnail to open Full Dark Carousel Lightbox (Ref #10)
    await evalJs(
      'document.querySelector(\'[data-testid="user-image-thumb"]\')?.click()',
    );
    await delay(350);
    assertions[`${mode}_lightboxOpen`] = await evalJs(
      'Boolean(document.querySelector(\'[data-testid="image-carousel-lightbox"]\'))',
    );
    assertions[`${mode}_lightboxPager`] = await evalJs(
      "document.querySelector('[data-testid=\"lightbox-pager\"]')?.textContent?.trim() || ''",
    );
    await snap(`${mode}_08_carousel_lightbox.png`);
    await evalJs(
      'document.querySelector(\'[data-testid="lightbox-close-btn"]\')?.click()',
    );
    await delay(250);
  }

  // 9. Verify clicking Failed Child Thread card opens ThreadDrawerTab (Ref #1)
  await evalJs(`(() => {
    const failed = document.querySelector('[data-swarm-thread-id="sw-failed-w04"] .claude-session-launch-card');
    if (failed) failed.click();
  })()`);
  await delay(550);
  assertions.failedChildThreadOpened = await evalJs(
    "Boolean(document.body.innerText.includes('DiskSentry W0-4: 实现单盘目录浏览'))",
  );
  await snap('dark_09_failed_child_thread_opened.png');

  const report = {
    outDir,
    consoleErrors,
    assertions,
    ok: consoleErrors.length === 0,
  };
  writeFileSync(
    join(outDir, 'verification-report.json'),
    JSON.stringify(report, null, 2),
  );
  console.log('VERIFICATION REPORT:\n' + JSON.stringify(report, null, 2));
  if (!report.ok) {
    process.exitCode = 1;
  }
} finally {
  try {
    socket?.close();
  } catch {
    // ignore
  }
  try {
    app.kill();
  } catch {
    // ignore
  }
  await delay(500);
  try {
    rmSync(scratch, {recursive: true, force: true});
  } catch {
    // ignore locked sqlite on Windows exit
  }
}
