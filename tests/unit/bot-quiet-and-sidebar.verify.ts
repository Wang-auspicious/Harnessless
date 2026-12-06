import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  rankBotsBySignal,
  resolveCanonicalBotId,
} from '../../src/shared/bot-group.ts';
import {
  BOT_QUIET_MARKER,
  isQuietBotResult,
  quietBotAnswer,
  quietBotResultText,
} from '../../src/shared/bot-quiet-result.ts';
import {cleanThreadInstruction} from '../../src/shared/thread-conversation.ts';
import {
  buildSidebarProjectTree,
  cleanSidebarDisplayTitle,
  resolveSidebarDotTone,
} from '../../src/renderer/src/components/v4/sidebarProjectTree.ts';
import type {
  MasterSession,
  UnifiedThreadProjection,
} from '../../src/renderer/src/api/v4-types.ts';

test('quietBotAnswer suppresses NO_REPLY during streaming and settled turns while preserving normal text', () => {
  assert.equal(isQuietBotResult(BOT_QUIET_MARKER), true);
  assert.equal(isQuietBotResult('`NO_REPLY`'), true);
  assert.equal(isQuietBotResult('**NO_REPLY.**'), true);
  assert.equal(isQuietBotResult('Real finding.\nNO_REPLY'), false);
  assert.equal(quietBotResultText('Real finding.\nNO_REPLY'), 'Real finding.');

  // Streaming partial prefix is held back so raw NO_REPLY never flashes
  const partial = quietBotAnswer('NO_REP', {
    botAnswer: true,
    streaming: true,
    inAutomationTurn: false,
    inActingTurn: false,
  });
  assert.equal(partial.words, '');
  assert.equal(partial.quiet, false);

  const settledSilent = quietBotAnswer('NO_REPLY', {
    botAnswer: true,
    streaming: false,
    inAutomationTurn: false,
    inActingTurn: true,
  });
  assert.equal(settledSilent.quiet, true);
  assert.equal(settledSilent.words, '');
  assert.equal(settledSilent.nothingToReport, false);
});

test('cleanThreadInstruction completely removes legacy dispatch boilerplate including leading Chinese comma', () => {
  assert.equal(
    cleanThreadInstruction(
      '已派发线程「DiskSentry W0-4：实现单盘目录浏览」，小队正在独立工作区内推进。',
    ),
    '',
  );
  assert.equal(cleanThreadInstruction('，小队正在独立工作区内推进。'), '');
  assert.equal(
    cleanThreadInstruction(
      'Dispatched thread "DiskSentry W0-4". Working inside isolated scope.',
    ),
    '',
  );
  assert.equal(
    cleanThreadInstruction(
      '已派发只读分析「DiskSentry 审查」。\n\n检查单盘目录浏览接口边界',
    ),
    '检查单盘目录浏览接口边界',
  );
});

test('resolveCanonicalBotId normalizes legacy agent-* IDs and returns null for unknown bots to prevent orphans', () => {
  const known = new Set([
    'chief-supervisor',
    'pm-analyst',
    'architect-lead',
    'core-builder',
    'independent-critic',
    'qa-visual-verifier',
  ]);
  assert.equal(resolveCanonicalBotId('agent-pm', known), 'pm-analyst');
  assert.equal(resolveCanonicalBotId('agent-engineer', known), 'core-builder');
  assert.equal(
    resolveCanonicalBotId('agent-critic', known),
    'independent-critic',
  );
  assert.equal(resolveCanonicalBotId('agent-qa', known), 'qa-visual-verifier');
  assert.equal(resolveCanonicalBotId('deleted-custom-bot', known), null);

  const ranked = rankBotsBySignal([
    {id: 'idle', signal: null},
    {id: 'work', signal: 'working'},
    {id: 'unread', signal: 'unread'},
    {id: 'attn', signal: 'attention'},
  ]);
  assert.deepEqual(
    ranked.map(x => x.id),
    ['attn', 'unread', 'work', 'idle'],
  );
});

test('buildSidebarProjectTree hides bot-owned workers from Projects while preserving unregistered bot threads (zero orphans)', () => {
  const now = '2026-12-04T09:00:00.000Z';
  const session: MasterSession = {
    id: 'sess-ds',
    title: 'DiskSentry W0-4',
    mode: 'team',
    executionMode: 'local',
    workspacePath: 'D:\\Projects\\DiskSentry',
    sessionKind: 'workspace',
    hubId: '',
    repoId: 'repo-ds',
    stage: 'executing',
    term: 1,
    crPassed: false,
    activePlanId: null,
    createdAt: now,
    updatedAt: now,
  };
  const makeThread = (id: string, botId: string): UnifiedThreadProjection => ({
    threadId: id,
    source: 'chief',
    threadKind: 'engineering',
    sessionId: 'sess-ds',
    sourceSessionId: 'sess-ds',
    rootPostId: `root-${id}`,
    parentThreadId: null,
    sourcePostId: `src-${id}`,
    title: `Worker ${id}`,
    goal: `Execute ${id}`,
    mode: 'edit',
    priority: 'medium',
    botId,
    botName: botId,
    vendorBrand: 'codex',
    modelLabel: 'codex',
    status: 'running',
    activeTool: null,
    activeOperation: null,
    lastSummary: '',
    error: null,
    repoId: 'repo-ds',
    repoLabel: 'DiskSentry',
    branch: null,
    worktreePath: null,
    terminalId: null,
    colorToken: 'sage',
    eventCount: 1,
    unread: false,
    isStalled: false,
    heartbeatAt: now,
    archived: false,
    createdAt: now,
    updatedAt: now,
  });

  const threads = [
    makeThread('th-known', 'agent-pm'),
    makeThread('th-orphan', 'deleted-bot'),
  ];

  // Single source of truth: project tree keeps all project worker threads visible
  // regardless of activeLiveThreadId so folding/switching never drops threads to 0.
  const fullTree = buildSidebarProjectTree({
    sessions: [session],
    liveThreads: threads,
    swarmThreads: [],
    activeSessionId: 'sess-ds',
    activeLiveThreadId: null,
    catchupOnly: false,
    searchQuery: '',
    language: 'zh-CN',
  });
  const fullWorkers = fullTree.projects[0]?.sessions[0]?.workerNodes ?? [];
  assert.deepEqual(
    fullWorkers.map(w => w.thread.threadId),
    ['th-known', 'th-orphan'],
  );
  assert.equal(fullWorkers[0]?.dotTone, 'running');
});

test('resolveSidebarDotTone maps statuses strictly to 4 Claude Desktop dot tones and cleanSidebarDisplayTitle strips boilerplate', () => {
  assert.equal(resolveSidebarDotTone('running'), 'running');
  assert.equal(resolveSidebarDotTone('starting'), 'running');
  assert.equal(resolveSidebarDotTone('queued'), 'running');
  assert.equal(resolveSidebarDotTone('awaiting_human'), 'attention');
  assert.equal(resolveSidebarDotTone('paused'), 'attention');
  assert.equal(resolveSidebarDotTone('stalled'), 'attention');
  assert.equal(resolveSidebarDotTone('running', true), 'attention');
  assert.equal(resolveSidebarDotTone('failed'), 'error');
  assert.equal(resolveSidebarDotTone('interrupted'), 'error');
  assert.equal(resolveSidebarDotTone('done'), 'idle');
  assert.equal(resolveSidebarDotTone('ready'), 'idle');

  assert.equal(
    cleanSidebarDisplayTitle('[Worker] 修复侧边栏缩进'),
    '修复侧边栏缩进',
  );
  assert.equal(
    cleanSidebarDisplayTitle(
      '已派发线程「DiskSentry W0-4」，小队正在独立工作区内推进。',
    ),
    'DiskSentry W0-4',
  );
});
