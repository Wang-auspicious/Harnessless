import {lstat, readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {ForgeError} from '../../shared/errors.ts';
const valid = (name: string) => /^[a-z0-9][a-z0-9-]{0,95}$/.test(name);
export async function listDeliveryArchives(root: string) {
  let entries;
  try {
    entries = await readdir(root, {withFileTypes: true});
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const archives = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !valid(entry.name)) continue;
    try {
      const stat = await lstat(join(root, entry.name, 'history.json'));
      if (!stat.isFile()) continue;
      let title;
      let updatedAt = stat.mtime.toISOString();
      const meta = join(root, entry.name, 'metadata.json');
      try {
        const info = await lstat(meta);
        if (info.isFile() && info.size <= 2048) {
          const fields = JSON.parse(await readFile(meta, 'utf8'));
          if (
            typeof fields.updatedAt === 'string' &&
            Number.isFinite(Date.parse(fields.updatedAt))
          )
            updatedAt = new Date(fields.updatedAt).toISOString();
          if (typeof fields.title === 'string')
            title = fields.title.slice(0, 120);
        }
      } catch (error) {
        if (
          !(error instanceof SyntaxError) &&
          (error as NodeJS.ErrnoException).code !== 'ENOENT'
        )
          throw error;
      }
      archives.push({
        id: entry.name,
        title,
        updatedAt,
      });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  return archives.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
export async function readDeliveryArchive(root: string, id: string) {
  if (!valid(id)) throw new ForgeError('NOT_FOUND', '交付记录不存在', 404);
  try {
    const dir = join(root, id),
      file = join(dir, 'history.json');
    const [parent, source] = await Promise.all([lstat(dir), lstat(file)]);
    if (!parent.isDirectory() || !source.isFile())
      throw new ForgeError('NOT_FOUND', '交付记录不存在', 404);
    if (source.size > 24 * 1024 * 1024)
      throw new ForgeError('VALIDATION_ERROR', '单次交付记录过大', 413);
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT')
      throw new ForgeError('NOT_FOUND', '交付记录不存在', 404);
    throw e;
  }
}
