import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {mock} from 'node:test';
import {
  CdpClient,
  createStaticAndApiProxyServer,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
} from '../../scripts/verify-ui-probe.mjs';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

const renderer = resolve(process.argv[2] || 'dist/renderer');
const evidence = resolve(process.argv[3] || 'evidence/phase-0/tasks');
mkdirSync(evidence, {recursive: true});
const root = mkdtempSync(join(tmpdir(), 'tasks-zero-form-'));
const runtime = new ForgeRuntime({
  dataDir: join(root, 'data'),
  seedDemoOnEmpty: false,
});
let cdp, browser, frame;
try {
  await runtime.start();
  const {apiBaseUrl, sessionToken} = runtime.httpServer;
  async function post(path, body) {
    const result = await globalThis.fetch(apiBaseUrl + '/api/v4/' + path, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + sessionToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const payload = await result.json();
    assert.ok(result.ok, JSON.stringify(payload));
    return payload;
  }
  const repo = join(root, 'Ledger');
  mkdirSync(repo);
  writeFileSync(join(repo, 'balance.ts'), 'export const balance = 0;');
  writeFileSync(
    join(repo, 'check.mjs'),
    "import assert from 'node:assert/strict'; import {balance} from '../../verify/balance.ts'; assert.equal(balance, 42);\n",
  );
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({scripts: {test: 'node check.mjs'}}),
  );
  const {session} = await post('onboard-folder', {
    folderPath: repo,
    title: '结算服务',
  });
  const {task} = await post('tasks', {
    sessionId: session.id,
    title: '核对结算余额',
    description: '核对 balance.ts 的舍入边界。',
    priority: 'high',
  });
  await post('tasks', {
    sessionId: session.id,
    title: '补齐结算回归',
    description: '覆盖 balance.ts 的月末结转。',
    priority: 'medium',
    status: 'in_review',
    assigneeVendor: 'gemini',
    assigneeName: 'Gemini QA',
  });
  const demo = join(root, 'demo-workspaces', 'sdlc-v4-demo-fixture');
  mkdirSync(demo, {recursive: true});
  await post('onboard-folder', {folderPath: demo, title: '临时演练'});
  frame = createStaticAndApiProxyServer(apiBaseUrl, renderer);
  await new Promise(done => frame.server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + frame.server.address().port;
  browser = await launchHeadlessChrome(
    findChromiumBinary(),
    join(root, 'profile'),
  );
  cdp = new CdpClient(browser.wsUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const errors = [];
  cdp.on('Runtime.exceptionThrown', event =>
    errors.push(
      event.exceptionDetails.exception?.description ??
        event.exceptionDetails.text,
    ),
  );
  cdp.on('Runtime.consoleAPICalled', event => {
    if (event.type === 'error')
      errors.push(
        event.args.map(arg => arg.value ?? arg.description).join(' '),
      );
  });
  const wait = (expr, label, timeout) =>
    waitForCondition(cdp, label, expr, timeout);
  const click = selector =>
    cdp.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const screenshot = async name => {
    const {data} = await cdp.send('Page.captureScreenshot', {format: 'png'});
    writeFileSync(join(evidence, name + '.png'), Buffer.from(data, 'base64'));
  };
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
    'Boolean(document.querySelector("[data-testid=sidebar-nav-tasks]"))',
    '任务入口',
  );
  await click('[data-testid=sidebar-nav-tasks]');
  await wait(
    'Boolean(document.querySelector(".engineering-task-card"))',
    '实际任务卡',
  );
  const cells = [];
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
  ]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    for (const theme of ['light', 'dark']) {
      if (
        (await cdp.evaluate('document.documentElement.dataset.theme')) !== theme
      )
        await click('#theme-toggle');
      await wait(
        `document.documentElement.dataset.theme === "${theme}"`,
        '切换主题',
      );
      await cdp.evaluate(
        `(async () => {
          await document.fonts.ready;
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming()?.endTime)).map(a => a.finished));
        })()`,
      );
      const metrics = await cdp.evaluate(`(() => {
        const cards=[...document.querySelectorAll('.engineering-task-card')];
        const area=document.querySelector('.engineering-task-body').getBoundingClientRect();
        const button=getComputedStyle(cards[0].querySelector('.is-primary'));
        const luminance=color=>color.match(/[0-9.]+/g).slice(0,3).map(s=>Number(s)/255).map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4).reduce((sum,n,i)=>sum+n*[0.2126,0.7152,0.0722][i],0);
        const bg=luminance(button.backgroundColor),fg=luminance(button.color);
        return {buttonContrast:(Math.max(bg,fg)+0.05)/(Math.min(bg,fg)+0.05), cards:cards.length, allFormControls:cards.reduce((n,c)=>n+c.querySelectorAll('input,select,textarea').length,0),
          projectSelects:document.querySelectorAll('.engineering-task-card select[data-testid^="task-project-"]').length,
          scopeInputs:document.querySelectorAll('.engineering-task-card input[data-testid^="task-scope-"]').length,
          outside:cards.filter(c=>{const r=c.getBoundingClientRect();return r.left<area.left-1||r.right>area.right+1;}).length};
      })()`);
      assert.equal(metrics.cards, 2);
      assert.ok(metrics.buttonContrast >= 4.5, JSON.stringify(metrics));
      assert.equal(
        metrics.allFormControls +
          metrics.projectSelects +
          metrics.scopeInputs +
          metrics.outside,
        0,
      );
      const name = `tasks-${width}x${height}-${theme}`;
      await screenshot(name);
      cells.push({width, height, theme, ...metrics, screenshot: name + '.png'});
    }
  }
  await click('#task-title-' + task.id);
  await wait(
    'Boolean(document.querySelector("[data-testid=task-detail-drawer]"))',
    '任务详情抽屉',
  );
  assert.equal(
    await cdp.evaluate(
      'document.querySelector("[data-testid=task-advanced]").open',
    ),
    false,
  );
  await click('[data-testid=task-advanced] summary');
  const options = await cdp.evaluate(
    `[...document.querySelector('[data-testid="task-project-${task.id}"]').options].map(o=>o.textContent)`,
  );
  assert.equal(options.length, 2);
  assert.ok(
    options.every(option => !/demo-workspaces|sdlc-v4-demo-/i.test(option)),
  );
  assert.equal(
    await cdp.evaluate(
      `document.querySelector('[data-testid="task-scope-${task.id}"]').value`,
    ),
    'balance.ts',
  );
  await screenshot('task-details');
  await click('.engineering-task-drawer .engineering-task-heading button');
  assert.deepEqual(runtime.store.suite.getTask(task.id).authorizedPaths, []);
  const model = mock.method(
    runtime.master.gateway,
    'invokeAgentModel',
    async () => ({
      mode: 'live-api',
      modelLabel: 'Fixture transport',
      providerName: 'Fixture',
      text: JSON.stringify([
        {path: 'balance.ts', content: 'export const balance = 42;\n'},
      ]),
    }),
  );
  const dispatchSelector = '[data-testid="task-dispatch-' + task.id + '"]';
  assert.match(
    await cdp.evaluate(
      `document.querySelector('${dispatchSelector}').getAttribute('aria-label')`,
    ),
    /授权.*balance\.ts/,
  );
  await click(dispatchSelector);
  await wait(
    `Boolean(document.querySelector('[data-testid="task-artifact-${task.id}"]'))`,
    '单击授权后通过真实 Git 与测试验证',
    90_000,
  ).catch(error => {
    throw new Error(
      runtime.store.suite.getTask(task.id).dispatchOutput || error.message,
      {cause: error},
    );
  });
  assert.equal(model.mock.callCount(), 1);
  assert.equal(
    await cdp.evaluate(
      `document.querySelector('[data-testid="task-card-${task.id}"] .engineering-task-assignee').textContent.trim()`,
    ),
    'Fixture transport',
  );
  const dispatched = runtime.store.suite.getTask(task.id);
  assert.deepEqual(dispatched.authorizedPaths, ['balance.ts']);
  assert.equal(dispatched.dispatchRun.artifact.verification.exitCode, 0);
  await cdp.evaluate(
    "[...document.querySelectorAll('.suite-header button')].find(b => /^(表格|Table)$/.test(b.textContent.trim())).click()",
  );
  await wait(
    'Boolean(document.querySelector(".engineering-task-table tbody tr"))',
    '任务表格',
  );
  const tableControls = await cdp.evaluate(
    'document.querySelectorAll(".engineering-task-table tbody :is(input,select,textarea)").length',
  );
  assert.equal(tableControls, 0);
  await cdp.evaluate(
    "[...document.querySelectorAll('.suite-header button')].find(b=>b.textContent.includes('新建任务')).click()",
  );
  const form = '[data-testid=tasks-create-form]';
  await wait(
    `Boolean(document.querySelector('${form} input'))`,
    '打开新建任务',
  );
  assert.equal(
    await cdp.evaluate(
      `document.querySelectorAll('${form} :is(input,textarea,select)').length`,
    ),
    1,
  );
  await cdp.evaluate(`(() => {
    const input = document.querySelector('${form} input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '手动复核 balance.ts');
    input.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  await click(form + ' button[type=submit]');
  await wait(
    "document.querySelector('.engineering-task-table').textContent.includes('手动复核 balance.ts')",
    '新任务已创建',
  );
  const manual = runtime.store.suite
    .listTasks()
    .find(record => record.title === '手动复核 balance.ts');
  assert.equal(manual.sessionId, session.id);
  assert.deepEqual(manual.proposedPaths, ['balance.ts']);
  assert.deepEqual(manual.authorizedPaths, []);
  assert.equal(manual.assigneeVendor, 'unassigned');
  assert.deepEqual(errors, []);
  writeFileSync(
    join(evidence, 'probe.json'),
    JSON.stringify(
      {
        cells,
        tableControls,
        titleOnlyCreation: true,
        dispatch: {
          model: 'fixture',
          clicks: 1,
          authorizedPaths: dispatched.authorizedPaths,
          command: dispatched.dispatchRun.artifact.verification.command,
          exitCode: dispatched.dispatchRun.artifact.verification.exitCode,
        },
        workspaceOptions: options.length - 1,
        demoOptions: 0,
        errors,
      },
      null,
      2,
    ) + '\n',
  );
} finally {
  if (browser && browser.proc.exitCode === null) {
    const exited = once(browser.proc, 'exit');
    if (cdp) await cdp.send('Browser.close').catch(() => browser.proc.kill());
    else browser.proc.kill();
    await exited;
  }
  cdp?.close();
  if (frame) {
    for (const socket of frame.tunnels) socket.destroy();
    for (const response of frame.openRes) response.end();
    frame.server.closeAllConnections();
    await new Promise(done => frame.server.close(done));
  }
  await runtime.stop();
  rmSync(root, {recursive: true, force: true, maxRetries: 8, retryDelay: 200});
}
