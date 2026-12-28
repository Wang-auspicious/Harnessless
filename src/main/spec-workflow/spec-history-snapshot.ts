import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {deflateSync, inflateSync} from 'node:zlib';
import {ForgeError} from '../../shared/errors.ts';
import {
  validateChangeId,
  type SpecFreezeManifest,
} from '../../shared/spec-workflow.ts';
import type {IncrementalInvalidationPlan} from './self-healing-consistency.ts';

export type SpecHistoryEntryKind = 'baseline' | 'amendment' | 'revert';

export interface SpecHistorySnapshotEntry {
  readonly id: string;
  readonly workflowId: string;
  readonly sessionId: string;
  readonly changeId: string;
  readonly amendmentId: string;
  readonly revision: number;
  readonly kind: SpecHistoryEntryKind;
  readonly summary: string;
  readonly specVersion: string;
  readonly gitSpecRefSha: string | null;
  readonly docRelPaths: readonly string[];
  readonly affectedReqIds: readonly string[];
  readonly invalidationPlan: IncrementalInvalidationPlan | null;
  readonly freezeManifest: SpecFreezeManifest | null;
  readonly derivedTaskCards: Readonly<Record<string, string>> | null;
  readonly snapshotFiles: Readonly<Record<string, string>>;
  readonly revertedFromAmendmentId: string | null;
  readonly authorId: string;
  readonly authorName: string;
  readonly authorKind: 'human' | 'agent';
  readonly createdAt: string;
}

export interface CaptureSpecHistorySnapshotInput {
  readonly db: DatabaseSync;
  readonly workspacePath: string;
  readonly workflowId: string;
  readonly sessionId: string;
  readonly changeId: string;
  readonly amendmentId: string;
  readonly kind: SpecHistoryEntryKind;
  readonly summary: string;
  readonly specVersion: string;
  readonly docRelPaths: readonly string[];
  readonly affectedReqIds: readonly string[];
  readonly invalidationPlan: IncrementalInvalidationPlan | null;
  readonly freezeManifest: SpecFreezeManifest | null;
  readonly derivedTaskCards?: Readonly<Record<string, string>> | null;
  readonly files: Readonly<Record<string, string>>;
  readonly beforePrimaryMarkdown?: string;
  readonly afterPrimaryMarkdown?: string;
  readonly revertedFromAmendmentId?: string | null;
  readonly approvedBy: {
    readonly id: string;
    readonly name: string;
    readonly kind: 'human' | 'agent';
  };
  readonly createdAt?: string;
}

export interface CaptureSpecHistorySnapshotResult {
  readonly entry: SpecHistorySnapshotEntry;
  readonly gitSnapshotMs: number;
  readonly isGitRepo: boolean;
}

interface GitRepositoryProbe {
  readonly isGitRepo: boolean;
  readonly gitDir: string | null;
  readonly commonDir: string | null;
  readonly fastObjectStore: boolean;
}

const INVALID_GIT_REF_CHARS_RE = /[\s~^:?*[\\]|@{|\.\.|\.lock$/;
const SPEC_HISTORY_DOC_KIND_PREFIX = 'spec_package';
const GIT_SNAPSHOT_MAX_BUFFER = 32 * 1024 * 1024;
const STALE_LOCK_AGE_MS = 30_000;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function normalizeLfUtf8(text: string): string {
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return withoutBom.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function sha256NormalizedUtf8(text: string): string {
  return createHash('sha256')
    .update(normalizeLfUtf8(text), 'utf8')
    .digest('hex');
}

export function assertSafeGitChangeId(changeId: string): string {
  const safe = validateChangeId(changeId);
  if (
    safe.startsWith('.') ||
    safe.endsWith('.') ||
    hasControlChar(safe) ||
    INVALID_GIT_REF_CHARS_RE.test(safe)
  ) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Invalid changeId for Git ref namespace: "${changeId}"`,
      400,
    );
  }
  return safe;
}

export function specHistoryRefName(changeId: string): string {
  return `refs/harnessless/spec-history/${assertSafeGitChangeId(changeId)}`;
}

export function ensureSpecHistoryRevisionSchema(db: DatabaseSync): void {
  const tableRow = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'v4_collab_doc_revisions'",
    )
    .get() as {readonly name?: string} | undefined;
  if (!tableRow?.name) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS v4_collab_doc_revisions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        doc_kind TEXT NOT NULL,
        revision INTEGER NOT NULL,
        block_id TEXT NOT NULL,
        block_title TEXT NOT NULL,
        before_markdown TEXT NOT NULL,
        after_markdown TEXT NOT NULL,
        diff_summary TEXT NOT NULL,
        author_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        author_kind TEXT NOT NULL CHECK(author_kind IN ('human','agent')),
        author_color TEXT NOT NULL,
        model_label TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_v4_doc_revisions_session
        ON v4_collab_doc_revisions(session_id, revision DESC);
    `);
  }

  const columns = db
    .prepare('PRAGMA table_info(v4_collab_doc_revisions)')
    .all() as Array<{readonly name?: string}>;
  const existing = new Set(columns.map(col => String(col.name ?? '')));
  const additions: ReadonlyArray<readonly [string, string]> = [
    ['change_id', 'TEXT'],
    ['amendment_id', 'TEXT'],
    ['doc_rel_path', 'TEXT'],
    ['spec_ref_sha', 'TEXT'],
    ['freeze_manifest_json', 'TEXT'],
    ['affected_req_ids_json', 'TEXT'],
    ['invalidation_plan_json', 'TEXT'],
    ['snapshot_files_json', 'TEXT'],
    ['reverted_from_amendment_id', 'TEXT'],
    ['derived_task_cards_json', 'TEXT'],
  ];
  for (const [name, definition] of additions) {
    if (!existing.has(name)) {
      db.exec(
        `ALTER TABLE v4_collab_doc_revisions ADD COLUMN ${name} ${definition}`,
      );
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_v4_doc_revisions_change
      ON v4_collab_doc_revisions(change_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_v4_doc_revisions_amendment
      ON v4_collab_doc_revisions(amendment_id);
  `);
}

function resolveGitDirsFromDotGit(dotGitPath: string): {
  readonly gitDir: string;
  readonly commonDir: string;
} | null {
  try {
    const stat = lstatSync(dotGitPath);
    let gitDir: string;
    if (stat.isDirectory()) {
      gitDir = dotGitPath;
    } else if (stat.isFile()) {
      const text = readFileSync(dotGitPath, 'utf8').trim();
      const match = /^gitdir:\s*(.+)$/i.exec(text);
      if (!match?.[1]) return null;
      const target = match[1].trim();
      gitDir = isAbsolute(target)
        ? resolve(target)
        : resolve(dirname(dotGitPath), target);
    } else {
      return null;
    }

    if (!existsSync(join(gitDir, 'HEAD'))) return null;

    let commonDir = gitDir;
    const commonDirFile = join(gitDir, 'commondir');
    if (existsSync(commonDirFile)) {
      const relCommon = readFileSync(commonDirFile, 'utf8').trim();
      if (relCommon) {
        commonDir = isAbsolute(relCommon)
          ? resolve(relCommon)
          : resolve(gitDir, relCommon);
      }
    }
    if (!existsSync(join(commonDir, 'objects'))) return null;
    return {gitDir, commonDir};
  } catch {
    return null;
  }
}

function supportsFastSha1FilesBackend(commonDir: string): boolean {
  try {
    const configPath = join(commonDir, 'config');
    if (!existsSync(configPath)) return false;
    const configText = readFileSync(configPath, 'utf8').toLowerCase();
    if (/objectformat\s*=\s*sha256/.test(configText)) return false;
    if (/refstorage\s*=\s*reftable/.test(configText)) return false;
    return existsSync(join(commonDir, 'objects'));
  } catch {
    return false;
  }
}

function findAncestorDotGit(startDir: string): string | null {
  let current = resolve(startDir);
  for (let depth = 0; depth < 64; depth += 1) {
    const candidate = join(current, '.git');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

export function detectGitRepository(workspacePath: string): GitRepositoryProbe {
  const root = resolve(workspacePath);
  const directDotGit = join(root, '.git');
  if (!process.env.GIT_DIR && existsSync(directDotGit)) {
    const dirs = resolveGitDirsFromDotGit(directDotGit);
    if (dirs) {
      return {
        isGitRepo: true,
        gitDir: dirs.gitDir,
        commonDir: dirs.commonDir,
        fastObjectStore: supportsFastSha1FilesBackend(dirs.commonDir),
      };
    }
  }

  const ancestorDotGit = !process.env.GIT_DIR ? findAncestorDotGit(root) : null;
  if (!process.env.GIT_DIR && !ancestorDotGit) {
    return {
      isGitRepo: false,
      gitDir: null,
      commonDir: null,
      fastObjectStore: false,
    };
  }

  if (ancestorDotGit) {
    const dirs = resolveGitDirsFromDotGit(ancestorDotGit);
    if (dirs) {
      return {
        isGitRepo: true,
        gitDir: dirs.gitDir,
        commonDir: dirs.commonDir,
        fastObjectStore: supportsFastSha1FilesBackend(dirs.commonDir),
      };
    }
  }

  try {
    const rawGitDir = execFileSync(
      'git',
      ['-C', root, 'rev-parse', '--git-dir'],
      {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ).trim();
    if (!rawGitDir) {
      return {
        isGitRepo: false,
        gitDir: null,
        commonDir: null,
        fastObjectStore: false,
      };
    }
    const gitDir = isAbsolute(rawGitDir)
      ? resolve(rawGitDir)
      : resolve(root, rawGitDir);
    let commonDir = gitDir;
    const commonDirFile = join(gitDir, 'commondir');
    if (existsSync(commonDirFile)) {
      const relCommon = readFileSync(commonDirFile, 'utf8').trim();
      if (relCommon) {
        commonDir = isAbsolute(relCommon)
          ? resolve(relCommon)
          : resolve(gitDir, relCommon);
      }
    }
    return {
      isGitRepo: true,
      gitDir,
      commonDir,
      fastObjectStore: supportsFastSha1FilesBackend(commonDir),
    };
  } catch {
    return {
      isGitRepo: false,
      gitDir: null,
      commonDir: null,
      fastObjectStore: false,
    };
  }
}

interface TreeDirectoryNode {
  readonly files: Map<string, string>;
  readonly dirs: Map<string, TreeDirectoryNode>;
}

function createTreeDirectoryNode(): TreeDirectoryNode {
  return {files: new Map(), dirs: new Map()};
}

function normalizeSnapshotTreeEntries(
  changeId: string,
  files: Readonly<Record<string, string>>,
): TreeDirectoryNode {
  const safeChangeId = assertSafeGitChangeId(changeId);
  const prefix = `docs/changes/${safeChangeId}/`;
  const prefixLower = prefix.toLowerCase();
  const root = createTreeDirectoryNode();

  for (const [rawRelPath, rawContent] of Object.entries(files)) {
    const normalizedRel = rawRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const subPath = normalizedRel.toLowerCase().startsWith(prefixLower)
      ? normalizedRel.slice(prefix.length)
      : normalizedRel;
    const parts = subPath.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i]!;
      let child = cursor.dirs.get(seg);
      if (!child) {
        child = createTreeDirectoryNode();
        cursor.dirs.set(seg, child);
      }
      cursor = child;
    }
    const fileName = parts[parts.length - 1]!;
    cursor.files.set(fileName, normalizeLfUtf8(rawContent));
  }

  return root;
}

let looseTmpSeq = 0;

function writeLooseGitObject(
  objectsDir: string,
  type: 'blob' | 'tree' | 'commit',
  payload: Buffer,
  knownBuckets?: Set<string>,
): string {
  const header = Buffer.from(`${type} ${payload.length}\0`, 'utf8');
  const full = Buffer.allocUnsafe(header.length + payload.length);
  header.copy(full, 0);
  payload.copy(full, header.length);
  const sha = createHash('sha1').update(full).digest('hex');
  const bucket = sha.slice(0, 2);
  const bucketDir = join(objectsDir, bucket);
  const objectPath = join(bucketDir, sha.slice(2));
  if (
    knownBuckets
      ? knownBuckets.has(bucket) && existsSync(objectPath)
      : existsSync(objectPath)
  ) {
    return sha;
  }
  if (!knownBuckets || !knownBuckets.has(bucket)) {
    try {
      mkdirSync(bucketDir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        mkdirSync(bucketDir, {recursive: true});
      } else if (code !== 'EEXIST') {
        throw err;
      }
    }
    knownBuckets?.add(bucket);
  }

  const compressed = deflateSync(full, {level: 1});
  looseTmpSeq = (looseTmpSeq + 1) & 0x7fffffff;
  const tmpPath = join(
    bucketDir,
    `.tmp-${process.pid}-${looseTmpSeq.toString(36)}-${Date.now().toString(36)}`,
  );
  writeFileSync(tmpPath, compressed, {flag: 'wx'});
  try {
    renameSync(tmpPath, objectPath);
  } catch (err) {
    try {
      rmSync(tmpPath, {force: true});
    } catch {
      // Ignore temp cleanup failure.
    }
    if (!existsSync(objectPath)) throw err;
  }
  return sha;
}

function compareGitTreeEntryNames(
  a: {readonly name: string; readonly isDir: boolean},
  b: {readonly name: string; readonly isDir: boolean},
): number {
  const keyA = Buffer.from(a.isDir ? `${a.name}/` : a.name, 'utf8');
  const keyB = Buffer.from(b.isDir ? `${b.name}/` : b.name, 'utf8');
  return Buffer.compare(keyA, keyB);
}

function writeLooseGitTreeRecursive(
  objectsDir: string,
  node: TreeDirectoryNode,
  knownBuckets: Set<string>,
): string {
  const entries: Array<{
    readonly mode: '100644' | '40000';
    readonly name: string;
    readonly isDir: boolean;
    readonly shaHex: string;
  }> = [];

  for (const [name, content] of node.files.entries()) {
    const blobSha = writeLooseGitObject(
      objectsDir,
      'blob',
      Buffer.from(content, 'utf8'),
      knownBuckets,
    );
    entries.push({mode: '100644', name, isDir: false, shaHex: blobSha});
  }

  for (const [name, subNode] of node.dirs.entries()) {
    const subTreeSha = writeLooseGitTreeRecursive(
      objectsDir,
      subNode,
      knownBuckets,
    );
    entries.push({mode: '40000', name, isDir: true, shaHex: subTreeSha});
  }

  entries.sort(compareGitTreeEntryNames);
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    chunks.push(Buffer.from(`${entry.mode} ${entry.name}\0`, 'utf8'));
    chunks.push(Buffer.from(entry.shaHex, 'hex'));
  }
  return writeLooseGitObject(
    objectsDir,
    'tree',
    Buffer.concat(chunks),
    knownBuckets,
  );
}

function readFastGitRef(commonDir: string, refName: string): string | null {
  const refPath = join(commonDir, ...refName.split('/'));
  if (existsSync(refPath)) {
    const val = readFileSync(refPath, 'utf8').trim();
    if (/^[0-9a-f]{40}$/i.test(val)) return val.toLowerCase();
    throw new ForgeError(
      'CONFLICT',
      `Corrupted loose Git ref ${refName}: expected 40-char SHA, got "${val.slice(0, 64)}".`,
      409,
    );
  }
  const packedRefsPath = join(commonDir, 'packed-refs');
  if (existsSync(packedRefsPath)) {
    const lines = readFileSync(packedRefsPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line || line.startsWith('#') || line.startsWith('^')) continue;
      const spaceIdx = line.indexOf(' ');
      if (spaceIdx <= 0) continue;
      const sha = line.slice(0, spaceIdx).trim();
      const ref = line.slice(spaceIdx + 1).trim();
      if (ref === refName && /^[0-9a-f]{40}$/i.test(sha)) {
        return sha.toLowerCase();
      }
    }
  }
  return null;
}

function acquireRefLock(
  lockPath: string,
  payload: string,
  refName: string,
): void {
  try {
    writeFileSync(lockPath, payload, {encoding: 'utf8', flag: 'wx'});
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST') throw err;
  }

  let isStale = false;
  try {
    const st = statSync(lockPath);
    if (Date.now() - st.mtimeMs > STALE_LOCK_AGE_MS) {
      isStale = true;
    }
  } catch {
    isStale = false;
  }

  if (isStale) {
    try {
      rmSync(lockPath, {force: true});
      writeFileSync(lockPath, payload, {encoding: 'utf8', flag: 'wx'});
      return;
    } catch {
      // Fall through to conflict if another writer raced to acquire the lock.
    }
  }

  throw new ForgeError(
    'CONFLICT',
    `Concurrent update lock present on Git ref ${refName} (${lockPath}); retry spec amendment.`,
    409,
  );
}

function updateFastGitRefCas(
  commonDir: string,
  refName: string,
  newCommitSha: string,
  expectedParentSha: string | null,
): void {
  const refPath = join(commonDir, ...refName.split('/'));
  mkdirSync(dirname(refPath), {recursive: true});
  const lockPath = `${refPath}.lock`;
  acquireRefLock(lockPath, `${newCommitSha}\n`, refName);
  try {
    const current = readFastGitRef(commonDir, refName);
    if (current !== expectedParentSha) {
      throw new ForgeError(
        'CONFLICT',
        `CAS mismatch updating ${refName}: expected ${expectedParentSha ?? 'empty'}, found ${current ?? 'empty'}.`,
        409,
      );
    }
    renameSync(lockPath, refPath);
  } catch (err) {
    try {
      rmSync(lockPath, {force: true});
    } catch {
      // Ignore lock cleanup error.
    }
    throw err;
  }
}

function sanitizeGitIdentityField(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\r\n<>]/g, ' ').trim();
  return cleaned || fallback;
}

function writeGitSnapshotViaFastObjects(input: {
  readonly commonDir: string;
  readonly changeId: string;
  readonly files: Readonly<Record<string, string>>;
  readonly commitMessage: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly timestampSec: number;
}): string {
  const objectsDir = join(input.commonDir, 'objects');
  const knownBuckets = new Set<string>();
  try {
    for (const entry of readdirSync(objectsDir)) {
      if (entry.length === 2) knownBuckets.add(entry);
    }
  } catch {
    // Directory will be created on demand.
  }
  const refName = specHistoryRefName(input.changeId);
  const rootNode = normalizeSnapshotTreeEntries(input.changeId, input.files);
  const treeSha = writeLooseGitTreeRecursive(
    objectsDir,
    rootNode,
    knownBuckets,
  );
  const parentSha = readFastGitRef(input.commonDir, refName);

  const author = sanitizeGitIdentityField(input.authorName, 'Harnessless');
  const email = sanitizeGitIdentityField(
    input.authorEmail,
    'spec-history@harnessless.local',
  );
  const commitLines = [`tree ${treeSha}`];
  if (parentSha) commitLines.push(`parent ${parentSha}`);
  commitLines.push(`author ${author} <${email}> ${input.timestampSec} +0000`);
  commitLines.push(
    `committer ${author} <${email}> ${input.timestampSec} +0000`,
  );
  commitLines.push('');
  commitLines.push(normalizeLfUtf8(input.commitMessage));

  const commitSha = writeLooseGitObject(
    objectsDir,
    'commit',
    Buffer.from(commitLines.join('\n'), 'utf8'),
    knownBuckets,
  );
  updateFastGitRefCas(input.commonDir, refName, commitSha, parentSha);
  return commitSha;
}

function runGitPlumbing(
  workspacePath: string,
  args: readonly string[],
  options?: {
    readonly input?: string;
    readonly env?: NodeJS.ProcessEnv;
  },
): string {
  return execFileSync('git', ['-C', workspacePath, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: GIT_SNAPSHOT_MAX_BUFFER,
    input: options?.input,
    env: options?.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function writePlumbingTreeRecursive(
  workspacePath: string,
  node: TreeDirectoryNode,
): string {
  const records: string[] = [];
  for (const [name, content] of node.files.entries()) {
    const blobSha = runGitPlumbing(
      workspacePath,
      ['hash-object', '-w', '--stdin'],
      {input: content},
    ).trim();
    records.push(`100644 blob ${blobSha}\t${name}`);
  }
  for (const [name, subNode] of node.dirs.entries()) {
    const subTreeSha = writePlumbingTreeRecursive(workspacePath, subNode);
    records.push(`040000 tree ${subTreeSha}\t${name}`);
  }
  const treeInput = records.length > 0 ? `${records.join('\0')}\0` : '';
  return runGitPlumbing(workspacePath, ['mktree', '-z'], {
    input: treeInput,
  }).trim();
}

function writeGitSnapshotViaPlumbing(input: {
  readonly workspacePath: string;
  readonly changeId: string;
  readonly files: Readonly<Record<string, string>>;
  readonly commitMessage: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly timestampSec: number;
}): string {
  const refName = specHistoryRefName(input.changeId);
  const rootNode = normalizeSnapshotTreeEntries(input.changeId, input.files);
  const treeSha = writePlumbingTreeRecursive(input.workspacePath, rootNode);

  let parentSha: string | null = null;
  try {
    const resolved = runGitPlumbing(input.workspacePath, [
      'rev-parse',
      '--verify',
      '--quiet',
      refName,
    ]).trim();
    if (resolved) parentSha = resolved;
  } catch {
    parentSha = null;
  }

  const commitArgs = ['commit-tree', treeSha];
  if (parentSha) commitArgs.push('-p', parentSha);
  commitArgs.push('-m', normalizeLfUtf8(input.commitMessage));

  const author = sanitizeGitIdentityField(input.authorName, 'Harnessless');
  const email = sanitizeGitIdentityField(
    input.authorEmail,
    'spec-history@harnessless.local',
  );
  const commitDate = `${input.timestampSec} +0000`;
  const commitSha = runGitPlumbing(input.workspacePath, commitArgs, {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: author,
      GIT_AUTHOR_EMAIL: email,
      GIT_AUTHOR_DATE: commitDate,
      GIT_COMMITTER_NAME: author,
      GIT_COMMITTER_EMAIL: email,
      GIT_COMMITTER_DATE: commitDate,
    },
  }).trim();

  const updateArgs = ['update-ref', refName, commitSha];
  if (parentSha) updateArgs.push(parentSha);
  runGitPlumbing(input.workspacePath, updateArgs);
  return commitSha;
}

function readLooseGitObject(
  objectsDir: string,
  sha: string,
): {readonly type: string; readonly payload: Buffer} | null {
  if (!/^[0-9a-f]{40}$/i.test(sha)) return null;
  const normalized = sha.toLowerCase();
  const objPath = join(objectsDir, normalized.slice(0, 2), normalized.slice(2));
  if (!existsSync(objPath)) return null;
  const raw = inflateSync(readFileSync(objPath));
  const nulIdx = raw.indexOf(0);
  if (nulIdx < 0) return null;
  const header = raw.subarray(0, nulIdx).toString('utf8');
  const spaceIdx = header.indexOf(' ');
  if (spaceIdx < 0) return null;
  return {
    type: header.slice(0, spaceIdx),
    payload: raw.subarray(nulIdx + 1),
  };
}

function readLooseTreeFiles(
  objectsDir: string,
  treeSha: string,
  prefix: string,
  out: Record<string, string>,
): boolean {
  const obj = readLooseGitObject(objectsDir, treeSha);
  if (!obj || obj.type !== 'tree') return false;
  const buf = obj.payload;
  let offset = 0;
  while (offset < buf.length) {
    const spaceIdx = buf.indexOf(0x20, offset);
    if (spaceIdx < 0) return false;
    const mode = buf.subarray(offset, spaceIdx).toString('utf8');
    const nulIdx = buf.indexOf(0, spaceIdx + 1);
    if (nulIdx < 0 || nulIdx + 21 > buf.length) return false;
    const name = buf.subarray(spaceIdx + 1, nulIdx).toString('utf8');
    const shaHex = buf.subarray(nulIdx + 1, nulIdx + 21).toString('hex');
    offset = nulIdx + 21;

    const childPath = prefix ? `${prefix}/${name}` : name;
    if (mode === '40000' || mode === '040000') {
      if (!readLooseTreeFiles(objectsDir, shaHex, childPath, out)) return false;
    } else {
      const blob = readLooseGitObject(objectsDir, shaHex);
      if (!blob || blob.type !== 'blob') return false;
      out[childPath] = normalizeLfUtf8(blob.payload.toString('utf8'));
    }
  }
  return true;
}

export function readGitSpecSnapshot(
  workspacePath: string,
  changeId: string,
  commitSha: string,
): Record<string, string> | null {
  const safeChangeId = assertSafeGitChangeId(changeId);
  const normalizedSha = commitSha.trim();
  if (!/^[0-9a-f]{7,64}$/i.test(normalizedSha)) return null;
  const probe = detectGitRepository(workspacePath);
  if (!probe.isGitRepo) return null;

  const relPrefix = `docs/changes/${safeChangeId}`;
  if (
    probe.fastObjectStore &&
    probe.commonDir &&
    /^[0-9a-f]{40}$/i.test(normalizedSha)
  ) {
    const objectsDir = join(probe.commonDir, 'objects');
    const commitObj = readLooseGitObject(objectsDir, normalizedSha);
    if (commitObj?.type === 'commit') {
      const treeMatch = /^tree ([0-9a-f]{40})$/m.exec(
        commitObj.payload.toString('utf8'),
      );
      if (treeMatch?.[1]) {
        const subFiles: Record<string, string> = {};
        if (readLooseTreeFiles(objectsDir, treeMatch[1], '', subFiles)) {
          const result: Record<string, string> = {};
          for (const [subPath, content] of Object.entries(subFiles)) {
            result[`${relPrefix}/${subPath}`] = content;
          }
          return result;
        }
      }
    }
  }

  try {
    const rawTree = execFileSync(
      'git',
      ['-C', resolve(workspacePath), 'ls-tree', '-r', '-z', normalizedSha],
      {
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: GIT_SNAPSHOT_MAX_BUFFER,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const records = rawTree.split('\0').filter(Boolean);
    const entries: Array<{readonly blobSha: string; readonly subPath: string}> =
      [];
    for (const rec of records) {
      const tabIdx = rec.indexOf('\t');
      if (tabIdx < 0) continue;
      const meta = rec.slice(0, tabIdx).split(' ');
      const type = meta[1];
      const blobSha = meta[2];
      const subPath = rec.slice(tabIdx + 1);
      if (type === 'blob' && blobSha && subPath) {
        entries.push({blobSha, subPath});
      }
    }
    if (entries.length === 0) return {};

    const batchInput = `${entries.map(e => e.blobSha).join('\n')}\n`;
    const batchOutput = execFileSync(
      'git',
      ['-C', resolve(workspacePath), 'cat-file', '--batch'],
      {
        input: batchInput,
        windowsHide: true,
        maxBuffer: GIT_SNAPSHOT_MAX_BUFFER,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const result: Record<string, string> = {};
    let cursor = 0;
    for (const entry of entries) {
      const nlIdx = batchOutput.indexOf(0x0a, cursor);
      if (nlIdx < 0) return null;
      const header = batchOutput.subarray(cursor, nlIdx).toString('utf8');
      const parts = header.split(' ');
      const size = Number(parts[2]);
      if (!Number.isFinite(size) || size < 0) return null;
      const bodyStart = nlIdx + 1;
      const bodyEnd = bodyStart + size;
      const content = batchOutput.subarray(bodyStart, bodyEnd).toString('utf8');
      result[`${relPrefix}/${entry.subPath}`] = normalizeLfUtf8(content);
      cursor = bodyEnd + 1; // Trailing LF separator from cat-file --batch.
    }
    return result;
  } catch {
    return null;
  }
}

function resolveRevisionSessionId(db: DatabaseSync, sessionId: string): string {
  const trimmed = sessionId.trim();
  if (!trimmed) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'sessionId is required for runtime spec revision audit.',
      400,
    );
  }
  const hasSessionsTable = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'v4_master_sessions'",
    )
    .get() as {readonly name?: string} | undefined;
  if (!hasSessionsTable?.name) return trimmed;

  const exact = db
    .prepare('SELECT id FROM v4_master_sessions WHERE id = ?')
    .get(trimmed) as {readonly id?: string} | undefined;
  if (exact?.id) return exact.id;

  throw new ForgeError(
    'VALIDATION_ERROR',
    `Session "${trimmed}" not found for runtime spec revision audit.`,
    400,
  );
}

function runInImmediateTransaction<T>(db: DatabaseSync, fn: () => T): T {
  let useSavepoint = false;
  const savepoint = `sp_spec_hist_${randomUUID().slice(0, 8)}`;
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/within a transaction/i.test(msg)) {
      useSavepoint = true;
      db.exec(`SAVEPOINT ${savepoint}`);
    } else {
      throw err;
    }
  }
  try {
    const result = fn();
    db.exec(useSavepoint ? `RELEASE SAVEPOINT ${savepoint}` : 'COMMIT');
    return result;
  } catch (err) {
    try {
      if (useSavepoint) {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      } else {
        db.exec('ROLLBACK');
      }
    } catch {
      // Ignore rollback cleanup failure.
    }
    throw err;
  }
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapRevisionRow(
  row: Record<string, unknown>,
): SpecHistorySnapshotEntry {
  const docKind = String(row.doc_kind ?? '');
  const kind: SpecHistoryEntryKind = docKind.endsWith(':baseline')
    ? 'baseline'
    : docKind.endsWith(':revert')
      ? 'revert'
      : 'amendment';
  const rawRel = String(row.doc_rel_path ?? '');
  const docRelPaths = rawRel
    ? rawRel
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean)
    : [];
  const rawFiles = safeJsonParse<Record<string, string>>(
    row.snapshot_files_json,
    {},
  );
  return {
    id: String(row.id),
    workflowId: String(row.block_id ?? ''),
    sessionId: String(row.session_id ?? ''),
    changeId: String(row.change_id ?? ''),
    amendmentId: String(row.amendment_id ?? row.id),
    revision: Number(row.revision ?? 0),
    kind,
    summary: String(row.diff_summary ?? ''),
    specVersion: String(row.block_title ?? '1.0.0'),
    gitSpecRefSha: row.spec_ref_sha ? String(row.spec_ref_sha) : null,
    docRelPaths,
    affectedReqIds: safeJsonParse<string[]>(row.affected_req_ids_json, []),
    invalidationPlan: safeJsonParse<IncrementalInvalidationPlan | null>(
      row.invalidation_plan_json,
      null,
    ),
    freezeManifest: safeJsonParse<SpecFreezeManifest | null>(
      row.freeze_manifest_json,
      null,
    ),
    derivedTaskCards: safeJsonParse<Record<string, string> | null>(
      row.derived_task_cards_json,
      null,
    ),
    snapshotFiles: rawFiles,
    revertedFromAmendmentId: row.reverted_from_amendment_id
      ? String(row.reverted_from_amendment_id)
      : null,
    authorId: String(row.author_id ?? ''),
    authorName: String(row.author_name ?? ''),
    authorKind: String(row.author_kind) === 'human' ? 'human' : 'agent',
    createdAt: String(row.created_at ?? ''),
  };
}

export function listSpecHistorySnapshots(
  db: DatabaseSync,
  changeId: string,
  options?: {readonly workflowId?: string; readonly limit?: number},
): readonly SpecHistorySnapshotEntry[] {
  ensureSpecHistoryRevisionSchema(db);
  const safeChangeId = assertSafeGitChangeId(changeId);
  const limit = Math.max(1, Math.min(500, options?.limit ?? 200));
  const rows = options?.workflowId
    ? (db
        .prepare(
          `SELECT * FROM v4_collab_doc_revisions
           WHERE change_id = ? AND block_id = ? AND doc_kind LIKE 'spec_package:%'
           ORDER BY revision DESC, created_at DESC LIMIT ?`,
        )
        .all(safeChangeId, options.workflowId, limit) as Record<
        string,
        unknown
      >[])
    : (db
        .prepare(
          `SELECT * FROM v4_collab_doc_revisions
           WHERE change_id = ? AND doc_kind LIKE 'spec_package:%'
           ORDER BY revision DESC, created_at DESC LIMIT ?`,
        )
        .all(safeChangeId, limit) as Record<string, unknown>[]);
  return rows.map(mapRevisionRow);
}

export function captureSpecHistorySnapshot(
  input: CaptureSpecHistorySnapshotInput,
): CaptureSpecHistorySnapshotResult {
  ensureSpecHistoryRevisionSchema(input.db);
  const safeChangeId = assertSafeGitChangeId(input.changeId);
  if (!input.workflowId.trim()) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'workflowId is required for spec history snapshot.',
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
      'approvedBy actor is required for spec history snapshot.',
      400,
    );
  }
  // Validate session & foreign-key prerequisites BEFORE writing any Git objects or advancing refs.
  const resolvedSessionId = resolveRevisionSessionId(input.db, input.sessionId);

  const createdAt = input.createdAt ?? new Date().toISOString();
  const timestampSec =
    Math.floor(Date.parse(createdAt) / 1000) || Math.floor(Date.now() / 1000);

  const normalizedFiles: Record<string, string> = {};
  for (const key of Object.keys(input.files).sort()) {
    normalizedFiles[key] = normalizeLfUtf8(input.files[key] ?? '');
  }

  const probe = detectGitRepository(input.workspacePath);
  let gitSpecRefSha: string | null = null;
  let gitSnapshotMs = 0;

  if (probe.isGitRepo) {
    const commitMessage = JSON.stringify({
      amendmentId: input.amendmentId,
      kind: input.kind,
      changeId: safeChangeId,
      workflowId: input.workflowId,
      specVersion: input.specVersion,
      summary: input.summary,
      affectedReqIds: input.affectedReqIds,
      revertedFromAmendmentId: input.revertedFromAmendmentId ?? null,
    });
    const t0 = performance.now();
    if (probe.fastObjectStore && probe.commonDir) {
      gitSpecRefSha = writeGitSnapshotViaFastObjects({
        commonDir: probe.commonDir,
        changeId: safeChangeId,
        files: normalizedFiles,
        commitMessage,
        authorName: input.approvedBy.name,
        authorEmail: `${input.approvedBy.id.replace(/[^a-zA-Z0-9._-]/g, '-')}@harnessless.local`,
        timestampSec,
      });
    } else {
      gitSpecRefSha = writeGitSnapshotViaPlumbing({
        workspacePath: resolve(input.workspacePath),
        changeId: safeChangeId,
        files: normalizedFiles,
        commitMessage,
        authorName: input.approvedBy.name,
        authorEmail: `${input.approvedBy.id.replace(/[^a-zA-Z0-9._-]/g, '-')}@harnessless.local`,
        timestampSec,
      });
    }
    gitSnapshotMs = Number((performance.now() - t0).toFixed(2));
  }

  const id = `srev-${randomUUID().slice(0, 12)}`;
  const docKind = `${SPEC_HISTORY_DOC_KIND_PREFIX}:${input.kind}`;
  const derivedCards = input.derivedTaskCards
    ? {...input.derivedTaskCards}
    : null;

  const nextRevision = runInImmediateTransaction(input.db, () => {
    const maxRevRow = input.db
      .prepare(
        `SELECT MAX(revision) AS max_rev FROM v4_collab_doc_revisions
         WHERE change_id = ? AND block_id = ? AND doc_kind LIKE 'spec_package:%'`,
      )
      .get(safeChangeId, input.workflowId) as
      {readonly max_rev?: number | null} | undefined;
    const rev = Number(maxRevRow?.max_rev ?? 0) + 1;

    input.db
      .prepare(
        `INSERT INTO v4_collab_doc_revisions (
          id, session_id, doc_kind, revision, block_id, block_title,
          before_markdown, after_markdown, diff_summary,
          author_id, author_name, author_kind, author_color, model_label, created_at,
          change_id, amendment_id, doc_rel_path, spec_ref_sha,
          freeze_manifest_json, affected_req_ids_json, invalidation_plan_json,
          snapshot_files_json, reverted_from_amendment_id, derived_task_cards_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        resolvedSessionId,
        docKind,
        rev,
        input.workflowId,
        input.specVersion,
        normalizeLfUtf8(input.beforePrimaryMarkdown ?? ''),
        normalizeLfUtf8(input.afterPrimaryMarkdown ?? ''),
        input.summary,
        input.approvedBy.id,
        input.approvedBy.name,
        input.approvedBy.kind,
        input.approvedBy.kind === 'human' ? '#2563eb' : '#7c3aed',
        input.kind === 'revert'
          ? 'runtime-spec-rollback'
          : 'runtime-spec-amendment',
        createdAt,
        safeChangeId,
        input.amendmentId,
        input.docRelPaths.join('\n'),
        gitSpecRefSha,
        input.freezeManifest ? JSON.stringify(input.freezeManifest) : null,
        JSON.stringify(input.affectedReqIds),
        input.invalidationPlan ? JSON.stringify(input.invalidationPlan) : null,
        JSON.stringify(normalizedFiles),
        input.revertedFromAmendmentId ?? null,
        derivedCards ? JSON.stringify(derivedCards) : null,
      );
    return rev;
  });

  const entry: SpecHistorySnapshotEntry = {
    id,
    workflowId: input.workflowId,
    sessionId: resolvedSessionId,
    changeId: safeChangeId,
    amendmentId: input.amendmentId,
    revision: nextRevision,
    kind: input.kind,
    summary: input.summary,
    specVersion: input.specVersion,
    gitSpecRefSha,
    docRelPaths: [...input.docRelPaths],
    affectedReqIds: [...input.affectedReqIds],
    invalidationPlan: input.invalidationPlan,
    freezeManifest: input.freezeManifest,
    derivedTaskCards: derivedCards,
    snapshotFiles: normalizedFiles,
    revertedFromAmendmentId: input.revertedFromAmendmentId ?? null,
    authorId: input.approvedBy.id,
    authorName: input.approvedBy.name,
    authorKind: input.approvedBy.kind,
    createdAt,
  };

  return {
    entry,
    gitSnapshotMs,
    isGitRepo: probe.isGitRepo,
  };
}
