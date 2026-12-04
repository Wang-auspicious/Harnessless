import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {basename, join, relative} from 'node:path';
import {parseTasksMarkdown} from '../orchestration/spec-task-graph.ts';

export type ManagedDocType =
  | 'proposal'
  | 'prd'
  | 'spec'
  | 'tasks'
  | 'test'
  | 'evidence'
  | 'constraints'
  | 'context'
  | 'decisions'
  | 'handoff'
  | 'board'
  | 'other';

export interface ParsedDocFrontmatter {
  readonly id?: string;
  readonly project?: string;
  readonly type?: ManagedDocType;
  readonly status?: string;
  readonly version?: string;
  readonly dependsOn: readonly string[];
  readonly updatedAt?: string;
  readonly rawFields: Readonly<Record<string, string>>;
}

export interface ConsistencyIssue {
  readonly code:
    | 'STALE_DEPENDENCY'
    | 'MISSING_DEPENDENCY'
    | 'MISSING_FRONTMATTER'
    | 'UNTRACED_REQUIREMENT'
    | 'UNTESTED_REQUIREMENT'
    | 'TASK_GRAPH_ERROR'
    | 'WEAK_TEST_ENV'
    | 'BLOATED_DOC';
  readonly severity: 'error' | 'warning';
  readonly file: string;
  readonly message: string;
  readonly fixHint: string;
}

export interface ConsistencyGateReport {
  readonly ok: boolean;
  readonly canDispatch: boolean;
  readonly checkedAt: string;
  readonly changeDir: string;
  readonly docCount: number;
  readonly staleFiles: readonly string[];
  readonly issues: readonly ConsistencyIssue[];
  readonly summary: string;
  readonly traceability: {
    readonly reqIds: readonly string[];
    readonly coveredInTasks: readonly string[];
    readonly coveredInTests: readonly string[];
  };
}

/**
 * Lightweight, zero-dependency YAML frontmatter parser for our standard 5-7 field headers
 * (id, project, type, status, version, depends_on, updated_at). Intentionally omits any
 * awkward scope enum; modular vs single-file layout is inferred from real directory files.
 */
export function parseDocFrontmatter(markdown: string): {
  readonly frontmatter: ParsedDocFrontmatter | null;
  readonly body: string;
} {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return {frontmatter: null, body: markdown};
  }
  const rawYaml = match[1]!;
  const body = match[2] ?? '';
  const rawFields: Record<string, string> = {};
  const dependsOn: string[] = [];

  let inDependsList = false;
  for (const rawLine of rawYaml.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (inDependsList && trimmed.startsWith('-')) {
      const val = trimmed
        .slice(1)
        .trim()
        .replace(/^['"]|['"]$/g, '');
      if (val) dependsOn.push(val);
      continue;
    }
    inDependsList = false;
    const kv = trimmed.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const rawVal = kv[2]!.replace(/\s+#.*$/, '').trim();
    if (key === 'depends_on') {
      if (!rawVal) {
        inDependsList = true;
      } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        for (const item of rawVal
          .slice(1, -1)
          .split(',')
          .map(s => s.trim().replace(/^['"]|['"]$/g, ''))
          .filter(Boolean)) {
          dependsOn.push(item);
        }
      } else if (rawVal !== 'none' && rawVal !== '-') {
        dependsOn.push(rawVal.replace(/^['"]|['"]$/g, ''));
      }
      continue;
    }
    rawFields[key] = rawVal.replace(/^['"]|['"]$/g, '');
  }

  return {
    frontmatter: {
      id: rawFields.id,
      project: rawFields.project,
      type: rawFields.type as ManagedDocType | undefined,
      status: rawFields.status,
      version: rawFields.version,
      dependsOn,
      updatedAt: rawFields.updated_at,
      rawFields,
    },
    body,
  };
}

function inferDocTypeFromFilename(relPath: string): ManagedDocType {
  const name = basename(relPath).toLowerCase();
  if (name === 'proposal.md') return 'proposal';
  if (name === 'prd.md') return 'prd';
  if (name === 'spec.md' || relPath.toLowerCase().includes('/specs/'))
    return 'spec';
  if (name === 'tasks.md' || name.endsWith('.tasks.md')) return 'tasks';
  if (name === 'test.md' || name.endsWith('.test.md')) return 'test';
  if (name === 'evidence.md') return 'evidence';
  if (name === 'constraints.md' || name === 'rules.md') return 'constraints';
  if (name === 'context.md') return 'context';
  if (name === 'decisions.md') return 'decisions';
  if (name === 'handoff.md') return 'handoff';
  if (name.endsWith('.board')) return 'board';
  return 'other';
}

function collectMarkdownFiles(dir: string, rootDir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectMarkdownFiles(full, rootDir));
    } else if (entry.toLowerCase().endsWith('.md')) {
      results.push(relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return results.sort();
}

function extractReqIds(text: string): string[] {
  const matches = text.match(/\bREQ-[A-Z0-9_-]+\b/g) ?? [];
  return [...new Set(matches)].sort();
}

/**
 * Deterministic Consistency Gate run BEFORE any implementation dispatch or after any requirement change.
 * Checks:
 *   1. Frontmatter version lineage (proposal -> prd -> spec -> tasks -> test); upstream bump flags downstream STALE.
 *   2. Requirement traceability (every REQ-XX in spec(s) maps to tasks.md AND test.md).
 *   3. Task graph validity via parseTasksMarkdown (duplicate IDs, missing deps, cycles).
 *   4. Real-environment acceptance verification guard in test.md (rejects static code-review-only stubs).
 *   5. Single-screen conciseness advisory when a non-modular change doc balloons past 120 lines.
 */
export function runConsistencyGate(changeDir: string): ConsistencyGateReport {
  const files = collectMarkdownFiles(changeDir, changeDir);
  const issues: ConsistencyIssue[] = [];
  const staleSet = new Set<string>();

  type LoadedDoc = {
    relPath: string;
    type: ManagedDocType;
    raw: string;
    body: string;
    lineCount: number;
    frontmatter: ParsedDocFrontmatter | null;
  };

  const docs: LoadedDoc[] = files.map(relPath => {
    const raw = readFileSync(join(changeDir, relPath), 'utf8');
    const parsed = parseDocFrontmatter(raw);
    const type = parsed.frontmatter?.type ?? inferDocTypeFromFilename(relPath);
    return {
      relPath,
      type,
      raw,
      body: parsed.body,
      lineCount: raw.split(/\r?\n/).length,
      frontmatter: parsed.frontmatter,
    };
  });

  // Lookup map by doc type (e.g. "prd") AND by basename without ext AND by relPath
  const versionLookup = new Map<string, {version: string; file: string}>();
  for (const doc of docs) {
    if (!doc.frontmatter) {
      if (
        doc.type === 'proposal' ||
        doc.type === 'prd' ||
        doc.type === 'spec' ||
        doc.type === 'tasks' ||
        doc.type === 'test'
      ) {
        issues.push({
          code: 'MISSING_FRONTMATTER',
          severity: 'error',
          file: doc.relPath,
          message: `${doc.relPath} is missing standard YAML frontmatter (id, project, type, status, version, updated_at).`,
          fixHint: 'Add standard frontmatter block at the top of the document.',
        });
      }
      continue;
    }
    if (doc.frontmatter.version) {
      const entry = {version: doc.frontmatter.version, file: doc.relPath};
      versionLookup.set(doc.relPath.toLowerCase(), entry);
      versionLookup.set(basename(doc.relPath, '.md').toLowerCase(), entry);
      if (!versionLookup.has(doc.type)) {
        versionLookup.set(doc.type, entry);
      }
    }
  }

  // 1. Version Lineage Check
  for (const doc of docs) {
    if (!doc.frontmatter) continue;
    for (const depSpec of doc.frontmatter.dependsOn) {
      const [rawRef, expectedVer] = depSpec.split('@').map(s => s.trim());
      if (!rawRef) continue;
      const upstream = versionLookup.get(rawRef.toLowerCase());
      if (!upstream) {
        issues.push({
          code: 'MISSING_DEPENDENCY',
          severity: 'error',
          file: doc.relPath,
          message: `${doc.relPath} depends on "${depSpec}", but upstream document "${rawRef}" was not found.`,
          fixHint: `Create ${rawRef}.md or fix depends_on reference in ${doc.relPath}.`,
        });
        staleSet.add(doc.relPath);
        continue;
      }
      if (expectedVer && upstream.version !== expectedVer) {
        issues.push({
          code: 'STALE_DEPENDENCY',
          severity: 'error',
          file: doc.relPath,
          message: `${doc.relPath} depends on ${rawRef}@${expectedVer}, but ${upstream.file} is now at v${upstream.version}.`,
          fixHint: `Review changes in ${upstream.file}, sync ${doc.relPath}, and bump depends_on to ${rawRef}@${upstream.version}.`,
        });
        staleSet.add(doc.relPath);
      }
    }
  }

  // 2. Requirement Traceability (Specs -> Tasks -> Tests)
  const specDocs = docs.filter(d => d.type === 'spec');
  const taskDocs = docs.filter(d => d.type === 'tasks');
  const testDocs = docs.filter(d => d.type === 'test');

  const specReqIds = [
    ...new Set(specDocs.flatMap(d => extractReqIds(d.body))),
  ].sort();
  const taskText = taskDocs.map(d => d.raw).join('\n');
  const testText = testDocs.map(d => d.raw).join('\n');
  const coveredInTasks = specReqIds.filter(req => taskText.includes(req));
  const coveredInTests = specReqIds.filter(req => testText.includes(req));

  if (specReqIds.length > 0 && taskDocs.length > 0) {
    for (const req of specReqIds) {
      if (!coveredInTasks.includes(req)) {
        issues.push({
          code: 'UNTRACED_REQUIREMENT',
          severity: 'error',
          file: taskDocs[0]!.relPath,
          message: `Requirement ${req} in spec is not referenced by any task in ${taskDocs[0]!.relPath}.`,
          fixHint: `Add a task with <!-- ... req:${req} --> in ${taskDocs[0]!.relPath}.`,
        });
      }
    }
  }
  if (specReqIds.length > 0 && testDocs.length > 0) {
    for (const req of specReqIds) {
      if (!coveredInTests.includes(req)) {
        issues.push({
          code: 'UNTESTED_REQUIREMENT',
          severity: 'error',
          file: testDocs[0]!.relPath,
          message: `Requirement ${req} in spec has no matching real-environment verification case in ${testDocs[0]!.relPath}.`,
          fixHint: `Add an end-to-end verification scenario referencing ${req} in ${testDocs[0]!.relPath}.`,
        });
      }
    }
  }

  // 3. Task Graph Validity
  for (const td of taskDocs) {
    const parsed = parseTasksMarkdown(td.body);
    for (const err of parsed.errors) {
      issues.push({
        code: 'TASK_GRAPH_ERROR',
        severity: 'error',
        file: td.relPath,
        message: err,
        fixHint: `Fix task IDs or dependencies inside ${td.relPath}.`,
      });
    }
  }

  // 4. Real-Environment Verification Guard in test.md
  for (const testDoc of testDocs) {
    const lower = testDoc.body.toLowerCase();
    const hasEnvSection =
      /(?:环境|部署|运行条件|environment|setup|deploy|runtime|sandbox)/i.test(
        testDoc.body,
      );
    const hasRealExecCheck =
      /(?:```|命令|command|curl|http|exit\s*0|真实|e2e|黑盒|发消息|数据库|verify)/i.test(
        testDoc.body,
      );
    const isCodeReviewOnly =
      /(?:仅代码审查|code review only|只看代码)/i.test(lower) &&
      !hasRealExecCheck;

    if (!hasEnvSection || !hasRealExecCheck || isCodeReviewOnly) {
      issues.push({
        code: 'WEAK_TEST_ENV',
        severity: 'error',
        file: testDoc.relPath,
        message: `${testDoc.relPath} lacks concrete real-environment deployment setup or executable black-box verification checks.`,
        fixHint:
          'Document exact runtime/sandbox setup and objective end-to-end execution checks (not static code review).',
      });
    }
  }

  // 5. Conciseness Advisory (without artificial scope enum)
  const hasModularSubSpecs = specDocs.length > 1;
  for (const doc of docs) {
    if (
      !hasModularSubSpecs &&
      (doc.type === 'proposal' ||
        doc.type === 'prd' ||
        doc.type === 'spec' ||
        doc.type === 'tasks' ||
        doc.type === 'test') &&
      doc.lineCount > 120
    ) {
      issues.push({
        code: 'BLOATED_DOC',
        severity: 'warning',
        file: doc.relPath,
        message: `${doc.relPath} has ${doc.lineCount} lines (>120); consider keeping single-change docs within one screen or splitting large specs into specs/<module>.md.`,
        fixHint:
          'Compress prose into tables or split multi-module specs into specs/<module>.md + tasks/<module>.tasks.md.',
      });
    }
  }

  const errorCount = issues.filter(i => i.severity === 'error').length;
  const ok = errorCount === 0;
  const staleFiles = [...staleSet].sort();
  const summary = ok
    ? `Consistency Gate PASS (${docs.length} docs checked, ${specReqIds.length} requirements traced)`
    : `Consistency Gate BLOCKED (${errorCount} errors, ${staleFiles.length} stale docs)`;

  return {
    ok,
    canDispatch: ok,
    checkedAt: new Date().toISOString(),
    changeDir,
    docCount: docs.length,
    staleFiles,
    issues,
    summary,
    traceability: {
      reqIds: specReqIds,
      coveredInTasks,
      coveredInTests,
    },
  };
}
