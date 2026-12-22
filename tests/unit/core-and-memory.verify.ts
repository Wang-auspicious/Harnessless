/**
 * Verification Gate 1: Pure Domain Core, DDD Drift Detection, Dual Ebbinghaus
 * Cognitive Memory, and SQLite WAL + FTS5 Bi-Temporal Store Invariants.
 */

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readRecentGitCommits} from '../../src/main/git/repo-scanner.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {
  buildRehydrationCapsule,
  rankAttentionQueue,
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

describe('Core Domain & Cognitive Memory Invariants', () => {
  it('enforces fail-closed audit parsing', () => {
    const malformed = parseFailClosedAuditJson('Looks great to me! Ship it!');
    assert.equal(malformed.passed, false);
  });

  it('computes Ebbinghaus capsule tiers and bi-temporal supersession', () => {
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

    const rejectedInput = (check: string) =>
      analyzeTestQualityInDiff(
        [
          '+++ b/tests/generate.test.js',
          "+test('输入校验', () => {",
          '+  const result = generate({count: 2.5});',
          '+  ' + check,
          "+  assert.equal(result.field, 'count');",
          '+});',
        ].join('\n'),
      ).hasNegativePathCheck;
    const rejection = 'assert.equal(result.ok, false);';
    assert.equal(rejectedInput(rejection), true);
    for (const line of [
      '// ' + rejection,
      JSON.stringify(rejection),
      'assert.equal(result.ok, true);',
      'assert.equal(result.visible, false);',
      'const fixture = {ok: false}; assert.equal(fixture.ok, false);',
    ])
      assert.equal(rejectedInput(line), false);

    const browserTests = (check: string) =>
      analyzeTestQualityInDiff(
        [
          '+++ b/tests/form.spec.mjs',
          "+test('save', async () => { await expect(submit).toBeEnabled(); });",
          "+test('输入不能为空', async () => {",
          '+  await expect(form).toBeVisible();',
          '+  ' + check,
          '+});',
        ].join('\n'),
      );
    const check =
      "await expect(page.getByRole('alert')).toContainText('输入不能为空');";
    assert.equal(browserTests(check).passed, true);
    const saveFailure =
      "await expect(page.getByRole('alert')).toContainText('保存失败');";
    assert.equal(browserTests(saveFailure).passed, true);
    const before =
      "await expect(page.getByRole('heading', {name:'Step A'})).toBeVisible();";
    const after = before.replace('Step A', 'Step B');
    const confirm = "await page.getByRole('button', {name:'Next'}).click();";
    const cancel = "page.once('dialog', d => d.dismiss());";
    const accept = "page.once('dialog', async d => { await d.accept(); });";
    const clear = "await page.getByRole('button',{name:'Clear'}).click();";
    const kept = "await expect(page.locator('li')).toHaveCount(1);";
    const removed = kept.replace('Count(1)', 'Count(0)');
    const both = cancel + clear + kept + accept + clear + removed;
    assert.equal(browserTests(both).passed, true);
    for (const partial of [
      both.replace(cancel, accept),
      both.replace(kept, removed),
      both.replace(accept, ''),
      both.replace(clear, ''),
      both.replace(removed, removed.replace('li', 'other')),
      both.replace('d.dismiss()', 'other.dismiss()'),
      JSON.stringify(both),
    ])
      assert.equal(browserTests(partial).passed, false);
    const twice = 'await page.mouse.dblclick(x,y);';
    const tap = 'await page.touchscreen.tap(x,y);';
    const transition =
      "await expect(page.getByRole('status')).toHaveText('Saved');" +
      before +
      confirm +
      after;
    for (const input of [twice, tap + tap])
      assert.equal(browserTests(input + transition).passed, true);
    for (const line of [
      tap + transition,
      tap + tap.replace('x,y', 'a,b') + transition,
      twice + before + after,
      twice + before + confirm + before,
      twice + before + confirm + before.replace('name:', 'name: '),
      twice + before + confirm + after.replace('heading', 'button'),
      twice + before + confirm + after.replace('page.', 'other.'),
      twice + before + confirm + '/*' + after + '*/',
      JSON.stringify(twice + transition),
    ])
      assert.equal(browserTests(line).passed, false);
    for (const line of [
      '// ' + check,
      '// ' + saveFailure,
      "await expect(page.getByText('保存失败')).toHaveText('提交成功');",
      "await expect(alert).not.toContainText('保存失败');",
      "await expect(alert).toContainText('保存失败次数为零');",
      JSON.stringify(check),
      "await expect(page.getByText('不能为空')).toHaveText('提交成功');",
      "await expect('不能为空').toHaveText('不能为空');",
      "await expect(alert).not.toHaveText('不能为空');",
    ])
      assert.equal(browserTests(line).passed, false);

    const tmpWs = mkdtempSync(join(tmpdir(), 'harnessless-cycle-'));
    try {
      mkdirSync(join(tmpWs, 'src'), {recursive: true});
      writeFileSync(
        join(tmpWs, 'src', 'a.ts'),
        "import {b} from './b.ts';\nexport const a = b + 1;\n",
      );
      writeFileSync(
        join(tmpWs, 'src', 'b.ts'),
        "import {a} from './a.ts';\nexport const b = a + 1;\n",
      );
      const cyclic = detectImportCycles(tmpWs);
      assert.equal(cyclic.hasCycles, true);
      assert.ok(
        cyclic.cycles.some(c => c.includes('a.ts') && c.includes('b.ts')),
      );

      // Type-only back edge must not trigger runtime cycle
      writeFileSync(
        join(tmpWs, 'src', 'b.ts'),
        "import type {Foo} from './a.ts';\nexport const b = 2;\n",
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

it('history preserves commit time and the first path in a NUL-delimited log', async () => {
  const root = mkdtempSync(join(tmpdir(), 'history-'));
  try {
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-C',
          root,
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.invalid',
          ...args,
        ],
        {
          windowsHide: true,
          env: {
            ...process.env,
            GIT_AUTHOR_DATE: '2001-02-03T00:00:00Z',
            GIT_COMMITTER_DATE: '2002-03-04T00:00:00Z',
          },
        },
      );
    git('init', '--quiet');
    writeFileSync(join(root, 'a file.ts'), 'one');
    writeFileSync(join(root, '中文.ts'), 'two');
    git('add', '.');
    git('commit', '--quiet', '-m', 'sample');
    const [entry] = await readRecentGitCommits(
      new SandboxProcessRunner(),
      'sample',
      root,
    );
    assert.ok(entry);
    assert.equal(Date.parse(entry.committedAt), Date.UTC(2002, 2, 4));
    assert.deepEqual(entry?.files, ['a file.ts', '中文.ts']);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
