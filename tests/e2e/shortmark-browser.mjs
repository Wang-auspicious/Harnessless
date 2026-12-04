import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {Buffer} from 'node:buffer';
import {setTimeout as delay} from 'node:timers/promises';
import {
  CdpClient,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
} from '../../scripts/verify-ui-probe.mjs';
const [exe, out] = process.argv.slice(2);
if (!exe || !out) throw Error('需要原生候选程序和保存目录');
const scratch = await mkdtemp(join(tmpdir(), 'shortmark-ui-'));
const bind = createServer();
await new Promise(r => bind.listen(0, '127.0.0.1', r));
const port = bind.address().port;
await new Promise(r => bind.close(r));
const origin = 'http://127.0.0.1:' + port;
let service, chrome, cdp;
const receipts = [];
async function start() {
  service = spawn(
    resolve(exe),
    ['-addr', '127.0.0.1:' + port, '-db', join(scratch, 'bookmarks.sqlite')],
    {stdio: 'ignore', windowsHide: true},
  );
  for (let i = 0; i < 65; i++) {
    if (service.exitCode !== null) throw Error('短链服务提前退出');
    const response = await globalThis.fetch(origin).catch(() => null);
    if (response?.ok) return;
    await delay(150);
  }
  throw Error('短链服务未就绪');
}
async function stop() {
  if (service && service.exitCode === null) {
    const exited = new Promise(r => service.once('exit', r));
    service.kill();
    await exited;
  }
}
try {
  await start();
  chrome = await launchHeadlessChrome(
    findChromiumBinary(),
    join(scratch, 'chrome'),
  );
  cdp = new CdpClient(chrome.wsUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const errors = [];
  cdp.on('Runtime.exceptionThrown', p => errors.push(p.exceptionDetails.text));
  const q = id =>
    'document.querySelector(' +
    JSON.stringify('[data-testid="' + id + '"]') +
    ')';
  const wait = (expr, label) =>
    waitForCondition(cdp, label, 'Boolean(' + expr + ')', 18000);
  const click = expr => cdp.evaluate('(' + expr + ').click()');
  const fill = async (id, value) =>
    cdp.evaluate(
      '(()=>{const e=' +
        q(id) +
        ';Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),"value").set.call(e,' +
        JSON.stringify(value) +
        ');e.dispatchEvent(new Event("input",{bubbles:true}));})()',
    );
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const load = async () => {
    await cdp.send('Page.navigate', {url: origin});
    await wait(q('shortcut-new'), '实际首页');
  };
  await load();
  await click(q('shortcut-new'));
  await wait(q('shortcut-form'), '新建表单');
  await fill('shortcut-name', 'review-desk');
  await fill('shortcut-link', origin + '/handbook');
  await fill('shortcut-title', '协作交付手册');
  await click(q('shortcut-save'));
  await wait(
    q('shortcut-list') + '?.innerText.includes("协作交付手册")',
    '页面保存了书签',
  );
  receipts.push('通过真实表单创建名称、网址与中文标题');
  const row = 'document.querySelector(\'[data-testid^="shortcut-item-"]\')';
  await click(row);
  await wait(
    q('shortcut-detail-title') + '?.textContent.includes("协作交付手册")',
    '打开真实详情',
  );
  const edit = 'document.querySelector(\'[aria-label="编辑书签"]\')';
  await click(edit);
  await fill('shortcut-title', '协作交付手册（复核）');
  await click(q('shortcut-save'));
  await wait(
    q('shortcut-list') + '?.innerText.includes("协作交付手册（复核）")',
    '保存后可再次编辑',
  );
  receipts.push('保存后编辑同一书签，列表显示第二次修改的标题');
  const redirect = await globalThis.fetch(origin + '/s/review-desk', {
    redirect: 'manual',
  });
  assert.equal(redirect.status, 307);
  assert.equal(redirect.headers.get('location'), origin + '/handbook');
  receipts.push('服务返回 307 和已保存的目标网址');
  await stop();
  await start();
  await load();
  await wait(row, '重启后读取 SQLite');
  await click(row);
  await wait(
    q('shortcut-detail-title') +
      '?.textContent.includes("协作交付手册（复核）")',
    '重启后保留第二次保存的标题',
  );
  await wait(
    'Number(' + q('shortcut-view-count') + '?.textContent)>0',
    '访问次数在重启后保留',
  );
  receipts.push('服务进程重启后重新打开，标题、网址与真实点击次数仍然存在');
  const shot = await cdp.send('Page.captureScreenshot', {format: 'png'});
  await writeFile(
    join(out, 'Windows书签浏览器.png'),
    Buffer.from(shot.data, 'base64'),
  );
  assert.deepEqual(errors, []);
  await writeFile(
    join(out, 'Windows书签浏览器.json'),
    JSON.stringify(
      {
        通过: true,
        程序SHA256: createHash('sha256')
          .update(await readFile(exe))
          .digest('hex'),
        真实操作: receipts,
        页面异常: errors,
      },
      null,
      2,
    ),
  );
} catch (error) {
  let excerpt = '';
  if (cdp)
    excerpt = await cdp
      .evaluate('document.body.innerText.slice(0,1000)')
      .catch(() => '');
  await writeFile(
    join(out, 'Windows书签失败记录.json'),
    JSON.stringify(
      {通过: false, 已完成: receipts, 错误: String(error), 页面: excerpt},
      null,
      2,
    ),
  );
  throw error;
} finally {
  cdp?.close();
  chrome?.proc.kill();
  await stop();
}
