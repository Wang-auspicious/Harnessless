import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  linkSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {readLocalSource} from '../../src/main/spec-workflow/local-task-plan.ts';
import {publishLocalSources} from '../../src/main/spec-workflow/local-task-source.ts';

test('a local candidate cannot overwrite a concurrent edit or publish half a task', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'local-task-'));
  try {
    const first = join(workspace, 'module.mjs');
    const other = join(workspace, 'view.mjs');
    writeFileSync(first, 'original');
    writeFileSync(other, 'before');
    const original = new Map([
      ['module.mjs', 'original'],
      ['view.mjs', 'before'],
    ]);
    const next = new Map([
      ['module.mjs', 'proposal'],
      ['view.mjs', 'new view'],
    ]);
    writeFileSync(other, 'concurrent');
    assert.throws(
      () => publishLocalSources(workspace, original, next),
      /changed/,
    );
    assert.equal(readFileSync(first, 'utf8'), 'original');
    assert.equal(readFileSync(other, 'utf8'), 'concurrent');
    original.set('view.mjs', 'concurrent');
    next.set('../outside.mjs', 'outside');
    assert.throws(
      () => publishLocalSources(workspace, original, next),
      /changed|path/,
    );
    assert.equal(readFileSync(first, 'utf8'), 'original');
    assert.equal(readFileSync(other, 'utf8'), 'concurrent');
    linkSync(first, join(workspace, 'alias.mjs'));
    assert.throws(() => readLocalSource(workspace, 'module.mjs'), /review/);
  } finally {
    rmSync(workspace, {recursive: true, force: true});
  }
});
