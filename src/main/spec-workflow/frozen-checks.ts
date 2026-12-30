import {mkdirSync, readdirSync} from 'node:fs';
import {dirname, join, relative, sep} from 'node:path';
import type {
  ISandboxProcessRunner,
  ProcessRunResult,
} from '../verification/sandbox/contracts.ts';
import type {TaskGitCandidate} from '../git/task-git-candidate.ts';
import type {ScopedEditReceipt} from '../../shared/scoped-edit-receipt.ts';
import type {FrozenExecution} from './frozen-execution.ts';
import {
  verifyStaticEntry,
  verifyLoopbackConflict,
} from './static-entry-verification.ts';
import {
  backgroundTestEnv,
  checkBackgroundTests,
  withBrowserTestRuntime,
} from '../verification/sandbox/chromium.ts';
import {runCandidateTestSuite} from '../verification/testpilot-candidate.ts';
import {
  requireTrustedTestPilot,
  testPilotEnabled,
} from '../verification/testing/bot-verification.ts';
import {isCompleteTestPass} from '../verification/testing/report.ts';
import {withVerificationDirectory} from '../verification/sandbox/verification-directory.ts';
import {frozenTestFiles, nodeTestFiles} from './initial-verification.ts';
import {stageBuildInputs} from './local-build-inputs.ts';
import {MAX_FROZEN_FILE_BYTES, readLocalSource} from './local-task-files.ts';

export function requireFrozenBrowserTests(plan: FrozenExecution) {
  for (const command of plan.taskTest?.split(' && ') ?? []) {
    if (command.startsWith('npx playwright test '))
      requireTrustedTestPilot(plan.testPilot, {
        framework: 'playwright',
        files: frozenTestFiles(command),
      });
  }
}

export function browserCases(
  tests: FrozenExecution['testCases'] | undefined,
  file: string,
) {
  return (
    tests?.find(s => s.files.length === 1 && s.files[0] === file)
      ?.acceptanceCases ?? {}
  );
}

export function browserTimeoutStep(log: string, file: string) {
  const prefix = 'Playwright pending step at ' + file + ':';
  const hits = log
    .split(/\r?\n/)
    .filter(
      line =>
        line.startsWith(prefix) &&
        /^[1-9]\d{0,6}:[1-9]\d{0,6}$/.test(line.slice(prefix.length)),
    );
  return new Set(hits).size === 1 ? hits[0] : undefined;
}

export async function diagnoseSavedTimeout(
  git: TaskGitCandidate,
  runner: ISandboxProcessRunner,
  worktreesRoot: string,
  prior: ScopedEditReceipt,
  tree: string,
  plan: FrozenExecution,
  file: string,
  signal?: AbortSignal,
) {
  if (
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree) ||
    signal?.aborted ||
    !plan.taskTest?.split(' && ').includes('npx playwright test ' + file) ||
    !prior.edits.some(edit => edit.path === file) ||
    !testPilotEnabled(plan.testPilot, {framework: 'playwright', files: [file]})
  )
    return;
  const {repositoryRoot, baseCommit} = prior;
  const paths = (
    await git.git(repositoryRoot, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--name-only',
      '-z',
      baseCommit,
      tree,
      '--',
    ])
  )
    .split('\0')
    .filter(Boolean);
  if (paths.length !== prior.edits.length) return;
  for (const edit of prior.edits) {
    if (
      !paths.includes(edit.path) ||
      !prior.authorizedPaths.includes(edit.path)
    )
      return;
    const blob = await git.readTreeFile(
      repositoryRoot,
      tree,
      edit.path,
      128_000,
    );
    if (!blob.equals(Buffer.from(edit.content))) return;
  }
  const checked = await git.verifyTree(
    repositoryRoot,
    worktreesRoot,
    baseCommit,
    tree,
    checkout =>
      runCandidateTestSuite({
        testPilot: plan.testPilot,
        runner,
        cwd: checkout,
        signal,
        blockedCommandPatterns: [],
        plan: {
          framework: 'playwright',
          level: 'integration',
          files: [file],
          afterCoding: true,
          acceptanceCases: browserCases(plan.testCases, file),
          timeoutMs: 120_000,
        },
      }),
  );
  const report = checked.result;
  if (
    !checked.inputsChanged &&
    !report.passed &&
    !report.timedOut &&
    report.cases.some(c => c.status === 'failed') &&
    /Test timeout of \d+ms exceeded/.test(report.log)
  )
    return browserTimeoutStep(report.log, file);
}

export function assertCompleteNodeTests(cmd: string, stdout: string) {
  const summary = (label: string) =>
    Number(
      stdout.match(
        new RegExp('^(?:#|ℹ) ' + label + ' ([0-9]+)\\s*$', 'm'),
      )?.[1],
    );
  const passed = summary('pass');
  if (
    !(passed > 0) ||
    passed !== summary('tests') ||
    ['fail', 'cancelled', 'skipped', 'todo'].some(key => summary(key) !== 0)
  )
    throw Error('Incomplete Node test run: ' + cmd);
}

export type FrozenCheckResult = ProcessRunResult & {
  readonly failedCheck?: {readonly command: string; readonly output: string};
};

export function failedFrozenCheck(
  command: string,
  result: ProcessRunResult,
): FrozenCheckResult {
  return {
    ...result,
    failedCheck: {
      command,
      output: [result.stderr, result.stdout].filter(Boolean).join('\n').trim(),
    },
  };
}

export function failedCheckCommand(log: string) {
  // Only the host line immediately after the header identifies the failed step.
  const [header, step] = log.split(/\r?\n/, 2);
  if (!header || !/^(?:验证失败。分支|Verification failed on )/.test(header))
    return;
  if (header.includes(': entry ') && !header.endsWith(' Failed step:')) return;
  if (header.endsWith('未定位失败步骤。')) return;
  return step;
}

export async function buildFrozenData(
  runner: ISandboxProcessRunner,
  root: string,
  build: NonNullable<FrozenExecution['dataBuild']>,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  if (
    build.command !== 'node ' + build.script + ' && ' + build.test ||
    !nodeTestFiles(build.test).length ||
    build.outputs.length !== 1 ||
    build.outputs[0] !== build.output ||
    !build.output.endsWith('.json')
  )
    throw Error('Invalid frozen data build.');
  return withVerificationDirectory('task-check', async cwd => {
    const staged = stageBuildInputs(root, cwd, build, new Set(), true);
    if (!staged.inputs.has(build.script))
      throw Error('Missing frozen builder: ' + build.script);
    const output = join(cwd, build.output);
    const dir = dirname(output);
    mkdirSync(dir, {recursive: true});
    const result = await runner.run({
      executable: 'node',
      args: [
        '--permission',
        '--allow-fs-read=' + cwd,
        '--allow-fs-write=' + (dir === cwd ? output : dir),
        './' + build.script,
      ],
      cwd,
      extraEnv: {...backgroundTestEnv, TMP: cwd, TMPDIR: cwd, TEMP: cwd},
      timeoutMs,
      signal,
      maxOutputChars: 8192,
    });
    if (result.exitCode !== 0 || result.timedOut)
      throw Error(
        'Build failed: node ' +
          build.script +
          ' (exit ' +
          result.exitCode +
          ', timeout ' +
          result.timedOut +
          ') ' +
          (result.stderr || result.stdout).slice(-1800),
      );
    staged.validate();
    for (const entry of readdirSync(cwd, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (entry.isDirectory()) continue;
      const file = relative(cwd, join(entry.parentPath, entry.name))
        .split(sep)
        .join('/');
      if (!entry.isFile() || !staged.inputs.has(file))
        throw Error('Undeclared build output: ' + file);
    }
    const content = readLocalSource(cwd, build.output, MAX_FROZEN_FILE_BYTES);
    const value: unknown = content && JSON.parse(content);
    if (!content || value === null || typeof value !== 'object')
      throw Error('Expected a JSON object or array at ' + build.output);
    return content;
  });
}

export async function verifyFrozenData(
  runner: ISandboxProcessRunner,
  cwd: string,
  build: NonNullable<FrozenExecution['dataBuild']>,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  const generated = await buildFrozenData(
    runner,
    cwd,
    build,
    timeoutMs,
    signal,
  );
  const saved = readLocalSource(cwd, build.output, MAX_FROZEN_FILE_BYTES);
  if (saved?.replace(/\r\n/g, '\n') !== generated.replace(/\r\n/g, '\n'))
    throw Error(
      'Generated file differs from the frozen candidate: ' + build.output,
    );
}

export async function runFrozenChecks(
  runner: ISandboxProcessRunner,
  cwd: string,
  repositoryRoot: string,
  command: string,
  timeoutMs: number,
  plan?: Pick<FrozenExecution, 'entry' | 'entryCard' | 'taskTest'> &
    Partial<Pick<FrozenExecution, 'testCases' | 'testPilot' | 'dataBuild'>> & {
      captureNode?: (
        cmd: string,
        result: ProcessRunResult,
        dir: string,
      ) => void;
    },
  priorTests: readonly string[] = [],
  signal?: AbortSignal,
  conflictPort?: number,
  capture?: (
    cmd: string,
    report: import('../../shared/testing-types.ts').TestRunReport,
  ) => void,
): Promise<FrozenCheckResult> {
  const run = (cmd: string) =>
    runner.runCommandString(cmd, cwd, timeoutMs, [], signal, {
      repositoryRoot,
    });
  const build = plan?.dataBuild;
  if (build && plan.taskTest !== build.command)
    throw Error('Frozen build command changed.');
  const taskCommand = build?.test ?? plan?.taskTest;
  const entryBaseline =
    plan?.entry?.http ||
    (plan?.entry?.command &&
      taskCommand &&
      taskCommand !== plan.entry.command &&
      !nodeTestFiles(plan.entry.command).length)
      ? undefined
      : plan?.entry?.command;
  const commands = [entryBaseline, taskCommand, ...priorTests].filter(
    (s): s is string => !!s,
  );
  if (plan && commands.some(cmd => !frozenTestFiles(cmd).length))
    throw Error('Invalid frozen test command');
  const checks = new Set(commands.flatMap(cmd => cmd.split(' && ')));
  const check = async (cmd: string): Promise<ProcessRunResult> => {
    const tests = nodeTestFiles(cmd);
    if (tests.length && checks.has(cmd)) {
      const suite = {framework: 'playwright' as const, files: tests};
      const browserSuite = build?.test === cmd && !!plan?.testPilot?.(suite);
      if (browserSuite) requireTrustedTestPilot(plan?.testPilot, suite);
      if (build && cmd === build.test)
        await verifyFrozenData(runner, cwd, build, timeoutMs, signal);
      const source = checkBackgroundTests(cwd, tests);
      return withBrowserTestRuntime(cwd, source, browserSuite, browser => {
        if (!plan?.captureNode && !browser) return run(cmd);
        return withVerificationDirectory('node-proof', async dir => {
          const result = await runner.run({
            executable: 'node',
            args: ['--test', ...tests],
            browserTest: !!browser,
            extraEnv: {
              ...backgroundTestEnv,
              TMP: dir,
              TMPDIR: dir,
              TEMP: dir,
              ...(browser ? {CHROMIUM_PATH: browser, CHROME_BIN: browser} : {}),
            },
            cwd,
            signal,
            timeoutMs,
          });
          plan?.captureNode?.(cmd, result, dir);
          return result;
        });
      });
    }
    if (tests.length) checkBackgroundTests(cwd, tests);
    if (!checks.has(cmd) || !cmd.startsWith('npx playwright test '))
      return run(cmd);
    const files = frozenTestFiles(cmd);
    const report = await runCandidateTestSuite({
      testPilot: plan?.testPilot,
      runner,
      cwd,
      signal,
      blockedCommandPatterns: [],
      plan: {
        framework: 'playwright',
        level: 'integration',
        files,
        afterCoding: true,
        acceptanceCases: browserCases(plan?.testCases, files[0]!),
        timeoutMs,
      },
    });
    const ok = isCompleteTestPass(report);
    capture?.(cmd, report);
    return {
      exitCode: ok ? 0 : 1,
      timedOut: report.timedOut,
      durationMs: report.durationMs,
      stdout: JSON.stringify(report.cases),
      stderr: ok
        ? ''
        : [
            report.defect?.summary,
            JSON.stringify(report.acceptance),
            browserTimeoutStep(report.log, files[0]!),
            report.log,
          ].join('\n'),
    };
  };
  const primary =
    build && command === build.command
      ? build.test
      : commands.includes(command)
        ? command.split(' && ')[0]!
        : entryBaseline === undefined && taskCommand
          ? taskCommand.split(' && ')[0]!
          : command;
  let result: FrozenCheckResult = await check(primary);
  const first = result;
  if (!plan) return result;
  if (result.exitCode !== 0 || result.timedOut)
    return failedFrozenCheck(primary, result);
  const combine = (
    step: string,
    r: ProcessRunResult,
    actual = step,
  ): FrozenCheckResult => ({
    ...(r.exitCode !== 0 || r.timedOut ? failedFrozenCheck(actual, r) : r),
    durationMs: result.durationMs + r.durationMs,
    stdout: [result.stdout, step, r.stdout].join('\n'),
    stderr: [
      result.stderr,
      ...(r.exitCode || r.timedOut ? [step, r.stderr || r.stdout] : [r.stderr]),
    ].join('\n'),
  });
  if (plan.entry?.http) {
    result = combine(
      'HTTP',
      await verifyStaticEntry(runner, cwd, plan.entryCard),
    );
    if (result.exitCode !== 0 || result.timedOut) return result;
  }
  for (const cmd of checks) {
    const step = cmd === primary ? first : await check(cmd);
    if (step !== first)
      result = combine(
        build && cmd === build.test ? build.command : cmd,
        step,
        cmd,
      );
    if (step.exitCode !== 0 || step.timedOut) return result;
    if (!nodeTestFiles(cmd).length) continue;
    assertCompleteNodeTests(cmd, step.stdout);
  }
  if (conflictPort)
    result = combine(
      'Loopback startup and conflict',
      await verifyLoopbackConflict(runner, cwd, conflictPort, signal),
    );
  return result;
}
