import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {createServer, request as httpRequest} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {handleV4Route} from '../../src/main/daemon/v4-routes.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {chiefToolOutput} from '../../src/main/bots/chief-tool-display.ts';
import {startHostToolBridgeServer} from '../../src/main/session/host-tool-bridge-server.ts';
import {SessionJournalStore} from '../../src/main/session/session-journal-store.ts';
import {projectSessionPlan} from '../../src/main/session/session-plan-projection.ts';
import {TurnStateMachine} from '../../src/main/session/turn-state-machine.ts';
import {ForgeError} from '../../src/shared/errors.ts';
import {botHomeRoomId, botRoomSessionId} from '../../src/shared/bot-group.ts';
import {buildJournalItemKey} from '../../src/shared/session-journal-types.ts';
import type {V4SseEvent} from '../../src/shared/v4-types.ts';

function initTempGitRepo(dir: string): void {
  mkdirSync(join(dir, 'src'), {recursive: true});
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({name: 'stageb-test-repo', version: '1.0.0'}),
  );
  writeFileSync(join(dir, 'src', 'index.ts'), 'export const value = 1;\n');
  execFileSync('git', ['init', '-b', 'main'], {cwd: dir, stdio: 'ignore'});
  execFileSync('git', ['config', 'user.name', 'Test'], {
    cwd: dir,
    stdio: 'ignore',
  });
  execFileSync('git', ['config', 'user.email', 'test@local'], {
    cwd: dir,
    stdio: 'ignore',
  });
  execFileSync('git', ['add', '-A'], {cwd: dir, stdio: 'ignore'});
  execFileSync('git', ['commit', '-m', 'init'], {cwd: dir, stdio: 'ignore'});
}

it('Group A (#001,#002,#003,#008,#009,#010,#011): turn state machine & journal invariants', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stageb-group-a-'));
  const store = new ForgeStore(join(dir, 'forge.db'));
  try {
    const events: V4SseEvent[] = [];
    const journal = new SessionJournalStore(store);
    const machine = new TurnStateMachine({
      store,
      journal,
      publish: ev => events.push(ev),
    });

    // #001: interruptSession() must interrupt turns in waiting_children (not in activeAttempts).
    const t1 = machine.startTurn({
      sessionId: 'sess-a',
      channelId: 'ch-a',
      sourcePostId: 'post-1',
      turnId: 'turn-1',
    });
    journal.upsertStreamItem({
      sessionId: 'sess-a',
      channelId: 'ch-a',
      turnId: 'turn-1',
      attemptId: 1,
      kind: 'thinking',
      itemKey: buildJournalItemKey('thinking', 'turn-1', 1),
      status: 'streaming',
      payload: {text: 'waiting for child'},
    });
    machine.markWaitingChildren('turn-1', t1.turn.attemptId, 'run-1', 1);
    assert.equal(journal.getTurn('turn-1')?.state, 'waiting_children');

    const interrupted = machine.interruptSession('sess-a', 'User stopped');
    assert.equal(interrupted.interrupted, true);
    assert.deepEqual(interrupted.turnIds, ['turn-1']);
    assert.deepEqual(interrupted.interruptedWaitingRunIds, ['run-1']);
    const afterInterrupt = journal.getTurn('turn-1');
    assert.equal(afterInterrupt?.state, 'interrupted');
    assert.equal(afterInterrupt?.waitingRunId, null);
    assert.equal(afterInterrupt?.waitingChildrenCount, 0);
    assert.ok(
      events.some(
        ev =>
          ev.type === 'session.turn.state' &&
          ev.turn.turnId === 'turn-1' &&
          ev.turn.state === 'interrupted',
      ),
    );
    assert.ok(
      events.some(
        ev =>
          ev.type === 'session.journal.entry' &&
          ev.entry.turnId === 'turn-1' &&
          ev.entry.kind === 'turn_interrupted',
      ),
    );

    // #002: reconcileInterruptedOnStartup() recovers both running & waiting_children turns and dangling items idempotently.
    machine.startTurn({
      sessionId: 'sess-crash',
      channelId: 'ch-c',
      sourcePostId: 'p-c1',
      turnId: 'turn-crash-run',
    });
    journal.upsertStreamItem({
      sessionId: 'sess-crash',
      channelId: 'ch-c',
      turnId: 'turn-crash-run',
      attemptId: 1,
      kind: 'tool_call',
      itemKey: buildJournalItemKey('tool_call', 'call-dangling'),
      status: 'running',
      payload: {tool: 'Bash'},
    });
    const tCrashWait = machine.startTurn({
      sessionId: 'sess-crash',
      channelId: 'ch-c',
      sourcePostId: 'p-c2',
      turnId: 'turn-crash-wait',
    });
    machine.markWaitingChildren(
      'turn-crash-wait',
      tCrashWait.turn.attemptId,
      'run-crash',
      2,
    );

    const freshMachine = new TurnStateMachine({store, journal});
    const firstRecovery = freshMachine.reconcileInterruptedOnStartup();
    assert.equal(firstRecovery.reconciledTurns.length, 2);
    assert.equal(journal.getTurn('turn-crash-run')?.state, 'interrupted');
    assert.equal(
      journal.getTurn('turn-crash-run')?.errorKind,
      'runtime_restarted',
    );
    assert.equal(journal.getTurn('turn-crash-wait')?.state, 'interrupted');
    assert.equal(journal.getTurn('turn-crash-wait')?.waitingRunId, null);
    const dangling = journal
      .listTimeline('sess-crash', 'ch-c')
      .find(e => e.kind === 'tool_call');
    assert.equal(dangling?.status, 'interrupted');

    const secondRecovery = freshMachine.reconcileInterruptedOnStartup();
    assert.equal(secondRecovery.reconciledTurns.length, 0);
    // Recovered turn can cleanly start a new attempt without InvalidTurnTransitionError.
    const resumedAfterCrash = freshMachine.startTurn({
      sessionId: 'sess-crash',
      channelId: 'ch-c',
      sourcePostId: 'p-c1',
      turnId: 'turn-crash-run',
    });
    assert.equal(resumedAfterCrash.turn.state, 'running');
    assert.equal(resumedAfterCrash.turn.attemptId, 2);

    // #003: retryTurn rejects completed turns (409) and deduplicates rapid identical retries (<1500ms).
    const doneTurn = machine.startTurn({
      sessionId: 'sess-retry',
      channelId: 'ch-r',
      sourcePostId: 'p-r1',
      turnId: 'turn-done',
      modelLabel: 'm1',
      provider: 'pi',
    });
    machine.completeTurn('turn-done', doneTurn.turn.attemptId);
    assert.throws(
      () =>
        machine.retryTurn({
          sessionId: 'sess-retry',
          channelId: 'ch-r',
          turnId: 'turn-done',
          sourcePostId: 'p-r1',
        }),
      err => err instanceof ForgeError && err.status === 409,
    );

    const rapid = machine.retryTurn({
      sessionId: 'sess-retry',
      channelId: 'ch-r',
      turnId: 'turn-rapid',
      sourcePostId: 'p-r2',
      modelLabel: 'm1',
      provider: 'pi',
    });
    assert.equal(rapid.deduplicated, false);
    assert.equal(rapid.nextAttemptId, 1);

    const dup = machine.retryTurn({
      sessionId: 'sess-retry',
      channelId: 'ch-r',
      turnId: 'turn-rapid',
      sourcePostId: 'p-r2',
      modelLabel: 'm1',
      provider: 'pi',
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.nextAttemptId, 1);
    assert.equal(rapid.controller.signal.aborted, false);

    // Switching model overrides dedup and supersedes cleanly.
    const switched = machine.retryTurn({
      sessionId: 'sess-retry',
      channelId: 'ch-r',
      turnId: 'turn-rapid',
      sourcePostId: 'p-r2',
      modelLabel: 'm2',
      provider: 'pi',
    });
    assert.equal(switched.deduplicated, false);
    assert.equal(switched.nextAttemptId, 2);
    assert.equal(rapid.controller.signal.aborted, true);

    // #008: markAttemptSuperseded hides failed tool_call + partial thinking/assistant_text, keeps user_message.
    journal.upsertStreamItem({
      sessionId: 'sess-sup',
      channelId: 'ch-s',
      turnId: 'turn-sup',
      attemptId: 1,
      kind: 'user_message',
      itemKey: buildJournalItemKey('user_message', 'turn-sup'),
      status: 'completed',
      payload: {content: 'Fix bug'},
    });
    journal.upsertStreamItem({
      sessionId: 'sess-sup',
      channelId: 'ch-s',
      turnId: 'turn-sup',
      attemptId: 1,
      kind: 'thinking',
      itemKey: buildJournalItemKey('thinking', 'turn-sup', 1),
      status: 'completed',
      payload: {text: 'stale thought'},
    });
    journal.upsertStreamItem({
      sessionId: 'sess-sup',
      channelId: 'ch-s',
      turnId: 'turn-sup',
      attemptId: 1,
      kind: 'tool_call',
      itemKey: buildJournalItemKey('tool_call', 'failed-call-1'),
      status: 'failed',
      payload: {tool: 'Bash', ok: false, output: 'boom'},
    });
    journal.upsertStreamItem({
      sessionId: 'sess-sup',
      channelId: 'ch-s',
      turnId: 'turn-sup',
      attemptId: 1,
      kind: 'assistant_text',
      itemKey: buildJournalItemKey('assistant_text', 'turn-sup', 1),
      status: 'completed',
      payload: {text: 'partial text'},
    });
    const supCount = journal.markAttemptSuperseded('turn-sup', 1, 2);
    assert.equal(supCount, 3);
    const visibleAfterSup = journal.listTimeline('sess-sup', 'ch-s');
    assert.deepEqual(
      visibleAfterSup.map(e => e.kind),
      ['user_message'],
    );

    // #009: getLatestPlanSnapshot pushes excludeTurnId into SQL WHERE (>8 updates in excluded turn).
    journal.upsertStreamItem({
      sessionId: 'sess-plan',
      channelId: 'ch-p',
      turnId: 'turn-old',
      attemptId: 1,
      kind: 'plan_snapshot',
      itemKey: buildJournalItemKey('plan_snapshot', 'turn-old', 1),
      status: 'completed',
      payload: {items: [{id: 'old-1', content: 'Old task', status: 'pending'}]},
    });
    for (let i = 0; i < 12; i += 1) {
      journal.upsertStreamItem({
        sessionId: 'sess-plan',
        channelId: 'ch-p',
        turnId: 'turn-new',
        attemptId: 1,
        kind: 'plan_snapshot',
        itemKey: buildJournalItemKey('plan_snapshot', 'turn-new', i + 1),
        status: 'completed',
        payload: {
          items: [{id: `new-${i}`, content: `New ${i}`, status: 'in_progress'}],
        },
      });
    }
    const prevPlan = journal.getLatestPlanSnapshot('sess-plan', 'ch-p', {
      excludeTurnId: 'turn-new',
    });
    assert.equal(prevPlan?.turnId, 'turn-old');

    // #010: resolveDecisionEntry auto-fills label from optionId and is idempotent when already resolved.
    const dec = journal.upsertStreamItem({
      sessionId: 'sess-dec',
      channelId: 'ch-d',
      turnId: 'turn-d',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: buildJournalItemKey('decision_prompt', 'dec-1'),
      status: 'pending',
      payload: {
        question: 'Pick strategy',
        options: [
          {id: 'opt-fast', label: 'Fast path'},
          {id: 'opt-safe', label: 'Safe path'},
        ],
      },
    });
    const res1 = journal.resolveDecisionEntry('sess-dec', dec.entryId, {
      optionId: 'opt-safe',
    });
    assert.ok(res1);
    assert.equal(res1.alreadyResolved, false);
    assert.equal(res1.payload['chosenLabel'], 'Safe path');

    const res2 = journal.resolveDecisionEntry('sess-dec', dec.entryId, {
      optionId: 'opt-fast',
      label: 'Fast path',
    });
    assert.ok(res2);
    assert.equal(res2.alreadyResolved, true);
    assert.equal(res2.payload['chosenLabel'], 'Safe path');

    // #011: retryTurn preserves original startedAt so listTurns order never scrambles; same-ms getLatestTurn is deterministic.
    const o1 = machine.startTurn({
      sessionId: 'sess-order',
      channelId: 'ch-o',
      sourcePostId: 'p-o1',
      turnId: 'turn-o1',
    });
    const originalStartedAt = o1.turn.startedAt;
    machine.failTurn('turn-o1', 1, {
      reason: 'err',
      kind: 'transient_error',
      retryable: true,
    });
    await new Promise(r => setTimeout(r, 15));
    const o2 = machine.startTurn({
      sessionId: 'sess-order',
      channelId: 'ch-o',
      sourcePostId: 'p-o2',
      turnId: 'turn-o2',
    });
    machine.completeTurn('turn-o2', o2.turn.attemptId);
    await new Promise(r => setTimeout(r, 15));
    const retriedO1 = machine.retryTurn({
      sessionId: 'sess-order',
      channelId: 'ch-o',
      turnId: 'turn-o1',
      sourcePostId: 'p-o1',
    });
    assert.equal(retriedO1.turn.startedAt, originalStartedAt);
    assert.deepEqual(
      journal.listTurns('sess-order', 'ch-o').map(t => t.turnId),
      ['turn-o1', 'turn-o2'],
    );

    const sameTs = '2026-12-06T18:00:00.000Z';
    journal.upsertTurn({
      ...o1.turn,
      sessionId: 'sess-tie',
      channelId: 'ch-t',
      turnId: 'tie-1',
      sourcePostId: 'tie-1',
      startedAt: sameTs,
      updatedAt: sameTs,
    });
    journal.upsertTurn({
      ...o1.turn,
      sessionId: 'sess-tie',
      channelId: 'ch-t',
      turnId: 'tie-2',
      sourcePostId: 'tie-2',
      startedAt: sameTs,
      updatedAt: sameTs,
    });
    assert.equal(journal.getLatestTurn('sess-tie', 'ch-t')?.turnId, 'tie-2');
  } finally {
    store.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

it('Group B (#004,#005,#006): host tool bridge framing, atomic script write, timing-safe auth, fast close', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stageb-bridge-'));
  try {
    const received: Array<{tool: string; args: Record<string, unknown>}> = [];
    const bridge = await startHostToolBridgeServer({
      dataDir: dir,
      sessionId: 'sess-b',
      cliId: 'codex',
      tools: [
        {
          name: 'echo_tool',
          description: 'Echoes text',
          inputSchema: {
            type: 'object',
            properties: {text: {type: 'string'}},
          },
        },
      ],
      onToolCall: async (toolName, args) => {
        received.push({tool: toolName, args});
        return {echoed: args.text};
      },
    });

    // #005: second startup with same script content skips rewrite (mtime preserved, no leftover .tmp).
    const mcpPath = bridge.config.bridgeScriptPath;
    assert.ok(mcpPath, 'Expected MCP bridge script path');
    const mtimeBefore = statSync(mcpPath).mtimeMs;
    const bridge2 = await startHostToolBridgeServer({
      dataDir: dir,
      sessionId: 'sess-b2',
      cliId: 'codex',
      tools: [],
      onToolCall: async () => ({ok: true}),
    });
    const mtimeAfter = statSync(mcpPath).mtimeMs;
    assert.equal(mtimeAfter, mtimeBefore);
    const bridgeFiles = readdirSync(join(dir, 'host-bridge'));
    assert.equal(
      bridgeFiles.some(f => f.endsWith('.tmp')),
      false,
    );
    await bridge2.close();

    // #004: real MCP stdio bridge child handles Content-Type before Content-Length + UTF-8 multibyte + chunked + NDJSON.
    const child = spawn(
      process.execPath,
      [mcpPath, '--url', bridge.url, '--token', bridge.token],
      {stdio: ['pipe', 'pipe', 'pipe']},
    );
    const stdoutChunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));

    const payload1 = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {name: 'echo_tool', arguments: {text: '你好世界-多字节帧测试'}},
    });
    const frame1 = Buffer.concat([
      Buffer.from(
        `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(payload1, 'utf8')}\r\n\r\n`,
        'latin1',
      ),
      Buffer.from(payload1, 'utf8'),
    ]);
    // Split frame1 in the middle of a multi-byte UTF-8 sequence.
    const splitAt = frame1.length - 7;
    child.stdin.write(frame1.subarray(0, splitAt));
    await new Promise(r => setTimeout(r, 20));
    child.stdin.write(frame1.subarray(splitAt));

    const payload2 = JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {name: 'echo_tool', arguments: {text: 'ndjson-frame'}},
    });
    child.stdin.write(`${payload2}\n`);

    const deadline = Date.now() + 5000;
    while (received.length < 2 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 25));
    }
    child.kill();
    assert.equal(received.length, 2);
    assert.equal(received[0]?.args.text, '你好世界-多字节帧测试');
    assert.equal(received[1]?.args.text, 'ndjson-frame');

    // #006: unauthorized token rejected; keep-alive connection does not stall close().
    const badRes = await fetch(`${bridge.url}/tool-call`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-harnessless-bridge-token': 'wrong-token',
      },
      body: JSON.stringify({tool: 'echo_tool', args: {}}),
    });
    assert.equal(badRes.status, 401);

    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(
        `${bridge.url}/tool-call`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            connection: 'keep-alive',
            'x-harnessless-bridge-token': bridge.token,
          },
        },
        res => {
          res.resume();
          res.on('end', () => resolve());
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify({tool: 'echo_tool', args: {text: 'keepalive'}}));
    });

    const closeStart = Date.now();
    await bridge.close();
    const closeElapsed = Date.now() - closeStart;
    assert.ok(
      closeElapsed < 1000,
      `Expected fast bridge.close() without 5s keep-alive hang, got ${closeElapsed}ms`,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

it('Group B (#007,#010,#012,#013,#014): HTTP route hardening, decision/retry forwarding, and journal channel normalization', async t => {
  const root = mkdtempSync(join(tmpdir(), 'stageb-routes-'));
  const workspace = join(root, 'repo');
  initTempGitRepo(workspace);
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  let server: ReturnType<typeof createServer> | null = null;
  try {
    const {session} = await runtime.master.onboardFolder({
      folderPath: workspace,
      mode: 'team',
      title: 'RoutesCheck',
      language: 'en',
    });
    const primaryChannelId = runtime.master.collab.getPrimaryChannelId(
      session.id,
    );

    // Seed journal entries + plan under primaryChannelId.
    const journal = runtime.master.sessionRunner.journalStore;
    for (let i = 1; i <= 4; i += 1) {
      journal.upsertStreamItem({
        sessionId: session.id,
        channelId: primaryChannelId,
        turnId: `t-${i}`,
        attemptId: 1,
        kind: 'user_message',
        itemKey: buildJournalItemKey('user_message', `t-${i}`),
        status: 'completed',
        payload: {content: `msg ${i}`},
      });
    }
    journal.upsertStreamItem({
      sessionId: session.id,
      channelId: primaryChannelId,
      turnId: 't-4',
      attemptId: 1,
      kind: 'plan_snapshot',
      itemKey: buildJournalItemKey('plan_snapshot', 't-4', 1),
      status: 'completed',
      payload: {
        phases: [
          {
            id: 'p1',
            title: 'Phase 1',
            tasks: [{id: 'tk1', title: 'Do work', status: 'in_progress'}],
          },
        ],
      },
    });
    const decision = journal.upsertStreamItem({
      sessionId: session.id,
      channelId: primaryChannelId,
      turnId: 't-4',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: buildJournalItemKey('decision_prompt', 'dec-route-1'),
      status: 'pending',
      payload: {
        question: 'Choose runtime',
        options: [{id: 'opt-pi', label: 'Use Pi CLI'}],
      },
    });

    // Spin up minimal HTTP server directly wired to handleV4Route.
    server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const handled = await handleV4Route(req, res, url, runtime.master, {
          readJsonBody: async r => {
            const chunks: Buffer[] = [];
            for await (const chunk of r) chunks.push(chunk as Buffer);
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            return raw ? JSON.parse(raw) : {};
          },
          sendJson: (r, code, payload) => {
            const body = JSON.stringify(payload);
            r.writeHead(code, {'Content-Type': 'application/json'});
            r.end(body);
          },
        });
        if (!handled) {
          res.writeHead(404);
          res.end('{}');
        }
      } catch (err) {
        const status = err instanceof ForgeError ? err.status : 500;
        res.writeHead(status, {'Content-Type': 'application/json'});
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    });
    await new Promise<void>(resolve =>
      server!.listen(0, '127.0.0.1', () => resolve()),
    );
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // #014: channelId=main maps to primary requirements channel & limit query param is honored.
    const journalRes = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/journal?channelId=main&limit=2`,
    );
    assert.equal(journalRes.status, 200);
    const journalBody = (await journalRes.json()) as {
      channelId: string;
      entries: Array<{seq: number}>;
    };
    assert.equal(journalBody.channelId, primaryChannelId);
    assert.equal(journalBody.entries.length, 2);

    const projectedPlan = projectSessionPlan(
      runtime.master.getStore(),
      session.id,
      {channelId: 'main', journalStore: journal},
    );
    assert.equal(projectedPlan.source, 'journal_plan');
    assert.equal(projectedPlan.channelId, primaryChannelId);

    const held = journal.upsertStreamItem({
      sessionId: session.id,
      channelId: primaryChannelId,
      turnId: 't-held',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: 'lost-ack',
      status: 'pending',
      payload: {
        question: 'Keep current scope?',
        options: [{id: 'yes', label: 'Keep scope'}],
      },
    });
    const route =
      baseUrl +
      '/api/sessions/' +
      session.id +
      '/decisions/' +
      held.entryId +
      '/resolve';
    const submit = (body: unknown) =>
      fetch(route, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body),
      });
    assert.equal(
      (await submit({optionId: 'unknown', continueSession: false})).status,
      400,
    );
    assert.equal(journal.getEntryById(held.entryId)?.status, 'pending');
    runtime.master.collab.queueDecision(
      session.id,
      held.entryId,
      {optionId: 'yes'},
      {mode: 'local'},
    );
    const delivery = () =>
      runtime.master.collab
        .listUnreadQueue(session.id)
        .filter(q => q.summary.includes('Keep scope'))
        .map(q => q.status);
    assert.deepEqual(delivery(), ['queued']);
    const duplicate = await submit({optionId: 'yes'});
    assert.equal(
      ((await duplicate.json()) as {alreadyResolved: boolean}).alreadyResolved,
      true,
    );
    assert.deepEqual(delivery(), ['done']);
    assert.equal((await submit({optionId: 'yes'})).status, 200);
    assert.deepEqual(delivery(), ['done']);

    // #010 & #012: resolve decision with optionId only + composerRun/thinkingLevel forwarding + idempotency.
    const continuations = () =>
      runtime.store.db
        .prepare(
          `SELECT p.id, p.content, r.options_json, q.target_agent_id
           FROM session_journal_entries j
           JOIN v4_collab_posts p ON p.id=j.turn_id AND p.session_id=j.session_id AND p.channel_id=j.channel_id
           JOIN v4_post_run_options r ON r.post_id=p.id
           JOIN v4_collab_unread_queue q ON q.post_id=p.id AND q.session_id=p.session_id AND q.channel_id=p.channel_id
           WHERE j.session_id=? AND j.channel_id=? AND j.kind='user_message'
             AND json_extract(j.payload_json,'$.decisionEntryId')=?`,
        )
        .all(session.id, primaryChannelId, decision.entryId);
    const decRes1 = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/decisions/${encodeURIComponent(decision.entryId)}/resolve`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          optionId: 'opt-pi',
          composerRun: {cliId: 'pi', model: 'opencode-go/glm-5.3-flash'},
          thinkingLevel: 'high',
        }),
      },
    );
    assert.equal(decRes1.status, 200);
    const decBody1 = (await decRes1.json()) as {
      ok: boolean;
      alreadyResolved: boolean;
      continued: boolean;
      entry: {payload: Record<string, unknown>};
    };
    assert.equal(decBody1.alreadyResolved, false);
    assert.equal(decBody1.continued, true);
    assert.equal(decBody1.entry.payload['chosenLabel'], 'Use Pi CLI');
    const delivered = continuations();
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0]?.target_agent_id, 'chief-supervisor');
    assert.match(String(delivered[0]?.content), /Use Pi CLI/);
    const options = JSON.parse(String(delivered[0]?.options_json));
    assert.equal(options.cliId, 'pi');
    assert.equal(options.model, 'opencode-go/glm-5.3-flash');
    assert.equal(options.thinkingLevel, 'high');

    // A second click must preserve the original post, queue item and run options.
    const decRes2 = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(session.id)}/decisions/${encodeURIComponent(decision.entryId)}/resolve`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({optionId: 'opt-pi'}),
      },
    );
    assert.equal(decRes2.status, 200);
    const decBody2 = (await decRes2.json()) as {
      alreadyResolved: boolean;
      continued: boolean;
    };
    assert.equal(decBody2.alreadyResolved, true);
    assert.equal(decBody2.continued, false);
    assert.deepEqual(continuations(), delivered);

    // #012: Bot room decision resolve catches sendMessage rejections cleanly and forwards composerRun.
    const homeGroupId = botHomeRoomId('core-builder');
    const homeSessionId = botRoomSessionId(homeGroupId);
    const botDec = journal.upsertStreamItem({
      sessionId: homeSessionId,
      channelId: 'main',
      turnId: 'bot-t1',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: buildJournalItemKey('decision_prompt', 'bot-dec-1'),
      status: 'pending',
      payload: {question: 'Continue?', options: [{id: 'yes', label: 'Yes'}]},
    });
    const botSendCalls: Array<Record<string, unknown>> = [];
    t.mock.method(
      runtime.master.botGroups,
      'sendMessage',
      async (input: Record<string, unknown>) => {
        botSendCalls.push(input);
        throw new Error('simulated bot send failure');
      },
    );
    const botDecRes = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(homeSessionId)}/decisions/${encodeURIComponent(botDec.entryId)}/resolve`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          optionId: 'yes',
          composerRun: {cliId: 'pi', model: 'opencode-go/deepseek-v4.1-flash'},
          thinkingLevel: 'medium',
        }),
      },
    );
    assert.equal(botDecRes.status, 200);
    assert.equal(botSendCalls.length, 1);
    assert.equal(
      (botSendCalls[0]?.composerRun as Record<string, unknown>)?.model,
      'opencode-go/deepseek-v4.1-flash',
    );

    // #013: Bot room /retry forwards composerRun and thinkingLevel to botGroups.retryTurn.
    const retryCalls: Array<unknown[]> = [];
    t.mock.method(
      runtime.master.botGroups,
      'retryTurn',
      async (...args: unknown[]) => {
        retryCalls.push(args);
        return {ok: true, turn: null, operationId: 'gop-1', attemptId: 2};
      },
    );
    const botRetryRes = await fetch(
      `${baseUrl}/api/v4/sessions/${encodeURIComponent(homeSessionId)}/retry`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          turnId: 'gop-1',
          composerRun: {cliId: 'pi', model: 'opencode-go/glm-5.3-flash'},
          thinkingLevel: 'high',
        }),
      },
    );
    assert.equal(botRetryRes.status, 200);
    assert.equal(retryCalls.length, 1);
    const retryOpts = retryCalls[0]?.[2] as {
      composerRun?: {model?: string};
      thinkingLevel?: string;
    };
    assert.equal(retryOpts?.composerRun?.model, 'opencode-go/glm-5.3-flash');
    assert.equal(retryOpts?.thinkingLevel, 'high');

    // #007: /collab/posts sends structured error JSON if failure occurs after headersSent, and leaks 0 listeners.
    let capturedReq: NodeJS.EventEmitter | null = null;
    let capturedRes: NodeJS.EventEmitter | null = null;
    t.mock.method(
      runtime.master.collab,
      'postToChannel',
      async (_sid: string, input: {onAccepted?: () => void}) => {
        input.onAccepted?.();
        // Force headersSent via keep-alive style write by waiting? Instead invoke error cleanly after simulating header write:
        throw new ForgeError('CONFLICT', 'boom-after-accept', 409);
      },
    );
    const errRes = await fetch(
      `${baseUrl}/api/v4/sessions/${encodeURIComponent(session.id)}/collab/posts`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({content: 'hello'}),
      },
    );
    assert.equal(errRes.status, 409);
    // Verify directly with a mock req/res where headersSent is true before throw.
    const fakeReq = Object.assign(
      new (await import('node:events')).EventEmitter(),
      {method: 'POST', headers: {}},
    ) as unknown as import('node:http').IncomingMessage;
    const chunks: string[] = [];
    const fakeResEmitter = new (await import('node:events')).EventEmitter();
    const fakeRes = Object.assign(fakeResEmitter, {
      headersSent: true,
      destroyed: false,
      writableEnded: false,
      end(chunk?: string) {
        if (chunk) chunks.push(chunk);
        this.writableEnded = true;
      },
      destroy() {
        this.destroyed = true;
      },
    }) as unknown as import('node:http').ServerResponse;
    capturedReq = fakeReq as unknown as NodeJS.EventEmitter;
    capturedRes = fakeResEmitter;
    await handleV4Route(
      fakeReq,
      fakeRes,
      new URL(`http://127.0.0.1/api/v4/sessions/${session.id}/collab/posts`),
      runtime.master,
      {
        readJsonBody: async () => ({content: 'hello'}),
        sendJson: () => undefined,
      },
    );
    assert.equal(fakeRes.destroyed, false);
    assert.equal(capturedReq.listenerCount('close'), 0);
    assert.equal(capturedRes.listenerCount('close'), 0);
    assert.equal(capturedRes.listenerCount('error'), 0);
    const parsedErr = JSON.parse(chunks.join('')) as {
      ok: boolean;
      code: string;
      error: string;
    };
    assert.equal(parsedErr.ok, false);
    assert.equal(parsedErr.code, 'CONFLICT');
    assert.equal(parsedErr.error, 'boom-after-accept');
  } finally {
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>(r => server!.close(() => r()));
    }
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

it('Group C (#015,#016,#017,#018,#019,#020): segmented thinking/text, rich tool display, async wakeup guidance, read-only review routing & bash, Chinese batch language & collecting closure', async t => {
  const root = mkdtempSync(join(tmpdir(), 'stageb-group-c-'));
  const workspace = join(root, 'math-quiz-service');
  initTempGitRepo(workspace);
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    // #017: chiefToolOutput preserves rich trace/diff/audit/list fields.
    const traceOut = chiefToolOutput({
      threadId: 'chief-abc',
      status: 'done',
      totalEvents: 5,
      returnedEvents: 5,
      toolCallCount: 2,
      failedToolCount: 0,
      entries: [
        {kind: 'tool-call', toolName: 'bash', summary: 'npm test -> pass'},
        {kind: 'assistant-message', summary: 'All 6 tests passed'},
      ],
    });
    assert.ok(traceOut?.includes('All 6 tests passed'));
    assert.ok(traceOut?.includes('"entryCount": 2'));
    assert.ok(traceOut?.includes('"status": "done"'));

    const diffOut = chiefToolOutput({
      diffStat: '1 file changed, 10 insertions(+)',
      changedFiles: ['src/index.ts'],
      hasNewCommits: true,
    });
    assert.ok(diffOut?.includes('1 file changed, 10 insertions(+)'));
    assert.ok(diffOut?.includes('src/index.ts'));

    const auditOut = chiefToolOutput({
      threadId: 'chief-abc',
      verdict: 'unverified',
      healthy: false,
      signals: [{code: 'UNVERIFIED_COMPLETION', evidence: 'No test run'}],
    });
    assert.ok(auditOut?.includes('"verdict": "unverified"'));
    assert.ok(auditOut?.includes('UNVERIFIED_COMPLETION'));

    const listOut = chiefToolOutput([
      {
        threadId: 'chief-123',
        title: '只读审校',
        branch: 'main',
        status: 'done',
        lastSummary: '审校通过',
      },
    ]);
    assert.ok(listOut?.includes('[chief-123]'));
    assert.ok(listOut?.includes('审校通过'));

    // #015, #016, #018: NativeSessionRunner segments thinking & assistant_text across tool boundaries
    // and instructs coordinator never to sleep/poll after thread_spawn.
    const {session} = await runtime.master.onboardFolder({
      folderPath: workspace,
      mode: 'team',
      title: 'math-quiz-service',
      language: 'en',
    });
    const repo = {id: session.repoId!};

    let capturedSystemPrompt = '';
    t.mock.method(
      runtime.master.sessionRunner,
      'runCli',
      async (req: {
        cliId: 'pi';
        systemPrompt: string;
        onProgress?: (kind: 'summary' | 'text', delta: string) => void;
        onToolEvent?: (ev: {
          phase: 'start' | 'end';
          callId: string;
          toolName: string;
          ok?: boolean;
          summary?: string;
        }) => void;
      }) => {
        capturedSystemPrompt = req.systemPrompt;
        req.onProgress?.('summary', 'First thought before tool.');
        req.onProgress?.('text', 'Inspecting repository now.');
        req.onToolEvent?.({phase: 'start', callId: 'c1', toolName: 'read'});
        req.onToolEvent?.({
          phase: 'end',
          callId: 'c1',
          toolName: 'read',
          ok: true,
          summary: 'src/index.ts',
        });
        req.onProgress?.('summary', 'Second thought after first tool.');
        req.onToolEvent?.({phase: 'start', callId: 'c2', toolName: 'bash'});
        req.onToolEvent?.({
          phase: 'end',
          callId: 'c2',
          toolName: 'bash',
          ok: true,
          summary: 'ok',
        });
        req.onProgress?.('text', 'Final answer strictly after all tools.');
        return {
          ok: true,
          cliId: 'pi' as const,
          model: 'opencode-go/deepseek-v4.1-flash',
          text: 'Final answer strictly after all tools.',
          thinking:
            'First thought before tool.Second thought after first tool.',
          stderr: '',
          durationMs: 10,
          exitCode: 0,
          timedOut: false,
        };
      },
    );

    // #020 language check: Chinese user message in English-titled project must NOT fall back to 'en'.
    const posted = await runtime.master.collab.postToChannel(session.id, {
      content: '请帮我检查 math-quiz-service 并输出结果',
      allowCli: true,
    });
    assert.match(capturedSystemPrompt, /NEVER run `sleep`/i);

    const journal = runtime.master.sessionRunner.journalStore;
    const timeline = journal.listTimeline(session.id, posted.post.channelId);
    const thinkingCards = timeline.filter(e => e.kind === 'thinking');
    const toolCards = timeline.filter(e => e.kind === 'tool_call');
    const textCards = timeline.filter(e => e.kind === 'assistant_text');

    assert.equal(thinkingCards.length, 2);
    assert.equal(thinkingCards[0]?.status, 'completed');
    assert.equal(
      thinkingCards[0]?.payload['text'],
      'First thought before tool.',
    );
    assert.equal(thinkingCards[1]?.status, 'completed');
    assert.equal(
      thinkingCards[1]?.payload['text'],
      'Second thought after first tool.',
    );
    assert.ok(thinkingCards[0]!.seq < toolCards[0]!.seq);
    assert.ok(toolCards[0]!.seq < thinkingCards[1]!.seq);
    assert.ok(thinkingCards[1]!.seq < toolCards[1]!.seq);

    assert.equal(textCards.length, 2);
    assert.equal(textCards[0]?.payload['text'], 'Inspecting repository now.');
    assert.equal(
      textCards[1]?.payload['text'],
      'Final answer strictly after all tools.',
    );
    assert.ok(
      textCards[1]!.seq > toolCards[1]!.seq,
      'Final assistant_text must strictly appear AFTER all tool calls',
    );

    // #018, #019, #020: Read-only review thread_spawn with targetFiles routes to lightweight research,
    // retains bash in pi toolsOverride, returns nextAction, stores language='zh-CN', and does not leave collecting stuck.
    const invokedChildCalls: Array<{
      readOnly?: boolean;
      toolsOverride?: string;
      systemPrompt?: string;
    }> = [];
    t.mock.method(
      runtime.master.gateway,
      'invokeAgentModel',
      async (input: {
        readOnly?: boolean;
        toolsOverride?: string;
        systemPrompt?: string;
      }) => {
        invokedChildCalls.push(input);
        return {
          mode: 'live-cli' as const,
          text: '只读审校完成：src/index.ts 通过检查，npm test 退出码 0。',
          modelLabel: 'pi · opencode-go/glm-5.3-flash',
          durationMs: 12,
        };
      },
    );

    const spawnResult = (await runtime.master.chiefTools.execute(
      'thread_spawn',
      {
        repoId: repo.id,
        botId: 'independent-critic',
        threadKind: 'research',
        title: '只读审校 src/index.ts',
        goal: '只读审校 src/index.ts 并运行 git diff 与 npm test',
        targetFiles: ['src/index.ts'],
        autoStart: true,
      },
      {
        sourceSessionId: session.id,
        sourcePostId: posted.post.id,
        channelId: posted.post.channelId,
        language: 'zh-CN',
        readOnly: false,
        authorizedRepoIds: [repo.id],
      },
    )) as Record<string, unknown>;

    assert.equal(spawnResult.threadKind, 'research');
    assert.equal(spawnResult.asyncDispatched, true);
    assert.match(String(spawnResult.nextAction ?? ''), /do NOT run sleep/i);

    // Wait for async lightweight child to finish.
    const waitDeadline = Date.now() + 5000;
    while (Date.now() < waitDeadline) {
      const row = runtime.master
        .getStore()
        .db.prepare('SELECT status FROM chief_threads WHERE id=?')
        .get(String(spawnResult.id)) as {status?: string} | undefined;
      if (row?.status === 'done' || row?.status === 'failed') break;
      await new Promise(r => setTimeout(r, 25));
    }

    assert.equal(invokedChildCalls.length, 1);
    assert.equal(invokedChildCalls[0]?.readOnly, true);
    assert.equal(invokedChildCalls[0]?.toolsOverride, 'read,bash,ls,find,grep');
    assert.match(invokedChildCalls[0]?.systemPrompt ?? '', /严禁修改/);

    const batchRow = runtime.master
      .getStore()
      .db.prepare(
        'SELECT run_id, language, phase FROM orch_chief_batches WHERE post_id=?',
      )
      .get(posted.post.id) as {
      run_id?: string;
      language?: string;
      phase?: string;
    };
    assert.equal(batchRow.language, 'zh-CN');

    // #020 fast-child collecting race: when a child completes before parent turn closes,
    // parent turn finalization must NOT leave orch_chief_batches stuck in 'collecting'.
    const post2 = await runtime.master.collab.postToChannel(session.id, {
      content: '派发审校子线程并自动唤醒',
      allowCli: false,
    });
    // Reset queue for post2 and simulate a turn where child finishes during runCli.
    runtime.master
      .getStore()
      .db.prepare(
        "UPDATE v4_collab_unread_queue SET status='queued', processed_at=NULL WHERE post_id=?",
      )
      .run(post2.post.id);
    const wakeRuns: string[] = [];
    runtime.master.collab.onChiefBatchReady = runId => {
      if (runId) wakeRuns.push(runId);
    };
    let fastChildThreadId = '';
    t.mock.method(runtime.master.sessionRunner, 'runCli', async () => {
      const res = (await runtime.master.chiefTools.execute(
        'thread_spawn',
        {
          repoId: repo.id,
          botId: 'independent-critic',
          threadKind: 'research',
          title: '快速只读审校',
          goal: '快速检查 src/index.ts',
          targetFiles: ['src/index.ts'],
          autoStart: true,
        },
        {
          sourceSessionId: session.id,
          sourcePostId: post2.post.id,
          channelId: post2.post.channelId,
          language: 'zh-CN',
          readOnly: false,
          authorizedRepoIds: [repo.id],
        },
      )) as {id: string};
      fastChildThreadId = res.id;
      // Wait for child to finish BEFORE parent turn returns (reproduces the collecting race!).
      const dl = Date.now() + 5000;
      while (Date.now() < dl) {
        const r = runtime.master
          .getStore()
          .db.prepare('SELECT status FROM chief_threads WHERE id=?')
          .get(fastChildThreadId) as {status?: string} | undefined;
        if (r?.status === 'done') break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return {
        ok: true,
        cliId: 'pi' as const,
        model: 'opencode-go/deepseek-v4.1-flash',
        text: '已派发审校子线程。',
        stderr: '',
        durationMs: 10,
        exitCode: 0,
        timedOut: false,
      };
    });

    await runtime.master.collab.drainUnreadQueue(
      session.id,
      post2.post.id,
      false,
      true,
    );
    const batch2 = runtime.master
      .getStore()
      .db.prepare(
        'SELECT run_id, phase, language FROM orch_chief_batches WHERE post_id=?',
      )
      .get(post2.post.id) as {
      run_id?: string;
      phase?: string;
      language?: string;
    };
    assert.equal(batch2.language, 'zh-CN');
    assert.notEqual(
      batch2.phase,
      'collecting',
      'Batch must not remain stuck in collecting after child completes',
    );
    assert.ok(
      wakeRuns.includes(String(batch2.run_id)),
      'Host must fire wakeup callback for completed fast child',
    );

    // #019 engineering failure: failed scoped-edit autoStart leaves status='failed' with real error, never 'ready' / '实际 Worker 提交'.
    let engError: unknown = null;
    try {
      await runtime.master.chiefTools.execute(
        'thread_spawn',
        {
          repoId: repo.id,
          botId: 'core-builder',
          threadKind: 'engineering',
          title: '实现测试改动',
          goal: '修改 src/index.ts 导出 value = 2',
          targetFiles: ['src/index.ts'],
          autoStart: true,
        },
        {
          sourceSessionId: session.id,
          sourcePostId: posted.post.id,
          channelId: posted.post.channelId,
          language: 'zh-CN',
          readOnly: false,
          authorizedRepoIds: [repo.id],
        },
      );
    } catch (err) {
      engError = err;
    }
    assert.ok(
      engError,
      'Expected engineering scoped-edit without verifyCommand/edits to fail',
    );
    const engThread = runtime.master
      .getStore()
      .db.prepare(
        "SELECT status, error, last_summary FROM chief_threads WHERE thread_kind='engineering' ORDER BY created_at DESC LIMIT 1",
      )
      .get() as {status?: string; error?: string; last_summary?: string};
    assert.equal(engThread.status, 'failed');
    assert.ok(engThread.error && engThread.error.length > 0);
    assert.notEqual(engThread.last_summary, '实际 Worker 提交');
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
