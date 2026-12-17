import {
  workspaceGit as git,
  workspaceChangeStatus,
} from '../git/workspace-git.ts';
import {spawn} from 'node:child_process';
import {createReadStream} from 'node:fs';
import type {ServerResponse} from 'node:http';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {open, readdir, realpath, stat} from 'node:fs/promises';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import {fileTarget} from '../../shared/conversation-files.ts';
import {ForgeError} from '../../shared/errors.ts';
import type {
  WorkspacePreview,
  WorkspaceTreeEntry,
} from '../../shared/workspace-browser.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {UnifiedThreadProjection} from '../../shared/v4-types.ts';
import {archivedThreadFileScope} from './archived-thread-files.ts';
import {decodeWorkspaceText} from '../../shared/workspace-text-preview.ts';

const textLimit = 50 * 1024 * 1024;
const mediaLimit = 512 * 1024 * 1024;
const nativeMimes: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp',
  avif: 'image/avif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/mp4',
  m4v: 'video/mp4',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  flac: 'audio/flac',
  opus: 'audio/ogg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  pdf: 'application/pdf',
};
const missing = () =>
  new ForgeError('NOT_FOUND', '找不到当前工作区中的文件。', 404);
type Scope = {
  singleLink?: boolean;
  root: string;
  commit?: string;
  base?: string;
  originalRoot?: string;
};

export async function workspaceFileScope(
  store: ForgeStore,
  workspace: string,
  thread?: UnifiedThreadProjection,
): Promise<Scope> {
  if (thread) {
    const archived = archivedThreadFileScope(store, thread);
    if (archived) return archived;
  }
  const repo = thread?.repoId
    ? store.getRepository(thread.repoId)?.localPath
    : undefined;
  const tree = thread?.worktreePath;
  const candidateRoot =
    tree && (isAbsolute(tree) ? tree : repo && resolve(repo, tree));
  if (
    candidateRoot &&
    (await stat(candidateRoot).catch(() => undefined))?.isDirectory()
  )
    return {root: await realpath(candidateRoot)};
  if (thread && repo && isAbsolute(repo) && thread.source === 'chief') {
    const root = await realpath(repo).catch(() => undefined);
    if (!root) throw missing();
    const receipts = store.db
      .prepare(
        "SELECT kind,data_json FROM chief_thread_events WHERE thread_id=? AND kind IN ('checkpoint','rollback','verified','worker-end','gate') ORDER BY id DESC",
      )
      .all(thread.threadId) as {kind: string; data_json: string}[];
    const commits: string[] = [];
    for (const receipt of receipts) {
      try {
        const data = JSON.parse(receipt.data_json);
        if (
          !data ||
          data.ok === false ||
          data.passed === false ||
          data.status === 'failed'
        )
          continue;
        for (const sha of [
          data.targetCommitSha,
          data.artifact?.commitSha,
          data.commitSha,
          data.candidate?.commitSha,
          data.candidate?.commit,
          data.head,
        ])
          if (
            typeof sha === 'string' &&
            /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha)
          )
            commits.push(sha);
      } catch {
        /* Older event payloads can be plain text. */
      }
    }
    const baseline = store.db
      .prepare('SELECT base_commit FROM chief_threads WHERE id=?')
      .get(thread.threadId) as {base_commit?: string} | undefined;
    for (const sha of new Set(commits)) {
      if (
        baseline?.base_commit &&
        /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(baseline.base_commit) &&
        !(await git(root, [
          'merge-base',
          '--is-ancestor',
          baseline.base_commit,
          sha,
        ]).then(
          () => true,
          () => false,
        ))
      )
        continue;
      if (
        await git(root, ['rev-parse', '--verify', sha + '^{commit}']).then(
          () => true,
          () => false,
        )
      )
        return {root, commit: sha, originalRoot: candidateRoot || undefined};
    }
    if (tree) throw missing();
    return {root};
  }
  const root = tree ? candidateRoot : workspace;
  if (!root || !isAbsolute(root)) throw missing();
  return {
    root: await realpath(root).catch(() => {
      throw missing();
    }),
  };
}

export async function workspaceCaseSensitive(scope: Scope) {
  if (scope.commit) {
    return true;
  }
  const names = await readdir(scope.root);
  const sample = names.find(name => /[A-Za-z]/.test(name));
  if (!sample) {
    return process.platform !== 'win32';
  }
  const other = sample.replace(/[A-Za-z]/, c =>
    c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase(),
  );
  if (names.includes(other)) {
    return true;
  }
  try {
    const [first, second] = await Promise.all([
      stat(resolve(scope.root, sample)),
      stat(resolve(scope.root, other)),
    ]);
    return first.dev !== second.dev || first.ino !== second.ino;
  } catch {
    return true;
  }
}

export function workspaceSubpath(scope: Scope, raw: string) {
  if (!raw) return '';
  const target = fileTarget(raw);
  if (!target) throw missing();
  let p = target.path.replaceAll('\\', '/');
  if (isAbsolute(p)) {
    const options = [scope.originalRoot, scope.root].filter(
      (root): root is string => Boolean(root),
    );
    const result = options
      .map(root => relative(root, p))
      .find(
        rel => rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel),
      );
    if (result === undefined) throw missing();
    p = result.split(sep).join('/');
  }
  if (
    p.split('/').some(part => part === '..' || part.toLowerCase() === '.git') ||
    /[:\p{Cc}]/u.test(p)
  )
    throw missing();
  return p
    .split('/')
    .filter(part => part && part !== '.')
    .join('/');
}
async function diskPath(scope: Scope, path: string) {
  const file = await realpath(resolve(scope.root, path)).catch(() => {
    throw missing();
  });
  const rel = relative(scope.root, file);
  if (
    rel === '..' ||
    rel.startsWith('..' + sep) ||
    isAbsolute(rel) ||
    rel.toLowerCase().split(sep).includes('.git')
  )
    throw missing();
  return file;
}
function entry(parent: string, name: string, dir: boolean): WorkspaceTreeEntry {
  return {
    name,
    path: parent ? parent + '/' + name : name,
    kind: dir ? 'directory' : 'file',
  };
}
async function gitTree(scope: Scope, parent: string) {
  const bytes = await git(scope.root, [
    'ls-tree',
    '-z',
    scope.commit + ':' + parent,
  ]).catch(() => {
    throw missing();
  });
  return bytes
    .toString('utf8')
    .split('\0')
    .flatMap(line => {
      const match =
        /^(040000|100644|100755) (?:tree|blob) ([a-f0-9]+)\t([\s\S]+)$/.exec(
          line,
        );
      return match
        ? [{...entry(parent, match[3]!, match[1] === '040000'), oid: match[2]!}]
        : [];
    });
}
type Change = NonNullable<WorkspaceTreeEntry['status']>;
const statusCache = new Map<
  string,
  {at: number; value: Promise<Map<string, Change>>}
>();
function workspaceChanges(scope: Scope): Promise<Map<string, Change>> {
  if (scope.commit && !scope.base) return Promise.resolve(new Map());
  const key = JSON.stringify([scope.root, scope.base, scope.commit]);
  const recent = statusCache.get(key);
  if (recent && (scope.commit || Date.now() - recent.at < 2000))
    return recent.value;
  const value = (async () => {
    const result = new Map<string, Change>();
    const archived = Boolean(scope.commit && scope.base);
    const [raw, prefix] = await Promise.all([
      git(
        scope.root,
        archived
          ? [
              'diff',
              '--name-status',
              '-z',
              '--no-renames',
              scope.base!,
              scope.commit!,
              '--',
              '.',
            ]
          : [
              '--no-optional-locks',
              'status',
              '--porcelain=v1',
              '-z',
              '--no-renames',
              '--untracked-files=all',
              '--',
              '.',
            ],
      ),
      git(scope.root, ['rev-parse', '--show-prefix']),
    ]);
    const rows = raw.toString('utf8').split('\0'),
      base = prefix.toString('utf8').trimEnd();
    function mark(path: string, change: Change) {
      if (base && !path.startsWith(base)) return;
      let target = path.slice(base.length);
      while (target) {
        const prev = result.get(target);
        result.set(target, prev && prev !== change ? 'M' : change);
        const slash = target.lastIndexOf('/');
        if (slash < 0) break;
        target = target.slice(0, slash);
      }
    }
    for (let i = 0; i < rows.length - 1; i++) {
      const row = rows[i]!,
        state = archived ? row : row.slice(0, 2).trim(),
        path = archived ? rows[++i] : row.slice(3);
      if (!path) continue;
      mark(path, workspaceChangeStatus(state));
    }
    return result;
  })().catch(() => new Map<string, Change>());
  if (statusCache.size >= 16)
    statusCache.delete(statusCache.keys().next().value!);
  statusCache.set(key, {at: Date.now(), value});
  return value;
}

export async function directoryEntries(
  scope: Scope,
  raw: string,
): Promise<WorkspaceTreeEntry[]> {
  const path = workspaceSubpath(scope, raw);
  const entries = scope.commit
    ? (await gitTree(scope, path)).map(({oid: _, ...item}) => item)
    : (
        await readdir(await diskPath(scope, path), {withFileTypes: true}).catch(
          () => {
            throw missing();
          },
        )
      ).flatMap(item =>
        item.name.toLowerCase() !== '.git' &&
        (item.isFile() || item.isDirectory())
          ? [entry(path, item.name, item.isDirectory())]
          : [],
      );
  return entries.sort(
    (a, b) =>
      Number(b.kind === 'directory') - Number(a.kind === 'directory') ||
      a.name.localeCompare(b.name, undefined, {numeric: true}),
  );
}

export async function workspaceEntries(
  scope: Scope,
  raw: string,
): Promise<WorkspaceTreeEntry[]> {
  const [items, changes] = await Promise.all([
    directoryEntries(scope, raw),
    workspaceChanges(scope),
  ]);
  return items.map(item =>
    changes.has(item.path) ? {...item, status: changes.get(item.path)} : item,
  );
}

async function indexedPaths(scope: Scope) {
  const args = scope.commit
    ? ['ls-tree', '-r', '--name-only', '-z', scope.commit]
    : [
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '-z',
        '--',
        '.',
      ];
  const result = await git(scope.root, args).catch(() => undefined);
  if (!result) {
    return;
  }
  return [...new Set(result.toString('utf8').split('\0').filter(Boolean))];
}

export async function searchWorkspaceFiles(
  scope: Scope,
  raw: string,
): Promise<WorkspaceTreeEntry[]> {
  const query = raw.trim().toLowerCase();
  if (!query || query.length > 256) {
    return [];
  }
  if (query.startsWith('?')) {
    return searchFileContents(scope, query.slice(1).trim());
  }
  const matches = (path: string) => path.toLowerCase().includes(query);
  const paths = await indexedPaths(scope);
  if (paths) {
    const found: WorkspaceTreeEntry[] = [];
    for (const path of paths) {
      if (!matches(path)) {
        continue;
      }
      if (
        !scope.commit &&
        !(await diskPath(scope, path)
          .then(async file => (await stat(file)).isFile())
          .catch(() => false))
      ) {
        continue;
      }
      found.push({path, name: path.split('/').at(-1)!, kind: 'file'});
      if (found.length === 100) {
        break;
      }
    }
    return found;
  }
  return scanWorkspaceFiles(scope, matches);
}

export async function scanWorkspaceFiles(
  scope: Scope,
  matches: (path: string) => boolean,
  descend = (name: string) => name !== 'node_modules',
  maxDirectories = 4096,
): Promise<WorkspaceTreeEntry[]> {
  const hits: WorkspaceTreeEntry[] = [];
  const queue = [''];
  for (
    let pos = 0;
    pos < queue.length && pos < maxDirectories && hits.length < 100;
    pos++
  ) {
    for (const node of await directoryEntries(scope, queue[pos]!).catch(
      () => [],
    )) {
      if (node.kind === 'directory') {
        if (queue.length < maxDirectories && descend(node.name))
          queue.push(node.path);
      } else if (matches(node.path)) {
        hits.push(node);
        if (hits.length === 100) break;
      }
    }
  }
  return hits;
}

async function searchFileContents(
  scope: Scope,
  query: string,
): Promise<WorkspaceTreeEntry[]> {
  if (!query) return [];
  const hits: WorkspaceTreeEntry[] = [];
  // Ask Git for one matching line per file. Stop reading as soon as the UI limit is reached.
  const cmd = spawn(
    'git',
    [
      '--no-replace-objects',
      '--no-pager',
      '-C',
      scope.root,
      'grep',
      '--no-color',
      '-I',
      '-i',
      '-F',
      '-n',
      '-z',
      '-m',
      '1',
      ...(scope.commit ? [] : ['--untracked']),
      '-e',
      query,
      ...(scope.commit ? [scope.commit] : []),
      '--',
      '.',
    ],
    {windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']},
  );
  const closed = new Promise<number | null>(resolve => {
    cmd.on('error', () => resolve(null));
    cmd.on('close', resolve);
  });
  const timeout = setTimeout(() => cmd.kill(), 7000);
  cmd.stdout.setEncoding('utf8');
  let pending = '';
  try {
    outer: for await (const chunk of cmd.stdout) {
      pending += chunk;
      while (pending) {
        const nameEnd = pending.indexOf('\0'),
          numberEnd = nameEnd < 0 ? -1 : pending.indexOf('\0', nameEnd + 1);
        const end = numberEnd < 0 ? -1 : pending.indexOf('\n', numberEnd + 1);
        if (end < 0) break;
        let path = pending.slice(0, nameEnd);
        if (scope.commit && path.startsWith(scope.commit + ':'))
          path = path.slice(scope.commit.length + 1);
        const line = Number(pending.slice(nameEnd + 1, numberEnd));
        if (path && Number.isSafeInteger(line) && line > 0)
          hits.push({kind: 'file', path, name: path.split('/').at(-1)!, line});
        pending = pending.slice(end + 1);
        if (hits.length >= 100) break outer;
      }
      if (pending.length > 2 * 1024 * 1024) break;
    }
  } finally {
    cmd.kill();
    clearTimeout(timeout);
  }
  const status = await closed;
  if (hits.length >= 100) {
    return hits;
  }
  if (status === 0 || status === 1 || hits.length || scope.commit) {
    // Git grep -I skips UTF-16. Look for UTF-16 signatures before decoding bounded candidates.
    const candidates = (pattern: string, flag: string) =>
      git(scope.root, [
        'grep',
        '-l',
        '-z',
        '-a',
        flag,
        ...(scope.commit ? [] : ['--untracked']),
        '-e',
        pattern,
        ...(scope.commit ? [scope.commit] : []),
        '--',
        '.',
      ]);
    const raw = await candidates('\\x00|\\xff\\xfe|\\xfe\\xff', '-P').catch(
      error =>
        error.code === 1
          ? undefined
          : candidates('[^[:print:][:space:]]', '-E').catch(() => undefined),
    );
    if (!raw) {
      return hits;
    }
    const seen = new Set(hits.map(item => item.path));
    let bytes = 0;
    for (const item of raw.toString('utf8').split('\0').slice(0, 2000)) {
      const path =
        scope.commit && item.startsWith(scope.commit + ':')
          ? item.slice(scope.commit.length + 1)
          : item;
      if (!path || seen.has(path)) {
        continue;
      }
      seen.add(path);
      if (hits.length >= 100 || bytes >= 16 * 1024 * 1024) {
        break;
      }
      try {
        const file = await located(scope, path);
        const size = await sizeOf(scope, file);
        if (size > 512 * 1024) {
          continue;
        }
        bytes += size;
        const body = decodeWorkspaceText(await readRange(scope, file, size));
        const line = body
          ?.split(/\r\n?|\n/)
          .findIndex(line => line.toLowerCase().includes(query));
        if (line !== undefined && line >= 0) {
          hits.push({
            path,
            kind: 'file',
            name: path.split('/').at(-1)!,
            line: line + 1,
          });
        }
      } catch {
        // Files may have changed between the index and the preview.
      }
    }
    return hits;
  }
  // A workspace can be a plain directory. Use the same bounded file browser in that case.
  const queue = [''];
  for (
    let i = 0, seen = 0;
    i < queue.length && seen < 2000 && hits.length < 100;
    i++
  ) {
    for (const item of await directoryEntries(scope, queue[i]!).catch(
      () => [],
    )) {
      if (item.kind === 'directory') {
        if (item.name !== 'node_modules') queue.push(item.path);
        continue;
      }
      if (++seen > 2000 || hits.length >= 100) break;
      const file = await diskPath(scope, item.path).catch(() => undefined);
      if (!file) continue;
      const handle = await open(file, 'r').catch(() => undefined);
      if (!handle) continue;
      try {
        if ((await handle.stat()).size > 512 * 1024) continue;
        const body = decodeWorkspaceText(await handle.readFile());
        if (!body) continue;
        const index = body.toLowerCase().indexOf(query);
        if (index >= 0)
          hits.push({...item, line: body.slice(0, index).split('\n').length});
      } finally {
        await handle.close();
      }
    }
  }
  return hits;
}
async function located(scope: Scope, raw: string) {
  const path = workspaceSubpath(scope, raw);
  if (!path) throw missing();
  if (scope.commit) {
    const slash = path.lastIndexOf('/');
    const file = (
      await gitTree(scope, slash < 0 ? '' : path.slice(0, slash))
    ).find(item => item.path === path && item.kind === 'file');
    if (!file) throw missing();
    return {path, oid: file.oid};
  }
  const disk = await diskPath(scope, path);
  if (!(await stat(disk)).isFile()) throw missing();
  return {path, disk};
}
export async function browserFileReference(scope: Scope, raw: string) {
  try {
    return {...fileTarget(raw), path: (await located(scope, raw)).path};
  } catch {
    return null;
  }
}
type LocatedFile = Awaited<ReturnType<typeof located>>;

async function sizeOf(scope: Scope, file: LocatedFile) {
  return file.oid
    ? Number((await git(scope.root, ['cat-file', '-s', file.oid])).toString())
    : (await stat(file.disk!)).size;
}

async function* byteRange(
  scope: Scope,
  file: LocatedFile,
  start: number,
  end: number,
): AsyncGenerator<Buffer> {
  if (end < start) return;
  if (file.disk) {
    const handle = await open(file.disk, 'r');
    try {
      const fresh = await diskPath(scope, file.path);
      const [actual, opened] = await Promise.all([stat(fresh), handle.stat()]);
      if (
        !opened.isFile() ||
        (scope.singleLink && opened.nlink !== 1) ||
        actual.dev !== opened.dev ||
        actual.ino !== opened.ino
      )
        throw missing();
      for await (const chunk of createReadStream('', {
        fd: handle.fd,
        autoClose: false,
        start,
        end,
      }))
        yield chunk as Buffer;
    } finally {
      await handle.close();
    }
    return;
  }
  const child = spawn(
    'git',
    [
      '--no-replace-objects',
      '--no-pager',
      '-C',
      scope.root,
      'cat-file',
      'blob',
      file.oid!,
    ],
    {stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true},
  );
  child.on('error', err => child.stdout.destroy(err));
  let offset = 0;
  try {
    for await (const chunk of child.stdout) {
      const data = Buffer.from(
        chunk.buffer,
        chunk.byteOffset,
        chunk.byteLength,
      );
      const from = Math.max(0, start - offset),
        to = Math.min(data.length, end + 1 - offset);
      if (to > from) yield data.subarray(from, to);
      offset += data.length;
      if (offset > end) break;
    }
  } finally {
    child.kill();
  }
}

async function readRange(scope: Scope, file: LocatedFile, length: number) {
  const chunks: Buffer[] = [];
  for await (const chunk of byteRange(scope, file, 0, length - 1))
    chunks.push(chunk);
  return Buffer.concat(chunks);
}
async function fileMediaType(scope: Scope, file: LocatedFile, size: number) {
  const extension = /\.([a-z\d]+)$/i.exec(file.path)?.[1]?.toLowerCase();
  if (!extension || !Object.hasOwn(nativeMimes, extension)) return;
  const mime = nativeMimes[extension];
  if (
    mime === 'application/pdf' &&
    !(await readRange(scope, file, Math.min(size, 1024)))
      .toString('latin1')
      .includes('%PDF')
  )
    return undefined;
  return mime;
}

export async function readWorkspaceImage(
  scope: Scope,
  path: string,
  limit: number,
) {
  const file = await located(scope, path);
  if (file.path !== path) throw missing();
  const size = await sizeOf(scope, file);
  if (size < 1 || size > limit)
    throw new Error('Image is empty or exceeds the review size limit.');
  const mime = await fileMediaType(scope, file, size);
  if (!mime?.startsWith('image/'))
    throw new Error('A supported image file is required.');
  const bytes = await readRange(scope, file, size);
  if (bytes.length !== size) throw missing();
  return {mime, bytes};
}

export async function browserFilePreview(
  scope: Scope,
  raw: string,
  maxTextBytes = textLimit,
): Promise<WorkspacePreview> {
  const file = await located(scope, raw),
    size = await sizeOf(scope, file);
  const mime = await fileMediaType(scope, file, size);
  if (mime)
    return size > mediaLimit
      ? {kind: 'large', path: file.path}
      : {kind: 'media', path: file.path, mime, size};
  if (size > maxTextBytes) return {kind: 'large', path: file.path};
  const bytes = await readRange(scope, file, size);
  const content = decodeWorkspaceText(bytes);
  return content === undefined
    ? {kind: 'binary', path: file.path}
    : {kind: 'text', path: file.path, content};
}

export async function streamWorkspaceAsset(
  scope: Scope,
  raw: string,
  range: string | undefined,
  res: ServerResponse,
) {
  const file = await located(scope, raw),
    size = await sizeOf(scope, file);
  const mime = await fileMediaType(scope, file, size);
  if (!mime || size > mediaLimit) throw missing();
  let start = 0,
    end = size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    start = match?.[1]
      ? Number(match[1])
      : Math.max(size - Number(match?.[2]), 0);
    end =
      match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if (
      !match ||
      (!match[1] && !match[2]) ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      end < start ||
      start >= size
    ) {
      res.writeHead(416, {'Content-Range': 'bytes */' + size}).end();
      return;
    }
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': mime,
    'Content-Length': Math.max(0, end - start + 1),
    'Accept-Ranges': 'bytes',
    'Content-Disposition': 'attachment',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    ...(range ? {'Content-Range': `bytes ${start}-${end}/${size}`} : {}),
  });
  try {
    await pipeline(Readable.from(byteRange(scope, file, start, end)), res);
  } catch (err) {
    if (!res.destroyed) throw err;
  }
}
