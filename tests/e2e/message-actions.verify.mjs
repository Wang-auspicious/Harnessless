// Build the renderer, then run: node --experimental-strip-types verify/message-actions.verify.mjs [renderer-dir]
import assert from 'node:assert/strict';
import console from 'node:console';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {URL} from 'node:url';
import {
  CdpClient,
  createStaticAndApiProxyServer,
  findChromiumBinary,
  launchHeadlessChrome,
  waitForCondition,
} from '../../scripts/verify-ui-probe.mjs';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

const scratch = mkdtempSync(join(tmpdir(), 'forge-history-ui-'));
const workspace = join(scratch, 'workspace');
mkdirSync(workspace);
const runtime = new ForgeRuntime({
  dataDir: join(scratch, 'data'),
  seedDemoOnEmpty: false,
});
const texts = [
  '  First question  ',
  '  **First answer**  ',
  'Second question',
  'Second answer',
];
const title = 'Message action source';
let proxy;
let chrome;
let cdp;
try {
  await runtime.start();
  const {session, channels} = await runtime.master.onboardFolder({
    folderPath: workspace,
    title,
    language: 'en',
  });
  const channel = channels[0];
  const seed = runtime.store.db.prepare(`INSERT INTO v4_collab_posts
    (id,session_id,channel_id,author_id,author_name,author_kind,author_avatar,author_color,model_label,content,attachments_json,mentions_json,reactions_json,created_at,updated_at)
    VALUES (?,?,?,?,?,?,'','', 'fixture',?, ?,'[]','[]',?,?)`);
  const image = {
    id: 'attachment-fixture',
    title: 'fixture.png',
    kind: 'image',
    url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJc8AAAAASUVORK5CYII=',
  };
  const ids = texts.map((text, index) => {
    const id = `post-ui-fixture-${index}`;
    const role = index % 2 === 0 ? 'human' : 'agent';
    const time = new Date(
      Date.now() + [-7200000, -120000, 1000, 2000][index],
    ).toISOString();
    seed.run(
      id,
      session.id,
      channel.id,
      role,
      role,
      role,
      text,
      JSON.stringify(index === 2 ? [image] : []),
      time,
      time,
    );
    return id;
  });
  proxy = createStaticAndApiProxyServer(
    runtime.httpServer.apiBaseUrl,
    resolve(process.argv[2] ?? 'dist/renderer'),
  );
  await new Promise(done => proxy.server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${proxy.server.address().port}`;
  chrome = await launchHeadlessChrome(
    findChromiumBinary(),
    join(scratch, 'browser'),
  );
  cdp = new CdpClient(chrome.wsUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');
  const historyRequests = [];
  cdp.on('Network.requestWillBeSent', ({request}) => {
    const path = new URL(request.url).pathname;
    if (request.method === 'POST' && /\/(?:rewind|fork)$/.test(path))
      historyRequests.push(path);
  });
  // Never replace the user's system clipboard during a test run.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
    localStorage.setItem('mp:language:v1', 'en');
    Object.defineProperty(navigator, 'clipboard', {value: {
      writeText: async text => { window.testClipboard = text; },
      write: async ([item]) => {
        window.testClipboard = await (await item.getType('text/plain')).text();
        window.testClipboardHtml = await (await item.getType('text/html')).text();
      },
    }});
  `,
  });
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.navigate', {
    url: `${origin}/?apiBaseUrl=${encodeURIComponent(origin)}&token=${encodeURIComponent(runtime.httpServer.sessionToken)}`,
  });
  const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const wait = (expression, label) => waitForCondition(cdp, label, expression);
  const row = index => `[data-testid="collab-post-${ids[index]}"]`;
  const input = q('[data-testid=v4-composer-input]');
  const button = (index, label) =>
    `${q(row(index))}?.querySelector('button[aria-label^="${label}"]')`;
  const click = async (node, label) => {
    await wait(`Boolean(${node} && !(${node}).disabled)`, label);
    await cdp.evaluate(`(${node}).click()`);
  };
  const returnToSource = async () => {
    await click(
      q(`[data-testid=v4-sidebar] button[title="${title}"]`),
      'source conversation in sidebar',
    );
    await wait(`Boolean(${q(row(3))})`, 'original final message');
  };
  const history = sid =>
    runtime.master.collab
      .listPosts(sid)
      .map(post => post.content)
      .filter(text => texts.includes(text));
  await wait(`Boolean(${q(row(3))})`, 'fixture conversation');
  const rail = q(`${row(0)} .history-actions`);
  const style = `getComputedStyle(${rail})`;
  const point = await cdp.evaluate(
    `(() => { const rail = ${rail}; rail.scrollIntoView({block: 'center'}); const r = rail.getBoundingClientRect(); return {x:r.right-10, y:r.top+r.height/2}; })()`,
  );
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point});
  await wait(`${style}.opacity === '1'`, 'toolbar revealed on hover');
  assert.deepEqual(
    await cdp.evaluate(
      `[${style}.transitionDuration, ${style}.transitionDelay]`,
    ),
    ['0.12s', '0.1s'],
  );
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 1, y: 1});
  await wait(`${style}.opacity === '0'`, 'toolbar hidden on pointer leave');
  assert.equal(await cdp.evaluate(`${style}.transitionDuration`), '0.06s');
  const sourceDraft = 'Keep this source draft';
  await cdp.evaluate(`${input}.focus()`);
  await cdp.send('Input.insertText', {text: sourceDraft});
  const draftImage = q('#composer-attachments img[alt="fixture.png"]');
  const feedbackMs = [];
  for (const index of [0, 1]) {
    const time = await cdp.evaluate(`(() => {
      const timestamp = ${q(row(index))}.querySelector('time');
      return {value: timestamp?.dateTime, text: timestamp?.textContent, title: timestamp?.closest('.history-tip')?.querySelector('[role=tooltip]')?.textContent, actionable: Boolean(timestamp?.closest('button,a'))};
    })()`);
    assert.match(time.value, /^\d{4}-\d{2}-\d{2}T/);
    assert.match(time.text, index === 0 ? /\d{1,2}:\d{2}/ : /2m\s*ago/);
    assert.equal(time.actionable, false);
    assert.match(time.title, /\d{4}/);
    assert.match(
      time.title,
      index === 0 ? /\d{1,2}:\d{2}:\d{2}/ : /\d{1,2}:\d{2}/,
    );
    const copy = button(index, 'Copy');
    const duration = await cdp.evaluate(`new Promise((resolve, reject) => {
      const node = ${copy};
      const icon = () => node.querySelector('[data-glyph]')?.dataset.glyph;
      const initial = icon();
      if (!initial) return reject(new Error('Missing copy glyph'));
      let checkedAt;
      const observer = new MutationObserver(() => {
        if (icon() !== initial) checkedAt ??= performance.now();
        else if (checkedAt !== undefined) {
          observer.disconnect();
          clearTimeout(timeout);
          resolve(performance.now() - checkedAt);
        }
      });
      const timeout = setTimeout(() => { observer.disconnect(); reject(new Error('Copy check did not reset')); }, 5000);
      observer.observe(node, {subtree: true, attributes: true, childList: true});
      node.click();
    })`);
    assert.equal(
      await cdp.evaluate('window.testClipboard'),
      texts[index].trim(),
    );
    assert.match(
      await cdp.evaluate('window.testClipboardHtml'),
      index === 0 ? /First question/ : /<(?:strong|b)\b[^>]*>First answer<\//,
    );
    const expectedMs = index === 0 ? 1200 : 2000;
    assert.ok(
      duration >= expectedMs - 120 && duration < expectedMs + 400,
      `Expected ${expectedMs} ms, saw ${duration} ms`,
    );
    feedbackMs.push(Math.round(duration));
  }
  assert.equal(await cdp.evaluate(`Boolean(${button(1, 'Rewind')})`), false);

  for (const index of [1, 2]) {
    const existing = new Set(
      runtime.master.listSessions().map(item => item.id),
    );
    const requestCount = historyRequests.length;
    await click(button(index, 'Fork'), 'fork at selected message');
    await wait(`!${q(row(3))} && Boolean(${input})`, 'navigation to fork');
    assert.deepEqual(historyRequests.slice(requestCount), [
      `/api/v4/sessions/${session.id}/channels/${channel.id}/posts/${ids[index]}/fork`,
    ]);
    const added = runtime.master
      .listSessions()
      .filter(item => !existing.has(item.id));
    assert.equal(added.length, 1);
    assert.deepEqual(history(session.id), texts);
    assert.deepEqual(history(added[0].id), texts.slice(0, index + 1));
    assert.equal(await cdp.evaluate(`${input}.value`), '');
    assert.equal(await cdp.evaluate(`Boolean(${draftImage})`), false);
    await wait(
      `Boolean(${q(`[data-session-id="${added[0].id}"][data-fork-parent="${session.id}"] .fork-suffix`)})`,
      'linked fork in sidebar',
    );
    await returnToSource();
    assert.equal(await cdp.evaluate(`${input}.value`), sourceDraft);
    assert.equal(await cdp.evaluate(`Boolean(${draftImage})`), false);
  }

  const requestsBeforeRewind = historyRequests.length;
  await click(button(2, 'Rewind'), 'open rewind');
  const dialog =
    'document.querySelector("dialog[open], [role=dialog], [role=alertdialog]")';
  await wait(`Boolean(${dialog})`, 'rewind confirmation');
  const dialogButton = pattern =>
    `[...(${dialog}?.querySelectorAll('button') ?? [])].find(button => /${pattern}/i.test(button.textContent))`;
  await click(dialogButton('cancel'), 'cancel rewind');
  assert.deepEqual(history(session.id), texts);
  assert.equal(historyRequests.length, requestsBeforeRewind);
  assert.equal(await cdp.evaluate(`${input}.value`), sourceDraft);
  await click(button(2, 'Rewind'), 'open rewind again');
  await click(dialogButton('rewind'), 'confirm rewind');
  await wait(
    `${input}?.value === ${JSON.stringify(texts[2])} && !${q(row(2))} && !${q(row(3))}`,
    'earlier history with editable original text',
  );
  assert.deepEqual(history(session.id), texts.slice(0, 2));
  assert.equal(await cdp.evaluate(`Boolean(${draftImage})`), true);
  assert.deepEqual(historyRequests.slice(requestsBeforeRewind), [
    `/api/v4/sessions/${session.id}/channels/${channel.id}/posts/${ids[2]}/rewind`,
  ]);
  const forkButton = q(`[data-fork-parent="${session.id}"] button.cds-wf-row`);
  await click(forkButton, 'open independent fork after rewind');
  await wait(`${input}?.value === '' && !${draftImage}`, 'clean fork composer');
  const longDraft = Array(12).fill('An independent draft').join('\n');
  await cdp.evaluate(`${input}.focus()`);
  await cdp.send('Input.insertText', {text: longDraft});
  await wait(
    `${input}.offsetHeight > 190`,
    'composer grows with multiline text',
  );
  await click(
    q(`[data-session-id="${session.id}"] .cds-wf-row`),
    'return to rewound thread',
  );
  await wait(
    `${input}?.value === ${JSON.stringify(texts[2])} && Boolean(${draftImage})`,
    'thread restores its text and image',
  );
  assert.equal(await cdp.evaluate(`${draftImage}.offsetWidth`), 120);
  await click(forkButton, 'reopen fork');
  await wait(
    `${input}?.value === ${JSON.stringify(longDraft)}`,
    'fork restores independent draft',
  );
  await cdp.send('Page.reload');
  await click(
    q(`[data-testid=v4-sidebar] button[title="${title}"]`),
    'reopen persisted source',
  );
  await wait(`Boolean(${q(row(1))})`, 'earlier answer after reload');
  assert.equal(
    await cdp.evaluate(`Boolean(${q(row(2))} || ${q(row(3))})`),
    false,
  );
  const markerButton = label =>
    `[...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;
  await click(markerButton('Undo rewind'), 'undo rewind after reload');
  await wait(
    `Boolean(${q(row(2))} && ${q(row(3))})`,
    'original suffix restored',
  );
  assert.deepEqual(history(session.id), texts);
  await click(markerButton('Redo rewind'), 'reapply persisted rewind');
  await wait(`!${q(row(2))} && !${q(row(3))}`, 'suffix hidden again');
  assert.deepEqual(history(session.id), texts.slice(0, 2));
  console.log(
    `Message actions passed. Copy check durations (user / assistant): ${feedbackMs.join(' / ')} ms.`,
  );
} finally {
  if (chrome?.proc.exitCode === null) {
    const exited = once(chrome.proc, 'exit');
    await cdp?.send('Browser.close', {}, 2000).catch(() => undefined);
    await Promise.race([exited, delay(2000, null, {ref: false})]);
    if (chrome.proc.exitCode === null) chrome.proc.kill();
  }
  cdp?.close();
  if (proxy) {
    for (const socket of proxy.tunnels) socket.destroy();
    for (const response of proxy.openRes) response.end();
    proxy.server.closeAllConnections();
    await new Promise(done => proxy.server.close(done));
  }
  await runtime.stop();
  await rm(scratch, {
    recursive: true,
    force: true,
    maxRetries: 8,
    retryDelay: 100,
  });
}
