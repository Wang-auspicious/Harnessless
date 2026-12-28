import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  SessionJournalEntry,
  SessionTurnSnapshot,
} from '../../src/shared/session-journal-types.ts';
import {
  applySupersededAttempt,
  createOptimisticRetryState,
  isActiveTurnState,
  projectSessionTimeline,
  projectTurnWait,
  resolveThinkingCardExpanded,
  shouldAcceptJournalEntry,
  shouldAcceptTurnStateUpdate,
  upsertSessionJournalEntry,
} from '../../src/renderer/src/components/session/session-timeline-projection.ts';
import {
  formatToolLabel,
  inferToolDisplayKind,
} from '../../src/renderer/src/components/session/tool-label-catalog.ts';

function makeEntry(
  overrides: Partial<SessionJournalEntry> & {
    readonly seq: number;
    readonly kind: SessionJournalEntry['kind'];
    readonly payload: Record<string, unknown>;
  },
): SessionJournalEntry {
  const {seq, kind, payload, ...rest} = overrides;
  return {
    seq,
    entryId: `e-${seq}`,
    sessionId: 'sess-1',
    channelId: 'ch-1',
    turnId: 'turn-1',
    attemptId: kind === 'user_message' ? 0 : 1,
    kind,
    itemKey: `${kind}:${seq}`,
    status: 'completed',
    payload,
    supersededByAttemptId: null,
    createdAt: `2026-12-06T12:00:${String(seq).padStart(2, '0')}.000Z`,
    updatedAt: `2026-12-06T12:00:${String(seq).padStart(2, '0')}.000Z`,
    ...rest,
  };
}

function makeTurn(
  overrides: Partial<SessionTurnSnapshot> = {},
): SessionTurnSnapshot {
  return {
    sessionId: 'sess-1',
    channelId: 'ch-1',
    turnId: 'turn-1',
    sourcePostId: 'turn-1',
    attemptId: 1,
    state: 'running',
    modelLabel: 'glm-5.3-flash',
    provider: 'pi',
    startedAt: '2026-12-06T12:00:00.000Z',
    updatedAt: '2026-12-06T12:00:01.000Z',
    completedAt: null,
    elapsedMs: 1000,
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

test('host waits belong to one live attempt and overlapping receipts count only once', () => {
  const active = makeTurn({attemptId: 2});
  const host = (
    seq: number,
    end?: number,
    override: Partial<SessionJournalEntry> = {},
  ) =>
    makeEntry({
      kind: 'native_prompt',
      seq,
      attemptId: 2,
      status: end === undefined ? 'running' : 'completed',
      updatedAt: makeEntry({
        seq: end ?? seq,
        kind: 'native_prompt',
        payload: {},
      }).createdAt,
      payload: {
        prompt: {
          id: String(seq),
          sessionId: active.sessionId,
          source: 'host',
          toolName: 'thread_reassign',
          status: end === undefined ? 'pending' : 'answered',
        },
      },
      ...override,
    });
  const receipts = [
    host(6, 10),
    host(4, 8),
    host(11, 12),
    host(13, undefined, {turnId: 'older'}),
    host(14, undefined, {attemptId: 1}),
    host(15, undefined, {channelId: 'another'}),
    host(16, undefined, {sessionId: 'another'}),
    host(17, undefined, {supersededByAttemptId: 3}),
    host(18, undefined, {status: 'interrupted'}),
    host(19, undefined, {kind: 'decision_prompt', status: 'pending'}),
  ];
  const previous = projectTurnWait(active, receipts);
  assert.equal(previous.elapsedMs, 7000);
  assert.equal(previous.since, null);
  const waiting = host(20);
  assert.equal(
    projectTurnWait(active, [...receipts, waiting, host(21)]).since,
    Date.parse(waiting.createdAt),
  );
  assert.equal(
    projectTurnWait({...active, state: 'completed'}, [waiting]).since,
    null,
  );
});

test('strict monotonic seq order: tools after dispatch_notice never insert above it', () => {
  const entries: SessionJournalEntry[] = [
    makeEntry({
      seq: 1,
      kind: 'user_message',
      payload: {postId: 'turn-1', content: 'Refactor timeline'},
    }),
    makeEntry({
      seq: 2,
      kind: 'thinking',
      status: 'completed',
      payload: {text: 'Analyzing architecture and planning worker split.'},
    }),
    makeEntry({
      seq: 3,
      kind: 'tool_call',
      payload: {callId: 'c1', tool: 'Read', target: 'src/app.ts', ok: true},
    }),
    makeEntry({
      seq: 4,
      kind: 'tool_call',
      payload: {
        callId: 'c2',
        tool: 'plan_update',
        target: '3 phases',
        ok: true,
      },
    }),
    makeEntry({
      seq: 5,
      kind: 'dispatch_notice',
      payload: {
        runId: 'run-1',
        workers: 1,
        content: '已派发 1 条子线程，完成后继续汇总。',
      },
    }),
    makeEntry({
      seq: 6,
      kind: 'child_result',
      attemptId: 2,
      payload: {
        kind: 'worker_report',
        report: {
          threadId: 'th-1',
          title: 'Worker audit',
          summary: 'Verified all checks.',
          status: 'done',
        },
      },
    }),
    makeEntry({
      seq: 7,
      kind: 'tool_call',
      attemptId: 2,
      payload: {
        callId: 'c3',
        tool: 'thread_inspect_diff',
        target: 'th-1',
        ok: true,
      },
    }),
    makeEntry({
      seq: 8,
      kind: 'assistant_text',
      attemptId: 2,
      payload: {text: '全部变更已完成并验证通过。'},
    }),
  ];

  // Even if entries arrive shuffled, projection strictly sorts by seq ASC.
  const shuffled = [...entries].reverse();
  const blocks = projectSessionTimeline({
    entries: shuffled,
    activeTurn: null,
    latestTurn: makeTurn({attemptId: 2, state: 'completed'}),
    language: 'zh-CN',
  });

  assert.deepEqual(
    blocks.map(b => b.kind),
    [
      'user_message',
      'tool_batch',
      'dispatch_notice',
      'child_result',
      'tool_batch',
      'assistant_text',
    ],
  );
  // Thinking (seq 2) fuses cleanly into the adjacent tool batch (seq 3,4) in monotonic seq order.
  const firstBatch = blocks[1];
  assert.equal(firstBatch?.kind, 'tool_batch');
  assert.deepEqual(firstBatch.items[0]?.precedingThinking, [
    'Analyzing architecture and planning worker split.',
  ]);
  // First tool batch (seq 2..4) precedes dispatch_notice (seq 5); second tool batch (seq 7) stays strictly below it.
  const dispatchIdx = blocks.findIndex(b => b.kind === 'dispatch_notice');
  const childIdx = blocks.findIndex(b => b.kind === 'child_result');
  const lastToolIdx = blocks.map(b => b.kind).lastIndexOf('tool_batch');
  assert.ok(dispatchIdx < childIdx);
  assert.ok(childIdx < lastToolIdx);
  const seqs = blocks.map(b => b.seq);
  for (let i = 1; i < seqs.length; i++) {
    assert.ok(seqs[i]! > seqs[i - 1]!, `non-monotonic seq at index ${i}`);
  }
});

test('pre-tool assistant_text in same turn is marked intermediate, post-tool thinking fuses into tool_batch, and isolated top thinking stays standalone', () => {
  const entries: SessionJournalEntry[] = [
    makeEntry({
      seq: 1,
      kind: 'user_message',
      payload: {postId: 'turn-1', content: 'Inspect checklist'},
    }),
    makeEntry({
      seq: 2,
      kind: 'thinking',
      payload: {text: 'Read the files first.'},
    }),
    makeEntry({
      seq: 3,
      kind: 'assistant_text',
      payload: {postId: 'gop-1', text: '先读 checklist.md 和 README.md。'},
    }),
    makeEntry({
      seq: 4,
      kind: 'tool_call',
      payload: {callId: 'r1', tool: 'Read', target: 'checklist.md', ok: true},
    }),
    makeEntry({
      seq: 5,
      kind: 'thinking',
      payload: {text: 'Done verifying. Summarize findings.'},
    }),
    makeEntry({
      seq: 6,
      kind: 'assistant_text',
      payload: {postId: 'gop-1', text: '独立审查完成，共 4 条发现。'},
    }),
  ];
  const blocks = projectSessionTimeline({
    entries,
    activeTurn: null,
    latestTurn: makeTurn({attemptId: 1, state: 'completed'}),
    language: 'zh-CN',
  });
  // seq 2 thinking has assistant_text (seq 3) before tool (seq 4), so seq 2 stays standalone collapsed thinking;
  // seq 3 pre-tool text is marked intermediate; seq 5 post-tool thinking fuses onto seq 4 tool_batch via followingThinking; seq 6 is final answer.
  assert.deepEqual(
    blocks.map(b => b.kind),
    [
      'user_message',
      'thinking',
      'assistant_text',
      'tool_batch',
      'assistant_text',
    ],
  );
  assert.equal(
    blocks[2]?.kind === 'assistant_text' && blocks[2].intermediate,
    true,
  );
  assert.equal(blocks[3]?.kind, 'tool_batch');
  assert.deepEqual(blocks[3]?.items[0]?.followingThinking, [
    'Done verifying. Summarize findings.',
  ]);
  assert.equal(
    blocks[4]?.kind === 'assistant_text' && Boolean(blocks[4].intermediate),
    false,
  );
});

test('an interrupted decision survives a runtime restart without exposing a second attempt', () => {
  const question = makeEntry({
    seq: 1,
    kind: 'decision_prompt',
    status: 'pending',
    payload: {
      question: 'Select scope',
      options: [{id: 'pause', label: 'Pause'}],
    },
  });
  for (const errorKind of [
    'runtime_restarted',
    'user_stopped',
    'transient_error',
  ] as const) {
    const failed = errorKind === 'transient_error';
    const state = failed ? 'failed' : 'interrupted';
    const blocks = projectSessionTimeline({
      activeTurn: null,
      latestTurn: makeTurn({state, errorKind}),
      language: 'zh-CN',
      entries: [
        question,
        makeEntry({
          seq: 2,
          kind: failed ? 'turn_error' : 'turn_interrupted',
          status: state,
          payload: {reason: errorKind, errorKind, retryable: true},
        }),
      ],
    });
    assert.equal(
      blocks.some(b => b.kind === 'decision_prompt'),
      errorKind === 'runtime_restarted',
    );
    assert.equal(
      blocks.find(b => b.kind === 'turn_notice')?.canRetry,
      errorKind !== 'runtime_restarted',
    );
  }
});

test('superseded attempts and optimistic retry hide old error card and activate stop state', () => {
  const initialEntries: SessionJournalEntry[] = [
    makeEntry({
      seq: 1,
      kind: 'user_message',
      payload: {postId: 'turn-1', content: 'Fix bug'},
    }),
    makeEntry({
      seq: 2,
      kind: 'turn_interrupted',
      attemptId: 1,
      status: 'interrupted',
      payload: {
        reason: 'Turn interrupted by user',
        errorKind: 'user_stopped',
        retryable: true,
      },
    }),
  ];

  const interruptedTurn = makeTurn({
    attemptId: 1,
    state: 'interrupted',
    errorKind: 'user_stopped',
  });

  const beforeRetry = projectSessionTimeline({
    entries: initialEntries,
    activeTurn: null,
    latestTurn: interruptedTurn,
    language: 'zh-CN',
  });
  assert.equal(beforeRetry.length, 2);
  assert.equal(beforeRetry[1]?.kind, 'turn_notice');
  assert.equal(
    beforeRetry[1]?.kind === 'turn_notice' && beforeRetry[1].canRetry,
    true,
  );
  assert.equal(isActiveTurnState(interruptedTurn.state), false);

  const optimistic = createOptimisticRetryState({
    currentTurn: interruptedTurn,
    sessionId: 'sess-1',
    channelId: 'ch-1',
    turnId: 'turn-1',
    sourcePostId: 'turn-1',
    failedAttemptId: 1,
    modelLabel: 'glm-5.3-flash',
  });

  assert.equal(optimistic.turn.attemptId, 2);
  assert.equal(optimistic.turn.state, 'running');
  assert.equal(isActiveTurnState(optimistic.turn.state), true);

  const afterSuperseded = applySupersededAttempt(
    initialEntries,
    optimistic.supersededEvent,
  );
  const afterRetry = projectSessionTimeline({
    entries: afterSuperseded,
    activeTurn: optimistic.turn,
    latestTurn: optimistic.turn,
    language: 'zh-CN',
  });
  // User message preserved; old interrupted retry notice immediately disappears.
  assert.deepEqual(
    afterRetry.map(b => b.kind),
    ['user_message'],
  );
});

test('retry retains prior work in order without reviving prompts or treating progress as an answer', () => {
  const history = [
    makeEntry({seq: 1, kind: 'user_message', payload: {content: 'Continue'}}),
    makeEntry({seq: 2, kind: 'assistant_text', payload: {text: 'Checking'}}),
    makeEntry({seq: 3, kind: 'tool_call', payload: {tool: 'read'}}),
    makeEntry({
      seq: 4,
      kind: 'assistant_text',
      status: 'failed',
      payload: {text: 'Partial'},
    }),
    makeEntry({
      seq: 5,
      kind: 'native_prompt',
      payload: {prompt: {id: 'obsolete'}},
    }),
    makeEntry({
      seq: 6,
      kind: 'turn_error',
      status: 'failed',
      payload: {reason: 'Timeout'},
    }),
  ];
  const failed = projectSessionTimeline({
    entries: history,
    activeTurn: null,
    language: 'en',
  });
  assert.ok(
    failed.filter(b => b.kind === 'assistant_text').every(b => b.intermediate),
  );
  const {turn, supersededEvent} = createOptimisticRetryState({
    currentTurn: makeTurn({state: 'failed'}),
    sessionId: 'sess-1',
    channelId: 'ch-1',
    turnId: 'turn-1',
    sourcePostId: 'turn-1',
  });
  const entries = [
    ...applySupersededAttempt(history, supersededEvent),
    makeEntry({
      seq: 7,
      kind: 'assistant_text',
      attemptId: 2,
      status: 'streaming',
      payload: {text: 'Continuing'},
    }),
  ];
  const live = projectSessionTimeline({
    entries,
    activeTurn: turn,
    supersededByTurn: new Map([['turn-1', 1]]),
    language: 'en',
  });
  assert.deepEqual(
    live.map(b => b.seq),
    [1, 2, 3, 4, 7],
  );
  assert.deepEqual(
    live.filter(b => b.kind === 'assistant_text').map(b => b.intermediate),
    [true, true, true],
  );
  const saved = projectSessionTimeline({
    entries: [...entries.slice(0, -1), {...entries[6]!, status: 'completed'}],
    activeTurn: null,
    latestTurn: makeTurn({attemptId: 2, state: 'completed'}),
    language: 'en',
  });
  assert.deepEqual(
    saved
      .filter(b => b.kind === 'assistant_text' && !b.intermediate)
      .map(b => b.seq),
    [7],
  );
  assert.deepEqual(
    saved.map(b => b.seq),
    [1, 2, 3, 4, 7],
  );
});

test('stale SSE events never resurrect finished turns or re-inject superseded attempts', () => {
  const completedTurn = makeTurn({attemptId: 2, state: 'completed'});
  const staleHeartbeat = makeTurn({attemptId: 2, state: 'running'});
  const olderAttemptRunning = makeTurn({attemptId: 1, state: 'running'});
  const newerRetryRunning = makeTurn({attemptId: 3, state: 'running'});

  assert.equal(
    shouldAcceptTurnStateUpdate(completedTurn, staleHeartbeat),
    false,
  );
  assert.equal(
    shouldAcceptTurnStateUpdate(completedTurn, olderAttemptRunning),
    false,
  );
  assert.equal(
    shouldAcceptTurnStateUpdate(completedTurn, newerRetryRunning),
    true,
  );

  const runningAttempt2 = makeTurn({attemptId: 2, state: 'running'});
  const staleToolAttempt1 = makeEntry({
    seq: 10,
    kind: 'tool_call',
    attemptId: 1,
    status: 'running',
    payload: {callId: 'old', tool: 'Read', target: 'a.ts'},
  });
  const lateStreamingChunk = makeEntry({
    seq: 11,
    kind: 'thinking',
    attemptId: 2,
    status: 'streaming',
    payload: {text: 'late delta'},
  });

  assert.equal(
    shouldAcceptJournalEntry(runningAttempt2, staleToolAttempt1),
    false,
  );
  assert.equal(
    shouldAcceptJournalEntry(completedTurn, lateStreamingChunk),
    false,
  );

  const merged = upsertSessionJournalEntry(
    [makeEntry({seq: 2, kind: 'assistant_text', payload: {text: 'a'}})],
    makeEntry({seq: 1, kind: 'user_message', payload: {content: 'hi'}}),
  );
  assert.deepEqual(
    merged.map(e => e.seq),
    [1, 2],
  );
});

test('all host orchestration and native tools produce clear non-empty labels without bare dispatch text', () => {
  const tools = [
    'Read',
    'Edit',
    'Write',
    'Bash',
    'Glob',
    'Grep',
    'WebFetch',
    'plan_update',
    'thread_spawn',
    'thread_steer',
    'thread_list_status',
    'thread_inspect_diff',
    'thread_inspect_trace',
    'thread_audit_turn',
    'thread_read_report',
    'thread_fanout_subagents',
    'decision_ask',
    'repo_inspect',
    'start_session',
    'turn_wrap_up',
  ];

  const bannedBare = new Set([
    '已派发',
    '未能派发',
    '正在派发',
    'Dispatched',
    'Failed to dispatch',
    'Dispatching',
  ]);

  for (const name of tools) {
    for (const lang of ['zh-CN', 'en'] as const) {
      for (const state of ['busy', 'done', 'failed'] as const) {
        const input = {name, state};
        const kind = inferToolDisplayKind(input);
        const formatted = formatToolLabel(input, kind, lang);
        assert.ok(
          formatted.verb.trim().length > 0,
          `empty verb for ${name} (${lang}/${state})`,
        );
        if (!formatted.summary.trim()) {
          assert.equal(
            bannedBare.has(formatted.verb.trim()),
            false,
            `bare generic dispatch label "${formatted.verb}" for ${name} (${lang}/${state})`,
          );
        }
      }
    }
  }
});

test('thinking card auto-collapses when streaming finishes and respects manual toggle', () => {
  // Auto-expanded while streaming, auto-collapsed once finished.
  assert.equal(resolveThinkingCardExpanded(true, null), true);
  assert.equal(resolveThinkingCardExpanded(false, null), false);
  // Respects explicit user toggle.
  assert.equal(resolveThinkingCardExpanded(false, true), true);
  assert.equal(resolveThinkingCardExpanded(true, false), false);

  // Projection sets isStreaming=false when entry completes or turn is not running.
  const streamingEntry = makeEntry({
    seq: 2,
    kind: 'thinking',
    status: 'streaming',
    payload: {text: 'Working through steps...'},
  });
  const whileRunning = projectSessionTimeline({
    entries: [streamingEntry],
    activeTurn: makeTurn({state: 'running'}),
    language: 'zh-CN',
  });
  assert.equal(
    whileRunning[0]?.kind === 'thinking' && whileRunning[0].isStreaming,
    true,
  );

  const afterCompleted = projectSessionTimeline({
    entries: [{...streamingEntry, status: 'completed'}],
    activeTurn: null,
    latestTurn: makeTurn({state: 'completed'}),
    language: 'zh-CN',
  });
  assert.equal(
    afterCompleted[0]?.kind === 'thinking' && afterCompleted[0].isStreaming,
    false,
  );
});
