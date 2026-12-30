import {
  cardCompilation,
  checkDraftDocument,
  draftCorrection,
  currentCardCompilation,
  draftAuthorScope,
  draftWriteConflict,
  draftInputs,
  draftRestartDigest,
  nextDraftDocument,
  pendingTaskRevision,
  reviewResumePoint,
  reviewHold,
  reviewRepairCount,
  verifiedPlanningStep,
} from '../../src/main/spec-workflow/draft-document-gate.ts';
import {
  sha256Canonical,
  sha256Text,
} from '../../src/main/core/canonical-json.ts';
import {existingChange} from './existing-change.ts';
import {taskCardUpdates} from '../../src/main/spec-workflow/task-plan.ts';
import {settledWorkflowResult} from '../../src/main/bots/chief-tool-display.ts';
import {chiefReviewRequest} from '../../src/main/spec-workflow/chief-review-decision.ts';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {BotGroupRuntime} from '../../src/main/bots/bot-group-runtime.ts';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {turnHostPermission} from '../../src/main/session/project-operation-permission.ts';
import {localTaskPlan} from '../../src/main/spec-workflow/local-task-plan.ts';
import {
  requirementDigest,
  reviewDocuments,
} from '../../src/main/spec-workflow/change-package-documents.ts';
import {bindInput} from '../../src/main/spec-workflow/user-input.ts';
import {WorkspaceSuiteEngine} from '../../src/main/orchestration/workspace-suite-engine.ts';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import {initChiefThreadSchema} from '../../src/main/persistence/chief-thread-schema.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {
  planningFiles,
  runParallelCodebaseGrounding,
} from '../../src/main/spec-workflow/codebase-grounding.ts';
import {
  parseAnnotationVotes,
  citationRecheckTarget,
  draftReviewFindings,
  listDocAnnotations,
  createDocAnnotation,
  voteOnDocAnnotation,
} from '../../src/main/spec-workflow/doc-review-annotations.ts';
import {parseDocFrontmatter} from '../../src/main/spec-workflow/doc-consistency-gate.ts';
import {
  SpecWorkflowService,
  type TaskProjectionAdapter,
} from '../../src/main/spec-workflow/spec-workflow-service.ts';
import {
  parseBotCritiqueReply,
  validateChangeId,
} from '../../src/shared/spec-workflow.ts';
import type {EngineeringTaskRecord} from '../../src/shared/workspace-suite-types.ts';

function createMemoryTaskAdapter(): TaskProjectionAdapter {
  const tasks: EngineeringTaskRecord[] = [];
  let seq = 1;
  return {
    listTasks: () => tasks,
    createTask(
      input: Parameters<TaskProjectionAdapter['createTask']>[0],
    ): EngineeringTaskRecord {
      const now = new Date().toISOString();
      const rec: EngineeringTaskRecord = {
        id: `task-${seq++}`,
        sessionId: input.sessionId ?? null,
        title: input.title,
        description: input.description ?? '',
        status: input.status ?? 'open',
        priority: input.priority ?? 'high',
        assigneeName: input.assigneeName ?? 'core-builder',
        assigneeVendor: input.assigneeVendor ?? 'codex',
        linkedEntityType: input.linkedEntityType ?? null,
        linkedEntityId: input.linkedEntityId ?? null,
        linkedEntityLabel: input.linkedEntityLabel ?? '',
        repoLabel: input.repoLabel ?? '',
        dueLabel: input.dueLabel ?? '',
        repoPath: input.workspacePath ?? null,
        verifyCommand: null,
        proposedPaths: [],
        authorizedPaths: [],
        dispatchStatus: 'idle',
        dispatchOutput: '',
        dispatchRun: null,
        createdAt: now,
        updatedAt: now,
      };
      tasks.push(rec);
      return rec;
    },
  };
}

test('Parallel codebase grounding handles non-Git workspace safely and rejects path traversal changeIds', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'harnessless-ground-'));
  try {
    mkdirSync(join(ws, 'src'), {recursive: true});
    mkdirSync(join(ws, 'tests'), {recursive: true});
    writeFileSync(
      join(ws, 'package.json'),
      JSON.stringify({
        name: 'sample-target-app',
        scripts: {build: 'tsc', test: 'node --test'},
        devDependencies: {typescript: '^5.8.0'},
      }),
      'utf8',
    );
    writeFileSync(join(ws, 'tests', 'smoke.test.ts'), 'export {};\n', 'utf8');

    mkdirSync(join(ws, '.private'));
    writeFileSync(join(ws, '.private', 'hidden.ts'), '');
    writeFileSync(join(ws, 'src', 'credentials.py'), '');
    writeFileSync(join(ws, 'src', 'reader.py'), 'print("private contents")');
    writeFileSync(join(ws, '展厅.html'), '');
    assert.deepEqual((await planningFiles(ws)).sort(), [
      'package.json',
      'src/reader.py',
      'tests/smoke.test.ts',
      '展厅.html',
    ]);
    const report = await runParallelCodebaseGrounding(ws);
    assert.equal(report.probes.testsAndVcs.isGitRepo, false);
    assert.equal(report.probes.testsAndVcs.testFileCount, 1);
    assert.equal(
      report.probes.stackAndScripts.packageName,
      'sample-target-app',
    );
    assert.ok(report.probes.stackAndScripts.ecosystem.includes('TypeScript'));
    assert.ok(report.evidenceItems.length >= 5);
    assert.ok(
      report.risks.some(r => r.includes('CONSTRAINTS.md')),
      'Should flag missing baseline docs',
    );

    assert.throws(() => validateChangeId('../escape'), /Invalid changeId/);
    assert.throws(() => validateChangeId('a/b'), /Invalid changeId/);
    assert.throws(() => validateChangeId('a\\b'), /Invalid changeId/);
    assert.equal(
      validateChangeId('chg-2026-12-04-safe'),
      'chg-2026-12-04-safe',
    );
  } finally {
    await rm(ws, {recursive: true, force: true});
  }
});

test('Requirement-to-Spec closed loop enforces BotGroup blocking review, freeze SHA-256 drift detection, and idempotent task handoff', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-specwf-'));
  const targetWs = join(scratch, 'target-project');
  const dataDir = join(scratch, 'data');
  mkdirSync(join(targetWs, 'src'), {recursive: true});
  mkdirSync(dataDir, {recursive: true});
  writeFileSync(
    join(targetWs, 'package.json'),
    JSON.stringify({
      name: 'disk-sentry-demo',
      scripts: {test: 'node --test'},
      dependencies: {react: '^19.0.0'},
    }),
    'utf8',
  );

  const db = new DatabaseSync(join(dataDir, 'specwf.sqlite'));
  try {
    const botWorkspaces = new BotWorkspaceStore(dataDir);
    for (const bot of botWorkspaces.list()) {
      botWorkspaces.update(bot.id, {primaryCli: 'codex', model: 'gpt-6.1-sol'});
    }
    writeFileSync(
      join(targetWs, 'src/scanner.ts'),
      'export const deadlineMs = 30000;',
    );
    const specPath = join(targetWs, 'docs/changes/chg-scan-timeout/spec.md');

    let changeDuringReview = false;
    let incomplete = true;
    const botGroups: BotGroupRuntime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async input => {
          if (input.agentId === 'chief-supervisor') {
            const reviewed = await service.runBotGroupReview(started.id);
            return {
              mode: 'live-cli',
              providerName: 'codex',
              modelLabel: 'codex · gpt-6.1-sol',
              text: reviewed.reviewRounds.at(-1)!.outcome,
            };
          }
          if (changeDuringReview) {
            changeDuringReview = false;
            writeFileSync(
              specPath,
              readFileSync(specPath, 'utf8') + '\nChanged during review\n',
            );
          }
          assert.equal(input.cwd, targetWs);
          assert.equal(input.readOnly, true);
          assert.equal(input.enableTools, true);
          assert.equal(input.scopedWorktree, true);
          assert.equal(input.persistSession, false);
          assert.equal(input.resumeSessionId, undefined);
          assert.equal(input.modelOverride, 'gpt-6.1-sol');
          const modelLabel = 'codex · gpt-6.1-sol';
          const receipt = {
            mode: 'live-cli' as const,
            providerName: 'codex',
            modelLabel,
          };
          const spec = readFileSync(
            join(input.cwd, 'docs/changes/chg-scan-timeout/spec.md'),
            'utf8',
          );
          if (spec.includes('Deadline: 0 ms')) {
            assert.match(
              readFileSync(join(input.cwd, 'src/scanner.ts'), 'utf8'),
              /deadlineMs = 30000/,
            );
            if (input.agentId === 'independent-critic') {
              return {
                text: '- [BLOCKING] [spec.md] src/scanner.ts:1 defines a 30000 ms deadline; spec.md requires 0 ms.',
                ...receipt,
              };
            }
            if (input.agentId === 'architect-lead') {
              return {
                text: '- [ADVISORY] [tasks.md] Keep file-index write transactional.',
                ...receipt,
              };
            }
            return {text: 'APPROVE', ...receipt};
          }
          const items = listDocAnnotations(targetWs).annotations.filter(
            a =>
              a.status === 'open' &&
              a.severity === 'blocking' &&
              a.filePath.endsWith('chg-scan-timeout/spec.md'),
          );
          const lines = items.map(a => {
            assert.ok(input.userPrompt.includes(a.id));
            const critic = input.agentId === 'independent-critic';
            return (
              'REVIEW_VOTE ' +
              JSON.stringify({
                id: a.id,
                stance: critic && a.id === 'ANN-6' ? 'disagree' : 'agree',
                note: 'spec.md now matches scanner.ts:1',
                quote:
                  incomplete && critic && a.id === 'ANN-5'
                    ? 'invalid evidence'
                    : 'Deadline: 30000 ms',
              })
            );
          });
          const extra =
            incomplete && input.agentId === 'architect-lead'
              ? '- [BLOCKING] [spec.md] Confirm the retry deadline against scanner.ts.'
              : 'APPROVE';
          return {text: [...lines, extra].join('\n'), ...receipt};
        },
      },
    });

    const service = new SpecWorkflowService({
      db,
      botWorkspaces,
      botGroups,
    });

    // Register an existing change without overwriting its documents.
    existingChange(targetWs, 'chg-scan-timeout', [
      'Enforce 30s scan cancellation boundary',
      'Persist checkpoint cursor in SQLite',
    ]);
    const started = await service.startWorkflow({
      workspacePath: targetWs,
      changeId: 'chg-scan-timeout',
      repoId: 'scan-repo',
      rawRequest: 'Add bounded scan timeout and SQLite progress checkpoint',
      requirements: [
        {
          reqId: 'REQ-01',
          title: 'Enforce 30s scan cancellation boundary',
          deltaKind: 'ADDED',
          detail: 'Abort scan worker cleanly when elapsed time exceeds 30s',
          owner: 'core-builder',
          verificationCheck:
            'Run scan CLI with 1s test timeout fixture and assert clean abort exit code 0.',
        },
        {
          reqId: 'REQ-02',
          title: 'Persist checkpoint cursor in SQLite',
          deltaKind: 'ADDED',
          detail:
            'Resume interrupted directory scan from last committed cursor',
          owner: 'core-builder',
          verificationCheck:
            'Query sandbox SQLite checkpoints table after restart and assert cursor persisted.',
        },
      ],
      humanDecisionsNeeded: [
        {
          topic: 'Default timeout',
          question: 'Should default timeout be 30s or 60s?',
        },
      ],
    });

    assert.equal(started.status, 'awaiting_human');
    assert.equal(
      started.consistencyReport?.ok,
      true,
      JSON.stringify(started.consistencyReport?.issues ?? []),
    );
    for (const rel of [
      'docs/changes/chg-scan-timeout/proposal.md',
      'docs/changes/chg-scan-timeout/prd.md',
      'docs/changes/chg-scan-timeout/spec.md',
      'docs/changes/chg-scan-timeout/tasks.md',
      'docs/changes/chg-scan-timeout/test.md',
    ]) {
      assert.equal(existsSync(join(targetWs, rel)), true, `Missing ${rel}`);
    }

    // Cannot freeze before human decision & BotGroup review
    assert.throws(() => service.freezeWorkflow(started.id), /unresolved human/);

    const originalDraft = readFileSync(specPath, 'utf8');
    changeDuringReview = true;
    await assert.rejects(
      service.runBotGroupReview(started.id),
      /updated during review/,
    );
    assert.equal(service.getWorkflow(started.id).status, 'awaiting_human');
    writeFileSync(specPath, originalDraft);

    // 2. Round 1 zero-history BotGroup review raises a blocking finding
    writeFileSync(
      specPath,
      readFileSync(specPath, 'utf8') + '\nDeadline: 0 ms\n',
    );
    const request = await botGroups.sendMessage({
      groupId: botGroups.openHome('chief-supervisor', targetWs).id,
      text: 'Run the formal review.',
    });
    const [receipt] = await botGroups.waitForMessageTurns(
      request.message.id,
      10000,
    );
    assert.equal(receipt?.reply, 'changes_requested');
    const afterRound1 = service.getWorkflow(started.id);
    assert.ok(afterRound1.reviewGroupId);
    assert.equal(afterRound1.reviewRounds.length, 1);
    assert.equal(afterRound1.reviewRounds[0]!.outcome, 'changes_requested');
    assert.equal(afterRound1.reviewRounds[0]!.blockingCount, 1);
    assert.equal(afterRound1.reviewRounds[0]!.advisoryCount, 1);
    assert.equal(afterRound1.reviewRounds[0]!.crossVendor, false);

    const blocking = afterRound1.critiqueFindings.find(
      f => f.severity === 'blocking',
    );
    assert.ok(blocking);

    // Resolve human question only -> still blocked by unresolved blocking critique!
    service.submitDecision(started.id, {
      answers: {'OQ-H1': 'Use 30s default timeout with user override.'},
      confirmSpec: true,
    });
    assert.throws(() => service.freezeWorkflow(started.id), /阻塞级文档批注/);
    const annotation = listDocAnnotations(targetWs).annotations.find(
      item => item.severity === 'blocking',
    )!;
    const correctedSpec =
      readFileSync(specPath, 'utf8').replace('Deadline: 0 ms', '').trimEnd() +
      '\nDeadline: 30000 ms\n';
    writeFileSync(specPath, correctedSpec);
    for (let index = 1; index <= 6; index++) {
      const item = createDocAnnotation(targetWs, {
        id: 'ANN-' + index,
        filePath: annotation.filePath,
        severity: 'blocking',
        raisedById: 'pm-analyst',
        raisedByName: 'PM',
        claim: 'Check scanner deadline ' + index,
      });
      if (index <= 2)
        voteOnDocAnnotation(targetWs, item.id, {
          role: 'human',
          actorId: 'human',
          actorName: 'Human',
          stance: 'agree',
          note: 'keep this vote',
        });
    }
    createDocAnnotation(targetWs, {
      filePath: 'docs/changes/chg-scan-timeout-other/spec.md',
      severity: 'blocking',
      raisedById: 'pm-analyst',
      raisedByName: 'PM',
      claim: 'Separate package',
    });
    const checked = await service.prepareFreeze(started.id);
    assert.equal(checked.reviewRounds.at(-1)?.outcome, 'changes_requested');
    assert.equal(
      checked.critiqueFindings.filter(
        f => f.severity === 'blocking' && f.status === 'open',
      ).length,
      1,
    );
    assert.equal(
      checked.critiqueFindings.find(f => f.id === blocking.id)?.status,
      'resolved',
    );
    const results = listDocAnnotations(targetWs).annotations;
    assert.equal(results.filter(a => a.status === 'resolved').length, 5);
    assert.equal(
      results.filter(a => a.votes.some(v => v.note === 'keep this vote'))
        .length,
      2,
    );
    assert.deepEqual(
      results
        .find(a => a.id === annotation.id)
        ?.votes.map(v => v.role)
        .sort(),
      ['architect', 'critic', 'pm', 'qa'],
    );
    assert.throws(() => service.freezeWorkflow(started.id), /阻塞级文档批注/);
    const first = service.reviewCards(targetWs)[0]!;
    assert.deepEqual(
      first.annotations.filter(a => a.needsDecision).map(a => a.id),
      ['ANN-6'],
    );
    incomplete = false;
    await service.decideReview(targetWs, {...first, action: 'review'});
    await assert.rejects(
      service.decideReview(targetWs, {
        ...first,
        annotationId: 'ANN-6',
        action: 'resolved',
        note: 'Stale',
      }),
      /状态已变更/,
    );
    const card = service.reviewCards(targetWs)[0]!;
    assert.equal(card.annotations.length, 1);
    assert.equal(readFileSync(specPath, 'utf8'), correctedSpec);
    const decision = await service.decideReview(targetWs, {
      ...card,
      annotationId: 'ANN-6',
      action: 'resolved',
      note: 'Verified the timeout against scanner.ts.',
    });
    assert.equal(decision.status, 'frozen');
    assert.equal(listDocAnnotations(targetWs).gate.openBlockingCount, 1);

    // 4. Freeze -> all 7 docs (including design.md) become status=frozen with SHA-256 manifest
    const frozen = service.freezeWorkflow(started.id);
    assert.equal(frozen.status, 'frozen');
    assert.equal(frozen.integrity?.ok, true);
    assert.equal(frozen.freezeManifest?.files.length, 7);
    const frozenSpec = readFileSync(
      join(targetWs, 'docs/changes/chg-scan-timeout/spec.md'),
      'utf8',
    );
    assert.equal(parseDocFrontmatter(frozenSpec).frontmatter?.status, 'frozen');

    const readyBeforeTamper = service.checkDispatchReadiness(
      targetWs,
      'chg-scan-timeout',
    );
    assert.equal(readyBeforeTamper.ready, true);

    // 5. Tamper frozen spec.md on disk -> drift immediately detected and blocks handoff!
    writeFileSync(
      join(targetWs, 'docs/changes/chg-scan-timeout/spec.md'),
      `${frozenSpec}\n- Unreviewed ad-hoc scope creep\n`,
      'utf8',
    );
    const readinessAfterTamper = service.checkDispatchReadiness(
      targetWs,
      'chg-scan-timeout',
    );
    assert.equal(readinessAfterTamper.ready, false);
    assert.equal(readinessAfterTamper.integrity?.status, 'drifted');
    assert.deepEqual(readinessAfterTamper.integrity?.modifiedFiles, [
      'docs/changes/chg-scan-timeout/spec.md',
    ]);

    const taskAdapter = createMemoryTaskAdapter();
    assert.throws(
      () => service.handoffToTasks(started.id, taskAdapter),
      /drifted/,
    );

    assert.throws(() => service.freezeWorkflow(started.id), /drifted/);
    service.reviseWorkflow(started.id, {bumpVersion: true});
    await service.runBotGroupReview(started.id);
    await service.runBotGroupReview(started.id, {
      reviewStage: 'tasks_and_test',
    });
    assert.throws(() => service.freezeWorkflow(started.id), /human sign-off/);
    service.submitDecision(started.id, {confirmSpec: true});
    service.freezeWorkflow(started.id);
    taskAdapter.createTask({
      title: '[T1] Other project',
      workspacePath: scratch,
      proposedPaths: [],
      linkedEntityType: 'change_spec',
      linkedEntityId: 'chg-scan-timeout',
    });
    const firstHandoff = service.handoffToTasks(started.id, taskAdapter);
    assert.equal(firstHandoff.createdCount, 2);
    assert.equal(firstHandoff.reusedCount, 0);
    assert.equal(firstHandoff.workflow.status, 'handed_off');
    const handoffReceipt = {
      ok: true,
      status: firstHandoff.workflow.status,
      workflowId: started.id,
      changeId: started.changeId,
      handedOffTaskCount: firstHandoff.tasks.length,
      taskIds: firstHandoff.tasks.map(task => task.id),
      taskBindings: firstHandoff.workflow.taskBindings,
    };
    const lateHandoff = (
      changes: object,
      current = service.store.get(started.id)!,
    ) =>
      settledWorkflowResult(
        {status: 'fulfilled', value: {...handoffReceipt, ...changes}},
        'spec_workflow_run',
        true,
        current,
      );
    assert.equal(lateHandoff({})?.workflowId, started.id);
    assert.equal(lateHandoff({workflowId: 'another'}), undefined);
    assert.equal(lateHandoff({taskIds: ['task-1', 'task-1']}), undefined);
    assert.equal(lateHandoff({ok: false}), undefined);
    assert.equal(
      lateHandoff({}, {...firstHandoff.workflow, humanConfirmed: false}),
      undefined,
    );
    assert.equal(
      lateHandoff({
        taskBindings: firstHandoff.workflow.taskBindings!.map(b => ({
          ...b,
          frozenAt: 'older',
        })),
      }),
      undefined,
    );
    assert.equal(taskAdapter.listTasks().length, 3);
    assert.equal(firstHandoff.tasks[0]!.linkedEntityType, 'change_spec');
    assert.equal(firstHandoff.tasks[0]!.linkedEntityId, 'chg-scan-timeout');

    Object.assign(firstHandoff.tasks[0]!, {
      title: 'Renamed without a task prefix',
    });
    const secondHandoff = service.handoffToTasks(started.id, taskAdapter);
    assert.equal(secondHandoff.createdCount, 0);
    assert.equal(secondHandoff.reusedCount, 2);
    assert.equal(taskAdapter.listTasks().length, 3);

    const orch = new OrchestrationStore(db);
    initChiefThreadSchema(db);
    db.exec(
      "CREATE TABLE v4_master_sessions(id TEXT PRIMARY KEY); INSERT INTO v4_master_sessions VALUES('scan')",
    );
    const run = orch.createRun({sessionId: 'scan', objective: 'scan'});
    const task = orch.createTask({
      runId: run.id,
      title: 'scan',
      spec: 'scan',
      quality: {workflowId: started.id, stage: 'coding'},
    });
    orch.qualityAdmission = () => {};
    const {dispatch, dispatchCapability} = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'codex',
      assigneeHandle: 'core-builder',
      immediateStart: true,
      frozenCard: {
        repo: 'scan-repo',
        workflow: started.id,
        card: 'task-2',
        fingerprint: 'prior',
        owner: 'core-builder',
        lane: 'business',
      },
    });
    db.prepare(
      "INSERT INTO chief_threads(id,session_id,source_session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,orca_task_id,dispatch_id) VALUES('worker','scan','scan','scan-repo','core-builder','scan','scan','single_worker','ready','[]','now',?,?)",
    ).run(task.id, dispatch.id);
    db.prepare(
      "INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES('worker','frozen-task-binding',?,'2025-01-01T00:00:00.000Z')",
    ).run(
      JSON.stringify({
        code: 'T1',
        workflowId: started.id,
        taskId: 'task-2',
        frozenAt: '2025-01-01T00:00:00.000Z',
      }),
    );
    const handoff = () =>
      service.handoffToTasks(started.id, taskAdapter, {sessionId: 'scan'});
    assert.throws(handoff, /still active/);
    orch.settleWorkerReport({
      dispatchCapability,
      taskId: task.id,
      dispatchId: dispatch.id,
      outcome: 'failed',
      result: {reason: 'obsolete scope'},
    });
    const recovered = handoff();
    assert.deepEqual(recovered.workflow.handedOffTaskIds, ['task-4', 'task-3']);
    assert.equal(
      recovered.workflow.freezeManifest?.frozenAt,
      secondHandoff.workflow.freezeManifest?.frozenAt,
    );
    assert.equal(handoff().createdCount, 0);
    assert.equal(orch.getDispatch(dispatch.id)?.status, 'failed');
  } finally {
    db.close();
    await rm(scratch, {recursive: true, force: true});
  }
});

test('Live HTTP /api/v4/orchestration/req/* routes persist workflows across queries', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-specwf-http-'));
  const dataDir = join(scratch, 'data');
  const targetWs = join(scratch, 'repo');
  mkdirSync(join(targetWs, 'src'), {recursive: true});
  const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    const headers = {
      Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
      'Content-Type': 'application/json',
    };

    const groundRes = await fetch(
      `${runtime.httpServer.apiBaseUrl}/api/v4/orchestration/req/ground`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({workspacePath: targetWs}),
      },
    );
    assert.equal(groundRes.status, 200);
    const groundJson = (await groundRes.json()) as {
      grounding: {projectName: string; evidenceItems: unknown[]};
    };
    assert.equal(groundJson.grounding.projectName, 'repo');
    assert.ok(groundJson.grounding.evidenceItems.length >= 5);

    const createRes = await fetch(
      `${runtime.httpServer.apiBaseUrl}/api/v4/orchestration/req/workflows`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspacePath: targetWs,
          changeId: 'chg-http-smoke',
          rawRequest: 'Expose deterministic health summary endpoint',
        }),
      },
    );
    assert.equal(createRes.status, 200);
    const {workflow} = (await createRes.json()) as {
      workflow: {id: string; changeId: string};
    };
    assert.equal(workflow.changeId, 'chg-http-smoke');
    for (const name of ['proposal', 'prd', 'design', 'spec', 'tasks', 'test']) {
      assert.equal(
        existsSync(join(targetWs, 'docs/changes/chg-http-smoke', name + '.md')),
        false,
      );
    }

    const listRes = await fetch(
      `${runtime.httpServer.apiBaseUrl}/api/v4/orchestration/req/workflows?workspacePath=${encodeURIComponent(targetWs)}`,
      {headers},
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {workflows: Array<{id: string}>};
    assert.equal(listJson.workflows.length, 1);
    assert.equal(listJson.workflows[0]!.id, workflow.id);

    const readinessRes = await fetch(
      `${runtime.httpServer.apiBaseUrl}/api/v4/orchestration/req/readiness?workspacePath=${encodeURIComponent(targetWs)}&changeId=chg-http-smoke`,
      {headers},
    );
    assert.equal(readinessRes.status, 200);
    const readinessJson = (await readinessRes.json()) as {
      readiness: {ready: boolean; reason: string};
    };
    assert.equal(readinessJson.readiness.ready, false);
    assert.ok(readinessJson.readiness.reason.includes('not frozen'));
  } finally {
    await runtime.stop();
    await rm(scratch, {recursive: true, force: true});
  }
});

test('Task dispatch enforces spec freeze drift gate, preserves real errors, and records execution without accepting a task', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-dispatch-gate-'));
  const targetWs = join(scratch, 'target-app');
  const dataDir = join(scratch, 'data');
  mkdirSync(join(targetWs, 'src'), {recursive: true});
  mkdirSync(dataDir, {recursive: true});
  writeFileSync(
    join(targetWs, 'src', 'index.ts'),
    'export const x = 1;\n',
    'utf8',
  );
  writeFileSync(
    join(targetWs, 'package.json'),
    JSON.stringify({name: 'target-app', scripts: {test: 'node --test'}}),
    'utf8',
  );

  const store = new ForgeStore(join(dataDir, 'gate.sqlite'));
  try {
    const botWorkspaces = new BotWorkspaceStore(dataDir);
    botWorkspaces.update('pm-analyst', {model: 'opencode-go/glm-5.3-flash'});
    botWorkspaces.update('independent-critic', {model: 'gpt-6-luna'});
    const botGroups = new BotGroupRuntime({
      db: store.db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw new Error('stub');
        },
      },
      invokeMember: async input => ({
        text: 'APPROVE',
        modelLabel: input.bot.model || 'test',
      }),
    });
    const specService = new SpecWorkflowService({
      db: store.db,
      botWorkspaces,
      botGroups,
    });

    existingChange(targetWs, 'chg-receipt-loop', [
      'Implement deterministic receipt loop',
    ]);
    const wf = await specService.startWorkflow({
      workspacePath: targetWs,
      changeId: 'chg-receipt-loop',
      rawRequest: 'Implement deterministic receipt loop',
    });
    await specService.runBotGroupReview(wf.id, {reviewStage: 'spec'});
    await specService.runBotGroupReview(wf.id);
    specService.freezeWorkflow(wf.id);

    const hub = store.createHub({
      name: 'Target Hub',
      rootPath: targetWs,
      description: 'Gate verification',
      permissionTier: 'supervised',
    });
    const repo = store.registerRepository({
      hubId: hub.id,
      name: 'target-app',
      localPath: targetWs,
      defaultBranch: 'main',
      boundedContext: 'core',
      contractSummary: 'Target app contract',
      tier: 'service',
      verifyCommand: 'npm run test',
    });
    const session = store.v4.createSession({
      hubId: hub.id,
      repoId: repo.id,
      workspacePath: targetWs,
      title: 'Target App',
      mode: 'team',
      executionMode: 'local',
    });

    let shouldThrow = false;
    const fakeTaskBot = {
      runTaskEdit: async ({onStart}: {readonly onStart: () => void}) => {
        onStart();
        if (shouldThrow) {
          throw new Error('EACCES: isolated runner denied write');
        }
        return {
          status: 'done' as const,
          modelLabel: 'codex · gpt-6-luna',
          content: 'npm run test exited 0 (4/4 pass)',
          artifact: {
            kind: 'scoped_edit' as const,
            files: ['src/index.ts'],
            summary: 'Updated src/index.ts',
            diff: '',
            verifyCommand: 'npm run test',
            verifyOutput: '4/4 pass',
          },
        };
      },
    };

    const suiteEngine = new WorkspaceSuiteEngine(
      store,
      targetWs,
      undefined,
      fakeTaskBot as never,
      undefined,
      {
        checkReadiness: (ws, cid, taskId) =>
          specService.checkDispatchReadiness(ws, cid, taskId),
        recordExecutionReceipt: r => specService.recordExecutionReceipt(r),
      },
    );

    const handoff = specService.handoffToTasks(
      wf.id,
      {
        listTasks: () => store.suite.listTasks(),
        createTask: input => suiteEngine.createTask(input),
      },
      {sessionId: session.id},
    );
    assert.equal(handoff.tasks.length, 1);
    const task = handoff.tasks[0]!;

    // 1. Tamper spec.md -> dispatchTask MUST block with 409 CONFLICT
    const specFile = join(targetWs, 'docs/changes/chg-receipt-loop/spec.md');
    const cleanSpec = readFileSync(specFile, 'utf8');
    writeFileSync(specFile, `${cleanSpec}\n- Unfrozen edit\n`, 'utf8');

    await assert.rejects(
      () =>
        suiteEngine.dispatchTask(task.id, {
          expectedRunId: null,
          sessionId: session.id,
          repoId: repo.id,
          fileScope: ['src/index.ts'],
          language: 'en',
        }),
      /Spec freeze gate blocked dispatch/,
    );

    // 2. Restore spec.md & re-freeze -> verify real error is NOT swallowed when runner throws
    writeFileSync(specFile, cleanSpec, 'utf8');
    specService.freezeWorkflow(wf.id);
    shouldThrow = true;
    const failedTask = await suiteEngine.dispatchTask(task.id, {
      expectedRunId: null,
      sessionId: session.id,
      repoId: repo.id,
      fileScope: ['src/index.ts'],
      language: 'en',
    });
    assert.equal(failedTask.dispatchStatus, 'failed');
    assert.ok(
      failedTask.dispatchOutput.includes(
        'EACCES: isolated runner denied write',
      ),
      `Expected preserved error message, got: ${failedTask.dispatchOutput}`,
    );

    // A renamed task still uses its frozen binding.
    shouldThrow = false;
    store.suite.updateTask(task.id, {title: 'Renamed without a task prefix'});
    store.db
      .exec(`CREATE TEMP TRIGGER fail_receipt_commit BEFORE UPDATE ON req_spec_workflows
    WHEN json_extract(old.record_json,'$.pendingReceipt') IS NOT NULL AND json_extract(new.record_json,'$.pendingReceipt') IS NULL
    BEGIN SELECT RAISE(ABORT, 'interrupted receipt'); END`);
    await assert.rejects(
      suiteEngine.dispatchTask(task.id, {
        expectedRunId: failedTask.dispatchRun?.id ?? null,
        sessionId: session.id,
        repoId: repo.id,
        fileScope: ['src/index.ts'],
        language: 'en',
      }),
      /interrupted receipt/,
    );
    store.db.exec('DROP TRIGGER fail_receipt_commit');
    const verifiedTask = store.suite.getTask(task.id)!;
    assert.equal(verifiedTask.dispatchStatus, 'verified');
    assert.equal(specService.getWorkflow(wf.id).integrity?.ok, true);

    const evidenceText = readFileSync(
      join(targetWs, 'docs/changes/chg-receipt-loop/evidence.md'),
      'utf8',
    );
    assert.ok(evidenceText.includes('## Execution & Verification Receipts'));
    assert.ok(evidenceText.includes(verifiedTask.dispatchRun!.id));
    assert.ok(evidenceText.includes('verified'));

    const tasksText = readFileSync(
      join(targetWs, 'docs/changes/chg-receipt-loop/tasks.md'),
      'utf8',
    );
    assert.ok(
      tasksText.includes('- [ ] **T1**'),
      'Execution alone cannot approve T1',
    );

    // Legitimate receipt write-back must NOT break freeze integrity!
    const readinessAfterReceipt = specService.checkDispatchReadiness(
      targetWs,
      'chg-receipt-loop',
    );
    assert.equal(
      readinessAfterReceipt.ready,
      true,
      readinessAfterReceipt.reason,
    );

    // Idempotent duplicate receipt write-back must deduplicate
    const dup = specService.recordExecutionReceipt({
      workspacePath: targetWs,
      changeId: 'chg-receipt-loop',
      taskTitle: task.title,
      runId: verifiedTask.dispatchRun!.id,
      status: 'verified',
      modelLabel: 'codex · gpt-6-luna',
      verifyCommand: 'npm run test',
      fileScope: ['src/index.ts'],
      outputExcerpt: 'duplicate',
      completedAt: new Date().toISOString(),
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.recorded, false);
    const tasksPath = join(targetWs, 'docs/changes/chg-receipt-loop/tasks.md');
    writeFileSync(tasksPath, tasksText + '\nUnreviewed change\n');
    assert.throws(
      () =>
        specService.recordExecutionReceipt({
          workspacePath: targetWs,
          changeId: 'chg-receipt-loop',
          taskTitle: task.title,
          runId: 'next-run',
          status: 'verified',
          modelLabel: 'local',
          verifyCommand: null,
          fileScope: [],
          outputExcerpt: '',
          completedAt: new Date().toISOString(),
        }),
      /drifted/,
    );
    assert.equal(
      readFileSync(
        join(targetWs, 'docs/changes/chg-receipt-loop/evidence.md'),
        'utf8',
      ),
      evidenceText,
    );
    assert.equal(specService.getWorkflow(wf.id).integrity?.ok, false);
  } finally {
    store.close();
    await rm(scratch, {recursive: true, force: true});
  }
});

test('parseBotCritiqueReply extracts backtick, bold, numbered, heading, and Chinese critique lines while preserving inline code', () => {
  let seq = 1;
  const replyText = [
    '`[BLOCKING] [spec.md]` `scanDir` lacks dry-run guard before deletion in `src/scanner.ts:1`',
    '- **[BLOCKING]** [prd.md] — missing rollback acceptance criteria',
    '1. [ADVISORY] (test.md): add concurrent traversal test',
    '- [阻塞] [tasks.md] 未声明隔离工作树验证步骤',
    '### [建议] 补充错误码映射说明',
  ].join('\n');

  const findings = parseBotCritiqueReply({
    round: 1,
    authorBotId: 'independent-critic',
    authorBotName: '独立审校 Bot',
    modelLabel: 'pi · opencode-go/glm-5.3-flash',
    replyText,
    nextIndex: () => seq++,
    timestamp: '2026-12-04T00:00:00.000Z',
  });

  assert.equal(findings.length, 5);
  assert.equal(findings[0]!.severity, 'blocking');
  assert.equal(findings[0]!.targetDoc, 'spec.md');
  assert.ok(findings[0]!.summary.startsWith('`scanDir`'));
  assert.equal(findings[0]!.citation, 'src/scanner.ts:1');

  assert.equal(findings[1]!.severity, 'blocking');
  assert.equal(findings[1]!.targetDoc, 'prd.md');

  assert.equal(findings[2]!.severity, 'advisory');
  assert.equal(findings[2]!.targetDoc, 'test.md');

  assert.equal(findings[3]!.severity, 'blocking');
  assert.equal(findings[3]!.targetDoc, 'tasks.md');

  assert.equal(findings[4]!.severity, 'advisory');
  assert.equal(findings[4]!.targetDoc, 'spec.md');
});

test('review contracts keep union types and shell pipes inside evidence, never shift the owner', () => {
  let seq = 1;
  const fields = [
    'technical',
    'REQ-03',
    'Call `save(input: V1 | V2): Result` and `cat file | check`',
    'Pass ``a`b|c`` to the old reader',
    'Lost record',
    'Breaks reload',
    'Handle both versions',
    'Reload the same record',
    'architect-lead',
  ];
  const row = (evidence: string) =>
    '[BLOCKING] [design.md#L4] ' +
    fields.map((v, i) => (i === 2 ? evidence : v)).join(' | ');
  const [valid, escaped, ambiguous, unfinished, shifted] =
    parseBotCritiqueReply({
      round: 1,
      authorBotId: 'independent-critic',
      authorBotName: 'critic',
      modelLabel: 'fixture',
      nextIndex: () => seq++,
      timestamp: '2026-12-28T00:00:00.000Z',
      replyText: [
        ...[fields[2]!, 'a\\|b', 'a | b', '`a|b'].map(row),
        row('AC-03').replace(
          'technical | REQ-03 | AC-03',
          'AC-03 | test | REQ-03',
        ),
      ].join('\n'),
    });
  assert.deepEqual(Object.values(valid!.contract!), fields);
  assert.equal(escaped?.contract?.owner, 'architect-lead');
  for (const f of [ambiguous, unfinished, shifted]) {
    assert.ok(f);
    assert.equal(f.severity, 'blocking');
    assert.equal(f.contract, undefined);
    assert.ok(f.summary.endsWith('architect-lead'));
  }
});

test('T1 merges one repair, requires fresh votes and retires an older optional QA revision on a new snapshot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-compact-review-'));
  const workspacePath = join(root, 'project');
  const db = new DatabaseSync(':memory:');
  try {
    const request = 'Show the remaining time. 任务与测试阶段最多修订 2 次';
    existingChange(workspacePath, 'timer', [request]);
    const path = join(workspacePath, 'docs/changes/timer/test.md');
    const botWorkspaces = new BotWorkspaceStore(root);
    for (const id of [
      'pm-analyst',
      'independent-critic',
      'qa-visual-verifier',
    ]) {
      botWorkspaces.update(id, {
        primaryCli: 'pi',
        model: 'opencode-go/glm-5.3-flash',
        status: 'enabled',
      });
    }
    let reviewingTasks = false;
    let annotationId = '';
    let quote = '';
    let nextPmQuote: string | undefined;
    const botGroups = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {} as never,
      invokeMember: async ({bot, operationId}) => {
        if (!reviewingTasks)
          return {
            text: 'APPROVE',
            modelLabel: 'pi · opencode-go/glm-5.3-flash',
          };
        const cited = bot.id === 'pm-analyst' ? (nextPmQuote ?? quote) : quote;
        if (bot.id === 'pm-analyst') nextPmQuote = undefined;
        const text = !annotationId
          ? '[BLOCKING] [test.md#L13] 已有用户会话时直接打开默认浏览器可能复用个人配置并修改历史，' +
            (bot.id === 'pm-analyst' ? '影响用户' : '无法隔离') +
            ' | 复用配置 | 使用 `--user-data-dir`'
          : 'REVIEW_VOTE ' +
            JSON.stringify({
              id: annotationId,
              stance: bot.id === 'qa-visual-verifier' ? 'revise' : 'agree',
              note: 'Check the isolated session in test.md.',
              quote: cited,
            }) +
            '\nAPPROVE';
        return {
          text,
          modelLabel: 'pi · opencode-go/glm-5.3-flash',
          actualModelLabel: 'pi · opencode-go/glm-5.3-flash',
          providerSessionId: operationId,
        };
      },
    });
    const service = new SpecWorkflowService({db, botWorkspaces, botGroups});
    const wf = await service.startWorkflow({
      workspacePath,
      changeId: 'timer',
      rawRequest: request,
    });
    assert.equal(wf.triage?.tier, 'T1');
    await service.runBotGroupReview(wf.id, {reviewStage: 'spec'});
    reviewingTasks = true;
    const first = await service.runBotGroupReview(wf.id);
    assert.equal(first.reviewRounds[1]?.blockingCount, 1);
    assert.equal(first.critiqueFindings.length, 1);
    assert.deepEqual(
      service.reviewAssignments({...first, rawRequest: 'Changed scope'}),
      [],
    );
    assert.deepEqual(
      service.reviewAssignments(first).map(job => job.file),
      ['docs/changes/timer/test.md'],
    );
    const unchanged = await service.runBotGroupReview(wf.id, {
      skipUnchangedRejection: true,
    });
    assert.equal(unchanged.reviewRounds.length, 2);
    assert.equal(unchanged.status, 'changes_requested');
    annotationId = first.critiqueFindings[0]!.annotationId!;
    quote = 'Isolate browser storage';
    writeFileSync(path, readFileSync(path, 'utf8') + quote);
    service.reviseWorkflow(wf.id, {
      resolveFindings: {'CRIT-R2-1': 'Use temporary storage.'},
    });
    const rejected = await service.runBotGroupReview(wf.id, {
      botIds: ['pm-analyst', 'independent-critic', 'qa-visual-verifier'],
    });
    assert.equal(rejected.status, 'changes_requested');
    assert.equal(rejected.reviewRounds.at(-1)?.outcome, 'changes_requested');
    const qa = rejected.reviewRounds
      .at(-1)
      ?.replies.find(reply => reply.botId === 'qa-visual-verifier');
    assert.ok(qa);
    assert.match(qa.excerpt, /Check the isolated session in test\.md/);
    assert.deepEqual(
      draftReviewFindings({...rejected, reviewRounds: first.reviewRounds})[0]
        ?.reviewNotes,
      [],
    );
    assert.ok(
      draftReviewFindings(rejected)[0]?.reviewNotes.some(
        vote => vote.role === 'qa' && vote.stance === 'revise',
      ),
    );
    assert.deepEqual(
      service.reviewAssignments(rejected)[0]?.remainingObjections,
      [
        {
          annotationId,
          role: 'qa',
          note: 'Check the isolated session in test.md.',
        },
      ],
    );
    const differentSnapshot = {
      ...rejected,
      reviewRounds: rejected.reviewRounds.map(round => ({
        ...round,
        documentDigest: '0'.repeat(64),
      })),
    };
    assert.deepEqual(
      service.reviewAssignments(differentSnapshot)[0]?.remainingObjections,
      [],
    );
    assert.throws(() => service.freezeWorkflow(wf.id), /阻塞级文档批注/);
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace(
        quote,
        'Use a temporary profile and remove it on exit.',
      ),
    );
    service.reviseWorkflow(wf.id);
    const missing = await service.runBotGroupReview(wf.id);
    assert.equal(missing.reviewRounds.at(-1)?.outcome, 'partial');
    const limited = missing;
    const partial = limited.reviewRounds.at(-1)!;
    assert.equal(reviewHold(limited), 'explicit_limit');
    const repeatedReceipt = {...partial, round: partial.round + 1};
    assert.equal(
      reviewHold({
        ...limited,
        rawRequest: '最多修订三轮',
        reviewRounds: [...limited.reviewRounds, repeatedReceipt],
      }),
      undefined,
    );
    assert.equal(
      reviewHold({
        ...limited,
        rawRequest: '最多修订三轮',
        reviewRounds: [
          ...limited.reviewRounds,
          repeatedReceipt,
          {
            ...partial,
            round: partial.round + 2,
            documentDigest: 'new-draft',
            outcome: 'changes_requested',
          },
        ],
      }),
      'explicit_limit',
    );
    assert.throws(
      () => service.reviseWorkflow(wf.id),
      /Explicit revision limit/,
    );
    assert.throws(
      () => service.recordDraftDocuments(wf.id, ['docs/changes/timer/test.md']),
      /Explicit revision limit/,
    );
    await assert.rejects(
      service.runBotGroupReview(wf.id, {reviewStage: 'spec'}),
      /Explicit revision limit/,
    );
    assert.equal(missing.reviewRounds.at(-1)?.citationRecheck, undefined);
    assert.equal(missing.critiqueFindings[0]?.status, 'open');
    assert.deepEqual(draftReviewFindings(missing)[0]?.reviewNotes, []);
    assert.deepEqual(
      service.reviewAssignments(missing)[0]?.remainingObjections,
      [],
    );
    quote = 'Use a temporary profile and remove it on exit.';
    nextPmQuote = 'Use an isolated profile, then remove it.';
    const verified = await service.runBotGroupReview(wf.id);
    const round = verified.reviewRounds.at(-1)!;
    assert.equal(round.round, missing.reviewRounds.length + 1);
    assert.equal(round.citationRecheck?.botId, 'pm-analyst');
    assert.deepEqual(round.citationRecheck.annotationIds, [annotationId]);
    const original = botGroups.store.getMessage(round.annotationMessageId!)!;
    const correction = botGroups.store.getMessage(
      round.citationRecheck.messageId,
    )!;
    assert.match(
      original.turns.find(t => t.botId === 'pm-analyst')!.reply!,
      /isolated profile/,
    );
    assert.deepEqual(
      correction.turns.map(t => t.botId),
      ['pm-analyst'],
    );
    assert.equal(correction.turns[0]?.coldReview, true);
    assert.ok(correction.turns[0]?.reply?.includes(quote));
    assert.deepEqual(
      verified.reviewRounds
        .at(-1)
        ?.participants.map(p => p.botId)
        .sort(),
      ['independent-critic', 'pm-analyst'],
    );
    assert.equal(verified.critiqueFindings[0]?.status, 'resolved');
    assert.equal(verified.status, 'ready_to_freeze');
    assert.equal(service.freezeWorkflow(wf.id).status, 'frozen');
  } finally {
    db.close();
    await rm(root, {recursive: true, force: true});
  }
});

test('Only a current, evidenced chief ruling can settle a repeated technical objection and advance the specification', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-chief-review-'));
  const workspacePath = join(root, 'project');
  const host = new ForgeRuntime({
    dataDir: join(root, 'state'),
    seedDemoOnEmpty: false,
  });
  const db = host.store.db;
  try {
    mkdirSync(workspacePath);
    const {session} = await host.master.onboardFolder({
      folderPath: workspacePath,
    });
    existingChange(workspacePath, 'timer', ['Show remaining seconds']);
    const file = 'docs/changes/timer/spec.md';
    const path = join(workspacePath, file);
    const original = readFileSync(path, 'utf8');
    const botWorkspaces = new BotWorkspaceStore(root);
    for (const id of [
      'pm-analyst',
      'architect-lead',
      'independent-critic',
      'qa-visual-verifier',
    ]) {
      botWorkspaces.update(id, {
        primaryCli: 'pi',
        model: 'opencode-go/glm-5.3-flash',
        status: 'enabled',
      });
    }
    let annotation = '';
    let quote = '';
    let checkTasks = false;
    const botGroups = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {} as never,
      invokeMember: async ({bot}) => ({
        modelLabel: 'pi · opencode-go/glm-5.3-flash',
        text: annotation
          ? 'REVIEW_VOTE ' +
            JSON.stringify({
              id: annotation,
              quote,
              stance:
                !checkTasks && bot.id === 'architect-lead' ? 'revise' : 'agree',
              note: 'Should the timer show negative values?',
            }) +
            '\nAPPROVE'
          : bot.id === 'independent-critic'
            ? checkTasks
              ? '[BLOCKING] [test.md#L12] test | REQ-01 | Run node --test | At zero | No assertion | Cannot detect negatives | Add negative input | Displays zero | core-builder'
              : '[BLOCKING] [spec.md#L12] boundary | REQ-01 | Show remaining seconds | At zero | Negative time | Invalid display | Clamp to zero | Displays zero | core-builder'
            : 'APPROVE',
      }),
    });
    const service = new SpecWorkflowService({db, botWorkspaces, botGroups});
    const wf = await service.startWorkflow({
      workspacePath,
      changeId: 'timer',
      repoId: session.repoId,
      rawRequest: 'Show remaining seconds',
    });
    const review = () =>
      service.runBotGroupReview(wf.id, {
        reviewStage: checkTasks ? 'tasks_and_test' : 'spec',
        botIds: [
          'pm-analyst',
          'architect-lead',
          'independent-critic',
          'qa-visual-verifier',
        ],
      });
    let reviewed = await review();
    annotation = reviewed.critiqueFindings[0]!.annotationId!;
    for (quote of [
      'Stop countdown at zero.',
      'Display zero for every remaining time below one second.',
    ]) {
      assert.equal(chiefReviewRequest(reviewed), undefined);
      writeFileSync(path, original + quote);
      service.reviseWorkflow(wf.id, {resolveFindings: {'CRIT-R1-1': quote}});
      reviewed = await review();
    }
    const request = chiefReviewRequest(reviewed);
    assert.ok(request);
    assert.equal(
      chiefReviewRequest({
        ...reviewed,
        critiqueFindings: reviewed.critiqueFindings.map(f => ({
          ...f,
          contract: {...f.contract!, category: 'business'},
        })),
      }),
      undefined,
    );
    assert.deepEqual(request.dispatch.verdicts, ['accept', 'repair']);
    const args = {
      action: 'adjudicate',
      workflowId: wf.id,
      reviewDigest: request.dispatch.reviewDigest,
      verdict: 'accept',
      findings: [
        {
          id: 'CRIT-R1-1',
          quote,
          reason:
            'Negative values are below one second, so the explicit zero rule covers them.',
        },
      ],
    };
    const permission = turnHostPermission(
      host.store,
      session,
      true,
      undefined,
      undefined,
      undefined,
      {
        workflows: () => [service.getWorkflow(wf.id)],
        enabled: id => id === 'chief-supervisor',
        sameRoute: () => false,
      },
    );
    const paraphrase = {
      ...args,
      verdict: 'repair',
      findings: [
        {
          ...args.findings[0],
          quote: 'A paraphrase not found in the proposed file.',
        },
      ],
    };
    assert.throws(
      () => permission.normalizeDispatch('spec_workflow_run', paraphrase),
      /exact current quote.*CRIT-R1-1/,
    );
    assert.ok(!permission.consume('spec_workflow_run', paraphrase));
    assert.ok(
      permission.consume(
        'spec_workflow_run',
        permission.normalizeDispatch('spec_workflow_run', args),
      ),
    );
    assert.ok(
      !permission.consume('spec_workflow_run', {...args, confirmSpec: true}),
    );
    assert.throws(
      () => service.adjudicateTechnicalReview(wf.id, {...args, findings: []}),
      /current technical/,
    );
    writeFileSync(path, original);
    assert.throws(
      () => service.adjudicateTechnicalReview(wf.id, args),
      /current technical/,
    );
    assert.equal(listDocAnnotations(workspacePath).gate.openBlockingCount, 1);
    writeFileSync(path, original + quote);
    const evidence = join(workspacePath, 'docs/changes/timer/evidence.md');
    const before = readFileSync(evidence, 'utf8');
    db.exec(`CREATE TEMP TRIGGER reject_ruling BEFORE UPDATE ON req_spec_workflows
      BEGIN SELECT RAISE(ABORT, 'write interrupted'); END`);
    assert.throws(
      () => service.adjudicateTechnicalReview(wf.id, args),
      /write interrupted/,
    );
    assert.equal(listDocAnnotations(workspacePath).gate.openBlockingCount, 1);
    assert.equal(readFileSync(evidence, 'utf8'), before);
    db.exec('DROP TRIGGER reject_ruling');
    const decided = service.adjudicateTechnicalReview(wf.id, args);
    assert.equal(nextDraftDocument(decided).file, 'tasks.md');
    assert.equal(decided.critiqueFindings[0]?.status, 'resolved');
    const item = listDocAnnotations(workspacePath).annotations[0]!;
    assert.equal(item.resolvedBy, 'chief-supervisor');
    assert.ok(item.votes.some(v => v.stance === 'revise'));
    assert.equal(
      service.getWorkflow(wf.id).reviewRounds.at(-1)?.chiefDecision?.verdict,
      'accept',
    );
    assert.throws(
      () => service.adjudicateTechnicalReview(wf.id, args),
      /current technical/,
    );

    checkTasks = true;
    annotation = '';
    const tasks = await review();
    const problem = tasks.critiqueFindings.find(f => f.status === 'open')!;
    annotation = problem.annotationId!;
    const testFile = 'docs/changes/timer/test.md';
    const testPath = join(workspacePath, testFile);
    service.recordDraftDocuments(wf.id, [testFile]);
    const publish = (example: string) => {
      writeFileSync(testPath, readFileSync(testPath, 'utf8') + '\n' + example);
      service.recordDraftDocuments(wf.id, [testFile]);
      return service.getWorkflow(wf.id);
    };
    assert.equal(chiefReviewRequest(publish('Test zero seconds.')), undefined);
    service.recordDraftDocuments(wf.id, [testFile]);
    assert.equal(chiefReviewRequest(service.getWorkflow(wf.id)), undefined);
    const edited = publish('Test negative seconds.');
    const fix = chiefReviewRequest(edited)!.dispatch;
    assert.deepEqual(fix.verdicts, ['repair']);
    const directed = service.adjudicateTechnicalReview(wf.id, {
      workflowId: wf.id,
      reviewDigest: fix.reviewDigest,
      verdict: 'repair',
      findings: [
        {
          id: problem.id,
          quote: 'Test negative seconds.',
          reason: 'Assert zero for an explicit negative input.',
        },
      ],
    });
    assert.equal(directed.status, 'changes_requested');
    assert.equal(chiefReviewRequest(directed), undefined);
    quote = 'Assert that -1 seconds displays zero.';
    publish(quote);
    service.reviseWorkflow(wf.id, {resolveFindings: {[problem.id]: quote}});
    const rechecked = await review();
    assert.equal(rechecked.status, 'ready_to_freeze');
    assert.equal(listDocAnnotations(workspacePath).gate.openBlockingCount, 0);
  } finally {
    await host.stop();
    await rm(root, {recursive: true, force: true});
  }
});

test('Partial review round with any failed reviewer cannot mark approved, claim crossVendor, or freeze', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-partial-review-'));
  const targetWs = join(scratch, 'target-app');
  const dataDir = join(scratch, 'data');
  mkdirSync(join(targetWs, 'src'), {recursive: true});
  mkdirSync(dataDir, {recursive: true});
  writeFileSync(
    join(targetWs, 'package.json'),
    JSON.stringify({
      name: 'partial-review-target',
      scripts: {test: 'node --test'},
    }),
    'utf8',
  );

  const db = new DatabaseSync(join(dataDir, 'spec.sqlite'));
  try {
    const botWorkspaces = new BotWorkspaceStore(dataDir);
    botWorkspaces.update('independent-critic', {
      primaryCli: 'pi',
      model: 'opencode-go/deepseek-v4.1-flash',
      status: 'enabled',
    });
    botWorkspaces.update('architect-lead', {
      primaryCli: 'pi',
      model: 'opencode-go/glm-5.3-flash',
      status: 'enabled',
    });

    let failCritic = true;
    const botGroups = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw new Error('stub');
        },
      },
      invokeMember: async input => {
        if (input.bot.id === 'independent-critic' && failCritic) {
          return {
            text: '',
            modelLabel: 'pi · opencode-go/deepseek-v4.1-flash',
            error: 'upstream timeout',
          };
        }
        return {
          text: 'APPROVE',
          modelLabel: `pi · ${input.bot.model}`,
        };
      },
    });

    const service = new SpecWorkflowService({db, botWorkspaces, botGroups});
    existingChange(targetWs, 'chg-partial-gate', [
      'Add dry-run guard to scanner',
    ]);
    const wf = await service.startWorkflow({
      workspacePath: targetWs,
      changeId: 'chg-partial-gate',
      rawRequest: 'Add dry-run guard to scanner',
      runtimeEnvSetup: 'Run npm run test.',
    });
    service.submitDecision(wf.id, {confirmSpec: true});

    const interruptedWait = t.mock.method(
      botGroups,
      'waitForMessageTurns',
      async () => {
        throw new Error('Review receipt wait interrupted');
      },
    );
    await assert.rejects(
      service.runBotGroupReview(wf.id, {
        botIds: ['independent-critic', 'architect-lead'],
      }),
      /Review receipt wait interrupted/,
    );
    interruptedWait.mock.restore();
    const restored = new SpecWorkflowService({db, botWorkspaces, botGroups});
    const partialReviewed = await restored.runBotGroupReview(wf.id, {
      botIds: ['independent-critic', 'architect-lead'],
    });
    const requests = botGroups.store
      .listMessages(partialReviewed.reviewGroupId!, '')
      .filter(m => m.id.startsWith('spec-review-' + wf.id + '-r1-'));
    assert.equal(requests.length, 1);
    assert.equal(partialReviewed.pendingReview, undefined);
    const r1 = partialReviewed.reviewRounds[0]!;
    assert.equal(r1.outcome, 'partial');
    assert.equal(r1.crossVendor, false);
    assert.equal(partialReviewed.status, 'drafting');
    const failedReply = r1.replies.find(r => r.botId === 'independent-critic');
    assert.equal(failedReply?.status, 'failed');
    assert.ok(failedReply?.excerpt.includes('upstream timeout'));
    assert.throws(
      () => service.freezeWorkflow(wf.id),
      /no complete BotGroup review round/i,
    );

    failCritic = false;
    botWorkspaces.update('architect-lead', {
      model: 'opencode-go/deepseek-v4.1-flash',
    });
    const sameVendor = await service.runBotGroupReview(wf.id, {
      botIds: ['independent-critic', 'architect-lead'],
    });
    assert.equal(sameVendor.reviewRounds.at(-1)?.outcome, 'approved');
    assert.equal(sameVendor.reviewRounds.at(-1)?.crossVendor, false);
    assert.equal(sameVendor.status, 'drafting');
    assert.throws(
      () => service.freezeWorkflow(wf.id),
      /no complete BotGroup review/,
    );
    const authorAlone = await service.runBotGroupReview(wf.id, {
      botIds: ['architect-lead'],
    });
    assert.equal(authorAlone.reviewRounds.at(-1)?.outcome, 'partial');
    assert.throws(
      () => service.freezeWorkflow(wf.id),
      /no complete BotGroup review/,
    );
    botWorkspaces.update('architect-lead', {
      model: 'opencode-go/glm-5.3-flash',
    });
    const fullReviewed = await service.runBotGroupReview(wf.id, {
      botIds: ['independent-critic', 'architect-lead'],
    });
    const r2 = fullReviewed.reviewRounds.at(-1)!;
    assert.equal(r2.outcome, 'approved');
    assert.equal(r2.crossVendor, true);
    assert.equal(fullReviewed.status, 'ready_to_freeze');
    failCritic = true;
    const interrupted = await service.runBotGroupReview(wf.id, {
      botIds: ['independent-critic', 'architect-lead'],
    });
    assert.equal(interrupted.status, 'drafting');
    assert.throws(
      () => service.freezeWorkflow(wf.id),
      /no complete BotGroup review round/,
    );
    failCritic = false;
    await service.runBotGroupReview(wf.id, {
      botIds: ['independent-critic', 'architect-lead'],
    });
    const frozen = service.freezeWorkflow(wf.id);
    assert.equal(frozen.status, 'frozen');
  } finally {
    db.close();
    await rm(scratch, {recursive: true, force: true});
  }
});

test('staged workflow skips stub dump, preserves specialist modular specs/tasks on freeze, and supports living revise', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-staged-spec-'));
  const targetWs = join(scratch, 'demo-app');
  const dataDir = join(scratch, 'data');
  mkdirSync(join(targetWs, 'src'), {recursive: true});
  mkdirSync(dataDir, {recursive: true});
  writeFileSync(
    join(targetWs, 'package.json'),
    JSON.stringify({name: 'demo-app', scripts: {test: 'node --test'}}),
    'utf8',
  );
  const db = new DatabaseSync(join(dataDir, 'state.sqlite'));
  try {
    const botWorkspaces = new BotWorkspaceStore(dataDir);
    botWorkspaces.update('independent-critic', {
      primaryCli: 'pi',
      model: 'opencode-go/deepseek-v4.1-flash',
      status: 'enabled',
    });
    botWorkspaces.update('architect-lead', {
      primaryCli: 'pi',
      model: 'opencode-go/glm-5.3-flash',
      status: 'enabled',
    });
    botWorkspaces.update('pm-analyst', {model: 'opencode-go/glm-5.3-flash'});
    let recheck = false;
    const botGroups = new BotGroupRuntime({
      db,
      dataDir,
      botWorkspaces,
      gateway: {} as never,
      invokeMember: async input => ({
        text: recheck
          ? input.userPrompt.includes('Prior findings') &&
            input.userPrompt.includes('CRIT-R1-1 (prd.md#L12, open)')
            ? 'APPROVE CRIT-R1-1'
            : 'APPROVE'
          : input.bot.id === 'independent-critic'
            ? '[BLOCKING] [prd.md#L12] Missing zero case.\n' +
              '[BLOCKING] [tasks/Task-T1.md#L1] test | REQ-01 | No tests | Add zero | Wrong sum | Now | Add test | Pass | architect-lead'
            : 'APPROVE',
        modelLabel: `pi · ${input.bot.model}`,
      }),
    });

    const adapter = createMemoryTaskAdapter();
    const service = new SpecWorkflowService({
      db,
      botWorkspaces,
      botGroups,
      getEngineeringTask: id =>
        adapter.listTasks().find(t => t.id === id) ?? null,
    });
    const wf = await service.startWorkflow({
      workspacePath: targetWs,
      changeId: 'chg-staged-modular',
      rawRequest: 'Build modular calculator with per-task specs',
    });
    assert.equal(wf.generatedFiles.length, 0);
    const base = 'docs/changes/chg-staged-modular/';
    assert.deepEqual(nextDraftDocument(wf), {
      botId: 'pm-analyst',
      file: 'proposal.md',
    });
    assert.equal(
      draftAuthorScope(wf, 'pm-analyst', [
        base + 'proposal.md',
        base + 'prd.md',
      ]),
      false,
    );
    assert.equal(draftAuthorScope(wf, 'pm-analyst', [base + 'prd.md']), false);
    assert.equal(
      draftAuthorScope(wf, 'qa-visual-verifier', [base + 'test.md']),
      false,
    );

    const changeDir = join(targetWs, 'docs', 'changes', 'chg-staged-modular');
    const now = new Date().toISOString();
    writeFileSync(
      join(changeDir, 'proposal.md'),
      `---\nid: p1\nproject: demo-app\ntype: proposal\nstatus: draft\nversion: 1.0.0\ndepends_on: []\nupdated_at: ${now}\n---\n\n# Proposal\n\nSPECIALIST_PROPOSAL_MARKER\n`,
      'utf8',
    );
    writeFileSync(
      join(changeDir, 'prd.md'),
      `---\nid: prd1\nproject: demo-app\ntype: prd\nstatus: draft\nversion: 1.0.0\ndepends_on:\n  - proposal@1.0.0\nupdated_at: ${now}\n---\n\n# PRD\n\n### REQ-01: Add\nThe calculator SHALL add numbers.\n\nSPECIALIST_PRD_MARKER\n`,
      'utf8',
    );
    mkdirSync(join(changeDir, 'specs', 'math'), {recursive: true});
    writeFileSync(
      join(changeDir, 'specs', 'math', 'spec.md'),
      `---\nid: spec-math\nproject: demo-app\ntype: spec\nstatus: draft\nversion: 1.0.0\ndepends_on:\n  - prd@1.0.0\nupdated_at: ${now}\n---\n\n# Delta: math\n\nSPECIALIST_PROSE_MARKER_REQ-01\n`,
      'utf8',
    );
    assert.equal(
      draftAuthorScope(wf, 'pm-analyst', [base + 'tasks.md']),
      false,
    );
    assert.equal(nextDraftDocument(wf).reviewStage, 'spec');
    await assert.rejects(
      service.runBotGroupReview(wf.id, {
        botIds: ['independent-critic', 'architect-lead'],
        reviewStage: 'tasks_and_test',
      }),
      /Review the current specification/,
    );
    const first = await service.runBotGroupReview(wf.id, {
      botIds: ['independent-critic', 'architect-lead'],
      reviewStage: 'spec',
    });
    assert.deepEqual(
      first.critiqueFindings.map(f => f.targetDoc),
      ['prd.md#L12'],
    );
    assert.deepEqual(
      service.reviewAssignments(first).map(job => job.file),
      [base + 'prd.md'],
    );
    assert.equal(first.reviewRounds[0]?.outcome, 'changes_requested');
    assert.ok(
      first.reviewRounds[0]?.diagnostics?.invalid.some(issue =>
        issue.includes('out-of-scope:CRIT-R1-2'),
      ),
    );
    const prd = join(changeDir, 'prd.md');
    writeFileSync(
      prd,
      readFileSync(prd, 'utf8') + '\nZero plus zero SHALL return zero.\n',
    );
    const claimed = service.submitDecision(wf.id, {
      resolveFindings: {'CRIT-R1-1': 'Author says fixed.'},
    });
    assert.equal(claimed.critiqueFindings[0]?.status, 'open');
    const registered = service.reviseWorkflow(wf.id, {
      resolveFindings: {'CRIT-R1-1': 'Covered zero.'},
    });
    assert.equal(registered.critiqueFindings[0]?.status, 'open');
    assert.match(registered.revisionDigest!, /^[a-f0-9]{64}$/);
    writeFileSync(prd, readFileSync(prd, 'utf8') + '\n');
    await assert.rejects(
      service.runBotGroupReview(wf.id, {reviewStage: 'spec'}),
      /changed since revision/,
    );
    service.reviseWorkflow(wf.id);
    recheck = true;
    const reviewed = await service.runBotGroupReview(wf.id, {
      botIds: ['pm-analyst', 'independent-critic', 'architect-lead'],
      reviewStage: 'spec',
    });
    assert.equal(reviewed.critiqueFindings[0]?.status, 'resolved');
    assert.equal(nextDraftDocument(reviewed).file, 'tasks.md');
    assert.equal(reviewed.reviewRounds.at(-1)?.diagnostics?.mode, 'focused');
    assert.equal(
      nextDraftDocument({...reviewed, rawRequest: 'changed input'}).reviewStage,
      'spec',
    );
    assert.equal(
      nextDraftDocument({...reviewed, nonGoals: ['scope change']}).reviewStage,
      'spec',
    );
    const item = listDocAnnotations(reviewed.workspacePath).annotations.find(
      a => a.id === reviewed.critiqueFindings[0]?.annotationId,
    )!;
    const quote = 'unchanged literal clause';
    const line =
      'REVIEW_VOTE ' +
      JSON.stringify({
        id: 'CRIT-R1-1',
        stance: 'agree',
        note: 'checked',
        quote,
      });
    const aliases = new Map([['CRIT-R1-1', item.id]]);
    const parse = (text: string, content = quote) =>
      parseAnnotationVotes(
        text,
        [item],
        [{file: item.filePath, content}],
        aliases,
      );
    assert.equal(parse(line).votes.get(item.id)?.stance, 'agree');
    assert.equal(parse(line, 'different').votes.size, 0);
    const literal = 'elapsed: number';
    const body = 'Clock\n`{ start, elapsed: number, stop }`';
    const wrapped = line.replace(quote, '`' + literal + '`');
    const failed = parse(wrapped, body);
    assert.deepEqual(failed.invalid, ['quote:' + item.id]);
    assert.equal(failed.votes.size, 0);
    assert.equal(failed.anchors.size, 0);
    const option = failed.citationOptions.get(item.id)!;
    assert.deepEqual(option, {file: item.filePath, line: 2, quote: literal});
    for (const ambiguous of [
      body + '\n' + literal,
      'different',
      'Clock\n`{ remaining: number }`',
    ])
      assert.equal(parse(wrapped, ambiguous).citationOptions.size, 0);
    assert.equal(
      parse(wrapped.replace(literal, 'elapsed'), body).citationOptions.size,
      0,
    );
    const selection = (
      data: Record<string, unknown>,
      content = body,
      id = item.id,
      file = item.filePath,
    ) =>
      parseAnnotationVotes(
        'REVIEW_VOTE ' +
          JSON.stringify({
            id: item.id,
            stance: 'agree',
            note: 'Clock line 2.',
            ...data,
          }),
        [item],
        [{file: item.filePath, content}],
        aliases,
        [{...option, id, file, quoteRef: 'cite-1'}],
      );
    const selected = selection({quoteRef: 'cite-1'});
    assert.equal(selected.votes.get(item.id)?.quote, literal);
    assert.equal(selected.anchors.get(item.id)?.lineStart, 2);
    for (const unverified of [
      selection({quoteRef: 'other'}),
      selection({quoteRef: 'cite-1', quote: literal}),
      selection({quoteRef: 'cite-1'}, 'Moved\n' + body),
      selection({quoteRef: 'cite-1'}, body, 'other'),
      selection({quoteRef: 'cite-1'}, body, item.id, 'other.md'),
    ])
      assert.equal(unverified.votes.size, 0);
    const pm = {...parse(line + '\nAPPROVE', 'different'), botId: 'pm-analyst'};
    const qa = {
      ...parse(line.replace('"agree"', '"revise"') + '\nAPPROVE'),
      botId: 'qa-visual-verifier',
    };
    const blocking = {
      ...item,
      severity: 'blocking' as const,
      requiredRoles: ['pm' as const, 'qa' as const],
    };
    assert.deepEqual(citationRecheckTarget([blocking], [pm, qa]), {
      botId: 'pm-analyst',
      annotationIds: [item.id],
    });
    assert.equal(qa.votes.get(item.id)?.stance, 'revise');
    const duplicate = {
      ...parse([line, line, 'APPROVE'].join('\n')),
      botId: 'pm-analyst',
    };
    assert.equal(duplicate.votes.size, 0);
    assert.deepEqual(citationRecheckTarget([blocking], [duplicate, qa]), {
      botId: duplicate.botId,
      annotationIds: [item.id],
    });
    const conflicting = {
      ...parse(
        [line, line.replace('"agree"', '"disagree"'), 'APPROVE'].join('\n'),
      ),
      botId: duplicate.botId,
    };
    assert.equal(
      citationRecheckTarget([blocking], [conflicting, qa]),
      undefined,
    );
    const human = {
      ...parse(line.replace('"agree"', '"disagree"') + '\nAPPROVE'),
      botId: qa.botId,
    };
    assert.equal(citationRecheckTarget([blocking], [pm, human]), undefined);
    const panel = {
      ...blocking,
      requiredRoles: [
        'pm' as const,
        'architect' as const,
        'critic' as const,
        'qa' as const,
      ],
    };
    const architect = {...parse('APPROVE'), botId: 'architect-lead'};
    const critic = {...parse(line + '\nAPPROVE'), botId: 'independent-critic'};
    assert.deepEqual(
      citationRecheckTarget([panel], [pm, architect, critic, qa]),
      {
        botId: pm.botId,
        annotationIds: [item.id],
        additional: [{botId: architect.botId, annotationIds: [item.id]}],
      },
    );
    assert.equal(
      citationRecheckTarget([panel], [pm, architect, critic, human]),
      undefined,
    );
    assert.equal(
      citationRecheckTarget([panel], [pm, architect, qa]),
      undefined,
    );
    assert.equal(
      citationRecheckTarget(
        [panel],
        [pm, {...architect, verdict: '[VETO]'}, critic, qa],
      ),
      undefined,
    );
    assert.equal(parse('REVIEW_VOTE {').invalid[0], 'json');
    const anchored = {...item, lineStart: 2, lineEnd: 2};
    const fieldVote = (content: string, quote: string) =>
      parseAnnotationVotes(
        'REVIEW_VOTE ' +
          JSON.stringify({
            id: item.id,
            stance: 'agree',
            quote,
            note: 'Verified the owner on line 2.',
          }),
        [anchored],
        [{file: item.filePath, content}],
      );
    assert.equal(fieldVote('Task\r\nID: A\r\n', 'ID: A').votes.size, 1);
    assert.equal(fieldVote('ID: A\nID: B', 'ID: A').votes.size, 0);
    assert.equal(fieldVote('Task\nID: ABC', 'ID: A').votes.size, 0);
    assert.equal(
      parse(line + '\n' + line.replace('CRIT-R1-1', item.id)).votes.size,
      0,
    );
    assert.equal(
      draftAuthorScope(reviewed, 'architect-lead', [base + 'tasks.md']),
      true,
    );
    const approvedText = readFileSync(prd, 'utf8');
    writeFileSync(
      join(changeDir, 'tasks.md'),
      [
        '---',
        'project: demo-app',
        'version: 1.0.0',
        '---',
        '- [ ] **Task 1.1.1** Add numbers <!-- id:1.1.1 deps:- owner:core-builder scope:src/add.ts req:REQ-01 cp:cp-1.1.1 verify:node --test -->',
        '  - Add the two operands.',
        '  - Acceptance: zero plus zero returns zero.',
      ].join('\n'),
    );
    assert.equal(reviewed.triage?.requiresHumanSignOff, false);
    assert.equal(reviewed.humanConfirmed, true);
    const localAssignments = (rawRequest: string) => {
      const candidate = {...reviewed, rawRequest};
      const digest = requirementDigest(candidate);
      return localTaskPlan({
        ...candidate,
        reviewRounds: candidate.reviewRounds.map(r => ({
          ...r,
          requirementDigest: digest,
        })),
      }).map(t => t.code);
    };
    assert.deepEqual(localAssignments('只做本地任务，无需冻结交接。'), [
      '1.1.1',
    ]);
    assert.deepEqual(
      localAssignments('按现有流程完成两阶段评审、冻结交接、派工和双审。'),
      [],
    );
    assert.deepEqual(
      localAssignments('Require a formal handoff before implementation.'),
      [],
    );
    assert.deepEqual(
      cardCompilation(reviewed)?.cards.map(c => c.file),
      ['tasks/Task-1.1.1.md'],
    );
    assert.equal(
      cardCompilation({
        ...reviewed,
        triage: {...reviewed.triage!, requiresHumanSignOff: true},
      }),
      undefined,
    );
    const path = join(changeDir, 'tasks.md');
    const plan = readFileSync(path, 'utf8');
    writeFileSync(path, plan.replace('node --test', 'MODE=test node --test'));
    assert.equal(nextDraftDocument(reviewed).file, 'tasks.md');
    assert.equal(
      draftAuthorScope(reviewed, 'architect-lead', [
        base + 'tasks/Task-1.1.1.md',
      ]),
      false,
    );
    writeFileSync(path, plan);
    writeFileSync(prd, approvedText + 'Changed after review');
    assert.equal(cardCompilation(reviewed), undefined);
    assert.equal(
      draftAuthorScope(reviewed, 'architect-lead', [base + 'tasks.md']),
      false,
    );
    writeFileSync(prd, approvedText);
    const generated = join(changeDir, 'tasks', 'Task-1.1.1.md');
    service.recordDraftDocuments(wf.id, [base + 'tasks.md']);
    assert.ok(existsSync(generated));
    const firstCard = readFileSync(generated, 'utf8');
    assert.match(firstCard, /Add the two operands/);
    service.recordDraftDocuments(wf.id, [base + 'tasks.md']);
    assert.equal(readFileSync(generated, 'utf8'), firstCard);
    writeFileSync(join(changeDir, 'test.md'), 'Keep this acceptance draft.');
    const corrected = plan.replace(
      'Add the two operands.',
      'Sum both numbers exactly.',
    );
    const preRepair = service.getWorkflow(wf.id);
    const taskFile = base + 'tasks/Task-1.1.1.md';
    const priorRound = preRepair.reviewRounds.at(-1)!;
    service.store.save({
      ...preRepair,
      status: 'changes_requested',
      reviewRounds: [
        ...preRepair.reviewRounds,
        {
          ...priorRound,
          round: priorRound.round + 1,
          reviewStage: 'tasks_and_test',
          outcome: 'changes_requested',
          baseline: [
            {file: base + 'tasks.md', content: plan},
            {file: taskFile, content: firstCard},
          ],
        },
      ],
    });
    writeFileSync(path, corrected);
    service.recordDraftDocuments(wf.id, [base + 'tasks.md']);
    const published = service.getWorkflow(wf.id);
    assert.equal(
      published.reviewRounds.at(-1)?.authorEdits?.[taskFile]?.count,
      1,
    );
    service.store.save({
      ...published,
      status: preRepair.status,
      reviewRounds: preRepair.reviewRounds,
    });
    const refreshed = readFileSync(generated, 'utf8');
    assert.match(refreshed, /Sum both numbers exactly/);
    assert.doesNotMatch(refreshed, /Add the two operands/);
    const upgraded = refreshed
      .replace('version: 1.0.0', 'version: 1.2.0')
      .replace('depends_on: [tasks@1.0.0]', 'depends_on: [tasks@1.2.0]');
    writeFileSync(generated, upgraded);
    writeFileSync(path, plan);
    const oldReview = reviewed.reviewRounds.at(-1)!;
    const restored = {
      ...reviewed,
      derivedTaskCards: undefined,
      reviewRounds: [
        {
          ...oldReview,
          baseline: [
            ...(oldReview.baseline ?? []),
            {file: base + 'tasks.md', content: corrected},
          ],
        },
      ],
    };
    for (const state of [restored, service.getWorkflow(wf.id)]) {
      const refresh = cardCompilation(state)?.cards[0];
      assert.ok(refresh?.generated);
      assert.match(refresh.content, /Add the two operands/);
      assert.match(refresh.content, /version: 1\.2\.0/);
    }
    const handwritten = upgraded + '\nA manual constraint.\n';
    writeFileSync(generated, handwritten);
    assert.equal(cardCompilation(restored), undefined);
    service.recordDraftDocuments(wf.id, [base + 'tasks.md']);
    assert.equal(readFileSync(generated, 'utf8'), handwritten);
    assert.equal(
      readFileSync(join(changeDir, 'test.md'), 'utf8'),
      'Keep this acceptance draft.',
    );
    const legacy = handwritten
      .replace('依赖：-', '依赖：1.1.9。Keep the safety review.')
      .replace('检查点：cp-1.1.1', '检查点：cp-retired')
      .replace(/\r?\n/g, '\r\n');
    assert.match(legacy, /依赖：1\.1\.9/);
    const note = '依赖：1.1.9 (historical objection)\r\n';
    writeFileSync(generated, legacy + note);
    const current = service.getWorkflow(wf.id);
    const batch = cardCompilation(current);
    assert.ok(batch);
    const returned = {
      ...current,
      status: 'changes_requested' as const,
      reviewRounds: [
        ...current.reviewRounds,
        ...[1, 2, 3].map(n => ({
          ...current.reviewRounds.at(-1)!,
          round: current.reviewRounds.length + n,
          reviewStage: 'tasks_and_test' as const,
          outcome: 'changes_requested' as const,
          documentDigest: String(n).repeat(64),
        })),
      ],
    };
    const host = new ForgeRuntime({
      dataDir: join(scratch, 'project-permissions'),
      seedDemoOnEmpty: false,
    });
    try {
      const {session} = await host.master.onboardFolder({folderPath: targetWs});
      let choice: 'repair-once' | 'pause' | undefined;
      const permission = turnHostPermission(
        host.store,
        session,
        true,
        undefined,
        undefined,
        undefined,
        {
          workflows: () => [returned],
          enabled: id => ['architect-lead', 'chief-supervisor'].includes(id),
          repairDecision: () => choice,
        },
      );
      const request = {
        action: 'compile_cards',
        workflowId: returned.id,
        documentDigest: batch.digest,
      };
      const check = (args = {}) =>
        permission.consume('spec_workflow_run', {...request, ...args});
      assert.ok(!check());
      choice = 'pause';
      assert.ok(!check());
      choice = 'repair-once';
      assert.ok(check());
      assert.ok(!check({confirmSpec: true}));
      assert.ok(!check({documentDigest: '0'.repeat(64)}));
      assert.ok(!check({workflowId: 'other'}));
    } finally {
      await host.stop();
    }
    assert.ok(currentCardCompilation(current, batch.digest));
    assert.ok(!currentCardCompilation(returned, batch.digest));
    assert.ok(!currentCardCompilation(returned, batch.digest, 'pending'));
    assert.ok(!currentCardCompilation(returned, batch.digest, 'pause'));
    assert.ok(currentCardCompilation(returned, batch.digest, 'repair-once'));
    assert.ok(!currentCardCompilation(returned, '0'.repeat(64), 'repair-once'));
    assert.equal(readFileSync(generated, 'utf8'), legacy + note);
    writeFileSync(generated, legacy + note + 'Concurrent edit.');
    assert.ok(!currentCardCompilation(returned, batch.digest, 'repair-once'));
    assert.throws(() => service.compileTaskCards(wf.id, batch.digest));
    assert.match(readFileSync(generated, 'utf8'), /Concurrent edit\.$/);
    const migrated = service.reviseWorkflow(wf.id);
    const synchronized = readFileSync(generated, 'utf8');
    assert.match(synchronized, /依赖：无。Keep the safety review\.\r\n/);
    assert.match(synchronized, /检查点：cp-1\.1\.1\r\n/);
    assert.ok(synchronized.endsWith(note + 'Concurrent edit.'));
    assert.equal(
      migrated.derivedTaskCards?.[base + 'tasks/Task-1.1.1.md'],
      undefined,
    );
    assert.equal(cardCompilation(migrated), undefined);
    service.recordDraftDocuments(wf.id, [base + 'tasks.md']);
    assert.equal(readFileSync(generated, 'utf8'), synchronized);
    assert.ok(
      readFileSync(join(changeDir, 'test.md'), 'utf8').endsWith(
        'Keep this acceptance draft.',
      ),
    );
    writeFileSync(
      join(changeDir, 'tasks.md'),
      `---\nid: tasks1\nproject: demo-app\ntype: tasks\nstatus: draft\nversion: 1.0.0\ndepends_on:\n  - spec@1.0.0\nupdated_at: ${now}\n---\n\n<!-- stage: P1 | name: Core -->\n- [ ] **T1** Implement add <!-- id:T1 deps:- owner:core-builder scope:src/math.ts;src/add.ts req:REQ-01 spec:tasks/T1-add.md verify:node --test -->\n`,
      'utf8',
    );
    writeFileSync(
      join(changeDir, 'tasks', 'T1-add.md'),
      `---\nid: t1\nproject: demo-app\ntype: other\nstatus: draft\nversion: 1.0.0\ndepends_on:\n  - tasks@1.0.0\nupdated_at: ${now}\n---\n\n# T1: Implement add (REQ-01)\n`,
      'utf8',
    );
    writeFileSync(
      join(changeDir, 'test.md'),
      `---\nid: test1\nproject: demo-app\ntype: test\nstatus: draft\nversion: 1.0.0\ndepends_on:\n  - spec@1.0.0\nupdated_at: ${now}\n---\n\n# Real-Environment Acceptance Plan\n\n## Runtime Environment Setup\nNode.js 24 local sandbox with isolated working directory.\n\n## End-to-End Black-Box Verification Matrix\n| Requirement | Executable Check | Expected |\n| --- | --- | --- |\n| REQ-01 | \`node --test\` | Exit code 0 |\n`,
      'utf8',
    );

    assert.equal(
      draftAuthorScope(reviewed, 'qa-visual-verifier', [base + 'test.md']),
      true,
    );

    assert.equal(listDocAnnotations(targetWs).gate.ok, true);
    // Review must NEVER clobber specialist-authored proposal.md / prd.md!
    assert.ok(
      readFileSync(join(changeDir, 'proposal.md'), 'utf8').includes(
        'SPECIALIST_PROPOSAL_MARKER',
      ),
    );
    assert.ok(
      readFileSync(join(changeDir, 'prd.md'), 'utf8').includes(
        'SPECIALIST_PRD_MARKER',
      ),
    );
    service.submitDecision(wf.id, {confirmSpec: true});
    assert.ok(
      readFileSync(join(changeDir, 'proposal.md'), 'utf8').includes(
        'SPECIALIST_PROPOSAL_MARKER',
      ),
    );
    assert.ok(
      readFileSync(join(changeDir, 'prd.md'), 'utf8').includes(
        'SPECIALIST_PRD_MARKER',
      ),
    );
    assert.throws(
      () => service.freezeWorkflow(wf.id),
      /no complete BotGroup review round/,
    );
    await service.runBotGroupReview(wf.id, {
      botIds: ['independent-critic', 'architect-lead'],
      reviewStage: 'tasks_and_test',
    });
    const frozen = service.freezeWorkflow(wf.id);
    assert.equal(frozen.status, 'frozen');

    // Specialist content must NEVER be overwritten by template stubs on freeze!
    assert.ok(
      readFileSync(join(changeDir, 'proposal.md'), 'utf8').includes(
        'SPECIALIST_PROPOSAL_MARKER',
      ),
    );
    assert.ok(
      readFileSync(join(changeDir, 'prd.md'), 'utf8').includes(
        'SPECIALIST_PRD_MARKER',
      ),
    );
    const specAfterFreeze = readFileSync(
      join(changeDir, 'specs', 'math', 'spec.md'),
      'utf8',
    );
    assert.ok(specAfterFreeze.includes('SPECIALIST_PROSE_MARKER_REQ-01'));
    assert.ok(specAfterFreeze.includes('status: frozen'));

    const dispatchHost = new ForgeRuntime({
      dataDir: join(scratch, 'handoff-permissions'),
      seedDemoOnEmpty: false,
    });
    try {
      const {session} = await dispatchHost.master.onboardFolder({
        folderPath: targetWs,
      });
      const handoff = service.handoffToTasks(wf.id, adapter, {
        sessionId: session.id,
      });
      const access = turnHostPermission(
        dispatchHost.store,
        session,
        true,
        undefined,
        undefined,
        undefined,
        {
          workflows: () => service.store.list(targetWs),
          enabled: id => id === 'core-builder',
          verifyFrozen: id => service.verifyFreezeIntegrity(id).ok,
          ownsFrozenTask: (id, owner) =>
            service
              .frozenThreadTasks(targetWs, session.id)
              .some(t => t.taskId === id && t.owner === owner),
        },
      );
      const dispatch = {
        repoId: session.repoId,
        botId: 'core-builder',
        threadKind: 'engineering',
        autoStart: true,
        title: 'Implement add',
        goal: 'Implement the frozen task.',
        orchTaskId: 'task-1',
      };
      const ref = {workflowId: wf.id, code: 'T1'};
      const normalize = (overrides = {}) =>
        access.normalizeDispatch('thread_spawn', {
          ...dispatch,
          assignments: [ref],
          ...overrides,
        });
      assert.deepEqual(normalize(), dispatch);
      assert.ok(access.consume('thread_spawn', dispatch));
      for (const invalid of [
        {assignments: [{...ref, code: 'T2'}]},
        {assignments: [{...ref, workflowId: 'other'}]},
        {assignments: [ref, ref]},
        {repoId: 'other'},
        {targetFiles: ['src/math.ts']},
        {model: 'other'},
      ]) {
        assert.throws(() => normalize(invalid), /MIXED_DISPATCH/);
      }
      service.store.save({...handoff.workflow, taskBindings: undefined});
      assert.deepEqual(
        service
          .frozenThreadTasks(targetWs, session.id)
          .map(t => [t.taskId, t.scope]),
        [['task-1', ['src/math.ts', 'src/add.ts']]],
      );
      assert.deepEqual(service.frozenThreadTasks(targetWs, 'other'), []);
      assert.equal(
        service.checkDispatchReadiness(targetWs, wf.changeId, 'task-1').ready,
        true,
      );
      service.store.save({
        ...handoff.workflow,
        taskBindings: undefined,
        handedOffAt: '2000-01-01T00:00:00.000Z',
      });
      assert.deepEqual(service.frozenThreadTasks(targetWs, session.id), []);
      service.store.save(handoff.workflow);
    } finally {
      await dispatchHost.stop();
    }
    // Living revise bumps version cleanly on the same changeId!
    const revised = service.reviseWorkflow(wf.id, {bumpVersion: true});
    assert.equal(revised.changeId, 'chg-staged-modular');
    assert.equal(revised.status, 'drafting');
    const specAfterRevise = readFileSync(
      join(changeDir, 'specs', 'math', 'spec.md'),
      'utf8',
    );
    assert.ok(specAfterRevise.includes('version: 1.1.0'));
  } finally {
    db.close();
    await rm(scratch, {recursive: true, force: true});
  }
});

test('returning to spec preserves the stage limit and restores the rejected QA plan after restart', async () => {
  await rejectedJointPlan('Spec 阶段最多修订一次。', false);
  await rejectedJointPlan('总共最多修订一次。', true);
});

async function rejectedJointPlan(cap: string, shared: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'review-stage-'));
  const workspacePath = join(root, 'project');
  const db = new DatabaseSync(join(root, 'state.sqlite'));
  try {
    const rawRequest = 'Retain readings after a browser restart. ' + cap;
    existingChange(workspacePath, 'readings', [rawRequest]);
    const base = 'docs/changes/readings/';
    const condition =
      'Reopen in a new isolated context and assert readings survive';
    const botWorkspaces = new BotWorkspaceStore(root);
    for (const id of [
      'pm-analyst',
      'architect-lead',
      'independent-critic',
      'qa-visual-verifier',
    ])
      botWorkspaces.update(id, {
        primaryCli: 'codex',
        model: 'gpt-6-luna',
        status: 'enabled',
      });
    let stage: 'spec' | 'tasks_and_test' = 'spec';
    const inputs: string[] = [];
    const botGroups = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {} as never,
      invokeMember: async ({bot, userPrompt}) => {
        if (bot.id === 'independent-critic') inputs.push(userPrompt);
        return {
          modelLabel: 'codex · gpt-6-luna',
          text:
            bot.id !== 'independent-critic' || !userPrompt.includes(condition)
              ? 'APPROVE'
              : stage === 'tasks_and_test'
                ? '[BLOCKING] [test.md#L12] test | REQ-01 | AC-01 new isolated context | A fresh context loses storage | False negative | Cannot verify persistence | Reuse the profile | AC-01 reads stored history | qa-visual-verifier'
                : '[BLOCKING] [design.md#L12] test | REQ-01 | AC-01 conflicts with reuse | Fresh context loses storage | False negative | Cannot verify | Repair test plan | AC-01 reads stored history | qa-visual-verifier',
        };
      },
    });
    const service = () =>
      new SpecWorkflowService({db, botWorkspaces, botGroups});
    const initial = await service().startWorkflow({
      workspacePath,
      changeId: 'readings',
      rawRequest,
    });
    const review = () =>
      service().runBotGroupReview(initial.id, {reviewStage: stage});
    const spec = await review();
    assert.equal(spec.reviewRounds.at(-1)?.outcome, 'approved');
    const plan = {
      criteria: [
        {
          id: 'AC-01',
          requirementId: 'REQ-01',
          required: true,
          kind: 'ui',
          condition,
        },
      ],
      policy: {
        schemaVersion: 2,
        tasks: {
          'Browser/Readings': {
            framework: 'playwright',
            level: 'acceptance',
            files: ['tests/history.spec.mjs'],
            acceptanceCases: {'AC-01': 'keeps readings'},
          },
        },
        integrationGroups: [],
      },
    };
    service().store.save({...spec, acceptancePlan: plan});
    stage = 'tasks_and_test';
    const rejected = await review();
    const blocker = rejected.critiqueFindings.find(f => f.status === 'open')!;
    assert.equal(blocker.targetDoc.split('#')[0]?.split('/').at(-1), 'test.md');
    const blockedTask = {
      ...rejected,
      critiqueFindings: [{...blocker, targetDoc: base + 'tasks.md#L13'}],
    };
    assert.equal(
      pendingTaskRevision(blockedTask, base + 'test.md'),
      base + 'tasks.md',
    );
    const design = join(workspacePath, base + 'design.md');
    writeFileSync(
      design,
      readFileSync(design, 'utf8') +
        '\nReopen with the same persistent profile.\n',
    );
    assert.equal(pendingTaskRevision(blockedTask, base + 'test.md'), undefined);
    assert.equal(nextDraftDocument(blockedTask).reviewStage, 'spec');
    assert.equal(
      draftAuthorScope(rejected, 'qa-visual-verifier', [base + 'test.md']),
      false,
    );
    stage = 'spec';
    const rechecked = await review();
    assert.equal(rechecked.reviewRounds.at(-1)?.outcome, 'approved');
    assert.ok(inputs.at(-2)?.includes(condition));
    assert.ok(!inputs.at(-1)?.includes(condition));
    const persisted = service().getWorkflow(initial.id);
    assert.equal(persisted.status, 'changes_requested');
    assert.deepEqual(persisted.acceptancePlan, plan);
    assert.equal(reviewHold(persisted), shared ? 'explicit_limit' : undefined);
    const last = persisted.reviewRounds.at(-1)!;
    const receipt = {
      kind: 'tool_call',
      status: 'completed',
      createdAt: last.startedAt,
      updatedAt: last.completedAt,
      payload: {
        tool: 'spec_workflow_run',
        input: {action: 'review', workflowId: initial.id, reviewStage: 'spec'},
      },
    } as const;
    assert.equal(reviewResumePoint(persisted, [receipt])?.round, 3);
    assert.equal(
      service().canCompleteReceipt(persisted, 'tasks_and_test'),
      true,
    );
    assert.equal(service().canCompleteReceipt(persisted, 'spec'), false);
    assert.equal(
      draftAuthorScope(persisted, 'architect-lead', [base + 'tasks.md']),
      !shared,
    );
    assert.ok(
      !draftAuthorScope(persisted, 'architect-lead', [base + 'design.md']),
    );
    assert.throws(
      () => service().recordDraftDocuments(initial.id, [base + 'design.md']),
      /Explicit revision limit/,
    );
    assert.deepEqual(
      persisted.critiqueFindings
        .filter(f => f.status === 'open')
        .map(f => f.id),
      [blocker.id],
    );
    assert.deepEqual(
      service()
        .reviewAssignments(persisted)
        .map(a => [a.file, a.author]),
      [[base + 'test.md', 'qa-visual-verifier']],
    );
    assert.throws(() => service().freezeWorkflow(initial.id));
    stage = 'tasks_and_test';
    const stillRejected = await review();
    assert.equal(
      stillRejected.reviewRounds.at(-1)?.outcome,
      'changes_requested',
    );
    assert.ok(inputs.at(-1)?.includes(condition));
    assert.equal(
      stillRejected.reviewRounds[2]?.documentDigest,
      stillRejected.reviewRounds[3]?.documentDigest,
    );
    assert.equal(
      reviewHold({...stillRejected, rawRequest: '总计最多修订 2 次'}),
      undefined,
    );
    assert.equal(
      reviewHold({...stillRejected, rawRequest: '总计最多修订 1 次'}),
      'explicit_limit',
    );
    stage = 'spec';
    writeFileSync(
      design,
      readFileSync(design, 'utf8') + '\nChange persistence again.',
    );
    assert.equal(
      service().canCompleteReceipt(persisted, 'tasks_and_test'),
      false,
    );
    assert.equal(reviewResumePoint(persisted, [receipt]), undefined);
    assert.throws(
      () => service().reviseWorkflow(initial.id),
      /Explicit revision limit/,
    );
    await assert.rejects(review, /Explicit revision limit/);
    assert.equal(service().getWorkflow(initial.id).reviewRounds.length, 4);
  } finally {
    db.close();
    await rm(root, {recursive: true, force: true});
  }
}

test('a rejected shared resource and revised public contracts must converge in both reviewed files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-scope-review-'));
  const workspacePath = join(root, 'project');
  const db = new DatabaseSync(':memory:');
  try {
    const rawRequest = 'Process simultaneous frames without data loss';
    existingChange(workspacePath, 'frames', [rawRequest]);
    const prefix = 'docs/changes/frames/';
    const spec = prefix + 'specs/frames/spec.md';
    const design = prefix + 'design.md';
    const old = '[assumption] 使用单一版本化 DMA buffer。';
    const tests = 'node --test tests/frames.test.mjs';
    const manifest =
      '\n固定脚本必须与交付文件一致。\n\n```json\n' +
      JSON.stringify({
        scripts: {
          test: 'npm run test:unit && npm run test:e2e',
          'test:unit': tests,
          'test:e2e': 'npx playwright test tests/display.spec.mjs',
        },
      }) +
      '\n```';
    const scoped =
      '每路采用独立的 per-channel buffer，不得写入共享的全局 buffer。';
    const read = (f: string) => readFileSync(join(workspacePath, f), 'utf8');
    const write = (f: string, text: string) =>
      writeFileSync(join(workspacePath, f), text);
    mkdirSync(join(workspacePath, prefix, 'specs/frames'), {recursive: true});
    const exports =
      '\n\n| Module | Public API |\n| --- | --- |\n' +
      '| `src/stream.ts` | `open(port)`, `close(port)` |\n';
    const files =
      '\n源码计划：`src/main.ts`（入口）、`src/stream.ts`、`src/codec.ts`。';
    write(
      spec,
      read(prefix + 'spec.md') + '\n' + old + manifest + exports + files,
    );
    const rootSpec = prefix + 'spec.md';
    const signature = '\n`decode(frame, channel)`\n';
    write(rootSpec, read(rootSpec) + signature);
    write(
      design,
      read(design) + '\n' + old + manifest + exports + signature + files,
    );
    const botWorkspaces = new BotWorkspaceStore(root);
    for (const id of [
      'pm-analyst',
      'architect-lead',
      'independent-critic',
      'qa-visual-verifier',
    ])
      botWorkspaces.update(id, {
        primaryCli: 'codex',
        model: 'gpt-6-luna',
        status: 'enabled',
      });
    const botGroups = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {} as never,
      invokeMember: async ({bot}) => ({
        modelLabel: 'codex · gpt-6-luna',
        text:
          bot.id === 'independent-critic'
            ? '[BLOCKING] [specs/frames/spec.md#L12] risk | REQ-01 | Process simultaneous frames | Two channels | 单一 DMA buffer 导致丢帧 | Data loss | Isolate writes | Both frames arrive | core-builder'
            : 'APPROVE',
      }),
    });
    const service = new SpecWorkflowService({db, botWorkspaces, botGroups});
    const wf = await service.startWorkflow({
      workspacePath,
      changeId: 'frames',
      rawRequest,
    });
    const rejected = await service.runBotGroupReview(wf.id, {
      reviewStage: 'spec',
    });
    const id = rejected.critiqueFindings[0]!.id;
    const issues = (text: string) =>
      checkDraftDocument(spec, text, undefined, rejected).filter(s =>
        s.includes('STALE_CONTRACT'),
      );
    const candidate = read(spec) + '\n' + scoped;
    assert.match(issues(candidate).join('\n'), /DMA buffer/);
    for (const alternative of [
      read(spec) + '\nSerialize access to the existing buffer.',
      read(spec) +
        '\n每路采用独立的 per-channel queue，不得写入共享的全局 queue。',
      candidate.replace(old, '[assumption] 每路各有单一 DMA buffer。'),
      candidate.replace(old, '反例：单一 DMA buffer。'),
    ])
      assert.deepEqual(issues(alternative), []);
    write(spec, candidate.replace(old, '[assumption] Isolate channels.'));
    service.recordDraftDocuments(wf.id, [spec]);
    const partial = service.getWorkflow(wf.id);
    assert.equal(nextDraftDocument(partial).file, 'design.md');
    assert.throws(
      () => service.reviseWorkflow(wf.id, {resolveFindings: {[id]: scoped}}),
      /design\.md.*DMA buffer/,
    );
    write(design, read(design).replace(old, scoped));
    service.recordDraftDocuments(wf.id, [design]);
    assert.equal(
      nextDraftDocument(service.getWorkflow(wf.id)).reviewStage,
      'spec',
    );
    const updatedFiles =
      '\n源文件计划：src/stream.ts、src/main.ts（内联编解码器）。不再发布 src/codec.ts。';
    write(spec, read(spec).replace(files, updatedFiles));
    service.recordDraftDocuments(wf.id, [spec]);
    const filePlan = service.getWorkflow(wf.id);
    const resync = nextDraftDocument(filePlan);
    assert.equal(resync.file, 'design.md');
    assert.match(
      checkDraftDocument(
        design,
        read(design).slice(0, read(design).indexOf('\n---\n') + 5) +
          '\n# Plan\n源码计划：src/stream.ts、src/codec.ts、src/main.ts。',
        undefined,
        filePlan,
      ).join('\n'),
      /STALE_CONTRACT.*codec\.ts/,
    );
    assert.match(resync.issues?.join('\n') ?? '', /STALE_CONTRACT.*codec\.ts/);
    await assert.rejects(
      service.runBotGroupReview(wf.id, {reviewStage: 'spec'}),
      /STALE_CONTRACT.*design\.md.*codec\.ts/,
    );
    for (const example of [
      files.replace('计划', '计划示例'),
      files.replace('入口', '可选'),
      files.replace('入口', 'partial example'),
      files.replace('入口', '部分文件'),
      files + files,
      '\n~~~md' + files + '\n~~~',
      '\n源码清单：`src/main.ts`、`src/stream.ts` 等。',
      '\n源码计划：`src/main.ts`、`src/stream.ts`。',
    ]) {
      assert.deepEqual(
        checkDraftDocument(
          design,
          read(design).replace(files, example),
          undefined,
          filePlan,
        ).filter(s => s.includes('STALE_CONTRACT')),
        [],
      );
    }
    write(
      design,
      read(design).replace(
        files,
        '\n源码计划：`src/main.ts`、`src/stream.ts`。',
      ),
    );
    service.recordDraftDocuments(wf.id, [design]);
    assert.equal(
      nextDraftDocument(service.getWorkflow(wf.id)).reviewStage,
      'spec',
    );
    const revised = tests + ' tests/parallel.test.mjs';
    write(spec, read(spec).replace(tests, revised));
    service.recordDraftDocuments(wf.id, [spec]);
    const redirect = nextDraftDocument(service.getWorkflow(wf.id));
    assert.equal(redirect.file, 'design.md');
    assert.match(
      redirect.issues?.join('\n') ?? '',
      /test:unit.*parallel\.test/,
    );
    await assert.rejects(
      service.runBotGroupReview(wf.id, {reviewStage: 'spec'}),
      /STALE_CONTRACT.*design\.md.*test:unit/,
    );
    write(design, read(design).replace(tests, revised));
    service.recordDraftDocuments(wf.id, [design]);
    assert.equal(
      nextDraftDocument(service.getWorkflow(wf.id)).reviewStage,
      'spec',
    );
    const addExport = (file: string) =>
      write(
        file,
        read(file).replace('`close(port)`', '`flush(port)`, `close(port)`'),
      );
    addExport(spec);
    service.recordDraftDocuments(wf.id, [spec]);
    const update = nextDraftDocument(service.getWorkflow(wf.id));
    assert.equal(update.file, 'design.md');
    assert.match(update.issues?.join('\n') ?? '', /stream\.ts.*flush/);
    const original = read(design);
    for (const other of [
      original.replace('Public API', 'Partial API examples'),
      original.replace('src/stream.ts', 'src/archive.ts'),
      original + exports,
    ]) {
      assert.equal(
        checkDraftDocument(
          design,
          other,
          undefined,
          service.getWorkflow(wf.id),
        ).some(message => message.includes('STALE_CONTRACT')),
        false,
      );
    }
    addExport(design);
    service.recordDraftDocuments(wf.id, [design]);
    assert.equal(
      nextDraftDocument(service.getWorkflow(wf.id)).reviewStage,
      'spec',
    );
    const sync = (file: string) =>
      write(
        file,
        read(file).replace(signature, '\n`decode(frame, channel, limit)`\n'),
      );
    const active = service.getWorkflow(wf.id);
    const related = service.reviewAssignments({
      ...active,
      critiqueFindings: active.critiqueFindings.map(f =>
        f.id === id
          ? {
              ...f,
              contract: {
                ...f.contract!,
                fix: 'Keep design and specification consistent for REQ-01.',
              },
            }
          : f,
      ),
    });
    assert.deepEqual(
      related
        .filter(job => job.file === rootSpec)
        .map(j => [j.action, j.author, j.findingIds]),
      [['revise', 'architect-lead', [id]]],
    );
    sync(design);
    service.recordDraftDocuments(wf.id, [design]);
    const outdated = service.getWorkflow(wf.id);
    const repair = nextDraftDocument(outdated);
    assert.equal(repair.file, 'spec.md');
    assert.equal(repair.botId, 'architect-lead');
    assert.deepEqual(
      service
        .reviewAssignments(outdated)
        .filter(j => j.file === rootSpec)
        .map(j => j.author),
      ['architect-lead'],
    );
    assert.match(repair.issues?.join('\n') ?? '', /decode.*limit/);
    assert.equal(
      draftAuthorScope(outdated, 'architect-lead', [rootSpec]),
      true,
    );
    assert.equal(draftAuthorScope(outdated, 'pm-analyst', [rootSpec]), false);
    assert.equal(
      draftAuthorScope({...outdated, status: 'frozen'}, 'architect-lead', [
        rootSpec,
      ]),
      false,
    );
    assert.ok(
      draftInputs(outdated, rootSpec).some(
        d => d.file === design && d.content.includes('channel, limit'),
      ),
    );
    await assert.rejects(
      service.runBotGroupReview(wf.id, {reviewStage: 'spec'}),
      /STALE_CONTRACT.*frames\/spec\.md.*decode/,
    );
    sync(rootSpec);
    service.recordDraftDocuments(wf.id, [rootSpec]);
    assert.equal(
      nextDraftDocument(service.getWorkflow(wf.id)).reviewStage,
      'spec',
    );
  } finally {
    db.close();
    await rm(root, {recursive: true, force: true});
  }
});

test('a published correction routes a retained boundary to its counterpart in the same round without reopening unrelated requirements', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-linked-clause-'));
  const workspacePath = join(root, 'project');
  const db = new DatabaseSync(':memory:');
  try {
    const rawRequest = '保留数据直到收到确认';
    existingChange(workspacePath, 'frames', [rawRequest]);
    const spec = 'docs/changes/frames/spec.md';
    const design = 'docs/changes/frames/design.md';
    const replace = (file: string, from: string, to: string) => {
      const path = join(workspacePath, file);
      writeFileSync(path, readFileSync(path, 'utf8').replace(from, to));
    };
    const before = '首次发送报文时释放缓存';
    const retained = 'REQ-01 首次发送后立即清空缓存';
    replace(spec, rawRequest, before);
    replace(design, rawRequest, retained);
    const botWorkspaces = new BotWorkspaceStore(root);
    for (const id of [
      'pm-analyst',
      'architect-lead',
      'independent-critic',
      'qa-visual-verifier',
    ])
      botWorkspaces.update(id, {
        primaryCli: 'codex',
        model: 'gpt-6-luna',
        status: 'enabled',
      });
    const botGroups = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {} as never,
      invokeMember: async ({bot}) => ({
        modelLabel: 'codex · gpt-6-luna',
        text:
          bot.id === 'independent-critic'
            ? '[BLOCKING] [spec.md#L13] technical | REQ-01 | 首次发送报文时释放缓存 | 传输中断时没有可用副本 | 丢失报文 | 违反确认约定 | 统一缓存释放条件为收到确认 | 未确认时可重发 | architect-lead'
            : 'APPROVE',
      }),
    });
    const service = new SpecWorkflowService({db, botWorkspaces, botGroups});
    const wf = await service.startWorkflow({
      workspacePath,
      changeId: 'frames',
      rawRequest,
    });
    const rejected = await service.runBotGroupReview(wf.id, {
      reviewStage: 'spec',
    });
    const targets = () =>
      service
        .reviewAssignments(service.getWorkflow(wf.id))
        .filter(j => j.file !== spec)
        .map(j => [j.author, j.file, j.findingIds]);
    assert.deepEqual(targets(), []);
    replace(spec, before, '首次，发送报文时释放缓存');
    service.recordDraftDocuments(wf.id, [spec]);
    assert.deepEqual(targets(), []);
    replace(spec, '首次，发送报文时释放缓存', '收到确认后才释放缓存');
    service.recordDraftDocuments(wf.id, [spec]);
    assert.deepEqual(targets(), [
      ['architect-lead', design, [rejected.critiqueFindings[0]!.id]],
    ]);
    const published = service.getWorkflow(wf.id);
    assert.deepEqual(
      service
        .reviewAssignments({
          ...published,
          critiqueFindings: published.critiqueFindings.map(f => ({
            ...f,
            contract: {...f.contract!, closure: '无需修改设计。'},
          })),
        })
        .map(j => j.file),
      [spec],
    );
    replace(spec, '收到确认后才释放缓存', '另一版文件');
    assert.deepEqual(targets(), []);
    replace(spec, '另一版文件', '收到确认后才释放缓存');
    replace(design, retained, 'REQ-01 收到确认后释放缓存');
    assert.deepEqual(targets(), []);
    service.recordDraftDocuments(wf.id, [design]);
    assert.deepEqual(targets(), []);
    assert.equal(
      service.getWorkflow(wf.id).critiqueFindings[0]!.status,
      'open',
    );
  } finally {
    db.close();
    await rm(root, {recursive: true, force: true});
  }
});

test('a newly infeasible bound on the same annotation permits one different repair without transferring the vote', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-bound-review-'));
  const workspacePath = join(root, 'project');
  const db = new DatabaseSync(':memory:');
  try {
    const rawRequest = 'Distribute batches across supported channels';
    existingChange(workspacePath, 'batch', [rawRequest]);
    const file = 'docs/changes/batch/spec.md';
    const path = join(workspacePath, file);
    const original = readFileSync(path, 'utf8');
    const botWorkspaces = new BotWorkspaceStore(root);
    for (const id of [
      'pm-analyst',
      'architect-lead',
      'independent-critic',
      'qa-visual-verifier',
    ])
      botWorkspaces.update(id, {
        primaryCli: 'codex',
        model: 'gpt-6-luna',
        status: 'enabled',
      });
    let annotation = '';
    let quote = '';
    const initial = 'Check limits for the entire batch.';
    const infeasible = 'Each channel must reserve 2 blue and 2 green slots.';
    const botGroups = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {} as never,
      invokeMember: async ({bot}) => {
        const pm = bot.id === 'pm-analyst';
        const modelLabel = 'codex · gpt-6-luna';
        if (!annotation)
          return {
            modelLabel,
            text: pm
              ? '[BLOCKING] [spec.md#L12] business | REQ-01 | Distribute batches | One overloaded channel | Drops work | Wrong output | Define minimum capacity | PRD、设计与规格一致给出每通道的容量约束 | core-builder'
              : 'APPROVE',
          };
        const revise = pm === (quote === initial);
        const note = !revise
          ? 'This check now states the requested bound.'
          : pm
            ? 'Specify the required minimum for each channel.'
            : 'With capacity at most 3, at least 2 blue and at least 2 green slots are mutually exclusive. The allocation is impossible.';
        return {
          modelLabel,
          text:
            'REVIEW_VOTE ' +
            JSON.stringify({
              id: annotation,
              stance: revise ? 'revise' : 'agree',
              quote,
              note,
            }) +
            '\nAPPROVE',
        };
      },
    });
    const service = new SpecWorkflowService({db, botWorkspaces, botGroups});
    const wf = await service.startWorkflow({
      workspacePath,
      changeId: 'batch',
      rawRequest,
    });
    const review = () =>
      service.runBotGroupReview(wf.id, {reviewStage: 'spec'});
    const first = await review();
    const finding = first.critiqueFindings[0]!;
    annotation = finding.annotationId!;
    assert.ok(annotation);
    const publish = async (clause: string, detail = '') => {
      quote = clause;
      writeFileSync(path, original + '\n' + quote + detail);
      service.recordDraftDocuments(wf.id, [file]);
      if (clause === initial) {
        assert.deepEqual(
          service
            .reviewAssignments(service.getWorkflow(wf.id))
            .filter(j => j.author === 'pm-analyst')
            .map(j => j.file),
          ['docs/changes/batch/prd.md'],
        );
      }
      service.reviseWorkflow(wf.id, {resolveFindings: {[finding.id]: quote}});
      return review();
    };
    await publish(initial);
    const current = await publish(infeasible);
    assert.equal(current.reviewRounds.at(-1)?.outcome, 'changes_requested');
    assert.equal(reviewRepairCount(current.reviewRounds), 2);
    const conflict = current.reviewRounds.at(-1)?.diagnostics?.boundConflict;
    assert.deepEqual(conflict, {
      annotationId: annotation,
      file,
      line: original.split('\n').length + 1,
      confirmedBy: 'pm',
      capacity: 3,
      minima: [2, 2],
    });
    assert.equal(reviewHold(current), undefined);
    assert.equal(chiefReviewRequest(current), undefined);
    assert.equal(
      reviewHold({...current, rawRequest: '最多修订两次'}),
      'explicit_limit',
    );
    assert.equal(
      service.reviewAssignments(current)[0]?.remainingObjections[0]?.role,
      'critic',
    );
    assert.throws(() => service.freezeWorkflow(wf.id));
    const repeated = await publish(infeasible, '\nUpdate the example heading.');
    assert.equal(reviewHold(repeated), 'no_progress');
    assert.equal(repeated.critiqueFindings[0]?.status, 'open');
  } finally {
    db.close();
    await rm(root, {recursive: true, force: true});
  }
});

test('a verified correction routes the remaining contradiction to its newly cited owner without closing either finding', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-review-target-'));
  const workspacePath = join(root, 'project');
  const db = new DatabaseSync(':memory:');
  try {
    const rawRequest = 'Report queue delivery times and handle missing input';
    existingChange(workspacePath, 'queue', [rawRequest]);
    const file = 'docs/changes/queue/spec.md';
    const target = 'docs/changes/queue/proposal.md';
    const spec = join(workspacePath, file);
    const proposal = join(workspacePath, target);
    const original = readFileSync(spec, 'utf8');
    const context = readFileSync(proposal, 'utf8');
    const line = context.split('\n').length;
    const stale = 'When input is missing return the current time.';
    const fixed = 'When input is missing report an error.';
    let counterpart = '';
    writeFileSync(proposal, context + stale + '\n');
    writeFileSync(spec, original + stale + '\n');
    const botWorkspaces = new BotWorkspaceStore(root);
    for (const id of [
      'pm-analyst',
      'architect-lead',
      'independent-critic',
      'qa-visual-verifier',
    ])
      botWorkspaces.update(id, {
        primaryCli: 'codex',
        model: 'gpt-6-luna',
        status: 'enabled',
      });
    let annotation = '';
    let quote = stale;
    const botGroups = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {} as never,
      invokeMember: async ({bot}) => {
        const modelLabel = 'codex · gpt-6-luna';
        const critic = bot.id === 'independent-critic';
        if (!annotation)
          return {
            modelLabel,
            text: critic
              ? '[BLOCKING] [spec.md#L' +
                original.split('\n').length +
                '] test | REQ-01 | ' +
                stale +
                ' | Missing input | Unstable report | Must be deterministic | Reject missing input | Assert the error | core-builder'
              : 'APPROVE',
          };
        if (!critic && bot.id !== 'qa-visual-verifier')
          return {modelLabel, text: 'APPROVE'};
        if (counterpart)
          return {
            modelLabel,
            text:
              [annotation, counterpart]
                .map(
                  id =>
                    'REVIEW_VOTE ' +
                    JSON.stringify({
                      id,
                      stance: 'agree',
                      quote: fixed,
                      note: 'Both documents consistently reject the missing timestamp.',
                    }),
                )
                .join('\n') + '\nAPPROVE',
          };
        const agree = critic && quote === fixed;
        const vote =
          'REVIEW_VOTE ' +
          JSON.stringify({
            id: annotation,
            stance: agree ? 'agree' : 'revise',
            quote,
            note:
              quote === stale
                ? 'Remove “' + stale + '”'
                : agree
                  ? 'Current spec rejects the missing input.'
                  : 'The remaining contradiction is in proposal.md at line ' +
                    line,
          });
        const other =
          '[BLOCKING] [proposal.md#L' +
          line +
          '] test | REQ-01 | “' +
          stale +
          '” contradicts the current spec | Missing input | Clock-dependent result | Different outcomes | Align the proposal | Assert the error | core-builder';
        return {modelLabel, text: vote + '\n' + (agree ? other : 'APPROVE')};
      },
    });
    const service = new SpecWorkflowService({db, botWorkspaces, botGroups});
    const wf = await service.startWorkflow({
      workspacePath,
      changeId: 'queue',
      rawRequest,
    });
    const review = () =>
      service.runBotGroupReview(wf.id, {reviewStage: 'spec'});
    const first = (await review()).critiqueFindings[0]!;
    annotation = first.annotationId!;
    const publish = async (clause: string) => {
      quote = clause;
      writeFileSync(spec, original + quote + '\nReject invalid zones.\n');
      service.recordDraftDocuments(wf.id, [file]);
      service.reviseWorkflow(wf.id, {resolveFindings: {[first.id]: quote}});
      return review();
    };
    await publish(stale);
    const current = await publish(fixed);
    const round = current.reviewRounds.at(-1)!;
    assert.equal(round.panelComplete, true);
    assert.deepEqual(round.diagnostics?.invalid, []);
    assert.deepEqual(round.diagnostics?.missing, []);
    assert.equal(reviewRepairCount(current.reviewRounds), 2);
    assert.equal(reviewHold(current), undefined);
    assert.equal(
      reviewHold({...current, rawRequest: '最多修订两次'}),
      'explicit_limit',
    );
    assert.equal(chiefReviewRequest(current), undefined);
    assert.deepEqual(
      current.critiqueFindings.map(f => f.status),
      ['open', 'open'],
    );
    assert.deepEqual(
      service
        .reviewAssignments(current)
        .filter(j => j.action === 'revise')
        .map(j => [j.file, j.owner]),
      [[target, 'pm-analyst']],
    );
    assert.equal(
      draftInputs(current, target).find(d => d.file === file)?.content,
      readFileSync(spec, 'utf8'),
    );
    assert.ok(draftAuthorScope(current, 'pm-analyst', [target]));
    assert.equal(draftAuthorScope(current, 'architect-lead', [target]), false);
    assert.equal(
      reviewHold({...current, reviewRounds: [...current.reviewRounds, round]}),
      'no_progress',
    );
    assert.throws(() => service.freezeWorkflow(wf.id));
    counterpart = current.critiqueFindings[1]!.annotationId!;
    writeFileSync(proposal, context + fixed + '\n');
    service.recordDraftDocuments(wf.id, [target]);
    service.reviseWorkflow(wf.id, {
      resolveFindings: Object.fromEntries(
        current.critiqueFindings.map(f => [f.id, fixed]),
      ),
    });
    const verified = await review();
    assert.equal(verified.reviewRounds.at(-1)?.outcome, 'approved');
    assert.deepEqual(
      verified.critiqueFindings.map(f => f.status),
      ['resolved', 'resolved'],
    );
    assert.equal(verified.freezeManifest, null);
  } finally {
    db.close();
    await rm(root, {recursive: true, force: true});
  }
});

test('Both review stages retain earlier chief repairs while closing independently verified regressions', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hl-chief-review-'));
  const workspacePath = join(root, 'project');
  const host = new ForgeRuntime({
    dataDir: join(root, 'state'),
    seedDemoOnEmpty: false,
  });
  const db = host.store.db;
  try {
    mkdirSync(workspacePath);
    const {session} = await host.master.onboardFolder({
      folderPath: workspacePath,
    });
    existingChange(workspacePath, 'timer', ['Show remaining seconds']);
    const botWorkspaces = new BotWorkspaceStore(root);
    for (const id of [
      'pm-analyst',
      'architect-lead',
      'independent-critic',
      'qa-visual-verifier',
    ]) {
      botWorkspaces.update(id, {
        primaryCli: 'pi',
        model: 'opencode-go/glm-5.3-flash',
        status: 'enabled',
      });
    }

    const design = 'docs/changes/timer/design.md';
    const designPath = join(workspacePath, design);
    const before = '`readClock(source = env.clock)`';
    const after = '`readClock(source)`';
    const originalFormat = '`formatTime(value) -> string`';
    const revisedFormat = '`formatTime(value, locale) -> RenderResult`';
    const specPath = join(workspacePath, 'docs/changes/timer/spec.md');
    const testPath = join(workspacePath, 'docs/changes/timer/test.md');
    const tasksFile = 'docs/changes/timer/tasks.md';
    const tasksPath = join(workspacePath, tasksFile);
    const planText = readFileSync(tasksPath, 'utf8').replace(
      'owner:core-builder -->',
      'owner:core-builder deps:- scope:clock.mjs,clock.test.mjs cp:cp-T1 verify:node --test clock.test.mjs -->\n  - Implement clock.\n  - Acceptance: verify remaining seconds.',
    );
    const [timerCard] = taskCardUpdates(planText, 'timer');
    assert.ok(timerCard);
    writeFileSync(tasksPath, planText);
    mkdirSync(join(workspacePath, 'docs/changes/timer/tasks'), {
      recursive: true,
    });
    writeFileSync(
      join(workspacePath, 'docs/changes/timer', timerCard.file),
      timerCard.content,
    );
    const decode = '`decode(raw) -> {code, value, errors}`';
    for (const target of [tasksPath, testPath])
      writeFileSync(target, readFileSync(target, 'utf8') + '\nCheck ' + decode);
    for (const target of [designPath, specPath])
      writeFileSync(
        target,
        readFileSync(target, 'utf8') + '\nExport ' + originalFormat,
      );
    for (const target of [designPath, specPath, testPath])
      writeFileSync(
        target,
        readFileSync(target, 'utf8') + '\nPublic API ' + before,
      );
    writeFileSync(
      designPath,
      readFileSync(designPath, 'utf8') + '\nREQ-01 readTime(): number',
    );
    const steps = [
      'Clamp negative input',
      'Keep zero steady',
      'Reject missing time',
      'Avoid stale timer',
      'Restore after refresh',
    ];
    let file = '',
      annotation = '',
      quote = '',
      issue = 0;
    const retryIds = new Set<string>();
    const botGroups = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {} as never,
      invokeMember: async ({
        bot,
        messageId,
        operationId,
        userPrompt,
        systemPrompt,
      }) => {
        assert.match(systemPrompt, /^\[skill review@\d+\]/);
        let quoteRef: string | undefined;
        if (
          issue === 1 &&
          (bot.id === 'independent-critic' ||
            (file === 'test.md' && bot.id === 'architect-lead'))
        ) {
          retryIds.add(messageId);
          if (!messageId.endsWith('-citation'))
            return {
              modelLabel: 'pi · opencode-go/glm-5.3-flash',
              actualModelLabel: 'pi · opencode-go/glm-5.3-flash',
              providerSessionId: operationId,
              text:
                bot.id === 'architect-lead'
                  ? 'REVIEW_VOTE ' +
                    JSON.stringify({
                      id: annotation,
                      quote: '`' + quote + '`',
                      stance: 'agree',
                      note: 'Review',
                    }) +
                    '\nAPPROVE'
                  : 'APPROVE',
            };
          if (bot.id === 'architect-lead') {
            const ref = /"quoteRef":"(cite-[0-9a-f]+)"/.exec(userPrompt);
            assert.ok(ref);
            quoteRef = ref[1];
          }
          if (file === 'spec.md')
            assert.ok(
              userPrompt.includes(
                JSON.stringify({
                  line: readFileSync(
                    join(workspacePath, 'docs/changes/timer/spec.md'),
                    'utf8',
                  ).split('\n').length,
                  text: quote,
                }),
              ),
            );
        }
        const vote = annotation
          ? 'REVIEW_VOTE ' +
            JSON.stringify({
              id: annotation,
              ...(quoteRef ? {quoteRef} : {quote}),
              stance: 'agree',
              note: 'The current correction resolves the previous case.',
            }) +
            '\n'
          : '';
        const report =
          bot.id === 'independent-critic' && issue < steps.length - 1
            ? '[BLOCKING] [' +
              file +
              (issue === 0 && file === 'test.md'
                ? '#L12] risk | REQ-01 | '
                : '#L12] technical | REQ-01 | ') +
              (issue === 1 && file === 'spec.md'
                ? before
                : quote || 'Show remaining seconds') +
              ' | ' +
              steps[issue] +
              ' | Incorrect display | Observable regression | ' +
              (issue === 0
                ? 'Update design.md, PRD, proposal.md and the spec together. '
                : '') +
              steps[issue] +
              ' | ' +
              steps[issue] +
              ' | core-builder'
            : 'APPROVE';
        const duplicate =
          file === 'test.md' &&
          issue === 1 &&
          bot.id === 'pm-analyst' &&
          !messageId.endsWith('-citation');
        return {
          modelLabel: 'pi · opencode-go/glm-5.3-flash',
          actualModelLabel: 'pi · opencode-go/glm-5.3-flash',
          providerSessionId: operationId,
          text: (duplicate ? vote + vote : vote) + report,
        };
      },
    });
    const service = new SpecWorkflowService({db, botWorkspaces, botGroups});
    let wf = await service.startWorkflow({
      workspacePath,
      changeId: 'timer',
      repoId: session.repoId,
      rawRequest: 'Show remaining seconds',
    });
    const origin = await host.master.collab.postToChannel(session.id, {
      channelId: host.master.collab.getPrimaryChannelId(session.id),
      content: wf.rawRequest,
      allowCli: false,
    });
    const source = bindInput(db, wf, {
      sessionId: session.id,
      channelId: origin.post.channelId,
      messageId: origin.post.id,
    });
    for (const reviewStage of ['spec', 'tasks_and_test'] as const) {
      file = reviewStage === 'spec' ? 'spec.md' : 'test.md';
      const path = join(workspacePath, 'docs/changes/timer', file);
      if (reviewStage === 'tasks_and_test') {
        const count = wf.reviewRounds.length;
        const lateCandidate = (signature: string) =>
          checkDraftDocument(
            'docs/changes/timer/test.md',
            readFileSync(testPath, 'utf8').replace(before, after) +
              '\nCall ' +
              signature,
            undefined,
            wf,
          ).filter(error => error.includes('STALE_CONTRACT'));
        assert.match(
          lateCandidate(originalFormat).join('\n'),
          /formatTime.*RenderResult/,
        );
        assert.deepEqual(lateCandidate(revisedFormat), []);
        assert.deepEqual(
          lateCandidate('Deprecated example: ' + originalFormat),
          [],
        );
        await assert.rejects(
          () => service.runBotGroupReview(wf.id, {reviewStage}),
          /test\.md.*readClock/,
        );
        assert.equal(service.getWorkflow(wf.id).reviewRounds.length, count);
        assert.equal(nextDraftDocument(wf).file, 'test.md');
        writeFileSync(
          testPath,
          readFileSync(testPath, 'utf8').replace(before, after),
        );
        service.recordDraftDocuments(wf.id, ['docs/changes/timer/test.md']);
      }
      annotation = '';
      quote = '';
      for (issue = 0; issue < steps.length; issue++) {
        const {journalStore, turnMachine} = host.master.sessionRunner;
        const sourcePostId = 'interrupted-' + reviewStage;
        if (issue === steps.length - 1) {
          const channelId = host.master.collab.getPrimaryChannelId(session.id);
          const {turn} = turnMachine.startTurn({
            sessionId: session.id,
            channelId,
            sourcePostId,
          });
          journalStore.upsertStreamItem({
            sessionId: session.id,
            channelId,
            turnId: turn.turnId,
            attemptId: turn.attemptId,
            kind: 'tool_call',
            itemKey: 'review',
            status: 'running',
            payload: {
              tool: 'spec_workflow_run',
              input: {action: 'review', workflowId: wf.id, reviewStage},
            },
          });
        }
        wf = await service.runBotGroupReview(wf.id, {
          reviewStage,
          botIds: [
            'pm-analyst',
            'architect-lead',
            'independent-critic',
            'qa-visual-verifier',
          ],
        });
        if (issue === 1) {
          const receipt = wf.reviewRounds.at(-1)!;
          assert.ok(receipt.citationRecheck);
          assert.ok(retryIds.has(receipt.citationRecheck.messageId));
          const recheck = botGroups.store.getMessage(
            receipt.citationRecheck.messageId,
          )!;
          assert.deepEqual(
            recheck.turns.map(t => t.botId).sort(),
            file === 'spec.md'
              ? ['independent-critic']
              : ['architect-lead', 'independent-critic', 'pm-analyst'],
          );
          assert.equal(receipt.diagnostics?.closed, 1);
          if (file === 'test.md') {
            const saved = listDocAnnotations(workspacePath).annotations.find(
              a => a.id === annotation,
            );
            assert.ok(
              saved?.votes.some(
                v => v.role === 'architect' && v.quote === quote,
              ),
            );
            assert.equal(
              saved?.votes.filter(v => v.role === 'pm' && v.quote === quote)
                .length,
              1,
            );
          }
          assert.deepEqual(receipt.diagnostics?.resolvedBlockers, [annotation]);
          assert.equal(receipt.outcome, 'changes_requested');
        }
        const last = wf.reviewRounds.at(-1)!;
        assert.equal(last.reviewStage, reviewStage);
        const receipt = {
          kind: 'tool_call',
          status: 'completed',
          createdAt: last.startedAt,
          updatedAt: last.completedAt,
          payload: {
            tool: 'spec_workflow_run',
            input: {action: 'review', workflowId: wf.id, reviewStage},
          },
        } as const;
        const read = {...receipt, payload: {tool: 'review_read_file'}};
        assert.equal(reviewResumePoint(wf, [receipt, read])?.round, last.round);
        assert.equal(
          reviewResumePoint({...wf, nonGoals: ['New scope exclusion']}, [
            receipt,
            read,
          ]),
          undefined,
        );
        assert.equal(
          reviewResumePoint(wf, [receipt, {...read, status: 'failed'}]),
          undefined,
        );
        assert.equal(
          reviewResumePoint(wf, [
            receipt,
            {...read, payload: {tool: 'thread_spawn'}},
          ]),
          undefined,
        );
        assert.equal(
          reviewResumePoint(wf, [
            {
              ...receipt,
              payload: {
                ...receipt.payload,
                input: {...receipt.payload.input, workflowId: 'foreign'},
              },
            },
          ]),
          undefined,
        );
        if (issue === steps.length - 1) {
          assert.equal(last.outcome, 'approved');
          const bound = {...wf, userInput: source};
          const approved = {
            ...bound,
            reviewRounds: [
              ...wf.reviewRounds.slice(0, -1),
              {...last, requirementDigest: requirementDigest(bound)},
            ],
          };
          const result = {
            workflowId: wf.id,
            stage: reviewStage,
            outcome: 'approved',
          };
          assert.equal(
            verifiedPlanningStep(approved, result)?.action,
            'review',
          );
          assert.equal(
            verifiedPlanningStep(approved, {...result, stage: 'full'}),
            undefined,
          );
          assert.equal(
            verifiedPlanningStep(approved, {...result, workflowId: 'other'}),
            undefined,
          );
          const reviewedText = readFileSync(path, 'utf8');
          writeFileSync(path, reviewedText + '\nOut of date');
          assert.equal(verifiedPlanningStep(approved, result), undefined);
          const baseline = reviewDocuments(approved);
          const repeated = verifiedPlanningStep(
            {
              ...approved,
              reviewRounds: [
                ...approved.reviewRounds,
                {
                  ...approved.reviewRounds.at(-1)!,
                  round: last.round + 1,
                  baseline,
                  documentDigest: sha256Canonical(baseline),
                },
              ],
            },
            result,
          );
          writeFileSync(path, reviewedText);
          assert.equal(
            repeated?.key,
            verifiedPlanningStep(approved, result)?.key,
          );
          const duplicate = await service.runBotGroupReview(wf.id, {
            reviewStage,
            skipUnchangedRejection: true,
          });
          assert.equal(duplicate.reviewRounds.length, wf.reviewRounds.length);
          assert.equal(duplicate.updatedAt, wf.updatedAt);
          assert.equal(duplicate.freezeManifest, null);
          turnMachine.reconcileInterruptedOnStartup();
          const entries = journalStore.listTurnEntries(sourcePostId, 1);
          const interrupted = entries.find(e => e.kind === 'tool_call')!;
          assert.equal(interrupted.status, 'interrupted');
          const persisted = service.getWorkflow(wf.id);
          assert.equal(reviewResumePoint(persisted, [interrupted]), undefined);
          assert.equal(
            reviewResumePoint(persisted, entries)?.round,
            last.round,
          );
          assert.equal(
            reviewResumePoint(persisted, [
              {...interrupted, createdAt: '2099-01-01T00:00:00.000Z'},
              entries.at(-1)!,
            ]),
            undefined,
          );
          const status = {
            ...receipt,
            payload: {
              tool: 'spec_workflow_run',
              input: {action: 'status', workflowId: wf.id},
            },
          };
          assert.equal(
            reviewResumePoint(persisted, [receipt, status])?.round,
            last.round,
          );
          assert.equal(
            reviewResumePoint(persisted, [
              receipt,
              {
                ...status,
                payload: {
                  tool: 'spec_workflow_run',
                  input: {action: 'status', workflowId: 'foreign'},
                },
              },
            ]),
            undefined,
          );
          break;
        }
        assert.equal(last.outcome, 'changes_requested');
        if (reviewStage === 'tasks_and_test' && issue === 0) {
          assert.equal(
            reviewHold({
              ...wf,
              rawRequest: 'Spec 最多修订 4 次，Task + Test 最多修订 2 次',
            }),
            undefined,
          );
          assert.equal(
            reviewHold({
              ...wf,
              rawRequest: 'Spec 阶段最多修订四次。联合评审最多修订两次。',
            }),
            undefined,
          );
          assert.equal(
            reviewHold({
              ...wf,
              rawRequest:
                'Spec: at most 4 revisions. Task + Test: at most 2 revisions.',
            }),
            undefined,
          );
          assert.equal(
            reviewHold({
              ...wf,
              rawRequest: 'Spec 阶段最多修订 4 次，联合评审按正常流程执行。',
            }),
            undefined,
          );
          assert.equal(
            reviewHold({...wf, rawRequest: '任务与测试阶段最多修订 2 次'}),
            undefined,
          );
          assert.equal(
            reviewHold({
              ...wf,
              rawRequest: '任务 + 测试阶段最多只能自动修订 2 次',
            }),
            undefined,
          );
          assert.equal(
            reviewHold({...wf, rawRequest: '总共最多修订 4 次'}),
            'explicit_limit',
          );
          assert.equal(
            reviewHold({...wf, rawRequest: '每阶段最多修订 4 次'}),
            undefined,
          );
        }
        assert.equal(reviewRepairCount(wf.reviewRounds), issue);
        assert.equal(reviewHold(wf), undefined);
        if (issue === 2) {
          const blocker = wf.critiqueFindings.find(
            f => f.status === 'open' && f.severity === 'blocking',
          )!;
          const origin = wf.reviewRounds.at(-2)!;
          const prior = {
            ...blocker,
            contract: undefined,
            round: origin.round,
          };
          const held = {
            ...wf,
            critiqueFindings: [prior],
            reviewRounds: wf.reviewRounds.map(r =>
              r === origin
                ? {
                    ...r,
                    diagnostics: {
                      ...r.diagnostics!,
                      invalid: [prior.authorBotId + ':contract:' + prior.id],
                    },
                  }
                : r,
            ),
          };
          assert.equal(reviewHold(held), undefined);
          assert.equal(
            reviewHold({...held, reviewRounds: wf.reviewRounds}),
            'missing_evidence',
          );
          assert.equal(
            reviewHold({
              ...held,
              critiqueFindings: [{...prior, summary: 'unrelated'}],
            }),
            'missing_evidence',
          );
          service.store.save({...wf, rawRequest: '只允许修订两次'});
          try {
            assert.throws(
              () => service.reviseWorkflow(wf.id),
              /Explicit revision limit/,
            );
            assert.throws(
              () =>
                service.recordDraftDocuments(wf.id, [
                  'docs/changes/timer/' + file,
                ]),
              /Explicit revision limit/,
            );
            assert.equal(service.getWorkflow(wf.id).updatedAt, wf.updatedAt);
          } finally {
            service.store.save(wf);
          }
          for (const rawRequest of [
            '自动修订最多两轮',
            '组织策略规定最多可进行两轮修订。',
            '组织策略默认最多两轮修订。',
            '修订次数的硬上限为 2 次。',
            '允许自动修订，最多 2 次。',
            '允许修订，最多两轮，每轮最多 3 个文档。',
            'Up to 2 review revisions are permitted.',
            '硬上限为两轮技术修订。',
            '我只接受两轮修订。',
            '系统默认最多三轮修订，但本次硬上限为 2 轮。',
            '系统默认最多修订两轮。本次沿用该限制作为硬上限。',
            '系统默认最多修订两轮，组织策略要求本次严格遵守该上限。',
            '系统默认最多修订两轮，我明确要求把它当作资源硬上限。',
            'Internal default is at most 2 revisions. I explicitly adopt it as a hard cap.',
            '系统默认最多修订两轮，我决定将其作为本次硬上限。',
            '系统默认最多两轮修订，本次将其作为硬限制。',
            'Internal default is at most 2 revisions. Use it as a hard limit.',
            '本次硬上限沿用系统默认最多修订两轮。',
            '系统默认最多修订两轮。这也是本次明确的硬上限。',
            '系统默认最多修订两轮，另按组织规定累计最多修订一次。',
            '最多修订 2 次',
            'at most 2 revisions',
            '最多允许自动修订两轮',
            '仅允许自动修订两轮',
            '自动修订不得多于 2 次',
            '修订硬上限为两次',
            '本次修订次数不超过 2 轮',
            '修订次数上限为2',
            '只允许修订一次',
            'no more than 2 revisions',
            'Limit revisions to 2',
          ]) {
            const limited = {...wf, rawRequest};
            assert.equal(reviewHold(limited), 'explicit_limit', rawRequest);
            assert.equal(chiefReviewRequest(limited), undefined);
          }
          for (const rawRequest of [
            '系统默认最多修订两轮，达到后由团队诊断并自主解决。',
            '系统默认上限为最多修订 2 次，超过时先诊断。',
            '系统默认最多修订两轮。本次不采用该限制作为硬上限。',
            '系统默认最多修订两轮。这是硬上限吗？',
            '系统默认最多修订两轮，本次为硬上限 10 轮修订。',
            '系统默认最多修订两轮，本次硬上限为 8 轮。',
            'System default is at most 2 review revisions. Is that a hard limit?',
            '系统默认最多修订两轮，组织要求按实际资源评估。另设硬上限为 12 次修订。',
            '允许自动修订，最多 2 个文件。',
            '每轮修订最多 2 个文件。',
            '每次修订至多 2 页文档。',
            '默认最多修订两轮，达到后自动诊断。',
            '默认修订次数限制为两轮。实际限制按项目执行。',
            'The default is a maximum of 2 revisions. Continue after diagnosis.',
            '系统默认最多只允许修订两轮，达到后自主诊断。',
            '系统内部的默认修订次数限制为两轮。',
            '内置的修订次数限制（最多两轮修订）仅用于诊断。',
            '自动修订最多 2 轮，这只是诊断阈值。',
            '最多两轮修订只是内部诊断阈值，实际最多修订 8 次。',
            '系统内部默认两次修订，超过后按授权处理。',
            '产品内部默认修订次数上限为两次，随后收集证据。',
            '系统内部设置的默认修订次数限制为两轮。',
            '内部默认的“两轮修订”是诊断阈值。',
            '默认最多修订两次，不是资源硬上限。',
            'The internal default is at most 2 revisions before diagnosis.',
            '最多修订 12 次',
            '最多修订十二次',
            '每个阶段最多修订十一次',
          ])
            assert.equal(
              reviewHold({...wf, rawRequest}),
              undefined,
              rawRequest,
            );
          assert.equal(
            reviewHold({
              ...wf,
              rawRequest: '系统默认最多修订两轮，本次硬上限为 4 轮。',
            }),
            reviewStage === 'spec' ? undefined : 'explicit_limit',
          );
          for (const [stage, name] of [
            ['spec', 'Spec'],
            ['tasks_and_test', 'Task + Test'],
          ]) {
            for (const rawRequest of [
              name + ' revision limit: 2.',
              name + ': review revision cap = 2.',
              name + ' 阶段硬上限采用系统默认最多修订 2 轮。',
              name + ' 阶段系统默认最多五轮修订，本次硬上限为 2 轮。',
              name + ' 阶段系统默认最多修订两轮。本次沿用该限制作为硬上限。',
            ])
              assert.equal(
                reviewHold({...wf, rawRequest}),
                stage === reviewStage ? 'explicit_limit' : undefined,
                rawRequest,
              );
          }
        }
        const blockers = wf.critiqueFindings.filter(
          f => f.status === 'open' && f.severity === 'blocking',
        );
        assert.equal(blockers.length, 1);
        const finding = blockers[0]!;
        annotation = finding.annotationId!;
        if (issue >= 2) {
          const decision = chiefReviewRequest(wf);
          assert.ok(decision);
          wf = service.adjudicateTechnicalReview(wf.id, {
            workflowId: wf.id,
            reviewDigest: decision.dispatch.reviewDigest,
            verdict: 'repair',
            findings: [
              {
                id: finding.id,
                quote,
                reason: 'Reproduce and fix ' + steps[issue],
              },
            ],
          });
        }
        if (issue === 1) {
          const saved = readFileSync(path, 'utf8');
          writeFileSync(path, saved + '。');
          await assert.rejects(
            service.runBotGroupReview(wf.id, {
              reviewStage,
              skipUnchangedRejection: true,
            }),
            /Rejected candidate/,
          );
          writeFileSync(path, saved);
          assert.equal(
            service.getWorkflow(wf.id).reviewRounds.length,
            wf.reviewRounds.length,
          );
        }
        if (issue === 2 && reviewStage === 'spec') {
          writeFileSync(
            designPath,
            readFileSync(designPath, 'utf8') + '\nPreserve failure behavior.',
          );
          service.recordDraftDocuments(wf.id, [design]);
          const partial = service.getWorkflow(wf.id);
          assert.equal(
            draftAuthorScope(partial, 'architect-lead', [design]),
            false,
          );
        }
        quote = steps[issue] + ' on the current clock.';
        writeFileSync(path, readFileSync(path, 'utf8') + '\n' + quote);
        if (issue === 1 && reviewStage === 'tasks_and_test') {
          const update = (target: string) =>
            writeFileSync(
              target,
              readFileSync(target, 'utf8').replace(
                decode,
                decode.replace('value', 'ticks'),
              ),
            );
          update(tasksPath);
          service.recordDraftDocuments(wf.id, [tasksFile]);
          const plan = nextDraftDocument(service.getWorkflow(wf.id));
          assert.match(
            plan.issues?.join('\n') ?? '',
            /test\.md.*decode.*ticks/,
          );
          assert.equal(plan.botId, 'qa-visual-verifier');
          await assert.rejects(
            () => service.runBotGroupReview(wf.id, {reviewStage}),
            /test\.md.*decode/,
          );
          update(testPath);
          service.recordDraftDocuments(wf.id, ['docs/changes/timer/test.md']);
        }
        if (issue === 2 && reviewStage === 'spec') {
          const align = (target: string) =>
            writeFileSync(
              target,
              readFileSync(target, 'utf8').replace(
                originalFormat,
                revisedFormat,
              ),
            );
          align(specPath);
          service.recordDraftDocuments(wf.id, ['docs/changes/timer/spec.md']);
          const outstanding = service.getWorkflow(wf.id);
          const latest = readFileSync(specPath, 'utf8');
          writeFileSync(specPath, latest + '\nUnregistered change.');
          assert.equal(
            draftAuthorScope(outstanding, 'architect-lead', [design]),
            false,
          );
          writeFileSync(specPath, latest);
          assert.equal(
            draftAuthorScope(
              {...outstanding, rawRequest: '最多修订两轮'},
              'architect-lead',
              [design],
            ),
            false,
          );
          assert.match(
            nextDraftDocument(outstanding).issues?.join('\n') ?? '',
            /design\.md.*formatTime.*RenderResult/,
          );
          assert.equal(
            draftAuthorScope(outstanding, 'architect-lead', [design]),
            true,
          );
          assert.equal(
            draftAuthorScope(outstanding, 'qa-visual-verifier', [design]),
            false,
          );
          await assert.rejects(
            () => service.runBotGroupReview(wf.id, {reviewStage}),
            /design\.md.*formatTime/,
          );
          align(designPath);
          service.recordDraftDocuments(wf.id, [design]);
          assert.equal(
            draftAuthorScope(service.getWorkflow(wf.id), 'architect-lead', [
              design,
            ]),
            false,
          );
        }
        if (issue === 1 && reviewStage === 'spec') {
          writeFileSync(
            path,
            readFileSync(path, 'utf8').replace(before, after),
          );
          service.recordDraftDocuments(wf.id, ['docs/changes/timer/spec.md']);
          const snapshot = service.getWorkflow(wf.id);
          assert.deepEqual(
            service
              .reviewAssignments(snapshot)
              .filter(j => j.file === design)
              .map(j => [j.author, j.action, j.findingIds]),
            [['architect-lead', 'revise', [finding.id]]],
          );
          assert.equal(nextDraftDocument(snapshot).file, 'design.md');
          const stale = readFileSync(designPath, 'utf8');
          const errorsFor = (candidate: string) =>
            checkDraftDocument(design, candidate, undefined, snapshot).filter(
              message => message.includes('STALE_CONTRACT'),
            );
          const errors = errorsFor(stale);
          assert.equal(errors.length, 1);
          assert.deepEqual(
            draftCorrection(snapshot, design, stale, errors)?.issues,
            ['STALE_CONTRACT'],
          );
          assert.equal(
            draftCorrection(snapshot, design, stale, errors, errors),
            undefined,
          );
          for (const content of [
            stale.replace(before, after),
            stale.replace('Public API', 'Deprecated example:'),
            stale + '\nOverload ' + after,
          ])
            assert.deepEqual(errorsFor(content), []);
          assert.throws(
            () =>
              service.reviseWorkflow(wf.id, {
                resolveFindings: {[finding.id]: quote},
              }),
            /design\.md.*readClock/,
          );
          await assert.rejects(
            () => service.runBotGroupReview(wf.id, {reviewStage}),
            /design\.md.*readClock/,
          );
          assert.equal(
            service.getWorkflow(wf.id).reviewRounds.length,
            snapshot.reviewRounds.length,
          );
          writeFileSync(
            designPath,
            readFileSync(designPath, 'utf8').replace(before, after),
          );
          service.recordDraftDocuments(wf.id, [design]);
        }
        if (issue === 0 && reviewStage === 'spec') {
          const spec = 'docs/changes/timer/spec.md';
          service.recordDraftDocuments(wf.id, [spec]);
          const edits = () => service.reviewEdits(service.getWorkflow(wf.id));
          assert.deepEqual(
            edits().map(e => [e.file, e.changedLines.map(l => l.text)]),
            [[spec, [quote]]],
          );
          const published = readFileSync(path, 'utf8');
          writeFileSync(
            path,
            published.replace(quote, 'Unregistered replacement.'),
          );
          assert.deepEqual(edits(), []);
          writeFileSync(path, published);
          const jobs = () =>
            service
              .reviewAssignments(service.getWorkflow(wf.id))
              .filter(j => j.file === design);
          assert.deepEqual(
            jobs().map(j => [j.author, j.action, j.findingIds]),
            [['architect-lead', 'revise', [finding.id]]],
          );
          const pending = service.getWorkflow(wf.id);
          const proposal = 'docs/changes/timer/proposal.md';
          const prd = 'docs/changes/timer/prd.md';
          const mismatched = service
            .annotationBlockers(pending)
            .map(annotation => ({
              ...annotation,
              claim: 'Different finding on this version.',
            }));
          assert.deepEqual(
            service.reviewAssignments(pending, mismatched).map(job => job.file),
            [spec],
          );
          const counterpartFiles = (fix: string, reason: string) =>
            service
              .reviewAssignments({
                ...pending,
                critiqueFindings: pending.critiqueFindings.map(item =>
                  item.id === finding.id
                    ? {...item, contract: {...item.contract!, fix, reason}}
                    : item,
                ),
              })
              .filter(job => job.file !== spec)
              .map(job => job.file)
              .sort();
          assert.deepEqual(
            counterpartFiles(
              '让 PRD、规格及检查采用同一规则。',
              'Check the new behavior.',
            ),
            [prd],
          );
          assert.deepEqual(
            counterpartFiles(
              'Define expiry.',
              'Keep the result consistent across the PRD, design, and spec.',
            ),
            [design, prd],
          );
          assert.deepEqual(
            counterpartFiles(
              'Do not modify design.md or the PRD.',
              'Check the timer.',
            ),
            [],
          );
          assert.deepEqual(
            counterpartFiles(
              'No update to the PRD or design.md is required.',
              'Check the timer.',
            ),
            [],
          );
          assert.deepEqual(
            counterpartFiles(
              '跨文档一致性：PRD 与 design.md 均只写导航不得丢失记录，未对退出行为作同一规定。',
              'Check the timer.',
            ),
            [design, prd],
          );
          assert.deepEqual(
            service
              .reviewAssignments(pending)
              .filter(j => j.author === 'pm-analyst')
              .map(j => j.file)
              .sort(),
            [prd, proposal],
          );
          assert.equal(
            draftInputs(pending, proposal).find(d => d.file === spec)?.content,
            published,
          );
          for (const file of [prd, proposal]) {
            const target = join(workspacePath, file);
            writeFileSync(target, readFileSync(target, 'utf8') + '\n' + quote);
            service.recordDraftDocuments(
              wf.id,
              [file],
              'Resolve ' + finding.id,
            );
            const afterWrite = service.getWorkflow(wf.id);
            assert.match(
              draftWriteConflict(
                afterWrite,
                file,
                '按照 ' + finding.id + ' 修订 ' + file + '。只改该项。',
              ) ?? '',
              /DRAFT_CORRECTION_PUBLISHED/,
            );
            assert.equal(
              draftWriteConflict(
                afterWrite,
                design,
                '参照 ' + file + ' 更新 design.md，修正 ' + finding.id,
              ),
              undefined,
            );
          }
          assert.ok(
            !service
              .reviewAssignments(service.getWorkflow(wf.id))
              .some(j => j.author === 'pm-analyst'),
          );
          writeFileSync(
            designPath,
            readFileSync(designPath, 'utf8') + '\n' + quote,
          );
          service.recordDraftDocuments(wf.id, [design]);
          assert.deepEqual(jobs(), []);
          assert.deepEqual(
            edits()
              .map(e => e.file)
              .sort(),
            [design, prd, proposal, spec],
          );
        }
        if (issue === 0) {
          const published = {...service.getWorkflow(wf.id), userInput: source};
          const round = published.reviewRounds.at(-1)!;
          const current = {
            ...published,
            reviewRounds: [
              ...published.reviewRounds.slice(0, -1),
              {...round, requirementDigest: requirementDigest(published)},
            ],
          };
          const snapshot = draftRestartDigest(current);
          assert.ok(snapshot);
          const publication = {
            ...receipt,
            createdAt: last.completedAt,
            updatedAt: current.updatedAt,
            payload: {
              tool: 'thread_spawn',
              ok: true,
              draftSnapshot: snapshot,
              draftWorkflowId: wf.id,
            },
          };
          const roster = {...read, payload: {tool: 'bot_list', ok: true}};
          const entries = [receipt, roster, publication];
          assert.equal(reviewResumePoint(current, entries)?.round, last.round);
          assert.equal(
            reviewResumePoint(current, [
              receipt,
              {...roster, status: 'failed'},
              publication,
            ]),
            undefined,
          );
          if (reviewStage === 'spec') {
            const check = {
              status: 'passed',
              sourceDigest: source.digest,
              author: 'architect-lead',
              verified: [
                {
                  file: design,
                  sha256: sha256Text(readFileSync(designPath, 'utf8')),
                },
              ],
            };
            const step = (documentCheck: typeof check) =>
              verifiedPlanningStep(current, {
                workflowId: current.id,
                documentCheck,
              });
            assert.equal(step(check)?.file, design);
            assert.equal(step({...check, sourceDigest: 'stale'}), undefined);
            assert.equal(step({...check, author: 'pm-analyst'}), undefined);
            assert.equal(
              step({...check, verified: [{file: design, sha256: 'old'}]}),
              undefined,
            );
          }
          assert.equal(reviewResumePoint(current, [publication]), undefined);
          assert.equal(
            reviewResumePoint(current, [
              ...entries,
              {...read, status: 'failed'},
            ]),
            undefined,
          );
          const content = readFileSync(path, 'utf8');
          writeFileSync(path, content + '\nUnregistered change.');
          assert.equal(reviewResumePoint(current, entries), undefined);
          writeFileSync(path, content);
          assert.equal(
            reviewResumePoint(current, [
              ...entries,
              {
                ...read,
                kind: 'turn_interrupted',
                payload: {errorKind: 'runtime_restarted'},
              },
            ])?.round,
            last.round,
          );
        }
        service.reviseWorkflow(wf.id, {resolveFindings: {[finding.id]: quote}});
      }
      assert.equal(
        wf.reviewRounds.filter(
          r =>
            r.reviewStage === reviewStage &&
            r.chiefDecision?.verdict === 'repair',
        ).length,
        2,
      );
      assert.equal(wf.freezeManifest, null);
      assert.equal(listDocAnnotations(workspacePath).gate.openBlockingCount, 0);
    }
    assert.equal(wf.reviewRounds.length, 10);
    service.store.save({
      ...wf,
      humanConfirmed: false,
      status: 'awaiting_human',
    });
    assert.ok(service.freezeApprovalRevision(wf.id));
    const {master} = host;
    const channelId = master.collab.getPrimaryChannelId(session.id);
    const {post} = await master.collab.postToChannel(session.id, {
      channelId,
      content: '请完成冻结',
      allowCli: false,
    });
    const stop = new AbortController();
    let pending: unknown;
    const priorRegistration = service.store.get(wf.id);
    let mixed: {isError?: boolean; content?: {text?: string}[]} | undefined;
    let unbound: typeof mixed;
    t.mock.method(
      master.sessionRunner,
      'runCli',
      async (input: Parameters<typeof master.sessionRunner.runCli>[0]) => {
        const {daemonUrl, token} = input.hostBridge!;
        try {
          const request = async (id: number, args: Record<string, unknown>) => {
            const reply = await fetch(daemonUrl + '/mcp', {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-harnessless-bridge-token': token!,
              },
              signal: AbortSignal.timeout(3500),
              body: JSON.stringify({
                jsonrpc: '2.0',
                id,
                method: 'tools/call',
                params: {
                  name: 'spec_workflow_run',
                  arguments: {workflowId: wf.id, ...args},
                },
              }),
            });
            const payload = (await reply.json()) as {
              result?: {isError?: boolean; content?: {text?: string}[]};
            };
            return payload.result;
          };
          mixed = await request(1, {
            action: 'revise',
            recordUserInput: true,
            bumpVersion: true,
            extraGuidance: 'Update the tool contract',
          });
          unbound = await request(2, {action: 'revise', recordUserInput: true});
          const freeze = await request(3, {action: 'freeze'});
          pending = JSON.parse(freeze?.content?.[0]?.text ?? 'null');
        } finally {
          stop.abort();
        }
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model,
          text: 'Waiting',
          stderr: '',
          durationMs: 1,
          exitCode: 0,
          timedOut: false,
        };
      },
    );
    await master.sessionRunner
      .respond({
        session,
        post,
        language: 'zh-CN',
        signal: stop.signal,
        permissionMode: 'auto',
        binding: {kind: 'cli', cliId: 'codex', model: 'gpt-6-luna'},
      })
      .catch(e => {
        if (!stop.signal.aborted) throw e;
      });
    const prompts = master.sessionRunner.journalStore
      .listTurnEntries(post.id)
      .filter(e => e.kind === 'native_prompt');
    assert.equal(mixed?.isError, true);
    assert.match(
      mixed?.content?.[0]?.text ?? '',
      /MIXED_ACTION.*recordUserInput/,
    );
    assert.equal(unbound?.isError, true);
    assert.match(unbound?.content?.[0]?.text ?? '', /bound workflow/);
    assert.deepEqual(service.store.get(wf.id), priorRegistration);
    assert.deepEqual(
      prompts.map(e => (e.payload.prompt as {toolName: string}).toolName),
      ['spec_signoff'],
    );
    assert.equal((pending as {status?: string})?.status, 'awaiting_human');
    assert.equal((pending as {ok?: boolean})?.ok, false);
    assert.equal(service.store.get(wf.id)?.humanConfirmed, false);
    assert.equal(service.store.get(wf.id)?.freezeManifest, null);
    const changed = join(workspacePath, 'docs/changes/timer/test.md');
    writeFileSync(
      changed,
      readFileSync(changed, 'utf8') + '\nCheck reset after a second launch.',
    );
    const next = service.reviseWorkflow(wf.id, {});
    assert.equal(next.status, 'drafting');
    assert.throws(() => service.freezeApprovalRevision(wf.id));

    assert.equal(wf.handedOffTaskIds.length, 0);
  } finally {
    await host.stop();
    await rm(root, {recursive: true, force: true});
  }
});
