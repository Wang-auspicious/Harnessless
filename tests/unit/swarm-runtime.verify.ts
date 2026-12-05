import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {
  SwarmRuntime,
  fileScopesOverlap,
} from '../../src/main/bots/swarm-runtime.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {
  SwarmSnapshot,
  SwarmThreadRecord,
} from '../../src/shared/swarm-types.ts';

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

describe('Modified AG2 Actor-Swarm Runtime & 3-Scope Versioned Blackboard', () => {
  it('fans out 3 parallel threads with Morandi tints, keeps traces inside thread replies, records CollabBus handoffs, and durably resumes awaiting_human across restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harnessless-swarm-verify-'));
    const runtime = new ForgeRuntime({dataDir: dir, seedDemoOnEmpty: false});
    await runtime.start();
    try {
      const baseUrl = runtime.httpServer.apiBaseUrl;
      const token = runtime.httpServer.sessionToken;
      const onboarded = await runtime.master.onboardFolder({
        folderPath: dir,
        title: 'Swarm Runtime Verification Task',
        mode: 'team',
        executionMode: 'auto',
        language: 'en',
      });
      const sessionId = onboarded.session.id;

      // 1. Write lossless Decision Ledger via HTTP API
      const bbRes = await apiJson<{readonly entry: {readonly version: number}}>(
        baseUrl,
        token,
        'POST',
        `/api/v4/sessions/${encodeURIComponent(sessionId)}/swarm/blackboard`,
        {
          scope: 'decision_ledger',
          key: 'auth.fail_closed',
          value: 'All risk gates fail closed on timeout.',
          updatedBy: 'human',
        },
      );
      assert.equal(bbRes.status, 200);
      assert.equal(bbRes.body.entry.version, 1);

      // 2. Dispatch 3 parallel Thread Swarms via HTTP API
      const dispatchRes = await apiJson<{
        readonly threads: readonly SwarmThreadRecord[];
        readonly snapshot: SwarmSnapshot;
      }>(
        baseUrl,
        token,
        'POST',
        `/api/v4/sessions/${encodeURIComponent(sessionId)}/swarm/dispatch`,
        {
          language: 'en',
          threads: [
            {
              title: 'Risk Rule Engine',
              goal: 'Evaluate order amount rules',
              phaseId: 'architecture',
              fileScope: ['src/risk/**'],
            },
            {
              title: 'Approval State Machine',
              goal: 'Lock dual-person signoff transitions',
              phaseId: 'implementation',
              fileScope: ['src/approval/**'],
              requiresHumanGate: true,
              humanGatePrompt:
                'Confirm fail-closed reject on approval timeout?',
            },
            {
              title: 'Boundary Test Matrix',
              goal: 'Verify negative & concurrency cases',
              phaseId: 'review',
              fileScope: ['verify/risk/**'],
            },
          ],
        },
      );
      assert.equal(dispatchRes.status, 200);
      const {threads} = dispatchRes.body;
      assert.equal(threads.length, 3);
      assert.deepEqual(
        threads.map(t => t.colorToken),
        ['sage', 'mist', 'sand'],
      );
      assert.equal(threads[0]!.status, 'done');
      assert.equal(threads[1]!.status, 'awaiting_human');
      assert.equal(threads[2]!.status, 'done');

      // Main feed has ONLY clean root posts per thread (zero tool_trace leaking into main stream)
      const allPosts = runtime.master.collab.listPosts(sessionId);
      const swarmRoots = allPosts.filter(
        p =>
          p.parentPostId === null &&
          p.attachments.some(a => a.kind === 'swarm_thread'),
      );
      assert.equal(swarmRoots.length, 3);
      for (const root of swarmRoots) {
        assert.equal(
          root.attachments.some(a => a.kind === 'tool_trace'),
          false,
          'Main conversation root post must NOT leak raw tool_trace clutter',
        );
      }

      // Thread replies hold the actual subagent execution turns & tool traces
      const t0Replies = allPosts.filter(
        p => p.parentPostId === threads[0]!.rootPostId,
      );
      assert.equal(
        t0Replies.length,
        3,
        'Completed thread must contain Architect + Builder + Reviewer replies inside drawer',
      );
      assert.equal(
        t0Replies.some(r => r.attachments.some(a => a.kind === 'tool_trace')),
        true,
      );

      // CollabBus recorded real handoffs
      const busMsgs = runtime.collabBus.listByMission(sessionId);
      assert.ok(
        busMsgs.length >= 5,
        `Expected >= 5 CollabBus handoffs, got ${busMsgs.length}`,
      );

      // Durable resume via fresh SwarmRuntime instance (simulating process restart)
      const freshSwarm = new SwarmRuntime({
        store: runtime.store,
        gateway: runtime.master.gateway,
        collab: runtime.master.collab,
        publish: () => {},
      });
      const resumed = await freshSwarm.resumeThread({
        threadId: threads[1]!.threadId,
        decision: 'approve',
        note: 'Confirmed fail-closed with audit record',
        isEn: true,
      });
      assert.equal(resumed.status, 'done');
      assert.equal(resumed.pendingApprovalId, null);

      const snapRes = await apiJson<SwarmSnapshot>(
        baseUrl,
        token,
        'GET',
        `/api/v4/sessions/${encodeURIComponent(sessionId)}/swarm`,
      );
      assert.equal(snapRes.status, 200);
      assert.ok(
        snapRes.body.blackboard.some(
          d =>
            d.scope === 'decision_ledger' &&
            d.key === `gate.${threads[1]!.threadId}`,
        ),
        'Approved gate must lock into Decision Ledger',
      );
    } finally {
      await runtime.stop();
      try {
        rmSync(dir, {recursive: true, force: true});
      } catch {
        /* ignore windows handle delay */
      }
    }
  });

  it('enforces optimistic concurrency on Blackboard writes and rejects overlapping FileScopeLeases', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harnessless-swarm-lock-'));
    const runtime = new ForgeRuntime({dataDir: dir, seedDemoOnEmpty: false});
    await runtime.start();
    try {
      const onboarded = await runtime.master.onboardFolder({
        folderPath: dir,
        title: 'Swarm Lock Verification Task',
        mode: 'team',
        executionMode: 'auto',
        language: 'en',
      });
      const sessionId = onboarded.session.id;
      const swarm = runtime.master.swarm;

      const v1 = swarm.writeBlackboard({
        sessionId,
        scope: 'module_contract',
        key: 'api.order_schema',
        value: 'v1: { orderId: string, amountCents: number }',
        updatedBy: 'agent-architect',
        expectedVersion: 0,
      });
      assert.equal(v1.version, 1);

      const v2 = swarm.writeBlackboard({
        sessionId,
        scope: 'module_contract',
        key: 'api.order_schema',
        value: 'v2: { orderId: string, amountCents: number, currency: string }',
        updatedBy: 'agent-architect',
        expectedVersion: 1,
      });
      assert.equal(v2.version, 2);

      // Stale concurrent write with expectedVersion=1 must throw STALE_EPOCH
      assert.throws(
        () =>
          swarm.writeBlackboard({
            sessionId,
            scope: 'module_contract',
            key: 'api.order_schema',
            value: 'stale overwrite',
            updatedBy: 'agent-engineer',
            expectedVersion: 1,
          }),
        (err: unknown) =>
          err instanceof Error &&
          'code' in err &&
          (err as {code: string}).code === 'STALE_EPOCH',
      );

      // Overlapping FileScope in batch must be rejected before dispatch
      assert.ok(fileScopesOverlap(['src/risk/**'], ['src/risk/rules.ts']));
      await assert.rejects(
        () =>
          swarm.dispatchParallelThreads(
            sessionId,
            [
              {
                title: 'Thread A',
                goal: 'Edit risk core',
                fileScope: ['src/risk/**'],
              },
              {
                title: 'Thread B',
                goal: 'Edit overlapping risk rules',
                fileScope: ['src/risk/rules.ts'],
              },
            ],
            {isEn: true},
          ),
        (err: unknown) =>
          err instanceof Error &&
          'code' in err &&
          (err as {code: string}).code === 'CONFLICT',
      );

      // Active lease held by awaiting_human thread blocks new overlapping thread
      const paused = await swarm.dispatchParallelThreads(
        sessionId,
        [
          {
            title: 'Active Lease Holder',
            goal: 'Holds src/payments/**',
            fileScope: ['src/payments/**'],
            requiresHumanGate: true,
          },
        ],
        {isEn: true},
      );
      assert.equal(paused[0]!.status, 'awaiting_human');

      await assert.rejects(
        () =>
          swarm.dispatchParallelThreads(
            sessionId,
            [
              {
                title: 'Conflicting Latecomer',
                goal: 'Tries to write src/payments/webhook.ts',
                fileScope: ['src/payments/webhook.ts'],
              },
            ],
            {isEn: true},
          ),
        (err: unknown) =>
          err instanceof Error &&
          'code' in err &&
          (err as {code: string}).code === 'CONFLICT',
      );
    } finally {
      await runtime.stop();
      try {
        rmSync(dir, {recursive: true, force: true});
      } catch {
        /* ignore windows handle delay */
      }
    }
  });
});
