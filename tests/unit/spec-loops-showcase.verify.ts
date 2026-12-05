import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {measureVisualUnits} from '../../src/shared/naming-budget.ts';
import {REAL_ENGINEERING_LOOPS} from '../../src/renderer/src/components/v4/specLoopsShowcaseModel.ts';

test('REAL_ENGINEERING_LOOPS uses standalone project cases within 15-CJK visual width budget and zero toy strings', () => {
  assert.ok(REAL_ENGINEERING_LOOPS.length >= 3);

  const serialized = JSON.stringify(REAL_ENGINEERING_LOOPS);
  assert.doesNotMatch(serialized, /早上好|问候线程|sdlc-v4-demo/);

  for (const loop of REAL_ENGINEERING_LOOPS) {
    assert.ok(
      measureVisualUnits(loop.title) <= 30,
      `loop title exceeds 15-CJK width: ${loop.title}`,
    );
    assert.ok(
      loop.projectLabel === 'Software-factory' ||
        loop.projectLabel === 'Magic Pointer',
      `expected standalone project label, got: ${loop.projectLabel}`,
    );
  }

  const driftLoop = REAL_ENGINEERING_LOOPS.find(
    l => l.id === 'loop-archive-wal-t2',
  );
  assert.ok(driftLoop?.specDrift);
  assert.equal(driftLoop.specDrift.fromVersion, 'v1.1');
  assert.equal(driftLoop.specDrift.toVersion, 'v1.2');
});

test('all disk guiding files referenced in REAL_ENGINEERING_LOOPS exist and carry YAML frontmatter', () => {
  const repoRoot = resolve(import.meta.dirname, '../..');
  for (const loop of REAL_ENGINEERING_LOOPS) {
    assert.ok(loop.runtimeChain.length >= 2);
    assert.ok(loop.probes.every(p => p.passed));
    for (const slot of loop.guidingSpine) {
      const abs = resolve(repoRoot, slot.diskPath);
      assert.ok(
        existsSync(abs),
        `missing guiding file on disk: ${slot.diskPath}`,
      );
      if (slot.diskPath.endsWith('.md')) {
        const raw = readFileSync(abs, 'utf8');
        assert.match(
          raw,
          /^---\r?\n[\s\S]+?\r?\n---/,
          `missing YAML frontmatter in ${slot.diskPath}`,
        );
      }
    }
  }
});
