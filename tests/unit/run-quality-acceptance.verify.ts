import {createHash} from 'node:crypto';
import {backup} from 'node:sqlite';
import {browserArchiveTarget} from '../../src/main/verification/testing/frozen-project-records.ts';
import {readReviewPage} from '../../src/main/codex/codex-review-files.ts';
import {missingTestTitles} from '../../src/main/bots/scoped-bot-edit.ts';
import {scopedTestCases} from '../../src/main/spec-workflow/frozen-execution.ts';
import {testFindings} from '../../src/main/verification/testing/quality-findings.ts';
import {executeAcceptancePipeline} from '../../src/main/verification/testing/acceptance-pipeline.ts';
import {workflowTestPlan} from '../../src/main/verification/testing/bot-verification.ts';
import {executeTestSuite} from '../../src/main/verification/testing/executor.ts';
import {projectManagesDependencies} from '../../src/main/verification/sandbox/chromium.ts';
import {decideTestGate} from '../../src/main/verification/testing/report.ts';
import {TaskGitCandidate} from '../../src/main/git/task-git-candidate.ts';
import {
  extendsSuite,
  extendsReviewedSuite,
  pinnedBrowserManifest,
} from '../../src/main/verification/testpilot-candidate.ts';
import {
  failedAssertion,
  diagnosedFinding,
} from '../../src/main/verification/testing/assertion-diagnosis.ts';
import {repairLane} from '../../src/main/verification/testing/run-acceptance.ts';
import {existingChange} from './existing-change.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  appendFileSync,
  linkSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {BotGroupRuntime} from '../../src/main/bots/bot-group-runtime.ts';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {SpecWorkflowService} from '../../src/main/spec-workflow/spec-workflow-service.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {readAcceptancePlan} from '../../src/main/verification/testing/acceptance-plan.ts';
import {RunAcceptance} from '../../src/main/verification/testing/run-acceptance.ts';
import {
  previewMeasurements,
  readTableCheck,
} from '../../src/main/verification/testing/table-check.ts';

test('only the pinned dependency-free candidate can borrow the exact Playwright runner for offline staging', () => {
  const manifest = Buffer.from('{"scripts":{"start":"node app.mjs"}}');
  const lock = Buffer.from(
    '{"packages":{"":{"dependencies":{"@playwright/test":"1.58.0"}},"node_modules/@playwright/test":{"version":"1.58.0"}}}',
  );
  const pin = createHash('sha256')
    .update(manifest)
    .update('\n')
    .update(lock)
    .digest('hex');
  const staged = pinnedBrowserManifest(manifest, lock, pin);
  assert.deepEqual(JSON.parse(staged.toString()), {
    private: true,
    dependencies: {'@playwright/test': '1.58.0'},
  });
  assert.equal(manifest.toString(), '{"scripts":{"start":"node app.mjs"}}');
  assert.throws(
    () => pinnedBrowserManifest(Buffer.from('{}'), lock, pin),
    /changed/,
  );
  assert.throws(
    () => pinnedBrowserManifest(manifest, Buffer.from('{}'), pin),
    /changed/,
  );
  const deps = Buffer.from('{"dependencies":{"example":"1.0.0"}}');
  const another = createHash('sha256')
    .update(deps)
    .update('\n')
    .update(lock)
    .digest('hex');
  assert.equal(pinnedBrowserManifest(deps, lock, another), deps);
});

test('only a registered suite with a compatible isolated Playwright tool can use the host runner without a project lock', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-registered-suite-'));
  const manifest = join(dir, 'package.json');
  const declare = (version: string, extra = {}) =>
    writeFileSync(
      manifest,
      JSON.stringify({
        private: true,
        devDependencies: {'@playwright/test': version},
        ...extra,
      }),
    );
  try {
    const key = 'HARNESSLESS_TESTPILOT_NPM_PIN';
    const original = process.env[key];
    try {
      process.env[key] = 'pinned';
      assert.equal(projectManagesDependencies(dir, true), true);
      declare('^1.52.0');
      assert.equal(projectManagesDependencies(dir, true), true);
    } finally {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    }
    declare('^1.52.0');
    assert.equal(projectManagesDependencies(dir), true);
    assert.equal(projectManagesDependencies(dir, true), false);
    for (const incompatible of [
      '2.0.0',
      '1.52.0',
      '~1.52.0',
      '^1.999.0',
      'file:../package',
      '*',
    ]) {
      declare(incompatible);
      assert.equal(projectManagesDependencies(dir, true), true, incompatible);
    }
    for (const extra of [
      {dependencies: {runtime: '1.0.0'}},
      {devDependencies: {'@playwright/test': '^1.52.0', other: '1.0.0'}},
      {workspaces: ['packages/*']},
      {overrides: {playwright: '1.52.0'}},
    ]) {
      declare('^1.52.0', extra);
      assert.equal(projectManagesDependencies(dir, true), true);
    }
    declare('^1.52.0');
    writeFileSync(join(dir, 'package-lock.json'), '{}');
    assert.equal(projectManagesDependencies(dir, true), true);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('TSV previews count quoted records without inventing acceptance targets', () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-measure-'));
  const query = {file: 'notes.tsv', operation: 'rows'};
  try {
    writeFileSync(
      join(root, query.file),
      'note\tqty\r\n"part\tone\r\n""continued"""\t2\r\nlast\t3\r\n',
    );
    const preview = previewMeasurements(root, [
      query,
      {...query, operation: 'sum', column: 'qty'},
    ]);
    assert.equal(preview.admissibleForSignoff, false);
    assert.equal(preview.ok, true);
    assert.deepEqual(
      preview.measurements.map(m => m.criterionId),
      ['preview-1', 'preview-2'],
    );
    assert.deepEqual(
      preview.measurements.map(m => [m.actual, m.decision]),
      [
        [2, 'OBSERVED'],
        [5, 'OBSERVED'],
      ],
    );
    assert.throws(() => readTableCheck(query));
    assert.throws(() => readTableCheck({...query, expected: null}));
    const measured = previewMeasurements(root, [
      {id: 'AC-zero', ...query, expected: 0},
      {id: 'AC-value', ...query, expected: 2},
    ]);
    assert.deepEqual(
      measured.measurements.map(m => m.decision),
      ['FAIL', 'PASS'],
    );
    writeFileSync(join(root, 'bad.tsv'), 'value\tqty\r\n"unfinished\t2\r\n');
    linkSync(join(root, query.file), join(root, 'linked.tsv'));
    const failures = previewMeasurements(
      root,
      ['bad.tsv', 'linked.tsv', 'missing.tsv'].map((file, i) => ({
        id: 'AC-' + i,
        file,
        operation: 'rows',
      })),
    );
    assert.equal(failures.ok, false);
    assert.deepEqual(
      failures.measurements.map(m => m.decision),
      ['BLOCKED', 'BLOCKED', 'BLOCKED'],
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

const criteria = [
  {
    id: 'AC-ADD',
    requirementId: 'REQ-01',
    required: true,
    kind: 'functional',
    condition: '2 + 3 returns 5.',
    tableCheck: {
      operation: 'sum',
      column: 'amount',
      file: 'result.tsv',
      expected: 5,
    },
  },
  {
    id: 'AC-TOTAL',
    requirementId: 'REQ-01',
    required: true,
    kind: 'integration',
    condition: 'A two-operation total uses both real summands.',
  },
];
const acceptancePlan = {
  criteria,
  policy: {
    schemaVersion: 2,
    tasks: {
      'Arithmetic/Add': {
        framework: 'node',
        level: 'unit',
        files: ['tests/add.test.mjs'],
        acceptanceCases: {'AC-ADD': 'adds two operands'},
      },
    },
    integrationGroups: [
      {
        id: 'total',
        tasks: ['Arithmetic/Add'],
        suite: {
          framework: 'node',
          level: 'integration',
          files: ['tests/total.test.mjs'],
          acceptanceCases: {'AC-TOTAL': 'combines real operations'},
        },
      },
    ],
  },
};

test('a passing test under another name leaves its frozen criterion open for scoped repair', () => {
  const {suites} = readAcceptancePlan(acceptancePlan, ['REQ-01']);
  const key = 'Arithmetic/Add';
  const file = 'tests/add.test.mjs';
  const command = 'node --test ' + file;
  const scope = ['math.mjs', file];
  const registered = scopedTestCases(suites, command, scope);
  assert.deepEqual(scopedTestCases(suites, command, ['math.mjs']), []);
  assert.deepEqual(
    scopedTestCases(suites, 'node --test tests/total.test.mjs', scope),
    [],
  );
  const wrong = "test('adds operands', run); // adds two operands";
  assert.deepEqual(missingTestTitles(registered, new Map([[file, wrong]])), [
    {suite: key, files: [file], id: 'AC-ADD', title: 'adds two operands'},
  ]);
  assert.deepEqual(
    missingTestTitles(
      registered,
      new Map([[file, wrong + "\ntest('adds two operands', run);"]]),
    ),
    [],
  );
  assert.deepEqual(
    missingTestTitles(
      registered,
      new Map([[file, 'test(computeTitle(), run);']]),
    ),
    [],
  );
});

test('a successful Worker cannot promote a failed or unexecuted required suite, and an approval expires when the candidate changes', async () => {
  assert.throws(
    () =>
      readAcceptancePlan(
        {
          ...acceptancePlan,
          criteria: [
            ...criteria,
            {
              id: 'AC-MISSING',
              requirementId: 'REQ-01',
              required: true,
              kind: 'nonfunctional',
              condition: 'Bounded run time',
            },
          ],
        },
        ['REQ-01'],
      ),
    /no executable case mapping/,
  );
  const temp = mkdtempSync(join(tmpdir(), 'run-qa-'));
  const workspace = join(temp, 'arithmetic');
  const worktrees = join(temp, 'worktrees');
  const data = join(temp, 'data');
  for (const path of [workspace, worktrees, data, join(workspace, 'tests')])
    mkdirSync(path);
  const dbPath = join(data, 'state.sqlite');
  const store = new ForgeStore(dbPath);
  const trusted = process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'];
  process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'] = '1';
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', workspace, ...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  try {
    git('init');
    git('config', 'user.name', 'QA fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    writeFileSync(
      join(workspace, 'math.mjs'),
      'export const add = (a, b) => a - b;\n',
    );
    writeFileSync(
      join(workspace, 'tests', 'add.test.mjs'),
      `import test from 'node:test';
import assert from 'node:assert/strict';
import {add} from '../math.mjs';
test('adds two operands', () => assert.equal(add(2, 3), 5));
`,
    );
    writeFileSync(
      join(workspace, 'tests', 'total.test.mjs'),
      `import test from 'node:test';
import assert from 'node:assert/strict';
import {add} from '../math.mjs';
test('combines real operations', () => assert.equal(add(add(2, 3), add(1, 4)), 10));
`,
    );
    writeFileSync(join(workspace, 'result.tsv'), 'amount\n2\n2\n');
    git('add', '.');
    git('commit', '-m', 'Arithmetic baseline');

    const botWorkspaces = new BotWorkspaceStore(data);
    const botGroups = new BotGroupRuntime({
      db: store.db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async (input: {agentId: string}) => ({
          text:
            input.agentId === 'independent-critic'
              ? '[REQUIRED] [spec.md#L12] test | REQ-01 | addition | add(2,3) | wrong result | later | verify operands | expect 5 | qa-visual-verifier'
              : 'APPROVE',
          modelLabel:
            input.agentId === 'independent-critic'
              ? 'codex · gpt-6-luna'
              : 'pi · opencode-go/glm-5.3-flash',
          tokens: 0,
          outputTokens: 0,
        }),
      } as never,
    });
    const specs = new SpecWorkflowService({
      db: store.db,
      botWorkspaces,
      botGroups,
    });
    existingChange(workspace, 'chg-arithmetic-qa', ['Add two operands']);
    const workflow = await specs.startWorkflow({
      workspacePath: workspace,
      changeId: 'chg-arithmetic-qa',
      rawRequest: 'Add two operands',
      acceptancePlan,
    });
    const hub = store.createHub({
      name: 'QA fixture',
      rootPath: workspace,
      description: '',
      permissionTier: 'supervised',
    });
    const repo = store.registerRepository({
      hubId: hub.id,
      name: 'Arithmetic',
      localPath: workspace,
      defaultBranch: git('branch', '--show-current'),
      boundedContext: 'math',
      contractSummary: 'Arithmetic',
      tier: 'service',
      verifyCommand: 'node --test',
    });
    const session = store.v4.createSession({
      hubId: hub.id,
      repoId: repo.id,
      workspacePath: workspace,
      title: 'Arithmetic',
      sessionKind: 'workspace',
      mode: 'team',
      executionMode: 'local',
    });
    const orch = new OrchestrationStore(store.db);
    const quality = new RunAcceptance(
      store,
      orch,
      specs,
      new SandboxProcessRunner(),
      worktrees,
    );
    orch.qualityAdmission = (task, binding) => quality.admit(task, binding);
    const {id: runId} = orch.createRun({
      sessionId: session.id,
      objective: 'Accept arithmetic',
    });
    const create = (
      title: string,
      deps: string[],
      binding?: Parameters<typeof orch.createTask>[0]['quality'],
    ) => orch.createTask({runId, title, spec: title, deps, quality: binding});
    const dispatch = (taskId: string, graph = orch) =>
      graph.dispatchTask({
        runId,
        taskId,
        providerKey: 'codex',
        assigneeHandle: 'bot:fixture',
        immediateStart: true,
        retryFailed: true,
      });
    const done = (
      {dispatch: attempt, dispatchCapability}: ReturnType<typeof dispatch>,
      graph = orch,
    ) =>
      graph.sendMessage({
        runId,
        fromHandle: 'bot:fixture',
        type: 'worker_done',
        subject: 'Worker finished',
        dispatchCapability,
        payload: {
          taskId: attempt.taskId,
          dispatchId: attempt.id,
          outcome: 'succeeded',
        },
      });

    const implementation = create('Implementation', []);
    const module = create('Module gate', [implementation.id], {
      stage: 'module',
      suite: 'Arithmetic/Add',
      workflowId: workflow.id,
    });
    const integration = create('Integration gate', [module.id], {
      stage: 'integration',
      suite: '@integration/total',
      workflowId: workflow.id,
    });
    const review = create('Independent review', [integration.id], {
      stage: 'review',
      workflowId: workflow.id,
    });
    const acceptance = create(
      'System acceptance',
      [module.id, integration.id, review.id],
      {
        stage: 'system',
        workflowId: workflow.id,
      },
    );
    done(dispatch(implementation.id));
    assert.throws(() => dispatch(module.id), /intact frozen acceptance plan/);
    const upstream = await specs.runBotGroupReview(workflow.id);
    assert.equal(upstream.reviewRounds[0]?.outcome, 'approved');
    assert.equal(upstream.critiqueFindings[0]?.severity, 'required');
    await assert.rejects(
      specs.runBotGroupReview(workflow.id),
      /linked task card/,
    );
    const pkg = join(workspace, 'docs/changes/chg-arithmetic-qa');
    mkdirSync(join(pkg, 'tasks'), {recursive: true});
    writeFileSync(
      join(pkg, 'tasks/T1.md'),
      readFileSync(join(pkg, 'tasks.md'), 'utf8').replace(
        'chg-arithmetic-qa-tasks',
        'chg-arithmetic-qa-T1',
      ) + '\nCRIT-R1-1 verify addition\n',
    );
    appendFileSync(
      join(pkg, 'test.md'),
      '\nAC-ADD CRIT-R1-1 REQ-01 T1 expect 5\n',
    );
    const downstream = await specs.runBotGroupReview(workflow.id);
    assert.equal(downstream.reviewRounds.at(-1)?.reviewStage, 'tasks_and_test');
    specs.submitDecision(workflow.id, {confirmSpec: true});
    const frozen = specs.freezeWorkflow(workflow.id);
    git('add', '.');
    git('commit', '-m', 'Frozen QA fixture');

    const sourceDigest = createHash('sha256')
      .update(frozen.rawRequest)
      .digest('hex');
    const manifest = frozen.freezeManifest!;
    const bound = {
      ...frozen,
      status: 'handed_off' as const,
      repoId: repo.id,
      userInput: {
        sessionId: session.id,
        channelId: 'main',
        versions: [],
        digest: sourceDigest,
      },
      freezeManifest: {
        ...manifest,
        sourceDigest,
        effectiveDigest: sourceDigest,
      },
      taskBindings: [
        {code: '1.1.1', taskId: implementation.id, frozenAt: manifest.frozenAt},
      ],
      handedOffTaskIds: [implementation.id],
    };
    const registered = workflowTestPlan(bound, session.id);
    const suite = registered.suites.get('Arithmetic/Add')!;
    const check = (
      testPilot: typeof registered.testPilot,
      files = suite.files,
    ) =>
      executeTestSuite({
        cwd: workspace,
        runner: new SandboxProcessRunner(),
        testPilot,
        plan: {...suite, files},
        blockedCommandPatterns: [],
      });
    delete process.env.HARNESSLESS_ALLOW_TRUSTED_TESTPILOT;
    try {
      assert.equal(
        (await check(registered.testPilot)).cases[0]?.status,
        'failed',
      );
      assert.equal(
        (
          await check(registered.testPilot, [
            'tests/total.test.mjs',
            ...suite.files,
          ])
        ).exitCode,
        null,
      );
      assert.equal(
        (await check(workflowTestPlan(bound, 'foreign').testPilot)).exitCode,
        null,
      );
      assert.equal(
        (
          await check(
            workflowTestPlan({...bound, humanConfirmed: false}, session.id)
              .testPilot,
          )
        ).exitCode,
        null,
      );
      process.env.HARNESSLESS_ALLOW_TRUSTED_TESTPILOT = '0';
      assert.equal((await check(registered.testPilot)).exitCode, null);
    } finally {
      process.env.HARNESSLESS_ALLOW_TRUSTED_TESTPILOT = '1';
    }

    const unexecuted = dispatch(module.id);
    done(unexecuted);
    assert.equal(orch.getTask(module.id)?.result?.qualityDecision, 'NOT_RUN');
    assert.equal(orch.getTask(review.id)?.status, 'pending');
    assert.equal(
      orch.getTask(create('Independent work', []).id)?.status,
      'ready',
    );
    const failing = dispatch(module.id);
    const failed = await quality.execute(module.id, failing.dispatch.id);
    assert.equal(failed?.reports[0]?.report.cases[0]?.status, 'failed');
    assert.ok(failed);
    const selected = readAcceptancePlan(
      workflow.acceptancePlan,
      workflow.requirements.map(r => r.reqId),
    );
    const failure = failedAssertion(
      failed.findings ?? [],
      failed.reports,
      selected.criteria.map(c => ({...c, taskId: '1.1.1'})),
    );
    assert.ok(failure);
    const {issue, criterion, file, log} = failure;
    const scope = ['math.mjs', file];
    assert.equal(
      repairLane(failed, issue, criterion, scope, selected.suites),
      undefined,
    );
    const files = new Map(
      scope.map(path => [path, readFileSync(join(workspace, path), 'utf8')]),
    );
    const reply = {
      id: issue.id,
      criterionId: criterion.id,
      kind: 'implementation',
      file: 'math.mjs',
      quote: files.get('math.mjs')!.trim(),
      observed: log.trim().slice(0, 100),
      reason: 'The operator subtracts instead of adding.',
    };
    const diagnose = (overrides: Partial<typeof reply>) =>
      diagnosedFinding(
        failure,
        files,
        JSON.stringify({...reply, ...overrides}),
        'read-only',
      );
    assert.equal(diagnose({observed: 'invented result'}), undefined);
    assert.equal(diagnose({file}), undefined);
    assert.equal(diagnose({criterionId: 'foreign'}), undefined);
    const localized = diagnose({});
    assert.ok(localized);
    assert.equal(
      repairLane(
        {...failed, charge: 'business', findings: [localized]},
        localized,
        criterion,
        scope,
        selected.suites,
      ),
      'business',
    );
    const bug = diagnose({
      file,
      kind: 'verification',
      quote: files.get(file)!.trim(),
    });
    assert.ok(bug);
    const diagnosed = {
      ...failed,
      charge: 'acceptance' as const,
      findings: [bug],
    };
    assert.equal(
      repairLane(diagnosed, bug, criterion, scope, selected.suites),
      'acceptance',
    );
    assert.equal(
      repairLane(diagnosed, bug, criterion, ['math.mjs'], selected.suites),
      undefined,
    );
    done(failing);
    assert.equal(orch.getDispatch(failing.dispatch.id)?.status, 'completed');
    assert.equal(orch.getTask(module.id)?.status, 'failed');
    assert.equal(
      (await quality.reusableRejection(session.id, module.id))?.id,
      failed.id,
    );
    assert.equal(
      await quality.reusableRejection(session.id, module.id, runId),
      undefined,
    );
    const copy = join(data, 'retest.sqlite');
    await backup(store.db, copy);
    const replay = new ForgeStore(copy);
    try {
      const graph = new OrchestrationStore(replay.db);
      const gate = new RunAcceptance(
        replay,
        graph,
        specs,
        new SandboxProcessRunner(),
        worktrees,
      );
      graph.qualityAdmission = (task, binding) => gate.admit(task, binding);
      const retry = dispatch(module.id, graph);
      const repeat = await gate.execute(module.id, retry.dispatch.id);
      done(retry, graph);
      assert.ok(
        repeat && repeat.tree === failed.tree && repeat.decision === 'FAIL',
      );
      assert.equal(
        (await gate.reusableRejection(session.id, module.id, runId))?.id,
        repeat.id,
      );
    } finally {
      replay.close();
    }
    assert.throws(() => dispatch(integration.id), /incomplete dependencies/);
    assert.throws(() => dispatch(review.id), /incomplete dependencies/);
    await assert.rejects(
      quality.decide(session.id, acceptance.id, 'unexecuted', 'approve', ''),
      /current objective evidence/,
    );

    writeFileSync(
      join(workspace, 'math.mjs'),
      'export const add = (a, b) => a + b;\n',
    );
    git('add', 'math.mjs');
    git('commit', '-m', 'Repair implementation');
    assert.equal(
      await quality.reusableRejection(session.id, module.id, runId),
      undefined,
    );
    const stillWrong = dispatch(module.id);
    const inconsistent = await quality.execute(
      module.id,
      stillWrong.dispatch.id,
    );
    done(stillWrong);
    assert.equal(inconsistent?.reports[0]?.report.passed, true);
    assert.equal(inconsistent?.measurements?.[0]?.actual, 4);
    assert.equal(inconsistent?.decision, 'FAIL');
    assert.equal(orch.getTask(integration.id)?.status, 'pending');
    writeFileSync(join(workspace, 'result.tsv'), 'amount\n2\n3\n');
    git('add', 'result.tsv');
    git('commit', '-m', 'Reconcile totals');
    const retried = dispatch(module.id);
    const passed = await quality.execute(module.id, retried.dispatch.id);
    assert.equal(passed?.decision, 'PASS', passed?.reason ?? 'Missing report');
    assert.equal(
      passed?.findings?.find(f => f.measurementFile === 'result.tsv')
        ?.verification?.evidenceId,
      passed?.id,
    );
    assert.ok(passed);
    const entry = passed.reports[0]!;
    const plan = selected.suites.get(entry.key)!;
    const cases = entry.report.cases.map(c => ({...c, name: 'adds operands'}));
    const mixedFailures = decideTestGate({
      ...entry.report,
      plan,
      exitCode: 1,
      cases: [
        {...cases[0]!, status: 'failed'},
        {...cases[0]!, name: 'next', status: 'skipped'},
      ],
    });
    assert.equal(mixedFailures.decision, 'REVIEW_REQUIRED');
    assert.equal(mixedFailures.passed, false);
    assert.equal(mixedFailures.defect?.observedCaseFailure, true);
    const corrupt = decideTestGate({
      ...entry.report,
      plan,
      exitCode: 1,
      cases: [{...cases[0]!, status: 'failed'}],
      reportError: 'incomplete test report',
    });
    assert.equal(corrupt.decision, 'REVIEW_REQUIRED');
    assert.equal(corrupt.defect?.observedCaseFailure, undefined);
    const gate = decideTestGate({...entry.report, plan, cases});
    assert.equal(gate.acceptance[criterion.id], 'not_run');
    assert.equal(gate.decision, 'FAIL');
    const reports = [{...entry, report: {...entry.report, ...gate, cases}}];
    const gaps = testFindings('missing', reports, [], selected.suites, []);
    const gap = gaps[0]!;
    const missing = {
      ...passed,
      id: 'missing',
      reports,
      findings: gaps,
      charge: 'acceptance' as const,
      decision: gate.decision,
    };
    assert.equal(
      repairLane(missing, gap, criterion, scope, selected.suites),
      'acceptance',
    );
    assert.equal(
      repairLane(missing, gap, criterion, ['math.mjs'], selected.suites),
      undefined,
    );
    assert.equal(
      repairLane(
        {...missing, testDigests: {}},
        gap,
        criterion,
        scope,
        selected.suites,
      ),
      undefined,
    );
    assert.equal(
      repairLane(
        {...missing, reports: passed.reports},
        gap,
        criterion,
        scope,
        selected.suites,
      ),
      undefined,
    );
    assert.equal(
      testFindings(passed.id, passed.reports, gaps, selected.suites, [])[0]
        ?.verification?.evidenceId,
      passed.id,
    );
    done(retried);
    const integrating = dispatch(integration.id);
    const integrated = await quality.execute(
      integration.id,
      integrating.dispatch.id,
    );
    assert.equal(
      integrated?.decision,
      'PASS',
      integrated?.reason ?? 'Missing integration report',
    );
    assert.deepEqual(
      integrated?.reports.map(item => item.key),
      ['@integration/total', 'Arithmetic/Add'],
    );
    assert.equal(integrated?.reports[1]?.reusedFrom, passed.id);
    assert.equal(integrated?.reports[0]?.reusedFrom, undefined);
    done(integrating);
    assert.equal(orch.getTask(review.id)?.status, 'ready');
    const firstReview = dispatch(review.id);
    const original = await quality.reviewInput(review.id);
    assert.ok(original);
    assert.deepEqual(
      original.measurements.map(m => m.actual),
      [5],
    );
    const disputed = await quality.recordReview(
      review.id,
      firstReview.dispatch.id,
      original,
      JSON.stringify({
        approved: false,
        revision: original.revision,
        rechecks: [{id: 'AC-ADD', evidence: 'The total is 5.'}],
        findings: [
          'Missing numeric conversion',
          'Missing signed value handling',
        ],
      }),
      new Date().toISOString(),
    );
    assert.equal(disputed.decision, 'REVIEW_REQUIRED');
    done(firstReview);
    const [conversion, sign] = disputed.findings!;
    assert.ok(conversion && sign);
    const blank = dispatch(review.id);
    const open = await quality.reviewInput(review.id);
    assert.ok(open);
    await quality.recordReview(
      review.id,
      blank.dispatch.id,
      open,
      JSON.stringify({approved: true, revision: open.revision, findings: []}),
      new Date().toISOString(),
    );
    done(blank);
    assert.equal(orch.getTask(acceptance.id)?.status, 'pending');
    writeFileSync(
      join(workspace, 'math.mjs'),
      'export function add(a,b){\n const value=Number(a);\n return value+Number(b);\n}\n',
    );
    git('add', 'math.mjs');
    git('commit', '-m', 'Handle signed numeric inputs');
    const partial = dispatch(review.id);
    const fixes = await quality.reviewInput(review.id);
    assert.ok(fixes);
    const one = await quality.recordReview(
      review.id,
      partial.dispatch.id,
      fixes,
      JSON.stringify({
        approved: true,
        revision: fixes.revision,
        findings: [],
        rechecks: [{id: conversion.id, evidence: '+ const value=Number(a);'}],
      }),
      new Date().toISOString(),
    );
    done(partial);
    assert.deepEqual(
      one.findings?.filter(f => !f.verification).map(f => f.id),
      [sign.id],
    );
    assert.equal(orch.getTask(acceptance.id)?.status, 'pending');
    const reviewing = dispatch(review.id);
    const reviewInput = await quality.reviewInput(review.id);
    assert.ok(reviewInput);
    await quality.recordReview(
      review.id,
      reviewing.dispatch.id,
      reviewInput,
      JSON.stringify({
        approved: true,
        revision: reviewInput.revision,
        rechecks: [{id: sign.id, evidence: '+ return value+Number(b);'}],
        findings: [],
      }),
      new Date().toISOString(),
    );
    done(reviewing);
    const system = dispatch(acceptance.id);
    const candidate = await quality.execute(acceptance.id, system.dispatch.id);
    assert.ok(candidate);
    assert.equal(candidate.decision, 'PASS', candidate.reason);
    assert.equal(
      (await quality.card(session.id, acceptance.id)).status,
      'BLOCKED',
    );
    assert.notEqual(candidate.tree, integrated?.tree);
    assert.deepEqual(candidate.reports.map(r => r.key).sort(), [
      '@integration/total',
      'Arithmetic/Add',
    ]);
    for (const entry of candidate.reports) {
      assert.equal(entry.reusedFrom, undefined);
      assert.equal(entry.report.exitCode, 0);
      assert.equal(entry.report.decision, 'PASS');
    }
    const activeLocale = process.env.LC_ALL;
    try {
      process.env.LC_ALL = activeLocale === 'C' ? 'en_US' : 'C';
      await assert.rejects(
        quality.prepareRetry(session.id, module.id),
        /正在执行/,
      );
      assert.equal(orch.getTask(module.id)?.status, 'completed');
    } finally {
      if (activeLocale === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = activeLocale;
    }
    done(system);
    const automatic = store.v4.createSession({
      hubId: hub.id,
      repoId: repo.id,
      workspacePath: workspace,
      title: 'Registered tests',
      sessionKind: 'workspace',
      mode: 'team',
      executionMode: 'local',
    });
    const verify = () =>
      executeAcceptancePipeline({
        workflow: specs.getWorkflow(workflow.id),
        sessionId: automatic.id,
        title: 'Verify arithmetic',
        orch,
        acceptance: quality,
        qaProvider: 'codex',
      });
    const outcome = await verify();
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    assert.equal(outcome.status, 'REVIEW_REQUIRED');
    assert.ok('taskId' in outcome && outcome.taskId);
    const tested = await quality.card(automatic.id, outcome.taskId);
    assert.equal(tested.evidence?.decision, 'PASS');
    assert.equal(tested.checkout, workspace);
    assert.deepEqual(tested.evidence.files, []);
    assert.equal(tested.evidence.reports.length, 2);
    assert.ok(
      tested.evidence.reports.every(r => r.reusedFrom && r.report.passed),
    );
    assert.deepEqual(tested.history, []);
    const repeat = await verify();
    assert.ok('evidenceId' in repeat);
    assert.equal(repeat.evidenceId, tested.evidence.id);
    delete process.env.HARNESSLESS_ALLOW_TRUSTED_TESTPILOT;
    try {
      await assert.rejects(
        quality.prepareRetry(session.id, acceptance.id),
        /TestPilot/,
      );
      assert.equal(orch.getTask(acceptance.id)?.status, 'completed');
      assert.equal(quality.latest(acceptance.id)?.id, candidate.id);
    } finally {
      process.env.HARNESSLESS_ALLOW_TRUSTED_TESTPILOT = '1';
    }
    const dir = 'artifacts/verification/task-1/' + candidate.id;
    const archiveFile = dir + '/testpilot.json';
    const root = join(temp, 'archive');
    mkdirSync(join(root, dir), {recursive: true});
    writeFileSync(join(root, archiveFile), '{}\n');
    writeFileSync(join(root, dir, 'other.json'), '{}\n');
    const digest = createHash('sha256').update('{}\n').digest('hex');
    store.setMeta('system-browser-archive:' + session.id + ':' + workflow.id, {
      [archiveFile]: digest,
    });
    const read = (path: string, who = session.id) =>
      browserArchiveTarget(
        store,
        who,
        {...workflow, workspacePath: root},
        '1',
        path,
        path === dir,
      );
    assert.deepEqual(read(dir)?.entries, [archiveFile]);
    assert.equal(read(dir + '/other.json'), undefined);
    assert.equal(read(archiveFile, 'other'), undefined);
    const pinned = read(archiveFile);
    assert.equal(pinned?.sha256, digest);
    writeFileSync(join(root, archiveFile), '{"edited":true}\n');
    assert.throws(() => read(archiveFile), /changed/);
    await assert.rejects(
      readReviewPage(
        root,
        'review_read_file',
        {path: archiveFile},
        undefined,
        pinned,
      ),
      /changed/,
    );
    const locale = process.env.LC_ALL;
    try {
      process.env.LC_ALL = locale === 'C' ? 'en_US' : 'C';
      assert.equal(
        (await quality.card(session.id, acceptance.id)).status,
        'STALE',
      );
      await assert.rejects(
        quality.decide(session.id, acceptance.id, candidate.id, 'approve', ''),
      );
    } finally {
      if (locale === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = locale;
    }
    assert.equal(
      (await quality.card(session.id, acceptance.id)).status,
      'REVIEW_REQUIRED',
    );
    assert.equal(
      specs.getWorkflow(workflow.id).critiqueFindings[0]?.status,
      'open',
    );
    await quality.decide(
      session.id,
      acceptance.id,
      candidate.id,
      'approve',
      '',
    );
    assert.equal(
      (await quality.card(session.id, acceptance.id)).status,
      'APPROVED',
    );
    const closed = specs.getWorkflow(workflow.id).critiqueFindings[0]!;
    assert.equal(closed.status, 'resolved');
    assert.equal(closed.delivery?.job, candidate.id);
    assert.throws(
      () =>
        specs.checkRequiredDelivery(
          workspace,
          'other',
          new Set([candidate.id]),
        ),
      /stale REQUIRED/,
    );
    writeFileSync(
      join(workspace, 'math.mjs'),
      'export const add = (a, b) => 0;\n',
    );
    const stale = await quality.card(session.id, acceptance.id);
    assert.equal(stale.status, 'STALE');
    assert.equal(stale.checkout, undefined);
    assert.equal(stale.history[0]?.evidenceId, candidate.id);
    const candidateGit = new TaskGitCandidate(new SandboxProcessRunner());
    const testFile = 'tests/add.test.mjs';
    const filePath = join(workspace, testFile);
    const source = readFileSync(filePath, 'utf8');
    const changedSuite = async (content: string, owner = [testFile]) => {
      writeFileSync(filePath, content);
      git('add', '--', testFile);
      return extendsSuite(
        candidateGit,
        workspace,
        candidate.revision,
        git('write-tree'),
        [testFile],
        owner,
      );
    };
    const extended =
      source + "\ntest('zero', () => assert.equal(add(0, 0), 0));\n";
    assert.equal(await changedSuite(extended), true);
    assert.equal(await changedSuite(extended, ['tests/other.test.mjs']), false);
    const first = git('write-tree');
    await changedSuite(
      extended + "\ntest('one', () => assert.equal(add(1, 0), 1));\n",
    );
    const second = git('write-tree');
    const chain = [
      {
        base: candidate.revision,
        commit: first,
        authorized: [testFile],
        taskId: 'owner',
      },
      {base: first, commit: second, authorized: [], taskId: 'owner'},
    ];
    const verifyChain = (steps: typeof chain) =>
      extendsReviewedSuite(
        candidateGit,
        workspace,
        candidate.revision,
        second,
        [testFile],
        steps,
      );
    assert.equal(await verifyChain(chain), true);
    assert.equal(
      await verifyChain([chain[0]!, {...chain[1]!, taskId: 'other'}]),
      false,
    );
    assert.equal(
      await verifyChain([{...chain[0]!, authorized: []}, chain[1]!]),
      false,
    );
    assert.equal(await verifyChain(chain.slice(1)), false);
    assert.equal(await changedSuite(extended.replace('3), 5', '3), 1')), false);
  } finally {
    store.close();
    if (trusted === undefined)
      delete process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'];
    else process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'] = trusted;
    rmSync(temp, {recursive: true, force: true});
  }
});
