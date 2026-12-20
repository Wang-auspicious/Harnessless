import {lstatSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {sha256Text} from '../core/canonical-json.ts';
import type {TestPlan} from '../../shared/testing-types.ts';
import {readTestPolicy, TEST_POLICY_PATH} from './testing/qa-lead.ts';
import {executeTestSuite, unexecutedTestReport} from './testing/executor.ts';
import {withOfflineNpmPreparation} from '../git/scoped-npm-preparation.ts';
import {observeScopedFiles} from '../git/scoped-file-observer.ts';
import type {TaskGitCandidate} from '../git/task-git-candidate.ts';

const testConfig =
  /(?:^|\/)(?:(?:vitest|vite|jest|playwright)\.config\.[^/]+|pytest\.ini|conftest\.py|setup\.cfg|\.coveragerc|\.gitattributes|\.gitmodules)$/i;

export async function candidateTestPolicy(
  git: TaskGitCandidate,
  cwd: string,
  base: string,
): Promise<ReadonlyMap<string, TestPlan>> {
  const entry = await git.git(cwd, ['ls-tree', base, '--', TEST_POLICY_PATH]);
  if (!entry) return new Map();
  if (!/^100(?:644|755) blob /.test(entry))
    throw new Error('QA policy must be a regular tracked file.');
  return readTestPolicy(
    await git.git(cwd, ['show', `${base}:${TEST_POLICY_PATH}`]),
  );
}

export function protectedTestChanges(
  files: readonly string[],
  suites: Iterable<TestPlan>,
) {
  const owned = new Set(
    [...suites].flatMap(plan => plan.files.map(file => file.toLowerCase())),
  );
  return owned.size
    ? files.filter(
        file => owned.has(file.toLowerCase()) || testConfig.test(file),
      )
    : [];
}

export async function runCandidateTestSuite(
  input: Parameters<typeof executeTestSuite>[0],
) {
  const {cwd, plan, runner, signal} = input;
  const execute = async () => {
    const checked = await observeScopedFiles(cwd, plan.files, () =>
      executeTestSuite(input),
    );
    return checked.touched
      ? {
          ...checked.result,
          passed: false,
          decision: 'REVIEW_REQUIRED' as const,
          defect: {
            category: 'UNKNOWN' as const,
            route: 'review' as const,
            summary: 'Test execution edited a protected test path.',
          },
        }
      : checked.result;
  };
  const jsPackage =
    plan.framework === 'vitest' ||
    plan.framework === 'jest' ||
    plan.framework === 'playwright';
  if (
    !jsPackage ||
    lstatSync(join(cwd, 'node_modules'), {throwIfNoEntry: false}) ||
    process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'] !== '1'
  )
    return execute();
  let provisionedLock: Buffer | undefined;
  if (
    !lstatSync(join(cwd, 'package-lock.json'), {
      throwIfNoEntry: false,
    })?.isFile() &&
    !lstatSync(join(cwd, 'npm-shrinkwrap.json'), {
      throwIfNoEntry: false,
    })?.isFile()
  ) {
    const pin = process.env['HARNESSLESS_TESTPILOT_NPM_PIN'];
    const path = process.env['HARNESSLESS_TESTPILOT_NPM_LOCK'];
    if (
      path &&
      pin &&
      plan.framework === 'playwright' &&
      lstatSync(join(cwd, 'package.json'), {throwIfNoEntry: false})?.isFile()
    ) {
      const lock = readFileSync(path);
      const pkg = readFileSync(join(cwd, 'package.json'), 'utf8').trim();
      if (pin === sha256Text(pkg + '\n' + lock.toString('utf8')))
        provisionedLock = lock;
    }
    if (!provisionedLock)
      return unexecutedTestReport(
        plan,
        'Framework dependencies require the target repository npm lockfile or a pre-provisioned checkout.',
      );
  }
  try {
    return await withOfflineNpmPreparation({
      worktree: cwd,
      provisionedLock,
      verifyCommand: 'npm test',
      runner,
      timeoutMs: Math.min(plan.timeoutMs, 120_000),
      record: () => {},
      verify: execute,
      signal,
    });
  } catch (error) {
    return unexecutedTestReport(
      plan,
      `Offline framework preparation failed: ${String(error).slice(0, 800)}`,
    );
  }
}

export async function suiteDigest(
  git: TaskGitCandidate,
  checkout: string,
  files: readonly string[],
) {
  const output = await git.git(checkout, [
    'ls-files',
    '--stage',
    '-z',
    '--',
    ...files,
  ]);
  const entries = output.split('\0').filter(Boolean);
  return entries.length === files.length &&
    entries.every(e => /^100(?:644|755) [0-9a-f]+ 0\t/.test(e))
    ? sha256Text(output)
    : null;
}
