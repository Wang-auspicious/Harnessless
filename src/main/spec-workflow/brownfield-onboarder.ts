import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {basename, join} from 'node:path';
import type {BrownfieldOnboardingReport} from '../../shared/foundation-signals.ts';

interface HarnesslessProjectConfig {
  readonly specRoot?: string;
}

export function resolveCustomSpecRoot(workspacePath: string): string {
  const cfgPath = join(workspacePath, '.harnessless.json');
  if (existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(
        readFileSync(cfgPath, 'utf8'),
      ) as HarnesslessProjectConfig;
      const custom = cfg.specRoot
        ?.trim()
        .replace(/\\/g, '/')
        .replace(/^\/+|\/+$/g, '');
      if (custom && !custom.includes('..')) return custom;
    } catch {
      // Ignore malformed config and fall back to convention.
    }
  }
  for (const candidate of ['docs', 'openspec', 'wiki']) {
    if (existsSync(join(workspacePath, candidate))) return candidate;
  }
  return 'docs';
}

function detectPackageManager(workspacePath: string): string {
  if (existsSync(join(workspacePath, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(workspacePath, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(workspacePath, 'bun.lockb'))) return 'bun';
  if (existsSync(join(workspacePath, 'package-lock.json'))) return 'npm';
  if (existsSync(join(workspacePath, 'package.json'))) return 'npm';
  if (existsSync(join(workspacePath, 'uv.lock'))) return 'uv';
  if (existsSync(join(workspacePath, 'pyproject.toml'))) return 'python';
  if (existsSync(join(workspacePath, 'Cargo.toml'))) return 'cargo';
  if (existsSync(join(workspacePath, 'go.mod'))) return 'go';
  return 'generic';
}

export function runBrownfieldOnboarding(
  workspacePath: string,
  options?: {readonly writeDrafts?: boolean},
): BrownfieldOnboardingReport {
  const started = Date.now();
  const projectName = basename(workspacePath) || workspacePath;
  const isGitRepo = existsSync(join(workspacePath, '.git'));
  const packageManager = detectPackageManager(workspacePath);
  const specRootRel = resolveCustomSpecRoot(workspacePath);

  const detectedDocs: string[] = [];
  for (const topDoc of [
    'README.md',
    'AGENTS.md',
    'CLAUDE.md',
    'CONTRIBUTING.md',
  ]) {
    if (existsSync(join(workspacePath, topDoc))) detectedDocs.push(topDoc);
  }
  const specDir = join(workspacePath, specRootRel);
  if (existsSync(specDir)) {
    try {
      for (const entry of readdirSync(specDir, {withFileTypes: true})) {
        if (entry.isFile() && entry.name.endsWith('.md')) {
          detectedDocs.push(`${specRootRel}/${entry.name}`);
        }
      }
    } catch {
      // ignore
    }
  }

  const detectedWorkflows: string[] = [];
  const wfDir = join(workspacePath, '.github', 'workflows');
  if (existsSync(wfDir)) {
    try {
      for (const entry of readdirSync(wfDir, {withFileTypes: true})) {
        if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
          detectedWorkflows.push(`.github/workflows/${entry.name}`);
        }
      }
    } catch {
      // ignore
    }
  }

  const buildCommands: string[] = [];
  const testCommands: string[] = [];
  const pkgPath = join(workspacePath, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        readonly scripts?: Record<string, string>;
      };
      const scripts = pkg.scripts ?? {};
      const runPrefix = packageManager === 'pnpm' ? 'pnpm run' : 'npm run';
      for (const key of ['build', 'typecheck', 'lint']) {
        if (scripts[key]) buildCommands.push(`${runPrefix} ${key}`);
      }
      for (const key of ['test', 'acceptance', 'verify']) {
        if (scripts[key]) {
          testCommands.push(
            key === 'test'
              ? `${packageManager === 'pnpm' ? 'pnpm' : 'npm'} test`
              : `${runPrefix} ${key}`,
          );
        }
      }
    } catch {
      // ignore
    }
  }

  const createdFiles: string[] = [];
  const existingFilesPreserved: string[] = [];
  if (options?.writeDrafts !== false) {
    mkdirSync(specDir, {recursive: true});

    const contextPath = join(specDir, 'CONTEXT.md');
    const constraintsPath = join(specDir, 'CONSTRAINTS.md');
    const decisionsPath = join(specDir, 'DECISIONS.md');

    const contextContent =
      [
        `# Context Index — ${projectName}`,
        '',
        `- Spec root: \`${specRootRel}/\``,
        `- Package manager: \`${packageManager}\``,
        `- Git repository: \`${isGitRepo ? 'yes' : 'no'}\``,
        buildCommands.length > 0
          ? `- Build & check: ${buildCommands.map(c => `\`${c}\``).join(', ')}`
          : '- Build & check: (define in package scripts or CI)',
        testCommands.length > 0
          ? `- Verification: ${testCommands.map(c => `\`${c}\``).join(', ')}`
          : '- Verification: (define executable verification probes in test.md)',
        `- Hard constraints: \`${specRootRel}/CONSTRAINTS.md\``,
        `- Decisions (ADR): \`${specRootRel}/DECISIONS.md\``,
        detectedDocs.length > 0
          ? `- Existing docs: ${detectedDocs
              .slice(0, 8)
              .map(d => `\`${d}\``)
              .join(', ')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n') + '\n';

    const constraintsContent =
      [
        `# Engineering Constraints — ${projectName}`,
        '',
        `- Preserve existing documentation layout under \`${specRootRel}/\` without forced relocation.`,
        '- Never modify frozen `test.md` or `verify/` files inside coding threads.',
        `- Run deterministic inner-loop checks (${
          [...buildCommands, ...testCommands]
            .slice(0, 3)
            .map(c => `\`${c}\``)
            .join(', ') || 'build/test'
        }) before checkpoint commit.`,
        detectedWorkflows.length > 0
          ? `- Align local checks with CI workflows: ${detectedWorkflows.map(w => `\`${w}\``).join(', ')}.`
          : '',
      ]
        .filter(Boolean)
        .join('\n') + '\n';

    const decisionsContent = [
      `# Architecture Decisions (Append-Only ADR) — ${projectName}`,
      '',
      `## ADR-000: Brownfield Onboarding (${new Date().toISOString().slice(0, 10)})`,
      `- **Decision**: Adopted \`${specRootRel}/\` as canonical spec root (${packageManager}, git=${isGitRepo}).`,
      '- **Rule**: Append new decisions below; never delete or overwrite confirmed human ADRs.',
      '',
    ].join('\n');

    for (const [rel, abs, content] of [
      [`${specRootRel}/CONTEXT.md`, contextPath, contextContent],
      [`${specRootRel}/CONSTRAINTS.md`, constraintsPath, constraintsContent],
      [`${specRootRel}/DECISIONS.md`, decisionsPath, decisionsContent],
    ] as const) {
      if (existsSync(abs)) {
        existingFilesPreserved.push(rel);
      } else {
        writeFileSync(abs, content, 'utf8');
        createdFiles.push(rel);
      }
    }
  }

  return {
    workspacePath,
    projectName,
    isGitRepo,
    packageManager,
    specRootRel,
    detectedDocs,
    detectedWorkflows,
    buildCommands,
    testCommands,
    createdFiles,
    existingFilesPreserved,
    durationMs: Date.now() - started,
  };
}
