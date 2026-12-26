import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMaterializedOutputs} from '../../src/main/spec-workflow/frozen-execution.ts';
import {localBuildPlan} from '../../src/main/spec-workflow/task-plan.ts';

test('parseMaterializedOutputs extracts declared TXT and JS materialized outputs while rejecting unsafe paths', () => {
  const card121 = [
    '# Task 1.2.1 构建自然页界和可逆原段负载',
    '目标文件：scripts/build_pages.py, data/page_boundaries.json, data/paragraphs.json, tests/check_pages.py',
    '1. `build_pages` 只读重排原件，写 `data/page_boundaries.json`、`data/paragraphs.json`；`materialize_paragraphs` 落盘目标 `data/paras_with_pages.txt`，按起页写可逆TSV。',
  ].join('\n');
  assert.deepEqual(
    parseMaterializedOutputs(card121, [
      'scripts/build_pages.py',
      'data/page_boundaries.json',
      'data/paragraphs.json',
      'tests/check_pages.py',
    ]),
    ['data/paras_with_pages.txt'],
  );

  const card177 = [
    '# Task 1.7.7 统一封装六份外置展示脚本',
    '1. `build_views` 合六源JSON写 `web/data/views.json`；`materialize_views` 逐一落盘目标 `web/data/life_journey.js`、`web/data/hbh_overview_data.js`、`web/data/hbh_custom_labels.js`、`web/data/hbh_atlas_data.js`、`web/data/hbh_river_data.js`、`web/data/hbh_brush_data.js`。',
  ].join('\n');
  assert.deepEqual(
    parseMaterializedOutputs(card177, [
      'scripts/build_views.py',
      'web/data/views.json',
      'tests/check_views.py',
    ]),
    [
      'web/data/life_journey.js',
      'web/data/hbh_overview_data.js',
      'web/data/hbh_custom_labels.js',
      'web/data/hbh_atlas_data.js',
      'web/data/hbh_river_data.js',
      'web/data/hbh_brush_data.js',
    ],
  );

  const unsafeCard =
    '落盘目标 `../outside.txt`、`tests/hijack.js`、`docs/changes/x/spec.md`、`data/evil.py`、`data/already_in_scope.txt`、`data/good.txt`。';
  assert.deepEqual(
    parseMaterializedOutputs(unsafeCard, ['data/already_in_scope.txt']),
    ['data/good.txt'],
  );
});

test('localBuildPlan accepts txt and js generated build outputs', () => {
  const plan = localBuildPlan(
    {
      id: '1.2.1',
      title: 'build pages',
      checked: false,
      owner: 'core-builder',
      reqIds: ['REQ-06'],
      deps: [],
      stageId: '1',
      stageName: 'Data',
      parentId: null,
      checkpointId: 'cp-1.2.1',
      lineNumber: 1,
      scope: [
        'scripts/build_pages.py',
        'data/paras_with_pages.txt',
        'tests/check_pages.py',
      ],
      generated: ['data/paras_with_pages.txt'],
      verifyCommand:
        'python scripts/build_pages.py && python tests/check_pages.py',
    },
    '',
  );
  assert.ok(plan);
  assert.deepEqual(plan.outputs, ['data/paras_with_pages.txt']);
});
