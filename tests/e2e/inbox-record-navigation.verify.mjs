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
} from '../../scripts/verify-ui-probe.mjs';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

const [, , rendererPath, evidencePath, mode] = process.argv;
assert.ok(rendererPath && evidencePath);
const evidence = resolve(evidencePath);
mkdirSync(evidence, {recursive: true});
const dataDir = mkdtempSync(join(tmpdir(), 'forge-inbox-fixture-'));
const profile = mkdtempSync(join(tmpdir(), 'forge-inbox-chromium-'));
const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
let frame;
let browser;
let cdp;
const taskTitle = '核对发布记录';
const meetingTitle = '发布复盘会议';
const actionTitle = '补齐发布回归摘要';

try {
  await runtime.start();
  const {apiBaseUrl, sessionToken} = runtime.httpServer;
  async function post(path, body) {
    const response = await globalThis.fetch(apiBaseUrl + '/api/v4/' + path, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + sessionToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok);
    return response.json();
  }
  const {task} = await post('tasks', {
    title: taskTitle,
    description: '演练目标记录',
  });
  await post('tasks', {
    title: '另一条无关任务',
    description: '验证不会落到任务列表',
  });
  const {meeting} = await post('meetings', {
    title: meetingTitle,
    status: 'scheduled',
    participants: [],
    scheduledStart: '2026-11-29T09:00:00Z',
    scheduledEnd: '2026-11-29T10:00:00Z',
  });
  function item(id, title, entityType = null, entityId = null) {
    return runtime.store.suite.createInboxItem({
      id,
      title,
      body: '演练通知正文',
      category: 'reviews',
      sourceLabel: '发布演练',
      entityType,
      entityId,
    });
  }
  const taskItem = item('inbox-fixture-task', '任务待核对', 'task', task.id);
  const meetingItem = item(
    'inbox-fixture-meeting',
    '会议待核对',
    'meeting',
    meeting.id,
  );
  const actionItem = item('inbox-fixture-action', actionTitle);
  const missingItem = item(
    'inbox-fixture-missing',
    '来源已移除',
    'task',
    'missing-task',
  );
  frame = createStaticAndApiProxyServer(apiBaseUrl, resolve(rendererPath));
  await new Promise(done => frame.server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + frame.server.address().port;
  browser = await launchHeadlessChrome(findChromiumBinary(), profile);
  cdp = new CdpClient(browser.wsUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const errors = [];
  cdp.on('Runtime.exceptionThrown', ({exceptionDetails}) =>
    errors.push(exceptionDetails.text),
  );
  const q = selector =>
    'document.querySelector(' + JSON.stringify(selector) + ')';
  const wait = (expr, description) => waitForCondition(cdp, description, expr);
  const click = async selector => {
    assert.ok(
      await cdp.evaluate(
        `(() => { const found=${q(selector)}; found?.click(); return Boolean(found); })()`,
      ),
      selector,
    );
  };
  async function action(selector, pattern) {
    const expression = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(el=>${pattern}.test(el.textContent.trim())&&!el.disabled)`;
    await wait(`Boolean(${expression})`, '操作可点击');
    await cdp.evaluate(`(${expression}).click()`);
  }
  async function screenshot(name) {
    const clip = await cdp.evaluate(`(() => {
      const r=document.querySelector('.mpw-center-col').getBoundingClientRect();
      return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};
    })()`);
    const {data} = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip,
    });
    writeFileSync(join(evidence, name + '.png'), Buffer.from(data, 'base64'));
  }
  const row = record => `[data-testid="inbox-item-${record.id}"]`;
  const active = record => row(record) + ' [aria-expanded=true]';
  const within = (page, title) =>
    `${q('[data-testid=engineering-' + page + '-view]')}?.textContent.includes(${JSON.stringify(title)})`;
  const path = (page, id) =>
    `location.hash === ${JSON.stringify('#' + page + '/' + id)}`;
  const openRow = async record => click(row(record) + ' .eng-inbox-summary');
  async function backTo(record) {
    await click('[title="后退"]');
    await wait(
      `${path('attention', record.id)} && Boolean(${q(active(record))})`,
      '返回原来的收件箱记录',
    );
  }
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.navigate', {
    url: `${origin}/?apiBaseUrl=${encodeURIComponent(origin)}&token=${encodeURIComponent(sessionToken)}`,
  });
  await wait(
    `Boolean(${q('[data-testid=sidebar-nav-attention]')})`,
    '侧栏已加载',
  );
  await click('[data-testid=sidebar-nav-attention]');
  await wait(`${q(row(taskItem))}?.dataset.unread === "true"`, '原通知未读');
  await openRow(taskItem);
  await wait(
    `${q(row(taskItem))}?.dataset.unread === "false"`,
    '打开通知后已读',
  );
  await action(
    row(taskItem) + ' .eng-inbox-actions button',
    /^(前往|打开)任务/,
  );
  await wait(within('tasks', taskTitle), '打开任务工作区');
  if (mode === 'before') {
    await screenshot('改动前-任务列表');
  }
  await wait(path('tasks', task.id), '任务已打开到准确记录 ID');
  assert.equal(await cdp.evaluate(within('tasks', '另一条无关任务')), false);
  assert.ok(
    await cdp.evaluate(`(() => {
    const status=[...document.querySelectorAll('[data-testid=engineering-tasks-view] select')].find(select=>select.querySelector('option[value=in_review]'));
    if(!status)return false;
    status.value='in_review';
    status.dispatchEvent(new Event('change',{bubbles:true}));
    return true;
  })()`),
  );
  for (
    let i = 0;
    i < 40 && runtime.store.suite.getTask(task.id)?.status !== 'in_review';
    i++
  )
    await delay(100);
  assert.equal(runtime.store.suite.getTask(task.id)?.status, 'in_review');
  await screenshot('改动后-任务记录');
  await backTo(taskItem);
  await wait(
    `${q(row(taskItem) + ' .eng-inbox-linked-title')}?.textContent === ${JSON.stringify(taskTitle)}`,
    '返回时来源详情可用',
  );
  await action(row(taskItem) + ' .eng-inbox-actions button', /^标为已处理$/);
  await wait(`${q(row(taskItem))}?.dataset.resolved === "true"`, '通知已处理');
  assert.equal(runtime.store.suite.getInboxItem(taskItem.id)?.resolved, true);
  await screenshot('返回并处理');
  await openRow(meetingItem);
  await action(
    row(meetingItem) + ' .eng-inbox-actions button',
    /^(前往|打开)会议/,
  );
  await wait(
    `${path('meetings', meeting.id)} && ${within('meetings', meetingTitle)}`,
    '打开准确会议记录',
  );
  await backTo(meetingItem);
  await openRow(missingItem);
  await wait(
    `${q(row(missingItem) + ' .eng-inbox-detail')}?.textContent.includes("关联记录不可用")`,
    '不存在的来源有反馈',
  );
  assert.equal(
    await cdp.evaluate(
      `[...document.querySelectorAll(${JSON.stringify(row(missingItem) + ' .eng-inbox-actions button')})].some(el=>/^(前往|打开)任务/.test(el.textContent.trim()))`,
    ),
    false,
  );
  await openRow(actionItem);
  await action(row(actionItem) + ' .eng-inbox-actions button', /^转为任务$/);
  await action('.eng-inbox-notice button', /^(前往|打开)任务/);
  const created = runtime.store.suite
    .listTasks()
    .find(item => item.title === actionTitle);
  assert.ok(created);
  await wait(
    `${path('tasks', created.id)} && ${within('tasks', actionTitle)}`,
    '转办后进入新建的任务',
  );
  await backTo(actionItem);
  await cdp.send('Page.reload');
  await wait(`Boolean(${q(active(actionItem))})`, '重载仍返回转办来源');
  assert.deepEqual(errors, []);
  console.log(
    '通过：关联任务和会议、转办新任务、后退恢复、已读与处理保存、无效来源和重载',
  );
} finally {
  await cdp?.send('Browser.close', {}, 2_000).catch(() => undefined);
  cdp?.close();
  browser?.proc.kill();
  if (frame) {
    for (const socket of frame.tunnels) socket.destroy();
    for (const res of frame.openRes) res.end();
    frame.server.closeAllConnections();
    await new Promise(done => frame.server.close(done));
  }
  await runtime.stop();
  for (const path of [dataDir, profile]) {
    try {
      rmSync(path, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 120,
      });
    } catch {
      /* Chromium can hold the temporary profile briefly. */
    }
  }
}
