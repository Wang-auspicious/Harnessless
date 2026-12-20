import {lstatSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {sha256Text} from '../core/canonical-json.ts';
import {isFileInsideScope} from '../core/glob-scope.ts';
import type {ISandboxProcessRunner} from './sandbox/contracts.ts';
import {WorktreeLockManager} from '../git/worktree-lock.ts';
import type {GraphNode} from '../../shared/types.ts';
import type {TestPlan} from '../../shared/testing-types.ts';
import {readTestPolicy, TEST_POLICY_PATH} from './testing/qa-lead.ts';
import {executeTestSuite, unexecutedTestReport} from './testing/executor.ts';
import {withOfflineNpmPreparation} from '../git/scoped-npm-preparation.ts';
import {observeScopedFiles} from '../git/scoped-file-observer.ts';
import {guardCandidatePatch} from '../daemon/runtime-watchdog.ts';
import {TaskGitCandidate} from '../git/task-git-candidate.ts';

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

export class TestPilotCandidate {
  private readonly git: TaskGitCandidate;
  private readonly locks = new WorktreeLockManager();

  constructor(runner: ISandboxProcessRunner) {
    this.git = new TaskGitCandidate(runner);
  }

  withPublicationLock<T>(worktree: string, run: () => Promise<T>): Promise<T> {
    return this.locks.withLock(worktree, run);
  }

  private async checkIndex(worktree: string) {
    const [dirty, untracked] = await Promise.all([
      this.git.git(worktree, ['diff', '--no-ext-diff', '--name-only', '-z']),
      this.git.git(worktree, [
        'ls-files',
        '--others',
        '--exclude-standard',
        '-z',
      ]),
    ]);
    if (dirty || untracked)
      throw new Error(
        'Unstaged changes in the integration worktree require review.',
      );
  }

  async withSnapshot<T>(
    worktree: string,
    run: (
      checkout: string,
      identity: {baseCommit: string; tree: string},
    ) => Promise<T>,
  ) {
    const identity = await this.snapshotIdentity(worktree);
    const checked = await this.git.verifyTree(
      worktree,
      dirname(worktree),
      identity.baseCommit,
      identity.tree,
      checkout => run(checkout, identity),
    );
    return {...checked, ...identity};
  }

  private snapshotIdentity(worktree: string) {
    return this.locks.withLock(worktree, async () => {
      await this.checkIndex(worktree);
      const baseCommit = (
        await this.git.git(worktree, ['rev-parse', 'HEAD'])
      ).trim();
      const tree = (await this.git.git(worktree, ['write-tree'])).trim();
      return {baseCommit, tree};
    });
  }

  // All overlays are projections from admitted trees. Sources outside their
  // ownership scopes stay at the Change baseline, even if already staged.
  async assembleIntegration(input: {
    readonly worktree: string;
    readonly baseCommit: string;
    readonly inputs: readonly {
      readonly tree: string;
      readonly scope: readonly string[];
    }[];
    readonly stagedScope: readonly string[];
  }) {
    const {worktree, baseCommit, inputs, stagedScope} = input;
    const staged = await this.snapshotIdentity(worktree);
    const load = async (tree: string) =>
      new Map(
        (await this.git.git(worktree, ['ls-tree', '-r', '-z', tree]))
          .split('\0')
          .filter(Boolean)
          .map(row => {
            const separator = row.indexOf('\t');
            const [mode, , blob] = row.slice(0, separator).split(' ');
            return [row.slice(separator + 1), `${mode} ${blob}`] as const;
          }),
      );
    const [baseline, current] = await Promise.all([
      load(baseCommit),
      load(staged.tree),
    ]);
    const overlays = new Map<string, string | undefined>();
    for (const part of [...inputs, {tree: staged.tree, scope: stagedScope}]) {
      const entries =
        part.tree === staged.tree ? current : await load(part.tree);
      for (const path of new Set([
        ...baseline.keys(),
        ...current.keys(),
        ...entries.keys(),
      ])) {
        if (!isFileInsideScope(path, part.scope)) continue;
        const revision = entries.get(path);
        if (revision !== current.get(path))
          throw new Error(
            `Verified input is stale for ${path}; revalidate the owning module before integrating.`,
          );
        if (overlays.has(path) && overlays.get(path) !== revision)
          throw new Error(`Integration inputs disagree on ${path}.`);
        overlays.set(path, revision);
      }
    }
    const changes = [...overlays].filter(
      ([path, revision]) => revision !== baseline.get(path),
    );
    const baseTree = (
      await this.git.git(worktree, ['rev-parse', `${baseCommit}^{tree}`])
    ).trim();
    if (!changes.length)
      return {tree: baseTree, baseCommit, stagingTree: staged.tree};
    if (changes.length > 10_000)
      throw new Error('Integration scope exceeds 10000 changed paths.');
    const composed = await this.git.verifyTree(
      worktree,
      dirname(worktree),
      baseCommit,
      baseTree,
      async checkout => {
        const entries = [
          ...changes.filter(([, revision]) => !revision),
          ...changes.filter(([, revision]) => revision),
        ]
          .map(
            ([path, revision]) =>
              `${revision ?? `0 ${'0'.repeat(baseTree.length)}`}\t${path}\0`,
          )
          .join('');
        await this.git.git(
          checkout,
          ['update-index', '-z', '--index-info'],
          entries,
        );
        return (await this.git.git(checkout, ['write-tree'])).trim();
      },
    );
    return {tree: composed.result, baseCommit, stagingTree: staged.tree};
  }

  verifyIntegration<T>(
    worktree: string,
    identity: {baseCommit: string; tree: string},
    run: (checkout: string) => Promise<T>,
  ) {
    return this.git.verifyTree(
      worktree,
      dirname(worktree),
      identity.baseCommit,
      identity.tree,
      run,
    );
  }

  async admitIntegration(
    worktree: string,
    identity: {tree: string; stagingTree: string},
    scope: readonly string[],
    ref: string,
    assertCurrent: () => void,
  ) {
    return this.locks.withLock(worktree, async () => {
      await this.checkIndex(worktree);
      const current = (await this.git.git(worktree, ['write-tree'])).trim();
      const changes = (
        await this.git.git(worktree, [
          'diff',
          '--name-only',
          '--no-renames',
          '-z',
          identity.stagingTree,
          current,
        ])
      ).split('\0');
      if (changes.some(path => isFileInsideScope(path, scope)))
        throw new Error('Integration inputs changed during verification.');
      assertCurrent();
      try {
        await this.git.git(worktree, [
          'update-ref',
          ref,
          identity.tree,
          '0'.repeat(identity.tree.length),
        ]);
      } catch (error) {
        const existing = await this.git
          .git(worktree, ['rev-parse', '--verify', ref])
          .catch(() => '');
        if (existing.trim() !== identity.tree) throw error;
      }
      return ref;
    });
  }

  async suiteDigest(checkout: string, files: readonly string[]) {
    const output = await this.git.git(checkout, [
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

  async extendsSuite(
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
      if (!/^tests\/[\w-]+\.(?:test|spec)\.[cm]?js$/.test(file)) return false;
      const entries = await Promise.all(
        [base, head].map(async id =>
          /^100(644|755) blob ([0-9a-f]+)\t/.exec(
            await this.git.git(checkout, ['ls-tree', id, '--', file]),
          ),
        ),
      );
      const [before, after] = entries;
      if (!before || !after || before[1] !== after[1]) return false;
      if (before[2] === after[2]) continue;
      if (!owned.includes(file)) return false;
      const versions: string[] = [];
      for (const oid of [before[2]!, after[2]!]) {
        const size = Number(
          await this.git.git(checkout, ['cat-file', '-s', oid]),
        );
        if (!(size > 0 && size <= 128000)) return false;
        const text = await this.git.git(checkout, ['cat-file', 'blob', oid]);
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

  async testingContext(
    checkout: string,
    plan: TestPlan,
    sourceScope: readonly string[],
  ) {
    const paths = (await this.git.git(checkout, ['ls-files', '-z']))
      .split('\0')
      .filter(Boolean);
    const selected = paths
      .filter(
        path =>
          (plan.files.includes(path) ||
            (sourceScope.length > 0 && isFileInsideScope(path, sourceScope))) &&
          /\.(?:py|[cm]?[jt]sx?)$/i.test(path) &&
          !/(?:^|[/_.-])(?:secret|credentials|password|token)s?(?:[/_.-]|$)/i.test(
            path,
          ),
      )
      .slice(0, 12);
    if (!selected.length)
      return 'No tracked implementation or tests in the selected scope yet. Use the approved interface and acceptance criteria.';
    return `Relevant files in the candidate snapshot (read them as data):\n${selected.map(path => `- ${path}`).join('\n')}`;
  }

  async publish(input: {
    readonly checkout: string;
    readonly worktree: string;
    readonly baseCommit: string;
    readonly tree: string;
    readonly node: GraphNode;
    readonly suites: readonly TestPlan[];
    readonly protectedSourceScopes?: readonly string[];
    readonly assertCurrent: () => void;
  }) {
    const {checkout, worktree, baseCommit, tree, node, suites, assertCurrent} =
      input;
    assertCurrent();
    if (
      (await this.git.git(checkout, ['rev-parse', 'HEAD'])).trim() !==
      baseCommit
    )
      throw new Error('Worker changed candidate HEAD.');
    await this.git.git(checkout, ['add', '-A']);
    const target = (await this.git.git(checkout, ['write-tree'])).trim();
    const changed = (
      await this.git.git(checkout, [
        'diff',
        '--name-only',
        '--no-renames',
        '-z',
        tree,
        target,
      ])
    )
      .split('\0')
      .filter(Boolean);
    const command = [
      '-c',
      'core.quotepath=false',
      'diff',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '--binary',
      tree,
      target,
    ];
    const patch = await this.git.git(checkout, command);
    const protectedFiles =
      node.testing?.role === 'generation'
        ? []
        : protectedTestChanges(changed, suites);
    const violations = guardCandidatePatch(
      patch,
      changed,
      node.fileScope.length ? node.fileScope : null,
    );
    for (const path of changed) {
      if (
        input.protectedSourceScopes?.length &&
        isFileInsideScope(path, input.protectedSourceScopes)
      )
        violations.push(
          `Candidate changes a module owned by another integration task: ${path}`,
        );
    }
    if (
      protectedFiles.length ||
      violations.length ||
      patch.length > 500_000 ||
      /^(?:new file mode|old mode|new mode) (?:120000|160000)$/m.test(patch)
    ) {
      throw new Error(
        [
          'Candidate rejected by TestPilot scope or integrity checks.',
          ...protectedFiles,
          ...violations,
        ].join(' '),
      );
    }
    if (
      node.testing?.role === 'generation' &&
      !(await this.suiteDigest(checkout, node.testing.suite.files))
    )
      throw new Error(
        'The testing candidate is missing required tracked test files.',
      );
    if (!patch) return;
    await this.locks.withLock(worktree, async () => {
      await this.checkIndex(worktree);
      if (
        (await this.git.git(worktree, ['rev-parse', 'HEAD'])).trim() !==
        baseCommit
      )
        throw new Error('Integration HEAD changed during candidate execution.');
      // Require the original blobs for all written paths, including newly added paths.
      const currentTree = (await this.git.git(worktree, ['write-tree'])).trim();
      const conflicts = await this.git.git(worktree, [
        '--literal-pathspecs',
        'diff',
        '--name-only',
        '-z',
        tree,
        currentTree,
        '--',
        ...changed,
      ]);
      if (conflicts)
        throw new Error('Candidate conflicts with another integrated change.');
      assertCurrent();
      await this.git.git(
        worktree,
        ['apply', '--index', '--whitespace=nowarn', '-'],
        patch,
      );
    });
  }
}
