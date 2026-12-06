import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {promisify} from 'node:util';
import type {
  ThreadPullRequestMeta,
  ThreadPullRequestState,
} from '../../shared/swarm-types.ts';

const execFileAsync = promisify(execFile);

interface PrCacheEntry {
  readonly meta: ThreadPullRequestMeta | null;
  readonly expiresAt: number;
}

const PR_CACHE_TTL_MS = 30_000;
const prCache = new Map<string, PrCacheEntry>();

export function parsePullRequestMeta(
  rawJson: string,
  branch?: string,
): ThreadPullRequestMeta | null {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const number =
      typeof parsed.number === 'number' ? parsed.number : Number(parsed.number);
    const url = typeof parsed.url === 'string' ? parsed.url.trim() : '';
    if (!Number.isFinite(number) || number <= 0 || !url) return null;

    const rawState =
      typeof parsed.state === 'string' ? parsed.state.trim().toUpperCase() : '';
    const isDraft = Boolean(parsed.isDraft);
    const hasQueue =
      parsed.mergeQueueEntry !== null &&
      parsed.mergeQueueEntry !== undefined &&
      typeof parsed.mergeQueueEntry === 'object';

    let state: ThreadPullRequestState = 'open';
    if (rawState === 'MERGED') {
      state = 'merged';
    } else if (rawState === 'CLOSED') {
      state = 'closed';
    } else if (hasQueue) {
      state = 'queued';
    } else if (isDraft) {
      state = 'draft';
    } else {
      state = 'open';
    }

    return {
      number,
      state,
      url,
      ...(typeof parsed.title === 'string' && parsed.title.trim()
        ? {title: parsed.title.trim()}
        : {}),
      ...(branch ? {branch} : {}),
    };
  } catch {
    return null;
  }
}

export async function detectWorktreePullRequest(
  worktreePath: string | null | undefined,
  knownBranch?: string | null,
  forceRefresh = false,
): Promise<ThreadPullRequestMeta | null> {
  const cwd = worktreePath?.trim();
  if (!cwd || !existsSync(cwd)) return null;

  const cacheKey = `${cwd}::${knownBranch ?? ''}`;
  const now = Date.now();
  const cached = prCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return cached.meta;
  }

  let branch = knownBranch?.trim() || '';
  if (!branch) {
    try {
      const {stdout} = await execFileAsync(
        'git',
        ['rev-parse', '--abbrev-ref', 'HEAD'],
        {cwd, timeout: 2500, windowsHide: true},
      );
      branch = stdout.trim();
    } catch {
      prCache.set(cacheKey, {meta: null, expiresAt: now + PR_CACHE_TTL_MS});
      return null;
    }
  }

  if (
    !branch ||
    branch === 'HEAD' ||
    branch === 'main' ||
    branch === 'master'
  ) {
    prCache.set(cacheKey, {meta: null, expiresAt: now + PR_CACHE_TTL_MS});
    return null;
  }

  try {
    const {stdout} = await execFileAsync(
      'gh',
      [
        'pr',
        'view',
        branch,
        '--json',
        'number,state,isDraft,mergeQueueEntry,url,title',
      ],
      {cwd, timeout: 4000, windowsHide: true},
    );
    const meta = parsePullRequestMeta(stdout, branch);
    prCache.set(cacheKey, {meta, expiresAt: now + PR_CACHE_TTL_MS});
    return meta;
  } catch {
    prCache.set(cacheKey, {meta: null, expiresAt: now + PR_CACHE_TTL_MS});
    return null;
  }
}

export function getCachedWorktreePullRequest(
  worktreePath: string | null | undefined,
  knownBranch?: string | null,
): ThreadPullRequestMeta | null | undefined {
  const cwd = worktreePath?.trim();
  if (!cwd) return undefined;
  const cacheKey = `${cwd}::${knownBranch ?? ''}`;
  const cached = prCache.get(cacheKey);
  if (!cached || cached.expiresAt <= Date.now()) return undefined;
  return cached.meta;
}
