/**
 * Verification Gate 1: Pure Domain Core, DDD Drift Detection, Dual Ebbinghaus
 * Cognitive Memory, and SQLite WAL + FTS5 Bi-Temporal Store Invariants.
 */

import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {
  buildRehydrationCapsule,
  compileTwinGraph,
  computeNextExecutableNodes,
  computeRewindSet,
  detectTerminologyDrift,
  rankAttentionQueue,
  spliceGhostNode,
} from '../../src/main/core/index.ts';
import {
  analyzeTestQualityInDiff,
  detectImportCycles,
  detectProtectedConfigEdits,
  detectSuppressionDirectivesInDiff,
} from '../../src/main/core/static-gates.ts';
import {
  decomposeSpecToTasks,
  detectRepoStack,
  validateTaskGraph,
} from '../../src/main/core/task-decomposer.ts';
import {HindsightEngine} from '../../src/main/memory/hindsight-engine.ts';
import {parseFailClosedAuditJson} from '../../src/shared/validation.ts';
import type {SpecIRContract} from '../../src/shared/v4-types.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';

describe('Core Twin-Graph, DDD & Cognitive Memory Invariants', () => {
  it('compiles collapsible Twin-Graph, isolates RewindSet, and blocks GhostNode cycles', () => {
    const now = new Date().toISOString();
    const graph = compileTwinGraph(
      'chg-1',
      [
        {
          code: 'P1',
          title: 'Foundation',
          description: 'Core contracts',
          tasks: [
            {code: '1.1', title: 'Schema', description: 'Define schema'},
            {
              code: '1.2',
              title: 'Service',
              description: 'Build service',
              dependsOnCodes: ['1.1'],
            },
          ],
        },
        {
          code: 'P2',
          title: 'Hardening',
          description: 'Edge cases',
          tasks: [{code: '2.1', title: 'Audit', description: 'Verify'}],
        },
      ],
      'npm test',
      {
        leadAdapterId: 'native-api',
        leadModel: 'deepseek-reasoner',
        workerAdapterId: 'native-api',
        workerModel: 'deepseek-chat',
        juniorAuditModel: 'deepseek-chat',
        seniorAuditModel: 'deepseek-reasoner',
        maxRetryLoops: 3,
      },
      now,
    );

    const ready0 = computeNextExecutableNodes(graph.nodes, graph.edges);
    assert.equal(ready0.length, 1);
    assert.equal(ready0[0]?.code, 'G1-VERIFY');

    // Verify branch-isolated RewindSet from CP-1 to P2-SQA leaves P1 untouched!
    const cp1 = graph.nodes.find(n => n.code === 'CP-1')!;
    const p2Sqa = graph.nodes.find(n => n.code === 'P2-SQA')!;
    const p1Task = graph.nodes.find(n => n.code === '1.1')!;
    const p2Task = graph.nodes.find(n => n.code === '2.1')!;
    const rewindSet = computeRewindSet(
      graph.nodes,
      graph.edges,
      cp1.id,
      p2Sqa.id,
    );

    assert.equal(rewindSet.has(p2Task.id), true);
    assert.equal(rewindSet.has(p2Sqa.id), true);
    assert.equal(rewindSet.has(cp1.id), false);
    assert.equal(rewindSet.has(p1Task.id), false);

    // Splice dynamic GhostNode cleanly without introducing cycles
    const spliced = spliceGhostNode(graph.nodes, graph.edges, {
      changeId: 'chg-1',
      code: 'GHOST-1',
      title: 'Backfill migration',
      description: 'Add missing column index',
      insertBeforeNodeId: p2Task.id,
      assignedAdapterId: 'native-api',
      assignedModel: 'deepseek-chat',
      nowIso: now,
    });
    assert.equal(spliced.nodes.length, graph.nodes.length + 1);
  });

  it('enforces DDD Ubiquitous Language forbidden synonym detection & fail-closed audit parsing', () => {
    const drift = detectTerminologyDrift(
      '@@ -1,2 +1,3 @@\n+export interface BillItem { amount: number }\n+const ok = SettlementVoucher.create();',
      [
        {
          id: 't1',
          hubId: 'h1',
          boundedContext: 'Settlement',
          owningRepoIds: [],
          canonicalTerm: 'SettlementVoucher',
          localLabel: '结算凭证',
          definition: 'Canonical settlement voucher',
          forbiddenAliases: ['BillItem', 'PaySlip'],
          schemaAnchors: [],
          createdAt: '',
          updatedAt: '',
        },
      ],
    );
    assert.equal(drift.length, 1);
    assert.equal(drift[0]?.forbiddenAlias, 'BillItem');
    assert.equal(drift[0]?.canonicalTerm, 'SettlementVoucher');

    // Fail-closed audit parser rejects non-JSON or missing boolean `passed`
    const malformed = parseFailClosedAuditJson('Looks great to me! Ship it!');
    assert.equal(malformed.passed, false);
  });

  it('computes Ebbinghaus capsule tiers and SQLite FTS5 + bi-temporal supersession', () => {
    const nowMs = Date.now();
    const coldCapsule = buildRehydrationCapsule({
      hubId: 'h1',
      hubName: 'Payments Hub',
      northStarGoal: 'Zero-drift ledger',
      lastHumanInteractionAt: new Date(nowMs - 36 * 3_600_000).toISOString(),
      spacedReviewCount: 0,
      lastHumanAnchorSummary: 'Initial setup',
      entropyInputs: {
        tasksCertifiedSinceAnchor: 8,
        ghostAmendmentsSinceAnchor: 2,
        adrUpdatesSinceAnchor: 1,
        linesChangedSinceAnchor: 900,
      },
      deltaHighlights: ['CHG-001 certified'],
      lockedDecisions: ['Canonical SettlementVoucher'],
      topAttentionQuestion: 'Approve release?',
      nowMs,
    });
    assert.equal(coldCapsule.tier, 'deep_reanchor');
    assert.equal(coldCapsule.lockedDecisions.length, 1);

    const store = new ForgeStore(':memory:');
    try {
      const hub = store.createHub({
        name: 'Core Hub',
        rootPath: '/tmp/hub',
        description: 'Test hub',
        permissionTier: 'turbo',
      });
      const sess = store.startSession({
        hubId: hub.id,
        adapterId: 'native-api',
        model: 'deepseek-reasoner',
        role: 'worker',
      });
      store.appendTranscriptMessage({
        sessionId: sess.id,
        role: 'assistant',
        content: 'Resolved idempotent SettlementVoucher deadlock in ledger.',
      });
      const hits = store.searchEvidenceFts('SettlementVoucher', hub.id);
      assert.equal(hits.length, 1);

      const m1 = store.recordSemanticMemory({
        hubId: hub.id,
        kind: 'adr',
        title: 'Ledger v1',
        summary: 'Single-node lock',
      });
      const m2 = store.recordSemanticMemory({
        hubId: hub.id,
        kind: 'adr',
        title: 'Ledger v2',
        summary: 'Optimistic versioned SettlementVoucher lock',
        supersedesMemoryId: m1.id,
      });
      const active = store.listSemanticMemories({hubId: hub.id});
      const all = store.listSemanticMemories({
        hubId: hub.id,
        includeSuperseded: true,
      });
      assert.equal(active.length, 1);
      assert.equal(active[0]?.id, m2.id);
      assert.equal(all.length, 2);
      assert.ok(all.find(x => x.id === m1.id)?.validUntil !== null);

      const attn = store.raiseAttention({
        hubId: hub.id,
        kind: 'gate_approval',
        question: 'Approve G2?',
        contextSnippet: 'P1 ready',
        options: ['Approve'],
      });
      const ranked = rankAttentionQueue(
        [attn],
        new Map([[hub.id, coldCapsule.retentionScore]]),
      );
      assert.equal(ranked.length, 1);
    } finally {
      store.close();
    }
  });

  it('enforces same-wave fileScope mutual exclusion and generates multi-language Wave 0/1/2 plans', () => {
    const baseSpec: SpecIRContract = {
      specId: 'spec-multilang-1',
      term: 1,
      status: 'committed',
      goals: ['Build multi-language service'],
      nonGoals: ['No unsafe config bypass'],
      kanoSummary: [],
      ubiquitousTerms: ['VaultStream', 'GraphRenderer'],
      modules: [
        {
          moduleId: 'mod-1',
          boardNodeId: 'n-1',
          title: 'Crypto Stream Core',
          ownerPrincipalIds: ['engineer'],
          boundaryPseudocode: 'encryptStream() -> void',
          allowedPaths: ['internal/crypto/**'],
          verificationChecks: ['CGO_ENABLED=0 go test ./...'],
        },
        {
          moduleId: 'mod-2',
          boardNodeId: 'n-2',
          title: 'Canvas UI Viewer',
          ownerPrincipalIds: ['designer'],
          boundaryPseudocode: 'renderCanvas() -> JSX',
          allowedPaths: ['frontend/src/features/canvas/**'],
          verificationChecks: ['npm test'],
        },
      ],
      settledDecisions: [],
      openPins: [],
      uiStateTransitions: [
        {
          viewName: 'Canvas',
          state: 'ready',
          trigger: 'data loaded',
          expectedBehavior: 'render nodes cleanly',
        },
      ],
      revision: 1,
    };

    assert.equal(detectRepoStack(null, baseSpec), 'go-react-fullstack');
    const goOnlySpec: SpecIRContract = {
      ...baseSpec,
      modules: [baseSpec.modules[0]!],
      uiStateTransitions: undefined,
    };
    assert.equal(detectRepoStack(null, goOnlySpec), 'go');

    const pySpec: SpecIRContract = {
      ...baseSpec,
      modules: [
        {
          ...baseSpec.modules[0]!,
          allowedPaths: ['src/worker/runner.py'],
        },
      ],
      uiStateTransitions: undefined,
    };
    assert.equal(detectRepoStack(null, pySpec), 'python');

    const nowIso = new Date().toISOString();
    const kernels = [
      {
        kernelId: 'claude-code' as const,
        displayName: 'Claude Code',
        command: 'claude',
        installed: true,
        version: '1.0.0',
        binaryPath: null,
        defaultRoles: ['architect', 'reviewer'] as const,
        status: 'ready' as const,
        lastCheckedAt: nowIso,
      },
      {
        kernelId: 'codex' as const,
        displayName: 'Codex',
        command: 'codex',
        installed: true,
        version: '1.0.0',
        binaryPath: null,
        defaultRoles: ['coder'] as const,
        status: 'ready' as const,
        lastCheckedAt: nowIso,
      },
      {
        kernelId: 'gemini-cli' as const,
        displayName: 'Gemini CLI',
        command: 'gemini',
        installed: true,
        version: '1.0.0',
        binaryPath: null,
        defaultRoles: ['tester'] as const,
        status: 'ready' as const,
        lastCheckedAt: nowIso,
      },
    ];

    const goTasks = decomposeSpecToTasks({
      planId: 'plan-go',
      specIR: goOnlySpec,
      availableKernels: kernels,
    });
    const wave0Go = goTasks.find(t => t.waveIndex === 0)!;
    assert.ok(wave0Go.fileScope.includes('internal/contracts/contracts.go'));
    assert.ok(wave0Go.acceptanceChecks.some(c => c.includes('go build')));

    const fullstackTasks = decomposeSpecToTasks({
      planId: 'plan-fs',
      specIR: baseSpec,
      availableKernels: kernels,
    });
    const wave0Fs = fullstackTasks.find(t => t.waveIndex === 0)!;
    assert.ok(
      wave0Fs.fileScope.includes('frontend/src/styles/design-tokens.css'),
    );

    const overlapValidation = validateTaskGraph([
      {
        ...wave0Go,
        id: 't1',
        waveIndex: 1,
        dependsOn: [],
        fileScope: ['src/shared/auth.ts'],
      },
      {
        ...wave0Go,
        id: 't2',
        waveIndex: 1,
        dependsOn: [],
        fileScope: ['src/shared/**'],
      },
    ]);
    assert.equal(overlapValidation.valid, false);
    assert.ok(
      overlapValidation.errors.some(e => e.includes('fileScope overlap')),
    );
  });

  it('blocks suppression directives, protected config edits, hollow tests, and circular imports via static-gates', () => {
    const tsIg = '@' + 'ts-ignore';
    const asAny = 'const x = (val ' + 'as any).foo;';
    const esDis = '// eslint-' + 'disable-next-line';
    const goNoLint = 'x := 1 // ' + 'nolint';
    const pyNoqa = 'x = 1 # ' + 'noqa';

    const dirtyPatch = [
      'diff --git a/src/app.ts b/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,2 +1,6 @@',
      `+// ${tsIg}`,
      `+${asAny}`,
      `+${esDis}`,
      'diff --git a/pkg/main.go b/pkg/main.go',
      '+++ b/pkg/main.go',
      '@@ -1,1 +1,2 @@',
      `+${goNoLint}`,
      'diff --git a/app/mod.py b/app/mod.py',
      '+++ b/app/mod.py',
      '@@ -1,1 +1,2 @@',
      `+${pyNoqa}`,
    ].join('\n');

    const supRes = detectSuppressionDirectivesInDiff(dirtyPatch);
    assert.equal(supRes.blocked, true);
    assert.equal(supRes.findings.length, 5);

    const cleanPatch = [
      'diff --git a/src/app.ts b/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,1 +1,2 @@',
      '+export const version = 2;',
    ].join('\n');
    assert.equal(detectSuppressionDirectivesInDiff(cleanPatch).blocked, false);

    const cfgPatch = [
      'diff --git a/tsconfig.json b/tsconfig.json',
      '+++ b/tsconfig.json',
      '@@ -1,2 +1,2 @@',
      '-"strict": true',
      '+"strict": false',
    ].join('\n');
    assert.equal(detectProtectedConfigEdits(cfgPatch, 'worker').blocked, true);
    assert.equal(
      detectProtectedConfigEdits(cfgPatch, 'infra_steward').blocked,
      false,
    );

    const hollowTests = [
      'diff --git a/tests/app.test.ts b/tests/app.test.ts',
      '+++ b/tests/app.test.ts',
      '@@ -1,1 +1,6 @@',
      '+it("works", () => { console.log(1); });',
      '+it("still works", () => { expect(1).toBe(1); });',
    ].join('\n');
    assert.equal(analyzeTestQualityInDiff(hollowTests).passed, false);

    const solidTests = [
      'diff --git a/tests/app.test.ts b/tests/app.test.ts',
      '+++ b/tests/app.test.ts',
      '@@ -1,1 +1,6 @@',
      '+it("accepts valid input", () => { assert.equal(parse("ok"), 1); });',
      '+it("rejects malformed input", () => { assert.throws(() => parse("bad"), /invalid/); });',
    ].join('\n');
    assert.equal(analyzeTestQualityInDiff(solidTests).passed, true);

    const tmpWs = mkdtempSync(join(tmpdir(), 'harnessless-cycle-'));
    try {
      mkdirSync(join(tmpWs, 'src'), {recursive: true});
      writeFileSync(
        join(tmpWs, 'src', 'a.ts'),
        "import {b} from '../../verify/b.ts';\nexport const a = b + 1;\n",
      );
      writeFileSync(
        join(tmpWs, 'src', 'b.ts'),
        "import {a} from '../../verify/a.ts';\nexport const b = a + 1;\n",
      );
      const cyclic = detectImportCycles(tmpWs);
      assert.equal(cyclic.hasCycles, true);
      assert.ok(
        cyclic.cycles.some(c => c.includes('a.ts') && c.includes('b.ts')),
      );

      // Type-only back edge must not trigger runtime cycle
      writeFileSync(
        join(tmpWs, 'src', 'b.ts'),
        "import type {Foo} from '../../verify/a.ts';\nexport const b = 2;\n",
      );
      const acyclic = detectImportCycles(tmpWs);
      assert.equal(acyclic.hasCycles, false);
    } finally {
      rmSync(tmpWs, {recursive: true, force: true});
    }
  });

  it('prunes rolled-back observations and recent facts while preserving constitutional and pre-checkpoint beliefs', async () => {
    const store = new ForgeStore(':memory:');
    try {
      const hub = store.createHub({
        name: 'Prune Hub',
        rootPath: '/tmp/prune-hub',
        description: 'Prune test hub',
        permissionTier: 'turbo',
      });
      const hindsight = new HindsightEngine(store);

      store.memory.upsertObservation({
        id: 'mobs-pre-cp',
        hubId: hub.id,
        executionMode: 'live',
        subjectKey: 'arch.baseline',
        title: 'Pre-checkpoint baseline',
        statement: 'Baseline belief recorded before checkpoint.',
        ftsTokens: 'arch baseline checkpoint',
        beliefStatus: 'active',
        authorityTier: 'L1_observed',
        history: [],
        supportingFactIds: [],
        contradictingFactIds: [],
        entityIds: [],
        pathAnchors: ['src/core.ts'],
        stabilityHours: 24,
      });

      await new Promise(resolve => setTimeout(resolve, 25));
      const checkpointIso = new Date().toISOString();
      await new Promise(resolve => setTimeout(resolve, 25));

      store.memory.upsertObservation({
        id: 'mobs-post-cp',
        hubId: hub.id,
        executionMode: 'live',
        subjectKey: 'impl.flawed',
        title: 'Flawed post-checkpoint attempt',
        statement: 'Assumed unsafe global cache after checkpoint.',
        ftsTokens: 'impl flawed unsafe cache',
        beliefStatus: 'active',
        authorityTier: 'L1_observed',
        history: [],
        supportingFactIds: [],
        contradictingFactIds: [],
        entityIds: [],
        pathAnchors: ['src/cache.ts'],
        stabilityHours: 4,
      });

      store.memory.upsertObservation({
        id: 'mobs-const',
        hubId: hub.id,
        executionMode: 'live',
        subjectKey: 'constitution.rule',
        title: 'Constitutional invariant',
        statement: 'Never disable strict TypeScript.',
        ftsTokens: 'constitution invariant strict typescript',
        beliefStatus: 'active',
        authorityTier: 'L3_locked',
        history: [],
        supportingFactIds: [],
        contradictingFactIds: [],
        entityIds: [],
        pathAnchors: ['tsconfig.json'],
        stabilityHours: 999,
      });

      hindsight.retain({
        hubId: hub.id,
        executionMode: 'live',
        sourceType: 'manual_note',
        authorityTier: 'L1_observed',
        rawText: 'Temporary post-checkpoint fact about failed cache rollout.',
        occurredAt: new Date().toISOString(),
        structuredFacts: [
          {
            kind: 'experience',
            subjectKey: 'cache.rollout',
            claim: 'Failed cache rollout after checkpoint',
            confidence: 0.7,
          },
        ],
      });

      const pruned = hindsight.pruneRolledBackObservations({
        hubId: hub.id,
        executionMode: 'live',
        afterIso: checkpointIso,
        reason: 'Phase-barrier rewind test',
      });
      assert.equal(pruned.retiredObservations, 1);
      assert.ok(pruned.invalidatedFacts >= 1);

      const allObs = store.memory.listObservations(hub.id, 'live', true);
      assert.equal(
        allObs.find(o => o.id === 'mobs-pre-cp')?.beliefStatus,
        'active',
      );
      assert.equal(
        allObs.find(o => o.id === 'mobs-post-cp')?.beliefStatus,
        'retired',
      );
      assert.equal(
        allObs.find(o => o.id === 'mobs-const')?.beliefStatus,
        'active',
      );
    } finally {
      store.close();
    }
  });
});
