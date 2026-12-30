import {
  backgroundTestEnv,
  checkBackgroundTests,
  findChromiumBinary,
} from '../sandbox/chromium.ts';
import {type BotVerification, testPilotEnabled} from './bot-verification.ts';
import {createHash} from 'node:crypto';
import {
  closeSync,
  lstatSync,
  openSync,
  readSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import {withVerificationDirectory} from '../sandbox/verification-directory.ts';
import {basename, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {
  nodeScreenshotPaths,
  nodeTestFiles,
} from '../../spec-workflow/initial-verification.ts';
import {pathToFileURL} from 'node:url';
import {stripVTControlCharacters} from 'node:util';
import {nodeExecutable} from '../sandbox/node-host.ts';
import type {
  ISandboxProcessRunner,
  ProcessRunResult,
} from '../sandbox/contracts.ts';
import type {
  TestArtifact,
  TestPlan,
  TestRunReport,
} from '../../../shared/testing-types.ts';
import {decideTestGate, parseTestResult} from './report.ts';

const nodeReporter = `export default async function* (events) {
  const cases = [];
  const errors = [];
  let coverage;
  let browserLaunched = false;
  for await (const {type, data} of events) {
    if (type === 'test:coverage') coverage = data.summary.totals;
    if (type === 'test:stderr' && process.env.DEBUG === 'pw:browser' && String(data.message).includes('pw:browser')) {
      if (/<launched> pid=[1-9]/.test(data.message)) browserLaunched = true;
      continue;
    }
    if (type === 'test:stderr' && errors.length < 5) errors.push(String(data.message).slice(0, 1500));
    if (!['test:pass', 'test:fail'].includes(type) || (data.details?.type === 'suite' && !data.skip && !data.todo)) continue;
    if (type === 'test:fail' && errors.length < 5) errors.push(String(data.details?.error?.stack ?? '').slice(0, 1500));
    if (data.file && (data.file === data.name || data.file.replaceAll('\\\\', '/').endsWith('/' + data.name.replaceAll('\\\\', '/')))) continue;
    if (cases.length >= 2000) throw new Error('Test report exceeded 2000 cases');
    cases.push({name: data.name, file: data.file, status: data.skip || data.todo ? 'skipped' : type === 'test:pass' ? 'passed' : 'failed'});
  }
  yield JSON.stringify({cases, coverage, errors, browserLaunched});
};`;

// Playwright JSON omits pending API calls. Titles and arguments may contain user input.
const timeoutReporter = `const {relative, sep} = require('node:path');
module.exports = class {
  printsToStdio() { return false; }
  onTestEnd(test, result) {
    if (result.status !== 'timedOut') return;
    const file = relative(process.cwd(), test.location.file).split(sep).join('/');
    if (!/^[\\w./-]{1,256}$/.test(file) || file.includes('..') || file.startsWith('/')) return;
    const pending = [];
    const steps = [...result.steps];
    for (const step of steps) {
      steps.push(...step.steps);
      if ((step.duration < 0 || /test timeout/i.test(step.error?.message ?? ''))
          && ['pw:api', 'expect'].includes(step.category)
          && step.location?.file === test.location.file) pending.push(step.location);
    }
    if (pending.length !== 1) return;
    const {line, column} = pending[0];
    if (![line, column].every(n => Number.isSafeInteger(n) && n > 0)) return;
    console.log('Playwright pending step at ' + file + ':' + line + ':' + column);
  }
};`;

const toolEnvironment = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'SystemDrive',
  'WINDIR',
  'COMSPEC',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramData',
  'LOCALAPPDATA',
  'USERPROFILE',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'PLAYWRIGHT_BROWSERS_PATH',
];

function readJson(file: string): unknown {
  const entry = lstatSync(file, {throwIfNoEntry: false});
  if (!entry?.isFile() || entry.size > 4_000_000)
    throw new Error('Missing or oversized framework report');
  return JSON.parse(readFileSync(file, 'utf8'));
}

export const MAX_TEST_ARTIFACTS = 16;

export class BrowserArtifacts {
  readonly files: TestArtifact[] = [];
  private available = 8 * 1024 * 1024;
  private readonly limit: number;
  error?: string;

  constructor(mode: 'preview' | 'test' = 'preview') {
    this.limit = mode === 'test' ? MAX_TEST_ARTIFACTS : 8;
  }

  screenshot(name: unknown, body: unknown) {
    if (
      typeof name !== 'string' ||
      !/^[\p{L}\p{N}_][\p{L}\p{N} ._-]{0,154}$/u.test(name) ||
      name.includes('..') ||
      typeof body !== 'string' ||
      !this.canFit(
        Math.floor(body.length / 4) * 3 -
          (body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0),
      )
    ) {
      this.error =
        'Invalid or oversized inline Playwright screenshot. Use a short filename, up to 16 files and 8 MiB in total.';
      return;
    }
    const bytes = Buffer.from(body, 'base64');
    if (
      bytes.toString('base64') !== body ||
      bytes.length < 33 ||
      bytes.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
      !bytes.readUInt32BE(16) ||
      !bytes.readUInt32BE(20)
    ) {
      this.error = 'Invalid inline Playwright PNG.';
      return;
    }
    this.add(
      'inline/' +
        (this.files.length + 1) +
        '/' +
        (name.endsWith('.png') ? name : name + '.png'),
      'image/png',
      bytes,
    );
  }

  overflow() {
    if (this.limit === MAX_TEST_ARTIFACTS)
      this.error =
        'Playwright screenshots exceed 16 files or 8 MiB. Preserve every required view in smaller captures or separate suites.';
  }

  canFit(bytes: number) {
    return (
      this.files.length < this.limit && bytes >= 0 && bytes <= this.available
    );
  }

  add(name: string, mediaType: TestArtifact['mediaType'], bytes: Buffer) {
    const magic = mediaType === 'image/png' ? '89504e470d0a1a0a' : '504b0304';
    if (
      !this.canFit(bytes.length) ||
      !bytes.subarray(0, magic.length / 2).equals(Buffer.from(magic, 'hex'))
    )
      return;
    this.available -= bytes.length;
    this.files.push({
      name,
      mediaType,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      base64: bytes.toString('base64'),
    });
  }
}

function pngWidth(path: string) {
  const header = Buffer.alloc(24);
  const fd = openSync(path, 'r');
  try {
    if (
      readSync(fd, header, 0, header.length, 0) !== header.length ||
      header.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452'
    )
      return 0;
    return header.readUInt32BE(16);
  } finally {
    closeSync(fd);
  }
}

export function readNodeScreenshots(
  dir: string,
  output: string,
  images = new BrowserArtifacts('test'),
) {
  for (const file of new Set(nodeScreenshotPaths(output))) {
    const path = relative(dir, file);
    if (
      !isAbsolute(file) ||
      isAbsolute(path) ||
      path.startsWith('..' + sep) ||
      !path ||
      path.includes(':') ||
      relative(file, realpathSync(file))
    )
      throw Error('测试截图必须位于本次隔离目录内。');
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || !images.canFit(stat.size))
      throw Error('测试截图为空、超限或不是独立文件。');
    images.screenshot(basename(file), readFileSync(file).toString('base64'));
    if (images.error) throw Error(images.error);
  }
  if (!images.files.length) throw Error('本次测试没有提供实际截图。');
  return images.files;
}

export function browserArtifacts(
  root: string,
  selected?: ReadonlySet<string>,
  artifacts = new BrowserArtifacts(),
): TestArtifact[] {
  const counts = new Map<number, number>();
  const candidates: {
    name: string;
    path: string;
    mediaType: TestArtifact['mediaType'];
    rank: number;
  }[] = [];
  const visit = (dir: string, prefix: string, depth: number) => {
    if (depth > 3 || !lstatSync(dir, {throwIfNoEntry: false})?.isDirectory())
      return;
    for (const entry of readdirSync(dir, {withFileTypes: true})) {
      if (candidates.length >= 512) {
        artifacts.overflow();
        break;
      }
      const path = join(dir, entry.name);
      const name = prefix + entry.name;
      if (entry.isDirectory()) visit(path, name + '/', depth + 1);
      if (!entry.isFile() || (selected && !selected.has(name))) continue;
      const mediaType = entry.name.endsWith('.png')
        ? 'image/png'
        : entry.name === 'trace.zip'
          ? 'application/zip'
          : null;
      if (!mediaType) continue;
      const info = lstatSync(path);
      if (!info.isFile() || info.nlink !== 1) continue;
      if (!artifacts.canFit(info.size)) {
        if (mediaType === 'image/png') artifacts.overflow();
        continue;
      }
      const width = mediaType === 'image/png' ? pngWidth(path) : 0;
      const rank =
        mediaType === 'image/png'
          ? (counts.get(width) ?? 0)
          : Number.MAX_SAFE_INTEGER;
      if (mediaType === 'image/png') counts.set(width, rank + 1);
      candidates.push({name, path, mediaType, rank});
    }
  };
  visit(root, '', 0);
  // Give each capture width a turn before retaining more frames of the same size.
  for (const {name, mediaType, path} of candidates.sort(
    (a, b) => a.rank - b.rank,
  )) {
    const info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1) continue;
    if (!artifacts.canFit(info.size)) {
      if (mediaType === 'image/png') artifacts.overflow();
      continue;
    }
    artifacts.add(name, mediaType, readFileSync(path));
  }
  return artifacts.files;
}

const pytestReporter = `import json, os

_results = {}

def pytest_runtest_logreport(report):
    nodeid = report.nodeid
    if report.when == 'setup':
        if report.failed:
            _results[nodeid] = 'error'
        elif report.skipped:
            _results[nodeid] = 'xfailed' if hasattr(report, 'wasxfail') else 'skipped'
    elif report.when == 'call':
        if report.failed:
            _results[nodeid] = 'failed'
        elif report.skipped:
            _results[nodeid] = 'xfailed' if hasattr(report, 'wasxfail') else 'skipped'
        elif hasattr(report, 'wasxfail'):
            _results[nodeid] = 'xpassed'
        else:
            _results[nodeid] = 'passed'
    elif report.when == 'teardown' and report.failed and _results.get(nodeid) in (None, 'passed'):
        _results[nodeid] = 'error'

def pytest_sessionfinish(session, exitstatus):
    target = os.environ.get('HARNESSLESS_PYTEST_REPORT_FILE')
    if not target:
        return
    with open(target, 'w', encoding='utf-8') as f:
        json.dump({'tests': [{'nodeid': k, 'outcome': v} for k, v in _results.items()]}, f)
`;

function frameworkCommand(
  plan: TestPlan,
  cwd: string,
  dir: string,
  browser?: string,
): {
  readonly executable: string;
  readonly args: readonly string[];
  readonly report: string;
  readonly coverage?: string;
  readonly extraEnv?: Readonly<Record<string, string>>;
} {
  const report = join(dir, 'report.json');
  const coverageEnabled =
    plan.minLineCoverage !== undefined || plan.minBranchCoverage !== undefined;
  const coverage = join(
    dir,
    plan.framework === 'pytest' ? 'coverage.json' : 'coverage-summary.json',
  );
  // Prefix explicit paths so no selected test can be interpreted as a CLI option.
  const files = plan.files.map(file => `./${file}`);
  const node = nodeExecutable();
  switch (plan.framework) {
    case 'node': {
      const reporter = join(dir, 'reporter.mjs');
      writeFileSync(reporter, nodeReporter);
      return {
        executable: node,
        args: [
          '--test',
          '--test-concurrency=1',
          `--test-reporter=${pathToFileURL(reporter).href}`,
          `--test-reporter-destination=${report}`,
          ...(coverageEnabled ? ['--experimental-test-coverage'] : []),
          ...files,
        ],
        report,
      };
    }
    case 'pytest': {
      const pluginPath = join(dir, 'harnessless_pytest_reporter.py');
      writeFileSync(pluginPath, pytestReporter);
      const sep = process.platform === 'win32' ? ';' : ':';
      const existingPythonPath = process.env['PYTHONPATH'];
      const pythonPath = [dir, cwd, existingPythonPath]
        .filter(Boolean)
        .join(sep);
      return {
        executable: process.env['HARNESSLESS_TESTPILOT_PYTHON'] || 'python',
        args: [
          '-m',
          'pytest',
          '-p',
          'harnessless_pytest_reporter',
          ...(coverageEnabled
            ? [
                '-p',
                'pytest_cov',
                '--cov=.',
                '--cov-branch',
                `--cov-report=json:${coverage}`,
              ]
            : []),
          ...files,
        ],
        report,
        coverage,
        extraEnv: {
          PYTHONPATH: pythonPath,
          HARNESSLESS_PYTEST_REPORT_FILE: report,
          PYTEST_DISABLE_PLUGIN_AUTOLOAD: '1',
        },
      };
    }
    case 'jest':
      return {
        executable: node,
        args: [
          join(cwd, 'node_modules/jest/bin/jest.js'),
          '--ci',
          '--runInBand',
          '--json',
          `--outputFile=${report}`,
          ...(coverageEnabled
            ? [
                '--coverage',
                '--coverageReporters=json-summary',
                `--coverageDirectory=${dir}`,
              ]
            : []),
          '--runTestsByPath',
          ...files,
        ],
        report,
        coverage,
      };
    case 'vitest':
      return {
        executable: node,
        args: [
          join(cwd, 'node_modules/vitest/vitest.mjs'),
          'run',
          '--reporter=json',
          `--outputFile=${report}`,
          ...(coverageEnabled
            ? [
                '--coverage.enabled',
                '--coverage.reporter=json-summary',
                `--coverage.reportsDirectory=${dir}`,
              ]
            : []),
          ...files,
        ],
        report,
        coverage,
      };
    case 'playwright': {
      const config = join(dir, 'host-playwright.cjs');
      const useHostBrowser =
        !!(browser || process.env.CHROMIUM_PATH) &&
        !['ts', 'js', 'mjs', 'cjs', 'mts', 'cts'].some(ext =>
          lstatSync(join(cwd, 'playwright.config.' + ext), {
            throwIfNoEntry: false,
          }),
        );
      if (useHostBrowser)
        writeFileSync(
          config,
          'module.exports=' +
            JSON.stringify({
              testDir: cwd,
              use: {
                launchOptions: {
                  executablePath: browser ?? findChromiumBinary(),
                  headless: true,
                },
              },
            }),
          {flag: 'wx'},
        );
      const reporter = join(dir, 'timeout-reporter.cjs');
      if (!reporter.includes(','))
        writeFileSync(reporter, timeoutReporter, {flag: 'wx'});
      return {
        executable: node,
        args: [
          join(cwd, 'node_modules/@playwright/test/cli.js'),
          'test',
          ...(useHostBrowser ? ['--config=' + config] : []),
          reporter.includes(',')
            ? '--reporter=json'
            : `--reporter=json,${reporter}`,
          '--workers=1',
          '--retries=0',
          '--trace=off',
          `--output=${join(dir, 'browser')}`,
          ...plan.files.map(
            file => `${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
          ),
        ],
        report,
        extraEnv: {PLAYWRIGHT_JSON_OUTPUT_FILE: report},
      };
    }
  }
}

export const testPilotDisabled =
  'The host operator must enable trusted local TestPilot execution.';

export function unexecutedTestReport(
  plan: TestPlan,
  message: string,
): TestRunReport {
  const base = {
    command: [],
    cases: [],
    coverage: {lines: null, branches: null},
    exitCode: null,
    durationMs: 0,
    timedOut: false,
    log: '',
  };
  return {
    ...base,
    framework: plan.framework,
    level: plan.level,
    ...(plan.double ? {double: plan.double} : {}),
    ...decideTestGate({...base, plan, reportError: message}),
  };
}

export async function executeTestSuite(
  input: {
    readonly runner: ISandboxProcessRunner;
    readonly cwd: string;
    readonly plan: TestPlan;
    readonly blockedCommandPatterns: readonly string[];
    readonly signal?: AbortSignal;
    readonly target?: import('../../../shared/testing-types.ts').TestEnvironmentTarget;
    readonly testPilot?: BotVerification;
    readonly frozenBrowserTest?: string;
  },
  browser?: string,
): Promise<TestRunReport> {
  const {runner, cwd, plan, signal, blockedCommandPatterns, target} = input;
  if (!testPilotEnabled(target ? undefined : input.testPilot, plan))
    return unexecutedTestReport(plan, testPilotDisabled);
  const nodeBrowser = input.frozenBrowserTest;
  if (
    nodeBrowser !== undefined &&
    (!browser ||
      target ||
      plan.framework !== 'playwright' ||
      plan.files.length !== 1 ||
      !input.testPilot?.(plan) ||
      nodeTestFiles(nodeBrowser).length !== 1 ||
      nodeBrowser !== 'node --test ' + plan.files[0])
  )
    return unexecutedTestReport(plan, 'Unverified Node browser test entry.');
  // Keep the registered Playwright suite and use its frozen Node entry for collection.
  const entry = nodeBrowser ? {...plan, framework: 'node' as const} : plan;
  if (target) {
    const url = URL.parse(target.baseUrl);
    if (
      !url ||
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^[\w.-]{1,80}$/.test(target.id) ||
      !target.revision.trim() ||
      target.revision.length > 160
    ) {
      return unexecutedTestReport(
        plan,
        'Invalid test environment, base URL or expected revision.',
      );
    }
  }
  for (const file of plan.files) {
    if (!lstatSync(resolve(cwd, file), {throwIfNoEntry: false})?.isFile())
      return unexecutedTestReport(plan, `Required test file missing: ${file}`);
  }
  try {
    checkBackgroundTests(cwd, plan.files, plan.framework === 'playwright');
  } catch (error) {
    return unexecutedTestReport(plan, String(error));
  }
  return withVerificationDirectory('forge-testpilot', async dir => {
    const command = frameworkCommand(entry, cwd, dir, browser);
    let run: ProcessRunResult;
    try {
      run = await runner.run({
        executable: command.executable,
        args: command.args,
        browserTest: plan.framework === 'playwright',
        extraEnv: {
          ...command.extraEnv,
          ...(entry.framework === 'node'
            ? {TMP: dir, TMPDIR: dir, TEMP: dir}
            : {}),
          ...backgroundTestEnv,
          ...(nodeBrowser ? {DEBUG: 'pw:browser'} : {}),
          ...(browser ? {CHROMIUM_PATH: browser, CHROME_BIN: browser} : {}),
          HARNESSLESS_TEST_ARTIFACTS_DIR: join(dir, 'browser'),
          ...(target
            ? {
                HARNESSLESS_TEST_BASE_URL: target.baseUrl,
                HARNESSLESS_TEST_ENVIRONMENT: target.id,
                HARNESSLESS_EXPECTED_REVISION: target.revision,
              }
            : {}),
        },
        inheritEnv: toolEnvironment,
        maxOutputChars: 8_000,
        cwd,
        timeoutMs: plan.timeoutMs,
        blockedCommandPatterns,
        signal,
      });
    } catch (error) {
      return unexecutedTestReport(
        plan,
        error instanceof Error ? error.message : 'Test process did not start',
      );
    }
    let log = stripVTControlCharacters(
      [run.stdout, run.stderr].filter(Boolean).join('\n'),
    ).slice(-8_000);
    let reportError: string | undefined;
    let result: ReturnType<typeof parseTestResult> = {
      cases: [],
      coverage: {lines: null, branches: null},
    };
    try {
      const json = readJson(command.report);
      if (
        nodeBrowser &&
        (json as {browserLaunched?: boolean}).browserLaunched !== true
      )
        reportError =
          'No Playwright browser launch was observed in the Node test.';
      const nodeErrors =
        entry.framework === 'node'
          ? (json as {errors?: unknown})?.errors
          : undefined;
      if (Array.isArray(nodeErrors))
        log = [log, ...nodeErrors.filter(error => typeof error === 'string')]
          .join('\n')
          .slice(-8_000);
      const coverage =
        command.coverage && lstatSync(command.coverage, {throwIfNoEntry: false})
          ? readJson(command.coverage)
          : entry.framework === 'node'
            ? (json as {coverage?: unknown})?.coverage
            : undefined;
      result = parseTestResult(entry, json, coverage);
    } catch {
      reportError =
        'Missing, invalid or oversized structured framework output.';
    }
    const outcome = {
      plan,
      ...result,
      reportError,
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      log,
    };
    return {
      ...result,
      ...decideTestGate(outcome),
      framework: plan.framework,
      level: plan.level,
      command: [command.executable, ...command.args].map(arg =>
        arg
          .replaceAll(pathToFileURL(dir).href, '<report-dir>')
          .replaceAll(dir, '<report-dir>')
          .replaceAll(cwd, '<checkout>'),
      ),
      exitCode: run.exitCode,
      durationMs: run.durationMs,
      timedOut: run.timedOut,
      log,
      ...(target ? {target} : {}),
      ...(plan.double ? {double: plan.double} : {}),
    };
  });
}
