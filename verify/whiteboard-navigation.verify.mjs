import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import console from 'node:console';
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
} from '../scripts/verify-ui-probe.mjs';
import {ForgeRuntime} from '../src/server/runtime.ts';

const [, , rendererDir, artifactDir, mode] = process.argv;
const {fetch} = globalThis;
assert.ok(rendererDir && artifactDir);
const artifacts = resolve(artifactDir);
mkdirSync(artifacts, {recursive: true});

const dataDir = mkdtempSync(join(tmpdir(), 'forge-whiteboard-data-'));
const profile = mkdtempSync(join(tmpdir(), 'forge-whiteboard-chrome-'));
const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
let proxy;
let chromium;
let cdp;
const canvas = '[data-testid=whiteboard-canvas]';
const overview = '[data-testid=whiteboard-overview]';
const range = '[data-testid=whiteboard-visible-range]';
const note = '[data-testid=wb-element-note-c]';
const editor = `document.querySelector('${note} textarea')`;
const frame = (id, x, y, title) => ({
  id,
  x,
  y,
  title,
  kind: 'frame',
  width: 420,
  height: 250,
  text: '',
});
const sticky = (id, x, y, text, tone) => ({
  id,
  x,
  y,
  kind: 'sticky',
  width: 170,
  height: 120,
  text,
  tone,
});
const script = selector =>
  `document.querySelector(${JSON.stringify(selector)})`;

try {
  await runtime.start();
  const token = runtime.httpServer.sessionToken;
  const api = runtime.httpServer.apiBaseUrl;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const response = await fetch(`${api}/api/v4/whiteboards`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title: '发布演练白板',
      collaborators: [],
      elements: [
        frame('frame-a', 0, 0, '准备'),
        frame('frame-b', 1500, 330, '验证'),
        frame('frame-c', 3050, 720, '发布'),
        sticky('note-a', 24, 55, '整理接口契约', 'blue'),
        sticky('note-b', 1535, 390, '复核回归记录', 'green'),
        sticky('note-c', 3080, 790, '远端待办', 'amber'),
      ],
      embeddedEntities: [
        {
          id: 'task-card',
          entityId: 'fixture-task',
          entityType: 'task',
          x: 3290,
          y: 785,
          width: 172,
          title: '发布检查',
          subtitle: '演练任务',
          status: '待验证',
        },
      ],
    }),
  });
  assert.equal(response.status, 201);
  const {whiteboard} = await response.json();
  proxy = createStaticAndApiProxyServer(api, resolve(rendererDir));
  await new Promise(done => proxy.server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${proxy.server.address().port}`;
  chromium = await launchHeadlessChrome(findChromiumBinary(), profile);
  cdp = new CdpClient(chromium.wsUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  const pageErrors = [];
  cdp.on('Runtime.exceptionThrown', ({exceptionDetails}) =>
    pageErrors.push(exceptionDetails.text),
  );
  const resize = (width, height) =>
    cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  const wait = (condition, description = condition) =>
    waitForCondition(cdp, description, condition);
  const locate = selector =>
    cdp.evaluate(
      `(() => { const el=${script(selector)}; const r=el.getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height}; })()`,
    );
  const click = async (x, y) => {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
  };
  const press = async selector => {
    const r = await locate(selector);
    await click(r.x + r.width / 2, r.y + r.height / 2);
  };
  const drag = async (x, y, dx, dy) => {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: x + dx,
      y: y + dy,
      button: 'left',
      buttons: 1,
    });
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: x + dx,
      y: y + dy,
      button: 'left',
      clickCount: 1,
    });
  };
  const screenshot = async name => {
    const rect = await locate('.wb-page');
    const result = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: {...rect, scale: 1},
    });
    writeFileSync(
      join(artifacts, name + '.png'),
      Buffer.from(result.data, 'base64'),
    );
  };
  await resize(1440, 900);
  await cdp.send('Page.navigate', {
    url: `${origin}/?apiBaseUrl=${encodeURIComponent(origin)}&token=${encodeURIComponent(token)}`,
  });
  async function openBoard() {
    await wait(
      "Boolean(document.querySelector('[data-testid=sidebar-nav-whiteboards]'))",
    );
    await press('[data-testid=sidebar-nav-whiteboards]');
    await wait('Boolean(document.querySelector(".wb-board-open"))');
    await press('.wb-board-open');
    await wait(`Boolean(${script(canvas)} && ${editor})`);
  }
  await openBoard();
  await delay(300);
  if (mode === 'before') {
    await screenshot('改动前');
  } else {
    await wait(
      `Boolean(${script(range)} && ${script(range)}.getBoundingClientRect().width > 0)`,
    );
    assert.equal(
      await cdp.evaluate(`getComputedStyle(${script(canvas)}).backgroundImage`),
      'none',
    );
    await wait(
      "Boolean(document.querySelector('.wb-header [data-testid=quick-chat-trigger]'))",
    );
    assert.equal(
      await cdp.evaluate(`
      document.querySelector('.wb-header [data-testid=quick-chat-trigger]').getBoundingClientRect().bottom <=
      document.querySelector('.wb-overview').getBoundingClientRect().top
    `),
      true,
    );
    assert.deepEqual(
      await cdp.evaluate(
        `[...document.querySelectorAll(${JSON.stringify(overview + ' .wb-overview-item')})].map(el=>el.dataset.kind).sort()`,
      ),
      ['entity', 'frame', 'frame', 'frame', 'sticky', 'sticky', 'sticky'],
    );
    await screenshot('改动后-全览');
    const visibleRange = () => cdp.evaluate(`${script(range)}.outerHTML`);
    const initialRange = await visibleRange();
    for (let i = 0; i < 7; i++) await press('[title="放大"]');
    assert.notEqual(await visibleRange(), initialRange);
    const beforePan = await visibleRange();
    const stage = await locate(canvas);
    await drag(stage.x + 20, stage.y + 25, 96, 70);
    assert.notEqual(await visibleRange(), beforePan);
    const marker = overview + ' [data-kind=sticky][data-tone=amber]';
    await press(marker);
    await wait(
      `(() => { const note=(${editor}).getBoundingClientRect(), area=${script(canvas)}.getBoundingClientRect();return Math.abs(note.x+note.width/2-area.x-area.width/2)<18; })()`,
      '点击缩略图定位远端便签',
    );
    const far = await cdp.evaluate(
      `(() => {const r=(${editor}).getBoundingClientRect();return {x:r.x,y:r.y};})()`,
    );
    await click(far.x + 12, far.y + 9);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'End',
      code: 'End',
      windowsVirtualKeyCode: 35,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'End',
      code: 'End',
      windowsVirtualKeyCode: 35,
    });
    await cdp.send('Input.insertText', {text: '完成'});
    await wait(`(${editor}).value.includes('完成')`);
    await screenshot('改动后-远端定位');
    await press('.wb-tray-toggle');
    const desktopTray = await locate('.wb-tray');
    const desktopCanvas = await locate(canvas);
    assert.ok(desktopCanvas.x + desktopCanvas.width <= desktopTray.x + 1);
    await resize(650, 900);
    await wait(
      `(() => {
      const visible = document.activeElement === (${editor});
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      const editorBounds=(${editor}).getBoundingClientRect();
      const area=bounds('${canvas}'), toolbar=bounds('.wb-toolbar'), tray=bounds('.wb-tray');
      return visible && editorBounds.top>=area.top-1 && editorBounds.bottom<=area.bottom+1 &&
        editorBounds.left>=area.left-1 && editorBounds.right<=area.right+1 &&
        area.bottom<=toolbar.top+1 && toolbar.bottom<=tray.top+1;
    })()`,
      '窄视口托盘与工具区在编辑区外',
    );
    await screenshot('改动后-窄屏编辑');
    await resize(1440, 900);
    await press('.wb-tray-heading button');
    await press(marker);
    const handle = await cdp.evaluate(
      `(() => {const r=document.querySelector('${note} .wb-item-head').getBoundingClientRect();return {x:r.x,y:r.y};})()`,
    );
    await drag(handle.x + 8, handle.y + 5, 65, 25);
    let stored;
    for (let attempt = 0; attempt < 40; attempt++) {
      stored = (
        await (
          await fetch(`${api}/api/v4/whiteboards/${whiteboard.id}`, {headers})
        ).json()
      ).whiteboard.elements.find(item => item.id === 'note-c');
      if (stored.x !== 3080 && stored.text.includes('完成')) break;
      await delay(150);
    }
    assert.ok(stored.x !== 3080 && stored.text.includes('完成'));
    await cdp.send('Page.reload');
    await openBoard();
    assert.equal(await cdp.evaluate(`(${editor}).value`), stored.text);
    assert.equal(
      await cdp.evaluate(
        `Number.parseFloat(document.querySelector('${note}').style.left)`,
      ),
      stored.x,
    );
    console.log(
      '通过：全览与远端定位、平移与缩放、窄屏托盘编辑、实际拖拽及重载保留',
    );
  }
  assert.deepEqual(pageErrors, []);
} finally {
  cdp?.close();
  chromium?.proc.kill();
  if (proxy) {
    for (const res of proxy.openRes) res.end();
    proxy.server.closeAllConnections();
    await new Promise(done => proxy.server.close(done));
  }
  await runtime.stop();
  for (const directory of [dataDir, profile]) {
    try {
      rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 120,
      });
    } catch {
      // Chromium may still hold the temp profile briefly on Windows.
    }
  }
}
