import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {randomUUID} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {
  CdpClient,
  createStaticAndApiProxyServer,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
} from '../../scripts/verify-ui-probe.mjs';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

const [, , rendererDir, output, phase] = process.argv;
const {fetch} = globalThis;
assert.ok(rendererDir && output && ['before', 'after'].includes(phase));
const artifactDir = resolve(output);
mkdirSync(artifactDir, {recursive: true});
const scratch = mkdtempSync(join(tmpdir(), 'forge-checkpoint-ui-'));
const runtime = new ForgeRuntime({
  dataDir: join(scratch, 'storage'),
  seedDemoOnEmpty: false,
});
let proxy;
let chromium;
let cdp;

function removeScratch() {
  try {
    rmSync(scratch, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 100,
    });
  } catch (error) {
    if (!['ENOTEMPTY', 'EBUSY', 'EPERM'].includes(error?.code)) throw error;
  }
}

try {
  await runtime.start();
  const token = runtime.httpServer.sessionToken;
  const api = runtime.httpServer.apiBaseUrl;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const title = '全新项目检查点';
  const folderPath = join(scratch, 'empty-project');
  mkdirSync(folderPath);
  const entry = phase === 'before' ? 'onboard-folder' : 'new-project';
  const creation = await fetch(`${api}/api/v4/${entry}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title,
      requestId: randomUUID(),
      folderPath,
      language: 'zh-CN',
    }),
  });
  assert.equal(creation.status, 201);
  const {session, activePlan} = await creation.json();
  assert.equal(activePlan, null);
  const rowCount = () =>
    runtime.store.db.prepare('SELECT count(*) n FROM v4_twin_graphs').get().n;
  const rowsBefore = rowCount();

  proxy = createStaticAndApiProxyServer(api, resolve(rendererDir));
  await new Promise(done => proxy.server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${proxy.server.address().port}`;
  chromium = await launchHeadlessChrome(
    findChromiumBinary(),
    join(scratch, 'chrome'),
  );
  cdp = new CdpClient(chromium.wsUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const pageErrors = [];
  cdp.on('Runtime.exceptionThrown', ({exceptionDetails}) =>
    pageErrors.push(exceptionDetails.text),
  );
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.navigate', {
    url: `${origin}/?apiBaseUrl=${encodeURIComponent(origin)}&token=${encodeURIComponent(token)}`,
  });
  const selector = '[data-testid=header-twin-graph-pill]';
  const expected = phase === 'before' ? '6/13' : '待拆解';
  await waitForCondition(
    cdp,
    'project twin indicator',
    `document.querySelector('${selector}')?.textContent.includes(${JSON.stringify(expected)})`,
  );
  const sidebar = await cdp.evaluate(
    `[...document.querySelectorAll('.cds-wf-row')].find(row => row.textContent.includes(${JSON.stringify(title)}))?.textContent`,
  );
  assert.ok(sidebar?.includes(expected), sidebar);
  const badge = await cdp.evaluate(
    `document.querySelector('${selector}').textContent`,
  );
  const screenshot = async label => {
    const image = await cdp.send('Page.captureScreenshot', {format: 'png'});
    writeFileSync(
      join(artifactDir, `${phase}-${label}.png`),
      Buffer.from(image.data, 'base64'),
    );
  };
  await screenshot('chat');
  await cdp.evaluate(`document.querySelector('${selector}').click()`);
  const graphText = phase === 'before' ? '上下文稳定性' : '暂无计划检查点';
  await waitForCondition(
    cdp,
    'twin page',
    `document.querySelector('[data-testid=twin-graph-view]')?.textContent.includes(${JSON.stringify(graphText)})`,
  );
  await screenshot('twin');
  const {graph} = await (
    await fetch(`${api}/api/v4/sessions/${session.id}/twin-graph`, {headers})
  ).json();
  const {metrics} = await (
    await fetch(`${api}/api/v4/dashboard/metrics`, {headers})
  ).json();
  const before = phase === 'before';
  assert.equal(graph.passedCheckpoints, before ? 6 : 0);
  assert.equal(graph.totalCheckpoints, before ? 13 : 0);
  assert.equal(graph.executor.contextBudgetPct, before ? 34 : 0);
  assert.equal(rowsBefore, 0);
  assert.equal(rowCount(), before ? 1 : 0);
  assert.deepEqual(pageErrors, []);
  writeFileSync(
    join(artifactDir, `${phase}.json`),
    JSON.stringify(
      {
        entry,
        stage: session.stage,
        hasPlan: Boolean(activePlan),
        badge,
        sidebar,
        checkpoints: {
          passed: graph.passedCheckpoints,
          total: graph.totalCheckpoints,
        },
        contextBudgetPct: graph.executor.contextBudgetPct,
        compactions: graph.executor.compactionCount,
        sqliteRows: {before: rowsBefore, after: rowCount()},
        dashboardCheckpointsPassed: metrics?.checkpointsPassed ?? null,
        pageErrors,
      },
      null,
      2,
    ) + '\n',
  );
} finally {
  cdp?.close();
  chromium?.proc.kill();
  if (proxy) {
    for (const response of proxy.openRes) response.end();
    proxy.server.closeAllConnections();
    await new Promise(done => proxy.server.close(done));
  }
  await runtime.stop();
  removeScratch();
}
