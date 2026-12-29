import {
  cpSync,
  lstatSync,
  readdirSync,
  statSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {withStagedNodeModules} from '../../git/scoped-npm-preparation.ts';

function installed(paths: readonly (string | undefined)[]) {
  return paths.find(
    (file): file is string =>
      !!file &&
      isAbsolute(file) &&
      !!statSync(file, {throwIfNoEntry: false})?.isFile(),
  );
}

export function findChromiumBinary() {
  const configured = installed([
    process.env.CHROMIUM_PATH,
    process.env.CHROME_BIN,
  ]);
  if (configured) return configured;
  const windows = process.platform === 'win32';
  const mac = process.platform === 'darwin';
  const root =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    join(
      windows
        ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
        : mac
          ? join(homedir(), 'Library', 'Caches')
          : process.env.XDG_CACHE_HOME || join(homedir(), '.cache'),
      'ms-playwright',
    );
  if (
    isAbsolute(root) &&
    statSync(root, {throwIfNoEntry: false})?.isDirectory()
  ) {
    const builds = readdirSync(root)
      .filter(name => /^chromium-\d+$/.test(name))
      .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}));
    for (const build of builds) {
      const folder = join(root, build);
      const binary = installed(
        windows
          ? ['chrome-win64', 'chrome-win'].map(dir =>
              join(folder, dir, 'chrome.exe'),
            )
          : mac
            ? ['chrome-mac-arm64', 'chrome-mac-x64'].map(dir =>
                join(
                  folder,
                  dir,
                  'Google Chrome for Testing.app',
                  'Contents',
                  'MacOS',
                  'Google Chrome for Testing',
                ),
              )
            : ['chrome-linux64', 'chrome-linux'].map(dir =>
                join(folder, dir, 'chrome'),
              ),
      );
      if (binary) return binary;
    }
  }
  const system = installed(
    windows
      ? [
          process.env.ProgramFiles,
          process.env['ProgramFiles(x86)'],
          process.env.LOCALAPPDATA,
        ].flatMap(base =>
          base
            ? [
                join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
                join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
              ]
            : [],
        )
      : mac
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
          ]
        : [
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/google-chrome',
          ],
  );
  if (system) return system;
  throw Error(
    'Chromium is unavailable. Set CHROME_BIN to an installed browser.',
  );
}

export const backgroundTestEnv = {
  CI: '1',
  PWDEBUG: '',
  PLAYWRIGHT_HTML_OPEN: 'never',
  BROWSER: 'none',
};

function checkBrowserLaunch(source: string, file: string) {
  const code = source
    .split(/\r?\n/)
    .filter(line => !/^\s*(?:\/\/|#)/.test(line))
    .join('\n');
  if (
    /--(?:headed|no-headless)\b|\bheadless["']?\s*[:=]\s*(?:false|0)\b|\b(?:bringToFront|app\.focus|page\.pause|os\.startfile|webbrowser\.open(?:_new(?:_tab)?)?)\s*\(|\b(?:spawn|execFile|exec)(?:Sync)?\s*\(\s*['"](?:explorer(?:\.exe)?|open|xdg-open|start)(?=["'\s])/i.test(
      code,
    ) ||
    /\bplaywright\s+(?:codegen\b|test\b[^\r\n]*?--(?:ui|debug)\b)|\bPWDEBUG\s*=\s*['"]?(?:1|console)\b/i.test(
      code,
    ) ||
    (/--remote-debugging-(?:port|pipe)\b|\b(?:spawn|execFile)(?:Sync)?\s*\(\s*(?:['"][^'"\r\n]*(?:msedge|chrome|chromium|firefox)(?:\.exe)?['"]|process\.env\.(?:EDGE_PATH|CHROME_BIN|CHROMIUM_PATH))\s*,/i.test(
      code,
    ) &&
      !/--headless\b/.test(code))
  )
    throw Error(
      '验收只能在后台运行，请移除前台启动或抢焦操作并使用无头浏览器。' + file,
    );
}

function checkLauncher(command: string, source: string) {
  for (const part of command.split(/&&|\|\||[;\r\n]/)) {
    if (
      /^\s*(?:explorer(?:\.exe)?|open|xdg-open|start|start-process)\s+/i.test(
        part,
      ) ||
      (/^\s*(?:msedge|chrome|chromium|firefox)(?:\.exe)?\s+/i.test(part) &&
        !/\s--headless(?:\s|=|$)/i.test(part))
    )
      throw Error('验收不能调用桌面启动器或前台浏览器。' + source);
  }
  checkBrowserLaunch(command, source);
}

export function checkBackgroundCommand(
  cwd: string,
  executable: string,
  args: readonly string[],
) {
  const name = executable
    .split(/[\\/]/)
    .at(-1)!
    .replace(/\.(?:exe|cmd)$/i, '')
    .toLowerCase();
  checkLauncher(name + ' ' + args.join(' '), name);
  if (name === 'node') {
    const files = args.filter(
      arg =>
        /^[\w./-]+\.[cm]?js$/i.test(arg) &&
        !isAbsolute(arg) &&
        lstatSync(resolve(cwd, arg), {throwIfNoEntry: false})?.isFile(),
    );
    if (files.length) checkBackgroundTests(cwd, files);
  }
  if (/^(?:npm|pnpm|yarn)$/.test(name)) {
    const script = ['run', 'run-script'].includes(args[0] ?? '')
      ? args[1]
      : args[0];
    const file = join(cwd, 'package.json');
    if (
      !script ||
      !/^[\w:.-]+$/.test(script) ||
      !lstatSync(file, {throwIfNoEntry: false})?.isFile()
    )
      return;
    const scripts = JSON.parse(
      readFileSync(file, 'utf8').replace(/^\uFEFF/, ''),
    ).scripts;
    for (const key of ['pre' + script, script, 'post' + script]) {
      const command = scripts?.[key];
      if (typeof command === 'string')
        checkLauncher(command, 'package.json / ' + key);
    }
  }
}

export function checkBackgroundTests(
  cwd: string,
  files: readonly string[],
  playwright = false,
) {
  const paths = [...files];
  if (playwright)
    for (const ext of ['ts', 'js', 'mjs', 'cjs', 'mts', 'cts']) {
      const file = 'playwright.config.' + ext;
      if (lstatSync(join(cwd, file), {throwIfNoEntry: false})) paths.push(file);
    }
  const root = realpathSync(cwd);
  const sources: string[] = [];
  for (const file of paths) {
    const path = resolve(root, file);
    const part = relative(root, path);
    if (
      !part ||
      isAbsolute(part) ||
      part === '..' ||
      part.startsWith('..' + sep) ||
      !lstatSync(path).isFile() ||
      relative(path, realpathSync(path))
    )
      throw Error('验收脚本必须是项目内的普通文件。' + file);
    const source = readFileSync(path, 'utf8');
    checkBrowserLaunch(source, file);
    sources.push(source);
  }
  return sources.join('\n');
}

export function hostPlaywrightPackages() {
  const resolve = createRequire(import.meta.url).resolve;
  return ['@playwright/test', 'playwright', 'playwright-core'].map(name => {
    const file = resolve(name + '/package.json');
    const {version} = JSON.parse(readFileSync(file, 'utf8')) as {
      version: string;
    };
    return {name, path: dirname(file), version};
  });
}

export function browserCheckRuntime(source: string, playwrightSuite = false) {
  checkBrowserLaunch(source, '');
  const usesPlaywright =
    playwrightSuite ||
    /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"](?:@playwright\/test|playwright(?:-core|\/test)?)['"]/.test(
      source,
    );
  const direct =
    /\bprocess\.env\.(?:CHROMIUM_PATH|CHROME_BIN)\b/.test(source) &&
    /--(?:remote-debugging-(?:port|pipe)|headless)\b/.test(source);
  if (!usesPlaywright && !direct) return;
  const packages = usesPlaywright ? hostPlaywrightPackages() : [];
  const browser = findChromiumBinary();
  const info = statSync(browser);
  return {
    browser,
    identity: [packages.map(p => p.version), browser, info.size, info.mtimeMs],
    stage(cwd: string) {
      for (const pkg of packages) {
        cpSync(pkg.path, join(cwd, 'node_modules', pkg.name), {
          recursive: true,
          force: false,
          errorOnExist: true,
        });
      }
      return {CHROMIUM_PATH: browser, CHROME_BIN: browser};
    },
  };
}

function explicitBrowserInputs() {
  return (
    process.env.HARNESSLESS_TESTPILOT_NPM_PIN !== undefined ||
    process.env.HARNESSLESS_TESTPILOT_NPM_LOCK !== undefined
  );
}

export function availablePlaywrightVersion() {
  if (explicitBrowserInputs()) return;
  try {
    const tools = hostPlaywrightPackages();
    const version = tools[0]!.version;
    if (tools.every(t => t.version === version)) return version;
  } catch {
    return;
  }
}

function compatiblePlaywrightTool(manifest: string) {
  try {
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    if (
      pkg?.private !== true ||
      Object.keys(pkg).some(
        key =>
          ![
            'private',
            'name',
            'version',
            'type',
            'description',
            'scripts',
            'devDependencies',
            'license',
          ].includes(key),
      ) ||
      Object.keys(pkg.devDependencies ?? {}).length !== 1
    )
      return false;
    const range = pkg.devDependencies['@playwright/test'];
    if (typeof range !== 'string') return false;
    const installed = availablePlaywrightVersion();
    if (!installed) return false;
    if (range === installed) return true;
    // Only stable, full versions with a nonzero major have these simple bounds.
    const stable = /^([1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/;
    const actual = stable.exec(installed);
    const required = stable.exec(range.slice(1));
    if (
      !actual ||
      !required ||
      actual[1] !== required[1] ||
      !['^', '~'].includes(range[0]!)
    )
      return false;
    return actual[2] === required[2]
      ? Number(actual[3]) >= Number(required[3])
      : range[0] === '^' && Number(actual[2]) > Number(required[2]);
  } catch {
    return false;
  }
}

export function projectManagesDependencies(
  cwd: string,
  registeredBrowser = false,
) {
  if (registeredBrowser && explicitBrowserInputs()) return true;
  if (
    [
      'node_modules',
      'package-lock.json',
      'npm-shrinkwrap.json',
      'pnpm-lock.yaml',
      'yarn.lock',
      'bun.lock',
      'bun.lockb',
    ].some(file => lstatSync(join(cwd, file), {throwIfNoEntry: false}))
  )
    return true;
  const manifest = join(cwd, 'package.json');
  const info = lstatSync(manifest, {throwIfNoEntry: false});
  if (!info) return false;
  return (
    !registeredBrowser ||
    !info.isFile() ||
    info.size > 128_000 ||
    !compatiblePlaywrightTool(manifest)
  );
}

export function withBrowserTestRuntime<T>(
  cwd: string,
  source: string,
  playwrightSuite: boolean,
  run: (browser?: string) => Promise<T>,
  registeredBrowser = false,
) {
  if (projectManagesDependencies(cwd, playwrightSuite && registeredBrowser))
    return run();
  const runtime = browserCheckRuntime(source, playwrightSuite);
  if (!runtime) return run();
  return withStagedNodeModules(
    realpathSync(cwd),
    stage => {
      runtime.stage(stage);
    },
    () => run(runtime.browser),
  );
}
