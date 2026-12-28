import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compileWaveFixtures} from './topology-wave-fixture.ts';
import {
  decideTopology,
  ExecutionTopologyBudget,
  topologyScopesOverlap,
  type TopologyFacts,
} from '../../src/main/orchestration/execution-topology-router.ts';
const base: TopologyFacts = {
  stage: 'implementation',
  taskKind: 'feature',
  writeIntent: true,
  analysisDimensions: [],
  predictedFiles: ['a', 'b', 'c', 'd', 'e'],
  moduleScopes: [['api/**'], ['cli/**']],
  estimatedModuleSloc: [150, 450],
  sharedPrivateState: false,
  wave: 1,
  wave0ContractFrozen: true,
  compileReceiptFresh: true,
  pendingMergeCandidate: false,
  builders: ['A'],
  reviewers: ['B', 'C'],
  oneWayDoor: false,
  workerMode: 'auto',
  mergeConflicts: 0,
  integrationTypeFailures: 0,
  consecutiveGateFailures: 0,
  identicalErrorFingerprints: 0,
  contextRatio: null,
  compactedWithoutProgress: false,
  requestedWorkers: 3,
  limits: {activeThreads: 4, subagentsPerThread: 3, globalWorkers: 6},
  activeThreads: 1,
  threadWorkers: 0,
  liveWorkers: 0,
};
test('six topology decisions are deterministic and respect observed evidence', () => {
  const cases: readonly [Partial<TopologyFacts>, string][] = [
    [
      {
        writeIntent: false,
        stage: 'recon',
        analysisDimensions: ['api', 'tests'],
      },
      'readonly_fanout',
    ],
    [{stage: 'contract', wave: 0}, 'single_architect'],
    [{taskKind: 'refactor'}, 'single_persistent'],
    [{}, 'isolated_fanout'],
    [{pendingMergeCandidate: true}, 'independent_council'],
    [{consecutiveGateFailures: 2}, 'multi_vendor_meeting'],
  ];
  for (const [over, expected] of cases) {
    const facts = {...base, ...over};
    const decision = decideTopology(facts);
    assert.equal(decision.topology, expected);
    assert.ok(decision.reasonCodes.length);
    assert.deepEqual(decision, decideTopology(facts));
  }
  assert.equal(
    decideTopology({...base, compileReceiptFresh: false}).admitted,
    0,
  );
  assert.equal(
    decideTopology({...base, estimatedModuleSloc: [149, 450]}).topology,
    'single_persistent',
  );
  assert.equal(
    decideTopology({...base, estimatedModuleSloc: [150, 451]}).topology,
    'single_persistent',
  );
  const review = decideTopology({
    ...base,
    pendingMergeCandidate: true,
    builders: ['deepseek'],
    reviewers: ['deepseek'],
  });
  assert.ok(review.admitted > 0);
  assert.equal(review.independentApproval, false);
});
test('measured conflicts and failed compaction cause targeted fallback', () => {
  const decide = (over: Partial<TopologyFacts>) =>
    decideTopology({...base, ...over});
  assert.equal(
    decide({workerMode: 'fanout', mergeConflicts: 1}).effect,
    'serialize_conflicting_subset',
  );
  assert.notEqual(
    decide({workerMode: 'fanout', integrationTypeFailures: 1}).effect,
    'serialize_conflicting_subset',
  );
  assert.equal(
    decide({workerMode: 'fanout', integrationTypeFailures: 2}).effect,
    'serialize_conflicting_subset',
  );
  assert.equal(
    decide({workerMode: 'single', identicalErrorFingerprints: 2}).effect,
    'freeze_and_consult_critic',
  );
  assert.notEqual(
    decide({
      workerMode: 'single',
      writeIntent: false,
      identicalErrorFingerprints: 2,
    }).effect,
    'freeze_and_consult_critic',
  );
  assert.equal(
    decide({
      workerMode: 'single',
      contextRatio: 0.76,
      compactedWithoutProgress: true,
    }).effect,
    'freeze_and_consult_critic',
  );
  for (const value of [0.75, null])
    assert.notEqual(
      decide({
        workerMode: 'single',
        contextRatio: value,
        compactedWithoutProgress: true,
      }).effect,
      'freeze_and_consult_critic',
    );
});
test('actual intersecting wildcard leases are recognized in router', () => {
  for (const [left, right] of [
    ['src/*.ts', 'src/entry.ts'],
    ['src/a*.ts', 'src/ab*.?s'],
    ['backend/**/dto?.go', 'backend/v1/dto1.go'],
  ]) {
    assert.ok(topologyScopesOverlap([left!], [right!]));
  }
  assert.equal(topologyScopesOverlap(['web/**'], ['server/**']), false);
});
test('execution admission queues fairly within a thread, respects global cap and releases on abort', async () => {
  const budget = new ExecutionTopologyBudget({
    activeThreads: 4,
    subagentsPerThread: 1,
    globalWorkers: 2,
  });
  const first = await budget.acquire('a', 2),
    other = await budget.acquire('b', 2);
  const order: string[] = [];
  const normal = budget.acquire('a', 2).then(end => {
    order.push('normal');
    end();
  });
  const urgent = budget.acquire('c', 0).then(end => {
    order.push('urgent');
    end();
  });
  const controller = new AbortController();
  const abandoned = budget.acquire('x', 0, controller.signal);
  controller.abort();
  await assert.rejects(abandoned);
  assert.equal(budget.snapshot('a').liveWorkers, 2);
  other();
  await urgent;
  first();
  await normal;
  assert.deepEqual(order, ['urgent', 'normal']);
  assert.equal(budget.snapshot('a').liveWorkers, 0);
});
test(
  'Wave 0 compilation and explicit contract checks gate an isolated integration',
  compileWaveFixtures,
);
