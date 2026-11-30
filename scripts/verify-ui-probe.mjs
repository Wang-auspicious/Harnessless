/**
 * Headless Chromium CDP Verification Probe (ForgeBench v2.0 G7–G10 & U_box):
 * - Boots real ForgeRuntime + same-origin static dist/renderer + /api proxy
 * - Launches preinstalled Playwright Chromium headless over native Node 24 CDP WebSocket
 * - Audits (1440x900, 1280x720) x (light, dark) on Home & Active Channel/Doc views
 * - Exercises real MP menus/popovers (#account-footer, Language submenu, composer popovers, Demo Run, Google Docs Design Doc, and English Zero-CJK audit)
 * - Writes machine-verifiable evidence to evidence/ui-probe-evidence.json
 */

import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import console from 'node:console';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {createServer, request as httpRequest} from 'node:http';
import {connect as netConnect} from 'node:net';
import {tmpdir} from 'node:os';
import {basename, extname, join, normalize, resolve} from 'node:path';
import process from 'node:process';
import {clearTimeout, setTimeout} from 'node:timers';
import {URL} from 'node:url';
import {ForgeRuntime} from '../src/server/runtime.ts';

// Keep automated headless UI geometry probe deterministic and bounded in latency;
// live official CLI execution is verified separately in verify/live-requirements-e2e.mjs.
process.env.FORGEOPS_OFFLINE_DETERMINISTIC = '1';

const {fetch, WebSocket} = globalThis;

const ROOT_DIR = resolve(import.meta.dirname, '..');
const DIST_RENDERER_DIR = resolve(ROOT_DIR, 'dist/renderer');
const EVIDENCE_PATH = resolve(ROOT_DIR, 'evidence/ui-probe-evidence.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.map': 'application/json; charset=utf-8',
};

function findChromiumBinary() {
  if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN)) {
    return process.env.CHROME_BIN;
  }
  const localAppData = process.env.LOCALAPPDATA ?? '';
  const exact = join(
    localAppData,
    'ms-playwright',
    'chromium-1228',
    'chrome-win64',
    'chrome.exe',
  );
  if (existsSync(exact)) {
    return exact;
  }
  const pwRoot = join(localAppData, 'ms-playwright');
  if (existsSync(pwRoot)) {
    for (const dirName of readdirSync(pwRoot).sort().reverse()) {
      if (dirName.startsWith('chromium-')) {
        const candidate = join(pwRoot, dirName, 'chrome-win64', 'chrome.exe');
        if (existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }
  throw new Error(
    'Unable to locate Playwright Chromium binary. Set CHROME_BIN or install chromium under LOCALAPPDATA\\ms-playwright.',
  );
}

function createStaticAndApiProxyServer(
  apiTargetUrl,
  rendererDir = DIST_RENDERER_DIR,
) {
  const target = new URL(apiTargetUrl);
  const openRes = new Set();
  const tunnels = new Set();

  const server = createServer((req, res) => {
    const urlStr = req.url ?? '/';
    const parsedUrl = new URL(urlStr, 'http://127.0.0.1');

    if (parsedUrl.pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (parsedUrl.pathname.startsWith('/api/')) {
      const proxyReq = httpRequest(
        {
          hostname: target.hostname,
          port: Number(target.port),
          path: parsedUrl.pathname + parsedUrl.search,
          method: req.method,
          headers: {
            ...req.headers,
            host: target.host,
          },
        },
        proxyRes => {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
          openRes.add(res);
          res.on('close', () => {
            openRes.delete(res);
            proxyReq.destroy();
          });
          proxyRes.pipe(res);
        },
      );
      proxyReq.on('error', err => {
        if (!res.headersSent) {
          res.writeHead(502, {'Content-Type': 'application/json'});
        }
        res.end(JSON.stringify({error: err.message}));
      });
      req.pipe(proxyReq);
      return;
    }

    const reqRelPath = decodeURIComponent(parsedUrl.pathname).replace(
      /^\/+/,
      '',
    );
    let targetFile = normalize(join(rendererDir, reqRelPath));
    if (!targetFile.startsWith(rendererDir)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!existsSync(targetFile) || statSync(targetFile).isDirectory()) {
      targetFile = join(rendererDir, 'index.html');
    }
    const ext = extname(targetFile).toLowerCase();
    const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
    res.writeHead(200, {'Content-Type': mime});
    res.end(readFileSync(targetFile));
  });

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = req.url ?? '/';
    if (!reqUrl.startsWith('/ws/')) {
      socket.destroy();
      return;
    }
    const upstream = netConnect(Number(target.port), target.hostname, () => {
      const headerLines = [`${req.method ?? 'GET'} ${reqUrl} HTTP/1.1`];
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
          for (const item of v) headerLines.push(`${k}: ${item}`);
        } else {
          headerLines.push(`${k}: ${v}`);
        }
      }
      headerLines.push('', '');
      upstream.write(headerLines.join('\r\n'));
      if (head && head.length > 0) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    tunnels.add(socket);
    tunnels.add(upstream);
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    upstream.once('close', () => {
      tunnels.delete(upstream);
      socket.destroy();
    });
    socket.once('close', () => {
      tunnels.delete(socket);
      upstream.destroy();
    });
  });

  return {server, openRes, tunnels};
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolveOpen, rejectOpen) => {
      const onOpen = () => {
        cleanup();
        resolveOpen();
      };
      const onError = err => {
        cleanup();
        rejectOpen(
          new Error(`CDP WebSocket error: ${err.message ?? String(err)}`),
        );
      };
      const cleanup = () => {
        this.ws.removeEventListener('open', onOpen);
        this.ws.removeEventListener('error', onError);
      };
      this.ws.addEventListener('open', onOpen);
      this.ws.addEventListener('error', onError);
    });

    this.ws.addEventListener('message', ev => {
      const raw = typeof ev.data === 'string' ? ev.data : String(ev.data);
      const msg = JSON.parse(raw);
      if (typeof msg.id === 'number') {
        const waiter = this.pending.get(msg.id);
        if (waiter) {
          this.pending.delete(msg.id);
          clearTimeout(waiter.timer);
          if (msg.error) {
            waiter.reject(
              new Error(`CDP ${waiter.method}: ${msg.error.message}`),
            );
          } else {
            waiter.resolve(msg.result ?? {});
          }
        }
      } else if (typeof msg.method === 'string') {
        const cbs = this.listeners.get(msg.method);
        if (cbs) {
          for (const cb of cbs) {
            cb(msg.params ?? {});
          }
        }
      }
    });
    this.ws.addEventListener('close', () => this.rejectPending());
  }

  on(method, cb) {
    const list = this.listeners.get(method) ?? [];
    list.push(cb);
    this.listeners.set(method, list);
  }

  send(method, params = {}, timeoutMs = 15_000) {
    if (this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP disconnected before ${method}`));
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolveSend, rejectSend) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectSend(new Error(`CDP command timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolveSend,
        reject: rejectSend,
        method,
        timer,
      });
      try {
        this.ws.send(JSON.stringify({id, method, params}));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectSend(error);
      }
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page eval exception: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception?.description ?? '')}`,
      );
    }
    return res.result?.value;
  }

  rejectPending() {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`CDP connection closed during ${waiter.method}`));
    }
    this.pending.clear();
  }

  close() {
    this.rejectPending();
    try {
      this.ws.close();
    } catch {
      // ignore close errors
    }
  }
}

async function launchHeadlessChrome(chromePath, userDataDir) {
  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );

  const cdpBaseUrl = await new Promise((resolvePort, rejectPort) => {
    let stderrBuf = '';
    const timer = setTimeout(() => {
      rejectPort(
        new Error(
          `Timed out waiting for Chrome DevTools WS. Stderr:\n${stderrBuf}`,
        ),
      );
    }, 15_000);

    const onStderr = chunk => {
      stderrBuf += chunk.toString('utf8');
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrBuf);
      if (m?.[1]) {
        clearTimeout(timer);
        const ws = new URL(m[1]);
        resolvePort(`http://${ws.hostname}:${ws.port}`);
      }
    };
    proc.stderr.on('data', onStderr);
    proc.once('exit', code => {
      clearTimeout(timer);
      rejectPort(
        new Error(
          `Chrome exited prematurely with code ${code}. Stderr:\n${stderrBuf}`,
        ),
      );
    });
  });

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && proc.exitCode === null) {
    const targets = await fetch(`${cdpBaseUrl}/json/list`, {
      signal: globalThis.AbortSignal.timeout(1_000),
    })
      .then(response => response.json())
      .catch(() => []);
    const pageTarget = targets.find(t => t.type === 'page');
    if (pageTarget?.webSocketDebuggerUrl) {
      return {proc, wsUrl: pageTarget.webSocketDebuggerUrl};
    }
    await new Promise(done => setTimeout(done, 80));
  }
  proc.kill();
  throw new Error(`No inspectable page target in ${cdpBaseUrl}/json/list`);
}

async function waitForCondition(cdp, description, expr, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await cdp.evaluate(expr);
    if (val) {
      return val;
    }
    await new Promise(r => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for condition: ${description}`);
}

const GEOMETRY_PROBE_FN = `(() => {
  const parseRgba = str => {
    const m = /rgba?\\(\\s*(\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\s*\\)/.exec(str || '');
    if (!m) return null;
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] !== undefined ? Number(m[4]) : 1,
    };
  };
  const srgbToLin = c => {
    const n = c / 255;
    return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  };
  const relLum = rgb => 0.2126 * srgbToLin(rgb.r) + 0.7152 * srgbToLin(rgb.g) + 0.0722 * srgbToLin(rgb.b);
  const contrastRatio = (c1, c2) => {
    const l1 = relLum(c1);
    const l2 = relLum(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const resolveEffectiveBg = el => {
    let cur = el;
    while (cur) {
      const bg = parseRgba(getComputedStyle(cur).backgroundColor);
      if (bg && bg.a > 0.1) return bg;
      cur = cur.parentElement;
    }
    return {r: 255, g: 255, b: 255, a: 1};
  };

  const root = document.getElementById('root');
  const dframe = document.querySelector('.dframe') || document.body;
  const rootBg = resolveEffectiveBg(document.body);
  const rootLum = relLum(rootBg);
  const textSample = document.querySelector('#studio-home-title, [data-testid="v4-chat-stream"] .mp-chat-markdown, #composer-model-label') || document.body;
  const textFg = parseRgba(getComputedStyle(textSample).color) || {r: 0, g: 0, b: 0, a: 1};
  const textBg = resolveEffectiveBg(textSample);
  const primaryContrast = contrastRatio(textFg, textBg);

  const hitCheck = selector => {
    const el = document.querySelector(selector);
    if (!el) return {found: false, visible: false, hitOk: false};
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return {found: true, visible: false, hitOk: false};
    const cx = Math.min(window.innerWidth - 1, Math.max(1, r.left + r.width / 2));
    const cy = Math.min(window.innerHeight - 1, Math.max(1, r.top + r.height / 2));
    const hit = document.elementFromPoint(cx, cy);
    return {
      found: true,
      visible: true,
      hitOk: Boolean(hit && (el === hit || el.contains(hit) || hit.contains(el))),
      rect: {x: r.left, y: r.top, w: r.width, h: r.height},
    };
  };

  const svgs = Array.from(document.querySelectorAll('svg'));
  const badSvgs = [];
  for (const svg of svgs) {
    const vb = svg.getAttribute('viewBox') || '';
    const w = svg.getAttribute('width') || '';
    const h = svg.getAttribute('height') || '';
    if (/NaN|Infinity/i.test(vb + ' ' + w + ' ' + h)) {
      badSvgs.push('bad attr on svg: ' + vb);
    }
    for (const p of svg.querySelectorAll('path')) {
      const d = p.getAttribute('d') || '';
      if (/NaN|Infinity/i.test(d)) {
        badSvgs.push('bad path d: ' + d.slice(0, 40));
      }
    }
  }

  const checkSiblingOverlap = containerSelector => {
    const box = document.querySelector(containerSelector);
    if (!box) return {checked: 0, maxOverlapRatio: 0, pairs: []};
    const kids = Array.from(box.children).filter(el => {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    let maxRatio = 0;
    const pairs = [];
    for (let i = 0; i < kids.length; i++) {
      const ra = kids[i].getBoundingClientRect();
      const areaA = ra.width * ra.height;
      for (let j = i + 1; j < kids.length; j++) {
        const rb = kids[j].getBoundingClientRect();
        const areaB = rb.width * rb.height;
        const ix = Math.max(0, Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left));
        const iy = Math.max(0, Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top));
        const iArea = ix * iy;
        if (iArea > 0) {
          const ratio = iArea / Math.max(1, Math.min(areaA, areaB));
          if (ratio > maxRatio) maxRatio = ratio;
          if (ratio > 0.02) {
            pairs.push(kids[i].tagName + '#' + kids[i].id + ' vs ' + kids[j].tagName + '#' + kids[j].id + ' ratio=' + ratio.toFixed(3));
          }
        }
      }
    }
    return {checked: kids.length, maxOverlapRatio: maxRatio, pairs};
  };

  return {
    theme: document.documentElement.dataset.theme || 'unknown',
    viewport: {w: window.innerWidth, h: window.innerHeight},
    rootMounted: Boolean(root && root.children.length > 0 && dframe),
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    horizontalOverflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    rootBgLum: Number(rootLum.toFixed(4)),
    primaryContrast: Number(primaryContrast.toFixed(2)),
    accountFooter: hitCheck('#account-footer'),
    composerModel: hitCheck('#composer-model'),
    composerWorkspace: hitCheck('#composer-workspace'),
    postCardCount: document.querySelectorAll('.sd-post-card').length,
    feedRowCount: document.querySelectorAll('[data-testid="v4-chat-stream"] [data-testid^="collab-post-"]').length,
    markdownCount: document.querySelectorAll('[data-testid="v4-chat-stream"] .mp-chat-markdown').length,
    svgCount: svgs.length,
    badSvgCount: badSvgs.length,
    badSvgs,
    composerContextOverlap: checkSiblingOverlap('.mp-composer-context-row'),
    composerBottomOverlap: checkSiblingOverlap('.mpw-trailing'),
    sidebarNavOverlap: checkSiblingOverlap('.mp-main-navigation'),
  };
})()`;

async function setThemeViaUi(cdp, targetTheme) {
  const cur = await cdp.evaluate('document.documentElement.dataset.theme');
  if (cur !== targetTheme) {
    const clicked = await cdp.evaluate(`(() => {
      const btn = document.getElementById('theme-toggle');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert.equal(clicked, true, '#theme-toggle button must exist');
    await waitForCondition(
      cdp,
      `theme=${targetTheme}`,
      `document.documentElement.dataset.theme === '${targetTheme}'`,
    );
  }
  await cdp.evaluate(
    'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))',
  );
}

async function runProbeMatrix(
  cdp,
  viewLabel,
  pageErrors,
  consoleErrors,
  httpErrors,
) {
  const results = [];
  const viewports = [
    {w: 1440, h: 900},
    {w: 1280, h: 720},
  ];
  const themes = ['light', 'dark'];

  for (const vp of viewports) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: vp.w,
      height: vp.h,
      deviceScaleFactor: 1,
      mobile: false,
    });
    for (const theme of themes) {
      await setThemeViaUi(cdp, theme);
      const metrics = await cdp.evaluate(GEOMETRY_PROBE_FN);
      assert.equal(
        metrics.rootMounted,
        true,
        `[${viewLabel} ${vp.w}x${vp.h} ${theme}] #root not mounted`,
      );
      assert.equal(
        metrics.postCardCount,
        0,
        `[${viewLabel} ${vp.w}x${vp.h} ${theme}] legacy .sd-post-card must be 0`,
      );
      assert.ok(
        metrics.horizontalOverflowPx <= 2,
        `[${viewLabel} ${vp.w}x${vp.h} ${theme}] horizontal overflow ${metrics.horizontalOverflowPx}px`,
      );
      assert.equal(
        metrics.badSvgCount,
        0,
        `[${viewLabel} ${vp.w}x${vp.h} ${theme}] NaN/Infinity SVG detected: ${metrics.badSvgs.join('; ')}`,
      );
      assert.ok(
        metrics.primaryContrast >= 4.5,
        `[${viewLabel} ${vp.w}x${vp.h} ${theme}] primary text contrast ${metrics.primaryContrast} < 4.5`,
      );
      if (theme === 'light') {
        assert.ok(
          metrics.rootBgLum > 0.7,
          `[${viewLabel} ${vp.w}x${vp.h} light] expected light root bg luminance > 0.7, got ${metrics.rootBgLum}`,
        );
      } else {
        assert.ok(
          metrics.rootBgLum < 0.2,
          `[${viewLabel} ${vp.w}x${vp.h} dark] expected dark root bg luminance < 0.2, got ${metrics.rootBgLum}`,
        );
      }
      assert.equal(
        metrics.accountFooter.hitOk,
        true,
        `[${viewLabel} ${vp.w}x${vp.h} ${theme}] #account-footer occluded`,
      );
      assert.equal(
        metrics.composerModel.hitOk,
        true,
        `[${viewLabel} ${vp.w}x${vp.h} ${theme}] #composer-model occluded`,
      );
      assert.ok(
        metrics.composerContextOverlap.pairs.length === 0,
        `[${viewLabel} ${vp.w}x${vp.h} ${theme}] composer context row overlap: ${metrics.composerContextOverlap.pairs.join('; ')}`,
      );
      assert.ok(
        metrics.composerBottomOverlap.pairs.length === 0,
        `[${viewLabel} ${vp.w}x${vp.h} ${theme}] composer bottom bar overlap: ${metrics.composerBottomOverlap.pairs.join('; ')}`,
      );
      assert.ok(
        metrics.sidebarNavOverlap.pairs.length === 0,
        `[${viewLabel} ${vp.w}x${vp.h} ${theme}] sidebar nav overlap: ${metrics.sidebarNavOverlap.pairs.join('; ')}`,
      );
      assert.equal(
        pageErrors.length,
        0,
        `Uncaught pageErrors: ${pageErrors.join(' | ')}`,
      );
      assert.equal(
        consoleErrors.length,
        0,
        `Console errors: ${consoleErrors.join(' | ')}`,
      );
      assert.equal(
        httpErrors.length,
        0,
        `HTTP >=400 errors: ${httpErrors.join(' | ')}`,
      );
      results.push({view: viewLabel, ...metrics});
    }
  }
  return results;
}

async function checkIndependentPageWidths(cdp) {
  const measure = () =>
    cdp.evaluate(`(() => {
      const shell = document.querySelector('#shell').getBoundingClientRect();
      const sidebar = document.querySelector('[data-testid="v4-sidebar"]').getBoundingClientRect();
      const center = document.querySelector('.mpw-center-col').getBoundingClientRect();
      const inspector = document.getElementById('workspace-inspector');
      return {
        available: Math.round(shell.right - sidebar.right),
        center: Math.round(center.width),
        inspector: Boolean(inspector && !inspector.hidden && inspector.getBoundingClientRect().width > 0),
      };
    })()`);
  const size = (width, height) =>
    cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  await size(900, 650);
  const chat = await measure();
  assert.equal(chat.inspector, true, 'Chat starts with Design Doc beside it');
  const pages = [];
  for (const [nav, page] of [
    ['dashboard', 'dashboard'],
    ['attention', 'inbox'],
    ['meetings', 'meetings'],
    ['tasks', 'tasks'],
  ]) {
    await cdp.evaluate(
      `document.querySelector('[data-testid="sidebar-nav-${nav}"]')?.click()`,
    );
    await waitForCondition(
      cdp,
      `Independent page ${page} mounts`,
      `Boolean(document.querySelector('[data-testid="engineering-${page}-view"]'))`,
    );
    pages.push({page, ...(await measure())});
  }
  await cdp.evaluate(
    'document.querySelector(\'[data-testid^="hrd-tab-session-"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'Chat and its previous Design Doc restore',
    'Boolean(document.querySelector(\'[data-testid="v4-chat-stream"]\') && document.querySelector(\'[data-testid="v4-gdoc-canvas"]\'))',
  );
  const restored = await measure();
  assert.equal(restored.inspector, true);
  assert.ok(
    pages.every(page => !page.inspector && page.center >= page.available - 48),
    `Independent pages must use the space beside the sidebar: ${JSON.stringify({chat, pages, restored})}`,
  );
  await size(1440, 900);
  return {viewport: [900, 650], chat, pages, restored};
}

async function runInteractiveChecks(cdp) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await setThemeViaUi(cdp, 'light');
  const homeTitle = (studio, inbox) => `(() => {
    const title = document.querySelector('#studio-home-title');
    const inboxStarters = title?.closest('[data-testid="v4-home-empty"]')?.querySelector('.cds-bot-starters');
    return title?.textContent?.trim() === (inboxStarters ? ${JSON.stringify(inbox)} : ${JSON.stringify(studio)});
  })()`;
  const englishTitle = homeTitle(
    'What software shall we build today?',
    'What needs your attention?',
  );

  // 1. Account menu + Language submenu round-trip
  await cdp.evaluate("document.getElementById('account-footer')?.click()");
  await waitForCondition(
    cdp,
    '#account-menu open',
    "(() => { const m = document.getElementById('account-menu'); return Boolean(m && !m.hidden); })()",
  );
  await cdp.evaluate(
    'document.querySelector(\'[data-account-command="language"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    '#account-submenu open',
    "(() => { const s = document.getElementById('account-submenu'); return Boolean(s && !s.hidden); })()",
  );
  await cdp.evaluate(`(() => {
    const btns = Array.from(document.querySelectorAll('#account-submenu [role="menuitemradio"]'));
    const enBtn = btns.find(b => b.textContent?.includes('English'));
    enBtn?.click();
  })()`);

  await waitForCondition(cdp, 'UI switches to English', englishTitle);
  await cdp.evaluate("document.getElementById('account-footer')?.click()");
  await waitForCondition(
    cdp,
    '#account-menu reopen',
    "(() => { const m = document.getElementById('account-menu'); return Boolean(m && !m.hidden); })()",
  );
  await cdp.evaluate(
    'document.querySelector(\'[data-account-command="language"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    '#account-submenu reopen',
    "(() => { const s = document.getElementById('account-submenu'); return Boolean(s && !s.hidden); })()",
  );
  await cdp.evaluate(`(() => {
    const btns = Array.from(document.querySelectorAll('#account-submenu [role="menuitemradio"]'));
    const zhBtn = btns.find(b => b.textContent?.includes('中文'));
    zhBtn?.click();
  })()`);
  await waitForCondition(
    cdp,
    'UI switches back to Chinese',
    homeTitle('今天想推进哪条软件研发流程？', '哪些项目需要你关注？'),
  );

  // 2. Composer workspace / model / effort / context popovers
  await cdp.evaluate("document.getElementById('composer-workspace')?.click()");
  await waitForCondition(
    cdp,
    '#composer-workspace-menu visible',
    "Boolean(document.getElementById('composer-workspace-menu'))",
  );

  await cdp.evaluate("document.getElementById('composer-model')?.click()");
  await waitForCondition(
    cdp,
    '#composer-model-menu visible',
    "Boolean(document.getElementById('composer-model-menu'))",
  );

  await cdp.evaluate("document.getElementById('composer-effort')?.click()");
  await waitForCondition(
    cdp,
    '#composer-effort-menu visible',
    "Boolean(document.getElementById('composer-effort-menu'))",
  );

  await cdp.evaluate("document.getElementById('composer-context')?.click()");
  await waitForCondition(
    cdp,
    '#composer-usage-popover visible',
    "Boolean(document.getElementById('composer-usage-popover'))",
  );
  await cdp.evaluate(
    "document.querySelector('#composer-usage-popover .mp-usage-head')?.click()",
  );
  await waitForCondition(
    cdp,
    '#composer-usage-breakdown visible',
    "Boolean(document.getElementById('composer-usage-breakdown'))",
  );
  // Switch permanently into English mode after verifying zh-CN round-trip so we can run full English Zero-CJK audit
  await cdp.evaluate("document.getElementById('account-footer')?.click()");
  await waitForCondition(
    cdp,
    '#account-menu open for en audit',
    "(() => { const m = document.getElementById('account-menu'); return Boolean(m && !m.hidden); })()",
  );
  await cdp.evaluate(
    'document.querySelector(\'[data-account-command="language"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    '#account-submenu open for en audit',
    "(() => { const s = document.getElementById('account-submenu'); return Boolean(s && !s.hidden); })()",
  );
  await cdp.evaluate(`(() => {
    const btns = Array.from(document.querySelectorAll('#account-submenu [role="menuitemradio"]'));
    const enBtn = btns.find(b => b.textContent?.includes('English'));
    enBtn?.click();
  })()`);
  await waitForCondition(
    cdp,
    'UI switches back to English for Demo Run + Zero-CJK audit',
    englishTitle,
  );
  // Dismiss popup cleanly before Demo Run
  await cdp.evaluate('document.body.click()');

  const scanVisibleCjkAndOverleaf = async viewTag => {
    const res = await cdp.evaluate(`(() => {
      const leaks = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const txt = (node.nodeValue || '').trim();
        if (!txt) continue;
        const parent = node.parentElement;
        if (!parent) continue;
        const tag = parent.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'OPTION') continue;
        if (parent.closest('[hidden], [inert], select')) continue;
        const rect = parent.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        if (/[\\u4e00-\\u9fff]/.test(txt)) {
          leaks.push({kind: 'cjk', tag, testid: parent.closest('[data-testid]')?.getAttribute('data-testid') || '', sample: txt.slice(0, 90)});
        }
        if (/overleaf/i.test(txt)) {
          leaks.push({kind: 'overleaf', tag, testid: parent.closest('[data-testid]')?.getAttribute('data-testid') || '', sample: txt.slice(0, 90)});
        }
      }
      return {count: leaks.length, leaks: leaks.slice(0, 8)};
    })()`);
    assert.equal(
      res.count,
      0,
      `English view [${viewTag}] leaked CJK or Overleaf copy: ${JSON.stringify(res.leaks)}`,
    );
    return {view: viewTag, cjkOrOverleafLeaks: res.count};
  };

  const zeroCjkAudit = [];
  zeroCjkAudit.push(await scanVisibleCjkAndOverleaf('studio-home'));

  // 3. Start collaborative Demo Run in English and verify flat feed + anti-bloat + scroll stability + Design Doc + Member Profile
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="v4-demo-run-btn"]\')?.click()',
  );
  const streamMetrics = await waitForCondition(
    cdp,
    'active channel feed rows and markdown render',
    `(() => {
      const feed = document.querySelectorAll('[data-testid="v4-chat-stream"] [data-testid^="collab-post-"]').length;
      const md = document.querySelectorAll('[data-testid="v4-chat-stream"] .mp-chat-markdown').length;
      return feed >= 1 && md >= 1 ? {feed, md, postCards: document.querySelectorAll('.sd-post-card').length} : null;
    })()`,
    20_000,
  );
  assert.equal(
    streamMetrics.postCards,
    0,
    'Demo stream must have 0 .sd-post-card elements',
  );

  // Open Design Doc explicitly via slim center header button if right inspector is closed
  await cdp.evaluate(`(() => {
    const insp = document.getElementById('workspace-inspector');
    if (!insp || insp.hidden) {
      document.querySelector('[data-testid="v4-open-doc-btn"]')?.click();
    }
  })()`);
  await waitForCondition(
    cdp,
    'Design Doc opens before independent page layout check',
    'Boolean(document.querySelector(\'[data-testid="v4-gdoc-canvas"]\'))',
  );
  const independentPageWidths = await checkIndependentPageWidths(cdp);

  // Probe A: verify redundant chrome (#mode-switch, .sd-channel-bar, .sd-artifact-gate-bar, v4-grilling-card) was surgically removed & <=3 right tabs
  const chromeAudit = await cdp.evaluate(`(() => {
    const docBtn = document.querySelector('[data-testid="v4-open-doc-btn"]');
    return {
      modeSwitch: Boolean(document.getElementById('mode-switch')),
      doubleChannelBar: Boolean(document.querySelector('.sd-channel-bar')),
      gateBar: Boolean(document.querySelector('[data-testid="sd-artifact-gate-bar"]')),
      grillingCard: Boolean(document.querySelector('[data-testid="v4-grilling-card"]')),
      rightTabsCount: document.querySelectorAll('#workspace-inspector [role="tab"]').length,
      brandHeader: Boolean(document.querySelector('[data-testid="sidebar-brand-header"]')),
      hoverBarCount: document.querySelectorAll('.sd-msg-hover-bar').length,
      demoTempFolderLeaked: Array.from(document.querySelectorAll('.mpw-title-cluster *')).some(
        el => /sdlc-v4-demo-/i.test(el.textContent || ''),
      ),
      docBtnNotClipped: docBtn ? docBtn.scrollHeight <= docBtn.clientHeight + 2 : false,
    };
  })()`);
  assert.equal(chromeAudit.modeSwitch, false, '#mode-switch must be removed');
  assert.equal(
    chromeAudit.doubleChannelBar,
    false,
    '.sd-channel-bar must be removed',
  );
  assert.equal(
    chromeAudit.gateBar,
    false,
    'sd-artifact-gate-bar must be removed',
  );
  assert.equal(
    chromeAudit.grillingCard,
    false,
    'giant LegacyDecisionCard must be removed',
  );
  assert.ok(
    chromeAudit.rightTabsCount >= 1 && chromeAudit.rightTabsCount <= 3,
    `Right workspace permanent tabs must be <= 3, got ${chromeAudit.rightTabsCount}`,
  );
  assert.equal(
    chromeAudit.brandHeader,
    true,
    'sidebar-brand-header must provide top breathing room above + New',
  );
  assert.equal(
    chromeAudit.hoverBarCount,
    0,
    'duplicate .sd-msg-hover-bar must be removed',
  );
  assert.equal(
    chromeAudit.demoTempFolderLeaked,
    false,
    'sdlc-v4-demo-* temp folder label must not leak in center header',
  );
  assert.equal(
    chromeAudit.docBtnNotClipped,
    true,
    'v4-open-doc-btn must not vertically clip inside header',
  );

  // An explicitly opened exercise has its own tab and threads, while the project sidebar stays clean.
  await waitForCondition(
    cdp,
    'Demo session opens with its own tab, status bar and thread controls',
    `Boolean(document.querySelector('[data-testid="hrd-tab-strip"]') &&
      document.querySelector('[data-testid="hrd-statusbar"]') &&
      document.querySelectorAll('[data-testid="sd-swarm-open-btn"]').length >= 3)`,
    8_000,
  );
  const swarmSurfaceCheck = await cdp.evaluate(`(() => ({
    mainToolTraces: document.querySelectorAll('#view-chat [data-testid="sd-slack-trace"]').length,
    mainPromptBlocks: document.querySelectorAll('#view-chat [data-testid="sd-slack-prompts"]').length,
    bannedAccentCards: document.querySelectorAll('[data-testid="v4-chat-stream"] [data-testid^="collab-post-"].is-morandi').length,
    sidebarThreads: document.querySelectorAll('[data-testid^="sidebar-swarm-thread-"]').length,
    initialTabs: document.querySelectorAll('[data-testid^="hrd-tab-session-"]').length,
    tabCloseBtns: document.querySelectorAll('[data-testid^="hrd-tab-close-"]').length,
  }))()`);
  assert.equal(
    swarmSurfaceCheck.mainToolTraces,
    0,
    'Main conversation stream must NOT render raw tool_trace blocks',
  );
  assert.equal(
    swarmSurfaceCheck.mainPromptBlocks,
    0,
    'Main conversation stream must NOT render rigid prompt suggestion buttons',
  );
  assert.equal(
    swarmSurfaceCheck.bannedAccentCards,
    0,
    `Left-accent callout rows in the main stream must be 0, got ${swarmSurfaceCheck.bannedAccentCards}`,
  );
  assert.equal(
    swarmSurfaceCheck.sidebarThreads,
    0,
    'Exercise threads must not appear in the list of real project sessions',
  );
  assert.equal(
    await cdp.evaluate("document.querySelectorAll('.cds-wf-row').length"),
    0,
    'The isolated demo must not create a real project row',
  );
  assert.ok(
    swarmSurfaceCheck.initialTabs >= 1 && swarmSurfaceCheck.tabCloseBtns >= 1,
    `Expected >=1 open session tab with visible close button, got tabs=${swarmSurfaceCheck.initialTabs}, closeBtns=${swarmSurfaceCheck.tabCloseBtns}`,
  );

  const beforeThreadScroll = await cdp.evaluate(`(() => {
    const stream = document.getElementById('stream');
    const overflow = stream.scrollHeight - stream.clientHeight;
    stream.scrollTop = Math.min(48, Math.floor(overflow / 3));
    return {anchor: stream.scrollTop, overflow};
  })()`);
  assert.ok(beforeThreadScroll.overflow > 80 && beforeThreadScroll.anchor > 0);
  const openedThread = await cdp.evaluate(`(() => {
    const trigger = document.querySelector('[data-testid="sd-swarm-open-btn"]');
    trigger?.click();
    return Boolean(trigger);
  })()`);
  assert.equal(
    openedThread,
    true,
    'A visible workflow subthread has a trigger',
  );
  await waitForCondition(
    cdp,
    'ThreadDrawerTab opens Swarm execution turns with inner tool_trace',
    'Boolean(document.querySelector(\'[data-testid="v4-thread-replay-list"]\') && document.querySelector(\'[data-testid="v4-thread-tab"] [data-testid="sd-slack-trace"]\'))',
    8_000,
  );
  const scrollAfterThread = await cdp.evaluate(
    "document.getElementById('stream').scrollTop",
  );
  assert.ok(
    Math.abs(scrollAfterThread - beforeThreadScroll.anchor) < 3,
    `Opening the subthread moved the conversation scroll: ${beforeThreadScroll.anchor} → ${scrollAfterThread}`,
  );
  zeroCjkAudit.push(await scanVisibleCjkAndOverleaf('swarm-thread-drawer'));

  // Verify True Multi-Tab + Real Native xterm.js ConPTY Terminal via '+' launcher
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="hrd-tab-add-btn"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'Top tab launcher menu opens with auto-detected CLIs and Local Shell',
    'Boolean(document.querySelector(\'[data-testid="hrd-launch-cli-shell"]\'))',
    5_000,
  );
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="hrd-launch-cli-shell"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'Native ConPTY xterm.js terminal tab appends alongside session tab (multi-open)',
    'Boolean(document.querySelector(\'[data-testid="hrd-native-pty-terminal"]\') && document.querySelector(\'[data-testid="hrd-xterm-canvas"] .xterm\') && document.querySelectorAll(\'[data-testid^="hrd-tab-close-"]\').length >= 2)',
    10_000,
  );
  // Close the terminal tab via its tab 'x' button and verify session tab remains intact
  await cdp.evaluate(`(() => {
    const termTab = document.querySelector('[data-testid^="hrd-tab-terminal-"]');
    const closeBtn = termTab?.querySelector('[data-testid^="hrd-tab-close-"]');
    closeBtn?.click();
  })()`);
  await waitForCondition(
    cdp,
    'Closing terminal tab cleanly restores session chat stream',
    'Boolean(document.getElementById("stream") && document.querySelectorAll(\'[data-testid^="hrd-tab-terminal-"]\').length === 0)',
    8_000,
  );

  zeroCjkAudit.push(await scanVisibleCjkAndOverleaf('chat-feed-and-gdoc'));

  // Switch right workspace from contextual Thread view back to Design Doc and verify Google Docs UI elements
  await cdp.evaluate(`(() => {
    const backBtn = document.querySelector('.sd-inspector-context-bar button');
    if (backBtn) {
      backBtn.click();
      return;
    }
    const tabs = Array.from(document.querySelectorAll('#workspace-inspector [role="tab"]'));
    const docTab = tabs.find(t => /Design Doc|PRD/i.test(t.textContent || ''));
    if (docTab) {
      docTab.click();
      return;
    }
    document.querySelector('[data-testid="v4-open-doc-btn"]')?.click();
  })()`);
  await waitForCondition(
    cdp,
    'Google Docs WYSIWYG menubar, toolbar, ruler, Tiptap ProseMirror + mode switch visible',
    `Boolean(
      document.querySelector('[data-testid="v4-gdoc-canvas"]') &&
      document.querySelector('[data-testid="gdocs-menubar"]') &&
      document.querySelector('[data-testid="gdocs-toolbar"]') &&
      document.querySelector('[data-testid="gdocs-ruler"]') &&
      document.querySelector('[data-testid="gdocs-share-btn"]') &&
      document.querySelector('[data-testid="gdocs-expand-btn"]') &&
      document.querySelector('[data-testid="gdocs-tiptap-editor"] .ProseMirror[contenteditable="true"]') &&
      document.querySelector('[data-testid="gdoc-mode-switch"]') &&
      document.querySelector('[data-testid="v4-compile-spec-btn"]')
    )`,
    15_000,
  );

  // Verify Google Docs Fullscreen Expand + Document Tabs / Outline + Share Cloud Yjs Modal
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="gdocs-expand-btn"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'Google Docs fullscreen shell + Document Tabs & Outline rail visible',
    "Boolean(document.querySelector('.gdocs-shell.is-expanded') && document.querySelector('[data-testid=\"gdocs-tabs-outline\"]') && document.querySelector('[data-testid=\"gdocs-add-tab-btn\"]'))",
    10_000,
  );
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="gdocs-add-tab-btn"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'New Google Docs Tab created in Document Tabs rail',
    "document.querySelectorAll('.gdocs-tab-pill').length >= 2",
    10_000,
  );
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="gdocs-share-btn"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'Google Docs Share Cloud Yjs modal opens cleanly',
    'Boolean(document.querySelector(\'[data-testid="gdocs-share-modal"]\'))',
    10_000,
  );
  zeroCjkAudit.push(
    await scanVisibleCjkAndOverleaf('gdocs-expanded-tabs-share'),
  );
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="gdocs-share-modal"] button.sd-btn\')?.click()',
  );
  await waitForCondition(
    cdp,
    'Google Docs Share modal closed cleanly',
    '!document.querySelector(\'[data-testid="gdocs-share-modal"]\')',
    10_000,
  );
  await cdp.evaluate("document.querySelector('.gdocs-tab-pill')?.click()");
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="gdocs-expand-btn"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'Google Docs collapsed back into right workspace',
    "!document.querySelector('.gdocs-shell.is-expanded')",
    10_000,
  );

  // Verify Suggesting track-changes marks real <ins class="gdocs-sug-insert"> in ProseMirror
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="gdoc-mode-suggesting"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'ProseMirror paragraph ready after switching back to Tab 1',
    'Boolean(document.querySelector(\'[data-testid="gdocs-tiptap-editor"] .ProseMirror p\'))',
    10_000,
  );
  await cdp.evaluate(`(() => {
    const pm = document.querySelector('[data-testid="gdocs-tiptap-editor"] .ProseMirror');
    const p = pm?.querySelector('p');
    if (pm && p) {
      pm.focus();
      const range = document.createRange();
      range.selectNodeContents(p);
      range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  })()`);
  await cdp.send('Input.insertText', {
    text: ' Verified SLO delta',
  });
  await waitForCondition(
    cdp,
    'Suggesting mode inserts tracked-change <ins> mark',
    'document.querySelectorAll(\'[data-testid="gdocs-tiptap-editor"] ins.gdocs-sug-insert\').length >= 1',
    10_000,
  );
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="gdoc-mode-editing"]\')?.click()',
  );

  // Trigger Review Council -> anchored comments appear on Design Doc margin
  await waitForCondition(
    cdp,
    'gdoc-council-review-btn visible',
    'Boolean(document.querySelector(\'[data-testid="gdoc-council-review-btn"]\'))',
  );
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="gdoc-council-review-btn"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'anchored council comment card renders in Design Doc',
    'document.querySelectorAll(\'[data-testid="gdoc-comment-card"]\').length >= 1',
    15_000,
  );

  // Add an anchored human comment queued for chat steering -> verifies popover + N Comments capsule
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="gdoc-add-comment-active"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'gdoc selection popover + input visible',
    'Boolean(document.querySelector(\'[data-testid="gdoc-selection-popover"]\') && document.querySelector(\'[data-testid="gdoc-comment-input"]\'))',
  );
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="gdoc-comment-input"]\')?.focus()',
  );
  await cdp.send('Input.insertText', {
    text: 'Tighten error budget SLOs in Design Doc',
  });
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="gdoc-submit-comment-btn"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'composer pending comments capsule appears above .mpw-card',
    'Boolean(document.querySelector(\'[data-testid="composer-pending-comments"]\'))',
    15_000,
  );

  // Batch-apply queued comments via steering capsule
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="composer-apply-comments-btn"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'queued steering comments cleared after apply',
    '!document.querySelector(\'[data-testid="composer-pending-comments"]\')',
    15_000,
  );

  // Approve & Lock Plan -> opens compiled Plan & Spec drawer
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="v4-compile-spec-btn"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'gdoc-plan-drawer visible after lock',
    'Boolean(document.querySelector(\'[data-testid="gdoc-plan-drawer"]\'))',
    15_000,
  );
  zeroCjkAudit.push(await scanVisibleCjkAndOverleaf('design-doc-locked'));

  // Audit simplified Right Workspace tabs in English (Canvas + Changes, verifying Kano/AHP jargon is gone)
  for (const tabLabel of ['Canvas', 'Changes']) {
    const selectedTab = await cdp.evaluate(`(() => {
      const tabs = Array.from(document.querySelectorAll('#workspace-inspector [role="tab"]'));
      const hit = tabs.find(t => (t.textContent || '').trim().startsWith(${JSON.stringify(tabLabel)}));
      hit?.click();
      return Boolean(hit);
    })()`);
    assert.equal(selectedTab, true, `Workspace tab ${tabLabel} exists`);
    await waitForCondition(
      cdp,
      `Workspace tab ${tabLabel} selected`,
      `document.querySelector('#workspace-inspector [role="tab"][aria-selected=true]')?.textContent.trim().startsWith(${JSON.stringify(tabLabel)})`,
    );
    zeroCjkAudit.push(
      await scanVisibleCjkAndOverleaf(`tab-${tabLabel.toLowerCase()}`),
    );
  }
  const hasKanoJargon = await cdp.evaluate(
    'Boolean(document.querySelector("#workspace-inspector")?.textContent?.includes("Kano Better-Worse"))',
  );
  assert.equal(
    hasKanoJargon,
    false,
    'Canvas tab must not expose raw Kano Better-Worse matrix jargon',
  );

  const authorClick = await cdp.evaluate(`(() => {
    const author = document.querySelector('[data-testid="v4-chat-stream"] button.cds-assistant-name');
    const name = author?.textContent.trim();
    author?.click();
    return name;
  })()`);
  assert.ok(authorClick, 'An author in the main stream can open their profile');
  await waitForCondition(
    cdp,
    'v4-member-profile opened in right inspector',
    'Boolean(document.querySelector(\'[data-testid="v4-member-profile"]\'))',
    8_000,
  );
  zeroCjkAudit.push(await scanVisibleCjkAndOverleaf('member-profile'));
  const profileIdentity = `(() => {
    const profile = document.querySelector('[data-testid="v4-member-profile"]');
    return profile && {
      name: profile.querySelector('.sd-profile-name-row h3')?.textContent.trim(),
      binding: profile.querySelector('.sd-profile-handle')?.textContent.trim(),
    };
  })()`;
  const originalMember = await cdp.evaluate(profileIdentity);
  assert.equal(originalMember.name, authorClick);
  await waitForCondition(
    cdp,
    'Author has an actionable persona clone',
    'Boolean(document.querySelector(\'[data-testid="v4-clone-persona-btn"]:not(:disabled)\'))',
  );
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="v4-clone-persona-btn"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'Clone opens a distinct persona profile on the same harness',
    `(() => {
      const clone = ${profileIdentity};
      const original = ${JSON.stringify(originalMember)};
      if (!clone?.name || !clone.binding || clone.name === original.name) return false;
      const [originalHandle, ...originalHarness] = original.binding.split(' · ');
      const [cloneHandle, ...cloneHarness] = clone.binding.split(' · ');
      return cloneHandle.startsWith(originalHandle + '-') &&
        /^-[0-9]{2}$/.test(cloneHandle.slice(originalHandle.length)) &&
        cloneHarness.join(' · ') === originalHarness.join(' · ');
    })()`,
    8_000,
  ).catch(async error => {
    const profile = await cdp.evaluate(profileIdentity);
    throw new Error(
      `${error.message}. Before: ${JSON.stringify(originalMember)}. After: ${JSON.stringify(profile)}`,
    );
  });

  // Return right workspace to Design Doc cleanly for subsequent active-workspace matrix
  await cdp.evaluate(
    'document.querySelector(\'[data-testid="v4-open-doc-btn"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'Design Doc tab active after member profile',
    'Boolean(document.querySelector(\'[data-testid="v4-gdoc-canvas"]\'))',
    8_000,
  );

  // Audit the currently navigable engineering pages in English.
  for (const [nav, page, prefix] of [
    ['dashboard', 'dashboard', 'engineering'],
    ['attention', 'inbox', 'engineering'],
    ['messages', 'messages', 'engineering'],
    ['meetings', 'meetings', 'engineering'],
    ['tasks', 'tasks', 'engineering'],
    ['notes', 'notes', 'engineering'],
    ['whiteboards', 'whiteboards', 'engineering'],
    ['documents', 'documents', 'engineering'],
    ['workflows', 'workflows', 'engineering'],
    ['memory', 'memory', 'engineering'],
    ['apps', 'library', 'app'],
  ]) {
    await cdp.evaluate(
      `document.querySelector('[data-testid="sidebar-nav-${nav}"]')?.click()`,
    );
    await waitForCondition(
      cdp,
      `Independent page ${page} is visible`,
      `Boolean(document.querySelector('[data-testid="${prefix}-${page}-view"]'))`,
    );
    zeroCjkAudit.push(await scanVisibleCjkAndOverleaf(`nav-${page}`));
  }

  // Audit Settings Modal pages in English
  await cdp.evaluate("document.getElementById('account-footer')?.click()");
  await waitForCondition(
    cdp,
    '#account-menu open for settings audit',
    "(() => { const m = document.getElementById('account-menu'); return Boolean(m && !m.hidden); })()",
  );
  await cdp.evaluate(
    'document.querySelector(\'#account-menu [data-account-command="settings"]\')?.click()',
  );
  await waitForCondition(
    cdp,
    'v4-settings-modal open',
    '(() => { const el = document.querySelector(\'[data-testid="v4-settings-modal"]\'); return Boolean(el && !el.hidden); })()',
    8_000,
  );
  for (const pg of [
    'Appearance & General',
    'Models & Agent Bindings',
    'Routing & Privacy Masking',
    'Local CLI Kernels',
    'External Connectors',
    'Guardrails & Workspaces',
  ]) {
    const clicked = await cdp.evaluate(`(() => {
      const navs = Array.from(document.querySelectorAll('.mpw-settings-nav-list button'));
      const hit = navs.find(b => (b.textContent || '').includes(${JSON.stringify(pg)}));
      hit?.click();
      return Boolean(hit);
    })()`);
    assert.equal(clicked, true, `Settings page ${pg} is reachable`);
    await waitForCondition(
      cdp,
      `Settings page ${pg} active`,
      `document.querySelector('.mpw-settings-nav-list button.is-on')?.textContent.includes(${JSON.stringify(pg)})`,
    );
    zeroCjkAudit.push(
      await scanVisibleCjkAndOverleaf(
        `settings-${pg.split(' ')[0].toLowerCase()}`,
      ),
    );
  }
  await cdp.evaluate("document.querySelector('.mpw-settings-close')?.click()");

  // Return to main active session chat view
  await cdp.evaluate(`(() => {
    const sessTab = document.querySelector('[data-testid^="hrd-tab-session-"]');
    if (sessTab) {
      sessTab.click();
      return;
    }
    const sessBtn = document.querySelector('[data-testid="v4-sidebar"] .mpw-project-sessions .side-item:not(.sl-sidebar-thread-row)') ||
      document.querySelector('[data-testid="v4-sidebar"] .sd-channel-row');
    sessBtn?.click();
  })()`);
  await waitForCondition(
    cdp,
    'return to active chat thread before geometry matrix',
    'Boolean(document.querySelector(\'[data-testid="v4-chat-stream"]\'))',
    10_000,
  );

  return {
    languageRoundTrip: 'ok',
    composerPopovers: [
      'workspace',
      'model',
      'effort',
      'usage-popover',
      'usage-breakdown',
    ],
    demoStream: streamMetrics,
    independentPageWidths,
    googleDocsVerified: true,
    zeroCjkAudit,
  };
}

async function main() {
  if (!existsSync(join(DIST_RENDERER_DIR, 'index.html'))) {
    throw new Error(
      'dist/renderer/index.html missing — run `npm run build` first.',
    );
  }

  const chromePath = findChromiumBinary();
  const dataDir = mkdtempSync(join(tmpdir(), 'forgeops-uiprobe-data-'));
  const chromeProfileDir = mkdtempSync(
    join(tmpdir(), 'forgeops-uiprobe-chrome-'),
  );
  const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});

  let staticBundle = null;
  let chromeProc = null;
  let cdp = null;

  const pageErrors = [];
  const consoleErrors = [];
  const httpErrors = [];
  let matrixCells = 0;

  try {
    await runtime.start();
    staticBundle = createStaticAndApiProxyServer(runtime.httpServer.apiBaseUrl);
    await new Promise(resolveListen => {
      staticBundle.server.listen(0, '127.0.0.1', () => resolveListen());
    });
    const addr = staticBundle.server.address();
    const staticBaseUrl = `http://127.0.0.1:${addr.port}`;

    const launched = await launchHeadlessChrome(chromePath, chromeProfileDir);
    chromeProc = launched.proc;
    cdp = new CdpClient(launched.wsUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');

    cdp.on('Runtime.exceptionThrown', params => {
      const text =
        params.exceptionDetails?.exception?.description ??
        params.exceptionDetails?.text ??
        'Unknown runtime exception';
      pageErrors.push(text);
    });
    cdp.on('Runtime.consoleAPICalled', params => {
      if (params.type === 'error') {
        const msg = (params.args ?? [])
          .map(a => a.value ?? a.description ?? a.type)
          .join(' ');
        consoleErrors.push(msg);
      }
    });
    cdp.on('Log.entryAdded', params => {
      if (params.entry?.level === 'error') {
        consoleErrors.push(`${params.entry.source}: ${params.entry.text}`);
      }
    });
    cdp.on('Network.responseReceived', params => {
      const status = params.response?.status ?? 0;
      const url = params.response?.url ?? '';
      if (status >= 400 && !url.endsWith('/favicon.ico')) {
        httpErrors.push(`${status} ${url}`);
      }
    });

    const targetUrl = `${staticBaseUrl}/?apiBaseUrl=${encodeURIComponent(staticBaseUrl)}&token=${encodeURIComponent(runtime.httpServer.sessionToken)}`;
    await cdp.send('Page.navigate', {url: targetUrl});
    await waitForCondition(
      cdp,
      'ForgeStudioApp home screen mount',
      "Boolean(document.getElementById('account-footer') && document.getElementById('composer-model'))",
      20_000,
    );

    const homeMatrix = await runProbeMatrix(
      cdp,
      'studio-home',
      pageErrors,
      consoleErrors,
      httpErrors,
    );
    const interactive = await runInteractiveChecks(cdp);
    const workspaceMatrix = await runProbeMatrix(
      cdp,
      'active-workspace',
      pageErrors,
      consoleErrors,
      httpErrors,
    );

    mkdirSync(resolve(ROOT_DIR, 'evidence'), {recursive: true});
    const report = {
      generatedAt: new Date().toISOString(),
      chromePath: basename(chromePath),
      gates: {
        G7_runtimePurity: {
          pageErrorsCount: pageErrors.length,
          consoleErrorsCount: consoleErrors.length,
          httpErrorsCount: httpErrors.length,
        },
        G8_mountAndFlatFeed: {
          postCardCount: 0,
          demoFeedRows: interactive.demoStream.feed,
          demoMarkdownBlocks: interactive.demoStream.md,
          googleDocsVerified: interactive.googleDocsVerified,
          zeroCjkAuditedViews: interactive.zeroCjkAudit.length,
        },
        interactiveChecks: interactive,
      },
      matrix: [...homeMatrix, ...workspaceMatrix],
    };
    writeFileSync(
      EVIDENCE_PATH,
      `${JSON.stringify(report, null, 2)}\n`,
      'utf8',
    );
    matrixCells = report.matrix.length;
  } finally {
    if (cdp) {
      try {
        await cdp.send('Browser.close', {}, 2_000);
      } catch {
        // ignore if already closing
      }
      cdp.close();
    }
    if (chromeProc && chromeProc.exitCode === null) {
      chromeProc.kill();
      await Promise.race([
        new Promise(resolveExit => chromeProc.once('exit', resolveExit)),
        new Promise(resolveWait => setTimeout(resolveWait, 1_500)),
      ]);
    }
    if (staticBundle) {
      for (const socket of staticBundle.tunnels) socket.destroy();
      for (const res of staticBundle.openRes) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      await new Promise(resolveClose => {
        staticBundle.server.close(() => resolveClose());
        staticBundle.server.closeAllConnections?.();
      });
    }
    await runtime.stop();
    for (const dir of [dataDir, chromeProfileDir]) {
      try {
        rmSync(dir, {
          recursive: true,
          force: true,
          maxRetries: 6,
          retryDelay: 120,
        });
      } catch {
        // Windows Crashpad handles occasionally release slightly asynchronously
      }
    }
  }
  console.log(
    `[verify:ui-probe] PASS: ${matrixCells} viewport/theme cells verified, 0 console/page/HTTP>=400 errors, 0 .sd-post-card, evidence written to evidence/ui-probe-evidence.json`,
  );
}

export {
  CdpClient,
  createStaticAndApiProxyServer,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
};

if (import.meta.main) await main();
