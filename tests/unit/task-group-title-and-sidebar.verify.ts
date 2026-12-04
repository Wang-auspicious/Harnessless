import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deriveTaskGroupTitle} from '../../src/main/persistence/workspace-suite-repo.ts';
import {buildSidebarProjectTree} from '../../src/renderer/src/components/v4/sidebarProjectTree.ts';
import type {
  MasterSession,
  UnifiedThreadProjection,
} from '../../src/renderer/src/api/v4-types.ts';

test('deriveTaskGroupTitle extracts shared task prefix instead of slicing raw conversational prompts', () => {
  const title = deriveTaskGroupTitle(
    [
      'DiskSentry 产品审查会｜PM 需求',
      'DiskSentry 产品审查会｜架构与规格',
      'DiskSentry 产品审查会｜独立审校',
      'DiskSentry 产品审查会｜QA 与可视化验收',
    ],
    'DiskSentry · W0-4 真机验收',
    '你发起meeting，拉PM bot等角色以及一系列线程一起审查他作为一个成熟的软件产品所面临的缺陷在哪里。我使用下来发现了也有很多，你的判定规则有问题，进程内存里大部分都无法我点击关闭，提示管理员才',
  );
  assert.equal(title, 'DiskSentry 产品审查会');

  const single = deriveTaskGroupTitle(
    ['DiskSentry W0-4：实现单盘目录浏览'],
    'DiskSentry · W0-4 真机验收',
    '很长的一段对话指令…',
  );
  assert.equal(single, 'DiskSentry W0-4：实现单盘目录浏览');

  const fallbackSession = deriveTaskGroupTitle(
    ['任务 A', '任务 B'],
    'DiskSentry · W0-4 真机验收',
    '很长的一段对话指令…',
  );
  assert.equal(fallbackSession, 'DiskSentry · W0-4 真机验收');
});

test('sidebar folds superseded earlier failed retries into history when a newer run succeeds', () => {
  const session: MasterSession = {
    id: 'sess-w04',
    title: 'DiskSentry · W0-4 真机验收',
    mode: 'team',
    executionMode: 'local',
    workspacePath: 'D:\\Desktop\\DiskSentry',
    sessionKind: 'workspace',
    hubId: 'hub-1',
    repoId: 'repo-ds',
    stage: 'executing',
    term: 1,
    crPassed: false,
    activePlanId: null,
    createdAt: '2026-12-04T08:00:00.000Z',
    updatedAt: '2026-12-04T09:20:00.000Z',
  };
  const mk = (
    id: string,
    createdAt: string,
    status: UnifiedThreadProjection['status'],
  ): UnifiedThreadProjection => ({
    threadId: id,
    source: 'chief',
    threadKind: 'engineering',
    sessionId: session.id,
    sourceSessionId: session.id,
    sourcePostId: 'post-w04',
    rootPostId: null,
    repoId: 'repo-ds',
    repoLabel: 'DiskSentry',
    botId: 'core-builder',
    botName: '构建 Bot',
    vendorBrand: 'pi',
    modelLabel: 'pi · opencode-go/deepseek-v4.1-flash',
    title: 'DiskSentry W0-4：实现单盘目录浏览',
    goal: 'Implement W0-4',
    mode: 'edit',
    priority: 'medium',
    status,
    activeTool: null,
    activeOperation: null,
    lastSummary: '',
    error: status === 'failed' ? 'timed out' : null,
    branch: null,
    worktreePath: null,
    terminalId: null,
    parentThreadId: null,
    colorToken: 'sage',
    eventCount: 2,
    unread: false,
    isStalled: false,
    heartbeatAt: createdAt,
    createdAt,
    updatedAt: createdAt,
  });

  const tree = buildSidebarProjectTree({
    sessions: [session],
    activeSessionId: session.id,
    liveThreads: [
      mk('attempt-1', '2026-12-04T09:00:00.000Z', 'failed'),
      mk('attempt-2', '2026-12-04T09:05:00.000Z', 'failed'),
      mk('attempt-3', '2026-12-04T09:15:00.000Z', 'done'),
    ],
    swarmThreads: [],
    catchupOnly: false,
    searchQuery: '',
    language: 'zh-CN',
  });
  const node = tree.projects[0]!.sessions[0]!;
  assert.deepEqual(
    node.workerNodes.map(n => n.thread.threadId),
    ['attempt-3'],
  );
  assert.deepEqual(
    node.historyNodes.map(n => n.thread.threadId).sort(),
    ['attempt-1', 'attempt-2'],
  );
});
