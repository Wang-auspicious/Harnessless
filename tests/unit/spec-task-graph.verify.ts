import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOverviewExecutionFlow,
  buildTaskDrilldownFlow,
  parseTasksMarkdown,
} from '../../src/main/orchestration/spec-task-graph.ts';
import type {UnifiedThreadProjection} from '../../src/shared/v4-types.ts';

test('parseTasksMarkdown parses stage comments, hierarchical tasks, deps, owners, checkpoints, and detects cycles', () => {
  const md = `
<!-- stage: S1 | name: 信息架构瘦身 | gate: ui-probe -->
- [x] **T1** 重构左侧栏与统一 Inbox <!-- id:T1 parent:- deps:- owner:claude cp:cp-sidebar req:REQ-01 -->
  - [x] **T1.1** 合并收件箱与跨实体消息 <!-- id:T1.1 parent:T1 deps:- owner:codex -->
  - [ ] **T1.2** 精简全局入口 <!-- id:T1.2 parent:T1 deps:T1.1 owner:codex -->
<!-- stage: S2 | name: 流程图与验证 | gate: flow-e2e -->
- [ ] **T2** 实现双层执行流程图 <!-- id:T2 parent:- deps:T1 owner:claude cp:cp-flow req:REQ-02 -->
`;
  const parsed = parseTasksMarkdown(md);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.stages.length, 2);
  assert.equal(parsed.stages[0]!.name, '信息架构瘦身');
  assert.equal(parsed.tasks.length, 4);

  const t11 = parsed.tasks.find(t => t.id === 'T1.1');
  assert.equal(t11?.parentId, 'T1');
  assert.equal(t11?.checked, true);

  const t2 = parsed.tasks.find(t => t.id === 'T2');
  assert.deepEqual(t2?.deps, ['T1']);
  assert.equal(t2?.checkpointId, 'cp-flow');
  assert.deepEqual(t2?.reqIds, ['REQ-02']);

  // Cycle detection
  const cyclic = parseTasksMarkdown(`
- [ ] **A** Task A <!-- id:A deps:B -->
- [ ] **B** Task B <!-- id:B deps:A -->
`);
  assert.ok(cyclic.errors.some(e => e.includes('cycle')));
});

test('builds two-level Overview -> Single-Task Drill-Down Execution DAG from real worker threads', () => {
  const threads: UnifiedThreadProjection[] = [
    {
      threadId: 'th-jsoncrack',
      source: 'chief',
      threadKind: 'engineering',
      sessionId: 'engineering-bot-inbox',
      sourceSessionId: 'engineering-bot-inbox',
      sourcePostId: '',
      rootPostId: '',
      repoId: 'repo-1',
      repoLabel: 'Software-factory',
      botId: 'claude-code',
      botName: 'Claude Code',
      vendorBrand: 'claude-code',
      modelLabel: 'Sonnet 4.5',
      title: 'JSONCrack：补齐 isColorFormat 边界与 35 项单测',
      goal: 'Fix 4/8-digit hex color validation',
      mode: 'implement',
      priority: 'high',
      status: 'done',
      activeTool: null,
      activeOperation: null,
      lastSummary: '35 tests passed',
      error: null,
      branch: 'fix/color-format',
      worktreePath: '/wt/jsoncrack',
      terminalId: null,
      parentThreadId: null,
      colorToken: 'sage',
      eventCount: 6,
      unread: false,
      isStalled: false,
      heartbeatAt: '2026-12-02T05:03:12.000Z',
      updatedAt: '2026-12-02T05:03:12.000Z',
      createdAt: '2026-12-02T05:00:00.000Z',
    },
    {
      threadId: 'th-audit',
      source: 'chief',
      threadKind: 'engineering',
      sessionId: 'engineering-bot-inbox',
      sourceSessionId: 'engineering-bot-inbox',
      sourcePostId: '',
      rootPostId: '',
      repoId: 'repo-1',
      repoLabel: 'Software-factory',
      botId: 'codex',
      botName: 'Codex Auditor',
      vendorBrand: 'codex',
      modelLabel: 'GPT-5',
      title: '三仓独立复核：同厂商审校待签',
      goal: 'Independent review',
      mode: 'review',
      priority: 'high',
      status: 'paused',
      activeTool: null,
      activeOperation: null,
      lastSummary: 'Awaiting human sign-off',
      error: null,
      branch: null,
      worktreePath: null,
      terminalId: null,
      parentThreadId: null,
      colorToken: 'sand',
      eventCount: 3,
      unread: false,
      isStalled: false,
      heartbeatAt: '2026-12-02T05:04:00.000Z',
      updatedAt: '2026-12-02T05:04:00.000Z',
      createdAt: '2026-12-02T05:03:20.000Z',
    },
  ];

  const overview = buildOverviewExecutionFlow({
    sessionTitle: '三仓协作复跑',
    liveThreads: threads,
    language: 'zh-CN',
  });
  assert.equal(overview.level, 'overview');
  assert.ok(overview.nodes.length >= 4); // orchestrator + jsoncrack + audit + gate
  assert.ok(
    overview.edges.some(
      e => e.source === 'th:th-jsoncrack' && e.target === 'th:th-audit',
    ),
  );
  assert.ok(overview.needsHumanCount >= 1);

  const drill = buildTaskDrilldownFlow(overview, 'th:th-jsoncrack', {
    sessionTitle: '三仓协作复跑',
    liveThreads: threads,
    language: 'zh-CN',
  });
  assert.equal(drill.level, 'drilldown');
  assert.equal(drill.breadcrumbRoot, '三仓协作复跑');
  assert.equal(
    drill.breadcrumbCurrent,
    'JSONCrack：补齐 isColorFormat 边界与 35 项单测',
  );
  assert.equal(drill.nodes.length, 4); // Explore -> Implement -> Verify -> Fallback Rollback
  assert.ok(drill.nodes.every(n => Boolean(n.checkpointId)));
  assert.equal(drill.nodes[3]!.status, 'skipped');
  assert.equal(drill.edges[2]!.active, false); // failed/rollback branch stays dashed when clean!
});
