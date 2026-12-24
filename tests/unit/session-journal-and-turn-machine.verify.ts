import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import type {LocalCliInvokeRequest} from '../../src/main/providers/local-cli-discovery.ts';
import {SessionJournalStore} from '../../src/main/session/session-journal-store.ts';
import {
  InvalidTurnTransitionError,
  TurnStateMachine,
} from '../../src/main/session/turn-state-machine.ts';
import {buildJournalItemKey} from '../../src/shared/session-journal-types.ts';

function initTempGitRepo(root: string, name: string): string {
  const dir = join(root, name);
  mkdirSync(dir, {recursive: true});
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Verifier', '-c', 'user.email=test@localhost', ...args],
      {cwd: dir, encoding: 'utf8', windowsHide: true},
    );
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), `# ${name}\n`, 'utf8');
  git('add', '.');
  git('commit', '-qm', 'init');
  return dir;
}

test('a verified replay retires only its matching pending decision and cannot record a user choice', () => {
  const store = new ForgeStore(':memory:');
  try {
    const {db} = store;
    const journal = new SessionJournalStore(store);
    const orch = new OrchestrationStore(db);
    const run = orch.createRun({sessionId: 's', objective: 'replay'});
    const task = orch.createTask({runId: run.id, title: 'entry', spec: 'test'});
    const dispatch = () =>
      orch.dispatchTask({
        runId: run.id,
        taskId: task.id,
        providerKey: 'codex',
        assigneeHandle: 'worker',
        immediateStart: true,
        retryFailed: true,
      });
    const failed = dispatch();
    orch.settleWorkerReport({
      dispatchCapability: failed.dispatchCapability,
      taskId: task.id,
      dispatchId: failed.dispatch.id,
      outcome: 'failed',
      result: {reason: 'blocked'},
    });
    db.exec(`INSERT INTO v4_master_sessions(id,title,mode,execution_mode,workspace_path,hub_id,repo_id,stage,created_at,updated_at)
      VALUES('s','session','team','local','project','hub','repo','executing','now','now')`);
    db.prepare(
      `INSERT INTO chief_threads(id,session_id,channel_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,orca_task_id)
      VALUES('thread','s','ch','repo','core-builder','entry','g','coding','ready','[]','now',?)`,
    ).run(task.id);
    const ask = (code: string, signed = false) =>
      journal.appendEntry({
        sessionId: 's',
        channelId: 'ch',
        turnId: 'turn',
        attemptId: 1,
        kind: 'decision_prompt',
        itemKey: code + signed,
        status: 'pending',
        payload: {
          question: 'Task ' + code + ' 的测试依赖如何处理？',
          summary: 'tests/ui.test.mjs 依赖 Playwright',
          workflowId: 'wf',
          options: [{id: 'open', label: '重开', requiresSignature: signed}],
        },
      });
    const old = ask('1.1.2'),
      other = ask('1.2.1'),
      signature = ask('1.1.2', true);
    const grant = {
      via: 'trusted-window',
      at: new Date().toISOString(),
      browserTest: 'tests/ui.test.mjs',
      tree: 'tree',
      digest: 'proof',
    };
    db.prepare(
      `INSERT INTO orch_coding_budget(dispatch,task,project,workflow,card,fingerprint,owner,lane,failure,grant_reason,grant_detail)
      VALUES(?,?,'repo','wf','card','f','core-builder','business','blocked','replay',?)`,
    ).run(failed.dispatch.id, task.id, JSON.stringify(grant));
    const retried = dispatch();
    const event = (kind: string, data: unknown) =>
      db
        .prepare(
          "INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES('thread',?,?,?)",
        )
        .run(kind, JSON.stringify(data), new Date().toISOString());
    event('worker-replay', {
      dispatchId: retried.dispatch.id,
      source: {digest: 'proof'},
    });
    event('frozen-integration', {
      workflowId: 'wf',
      taskId: 'card',
      code: '1.1.2',
      fingerprint: 'f',
      frozenAt: '2000',
      tree: 'tree',
      verification: {exitCode: 0},
    });
    assert.deepEqual(journal.retireVerifiedBlockers('s'), []);
    orch.settleWorkerReport({
      dispatchCapability: retried.dispatchCapability,
      taskId: task.id,
      dispatchId: retried.dispatch.id,
      outcome: 'succeeded',
      result: {},
    });
    assert.deepEqual(
      journal.retireVerifiedBlockers().map(e => e.entryId),
      [old.entryId],
    );
    assert.deepEqual(journal.retireVerifiedBlockers(), []);
    assert.deepEqual(
      journal.pendingDecisions('s', 'ch').map(e => e.entryId),
      [signature.entryId, other.entryId],
    );
    const stale = journal.resolveDecisionEntry('s', old.entryId, {
      optionId: 'open',
    });
    assert.equal(stale?.alreadyResolved, true);
    assert.equal(stale?.payload.chosenOptionId, undefined);
    assert.equal(stale?.payload.decidedBy, undefined);
  } finally {
    store.close();
  }
});

test('SessionJournalStore enforces monotonic seq and idempotent in-place stream upserts', () => {
  const store = new ForgeStore(':memory:');
  try {
    const journal = new SessionJournalStore(store);
    const u1 = journal.appendEntry({
      sessionId: 'sess-1',
      channelId: 'ch-1',
      turnId: 'turn-1',
      attemptId: 0,
      kind: 'user_message',
      itemKey: buildJournalItemKey('user_message', 'turn-1'),
      payload: {content: 'Build feature X'},
    });

    const think1 = journal.upsertStreamItem({
      sessionId: 'sess-1',
      channelId: 'ch-1',
      turnId: 'turn-1',
      attemptId: 1,
      kind: 'thinking',
      itemKey: buildJournalItemKey('thinking', 'turn-1', 1),
      status: 'streaming',
      payload: {text: 'Step 1...'},
    });
    const think2 = journal.upsertStreamItem({
      sessionId: 'sess-1',
      channelId: 'ch-1',
      turnId: 'turn-1',
      attemptId: 1,
      kind: 'thinking',
      itemKey: buildJournalItemKey('thinking', 'turn-1', 1),
      status: 'completed',
      payload: {text: 'Step 1... Step 2.'},
    });
    assert.equal(think2.seq, think1.seq);
    assert.equal(think2.entryId, think1.entryId);
    assert.equal(think2.status, 'completed');

    const toolStart = journal.upsertStreamItem({
      sessionId: 'sess-1',
      channelId: 'ch-1',
      turnId: 'turn-1',
      attemptId: 1,
      kind: 'tool_call',
      itemKey: buildJournalItemKey('tool_call', 'call-read-1'),
      status: 'running',
      payload: {callId: 'call-read-1', tool: 'Read', target: 'README.md'},
    });
    const toolDone = journal.upsertStreamItem({
      sessionId: 'sess-1',
      channelId: 'ch-1',
      turnId: 'turn-1',
      attemptId: 1,
      kind: 'tool_call',
      itemKey: buildJournalItemKey('tool_call', 'call-read-1'),
      status: 'completed',
      payload: {
        callId: 'call-read-1',
        tool: 'Read',
        target: 'README.md',
        ok: true,
        output: '# demo',
      },
    });
    assert.equal(toolDone.seq, toolStart.seq);
    assert.ok(u1.seq < think1.seq && think1.seq < toolStart.seq);

    const timeline = journal.listTimeline('sess-1', 'ch-1');
    assert.equal(timeline.length, 3);
    assert.deepEqual(
      timeline.map(e => e.kind),
      ['user_message', 'thinking', 'tool_call'],
    );
  } finally {
    store.close();
  }
});

test('TurnStateMachine blocks illegal state transitions and atomically resets/supersedes on retry', () => {
  const store = new ForgeStore(':memory:');
  try {
    const journal = new SessionJournalStore(store);
    const machine = new TurnStateMachine({store, journal});

    assert.throws(
      () => machine.assertTransition('t-illegal', 'idle', 'completed'),
      InvalidTurnTransitionError,
    );
    assert.throws(
      () => machine.assertTransition('t-illegal', 'idle', 'failed'),
      InvalidTurnTransitionError,
    );
    assert.throws(
      () => machine.assertTransition('t-illegal', 'failed', 'completed'),
      InvalidTurnTransitionError,
    );
    assert.throws(
      () => machine.assertTransition('t-illegal', 'interrupted', 'completed'),
      InvalidTurnTransitionError,
    );

    store.v4.createSession({
      id: 'sess-2',
      title: 'History',
      mode: 'solo',
      executionMode: 'auto',
      workspacePath: '',
      repoId: '',
      hubId: '',
    });
    store.db
      .prepare('UPDATE v4_master_sessions SET updated_at=? WHERE id=?')
      .run('2000-01-01T00:00:00.000Z', 'sess-2');
    const started = machine.startTurn({
      sessionId: 'sess-2',
      channelId: 'ch-2',
      sourcePostId: 'post-1',
      turnId: 'turn-2',
      provider: 'pi',
    });
    assert.equal(started.turn.state, 'running');
    assert.equal(started.turn.attemptId, 1);

    machine.recordToolStart('turn-2', 1, 'Read');
    machine.recordToolEnd('turn-2', 1, false);
    const failed = machine.failTurn('turn-2', 1, {
      reason: 'Idle timeout after 120s waiting for stream',
      kind: 'idle_timeout',
      retryable: true,
    });
    assert.equal(failed?.turn.state, 'failed');
    assert.equal(
      store.v4.getSessionOrThrow('sess-2').updatedAt,
      failed?.turn.updatedAt,
    );
    assert.equal(failed?.turn.errorKind, 'idle_timeout');
    assert.equal(failed?.turn.errorCount, 2);
    assert.equal(failed?.turn.stepCount, 1);

    const retried = machine.retryTurn({
      sessionId: 'sess-2',
      channelId: 'ch-2',
      turnId: 'turn-2',
      sourcePostId: 'post-1',
      provider: 'agy',
    });
    assert.equal(retried.previousAttemptId, 1);
    assert.equal(retried.nextAttemptId, 2);
    assert.equal(retried.supersededCount, 1);
    assert.equal(retried.turn.state, 'running');
    assert.equal(retried.turn.elapsedMs, 0);
    assert.equal(retried.turn.stepCount, 0);
    assert.equal(retried.turn.errorCount, 0);
    assert.equal(retried.turn.errorReason, null);

    // Default timeline excludes superseded error; full audit preserves supersededByAttemptId.
    assert.equal(journal.listTimeline('sess-2', 'ch-2').length, 0);
    const all = journal.listTimeline('sess-2', 'ch-2', {
      includeSuperseded: true,
    });
    assert.equal(all.length, 1);
    assert.equal(all[0]!.kind, 'turn_error');
    assert.equal(all[0]!.supersededByAttemptId, 2);
  } finally {
    store.close();
  }
});

test('HTTP /retry returns without waiting for generation, accepts agy cliId, supersedes concurrent attempts, and preserves monotonic child callbacks without duplicate tool cards', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hl-d3-journal-'));
  const repoDir = initTempGitRepo(root, 'gamma');
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {session, channels} = await runtime.master.onboardFolder({
      folderPath: repoDir,
      title: 'Gamma',
      language: 'en',
    });
    const channelId = channels?.[0]?.id ?? 'ch-general';

    const api = (path: string, body?: unknown) =>
      fetch(`${runtime.httpServer.apiBaseUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    let callNum = 0;
    let attempt2Aborted = false;
    t.mock.method(
      runtime.master.sessionRunner,
      'runCli',
      async (req: LocalCliInvokeRequest) => {
        callNum += 1;
        if (callNum === 1) {
          req.onToolEvent?.({
            phase: 'start',
            callId: 'call-a1',
            toolName: 'Read',
            args: {path: 'README.md'},
          });
          req.onToolEvent?.({
            phase: 'end',
            callId: 'call-a1',
            toolName: 'Read',
            ok: true,
            summary: '# gamma',
          });
          req.onProgress?.('text', 'I will');
          req.onProgress?.('text', ' inspect the file.');
          return {
            ok: false,
            cliId: req.cliId,
            model: 'mock-a1',
            text: '',
            stderr: 'Simulated upstream stream drop (502)',
            durationMs: 10,
            exitCode: 1,
            timedOut: false,
          };
        }
        if (callNum === 2) {
          assert.equal(req.cliId, 'agy');
          // Wait long enough to prove /retry returns non-blocking and concurrent retry cancels attempt 2.
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, 400);
            req.signal?.addEventListener(
              'abort',
              () => {
                attempt2Aborted = true;
                clearTimeout(timer);
                resolve();
              },
              {once: true},
            );
          });
          if (req.signal?.aborted) {
            return {
              ok: false,
              aborted: true,
              cliId: req.cliId,
              model: 'mock-a2',
              text: '',
              stderr: 'aborted',
              durationMs: 15,
              exitCode: null,
              timedOut: false,
            };
          }
        }
        if (callNum === 3) {
          req.onToolEvent?.({
            phase: 'start',
            callId: 'call-a3',
            toolName: 'Bash',
            args: {command: 'git status'},
          });
          req.onToolEvent?.({
            phase: 'end',
            callId: 'call-a3',
            toolName: 'Bash',
            ok: true,
            summary: 'clean',
          });
          // Simulate spawning a child worker batch so turn transitions to waiting_children.
          const runId = 'run-d3-test';
          const taskId = 'task-d3-1';
          const now = new Date().toISOString();
          runtime.store.db
            .prepare(
              `INSERT INTO orch_runs (id, session_id, objective, coordinator_bot_id, coordinator_handle, status, created_at, updated_at)
               VALUES (?, ?, 'Child batch', 'chief-supervisor', 'chief', 'active', ?, ?)`,
            )
            .run(runId, session.id, now, now);
          runtime.store.db
            .prepare(
              `INSERT INTO orch_tasks (id, run_id, title, spec, status, created_at)
               VALUES (?, ?, 'Check spec', 'Verify README', 'dispatched', ?)`,
            )
            .run(taskId, runId, now);
          runtime.store.db
            .prepare(
              `INSERT INTO orch_dispatches (id, run_id, task_id, provider_key, assignee_handle, status, created_at)
               VALUES ('disp-1', ?, ?, 'pi', 'pm-analyst', 'dispatched', ?)`,
            )
            .run(runId, taskId, now);
          const humanRow = runtime.store.db
            .prepare(
              "SELECT id FROM v4_collab_posts WHERE session_id=? AND author_kind='human' ORDER BY rowid DESC LIMIT 1",
            )
            .get(session.id) as {id: string};
          runtime.store.db
            .prepare(
              `INSERT INTO orch_chief_batches (post_id, run_id, phase, language)
               VALUES (?, ?, 'collecting', 'en')`,
            )
            .run(humanRow.id, runId);
          return {
            ok: true,
            cliId: req.cliId,
            model: 'mock-a3',
            text: 'Dispatched child worker to verify README.',
            stderr: '',
            durationMs: 12,
            exitCode: 0,
            timedOut: false,
          };
        }
        // Call 4: child worker returned, chief completes cleanly.
        req.onToolEvent?.({
          phase: 'start',
          callId: 'call-a4',
          toolName: 'Read',
          args: {path: 'README.md'},
        });
        req.onToolEvent?.({
          phase: 'end',
          callId: 'call-a4',
          toolName: 'Read',
          ok: true,
          summary: 'verified',
        });
        return {
          ok: true,
          cliId: req.cliId,
          model: 'mock-a4',
          text: 'All checks verified after child worker returned.',
          stderr: '',
          durationMs: 8,
          exitCode: 0,
          timedOut: false,
        };
      },
    );

    // 1. Send initial user message -> fails on attempt 1 with real error preserved.
    const posted = await runtime.master.collab.postToChannel(session.id, {
      channelId,
      content: 'Audit Gamma repository',
      language: 'en',
      allowCli: true,
    });
    const postsAfterFail = runtime.master.collab.listPosts(
      session.id,
      channelId,
    );
    const noticePost = postsAfterFail.find(p =>
      p.attachments.some(a => a.kind === 'turn_notice'),
    );
    assert.ok(noticePost, 'Expected failure notice post');
    assert.match(noticePost.content, /502/);
    assert.ok(
      !postsAfterFail.some(
        p =>
          p.id.startsWith('chief-reply-') || p.id.startsWith('chief-dispatch-'),
      ),
      'Must never emit legacy chief-reply-/chief-dispatch- IDs',
    );

    const failedJournal = await api(
      `/api/sessions/${session.id}/journal?channelId=${encodeURIComponent(channelId)}`,
    );
    assert.equal(failedJournal.status, 200);
    const beforeRetry = (await failedJournal.json()) as {
      entries: Array<{kind: string; payload: Record<string, unknown>}>;
    };
    assert.equal(
      beforeRetry.entries.find(e => e.kind === 'assistant_text')?.payload.text,
      'I will inspect the file.',
    );

    const t0 = Date.now();
    const retryRes1 = await api(`/api/v4/sessions/${session.id}/retry`, {
      noticePostId: noticePost.id,
      composerRun: {cliId: 'agy', model: 'mock-a2'},
    });
    const retryLatencyMs = Date.now() - t0;
    assert.equal(retryRes1.status, 200);
    assert.ok(
      retryLatencyMs < 150,
      `Expected non-blocking /retry (<150ms even under test load), got ${retryLatencyMs}ms`,
    );
    const retryBody1 = (await retryRes1.json()) as {
      retried: boolean;
      turnId: string;
      attemptId: number;
      turn: {state: string};
    };
    assert.equal(retryBody1.retried, true);
    assert.equal(retryBody1.attemptId, 2);
    assert.equal(retryBody1.turn.state, 'running');

    // Wait briefly so attempt 2 enters runCli, then fire a concurrent retry (attempt 3).
    await new Promise(r => setTimeout(r, 40));
    const retryRes2 = await api(`/api/v4/sessions/${session.id}/retry`, {
      turnId: posted.post.id,
      composerRun: {cliId: 'pi', model: 'mock-a3'},
    });
    assert.equal(retryRes2.status, 200);
    const retryBody2 = (await retryRes2.json()) as {attemptId: number};
    assert.equal(retryBody2.attemptId, 3);

    await runtime.master.collab.waitForPendingRetries();
    assert.equal(
      attempt2Aborted,
      true,
      'Concurrent retry must abort attempt 2',
    );

    const waitingTurn = runtime.master.sessionRunner.journalStore.getTurn(
      posted.post.id,
    );
    assert.equal(
      waitingTurn?.state,
      'waiting_children',
      `Unexpected turn state: ${JSON.stringify(waitingTurn)}`,
    );

    // 3. Complete child dispatch and wake main thread.
    const doneAt = new Date().toISOString();
    runtime.store.db
      .prepare(
        "UPDATE orch_dispatches SET status='completed', completed_at=? WHERE id='disp-1'",
      )
      .run(doneAt);
    runtime.store.db
      .prepare(
        "UPDATE orch_tasks SET status='completed', result_json=? WHERE id='task-d3-1'",
      )
      .run(JSON.stringify({summary: 'README verified'}));
    await runtime.master.collab.resumeChiefBatches('run-d3-test');

    // 4. Query GET /api/sessions/:id/journal and verify strict monotonicity & zero duplicate tools.
    const journalRes = await api(
      `/api/sessions/${session.id}/journal?channelId=${encodeURIComponent(channelId)}&includeSuperseded=true`,
    );
    assert.equal(journalRes.status, 200);
    const journalPayload = (await journalRes.json()) as {
      entries: Array<{
        seq: number;
        attemptId: number;
        kind: string;
        payload: Record<string, unknown>;
        supersededByAttemptId: number | null;
      }>;
      latestTurn: {state: string; attemptId: number};
    };
    assert.equal(journalPayload.latestTurn.state, 'completed');
    assert.equal(journalPayload.latestTurn.attemptId, 4);

    const seqs = journalPayload.entries.map(e => e.seq);
    for (let i = 1; i < seqs.length; i += 1) {
      assert.ok(
        seqs[i]! > seqs[i - 1]!,
        'Journal seq must be strictly increasing',
      );
    }

    // Attempt 1 error must be marked superseded by attempt 2.
    const a1Error = journalPayload.entries.find(
      e => e.attemptId === 1 && e.kind === 'turn_error',
    );
    assert.equal(a1Error?.supersededByAttemptId, 2);

    const partial = journalPayload.entries.find(
      e => e.attemptId === 1 && e.kind === 'assistant_text',
    );
    assert.equal(partial?.payload.text, 'I will inspect the file.');

    // Every tool call appears exactly once (no reprinting across retries or child callbacks).
    const toolCallIds = journalPayload.entries
      .filter(e => e.kind === 'tool_call')
      .map(e => String(e.payload.callId));
    assert.deepEqual(toolCallIds, ['call-a1', 'call-a3', 'call-a4']);

    // Child result appears strictly AFTER dispatch_notice, and final answer strictly AFTER child_result.
    const dispatchEntry = journalPayload.entries.find(
      e => e.kind === 'dispatch_notice',
    );
    const childResultEntry = journalPayload.entries.find(
      e => e.kind === 'child_result',
    );
    const finalCompletedEntry = journalPayload.entries.find(
      e => e.kind === 'turn_completed',
    );
    assert.ok(dispatchEntry && childResultEntry && finalCompletedEntry);
    assert.ok(dispatchEntry.seq < childResultEntry.seq);
    assert.ok(childResultEntry.seq < finalCompletedEntry.seq);

    // Verify no chief-reply-/chief-dispatch- posts were created at all.
    const finalPosts = runtime.master.collab.listPosts(session.id, channelId);
    assert.ok(
      !finalPosts.some(
        p =>
          p.id.startsWith('chief-reply-') || p.id.startsWith('chief-dispatch-'),
      ),
    );
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
