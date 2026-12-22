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
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import type {ISandboxProcessRunner} from '../verification/sandbox/contracts.ts';
import {parseCommandChain} from '../verification/sandbox/command-chain.ts';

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

interface Preparation<T> {
  readonly worktree: string;
  readonly provisionedLock?: Buffer;
  readonly provisionedManifest?: (manifest: Buffer) => Buffer;
  readonly runner: ISandboxProcessRunner;
  readonly timeoutMs: number;
  readonly record: (en: string, zh: string) => void;
  readonly verify: () => Promise<T>;
  readonly signal?: AbortSignal;
}

export async function withOfflineNpmPreparation<T>(
  input: Preparation<T> & {readonly verifyCommand: string},
): Promise<T> {
  const root = realpathSync(input.worktree);
  const directories = new Set<string>();
  for (const {executable, args} of parseCommandChain(input.verifyCommand)) {
    if (executable.toLowerCase() !== 'npm') continue;
    let prefix = '.';
    for (let index = 0; index < args.length; index++) {
      const argument = args[index]!;
      if (argument === '--') break;
      if (argument === '--prefix') prefix = args[++index] ?? '';
      if (argument.startsWith('--prefix=')) prefix = argument.slice(9);
    }
    if (!prefix || isAbsolute(prefix))
      throw new Error('npm --prefix 须指向仓库内的相对目录');
    const directory = resolve(root, prefix);
    const offset = relative(root, realpathSync(directory));
    if (
      offset === '..' ||
      offset.startsWith(`..${sep}`) ||
      isAbsolute(offset) ||
      offset !== relative(root, directory)
    ) {
      throw new Error('npm --prefix 须指向仓库内的实际目录');
    }
    directories.add(directory);
  }
  if (!directories.size) directories.add(root);
  let run = input.verify;
  for (const directory of [...directories].reverse()) {
    const next = run;
    run = () => preparePackage(input, directory, next);
  }
  return run();
}

async function preparePackage<T>(
  input: Preparation<T>,
  directory: string,
  verify: () => Promise<T>,
): Promise<T> {
  const {worktree, runner, timeoutMs, record} = input;
  const modules = join(directory, 'node_modules');
  if (lstatSync(modules, {throwIfNoEntry: false})) {
    throw new Error('An existing node_modules directory cannot be replaced');
  }
  const manifest = metadata(join(directory, 'package.json'));
  if (!manifest) throw new Error('package.json is missing');
  const shrinkwrap = metadata(join(directory, 'npm-shrinkwrap.json'));
  const lock =
    shrinkwrap ??
    metadata(join(directory, 'package-lock.json')) ??
    input.provisionedLock;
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
  const packagePath = relative(worktree, join(directory, 'package.json'))
    .split(sep)
    .join('/');
  const manifests = `${packagePath} SHA-256 ${digest(manifest)}; ${lock ? `${lockName} SHA-256 ${digest(lock)}` : 'no lock file / 无锁文件'}`;
  record(
    `Preparing dependencies from the local npm cache: ${command}. ${manifests}.`,
    `从本机 npm 缓存准备依赖：${command}。 ${manifests}。`,
  );
  return withStagedNodeModules(
    directory,
    async stage => {
      const stagedManifest =
        lock && lock === input.provisionedLock && input.provisionedManifest
          ? input.provisionedManifest(manifest)
          : manifest;
      writeFileSync(join(stage, 'package.json'), stagedManifest);
      if (lock) writeFileSync(join(stage, lockName), lock);
      const installation = await runner.run({
        executable: 'npm',
        args,
        cwd: stage,
        timeoutMs,
        signal: input.signal,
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
    },
    verify,
    dirname(worktree),
  );
}

export async function withStagedNodeModules<T>(
  directory: string,
  prepare: (stage: string) => void | Promise<void>,
  verify: () => Promise<T>,
  parent = dirname(directory),
) {
  const modules = join(directory, 'node_modules');
  const stage = mkdtempSync(join(parent, '.npm-offline-'));
  const stagedModules = join(stage, 'node_modules');
  let attached = false;
  try {
    await prepare(stage);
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
