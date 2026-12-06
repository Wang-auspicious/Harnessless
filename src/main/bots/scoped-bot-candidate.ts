import {createHash} from 'node:crypto';
import {isAbsolute, relative} from 'node:path';
import {sha256Text} from '../core/canonical-json.ts';
import type {ISandboxProcessRunner} from '../verification/sandbox/contracts.ts';
import {worktreeBranchName} from '../git/git-worktree.ts';
import {ForgeError} from '../../shared/errors.ts';
import type {BotCandidateReviewPage} from '../../shared/swarm-types.ts';

export interface ScopedCandidateThreadMeta {
  readonly threadId: string;
  readonly sessionId: string;
  readonly sourcePostId?: string;
  readonly rootPostId: string;
  readonly status: 'done' | 'failed' | 'running' | 'queued';
  readonly fileScope: readonly string[];
}
import type {RepositoryEntry} from '../../shared/types.ts';
import type {VerifiedEngineeringEdit} from '../../shared/workspace-suite-types.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {
  EMPTY_REPO_SCAFFOLD_MAX_FILES,
  validFileScope,
} from './scoped-bot-edit.ts';
import {TaskGitCandidate} from '../git/task-git-candidate.ts';

const PAGE_SIZE = 24_000;
const GIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function unavailable(): ForgeError {
  return new ForgeError(
    'NOT_FOUND',
    'This thread has no verifiable candidate for the selected project',
    404,
  );
}

function samePaths(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    new Set(left).size === left.length &&
    left.every(path => right.includes(path))
  );
}

export async function readScopedBotCandidate(input: {
  readonly store: ForgeStore;
  readonly runner: ISandboxProcessRunner;
  readonly sessionId: string;
  readonly thread: ScopedCandidateThreadMeta | null;
  readonly requestedCommit?: string;
  readonly requestedFile?: string;
  readonly offset: number;
  readonly readPatch: (
    repo: RepositoryEntry,
    artifact: VerifiedEngineeringEdit,
  ) => Promise<string>;
}): Promise<BotCandidateReviewPage> {
  const {
    store,
    runner,
    sessionId,
    thread,
    requestedCommit,
    requestedFile,
    offset,
    readPatch,
  } = input;
  if (
    !thread ||
    thread.sessionId !== sessionId ||
    !thread.sourcePostId ||
    thread.status !== 'done' ||
    !/^(?:sw|wk|th)-[a-f0-9-]{6,}$/i.test(thread.threadId)
  )
    throw unavailable();
  const session = store.v4.getSessionOrThrow(sessionId);
  const repo = store.getRepository(session.repoId);
  const receipt = store.v4.getScopedEditReceipt(thread.threadId);
  if (
    !repo ||
    repo.hubId !== session.hubId ||
    !receipt ||
    receipt.sessionId !== sessionId ||
    receipt.repoId !== repo.id ||
    !isAbsolute(receipt.repositoryRoot) ||
    !isAbsolute(receipt.gitCommonDirectory) ||
    !GIT_SHA.test(receipt.baseCommit) ||
    !validFileScope(receipt.authorizedPaths, EMPTY_REPO_SCAFFOLD_MAX_FILES) ||
    !samePaths(thread.fileScope, receipt.authorizedPaths) ||
    !store.db
      .prepare(
        `SELECT human.id FROM v4_collab_posts human JOIN v4_collab_posts root
       ON root.channel_id = human.channel_id AND root.session_id = human.session_id
       WHERE human.id = ? AND human.session_id = ? AND human.author_kind = 'human' AND root.id = ?`,
      )
      .get(thread.sourcePostId, sessionId, thread.rootPostId)
  )
    throw unavailable();

  const files = receipt.edits.map(edit => edit.path);
  if (
    !validFileScope(files, EMPTY_REPO_SCAFFOLD_MAX_FILES) ||
    receipt.edits.some(
      edit =>
        !receipt.authorizedPaths.includes(edit.path) ||
        Buffer.byteLength(edit.content) > 128_000 ||
        edit.content.includes('\0') ||
        sha256Text(edit.content) !== edit.sha256,
    )
  )
    throw unavailable();
  const file = requestedFile ?? files[0]!;
  if (!files.includes(file)) throw unavailable();
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Invalid candidate diff offset',
      400,
    );
  }

  const git = new TaskGitCandidate(runner);
  const [repositoryRoot, workspaceRoot, commonDirectory] = await Promise.all([
    git.root(repo.localPath),
    git.root(session.workspacePath),
    git.commonDirectory(repo.localPath),
  ]).catch(() => {
    throw unavailable();
  });
  if (
    relative(repositoryRoot, workspaceRoot) ||
    relative(repositoryRoot, receipt.repositoryRoot) ||
    relative(commonDirectory, receipt.gitCommonDirectory)
  )
    throw unavailable();
  const runGit = (args: readonly string[]) =>
    runner.run({
      executable: 'git',
      args,
      cwd: repositoryRoot,
      timeoutMs: 10_000,
      extraEnv: {
        LC_ALL: 'C',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_NO_LAZY_FETCH: '1',
      },
    });
  const gitText = async (args: readonly string[]) => {
    const result = await runGit(args);
    if (result.exitCode !== 0 || result.timedOut) throw unavailable();
    return result.stdout;
  };
  const branch = worktreeBranchName(thread.threadId, thread.threadId);
  const saved = store.v4.getScopedEditArtifact(thread.threadId);
  const commitSha =
    saved?.commitSha ??
    (
      await gitText(['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])
    ).trim();
  if (
    !GIT_SHA.test(commitSha) ||
    commitSha.length !== receipt.baseCommit.length
  )
    throw unavailable();
  if (requestedCommit && requestedCommit !== commitSha) {
    throw new ForgeError(
      'CONFLICT',
      'The candidate differs from the pinned commit. Reopen the review.',
      409,
    );
  }
  const log = (await gitText(['rev-list', '--parents', '-n', '1', commitSha]))
    .trim()
    .split(' ');
  if (log.length !== 2 || log[0] !== commitSha || log[1] !== receipt.baseCommit)
    throw unavailable();
  const changedFiles = (
    await gitText([
      'diff-tree',
      '--no-commit-id',
      '--name-only',
      '--no-renames',
      '-r',
      '-z',
      commitSha,
    ])
  )
    .split('\0')
    .filter(Boolean);
  if (!samePaths(changedFiles, files)) throw unavailable();

  if (saved) {
    if (
      saved.branch !== branch ||
      !samePaths(saved.changedFiles, files) ||
      saved.verification.command !== receipt.verifyCommand ||
      (
        await gitText(['rev-parse', '--verify', `${commitSha}^{tree}`])
      ).trim() !== saved.treeSha
    )
      throw unavailable();
  } else {
    // Legacy records only qualify when the original branch still matches the saved proposal bytes.
    const format = (
      await gitText(['rev-parse', '--show-object-format'])
    ).trim();
    if (format !== 'sha1' && format !== 'sha256') throw unavailable();
    for (const edit of receipt.edits) {
      const expected = createHash(format)
        .update(`blob ${Buffer.byteLength(edit.content)}\0`)
        .update(edit.content)
        .digest('hex');
      const actual = (
        await gitText(['rev-parse', '--verify', `${commitSha}:${edit.path}`])
      ).trim();
      if (actual !== expected) throw unavailable();
    }
  }

  const head = (await gitText(['rev-parse', '--verify', 'HEAD'])).trim();
  const ancestry = await runGit([
    'merge-base',
    '--is-ancestor',
    commitSha,
    head,
  ]);
  if (ancestry.timedOut || ![0, 1].includes(ancestry.exitCode))
    throw unavailable();
  const patch = await readPatch(repo, {
    branch,
    commitSha,
    changedFiles: [file],
    verification: {command: receipt.verifyCommand, exitCode: 0, output: ''},
  });
  const isLowSurrogate = (index: number) => {
    const code = patch.charCodeAt(index);
    return code >= 0xdc00 && code <= 0xdfff;
  };
  if (offset > patch.length || isLowSurrogate(offset)) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Invalid candidate diff offset',
      400,
    );
  }
  let end = Math.min(offset + PAGE_SIZE, patch.length);
  if (isLowSurrogate(end)) end--;
  const current = store.getRepository(repo.id);
  return {
    threadId: thread.threadId,
    sourcePostId: thread.sourcePostId,
    commitSha,
    parentSha: receipt.baseCommit,
    branch,
    verificationCommand: receipt.verifyCommand,
    verificationCurrent:
      current?.verifyCommand.trim() === receipt.verifyCommand &&
      (current.verifyCommandRevision ?? 0) ===
        (receipt.verifyCommandRevision ?? 0),
    worktreeState:
      head === receipt.baseCommit
        ? 'at_base'
        : ancestry.exitCode === 0
          ? 'contains_candidate'
          : 'different_head',
    changedFiles,
    file,
    offset,
    nextOffset: end < patch.length ? end : null,
    totalLength: patch.length,
    patch: patch.slice(offset, end),
  };
}
