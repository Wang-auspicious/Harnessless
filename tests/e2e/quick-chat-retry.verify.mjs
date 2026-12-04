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
import {BOT_INBOX_SESSION_ID} from '../../src/shared/bot-chat.ts';

const [, , renderer, evidence, mode] = process.argv;
assert.ok(renderer && evidence);
mkdirSync(evidence, {recursive: true});
const scratch = mkdtempSync(join(tmpdir(), 'forge-quick-chat-retry-'));
const runtime = new ForgeRuntime({
  dataDir: join(scratch, 'data'),
  seedDemoOnEmpty: false,
});
const sourceA = '发布验收';
const sourceB = '文档整理';
const question = '这条记录需要检查什么？';
const pendingText = '请说明当前状态。';
const replacement = '只列验收范围。';
const modelFailure = '请确认复核步骤。';
const output = [];
const browsers = [];
const invocations = [];
let proxy;
let release;

try {
  await runtime.start();
  const first = runtime.store.suite.createTask({
    title: sourceA,
    description: '仅检查签字记录',
  });
  const second = runtime.store.suite.createTask({
    title: sourceB,
    description: '仅整理目录',
  });
  runtime.master.gateway.invokeAgentModel = async input => {
    assert.equal(input.toolFree, true);
    assert.equal(input.enableTools, false);
    assert.equal(input.cwd, undefined);
    const {pageSource, question: text} = JSON.parse(input.userPrompt);
    invocations.push({source: pageSource.recordId, text});
    const number = invocations.length;
    if (text === pendingText) {
      await new Promise(done => {
        release = done;
      });
    }
    if (text === modelFailure && number === 7) {
      return {
        mode: 'local-deterministic',
        modelLabel: '本地模型未回复',
        text: null,
        providerName: 'fixture',
      };
    }
    return {
      mode: 'live-api',
      modelLabel: '本地验证桩',
      providerName: 'fixture',
      text: `已核对「${pageSource.title}」，第 ${number} 次模型答复。`,
    };
  };
  proxy = createStaticAndApiProxyServer(
    runtime.httpServer.apiBaseUrl,
    resolve(renderer),
  );
  await new Promise(done => proxy.server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${proxy.server.address().port}`;
  const start = `${origin}/?apiBaseUrl=${encodeURIComponent(origin)}&token=${encodeURIComponent(runtime.httpServer.sessionToken)}`;
  const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const drawer = '#suite-quick-chat';
  const trigger = '[data-testid=quick-chat-trigger]';
  const input = q(drawer + ' textarea');
  const locate = id => `#tasks/${id}`;
  const action = drawer + ' button[type=submit]';
  const alert = q('[data-testid=quick-chat-error]');
  const answer = q('[data-testid=quick-chat-answer]');
  const source = q('[data-testid=quick-chat-context]');
  const posts = () => runtime.master.collab.listPosts(BOT_INBOX_SESSION_ID);

  async function openWindow(name) {
    const chrome = await launchHeadlessChrome(
      findChromiumBinary(),
      join(scratch, name),
    );
    const cdp = new CdpClient(chrome.wsUrl);
    browsers.push({chrome, cdp});
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 850,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Page.navigate', {url: start + locate(first.id)});
    return cdp;
  }
  const wait = (cdp, expression, label) =>
    waitForCondition(cdp, label, expression);
  const click = async (cdp, selector) => {
    await wait(cdp, `Boolean(${q(selector)})`, selector);
    await cdp.evaluate(`${q(selector)}.click()`);
  };
  const open = async (cdp, title) => {
    await click(cdp, trigger);
    await wait(
      cdp,
      `${source}?.textContent === ${JSON.stringify(title)}`,
      '定位业务记录',
    );
  };
  const type = async (cdp, text) => {
    await cdp.evaluate(`${input}.focus()`);
    await cdp.send('Input.insertText', {text});
  };
  const waitText = (cdp, node, text) =>
    wait(cdp, `${node}?.textContent.includes(${JSON.stringify(text)})`, text);
  const screenshot = async (cdp, name) => {
    const clip = await cdp.evaluate(
      `(() => {const rect=${q(drawer)}.getBoundingClientRect();return {x:rect.x,y:rect.y,width:rect.width,height:rect.height,scale:1}})()`,
    );
    const {data} = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip,
    });
    writeFileSync(join(evidence, name + '.png'), Buffer.from(data, 'base64'));
  };
  const a = await openWindow('window-a');
  let b;
  await open(a, sourceA);
  const dropped = [];
  let loseNext = true;
  a.on('Fetch.requestPaused', payload => {
    const {requestId, responseStatusCode, request} = payload;
    const drop =
      loseNext && request.method === 'POST' && responseStatusCode === 201;
    if (drop) {
      loseNext = false;
      dropped.push({
        http: responseStatusCode,
        posts: posts().length,
        calls: invocations.length,
      });
    }
    void a
      .send(
        drop ? 'Fetch.failRequest' : 'Fetch.continueResponse',
        drop ? {requestId, errorReason: 'Failed'} : {requestId},
      )
      .catch(() => undefined);
  });
  await a.send('Fetch.enable', {
    patterns: [
      {urlPattern: '*/api/v4/bot/quick-chat', requestStage: 'Response'},
    ],
  });
  await type(a, question);
  await click(a, action);
  await wait(a, `Boolean(${alert})`, '成功回复被浏览器丢弃');
  assert.equal(await a.evaluate(`${input}.value`), question);
  assert.deepEqual(dropped, [{http: 201, posts: 2, calls: 1}]);
  assert.equal(
    posts().filter(
      post => post.authorKind === 'human' && post.content === question,
    ).length,
    1,
  );
  output.push({firstResponseDiscarded: dropped[0], originalSource: sourceA});

  if (mode !== 'before') {
    b = await openWindow('window-b');
    await open(b, sourceA);
    assert.equal(await b.evaluate(`${input}.value`), '');
    await a.send('Page.reload');
    await open(a, sourceA);
    assert.equal(await a.evaluate(`${input}.value`), question);
    output.push({freshWindowHasNoDraft: true, reloadRestoredDraft: true});
  }
  await click(a, action);
  await waitText(a, answer, '次模型答复');
  const matching = posts().filter(
    post => post.authorKind === 'human' && post.content === question,
  );
  if (mode === 'before') {
    await screenshot(a, '改动前-同文重试重复问答');
    writeFileSync(
      join(evidence, '改动前.json'),
      JSON.stringify(
        {
          ...output[0],
          afterRetry: {calls: invocations.length, humanPosts: matching.length},
        },
        null,
        2,
      ) + '\n',
    );
  }
  assert.equal(invocations.length, 1, '重试只取原答，不调用第二次模型');
  assert.equal(matching.length, 1);
  assert.equal(matching[0].attachments[0].url, locate(first.id));
  await waitText(a, answer, '第 1 次模型答复');
  output.push({
    afterRetry: {calls: invocations.length, humanPosts: matching.length},
  });
  await screenshot(a, '改动后-取回原答');
  await type(a, question);
  await click(a, action);
  await waitText(a, answer, '第 2 次模型答复');
  assert.equal(invocations.length, 2);
  output.push({intentionalResendCalls: invocations.length});

  loseNext = true;
  await type(a, pendingText);
  await click(a, action);
  await wait(a, `Boolean(${q(drawer + ' [role=status]')})`, '请求仍进行中');
  await a.evaluate(`${input}.focus(); ${input}.select()`);
  await type(a, replacement);
  for (let attempt = 0; !release && attempt < 50; attempt++) await delay(100);
  assert.ok(release);
  assert.equal(await a.evaluate(`${input}.value`), replacement);
  await a.evaluate(`location.hash=${JSON.stringify(locate(second.id))}; true`);
  await wait(
    a,
    `${source}?.textContent === ${JSON.stringify(sourceB)}`,
    '切至另一条任务',
  );
  assert.equal(await a.evaluate(`${input}.value`), '');
  release();
  for (let attempt = 0; dropped.length < 2 && attempt < 50; attempt++)
    await delay(100);
  assert.equal(dropped.length, 2, '在另一条记录页面丢弃原来源的回包');
  await type(a, question);
  await click(a, action);
  await waitText(a, answer, sourceB);
  assert.equal(
    await a.evaluate(
      `${q('[data-testid=quick-chat-source]')}.getAttribute('href')`,
    ),
    locate(second.id),
  );
  await a.evaluate(`location.hash=${JSON.stringify(locate(first.id))}; true`);
  await wait(
    a,
    `${source}?.textContent === ${JSON.stringify(sourceA)}`,
    '原记录',
  );
  assert.equal(await a.evaluate(`${input}.value`), replacement);
  await click(a, action);
  await waitText(a, answer, '第 5 次模型答复');
  assert.deepEqual(invocations, [
    {source: first.id, text: question},
    {source: first.id, text: question},
    {source: first.id, text: pendingText},
    {source: second.id, text: question},
    {source: first.id, text: replacement},
  ]);
  output.push({
    typingDuringLossPreserved: true,
    newTextCalls: 1,
    switchedSourceCalls: 1,
    otherSourceDraftIsolated: true,
  });
  assert.ok(b);
  await type(b, question);
  await click(b, action);
  await waitText(b, answer, '第 6 次模型答复');
  assert.deepEqual(invocations.at(-1), {source: first.id, text: question});
  output.push({secondWindowIntentionalSendCalls: 1});
  await screenshot(a, '改动后-原记录草稿独立');
  await type(a, modelFailure);
  await click(a, action);
  await waitText(a, alert, '未收到模型回复');
  assert.equal(await a.evaluate(`${input}.value`), modelFailure);
  await click(a, action);
  await waitText(a, answer, '第 8 次模型答复');
  const receiptRows = runtime.store.db
    .prepare(
      `SELECT receipts.request_id, posts.content FROM v4_collab_post_requests receipts
       JOIN v4_collab_posts posts ON posts.id = receipts.post_id
       WHERE receipts.session_id = ? AND receipts.state = 'completed'`,
    )
    .all(BOT_INBOX_SESSION_ID);
  assert.equal(receiptRows.length, 8);
  assert.equal(new Set(receiptRows.map(row => row.request_id)).size, 8);
  assert.equal(
    receiptRows.filter(row => row.content === modelFailure).length,
    2,
  );
  output.push({
    reportedModelFailureCanRetry: true,
    distinctCompletedRequests: receiptRows.length,
  });
  writeFileSync(
    join(evidence, '改动后.json'),
    JSON.stringify(
      {checks: output, invocations, posts: posts().length},
      null,
      2,
    ) + '\n',
  );
  console.log('快捷问答实测通过。');
} finally {
  release?.();
  for (const {chrome, cdp} of browsers) {
    await cdp.send('Browser.close', {}, 2000).catch(() => undefined);
    cdp.close();
    chrome.proc.kill();
  }
  if (proxy) {
    for (const socket of proxy.tunnels) socket.destroy();
    for (const response of proxy.openRes) response.end();
    proxy.server.closeAllConnections();
    await new Promise(done => proxy.server.close(done));
  }
  await runtime.stop();
  try {
    rmSync(scratch, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 120,
    });
  } catch {
    /* Chromium can hold the profile briefly. */
  }
}
