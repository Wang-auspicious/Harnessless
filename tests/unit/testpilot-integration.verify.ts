import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import type {IAgentAdapterHub} from '../../src/main/daemon/adapters/contracts.ts';
import {McpStationServer} from '../../src/main/daemon/adapters/mcp-station.ts';
import type {PhaseBlueprint} from '../../src/main/core/twin-graph.ts';
import type {CompletionCertifier} from '../../src/main/verification/certifier.ts';
import {ContinuityEngine} from '../../src/main/memory/continuity.ts';
import type {InfraStewardEngine} from '../../src/main/orchestration/infra-steward.ts';
import {MissionOrchestrator} from '../../src/main/orchestration/mission-orchestrator.ts';
import {RequirementClosureEngine} from '../../src/main/spec-workflow/requirement-closure.ts';
import {TaskGitCandidate} from '../../src/main/git/task-git-candidate.ts';
import {TestPilotCandidate} from '../../src/main/verification/testpilot-candidate.ts';
import {HindsightEngine} from '../../src/main/memory/hindsight-engine.ts';
import type {HamaEngine} from '../../src/main/spec-workflow/requirements/hama-engine.ts';
import {GitWorktreeManager} from '../../src/main/git/git-worktree.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {planJointTesting, readJointTestPolicy} from '../../src/main/verification/testing/qa-lead.ts';

const suite = (name: string, level = 'unit') => ({
  framework: 'node',
  level,
  files: [`tests/${name}.test.mjs`],
  timeoutMs: 10_000,
});
const double = (kind: string, simulates: string) => ({
  kind,
  simulates,
  contractVersion: 'registration-v1',
  scope: 'isolated registration fixture',
});
const policy = {
  schemaVersion: 2,
  tasks: {
    'P1/A': {...suite('driver'), double: double('driver', 'Service')},
    'P1/B': suite('math'),
    'P1/C': suite('service'),
    'P1/D': {...suite('stub'), double: double('stub', 'Service API')},
  },
  integrationGroups: [
    {id: 'database', tasks: ['P1/A'], suite: suite('database', 'integration')},
    {id: 'math', tasks: ['P1/B'], suite: suite('tools', 'integration')},
    {
      id: 'service',
      tasks: ['P1/C'],
      dependsOn: ['database', 'math'],
      earlyCoding: ['P1/C'],
      suite: suite('combined', 'integration'),
      maxAttempts: 2,
    },
    {
      id: 'frontend',
      tasks: ['P1/D'],
      dependsOn: ['service'],
      earlyCoding: ['P1/D'],
      suite: suite('system', 'system'),
    },
  ],
};
const phase: PhaseBlueprint = {
  code: 'P1',
  title: 'Registration',
  description: 'Build the registration stack',
  tasks: [
    {
      code: 'A',
      title: 'Database',
      description: 'Persist a seat reservation',
      fileScope: ['database.mjs'],
      dependsOnCodes: [],
    },
    {
      code: 'B',
      title: 'Utility',
      description: 'Normalize a name',
      fileScope: ['math.mjs'],
      dependsOnCodes: [],
    },
    {
      code: 'C',
      title: 'Service',
      description: 'Register a named user',
      fileScope: ['service.mjs'],
      dependsOnCodes: ['A', 'B'],
      inputContract: 'registration-v1 validated name and positive seat index',
    },
    {
      code: 'D',
      title: 'Frontend',
      description: 'Present the response from the API',
      fileScope: ['frontend.mjs'],
      dependsOnCodes: ['C'],
      inputContract: 'registration-v1 response string',
    },
    {
      code: 'X',
      title: 'Other module',
      description: 'Unrelated release note',
      fileScope: ['unrelated.mjs'],
      dependsOnCodes: [],
    },
    {
      code: 'Y',
      title: 'Slow module',
      description: 'Independent later output',
      fileScope: ['later.mjs'],
      dependsOnCodes: [],
    },
  ],
};

test('integration policy rejects cycles, missing dependency links and mocked formal suites', () => {
  const integrate = (value: unknown) => {
    const parsed = readJointTestPolicy(JSON.stringify(value));
    return planJointTesting([phase], parsed.tasks, parsed.groups);
  };
  const edited = (id: string, patch: object) => ({
    ...policy,
    integrationGroups: policy.integrationGroups.map(group =>
      group.id === id ? {...group, ...patch} : group,
    ),
  });
  assert.throws(
    () => integrate(edited('database', {dependsOn: ['frontend']})),
    /cycle/,
  );
  assert.throws(
    () => integrate(edited('service', {dependsOn: ['database']})),
    /without a matching integration dependency/,
  );
  assert.throws(
    () =>
      integrate(
        edited('service', {
          suite: {
            ...suite('combined', 'integration'),
            double: double('mock', 'Database'),
          },
        }),
      ),
    /using real dependencies/,
  );
  const group = integrate(policy)[0]!.tasks.find(
    task => task.code === 'integration.frontend',
  )!;
  assert.equal(group.testing!.integration!.level, 2);
  assert.ok(group.dependsOnTaskKeys!.includes('P1/integration.service'));
});

const files: Record<string, [path: string, content: string]> = {
  B: ['math.mjs', 'export const name = v => v.trim();'],
  D: [
    'frontend.mjs',
    'export const submit = async (api, name, seat) => `Response: ${await api(name, seat)}`;',
  ],
  X: ['unrelated.mjs', 'export const unrelated = true;'],
  Y: ['later.mjs', 'export const later = true;'],
  'A.tests': [
    'tests/driver.test.mjs',
    "import { boot } from '../../boot.mjs'; import { available } from '../../database.mjs'; test('driver can reserve the first seat', async () => { await boot(); assert.equal(available(1), true); });",
  ],
  'B.tests': [
    'tests/math.test.mjs',
    "import { name } from '../../math.mjs'; test('normalizes name', () => assert.equal(name(' Amy '), 'Amy'));",
  ],
  'C.tests': [
    'tests/service.test.mjs',
    "import { register } from '../../service.mjs'; test('service accepts seat 2', () => assert.equal(register('A', 2), 'A confirmed'));",
  ],
  'D.tests': [
    'tests/stub.test.mjs',
    "import { submit } from '../../frontend.mjs'; test('stub API renders confirmation', async () => assert.equal(await submit(async () => 'stub confirmed', 'A', 1), 'Response: stub confirmed'));",
  ],
  'integration.database.tests': [
    'tests/database.test.mjs',
    "import { available } from '../../database.mjs'; test('database rejects negative seat', () => assert.equal(available(-1), false));",
  ],
  'integration.math.tests': [
    'tests/tools.test.mjs',
    "import { name } from '../../math.mjs'; test('empty input stays empty', () => assert.equal(name(' '), ''));",
  ],
  'integration.service.tests': [
    'tests/combined.test.mjs',
    "import { register } from '../../service.mjs'; test('service calls real database and tools', () => { assert.equal(register(' Amy ', 2), 'Amy confirmed'); assert.equal(register('Amy', -1), 'unavailable'); });",
  ],
  'integration.frontend.tests': [
    'tests/system.test.mjs',
    "import { submit } from '../../frontend.mjs'; import { register } from '../../service.mjs'; test('real submission including first seat', async () => { assert.equal(await submit(register, ' Amy ', 1), 'Response: Amy confirmed'); assert.equal(await submit(register, 'Amy', 0), 'Response: unavailable'); });",
  ],
};

async function verifyIntegrationScenario(
  t: TestContext,
  exhaustBudget: boolean,
) {
  const root = mkdtempSync(join(tmpdir(), 'forge-bottom-up-'));
  const previous = process.env['FORGEOPS_ALLOW_TRUSTED_TESTPILOT'];
  process.env['FORGEOPS_ALLOW_TRUSTED_TESTPILOT'] = '1';
  const store = new ForgeStore(':memory:');
  const runner = new SandboxProcessRunner();
  const worktrees = new GitWorktreeManager(runner);
  const git = new TaskGitCandidate(runner);
  const worktreesRoot = join(root, 'worktrees');
  const events: {code: string; state: string; at: string}[] = [];
  const executions = new Map<string, number>();
  let serviceRepaired = false;
  const lowerAdmitted = (() => {
    let resolve!: () => void;
    const promise = new Promise<void>(done => {
      resolve = done;
    });
    return {promise, resolve};
  })();
  const adapters: IAgentAdapterHub = {
    probeAdapter: async () => ({ok: true, message: 'fixture'}),
    probeAllAdapters: async () => [],
    getSlotLoad: () => {
      throw new Error('unused');
    },
    invoke: async req => {
      const node = store
        .listGraphNodes(req.changeId!)
        .find(n => n.id === req.nodeId)!;
      const code = node.code;
      executions.set(code, (executions.get(code) ?? 0) + 1);
      if (code === 'C' && node.outputSummary.startsWith('repair_source P1/C '))
        serviceRepaired = true;
      if (code === 'Y')
        await Promise.race([
          lowerAdmitted.promise,
          wait(20_000, undefined, {signal: req.signal, ref: false}),
        ]);
      const [file, body] =
        code === 'A'
          ? [
              'database.mjs',
              `export const available = id => id >= ${executions.get(code) === 1 ? 2 : 1} && !(id === 1 && globalThis.legacyDisabled);`,
            ]
          : code === 'C'
            ? [
                'service.mjs',
                `import { available } from '../../verify/database.mjs'; import { name } from '../../verify/math.mjs'; ${serviceRepaired ? '' : 'globalThis.legacyDisabled = true;'} export const register = (n, id) => available(id) ? name(n) + ' confirmed' : 'unavailable';`,
              ]
            : files[code]!;
      const path = join(req.cwd, file);
      mkdirSync(dirname(path), {recursive: true});
      writeFileSync(
        path,
        (file.startsWith('tests/')
          ? "import test from 'node:test'; import assert from 'node:assert/strict';\n"
          : '') +
          body +
          '\n',
      );
      return {
        outcome: 'completed',
        finalText: `Deterministic worker authored ${file} from its approved integration contract.`,
        mcpSubmission: null,
        inputTokens: 0,
        cachedTokens: 0,
        firstTurnCachedTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationSec: 0,
        diagnostic: '',
      };
    },
  };
  const steward = {
    runRetroOptimization() {},
  } as unknown as InfraStewardEngine;
  const engine = new ContinuityEngine({
    store,
    worktrees,
    runner,
    adapters,
    mcpStation: new McpStationServer(store, worktrees),
    steward,
    certifier: {
      certifyNode: async () => ({
        certified: true,
        score: 1,
        summary: 'Existing certification fixture',
        diagnostics: [],
      }),
    } as unknown as CompletionCertifier,
    publish: event => {
      if (event.type !== 'change.progress') return;
      const node = store
        .listGraphNodes(event.changeId)
        .find(n => n.id === event.nodeId)!;
      events.push({code: node.code, state: event.status, at: event.at});
      if (node.code === 'integration.database' && event.status === 'certified')
        lowerAdmitted.resolve();
    },
  });
  try {
    const repoPath = join(root, 'repo');
    await worktrees.ensureGitRepoInitialized(repoPath, 'main');
    writeFileSync(
      join(repoPath, '.testpilot-qa.json'),
      JSON.stringify(
        exhaustBudget
          ? {
              ...policy,
              integrationGroups: policy.integrationGroups.map(group =>
                group.id === 'service' ? {...group, maxAttempts: 1} : group,
              ),
            }
          : policy,
      ),
    );
    writeFileSync(
      join(repoPath, 'boot.mjs'),
      "import { existsSync } from 'node:fs'; export const boot = async () => { if (existsSync(new URL('../../verify/service.mjs', import.meta.url))) await import('../../verify/service.mjs'); };\n",
    );
    await git.git(repoPath, ['add', '.testpilot-qa.json', 'boot.mjs']);
    await git.git(repoPath, [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@localhost',
      'commit',
      '-m',
      'Add integration policy and registration bootstrap',
    ]);
    const hub = store.createHub({
      name: 'fixture',
      rootPath: root,
      description: '',
      permissionTier: 'turbo',
    });
    const repo = store.registerRepository({
      hubId: hub.id,
      name: 'fixture',
      tier: 'service',
      localPath: repoPath,
      verifyCommand: 'node --test',
      contractSummary: 'Registration',
      boundedContext: 'registration',
    });
    const mission = store.missions.createMission({
      hubId: hub.id,
      projectId: hub.id,
      title: 'Bottom-up',
      rawIntent: 'Register participants',
      status: 'executing',
      stage: 'build_verify',
      triageTrack: 'standard',
      triageRationale: '',
      preset: 'autopilot',
      executionMode: 'live',
      budgetUsdLimit: 25,
      maxOvernightHours: 1,
      configOverrides: {maxParallelSlots: 8},
    });
    const closure = new RequirementClosureEngine(store, worktrees, adapters);
    const orchestrator = new MissionOrchestrator({
      store,
      steward,
      worktrees,
      runner,
      adapters,
      closure,
      continuity: engine,
      worktreesRoot,
      hindsight: new HindsightEngine(store),
      hama: {} as HamaEngine,
      lookupProvider: () => null,
      publish: () => {},
    });
    const change = await closure.createAndPlanChange({
      hubId: hub.id,
      repoId: repo.id,
      missionId: mission.id,
      title: 'Bottom-up',
      summary: 'Registration',
      permissionTier: 'turbo',
      worktreesRoot,
      precompiledBlueprint: {
        repoId: repo.id,
        repoName: repo.name,
        dependsOnRepoIds: [],
        title: 'Bottom-up',
        summary: 'Registration',
        specMarkdown:
          'Verify real registration from the database to the frontend.',
        acceptanceCriteria: [],
        phases: [phase],
      },
    });
    const status = (code: string) =>
      store.listGraphNodes(change.id).find(node => node.code === code)!;
    const resume = async (code: string, feedback: string) => {
      const gate = store.missions
        .listGates(mission.id, false)
        .find(item => item.nodeId === status(code).id);
      assert.ok(gate, JSON.stringify(events));
      const input = {
        gateId: gate.id,
        targetId: gate.targetId,
        targetHash: gate.targetHash,
        idempotencyKey: `${gate.id}-resume`,
        actor: 'fixture reviewer',
        action: 'resume' as const,
        feedback,
        scope: 'local' as const,
        issueIds: [],
      };
      const decision = await orchestrator.resolveDecision(mission.id, input);
      await orchestrator.startMissionExecution(mission.id);
      assert.equal(
        (await orchestrator.resolveDecision(mission.id, input)).decision.id,
        decision.decision.id,
      );
    };
    await orchestrator.startMissionExecution(mission.id);
    const firstFailure = store
      .listTestExecutions(change.id)
      .find(report => report.nodeId === status('A.qa').id)!;
    assert.equal(firstFailure.passed, false);
    assert.equal(firstFailure.double?.kind, 'driver');
    assert.equal(status('integration.database').status, 'pending');
    assert.ok(
      events.some(event => event.code === 'C' && event.state === 'running'),
    );
    await resume(
      'A.qa',
      'repair_source registration-v1 requires first seat to be available',
    );
    const failed = store
      .listTestExecutions(change.id)
      .find(item => item.integration?.groupId === 'service')!;
    assert.equal(failed.passed, false, JSON.stringify(failed));
    assert.equal(failed.integration?.failedSuite, 'P1/A');
    assert.equal(status('C.qa').status, 'certified');
    assert.equal(status('integration.frontend').status, 'pending');
    assert.equal(status('integration.service').attemptCount, 1);
    assert.equal(failed.integration?.snapshotRef, undefined);
    const lower = store
      .listTestExecutions(change.id)
      .find(report => report.integration?.groupId === 'database')!;
    assert.ok(lower.integration?.snapshotRef);
    assert.equal(
      (
        await git.git(repoPath, ['rev-parse', lower.integration.snapshotRef])
      ).trim(),
      lower.tree,
    );
    assert.match(
      await git.git(repoPath, ['ls-tree', '-r', '--name-only', lower.tree!]),
      /database\.mjs/,
    );
    assert.doesNotMatch(
      await git.git(repoPath, ['ls-tree', '-r', '--name-only', lower.tree!]),
      /(?:service|unrelated|later)\.mjs/,
    );
    assert.match(
      await git.git(repoPath, [
        'ls-tree',
        '-r',
        '--name-only',
        lower.integration.stagingTree!,
      ]),
      /unrelated\.mjs/,
    );
    const candidate = new TestPilotCandidate(runner);
    await assert.rejects(
      candidate.assembleIntegration({
        worktree: change.worktreePath,
        baseCommit: change.baseCommitSha,
        inputs: [{tree: change.baseCommitSha, scope: ['database.mjs']}],
        stagedScope: [],
      }),
      /stale for database\.mjs/,
    );
    if (exhaustBudget) {
      await assert.rejects(
        resume('integration.service', 'repair_source P1/C retry'),
        /retry budget exhausted/,
      );
      assert.equal(status('integration.service').status, 'blocked_human');
      assert.equal(
        store
          .listTestExecutions(change.id)
          .filter(r => r.integration?.groupId === 'service').length,
        1,
      );
      assert.equal(
        (
          await git.git(repoPath, ['rev-parse', lower.integration.snapshotRef])
        ).trim(),
        lower.tree,
      );
      return;
    }
    await assert.rejects(
      resume('integration.service', 'repair_source P1/A invalid owner'),
      /repairable member/,
    );
    await resume(
      'integration.service',
      'repair_source P1/C initial boot must preserve existing first-seat registrations',
    );
    const reports = store.listTestExecutions(change.id);
    const service = reports.filter(
      report => report.integration?.groupId === 'service',
    );
    assert.equal(service.length, 2);
    assert.equal(service[1]!.passed, true, JSON.stringify(service[1]));
    assert.equal(service[1]!.attempt, 2);
    assert.notEqual(service[1]!.tree, failed.tree);
    assert.equal(
      reports.filter(report => report.integration?.groupId === 'database')
        .length,
      1,
    );
    const frontend = reports.find(
      report => report.integration?.groupId === 'frontend',
    )!;
    assert.equal(frontend.passed, true, JSON.stringify(frontend));
    assert.equal(
      frontend.integration?.sources.find(
        source => source.key === '@integration/service',
      )?.tree,
      service[1]!.tree,
    );
    const stub = reports.find(report => report.nodeId === status('D.qa').id)!;
    assert.equal(stub.double?.kind, 'stub');
    assert.equal(stub.passed, true);
    const when = (code: string, state: string) =>
      events.findIndex(e => e.code === code && e.state === state);
    assert.ok(when('C', 'running') < when('integration.database', 'certified'));
    assert.ok(
      when('integration.database', 'certified') < when('Y', 'certified'),
    );
    assert.ok(
      when('D.qa', 'certified') < when('integration.frontend', 'certified'),
    );
    assert.ok(
      reports.some(
        report =>
          report.nodeId === status('integration.frontend.regression').id &&
          report.passed,
      ),
    );
    assert.equal(store.getChange(change.id)?.status, 'certified');
    t.diagnostic(
      JSON.stringify({
        events: events.filter(
          e =>
            (e.code.startsWith('integration.') && !e.code.endsWith('.tests')) ||
            ['A.qa', 'D.qa', 'C', 'Y'].includes(e.code),
        ),
        groups: reports
          .filter(r => r.integration)
          .map(r => ({
            group: r.integration!.groupId,
            attempt: r.attempt,
            tree: r.tree,
            passed: r.passed,
            failedSuite: r.integration!.failedSuite,
            regressions: r.integration!.regressions.length,
          })),
      }),
    );
  } finally {
    await engine.abortAll();
    store.close();
    if (previous === undefined)
      delete process.env['FORGEOPS_ALLOW_TRUSTED_TESTPILOT'];
    else process.env['FORGEOPS_ALLOW_TRUSTED_TESTPILOT'] = previous;
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 200,
    });
  }
}

test(
  'Mission admits bottom-up Git trees and isolates Driver and integration regressions across reviewed repairs',
  {timeout: 150_000},
  t => verifyIntegrationScenario(t, false),
);
test(
  'Mission stops at the integration retry budget without discarding the admitted lower group',
  {timeout: 120_000},
  t => verifyIntegrationScenario(t, true),
);
