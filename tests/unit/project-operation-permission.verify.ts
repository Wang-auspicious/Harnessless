import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync, mkdtempSync, renameSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  turnHostPermission,
  projectPermission,
} from '../../src/main/session/project-operation-permission.ts';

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
