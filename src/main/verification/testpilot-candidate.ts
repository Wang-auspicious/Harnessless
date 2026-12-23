import {lstatSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {bootstrapTestFile} from '../spec-workflow/initial-verification.ts';
import {sha256Text} from '../core/canonical-json.ts';
import type {TestPlan} from '../../shared/testing-types.ts';
import {readTestPolicy, TEST_POLICY_PATH} from './testing/qa-lead.ts';
import {executeTestSuite, unexecutedTestReport} from './testing/executor.ts';
import {testPilotEnabled} from './testing/bot-verification.ts';
import {withOfflineNpmPreparation} from '../git/scoped-npm-preparation.ts';
import {observeScopedFiles} from '../git/scoped-file-observer.ts';
import {
  checkBackgroundTests,
  projectManagesDependencies,
  withBrowserTestRuntime,
} from './sandbox/chromium.ts';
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

export function pinnedBrowserManifest(
  manifest: Buffer,
  lock: Buffer,
  pin: string,
) {
  const text = manifest.toString('utf8').trim();
  if (pin !== sha256Text(text + '\n' + lock.toString('utf8')))
    throw Error('Pinned browser inputs changed.');
  const pkg = JSON.parse(text);
  if (
    pkg.dependencies ||
    pkg.devDependencies ||
    pkg.optionalDependencies ||
    pkg.peerDependencies ||
    pkg.workspaces
  )
    return manifest;
  const {packages} = JSON.parse(lock.toString('utf8'));
  const tools = packages?.['']?.dependencies;
  const runner = tools?.['@playwright/test'];
  if (
    typeof runner !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(runner) ||
    Object.keys(tools).length !== 1 ||
    packages['node_modules/@playwright/test']?.version !== runner
  )
    return manifest;
  return Buffer.from(
    JSON.stringify({private: true, dependencies: {'@playwright/test': runner}}),
  );
}

export async function runCandidateTestSuite(
  input: Parameters<typeof executeTestSuite>[0],
) {
  const {cwd, plan, runner, signal} = input;
  if (!testPilotEnabled(input.target ? undefined : input.testPilot, plan))
    return executeTestSuite(input);
  const execute = async (browser?: string) => {
    const checked = await observeScopedFiles(cwd, plan.files, () =>
      executeTestSuite(input, browser),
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
  if (
    (plan.framework === 'node' || plan.framework === 'playwright') &&
    !projectManagesDependencies(cwd)
  ) {
    try {
      const playwright = plan.framework === 'playwright';
      const source = checkBackgroundTests(cwd, plan.files, playwright);
      return await withBrowserTestRuntime(cwd, source, playwright, execute);
    } catch (error) {
      return unexecutedTestReport(plan, String(error).slice(0, 800));
    }
  }
  const jsPackage =
    plan.framework === 'vitest' ||
    plan.framework === 'jest' ||
    plan.framework === 'playwright';
  if (
    !jsPackage ||
    lstatSync(join(cwd, 'node_modules'), {throwIfNoEntry: false})
  )
    return execute();
  let provisionedLock: Buffer | undefined;
  let provisionedManifest: ((manifest: Buffer) => Buffer) | undefined;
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
      if (pin === sha256Text(pkg + '\n' + lock.toString('utf8'))) {
        provisionedLock = lock;
        provisionedManifest = manifest =>
          pinnedBrowserManifest(manifest, lock, pin);
      }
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
      provisionedManifest,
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
  tree?: string,
) {
  const output = tree
    ? (
        await git.git(checkout, [
          '--no-replace-objects',
          'ls-tree',
          '-rz',
          tree,
          '--',
          ...files,
        ])
      ).replace(/(^|\0)(100(?:644|755)) blob ([0-9a-f]+)\t/g, '$1$2 $3 0\t')
    : await git.git(checkout, ['ls-files', '--stage', '-z', '--', ...files]);
  const entries = output.split('\0').filter(Boolean);
  return entries.length === files.length &&
    entries.every(e => /^100(?:644|755) [0-9a-f]+ 0\t/.test(e))
    ? sha256Text(output)
    : null;
}

export async function extendsSuite(
  git: TaskGitCandidate,
  checkout: string,
  base: string,
  head: string,
  files: readonly string[],
  owned: readonly string[],
) {
  if (![base, head].every(id => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)))
    return false;
  let extensions = 0;
  for (const file of files) {
    if (!bootstrapTestFile(file)) return false;
    const entries = await Promise.all(
      [base, head].map(async id =>
        /^100(644|755) blob ([0-9a-f]+)\t/.exec(
          await git.git(checkout, ['ls-tree', id, '--', file]),
        ),
      ),
    );
    const [before, after] = entries;
    if (!before || !after || before[1] !== after[1]) return false;
    if (before[2] === after[2]) continue;
    if (!owned.includes(file)) return false;
    const versions: string[] = [];
    for (const oid of [before[2]!, after[2]!]) {
      const size = Number(await git.git(checkout, ['cat-file', '-s', oid]));
      if (!(size > 0 && size <= 128000)) return false;
      const text = await git.git(checkout, ['cat-file', 'blob', oid]);
      if (
        Buffer.byteLength(text) !== size ||
        text.includes('\0') ||
        text.includes('\uFFFD')
      )
        return false;
      versions.push(text);
    }
    const prefix = versions[0]!;
    const suffix = versions[1]!.slice(prefix.length);
    if (
      !versions[1]!.startsWith(prefix) ||
      !suffix.trim() ||
      (!prefix.endsWith('\n') && !/^\r?\n/.test(suffix))
    )
      return false;
    extensions++;
  }
  return extensions > 0;
}

export async function extendsReviewedSuite(
  git: TaskGitCandidate,
  checkout: string,
  base: string,
  head: string,
  files: readonly string[],
  checkpoints: readonly {
    base: string;
    commit: string;
    taskId: string;
    authorized: readonly string[];
  }[],
) {
  const start = checkpoints.findIndex(c => c.base === base);
  if (start < 0 || !files.length || !files.every(bootstrapTestFile))
    return false;
  const owners = new Map<string, string>();
  let from = base;
  let extended = false;
  for (const cp of checkpoints.slice(start)) {
    if (
      cp.base !== from ||
      ![from, cp.commit].every(s => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s))
    )
      return false;
    const changed = await git.git(checkout, [
      '--literal-pathspecs',
      'diff',
      '--name-only',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      from,
      cp.commit,
      '--',
      ...files,
    ]);
    if (changed.trim()) {
      const owned = files.filter(
        file => cp.authorized.includes(file) || owners.get(file) === cp.taskId,
      );
      if (!(await extendsSuite(git, checkout, from, cp.commit, files, owned)))
        return false;
      for (const file of changed.trim().split(/\r?\n/)) {
        if (!owned.includes(file)) return false;
        owners.set(file, cp.taskId);
      }
      extended = true;
    }
    from = cp.commit;
  }
  return extended && from === head;
}
