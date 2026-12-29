import {
  CodexApprovals,
  MCP_ELICITATION,
} from '../../src/main/codex/codex-approvals.ts';
import {
  readReviewPage,
  readScopedReview,
} from '../../src/main/codex/codex-review-files.ts';
import {
  beginWorkflowScope,
  bindWorkflowScope,
  inWorkflowScope,
} from '../../src/main/session/workflow-scope.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  linkSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  turnHostPermission,
  checkThreadOperation,
  projectPermission,
} from '../../src/main/session/project-operation-permission.ts';

test('read-only image review returns project pixels and rejects format substitution and escaped files', async () => {
  const base = mkdtempSync(join(tmpdir(), 'hl-review-image-'));
  const root = join(base, 'project');
  try {
    mkdirSync(root);
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMcwAAAAASUVORK5CYII=';
    const bytes = Buffer.from(png, 'base64');
    writeFileSync(join(root, '图.png'), bytes);
    writeFileSync(join(base, 'private.png'), bytes);
    linkSync(join(base, 'private.png'), join(root, 'linked.png'));
    writeFileSync(
      join(root, 'disguised.png'),
      '<svg xmlns="http://www.w3.org/2000/svg"/>',
    );
    writeFileSync(join(root, 'wrong.jpg'), bytes);
    const view = (path: string) =>
      readScopedReview(root, 'review_view_image', {path});
    assert.deepEqual(await view('图.png'), {
      type: 'inputImage',
      imageUrl: 'data:image/png;base64,' + png,
    });
    for (const path of [
      '../private.png',
      'linked.png',
      'disguised.png',
      'wrong.jpg',
      join(base, 'private.png'),
    ]) {
      await assert.rejects(view(path));
    }
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

test('review cursors keep numbered TSV rows intact across page boundaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-pages-'));
  try {
    const path = 'records.tsv';
    const rows = [
      'id\ttext',
      'A\t' + '甲'.repeat(15980),
      'B\t' + '乙'.repeat(40),
      'C\tlast',
    ];
    writeFileSync(join(root, path), rows.join('\r\n'));
    const first = await readReviewPage(root, 'review_read_file', {path});
    const start = Number(first.match(/nextStart: (\d+)/)?.[1]);
    const second = await readReviewPage(root, 'review_read_file', {
      path,
      start,
    });
    assert.deepEqual(second.split('\n'), [
      'records.tsv (nextStart: end)',
      '3: ' + rows[2],
      '4: C\tlast',
    ]);
    assert.deepEqual(first.split('\n').slice(1), [
      '1: id\ttext',
      '2: ' + rows[1],
    ]);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('a literal near the end of a large single line is visible on a bounded review page', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-large-'));
  try {
    const path = 'reference.tsv',
      contains = ['late needle'];
    writeFileSync(
      join(root, path),
      'id\ttext\r\n1\t' +
        '文'.repeat(1500000) +
        'late needle\r\n2\tlate needle',
    );
    const read = (start: number) =>
      readReviewPage(root, 'review_read_file', {path, contains, start});
    const first = await read(1);
    assert.match(first, /\n2: [^\n]*late needle/);
    assert.ok(first.length < 16500);
    const cursor = first.match(/nextStart: (\d+)/)?.[1];
    const pages = cursor ? first + '\n' + (await read(Number(cursor))) : first;
    assert.match(pages, /\n3: 2\tlate needle/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('Filtered review pages preserve original line numbers, literal matches and cursors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-lookup-'));
  try {
    const path = 'events.tsv';
    const rows = [
      'id\tlabel',
      '12\tAAAAA.B',
      '13\tA+B',
      '14\t' + '文'.repeat(15986) + '🚆',
      '15\tA.B',
    ];
    writeFileSync(join(root, path), rows.join('\r\n'));
    const read = (args: Record<string, unknown>) =>
      readReviewPage(root, 'review_read_file', {path, ...args});
    assert.deepEqual((await read({lines: [5, 1, 5]})).split('\n'), [
      'events.tsv (nextStart: end)',
      '1: id\tlabel',
      '5: 15\tA.B',
    ]);
    const contains = ['A.B', '🚆'];
    const first = await read({contains});
    const start = Number(first.match(/nextStart: (\d+)/)?.[1]);
    assert.deepEqual(first.split('\n').slice(1), ['2: 12\tAAAAA.B']);
    assert.deepEqual((await read({contains, start})).split('\n'), [
      'events.tsv (nextStart: end)',
      '4: ' + rows[3],
      '5: 15\tA.B',
    ]);
    assert.equal(
      await read({contains: ['absent']}),
      'events.tsv (nextStart: end)',
    );
    await assert.rejects(read({lines: [0]}));
    await assert.rejects(read({contains: ['']}));
    await assert.rejects(read({lines: [1], contains}));
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('project authority survives reopening and each dispatch observes revocation, directory identity and exact one-use parameters', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-authority-'));
  const dataDir = join(root, 'data');
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    const dir = join(root, 'project');
    mkdirSync(dir);
    const hub = runtime.store.createHub({
      name: 'test',
      rootPath: dir,
      description: '',
      permissionTier: 'supervised',
    });
    const repo = runtime.store.registerRepository({
      hubId: hub.id,
      name: 'test',
      localPath: dir,
      tier: 'service',
      verifyCommand: '',
      contractSummary: '',
      boundedContext: 'test',
    });
    const {session} = runtime.master.createProjectConversation(repo.id, 'en');
    assert.equal(projectPermission(runtime.store, session), null);
    const draft = await runtime.master.specWorkflows.startWorkflow({
      workspacePath: dir,
      changeId: 'demo',
      rawRequest: 'Prepare a project draft',
    });
    const autoScope = () =>
      turnHostPermission(
        runtime.store,
        session,
        true,
        undefined,
        undefined,
        undefined,
        {
          workflows: () => [draft],
          enabled: id => id === 'pm-analyst',
          sameRoute: (id, cli, model) =>
            id === 'pm-analyst' && cli === 'codex' && model === 'configured',
        },
      );
    const auto = autoScope();
    const check = {
      mode: 'node',
      taskId: '1.1.1/step-1',
      runTitle: 'review scripts',
      artifacts: ['package.json'],
    };
    assert.ok(auto.consume('qa_acceptance_run', check));
    assert.ok(
      !auto.consume('qa_acceptance_run', {...check, workflowId: 'foreign'}),
    );
    assert.ok(!auto.consume('qa_acceptance_run', {...check, mode: 'run'}));
    assert.ok(
      !auto.consume('qa_acceptance_run', {...check, command: 'npm test'}),
    );
    const review = {
      action: 'review',
      workflowId: draft.id,
      reviewStage: 'spec',
      extraGuidance: 'Verify the prior revision',
      description: 'Follow-up review',
    };
    assert.ok(auto.consume('spec_workflow_run', review));
    assert.ok(
      auto.consume('spec_workflow_run', {
        ...review,
        action: 'revise',
        reviewStage: 'tasks_and_test',
      }),
    );
    assert.ok(
      !auto.consume('spec_workflow_run', {
        ...review,
        action: 'revise',
        extraGuidance: '\0',
      }),
    );
    const resume = {action: 'start', workflowId: draft.id, changeId: 'demo'};
    assert.ok(
      auto.consume('spec_workflow_run', {
        ...resume,
        reviewStage: 'tasks_and_test',
        extraGuidance: 'read current assignments',
      }),
    );
    for (const action of ['start', 'revise']) {
      assert.ok(auto.consume('spec_workflow_run', {...resume, action}));
      assert.ok(
        !auto.consume('spec_workflow_run', {
          ...resume,
          action,
          changeId: 'other',
        }),
      );
      assert.ok(
        !auto.consume('spec_workflow_run', {
          ...resume,
          action,
          confirmSpec: true,
        }),
      );
    }
    assert.ok(
      !auto.consume('spec_workflow_run', {
        ...resume,
        rawRequest: 'create another',
      }),
    );
    assert.throws(
      () =>
        runtime.master.specWorkflows.reviseWorkflow(draft.id, {
          resolveFindings: {'CRIT-R3-1': 'stale'},
          bumpVersion: true,
        }),
      /Unknown findings/,
    );
    assert.ok(
      !auto.consume('spec_workflow_run', {...review, confirmSpec: true}),
    );
    assert.ok(
      !auto.consume('spec_workflow_run', {...review, changeId: 'other'}),
    );
    assert.ok(auto.consume('thread_mailbox_check', {limit: 10}));
    assert.ok(auto.consume('project_supervision_pulse', {repoId: repo.id}));
    assert.ok(!auto.consume('project_supervision_pulse', {sessionId: 'other'}));
    assert.ok(auto.consume('thread_mailbox_check', {runId: session.id}));
    assert.ok(!auto.consume('thread_mailbox_check', {runId: 'other-session'}));
    assert.ok(!auto.consume('thread_mailbox_check', {limit: 10, claim: true}));
    assert.ok(
      !auto.consume('thread_mailbox_check', {limit: 10, repoId: 'other'}),
    );
    const wake = {repoId: repo.id, botId: 'pm-analyst', description: 'wake'};
    assert.ok(auto.consume('bot_wake', wake));
    assert.ok(auto.consume('bot_message', {...wake, message: 'draft'}));
    const inspection = {...wake, message: 'check', readOnly: true};
    assert.ok(auto.consume('bot_message', inspection));
    for (const override of [
      {repoId: undefined},
      {repoId: 'other'},
      {projectPath: dir},
      {cliId: 'codex', model: 'configured'},
      {readOnly: 'true'},
    ])
      assert.ok(!auto.consume('bot_message', {...inspection, ...override}));
    const routed = {
      ...wake,
      message: 'draft',
      cliId: 'codex',
      model: 'configured',
    };
    assert.ok(auto.consume('bot_message', routed));
    assert.ok(!auto.consume('bot_message', {...routed, model: 'another'}));
    assert.ok(!auto.consume('bot_message', {...routed, projectPath: root}));
    assert.ok(
      auto.consume('bot_message', {
        ...wake,
        projectPath: dir,
        waitForReply: true,
        message: 'revise',
      }),
    );
    assert.ok(
      auto.consume('repo_inspect', {repoId: repo.id, description: 'probe'}),
    );
    assert.ok(
      auto.consume('spec_workflow_run', {
        action: 'ground',
        changeId: 'demo',
        description: 'ground',
      }),
    );
    const ground = {
      action: 'ground',
      changeId: 'demo',
      requirements: [
        {
          reqId: 'REQ-FEE-01',
          title: 'Fee',
          detail: 'Round up',
          deltaKind: 'ADDED',
          owner: 'core-builder',
          verificationCheck: 'node --test tests/fee.test.mjs',
        },
      ],
    };
    assert.ok(auto.consume('spec_workflow_run', ground));
    const owned = {
      action: 'ground',
      repoId: repo.id,
      changeId: 'demo',
      description: 'create',
      rawRequest: 'display only',
    };
    assert.ok(
      auto.consume(
        'spec_workflow_run',
        auto.normalizeDispatch('spec_workflow_run', owned),
      ),
    );
    assert.throws(
      () =>
        auto.normalizeDispatch('spec_workflow_run', {
          ...owned,
          repoId: 'other',
        }),
      /repoId/,
    );
    assert.equal(
      auto.consume(
        'spec_workflow_run',
        auto.normalizeDispatch('spec_workflow_run', {
          ...owned,
          runtimeEnvSetup: 'npm install',
        }),
      ),
      false,
    );
    const invalidAssignment = {
      repoId: repo.id,
      botId: 'pm-analyst',
      assignments: [{workflowId: draft.id, code: 'Proposal'}],
    };
    assert.ok(auto.invalidLocalAssignment('thread_spawn', invalidAssignment));
    assert.ok(
      !auto.invalidLocalAssignment('thread_spawn', {
        ...invalidAssignment,
        repoId: 'outside',
      }),
    );
    for (const changeId of ['中文标题', '../outside', 'x', 'a..b']) {
      assert.throws(
        () =>
          auto.normalizeDispatch('spec_workflow_run', {
            action: 'ground',
            changeId,
          }),
        /changeId/,
      );
    }
    const premature = {...ground, acceptancePlan: {criteria: [], policy: {}}};
    assert.throws(
      () => auto.normalizeDispatch('spec_workflow_run', premature),
      /PREMATURE_ACCEPTANCE_PLAN/,
    );
    assert.ok(!auto.consume('spec_workflow_run', premature));
    assert.ok(
      !auto.consume('spec_workflow_run', {
        ...ground,
        requirements: [{...ground.requirements[0], path: '../outside'}],
      }),
    );
    assert.ok(
      !auto.consume('spec_workflow_run', {...ground, confirmSpec: true}),
    );
    assert.ok(
      !auto.consume('spec_workflow_run', {
        ...ground,
        runtimeEnvSetup: 'npm install',
      }),
    );
    assert.ok(!auto.consume('bot_wake', {...wake, repoId: 'other'}));
    assert.ok(
      !auto.consume('bot_message', {
        ...wake,
        message: 'draft',
        projectPath: root,
      }),
    );
    assert.ok(!auto.consume('bot_wake', {...wake, model: 'other'}));
    assert.ok(
      !auto.consume('spec_workflow_run', {
        action: 'ground',
        changeId: '../outside',
      }),
    );
    assert.ok(
      !auto.consume('spec_workflow_run', {
        action: 'review',
        workflowId: 'other',
      }),
    );
    const grant = projectPermission(runtime.store, session, 'grant');
    assert.ok(grant);
    await runtime.stop();
    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    assert.equal(
      projectPermission(runtime.store, session)?.revision,
      grant.revision,
    );
    const turn = turnHostPermission(runtime.store, session, true);
    assert.ok(turn.consume('thread_list_status', {}));
    assert.ok(
      !turn.consume('thread_list_status', {sessionId: 'another-project'}),
    );
    const task = {
      repoId: repo.id,
      threadKind: 'research',
      botId: 'architect-lead',
      autoStart: false,
    };
    assert.ok(turn.consume('thread_spawn', task));
    assert.ok(
      !turn.consume('thread_spawn', {...task, targetFiles: ['src/main.ts']}),
    );
    assert.ok(!turn.consume('thread_spawn', {...task, autoStart: true}));
    assert.ok(
      turn.consume('thread_spawn', {
        ...task,
        autoStart: true,
        discussionOnly: true,
      }),
    );
    const freeze = {action: 'freeze', workflowId: 'wf'};
    const explicit = turnHostPermission(
      runtime.store,
      session,
      true,
      undefined,
      undefined,
      'wf',
    );
    assert.ok(explicit.consume('spec_workflow_run', freeze));
    assert.ok(
      !explicit.consume('spec_workflow_run', {...freeze, workflowId: 'other'}),
    );
    assert.ok(
      !explicit.consume('spec_workflow_run', {...freeze, confirmSpec: true}),
    );
    assert.ok(!turn.consume('spec_workflow_run', freeze));
    turn.confirmed('spec_workflow_run', freeze);
    assert.ok(
      !turn.consume('spec_workflow_run', {...freeze, workflowId: 'other'}),
    );
    assert.ok(
      turn.consume('spec_workflow_run', {workflowId: 'wf', action: 'freeze'}),
    );
    assert.ok(!turn.consume('spec_workflow_run', freeze));
    turn.confirmed('spec_workflow_run', freeze);
    renameSync(dir, dir + '-saved');
    mkdirSync(dir);
    assert.equal(projectPermission(runtime.store, session), null);
    assert.ok(!turn.consume('thread_list_status', {}));
    renameSync(dir, dir + '-replacement');
    renameSync(dir + '-saved', dir);
    projectPermission(runtime.store, session, 'revoke');
    assert.ok(!autoScope().consume('bot_wake', wake));
    assert.ok(!turn.consume('spec_workflow_run', freeze));
    assert.ok(!turn.consume('thread_list_status', {}));
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('managed MCP reads and independent requests cannot revive a displaced change or grant', async () => {
  const base = mkdtempSync(join(tmpdir(), 'hl-rejoin-'));
  const project = join(base, '算术');
  mkdirSync(project);
  const runtime = new ForgeRuntime({
    dataDir: join(base, 'state'),
    seedDemoOnEmpty: false,
  });
  try {
    const {store, master} = runtime;
    const {session} = await master.onboardFolder({folderPath: project});
    const service = master.specWorkflows;
    const request = {
      workspacePath: project,
      changeId: 'practice',
      repoId: session.repoId,
      rawRequest: 'Prepare practice',
    };
    const original = await service.startWorkflow(request);
    const path = 'docs/changes/practice/proposal.md';
    store.db
      .prepare(
        "INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,source_session_id,source_post_id,channel_id,thread_kind) VALUES('paused',?,?,'pm-analyst','draft','update','single_worker','paused',?,'now',?,'post-1','channel-1','engineering')",
      )
      .run(session.id, session.repoId, JSON.stringify([path]), session.id);
    const reassign = () =>
      checkThreadOperation(
        store,
        session,
        'thread_reassign',
        {threadId: 'paused', targetBotId: 'pm-analyst'},
        id => service.store.get(id),
      );
    assert.equal(reassign(), undefined);
    store.db
      .prepare(
        "INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES('paused','route-blocked',?,'now')",
      )
      .run(
        JSON.stringify({
          workflowId: original.id,
          pausedDraft: path,
          effect: 'freeze_and_consult_critic',
          sourcePostId: 'post-1',
          reasonCodes: ['repeated_error_fingerprint'],
        }),
      );
    assert.throws(reassign, /repeated_error_fingerprint/);
    writeFileSync(join(project, path), 'Only this proposal');
    const grant = projectPermission(store, session, 'grant');
    assert.ok(grant);
    const permission = turnHostPermission(
      store,
      session,
      true,
      undefined,
      undefined,
      undefined,
      {
        workflows: () => service.store.list(project),
        enabled: id => id === 'independent-critic',
        sourcePostId: 'post-1',
        channelId: 'channel-1',
      },
    );
    const tool = 'review_read_file';
    const approvals = new CodexApprovals(
      () => assert.fail('unexpected approval'),
      () => {},
    );
    const replies: object[] = [];
    function requestRead(
      path: string,
      name = tool,
      args: Record<string, unknown> = {path},
    ) {
      approvals.receive(
        replies.length + 1,
        MCP_ELICITATION,
        {
          threadId: 'thread',
          turnId: 'turn',
          serverName: 'harnessless',
          mode: 'form',
          message: 'read',
          requestedSchema: {type: 'object', properties: {}},
          _meta: {
            codex_approval_kind: 'mcp_tool_call',
            tool_name: name,
            tool_params: args,
          },
        },
        {
          threadId: 'thread',
          turnId: 'turn',
          cwd: project,
          mountedHost: true,
          permissionMode: 'auto',
          hostPermission: permission,
        },
        r => replies.push(r),
      );
    }
    requestRead(path);
    assert.deepEqual(replies, [{action: 'accept', content: {}}]);
    const mixed = {
      workflowId: original.id,
      action: 'revise',
      recordUserInput: true,
      bumpVersion: true,
      extraGuidance: 'Revise the tool contract',
    };
    requestRead(path, 'spec_workflow_run', mixed);
    assert.deepEqual(replies.pop(), {action: 'accept', content: {}});
    assert.equal(permission.consume('spec_workflow_run', mixed), false);
    assert.deepEqual(service.getWorkflow(original.id).reviewRounds, []);
    const group = {
      repoId: session.repoId,
      name: 'Draft review',
      memberBotIds: ['pm-analyst', 'independent-critic'],
      initialMessage: 'Diagnose the repeated failure of ' + path,
      waitForReplies: true,
    };
    assert.ok(permission.blockedReview('group_convene', group));
    assert.equal(permission.autonomous('group_convene', group), false);
    requestRead(path, 'group_convene', group);
    assert.deepEqual(replies.pop(), {action: 'accept', content: {}});
    assert.equal(permission.consume('group_convene', group), false);
    assert.ok(
      permission.consume('bot_message', {
        repoId: session.repoId,
        botId: 'independent-critic',
        message: group.initialMessage,
        readOnly: true,
      }),
    );
    for (const extra of [
      {repoId: 'another'},
      {initialMessage: 'Discuss a new feature'},
      {projectPath: base},
      {memberBotIds: ['pm-analyst', 'core-builder']},
    ]) {
      assert.equal(
        permission.blockedReview('group_convene', {...group, ...extra}),
        false,
      );
    }
    store.db
      .prepare(
        "UPDATE chief_threads SET source_post_id='later' WHERE id='paused'",
      )
      .run();
    assert.equal(permission.blockedReview('group_convene', group), false);
    store.db
      .prepare(
        "UPDATE chief_threads SET source_post_id='post-1',status='failed' WHERE id='paused'",
      )
      .run();
    assert.equal(permission.blockedReview('group_convene', group), false);
    assert.ok(permission.consume(tool, {path, lines: [1, 2]}));
    assert.ok(permission.consume(tool, {path, contains: ['proposal']}));
    assert.ok(!permission.consume(tool, {path, lines: [0]}));
    assert.ok(
      !permission.consume('review_list_directory', {
        path: 'docs/changes/practice',
        contains: ['proposal'],
      }),
    );
    assert.ok(permission.consume(tool, {path}));
    assert.match(
      await readReviewPage(project, tool, {path}),
      /Only this proposal/,
    );
    assert.ok(
      permission.consume('review_list_directory', {
        path: 'docs/changes/practice',
      }),
    );
    for (const status of [
      'reviewing',
      'changes_requested',
      'awaiting_human',
      'ready_to_freeze',
    ] as const) {
      service.store.save({...original, status, generatedFiles: [path]});
      assert.ok(permission.consume(tool, {path}));
    }
    renameSync(join(project, path), join(base, 'saved-proposal'));
    assert.equal(service.store.list(project).length, 0);
    assert.throws(() => service.getWorkflow(original.id), /Restore/);
    renameSync(join(base, 'saved-proposal'), join(project, path));
    assert.equal(service.getWorkflow(original.id).id, original.id);
    for (const outside of [
      '../_playbooks/openspec-writing-playbook.md',
      'docs\\..\\..\\file.md',
      'C:/secrets.md',
    ]) {
      requestRead(outside);
      assert.ok(permission.blockedReview(tool, {path: outside}));
      permission.confirmed(tool, {path: outside});
      assert.ok(!permission.consume(tool, {path: outside}));
    }
    const list = 'review_list_directory';
    const manifest = {path: 'package.json'};
    assert.ok(permission.missingReview(tool, manifest));
    assert.ok(permission.blockedReview(tool, manifest));
    assert.ok(!permission.consume(tool, manifest));
    writeFileSync(join(project, manifest.path), '{}');
    assert.ok(!permission.missingReview(tool, manifest));
    assert.ok(!permission.blockedReview(tool, manifest));
    assert.ok(!permission.consume(tool, manifest));
    assert.ok(permission.missingReview(list, {path: 'scripts'}));
    assert.ok(!permission.consume(list, {path: 'scripts'}));
    mkdirSync(join(project, 'scripts'));
    assert.ok(!permission.missingReview(list, {path: 'scripts'}));
    assert.ok(!permission.consume(list, {path: 'scripts'}));
    assert.ok(permission.missingReview(list, {path: 'tests'}));
    assert.ok(permission.blockedReview(list, {path: 'tests'}));
    assert.ok(!permission.consume(list, {path: 'tests'}));
    assert.ok(!permission.missingReview(list, {path: '../outside'}));
    assert.ok(!permission.missingReview(list, {path: '.secrets'}));
    mkdirSync(join(project, 'tests'));
    assert.ok(!permission.blockedReview(list, {path: 'tests'}));
    assert.ok(permission.consume(list, {path: 'tests'}));
    assert.ok(!permission.consume(list, {path: 'tests', command: 'run'}));
    writeFileSync(join(project, '.env'), 'private');
    mkdirSync(join(project, 'unrelated'));
    assert.ok(permission.consume(list, {path: '.'}));
    assert.ok(!permission.consume(list, {path: '.', command: 'run'}));
    assert.ok(!permission.consume(list, {path: '.', contains: ['private']}));
    assert.ok(!permission.consume(tool, {path: '.'}));
    const index = JSON.parse(
      await readReviewPage(project, list, {path: '.'}, (name, isDir) =>
        permission.visibleEntry('.', name, isDir),
      ),
    );
    assert.ok(index.entries.includes('tests/'));
    assert.ok(!index.entries.includes('.env'));
    assert.ok(!index.entries.includes('unrelated/'));
    const source = 'tests/example.test.mjs';
    writeFileSync(join(project, source), 'export const value = 42;');
    assert.ok(permission.consume(tool, {path: source}));
    for (const name of ['auth.js', 'api-key.js', 'data.json', '.env']) {
      writeFileSync(join(project, 'tests', name), 'protected');
      assert.ok(!permission.consume(tool, {path: 'tests/' + name}));
    }
    linkSync(join(project, source), join(base, 'linked'));
    assert.ok(!permission.consume(tool, {path: source}));
    const missing = 'docs/changes/practice/design.md';
    requestRead(missing);
    assert.ok(permission.blockedReview(tool, {path: missing}));
    assert.ok(!permission.consume(tool, {path: missing}));
    writeFileSync(join(project, missing), 'Published in this turn');
    service.store.save({
      ...original,
      status: 'changes_requested',
      generatedFiles: [path, missing],
    });
    assert.ok(permission.consume(tool, {path: missing}));
    assert.match(
      await readReviewPage(project, tool, {path: missing}),
      /Published in this turn/,
    );
    assert.ok(!permission.consume(tool, {path, start: 0}));
    assert.ok(
      !permission.consume(tool, {path: 'docs/changes/practice/../proposal.md'}),
    );
    linkSync(join(project, path), join(base, 'hard'));
    assert.ok(permission.blockedReview(tool, {path}));
    approvals.close();
    rmSync(join(base, 'hard'));
    assert.equal(service.store.list(project).length, 1);
    const scope = beginWorkflowScope(store, session.id, 'new', '从零开始')!;
    const fresh = await service.startWorkflow({...request, independent: true});
    bindWorkflowScope(store, session.id, scope, fresh);
    assert.notEqual(fresh.changeId, original.changeId);
    assert.deepEqual(
      service.store
        .list(project)
        .filter(inWorkflowScope(store, session.id, session.repoId))
        .map(w => w.id),
      [fresh.id],
    );
    renameSync(project, join(base, 'saved'));
    mkdirSync(project);
    const replacement = (await master.onboardFolder({folderPath: project}))
      .session;
    assert.notEqual(replacement.repoId, session.repoId);
    assert.equal(projectPermission(store, session), null);
    assert.deepEqual(service.listWorkflows(project), []);
    assert.equal(service.store.history(original.id)?.id, original.id);
    const next = await service.startWorkflow({
      ...request,
      repoId: replacement.repoId,
    });
    assert.notEqual(next.changeId, original.changeId);
    assert.deepEqual(next.critiqueFindings, []);
  } finally {
    await runtime.stop();
    rmSync(base, {recursive: true, force: true});
  }
});
