import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  CdpClient,
  createStaticAndApiProxyServer,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
} from '../../scripts/verify-ui-probe.mjs';

const output = resolve(process.argv[2] || 'evidence/补充验收/实时协作');
await mkdir(output, {recursive: true});
const temp = await mkdtemp(join(tmpdir(), 'forge-live-edit-'));
const runtime = new ForgeRuntime({
  dataDir: join(temp, 'store'),
  seedDemoOnEmpty: false,
});
const people = [],
  errors = [];
let proxy, releaseModel;
async function screenshot(tab, name) {
  const shot = await tab.send('Page.captureScreenshot', {format: 'png'});
  await writeFile(
    join(output, name + '.png'),
    Buffer.from(shot.data, 'base64'),
  );
}
async function captureSizes(tab, name, selector) {
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
  ]) {
    await tab.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      mobile: false,
      deviceScaleFactor: 1,
    });
    for (const theme of ['light', 'dark']) {
      if (
        (await tab.evaluate('document.documentElement.dataset.theme')) !== theme
      ) {
        await click(tab, '#theme-toggle');
        await wait(
          tab,
          '切换主题',
          'document.documentElement.dataset.theme===' + JSON.stringify(theme),
        );
      }
      await wait(
        tab,
        '可见内容',
        `(()=>{const r=document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();return r?.width>200 && r.height>120})()`,
      );
      await tab.evaluate(
        'new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))',
      );
      await screenshot(tab, name + '-' + width + 'x' + height + '-' + theme);
    }
  }
}
const wait = (tab, name, expression) =>
  waitForCondition(tab, name, expression, 25000);
const click = (tab, selector) =>
  tab.evaluate(
    'document.querySelector(' + JSON.stringify(selector) + ').click()',
  );
const select = (tab, block, start, end) =>
  tab.evaluate(`(()=>{
  const e=document.querySelector('.ProseMirror');
  const paragraph=e.querySelector('[data-block-id="'+${JSON.stringify(block)}+'"]').nextElementSibling;
  e.focus();
  const text=document.createTreeWalker(paragraph,NodeFilter.SHOW_TEXT).nextNode();
  const r=document.createRange();r.setStart(text,${start});r.setEnd(text,${end});
  const s=getSelection();s.removeAllRanges();s.addRange(r);
  document.dispatchEvent(new Event('selectionchange'));return s.toString();
})()`);
try {
  await runtime.start();
  const api = runtime.httpServer.apiBaseUrl,
    token = runtime.httpServer.sessionToken;
  const request = async (path, method = 'GET', body) => {
    const res = await globalThis.fetch(api + '/api/v4/' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json();
    assert.ok(res.ok, JSON.stringify(data));
    return data;
  };
  const {session} = await request('new-project', 'POST', {
    title: '实时协作验收',
    requestId: randomUUID(),
    language: 'zh-CN',
  });
  const {doc} = await request('sessions/' + session.id + '/collab/doc');
  const first = doc.blocks[0].id,
    second = doc.blocks[1].id,
    third = doc.blocks[2].id;
  for (const [id, markdown] of [
    [first, '接口验收按冻结版本执行。'],
    [second, '另一个段落留给审校者。'],
    [third, '协同复核验收清单。'],
  ]) {
    await request(
      'sessions/' + session.id + '/collab/doc/blocks/' + id,
      'PATCH',
      {markdown},
    );
  }
  const {whiteboard} = await request('whiteboards', 'POST', {
    title: '联调白板',
    elements: [
      {
        id: 'contract',
        kind: 'sticky',
        x: 15,
        y: 25,
        width: 175,
        height: 96,
        text: '签订接口契约',
        tone: 'blue',
      },
    ],
    embeddedEntities: [],
    collaborators: [],
  });
  proxy = createStaticAndApiProxyServer(api, resolve('dist/renderer'));
  await new Promise(done => proxy.server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + proxy.server.address().port;
  const url =
    origin +
    '/?apiBaseUrl=' +
    encodeURIComponent(origin) +
    '&token=' +
    encodeURIComponent(token);
  for (const name of ['林工', '陈工']) {
    const browser = await launchHeadlessChrome(
      findChromiumBinary(),
      join(temp, name),
    );
    const tab = new CdpClient(browser.wsUrl);
    people.push({browser, tab});
    await tab.connect();
    await tab.send('Runtime.enable');
    await tab.send('Page.enable');
    tab.on('Runtime.exceptionThrown', ({exceptionDetails: d}) =>
      errors.push(d.exception?.description ?? d.text),
    );
    tab.on('Runtime.consoleAPICalled', e => {
      if (e.type === 'error')
        errors.push(e.args.map(a => a.value ?? a.description).join(' '));
    });
    await tab.send('Page.addScriptToEvaluateOnNewDocument', {
      source:
        'localStorage.setItem("gdocs:participant",' +
        JSON.stringify(name) +
        ')',
    });
    await tab.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await tab.send('Emulation.setFocusEmulationEnabled', {enabled: true});
    await tab.send('Network.enable');
    for (const [event, key] of [
      ['Network.webSocketFrameSent', 'peer'],
      ['Network.webSocketFrameReceived', 'peers'],
    ]) {
      tab.on(event, ({response}) => {
        try {
          const packet = JSON.parse(response.payloadData);
          if (packet[key])
            people.at(people.findIndex(p => p.tab === tab)).lastPresence =
              packet[key];
        } catch {
          // 浏览器也会报告非协作协议的帧。
        }
      });
    }
    await tab.send('Page.navigate', {url});
    await wait(
      tab,
      '文档入口',
      "!!document.querySelector('[data-testid=v4-open-doc-btn]')",
    );
    await click(tab, '[data-testid=v4-open-doc-btn]');
    await wait(
      tab,
      '章节来自工程文档',
      "document.querySelector('.ProseMirror')?.textContent.includes('接口验收按冻结版本执行。')",
    );
  }
  const [a, b] = people.map(p => p.tab);
  const plain =
    "(()=>{const copy=document.querySelector('.ProseMirror')?.cloneNode(true); if(!copy)return ''; copy.querySelectorAll('.doc-live-caret').forEach(c=>c.remove());return copy.textContent})()";
  const original = await select(a, first, 2, 4);
  assert.equal(original, '验收');
  const peerSelection =
    "document.querySelector('.doc-live-selection')?.textContent";
  await wait(b, '另一个客户端显示选区', peerSelection + "==='验收'");
  const peerName = await b.evaluate(
    "document.querySelector('.doc-live-caret-label').textContent",
  );
  assert.equal(peerName, '林工');
  await screenshot(b, '同事实际选区');
  await select(b, first, 0, 0);
  await b.send('Input.insertText', {text: '新'});
  await wait(
    a,
    '前文插入后锚点随文移动',
    plain + ".includes('新接口验收') && getSelection().toString()==='验收'",
  );
  const pending = new Promise(done => {
    releaseModel = done;
  });
  // Freeze only the model response. The document route, editor and sockets remain live.
  const live = process.argv.includes('--live');
  const gateway = runtime.master.gateway;
  const invoke = gateway.invokeAgentModel.bind(gateway);
  gateway.invokeAgentModel = async input => {
    if (!live) {
      await pending;
      return {
        text:
          input.agentId === 'agent-reviewer'
            ? '已核对 **验收清单**。'
            : '已复核 **交付日期**。',
        modelLabel: '自动回归传输夹具',
      };
    }
    const lock =
      await import('../../src/main/providers/benchmark-model-lock.ts');
    const result = await lock.withPinnedBenchmarkModel(() => invoke(input));
    const receipts = lock.readBenchmarkModelEvidence();
    assert.ok(
      receipts.some(r => r.actualModels?.includes(lock.BENCHMARK_PI_MODEL)),
    );
    return result;
  };
  const agent = request(
    'sessions/' + session.id + '/collab/doc/blocks/' + second + '/comment',
    'POST',
    {
      text: '@architect 将本段更新为“已复核 **交付日期**。”，保留加粗，直接输出这句正文。',
      anchorQuote: '段落',
    },
  );
  const reviewer = request(
    'sessions/' + session.id + '/collab/doc/blocks/' + third + '/comment',
    'POST',
    {
      text: '@reviewer 将本段更新为“已核对 **验收清单**。”，保留加粗，直接输出这句正文。',
      anchorQuote: '清单',
    },
  );
  const both = Promise.all([agent, reviewer]);
  both.catch(() => {});
  await wait(
    b,
    'Agent 的真实批注位置',
    "[...document.querySelectorAll('.doc-live-caret-label')].filter(x=>x.textContent.includes('处理批注')).length===2",
  );
  await screenshot(b, '同事与处理批注的智能体');
  releaseModel();
  await both;
  if (live) {
    const {readBenchmarkModelEvidence, BENCHMARK_PI_MODEL} =
      await import('../../src/main/providers/benchmark-model-lock.ts');
    const receipts = readBenchmarkModelEvidence();
    assert.equal(
      receipts.filter(
        r => r.outcome === 'ok' && r.actualModels.includes(BENCHMARK_PI_MODEL),
      ).length,
      2,
    );
    await writeFile(
      join(output, '真实模型回执.json'),
      JSON.stringify(receipts, null, 2),
    );
  }
  for (const tab of [a, b]) {
    await wait(
      tab,
      '修订已合并且光标已清除',
      "['交付日期','验收清单'].every(text=>[...document.querySelectorAll('.ProseMirror strong')].some(x=>x.textContent===text)) && ![...document.querySelectorAll('.doc-live-caret-label')].some(x=>x.textContent.includes('处理批注'))",
    );
  }
  await a.evaluate("document.querySelector('.gdocs-title-input').focus()");
  await wait(
    b,
    '失焦后移除插入位置',
    "![...document.querySelectorAll('.doc-live-caret-label')].some(x=>x.textContent==='林工')",
  );
  await b.send('Page.reload', {ignoreCache: true});
  await wait(
    b,
    '重新打开文档的入口',
    "!!document.querySelector('[data-testid=v4-open-doc-btn]')",
  );
  if (!(await b.evaluate("!!document.querySelector('.ProseMirror')")))
    await click(b, '[data-testid=v4-open-doc-btn]');
  await wait(
    b,
    '重新连接后两处改动均保留',
    plain +
      ".includes('新接口验收') && document.querySelector('.ProseMirror strong')?.textContent==='交付日期'",
  );
  await click(b, '[data-testid=sidebar-nav-whiteboards]');
  await wait(b, '白板列表', "!!document.querySelector('.wb-board-open')");
  await click(b, '.wb-board-open');
  await wait(
    b,
    '官方画布工具',
    "!!document.querySelector('[data-testid=toolbar-rectangle]')",
  );
  await click(b, '[data-testid=toolbar-rectangle]');
  const rect = await b.evaluate(
    "(()=>{const r=document.querySelector('.excalidraw canvas').getBoundingClientRect();return {x:r.x+r.width*0.65,y:r.y+r.height*0.60}})()",
  );
  for (const [type, dx, dy, buttons] of [
    ['mousePressed', 0, 0, 1],
    ['mouseMoved', 88, 62, 1],
    ['mouseReleased', 88, 62, 0],
  ]) {
    await b.send('Input.dispatchMouseEvent', {
      type,
      x: rect.x + dx,
      y: rect.y + dy,
      buttons,
      button: 'left',
      clickCount: 1,
    });
  }
  let scene;
  for (let i = 0; i < 80; i++) {
    const saved = await request('whiteboards/' + whiteboard.id);
    scene = JSON.parse(saved.whiteboard.excalidrawJson || '{"elements":[]}');
    if (
      scene.elements.some(
        e => e.type === 'rectangle' && !e.customData && !e.isDeleted,
      )
    )
      break;
    await delay(100);
  }
  assert.ok(scene.elements.some(e => e.id === 'contract'));
  const drawn = scene.elements.find(
    e => e.type === 'rectangle' && !e.customData && !e.isDeleted,
  );
  assert.ok(drawn, '普通入口绘制的矩形应写入数据库');
  await screenshot(b, '白板绘制并保存');
  const waitScene = async (check, label) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const {whiteboard: saved} = await request('whiteboards/' + whiteboard.id);
      const items = JSON.parse(saved.excalidrawJson).elements;
      if (check(items)) return items;
      await delay(80);
    }
    assert.fail(label);
  };
  await click(b, '[data-testid=button-undo]');
  await waitScene(
    items => !items.some(e => e.id === drawn.id && !e.isDeleted),
    '撤销应移除刚绘制的矩形',
  );
  await click(b, '[data-testid=button-redo]');
  await waitScene(
    items => items.some(e => e.id === drawn.id && !e.isDeleted),
    '重做应恢复同一个矩形',
  );
  const source = scene.elements.find(e => e.id === 'contract');
  const scaling = 88 / drawn.width;
  const screenPoint = (x, y) => ({
    x: rect.x + (x - drawn.x) * scaling,
    y: rect.y + (y - drawn.y) * scaling,
  });
  const start = screenPoint(
    source.x + source.width + 2,
    source.y + source.height / 2,
  );
  const end = screenPoint(drawn.x - 2, drawn.y + drawn.height / 2);
  await click(b, '[data-testid=toolbar-arrow]');
  for (const [type, p, buttons] of [
    ['mouseMoved', start, 0],
    ['mousePressed', start, 1],
    ['mouseMoved', end, 1],
    ['mouseReleased', end, 0],
  ]) {
    await b.send('Input.dispatchMouseEvent', {
      type,
      ...p,
      buttons,
      button: 'left',
      clickCount: 1,
    });
  }
  await waitScene(
    items =>
      items.some(
        e =>
          e.type === 'arrow' &&
          !e.isDeleted &&
          e.startBinding?.elementId === source.id &&
          e.endBinding?.elementId === drawn.id,
      ),
    '绑定箭头应连接两个源图形',
  );
  await b.send('Page.reload', {ignoreCache: true});
  await wait(
    b,
    '白板入口重新可用',
    "!!document.querySelector('[data-testid=sidebar-nav-whiteboards]')",
  );
  await click(b, '[data-testid=sidebar-nav-whiteboards]');
  await wait(b, '重开所保存的板', "!!document.querySelector('.wb-board-open')");
  await click(b, '.wb-board-open');
  await wait(
    b,
    '重开手绘画布',
    "!!document.querySelector('.excalidraw canvas')",
  );
  const reopened = JSON.parse(
    (await request('whiteboards/' + whiteboard.id)).whiteboard.excalidrawJson,
  );
  const restoredShape = reopened.elements.find(e => e.id === drawn.id);
  assert.deepEqual(
    [
      restoredShape.x,
      restoredShape.y,
      restoredShape.width,
      restoredShape.height,
    ],
    [drawn.x, drawn.y, drawn.width, drawn.height],
  );
  assert.ok(
    reopened.elements.some(
      e =>
        e.type === 'arrow' &&
        e.startBinding?.elementId === source.id &&
        e.endBinding?.elementId === drawn.id,
    ),
  );
  await captureSizes(b, '白板', '.excalidraw canvas');
  await captureSizes(a, '文档', '.ProseMirror');
  const planId = randomUUID();
  const entries = [
    ['接口契约', 'architect', []],
    ['客户端界面', 'pi', []],
    ['联调验证', 'pi', ['work-0', 'work-1']],
  ];
  runtime.store.v4.saveTaskPlan({
    id: planId,
    sessionId: session.id,
    specRevision: 1,
    status: 'running',
    tasks: entries.map(([title, kernel, dependsOn], i) => ({
      id: 'work-' + i,
      planId,
      title,
      description: title,
      role: 'tester',
      assignedKernel: kernel,
      dependsOn,
      fileScope: ['module-' + i],
      acceptanceChecks: [],
      status: 'pending',
      waveIndex: dependsOn.length ? 1 : 0,
      worktreeBranch: null,
      worktreePath: null,
      checkpointId: null,
      outputSummary: '',
      diffStats: {added: 0, removed: 0, filesChanged: 0},
    })),
  });
  await request('sessions/' + session.id + '/twin-graph/advance', 'POST', {});
  await a.send('Page.navigate', {url});
  await wait(
    a,
    '双生图入口',
    "!!document.querySelector('[data-testid=header-twin-graph-pill]')",
  );
  await click(a, '[data-testid=header-twin-graph-pill]');
  await wait(
    a,
    '框架图工具',
    "!!document.querySelector('[data-testid=twin-framework-toggle]')",
  );
  await click(a, '[data-testid=twin-framework-toggle]');
  await wait(
    a,
    '双生框架已显示',
    "!!document.querySelector('.excalidraw canvas')",
  );
  await captureSizes(a, '双生图', '.excalidraw canvas');
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, '机器回执.json'),
    JSON.stringify(
      {
        人类身份: ['林工', '陈工'],
        选区: original,
        标签: peerName,
        前文插入后选区保持: true,
        批注入口: 'HTTP · architect',
        模型响应: live ? 'Pi · DeepSeek 4.1 Flash' : '可控传输夹具',
        刷新后加粗文本: '交付日期',
        保存的矩形: drawn.id,
        撤销及重做保留同一图形: true,
        重新打开后的箭头: reopened.elements
          .filter(e => e.type === 'arrow' && !e.isDeleted)
          .map(e => ({
            id: e.id,
            起点: e.startBinding?.elementId,
            终点: e.endBinding?.elementId,
          })),
        原白板ID: 'contract',
        页面错误: errors,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(error.message);
  await writeFile(
    join(output, '故障光标状态.json'),
    JSON.stringify(
      people.map(p => p.lastPresence),
      null,
      2,
    ),
  );
  for (const [i, {tab}] of people.entries()) {
    await screenshot(tab, '故障现场-' + i).catch(() => {});
    await writeFile(
      join(output, '现场-' + i + '.txt'),
      String(await tab.evaluate('document.body.innerText').catch(() => '')),
    );
  }
  console.error(errors);
  throw error;
} finally {
  releaseModel?.();
  for (const {browser, tab} of people) {
    await tab.send('Browser.close', {}, 1500).catch(() => {});
    tab.close();
    browser.proc.kill();
  }
  if (proxy) {
    for (const t of proxy.tunnels) t.destroy();
    for (const r of proxy.openRes) r.end();
    proxy.server.closeAllConnections();
    await new Promise(d => proxy.server.close(d));
  }
  await runtime.stop();
  await rm(temp, {
    recursive: true,
    force: true,
    maxRetries: 4,
    retryDelay: 150,
  }).catch(() => {});
}
