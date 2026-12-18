import {createHash} from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  type Stats,
  writeFileSync,
} from 'node:fs';
import {dirname, isAbsolute, join, relative, resolve} from 'node:path';
import {isFileInsideScope} from '../core/glob-scope.ts';
import {isSafeRelativeFilePath} from '../spec-workflow/scoped-file-path.ts';
import {ForgeError} from '../../shared/errors.ts';
import type {
  CheckpointCommitResult,
  IGitWorktreeManager,
  ISandboxProcessRunner,
  ProcessRunResult,
  ReadOnlyRepoProbe,
  RegisteredWorktreeEntry,
  RepoMergeReadinessResult,
  RewindWorktreeResult,
  SafeWorktreeRemovalResult,
  WorktreeDiffSummary,
  WorktreeHandle,
} from '../verification/sandbox/contracts.ts';
import {WorktreeLockManager} from './worktree-lock.ts';
import {
  classifyGitArgs,
  isTransientGitLockError,
  pruneStaleIndexLock,
  trackGitWorktreeMutation,
} from './worktree-mutation-tracker.ts';

const WIN_RESERVED_DEVICE =
  /^(CON|CONIN\$|CONOUT\$|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

function stripWinVerbatimPrefix(p: string): string {
  return p.startsWith('\\\\?\\') ? p.slice(4) : p;
}

function tryLstat(targetPath: string): Stats | null {
  try {
    return lstatSync(targetPath);
  } catch (err) {
    if (
      err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as {code?: unknown}).code === 'ENOENT'
    ) {
      return null;
    }
    throw err;
  }
}

function canonicalizeWithExistingAncestors(targetPath: string): string {
  const abs = stripWinVerbatimPrefix(resolve(targetPath));
  const tailSegments: string[] = [];
  let cursor = abs;

  while (true) {
    const st = tryLstat(cursor);
    if (st !== null) {
      if (st.isSymbolicLink()) {
        try {
          const resolvedLink = stripWinVerbatimPrefix(
            realpathSync.native(cursor),
          );
          return tailSegments.length > 0
            ? stripWinVerbatimPrefix(resolve(resolvedLink, ...tailSegments))
            : resolvedLink;
        } catch {
          throw new ForgeError(
            'FORBIDDEN_PATH',
            `SANDBOX_ESCAPE: Dangling or unresolvable symlink "${cursor}" is forbidden`,
            403,
          );
        }
      }
      break;
    }
    const parent = dirname(cursor);
    if (parent === cursor) {
      break;
    }
    const base = cursor.slice(parent.length).replace(/^[/\\]+/, '');
    tailSegments.unshift(base);
    cursor = parent;
  }

  let resolvedBase = cursor;
  if (tryLstat(cursor) !== null) {
    try {
      resolvedBase = stripWinVerbatimPrefix(realpathSync.native(cursor));
    } catch (err) {
      throw new ForgeError(
        'FORBIDDEN_PATH',
        `SANDBOX_ESCAPE: Unresolvable path "${cursor}": ${err instanceof Error ? err.message : String(err)}`,
        403,
      );
    }
  }

  return tailSegments.length > 0
    ? stripWinVerbatimPrefix(resolve(resolvedBase, ...tailSegments))
    : resolvedBase;
}

function sanitizeRefSegment(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'default'
  );
}

export function worktreeBranchName(
  changeCode: string,
  changeId?: string,
): string {
  const suffix = changeId ? `-${sanitizeRefSegment(changeId).slice(-6)}` : '';
  return `harnessless/${sanitizeRefSegment(changeCode)}${suffix}`;
}

function countFileLinesStreamed(filePath: string): {
  readonly isBinary: boolean;
  readonly lineCount: number;
} {
  const chunkSize = 65_536;
  const buf = Buffer.allocUnsafe(chunkSize);
  const fd = openSync(filePath, 'r');
  try {
    let totalBytesRead = 0;
    let newlines = 0;
    let lastByte = -1;
    while (true) {
      const n = readSync(fd, buf, 0, chunkSize, null);
      if (n <= 0) {
        break;
      }
      if (totalBytesRead < 8192) {
        const probeEnd = Math.min(n, 8192 - totalBytesRead);
        for (let i = 0; i < probeEnd; i += 1) {
          if (buf[i] === 0) {
            return {isBinary: true, lineCount: 0};
          }
        }
      }
      for (let i = 0; i < n; i += 1) {
        if (buf[i] === 10) {
          newlines += 1;
        }
      }
      lastByte = buf[n - 1]!;
      totalBytesRead += n;
    }
    if (totalBytesRead === 0) {
      return {isBinary: false, lineCount: 0};
    }
    return {
      isBinary: false,
      lineCount: lastByte === 10 ? newlines : newlines + 1,
    };
  } finally {
    closeSync(fd);
  }
}

function buildUntrackedUnifiedDiff(
  worktreePath: string,
  relPaths: readonly string[],
): {readonly patch: string; readonly addedLines: number} {
  const blocks: string[] = [];
  let addedLines = 0;
  let totalBytes = 0;

  for (const rel of relPaths) {
    const full = join(worktreePath, rel);
    try {
      const st = statSync(full);
      if (!st.isFile()) {
        continue;
      }
      const canIncludePatch =
        blocks.length < 100 && totalBytes < 256_000 && st.size <= 131_072;
      if (!canIncludePatch) {
        const counted = countFileLinesStreamed(full);
        if (!counted.isBinary) {
          addedLines += counted.lineCount;
        }
        continue;
      }

      const buf = readFileSync(full);
      const probeLen = Math.min(buf.length, 8192);
      let isBinary = false;
      for (let i = 0; i < probeLen; i += 1) {
        if (buf[i] === 0) {
          isBinary = true;
          break;
        }
      }
      if (isBinary) {
        continue;
      }
      const text = buf.toString('utf8');
      const rawLines = text.split(/\r?\n/);
      if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
        rawLines.pop();
      }
      addedLines += rawLines.length;
      const cleanRel = rel.replace(/\\/g, '/');
      const header = [
        `diff --git a/${cleanRel} b/${cleanRel}`,
        'new file mode 100644',
        '--- /dev/null',
        `+++ b/${cleanRel}`,
        `@@ -0,0 +1,${Math.max(1, rawLines.length)} @@`,
      ];
      const body = rawLines.map(line => `+${line}`);
      const block = [...header, ...body].join('\n');
      const blockBytes = Buffer.byteLength(block, 'utf8');
      if (totalBytes + blockBytes <= 256_000) {
        totalBytes += blockBytes;
        blocks.push(block);
      }
    } catch {
      // Ignore unreadable transient files.
    }
  }

  return {patch: blocks.join('\n'), addedLines};
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) < 32) {
      return true;
    }
  }
  return false;
}

export interface SetupHookTrustResult {
  readonly trusted: boolean;
  readonly sha256: string | null;
  readonly reason?: string;
}

/**
 * Verifies a workspace setup hook/script against an allowlist of approved
 * SHA-256 digests so untrusted repo-provided scripts fail closed before running.
 */
export function verifyWorktreeSetupHookTrust(
  hookPath: string,
  trustedSha256List: readonly string[],
): SetupHookTrustResult {
  try {
    const resolved = resolve(hookPath);
    if (!existsSync(resolved)) {
      return {
        trusted: false,
        sha256: null,
        reason: `Setup hook not found: ${resolved}`,
      };
    }
    const stat = lstatSync(resolved);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      return {
        trusted: false,
        sha256: null,
        reason: `Refusing non-regular or symlinked setup hook: ${resolved}`,
      };
    }
    const digest = createHash('sha256')
      .update(readFileSync(resolved))
      .digest('hex')
      .toLowerCase();
    const normalizedAllowed = new Set(
      trustedSha256List.map(h => h.trim().toLowerCase()).filter(Boolean),
    );
    if (!normalizedAllowed.has(digest)) {
      return {
        trusted: false,
        sha256: digest,
        reason: `Setup hook digest ${digest.slice(0, 12)} is not in approved trust list.`,
      };
    }
    return {trusted: true, sha256: digest};
  } catch (err) {
    return {
      trusted: false,
      sha256: null,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export type WorktreeRemovalHoldChecker = (
  worktreePath: string,
) => string | null;

export class GitWorktreeManager implements IGitWorktreeManager {
  private readonly runner: ISandboxProcessRunner;
  readonly locks: WorktreeLockManager;
  private readonly pendingRemovalPaths = new Set<string>();
  private readonly pendingRemovalBranches = new Set<string>();
  private readonly removalHoldCheckers = new Set<WorktreeRemovalHoldChecker>();

  constructor(
    runner: ISandboxProcessRunner,
    locks = new WorktreeLockManager(),
  ) {
    this.runner = runner;
    this.locks = locks;
  }

  registerRemovalHoldChecker(checker: WorktreeRemovalHoldChecker): () => void {
    this.removalHoldCheckers.add(checker);
    return () => {
      this.removalHoldCheckers.delete(checker);
    };
  }

  private normalizePathKey(targetPath: string): string {
    const resolved = canonicalizeWithExistingAncestors(
      stripWinVerbatimPrefix(resolve(targetPath)),
    );
    return process.platform === 'win32'
      ? resolved.replace(/\\/g, '/').toLowerCase()
      : resolved;
  }

  isRemovalPending(worktreePath: string, branchName?: string): boolean {
    if (this.pendingRemovalPaths.has(this.normalizePathKey(worktreePath))) {
      return true;
    }
    if (branchName && this.pendingRemovalBranches.has(branchName)) {
      return true;
    }
    return false;
  }

  private async runGit(
    cwd: string,
    args: readonly string[],
    timeoutMs?: number,
  ): Promise<ProcessRunResult> {
    const kind = classifyGitArgs(args);
    const winLongPath =
      process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
    const effectiveArgs =
      kind === 'mutating'
        ? [...winLongPath, '-c', 'gc.auto=0', ...args]
        : [...winLongPath, ...args];
    const maxAttempts = kind === 'mutating' ? 3 : 2;
    let lastResult!: ProcessRunResult;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const releaseMutation = trackGitWorktreeMutation(cwd, effectiveArgs);
      try {
        lastResult = await this.runner.run({
          executable: 'git',
          args: effectiveArgs,
          cwd,
          extraEnv: {LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0'},
          timeoutMs,
        });
      } finally {
        releaseMutation();
      }

      if (lastResult.exitCode === 0) return lastResult;
      const combined = `${lastResult.stderr}\n${lastResult.stdout}`;
      if (!isTransientGitLockError(combined) || attempt >= maxAttempts) {
        return lastResult;
      }

      if (attempt === maxAttempts - 1) {
        pruneStaleIndexLock(cwd);
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, 80 * attempt));
    }

    return lastResult;
  }

  resolveInside(
    rootDir: string,
    candidatePath: string,
    opts?: {readonly allowDotGit?: boolean},
  ): string {
    if (
      rootDir.includes('\0') ||
      candidatePath.includes('\0') ||
      hasControlChar(candidatePath)
    ) {
      throw new ForgeError(
        'FORBIDDEN_PATH',
        'SANDBOX_ESCAPE: Control character in path is forbidden',
        403,
      );
    }

    if (
      /^[A-Za-z]:(?![/\\])/.test(candidatePath) ||
      /^(?:\\\\|\/\/)[.?](?:\\|\/)/.test(candidatePath) ||
      /^\\\\\?\\UNC\\/i.test(candidatePath)
    ) {
      throw new ForgeError(
        'FORBIDDEN_PATH',
        `SANDBOX_ESCAPE: Unsafe Windows drive-relative or device path "${candidatePath}" is forbidden`,
        403,
      );
    }

    const canonicalRoot = canonicalizeWithExistingAncestors(rootDir);
    const joinedCandidate = isAbsolute(candidatePath)
      ? stripWinVerbatimPrefix(resolve(candidatePath))
      : stripWinVerbatimPrefix(resolve(canonicalRoot, candidatePath));
    const canonicalTarget = canonicalizeWithExistingAncestors(joinedCandidate);

    const rel = relative(canonicalRoot, canonicalTarget);
    const escapes =
      rel === '..' ||
      rel.startsWith('../') ||
      rel.startsWith('..\\') ||
      isAbsolute(rel) ||
      (process.platform === 'win32' &&
        canonicalRoot[0]?.toLowerCase() !== canonicalTarget[0]?.toLowerCase());

    if (escapes) {
      throw new ForgeError(
        'FORBIDDEN_PATH',
        `SANDBOX_ESCAPE: Candidate path "${candidatePath}" escapes root "${rootDir}"`,
        403,
      );
    }

    if (rel) {
      const segments = rel.split(/[/\\]+/).filter(Boolean);
      for (const seg of segments) {
        if (seg.includes(':')) {
          throw new ForgeError(
            'FORBIDDEN_PATH',
            `SANDBOX_ESCAPE: Alternate data stream or colon forbidden in "${seg}"`,
            403,
          );
        }
        const stripped = seg.replace(/[. ]+$/, '');
        if (!opts?.allowDotGit && stripped.toLowerCase() === '.git') {
          throw new ForgeError(
            'FORBIDDEN_PATH',
            'SANDBOX_ESCAPE: Access to .git metadata is forbidden',
            403,
          );
        }
        if (
          process.platform === 'win32' &&
          WIN_RESERVED_DEVICE.test(stripped)
        ) {
          throw new ForgeError(
            'FORBIDDEN_PATH',
            `SANDBOX_ESCAPE: Windows reserved device name "${seg}" is forbidden`,
            403,
          );
        }
      }
    }

    return canonicalTarget;
  }

  async ensureGitRepoInitialized(
    repoPath: string,
    defaultBranch = 'main',
  ): Promise<string> {
    mkdirSync(repoPath, {recursive: true});
    return this.locks.withRepoLock(repoPath, this.runner, async () => {
      const ownsWorktree = async (): Promise<boolean> => {
        const prefix = await this.runGit(repoPath, [
          'rev-parse',
          '--show-prefix',
        ]);
        return prefix.exitCode === 0 && prefix.stdout.trim() === '';
      };
      if (await ownsWorktree()) {
        const head = await this.runGit(repoPath, [
          'rev-parse',
          '--verify',
          'HEAD',
        ]);
        if (head.exitCode === 0 && head.stdout.trim())
          return head.stdout.trim();
      } else {
        let initialized = await this.runGit(repoPath, [
          'init',
          '-b',
          defaultBranch,
        ]);
        const useDefaultBranch = initialized.exitCode !== 0;
        if (useDefaultBranch)
          initialized = await this.runGit(repoPath, ['init']);
        if (initialized.exitCode !== 0 || !(await ownsWorktree())) {
          throw new ForgeError(
            'INTERNAL_ERROR',
            'Could not initialize an independent Git worktree at the repository path.',
            500,
          );
        }
        if (useDefaultBranch)
          await this.runGit(repoPath, ['checkout', '-B', defaultBranch]);
      }

      const entries = readdirSync(repoPath).filter(name => name !== '.git');
      if (entries.length === 0) {
        writeFileSync(
          join(repoPath, '.gitkeep'),
          '# harnessless repository\n',
          'utf8',
        );
      }

      const bootstrap = defaultBranch === 'harnessless/bootstrap';
      if (bootstrap) {
        const current = await this.runGit(repoPath, [
          'symbolic-ref',
          '--short',
          'HEAD',
        ]);
        if (
          current.exitCode !== 0 ||
          (current.stdout.trim() !== defaultBranch &&
            (await this.runGit(repoPath, ['checkout', '-b', defaultBranch]))
              .exitCode !== 0)
        )
          throw new ForgeError(
            'CONFLICT',
            'Cannot establish an isolated bootstrap branch.',
            409,
          );
      }
      const added = await this.runGit(repoPath, ['add', '-A']);
      if (added.exitCode !== 0)
        throw new ForgeError('CONFLICT', added.stderr, 409);

      const commitRes = await this.runGit(repoPath, [
        '-c',
        'user.name=harnessless',
        '-c',
        'user.email=harnessless@local',
        'commit',
        '--allow-empty',
        '-m',
        'chore: initialize repository',
      ]);

      if (commitRes.exitCode !== 0) {
        throw new ForgeError(
          'INTERNAL_ERROR',
          `Failed to create initial commit in ${repoPath}: ${commitRes.stderr}`,
          500,
        );
      }

      const shaRes = await this.runGit(repoPath, [
        'rev-parse',
        '--verify',
        'HEAD',
      ]);
      const sha = shaRes.stdout.trim();
      if (shaRes.exitCode !== 0 || !/^[a-f0-9]{40,64}$/i.test(sha)) {
        throw new ForgeError(
          'INTERNAL_ERROR',
          `Failed to resolve initial HEAD in ${repoPath}: ${shaRes.stderr}`,
          500,
        );
      }
      return sha;
    });
  }

  private async supportsDraftCheckout(repoPath: string): Promise<boolean> {
    const version = await this.runGit(repoPath, ['version']);
    const match = /^git version (\d+)\.(\d+)/.exec(version.stdout);
    if (version.exitCode !== 0 || !match) return false;
    // Older releases cannot reliably configure sparse checkout per linked worktree.
    const major = Number(match[1]);
    return major > 2 || (major === 2 && Number(match[2]) >= 36);
  }

  async provisionWorktree(input: {
    readonly repoPath: string;
    readonly worktreesRoot: string;
    readonly repoId: string;
    readonly changeCode: string;
    readonly changeId?: string;
    readonly baseRef?: string;
    readonly checkout?:
      'draft' | 'full' | {readonly sources: readonly string[]};
  }): Promise<WorktreeHandle> {
    const defaultHead = await this.ensureGitRepoInitialized(input.repoPath);
    mkdirSync(input.worktreesRoot, {recursive: true});

    return this.locks.withRepoLock(input.repoPath, this.runner, async () => {
      const cleanChange = sanitizeRefSegment(input.changeCode);
      const cleanRepo = sanitizeRefSegment(input.repoId);
      const idSuffix = input.changeId
        ? `-${sanitizeRefSegment(input.changeId).slice(-6)}`
        : '';
      const dirName = `${cleanRepo}-${cleanChange}${idSuffix}`;
      const worktreePath = this.resolveInside(input.worktreesRoot, dirName);
      const branchName = worktreeBranchName(input.changeCode, input.changeId);

      if (this.isRemovalPending(worktreePath, branchName)) {
        throw new ForgeError(
          'CONFLICT',
          `Worktree removal is in progress for "${worktreePath}" (${branchName}); wait before reusing.`,
          409,
        );
      }

      await this.runGit(input.repoPath, ['worktree', 'prune']);

      if (existsSync(worktreePath)) {
        if (input.changeId) {
          throw new ForgeError(
            'CONFLICT',
            `Worktree path "${worktreePath}" already exists for active Change`,
            409,
          );
        }
        await this.runGit(input.repoPath, [
          'worktree',
          'remove',
          '--force',
          worktreePath,
        ]);
        rmSync(worktreePath, {recursive: true, force: true});
      }

      let baseCommitSha = defaultHead;
      let effectiveBaseLabel = input.baseRef?.trim() || defaultHead;
      if (input.baseRef) {
        const refRes = await this.runGit(input.repoPath, [
          'rev-parse',
          '--verify',
          input.baseRef,
        ]);
        if (refRes.exitCode === 0 && refRes.stdout.trim().length > 0) {
          baseCommitSha = refRes.stdout.trim();
        } else {
          effectiveBaseLabel = defaultHead;
        }
      }

      const sparsePaths =
        typeof input.checkout === 'object'
          ? input.checkout.sources
          : input.checkout === 'draft'
            ? ['docs/changes/']
            : undefined;
      if (
        typeof input.checkout === 'object' &&
        (!sparsePaths?.length || !sparsePaths.every(isSafeRelativeFilePath))
      )
        throw new ForgeError(
          'VALIDATION_ERROR',
          'Invalid checkout source paths.',
          400,
        );
      const sparse =
        sparsePaths && (await this.supportsDraftCheckout(input.repoPath));
      const addRes = await this.runGit(input.repoPath, [
        '-c',
        'checkout.workers=0',
        'worktree',
        'add',
        ...(sparse ? ['--no-checkout'] : []),
        '--force',
        '-B',
        branchName,
        worktreePath,
        baseCommitSha,
      ]);

      if (addRes.exitCode !== 0) {
        throw new ForgeError(
          'INTERNAL_ERROR',
          `git worktree add failed: ${addRes.stderr || addRes.stdout}`,
          500,
        );
      }

      if (sparse && sparsePaths) {
        const dirs = new Set(
          sparsePaths
            .filter(f => f.includes('/'))
            .map(f => f.slice(0, f.lastIndexOf('/'))),
        );
        for (const args of [
          ['sparse-checkout', 'set', '--cone', '--', ...dirs],
          ['read-tree', '-mu', 'HEAD'],
        ]) {
          const result = await this.runGit(worktreePath, args);
          if (result.exitCode !== 0 || result.timedOut) {
            throw new ForgeError(
              'INTERNAL_ERROR',
              `Scoped checkout failed during git ${args[0]}: ${result.stderr || result.stdout}`,
              500,
            );
          }
        }
      }

      await this.runGit(worktreePath, [
        'config',
        '--local',
        '--replace-all',
        `branch.${branchName}.base`,
        effectiveBaseLabel,
      ]).catch(() => undefined);

      return {
        repoId: input.repoId,
        changeCode: input.changeCode,
        worktreePath,
        branchName,
        baseCommitSha,
      };
    });
  }

  async createCheckpoint(input: {
    readonly worktreePath: string;
    readonly changeCode: string;
    readonly nodeCode: string;
    readonly message: string;
  }): Promise<CheckpointCommitResult> {
    return this.locks.withRepoLock(
      input.worktreePath,
      this.runner,
      async () => {
        await this.runGit(input.worktreePath, ['add', '-A']);

        const diffCached = await this.runGit(input.worktreePath, [
          '-c',
          'core.quotePath=false',
          'diff',
          '--cached',
          '--name-only',
          '-z',
        ]);
        const changedFiles = diffCached.stdout.split('\0').filter(Boolean);

        const commitRes = await this.runGit(input.worktreePath, [
          '-c',
          'user.name=harnessless',
          '-c',
          'user.email=harnessless@local',
          'commit',
          '--allow-empty',
          '-m',
          input.message,
        ]);

        if (commitRes.exitCode !== 0) {
          throw new ForgeError(
            'INTERNAL_ERROR',
            `Checkpoint commit failed: ${commitRes.stderr || commitRes.stdout}`,
            500,
          );
        }

        const revRes = await this.runGit(input.worktreePath, [
          'rev-parse',
          'HEAD',
        ]);
        const commitSha = revRes.stdout.trim();
        const shortSha = commitSha.slice(0, 8);
        const cleanChange = sanitizeRefSegment(input.changeCode);
        const cleanNode = sanitizeRefSegment(input.nodeCode);
        const gitTag = `harnessless/${cleanChange}/${cleanNode}-${shortSha}`;

        await this.runGit(input.worktreePath, ['tag', '-f', gitTag, commitSha]);

        return {
          commitSha,
          gitTag,
          changedFiles,
        };
      },
    );
  }

  async rewindToCheckpoint(input: {
    readonly worktreePath: string;
    readonly changeCode: string;
    readonly targetCommitSha: string;
  }): Promise<RewindWorktreeResult> {
    return this.locks.withRepoLock(
      input.worktreePath,
      this.runner,
      async () => {
        const cleanChange = sanitizeRefSegment(input.changeCode);
        const rescueRef = `refs/harnessless-backup/${cleanChange}/${Date.now()}`;

        const refRes = await this.runGit(input.worktreePath, [
          'update-ref',
          rescueRef,
          'HEAD',
        ]);
        if (refRes.exitCode !== 0) {
          throw new ForgeError(
            'INTERNAL_ERROR',
            `Failed to create rescue ref "${rescueRef}": ${refRes.stderr}`,
            500,
          );
        }

        const resetRes = await this.runGit(input.worktreePath, [
          'reset',
          '--hard',
          input.targetCommitSha,
        ]);
        if (resetRes.exitCode !== 0) {
          throw new ForgeError(
            'INTERNAL_ERROR',
            `Failed to rewind worktree to "${input.targetCommitSha}": ${resetRes.stderr}`,
            500,
          );
        }

        await this.runGit(input.worktreePath, ['clean', '-fd']);

        const headRes = await this.runGit(input.worktreePath, [
          'rev-parse',
          'HEAD',
        ]);

        return {
          restoredCommitSha: headRes.stdout.trim() || input.targetCommitSha,
          rescueRef,
        };
      },
    );
  }

  async revertTaskScope(
    worktreePath: string,
    fileScope: readonly string[],
  ): Promise<void> {
    if (!existsSync(worktreePath)) {
      return;
    }
    await this.locks.withRepoLock(worktreePath, this.runner, async () => {
      if (fileScope.length === 0) {
        await this.runGit(worktreePath, ['reset', '--hard', 'HEAD']);
        await this.runGit(worktreePath, ['clean', '-fd']);
        return;
      }

      const [trackedRes, untrackedRes] = await Promise.all([
        this.runGit(worktreePath, [
          '-c',
          'core.quotePath=false',
          'diff',
          '--name-only',
          '-z',
          'HEAD',
        ]),
        this.runGit(worktreePath, [
          '-c',
          'core.quotePath=false',
          'ls-files',
          '--others',
          '--exclude-standard',
          '-z',
        ]),
      ]);

      if (trackedRes.exitCode !== 0 || untrackedRes.exitCode !== 0) {
        throw new ForgeError(
          'INTERNAL_ERROR',
          `Failed to inspect worktree before revertTaskScope: ${trackedRes.stderr || untrackedRes.stderr}`,
          500,
        );
      }

      const trackedMatches = trackedRes.stdout
        .split('\0')
        .filter(f => f && isFileInsideScope(f, fileScope));
      if (trackedMatches.length > 0) {
        const checkoutRes = await this.runGit(worktreePath, [
          'checkout',
          'HEAD',
          '--',
          ...trackedMatches,
        ]);
        if (checkoutRes.exitCode !== 0) {
          throw new ForgeError(
            'INTERNAL_ERROR',
            `git checkout failed during revertTaskScope: ${checkoutRes.stderr}`,
            500,
          );
        }
      }

      const untrackedMatches = untrackedRes.stdout
        .split('\0')
        .filter(f => f && isFileInsideScope(f, fileScope));
      for (const rel of untrackedMatches) {
        const safe = this.resolveInside(worktreePath, rel);
        rmSync(safe, {recursive: true, force: true});
      }
    });
  }

  async snapshotWorkingTree(worktreePath: string): Promise<readonly string[]> {
    if (!existsSync(worktreePath)) {
      return [];
    }
    const [trackedRes, untrackedRes] = await Promise.all([
      this.runGit(worktreePath, [
        '-c',
        'core.quotePath=false',
        'diff',
        '--name-only',
        '-z',
        'HEAD',
      ]),
      this.runGit(worktreePath, [
        '-c',
        'core.quotePath=false',
        'ls-files',
        '--others',
        '--exclude-standard',
        '-z',
      ]),
    ]);
    if (trackedRes.exitCode !== 0 || untrackedRes.exitCode !== 0) {
      throw new ForgeError(
        'INTERNAL_ERROR',
        `snapshotWorkingTree failed: ${trackedRes.stderr || untrackedRes.stderr}`,
        500,
      );
    }
    return Array.from(
      new Set([
        ...trackedRes.stdout.split('\0').filter(Boolean),
        ...untrackedRes.stdout.split('\0').filter(Boolean),
      ]),
    );
  }

  async revertFiles(
    worktreePath: string,
    files: readonly string[],
  ): Promise<void> {
    if (!existsSync(worktreePath) || files.length === 0) {
      return;
    }
    await this.locks.withRepoLock(worktreePath, this.runner, async () => {
      const [trackedRes, stagedAddedRes, untrackedRes] = await Promise.all([
        this.runGit(worktreePath, [
          '-c',
          'core.quotePath=false',
          'diff',
          '--name-only',
          '-z',
          'HEAD',
        ]),
        this.runGit(worktreePath, [
          '-c',
          'core.quotePath=false',
          'diff',
          '--cached',
          '--name-only',
          '--diff-filter=A',
          '-z',
        ]),
        this.runGit(worktreePath, [
          '-c',
          'core.quotePath=false',
          'ls-files',
          '--others',
          '--exclude-standard',
          '-z',
        ]),
      ]);

      if (
        trackedRes.exitCode !== 0 ||
        stagedAddedRes.exitCode !== 0 ||
        untrackedRes.exitCode !== 0
      ) {
        throw new ForgeError(
          'INTERNAL_ERROR',
          `Failed to inspect worktree in revertFiles: ${trackedRes.stderr || stagedAddedRes.stderr || untrackedRes.stderr}`,
          500,
        );
      }

      const trackedChangedSet = new Set(
        trackedRes.stdout.split('\0').filter(Boolean),
      );
      const stagedAddedSet = new Set(
        stagedAddedRes.stdout.split('\0').filter(Boolean),
      );
      const untrackedList = untrackedRes.stdout.split('\0').filter(Boolean);
      const untrackedSet = new Set(untrackedList);

      const trackedToRevert: string[] = [];
      const stagedAddedToReset: string[] = [];
      const untrackedToDelete: string[] = [];

      const seen = new Set<string>();
      for (const rel of files) {
        if (!rel) {
          continue;
        }
        const safe = this.resolveInside(worktreePath, rel);
        const norm = rel.replace(/\\/g, '/').replace(/^\.\//, '');
        if (!norm || seen.has(norm)) {
          continue;
        }
        seen.add(norm);

        const isUntracked =
          untrackedSet.has(norm) ||
          untrackedList.some(u => u.endsWith('/') && norm.startsWith(u));
        if (isUntracked) {
          untrackedToDelete.push(safe);
          continue;
        }
        if (stagedAddedSet.has(norm)) {
          stagedAddedToReset.push(norm);
          untrackedToDelete.push(safe);
          continue;
        }
        if (trackedChangedSet.has(norm)) {
          trackedToRevert.push(norm);
          continue;
        }
        const checkTracked = await this.runGit(worktreePath, [
          'ls-files',
          '--error-unmatch',
          '--',
          norm,
        ]);
        if (checkTracked.exitCode === 0) {
          trackedToRevert.push(norm);
        }
      }

      if (stagedAddedToReset.length > 0) {
        const resetRes = await this.runGit(worktreePath, [
          'reset',
          '-q',
          'HEAD',
          '--',
          ...stagedAddedToReset,
        ]);
        if (resetRes.exitCode !== 0) {
          throw new ForgeError(
            'INTERNAL_ERROR',
            `git reset failed during revertFiles: ${resetRes.stderr}`,
            500,
          );
        }
      }

      if (trackedToRevert.length > 0) {
        const checkoutRes = await this.runGit(worktreePath, [
          'checkout',
          'HEAD',
          '--',
          ...trackedToRevert,
        ]);
        if (checkoutRes.exitCode !== 0) {
          throw new ForgeError(
            'INTERNAL_ERROR',
            `git checkout failed during revertFiles: ${checkoutRes.stderr}`,
            500,
          );
        }
      }

      for (const safe of untrackedToDelete) {
        rmSync(safe, {recursive: true, force: true});
      }
    });
  }

  async diffSinceCommit(
    worktreePath: string,
    fromCommitSha: string,
  ): Promise<WorktreeDiffSummary> {
    const [statRes, numstatRes, patchRes, namesRes, untrackedRes] =
      await Promise.all([
        this.runGit(worktreePath, [
          '-c',
          'core.quotePath=false',
          'diff',
          '--stat',
          fromCommitSha,
        ]),
        this.runGit(worktreePath, [
          '-c',
          'core.quotePath=false',
          'diff',
          '--numstat',
          fromCommitSha,
        ]),
        this.runGit(worktreePath, [
          '-c',
          'core.quotePath=false',
          'diff',
          fromCommitSha,
        ]),
        this.runGit(worktreePath, [
          '-c',
          'core.quotePath=false',
          'diff',
          '--name-only',
          '-z',
          fromCommitSha,
        ]),
        this.runGit(worktreePath, [
          '-c',
          'core.quotePath=false',
          'ls-files',
          '--others',
          '--exclude-standard',
          '-z',
        ]),
      ]);

    const failed = [statRes, numstatRes, patchRes, namesRes, untrackedRes].find(
      r => r.exitCode !== 0 || r.timedOut,
    );
    if (failed) {
      throw new ForgeError(
        'INTERNAL_ERROR',
        `git diffSinceCommit failed (exit ${failed.exitCode}): ${failed.stderr || failed.stdout}`,
        500,
      );
    }

    const trackedFiles = namesRes.stdout.split('\0').filter(Boolean);
    const untrackedFiles = untrackedRes.stdout.split('\0').filter(Boolean);

    const changedFiles = Array.from(
      new Set([...trackedFiles, ...untrackedFiles]),
    );

    let linesAdded = 0;
    let linesDeleted = 0;
    for (const line of numstatRes.stdout.split(/\r?\n/)) {
      const parts = line.split('\t');
      if (parts.length >= 2) {
        const add = Number.parseInt(parts[0] ?? '0', 10);
        const del = Number.parseInt(parts[1] ?? '0', 10);
        if (Number.isFinite(add)) {
          linesAdded += add;
        }
        if (Number.isFinite(del)) {
          linesDeleted += del;
        }
      }
    }

    const untrackedDiff = buildUntrackedUnifiedDiff(
      worktreePath,
      untrackedFiles,
    );
    linesAdded += untrackedDiff.addedLines;

    const patch = [patchRes.stdout.trimEnd(), untrackedDiff.patch]
      .filter(Boolean)
      .join('\n');

    return {
      summary:
        statRes.stdout.trim() || `${changedFiles.length} file(s) changed`,
      patch,
      changedFiles,
      linesAdded,
      linesDeleted,
    };
  }

  async checkMergeReadiness(
    repoPath: string,
    targetBranch: string,
    changeBranch: string,
  ): Promise<RepoMergeReadinessResult> {
    const res = await this.runGit(repoPath, [
      'merge-tree',
      '--write-tree',
      targetBranch,
      changeBranch,
    ]);
    if (res.exitCode === 0 && !res.timedOut) {
      return {
        clean: true,
        conflictFiles: [],
        diagnostic: `Clean merge-tree against ${targetBranch}`,
      };
    }
    const combined = `${res.stdout}\n${res.stderr}`;
    const conflictFiles = Array.from(
      new Set(
        combined
          .split(/\r?\n/)
          .filter(l => /CONFLICT/i.test(l))
          .map(l => {
            const m = /Merge conflict in\s+(.+)$/i.exec(l);
            return (m?.[1] ?? l).trim().slice(0, 200);
          })
          .filter(Boolean),
      ),
    );
    return {
      clean: false,
      conflictFiles,
      diagnostic:
        conflictFiles.length > 0
          ? `Merge conflicts detected against ${targetBranch}`
          : combined.trim().slice(0, 240) ||
            `git merge-tree failed with exit code ${res.exitCode}`,
    };
  }

  async cleanupOrphanWorktrees(repoPath: string): Promise<readonly string[]> {
    return this.locks.withRepoLock(repoPath, this.runner, async () => {
      const pruneRes = await this.runGit(repoPath, ['worktree', 'prune', '-v']);
      const combined = `${pruneRes.stdout}\n${pruneRes.stderr}`;
      return combined
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
    });
  }

  async listRegisteredWorktrees(
    repoPath: string,
  ): Promise<readonly RegisteredWorktreeEntry[]> {
    const res = await this.runGit(repoPath, [
      'worktree',
      'list',
      '--porcelain',
    ]);
    if (res.exitCode !== 0) return [];
    const entries: RegisteredWorktreeEntry[] = [];
    let current: {
      path?: string;
      head: string | null;
      branch: string | null;
      bare: boolean;
      locked: boolean;
      prunable: boolean;
    } = {
      head: null,
      branch: null,
      bare: false,
      locked: false,
      prunable: false,
    };

    const flush = () => {
      if (current.path) {
        entries.push({
          path: current.path,
          head: current.head,
          branch: current.branch,
          bare: current.bare,
          locked: current.locked,
          prunable: current.prunable,
        });
      }
      current = {
        head: null,
        branch: null,
        bare: false,
        locked: false,
        prunable: false,
      };
    };

    for (const rawLine of res.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) {
        flush();
        continue;
      }
      if (line.startsWith('worktree ')) {
        if (current.path) flush();
        current.path = line.slice('worktree '.length).trim();
      } else if (line.startsWith('HEAD ')) {
        current.head = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ')) {
        current.branch = line
          .slice('branch '.length)
          .trim()
          .replace(/^refs\/heads\//, '');
      } else if (line === 'bare') {
        current.bare = true;
      } else if (line === 'locked' || line.startsWith('locked ')) {
        current.locked = true;
      } else if (line === 'prunable' || line.startsWith('prunable ')) {
        current.prunable = true;
      }
    }
    flush();
    return entries;
  }

  async removeWorktreeSafe(input: {
    readonly repoPath: string;
    readonly worktreePath: string;
    readonly branchName?: string;
    readonly deleteBranch?: boolean;
    readonly force?: boolean;
    readonly allowUnregisteredEmpty?: boolean;
    readonly ignoreHolds?: boolean;
  }): Promise<SafeWorktreeRemovalResult> {
    const pathKey = this.normalizePathKey(input.worktreePath);
    const repoKey = this.normalizePathKey(input.repoPath);
    const callerCwdKey = this.normalizePathKey(process.cwd());
    const canonicalRoot = canonicalizeWithExistingAncestors(
      stripWinVerbatimPrefix(resolve(input.worktreePath)),
    );

    if (
      !canonicalRoot ||
      pathKey === repoKey ||
      dirname(canonicalRoot) === canonicalRoot ||
      repoKey.startsWith(`${pathKey}/`) ||
      callerCwdKey === pathKey ||
      callerCwdKey.startsWith(`${pathKey}/`)
    ) {
      throw new ForgeError(
        'FORBIDDEN_PATH',
        `Refusing to remove protected, caller-cwd, or ancestor worktree path: ${input.worktreePath}`,
        403,
      );
    }

    if (!input.ignoreHolds) {
      for (const checkHold of this.removalHoldCheckers) {
        let holdReason: string | null;
        try {
          holdReason = checkHold(canonicalRoot);
        } catch (err) {
          // Fail closed when hold verification throws.
          const msg = err instanceof Error ? err.message : String(err);
          throw new ForgeError(
            'CONFLICT',
            `Refusing worktree removal because hold check failed: ${msg}`,
            409,
          );
        }
        if (holdReason) {
          throw new ForgeError('CONFLICT', holdReason, 409);
        }
      }
    }

    if (this.isRemovalPending(canonicalRoot, input.branchName)) {
      throw new ForgeError(
        'CONFLICT',
        `Worktree removal already in progress for ${canonicalRoot}`,
        409,
      );
    }

    this.pendingRemovalPaths.add(pathKey);
    if (input.branchName) this.pendingRemovalBranches.add(input.branchName);

    try {
      return await this.locks.withRepoLock(
        input.repoPath,
        this.runner,
        async () => {
          const registered = await this.listRegisteredWorktrees(input.repoPath);
          const matched = registered.find(
            wt => this.normalizePathKey(wt.path) === pathKey,
          );

          for (const wt of registered) {
            const wtKey = this.normalizePathKey(wt.path);
            if (wtKey !== pathKey && wtKey.startsWith(`${pathKey}/`)) {
              throw new ForgeError(
                'FORBIDDEN_PATH',
                `Refusing to remove path containing nested registered worktree: ${wt.path}`,
                403,
              );
            }
          }

          if (matched?.locked && !input.force) {
            throw new ForgeError(
              'CONFLICT',
              `Worktree "${canonicalRoot}" is locked; pass force=true to remove.`,
              409,
            );
          }

          let markerIdentity: string | null = null;
          if (existsSync(canonicalRoot)) {
            const rootStat = lstatSync(canonicalRoot);
            if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
              throw new ForgeError(
                'FORBIDDEN_PATH',
                `Refusing to remove non-directory or symlink path: ${canonicalRoot}`,
                403,
              );
            }

            const dotGitPath = join(canonicalRoot, '.git');
            if (existsSync(dotGitPath)) {
              const dotGitStat = lstatSync(dotGitPath);
              if (!dotGitStat.isFile()) {
                throw new ForgeError(
                  'FORBIDDEN_PATH',
                  `Refusing to remove primary repository checkout (.git is not a linked gitfile): ${canonicalRoot}`,
                  403,
                );
              }
              const rawMarker = readFileSync(dotGitPath, 'utf8').trim();
              const match = /^gitdir:\s*(.+)$/im.exec(rawMarker);
              if (!match?.[1]) {
                throw new ForgeError(
                  'FORBIDDEN_PATH',
                  `Invalid linked worktree .git marker at ${canonicalRoot}`,
                  403,
                );
              }
              markerIdentity = match[1].trim();
            } else {
              const entries = readdirSync(canonicalRoot);
              if (!input.allowUnregisteredEmpty || entries.length > 0) {
                throw new ForgeError(
                  'FORBIDDEN_PATH',
                  `Refusing to remove unregistered non-empty folder without .git marker: ${canonicalRoot}`,
                  403,
                );
              }
            }
          }

          const removeArgs = ['worktree', 'remove'];
          if (input.force ?? true) removeArgs.push('--force');
          removeArgs.push(canonicalRoot);
          await this.runGit(input.repoPath, removeArgs);

          let removed = !existsSync(canonicalRoot);
          if (!removed) {
            let lastErr: unknown;
            for (let attempt = 1; attempt <= 6; attempt += 1) {
              try {
                // Re-verify pinned marker before retrying recursive delete.
                if (markerIdentity) {
                  const dotGit = join(canonicalRoot, '.git');
                  if (existsSync(dotGit)) {
                    const cur = /^gitdir:\s*(.+)$/im
                      .exec(readFileSync(dotGit, 'utf8').trim())?.[1]
                      ?.trim();
                    if (cur && cur !== markerIdentity) {
                      throw new ForgeError(
                        'CONFLICT',
                        `Checkout marker at ${canonicalRoot} changed during removal.`,
                        409,
                      );
                    }
                  }
                }
                rmSync(canonicalRoot, {
                  recursive: true,
                  force: true,
                  maxRetries: 3,
                  retryDelay: 120,
                });
                lastErr = null;
                removed = true;
                break;
              } catch (err) {
                lastErr = err;
                const code = (err as NodeJS.ErrnoException)?.code;
                if (
                  code !== 'EBUSY' &&
                  code !== 'EPERM' &&
                  code !== 'ENOTEMPTY'
                ) {
                  throw err;
                }
                await new Promise(r => setTimeout(r, 150 * attempt));
              }
            }
            // On Windows, a lingering child/indexer handle can briefly return EPERM/EBUSY
            // on the root directory even after git worktree files are gone. Always finish
            // pruning git metadata and deleting the merged branch rather than aborting.
            if (lastErr && existsSync(canonicalRoot)) {
              const code = (lastErr as NodeJS.ErrnoException)?.code;
              if (
                process.platform !== 'win32' ||
                (code !== 'EPERM' && code !== 'EBUSY' && code !== 'ENOTEMPTY')
              ) {
                throw lastErr;
              }
              removed = false;
            }
          }

          const pruneRes = await this.runGit(input.repoPath, [
            'worktree',
            'prune',
          ]);

          let branchDeleted = false;
          const targetBranch = input.branchName || matched?.branch || undefined;
          if (input.deleteBranch && targetBranch) {
            const delRes = await this.runGit(input.repoPath, [
              'branch',
              '-D',
              targetBranch,
            ]);
            branchDeleted = delRes.exitCode === 0;
          }

          return {
            removed: removed || !existsSync(canonicalRoot),
            branchDeleted,
            pruned: pruneRes.exitCode === 0,
            markerIdentity,
          };
        },
      );
    } finally {
      this.pendingRemovalPaths.delete(pathKey);
      if (input.branchName)
        this.pendingRemovalBranches.delete(input.branchName);
    }
  }

  async probeDirectoryReadOnly(dirPath: string): Promise<ReadOnlyRepoProbe> {
    if (!existsSync(dirPath)) {
      return {
        isGitRepo: false,
        repoRoot: null,
        branch: null,
        headSha: null,
        isDirty: false,
      };
    }
    const prefix = await this.runGit(dirPath, ['rev-parse', '--show-prefix']);
    if (
      prefix.exitCode !== 0 ||
      (prefix.stdout.trim() &&
        (await this.runGit(dirPath, ['ls-files', '--error-unmatch', '--', '.']))
          .exitCode !== 0)
    ) {
      return {
        isGitRepo: false,
        repoRoot: null,
        branch: null,
        headSha: null,
        isDirty: false,
      };
    }
    const [topRes, branchRes, headRes, statusRes] = await Promise.all([
      this.runGit(dirPath, ['rev-parse', '--show-toplevel']),
      this.runGit(dirPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
      this.runGit(dirPath, ['rev-parse', '--verify', 'HEAD']),
      this.runGit(dirPath, ['status', '--porcelain']),
    ]);
    return {
      isGitRepo: true,
      repoRoot: topRes.exitCode === 0 ? topRes.stdout.trim() || null : null,
      branch: branchRes.exitCode === 0 ? branchRes.stdout.trim() || null : null,
      headSha: headRes.exitCode === 0 ? headRes.stdout.trim() || null : null,
      isDirty: statusRes.exitCode === 0 && statusRes.stdout.trim().length > 0,
    };
  }
}
