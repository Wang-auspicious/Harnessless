import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {build as esbuild} from 'esbuild';
import {listUnifiedThreads} from '../../src/main/bots/thread-projection.ts';
import {
  buildBotControlView,
  buildBotSidebarSummary,
} from '../../src/main/daemon/bot-workspace-routes.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {initChiefThreadSchema} from '../../src/main/persistence/chief-thread-schema.ts';
import {
  archiveSupersededFailedThreads,
  findSupersededFailedThreads,
} from '../../src/main/session/superseded-thread-cleanup.ts';
import {SpecWorkflowStore} from '../../src/main/spec-workflow/spec-workflow-store.ts';
import {
  buildSidebarProjectTree,
  type SidebarWorkerNode,
} from '../../src/renderer/src/components/v4/sidebarProjectTree.ts';
import type {
  MasterSession,
  UnifiedThreadProjection,
} from '../../src/renderer/src/api/v4-types.ts';
import type {BotSidebarBotSummary} from '../../src/shared/bot-group.ts';
import type {RequirementSpecWorkflow} from '../../src/shared/spec-workflow.ts';

function makeMinimalDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE repositories (
      id TEXT PRIMARY KEY,
      local_path TEXT NOT NULL
    );
    CREATE TABLE v4_master_sessions (
      id TEXT PRIMARY KEY,
      workspace_path TEXT NOT NULL
    );
    CREATE TABLE v4_engineering_tasks (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      linked_entity_type TEXT,
      linked_entity_id TEXT
    );
  `);
  initChiefThreadSchema(db);
  new SpecWorkflowStore(db);
  return db;
}

function insertFrozenWorkflow(
  db: DatabaseSync,
  input: {
    readonly id: string;
    readonly changeId: string;
    readonly workspacePath: string;
    readonly repoId?: string;
    readonly sessionId?: string;
    readonly reviewGroupId?: string | null;
    readonly frozenAt: string | null;
    readonly integrityOk: boolean;
  },
): void {
  const record = {
    id: input.id,
    changeId: input.changeId,
    workspacePath: input.workspacePath,
    projectName: 'DemoProj',
    rawRequest: 'Implement feature',
    repoId: input.repoId,
    userInput: input.sessionId
      ? {
          sessionId: input.sessionId,
          channelId: 'main',
          versions: [],
          digest: 'digest-1',
        }
      : undefined,
    modules: [],
    status: input.frozenAt ? 'frozen' : 'drafting',
    grounding: {} as RequirementSpecWorkflow['grounding'],
    requirements: [],
    runtimeEnvSetup: '',
    nonGoals: [],
    openQuestions: [],
    humanConfirmed: Boolean(input.frozenAt),
    reviewGroupId: input.reviewGroupId ?? null,
    reviewRounds: [],
    critiqueFindings: [],
    generatedFiles: [`docs/changes/${input.changeId}/tasks.md`],
    consistencyReport: null,
    freezeManifest: input.frozenAt
      ? {
          frozenAt: input.frozenAt,
          changeDir: `docs/changes/${input.changeId}`,
          reviewRound: 1,
          consistencySummary: 'ok',
          files: [],
        }
      : null,
    integrity: input.frozenAt
      ? {
          ok: input.integrityOk,
          status: input.integrityOk ? 'intact' : 'drifted',
          checkedAt: input.frozenAt,
          missingFiles: [],
          modifiedFiles: [],
          consistencyOk: input.integrityOk,
          summary: input.integrityOk ? 'intact' : 'drifted',
        }
      : null,
    handedOffTaskIds: [],
    createdAt: '2026-12-20T08:00:00.000Z',
    updatedAt: input.frozenAt ?? '2026-12-20T08:30:00.000Z',
  };
  db.prepare(
    `INSERT INTO req_spec_workflows
      (id, change_id, workspace_path, status, review_group_id, record_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.changeId,
    input.workspacePath,
    record.status,
    record.reviewGroupId,
    JSON.stringify(record),
    record.createdAt,
    record.updatedAt,
  );
}

function insertChiefThread(
  db: DatabaseSync,
  row: {
    readonly id: string;
    readonly sessionId: string;
    readonly repoId: string;
    readonly sourceSessionId?: string;
    readonly sourcePostId?: string;
    readonly botId: string;
    readonly title: string;
    readonly mode?: string;
    readonly status: string;
    readonly scope?: readonly string[];
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly orcaTaskId?: string | null;
  },
): void {
  db.prepare(
    `INSERT INTO chief_threads
      (id, session_id, repo_id, source_session_id, source_post_id, bot_id, title, goal, mode, status, scope_json, created_at, updated_at, orca_task_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.sessionId,
    row.repoId,
    row.sourceSessionId ?? row.sessionId,
    row.sourcePostId ?? '',
    row.botId,
    row.title,
    row.title,
    row.mode ?? 'edit',
    row.status,
    JSON.stringify(row.scope ?? []),
    row.createdAt,
    row.updatedAt,
    row.orcaTaskId ?? null,
  );
}

function insertThreadEvent(
  db: DatabaseSync,
  threadId: string,
  kind: string,
  data: Record<string, unknown>,
  createdAt: string,
): void {
  db.prepare(
    'INSERT INTO chief_thread_events (thread_id, kind, data_json, created_at) VALUES (?, ?, ?, ?)',
  ).run(threadId, kind, JSON.stringify(data), createdAt);
}

test('archiveSupersededFailedThreads archives pre-freeze failed drafts while protecting active post-freeze failed tasks and drifted workflows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-superseded-freeze-'));
  const dbPath = join(dir, 'state.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE repositories (id TEXT PRIMARY KEY, local_path TEXT NOT NULL);
      CREATE TABLE v4_master_sessions (id TEXT PRIMARY KEY, workspace_path TEXT NOT NULL);
      CREATE TABLE v4_engineering_tasks (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, linked_entity_type TEXT, linked_entity_id TEXT);
    `);
    initChiefThreadSchema(db);
    new SpecWorkflowStore(db);

    const wsFrozen = join(dir, 'project-frozen');
    const wsDrifted = join(dir, 'project-drifted');
    db.prepare('INSERT INTO repositories (id, local_path) VALUES (?, ?)').run(
      'repo-frozen',
      wsFrozen,
    );
    db.prepare('INSERT INTO repositories (id, local_path) VALUES (?, ?)').run(
      'repo-drifted',
      wsDrifted,
    );
    db.prepare(
      'INSERT INTO v4_master_sessions (id, workspace_path) VALUES (?, ?)',
    ).run('sess-frozen', wsFrozen);
    db.prepare(
      'INSERT INTO v4_master_sessions (id, workspace_path) VALUES (?, ?)',
    ).run('sess-drifted', wsDrifted);

    const frozenAt = '2026-12-20T10:00:00.000Z';
    insertFrozenWorkflow(db, {
      id: 'wf-frozen',
      changeId: 'chg-main',
      workspacePath: wsFrozen,
      repoId: 'repo-frozen',
      sessionId: 'sess-frozen',
      frozenAt,
      integrityOk: true,
    });
    insertFrozenWorkflow(db, {
      id: 'wf-drifted',
      changeId: 'chg-drift',
      workspacePath: wsDrifted,
      repoId: 'repo-drifted',
      sessionId: 'sess-drifted',
      frozenAt,
      integrityOk: false,
    });

    // Pre-freeze failed draft (should be archived)
    insertChiefThread(db, {
      id: 'th-old-draft',
      sessionId: 'sess-frozen',
      repoId: 'repo-frozen',
      botId: 'pm-analyst',
      title: 'Draft requirements spec',
      mode: 'delegated',
      status: 'failed',
      scope: ['docs/changes/chg-main/proposal.md'],
      createdAt: '2026-12-20T09:10:00.000Z',
      updatedAt: '2026-12-20T09:20:00.000Z',
    });

    // Post-freeze real blocking failed task Task 1.4.8 (must NOT be archived)
    insertChiefThread(db, {
      id: 'th-task-1-4-8',
      sessionId: 'sess-frozen',
      repoId: 'repo-frozen',
      botId: 'core-builder',
      title: 'Task 1.4.8: Implement brush shader',
      status: 'failed',
      scope: ['src/render/brush.ts'],
      createdAt: '2026-12-20T11:00:00.000Z',
      updatedAt: '2026-12-20T11:15:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-task-1-4-8',
      'frozen-task-binding',
      {
        workflowId: 'wf-frozen',
        frozenAt,
        taskId: 'task-1-4-8',
        code: '1.4.8',
      },
      '2026-12-20T11:00:00.000Z',
    );

    // Different post-freeze task sharing the same scope path succeeded later:
    // must NOT falsely archive Task 1.4.8 because task identities differ.
    insertChiefThread(db, {
      id: 'th-task-1-4-9',
      sessionId: 'sess-frozen',
      repoId: 'repo-frozen',
      botId: 'core-builder',
      title: 'Task 1.4.9: Add brush preset loader',
      status: 'ready',
      scope: ['src/render/brush.ts'],
      createdAt: '2026-12-20T11:30:00.000Z',
      updatedAt: '2026-12-20T11:45:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-task-1-4-9',
      'frozen-task-binding',
      {
        workflowId: 'wf-frozen',
        frozenAt,
        taskId: 'task-1-4-9',
        code: '1.4.9',
      },
      '2026-12-20T11:30:00.000Z',
    );

    // Failed draft in a drifted workflow (integrity.ok === false): must NOT be archived.
    insertChiefThread(db, {
      id: 'th-drifted-draft',
      sessionId: 'sess-drifted',
      repoId: 'repo-drifted',
      botId: 'pm-analyst',
      title: 'Drifted spec draft',
      status: 'failed',
      scope: ['docs/changes/chg-drift/design.md'],
      createdAt: '2026-12-20T09:00:00.000Z',
      updatedAt: '2026-12-20T09:10:00.000Z',
    });

    // Verify read-only DB handle degrades cleanly without throwing.
    const roDb = new DatabaseSync(dbPath, {readOnly: true});
    try {
      const roResult = archiveSupersededFailedThreads(roDb);
      assert.equal(roResult.persisted, false);
      assert.deepEqual(roResult.archivedThreadIds, []);
      assert.deepEqual(
        roResult.matches.map(m => ({id: m.threadId, reason: m.reason})),
        [{id: 'th-old-draft', reason: 'pre_freeze_spec_draft'}],
      );
    } finally {
      roDb.close();
    }

    const first = archiveSupersededFailedThreads(db);
    assert.equal(first.persisted, true);
    assert.deepEqual(first.archivedThreadIds, ['th-old-draft']);
    assert.equal(first.matches[0]?.reason, 'pre_freeze_spec_draft');

    const metaRows = (
      db
        .prepare('SELECT thread_id, archived, unread FROM v4_thread_user_meta')
        .all() as Array<{thread_id: string; archived: number; unread: number}>
    ).map(r => ({...r}));
    assert.deepEqual(metaRows, [
      {thread_id: 'th-old-draft', archived: 1, unread: 0},
    ]);

    // Second run is strictly idempotent.
    const second = archiveSupersededFailedThreads(db);
    assert.deepEqual(second.archivedThreadIds, []);
    assert.deepEqual(second.matches, []);
  } finally {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('findSupersededFailedThreads matches same task binding, same scope, and same spec phase while preserving newer failures', () => {
  const db = makeMinimalDb();
  try {
    db.prepare('INSERT INTO repositories (id, local_path) VALUES (?, ?)').run(
      'repo-1',
      '/tmp/repo-1',
    );
    db.prepare(
      'INSERT INTO v4_master_sessions (id, workspace_path) VALUES (?, ?)',
    ).run('sess-1', '/tmp/repo-1');

    // 1. Same frozen-task-binding superseded by integrated retry
    insertChiefThread(db, {
      id: 'th-task-old-fail',
      sessionId: 'sess-1',
      repoId: 'repo-1',
      botId: 'core-builder',
      title: 'Task 1.2.1 attempt 1',
      status: 'failed',
      scope: ['src/core/engine.ts'],
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-20T10:10:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-task-old-fail',
      'frozen-task-binding',
      {
        workflowId: 'wf-1',
        frozenAt: '2026-12-20T09:00:00.000Z',
        taskId: 'task-1-2-1',
        code: '1.2.1',
      },
      '2026-12-20T10:00:00.000Z',
    );
    insertChiefThread(db, {
      id: 'th-task-integrated',
      sessionId: 'sess-1',
      repoId: 'repo-1',
      botId: 'core-builder',
      title: 'Task 1.2.1 attempt 2',
      status: 'ready',
      scope: ['src/core/engine.ts', 'tests/engine.test.ts'],
      createdAt: '2026-12-20T10:15:00.000Z',
      updatedAt: '2026-12-20T10:25:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-task-integrated',
      'frozen-integration',
      {
        workflowId: 'wf-1',
        frozenAt: '2026-12-20T09:00:00.000Z',
        taskId: 'task-1-2-1',
        code: '1.2.1',
      },
      '2026-12-20T10:26:00.000Z',
    );

    // 2. Same scope_json superseded by newer completed thread
    insertChiefThread(db, {
      id: 'th-scope-old-fail',
      sessionId: 'sess-1',
      repoId: 'repo-1',
      botId: 'core-builder',
      title: 'Fix renderer layout',
      status: 'interrupted',
      scope: ['./src\\ui\\panel.ts'],
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-20T10:05:00.000Z',
    });
    insertChiefThread(db, {
      id: 'th-scope-succeeded',
      sessionId: 'sess-1',
      repoId: 'repo-1',
      botId: 'core-builder',
      title: 'Fix renderer layout retry',
      status: 'completed',
      scope: ['src/ui/panel.ts'],
      createdAt: '2026-12-20T10:10:00.000Z',
      updatedAt: '2026-12-20T10:20:00.000Z',
    });

    // 3. Reverse chronological order: older success followed by newer failure must NOT archive the new failure
    insertChiefThread(db, {
      id: 'th-older-ok',
      sessionId: 'sess-1',
      repoId: 'repo-1',
      botId: 'core-builder',
      title: 'Audio mixer v1',
      status: 'ready',
      scope: ['src/audio/mixer.ts'],
      createdAt: '2026-12-20T09:00:00.000Z',
      updatedAt: '2026-12-20T09:30:00.000Z',
    });
    insertChiefThread(db, {
      id: 'th-newer-fail',
      sessionId: 'sess-1',
      repoId: 'repo-1',
      botId: 'core-builder',
      title: 'Audio mixer v2',
      status: 'failed',
      scope: ['src/audio/mixer.ts'],
      createdAt: '2026-12-20T11:00:00.000Z',
      updatedAt: '2026-12-20T11:10:00.000Z',
    });

    // 4. Same spec document phase superseded by newer draft-documents-written thread
    insertChiefThread(db, {
      id: 'th-spec-old-fail',
      sessionId: 'sess-1',
      repoId: 'repo-1',
      botId: 'architect-lead',
      title: 'Write design doc',
      status: 'failed',
      scope: ['docs/changes/chg-alpha/design.md'],
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-20T10:04:00.000Z',
    });
    insertChiefThread(db, {
      id: 'th-spec-new-ok',
      sessionId: 'sess-1',
      repoId: 'repo-1',
      botId: 'architect-lead',
      title: 'Finalize change docs',
      status: 'ready',
      scope: [
        'docs/changes/chg-alpha/proposal.md',
        'docs/changes/chg-alpha/design.md',
        'docs/changes/chg-alpha/tasks.md',
      ],
      createdAt: '2026-12-20T10:08:00.000Z',
      updatedAt: '2026-12-20T10:15:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-spec-new-ok',
      'draft-documents-written',
      {
        changeId: 'chg-alpha',
        files: ['docs/changes/chg-alpha/design.md'],
      },
      '2026-12-20T10:15:00.000Z',
    );

    const matches = findSupersededFailedThreads(db);
    const byId = new Map(matches.map(m => [m.threadId, m.reason]));
    assert.equal(byId.get('th-task-old-fail'), 'superseded_by_task_binding');
    assert.equal(byId.get('th-scope-old-fail'), 'superseded_by_scope');
    assert.equal(byId.get('th-spec-old-fail'), 'superseded_by_spec_phase');
    assert.equal(byId.has('th-newer-fail'), false);
    assert.equal(matches.length, 3);
  } finally {
    db.close();
  }
});

test('buildBotSidebarSummary fixes bot thread ownership, clears superseded QA/PM red dots, keeps real failed tasks, and omits completed history rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-sidebar-summary-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    const {master} = runtime;
    const store = master.getStore();
    const db = store.db;
    const repoPath = join(root, 'demo-app');
    mkdirSync(repoPath, {recursive: true});
    const {session: createdSession} = await master.onboardFolder({
      folderPath: repoPath,
    });
    const sessionId = createdSession.id;
    const repoId = createdSession.repoId;
    const frozenAt = '2026-12-20T10:00:00.000Z';

    // Create review group and frozen workflow
    const reviewGroup = master.botGroups.createGroup({
      name: 'Spec Review Group',
      memberBotIds: ['pm-analyst', 'qa-visual-verifier', 'architect-lead'],
      replyMode: 'mentions_only',
      projectPath: repoPath,
    });
    insertFrozenWorkflow(db, {
      id: 'wf-demo',
      changeId: 'chg-demo',
      workspacePath: repoPath,
      repoId,
      sessionId,
      reviewGroupId: reviewGroup.id,
      frozenAt,
      integrityOk: true,
    });

    // QA had a pre-freeze failed turn in review group AND an older failed home turn,
    // followed by a newer successful QA thread -> QA must NOT stay permanently red.
    const qaHome = master.botGroups.openHome('qa-visual-verifier', repoPath);
    db.prepare(
      `INSERT INTO bot_group_messages
        (id, group_id, thread_id, root_request_id, root_sequence, record_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'msg-qa-review-old',
      reviewGroup.id,
      'main',
      'msg-qa-review-old',
      1,
      JSON.stringify({
        author: {kind: 'owner', name: 'Owner'},
        text: 'Review spec round 1',
        turns: [
          {
            operationId: 'op-qa-review-1',
            botId: 'qa-visual-verifier',
            botName: 'QA',
            avatar: null,
            avatarColor: null,
            avatarOutfit: null,
            modelLabel: 'test',
            sessionId: 'sess-qa-review',
            status: 'failed',
            reply: null,
            error: 'timeout',
            completedAt: '2026-12-20T09:15:00.000Z',
          },
        ],
      }),
      '2026-12-20T09:10:00.000Z',
    );
    db.prepare(
      `INSERT INTO bot_group_messages
        (id, group_id, thread_id, root_request_id, root_sequence, record_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'msg-qa-home-old',
      qaHome.id,
      '',
      'msg-qa-home-old',
      2,
      JSON.stringify({
        author: {kind: 'owner', name: 'Owner'},
        text: 'Check build',
        turns: [
          {
            operationId: 'op-qa-home-1',
            botId: 'qa-visual-verifier',
            botName: 'QA',
            avatar: null,
            avatarColor: null,
            avatarOutfit: null,
            modelLabel: 'test',
            sessionId: 'sess-qa-home',
            status: 'failed',
            reply: null,
            error: 'transient failure',
            completedAt: '2026-12-20T10:30:00.000Z',
          },
        ],
      }),
      '2026-12-20T10:25:00.000Z',
    );

    // PM had a retried message in home (first turn failed, second turn completed) -> must NOT stay red.
    const pmHome = master.botGroups.openHome('pm-analyst', repoPath);
    db.prepare(
      `INSERT INTO bot_group_messages
        (id, group_id, thread_id, root_request_id, root_sequence, record_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'msg-pm-home-retried',
      pmHome.id,
      'main',
      'msg-pm-home-retried',
      3,
      JSON.stringify({
        author: {kind: 'owner', name: 'Owner'},
        text: 'Summarize requirements',
        turns: [
          {
            operationId: 'op-pm-1',
            botId: 'pm-analyst',
            botName: 'PM',
            avatar: null,
            avatarColor: null,
            avatarOutfit: null,
            modelLabel: 'test',
            sessionId: 'sess-pm-home',
            status: 'failed',
            reply: null,
            error: 'first attempt failed',
            completedAt: '2026-12-20T10:10:00.000Z',
          },
          {
            operationId: 'op-pm-2',
            botId: 'pm-analyst',
            botName: 'PM',
            avatar: null,
            avatarColor: null,
            avatarOutfit: null,
            modelLabel: 'test',
            sessionId: 'sess-pm-home',
            status: 'completed',
            reply: 'Requirements finalized.',
            completedAt: '2026-12-20T10:12:00.000Z',
          },
        ],
      }),
      '2026-12-20T10:09:00.000Z',
    );

    // Threads under workspace session:
    // 1) Pre-freeze failed PM draft -> auto-archived
    insertChiefThread(db, {
      id: 'th-pm-pre-freeze-fail',
      sessionId,
      repoId,
      botId: 'pm-analyst',
      title: 'Old spec draft',
      status: 'failed',
      scope: ['docs/changes/chg-demo/proposal.md'],
      createdAt: '2026-12-20T09:00:00.000Z',
      updatedAt: '2026-12-20T09:05:00.000Z',
    });
    // 2) QA newer completed verification thread (supersedes old QA home failure timestamp)
    insertChiefThread(db, {
      id: 'th-qa-completed',
      sessionId,
      repoId,
      botId: 'qa-visual-verifier',
      title: 'Verify homepage screenshot',
      status: 'ready',
      scope: ['tests/visual/home.spec.ts'],
      createdAt: '2026-12-20T11:00:00.000Z',
      updatedAt: '2026-12-20T11:10:00.000Z',
    });
    // 3) core-builder running thread
    insertChiefThread(db, {
      id: 'th-builder-running',
      sessionId,
      repoId,
      botId: 'core-builder',
      title: 'Task 1.4.7: Build canvas layer',
      status: 'running',
      scope: ['src/canvas/layer.ts'],
      createdAt: '2026-12-20T11:20:00.000Z',
      updatedAt: new Date().toISOString(),
    });
    // 4) core-builder post-freeze real blocking failed task Task 1.4.8
    insertChiefThread(db, {
      id: 'th-builder-task-1-4-8',
      sessionId,
      repoId,
      botId: 'core-builder',
      title: 'Task 1.4.8: Ink bleed shader',
      status: 'failed',
      scope: ['src/canvas/ink.ts'],
      createdAt: '2026-12-20T11:05:00.000Z',
      updatedAt: '2026-12-20T11:15:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-builder-task-1-4-8',
      'frozen-task-binding',
      {
        workflowId: 'wf-demo',
        frozenAt,
        taskId: 'task-1-4-8',
        code: '1.4.8',
      },
      '2026-12-20T11:05:00.000Z',
    );
    // 5) chief-supervisor completed history thread (must NOT clutter sidebar finishedWorkers)
    insertChiefThread(db, {
      id: 'th-chief-done',
      sessionId,
      repoId,
      botId: 'chief-supervisor',
      title: 'Kickoff planning summary',
      status: 'done',
      scope: [],
      createdAt: '2026-12-20T10:40:00.000Z',
      updatedAt: '2026-12-20T10:45:00.000Z',
    });
    // 6) chief-supervisor active running thread
    insertChiefThread(db, {
      id: 'th-chief-running',
      sessionId,
      repoId,
      botId: 'chief-supervisor',
      title: 'Coordinate release check',
      status: 'running',
      scope: [],
      createdAt: '2026-12-20T11:30:00.000Z',
      updatedAt: new Date().toISOString(),
    });

    const summary = buildBotSidebarSummary(master);
    const byId = new Map(summary.bots.map(b => [b.botId, b]));

    const chief = byId.get('chief-supervisor');
    const builder = byId.get('core-builder');
    const qa = byId.get('qa-visual-verifier');
    const pm = byId.get('pm-analyst');
    assert.ok(chief && builder && qa && pm);

    // Ownership: core-builder & qa threads are no longer misattributed to chief-supervisor
    assert.deepEqual(
      chief.runningWorkers.map(w => w.threadId),
      ['th-chief-running'],
    );
    assert.deepEqual(chief.finishedWorkers, []);
    assert.equal(chief.hasFailed, false);

    assert.deepEqual(
      builder.runningWorkers.map(w => w.threadId),
      ['th-builder-running'],
    );
    assert.deepEqual(
      builder.finishedWorkers.map(w => w.threadId),
      ['th-builder-task-1-4-8'],
    );
    assert.equal(builder.hasFailed, true);

    // QA and PM permanent red dots are cleared, and completed history threads do not crowd sidebar
    assert.equal(qa.hasFailed, false);
    assert.deepEqual(qa.runningWorkers, []);
    assert.deepEqual(qa.finishedWorkers, []);

    assert.equal(pm.hasFailed, false);
    assert.deepEqual(pm.runningWorkers, []);
    assert.deepEqual(pm.finishedWorkers, []);

    // Review group pre-freeze failure is also cleared
    const reviewSummary = summary.groups.find(
      g => g.groupId === reviewGroup.id,
    );
    assert.ok(reviewSummary);
    assert.equal(reviewSummary.hasFailed, false);

    // Unified threads projection reflects persisted archive state
    const unified = listUnifiedThreads(store, master, sessionId);
    const unifiedById = new Map(unified.map(th => [th.threadId, th]));
    assert.equal(unifiedById.get('th-pm-pre-freeze-fail')?.archived, true);
    assert.equal(unifiedById.get('th-builder-task-1-4-8')?.archived, false);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('SidebarBotsSection hides settled history rings and keeps specialist bot workers collapsed by default; StudioSidebar unlocks forcedExpanded for historical failures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-sidebar-ui-bundle-'));
  const outfile = join(dir, 'bundle.cjs');
  try {
    await esbuild({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import {createElement} from 'react';
          import {renderToStaticMarkup} from 'react-dom/server';
          import {
            SidebarBotsSection,
            selectSidebarBotVisibleWorkers,
          } from './src/renderer/src/components/v4/bots/SidebarBotsSection.tsx';
          import {hasForceExpandSidebarWorker} from './src/renderer/src/components/v4/StudioSidebar.tsx';

          export {
            selectSidebarBotVisibleWorkers,
            hasForceExpandSidebarWorker,
          };
          export const renderBotsSection = props =>
            renderToStaticMarkup(createElement(SidebarBotsSection, props));
        `,
      },
      outfile,
      platform: 'node',
      format: 'cjs',
      bundle: true,
      jsx: 'automatic',
      loader: {'.css': 'empty', '.svg': 'dataurl'},
      banner: {
        js: 'const __viteGlob = () => ({}); if (typeof globalThis.sessionStorage === "undefined") { globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }; }',
      },
      define: {'import.meta.glob': '__viteGlob'},
    });

    const mod = createRequire(import.meta.url)(outfile) as {
      readonly selectSidebarBotVisibleWorkers: (
        bot: BotSidebarBotSummary,
        activeLiveThreadId: string | null,
      ) => readonly {readonly threadId: string}[];
      readonly hasForceExpandSidebarWorker: (
        nodes: readonly SidebarWorkerNode[],
      ) => boolean;
      readonly renderBotsSection: (props: Record<string, unknown>) => string;
    };

    const chiefBot: BotSidebarBotSummary = {
      botId: 'chief-supervisor',
      name: '管家',
      kind: 'chief',
      avatar: null,
      avatarColor: '#1f2937',
      avatarOutfit: null,
      paused: false,
      signal: 'working',
      attentionCount: 0,
      unreadCount: 0,
      workingCount: 1,
      latestPreview: '',
      updatedAt: '2026-12-20T12:00:00.000Z',
      runningWorkers: [
        {
          threadId: 'th-chief-active',
          sessionId: 'sess-1',
          title: 'Active Chief Thread',
          status: 'running',
          projectName: 'Demo',
          branch: null,
          updatedAt: '2026-12-20T12:00:00.000Z',
          needsAttention: false,
          active: true,
        },
      ],
      finishedWorkers: [
        {
          threadId: 'th-chief-settled-ring',
          sessionId: 'sess-1',
          title: 'Completed Hollow Ring Thread',
          status: 'done',
          projectName: 'Demo',
          branch: null,
          updatedAt: '2026-12-20T11:00:00.000Z',
          needsAttention: false,
          active: false,
        },
        {
          threadId: 'th-chief-blocking-fail',
          sessionId: 'sess-1',
          title: 'Blocking Failure Thread',
          status: 'failed',
          projectName: 'Demo',
          branch: null,
          updatedAt: '2026-12-20T11:30:00.000Z',
          needsAttention: true,
          active: false,
        },
      ],
      runningTotal: 1,
      finishedTotal: 2,
    };

    const specialistBot: BotSidebarBotSummary = {
      ...chiefBot,
      botId: 'core-builder',
      name: '研发 Bot',
      kind: 'worker',
      runningWorkers: [
        {
          threadId: 'th-builder-active',
          sessionId: 'sess-1',
          title: 'Specialist Active Task',
          status: 'running',
          projectName: 'Demo',
          branch: null,
          updatedAt: '2026-12-20T12:00:00.000Z',
          needsAttention: false,
          active: true,
        },
      ],
      finishedWorkers: [],
      runningTotal: 1,
      finishedTotal: 0,
    };

    assert.deepEqual(
      mod.selectSidebarBotVisibleWorkers(chiefBot, null).map(w => w.threadId),
      ['th-chief-active', 'th-chief-blocking-fail'],
    );

    const html = mod.renderBotsSection({
      summary: {
        bots: [chiefBot, specialistBot],
        groups: [],
        totals: {
          totalBots: 2,
          totalGroups: 0,
          attention: 0,
          unread: 0,
          working: 2,
        },
      },
      activeBotId: null,
      activeBotGroupId: null,
      activeLiveThreadId: null,
      chiefHomeActive: false,
      collapsed: false,
      hideSleeping: false,
      language: 'zh-CN',
      theme: 'light',
      onToggleCollapsed: () => {},
      onToggleHideSleeping: () => {},
      onOpenBot: () => {},
      onOpenBotGroup: () => {},
      onOpenWorker: () => {},
      onOpenCreateGroup: () => {},
      onOpenBotManager: () => {},
    });

    // Chief renders active + blocking failure threads, never the completed hollow ring
    assert.match(html, /sidebar-bot-worker-th-chief-active/);
    assert.match(html, /sidebar-bot-worker-th-chief-blocking-fail/);
    assert.doesNotMatch(html, /sidebar-bot-worker-th-chief-settled-ring/);
    // Specialist bot stays collapsed by default (does not flood left sidebar)
    assert.doesNotMatch(html, /sidebar-bot-workers-core-builder/);

    // StudioSidebar forcedExpanded checks
    const makeWorkerNode = (
      status: SidebarWorkerNode['thread']['status'],
      archived: boolean,
    ): SidebarWorkerNode => ({
      thread: {
        threadId: `th-${status}-${archived}`,
        source: 'chief',
        threadKind: 'engineering',
        sessionId: 'sess-1',
        sourceSessionId: 'sess-1',
        sourcePostId: 'post-1',
        rootPostId: null,
        repoId: 'repo-1',
        repoLabel: 'Demo',
        botId: 'core-builder',
        botName: 'Builder',
        vendorBrand: 'codex',
        modelLabel: 'codex',
        title: 'Task',
        goal: 'Goal',
        mode: 'edit',
        priority: 'medium',
        status,
        activeTool: null,
        activeOperation: null,
        lastSummary: '',
        error: null,
        branch: null,
        worktreePath: null,
        terminalId: null,
        parentThreadId: null,
        colorToken: 'sage',
        eventCount: 1,
        unread: false,
        isStalled: status === 'stalled',
        archived,
        heartbeatAt: '2026-12-20T12:00:00.000Z',
        updatedAt: '2026-12-20T12:00:00.000Z',
        createdAt: '2026-12-20T12:00:00.000Z',
      },
      brand: 'codex',
      dotTone: status === 'failed' ? 'error' : 'idle',
      isActive: status === 'running' || status === 'awaiting_human',
      isSpinning: status === 'running',
      isNeedsAttention: status === 'awaiting_human' || status === 'stalled',
      durationLabel: '',
      relativeTimeLabel: '',
      statusTag: '',
      branchLabel: null,
      children: [],
    });

    assert.equal(
      mod.hasForceExpandSidebarWorker([makeWorkerNode('failed', false)]),
      false,
    );
    assert.equal(
      mod.hasForceExpandSidebarWorker([makeWorkerNode('stalled', false)]),
      false,
    );
    assert.equal(
      mod.hasForceExpandSidebarWorker([makeWorkerNode('awaiting_human', true)]),
      false,
    );
    assert.equal(
      mod.hasForceExpandSidebarWorker([makeWorkerNode('running', false)]),
      true,
    );
    assert.equal(
      mod.hasForceExpandSidebarWorker([
        makeWorkerNode('awaiting_human', false),
      ]),
      true,
    );

    // Selected worker beyond the first 6 stays visible and renders "Show N more" toggle
    const manyRunning = Array.from({length: 8}, (_, idx) => ({
      threadId: `th-many-${idx + 1}`,
      sessionId: 'sess-1',
      title: `Active Worker ${idx + 1}`,
      status: 'running',
      projectName: 'Demo',
      branch: null,
      updatedAt: `2026-12-20T12:0${idx}:00.000Z`,
      needsAttention: false,
      active: true,
    }));
    const overflowHtml = mod.renderBotsSection({
      summary: {
        bots: [
          {
            ...chiefBot,
            runningWorkers: manyRunning,
            finishedWorkers: [],
            runningTotal: manyRunning.length,
            finishedTotal: 0,
          },
        ],
        groups: [],
        totals: {
          totalBots: 1,
          totalGroups: 0,
          attention: 0,
          unread: 0,
          working: 1,
        },
      },
      activeBotId: null,
      activeBotGroupId: null,
      activeLiveThreadId: 'th-many-8',
      chiefHomeActive: false,
      collapsed: false,
      hideSleeping: false,
      language: 'zh-CN',
      theme: 'light',
      onToggleCollapsed: () => {},
      onToggleHideSleeping: () => {},
      onOpenBot: () => {},
      onOpenBotGroup: () => {},
      onOpenWorker: () => {},
      onOpenCreateGroup: () => {},
      onOpenBotManager: () => {},
    });
    assert.match(overflowHtml, /sidebar-bot-worker-th-many-8/);
    assert.match(overflowHtml, /sidebar-bot-workers-more-chief-supervisor/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('superseded cleanup protects non-spec threads, post-freeze retries, unfrozen draft coexistence, reopened integrations, and conflicting local-task-bindings', () => {
  const db = makeMinimalDb();
  try {
    db.prepare('INSERT INTO repositories (id, local_path) VALUES (?, ?)').run(
      'repo-p0',
      '/tmp/repo-p0',
    );
    db.prepare(
      'INSERT INTO v4_master_sessions (id, workspace_path) VALUES (?, ?)',
    ).run('sess-p0', '/tmp/repo-p0');

    const frozenAt = '2026-12-20T10:00:00.000Z';
    insertFrozenWorkflow(db, {
      id: 'wf-v1',
      changeId: 'chg-v1',
      workspacePath: '/tmp/repo-p0',
      repoId: 'repo-p0',
      sessionId: 'sess-p0',
      frozenAt,
      integrityOk: true,
    });
    // Coexisting unfrozen workflow in same workspace
    insertFrozenWorkflow(db, {
      id: 'wf-v2',
      changeId: 'chg-v2',
      workspacePath: '/tmp/repo-p0',
      repoId: 'repo-p0',
      sessionId: 'sess-p0',
      frozenAt: null,
      integrityOk: false,
    });

    // 1. Non-spec coding thread created & updated before freeze MUST NOT be archived
    insertChiefThread(db, {
      id: 'th-non-spec-fail',
      sessionId: 'sess-p0',
      repoId: 'repo-p0',
      botId: 'core-builder',
      title: 'Fix audio bug',
      status: 'failed',
      scope: ['src/audio/legacy.ts'],
      createdAt: '2026-12-20T09:00:00.000Z',
      updatedAt: '2026-12-20T09:10:00.000Z',
    });

    // 2. Spec draft created before freeze but resumed and failed AFTER freeze MUST NOT be archived
    insertChiefThread(db, {
      id: 'th-resumed-after-freeze',
      sessionId: 'sess-p0',
      repoId: 'repo-p0',
      botId: 'pm-analyst',
      title: 'Spec resumed after freeze',
      status: 'failed',
      scope: ['docs/changes/chg-v1/proposal.md'],
      createdAt: '2026-12-20T09:30:00.000Z',
      updatedAt: '2026-12-20T10:30:00.000Z',
    });

    // 3. Ambiguous spec draft without changeId when unfrozen wf-v2 coexists MUST NOT fall back to latestFrozen
    insertChiefThread(db, {
      id: 'th-ambiguous-spec-draft',
      sessionId: 'sess-p0',
      repoId: 'repo-p0',
      botId: 'pm-analyst',
      title: 'Ambiguous draft',
      status: 'failed',
      scope: ['proposal.md'],
      createdAt: '2026-12-20T09:20:00.000Z',
      updatedAt: '2026-12-20T09:25:00.000Z',
    });

    // 4. Reopened failed task (created early, updated AFTER prior integration) MUST NOT be archived by old integration
    insertChiefThread(db, {
      id: 'th-reopened-fail',
      sessionId: 'sess-p0',
      repoId: 'repo-p0',
      botId: 'core-builder',
      title: 'Task 2.1 reopened fail',
      status: 'failed',
      scope: ['src/mod/a.ts'],
      createdAt: '2026-12-20T10:05:00.000Z',
      updatedAt: '2026-12-20T11:30:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-reopened-fail',
      'frozen-task-binding',
      {workflowId: 'wf-v1', frozenAt, taskId: 'task-2-1', code: '2.1'},
      '2026-12-20T10:05:00.000Z',
    );
    insertChiefThread(db, {
      id: 'th-older-integration',
      sessionId: 'sess-p0',
      repoId: 'repo-p0',
      botId: 'core-builder',
      title: 'Task 2.1 older integration',
      status: 'ready',
      scope: ['src/mod/a.ts'],
      createdAt: '2026-12-20T10:10:00.000Z',
      updatedAt: '2026-12-20T10:20:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-older-integration',
      'frozen-integration',
      {workflowId: 'wf-v1', frozenAt, taskId: 'task-2-1', code: '2.1'},
      '2026-12-20T10:25:00.000Z',
    );

    // 5. Integration invalidated by later operator-reopen MUST NOT supersede another failed attempt
    insertChiefThread(db, {
      id: 'th-task-2-2-fail',
      sessionId: 'sess-p0',
      repoId: 'repo-p0',
      botId: 'core-builder',
      title: 'Task 2.2 fail',
      status: 'failed',
      scope: ['src/mod/b.ts'],
      createdAt: '2026-12-20T10:05:00.000Z',
      updatedAt: '2026-12-20T10:10:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-task-2-2-fail',
      'frozen-task-binding',
      {workflowId: 'wf-v1', frozenAt, taskId: 'task-2-2', code: '2.2'},
      '2026-12-20T10:05:00.000Z',
    );
    insertChiefThread(db, {
      id: 'th-task-2-2-reopened',
      sessionId: 'sess-p0',
      repoId: 'repo-p0',
      botId: 'core-builder',
      title: 'Task 2.2 reopened integration',
      status: 'ready',
      scope: ['src/mod/b.ts'],
      createdAt: '2026-12-20T10:12:00.000Z',
      updatedAt: '2026-12-20T10:40:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-task-2-2-reopened',
      'frozen-integration',
      {workflowId: 'wf-v1', frozenAt, taskId: 'task-2-2', code: '2.2'},
      '2026-12-20T10:30:00.000Z',
    );
    insertThreadEvent(
      db,
      'th-task-2-2-reopened',
      'operator-reopen',
      {reason: 'regression found'},
      '2026-12-20T10:35:00.000Z',
    );

    // 6. Conflicting local-task-bindings sharing identical scope_json MUST NOT supersede each other
    insertChiefThread(db, {
      id: 'th-local-task-1-fail',
      sessionId: 'sess-p0',
      repoId: 'repo-p0',
      botId: 'core-builder',
      title: 'Local Task L1',
      status: 'failed',
      scope: ['src/shared/engine.ts'],
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-20T10:10:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-local-task-1-fail',
      'local-task-binding',
      {workflowId: 'wf-v2', changeId: 'chg-v2', taskId: 'local-1', code: 'L1'},
      '2026-12-20T10:00:00.000Z',
    );
    insertChiefThread(db, {
      id: 'th-local-task-2-ok',
      sessionId: 'sess-p0',
      repoId: 'repo-p0',
      botId: 'core-builder',
      title: 'Local Task L2',
      status: 'completed',
      scope: ['src/shared/engine.ts'],
      createdAt: '2026-12-20T10:15:00.000Z',
      updatedAt: '2026-12-20T10:25:00.000Z',
    });
    insertThreadEvent(
      db,
      'th-local-task-2-ok',
      'local-task-binding',
      {workflowId: 'wf-v2', changeId: 'chg-v2', taskId: 'local-2', code: 'L2'},
      '2026-12-20T10:15:00.000Z',
    );

    const matches = findSupersededFailedThreads(db);
    assert.deepEqual(matches, []);
  } finally {
    db.close();
  }
});

test('bot-workspace-routes preserves red dots on paused/stopped states, blocks cross-project room cancellation, keeps group red dot after empty human followup, and aligns control() ownership', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-routes-p1-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    const {master} = runtime;
    const db = master.getStore().db;
    const repoA = join(root, 'proj-a');
    const repoB = join(root, 'proj-b');
    mkdirSync(repoA, {recursive: true});
    mkdirSync(repoB, {recursive: true});
    const {session: sessA} = await master.onboardFolder({folderPath: repoA});
    const {session: sessB} = await master.onboardFolder({folderPath: repoB});

    // Review group in Project A where QA failed; then human sends follow-up with turns: []
    const groupA = master.botGroups.createGroup({
      name: 'Project A Review',
      memberBotIds: ['qa-visual-verifier', 'architect-lead'],
      replyMode: 'mentions_only',
      projectPath: repoA,
    });
    db.prepare(
      `INSERT INTO bot_group_messages
        (id, group_id, thread_id, root_request_id, root_sequence, record_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'msg-a-fail',
      groupA.id,
      'main',
      'msg-a-fail',
      1,
      JSON.stringify({
        author: {kind: 'owner', name: 'Owner'},
        text: 'Run visual check',
        turns: [
          {
            operationId: 'op-a-1',
            botId: 'qa-visual-verifier',
            botName: 'QA',
            avatar: null,
            avatarColor: null,
            avatarOutfit: null,
            modelLabel: 'test',
            sessionId: 's-qa-a',
            status: 'failed',
            reply: null,
            error: 'assertion failed',
            completedAt: '2026-12-20T10:00:00.000Z',
          },
        ],
      }),
      '2026-12-20T09:59:00.000Z',
    );
    db.prepare(
      `INSERT INTO bot_group_messages
        (id, group_id, thread_id, root_request_id, root_sequence, record_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'msg-a-human-followup',
      groupA.id,
      'main',
      'msg-a-human-followup',
      2,
      JSON.stringify({
        author: {kind: 'owner', name: 'Owner'},
        text: 'Any update?',
        turns: [],
      }),
      '2026-12-20T10:05:00.000Z',
    );

    // QA succeeds in Project B home AND Project B worker thread: must NOT clear Project A review group failure!
    const qaHomeB = master.botGroups.openHome('qa-visual-verifier', repoB);
    db.prepare(
      `INSERT INTO bot_group_messages
        (id, group_id, thread_id, root_request_id, root_sequence, record_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'msg-b-home-ok',
      qaHomeB.id,
      '',
      'msg-b-home-ok',
      3,
      JSON.stringify({
        author: {kind: 'owner', name: 'Owner'},
        text: 'Check B',
        turns: [
          {
            operationId: 'op-b-1',
            botId: 'qa-visual-verifier',
            botName: 'QA',
            avatar: null,
            avatarColor: null,
            avatarOutfit: null,
            modelLabel: 'test',
            sessionId: 's-qa-b',
            status: 'completed',
            reply: 'All green in B',
            completedAt: '2026-12-20T11:00:00.000Z',
          },
        ],
      }),
      '2026-12-20T10:55:00.000Z',
    );
    insertChiefThread(db, {
      id: 'th-qa-b-ok',
      sessionId: sessB.id,
      repoId: sessB.repoId,
      botId: 'qa-visual-verifier',
      title: 'Project B QA check',
      status: 'ready',
      scope: ['tests/b.test.ts'],
      createdAt: '2026-12-20T11:10:00.000Z',
      updatedAt: '2026-12-20T11:15:00.000Z',
    });

    // PM failed in Home, followed only by a stopped turn -> must NOT clear red dot
    const pmHomeA = master.botGroups.openHome('pm-analyst', repoA);
    db.prepare(
      `INSERT INTO bot_group_messages
        (id, group_id, thread_id, root_request_id, root_sequence, record_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'msg-pm-fail',
      pmHomeA.id,
      '',
      'msg-pm-fail',
      4,
      JSON.stringify({
        author: {kind: 'owner', name: 'Owner'},
        text: 'Draft plan',
        turns: [
          {
            operationId: 'op-pm-fail',
            botId: 'pm-analyst',
            botName: 'PM',
            avatar: null,
            avatarColor: null,
            avatarOutfit: null,
            modelLabel: 'test',
            sessionId: 's-pm-a',
            status: 'failed',
            reply: null,
            error: 'provider error',
            completedAt: '2026-12-20T10:00:00.000Z',
          },
        ],
      }),
      '2026-12-20T09:59:00.000Z',
    );
    db.prepare(
      `INSERT INTO bot_group_messages
        (id, group_id, thread_id, root_request_id, root_sequence, record_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'msg-pm-stopped',
      pmHomeA.id,
      '',
      'msg-pm-stopped',
      5,
      JSON.stringify({
        author: {kind: 'owner', name: 'Owner'},
        text: 'Retry',
        turns: [
          {
            operationId: 'op-pm-stop',
            botId: 'pm-analyst',
            botName: 'PM',
            avatar: null,
            avatarColor: null,
            avatarOutfit: null,
            modelLabel: 'test',
            sessionId: 's-pm-a',
            status: 'stopped',
            reply: null,
            completedAt: '2026-12-20T10:30:00.000Z',
          },
        ],
      }),
      '2026-12-20T10:25:00.000Z',
    );

    // Builder has a failed thread and a newer same-title PAUSED thread -> paused must NOT clear failure
    insertChiefThread(db, {
      id: 'th-builder-fail-1',
      sessionId: sessA.id,
      repoId: sessA.repoId,
      botId: 'core-builder',
      title: 'Fix compiler cache',
      status: 'failed',
      scope: ['src/cache.ts'],
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-20T10:05:00.000Z',
    });
    insertChiefThread(db, {
      id: 'th-builder-paused-2',
      sessionId: sessA.id,
      repoId: sessA.repoId,
      botId: 'core-builder',
      title: 'Fix compiler cache',
      status: 'paused',
      scope: ['src/cache-alt.ts'],
      createdAt: '2026-12-20T10:10:00.000Z',
      updatedAt: '2026-12-20T10:20:00.000Z',
    });

    // Rewound thread via v4_rewound_posts -> must be filtered out of control()
    const channelA = master.collab.getPrimaryChannelId(sessA.id);
    const {post: rewoundPost} = await master.collab.postToChannel(sessA.id, {
      content: 'Rewound request',
      channelId: channelA,
      allowCli: false,
    });
    insertChiefThread(db, {
      id: 'th-builder-rewound',
      sessionId: sessA.id,
      repoId: sessA.repoId,
      sourcePostId: rewoundPost.id,
      botId: 'core-builder',
      title: 'Rewound task',
      status: 'running',
      scope: ['src/rewound.ts'],
      createdAt: '2026-12-20T10:15:00.000Z',
      updatedAt: '2026-12-20T10:25:00.000Z',
    });
    db.prepare('INSERT INTO v4_rewound_posts (post_id) VALUES (?)').run(
      rewoundPost.id,
    );

    const summary = buildBotSidebarSummary(master);
    const byId = new Map(summary.bots.map(b => [b.botId, b]));
    assert.equal(byId.get('qa-visual-verifier')?.hasFailed, true);
    assert.equal(byId.get('pm-analyst')?.hasFailed, true);
    assert.equal(byId.get('core-builder')?.hasFailed, true);
    assert.deepEqual(
      byId.get('core-builder')?.finishedWorkers.map(w => w.threadId),
      ['th-builder-fail-1'],
    );
    assert.equal(
      summary.groups.find(g => g.groupId === groupA.id)?.hasFailed,
      true,
    );

    // control() ownership alignment + v4_rewound_threads exclusion
    const chiefControl = buildBotControlView(master, 'chief-supervisor');
    const builderControl = buildBotControlView(master, 'core-builder');
    assert.equal(
      chiefControl.threads.some(t => t.botId === 'core-builder'),
      false,
    );
    assert.equal(
      builderControl.threads.some(t => t.id === 'th-builder-fail-1'),
      true,
    );
    assert.equal(
      builderControl.threads.some(t => t.id === 'th-builder-rewound'),
      false,
    );
    assert.equal(
      chiefControl.bots.find(b => b.id === 'chief-supervisor')?.activeThreads,
      0,
    );
    assert.equal(
      chiefControl.bots.find(b => b.id === 'core-builder')?.activeThreads,
      2,
    );
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('buildSidebarProjectTree moves settled done/ready threads into historyNodes, excludes history from totalWorkerCount, and uses Date.parse with strict terminal success', () => {
  const session: MasterSession = {
    id: 'sess-tree',
    title: 'Project Main',
    mode: 'team',
    executionMode: 'local',
    workspacePath: 'D:\\Projects\\Demo',
    sessionKind: 'workspace',
    hubId: '',
    repoId: 'repo-demo',
    stage: 'executing',
    term: 1,
    crPassed: false,
    activePlanId: null,
    createdAt: '2026-12-20T09:00:00.000Z',
    updatedAt: '2026-12-20T12:00:00.000Z',
  };
  const mk = (
    overrides: Partial<UnifiedThreadProjection> & {
      readonly threadId: string;
      readonly title: string;
      readonly status: UnifiedThreadProjection['status'];
    },
  ): UnifiedThreadProjection => ({
    source: 'chief',
    threadKind: 'engineering',
    sessionId: 'sess-tree',
    sourceSessionId: 'sess-tree',
    sourcePostId: 'post-1',
    rootPostId: null,
    repoId: 'repo-demo',
    repoLabel: 'Demo',
    botId: 'core-builder',
    botName: 'Builder',
    vendorBrand: 'codex',
    modelLabel: 'codex',
    goal: overrides.title,
    mode: 'edit',
    priority: 'medium',
    activeTool: null,
    activeOperation: null,
    lastSummary: '',
    error: null,
    branch: null,
    worktreePath: null,
    terminalId: null,
    parentThreadId: null,
    colorToken: 'sage',
    eventCount: 1,
    unread: false,
    isStalled: false,
    archived: false,
    heartbeatAt: '2026-12-20T10:00:00.000Z',
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ...overrides,
  });

  const tree = buildSidebarProjectTree({
    sessions: [session],
    liveThreads: [
      // Completed hollow-ring history threads -> must move to historyNodes
      mk({
        threadId: 'th-done-history',
        title: 'Old completed step',
        status: 'done',
      }),
      mk({
        threadId: 'th-ready-history',
        title: 'Old ready step',
        status: 'ready',
      }),
      // Failed thread followed by a waiting thread with same title -> waiting is NOT success, keep failure visible
      mk({
        threadId: 'th-fail-not-superseded',
        title: 'Task 1.4.8',
        status: 'failed',
        updatedAt: '2026-12-20T10:00:00.000Z',
      }),
      mk({
        threadId: 'th-waiting-same-title',
        title: 'Task 1.4.8',
        status: 'waiting',
        updatedAt: '2026-12-20T10:30:00.000Z',
      }),
      // Failed thread superseded by a newer done thread expressed in +08:00 timezone (earlier lexically, later in epoch ms)
      mk({
        threadId: 'th-fail-tz',
        title: 'Task 1.1.1',
        status: 'failed',
        updatedAt: '2026-12-20T09:00:00.000Z',
      }),
      mk({
        threadId: 'th-done-tz',
        title: 'Task 1.1.1',
        status: 'done',
        updatedAt: '2026-12-20T17:30:00+08:00',
      }),
      // Direct worker (sourceSessionId !== sessionId): superseded failure & done thread filtered out, active stays
      mk({
        threadId: 'th-direct-fail-old',
        sourceSessionId: 'home-chief-supervisor',
        title: 'Direct Task',
        status: 'failed',
        updatedAt: '2026-12-20T09:00:00.000Z',
      }),
      mk({
        threadId: 'th-direct-done',
        sourceSessionId: 'home-chief-supervisor',
        title: 'Direct Task',
        status: 'done',
        updatedAt: '2026-12-20T10:00:00.000Z',
      }),
      mk({
        threadId: 'th-direct-running',
        sourceSessionId: 'home-chief-supervisor',
        title: 'Direct Running',
        status: 'running',
        updatedAt: '2026-12-20T11:00:00.000Z',
      }),
    ],
    swarmThreads: [],
    activeSessionId: 'sess-tree',
    activeLiveThreadId: null,
    catchupOnly: false,
    searchQuery: '',
    language: 'zh-CN',
  });

  const proj = tree.projects[0]!;
  const node = proj.sessions[0]!;
  assert.deepEqual(node.workerNodes.map(w => w.thread.threadId).sort(), [
    'th-fail-not-superseded',
    'th-waiting-same-title',
  ]);
  assert.deepEqual(node.historyNodes.map(w => w.thread.threadId).sort(), [
    'th-done-history',
    'th-done-tz',
    'th-fail-tz',
    'th-ready-history',
  ]);
  // totalWorkerCount counts only current workerNodes (2), not the 4 folded historyNodes
  assert.equal(node.totalWorkerCount, 2);
  // directWorkers filters out superseded failure and settled done ring, keeping only active direct worker
  assert.deepEqual(
    proj.directWorkers.map(w => w.thread.threadId),
    ['th-direct-running'],
  );
});
