/**
 * Sandbox & Multi-Repo Git Worktree contracts shared between execution engines
 * and process/filesystem isolation implementations.
 */

export interface ProcessRunOptions {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly envAllowlist?: readonly string[];
  readonly inheritEnv?: readonly string[];
  readonly maxOutputChars?: number;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly stdinText?: string;
  readonly timeoutMs?: number;
  readonly blockedCommandPatterns?: readonly string[];
  readonly onStdoutLine?: (line: string) => void;
  readonly onStderrLine?: (line: string) => void;
  readonly signal?: AbortSignal;
}

export interface ProcessRunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly durationMs: number;
}

export interface ISandboxProcessRunner {
  resolveExecutable(command: string): string | null;
  run(options: ProcessRunOptions): Promise<ProcessRunResult>;
  runCommandString(
    commandLine: string,
    cwd: string,
    timeoutMs?: number,
    blockedPatterns?: readonly string[],
    signal?: AbortSignal,
    verification?: {readonly repositoryRoot: string},
  ): Promise<ProcessRunResult>;
}

export interface WorktreeHandle {
  readonly repoId: string;
  readonly changeCode: string;
  readonly worktreePath: string;
  readonly branchName: string;
  readonly baseCommitSha: string;
}

export interface CheckpointCommitResult {
  readonly commitSha: string;
  readonly gitTag: string;
  readonly changedFiles: readonly string[];
}

export interface RewindWorktreeResult {
  readonly restoredCommitSha: string;
  readonly rescueRef: string;
}

export interface WorktreeDiffSummary {
  readonly summary: string;
  readonly patch: string;
  readonly changedFiles: readonly string[];
  readonly linesAdded?: number;
  readonly linesDeleted?: number;
}

export interface RepoMergeReadinessResult {
  readonly clean: boolean;
  readonly conflictFiles: readonly string[];
  readonly diagnostic: string;
}

export interface RegisteredWorktreeEntry {
  readonly path: string;
  readonly head: string | null;
  readonly branch: string | null;
  readonly bare: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
}

export interface SafeWorktreeRemovalResult {
  readonly removed: boolean;
  readonly branchDeleted: boolean;
  readonly pruned: boolean;
  readonly markerIdentity: string | null;
}

export interface ReadOnlyRepoProbe {
  readonly isGitRepo: boolean;
  readonly repoRoot: string | null;
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly isDirty: boolean;
}

export interface IGitWorktreeManager {
  resolveInside(
    rootDir: string,
    candidatePath: string,
    opts?: {readonly allowDotGit?: boolean},
  ): string;
  ensureGitRepoInitialized(
    repoPath: string,
    defaultBranch?: string,
  ): Promise<string>;
  provisionWorktree(input: {
    readonly repoPath: string;
    readonly worktreesRoot: string;
    readonly repoId: string;
    readonly changeCode: string;
    readonly changeId?: string;
    readonly baseRef?: string;
    readonly checkout?:
      'draft' | 'full' | {readonly sources: readonly string[]};
  }): Promise<WorktreeHandle>;
  createCheckpoint(input: {
    readonly worktreePath: string;
    readonly changeCode: string;
    readonly nodeCode: string;
    readonly message: string;
  }): Promise<CheckpointCommitResult>;
  rewindToCheckpoint(input: {
    readonly worktreePath: string;
    readonly changeCode: string;
    readonly targetCommitSha: string;
  }): Promise<RewindWorktreeResult>;
  revertTaskScope(
    worktreePath: string,
    fileScope: readonly string[],
  ): Promise<void>;
  snapshotWorkingTree(worktreePath: string): Promise<readonly string[]>;
  revertFiles(worktreePath: string, files: readonly string[]): Promise<void>;
  diffSinceCommit(
    worktreePath: string,
    fromCommitSha: string,
  ): Promise<WorktreeDiffSummary>;
  checkMergeReadiness(
    repoPath: string,
    targetBranch: string,
    changeBranch: string,
  ): Promise<RepoMergeReadinessResult>;
  cleanupOrphanWorktrees(repoPath: string): Promise<readonly string[]>;
  listRegisteredWorktrees?(
    repoPath: string,
  ): Promise<readonly RegisteredWorktreeEntry[]>;
  removeWorktreeSafe?(input: {
    readonly repoPath: string;
    readonly worktreePath: string;
    readonly branchName?: string;
    readonly deleteBranch?: boolean;
    readonly force?: boolean;
    readonly allowUnregisteredEmpty?: boolean;
    readonly ignoreHolds?: boolean;
  }): Promise<SafeWorktreeRemovalResult>;
  probeDirectoryReadOnly?(dirPath: string): Promise<ReadOnlyRepoProbe>;
  isRemovalPending?(worktreePath: string, branchName?: string): boolean;
}
