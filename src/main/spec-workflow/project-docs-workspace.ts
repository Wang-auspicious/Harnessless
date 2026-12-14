import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  basename,
  dirname,
  extname,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import {
  parseDocFrontmatter,
  runConsistencyGate,
  type ConsistencyGateReport,
  type ManagedDocType,
  type ParsedDocFrontmatter,
} from './doc-consistency-gate.ts';

export type ProjectDocGroupId = 'baseline' | 'changes' | 'specs' | 'boards';

export interface ProjectDocEntry {
  readonly path: string;
  readonly name: string;
  readonly group: ProjectDocGroupId;
  readonly changeId: string | null;
  readonly docType: ManagedDocType;
  readonly isBoard: boolean;
  readonly status: string;
  readonly version: string | null;
  readonly isStale: boolean;
  readonly updatedAt: string;
  readonly lineCount: number;
}

export interface ProjectDocsTreePayload {
  readonly workspacePath: string;
  readonly projectName: string;
  readonly docs: readonly ProjectDocEntry[];
  readonly baselineMissing: readonly string[];
  readonly consistencyReports: readonly ConsistencyGateReport[];
  readonly overallConsistency: {
    readonly ok: boolean;
    readonly staleCount: number;
    readonly errorCount: number;
    readonly summary: string;
  };
}

export interface ProjectDocReadPayload {
  readonly path: string;
  readonly name: string;
  readonly isBoard: boolean;
  readonly content: string;
  readonly frontmatter: ParsedDocFrontmatter | null;
  readonly body: string;
}

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.isolated',
  '.next',
  '.turbo',
  'coverage',
  'evidence',
]);

const BASELINE_FILENAMES = new Set([
  'CONSTRAINTS.md',
  'CONTEXT.md',
  'DECISIONS.md',
  'HANDOFF.md',
]);

export function assertSafeWorkspaceDocPath(
  workspacePath: string,
  relPath: string,
): string {
  const root = resolve(workspacePath);
  const cleaned = relPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) {
    throw new Error('Invalid document path');
  }
  const target = resolve(root, cleaned);
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error('Path traversal outside workspace root is forbidden');
  }
  const ext = extname(target).toLowerCase();
  if (ext !== '.md' && ext !== '.board') {
    throw new Error('Only .md and .board workspace documents are permitted');
  }
  return target;
}

function classifyDoc(relPath: string): {
  group: ProjectDocGroupId;
  changeId: string | null;
  docType: ManagedDocType;
  isBoard: boolean;
} {
  const norm = relPath.replace(/\\/g, '/');
  const lower = norm.toLowerCase();
  const base = basename(norm);
  const isBoard = lower.endsWith('.board');

  if (isBoard) {
    return {group: 'boards', changeId: null, docType: 'board', isBoard: true};
  }
  if (BASELINE_FILENAMES.has(base)) {
    const docType = base.replace(/\.md$/i, '').toLowerCase() as ManagedDocType;
    return {group: 'baseline', changeId: null, docType, isBoard: false};
  }
  const changeMatch = norm.match(/(?:^|\/)changes\/([^/]+)\/(.+)$/i);
  if (changeMatch) {
    const changeId = changeMatch[1]!;
    const sub = changeMatch[2]!.toLowerCase();
    const docType: ManagedDocType =
      sub === 'proposal.md'
        ? 'proposal'
        : sub === 'prd.md'
          ? 'prd'
          : sub === 'design.md'
            ? 'design'
            : sub === 'spec.md' || sub.startsWith('specs/')
              ? 'spec'
              : sub === 'tasks.md' ||
                  sub.endsWith('.tasks.md') ||
                  sub.startsWith('tasks/')
                ? 'tasks'
                : sub === 'test.md'
                  ? 'test'
                  : sub === 'evidence.md'
                    ? 'evidence'
                    : 'other';
    return {group: 'changes', changeId, docType, isBoard: false};
  }
  return {
    group: 'specs',
    changeId: null,
    docType: lower.includes('spec') ? 'spec' : 'other',
    isBoard: false,
  };
}

function walkDocs(
  dir: string,
  root: string,
  depth: number,
  out: string[],
): void {
  if (depth > 6 || !existsSync(dir)) return;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (IGNORED_DIRS.has(name)) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      // Only descend into relevant doc folders from root to avoid scanning huge source trees
      if (
        depth === 0 &&
        ![
          'docs',
          'changes',
          'specs',
          'boards',
          '.harnessless',
          'openspec',
        ].includes(name.toLowerCase())
      ) {
        continue;
      }
      walkDocs(full, root, depth + 1, out);
    } else {
      const lower = name.toLowerCase();
      if (lower.endsWith('.md') || lower.endsWith('.board')) {
        out.push(relative(root, full).replace(/\\/g, '/'));
      }
    }
  }
}

export function listProjectDocs(workspacePath: string): ProjectDocsTreePayload {
  const root = resolve(workspacePath);
  const projectName = basename(root) || 'Workspace';
  const foundPaths: string[] = [];
  walkDocs(root, root, 0, foundPaths);
  foundPaths.sort();

  // Discover all change directories to run deterministic ConsistencyGate
  const changeDirs = new Set<string>();
  for (const p of foundPaths) {
    const m = p.match(
      /^((?:docs\/|\.harnessless\/|openspec\/)?changes\/[^/]+)\//i,
    );
    if (m) changeDirs.add(m[1]!);
  }
  const consistencyReports: ConsistencyGateReport[] = [];
  const stalePathSet = new Set<string>();
  for (const relChangeDir of [...changeDirs].sort()) {
    const report = runConsistencyGate(join(root, relChangeDir));
    consistencyReports.push(report);
    for (const sf of report.staleFiles) {
      stalePathSet.add(`${relChangeDir}/${sf}`.replace(/\\/g, '/'));
    }
  }

  const docs: ProjectDocEntry[] = foundPaths.map(relPath => {
    const full = join(root, relPath);
    const raw = readFileSync(full, 'utf8');
    const st = statSync(full);
    const meta = classifyDoc(relPath);
    const parsed = meta.isBoard
      ? {frontmatter: null}
      : parseDocFrontmatter(raw);
    const isStale = stalePathSet.has(relPath);
    return {
      path: relPath,
      name: basename(relPath),
      group: meta.group,
      changeId: meta.changeId,
      docType: parsed.frontmatter?.type ?? meta.docType,
      isBoard: meta.isBoard,
      status: isStale ? 'stale' : (parsed.frontmatter?.status ?? 'active'),
      version: parsed.frontmatter?.version ?? null,
      isStale,
      updatedAt: parsed.frontmatter?.updatedAt ?? st.mtime.toISOString(),
      lineCount: raw.split(/\r?\n/).length,
    };
  });

  const existingBase = new Set(docs.map(d => d.name));
  const baselineMissing = [...BASELINE_FILENAMES].filter(
    name => !existingBase.has(name),
  );

  const errorCount = consistencyReports.reduce(
    (sum, r) => sum + r.issues.filter(i => i.severity === 'error').length,
    0,
  );
  const staleCount = stalePathSet.size;
  const ok = errorCount === 0;
  const summary =
    consistencyReports.length === 0
      ? 'No active change packages'
      : ok
        ? `${consistencyReports.length} change package(s) verified synced`
        : `${errorCount} consistency error(s), ${staleCount} stale doc(s)`;

  return {
    workspacePath: root,
    projectName,
    docs,
    baselineMissing,
    consistencyReports,
    overallConsistency: {ok, staleCount, errorCount, summary},
  };
}

export function readProjectDoc(
  workspacePath: string,
  relPath: string,
): ProjectDocReadPayload {
  const target = assertSafeWorkspaceDocPath(workspacePath, relPath);
  if (!existsSync(target)) {
    throw new Error(`Document not found: ${relPath}`);
  }
  const content = readFileSync(target, 'utf8');
  const isBoard = target.toLowerCase().endsWith('.board');
  const parsed = isBoard
    ? {frontmatter: null, body: content}
    : parseDocFrontmatter(content);
  return {
    path: relPath.replace(/\\/g, '/'),
    name: basename(target),
    isBoard,
    content,
    frontmatter: parsed.frontmatter,
    body: parsed.body,
  };
}

export function writeProjectDoc(
  workspacePath: string,
  relPath: string,
  content: string,
): ProjectDocReadPayload {
  const target = assertSafeWorkspaceDocPath(workspacePath, relPath);
  mkdirSync(dirname(target), {recursive: true});
  writeFileSync(target, content, 'utf8');
  return readProjectDoc(workspacePath, relPath);
}

export function buildBaselineTemplate(
  kind: 'CONSTRAINTS.md' | 'CONTEXT.md' | 'DECISIONS.md' | 'HANDOFF.md',
  projectName: string,
  workspacePath?: string,
): string {
  const now = new Date().toISOString();
  switch (kind) {
    case 'CONSTRAINTS.md':
      return `---
id: baseline-constraints
project: ${projectName}
type: constraints
status: approved
version: 1.0.0
updated_at: ${now}
---

# Engineering Constraints & Rules

| Area | Non-Negotiable Constraint |
| --- | --- |
| Git Safety | Never auto-commit or force-push without explicit user authorization. |
| Verification | Every task requires real-environment execution evidence, never static code review alone. |
| Scope Discipline | Only edit authorized files; escalate schema or interface breaks before proceeding. |
`;
    case 'CONTEXT.md': {
      const entries = workspacePath
        ? readdirSync(workspacePath, {withFileTypes: true})
            .filter(
              e =>
                e.isDirectory() &&
                !e.name.startsWith('.') &&
                !['node_modules', 'dist', 'build'].includes(e.name),
            )
            .slice(0, 30)
            .map(e => '- ' + e.name + '/')
        : [];
      let scripts: string[] = [];
      if (workspacePath) {
        try {
          const file = join(workspacePath, 'package.json');
          const stat = lstatSync(file, {throwIfNoEntry: false});
          const pkg =
            stat?.isFile() && stat.size <= 1024 * 1024
              ? JSON.parse(readFileSync(file, 'utf8'))
              : {};
          scripts = Object.keys(pkg.scripts ?? {})
            .filter(name => /^[a-zA-Z0-9:_-]+$/.test(name))
            .map(name => '- npm run ' + name);
        } catch {
          scripts = [];
        }
      }
      return `---
id: baseline-context
project: ${projectName}
type: context
status: approved
version: 1.0.0
updated_at: ${now}
---

# Project Context Map

## Workspace directories
${entries.join('\n')}

${scripts.length ? '## Available commands\n' + scripts.join('\n') : ''}
`;
    }
    case 'DECISIONS.md':
      return `---
id: baseline-decisions
project: ${projectName}
type: decisions
status: approved
version: 1.0.0
updated_at: ${now}
---

# Architecture Decisions (ADR)

| Date | Decision | Rationale | Rejected Alternative |
| --- | --- | --- | --- |
| ${now.slice(0, 10)} | Adopt spec-driven change packages with deterministic Consistency Gate | Prevents spec/task/test version drift across multi-agent turns | Ad-hoc prompt-only edits |
`;
    case 'HANDOFF.md':
      return `---
id: runtime-handoff
project: ${projectName}
type: handoff
status: active
version: 1.0.0
updated_at: ${now}
---

# Active Agent Handoff

## Current Progress
- Active task: None
- Verified evidence: Pending

## Next Session Must Read First
1. \`CONSTRAINTS.md\`
2. \`CONTEXT.md\`
3. Active change package under \`docs/changes/\`
`;
  }
}

export function initProjectBaselineDocs(
  workspacePath: string,
  subDir = 'docs',
): readonly string[] {
  const root = resolve(workspacePath);
  const projectName = basename(root) || 'Workspace';
  const created: string[] = [];
  const kinds: readonly (
    'CONSTRAINTS.md' | 'CONTEXT.md' | 'DECISIONS.md' | 'HANDOFF.md'
  )[] = ['CONSTRAINTS.md', 'CONTEXT.md', 'DECISIONS.md', 'HANDOFF.md'];

  for (const kind of kinds) {
    const relPath = subDir ? `${subDir}/${kind}` : kind;
    const full = assertSafeWorkspaceDocPath(root, relPath);
    if (!existsSync(full) && !existsSync(join(root, kind))) {
      writeProjectDoc(
        root,
        relPath,
        buildBaselineTemplate(kind, projectName, root),
      );
      created.push(relPath);
    }
  }
  return created;
}

export function createStarterBoardContent(title: string): string {
  return JSON.stringify(
    {
      title,
      revision: 1,
      updatedAt: new Date().toISOString(),
      nodes: [
        {
          id: 'n-goal',
          type: 'card',
          x: 80,
          y: 80,
          title,
          body: 'Architecture & visual planning canvas synced with project Docs.',
          tone: 'blue',
        },
      ],
      edges: [],
    },
    null,
    2,
  );
}
