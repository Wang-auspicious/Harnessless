import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  nodeDispatchBlock,
  verifyPlanNode,
} from '../../src/main/verification/testing/node-acceptance.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {SessionJournalStore} from '../../src/main/session/session-journal-store.ts';
import {
  buildOverviewExecutionFlow,
  buildTaskDrilldownFlow,
  sessionPlanToParsedTasksMd,
  parseTasksMarkdown,
} from '../../src/main/orchestration/spec-task-graph.ts';
import {
  mapThreadStatusToPlanStatus,
  normalizePlanUpdatePayload,
  projectSessionPlan,
  validatePlanReplacement,
} from '../../src/main/session/session-plan-projection.ts';
import {buildJournalItemKey} from '../../src/shared/session-journal-types.ts';

function createTempStore() {
  const dir = mkdtempSync(join(tmpdir(), 'hl-d4-plan-'));
  const dbPath = join(dir, 'forge.db');
  const workspaceDir = join(dir, 'workspace');
  mkdirSync(workspaceDir, {recursive: true});
  const store = new ForgeStore(dbPath);
  const journal = new SessionJournalStore(store);

  const hub = store.createHub({
    name: 'D4 Hub',
    rootPath: workspaceDir,
    description: 'D4 test hub',
    permissionTier: 'turbo',
  });
  const repo = store.registerRepository({
    hubId: hub.id,
    name: 'demo-repo',
    tier: 'service',
    localPath: workspaceDir,
    defaultBranch: 'main',
    verifyCommand: 'npm test',
    contractSummary: 'D4 demo repository',
    boundedContext: 'core',
  });
  const session = store.v4.createSession({
    hubId: hub.id,
    repoId: repo.id,
    title: 'D4 Single Plan Session',
    workspacePath: workspaceDir,
    mode: 'team',
    executionMode: 'local',
    sessionKind: 'workspace',
  });

  return {
    dir,
    workspaceDir,
    store,
    journal,
    repo,
    session,
    cleanup() {
      store.close();
      rmSync(dir, {recursive: true, force: true});
    },
  };
}

function insertChiefThread(
  store: ForgeStore,
  input: {
    readonly id: string;
    readonly sessionId: string;
    readonly repoId: string;
    readonly title: string;
    readonly goal?: string;
    readonly status: string;
    readonly updatedAt?: string;
  },
): void {
  const ts = input.updatedAt ?? new Date().toISOString();
  store.db
    .prepare(
      `INSERT INTO chief_threads (
        id, session_id, repo_id, source_session_id, source_post_id, channel_id,
        bot_id, thread_kind, slot, title, goal, mode, priority, status,
        branch, worktree_path, scope_json, base_commit, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.sessionId,
      input.repoId,
      input.sessionId,
      `post-${input.id}`,
      'ch-req-room',
      'core-builder',
      'engineering',
      'primary',
      input.title,
      input.goal ?? input.title,
      'worktree',
      'medium',
      input.status,
      `branch/${input.id}`,
      '',
      '[]',
      '',
      ts,
      ts,
    );
}

test('projects full multi-phase plan snapshot upfront, overlays child threads without truncating future phases, and updates in-place', () => {
  const env = createTempStore();
  try {
    const normalized = normalizePlanUpdatePayload({
      phases: [
        {
          id: 'phase-1',
          title: 'Phase 1: 架构与现状核验',
          order: 1,
          tasks: [
            {
              id: 't-1-1',
              code: 'Task 1.1',
              title: '盘点现有任务与计划双轨写入点',
              status: 'completed',
            },
            {
              id: 't-1-2',
              code: 'Task 1.2',
              title: '定义单一计划投影领域类型',
              status: 'in_progress',
            },
          ],
        },
        {
          id: 'phase-2',
          title: 'Phase 2: 后端单一投影与推送',
          order: 2,
          tasks: [
            {
              id: 't-2-1',
              code: 'Task 2.1',
              title: '实现只读会话计划投影器',
              status: 'pending',
            },
            {
              id: 't-2-2',
              code: 'Task 2.2',
              title: '修复线程完成态映射',
              status: 'pending',
            },
          ],
        },
        {
          id: 'phase-3',
          title: 'Phase 3: 抽屉重构与真机验收',
          order: 3,
          tasks: [
            {
              id: 't-3-1',
              code: 'Task 3.1',
              title: '右侧任务抽屉切换为只读单一投影',
              status: 'pending',
            },
            {
              id: 't-3-2',
              code: 'Task 3.2',
              title: '隔离库 Electron CDP 亮暗双主题截图',
              status: 'pending',
            },
          ],
        },
      ],
    });
    assert.ok(normalized);
    assert.equal(normalized.phases.length, 3);
    assert.equal(normalized.items.length, 6);

    env.journal.upsertStreamItem({
      sessionId: env.session.id,
      channelId: 'ch-req-room',
      turnId: 'turn-1',
      attemptId: 1,
      kind: 'plan_snapshot',
      itemKey: buildJournalItemKey('plan_snapshot', 'turn-1', 1),
      status: 'completed',
      payload: {phases: normalized.phases, items: normalized.items},
    });

    // Only one child thread is dispatched for Task 1.2 (now done).
    // Future Phase 2 and Phase 3 tasks MUST remain intact!
    insertChiefThread(env.store, {
      id: 'thr-1-2',
      sessionId: env.session.id,
      repoId: env.repo.id,
      title: 'Task 1.2: 定义单一计划投影领域类型',
      status: 'done',
    });

    const view1 = projectSessionPlan(env.store, env.session.id, {
      journalStore: env.journal,
    });
    assert.equal(view1.source, 'journal_plan');
    assert.equal(view1.phases.length, 3);
    assert.equal(view1.totalCount, 6);
    assert.equal(view1.completedCount, 2);
    assert.equal(view1.percent, 33);
    assert.equal(view1.phases[0]!.completedCount, 2);
    assert.equal(view1.phases[0]!.tasks[1]!.status, 'completed');
    assert.equal(view1.phases[0]!.tasks[1]!.linkedThreadId, 'thr-1-2');
    assert.equal(view1.phases[1]!.totalCount, 2);
    assert.equal(view1.phases[2]!.totalCount, 2);

    // Update snapshot in-place to complete all 6 tasks.
    const completedPhases = normalized.phases.map(phase => ({
      ...phase,
      tasks: phase.tasks.map(task => ({...task, status: 'completed' as const})),
    }));
    env.journal.upsertStreamItem({
      sessionId: env.session.id,
      channelId: 'ch-req-room',
      turnId: 'turn-1',
      attemptId: 1,
      kind: 'plan_snapshot',
      itemKey: buildJournalItemKey('plan_snapshot', 'turn-1', 1),
      status: 'completed',
      payload: {phases: completedPhases, items: normalized.items},
    });

    const view2 = projectSessionPlan(env.store, env.session.id, {
      journalStore: env.journal,
    });
    assert.equal(view2.totalCount, 6);
    assert.equal(view2.completedCount, 6);
    assert.equal(view2.percent, 100);
  } finally {
    env.cleanup();
  }
});

test('maps done child threads to completed in both session-plan-projection and SuiteAutoProjector', () => {
  const env = createTempStore();
  try {
    assert.equal(mapThreadStatusToPlanStatus('done'), 'completed');
    assert.equal(mapThreadStatusToPlanStatus('running'), 'in_progress');
    assert.equal(mapThreadStatusToPlanStatus('failed'), 'failed');
    assert.equal(mapThreadStatusToPlanStatus('paused'), 'blocked');
    assert.equal(mapThreadStatusToPlanStatus('queued'), 'pending');

    insertChiefThread(env.store, {
      id: 'thr-done-1',
      sessionId: env.session.id,
      repoId: env.repo.id,
      title: '实现核心解析器',
      status: 'done',
    });
    insertChiefThread(env.store, {
      id: 'thr-done-2',
      sessionId: env.session.id,
      repoId: env.repo.id,
      title: '补齐验证用例',
      status: 'done',
    });

    // Fallback thread projection must show 2/2 (100%), never 0/2!
    const planView = projectSessionPlan(env.store, env.session.id, {
      journalStore: env.journal,
    });
    assert.equal(planView.source, 'threads');
    assert.equal(planView.totalCount, 2);
    assert.equal(planView.completedCount, 2);
    assert.equal(planView.percent, 100);
  } finally {
    env.cleanup();
  }
});

test('falls back to active change tasks.md, overlays thread statuses, and guards invalid plan inputs', () => {
  const env = createTempStore();
  try {
    const changeDir = join(env.workspaceDir, 'docs', 'changes', 'd4-change');
    mkdirSync(changeDir, {recursive: true});
    writeFileSync(
      join(changeDir, 'tasks.md'),
      [
        '<!-- stage: S1 | name: 核心后端 -->',
        '- [x] **T1** 建立单一事件日志 <!-- id:T1 owner:pi -->',
        '- [ ] **T2** 实现计划投影服务 <!-- id:T2 owner:pi -->',
        '<!-- stage: S2 | name: 前端验收 -->',
        '- [ ] **T3** 接入右侧抽屉 <!-- id:T3 owner:codex -->',
      ].join('\n'),
      'utf8',
    );

    insertChiefThread(env.store, {
      id: 'thr-t2',
      sessionId: env.session.id,
      repoId: env.repo.id,
      title: 'T2 实现计划投影服务',
      status: 'running',
    });

    const view = projectSessionPlan(env.store, env.session.id, {
      journalStore: env.journal,
    });
    assert.equal(view.source, 'spec_tasks');
    assert.equal(view.phases.length, 2);
    assert.equal(view.totalCount, 3);
    assert.equal(view.completedCount, 0);
    assert.equal(view.phases[0]?.tasks[0]?.acceptance?.state, 'review');
    assert.equal(view.inProgressCount, 1);
    assert.equal(view.percent, 0);
    assert.equal(view.phases[0]!.tasks[1]!.status, 'in_progress');
    assert.equal(view.phases[0]!.tasks[1]!.linkedThreadId, 'thr-t2');
    assert.equal(view.phases[1]!.tasks[0]!.status, 'pending');

    // Invalid payloads are rejected cleanly.
    assert.equal(normalizePlanUpdatePayload(null), null);
    assert.equal(normalizePlanUpdatePayload({items: []}), null);
    assert.equal(
      normalizePlanUpdatePayload({
        items: [{content: 'Bad status', status: 'bogus'}],
      }),
      null,
    );
    assert.equal(
      normalizePlanUpdatePayload({
        phases: [{title: 'Empty phase', tasks: []}],
      }),
      null,
    );
  } finally {
    env.cleanup();
  }
});

test('preserves previousPlans across turns and loads per-task tasks/T*.md specs verbatim', () => {
  const env = createTempStore();
  try {
    const changeDir = join(env.workspaceDir, 'docs', 'changes', 'chg-modular');
    mkdirSync(join(changeDir, 'tasks'), {recursive: true});
    writeFileSync(
      join(changeDir, 'tasks.md'),
      [
        '<!-- stage: P1 | name: 核心能力 -->',
        '- [ ] **T1** 实现引擎核心 <!-- id:T1 deps:- owner:core-builder scope:src/engine.ts req:REQ-01 spec:tasks/T1-engine.md verify:node --test tests/engine.test.mjs -->',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(changeDir, 'tasks', 'T1-engine.md'),
      '# T1: 实现引擎核心\n\n详细契约：实现零依赖解析器并通过边界测试。\n',
      'utf8',
    );

    const chId = 'ch-req-room';
    env.journal.upsertStreamItem({
      sessionId: env.session.id,
      channelId: chId,
      turnId: 'turn-1',
      attemptId: 1,
      kind: 'plan_snapshot',
      itemKey: 'plan_snapshot:turn-1',
      status: 'completed',
      payload: {
        phases: [
          {
            id: 'p1',
            title: 'Phase 1: 初版实现',
            order: 1,
            tasks: [
              {
                id: 'T1',
                code: 'T1',
                title: '实现引擎核心',
                status: 'completed',
              },
            ],
          },
        ],
      },
    });
    env.journal.upsertStreamItem({
      sessionId: env.session.id,
      channelId: chId,
      turnId: 'turn-2',
      attemptId: 1,
      kind: 'plan_snapshot',
      itemKey: 'plan_snapshot:turn-2',
      status: 'completed',
      payload: {
        phases: [
          {
            id: 'p2',
            title: 'Phase 1: UI 升级',
            order: 1,
            tasks: [
              {
                id: 'UI-1',
                code: 'UI-1',
                title: '优化视觉布局',
                status: 'in_progress',
              },
            ],
          },
        ],
      },
    });

    const view = projectSessionPlan(env.store, env.session.id, {
      channelId: chId,
      journalStore: env.journal,
    });
    assert.equal(view.phases[0]!.tasks[0]!.id, 'UI-1');
    assert.equal(view.previousPlans?.length, 1);
    assert.equal(view.previousPlans![0]!.phases[0]!.tasks[0]!.id, 'T1');
    assert.ok(
      view.previousPlans![0]!.phases[0]!.tasks[0]!.markdown?.includes(
        '详细契约：实现零依赖解析器',
      ),
    );
    assert.equal(
      view.previousPlans![0]!.phases[0]!.tasks[0]!.verifyCommand,
      'node --test tests/engine.test.mjs',
    );
  } finally {
    env.cleanup();
  }
});

test('preserves Task x.x.x verbatim, locks immutable titles against completion telemetry, and emits CP-x DAG checkpoints', () => {
  const env = createTempStore();
  try {
    const changeDir = join(
      env.workspaceDir,
      'docs',
      'changes',
      'chg-vislexicon-mcp',
    );
    mkdirSync(join(changeDir, 'tasks'), {recursive: true});
    const tasksMd = [
      '<!-- stage: P1 | name: 栈感知精准检索 | gate: inner-loop -->',
      '- [ ] **Task 1.1.1** 扩展组件索引元数据并修复倒排交集 <!-- id:1.1.1 parent:- deps:- owner:core-builder scope:frontend/mcp/component-index.mjs req:REQ-MCP-01 cp:cp-1.1.1 -->',
      '<!-- stage: P2 | name: 依赖闭合与作品落地包 | gate: verification -->',
      '- [ ] **Task 2.1.1** 升级组件详情裁剪与静态导入解析器 <!-- id:2.1.1 parent:- deps:1.1.1 owner:core-builder scope:frontend/mcp/apply-bundle.mjs req:REQ-MCP-04 cp:cp-2.1.1 -->',
    ].join('\n');
    writeFileSync(join(changeDir, 'tasks.md'), tasksMd, 'utf8');
    writeFileSync(
      join(changeDir, 'tasks', 'Task-1.1.1.md'),
      '# Task 1.1.1: 扩展组件索引元数据并修复倒排交集\n\n- 目标文件：frontend/mcp/component-index.mjs\n',
      'utf8',
    );

    const parsed = parseTasksMarkdown(tasksMd);
    assert.equal(parsed.errors.length, 0);
    assert.equal(parsed.tasks[0]!.id, '1.1.1');
    assert.equal(parsed.tasks[0]!.title, '扩展组件索引元数据并修复倒排交集');
    assert.equal(parsed.tasks[0]!.checkpointId, 'cp-1.1.1');

    const flow = buildOverviewExecutionFlow({
      sessionTitle: 'vislexicon-mcp-showcase',
      liveThreads: [],
      parsedTasksMd: parsed,
      language: 'zh-CN',
    });
    const cpNodes = flow.nodes.filter(n => n.id.startsWith('cp:stage-'));
    assert.equal(cpNodes.length, 2);
    assert.equal(cpNodes[0]!.checkpointId, 'CP-1');
    assert.equal(cpNodes[1]!.checkpointId, 'CP-2');
    assert.ok(flow.nodes.some(n => n.title.startsWith('Task 1.1.1 ')));

    // Simulate a completion plan_update attempting to overwrite the concise title with telemetry
    const chId = `ch-${env.session.id}-requirements`;
    env.journal.upsertStreamItem({
      sessionId: env.session.id,
      channelId: chId,
      turnId: 'turn-1',
      attemptId: 1,
      kind: 'plan_snapshot',
      itemKey: 'plan_snapshot:turn-1',
      status: 'completed',
      payload: {
        phases: [
          {
            id: 'p1',
            title: 'Phase 1: 栈感知精准检索',
            order: 1,
            tasks: [
              {
                id: '1.1.1',
                code: 'Task 1.1.1',
                title: 'architect-lead: 35KB + 4 个 capability spec（已完成）',
                status: 'completed',
              },
            ],
          },
        ],
      },
    });
    const view = projectSessionPlan(env.store, env.session.id, {
      channelId: chId,
      journalStore: env.journal,
    });
    const t1 = view.phases[0]!.tasks[0]!;
    assert.equal(t1.code, 'Task 1.1.1');
    assert.equal(t1.title, '扩展组件索引元数据并修复倒排交集');
    assert.equal(t1.checkpointId, 'cp-1.1.1');
    assert.ok(
      t1.markdown?.includes('目标文件：frontend/mcp/component-index.mjs'),
    );
  } finally {
    env.cleanup();
  }
});

test('retry retains phases and binds checked markdown and nested tasks by exact id', () => {
  const env = createTempStore();
  try {
    const change = join(env.workspaceDir, 'docs', 'changes', 'gallery');
    mkdirSync(join(change, 'tasks'), {recursive: true});
    writeFileSync(
      join(change, 'tasks.md'),
      [
        '## Collection',
        '- [x] **T1** Index entries',
        '  - [x] **T1.1** Match page numbers',
        '## Delivery',
        '- [ ] **T10** Review the map',
        '- [ ] **T11** Export the map',
      ].join('\n'),
    );
    writeFileSync(
      join(change, 'tasks', 'T10.md'),
      '# Inspect the route legend\n## Steps\n1. Plot the bay\n2. Select its route\n## Exclusions\n1. No uploads',
    );
    const channelId = `ch-${env.session.id}-requirements`;
    env.journal.upsertStreamItem({
      sessionId: env.session.id,
      channelId,
      turnId: 'turn',
      attemptId: 1,
      kind: 'plan_snapshot',
      itemKey: 'phases',
      status: 'completed',
      payload: {
        phases: [
          {
            title: 'Prepare',
            tasks: [
              {
                id: 'notes',
                code: 'Task 0.1',
                title: 'Read notes',
                status: 'completed',
              },
            ],
          },
          {
            title: 'Index',
            tasks: [
              {id: 't1', code: 'Task 1', title: 'Index', status: 'pending'},
            ],
          },
          {
            title: 'Map',
            tasks: [
              {id: 't10', code: 'Task 10', title: 'Review', status: 'pending'},
            ],
          },
        ],
      },
    });
    env.journal.markAttemptSuperseded('turn', 1, 2);
    const view = projectSessionPlan(env.store, env.session.id, {
      channelId,
      journalStore: env.journal,
    });
    assert.deepEqual(
      view.phases.map(p => p.tasks.map(t => t.code)),
      [
        ['Task 0.1'],
        ['Task 1', 'Task 1.1'],
        ['Task 10', 'Task 10 · 1', 'Task 10 · 2', 'Task 11'],
      ],
    );
    assert.equal(view.completedCount, 0);
    assert.equal(view.phases[1]?.tasks[1]?.acceptance?.state, 'waiting');
    assert.equal(
      view.phases[1]?.tasks[1]?.parentId,
      view.phases[1]?.tasks[0]?.id,
    );
    const input = {
      parsedTasksMd: sessionPlanToParsedTasksMd(view),
      sessionTitle: 'Gallery',
      liveThreads: [],
    };
    const overview = buildOverviewExecutionFlow(input);
    const detail = buildTaskDrilldownFlow(overview, 'md:t10', input);
    assert.deepEqual(
      detail.nodes.map(n => n.title),
      ['Task 10 · 1 · Plot the bay', 'Task 10 · 2 · Select its route'],
    );
    assert.equal(
      view.phases[2]?.tasks[0]?.markdown,
      '# Inspect the route legend\n## Steps\n1. Plot the bay\n2. Select its route\n## Exclusions\n1. No uploads',
    );
  } finally {
    env.cleanup();
  }
});

test('a grouped status update cannot erase tasks or complete a displaced decision', () => {
  const env = createTempStore();
  try {
    const task = (
      id: string,
      title: string,
      status = 'completed',
      code = id,
    ) => ({id, code, title, status});
    const phase = (tasks: ReturnType<typeof task>[]) => ({
      id: 'work',
      title: 'Work',
      tasks,
    });
    const prior = phase([
      task('T1', 'Load'),
      task('T2', 'Display'),
      task('T3', 'Approval', 'in_progress'),
    ]);
    const grouped = phase([
      task('T1', 'Load', 'completed', 'T1-T2'),
      task('T3', 'Approval'),
      task('T4', 'Approval', 'blocked'),
    ]);
    const original = normalizePlanUpdatePayload({phases: [prior]})!.phases;
    const invalid = normalizePlanUpdatePayload({phases: [grouped]})!.phases;
    assert.throws(
      () => validatePlanReplacement(original, invalid),
      /one row per task/,
    );
    const shifted = phase([
      ...prior.tasks.slice(0, 2),
      task('T3', 'Display audit'),
      task('T4', 'Approval', 'blocked'),
    ]);
    assert.throws(
      () =>
        validatePlanReplacement(
          original,
          normalizePlanUpdatePayload({phases: [shifted]})!.phases,
        ),
      /Keep T3/,
    );
    for (const [turnId, phases] of [
      ['before', original],
      ['after', invalid],
    ] as const) {
      env.journal.upsertStreamItem({
        sessionId: env.session.id,
        channelId: 'ch-req-room',
        turnId,
        attemptId: 1,
        kind: 'plan_snapshot',
        itemKey: 'plan_snapshot:' + turnId,
        status: 'completed',
        payload: {phases},
      });
    }
    const view = projectSessionPlan(env.store, env.session.id, {
      channelId: 'ch-req-room',
    });
    assert.deepEqual(
      view.phases.flatMap(p => p.tasks.map(t => [t.id, t.status])),
      [
        ['T1', 'completed'],
        ['T2', 'completed'],
        ['T3', 'blocked'],
      ],
    );
    assert.deepEqual(
      env.journal.getLatestPlanSnapshot(env.session.id)?.payload.phases,
      invalid,
    );
  } finally {
    env.cleanup();
  }
});

test('a claimed step needs independent evidence and a changed input revokes dependency access', async () => {
  const env = createTempStore();
  try {
    const workspace = env.workspaceDir;
    const changeId = 'catalog';
    const dir = join(workspace, 'docs', 'changes', changeId);
    mkdirSync(join(dir, 'tasks'), {recursive: true});
    writeFileSync(
      join(dir, 'tasks.md'),
      [
        '## Import',
        '- [x] **T1** Prepare catalog',
        '## Publish',
        '- [x] **T2** Ship catalog',
      ].join('\n'),
    );
    writeFileSync(
      join(dir, 'tasks', 'T1.md'),
      '## Target files\n- ' +
        String.fromCharCode(96) +
        'catalog.tsv' +
        String.fromCharCode(96) +
        '\n## Steps\n1. Check rows\n2. Check fields',
    );
    const source = 'Catalog contains 2 rows';
    writeFileSync(join(dir, 'test.md'), source);
    const table = join(workspace, 'catalog.tsv');
    writeFileSync(table, 'id\tname\n1\tLandscape\n2\tFlowers\n');
    const sessionId = env.session.id;
    const view = () =>
      projectSessionPlan(env.store, sessionId, {journalStore: env.journal});
    const first = view();
    const scope = {sessionId, channelId: first.channelId, workspace, changeId};
    const phases = () => view().phases;
    const steps = first.phases[0]!.tasks.filter(t => t.parentId);
    const check = (taskId: string, rows: number) =>
      verifyPlanNode({
        store: env.store,
        scope,
        taskId,
        reviewer: 'independent',
        readPlan: phases,
        inspect: async () =>
          JSON.stringify({
            pass: true,
            reason: 'Reviewed both records',
            source: {file: 'docs/changes/catalog/test.md', quote: source},
            output: {file: 'catalog.tsv', quote: 'Landscape'},
            checks: [{file: 'catalog.tsv', operation: 'rows', expected: rows}],
          }),
      });
    assert.equal(first.completedCount, 0);
    assert.equal(steps.length, 2);
    await assert.rejects(check(steps[1]!.id, 2), /等待/);
    assert.equal((await check(steps[0]!.id, 3)).ok, false);
    assert.ok(nodeDispatchBlock(phases(), 'T2'));
    assert.equal((await check(steps[0]!.id, 2)).ok, true);
    assert.ok(nodeDispatchBlock(phases(), 'T2'));
    assert.equal((await check(steps[1]!.id, 2)).ok, true);
    assert.equal(nodeDispatchBlock(phases(), 'T2'), undefined);
    writeFileSync(table, 'id\tname\n1\tLandscape\n');
    assert.equal(view().completedCount, 0);
    assert.ok(nodeDispatchBlock(phases(), 'T2'));
  } finally {
    env.cleanup();
  }
});
