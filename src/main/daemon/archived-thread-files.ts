import {execFileSync} from 'node:child_process';
import {readFileSync, statSync} from 'node:fs';
import {dirname, isAbsolute, join} from 'node:path';
import type {ForgeStore} from '../persistence/database.ts';
import type {
  UnifiedThreadEventItem,
  UnifiedThreadProjection,
} from '../../shared/v4-types.ts';
import {patchStats} from '../../shared/conversation-files.ts';

interface ArchivedFiles {
  root: string;
  base: string;
  commit: string;
  originalRoot?: string;
}

// The installer writes this index only after matching the original database receipt
// (thread, base, commit and tree) to the installed archive and local Git repository.
export function archivedThreadFileScope(
  store: ForgeStore,
  thread: UnifiedThreadProjection,
): ArchivedFiles | undefined {
  const dbPath = store.db.location();
  if (
    !dbPath ||
    thread.source !== 'chief' ||
    !/^[a-z\d_-]+$/i.test(thread.threadId)
  )
    return;
  const path = join(
    dirname(dbPath),
    'thread-file-sources',
    thread.threadId + '.json',
  );
  try {
    if (statSync(path).size > 16_384) return;
    const entry = JSON.parse(readFileSync(path, 'utf8'));
    if (
      entry?.threadId !== thread.threadId ||
      typeof entry.root !== 'string' ||
      !isAbsolute(entry.root) ||
      typeof entry.commit !== 'string' ||
      !/^[a-f\d]{40}$/.test(entry.commit) ||
      typeof entry.base !== 'string' ||
      !/^[a-f\d]{40}$/.test(entry.base)
    )
      return;
    const row = store.db
      .prepare('SELECT base_commit FROM chief_threads WHERE id=?')
      .get(thread.threadId);
    if (row?.base_commit !== entry.base) return;
    return {
      root: entry.root,
      base: entry.base,
      commit: entry.commit,
      originalRoot:
        typeof entry.originalRoot === 'string' && isAbsolute(entry.originalRoot)
          ? entry.originalRoot
          : undefined,
    };
  } catch {
    return;
  }
}

const snapshots = new Map<string, string>();
function gitText(scope: ArchivedFiles, args: string[]) {
  const key = JSON.stringify([scope.root, ...args]);
  const cached = snapshots.get(key);
  if (cached !== undefined) return cached;
  try {
    const text = execFileSync(
      'git',
      [
        '--no-replace-objects',
        '--literal-pathspecs',
        '-C',
        scope.root,
        ...args,
      ],
      {
        windowsHide: true,
        timeout: 3000,
        maxBuffer: 2 * 1024 * 1024,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    if (text.includes('\0')) return;
    if (snapshots.size >= 64) snapshots.delete(snapshots.keys().next().value!);
    snapshots.set(key, text);
    return text;
  } catch {
    return;
  }
}

function archivedPath(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 1024 ||
    /[:\x00-\x1f]/.test(value)
  )
    return;
  const path = value.replaceAll('\\', '/');
  if (
    path.startsWith('/') ||
    path.split('/').some(part => !part || part === '.' || part === '..')
  )
    return;
  return path;
}

/** Restore a step only when the stored turn and immutable Git objects identify its version. */
export function restoreArchivedToolDetails(
  scope: ArchivedFiles,
  events: UnifiedThreadEventItem[],
) {
  const edits = new Map<string, number>();
  const touched = new Set<string>();
  for (const {data} of events) {
    const path = archivedPath(data.path);
    if (path && ['Edit', 'Write'].includes(String(data.toolName)))
      edits.set(path, (edits.get(path) ?? 0) + 1);
  }
  return events.map(event => {
    const data = event.data,
      path = archivedPath(data.path);
    if (
      !path ||
      event.kind !== 'tool-call' ||
      data.ok === false ||
      data.status === 'failed'
    )
      return event;
    if (
      data.toolName === 'Read' &&
      !data.fileRead &&
      !touched.has(path) &&
      edits.has(path) &&
      typeof data.output === 'string' &&
      /^\s*\.\.\.\s*$/m.test(data.output)
    ) {
      const content = gitText(scope, ['show', scope.base + ':' + path]);
      if (content !== undefined)
        return {
          ...event,
          data: {
            ...data,
            fileRead: {path, content, firstLine: 1},
            fileEvidence: 'archived-base',
          },
        };
    }
    if (data.toolName !== 'Edit' && data.toolName !== 'Write') return event;
    touched.add(path);
    if (
      edits.get(path) !== 1 ||
      (data.fileChange &&
        typeof data.fileChange === 'object' &&
        'patch' in data.fileChange &&
        typeof data.fileChange.patch === 'string')
    )
      return event;
    const patch = gitText(scope, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--no-renames',
      scope.base,
      scope.commit,
      '--',
      path,
    ]);
    const counts = patch && patchStats(patch);
    if (!counts || !patch) return event;
    return {
      ...event,
      data: {
        ...data,
        diffAdd: counts.added,
        diffDel: counts.removed,
        fileEvidence: 'archived-diff',
        fileChange: {
          path,
          patch,
          ...counts,
          created: /^new file mode /m.test(patch),
          operation: data.toolName === 'Write' ? 'write' : 'edit',
          fromSidecar: true,
        },
      },
    };
  });
}
