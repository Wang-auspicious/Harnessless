// Drives the isolated Electron over CDP: pins the viewport, reads the sidebar's Bots and
// Projects sections, collects console errors and captures screenshots.
// Usage: node tests/visual/sidebar-orca-parity.visual.mjs [cdpPort] [outDir]
import {mkdirSync, writeFileSync} from 'node:fs';
import process from 'node:process';
import {setTimeout as delay} from 'node:timers/promises';
import {createRequire} from 'node:module';
import {Buffer} from 'node:buffer';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const fetchJson = async url => {
  const response = await globalThis.fetch(url);
  return response.json();
};

const CDP_PORT = process.argv[2] ?? '9223';
const OUT_DIR = process.argv[3] ?? 'D:/tmp-harnessless-iso/shots';

const pages = await fetchJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
const page = pages.find(p => p.type === 'page' && !/devtools/i.test(p.url));
if (!page)
  throw new Error('no page target: ' + JSON.stringify(pages.map(p => p.url)));
globalThis.console.log('page:', page.title, page.url.slice(0, 60));

const ws = new WebSocket(page.webSocketDebuggerUrl, {
  maxPayload: 64 * 1024 * 1024,
});
await new Promise((resolve, reject) => {
  ws.on('open', resolve);
  ws.on('error', reject);
});
let seq = 0;
const pending = new Map();
const consoleErrors = [];
ws.on('message', raw => {
  const msg = JSON.parse(raw);
  if (msg.id && pending.has(msg.id)) {
    const {resolve, reject} = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) {
      reject(new Error(JSON.stringify(msg.error)));
    } else {
      resolve(msg.result);
    }
  } else if (
    msg.method === 'Runtime.consoleAPICalled' &&
    ['error', 'warning'].includes(msg.params.type)
  ) {
    const text = msg.params.args
      .map(a => a.value ?? a.description ?? '')
      .join(' ');
    if (text && !/DevTools/i.test(text)) {
      consoleErrors.push(`[${msg.params.type}] ${text.slice(0, 300)}`);
    }
  } else if (msg.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(
      '[exception] ' +
        JSON.stringify(msg.params.exceptionDetails).slice(0, 300),
    );
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, {resolve, reject});
    ws.send(JSON.stringify({id, method, params}));
  });
const evalJs = async expression => {
  const res = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(
      'page eval failed: ' + JSON.stringify(res.exceptionDetails).slice(0, 400),
    );
  }
  return res.result.value;
};

mkdirSync(OUT_DIR, {recursive: true});
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: 1440,
  height: 900,
  deviceScaleFactor: 1,
  mobile: false,
});
await delay(4000);

const snapshot = await evalJs(`(() => {
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const sidebar = q('[data-testid="v4-sidebar"]');
  const bots = q('[data-testid="sidebar-bots-section"]');
  const foldBtns = qa('[data-testid^="sidebar-bot-fold-"]');
  const botRows = qa('[data-testid^="sidebar-bot-row-"]');
  const workerRows = qa('[data-testid^="sidebar-bot-worker-"]');
  const projects = qa('[data-testid^="sidebar-workspace-group-"]');
  const chevrons = qa('.cds-fold-chevron');
  const specFolder = q('[data-testid="sidebar-spec-review-folder"]');
  const caretRightInNav = qa('#studio-sidebar .cds-icon').filter(el => {
    const g = el.getAttribute('data-glyph');
    return g && g.codePointAt(0) === 0xe02a;
  }).length;
  return {
    hasSidebar: Boolean(sidebar),
    hasBots: Boolean(bots),
    botRowCount: botRows.length,
    foldBtnCount: foldBtns.length,
    workerRowCount: workerRows.length,
    projectCount: projects.length,
    projectNames: projects.map(p => p.querySelector('.cds-ws-folder-name')?.textContent ?? '').slice(0, 6),
    chevronCount: chevrons.length,
    chevronCollapsedTransform: chevrons[0] ? getComputedStyle(chevrons[0]).transform : null,
    specFolderPresent: Boolean(specFolder),
    caretRightGlyphCountInSidebar: caretRightInNav,
  };
})()`);
globalThis.console.log('SNAPSHOT:', JSON.stringify(snapshot, null, 2));

const shot = async name => {
  const res = await send('Page.captureScreenshot', {format: 'png'});
  writeFileSync(`${OUT_DIR}/${name}.png`, Buffer.from(res.data, 'base64'));
  globalThis.console.log('shot:', name);
};
await shot('sidebar-default');

const expanded = await evalJs(`(() => {
  const first = document.querySelector('[data-testid^="sidebar-bot-fold-"]');
  if (!first) return {clicked: false};
  first.click();
  return {clicked: true, id: first.getAttribute('data-testid')};
})()`);
globalThis.console.log('expand first bot:', JSON.stringify(expanded));
await delay(600);
const afterExpand = await evalJs(`(() => {
  const workers = [...document.querySelectorAll('[data-testid^="sidebar-bot-worker-"]')];
  const paging = [...document.querySelectorAll('.sbs-paging-link')].map(b => b.textContent.trim());
  return {workerRows: workers.length, pagingLinks: paging};
})()`);
globalThis.console.log('after expand:', JSON.stringify(afterExpand));
await shot('sidebar-bot-expanded');

await evalJs(`(() => {
  const head = document.querySelector('[data-testid^="sidebar-workspace-group-"] .cds-ws-folder-toggle');
  if (head) head.click();
  return Boolean(head);
})()`);
await delay(600);
await shot('sidebar-projects-open');

globalThis.console.log('CONSOLE_ERRORS:', consoleErrors.length);
consoleErrors.slice(0, 10).forEach(e => globalThis.console.log('  ', e));
writeFileSync(
  `${OUT_DIR}/report.json`,
  JSON.stringify({snapshot, consoleErrors}, null, 2),
);
ws.close();
process.exit(0);
