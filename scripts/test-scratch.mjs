import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import process from 'node:process';
import {basename, delimiter, isAbsolute, join, relative, sep} from 'node:path';
import {isMainThread} from 'node:worker_threads';

function containsWorkspace(directory) {
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    if (entry.name.toLowerCase() === '.git' || entry.isSymbolicLink())
      return true;
    if (entry.isDirectory() && containsWorkspace(join(directory, entry.name)))
      return true;
  }
  return false;
}

function isolateTestFiles() {
  const parent = realpathSync.native(tmpdir());
  const scratch = mkdtempSync(join(parent, 'hl-test-'));
  const initial = lstatSync(scratch, {bigint: true});
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) process.env[name] = scratch;
  process.env.GIT_CEILING_DIRECTORIES = [
    scratch,
    process.env.GIT_CEILING_DIRECTORIES,
  ]
    .filter(Boolean)
    .join(delimiter);

  process.once('exit', () => {
    try {
      const current = lstatSync(scratch, {bigint: true, throwIfNoEntry: false});
      if (!current) return;
      const cwd = relative(scratch, process.cwd());
      if (
        !current.isDirectory() ||
        initial.ino !== current.ino ||
        initial.dev !== current.dev ||
        relative(parent, realpathSync.native(scratch)) !== basename(scratch) ||
        (!isAbsolute(cwd) && cwd !== '..' && !cwd.startsWith('..' + sep)) ||
        readdirSync(scratch).some(name => name.toLowerCase() === '.git') ||
        process.getActiveResourcesInfo().includes('ProcessWrap')
      )
        return;
      for (const entry of readdirSync(scratch, {withFileTypes: true})) {
        const path = join(scratch, entry.name);
        if (
          entry.isSymbolicLink() ||
          (entry.isDirectory() && containsWorkspace(path))
        )
          continue;
        rmSync(path, {recursive: true, maxRetries: 3, retryDelay: 80});
      }
      if (!readdirSync(scratch).length) rmdirSync(scratch);
      else
        process.stderr.write('Preserved test workspace in ' + scratch + '\n');
    } catch (error) {
      process.stderr.write(
        'Could not retire test files: ' + String(error) + '\n',
      );
    }
  });
}

if (
  isMainThread &&
  process.env.NODE_TEST_CONTEXT &&
  process.argv[1]?.endsWith('.verify.ts')
)
  isolateTestFiles();
