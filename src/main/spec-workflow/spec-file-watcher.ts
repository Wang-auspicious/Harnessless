import {createHash} from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  watch,
  type FSWatcher,
} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {
  parseTasksMarkdown,
  taskCardFile,
  type ParsedTaskMdItem,
  type ParsedTasksMdResult,
} from '../orchestration/spec-task-graph.ts';
import {resolveCustomSpecRoot} from './brownfield-onboarder.ts';

export interface ParsedTaskNodeDiff {
  readonly addedIds: readonly string[];
  readonly removedIds: readonly string[];
  readonly updatedIds: readonly string[];
  readonly dependencyChangedIds: readonly string[];
  readonly statusChangedIds: readonly string[];
  readonly hasStructuralChange: boolean;
}

export interface SpecWorkspaceChangeEvent {
  readonly workspacePath: string;
  readonly changeId: string;
  readonly changedFiles: readonly string[];
  readonly diff: ParsedTaskNodeDiff;
  readonly parsedTasks: ParsedTasksMdResult;
  readonly taskCards: Readonly<Record<string, string>>;
  readonly timestamp: string;
}

export interface SpecWorkspaceWatcherOptions {
  readonly workspacePath: string;
  readonly specRoot?: string;
  readonly debounceMs?: number;
  readonly pollIntervalMs?: number;
  readonly onChange: (event: SpecWorkspaceChangeEvent) => void;
  readonly onError?: (error: unknown) => void;
}

function toPosixPath(value: string): string {
  return value.replace(/\\/g, '/');
}

function normalizePathKey(value: string): string {
  const posix = toPosixPath(value).replace(/^\/+/, '');
  return process.platform === 'win32' ? posix.toLowerCase() : posix;
}

function effectiveTaskStatus(task: ParsedTaskMdItem): string {
  return task.status ?? (task.checked ? 'done' : 'pending');
}

function sortedListSignature(values?: readonly string[]): string {
  if (!values || values.length === 0) return '';
  return [...values].sort().join('\u0000');
}

function taskContentSignature(task: ParsedTaskMdItem): string {
  return JSON.stringify([
    task.title,
    task.description ?? '',
    task.stageId,
    task.stageName,
    task.parentId ?? '',
    task.owner,
    task.verifier ?? '',
    task.checkpointId ?? '',
    sortedListSignature(task.reqIds),
    sortedListSignature(task.scope),
    sortedListSignature(task.inputs),
    sortedListSignature(task.generated),
    task.specFile ?? '',
    task.verifyCommand ?? '',
  ]);
}

function stagesSignature(parsed: ParsedTasksMdResult | null): string {
  if (!parsed) return '';
  return JSON.stringify(
    parsed.stages.map(st => [st.stageId, st.name, st.gate ?? '']),
  );
}

/**
 * Computes a precise incremental node diff between two parsed tasks.md snapshots.
 */
export function diffParsedTaskNodes(
  previous: ParsedTasksMdResult | null,
  current: ParsedTasksMdResult,
): ParsedTaskNodeDiff {
  const prevTasks = previous?.tasks ?? [];
  const prevById = new Map<string, ParsedTaskMdItem>(
    prevTasks.map(task => [task.id, task]),
  );
  const currById = new Map<string, ParsedTaskMdItem>(
    current.tasks.map(task => [task.id, task]),
  );

  const addedIds: string[] = [];
  const removedIds: string[] = [];
  const updatedIds: string[] = [];
  const dependencyChangedIds: string[] = [];
  const statusChangedIds: string[] = [];
  let stageOrParentChanged = false;

  for (const curr of current.tasks) {
    const prev = prevById.get(curr.id);
    if (!prev) {
      addedIds.push(curr.id);
      continue;
    }

    const statusChanged =
      prev.checked !== curr.checked ||
      effectiveTaskStatus(prev) !== effectiveTaskStatus(curr);
    if (statusChanged) {
      statusChangedIds.push(curr.id);
    }

    const depsChanged =
      sortedListSignature(prev.deps) !== sortedListSignature(curr.deps) ||
      (prev.parentId ?? null) !== (curr.parentId ?? null);
    if (depsChanged) {
      dependencyChangedIds.push(curr.id);
    }

    if (
      prev.stageId !== curr.stageId ||
      (prev.parentId ?? null) !== (curr.parentId ?? null)
    ) {
      stageOrParentChanged = true;
    }

    const contentChanged =
      taskContentSignature(prev) !== taskContentSignature(curr);
    if (statusChanged || depsChanged || contentChanged) {
      updatedIds.push(curr.id);
    }
  }

  for (const prev of prevTasks) {
    if (!currById.has(prev.id)) {
      removedIds.push(prev.id);
    }
  }

  const stagesChanged =
    previous !== null && stagesSignature(previous) !== stagesSignature(current);
  const hasStructuralChange =
    addedIds.length > 0 ||
    removedIds.length > 0 ||
    dependencyChangedIds.length > 0 ||
    stageOrParentChanged ||
    stagesChanged;

  return {
    addedIds,
    removedIds,
    updatedIds,
    dependencyChangedIds,
    statusChangedIds,
    hasStructuralChange,
  };
}

function hashUtf8(content: string): string {
  return createHash('sha1').update(content, 'utf8').digest('hex');
}

function collectMarkdownTree(
  workspacePath: string,
  changesDir: string,
): {
  readonly files: Map<string, string>;
  readonly dirs: Set<string>;
} {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  if (!existsSync(changesDir)) {
    return {files, dirs};
  }

  const stack: string[] = [changesDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    dirs.add(dir);
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        try {
          const content = readFileSync(fullPath, 'utf8');
          const rel = toPosixPath(relative(workspacePath, fullPath));
          files.set(rel, hashUtf8(content));
        } catch {
          // Ignore transient read errors during atomic editor writes.
        }
      }
    }
  }
  return {files, dirs};
}

function extractChangeId(
  relPosixPath: string,
  changesPrefix: string,
): string | null {
  const normPath = normalizePathKey(relPosixPath);
  const normPrefix = normalizePathKey(changesPrefix);
  const withSlash = normPrefix.endsWith('/') ? normPrefix : `${normPrefix}/`;
  if (!normPath.startsWith(withSlash)) return null;
  const rest = relPosixPath.slice(withSlash.length);
  const firstSlash = rest.indexOf('/');
  const segment = firstSlash >= 0 ? rest.slice(0, firstSlash) : rest;
  return segment.trim() || null;
}

function readChangeSnapshot(
  changesDir: string,
  changeId: string,
): {
  readonly parsedTasks: ParsedTasksMdResult;
  readonly taskCards: Record<string, string>;
} {
  const changeDir = join(changesDir, changeId);
  const tasksMdPath = join(changeDir, 'tasks.md');
  let parsedTasks: ParsedTasksMdResult = {stages: [], tasks: [], errors: []};
  if (existsSync(tasksMdPath)) {
    try {
      const markdown = readFileSync(tasksMdPath, 'utf8');
      parsedTasks = parseTasksMarkdown(markdown, changeId);
    } catch {
      parsedTasks = {stages: [], tasks: [], errors: []};
    }
  }

  const taskCards: Record<string, string> = {};
  for (const task of parsedTasks.tasks) {
    const relCard = taskCardFile(task.id, task.specFile);
    const fullCard = join(changeDir, ...relCard.split('/'));
    if (!existsSync(fullCard)) continue;
    try {
      taskCards[task.id] = readFileSync(fullCard, 'utf8');
    } catch {
      // Ignore transient read error.
    }
  }

  return {parsedTasks, taskCards};
}

function findAffectedCardTaskIds(
  changeId: string,
  changesPrefix: string,
  changedFiles: readonly string[],
  parsedTasks: ParsedTasksMdResult,
): readonly string[] {
  const prefix = `${changesPrefix.replace(/\/+$/, '')}/${changeId}/`;
  const changedCardRelKeys = new Set<string>();
  for (const file of changedFiles) {
    const normFile = normalizePathKey(file);
    const normPrefix = normalizePathKey(prefix);
    if (!normFile.startsWith(normPrefix)) continue;
    const subPath = file.slice(prefix.length);
    if (subPath.toLowerCase().startsWith('tasks/')) {
      changedCardRelKeys.add(normalizePathKey(subPath));
    }
  }
  if (changedCardRelKeys.size === 0) return [];

  const matched: string[] = [];
  for (const task of parsedTasks.tasks) {
    const cardRel = normalizePathKey(taskCardFile(task.id, task.specFile));
    if (changedCardRelKeys.has(cardRel)) {
      matched.push(task.id);
    }
  }
  return matched;
}

/**
 * Cross-platform watcher for OpenSpec `<specRoot>/changes` markdown files.
 * Combines per-directory `fs.watch` with debounced content-hash reconciliation
 * so Windows/macOS/Linux edits, newly created change folders, and atomic saves
 * are never missed and handles never leak on `.dispose()`.
 */
export class SpecWorkspaceWatcher {
  private readonly workspacePath: string;
  private readonly specRoot: string;
  private readonly changesPrefix: string;
  private readonly changesDir: string;
  private readonly debounceMs: number;
  private readonly pollIntervalMs: number;
  private readonly onChange: (event: SpecWorkspaceChangeEvent) => void;
  private readonly onError?: (error: unknown) => void;

  private readonly watchers = new Map<string, FSWatcher>();
  private readonly fileHashes = new Map<string, string>();
  private readonly parsedByChange = new Map<string, ParsedTasksMdResult>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(options: SpecWorkspaceWatcherOptions) {
    this.workspacePath = resolve(options.workspacePath);
    this.specRoot = (
      options.specRoot?.trim() || resolveCustomSpecRoot(this.workspacePath)
    )
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '');
    this.changesPrefix = `${this.specRoot}/changes`;
    this.changesDir = join(
      this.workspacePath,
      ...this.specRoot.split('/'),
      'changes',
    );
    this.debounceMs = Math.max(20, options.debounceMs ?? 250);
    this.pollIntervalMs =
      options.pollIntervalMs === undefined
        ? 400
        : Math.max(0, options.pollIntervalMs);
    this.onChange = options.onChange;
    this.onError = options.onError;

    this.captureInitialBaseline();
    this.reconcileDirectoryWatchers();

    if (this.pollIntervalMs > 0) {
      this.pollTimer = setInterval(() => {
        if (this.disposed) return;
        this.checkForExternalChanges();
      }, this.pollIntervalMs);
      this.pollTimer.unref?.();
    }
  }

  private captureInitialBaseline(): void {
    const {files} = collectMarkdownTree(this.workspacePath, this.changesDir);
    const changeIds = new Set<string>();
    for (const [rel, digest] of files.entries()) {
      this.fileHashes.set(rel, digest);
      const changeId = extractChangeId(rel, this.changesPrefix);
      if (changeId) changeIds.add(changeId);
    }
    for (const changeId of changeIds) {
      const {parsedTasks} = readChangeSnapshot(this.changesDir, changeId);
      this.parsedByChange.set(changeId, parsedTasks);
    }
  }

  private reconcileDirectoryWatchers(): void {
    if (this.disposed) return;
    const desiredDirs = new Set<string>();
    const specDir = join(this.workspacePath, ...this.specRoot.split('/'));
    if (existsSync(this.workspacePath)) desiredDirs.add(this.workspacePath);
    if (existsSync(specDir)) desiredDirs.add(specDir);

    const {dirs} = collectMarkdownTree(this.workspacePath, this.changesDir);
    for (const dir of dirs) {
      desiredDirs.add(dir);
    }

    for (const [dir, watcher] of this.watchers.entries()) {
      if (!desiredDirs.has(dir)) {
        try {
          watcher.close();
        } catch {
          // Ignore close failures on removed directories.
        }
        this.watchers.delete(dir);
      }
    }

    for (const dir of desiredDirs) {
      if (this.watchers.has(dir)) continue;
      try {
        const watcher = watch(dir, {persistent: false}, (_eventType, name) => {
          if (this.disposed) return;
          if (
            dir === this.workspacePath &&
            name &&
            normalizePathKey(String(name)) !==
              normalizePathKey(this.specRoot.split('/')[0] ?? 'docs')
          ) {
            return;
          }
          this.scheduleFlush();
        });
        watcher.on('error', err => {
          if (this.disposed) return;
          this.watchers.delete(dir);
          try {
            watcher.close();
          } catch {
            // ignore
          }
          if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            this.onError?.(err);
          }
        });
        this.watchers.set(dir, watcher);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          this.onError?.(err);
        }
      }
    }
  }

  private checkForExternalChanges(): void {
    const {files} = collectMarkdownTree(this.workspacePath, this.changesDir);
    let dirty = files.size !== this.fileHashes.size;
    if (!dirty) {
      for (const [rel, digest] of files.entries()) {
        if (this.fileHashes.get(rel) !== digest) {
          dirty = true;
          break;
        }
      }
    }
    if (dirty) {
      this.scheduleFlush();
    } else {
      this.reconcileDirectoryWatchers();
    }
  }

  private scheduleFlush(): void {
    if (this.disposed) return;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.disposed) return;
      this.syncNow();
    }, this.debounceMs);
    this.debounceTimer.unref?.();
  }

  /**
   * Synchronously reconciles disk state and emits incremental diff events
   * for any changed OpenSpec change packages.
   */
  public syncNow(): readonly SpecWorkspaceChangeEvent[] {
    if (this.disposed) return [];
    const {files} = collectMarkdownTree(this.workspacePath, this.changesDir);
    const changedByChangeId = new Map<string, string[]>();

    for (const [rel, digest] of files.entries()) {
      if (this.fileHashes.get(rel) !== digest) {
        const changeId = extractChangeId(rel, this.changesPrefix);
        if (changeId) {
          const list = changedByChangeId.get(changeId) ?? [];
          list.push(rel);
          changedByChangeId.set(changeId, list);
        }
      }
    }

    for (const prevRel of this.fileHashes.keys()) {
      if (!files.has(prevRel)) {
        const changeId = extractChangeId(prevRel, this.changesPrefix);
        if (changeId) {
          const list = changedByChangeId.get(changeId) ?? [];
          list.push(prevRel);
          changedByChangeId.set(changeId, list);
        }
      }
    }

    this.fileHashes.clear();
    for (const [rel, digest] of files.entries()) {
      this.fileHashes.set(rel, digest);
    }
    this.reconcileDirectoryWatchers();

    if (changedByChangeId.size === 0) return [];

    const events: SpecWorkspaceChangeEvent[] = [];
    const timestamp = new Date().toISOString();

    for (const [changeId, changedFiles] of changedByChangeId.entries()) {
      const sortedFiles = [...new Set(changedFiles)].sort();
      const prevParsed = this.parsedByChange.get(changeId) ?? null;
      const {parsedTasks, taskCards} = readChangeSnapshot(
        this.changesDir,
        changeId,
      );
      const baseDiff = diffParsedTaskNodes(prevParsed, parsedTasks);
      const cardTaskIds = findAffectedCardTaskIds(
        changeId,
        this.changesPrefix,
        sortedFiles,
        parsedTasks,
      );
      const addedOrRemoved = new Set([
        ...baseDiff.addedIds,
        ...baseDiff.removedIds,
      ]);
      const updatedSet = new Set(baseDiff.updatedIds);
      for (const taskId of cardTaskIds) {
        if (!addedOrRemoved.has(taskId)) {
          updatedSet.add(taskId);
        }
      }

      const diff: ParsedTaskNodeDiff = {
        ...baseDiff,
        updatedIds: [...updatedSet],
      };

      if (parsedTasks.tasks.length === 0 && parsedTasks.stages.length === 0) {
        this.parsedByChange.delete(changeId);
      } else {
        this.parsedByChange.set(changeId, parsedTasks);
      }

      const event: SpecWorkspaceChangeEvent = {
        workspacePath: this.workspacePath,
        changeId,
        changedFiles: sortedFiles,
        diff,
        parsedTasks,
        taskCards,
        timestamp,
      };
      events.push(event);
      try {
        this.onChange(event);
      } catch (err) {
        this.onError?.(err);
      }
    }

    return events;
  }

  public getLatestParsedTasks(changeId: string): ParsedTasksMdResult | null {
    return this.parsedByChange.get(changeId) ?? null;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.watchers.clear();
    this.fileHashes.clear();
    this.parsedByChange.clear();
  }
}
