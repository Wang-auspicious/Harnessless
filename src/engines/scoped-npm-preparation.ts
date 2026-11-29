import {createHash} from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';
import type {ISandboxProcessRunner} from '../sandbox/contracts.ts';

function metadata(path: string): Buffer | undefined {
  const info = lstatSync(path, {throwIfNoEntry: false});
  if (!info) return;
  if (!info.isFile()) throw new Error('npm metadata must be regular files');
  return readFileSync(path);
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function unlinkDependencies(modules: string, stagedModules: string): void {
  const link = lstatSync(modules, {throwIfNoEntry: false});
  if (
    !link?.isSymbolicLink() ||
    realpathSync(modules) !== realpathSync(stagedModules)
  ) {
    throw new Error('Verification replaced the temporary npm dependency link');
  }
  unlinkSync(modules);
}

export async function withOfflineNpmPreparation<T>(input: {
  readonly worktree: string;
  readonly runner: ISandboxProcessRunner;
  readonly timeoutMs: number;
  readonly record: (en: string, zh: string) => void;
  readonly verify: () => Promise<T>;
}): Promise<T> {
  const {worktree, runner, timeoutMs, record, verify} = input;
  const modules = join(worktree, 'node_modules');
  if (lstatSync(modules, {throwIfNoEntry: false})) {
    throw new Error('An existing node_modules directory cannot be replaced');
  }
  const manifest = metadata(join(worktree, 'package.json'));
  if (!manifest) throw new Error('package.json is missing');
  const shrinkwrap = metadata(join(worktree, 'npm-shrinkwrap.json'));
  const lock = shrinkwrap ?? metadata(join(worktree, 'package-lock.json'));
  const lockName = shrinkwrap ? 'npm-shrinkwrap.json' : 'package-lock.json';
  const args = [
    lock ? 'ci' : 'install',
    '--offline',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--workspaces=false',
    ...(!lock ? ['--package-lock=false'] : []),
  ];
  const command = `npm ${args.join(' ')}`;
  const manifests = `package.json SHA-256 ${digest(manifest)}; ${lock ? `${lockName} SHA-256 ${digest(lock)}` : 'no lock file / 无锁文件'}`;
  record(
    `Preparing dependencies from the local npm cache: ${command}. ${manifests}.`,
    `从本机 npm 缓存准备依赖：${command}。 ${manifests}。`,
  );
  const stage = mkdtempSync(join(dirname(worktree), '.npm-offline-'));
  const stagedModules = join(stage, 'node_modules');
  let attached = false;
  try {
    writeFileSync(join(stage, 'package.json'), manifest);
    if (lock) writeFileSync(join(stage, lockName), lock);
    const installation = await runner.run({
      executable: 'npm',
      args,
      cwd: stage,
      timeoutMs,
    });
    const outcome = `exit=${installation.exitCode}, timeout=${installation.timedOut}, durationMs=${installation.durationMs}`;
    record(
      `Offline dependency preparation finished (${outcome}).`,
      `离线依赖准备结束（${outcome}）。`,
    );
    if (installation.exitCode !== 0 || installation.timedOut) {
      throw new Error(
        (installation.stderr || installation.stdout).trim().slice(-1_200) ||
          outcome,
      );
    }
    mkdirSync(stagedModules, {recursive: true});
    symlinkSync(
      stagedModules,
      modules,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    attached = true;
    return await verify();
  } finally {
    try {
      if (attached) unlinkDependencies(modules, stagedModules);
    } finally {
      rmSync(stage, {recursive: true, force: true});
    }
  }
}
