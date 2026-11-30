import {execFile} from 'node:child_process';
import {cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, relative, resolve, toNamespacedPath} from 'node:path';
import {promisify} from 'node:util';
import {build} from 'esbuild';

const output = resolve(process.argv[2] ?? './electron-node-host.json');
const root = process.cwd();
const temp = await realpath(tmpdir());
const scratch = await mkdtemp(join(temp, 'forge-packaged-pnpm-'));
const execute = promisify(execFile);
try {
  const dist = join(scratch, 'runtime');
  await cp(resolve(root, 'node_modules/electron/dist'), dist, {recursive: true});
  const fixtureApp = join(dist, 'resources/app');
  await mkdir(fixtureApp, {recursive: true});
  await writeFile(join(fixtureApp, 'package.json'), JSON.stringify({name: 'forge-pnpm-fixture', main: 'main.cjs'}));
  await build({
    stdin: {
      loader: 'ts', resolveDir: root, sourcefile: 'packaged-pnpm-fixture.ts',
      contents: `import {app} from 'electron';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {SandboxProcessRunner} from './src/sandbox/process-runner.ts';
const scratch = process.env.FORGE_PNPM_PACKAGED_PROBE!;
const profile = join(scratch, 'profile');
mkdirSync(profile, {recursive: true});
app.setPath('userData', profile);
if (!app.requestSingleInstanceLock()) {
  app.exit(47);
} else {
  void app.whenReady().then(async () => {
    const runner = new SandboxProcessRunner();
    const results = [];
    for (const executable of ['npm', 'pnpm']) {
      const probe = await runner.run({executable, args: ['--version'], cwd: scratch, timeoutMs: 8000});
      results.push({
        executable, launcherKind: runner.resolveExecutable(executable)?.split('.').at(-1),
        exitCode: probe.exitCode, stdout: probe.stdout.trim(), timedOut: probe.timedOut,
      });
    }
    let gate;
    if (results.every(item => item.exitCode === 0 && !item.timedOut)) {
      const checkout = join(scratch, 'fixture-project');
      mkdirSync(checkout);
      writeFileSync(join(checkout, 'package.json'), JSON.stringify({name: 'packaged-pnpm-fixture', private: true, scripts: {test: 'node --test --test-reporter=tap host.test.cjs'}}));
      writeFileSync(join(checkout, 'host.test.cjs'), 'const test=require("node:test"); const assert=require("node:assert/strict"); test("native Node host", () => assert.equal(process.versions.electron,undefined));');
      const lock = await runner.runCommandString('pnpm install --offline --lockfile-only', checkout, 12000);
      if (lock.exitCode !== 0) throw new Error(lock.stderr || lock.stdout);
      const command = 'pnpm install --offline --frozen-lockfile && npm test';
      const result = await runner.runCommandString(command, checkout, 12000);
      const testLine = result.stdout.match(/^ok 1 - native Node host$/m)?.[0];
      gate = {command, exitCode: result.exitCode, timedOut: result.timedOut, testLine};
    }
    writeFileSync(join(scratch, 'result.json'), JSON.stringify({packaged: app.isPackaged, electronVersion: process.versions.electron, results, gate}, null, 2) + '\\n');
    app.exit(0);
  }).catch(error => {console.error(error); app.exit(2);});
}`
    },
    outfile: join(fixtureApp, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'],
  });
  const app = join(dist, 'ForgePnpmFixture.exe');
  await rename(join(dist, 'electron.exe'), app);
  const settings = join(scratch, 'settings');
  await mkdir(settings);
  const env = {...process.env, FORGE_PNPM_PACKAGED_PROBE: scratch, APPDATA: settings, LOCALAPPDATA: settings, PNPM_HOME: join(settings, 'pnpm')};
  delete env.ELECTRON_RUN_AS_NODE;
  await execute(app, [], {cwd: scratch, env, windowsHide: true, timeout: 45_000});
  await writeFile(output, await readFile(join(scratch, 'result.json')));
} finally {
  if (relative(temp, dirname(await realpath(scratch))) === '') {
    await rm(toNamespacedPath(scratch), {recursive: true, force: true, maxRetries: 8, retryDelay: 200});
  }
}
