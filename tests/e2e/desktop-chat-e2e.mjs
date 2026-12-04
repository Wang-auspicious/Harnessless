// Build with `npm run build`, then run `node verify/desktop-chat-e2e.mjs`.
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {clearTimeout, setTimeout} from 'node:timers';
import {setTimeout as delay} from 'node:timers/promises';
import {URL} from 'node:url';
import {promisify} from 'node:util';
import {WebSocket} from 'ws';

const {console, fetch} = globalThis;
const require = createRequire(import.meta.url);
const exec = promisify(execFile);
const main = resolve(import.meta.dirname, '../../dist/electron/main.cjs');
const scratch = await mkdtemp(join(tmpdir(), 'harnessless-desktop-chat-'));
const workspace = join(scratch, 'workspace');
await mkdir(workspace);
const env = {
  ...process.env,
  HARNESSLESS_DATA_DIR: join(scratch, 'data'),
  HARNESSLESS_OFFLINE_DETERMINISTIC: '1',
  HARNESSLESS_OFFLINE_VERIFY: '1',
  HARNESSLESS_SMOKE_EXIT: '0',
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.HARNESSLESS_RENDERER_DEV_URL;
const app = spawn(
  require('electron'),
  [
    main,
    '--disable-gpu',
    '--disable-background-timer-throttling',
    '--remote-debugging-port=0',
    `--user-data-dir=${join(scratch, 'profile')}`,
  ],
  {cwd: workspace, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true},
);

async function waitFor(description, check) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    assert.equal(app.exitCode, null, stderr);
    const result = await check();
    if (result) return result;
    await delay(75);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

let stderr = '';
app.stderr.setEncoding('utf8').on('data', chunk => {
  stderr += chunk;
});
let socket;
let describePage;
try {
  const debugUrl = await waitFor(
    'Electron DevTools',
    () => /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr)?.[1],
  );
  const target = await waitFor('the built desktop renderer', async () => {
    const {host} = new URL(debugUrl);
    const pages = await (await fetch(`http://${host}/json/list`)).json();
    return pages.find(
      page => page.type === 'page' && page.url.startsWith('file:'),
    );
  });
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  let nextId = 0;
  const pending = new Map();
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  socket.on('close', () => {
    for (const done of pending.values()) {
      done({error: {message: `Electron debugger disconnected. ${stderr}`}});
    }
    pending.clear();
  });
  const send = async (method, params) => {
    const id = ++nextId;
    let timer;
    const response = await new Promise((done, reject) => {
      timer = setTimeout(
        () => reject(new Error(`CDP timed out: ${method}`)),
        20000,
      );
      pending.set(id, done);
      socket.send(JSON.stringify({id, method, params}), error => {
        if (error) reject(error);
      });
    }).finally(() => clearTimeout(timer));
    assert.ok(!response.error, JSON.stringify(response.error));
    return response.result;
  };
  const evaluate = async expression => {
    const response = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
    });
    assert.ok(
      !response.exceptionDetails,
      response.exceptionDetails?.exception?.description,
    );
    return response.result.value;
  };
  const composer =
    'document.querySelector(\'[data-testid="v4-composer-input"]\')';
  const sendButton = 'document.querySelector(\'[data-testid="v4-send-btn"]\')';
  describePage = () =>
    evaluate(`({
    error: document.querySelector('[role="alert"]')?.textContent,
    home: Boolean(document.querySelector('[data-testid="v4-home-empty"]')),
    requests: window.chatRequests,
    responses: window.chatResponses,
    draft: ${composer}?.value,
    sendButton: ${sendButton}?.getAttribute('aria-label'),
  })`);
  const text = value => send('Input.insertText', {text: value});
  const enter = async () => {
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
    });
  };
  const first = '你能给我解答一下，我目前正在同步推进的项目有什么吗？';
  const followUp = 'Which project has the next milestone?';
  const rejected = 'Please list the risks for that milestone.';
  const rejectedEdited = `${rejected} Please include owners.`;
  const nextDraft = 'Which risks need a decision this week?';

  await waitFor('the empty chat home', () =>
    evaluate(
      `Boolean(${composer} && document.querySelector('[data-testid="v4-home-empty"]'))`,
    ),
  );
  assert.equal(
    await evaluate(
      'Boolean(window.harnessless?.apiBaseUrl && window.harnessless?.sessionToken)',
    ),
    true,
    'Use the disposable Electron runtime through its preload bridge',
  );
  await evaluate(`(() => {
    const fetchActual = window.fetch.bind(window);
    let held = false;
    window.chatRequests = [];
    window.chatResponses = [];
    window.fetch = async (url, opts) => {
      if (opts?.method === 'POST' && String(url).endsWith('/onboard-folder') && !held) {
        held = true;
        await new Promise(resolvePost => { window.releaseFirstChatPost = resolvePost; });
      }
      if (opts?.method === 'POST' && String(url).endsWith('/collab/posts')) {
        const {content} = JSON.parse(opts.body);
        window.chatRequests.push(content);
        if (content === ${JSON.stringify(rejectedEdited)}) {
          await new Promise(rejectPost => { window.releaseFailedChatPost = rejectPost; });
          throw new Error('Delayed test chat transport failure');
        }
        if (content === ${JSON.stringify(rejected)}) throw new Error('Test chat transport failure');
      }
      const response = await fetchActual(url, opts);
      if (opts?.method === 'POST') window.chatResponses.push([new URL(url).pathname, response.status]);
      return response;
    };
    ${composer}.focus();
  })()`);

  await text(first);
  assert.equal(await evaluate(`${composer}.value`), first);
  await enter();
  await waitFor('the first message request', () =>
    evaluate('Boolean(window.releaseFirstChatPost)'),
  );
  assert.equal(
    await evaluate(`${composer}.disabled`),
    false,
    'The composer is editable while the first message is sending',
  );
  assert.equal(
    await evaluate(`document.activeElement === ${composer}`),
    true,
    'Enter keeps the composer focused',
  );
  await text(followUp);
  assert.equal(await evaluate(`${composer}.value`), followUp);
  assert.equal(
    await evaluate(`${sendButton}.disabled`),
    true,
    'Only one send may be in flight',
  );
  await enter();
  await evaluate('window.releaseFirstChatPost()');

  const visible = value =>
    evaluate(
      `document.querySelector('#stream')?.textContent.includes(${JSON.stringify(value)})`,
    );
  await waitFor(
    'the first posted message and enabled Send',
    async () =>
      (await visible(first)) && (await evaluate(`!${sendButton}.disabled`)),
  );
  assert.equal(
    await evaluate(`document.activeElement === ${composer}`),
    true,
    'The first posted message keeps the composer focused',
  );
  assert.equal(
    await evaluate(`${composer}.value`),
    followUp,
    'The conversation keeps the follow-up draft',
  );
  await enter();
  await waitFor('the second posted message', () => visible(followUp));
  await waitFor('the second send to finish', () =>
    evaluate(`${sendButton}.getAttribute('aria-label') === 'Send'`),
  );
  assert.deepEqual(await evaluate('window.chatRequests'), [first, followUp]);

  await text(rejected);
  await enter();
  await waitFor('the transport error', () =>
    evaluate(
      "document.querySelector('[role=\"alert\"]')?.textContent.includes('Test chat transport failure')",
    ),
  );
  assert.equal(
    await evaluate(`${composer}.value`),
    rejected,
    'A failed send restores the draft for editing',
  );
  assert.equal(await evaluate(`document.activeElement === ${composer}`), true);
  await text(' Please include owners.');
  assert.equal(await evaluate(`${composer}.value`), rejectedEdited);
  await enter();
  await waitFor('the delayed failed request', () =>
    evaluate('Boolean(window.releaseFailedChatPost)'),
  );
  await text(nextDraft);
  await evaluate('window.releaseFailedChatPost()');
  await waitFor('the delayed transport error', () =>
    evaluate(
      "document.querySelector('[role=\"alert\"]')?.textContent.includes('Delayed test chat transport failure')",
    ),
  );
  assert.equal(await evaluate(`${composer}.value`), nextDraft);
  const switchDraft =
    "Array.from(document.querySelectorAll('button')).find(button => button.textContent.includes('切换到之前的草稿') || button.textContent.includes('Switch to previous draft')).click()";
  await evaluate(switchDraft);
  assert.equal(await evaluate(`${composer}.value`), rejectedEdited);
  assert.equal(await evaluate(`document.activeElement === ${composer}`), true);
  await evaluate(switchDraft);
  assert.equal(await evaluate(`${composer}.value`), nextDraft);
  console.log(
    'PASS desktop chat remains editable during send, keeps focus, sends a second message and restores failed drafts',
  );
} catch (error) {
  const page = await describePage?.().catch(() => undefined);
  if (page) console.error(page);
  if (stderr) process.stderr.write(stderr);
  throw error;
} finally {
  if (app.exitCode === null && app.signalCode === null) {
    const exited = once(app, 'exit');
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({id: 0, method: 'Browser.close'}));
    }
    await Promise.race([exited, delay(2000)]);
    if (app.exitCode === null && app.signalCode === null) {
      if (process.platform === 'win32') {
        await exec('taskkill', ['/PID', String(app.pid), '/T', '/F']).catch(
          () => undefined,
        );
      } else {
        app.kill();
      }
      await Promise.race([exited, delay(2000)]);
    }
  }
  socket?.close();
  // Remove only the temporary fixture created above.
  assert.equal(resolve(scratch, '..'), resolve(tmpdir()));
  await rm(scratch, {
    recursive: true,
    force: true,
    maxRetries: 8,
    retryDelay: 100,
  });
}
