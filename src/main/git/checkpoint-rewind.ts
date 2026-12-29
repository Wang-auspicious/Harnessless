import {execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, isAbsolute, join, relative, resolve} from 'node:path';
import {promisify} from 'node:util';
import {ForgeError} from '../../shared/errors.ts';
import {sameWorkspacePath} from '../persistence/workspace-path.ts';
import {resolveCustomSpecRoot} from '../spec-workflow/brownfield-onboarder.ts';
import {detectGitRepository} from '../spec-workflow/spec-history-snapshot.ts';

const execFileAsync = promisify(execFile);

const SNAPSHOT_IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  'build',
  '.cache',
  '.turbo',
  '.venv',
  '__pycache__',
  '.harnessless-checkpoints',
]);

async function gitC(
  repoPath: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  return (await gitCRaw(repoPath, args, env)).trim();
}

async function gitCRaw(
  repoPath: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const {stdout} = await execFileAsync(
    'git',
    ['-C', repoPath, '--git-dir=.git', '-c', 'core.quotepath=false', ...args],
    {
      timeout: 20_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      env: env ?? process.env,
    },
  );
  return stdout;
}

export interface SingleTaskRestoreResult {
  readonly targetSha: string;
  readonly restoredFiles: readonly string[];
}

/**
 * Restores ONLY the failed task's fileScope without disturbing sibling parallel tasks.
 */
export async function restoreSingleTaskFileScope(input: {
  readonly repoPath: string;
  readonly targetSha: string;
  readonly filePaths: readonly string[];
}): Promise<SingleTaskRestoreResult> {
  const cleanPaths = sanitizeRelativePaths(input.filePaths);
  if (cleanPaths.length === 0) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'At least one scoped file path is required.',
    );
  }
  await assertWorktreeRoot(input.repoPath);
  await gitC(input.repoPath, [
    '--literal-pathspecs',
    'checkout',
    input.targetSha,
    '--',
    ...cleanPaths,
  ]);
  return {
    targetSha: input.targetSha,
    restoredFiles: cleanPaths,
  };
}

export interface PhaseBarrierRewindResult {
  readonly backupRef: string;
  readonly previousHeadSha: string;
  readonly rewoundToSha: string;
}

/**
 * Phase-barrier rewind: writes refs/harnessless-backup/<ts> BEFORE resetting to targetSha.
 */
export async function rewindPhaseBarrierCheckpoint(input: {
  readonly repoPath: string;
  readonly targetSha: string;
}): Promise<PhaseBarrierRewindResult> {
  await assertWorktreeRoot(input.repoPath);
  const prevHead = await gitC(input.repoPath, ['rev-parse', 'HEAD']);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupRef = `refs/harnessless-backup/${stamp}`;
  await gitC(input.repoPath, ['update-ref', backupRef, prevHead]);
  await gitC(input.repoPath, ['reset', '--hard', input.targetSha]);
  const currentHead = await gitC(input.repoPath, ['rev-parse', 'HEAD']);
  return {
    backupRef,
    previousHeadSha: prevHead,
    rewoundToSha: currentHead,
  };
}

export type ExecutionCheckpointMode = 'git' | 'snapshot';
export type ExecutionCheckpointKind = 'task' | 'phase_barrier';

export interface ExecutionCheckpointRecord {
  readonly checkpointId: string;
  readonly label: string;
  readonly kind: ExecutionCheckpointKind;
  readonly taskId?: string;
  readonly changeId?: string;
  readonly createdAt: string;
  readonly repoPath: string;
  readonly mode: ExecutionCheckpointMode;
  readonly gitSha?: string;
  readonly gitRef?: string;
  readonly snapshotDir?: string;
  readonly trackedFiles: readonly string[];
  readonly openSpecFiles: readonly string[];
}

export interface ExecutionCheckpointStoreOptions {
  readonly repoPath: string;
  readonly metadataPath?: string;
  readonly snapshotRoot?: string;
}

export interface CaptureExecutionCheckpointInput extends ExecutionCheckpointStoreOptions {
  readonly checkpointId: string;
  readonly label?: string;
  readonly kind?: ExecutionCheckpointKind;
  readonly taskId?: string;
  readonly changeId?: string;
}

export interface RewindExecutionCheckpointInput extends ExecutionCheckpointStoreOptions {
  readonly checkpointId: string;
  readonly targetSha?: string;
  readonly filePaths?: readonly string[];
}

export interface ExecutionCheckpointRewindResult {
  readonly checkpointId: string;
  readonly backupRef: string;
  readonly restoredSha: string | null;
  readonly restoredFiles: readonly string[];
  readonly removedFiles: readonly string[];
  readonly openSpecRestored: boolean;
  readonly rewoundAt: string;
}

interface CheckpointMetadataFile {
  readonly version: 1;
  readonly records: readonly ExecutionCheckpointRecord[];
}

function toPosixPath(value: string): string {
  return value.replace(/\\/g, '/');
}

function normalizePathForCompare(value: string): string {
  const resolved = resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sanitizeRefSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/\.\.+/g, '-')
    .replace(/^[./-]+|[./-]+$/g, '');
  return cleaned || `cp-${Date.now()}`;
}

function sanitizeRelativePaths(paths: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const raw of paths) {
    const clean = toPosixPath(raw).replace(/^\/+/, '').trim();
    if (!clean) continue;
    const segments = clean.split('/');
    if (segments.some(seg => seg === '..' || seg === '.')) continue;
    unique.add(clean);
  }
  return [...unique];
}

function checkpointGitDirectory(repoPath: string) {
  const {gitDir, commonDir} = detectGitRepository(repoPath);
  if (!gitDir || !commonDir) return;
  const linked = !sameWorkspacePath(gitDir, commonDir);
  if (linked) {
    const backLink = join(gitDir, 'gitdir');
    if (
      !existsSync(backLink) ||
      !sameWorkspacePath(
        resolve(gitDir, readFileSync(backLink, 'utf8').trim()),
        join(repoPath, '.git'),
      )
    )
      return;
  }
  return {gitDir, linked};
}

async function assertWorktreeRoot(repoPath: string) {
  const git = repoPath.trim() && checkpointGitDirectory(repoPath);
  if (
    !git ||
    !sameWorkspacePath(
      repoPath,
      await gitC(repoPath, ['rev-parse', '--show-toplevel']),
    )
  )
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Git checkpoint operations require the selected worktree root.',
    );
  return git;
}

function resolveExternalSnapshotBase(
  repoPath: string,
  snapshotRoot?: string,
): string {
  if (snapshotRoot) return resolve(snapshotRoot);
  const hash = createHash('sha256')
    .update(normalizePathForCompare(repoPath), 'utf8')
    .digest('hex')
    .slice(0, 16);
  return join(tmpdir(), 'harnessless-checkpoints', hash);
}

function resolveMetadataPath(options: ExecutionCheckpointStoreOptions): string {
  if (options.metadataPath) return resolve(options.metadataPath);
  const absRepo = resolve(options.repoPath);
  const gitDir = checkpointGitDirectory(absRepo)?.gitDir;
  if (gitDir) {
    return join(gitDir, 'harnessless', 'checkpoints.json');
  }
  const base = resolveExternalSnapshotBase(absRepo, options.snapshotRoot);
  return join(base, 'checkpoints.json');
}

function relativeInsideRepo(
  repoPath: string,
  targetPath?: string,
): string | null {
  if (!targetPath) return null;
  const rel = relative(resolve(repoPath), resolve(targetPath));
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return toPosixPath(rel).replace(/\/+$/, '');
}

function isOpenSpecPath(relPosix: string, specRoot: string): boolean {
  const norm = relPosix.toLowerCase();
  const rootPrefix = `${specRoot.toLowerCase()}/changes/`;
  return (
    norm.startsWith(rootPrefix) ||
    norm.startsWith('docs/changes/') ||
    norm.startsWith('openspec/changes/')
  );
}

function readCheckpointMetadata(
  metadataPath: string,
): ExecutionCheckpointRecord[] {
  if (!existsSync(metadataPath)) return [];
  try {
    const raw = readFileSync(metadataPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<CheckpointMetadataFile>;
    if (Array.isArray(parsed.records)) {
      return [...parsed.records];
    }
  } catch {
    // Ignore corrupt metadata file and start fresh.
  }
  return [];
}

function writeCheckpointMetadata(
  metadataPath: string,
  records: readonly ExecutionCheckpointRecord[],
): void {
  mkdirSync(dirname(metadataPath), {recursive: true});
  const payload: CheckpointMetadataFile = {version: 1, records};
  writeFileSync(metadataPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
}

function makeGitEnv(tempIndexPath: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_INDEX_FILE: tempIndexPath,
    GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || 'Harnessless Checkpoint',
    GIT_AUTHOR_EMAIL:
      process.env.GIT_AUTHOR_EMAIL || 'checkpoint@harnessless.local',
    GIT_COMMITTER_NAME:
      process.env.GIT_COMMITTER_NAME || 'Harnessless Checkpoint',
    GIT_COMMITTER_EMAIL:
      process.env.GIT_COMMITTER_EMAIL || 'checkpoint@harnessless.local',
  };
}

function parseNullTerminatedPaths(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split('\0')
    .map(p => toPosixPath(p))
    .filter(Boolean);
}

async function snapshotGitWorkingTreeToCommit(input: {
  readonly repoPath: string;
  readonly message: string;
  readonly excludeRelPaths: readonly string[];
}): Promise<{
  readonly commitSha: string;
  readonly files: readonly string[];
}> {
  const tempIndexPath = join(
    tmpdir(),
    `harnessless-git-idx-${process.pid}-${randomUUID()}`,
  );
  const env = makeGitEnv(tempIndexPath);
  try {
    const addArgs = ['-c', 'core.autocrlf=false', 'add', '-A', '--', '.'];
    for (const excl of input.excludeRelPaths) {
      if (excl) addArgs.push(`:(exclude)${excl}`);
    }
    await gitC(input.repoPath, addArgs, env);
    const treeSha = await gitC(input.repoPath, ['write-tree'], env);
    const lsRaw = await gitCRaw(input.repoPath, ['ls-files', '-z'], env);
    const files = parseNullTerminatedPaths(lsRaw).sort();

    let parentSha: string | null = null;
    try {
      parentSha = await gitC(input.repoPath, ['rev-parse', '--verify', 'HEAD']);
    } catch {
      parentSha = null;
    }

    const commitArgs = parentSha
      ? ['commit-tree', treeSha, '-p', parentSha, '-m', input.message]
      : ['commit-tree', treeSha, '-m', input.message];
    const commitSha = await gitC(input.repoPath, commitArgs, env);
    return {commitSha, files};
  } finally {
    rmSync(tempIndexPath, {force: true});
  }
}

function pruneEmptyParentDirs(repoPath: string, removedRelPath: string): void {
  const absRepo = normalizePathForCompare(repoPath);
  let dir = dirname(join(repoPath, ...removedRelPath.split('/')));
  while (normalizePathForCompare(dir) !== absRepo) {
    if (!existsSync(dir)) break;
    try {
      const remaining = readdirSync(dir);
      if (remaining.length > 0) break;
      rmSync(dir, {recursive: false, force: true});
      dir = dirname(dir);
    } catch {
      break;
    }
  }
}

function collectNonGitWorkspaceFiles(
  repoPath: string,
  excludeRelPaths: readonly string[],
): string[] {
  const absRepo = resolve(repoPath);
  const excludePrefixes = excludeRelPaths
    .filter(Boolean)
    .map(p => (process.platform === 'win32' ? p.toLowerCase() : p));
  const files: string[] = [];

  const isExcluded = (relPosix: string): boolean => {
    const key =
      process.platform === 'win32' ? relPosix.toLowerCase() : relPosix;
    return excludePrefixes.some(
      prefix => key === prefix || key.startsWith(`${prefix}/`),
    );
  };

  const stack: string[] = [absRepo];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = join(dir, entry.name);
      const relPosix = toPosixPath(relative(absRepo, fullPath));
      if (isExcluded(relPosix)) continue;
      if (entry.isDirectory()) {
        if (SNAPSHOT_IGNORED_DIRS.has(entry.name)) continue;
        stack.push(fullPath);
      } else if (entry.isFile()) {
        files.push(relPosix);
      }
    }
  }
  return files.sort();
}

function copyFilesIntoDir(
  sourceRoot: string,
  targetRoot: string,
  relFiles: readonly string[],
): void {
  mkdirSync(targetRoot, {recursive: true});
  for (const rel of relFiles) {
    const src = join(sourceRoot, ...rel.split('/'));
    const dst = join(targetRoot, ...rel.split('/'));
    mkdirSync(dirname(dst), {recursive: true});
    copyFileSync(src, dst);
  }
}

function normalizeStoreOptions(
  input: string | ExecutionCheckpointStoreOptions,
): ExecutionCheckpointStoreOptions {
  return typeof input === 'string' ? {repoPath: input} : input;
}

export function listExecutionCheckpoints(
  input: string | ExecutionCheckpointStoreOptions,
): readonly ExecutionCheckpointRecord[] {
  const options = normalizeStoreOptions(input);
  const metadataPath = resolveMetadataPath(options);
  return readCheckpointMetadata(metadataPath);
}

export function getExecutionCheckpoint(
  input:
    | (ExecutionCheckpointStoreOptions & {readonly checkpointId: string})
    | string,
  checkpointId?: string,
): ExecutionCheckpointRecord | null {
  const options =
    typeof input === 'string'
      ? {repoPath: input, checkpointId: checkpointId ?? ''}
      : input;
  if (!options.checkpointId.trim()) return null;
  const records = listExecutionCheckpoints(options);
  return records.find(r => r.checkpointId === options.checkpointId) ?? null;
}

/**
 * Captures a real rewindable execution checkpoint for either a Git repository
 * (isolated GIT_INDEX_FILE -> tree/commit -> refs/harnessless-checkpoints/<id>,
 * zero pollution to branch history or git status) or a plain non-Git directory.
 */
export async function captureExecutionCheckpoint(
  input: CaptureExecutionCheckpointInput,
): Promise<ExecutionCheckpointRecord> {
  if (!input.repoPath.trim())
    throw new ForgeError('VALIDATION_ERROR', 'A workspace path is required.');
  const repoPath = resolve(input.repoPath);
  const checkpointId = input.checkpointId.trim();
  if (!checkpointId) {
    throw new ForgeError('VALIDATION_ERROR', 'checkpointId is required.');
  }
  if (!existsSync(repoPath)) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Workspace path does not exist: ${repoPath}`,
    );
  }

  const metadataPath = resolveMetadataPath(input);
  const specRoot = resolveCustomSpecRoot(repoPath);
  const excludeRelPaths = [
    relativeInsideRepo(repoPath, metadataPath),
    relativeInsideRepo(repoPath, input.snapshotRoot),
  ].filter((p): p is string => Boolean(p));

  const createdAt = new Date().toISOString();
  const safeId = sanitizeRefSegment(checkpointId);
  const label = input.label?.trim() || checkpointId;
  const kind: ExecutionCheckpointKind = input.kind ?? 'task';

  let record: ExecutionCheckpointRecord;
  if (existsSync(join(repoPath, '.git'))) {
    const {linked} = await assertWorktreeRoot(repoPath);
    const {commitSha, files} = await snapshotGitWorkingTreeToCommit({
      repoPath,
      message: `harnessless checkpoint ${checkpointId}: ${label}`,
      excludeRelPaths,
    });
    const gitRef = `${linked ? 'refs/worktree' : 'refs'}/harnessless-checkpoints/${safeId}`;
    await gitC(repoPath, ['update-ref', gitRef, commitSha]);
    record = {
      checkpointId,
      label,
      kind,
      ...(input.taskId ? {taskId: input.taskId} : {}),
      ...(input.changeId ? {changeId: input.changeId} : {}),
      createdAt,
      repoPath,
      mode: 'git',
      gitSha: commitSha,
      gitRef,
      trackedFiles: files,
      openSpecFiles: files.filter(f => isOpenSpecPath(f, specRoot)),
    };
  } else {
    const base = resolveExternalSnapshotBase(repoPath, input.snapshotRoot);
    const snapshotDir = join(base, 'snapshots', `${safeId}-${Date.now()}`);
    const files = collectNonGitWorkspaceFiles(repoPath, excludeRelPaths);
    copyFilesIntoDir(repoPath, snapshotDir, files);
    record = {
      checkpointId,
      label,
      kind,
      ...(input.taskId ? {taskId: input.taskId} : {}),
      ...(input.changeId ? {changeId: input.changeId} : {}),
      createdAt,
      repoPath,
      mode: 'snapshot',
      snapshotDir,
      trackedFiles: files,
      openSpecFiles: files.filter(f => isOpenSpecPath(f, specRoot)),
    };
  }

  const existing = readCheckpointMetadata(metadataPath).filter(
    r => r.checkpointId !== checkpointId,
  );
  existing.push(record);
  writeCheckpointMetadata(metadataPath, existing);
  return record;
}

/**
 * Rewinds a workspace to a captured checkpoint (or explicit Git SHA), first
 * writing a complete safety backup of the pre-rewind state. Restores code,
 * data artifacts, and OpenSpec `.md` files in lockstep without polluting main
 * branch commit history.
 */
export async function rewindExecutionCheckpoint(
  input: RewindExecutionCheckpointInput,
): Promise<ExecutionCheckpointRewindResult> {
  if (!input.repoPath.trim())
    throw new ForgeError('VALIDATION_ERROR', 'A workspace path is required.');
  const repoPath = resolve(input.repoPath);
  const checkpointId = input.checkpointId.trim();
  if (!checkpointId && !input.targetSha?.trim()) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'checkpointId or targetSha is required for checkpoint rewind.',
    );
  }
  if (!existsSync(repoPath)) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Workspace path does not exist: ${repoPath}`,
    );
  }

  const metadataPath = resolveMetadataPath(input);
  const specRoot = resolveCustomSpecRoot(repoPath);
  const excludeRelPaths = [
    relativeInsideRepo(repoPath, metadataPath),
    relativeInsideRepo(repoPath, input.snapshotRoot),
  ].filter((p): p is string => Boolean(p));

  const record = checkpointId
    ? getExecutionCheckpoint({
        repoPath,
        checkpointId,
        metadataPath: input.metadataPath,
        snapshotRoot: input.snapshotRoot,
      })
    : null;

  const scopedPaths = input.filePaths
    ? sanitizeRelativePaths(input.filePaths)
    : null;
  if (input.filePaths && scopedPaths && scopedPaths.length === 0) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'At least one valid relative file path is required when filePaths is specified.',
    );
  }

  const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 6)}`;
  if (record && !sameWorkspacePath(record.repoPath, repoPath))
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Checkpoint belongs to a different workspace.',
    );
  const useGit = record
    ? record.mode === 'git'
    : !!input.targetSha?.trim() || existsSync(join(repoPath, '.git'));

  if (useGit) {
    await assertWorktreeRoot(repoPath);
    const targetRef =
      record?.gitSha || record?.gitRef || input.targetSha?.trim() || '';
    if (!targetRef) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Checkpoint "${checkpointId}" was not found and no targetSha was provided.`,
      );
    }

    let resolvedTargetSha: string;
    try {
      resolvedTargetSha = await gitC(repoPath, [
        'rev-parse',
        '--verify',
        `${targetRef}^{commit}`,
      ]);
    } catch {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Target checkpoint ref or commit does not exist: ${targetRef}`,
      );
    }

    // 1. Capture complete pre-rewind working tree into a safety backup ref.
    const backupSnap = await snapshotGitWorkingTreeToCommit({
      repoPath,
      message: `harnessless pre-rewind safety backup before ${checkpointId || targetRef}`,
      excludeRelPaths,
    });
    const backupRef = `refs/harnessless-backup/${stamp}`;
    await gitC(repoPath, ['update-ref', backupRef, backupSnap.commitSha]);

    // 2. Compare target checkpoint tree files against current working tree files.
    const targetLsRaw = await gitCRaw(repoPath, [
      'ls-tree',
      '-r',
      '--name-only',
      '-z',
      resolvedTargetSha,
    ]);
    const targetFiles = parseNullTerminatedPaths(targetLsRaw).sort();
    const targetSet = new Set(targetFiles);
    const scopeSet = scopedPaths ? new Set(scopedPaths) : null;

    const removedFiles: string[] = [];
    for (const currentRel of backupSnap.files) {
      if (scopeSet && !scopeSet.has(currentRel)) continue;
      if (!targetSet.has(currentRel)) {
        const fullPath = join(repoPath, ...currentRel.split('/'));
        if (existsSync(fullPath)) {
          rmSync(fullPath, {force: true});
          pruneEmptyParentDirs(repoPath, currentRel);
        }
        removedFiles.push(currentRel);
      }
    }

    const filesToRestore = scopeSet
      ? targetFiles.filter(f => scopeSet.has(f))
      : targetFiles;

    if (filesToRestore.length > 0) {
      const restoreIndexPath = join(
        tmpdir(),
        `harnessless-git-restore-${process.pid}-${randomUUID()}`,
      );
      const restoreEnv = makeGitEnv(restoreIndexPath);
      try {
        await gitC(repoPath, ['read-tree', resolvedTargetSha], restoreEnv);
        if (scopeSet) {
          await gitC(
            repoPath,
            [
              '-c',
              'core.autocrlf=false',
              'checkout-index',
              '-f',
              '--',
              ...filesToRestore,
            ],
            restoreEnv,
          );
        } else {
          await gitC(
            repoPath,
            ['-c', 'core.autocrlf=false', 'checkout-index', '-a', '-f'],
            restoreEnv,
          );
        }
      } finally {
        rmSync(restoreIndexPath, {force: true});
      }
    }

    const openSpecRestored = [...filesToRestore, ...removedFiles].some(f =>
      isOpenSpecPath(f, specRoot),
    );
    return {
      checkpointId: checkpointId || resolvedTargetSha,
      backupRef,
      restoredSha: resolvedTargetSha,
      restoredFiles: filesToRestore,
      removedFiles,
      openSpecRestored,
      rewoundAt: new Date().toISOString(),
    };
  }

  // Non-Git directory snapshot rewind
  if (!record || !record.snapshotDir || !existsSync(record.snapshotDir)) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Snapshot checkpoint "${checkpointId}" was not found for workspace ${repoPath}.`,
    );
  }

  const base = resolveExternalSnapshotBase(repoPath, input.snapshotRoot);
  const backupDir = join(base, 'backups', stamp);
  const currentFiles = collectNonGitWorkspaceFiles(repoPath, excludeRelPaths);
  copyFilesIntoDir(repoPath, backupDir, currentFiles);
  const backupRef = `snapshot-backup/${stamp}`;

  const targetFiles = [...record.trackedFiles].sort();
  const targetSet = new Set(targetFiles);
  const scopeSet = scopedPaths ? new Set(scopedPaths) : null;

  const removedFiles: string[] = [];
  for (const currentRel of currentFiles) {
    if (scopeSet && !scopeSet.has(currentRel)) continue;
    if (!targetSet.has(currentRel)) {
      const fullPath = join(repoPath, ...currentRel.split('/'));
      if (existsSync(fullPath)) {
        rmSync(fullPath, {force: true});
        pruneEmptyParentDirs(repoPath, currentRel);
      }
      removedFiles.push(currentRel);
    }
  }

  const filesToRestore = scopeSet
    ? targetFiles.filter(f => scopeSet.has(f))
    : targetFiles;
  copyFilesIntoDir(record.snapshotDir, repoPath, filesToRestore);

  const openSpecRestored = [...filesToRestore, ...removedFiles].some(f =>
    isOpenSpecPath(f, specRoot),
  );
  return {
    checkpointId: record.checkpointId,
    backupRef,
    restoredSha: null,
    restoredFiles: filesToRestore,
    removedFiles,
    openSpecRestored,
    rewoundAt: new Date().toISOString(),
  };
}
