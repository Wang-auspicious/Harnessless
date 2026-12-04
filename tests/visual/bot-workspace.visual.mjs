import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createChiefThreadHandlers} from '../../src/main/bots/chief-thread-tools.ts';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';
import process from 'node:process';
import {supportsChiefToolCalling} from '../../src/shared/bot-workspace.ts';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  CdpClient,
  createStaticAndApiProxyServer,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
} from '../../scripts/verify-ui-probe.mjs';

const data = mkdtempSync(join(tmpdir(), 'forge-bot-visual-'));
const dir = resolve(process.argv[3] ?? 'evidence/phase-1/bot-center');
const runtime = new ForgeRuntime({
  dataDir: join(data, 'store'),
  seedDemoOnEmpty: false,
});
let proxy, chrome, cdp;
try {
  mkdirSync(dir, {recursive: true});
  await runtime.start();
  const api = runtime.httpServer.apiBaseUrl,
    token = runtime.httpServer.sessionToken;
  const request = async (path, method = 'GET', body) => {
    const response = await globalThis.fetch(api + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {status: response.status, data: await response.json()};
  };
  const listing = await request('/api/v4/bots');
  assert.equal(listing.data.bots.length, 5);
  assert.equal(listing.data.bots.filter(b => b.kind === 'chief').length, 1);
  const unsupported = await request('/api/v4/bots', 'POST', {
    templateId: 'architect-lead',
    name: 'Rejected unavailable CLI',
    primaryCli: 'does-not-exist',
  });
  assert.equal(unsupported.status, 409);
  const created = await request('/api/v4/new-project', 'POST', {
    title: '接口契约验证',
    requestId: randomUUID(),
    language: 'zh-CN',
  });
  assert.equal(created.status, 201);
  const project = created.data.session;
  const {post} = await runtime.master.collab.postToChannel(project.id, {
    content: '请为接口契约验证创建独立工作树与终端。',
    language: 'zh-CN',
    allowCli: false,
  });
  const tools = createChiefThreadHandlers({
    master: runtime.master,
    store: runtime.store,
    runner: runtime.runner,
    worktrees: runtime.worktrees,
    dataDir: runtime.dataDir,
    getPtyHub: () => runtime.httpServer.ptyHub,
    invocationSource: {
      sourceSessionId: project.id,
      sourcePostId: post.id,
      channelId: post.channelId,
      language: 'zh-CN',
      readOnly: false,
      authorizedRepoIds: [project.repoId],
      botId: 'core-builder',
    },
  });
  const thread = await tools.thread_spawn({
    repoId: project.repoId,
    title: '核对接口契约',
    goal: '核对工作树中的接口文档',
    mode: 'single_worker',
    targetFiles: [],
  });
  assert.ok(thread.terminalId && thread.worktreePath && thread.branch);
  const owned = await request('/api/v4/bots/state?botId=core-builder');
  assert.ok(owned.data.threads.some(t => t.id === thread.id));
  assert.equal(
    (await request('/api/v4/bots/state?botId=architect-lead')).data.threads
      .length,
    0,
  );
  const {data: registry} = await request('/api/v4/cli/detected');
  const ready = registry.clis.filter(c => c.available && c.authReady);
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
  const pageErrors = [],
    consoleErrors = [];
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
  const dims = (width, height) =>
    cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  const q = sel => 'document.querySelector(' + JSON.stringify(sel) + ')';
  const button = (parent, label) =>
    '[...document.querySelectorAll(' +
    JSON.stringify(parent + ' button') +
    ')].find(el=>el.textContent.trim()===' +
    JSON.stringify(label) +
    ')';
  const click = expr => cdp.evaluate('(' + expr + ').click()');
  const wait = (expr, label) => waitForCondition(cdp, label, expr, 30000);
  const fill = (sel, tag, text) =>
    cdp.evaluate(
      '(()=>{const el=' +
        q(sel) +
        ';Object.getOwnPropertyDescriptor(' +
        tag +
        '.prototype,"value").set.call(el,' +
        JSON.stringify(text) +
        ');el.dispatchEvent(new Event("input",{bubbles:true}));})()',
    );
  await dims(1440, 900);
  await cdp.send('Page.navigate', {
    url:
      origin +
      '/?apiBaseUrl=' +
      encodeURIComponent(origin) +
      '&token=' +
      encodeURIComponent(token),
  });
  await wait(
    'Boolean(' + q('[data-testid=sidebar-bot-center]') + ')',
    'sidebar bot entry',
  );
  await click(q('[data-testid=sidebar-bot-center]'));
  await wait(
    q('.bot-center textarea') + '?.value.includes("SOUL")',
    'first real document',
  );
  await click(button('.bot-center', '配置 Bot'));
  await wait(
    'Boolean(' + q('.bot-modal select') + ')',
    'chief role model picker',
  );
  const options = await cdp.evaluate(
    "[...document.querySelector('.bot-modal select').options].map(o=>o.value).filter(Boolean)",
  );
  assert.deepEqual(
    options.sort(),
    ready
      .filter(cli => supportsChiefToolCalling(cli.id))
      .map(cli => cli.id)
      .sort(),
  );
  await click(button('.bot-modal', '取消'));
  const baseline = await cdp.evaluate(q('.bot-center textarea') + '.value');
  let createdId = null;
  if (ready.length) {
    await click(button('.bot-center', '+ 新建 Bot'));
    await wait(
      q('.bot-modal select') + '?.options.length===4',
      'four specialist templates',
    );
    await click(button('.bot-modal', '配置模型与 CLI'));
    await wait(
      q('.bot-modal input') +
        ' && ' +
        q('.bot-modal select') +
        '?.options.length>0',
      'ready local CLIs',
    );
    await fill('.bot-modal input', 'HTMLInputElement', '验收工程师');
    await click(button('.bot-modal', '创建工作空间'));
    await wait(
      q('.bot-layout main h2') + '?.textContent==="验收工程师"',
      'custom bot created from UI',
    );
    const list = await request('/api/v4/bots');
    createdId = list.data.bots.find(b => b.name === '验收工程师').id;
    const disk = new BotWorkspaceStore(join(data, 'store'));
    assert.equal(disk.get(createdId).name, '验收工程师');
  }
  const selected = createdId ?? 'chief-supervisor';
  const doc = '/api/v4/bots/' + selected + '/documents/SOUL.md';
  const initial = (await request(doc)).data;
  const custom = 'Recorded via the three-column bot editor.';
  await wait(
    q('.bot-center textarea') + '?.value.includes("SOUL")',
    'selected bot document',
  );
  await fill('.bot-center textarea', 'HTMLTextAreaElement', custom);
  await click(button('.bot-center', '保存'));
  await wait(
    q('.bot-center textarea') +
      '?.value===' +
      JSON.stringify(custom) +
      ' && ' +
      button('.bot-center', '保存') +
      '?.disabled && !' +
      q('.bot-center textarea') +
      '.disabled',
    'document committed',
  );
  assert.equal(
    readFileSync(join(data, 'store', 'bots', selected, 'SOUL.md'), 'utf8'),
    custom,
  );
  assert.equal(
    (
      await request(doc, 'PUT', {
        content: 'stale',
        expectedRevision: initial.revision,
      })
    ).status,
    409,
  );
  await click(button('.bot-center', '版本差异'));
  await wait(
    q('.bot-history pre') + '?.textContent.includes("+ Recorded")',
    'real saved diff',
  );
  await click(button('.bot-center', '恢复此版本'));
  await wait(
    q('.bot-center textarea') + '?.value===' + JSON.stringify(initial.content),
    'restored snapshot',
  );
  const restart = new BotWorkspaceStore(join(data, 'store'));
  assert.equal(restart.readDocument(selected, 'SOUL.md'), initial.content);
  if (createdId) assert.equal(restart.get(createdId).name, '验收工程师');
  await click(button('.bot-center', '版本差异'));
  const chief =
    '[...document.querySelectorAll(".bot-row")].find(el=>el.textContent.includes("工程总管"))';
  await click(chief);
  await wait(
    q('.bot-center textarea') + '?.value===' + JSON.stringify(baseline),
    'back to chief',
  );
  await click(button('.bot-center', '暂停巡检'));
  await wait(
    'Boolean(' + button('.bot-center', '恢复巡检') + ')',
    'heartbeat paused',
  );
  assert.equal(
    (await request('/api/v4/bots/state')).data.heartbeat.paused,
    true,
  );
  await click(button('.bot-center', '恢复巡检'));
  await wait(
    'Boolean(' + button('.bot-center', '暂停巡检') + ')',
    'heartbeat resumed',
  );
  await click(button('.bot-center', '立即巡检'));
  await wait(
    '!' + button('.bot-center', '立即巡检') + '.disabled',
    'heartbeat completed',
  );
  assert.ok((await request('/api/v4/bots/state')).data.heartbeat.lastCheckedAt);
  await wait(
    q('.bot-layout aside') + '?.textContent.includes("核对接口契约")',
    'real thread in chief topology',
  );
  const cells = [];
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
  ])
    for (const theme of ['light', 'dark']) {
      await dims(width, height);
      if (
        (await cdp.evaluate('document.documentElement.dataset.theme')) !== theme
      ) {
        await click(q('#theme-toggle'));
        await wait(
          'document.documentElement.dataset.theme===' + JSON.stringify(theme),
          'theme',
        );
      }
      await delay(300);
      const metrics = await cdp.evaluate(
        '(()=>{const p=[...document.querySelector(".bot-layout").children].map(el=>el.getBoundingClientRect());return {columns:p.length,widths:p.map(box=>box.width),overlap:p[0].right>p[1].left+1||p[1].right>p[2].left+1,scrollOverflow:document.querySelector(".bot-center").scrollWidth>document.querySelector(".bot-center").clientWidth+1,documentTabs:document.querySelectorAll(".bot-files button").length};})()',
      );
      assert.equal(metrics.columns, 3);
      assert.equal(metrics.overlap, false);
      assert.equal(metrics.scrollOverflow, false);
      assert.equal(metrics.documentTabs, 6);
      const name = width + 'x' + height + '-' + theme;
      const screenshot = await cdp.send('Page.captureScreenshot', {
        format: 'png',
      });
      writeFileSync(
        join(dir, name + '.png'),
        Buffer.from(screenshot.data, 'base64'),
      );
      cells.push({name, ...metrics});
    }
  await click(button('.bot-center', '查看 Twin 图'));
  await wait(
    'Boolean(' + q('[data-testid=twin-graph-view]') + ')',
    'thread Twin',
  );
  await click(q('[data-testid=sidebar-bot-center]'));
  await wait(
    'Boolean(' + button('.bot-center', '打开原生终端') + ')',
    'thread terminal action',
  );
  await click(button('.bot-center', '打开原生终端'));
  await wait(
    'Boolean(' + q('[data-testid=hrd-native-pty-terminal]') + ')',
    'existing ConPTY',
  );
  const terminals = (await request('/api/v4/terminals')).data.terminals;
  assert.equal(terminals.length, 1);
  assert.equal(terminals[0].id, thread.terminalId);
  assert.ok(terminals[0].pid > 0);
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(pageErrors, []);
  writeFileSync(
    join(dir, 'results.json'),
    JSON.stringify(
      {
        cells,
        ready: ready.map(c => c.id),
        createdFromWizard: createdId !== null,
        staleWriteHttpStatus: 409,
        restoredFromHistory: true,
        reopenedStore: true,
        realWorktree: true,
        threadTwinOpened: true,
        reusedLivePty: true,
        heartbeatPauseResumeAndTrigger: true,
        consoleErrors,
        pageErrors,
      },
      null,
      2,
    ) + '\n',
  );
  globalThis.console.log('[Bot center] PASS ' + dir);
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
  cleanup();
}
function cleanup() {
  try {
    rmSync(data, {
      force: true,
      recursive: true,
      maxRetries: 6,
      retryDelay: 160,
    });
  } catch (e) {
    if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(e.code)) throw e;
  }
}
