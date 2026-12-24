import {scanWorkspaceFiles} from '../daemon/workspace-browser.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';
import {eligibleData, readLocalSource} from './local-task-files.ts';
import {sha256Text} from '../core/canonical-json.ts';
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {open, readdir} from 'node:fs/promises';
import {basename, join, resolve} from 'node:path';
import {promisify} from 'node:util';
import type {
  CodebaseGroundingReport,
  DocsBaselineProbeResult,
  GroundingEvidenceItem,
  StackProbeResult,
  StructureProbeResult,
  TestsVcsProbeResult,
} from '../../shared/spec-workflow.ts';

const execFileAsync = promisify(execFile);

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.turbo',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  'coverage',
]);

const KNOWN_SOURCE_ROOTS = [
  'src',
  'app',
  'apps',
  'packages',
  'lib',
  'cmd',
  'internal',
  'server',
  'client',
  'renderer',
];

const KNOWN_CONFIG_FILES = [
  'package.json',
  'tsconfig.json',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'Makefile',
  'Dockerfile',
  'docker-compose.yml',
  'vite.config.ts',
  'vite.config.mjs',
  'eslint.config.mjs',
  'AGENTS.md',
  'README.md',
];

const KNOWN_TEST_DIRS = ['tests', 'test', '__tests__', 'spec', 'e2e'];
const MAX_READ_BYTES = 32 * 1024;
const MAX_TEST_SCAN_FILES = 400;
const MAX_PLANNING_DIRECTORIES = 80;

const isProjectDirectory = (name: string) =>
  !name.startsWith('.') && !IGNORED_DIRS.has(name.toLowerCase());

export async function planningFiles(root: string): Promise<string[]> {
  const scan = (accept: (file: string) => boolean) =>
    scanWorkspaceFiles(
      {root},
      path =>
        isSafeRelativeFilePath(path) &&
        !/^(?:docs\/changes\/)|(?:^|\/)\.|(?:secret|password|credential|(?:private|api)[_-]?key|(?:access|auth)[_-]?token)/i.test(
          path,
        ) &&
        accept(path),
      isProjectDirectory,
      MAX_PLANNING_DIRECTORIES,
    );
  const [sources, data] = await Promise.all([
    scan(path => {
      const name = path.split('/').at(-1)!;
      return (
        /\.(?:[mc]?[jt]sx?|html?|css|scss|vue|svelte|py|go|rs|rb|java|kt|cs|php|swift|cpp|c|sh|sql)$/i.test(
          name,
        ) ||
        (KNOWN_CONFIG_FILES.includes(name) && !name.endsWith('.md'))
      );
    }),
    scan(eligibleData),
  ]);
  const matches = [...sources, ...data];
  return matches.map(item => item.path);
}

async function readPackage(root: string) {
  const file = await open(join(root, 'package.json'), 'r').catch(() => null);
  if (!file) {
    return null;
  }
  try {
    const info = await file.stat();
    if (!info.isFile()) return null;
    if (info.size > MAX_READ_BYTES) {
      return {truncated: true} as const;
    }
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await file.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (!bytesRead) {
        break;
      }
      offset += bytesRead;
    }
    return {truncated: false, text: bytes.toString('utf8', 0, offset)} as const;
  } catch {
    return null;
  } finally {
    await file.close();
  }
}

async function probeStructure(root: string): Promise<StructureProbeResult> {
  const topDirs: string[] = [];
  const configFiles: string[] = [];
  try {
    const entries = await readdir(root, {withFileTypes: true});
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (isProjectDirectory(entry.name)) {
          topDirs.push(entry.name);
        }
      } else if (entry.isFile() && KNOWN_CONFIG_FILES.includes(entry.name)) {
        configFiles.push(entry.name);
      }
    }
  } catch {
    // Workspace may be freshly created or partially readable
  }
  topDirs.sort();
  configFiles.sort();
  const sourceRoots = KNOWN_SOURCE_ROOTS.filter(dir =>
    existsSync(join(root, dir)),
  );
  return {
    topDirs: topDirs.slice(0, 20),
    sourceRoots,
    configFiles,
  };
}

async function probeStackAndScripts(root: string): Promise<StackProbeResult> {
  const pkgRaw = await readPackage(root);
  if (pkgRaw?.truncated) {
    return {
      ecosystem: 'Node.js',
      packageName: null,
      scripts: {},
      keyDependencies: [],
      packageTooLarge: true,
    };
  }
  if (pkgRaw) {
    try {
      const parsed = JSON.parse(pkgRaw.text) as {
        name?: unknown;
        scripts?: Record<string, unknown>;
        dependencies?: Record<string, unknown>;
        devDependencies?: Record<string, unknown>;
      };
      const scripts: Record<string, string> = {};
      if (parsed.scripts && typeof parsed.scripts === 'object') {
        for (const [k, v] of Object.entries(parsed.scripts).slice(0, 16)) {
          if (typeof v === 'string') scripts[k] = v;
        }
      }
      const deps = [
        ...Object.keys(parsed.dependencies ?? {}),
        ...Object.keys(parsed.devDependencies ?? {}),
      ].sort();
      const hasTs =
        deps.includes('typescript') || existsSync(join(root, 'tsconfig.json'));
      const hasElectron = deps.includes('electron');
      const hasReact = deps.includes('react');
      const ecosystemParts = [hasTs ? 'TypeScript/Node' : 'Node.js'];
      if (hasElectron) ecosystemParts.push('Electron');
      if (hasReact) ecosystemParts.push('React');
      return {
        ecosystem: ecosystemParts.join(' + '),
        packageName: typeof parsed.name === 'string' ? parsed.name : null,
        scripts,
        keyDependencies: deps.slice(0, 16),
      };
    } catch {
      return {
        ecosystem: 'Node.js (unparseable package.json)',
        packageName: null,
        scripts: {},
        keyDependencies: [],
      };
    }
  }

  if (existsSync(join(root, 'pyproject.toml'))) {
    return {
      ecosystem: 'Python (pyproject.toml)',
      packageName: basename(root),
      scripts: {},
      keyDependencies: [],
    };
  }
  if (existsSync(join(root, 'Cargo.toml'))) {
    return {
      ecosystem: 'Rust (Cargo.toml)',
      packageName: basename(root),
      scripts: {},
      keyDependencies: [],
    };
  }
  if (existsSync(join(root, 'go.mod'))) {
    return {
      ecosystem: 'Go (go.mod)',
      packageName: basename(root),
      scripts: {},
      keyDependencies: [],
    };
  }
  return {
    ecosystem: 'Generic workspace',
    packageName: null,
    scripts: {},
    keyDependencies: [],
  };
}

async function probeDocsAndBaseline(
  root: string,
): Promise<DocsBaselineProbeResult> {
  const hasDoc = (name: string) =>
    existsSync(join(root, 'docs', name)) || existsSync(join(root, name));

  const existingSpecs: string[] = [];
  const specsDir = join(root, 'docs', 'specs');
  if (existsSync(specsDir)) {
    try {
      const files = await readdir(specsDir, {withFileTypes: true});
      for (const f of files) {
        if (f.isFile() && f.name.endsWith('.md')) {
          existingSpecs.push(`docs/specs/${f.name}`);
        }
      }
    } catch {
      // ignore unreadable specs dir
    }
  }
  existingSpecs.sort();

  const existingChanges: string[] = [];
  const changesDir = join(root, 'docs', 'changes');
  if (existsSync(changesDir)) {
    try {
      const dirs = await readdir(changesDir, {withFileTypes: true});
      for (const d of dirs) {
        if (d.isDirectory() && !d.name.startsWith('.')) {
          existingChanges.push(`docs/changes/${d.name}`);
        }
      }
    } catch {
      // ignore unreadable changes dir
    }
  }
  existingChanges.sort();

  return {
    hasConstraints: hasDoc('CONSTRAINTS.md'),
    hasContext: hasDoc('CONTEXT.md'),
    hasDecisions: hasDoc('DECISIONS.md'),
    hasHandoff: hasDoc('HANDOFF.md'),
    hasAgentsGuide: existsSync(join(root, 'AGENTS.md')),
    hasReadme: existsSync(join(root, 'README.md')),
    existingSpecs: existingSpecs.slice(0, 24),
    existingChanges: existingChanges.slice(0, 24),
  };
}

async function countTestFiles(
  dir: string,
  budget: {remaining: number},
  depth = 0,
): Promise<number> {
  if (budget.remaining <= 0 || depth > 4) return 0;
  let total = 0;
  try {
    const entries = await readdir(dir, {withFileTypes: true});
    for (const entry of entries) {
      if (budget.remaining <= 0) break;
      if (entry.isDirectory()) {
        if (!isProjectDirectory(entry.name)) {
          continue;
        }
        total += await countTestFiles(join(dir, entry.name), budget, depth + 1);
      } else if (entry.isFile()) {
        budget.remaining -= 1;
        if (
          /(?:^test[_-].+|[._-](?:test|spec|verify|e2e)|^test|^spec)\.(?:[mc]?[jt]sx?|py|go|rs|rb|java|kt|cs|php|swift|cpp|c|sh)$/i.test(
            entry.name,
          ) ||
          /(?:Tests?|Spec)\.(?:java|kt|cs|php|swift)$/.test(entry.name)
        ) {
          total += 1;
        }
      }
    }
  } catch {
    return total;
  }
  return total;
}

async function probeTestsAndVcs(root: string): Promise<TestsVcsProbeResult> {
  const testDirs = KNOWN_TEST_DIRS.filter(d => existsSync(join(root, d)));
  const budget = {remaining: MAX_TEST_SCAN_FILES};
  let testFileCount = 0;
  for (const dir of testDirs) {
    testFileCount += await countTestFiles(join(root, dir), budget);
  }

  const result = {
    testDirs,
    testFileCount,
    otherFileCount: MAX_TEST_SCAN_FILES - budget.remaining - testFileCount,
    isGitRepo: false,
    branch: null,
    headSha: null,
    dirtyCount: 0,
  };
  if (!existsSync(join(root, '.git'))) {
    return result;
  }
  const git = async (...args: string[]) =>
    execFileAsync('git', ['--no-optional-locks', '-C', root, ...args], {
      timeout: 3000,
      windowsHide: true,
      encoding: 'utf8',
    }).then(
      ({stdout}) => stdout,
      () => null,
    );
  if ((await git('rev-parse', '--is-inside-work-tree'))?.trim() !== 'true') {
    return result;
  }
  const [branch, head, status] = await Promise.all([
    git('symbolic-ref', '--quiet', '--short', 'HEAD'),
    git('rev-parse', '--verify', '--short', 'HEAD'),
    git('status', '--porcelain=v1', '--untracked-files=all'),
  ]);
  let bootstrapReadmeSha256: string | null | undefined;
  if (
    branch?.trim() === 'harnessless/bootstrap' &&
    status?.replaceAll('\r\n', '\n').trimEnd() === ' D .gitignore\n?? README.md'
  ) {
    bootstrapReadmeSha256 = null;
    try {
      const text = readLocalSource(root, 'README.md');
      if (text) bootstrapReadmeSha256 = sha256Text(text);
    } catch {
      // An unreadable or linked input cannot attest a later checkout.
    }
  }
  return {
    ...result,
    ...(bootstrapReadmeSha256 !== undefined ? {bootstrapReadmeSha256} : {}),
    isGitRepo: true,
    branch: branch?.trim() || null,
    headSha: head?.trim() || null,
    dirtyCount: status?.split(/\r?\n/).filter(Boolean).length ?? 0,
    statusUnavailable: status === null,
  };
}

export async function runParallelCodebaseGrounding(
  workspacePath: string,
): Promise<CodebaseGroundingReport> {
  const started = Date.now();
  const root = resolve(workspacePath);
  const projectName = basename(root) || 'Workspace';

  const [structure, stackAndScripts, docsAndBaseline, testsAndVcs] =
    await Promise.all([
      probeStructure(root),
      probeStackAndScripts(root),
      probeDocsAndBaseline(root),
      probeTestsAndVcs(root),
    ]);

  const evidenceItems: GroundingEvidenceItem[] = [];
  let seq = 1;
  const pushEv = (
    category: GroundingEvidenceItem['category'],
    path: string,
    summary: string,
  ) => {
    evidenceItems.push({id: `EV-${seq++}`, category, path, summary});
  };

  pushEv(
    'structure',
    structure.sourceRoots[0] ? `${structure.sourceRoots[0]}/` : './',
    `Top dirs: [${structure.topDirs.join(', ') || 'empty'}]; source roots: [${structure.sourceRoots.join(', ') || 'none'}]`,
  );

  const scriptNames = Object.keys(stackAndScripts.scripts);
  pushEv(
    'stack',
    stackAndScripts.packageName ? 'package.json' : './',
    `${stackAndScripts.ecosystem}; scripts: [${scriptNames.slice(0, 8).join(', ') || 'none'}]`,
  );

  const baselineFlags = [
    docsAndBaseline.hasConstraints ? 'CONSTRAINTS' : null,
    docsAndBaseline.hasContext ? 'CONTEXT' : null,
    docsAndBaseline.hasDecisions ? 'DECISIONS' : null,
    docsAndBaseline.hasHandoff ? 'HANDOFF' : null,
    docsAndBaseline.hasAgentsGuide ? 'AGENTS.md' : null,
  ].filter(Boolean);
  pushEv(
    'docs',
    'docs/',
    `Baseline docs: [${baselineFlags.join(', ') || 'none'}]; specs=${docsAndBaseline.existingSpecs.length}, changes=${docsAndBaseline.existingChanges.length}`,
  );

  pushEv(
    'tests',
    testsAndVcs.testDirs[0] ? `${testsAndVcs.testDirs[0]}/` : './',
    `Test dirs: [${testsAndVcs.testDirs.join(', ') || 'none'}] (${testsAndVcs.testFileCount} test files, ${testsAndVcs.otherFileCount} other files)`,
  );

  pushEv(
    'vcs',
    testsAndVcs.isGitRepo ? '.git' : './',
    testsAndVcs.isGitRepo
      ? `Git branch=${testsAndVcs.branch ?? 'detached'} (${testsAndVcs.headSha ?? 'unknown'}), dirty=${testsAndVcs.statusUnavailable ? 'unknown' : testsAndVcs.dirtyCount}`
      : 'Non-Git folder workspace (supported read-only/local mode)',
  );

  const risks: string[] = [];
  if (!docsAndBaseline.hasConstraints || !docsAndBaseline.hasContext) {
    risks.push(
      'Missing baseline docs (CONSTRAINTS.md / CONTEXT.md); initialize docs baseline before implementation.',
    );
  }
  if (stackAndScripts.packageTooLarge) {
    risks.push(
      'package.json exceeds the 32 KiB inspection limit. Scripts and dependencies were not inspected.',
    );
  }
  if (testsAndVcs.statusUnavailable) {
    risks.push(
      'Git status unavailable. Check uncommitted changes before coding.',
    );
  }
  if (testsAndVcs.testFileCount === 0) {
    risks.push(
      'No automated test files detected. Define executable verification in test.md.',
    );
  }
  if (testsAndVcs.isGitRepo && testsAndVcs.dirtyCount > 0) {
    risks.push(
      `Workspace has ${testsAndVcs.dirtyCount} uncommitted change(s); isolate coding in a clean worktree after freeze.`,
    );
  }

  return {
    workspacePath: root,
    projectName,
    collectedAt: new Date().toISOString(),
    durationMs: Math.max(0, Date.now() - started),
    probes: {
      structure,
      stackAndScripts,
      docsAndBaseline,
      testsAndVcs,
    },
    evidenceItems,
    risks,
  };
}
