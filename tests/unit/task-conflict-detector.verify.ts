import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFactoryQueueGroups,
  buildTaskHandoffAudit,
  computeNarrowedScope,
  detectActiveTaskConflicts,
  getEffectiveTaskPaths,
  pathsOverlap,
} from '../../src/main/orchestration/task-conflict-detector.ts';
import type {EngineeringTaskRecord} from '../../src/shared/workspace-suite-types.ts';

function makeTask(
  overrides: Partial<EngineeringTaskRecord> & {id: string; title: string},
): EngineeringTaskRecord {
  return {
    id: overrides.id,
    sessionId: 'sess-1',
    title: overrides.title,
    description: overrides.description ?? '',
    status: overrides.status ?? 'open',
    priority: overrides.priority ?? 'medium',
    assigneeName: overrides.assigneeName ?? 'Codex Worker',
    assigneeVendor: overrides.assigneeVendor ?? 'codex',
    linkedEntityType: null,
    linkedEntityId: null,
    linkedEntityLabel: '',
    repoLabel: overrides.repoLabel ?? 'Software-factory',
    repoPath: overrides.repoPath ?? 'D:/Desktop/Courses_27/SE/Software-factory',
    proposedPaths: overrides.proposedPaths ?? [],
    authorizedPaths: overrides.authorizedPaths ?? [],
    verifyCommand: 'npm run typecheck',
    dueLabel: '',
    dispatchStatus: overrides.dispatchStatus ?? 'idle',
    dispatchOutput: '',
    dispatchRun: overrides.dispatchRun ?? null,
    createdAt: '2026-12-02T10:00:00Z',
    updatedAt: overrides.updatedAt ?? '2026-12-02T10:05:00Z',
  };
}

test('pathsOverlap detects exact matches, directory containment, and globs', () => {
  assert.equal(
    pathsOverlap('src/server/runtime.ts', './src\\server\\runtime.ts'),
    true,
  );
  assert.equal(pathsOverlap('src/server/', 'src/server/runtime.ts'), true);
  assert.equal(pathsOverlap('src/server/*', 'src/server/routes.ts'), true);
  assert.equal(
    pathsOverlap('src/server/*', 'src/server/deep/routes.ts'),
    false,
  );
  assert.equal(
    pathsOverlap('src//server//runtime.ts', 'src/server/runtime.ts'),
    true,
  );
  assert.equal(
    pathsOverlap('src/server/**', 'src/server/deep/routes.ts'),
    true,
  );
  assert.equal(
    pathsOverlap('src/server/deep/routes.ts', 'src/server/**'),
    true,
  );

  assert.equal(
    pathsOverlap('src/server/**', 'src/server/deep/routes.ts'),
    true,
  );
  assert.equal(
    pathsOverlap('src/server/deep/routes.ts', 'src/server/**'),
    true,
  );
  assert.equal(pathsOverlap('src/server/**', 'src/server'), true);
  assert.equal(pathsOverlap('src/server/**', 'src/server'), true);
  assert.equal(
    pathsOverlap('src/server/runtime.ts', 'src/server/runtime-test.ts'),
    false,
  );
});

test('getEffectiveTaskPaths normalizes and deduplicates declared scopes', () => {
  const task = makeTask({
    id: 'W0-normalize',
    title: 'Normalize scope declarations',
    authorizedPaths: ['src//server/runtime.ts', 'src/server/runtime.ts', '  '],
  });
  assert.deepEqual(getEffectiveTaskPaths(task), ['src/server/runtime.ts']);
});

test('detectActiveTaskConflicts is deterministic regardless of input order', () => {
  const first = makeTask({
    id: 'T-01',
    title: 'First task',
    authorizedPaths: ['src/a.ts'],
    dispatchStatus: 'running',
  });
  const second = makeTask({
    id: 'T-02',
    title: 'Second task',
    authorizedPaths: ['src/a.ts', 'src/b.ts'],
    dispatchStatus: 'queued',
  });
  const forward = detectActiveTaskConflicts([second, first]);
  const reverse = detectActiveTaskConflicts([first, second]);
  assert.deepEqual(forward, reverse);
});

test('detectActiveTaskConflicts flags overlapping active tasks and ignores landed tasks', () => {
  const t1 = makeTask({
    id: 'T-14',
    title: 'O-14 Retry failed payouts',
    authorizedPaths: ['src/billing/payout.ts', 'src/billing/safety-cut.ts'],
    dispatchStatus: 'running',
  });
  const t2 = makeTask({
    id: 'T-17',
    title: 'O-17 Add safety cut on job workers',
    authorizedPaths: ['src/billing/safety-cut.ts', 'src/workers/job.ts'],
    status: 'open',
  });
  const tDone = makeTask({
    id: 'T-09',
    title: 'O-09 Historical landed fix',
    authorizedPaths: ['src/billing/safety-cut.ts'],
    status: 'done',
    dispatchStatus: 'verified',
  });

  const conflicts = detectActiveTaskConflicts([t1, t2, tDone]);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0]?.code, 'c1');
  assert.deepEqual(conflicts[0]?.overlappingPaths, [
    'src/billing/safety-cut.ts',
  ]);
  assert.equal(conflicts[0]?.recommendedAction, 'narrow_scope');

  const narrowed = computeNarrowedScope(
    t2.authorizedPaths,
    conflicts[0]!.overlappingPaths,
  );
  assert.deepEqual(narrowed, ['src/workers/job.ts']);

  const groups = buildFactoryQueueGroups([t1, t2, tDone], conflicts);
  assert.equal(groups.find(g => g.id === 'needs_decision')?.tasks.length, 2);
  assert.equal(groups.find(g => g.id === 'landed')?.tasks.length, 1);

  const handoffs = buildTaskHandoffAudit([t1, t2, tDone]);
  assert.ok(handoffs.length >= 3);
});

test('detectActiveTaskConflicts ignores overlapping idle backlog tasks that are not concurrently executing', () => {
  const backlogA = makeTask({
    id: 'W0-1',
    title: 'W0-1 Disk cleanup guardrails',
    authorizedPaths: ['internal/ui/server.go', 'internal/ui/web/app.js'],
    status: 'open',
    dispatchStatus: 'idle',
  });
  const backlogB = makeTask({
    id: 'W0-2',
    title: 'W0-2 Process permission feedback',
    authorizedPaths: ['internal/ui/server.go', 'internal/ui/web/app.js'],
    status: 'open',
    dispatchStatus: 'idle',
  });
  const inReview = makeTask({
    id: 'W0-4',
    title: 'W0-4 Directory drilldown',
    authorizedPaths: ['internal/ui/server.go'],
    status: 'in_review',
    dispatchStatus: 'idle',
  });
  const conflicts = detectActiveTaskConflicts([backlogA, backlogB, inReview]);
  assert.equal(conflicts.length, 0);
});
