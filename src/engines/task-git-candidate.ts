import {randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {join, relative} from 'node:path';
import type {ISandboxProcessRunner} from '../sandbox/contracts.ts';
import {ForgeError} from '../shared/errors.ts';

export class TaskGitCandidate {
  private readonly runner: ISandboxProcessRunner;

  constructor(runner: ISandboxProcessRunner) {
    this.runner = runner;
  }

  async git(cwd: string, args: readonly string[], stdinText?: string) {
    const result = await this.runner.run({
      executable: 'git',
      args: [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        ...args,
      ],
      cwd,
      stdinText,
      extraEnv: {LC_ALL: 'C'},
      timeoutMs: 30_000,
    });
    if (result.exitCode !== 0 || result.timedOut) {
      throw new ForgeError(
        'GATE_FAILED',
        `git ${args[0]} failed: ${(result.stderr || result.stdout).trim()}`,
        422,
      );
    }
    return result.stdout;
  }

  async root(path: string) {
    return realpathSync(
      (await this.git(path, ['rev-parse', '--show-toplevel'])).trim(),
    );
  }

  async commonDirectory(path: string) {
    return realpathSync(
      (
        await this.git(path, [
          'rev-parse',
          '--path-format=absolute',
          '--git-common-dir',
        ])
      ).trim(),
    );
  }

  async checkout(repo: string, path: string, commit: string) {
    await this.git(repo, ['worktree', 'add', '--detach', path, commit]);
  }

  async verifyTree<T>(
    repo: string,
    worktreesRoot: string,
    base: string,
    tree: string,
    run: (checkout: string) => Promise<T>,
  ): Promise<{result: T; inputsChanged: boolean}> {
    const checkout = join(worktreesRoot, `verify-${randomUUID()}`);
    await this.checkout(repo, checkout, base);
    try {
      await this.git(checkout, ['read-tree', '--reset', '-u', tree]);
      const result = await run(checkout);
      const inputsChanged =
        (await this.git(checkout, ['rev-parse', 'HEAD'])).trim() !== base ||
        (await this.git(checkout, ['write-tree'])).trim() !== tree ||
        (await this.git(checkout, ['diff', '--name-only', '-z'])).length > 0;
      return {result, inputsChanged};
    } finally {
      // Only this invocation creates and owns this detached build directory.
      await this.git(repo, ['worktree', 'remove', '--force', checkout]);
    }
  }

  async commitTask(input: {
    readonly repositoryRoot: string;
    readonly tree: string;
    readonly parent: string;
    readonly ref: string;
    readonly message: string;
    readonly expectedPrevious?: string;
  }) {
    const commit = (
      await this.git(input.repositoryRoot, [
        '-c',
        'user.name=ForgeOps',
        '-c',
        'user.email=forgeops@local',
        '-c',
        'commit.gpgsign=false',
        'commit-tree',
        input.tree,
        '-p',
        input.parent,
        '-m',
        input.message,
      ])
    ).trim();
    await this.git(input.repositoryRoot, [
      'update-ref',
      input.ref,
      commit,
      input.expectedPrevious ?? '0'.repeat(commit.length),
    ]);
    return commit;
  }

  async publish(input: {
    readonly repositoryRoot: string;
    readonly worktree: string;
    readonly commit: string;
    readonly branch: string;
  }) {
    const ref = `refs/heads/${input.branch}`;
    // A failed publication can be retried even if Git already created the ref.
    try {
      await this.git(input.repositoryRoot, [
        'update-ref',
        ref,
        input.commit,
        '0'.repeat(input.commit.length),
      ]);
    } catch (error) {
      const existing = await this.git(input.repositoryRoot, [
        'rev-parse',
        '--verify',
        ref,
      ]).catch(() => '');
      if (existing.trim() !== input.commit) throw error;
    }
    try {
      await this.checkout(input.repositoryRoot, input.worktree, input.commit);
    } catch (error) {
      // Only reuse an existing checkout of this repository and exact candidate.
      try {
        const root = await this.root(input.worktree);
        if (
          relative(root, realpathSync(input.worktree)) ||
          relative(
            await this.commonDirectory(input.repositoryRoot),
            await this.commonDirectory(input.worktree),
          ) ||
          (await this.git(input.worktree, ['rev-parse', 'HEAD'])).trim() !==
            input.commit ||
          (
            await this.git(input.worktree, [
              'status',
              '--porcelain=v1',
              '--untracked-files=all',
            ])
          ).length > 0
        )
          throw error;
      } catch {
        throw error;
      }
    }
    return input.branch;
  }

  async merge(input: {
    readonly repositoryRoot: string;
    readonly baseRef: string | null;
    readonly baseCommit: string;
    readonly commit: string;
  }) {
    const {repositoryRoot: root, baseRef, baseCommit, commit} = input;
    const [head, ref, status, indexEntries] = await Promise.all([
      this.git(root, ['rev-parse', 'HEAD']),
      this.git(root, ['rev-parse', '--symbolic-full-name', 'HEAD']),
      this.git(root, [
        '--no-optional-locks',
        'status',
        '--porcelain=v1',
        '--untracked-files=all',
      ]),
      this.git(root, ['ls-files', '-v', '-z']),
    ]);
    if (
      !baseRef ||
      ref.trim() !== baseRef ||
      status ||
      /(?:^|\0)[a-zS] /.test(indexEntries) ||
      ![baseCommit, commit].includes(head.trim())
    ) {
      throw new ForgeError(
        'CONFLICT',
        'Merge requires the original branch and a clean checkout at the reviewed base. The delivery branch is available.',
        409,
      );
    }
    const changed = head.trim() !== commit;
    if (changed) {
      await this.git(root, [
        'merge',
        '--ff-only',
        '--no-overwrite-ignore',
        commit,
      ]);
    }
    if (
      (await this.git(root, ['rev-parse', 'HEAD'])).trim() !== commit ||
      (
        await this.git(root, ['rev-parse', '--symbolic-full-name', 'HEAD'])
      ).trim() !== baseRef ||
      (
        await this.git(root, [
          '--no-optional-locks',
          'status',
          '--porcelain=v1',
          '--untracked-files=all',
        ])
      ).length > 0
    ) {
      throw new ForgeError(
        'CONFLICT',
        'Checkout changed during merge. The delivery branch is available.',
        409,
      );
    }
    return changed;
  }
}
