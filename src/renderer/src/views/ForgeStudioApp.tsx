import {workspaceLineLocation} from '../../../shared/workspace-comments.ts';
import {
  openWorkspaceFile,
  workspaceFileEvent,
  type WorkspaceFileRequest,
} from '../components/v4/workspace-file-navigation.ts';
import type {
  BackgroundTaskRecord,
  ChatReasoningEffort,
  ConversationRunOptions,
  TurnWrapUpOption,
} from '../../../shared/v4-types.ts';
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
  DashboardSummaryPayload,
  GatewaySnapshot,
  HostedAppCard,
  KernelId,
  MasterSession,
  NativeKernelCard,
  PostAttachment,
  ProviderPresetKind,
  RoutingStrategy,
  SessionMode,
  TaskMutation,
  TaskNodeRole,
  UnifiedThreadEventItem,
  UnifiedThreadProjection,
  V4SessionDetail,
  WorkspaceTabId,
} from '../api/v4-types.ts';
import {
  isTerminalTurnState,
  sessionStore,
  useSessionChannelState,
  useSessionStoreSelector,
} from '../store/session-store.ts';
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
  isBotHomeRoom,
  parseBotHomeRoomId,
  type BotSidebarSummaryPayload,
} from '../../../shared/bot-group.ts';
import {buildConversationBreadcrumbSegments} from '../components/v4/conversation-breadcrumb-model.ts';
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
import {
  t,
  workspaceConversationTitle,
  type StudioLang,
} from '../components/v4/studioLocale.ts';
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
const AcceptanceWorkspace = lazyWithRetry(
  () =>
    import('../components/v4/AcceptanceWorkspace.tsx').then(m => ({
      default: m.AcceptanceWorkspace,
    })),
  {reloadKey: 'AcceptanceWorkspace'},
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

const DEFAULT_ROUTING: Record<TaskNodeRole, KernelId> = {
  architect: 'claude-code',
  coder: 'codex',
  tester: 'gemini-cli',
  reviewer: 'claude-code',
  steward: 'native-api',
};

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

export function ForgeStudioApp(): ReactElement {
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
  const creatingProjectConversation = useRef<number | null>(null);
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
  const [activeBotProjectPath, setActiveBotProjectPath] = useState<
    string | null
  >(null);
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
  const [inheritExternalMcp, setInheritExternalMcp] = useState(false);
  const [pendingCommandApprovals, setPendingCommandApprovals] = useState<
    readonly PendingApprovalRecord[]
  >([]);
  const [superagentOverview, setSuperagentOverview] =
    useState<SuperAgentOverviewPayload | null>(null);
  const [focusedDecision, setFocusedDecision] =
    useState<DecisionLedgerItem | null>(null);
  const lastDecisionReplyFocus = useRef<string | null>(null);
  const [twinGraph, setTwinGraph] = useState<TwinWorkflowGraph | null>(null);
  const [taskDrawerPinned, setTaskDrawerPinned] = useState(false);
  const planRequestRef = useRef(0);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [paneDock, setPaneDock] = useState<'left' | 'right' | 'top' | 'bottom'>(
    'right',
  );
  const [paneFill, setPaneFill] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTabId>('overview');
  const [rightBotGroupId, setRightBotGroupId] = useState<string | null>(null);
  const rightPaneMemoryRef = useRef<
    Map<string, {open: boolean; tab: WorkspaceTabId}>
  >(new Map());
  const lastPaneScopeKeyRef = useRef<string | null>(null);
  const [focusedFlowTask, setFocusedFlowTask] = useState<DrawerTaskItem | null>(
    null,
  );
  const [focusedFlowNodeId, setFocusedFlowNodeId] = useState<string | null>(
    null,
  );
  const [focusedChatPostId, setFocusedChatPostId] = useState<string | null>(
    null,
  );
  const preserveJumpFocusRef = useRef(false);
  useEffect(() => {
    if (preserveJumpFocusRef.current) {
      preserveJumpFocusRef.current = false;
      return;
    }
    setFocusedFlowTask(null);
    setFocusedFlowNodeId(null);
    setFocusedChatPostId(null);
  }, [activeSessionId]);
  const [loopsResetKey, setLoopsResetKey] = useState(0);
  const [activeThreadRootId, setActiveThreadRootId] = useState<string | null>(
    null,
  );
  const [sidebarThread, setSidebarThread] = useState(false);
  const liveThreads = useSessionStoreSelector(s => s.liveThreads);
  const focusedLiveThreadId = useSessionStoreSelector(s => s.focusedThreadId);
  const focusedThreadEvents = useSessionStoreSelector(
    s => s.focusedThreadEvents,
  );
  const activeTurnsBySession = useSessionStoreSelector(
    s => s.activeTurnsBySession,
  );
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
  const activeChannelState = useSessionChannelState(
    activeSessionId,
    resolvedActiveChannelId,
  );
  const sessionJournalEntries = activeChannelState.entries;
  const activeSessionTurn = activeChannelState.activeTurn;
  const latestSessionTurn = activeChannelState.latestTurn;
  const supersededByTurn = activeChannelState.supersededByTurn;
  const sessionPlan = activeChannelState.plan;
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
    sessionStore.focusThread(null);
    detailRequest.current++;
    setPendingCommandApprovals([]);
    setTwinGraph(null);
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
      const liveSince = sessionStore.getChannelState(
        sessionId,
        activeChannelRef.current,
      );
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
        sessionStore.setSessionChannels(
          sessionId,
          (next.channels ?? []).map(c => ({id: c.id, slug: c.slug})),
        );
        if (appr) setPendingCommandApprovals(appr.approvals);
        const targetChan = sessionStore.resolveChannelId(
          sessionId,
          activeChannelRef.current,
        );
        if (journalRes) {
          sessionStore.hydrateChannel({
            sessionId,
            channelId: targetChan,
            entries: journalRes.entries,
            activeTurn: journalRes.activeTurn ?? null,
            latestTurn: journalRes.latestTurn ?? journalRes.activeTurn ?? null,
            plan: planRes?.plan ?? null,
            liveSince,
          });
        } else {
          sessionStore.hydratePlan(
            sessionId,
            targetChan,
            planRes?.plan ?? null,
          );
        }
        setTwinGraph(twinRes?.graph ?? null);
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
      setInheritExternalMcp(Boolean(boot.inheritExternalMcp));
      if (ov)
        setSuperagentOverview({
          ...ov,
          threads: sessionStore.visibleThreads(ov.threads ?? []),
        });
      if (threadList) sessionStore.setLiveThreads(threadList.threads);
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
        }
        const [ov, inboxRes] = await Promise.all([
          v4Api.getSuperAgentOverview().catch(() => null),
          fetchInbox().catch(() => null),
        ]);
        if (ov)
          setSuperagentOverview({
            ...ov,
            threads: sessionStore.visibleThreads(ov.threads ?? []),
          });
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
    const releaseSse = sessionStore.connectSse();
    const unsubscribe = sessionStore.subscribeRawEvents(ev => {
      if (!ev.type.startsWith('v4.') && !ev.type.startsWith('session.')) return;
      if (ev.type === 'session.turn.state' && ev.turn) {
        const turn = ev.turn;
        if (
          isTerminalTurnState(turn.state) ||
          (turn.state === 'running' && turn.stepCount === 0)
        ) {
          setSessions(current => {
            const index = current.findIndex(s => s.id === turn.sessionId);
            const session = current[index];
            if (!session || session.updatedAt >= turn.updatedAt) return current;
            const next = [...current];
            next[index] = {...session, updatedAt: turn.updatedAt};
            return next;
          });
        }
        if (isTerminalTurnState(ev.turn.state)) {
          queued = true;
          needsDetail ||= ev.turn.sessionId === activeSessionId;
          void refresh();
        }
        return;
      }
      if (
        ev.type === 'session.journal.superseded' ||
        (ev.type === 'session.journal.entry' &&
          ev.entry?.kind === 'decision_prompt')
      ) {
        queued = true;
        void refresh();
        return;
      }
      if (
        ev.type.startsWith('session.') ||
        ev.type === 'v4.thread.updated' ||
        ev.type === 'v4.thread.event'
      ) {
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
      releaseSse();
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
      if (sessionStore.getState().focusedThreadId === threadId) {
        const live = sessionStore.getState().focusedThreadEvents;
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
        sessionStore.setFocusedThreadEvents(threadId, [...history.values()]);
      }
      const prevThreads = sessionStore.getState().liveThreads;
      const nextThreads = prevThreads.slice();
      const idx = nextThreads.findIndex(
        item => item.threadId === res.thread.threadId,
      );
      if (idx >= 0) nextThreads[idx] = res.thread;
      else nextThreads.unshift(res.thread);
      sessionStore.setLiveThreads(nextThreads);
    } catch {
      // Ignore transient errors while thread is initializing.
    }
  }, []);

  const handleOpenLiveThread = useCallback(
    (thread: UnifiedThreadProjection) => {
      setActiveThreadRootId(thread.rootPostId ?? null);
      sessionStore.focusThread(thread.threadId);
      setActiveNav(prev => (prev === 'bot-group' ? prev : 'chat'));
      setActiveTab('thread');
      setInspectorOpen(true);
      void loadFocusedThreadEvents(thread.threadId);
    },
    [loadFocusedThreadEvents],
  );

  const openBotHome = (botId: string, projectPath?: string) => {
    setActiveBotId(botId);
    if (botId === 'chief-supervisor') {
      setActiveBotGroupId(null);
      setActiveBotProjectPath(null);
      handleSelectSession(BOT_INBOX_SESSION_ID);
    } else {
      const scopedPath = projectPath?.trim() || null;
      setActiveBotProjectPath(scopedPath);
      setActiveBotGroupId(botHomeRoomId(botId, scopedPath));
      handleSelectNav('bot-group');
    }
  };

  const openThreadInCenter = (thread: UnifiedThreadProjection) => {
    if (selectedSession.current !== thread.sessionId)
      setActiveSessionId(thread.sessionId);
    setActiveCenterTabId('sess-' + thread.sessionId);
    setActiveNav('chat');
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
        const next = sessionStore.getState().liveThreads.slice();
        const idx = next.findIndex(item => item.threadId === updated.threadId);
        if (idx >= 0) next[idx] = updated;
        else next.unshift(updated);
        sessionStore.setLiveThreads(next);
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

  useEffect(
    () =>
      sessionStore.subscribeRawEvents(ev => {
        if (ev.type !== 'v4.thread.removed' || !ev.threadId) return;
        setSuperagentOverview(prev =>
          prev?.threads
            ? {...prev, threads: sessionStore.visibleThreads(prev.threads)}
            : prev,
        );
        if (ev.threadId === focusedLiveThreadId) {
          setSidebarThread(false);
          setActiveThreadRootId(null);
          if (activeTab === 'thread') setInspectorOpen(false);
        }
        if (ev.threadId === splitThreadId) {
          setSplitThreadId(null);
          setFocusedSplitPane('primary');
        }
      }),
    [activeTab, focusedLiveThreadId, splitThreadId],
  );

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
          sessionStore.setLiveThreads(list.threads);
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
        setManagedItem({
          kind: 'thread',
          id: thread.threadId,
          name: thread.title,
        });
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
    [detail?.session.workspacePath, preferences.language],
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
    if (tab === 'verify') {
      handleSelectNav('acceptance');
      return;
    }
    setActiveNav(prev => (prev === 'bot-group' ? prev : 'chat'));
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
        sessionStore.focusThread(matchingLive.threadId);
        void loadFocusedThreadEvents(matchingLive.threadId);
      } else {
        sessionStore.focusThread(extra.threadId);
        void v4Api
          .getThreadEvents(extra.threadId)
          .then(({thread}) => {
            sessionStore.upsertLiveThread(thread);
            sessionStore.focusThread(thread.threadId);
            void loadFocusedThreadEvents(thread.threadId);
          })
          .catch(() => {
            // Fall back to existing state if thread has not materialized yet.
          });
      }
    }
    if (extra?.memberId) {
      setActiveProfileMemberId(extra.memberId);
    }
    setActiveTab(tab);
    setInspectorOpen(true);
  };

  const toggleInspectorTab = (tab: WorkspaceTabId): void => {
    if (tab !== 'verify' && inspectorOpen && activeTab === tab) {
      setInspectorOpen(false);
    } else {
      openInspectorTab(tab);
    }
  };

  const handleSelectChannel = (ch: string): void => {
    activeChannelRef.current = ch;
    setActiveChannel(ch);
    setActiveNav('chat');
    const sid = selectedSession.current ?? activeSessionId;
    if (!sid || sid === BOT_INBOX_SESSION_ID) return;
    const nextChannelId = sessionStore.resolveChannelId(sid, ch);
    const liveSince = sessionStore.getChannelState(sid, nextChannelId);
    const reqId = ++planRequestRef.current;
    void Promise.all([
      v4Api.getSessionJournal(sid, nextChannelId).catch(() => null),
      v4Api.getSessionPlan(sid, nextChannelId).catch(() => null),
    ]).then(([journalRes, planRes]) => {
      if (
        planRequestRef.current !== reqId ||
        selectedSession.current !== sid ||
        activeChannelRef.current !== ch
      ) {
        return;
      }
      if (journalRes) {
        sessionStore.hydrateChannel({
          sessionId: sid,
          channelId: nextChannelId,
          entries: journalRes.entries,
          activeTurn: journalRes.activeTurn ?? null,
          latestTurn: journalRes.latestTurn ?? journalRes.activeTurn ?? null,
          plan: planRes?.plan ?? null,
          liveSince,
        });
      } else if (planRes) {
        sessionStore.hydratePlan(sid, nextChannelId, planRes.plan ?? null);
      }
    });
  };

  const handleMentionHandle = (handle: string): void => {
    setActiveNav('chat');
    setPrefillMention({handle, nonce: Date.now()});
  };

  const handleRenameSession = (session: MasterSession) => {
    setManagedItem({kind: 'conversation', id: session.id, name: session.title});
  };

  const handleManageWorkspaceItem = async (name?: string): Promise<void> => {
    if (!managedItem) return;
    const {kind, id} = managedItem;
    if (kind === 'thread') {
      await v4Fetch('/api/v4/threads/' + encodeURIComponent(id), {
        method: 'DELETE',
      });
      sessionStore.dispatchEvent({type: 'v4.thread.removed', threadId: id});
      setManagedItem(null);
      return;
    }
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

  const handlePermissionModeChange = async (
    nextMode: import('../../../shared/cli-permission-mode.ts').CliPermissionMode,
  ): Promise<void> => {
    const targetId = detail?.session.id ?? activeSessionId;
    if (!targetId) return;
    try {
      const {session: updated} = await v4Api.setSessionPermissionMode(
        targetId,
        nextMode,
      );
      setDetail(prev =>
        prev && prev.session.id === targetId
          ? {...prev, session: updated}
          : prev,
      );
      setSessions(prev => prev.map(s => (s.id === targetId ? updated : s)));
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : 'Failed to update permission mode',
      );
    }
  };

  const handleToggleInheritExternalMcp = async (
    next: boolean,
  ): Promise<void> => {
    const res = await v4Api.setCliRuntimeSettings({
      inheritExternalMcp: next,
    });
    setInheritExternalMcp(res.inheritExternalMcp);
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

  const handleCreatePin = async (input: {
    readonly surfaceType: 'board' | 'spec_ir' | 'code_diff' | 'html_verify';
    readonly anchorJson: string;
    readonly specNodeId?: string;
    readonly promptText: string;
  }): Promise<boolean> => {
    if (!detail) {
      return false;
    }
    const saved = await withBusy(async () => {
      await v4Api.createPin(detail.session.id, input);
    });
    if (saved && selectedSession.current === detail.session.id) {
      void loadSessionDetail(detail.session.id);
    }
    return saved;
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

  const handleMergeDelivery = async (
    changeId: string | null,
  ): Promise<void> => {
    if (!detail) {
      throw new Error('No active session');
    }
    setBusy(true);
    try {
      const merged = await v4Api.mergeDelivery(detail.session.id, changeId);
      if (!merged.mergedCommitSha) {
        throw new Error('Missing merge receipt');
      }
      applySessionDetail(merged.detail);
    } finally {
      setBusy(false);
    }
  };

  const handleProbeKernels = async (): Promise<void> => {
    await withBusy(async () => {
      const res = await v4Api.probeKernels();
      setKernels(res.kernels);
      setRoleRouting({...DEFAULT_ROUTING, ...res.roleRouting});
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
    if (creatingProjectConversation.current === selectionVersion.current)
      return false;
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
          if (sessionStore.getState().focusedThreadId === threadId)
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
    const channelId = sessionStore.resolveChannelId(sid, activeChannel);
    try {
      const res = await sessionStore.retryTurn({
        sessionId: sid,
        channelId,
        turnId: targetTurnId,
        noticePostId: input.noticePostId,
        sourcePostId: input.sourcePostId ?? targetTurnId,
        failedAttemptId: input.failedAttemptId,
        modelLabel: input.composerRun?.model ?? null,
        composerRun: input.composerRun,
        thinkingLevel: input.thinkingLevel,
      });
      if (res.detail) applySessionDetail(res.detail);
      if (!res.retried) {
        void loadSessionDetail(sid);
      }
      return res.retried;
    } catch (err) {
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
    sessionStore.focusThread(null);
    setActiveThreadRootId(null);
    setActiveSessionId(sessionId);
    setActiveCenterTabId(`sess-${sessionId}`);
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

  const handleNewProjectConversation = (repoId: string): void => {
    const version = ++selectionVersion.current;
    creatingProjectConversation.current = version;
    void withBusy(async () => {
      try {
        const next = await v4Api.createProjectConversation(
          repoId,
          preferences.language,
        );
        if (version !== selectionVersion.current) {
          await loadBootstrap();
          return;
        }
        handleSelectSession(next.session.id);
        applySessionDetail(next);
        setInspectorOpen(false);
      } finally {
        if (creatingProjectConversation.current === version)
          creatingProjectConversation.current = null;
      }
    });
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
    detail?.pins.filter(p => p.status !== 'resolved').length ?? 0;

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
        if (
          existing.kind === 'session' &&
          existing.title === workspaceConversationTitle(sess, language)
        ) {
          return prev;
        }
        return prev.map(tab =>
          tab.id === sessTabId && tab.kind === 'session'
            ? {...tab, title: workspaceConversationTitle(sess, language)}
            : tab,
        );
      }
      return [
        ...prev,
        {
          kind: 'session',
          id: sessTabId,
          sessionId: sess.id,
          title: workspaceConversationTitle(sess, language),
        },
      ];
    });
    setActiveCenterTabId(prev => {
      if (prev && prev.startsWith('pty-')) {
        return prev;
      }
      return sessTabId;
    });
  }, [detail?.session, language]);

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
  const activePaneScopeKey =
    activeNav === 'bot-group' && activeBotGroupId
      ? `bot:${activeBotGroupId}`
      : sidebarThread && focusedLiveThreadId
        ? `thread:${focusedLiveThreadId}`
        : `session:${activeSessionId ?? 'root'}`;

  useEffect(() => {
    if (lastPaneScopeKeyRef.current !== activePaneScopeKey) {
      lastPaneScopeKeyRef.current = activePaneScopeKey;
      const saved = rightPaneMemoryRef.current.get(activePaneScopeKey);
      if (saved) {
        setInspectorOpen(saved.open);
        setActiveTab(saved.tab);
      } else {
        setInspectorOpen(false);
        setActiveTab('overview');
      }
      return;
    }
    rightPaneMemoryRef.current.set(activePaneScopeKey, {
      open: inspectorOpen,
      tab: activeTab,
    });
  }, [activePaneScopeKey, inspectorOpen, activeTab]);

  const inspectorVisible =
    (activeNav === 'chat' || activeNav === 'bot-group') && inspectorOpen;
  const liveBotActivity = useSessionStoreSelector(s => s.liveBotActivity);
  const openBotGroupById = (groupId: string) => {
    setActiveBotGroupId(groupId);
    setInspectorOpen(false);
    handleSelectNav('bot-group');
  };
  const openBotInContext = (botId: string) => {
    if (activeNav === 'bot-group' && activeBotGroupId) {
      if (isBotHomeRoom(activeBotGroupId)) {
        openBotHome(botId, activeBotProjectPath ?? undefined);
        return;
      }
      const group = botSidebarSummary?.groups.find(
        g => g.groupId === activeBotGroupId,
      );
      if (group) {
        openBotHome(botId, group.projectPath || undefined);
        return;
      }
    }
    const session =
      detail?.session ?? sessions.find(s => s.id === activeSessionId);
    openBotHome(
      botId,
      session?.sessionKind === 'workspace' &&
        session.id !== BOT_INBOX_SESSION_ID
        ? session.workspacePath
        : undefined,
    );
  };
  const groupNameLookup = useMemo<Readonly<Record<string, string>>>(() => {
    const out: Record<string, string> = {};
    for (const g of botSidebarSummary?.groups ?? []) {
      if (g.groupId && g.name) out[g.groupId] = g.name;
    }
    return out;
  }, [botSidebarSummary?.groups]);
  const handleOpenMailTarget = (target: {
    readonly botId?: string;
    readonly groupId?: string;
    readonly threadId?: string;
  }) => {
    if (target.groupId) {
      setRightBotGroupId(target.groupId);
      setActiveTab('bot_group');
      setInspectorOpen(true);
      return;
    }
    if (target.botId) {
      openBotInContext(target.botId);
      return;
    }
    if (target.threadId) {
      const matched = liveThreads.find(th => th.threadId === target.threadId);
      if (matched) {
        handleOpenLiveThread(matched);
      } else {
        openInspectorTab('thread', {threadId: target.threadId});
      }
    }
  };
  const sharedBreadcrumbHandlers = {
    sessions,
    liveThreads,
    botSidebarSummary,
    activeTurnsBySession,
    liveBotActivity,
    fallbackSession: detail?.session ?? null,
    language,
    onOpenChiefInbox: () => {
      setActiveBotGroupId(null);
      setSidebarThread(false);
      sessionStore.focusThread(null);
      setActiveThreadRootId(null);
      setActiveNav('chat');
      void handleSelectSession(BOT_INBOX_SESSION_ID);
    },
    onOpenBotManager: () => handleSelectNav('bots'),
    onSelectSession: (sid: string) => {
      setActiveBotGroupId(null);
      setSidebarThread(false);
      sessionStore.focusThread(null);
      setActiveThreadRootId(null);
      setActiveNav('chat');
      setActiveCenterTabId(`sess-${sid}`);
      void handleSelectSession(sid);
    },
    onNewProjectConversation: handleNewProjectConversation,
    onOpenBotHome: openBotHome,
    onOpenBotGroup: openBotGroupById,
    onOpenThread: openThreadInCenter,
  };
  const masterBreadcrumbSegments = buildConversationBreadcrumbSegments({
    ...sharedBreadcrumbHandlers,
    activeView: {
      kind: 'master_chat',
      session: detail?.session ?? null,
      activeTurn: activeSessionTurn,
      latestTurnState: latestSessionTurn?.state ?? null,
      busy: busy || chatPending,
    },
  });
  const threadBreadcrumbSegments = focusedLiveThread
    ? buildConversationBreadcrumbSegments({
        ...sharedBreadcrumbHandlers,
        activeView: {
          kind: 'worker_thread',
          session: detail?.session ?? null,
          thread: focusedLiveThread,
        },
      })
    : undefined;
  const botGroupBreadcrumbSegments = activeBotGroupId
    ? buildConversationBreadcrumbSegments({
        ...sharedBreadcrumbHandlers,
        activeView: isBotHomeRoom(activeBotGroupId)
          ? {
              kind: 'bot_home',
              botId:
                parseBotHomeRoomId(activeBotGroupId)?.botId ??
                activeBotGroupId.slice('home-'.length),
              projectPath: activeBotProjectPath ?? undefined,
              group: null,
            }
          : {
              kind: 'bot_group',
              groupId: activeBotGroupId,
              group: null,
            },
      })
    : undefined;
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
        inspectorOpen={inspectorVisible}
        onToggleInspector={() => {
          if (activeNav === 'chat' || activeNav === 'bot-group') {
            setInspectorOpen(prev => {
              const next = !prev;
              if (next) {
                const saved =
                  rightPaneMemoryRef.current.get(activePaneScopeKey);
                if (!saved || !saved.tab) {
                  setActiveTab('overview');
                }
              }
              return next;
            });
          }
        }}
        theme={theme}
        onToggleTheme={toggleTheme}
        language={language}
        onOpenSettings={() => openSettings('general')}
        hasNativeOverlay={Boolean(window.harnessless?.hasNativeTitlebarOverlay)}
        openTabs={openTabs}
        activeCenterTabId={activeNav === 'chat' ? activeCenterTabId : null}
        detectedClis={detectedClis}
        onSelectCenterTab={handleSelectCenterTab}
        onCloseCenterTab={handleCloseCenterTab}
        onOpenInspectorTab={(tab, extra) => {
          if (tab === 'thread' && !extra?.threadId) {
            sessionStore.focusThread(null);
          }
          openInspectorTab(tab, extra);
        }}
        onToggleOverviewPane={() => toggleInspectorTab('overview')}
        activeInspectorTab={activeTab}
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
        onNewProjectConversation={handleNewProjectConversation}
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
        onOpenBot={openBotInContext}
        onOpenBotGroup={openBotGroupById}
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
              sessionStore.upsertLiveThread(thread);
              openThreadInCenter(thread);
            })
            .catch(err => setErrorText(String(err)));
        }}
        onOpenCreateBotGroup={() => setNewBotGroupOpen(true)}
        onToggleRail={() => setRailManualExpanded(prev => !prev)}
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
          resetKey={`${activeNav}:${activeSessionId ?? ''}:${activeBotGroupId ?? ''}:${focusedLiveThreadId ?? ''}:${sidebarThread ? 't' : 'm'}`}
        >
          <Suspense fallback={<PaneLoadingFallback language={language} />}>
            {activeNav === 'chat' &&
            inspectorVisible &&
            activeTab === 'delivery' ? (
              <section className="delivery-chat-container">
                <div className="delivery-chat-heading">
                  <div className="delivery-chat-title">
                    <span className="delivery-chat-avatar" aria-hidden="true">
                      <StarburstMark size={18} prismatic />
                    </span>
                    <div>
                      <strong>交付对话</strong>
                      <span>真实运行归档 · 管家</span>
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
                onToggleResolve={handleToggleResolveThread}
                breadcrumbContext={{
                  segments: threadBreadcrumbSegments,
                  projectName:
                    detail?.session.projectName ||
                    detail?.session.workspacePath
                      ?.trim()
                      .replace(/[\\/]+$/, '')
                      .split(/[\\/]/)
                      .pop() ||
                    focusedLiveThread?.repoLabel ||
                    null,
                  parentTitle: detail
                    ? workspaceConversationTitle(detail.session, language)
                    : t(language, 'Bot 编排任务', 'Bot orchestration'),
                  inspectorOpen: inspectorVisible,
                  activeTab,
                  onBackToParent: () => {
                    setSidebarThread(false);
                    sessionStore.focusThread(null);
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
                    hasFrozenPlan={sessionPlan?.phases.some(p =>
                      p.tasks.some(t => t.bindingId),
                    )}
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
                    nativeSelection={
                      sessionPlan?.sessionId === detail?.session.id &&
                      (sessionPlan?.channelId === activeChannel ||
                        detail?.channels?.some(
                          c =>
                            c.id === sessionPlan?.channelId &&
                            c.slug === activeChannel,
                        ))
                        ? sessionPlan?.nativeSelection
                        : undefined
                    }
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
                    onOpenMailTarget={handleOpenMailTarget}
                    groupNameLookup={groupNameLookup}
                    breadcrumbSegments={masterBreadcrumbSegments}
                    sessionCount={sessions.length}
                    pendingApprovalsCount={pendingApprovalsCount}
                    inspectorOpen={inspectorOpen}
                    activeTab={activeTab}
                    activeChannel={activeChannel}
                    theme={theme}
                    language={language}
                    prefillMention={prefillMention}
                    busy={busy || chatPending}
                    switchingConversation={
                      creatingProjectConversation.current ===
                      selectionVersion.current
                    }
                    errorText={errorText ?? sessionLoadError}
                    onDismissError={() => {
                      setErrorText(null);
                      setSessionLoadError(null);
                    }}
                    onOpenFolderPrompt={handleOpenFolderPrompt}
                    onSelectWorkspaceFolder={handleOnboardFolder}
                    onClearWorkspaceFolder={handleNewSession}
                    onSelectChannel={handleSelectChannel}
                    onToggleTab={toggleInspectorTab}
                    onOpenTab={openInspectorTab}
                    onOpenSettings={openSettings}
                    onChangePermissionMode={handlePermissionModeChange}
                    onInterruptTurn={handleInterruptSession}
                    onRetryTurn={handleRetrySessionTurn}
                    onPostMessage={handlePostMessage}
                    onPostHistory={handlePostHistory}
                    historyMarkers={detail?.historyMarkers}
                    onRecoverWorkspaceQuery={handleRecoverWorkspaceQuery}
                    onToggleResolveThread={handleToggleResolveThread}
                    twinGraph={twinGraph}
                    superagentOverview={superagentOverview}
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
                      focusedChatPostId ??
                      (navHistory[navCursor]?.sessionId === activeSessionId
                        ? navHistory[navCursor]?.chatAnchor?.postId
                        : undefined)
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
                projectPath={activeBotProjectPath ?? undefined}
                gateway={gateway}
                onRefreshModels={refreshComposerModels}
                detectedClis={detectedClis}
                theme={theme}
                bots={botSidebarSummary?.bots ?? []}
                language={language}
                liveThreads={liveThreads}
                onOpenLiveThread={handleOpenLiveThread}
                onOpenMailTarget={handleOpenMailTarget}
                groupNameLookup={groupNameLookup}
                onOpenTab={openInspectorTab}
                breadcrumbSegments={botGroupBreadcrumbSegments}
                inspectorOpen={inspectorVisible}
                activeTab={activeTab}
                onToggleFlow={() => toggleInspectorTab('dag')}
                onToggleDocs={() => toggleInspectorTab('doc')}
                onGroupChanged={() => void refreshBotSidebarSummary()}
                onGroupDeleted={deletedId => {
                  if (activeBotGroupId === deletedId) {
                    setActiveBotGroupId(null);
                    handleSelectNav('chat');
                  }
                  void refreshBotSidebarSummary();
                }}
              />
            ) : activeNav === 'bots' || activeNav === 'bot-group' ? (
              <BotWorkspaceCenterView
                onOpenBotHome={openBotInContext}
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
                onFocusInChat={(sid, channelId) => {
                  handleSelectSession(sid);
                  if (channelId) handleSelectChannel(channelId);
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
            ) : activeNav === 'acceptance' ? (
              <AcceptanceWorkspace
                key={activeSessionId}
                sessions={sessions.filter(
                  item =>
                    item.sessionKind === 'workspace' &&
                    item.workspacePath &&
                    item.id !== BOT_INBOX_SESSION_ID,
                )}
                sessionId={
                  detail?.session.workspacePath &&
                  detail.session.id !== BOT_INBOX_SESSION_ID
                    ? detail.session.id
                    : undefined
                }
                onSelectProject={id => {
                  setActiveSessionId(id);
                  setActiveCenterTabId('sess-' + id);
                  pushHistory({nav: 'acceptance', sessionId: id});
                }}
                onBackToChat={() =>
                  activeSessionId
                    ? handleSelectSession(activeSessionId)
                    : handleSelectNav('chat')
                }
                sessionPlan={sessionPlan}
                verificationSessionId={
                  detail?.session.repoId ? detail.session.id : undefined
                }
                verifiedCandidate={detail?.activePlan?.verifiedCandidate}
                onOpenFileAtLine={(path, line, endLine) => {
                  if (detail)
                    openWorkspaceFile({
                      sessionId: detail.session.id,
                      path,
                      line,
                      endLine,
                    });
                }}
                onOpenDiff={() => openInspectorTab('code')}
                onOpenThread={id => openInspectorTab('thread', {threadId: id})}
                language={language}
                busy={busy}
                deliveryReady={detail?.session.stage === 'delivered'}
                onMergeDelivery={handleMergeDelivery}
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
                sessionPlan={sessionPlan}
                projectTitle={detail?.session.title}
                workspaceName={
                  detail?.session.projectName ||
                  detail?.session.workspacePath
                    ?.trim()
                    .replace(/[\\/]+$/, '')
                    .split(/[\\/]/)
                    .pop()
                }
                sessionCreatedAt={detail?.session.createdAt}
                sessionUpdatedAt={detail?.session.updatedAt}
                sessionPosts={detail?.posts ?? []}
                bots={botSidebarSummary?.bots ?? []}
                onOpenTaskFlow={(sid, target) => {
                  preserveJumpFocusRef.current = sid !== activeSessionId;
                  setFocusedFlowTask(target?.task ?? null);
                  setFocusedFlowNodeId(
                    target?.flowNodeId ??
                      target?.checkpointId ??
                      target?.task?.id ??
                      null,
                  );
                  if (sid !== activeSessionId) {
                    setActiveSessionId(sid);
                    void loadSessionDetail(sid);
                  }
                  setActiveNav('chat');
                  openInspectorTab('dag');
                }}
                onOpenTaskConversation={(sid, target) => {
                  preserveJumpFocusRef.current = sid !== activeSessionId;
                  if (sid !== activeSessionId) {
                    setActiveSessionId(sid);
                    void loadSessionDetail(sid);
                  }
                  setActiveNav('chat');
                  if (target?.channelId) {
                    setActiveChannel(target.channelId);
                  }
                  if (target?.threadId) {
                    setFocusedChatPostId(target.postId ?? null);
                    openInspectorTab('thread', {threadId: target.threadId});
                    return;
                  }
                  if (target?.parentPostId) {
                    setFocusedChatPostId(target.postId ?? target.parentPostId);
                    openInspectorTab('thread', {threadId: target.parentPostId});
                    return;
                  }
                  setFocusedChatPostId(target?.postId ?? null);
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
            ) : (
              <AppLibraryView
                detectedClis={detectedClis}
                language={language}
                theme={theme}
                onOpenSettings={openSettings}
                onBackToChat={() => setActiveNav('chat')}
              />
            )}
          </Suspense>
        </RecoverableErrorBoundary>
        {activeNav === 'chat' && detail ? (
          <CenterEdgeTaskDrawer
            sessionTitle={detail.session.title}
            plan={sessionPlan}
            activeTask={focusedFlowTask}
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
              bots={botSidebarSummary?.bots ?? []}
              rightBotGroupId={rightBotGroupId}
              rightBotGroupName={
                rightBotGroupId
                  ? (groupNameLookup[rightBotGroupId] ?? null)
                  : null
              }
              discussionGroups={(botSidebarSummary?.groups ?? []).filter(g => {
                const ws = (detail?.session.workspacePath ?? '')
                  .trim()
                  .replaceAll('\\', '/')
                  .toLowerCase();
                const gp = (g.projectPath ?? '')
                  .trim()
                  .replaceAll('\\', '/')
                  .toLowerCase();
                return !ws || !gp || gp === ws;
              })}
              onOpenDiscussionGroup={groupId => {
                setRightBotGroupId(groupId);
                setActiveTab('bot_group');
                setInspectorOpen(true);
              }}
              onOpenMailTarget={handleOpenMailTarget}
              groupNameLookup={groupNameLookup}
              onCommentReference={comment => {
                const reference = {
                  id: comment.id,
                  kind: 'workspace_comment',
                  title: comment.path.split('/').at(-1) ?? comment.path,
                  fileName: comment.path,
                  subtitle: workspaceLineLocation(
                    comment.startLine,
                    comment.endLine,
                  ),
                  markdownContent: comment.body,
                  workspaceQuote: comment.quote,
                } satisfies PostAttachment;
                currentDraftBuffer.update(draft => ({
                  ...draft,
                  attachments: [
                    ...draft.attachments.filter(
                      item => item.id !== reference.id,
                    ),
                    reference,
                  ],
                  intent: undefined,
                  recoveryLimited: undefined,
                }));
              }}
              chatDrafts={chatDrafts}
              activeThreadRootId={activeThreadRootId}
              liveThreads={liveThreads}
              focusedLiveThread={focusedLiveThread}
              focusedThreadEvents={focusedThreadEvents}
              onSelectLiveThread={handleOpenLiveThread}
              onClearFocusedLiveThread={() => {
                sessionStore.focusThread(null);
                setActiveThreadRootId(null);
              }}
              onSteerLiveThread={handleSteerLiveThread}
              detectedClis={detectedClis}
              gateway={gateway}
              focusedDocBlockId={focusedDocBlockId}
              kernels={kernels}
              theme={theme}
              language={language}
              busy={busy}
              onReplyThread={handleReplyThread}
              onThreadHistory={handleThreadHistory}
              onToggleResolveThread={handleToggleResolveThread}
              onRecoverWorkspaceQuery={handleRecoverWorkspaceQuery}
              onDecompose={handleDecompose}
              onMutateTasks={handleMutateTasks}
              onCreatePin={handleCreatePin}
              twinGraph={twinGraph}
              sessionPlan={sessionPlan}
              focusedFlowTask={focusedFlowTask}
              focusedFlowNodeId={focusedFlowNodeId}
              onClearFocusedFlowTask={() => setFocusedFlowTask(null)}
              onClearFocusedFlowNode={() => setFocusedFlowNodeId(null)}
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
            <strong>
              {
                combinedBgTasks.filter(
                  task =>
                    task.status === 'running' &&
                    (!task.threadId ||
                      liveThreads.some(
                        th =>
                          th.threadId === task.threadId &&
                          ['starting', 'running', 'monitoring'].includes(
                            th.status,
                          ),
                      )),
                ).length
              }
            </strong>{' '}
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
        inheritExternalMcp={inheritExternalMcp}
        onToggleInheritExternalMcp={handleToggleInheritExternalMcp}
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
                    id: 'tasks' as const,
                    kind: 'TASK',
                    title: t(language, '任务看板 (Tasks)', 'Tasks'),
                    sub: t(
                      language,
                      '查看全部编排任务与执行状态',
                      'Track orchestration tasks and execution status',
                    ),
                  },
                  {
                    id: 'workflows' as const,
                    kind: 'FLOW',
                    title: t(language, '自动化流程 (Workflows)', 'Workflows'),
                    sub: t(
                      language,
                      '工作流模板与定时触发器',
                      'Workflow templates and scheduled runs',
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
