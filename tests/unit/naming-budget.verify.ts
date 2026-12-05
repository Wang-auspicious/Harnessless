import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  MAX_NAME_VISUAL_UNITS,
  clampVisualName,
  measureVisualUnits,
} from '../../src/shared/naming-budget.ts';

test('naming budget enforces <= 15 CJK visual width (30 units) across Chinese and English', () => {
  assert.equal(MAX_NAME_VISUAL_UNITS, 30);

  // 10 Chinese chars = 20 units -> unchanged
  assert.equal(clampVisualName('双生检查点与回滚引擎'), '双生检查点与回滚引擎');
  assert.equal(measureVisualUnits('双生检查点与回滚引擎'), 20);

  // Over-budget Chinese title -> clamped to <= 30 visual units + strips noisy prefix/fork suffix
  const clampedZh = clampVisualName(
    '工作者回执 · 实验室器材借还系统全流程需求分析与多阶段架构重构验收 (fork 2)',
  );
  assert.ok(
    measureVisualUnits(clampedZh) <= 30,
    `got ${measureVisualUnits(clampedZh)} for ${clampedZh}`,
  );
  assert.doesNotMatch(clampedZh, /工作者回执|fork/);

  // Over-budget English title -> clamped to <= 30 visual units
  const clampedEn = clampVisualName(
    'Implement customizable SQLite persistence for workspace dashboard layouts',
  );
  assert.ok(
    measureVisualUnits(clampedEn) <= 30,
    `got ${measureVisualUnits(clampedEn)} for ${clampedEn}`,
  );
});
