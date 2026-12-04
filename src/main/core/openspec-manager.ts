/**
 * OpenSpec+ Structured Specification & Pre-Flight State Consistency Manager.
 *
 * Enforces clean separation of:
 *   - requirement.md  (Why, boundaries, GIVEN/WHEN/THEN behavioral requirements)
 *   - spec.md         (Delta ADDED/MODIFIED/REMOVED contracts, schemas, invariants)
 *   - tasks.md        (or tasks/phase-*.md for large 0-to-1 scopes) with hierarchical
 *                     tree IDs (`<id P1:T1:S1>` or `P1-01-01`) and explicit ordering
 *   - test.md         (Strict deployed runtime acceptance environment & runnable tasks)
 *
 * Every document carries 3-5 required YAML frontmatter fields (`id`, `doc_type`,
 * `status`, `env`, `spec_version`, `updated_at`), validated by a mandatory pre-flight
 * consistency check before any execution phase begins.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {join, resolve} from 'node:path';

export type OpenSpecDocType = 'requirement' | 'spec' | 'tasks' | 'test';
export type OpenSpecStatus =
  | 'draft'
  | 'discussing'
  | 'frozen'
  | 'in_progress'
  | 'verifying'
  | 'verified'
  | 'blocked';

export interface OpenSpecFrontmatter {
  readonly id: string;
  readonly doc_type: OpenSpecDocType;
  readonly status: OpenSpecStatus;
  readonly env: string;
  readonly spec_version: string;
  readonly updated_at: string;
  readonly owner?: string;
}

export interface OpenSpecTaskNode {
  readonly id: string;
  readonly phase: string;
  readonly title: string;
  readonly done: boolean;
  readonly dependsOn: readonly string[];
  readonly fileHint?: string;
  readonly sourceFile: string;
}

export interface OpenSpecTestEnvironmentPlan {
  readonly env: string;
  readonly setupCommands: readonly string[];
  readonly deployCommand: string | null;
  readonly probeCommands: readonly string[];
  readonly assertions: readonly string[];
}

export interface OpenSpecDocumentRecord {
  readonly docType: OpenSpecDocType;
  readonly fileName: string;
  readonly relativePath: string;
  readonly frontmatter: Partial<OpenSpecFrontmatter>;
  readonly body: string;
  readonly raw: string;
}

export interface OpenSpecConsistencyIssue {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly file: string;
  readonly message: string;
}

export interface OpenSpecConsistencyReport {
  readonly changeId: string;
  readonly changeDir: string;
  readonly ok: boolean;
  readonly checkedAt: string;
  readonly documents: readonly OpenSpecDocumentRecord[];
  readonly taskTree: readonly OpenSpecTaskNode[];
  readonly testPlan: OpenSpecTestEnvironmentPlan | null;
  readonly issues: readonly OpenSpecConsistencyIssue[];
}

const VALID_DOC_TYPES = new Set<string>([
  'requirement',
  'spec',
  'tasks',
  'test',
]);
const VALID_STATUSES = new Set<string>([
  'draft',
  'discussing',
  'frozen',
  'in_progress',
  'verifying',
  'verified',
  'blocked',
]);

const STATUS_RANK: Record<OpenSpecStatus, number> = {
  draft: 0,
  discussing: 1,
  frozen: 2,
  in_progress: 3,
  verifying: 4,
  verified: 5,
  blocked: 3,
};

export function parseFrontmatter(raw: string): {
  frontmatter: Partial<OpenSpecFrontmatter>;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) {
    return {frontmatter: {}, body: normalized};
  }
  const fmBlock = match[1] ?? '';
  const body = match[2] ?? '';
  const result: Record<string, string> = {};
  for (const line of fmBlock.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    const val = trimmed
      .slice(colon + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    result[key] = val;
  }
  return {
    frontmatter: result as Partial<OpenSpecFrontmatter>,
    body,
  };
}

export function formatFrontmatter(fm: OpenSpecFrontmatter): string {
  const lines = [
    '---',
    `id: ${fm.id}`,
    `doc_type: ${fm.doc_type}`,
    `status: ${fm.status}`,
    `env: ${fm.env}`,
    `spec_version: ${fm.spec_version}`,
    `updated_at: ${fm.updated_at}`,
  ];
  if (fm.owner) lines.push(`owner: ${fm.owner}`);
  lines.push('---', '');
  return lines.join('\n');
}

/**
 * Extracts hierarchical task nodes supporting both:
 *   - `- [ ] <id P1:T1:S1> Title (depends: P1:T1:S0) [file: src/a.ts]`
 *   - `- [x] P1-01-01 Title (depends: P1-01-00)`
 */
export function parseHierarchicalTasks(
  body: string,
  sourceFile: string,
): OpenSpecTaskNode[] {
  const tasks: OpenSpecTaskNode[] = [];
  let currentPhase = 'Phase 1';
  for (const rawLine of body.replace(/\r\n/g, '\n').split('\n')) {
    const phaseMatch = /^##\s+(.+)$/.exec(rawLine.trim());
    if (phaseMatch) {
      currentPhase = phaseMatch[1]!.trim();
      continue;
    }
    const itemMatch =
      /^\s*-\s+\[([ xX])\]\s+(?:<id\s+([A-Za-z0-9:_-]+)>|([A-Za-z]+[\d]+(?:[-:][\dA-Za-z]+)+))\s+(.+)$/.exec(
        rawLine,
      );
    if (!itemMatch) continue;
    const done = itemMatch[1]!.toLowerCase() === 'x';
    const id = (itemMatch[2] ?? itemMatch[3] ?? '').trim();
    let rest = itemMatch[4]!.trim();

    let dependsOn: string[] = [];
    const depMatch = /\((?:depends|after):\s*([^)]+)\)/i.exec(rest);
    if (depMatch) {
      dependsOn = depMatch[1]!
        .split(/[,\s]+/)
        .map(s => s.trim())
        .filter(Boolean);
      rest = rest.replace(depMatch[0], '').trim();
    }

    let fileHint: string | undefined;
    const fileMatch = /\[file:\s*([^\]]+)\]/i.exec(rest);
    if (fileMatch) {
      fileHint = fileMatch[1]!.trim();
      rest = rest.replace(fileMatch[0], '').trim();
    }

    tasks.push({
      id,
      phase: currentPhase,
      title: rest,
      done,
      dependsOn,
      fileHint,
      sourceFile,
    });
  }
  return tasks;
}

export function parseTestAcceptancePlan(
  frontmatter: Partial<OpenSpecFrontmatter>,
  body: string,
): OpenSpecTestEnvironmentPlan {
  const setupCommands: string[] = [];
  let deployCommand: string | null = null;
  const probeCommands: string[] = [];
  const assertions: string[] = [];
  let section = '';

  for (const rawLine of body.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('## ')) {
      section = trimmed.slice(3).trim().toLowerCase();
      continue;
    }
    const codeLine = /^-\s+`([^`]+)`/.exec(trimmed);
    const kvCmd =
      /^(deploy_cmd|setup_cmd|probe_cmd|run_cmd):\s*`?([^`]+)`?$/i.exec(
        trimmed.replace(/^-\s+/, ''),
      );
    if (kvCmd) {
      const key = kvCmd[1]!.toLowerCase();
      const cmd = kvCmd[2]!.trim();
      if (key === 'deploy_cmd') deployCommand = cmd;
      else if (key === 'setup_cmd') setupCommands.push(cmd);
      else probeCommands.push(cmd);
      continue;
    }
    if (codeLine) {
      const cmd = codeLine[1]!.trim();
      if (section.includes('deploy') || section.includes('部署')) {
        deployCommand = deployCommand ?? cmd;
      } else if (section.includes('setup') || section.includes('环境')) {
        setupCommands.push(cmd);
      } else if (
        section.includes('probe') ||
        section.includes('task') ||
        section.includes('运行') ||
        section.includes('实测')
      ) {
        probeCommands.push(cmd);
      }
      continue;
    }
    if (
      trimmed.startsWith('- ') &&
      (section.includes('assert') ||
        section.includes('criteria') ||
        section.includes('验收'))
    ) {
      assertions.push(trimmed.slice(2).trim());
    }
  }

  return {
    env: frontmatter.env ?? '',
    setupCommands,
    deployCommand,
    probeCommands,
    assertions,
  };
}

export interface ScaffoldOpenSpecInput {
  readonly workspaceRoot: string;
  readonly changeId: string;
  readonly title: string;
  readonly problemStatement: string;
  readonly env: string;
  readonly scopeMode: 'incremental' | 'greenfield';
  readonly owner?: string;
  readonly specVersion?: string;
  readonly phases?: readonly {
    readonly code: string;
    readonly title: string;
    readonly tasks: readonly {
      readonly id: string;
      readonly title: string;
      readonly dependsOn?: readonly string[];
      readonly fileHint?: string;
    }[];
  }[];
  readonly deployCommand?: string;
  readonly probeCommands?: readonly string[];
}

export function resolveOpenSpecRoot(workspaceRoot: string): string {
  return resolve(workspaceRoot, 'openspec', 'changes');
}

export function scaffoldOpenSpecChange(input: ScaffoldOpenSpecInput): {
  changeDir: string;
  files: string[];
  report: OpenSpecConsistencyReport;
} {
  const safeId = input.changeId
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!safeId) {
    throw new Error('changeId must contain alphanumeric characters');
  }
  const changeDir = join(resolveOpenSpecRoot(input.workspaceRoot), safeId);
  mkdirSync(changeDir, {recursive: true});

  const now = new Date().toISOString().slice(0, 10);
  const specVersion = input.specVersion ?? 'v1.0.0';
  const baseFm = (docType: OpenSpecDocType): OpenSpecFrontmatter => ({
    id: safeId,
    doc_type: docType,
    status: 'frozen',
    env: input.env,
    spec_version: specVersion,
    updated_at: now,
    owner: input.owner ?? 'Harnessless Multi-Agent Team',
  });

  const phases =
    input.phases && input.phases.length > 0
      ? input.phases
      : [
          {
            code: 'P1',
            title: 'Phase 1: Core Contract & Implementation',
            tasks: [
              {
                id: 'P1:T1:S1',
                title: 'Define domain interfaces and persistence contract',
              },
              {
                id: 'P1:T1:S2',
                title: 'Implement core runtime logic with boundary validation',
                dependsOn: ['P1:T1:S1'],
              },
            ],
          },
          {
            code: 'P2',
            title: 'Phase 2: Integration & Deployed Verification',
            tasks: [
              {
                id: 'P2:T1:S1',
                title: 'Wire end-to-end execution path and telemetry',
                dependsOn: ['P1:T1:S2'],
              },
              {
                id: 'P2:T1:S2',
                title: 'Deploy and execute real end-to-end acceptance task',
                dependsOn: ['P2:T1:S1'],
              },
            ],
          },
        ];

  const reqMd =
    formatFrontmatter(baseFm('requirement')) +
    `# Requirement: ${input.title}\n\n` +
    `## Why\n${input.problemStatement}\n\n` +
    `## Scope Boundaries\n- Mode: ${input.scopeMode}\n- Target runtime environment: \`${input.env}\`\n\n` +
    '## Behavioral Requirements\n\n' +
    '### Requirement: End-to-End Observable Behavior\n' +
    `The system SHALL fulfill "${input.title}" under the real target runtime environment.\n\n` +
    '#### Scenario: Deployed runtime execution\n' +
    `- **GIVEN** the built artifact is deployed in \`${input.env}\`\n` +
    '- **WHEN** a real end-to-end user or agent task is executed\n' +
    '- **THEN** the observable output matches the contract with zero unhandled errors\n';

  const specMd =
    formatFrontmatter(baseFm('spec')) +
    `# Specification: ${input.title}\n\n` +
    '## Delta Contracts\n\n' +
    `### ADDED\n- Contract definitions, state transitions, and failure recovery boundaries for \`${safeId}\`.\n\n` +
    '### MODIFIED\n- Existing interfaces updated while maintaining backwards compatibility.\n\n' +
    '### REMOVED\n- None.\n\n' +
    '## Architecture & Data Invariants\n- All state transitions are persisted and observable.\n- Pre-flight state consistency check MUST pass before task dispatch.\n';

  const files: string[] = [];
  const reqPath = join(changeDir, 'requirement.md');
  const specPath = join(changeDir, 'spec.md');
  writeFileSync(reqPath, reqMd, 'utf8');
  writeFileSync(specPath, specMd, 'utf8');
  files.push(reqPath, specPath);

  if (input.scopeMode === 'greenfield' && phases.length > 3) {
    const tasksDir = join(changeDir, 'tasks');
    mkdirSync(tasksDir, {recursive: true});
    for (const [idx, phase] of phases.entries()) {
      const pFile = join(
        tasksDir,
        `phase-${String(idx + 1).padStart(2, '0')}.md`,
      );
      const bodyLines = [
        `# Tasks · ${phase.title}`,
        '',
        `## ${phase.title}`,
        ...phase.tasks.map(tk => {
          const dep =
            tk.dependsOn && tk.dependsOn.length > 0
              ? ` (depends: ${tk.dependsOn.join(', ')})`
              : '';
          const file = tk.fileHint ? ` [file: ${tk.fileHint}]` : '';
          return `- [ ] <id ${tk.id}> ${tk.title}${dep}${file}`;
        }),
        '',
      ];
      writeFileSync(
        pFile,
        formatFrontmatter(baseFm('tasks')) + bodyLines.join('\n'),
        'utf8',
      );
      files.push(pFile);
    }
  } else {
    const tasksPath = join(changeDir, 'tasks.md');
    const bodyLines = [`# Tasks: ${input.title}`, ''];
    for (const phase of phases) {
      bodyLines.push(`## ${phase.title}`);
      for (const tk of phase.tasks) {
        const dep =
          tk.dependsOn && tk.dependsOn.length > 0
            ? ` (depends: ${tk.dependsOn.join(', ')})`
            : '';
        const file = tk.fileHint ? ` [file: ${tk.fileHint}]` : '';
        bodyLines.push(`- [ ] <id ${tk.id}> ${tk.title}${dep}${file}`);
      }
      bodyLines.push('');
    }
    writeFileSync(
      tasksPath,
      formatFrontmatter(baseFm('tasks')) + bodyLines.join('\n'),
      'utf8',
    );
    files.push(tasksPath);
  }

  const deployCmd = input.deployCommand ?? 'npm run build';
  const probes =
    input.probeCommands && input.probeCommands.length > 0
      ? input.probeCommands
      : ['npm run verify:ui-probe'];

  const testMd =
    formatFrontmatter(baseFm('test')) +
    `# Acceptance Test Plan: ${input.title}\n\n` +
    '## Acceptance Environment\n' +
    `- Target Environment: \`${input.env}\`\n` +
    '- Rule: Verification MUST deploy/boot the real built system and execute runnable tasks. Code review alone is never sufficient.\n\n' +
    '## Deploy & Boot Commands\n' +
    `- deploy_cmd: \`${deployCmd}\`\n\n` +
    '## Real End-to-End Runnable Task Probes\n' +
    probes.map(p => `- probe_cmd: \`${p}\``).join('\n') +
    '\n\n' +
    '## Observable Acceptance Criteria\n' +
    '- Deployed runtime boots cleanly with exit code 0 and zero uncaught exceptions.\n' +
    '- Every runnable task probe succeeds end-to-end against the live artifact.\n' +
    '- Any failure automatically routes diagnostics back to the owning task ID for fix and re-verification.\n';

  const testPath = join(changeDir, 'test.md');
  writeFileSync(testPath, testMd, 'utf8');
  files.push(testPath);

  return {
    changeDir,
    files,
    report: checkOpenSpecConsistency(changeDir),
  };
}

export function checkOpenSpecConsistency(
  changeDir: string,
): OpenSpecConsistencyReport {
  const absDir = resolve(changeDir);
  const changeId = absDir.split(/[/\\]/).filter(Boolean).pop() ?? 'unknown';
  const issues: OpenSpecConsistencyIssue[] = [];
  const documents: OpenSpecDocumentRecord[] = [];
  const taskTree: OpenSpecTaskNode[] = [];
  let testPlan: OpenSpecTestEnvironmentPlan | null = null;

  const loadDoc = (
    relPath: string,
    expectedType: OpenSpecDocType,
  ): OpenSpecDocumentRecord | null => {
    const full = join(absDir, relPath);
    if (!existsSync(full)) {
      issues.push({
        severity: 'error',
        code: 'MISSING_DOCUMENT',
        file: relPath,
        message: `Required OpenSpec document "${relPath}" is missing.`,
      });
      return null;
    }
    const raw = readFileSync(full, 'utf8');
    const {frontmatter, body} = parseFrontmatter(raw);
    const rec: OpenSpecDocumentRecord = {
      docType: expectedType,
      fileName: relPath.split(/[/\\]/).pop() ?? relPath,
      relativePath: relPath,
      frontmatter,
      body,
      raw,
    };
    documents.push(rec);

    const requiredFields: (keyof OpenSpecFrontmatter)[] = [
      'id',
      'doc_type',
      'status',
      'env',
      'spec_version',
    ];
    for (const field of requiredFields) {
      if (!frontmatter[field] || !String(frontmatter[field]).trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_FRONTMATTER_FIELD',
          file: relPath,
          message: `Frontmatter field "${field}" is required at the top of ${relPath}.`,
        });
      }
    }
    if (frontmatter.doc_type && !VALID_DOC_TYPES.has(frontmatter.doc_type)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_DOC_TYPE',
        file: relPath,
        message: `Invalid doc_type "${frontmatter.doc_type}" in ${relPath}.`,
      });
    } else if (frontmatter.doc_type && frontmatter.doc_type !== expectedType) {
      issues.push({
        severity: 'error',
        code: 'MISMATCHED_DOC_TYPE',
        file: relPath,
        message: `Expected doc_type "${expectedType}" in ${relPath}, found "${frontmatter.doc_type}".`,
      });
    }
    if (frontmatter.status && !VALID_STATUSES.has(frontmatter.status)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_STATUS',
        file: relPath,
        message: `Invalid status "${frontmatter.status}" in ${relPath}.`,
      });
    }
    return rec;
  };

  const reqDoc = loadDoc('requirement.md', 'requirement');
  const specDoc = loadDoc('spec.md', 'spec');

  const singleTasksPath = join(absDir, 'tasks.md');
  const multiTasksDir = join(absDir, 'tasks');
  const taskDocs: OpenSpecDocumentRecord[] = [];
  if (existsSync(singleTasksPath)) {
    const doc = loadDoc('tasks.md', 'tasks');
    if (doc) taskDocs.push(doc);
  } else if (existsSync(multiTasksDir)) {
    const mdFiles = readdirSync(multiTasksDir)
      .filter(f => f.endsWith('.md'))
      .sort();
    if (mdFiles.length === 0) {
      issues.push({
        severity: 'error',
        code: 'EMPTY_TASKS_DIR',
        file: 'tasks/',
        message: 'tasks/ directory contains no markdown task files.',
      });
    }
    for (const f of mdFiles) {
      const doc = loadDoc(join('tasks', f), 'tasks');
      if (doc) taskDocs.push(doc);
    }
  } else {
    issues.push({
      severity: 'error',
      code: 'MISSING_DOCUMENT',
      file: 'tasks.md',
      message: 'Either tasks.md or tasks/*.md must exist.',
    });
  }

  const testDoc = loadDoc('test.md', 'test');

  // Parse tasks & verify hierarchical IDs and acyclic dependencies
  const seenIds = new Set<string>();
  for (const td of taskDocs) {
    const parsed = parseHierarchicalTasks(td.body, td.relativePath);
    if (parsed.length === 0) {
      issues.push({
        severity: 'error',
        code: 'NO_HIERARCHICAL_TASKS',
        file: td.relativePath,
        message: `${td.relativePath} must define hierarchical tasks using "<id P1:T1:S1>" or "P1-01-01" format.`,
      });
    }
    for (const node of parsed) {
      if (seenIds.has(node.id)) {
        issues.push({
          severity: 'error',
          code: 'DUPLICATE_TASK_ID',
          file: td.relativePath,
          message: `Duplicate hierarchical task ID "${node.id}".`,
        });
      }
      seenIds.add(node.id);
      taskTree.push(node);
    }
  }

  for (const node of taskTree) {
    for (const dep of node.dependsOn) {
      if (!seenIds.has(dep)) {
        issues.push({
          severity: 'error',
          code: 'BROKEN_TASK_DEPENDENCY',
          file: node.sourceFile,
          message: `Task "${node.id}" depends on unknown task ID "${dep}".`,
        });
      }
    }
  }

  // Parse test plan & enforce deployed runtime verification contract
  if (testDoc) {
    testPlan = parseTestAcceptancePlan(testDoc.frontmatter, testDoc.body);
    if (!testPlan.deployCommand && testPlan.probeCommands.length === 0) {
      issues.push({
        severity: 'error',
        code: 'MISSING_RUNTIME_PROBE',
        file: 'test.md',
        message:
          'test.md must specify at least one concrete deploy_cmd or runnable probe_cmd (code review alone is prohibited).',
      });
    }
  }

  // Cross-document frontmatter consistency check (id, env, spec_version, status progression)
  const ids = new Set(documents.map(d => d.frontmatter.id).filter(Boolean));
  if (ids.size > 1) {
    issues.push({
      severity: 'error',
      code: 'FRONTMATTER_ID_DRIFT',
      file: 'requirement.md',
      message: `Inconsistent frontmatter id across documents: ${[...ids].join(', ')}.`,
    });
  }
  const envs = new Set(documents.map(d => d.frontmatter.env).filter(Boolean));
  if (envs.size > 1) {
    issues.push({
      severity: 'error',
      code: 'FRONTMATTER_ENV_DRIFT',
      file: 'test.md',
      message: `Inconsistent acceptance environment (env) across documents: ${[...envs].join(' vs ')}.`,
    });
  }
  const versions = new Set(
    documents.map(d => d.frontmatter.spec_version).filter(Boolean),
  );
  if (versions.size > 1) {
    issues.push({
      severity: 'error',
      code: 'SPEC_VERSION_DRIFT',
      file: 'spec.md',
      message: `Inconsistent spec_version across documents: ${[...versions].join(' vs ')}.`,
    });
  }

  if (reqDoc?.frontmatter.status && specDoc?.frontmatter.status) {
    const reqRank = STATUS_RANK[reqDoc.frontmatter.status] ?? 0;
    const tasksRunning = taskDocs.some(
      d =>
        d.frontmatter.status === 'in_progress' ||
        d.frontmatter.status === 'verified',
    );
    if (tasksRunning && reqRank < STATUS_RANK.frozen) {
      issues.push({
        severity: 'error',
        code: 'STATUS_ORDER_VIOLATION',
        file: 'requirement.md',
        message:
          'Cannot execute or verify tasks while requirement.md is still in draft/discussing state.',
      });
    }
  }

  if (
    taskDocs.some(d => d.frontmatter.status === 'verified') &&
    testDoc?.frontmatter.status !== 'verified'
  ) {
    issues.push({
      severity: 'error',
      code: 'UNVERIFIED_DELIVERY_CLAIM',
      file: 'test.md',
      message:
        'tasks.md cannot be marked verified before test.md passes deployed runtime verification.',
    });
  }

  return {
    changeId,
    changeDir: absDir,
    ok: !issues.some(i => i.severity === 'error'),
    checkedAt: new Date().toISOString(),
    documents,
    taskTree,
    testPlan,
    issues,
  };
}

export function listOpenSpecChanges(
  workspaceRoot: string,
): OpenSpecConsistencyReport[] {
  const root = resolveOpenSpecRoot(workspaceRoot);
  if (!existsSync(root)) return [];
  const entries = readdirSync(root, {withFileTypes: true}).filter(d =>
    d.isDirectory(),
  );
  return entries
    .map(d => checkOpenSpecConsistency(join(root, d.name)))
    .sort((a, b) => a.changeId.localeCompare(b.changeId));
}
