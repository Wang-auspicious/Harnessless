import {existsSync, readFileSync, statSync, unlinkSync} from 'node:fs';
import {dirname, isAbsolute, join, resolve} from 'node:path';

const READ_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'rev-list',
  'ls-files',
  'ls-tree',
  'cat-file',
  'symbolic-ref',
  'describe',
  'name-rev',
  'for-each-ref',
  'check-ignore',
  'blame',
  'grep',
]);

const WORKTREE_NEUTRAL_SUBCOMMANDS = new Set([
  'fetch',
  'push',
  'ls-remote',
  'merge-tree',
]);

const FLAGS_WITH_VALUE = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
  '--config-env',
]);

const TRANSIENT_GIT_LOCK_RE =
  /Unable to create ['"]?[^'"]*\.lock['"]?: File exists|Another git process seems to be running|cannot lock ref|index\.lock.*(?:File exists|Permission denied)/i;

export type GitCommandKind = 'read' | 'neutral' | 'mutating';

export const DEFAULT_STALE_LOCK_AGE_MS = 30_000;

function normalizePathKey(p: string): string {
  const abs = resolve(p).replace(/^\\\\\?\\/, '');
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

export function findGitSubcommand(args: readonly string[]): string {
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (token === '--') break;
    if (FLAGS_WITH_VALUE.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-')) continue;
    return token.toLowerCase();
  }
  return '';
}

export function classifyGitArgs(args: readonly string[]): GitCommandKind {
  const sub = findGitSubcommand(args);
  if (!sub || READ_SUBCOMMANDS.has(sub)) return 'read';
  if (WORKTREE_NEUTRAL_SUBCOMMANDS.has(sub)) return 'neutral';
  if (sub === 'branch') {
    const hasMutatingFlag = args.some(
      a =>
        a === '-d' ||
        a === '-D' ||
        a === '-m' ||
        a === '-M' ||
        a === '-f' ||
        a === '--delete' ||
        a === '--move',
    );
    if (
      !hasMutatingFlag &&
      args.some(a => a === '--list' || a === '-l' || a === '--show-current')
    ) {
      return 'read';
    }
  }
  if (sub === 'worktree' && args.includes('list')) {
    return 'read';
  }
  return 'mutating';
}

export function isTransientGitLockError(stderrOrStdout: string): boolean {
  return TRANSIENT_GIT_LOCK_RE.test(stderrOrStdout);
}

/** Resolves the real gitdir for both normal repos (`.git/` dir) and linked worktrees (`.git` file). */
export function resolveDotGitDir(worktreePath: string): string | null {
  const dotGit = join(resolve(worktreePath), '.git');
  if (!existsSync(dotGit)) return null;
  try {
    const st = statSync(dotGit);
    if (st.isDirectory()) return dotGit;
    if (st.isFile()) {
      const raw = readFileSync(dotGit, 'utf8');
      const match = /^gitdir:\s*(.+)$/im.exec(raw);
      if (!match?.[1]) return null;
      const target = match[1].trim();
      return isAbsolute(target)
        ? resolve(target)
        : resolve(dirname(dotGit), target);
    }
  } catch {
    return null;
  }
  return null;
}

const activeMutations = new Set<{
  readonly pathKey: string;
  readonly gitDirKey: string | null;
  readonly startedAt: number;
}>();

export function trackGitWorktreeMutation(
  cwd: string,
  args: readonly string[],
): () => void {
  if (classifyGitArgs(args) !== 'mutating') {
    return () => {};
  }
  const gitDir = resolveDotGitDir(cwd);
  const entry = {
    pathKey: normalizePathKey(cwd),
    gitDirKey: gitDir ? normalizePathKey(gitDir) : null,
    startedAt: Date.now(),
  };
  activeMutations.add(entry);
  return () => {
    activeMutations.delete(entry);
  };
}

export function isGitWorktreeMutationInFlight(worktreePath: string): boolean {
  if (activeMutations.size === 0) return false;
  const targetKey = normalizePathKey(worktreePath);
  const gitDir = resolveDotGitDir(worktreePath);
  const targetGitKey = gitDir ? normalizePathKey(gitDir) : null;
  for (const entry of activeMutations) {
    if (entry.pathKey === targetKey) return true;
    if (targetGitKey && entry.gitDirKey === targetGitKey) return true;
  }
  return false;
}

export interface StaleLockPruneResult {
  readonly removed: boolean;
  readonly lockPath: string | null;
  readonly ageMs: number | null;
  readonly reason: string;
}

export function pruneStaleIndexLock(
  worktreePath: string,
  options: {readonly staleThresholdMs?: number; readonly nowMs?: number} = {},
): StaleLockPruneResult {
  const gitDir = resolveDotGitDir(worktreePath);
  if (!gitDir) {
    return {
      removed: false,
      lockPath: null,
      ageMs: null,
      reason: 'Not a git repository or worktree',
    };
  }
  const lockPath = join(gitDir, 'index.lock');
  if (!existsSync(lockPath)) {
    return {
      removed: false,
      lockPath,
      ageMs: null,
      reason: 'No index.lock present',
    };
  }
  if (isGitWorktreeMutationInFlight(worktreePath)) {
    return {
      removed: false,
      lockPath,
      ageMs: null,
      reason: 'Active git mutation is in flight for this worktree',
    };
  }
  const staleThresholdMs = Math.max(
    1_000,
    options.staleThresholdMs ?? DEFAULT_STALE_LOCK_AGE_MS,
  );
  try {
    const st = statSync(lockPath);
    const now = options.nowMs ?? Date.now();
    const ageMs = Math.max(0, now - st.mtimeMs);
    if (ageMs < staleThresholdMs) {
      return {
        removed: false,
        lockPath,
        ageMs,
        reason: `index.lock is fresh (${ageMs}ms < ${staleThresholdMs}ms); refusing to remove`,
      };
    }
    unlinkSync(lockPath);
    return {
      removed: true,
      lockPath,
      ageMs,
      reason: `Removed stale index.lock (${ageMs}ms old)`,
    };
  } catch (error) {
    return {
      removed: false,
      lockPath,
      ageMs: null,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}
