import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTaskActivityTimeline,
  buildTaskLiveExecution,
  cleanTaskRepoName,
  isRoutineChatThreadTask,
  parseTaskDocumentBody,
  serializeTaskDocumentBody,
} from '../../src/renderer/src/components/v4/livingTaskModel.ts';
import type {EngineeringTaskRecord} from '../../src/shared/workspace-suite-types.ts';

test('filters out routine greeting threads while keeping real engineering tasks', () => {
  assert.equal(
    isRoutineChatThreadTask({
      title: 'architect-lead 问候线程 1/3',
      description:
        '作为 architect-lead：向人类工程负责人发送一句“早上好”。仅输出问候语，不修改任何文件，不运行测试。',
      linkedEntityType: 'thread',
      authorizedPaths: [],
      proposedPaths: [],
    }),
    true,
  );
  assert.equal(
    isRoutineChatThreadTask({
      title: '实验室器材借还 CLI：需求、实现与验收',
      description: '实现借出、归还、逾期罚金计算和命令行帮助输出。',
      linkedEntityType: 'thread',
      authorizedPaths: ['loan.py', 'test_loan.py'],
      proposedPaths: [],
    }),
    false,
  );
  assert.equal(
    cleanTaskRepoName('harnessless-qa-loan-20261202-215720'),
    'harnessless-qa-loan',
  );
});

test('round-trips living document prose, sub-tasks, and activity notes cleanly', () => {
  const initial = [
    '补齐借还 CLI 的逾期罚金上限与归还状态校验，避免与测试规格漂移。',
    '',
    '## Sub-tasks',
    '- [x] 对齐规格文档中的 50 元封顶口径 @claude',
    '- [ ] 更新 test_loan.py 逾期边界断言 @codex',
    '',
    '## Notes',
    '- **架构 Bot** (23:10): 已确认新规格要求封顶 50 元。',
  ].join('\n');

  const parsed = parseTaskDocumentBody(initial);
  assert.equal(
    parsed.prose,
    '补齐借还 CLI 的逾期罚金上限与归还状态校验，避免与测试规格漂移。',
  );
  assert.equal(parsed.subtasks.length, 2);
  assert.equal(parsed.subtasks[0]!.done, true);
  assert.equal(parsed.subtasks[0]!.assignee, 'claude');
  assert.equal(parsed.subtasks[1]!.done, false);
  assert.equal(parsed.notes.length, 1);
  assert.equal(parsed.notes[0]!.author, '架构 Bot');

  const serialized = serializeTaskDocumentBody(parsed);
  const reparsed = parseTaskDocumentBody(serialized);
  assert.deepEqual(
    reparsed.subtasks.map(s => [s.title, s.done]),
    [
      ['对齐规格文档中的 50 元封顶口径', true],
      ['更新 test_loan.py 逾期边界断言', false],
    ],
  );
  assert.equal(reparsed.notes[0]!.text, '已确认新规格要求封顶 50 元。');
});

test('builds live execution steps and activity timeline from task state', () => {
  const task: EngineeringTaskRecord = {
    id: 'task-loan',
    sessionId: 'sess-loan',
    title: '实验室器材借还 CLI：需求、实现与验收',
    description: '实现借还流程并通过单元测试。',
    status: 'in_review',
    priority: 'urgent',
    assigneeName: 'Claude Code',
    assigneeVendor: 'claude-code',
    linkedEntityType: 'thread',
    linkedEntityId: 'th-1',
    linkedEntityLabel: 'th-1',
    repoLabel: 'harnessless-qa-loan-20261202-215720',
    dueLabel: '',
    repoPath: 'd:/workspaces/harnessless-qa-loan',
    authorizedPaths: ['loan.py', 'test_loan.py'],
    proposedPaths: [],
    verifyCommand: 'pytest -q',
    dispatchStatus: 'running',
    dispatchOutput: 'Running pytest on loan.py',
    dispatchRun: {
      id: 'run-1',
      sessionId: 'sess-loan',
      repoId: 'repo-loan',
      goal: 'Run pytest on loan.py',
      createdAt: new Date(Date.now() - 20_000).toISOString(),
      modelLabel: 'Claude Code',
      fileScope: ['loan.py', 'test_loan.py'],
      startedAt: new Date(Date.now() - 17_000).toISOString(),
      finishedAt: null,
      artifact: null,
    },
    createdAt: '2026-12-02T22:00:00.000Z',
    updatedAt: '2026-12-02T23:30:00.000Z',
  };

  const exec = buildTaskLiveExecution(task, [], 'zh');
  assert.equal(exec.state, 'working');
  assert.ok(exec.steps.length >= 4);
  assert.ok(exec.steps.some(s => s.label.includes('pytest -q')));

  const timeline = buildTaskActivityTimeline(task, [], [], 'zh');
  assert.ok(timeline.length >= 3);
  assert.ok(timeline.some(e => e.kind === 'scope'));
});
