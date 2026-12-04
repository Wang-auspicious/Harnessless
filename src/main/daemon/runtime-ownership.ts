import {existsSync, readdirSync} from 'node:fs';
import {basename, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ForgeError} from '../../shared/errors.ts';
import {isTransientSqliteContention} from '../persistence/sqlite-hardening.ts';

// Keep registered worktree paths and SQLite/WAL/lock identity together on upgrades.
export function runtimeNamespace(dataDir: string): string {
  const match = /^([a-z0-9_-]+)-v2\.2$/i.exec(basename(dataDir));
  if (
    match &&
    existsSync(join(dataDir, match[1] + '.sqlite')) &&
    existsSync(join(dataDir, 'bots', 'chief-supervisor', 'bot.manifest.json'))
  )
    return match[1]!;
  return 'harnessless';
}

export function desktopDataDirectory(profile: string): string {
  const preferred = join(profile, 'harnessless-v2.2');
  if (existsSync(preferred) || !existsSync(profile)) return preferred;
  const candidates = readdirSync(profile, {withFileTypes: true}).filter(
    entry =>
      entry.isDirectory() &&
      entry.name.endsWith('-v2.2') &&
      runtimeNamespace(join(profile, entry.name)) !== 'harnessless',
  );
  return candidates.length === 1
    ? join(profile, candidates[0]!.name)
    : preferred;
}

export function acquireRuntimeOwnership(dataDir: string): DatabaseSync {
  const ownership = new DatabaseSync(
    join(dataDir, `.${runtimeNamespace(dataDir)}-runtime-owner.sqlite`),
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
        'Another harnessless runtime owns this data directory.',
        409,
      );
    }
    throw error;
  }
}
