import {createHash, randomUUID} from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';

export interface CodexHomeOptions {
  readonly isolatedHome?: string;
  readonly sourceHome?: string;
  readonly userDataDir?: string;
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly skipElectronLookup?: boolean;
}

export type CodexAuthSyncAction =
  | 'source-to-isolated'
  | 'isolated-to-source'
  | 'unchanged'
  | 'skipped'
  | 'skipped-invalid';

export type CodexFileSyncAction =
  'copied' | 'unchanged' | 'skipped' | 'skipped-invalid';

export type CodexDirLinkAction = 'linked' | 'copied' | 'unchanged' | 'skipped';

export interface PreparedCodexHome {
  readonly isolatedHome: string;
  readonly sourceHome: string;
  readonly isolated: boolean;
  readonly authSync: CodexAuthSyncAction;
  readonly files: Readonly<Record<string, CodexFileSyncAction>>;
  readonly directories: Readonly<Record<string, CodexDirLinkAction>>;
}

export interface CodexMetadataPaths {
  readonly isolatedHome: string;
  readonly sourceHome: string;
  readonly authReady: boolean;
  readonly configPath: string | null;
  readonly modelsCachePath: string | null;
}

export interface LegacyRolloutMigrationResult {
  readonly migrated: boolean;
  readonly alreadyPresent: boolean;
  readonly sourcePath?: string;
  readonly targetPath?: string;
  readonly reason?:
    'invalid-thread-id' | 'same-home' | 'not-found' | 'copy-failed';
}

interface InspectedFile {
  readonly exists: boolean;
  readonly valid: boolean;
  readonly mtimeMs: number;
  readonly sha256: string;
  readonly bytes?: Buffer;
}

const SYNCED_CONFIG_FILES: readonly {
  readonly name: string;
  readonly requireValidJson: boolean;
  readonly preferNewerDest: boolean;
}[] = [
  {name: 'config.toml', requireValidJson: false, preferNewerDest: false},
  {name: 'models_cache.json', requireValidJson: true, preferNewerDest: true},
  {name: 'version.json', requireValidJson: true, preferNewerDest: false},
  {name: 'installation_id', requireValidJson: false, preferNewerDest: false},
];

// Personal lifecycle hooks (hooks.json) belong to the user's interactive desktop profile
// and must not fire inside isolated background Harnessless workers.
const LINKED_CAPABILITY_DIRS = ['skills', 'rules'] as const;

const MAX_ROLLOUT_WALK_DEPTH = 6;
const MAX_ROLLOUT_DIRS_VISITED = 2_000;
const MAX_ROLLOUT_ENTRIES_SCANNED = 20_000;
const WINDOWS_RENAME_RETRY_DELAYS_MS = [15, 30, 60, 120] as const;
const SAFE_THREAD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/;
const activeAuthSyncKeys = new Set<string>();
const sleepSyncBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(delayMs: number): void {
  if (delayMs <= 0) return;
  try {
    Atomics.wait(sleepSyncBuffer, 0, 0, delayMs);
  } catch {
    const until = Date.now() + delayMs;
    while (Date.now() < until) {
      // Short bounded fallback when Atomics.wait is unavailable.
    }
  }
}

function removeLinkOnly(linkPath: string): void {
  try {
    unlinkSync(linkPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (
      process.platform === 'win32' &&
      (code === 'EPERM' || code === 'EISDIR' || code === 'EACCES')
    ) {
      rmdirSync(linkPath);
      return;
    }
    throw err;
  }
}

export function sameFsPath(a: string, b: string): boolean {
  const left = resolve(a);
  const right = resolve(b);
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

export function isSafeCodexThreadId(threadId: string): boolean {
  const trimmed = threadId.trim();
  return (
    trimmed.length > 0 &&
    trimmed === threadId &&
    !trimmed.includes('..') &&
    SAFE_THREAD_ID_RE.test(trimmed)
  );
}

function tryGetElectronUserData(): string | undefined {
  if (!process.versions.electron) return undefined;
  try {
    const req = createRequire(import.meta.url);
    const electronModuleId = ['elec', 'tron'].join('');
    const electronMod = req(electronModuleId) as {
      readonly app?: {readonly getPath?: (name: string) => string};
    };
    const userData = electronMod?.app?.getPath?.('userData')?.trim();
    return userData || undefined;
  } catch {
    return undefined;
  }
}

export function resolveIsolatedCodexHome(options?: CodexHomeOptions): string {
  const env = options?.env ?? process.env;
  const explicitIsolated = options?.isolatedHome?.trim();
  if (explicitIsolated) return resolve(explicitIsolated);

  const envIsolated = env['HARNESSLESS_CODEX_HOME']?.trim();
  if (envIsolated) return resolve(envIsolated);

  const explicitUserData = options?.userDataDir?.trim();
  if (explicitUserData) return join(resolve(explicitUserData), 'codex-home');

  if (!options?.skipElectronLookup && !options?.env && !options?.homeDir) {
    const electronUserData = tryGetElectronUserData();
    if (electronUserData) return join(resolve(electronUserData), 'codex-home');
  }

  const envUserData = env['HARNESSLESS_USER_DATA_DIR']?.trim();
  if (envUserData) return join(resolve(envUserData), 'codex-home');

  const envDataDir = env['HARNESSLESS_DATA_DIR']?.trim();
  if (envDataDir) return join(resolve(envDataDir), 'codex-home');

  const baseHome = resolve(options?.homeDir?.trim() || homedir());
  return join(baseHome, '.harnessless', 'codex-home');
}

export function resolveSourceCodexHome(
  options?: CodexHomeOptions,
  isolatedHome?: string,
): string {
  const env = options?.env ?? process.env;
  const explicitSource = options?.sourceHome?.trim();
  if (explicitSource) return resolve(explicitSource);

  const envSource = env['HARNESSLESS_SOURCE_CODEX_HOME']?.trim();
  if (envSource) return resolve(envSource);

  const resolvedIsolated = isolatedHome
    ? resolve(isolatedHome)
    : resolveIsolatedCodexHome(options);
  const envCodexHome = env['CODEX_HOME']?.trim();
  if (envCodexHome && !sameFsPath(envCodexHome, resolvedIsolated)) {
    return resolve(envCodexHome);
  }

  const baseHome = resolve(options?.homeDir?.trim() || homedir());
  return join(baseHome, '.codex');
}

function sha256Bytes(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function isDirectoryPath(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function inspectFile(
  filePath: string,
  opts: {
    readonly requireValidJson: boolean;
    readonly requirePlainObject?: boolean;
  },
): InspectedFile {
  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    return {exists: false, valid: false, mtimeMs: 0, sha256: ''};
  }
  if (!stat.isFile()) {
    return {exists: false, valid: false, mtimeMs: 0, sha256: ''};
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(filePath);
  } catch {
    return {exists: true, valid: false, mtimeMs: stat.mtimeMs, sha256: ''};
  }
  const sha256 = sha256Bytes(bytes);
  if (opts.requireValidJson) {
    if (bytes.length === 0) {
      return {exists: true, valid: false, mtimeMs: stat.mtimeMs, sha256};
    }
    try {
      const parsed: unknown = JSON.parse(bytes.toString('utf8'));
      const valid = opts.requirePlainObject
        ? typeof parsed === 'object' &&
          parsed !== null &&
          !Array.isArray(parsed)
        : parsed !== null && typeof parsed === 'object';
      return valid
        ? {exists: true, valid: true, mtimeMs: stat.mtimeMs, sha256, bytes}
        : {exists: true, valid: false, mtimeMs: stat.mtimeMs, sha256};
    } catch {
      return {exists: true, valid: false, mtimeMs: stat.mtimeMs, sha256};
    }
  }
  return {exists: true, valid: true, mtimeMs: stat.mtimeMs, sha256, bytes};
}

function applyMtimeBestEffort(filePath: string, mtimeMs?: number): void {
  if (typeof mtimeMs === 'number' && Number.isFinite(mtimeMs) && mtimeMs > 0) {
    const ts = new Date(mtimeMs);
    try {
      utimesSync(filePath, ts, ts);
    } catch {
      // Ignore utimes failures on restricted filesystems.
    }
  }
}

function renameWithBackoff(
  tmpPath: string,
  destPath: string,
  abortIfNewerThan?: {
    readonly mtimeMs: number;
    readonly requirePlainObject?: boolean;
  },
): 'written' | 'aborted-newer' {
  const maxAttempts = WINDOWS_RENAME_RETRY_DELAYS_MS.length + 1;
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (abortIfNewerThan) {
      const latestDest = inspectFile(destPath, {
        requireValidJson: true,
        requirePlainObject: abortIfNewerThan.requirePlainObject,
      });
      if (latestDest.valid && latestDest.mtimeMs > abortIfNewerThan.mtimeMs) {
        rmSync(tmpPath, {force: true});
        return 'aborted-newer';
      }
    }
    try {
      renameSync(tmpPath, destPath);
      return 'written';
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException | null)?.code;
      const retryableWin =
        process.platform === 'win32' &&
        (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES');
      if (!retryableWin || attempt >= WINDOWS_RENAME_RETRY_DELAYS_MS.length) {
        throw err;
      }
      sleepSyncMs(WINDOWS_RENAME_RETRY_DELAYS_MS[attempt]!);
    }
  }
  throw lastErr;
}

function atomicWriteBytes(
  destPath: string,
  bytes: Buffer,
  mtimeMs?: number,
  mode?: number,
  abortIfNewerThan?: {
    readonly mtimeMs: number;
    readonly requirePlainObject?: boolean;
  },
): 'written' | 'aborted-newer' {
  const dir = dirname(destPath);
  mkdirSync(dir, {recursive: true});
  const tmpPath = join(
    dir,
    `.${basename(destPath)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`,
  );
  try {
    writeFileSync(tmpPath, bytes, mode !== undefined ? {mode} : undefined);
    applyMtimeBestEffort(tmpPath, mtimeMs);
    return renameWithBackoff(tmpPath, destPath, abortIfNewerThan);
  } catch (err) {
    rmSync(tmpPath, {force: true});
    throw err;
  }
}

function atomicCopyFile(
  sourcePath: string,
  destPath: string,
  mtimeMs?: number,
): void {
  const dir = dirname(destPath);
  mkdirSync(dir, {recursive: true});
  const tmpPath = join(
    dir,
    `.${basename(destPath)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`,
  );
  try {
    copyFileSync(sourcePath, tmpPath);
    applyMtimeBestEffort(tmpPath, mtimeMs);
    renameWithBackoff(tmpPath, destPath);
  } catch (err) {
    rmSync(tmpPath, {force: true});
    throw err;
  }
}

export function syncCodexAuthJson(
  sourceHome: string,
  isolatedHome: string,
): CodexAuthSyncAction {
  if (sameFsPath(sourceHome, isolatedHome)) return 'unchanged';
  const pairKey = [resolve(sourceHome), resolve(isolatedHome)]
    .map(p => (process.platform === 'win32' ? p.toLowerCase() : p))
    .sort()
    .join('\0');
  if (activeAuthSyncKeys.has(pairKey)) return 'unchanged';
  activeAuthSyncKeys.add(pairKey);
  try {
    const sourceAuth = join(sourceHome, 'auth.json');
    const isolatedAuth = join(isolatedHome, 'auth.json');
    const source = inspectFile(sourceAuth, {
      requireValidJson: true,
      requirePlainObject: true,
    });
    const isolated = inspectFile(isolatedAuth, {
      requireValidJson: true,
      requirePlainObject: true,
    });

    if (source.valid && isolated.valid) {
      if (source.sha256 === isolated.sha256) return 'unchanged';
      if (isolated.mtimeMs > source.mtimeMs) {
        const outcome = atomicWriteBytes(
          sourceAuth,
          isolated.bytes!,
          isolated.mtimeMs,
          0o600,
          {mtimeMs: isolated.mtimeMs, requirePlainObject: true},
        );
        return outcome === 'written' ? 'isolated-to-source' : 'unchanged';
      }
      const outcome = atomicWriteBytes(
        isolatedAuth,
        source.bytes!,
        source.mtimeMs,
        0o600,
        {mtimeMs: source.mtimeMs, requirePlainObject: true},
      );
      return outcome === 'written' ? 'source-to-isolated' : 'unchanged';
    }

    if (source.valid && !isolated.valid) {
      const outcome = atomicWriteBytes(
        isolatedAuth,
        source.bytes!,
        source.mtimeMs,
        0o600,
        {mtimeMs: source.mtimeMs, requirePlainObject: true},
      );
      return outcome === 'written' ? 'source-to-isolated' : 'unchanged';
    }

    if (isolated.valid && !source.exists) {
      if (!isDirectoryPath(sourceHome)) return 'skipped';
      const outcome = atomicWriteBytes(
        sourceAuth,
        isolated.bytes!,
        isolated.mtimeMs,
        0o600,
        {mtimeMs: isolated.mtimeMs, requirePlainObject: true},
      );
      return outcome === 'written' ? 'isolated-to-source' : 'unchanged';
    }

    if (source.exists || isolated.exists) {
      return 'skipped-invalid';
    }
    return 'skipped';
  } finally {
    activeAuthSyncKeys.delete(pairKey);
  }
}

function syncSingleConfigFile(
  sourcePath: string,
  destPath: string,
  opts: {readonly requireValidJson: boolean; readonly preferNewerDest: boolean},
): CodexFileSyncAction {
  const source = inspectFile(sourcePath, {
    requireValidJson: opts.requireValidJson,
  });
  if (!source.exists) return 'skipped';
  if (!source.valid || !source.bytes) return 'skipped-invalid';

  const dest = inspectFile(destPath, {
    requireValidJson: opts.requireValidJson,
  });
  if (!dest.exists || !dest.valid) {
    atomicWriteBytes(destPath, source.bytes, source.mtimeMs);
    return 'copied';
  }
  if (source.sha256 === dest.sha256) return 'unchanged';
  if (opts.preferNewerDest && dest.mtimeMs > source.mtimeMs) return 'unchanged';
  if (source.mtimeMs >= dest.mtimeMs) {
    atomicWriteBytes(destPath, source.bytes, source.mtimeMs);
    return 'copied';
  }
  return 'unchanged';
}

export function linkOrCopyCodexDirectory(
  sourceDir: string,
  destDir: string,
): CodexDirLinkAction {
  if (!isDirectoryPath(sourceDir)) return 'skipped';
  if (sameFsPath(sourceDir, destDir)) return 'unchanged';

  const existing = lstatSync(destDir, {throwIfNoEntry: false});
  if (existing) {
    if (existing.isSymbolicLink()) {
      try {
        if (sameFsPath(realpathSync(destDir), realpathSync(sourceDir))) {
          return 'unchanged';
        }
      } catch {
        // Broken link; recreate below.
      }
      // Remove only the stale symlink/junction itself, never recursing into its target.
      removeLinkOnly(destDir);
    } else if (existing.isDirectory()) {
      cpSync(sourceDir, destDir, {recursive: true, force: true});
      return 'copied';
    } else {
      return 'skipped';
    }
  }

  mkdirSync(dirname(destDir), {recursive: true});
  try {
    symlinkSync(
      sourceDir,
      destDir,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    return 'linked';
  } catch {
    cpSync(sourceDir, destDir, {recursive: true, force: true});
    return 'copied';
  }
}

export function prepareIsolatedCodexHome(
  options?: CodexHomeOptions,
): PreparedCodexHome {
  const isolatedHome = resolveIsolatedCodexHome(options);
  const sourceHome = resolveSourceCodexHome(options, isolatedHome);
  mkdirSync(isolatedHome, {recursive: true});

  if (sameFsPath(isolatedHome, sourceHome)) {
    return {
      isolatedHome,
      sourceHome,
      isolated: false,
      authSync: 'unchanged',
      files: {},
      directories: {},
    };
  }

  let authSync: CodexAuthSyncAction = 'skipped';
  try {
    authSync = syncCodexAuthJson(sourceHome, isolatedHome);
  } catch {
    authSync = 'skipped';
  }

  const files: Record<string, CodexFileSyncAction> = {};
  for (const entry of SYNCED_CONFIG_FILES) {
    try {
      files[entry.name] = syncSingleConfigFile(
        join(sourceHome, entry.name),
        join(isolatedHome, entry.name),
        entry,
      );
    } catch {
      files[entry.name] = 'skipped';
    }
  }

  const directories: Record<string, CodexDirLinkAction> = {};
  for (const dirName of LINKED_CAPABILITY_DIRS) {
    try {
      directories[dirName] = linkOrCopyCodexDirectory(
        join(sourceHome, dirName),
        join(isolatedHome, dirName),
      );
    } catch {
      directories[dirName] = 'skipped';
    }
  }

  return {
    isolatedHome,
    sourceHome,
    isolated: true,
    authSync,
    files,
    directories,
  };
}

function pickFresherExistingFile(
  primary: string,
  secondary: string,
): string | null {
  const statSafe = (filePath: string) => {
    try {
      const st = statSync(filePath);
      return st.isFile() ? st : null;
    } catch {
      return null;
    }
  };
  const a = statSafe(primary);
  const b = sameFsPath(primary, secondary) ? null : statSafe(secondary);
  if (a && b) return a.mtimeMs >= b.mtimeMs ? primary : secondary;
  if (a) return primary;
  if (b) return secondary;
  return null;
}

/**
 * Strictly read-only metadata resolution across the isolated and source Codex
 * homes for fast synchronous discovery without touching any SQLite files.
 */
export function resolveCodexMetadataPaths(
  options?: CodexHomeOptions,
): CodexMetadataPaths {
  const isolatedHome = resolveIsolatedCodexHome(options);
  const sourceHome = resolveSourceCodexHome(options, isolatedHome);
  const isolatedAuth = join(isolatedHome, 'auth.json');
  const sourceAuth = join(sourceHome, 'auth.json');
  const authReady = pickFresherExistingFile(isolatedAuth, sourceAuth) !== null;
  const configPath = pickFresherExistingFile(
    join(isolatedHome, 'config.toml'),
    join(sourceHome, 'config.toml'),
  );
  const modelsCachePath = pickFresherExistingFile(
    join(isolatedHome, 'models_cache.json'),
    join(sourceHome, 'models_cache.json'),
  );
  return {
    isolatedHome,
    sourceHome,
    authReady,
    configPath,
    modelsCachePath,
  };
}

function matchesRolloutFileName(fileName: string, threadId: string): boolean {
  const exactSuffix = `-${threadId}.jsonl`;
  const exactName = `${threadId}.jsonl`;
  if (fileName === exactName || fileName.endsWith(exactSuffix)) return true;
  if (process.platform === 'win32') {
    const lower = fileName.toLowerCase();
    return (
      lower === exactName.toLowerCase() ||
      lower.endsWith(exactSuffix.toLowerCase())
    );
  }
  return false;
}

export function findCodexRolloutInSessions(
  sessionsRoot: string,
  threadId: string,
): string | null {
  if (!isSafeCodexThreadId(threadId) || !isDirectoryPath(sessionsRoot)) {
    return null;
  }

  let dirsVisited = 0;
  let entriesScanned = 0;
  const walk = (dir: string, depth: number): string | null => {
    if (
      depth > MAX_ROLLOUT_WALK_DEPTH ||
      dirsVisited >= MAX_ROLLOUT_DIRS_VISITED ||
      entriesScanned >= MAX_ROLLOUT_ENTRIES_SCANNED
    ) {
      return null;
    }
    dirsVisited += 1;
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch {
      return null;
    }
    const subdirs: string[] = [];
    for (const entry of entries) {
      entriesScanned += 1;
      if (entriesScanned > MAX_ROLLOUT_ENTRIES_SCANNED) return null;
      if (entry.isSymbolicLink()) continue;
      if (entry.isFile() && matchesRolloutFileName(entry.name, threadId)) {
        return join(dir, entry.name);
      }
      if (entry.isDirectory()) {
        subdirs.push(entry.name);
      }
    }
    // Traverse newest YYYY/MM/DD directories first for fast hits on recent sessions.
    subdirs.sort((a, b) => b.localeCompare(a));
    for (const name of subdirs) {
      const hit = walk(join(dir, name), depth + 1);
      if (hit) return hit;
    }
    return null;
  };

  return walk(sessionsRoot, 0);
}

/**
 * Performs a strictly read-only single-rollout copy from the legacy source
 * `~/.codex/sessions` tree into the isolated `<isolated>/sessions` tree.
 * Never modifies, renames, or deletes any file in the source directory.
 */
export function migrateLegacyCodexRollout(input: {
  readonly threadId: string;
  readonly sourceHome?: string;
  readonly isolatedHome?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly skipElectronLookup?: boolean;
}): LegacyRolloutMigrationResult {
  if (!isSafeCodexThreadId(input.threadId)) {
    return {
      migrated: false,
      alreadyPresent: false,
      reason: 'invalid-thread-id',
    };
  }
  const isolatedHome = resolveIsolatedCodexHome(input);
  const sourceHome = resolveSourceCodexHome(input, isolatedHome);
  if (sameFsPath(sourceHome, isolatedHome)) {
    return {migrated: false, alreadyPresent: false, reason: 'same-home'};
  }

  const isolatedSessionsDir = join(isolatedHome, 'sessions');
  const existingTarget = findCodexRolloutInSessions(
    isolatedSessionsDir,
    input.threadId,
  );
  if (existingTarget) {
    return {
      migrated: false,
      alreadyPresent: true,
      targetPath: existingTarget,
    };
  }

  const sourceSessionsDir = join(sourceHome, 'sessions');
  const sourceFile = findCodexRolloutInSessions(
    sourceSessionsDir,
    input.threadId,
  );
  if (!sourceFile) {
    return {migrated: false, alreadyPresent: false, reason: 'not-found'};
  }

  const relPath = relative(sourceSessionsDir, sourceFile);
  if (
    !relPath ||
    relPath.startsWith('..') ||
    isAbsolute(relPath) ||
    relPath.includes('\0')
  ) {
    return {migrated: false, alreadyPresent: false, reason: 'not-found'};
  }

  const targetPath = join(isolatedSessionsDir, relPath);
  try {
    const stat = statSync(sourceFile);
    atomicCopyFile(sourceFile, targetPath, stat.mtimeMs);
    return {
      migrated: true,
      alreadyPresent: false,
      sourcePath: sourceFile,
      targetPath,
    };
  } catch {
    return {
      migrated: false,
      alreadyPresent: false,
      sourcePath: sourceFile,
      targetPath,
      reason: 'copy-failed',
    };
  }
}
