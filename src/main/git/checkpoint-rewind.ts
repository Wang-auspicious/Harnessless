import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ForgeError} from '../../shared/errors.ts';

const execFileAsync = promisify(execFile);

async function gitC(
  repoPath: string,
  args: readonly string[],
): Promise<string> {
  const {stdout} = await execFileAsync('git', ['-C', repoPath, ...args], {
    timeout: 15_000,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout.trim();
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
  const cleanPaths = input.filePaths
    .map(p => p.replace(/\\/g, '/').replace(/^\/+/, '').trim())
    .filter(p => Boolean(p) && !p.includes('..'));
  if (cleanPaths.length === 0) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'At least one scoped file path is required.',
    );
  }
  await gitC(input.repoPath, [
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
