import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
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
import type {
  DecomposedTaskNode,
  V4SessionDetail,
} from '../src/shared/v4-types.ts';
import {BOT_INBOX_SESSION_ID} from '../src/shared/bot-chat.ts';
import type {DashboardMetricsSnapshot} from '../src/shared/workspace-suite-types.ts';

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
      source: 'demo',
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
      source: 'demo',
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
      source: 'demo',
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
      assert.equal(overviewAfter.body.stats24h.rollbacks, 0);
      assert.equal(overviewAfter.body.stats24h.checkpointsPassed, 0);
      assert.equal(overviewAfter.body.stats24h.totalNeedsYou, 0);
      assert.ok(
        overviewAfter.body.workflows.every(
          workflow => workflow.source === 'demo',
        ),
      );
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

  it('projects trustworthy checkpoints through HTTP, aggregates only project evidence, and preserves manual and legacy actions across SQLite restart', async () => {
    process.env.FORGEOPS_OFFLINE_DETERMINISTIC = '1';
    const dir = mkdtempSync(join(tmpdir(), 'forge-checkpoint-truth-'));
    let runtime = new ForgeRuntime({dataDir: dir, seedDemoOnEmpty: false});
    const http = <T>(method: string, path: string, body?: unknown) =>
      apiJson<T>(
        runtime.httpServer.apiBaseUrl,
        runtime.httpServer.sessionToken,
        method,
        path,
        body,
      );
    const overview = () =>
      http<SuperAgentOverviewPayload>('GET', '/api/v4/superagent/overview');
    const dashboard = async () => {
      const response = await http<{metrics: DashboardMetricsSnapshot}>(
        'GET',
        '/api/v4/dashboard/metrics',
      );
      assert.equal(response.status, 200);
      return response.body.metrics;
    };
    const rows = () =>
      runtime.store.db.prepare('SELECT count(*) n FROM v4_twin_graphs').get()
        ?.n;
    const newProject = async (title: string) => {
      const response = await http<V4SessionDetail>(
        'POST',
        '/api/v4/new-project',
        {
          requestId: randomUUID(),
          title,
        },
      );
      assert.equal(response.status, 201);
      assert.equal(response.body.activePlan, null);
      return response.body.session;
    };
    try {
      await runtime.start();
      const fresh = await newProject('Unplanned project');
      const legacy = await newProject('Previously opened project');
      const bot = await http<V4SessionDetail>('POST', '/api/v4/bot/inbox', {});
      assert.equal(bot.body.session.id, BOT_INBOX_SESSION_ID);
      const path = (id: string) => `/api/v4/sessions/${id}/twin-graph`;
      const graph = async (id: string) => {
        const response = await http<{graph: TwinWorkflowGraph}>(
          'GET',
          path(id),
        );
        assert.equal(response.status, 200);
        return response.body.graph;
      };
      for (const id of [fresh.id, BOT_INBOX_SESSION_ID]) {
        const empty = await graph(id);
        assert.deepEqual(empty.nodes, []);
        assert.equal(empty.passedCheckpoints, 0);
        assert.equal(empty.totalCheckpoints, 0);
        assert.equal(empty.executor.status, 'idle');
        assert.equal(empty.executor.contextBudgetPct, 0);
        assert.equal(empty.executor.compactionCount, 0);
        assert.equal(
          (await http('POST', path(id) + '/advance', {})).status,
          409,
        );
      }
      assert.equal((await overview()).body.workflows.length, 2);
      assert.equal((await overview()).body.stats24h.healthyExecutors, 0);
      assert.equal(
        (
          await http<{items: readonly {sessionId: string}[]}>(
            'GET',
            '/api/v4/catchup',
          )
        ).body.items.length,
        2,
      );
      assert.equal((await dashboard()).checkpointsTotal, 0);
      assert.equal(rows(), 0);

      const oldTemplate = buildSingleExecutorTwinGraph({
        sessionId: legacy.id,
        title: legacy.title,
        source: 'demo',
        nowIso: '2026-01-01T00:00:00.000Z',
      });
      const oldConfirmed = advanceTwinCheckpoint(oldTemplate, {
        note: 'Operator verified a checkpoint manually.',
        nowIso: '2026-01-01T01:00:00.000Z',
      });
      const oldTarget = oldConfirmed.nodes.find(node => node.code === 'CP-1');
      assert.ok(oldTarget);
      const oldRollback = rollbackTwinCheckpoint(
        oldConfirmed,
        oldTarget.id,
        'Historical user rollback',
        '2026-01-01T02:00:00.000Z',
      );
      const legacyJson = JSON.stringify({...oldRollback, source: undefined});
      runtime.store.db
        .prepare(
          'INSERT INTO v4_twin_graphs (session_id, graph_json, updated_at) VALUES (?, ?, ?)',
        )
        .run(legacy.id, legacyJson, oldRollback.updatedAt);
      const legacyBefore = await graph(legacy.id);
      assert.equal(legacyBefore.source, 'project');
      assert.equal(legacyBefore.passedCheckpoints, 0);
      assert.deepEqual(
        legacyBefore.rollbackHistory,
        oldRollback.rollbackHistory,
      );
      assert.ok(
        legacyBefore.nodes.some(
          node =>
            node.status === 'ghost' &&
            node.contextDigest === 'Operator verified a checkpoint manually.',
        ),
      );
      assert.ok(!legacyBefore.nodes.some(node => node.code === 'CP-0'));
      assert.equal((await dashboard()).checkpointsPassed, 0);
      assert.equal(rows(), 1);
      assert.equal(
        runtime.store.db
          .prepare('SELECT graph_json FROM v4_twin_graphs WHERE session_id = ?')
          .get(legacy.id)?.graph_json,
        legacyJson,
      );

      const repoGit = (...args: string[]) =>
        execFileSync('git', args, {
          cwd: fresh.workspacePath,
          encoding: 'utf8',
          windowsHide: true,
        }).trim();
      const commit = repoGit('rev-parse', 'HEAD');
      const tree = repoGit('rev-parse', 'HEAD^{tree}');
      const task: DecomposedTaskNode = {
        id: 'fixture-task',
        planId: 'fixture-plan',
        title: 'Verify the empty repository',
        description: 'Check the actual worktree baseline.',
        role: 'tester',
        assignedKernel: 'codex',
        dependsOn: [],
        fileScope: [],
        acceptanceChecks: ['git status --porcelain'],
        status: 'completed',
        waveIndex: 0,
        worktreeBranch: null,
        worktreePath: null,
        checkpointId: commit,
        beforeTreeSha: tree,
        afterTreeSha: tree,
        executionKind: 'live',
        outputSummary: 'Verified the empty worktree baseline.',
        diffStats: {added: 0, removed: 0, filesChanged: 0},
      };
      const planned = {
        id: task.planId,
        sessionId: fresh.id,
        specRevision: 1,
        tasks: [task],
        status: 'running' as const,
      };
      runtime.store.v4.saveTaskPlan(planned);
      assert.equal(
        (await graph(fresh.id)).passedCheckpoints,
        0,
        'A bare completed flag does not verify a checkpoint',
      );
      assert.equal((await graph(fresh.id)).executor.contextBudgetPct, 0);
      assert.equal(rows(), 1);
      assert.equal(repoGit('status', '--porcelain'), '');
      runtime.store.v4.recordTurnDiffSnapshot({
        sessionId: fresh.id,
        taskId: task.id,
        kernelId: 'codex',
        beforeTreeSha: tree,
        afterTreeSha: tree,
        files: [],
      });
      const executed = await graph(fresh.id);
      assert.equal(executed.passedCheckpoints, 1);
      assert.equal(
        executed.nodes.find(node => node.taskId === task.id)?.confirmedBy,
        'execution',
      );
      const gate = executed.nodes.find(node => node.kind === 'gate');
      assert.ok(gate);
      assert.equal(gate.status, 'pending');
      runtime.store.v4.saveTaskPlan({
        ...planned,
        status: 'completed',
        verifiedCandidate: {
          repositoryRoot: fresh.workspacePath,
          baseCommit: commit,
          baseRef: null,
          commit,
          kind: 'live',
          verifyCommand: 'git status --porcelain',
        },
      });
      assert.equal(
        (await graph(fresh.id)).nodes.find(node => node.id === gate.id)
          ?.confirmedBy,
        'execution',
      );
      runtime.store.v4.saveTaskPlan(planned);
      const manual = await http<{graph: TwinWorkflowGraph}>(
        'POST',
        path(fresh.id) + '/advance',
        {
          note: 'Operator witnessed the repository check.',
        },
      );
      assert.equal(manual.status, 200);
      assert.equal(
        manual.body.graph.nodes.find(node => node.id === gate.id)?.confirmedBy,
        'human',
      );
      assert.equal((await dashboard()).checkpointsPassed, 1);
      const phase = executed.nodes.find(node => node.kind === 'phase');
      assert.ok(phase);
      assert.equal(
        (
          await http('POST', path(fresh.id) + '/toggle-phase', {
            phaseId: phase.id,
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await http('POST', path(fresh.id) + '/advance', {
            note: 'Milestone confirmed',
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await http('POST', path(fresh.id) + '/rollback', {
            targetNodeId: gate.id,
            reason: 'Checkpoint drill',
          })
        ).status,
        200,
      );
      assert.equal((await graph(fresh.id)).passedCheckpoints, 2);
      assert.equal(rows(), 2);

      await runtime.stop();
      runtime = new ForgeRuntime({dataDir: dir, seedDemoOnEmpty: false});
      await runtime.start();
      const restored = await graph(fresh.id);
      assert.equal(
        restored.nodes.find(node => node.id === phase.id)?.collapsed,
        true,
      );
      assert.equal(
        restored.nodes.find(node => node.id === gate.id)?.confirmedBy,
        'human',
      );
      assert.ok(
        restored.nodes.some(
          node =>
            node.status === 'ghost' &&
            node.contextDigest === 'Milestone confirmed',
        ),
      );
      assert.equal(restored.rollbackHistory[0]?.reason, 'Checkpoint drill');
      assert.equal(
        (await graph(legacy.id)).rollbackHistory[0]?.reason,
        'Historical user rollback',
      );
      assert.equal((await overview()).body.stats24h.checkpointsPassed, 2);
      assert.equal((await dashboard()).checkpointsPassed, 1);
      assert.equal(rows(), 2);
    } finally {
      await runtime.stop();
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  });
});
