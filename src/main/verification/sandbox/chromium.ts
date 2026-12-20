import {cpSync, readdirSync, statSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join} from 'node:path';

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

export function browserCheckRuntime(source: string) {
  const usesPlaywright =
    /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"]playwright(?:-core)?['"]/.test(
      source,
    );
  const direct =
    /\bprocess\.env\.(?:CHROMIUM_PATH|CHROME_BIN)\b/.test(source) &&
    /--(?:remote-debugging-(?:port|pipe)|headless)\b/.test(source);
  if (!usesPlaywright && !direct) return;
  const resolve = createRequire(import.meta.url).resolve;
  const packages = (
    usesPlaywright ? ['playwright', 'playwright-core'] : []
  ).map(name => {
    const file = resolve(name + '/package.json');
    const {version} = JSON.parse(readFileSync(file, 'utf8')) as {
      version: string;
    };
    return {name, path: dirname(file), version};
  });
  const browser = findChromiumBinary();
  const info = statSync(browser);
  return {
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
