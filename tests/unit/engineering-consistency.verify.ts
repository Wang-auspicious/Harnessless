import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  assertPlanAdmitted,
  artifactRef,
  documentKind,
  qaRetryDesignId,
} from '../../src/main/spec-workflow/consistency/admission.ts';
import type {ConsistencyReport} from '../../src/main/spec-workflow/consistency/contracts.ts';
import {checkStructure} from '../../src/main/spec-workflow/consistency/checker.ts';
import {ConsistencyCapability} from '../../src/main/spec-workflow/consistency/capability.ts';
import {checkHistoricalSource} from '../../src/main/spec-workflow/consistency/code-checker.ts';
import type {EngineeringDesign} from '../../src/main/spec-workflow/consistency/design.ts';
import {
  gitRead,
  inspectSource,
} from '../../src/main/spec-workflow/consistency/source-baseline.ts';
import {
  evidenceIsCurrent,
  writeDocument,
  type EngineeringDocument,
} from '../../src/main/spec-workflow/consistency/documents.ts';
import {sha256Canonical} from '../../src/main/core/canonical-json.ts';
import {
  dslObject,
  dslString,
  extractJsonPayload,
} from '../../src/main/core/schema-dsl.ts';
import {validateCompiledMissionPlan} from '../../src/main/core/spec-validator.ts';
import {invokePlanningModel} from '../../src/main/orchestration/planning-model.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {WorktreeLockManager} from '../../src/main/git/worktree-lock.ts';
import type {
  CreateMissionRequest,
  MissionDetailSnapshot,
} from '../../src/shared/api.ts';
import type {
  ApprovedRequirementsBaseline,
  MissionGateRecord,
  MissionRecord,
  PrdDocument,
} from '../../src/shared/v3-types.ts';
import type {
  AgentInvocationRequest,
  AgentInvocationResult,
} from '../../src/main/daemon/adapters/contracts.ts';
import {planQaLead} from '../../src/main/verification/testing/qa-lead-agent.ts';
import {readJointTestPolicy} from '../../src/main/verification/testing/qa-lead.ts';
import type {TestExecutionEvidence} from '../../src/shared/testing-types.ts';

type EngineeringIndex = {
  documents: readonly {
    id: string;
    name: string;
    revision: number;
    approval: string;
    current: boolean;
    url: string;
  }[];
};
const noWorker = (runtime: ForgeRuntime, id: string) =>
  runtime.store
    .listChangesForMission(id)
    .every(c =>
      runtime.store.listGraphNodes(c.id).every(n => n.attemptCount === 0),
    );

async function fixture(
  fn: (runtime: ForgeRuntime, repoPath: string) => Promise<void>,
  retainedRoot?: string,
) {
  const root =
    retainedRoot ?? mkdtempSync(join(tmpdir(), 'harnessless-consistency-'));
  const repoPath = join(root, 'repository');
  mkdirSync(repoPath, {recursive: true});
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    await runtime.worktrees.ensureGitRepoInitialized(repoPath, 'main');
    assert.equal(gitRead(repoPath, ['rev-parse', '--show-prefix'])?.trim(), '');
    await fn(runtime, repoPath);
  } finally {
    await runtime.stop();
    if (!retainedRoot) {
      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 200,
      });
    }
  }
}

async function api(runtime: ForgeRuntime, path: string, body?: object) {
  const response = await fetch(runtime.httpServer.apiBaseUrl + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
      'Content-Type': 'application/json',
    },
    ...(body ? {body: JSON.stringify(body)} : {}),
  });
  const raw = await response.text();
  assert.ok(response.ok, response.status + ' ' + raw);
  return response.headers.get('content-type')?.includes('application/json')
    ? JSON.parse(raw)
    : raw;
}

async function decide(
  runtime: ForgeRuntime,
  gate: MissionGateRecord,
  action: string,
  feedback = 'Acceptance scope verified by the fixture.',
) {
  return api(runtime, '/api/missions/' + gate.missionId + '/decisions', {
    gateId: gate.id,
    targetId: gate.targetId,
    targetHash: gate.targetHash,
    action,
    actor: 'engineering verification',
    idempotencyKey: gate.id + '-' + action,
    feedback,
    scope: 'local',
    issueIds: [],
  });
}

function passingOption(gate: MissionGateRecord) {
  const option = gate.options.find(o => o.recommended);
  assert.ok(option, gate.kind + ' ' + gate.question);
  return option.action;
}

function commit(repo: string, name: string, text: string): void {
  writeFileSync(join(repo, name), text);
  execFileSync('git', ['add', '--', name], {cwd: repo});
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Verification',
      '-c',
      'user.email=verification@example.invalid',
      'commit',
      '-m',
      'Add baseline fixture',
    ],
    {cwd: repo},
  );
}

async function createSimulation(
  runtime: ForgeRuntime,
  repoPath: string,
  parent?: MissionRecord,
) {
  const request: CreateMissionRequest = {
    repoPaths: [repoPath],
    ...(parent
      ? {
          hubId: parent.hubId,
          projectId: parent.projectId,
          parentBaselineId: parent.activeBaselineId!,
        }
      : {}),
    rawIntent: parent
      ? 'After cancellation allow the same account to register again.'
      : 'Build a campus event registration helper.',
    executionMode: 'simulation',
    preset: 'guided',
    triageTrack: 'express',
  };
  return (await api(runtime, '/api/missions', request))
    .mission as MissionRecord;
}

test('native Mission HTTP flow creates versioned planning documents, admits Coding after checks and exports incremental history', async t => {
  await fixture(async (runtime, repoPath) => {
    const run = async (mission: MissionRecord, incremental: boolean) => {
      const base = '/api/missions/' + mission.id;
      let planReportId = '';
      for (let count = 0; count < 20; count++) {
        const detail = (await api(runtime, base)) as MissionDetailSnapshot;
        const pending = detail.gates.find(gate => gate.status === 'open');
        t.diagnostic(
          JSON.stringify({
            status: detail.mission.status,
            gate: pending?.kind,
            question: pending?.question,
          }),
        );
        if (!pending) {
          assert.equal(detail.mission.status, 'delivered');
          break;
        }
        if (pending.kind === 'plan_review') {
          assert.ok(noWorker(runtime, mission.id));
          assert.equal(
            passingOption(pending),
            'approve_plan',
            JSON.stringify(pending),
          );
          planReportId = pending.targetId;
          const {documents} = (await api(
            runtime,
            base + '/engineering/documents',
          )) as EngineeringIndex;
          for (const name of [
            'requirement',
            'spec',
            'task',
            'test',
            'consistency-report',
          ]) {
            assert.ok(
              documents.some(doc => doc.name === name + '.md'),
              name,
            );
          }
          assert.throws(
            () => assertPlanAdmitted(runtime.store, mission.id),
            /approved Pre-Coding/,
          );
        }
        await decide(runtime, pending, passingOption(pending));
      }
      const detail = (await api(runtime, base)) as MissionDetailSnapshot;
      assert.equal(detail.mission.status, 'delivered');
      assert.ok(planReportId);
      const {documents} = (await api(
        runtime,
        base + '/engineering/documents',
      )) as EngineeringIndex;
      const bundle = await api(runtime, base + '/engineering/bundle');
      const required = [
        'requirement',
        'spec',
        'task',
        'test',
        'test-report',
        'traceability',
        'consistency-report',
      ];
      if (incremental) required.push('change-impact-report');
      assert.deepEqual(
        Object.keys(bundle.files).sort(),
        required.map(n => n + '.md').sort(),
      );
      const spec = documents.filter(doc => doc.name === 'spec.md');
      assert.ok(spec.length >= 2);
      assert.ok(spec.some(doc => doc.current && doc.approval === 'approved'));
      assert.match(await api(runtime, spec[0]!.url), /approval: proposed/);
      const planning = await api(runtime, base + '/engineering/planning');
      assert.equal(planning.currentDecision, 'PASS');
      assert.equal(planning.qa[0].data.origin, 'simulation');
      assert.ok(noWorker(runtime, mission.id) === false);
      const events = await api(runtime, base + '/events');
      const history = (Array.isArray(events) ? events : events.events) as {
        eventType: string;
        seq: number;
      }[];
      const admitted = history.find(
        event => event.eventType === 'consistency.admitted',
      );
      assert.ok(admitted);
      const coding = history.find(
        event => event.eventType === 'coding.started',
      );
      assert.ok(coding && coding.seq > admitted.seq);
      t.diagnostic(
        JSON.stringify({
          mode: mission.executionMode,
          incremental,
          planned: planReportId,
          admissionSeq: admitted.seq,
          firstCodingSeq: coding.seq,
          terminalStatus: detail.mission.status,
          exports: required,
          checkModes: planning.reports.map(
            (report: {data: ConsistencyReport}) => [
              report.data.phase,
              report.data.decision,
              report.data.semantic,
            ],
          ),
        }),
      );
      return detail.mission;
    };
    const initial = await run(await createSimulation(runtime, repoPath), false);
    commit(
      repoPath,
      'registration.mjs',
      'export const register = accountId => ({accountId});\n',
    );
    const incremental = await run(
      await createSimulation(runtime, repoPath, initial),
      true,
    );
    const report = runtime.store.hama.latestArtifact<EngineeringDocument>(
      incremental.id,
      documentKind('change-impact-report'),
    );
    assert.match(report!.data.markdown, /Implementation and regression impact/);
  });
});

test('a Mission repository nested under another Git worktree has its own baseline and status', async () => {
  await fixture(async (runtime, outerPath) => {
    const {repo} = liveBaseline(runtime, outerPath);
    const nestedPath = join(outerPath, 'new-project');
    mkdirSync(nestedPath);
    writeFileSync(join(outerPath, 'outer-only.py'), 'print("parent source")\n');

    const outerHead = gitRead(outerPath, ['rev-parse', 'HEAD'])?.trim();
    const inheritedHead = gitRead(nestedPath, ['rev-parse', 'HEAD'])?.trim();
    assert.ok(outerHead);
    assert.equal(inheritedHead, outerHead);
    assert.match(
      gitRead(nestedPath, ['status', '--porcelain']) ?? '',
      /outer-only\.py/,
    );

    const nestedRepo = {...repo, localPath: nestedPath};
    const locks = new WorktreeLockManager();
    assert.equal(
      await locks.resolveCommonGitDir(nestedPath, runtime.runner),
      nestedPath,
    );
    const uninitialized = inspectSource(nestedRepo, ['parent source']);
    assert.equal(uninitialized.revision, null);
    assert.deepEqual(uninitialized.uncommittedPaths, []);
    assert.equal(uninitialized.sourceFiles, 0);

    const nestedHead = await runtime.worktrees.ensureGitRepoInitialized(
      nestedPath,
      'main',
    );
    assert.equal(
      gitRead(nestedPath, ['rev-parse', '--show-prefix'])?.trim(),
      '',
    );
    assert.equal(
      await locks.resolveCommonGitDir(nestedPath, runtime.runner),
      join(nestedPath, '.git'),
    );
    assert.equal(gitRead(outerPath, ['rev-parse', 'HEAD'])?.trim(), outerHead);
    assert.match(
      gitRead(outerPath, ['status', '--porcelain']) ?? '',
      /\?\? outer-only\.py/,
    );

    const initialized = inspectSource(nestedRepo, ['parent source']);
    assert.equal(initialized.revision, nestedHead);
    assert.deepEqual(initialized.files, ['.gitkeep']);
    assert.deepEqual(initialized.uncommittedPaths, []);
    assert.equal(initialized.sourceFiles, 0);
  });
});

test('Mission does not pass a live requirements baseline into simulation', async () => {
  await fixture(async (runtime, repoPath) => {
    const {mission: previous, baseline, repo} = liveBaseline(runtime, repoPath);
    const request = {
      hubId: previous.hubId,
      repoIds: [repo.id],
      projectId: previous.projectId,
      rawIntent: 'Try the next registration design',
      preset: 'guided' as const,
    };
    await assert.rejects(
      runtime.missions.createMission({
        ...request,
        executionMode: 'simulation',
        parentBaselineId: baseline.id,
      }),
      /Parent baseline must be the current approved baseline/,
    );
    const {mission} = await runtime.missions.createMission({
      ...request,
      executionMode: 'live',
    });
    assert.equal(mission.parentBaselineId, baseline.id);
    const initial = runtime.store.hama.getRun(mission.id)!;
    assert.equal(
      JSON.parse(initial.inputJson).parentPrd.title,
      baseline.prd.title,
    );
    const changed = runtime.store.missions.switchMissionExecutionModePreStart(
      mission.id,
      'simulation',
    );
    assert.equal(changed.parentBaselineId, null);
    assert.equal(
      JSON.parse(runtime.store.hama.getRun(mission.id)!.inputJson).parentPrd,
      null,
    );
  });
});

const liveSmokeIntent =
  'Create a small JavaScript campus-registration helper which rejects empty student names. Use built-in Node test support and no production dependencies.';

async function verifyLivePlanning(
  runtime: ForgeRuntime,
  repoPath: string,
  adapter: string,
  model?: string,
  existing?: MissionRecord,
) {
  const mission =
    existing ??
    (
      (await api(runtime, '/api/missions', {
        repoPaths: [repoPath],
        executionMode: 'live',
        preset: 'guided',
        triageTrack: 'express',
        rawIntent: liveSmokeIntent,
        configOverrides: {
          leadAdapterId: adapter,
          budgetUsdLimit: 0.25,
          ...(model ? {leadModel: model} : {}),
        },
      })) as {mission: MissionRecord}
    ).mission;
  if (existing) {
    const gate = runtime.store.missions.listGates(existing.id, false)[0];
    const report =
      gate?.kind === 'plan_review'
        ? runtime.store.hama.getArtifactById<ConsistencyReport>(
            existing.id,
            gate.targetId,
          )
        : null;
    if (
      gate &&
      report?.data.phase === 'pre_coding' &&
      report.data.decision !== 'PASS' &&
      gate.options.some(option => option.action === 'resume')
    ) {
      await decide(
        runtime,
        gate,
        'resume',
        qaRetryDesignId(report.data)
          ? ''
          : 'Recheck planning using the current structured output contract.',
      );
    }
  }
  for (let i = 0; i < 12; i++) {
    const gate = runtime.store.missions.listGates(mission.id, false)[0];
    assert.ok(gate, 'Expected a supervised Mission gate.');
    assert.notEqual(gate.kind, 'setup_required', gate.question);
    if (gate.kind === 'plan_review') {
      const report = runtime.store.hama.getArtifactById<ConsistencyReport>(
        mission.id,
        gate.targetId,
      )!;
      assert.equal(
        report.data.phase,
        'pre_coding',
        'The empty smoke-test repository should not require a baseline review: ' +
          report.data.findings.map(finding => finding.description).join(' '),
      );
      assert.equal(report.data.decision, 'PASS', JSON.stringify(report.data));
      assert.equal(report.data.semantic, 'PASS');
      const planning = await api(
        runtime,
        '/api/missions/' + mission.id + '/engineering/planning',
      );
      assert.equal(planning.qa[0].data.origin, 'qa_lead');
      assert.ok(
        runtime.store
          .listChangesForMission(mission.id)
          .some(change =>
            runtime.store
              .listGraphNodes(change.id)
              .some(node => node.testing?.role === 'gate'),
          ),
      );
      const events = runtime.store.missions
        .listEvents(mission.id, 500)
        .filter(event => event.eventType === 'planning.model_invoked')
        .map(event => ({
          ...JSON.parse(event.payloadJson),
          capability: event.actor,
        }));
      for (const capability of ['qa_lead', 'consistency_semantic']) {
        assert.ok(
          events.some(
            invocation =>
              invocation.capability === capability &&
              invocation.adapterId === adapter &&
              (!model || invocation.model === model) &&
              invocation.outcome === 'completed' &&
              invocation.outputBytes > 0,
          ),
          'Missing completed ' + capability + ' invocation.',
        );
      }
      const hamaInvocations = runtime.store.missions
        .listEvents(mission.id, 500)
        .filter(event => event.eventType === 'hama.model_invoked')
        .map(event => JSON.parse(event.payloadJson));
      assert.ok(
        hamaInvocations.some(
          item => item.schemaAccepted && item.outputTokens > 0,
        ),
      );
      assert.ok(noWorker(runtime, mission.id));
      return {
        reportId: report.id,
        qaPlanId: planning.qa[0].id,
        missionId: mission.id,
        reusedBaseline: Boolean(existing),
        hamaInvocations,
        modelInvocations: events,
        estimatedCostUsd: runtime.store.missions.getMission(mission.id)!
          .spentUsd,
      };
    }
    assert.notEqual(
      gate.kind,
      'build_escalation',
      gate.question + '\n' + gate.contextSnippet,
    );
    await decide(
      runtime,
      gate,
      passingOption(gate),
      'The helper rejects empty student names and accepts nonempty names. Test both paths and keep scope limited to the local JavaScript module.',
    );
  }
  assert.fail(
    'Live Mission did not reach Pre-Coding Consistency Gate in 12 supervised steps.',
  );
}

test(
  'configured provider plans QA and checks consistency through the native live Mission',
  {
    skip: process.env['HARNESSLESS_VERIFY_LIVE_MODEL'] !== '1',
    timeout: 360_000,
  },
  async t => {
    await fixture(
      async (runtime, repoPath) => {
        const adapter =
          process.env['HARNESSLESS_VERIFY_LEAD_ADAPTER'] ?? 'native-api';
        const model = process.env['HARNESSLESS_VERIFY_LEAD_MODEL'];
        const existing = runtime.store.missions
          .listMissions()
          .find(
            mission =>
              mission.executionMode === 'live' &&
              mission.activeBaselineId &&
              mission.rawIntent === liveSmokeIntent &&
              mission.configOverrides.leadAdapterId === adapter &&
              mission.configOverrides.leadModel === model &&
              mission.configOverrides.targetRepoIds?.some(
                repoId =>
                  runtime.store.getRepository(repoId)?.localPath === repoPath,
              ),
          );
        const receipt = await verifyLivePlanning(
          runtime,
          repoPath,
          adapter,
          model,
          existing,
        );
        t.diagnostic(JSON.stringify({live: true, ...receipt}));
      },
      join(process.cwd(), '.isolated', 'live-planning-smoke'),
    );
  },
);

test('HAMA drops only undeclared document ID metadata and keeps schema checks strict', () => {
  const fields = {
    summary: dslString(),
    details: dslObject({name: dslString()}),
  };
  const schema = dslObject(fields);
  const options = {allowRootIdMetadata: true};
  const valid = {summary: 'Registration', details: {name: 'student'}};
  const response = {...valid, id: 'doc-metadata'};
  assert.deepEqual(
    extractJsonPayload(JSON.stringify(response), schema, options),
    valid,
  );
  assert.throws(
    () => extractJsonPayload(JSON.stringify(response), schema),
    /unexpected property "id"/,
  );
  assert.throws(
    () =>
      extractJsonPayload(
        JSON.stringify({...response, extra: 'rejected'}),
        schema,
        options,
      ),
    /unexpected property "extra"/,
  );
  assert.throws(
    () =>
      extractJsonPayload(
        JSON.stringify({
          ...response,
          details: {name: 'student', id: 'unexpected'},
        }),
        schema,
        options,
      ),
    /details: unexpected property "id"/,
  );
  assert.throws(
    () => extractJsonPayload('{"id":"metadata"}', schema, options),
    /summary: expected string/,
  );
  assert.deepEqual(
    extractJsonPayload(
      JSON.stringify(response),
      dslObject({...fields, id: dslString()}),
      options,
    ),
    response,
  );
});

test('DeepSeek JSON responses reach the native Pre-Coding Gate through HAMA and QA Lead without schema retries', async t => {
  await fixture(async (runtime, repoPath) => {
    const checks: string[] = [];
    let omitDesignStack = false;
    let omitQaPolicy = false;
    let sendInvalidEvidence = false;
    const narrative = {
      title: 'Campus registration',
      background: 'A small helper checks student names before registration.',
      scenarios: ['A student enters a name.'],
      goals: ['Reject empty names.'],
      summary: 'Validate a student name before registration.',
      approach: ['Trim the supplied text, then reject an empty result.'],
      outOfScope: [],
      constraints: ['Use built-in Node test support.'],
      businessRules: ['A name must contain non-whitespace characters.'],
      externalDependencies: [],
      tradeoffs: [],
      risks: [],
      unresolved: [],
    };
    const server = createServer(async (request, response) => {
      try {
        let body = '';
        for await (const chunk of request) body += chunk;
        const call = JSON.parse(body);
        assert.equal(call.model, 'deepseek-flash');
        assert.deepEqual(call.response_format, {type: 'json_object'});
        assert.deepEqual(call.thinking, {type: 'disabled'});
        assert.equal(call.tools, undefined);
        const system = String(call.messages[0].content);
        const input = String(call.messages[1].content);
        let payload: unknown;
        if (system.includes('Requirements Intake Analyst')) {
          checks.push('intake');
          assert.match(system, /JSON shape example/);
          assert.match(system, /"rawItems":\[\{"id":/);
          payload = {
            id: 'intake-metadata',
            summary: narrative.summary,
            scenarios: narrative.scenarios,
            goals: narrative.goals,
            rawItems: [
              {
                id: 'RAW-001',
                title: 'Check student name',
                detail: narrative.summary,
                priority: 'must',
                sourceRef: 'user intent',
              },
            ],
            evidence: [
              {
                kind: 'user_fact',
                claim: 'Reject empty student names.',
                sourceRef: 'user intent',
              },
            ],
            questions: [],
            ambiguities: [],
            risks: [],
            blockingQuestions: [],
          };
        } else if (system.includes('Chief Architect')) {
          checks.push('proposal');
          payload = {
            ...narrative,
            scopeItems: [
              {
                scopeKey: 'check.student.name',
                kind: 'functional',
                title: 'Check student name',
                description: narrative.summary,
                value: 'Keep incomplete names out of registration.',
                priority: 'must',
                issueIds: ['ISS-001'],
                dependencies: [],
                constraints: [],
                acceptance: [
                  {
                    key: 'empty',
                    given: 'an empty student name',
                    when: 'validation runs',
                    then: 'the helper rejects it',
                  },
                ],
              },
            ],
          };
        } else if (system.includes('Technical Writer')) {
          checks.push('prd');
          payload = {...narrative, changes: []};
        } else if (system.startsWith('Develop a software design')) {
          checks.push('design');
          assert.match(system, /JSON output example/);
          const context = JSON.parse(input.split('\nPrevious attempt')[0]!);
          payload = {
            architecture: 'One JavaScript module',
            ...(omitDesignStack
              ? {}
              : {
                  technologyStack: {
                    language: 'JavaScript',
                    runtimes: ['Node.js'],
                    dependencies: [],
                    frontend: null,
                  },
                }),
            dataModel: {studentName: 'string'},
            workflows: ['Validate before accepting registration.'],
            errorHandling: 'Reject empty values.',
            nonFunctionalDesign: 'No runtime dependencies.',
            elements: context.developmentOutline.map(([taskKey]: [string]) => ({
              taskKey,
              module: 'registration',
              responsibility: 'Check the student name',
              contract: 'Reject empty names.',
              files: [
                taskKey.startsWith('P1')
                  ? 'registration.mjs'
                  : 'verification.mjs',
              ],
            })),
          };
        } else if (system.startsWith('You are the QA Lead')) {
          checks.push('qa');
          assert.match(system, /"schemaVersion":2/);
          const phase = JSON.parse(input.split('\nPrevious attempt')[0]!)
            .phases[0];
          const task = phase.tasks[0];
          const acceptanceCases = Object.fromEntries(
            task.acceptanceRefs.map((id: string) => [
              id,
              'rejects empty names',
            ]),
          );
          const qaPolicy = policy('node', '', acceptanceCases);
          payload = {
            strategy: 'Independent Node checks',
            environment: 'Node worktree',
            manualVerification: [],
            ...(omitQaPolicy
              ? {}
              : {
                  policy: {
                    ...qaPolicy,
                    integrationGroups: qaPolicy.integrationGroups.map(
                      group => ({
                        ...group,
                        tasks: [task.code],
                      }),
                    ),
                  },
                }),
          };
          if (omitQaPolicy && input.includes('Previous attempt'))
            assert.match(input, /complete replacement JSON object/);
        } else {
          assert.match(system, /^Check semantic agreement/);
          assert.match(system, /JSON output example/);
          checks.push('semantic');
          const keys = Object.keys(
            JSON.parse(input.split('\nPrevious attempt')[0]!),
          );
          assert.ok(system.includes(JSON.stringify(keys.slice(0, 2))));
          if (sendInvalidEvidence && input.includes('Previous attempt')) {
            assert.match(input, /exactly match a top-level property/);
            sendInvalidEvidence = false;
          }
          payload = {
            findings: sendInvalidEvidence
              ? [
                  {
                    severity: 'warning',
                    owner: 'software_design',
                    confidence: 'medium',
                    evidenceRefs: [keys[0], 'unavailable/AC-001'],
                    description: 'This finding has an invalid citation.',
                    action: 'Supply the right evidence.',
                  },
                ]
              : [],
          };
        }
        response.writeHead(200, {'Content-Type': 'application/json'});
        response.end(
          JSON.stringify({
            id: 'provider-envelope',
            choices: [
              {
                message: {
                  content: JSON.stringify(payload),
                  reasoning_content: '{"id":"ignored-reasoning"}',
                },
              },
            ],
            usage: {prompt_tokens: 100, completion_tokens: 40},
          }),
        );
      } catch (error) {
        response.writeHead(400);
        response.end(String(error));
      }
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      runtime.store.updateModelProviderEndpoint(
        'deepseek',
        'http://127.0.0.1:' + address.port,
      );
      runtime.vault.setApiKey('deepseek', randomUUID());
      const receipt = await verifyLivePlanning(
        runtime,
        repoPath,
        'native-api',
        'deepseek-flash',
      );
      assert.deepEqual(checks, [
        'intake',
        'proposal',
        'prd',
        'design',
        'qa',
        'semantic',
      ]);
      assert.equal(receipt.hamaInvocations.length, 3);
      assert.ok(
        receipt.hamaInvocations.every(
          call => call.schemaAccepted && call.attempt === 1,
        ),
      );
      const retained = runtime.store.missions.getMission(receipt.missionId)!;
      const spec = runtime.store.hama.latestArtifact<EngineeringDocument>(
        receipt.missionId,
        documentKind('spec'),
      )!;
      const designs = spec.data.structured as readonly EngineeringDesign[];
      assert.match(designs[0]!.stack, /JavaScript/);
      assert.match(designs[0]!.stack, /Node\.js/);
      const replay = await verifyLivePlanning(
        runtime,
        repoPath,
        'native-api',
        'deepseek-flash',
        retained,
      );
      assert.equal(replay.reportId, receipt.reportId);
      assert.equal(replay.reusedBaseline, true);
      assert.equal(checks.length, 6);
      omitDesignStack = true;
      await runtime.missions.compileAndValidateMission(
        retained.id,
        'Verify that an incomplete design is blocked.',
      );
      const blocked = runtime.store.hama.latestArtifact<ConsistencyReport>(
        retained.id,
        'engineering_consistency',
        'pre_coding',
      )!;
      assert.equal(blocked.data.decision, 'BLOCKED');
      assert.match(blocked.data.limits.join(' '), /stack: expected/);
      const rejected = runtime.store.missions
        .listEvents(retained.id, 500)
        .filter(
          event =>
            event.eventType === 'planning.response_rejected' &&
            event.actor === 'software_design',
        );
      assert.equal(rejected.length, 2);
      assert.ok(
        JSON.parse(rejected[0]!.payloadJson).shape.includes(
          'architecture:string',
        ),
      );
      assert.deepEqual(checks.slice(6), ['design', 'design']);
      omitDesignStack = false;
      const recovered = await verifyLivePlanning(
        runtime,
        repoPath,
        'native-api',
        'deepseek-flash',
        retained,
      );
      assert.equal(recovered.reusedBaseline, true);
      assert.equal(recovered.hamaInvocations.length, 3);
      assert.deepEqual(checks.slice(8), ['design', 'qa', 'semantic']);
      assert.ok(noWorker(runtime, retained.id));
      const beforeRetry = checks.length;
      const retryRepo = join(repoPath, '..', 'qa-retry-repository');
      mkdirSync(retryRepo);
      omitQaPolicy = true;
      await assert.rejects(
        verifyLivePlanning(runtime, retryRepo, 'native-api', 'deepseek-flash'),
        /qa_lead could not produce a valid model result/,
      );
      const interrupted = runtime.store.missions
        .listMissions()
        .find(mission => mission.id !== retained.id)!;
      const beforeSpec = runtime.store.hama.latestArtifact<EngineeringDocument>(
        interrupted.id,
        documentKind('spec'),
      );
      omitQaPolicy = false;
      sendInvalidEvidence = true;
      const resumed = await verifyLivePlanning(
        runtime,
        retryRepo,
        'native-api',
        'deepseek-flash',
        interrupted,
      );
      assert.deepEqual(checks.slice(beforeRetry), [
        'intake',
        'proposal',
        'prd',
        'design',
        'qa',
        'qa',
        'qa',
        'semantic',
        'semantic',
      ]);
      assert.equal(resumed.hamaInvocations.length, 3);
      assert.ok(beforeSpec);
      assert.equal(
        runtime.store.hama.latestArtifact(interrupted.id, documentKind('spec'))
          ?.id,
        beforeSpec.id,
      );
      t.diagnostic(
        JSON.stringify({
          transport: 'loopback',
          requests: checks.slice(0, 6),
          recoveryRequests: checks.slice(6),
          ...receipt,
        }),
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test('the native adapter sends one HTTP request for a text-only QA planning turn', async () => {
  await fixture(async (runtime, repoPath) => {
    const {mission} = liveBaseline(runtime, repoPath);
    const received: {url?: string; payload: Record<string, unknown>}[] = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      received.push({url: request.url, payload: JSON.parse(body)});
      response.writeHead(200, {'Content-Type': 'application/json'});
      response.end(
        JSON.stringify({
          choices: [
            {message: {content: '{"strategy":"local transport test"}'}},
          ],
          usage: {prompt_tokens: 10, completion_tokens: 8},
        }),
      );
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      runtime.store.updateModelProviderEndpoint(
        'deepseek',
        'http://127.0.0.1:' + address.port,
      );
      runtime.vault.setApiKey('deepseek', randomUUID());
      const strategy = await invokePlanningModel({
        store: runtime.store,
        adapters: runtime.adapters,
        mission,
        capability: 'qa_lead',
        role: 'qa_lead',
        cwd: repoPath,
        instruction: 'Plan a unit test.',
        context: {fixture: 'registration'},
        validate: payload => payload['strategy'],
        signal: AbortSignal.timeout(8_000),
      });
      assert.equal(strategy, 'local transport test');
      assert.equal(received.length, 1);
      assert.equal(received[0]!.url, '/chat/completions');
      assert.equal(received[0]!.payload['tools'], undefined);
      const event = runtime.store.missions
        .listEvents(mission.id, 100)
        .find(item => item.eventType === 'planning.model_invoked');
      assert.ok(event);
      assert.equal(JSON.parse(event.payloadJson).outputTokens, 8);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test('the native adapter rejects pasted control characters and reports permanent connection errors without retries', async t => {
  await fixture(async (runtime, repoPath) => {
    const {mission} = liveBaseline(runtime, repoPath);
    const manifest = runtime.store
      .listAdapterProfiles()
      .find(item => item.manifest.id === 'native-api')!.manifest;
    const fakeFetch = t.mock.method(globalThis, 'fetch', async () => {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('socket denied'), {code: 'EACCES'}),
      });
    });
    const invoke = () =>
      runtime.adapters.invoke({
        sessionId: randomUUID(),
        hubId: mission.hubId,
        changeId: null,
        nodeId: null,
        role: 'lead',
        adapter: manifest,
        model: 'deepseek-flash',
        providerId: 'deepseek',
        permissionTier: 'strict',
        cwd: repoPath,
        systemPrompt: 'Test native transport.',
        userPrompt: 'Verify the diagnostic.',
        readOnly: true,
        textOnly: true,
      });
    runtime.vault.setApiKey('deepseek', String.fromCharCode(22));
    const malformed = await invoke();
    assert.equal(malformed.outcome, 'env_fault');
    assert.match(malformed.diagnostic, /control characters/);
    assert.equal(fakeFetch.mock.callCount(), 0);

    runtime.vault.setApiKey('deepseek', randomUUID());
    const denied = await invoke();
    assert.equal(denied.outcome, 'env_fault');
    assert.match(denied.diagnostic, /\(EACCES\)/);
    assert.equal(fakeFetch.mock.callCount(), 1);
  });
});

test('committed source anchors and a changed approval identify registration impact and planned regressions', async t => {
  await fixture(async (runtime, repoPath) => {
    const previous = liveBaseline(runtime, repoPath);
    commit(
      repoPath,
      'registration.py',
      [
        '@app.post("/register")',
        'def register(user_id):',
        '    return {"user_id": user_id}',
        '',
      ].join('\n'),
    );
    const original = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoPath,
      encoding: 'utf8',
    }).trim();
    const history: EngineeringDesign = {
      repoId: previous.repo.id,
      origin: 'software_design_model',
      architecture: 'Registration service',
      stack: 'Python',
      dataModel: 'Registration indexed by user_id',
      workflows: 'Register',
      errorHandling: 'Reject duplicate registration',
      nonFunctionalDesign: 'Unique registration',
      elements: [
        {
          id: 'registration-api',
          taskKey: 'P1/1.1',
          module: 'registration',
          responsibility: 'Register an account',
          contract: 'POST /register accepts user_id',
          files: ['registration.py'],
          requirementIds: ['FR-001'],
          dependencies: [],
          sourceContracts: [
            {
              path: 'registration.py',
              operation: 'retain',
              kind: 'symbol',
              name: 'register',
            },
            {
              path: 'registration.py',
              operation: 'retain',
              kind: 'parameter',
              symbol: 'register',
              name: 'user_id',
            },
            {
              path: 'registration.py',
              operation: 'retain',
              kind: 'route',
              method: 'POST',
              name: '/register',
            },
            {
              path: 'registration.py',
              operation: 'retain',
              kind: 'field',
              name: 'user_id',
            },
          ],
        },
      ],
    };
    assert.deepEqual(
      checkHistoricalSource(previous.repo, original, history, []),
      [],
    );
    writeDocument(
      runtime.store,
      previous.mission.id,
      'spec',
      'approved',
      [],
      {[previous.repo.id]: original},
      [history],
      '# Registration design\n\nPOST /register accepts user_id.',
    );
    commit(
      repoPath,
      'registration.py',
      [
        '@app.post("/register")',
        'def register(account_id):',
        '    return {"account_id": account_id}',
        '',
      ].join('\n'),
    );
    const current = liveBaseline(
      runtime,
      repoPath,
      'Registration evolution',
      previous,
    );
    runtime.adapters.invoke = async req => {
      const data = JSON.parse(req.userPrompt);
      if (req.role === 'evaluator') return mockResult('{"findings":[]}');
      if (req.role === 'qa_lead') {
        assert.match(data.project.handoff.impact, /user_id/);
        return mockResult(
          JSON.stringify({
            strategy: 'Retest registration after cancellation.',
            environment: 'pytest in the worktree',
            policy: policy('pytest'),
            manualVerification: [],
          }),
        );
      }
      return mockResult(
        JSON.stringify({
          architecture: 'Registration API and persistent states',
          stack: 'Python',
          dataModel:
            'Enforce uniqueness for active registrations by event_id and account_id. Retain cancelled rows.',
          workflows:
            'Cancel the existing registration before creating the next active registration.',
          errorHandling: 'Reject an active duplicate.',
          nonFunctionalDesign:
            'Use a database constraint to protect concurrency.',
          elements: data.developmentOutline.map(([taskKey]: [string]) => ({
            taskKey,
            module: 'registration',
            responsibility: 'Support re-registration',
            contract:
              'POST /register creates a new active row after cancellation.',
            files: [
              taskKey.startsWith('P1') ? 'registration.py' : 'api_checks.py',
            ],
            sourceContracts: taskKey.startsWith('P1')
              ? [
                  {
                    path: 'registration.py',
                    kind: 'parameter',
                    symbol: 'register',
                    name: 'account_id',
                    operation: 'retain',
                  },
                ]
              : [],
          })),
        }),
      );
    };
    const capability = new ConsistencyCapability(
      runtime.store,
      runtime.adapters,
    );
    const reference = await capability.checkBaseline(current.mission, [
      current.repo,
    ]);
    assert.equal(reference.data.decision, 'REVIEW_REQUIRED');
    const drift = reference.data.findings.filter(
      f =>
        f.category === 'source' && f.evidenceRefs.includes('registration-api'),
    );
    assert.ok(drift.some(f => f.description.includes('parameter user_id')));
    assert.ok(drift.some(f => f.description.includes('field user_id')));
    assert.ok(!drift.some(f => f.description.includes('route')));
    await runtime.missions.compileAndValidateMission(current.mission.id);
    const result = runtime.store.hama.latestArtifact<ConsistencyReport>(
      current.mission.id,
      'engineering_consistency',
      'pre_coding',
    )!;
    assert.equal(result.data.decision, 'PASS', JSON.stringify(result.data));
    const report = runtime.store.hama.latestArtifact<EngineeringDocument>(
      current.mission.id,
      documentKind('change-impact-report'),
    )!;
    assert.match(report.data.markdown, /Modified: cancel/);
    assert.match(report.data.markdown, /uniqueness for active registrations/);
    assert.match(
      report.data.markdown,
      /POST \/register creates a new active row/,
    );
    assert.match(report.data.markdown, /account_id/);
    const structured = report.data.structured as {
      rows: readonly {
        development: readonly unknown[];
        regression: readonly unknown[];
      }[];
    };
    assert.ok(structured.rows[0]!.development.length);
    assert.ok(structured.rows[0]!.regression.length);
    assert.ok(noWorker(runtime, current.mission.id));
    t.diagnostic(
      JSON.stringify({
        source: 'committed Python fixture',
        adapter: 'mock',
        baseline: reference.data.decision,
        staticDrift: drift.map(f => f.description),
        impact: report.id,
        developmentTasks: structured.rows[0]!.development.length,
        regressionTasks: structured.rows[0]!.regression.length,
      }),
    );
  });
});

test('required semantic check exhausts bounded retries and keeps Coding blocked', async t => {
  await fixture(async (runtime, repoPath) => {
    const {mission} = liveBaseline(runtime, repoPath);
    let semanticCalls = 0;
    runtime.adapters.invoke = async req => {
      if (req.role === 'evaluator') {
        semanticCalls++;
        return {...mockResult(''), outcome: 'env_fault'};
      }
      if (req.role === 'qa_lead')
        return mockResult(
          JSON.stringify({
            strategy: 'Node unit and integration verification',
            environment: 'Node',
            manualVerification: [],
            policy: policy(),
          }),
        );
      const data = JSON.parse(req.userPrompt);
      return mockResult(
        JSON.stringify({
          architecture: 'Registration',
          stack: 'JavaScript',
          dataModel: 'Registration with owner',
          workflows: 'Cancel',
          errorHandling: 'Reject non-owner',
          nonFunctionalDesign: 'Validate owner',
          elements: data.developmentOutline.map(([taskKey]: [string]) => ({
            taskKey,
            module: 'registration',
            responsibility: 'Handle cancellation',
            contract: 'Only the owner may cancel.',
            files: [
              taskKey.startsWith('P1') ? 'registration.mjs' : 'check.mjs',
            ],
          })),
        }),
      );
    };
    await runtime.missions.compileAndValidateMission(mission.id);
    for (let i = 0; i < 2; i++) {
      const gate = runtime.store.missions.listGates(mission.id, false)[0]!;
      assert.ok(gate.options.some(option => option.action === 'resume'));
      await decide(
        runtime,
        gate,
        'resume',
        'Retry the unavailable semantic check.',
      );
    }
    const lastGate = runtime.store.missions.listGates(mission.id, false)[0]!;
    assert.deepEqual(
      lastGate.options.map(option => option.action),
      ['reject'],
    );
    const latest = runtime.store.hama.latestArtifact<ConsistencyReport>(
      mission.id,
      'engineering_consistency',
      'pre_coding',
    )!;
    assert.equal(latest.data.decision, 'BLOCKED');
    assert.equal(latest.data.semantic, 'BLOCKED');
    assert.equal(semanticCalls, 6);
    assert.ok(noWorker(runtime, mission.id));
    t.diagnostic(
      JSON.stringify({
        adapter: 'mock',
        semanticCalls,
        gate: latest.data.decision,
        codingStarted: false,
      }),
    );
  });
});

function mockResult(finalText: string): AgentInvocationResult {
  return {
    outcome: 'completed',
    finalText,
    mcpSubmission: null,
    diagnostic: 'deterministic adapter double',
    durationSec: 0,
    inputTokens: 10,
    cachedTokens: 0,
    firstTurnCachedTokens: 0,
    outputTokens: 4,
    costUsd: 0,
  };
}

function liveBaseline(
  runtime: ForgeRuntime,
  repoPath: string,
  title = 'Registration',
  parent?: {mission: MissionRecord; baseline: ApprovedRequirementsBaseline},
) {
  const hub = parent
    ? runtime.store.getHub(parent.mission.hubId)!
    : runtime.store.createHub({
        name: title,
        rootPath: repoPath,
        description: '',
        permissionTier: 'supervised',
      });
  const repo = parent
    ? runtime.store.getRepository(parent.mission.projectId)!
    : runtime.store.registerRepository({
        hubId: hub.id,
        localPath: repoPath,
        name: title,
        verifyCommand: 'node --test',
        contractSummary: 'Register an account for an event.',
        boundedContext: 'registration',
        tier: 'service',
      });
  const mission = runtime.store.missions.createMission({
    hubId: hub.id,
    projectId: repo.id,
    rawIntent: parent
      ? 'Allow an account to re-register for the same event after cancellation.'
      : 'Build a registration helper with owner-only cancellation',
    title,
    status: 'plan_review',
    stage: 'plan_validate',
    triageTrack: 'express',
    triageRationale: '',
    preset: 'guided',
    executionMode: 'live',
    parentBaselineId: parent?.baseline.id,
    budgetUsdLimit: 10,
    maxOvernightHours: 1,
    configOverrides: {
      targetRepoIds: [repo.id],
      leadAdapterId: 'native-api',
      workerAdapterId: 'native-api',
    },
  });
  runtime.hama.initRun(mission, {
    title,
    rawIntent: mission.rawIntent,
    documents: [],
  });
  const proposal = runtime.store.hama.writeArtifact(mission.id, 'proposal', {});
  const requirement = {
    id: 'FR-001',
    scopeKey: 'cancel',
    kind: 'functional',
    title: 'Cancel registration',
    description: parent
      ? 'After cancellation the same account can register again.'
      : 'An account can cancel only its own registration.',
    value: 'Protect ownership.',
    priority: 'must',
    dependencies: [],
    constraints: [],
    acceptance: [
      {
        id: 'AC-001',
        key: 'cancel_owner',
        given: 'a registration',
        when: parent
          ? 'the owner cancels, then registers again'
          : 'a different account cancels',
        then: parent
          ? 'the second registration is accepted'
          : 'the API rejects it',
      },
    ],
    state: 'baselined',
  } as const;
  const prd: PrdDocument = {
    title,
    revision: parent ? parent.baseline.revision + 1 : 1,
    proposal: artifactRef(proposal) as PrdDocument['proposal'],
    approvalId: 'fixture',
    background: title,
    scenarios: [],
    goals: [],
    summary: requirement.description,
    approach: [],
    outOfScope: [],
    constraints: [],
    businessRules: ['Only owners cancel.'],
    externalDependencies: [],
    tradeoffs: [],
    risks: [],
    unresolved: [],
    requirements: [requirement],
    trace: [],
    changes: [],
  };
  const artifact = runtime.store.hama.writeArtifact(mission.id, 'prd', prd);
  const body = {
    schemaVersion: 1,
    id: 'fixture-' + mission.id,
    projectId: mission.projectId,
    missionId: mission.id,
    revision: prd.revision,
    parentId: parent?.baseline.id ?? null,
    mode: 'live',
    approvedPrd: artifactRef(artifact),
    approval: {id: 'fixture', actor: 'test', action: 'approve'},
    confirmation: {id: 'fixture', actor: 'test', action: 'confirm'},
    prd,
    createdAt: mission.createdAt,
  } as Omit<ApprovedRequirementsBaseline, 'sha256'>;
  const baseline = runtime.store.hama.publishBaselineAtomic({
    ...body,
    sha256: sha256Canonical(body),
  });
  runtime.store.missions.updateMissionCas(mission.id, undefined, {
    activeBaselineId: baseline.id,
  });
  return {
    repo,
    mission: runtime.store.missions.getMission(mission.id)!,
    baseline,
  };
}

function policy(
  framework: 'pytest' | 'node' | 'vitest' = 'node',
  prefix = '',
  acceptanceCases?: Record<string, string>,
) {
  const py = framework === 'pytest';
  return {
    schemaVersion: 2,
    strategy: 'bottom_up',
    tasks: {
      'P1/1.1': {
        framework,
        level: 'unit',
        files: [
          py ? 'tests/test_cancel.py' : 'tests/' + prefix + 'cancel.test.mjs',
        ],
        acceptanceCases: acceptanceCases ?? {
          'AC-001': py
            ? 'tests/test_cancel.py::test_owner'
            : 'rejects other account',
        },
        scenario: 'Another account requests cancellation.',
        expectedBehavior: 'Reject the request.',
      },
    },
    integrationGroups: [
      {
        id: 'registration',
        tasks: ['P1/1.1'],
        dependsOn: [],
        earlyCoding: [],
        suite: {
          framework,
          level: 'integration',
          files: [
            py
              ? 'tests/test_registration.py'
              : 'tests/' + prefix + 'registration.test.mjs',
          ],
          acceptanceCases: {},
          scenario: 'Exercise cancellation with the real registration store.',
          expectedBehavior: 'The stored registration remains active.',
        },
      },
    ],
  };
}

test('mocked live adapter output plans real Twin-Graph gates and a semantic conflict blocks Coding until revised', async t => {
  await fixture(async (runtime, repoPath) => {
    const {mission, repo, baseline} = liveBaseline(runtime, repoPath);
    const requests: AgentInvocationRequest[] = [];
    let conflict = true;
    runtime.adapters.invoke = async request => {
      requests.push(request);
      const data = JSON.parse(
        request.userPrompt.split('\nPrevious attempt')[0]!,
      );
      if (request.role === 'qa_lead')
        return mockResult(
          JSON.stringify({
            strategy: 'Bottom-Up Node verification',
            environment: 'Node worktree',
            manualVerification: [],
            policy: policy(),
          }),
        );
      if (request.systemPrompt.startsWith('Develop a software design')) {
        return mockResult(
          JSON.stringify({
            architecture: 'Registration service',
            stack: 'JavaScript',
            dataModel: 'Registration with owner',
            workflows: 'Cancel an existing registration',
            errorHandling: 'Reject invalid requests',
            nonFunctionalDesign: 'Validate input',
            elements: data.developmentOutline.map(([taskKey]: [string]) => ({
              taskKey,
              module: 'registration',
              responsibility: 'Cancel a registration',
              contract: conflict
                ? 'Every signed in account can cancel any registration.'
                : 'Only the owning account can cancel.',
              files: [
                taskKey.startsWith('P1')
                  ? 'registration.mjs'
                  : 'dist-check.mjs',
              ],
            })),
          }),
        );
      }
      assert.equal(request.role, 'evaluator');
      const designKey = Object.keys(data).find(key =>
        key.startsWith('design/' + repo.id + '/P1'),
      )!;
      return mockResult(
        JSON.stringify({
          findings: conflict
            ? [
                {
                  severity: 'blocking',
                  owner: 'software_design',
                  confidence: 'high',
                  evidenceRefs: ['requirements/FR-001', designKey],
                  description:
                    'Design contract allows other accounts to cancel.',
                  action: 'Enforce registration ownership.',
                },
              ]
            : [],
        }),
      );
    };
    await runtime.missions.compileAndValidateMission(mission.id);
    const blocked = runtime.store.missions
      .listGates(mission.id, false)
      .find(gate => gate.kind === 'plan_review')!;
    assert.equal(
      blocked.options.some(option => option.action === 'approve_plan'),
      false,
    );
    assert.ok(noWorker(runtime, mission.id));
    await assert.rejects(
      runtime.missions.startMissionExecution(mission.id),
      /approved Pre-Coding/,
    );
    const first = runtime.store.hama.getArtifactById<ConsistencyReport>(
      mission.id,
      blocked.targetId,
    )!;
    assert.equal(first.data.semantic, 'FAIL');
    conflict = false;
    await decide(
      runtime,
      blocked,
      'resume',
      'Keep owner-only cancellation in the interface.',
    );
    const passing = runtime.store.hama.latestArtifact<ConsistencyReport>(
      mission.id,
      'engineering_consistency',
      'pre_coding',
    )!;
    assert.equal(passing.data.decision, 'PASS', JSON.stringify(passing.data));
    assert.ok(noWorker(runtime, mission.id));
    const graph = runtime.store.listGraphNodes(
      runtime.store.listChangesForMission(mission.id)[0]!.id,
    );
    assert.ok(graph.some(node => node.testing?.role === 'integration'));
    assert.ok(graph.some(node => node.testing?.role === 'regression'));
    assert.ok(
      requests
        .filter(request => request.role === 'qa_lead')
        .every(request => request.readOnly && request.textOnly),
    );
    assert.equal(
      new Set(requests.map(request => request.sessionId)).size,
      requests.length,
    );
    assert.ok(
      requests.every(
        request =>
          runtime.store.listSessionMessages(request.sessionId).length === 0,
      ),
    );
    const change = runtime.store.listChangesForMission(mission.id)[0]!;
    const testedNode = graph.find(node => node.testing?.role === 'gate')!;
    const good = {
      missionId: mission.id,
      repoId: repo.id,
      changeId: change.id,
      nodeId: testedNode.id,
      executionMode: 'live',
      executionEpoch: mission.executionEpoch,
      baseCommit: change.baseCommitSha,
      tree: 'tree-fixture',
      suiteDigest: 'suite-fixture',
      specDigest: (
        await import('../../src/main/core/canonical-json.ts')
      ).sha256Text(change.specMarkdown),
      policyDigest: sha256Canonical(testedNode.testing!.suite),
      baseline: {
        id: baseline.id,
        revision: baseline.revision,
        sha256: baseline.sha256,
      },
    } as TestExecutionEvidence;
    assert.equal(
      evidenceIsCurrent(good, change, testedNode, mission, baseline),
      true,
    );
    assert.equal(
      evidenceIsCurrent(
        {...good, baseCommit: 'other-source'},
        change,
        testedNode,
        mission,
        baseline,
      ),
      false,
    );

    // Publish a changed planning artifact after the passing check.
    const doc = runtime.store.hama.latestArtifact<EngineeringDocument>(
      mission.id,
      documentKind('test'),
    )!;
    writeDocument(
      runtime.store,
      mission.id,
      'test',
      'proposed',
      doc.data.upstream,
      doc.data.sourceRevisions,
      doc.data.structured,
      doc.data.markdown + '\nDraft amendment\n',
    );
    const approval = runtime.store.missions
      .listGates(mission.id, false)
      .find(gate => gate.targetId === passing.id)!;
    const response = await fetch(
      runtime.httpServer.apiBaseUrl +
        '/api/missions/' +
        mission.id +
        '/decisions',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          gateId: approval.id,
          targetId: approval.targetId,
          targetHash: approval.targetHash,
          idempotencyKey: 'stale-pass',
          actor: 'verification',
          action: 'approve_plan',
          feedback: '',
          scope: 'local',
          issueIds: [],
        }),
      },
    );
    assert.equal(response.status, 409);
    assert.ok(noWorker(runtime, mission.id));
    const graphEdges = runtime.store.listGraphEdges(change.id);
    const developer = graph.find(
      node => node.kind === 'task' && !node.testing && node.code === '1.1',
    )!;
    runtime.store.saveTwinGraph(
      change.id,
      graph.map(node =>
        node.id === developer.id
          ? {...node, requirementRefs: ['FR-MISSING']}
          : node.testing
            ? {
                ...node,
                acceptanceRefs: [],
                testing: {
                  ...node.testing,
                  suite: {...node.testing.suite, acceptanceCases: {}},
                },
              }
            : node,
      ),
      [
        ...graphEdges,
        {
          ...graphEdges[0]!,
          id: 'cycle-fixture',
          sourceNodeId: testedNode.id,
          targetNodeId: developer.id,
          kind: 'dep',
        },
      ],
    );
    const designDoc = runtime.store.hama.latestArtifact<EngineeringDocument>(
      mission.id,
      documentKind('spec'),
    )!;
    writeDocument(
      runtime.store,
      mission.id,
      'spec',
      'proposed',
      designDoc.data.upstream,
      designDoc.data.sourceRevisions,
      [],
      designDoc.data.markdown,
    );
    const validation = validateCompiledMissionPlan({
      preset: mission.preset,
      baseline,
      changes: [change],
      nodesByChangeId: new Map([
        [change.id, runtime.store.listGraphNodes(change.id)],
      ]),
      edgesByChangeId: new Map([
        [change.id, runtime.store.listGraphEdges(change.id)],
      ]),
      adapters: runtime.store.listAdapterProfiles(),
      domainTerms: [],
    });
    const findings = checkStructure({
      store: runtime.store,
      mission,
      baseline,
      changes: [change],
      validation,
      feasible: true,
    });
    const descriptions = findings
      .map(finding => finding.description)
      .join('\n');
    assert.match(descriptions, /Unknown requirement reference FR-MISSING/);
    assert.match(descriptions, /lacks a design mapping/);
    assert.match(descriptions, /Stale or invalid upstream artifact/);
    assert.match(descriptions, /does not match the executable task details/);
    assert.match(
      descriptions,
      /Required acceptance criterion has no automatic or manual verification plan/,
    );
    assert.match(descriptions, /dependency cycle/);
    t.diagnostic(
      JSON.stringify({
        adapter: 'mock',
        modelCalls: requests.map(r => r.role),
        firstGate: first.data.decision,
        revisedGate: passing.data.decision,
        staleApprovalHttp: response.status,
        structuralBlockingFindings: findings.filter(
          f => f.severity === 'blocking',
        ).length,
        graphTestRoles: [
          ...new Set(
            graph.flatMap(node => (node.testing ? [node.testing.role] : [])),
          ),
        ],
      }),
    );
  });
});

test('QA validation retries illegal dependency, respects config fallback and selects fixture frameworks', async () => {
  await fixture(async (runtime, repoPath) => {
    const {mission} = liveBaseline(runtime, repoPath);
    const phases = [
      {
        code: 'P1',
        title: 'Registration',
        description: '',
        tasks: [
          {
            code: '1.1',
            title: 'Cancel',
            description: 'Cancel',
            fileScope: ['registration.mjs'],
            requirementRefs: ['FR-001'],
            acceptanceRefs: ['AC-001'],
          },
        ],
      },
    ];
    for (const framework of ['pytest', 'vitest'] as const) {
      let calls = 0;
      runtime.adapters.invoke = async () => {
        const proposal = policy(framework);
        if (++calls === 1)
          proposal.integrationGroups[0]!.dependsOn.push('unavailable' as never);
        return mockResult(
          JSON.stringify({
            strategy: 'Bottom-Up',
            environment: framework,
            manualVerification: [],
            policy: proposal,
          }),
        );
      };
      const result = await planQaLead({
        store: runtime.store,
        adapters: runtime.adapters,
        mission,
        phases,
        cwd: repoPath,
        config: null,
        hybrid: false,
        context: {framework},
      });
      assert.equal(calls, 2);
      assert.equal(result.record.origin, 'qa_lead');
      assert.ok(
        result.phases.some(p =>
          p.tasks.some(task => task.testing?.suite.framework === framework),
        ),
      );
      assert.ok(
        result.phases.every(p =>
          p.tasks.every(task => task.testing?.suite.framework !== 'playwright'),
        ),
      );
    }
    runtime.adapters.invoke = async () => mockResult('invalid output');
    const result = await planQaLead({
      store: runtime.store,
      adapters: runtime.adapters,
      mission,
      phases,
      cwd: repoPath,
      config: readJointTestPolicy(JSON.stringify(policy())),
      hybrid: true,
      context: {existingSuite: true},
    });
    assert.equal(result.record.origin, 'configuration_fallback');
    assert.ok(result.record.diagnostic);
  });
});

test('incremental Mission reports committed API drift before starting HAMA', async t => {
  await fixture(async (runtime, repoPath) => {
    commit(
      repoPath,
      'registration.py',
      'def register(account_id):\n    return account_id\n',
    );
    runtime.store.updateAdapterProbe(
      'codex',
      true,
      'Verification adapter double',
    );
    let calls = 0;
    runtime.adapters.invoke = async request => {
      assert.equal(request.role, 'evaluator');
      calls++;
      const data = JSON.parse(request.userPrompt);
      const source = Object.keys(data).find(key =>
        key.endsWith('/registration.py'),
      )!;
      assert.match(data[source].excerpt, /account_id/);
      assert.ok(data[source].exports.includes('register'));
      const design = 'candidate/0/spec.md';
      assert.match(data[design], /user_id/);
      return mockResult(
        JSON.stringify({
          findings: [
            {
              severity: 'blocking',
              owner: 'human',
              confidence: 'high',
              evidenceRefs: [design, source],
              description:
                'The supplied design uses user_id and committed source uses account_id.',
              action:
                'Confirm the public interface before changing code or approving documentation.',
            },
          ],
        }),
      );
    };
    const {mission} = (await api(runtime, '/api/missions', {
      repoPaths: [repoPath],
      rawIntent: 'Allow registration again after cancellation.',
      documents: [
        {title: 'spec.md', content: 'The registration API accepts user_id.'},
        {title: 'test.md', content: 'Call register with parameter user_id.'},
      ],
      executionMode: 'live',
      preset: 'guided',
      configOverrides: {leadAdapterId: 'codex'},
    })) as {mission: MissionRecord};
    const triage = runtime.store.missions.listGates(mission.id, false)[0]!;
    assert.equal(triage.kind, 'triage_confirm');
    await decide(runtime, triage, 'confirm_triage');
    const report = runtime.store.hama.latestArtifact<ConsistencyReport>(
      mission.id,
      'engineering_consistency',
      'baseline',
    )!;
    assert.equal(report.data.decision, 'REVIEW_REQUIRED');
    assert.equal(report.data.semantic, 'FAIL');
    assert.equal(calls, 1);
    assert.ok(
      report.data.findings.some(finding =>
        finding.description.includes('account_id'),
      ),
    );
    assert.equal(runtime.store.hama.latestArtifact(mission.id, 'intake'), null);
    assert.equal(runtime.store.listChangesForMission(mission.id).length, 0);
    assert.ok(
      runtime.store.hama.latestArtifact(
        mission.id,
        documentKind('change-impact-report'),
      ),
    );
    const review = runtime.store.missions.listGates(mission.id, false)[0]!;
    assert.equal(review.targetId, report.id);
    assert.equal(
      review.options.find(option => option.action === 'approve_plan')
        ?.requiresFeedback,
      true,
    );
    t.diagnostic(
      JSON.stringify({
        model: 'mock',
        phase: report.data.phase,
        decision: report.data.decision,
        finding: report.data.findings.find(
          finding => finding.category === 'semantic',
        ),
        codeStarted: false,
      }),
    );
  });
});
