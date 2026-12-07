import {
  workspaceFileEvent,
  type WorkspaceFileRequest,
} from '../components/v4/workspace-file-navigation.ts';
import type {
  BackgroundTaskRecord,
  ChatReasoningEffort,
  ConversationRunOptions,
  TurnWrapUpOption,
} from '../../../shared/v4-types.ts';
import type {SessionPlanView} from '../../../shared/session-plan-types.ts';
import {ThreadDrawerTab} from '../components/v4/ThreadDrawerTab.tsx';
import {BackgroundTasksDrawer} from '../components/v4/BackgroundTasksDrawer.tsx';
import {SplitWorkspaceLayout} from '../components/v4/SplitWorkspaceLayout.tsx';
import type {ThreadMenuAction} from '../components/v4/ThreadContextMenu.tsx';
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
} from 'react';
import {v4Api, v4Fetch} from '../api/v4-client.ts';
import {
  isQuickChatPage,
  isQuickChatRecordPage,
  type QuickChatPage,
  type QuickChatRecordPage,
  type QuickChatRecordSelection,
} from '../../../shared/quick-chat.ts';
import type {
  AgentBindingKind,
  BoardSceneDoc,
  DashboardSummaryPayload,
  GatewaySnapshot,
  HostedAppCard,
  KanoAhpInputItem,
  KernelId,
  MasterSession,
  NativeKernelCard,
  PostAttachment,
  ProviderPresetKind,
  RoutingStrategy,
  SessionJournalEntry,
  SessionMode,
  SessionTurnSnapshot,
  ShipReviewFinding,
  TaskMutation,
  TaskNodeRole,
  UnifiedThreadEventItem,
  UnifiedThreadProjection,
  V4SessionDetail,
  WorkspaceTabId,
} from '../api/v4-types.ts';
import {
  applySupersededAttempt,
  createOptimisticRetryState,
  isActiveTurnState,
  isTerminalTurnState,
  shouldAcceptJournalEntry,
  shouldAcceptTurnStateUpdate,
  upsertSessionJournalEntry,
} from '../components/session/session-timeline-projection.ts';
import type {DiscoveredLocalCli} from '../../../main/providers/local-cli-discovery.ts';
import type {WorkspaceProjectReference} from '../../../shared/v4-types.ts';
import {BOT_INBOX_SESSION_ID} from '../../../shared/bot-chat.ts';
import type {
  DecisionLedgerItem,
  PendingApprovalRecord,
} from '../../../shared/command-types.ts';
import {
  CenterEdgeTaskDrawer,
  type DrawerTaskItem,
} from '../components/v4/CenterEdgeTaskDrawer.tsx';
import {FormalDecisionAnswer} from '../components/v4/FormalDecision.tsx';
import type {
  SuperAgentAttentionItem,
  SuperAgentOverviewPayload,
  TwinWorkflowGraph,
} from '../../../shared/twin-checkpoint-types.ts';
import {CdsIcon, StarburstMark} from '../components/v4/CdsIcon.tsx';
import type {TriageTopic} from '../components/v4/FeedbackTriageView.tsx';
import {
  MasterChatPane,
  type MasterChatPaneProps,
} from '../components/v4/MasterChatPane.tsx';
import {
  ChatDrafts,
  type ChannelSendIntent,
} from '../components/v4/chat-drafts.ts';
import {WorkspaceMain} from '../components/v4/QuickChatToolbarSlot.tsx';
import {
  DEFAULT_PREFERENCES,
  SettingsModal,
  type SettingsPageId,
  type StudioPreferences,
} from '../components/v4/SettingsModal.tsx';
import {
  botHomeRoomId,
  type BotSidebarSummaryPayload,
} from '../../../shared/bot-group.ts';
import {getBotSidebarSummary} from '../components/v4/bots/botApi.ts';
import {NewBotGroupModal} from '../components/v4/bots/NewBotGroupModal.tsx';
import {
  StudioSidebar,
  type SidebarNavView,
  type StudioInfoDialogKind,
} from '../components/v4/StudioSidebar.tsx';
import {TitleBar, type CenterWorkspaceTab} from '../components/v4/TitleBar.tsx';
import {ThemesModal} from '../components/v4/ThemesModal.tsx';
import {
  WorkspaceItemDialog,
  type WorkspaceItem,
} from '../components/v4/WorkspaceItemDialog.tsx';
import {t, type StudioLang} from '../components/v4/studioLocale.ts';
import {kernelLabel} from '../components/v4/v4-labels.ts';
import {
  fetchInbox,
  fetchThemePrefs,
  saveThemePrefs,
  updateInboxItem,
} from '../api/workspace-suite-client.ts';
import type {WorkspaceThemePrefs} from '../../../shared/workspace-suite-types.ts';
import {
  PaneLoadingFallback,
  RecoverableErrorBoundary,
} from '../components/v4/RecoverableErrorBoundary.tsx';
import {lazyWithRetry} from '../lib/lazy-with-retry.ts';
import {CHANGELOG_DOCS} from '../i18n.ts';
import '../styles/mp/index.ts';

// Lazy-load heavy views (Excalidraw, Tiptap/Yjs, ReactFlow, xterm.js, secondary
// workspace suite modules) so initial Electron/browser boot parses only the lean chat shell.
const AppLibraryView = lazyWithRetry(
  () =>
    import('../components/v4/AppLibraryView.tsx').then(m => ({
      default: m.AppLibraryView,
    })),
  {reloadKey: 'AppLibraryView'},
);
const ThreadMatrixView = lazyWithRetry(
  () =>
    import('../components/v4/ThreadMatrixView.tsx').then(m => ({
      default: m.ThreadMatrixView,
    })),
  {reloadKey: 'ThreadMatrixView'},
);
const EngineeringDashboardView = lazyWithRetry(
  () =>
    import('../components/v4/EngineeringDashboardView.tsx').then(m => ({
      default: m.EngineeringDashboardView,
    })),
  {reloadKey: 'EngineeringDashboardView'},
);
const EngineeringInboxView = lazyWithRetry(
  () =>
    import('../components/v4/EngineeringInboxView.tsx').then(m => ({
      default: m.EngineeringInboxView,
    })),
  {reloadKey: 'EngineeringInboxView'},
);
const EngineeringMeetingsView = lazyWithRetry(
  () =>
    import('../components/v4/EngineeringMeetingsView.tsx').then(m => ({
      default: m.EngineeringMeetingsView,
    })),
  {reloadKey: 'EngineeringMeetingsView'},
);
const EngineeringMemoryView = lazyWithRetry(
  () =>
    import('../components/v4/EngineeringMemoryView.tsx').then(m => ({
      default: m.EngineeringMemoryView,
    })),
  {reloadKey: 'EngineeringMemoryView'},
);
const EngineeringNotesDocsView = lazyWithRetry(
  () =>
    import('../components/v4/EngineeringNotesDocsView.tsx').then(m => ({
      default: m.EngineeringNotesDocsView,
    })),
  {reloadKey: 'EngineeringNotesDocsView'},
);
const RequirementSpecWorkbenchView = lazyWithRetry(
  () =>
    import('../components/v4/RequirementSpecWorkbenchView.tsx').then(m => ({
      default: m.RequirementSpecWorkbenchView,
    })),
  {reloadKey: 'RequirementSpecWorkbenchView'},
);
const EngineeringTasksView = lazyWithRetry(
  () =>
    import('../components/v4/EngineeringTasksView.tsx').then(m => ({
      default: m.EngineeringTasksView,
    })),
  {reloadKey: 'EngineeringTasksView'},
);
const EngineeringWhiteboardsView = lazyWithRetry(
  () =>
    import('../components/v4/EngineeringWhiteboardsView.tsx').then(m => ({
      default: m.EngineeringWhiteboardsView,
    })),
  {reloadKey: 'EngineeringWhiteboardsView'},
);
const EngineeringWorkflowsView = lazyWithRetry(
  () =>
    import('../components/v4/EngineeringWorkflowsView.tsx').then(m => ({
      default: m.EngineeringWorkflowsView,
    })),
  {reloadKey: 'EngineeringWorkflowsView'},
);
const FeedbackTriageView = lazyWithRetry(
  () =>
    import('../components/v4/FeedbackTriageView.tsx').then(m => ({
      default: m.FeedbackTriageView,
    })),
  {reloadKey: 'FeedbackTriageView'},
);
const LibraryViews = lazyWithRetry(
  () =>
    import('../components/v4/LibraryViews.tsx').then(m => ({
      default: m.LibraryViews,
    })),
  {reloadKey: 'LibraryViews'},
);
const RightWorkspacePane = lazyWithRetry(
  () =>
    import('../components/v4/RightWorkspacePane.tsx').then(m => ({
      default: m.RightWorkspacePane,
    })),
  {reloadKey: 'RightWorkspacePane'},
);
const BotWorkspaceCenterView = lazyWithRetry(
  () =>
    import('../components/v4/BotWorkspaceCenterView.tsx').then(m => ({
      default: m.BotWorkspaceCenterView,
    })),
  {reloadKey: 'BotWorkspaceCenterView'},
);
const BotGroupRoomView = lazyWithRetry(
  () =>
    import('../components/v4/bots/BotGroupRoomView.tsx').then(m => ({
      default: m.BotGroupRoomView,
    })),
  {reloadKey: 'BotGroupRoomView'},
);
const TwinGraphView = lazyWithRetry(
  () =>
    import('../components/v4/TwinGraphView.tsx').then(m => ({
      default: m.TwinGraphView,
    })),
  {reloadKey: 'TwinGraphView'},
);

export interface ForgeStudioAppProps {
  readonly onSwitchToLegacy: () => void;
}

const DEFAULT_ROUTING: Record<TaskNodeRole, KernelId> = {
  architect: 'claude-code',
  coder: 'codex',
  tester: 'gemini-cli',
  reviewer: 'claude-code',
  steward: 'native-api',
};

const SEED_TRIAGE_TOPICS: readonly TriageTopic[] = [
  {
    id: 'triage-seed-1',
    title: '并行开发波次完成前，编码角色与独立审校角色须保持物理模型隔离',
    category: 'verification',
    status: 'open',
    severity: 'critical',
    author: 'claude-code',
    participants: ['claude-code', 'codex', 'master'],
    votes: 6,
    tags: ['verification', 'anti-self-approval', 'http-409'],
    body: '当编码工作由某个底层引擎或模型完成时，独立审校自动拦截自写自审（HTTP 409），确保需由不同供应商或内核完成复核。',
    createdAt: new Date(Date.now() - 45 * 60 * 1000).toISOString(),
    replies: [
      {
        id: 'seed-r1',
        author: 'master',
        body: '严格模式已在后端验收接口执行防自批阻断，并在右侧审校面板提示物理隔离原因。',
        createdAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
      },
    ],
  },
  {
    id: 'triage-seed-2',
    title: '实时共编 PRD 修改与白板画布节点拖拽须双向同步更新 Spec 契约',
    category: 'architecture',
    status: 'open',
    severity: 'medium',
    author: 'master',
    participants: ['human', 'master'],
    votes: 4,
    tags: ['whiteboard', 'prd-spec', 'pin'],
    body: '团队成员在左侧聊天或右侧 PRD 块中添加 @mention 批注、编辑 Markdown 或整理白板拓扑时，均会自动触发 Spec 契约同步与历史增量追踪。',
    createdAt: new Date(Date.now() - 120 * 60 * 1000).toISOString(),
    replies: [],
  },
];

const SEED_TRIAGE_TOPICS_EN: Readonly<
  Record<
    string,
    {
      readonly title: string;
      readonly body: string;
      readonly replies?: Readonly<Record<string, string>>;
    }
  >
> = {
  'triage-seed-1': {
    title:
      'Enforce Coder / Independent Auditor kernel separation before parallel execution merges',
    body: 'When a parallel wave is implemented by one model or CLI kernel, the Independent Audit gate automatically blocks self-approval (HTTP 409) unless verified by a distinct provider or kernel.',
    replies: {
      'seed-r1':
        'Strict separation policy is enforced at the ship review endpoint and surfaced in the Verify tab.',
    },
  },
  'triage-seed-2': {
    title:
      'Keep Google-Docs Design Doc edits and Architecture Board topology synchronized with Spec IR',
    body: 'Anchored comments, accepted text suggestions, Markdown edits, or whiteboard node updates trigger Spec IR recompilation and revision diff history.',
  },
};

function localizeTriageTopics(
  topics: readonly TriageTopic[],
  lang: StudioLang,
): readonly TriageTopic[] {
  if (lang === 'zh-CN') return topics;
  return topics.map(topic => {
    const tr = SEED_TRIAGE_TOPICS_EN[topic.id];
    if (!tr) return topic;
    return {
      ...topic,
      title: tr.title,
      body: tr.body,
      replies: topic.replies.map(r => ({
        ...r,
        body: tr.replies?.[r.id] ?? r.body,
      })),
    };
  });
}

function readInitialTheme(): 'light' | 'dark' {
  try {
    const saved = window.localStorage.getItem('harnessless.v4.theme');
    if (saved === 'dark' || saved === 'light') {
      return saved;
    }
  } catch {
    // Ignore storage read errors.
  }
  return 'light';
}

function readPreferences(): StudioPreferences {
  let lang: StudioLang = 'zh-CN';
  try {
    const mpLang = window.localStorage.getItem('mp:language:v1');
    if (mpLang === 'en' || mpLang === 'zh-CN') {
      lang = mpLang;
    }
    const raw = window.localStorage.getItem('harnessless.v4.prefs');
    if (raw) {
      return {
        ...DEFAULT_PREFERENCES,
        language: lang,
        ...(JSON.parse(raw) as object),
      };
    }
  } catch {
    // Ignore storage errors.
  }
  return {...DEFAULT_PREFERENCES, language: lang};
}

function readTriageTopics(): readonly TriageTopic[] {
  try {
    const raw = window.localStorage.getItem('harnessless.v4.triage.topics');
    if (raw) {
      const parsed = JSON.parse(raw) as TriageTopic[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // Ignore storage errors.
  }
  return SEED_TRIAGE_TOPICS;
}

interface NavHistoryEntry {
  readonly nav: SidebarNavView;
  readonly sessionId: string | null;
  readonly recordId?: string;
  readonly chatAnchor?: {readonly postId: string; readonly channelId: string};
}

type SuiteRecordPage = QuickChatRecordPage;

function readSuiteRecordLink(): {page: SuiteRecordPage; id: string} | null {
  const match =
    /^#(meetings|notes|tasks|attention|whiteboards)\/([a-z0-9_-]+)$/i.exec(
      window.location.hash,
    );
  const page = match?.[1];
  const id = match?.[2];
  return id && isQuickChatRecordPage(page) ? {page, id} : null;
}

function readQuickChatPageLink(): QuickChatPage | null {
  const page = window.location.hash.slice(1);
  return isQuickChatPage(page) ? page : null;
}

export function ForgeStudioApp({
  onSwitchToLegacy,
}: ForgeStudioAppProps): ReactElement {
  const [theme, setTheme] = useState<'light' | 'dark'>(readInitialTheme);
  const [preferences, setPreferences] =
    useState<StudioPreferences>(readPreferences);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [, setRailManualExpanded] = useState(false);
  const [activeNav, setActiveNav] = useState<SidebarNavView>(
    () => readSuiteRecordLink()?.page ?? readQuickChatPageLink() ?? 'chat',
  );
  const [suiteRecord, setSuiteRecord] = useState(readSuiteRecordLink);
  const [, setTitleQuickHost] = useState<HTMLSpanElement | null>(null);
  const [, setPageQuickHost] = useState<HTMLSpanElement | null>(null);
  const [, setQuickRecords] = useState<
    Partial<Record<QuickChatPage, QuickChatRecordSelection | null>>
  >({});
  const quickSelection = useMemo(() => {
    const report =
      (page: QuickChatPage) =>
      (record: QuickChatRecordSelection | null): void => {
        setQuickRecords(current =>
          current[page]?.id === record?.id &&
          current[page]?.title === record?.title
            ? current
            : {...current, [page]: record},
        );
      };
    return {
      attention: report('attention'),
      meetings: report('meetings'),
      tasks: report('tasks'),
      notes: report('notes'),
      whiteboards: report('whiteboards'),
    };
  }, []);
  useEffect(() => {
    const handleRecordLink = (): void => {
      const link = readSuiteRecordLink();
      const page = link?.page ?? readQuickChatPageLink();
      if (!page) return;
      setSuiteRecord(link);
      setActiveNav(page);
    };
    window.addEventListener('hashchange', handleRecordLink);
    return () => window.removeEventListener('hashchange', handleRecordLink);
  }, []);
  useEffect(() => {
    if (
      suiteRecord &&
      suiteRecord.page !== activeNav &&
      readSuiteRecordLink()?.page !== activeNav
    ) {
      setSuiteRecord(null);
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search}`,
      );
    }
  }, [activeNav, suiteRecord]);
  const [openTabs, setOpenTabs] = useState<readonly CenterWorkspaceTab[]>([]);
  const [activeCenterTabId, setActiveCenterTabId] = useState<string | null>(
    null,
  );
  const [detectedClis, setDetectedClis] = useState<
    readonly DiscoveredLocalCli[]
  >([]);
  const [activeChannel, setActiveChannel] = useState<string>('requirements');
  const [prefillMention, setPrefillMention] = useState<{
    readonly handle: string;
    readonly nonce: number;
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPage, setSettingsPage] = useState<SettingsPageId>('general');
  const [themesOpen, setThemesOpen] = useState(false);
  const [themePrefs, setThemePrefs] = useState<WorkspaceThemePrefs>({
    appearance: 'light',
    accent: 'neutral',
    density: 'comfortable',
    updatedAt: '',
  });
  const [infoDialog, setInfoDialog] = useState<StudioInfoDialogKind | null>(
    null,
  );
  const [managedItem, setManagedItem] = useState<WorkspaceItem | null>(null);
  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [folderDraftPath, setFolderDraftPath] = useState('.');
  const [preferredMode, setPreferredMode] = useState<SessionMode>(
    preferences.defaultMode,
  );
  const [catchupOnly, setCatchupOnly] = useState(false);

  const [sessions, setSessions] = useState<readonly MasterSession[]>([]);
  const [activeSessionId, renderSessionId] = useState<string | null>(null);
  const selectedSession = useRef<string | null>(null);
  const newProjectRequest = useRef<string | null>(null);
  const selectionVersion = useRef(0);
  const detailRequest = useRef(0);
  const threadEventsRequest = useRef(0);
  const bootstrapRequest = useRef(0);
  const [chatDrafts] = useState(() => {
    const scope = window.harnessless?.chatDraftScope;
    if (scope) {
      try {
        return new ChatDrafts({
          data: window.localStorage,
          key: `harnessless.chat-drafts.${scope}`,
        });
      } catch {
        // Continue editing if Chromium has disabled the window's storage.
      }
    }
    try {
      return new ChatDrafts({
        data: window.sessionStorage,
        key: 'harnessless.browser.chat-drafts',
      });
    } catch {
      return new ChatDrafts();
    }
  });
  useEffect(() => {
    window.addEventListener('pagehide', chatDrafts.flush);
    const reload = (event: KeyboardEvent): void => {
      if (
        !window.harnessless?.chatDraftScope ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        (!event.ctrlKey && !event.metaKey) ||
        event.key.toLowerCase() !== 'r'
      )
        return;
      event.preventDefault();
      chatDrafts.flush();
      window.location.reload();
    };
    window.addEventListener('keydown', reload, true);
    return () => {
      window.removeEventListener('pagehide', chatDrafts.flush);
      window.removeEventListener('keydown', reload, true);
    };
  }, [chatDrafts]);
  const chatPending = useSyncExternalStore(chatDrafts.subscribeToPending, () =>
    chatDrafts.isPending(activeSessionId),
  );
  const [loadedDetail, setDetail] = useState<V4SessionDetail | null>(null);
  const [botSidebarSummary, setBotSidebarSummary] =
    useState<BotSidebarSummaryPayload | null>(null);
  const [activeBotId, setActiveBotId] = useState<string | null>(null);
  const [activeBotGroupId, setActiveBotGroupId] = useState<string | null>(null);
  const [newBotGroupOpen, setNewBotGroupOpen] = useState(false);

  const refreshBotSidebarSummary = useCallback(async () => {
    try {
      const next = await getBotSidebarSummary();
      setBotSidebarSummary(next);
    } catch {
      // Keep previous snapshot on transient fetch error.
    }
  }, []);

  useEffect(() => {
    void refreshBotSidebarSummary();
    const timer = window.setInterval(() => {
      void refreshBotSidebarSummary();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [refreshBotSidebarSummary]);
  const detail =
    loadedDetail?.session.id === activeSessionId ? loadedDetail : null;
  const [kernels, setKernels] = useState<readonly NativeKernelCard[]>([]);
  const [roleRouting, setRoleRouting] =
    useState<Record<TaskNodeRole, KernelId>>(DEFAULT_ROUTING);
  const [gateway, setGateway] = useState<GatewaySnapshot | null>(null);
  const [dashboard, setDashboard] = useState<DashboardSummaryPayload | null>(
    null,
  );
  const [hostedApps, setHostedApps] = useState<readonly HostedAppCard[]>([]);
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);
  const [pendingCommandApprovals, setPendingCommandApprovals] = useState<
    readonly PendingApprovalRecord[]
  >([]);
  const [superagentOverview, setSuperagentOverview] =
    useState<SuperAgentOverviewPayload | null>(null);
  const [focusedDecision, setFocusedDecision] =
    useState<DecisionLedgerItem | null>(null);
  const lastDecisionReplyFocus = useRef<string | null>(null);
  const [twinGraph, setTwinGraph] = useState<TwinWorkflowGraph | null>(null);
  const [sessionPlan, setSessionPlan] = useState<SessionPlanView | null>(null);
  const [taskDrawerPinned, setTaskDrawerPinned] = useState(false);
  const planRequestRef = useRef(0);
  const [triageTopics, setTriageTopics] =
    useState<readonly TriageTopic[]>(readTriageTopics);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [paneDock, setPaneDock] = useState<'left' | 'right' | 'top' | 'bottom'>(
    'right',
  );
  const [paneFill, setPaneFill] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTabId>('doc');
  const [focusedFlowTask, setFocusedFlowTask] = useState<DrawerTaskItem | null>(
    null,
  );
  useEffect(() => {
    setFocusedFlowTask(null);
  }, [activeSessionId]);
  const [loopsResetKey, setLoopsResetKey] = useState(0);
  const [activeThreadRootId, setActiveThreadRootId] = useState<string | null>(
    null,
  );
  const [liveThreads, setLiveThreads] = useState<
    readonly UnifiedThreadProjection[]
  >([]);
  const [sidebarThread, setSidebarThread] = useState(false);
  const [focusedLiveThreadId, setFocusedLiveThreadId] = useState<string | null>(
    null,
  );
  const focusedLiveThreadIdRef = useRef<string | null>(null);
  focusedLiveThreadIdRef.current = focusedLiveThreadId;
  const [focusedThreadEvents, setFocusedThreadEvents] = useState<
    readonly UnifiedThreadEventItem[]
  >([]);
  const [sessionJournalEntries, setSessionJournalEntries] = useState<
    readonly SessionJournalEntry[]
  >([]);
  const [activeTurnsBySession, setActiveTurnsBySession] = useState<
    Record<string, SessionTurnSnapshot>
  >({});
  const [activeTurnsByChannel, setActiveTurnsByChannel] = useState<
    Record<string, SessionTurnSnapshot>
  >({});
  const [latestSessionTurn, setLatestSessionTurn] =
    useState<SessionTurnSnapshot | null>(null);
  const [supersededByTurn, setSupersededByTurn] = useState<
    ReadonlyMap<string, number>
  >(() => new Map());
  const detailChannelsRef = useRef<
    readonly {readonly id: string; readonly slug: string}[]
  >(detail?.channels ?? []);
  detailChannelsRef.current = detail?.channels ?? [];
  const activeChannelRef = useRef<string>(activeChannel);
  activeChannelRef.current = activeChannel;
  const resolvedActiveChannelId = (() => {
    const channels = detail?.channels ?? [];
    const matched = channels.find(
      c => c.id === activeChannel || c.slug === activeChannel,
    );
    return matched?.id ?? channels[0]?.id ?? activeChannel;
  })();
  const activeSessionTurn = activeSessionId
    ? (activeTurnsByChannel[`${activeSessionId}:${resolvedActiveChannelId}`] ??
      activeTurnsBySession[activeSessionId] ??
      null)
    : null;
  const activeSessionTurnRef = useRef<SessionTurnSnapshot | null>(null);
  activeSessionTurnRef.current = activeSessionTurn;
  const sessionJournalEntriesRef = useRef<readonly SessionJournalEntry[]>(
    sessionJournalEntries,
  );
  sessionJournalEntriesRef.current = sessionJournalEntries;
  const activeTurnsBySessionRef =
    useRef<Record<string, SessionTurnSnapshot>>(activeTurnsBySession);
  activeTurnsBySessionRef.current = activeTurnsBySession;
  const activeTurnsByChannelRef =
    useRef<Record<string, SessionTurnSnapshot>>(activeTurnsByChannel);
  activeTurnsByChannelRef.current = activeTurnsByChannel;
  const latestSessionTurnRef = useRef<SessionTurnSnapshot | null>(
    latestSessionTurn,
  );
  latestSessionTurnRef.current = latestSessionTurn;
  const supersededByTurnRef =
    useRef<ReadonlyMap<string, number>>(supersededByTurn);
  supersededByTurnRef.current = supersededByTurn;
  const [focusedDocBlockId, setFocusedDocBlockId] = useState<string | null>(
    null,
  );
  const [activeProfileMemberId, setActiveProfileMemberId] = useState<
    string | null
  >(null);
  const [rightWidthPx, setRightWidthPx] = useState(560);
  const [isDraggingSplitter, setIsDraggingSplitter] = useState(false);

  const [navHistory, setNavHistory] = useState<readonly NavHistoryEntry[]>([
    {nav: 'chat', sessionId: null},
  ]);
  const [navCursor, setNavCursor] = useState(0);

  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [sessionLoadError, setSessionLoadError] = useState<string | null>(null);
  const [selfApprovalBlockedMsg, setSelfApprovalBlockedMsg] = useState<
    string | null
  >(null);

  const dragStartRef = useRef<{
    readonly x: number;
    readonly width: number;
  } | null>(null);
  const smokeHandledRef = useRef(false);

  const setActiveSessionId = useCallback((id: string | null) => {
    selectionVersion.current++;
    setSidebarThread(false);
    if (id === null) newProjectRequest.current = null;
    if (selectedSession.current === id) return;
    selectedSession.current = id;
    setDetail(null);
    focusedLiveThreadIdRef.current = null;
    setFocusedLiveThreadId(null);
    setFocusedThreadEvents([]);
    detailRequest.current++;
    setPendingCommandApprovals([]);
    setSessionJournalEntries([]);
    setLatestSessionTurn(null);
    setSupersededByTurn(new Map());
    setTwinGraph(null);
    setSessionPlan(null);
    setTaskDrawerPinned(false);
    setSessionLoadError(null);
    setErrorText(null);
    setActiveThreadRootId(null);
    setActiveChannel('requirements');
    if (id === BOT_INBOX_SESSION_ID) setInspectorOpen(false);
    renderSessionId(id);
  }, []);

  useEffect(() => {
    document.body.classList.add('studio');
    return () => {
      document.body.classList.remove('studio');
      document.body.removeAttribute('data-ds-dark-theme');
      delete document.documentElement.dataset['theme'];
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
    document.documentElement.dataset['mode'] = theme;
    document.body.toggleAttribute('data-ds-dark-theme', theme === 'dark');
    void window.harnessless?.setWindowTheme?.(theme);
  }, [theme]);

  useEffect(() => {
    void fetchThemePrefs()
      .then(res => {
        setThemePrefs(res.theme);
        if (res.theme.accent && res.theme.accent !== 'neutral') {
          document.documentElement.dataset['accent'] = res.theme.accent;
        } else {
          delete document.documentElement.dataset['accent'];
        }
        document.documentElement.dataset['density'] = res.theme.density;
      })
      .catch(() => undefined);
  }, []);

  const handleUpdateThemePrefs = useCallback(
    (patch: Partial<WorkspaceThemePrefs>) => {
      setThemePrefs(prev => {
        const next: WorkspaceThemePrefs = {
          ...prev,
          ...patch,
          updatedAt: new Date().toISOString(),
        };
        if (next.accent && next.accent !== 'neutral') {
          document.documentElement.dataset['accent'] = next.accent;
        } else {
          delete document.documentElement.dataset['accent'];
        }
        document.documentElement.dataset['density'] = next.density;
        if (patch.appearance) {
          const resolvedMode: 'light' | 'dark' =
            patch.appearance === 'system'
              ? window.matchMedia?.('(prefers-color-scheme: dark)').matches
                ? 'dark'
                : 'light'
              : patch.appearance;
          setTheme(resolvedMode);
          try {
            window.localStorage.setItem('harnessless.v4.theme', resolvedMode);
          } catch {
            // Ignore storage errors.
          }
        }
        void saveThemePrefs(next).catch(() => undefined);
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    document.documentElement.lang = preferences.language;
    try {
      window.localStorage.setItem('mp:language:v1', preferences.language);
    } catch {
      // Ignore storage errors.
    }
  }, [preferences.language]);

  const persistTopics = (next: readonly TriageTopic[]): void => {
    setTriageTopics(next);
    try {
      window.localStorage.setItem(
        'harnessless.v4.triage.topics',
        JSON.stringify(next),
      );
    } catch {
      // Ignore quota errors.
    }
  };

  const pushHistory = useCallback(
    (entry: NavHistoryEntry, origin?: NavHistoryEntry) => {
      selectionVersion.current++;
      setNavHistory(prev => {
        const sliced = prev.slice(0, navCursor + 1);
        const last = sliced[sliced.length - 1];
        if (
          !origin &&
          last &&
          last.nav === entry.nav &&
          last.sessionId === entry.sessionId &&
          last.recordId === entry.recordId
        ) {
          return prev;
        }
        if (origin) {
          if (last?.nav === origin.nav) sliced[sliced.length - 1] = origin;
          else sliced.push(origin);
        }
        const next = [...sliced, entry];
        setNavCursor(next.length - 1);
        return next;
      });
    },
    [navCursor],
  );

  const loadSessionDetail = useCallback(
    async (sessionId: string) => {
      if (selectedSession.current !== sessionId) return;
      const request = ++detailRequest.current;
      try {
        const isInbox = sessionId === BOT_INBOX_SESSION_ID;
        const [next, appr, journalRes, twinRes, planRes] = await Promise.all([
          isInbox
            ? v4Api.openBotInbox(preferences.language)
            : v4Api.getSession(sessionId),
          v4Api.listCommandApprovals(sessionId).catch(() => null),
          v4Api.getSessionJournal(sessionId).catch(() => null),
          isInbox ? null : v4Api.getTwinGraph(sessionId).catch(() => null),
          isInbox
            ? null
            : v4Api
                .getSessionPlan(sessionId, activeChannelRef.current)
                .catch(() => null),
        ]);
        if (request !== detailRequest.current) return;
        setDetail(next);
        if (appr) setPendingCommandApprovals(appr.approvals);
        if (journalRes) {
          setSessionJournalEntries(journalRes.entries);
          setLatestSessionTurn(journalRes.latestTurn ?? journalRes.activeTurn);
          const incoming = journalRes.activeTurn ?? journalRes.latestTurn;
          if (incoming) {
            const chanKey = `${sessionId}:${incoming.channelId || 'main'}`;
            setActiveTurnsByChannel(prev => {
              const current = prev[chanKey] ?? null;
              if (current && !shouldAcceptTurnStateUpdate(current, incoming)) {
                return prev;
              }
              if (isActiveTurnState(incoming.state)) {
                return {...prev, [chanKey]: incoming};
              }
              if (!current) return prev;
              const copy = {...prev};
              delete copy[chanKey];
              return copy;
            });
          }
          setActiveTurnsBySession(prev => {
            const current = prev[sessionId] ?? null;
            if (!incoming) {
              if (!current) return prev;
              const copy = {...prev};
              delete copy[sessionId];
              return copy;
            }
            if (current && !shouldAcceptTurnStateUpdate(current, incoming)) {
              return prev;
            }
            if (isActiveTurnState(incoming.state)) {
              return {...prev, [sessionId]: incoming};
            }
            const copy = {...prev};
            delete copy[sessionId];
            return copy;
          });
        }
        setTwinGraph(twinRes?.graph ?? null);
        setSessionPlan(planRes?.plan ?? null);
        setPreferredMode(next.session.mode);
        setSessionLoadError(null);
      } catch (err) {
        if (request === detailRequest.current) {
          setSessionLoadError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [preferences.language],
  );

  const loadBootstrap = useCallback(async () => {
    const request = ++bootstrapRequest.current;
    try {
      const [boot, ov, threadList] = await Promise.all([
        v4Api.getBootstrap(),
        v4Api.getSuperAgentOverview().catch(() => null),
        v4Api.listThreads().catch(() => null),
      ]);
      if (request !== bootstrapRequest.current) return;
      setSessions(boot.sessions);
      setKernels(boot.kernels);
      setRoleRouting({...DEFAULT_ROUTING, ...boot.roleRouting});
      setGateway(boot.gateway ?? null);
      setDashboard(boot.dashboard ?? null);
      setHostedApps(boot.hostedApps);
      setPendingApprovalsCount(boot.pendingApprovalsCount);
      if (ov) setSuperagentOverview(ov);
      if (threadList) setLiveThreads(threadList.threads);
      if (!selectionVersion.current && window.location.hash !== '#smoke-home') {
        const requested = /^#chat\/([a-z0-9_-]+)$/i.exec(
          window.location.hash,
        )?.[1];
        const lastChat =
          requested && boot.sessions.some(session => session.id === requested)
            ? {sessionId: requested, channel: 'requirements'}
            : chatDrafts.getLocation();
        if (requested)
          window.history.replaceState(
            null,
            '',
            window.location.pathname + window.location.search,
          );
        if (
          lastChat &&
          (lastChat.sessionId === null ||
            lastChat.sessionId === BOT_INBOX_SESSION_ID ||
            boot.sessions.some(session => session.id === lastChat.sessionId))
        ) {
          setActiveSessionId(lastChat.sessionId);
          setActiveChannel(lastChat.channel);
          if (!window.location.hash) setActiveNav('chat');
        } else {
          setActiveSessionId(
            boot.activeSessionId ?? boot.sessions[0]?.id ?? null,
          );
        }
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  }, [chatDrafts, setActiveSessionId]);

  const handleAdvanceTwin = useCallback(async () => {
    if (!activeSessionId) return;
    setBusy(true);
    try {
      const res = await v4Api.advanceTwinGraph(activeSessionId);
      setTwinGraph(res.graph);
      const ov = await v4Api.getSuperAgentOverview().catch(() => null);
      if (ov) setSuperagentOverview(ov);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [activeSessionId]);

  const handleRollbackTwin = useCallback(
    async (targetNodeId: string, reason: string) => {
      if (!activeSessionId) return;
      setBusy(true);
      try {
        const res = await v4Api.rollbackTwinGraph(
          activeSessionId,
          targetNodeId,
          reason,
        );
        setTwinGraph(res.graph);
        const ov = await v4Api.getSuperAgentOverview().catch(() => null);
        if (ov) setSuperagentOverview(ov);
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [activeSessionId],
  );

  const handleToggleTwinPhase = useCallback(
    async (phaseId: string) => {
      if (!activeSessionId) return;
      try {
        const res = await v4Api.toggleTwinPhase(activeSessionId, phaseId);
        setTwinGraph(res.graph);
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSessionId],
  );

  const handleResolveAttention = useCallback(
    async (
      item: SuperAgentAttentionItem,
      decision: 'approve' | 'reject',
    ): Promise<void> => {
      setBusy(true);
      try {
        if (item.threadId) {
          await v4Api.steerThread(item.threadId, {
            action: decision === 'approve' ? 'continue' : 'pause',
            language: preferences.language,
          });
        } else if (item.approvalId) {
          await v4Api.resolveCommandApproval(item.sessionId, item.approvalId, {
            action: decision,
          });
        } else if (item.nodeId) {
          if (decision === 'approve') {
            await v4Api.advanceTwinGraph(item.sessionId);
          } else {
            const gRes = await v4Api.getTwinGraph(item.sessionId);
            const cp = gRes.graph.nodes.find(n => n.code === 'CP-1');
            if (cp) {
              await v4Api.rollbackTwinGraph(
                item.sessionId,
                cp.id,
                'Rolled back from Attention Inbox',
              );
            }
          }
        }
        const [ov, inboxRes] = await Promise.all([
          v4Api.getSuperAgentOverview().catch(() => null),
          fetchInbox().catch(() => null),
        ]);
        if (ov) setSuperagentOverview(ov);
        if (inboxRes) {
          const matchingIds = inboxRes.items
            .filter(
              inb =>
                !inb.resolved &&
                ((item.decision?.id &&
                  inb.entityType === 'decision' &&
                  inb.entityId === item.decision.id) ||
                  (item.threadId && inb.sourceLabel === item.threadId)),
            )
            .map(inb => inb.id);
          if (matchingIds.length > 0) {
            const note = t(
              preferences.language,
              '已在 Bot 主对话处理',
              'Handled in Bot chat',
            );
            await Promise.all(
              matchingIds.map(id =>
                updateInboxItem(id, {
                  read: true,
                  resolved: true,
                  resolutionNote: note,
                }).catch(() => null),
              ),
            );
          }
        }
        if (activeSessionId === item.sessionId) {
          await loadSessionDetail(item.sessionId);
        }
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [activeSessionId, preferences.language, loadSessionDetail],
  );

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  // Smoke verification hashes for clean Electron multi-screen visual audit
  useEffect(() => {
    if (smokeHandledRef.current) {
      return;
    }
    const hash = window.location.hash;
    if (hash !== '#delivery' && !hash.startsWith('#smoke-')) {
      return;
    }
    smokeHandledRef.current = true;
    if (hash !== '#delivery') setPreferredMode('team');

    if (hash === '#delivery') {
      setActiveNav('chat');
      setInspectorOpen(true);
      setActiveTab('delivery');
      setRightWidthPx(640);
    } else if (hash === '#smoke-home') {
      setActiveNav('chat');
      setActiveSessionId(null);
      setDetail(null);
      setInspectorOpen(false);
    } else if (hash === '#smoke-settings') {
      setActiveNav('chat');
      setSettingsPage('models');
      setSettingsOpen(true);
    } else if (hash === '#smoke-dashboard') {
      setActiveNav('dashboard');
      setInspectorOpen(false);
      void v4Api
        .demoRun({mode: 'team'})
        .then(next => {
          setDetail(next);
          setActiveSessionId(next.session.id);
          void loadBootstrap();
        })
        .catch(() => {});
    } else if (hash === '#smoke-triage') {
      setActiveNav('triage');
      setInspectorOpen(false);
      void v4Api
        .demoRun({mode: 'team'})
        .then(next => {
          setDetail(next);
          setActiveSessionId(next.session.id);
          void loadBootstrap();
        })
        .catch(() => {});
    } else if (hash === '#smoke-doc') {
      setActiveNav('chat');
      setActiveChannel('requirements');
      setInspectorOpen(true);
      setActiveTab('doc');
      setRightWidthPx(660);
      void v4Api
        .demoRun({mode: 'team'})
        .then(next => {
          setDetail(next);
          setActiveSessionId(next.session.id);
          const firstCh = next.channels?.[0]?.id;
          if (firstCh) setActiveChannel(firstCh);
          void loadBootstrap();
        })
        .catch(() => {});
    } else if (hash === '#smoke-thread') {
      setActiveNav('chat');
      setActiveChannel('requirements');
      setInspectorOpen(true);
      setActiveTab('thread');
      setRightWidthPx(560);
      void v4Api
        .demoRun({mode: 'team'})
        .then(next => {
          setDetail(next);
          setActiveSessionId(next.session.id);
          const root =
            next.posts?.find(p => !p.parentPostId && (p.replyCount ?? 0) > 0) ??
            next.posts?.find(p => !p.parentPostId);
          if (root) setActiveThreadRootId(root.id);
          void loadBootstrap();
        })
        .catch(() => {});
    } else if (hash === '#smoke-verify') {
      setActiveNav('chat');
      setInspectorOpen(true);
      setActiveTab('verify');
      setRightWidthPx(640);
      void v4Api
        .demoRun({mode: 'team'})
        .then(next => {
          setDetail(next);
          setActiveSessionId(next.session.id);
          void loadBootstrap();
        })
        .catch(() => {});
    } else if (hash === '#smoke-board' || hash === '#smoke-workspace') {
      setActiveNav('chat');
      setActiveChannel('architecture');
      setInspectorOpen(true);
      setActiveTab('board');
      setRightWidthPx(680);
      void v4Api
        .demoRun({mode: 'team'})
        .then(next => {
          setDetail(next);
          setActiveSessionId(next.session.id);
          void loadBootstrap();
        })
        .catch(() => {});
    }
  }, [loadBootstrap]);

  useEffect(() => {
    if (activeSessionId) {
      void loadSessionDetail(activeSessionId);
    } else {
      setDetail(null);
      setPendingCommandApprovals([]);
    }
  }, [activeSessionId, loadSessionDetail]);

  useEffect(() => {
    let disposed = false;
    let refreshing = false;
    let queued = false;
    let needsDetail = false;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        while (queued && !disposed) {
          queued = false;
          const sessionToRead = needsDetail ? activeSessionId : null;
          needsDetail = false;
          await Promise.all([
            loadBootstrap(),
            sessionToRead ? loadSessionDetail(sessionToRead) : undefined,
          ]);
        }
      } finally {
        refreshing = false;
      }
    };
    const threadSortRank = (
      status: UnifiedThreadProjection['status'],
    ): number => {
      switch (status) {
        case 'awaiting_human':
        case 'waiting':
          return 0;
        case 'stalled':
          return 1;
        case 'failed':
          return 2;
        case 'running':
        case 'starting':
        case 'monitoring':
          return 3;
        case 'queued':
        case 'paused':
          return 4;
        default:
          return 5;
      }
    };
    const matchesActiveChannel = (candidateChannelId?: string): boolean => {
      if (!candidateChannelId) return true;
      const currentChannel = activeChannelRef.current;
      const channels = detailChannelsRef.current;
      const matched = channels.find(
        c => c.id === currentChannel || c.slug === currentChannel,
      );
      if (
        candidateChannelId === currentChannel ||
        (matched &&
          (candidateChannelId === matched.id ||
            candidateChannelId === matched.slug))
      ) {
        return true;
      }
      if (
        candidateChannelId === 'main' &&
        (channels.length === 0 || !matched || matched.id === channels[0]?.id)
      ) {
        return true;
      }
      return false;
    };
    const unsubscribe = v4Api.subscribeEvents(ev => {
      if (!ev.type.startsWith('v4.') && !ev.type.startsWith('session.')) return;
      if (ev.type === 'session.plan.updated' && ev.plan) {
        const nextPlan = ev.plan;
        if (
          activeSessionId &&
          nextPlan.sessionId === activeSessionId &&
          (!ev.sessionId || ev.sessionId === activeSessionId) &&
          matchesActiveChannel(nextPlan.channelId || ev.channelId)
        ) {
          setSessionPlan(prev =>
            !prev ||
            prev.sessionId !== nextPlan.sessionId ||
            prev.channelId !== nextPlan.channelId ||
            nextPlan.revision >= prev.revision
              ? nextPlan
              : prev,
          );
        }
        return;
      }
      if (ev.type === 'session.turn.state' && ev.turn) {
        const nextTurn = ev.turn;
        const chanKey = `${nextTurn.sessionId}:${nextTurn.channelId || 'main'}`;
        setActiveTurnsByChannel(prev => {
          const current = prev[chanKey] ?? null;
          if (!shouldAcceptTurnStateUpdate(current, nextTurn)) return prev;
          if (isActiveTurnState(nextTurn.state)) {
            return {...prev, [chanKey]: nextTurn};
          }
          if (!current) return prev;
          const copy = {...prev};
          delete copy[chanKey];
          return copy;
        });
        setActiveTurnsBySession(prev => {
          const current = prev[nextTurn.sessionId] ?? null;
          if (!shouldAcceptTurnStateUpdate(current, nextTurn)) return prev;
          if (isActiveTurnState(nextTurn.state)) {
            return {...prev, [nextTurn.sessionId]: nextTurn};
          }
          if (!current) return prev;
          const copy = {...prev};
          delete copy[nextTurn.sessionId];
          return copy;
        });
        if (
          activeSessionId &&
          nextTurn.sessionId === activeSessionId &&
          matchesActiveChannel(nextTurn.channelId)
        ) {
          setLatestSessionTurn(prev =>
            shouldAcceptTurnStateUpdate(prev, nextTurn) ? nextTurn : prev,
          );
          if (isTerminalTurnState(nextTurn.state)) {
            queued = true;
            needsDetail = true;
            void refresh();
          }
        }
        return;
      }
      if (
        ev.type === 'session.journal.superseded' &&
        ev.turnId &&
        typeof ev.supersededAttemptId === 'number' &&
        typeof ev.nextAttemptId === 'number'
      ) {
        if (
          activeSessionId &&
          ev.sessionId === activeSessionId &&
          matchesActiveChannel(ev.channelId)
        ) {
          const supersededEvent = {
            sessionId: ev.sessionId,
            channelId: ev.channelId ?? '',
            turnId: ev.turnId,
            supersededAttemptId: ev.supersededAttemptId,
            nextAttemptId: ev.nextAttemptId,
          };
          setSupersededByTurn(prev => {
            const next = new Map(prev);
            const cur = next.get(supersededEvent.turnId) ?? 0;
            if (supersededEvent.supersededAttemptId > cur) {
              next.set(
                supersededEvent.turnId,
                supersededEvent.supersededAttemptId,
              );
            }
            return next;
          });
          setSessionJournalEntries(prev =>
            applySupersededAttempt(prev, supersededEvent),
          );
        }
        return;
      }
      if (ev.type === 'session.journal.entry' && ev.entry) {
        const entry = ev.entry;
        if (
          activeSessionId &&
          entry.sessionId === activeSessionId &&
          matchesActiveChannel(entry.channelId)
        ) {
          if (
            shouldAcceptJournalEntry(
              activeSessionTurnRef.current,
              entry,
              supersededByTurnRef.current,
            )
          ) {
            setSessionJournalEntries(prev =>
              upsertSessionJournalEntry(prev, entry),
            );
          }
        }
        return;
      }
      if (ev.type.startsWith('session.')) return;
      if (ev.type === 'v4.chief.status' || ev.type === 'v4.chief.tool') return;
      if (ev.type === 'v4.thread.updated' && ev.thread) {
        const updated = ev.thread;
        setLiveThreads(prev => {
          const next = prev.slice();
          const idx = next.findIndex(
            item => item.threadId === updated.threadId,
          );
          if (idx >= 0) next[idx] = updated;
          else next.unshift(updated);
          next.sort(
            (a, b) =>
              threadSortRank(a.status) - threadSortRank(b.status) ||
              b.updatedAt.localeCompare(a.updatedAt),
          );
          return next;
        });
        return;
      }
      if (ev.type === 'v4.thread.event' && ev.event && 'threadId' in ev.event) {
        const threadEv = ev.event;
        if (focusedLiveThreadIdRef.current === threadEv.threadId) {
          setFocusedThreadEvents(prev => {
            const index = prev.findIndex(
              item =>
                item.threadId === threadEv.threadId &&
                String(item.id) === String(threadEv.id),
            );
            if (index < 0) return [...prev, threadEv];
            if (
              ![
                'plan-updated',
                'tool-call',
                'assistant-message',
                'native-prompt',
              ].includes(threadEv.kind) ||
              prev[index]!.createdAt > threadEv.createdAt
            )
              return prev;
            return prev.map((item, i) => (i === index ? threadEv : item));
          });
        }
        return;
      }
      queued = true;
      needsDetail ||= Boolean(
        activeSessionId && (!ev.sessionId || ev.sessionId === activeSessionId),
      );
      void refresh();
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [activeSessionId, loadBootstrap, loadSessionDetail]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === ',') {
        e.preventDefault();
        setSettingsOpen(prev => !prev);
      } else if (mod && e.key === '\\') {
        e.preventDefault();
        setInspectorOpen(prev => !prev);
      } else if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(prev => !prev);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setInspectorOpen(prev => !prev);
      } else if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarCollapsed(prev => !prev);
      } else if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setActiveNav('chat');
        setActiveSessionId(null);
        setDetail(null);
        setInspectorOpen(false);
      } else if (mod && e.key === '/') {
        e.preventDefault();
        setInfoDialog(prev => (prev === 'shortcuts' ? null : 'shortcuts'));
      } else if (e.key === 'Escape') {
        if (searchOpen) setSearchOpen(false);
        if (settingsOpen) setSettingsOpen(false);
        if (infoDialog) setInfoDialog(null);
        if (folderDialogOpen) setFolderDialogOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchOpen, settingsOpen, infoDialog, folderDialogOpen]);

  useEffect(() => {
    if (!isDraggingSplitter) {
      return;
    }
    const onMove = (e: MouseEvent): void => {
      const start = dragStartRef.current;
      if (!start) {
        return;
      }
      const delta = start.x - e.clientX;
      const maxW = Math.max(360, Math.round(window.innerWidth * 0.72));
      const clamped = Math.min(maxW, Math.max(320, start.width + delta));
      setRightWidthPx(clamped);
    };
    const onUp = (): void => {
      setIsDraggingSplitter(false);
      dragStartRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isDraggingSplitter]);

  const changeTheme = (next: 'light' | 'dark'): void => {
    setTheme(next);
    try {
      window.localStorage.setItem('harnessless.v4.theme', next);
    } catch {
      // Ignore storage errors.
    }
  };

  const toggleTheme = (): void => {
    changeTheme(theme === 'light' ? 'dark' : 'light');
  };

  const updatePreferences = (patch: Partial<StudioPreferences>): void => {
    setPreferences(prev => {
      const next = {...prev, ...patch};
      try {
        window.localStorage.setItem(
          'harnessless.v4.prefs',
          JSON.stringify(next),
        );
      } catch {
        // Ignore storage errors.
      }
      return next;
    });
  };

  const openSettings = (page: SettingsPageId = 'general'): void => {
    setSettingsPage(page);
    setSettingsOpen(true);
  };

  const withBusy = async (
    fn: () => Promise<void>,
    onError: (message: string) => void = setErrorText,
  ): Promise<boolean> => {
    setBusy(true);
    setErrorText(null);
    try {
      await fn();
      return true;
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const applySessionDetail = (next: V4SessionDetail): boolean => {
    void loadBootstrap();
    if (selectedSession.current !== next.session.id) return false;
    detailRequest.current++;
    setDetail(next);
    setPreferredMode(next.session.mode);
    setHostedApps(prev =>
      next.hostedApps.length > 0 ? next.hostedApps : prev,
    );
    return true;
  };

  const loadFocusedThreadEvents = useCallback(async (threadId: string) => {
    const request = ++threadEventsRequest.current;
    try {
      const res = await v4Api.getThreadEvents(threadId);
      if (request !== threadEventsRequest.current) return;
      if (focusedLiveThreadIdRef.current === threadId) {
        setFocusedThreadEvents(live => {
          const history = new Map(
            res.events.map(event => [String(event.id), event]),
          );
          for (const event of live) {
            if (
              event.threadId !== threadId ||
              res.hiddenEventIds?.includes(String(event.id))
            )
              continue;
            const stored = history.get(String(event.id));
            const livePromptStatus = (
              event.data as {prompt?: {status?: unknown}} | undefined
            )?.prompt?.status;
            const storedPromptStatus = (
              stored?.data as {prompt?: {status?: unknown}} | undefined
            )?.prompt?.status;
            if (
              event.kind === 'native-prompt' &&
              livePromptStatus === 'pending' &&
              storedPromptStatus &&
              storedPromptStatus !== 'pending'
            )
              continue;
            if (
              !stored ||
              ([
                'plan-updated',
                'tool-call',
                'assistant-message',
                'native-prompt',
              ].includes(event.kind) &&
                (event.createdAt > stored.createdAt ||
                  (event.createdAt === stored.createdAt &&
                    stored.data.partial === true &&
                    event.data.partial !== true)))
            ) {
              history.set(String(event.id), event);
            }
          }
          return [...history.values()];
        });
      }
      setLiveThreads(prev => {
        const next = prev.slice();
        const idx = next.findIndex(
          item => item.threadId === res.thread.threadId,
        );
        if (idx >= 0) next[idx] = res.thread;
        else next.unshift(res.thread);
        return next;
      });
    } catch {
      // Ignore transient errors while thread is initializing.
    }
  }, []);

  const handleOpenLiveThread = useCallback(
    (thread: UnifiedThreadProjection) => {
      setActiveThreadRootId(thread.rootPostId ?? null);
      focusedLiveThreadIdRef.current = thread.threadId;
      setFocusedLiveThreadId(thread.threadId);
      setFocusedThreadEvents([]);
      setActiveNav('chat');
      setActiveTab('thread');
      setInspectorOpen(true);
      void loadFocusedThreadEvents(thread.threadId);
    },
    [loadFocusedThreadEvents],
  );

  const openBotHome = (botId: string) => {
    setActiveBotId(botId);
    if (botId === 'chief-supervisor') {
      setActiveBotGroupId(null);
      handleSelectSession(BOT_INBOX_SESSION_ID);
    } else {
      setActiveBotGroupId(botHomeRoomId(botId));
      handleSelectNav('bot-group');
    }
  };

  const openThreadInCenter = (thread: UnifiedThreadProjection) => {
    if (selectedSession.current !== thread.sessionId)
      setActiveSessionId(thread.sessionId);
    setActiveCenterTabId('sess-' + thread.sessionId);
    handleOpenLiveThread(thread);
    setSidebarThread(true);
    setInspectorOpen(false);
  };

  const handleSteerLiveThread = useCallback(
    async (
      threadId: string,
      action: 'continue' | 'pause' | 'retry',
      instruction?: string,
      composerRun?: ConversationRunOptions,
    ) => {
      const res = await v4Api.steerThread(threadId, {
        composerRun,
        action,
        instruction,
        language: preferences.language,
      });
      if (res.thread) {
        const updated = res.thread;
        setLiveThreads(prev => {
          const next = prev.slice();
          const idx = next.findIndex(
            item => item.threadId === updated.threadId,
          );
          if (idx >= 0) next[idx] = updated;
          else next.unshift(updated);
          return next;
        });
      }
      await loadFocusedThreadEvents(threadId);
      if (activeSessionId) {
        void loadSessionDetail(activeSessionId);
      }
    },
    [
      preferences.language,
      loadFocusedThreadEvents,
      activeSessionId,
      loadSessionDetail,
    ],
  );

  const [splitThreadId, setSplitThreadId] = useState<string | null>(null);
  const [splitThreadEvents, setSplitThreadEvents] = useState<
    readonly UnifiedThreadEventItem[]
  >([]);
  const [focusedSplitPane, setFocusedSplitPane] = useState<
    'primary' | 'secondary'
  >('primary');
  const [bgDrawerOpen, setBgDrawerOpen] = useState(false);
  const [focusedBgTaskId, setFocusedBgTaskId] = useState<string | null>(null);
  const [daemonBgTasks, setDaemonBgTasks] = useState<
    readonly BackgroundTaskRecord[]
  >([]);

  const splitLiveThread = useMemo(
    () =>
      splitThreadId
        ? (liveThreads.find(th => th.threadId === splitThreadId) ?? null)
        : null,
    [splitThreadId, liveThreads],
  );

  useEffect(() => {
    if (!splitThreadId) {
      setSplitThreadEvents([]);
      return;
    }
    let cancelled = false;
    void v4Api
      .getThreadEvents(splitThreadId)
      .then(res => {
        if (!cancelled) setSplitThreadEvents(res.events ?? []);
      })
      .catch(() => {
        if (!cancelled) setSplitThreadEvents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [splitThreadId]);

  const refreshBackgroundTasks = useCallback(async (sid: string | null) => {
    if (!sid) {
      setDaemonBgTasks([]);
      return;
    }
    try {
      const data = await v4Fetch<{tasks?: readonly BackgroundTaskRecord[]}>(
        `/api/v4/sessions/${encodeURIComponent(sid)}/background-tasks`,
      );
      setDaemonBgTasks(data.tasks ?? []);
    } catch {
      // Ignore background-task fetch failure in offline mode.
    }
  }, []);

  useEffect(() => {
    void refreshBackgroundTasks(activeSessionId);
  }, [activeSessionId, bgDrawerOpen, refreshBackgroundTasks]);

  const combinedBgTasks = useMemo<readonly BackgroundTaskRecord[]>(() => {
    const byId = new Map<string, BackgroundTaskRecord>();
    for (const task of daemonBgTasks) {
      byId.set(task.id, task);
    }
    for (const post of detail?.posts ?? []) {
      for (const att of post.attachments) {
        if (att.kind === 'background_command' && att.backgroundTask) {
          if (!byId.has(att.backgroundTask.id)) {
            byId.set(att.backgroundTask.id, att.backgroundTask);
          }
        }
      }
    }
    for (const th of liveThreads) {
      if (th.sessionId !== activeSessionId) continue;
      if (byId.has(`sub-${th.threadId}`)) continue;
      byId.set(`sub-${th.threadId}`, {
        id: `sub-${th.threadId}`,
        sessionId: th.sessionId,
        kind: 'subagent',
        title: th.title,
        status:
          th.status === 'failed'
            ? 'failed'
            : th.status === 'done' || th.status === 'ready'
              ? 'completed'
              : th.status === 'paused' || th.status === 'interrupted'
                ? 'stopped'
                : 'running',
        outputTail: th.lastSummary || th.error || undefined,
        threadId: th.threadId,
        startedAt: th.createdAt,
        endedAt:
          th.status === 'done' || th.status === 'failed'
            ? th.updatedAt
            : undefined,
      });
    }
    return [...byId.values()].sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt),
    );
  }, [daemonBgTasks, detail?.posts, liveThreads, activeSessionId]);

  const handleStopBackgroundTask = useCallback(
    async (taskId: string) => {
      if (!activeSessionId) return;
      if (taskId.startsWith('sub-')) {
        await handleSteerLiveThread(taskId.slice(4), 'pause');
        return;
      }
      await v4Fetch(
        `/api/v4/sessions/${encodeURIComponent(activeSessionId)}/background-tasks/${encodeURIComponent(taskId)}/stop`,
        {method: 'POST'},
      );
      await refreshBackgroundTasks(activeSessionId);
    },
    [activeSessionId, handleSteerLiveThread, refreshBackgroundTasks],
  );

  const handleRespondWrapUp = useCallback(
    async (postId: string, wrapUpId: string, option: TurnWrapUpOption) => {
      if (!activeSessionId) return;
      await v4Fetch(
        `/api/v4/sessions/${encodeURIComponent(activeSessionId)}/wrap-up/${encodeURIComponent(wrapUpId)}/respond`,
        {
          method: 'POST',
          body: {
            postId,
            optionId: option.id,
            optionLabel: option.label,
            prompt: option.prompt ?? option.label,
          },
        },
      );
      await loadSessionDetail(activeSessionId);
    },
    [activeSessionId, loadSessionDetail],
  );

  const handleThreadMenuAction = useCallback(
    async (thread: UnifiedThreadProjection, action: ThreadMenuAction) => {
      const refreshAllThreads = async () => {
        try {
          const list = await v4Api.listThreads();
          setLiveThreads(list.threads);
        } catch {
          // Ignore refresh error.
        }
      };
      if (action.type === 'open_split') {
        setActiveNav('chat');
        setSidebarThread(false);
        setSplitThreadId(thread.threadId);
        setFocusedSplitPane('secondary');
        return;
      }
      if (action.type === 'open_pr') {
        await v4Fetch(
          `/api/v4/threads/${encodeURIComponent(thread.threadId)}/open-pr`,
          {method: 'POST'},
        ).catch(() => undefined);
        return;
      }
      if (action.type === 'open_new_window') {
        window.open(window.location.href, '_blank', 'noopener,noreferrer');
        return;
      }
      if (action.type === 'open_external') {
        const fsPath = thread.worktreePath || detail?.session.workspacePath;
        if (fsPath) {
          await v4Fetch('/api/v4/workspace/open-external', {
            method: 'POST',
            body: {target: action.target, path: fsPath},
          }).catch(() => undefined);
        }
        return;
      }
      if (action.type === 'fork') {
        await v4Fetch(
          `/api/v4/threads/${encodeURIComponent(thread.threadId)}/fork`,
          {method: 'POST'},
        );
        await refreshAllThreads();
        return;
      }
      if (action.type === 'delete') {
        await v4Fetch(
          `/api/v4/threads/${encodeURIComponent(thread.threadId)}`,
          {
            method: 'DELETE',
          },
        );
        if (splitThreadId === thread.threadId) setSplitThreadId(null);
        await refreshAllThreads();
        return;
      }
      let patch: Record<string, unknown> | null = null;
      if (action.type === 'toggle_pin') patch = {pinned: !thread.pinned};
      else if (action.type === 'toggle_unread') patch = {unread: true};
      else if (action.type === 'toggle_completed')
        patch = {completed: !thread.completed};
      else if (action.type === 'toggle_keep_awake')
        patch = {keepAwake: !thread.keepAwake};
      else if (action.type === 'archive') patch = {archived: true};
      else if (action.type === 'move_section')
        patch = {section: action.section};
      else if (action.type === 'nest_under')
        patch = {parentThreadId: action.parentThreadId};
      else if (action.type === 'rename') {
        const nextTitle = window.prompt(
          t(preferences.language, '重命名线程', 'Rename thread'),
          thread.title,
        );
        if (nextTitle && nextTitle.trim()) {
          patch = {customTitle: nextTitle.trim()};
        }
      }
      if (patch) {
        await v4Fetch(
          `/api/v4/threads/${encodeURIComponent(thread.threadId)}/meta`,
          {
            method: 'PATCH',
            body: patch,
          },
        );
        await refreshAllThreads();
      }
    },
    [detail?.session.workspacePath, preferences.language, splitThreadId],
  );

  const focusedLiveThread = useMemo(
    () =>
      focusedLiveThreadId
        ? (liveThreads.find(th => th.threadId === focusedLiveThreadId) ?? null)
        : null,
    [focusedLiveThreadId, liveThreads],
  );

  const openInspectorTab = (
    tab: WorkspaceTabId,
    extra?: {
      readonly blockId?: string;
      readonly threadId?: string;
      readonly memberId?: string;
    },
  ): void => {
    setActiveNav('chat');
    if (extra?.blockId) {
      setFocusedDocBlockId(extra.blockId);
    }
    if (extra?.threadId) {
      setActiveThreadRootId(extra.threadId);
      const matchingLive = liveThreads.find(
        th =>
          th.threadId === extra.threadId || th.rootPostId === extra.threadId,
      );
      if (matchingLive) {
        if (focusedLiveThreadIdRef.current !== matchingLive.threadId)
          setFocusedThreadEvents([]);
        focusedLiveThreadIdRef.current = matchingLive.threadId;
        setFocusedLiveThreadId(matchingLive.threadId);
        void loadFocusedThreadEvents(matchingLive.threadId);
      } else {
        setFocusedLiveThreadId(null);
      }
    }
    if (extra?.memberId) {
      setActiveProfileMemberId(extra.memberId);
    }
    setActiveTab(tab);
    setInspectorOpen(true);
  };

  const toggleInspectorTab = (tab: WorkspaceTabId): void => {
    setActiveNav('chat');
    if (inspectorOpen && activeTab === tab) {
      setInspectorOpen(false);
    } else {
      setActiveTab(tab);
      setInspectorOpen(true);
    }
  };

  const handleSelectChannel = (ch: string): void => {
    activeChannelRef.current = ch;
    setActiveChannel(ch);
    setActiveNav('chat');
    const sid = selectedSession.current ?? activeSessionId;
    if (!sid || sid === BOT_INBOX_SESSION_ID) return;
    const channels = detailChannelsRef.current;
    const matched = channels.find(c => c.id === ch || c.slug === ch);
    const nextChannelId = matched?.id ?? ch;
    setSessionPlan(prev =>
      prev &&
      prev.sessionId === sid &&
      (prev.channelId === nextChannelId ||
        prev.channelId === ch ||
        (matched && prev.channelId === matched.slug))
        ? prev
        : null,
    );
    const reqId = ++planRequestRef.current;
    void v4Api
      .getSessionPlan(sid, nextChannelId)
      .then(planRes => {
        if (
          planRequestRef.current !== reqId ||
          selectedSession.current !== sid ||
          activeChannelRef.current !== ch
        ) {
          return;
        }
        setSessionPlan(planRes.plan ?? null);
      })
      .catch(() => undefined);
  };

  const handleMentionHandle = (handle: string): void => {
    setActiveNav('chat');
    setPrefillMention({handle, nonce: Date.now()});
  };

  const handleSendFindingToTriage = (finding: ShipReviewFinding): void => {
    const newTopic: TriageTopic = {
      id: `triage-finding-${finding.id}-${Date.now()}`,
      title: `[${t(language, '审校', 'Review')} ${finding.severity.toUpperCase()}] ${finding.filePath} — ${finding.summary}`,
      category: finding.category === 'security' ? 'bug' : 'verification',
      status: finding.fixedBySteward ? 'resolved' : 'open',
      severity:
        finding.severity === 'blocker'
          ? 'critical'
          : finding.severity === 'warn'
            ? 'high'
            : 'medium',
      author: 'claude-code',
      participants: ['claude-code', 'master'],
      votes: finding.severity === 'blocker' ? 4 : 2,
      tags: ['review-finding', finding.category],
      body: t(
        language,
        `来源：交叉审校报告\n文件：${finding.filePath}\n摘要：${finding.summary}`,
        `Source: Independent Cross-Audit\nFile: ${finding.filePath}\nSummary: ${finding.summary}`,
      ),
      createdAt: new Date().toISOString(),
      replies: [],
    };
    persistTopics([newTopic, ...triageTopics]);
    setActiveNav('triage');
  };

  const handleDemoRun = async (): Promise<void> => {
    const version = ++selectionVersion.current;
    await withBusy(async () => {
      const next = await v4Api.demoRun({mode: preferredMode});
      if (version !== selectionVersion.current) {
        void loadBootstrap();
        return;
      }
      setActiveSessionId(next.session.id);
      applySessionDetail(next);
      setActiveNav('chat');
      const firstCh = next.channels?.[0]?.id;
      if (firstCh) {
        setActiveChannel(firstCh);
      }
      setActiveTab('doc');
      setInspectorOpen(true);
      pushHistory({nav: 'chat', sessionId: next.session.id});
    });
  };

  const handleRenameSession = (session: MasterSession) => {
    setManagedItem({kind: 'conversation', id: session.id, name: session.title});
  };

  const handleManageWorkspaceItem = async (name?: string): Promise<void> => {
    if (!managedItem) return;
    const {kind, id} = managedItem;
    let removedIds: readonly string[] = [];
    if (kind === 'project') {
      ({removedSessionIds: removedIds} = await v4Api.manageProject(id, name));
    } else if (name === undefined) {
      await v4Api.removeConversation(id);
      removedIds = [id];
    } else {
      const {session} = await v4Api.patchSession(id, {title: name});
      setOpenTabs(tabs =>
        tabs.map(tab =>
          tab.sessionId === id ? {...tab, title: session.title} : tab,
        ),
      );
    }

    const active = selectedSession.current;
    if (name === undefined) {
      const removed = new Set(removedIds);
      setOpenTabs(tabs => tabs.filter(tab => !removed.has(tab.sessionId)));
      setNavHistory(entries =>
        entries.map(entry =>
          entry.sessionId && removed.has(entry.sessionId)
            ? {...entry, sessionId: null, chatAnchor: undefined}
            : entry,
        ),
      );
      if (active && removed.has(active)) {
        setActiveSessionId(null);
        setActiveCenterTabId(null);
        setInspectorOpen(false);
      }
    } else if (active && (kind === 'project' || active === id)) {
      void loadSessionDetail(active);
    }
    await loadBootstrap();
    setManagedItem(null);
  };

  const handleOnboardFolder = async (folderPath: string): Promise<void> => {
    const version = ++selectionVersion.current;
    await withBusy(async () => {
      const next = await v4Api.onboardFolder({
        folderPath,
        mode: preferredMode,
        executionMode: 'auto',
      });
      if (version !== selectionVersion.current) {
        void loadBootstrap();
        return;
      }
      setActiveSessionId(next.session.id);
      applySessionDetail(next);
      setActiveNav('chat');
      const firstCh = next.channels?.[0]?.id;
      if (firstCh) {
        setActiveChannel(firstCh);
      }
      setActiveTab('doc');
      setInspectorOpen(true);
      pushHistory({nav: 'chat', sessionId: next.session.id});
    });
  };

  const handleOpenFolderPrompt = async (): Promise<void> => {
    if (window.harnessless?.pickDirectory) {
      const picked = await window.harnessless.pickDirectory();
      if (picked) {
        await handleOnboardFolder(picked);
        return;
      }
      return;
    }
    setFolderDraftPath(detail?.session.workspacePath || '.');
    setFolderDialogOpen(true);
  };

  const handleModeChange = async (nextMode: SessionMode): Promise<void> => {
    setPreferredMode(nextMode);
    if (!detail) {
      return;
    }
    await withBusy(async () => {
      if (detail.session.mode === 'solo' && nextMode === 'team') {
        await v4Api.convertToTeam(detail.session.id, {disclosureScope: 'team'});
      } else {
        await v4Api.patchSession(detail.session.id, {mode: nextMode});
      }
      await loadSessionDetail(detail.session.id);
      await loadBootstrap();
    });
  };

  const matchingDetail = detail?.session.id === activeSessionId ? detail : null;
  const draftChannel =
    (
      matchingDetail?.channels?.find(
        c => c.id === activeChannel || c.slug === activeChannel,
      ) ?? matchingDetail?.channels?.[0]
    )?.slug ??
    (activeChannel.startsWith('ch-') ? 'requirements' : activeChannel);
  const currentDraftBuffer = chatDrafts.forChannel(
    activeSessionId,
    draftChannel,
  );

  useEffect(() => {
    if (!selectionVersion.current) return;
    if (activeNav !== 'chat') {
      chatDrafts.selectLocation(undefined);
    } else if (
      activeSessionId === null ||
      detail?.session.id === activeSessionId
    ) {
      chatDrafts.selectLocation({
        sessionId: activeSessionId,
        channel: draftChannel,
      });
    }
  }, [
    draftChannel,
    activeNav,
    activeSessionId,
    chatDrafts,
    detail?.session.id,
  ]);

  useEffect(() => {
    if (activeNav !== 'chat' || detail?.session.id !== activeSessionId) return;
    for (const [requestId, sessionId] of currentDraftBuffer.restoredRequests) {
      void v4Api
        .getChannelPostReceipt(sessionId, requestId)
        .then(({received}) => {
          if (received) currentDraftBuffer.clearReceived(requestId);
          else currentDraftBuffer.restoredRequests.delete(requestId);
        })
        .catch(() => {
          // Leave the exact request available for the user's manual retry.
        });
    }
  }, [activeNav, activeSessionId, currentDraftBuffer, detail?.session.id]);

  const enterCreatedConversation = (
    next: V4SessionDetail,
    version: number,
  ): void => {
    if (version !== selectionVersion.current) {
      void loadBootstrap();
      return;
    }
    const firstChannel = next.channels?.[0];
    chatDrafts.openFirstConversation(
      draftChannel,
      next.session.id,
      firstChannel?.slug ?? draftChannel,
    );
    setActiveSessionId(next.session.id);
    applySessionDetail(next);
    if (firstChannel) setActiveChannel(firstChannel.id);
  };

  const withChatBusy = async (
    fn: (claim: (sessionId: string) => void) => Promise<void>,
  ): Promise<boolean> => {
    const owner = chatDrafts.forChannel(activeSessionId, draftChannel);
    const send = chatDrafts.beginSend(activeSessionId);
    if (!send) return false;
    owner.update(draft => ({...draft, sendError: undefined}));

    try {
      await fn(sessionId => {
        if (!send.transfer(sessionId)) {
          throw new Error(
            t(
              language,
              '该会话仍在处理上一条请求。此处草稿已保留，可稍后发送。',
              'That conversation is still handling its previous request. Your draft is saved here for later.',
            ),
          );
        }
      });
      return true;
    } catch (error) {
      owner.update(draft => ({
        ...draft,
        sendError: error instanceof Error ? error.message : String(error),
      }));
      return false;
    } finally {
      send.release();
    }
  };

  const startHomeProject = (text: string) => {
    newProjectRequest.current ??= crypto.randomUUID();
    return v4Api.startNewProject({
      requestId: newProjectRequest.current,
      title:
        text.trim().slice(0, 44) || t(language, '新研发工程', 'New project'),
      mode: preferredMode,
      language,
    });
  };

  const handleSendTurn = async (
    text: string,
    opts?: {
      readonly targetKernel?: KernelId;
      readonly action?:
        'chat' | 'freeze_spec' | 'decompose' | 'execute' | 'ship';
    },
  ): Promise<boolean> => {
    return withChatBusy(async claim => {
      let sid = selectedSession.current;
      if (!sid) {
        const version = ++selectionVersion.current;
        const requiresEngineeringSession = Boolean(
          opts?.action && opts.action !== 'chat',
        );
        const session = requiresEngineeringSession
          ? await startHomeProject(text)
          : await v4Api.openBotInbox(language);
        sid = session.session.id;
        claim(sid);
        enterCreatedConversation(session, version);
      } else {
        claim(sid);
      }
      const next = await v4Api.sendTurn(sid, {
        text,
        targetKernel: opts?.targetKernel,
        action: opts?.action,
      });
      if (!applySessionDetail(next)) return;
      if (opts?.action === 'decompose' || opts?.action === 'execute') {
        openInspectorTab('tasks');
      } else if (opts?.action === 'ship') {
        openInspectorTab('verify');
      } else if (opts?.action === 'freeze_spec') {
        openInspectorTab('board');
      }
    });
  };

  const handleSubmitGrilling = async (
    messageId: string,
    answers: Readonly<Record<string, string>>,
    acceptRecommended: boolean,
    freezeSpec: boolean,
  ): Promise<void> => {
    if (!detail) {
      return;
    }
    await withBusy(async () => {
      const next = await v4Api.submitGrilling(detail.session.id, {
        messageId,
        answers,
        acceptRecommended,
        freezeSpec,
      });
      applySessionDetail(next);
      if (freezeSpec) {
        openInspectorTab('board');
      }
    });
  };

  const handleRunQuantize = async (): Promise<void> => {
    if (!detail) {
      return;
    }
    await withBusy(async () => {
      const goals =
        detail.specIR.goals.length >= 3
          ? detail.specIR.goals.slice(0, 3)
          : [
              detail.specIR.goals[0] ??
                t(
                  language,
                  '核心业务闭环与稳定性',
                  'Core loop reliability & stability',
                ),
              detail.specIR.goals[1] ??
                t(
                  language,
                  '多内核并发隔离执行与 Diff 审计',
                  'Multi-kernel isolated execution & diff audit',
                ),
              detail.specIR.goals[2] ??
                t(
                  language,
                  '独立 Ship 审校与 HTML 验收报告',
                  'Independent Ship review & verification report',
                ),
            ];
      const items: readonly KanoAhpInputItem[] = goals.map((title, idx) => ({
        reqId: `req-${idx + 1}`,
        title,
        functional: idx === 0 ? 'expect' : 'like',
        dysfunctional: idx === 0 ? 'dislike' : 'tolerate',
      }));
      const pairwiseMatrix = [
        [1, 3, 5],
        [1 / 3, 1, 2],
        [1 / 5, 1 / 2, 1],
      ];
      const res = await v4Api.quantize(detail.session.id, {
        items,
        pairwiseMatrix,
      });
      if (!res.ok) {
        setErrorText(
          res.errorMessage ??
            t(
              language,
              `AHP 一致性比率 CR=${res.result.cr.toFixed(3)} >= 0.10，请调整权重矩阵。`,
              `AHP consistency ratio CR=${res.result.cr.toFixed(3)} >= 0.10; adjust weight matrix.`,
            ),
        );
      }
      await loadSessionDetail(detail.session.id);
    });
  };

  const handleDecompose = async (force?: boolean): Promise<void> => {
    if (!detail) {
      return;
    }
    await withBusy(async () => {
      const res = await v4Api.decomposeTasks(detail.session.id, {force});
      applySessionDetail(res.detail);
    });
  };

  const handleMutateTasks = async (mutation: TaskMutation): Promise<void> => {
    if (!detail) {
      return;
    }
    await withBusy(async () => {
      await v4Api.mutateTasks(detail.session.id, mutation);
      await loadSessionDetail(detail.session.id);
    });
  };

  const handleExecuteTasks = async (opts?: {
    readonly resumeOnly?: boolean;
    readonly taskIds?: readonly string[];
  }): Promise<void> => {
    if (!detail) {
      return;
    }
    await withBusy(async () => {
      const res = await v4Api.executeTasks(detail.session.id, opts);
      applySessionDetail(res.detail);
      if (res.diffs.length > 0) {
        openInspectorTab('code');
      }
    });
  };

  const handleSaveBoard = async (nextBoard: BoardSceneDoc): Promise<void> => {
    if (!detail) {
      return;
    }
    try {
      await v4Api.saveBoard(detail.session.id, {
        board: nextBoard,
        expectedRevision: detail.board.revision,
      });
      await loadSessionDetail(detail.session.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('revision mismatch')) {
        await loadSessionDetail(detail.session.id);
        return;
      }
      setErrorText(msg);
    }
  };

  const handleCreatePin = async (input: {
    readonly surfaceType: 'board' | 'spec_ir' | 'code_diff' | 'html_verify';
    readonly anchorJson: string;
    readonly specNodeId?: string;
    readonly promptText: string;
  }): Promise<void> => {
    if (!detail) {
      return;
    }
    await withBusy(async () => {
      await v4Api.createPin(detail.session.id, input);
      await loadSessionDetail(detail.session.id);
    });
  };

  const handleResolvePin = async (
    pinId: string,
    askAgent: boolean,
  ): Promise<void> => {
    if (!detail) {
      return;
    }
    await withBusy(async () => {
      const res = await v4Api.updatePin(detail.session.id, pinId, {
        status: askAgent ? 'waiting_on_agent' : 'resolved',
        askAgent,
      });
      if (res.detail) {
        applySessionDetail(res.detail);
      } else {
        await loadSessionDetail(detail.session.id);
      }
    });
  };

  const handleResolveCommandApproval = async (
    approvalId: string,
    action: 'approve' | 'reject',
    expectedApprovalRevision: number,
  ): Promise<boolean> => {
    if (!detail) return false;
    return withBusy(async () => {
      try {
        await v4Api.resolveCommandApproval(detail.session.id, approvalId, {
          action,
          expectedApprovalRevision,
        });
      } finally {
        await loadSessionDetail(detail.session.id);
      }
    });
  };

  const handleRunShip = async (opts: {
    readonly reviewDepth: 'fast' | 'standard' | 'deep';
    readonly reviewerKernel: KernelId;
    readonly policyMode: 'shadow' | 'enforced';
  }): Promise<void> => {
    if (!detail) {
      return;
    }
    setSelfApprovalBlockedMsg(null);
    await withBusy(async () => {
      const res = await v4Api.runShipReview(detail.session.id, opts);
      if (res.blocked) {
        setSelfApprovalBlockedMsg(
          res.errorMessage ??
            t(
              language,
              '审校内核与代码编写内核相同，三权分立物理防自批规则已拦截。',
              'Auditor kernel matches Coder kernel; separation-of-duties policy blocked self-approval.',
            ),
        );
        return;
      }
      if (res.detail) {
        applySessionDetail(res.detail);
      } else {
        await loadSessionDetail(detail.session.id);
      }
    });
  };

  const handleApproveAndDeliver = async (reviewId: string): Promise<void> => {
    if (!detail) {
      return;
    }
    await withBusy(async () => {
      await v4Api.submitShipVerdict(detail.session.id, reviewId, {
        verdict: 'passed',
        comment: t(
          language,
          '验收通过，生成交付提交',
          'Audit passed. Create delivery commit.',
        ),
      });
      const delivered = await v4Api.deliverSession(detail.session.id, {
        appName: detail.session.title,
        versionTag: `v${detail.session.term}.0.0`,
      });
      applySessionDetail(delivered.detail);
    });
  };

  const handleMergeDelivery = async (): Promise<void> => {
    if (!detail) return;
    await withBusy(async () => {
      const merged = await v4Api.mergeDelivery(detail.session.id);
      applySessionDetail(merged.detail);
    });
  };

  const handleRejectAndPin = async (
    reviewId: string,
    comment: string,
  ): Promise<void> => {
    if (!detail) {
      return;
    }
    await withBusy(async () => {
      await v4Api.submitShipVerdict(detail.session.id, reviewId, {
        verdict: 'rejected',
        comment,
      });
      await v4Api.createPin(detail.session.id, {
        surfaceType: 'html_verify',
        anchorJson: JSON.stringify({reviewId}),
        promptText: comment,
      });
      await loadSessionDetail(detail.session.id);
    });
  };

  const handleProbeKernels = async (): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.probeKernels();
      setKernels(res.kernels);
      setRoleRouting({...DEFAULT_ROUTING, ...res.roleRouting});
    });
  };

  const handleUpdateRouting = async (
    patch: Partial<Record<TaskNodeRole, KernelId>>,
  ): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.updateKernelRouting(patch);
      setRoleRouting({...DEFAULT_ROUTING, ...res.roleRouting});
    });
  };

  const handlePostCollab = async (input: {
    readonly fromKernel: KernelId;
    readonly toKernel: KernelId;
    readonly kind: string;
    readonly audienceScope: string;
    readonly content: string;
  }): Promise<void> => {
    if (!detail) {
      return;
    }
    await withBusy(async () => {
      await v4Api.postCollab({
        sessionId: detail.session.id,
        ...input,
      });
      await loadSessionDetail(detail.session.id);
    });
  };

  const handleControlApp = async (
    appId: string,
    action: 'start' | 'stop' | 'restart' | 'fork_v2',
  ): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.controlApp(appId, action);
      if (res.forkedSession) {
        setActiveSessionId(res.forkedSession.id);
      }
      await loadBootstrap();
    });
  };

  const handlePostHistory: MasterChatPaneProps['onPostHistory'] = async (
    action,
    target,
    expectedLastPostId,
    editText,
  ) => {
    const source = detail?.session.id;
    if (!source || selectedSession.current !== source) return false;
    const version = selectionVersion.current;
    return withChatBusy(async () => {
      const postId = 'postId' in target ? target.postId : target.id;
      const result = await v4Api.changePostHistory(
        source,
        target.channelId,
        postId,
        action === 'edit' ? 'rewind' : action,
        {
          expectedLastPostId,
          markerId: 'markerId' in target ? target.markerId : undefined,
        },
      );
      const destination = result.detail.session.id;
      const channel = result.detail.channels?.find(
        c => c.id === result.channelId,
      );
      const buffer = chatDrafts.forChannel(
        destination,
        channel?.slug ?? draftChannel,
      );
      if (action === 'undo') {
        const restored = result.detail.posts?.find(p => p.id === postId);
        if (restored)
          buffer.update(current =>
            current.text === restored.content &&
            current.attachments.length === restored.attachments.length &&
            current.attachments.every(
              (attachment, index) =>
                attachment.id === restored.attachments[index]?.id,
            )
              ? {...current, text: '', attachments: [], intent: undefined}
              : current,
          );
      } else if (action !== 'fork') {
        buffer.update(current => ({
          text: editText ?? result.draft,
          attachments:
            result.draftAttachments ??
            ('attachments' in target ? target.attachments : []),
          previousDrafts:
            current.text || current.attachments.length
              ? [
                  ...current.previousDrafts,
                  {text: current.text, attachments: current.attachments},
                ]
              : current.previousDrafts,
        }));
      }
      chatDrafts.flush();
      const location = chatDrafts.getLocation();
      if (
        version !== selectionVersion.current ||
        location?.channel !== draftChannel ||
        location.sessionId !== source
      ) {
        void loadBootstrap();
        if (selectedSession.current === destination)
          void loadSessionDetail(destination);
        return;
      }
      if (action === 'fork') {
        setActiveCenterTabId(`sess-${destination}`);
        handleSelectSession(destination);
      }
      setActiveThreadRootId(null);
      setActiveChannel(result.channelId);
      applySessionDetail(result.detail);
      if (action !== 'fork') await loadBootstrap();
      if (action === 'edit' && editText !== undefined) {
        const intent = {
          id: crypto.randomUUID(),
          destination: {sessionId: destination, channelId: result.channelId},
        };
        buffer.update(current => ({...current, intent}));
        const posted = await v4Api.postChannelMessage(destination, {
          channelId: result.channelId,
          requestId: intent.id,
          content: editText,
          attachments: result.draftAttachments,
        });
        buffer.clearReceived(intent.id);
        applySessionDetail(posted.detail);
      }
    });
  };

  const handlePostMessage = async (input: {
    readonly thinkingLevel?: ChatReasoningEffort;
    readonly composerRun?: ConversationRunOptions;
    readonly channelId: string;
    readonly content: string;
    readonly intent: ChannelSendIntent;
    readonly attachments?: readonly PostAttachment[];
  }): Promise<boolean> => {
    const owner = chatDrafts.forChannel(activeSessionId, draftChannel);
    const liveSid =
      input.intent.destination?.sessionId ?? selectedSession.current;
    if (
      liveSid &&
      (chatDrafts.isPending(activeSessionId) ||
        activeTurnsBySession[liveSid]?.state === 'running') &&
      input.content.trim() &&
      !input.attachments?.length
    ) {
      const resolvedChannelId = input.intent.destination
        ? input.intent.destination.channelId
        : input.channelId;
      input.intent.destination ??= {
        sessionId: liveSid,
        channelId: resolvedChannelId,
      };
      try {
        owner.update(draft => ({...draft, sendError: undefined}));
        const res = await v4Api.postChannelMessage(liveSid, {
          channelId: resolvedChannelId,
          requestId: input.intent.id,
          thinkingLevel: input.thinkingLevel,
          composerRun: input.composerRun,
          content: input.content,
        });
        applySessionDetail(res.detail);
        return true;
      } catch (error) {
        owner.update(draft => ({
          ...draft,
          sendError: error instanceof Error ? error.message : String(error),
        }));
        return false;
      }
    }
    return withChatBusy(async claim => {
      let sid = input.intent.destination?.sessionId ?? selectedSession.current;
      let resolvedChannelId = input.intent.destination
        ? input.intent.destination.channelId
        : input.channelId;
      if (!sid) {
        const version = ++selectionVersion.current;
        const created = await v4Api.openBotInbox(language);
        sid = created.session.id;
        claim(sid);
        enterCreatedConversation(created, version);
        resolvedChannelId = created.channels?.[0]?.id ?? input.channelId;
      } else {
        claim(sid);
      }
      input.intent.destination ??= {
        sessionId: sid,
        channelId: resolvedChannelId,
      };
      chatDrafts.flush();
      const res = await v4Api
        .postChannelMessage(sid, {
          channelId: resolvedChannelId,
          requestId: input.intent.id,
          thinkingLevel: input.thinkingLevel,
          composerRun: input.composerRun,
          content: input.content,
          attachments: input.attachments,
        })
        .catch((error: unknown) => {
          if ((error as {status?: number} | null)?.status === 413) {
            throw new Error(
              t(
                language,
                '附件太大，请移除部分附件或选择较小的文件后重试。',
                'Attachments are too large. Remove some attachments or choose smaller files, then try again.',
              ),
            );
          }
          throw error;
        });
      if (
        applySessionDetail(res.detail) &&
        res.triggeredCommand === 'delegate-edit'
      ) {
        await loadSessionDetail(sid);
      }
      if (res.deliveryState === 'unconfirmed') {
        owner.update(draft => ({
          ...draft,
          sendError: t(
            language,
            '原文已送达，后续处理结果待确认。请查看频道回复，需要时可发起新的请求。',
            'Your message was received. Check the original post for replies, and start a new request if needed.',
          ),
        }));
      }
    });
  };

  const handleThreadHistory = async (
    sessionId: string,
    threadId: string,
    postId: string,
    action: 'rewind' | 'fork',
    tail?: string,
  ) => {
    const version = selectionVersion.current;
    let reason = '';
    const ok = await withBusy(
      async () => {
        const result = await v4Api.changeThreadHistory(
          sessionId,
          threadId,
          postId,
          action,
          tail,
        );
        if (selectionVersion.current !== version) return;
        if (action === 'fork') {
          await loadBootstrap();
          setActiveCenterTabId('sess-' + result.sessionId);
          handleSelectSession(result.sessionId);
          setActiveChannel(result.channelId);
          applySessionDetail(result.detail);
        } else {
          if (selectedSession.current === sessionId)
            applySessionDetail(result.detail);
          if (focusedLiveThreadIdRef.current === threadId)
            await loadFocusedThreadEvents(threadId);
        }
      },
      message => {
        reason = message;
      },
    );
    if (!ok && reason) throw new Error(reason);
    return ok;
  };

  const handleReplyThread = async (
    parentPostId: string,
    text: string,
    composerRun?: ConversationRunOptions,
  ): Promise<boolean> => {
    if (!detail) return false;
    return withBusy(async () => {
      const res = await v4Api.postChannelMessage(detail.session.id, {
        channelId:
          detail.posts?.find(post => post.id === parentPostId)?.channelId ??
          activeChannel,
        parentPostId,
        composerRun,
        content: text,
      });
      if (applySessionDetail(res.detail)) setActiveThreadRootId(parentPostId);
    });
  };

  const handleToggleResolveThread = async (
    postId: string,
    nextStatus: 'open' | 'resolved',
  ): Promise<void> => {
    if (!detail) return;
    try {
      const res = await v4Api.setPostThreadStatus(
        detail.session.id,
        postId,
        nextStatus,
      );
      applySessionDetail(res.detail);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRecoverWorkspaceQuery = async (
    failedId: string,
  ): Promise<void> => {
    if (!detail) return;
    await withBusy(async () => {
      const res = await v4Api.recoverHistoricalWorkspaceQuery(
        detail.session.id,
        failedId,
        language,
      );
      applySessionDetail(res.detail);
    });
  };

  const handleReactPost = async (
    postId: string,
    emoji: string,
  ): Promise<void> => {
    if (!detail) return;
    try {
      const res = await v4Api.reactToPost(detail.session.id, postId, emoji);
      applySessionDetail(res.detail);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateChannel = async (title: string): Promise<void> => {
    if (!detail) return;
    await withBusy(async () => {
      const res = await v4Api.createChannel(detail.session.id, {title});
      applySessionDetail(res.detail);
      setActiveChannel(res.channel.id);
    });
  };

  const handleCreateMemberPersona = async (input: {
    readonly displayName: string;
    readonly handle: string;
    readonly kind: 'human' | 'claude-code' | 'codex' | 'gemini-cli' | 'model';
    readonly specialty: string;
  }): Promise<void> => {
    await withBusy(async () => {
      const isHuman = input.kind === 'human';
      const isHarness =
        input.kind === 'claude-code' ||
        input.kind === 'codex' ||
        input.kind === 'gemini-cli';
      const res = await v4Api.createAgentPersona({
        displayName: input.displayName,
        handle: input.handle,
        roleKey: isHuman ? 'human_teammate' : 'custom',
        avatarKey: isHuman ? 'human' : isHarness ? input.kind : 'master',
        bindingKind: isHarness
          ? 'cli_harness'
          : isHuman
            ? 'provider_model'
            : 'routing_group',
        harnessId: isHarness ? input.kind : null,
        routingGroupId: input.kind === 'model' ? 'grp-reasoning' : null,
        systemPrompt: input.specialty || undefined,
      });
      setGateway(res.gateway);
      setActiveProfileMemberId(res.agent.id);
      setActiveTab('profile');
      setInspectorOpen(true);
    });
  };

  const handleClonePersona = async (
    member: NonNullable<typeof gateway>['agents'][number],
  ): Promise<void> => {
    await withBusy(async () => {
      const suffix = Math.floor(Math.random() * 90 + 10);
      const res = await v4Api.createAgentPersona({
        displayName: `${member.displayName} #${suffix}`,
        handle: `${member.handle}-${suffix}`,
        roleKey: 'custom',
        avatarKey: member.avatarKey,
        bindingKind: member.bindingKind,
        providerId: member.providerId,
        modelId: member.modelId,
        routingGroupId: member.routingGroupId,
        harnessId: member.harnessId,
        systemPrompt: member.systemPrompt,
      });
      setGateway(res.gateway);
      setActiveProfileMemberId(res.agent.id);
    });
  };

  const handleDeleteMember = async (memberId: string): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.deleteAgentPersona(memberId);
      setGateway(res.gateway);
      setActiveTab('doc');
      setActiveProfileMemberId(null);
    });
  };

  const handleSelectPollOption = async (
    postId: string,
    attachmentId: string,
    optionId: string,
  ): Promise<void> => {
    if (!detail) return;
    await withBusy(async () => {
      const res = await v4Api.selectPollOption(
        detail.session.id,
        postId,
        attachmentId,
        optionId,
      );
      applySessionDetail(res.detail);
    });
  };

  const handleSaveMockupHtml = async (
    postId: string,
    attachmentId: string,
    htmlContent: string,
  ): Promise<void> => {
    if (!detail) return;
    await withBusy(async () => {
      const res = await v4Api.updateHtmlMockup(
        detail.session.id,
        postId,
        attachmentId,
        htmlContent,
      );
      applySessionDetail(res.detail);
    });
  };

  const handleSaveDocBlock = async (
    blockId: string,
    markdown: string,
  ): Promise<void> => {
    if (!detail) return;
    await withBusy(async () => {
      const res = await v4Api.updateCollabDocBlock(detail.session.id, blockId, {
        markdown,
        alreadyShared: true,
      });
      applySessionDetail(res.detail);
    });
  };

  const handleAddDocComment = async (
    blockId: string,
    input: {
      readonly text: string;
      readonly anchorQuote?: string;
      readonly suggestedReplacement?: string;
      readonly queuedForSteering?: boolean;
    },
  ): Promise<void> => {
    if (!detail) return;
    await withBusy(async () => {
      const res = await v4Api.commentCollabDocBlock(
        detail.session.id,
        blockId,
        {
          text: input.text,
          anchorQuote: input.anchorQuote,
          suggestedReplacement: input.suggestedReplacement,
          queuedForSteering: input.queuedForSteering,
          channelId: activeChannel,
        },
      );
      applySessionDetail(res.detail);
    });
  };

  const handleUpdateDocComment = async (
    blockId: string,
    commentId: string,
    action:
      'resolve' | 'reopen' | 'accept' | 'dismiss' | 'reply' | 'toggle_queue',
    replyText?: string,
  ): Promise<void> => {
    if (!detail) return;
    await withBusy(async () => {
      const res = await v4Api.updateDocComment(
        detail.session.id,
        blockId,
        commentId,
        {action, replyText},
      );
      applySessionDetail(res.detail);
    });
  };

  const handleApplyQueuedComments = async (
    prompt?: string,
    commentIds?: readonly string[],
  ): Promise<boolean> => {
    if (!detail) return false;
    return withChatBusy(async () => {
      const res = await v4Api.applyQueuedDocComments(detail.session.id, {
        prompt,
        commentIds,
      });
      applySessionDetail(res.detail);
    });
  };

  const handleRunNestedCouncil = async (
    focusBlockId?: string,
  ): Promise<void> => {
    if (!detail) return;
    await withBusy(async () => {
      const res = await v4Api.runNestedReviewCouncil(detail.session.id, {
        focusBlockId,
      });
      applySessionDetail(res.detail);
    });
  };

  const handleCompilePrdToSpec = async (): Promise<void> => {
    if (!detail) return;
    await withBusy(async () => {
      const res = await v4Api.compilePrdToSpec(detail.session.id);
      applySessionDetail(res.detail);
    });
  };

  const handleUpsertProvider = async (input: {
    readonly id?: string;
    readonly name: string;
    readonly kind: ProviderPresetKind;
    readonly baseUrl: string;
    readonly newApiKey?: string;
    readonly newKeyLabel?: string;
    readonly enabled?: boolean;
  }): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.upsertProvider(input);
      setGateway(res.gateway);
      await loadBootstrap();
    });
  };

  const handleTestProvider = async (providerId: string): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.testProvider(providerId);
      setGateway(res.gateway);
      await loadBootstrap();
    });
  };

  const handleDeleteProvider = async (providerId: string): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.deleteProvider(providerId);
      setGateway(res.gateway);
      await loadBootstrap();
    });
  };

  const handleSyncLocalGateway = async () => {
    const res = await v4Api.syncLocalGateway();
    setGateway(res.gateway);
    return res.sync;
  };

  const handleInterruptSession = async (): Promise<void> => {
    const sid = selectedSession.current ?? activeSessionId;
    if (!sid) return;
    await v4Api.interruptSession(sid).catch(() => undefined);
  };

  const handleRetrySessionTurn = async (input: {
    readonly noticePostId: string;
    readonly turnId?: string;
    readonly sourcePostId?: string;
    readonly failedAttemptId?: number;
    readonly composerRun?: ConversationRunOptions;
    readonly thinkingLevel?: ChatReasoningEffort;
  }): Promise<boolean> => {
    const sid = selectedSession.current ?? activeSessionId;
    if (!sid) return false;
    const targetTurnId =
      input.turnId ?? input.sourcePostId ?? input.noticePostId;
    const matchedChannel = detail?.channels?.find(
      c => c.id === activeChannel || c.slug === activeChannel,
    );
    const channelId =
      matchedChannel?.id ?? detail?.channels?.[0]?.id ?? activeChannel;
    const chanKey = `${sid}:${channelId || 'main'}`;

    const prevSuperseded = new Map(supersededByTurnRef.current);
    const prevJournalEntries = sessionJournalEntriesRef.current;
    const prevSessionTurn = activeTurnsBySessionRef.current[sid] ?? null;
    const prevChannelTurn = activeTurnsByChannelRef.current[chanKey] ?? null;
    const prevLatestTurn = latestSessionTurnRef.current;

    const rollbackOptimistic = (): void => {
      supersededByTurnRef.current = prevSuperseded;
      setSupersededByTurn(prevSuperseded);
      setSessionJournalEntries(prevJournalEntries);
      setActiveTurnsBySession(prev => {
        if (prevSessionTurn) return {...prev, [sid]: prevSessionTurn};
        if (!(sid in prev)) return prev;
        const copy = {...prev};
        delete copy[sid];
        return copy;
      });
      setActiveTurnsByChannel(prev => {
        if (prevChannelTurn) return {...prev, [chanKey]: prevChannelTurn};
        if (!(chanKey in prev)) return prev;
        const copy = {...prev};
        delete copy[chanKey];
        return copy;
      });
      setLatestSessionTurn(prevLatestTurn);
    };

    const optimistic = createOptimisticRetryState({
      currentTurn: activeSessionTurnRef.current ?? latestSessionTurn,
      sessionId: sid,
      channelId,
      turnId: targetTurnId,
      sourcePostId: input.sourcePostId ?? targetTurnId,
      failedAttemptId: input.failedAttemptId,
      modelLabel: input.composerRun?.model ?? null,
    });
    // Immediately supersede old failure card and illuminate the Stop button before HTTP resolves.
    setSupersededByTurn(prev => {
      const next = new Map(prev);
      const prevMax = next.get(targetTurnId) ?? 0;
      next.set(
        targetTurnId,
        Math.max(prevMax, optimistic.supersededEvent.supersededAttemptId),
      );
      supersededByTurnRef.current = next;
      return next;
    });
    setSessionJournalEntries(prev =>
      applySupersededAttempt(prev, optimistic.supersededEvent),
    );
    setActiveTurnsByChannel(prev => ({...prev, [chanKey]: optimistic.turn}));
    setActiveTurnsBySession(prev => ({...prev, [sid]: optimistic.turn}));
    setLatestSessionTurn(optimistic.turn);

    try {
      const res = await v4Api.retrySessionTurn(sid, {
        noticePostId: input.noticePostId,
        turnId: input.turnId,
        composerRun: input.composerRun,
        thinkingLevel: input.thinkingLevel,
      });
      if (res.session) applySessionDetail(res.session);
      if (!res.retried) {
        rollbackOptimistic();
        void loadSessionDetail(sid);
        return false;
      }
      if (typeof res.attemptId === 'number') {
        const syncedTurn: SessionTurnSnapshot = {
          ...optimistic.turn,
          turnId: res.turnId ?? optimistic.turn.turnId,
          sourcePostId: res.sourcePostId || optimistic.turn.sourcePostId,
          attemptId: res.attemptId,
        };
        setActiveTurnsByChannel(prev => ({...prev, [chanKey]: syncedTurn}));
        setActiveTurnsBySession(prev => ({...prev, [sid]: syncedTurn}));
        setLatestSessionTurn(syncedTurn);
      }
      return res.retried;
    } catch (err) {
      rollbackOptimistic();
      setErrorText(err instanceof Error ? err.message : String(err));
      void loadSessionDetail(sid);
      return false;
    }
  };

  const handleActivateProfile = async (profileId: string): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.activateProfile(profileId);
      setGateway(res.gateway);
      await loadBootstrap();
    });
  };

  const handleUpsertRoutingGroup = async (input: {
    readonly id?: string;
    readonly name: string;
    readonly strategy: RoutingStrategy;
    readonly targets: readonly {
      readonly id: string;
      readonly providerId: string;
      readonly modelId: string;
      readonly maxContextK?: number;
    }[];
  }): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.upsertRoutingGroup(input);
      setGateway(res.gateway);
      await loadBootstrap();
    });
  };

  const handleUpdateAgentBinding = async (
    agentId: string,
    patch: {
      readonly bindingKind?: AgentBindingKind;
      readonly providerId?: string | null;
      readonly modelId?: string | null;
      readonly routingGroupId?: string | null;
      readonly harnessId?: KernelId | null;
    },
  ): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.updateAgentBinding(agentId, patch);
      setGateway(res.gateway);
      await loadBootstrap();
    });
  };

  const handleUpdateConnector = async (
    connectorId: string,
    patch: {
      readonly enabled?: boolean;
      readonly config?: Readonly<Record<string, string>>;
    },
  ): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.updateConnector(connectorId, patch);
      setGateway(res.gateway);
      await loadBootstrap();
    });
  };

  const handleUpdatePrivacyMasking = async (patch: {
    readonly enabled?: boolean;
    readonly maskSecrets?: boolean;
    readonly maskEmails?: boolean;
  }): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.updatePrivacyMasking(patch);
      setGateway(res.gateway);
      await loadBootstrap();
    });
  };

  const handleSplitterMouseDown = (
    e: ReactMouseEvent<HTMLDivElement>,
  ): void => {
    e.preventDefault();
    const width =
      e.currentTarget.parentElement?.getBoundingClientRect().width ??
      rightWidthPx;
    dragStartRef.current = {x: e.clientX, width};
    setIsDraggingSplitter(true);
  };

  const handleSelectNav = (nav: SidebarNavView): void => {
    setSidebarThread(false);
    setActiveNav(nav);
    pushHistory({nav, sessionId: activeSessionId});
  };

  const setSuiteRecordLocation = (page: SuiteRecordPage, id: string): void => {
    setSuiteRecord({page, id});
    window.history.replaceState(null, '', `#${page}/${encodeURIComponent(id)}`);
  };

  const openSuiteRecord = (
    page: SuiteRecordPage,
    id: string,
    origin?: NavHistoryEntry,
  ): void => {
    setSuiteRecordLocation(page, id);
    setActiveNav(page);
    pushHistory({nav: page, sessionId: activeSessionId, recordId: id}, origin);
  };

  const handleSelectSession = (sessionId: string): void => {
    setActiveNav('chat');
    setSidebarThread(false);
    setFocusedLiveThreadId(null);
    setActiveThreadRootId(null);
    setActiveSessionId(sessionId);
    pushHistory({nav: 'chat', sessionId});
  };

  const handleOpenProjectReference = async (
    target: WorkspaceProjectReference,
    sourceChannelId: string,
  ): Promise<void> => {
    const origin = selectedSession.current;
    const version = ++selectionVersion.current;
    const known =
      sessions.find(session => session.id === target.sessionId) ??
      (await v4Api
        .getSession(target.sessionId)
        .then(detail => detail.session)
        .catch(() => null));
    if (version !== selectionVersion.current) return;
    if (
      !known ||
      known.sessionKind !== 'workspace' ||
      known.repoId !== target.repositoryId ||
      known.workspacePath !== target.workspacePath
    ) {
      setErrorText(
        t(
          language,
          '这个登记工程的原会话已不可用。请在工作区重新查找。',
          'The original conversation for this project is unavailable. Find it again in the workspace.',
        ),
      );
      return;
    }
    setActiveCenterTabId(`sess-${known.id}`);
    setActiveNav('chat');
    setActiveSessionId(known.id);
    pushHistory(
      {nav: 'chat', sessionId: known.id},
      {
        nav: 'chat',
        sessionId: origin,
        chatAnchor: {postId: target.sourcePostId, channelId: sourceChannelId},
      },
    );
  };

  const handleOpenFormalDecision = (item: SuperAgentAttentionItem): void => {
    const decision = item.decision;
    if (!decision) return;
    lastDecisionReplyFocus.current = null;
    setFocusedDecision(decision);
    setActiveCenterTabId(`sess-${decision.sessionId}`);
    setActiveNav('chat');
    setActiveSessionId(decision.sessionId);
    const {source} = decision;
    if (source?.channelId) {
      setActiveChannel(source.channelId);
      if (source.parentPostId)
        openInspectorTab('thread', {threadId: source.parentPostId});
    }
    pushHistory({
      nav: 'chat',
      sessionId: decision.sessionId,
      chatAnchor: source?.channelId
        ? {
            postId: source.parentPostId ?? source.postId,
            channelId: source.channelId,
          }
        : undefined,
    });
  };

  useEffect(() => {
    const source = focusedDecision?.source;
    if (
      focusedDecision?.sessionId !== detail?.session.id ||
      !source?.parentPostId ||
      lastDecisionReplyFocus.current === source.postId
    )
      return;
    const post = document.querySelector<HTMLElement>(
      `[data-testid="${CSS.escape(`collab-post-${source.postId}`)}"]`,
    );
    if (!post) return;
    lastDecisionReplyFocus.current = source.postId;
    post.scrollIntoView({block: 'nearest'});
  }, [detail, focusedDecision, inspectorOpen]);

  const handleNewSession = (): void => {
    setActiveNav('chat');
    setActiveSessionId(null);
    setDetail(null);
    setInspectorOpen(false);
    pushHistory({nav: 'chat', sessionId: null});
  };

  const handleGoBack = (): void => {
    if (navCursor <= 0) return;
    const nextIdx = navCursor - 1;
    const entry = navHistory[nextIdx];
    if (entry) {
      setNavCursor(nextIdx);
      setActiveNav(entry.nav);
      if (entry.recordId)
        setSuiteRecordLocation(entry.nav as SuiteRecordPage, entry.recordId);
      setActiveSessionId(entry.sessionId);
      if (entry.chatAnchor) setActiveChannel(entry.chatAnchor.channelId);
    }
  };

  const handleGoForward = (): void => {
    if (navCursor >= navHistory.length - 1) return;
    const nextIdx = navCursor + 1;
    const entry = navHistory[nextIdx];
    if (entry) {
      setNavCursor(nextIdx);
      setActiveNav(entry.nav);
      if (entry.recordId)
        setSuiteRecordLocation(entry.nav as SuiteRecordPage, entry.recordId);
      setActiveSessionId(entry.sessionId);
      if (entry.chatAnchor) setActiveChannel(entry.chatAnchor.channelId);
    }
  };

  const openTriageCount =
    triageTopics.filter(t => t.status !== 'resolved').length +
    (detail?.pins.filter(p => p.status !== 'resolved').length ?? 0);

  const qLower = searchQuery.trim().toLowerCase();
  const matchedSessions = sessions.filter(
    s =>
      !qLower ||
      s.title.toLowerCase().includes(qLower) ||
      s.workspacePath.toLowerCase().includes(qLower),
  );
  const matchedKernels = kernels.filter(
    k =>
      !qLower ||
      k.displayName.toLowerCase().includes(qLower) ||
      k.kernelId.toLowerCase().includes(qLower),
  );

  const queuedCount =
    dashboard?.queuedItems.filter(q => q.status === 'queued').length ??
    detail?.unreadQueue?.filter(q => q.status === 'queued').length ??
    0;
  const activeProfileName =
    gateway?.profiles.find(p => p.active)?.name ?? 'Gateway';
  const language: StudioLang = preferences.language;

  const refreshComposerModels = useCallback(() => {
    void v4Api
      .getDetectedClis()
      .then(snap => setDetectedClis(snap.clis))
      .catch(() => undefined);
    void v4Api
      .getGateway(true)
      .then(setGateway)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(refreshComposerModels, 900);
    return () => window.clearTimeout(timer);
  }, [refreshComposerModels]);

  // Keep active session represented as an open tab without overwriting other open tabs
  useEffect(() => {
    const sess = detail?.session;
    if (!sess) return;
    const sessTabId = `sess-${sess.id}`;
    setOpenTabs(prev => {
      const idx = prev.findIndex(tab => tab.id === sessTabId);
      if (idx >= 0) {
        const existing = prev[idx]!;
        if (existing.kind === 'session' && existing.title === sess.title) {
          return prev;
        }
        return prev.map(tab =>
          tab.id === sessTabId && tab.kind === 'session'
            ? {...tab, title: sess.title}
            : tab,
        );
      }
      return [
        ...prev,
        {
          kind: 'session',
          id: sessTabId,
          sessionId: sess.id,
          title: sess.title,
        },
      ];
    });
    setActiveCenterTabId(prev => {
      if (prev && prev.startsWith('pty-')) {
        return prev;
      }
      return sessTabId;
    });
  }, [detail?.session]);

  const handleSelectCenterTab = useCallback(
    (tabId: string) => {
      const target = openTabs.find(tab => tab.id === tabId);
      if (!target) return;
      setActiveNav('chat');
      setActiveCenterTabId(tabId);
      if (target.kind === 'session' && target.sessionId !== activeSessionId) {
        setActiveSessionId(target.sessionId);
        void loadSessionDetail(target.sessionId);
      }
    },
    [openTabs, activeSessionId, loadSessionDetail],
  );

  const handleCloseCenterTab = useCallback(
    (tabId: string) => {
      const closing = openTabs.find(tab => tab.id === tabId);
      if (!closing) return;
      const nextTabs = openTabs.filter(tab => tab.id !== tabId);
      setOpenTabs(nextTabs);
      if (activeCenterTabId === tabId) {
        const fallback = nextTabs[nextTabs.length - 1] ?? null;
        setActiveCenterTabId(fallback ? fallback.id : null);
        if (
          fallback &&
          fallback.kind === 'session' &&
          fallback.sessionId !== activeSessionId
        ) {
          setActiveSessionId(fallback.sessionId);
          void loadSessionDetail(fallback.sessionId);
        }
      }
    },
    [openTabs, activeCenterTabId, activeSessionId, loadSessionDetail],
  );

  const availableCliCount = detectedClis.filter(c => c.available).length;

  const totalDiffStats = (detail?.diffs ?? []).reduce(
    (acc, snap) => {
      for (const f of snap.files) {
        acc.added += f.added;
        acc.removed += f.removed;
      }
      return acc;
    },
    {added: 0, removed: 0},
  );

  const fileScopeKey =
    (activeSessionId ?? '') +
    ':' +
    (sidebarThread ? (focusedLiveThreadId ?? '') : '');
  const [fileNavigation, setFileNavigation] = useState<{
    scope: string;
    request: WorkspaceFileRequest;
  }>();
  useEffect(() => {
    const navigate = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const request: WorkspaceFileRequest = event.detail;
      if (
        !request?.sessionId ||
        !request.path ||
        (request.sessionId !== activeSessionId &&
          request.sessionId !== focusedLiveThread?.sessionId &&
          request.sessionId !== focusedLiveThread?.sourceSessionId)
      )
        return;
      event.preventDefault();
      setFileNavigation({scope: fileScopeKey, request});
      setActiveNav('chat');
      setActiveTab('doc');
      setInspectorOpen(true);
    };
    window.addEventListener(workspaceFileEvent, navigate);
    return () => window.removeEventListener(workspaceFileEvent, navigate);
  }, [
    activeSessionId,
    focusedLiveThread?.sessionId,
    focusedLiveThread?.sourceSessionId,
    fileScopeKey,
  ]);
  const fileRequest =
    fileNavigation?.scope === fileScopeKey ? fileNavigation.request : undefined;
  const inspectorVisible = activeNav === 'chat' && inspectorOpen;
  // Never auto-collapse the left sidebar when opening Flow/Docs/Board panels.
  const effectiveRailMode = false;

  const desktopPlatform =
    window.harnessless?.platform ??
    (typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
      ? 'darwin'
      : 'win32');

  return (
    <div
      className="mpw-frame mp-shell"
      id="shell"
      data-suite-session={activeSessionId ?? undefined}
      data-view={activeNav === 'chat' ? 'chat' : 'projects'}
      data-sidebar={
        sidebarCollapsed ? 'collapsed' : effectiveRailMode ? 'rail' : 'expanded'
      }
      data-inspector={inspectorVisible ? 'open' : 'closed'}
      data-pane-dock={paneDock}
      data-pane-fill={inspectorVisible && paneFill ? 'true' : undefined}
      data-pane-dragging={isDraggingSplitter ? 'true' : undefined}
      data-theme={theme}
      data-platform={desktopPlatform}
      data-testid="sdlc-studio-v4-root"
    >
      <TitleBar
        quickChatHost={setTitleQuickHost}
        sidebarCollapsed={sidebarCollapsed || effectiveRailMode}
        onToggleSidebar={() => {
          if (effectiveRailMode) {
            setRailManualExpanded(true);
            return;
          }
          setSidebarCollapsed(prev => !prev);
        }}
        onOpenSearch={() => setSearchOpen(prev => !prev)}
        canGoBack={navCursor > 0}
        canGoForward={navCursor < navHistory.length - 1}
        onGoBack={handleGoBack}
        onGoForward={handleGoForward}
        onNewSession={handleNewSession}
        onOpenFolderPrompt={handleOpenFolderPrompt}
        onDemoRun={handleDemoRun}
        inspectorOpen={inspectorVisible}
        onToggleInspector={() => {
          if (activeNav === 'chat') setInspectorOpen(prev => !prev);
        }}
        theme={theme}
        onToggleTheme={toggleTheme}
        language={language}
        onOpenSettings={() => openSettings('general')}
        onSwitchToLegacy={onSwitchToLegacy}
        hasNativeOverlay={Boolean(window.harnessless?.hasNativeTitlebarOverlay)}
        openTabs={openTabs}
        activeCenterTabId={activeNav === 'chat' ? activeCenterTabId : null}
        detectedClis={detectedClis}
        onSelectCenterTab={handleSelectCenterTab}
        onCloseCenterTab={handleCloseCenterTab}
        onOpenInspectorTab={tab => {
          if (tab === 'thread') {
            setFocusedLiveThreadId(null);
          }
          openInspectorTab(tab);
        }}
        loopsActive={activeNav === 'workflows'}
        onOpenLoops={() => {
          setLoopsResetKey(k => k + 1);
          handleSelectNav('workflows');
        }}
        activeInspectorTab={activeTab}
        liveThreadsCount={liveThreads.length}
      />

      <StudioSidebar
        onManageItem={setManagedItem}
        onOpenDelivery={() => openInspectorTab('delivery')}
        mode={detail?.session.mode ?? preferredMode}
        onChangeMode={m => void handleModeChange(m)}
        activeNav={activeNav}
        onSelectNav={nav => {
          if (nav === 'chat' && activeSessionId) {
            setActiveCenterTabId(`sess-${activeSessionId}`);
          }
          if (nav === 'workflows') {
            setLoopsResetKey(k => k + 1);
          }
          handleSelectNav(nav);
        }}
        activeChannel={activeChannel}
        channels={detail?.channels ?? []}
        onSelectChannel={ch => {
          if (activeSessionId) {
            setActiveCenterTabId(`sess-${activeSessionId}`);
          }
          handleSelectChannel(ch);
        }}
        onCreateChannel={detail ? handleCreateChannel : undefined}
        activeTurnsBySession={activeTurnsBySession}
        liveThreads={liveThreads}
        activeLiveThreadId={focusedLiveThreadId}
        onOpenLiveThread={openThreadInCenter}
        onThreadMenuAction={(th, act) => void handleThreadMenuAction(th, act)}
        detectedClis={detectedClis}
        agents={gateway?.agents ?? []}
        onMentionHandle={handleMentionHandle}
        onSelectMemberProfile={memberId =>
          openInspectorTab('profile', {memberId})
        }
        onCreateMemberPersona={handleCreateMemberPersona}
        sessions={sessions}
        activeSessionId={activeSessionId}
        onSelectSession={sid => {
          setActiveCenterTabId(`sess-${sid}`);
          void handleSelectSession(sid);
        }}
        onNewSession={handleNewSession}
        onOnboardFolder={handleOnboardFolder}
        onOpenFolderPrompt={handleOpenFolderPrompt}
        catchupOnly={catchupOnly}
        onToggleCatchup={() => setCatchupOnly(prev => !prev)}
        queuedCount={queuedCount}
        openTriageCount={openTriageCount}
        kernels={kernels}
        hostedApps={hostedApps}
        activeProfileName={activeProfileName}
        searchQuery={searchQuery}
        theme={theme}
        onToggleTheme={toggleTheme}
        language={language}
        onChangeLanguage={lang => updatePreferences({language: lang})}
        onOpenSettings={openSettings}
        onOpenThemes={() => setThemesOpen(true)}
        onOpenInfoDialog={kind => setInfoDialog(kind)}
        onSwitchToLegacy={onSwitchToLegacy}
        busy={busy}
        superagentOverview={superagentOverview}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenProjectDocs={() => {
          setActiveNav('chat');
          setRailManualExpanded(false);
          openInspectorTab('doc');
        }}
        railMode={effectiveRailMode}
        botSidebarSummary={botSidebarSummary}
        activeBotId={activeBotId}
        activeBotGroupId={activeBotGroupId}
        onOpenBot={openBotHome}
        onOpenBotGroup={groupId => {
          setActiveBotGroupId(groupId);
          handleSelectNav('bot-group');
        }}
        onOpenBotWorker={worker => {
          const matched = liveThreads.find(
            th => th.threadId === worker.threadId,
          );
          if (matched) {
            openThreadInCenter(matched);
            return;
          }
          void v4Api
            .getThreadEvents(worker.threadId)
            .then(({thread}) => {
              setLiveThreads(prev => [
                ...prev.filter(th => th.threadId !== thread.threadId),
                thread,
              ]);
              openThreadInCenter(thread);
            })
            .catch(err => setErrorText(String(err)));
        }}
        onOpenCreateBotGroup={() => setNewBotGroupOpen(true)}
        onToggleRail={() => setRailManualExpanded(prev => !prev)}
        onLoadDemo={handleDemoRun}
      />

      <WorkspaceMain
        key={
          activeNav !== 'chat' && detail?.session.sessionKind === 'demo'
            ? detail.session.id
            : 'workspace'
        }
        taskDrawerPinned={
          activeNav === 'chat' && Boolean(detail) && taskDrawerPinned
        }
        setQuickChatHost={setPageQuickHost}
      >
        {activeNav === 'chat' &&
        activeSessionId &&
        focusedDecision?.sessionId === activeSessionId ? (
          <FormalDecisionAnswer
            key={focusedDecision.id}
            initial={focusedDecision}
            language={language}
            onClose={() => setFocusedDecision(null)}
            onChange={async updated => {
              setFocusedDecision(current =>
                current?.id === updated.id ? updated : current,
              );
              await loadBootstrap();
            }}
          />
        ) : null}
        <RecoverableErrorBoundary
          boundaryId="workspace-main"
          language={language}
          resetKey={`${activeNav}:${activeSessionId ?? ''}:${focusedLiveThreadId ?? ''}:${sidebarThread ? 't' : 'm'}`}
        >
          <Suspense fallback={<PaneLoadingFallback language={language} />}>
            {inspectorVisible && activeTab === 'delivery' ? (
              <section className="delivery-chat-container">
                <div className="delivery-chat-heading">
                  <div className="delivery-chat-title">
                    <span className="delivery-chat-avatar" aria-hidden="true">
                      <StarburstMark size={18} prismatic />
                    </span>
                    <div>
                      <strong>交付对话</strong>
                      <span>真实运行归档 · Harnessless Bot</span>
                    </div>
                  </div>
                  <button type="button" onClick={() => setInspectorOpen(false)}>
                    <span aria-hidden="true">←</span>返回当前聊天
                  </button>
                </div>
                <div id="delivery-conversation" />
              </section>
            ) : activeNav === 'chat' &&
              sidebarThread &&
              (activeThreadRootId || focusedLiveThreadId) ? (
              <ThreadDrawerTab
                unreadQueue={detail?.unreadQueue}
                key={focusedLiveThreadId ?? activeThreadRootId}
                draftBuffer={chatDrafts.forChannel(
                  activeSessionId,
                  `thread:${focusedLiveThreadId ?? activeThreadRootId}`,
                )}
                rootPost={
                  detail?.posts?.find(post => post.id === activeThreadRootId) ??
                  null
                }
                replies={
                  detail?.posts?.filter(
                    post =>
                      post.parentPostId === activeThreadRootId &&
                      activeThreadRootId !== null,
                  ) ?? []
                }
                focusedLiveThread={focusedLiveThread}
                focusedThreadEvents={focusedThreadEvents}
                onSteerLiveThread={handleSteerLiveThread}
                detectedClis={detectedClis}
                gateway={gateway}
                kernels={kernels}
                agents={gateway?.agents ?? []}
                theme={theme}
                language={language}
                busy={busy}
                onReplyThread={handleReplyThread}
                onThreadHistory={handleThreadHistory}
                onOpenTab={openInspectorTab}
                onReact={handleReactPost}
                onToggleResolve={handleToggleResolveThread}
                breadcrumbContext={{
                  projectName:
                    detail?.session.workspacePath
                      ?.trim()
                      .replace(/[\\/]+$/, '')
                      .split(/[\\/]/)
                      .pop() ||
                    focusedLiveThread?.repoLabel ||
                    null,
                  parentTitle:
                    detail?.session.title ||
                    t(language, 'Bot 编排任务', 'Bot orchestration'),
                  inspectorOpen: inspectorVisible,
                  activeTab,
                  onBackToParent: () => {
                    setSidebarThread(false);
                    setFocusedLiveThreadId(null);
                    setActiveThreadRootId(null);
                  },
                  onToggleFlow: () => {
                    toggleInspectorTab('dag');
                  },
                  onToggleDocs: () => {
                    toggleInspectorTab('doc');
                  },
                }}
              />
            ) : activeNav === 'chat' ? (
              (() => {
                const primaryChatNode = (
                  <MasterChatPane
                    onRenameSession={handleRenameSession}
                    draftBuffer={currentDraftBuffer}
                    session={detail?.session ?? null}
                    specRevision={detail?.specIR.revision ?? 0}
                    messages={detail?.messages ?? []}
                    posts={detail?.posts ?? []}
                    delegationSpans={detail?.delegationSpans}
                    channels={detail?.channels ?? []}
                    agents={gateway?.agents ?? []}
                    collabDoc={detail?.collabDoc}
                    collabFeed={detail?.collabFeed ?? []}
                    pins={detail?.pins ?? []}
                    diffs={detail?.diffs ?? []}
                    kernels={kernels}
                    detectedClis={detectedClis}
                    gateway={gateway}
                    recentSessions={sessions}
                    unreadQueue={detail?.unreadQueue ?? []}
                    onRefreshModels={refreshComposerModels}
                    onOpenDecision={handleOpenFormalDecision}
                    chiefDefault={botSidebarSummary?.bots.find(
                      bot => bot.botId === 'chief-supervisor',
                    )}
                    pendingCommandApprovals={pendingCommandApprovals}
                    onResolveCommandApproval={handleResolveCommandApproval}
                    journalEntries={sessionJournalEntries}
                    activeTurn={activeSessionTurn}
                    latestTurn={latestSessionTurn}
                    supersededByTurn={supersededByTurn}
                    onOpenPlanDrawer={() => openInspectorTab('tasks')}
                    liveThreads={liveThreads}
                    onOpenLiveThread={handleOpenLiveThread}
                    sessionCount={sessions.length}
                    pendingApprovalsCount={pendingApprovalsCount}
                    inspectorOpen={inspectorOpen}
                    activeTab={activeTab}
                    activeChannel={activeChannel}
                    theme={theme}
                    language={language}
                    prefillMention={prefillMention}
                    busy={busy || chatPending}
                    errorText={errorText ?? sessionLoadError}
                    onDismissError={() => {
                      setErrorText(null);
                      setSessionLoadError(null);
                    }}
                    onDemoRun={handleDemoRun}
                    onOpenFolderPrompt={handleOpenFolderPrompt}
                    onSelectWorkspaceFolder={handleOnboardFolder}
                    onClearWorkspaceFolder={handleNewSession}
                    onSelectChannel={handleSelectChannel}
                    onToggleTab={toggleInspectorTab}
                    onOpenTab={openInspectorTab}
                    onOpenSettings={openSettings}
                    onInterruptTurn={handleInterruptSession}
                    onRetryTurn={handleRetrySessionTurn}
                    onSendTurn={handleSendTurn}
                    onPostMessage={handlePostMessage}
                    onPostHistory={handlePostHistory}
                    historyMarkers={detail?.historyMarkers}
                    onRecoverWorkspaceQuery={handleRecoverWorkspaceQuery}
                    onReactPost={handleReactPost}
                    onToggleResolveThread={handleToggleResolveThread}
                    onSelectPollOption={handleSelectPollOption}
                    onSaveMockupHtml={handleSaveMockupHtml}
                    onSubmitGrilling={handleSubmitGrilling}
                    onRerunQuantize={handleRunQuantize}
                    onApplyQueuedComments={handleApplyQueuedComments}
                    onToggleCommentQueue={(blockId, commentId) =>
                      handleUpdateDocComment(blockId, commentId, 'toggle_queue')
                    }
                    twinGraph={twinGraph}
                    superagentOverview={superagentOverview}
                    onOpenTwinPage={() => handleSelectNav('twin')}
                    onAdvanceTwin={handleAdvanceTwin}
                    onSelectSessionId={sid => {
                      setActiveCenterTabId(`sess-${sid}`);
                      void handleSelectSession(sid);
                    }}
                    onOpenProjectReference={handleOpenProjectReference}
                    onRespondWrapUp={handleRespondWrapUp}
                    onInspectBackgroundTask={taskId => {
                      setFocusedBgTaskId(taskId);
                      setBgDrawerOpen(true);
                    }}
                    focusPostId={
                      navHistory[navCursor]?.sessionId === activeSessionId
                        ? navHistory[navCursor]?.chatAnchor?.postId
                        : undefined
                    }
                  />
                );

                if (splitLiveThread) {
                  const splitRootPost =
                    detail?.posts?.find(
                      p =>
                        p.id === splitLiveThread.rootPostId ||
                        p.id === splitLiveThread.sourcePostId,
                    ) ?? null;
                  const splitReplies = splitRootPost
                    ? (detail?.posts?.filter(
                        p => p.parentPostId === splitRootPost.id,
                      ) ?? [])
                    : [];
                  const secondaryPaneNode = (
                    <ThreadDrawerTab
                      unreadQueue={detail?.unreadQueue}
                      key={`split-${splitLiveThread.threadId}`}
                      draftBuffer={chatDrafts.forChannel(
                        activeSessionId,
                        `thread:${splitLiveThread.threadId}`,
                      )}
                      rootPost={splitRootPost}
                      replies={splitReplies}
                      focusedLiveThread={splitLiveThread}
                      focusedThreadEvents={splitThreadEvents}
                      onSteerLiveThread={handleSteerLiveThread}
                      detectedClis={detectedClis}
                      gateway={gateway}
                      kernels={kernels}
                      agents={gateway?.agents ?? []}
                      theme={theme}
                      language={language}
                      busy={busy}
                      onReplyThread={handleReplyThread}
                      onThreadHistory={handleThreadHistory}
                      onOpenTab={openInspectorTab}
                      onReact={handleReactPost}
                      onToggleResolve={handleToggleResolveThread}
                    />
                  );
                  return (
                    <SplitWorkspaceLayout
                      primaryTitle={
                        detail?.session.title ||
                        t(language, '主对话', 'Primary session')
                      }
                      secondaryTitle={splitLiveThread.title}
                      primaryPane={primaryChatNode}
                      secondaryPane={secondaryPaneNode}
                      language={language}
                      focusedPane={focusedSplitPane}
                      onFocusPane={setFocusedSplitPane}
                      onSwapPanes={() => {
                        openThreadInCenter(splitLiveThread);
                        setSplitThreadId(null);
                      }}
                      onCloseSplit={() => setSplitThreadId(null)}
                      onDropThread={droppedId => {
                        setSplitThreadId(droppedId);
                        setFocusedSplitPane('secondary');
                      }}
                    />
                  );
                }

                return primaryChatNode;
              })()
            ) : activeNav === 'dashboard' ? (
              <EngineeringDashboardView
                overview={superagentOverview}
                language={language}
                theme={theme}
                busy={busy}
                onRefresh={() => loadBootstrap()}
                onFocusWorkflow={sid => {
                  setActiveNav('chat');
                  setActiveCenterTabId(`sess-${sid}`);
                  void handleSelectSession(sid);
                }}
                onOpenTwinForWorkflow={sid => {
                  setActiveSessionId(sid);
                  void loadSessionDetail(sid);
                  setActiveNav('chat');
                  setActiveTab('dag');
                  setInspectorOpen(true);
                }}
                onOpenPage={page => handleSelectNav(page)}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'bot-group' && activeBotGroupId ? (
              <BotGroupRoomView
                key={activeBotGroupId}
                groupId={activeBotGroupId}
                onRefreshModels={refreshComposerModels}
                detectedClis={detectedClis}
                theme={theme}
                bots={botSidebarSummary?.bots ?? []}
                language={language}
                onGroupChanged={() => void refreshBotSidebarSummary()}
                onGroupDeleted={deletedId => {
                  if (activeBotGroupId === deletedId) {
                    setActiveBotGroupId(null);
                    handleSelectNav('chat');
                  }
                  void refreshBotSidebarSummary();
                }}
              />
            ) : activeNav === 'bots' ? (
              <BotWorkspaceCenterView
                onOpenBotHome={openBotHome}
                initialBotId={activeBotId}
                liveThreads={liveThreads}
                onOpenThread={openThreadInCenter}
                language={language}
                theme={theme}
                onChiefChat={() => handleSelectSession(BOT_INBOX_SESSION_ID)}
                onOpenModelSettings={() => openSettings('models')}
                onTwin={sid => {
                  setActiveSessionId(sid);
                  void loadSessionDetail(sid);
                  setActiveNav('chat');
                  setActiveTab('dag');
                  setInspectorOpen(true);
                }}
              />
            ) : activeNav === 'twin' ? (
              <TwinGraphView
                graph={twinGraph}
                plan={
                  detail && detail.session.id === twinGraph?.sessionId
                    ? detail.activePlan
                    : null
                }
                language={language}
                theme={theme}
                busy={busy}
                onAdvance={handleAdvanceTwin}
                onRollback={handleRollbackTwin}
                onTogglePhase={handleToggleTwinPhase}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'attention' ? (
              <EngineeringInboxView
                inboxItemId={
                  suiteRecord?.page === 'attention' ? suiteRecord.id : undefined
                }
                onQuickChatRecordChange={quickSelection.attention}
                superagentItems={superagentOverview?.needsYou ?? []}
                liveThreads={liveThreads}
                sessions={sessions}
                language={language}
                theme={theme}
                busy={busy}
                onResolveSuperagent={(item, optId) =>
                  handleResolveAttention(
                    item,
                    optId === 'reject' ? 'reject' : 'approve',
                  )
                }
                onOpenFormalDecision={handleOpenFormalDecision}
                onFocusInChat={sid => {
                  setActiveNav('chat');
                  setActiveCenterTabId(`sess-${sid}`);
                  void handleSelectSession(sid);
                }}
                onOpenRecord={(page, id, inboxItemId) => {
                  if (page === 'workflows') {
                    handleSelectNav(page);
                    return;
                  }
                  openSuiteRecord(page, id, {
                    nav: 'attention',
                    sessionId: activeSessionId,
                    recordId: inboxItemId,
                  });
                }}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'matrix' ? (
              <ThreadMatrixView
                language={language}
                theme={theme}
                liveThreads={liveThreads}
                sessions={sessions}
                activeSessionId={activeSessionId}
                onSelectSession={sid => {
                  setActiveNav('chat');
                  setActiveCenterTabId(`sess-${sid}`);
                  void handleSelectSession(sid);
                }}
                onOpenLiveThread={openThreadInCenter}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'meetings' ? (
              <EngineeringMeetingsView
                onQuickChatRecordChange={quickSelection.meetings}
                language={language}
                theme={theme}
                meetingId={
                  suiteRecord?.page === 'meetings' ? suiteRecord.id : undefined
                }
                onSelectMeeting={id => openSuiteRecord('meetings', id)}
                onOpenPage={openSuiteRecord}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'tasks' ? (
              <EngineeringTasksView
                activeSessionId={activeSessionId}
                onQuickChatRecordChange={quickSelection.tasks}
                key={suiteRecord?.page === 'tasks' ? suiteRecord.id : 'tasks'}
                language={language}
                theme={theme}
                taskId={
                  suiteRecord?.page === 'tasks' ? suiteRecord.id : undefined
                }
                liveThreads={liveThreads}
                onOpenInbox={() => setActiveNav('attention')}
                onOpenTaskFlow={sid => {
                  setActiveSessionId(sid);
                  void loadSessionDetail(sid);
                  setActiveNav('chat');
                  openInspectorTab('dag');
                }}
                onOpenMeeting={id => openSuiteRecord('meetings', id)}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'notes' ? (
              <EngineeringNotesDocsView
                onQuickChatRecordChange={quickSelection.notes}
                key={suiteRecord?.page === 'notes' ? suiteRecord.id : 'notes'}
                mode="notes"
                language={language}
                theme={theme}
                noteId={
                  suiteRecord?.page === 'notes' ? suiteRecord.id : undefined
                }
                onOpenMeeting={id => openSuiteRecord('meetings', id)}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'documents' ? (
              <RequirementSpecWorkbenchView
                language={language}
                theme={theme}
                activeWorkspacePath={detail?.session.workspacePath ?? ''}
                activeSessionId={activeSessionId}
                workspaceOptions={sessions
                  .filter(s => Boolean(s.workspacePath))
                  .map(s => ({
                    label:
                      s.workspacePath.split(/[\\/]/).filter(Boolean).at(-1) ||
                      s.title,
                    workspacePath: s.workspacePath,
                    sessionId: s.id,
                  }))}
                onOpenBotGroup={groupId => {
                  setActiveBotGroupId(groupId);
                  void refreshBotSidebarSummary();
                  setActiveNav('bot-group');
                }}
                onOpenTasks={() => setActiveNav('tasks')}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'whiteboards' ? (
              <EngineeringWhiteboardsView
                boardId={
                  suiteRecord?.page === 'whiteboards'
                    ? suiteRecord.id
                    : undefined
                }
                onQuickChatRecordChange={quickSelection.whiteboards}
                onOpenEntity={(boardId, page, id) =>
                  openSuiteRecord(page, id, {
                    nav: 'whiteboards',
                    sessionId: activeSessionId,
                    recordId: boardId,
                  })
                }
                language={language}
                theme={theme}
                twinGraph={twinGraph}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'workflows' ? (
              <EngineeringWorkflowsView
                resetKey={loopsResetKey}
                language={language}
                theme={theme}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'memory' ? (
              <EngineeringMemoryView
                language={language}
                theme={theme}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'apps' ? (
              <AppLibraryView
                detectedClis={detectedClis}
                language={language}
                theme={theme}
                onOpenSettings={openSettings}
                onBackToChat={() => setActiveNav('chat')}
              />
            ) : activeNav === 'triage' ? (
              <FeedbackTriageView
                theme={theme}
                language={language}
                customTopics={localizeTriageTopics(triageTopics, language)}
                onCreateTopic={input => {
                  const created: TriageTopic = {
                    id: `triage-${Date.now()}`,
                    title: input.title,
                    category: input.category,
                    status: 'open',
                    severity: input.severity,
                    author: 'human',
                    participants: ['human', 'master'],
                    votes: 1,
                    tags: input.tags,
                    body: input.body,
                    createdAt: new Date().toISOString(),
                    replies: [],
                  };
                  persistTopics([created, ...triageTopics]);
                }}
                onVoteTopic={id => {
                  persistTopics(
                    triageTopics.map(t =>
                      t.id === id ? {...t, votes: t.votes + 1} : t,
                    ),
                  );
                }}
                onToggleResolved={id => {
                  persistTopics(
                    triageTopics.map(t =>
                      t.id === id
                        ? {
                            ...t,
                            status:
                              t.status === 'resolved' ? 'open' : 'resolved',
                          }
                        : t,
                    ),
                  );
                }}
                onReplyTopic={(id, body) => {
                  persistTopics(
                    triageTopics.map(t =>
                      t.id === id
                        ? {
                            ...t,
                            replies: [
                              ...t.replies,
                              {
                                id: `rep-${Date.now()}`,
                                author: 'human',
                                body,
                                createdAt: new Date().toISOString(),
                              },
                            ],
                          }
                        : t,
                    ),
                  );
                }}
                onDispatchToMaster={topic => {
                  setActiveNav('chat');
                  void handleSendTurn(
                    t(
                      language,
                      `请排查 Triage 议题「${topic.title}」：\n${topic.body}`,
                      `Investigate triage topic "${topic.title}":\n${topic.body}`,
                    ),
                    {targetKernel: 'master', action: 'chat'},
                  );
                }}
                pins={detail?.pins ?? []}
                findings={detail?.latestShip?.findings ?? []}
                collabFeed={detail?.collabFeed ?? []}
              />
            ) : (
              <LibraryViews
                view={activeNav}
                detail={detail}
                sessions={sessions}
                kernels={kernels}
                roleRouting={roleRouting}
                hostedApps={hostedApps}
                theme={theme}
                language={language}
                busy={busy}
                onBackToChat={tab => {
                  setActiveNav('chat');
                  if (tab) {
                    setActiveTab(tab);
                    setInspectorOpen(true);
                  }
                }}
                onSelectSession={handleSelectSession}
                onOnboardFolder={handleOnboardFolder}
                onDemoRun={handleDemoRun}
                onProbeKernels={handleProbeKernels}
                onUpdateRouting={handleUpdateRouting}
                onPostCollab={handlePostCollab}
                onControlApp={handleControlApp}
                onRetryTask={taskId => handleExecuteTasks({taskIds: [taskId]})}
                onOpenSettings={openSettings}
                onSwitchToLegacy={onSwitchToLegacy}
                onReportFinding={handleSendFindingToTriage}
              />
            )}
          </Suspense>
        </RecoverableErrorBoundary>
        {activeNav === 'chat' && detail ? (
          <CenterEdgeTaskDrawer
            sessionTitle={detail.session.title}
            plan={sessionPlan}
            activeTaskId={focusedFlowTask?.id ?? null}
            language={language}
            theme={theme}
            onPinnedChange={setTaskDrawerPinned}
            onOpenTaskInFlow={task => {
              setFocusedFlowTask(task);
              openInspectorTab('dag');
            }}
          />
        ) : null}
      </WorkspaceMain>

      <ThemesModal
        open={themesOpen}
        prefs={themePrefs}
        language={language}
        onChange={handleUpdateThemePrefs}
        onReset={() =>
          handleUpdateThemePrefs({
            appearance: 'light',
            accent: 'neutral',
            density: 'comfortable',
          })
        }
        onClose={() => setThemesOpen(false)}
      />

      {inspectorVisible ? (
        <RecoverableErrorBoundary
          boundaryId="right-workspace-pane"
          language={language}
          compact
          resetKey={`${activeTab}:${activeSessionId ?? ''}:${focusedLiveThreadId ?? ''}`}
          onReset={() => setInspectorOpen(false)}
        >
          <Suspense fallback={<PaneLoadingFallback language={language} />}>
            <RightWorkspacePane
              fileRequest={fileRequest}
              fileSessionId={
                fileRequest?.sessionId ??
                (sidebarThread ? focusedLiveThread?.sessionId : undefined) ??
                activeSessionId ??
                undefined
              }
              fileThreadId={
                fileRequest
                  ? fileRequest.threadId
                  : sidebarThread
                    ? focusedLiveThread?.threadId
                    : undefined
              }
              isOpen={inspectorVisible}
              widthPx={rightWidthPx}
              isDragging={isDraggingSplitter}
              paneDock={paneDock}
              paneFill={paneFill}
              onPaneDockChange={next => {
                setPaneDock(next);
                setPaneFill(false);
              }}
              onPaneFillChange={next => setPaneFill(next)}
              onPaneSplit={() => {
                setPaneFill(false);
                if (paneDock === 'top' || paneDock === 'bottom') {
                  setPaneDock('right');
                }
                const avail = Math.max(
                  640,
                  window.innerWidth - (sidebarCollapsed ? 16 : 244),
                );
                setRightWidthPx(Math.round(avail / 2));
              }}
              onOpenNewWindow={() => {
                const url = new URL(window.location.href);
                if (activeSessionId) {
                  url.searchParams.set('session', activeSessionId);
                }
                if (focusedLiveThreadId) {
                  url.searchParams.set('thread', focusedLiveThreadId);
                }
                url.searchParams.set('tab', activeTab);
                url.searchParams.set('popout', '1');
                window.open(url.toString(), '_blank', 'width=980,height=780');
              }}
              onStartResize={handleSplitterMouseDown}
              onClose={() => {
                setPaneFill(false);
                setInspectorOpen(false);
                setRailManualExpanded(false);
              }}
              activeTab={activeTab}
              activeChannel={activeChannel}
              activeProfileMemberId={activeProfileMemberId}
              onSelectTab={openInspectorTab}
              onMentionMember={handleMentionHandle}
              onClonePersona={handleClonePersona}
              onDeleteMember={handleDeleteMember}
              onOpenSettings={() => openSettings('models')}
              detail={detail}
              agents={gateway?.agents ?? []}
              chatDrafts={chatDrafts}
              activeThreadRootId={activeThreadRootId}
              liveThreads={liveThreads}
              focusedLiveThread={focusedLiveThread}
              focusedThreadEvents={focusedThreadEvents}
              onSelectLiveThread={handleOpenLiveThread}
              onClearFocusedLiveThread={() => {
                setFocusedLiveThreadId(null);
                setActiveThreadRootId(null);
              }}
              onSteerLiveThread={handleSteerLiveThread}
              detectedClis={detectedClis}
              gateway={gateway}
              focusedDocBlockId={focusedDocBlockId}
              kernels={kernels}
              roleRouting={roleRouting}
              theme={theme}
              language={language}
              selfApprovalBlockedMsg={selfApprovalBlockedMsg}
              busy={busy}
              onSaveDocBlock={handleSaveDocBlock}
              onAddDocComment={handleAddDocComment}
              onUpdateDocComment={handleUpdateDocComment}
              onApplyQueuedComments={async (prompt, commentIds) => {
                await handleApplyQueuedComments(prompt, commentIds);
              }}
              onRunNestedCouncil={handleRunNestedCouncil}
              onCompilePrdToSpec={handleCompilePrdToSpec}
              onReplyThread={handleReplyThread}
              onThreadHistory={handleThreadHistory}
              onToggleResolveThread={handleToggleResolveThread}
              onRecoverWorkspaceQuery={handleRecoverWorkspaceQuery}
              onReactPost={handleReactPost}
              onSaveMockupHtml={handleSaveMockupHtml}
              onSelectPollOption={handleSelectPollOption}
              onDecompose={handleDecompose}
              onMutateTasks={handleMutateTasks}
              onExecuteTasks={handleExecuteTasks}
              onSaveBoard={handleSaveBoard}
              onCreatePin={handleCreatePin}
              onResolvePin={handleResolvePin}
              onRunQuantize={handleRunQuantize}
              onRunShip={handleRunShip}
              onApproveAndDeliver={handleApproveAndDeliver}
              onMergeDelivery={handleMergeDelivery}
              onRejectAndPin={handleRejectAndPin}
              onSendFindingToTriage={handleSendFindingToTriage}
              onProbeKernels={handleProbeKernels}
              onUpdateRouting={handleUpdateRouting}
              onPostCollab={handlePostCollab}
              twinGraph={twinGraph}
              onRollbackTwin={handleRollbackTwin}
              onOpenFullTwinGraph={() => handleSelectNav('twin')}
              focusedFlowTask={focusedFlowTask}
              onClearFocusedFlowTask={() => setFocusedFlowTask(null)}
            />
          </Suspense>
        </RecoverableErrorBoundary>
      ) : null}

      <BackgroundTasksDrawer
        open={bgDrawerOpen}
        tasks={combinedBgTasks}
        focusedTaskId={focusedBgTaskId}
        language={language}
        onClose={() => setBgDrawerOpen(false)}
        onStopTask={handleStopBackgroundTask}
        onOpenThread={tid => {
          const match = liveThreads.find(th => th.threadId === tid);
          if (match) {
            setBgDrawerOpen(false);
            openThreadInCenter(match);
          }
        }}
      />

      <footer className="hrd-statusbar" data-testid="hrd-statusbar">
        <div className="hrd-statusbar-left">
          <span className="hrd-statusbar-msg">
            {detail?.session.title
              ? `${detail.session.title}`
              : t(language, '就绪', 'Ready')}
          </span>
        </div>
        <div className="hrd-statusbar-right">
          <button
            type="button"
            className={`hrd-statusbar-chip cds-bg-drawer-toggle${bgDrawerOpen ? ' is-active' : ''}`}
            data-testid="bg-tasks-drawer-toggle"
            onClick={() => setBgDrawerOpen(prev => !prev)}
          >
            <strong>{combinedBgTasks.length}</strong>{' '}
            {t(language, '后台任务', 'Background')}
          </button>
          <span className="hrd-statusbar-chip">
            <strong>{availableCliCount}</strong>{' '}
            {t(language, '本机 CLI 就绪', 'CLIs ready')}
          </span>
          {detail?.session.workspacePath ? (
            <span
              className="hrd-statusbar-chip"
              title={detail.session.workspacePath}
            >
              {detail.session.workspacePath
                .split(/[/\\]/)
                .filter(Boolean)
                .slice(-2)
                .join('/')}
            </span>
          ) : null}
          <span className="hrd-statusbar-chip">
            <strong>{`spec v${detail?.specIR.revision ?? 0}`}</strong>
          </span>
          {totalDiffStats.added > 0 || totalDiffStats.removed > 0 ? (
            <span className="hrd-statusbar-chip">
              <span className="hrd-statusbar-added">
                +{totalDiffStats.added}
              </span>
              <span>/</span>
              <span className="hrd-statusbar-removed">
                -{totalDiffStats.removed}
              </span>
            </span>
          ) : null}
          <span className="hrd-statusbar-chip">
            {openTabs.length} {t(language, '标签页', 'tabs')}
          </span>
        </div>
      </footer>

      <SettingsModal
        open={settingsOpen}
        activePage={settingsPage}
        onChangePage={setSettingsPage}
        onPruneDemos={async () => {
          const result = await v4Api.pruneDemos();
          if (loadedDetail?.session.sessionKind === 'demo') {
            ++selectionVersion.current;
            setActiveSessionId(null);
            setDetail(null);
          }
          await loadBootstrap();
          return result.removedSessions;
        }}
        onClose={() => setSettingsOpen(false)}
        theme={theme}
        onChangeTheme={changeTheme}
        preferences={preferences}
        onUpdatePreferences={updatePreferences}
        gateway={gateway}
        kernels={kernels}
        roleRouting={roleRouting}
        onUpsertProvider={handleUpsertProvider}
        onTestProvider={handleTestProvider}
        onDeleteProvider={handleDeleteProvider}
        onSyncLocalGateway={handleSyncLocalGateway}
        onActivateProfile={handleActivateProfile}
        onUpsertRoutingGroup={handleUpsertRoutingGroup}
        onUpdateAgentBinding={handleUpdateAgentBinding}
        onUpdateConnector={handleUpdateConnector}
        onUpdatePrivacyMasking={handleUpdatePrivacyMasking}
        onProbeKernels={handleProbeKernels}
        sessions={sessions}
        hostedApps={hostedApps}
        onOpenFolder={handleOpenFolderPrompt}
        onSwitchToLegacy={onSwitchToLegacy}
        busy={busy}
      />

      {searchOpen ? (
        <section
          className="mp-global-search"
          id="global-search"
          aria-label="Global search"
        >
          <button
            type="button"
            className="mp-global-search-mask"
            aria-label="Close search"
            onClick={() => setSearchOpen(false)}
          />
          <div
            className="mp-global-search-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="global-search-label"
          >
            <label className="mp-global-search-field" id="global-search-label">
              <CdsIcon name="Search" size="small" />
              <input
                autoFocus
                type="search"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search sessions, kernels, or projects…"
                aria-label="Global search"
              />
              <kbd>Esc</kbd>
            </label>

            <div className="mp-global-search-results" role="listbox">
              {(
                [
                  {
                    id: 'dashboard' as const,
                    kind: 'PAGE',
                    title: t(language, '全局总览 (Overview)', 'Overview'),
                    sub: t(
                      language,
                      '待拍板事项与全部并行研发流程',
                      'Needs-You queue & parallel workflow matrix',
                    ),
                  },
                  {
                    id: 'attention' as const,
                    kind: 'INBOX',
                    title: t(
                      language,
                      '待我拍板 (Attention)',
                      'Attention Inbox',
                    ),
                    sub: t(
                      language,
                      '跨流程待决策与审校收件箱',
                      'Cross-workflow human decisions & reviews',
                    ),
                  },
                  {
                    id: 'memory' as const,
                    kind: 'MEM',
                    title: t(
                      language,
                      '记忆与规则 (Memory & Rules)',
                      'Memory & Trust Rules',
                    ),
                    sub: t(
                      language,
                      'Trust Ladder 主动规则与工作区记忆库',
                      'Proactive Trust Ladder rules & workspace memory',
                    ),
                  },
                  {
                    id: 'apps' as const,
                    kind: 'CLI',
                    title: t(language, '本机 CLI 与连接 (Apps)', 'CLIs & Apps'),
                    sub: t(
                      language,
                      '本机自动检测官方 CLI 与模型路由',
                      'Auto-discovered local CLIs & model routing',
                    ),
                  },
                ] as const
              )
                .filter(p => {
                  const q = searchQuery.trim().toLowerCase();
                  if (!q) return true;
                  return (
                    p.title.toLowerCase().includes(q) ||
                    p.sub.toLowerCase().includes(q)
                  );
                })
                .map(p => (
                  <button
                    key={p.id}
                    type="button"
                    className="mp-global-search-row"
                    onClick={() => {
                      setSearchOpen(false);
                      handleSelectNav(p.id);
                    }}
                  >
                    <span className="mp-global-search-kind">{p.kind}</span>
                    <span className="mp-global-search-copy">
                      <strong>{p.title}</strong>
                      <small>{p.sub}</small>
                    </span>
                  </button>
                ))}

              {matchedSessions.map(s => (
                <button
                  key={s.id}
                  type="button"
                  className="mp-global-search-row"
                  onClick={() => {
                    setSearchOpen(false);
                    handleSelectSession(s.id);
                  }}
                >
                  <span className="mp-global-search-kind">SES</span>
                  <span className="mp-global-search-copy">
                    <strong>{s.title}</strong>
                    <small>{s.workspacePath}</small>
                  </span>
                </button>
              ))}

              {matchedKernels.map(k => (
                <button
                  key={k.kernelId}
                  type="button"
                  className="mp-global-search-row"
                  onClick={() => {
                    setSearchOpen(false);
                    openSettings('models');
                  }}
                >
                  <span className="mp-global-search-kind">KRN</span>
                  <span className="mp-global-search-copy">
                    <strong>{kernelLabel(k.kernelId)}</strong>
                    <small>{k.binaryPath ?? k.command}</small>
                  </span>
                </button>
              ))}

              {matchedSessions.length === 0 && matchedKernels.length === 0 ? (
                <div className="mp-global-search-empty">
                  No matching sessions or kernels
                </div>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      <NewBotGroupModal
        open={newBotGroupOpen}
        bots={botSidebarSummary?.bots ?? []}
        language={language}
        onClose={() => setNewBotGroupOpen(false)}
        onCreated={group => {
          setActiveBotGroupId(group.id);
          handleSelectNav('bot-group');
          void refreshBotSidebarSummary();
        }}
      />

      {managedItem && (
        <WorkspaceItemDialog
          key={managedItem.id}
          item={managedItem}
          language={language}
          busy={busy}
          onClose={() => setManagedItem(null)}
          onSave={handleManageWorkspaceItem}
        />
      )}
      {folderDialogOpen ? (
        <div
          className="mpw-perm-confirm"
          role="dialog"
          aria-modal="true"
          aria-label="Open project folder"
          onClick={() => setFolderDialogOpen(false)}
        >
          <div
            className="mpw-perm-confirm-card"
            style={{width: 'min(440px, calc(100vw - 32px))'}}
            onClick={e => e.stopPropagation()}
          >
            <strong style={{fontSize: 14}}>
              {language === 'en'
                ? 'Open local repository or folder'
                : '打开本地工程目录'}
            </strong>
            <input
              type="text"
              className="mpw-rename-input"
              autoFocus
              value={folderDraftPath}
              onChange={e => setFolderDraftPath(e.target.value)}
              placeholder="d:\path\to\project"
              onKeyDown={e => {
                if (e.key === 'Enter' && folderDraftPath.trim()) {
                  setFolderDialogOpen(false);
                  void handleOnboardFolder(folderDraftPath.trim());
                }
              }}
            />
            <div className="mpw-perm-confirm-actions">
              <button type="button" onClick={() => setFolderDialogOpen(false)}>
                {language === 'en' ? 'Cancel' : '取消'}
              </button>
              <button
                type="button"
                className="is-primary"
                disabled={!folderDraftPath.trim() || busy}
                onClick={() => {
                  const target = folderDraftPath.trim();
                  if (!target) return;
                  setFolderDialogOpen(false);
                  void handleOnboardFolder(target);
                }}
              >
                {language === 'en' ? 'Open folder' : '接入目录'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {infoDialog ? (
        <div
          className="mpw-perm-confirm"
          role="dialog"
          aria-modal="true"
          aria-label={infoDialog}
          onClick={() => setInfoDialog(null)}
        >
          <div
            className="mpw-perm-confirm-card"
            style={{
              width: 'min(540px, calc(100vw - 32px))',
              maxHeight: '80vh',
              overflow: 'auto',
            }}
            onClick={e => e.stopPropagation()}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <strong style={{fontSize: 15}}>
                {infoDialog === 'changelog'
                  ? language === 'en'
                    ? 'Changelog'
                    : 'SDLC-Studio 更新日志'
                  : infoDialog === 'shortcuts'
                    ? language === 'en'
                      ? 'Keyboard shortcuts'
                      : '快捷键说明'
                    : infoDialog === 'help'
                      ? language === 'en'
                        ? 'Multi-Agent Workflow Guide'
                        : '多人多智能体协同指引'
                      : 'SDLC-Studio · harnessless v5'}
              </strong>
              <button
                type="button"
                className="sd-btn"
                onClick={() => setInfoDialog(null)}
              >
                <CdsIcon name="X" size="xs" />
              </button>
            </div>

            {infoDialog === 'changelog' ? (
              <div style={{display: 'flex', flexDirection: 'column', gap: 12}}>
                {CHANGELOG_DOCS.slice(0, 3).map(entry => (
                  <div
                    key={entry.version}
                    style={{
                      borderTop: '1px solid var(--mp-rule)',
                      paddingTop: 10,
                    }}
                  >
                    <strong style={{fontSize: 13}}>
                      {entry.version} · {entry.date}
                    </strong>
                    <p
                      style={{
                        margin: '3px 0 6px',
                        fontSize: 12,
                        color: 'var(--mp-text-secondary)',
                      }}
                    >
                      {language === 'en' ? entry.titleEn : entry.titleZh}
                    </p>
                    <ul
                      style={{
                        margin: '0 0 0 18px',
                        fontSize: 12,
                        color: 'var(--mp-text-muted)',
                      }}
                    >
                      {(language === 'en'
                        ? entry.highlightsEn
                        : entry.highlightsZh
                      ).map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            ) : infoDialog === 'shortcuts' ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  fontSize: 12.5,
                }}
              >
                {(
                  [
                    [
                      'Ctrl + ,',
                      language === 'en' ? 'Open Settings' : '打开设置',
                    ],
                    [
                      'Ctrl + K',
                      language === 'en' ? 'Global Search' : '全局搜索',
                    ],
                    [
                      'Ctrl + B',
                      language === 'en' ? 'Toggle Sidebar' : '收起/展开侧边栏',
                    ],
                    [
                      'Ctrl + \\',
                      language === 'en'
                        ? 'Toggle Right Pane'
                        : '切换右侧工作区',
                    ],
                    [
                      'Ctrl + N',
                      language === 'en' ? 'New Session' : '新建协同会话',
                    ],
                    [
                      'Ctrl + U',
                      language === 'en'
                        ? 'Attach files / media'
                        : '附加文件或媒体',
                    ],
                    [
                      'Ctrl + /',
                      language === 'en'
                        ? 'Keyboard shortcuts'
                        : '打开快捷键说明',
                    ],
                  ] as const
                ).map(([keys, desc]) => (
                  <div
                    key={keys}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      padding: '4px 0',
                      borderBottom: '1px solid var(--mp-rule)',
                    }}
                  >
                    <span>{desc}</span>
                    <kbd className="sd-pill">{keys}</kbd>
                  </div>
                ))}
              </div>
            ) : infoDialog === 'help' ? (
              <div
                style={{
                  fontSize: 12.5,
                  lineHeight: '20px',
                  color: 'var(--mp-text-secondary)',
                }}
              >
                <p style={{margin: '0 0 8px'}}>
                  {t(
                    language,
                    '1. 在讨论流通过 /prd、@pm、@architect 对齐目标并上传截图、视频、链接或文件。',
                    '1. Use /prd, @pm, or @architect in the steering thread and attach screenshots, videos, links, or files.',
                  )}
                </p>
                <p style={{margin: '0 0 8px'}}>
                  {t(
                    language,
                    '2. 右侧 Google Docs 风格 Design Doc 自动追踪修订与文本锚点批注，并编译冻结 Spec IR 与架构白板。',
                    '2. Co-edit the live Google Docs Design Doc on the right, resolve anchored comments or queue them into chat steering, and lock Spec IR.',
                  )}
                </p>
                <p style={{margin: 0}}>
                  {t(
                    language,
                    '3. 通过 /decompose → /execute → /ship 触发隔离 Git Worktree 多内核并行开发与独立交叉审校。',
                    '3. Run /decompose → /execute → /ship for Git Worktree parallel execution and independent cross-audit.',
                  )}
                </p>
              </div>
            ) : (
              <div
                style={{
                  fontSize: 12.5,
                  color: 'var(--mp-text-secondary)',
                  lineHeight: '19px',
                }}
              >
                <p style={{margin: '0 0 6px'}}>
                  SDLC-Studio · harnessless Enterprise Multi-Agent Collaborative
                  IDE
                </p>
                <p style={{margin: 0, color: 'var(--mp-text-muted)'}}>
                  Account: zjz65 · Profile: {activeProfileName} · Kernels:{' '}
                  {kernels.length}
                </p>
              </div>
            )}

            <div className="mpw-perm-confirm-actions">
              <button
                type="button"
                className="is-primary"
                onClick={() => setInfoDialog(null)}
              >
                {language === 'en' ? 'Close' : '关闭'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
