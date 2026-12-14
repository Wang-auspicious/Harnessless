import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  SessionStore,
  sessionChannelKey,
} from '../../src/renderer/src/store/session-store.ts';
import type {
  SessionJournalEntry,
  SessionTurnSnapshot,
} from '../../src/shared/session-journal-types.ts';
import type {SessionPlanView} from '../../src/shared/session-plan-types.ts';
import type {V4SseEnvelope} from '../../src/renderer/src/api/v4-types.ts';

function makeTurn(
  overrides: Partial<SessionTurnSnapshot> = {},
): SessionTurnSnapshot {
  return {
    turnId: 'turn-1',
    sessionId: 'sess-a',
    channelId: 'ch-a-req',
    sourcePostId: 'turn-1',
    attemptId: 1,
    state: 'running',
    modelLabel: 'pi · deepseek-v4.1-flash',
    provider: 'pi',
    startedAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-06T10:00:05.000Z',
    completedAt: null,
    elapsedMs: 5000,
    errorReason: null,
    errorKind: null,
    activeToolCount: 0,
    activeToolName: null,
    waitingRunId: null,
    waitingChildrenCount: 0,
    stepCount: 0,
    errorCount: 0,
    ...overrides,
  };
}

function makeEntry(
  overrides: Partial<SessionJournalEntry> = {},
): SessionJournalEntry {
  return {
    entryId: 'e-1',
    sessionId: 'sess-a',
    channelId: 'ch-a-req',
    turnId: 'turn-1',
    attemptId: 1,
    seq: 1,
    kind: 'assistant_text',
    itemKey: 'assistant_text:turn-1:1',
    status: 'completed',
    supersededByAttemptId: null,
    payload: {text: 'hello'},
    createdAt: '2026-12-06T10:00:01.000Z',
    updatedAt: '2026-12-06T10:00:01.000Z',
    ...overrides,
  };
}

test('a journal snapshot preserves a model approval received over SSE during loading', () => {
  const store = new SessionStore();
  const channel = {sessionId: 'sess-a', channelId: 'ch-a-req'};
  const before = store.getChannelState(channel.sessionId, channel.channelId);
  const running = makeTurn();
  const prompt = makeEntry({
    entryId: 'model-approval',
    kind: 'native_prompt',
    status: 'running',
    payload: {
      prompt: {
        id: 'model-approval',
        toolName: 'bot_model_change',
        status: 'pending',
      },
    },
  });
  store.dispatchEvent({type: 'session.turn.state', turn: running});
  store.dispatchEvent({type: 'session.journal.entry', entry: prompt});
  store.hydrateChannel({
    ...channel,
    entries: [],
    activeTurn: null,
    liveSince: before,
  });
  const hydrated = store.getChannelState(channel.sessionId, channel.channelId);
  assert.deepEqual(hydrated.entries, [prompt]);
  assert.equal(hydrated.activeTurn?.turnId, 'turn-1');
});

test('SessionStore isolates channels and sessions, resolves slug aliases, and blocks superseded attempt leaks', () => {
  const store = new SessionStore();
  store.setSessionChannels('sess-a', [
    {id: 'ch-a-req', slug: 'requirements'},
    {id: 'ch-a-arch', slug: 'architecture'},
  ]);

  // Event arriving with channel slug 'requirements' resolves to canonical 'ch-a-req'.
  store.dispatchEvent({
    type: 'session.journal.entry',
    sessionId: 'sess-a',
    entry: makeEntry({
      entryId: 'e-req-1',
      channelId: 'requirements',
      seq: 1,
      payload: {text: 'req-only'},
    }),
  });
  store.dispatchEvent({
    type: 'session.journal.entry',
    sessionId: 'sess-a',
    entry: makeEntry({
      entryId: 'e-arch-1',
      channelId: 'ch-a-arch',
      seq: 1,
      payload: {text: 'arch-only'},
    }),
  });

  const reqSlice = store.getChannelState('sess-a', 'requirements');
  const archSlice = store.getChannelState('sess-a', 'architecture');
  assert.equal(reqSlice.entries.length, 1);
  assert.equal(reqSlice.entries[0]!.entryId, 'e-req-1');
  assert.equal(archSlice.entries.length, 1);
  assert.equal(archSlice.entries[0]!.entryId, 'e-arch-1');

  // Supersede attempt 1 -> delayed attempt 1 entry is rejected while attempt 2 is accepted.
  store.dispatchEvent({
    type: 'session.journal.superseded',
    sessionId: 'sess-a',
    channelId: 'ch-a-req',
    turnId: 'turn-1',
    supersededAttemptId: 1,
    nextAttemptId: 2,
  });
  store.dispatchEvent({
    type: 'session.journal.entry',
    sessionId: 'sess-a',
    entry: makeEntry({
      entryId: 'e-stale-1',
      channelId: 'ch-a-req',
      attemptId: 1,
      seq: 2,
      payload: {text: 'stale delta'},
    }),
  });
  assert.equal(
    store
      .getChannelState('sess-a', 'ch-a-req')
      .entries.some(e => e.entryId === 'e-stale-1'),
    false,
  );
  store.dispatchEvent({
    type: 'session.journal.entry',
    sessionId: 'sess-a',
    entry: makeEntry({
      entryId: 'e-fresh-2',
      channelId: 'ch-a-req',
      attemptId: 2,
      seq: 3,
      payload: {text: 'fresh retry delta'},
    }),
  });
  assert.equal(
    store
      .getChannelState('sess-a', 'ch-a-req')
      .entries.some(e => e.entryId === 'e-fresh-2'),
    true,
  );

  // Plan updates are strictly scoped by sessionId + channelId and monotonic revision.
  const plan1: SessionPlanView = {
    sessionId: 'sess-a',
    channelId: 'ch-a-req',
    revision: 2,
    source: 'journal_plan',
    phases: [],
    completedCount: 1,
    inProgressCount: 1,
    blockedCount: 0,
    failedCount: 0,
    totalCount: 2,
    percent: 50,
    updatedAt: '2026-12-06T10:00:05.000Z',
  };
  store.dispatchEvent({
    type: 'session.plan.updated',
    sessionId: 'sess-a',
    channelId: 'ch-a-req',
    plan: plan1,
  });
  store.dispatchEvent({
    type: 'session.plan.updated',
    sessionId: 'sess-a',
    channelId: 'ch-a-req',
    plan: {...plan1, revision: 1, completedCount: 0},
  });
  assert.equal(store.getChannelState('sess-a', 'ch-a-req').plan?.revision, 2);
  assert.equal(store.getChannelState('sess-a', 'ch-a-arch').plan, null);
});

test('SessionStore retryTurn optimistically supersedes and rolls back atomically on error or retried:false', async () => {
  const store = new SessionStore();
  const failedTurn = makeTurn({state: 'failed', attemptId: 1});
  const failedEntry = makeEntry({
    entryId: 'e-err-1',
    kind: 'turn_error',
    attemptId: 1,
    status: 'failed',
    payload: {reason: 'transient'},
  });
  store.hydrateChannel({
    sessionId: 'sess-a',
    channelId: 'ch-a-req',
    entries: [failedEntry],
    activeTurn: null,
    latestTurn: failedTurn,
  });

  // Rollback on retried: false
  const noRetry = await store.retryTurn(
    {
      sessionId: 'sess-a',
      channelId: 'ch-a-req',
      turnId: 'turn-1',
      noticePostId: 'turn-1',
      failedAttemptId: 1,
      composerRun: {cliId: 'pi', model: 'glm-5.3-flash'},
    },
    async () => ({retried: false, turnId: 'turn-1', sourcePostId: 'turn-1'}),
  );
  assert.equal(noRetry.retried, false);
  const afterNoRetry = store.getChannelState('sess-a', 'ch-a-req');
  assert.equal(afterNoRetry.activeTurn, null);
  assert.equal(afterNoRetry.latestTurn?.state, 'failed');
  assert.equal(afterNoRetry.entries[0]!.supersededByAttemptId, null);
  assert.equal(afterNoRetry.supersededByTurn.size, 0);

  // Rollback on thrown network error
  await assert.rejects(
    store.retryTurn(
      {
        sessionId: 'sess-a',
        channelId: 'ch-a-req',
        turnId: 'turn-1',
        noticePostId: 'turn-1',
        failedAttemptId: 1,
      },
      async () => {
        throw new Error('network down');
      },
    ),
    /network down/,
  );
  const afterErr = store.getChannelState('sess-a', 'ch-a-req');
  assert.equal(afterErr.activeTurn, null);
  assert.equal(afterErr.entries[0]!.supersededByAttemptId, null);

  // Success commits attemptId=2 and forwards composerRun + thinkingLevel
  let capturedBody: unknown = null;
  const ok = await store.retryTurn(
    {
      sessionId: 'sess-a',
      channelId: 'ch-a-req',
      turnId: 'turn-1',
      noticePostId: 'turn-1',
      failedAttemptId: 1,
      composerRun: {cliId: 'pi', model: 'glm-5.3-flash'},
      thinkingLevel: 'high',
    },
    async (_sid, body) => {
      capturedBody = body;
      return {
        retried: true,
        turnId: 'turn-1',
        sourcePostId: 'turn-1',
        attemptId: 2,
      };
    },
  );
  assert.equal(ok.retried, true);
  assert.deepEqual(capturedBody, {
    noticePostId: 'turn-1',
    turnId: 'turn-1',
    composerRun: {cliId: 'pi', model: 'glm-5.3-flash'},
    thinkingLevel: 'high',
  });
  const afterOk = store.getChannelState('sess-a', 'ch-a-req');
  assert.equal(afterOk.activeTurn?.attemptId, 2);
  assert.equal(afterOk.entries[0]!.supersededByAttemptId, 2);
  assert.equal(store.getState().activeTurnsBySession['sess-a']?.attemptId, 2);
});

test('a late retry response and stale streaming events cannot reopen a completed answer', async () => {
  const store = new SessionStore();
  const completed = makeTurn({state: 'completed', attemptId: 2});
  const {sessionId, channelId, turnId} = completed;
  const retry = store.retryTurn(
    {sessionId, channelId, turnId, noticePostId: turnId, failedAttemptId: 1},
    async () => {
      store.dispatchEvent({type: 'session.turn.state', turn: completed});
      return {retried: true, turnId, sourcePostId: turnId, attemptId: 2};
    },
  );
  await retry;
  store.dispatchEvent({
    type: 'session.turn.state',
    turn: makeTurn({attemptId: 2}),
  });
  const saved = store.getChannelState(sessionId, channelId);
  assert.equal(saved.activeTurn, null);
  assert.equal(saved.latestTurn?.state, 'completed');
  const old = makeEntry({
    attemptId: 1,
    supersededByAttemptId: 2,
    status: 'completed',
    payload: {text: 'saved'},
  });
  store.hydrateChannel({
    sessionId,
    channelId,
    entries: [old],
    activeTurn: null,
    latestTurn: completed,
  });
  store.dispatchEvent({
    type: 'session.journal.entry',
    entry: {
      ...old,
      supersededByAttemptId: null,
      status: 'streaming',
      payload: {text: 'late'},
    },
  });
  assert.deepEqual(store.getChannelState(sessionId, channelId).entries, [old]);
});

test('SessionStore isolates focusedThreadEvents on thread switch and scopes bot stopped events', () => {
  const store = new SessionStore();
  store.focusThread('th-1');
  store.dispatchEvent({
    type: 'v4.thread.event',
    event: {
      id: 'ev-1',
      threadId: 'th-1',
      kind: 'assistant-message',
      summary: 'hi',
      data: {text: 'hi'},
      createdAt: '2026-12-06T10:00:01.000Z',
    },
  } as V4SseEnvelope);
  assert.equal(store.getState().focusedThreadEvents.length, 1);

  // Switching focus clears old events and rejects late events from th-1
  store.focusThread(null);
  store.dispatchEvent({
    type: 'v4.thread.event',
    event: {
      id: 'ev-2',
      threadId: 'th-1',
      kind: 'assistant-message',
      summary: 'late',
      data: {text: 'late'},
      createdAt: '2026-12-06T10:00:02.000Z',
    },
  } as V4SseEnvelope);
  assert.equal(store.getState().focusedThreadEvents.length, 0);

  // Bot live activity is scoped per botId on stop
  store.dispatchEvent({
    type: 'session.turn.state',
    sessionId: 'bot-room:home-bot-a',
    turn: makeTurn({
      sessionId: 'bot-room:home-bot-a',
      channelId: 'main',
      activeToolName: 'Bash',
      state: 'running',
    }),
  });
  store.dispatchEvent({
    type: 'session.turn.state',
    sessionId: 'bot-room:home-bot-b',
    turn: makeTurn({
      sessionId: 'bot-room:home-bot-b',
      channelId: 'main',
      activeToolName: 'Read',
      state: 'running',
    }),
  });
  assert.equal(store.getState().liveBotActivity['bot-a'], 'Bash');
  assert.equal(store.getState().liveBotActivity['bot-b'], 'Read');

  store.dispatchEvent({
    type: 'v4.bot_group.stopped',
    groupId: 'home-bot-a',
  } as V4SseEnvelope);
  assert.equal(store.getState().liveBotActivity['bot-a'], undefined);
  assert.equal(store.getState().liveBotActivity['bot-b'], 'Read');
  assert.equal(sessionChannelKey('s', ''), 's::main');
});
