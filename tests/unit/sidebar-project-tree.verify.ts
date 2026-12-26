import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BOT_INBOX_SESSION_ID} from '../../src/shared/bot-chat.ts';
import type {
  MasterSession,
  UnifiedThreadProjection,
} from '../../src/renderer/src/api/v4-types.ts';
import {buildSidebarProjectTree} from '../../src/renderer/src/components/v4/sidebarProjectTree.ts';

function makeSession(overrides: Partial<MasterSession>): MasterSession {
  return {
    id: 'sess-1',
    title: 'Default',
    mode: 'team',
    executionMode: 'local',
    workspacePath: 'D:\\repos\\Software-factory',
    sessionKind: 'workspace',
    hubId: 'hub-1',
    repoId: 'repo-sf',
    stage: 'executing',
    term: 1,
    crPassed: false,
    activePlanId: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T05:00:00.000Z',
    ...overrides,
  };
}

function makeThread(
  overrides: Partial<UnifiedThreadProjection>,
): UnifiedThreadProjection {
  return {
    threadId: 'th-1',
    source: 'chief',
    threadKind: 'engineering',
    sessionId: BOT_INBOX_SESSION_ID,
    sourceSessionId: BOT_INBOX_SESSION_ID,
    sourcePostId: 'post-1',
    rootPostId: null,
    repoId: 'repo-sf',
    repoLabel: 'Software-factory',
    botId: 'core-builder',
    botName: 'Builder Bot',
    vendorBrand: 'codex',
    modelLabel: 'gpt-5.3-codex',
    title: 'Slash: fix sqlite close',
    goal: 'Close sqlite handle in tests',
    mode: 'edit',
    priority: 'medium',
    status: 'done',
    activeTool: null,
    activeOperation: null,
    lastSummary: 'Fixed sqlite close',
    error: null,
    branch: 'feat/slash-close',
    worktreePath: 'worktrees/slash',
    terminalId: null,
    parentThreadId: null,
    colorToken: 'sage',
    eventCount: 5,
    unread: false,
    isStalled: false,
    heartbeatAt: '2026-12-02T05:01:00.000Z',
    createdAt: '2026-12-02T05:00:00.000Z',
    updatedAt: '2026-12-02T05:00:51.000Z',
    ...overrides,
  };
}

test('merges Projects, forked Sessions, and Bot worker Threads into one 3+ level hierarchy without orphaning inbox threads', () => {
  const sessions: MasterSession[] = [
    makeSession({
      id: 'sess-mp',
      title: 'Magic Pointer',
      workspacePath: 'D:\\Desktop\\Magic Pointer',
      repoId: 'repo-mp',
      updatedAt: '2026-12-02T04:00:00.000Z',
    }),
    makeSession({
      id: 'sess-sf',
      title: 'Software-factory 架构重构与验收',
      workspacePath: 'D:\\Desktop\\Courses_27\\SE\\Software-factory',
      repoId: 'repo-sf',
      updatedAt: '2026-12-02T05:10:00.000Z',
    }),
    makeSession({
      id: 'sess-sf-fork',
      title: 'Software-factory 架构重构与验收 (fork)',
      workspacePath: 'D:\\Desktop\\Courses_27\\SE\\Software-factory',
      repoId: 'repo-sf',
      forkParentSessionId: 'sess-sf',
      updatedAt: '2026-12-02T05:15:00.000Z',
    }),
    makeSession({
      id: BOT_INBOX_SESSION_ID,
      title: '三仓协作复跑 · Slash / age / JSONCrack',
      workspacePath: '',
      repoId: '',
      updatedAt: '2026-12-02T05:20:00.000Z',
    }),
  ];

  const liveThreads: UnifiedThreadProjection[] = [
    makeThread({
      threadId: 'th-slash',
      title: 'Slash：修复 SQLite 连接清理',
      vendorBrand: 'codex',
      status: 'done',
      createdAt: '2026-11-30T10:21:20.000Z',
      updatedAt: '2026-11-30T10:22:11.000Z',
    }),
    makeThread({
      threadId: 'th-jsoncrack',
      title: 'JSONCrack：补齐 isColorFormat',
      botId: 'architect-lead',
      vendorBrand: 'claude',
      status: 'done',
      createdAt: '2026-11-30T10:21:17.000Z',
      updatedAt: '2026-11-30T10:24:28.000Z',
    }),
    makeThread({
      threadId: 'th-audit',
      title: '三仓独立复核：主张上限边界',
      botId: 'independent-critic',
      vendorBrand: 'deepseek',
      status: 'paused',
      createdAt: '2026-11-30T10:34:00.000Z',
      updatedAt: '2026-11-30T10:37:28.000Z',
    }),
    // Level-4 nested sub-thread under th-jsoncrack
    makeThread({
      threadId: 'th-jsoncrack-verify',
      parentThreadId: 'th-jsoncrack',
      title: 'JSONCrack：运行 35 项单测',
      botId: 'qa-visual-verifier',
      vendorBrand: 'gemini',
      status: 'running',
      createdAt: '2026-12-02T05:29:00.000Z',
      updatedAt: '2026-12-02T05:30:00.000Z',
    }),
  ];

  const tree = buildSidebarProjectTree({
    sessions,
    liveThreads,
    swarmThreads: [],
    activeSessionId: 'sess-sf',
    catchupOnly: false,
    searchQuery: '',
    language: 'zh-CN',
    nowMs: Date.parse('2026-12-02T05:30:00.000Z'),
  });

  // Level 1: exactly 2 Projects (Software-factory absorbs inbox via repo-sf, Magic Pointer stays clean)
  assert.equal(tree.projects.length, 2);
  const sf = tree.projects[0]!;
  assert.equal(sf.folderName, 'Software-factory');
  assert.equal(sf.totalSessionCount, 3); // main + fork + inbox
  assert.equal(sf.totalWorkerCount, 3); // 2 active/paused Level-3 (th-jsoncrack w/ running child + th-audit) + 1 Level-4; settled th-slash folds into history
  assert.equal(sf.activeWorkerCount, 1);

  // Level 2: inbox session sits right inside Software-factory with active/non-settled workers in workerNodes and settled done work in historyNodes
  const inboxNode = sf.sessions.find(s => s.isOrchestrationInbox);
  assert.ok(inboxNode);
  assert.equal(inboxNode.workerNodes.length, 2);
  assert.deepEqual(
    inboxNode.historyNodes.map(w => w.thread.threadId),
    ['th-slash'],
  );
  const jcNode = inboxNode.workerNodes.find(
    w => w.thread.threadId === 'th-jsoncrack',
  );
  assert.ok(jcNode);
  assert.equal(jcNode.durationLabel, '3m 11s');
  assert.equal(jcNode.brand, 'claude-code');
  // Level 4 child inside Level 3 worker
  assert.equal(jcNode.children.length, 1);
  assert.equal(jcNode.children[0]!.thread.threadId, 'th-jsoncrack-verify');
  assert.equal(jcNode.children[0]!.brand, 'gemini-cli');
  assert.equal(jcNode.children[0]!.isSpinning, true);

  // Fork child nested under main Software-factory session
  const mainSf = sf.sessions.find(s => s.session.id === 'sess-sf');
  assert.ok(mainSf);
  assert.equal(mainSf.forkChildren.length, 1);
  assert.equal(mainSf.forkChildren[0]!.forkBadge, '(fork)');

  // Search filtering narrows cleanly to matching Project -> Session -> Worker path
  const filtered = buildSidebarProjectTree({
    sessions,
    liveThreads,
    swarmThreads: [],
    activeSessionId: 'sess-sf',
    catchupOnly: false,
    searchQuery: 'isColorFormat',
    language: 'zh-CN',
    nowMs: Date.parse('2026-12-02T05:30:00.000Z'),
  });
  assert.equal(filtered.projects.length, 1);
  assert.equal(filtered.projects[0]!.folderName, 'Software-factory');
  assert.equal(filtered.projects[0]!.sessions.length, 1);
  assert.equal(filtered.projects[0]!.sessions[0]!.workerNodes.length, 1);
});

test('never leaks isolated demo sessions or exercise swarmThreads into real Projects tree', () => {
  const demoSession: MasterSession = makeSession({
    id: 'demo-session-1',
    title: 'Isolated Exercise',
    sessionKind: 'demo',
    workspacePath: '',
  });
  const result = buildSidebarProjectTree({
    sessions: [demoSession],
    liveThreads: [],
    swarmThreads: [
      {
        threadId: 'sw-demo-1',
        sessionId: 'demo-session-1',
        rootPostId: 'post-demo-1',
        sourcePostId: 'post-demo-1',
        phaseId: 'phase-1',
        activeAgentId: 'codex',
        title: 'Demo Worker',
        summary: 'Exercise summary',
        status: 'done',
        colorToken: 'blue',
        createdAt: '2026-12-02T05:00:00.000Z',
        updatedAt: '2026-12-02T05:01:00.000Z',
      } as never,
    ],
    activeSessionId: 'demo-session-1',
    catchupOnly: false,
    searchQuery: '',
    language: 'en',
  });
  assert.equal(result.projects.length, 0);
  assert.equal(result.totalThreadCount, 0);
  assert.equal(result.allMergedThreads.length, 0);
});

test('session sidebar keeps concurrent work and latest siblings visible and archives rewound and older workers', () => {
  const session = makeSession({});
  const thread = (
    threadId: string,
    sourcePostId: string,
    createdAt: string,
    status: UnifiedThreadProjection['status'],
    archived = false,
  ) =>
    makeThread({
      threadId,
      sourcePostId,
      sessionId: session.id,
      sourceSessionId: session.id,
      createdAt,
      status,
      archived,
    });
  const tree = buildSidebarProjectTree({
    sessions: [session],
    activeSessionId: session.id,
    liveThreads: [
      thread('previous', 'first', '2026-12-01', 'failed'),
      thread('concurrent', 'first', '2026-12-01', 'running'),
      thread('latest', 'second', '2026-12-02', 'done'),
      thread('sibling', 'second', '2026-12-02', 'failed'),
      thread('rewound', 'third', '2026-12-03', 'running', true),
    ],
    swarmThreads: [],
    catchupOnly: false,
    searchQuery: '',
    language: 'en',
  });
  const group = tree.projects[0]!.sessions[0]!;
  assert.deepEqual(group.workerNodes.map(n => n.thread.threadId).sort(), [
    'concurrent',
    'sibling',
  ]);
  assert.deepEqual(group.historyNodes.map(n => n.thread.threadId).sort(), [
    'latest',
    'previous',
    'rewound',
  ]);
});

test('inbox workers with distinct repository ids stay in their own project even with identical folder names', () => {
  const tree = buildSidebarProjectTree({
    sessions: [
      makeSession({id: 'sa', repoId: 'a', workspacePath: '/left/app'}),
      makeSession({id: 'sb', repoId: 'b', workspacePath: '/right/app'}),
    ],
    liveThreads: [
      makeThread({threadId: 'wa', repoId: 'a', repoLabel: 'app'}),
      makeThread({threadId: 'wb', repoId: 'b', repoLabel: 'app'}),
    ],
    swarmThreads: [],
    activeSessionId: null,
    catchupOnly: false,
    searchQuery: '',
    language: 'en',
  });
  for (const [path, id] of [
    ['/left/app', 'wa'],
    ['/right/app', 'wb'],
  ]) {
    const project = tree.projects.find(p => p.folderPath === path);
    assert.deepEqual(
      project?.sessions.flatMap(s =>
        [...s.workerNodes, ...s.historyNodes].map(w => w.thread.threadId),
      ),
      [id],
    );
  }
});
