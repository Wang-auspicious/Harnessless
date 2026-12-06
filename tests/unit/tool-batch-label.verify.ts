import assert from 'node:assert/strict';
import test from 'node:test';
import type {ConversationActivity} from '../../src/shared/v4-types.ts';
import {
  normalizeToolBatchLabel,
  toolBatchGroups,
  withBatchLabels,
} from '../../src/shared/tool-batch-label.ts';

test('tool batches end only at non-tool activity and carry their label on the first call', () => {
  const activity: ConversationActivity[] = [
    {kind: 'tool', id: 'a', tool: 'Read', status: 'completed'},
    {kind: 'tool', id: 'b', tool: 'Bash', status: 'completed'},
    {kind: 'commentary', id: 'text-1', text: 'Checking the parser.'},
    {kind: 'tool', id: 'c', tool: 'Edit', status: 'completed'},
  ];
  const groups = toolBatchGroups(activity).map(group =>
    group.entries.map(entry => entry.id),
  );
  assert.deepEqual(groups, [['a', 'b'], ['c']]);
  const labeled = withBatchLabels(
    activity,
    new Map([
      ['a', '读取并修改 parser'],
      ['c', '修复 parser'],
    ]),
  );
  assert.deepEqual(
    labeled.map(entry =>
      entry.kind === 'tool' ? entry.batchLabel : undefined,
    ),
    ['读取并修改 parser', undefined, undefined, '修复 parser'],
  );
});

test('a model label is reduced to one clean line and empty output yields no label', () => {
  assert.equal(
    normalizeToolBatchLabel('标签：「读取 config.json」。\n\n这里是多余的解释'),
    '读取 config.json',
  );
  assert.equal(
    normalizeToolBatchLabel('Label: `Fixed NPE in UserService`'),
    'Fixed NPE in UserService',
  );
  assert.equal(normalizeToolBatchLabel(' \n  '), undefined);
});
