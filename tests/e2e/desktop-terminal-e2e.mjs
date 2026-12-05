// Build with npm run build, then run node verify/desktop-terminal-e2e.mjs.
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const {console, fetch, performance} = globalThis;
const require = createRequire(import.meta.url);
const entry = process.env.HARNESSLESS_TERMINAL_E2E_ENTRY;

if (process.versions.electron && entry) {
  const {app} = require('electron');
  app.once('browser-window-created', (_event, window) => {
    window.webContents.once('did-finish-load', () => {
      void checkDesktop(window).then(
        () => app.quit(),
        error => {
          console.error(error);
          app.quit();
        },
      );
    });
  });
  require(entry);
} else {
  assert.equal(
    process.platform,
    'win32',
    'This desktop check requires Windows ConPTY',
  );
  const fixture = await mkdtemp(
    join(tmpdir(), 'harnessless-desktop-terminal-'),
  );
  const workspace = join(fixture, 'workspace');
  await mkdir(workspace);
  const env = {
    ...process.env,
    HARNESSLESS_DATA_DIR: join(fixture, 'data'),
    HARNESSLESS_TERMINAL_E2E_ENTRY: resolve(
      process.argv[2] ?? 'dist/electron/main.cjs',
    ),
    HARNESSLESS_OFFLINE_DETERMINISTIC: '1',
    HARNESSLESS_OFFLINE_VERIFY: '1',
    HARNESSLESS_SMOKE_EXIT: '0',
    HARNESSLESS_TERMINAL_E2E_STARTED: String(Date.now()),
    HARNESSLESS_TERMINAL_E2E_RESULT: join(fixture, 'result.json'),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.HARNESSLESS_RENDERER_DEV_URL;
  const electron = spawn(
    require('electron'),
    [
      fileURLToPath(import.meta.url),
      '--disable-gpu',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      `--user-data-dir=${join(fixture, 'profile')}`,
    ],
    {cwd: workspace, env, stdio: 'inherit', windowsHide: true},
  );
  const exited = once(electron, 'exit');
  try {
    const result = await Promise.race([
      exited,
      delay(90_000, null, {ref: false}),
    ]);
    assert.ok(result, 'Timed out waiting for the Electron terminal check');
    assert.equal(result[0], 0);
    const report = await readFile(
      env.HARNESSLESS_TERMINAL_E2E_RESULT,
      'utf8',
    ).catch(() => null);
    assert.ok(report, 'Electron closed before completing the terminal checks');
  } finally {
    if (electron.exitCode === null && electron.signalCode === null) {
      if (process.platform === 'win32') {
        await promisify(execFile)(
          'taskkill',
          ['/PID', String(electron.pid), '/T', '/F'],
          {windowsHide: true},
        ).catch(() => undefined);
      } else {
        electron.kill();
      }
      await Promise.race([exited, delay(2_000)]);
    }
    assert.equal(resolve(fixture, '..'), resolve(tmpdir()));
    await rm(fixture, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 100,
    });
  }
}

async function checkDesktop(window) {
  const contents = window.webContents;
  const evaluate = expression => contents.executeJavaScript(expression);
  async function waitFor(message, predicate) {
    const deadline = performance.now() + 18_000;
    while (performance.now() < deadline) {
      const result = await predicate();
      if (result) return result;
      await delay(60);
    }
    const context = await evaluate('document.body.innerText.slice(-1200)');
    throw new Error('Timed out waiting for ' + message + '\n' + context);
  }

  const selector = value =>
    'document.querySelector(' + JSON.stringify(value) + ')';
  const byTest = value => '[data-testid="' + value + '"]';
  const selected = byTest('hrd-native-pty-terminal') + ':not([hidden])';
  const term = selector(selected);
  const rows = selector(selected + ' .xterm-rows');
  const click = id => evaluate(selector(byTest(id)) + '.click()');
  const text = () => evaluate(rows + '?.innerText ?? ""');
  const current = () => evaluate(term + '?.dataset.terminalId');
  const key = (keyCode, modifiers = []) => {
    contents.sendInputEvent({type: 'keyDown', keyCode, modifiers});
    contents.sendInputEvent({type: 'keyUp', keyCode, modifiers});
  };
  const focusTerminal = async () => {
    window.focus();
    contents.focus();
    await evaluate(selector(selected + ' textarea') + '.focus()');
  };
  async function launch(previous) {
    const startedShell = performance.now();
    await click('hrd-tab-add-btn');
    await waitFor('shell launcher', () =>
      evaluate('Boolean(' + selector(byTest('hrd-launch-cli-shell')) + ')'),
    );
    await click('hrd-launch-cli-shell');
    const id = await waitFor('new native shell tab', async () => {
      const active = await current();
      return active && active !== previous ? active : null;
    });
    await waitFor('real PowerShell prompt', async () =>
      /PS [^\n]+>/.test(await text()),
    );
    return {id, readyMs: Math.round(performance.now() - startedShell)};
  }

  async function command(source, output) {
    await focusTerminal();
    contents.insertText(source);
    const suffix = source.slice(-18).replace(/\s/g, '');
    await waitFor('command text to reach the PowerShell prompt', async () =>
      (await text()).replace(/\s/g, '').includes(suffix),
    );
    key('Enter');
    if (output)
      await waitFor(output, async () => (await text()).includes(output));
  }

  async function shellPid() {
    await command(
      "[Console]::WriteLine(('HARNESSLESS' + '-PID-') + $PID)",
      'HARNESSLESS-PID-',
    );
    return waitFor(
      'PowerShell process ID',
      async () =>
        Number(/HARNESSLESS-PID-(\d+)/.exec(await text())?.[1]) || null,
    );
  }

  async function snapshot(name) {
    const directory = process.env.HARNESSLESS_TERMINAL_EVIDENCE_DIR;
    if (directory) {
      await mkdir(directory, {recursive: true});
      await writeFile(
        join(directory, name + '.png'),
        (await contents.capturePage()).toPNG(),
      );
    }
  }

  await waitFor('desktop composer', () =>
    evaluate('Boolean(' + selector(byTest('v4-composer-input')) + ')'),
  );
  const startupMs =
    Date.now() - Number(process.env.HARNESSLESS_TERMINAL_E2E_STARTED);
  console.log('Desktop composer ready in ' + startupMs + 'ms');
  const a = await launch();
  console.log('First PowerShell prompt ready in ' + a.readyMs + 'ms');
  await command("[Console]::WriteLine('中文' + '-回显-A')", '中文-回显-A');
  const firstPid = await shellPid();
  await command(
    "1..130 | ForEach-Object { 'SHELL-A-HISTORY-' + $_ }; Set-Content -LiteralPath './history.ready' -Value 'complete'",
  );
  await waitFor(
    'PowerShell to complete the 130-line command',
    async () =>
      (
        await readFile(join(process.cwd(), 'history.ready'), 'utf8').catch(
          () => '',
        )
      ).trim() === 'complete',
  );
  await waitFor(
    'last history row to be visible after paging down',
    async () => {
      if ((await text()).includes('SHELL-A-HISTORY-130')) return true;
      key('PageDown', ['shift']);
      return false;
    },
  );
  await focusTerminal();
  key('PageUp', ['shift']);
  const reading = await waitFor('historical rows', async () => {
    const visible = await text();
    return visible.includes('SHELL-A-HISTORY-') &&
      !visible.includes('SHELL-A-HISTORY-130')
      ? visible
      : null;
  });
  const scrollBefore = Number(/SHELL-A-HISTORY-(\d+)/.exec(reading)?.[1]);
  await snapshot('terminal-history');

  const b = await launch(a.id);
  await command("[Console]::WriteLine('SECOND' + '-SHELL')", 'SECOND-SHELL');
  const secondPid = await shellPid();
  await click('hrd-tab-terminal-' + a.id);
  await waitFor(
    'first terminal to be visible again',
    async () => (await current()) === a.id,
  );
  await delay(160);
  const scrollAfter = Number(/SHELL-A-HISTORY-(\d+)/.exec(await text())?.[1]);
  console.log(JSON.stringify({scrollBefore, scrollAfter}));
  assert.equal(
    scrollAfter,
    scrollBefore,
    'Tab switching preserves the first visible history line',
  );
  assert.equal(
    await text(),
    reading,
    'Tab switching preserves the visible history',
  );
  await click('sidebar-nav-dashboard');
  await waitFor('Dashboard page', () =>
    evaluate('Boolean(' + selector(byTest('engineering-dashboard-view')) + ')'),
  );
  await click('hrd-tab-terminal-' + a.id);
  await waitFor(
    'first terminal to return from Dashboard',
    async () => (await current()) === a.id,
  );
  await delay(160);
  assert.equal(
    await text(),
    reading,
    'Leaving the terminal workspace preserves the visible history',
  );
  await snapshot('terminal-history-restored');

  const geometry = () =>
    evaluate(
      '(() => {const p=' +
        term +
        ';const s=p.querySelector(".xterm-screen").getBoundingClientRect();const h=p.querySelector(".hrd-xterm-host").getBoundingClientRect();return {right:s.right-h.right,bottom:s.bottom-h.bottom,width:s.width};})()',
    );
  const before = await geometry();
  const [width, height] = window.getSize();
  window.setSize(width > 1300 ? width - 130 : width + 130, height + 60);
  await waitFor('resized xterm grid', async () => {
    const after = await geometry();
    return Math.abs(after.width - before.width) >= 30;
  });
  const after = await geometry();
  assert.ok(after.right <= 0 && after.bottom <= 0, JSON.stringify(after));
  await command("[Console]::WriteLine(('RESIZE' + '-ECHO'))", 'RESIZE-ECHO');
  await snapshot('terminal-resize');

  const bridge = await evaluate(
    '({apiBaseUrl:window.harnessless.apiBaseUrl,sessionToken:window.harnessless.sessionToken})',
  );
  const list = async () =>
    (
      await (
        await fetch(bridge.apiBaseUrl + '/api/v4/terminals', {
          headers: {Authorization: 'Bearer ' + bridge.sessionToken},
        })
      ).json()
    ).terminals;
  const initialShells = (await list()).filter(terminal =>
    [a.id, b.id].includes(terminal.id),
  );
  assert.equal(initialShells.length, 2);
  assert.ok(initialShells.every(terminal => terminal.cliId === 'shell'));
  assert.equal(
    initialShells.find(terminal => terminal.id === a.id)?.pid,
    firstPid,
  );
  assert.equal(
    initialShells.find(terminal => terminal.id === b.id)?.pid,
    secondPid,
  );
  let visibleShellWindows = null;
  if (process.platform === 'win32') {
    const ids = [firstPid, secondPid].join(',');
    const {stdout} = await promisify(execFile)(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '@(Get-Process -Id ' +
          ids +
          ' | Where-Object { $_.MainWindowHandle -ne 0 }).Count',
      ],
      {windowsHide: true, timeout: 10_000},
    );
    assert.match(stdout.trim(), /^\d+$/);
    visibleShellWindows = Number(stdout.trim());
    assert.equal(
      visibleShellWindows,
      0,
      'ConPTY child shells have no visible native window',
    );
  }
  await click('hrd-tab-close-' + b.id);
  await waitFor(
    'closed shell removed from the running terminal list',
    async () => !(await list()).some(terminal => terminal.id === b.id),
  );
  await command('exit 37');
  await waitFor('natural shell exit', () =>
    evaluate(
      selector(byTest('hrd-pty-exit-bar')) + '?.textContent.includes("37")',
    ),
  );
  await evaluate(selector(byTest('hrd-pty-exit-bar') + ' button') + '.click()');
  const restarted = await waitFor('restarted shell', async () => {
    const id = await current();
    return id && id !== a.id ? id : null;
  });
  await waitFor('restarted PowerShell prompt', async () =>
    /PS [^\n]+>/.test(await text()),
  );
  const replacement = (await list()).find(
    terminal => terminal.id === restarted,
  );
  assert.equal(replacement?.cliId, 'shell');
  const restartedPid = await shellPid();
  assert.equal(require('electron').BrowserWindow.getAllWindows().length, 1);
  await click('hrd-tab-close-' + restarted);
  await waitFor(
    'no remaining shell sessions',
    async () => (await list()).length === 0,
  );
  await waitFor('all PowerShell child processes to exit', () =>
    [firstPid, secondPid, restartedPid].every(pid => {
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
        return true;
      }
    }),
  );
  const report = JSON.stringify({
    startupMs,
    shellReadyMs: a.readyMs,
    scrollBefore,
    scrollAfter,
    before,
    after,
    visibleShellWindows,
  });
  await writeFile(process.env.HARNESSLESS_TERMINAL_E2E_RESULT, report);
  const evidence = process.env.HARNESSLESS_TERMINAL_EVIDENCE_DIR;
  if (evidence) await writeFile(join(evidence, 'result.json'), report);
  console.log(report);
  console.log(
    'PASS Electron ConPTY cold open, Chinese echo, scrollback across tabs and routes, resize, exit, restart, and close',
  );
}
