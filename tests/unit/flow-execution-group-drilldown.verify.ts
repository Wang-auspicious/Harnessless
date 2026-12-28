import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOverviewExecutionFlow,
  buildTaskDrilldownFlow,
  parseTasksMarkdown,
  sessionPlanToParsedTasksMd,
  type BuildExecutionFlowInput,
} from '../../src/main/orchestration/spec-task-graph.ts';
import type {ChangeExecutionLedger} from '../../src/shared/execution-ledger.ts';
import type {SessionPlanView} from '../../src/shared/session-plan-types.ts';
import type {UnifiedThreadProjection} from '../../src/shared/v4-types.ts';

function makeLiveThread(
  overrides: Partial<UnifiedThreadProjection> = {},
): UnifiedThreadProjection {
  return {
    threadId: 'th-eg-11',
    source: 'chief',
    threadKind: 'engineering',
    sessionId: 'session-eg',
    sourceSessionId: 'session-eg',
    sourcePostId: '',
    rootPostId: '',
    repoId: 'repo-1',
    repoLabel: 'Software-factory',
    botId: 'coder-1',
    botName: 'Coder One',
    vendorBrand: 'codex',
    modelLabel: 'gpt-6-luna',
    title: '1.1.4 实现执行组串联核心逻辑',
    goal: 'Implement 1.1.4 group state machine',
    mode: 'implement',
    priority: 'high',
    status: 'running',
    activeTool: null,
    activeOperation: null,
    lastSummary: 'Updating flow drilldown pipeline',
    error: null,
    branch: 'feat/eg-pipeline',
    worktreePath: '/wt/eg-1.1',
    terminalId: null,
    parentThreadId: null,
    colorToken: 'sage',
    eventCount: 4,
    unread: false,
    isStalled: false,
    heartbeatAt: '2026-12-23T14:02:00.000Z',
    updatedAt: '2026-12-23T14:02:00.000Z',
    createdAt: '2026-12-23T14:00:00.000Z',
    ...overrides,
  };
}

test('ExecutionGroup overview metadata and 6-node serial drilldown pipeline stay identical across all group entry points', () => {
  const md = `
<!-- stage: S1 | name: 核心实现 | gate: unit-gate -->
- [x] **1.1.3** 建立执行组数据结构 <!-- id:1.1.3 group:EG-1.1 deps:- owner:coder-1 cp:CP-1.1.3 verify:npm test -- 113 scope:src/a.ts req:REQ-01 -->
- [ ] **1.1.4** 实现二级串联下钻视图 <!-- id:1.1.4 group:EG-1.1 deps:1.1.3 owner:coder-1 cp:CP-1.1.4 verify:npm test -- 114 scope:src/b.ts req:REQ-02 -->
- [ ] **1.1.5** 补齐视口居中与检查点回退 <!-- id:1.1.5 group:EG-1.1 deps:1.1.4 owner:coder-1 cp:CP-1.1.5 verify:npm test -- 115 scope:src/c.ts req:REQ-03 -->
<!-- stage: S2 | name: 独立验证 | gate: final-gate -->
- [ ] **1.2.1** 独立黑盒验证 <!-- id:1.2.1 deps:1.1.5 owner:qa-auditor cp:CP-1.2.1 scope:tests/e2e.ts req:REQ-04 -->
`;
  const parsed = parseTasksMarkdown(md);
  assert.deepEqual(parsed.errors, []);

  const input: BuildExecutionFlowInput = {
    sessionTitle: '执行组串联验收',
    liveThreads: [makeLiveThread()],
    parsedTasksMd: parsed,
    language: 'zh-CN',
  };

  const overview = buildOverviewExecutionFlow(input);
  assert.equal(overview.level, 'overview');

  for (const id of ['1.1.3', '1.1.4', '1.1.5']) {
    const node = overview.nodes.find(n => n.id === `md:${id}`);
    assert.ok(node, `overview should contain md:${id}`);
    assert.equal(node.executionGroupId, 'EG-1.1');
    assert.equal(node.drilldownCount, 6);
    const groupRow = node.inputRows.find(r => r.key === '执行组');
    assert.ok(
      groupRow,
      `md:${id} should annotate Execution Group in inputRows`,
    );
    assert.equal(groupRow.value, 'EG-1.1 (1/3)');
  }

  const ungrouped = overview.nodes.find(n => n.id === 'md:1.2.1');
  assert.ok(ungrouped);
  assert.equal(ungrouped.executionGroupId, undefined);
  assert.equal(ungrouped.drilldownCount, 0);
  assert.equal(
    ungrouped.inputRows.some(r => r.key === '执行组'),
    false,
  );

  const expectedNodeIds = [
    'grp:1.1.3:impl',
    'grp:1.1.3:cp',
    'grp:1.1.4:impl',
    'grp:1.1.4:cp',
    'grp:1.1.5:impl',
    'grp:1.1.5:cp',
  ];
  const expectedEdgePairs = [
    ['grp:1.1.3:impl', 'grp:1.1.3:cp'],
    ['grp:1.1.3:cp', 'grp:1.1.4:impl'],
    ['grp:1.1.4:impl', 'grp:1.1.4:cp'],
    ['grp:1.1.4:cp', 'grp:1.1.5:impl'],
    ['grp:1.1.5:impl', 'grp:1.1.5:cp'],
  ];

  // Verify both raw task IDs ('1.1.3', '1.1.4', '1.1.5') and overview node ID ('md:1.1.4').
  const entryCases = [
    {parentId: '1.1.3', expectedEntry: 'grp:1.1.3:impl', titleToken: '1.1.3'},
    {parentId: '1.1.4', expectedEntry: 'grp:1.1.4:impl', titleToken: '1.1.4'},
    {parentId: '1.1.5', expectedEntry: 'grp:1.1.5:impl', titleToken: '1.1.5'},
    {
      parentId: 'md:1.1.4',
      expectedEntry: 'grp:1.1.4:impl',
      titleToken: '1.1.4',
    },
  ] as const;

  for (const tc of entryCases) {
    const drill = buildTaskDrilldownFlow(overview, tc.parentId, input);
    assert.equal(drill.level, 'drilldown');
    assert.equal(drill.executionGroupId, 'EG-1.1');
    assert.equal(drill.entryNodeId, tc.expectedEntry);
    assert.ok(drill.breadcrumbCurrent?.includes('EG-1.1'));
    assert.ok(drill.breadcrumbCurrent?.includes(tc.titleToken));

    assert.deepEqual(
      drill.nodes.map(n => n.id),
      expectedNodeIds,
    );
    assert.deepEqual(
      drill.nodes.map(n => n.col),
      [0, 1, 2, 3, 4, 5],
    );
    assert.ok(drill.nodes.every(n => n.row === 0));
    assert.ok(drill.nodes.every(n => n.executionGroupId === 'EG-1.1'));

    assert.deepEqual(
      drill.edges.map(e => [e.source, e.target]),
      expectedEdgePairs,
    );

    const entryNodes = drill.nodes.filter(n => n.isDrilldownEntry === true);
    assert.equal(entryNodes.length, 1);
    assert.equal(entryNodes[0]!.id, tc.expectedEntry);

    assert.equal(
      drill.nodes.find(n => n.id === 'grp:1.1.3:cp')?.checkpointId,
      'CP-1.1.3',
    );
    assert.equal(
      drill.nodes.find(n => n.id === 'grp:1.1.4:cp')?.checkpointId,
      'CP-1.1.4',
    );
    assert.equal(
      drill.nodes.find(n => n.id === 'grp:1.1.5:cp')?.checkpointId,
      'CP-1.1.5',
    );
    assert.equal(
      drill.nodes.find(n => n.id === 'grp:1.1.4:impl')?.checkpointId,
      null,
    );
    assert.equal(
      drill.nodes.find(n => n.id === 'grp:1.1.3:impl')?.status,
      'done',
    );
    assert.equal(
      drill.nodes.find(n => n.id === 'grp:1.1.3:cp')?.status,
      'done',
    );
    assert.equal(
      drill.nodes.find(n => n.id === 'grp:1.1.4:impl')?.status,
      'running',
    );
    assert.equal(
      drill.nodes.find(n => n.id === 'grp:1.1.4:cp')?.status,
      'pending',
    );
  }

  // English localization check for breadcrumb & Execution Group metadata.
  const enInput: BuildExecutionFlowInput = {...input, language: 'en'};
  const enOverview = buildOverviewExecutionFlow(enInput);
  const enDrill = buildTaskDrilldownFlow(enOverview, 'md:1.1.4', enInput);
  assert.ok(
    enOverview.nodes
      .find(n => n.id === 'md:1.1.4')
      ?.inputRows.some(
        r => r.key === 'Execution Group' && r.value === 'EG-1.1 (1/3)',
      ),
  );
  assert.ok(enDrill.breadcrumbCurrent?.includes('EG-1.1 · Entry'));
});

test('Degenerate single-member group, ungrouped subtasks, ledger subNodes, and stage checkpoints keep original drilldown behavior', () => {
  const md = `
<!-- stage: S1 | name: 阶段一 | gate: smoke -->
- [ ] **S-1** 单卡执行组退化测试 <!-- id:S-1 group:EG-SOLO owner:coder-1 cp:CP-S1 -->
  - [x] **S-1.a** 单卡原缩进子任务 <!-- id:S-1.a parent:S-1 owner:coder-1 -->
- [ ] **U-1** 未归组父任务 <!-- id:U-1 owner:coder-1 -->
  - [x] **U-1.a** 子步骤一 <!-- id:U-1.a parent:U-1 owner:coder-1 -->
  - [ ] **U-1.b** 子步骤二 <!-- id:U-1.b parent:U-1 deps:U-1.a owner:coder-1 -->
- [ ] **L-1** 台账任务 <!-- id:L-1 owner:coder-1 -->
`;
  const parsed = parseTasksMarkdown(md);
  const ledger: ChangeExecutionLedger = {
    version: 1,
    changeId: 'chg-test',
    project: 'Software-factory',
    generatedByStage: 'Design',
    updatedAt: '2026-12-23T14:00:00.000Z',
    ciSummary: {
      status: 'passed',
      pipelineName: 'unit-check',
      commitSha: '0000000',
      totalDurationMs: 1200,
      jobs: [],
    },
    testTotals: {
      passed: 2,
      total: 2,
    },
    tasks: {
      'L-1': {
        taskId: 'L-1',
        title: '台账任务',
        executor: 'coder-1',
        designedAtStage: 'Design',
        designedBy: 'architect',
        designRationale: 'Ledger test',
        durationLabel: '12s',
        subNodes: [
          {
            id: 'step-a',
            title: '台账步骤 A',
            subtitle: 'coder-1',
            description: 'Step A',
            stageLabel: 'Implement',
            stageTone: 'generate',
            status: 'done',
            metricLabel: 'Done',
            durationLabel: '6s',
            brand: 'codex',
            col: 0,
            row: 0,
            designedAtStage: 'Design',
            designedBy: 'architect',
            inputRows: [],
            outputRows: [],
            runLogs: [],
          },
          {
            id: 'step-b',
            title: '台账步骤 B',
            subtitle: 'coder-1',
            description: 'Step B',
            stageLabel: 'Verify',
            stageTone: 'verify',
            status: 'pending',
            metricLabel: 'Pending',
            durationLabel: '6s',
            brand: 'codex',
            col: 1,
            row: 0,
            designedAtStage: 'Design',
            designedBy: 'architect',
            inputRows: [],
            outputRows: [],
            runLogs: [],
          },
        ],
        subEdges: [
          {id: 'e-ab', source: 'step-a', target: 'step-b', active: true},
        ],
      },
    },
  };
  const input: BuildExecutionFlowInput = {
    sessionTitle: '兼容回归',
    liveThreads: [],
    parsedTasksMd: parsed,
    executionLedger: ledger,
    language: 'zh-CN',
  };

  const overview = buildOverviewExecutionFlow(input);

  // Single-member group degrades to standard parent-child drilldown.
  const soloOverview = overview.nodes.find(n => n.id === 'md:S-1');
  assert.ok(soloOverview);
  assert.equal(soloOverview.executionGroupId, undefined);
  assert.equal(soloOverview.drilldownCount, 1);
  const soloDrill = buildTaskDrilldownFlow(overview, 'md:S-1', input);
  assert.equal(soloDrill.entryNodeId, undefined);
  assert.equal(soloDrill.executionGroupId, undefined);
  assert.deepEqual(
    soloDrill.nodes.map(n => n.id),
    ['sub:S-1.a'],
  );

  // Ungrouped parent-child subtasks remain intact.
  const ungroupedDrill = buildTaskDrilldownFlow(overview, 'md:U-1', input);
  assert.equal(ungroupedDrill.entryNodeId, undefined);
  assert.deepEqual(
    ungroupedDrill.nodes.map(n => n.id),
    ['sub:U-1.a', 'sub:U-1.b'],
  );
  assert.deepEqual(
    ungroupedDrill.edges.map(e => [e.source, e.target]),
    [['sub:U-1.a', 'sub:U-1.b']],
  );

  // Ledger subNodes drilldown remains intact.
  const ledgerDrill = buildTaskDrilldownFlow(overview, 'md:L-1', input);
  assert.equal(ledgerDrill.entryNodeId, undefined);
  assert.deepEqual(
    ledgerDrill.nodes.map(n => n.id),
    ['md:L-1:step-a', 'md:L-1:step-b'],
  );

  // Stage checkpoint drilldown remains intact.
  const stageCpDrill = buildTaskDrilldownFlow(overview, 'cp:stage-1', input);
  assert.equal(stageCpDrill.entryNodeId, undefined);
  assert.deepEqual(
    stageCpDrill.nodes.map(n => n.id),
    ['md:S-1', 'md:U-1', 'md:L-1'],
  );
});

test('Topological ordering handles reversed line numbers and safely degrades cyclic dependencies without infinite loops', () => {
  // Dependencies reversed relative to line order: 1.1.5 -> 1.1.4 -> 1.1.3.
  const reversedMd = `
- [ ] **1.1.5** 尾部任务 <!-- id:1.1.5 group:EG-REV deps:1.1.4 owner:coder-1 cp:CP-5 -->
- [x] **1.1.3** 起始任务 <!-- id:1.1.3 group:EG-REV deps:- owner:coder-1 cp:CP-3 -->
- [ ] **1.1.4** 中间任务 <!-- id:1.1.4 group:EG-REV deps:1.1.3 owner:coder-1 cp:CP-4 -->
`;
  const reversedParsed = parseTasksMarkdown(reversedMd);
  const revInput: BuildExecutionFlowInput = {
    sessionTitle: '倒序依赖',
    liveThreads: [],
    parsedTasksMd: reversedParsed,
    language: 'zh-CN',
  };
  const revOverview = buildOverviewExecutionFlow(revInput);
  const revDrill = buildTaskDrilldownFlow(revOverview, '1.1.4', revInput);
  assert.deepEqual(
    revDrill.nodes.map(n => n.id),
    [
      'grp:1.1.3:impl',
      'grp:1.1.3:cp',
      'grp:1.1.4:impl',
      'grp:1.1.4:cp',
      'grp:1.1.5:impl',
      'grp:1.1.5:cp',
    ],
  );
  assert.equal(revDrill.entryNodeId, 'grp:1.1.4:impl');

  // Artificial cycle inside a group: X -> (A <-> B) must terminate and keep line order for cyclic remainder.
  const cyclicMd = `
- [ ] **A** 环任务 A <!-- id:A group:EG-CYC deps:X,B owner:coder-1 cp:CP-A -->
- [ ] **B** 环任务 B <!-- id:B group:EG-CYC deps:A owner:coder-1 cp:CP-B -->
- [x] **X** 无环前置 X <!-- id:X group:EG-CYC deps:- owner:coder-1 cp:CP-X -->
`;
  const cyclicParsed = parseTasksMarkdown(cyclicMd);
  const cycInput: BuildExecutionFlowInput = {
    sessionTitle: '环路降级',
    liveThreads: [],
    parsedTasksMd: cyclicParsed,
    language: 'zh-CN',
  };
  const cycOverview = buildOverviewExecutionFlow(cycInput);
  const cycDrill = buildTaskDrilldownFlow(cycOverview, 'A', cycInput);
  assert.deepEqual(
    cycDrill.nodes.map(n => n.id),
    [
      'grp:X:impl',
      'grp:X:cp',
      'grp:A:impl',
      'grp:A:cp',
      'grp:B:impl',
      'grp:B:cp',
    ],
  );
  assert.equal(cycDrill.entryNodeId, 'grp:A:impl');
  assert.equal(
    cycDrill.nodes.filter(n => n.isDrilldownEntry === true).length,
    1,
  );
});

test('Persisted executionGroups and sessionPlanToParsedTasksMd propagate executionGroupId and card checkpoints', () => {
  const mdWithoutGroupMeta = `
- [ ] **2.1.1** 模块初始化 <!-- id:2.1.1 owner:coder-2 -->
- [ ] **2.1.2** 接口实现 <!-- id:2.1.2 deps:2.1.1 owner:coder-2 -->
`;
  const parsed = parseTasksMarkdown(mdWithoutGroupMeta);
  const input: BuildExecutionFlowInput = {
    sessionTitle: '持久化执行组回放',
    liveThreads: [],
    parsedTasksMd: parsed,
    executionGroups: [
      {
        id: 'EG-PERSIST',
        taskIds: ['2.1.1', '2.1.2'],
        ownerBotId: 'coder-2',
        status: 'running',
        cardStates: [
          {
            taskId: '2.1.1',
            checkpointId: 'cp-live-211',
            commitSha: 'abc1234',
            status: 'completed',
          },
          {
            taskId: '2.1.2',
            checkpointId: null,
            status: 'running',
          },
        ],
      },
    ],
    language: 'zh-CN',
  };

  const overview = buildOverviewExecutionFlow(input);
  const n1 = overview.nodes.find(n => n.id === 'md:2.1.1');
  const n2 = overview.nodes.find(n => n.id === 'md:2.1.2');
  assert.equal(n1?.executionGroupId, 'EG-PERSIST');
  assert.equal(n2?.executionGroupId, 'EG-PERSIST');
  assert.equal(n1?.drilldownCount, 4);
  assert.equal(
    n1?.inputRows.find(r => r.key === '执行组')?.value,
    'EG-PERSIST (1/2)',
  );

  const drill = buildTaskDrilldownFlow(overview, 'md:2.1.2', input);
  assert.equal(drill.executionGroupId, 'EG-PERSIST');
  assert.equal(drill.entryNodeId, 'grp:2.1.2:impl');
  assert.equal(
    drill.nodes.find(n => n.id === 'grp:2.1.1:cp')?.checkpointId,
    'cp-live-211',
  );
  assert.equal(
    drill.nodes.find(n => n.id === 'grp:2.1.2:impl')?.status,
    'running',
  );

  // Verify sessionPlanToParsedTasksMd keeps executionGroupId intact.
  const plan: SessionPlanView = {
    sessionId: 'sess-1',
    channelId: 'ch-1',
    revision: 1,
    source: 'spec_tasks',
    phases: [
      {
        id: 'P1',
        title: 'Phase 1',
        order: 1,
        completedCount: 0,
        totalCount: 2,
        tasks: [
          {
            id: '3.1.1',
            code: '3.1.1',
            title: 'Card A',
            phaseId: 'P1',
            phaseTitle: 'Phase 1',
            status: 'completed',
            executionGroupId: 'EG-PLAN',
            checkpointId: 'CP-311',
            updatedAt: '2026-12-23T14:00:00.000Z',
          },
          {
            id: '3.1.2',
            code: '3.1.2',
            title: 'Card B',
            phaseId: 'P1',
            phaseTitle: 'Phase 1',
            status: 'pending',
            deps: ['3.1.1'],
            executionGroupId: 'EG-PLAN',
            checkpointId: 'CP-312',
            updatedAt: '2026-12-23T14:00:00.000Z',
          },
        ],
      },
    ],
    totalCount: 2,
    completedCount: 1,
    inProgressCount: 0,
    blockedCount: 0,
    failedCount: 0,
    percent: 50,
    updatedAt: '2026-12-23T14:00:00.000Z',
  };
  const converted = sessionPlanToParsedTasksMd(plan);
  assert.equal(converted?.tasks[0]?.executionGroupId, 'EG-PLAN');
  assert.equal(converted?.tasks[1]?.executionGroupId, 'EG-PLAN');
});

test('Multi-run executionGroups enforce first-write-wins, prevent cross-group cardState pollution, and keep drilldownCount aligned across group members', () => {
  const md = `
<!-- stage: S1 | name: 审校边界 | gate: g1 -->
- [ ] **A-1** 成员一 <!-- id:A-1 group:EG-NEW owner:coder-1 cp:CP-A1-MD -->
  - [x] **A-1.a** 非组子任务一 <!-- id:A-1.a parent:A-1 owner:coder-1 -->
  - [ ] **A-1.b** 非组子任务二 <!-- id:A-1.b parent:A-1 owner:coder-1 -->
- [ ] **A-2** 成员二 <!-- id:A-2 group:EG-NEW deps:A-1 owner:coder-1 cp:CP-A2-MD -->
- [ ] **U-9** 未归组独立任务 <!-- id:U-9 owner:qa-bot cp:CP-U9-MD -->
`;
  const parsed = parseTasksMarkdown(md);
  const input: BuildExecutionFlowInput = {
    sessionTitle: '多 Run 与跨组隔离',
    liveThreads: [],
    parsedTasksMd: parsed,
    executionGroups: [
      // Latest run comes first (matching listRuns() order): must win.
      {
        id: 'EG-NEW',
        taskIds: ['A-1', 'A-2'],
        ownerBotId: 'coder-new',
        worktreePath: '/wt/new-run',
        status: 'running',
        cardStates: [
          {
            taskId: 'A-1',
            checkpointId: 'CP-NEW-A1',
            status: 'completed',
          },
          {
            taskId: 'A-2',
            checkpointId: 'CP-NEW-A2',
            status: 'running',
          },
        ],
      },
      // Older run with the same group ID must NOT overwrite latest run state.
      {
        id: 'EG-NEW',
        taskIds: ['A-1', 'A-2'],
        ownerBotId: 'coder-old',
        worktreePath: '/wt/old-run',
        status: 'failed',
        cardStates: [
          {
            taskId: 'A-1',
            checkpointId: 'CP-OLD-A1',
            status: 'failed',
          },
          {
            taskId: 'A-2',
            checkpointId: 'CP-OLD-A2',
            status: 'failed',
          },
        ],
      },
      // Unrelated group mentioning A-1 / U-9 in cardStates must NOT pollute them.
      {
        id: 'EG-OTHER',
        taskIds: ['Z-1', 'Z-2'],
        ownerBotId: 'other-bot',
        status: 'failed',
        cardStates: [
          {
            taskId: 'A-1',
            checkpointId: 'CP-POLLUTE-A1',
            status: 'failed',
          },
          {
            taskId: 'U-9',
            checkpointId: 'CP-POLLUTE-U9',
            status: 'failed',
          },
        ],
      },
    ],
    language: 'zh-CN',
  };

  const overview = buildOverviewExecutionFlow(input);
  const ovA1 = overview.nodes.find(n => n.id === 'md:A-1');
  const ovA2 = overview.nodes.find(n => n.id === 'md:A-2');
  const ovU9 = overview.nodes.find(n => n.id === 'md:U-9');
  assert.ok(ovA1 && ovA2 && ovU9);

  // First-write-wins: latest run wins for both checkpointId and status.
  assert.equal(ovA1.checkpointId, 'CP-NEW-A1');
  assert.equal(ovA1.status, 'done');
  assert.equal(ovA2.checkpointId, 'CP-NEW-A2');
  assert.equal(ovA2.status, 'running');

  // Cross-group zero pollution on ungrouped task U-9.
  assert.equal(ovU9.executionGroupId, undefined);
  assert.equal(ovU9.checkpointId, 'CP-U9-MD');
  assert.equal(ovU9.status, 'pending');

  // Consistent drilldownCount across ALL members of EG-NEW (2*2 + 2 non-group subtasks = 6).
  assert.equal(ovA1.drilldownCount, 6);
  assert.equal(ovA2.drilldownCount, 6);

  const drillFromA2 = buildTaskDrilldownFlow(overview, 'md:A-2', input);
  assert.equal(drillFromA2.nodes.length, 6);
  assert.equal(drillFromA2.entryNodeId, 'grp:A-2:impl');
  assert.equal(
    drillFromA2.nodes.find(n => n.id === 'grp:A-1:cp')?.checkpointId,
    'CP-NEW-A1',
  );
  assert.equal(
    drillFromA2.nodes.find(n => n.id === 'grp:A-1:impl')?.status,
    'done',
  );
  assert.equal(
    drillFromA2.nodes.find(n => n.id === 'grp:A-2:cp')?.checkpointId,
    'CP-NEW-A2',
  );
  assert.equal(
    drillFromA2.nodes.find(n => n.id === 'grp:A-2:impl')?.status,
    'running',
  );
  assert.equal(
    drillFromA2.nodes.find(n => n.id === 'grp:A-2:impl')?.diffSummary,
    '工作树: /wt/new-run',
  );

  // Single-sided orderHint preference when line numbers tie.
  const sameLineInput: BuildExecutionFlowInput = {
    sessionTitle: '同行号顺序偏好',
    liveThreads: [],
    parsedTasksMd: {
      stages: [{stageId: 'S1', name: 'Stage 1'}],
      errors: [],
      tasks: [
        {
          id: 'B-1',
          title: 'Unlisted first alphabetically',
          checked: false,
          stageId: 'S1',
          stageName: 'Stage 1',
          parentId: null,
          deps: [],
          owner: 'coder-1',
          executionGroupId: 'EG-HINT',
          checkpointId: null,
          reqIds: [],
          lineNumber: 1,
        },
        {
          id: 'Z-9',
          title: 'Hinted member',
          checked: false,
          stageId: 'S1',
          stageName: 'Stage 1',
          parentId: null,
          deps: [],
          owner: 'coder-1',
          executionGroupId: 'EG-HINT',
          checkpointId: null,
          reqIds: [],
          lineNumber: 1,
        },
      ],
    },
    executionGroups: [
      {
        id: 'EG-HINT',
        taskIds: ['Z-9'],
      },
    ],
    language: 'en',
  };
  const hintOverview = buildOverviewExecutionFlow(sameLineInput);
  const hintDrill = buildTaskDrilldownFlow(hintOverview, 'Z-9', sameLineInput);
  assert.deepEqual(
    hintDrill.nodes.map(n => n.id),
    ['grp:Z-9:impl', 'grp:Z-9:cp', 'grp:B-1:impl', 'grp:B-1:cp'],
  );
});
