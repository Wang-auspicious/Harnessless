import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import type {
  IAgentAdapterHub,
  AgentInvocationRequest,
} from '../../src/main/daemon/adapters/contracts.ts';
import {McpStationServer} from '../../src/main/daemon/adapters/mcp-station.ts';
import {verifyEvidenceBundle} from '../../src/main/core/canonical-json.ts';
import type {CompletionCertifier} from '../../src/main/verification/certifier.ts';
import {ContinuityEngine} from '../../src/main/memory/continuity.ts';
import type {InfraStewardEngine} from '../../src/main/orchestration/infra-steward.ts';
import {MissionOrchestrator} from '../../src/main/orchestration/mission-orchestrator.ts';
import type {HindsightEngine} from '../../src/main/memory/hindsight-engine.ts';
import type {HamaEngine} from '../../src/main/spec-workflow/requirements/hama-engine.ts';
import {RequirementClosureEngine} from '../../src/main/spec-workflow/requirement-closure.ts';
import {TaskGitCandidate} from '../../src/main/git/task-git-candidate.ts';
import {TestPilotCandidate} from '../../src/main/verification/testpilot-candidate.ts';
import {GitWorktreeManager} from '../../src/main/git/git-worktree.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {executeTestSuite} from '../../src/main/verification/testing/executor.ts';
import {readTestPolicy} from '../../src/main/verification/testing/qa-lead.ts';
import {summarizeTesting} from '../../src/main/verification/testing/summary.ts';

const sourceTest = `import {test} from 'node:test';
import assert from 'node:assert/strict';
import {a} from '../a.mjs';
test('AC-A doubles the input', () => assert.equal(a(2), 4));
`;
const plan = readTestPolicy(
  JSON.stringify({
    'P1/A': {
      framework: 'node',
      level: 'unit',
      files: ['tests/a.test.mjs'],
      minLineCoverage: 1,
      acceptanceCases: {'AC-A': 'AC-A doubles the input'},
    },
  }),
).get('P1/A')!;

function latch() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });
  return {promise, release};
}

test('TestPilot process blocks empty, skipped and failing suites and measures real coverage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'testpilot-process-'));
  const previous = process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'];
  process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'] = '1';
  try {
    mkdirSync(join(root, 'tests'));
    writeFileSync(join(root, 'a.mjs'), 'export const a = n => n * 2;\n');
    const suite = join(root, 'tests', 'a.test.mjs');
    const execute = () =>
      executeTestSuite({
        runner: new SandboxProcessRunner(),
        cwd: root,
        plan,
        blockedCommandPatterns: [],
      });
    writeFileSync(suite, sourceTest);
    const passed = await execute();
    assert.equal(passed.passed, true, JSON.stringify(passed));
    assert.equal(passed.acceptance['AC-A'], 'passed');
    assert.ok((passed.coverage.lines ?? 0) > 0);
    writeFileSync(suite, sourceTest.replace("test('", "test.skip('"));
    assert.equal((await execute()).passed, false);
    writeFileSync(suite, '// intentionally empty\n');
    assert.equal((await execute()).passed, false);
    writeFileSync(suite, sourceTest);
    writeFileSync(join(root, 'a.mjs'), 'export const a = n => n;\n');
    const failed = await execute();
    assert.equal(failed.passed, false);
    assert.equal(failed.acceptance['AC-A'], 'failed');
    writeFileSync(suite, 'const = ;\n');
    const invalidTest = await execute();
    assert.equal(
      invalidTest.defect?.category,
      'TEST_BUG',
      JSON.stringify(invalidTest),
    );
    writeFileSync(suite, sourceTest);
    writeFileSync(join(root, 'a.mjs'), 'export const = ;\n');
    assert.equal((await execute()).defect?.route, 'review');
  } finally {
    if (previous === undefined)
      delete process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'];
    else process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'] = previous;
    rmSync(root, {recursive: true, force: true});
  }
});

test(
  'Mission runs A and test generation together, then releases C while B is still running',
  {timeout: 60_000},
  async t => {
    const root = mkdtempSync(join(tmpdir(), 'testpilot-change-'));
    const previous = process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'];
    process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'] = '1';
    const store = new ForgeStore(':memory:');
    const runner = new SandboxProcessRunner();
    const worktrees = new GitWorktreeManager(runner);
    const mcp = new McpStationServer(store, worktrees);
    const git = new TaskGitCandidate(runner);
    const events: Array<{code: string; status: string; at: string}> = [];
    const aDone = latch();
    const cStarted = latch();
    let generatedBeforeCoding = false;
    let cSawTest = false;
    let generations = 0;
    const adapters: IAgentAdapterHub = {
      probeAdapter: async () => ({ok: true, message: 'fixture'}),
      probeAllAdapters: async () => [],
      getSlotLoad: () => {
        throw new Error('slot load is unused');
      },
      invoke: async (req: AgentInvocationRequest) => {
        const code = store
          .listGraphNodes(req.changeId!)
          .find(n => n.id === req.nodeId)?.code;
        if (code === 'A') {
          await Promise.race([
            aDone.promise,
            delay(10_000, undefined, {signal: req.signal, ref: false}),
          ]);
          writeFileSync(
            join(req.cwd, 'a.mjs'),
            'export const a = n => n * 2;\n',
          );
        } else if (code === 'A.tests') {
          mkdirSync(join(req.cwd, 'tests'), {recursive: true});
          const file = join(req.cwd, 'tests', 'a.test.mjs');
          if (generations++ === 0) {
            writeFileSync(
              file,
              sourceTest.replace('AC-A doubles the input', 'smoke test'),
            );
            generatedBeforeCoding = !events.some(
              event => event.code === 'A' && event.status === 'certified',
            );
            aDone.release();
          } else {
            appendFileSync(
              file,
              "test('AC-A doubles the input', () => assert.equal(a(3), 6));\n",
            );
          }
        } else if (code === 'B') {
          await Promise.race([
            cStarted.promise,
            delay(15_000, undefined, {signal: req.signal, ref: false}),
          ]);
          writeFileSync(join(req.cwd, 'b.mjs'), 'export const b = 1;\n');
        } else if (code === 'C') {
          cSawTest = store
            .listTestExecutions(req.changeId!)
            .some(report => report.passed);
          cStarted.release();
          writeFileSync(join(req.cwd, 'c.mjs'), 'export const c = 1;\n');
        }
        return {
          outcome: 'completed',
          finalText:
            'Deterministic fixture worker completed the requested change.',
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
      mcpStation: mcp,
      certifier: {
        certifyNode: async () => ({
          certified: true,
          score: 1,
          summary: 'Fixture certification',
          diagnostics: [],
        }),
      } as unknown as CompletionCertifier,
      steward,
      publish: event => {
        if (event.type !== 'change.progress') return;
        const node = store
          .listGraphNodes(event.changeId)
          .find(n => n.id === event.nodeId);
        events.push({
          code: node?.code ?? '',
          status: event.status,
          at: event.at,
        });
      },
    });
    try {
      const repoPath = join(root, 'repo');
      await worktrees.ensureGitRepoInitialized(repoPath, 'main');
      writeFileSync(
        join(repoPath, '.testpilot-qa.json'),
        JSON.stringify({'P1/A': plan}),
      );
      await git.git(repoPath, ['add', '.testpilot-qa.json']);
      await git.git(repoPath, [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@localhost',
        'commit',
        '-m',
        'Add QA policy fixture',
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
        contractSummary: 'Independent modules',
        boundedContext: 'fixture',
      });
      const worktreesRoot = join(root, 'worktrees');
      const mission = store.missions.createMission({
        hubId: hub.id,
        projectId: hub.id,
        title: 'Shift left',
        rawIntent: 'Test A while B builds',
        status: 'executing',
        stage: 'build_verify',
        triageTrack: 'standard',
        triageRationale: '',
        preset: 'autopilot',
        executionMode: 'live',
        budgetUsdLimit: 25,
        maxOvernightHours: 1,
        configOverrides: {targetRepoIds: [repo.id]},
      });
      const closure = new RequirementClosureEngine(store, worktrees, adapters);
      const orchestration = new MissionOrchestrator({
        store,
        steward,
        worktrees,
        runner,
        adapters,
        closure,
        continuity: engine,
        worktreesRoot,
        hindsight: {} as HindsightEngine,
        hama: {} as HamaEngine,
        lookupProvider: () => null,
        publish: () => {},
      });
      const change = await closure.createAndPlanChange({
        hubId: hub.id,
        repoId: repo.id,
        missionId: mission.id,
        title: 'Shift left',
        summary: 'Test A while B builds',
        permissionTier: 'turbo',
        worktreesRoot,
        precompiledBlueprint: {
          repoId: repo.id,
          repoName: repo.name,
          dependsOnRepoIds: [],
          title: 'Shift left',
          summary: 'Test A while B builds',
          specMarkdown: 'A doubles the input.',
          acceptanceCriteria: [
            {id: 'AC-A', statement: 'Doubles input', certified: false},
          ],
          phases: [
            {
              code: 'P1',
              title: 'Delivery',
              description: 'Independent tasks',
              tasks: [
                {
                  code: 'A',
                  title: 'Module A',
                  description: 'Export a(number)',
                  fileScope: ['a.mjs'],
                  dependsOnCodes: [],
                  requirementRefs: ['FR-A'],
                  acceptanceRefs: ['AC-A'],
                },
                {
                  code: 'B',
                  title: 'Module B',
                  description: 'Export b',
                  fileScope: ['b.mjs'],
                  dependsOnCodes: [],
                },
                {
                  code: 'C',
                  title: 'Module C',
                  description: 'Depends on verified A',
                  fileScope: ['c.mjs'],
                  dependsOnCodes: ['A'],
                },
              ],
            },
          ],
        },
      });
      await orchestration.startMissionExecution(mission.id);
      const nodes = store.listGraphNodes(change.id);
      const reports = store.listTestExecutions(change.id);
      const filtered = events.filter(event =>
        ['A', 'B', 'C', 'A.tests', 'A.qa'].includes(event.code),
      );
      t.diagnostic(JSON.stringify(filtered));
      assert.equal(
        reports.length,
        3,
        JSON.stringify(
          nodes.map(n => ({
            code: n.code,
            output: n.outputSummary,
            status: n.status,
          })),
        ),
      );
      assert.equal(reports[0]!.defect?.category, 'COVERAGE_GAP');
      assert.equal(reports[0]!.acceptance['AC-A'], 'not_run');
      assert.equal(reports[1]!.passed, true, JSON.stringify(reports[1]));
      assert.notEqual(reports[0]!.suiteDigest, reports[1]!.suiteDigest);
      assert.equal(generations, 2);
      assert.equal(reports[0]!.missionId, mission.id);
      const evidence = await orchestration.exportEvidenceBundle(mission.id);
      assert.equal(evidence.testing?.length, 3);
      assert.equal(
        evidence.events.filter(event => event.eventType === 'testing.executed')
          .length,
        3,
      );
      assert.equal(verifyEvidenceBundle(evidence).valid, true);
      const candidate = new TestPilotCandidate(runner);
      const developer = nodes.find(node => node.code === 'A')!;
      const generator = nodes.find(node => node.code === 'A.tests')!;
      const gate = nodes.find(node => node.code === 'A.qa')!;
      const unauthorized = (node: typeof developer, file: string) =>
        candidate.withSnapshot(
          change.worktreePath,
          async (checkout, identity) => {
            appendFileSync(join(checkout, file), '\n// unauthorized write\n');
            return candidate.publish({
              checkout,
              worktree: change.worktreePath,
              ...identity,
              node,
              suites: [plan],
              assertCurrent: () => {},
            });
          },
        );
      await assert.rejects(
        unauthorized({...developer, fileScope: []}, 'tests/a.test.mjs'),
        /Candidate rejected/,
      );
      await assert.rejects(
        unauthorized(generator, 'a.mjs'),
        /File outside authorized scope/,
      );
      await assert.rejects(
        engine.resumeFromHumanHandover(change.id, gate.id, {runVerify: false}),
        /configured test suite/,
      );
      assert.equal(reports[2]!.level, 'regression');
      assert.equal(reports[2]!.passed, true);
      assert.notEqual(reports[1]!.tree, reports[2]!.tree);
      assert.match(reports[0]!.tree!, /^[a-f0-9]{40,64}$/);
      assert.match(reports[0]!.suiteDigest!, /^[a-f0-9]{64}$/);
      assert.equal(generatedBeforeCoding, true);
      assert.equal(cSawTest, true);
      const index = (code: string, status: string) =>
        events.findIndex(e => e.code === code && e.status === status);
      assert.ok(index('B', 'running') < index('A.qa', 'running'));
      assert.ok(index('A', 'certified') < index('A.qa', 'running'));
      assert.ok(index('A.qa', 'certified') < index('C', 'running'));
      assert.ok(index('C', 'running') < index('B', 'certified'));
      assert.equal(
        summarizeTesting(nodes, reports, change.executionEpoch ?? 1, ['AC-A'])
          .metrics.verifiedAcceptanceCriteria,
        1,
      );
      assert.equal(
        summarizeTesting(nodes, reports, (change.executionEpoch ?? 1) + 1, [
          'AC-A',
        ]).metrics.verifiedAcceptanceCriteria,
        0,
      );
    } finally {
      await engine.abortAll();
      store.close();
      if (previous === undefined)
        delete process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'];
      else process.env['HARNESSLESS_ALLOW_TRUSTED_TESTPILOT'] = previous;
      rmSync(root, {recursive: true, force: true});
    }
  },
);
