import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {
  advanceTwinCheckpoint,
  buildSingleExecutorTwinGraph,
  rollbackTwinCheckpoint,
  toggleTwinPhaseCollapsed,
} from '../src/core/twin-checkpoint-engine.ts';
import {ForgeRuntime} from '../src/server/runtime.ts';
import type {
  ProactiveRuleRecord,
  SuperAgentOverviewPayload,
  TwinWorkflowGraph,
} from '../src/shared/twin-checkpoint-types.ts';

async function apiJson<T>(
  baseUrl: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{readonly status: number; readonly body: T}> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? {'Content-Type': 'application/json'} : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const parsed = (await res.json()) as T;
  return {status: res.status, body: parsed};
}

describe('Single-Executor Fine-Grained Twin Checkpoint Engine', () => {
  it('compiles fine-grained PM phases bound to ONE persistent worker with bounded context', () => {
    const graph = buildSingleExecutorTwinGraph({
      sessionId: 'sess-demo-01',
      title: 'Order Risk & Approval Gateway',
      executorKernel: 'claude-code',
      language: 'en',
      nowIso: '2026-11-29T00:00:00.000Z',
    });

    assert.equal(graph.executionModel, 'single-executor-checkpoints');
    assert.equal(graph.plannerRole, 'pm-agent');
    assert.equal(graph.executor.kernelId, 'claude-code');
    assert.ok(graph.nodes.filter(n => n.kind === 'phase').length >= 3);
    assert.ok(graph.nodes.filter(n => n.kind === 'task').length >= 6);
    assert.ok(graph.nodes.filter(n => n.kind === 'checkpoint').length >= 3);
    assert.ok(graph.activeNodeId, 'expected an active checkpoint node');
    assert.ok(
      graph.passedCheckpoints > 0 &&
        graph.passedCheckpoints < graph.totalCheckpoints,
    );
    assert.ok(
      graph.contextStabilityScore >= 70 && graph.contextStabilityScore <= 99,
    );
  });

  it('advances checkpoints sequentially and compacts single-worker context at checkpoint boundaries', () => {
    let graph = buildSingleExecutorTwinGraph({
      sessionId: 'sess-advance-01',
      title: 'Billing Reconciliation Service',
      language: 'en',
      nowIso: '2026-11-29T00:00:00.000Z',
    });

    const initialPassed = graph.passedCheckpoints;
    const initialCompactions = graph.executor.compactionCount;

    // Advance through T2.2 -> T2.3 -> G2 -> CP-2 (which resets context!)
    for (let i = 0; i < 4; i++) {
      graph = advanceTwinCheckpoint(graph, {
        note: `Step ${i + 1} verified`,
        nowIso: `2026-11-29T00:0${i + 1}:00.000Z`,
      });
    }

    assert.equal(graph.passedCheckpoints, initialPassed + 4);
    assert.ok(
      graph.executor.compactionCount > initialCompactions,
      'expected compaction reset at phase checkpoint boundary',
    );
    assert.ok(
      graph.executor.contextBudgetPct <= 25,
      `expected compacted context budget <= 25%, got ${graph.executor.contextBudgetPct}`,
    );
  });

  it('rolls back to an earlier checkpoint, preserves superseded steps as Ghost nodes, and adds Restore edge', () => {
    const graph = buildSingleExecutorTwinGraph({
      sessionId: 'sess-rollback-01',
      title: 'Auth Token Rotation',
      language: 'en',
      nowIso: '2026-11-29T00:00:00.000Z',
    });

    const cp1 = graph.nodes.find(n => n.code === 'CP-1');
    assert.ok(cp1, 'expected CP-1 checkpoint');

    const rewound = rollbackTwinCheckpoint(
      graph,
      cp1.id,
      'Detected schema drift in Phase 2 approval handler',
      '2026-11-29T01:00:00.000Z',
    );

    assert.equal(rewound.revision, 2);
    assert.equal(rewound.rollbackHistory.length, 1);
    assert.equal(rewound.rollbackHistory[0]!.targetCheckpointId, cp1.id);

    const ghostNodes = rewound.nodes.filter(n => n.status === 'ghost');
    assert.ok(
      ghostNodes.length >= 2,
      'expected superseded Phase 2 nodes preserved as Ghost trail',
    );

    const restoreNode = rewound.nodes.find(n => n.kind === 'restore');
    assert.ok(restoreNode, 'expected RestoreNode recorded in Twin Graph');
    assert.equal(restoreNode.restoreTargetId, cp1.id);
    assert.ok(
      rewound.edges.some(e => e.kind === 'rollback'),
      'expected rollback dashed edge',
    );
    assert.ok(
      rewound.executor.contextBudgetPct <= 24,
      'expected clean compacted context after checkpoint rollback',
    );

    const phase1 = rewound.nodes.find(n => n.code === 'P1')!;
    const collapsed = toggleTwinPhaseCollapsed(rewound, phase1.id);
    assert.equal(
      collapsed.nodes.find(n => n.id === phase1.id)?.collapsed,
      true,
    );
  });

  it('persists Twin Graphs, rollback Ghost revisions, Trust Ladder rules, and 3+ parallel workflows over real HTTP API', async () => {
    process.env.FORGEOPS_OFFLINE_DETERMINISTIC = '1';
    const dir = mkdtempSync(join(tmpdir(), 'harnessless-superagent-verify-'));
    const runtime = new ForgeRuntime({dataDir: dir, seedDemoOnEmpty: false});
    await runtime.start();
    try {
      const baseUrl = runtime.httpServer.apiBaseUrl;
      const token = runtime.httpServer.sessionToken;

      const seeded = await apiJson<SuperAgentOverviewPayload>(
        baseUrl,
        token,
        'POST',
        '/api/v4/superagent/seed-parallel',
        {language: 'en'},
      );
      assert.equal(seeded.status, 200);
      assert.ok(
        seeded.body.workflows.length >= 3,
        `expected >= 3 parallel workflows, got ${seeded.body.workflows.length}`,
      );
      assert.ok(
        seeded.body.needsYou.length >= 1,
        'expected at least one actionable Needs-You item across parallel workflows',
      );
      assert.ok(seeded.body.proactiveRules.length >= 4);

      const firstSessionId = seeded.body.workflows[0]!.sessionId;

      const fetched = await apiJson<{graph: TwinWorkflowGraph}>(
        baseUrl,
        token,
        'GET',
        `/api/v4/sessions/${encodeURIComponent(firstSessionId)}/twin-graph`,
      );
      assert.equal(fetched.status, 200);
      assert.equal(
        fetched.body.graph.executionModel,
        'single-executor-checkpoints',
      );
      const passedBefore = fetched.body.graph.passedCheckpoints;

      const advanced = await apiJson<{graph: TwinWorkflowGraph}>(
        baseUrl,
        token,
        'POST',
        `/api/v4/sessions/${encodeURIComponent(firstSessionId)}/twin-graph/advance`,
        {note: 'Verified API handler checkpoint'},
      );
      assert.equal(advanced.status, 200);
      assert.equal(advanced.body.graph.passedCheckpoints, passedBefore + 1);

      const cp1 = advanced.body.graph.nodes.find(n => n.code === 'CP-1')!;
      const rolled = await apiJson<{graph: TwinWorkflowGraph}>(
        baseUrl,
        token,
        'POST',
        `/api/v4/sessions/${encodeURIComponent(firstSessionId)}/twin-graph/rollback`,
        {targetNodeId: cp1.id, reason: 'Rollback integration drill'},
      );
      assert.equal(rolled.status, 200);
      assert.equal(rolled.body.graph.revision, 2);
      assert.ok(
        rolled.body.graph.nodes.some(n => n.status === 'ghost'),
        'expected Ghost nodes after HTTP rollback',
      );

      const rulePatch = await apiJson<{rules: readonly ProactiveRuleRecord[]}>(
        baseUrl,
        token,
        'PATCH',
        '/api/v4/superagent/rules/rule-pr-review',
        {trustMode: 'auto', language: 'en'},
      );
      assert.equal(rulePatch.status, 200);
      assert.equal(
        rulePatch.body.rules.find(r => r.id === 'rule-pr-review')?.trustMode,
        'auto',
      );

      const overviewAfter = await apiJson<SuperAgentOverviewPayload>(
        baseUrl,
        token,
        'GET',
        '/api/v4/superagent/overview',
      );
      assert.equal(overviewAfter.status, 200);
      assert.ok(overviewAfter.body.stats24h.rollbacks >= 1);
      assert.equal(
        overviewAfter.body.proactiveRules.find(r => r.id === 'rule-pr-review')
          ?.trustMode,
        'auto',
      );
    } finally {
      await runtime.stop();
      rmSync(dir, {recursive: true, force: true});
    }
  });
});
