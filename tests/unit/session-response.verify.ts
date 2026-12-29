import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {v4Api} from '../../src/renderer/src/api/v4-client.ts';
import {SessionStore} from '../../src/renderer/src/store/session-store.ts';

test('session reads reject truncated or foreign detail and never replay a decision on a broken reply', async () => {
  const persisted = new Set<string>();
  const decision = {
    sessionId: 'here',
    channelId: 'main',
    entryId: 'lost',
    itemKey: 'decision:lost',
    kind: 'decision_prompt',
    status: 'resolved',
    turnId: 'turn',
    seq: 1,
    attemptId: 1,
    supersededByAttemptId: null,
    payload: {
      decidedBy: 'user',
      chosenOptionId: 'selected',
      chosenLabel: 'local',
    },
    createdAt: '2026-12-29T13:00:00Z',
    updatedAt: '2026-12-29T13:00:01Z',
  } as const;
  const server = createServer((req, res) => {
    if (req.method === 'POST') {
      const id = req.url!.split('/').at(-2)!;
      if (persisted.has(id)) {
        res.writeHead(409).end('{}');
        return;
      }
      persisted.add(id);
      res.end('{"ok":');
      return;
    }
    if (req.url?.includes('/journal?')) {
      const entries = [
        decision,
        {
          ...decision,
          entryId: 'other-answer',
          payload: {...decision.payload, chosenOptionId: 'rejected'},
        },
        {...decision, entryId: 'expired', supersededByAttemptId: 2},
      ].filter(e => persisted.has(e.entryId));
      res.end(
        JSON.stringify({
          sessionId: 'here',
          entries,
          activeTurn: null,
          latestTurn: null,
          turns: [],
        }),
      );
      return;
    }
    const id = req.url?.split('/').at(-1);
    if (id === 'denied') res.writeHead(403).end('null');
    else if (id === 'missing') res.end('{}');
    else if (id === 'cut') res.end('{"session":');
    else
      res.end(
        JSON.stringify({
          session: {id: id === 'wrong' ? 'other' : id},
          messages: [],
          hostedApps: [],
          pins: [],
          diffs: [],
          consensusLog: [],
          collabFeed: [],
          board: {},
          specIR: {},
        }),
      );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {harnessless: {apiBaseUrl: 'http://127.0.0.1:' + addr.port}},
    });
    for (const id of ['cut', 'missing', 'wrong'])
      await assert.rejects(v4Api.getSession(id), {
        name: 'V4ApiError',
        status: 200,
        code: 'INVALID_RESPONSE',
      });
    await assert.rejects(v4Api.getSession('denied'), {
      name: 'V4ApiError',
      status: 403,
    });
    await assert.rejects(
      v4Api.resolveSessionDecision('here', 'question', {label: 'local'}),
      {name: 'V4ApiError', status: 200, code: 'INVALID_RESPONSE'},
    );
    assert.equal((await v4Api.getSession('here')).session.id, 'here');
    const store = new SessionStore();
    const input = {
      sessionId: 'here',
      entryId: 'lost',
      optionId: 'selected',
      label: 'local',
    };
    await store.resolveDecision(input);
    const pending = {
      ...decision,
      status: 'pending' as const,
      updatedAt: decision.createdAt,
      payload: {},
    };
    store.dispatchEvent({type: 'session.journal.entry', entry: pending});
    assert.deepEqual(store.getChannelState('here', 'main').entries, [decision]);
    for (const entryId of ['other-answer', 'expired', 'unknown'])
      await assert.rejects(store.resolveDecision({...input, entryId}));
    await assert.rejects(
      store.resolveDecision({...input, sessionId: 'foreign', entryId: 'other'}),
    );
    await assert.rejects(v4Api.getSessionJournal('foreign'), {
      code: 'INVALID_RESPONSE',
    });
    assert.equal(store.getChannelState('foreign', 'main').entries.length, 0);
  } finally {
    if (prior) Object.defineProperty(globalThis, 'window', prior);
    else Reflect.deleteProperty(globalThis, 'window');
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
