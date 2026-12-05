import {cpSync, existsSync, mkdirSync, readdirSync} from 'node:fs';
import {basename, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';
import {isTransientSqliteContention} from '../persistence/sqlite-hardening.ts';

const PRODUCT_NAMESPACE = 'harnessless';
const PRODUCT_DATA_DIR = `${PRODUCT_NAMESPACE}-v2.2`;

export function runtimeNamespace(_dataDir?: string): string {
  return PRODUCT_NAMESPACE;
}

function findLegacyDataDir(
  profile: string,
): {dir: string; legacyName: string} | null {
  if (!existsSync(profile)) return null;
  const candidates: Array<{dir: string; legacyName: string}> = [];
  for (const entry of readdirSync(profile, {withFileTypes: true})) {
    if (!entry.isDirectory() || entry.name === PRODUCT_DATA_DIR) continue;
    const match = /^([a-z0-9_-]+)-v2\.2$/i.exec(entry.name);
    if (!match || match[1]!.toLowerCase() === PRODUCT_NAMESPACE) continue;
    const dir = join(profile, entry.name);
    const legacyName = match[1]!;
    if (
      existsSync(join(dir, `${legacyName}.sqlite`)) &&
      existsSync(join(dir, 'bots', 'chief-supervisor', 'bot.manifest.json'))
    ) {
      candidates.push({dir, legacyName});
    }
  }
  return candidates.length === 1 ? candidates[0]! : null;
}

function migrateLegacyDirectoryIfNeeded(
  profile: string,
  targetDir: string,
): void {
  const targetDb = join(targetDir, `${PRODUCT_NAMESPACE}.sqlite`);
  if (existsSync(targetDb)) return;
  const legacy = findLegacyDataDir(profile);
  if (!legacy) return;
  mkdirSync(targetDir, {recursive: true});
  const legacyDbPrefix = `${legacy.legacyName}.sqlite`;
  const targetDbPrefix = `${PRODUCT_NAMESPACE}.sqlite`;
  for (const entry of readdirSync(legacy.dir, {withFileTypes: true})) {
    if (
      entry.name.startsWith('.') &&
      entry.name.endsWith('-runtime-owner.sqlite')
    ) {
      continue;
    }
    const src = join(legacy.dir, entry.name);
    const destName =
      entry.name === legacyDbPrefix ||
      entry.name === `${legacyDbPrefix}-wal` ||
      entry.name === `${legacyDbPrefix}-shm`
        ? entry.name.replace(legacyDbPrefix, targetDbPrefix)
        : entry.name;
    const dest = join(targetDir, destName);
    if (!existsSync(dest)) {
      cpSync(src, dest, {recursive: true});
    }
  }
}

export function desktopDataDirectory(profile: string): string {
  const preferred = join(profile, PRODUCT_DATA_DIR);
  if (existsSync(profile)) {
    try {
      migrateLegacyDirectoryIfNeeded(profile, preferred);
    } catch {
      // Fall back to fresh harnessless-v2.2 directory if copy migration cannot complete.
    }
  }
  return preferred;
}

export function acquireRuntimeOwnership(dataDir: string): DatabaseSync {
  const ownership = new DatabaseSync(
    join(dataDir, `.${PRODUCT_NAMESPACE}-runtime-owner.sqlite`),
  );
  try {
    // Use a separate database so the OS holds this lock until close/exit
    // without blocking ordinary transactions in the product database.
    ownership.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE');
    return ownership;
  } catch (error) {
    ownership.close();
    if (isTransientSqliteContention(error)) {
      throw new ForgeError(
        'CONFLICT',
        `Another ${basename(PRODUCT_NAMESPACE)} runtime owns this data directory.`,
        409,
      );
    }
    throw error;
  }
}
