import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  shownRowCount,
  visibleWithOverflow,
} from '../../src/shared/sidebar-list-overflow.ts';
import {
  pruneSidebarWorkers,
  rankWorkersByLive,
} from '../../src/shared/bot-group.ts';

test('visibleWithOverflow never hides exactly one row and keeps the open line past the cap', () => {
  // A list one past the cap shows everything: "Show 1 more" says nothing.
  const six = [1, 2, 3, 4, 5, 6];
  assert.deepEqual(visibleWithOverflow(six, 5), {visible: six, hiddenCount: 0});
  assert.equal(shownRowCount(6, 5), 6);

  // Past that, the cap holds and the count is what the link stands for.
  const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  assert.deepEqual(visibleWithOverflow(nine, 5).visible, [1, 2, 3, 4, 5]);
  assert.equal(visibleWithOverflow(nine, 5).hiddenCount, 4);

  // The open line stays listed wherever it ranks.
  const kept = visibleWithOverflow(nine, 5, item => item === 8);
  assert.ok(kept.visible.includes(8));
  assert.equal(kept.hiddenCount, 3);
});

test('workers rank needs-attention first, then running, keeping the given order in a tier', () => {
  const ranked = rankWorkersByLive([
    {id: 'done-1', needsAttention: false, active: false},
    {id: 'run-1', needsAttention: false, active: true},
    {id: 'ask-1', needsAttention: true, active: false},
    {id: 'run-2', needsAttention: false, active: true},
  ]);
  assert.deepEqual(
    ranked.map(worker => worker.id),
    ['ask-1', 'run-1', 'run-2', 'done-1'],
  );
});

test('pruneSidebarWorkers drops superseded failures and old settled threads', () => {
  const workers = [
    {
      title: 'W0-4',
      status: 'running',
      active: true,
      updatedAt: '2026-12-05T09:00:00Z',
    },
    {
      title: 'rename archerfish',
      status: 'failed',
      active: false,
      updatedAt: '2026-12-04T09:00:00Z',
    },
    {
      title: 'rename loggerhead',
      status: 'failed',
      active: false,
      updatedAt: '2026-12-04T08:00:00Z',
    },
    {
      title: 'rename fangtooth',
      status: 'failed',
      active: false,
      updatedAt: '2026-12-04T07:00:00Z',
    },
    {
      title: 'verify ui',
      status: 'done',
      active: false,
      updatedAt: '2026-12-05T08:00:00Z',
    },
    {
      title: 'verify docs',
      status: 'done',
      active: false,
      updatedAt: '2026-12-05T07:00:00Z',
    },
    {
      title: 'verify old',
      status: 'done',
      active: false,
      updatedAt: '2026-12-01T07:00:00Z',
    },
  ];
  const kept = pruneSidebarWorkers(workers);
  const titles = kept.map(w => w.title);
  assert.ok(titles.includes('W0-4'));
  assert.ok(!titles.includes('verify old'));
  // Failed renames have no stronger sibling, so they compete for the two settled slots; only the newest two survive.
  assert.equal(kept.filter(w => !w.active).length, 2);
  assert.ok(!titles.includes('rename fangtooth'));
});
