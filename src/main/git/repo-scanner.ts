import {isConfiguredVerifyCommand} from '../../shared/repository-verification.ts';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import {extname, join} from 'node:path';
import {
  analyzeScannedCodebase,
  type ScannedCommit,
  type ScannedRepoDescriptor,
  type ScannedRepoFile,
} from '../core/codebase-probe.ts';
import type {RepositoryEntry} from '../../shared/types.ts';
import type {CodebaseProbeReport} from '../../shared/runtime-domain-types.ts';
import type {ProjectVerificationConfig} from '../../shared/v4-types.ts';
import type {
  IGitWorktreeManager,
  ISandboxProcessRunner,
} from '../verification/sandbox/contracts.ts';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-renderer',
  'build',
  'out',
  '.next',
  'coverage',
  'target',
  '.harnessless',
  '.isolated',
  '__pycache__',
  '.venv',
]);

const SKIP_FILENAMES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'cargo.lock',
  'poetry.lock',
  'composer.lock',
]);

const BINARY_OR_ASSET_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.svg',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.node',
  '.sqlite',
  '.db',
  '.mp4',
  '.webm',
  '.mp3',
  '.pyc',
]);

const MAX_FILES_PER_REPO = 250;
const MAX_BYTES_PER_FILE = 65_536;

function readPackageScripts(path: string): Readonly<Record<string, unknown>> {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 128_000) return {};
    const pkg = JSON.parse(readFileSync(path, 'utf8')) as {
      scripts?: Record<string, unknown>;
    };
    return pkg.scripts ?? {};
  } catch {
    return {};
  }
}

function npmVerificationScript(
  scripts: Readonly<Record<string, unknown>>,
  order: readonly string[],
): string | undefined {
  return order.find(name => {
    const value = scripts[name];
    return (
      typeof value === 'string' &&
      isConfiguredVerifyCommand(value) &&
      (name !== 'test' || !value.includes('no test specified'))
    );
  });
}

const ROOT_NPM_CHECKS = [
  'verify',
  'verify:gates',
  'test',
  'typecheck',
  'build',
];

export function suggestRepositoryVerificationCommands(
  root: string,
): ProjectVerificationConfig['suggestions'] {
  const checks: Array<ProjectVerificationConfig['suggestions'][number]> = [];
  if (lstatSync(join(root, 'go.mod'), {throwIfNoEntry: false})?.isFile()) {
    checks.push({command: 'go test ./...', manifests: ['go.mod']});
  }
  if (lstatSync(join(root, 'Cargo.toml'), {throwIfNoEntry: false})?.isFile()) {
    checks.push({command: 'cargo test', manifests: ['Cargo.toml']});
  }
  const pytestManifest = ['pytest.ini', 'pyproject.toml'].find(file =>
    lstatSync(join(root, file), {throwIfNoEntry: false})?.isFile(),
  );
  if (pytestManifest)
    checks.push({command: 'pytest', manifests: [pytestManifest]});
  const rootScript = npmVerificationScript(
    readPackageScripts(join(root, 'package.json')),
    ROOT_NPM_CHECKS,
  );
  if (rootScript) {
    checks.push({
      command: rootScript === 'test' ? 'npm test' : `npm run ${rootScript}`,
      manifests: ['package.json'],
    });
  }
  for (const dir of ['web', 'frontend', 'client', 'ui', 'app']) {
    if (!lstatSync(join(root, dir), {throwIfNoEntry: false})?.isDirectory())
      continue;
    const script = npmVerificationScript(
      readPackageScripts(join(root, dir, 'package.json')),
      ['build', ...ROOT_NPM_CHECKS],
    );
    if (script) {
      checks.push({
        command: `npm --prefix ${dir} run ${script}`,
        manifests: [`${dir}/package.json`],
      });
    }
  }
  if (checks.length < 2) return checks;
  return [
    {
      command: checks.map(check => check.command).join(' && '),
      manifests: checks.flatMap(check => check.manifests),
    },
    ...checks,
  ];
}

export function detectRepoVerifyCommand(
  repoRoot: string,
  configured: string,
): string {
  const trimmed = configured.trim();
  if (isConfiguredVerifyCommand(trimmed)) {
    return trimmed;
  }

  const script = npmVerificationScript(
    readPackageScripts(join(repoRoot, 'package.json')),
    ROOT_NPM_CHECKS,
  );
  if (script) return script === 'test' ? 'npm test' : `npm run ${script}`;
  if (existsSync(join(repoRoot, 'go.mod'))) return 'go test ./...';
  if (existsSync(join(repoRoot, 'Cargo.toml'))) return 'cargo test';
  if (
    existsSync(join(repoRoot, 'pyproject.toml')) ||
    existsSync(join(repoRoot, 'pytest.ini'))
  ) {
    return 'pytest';
  }
  return trimmed || 'git status --short';
}

export function parseGitLogWithFiles(
  repoId: string,
  stdout: string,
): ScannedCommit[] {
  const commits: ScannedCommit[] = [];
  let current: {
    sha: string;
    subject: string;
    author: string;
    committedAt: string;
    files: string[];
  } | null = null;

  for (const rawLine of stdout.split('\0')) {
    const line = rawLine.replace(/^\r?\n/, '');
    if (!line) continue;
    if (line.startsWith('COMMIT\x1f')) {
      if (current) {
        commits.push({repoId, ...current});
      }
      const parts = line.split('\x1f');
      current = {
        sha: parts[1] ?? '',
        subject: parts[2] ?? '',
        author: parts[3] ?? '',
        committedAt: parts[4] ?? '',
        files: [],
      };
    } else if (current) {
      current.files.push(line);
    }
  }
  if (current) {
    commits.push({repoId, ...current});
  }
  return commits;
}

export async function readRecentGitCommits(
  runner: ISandboxProcessRunner,
  repoId: string,
  repoPath: string,
  sinceSha?: string,
  limit = 12,
): Promise<ScannedCommit[]> {
  if (!existsSync(join(repoPath, '.git'))) {
    return [];
  }
  const rangeArgs =
    sinceSha && /^[0-9a-f]{7,40}$/i.test(sinceSha)
      ? [`${sinceSha}..HEAD`, '-n', String(limit)]
      : ['-n', String(limit)];
  try {
    const res = await runner.run({
      executable: 'git',
      args: [
        'log',
        ...rangeArgs,
        '--pretty=format:COMMIT%x1f%H%x1f%s%x1f%an%x1f%aI',
        '--name-only',
        '-z',
      ],
      cwd: repoPath,
      extraEnv: {LC_ALL: 'C'},
      timeoutMs: 4000,
    });
    if (res.exitCode !== 0 && sinceSha) {
      const fallback = await runner.run({
        executable: 'git',
        args: [
          'log',
          '-n',
          String(limit),
          '--pretty=format:COMMIT%x1f%H%x1f%s%x1f%an%x1f%aI',
          '--name-only',
          '-z',
        ],
        cwd: repoPath,
        extraEnv: {LC_ALL: 'C'},
        timeoutMs: 4000,
      });
      return fallback.exitCode === 0
        ? parseGitLogWithFiles(repoId, fallback.stdout)
        : [];
    }
    return res.exitCode === 0 ? parseGitLogWithFiles(repoId, res.stdout) : [];
  } catch {
    return [];
  }
}

function collectFilesInRepo(
  worktrees: IGitWorktreeManager,
  repo: RepositoryEntry,
): ScannedRepoFile[] {
  if (!existsSync(repo.localPath)) {
    return [];
  }
  const collected: ScannedRepoFile[] = [];
  const queue: string[] = [''];

  while (queue.length > 0 && collected.length < MAX_FILES_PER_REPO) {
    const relDir = queue.shift()!;
    let absDir: string;
    try {
      absDir = relDir
        ? worktrees.resolveInside(repo.localPath, relDir)
        : worktrees.resolveInside(repo.localPath, '.');
    } catch {
      continue;
    }

    let entries;
    try {
      entries = readdirSync(absDir, {withFileTypes: true});
    } catch {
      continue;
    }

    for (const ent of entries) {
      if (collected.length >= MAX_FILES_PER_REPO) break;
      const name = ent.name;
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(name) || name.startsWith('.')) continue;
        queue.push(relDir ? `${relDir}/${name}` : name);
        continue;
      }
      if (!ent.isFile()) continue;
      const lower = name.toLowerCase();
      if (
        SKIP_FILENAMES.has(lower) ||
        BINARY_OR_ASSET_EXTS.has(extname(lower))
      ) {
        continue;
      }
      const relFile = relDir ? `${relDir}/${name}` : name;
      try {
        const absFile = worktrees.resolveInside(repo.localPath, relFile);
        const st = statSync(absFile);
        if (st.size > MAX_BYTES_PER_FILE || st.size === 0) continue;
        const buf = readFileSync(absFile);
        const probeEnd = Math.min(buf.length, 1024);
        let isBinary = false;
        for (let i = 0; i < probeEnd; i += 1) {
          if (buf[i] === 0) {
            isBinary = true;
            break;
          }
        }
        if (isBinary) continue;
        const content = buf.toString('utf8');
        const lineCount = content.split(/\r?\n/).length;
        collected.push({
          repoId: repo.id,
          repoName: repo.name,
          filePath: relFile.replace(/\\/g, '/'),
          content,
          lineCount,
        });
      } catch {
        continue;
      }
    }
  }

  return collected;
}

export async function scanRepositoriesForProbe(
  worktrees: IGitWorktreeManager,
  runner: ISandboxProcessRunner,
  repos: readonly RepositoryEntry[],
  rawIntent: string,
): Promise<CodebaseProbeReport> {
  const descriptors: ScannedRepoDescriptor[] = [];
  const allFiles: ScannedRepoFile[] = [];
  const allCommits: ScannedCommit[] = [];

  for (const repo of repos) {
    const detectedCmd = detectRepoVerifyCommand(
      repo.localPath,
      repo.verifyCommand,
    );
    descriptors.push({
      repoId: repo.id,
      repoName: repo.name,
      verifyCommand: detectedCmd,
    });
    allFiles.push(...collectFilesInRepo(worktrees, repo));
    const commits = await readRecentGitCommits(
      runner,
      repo.id,
      repo.localPath,
      undefined,
      12,
    );
    allCommits.push(...commits);
  }

  return analyzeScannedCodebase({
    repos: descriptors,
    files: allFiles,
    commits: allCommits,
    rawIntent,
  });
}
