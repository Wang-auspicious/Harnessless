import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import console from 'node:console';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {setTimeout as delay} from 'node:timers/promises';
import {URL} from 'node:url';
import {
  CdpClient,
  createStaticAndApiProxyServer,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
} from '../../scripts/verify-ui-probe.mjs';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

const [, , rendererDir, artifactDir, mode] = process.argv;
const entityMode = mode === 'entities' || mode === 'entities-before';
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
  async function request(path, method, body) {
    const response = await fetch(`${api}/api/v4/${path}`, {
      method,
      headers,
      body: body && JSON.stringify(body),
    });
    assert.ok(response.ok, `${method} ${path} returned ${response.status}`);
    return response.json();
  }
  const task = entityMode
    ? (
        await request('tasks', 'POST', {
          title: '真实发布任务',
          priority: 'high',
          assigneeName: '演练人员',
        })
      ).task
    : null;
  const meeting = entityMode
    ? (
        await request('meetings', 'POST', {
          title: '真实发布会议',
          status: 'scheduled',
          scheduledStart: '2026-11-29T12:00:00.000Z',
          scheduledEnd: '2026-11-29T13:00:00.000Z',
          participants: [],
        })
      ).meeting
    : null;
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
          entityId: task?.id ?? 'fixture-task',
          entityType: 'task',
          x: 3290,
          y: 785,
          width: 172,
          title: '发布检查',
          subtitle: '演练任务',
          status: '待验证',
        },
        ...(meeting
          ? [
              {
                id: 'meeting-card',
                entityId: meeting.id,
                entityType: 'meeting_decision',
                x: 65,
                y: 380,
                width: 200,
                title: '插入时的会议标题',
                subtitle: '旧参会信息',
                status: '旧状态',
              },
            ]
          : []),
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
  const screenshot = async (name, selector = '.wb-page', scale = 1) => {
    const rect = await locate(selector);
    const result = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: {...rect, scale},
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
    await wait(
      "Boolean(document.querySelector('[data-testid=board-view-toggle]'))",
    );
    await press('[data-testid=board-view-toggle]');
    await wait(`Boolean(${script(canvas)} && ${editor})`);
  }
  let initialTaskRequest;
  let holdInitialTask = mode === 'entities';
  if (holdInitialTask) {
    await wait(
      "Boolean(document.querySelector('[data-testid=sidebar-nav-whiteboards]'))",
    );
    cdp.on('Fetch.requestPaused', ({requestId, request}) => {
      if (!holdInitialTask) return;
      if (
        new URL(request.url).pathname === '/api/v4/tasks' &&
        request.method === 'GET'
      ) {
        initialTaskRequest = requestId;
      } else {
        void cdp
          .send('Fetch.continueRequest', {requestId})
          .catch(() => undefined);
      }
    });
    await cdp.send('Fetch.enable', {
      patterns: [{urlPattern: '*'}],
    });
  }
  await openBoard();
  if (holdInitialTask) {
    await wait(
      'Boolean(document.querySelector("[data-testid=wb-entity-task-card] [data-source=loading]"))',
    ).catch(async error => {
      const status = await cdp.evaluate(
        'document.querySelector("[data-testid=wb-entity-task-card] .suite-pill")?.outerHTML',
      );
      throw new Error(
        `${error.message}, captured=${Boolean(initialTaskRequest)}, status=${status}`,
      );
    });
    assert.ok(initialTaskRequest);
    holdInitialTask = false;
    await cdp.send('Fetch.continueRequest', {requestId: initialTaskRequest});
    await cdp.send('Fetch.disable');
  }
  await delay(300);
  if (entityMode) {
    const taskCard = '[data-testid=wb-entity-task-card]';
    const meetingCard = '[data-testid=wb-entity-meeting-card]';
    const contains = (selector, text) =>
      `${script(selector)}?.textContent.includes(${JSON.stringify(text)})`;
    await wait(contains(taskCard, '真实发布任务'));
    await wait(contains(meetingCard, '真实发布会议'));
    if (mode === 'entities') {
      assert.equal(
        await cdp.evaluate(
          `${script(taskCard + ' .wb-item-head > span')}.textContent`,
        ),
        '任务',
      );
      assert.equal(
        await cdp.evaluate(
          `${script(meetingCard + ' .wb-item-head > span')}.textContent`,
        ),
        '会议',
      );
    }
    if (mode === 'entities-before') {
      await screenshot('改动前');
    }
    const target = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
    const second = await cdp.send('Target.createTarget', {
      url: 'about:blank',
      background: true,
    });
    const hide = async () => {
      await cdp.send('Target.activateTarget', {targetId: second.targetId});
      await wait('document.hidden', '另一标签在前台');
    };
    const reveal = async () => {
      await cdp.send('Target.activateTarget', {targetId: target});
      await wait('!document.hidden', '白板回到前台');
    };
    await hide();
    await request(`tasks/${task.id}`, 'PATCH', {
      title: '已重命名任务',
      status: 'done',
    });
    await request(`meetings/${meeting.id}`, 'PATCH', {
      title: '已重命名会议',
      status: 'ended',
    });
    await reveal();
    await wait(contains(taskCard, '已重命名任务'), '回焦读取任务的新标题');
    await wait(contains(meetingCard, '已重命名会议'), '回焦读取会议的新标题');
    await wait(contains(taskCard, '已完成'));
    await wait(contains(meetingCard, '已记录'));
    await screenshot('已重命名');
    await screenshot('任务卡更新', taskCard, 3);
    await screenshot('会议卡更新', meetingCard, 3);
    const taskTitle = `${taskCard} .wb-entity-link`;
    const meetingTitle = `${meetingCard} .wb-entity-link`;
    const checkBoard = () =>
      wait(
        `location.hash === ${JSON.stringify('#whiteboards/' + whiteboard.id)} && Boolean(${script(canvas)})`,
        '返回原白板',
      );
    await press(taskTitle);
    await wait(
      `location.hash === ${JSON.stringify('#tasks/' + task.id)} && ${contains('[data-testid=engineering-tasks-view]', '已重命名任务')}`,
      '打开正确任务',
    );
    await press('[title=后退]');
    await checkBoard();
    await wait(
      'Boolean(document.querySelector(".wb-quick-ask-slot [data-testid=quick-chat-trigger]"))',
    );
    await wait(contains(meetingTitle, '已重命名会议'));
    await press(meetingTitle);
    await wait(
      `location.hash === ${JSON.stringify('#meetings/' + meeting.id)} && ${contains('[data-testid=engineering-meetings-view]', '已重命名会议')}`,
      '打开正确会议',
    );
    await press('[title=后退]');
    await checkBoard();
    await wait(contains(taskTitle, '已重命名任务'));
    const handle = await locate(taskCard + ' .wb-item-head span');
    await drag(handle.x + 2, handle.y + 2, -28, -14);
    async function savedBoard() {
      return (await request(`whiteboards/${whiteboard.id}`, 'GET')).whiteboard;
    }
    let moved;
    for (let attempt = 0; attempt < 35; attempt++) {
      moved = (await savedBoard()).embeddedEntities.find(
        item => item.id === 'task-card',
      );
      if (moved.x !== 3290) break;
      await delay(120);
    }
    assert.notEqual(moved.x, 3290);
    await press('.wb-tray-toggle');
    assert.ok(
      await cdp.evaluate(`(() => {
      const card=[...document.querySelectorAll('.wb-tray-card')].find(btn=>btn.textContent.includes('已重命名任务'));
      card?.click();return Boolean(card);
    })()`),
      '可以从实体托盘新增实际任务卡',
    );
    await wait(
      'document.querySelectorAll(".wb-entity[data-entity=task]").length===2',
    );
    let blockTasks = true;
    cdp.on('Fetch.requestPaused', event => {
      const fail =
        blockTasks && new URL(event.request.url).pathname === '/api/v4/tasks';
      void cdp
        .send(
          fail ? 'Fetch.failRequest' : 'Fetch.continueRequest',
          fail
            ? {requestId: event.requestId, errorReason: 'Failed'}
            : {requestId: event.requestId},
        )
        .catch(() => undefined);
    });
    await cdp.send('Fetch.enable', {
      patterns: [{urlPattern: '*/api/v4/tasks'}],
    });
    await hide();
    await reveal();
    await wait(contains(taskCard, '暂时无法读取来源'));
    await wait(contains(meetingTitle, '已重命名会议'));
    await wait(`!${script(taskTitle)}`);
    blockTasks = false;
    await hide();
    await request(`tasks/${task.id}`, 'DELETE');
    await request(`meetings/${meeting.id}`, 'DELETE');
    await reveal();
    await wait(contains(taskCard, '来源已不存在'));
    await wait(contains(meetingCard, '来源已不存在'));
    await wait(`!${script(taskTitle)} && !${script(meetingTitle)}`);
    await cdp.send('Page.reload');
    await checkBoard();
    await wait(contains(taskCard, '来源已不存在'));
    assert.equal(
      await cdp.evaluate(`Number.parseFloat(${script(taskCard)}.style.left)`),
      moved.x,
    );
    assert.equal((await savedBoard()).embeddedEntities.length, 3);
    await screenshot('来源删除后');
    await cdp.send('Target.closeTarget', {targetId: second.targetId});
    console.log(
      '通过：真实来源、回焦更新、双向返回、拖拽保存、新增卡、不可用与删除状态及重载',
    );
  } else if (mode === 'before') {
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
  await cdp?.send('Browser.close', {}, 2_000).catch(() => undefined);
  cdp?.close();
  chromium?.proc.kill();
  if (proxy) {
    for (const socket of proxy.tunnels) socket.destroy();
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
