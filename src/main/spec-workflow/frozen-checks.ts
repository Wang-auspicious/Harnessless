import type {
  ISandboxProcessRunner,
  ProcessRunResult,
} from '../verification/sandbox/contracts.ts';
import type {FrozenExecution} from './frozen-execution.ts';
import {
  verifyStaticEntry,
  verifyLoopbackConflict,
} from './static-entry-verification.ts';
import {runCandidateTestSuite} from '../verification/testpilot-candidate.ts';
import {frozenTestFiles, nodeTestFiles} from './initial-verification.ts';

export function browserCases(
  tests: FrozenExecution['testCases'] | undefined,
  file: string,
) {
  return (
    tests?.find(s => s.files.length === 1 && s.files[0] === file)
      ?.acceptanceCases ?? {}
  );
}

export async function runFrozenChecks(
  runner: ISandboxProcessRunner,
  cwd: string,
  repositoryRoot: string,
  command: string,
  timeoutMs: number,
  plan?: Pick<FrozenExecution, 'entry' | 'entryCard' | 'taskTest'> &
    Partial<Pick<FrozenExecution, 'testCases'>>,
  priorTests: readonly string[] = [],
  signal?: AbortSignal,
  conflictPort?: number,
  capture?: (
    cmd: string,
    report: import('../../shared/testing-types.ts').TestRunReport,
  ) => void,
) {
  const run = (cmd: string) =>
    runner.runCommandString(cmd, cwd, timeoutMs, [], signal, {
      repositoryRoot,
    });
  const commands = [
    plan?.entry?.http ? undefined : plan?.entry?.command,
    plan?.taskTest,
    ...priorTests,
  ].filter((s): s is string => !!s);
  if (plan && commands.some(cmd => !frozenTestFiles(cmd).length))
    throw Error('Invalid frozen test command');
  const checks = new Set(commands.flatMap(cmd => cmd.split(' && ')));
  const check = async (cmd: string): Promise<ProcessRunResult> => {
    if (!checks.has(cmd) || !cmd.startsWith('npx playwright test '))
      return run(cmd);
    const files = frozenTestFiles(cmd);
    const report = await runCandidateTestSuite({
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
    const ok =
      report.passed &&
      report.cases.length > 0 &&
      report.cases.every(c => c.status === 'passed');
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
            report.log,
          ].join('\n'),
    };
  };
  const primary = commands.includes(command)
    ? command.split(' && ')[0]!
    : command;
  let result = await check(primary);
  const first = result;
  if (!plan || result.exitCode !== 0 || result.timedOut) return result;
  const combine = (step: string, r: ProcessRunResult): ProcessRunResult => ({
    ...r,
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
    if (step !== first) result = combine(cmd, step);
    if (step.exitCode !== 0 || step.timedOut) return result;
    if (!nodeTestFiles(cmd).length) continue;
    const summary = (label: string) =>
      Number(
        step.stdout.match(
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
  if (conflictPort)
    return combine(
      'Loopback startup and conflict',
      await verifyLoopbackConflict(runner, cwd, conflictPort, signal),
    );
  return result;
}
