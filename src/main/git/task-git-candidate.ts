import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import {rm, rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  sep,
  toNamespacedPath,
} from 'node:path';
import type {ISandboxProcessRunner} from '../verification/sandbox/contracts.ts';
import {isSafeRelativeFilePath} from '../spec-workflow/scoped-file-path.ts';
import {ForgeError} from '../../shared/errors.ts';

export class VerificationCheckoutPending extends ForgeError {
  constructor() {
    super(
      'CONFLICT',
      '同一候选的临时验收工作树尚未释放。请等待当前检查结束后核对回执，勿重复派工、申请授权或签署。',
      409,
    );
  }
}

export class VerificationCleanupError extends ForgeError {}

export class TaskGitCandidate {
  private readonly runner: ISandboxProcessRunner;

  constructor(runner: ISandboxProcessRunner) {
    this.runner = runner;
  }

  async git(
    cwd: string,
    args: readonly string[],
    stdinText?: string,
    timeoutMs = 30_000,
  ) {
    const result = await this.runner.run({
      executable: 'git',
      args: [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        ...(process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []),
        ...args,
      ],
      cwd,
      stdinText,
      extraEnv: {LC_ALL: 'C'},
      timeoutMs,
    });
    if (result.exitCode !== 0 || result.timedOut) {
      const detail =
        (result.stderr || result.stdout).trim() ||
        (result.timedOut
          ? 'timed out after ' + timeoutMs + ' ms'
          : 'exit ' + result.exitCode);
      throw new ForgeError(
        'GATE_FAILED',
        `git ${args[0]} failed: ${detail}`,
        422,
      );
    }
    return result.stdout;
  }

  async readTreeFile(root: string, tree: string, file: string, limit: number) {
    if (
      !isSafeRelativeFilePath(file) ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree) ||
      !Number.isSafeInteger(limit) ||
      limit < 1
    )
      throw Error('Invalid integration tree or path.');
    const entry = await this.git(root, [
      '--no-replace-objects',
      '--literal-pathspecs',
      'ls-tree',
      '-lz',
      tree,
      '--',
      file,
    ]);
    const match =
      /^100(?:644|755) blob ([0-9a-f]{40}|[0-9a-f]{64}) +([0-9]+)\t([^\0]+)\0$/.exec(
        entry,
      );
    const size = Number(match?.[2]);
    if (
      !match ||
      match[3] !== file ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > limit
    )
      throw Error('当前树中的产物缺失、为空、非普通文件或超出复核限制。');
    const bytes = Buffer.from(
      await this.git(root, [
        '--no-replace-objects',
        'cat-file',
        'blob',
        match[1]!,
      ]),
    );
    if (bytes.length !== size || bytes.includes(0))
      throw Error('读取集成文本不完整。');
    return bytes;
  }

  async matchesAppliedCandidate(
    repo: string,
    prior: string,
    candidate: string,
    applied: string,
    tree: string,
  ) {
    if (
      ![prior, candidate, applied, tree].every(id =>
        /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id),
      )
    )
      return false;
    const identity = (commit: string) =>
      this.git(repo, [
        '--no-replace-objects',
        'show',
        '-s',
        '--no-show-signature',
        '--format=%T%x00%P%x00%an%x00%ae%x00%at%x00%B',
        commit,
        '--',
      ]);
    // A cherry-pick changes the committer but preserves the original author's identity.
    const [source, head] = await Promise.all([
      identity(candidate),
      identity(applied),
    ]);
    return source.startsWith(tree + '\0' + prior + '\0') && source === head;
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

  async assertVerificationIdle(
    repo: string,
    commit: string,
    extra?: readonly string[],
  ) {
    const temporary = /^\?\? \.hv-[a-zA-Z0-9]{6}\/$/;
    if (extra && (!extra.length || !extra.every(line => temporary.test(line))))
      return;
    const root = realpathSync(repo);
    const list = await this.git(root, [
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ]);
    const pending = new Set<string>();
    for (const record of list.split('\0\0')) {
      const [path, head, mode] = record.split('\0');
      if (
        !path?.startsWith('worktree ') ||
        head !== 'HEAD ' + commit ||
        mode !== 'detached'
      )
        continue;
      const dir = path.slice('worktree '.length);
      const line = '?? ' + relative(root, dir) + '/';
      if (
        temporary.test(line) &&
        lstatSync(dir, {throwIfNoEntry: false})?.isDirectory() &&
        lstatSync(join(dir, '.git'), {throwIfNoEntry: false})?.isFile()
      )
        pending.add(line);
    }
    if (pending.size && (!extra || extra.every(line => pending.has(line))))
      throw new VerificationCheckoutPending();
  }

  async verifyTree<T>(
    repo: string,
    worktreesRoot: string,
    base: string,
    inputTree: string | {ancestor: string; candidate: string},
    run: (checkout: string) => Promise<T>,
    integrationCommit?: (result: T) => string | null,
    captureGeneratedOutputs?: (result: T) => readonly string[] | undefined,
  ): Promise<{result: T; inputsChanged: boolean; tree?: string}> {
    let storage = realpathSync(worktreesRoot);
    const inProject = !relative(realpathSync(repo), storage);
    if (process.platform === 'win32' && !inProject) {
      const temp = realpathSync(tmpdir());
      const fromRepo = relative(realpathSync(repo), temp);
      // Node's package imports on Windows can fail when a transitive package.json reaches 260 characters.
      if (
        parse(temp).root.toLowerCase() === parse(storage).root.toLowerCase() &&
        temp.length < storage.length &&
        (isAbsolute(fromRepo) ||
          fromRepo === '..' ||
          fromRepo.startsWith(`..${sep}`))
      )
        storage = temp;
    }
    const checkout = mkdtempSync(join(storage, inProject ? '.hv-' : 'hv-'));
    try {
      await this.checkout(repo, checkout, base);
    } catch (error) {
      // Git normally removes a failed add itself; also release the empty directory we preallocated.
      await rmdir(checkout).catch(() => {});
      throw error;
    }
    const identity = lstatSync(checkout, {bigint: true});
    const marker = readFileSync(join(checkout, '.git'), 'utf8');
    let preparedTree: string | undefined;
    try {
      if (typeof inputTree === 'string')
        await this.git(checkout, ['read-tree', '--reset', '-u', inputTree]);
      else
        await this.git(checkout, [
          'read-tree',
          '-m',
          '-u',
          inputTree.ancestor,
          base,
          inputTree.candidate,
        ]);
      const tree =
        typeof inputTree === 'string'
          ? inputTree
          : (await this.git(checkout, ['write-tree'])).trim();
      preparedTree = tree;
      const result = await run(checkout);
      const integrated = integrationCommit?.(result);
      if (integrated) {
        if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(integrated))
          throw Error('Invalid integration commit.');
        const [parent, savedTree] = (
          await this.git(checkout, [
            '--no-replace-objects',
            'show',
            '-s',
            '--no-show-signature',
            '--format=%P%x00%T',
            integrated,
            '--',
          ])
        )
          .trim()
          .split('\0');
        if (parent !== base || !savedTree)
          throw Error('Integration base changed.');
        preparedTree = savedTree;
      }
      const generated =
        captureGeneratedOutputs?.(result)?.filter(Boolean) ?? [];
      if (generated.length) {
        const generatedSet = new Set(generated);
        const headUnchanged =
          (await this.git(checkout, ['rev-parse', 'HEAD'])).trim() === base;
        const indexUnchanged =
          (await this.git(checkout, ['write-tree'])).trim() === preparedTree;
        const modifiedTracked = (
          await this.git(checkout, ['diff', '--name-only', '-z'])
        )
          .split('\0')
          .filter(Boolean);
        const onlyGeneratedModified = modifiedTracked.every(file =>
          generatedSet.has(file),
        );
        const outputsValid = generated.every(file => {
          if (!isSafeRelativeFilePath(file)) return false;
          let dir = dirname(file);
          while (dir && dir !== '.') {
            if (
              lstatSync(join(checkout, dir), {
                throwIfNoEntry: false,
              })?.isSymbolicLink()
            )
              return false;
            const next = dirname(dir);
            if (next === dir) break;
            dir = next;
          }
          const stat = lstatSync(join(checkout, file), {
            throwIfNoEntry: false,
          });
          return !!stat && !stat.isSymbolicLink() && stat.isFile();
        });
        if (
          headUnchanged &&
          indexUnchanged &&
          onlyGeneratedModified &&
          outputsValid
        ) {
          await this.git(checkout, [
            '--literal-pathspecs',
            'add',
            '--',
            ...generated,
          ]);
          const capturedTree = (
            await this.git(checkout, ['write-tree'])
          ).trim();
          const remainingDiff = (
            await this.git(checkout, ['diff', '--name-only', '-z'])
          ).length;
          if (remainingDiff === 0 && capturedTree) {
            preparedTree = capturedTree;
            return {result, inputsChanged: false, tree: capturedTree};
          }
        }
        return {result, inputsChanged: true};
      }
      const inputsChanged =
        (await this.git(checkout, ['rev-parse', 'HEAD'])).trim() !== base ||
        (await this.git(checkout, ['write-tree'])).trim() !== preparedTree ||
        (await this.git(checkout, ['diff', '--name-only', '-z'])).length > 0;
      return typeof inputTree === 'string'
        ? {result, inputsChanged}
        : {result, inputsChanged, tree};
    } finally {
      await this.removeVerificationCheckout(
        repo,
        storage,
        checkout,
        identity,
        marker,
        base,
        preparedTree,
      );
    }
  }

  private async removeVerificationCheckout(
    repo: string,
    storage: string,
    checkout: string,
    identity: {
      readonly dev: bigint;
      readonly ino: bigint;
      readonly birthtimeNs: bigint;
    },
    marker: string,
    base: string,
    preparedTree: string | undefined,
  ): Promise<void> {
    let removing = false;
    try {
      const sameCheckout = () => {
        const stat = lstatSync(checkout, {bigint: true});
        return (
          stat.isDirectory() &&
          stat.dev === identity.dev &&
          stat.ino === identity.ino &&
          stat.birthtimeNs === identity.birthtimeNs &&
          relative(storage, realpathSync(checkout)) === basename(checkout) &&
          readFileSync(join(checkout, '.git'), 'utf8') === marker
        );
      };
      if (!sameCheckout()) throw Error('临时目录身份已变更');
      const admin = realpathSync(
        (await this.git(checkout, ['rev-parse', '--absolute-git-dir'])).trim(),
      );
      const held = () =>
        existsSync(join(admin, 'locked')) ||
        existsSync(join(admin, 'index.lock')) ||
        readFileSync(join(admin, 'HEAD'), 'utf8').trim() !== base;
      if (
        held() ||
        relative(
          await this.commonDirectory(repo),
          await this.commonDirectory(checkout),
        )
      )
        return;
      if (!preparedTree) {
        if (
          await this.git(checkout, [
            '--no-optional-locks',
            'status',
            '--porcelain=v1',
            '--ignored',
            '--untracked-files=all',
          ])
        )
          return;
      } else {
        if (
          (await this.git(checkout, ['write-tree'])).trim() !== preparedTree ||
          (await this.git(checkout, ['diff', '--name-only', '-z'])).length
        )
          return;
        const untracked = await this.git(checkout, [
          'ls-files',
          '--others',
          '--directory',
          '-z',
        ]);
        if (
          untracked
            .split('\0')
            .some(file => file && !/(?:^|\/)(?:dist|node_modules)\//.test(file))
        )
          return;
      }
      if (!sameCheckout() || held()) return;
      removing = true;
      if (process.platform === 'win32') {
        // Unlink long package junctions only inside this run's private verification copy.
        await rm(toNamespacedPath(checkout), {
          recursive: true,
          maxRetries: 5,
          retryDelay: 200,
        });
      }
      await this.git(
        repo,
        ['worktree', 'remove', '--force', checkout],
        undefined,
        300_000,
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const category = /filename too long|ENAMETOOLONG/i.test(detail)
        ? '文件路径过长'
        : /permission denied|access is denied|in use|EBUSY|EPERM/i.test(detail)
          ? '文件被占用或访问受限'
          : detail.includes('临时目录身份已变更')
            ? '临时目录身份已变更'
            : '文件或 Git 登记尚未清理';
      const Failure = removing ? VerificationCleanupError : ForgeError;
      throw new Failure(
        'GATE_FAILED',
        `隔离验证目录清理失败（${category}）。`,
        422,
      );
    }
  }

  async commitTask(input: {
    readonly repositoryRoot: string;
    readonly tree: string;
    readonly parent: string;
    readonly secondParent?: string;
    readonly ref: string;
    readonly message: string;
    readonly expectedPrevious?: string;
  }) {
    const commit = (
      await this.git(input.repositoryRoot, [
        '-c',
        'user.name=harnessless',
        '-c',
        'user.email=harnessless@local',
        '-c',
        'commit.gpgsign=false',
        'commit-tree',
        input.tree,
        '-p',
        input.parent,
        ...(input.secondParent ? ['-p', input.secondParent] : []),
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
