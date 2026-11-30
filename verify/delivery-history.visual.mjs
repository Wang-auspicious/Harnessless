import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  copyFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';
import process from 'node:process';
import {ForgeRuntime} from '../src/server/runtime.ts';
import {
  CdpClient,
  createStaticAndApiProxyServer,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
} from '../scripts/verify-ui-probe.mjs';

const evidence = resolve(process.argv[2] ?? 'evidence/三仓协作交付');
const historyPath = join(evidence, '现场', 'history.json');
const history = JSON.parse(readFileSync(historyPath, 'utf8'));
const data = mkdtempSync(join(tmpdir(), 'forge-delivery-ui-'));
const runtime = new ForgeRuntime({
  dataDir: join(data, 'store'),
  seedDemoOnEmpty: false,
});
let proxy, chrome, cdp;
try {
  const archiveDir = join(
    runtime.dataDir,
    'deliveries',
    history.intake ?? history.source,
  );
  mkdirSync(archiveDir, {recursive: true});
  copyFileSync(historyPath, join(archiveDir, 'history.json'));
  await runtime.start();
  const api = runtime.httpServer.apiBaseUrl,
    token = runtime.httpServer.sessionToken;
  proxy = createStaticAndApiProxyServer(api, resolve('dist/renderer'));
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
  const wait = (expr, label) =>
    waitForCondition(cdp, label, 'Boolean(' + expr + ')', 30000);
  await dims(1440, 900);
  await cdp.send('Page.navigate', {
    url:
      origin +
      '/?apiBaseUrl=' +
      encodeURIComponent(origin) +
      '&token=' +
      encodeURIComponent(token),
  });

  const pane = '[data-testid=delivery-history-pane]';
  await wait(
    q('[data-testid=sidebar-delivery-history]'),
    '工程 Bot 下的交付入口',
  );
  await click(q('[data-testid=sidebar-delivery-history]'));
  await wait(q(pane) + '?.innerText.includes("Slash")', '三仓读取成功');
  await wait(
    q('#delivery-conversation') + '?.innerText.includes("受托提交")',
    '实际总管聊天在中央打开',
  );
  const visited = [];
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
  ]) {
    await dims(width, height);
    for (const theme of ['light', 'dark']) {
      if (
        (await cdp.evaluate('document.documentElement.dataset.theme')) !== theme
      )
        await click(q('#theme-toggle'));
      await wait(
        'document.documentElement.dataset.theme===' + JSON.stringify(theme),
        '主题已切换',
      );
      for (const p of history.projects) {
        await click(button(pane, p.name));
        for (const section of [
          '记录',
          '会议',
          '项目文档',
          '白板',
          '代码与验收',
        ]) {
          await click(button(pane, section));
          const expected =
            section === '项目文档'
              ? p.documents.find(d => d.kind === 'ai_spec').title
              : section === '会议'
                ? p.meetings[1].title
                : section === '白板'
                  ? p.boards[0].title
                  : section === '代码与验收'
                    ? p.evidence.候选
                    : p.goal.split(/\s+/)[0].slice(0, 30);
          await wait(
            q(pane) + '.innerText.includes(' + JSON.stringify(expected) + ')',
            p.name + ' ' + section,
          );
          if (section === '白板')
            await wait(q(pane + ' .excalidraw canvas'), '已绘制真实画布');
          const screen =
            (section === '会议' && p.name === 'Slash') ||
            (section === '白板' && p.name === 'age');
          if (screen) {
            const snap = await cdp.send('Page.captureScreenshot', {
              format: 'png',
            });
            writeFileSync(
              join(
                evidence,
                '现场',
                p.name + '-' + section + '-' + width + '-' + theme + '.png',
              ),
              Buffer.from(snap.data, 'base64'),
            );
          }
          visited.push({
            工程: p.name,
            栏目: section,
            尺寸: [width, height],
            主题: theme,
          });
        }
      }
    }
  }
  assert.deepEqual(pageErrors, []);
  const actualErrors = consoleErrors.filter(x => !x.includes('favicon'));
  assert.deepEqual(actualErrors, []);
  writeFileSync(
    join(evidence, '现场', '界面实测.json'),
    JSON.stringify(
      {
        档案: history.source,
        访问: visited,
        页面异常: pageErrors,
        控制台错误: actualErrors,
      },
      null,
      2,
    ),
  );
  globalThis.console.log(
    '三仓交付材料与对话并排实测通过，' + visited.length + '项。',
  );
} catch (error) {
  if (cdp) {
    globalThis.console.error(
      await cdp.evaluate(
        "JSON.stringify({pane:document.querySelector('[data-testid=delivery-history-pane]')?.innerText.slice(0,1350), center:document.getElementById('delivery-conversation')?.innerText.slice(0,250)})",
      ),
    );
  }
  throw error;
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
