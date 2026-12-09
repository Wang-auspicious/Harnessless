import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatForkSessionId,
  formatProjectSessionId,
  formatSessionId,
  isForkSessionId,
  isProjectSessionId,
} from '../../src/shared/session-id-prefixes.ts';
import {compactToolInputForJournal} from '../../src/shared/tool-description-fields.ts';
import {chiefToolOutput} from '../../src/main/bots/chief-tool-display.ts';
import {
  buildConversationBreadcrumbSegments,
  type BuildConversationBreadcrumbInput,
} from '../../src/renderer/src/components/v4/conversation-breadcrumb-model.ts';
import {projectSessionTimeline} from '../../src/renderer/src/components/session/session-timeline-projection.ts';
import type {SessionJournalEntry} from '../../src/shared/session-journal-types.ts';
import type {
  MasterSession,
  UnifiedThreadProjection,
} from '../../src/renderer/src/api/v4-types.ts';
import {
  botHomeRoomId,
  parseBotHomeRoomId,
  type BotSidebarSummaryPayload,
} from '../../src/shared/bot-group.ts';

function makeSession(overrides: Partial<MasterSession> = {}): MasterSession {
  return {
    id: 'session-proj-1',
    title: 'repo-software-factory',
    projectName: 'repo-software-factory',
    mode: 'solo',
    executionMode: 'auto',
    workspacePath: 'C:/tmp/repo-software-factory',
    sessionKind: 'workspace',
    hubId: 'hub-1',
    repoId: 'repo-1',
    stage: 'executing',
    term: 1,
    crPassed: false,
    activePlanId: null,
    createdAt: '2026-12-09T01:00:00.000Z',
    updatedAt: '2026-12-09T02:00:00.000Z',
    ...overrides,
  };
}

function makeThread(
  overrides: Partial<UnifiedThreadProjection> = {},
): UnifiedThreadProjection {
  return {
    threadId: 'chief-worker-1',
    sessionId: 'session-proj-1',
    source: 'chief',
    title: '核查 persistent-cli 三家适配器',
    repoLabel: 'repo-software-factory',
    branch: null,
    status: 'done',
    completed: true,
    isStalled: false,
    botId: 'architect-lead',
    botName: '架构与规格 Bot',
    modelLabel: 'pi · opencode-go/glm-5.3-flash',
    lastSummary: '已完成核查',
    updatedAt: '2026-12-09T02:05:00.000Z',
    createdAt: '2026-12-09T02:01:00.000Z',
    ...overrides,
  } as UnifiedThreadProjection;
}

const noopHandlers: Pick<
  BuildConversationBreadcrumbInput,
  | 'onOpenChiefInbox'
  | 'onOpenBotManager'
  | 'onSelectSession'
  | 'onNewProjectConversation'
  | 'onOpenBotHome'
  | 'onOpenBotGroup'
  | 'onOpenThread'
> = {
  onOpenChiefInbox: () => {},
  onOpenBotManager: () => {},
  onSelectSession: () => {},
  onNewProjectConversation: () => {},
  onOpenBotHome: () => {},
  onOpenBotGroup: () => {},
  onOpenThread: () => {},
};

test('session ID prefixes avoid version numbers while remaining backward-compatible', () => {
  const forkId = formatForkSessionId('abc-123', false);
  const inboxForkId = formatForkSessionId('abc-123', true);
  const projId = formatProjectSessionId('xyz-789');
  const sessId = formatSessionId('base-1');

  assert.equal(forkId, 'fork-abc-123');
  assert.equal(inboxForkId, 'inbox-fork-abc-123');
  assert.equal(projId, 'project-chat-xyz-789');
  assert.equal(sessId, 'session-base-1');
  assert.ok(!forkId.includes('v4'));
  assert.ok(!projId.includes('v4'));
  assert.ok(!sessId.includes('v4'));

  assert.equal(isForkSessionId(forkId), true);
  assert.equal(isForkSessionId(inboxForkId), true);
  assert.equal(isForkSessionId('v4fork-legacy'), true);
  assert.equal(isProjectSessionId(projId), true);
  assert.equal(isProjectSessionId('v4project-legacy'), true);
});

test('multi-level breadcrumb lists only project-opened bots, groups, direct threads sorted by 4-color activity lamp, and preserves fork lineage', () => {
  const masterSession = makeSession();
  const forkedWorkerSession = makeSession({
    id: 'fork-worker-copy',
    title: '核查 persistent-cli 三家适配器 (fork)',
    forkParentSessionId: masterSession.id,
    forkSourceThreadId: 'chief-worker-1',
    updatedAt: '2026-12-09T02:10:00.000Z',
  });
  const workerArch = makeThread();
  const workerMasterDirect = makeThread({
    threadId: 'chief-direct-1',
    title: '主控直属核查',
    botId: 'chief-supervisor',
    botName: '管家',
    status: 'running',
    completed: false,
    updatedAt: '2026-12-09T02:06:00.000Z',
  });
  const summary: BotSidebarSummaryPayload = {
    bots: [
      {
        botId: 'chief-supervisor',
        name: '管家',
        kind: 'chief',
        avatar: '🐧',
        avatarColor: '#111',
        avatarOutfit: null,
        paused: false,
        signal: null,
        attentionCount: 0,
        unreadCount: 0,
        workingCount: 0,
        latestPreview: '',
        updatedAt: '2026-12-09T02:00:00.000Z',
        runningWorkers: [],
        finishedWorkers: [],
        runningTotal: 0,
        finishedTotal: 0,
      },
      {
        botId: 'architect-lead',
        name: '架构与规格 Bot',
        kind: 'specialist',
        avatar: '📐',
        avatarColor: '#2563eb',
        avatarOutfit: null,
        paused: false,
        signal: null,
        attentionCount: 0,
        unreadCount: 0,
        workingCount: 0,
        latestPreview: '',
        updatedAt: '2026-12-09T02:05:00.000Z',
        homeProjectPath: 'C:\\tmp\\repo-software-factory',
        openedProjectPaths: ['C:\\tmp\\repo-software-factory'],
        runningWorkers: [],
        finishedWorkers: [
          {
            threadId: 'chief-worker-1',
            sessionId: masterSession.id,
            title: workerArch.title,
            status: 'done',
            projectName: 'repo-software-factory',
            branch: null,
            updatedAt: workerArch.updatedAt,
            needsAttention: false,
            active: false,
          },
        ],
        runningTotal: 0,
        finishedTotal: 1,
      },
      {
        botId: 'unopened-qa',
        name: '未打开的 QA Bot',
        kind: 'specialist',
        avatar: '🧪',
        avatarColor: '#16a34a',
        avatarOutfit: null,
        paused: false,
        signal: null,
        attentionCount: 0,
        unreadCount: 0,
        workingCount: 0,
        latestPreview: '',
        updatedAt: '2026-12-09T01:00:00.000Z',
        openedProjectPaths: ['C:\\tmp\\other-project'],
        runningWorkers: [],
        finishedWorkers: [],
        runningTotal: 0,
        finishedTotal: 0,
      },
    ],
    groups: [
      {
        groupId: 'grp-1',
        name: '跨模块边界收敛讨论',
        replyMode: 'all',
        memberBotIds: ['architect-lead'],
        projectPath: 'C:/tmp/repo-software-factory',
        activeTurnCount: 0,
        signal: 'attention',
        latestPreview: '',
        updatedAt: '2026-12-09T02:04:00.000Z',
      },
      {
        groupId: 'grp-other',
        name: '其他项目讨论组',
        replyMode: 'all',
        memberBotIds: ['unopened-qa'],
        projectPath: 'C:/tmp/other-project',
        activeTurnCount: 0,
        signal: null,
        latestPreview: '',
        updatedAt: '2026-12-09T02:09:00.000Z',
      },
    ],
    totals: {totalBots: 3, totalGroups: 2, attention: 0, unread: 0, working: 0},
  };

  // 1) Scheme A Project perspective at Master Chat: Project is root (no dead Chief root)
  const atMaster = buildConversationBreadcrumbSegments({
    ...noopHandlers,
    activeView: {kind: 'master_chat', session: masterSession},
    sessions: [masterSession, forkedWorkerSession],
    liveThreads: [workerArch, workerMasterDirect],
    botSidebarSummary: summary,
    language: 'zh-CN',
  });
  assert.deepEqual(
    atMaster.map(s => s.kind),
    ['project', 'master_chat', 'explorer'],
  );
  assert.equal(atMaster[1]!.label, '主聊天');
  const level3Items = atMaster[2]!.items ?? [];
  // Excludes unopened bots and persistent groups; sorts running -> idle
  assert.deepEqual(
    level3Items.map(i => i.id),
    ['thread:chief-direct-1', 'bot:architect-lead'],
  );
  assert.deepEqual(
    level3Items.map(i => i.lamp),
    ['running', 'idle'],
  );

  // 2a) Project-scoped Specialist Bot Home stays inside Project perspective
  const atProjectBotHome = buildConversationBreadcrumbSegments({
    ...noopHandlers,
    activeView: {
      kind: 'bot_home',
      botId: 'architect-lead',
      projectPath: 'C:\\tmp\\repo-software-factory',
      group: null,
    },
    sessions: [masterSession, forkedWorkerSession],
    liveThreads: [workerArch, workerMasterDirect],
    botSidebarSummary: summary,
    language: 'zh-CN',
  });
  assert.deepEqual(
    atProjectBotHome.map(s => s.kind),
    ['project', 'master_chat', 'collaborator', 'explorer'],
  );
  assert.equal(atProjectBotHome[2]!.label, '架构与规格 Bot');
  assert.equal(atProjectBotHome[3]!.items?.length, 2);

  // 2b) Global Specialist Bot Home (opened from Sidebar Bots without projectPath) roots at clickable Chief (`管家` / `Chief`)
  const atGlobalBotHomeZh = buildConversationBreadcrumbSegments({
    ...noopHandlers,
    activeView: {kind: 'bot_home', botId: 'architect-lead', group: null},
    sessions: [masterSession, forkedWorkerSession],
    liveThreads: [workerArch, workerMasterDirect],
    botSidebarSummary: summary,
    language: 'zh-CN',
  });
  assert.deepEqual(
    atGlobalBotHomeZh.map(s => s.kind),
    ['chief', 'collaborator'],
  );
  assert.equal(atGlobalBotHomeZh[0]!.label, '管家');
  assert.equal(typeof atGlobalBotHomeZh[0]!.onClick, 'function');
  const atGlobalBotHomeEn = buildConversationBreadcrumbSegments({
    ...noopHandlers,
    activeView: {kind: 'bot_home', botId: 'architect-lead', group: null},
    sessions: [masterSession, forkedWorkerSession],
    liveThreads: [workerArch, workerMasterDirect],
    botSidebarSummary: summary,
    language: 'en',
  });
  assert.equal(atGlobalBotHomeEn[0]!.label, 'Chief');

  // 3) At Forked Worker Thread: preserves full project lineage (project > master_chat > bot > fork)
  const atForkedWorker = buildConversationBreadcrumbSegments({
    ...noopHandlers,
    activeView: {kind: 'master_chat', session: forkedWorkerSession},
    sessions: [masterSession, forkedWorkerSession],
    liveThreads: [workerArch, workerMasterDirect],
    botSidebarSummary: summary,
    language: 'zh-CN',
  });
  assert.deepEqual(
    atForkedWorker.map(s => s.kind),
    ['project', 'master_chat', 'collaborator', 'worker'],
  );
  assert.equal(atForkedWorker[1]!.label, '主聊天');
  assert.equal(atForkedWorker[2]!.label, '架构与规格 Bot');
  assert.equal(
    atForkedWorker[3]!.label,
    '核查 persistent-cli 三家适配器 (fork)',
  );

  // 4) Scheme A project-scoped Bot room IDs isolate independent projects cleanly
  const globalRoom = botHomeRoomId('independent-critic');
  const projARoom = botHomeRoomId('independent-critic', 'D:\\work\\proj-a');
  const projBRoom = botHomeRoomId('independent-critic', 'D:\\work\\proj-b');
  assert.equal(globalRoom, 'home-independent-critic');
  assert.notEqual(projARoom, globalRoom);
  assert.notEqual(projARoom, projBRoom);
  assert.deepEqual(parseBotHomeRoomId(globalRoom), {
    botId: 'independent-critic',
    projectHash: null,
  });
  assert.equal(parseBotHomeRoomId(projARoom)?.botId, 'independent-critic');
  assert.ok(parseBotHomeRoomId(projARoom)?.projectHash);
});

test('message tools preserve verbatim payload and thread_spawn projects as standalone launch card', () => {
  const longMessage =
    '请深入核查 src/main/session/native-history-ops.ts 的 rewind 与 fork 边界：' +
    'A'.repeat(600);
  const compact = compactToolInputForJournal({
    botId: 'architect-lead',
    message: longMessage,
    waitForReply: false,
    memberBotIds: ['architect-lead', 'independent-critic'],
  });
  assert.equal(compact?.message, longMessage);
  assert.deepEqual(compact?.memberBotIds, [
    'architect-lead',
    'independent-critic',
  ]);

  const formattedOut = chiefToolOutput({
    ok: true,
    mode: 'sync',
    botId: 'architect-lead',
    botName: '架构与规格 Bot',
    reply: '完整核查结论：确认存在 2 处边界缺陷。',
    replies: [
      {
        botId: 'independent-critic',
        botName: '独立审校 Bot',
        status: 'completed',
        reply: '独立复核一致同意。',
        toolCallsCount: 6,
        durationMs: 4200,
      },
    ],
  });
  assert.ok(formattedOut);
  const parsedOut = JSON.parse(formattedOut!);
  assert.equal(parsedOut.reply, '完整核查结论：确认存在 2 处边界缺陷。');
  assert.equal(parsedOut.replies[0].reply, '独立复核一致同意。');

  const entries: SessionJournalEntry[] = [
    {
      entryId: 'e1',
      sessionId: 'bot-room:home-architect-lead',
      channelId: 'main',
      turnId: 't1',
      attemptId: 1,
      seq: 1,
      kind: 'tool_call',
      itemKey: 'tool_call:c1',
      status: 'completed',
      supersededByAttemptId: null,
      createdAt: '2026-12-09T02:00:00.000Z',
      updatedAt: '2026-12-09T02:00:01.000Z',
      payload: {
        callId: 'c1',
        name: 'read',
        target: 'src/main/session/native-history-ops.ts',
        ok: true,
      },
    },
    {
      entryId: 'e2',
      sessionId: 'bot-room:home-architect-lead',
      channelId: 'main',
      turnId: 't1',
      attemptId: 1,
      seq: 2,
      kind: 'tool_call',
      itemKey: 'tool_call:c2',
      status: 'completed',
      supersededByAttemptId: null,
      createdAt: '2026-12-09T02:00:02.000Z',
      updatedAt: '2026-12-09T02:00:03.000Z',
      payload: {
        callId: 'c2',
        name: 'thread_spawn',
        input: {
          title: '核查 persistent-cli 三家适配器',
          goal: '只读核查三家适配器',
          cliId: 'pi',
          model: 'opencode-go/glm-5.3-flash',
        },
        output: JSON.stringify({
          id: 'chief-worker-1',
          title: '核查 persistent-cli 三家适配器',
          modelLabel: 'pi · opencode-go/glm-5.3-flash',
        }),
        ok: true,
      },
    },
    {
      entryId: 'e3',
      sessionId: 'bot-room:home-architect-lead',
      channelId: 'main',
      turnId: 't1',
      attemptId: 1,
      seq: 3,
      kind: 'dispatch_notice',
      itemKey: 'dispatch_notice:agent-start-chief-worker-1',
      status: 'completed',
      supersededByAttemptId: null,
      createdAt: '2026-12-09T02:00:03.000Z',
      updatedAt: '2026-12-09T02:00:03.000Z',
      payload: {
        workers: 1,
        threadId: 'chief-worker-1',
        title: '核查 persistent-cli 三家适配器',
      },
    },
    {
      entryId: 'e4',
      sessionId: 'bot-room:home-architect-lead',
      channelId: 'main',
      turnId: 't1',
      attemptId: 1,
      seq: 4,
      kind: 'tool_call',
      itemKey: 'tool_call:c3',
      status: 'completed',
      supersededByAttemptId: null,
      createdAt: '2026-12-09T02:00:04.000Z',
      updatedAt: '2026-12-09T02:00:05.000Z',
      payload: {
        callId: 'c3',
        name: 'bot_message',
        input: {botId: 'independent-critic', message: longMessage},
        output: formattedOut,
        ok: true,
      },
    },
  ];

  const blocks = projectSessionTimeline({
    entries,
    activeTurn: null,
    latestTurn: null,
    posts: [],
    language: 'zh-CN',
  });
  // read stays separate, thread_spawn becomes standalone launch card, duplicate dispatch_notice is deduped, bot_message is standalone trace card
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0]!.kind, 'tool_batch');
  assert.equal(blocks[1]!.kind, 'tool_batch');
  assert.equal(blocks[2]!.kind, 'tool_batch');
  if (blocks[1]!.kind === 'tool_batch') {
    assert.equal(blocks[1]!.items.length, 1);
    assert.equal(blocks[1]!.items[0]!.sessionMeta?.threadId, 'chief-worker-1');
    assert.equal(
      blocks[1]!.items[0]!.sessionMeta?.title,
      '核查 persistent-cli 三家适配器',
    );
  }
  if (blocks[2]!.kind === 'tool_batch') {
    assert.equal(blocks[2]!.items.length, 1);
    assert.equal(blocks[2]!.items[0]!.name, 'bot_message');
    assert.equal(blocks[2]!.items[0]!.input?.message, longMessage);
  }
});

test('turn_completed back-binds persisted CollabPostRecord onto streamed assistant_text for fork/rewind actions', () => {
  const persistedPost = {
    id: 'post-final-1',
    sessionId: 'session-proj-1',
    channelId: 'ch-main-1',
    parentPostId: null,
    authorId: 'chief-supervisor',
    authorName: '管家',
    authorKind: 'agent' as const,
    authorAvatar: '',
    authorColor: '#111',
    modelLabel: 'pi · opencode-go/glm-5.3-flash',
    content: '最终答复正文。',
    attachments: [],
    mentions: [],
    reactions: [],
    threadStatus: 'open' as const,
    resolvedBy: null,
    createdAt: '2026-12-09T02:00:05.000Z',
    updatedAt: '2026-12-09T02:00:05.000Z',
  };
  const blocks = projectSessionTimeline({
    entries: [
      {
        entryId: 'je-text-1',
        sessionId: 'session-proj-1',
        channelId: 'ch-main-1',
        turnId: 'turn-1',
        attemptId: 1,
        seq: 1,
        kind: 'assistant_text',
        itemKey: 'assistant_text:turn-1:0',
        status: 'completed',
        supersededByAttemptId: null,
        createdAt: '2026-12-09T02:00:04.000Z',
        updatedAt: '2026-12-09T02:00:04.000Z',
        payload: {text: '最终答复正文。'},
      },
      {
        entryId: 'je-done-1',
        sessionId: 'session-proj-1',
        channelId: 'ch-main-1',
        turnId: 'turn-1',
        attemptId: 1,
        seq: 2,
        kind: 'turn_completed',
        itemKey: 'turn_completed:turn-1',
        status: 'completed',
        supersededByAttemptId: null,
        createdAt: '2026-12-09T02:00:05.000Z',
        updatedAt: '2026-12-09T02:00:05.000Z',
        payload: {postId: 'post-final-1'},
      },
    ],
    activeTurn: null,
    latestTurn: null,
    posts: [persistedPost],
    language: 'zh-CN',
  });
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]!.kind, 'assistant_text');
  if (blocks[0]!.kind === 'assistant_text') {
    assert.equal(blocks[0]!.postId, 'post-final-1');
    assert.equal(blocks[0]!.post?.channelId, 'ch-main-1');
  }
});

test('middle-ellipsis preserves opening/closing chars and (fork) suffix; legacy wakeup latency text parses cleanly into mailReceipts', async () => {
  const {clampMiddleVisualName} =
    await import('../../src/shared/naming-budget.ts');
  const {parseLegacyMailboxWakeReceipts} =
    await import('../../src/renderer/src/components/session/session-timeline-projection.ts');
  const {workspaceConversationTitle} =
    await import('../../src/renderer/src/components/v4/studioLocale.ts');

  // Middle-ellipsis must preserve leading chars, trailing chars, and (fork) / Bot suffix
  const clampedFork = clampMiddleVisualName(
    '核查 persistent-cli 三家适配器历史操作 (fork)',
    20,
    {preserveFork: true},
  );
  assert.ok(
    clampedFork.includes('…'),
    `expected middle ellipsis: ${clampedFork}`,
  );
  assert.ok(
    clampedFork.startsWith('核查'),
    `expected prefix kept: ${clampedFork}`,
  );
  assert.ok(
    clampedFork.endsWith('(fork)'),
    `expected (fork) kept: ${clampedFork}`,
  );

  const clampedBot = clampMiddleVisualName('架构与规格 Bot', 11);
  assert.ok(
    clampedBot.startsWith('架构'),
    `expected prefix kept: ${clampedBot}`,
  );
  assert.ok(
    clampedBot.endsWith('Bot'),
    `expected Bot suffix kept: ${clampedBot}`,
  );

  // Root master chat fork should display as 主聊天 (fork), never bare repo name
  const forkSession: MasterSession = {
    id: 'fork-11111111-2222-3333-4444-555555555555',
    title: 'repo-software-factory (fork)',
    mode: 'team',
    executionMode: 'auto',
    workspacePath: '/tmp/repo-software-factory',
    projectName: 'repo-software-factory',
    sessionKind: 'workspace',
    stage: 'intent',
    forkParentSessionId: 'v4s-master-1',
    hubId: 'hub-1',
    repoId: 'repo-1',
    term: 1,
    crPassed: false,
    activePlanId: null,
    createdAt: '2026-12-09T02:00:00.000Z',
    updatedAt: '2026-12-09T02:00:00.000Z',
  };
  assert.equal(
    workspaceConversationTitle(forkSession, 'zh-CN'),
    '主聊天 (fork)',
  );
  assert.equal(
    workspaceConversationTitle(forkSession, 'en'),
    'Master chat (fork)',
  );

  // Legacy latency-tagged wakeup text should strip latency telemetry into structured mailReceipts
  const legacyText = [
    '收到 1 条新回执（事件边沿唤醒延迟 60ms）：',
    '',
    '1. **架构与规格 Bot 完成：核查 persistent-cli 三家适配器历史操作**（来自 `bot:architect-lead:b28f2c`）',
    '核查完成，未改任何文件。',
    '',
    '请基于以上真实结果核查并给出你的汇总结论；如需继续推进请直接行动。',
  ].join('\n');
  const parsed = parseLegacyMailboxWakeReceipts(
    legacyText,
    'Mailbox (1 回执 · 60ms)',
  );
  assert.equal(parsed?.length, 1);
  assert.equal(parsed?.[0]?.subject, '核查 persistent-cli 三家适配器历史操作');
  assert.equal(parsed?.[0]?.body, '核查完成，未改任何文件。');
  assert.ok(!JSON.stringify(parsed).includes('60ms'));

  // Legacy dead Bot intro stub should be filtered from timeline projection
  const filteredBlocks = projectSessionTimeline({
    entries: [
      {
        entryId: 'legacy-intro-1',
        sessionId: 'bot-room:home-qa-visual-verifier',
        channelId: 'main',
        turnId: 't-intro',
        attemptId: 1,
        seq: 1,
        kind: 'assistant_text',
        itemKey: 'assistant_text:intro',
        status: 'completed',
        supersededByAttemptId: null,
        createdAt: '2026-12-09T02:00:00.000Z',
        updatedAt: '2026-12-09T02:00:00.000Z',
        payload: {
          text: 'QA 验收 Bot 已就绪（pi · opencode-go/glm-5.3-flash）。\n你可以直接在这里发跨项目指令，我会查看项目上下文并协调隔离工程线程，完工后将回执汇总回本主聊。',
        },
      },
    ],
    posts: [],
    activeTurn: null,
    latestTurn: null,
    language: 'zh-CN',
  });
  assert.equal(filteredBlocks.length, 0);
});

test('markdown renders task checklists cleanly and unwraps angle-bracket and directory links', async () => {
  const {renderMarkdownToHtml} =
    await import('../../src/renderer/src/lib/mp-markdown/chatMarkdown.ts');
  const md = [
    '已在工作区写好 [checklist.md](<D:/Desktop/复杂测试案例/checklist.md>)，配套见 [配套素材](数字黄宾虹/materials/)。',
    '',
    '- [ ] **1. 提取文本。** 保留原件。',
    '- [x] **2. 已核对。**',
  ].join('\n');
  const html = renderMarkdownToHtml(md);
  assert.ok(
    html.includes('data-mp-file-ref="D:/Desktop/复杂测试案例/checklist.md"'),
  );
  assert.ok(!html.includes('&lt;D:/Desktop'));
  assert.ok(html.includes('data-mp-file-ref="数字黄宾虹/materials/"'));
  assert.ok(!html.includes('(数字黄宾虹/materials/)'));
  assert.ok(html.includes('class="contains-task-list"'));
  assert.ok(html.includes('class="mp-md-task-item"'));
  assert.ok(html.includes('class="mp-md-task-checkbox"'));
});
