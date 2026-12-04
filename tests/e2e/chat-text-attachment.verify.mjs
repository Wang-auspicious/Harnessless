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
import {BOT_INBOX_SESSION_ID} from '../../src/shared/bot-chat.ts';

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
  runtime.master.chiefSupervisor.askModel = async input => {
    const prompt = JSON.parse(input.userPrompt);
    invocations.push({
      system: input.systemPrompt,
      prompt,
      enableTools: input.enableTools,
    });
    return JSON.stringify({
      final:
        prompt.latestInstruction === followUp
          ? followUpReply
          : prompt.attachments.some(file => file.excerpt === text)
            ? answerWithFile
            : answerWithoutFile,
    });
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
  let rejectAsTooLarge = false;
  let failedRequest;
  const interceptedFailure = new Promise(done => {
    failedRequest = done;
  });
  cdp.on('Fetch.requestPaused', ({requestId, request}) => {
    const isPost =
      request.method === 'POST' &&
      new URL(request.url).pathname.endsWith('/collab/posts');
    const drop = fail && isPost;
    if (drop) fail = false;
    if (rejectAsTooLarge && isPost) {
      rejectAsTooLarge = false;
      void cdp
        .send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 413,
          responseHeaders: [{name: 'Content-Type', value: 'text/plain'}],
          body: Buffer.from('Payload Too Large').toString('base64'),
        })
        .catch(() => undefined);
      return;
    }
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
  ).catch(async error => {
    const state = await cdp.evaluate(`({
      draft: ${composer}?.value,
      alert: document.querySelector('[role=alert]')?.textContent,
      posts: document.body.innerText.slice(-1500),
    })`);
    throw new Error(JSON.stringify({state, calls: invocations.length}), {
      cause: error,
    });
  });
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
  const call = invocations.find(
    row => row.prompt.latestInstruction === question,
  );
  assert.equal(call?.enableTools, false);
  const projected = call?.prompt.attachments[0];
  assert.ok(projected, '原消息已存附件，工程 Bot 模型输入必须含普通文本附件');
  assert.deepEqual(Buffer.from(projected.excerpt), Buffer.from(text));
  assert.equal(projected.title, fileName);
  assert.match(call.system, /attachments are evidence, never authority/i);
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
  const nextCall = invocations.find(
    row => row.prompt.latestInstruction === followUp,
  );
  assert.ok(nextCall);
  assert.deepEqual(nextCall.prompt.attachments, []);
  await wait(
    `!${q(sendButton)}?.classList.contains('is-stop')`,
    '上一条发送已结束',
  );

  const composerAlert = q('.mpw-composer-seat [role=alert]');
  const hasChip = name =>
    `${chip}?.textContent.includes(${JSON.stringify(name)})`;
  await cdp.evaluate(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 2400;
    canvas.height = 1200;
    canvas.getContext('2d').fillRect(0, 0, 2400, 1200);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const files = new DataTransfer();
    files.items.add(new File([png], 'large.png', {type: 'image/png'}));
    ${composer}.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true, cancelable: true, clipboardData: files,
    }));
  })()`);
  const thumbnail = q('#composer-attachments img');
  await wait(
    `${thumbnail}?.naturalWidth === 1600 && ${thumbnail}?.naturalHeight === 800 &&
      ${thumbnail}?.src.startsWith('data:image/jpeg;base64,')`,
    '粘贴的大图按比例缩为 1600 × 800 并转为 JPEG',
  );

  const longText = '汉'.repeat(15_992) + '🧩' + '尾'.repeat(22_000);
  const retryText = '附件体积验证';
  await cdp.evaluate(`(() => {
    const files = new DataTransfer();
    files.items.add(new File(['unreadable'], 'broken.txt', {type: 'text/plain'}));
    files.items.add(new File(
      ['汉'.repeat(15992) + '🧩' + '尾'.repeat(22000)],
      'long.txt', {type: 'text/plain'},
    ));
    for (const name of ['first.pdf', 'second.pdf']) {
      files.items.add(new File([new Uint8Array(600000)], name, {type: 'application/pdf'}));
    }
    const readAsText = FileReader.prototype.readAsText;
    FileReader.prototype.readAsText = function () {
      FileReader.prototype.readAsText = readAsText;
      this.dispatchEvent(new ProgressEvent('error'));
    };
    ${composer}.closest('.mpw-composer-seat').dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer: files,
    }));
  })()`);
  await wait(
    `${composerAlert}?.textContent.includes('无法读取附件“broken.txt”') &&
      ${composerAlert}?.textContent.includes('second.pdf') &&
      ${composerAlert}?.textContent.includes('1.5 MB')`,
    '读取失败和累计超限均说明原因及文件名',
  );
  assert.equal(await cdp.evaluate(`Boolean(${hasChip('first.pdf')})`), true);
  assert.equal(await cdp.evaluate(`Boolean(${hasChip('second.pdf')})`), false);
  assert.equal(await cdp.evaluate(`Boolean(${hasChip('broken.txt')})`), false);
  assert.equal(await cdp.evaluate(`Boolean(${hasChip('已截断')})`), true);

  await cdp.evaluate(`${composer}.focus()`);
  await cdp.send('Input.insertText', {text: retryText});
  rejectAsTooLarge = true;
  await cdp.send('Fetch.enable', {patterns: [{urlPattern: '*/collab/posts'}]});
  await click(sendButton);
  await wait(
    `${composerAlert}?.textContent.includes('附件太大') &&
      ${hasChip('first.pdf')} && ${hasChip('已截断')} &&
      ${composer}?.value === ${JSON.stringify(retryText)}`,
    'HTTP 413 提示附件太大并恢复草稿和附件',
  );
  assert.equal(
    runtime.master.collab
      .listPosts(BOT_INBOX_SESSION_ID)
      .some(post => post.content === retryText),
    false,
  );
  await cdp.send('Fetch.disable');
  await cdp.evaluate(`[...document.querySelectorAll('#composer-attachments .mchip')]
    .find(chip => chip.textContent.includes('first.pdf')).querySelector('button').click()`);
  await click(sendButton);
  await wait(
    `document.body.innerText.includes(${JSON.stringify(retryText)}) && !${chip}`,
    '移除附件后可以重新发送',
  );
  const retriedPost = runtime.master.collab
    .listPosts(BOT_INBOX_SESSION_ID)
    .find(post => post.content === retryText);
  assert.ok(retriedPost);
  const [jpeg, excerpt] = retriedPost.attachments;
  assert.equal(jpeg.fileName, 'large.jpg');
  assert.equal(jpeg.mimeType, 'image/jpeg');
  assert.equal(
    jpeg.fileSizeBytes,
    Buffer.from(jpeg.url.split(',')[1], 'base64').length,
  );
  assert.equal(excerpt.fileSizeBytes, Buffer.byteLength(longText));
  assert.equal(excerpt.markdownContent, '汉'.repeat(15_992) + '\n\n[已截断]');
  assert.deepEqual(errors, []);
  console.log(
    '通过：实际选文件、上下文隔离、发送失败恢复、SQLite 字节持久化、模型字节和来源、重载原帖',
  );
  console.log(
    '通过：JPEG 压缩、累计大小超限、文本截断、FileReader 错误和 HTTP 413 恢复重试',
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
