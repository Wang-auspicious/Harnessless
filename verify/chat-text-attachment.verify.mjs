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
} from '../scripts/verify-ui-probe.mjs';
import {ForgeRuntime} from '../src/server/runtime.ts';
import {BOT_INBOX_SESSION_ID} from '../src/shared/bot-chat.ts';

const [, , rendererDir, evidenceDir, mode] = process.argv;
assert.ok(rendererDir && evidenceDir);
mkdirSync(evidenceDir, {recursive: true});
const scratch = mkdtempSync(join(tmpdir(), 'forge-attachment-check-'));
const fileName = '发布检查.txt';
const text = '文件标识 ATLAS-019\r\n中文「测试」\nemoji 🧩\n结尾 "quoted"\n';
const question = '请从附件读出文件标识，并说明来源。';
const answerWithFile = '文件标识 ATLAS-019，来源为发布检查.txt。';
const answerWithoutFile = '模型输入未包含该附件正文。';
const followUp = '这是一条没有文件的新消息。';
const followUpReply = '此条消息没有上传文件。';
const path = join(scratch, fileName);
writeFileSync(path, text, 'utf8');
const runtime = new ForgeRuntime({
  dataDir: join(scratch, 'data'),
  seedDemoOnEmpty: false,
});
let proxy;
let chrome;
let cdp;

try {
  await runtime.start();
  const invocations = [];
  runtime.master.gateway.invokeAgentModel = async input => {
    let prompt;
    try {
      prompt = JSON.parse(input.userPrompt);
    } catch {
      prompt = null;
    }
    invocations.push({
      system: input.systemPrompt,
      prompt,
      toolFree: input.toolFree,
    });
    return {
      mode: 'live-api',
      modelLabel: '本地附件验证桩',
      providerName: 'fixture',
      text:
        prompt?.question === followUp
          ? followUpReply
          : prompt?.uploadedTextFiles?.some(file => file.text === text)
            ? answerWithFile
            : answerWithoutFile,
    };
  };
  proxy = createStaticAndApiProxyServer(
    runtime.httpServer.apiBaseUrl,
    resolve(rendererDir),
  );
  await new Promise(done => proxy.server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + proxy.server.address().port;
  chrome = await launchHeadlessChrome(
    findChromiumBinary(),
    join(scratch, 'profile'),
  );
  cdp = new CdpClient(chrome.wsUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('DOM.enable');
  const errors = [];
  cdp.on('Runtime.exceptionThrown', ({exceptionDetails}) =>
    errors.push(exceptionDetails.text),
  );
  const q = selector =>
    'document.querySelector(' + JSON.stringify(selector) + ')';
  const wait = (expr, label = expr) => waitForCondition(cdp, label, expr);
  const bounded = (pending, error) =>
    Promise.race([
      pending,
      delay(6_000, null, {ref: false}).then(() => {
        throw new Error(error);
      }),
    ]);
  const click = async selector =>
    assert.ok(
      await cdp.evaluate(`(() => {
    const button=${q(selector)};button?.click();return Boolean(button);
  })()`),
    );
  const mouseClick = async selector => {
    const point = await cdp.evaluate(`(() => {
      const rect=${q(selector)}.getBoundingClientRect();
      return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
    })()`);
    await cdp.send('Input.dispatchMouseEvent', {
      ...point,
      type: 'mousePressed',
      button: 'left',
      clickCount: 1,
    });
    await cdp.send('Input.dispatchMouseEvent', {
      ...point,
      type: 'mouseReleased',
      button: 'left',
      clickCount: 1,
    });
  };
  const navButton = text =>
    `[...document.querySelectorAll('[data-testid=v4-sidebar] button')].find(el=>el.textContent.trim()===${JSON.stringify(text)})`;
  async function navigate(label) {
    await wait(`Boolean(${navButton(label)})`);
    await cdp.evaluate(`(${navButton(label)}).click()`);
    if (label === '工程 Bot') {
      await wait(`Boolean(${q('[data-testid=bot-chief-chat]')})`);
      await click('[data-testid=bot-chief-chat]');
    }
  }
  const composer = q('[data-testid=v4-composer-input]');
  const chip = q('#composer-attachments');
  const fileChip = `${chip}?.textContent.includes(${JSON.stringify(fileName)})`;
  const sendButton = '[data-testid=v4-send-btn]';
  const screenshot = async name => {
    const clip = await cdp.evaluate(
      `(() => {const r=${q('.mpw-center-col')}.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()`,
    );
    const {data} = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip,
    });
    writeFileSync(
      join(evidenceDir, name + '.png'),
      Buffer.from(data, 'base64'),
    );
  };
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1320,
    height: 860,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.navigate', {
    url: `${origin}/?apiBaseUrl=${encodeURIComponent(origin)}&token=${encodeURIComponent(runtime.httpServer.sessionToken)}`,
  });
  await navigate('工程 Bot');
  await wait('Boolean(' + composer + ')');
  await click('#composer-add');
  await wait(`Boolean(${q('#composer-attach-menu [role=menuitem]')})`);
  const chooser = new Promise(done => cdp.on('Page.fileChooserOpened', done));
  await cdp.send('Page.setInterceptFileChooserDialog', {enabled: true});
  await mouseClick('#composer-attach-menu [role=menuitem]');
  const {backendNodeId} = await bounded(chooser, '文件选择器没有打开');
  await cdp.send('DOM.setFileInputFiles', {backendNodeId, files: [path]});
  await wait(fileChip, '选择文件后出现草稿附件');
  await navigate('新建研发流程');
  await wait(
    `Boolean(${q('#studio-home-title')}?.textContent?.includes('今天想推进'))`,
  );
  assert.equal(await cdp.evaluate('Boolean(' + fileChip + ')'), false);
  await navigate('工程 Bot');
  await wait(fileChip, '回到工程 Bot 保留原草稿附件');
  await cdp.evaluate(`${composer}.focus()`);
  await cdp.send('Input.insertText', {text: question});
  let fail = true;
  let failedRequest;
  const interceptedFailure = new Promise(done => {
    failedRequest = done;
  });
  cdp.on('Fetch.requestPaused', ({requestId, request}) => {
    const drop =
      fail &&
      request.method === 'POST' &&
      new URL(request.url).pathname.endsWith('/collab/posts');
    if (drop) fail = false;
    void cdp
      .send(
        drop ? 'Fetch.failRequest' : 'Fetch.continueRequest',
        drop ? {requestId, errorReason: 'Failed'} : {requestId},
      )
      .then(() => {
        if (drop) failedRequest();
      })
      .catch(() => undefined);
  });
  await cdp.send('Fetch.enable', {patterns: [{urlPattern: '*/collab/posts'}]});
  await click(sendButton);
  await bounded(interceptedFailure, '未捕获首次发送请求');
  await wait(
    `!document.querySelector(${JSON.stringify(sendButton)})?.disabled && ${fileChip} && ${composer}?.value === ${JSON.stringify(question)}`,
    '真实发送失败恢复文本和附件',
  );
  assert.equal(invocations.length, 0);
  await click(sendButton);
  const expectedAnswer = mode === 'before' ? answerWithoutFile : answerWithFile;
  await wait(
    `document.body.innerText.includes(${JSON.stringify(expectedAnswer)})`,
    '可控模型返回',
  );
  const posts = runtime.master.collab.listPosts(BOT_INBOX_SESSION_ID);
  const sent = posts.filter(
    post => post.authorKind === 'human' && post.content === question,
  );
  assert.equal(sent.length, 1);
  const post = sent[0];
  const attachment = post.attachments[0];
  assert.equal(attachment.fileName, fileName);
  assert.equal(attachment.fileSizeBytes, Buffer.byteLength(text));
  assert.deepEqual(Buffer.from(attachment.markdownContent), Buffer.from(text));
  const postSelector = `[data-testid="collab-post-${post.id}"]`;
  if (mode === 'before') {
    await wait(`Boolean(${q(postSelector)})`, '原消息已渲染');
    assert.equal(
      await cdp.evaluate(`Boolean(${q(postSelector + ' .sd-file-pill')})`),
      false,
    );
    await screenshot('改动前-附件已保存模型未取得');
  }
  const call = invocations.find(row => row.prompt?.question === question);
  assert.equal(call?.toolFree, true);
  const projected = call?.prompt?.uploadedTextFiles?.[0];
  assert.ok(projected, '原消息已存附件，工程 Bot 模型输入必须含普通文本附件');
  assert.deepEqual(Buffer.from(projected.text), Buffer.from(text));
  assert.equal(projected.fileName, fileName);
  assert.equal(projected.excerpt, false);
  assert.deepEqual(projected.source, {
    postId: post.id,
    attachmentId: attachment.id,
  });
  assert.match(call.system, /uploadedTextFiles.*untrusted/i);
  await cdp.send('Fetch.disable');
  await cdp.send('Page.reload');
  await navigate('工程 Bot');
  await wait(
    `Boolean(${q(postSelector + ' .sd-file-pill')})`,
    '重载后原帖包含附件',
  );
  await click(postSelector + ' .sd-file-pill');
  await wait(
    `${q(postSelector + ' pre')}?.textContent===${JSON.stringify(text)}`,
    '重开原帖附件显示完整正文',
  );
  await screenshot('改动后-来源与原文');
  await cdp.evaluate(`${composer}.focus()`);
  await cdp.send('Input.insertText', {text: followUp});
  await click(sendButton);
  await wait(
    `document.body.innerText.includes(${JSON.stringify(followUpReply)})`,
    '无附件的后续消息收到答复',
  );
  const nextCall = invocations.find(row => row.prompt?.question === followUp);
  assert.ok(nextCall);
  assert.equal(Object.hasOwn(nextCall.prompt, 'uploadedTextFiles'), false);
  assert.deepEqual(errors, []);
  console.log(
    '通过：实际选文件、上下文隔离、发送失败恢复、SQLite 字节持久化、模型字节和来源、重载原帖',
  );
} finally {
  await cdp?.send('Browser.close', {}, 2_000).catch(() => undefined);
  cdp?.close();
  chrome?.proc.kill();
  if (proxy) {
    for (const socket of proxy.tunnels) socket.destroy();
    for (const res of proxy.openRes) res.end();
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
    /* Chromium can hold the temporary profile briefly. */
  }
}
