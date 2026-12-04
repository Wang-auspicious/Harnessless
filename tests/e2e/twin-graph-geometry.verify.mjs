import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {setTimeout as delay} from 'node:timers/promises';
import {
  CdpClient,
  createStaticAndApiProxyServer,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
} from '../../scripts/verify-ui-probe.mjs';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

// Evaluated inside Chromium against the production React Flow canvas.
function measure() {
  const page = globalThis.document.querySelector(
    '[data-testid=twin-graph-view]',
  );
  const canvas = page.querySelector('[data-testid=twin-canvas]');
  const horizontal = canvas.dataset.direction === 'horizontal';
  const viewport = canvas.getBoundingClientRect();
  const nodes = [...canvas.querySelectorAll('.react-flow__node')];
  const labels = [...canvas.querySelectorAll('[data-edge-label]')].map(el =>
    el.getBoundingClientRect(),
  );
  const rect = el => el.getBoundingClientRect();
  const dock = page.querySelector('[data-testid=twin-node-inspector]');
  const issues = [];
  const reading =
    canvas
      .querySelector('[data-testid=twin-reading-toggle]')
      .getAttribute('aria-pressed') === 'true';
  const luminance = color => {
    const rgb = color
      .match(/[\d.]+/g)
      .slice(0, 3)
      .map(v => {
        const n = Number(v) / 255;
        return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
      });
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  };
  const summary = page.querySelector('[data-testid=twin-run-summary]');
  if (
    !summary ||
    !summary.textContent.includes('1 / 9') ||
    !summary.textContent.includes('前端') ||
    !summary.textContent.includes('无待处理项')
  )
    issues.push('run summary inconsistent with project');
  const waveTaskTitles = ['T1.1', 'T1.2', 'T1.3'].map(code =>
    page.querySelector('[data-testid="twin-node-' + code + '"] .twg-dag-title'),
  );
  const readableWaveTasks = waveTaskTitles.filter(el => {
    if (!el) return false;
    const r = rect(el),
      n = el.closest('.twg-dag-card'),
      size =
        (parseFloat(globalThis.getComputedStyle(el).fontSize) * rect(n).width) /
        n.offsetWidth;
    return (
      r.left >= viewport.left &&
      r.right <= viewport.right &&
      r.top >= viewport.top &&
      r.bottom <= viewport.bottom &&
      size >= 14
    );
  }).length;
  if (reading && horizontal === false && readableWaveTasks !== 3)
    issues.push('readable wave tasks ' + readableWaveTasks);
  const canvasBackground = globalThis.getComputedStyle(
    canvas.querySelector('.react-flow'),
  ).backgroundImage;
  if (
    canvasBackground !== 'none' ||
    canvas.querySelector('.react-flow__background pattern')
  )
    issues.push('unexpected canvas pattern');
  const controls = [
    ...canvas.querySelectorAll('.react-flow__controls-button'),
  ].map(button => {
    const icon =
      button.querySelector('svg path') ?? button.querySelector('svg');
    const background = globalThis.getComputedStyle(button).backgroundColor;
    const foreground = globalThis.getComputedStyle(icon).fill;
    const low = luminance(background),
      high = luminance(foreground);
    return {
      label: button.getAttribute('aria-label'),
      foreground,
      background,
      contrast: (Math.max(low, high) + 0.05) / (Math.min(low, high) + 0.05),
    };
  });
  if (controls.length !== 3 || controls.some(c => !(c.contrast >= 4.5)))
    issues.push('zoom controls low contrast ' + JSON.stringify(controls));
  const forbiddenLabels = [
    ...canvas.querySelectorAll('[data-edge-label]'),
  ].filter(el =>
    ['ship', 'seal', 'phase'].includes(el.textContent.trim().toLowerCase()),
  );
  if (forbiddenLabels.length) issues.push('ordinary transition labelled');
  let minLabelGap = null;
  for (let i = 0; i < labels.length; i++)
    for (const b of labels.slice(i + 1)) {
      const a = labels[i],
        gap = Math.hypot(
          Math.max(0, b.left - a.right, a.left - b.right),
          Math.max(0, b.top - a.bottom, a.top - b.bottom),
        );
      minLabelGap = minLabelGap === null ? gap : Math.min(minLabelGap, gap);
      if (gap < 12) issues.push('label gap ' + gap);
    }
  nodes.forEach((n, i) => {
    const a = rect(n);
    if (
      (!reading || n.querySelector('.is-selected')) &&
      (a.width <= 0 ||
        a.height <= 0 ||
        a.left < viewport.left - 1 ||
        a.top < viewport.top - 1 ||
        a.right > viewport.right + 1 ||
        a.bottom > viewport.bottom + 1)
    )
      issues.push('clipped ' + n.dataset.id);
    if (
      labels.some(
        b =>
          a.left < b.right &&
          a.right > b.left &&
          a.top < b.bottom &&
          a.bottom > b.top,
      )
    )
      issues.push('label covers node ' + n.dataset.id);
    for (const m of nodes.slice(i + 1)) {
      const b = rect(m);
      if (
        a.left < b.right &&
        a.right > b.left &&
        a.top < b.bottom &&
        a.bottom > b.top
      )
        issues.push('node overlap ' + n.dataset.id + ' ' + m.dataset.id);
    }
  });
  const links = [...canvas.querySelectorAll('.react-flow__edge')];
  const connections = new Set();
  let maxSnapError = 0,
    forwardEdges = 0,
    historyEdges = 0;
  for (const el of links) {
    const [, source, target] = el
      .getAttribute('aria-label')
      .match(/^Edge from (.+) to (.+)$/);
    connections.add(JSON.stringify([source, target]));
    const path = el.querySelector('.react-flow__edge-path'),
      len = path.getTotalLength(),
      matrix = path.getScreenCTM();
    const kind = el.querySelector('[data-twin-edge]').dataset.twinEdge,
      history = kind === 'rollback' || kind === 'ghost_branch';
    if (/[CLQAST]/i.test(path.getAttribute('d')))
      issues.push('edge has non-orthogonal commands ' + el.dataset.id);
    const point = t => path.getPointAtLength(t * len).matrixTransform(matrix);
    const endpoints = [
      [source, history ? 'history-out' : 'out', 0],
      [target, history ? 'history-in' : 'in', 1],
    ];
    for (const [id, port, t] of endpoints) {
      const n = nodes.find(n => n.dataset.id === id);
      const handle = rect(n.querySelector('[data-handleid="' + port + '"]'));
      const p = point(t);
      maxSnapError = Math.max(
        maxSnapError,
        Math.hypot(
          p.x - (handle.left + handle.width / 2),
          p.y - (handle.top + handle.height / 2),
        ),
      );
    }
    if (history) {
      historyEdges++;
      continue;
    }
    forwardEdges++;
    const axis = t => (horizontal ? point(t).x : point(t).y);
    if (axis(1) <= axis(0)) issues.push('backward rank ' + el.dataset.id);
    for (let j = 1; j <= 64; j++)
      if (axis(j / 64) < axis((j - 1) / 64) - 0.02)
        issues.push('backtrack ' + el.dataset.id);
  }
  if (maxSnapError > 6) issues.push('snap error ' + maxSnapError);
  if (
    dock &&
    (Math.abs(rect(dock).width - 348) > 1 ||
      Math.abs(rect(dock).left - viewport.right) > 1)
  )
    issues.push('dock overlaps or is not 348px');
  if (
    !dock &&
    Math.abs(
      rect(page.querySelector('.twg-canvas-shell')).width - viewport.width,
    ) > 1
  )
    issues.push('closed dock occupies canvas');
  const named = code =>
    page.querySelector('[data-testid="twin-node-' + code + '"]');
  const rank = code => {
    const el = named(code);
    return el ? (horizontal ? rect(el).left : rect(el).top) : null;
  };
  function expectConnection(from, to) {
    const a = named(from)?.closest('.react-flow__node'),
      b = named(to)?.closest('.react-flow__node');
    if (
      a &&
      b &&
      !connections.has(JSON.stringify([a.dataset.id, b.dataset.id]))
    )
      issues.push('missing connection ' + from + ' → ' + to);
  }
  for (const code of ['T1.1', 'T1.2', 'T1.3']) {
    expectConnection('P1', code);
    expectConnection(code, 'G1');
  }
  expectConnection('T2.1', 'T2.2');
  expectConnection('T2.2', 'G2');
  const parallel = ['T1.1', 'T1.2', 'T1.3'].map(rank);
  if (
    parallel.every(n => n !== null) &&
    Math.max(...parallel) - Math.min(...parallel) > 1
  )
    issues.push('wave not parallel');
  if (
    rank('T2.1') !== null &&
    rank('T2.2') !== null &&
    rank('T2.1') >= rank('T2.2')
  )
    issues.push('dependency chain out of order');
  const main = nodes
    .filter(n => n.querySelector('[data-track=main]'))
    .map(rect);
  const track = nodes
    .filter(n => n.querySelector('[data-track=history]'))
    .map(rect);
  if (
    main.length &&
    track.length &&
    (horizontal
      ? Math.min(...track.map(r => r.top)) <=
        Math.max(...main.map(r => r.bottom))
      : Math.min(...track.map(r => r.left)) <=
        Math.max(...main.map(r => r.right)))
  )
    issues.push('history intrudes into main lane');
  const selected = canvas.querySelector('.twg-dag-card.is-selected');
  let selectedTitlePx = null;
  if (selected) {
    const title = selected.querySelector('.twg-dag-title strong');
    selectedTitlePx =
      (parseFloat(globalThis.getComputedStyle(title).fontSize) *
        rect(selected).width) /
      selected.offsetWidth;
  }
  if (reading && !(selectedTitlePx >= 14))
    issues.push('selected title unreadable at ' + selectedTitlePx + 'px');
  return {
    controls,
    readableWaveTasks,
    mode: reading ? 'reading' : 'overview',
    selectedTitlePx,
    direction: canvas.dataset.direction,
    viewportHeight: viewport.height,
    viewportWidth: viewport.width,
    inspectorWidth: dock ? rect(dock).width : 0,
    nodes: nodes.length,
    labels: labels.length,
    minLabelGap,
    forwardEdges,
    historyEdges,
    historyNodes: track.length,
    maxSnapError,
    issues,
    parallel,
  };
}

const output = resolve(process.argv[3] || 'evidence/phase-0/twin-graph');
const scratch = mkdtempSync(join(tmpdir(), 'forge-twin-geometry-'));
const runtime = new ForgeRuntime({
  dataDir: join(scratch, 'data'),
  seedDemoOnEmpty: false,
});
let chrome, proxy, cdp;
try {
  mkdirSync(output, {recursive: true});
  await runtime.start();
  const api = runtime.httpServer.apiBaseUrl;
  const token = runtime.httpServer.sessionToken;
  const post = async (path, body) => {
    const response = await globalThis.fetch(api + path, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  };
  const {session} = await post('/api/v4/new-project', {
    title: '运行时与验证工具',
    requestId: randomUUID(),
    language: 'zh-CN',
  });
  const makeTask = (id, title, assignedKernel, waveIndex, dependsOn) => ({
    id,
    planId: 'geometry-plan',
    title,
    description: title,
    role: 'tester',
    assignedKernel,
    dependsOn,
    fileScope: [id + '.ts'],
    acceptanceChecks: [],
    status: 'pending',
    waveIndex,
    worktreeBranch: null,
    worktreePath: null,
    checkpointId: null,
    outputSummary: '',
    diffStats: {added: 0, removed: 0, filesChanged: 0},
  });
  runtime.store.v4.saveTaskPlan({
    id: 'geometry-plan',
    sessionId: session.id,
    specRevision: 1,
    status: 'running',
    tasks: [
      makeTask('api', '后端 · API 契约', 'codex', 0, []),
      makeTask('web', '前端 · 运行态视图', 'claude', 0, []),
      makeTask('qa', '测试 · 接口验证', 'gemini', 0, []),
      makeTask('integrate', '集成 · 合并工程变更', 'codex', 1, [
        'api',
        'web',
        'qa',
      ]),
      makeTask('verify', '封板 · 回归验证', 'codex', 1, ['integrate']),
    ],
  });
  const base = '/api/v4/sessions/' + session.id + '/twin-graph';
  let graph;
  for (let i = 0; i < 4; i++) ({graph} = await post(base + '/advance', {}));
  const checkpoint = graph.nodes.find(n => n.code === 'T1.1');
  ({graph} = await post(base + '/rollback', {
    targetNodeId: checkpoint.id,
    reason: '几何回归测试的历史轨道',
  }));
  assert.ok(graph.nodes.some(n => n.status === 'ghost'));
  proxy = createStaticAndApiProxyServer(
    api,
    resolve(process.argv[2] || 'dist/renderer'),
  );
  await new Promise(done => proxy.server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + proxy.server.address().port;
  chrome = await launchHeadlessChrome(
    findChromiumBinary(),
    join(scratch, 'chrome'),
  );
  cdp = new CdpClient(chrome.wsUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  const consoleErrors = [],
    pageErrors = [];
  cdp.on('Runtime.consoleAPICalled', event => {
    if (event.type === 'error')
      consoleErrors.push(
        event.args.map(a => a.value ?? a.description).join(' '),
      );
  });
  cdp.on('Log.entryAdded', ({entry}) => {
    if (entry.level === 'error') consoleErrors.push(entry.text);
  });
  cdp.on('Runtime.exceptionThrown', ({exceptionDetails}) =>
    pageErrors.push(
      exceptionDetails.exception?.description ?? exceptionDetails.text,
    ),
  );
  const dims = (width, height) =>
    cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  await dims(1440, 900);
  await cdp.send('Page.navigate', {
    url:
      origin +
      '/?apiBaseUrl=' +
      encodeURIComponent(origin) +
      '&token=' +
      encodeURIComponent(token),
  });
  const click = selector =>
    cdp.evaluate(
      'document.querySelector(' + JSON.stringify(selector) + ').click()',
    );
  const wait = (name, expression) =>
    waitForCondition(cdp, name, expression, 25000);
  await wait(
    'project header',
    "Boolean(document.querySelector('[data-testid=header-twin-graph-pill]'))",
  );
  const cells = [];
  const collect = async name => {
    await wait(
      '已挂载节点、路径与边标签 ' + name,
      "document.querySelectorAll('.react-flow__node').length >= 5 && document.querySelector('.react-flow__edge-path') && document.querySelector('[data-edge-label]') ? true : false",
    );
    // The fit animation starts after React Flow measures its mounted nodes.
    await delay(520);
    const out = await cdp.evaluate('(' + measure.toString() + ')()');
    assert.ok(
      out.nodes >= 5 && out.forwardEdges > 0 && out.labels > 0,
      name + ': empty graph, edges or labels',
    );
    assert.deepEqual(out.issues, [], name + ' ' + JSON.stringify(out));
    return {...out, name};
  };
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
  ])
    for (const theme of ['light', 'dark']) {
      await dims(width, height);
      if (
        (await cdp.evaluate('document.documentElement.dataset.theme')) !== theme
      ) {
        await click('#theme-toggle');
        await wait(
          'theme ' + theme,
          'document.documentElement.dataset.theme===' + JSON.stringify(theme),
        );
      }
      await click('[data-testid=header-twin-graph-pill]');
      await wait(
        'wave and ghost data',
        "document.querySelectorAll('[data-track=history]').length>1 && document.querySelectorAll('.react-flow__edge-path').length>4",
      );
      const opening = await cdp.evaluate(
        "document.querySelector('[data-testid=twin-reading-toggle]').getAttribute('aria-pressed')",
      );
      assert.equal(
        opening,
        'true',
        'workstation opens the current phase at reading size',
      );
      const name = width + 'x' + height + '-' + theme;
      const saveScreenshot = async suffix => {
        const {data} = await cdp.send('Page.captureScreenshot', {
          format: 'png',
        });
        writeFileSync(
          join(output, name + suffix + '.png'),
          Buffer.from(data, 'base64'),
        );
      };
      const reading = await collect(name + '-default');
      assert.equal(reading.mode, 'reading');
      cells.push(reading);
      await saveScreenshot('-default');
      await click('[data-testid=twin-reading-toggle]');
      const cell = await collect(name + '-overview');
      assert.equal(cell.mode, 'overview');
      assert.ok(cell.historyEdges >= 2 && cell.historyNodes >= 2);
      assert.ok(cell.parallel.every(n => n !== null));
      assert.equal(
        cell.nodes,
        graph.nodes.length,
        'all persisted nodes rendered',
      );
      cells.push(cell);
      await saveScreenshot('-overview');
      if (width !== 1280 || theme !== 'dark') {
        await click('.twg-back');
        await wait(
          'back to project detail',
          "Boolean(document.querySelector('[data-testid=header-twin-graph-pill]'))",
        );
      }
    }
  const toggle = async label => {
    const matched = await cdp.evaluate(
      '[...document.querySelectorAll(".twg-topbar button")].find(b=>b.textContent.includes(' +
        JSON.stringify(label) +
        '))?.click() ?? null',
    );
    return matched;
  };
  const before = cells.at(-1);
  await toggle('收起检视器');
  await wait(
    'undocked',
    "!document.querySelector('[data-testid=twin-node-inspector]')",
  );
  const wide = await collect('dock closed');
  assert.equal(wide.viewportWidth - before.viewportWidth, 348);
  cells.push(wide);
  await toggle('展开检视器');
  await toggle('纵向主干');
  await wait(
    'horizontal layout',
    "document.querySelector('[data-testid=twin-canvas]').dataset.direction==='horizontal'",
  );
  cells.push(await collect('horizontal'));
  await click('[data-testid=twin-node-P1] button');
  await wait(
    'collapsed',
    '!document.querySelector(\'[data-testid="twin-node-T1.1"]\')',
  );
  cells.push(await collect('phase collapsed'));
  await toggle('隐藏 Ghost');
  await wait(
    'hidden ghosts',
    "!document.querySelector('.twg-dag-card.is-ghost')",
  );
  cells.push(await collect('ghosts hidden'));
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(pageErrors, []);
  writeFileSync(
    join(output, 'U_graph.json'),
    JSON.stringify(
      {
        defaultMode: 'reading',
        screenshotModes: {
          default:
            'first entry from the project header before canvas interaction',
          overview: 'explicit full graph',
        },
        fixture:
          'temporary project, persisted two-wave plan and checkpoint rollback',
        cells,
        consoleErrors,
        pageErrors,
      },
      null,
      2,
    ) + '\n',
  );
  globalThis.console.log(
    '[U_graph] PASS ' + cells.length + ' measured states; ' + output,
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
  removeScratch();
}

function removeScratch() {
  try {
    rmSync(scratch, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 160,
    });
  } catch (error) {
    if (!['ENOTEMPTY', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
  }
}
