import {createHash, randomUUID} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';
import type {
  RequirementSpecWorkflow,
  SpecFreezeIntegrity,
  SpecFreezeManifest,
  SpecFrozenFileDigest,
  SpecWorkflowStatus,
} from '../../shared/spec-workflow.ts';
import {
  parseTasksMarkdown,
  taskCardFile,
} from '../orchestration/spec-task-graph.ts';
import {atomicWriteFileSync} from '../persistence/atomic-file-write.ts';
import {listChangePackageFiles} from './change-package-documents.ts';
import {
  BASELINE_FILENAMES,
  healConsistencyGate,
  parseDocFrontmatter,
  runConsistencyGate,
  type ManagedDocType,
} from './doc-consistency-gate.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';
import {
  computeIncrementalInvalidation,
  runTierBProjectConsistency,
  type IncrementalInvalidationPlan,
  type IncrementalInvalidationTask,
} from './self-healing-consistency.ts';
import {
  assertSafeGitChangeId,
  captureSpecHistorySnapshot,
  listSpecHistorySnapshots,
  normalizeLfUtf8,
  readGitSpecSnapshot,
  sha256NormalizedUtf8,
  type SpecHistorySnapshotEntry,
} from './spec-history-snapshot.ts';
import {taskCardDigest, taskCardUpdates} from './task-plan.ts';
import {packageEntry} from './spec-workflow-store.ts';

export interface DocAnchorReplacement {
  readonly relPath: string;
  readonly beforeExcerpt: string;
  readonly afterExcerpt: string;
}

export interface RuntimeSpecAmendmentInput {
  readonly workflowId: string;
  readonly sessionId: string;
  readonly summary: string;
  readonly modifiedReqIds: readonly string[];
  readonly addedReqIds?: readonly string[];
  readonly removedReqIds?: readonly string[];
  readonly patches: readonly DocAnchorReplacement[];
  readonly approvedBy: {
    readonly id: string;
    readonly name: string;
    readonly kind: 'human' | 'agent';
  };
  readonly triggerQuestionId?: string;
}

export interface RuntimeSpecAmendmentResult {
  readonly amendmentId: string;
  readonly newSpecVersion: string;
  readonly gitSpecRefSha: string | null;
  readonly updatedFiles: readonly string[];
  readonly invalidationPlan: IncrementalInvalidationPlan;
  readonly elapsedMs: number;
  readonly gitSnapshotMs: number;
  readonly revision: number;
  readonly uncheckedTaskIds: readonly string[];
  readonly fencedTaskIds: readonly string[];
}

export interface RollbackRuntimeSpecAmendmentInput {
  readonly workflowId: string;
  readonly targetAmendmentId?: string;
  readonly targetRevision?: number;
  readonly targetSpecRefSha?: string;
  readonly sessionId?: string;
  readonly reason?: string;
  readonly approvedBy: {
    readonly id: string;
    readonly name: string;
    readonly kind: 'human' | 'agent';
  };
}

export interface RollbackRuntimeSpecAmendmentResult {
  readonly amendmentId: string;
  readonly revertedToAmendmentId: string;
  readonly revertedToRevision: number;
  readonly restoredSpecVersion: string;
  readonly gitSpecRefSha: string | null;
  readonly restoredFiles: readonly string[];
  readonly removedFiles: readonly string[];
  readonly invalidationPlan: IncrementalInvalidationPlan;
  readonly elapsedMs: number;
  readonly gitSnapshotMs: number;
  readonly revision: number;
  readonly fencedTaskIds: readonly string[];
}

export interface RuntimeAmendmentDeps {
  readonly db: DatabaseSync;
  readonly getWorkflow: (workflowId: string) => RequirementSpecWorkflow;
  readonly saveWorkflow: (
    workflow: RequirementSpecWorkflow,
  ) => RequirementSpecWorkflow;
}

const DOC_HEADER_RE = /^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/;
const REQ_ID_RE = /\bREQ-[A-Za-z0-9_-]+\b/g;

export function resolveInsideChangeDir(
  workspacePath: string,
  changeId: string,
  rawRelPath: string,
): {readonly relPath: string; readonly absPath: string} {
  const safeChangeId = assertSafeGitChangeId(changeId);
  if (!rawRelPath || rawRelPath !== rawRelPath.trim()) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Leading or trailing whitespace is forbidden in path: "${rawRelPath}"`,
      400,
    );
  }
  const trimmed = rawRelPath;
  if (!trimmed || trimmed.includes('\0')) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Invalid empty or null-byte path: "${rawRelPath}"`,
      400,
    );
  }
  if (
    /^[a-zA-Z]:/.test(trimmed) ||
    trimmed.startsWith('\\\\') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    isAbsolute(trimmed)
  ) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Absolute or drive-prefixed path is forbidden: "${rawRelPath}"`,
      400,
    );
  }

  const rawSegments = trimmed.split(/[\\/]/);
  if (
    rawSegments.some(
      seg =>
        !seg || seg === '.' || seg === '..' || seg.toLowerCase() === '.git',
    )
  ) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Path traversal or invalid segment is forbidden: "${rawRelPath}"`,
      400,
    );
  }

  const normalized = rawSegments.join('/');
  if (!isSafeRelativeFilePath(normalized)) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Unsafe relative path: "${rawRelPath}"`,
      400,
    );
  }

  const expectedPrefix = `docs/changes/${safeChangeId}/`;
  if (
    !normalized.toLowerCase().startsWith(expectedPrefix.toLowerCase()) ||
    normalized.length <= expectedPrefix.length
  ) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Path "${rawRelPath}" must stay inside "${expectedPrefix}".`,
      400,
    );
  }

  const canonicalRel = expectedPrefix + normalized.slice(expectedPrefix.length);
  const root = resolve(workspacePath);
  const changeAbsDir = resolve(root, 'docs', 'changes', safeChangeId);
  const absPath = resolve(root, canonicalRel);
  const relFromChange = relative(changeAbsDir, absPath);
  if (
    !relFromChange ||
    relFromChange.startsWith('..') ||
    isAbsolute(relFromChange)
  ) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Resolved path escapes change package: "${rawRelPath}"`,
      400,
    );
  }

  if (existsSync(changeAbsDir)) {
    const realRoot = realpathSync.native(root);
    const realChangeDir = realpathSync.native(changeAbsDir);
    const expectedRealChangeDir = join(
      realRoot,
      'docs',
      'changes',
      safeChangeId,
    );
    if (relative(realChangeDir, expectedRealChangeDir) !== '') {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Change package directory resolves through an unsafe link: "${safeChangeId}"`,
        400,
      );
    }
  }

  let cursor = root;
  for (const part of canonicalRel.split('/')) {
    cursor = join(cursor, part);
    const st = lstatSync(cursor, {throwIfNoEntry: false});
    if (!st) break;
    if (st.isSymbolicLink() || (st.isFile() && st.nlink !== 1)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Linked path is forbidden inside change package: "${canonicalRel}"`,
        400,
      );
    }
  }

  return {relPath: canonicalRel, absPath};
}

function parseSemverParts(
  version: string,
): readonly [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a) ?? [0, 0, 0];
  const pb = parseSemverParts(b) ?? [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    if (pa[i]! !== pb[i]!) return pa[i]! - pb[i]!;
  }
  return 0;
}

function bumpPatchVersion(version: string): string {
  const parts = parseSemverParts(version);
  if (!parts) return '1.0.1';
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

function updateFrontmatterVersionAndTimestamp(
  markdown: string,
  options: {
    readonly bumpPatch: boolean;
    readonly forceStatus?: 'frozen' | 'draft';
    readonly updatedAt: string;
  },
): {readonly content: string; readonly version: string | null} {
  const normalized = normalizeLfUtf8(markdown);
  const match = DOC_HEADER_RE.exec(normalized);
  if (!match) return {content: normalized, version: null};

  let yaml = match[2]!;
  let version: string | null = null;
  const verMatch = /^version[ \t]*:[ \t]*['"]?(\d+\.\d+\.\d+)['"]?/m.exec(yaml);
  if (verMatch?.[1]) {
    version = options.bumpPatch ? bumpPatchVersion(verMatch[1]) : verMatch[1];
    if (options.bumpPatch) {
      yaml = yaml.replace(/^version[ \t]*:.*$/m, `version: ${version}`);
    }
  }
  if (options.forceStatus) {
    if (/^status[ \t]*:/m.test(yaml)) {
      yaml = yaml.replace(
        /^status[ \t]*:.*$/m,
        `status: ${options.forceStatus}`,
      );
    } else {
      yaml += `\nstatus: ${options.forceStatus}`;
    }
  }
  if (/^updated_at[ \t]*:/m.test(yaml)) {
    yaml = yaml.replace(
      /^updated_at[ \t]*:.*$/m,
      `updated_at: ${options.updatedAt}`,
    );
  } else {
    yaml += `\nupdated_at: ${options.updatedAt}`;
  }

  return {
    content: `${match[1]!}${yaml}${match[3]!}${normalized.slice(match[0].length)}`,
    version,
  };
}

function inferDocType(relInChange: string): ManagedDocType {
  const norm = relInChange.replace(/\\/g, '/').toLowerCase();
  const name = basename(norm);
  if (name === 'proposal.md') return 'proposal';
  if (name === 'prd.md') return 'prd';
  if (name === 'design.md') return 'design';
  if (
    name === 'spec.md' ||
    norm.startsWith('specs/') ||
    norm.includes('/specs/')
  )
    return 'spec';
  if (name === 'tasks.md' || name.endsWith('.tasks.md')) return 'tasks';
  if (name === 'test.md' || name.endsWith('.test.md')) return 'test';
  if (name === 'evidence.md') return 'evidence';
  return 'other';
}

function parseHeaderDependencies(
  yaml: string,
): Array<{readonly value: string; readonly offset: number}> {
  const dependencies: Array<{readonly value: string; readonly offset: number}> =
    [];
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
    if (key !== 'depends_on') continue;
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
  return dependencies;
}

function buildVersionLookup(
  safeChangeId: string,
  files: Map<string, string>,
): (ref: string) => string | undefined {
  const prefix = `docs/changes/${safeChangeId}/`;
  const lookup = new Map<string, string | null>();
  const register = (key: string, version: string) => {
    const prev = lookup.get(key);
    lookup.set(key, prev === undefined || prev === version ? version : null);
  };

  for (const [relPath, content] of files.entries()) {
    const {frontmatter} = parseDocFrontmatter(content);
    const version = frontmatter?.version;
    if (!version || !parseSemverParts(version)) continue;
    const relInChange = relPath.startsWith(prefix)
      ? relPath.slice(prefix.length)
      : relPath;
    const lowerInChange = relInChange.toLowerCase();
    const docType = frontmatter.type ?? inferDocType(relInChange);

    register(lowerInChange, version);
    register(relPath.toLowerCase(), version);
    register(basename(lowerInChange, '.md'), version);
    if (!lookup.has(docType)) lookup.set(docType, version);
    const id = frontmatter.id?.trim().toLowerCase();
    if (id && !/[\\/]/.test(id)) register(id, version);
  }

  return (ref: string) => {
    const key = ref.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    return lookup.get(key) ?? undefined;
  };
}

function syncDownstreamDependsOn(
  safeChangeId: string,
  files: Map<string, string>,
  updatedAt: string,
): void {
  const maxPasses = Math.max(2, files.size + 1);
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const findVersion = buildVersionLookup(safeChangeId, files);
    let changed = false;

    for (const [relPath, raw] of files.entries()) {
      const match = DOC_HEADER_RE.exec(raw);
      if (!match) continue;
      let yaml = match[2]!;
      const deps = parseHeaderDependencies(yaml);
      let yamlChanged = false;

      for (const {value, offset} of deps.reverse()) {
        const pin = /^([^@]+)@\s*(\d+\.\d+\.\d+)$/.exec(value);
        if (!pin) continue;
        const ref = pin[1]!.trim();
        const oldVer = pin[2]!;
        const latest = findVersion(ref);
        if (!latest || latest === oldVer) continue;
        const end = offset + value.length;
        yaml = yaml.slice(0, end - oldVer.length) + latest + yaml.slice(end);
        yamlChanged = true;
      }

      if (yamlChanged) {
        if (/^updated_at[ \t]*:/m.test(yaml)) {
          yaml = yaml.replace(
            /^updated_at[ \t]*:.*$/m,
            `updated_at: ${updatedAt}`,
          );
        } else {
          yaml += `\nupdated_at: ${updatedAt}`;
        }
        files.set(
          relPath,
          `${match[1]!}${yaml}${match[3]!}${raw.slice(match[0].length)}`,
        );
        changed = true;
      }
    }

    if (!changed) break;
  }
}

function setTaskCheckboxesInMarkdown(
  rawTasks: string,
  changeId: string,
  taskIdsToUncheck: ReadonlySet<string>,
): {readonly content: string; readonly uncheckedTaskIds: readonly string[]} {
  if (taskIdsToUncheck.size === 0) {
    return {content: rawTasks, uncheckedTaskIds: []};
  }
  const normalized = normalizeLfUtf8(rawTasks);
  const {body} = parseDocFrontmatter(normalized);
  const headerLen = normalized.length - body.length;
  let lineOffset = 0;
  for (let i = 0; i < headerLen; i += 1) {
    if (normalized.charCodeAt(i) === 10) lineOffset += 1;
  }

  const parsed = parseTasksMarkdown(body, changeId);
  const lines = normalized.split('\n');
  const unchecked: string[] = [];

  for (const task of parsed.tasks) {
    if (!task.checked || !taskIdsToUncheck.has(task.id)) continue;
    const fileLineIdx = task.lineNumber + lineOffset - 1;
    const line = lines[fileLineIdx];
    if (line === undefined) continue;
    const nextLine = line.replace(/^(\s*-\s*)\[[xX]\]/, '$1[ ]');
    if (nextLine !== line) {
      lines[fileLineIdx] = nextLine;
      unchecked.push(task.id);
    }
  }

  return {content: lines.join('\n'), uncheckedTaskIds: unchecked};
}

function collectInvalidationTasks(
  changeId: string,
  beforeTasksMd: string | undefined,
  afterTasksMd: string | undefined,
): readonly IncrementalInvalidationTask[] {
  const afterParsed = afterTasksMd
    ? parseTasksMarkdown(parseDocFrontmatter(afterTasksMd).body, changeId)
    : null;
  const beforeParsed = beforeTasksMd
    ? parseTasksMarkdown(parseDocFrontmatter(beforeTasksMd).body, changeId)
    : null;
  const beforeReqMap = new Map<string, readonly string[]>();
  if (beforeParsed) {
    for (const task of beforeParsed.tasks) {
      beforeReqMap.set(task.id, task.reqIds);
    }
  }

  const sourceTasks = afterParsed?.tasks.length
    ? afterParsed.tasks
    : (beforeParsed?.tasks ?? []);
  const topTasks = sourceTasks.filter(t => !t.parentId);
  const activeList = topTasks.length > 0 ? topTasks : sourceTasks;

  return activeList.map(task => {
    const mergedReqs = [
      ...new Set([...(beforeReqMap.get(task.id) ?? []), ...task.reqIds]),
    ];
    const mergedDeps = task.parentId
      ? [...new Set([...task.deps, task.parentId])]
      : [...task.deps];
    return {
      taskId: task.id,
      reqIds: mergedReqs,
      deps: mergedDeps,
    };
  });
}

function syncDerivedTaskCardsInMemory(input: {
  readonly safeChangeId: string;
  readonly files: Map<string, string>;
  readonly greenCutoffTaskIds: ReadonlySet<string>;
  readonly directlyPatchedFiles: ReadonlySet<string>;
  readonly priorDerivedTaskCards?: Readonly<Record<string, string>>;
  readonly updatedAt: string;
}): Readonly<Record<string, string>> {
  const prefix = `docs/changes/${input.safeChangeId}/`;
  const tasksRel = `${prefix}tasks.md`;
  const tasksMd = input.files.get(tasksRel);
  const nextDerived = {...(input.priorDerivedTaskCards ?? {})};
  if (!tasksMd) return nextDerived;

  const parsed = parseTasksMarkdown(
    parseDocFrontmatter(tasksMd).body,
    input.safeChangeId,
  );
  const cardToTaskId = new Map<string, string>();
  for (const task of parsed.tasks) {
    if (task.parentId) continue;
    cardToTaskId.set(taskCardFile(task.id, task.specFile), task.id);
  }

  const updates = taskCardUpdates(tasksMd, input.safeChangeId, file => {
    const relPath = prefix + file;
    const existing = input.files.get(relPath);
    if (existing === undefined) return undefined;
    const saved = nextDerived[relPath];
    const generated =
      saved === taskCardDigest(existing) ||
      saved === sha256NormalizedUtf8(existing);
    // Allow synchronizeCard to run on frozen custom cards by temporarily passing draft status.
    const draftShim = generated
      ? existing
      : existing.replace(/^status[ \t]*:[ \t]*frozen$/m, 'status: draft');
    return {content: draftShim, generated};
  });

  const stripTimestamp = (value: string) =>
    normalizeLfUtf8(value).replace(/^updated_at:[^\n]*$/m, '');

  for (const update of updates) {
    const taskId = cardToTaskId.get(update.file);
    const relPath = prefix + update.file;
    if (
      taskId &&
      input.greenCutoffTaskIds.has(taskId) &&
      !input.directlyPatchedFiles.has(relPath)
    ) {
      continue;
    }

    const existing = input.files.get(relPath);
    const frozenDraft = updateFrontmatterVersionAndTimestamp(update.content, {
      bumpPatch: false,
      forceStatus: 'frozen',
      updatedAt: input.updatedAt,
    }).content;

    if (
      existing !== undefined &&
      stripTimestamp(existing) === stripTimestamp(frozenDraft)
    ) {
      continue;
    }

    const finalCard =
      existing !== undefined
        ? updateFrontmatterVersionAndTimestamp(frozenDraft, {
            bumpPatch: true,
            forceStatus: 'frozen',
            updatedAt: input.updatedAt,
          }).content
        : frozenDraft;

    input.files.set(relPath, normalizeLfUtf8(finalCard));
    if (update.generated) {
      nextDerived[relPath] = taskCardDigest(finalCard);
    }
  }

  return nextDerived;
}

function copyDirectoryMarkdownSnapshot(srcDir: string, dstDir: string): void {
  mkdirSync(dstDir, {recursive: true});
  for (const entry of readdirSync(srcDir)) {
    const srcPath = join(srcDir, entry);
    const dstPath = join(dstDir, entry);
    let st;
    try {
      st = lstatSync(srcPath);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      copyDirectoryMarkdownSnapshot(srcPath, dstPath);
    } else if (st.isFile() && entry.toLowerCase().endsWith('.md')) {
      copyFileSync(srcPath, dstPath);
    }
  }
}

function collectNormalizedChangeDirFiles(
  shadowRoot: string,
  safeChangeId: string,
): Map<string, string> {
  const files = listChangePackageFiles(shadowRoot, safeChangeId);
  const out = new Map<string, string>();
  for (const relPath of files) {
    out.set(
      relPath,
      normalizeLfUtf8(readFileSync(join(shadowRoot, relPath), 'utf8')),
    );
  }
  return out;
}

function extractReqIdSet(text: string): Set<string> {
  const hits = text.match(REQ_ID_RE) ?? [];
  const out = new Set<string>();
  for (const hit of hits) {
    const upper = hit.toUpperCase();
    if (upper !== 'REQ-ID') out.add(upper);
  }
  return out;
}

function validatePrdReqConsistency(input: {
  readonly safeChangeId: string;
  readonly beforeFiles: Map<string, string>;
  readonly candidateFiles: Map<string, string>;
  readonly removedReqIds: readonly string[];
}): void {
  const prefix = `docs/changes/${input.safeChangeId}/`;
  const prdRel = `${prefix}prd.md`;
  const beforePrd = input.beforeFiles.get(prdRel);
  const afterPrd = input.candidateFiles.get(prdRel);
  if (!beforePrd || !afterPrd || beforePrd === afterPrd) return;

  const beforePrdReqs = extractReqIdSet(beforePrd);
  const afterPrdReqs = extractReqIdSet(afterPrd);
  const removedUpper = new Set(input.removedReqIds.map(r => r.toUpperCase()));

  const tasksText = input.candidateFiles.get(`${prefix}tasks.md`) ?? '';
  const testText = input.candidateFiles.get(`${prefix}test.md`) ?? '';
  const specTexts = [...input.candidateFiles.entries()]
    .filter(
      ([p]) => p === `${prefix}spec.md` || p.startsWith(`${prefix}specs/`),
    )
    .map(([, c]) => c)
    .join('\n');

  const taskReqs = extractReqIdSet(tasksText);
  const testReqs = extractReqIdSet(testText);
  const specReqs = extractReqIdSet(specTexts);

  const newlyUntracked: string[] = [];
  for (const req of afterPrdReqs) {
    if (beforePrdReqs.has(req)) continue;
    if (!taskReqs.has(req) || (testText && !testReqs.has(req))) {
      newlyUntracked.push(req);
    }
  }
  if (newlyUntracked.length > 0) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Amendment introduced untracked REQ-ID(s) in prd.md: ${newlyUntracked.join(', ')}.`,
      400,
    );
  }

  const droppedStillReferenced: string[] = [];
  for (const req of beforePrdReqs) {
    if (afterPrdReqs.has(req) || removedUpper.has(req)) continue;
    if (specReqs.has(req) || taskReqs.has(req)) {
      droppedStillReferenced.push(req);
    }
  }
  if (droppedStillReferenced.length > 0) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Amendment dropped REQ-ID(s) from prd.md while still referenced by spec/tasks: ${droppedStillReferenced.join(', ')}.`,
      400,
    );
  }
}

function verifyCandidateInShadowWorkspace(input: {
  readonly workspacePath: string;
  readonly safeChangeId: string;
  readonly beforeFiles: Map<string, string>;
  readonly candidateFiles: Map<string, string>;
  readonly removedReqIds: readonly string[];
}): {
  readonly healedFiles: Map<string, string>;
  readonly consistencySummary: string;
} {
  validatePrdReqConsistency({
    safeChangeId: input.safeChangeId,
    beforeFiles: input.beforeFiles,
    candidateFiles: input.candidateFiles,
    removedReqIds: input.removedReqIds,
  });

  const shadowRoot = mkdtempSync(join(tmpdir(), 'harnessless-amend-verify-'));
  try {
    const shadowDocsDir = join(shadowRoot, 'docs');
    const shadowChangesDir = join(shadowDocsDir, 'changes');
    const shadowChangeDir = join(shadowChangesDir, input.safeChangeId);
    mkdirSync(shadowChangeDir, {recursive: true});

    const sourceDocsDir = join(input.workspacePath, 'docs');
    for (const baselineName of BASELINE_FILENAMES) {
      const fromDocs = join(sourceDocsDir, baselineName);
      const fromRoot = join(input.workspacePath, baselineName);
      const src = existsSync(fromDocs)
        ? fromDocs
        : existsSync(fromRoot)
          ? fromRoot
          : null;
      if (src && lstatSync(src).isFile()) {
        copyFileSync(src, join(shadowDocsDir, baselineName));
      }
    }

    const sourceChangesDir = join(sourceDocsDir, 'changes');
    if (existsSync(sourceChangesDir)) {
      for (const entry of readdirSync(sourceChangesDir, {
        withFileTypes: true,
      })) {
        if (!entry.isDirectory() || entry.name === input.safeChangeId) continue;
        copyDirectoryMarkdownSnapshot(
          join(sourceChangesDir, entry.name),
          join(shadowChangesDir, entry.name),
        );
      }
    }

    for (const [relPath, content] of input.candidateFiles.entries()) {
      const targetPath = join(shadowRoot, relPath);
      mkdirSync(dirname(targetPath), {recursive: true});
      // Ephemeral shadow verification sandbox does not need per-file fsync.
      writeFileSync(targetPath, normalizeLfUtf8(content), 'utf8');
    }

    const heal = healConsistencyGate(shadowChangeDir, {
      maxPasses: 2,
      checkSiblingChanges: true,
    });
    if (!heal.report.ok) {
      const details = heal.report.issues
        .filter(i => i.severity === 'error')
        .slice(0, 8)
        .map(i => `${i.code} [${i.file}]: ${i.message}`)
        .join(' | ');
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Runtime spec amendment failed consistency gate: ${details || heal.report.summary}`,
        400,
      );
    }

    const tierB = runTierBProjectConsistency(shadowRoot);
    if (!tierB.ok) {
      const details = tierB.collisions
        .map(c => `${c.kind} (${c.key}): ${c.detail}`)
        .join(' | ');
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Runtime spec amendment failed project-wide REQ-ID consistency: ${details}`,
        400,
      );
    }

    const healedFiles = collectNormalizedChangeDirFiles(
      shadowRoot,
      input.safeChangeId,
    );
    return {
      healedFiles,
      consistencySummary: heal.report.summary,
    };
  } finally {
    rmSync(shadowRoot, {recursive: true, force: true});
  }
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as {readonly name?: string} | undefined;
  return Boolean(row?.name);
}

function resolveSpecVersion(
  safeChangeId: string,
  files: Map<string, string>,
  priorityRelPaths: readonly string[],
): string {
  const prefix = `docs/changes/${safeChangeId}/`;
  const versions: string[] = [];
  for (const relPath of priorityRelPaths) {
    const content = files.get(relPath);
    if (!content) continue;
    const ver = parseDocFrontmatter(content).frontmatter?.version;
    if (ver && parseSemverParts(ver)) versions.push(ver);
  }
  if (versions.length === 0) {
    for (const name of ['spec.md', 'prd.md', 'tasks.md', 'proposal.md']) {
      const content = files.get(`${prefix}${name}`);
      if (!content) continue;
      const ver = parseDocFrontmatter(content).frontmatter?.version;
      if (ver && parseSemverParts(ver)) versions.push(ver);
    }
  }
  if (versions.length === 0) return '1.0.0';
  versions.sort((a, b) => compareSemver(b, a));
  return versions[0]!;
}

function applyInvalidationDbSideEffects(input: {
  readonly db: DatabaseSync;
  readonly workflow: RequirementSpecWorkflow;
  readonly invalidationPlan: IncrementalInvalidationPlan;
  readonly amendmentId: string;
  readonly newSpecVersion: string;
  readonly now: string;
  readonly updateTaskStatuses: boolean;
}): {readonly fencedTaskIds: readonly string[]} {
  const fencedTaskIds: string[] = [];
  const bindingByCode = new Map(
    (input.workflow.taskBindings ?? []).map(b => [b.code, b.taskId]),
  );

  const expandIds = (codes: readonly string[]): string[] => {
    const set = new Set<string>();
    for (const code of codes) {
      set.add(code);
      const boundId = bindingByCode.get(code);
      if (boundId) set.add(boundId);
    }
    return [...set];
  };

  const pausedIds = expandIds(input.invalidationPlan.pausedOnSpecTaskIds);
  const abortedIds = expandIds(input.invalidationPlan.abortedScopeCutTaskIds);

  if (tableExists(input.db, 'orch_dispatch_outbox')) {
    const fenceTaskOutbox = (
      taskId: string,
      priorNextState: 'interrupted' | 'cancelled',
    ) => {
      const activeRows = input.db
        .prepare(
          `SELECT dispatch_id, dispatch_epoch, file_scope_json, launch_strike_count
           FROM orch_dispatch_outbox
           WHERE task_id = ? AND outbox_state IN ('queued', 'running', 'unverifiable')
           ORDER BY dispatch_epoch DESC`,
        )
        .all(taskId) as Array<{
        readonly dispatch_id: string;
        readonly dispatch_epoch: number;
        readonly file_scope_json: string;
        readonly launch_strike_count: number;
      }>;
      if (activeRows.length === 0) return;

      const maxRow = input.db
        .prepare(
          'SELECT MAX(dispatch_epoch) AS max_epoch FROM orch_dispatch_outbox WHERE task_id = ?',
        )
        .get(taskId) as {readonly max_epoch?: number | null} | undefined;
      const nextEpoch = Number(maxRow?.max_epoch ?? 0) + 1;
      const latestActive = activeRows[0]!;

      for (const row of activeRows) {
        input.db
          .prepare(
            `UPDATE orch_dispatch_outbox
             SET outbox_state = ?, process_state = 'destroyed', updated_at = ?
             WHERE dispatch_id = ?`,
          )
          .run(priorNextState, input.now, row.dispatch_id);
      }

      // Insert a settled epoch+1 fence record so stale worker heartbeats/settlements fail with EPOCH_STALE
      // while allowing DispatchOutboxFencing.enqueueDispatch to re-dispatch cleanly.
      input.db
        .prepare(
          `INSERT INTO orch_dispatch_outbox (
            dispatch_id, task_id, parent_dispatch_id, retry_of_dispatch_id,
            dispatch_epoch, spec_version, file_scope_json, outbox_state,
            settled_outcome, process_state, launch_strike_count, circuit_broken,
            last_heartbeat_at, created_at, updated_at
          ) VALUES (?, ?, NULL, ?, ?, ?, ?, 'ended', 'failed', 'destroyed', ?, 0, ?, ?, ?)`,
        )
        .run(
          `DSP-FENCE-${randomUUID().slice(0, 8)}`,
          taskId,
          latestActive.dispatch_id,
          nextEpoch,
          input.newSpecVersion,
          latestActive.file_scope_json || '[]',
          Number(latestActive.launch_strike_count ?? 0),
          input.now,
          input.now,
          input.now,
        );
      fencedTaskIds.push(taskId);
    };

    for (const id of pausedIds) fenceTaskOutbox(id, 'interrupted');
    for (const id of abortedIds) fenceTaskOutbox(id, 'cancelled');
  }

  if (
    input.updateTaskStatuses &&
    tableExists(input.db, 'v4_engineering_tasks')
  ) {
    const matchEngineeringTasks = (codes: readonly string[]) => {
      const matched = new Map<
        string,
        {
          readonly id: string;
          readonly status: string;
          readonly dispatch_status: string;
          readonly context_json: string | null;
        }
      >();
      const rows = input.db
        .prepare(
          `SELECT id, title, status, dispatch_status, context_json
           FROM v4_engineering_tasks
           WHERE linked_entity_type = 'change_spec' AND linked_entity_id = ?`,
        )
        .all(input.workflow.changeId) as Array<{
        readonly id: string;
        readonly title: string;
        readonly status: string;
        readonly dispatch_status: string;
        readonly context_json: string | null;
      }>;
      const codeSet = new Set(codes);
      const boundIdSet = new Set(
        codes
          .map(code => bindingByCode.get(code))
          .filter((v): v is string => Boolean(v)),
      );
      for (const row of rows) {
        const titlePrefix = /^\[([^\]]+)\]/.exec(row.title)?.[1];
        if (
          boundIdSet.has(row.id) ||
          codeSet.has(row.id) ||
          (titlePrefix && codeSet.has(titlePrefix))
        ) {
          matched.set(row.id, row);
        }
      }
      return [...matched.values()];
    };

    for (const task of matchEngineeringTasks(
      input.invalidationPlan.pausedOnSpecTaskIds,
    )) {
      let contextObj: Record<string, unknown> = {};
      if (task.context_json) {
        try {
          const parsed = JSON.parse(task.context_json) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            contextObj = parsed as Record<string, unknown>;
          }
        } catch {
          contextObj = {};
        }
      }
      contextObj.needsReverify = true;
      contextObj.specAmendmentId = input.amendmentId;
      contextObj.specVersion = input.newSpecVersion;

      const nextStatus =
        task.status === 'done' || task.status === 'in_review'
          ? 'open'
          : task.status;
      const nextDispatchStatus =
        task.dispatch_status === 'running' || task.dispatch_status === 'queued'
          ? 'interrupted'
          : 'idle';

      input.db
        .prepare(
          `UPDATE v4_engineering_tasks
           SET status = ?, dispatch_status = ?, context_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextStatus,
          nextDispatchStatus,
          JSON.stringify(contextObj),
          input.now,
          task.id,
        );
    }

    const hasArchivedTable = tableExists(input.db, 'v4_suite_archived_tasks');
    for (const task of matchEngineeringTasks(
      input.invalidationPlan.abortedScopeCutTaskIds,
    )) {
      input.db
        .prepare(
          `UPDATE v4_engineering_tasks
           SET status = 'blocked', dispatch_status = 'cancelled', updated_at = ?
           WHERE id = ?`,
        )
        .run(input.now, task.id);
      if (hasArchivedTable) {
        input.db
          .prepare(
            'INSERT OR IGNORE INTO v4_suite_archived_tasks (task_id) VALUES (?)',
          )
          .run(task.id);
      }
    }
  }

  if (input.updateTaskStatuses && tableExists(input.db, 'orch_tasks')) {
    for (const id of pausedIds) {
      input.db
        .prepare(
          `UPDATE orch_tasks
           SET status = 'ready', completed_at = NULL
           WHERE id = ? AND status = 'completed'`,
        )
        .run(id);
    }
    for (const id of abortedIds) {
      input.db
        .prepare("UPDATE orch_tasks SET status = 'blocked' WHERE id = ?")
        .run(id);
    }
  }

  return {fencedTaskIds: [...new Set(fencedTaskIds)]};
}

function sha256RawUtf8(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function computeDiskFileDigests(
  workspacePath: string,
  relPaths: readonly string[],
): SpecFrozenFileDigest[] {
  return [...relPaths].sort().map(relPath => {
    const raw = readFileSync(join(workspacePath, relPath), 'utf8');
    return {
      relPath,
      sha256: sha256RawUtf8(raw),
      bytes: Buffer.byteLength(raw, 'utf8'),
    };
  });
}

function verifyRealDiskIntegrity(input: {
  readonly workspacePath: string;
  readonly manifest: SpecFreezeManifest;
  readonly checkedAt: string;
}): {
  readonly integrity: SpecFreezeIntegrity;
  readonly report: ReturnType<typeof runConsistencyGate> | null;
} {
  const missingFiles: string[] = [];
  const modifiedFiles: string[] = [];

  for (const digest of input.manifest.files) {
    const absPath = join(input.workspacePath, digest.relPath);
    if (!packageEntry(input.workspacePath, digest.relPath)) {
      missingFiles.push(digest.relPath);
      continue;
    }
    const raw = readFileSync(absPath, 'utf8');
    if (sha256RawUtf8(raw) !== digest.sha256) {
      modifiedFiles.push(digest.relPath);
    }
  }

  const changeAbsDir = join(input.workspacePath, input.manifest.changeDir);
  const report =
    !missingFiles.length &&
    packageEntry(input.workspacePath, input.manifest.changeDir, true)
      ? runConsistencyGate(changeAbsDir, {checkSiblingChanges: true})
      : null;
  const consistencyOk = report?.ok === true;
  const ok =
    missingFiles.length === 0 && modifiedFiles.length === 0 && consistencyOk;
  const summary = ok
    ? `Frozen intact (${input.manifest.files.length} files verified)`
    : [
        missingFiles.length > 0 ? `missing: ${missingFiles.join(', ')}` : '',
        modifiedFiles.length > 0 ? `modified: ${modifiedFiles.join(', ')}` : '',
        !consistencyOk
          ? `consistency: ${report?.summary ?? 'missing change dir'}`
          : '',
      ]
        .filter(Boolean)
        .join(' | ');

  return {
    report,
    integrity: {
      ok,
      status: ok ? 'intact' : 'drifted',
      checkedAt: input.checkedAt,
      missingFiles,
      modifiedFiles,
      consistencyOk,
      summary,
    },
  };
}

function restoreDiskBackup(input: {
  readonly workspacePath: string;
  readonly safeChangeId: string;
  readonly backupBuffers: ReadonlyMap<string, Buffer>;
  readonly createdRelPaths: readonly string[];
}): void {
  const backupKeys = new Set(
    [...input.backupBuffers.keys()].map(p =>
      process.platform === 'win32' ? p.toLowerCase() : p,
    ),
  );
  for (const created of input.createdRelPaths) {
    const key = process.platform === 'win32' ? created.toLowerCase() : created;
    if (backupKeys.has(key)) continue;
    try {
      const resolved = resolveInsideChangeDir(
        input.workspacePath,
        input.safeChangeId,
        created,
      );
      if (existsSync(resolved.absPath)) unlinkSync(resolved.absPath);
    } catch {
      // Best-effort cleanup of newly created files during rollback.
    }
  }
  for (const [relPath, buf] of input.backupBuffers.entries()) {
    try {
      const resolved = resolveInsideChangeDir(
        input.workspacePath,
        input.safeChangeId,
        relPath,
      );
      mkdirSync(dirname(resolved.absPath), {recursive: true});
      atomicWriteFileSync(resolved.absPath, buf);
    } catch {
      // Best-effort restoration of prior disk bytes.
    }
  }
}

function syncTaskStatusesAfterRollback(input: {
  readonly db: DatabaseSync;
  readonly workflow: RequirementSpecWorkflow;
  readonly restoredTasksMd: string | undefined;
  readonly affectedTaskIds: readonly string[];
  readonly now: string;
}): void {
  if (!input.restoredTasksMd || input.affectedTaskIds.length === 0) return;
  const parsed = parseTasksMarkdown(
    parseDocFrontmatter(input.restoredTasksMd).body,
    input.workflow.changeId,
  );
  const checkedByCode = new Map<string, boolean>();
  for (const task of parsed.tasks) {
    if (!task.parentId) checkedByCode.set(task.id, task.checked);
  }
  const bindingByCode = new Map(
    (input.workflow.taskBindings ?? []).map(b => [b.code, b.taskId]),
  );
  const affectedSet = new Set(input.affectedTaskIds);

  if (tableExists(input.db, 'v4_engineering_tasks')) {
    const rows = input.db
      .prepare(
        `SELECT id, title, context_json
         FROM v4_engineering_tasks
         WHERE linked_entity_type = 'change_spec' AND linked_entity_id = ?`,
      )
      .all(input.workflow.changeId) as Array<{
      readonly id: string;
      readonly title: string;
      readonly context_json: string | null;
    }>;
    const hasArchivedTable = tableExists(input.db, 'v4_suite_archived_tasks');

    for (const row of rows) {
      let matchedCode: string | undefined;
      for (const [code, boundId] of bindingByCode.entries()) {
        if (boundId === row.id) {
          matchedCode = code;
          break;
        }
      }
      if (!matchedCode) {
        matchedCode = /^\[([^\]]+)\]/.exec(row.title)?.[1];
      }
      if (!matchedCode || !affectedSet.has(matchedCode)) continue;
      const isChecked = checkedByCode.get(matchedCode);
      if (isChecked === undefined) continue;

      let contextObj: Record<string, unknown> = {};
      if (row.context_json) {
        try {
          const parsedCtx = JSON.parse(row.context_json) as unknown;
          if (
            parsedCtx &&
            typeof parsedCtx === 'object' &&
            !Array.isArray(parsedCtx)
          ) {
            contextObj = parsedCtx as Record<string, unknown>;
          }
        } catch {
          contextObj = {};
        }
      }
      delete contextObj.needsReverify;
      delete contextObj.specAmendmentId;

      input.db
        .prepare(
          `UPDATE v4_engineering_tasks
           SET status = ?, dispatch_status = ?, context_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          isChecked ? 'done' : 'open',
          isChecked ? 'succeeded' : 'idle',
          JSON.stringify(contextObj),
          input.now,
          row.id,
        );
      if (hasArchivedTable) {
        input.db
          .prepare('DELETE FROM v4_suite_archived_tasks WHERE task_id = ?')
          .run(row.id);
      }
    }
  }

  if (tableExists(input.db, 'orch_tasks')) {
    for (const code of affectedSet) {
      const isChecked = checkedByCode.get(code);
      if (isChecked === undefined) continue;
      const ids = new Set<string>([code]);
      const boundId = bindingByCode.get(code);
      if (boundId) ids.add(boundId);
      for (const id of ids) {
        input.db
          .prepare(
            `UPDATE orch_tasks
             SET status = ?, completed_at = ?
             WHERE id = ?`,
          )
          .run(
            isChecked ? 'completed' : 'ready',
            isChecked ? input.now : null,
            id,
          );
      }
    }
  }
}

function rebuildDerivedTaskCardsFromFiles(
  safeChangeId: string,
  files: ReadonlyMap<string, string>,
): Readonly<Record<string, string>> {
  const prefix = `docs/changes/${safeChangeId}/tasks/`;
  const rebuilt: Record<string, string> = {};
  for (const [relPath, content] of files.entries()) {
    if (
      relPath.toLowerCase().startsWith(prefix.toLowerCase()) &&
      relPath.toLowerCase().endsWith('.md')
    ) {
      rebuilt[relPath] = taskCardDigest(content);
    }
  }
  return rebuilt;
}

function mapToRecord(map: Map<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of [...map.keys()].sort()) {
    out[key] = map.get(key) ?? '';
  }
  return out;
}

function ensureBaselineHistorySnapshot(input: {
  readonly db: DatabaseSync;
  readonly workflow: RequirementSpecWorkflow;
  readonly sessionId: string;
  readonly beforeFiles: Map<string, string>;
  readonly approvedBy: RuntimeSpecAmendmentInput['approvedBy'];
}): void {
  const existing = listSpecHistorySnapshots(input.db, input.workflow.changeId, {
    workflowId: input.workflow.id,
    limit: 1,
  });
  if (existing.length > 0) return;

  const baseVersion = resolveSpecVersion(
    input.workflow.changeId,
    input.beforeFiles,
    [],
  );
  captureSpecHistorySnapshot({
    db: input.db,
    workspacePath: input.workflow.workspacePath,
    workflowId: input.workflow.id,
    sessionId: input.sessionId,
    changeId: input.workflow.changeId,
    amendmentId: `baseline-${input.workflow.changeId}`,
    kind: 'baseline',
    summary: 'Initial frozen specification baseline snapshot',
    specVersion: baseVersion,
    docRelPaths: [...input.beforeFiles.keys()].sort(),
    affectedReqIds: [],
    invalidationPlan: null,
    freezeManifest: input.workflow.freezeManifest,
    derivedTaskCards: input.workflow.derivedTaskCards ?? {},
    files: mapToRecord(input.beforeFiles),
    beforePrimaryMarkdown:
      input.beforeFiles.get(`docs/changes/${input.workflow.changeId}/prd.md`) ??
      '',
    afterPrimaryMarkdown:
      input.beforeFiles.get(`docs/changes/${input.workflow.changeId}/prd.md`) ??
      '',
    approvedBy: input.approvedBy,
    createdAt:
      input.workflow.freezeManifest?.frozenAt ?? input.workflow.updatedAt,
  });
}

export function applyRuntimeSpecAmendmentCore(
  deps: RuntimeAmendmentDeps,
  input: RuntimeSpecAmendmentInput,
): {
  readonly result: RuntimeSpecAmendmentResult;
  readonly workflow: RequirementSpecWorkflow;
} {
  const startedAt = performance.now();
  const workflow = deps.getWorkflow(input.workflowId);
  if (
    !workflow.freezeManifest ||
    (workflow.status !== 'frozen' && workflow.status !== 'handed_off')
  ) {
    throw new ForgeError(
      'CONFLICT',
      `Runtime spec amendment requires a frozen workflow (current status=${workflow.status}).`,
      409,
    );
  }
  if (!workflow.integrity?.ok) {
    throw new ForgeError(
      'CONFLICT',
      `Cannot apply runtime spec amendment to a drifted package: ${workflow.integrity?.summary ?? 'unknown drift'}`,
      409,
    );
  }
  if (!input.summary.trim()) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Amendment summary must not be empty.',
      400,
    );
  }
  if (!input.sessionId.trim()) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Amendment sessionId must not be empty.',
      400,
    );
  }
  if (
    !input.approvedBy?.id?.trim() ||
    !input.approvedBy?.name?.trim() ||
    (input.approvedBy.kind !== 'human' && input.approvedBy.kind !== 'agent')
  ) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Amendment requires a valid approvedBy actor (id, name, kind).',
      400,
    );
  }
  if (!input.patches.length) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'At least one document anchor patch is required.',
      400,
    );
  }

  const safeChangeId = assertSafeGitChangeId(workflow.changeId);
  const resolvedPatches = input.patches.map(patch => {
    const resolved = resolveInsideChangeDir(
      workflow.workspacePath,
      safeChangeId,
      patch.relPath,
    );
    const beforeExcerpt = normalizeLfUtf8(patch.beforeExcerpt);
    const afterExcerpt = normalizeLfUtf8(patch.afterExcerpt);
    if (!beforeExcerpt) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Patch beforeExcerpt for ${resolved.relPath} must not be empty.`,
        400,
      );
    }
    if (beforeExcerpt === afterExcerpt) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Patch for ${resolved.relPath} makes no change (beforeExcerpt === afterExcerpt).`,
        400,
      );
    }
    return {
      relPath: resolved.relPath,
      absPath: resolved.absPath,
      beforeExcerpt,
      afterExcerpt,
    };
  });

  const existingDiskRelPaths = listChangePackageFiles(
    workflow.workspacePath,
    safeChangeId,
  );
  const beforeDiskBuffers = new Map<string, Buffer>();
  const beforeFiles = new Map<string, string>();
  for (const relPath of existingDiskRelPaths) {
    const rawBuf = readFileSync(join(workflow.workspacePath, relPath));
    beforeDiskBuffers.set(relPath, rawBuf);
    beforeFiles.set(relPath, normalizeLfUtf8(rawBuf.toString('utf8')));
  }

  const candidateFiles = new Map(beforeFiles);
  const contentChangedFiles = new Set<string>();
  const directlyPatchedFiles = new Set<string>();

  for (const patch of resolvedPatches) {
    const current = candidateFiles.get(patch.relPath);
    if (current === undefined) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Patch target document does not exist in change package: ${patch.relPath}`,
        400,
      );
    }
    const firstIdx = current.indexOf(patch.beforeExcerpt);
    if (firstIdx < 0) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Anchor beforeExcerpt not found in ${patch.relPath}.`,
        400,
      );
    }
    const secondIdx = current.indexOf(patch.beforeExcerpt, firstIdx + 1);
    if (secondIdx >= 0) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Anchor beforeExcerpt matched multiple locations in ${patch.relPath}; provide a unique excerpt.`,
        400,
      );
    }
    const updated =
      current.slice(0, firstIdx) +
      patch.afterExcerpt +
      current.slice(firstIdx + patch.beforeExcerpt.length);
    candidateFiles.set(patch.relPath, updated);
    contentChangedFiles.add(patch.relPath);
    directlyPatchedFiles.add(patch.relPath);
  }

  const tasksRel = `docs/changes/${safeChangeId}/tasks.md`;
  const modifiedReqIds = [
    ...new Set(input.modifiedReqIds.map(r => r.trim()).filter(Boolean)),
  ];
  const addedReqIds = [
    ...new Set((input.addedReqIds ?? []).map(r => r.trim()).filter(Boolean)),
  ];
  const removedReqIds = [
    ...new Set((input.removedReqIds ?? []).map(r => r.trim()).filter(Boolean)),
  ];
  const affectedReqIds = [
    ...new Set([...modifiedReqIds, ...addedReqIds, ...removedReqIds]),
  ];

  const invalidationTasks = collectInvalidationTasks(
    safeChangeId,
    beforeFiles.get(tasksRel),
    candidateFiles.get(tasksRel),
  );
  const invalidationPlan = computeIncrementalInvalidation({
    tasks: invalidationTasks,
    modifiedReqIds,
    removedReqIds,
  });

  const now = new Date().toISOString();
  const tasksToUncheck = new Set([
    ...invalidationPlan.pausedOnSpecTaskIds,
    ...invalidationPlan.abortedScopeCutTaskIds,
  ]);
  let uncheckedTaskIds: readonly string[] = [];
  const candidateTasks = candidateFiles.get(tasksRel);
  if (candidateTasks !== undefined && tasksToUncheck.size > 0) {
    const toggled = setTaskCheckboxesInMarkdown(
      candidateTasks,
      safeChangeId,
      tasksToUncheck,
    );
    uncheckedTaskIds = toggled.uncheckedTaskIds;
    if (toggled.content !== candidateTasks) {
      candidateFiles.set(tasksRel, toggled.content);
      contentChangedFiles.add(tasksRel);
    }
  }

  for (const relPath of contentChangedFiles) {
    const raw = candidateFiles.get(relPath);
    if (raw === undefined) continue;
    const bumped = updateFrontmatterVersionAndTimestamp(raw, {
      bumpPatch: true,
      forceStatus: 'frozen',
      updatedAt: now,
    });
    candidateFiles.set(relPath, bumped.content);
  }

  const greenSet = new Set(invalidationPlan.greenCutoffTaskIds);
  const nextDerivedTaskCards = syncDerivedTaskCardsInMemory({
    safeChangeId,
    files: candidateFiles,
    greenCutoffTaskIds: greenSet,
    directlyPatchedFiles,
    priorDerivedTaskCards: workflow.derivedTaskCards,
    updatedAt: now,
  });

  syncDownstreamDependsOn(safeChangeId, candidateFiles, now);

  const {healedFiles, consistencySummary} = verifyCandidateInShadowWorkspace({
    workspacePath: workflow.workspacePath,
    safeChangeId,
    beforeFiles,
    candidateFiles,
    removedReqIds,
  });

  // Only after shadow consistency & Tier-B validation pass do we record baseline and touch disk.
  ensureBaselineHistorySnapshot({
    db: deps.db,
    workflow,
    sessionId: input.sessionId,
    beforeFiles,
    approvedBy: input.approvedBy,
  });

  const updatedFiles: string[] = [];
  const createdFiles: string[] = [];
  let savedWorkflow: RequirementSpecWorkflow;
  let amendmentId = '';
  let newSpecVersion = '1.0.0';
  let snapshotResult: ReturnType<typeof captureSpecHistorySnapshot>;
  let fencedTaskIds: readonly string[] = [];

  try {
    for (const [relPath, finalContent] of healedFiles.entries()) {
      const resolved = resolveInsideChangeDir(
        workflow.workspacePath,
        safeChangeId,
        relPath,
      );
      const priorContent = beforeFiles.get(relPath);
      if (priorContent === finalContent) continue;
      if (priorContent === undefined) createdFiles.push(resolved.relPath);
      mkdirSync(dirname(resolved.absPath), {recursive: true});
      atomicWriteFileSync(resolved.absPath, finalContent);
      updatedFiles.push(resolved.relPath);
    }
    updatedFiles.sort();

    // Compute freeze digests from actual disk bytes so untouched CRLF/BOM files never drift.
    const allRelPaths = [...healedFiles.keys()].sort();
    const allDigests = computeDiskFileDigests(
      workflow.workspacePath,
      allRelPaths,
    );
    const nextManifest: SpecFreezeManifest = {
      ...workflow.freezeManifest,
      consistencySummary,
      files: allDigests,
    };

    amendmentId = `amend-${randomUUID().slice(0, 10)}`;
    newSpecVersion = resolveSpecVersion(safeChangeId, healedFiles, [
      ...directlyPatchedFiles,
      ...updatedFiles,
    ]);
    const primaryRel = resolvedPatches[0]!.relPath;

    snapshotResult = captureSpecHistorySnapshot({
      db: deps.db,
      workspacePath: workflow.workspacePath,
      workflowId: workflow.id,
      sessionId: input.sessionId,
      changeId: safeChangeId,
      amendmentId,
      kind: 'amendment',
      summary: input.triggerQuestionId
        ? `${input.summary.trim()} [trigger:${input.triggerQuestionId}]`
        : input.summary.trim(),
      specVersion: newSpecVersion,
      docRelPaths: updatedFiles,
      affectedReqIds,
      invalidationPlan,
      freezeManifest: nextManifest,
      derivedTaskCards: nextDerivedTaskCards,
      files: mapToRecord(healedFiles),
      beforePrimaryMarkdown: beforeFiles.get(primaryRel) ?? '',
      afterPrimaryMarkdown: healedFiles.get(primaryRel) ?? '',
      approvedBy: input.approvedBy,
      createdAt: now,
    });

    const sideEffects = applyInvalidationDbSideEffects({
      db: deps.db,
      workflow,
      invalidationPlan,
      amendmentId,
      newSpecVersion,
      now,
      updateTaskStatuses: true,
    });
    fencedTaskIds = sideEffects.fencedTaskIds;

    const {report: finalReport, integrity} = verifyRealDiskIntegrity({
      workspacePath: workflow.workspacePath,
      manifest: nextManifest,
      checkedAt: now,
    });
    const nextStatus: SpecWorkflowStatus = integrity.ok
      ? workflow.handedOffTaskIds.length > 0
        ? 'handed_off'
        : 'frozen'
      : 'drifted';

    savedWorkflow = deps.saveWorkflow({
      ...workflow,
      status: nextStatus,
      generatedFiles: allRelPaths,
      derivedTaskCards: nextDerivedTaskCards,
      consistencyReport: finalReport ?? workflow.consistencyReport,
      freezeManifest: nextManifest,
      integrity,
      updatedAt: now,
    });
  } catch (err) {
    restoreDiskBackup({
      workspacePath: workflow.workspacePath,
      safeChangeId,
      backupBuffers: beforeDiskBuffers,
      createdRelPaths: createdFiles,
    });
    throw err;
  }

  const elapsedMs = Number((performance.now() - startedAt).toFixed(2));
  return {
    workflow: savedWorkflow,
    result: {
      amendmentId,
      newSpecVersion,
      gitSpecRefSha: snapshotResult.entry.gitSpecRefSha,
      updatedFiles,
      invalidationPlan,
      elapsedMs,
      gitSnapshotMs: snapshotResult.gitSnapshotMs,
      revision: snapshotResult.entry.revision,
      uncheckedTaskIds,
      fencedTaskIds,
    },
  };
}

function findTargetHistoryEntry(
  history: readonly SpecHistorySnapshotEntry[],
  input: RollbackRuntimeSpecAmendmentInput,
): SpecHistorySnapshotEntry {
  const hasAmendment = Boolean(input.targetAmendmentId?.trim());
  const hasRevision = typeof input.targetRevision === 'number';
  const hasSha = Boolean(input.targetSpecRefSha?.trim());
  if (!hasAmendment && !hasRevision && !hasSha) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Rollback requires targetAmendmentId, targetRevision, or targetSpecRefSha.',
      400,
    );
  }

  const targetShaLower = input.targetSpecRefSha?.trim().toLowerCase();
  const matched = history.find(entry => {
    if (hasAmendment && entry.amendmentId === input.targetAmendmentId!.trim()) {
      return true;
    }
    if (hasRevision && entry.revision === input.targetRevision) {
      return true;
    }
    if (
      targetShaLower &&
      entry.gitSpecRefSha &&
      entry.gitSpecRefSha.toLowerCase().startsWith(targetShaLower)
    ) {
      return true;
    }
    return false;
  });

  if (!matched) {
    throw new ForgeError(
      'NOT_FOUND',
      'Target spec history snapshot was not found.',
      404,
    );
  }
  return matched;
}

function computeRollbackAffectedReqIds(input: {
  readonly history: readonly SpecHistorySnapshotEntry[];
  readonly targetEntry: SpecHistorySnapshotEntry;
  readonly currentFiles: Map<string, string>;
  readonly restoredFiles: Map<string, string>;
}): readonly string[] {
  const reqs = new Set<string>();
  for (const entry of input.history) {
    if (entry.revision > input.targetEntry.revision) {
      for (const reqId of entry.affectedReqIds) reqs.add(reqId);
    }
  }
  const allKeys = new Set([
    ...input.currentFiles.keys(),
    ...input.restoredFiles.keys(),
  ]);
  for (const key of allKeys) {
    const before = input.currentFiles.get(key) ?? '';
    const after = input.restoredFiles.get(key) ?? '';
    if (before === after) continue;
    const beforeLines = new Set(before.split('\n'));
    const afterLines = new Set(after.split('\n'));
    for (const line of beforeLines) {
      if (!afterLines.has(line)) {
        for (const req of extractReqIdSet(line)) reqs.add(req);
      }
    }
    for (const line of afterLines) {
      if (!beforeLines.has(line)) {
        for (const req of extractReqIdSet(line)) reqs.add(req);
      }
    }
  }
  return [...reqs].sort();
}

export function rollbackRuntimeSpecAmendmentCore(
  deps: RuntimeAmendmentDeps,
  input: RollbackRuntimeSpecAmendmentInput,
): {
  readonly result: RollbackRuntimeSpecAmendmentResult;
  readonly workflow: RequirementSpecWorkflow;
} {
  const startedAt = performance.now();
  const workflow = deps.getWorkflow(input.workflowId);
  if (!workflow.freezeManifest) {
    throw new ForgeError(
      'CONFLICT',
      `Cannot rollback runtime spec amendment on unfrozen workflow (status=${workflow.status}).`,
      409,
    );
  }
  if (
    !input.approvedBy?.id?.trim() ||
    !input.approvedBy?.name?.trim() ||
    (input.approvedBy.kind !== 'human' && input.approvedBy.kind !== 'agent')
  ) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Rollback requires a valid approvedBy actor (id, name, kind).',
      400,
    );
  }

  const safeChangeId = assertSafeGitChangeId(workflow.changeId);
  const history = listSpecHistorySnapshots(deps.db, safeChangeId, {
    workflowId: workflow.id,
  });
  const targetEntry = findTargetHistoryEntry(history, input);

  let rawRestoredRecord: Record<string, string> | null = null;
  if (targetEntry.gitSpecRefSha) {
    rawRestoredRecord = readGitSpecSnapshot(
      workflow.workspacePath,
      safeChangeId,
      targetEntry.gitSpecRefSha,
    );
  }
  if (!rawRestoredRecord || Object.keys(rawRestoredRecord).length === 0) {
    rawRestoredRecord = {...targetEntry.snapshotFiles};
  }
  if (!rawRestoredRecord || Object.keys(rawRestoredRecord).length === 0) {
    throw new ForgeError(
      'CONFLICT',
      `Snapshot ${targetEntry.amendmentId} contains no restorable files.`,
      409,
    );
  }

  const restoredFiles = new Map<string, string>();
  for (const [relPath, content] of Object.entries(rawRestoredRecord)) {
    const resolved = resolveInsideChangeDir(
      workflow.workspacePath,
      safeChangeId,
      relPath,
    );
    restoredFiles.set(resolved.relPath, normalizeLfUtf8(content));
  }

  const currentDiskRelPaths = listChangePackageFiles(
    workflow.workspacePath,
    safeChangeId,
  );
  const currentDiskBuffers = new Map<string, Buffer>();
  const currentFiles = new Map<string, string>();
  for (const relPath of currentDiskRelPaths) {
    const rawBuf = readFileSync(join(workflow.workspacePath, relPath));
    currentDiskBuffers.set(relPath, rawBuf);
    currentFiles.set(relPath, normalizeLfUtf8(rawBuf.toString('utf8')));
  }

  const affectedReqIds = computeRollbackAffectedReqIds({
    history,
    targetEntry,
    currentFiles,
    restoredFiles,
  });
  const tasksRel = `docs/changes/${safeChangeId}/tasks.md`;
  const invalidationPlan = computeIncrementalInvalidation({
    tasks: collectInvalidationTasks(
      safeChangeId,
      currentFiles.get(tasksRel),
      restoredFiles.get(tasksRel),
    ),
    modifiedReqIds: affectedReqIds,
    removedReqIds: [],
  });

  const restoredPathKeys = new Set(
    [...restoredFiles.keys()].map(p =>
      process.platform === 'win32' ? p.toLowerCase() : p,
    ),
  );
  const currentPathKeys = new Set(
    currentDiskRelPaths.map(p =>
      process.platform === 'win32' ? p.toLowerCase() : p,
    ),
  );

  const writtenFiles: string[] = [];
  const createdFiles: string[] = [];
  const removedFiles: string[] = [];
  const now = new Date().toISOString();
  const revertAmendmentId = `revert-${randomUUID().slice(0, 10)}`;
  const restoredSpecVersion =
    targetEntry.specVersion ||
    resolveSpecVersion(safeChangeId, restoredFiles, []);
  const restoredDerivedTaskCards =
    targetEntry.derivedTaskCards ??
    rebuildDerivedTaskCardsFromFiles(safeChangeId, restoredFiles);
  const sessionId = input.sessionId?.trim() || targetEntry.sessionId;
  const revertSummary = input.reason?.trim()
    ? `revert-to-rev-${targetEntry.revision} (${targetEntry.amendmentId}): ${input.reason.trim()}`
    : `revert-to-rev-${targetEntry.revision} (${targetEntry.amendmentId})`;

  let snapshotResult: ReturnType<typeof captureSpecHistorySnapshot>;
  let fencedTaskIds: readonly string[] = [];
  let savedWorkflow: RequirementSpecWorkflow;

  try {
    // Restore files atomically inside the change directory.
    for (const [relPath, content] of restoredFiles.entries()) {
      const resolved = resolveInsideChangeDir(
        workflow.workspacePath,
        safeChangeId,
        relPath,
      );
      const key =
        process.platform === 'win32'
          ? resolved.relPath.toLowerCase()
          : resolved.relPath;
      if (!currentPathKeys.has(key)) createdFiles.push(resolved.relPath);
      mkdirSync(dirname(resolved.absPath), {recursive: true});
      atomicWriteFileSync(resolved.absPath, content);
      writtenFiles.push(resolved.relPath);
    }
    writtenFiles.sort();

    // Remove only extra change-package files created after the target snapshot (case-insensitive on Windows).
    for (const existingRel of currentDiskRelPaths) {
      const existingKey =
        process.platform === 'win32' ? existingRel.toLowerCase() : existingRel;
      if (restoredPathKeys.has(existingKey)) continue;
      const resolved = resolveInsideChangeDir(
        workflow.workspacePath,
        safeChangeId,
        existingRel,
      );
      if (existsSync(resolved.absPath)) {
        unlinkSync(resolved.absPath);
        removedFiles.push(resolved.relPath);
      }
    }
    removedFiles.sort();

    const changeAbsDir = join(
      workflow.workspacePath,
      'docs',
      'changes',
      safeChangeId,
    );
    const gateReport = runConsistencyGate(changeAbsDir, {
      checkSiblingChanges: true,
    });
    const finalRelPaths = [...restoredFiles.keys()].sort();
    const recomputedDigests = computeDiskFileDigests(
      workflow.workspacePath,
      finalRelPaths,
    );
    const restoredManifest: SpecFreezeManifest = targetEntry.freezeManifest
      ? {
          ...targetEntry.freezeManifest,
          frozenAt: workflow.freezeManifest.frozenAt,
          consistencySummary: gateReport.summary,
          files: recomputedDigests,
        }
      : {
          ...workflow.freezeManifest,
          consistencySummary: gateReport.summary,
          files: recomputedDigests,
        };

    snapshotResult = captureSpecHistorySnapshot({
      db: deps.db,
      workspacePath: workflow.workspacePath,
      workflowId: workflow.id,
      sessionId,
      changeId: safeChangeId,
      amendmentId: revertAmendmentId,
      kind: 'revert',
      summary: revertSummary,
      specVersion: restoredSpecVersion,
      docRelPaths: writtenFiles,
      affectedReqIds,
      invalidationPlan,
      freezeManifest: restoredManifest,
      derivedTaskCards: restoredDerivedTaskCards,
      files: mapToRecord(restoredFiles),
      beforePrimaryMarkdown:
        currentFiles.get(`docs/changes/${safeChangeId}/prd.md`) ?? '',
      afterPrimaryMarkdown:
        restoredFiles.get(`docs/changes/${safeChangeId}/prd.md`) ?? '',
      revertedFromAmendmentId: targetEntry.amendmentId,
      approvedBy: input.approvedBy,
      createdAt: now,
    });

    const sideEffects = applyInvalidationDbSideEffects({
      db: deps.db,
      workflow,
      invalidationPlan,
      amendmentId: revertAmendmentId,
      newSpecVersion: restoredSpecVersion,
      now,
      updateTaskStatuses: false,
    });
    fencedTaskIds = sideEffects.fencedTaskIds;

    syncTaskStatusesAfterRollback({
      db: deps.db,
      workflow,
      restoredTasksMd: restoredFiles.get(tasksRel),
      affectedTaskIds: [
        ...invalidationPlan.pausedOnSpecTaskIds,
        ...invalidationPlan.abortedScopeCutTaskIds,
      ],
      now,
    });

    const {report: verifiedReport, integrity} = verifyRealDiskIntegrity({
      workspacePath: workflow.workspacePath,
      manifest: restoredManifest,
      checkedAt: now,
    });
    const nextStatus: SpecWorkflowStatus = integrity.ok
      ? workflow.handedOffTaskIds.length > 0
        ? 'handed_off'
        : 'frozen'
      : 'drifted';

    savedWorkflow = deps.saveWorkflow({
      ...workflow,
      status: nextStatus,
      generatedFiles: finalRelPaths,
      derivedTaskCards: restoredDerivedTaskCards,
      consistencyReport: verifiedReport ?? gateReport,
      freezeManifest: restoredManifest,
      integrity,
      updatedAt: now,
    });
  } catch (err) {
    restoreDiskBackup({
      workspacePath: workflow.workspacePath,
      safeChangeId,
      backupBuffers: currentDiskBuffers,
      createdRelPaths: createdFiles,
    });
    throw err;
  }

  const elapsedMs = Number((performance.now() - startedAt).toFixed(2));
  return {
    workflow: savedWorkflow,
    result: {
      amendmentId: revertAmendmentId,
      revertedToAmendmentId: targetEntry.amendmentId,
      revertedToRevision: targetEntry.revision,
      restoredSpecVersion,
      gitSpecRefSha: snapshotResult.entry.gitSpecRefSha,
      restoredFiles: writtenFiles,
      removedFiles,
      invalidationPlan,
      elapsedMs,
      gitSnapshotMs: snapshotResult.gitSnapshotMs,
      revision: snapshotResult.entry.revision,
      fencedTaskIds,
    },
  };
}
