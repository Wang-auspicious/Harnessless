import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';
import type {
  CollabPostRecord,
  UnifiedThreadEventItem,
  UnifiedThreadProjection,
} from '../../src/renderer/src/api/v4-types.ts';
import type {
  BotSidebarBotSummary,
  BotSidebarGroupSummary,
} from '../../src/shared/bot-group.ts';
import type {
  SessionJournalEntry,
  SessionTurnSnapshot,
} from '../../src/shared/session-journal-types.ts';
import type {NativeProviderPrompt} from '../../src/shared/native-provider-prompt.ts';
import {
  projectSessionTimeline,
  projectThreadEventsToTimeline,
} from '../../src/renderer/src/components/session/session-timeline-projection.ts';

function makePost(overrides: Partial<CollabPostRecord>): CollabPostRecord {
  return {
    id: 'post-1',
    sessionId: 'sess-1',
    channelId: 'ch-1',
    parentPostId: null,
    authorId: 'user',
    authorName: 'You',
    authorKind: 'human',
    authorAvatar: '',
    authorColor: '',
    modelLabel: '',
    content: '继续',
    attachments: [],
    mentions: [],
    reactions: [],
    threadStatus: 'open',
    resolvedBy: null,
    createdAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

function makeEntry(
  overrides: Partial<SessionJournalEntry> &
    Pick<SessionJournalEntry, 'entryId' | 'seq' | 'kind'>,
): SessionJournalEntry {
  return {
    sessionId: 'sess-1',
    channelId: 'ch-1',
    turnId: 'turn-1',
    attemptId: 1,
    itemKey: `item-${overrides.entryId}`,
    status: 'completed',
    supersededByAttemptId: null,
    payload: {},
    createdAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

function makeTurn(
  overrides: Partial<SessionTurnSnapshot> = {},
): SessionTurnSnapshot {
  return {
    sessionId: 'sess-1',
    channelId: 'ch-1',
    turnId: 'turn-1',
    sourcePostId: 'post-1',
    attemptId: 1,
    state: 'running',
    modelLabel: 'codex · gpt-6-luna',
    provider: 'codex',
    startedAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-06T10:00:01.000Z',
    completedAt: null,
    elapsedMs: 1000,
    errorReason: null,
    errorKind: null,
    activeToolCount: 0,
    activeToolName: null,
    waitingRunId: null,
    waitingChildrenCount: 0,
    stepCount: 1,
    errorCount: 0,
    ...overrides,
  };
}

function makePrompt(
  overrides: Partial<NativeProviderPrompt> = {},
): NativeProviderPrompt {
  return {
    id: 'prompt-1',
    provider: 'pi',
    toolName: 'bash',
    title: 'Allow running database migration?',
    detail: 'npm run migrate',
    questions: [],
    status: 'pending',
    ...overrides,
  };
}

function makeThread(): UnifiedThreadProjection {
  return {
    threadId: 'th-1',
    source: 'chief',
    threadKind: 'engineering',
    sessionId: 'sess-1',
    sourceSessionId: 'sess-1',
    sourcePostId: 'post-1',
    rootPostId: null,
    repoId: 'repo-1',
    repoLabel: 'app',
    botId: 'core-builder',
    botName: 'Builder',
    vendorBrand: 'codex',
    modelLabel: 'gpt-6-luna',
    title: 'Run migration',
    goal: 'Apply migration',
    mode: 'edit',
    priority: 'medium',
    status: 'awaiting_human',
    activeTool: null,
    activeOperation: null,
    lastSummary: '',
    error: null,
    branch: null,
    worktreePath: null,
    terminalId: null,
    parentThreadId: null,
    colorToken: 'sage',
    eventCount: 2,
    unread: false,
    isStalled: false,
    heartbeatAt: '2026-12-06T10:00:05.000Z',
    createdAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-06T10:00:05.000Z',
  };
}

test('A failed thread has one retry target across worker events, snapshot and steer errors', () => {
  const thread = {
    ...makeThread(),
    status: 'failed' as const,
    error: 'worker failed',
  };
  const events = [
    'worker-failed',
    'steer',
    'turn-notice',
    'worker-failed',
    'worker-end',
  ].map((kind, index) => ({
    id: String(index),
    threadId: thread.threadId,
    kind,
    summary: kind === 'steer' ? 'Continue' : 'worker failed',
    data: {isError: kind === 'worker-end'},
    createdAt: thread.updatedAt,
  }));
  const notices = (steerError: string) =>
    projectThreadEventsToTimeline({
      thread,
      events,
      steerError,
      language: 'zh-CN',
    })
      .blocks.filter(b => b.kind === 'turn_notice')
      .map(b => [b.notice.details, b.canRetry]);
  assert.deepEqual(notices('worker failed'), [
    ['worker failed', false],
    ['worker failed', true],
  ]);
  assert.deepEqual(notices('request rejected'), [
    ['worker failed', false],
    ['worker failed', false],
    ['request rejected', true],
  ]);
});

test('#027 projectThreadEventsToTimeline clears resolved pendingNativePrompt while keeping other pending prompts', () => {
  const thread = makeThread();
  const p1Pending = makePrompt({id: 'p1', status: 'pending'});
  const p1Resolved = makePrompt({
    id: 'p1',
    status: 'answered',
    decision: 'allow',
  });
  const p2Pending = makePrompt({
    id: 'p2',
    title: 'Second confirmation',
    status: 'pending',
  });

  const events: UnifiedThreadEventItem[] = [
    {
      id: 'ev-1',
      threadId: 'th-1',
      kind: 'native-prompt',
      summary: 'Pending p1',
      data: {prompt: p1Pending},
      createdAt: '2026-12-06T10:00:01.000Z',
    },
    {
      id: 'ev-2',
      threadId: 'th-1',
      kind: 'native-prompt',
      summary: 'Resolved p1',
      data: {prompt: p1Resolved},
      createdAt: '2026-12-06T10:00:02.000Z',
    },
  ];

  const afterResolved = projectThreadEventsToTimeline({
    thread,
    events,
    language: 'en',
  });
  assert.equal(afterResolved.pendingNativePrompt, undefined);
  assert.ok(
    afterResolved.blocks.some(
      b =>
        b.kind === 'native_prompt' &&
        b.prompt.id === 'p1' &&
        b.prompt.status === 'answered',
    ),
  );

  const withSecondPending = projectThreadEventsToTimeline({
    thread,
    events: [
      ...events,
      {
        id: 'ev-3',
        threadId: 'th-1',
        kind: 'native-prompt',
        summary: 'Pending p2',
        data: {prompt: p2Pending},
        createdAt: '2026-12-06T10:00:03.000Z',
      },
    ],
    language: 'en',
  });
  assert.equal(withSecondPending.pendingNativePrompt?.id, 'p2');
});

test('an unmatched historical receipt stays before the next failed request', () => {
  const blocks = projectSessionTimeline({
    entries: [
      makeEntry({
        seq: 1,
        entryId: 'start',
        kind: 'user_message',
        payload: {content: 'dispatch'},
      }),
      makeEntry({
        seq: 2,
        entryId: 'request',
        kind: 'user_message',
        turnId: 'next',
        createdAt: '2026-12-14T05:39:04.364Z',
        payload: {content: 'continue'},
      }),
      makeEntry({
        seq: 3,
        entryId: 'fail',
        kind: 'turn_error',
        turnId: 'next',
        createdAt: '2026-12-14T05:39:05.068Z',
        payload: {reason: 'already has an active writer'},
      }),
    ],
    posts: [
      makePost({
        id: 'receipt',
        authorKind: 'agent',
        content: 'Dispatched',
        createdAt: '2026-12-12T06:30:55.849Z',
      }),
    ],
    activeTurn: null,
    latestTurn: null,
    language: 'en',
  });
  assert.deepEqual(
    blocks.map(b => b.kind),
    ['user_message', 'legacy_post', 'user_message', 'turn_notice'],
  );
  assert.ok(blocks[1]?.kind === 'legacy_post' && blocks[1].historical);
});

test('#028 preserves repeated short legacy user posts and gates canRetry on completed turns and retryable:false', () => {
  const repeatedBlocks = projectSessionTimeline({
    entries: [
      makeEntry({
        entryId: 'e-u2',
        seq: 1,
        turnId: 'turn-2',
        kind: 'user_message',
        payload: {postId: 'post-2', content: '继续'},
        createdAt: '2026-12-06T10:05:00.000Z',
      }),
    ],
    posts: [
      makePost({
        id: 'post-1',
        content: '继续',
        createdAt: '2026-12-06T10:00:00.000Z',
      }),
      makePost({
        id: 'post-2',
        content: '继续',
        createdAt: '2026-12-06T10:05:00.000Z',
      }),
    ],
    activeTurn: null,
    latestTurn: null,
    language: 'zh-CN',
  });
  const legacyCount = repeatedBlocks.filter(
    b => b.kind === 'legacy_post' && b.post.id === 'post-1',
  ).length;
  const journalCount = repeatedBlocks.filter(
    b => b.kind === 'user_message' && b.postId === 'post-2',
  ).length;
  assert.equal(legacyCount, 1);
  assert.equal(journalCount, 1);

  const quota = projectSessionTimeline({
    entries: [
      makeEntry({
        entryId: 'provider-quota',
        seq: 1,
        attemptId: 4,
        kind: 'turn_error',
        payload: {
          reason:
            'Model gateway: codex · gpt-6-luna (You’ve hit your usage limit.)',
          errorKind: 'transport_unavailable',
          retryable: false,
        },
      }),
    ],
    activeTurn: null,
    latestTurn: makeTurn({state: 'failed', attemptId: 4}),
    language: 'en',
  }).find(block => block.kind === 'turn_notice');
  assert.equal(quota?.notice.kind, 'usage_limit');
  assert.equal(quota?.canRetry, true);

  const nonRetryableBlocks = projectSessionTimeline({
    entries: [
      makeEntry({
        entryId: 'e-err-1',
        seq: 1,
        kind: 'turn_error',
        payload: {reason: 'Fatal policy violation', retryable: false},
      }),
    ],
    activeTurn: null,
    latestTurn: makeTurn({
      state: 'failed',
      completedAt: '2026-12-06T10:00:01.000Z',
    }),
    language: 'en',
  });
  const errNotice = nonRetryableBlocks.find(b => b.kind === 'turn_notice');
  assert.ok(errNotice && errNotice.kind === 'turn_notice');
  assert.equal(errNotice.canRetry, false);

  const completedBlocks = projectSessionTimeline({
    entries: [
      makeEntry({
        entryId: 'e-err-2',
        seq: 1,
        kind: 'turn_error',
        payload: {reason: 'Transient hiccup', retryable: true},
      }),
    ],
    activeTurn: null,
    latestTurn: makeTurn({
      state: 'completed',
      updatedAt: '2026-12-06T10:00:02.000Z',
      completedAt: '2026-12-06T10:00:02.000Z',
      elapsedMs: 2000,
    }),
    language: 'en',
  });
  const completedNotice = completedBlocks.find(b => b.kind === 'turn_notice');
  assert.ok(completedNotice && completedNotice.kind === 'turn_notice');
  assert.equal(completedNotice.canRetry, false);
});

test('#021 #022 #026 #037 #039 UI component and pure-helper invariants', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'stageb-batch2-invariants-'));
  try {
    const outfile = join(directory, 'bundle.cjs');
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
        import {createElement} from 'react';
        import {renderToStaticMarkup} from 'react-dom/server';
        import {SessionActionButton} from './src/renderer/src/components/session/SessionComposer.tsx';
        import {computeTurnElapsedSeconds} from './src/renderer/src/components/session/SessionTimeline.tsx';
        import {SessionTurnView} from './src/renderer/src/components/session/SessionTurnView.tsx';
        import {
          clearStoppedGroupBotActivity,
          selectCollapsedSidebarBots,
        } from './src/renderer/src/components/v4/bots/SidebarBotsSection.tsx';

        export {
          computeTurnElapsedSeconds,
          clearStoppedGroupBotActivity,
          selectCollapsedSidebarBots,
        };
        export const renderStopButton = props =>
          renderToStaticMarkup(createElement(SessionActionButton, props));
        export const renderTurnBlock = props =>
          renderToStaticMarkup(createElement(SessionTurnView, props));
      `,
      },
      outfile,
      platform: 'node',
      format: 'cjs',
      bundle: true,
      jsx: 'automatic',
      loader: {'.css': 'empty', '.svg': 'dataurl'},
      banner: {
        js: 'const __viteGlob = () => ({}); if (typeof globalThis.sessionStorage === "undefined") { globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }; }',
      },
      define: {'import.meta.glob': '__viteGlob'},
    });

    const mod = createRequire(import.meta.url)(outfile) as {
      readonly computeTurnElapsedSeconds: (
        turn: SessionTurnSnapshot | null,
        nowMs: number,
      ) => number;
      readonly clearStoppedGroupBotActivity: (
        prev: Readonly<Record<string, string>>,
        ev: Readonly<Record<string, unknown>>,
        groups: readonly BotSidebarGroupSummary[],
      ) => Readonly<Record<string, string>>;
      readonly selectCollapsedSidebarBots: (
        bots: readonly BotSidebarBotSummary[],
      ) => readonly BotSidebarBotSummary[];
      readonly renderStopButton: (props: Record<string, unknown>) => string;
      readonly renderTurnBlock: (props: Record<string, unknown>) => string;
    };

    // #021: Running + empty draft stop button is ready (not quiet)
    const stopHtml = mod.renderStopButton({
      isRunning: true,
      canSend: false,
      language: 'en',
      onStop: () => {},
    });
    assert.match(stopHtml, /mpw-primary is-stop is-ready/);
    assert.doesNotMatch(stopHtml, /is-quiet/);

    // #022: Retried turn (attemptId > 1) computes elapsed from elapsedMs + updatedAt, not old startedAt
    const retriedTurn = makeTurn({
      attemptId: 2,
      state: 'running',
      startedAt: '2026-12-06T09:50:00.000Z', // 10 minutes earlier
      updatedAt: '2026-12-06T10:00:00.000Z',
      elapsedMs: 2000,
    });
    const elapsedSec = mod.computeTurnElapsedSeconds(
      retriedTurn,
      Date.parse('2026-12-06T10:00:04.000Z'),
    );
    assert.equal(elapsedSec, 6);

    // #026: Pending native_prompt renders interactive NativeProviderPromptCard without legacy class prefix
    const pendingPromptHtml = mod.renderTurnBlock({
      block: {
        kind: 'native_prompt',
        key: 'np-1',
        seq: 1,
        prompt: makePrompt({status: 'pending'}),
      },
      language: 'en',
      busy: false,
    });
    assert.match(
      pendingPromptHtml,
      /data-testid="native-provider-prompt-card"/,
    );
    assert.match(pendingPromptHtml, /Allow once/);
    assert.doesNotMatch(pendingPromptHtml, /native-provider-receipt/);

    const resolvedPromptHtml = mod.renderTurnBlock({
      block: {
        kind: 'native_prompt',
        key: 'np-2',
        seq: 2,
        prompt: makePrompt({status: 'answered', decision: 'allow'}),
      },
      language: 'en',
      busy: false,
    });
    assert.match(resolvedPromptHtml, /native-provider-receipt/);
    assert.doesNotMatch(
      resolvedPromptHtml,
      /data-testid="native-provider-prompt-card"/,
    );

    // #037: Pure Journal mode (block.post === undefined) still renders renderMessageActions
    const userActionHtml = mod.renderTurnBlock({
      block: {
        kind: 'user_message',
        key: 'u-1',
        seq: 1,
        turnId: 't-1',
        postId: 'p-1',
        content: 'Hello bot',
        createdAt: '2026-12-06T10:00:00.000Z',
      },
      language: 'en',
      busy: false,
      renderMessageActions: (post: CollabPostRecord) =>
        `<actions:${post.id}:${post.authorKind}>`,
    });
    assert.match(userActionHtml, /&lt;actions:p-1:human&gt;/);

    const assistantActionHtml = mod.renderTurnBlock({
      block: {
        kind: 'assistant_text',
        key: 'a-1',
        seq: 2,
        turnId: 't-1',
        attemptId: 1,
        text: 'Bot reply',
        intermediate: false,
        createdAt: '2026-12-06T10:00:01.000Z',
      },
      language: 'en',
      busy: false,
      renderMessageActions: (post: CollabPostRecord) =>
        `<actions:${post.id}:${post.authorKind}>`,
    });
    assert.match(assistantActionHtml, /&lt;actions:a-1:agent&gt;/);

    // #039: Stopping one group clears only its bots; collapsed list without chief has no duplicates
    const groups: BotSidebarGroupSummary[] = [
      {
        groupId: 'grp-alpha',
        name: 'Alpha',
        replyMode: 'all',
        memberBotIds: ['bot-a', 'bot-b'],
        activeTurnCount: 1,
        signal: null,
        latestPreview: '',
        updatedAt: '2026-12-06T10:00:00.000Z',
      },
    ];
    const remaining = mod.clearStoppedGroupBotActivity(
      {'bot-a': 'Working', 'bot-b': 'Testing', 'bot-c': 'Still running'},
      {groupId: 'grp-alpha'},
      groups,
    );
    assert.deepEqual(remaining, {'bot-c': 'Still running'});

    const homeRemaining = mod.clearStoppedGroupBotActivity(
      {'bot-c': 'Still running', 'bot-d': 'Reviewing'},
      {groupId: 'home-bot-c'},
      groups,
    );
    assert.deepEqual(homeRemaining, {'bot-d': 'Reviewing'});

    const nonChiefBots: BotSidebarBotSummary[] = [
      'bot-1',
      'bot-2',
      'bot-3',
    ].map(botId => ({
      botId,
      name: botId,
      kind: 'worker',
      avatar: null,
      avatarColor: '#4f46e5',
      avatarOutfit: null,
      paused: false,
      primaryCli: 'codex',
      model: 'gpt-6-luna',
      workingCount: 0,
      attentionCount: 0,
      unreadCount: 0,
      signal: null,
      latestPreview: '',
      updatedAt: '2026-12-06T10:00:00.000Z',
      runningWorkers: [],
      finishedWorkers: [],
      runningTotal: 0,
      finishedTotal: 0,
    }));
    const collapsed = mod.selectCollapsedSidebarBots(nonChiefBots);
    const ids = collapsed.map(b => b.botId);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(ids.length, 3);
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});
