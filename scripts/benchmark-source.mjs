import {createHash} from 'node:crypto';
import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function productSourceDigest(root) {
  const hash = createHash('sha256');
  async function visit(dir) {
    const entries = await readdir(join(root, dir), {withFileTypes: true});
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const e of entries) {
      const path = join(dir, e.name);
      if (e.isDirectory()) await visit(path);
      else if (e.isFile() && /\.(?:ts|tsx|mjs)$/.test(e.name))
        hash
          .update(path.replaceAll('\\', '/') + '\0')
          .update(await readFile(join(root, path)));
    }
  }
  await visit('src');
  await visit('scripts');
  return hash.digest('hex');
}
