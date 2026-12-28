import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {activeTaskCards} from './task-plan.ts';
import {parseTasksMarkdown} from '../orchestration/spec-task-graph.ts';

export const BASELINE_FILENAMES = [
  'CONSTRAINTS.md',
  'CONTEXT.md',
  'DECISIONS.md',
  'HANDOFF.md',
] as const;

export type ManagedDocType =
  | 'proposal'
  | 'prd'
  | 'design'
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
  readonly owner?: string;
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
    | 'BLOATED_DOC'
    | 'CROSS_CHANGE_REQ_COLLISION'
    | 'CROSS_CHANGE_SCOPE_COLLISION';
  readonly severity: 'error' | 'warning';
  readonly file: string;
  readonly message: string;
  readonly fixHint: string;
  readonly reqIds?: readonly string[];
}

export interface ConsistencyPausedScope {
  readonly globalStop: false;
  readonly affectedFiles: readonly string[];
  readonly affectedReqIds: readonly string[];
  readonly affectedTaskIds: readonly string[];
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
  readonly pausedScope?: ConsistencyPausedScope | null;
  readonly traceability: {
    readonly reqIds: readonly string[];
    readonly coveredInTasks: readonly string[];
    readonly coveredInTests: readonly string[];
  };
}

export function repairDiagnostics(
  report: ConsistencyGateReport | null | undefined,
): ConsistencyIssue[] {
  const errors: ConsistencyIssue[] = [];
  const gaps = new Map<string, ConsistencyIssue & {reqIds: string[]}>();
  for (const issue of report?.issues ?? []) {
    if (issue.severity !== 'error') continue;
    if (
      issue.code !== 'UNTRACED_REQUIREMENT' &&
      issue.code !== 'UNTESTED_REQUIREMENT'
    ) {
      errors.push(issue);
      continue;
    }
    const ids = issue.reqIds ?? extractReqIds(issue.message);
    if (!ids.length) {
      errors.push(issue);
      continue;
    }
    const key = issue.code + ':' + issue.file;
    let group = gaps.get(key);
    if (!group) {
      const task = issue.code === 'UNTRACED_REQUIREMENT';
      group = {
        ...issue,
        reqIds: [],
        message: task
          ? 'Requirements without a task.'
          : 'Requirements without a real-environment verification case.',
        fixHint: task
          ? 'Map each listed requirement to a task that implements it.'
          : 'Add a real-environment scenario for each listed requirement.',
      };
      gaps.set(key, group);
      errors.push(group);
    }
    group.reqIds.push(...ids);
  }
  return errors;
}

export interface ConsistencyHealResult {
  readonly report: ConsistencyGateReport;
  readonly healed: boolean;
  readonly passesUsed: number;
  readonly repairsApplied: readonly string[];
}

/**
 * Lightweight, zero-dependency YAML frontmatter parser for our standard 5-7 field headers
 * (id, project, type, status, version, depends_on, updated_at). Intentionally omits any
 * awkward scope enum; modular vs single-file layout is inferred from real directory files.
 */
const DOC_HEADER = /^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/;

function parseHeaderFields(yaml: string) {
  const rawFields: Record<string, string> = {};
  const dependencies: {value: string; offset: number}[] = [];
  const add = (item: string, start: number) => {
    const value = item.trim().replace(/^['"]|['"]$/g, '');
    if (value) dependencies.push({value, offset: start + item.indexOf(value)});
  };

  let inDependsList = false;
  for (const match of yaml.matchAll(/[^\r\n]+/g)) {
    const line = match[0].replace(/(?:^|\s)#.*$/, '').trimEnd();
    if (!line) continue;
    const item = inDependsList && /^\s*-\s+(.*)$/.exec(line);
    if (item) {
      add(item[1]!, match.index + line.length - item[1]!.length);
      continue;
    }
    inDependsList = false;
    const kv = /^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const rawVal = kv[2]!;
    if (key !== 'depends_on') {
      rawFields[key] = rawVal.replace(/^['"]|['"]$/g, '');
      continue;
    }
    const start = match.index + line.length - rawVal.length;
    if (!rawVal) {
      inDependsList = true;
    } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      for (const ref of rawVal.slice(1, -1).matchAll(/[^,]+/g)) {
        add(ref[0], start + 1 + ref.index);
      }
    } else if (rawVal !== 'none' && rawVal !== '-') {
      add(rawVal, start);
    }
  }
  return {rawFields, dependencies};
}

export function parseDocFrontmatter(markdown: string): {
  readonly frontmatter: ParsedDocFrontmatter | null;
  readonly body: string;
} {
  const match = DOC_HEADER.exec(markdown);
  if (!match) return {frontmatter: null, body: markdown};
  const {rawFields, dependencies} = parseHeaderFields(match[2]!);
  const body = markdown.slice(match[0].length);

  return {
    frontmatter: {
      id: rawFields.id,
      project: rawFields.project,
      type: rawFields.type as ManagedDocType | undefined,
      status: rawFields.status,
      version: rawFields.version,
      owner: rawFields.owner,
      dependsOn: dependencies.map(ref => ref.value),
      updatedAt: rawFields.updated_at,
      rawFields,
    },
    body,
  };
}

function inferDocTypeFromFilename(relPath: string): ManagedDocType {
  const norm = relPath.replace(/\\/g, '/').toLowerCase();
  const name = basename(norm);
  if (name === 'proposal.md') return 'proposal';
  if (name === 'prd.md') return 'prd';
  if (name === 'design.md') return 'design';
  if (
    name === 'spec.md' ||
    norm.includes('/specs/') ||
    norm.startsWith('specs/')
  )
    return 'spec';
  if (name === 'tasks.md' || name.endsWith('.tasks.md')) return 'tasks';
  if (norm.includes('/tasks/') || norm.startsWith('tasks/')) return 'other';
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
  if (!lstatSync(dir, {throwIfNoEntry: false})?.isDirectory()) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      results.push(...collectMarkdownFiles(full, rootDir));
    } else if (entry.toLowerCase().endsWith('.md')) {
      results.push(relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return results.sort();
}

function extractReqIds(text: string, specification = false): string[] {
  if (text.includes('REQ-ID')) {
    const lines = text.split(/\r?\n/);
    text = lines
      .map((line, i) => {
        if (
          /^\s*#{1,6}\s+REQ-ID\s+(?:(?:追踪|追溯|映射|对照)(?:索引|表)?|(?:traceability|mapping)(?:\s+index)?)\s*$/i.test(
            line,
          )
        )
          return '';
        if (
          line.includes('|') &&
          /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(
            lines[i + 1] ?? '',
          )
        )
          return line.replace(/\bREQ-ID\b(?!-)/g, '');
        return line;
      })
      .join('\n');
  }
  const ids = new Set(text.match(/\bREQ-[A-Za-z0-9_-]+\b/g) ?? []);
  // REQ-ID is also the column label used in the authoring protocol.
  if (
    specification &&
    ids.size > 1 &&
    ids.has('REQ-ID') &&
    !/^\s*(?:#{1,6}\s+|[-*+]\s+|\|\s*)?(?:Requirement[:：]\s*)?[`*]*REQ-ID\b/im.test(
      text,
    )
  )
    ids.delete('REQ-ID');
  return [...ids].sort();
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
function extractTaskFileScopes(markdown: string): string[] {
  const scopes = new Set<string>();
  for (const m of markdown.matchAll(/scope:([^\s>]+)/gi)) {
    for (const part of m[1]!.split(',')) {
      const cleaned = part.trim().replace(/^['"`]|['"`]$/g, '');
      if (cleaned) scopes.add(cleaned);
    }
  }
  return [...scopes].sort();
}

function scopesOverlap(a: string, b: string): boolean {
  const na = a.replace(/\\/g, '/').replace(/\/\*+$/, '');
  const nb = b.replace(/\\/g, '/').replace(/\/\*+$/, '');
  return na === nb || na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
}

function dependencyVersions(
  changeDir: string,
  docs: readonly {
    relPath: string;
    type: ManagedDocType;
    frontmatter: ParsedDocFrontmatter | null;
  }[],
) {
  type Entry = {version: string; file: string};
  const lookup = new Map<string, Entry | null>();
  const absolute = resolve(changeDir);
  const changes = dirname(absolute);
  const parent = basename(dirname(changes)).toLowerCase();
  const prefix = ['docs', 'openspec', '.harnessless'].includes(parent)
    ? parent + '/'
    : '';
  const packagePath =
    basename(changes).toLowerCase() === 'changes'
      ? prefix + 'changes/' + basename(absolute).toLowerCase() + '/'
      : null;
  const register = (key: string, entry: Entry) => {
    const previous = lookup.get(key);
    lookup.set(
      key,
      previous === undefined || previous?.file === entry.file ? entry : null,
    );
  };
  const registerId = (meta: ParsedDocFrontmatter | null, file: string) => {
    const id = meta?.id?.trim().toLowerCase();
    if (id && meta?.version && !/[\\/]/.test(id))
      register(id, {version: meta.version, file});
  };
  for (const {relPath, type, frontmatter} of docs) {
    if (!frontmatter?.version) continue;
    const entry = {version: frontmatter.version, file: relPath};
    const path = relPath.toLowerCase();
    register(path, entry);
    if (packagePath) register(packagePath + path, entry);
    register(basename(path, '.md'), entry);
    if (!lookup.has(type)) lookup.set(type, entry);
    registerId(frontmatter, relPath);
  }
  if (packagePath) {
    const docsRoot = dirname(changes);
    for (const name of BASELINE_FILENAMES) {
      let path = join(docsRoot, name);
      if (!existsSync(path) && basename(docsRoot).toLowerCase() === 'docs') {
        path = join(dirname(docsRoot), name);
      }
      if (!lstatSync(path, {throwIfNoEntry: false})?.isFile()) continue;
      registerId(
        parseDocFrontmatter(readFileSync(path, 'utf8')).frontmatter,
        name,
      );
    }
  }
  return (ref: string) =>
    lookup.get(ref.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase());
}

export function testEnvironmentIssue(
  file: string,
  body: string,
): ConsistencyIssue | undefined {
  const isolatedBrowser =
    /(?:隔离|临时用户目录|--user-data-dir|isolated)/i.test(body) &&
    /(?:Edge\b|Chrome\b|Chromium\b|Firefox\b|浏览器|browser)/i.test(body) &&
    /(?:启动|打开|launch|open|file:\/\/)/i.test(body);
  const hasEnvSection =
    /(?:环境|部署|运行条件|environment|setup|deploy|runtime|sandbox)/i.test(
      body,
    ) || isolatedBrowser;
  const hasRealExecCheck =
    /(?:```|命令|command|curl|http|exit\s*(?:code\s*)?0|真实|e2e|黑盒|发消息|数据库|verify|npm\s+test|node\s+--test)/i.test(
      body,
    );
  const isCodeReviewOnly =
    /(?:^|\n)\s*(?:[-*#]+\s*)?(?:仅代码审查|code review only|只看代码)/i.test(
      body,
    );
  if (hasEnvSection && hasRealExecCheck && !isCodeReviewOnly) return;
  return {
    code: 'WEAK_TEST_ENV',
    severity: 'error',
    file,
    message: `${file} lacks concrete real-environment deployment setup or executable black-box verification checks.`,
    fixHint:
      'Include a Runtime Environment section (运行环境) with the setup, working directory, exact command and observable checks. Static review alone is insufficient.',
  };
}

export function runConsistencyGate(
  changeDir: string,
  options?: {
    readonly checkSiblingChanges?: boolean;
    readonly frozenVisualCards?: ReadonlySet<string>;
  },
): ConsistencyGateReport {
  const allFiles = collectMarkdownFiles(changeDir, changeDir);
  const active = allFiles.includes('tasks.md')
    ? activeTaskCards(
        readFileSync(join(changeDir, 'tasks.md'), 'utf8'),
        basename(changeDir),
      )
    : undefined;
  const files = active ? allFiles.filter(active) : allFiles;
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

  const findVersion = dependencyVersions(changeDir, docs);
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
    }
  }

  // 1. Version Lineage Check
  for (const doc of docs) {
    if (!doc.frontmatter) continue;
    for (const depSpec of doc.frontmatter.dependsOn) {
      const [rawRef, expectedVer] = depSpec.split('@').map(s => s.trim());
      if (!rawRef) continue;
      const upstream = findVersion(rawRef);
      if (!upstream) {
        issues.push({
          code: 'MISSING_DEPENDENCY',
          severity: 'error',
          file: doc.relPath,
          message: `${doc.relPath} depends on "${depSpec}", but upstream document "${rawRef}" ${upstream === null ? 'is ambiguous' : 'was not found'}.`,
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

  // 2. Requirement Traceability (Specs -> Tasks & Per-Task Specs -> Tests)
  const specDocs = docs.filter(d => d.type === 'spec');
  const taskDocs = docs.filter(d => d.type === 'tasks');
  const taskSpecDocs = docs.filter(d => {
    const norm = d.relPath.replace(/\\/g, '/').toLowerCase();
    return norm.startsWith('tasks/') || norm.includes('/tasks/');
  });
  const testDocs = docs.filter(d => d.type === 'test');

  const specReqIds = [
    ...new Set(specDocs.flatMap(d => extractReqIds(d.body, true))),
  ].sort();
  const taskText = [...taskDocs, ...taskSpecDocs].map(d => d.raw).join('\n');
  const testText = testDocs.map(d => d.raw).join('\n');
  const taskRefs = new Set(extractReqIds(taskText));
  const testRefs = new Set(extractReqIds(testText));
  const coveredInTasks = specReqIds.filter(req => taskRefs.has(req));
  const coveredInTests = specReqIds.filter(req => testRefs.has(req));

  if (specReqIds.length > 0 && taskDocs.length > 0) {
    for (const req of specReqIds) {
      if (!coveredInTasks.includes(req)) {
        issues.push({
          code: 'UNTRACED_REQUIREMENT',
          reqIds: [req],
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
          reqIds: [req],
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
    const parsed = parseTasksMarkdown(
      td.body,
      basename(resolve(changeDir)),
      options?.frozenVisualCards,
    );
    for (const err of parsed.errors) {
      issues.push({
        code: 'TASK_GRAPH_ERROR',
        severity: 'error',
        file: td.relPath,
        message: err,
        fixHint: `Fix task IDs, dependencies or implementation scopes inside ${td.relPath}.`,
      });
    }
  }

  // 4. Real-Environment Verification Guard in test.md
  for (const testDoc of testDocs) {
    const issue = testEnvironmentIssue(testDoc.relPath, testDoc.body);
    if (issue) issues.push(issue);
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

  // 6. Tier B: Cross-Change REQ & fileScope Collision Check (sibling active changes)
  if (options?.checkSiblingChanges !== false) {
    const parentChangesDir = dirname(resolve(changeDir));
    const currentChangeName = basename(resolve(changeDir));
    if (
      basename(parentChangesDir).toLowerCase() === 'changes' &&
      existsSync(parentChangesDir)
    ) {
      const currentScopes = extractTaskFileScopes(taskText);
      let siblings: string[] = [];
      try {
        siblings = readdirSync(parentChangesDir);
      } catch {
        siblings = [];
      }
      for (const sib of siblings) {
        if (sib === currentChangeName || sib.startsWith('.')) continue;
        const sibDir = join(parentChangesDir, sib);
        try {
          if (!lstatSync(sibDir).isDirectory()) continue;
        } catch {
          continue;
        }
        const sibFiles = collectMarkdownFiles(sibDir, sibDir);
        const sibParsed = sibFiles.map(rel => {
          const raw = readFileSync(join(sibDir, rel), 'utf8');
          const p = parseDocFrontmatter(raw);
          return {
            rel,
            raw,
            type: p.frontmatter?.type ?? inferDocTypeFromFilename(rel),
            status: (p.frontmatter?.status ?? 'active').toLowerCase(),
          };
        });
        const isArchived =
          sibParsed.length > 0 &&
          sibParsed.every(
            d =>
              d.status === 'archived' ||
              d.status === 'merged' ||
              d.status === 'completed',
          );
        if (isArchived) continue;

        const sibReqs = new Set(
          sibParsed
            .filter(d => d.type === 'spec')
            .flatMap(d => extractReqIds(d.raw)),
        );
        const overlappingReqs = specReqIds.filter(
          r => sibReqs.has(r) && !/^REQ-\d{2}$/i.test(r),
        );
        if (overlappingReqs.length > 0) {
          issues.push({
            code: 'CROSS_CHANGE_REQ_COLLISION',
            severity: 'error',
            file: specDocs[0]?.relPath ?? 'spec.md',
            message: `Requirement ID(s) ${overlappingReqs.join(', ')} collide with active sibling change "${sib}".`,
            fixHint: `Namespace or reconcile ${overlappingReqs.join(', ')} with docs/changes/${sib} before dispatching conflicting slices.`,
            reqIds: overlappingReqs,
          });
        }

        const sibScopes = extractTaskFileScopes(
          sibParsed
            .filter(d => d.type === 'tasks')
            .map(d => d.raw)
            .join('\n'),
        );
        for (const sc of currentScopes) {
          const hit = sibScopes.find(other => scopesOverlap(sc, other));
          if (hit) {
            issues.push({
              code: 'CROSS_CHANGE_SCOPE_COLLISION',
              severity: 'warning',
              file: taskDocs[0]?.relPath ?? 'tasks.md',
              message: `fileScope "${sc}" overlaps sibling change "${sib}" scope "${hit}"; serialize affected waves.`,
              fixHint: `Schedule overlapping tasks in a later wave or narrow fileScope in ${taskDocs[0]?.relPath ?? 'tasks.md'}.`,
            });
          }
        }
      }
    }
  }

  const errorIssues = issues.filter(i => i.severity === 'error');
  const errorCount = errorIssues.length;
  const ok = errorCount === 0;
  const staleFiles = [...staleSet].sort();

  let pausedScope: ConsistencyPausedScope | null = null;
  if (!ok) {
    const affectedFiles = [...new Set(errorIssues.map(i => i.file))].sort();
    const affectedReqSet = new Set<string>();
    for (const issue of errorIssues) {
      if (issue.reqIds) {
        for (const r of issue.reqIds) affectedReqSet.add(r);
      }
      for (const r of extractReqIds(issue.message)) {
        affectedReqSet.add(r);
      }
    }
    const affectedReqIds = [...affectedReqSet].sort();
    const affectedTaskIds: string[] = [];
    for (const td of taskDocs) {
      const parsed = parseTasksMarkdown(td.body);
      for (const item of parsed.tasks) {
        if (
          affectedReqIds.some(
            r =>
              item.title.includes(r) ||
              item.reqIds.includes(r) ||
              (td.raw.includes(`id:${item.id}`) && td.raw.includes(`req:${r}`)),
          )
        ) {
          affectedTaskIds.push(item.id);
        }
      }
    }
    pausedScope = {
      globalStop: false,
      affectedFiles,
      affectedReqIds,
      affectedTaskIds: [...new Set(affectedTaskIds)].sort(),
    };
  }

  const summary = ok
    ? `Consistency Gate PASS (${docs.length} docs checked, ${specReqIds.length} requirements traced)`
    : `Consistency Gate SCOPED_PAUSE (${errorCount} errors, ${staleFiles.length} stale docs, affectedReqs=${pausedScope?.affectedReqIds.length ?? 0})`;

  return {
    ok,
    canDispatch:
      ok && specReqIds.length > 0 && taskDocs.length > 0 && testDocs.length > 0,
    checkedAt: new Date().toISOString(),
    changeDir,
    docCount: docs.length,
    staleFiles,
    issues,
    summary,
    pausedScope,
    traceability: {
      reqIds: specReqIds,
      coveredInTasks,
      coveredInTests,
    },
  };
}

/**
 * Self-Healing Consistency Gate (max 2 deterministic passes before scoped pause):
 * auto-syncs stale downstream `depends_on` version refs and missing standard frontmatter,
 * never halting unrelated tasks or projects.
 */
export function healConsistencyGate(
  changeDir: string,
  options?: {
    readonly maxPasses?: number;
    readonly checkSiblingChanges?: boolean;
  },
): ConsistencyHealResult {
  const maxPasses = Math.max(1, Math.min(3, options?.maxPasses ?? 2));
  const repairsApplied: string[] = [];
  let report = runConsistencyGate(changeDir, {
    checkSiblingChanges: options?.checkSiblingChanges,
  });
  let passesUsed = 0;

  while (!report.ok && passesUsed < maxPasses) {
    let repairedInPass = false;
    passesUsed += 1;

    // Build current upstream version map for deterministic depends_on resync.
    const files = collectMarkdownFiles(changeDir, changeDir);
    const findVersion = dependencyVersions(
      changeDir,
      files.map(relPath => {
        const {frontmatter} = parseDocFrontmatter(
          readFileSync(join(changeDir, relPath), 'utf8'),
        );
        return {
          relPath,
          frontmatter,
          type: frontmatter?.type ?? inferDocTypeFromFilename(relPath),
        };
      }),
    );

    const now = new Date().toISOString();
    const changeName = basename(resolve(changeDir));

    for (const issue of report.issues) {
      if (issue.severity !== 'error') continue;
      const fullPath = join(changeDir, issue.file);
      if (!existsSync(fullPath)) continue;

      if (issue.code === 'STALE_DEPENDENCY') {
        const raw = readFileSync(fullPath, 'utf8');
        const match = DOC_HEADER.exec(raw);
        if (!match) continue;
        let yaml = match[2]!;
        const {dependencies} = parseHeaderFields(yaml);

        // Replace from the end to retain the original offsets and formatting.
        for (const {value, offset} of dependencies.reverse()) {
          const pin = /^([^@]+)@\s*(\d+\.\d+\.\d+)$/.exec(value);
          if (!pin) continue;
          const ref = pin[1]!.trim();
          const oldVer = pin[2]!;
          const latest = findVersion(ref)?.version;
          if (!latest || latest === oldVer || !/^\d+\.\d+\.\d+$/.test(latest))
            continue;
          const end = offset + value.length;
          yaml = yaml.slice(0, end - oldVer.length) + latest + yaml.slice(end);
          repairsApplied.push(
            `${issue.file}: bumped depends_on ${ref}@${oldVer} -> ${ref}@${latest}`,
          );
        }
        if (yaml !== match[2]) {
          const stamp = 'updated_at: ' + now;
          if (/^updated_at[ \t]*:/m.test(yaml)) {
            yaml = yaml.replace(/^updated_at[ \t]*:.*$/m, stamp);
          } else {
            yaml += match[1]!.slice(3) + stamp;
          }
          const output =
            match[1]! + yaml + match[3]! + raw.slice(match[0].length);
          writeFileSync(fullPath, output, 'utf8');
          repairedInPass = true;
        }
      } else if (issue.code === 'MISSING_FRONTMATTER') {
        const raw = readFileSync(fullPath, 'utf8');
        if (!raw.startsWith('---')) {
          const docType = inferDocTypeFromFilename(issue.file);
          const header = [
            '---',
            `id: ${changeName}-${docType}`,
            `project: ${basename(dirname(dirname(resolve(changeDir))))}`,
            `type: ${docType}`,
            'status: draft',
            'version: 1.0.0',
            'owner: harnessless',
            'depends_on: []',
            `updated_at: ${now}`,
            '---',
            '',
          ].join('\n');
          writeFileSync(fullPath, `${header}${raw}`, 'utf8');
          repairsApplied.push(
            `${issue.file}: prepended standard 8-field YAML frontmatter`,
          );
          repairedInPass = true;
        }
      }
    }

    if (!repairedInPass) break;
    report = runConsistencyGate(changeDir, {
      checkSiblingChanges: options?.checkSiblingChanges,
    });
  }

  return {
    report,
    healed: repairsApplied.length > 0 && report.ok,
    passesUsed,
    repairsApplied,
  };
}
