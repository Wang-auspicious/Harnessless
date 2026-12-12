import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, writeFile, unlink, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  listWorkspaceChanges,
  readWorkspaceChangePatch,
  checkpointChanges,
} from '../../src/main/git/live-workspace-diff.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  workspaceEntries,
  searchWorkspaceFiles,
} from '../../src/main/daemon/workspace-browser.ts';

test('tree changes and workspace text matches come from the selected repository version', async t => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-file-nav-'));
  t.after(() => rm(root, {recursive: true, force: true, maxRetries: 3}));
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], {
      windowsHide: true,
      encoding: 'utf8',
    });
  git('init', '-q');
  await mkdir(join(root, 'src'));
  const path = join(root, 'src', 'main.ts');
  await writeFile(path, 'first\nunique archive text\n');
  git('add', 'src/main.ts');
  await writeFile(path, 'current\ncontents\n');
  assert.match(
    await readWorkspaceChangePatch(root, 'src/main.ts'),
    /\+current\n\+contents/,
  );
  await writeFile(path, 'first\nunique archive text\n');
  git(
    '-c',
    'user.email=local@example.test',
    '-c',
    'user.name=Test',
    'commit',
    '-qm',
    'initial',
  );
  const base = git('rev-parse', 'HEAD').trim();
  await writeFile(path, 'first\nintermediate\nunique changed text\n');
  git(
    '-c',
    'user.email=local@example.test',
    '-c',
    'user.name=Test',
    'commit',
    '-qam',
    'second',
  );
  const commit = git('rev-parse', 'HEAD').trim();
  await writeFile(path, 'live text only\n');
  await writeFile(join(root, 'notes.md'), 'a\nUNIQUE live text\nb\n');
  const rows = await workspaceEntries({root}, '');
  assert.equal(rows.find(item => item.name === 'src')?.status, 'M');
  assert.equal(rows.find(item => item.name === 'notes.md')?.status, 'U');
  assert.deepEqual(
    (await searchWorkspaceFiles({root}, '?unique live')).map(i => [
      i.path,
      i.line,
    ]),
    [['notes.md', 2]],
  );
  const archive = {root, base, commit};
  assert.equal((await workspaceEntries(archive, 'src'))[0]?.status, 'M');
  assert.deepEqual(
    (await searchWorkspaceFiles(archive, '?unique changed')).map(i => [
      i.path,
      i.line,
    ]),
    [['src/main.ts', 3]],
  );
  assert.deepEqual(await searchWorkspaceFiles(archive, '?unique live'), []);
  assert.equal(
    (await searchWorkspaceFiles(archive, 'main.ts'))[0]?.path,
    'src/main.ts',
  );

  const snapshot = await checkpointChanges(root, base, commit);
  assert.equal(snapshot?.files[0]?.path, 'src/main.ts');
  assert.match(snapshot?.files[0]?.patch ?? '', /\+intermediate/);
  const sub = join(root, 'src');
  await writeFile(join(sub, 'new.txt'), 'row\n'.repeat(700));
  const changes = await listWorkspaceChanges(sub);
  assert.deepEqual(
    changes.files.map(file => [file.path, file.added, file.removed]),
    [
      ['main.ts', 1, 3],
      ['new.txt', 700, 0],
    ],
  );
  assert.match(
    await readWorkspaceChangePatch(sub, 'main.ts'),
    /\+live text only/,
  );
  assert.equal(
    (await readWorkspaceChangePatch(sub, 'new.txt')).split('\n').length,
    701,
  );
  await unlink(path);
  assert.deepEqual(await searchWorkspaceFiles({root}, 'main.ts'), []);
  await writeFile(
    join(sub, 'utf.txt'),
    Buffer.from('\ufeffTitle\nEncoded match', 'utf16le'),
  );
  assert.equal(
    (await searchWorkspaceFiles({root}, '?encoded match'))[0]?.line,
    2,
  );
});
