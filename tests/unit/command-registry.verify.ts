import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
/**
 * Verification Gate: Upstream ChangePacket tier/stage domain machine &
 * Unified Typed Command Registry with 3-tier Progressive Disclosure.
 */

import {pendingHumanCount} from '../../src/main/session/pending-human-count.ts';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {
  canTransitionStage,
  classifyChangeTier,
} from '../../src/main/core/change-packet.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {
  AgentToolBundle,
  ChangePacketRecord,
  CommandCatalogEntry,
  CommandDispatchResult,
  DecisionLedgerItem,
  PendingApprovalRecord,
} from '../../src/shared/command-types.ts';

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

it('keeps a session approval through restart and fences worker answers by version and authority', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'harnessless-approval-journal-'));
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    const session = runtime.store.v4.createSession({
      title: 'Approval journal',
      workspacePath: dataDir,
      mode: 'team',
      executionMode: 'local',
      hubId: 'hub-local',
      repoId: 'repo-local',
    });
    const channels = runtime.master.collab.listChannels(session.id);
    const source = runtime.master.collab.postAgentNotice(session.id, {
      content: 'A request in this conversation',
      channelId: channels.at(-1)?.id,
    });
    const block = runtime.master.collab.getCollabDoc(session.id).blocks[0]!;
    const worker = {id: 'qa-worker-bot', kind: 'agent'} as const;
    const person = {id: 'human', kind: 'human'} as const;
    const coordinator = {
      id: 'chief-supervisor',
      kind: 'agent',
      role: 'master',
    } as const;
    runtime.store.db
      .prepare(
        `INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at)
      VALUES(?,?,?,?,?,?,?,'running','[]',?)`,
      )
      .run(
        'worker-approval-test',
        session.id,
        'repo-local',
        worker.id,
        'Approval worker',
        'Edit docs',
        'single_worker',
        new Date().toISOString(),
      );
    let registry = runtime.master.commands.registry;
    const request = {
      sessionId: session.id,
      commandId: 'doc.block.edit',
      args: {blockId: block.id, markdown: 'Approved documentation'},
      actor: worker,
      threadId: 'worker-approval-test',
      sourcePostId: source.id,
      idempotencyKey: 'open-approval-once',
    };
    const projectRequest = {...request, threadId: undefined};
    const first = await registry.dispatch(projectRequest);
    assert.equal(first.status, 'pending_approval');
    const item = first.approval;
    assert.equal(item.sourcePostId, source.id);
    assert.equal(item.revision, 1);
    assert.equal(item.expiresAt, undefined);
    const auditPost = runtime.store.db
      .prepare('SELECT channel_id FROM v4_collab_posts WHERE id=?')
      .get(item.postId!);
    assert.equal(auditPost?.channel_id, source.channelId);
    const retry = await registry.dispatch(projectRequest);
    assert.equal(retry.status, 'pending_approval');
    assert.equal(retry.approval.approvalId, item.approvalId);
    assert.equal(pendingHumanCount(runtime.store.db), 1);
    await runtime.stop();
    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await runtime.start();
    registry = runtime.master.commands.registry;
    registry.settleWorkerApprovals(
      new Date(Date.now() + 86_400_000).toISOString(),
    );
    assert.equal(
      registry.getApproval(session.id, item.approvalId)?.status,
      'pending',
    );
    assert.equal(pendingHumanCount(runtime.store.db), 1);
    await registry.resolveApproval({
      sessionId: session.id,
      approvalId: item.approvalId,
      expectedApprovalRevision: 1,
      action: 'reject',
      actor: person,
    });
    assert.equal(pendingHumanCount(runtime.store.db), 0);
    runtime.store.db
      .prepare("UPDATE chief_threads SET status='running' WHERE id=?")
      .run(request.threadId);
    const delegated = await registry.dispatch({
      ...request,
      idempotencyKey: 'delegated-approval',
    });
    assert.equal(delegated.status, 'pending_approval');
    const answer = {
      sessionId: session.id,
      approvalId: delegated.approval.approvalId,
      expectedApprovalRevision: 1,
      action: 'approve',
    } as const;
    await assert.rejects(
      registry.resolveApproval(
        {
          ...answer,
          actor: coordinator,
          note: 'The change is scoped to a documentation block.',
        },
        request.threadId,
      ),
      /authorized coordinator/,
    );
    registry.setCoordinatorApprovals(true);
    await assert.rejects(
      registry.resolveApproval(
        {...answer, actor: coordinator},
        request.threadId,
      ),
      /with a reason/,
    );
    await assert.rejects(
      registry.resolveApproval(
        {...answer, actor: coordinator, note: 'Other worker'},
        'unrelated-worker',
      ),
      /authorized coordinator/,
    );
    const allowed = await registry.resolveApproval(
      {
        ...answer,
        actor: coordinator,
        note: 'The change is scoped to a documentation block.',
      },
      request.threadId,
    );
    assert.equal(allowed.approval.answeredBy, 'coordinator');
    assert.equal(allowed.approval.revision, 2);
    assert.equal(
      runtime.master.collab
        .getCollabDoc(session.id)
        .blocks.find(b => b.id === block.id)?.markdown,
      'Approved documentation',
    );
    await assert.rejects(
      registry.resolveApproval({...answer, action: 'reject', actor: person}),
      /moved on/,
    );
    const run = runtime.orchestration.createRun({
      sessionId: session.id,
      objective: 'Worker approval timeout',
    });
    const task = runtime.orchestration.createTask({
      runId: run.id,
      title: 'Review spec wording',
      spec: 'Request permission for a canonical doc edit.',
    });
    const {dispatch, dispatchCapability} = runtime.orchestration.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:qa-worker-bot',
      immediateStart: true,
      enqueueOutbox: false,
    });
    runtime.store.db
      .prepare('UPDATE chief_threads SET dispatch_id=? WHERE id=?')
      .run(dispatch.id, request.threadId);
    const route = `/api/v4/orchestration/runs/${run.id}/worker-approvals`;
    const payload = {
      dispatchId: dispatch.id,
      requestId: 'worker-approval-deadline',
      commandId: request.commandId,
      args: {...request.args, markdown: 'Must remain unapplied'},
    };
    const invalid = await apiJson(
      runtime.httpServer.apiBaseUrl,
      runtime.httpServer.sessionToken,
      'POST',
      route,
      {...payload, dispatchCapability: 'wrong-capability'},
    );
    assert.equal(invalid.status, 403);

    const cli = fileURLToPath(
      new URL('../../src/cli/harnessless.ts', import.meta.url),
    );
    const {stdout} = await promisify(execFile)(
      process.execPath,
      [
        '--experimental-strip-types',
        cli,
        'approval',
        'request',
        '--run',
        run.id,
        '--dispatch-id',
        dispatch.id,
        '--dispatch-capability',
        dispatchCapability,
        '--request-id',
        payload.requestId,
        '--command',
        payload.commandId,
        '--args',
        JSON.stringify(payload.args),
        '--wait',
        '--timeout-ms',
        '1000',
        '--json',
      ],
      {
        env: {
          ...process.env,
          HARNESSLESS_API_URL: runtime.httpServer.apiBaseUrl,
          HARNESSLESS_API_TOKEN: runtime.httpServer.sessionToken,
        },
        timeout: 10_000,
        windowsHide: true,
      },
    );
    const timed = (JSON.parse(stdout) as {approval: PendingApprovalRecord})
      .approval;
    assert.equal(timed.status, 'pending');
    assert.equal(timed.expiresAt, undefined);
    assert.equal(timed.revision, 1);
    registry.settleWorkerApprovals(
      new Date(Date.now() + 86_400_000).toISOString(),
    );
    assert.equal(
      registry.getApproval(session.id, timed.approvalId)?.status,
      'pending',
    );
    runtime.orchestration.failDispatch(dispatch.id, 'worker cancelled');
    registry.settleWorkerApprovals();
    assert.equal(
      registry.getApproval(session.id, timed.approvalId)?.status,
      'stale',
    );
    await assert.rejects(
      registry.resolveApproval({
        ...answer,
        approvalId: timed.approvalId,
        actor: person,
      }),
      /moved on/,
    );
    assert.equal(
      runtime.master.collab
        .getCollabDoc(session.id)
        .blocks.find(b => b.id === block.id)?.markdown,
      'Approved documentation',
    );
  } finally {
    await runtime.stop();
    rmSync(dataDir, {recursive: true, force: true});
  }
});

describe('ChangePacket State Machine & Unified Typed Command Registry', () => {
  it('classifies 10 greenfield & brownfield intents into T0..T3 and enforces legal stage transitions', () => {
    const cases = [
      // 1. Copy/flag local fix -> T0
      classifyChangeTier({
        originMode: 'brownfield',
        estimatedModulesTouched: 1,
        isCopyOrFlagOrLocalFix: true,
      }).tier,
      // 2. Single-module brownfield feature -> T1
      classifyChangeTier({
        originMode: 'brownfield',
        estimatedModulesTouched: 1,
      }).tier,
      // 3. 2-3 module brownfield enhancement -> T1
      classifyChangeTier({
        originMode: 'brownfield',
        estimatedModulesTouched: 3,
      }).tier,
      // 4. Schema migration in brownfield -> T2
      classifyChangeTier({
        originMode: 'brownfield',
        estimatedModulesTouched: 1,
        touchesSchema: true,
      }).tier,
      // 5. Public API break in brownfield -> T2
      classifyChangeTier({
        originMode: 'brownfield',
        estimatedModulesTouched: 2,
        touchesPublicApi: true,
      }).tier,
      // 6. Auth/permissions change -> T2
      classifyChangeTier({
        originMode: 'brownfield',
        estimatedModulesTouched: 1,
        touchesAuthOrPermissions: true,
      }).tier,
      // 7. Billing change -> T2
      classifyChangeTier({
        originMode: 'brownfield',
        estimatedModulesTouched: 1,
        touchesBilling: true,
      }).tier,
      // 8. Small scoped greenfield module -> T2
      classifyChangeTier({
        originMode: 'greenfield',
        estimatedModulesTouched: 2,
      }).tier,
      // 9. New product bet greenfield -> T3
      classifyChangeTier({
        originMode: 'greenfield',
        estimatedModulesTouched: 2,
        isNewProductBet: true,
      }).tier,
      // 10. Multi-module greenfield with schema -> T3
      classifyChangeTier({
        originMode: 'greenfield',
        estimatedModulesTouched: 5,
        touchesSchema: true,
      }).tier,
    ];
    assert.deepEqual(cases, [
      'T0',
      'T1',
      'T1',
      'T2',
      'T2',
      'T2',
      'T2',
      'T2',
      'T3',
      'T3',
    ]);

    // T0 legally skips framed & prd_review
    assert.equal(canTransitionStage('T0', 'intake', 'spec_frozen'), true);
    assert.equal(canTransitionStage('T0', 'intake', 'framed'), false);

    // T2 cannot skip framed -> spec_frozen directly
    assert.equal(canTransitionStage('T2', 'intake', 'spec_frozen'), false);
    assert.equal(canTransitionStage('T2', 'intake', 'framed'), true);
    assert.equal(canTransitionStage('T2', 'framed', 'prd_review'), true);
    assert.equal(canTransitionStage('T2', 'prd_review', 'spec_frozen'), true);
    // Rewind remains legal
    assert.equal(canTransitionStage('T2', 'prd_review', 'framed'), true);
  });

  it('enforces 3-tier Progressive Disclosure, human-only guards, idempotency, undo, TOCTOU approvals, atomic batches & HTTP routes', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'harnessless-cmd-reg-data-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'harnessless-cmd-reg-repo-'));
    const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});

    try {
      await runtime.start();
      const session = runtime.store.v4.createSession({
        title: 'Command Registry Verification Session',
        workspacePath: projectDir,
        mode: 'team',
        executionMode: 'local',
        hubId: 'hub-local',
        repoId: 'repo-local',
      });
      const registry = runtime.master.commands.registry;

      // Register 100 long-tail dummy catalog commands to verify constant Agent prompt footprint
      for (let i = 0; i < 100; i += 1) {
        const idx = i;
        registry.register({
          entry: {
            id: `ui.extra.noop${idx}`,
            domain: 'ui',
            summary: `Long-tail UI customization knob #${idx}`,
            keywords: ['ui', 'longtail', `knob${idx}`],
            actorScope: 'human_and_agent',
            riskTier: 'R0_VIEW_OR_READ',
            exposure: 'catalog',
            timelineProjection: 'silent',
            argSchema: {
              flag: {type: 'boolean', description: 'Flag', required: true},
            },
          },
          resolveTargetLockKey: () => `ui:noop:${idx}`,
          execute: args => ({output: {ok: Boolean(args['flag'])}}),
        });
      }

      // 1. Progressive disclosure assertions
      const pmBundle = registry.buildAgentToolBundle('pm');
      assert.ok(
        pmBundle.hotTools.length <= 8,
        `Hot tool count must stay <= 8, got ${pmBundle.hotTools.length}`,
      );
      assert.deepEqual(
        pmBundle.metaTools.map(t => t.name),
        ['command.search', 'command.dispatch'],
      );
      assert.ok(pmBundle.omittedCatalogCount >= 107);
      const hotNames = new Set(pmBundle.hotTools.map(t => t.name));
      assert.equal(hotNames.has('ui.theme.set'), false);
      assert.equal(hotNames.has('policy.risk.override'), false);

      // Search finds catalog command on demand but NEVER leaks human_only to agents
      const agentThemeMatches = registry.searchCatalog('dark theme', {
        actorKind: 'agent',
      });
      assert.ok(agentThemeMatches.some(e => e.id === 'ui.theme.set'));
      const agentPolicyMatches = registry.searchCatalog('policy override', {
        actorKind: 'agent',
      });
      assert.equal(
        agentPolicyMatches.some(e => e.id === 'policy.risk.override'),
        false,
      );
      const humanPolicyMatches = registry.searchCatalog('policy override', {
        actorKind: 'human',
      });
      assert.ok(humanPolicyMatches.some(e => e.id === 'policy.risk.override'));

      // 2. Human-only structural boundary block
      const agentOverride = await registry.dispatch({
        sessionId: session.id,
        commandId: 'policy.risk.override',
        args: {key: 'allow_force_push', value: 'true'},
        actor: {id: 'agent-pm', kind: 'agent', role: 'pm'},
      });
      assert.equal(agentOverride.status, 'rejected');
      if (agentOverride.status === 'rejected') {
        assert.equal(agentOverride.errorCode, 'FORBIDDEN_ACTOR_SCOPE');
      }

      const humanOverrideConfirmed = await registry.dispatch({
        sessionId: session.id,
        commandId: 'policy.risk.override',
        args: {key: 'max_wave_concurrency', value: '4'},
        actor: {id: 'human', kind: 'human'},
        confirmed: true,
      });
      assert.equal(humanOverrideConfirmed.status, 'executed');

      // 3. Create packet + R1 execution + idempotency replay + universal undo
      const createdRes = await registry.dispatch({
        sessionId: session.id,
        commandId: 'packet.create',
        args: {
          packetId: 'pkt-test-1',
          title: 'Add tenant rate-limit filter',
          rawIntent: 'Filter rate limits per tenant without schema migration',
          originMode: 'brownfield',
          estimatedModulesTouched: 2,
        },
        actor: {id: 'agent-pm', kind: 'agent', role: 'pm'},
      });
      assert.equal(createdRes.status, 'executed');

      const tierFirst = await registry.dispatch({
        sessionId: session.id,
        commandId: 'packet.tier.set',
        args: {packetId: 'pkt-test-1', tier: 'T2'},
        actor: {id: 'agent-pm', kind: 'agent', role: 'pm'},
        idempotencyKey: 'idem-tier-t2',
      });
      assert.equal(tierFirst.status, 'executed');
      assert.equal(
        runtime.master.commands.getPacket(session.id, 'pkt-test-1')?.tier,
        'T2',
      );

      const tierReplay = await registry.dispatch({
        sessionId: session.id,
        commandId: 'packet.tier.set',
        args: {packetId: 'pkt-test-1', tier: 'T2'},
        actor: {id: 'agent-pm', kind: 'agent', role: 'pm'},
        idempotencyKey: 'idem-tier-t2',
      });
      assert.equal(tierReplay.status, 'replayed');
      assert.equal(
        runtime.master.commands.getPacket(session.id, 'pkt-test-1')?.revision,
        2,
        'Idempotent replay must not increment revision twice',
      );

      if (tierFirst.status === 'executed') {
        const undoRes = await registry.undo({
          sessionId: session.id,
          executionId: tierFirst.executionId,
          actor: {id: 'human', kind: 'human'},
        });
        assert.equal(undoRes.status, 'executed');
        assert.equal(
          runtime.master.commands.getPacket(session.id, 'pkt-test-1')?.tier,
          'T1',
        );
      }

      // Advance T1 packet to prd_review so spec_frozen becomes next legal stage
      const advanceRes = await registry.dispatch({
        sessionId: session.id,
        commandId: 'packet.stage.advance',
        args: {packetId: 'pkt-test-1'},
        actor: {id: 'agent-pm', kind: 'agent', role: 'pm'},
      });
      assert.equal(advanceRes.status, 'executed');
      assert.equal(
        runtime.master.commands.getPacket(session.id, 'pkt-test-1')?.stage,
        'prd_review',
      );

      // 4. Open one_way_door decision blocks Agent resolution AND blocks spec.freeze
      await registry.dispatch({
        sessionId: session.id,
        commandId: 'decision.item.open',
        args: {
          decisionId: 'dec-auth-1',
          packetId: 'pkt-test-1',
          question: 'Choose tenant rate-limit key header',
          options: [
            {id: 'opt-hdr', label: 'X-Tenant-Id', tradeoff: 'Explicit header'},
            {id: 'opt-jwt', label: 'JWT Claim', tradeoff: 'Bound to token'},
          ],
          recommendedOptionId: 'opt-jwt',
          reversibility: 'one_way_door',
        },
        actor: {id: 'agent-arch', kind: 'agent', role: 'architect'},
      });

      const agentResolveIrreversible = await registry.dispatch({
        sessionId: session.id,
        commandId: 'decision.item.resolve',
        args: {decisionId: 'dec-auth-1', chosenOptionId: 'opt-jwt'},
        actor: {id: 'agent-arch', kind: 'agent', role: 'architect'},
      });
      assert.equal(agentResolveIrreversible.status, 'rejected');
      if (agentResolveIrreversible.status === 'rejected') {
        assert.equal(
          agentResolveIrreversible.errorCode,
          'FORBIDDEN_ACTOR_SCOPE',
        );
      }

      const freezeBlocked = await registry.dispatch({
        sessionId: session.id,
        commandId: 'packet.spec.freeze',
        args: {packetId: 'pkt-test-1'},
        actor: {id: 'agent-arch', kind: 'agent', role: 'architect'},
      });
      assert.equal(freezeBlocked.status, 'rejected');
      if (freezeBlocked.status === 'rejected') {
        assert.equal(freezeBlocked.errorCode, 'GATE_FAILED');
      }

      // Human resolves one_way_door decision -> Agent spec.freeze emits R2 inline approval + timeline post
      const humanDecide = await registry.dispatch({
        sessionId: session.id,
        commandId: 'decision.item.resolve',
        args: {
          decisionId: 'dec-auth-1',
          chosenOptionId: 'opt-jwt',
          rationale: 'Matches gateway identity claim',
        },
        actor: {id: 'human', kind: 'human'},
      });
      assert.equal(humanDecide.status, 'executed');

      const freezePending1 = await registry.dispatch({
        sessionId: session.id,
        commandId: 'packet.spec.freeze',
        args: {packetId: 'pkt-test-1'},
        actor: {id: 'agent-arch', kind: 'agent', role: 'architect'},
      });
      assert.equal(freezePending1.status, 'pending_approval');
      assert.ok(
        freezePending1.status === 'pending_approval' &&
          Boolean(freezePending1.approval.postId),
        'Agent R2 approval must post an inline notice in the timeline',
      );

      if (freezePending1.status === 'pending_approval') {
        // Agent cannot self-approve its own pending approval
        await assert.rejects(
          () =>
            registry.resolveApproval({
              sessionId: session.id,
              approvalId: freezePending1.approval.approvalId,
              action: 'approve',
              actor: {id: 'agent-arch', kind: 'agent'},
            }),
          /Only a human actor/,
        );

        // TOCTOU check: modify packet before human approves -> CONFLICT_STALE_APPROVAL
        await registry.dispatch({
          sessionId: session.id,
          commandId: 'packet.tier.set',
          args: {packetId: 'pkt-test-1', tier: 'T2'},
          actor: {id: 'human', kind: 'human'},
        });
        await assert.rejects(
          () =>
            registry.resolveApproval({
              sessionId: session.id,
              approvalId: freezePending1.approval.approvalId,
              action: 'approve',
              actor: {id: 'human', kind: 'human'},
            }),
          /stale/i,
        );
      }

      // Re-request freeze on latest revision (now T2 requires 'framed' -> already in 'prd_review' from T1 so legal -> spec_frozen)
      const freezePending2 = await registry.dispatch({
        sessionId: session.id,
        commandId: 'packet.spec.freeze',
        args: {packetId: 'pkt-test-1'},
        actor: {id: 'agent-arch', kind: 'agent', role: 'architect'},
      });
      assert.equal(freezePending2.status, 'pending_approval');
      if (freezePending2.status === 'pending_approval') {
        const firstAnswer = registry.resolveApproval({
          sessionId: session.id,
          approvalId: freezePending2.approval.approvalId,
          action: 'approve',
          actor: {id: 'human', kind: 'human'},
        });
        await assert.rejects(
          registry.resolveApproval({
            sessionId: session.id,
            approvalId: freezePending2.approval.approvalId,
            action: 'reject',
            actor: {id: 'other-window', kind: 'human'},
          }),
          /already/,
        );
        const resolved = await firstAnswer;
        assert.equal(resolved.approval.status, 'approved');
        assert.equal(
          runtime.master.commands.getPacket(session.id, 'pkt-test-1')?.stage,
          'spec_frozen',
        );
      }

      // 5. Atomic batch dry-run rejection & mid-batch rollback
      const dryRunFail = await registry.dispatchBatch({
        sessionId: session.id,
        actor: {id: 'agent-pm', kind: 'agent'},
        commands: [
          {commandId: 'ui.theme.set', args: {theme: 'dark'}},
          {commandId: 'policy.risk.override', args: {key: 'x', value: 'y'}},
        ],
      });
      assert.equal(dryRunFail.status, 'rejected');
      assert.equal(dryRunFail.results.length, 0);

      // Step 1 mutates theme to dark; Step 2 passes dry-run precheck and throws inside execute -> auto-rolls back Step 1!
      registry.register({
        entry: {
          id: 'system.test.failInExecute',
          domain: 'system',
          summary: 'Simulate mid-batch runtime failure after dry-run passes.',
          keywords: ['test', 'fail'],
          actorScope: 'human_and_agent',
          riskTier: 'R1_REVERSIBLE_MUTATION',
          exposure: 'catalog',
          timelineProjection: 'silent',
          argSchema: {},
        },
        resolveTargetLockKey: () => 'test:fail',
        execute: () => {
          throw new Error('SIMULATED_RUNTIME_FAILURE');
        },
      });
      await registry.dispatch({
        sessionId: session.id,
        commandId: 'ui.theme.set',
        args: {theme: 'light'},
        actor: {id: 'human', kind: 'human'},
      });
      const rollbackBatch = await registry.dispatchBatch({
        sessionId: session.id,
        actor: {id: 'agent-pm', kind: 'agent'},
        commands: [
          {commandId: 'ui.theme.set', args: {theme: 'dark'}},
          {commandId: 'system.test.failInExecute', args: {}},
        ],
      });
      assert.equal(rollbackBatch.status, 'rolled_back');
      assert.equal(rollbackBatch.rolledBackCount, 1);
      const themeRowAfterRollback = runtime.store.db
        .prepare("SELECT value_json FROM v4_settings_kv WHERE key = 'ui.theme'")
        .get() as {value_json?: string} | undefined;
      assert.equal(themeRowAfterRollback?.value_json, '"light"');

      // 6. Authenticated HTTP API round-trip
      const base = runtime.httpServer.apiBaseUrl;
      const token = runtime.httpServer.sessionToken;

      const bundleResp = await apiJson<{readonly bundle: AgentToolBundle}>(
        base,
        token,
        'GET',
        '/api/v4/commands/bundle?role=architect',
      );
      assert.equal(bundleResp.status, 200);
      assert.ok(bundleResp.body.bundle.hotTools.length <= 8);

      const catResp = await apiJson<{
        readonly entries: readonly CommandCatalogEntry[];
      }>(
        base,
        token,
        'GET',
        '/api/v4/commands/catalog?q=locale&actorKind=agent',
      );
      assert.equal(catResp.status, 200);
      assert.ok(catResp.body.entries.some(e => e.id === 'ui.locale.set'));

      const httpDispatch = await apiJson<CommandDispatchResult>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${encodeURIComponent(session.id)}/commands/dispatch`,
        {
          commandId: 'ui.locale.set',
          args: {language: 'en'},
          actor: {id: 'human', kind: 'human'},
        },
      );
      assert.equal(httpDispatch.status, 200);
      assert.equal(httpDispatch.body.status, 'executed');

      const pktsResp = await apiJson<{
        readonly packets: readonly ChangePacketRecord[];
      }>(
        base,
        token,
        'GET',
        `/api/v4/sessions/${encodeURIComponent(session.id)}/packets`,
      );
      assert.equal(pktsResp.status, 200);
      assert.equal(pktsResp.body.packets[0]?.stage, 'spec_frozen');

      const decResp = await apiJson<{
        readonly decisions: readonly DecisionLedgerItem[];
      }>(
        base,
        token,
        'GET',
        `/api/v4/sessions/${encodeURIComponent(session.id)}/decisions?packetId=pkt-test-1`,
      );
      assert.equal(decResp.status, 200);
      assert.equal(decResp.body.decisions[0]?.status, 'decided');

      const apprListResp = await apiJson<{
        readonly approvals: readonly PendingApprovalRecord[];
      }>(
        base,
        token,
        'GET',
        `/api/v4/sessions/${encodeURIComponent(session.id)}/commands/approvals`,
      );
      assert.equal(apprListResp.status, 200);
      assert.ok(apprListResp.body.approvals.length >= 2);

      // 7. Flexible team roster (human teammate + multiple custom personas sharing claude-code) & custom channels
      const humanTeammate = await apiJson<{
        readonly agent: {readonly id: string; readonly roleKey: string};
      }>(base, token, 'POST', '/api/v4/agents', {
        displayName: 'Alex (Security Lead)',
        handle: 'alex-sec',
        roleKey: 'human_teammate',
        systemPrompt: 'Human security approver.',
      });
      assert.equal(humanTeammate.status, 201);
      assert.equal(humanTeammate.body.agent.roleKey, 'human_teammate');

      const personaA = await apiJson<{
        readonly agent: {
          readonly id: string;
          readonly harnessId: string | null;
        };
      }>(base, token, 'POST', '/api/v4/agents', {
        displayName: 'API Reviewer (Claude)',
        handle: 'claude-api',
        roleKey: 'custom',
        bindingKind: 'cli_harness',
        harnessId: 'claude-code',
      });
      const personaB = await apiJson<{
        readonly agent: {
          readonly id: string;
          readonly harnessId: string | null;
        };
      }>(base, token, 'POST', '/api/v4/agents', {
        displayName: 'Migration Auditor (Claude)',
        handle: 'claude-mig',
        roleKey: 'custom',
        bindingKind: 'cli_harness',
        harnessId: 'claude-code',
      });
      assert.equal(personaA.status, 201);
      assert.equal(personaB.status, 201);
      assert.equal(personaA.body.agent.harnessId, 'claude-code');
      assert.equal(personaB.body.agent.harnessId, 'claude-code');
      assert.notEqual(personaA.body.agent.id, personaB.body.agent.id);

      const delPersona = await apiJson<{readonly ok: boolean}>(
        base,
        token,
        'DELETE',
        `/api/v4/agents/${encodeURIComponent(personaB.body.agent.id)}`,
      );
      assert.equal(delPersona.status, 200);

      const chCreated = await apiJson<{
        readonly channel: {readonly id: string; readonly slug: string};
      }>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${encodeURIComponent(session.id)}/collab/channels`,
        {title: 'Launch Checklist'},
      );
      assert.equal(chCreated.status, 201);
      assert.equal(chCreated.body.channel.slug, 'launch-checklist');
    } finally {
      await runtime.stop();
      rmSync(dataDir, {recursive: true, force: true});
      rmSync(projectDir, {recursive: true, force: true});
    }
  });
});
