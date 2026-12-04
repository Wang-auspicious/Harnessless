import assert from 'node:assert/strict';
import {DatabaseSync, backup} from 'node:sqlite';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {performance} from 'node:perf_hooks';
import {ForgeRuntime} from '../src/main/daemon/runtime.ts';
import {
  CdpClient,
  createStaticAndApiProxyServer,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
} from './verify-ui-probe.mjs';

const [database, output] = process.argv.slice(2);
assert.ok(database && output, '需要实际测试数据库与新报告文件路径');
const temp = await mkdtemp(join(tmpdir(), 'forge-profile-'));
const dataDir = join(temp, 'data');
await mkdir(dataDir);
const db = new DatabaseSync(resolve(database), {readOnly: true});
try {
  await backup(db, join(dataDir, 'harnessless.sqlite'));
} finally {
  db.close();
}
process.env.HARNESSLESS_OFFLINE_DETERMINISTIC = '1';
const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
let proxy, browser, tab;
const result = {
  口径: '三仓交付 SQLite 副本。两个轮次分别计量首次与再次进入各模块。机器访问次数不计作人类主动查看次数。',
  工程数: 0,
  模块: [],
};
try {
  const sessions = runtime.store.v4.listSessions('benchmark');
  result.工程数 = sessions.length;
  assert.equal(sessions.length, 3);
  // The desktop hides benchmarks from project navigation. Show the three
  // archived projects only in this disposable replay database.
  for (const session of sessions)
    runtime.store.db
      .prepare(
        "UPDATE v4_master_sessions SET session_kind='workspace' WHERE id=? AND session_kind='benchmark'",
      )
      .run(session.id);
  await runtime.start();
  await runtime.master.chiefHeartbeat.stop();
  proxy = createStaticAndApiProxyServer(
    runtime.httpServer.apiBaseUrl,
    resolve('dist/renderer'),
  );
  await new Promise(done => proxy.server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + proxy.server.address().port;
  browser = await launchHeadlessChrome(
    findChromiumBinary(),
    join(temp, 'chrome'),
  );
  tab = new CdpClient(browser.wsUrl);
  await tab.connect();
  await tab.send('Page.enable');
  await tab.send('Runtime.enable');
  await tab.send('Performance.enable');
  await tab.send('Page.navigate', {
    url:
      origin +
      '/?apiBaseUrl=' +
      encodeURIComponent(origin) +
      '&token=' +
      encodeURIComponent(runtime.httpServer.sessionToken),
  });
  const pages = {
    bot: 'bot-center',
    dashboard: 'engineering-dashboard-view',
    twin: 'twin-graph-view',
    attention: 'engineering-inbox-view',
    messages: 'engineering-messages-view',
    meetings: 'engineering-meetings-view',
    tasks: 'engineering-tasks-view',
    notes: 'engineering-notes-view',
    whiteboards: 'engineering-whiteboards-view',
    documents: 'engineering-documents-view',
    workflows: 'engineering-workflows-view',
    memory: 'engineering-memory-view',
  };
  const metrics = async () =>
    Object.fromEntries(
      (await tab.send('Performance.getMetrics')).metrics.map(m => [
        m.name,
        m.value,
      ]),
    );
  for (const round of [1, 2])
    for (const [page, id] of Object.entries(pages)) {
      const entry =
        '[data-testid=' +
        (page === 'bot' ? 'sidebar-bot-center' : 'sidebar-nav-' + page) +
        ']';
      await waitForCondition(
        tab,
        '已出现导航入口',
        '!!document.querySelector(' + JSON.stringify(entry) + ')',
        15000,
      );
      const sample = {
        模块: page,
        轮次: round,
        机器进入: 1,
        挂载毫秒: null,
        主线程任务毫秒: null,
        布局毫秒: null,
        DOM节点: null,
      };
      const before = await metrics(),
        started = performance.now();
      await tab.evaluate(
        'document.querySelector(' + JSON.stringify(entry) + ').click()',
      );
      const selector = '[data-testid=' + id + ']';
      try {
        await waitForCondition(
          tab,
          '模块挂载 ' + page,
          '!!document.querySelector(' + JSON.stringify(selector) + ')',
          5000,
        );
        await tab.evaluate(
          'new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))',
        );
        const stopped = performance.now(),
          after = await metrics();
        sample.挂载毫秒 = Math.round(stopped - started);
        sample.主线程任务毫秒 = Math.round(
          1000 * (after.TaskDuration - before.TaskDuration),
        );
        sample.布局毫秒 = Math.round(
          1000 * (after.LayoutDuration - before.LayoutDuration),
        );
        sample.DOM节点 = await tab.evaluate(
          'document.querySelector(' +
            JSON.stringify(selector) +
            ').querySelectorAll("*").length',
        );
      } catch (error) {
        sample.缺测原因 = error.message;
      }
      result.模块.push(sample);
    }
  await writeFile(output, JSON.stringify(result, null, 2) + '\n', {flag: 'wx'});
} finally {
  await tab?.send('Browser.close', {}, 1500).catch(() => {});
  tab?.close();
  browser?.proc.kill();
  if (proxy) {
    for (const socket of proxy.tunnels) socket.destroy();
    for (const res of proxy.openRes) res.end();
    proxy.server.closeAllConnections();
    await new Promise(done => proxy.server.close(done));
  }
  await runtime.stop();
  await rm(temp, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 120,
  });
}
