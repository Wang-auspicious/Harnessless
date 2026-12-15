import type {
  ISandboxProcessRunner,
  ProcessRunResult,
} from '../verification/sandbox/contracts.ts';
import type {FrozenExecution} from './frozen-execution.ts';
import {
  verifyStaticEntry,
  verifyLoopbackConflict,
} from './static-entry-verification.ts';
import {nodeTestFiles} from './initial-verification.ts';

export async function runFrozenChecks(
  runner: ISandboxProcessRunner,
  cwd: string,
  repositoryRoot: string,
  command: string,
  timeoutMs: number,
  plan?: Pick<FrozenExecution, 'entry' | 'entryCard' | 'taskTest'>,
  priorTests: readonly string[] = [],
  signal?: AbortSignal,
  conflictPort?: number,
) {
  const run = (cmd: string) =>
    runner.runCommandString(cmd, cwd, timeoutMs, [], signal, {
      repositoryRoot,
    });
  let result = await run(command);
  if (!plan || result.exitCode !== 0 || result.timedOut) return result;
  const combine = (step: string, r: ProcessRunResult): ProcessRunResult => ({
    ...r,
    durationMs: result.durationMs + r.durationMs,
    stdout: [result.stdout, step, r.stdout].join('\n'),
    stderr: [result.stderr, r.stderr].join('\n'),
  });
  if (plan.entry?.http) {
    result = combine(
      'HTTP',
      await verifyStaticEntry(runner, cwd, plan.entryCard),
    );
    if (result.exitCode !== 0 || result.timedOut) return result;
  }
  for (const cmd of new Set([
    plan.entry?.http ? undefined : plan.entry?.command,
    plan.taskTest,
    ...priorTests,
  ])) {
    if (!cmd) continue;
    if (!nodeTestFiles(cmd).length) throw Error('Invalid frozen test command');
    const step = cmd === command ? result : await run(cmd);
    if (step !== result) result = combine(cmd, step);
    if (step.exitCode !== 0 || step.timedOut) return result;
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
