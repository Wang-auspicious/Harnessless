import {
  runnableEvidence,
  stageFollowUp,
} from '../../src/main/session/stage-follow-up.ts';
import {runnableAcceptance} from '../../src/main/spec-workflow/change-package-documents.ts';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import {createHash} from 'node:crypto';
import {sha256Canonical} from '../../src/main/core/canonical-json.ts';
import {SpecWorkflowStore} from '../../src/main/spec-workflow/spec-workflow-store.ts';
import {
  batchFollowUp,
  batchReviews,
  deliveryHold,
} from '../../src/main/session/frozen-task-progress.ts';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  frozenReviewArtifacts,
  taskReviewHistory,
  nextNode,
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
  conversationPlanItems,
  mapThreadStatusToPlanStatus,
  normalizePlanUpdatePayload,
  projectSessionPlan,
  handoffProgress,
  validatePlanReplacement,
} from '../../src/main/session/session-plan-projection.ts';
import {buildJournalItemKey} from '../../src/shared/session-journal-types.ts';
import {displayedPlanProgress} from '../../src/shared/session-plan-types.ts';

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

test('appending a phase and reading a legacy snapshot agree on task numbers and identities', () => {
  const spec = {
    id: 'spec',
    title: 'Requirements',
    tasks: [{id: 'spec-0', title: 'Review', status: 'completed'}],
  };
  const build = {
    id: 'build',
    title: 'Implementation',
    tasks: [
      {id: 'build-0', title: 'Prepare', status: 'completed'},
      {
        id: '1.2.1',
        title: 'Task 1.2.1 Print',
        status: 'pending',
        deps: ['build-0'],
      },
    ],
  };
  const initial = normalizePlanUpdatePayload({phases: [spec]})!;
  const append = {mode: 'append_phase', phases: [build]};
  const current = normalizePlanUpdatePayload(append, initial.phases)!;
  assert.deepEqual(
    current.phases.map(p => [p.title, p.tasks.map(t => [t.id, t.code])]),
    [
      ['Phase 1: Requirements', [['spec-0', 'Task 1.1']]],
      [
        'Phase 2: Implementation',
        [
          ['build-0', 'Task 2.1'],
          ['1.2.1', 'Task 1.2.1'],
        ],
      ],
    ],
  );
  assert.deepEqual(current.phases[1]!.tasks[1]!.deps, ['build-0']);
  assert.deepEqual(normalizePlanUpdatePayload(append, current.phases), current);
  const legacy = normalizePlanUpdatePayload({
    phases: [
      spec,
      {
        ...build,
        title: 'Phase 1: Implementation',
        order: 2,
        tasks: [{...build.tasks[0], code: 'Task 1.1'}, build.tasks[1]],
      },
    ],
  });
  assert.deepEqual(legacy, current);
});

test('only the current published draft counts for an idle writer and never completes the planned implementation', () => {
  const env = createTempStore();
  try {
    const {store, session, repo, workspaceDir} = env;
    const view = () => projectSessionPlan(store, session.id);
    const workflowId = 'reqwf-demo';
    const file = 'docs/changes/demo/tasks.md';
    const files = [file];
    const thread = 'task-card-writer';
    const time = new Date().toISOString();
    insertChiefThread(store, {
      id: thread,
      sessionId: session.id,
      repoId: repo.id,
      title: 'Task 1.1.1',
      status: 'ready',
    });
    store.db
      .prepare('UPDATE chief_threads SET scope_json=? WHERE id=?')
      .run(JSON.stringify(files), thread);
    const record = (kind: string, data: object = {}) =>
      store.db
        .prepare(
          'INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES (?,?,?,?)',
        )
        .run(thread, kind, JSON.stringify(data), time);
    assert.equal(view().completedCount, 0);
    record('worker-end', {artifact: {verification: {exitCode: 0}}});
    assert.equal(view().completedCount, 0);
    record('draft-documents-written', {workflowId, files});
    record('checkpoint', {nodeId: 'slice-1'});
    assert.equal(view().percent, 100);
    record('rollback');
    assert.equal(view().completedCount, 0);
    record('draft-documents-written', {workflowId, files});

    mkdirSync(join(workspaceDir, 'docs/changes/demo'), {recursive: true});
    writeFileSync(
      join(workspaceDir, file),
      '## Build\n- [ ] **Task 1.1.1** Implement timer <!-- id:1.1.1 owner:core-builder -->\n',
    );
    new SpecWorkflowStore(store.db);
    const wf = {
      id: workflowId,
      changeId: 'demo',
      workspacePath: workspaceDir,
      createdAt: time,
      status: 'drafting',
      handedOffTaskIds: [],
      generatedFiles: files,
    };
    store.db
      .prepare(
        "INSERT INTO req_spec_workflows(id,change_id,workspace_path,status,record_json,created_at,updated_at) VALUES(?,'demo',?,'drafting',?,?,?)",
      )
      .run(workflowId, workspaceDir, JSON.stringify(wf), time, time);
    utimesSync(join(workspaceDir, file), 1, 1);
    const other = join(workspaceDir, 'docs/changes/other');
    mkdirSync(other, {recursive: true});
    writeFileSync(
      join(other, 'tasks.md'),
      '## Export\n- [x] **Task 1.1.1** Export records <!-- id:1.1.1 -->\n',
    );
    const plan = view();
    assert.equal(plan.changeId, 'demo');
    assert.equal(plan.authoringPhase?.tasks[0]?.code, 'DOC-1');
    assert.equal(plan.phases[0]!.tasks[0]!.title, 'Implement timer');
    assert.equal(plan.source, 'spec_tasks');
    assert.equal(plan.completedCount, 0);
    assert.equal(plan.developmentCount, 0);
    assert.equal(displayedPlanProgress(plan).doneCount, 1);
    record('worker-start');
    store.db
      .prepare("UPDATE chief_threads SET status='running' WHERE id=?")
      .run(thread);
    const retry = view();
    assert.equal(retry.authoringPhase?.tasks[0]?.status, 'in_progress');
    assert.equal(displayedPlanProgress(retry).doneCount, 0);
    record('worker-failed');
    store.db
      .prepare("UPDATE chief_threads SET status='ready' WHERE id=?")
      .run(thread);
    assert.equal(displayedPlanProgress(view()).doneCount, 0);
    const tracked = (turnId: string, changeId: string) =>
      env.journal.upsertStreamItem({
        sessionId: session.id,
        channelId: 'changes',
        turnId,
        attemptId: 1,
        kind: 'plan_snapshot',
        itemKey: 'plan_snapshot:' + turnId,
        status: 'completed',
        payload: {
          changeId,
          items: [{content: 'Review results', status: 'pending'}],
        },
      });
    tracked('second', 'other');
    const fromHistory = () =>
      projectSessionPlan(store, session.id, {channelId: 'changes'});
    assert.equal(fromHistory().changeId, 'other');
    tracked('missing', 'deleted');
    assert.equal(fromHistory().changeId, undefined);
  } finally {
    env.cleanup();
  }
});

test('an unanswered repair decision holds only the matching draft and review round', () => {
  const {store, workspaceDir, session, journal, cleanup} = createTempStore();
  try {
    const channelId = 'ch-' + session.id + '-requirements';
    const dir = join(workspaceDir, 'docs/changes/demo');
    mkdirSync(dir, {recursive: true});
    writeFileSync(
      join(dir, 'tasks.md'),
      '## Build\n- [ ] **Task 1.1.1** Implement timer <!-- id:1.1.1 owner:core-builder -->\n',
    );
    const time = new Date().toISOString();
    const workflow = {
      id: 'reqwf-demo',
      changeId: 'demo',
      workspacePath: workspaceDir,
      createdAt: time,
      status: 'changes_requested',
      handedOffTaskIds: [],
      generatedFiles: ['docs/changes/demo/tasks.md'],
      reviewRounds: [{round: 3, outcome: 'changes_requested'}],
    };
    new SpecWorkflowStore(store.db);
    store.db
      .prepare(
        "INSERT INTO req_spec_workflows(id,change_id,workspace_path,status,record_json,created_at,updated_at) VALUES(?,'demo',?,'changes_requested',?,?,?)",
      )
      .run(workflow.id, workspaceDir, JSON.stringify(workflow), time, time);
    const ask = (workflowId: string, repairRound: number) =>
      journal.upsertStreamItem({
        sessionId: session.id,
        channelId,
        turnId: 'review',
        attemptId: 1,
        kind: 'decision_prompt',
        itemKey: workflowId + '-' + repairRound,
        status: 'pending',
        payload: {
          workflowId,
          repairRound,
          options: [{id: 'repair-once', label: 'Repair'}],
        },
      });
    const read = () =>
      projectSessionPlan(store, session.id, {channelId}).phases;
    ask(workflow.id, 2);
    ask('other', 3);
    const repair = (round: number, channel = channelId) =>
      journal.repairDecision(session.id, channel, workflow.id, round);
    assert.equal(repair(3), undefined);
    const pending = ask(workflow.id, 3);
    assert.equal(repair(3), 'pending');
    const held = read();
    assert.equal(held[0]!.tasks[0]!.acceptance?.state, 'held');
    assert.equal(nextNode(held), undefined);
    assert.equal(
      nextNode(projectSessionPlan(store, session.id).phases),
      undefined,
    );
    assert.ok(nodeDispatchBlock(held, '1.1.1'));
    assert.deepEqual(conversationPlanItems(held, true), []);
    assert.throws(() =>
      journal.resolveDecisionEntry(session.id, pending.entryId, {
        optionId: 'repair-once',
        decidedBy: 'bot',
      }),
    );
    assert.equal(repair(3), 'pending');
    journal.resolveDecisionEntry(session.id, pending.entryId, {
      optionId: 'repair-once',
    });
    assert.equal(repair(3), 'repair-once');
    assert.equal(repair(3, 'other-channel'), undefined);
    assert.equal(repair(4), undefined);
    assert.equal(nextNode(read())?.id, '1.1.1');
  } finally {
    cleanup();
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

test('independent tasks keep an explicit empty dependency set across stage boundaries', () => {
  const env = createTempStore();
  try {
    const dir = join(env.workspaceDir, 'docs', 'changes', 'catalog');
    mkdirSync(dir, {recursive: true});
    writeFileSync(
      join(dir, 'tasks.md'),
      [
        '<!-- stage: P1 | name: Import | gate: inner-loop -->',
        '- [ ] **Task 1.1.1** Import prices <!-- id:1.1.1 deps:- owner:builder -->',
        '<!-- stage: P2 | name: Layout | gate: inner-loop -->',
        '- [ ] **Task 2.1.1** Draw labels <!-- id:2.1.1 deps:- owner:builder -->',
        '<!-- stage: P3 | name: Verify | gate: verification -->',
        '- [ ] **Task 3.1.1** Check prices <!-- id:3.1.1 deps:1.1.1 owner:tester -->',
        '<!-- stage: P4 | name: Archive | gate: verification -->',
        '- [ ] **Task 4.1.1** Archive results <!-- id:4.1.1 owner:tester -->',
      ].join('\n'),
    );
    const plan = projectSessionPlan(env.store, env.session.id, {
      channelId: `ch-${env.session.id}-requirements`,
      journalStore: env.journal,
    });
    const [, labels, prices, archive] = plan.phases.flatMap(p => p.tasks);
    assert.deepEqual(labels?.deps, []);
    assert.equal(labels?.acceptance?.state, 'ready');
    assert.equal(prices?.acceptance?.state, 'waiting');
    assert.match(prices?.acceptance?.reason ?? '', /1\.1\.1/);
    assert.equal(archive?.acceptance?.state, 'waiting');
    const flow = buildOverviewExecutionFlow({
      sessionTitle: 'Catalog',
      liveThreads: [],
      parsedTasksMd: sessionPlanToParsedTasksMd(plan),
      language: 'en',
    });
    const inputs = (target: string) =>
      flow.edges
        .filter(edge => edge.target === target)
        .map(edge => edge.source);
    assert.deepEqual(inputs('md:2.1.1'), []);
    assert.deepEqual(inputs('md:3.1.1'), ['md:1.1.1']);
    assert.deepEqual(inputs('md:4.1.1'), ['cp:stage-3']);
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

test('a frozen handoff isolates task ids and repeated negative worker reports never certify a task', async () => {
  const env = createTempStore();
  try {
    const {workspaceDir, store, session, journal} = env;
    const frozenAt = '2026-01-01T00:00:00.000Z';
    const changeDir = 'docs/changes/a';
    const markdown =
      '- [ ] **Task 1.1.1** Verify output <!-- id:1.1.1 owner:qa -->\n';
    mkdirSync(join(workspaceDir, changeDir), {recursive: true});
    writeFileSync(join(workspaceDir, changeDir, 'tasks.md'), markdown);
    const task = store.suite.createTask({
      sessionId: session.id,
      title: '[1.1.1] Verify output',
      linkedEntityType: 'change_spec',
      linkedEntityId: 'a',
      assigneeName: 'qa',
      context: {
        repoPath: workspaceDir,
        verifyCommand: null,
        proposedPaths: [],
        authorizedPaths: [],
      },
    });
    const workflows = new SpecWorkflowStore(store.db);
    const hash = (text: string) =>
      createHash('sha256').update(text).digest('hex');
    const wf = {
      status: 'handed_off',
      integrity: {ok: true},
      id: 'reqwf-a',
      workspacePath: workspaceDir,
      changeId: 'a',
      handedOffAt: frozenAt,
      taskBindings: [{taskId: task.id, code: '1.1.1', frozenAt}],
      handedOffTaskIds: [task.id],
      freezeManifest: {
        changeDir,
        frozenAt,
        files: [
          ...['prd.md', 'test.md'].map(file => {
            writeFileSync(join(workspaceDir, changeDir, file), file);
            return {relPath: changeDir + '/' + file, sha256: hash(file)};
          }),
          {
            relPath: changeDir + '/tasks.md',
            sha256: createHash('sha256').update(markdown).digest('hex'),
          },
        ],
      },
    };
    store.db
      .prepare(
        "INSERT INTO req_spec_workflows(id,change_id,workspace_path,status,record_json,created_at,updated_at) VALUES('reqwf-a','a',?,'handed_off',?,?,?)",
      )
      .run(workspaceDir, JSON.stringify(wf), frozenAt, frozenAt);
    const readStage = () => runnableAcceptance(workflows.get(wf.id));
    assert.equal(readStage(), undefined);
    const stageDir = join(workspaceDir, 'docs', 'acceptance', 'a');
    mkdirSync(stageDir, {recursive: true});
    writeFileSync(join(stageDir, 'runnable.md'), 'preview');
    writeFileSync(
      join(stageDir, 'stages.json'),
      JSON.stringify({
        schemaVersion: 1,
        stage: 'runnable',
        changeId: 'a',
        frozenAt,
        prdSha256: hash('prd.md'),
        testSha256: hash('test.md'),
        amendmentSha256: hash('preview'),
        backlogTasks: ['1.1.1'],
        acceptanceTasks: ['1.1.1'],
      }),
    );
    const stage = readStage();
    assert.ok(stage);
    const proofRoot = join(workspaceDir, 'build', 'acceptance');
    mkdirSync(join(proofRoot, 'probes'), {recursive: true});
    mkdirSync(join(workspaceDir, 'dist'), {recursive: true});
    const manifest = join(workspaceDir, 'dist', 'manifest.json');
    const ledger = JSON.stringify({
      pending: 1,
      complete: false,
      batches: [{count: 1, members: [17]}],
    });
    const probe = join(proofRoot, 'probes', 'backlog.json');
    writeFileSync(probe, ledger);
    writeFileSync(
      join(proofRoot, 'runnable.json'),
      JSON.stringify({
        stage: 'runnable',
        exitCode: 0,
        policySha256: stage.policyDigest,
        inputSha256: hash('input'),
        candidate: hash('current'),
        manual: 'unverified',
        coverageComplete: false,
        pending: 1,
        probes: {'backlog.json': hash(ledger)},
        suites: {api: {tests: 2, failed: 0, unexpected: 0, skipped: 0}},
      }),
    );
    writeFileSync(manifest, JSON.stringify({version: hash('old')}));
    assert.equal(runnableEvidence(workspaceDir, stage), undefined);
    writeFileSync(manifest, JSON.stringify({version: hash('current')}));
    const proof = runnableEvidence(workspaceDir, stage);
    assert.ok(proof);
    writeFileSync(probe, '{}');
    assert.equal(runnableEvidence(workspaceDir, stage), undefined);
    writeFileSync(join(stageDir, 'runnable.md'), 'replaced');
    assert.equal(readStage(), undefined);
    journal.upsertStreamItem({
      sessionId: session.id,
      channelId: 'ch-req-room',
      turnId: 'old',
      attemptId: 1,
      kind: 'plan_snapshot',
      itemKey: 'old-plan',
      status: 'completed',
      payload: {
        items: [
          {content: 'Task 1.1.1 Draft', status: 'completed'},
          {content: 'Task 2.1.1 Legacy', status: 'pending'},
        ],
      },
    });
    const view = () =>
      projectSessionPlan(store, session.id, {
        journalStore: journal,
        channelId: 'ch-req-room',
      });
    assert.equal(view().totalCount, 1);
    assert.equal(view().previousPlans?.[0]?.totalCount, 2);
    const decision = journal.upsertStreamItem({
      sessionId: session.id,
      channelId: 'ch-req-room',
      turnId: 'new',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: 'd',
      status: 'pending',
      payload: {
        question: 'Sign?',
        options: [
          {id: 'yes', label: 'Sign', requiresSignature: true},
          {id: 'no', label: 'Decline'},
        ],
      },
    });
    assert.throws(
      () =>
        journal.resolveDecisionEntry(session.id, decision.entryId, {
          optionId: 'yes',
          decidedBy: 'user',
        }),
      /署名/,
    );
    const approved = journal.resolveDecisionEntry(
      session.id,
      decision.entryId,
      {optionId: 'yes', decidedBy: 'user', rationale: 'Reviewer A'},
    );
    assert.equal(approved?.payload.reviewerSignature, 'Reviewer A');
    assert.equal(view().completedCount, 0);
    new OrchestrationStore(store.db);
    const db = store.db;
    db.prepare(
      "INSERT INTO orch_runs(id,session_id,objective,coordinator_bot_id,coordinator_handle,status,created_at,updated_at) VALUES('run',?,'test','chief','bot:chief','active',?,?)",
    ).run(session.id, frozenAt, frozenAt);
    db.exec(
      "INSERT INTO orch_chief_batches(post_id,run_id,phase,language) VALUES('post','run','resuming','en')",
    );
    const scoped = 'Task 1.1.1 reqwf-a 仅独立复跑 PROBE-03，不跑全量验收';
    for (const i of [1, 2, 3, 4]) {
      const time = '2026-01-02T00:00:0' + i + '.000Z';
      const result =
        i === 4
          ? 'TASK_RESULT 1.1.1 completed | verify passed 12/12'
          : i === 3
            ? 'STAGE_RESULT runnable 1.1.1 passed | runnable automation passed\nTASK_RESULT 1.1.1 completed | PROBE-03 passed 1/1\n| 指标 | 原基线 | 旧行为 | 修复后 |\n|---|---|---|---|\n| 待处置原段 | 96 | 95 | 98 |'
            : 'CP-3 仍失败，不放行。\nBATCH_PROGRESS 1.1.1 | remaining ' +
              (i === 1 ? '100 -> 98' : '98 -> 96');
      db.prepare(
        "INSERT INTO orch_tasks(id,run_id,title,spec,status,result_json,created_at,completed_at) VALUES(?,'run','Verify',?,'completed',?,?,?)",
      ).run(
        'task' + i,
        i === 3 ? scoped : 'Task 1.1.1 reqwf-a',
        JSON.stringify({body: result}),
        time,
        time,
      );
      db.prepare(
        "INSERT INTO orch_dispatches(id,run_id,task_id,attempt_number,provider_key,assignee_handle,status,created_at,completed_at) VALUES(?,'run',?,1,'codex','bot:qa','completed',?,?)",
      ).run('dispatch' + i, 'task' + i, time, time);
      const plan = view();
      assert.equal(plan.completedCount, 0);
      assert.equal(plan.phases[0]!.tasks[0]!.reportedComplete, i === 4);
      assert.equal(plan.developmentCount, i === 4 ? 1 : 0);
      assert.equal(plan.blockedCount, i === 4 ? 0 : 1);
      const tasks = plan.phases.flatMap(p => p.tasks);
      assert.equal(conversationPlanItems(plan.phases, true).length, 1);
      assert.ok(deliveryHold(plan, tasks));
      if (i === 4) {
        assert.equal(plan.reviewCount, 1);
        assert.deepEqual(plan.missingTaskCards, ['1.1.1']);
        mkdirSync(join(workspaceDir, changeDir, 'tasks'), {recursive: true});
        writeFileSync(
          join(workspaceDir, changeDir, 'tasks', '1.1.1.md'),
          '# Verify output\n## Steps\n1. Compare the output',
        );
        writeFileSync(
          join(workspaceDir, 'checklist.md'),
          'Confirm the exact output',
        );
        writeFileSync(join(workspaceDir, 'result.txt'), 'Expected output');
        assert.ok(deliveryHold(view(), tasks));
        const check = await verifyPlanNode({
          store,
          scope: {
            sessionId: session.id,
            channelId: plan.channelId,
            workspace: workspaceDir,
            changeId: 'a',
          },
          taskId: '1.1.1/step-1',
          reviewer: 'independent',
          artifacts: ['result.txt'],
          readPlan: () => view().phases,
          inspect: async () =>
            JSON.stringify({
              pass: true,
              reason: 'Output matches',
              source: {file: 'checklist.md', lineId: 'S0L1'},
              output: {file: 'result.txt', lineId: 'O0L1'},
            }),
        });
        assert.equal(check.ok, true);
        const complete = view();
        assert.equal(complete.completedCount, 1);
        assert.equal(complete.developmentCount, 1);
        assert.equal(complete.totalCount, 1);
        assert.equal(complete.stepCount, 1);
        assert.equal(deliveryHold(complete, tasks), undefined);
        assert.ok(deliveryHold(complete, tasks, {decision: true}));
        assert.ok(deliveryHold(complete, tasks, {waiting: true}));
        db.prepare(
          'UPDATE v4_engineering_tasks SET linked_entity_id=? WHERE id=?',
        ).run('other', task.id);
        assert.ok(deliveryHold(view(), tasks));
        db.prepare(
          'UPDATE v4_engineering_tasks SET linked_entity_id=? WHERE id=?',
        ).run('a', task.id);
      }
      const batch = batchFollowUp(tasks, 'post');
      assert.equal(
        !!batch?.defer('bot_message', {
          botId: 'qa',
          message: 'Task 1.1.1 reqwf-a',
        }),
        i === 2 || i === 3,
      );
      if (i === 2 || i === 3) {
        assert.equal(
          batch?.defer('bot_message', {botId: 'qa', message: scoped}),
          i === 3,
        );
        assert.equal(
          batch?.defer('bot_message', {
            botId: 'qa',
            message: 'Task 1.1.1 reqwf-a 重跑全量并核对 PROBE-03',
          }),
          true,
        );
        assert.equal(
          batch?.defer('thread_spawn', {
            orchTaskId: tasks[0]!.bindingId,
            goal: '修复剩余的引文边界批次',
          }),
          false,
        );
      }
      if (i === 1 || i === 4) assert.equal(tasks[0]?.batchRecovery, undefined);
      else {
        assert.equal(tasks[0]?.batchRecovery?.remaining, i === 3 ? 98 : 96);
        const next = stageFollowUp(
          db,
          session.id,
          stage,
          proof,
          tasks,
          new Set(['qa']),
        );
        assert.equal(next.work.length, 1);
        assert.equal(next.work[0]?.botId, 'qa');
        assert.equal(next.work[0]?.readOnly, false);
        const trial = batchFollowUp(tasks, 'post', stage);
        assert.equal(trial?.slow.length, 0);
        assert.equal(
          trial?.defer('bot_message', {
            botId: 'qa',
            message: 'Task 1.1.1 reqwf-a verify --all',
          }),
          true,
        );
        assert.equal(
          trial?.defer('bot_message', {
            botId: 'qa',
            message: 'Task 1.1.1 reqwf-a verify --runnable',
          }),
          false,
        );
        const available = new Set([
          'architect-lead',
          'pm-analyst',
          'independent-critic',
        ]);
        const reviews = batchReviews(tasks, available);
        assert.deepEqual(
          reviews.map(r => r.botId),
          ['architect-lead', 'pm-analyst', 'independent-critic'],
        );
        assert.equal(
          batchFollowUp(tasks, 'another')?.defer('bot_message', {
            botId: 'qa',
            message: 'Task 1.1.1 reqwf-a',
          }),
          false,
        );
      }
    }
  } finally {
    env.cleanup();
  }
});

test('a finished T1 task retains independent step receipts across a partial review and retries only missing evidence', async () => {
  const env = createTempStore();
  const {workspaceDir: workspace, store, session} = env;
  try {
    const changeDir = 'docs/changes/timer';
    const dir = join(workspace, changeDir);
    mkdirSync(join(dir, 'tasks'), {recursive: true});
    const markdown = [
      '- [ ] **T1** Clock <!-- id:T1 scope:clock.js verify:node --test tests/clock.test.mjs -->',
      '- [ ] **T2** Display <!-- id:T2 deps:T1 scope:display.js -->',
    ].join('\n');
    writeFileSync(join(dir, 'tasks.md'), markdown);
    writeFileSync(
      join(dir, 'tasks/T1.md'),
      '## Steps\n1. Start\n2. Pause\n3. Reset',
    );
    writeFileSync(join(dir, 'test.md'), 'Clock must start, pause and reset');
    const output = join(workspace, 'clock.js');
    writeFileSync(
      output,
      'function start() {}\nfunction pause() {}\nfunction reset() {}',
    );
    const frozenAt = '2026-01-01T00:00:00.000Z';
    const bindings = ['T1', 'T2'].map(code => ({
      code,
      frozenAt,
      taskId: store.suite.createTask({
        sessionId: session.id,
        title: code,
        linkedEntityType: 'change_spec',
        linkedEntityId: 'timer',
        assigneeName: 'core-builder',
        context: {
          repoPath: workspace,
          verifyCommand: null,
          proposedPaths: [],
          authorizedPaths: [],
        },
      }).id,
    }));
    const beforeHandoff = projectSessionPlan(store, session.id, {
      channelId: 'main',
    });
    const wf = {
      id: 'reqwf-clock',
      status: 'handed_off',
      changeId: 'timer',
      workspacePath: workspace,
      triage: {tier: 'T1'},
      integrity: {ok: true},
      taskBindings: bindings,
      handedOffTaskIds: bindings.map(b => b.taskId),
      freezeManifest: {
        changeDir,
        frozenAt,
        files: [
          {
            relPath: changeDir + '/tasks.md',
            sha256: createHash('sha256').update(markdown).digest('hex'),
          },
        ],
      },
    };
    new SpecWorkflowStore(store.db);
    store.db
      .prepare(
        "INSERT INTO req_spec_workflows(id,change_id,workspace_path,status,record_json,created_at,updated_at) VALUES(?,'timer',?,'handed_off',?,?,?)",
      )
      .run(wf.id, workspace, JSON.stringify(wf), frozenAt, frozenAt);
    const view = () =>
      projectSessionPlan(store, session.id, {channelId: 'main'});
    const readPlan = () => view().phases;
    const progress = () => handoffProgress(view(), wf);
    assert.equal(handoffProgress(beforeHandoff, wf), undefined);
    assert.deepEqual(view().missingTaskCards, ['T2']);
    assert.equal(progress(), undefined);
    writeFileSync(join(dir, 'tasks/T2.md'), '## Steps\n1. Display the clock');
    assert.equal(handoffProgress(view(), {...wf, id: 'other'}), undefined);
    assert.equal(
      handoffProgress(view(), {
        ...wf,
        freezeManifest: {...wf.freezeManifest, frozenAt: 'later'},
      }),
      undefined,
    );
    assert.equal(
      handoffProgress(view(), {
        ...wf,
        taskBindings: [bindings[0]!, bindings[0]!],
      }),
      undefined,
    );
    assert.deepEqual(
      progress()?.bindings.map(t => t.id),
      ['T1', 'T2'],
      JSON.stringify(
        view()
          .phases.flatMap(p => p.tasks)
          .map(t => [t.id, t.workflowId, t.bindingId, t.status]),
      ),
    );
    assert.equal(progress()?.canDispatch, true);
    assert.equal(nextNode(readPlan())?.stepReview, 'awaiting_execution');
    assert.equal(nextNode(readPlan())?.prerequisite?.action, 'dispatch');
    assert.equal(nextNode(readPlan())?.action, 'execute');
    store.db
      .prepare(
        "UPDATE v4_engineering_tasks SET dispatch_status='verified', dispatch_run_id='clock-run', dispatch_run_json=? WHERE id=?",
      )
      .run(
        JSON.stringify({
          id: 'clock-run',
          sessionId: session.id,
          fileScope: ['clock.js'],
          artifact: {verification: {command: 'node --test', exitCode: 0}},
        }),
        bindings[0]!.taskId,
      );
    assert.equal(nextNode(readPlan())?.id, 'T1');
    assert.equal(nextNode(readPlan())?.action, 'execute');
    store.db.exec('SAVEPOINT execution_receipt');
    insertChiefThread(store, {
      id: 'clock-thread',
      repoId: env.repo.id,
      sessionId: session.id,
      title: 'Clock',
      status: 'ready',
    });
    const event = (kind: string, data: unknown) =>
      store.db
        .prepare(
          "INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES('clock-thread',?,?,?)",
        )
        .run(kind, JSON.stringify(data), frozenAt);
    const task = {...bindings[0]!, workflowId: wf.id};
    const checkpoint = {
      ...task,
      candidate: 'c'.repeat(40),
      tree: 'a'.repeat(40),
      revision: env.repo.verifyCommandRevision ?? 0,
      commandHash: createHash('sha256').update('npm test').digest('hex'),
      verification: {command: 'npm test', exitCode: 0},
    };
    event('frozen-task-binding', task);
    event('frozen-integration', checkpoint);
    assert.equal(progress()?.canDispatch, false);
    assert.deepEqual(progress()?.integrated, []);
    assert.equal(nextNode(readPlan())?.prerequisite?.action, 'inspect_thread');
    assert.equal(nextNode(readPlan())?.action, 'execute');
    event('worker-end', {
      workerId: 'clock-builder',
      botId: 'core-builder',
      readOnly: false,
      artifact: {
        commitSha: checkpoint.candidate,
        builderAttestedModel: 'test-builder',
        builderSessionHash: 'e'.repeat(64),
        verification: checkpoint.verification,
      },
    });
    assert.equal(nextNode(readPlan())?.action, 'execute');
    event('frozen-integration', checkpoint);
    assert.equal(nextNode(readPlan())?.action, 'verify');
    assert.equal(progress()?.canDispatch, false);
    assert.deepEqual(
      progress()?.integrated.map(t => t.id),
      ['T1'],
    );
    event('frozen-integration', {
      ...checkpoint,
      taskTest: 'node --test tests/clock.test.mjs',
    });
    const tested = progress();
    assert.equal(tested?.bindings[0]?.acceptance?.state, 'passed');
    assert.deepEqual(
      tested?.integrated.map(t => t.id),
      ['T1'],
    );
    assert.equal(tested?.canDispatch, true);
    event('frozen-integration', {...checkpoint, candidate: 'd'.repeat(40)});
    assert.deepEqual(progress()?.integrated, []);
    assert.equal(nextNode(readPlan())?.action, 'execute');
    const record = {...checkpoint, fingerprint: 'freeze', origin: 'init'};
    const integrated = (base: string, commit: string) =>
      Number(
        event('frozen-integration', {
          ...record,
          base,
          commit,
          systemRepair: {evidenceId: 'qa-1'},
        }).lastInsertRowid,
      );
    integrated('init', 'task-first');
    event('repair-base', {
      from: 'task-first',
      commit: 'peer',
      evidence: 'qa-1',
    });
    integrated('peer', 'task-repair');
    const last = integrated('task-repair', 'task-second');
    assert.deepEqual(taskReviewHistory(store, last), {
      base: 'init',
      firstTree: checkpoint.tree,
      gaps: [{from: 'task-first', to: 'peer'}],
    });
    event('repair-base', {
      from: 'task-second',
      commit: 'unrelated',
      evidence: 'qa-other',
    });
    assert.equal(
      taskReviewHistory(store, integrated('unrelated', 'foreign'))?.base,
      'unrelated',
    );
    store.db.exec('ROLLBACK TO execution_receipt; RELEASE execution_receipt');
    store.db.exec('SAVEPOINT local_receipt');
    const id = 'local-check-clock';
    insertChiefThread(store, {
      id,
      repoId: env.repo.id,
      sessionId: session.id,
      title: 'Local verification',
      status: 'ready',
    });
    store.db
      .prepare(
        "UPDATE chief_threads SET mode='local_verification', bot_id='local-operator' WHERE id=?",
      )
      .run(id);
    const append = store.db.prepare(
      'INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES (?,?,?,?)',
    );
    append.run(id, 'frozen-task-binding', JSON.stringify(task), frozenAt);
    const local = {
      ...checkpoint,
      commit: checkpoint.candidate,
      taskTest: 'node --test clock.test.js',
      localCheck: {id, command: 'node --test clock.test.js'},
    };
    const raw = JSON.stringify(local);
    append.run(id, 'frozen-integration', raw, frozenAt);
    assert.equal(nextNode(readPlan())?.action, 'execute');
    store.setMeta(
      'local-checkpoint:' + id,
      sha256Canonical([session.id, env.repo.id, id, raw]),
    );
    assert.equal(nextNode(readPlan())?.action, 'verify');
    assert.equal(view().completedCount, 0);
    append.run(
      id,
      'frozen-integration',
      JSON.stringify({...local, tree: 'b'.repeat(40)}),
      frozenAt,
    );
    assert.equal(nextNode(readPlan())?.action, 'execute');
    store.db.exec('ROLLBACK TO local_receipt; RELEASE local_receipt');
    const scope = {
      workspace,
      sessionId: session.id,
      channelId: view().channelId,
      changeId: 'timer',
    };
    const check = (inspect: (packet: string) => Promise<string>) =>
      verifyPlanNode({
        store,
        scope,
        readPlan,
        taskId: 'T1',
        reviewer: 'independent',
        inspect,
      });
    const evidence = (n: number) => ({
      taskId: 'T1/step-' + n,
      pass: true,
      reason: 'Checked function',
      source: {file: changeDir + '/test.md', lineId: 'S0L1'},
      output: {file: 'clock.js', lineId: 'O0L' + n},
    });
    await assert.rejects(
      check(async () => JSON.stringify({results: [evidence(1), evidence(1)]})),
      /重复/,
    );
    const first = await check(async packet => {
      assert.deepEqual(
        JSON.parse(packet).steps.map((s: {taskId: string}) => s.taskId),
        ['T1/step-1', 'T1/step-2', 'T1/step-3'],
      );
      return JSON.stringify({
        results: [
          evidence(3),
          evidence(1),
          {...evidence(2), output: {file: 'clock.js', lineId: 'O0L42'}},
        ],
      });
    });
    assert.equal(first.ok, false);
    const leaves = () =>
      readPlan()
        .flatMap(p => p.tasks)
        .filter(t => t.parentId === 'T1');
    assert.deepEqual(
      leaves().map(t => t.acceptance?.state),
      ['passed', 'failed', 'passed'],
    );
    assert.ok(nodeDispatchBlock(readPlan(), 'T2'));
    const retry = await check(async packet => {
      assert.deepEqual(JSON.parse(packet).steps, [
        {taskId: 'T1/step-2', title: 'Pause'},
      ]);
      return JSON.stringify({results: [evidence(2)]});
    });
    assert.equal(retry.ok, true);
    assert.equal(nodeDispatchBlock(readPlan(), 'T2'), undefined);
    assert.equal(view().completedCount, 1);
    assert.equal(
      (await check(async () => assert.fail('valid receipts already exist'))).ok,
      true,
    );
    writeFileSync(output, 'function start() { return 0; }');
    assert.ok(nodeDispatchBlock(readPlan(), 'T2'));
    await assert.rejects(
      check(async () => {
        writeFileSync(output, 'function start() { return 1; }');
        return JSON.stringify({results: [evidence(1)]});
      }),
      /发生变化/,
    );
    assert.equal(
      store.db.prepare('SELECT count(*) n FROM session_node_checks').get()?.n,
      4,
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
    assert.equal(nextNode(first.phases)?.action, 'inspect');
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
    const requestIndependentReview = () =>
      verifyPlanNode({
        store: env.store,
        scope,
        taskId: steps[0]!.id,
        reviewer: 'independent',
        readPlan: phases,
        independently: async () => [],
      });
    await assert.rejects(requestIndependentReview(), /未绑定/);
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

test('a frozen node never borrows another task’s delivery evidence', () => {
  const own = ['src/clock.mjs', 'tests/clock.test.mjs'];
  const prior = ['src/duration.mjs', 'tests/duration.test.mjs'];
  const task = {
    id: 'T2',
    code: 'T2',
    title: 'Clock',
    phaseId: 'p',
    phaseTitle: 'Phase',
    status: 'completed',
    updatedAt: '2026-12-20T01:15:00Z',
    workflowId: 'wf',
    bindingId: 't2',
    linkedThreadId: 'clock',
    fileScope: own,
    stepReview: 'batch',
    integratedTree: 'a'.repeat(40),
  } as const;
  const sibling = {
    ...task,
    id: 'T1',
    code: 'T1',
    title: 'Duration',
    bindingId: 't1',
    linkedThreadId: 'duration',
    fileScope: prior,
    integratedTree: 'b'.repeat(40),
    acceptance: {state: 'passed' as const, reason: 'Signed'},
  };
  const inventory = [...own, ...prior];
  const declared = ['src/clock.mjs'];
  assert.deepEqual(
    frozenReviewArtifacts(task, [task, sibling], declared, inventory),
    own,
  );
  for (const other of [
    {...sibling, workflowId: 'foreign'},
    {...sibling, bindingId: task.bindingId},
    {...sibling, integratedTree: undefined},
    {...sibling, acceptance: {state: 'review' as const, reason: 'Incomplete'}},
    {...sibling, parentId: 'T1'},
  ])
    assert.throws(
      () => frozenReviewArtifacts(task, [task, other], declared, inventory),
      /NODE_ARTIFACT_SCOPE/,
    );
  for (const paths of [
    prior,
    [...own, '../src/duration.mjs'],
    [...own, 'src/unknown.mjs'],
    [own[1]!, ...prior],
  ])
    assert.throws(
      () => frozenReviewArtifacts(task, [task, sibling], declared, paths),
      /NODE_ARTIFACT_SCOPE/,
    );
});
