import {lstat, mkdtemp, readdir, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, isAbsolute, join, relative, sep} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

type Purpose =
  | 'task-check'
  | 'source-check'
  | 'visual-qa'
  | 'forge-testpilot'
  | 'node-proof';

async function containsWorkspace(path: string): Promise<boolean> {
  for (const entry of await readdir(path, {withFileTypes: true})) {
    if (entry.isSymbolicLink() || entry.name.toLowerCase() === '.git')
      return true;
    if (
      entry.isDirectory() &&
      (await containsWorkspace(join(path, entry.name)))
    )
      return true;
  }
  return false;
}

export async function withVerificationDirectory<T>(
  purpose: Purpose,
  run: (dir: string) => Promise<T>,
  projectRoot?: string,
): Promise<T> {
  const parent = await realpath(projectRoot ?? tmpdir());
  const dir = await mkdtemp(
    join(parent, (projectRoot ? '.hv-' : '') + purpose + '-'),
  );
  const initial = await lstat(dir, {bigint: true});

  async function release() {
    for (const delay of [0, 100, 400, 1000, 2500]) {
      if (delay) await wait(delay);
      try {
        const current = await lstat(dir, {bigint: true}).catch(error => {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        });
        if (!current) return;
        const cwd = relative(dir, process.cwd());
        if (
          !current.isDirectory() ||
          current.dev !== initial.dev ||
          current.ino !== initial.ino ||
          current.birthtimeNs !== initial.birthtimeNs ||
          relative(parent, await realpath(dir)) !== basename(dir) ||
          (!isAbsolute(cwd) && cwd !== '..' && !cwd.startsWith('..' + sep)) ||
          (await containsWorkspace(dir))
        ) {
          console.warn('Preserved verification workspace', dir);
          return;
        }
        await rm(dir, {recursive: true, force: true});
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          !code ||
          ![
            'ENOENT',
            'EBUSY',
            'EPERM',
            'EACCES',
            'ENOTEMPTY',
            'EMFILE',
            'ENFILE',
          ].includes(code)
        )
          throw error;
      }
    }
    console.warn('Verification files are still in use', dir);
  }

  try {
    return await run(dir);
  } finally {
    await release().catch(error =>
      console.warn('Could not release verification files', dir, error),
    );
  }
}
