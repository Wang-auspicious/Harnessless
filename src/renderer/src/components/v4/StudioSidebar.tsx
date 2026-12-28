import {BOT_INBOX_SESSION_ID} from '../../../../shared/bot-chat.ts';
import {
  isForkSessionId,
  isProjectSessionId,
} from '../../../../shared/session-id-prefixes.ts';
import {useEffect, useRef, useState, type ReactElement} from 'react';
import type {
  BotSidebarSummaryPayload,
  BotSidebarWorkerSummary,
} from '../../../../shared/bot-group.ts';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../main/providers/local-cli-discovery.ts';
import type {SuperAgentOverviewPayload} from '../../../../shared/twin-checkpoint-types.ts';
import type {
  AgentPersonaRecord,
  CollabChannelRecord,
  HostedAppCard,
  KernelId,
  MasterSession,
  NativeKernelCard,
  SessionMode,
  SessionTurnSnapshot,
  UnifiedThreadProjection,
} from '../../api/v4-types.ts';
import {isActiveTurnState} from '../session/session-timeline-projection.ts';
import {AgentBrandIcon, resolveBrandFromModelOrCli} from './AgentAvatar.tsx';
import {clampMiddleVisualName} from '../../../../shared/naming-budget.ts';
import {visibleWithOverflow} from '../../../../shared/sidebar-list-overflow.ts';
import {SidebarStatusMark} from './SidebarStatusMark.tsx';
import {BotAvatar} from './bots/BotAvatar.tsx';
import {SidebarBotsSection} from './bots/SidebarBotsSection.tsx';
import type {WorkspaceItem} from './WorkspaceItemDialog.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {
  ThreadContextMenu,
  type ThreadMenuAction,
} from './ThreadContextMenu.tsx';
import {ThreadPrIcon} from './ThreadPrIcon.tsx';
import type {SettingsPageId} from './SettingsModal.tsx';
import {
  buildSidebarProjectTree,
  cleanSidebarDisplayTitle,
  resolveProjectDotColor,
  type SidebarDotTone,
  type SidebarProjectBotPresence,
  type SidebarSessionNode,
  type SidebarWorkerNode,
} from './sidebarProjectTree.ts';
import './claude-sidebar-threads.css';

function MoreDotsIcon(): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="3.25" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.75" cy="8" r="1.25" />
    </svg>
  );
}

function InboxTrayIcon(): ReactElement {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="cds-inbox-tray-svg"
    >
      <path d="M2.5 9.2 4.1 3.5h7.8l1.6 5.7" />
      <path d="M2.5 9.2v3.3a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V9.2h-3.1l-1 1.6H6.6l-1-1.6H2.5Z" />
    </svg>
  );
}

function ProjectBotAvatarStack({
  bots,
  theme,
  compact = false,
}: {
  readonly bots: readonly SidebarProjectBotPresence[];
  readonly theme: 'light' | 'dark';
  readonly compact?: boolean;
}): ReactElement {
  const visible = bots.slice(0, compact ? 1 : 4);
  return (
    <span
      className={`cds-proj-bot-stack ${compact ? 'is-compact' : ''}`}
      data-testid="sidebar-project-bot-stack"
    >
      {visible.map(bot => {
        return (
          <span
            key={bot.botId || bot.brand}
            className={`cds-proj-bot-avatar ${bot.isWorking ? 'is-working' : ''}`}
            title={
              bot.isWorking ? `${bot.label} · working` : `${bot.label} · recent`
            }
          >
            <span className="cds-proj-bot-avatar-inner">
              <AgentBrandIcon
                kernelId={bot.brand}
                theme={theme}
                size={compact ? 13 : 11}
              />
            </span>
          </span>
        );
      })}
    </span>
  );
}
import {
  localizeAgentName,
  localizeProfileName,
  localizeSessionTitle,
  localizeThreadTitle,
  t,
  workspaceConversationTitle,
  type StudioLang,
} from './studioLocale.ts';
import {sessionStatusDot} from './v4-labels.ts';

export type SidebarNavView =
  | 'bots'
  | 'bot-group'
  | 'chat'
  | 'dashboard'
  | 'twin'
  | 'attention'
  | 'messages'
  | 'matrix'
  | 'meetings'
  | 'tasks'
  | 'acceptance'
  | 'notes'
  | 'whiteboards'
  | 'documents'
  | 'workflows'
  | 'memory'
  | 'apps'
  | 'projects'
  | 'artifacts'
  | 'triage'
  | 'kernels'
  | 'customize';

export type StudioInfoDialogKind = 'changelog' | 'shortcuts' | 'help' | 'about';

export type ChannelId = 'requirements' | 'architecture' | 'review';

export const CHANNELS: readonly {
  readonly id: ChannelId;
  readonly name: string;
  readonly nameEn: string;
  readonly subtitle: string;
}[] = [
  {
    id: 'requirements',
    name: '需求讨论',
    nameEn: 'requirements',
    subtitle: 'PRD 共编',
  },
  {
    id: 'architecture',
    name: '架构与原型',
    nameEn: 'architecture',
    subtitle: '白板与 Spec',
  },
  {
    id: 'review',
    name: '评审验收',
    nameEn: 'review',
    subtitle: '交叉审校',
  },
];

export interface StudioSidebarProps {
  readonly mode?: SessionMode;
  readonly onChangeMode?: (mode: SessionMode) => void;
  readonly activeNav: SidebarNavView;
  readonly onSelectNav: (nav: SidebarNavView) => void;
  readonly activeChannel: string;
  readonly channels: readonly CollabChannelRecord[];
  readonly onSelectChannel: (channelId: string) => void;
  readonly onCreateChannel?: (title: string) => Promise<void>;
  readonly activeTurnsBySession?: Readonly<Record<string, SessionTurnSnapshot>>;
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly activeLiveThreadId?: string | null;
  readonly onOpenLiveThread?: (thread: UnifiedThreadProjection) => void;
  readonly onThreadMenuAction?: (
    thread: UnifiedThreadProjection,
    action: ThreadMenuAction,
  ) => void;
  readonly detectedClis?: readonly DiscoveredLocalCli[];
  readonly onLaunchCliTerminal?: (
    cliId: LocalCliId | 'shell',
    opts?: {readonly model?: string; readonly title?: string},
  ) => void;
  readonly agents: readonly AgentPersonaRecord[];
  readonly onMentionHandle: (handle: string) => void;
  readonly onSelectMemberProfile?: (memberId: string) => void;
  readonly onCreateMemberPersona?: (input: {
    readonly displayName: string;
    readonly handle: string;
    readonly kind: 'human' | 'claude-code' | 'codex' | 'gemini-cli' | 'model';
    readonly specialty: string;
  }) => Promise<void>;
  readonly sessions: readonly MasterSession[];
  readonly activeSessionId: string | null;
  readonly onManageItem: (item: WorkspaceItem) => void;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onNewSession: () => void;
  readonly onNewProjectConversation: (repoId: string) => void;
  readonly onOnboardFolder: (folderPath: string) => Promise<void>;
  readonly onOpenFolderPrompt: () => Promise<void>;
  readonly catchupOnly: boolean;
  readonly onToggleCatchup: () => void;
  readonly queuedCount: number;
  readonly openTriageCount: number;
  readonly kernels: readonly NativeKernelCard[];
  readonly hostedApps: readonly HostedAppCard[];
  readonly activeProfileName: string;
  readonly searchQuery: string;
  readonly theme: 'light' | 'dark';
  readonly onToggleTheme: () => void;
  readonly language: StudioLang;
  readonly onChangeLanguage: (lang: StudioLang) => void;
  readonly onOpenSettings: (page?: SettingsPageId) => void;
  readonly onOpenThemes?: () => void;
  readonly onOpenInfoDialog: (kind: StudioInfoDialogKind) => void;
  readonly busy: boolean;
  readonly superagentOverview?: SuperAgentOverviewPayload | null;
  readonly onOpenSearch?: () => void;
  readonly onOpenDelivery?: () => void;
  readonly onOpenProjectDocs?: () => void;
  readonly railMode?: boolean;
  readonly onToggleRail?: () => void;
  readonly botSidebarSummary?: BotSidebarSummaryPayload | null;
  readonly activeBotId?: string | null;
  readonly activeBotGroupId?: string | null;
  readonly onOpenBot?: (botId: string) => void;
  readonly onOpenBotGroup?: (groupId: string) => void;
  readonly onOpenBotWorker?: (worker: BotSidebarWorkerSummary) => void;
  readonly onOpenCreateBotGroup?: () => void;
}

export function hasForceExpandSidebarWorker(
  nodes: readonly SidebarWorkerNode[],
): boolean {
  for (const w of nodes) {
    if (!w.thread.archived) {
      const status = w.thread.status;
      const isLiveRunning =
        status === 'running' ||
        status === 'starting' ||
        status === 'queued' ||
        status === 'monitoring';
      const isAwaitingHuman = status === 'awaiting_human';
      if (isLiveRunning || isAwaitingHuman) return true;
    }
    if (w.children.length > 0 && hasForceExpandSidebarWorker(w.children)) {
      return true;
    }
  }
  return false;
}

function resolveSessionDotTone(
  node: SidebarSessionNode,
  stageDot: 'active' | 'done' | 'awaiting' | 'failed',
  activeTurn?: SessionTurnSnapshot | null,
): SidebarDotTone {
  if (activeTurn) {
    if (isActiveTurnState(activeTurn.state)) return 'running';
    if (activeTurn.state === 'failed') return 'error';
  }
  if (stageDot === 'failed') return 'error';
  if (node.needsYouCount > 0 || node.attentionWorkerCount > 0) {
    return 'attention';
  }
  if (node.activeWorkerCount > 0) return 'running';
  if (stageDot === 'awaiting') return 'attention';
  return 'idle';
}

export function StudioSidebar({
  activeNav,
  onSelectNav,
  activeTurnsBySession,
  liveThreads = [],
  activeLiveThreadId = null,
  onOpenLiveThread,
  onThreadMenuAction,
  sessions,
  activeSessionId,
  onSelectSession,
  onManageItem,
  onNewSession,
  onNewProjectConversation,
  onOpenFolderPrompt,
  catchupOnly,
  activeProfileName,
  searchQuery,
  theme,
  onToggleTheme,
  language,
  onChangeLanguage,
  onOpenSettings,
  onOpenThemes,
  onOpenInfoDialog,
  busy,
  superagentOverview,
  onOpenSearch,
  onOpenProjectDocs,
  railMode = false,
  onToggleRail,
  botSidebarSummary = null,
  activeBotId = null,
  activeBotGroupId = null,
  onOpenBot,
  onOpenBotGroup,
  onOpenBotWorker,
  onOpenCreateBotGroup,
}: StudioSidebarProps): ReactElement {
  const [viewsExpanded, setViewsExpanded] = useState(true);
  const [threadCtxMenu, setThreadCtxMenu] = useState<{
    readonly thread: UnifiedThreadProjection;
    readonly rect: {
      readonly top: number;
      readonly left: number;
      readonly right: number;
      readonly bottom: number;
    };
  } | null>(null);
  const [sessionCtxMenu, setSessionCtxMenu] = useState<{
    readonly session: MasterSession;
    readonly isOrchestrationInbox: boolean;
    readonly top: number;
    readonly left: number;
  } | null>(null);
  const sessionMenuRef = useRef<HTMLDivElement | null>(null);
  const [botsCollapsed, setBotsCollapsed] = useState<boolean>(() => {
    try {
      return (
        window.localStorage.getItem('harnessless.sidebar.botsCollapsed') === '1'
      );
    } catch {
      return false;
    }
  });
  const [hideSleepingBots, setHideSleepingBots] = useState<boolean>(() => {
    try {
      return (
        window.localStorage.getItem('harnessless.sidebar.hideSleepingBots') ===
        '1'
      );
    } catch {
      return false;
    }
  });
  const toggleBotsCollapsed = () => {
    setBotsCollapsed(prev => {
      const next = !prev;
      try {
        window.localStorage.setItem(
          'harnessless.sidebar.botsCollapsed',
          next ? '1' : '0',
        );
      } catch {
        // Storage may be unavailable in restricted contexts.
      }
      return next;
    });
  };
  const toggleHideSleepingBots = () => {
    setHideSleepingBots(prev => {
      const next = !prev;
      try {
        window.localStorage.setItem(
          'harnessless.sidebar.hideSleepingBots',
          next ? '1' : '0',
        );
      } catch {
        // Storage may be unavailable in restricted contexts.
      }
      return next;
    });
  };
  useEffect(() => {
    try {
      window.localStorage.removeItem('harnessless.sidebar.hideBotWorkspaces');
    } catch {
      // Ignore storage restrictions.
    }
  }, []);
  const [threadViewMode, setThreadViewMode] = useState<'projects' | 'threads'>(
    'projects',
  );
  const [expandedWorkflows, setExpandedWorkflows] = useState<
    Record<string, boolean>
  >(() => {
    try {
      const raw = window.localStorage.getItem(
        'harnessless.sidebar.expandedWorkflows.v1',
      );
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, boolean>)
        : {};
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(
        'harnessless.sidebar.expandedWorkflows.v1',
        JSON.stringify(expandedWorkflows),
      );
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
  }, [expandedWorkflows]);
  const chiefPrimaryCli =
    botSidebarSummary?.bots.find(b => b.botId === 'chief-supervisor')
      ?.primaryCli ??
    botSidebarSummary?.bots[0]?.primaryCli ??
    'pi';
  const botCliById = new Map(
    (botSidebarSummary?.bots ?? []).map(b => [b.botId, b.primaryCli]),
  );
  const prevDirectCountByProjectRef = useRef<Record<string, number>>({});
  const [expandedWorkerLists, setExpandedWorkerLists] = useState<
    Record<string, boolean>
  >({});
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [accountSubmenu, setAccountSubmenu] = useState<
    'language' | 'learn-more' | null
  >(null);
  const [accountMenuPos, setAccountMenuPos] = useState<{
    left: number;
    top: number;
  }>({left: 8, top: 360});
  const [submenuPos, setSubmenuPos] = useState<{left: number; top: number}>({
    left: 240,
    top: 360,
  });

  const sidebarRef = useRef<HTMLElement | null>(null);
  const footRef = useRef<HTMLDivElement | null>(null);
  const footerBtnRef = useRef<HTMLButtonElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const languageRowRef = useRef<HTMLButtonElement | null>(null);
  const learnMoreRowRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const onDocDown = (e: MouseEvent): void => {
      const target = e.target as Node;
      if (footRef.current && !footRef.current.contains(target)) {
        setAccountMenuOpen(false);
        setAccountSubmenu(null);
      }
      if (sessionMenuRef.current && !sessionMenuRef.current.contains(target)) {
        setSessionCtxMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setAccountMenuOpen(false);
        setAccountSubmenu(null);
        setSessionCtxMenu(null);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const updatePosition = (): void => {
      const sidebarRect = sidebarRef.current?.getBoundingClientRect();
      const footerRect = footerBtnRef.current?.getBoundingClientRect();
      const menuEl = accountMenuRef.current;
      if (!sidebarRect || !footerRect) return;
      const left = Math.round(sidebarRect.left + 8);
      const menuHeight = menuEl?.offsetHeight || 246;
      const top = Math.max(36, Math.round(footerRect.top - 6 - menuHeight));
      setAccountMenuPos({left, top});
    };
    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    window.addEventListener('resize', updatePosition);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updatePosition);
    };
  }, [accountMenuOpen]);

  const openSubmenuAt = (
    kind: 'language' | 'learn-more',
    triggerEl: HTMLButtonElement | null,
  ): void => {
    setAccountSubmenu(kind);
    if (!triggerEl) return;
    const rect = triggerEl.getBoundingClientRect();
    const estimatedWidth = 204;
    const estimatedHeight = kind === 'language' ? 68 : 104;
    setSubmenuPos({
      left: Math.max(
        8,
        Math.min(rect.right + 4, window.innerWidth - estimatedWidth - 8),
      ),
      top: Math.max(
        36,
        Math.min(rect.top, window.innerHeight - estimatedHeight - 8),
      ),
    });
  };

  const projectTree = buildSidebarProjectTree({
    sessions,
    liveThreads,
    superagentOverview,
    activeSessionId,
    activeLiveThreadId,
    catchupOnly,
    searchQuery,
    language,
  });
  const projectDirectSig = projectTree.projects
    .map(p => `${p.key}:${p.directWorkers.length}:${p.activeWorkerCount}`)
    .join('|');
  useEffect(() => {
    const prevCounts = prevDirectCountByProjectRef.current;
    const nextCounts: Record<string, number> = {};
    const toReveal: string[] = [];
    for (const proj of projectTree.projects) {
      const count = proj.directWorkers.length + proj.activeWorkerCount;
      nextCounts[proj.key] = count;
      const prev = prevCounts[proj.key];
      if (prev !== undefined && count > prev) {
        toReveal.push(`ws:${proj.key}`);
      }
    }
    prevDirectCountByProjectRef.current = nextCounts;
    if (toReveal.length > 0) {
      setExpandedWorkflows(prev => {
        let changed = false;
        const next = {...prev};
        for (const key of toReveal) {
          if (next[key] === false) {
            next[key] = true;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [projectDirectSig]);
  const needsYouCount = superagentOverview?.stats24h.totalNeedsYou ?? 0;

  const profileBadge = activeProfileName
    ? localizeProfileName(activeProfileName, language)
    : 'Gateway';

  type NavEntry = {
    readonly id: SidebarNavView;
    readonly label: string;
    readonly icon: Parameters<typeof CdsIcon>[0]['name'] | 'InboxTray';
    readonly badge?: number;
  };

  const primaryPages: readonly NavEntry[] = [
    {
      id: 'attention',
      label: t(language, '收件箱', 'Inbox'),
      icon: 'InboxTray',
      badge: needsYouCount > 0 ? needsYouCount : undefined,
    },
    {
      id: 'tasks',
      label: t(language, '任务', 'Tasks'),
      icon: 'Check',
    },
    {
      id: 'acceptance',
      label: t(language, '验收', 'Verification'),
      icon: 'CheckCircle',
    },
    {
      id: 'workflows',
      label: t(language, '自动化', 'Loops'),
      icon: 'Play',
    },
  ];

  if (railMode) {
    return (
      <aside
        ref={sidebarRef}
        className="mpw-sidebar-col is-icon-rail"
        id="studio-sidebar"
        aria-label="Sidebar"
        data-testid="v4-sidebar"
        data-sidebar-rail="true"
      >
        <div className="mpw-sidebar cds-rail-shell">
          <div className="cds-rail-top">
            <button
              type="button"
              className="cds-rail-btn cds-rail-brand-btn"
              data-testid="sidebar-brand-header"
              title={t(language, '展开侧栏', 'Expand sidebar')}
              onClick={() => onToggleRail?.()}
            >
              <span className="cds-brand-spark" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="cds-rail-btn"
              data-testid="sidebar-quick-search"
              title={t(language, '搜索', 'Search')}
              onClick={() => onOpenSearch?.()}
            >
              <CdsIcon name="Search" size="small" />
            </button>
            <button
              type="button"
              className="cds-rail-btn"
              data-testid="sidebar-new-chat"
              disabled={busy}
              title={t(language, '新对话', 'New thread')}
              onClick={() => {
                onSelectNav('chat');
                onNewSession();
              }}
            >
              <CdsIcon name="Add" size="small" />
            </button>
          </div>

          <hr className="cds-rail-divider" />

          <div className="cds-rail-nav">
            <button
              type="button"
              className={`cds-rail-btn ${activeNav === 'bots' ? 'is-active' : ''}`}
              data-testid="sidebar-nav-bots"
              disabled={busy}
              title="Agents"
              onClick={() => onSelectNav('bots')}
            >
              <BotAvatar
                avatar="mascot:A1"
                avatarColor="#1f3349"
                avatarOutfit="none"
                name="Agents"
                size={18}
                rounded="circle"
              />
            </button>
            {primaryPages.map(page => (
              <button
                key={page.id}
                type="button"
                className={`cds-rail-btn ${activeNav === page.id ? 'is-active' : ''}`}
                data-testid={`sidebar-nav-${page.id}`}
                title={page.label}
                onClick={() => onSelectNav(page.id)}
              >
                {page.icon === 'InboxTray' ? (
                  <InboxTrayIcon />
                ) : (
                  <CdsIcon name={page.icon} size="small" />
                )}
                {page.badge ? (
                  <span className="cds-rail-dot" aria-hidden="true" />
                ) : null}
              </button>
            ))}
          </div>

          {projectTree.projects.length > 0 ? (
            <>
              <hr className="cds-rail-divider" />
              <div
                className="cds-rail-projects"
                data-testid="sidebar-workspaces-tree"
              >
                {projectTree.projects.map(project => (
                  <button
                    key={project.key}
                    type="button"
                    className={`cds-rail-btn ${project.isActiveProject ? 'is-active' : ''}`}
                    data-testid={`sidebar-workspace-group-${project.folderName}`}
                    title={project.folderPath || project.folderName}
                    onClick={() => {
                      const first = project.sessions[0]?.session.id;
                      if (first) {
                        onSelectNav('chat');
                        onSelectSession(first);
                      }
                      onToggleRail?.();
                    }}
                  >
                    <ProjectBotAvatarStack
                      bots={project.bots}
                      theme={theme}
                      compact
                    />
                  </button>
                ))}
              </div>
            </>
          ) : null}

          <div className="cds-rail-foot" ref={footRef}>
            <button
              type="button"
              className="cds-rail-btn"
              data-testid="sidebar-nav-settings"
              title={t(language, '系统设置', 'Settings')}
              onClick={() => onOpenSettings('general')}
            >
              <CdsIcon name="Settings" size="small" />
            </button>
            <button
              type="button"
              className="cds-rail-btn"
              id="theme-toggle"
              title={
                theme === 'light'
                  ? t(language, '切换深色主题', 'Switch to dark theme')
                  : t(language, '切换浅色主题', 'Switch to light theme')
              }
              onClick={onToggleTheme}
            >
              <CdsIcon
                name={theme === 'light' ? 'MoonStars' : 'Sun'}
                size="small"
              />
            </button>
            <button
              ref={footerBtnRef}
              type="button"
              className="cds-rail-btn"
              id="account-footer"
              aria-label="Local account and provider"
              aria-haspopup="menu"
              aria-expanded={accountMenuOpen}
              title={`zjz65 · ${profileBadge}`}
              onClick={() => {
                onToggleRail?.();
                setAccountMenuOpen(true);
              }}
            >
              <span className="mp-account-mark" aria-hidden="true" />
            </button>
          </div>
        </div>
        {threadCtxMenu && onThreadMenuAction ? (
          <ThreadContextMenu
            thread={threadCtxMenu.thread}
            anchorRect={threadCtxMenu.rect}
            siblingThreads={liveThreads.filter(
              item => item.sessionId === threadCtxMenu.thread.sessionId,
            )}
            language={language}
            onAction={action =>
              onThreadMenuAction(threadCtxMenu.thread, action)
            }
            onClose={() => setThreadCtxMenu(null)}
          />
        ) : null}
      </aside>
    );
  }

  return (
    <aside
      ref={sidebarRef}
      className="mpw-sidebar-col"
      id="studio-sidebar"
      aria-label="Sidebar"
      data-testid="v4-sidebar"
    >
      <div className="mpw-sidebar">
        <div className="cds-sidebar-brand" data-testid="sidebar-brand-header">
          <button
            type="button"
            className="sidebar-search-entry"
            data-testid="sidebar-quick-search"
            onClick={() => onOpenSearch?.()}
          >
            <CdsIcon name="Search" size="small" />
            {t(language, '搜索', 'Search')}
          </button>
          <div className="cds-sidebar-brand-actions">
            <button
              type="button"
              className="cds-brand-icon-btn"
              data-testid="sidebar-new-chat"
              disabled={busy}
              title={t(language, '新建对话', 'New thread')}
              aria-label={t(language, '新对话', 'New')}
              onClick={() => {
                onSelectNav('chat');
                onNewSession();
              }}
            >
              <CdsIcon name="Add" size="small" />
            </button>
          </div>
        </div>

        <div className="cds-sidebar-primary-actions">
          {primaryPages.map(page => (
            <button
              key={page.id}
              type="button"
              className={`cds-side-btn ${activeNav === page.id ? 'is-active' : ''}`}
              data-testid={`sidebar-nav-${page.id}`}
              onClick={() => onSelectNav(page.id)}
            >
              {page.icon === 'InboxTray' ? (
                <InboxTrayIcon />
              ) : (
                <CdsIcon name={page.icon} size="small" />
              )}
              <span>{page.label}</span>
              {page.badge ? (
                <span className="cds-side-btn-badge">{page.badge}</span>
              ) : null}
            </button>
          ))}
        </div>

        <SidebarBotsSection
          theme={theme}
          summary={botSidebarSummary}
          activeBotId={activeNav === 'bots' ? activeBotId : null}
          activeBotGroupId={activeNav === 'bot-group' ? activeBotGroupId : null}
          activeLiveThreadId={activeNav === 'chat' ? activeLiveThreadId : null}
          activeSessionId={activeNav === 'chat' ? activeSessionId : null}
          chiefHomeActive={
            activeNav === 'chat' &&
            activeSessionId === BOT_INBOX_SESSION_ID &&
            !activeLiveThreadId
          }
          collapsed={botsCollapsed}
          hideSleeping={hideSleepingBots}
          language={language}
          onToggleCollapsed={toggleBotsCollapsed}
          onToggleHideSleeping={toggleHideSleepingBots}
          onOpenBot={botId => {
            if (onOpenBot) {
              onOpenBot(botId);
            } else {
              onSelectNav('bots');
            }
          }}
          onOpenBotGroup={groupId => {
            if (onOpenBotGroup) {
              onOpenBotGroup(groupId);
            }
          }}
          onOpenWorker={worker => {
            if (onOpenBotWorker) {
              onOpenBotWorker(worker);
            } else {
              const matched = liveThreads.find(
                th => th.threadId === worker.threadId,
              );
              if (matched && onOpenLiveThread) {
                onOpenLiveThread(matched);
              } else {
                onSelectNav('chat');
                onSelectSession(worker.sessionId);
              }
            }
          }}
          onOpenCreateGroup={() => onOpenCreateBotGroup?.()}
          onOpenBotManager={() => onSelectNav('bots')}
        />

        <div className="mpw-session-list-seat csb-session-seat">
          <div
            className="csb-session-list"
            data-testid="sidebar-workspaces-tree"
          >
            <div className="csb-section-head">
              <div className="csb-section-left">
                <span className="csb-section-title">
                  {t(language, '项目', 'Projects')}
                </span>
                {projectTree.activeWorkerCount > 0 ? (
                  <span className="csb-live-pill">
                    <span
                      className="csb-status-dot"
                      data-tone="running"
                      aria-hidden="true"
                    />
                    {projectTree.activeWorkerCount}
                  </span>
                ) : null}
              </div>
              <div className="csb-section-actions">
                <button
                  type="button"
                  className={`csb-hdr-btn${threadViewMode === 'threads' ? ' is-active' : ''}`}
                  data-testid="sidebar-toggle-view-mode"
                  aria-pressed={threadViewMode === 'threads'}
                  title={
                    threadViewMode === 'projects'
                      ? t(
                          language,
                          '切换平铺列表视图',
                          'Switch to flat list view',
                        )
                      : t(
                          language,
                          '切换按项目分组视图',
                          'Switch to grouped projects view',
                        )
                  }
                  onClick={() => {
                    setViewsExpanded(true);
                    setThreadViewMode(prev =>
                      prev === 'projects' ? 'threads' : 'projects',
                    );
                  }}
                >
                  <CdsIcon
                    name={
                      threadViewMode === 'projects' ? 'ListBullet' : 'Folder'
                    }
                    size="xs"
                  />
                </button>
                <button
                  type="button"
                  className="csb-hdr-btn"
                  title={t(
                    language,
                    '关联本地代码目录',
                    'Open local repository',
                  )}
                  onClick={() => void onOpenFolderPrompt()}
                >
                  <CdsIcon name="FolderPlus" size="xs" />
                </button>
              </div>
            </div>

            {viewsExpanded ? (
              projectTree.projects.length === 0 ? null : (
                <div className="csb-project-list">
                  {(() => {
                    const renderWorkerNode = (
                      node: SidebarWorkerNode,
                      parentSessionId: string,
                      level: number,
                      workspaceName?: string,
                      inFamily = false,
                    ): ReactElement => {
                      const th = node.thread;
                      const isSelected =
                        activeNav === 'chat' &&
                        activeLiveThreadId === th.threadId;
                      const isMenuOpen =
                        threadCtxMenu?.thread.threadId === th.threadId;
                      const displayBot = th.botName
                        ? localizeAgentName(
                            {id: th.botId, displayName: th.botName},
                            language,
                          )
                        : th.modelLabel;
                      const displayTitle = clampMiddleVisualName(
                        localizeThreadTitle(th.title, language, displayBot),
                        inFamily ? 16 : 19,
                        {preserveFork: true},
                      );
                      const branchText = node.branchLabel || '';
                      const timeLabel =
                        node.relativeTimeLabel || node.durationLabel;
                      const harnessBrand = resolveBrandFromModelOrCli(
                        th.modelLabel,
                        th.botId ? botCliById.get(th.botId) : undefined,
                      );
                      const statusMarkTone =
                        node.dotTone === 'running'
                          ? 'running'
                          : node.dotTone === 'attention'
                            ? 'attention'
                            : node.dotTone === 'error'
                              ? 'error'
                              : th.completed && !isSelected && node.statusTag
                                ? 'done'
                                : 'idle';
                      const tooltipParts = [
                        th.title,
                        [
                          workspaceName,
                          displayBot,
                          th.modelLabel,
                          branchText,
                          node.statusTag || timeLabel,
                        ]
                          .filter(Boolean)
                          .join(' · '),
                        th.lastSummary ? th.lastSummary.slice(0, 140) : '',
                      ].filter(Boolean);

                      return (
                        <div
                          key={th.threadId}
                          className={inFamily ? 'csb-family-item' : undefined}
                          data-level={level}
                        >
                          <div
                            className={`csb-card-shell${isSelected ? ' is-active' : ''}${statusMarkTone === 'idle' ? ' is-idle' : ''}${th.completed ? ' is-completed' : ''}`}
                            data-menu-open={isMenuOpen ? 'true' : undefined}
                            draggable
                            onDragStart={event => {
                              event.dataTransfer.setData(
                                'application/x-harnessless-thread',
                                th.threadId,
                              );
                              event.dataTransfer.effectAllowed = 'move';
                            }}
                            onContextMenu={event => {
                              if (!onThreadMenuAction) return;
                              event.preventDefault();
                              setSessionCtxMenu(null);
                              setThreadCtxMenu({
                                thread: th,
                                rect: {
                                  top: event.clientY,
                                  bottom: event.clientY,
                                  left: event.clientX,
                                  right: event.clientX,
                                },
                              });
                            }}
                          >
                            <button
                              type="button"
                              className="csb-card-btn"
                              data-testid={`sidebar-live-thread-${th.threadId}`}
                              data-thread-status={th.status}
                              data-dot-tone={node.dotTone}
                              data-harness-brand={harnessBrand}
                              title={tooltipParts.join('\n')}
                              onClick={() => {
                                if (onOpenLiveThread) {
                                  onOpenLiveThread(th);
                                } else {
                                  if (parentSessionId !== activeSessionId) {
                                    onSelectSession(parentSessionId);
                                  }
                                  onSelectNav('chat');
                                }
                              }}
                            >
                              <span
                                className="csb-harness-icon"
                                aria-hidden="true"
                              >
                                <AgentBrandIcon
                                  kernelId={harnessBrand}
                                  theme={theme}
                                  size={inFamily ? 14 : 15}
                                />
                              </span>
                              <span className="csb-card-title-wrap">
                                <span className="csb-card-title">
                                  {displayTitle}
                                </span>
                                {workspaceName ? (
                                  <span className="csb-card-detail">
                                    · {workspaceName}
                                  </span>
                                ) : null}
                                {th.pullRequest ? (
                                  <ThreadPrIcon
                                    pr={th.pullRequest}
                                    language={language}
                                    size="xs"
                                    onOpen={
                                      onThreadMenuAction
                                        ? () =>
                                            onThreadMenuAction(th, {
                                              type: 'open_pr',
                                            })
                                        : undefined
                                    }
                                  />
                                ) : null}
                              </span>
                            </button>
                            <span className="csb-row-right">
                              {onThreadMenuAction ? (
                                <button
                                  type="button"
                                  className="csb-more-btn"
                                  data-testid={`thread-more-${th.threadId}`}
                                  aria-label={t(
                                    language,
                                    `线程操作：${displayTitle}`,
                                    `Thread options: ${displayTitle}`,
                                  )}
                                  aria-haspopup="menu"
                                  aria-expanded={isMenuOpen}
                                  onClick={event => {
                                    event.stopPropagation();
                                    setSessionCtxMenu(null);
                                    const rect =
                                      event.currentTarget.getBoundingClientRect();
                                    setThreadCtxMenu({
                                      thread: th,
                                      rect: {
                                        top: rect.top,
                                        bottom: rect.bottom,
                                        left: rect.left,
                                        right: rect.right,
                                      },
                                    });
                                  }}
                                >
                                  <MoreDotsIcon />
                                </button>
                              ) : null}
                              {timeLabel ? (
                                <span className="csb-card-tail">
                                  {timeLabel}
                                </span>
                              ) : null}
                              <SidebarStatusMark
                                tone={statusMarkTone}
                                compact={threadViewMode !== 'threads'}
                                language={language}
                              />
                            </span>
                          </div>

                          {node.children.length > 0 ? (
                            <div className="csb-family">
                              {node.children.map(child =>
                                renderWorkerNode(
                                  child,
                                  parentSessionId,
                                  Math.min(level + 1, 5),
                                  workspaceName,
                                  true,
                                ),
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    };

                    const renderSessionNode = (
                      node: SidebarSessionNode,
                      depth: number,
                      projectName: string,
                      showWorkspaceBadge = false,
                      inFamily = false,
                    ): ReactElement => {
                      const s = node.session;
                      const foldKey = node.rowKey;
                      const stageDot = sessionStatusDot(s.stage);
                      const sessionTurn = activeTurnsBySession?.[s.id] ?? null;
                      const dotTone = resolveSessionDotTone(
                        node,
                        stageDot,
                        sessionTurn,
                      );
                      const isSelected =
                        activeNav === 'chat' &&
                        s.id === activeSessionId &&
                        !activeLiveThreadId;
                      const isMenuOpen = sessionCtxMenu?.session.id === s.id;
                      const hasWorkers =
                        !showWorkspaceBadge &&
                        (node.workerNodes.length > 0 ||
                          node.historyNodes.length > 0);
                      const hasForks =
                        !showWorkspaceBadge && node.forkChildren.length > 0;
                      const hasChildren = hasWorkers || hasForks;
                      const currentWorkers = node.workerNodes;
                      const archivedWorkers = node.historyNodes;
                      const hasLiveForceExpandChild =
                        hasForceExpandSidebarWorker(currentWorkers) ||
                        node.forkChildren.some(child =>
                          hasForceExpandSidebarWorker(child.workerNodes),
                        );
                      const childAttention =
                        node.needsYouCount > 0 || node.attentionWorkerCount > 0;
                      const forcedExpanded =
                        Boolean(searchQuery.trim()) || hasLiveForceExpandChild;
                      const defaultExpanded =
                        s.id === activeSessionId || node.activeWorkerCount > 0;
                      const isExpanded = forcedExpanded
                        ? true
                        : (expandedWorkflows[foldKey] ?? defaultExpanded);
                      const showAllWorkers =
                        expandedWorkerLists[foldKey] ?? false;
                      const workerPage = visibleWithOverflow(
                        currentWorkers,
                        showAllWorkers ? currentWorkers.length : 5,
                      );
                      const visibleWorkers = workerPage.visible;
                      const hiddenWorkerCount = workerPage.hiddenCount;
                      const totalChildCount =
                        node.totalWorkerCount + node.forkChildren.length;
                      const isPrimaryMaster =
                        !isForkSessionId(s.id) &&
                        !isProjectSessionId(s.id) &&
                        !node.isOrchestrationInbox;
                      const isForkRow = Boolean(
                        s.forkParentSessionId || isForkSessionId(s.id),
                      );
                      const rawTitle =
                        isPrimaryMaster || isForkRow
                          ? workspaceConversationTitle(s, language)
                          : localizeSessionTitle(node.baseTitle, language);
                      const cleanTitle = isForkRow
                        ? clampMiddleVisualName(rawTitle, inFamily ? 16 : 20, {
                            preserveFork: true,
                          })
                        : cleanSidebarDisplayTitle(rawTitle);
                      const sessionBrand = resolveBrandFromModelOrCli(
                        s.forkSourceThreadId
                          ? liveThreads.find(
                              th => th.threadId === s.forkSourceThreadId,
                            )?.modelLabel
                          : undefined,
                        chiefPrimaryCli,
                      );
                      const childTone = childAttention
                        ? 'attention'
                        : node.activeWorkerCount > 0
                          ? 'running'
                          : 'idle';
                      const toggleChildren = () => {
                        if (forcedExpanded) return;
                        setExpandedWorkflows(prev => ({
                          ...prev,
                          [foldKey]: !isExpanded,
                        }));
                      };

                      return (
                        <div
                          key={foldKey}
                          className={inFamily ? 'csb-family-item' : undefined}
                          data-session-id={s.id}
                          data-fork-parent={s.forkParentSessionId}
                          data-level={depth > 0 ? 3 : 2}
                        >
                          <div
                            className={`csb-card-shell${isSelected ? ' is-active' : ''}${dotTone === 'idle' ? ' is-idle' : ''}`}
                            data-menu-open={isMenuOpen ? 'true' : undefined}
                          >
                            <button
                              type="button"
                              className="csb-card-btn"
                              data-dot-tone={dotTone}
                              data-harness-brand={sessionBrand}
                              onClick={() => {
                                onSelectNav('chat');
                                onSelectSession(s.id);
                              }}
                              title={rawTitle}
                            >
                              <span
                                className={`csb-harness-icon${hasChildren && !forcedExpanded ? ' is-toggleable' : ''}`}
                                aria-hidden="true"
                                onClick={e => {
                                  if (hasChildren && !forcedExpanded) {
                                    e.stopPropagation();
                                    toggleChildren();
                                  }
                                }}
                              >
                                <AgentBrandIcon
                                  kernelId={sessionBrand}
                                  theme={theme}
                                  size={inFamily ? 14 : 15}
                                />
                              </span>
                              <span className="csb-card-title-wrap">
                                <span className="csb-card-title">
                                  {cleanTitle}
                                </span>
                                {isPrimaryMaster &&
                                cleanTitle !==
                                  t(language, '主聊天', 'Master chat') ? (
                                  <span className="csb-master-pill">
                                    {t(language, '主聊', 'Master')}
                                  </span>
                                ) : null}
                                {showWorkspaceBadge && projectName ? (
                                  <span className="csb-card-detail">
                                    · {projectName}
                                  </span>
                                ) : null}
                              </span>
                            </button>

                            <span className="csb-row-right">
                              {hasChildren ? (
                                <button
                                  type="button"
                                  className="csb-inline-fold"
                                  data-child-tone={
                                    !isExpanded ? childTone : undefined
                                  }
                                  aria-expanded={isExpanded}
                                  aria-label={t(
                                    language,
                                    isExpanded
                                      ? `收起 ${totalChildCount} 条线程`
                                      : `展开 ${totalChildCount} 条线程`,
                                    isExpanded
                                      ? `Collapse ${totalChildCount} child threads`
                                      : `Expand ${totalChildCount} child threads`,
                                  )}
                                  title={t(
                                    language,
                                    isExpanded
                                      ? `收起 ${totalChildCount} 条线程`
                                      : `展开 ${totalChildCount} 条线程`,
                                    isExpanded
                                      ? `Hide ${totalChildCount} sub-threads`
                                      : `Show ${totalChildCount} sub-threads`,
                                  )}
                                  onClick={e => {
                                    e.stopPropagation();
                                    toggleChildren();
                                  }}
                                >
                                  <CdsIcon
                                    name={
                                      isExpanded ? 'CaretDown' : 'CaretRight'
                                    }
                                    size="xs"
                                  />
                                  {!isExpanded && totalChildCount > 0 ? (
                                    <span>{totalChildCount}</span>
                                  ) : null}
                                </button>
                              ) : null}

                              <button
                                type="button"
                                className="csb-more-btn"
                                data-testid={`session-more-${s.id}`}
                                aria-label={t(
                                  language,
                                  `对话操作：${cleanTitle}`,
                                  `Session options: ${cleanTitle}`,
                                )}
                                aria-haspopup="menu"
                                aria-expanded={isMenuOpen}
                                onClick={event => {
                                  event.stopPropagation();
                                  setThreadCtxMenu(null);
                                  const rect =
                                    event.currentTarget.getBoundingClientRect();
                                  const top = Math.min(
                                    rect.bottom + 4,
                                    Math.max(12, window.innerHeight - 180),
                                  );
                                  const left = Math.min(
                                    rect.left,
                                    Math.max(12, window.innerWidth - 224),
                                  );
                                  setSessionCtxMenu(prev =>
                                    prev?.session.id === s.id
                                      ? null
                                      : {
                                          session: s,
                                          isOrchestrationInbox:
                                            node.isOrchestrationInbox,
                                          top,
                                          left,
                                        },
                                  );
                                }}
                              >
                                <MoreDotsIcon />
                              </button>

                              {node.relativeTimeLabel ? (
                                <time className="csb-card-tail">
                                  {node.relativeTimeLabel}
                                </time>
                              ) : null}

                              <SidebarStatusMark
                                tone={dotTone}
                                compact={threadViewMode !== 'threads'}
                                language={language}
                              />
                            </span>
                          </div>

                          {isExpanded && hasWorkers ? (
                            <div
                              className="csb-family"
                              data-testid={`sidebar-session-workers-${s.id}`}
                            >
                              {visibleWorkers.map((worker: SidebarWorkerNode) =>
                                renderWorkerNode(
                                  worker,
                                  s.id,
                                  3,
                                  undefined,
                                  true,
                                ),
                              )}
                              {archivedWorkers.length > 0 ? (
                                <details key={s.id}>
                                  <summary className="csb-quiet-link">
                                    {t(language, '历史线程', 'Thread history')}{' '}
                                    ({archivedWorkers.length})
                                  </summary>
                                  <div className="csb-family">
                                    {archivedWorkers.map(worker =>
                                      renderWorkerNode(
                                        worker,
                                        s.id,
                                        3,
                                        undefined,
                                        true,
                                      ),
                                    )}
                                  </div>
                                </details>
                              ) : null}
                              {hiddenWorkerCount > 0 ? (
                                <button
                                  type="button"
                                  className="csb-quiet-link"
                                  onClick={() =>
                                    setExpandedWorkerLists(prev => ({
                                      ...prev,
                                      [foldKey]: true,
                                    }))
                                  }
                                >
                                  {t(
                                    language,
                                    `展开其余 ${hiddenWorkerCount} 条线程`,
                                    `Show ${hiddenWorkerCount} more`,
                                  )}
                                </button>
                              ) : showAllWorkers &&
                                currentWorkers.length > 5 ? (
                                <button
                                  type="button"
                                  className="csb-quiet-link"
                                  onClick={() =>
                                    setExpandedWorkerLists(prev => ({
                                      ...prev,
                                      [foldKey]: false,
                                    }))
                                  }
                                >
                                  {t(language, '收起', 'Show fewer')}
                                </button>
                              ) : null}
                            </div>
                          ) : null}

                          {isExpanded && hasForks ? (
                            <div
                              className="csb-family"
                              data-testid={`sidebar-fork-children-${s.id}`}
                            >
                              {node.forkChildren.map(child =>
                                renderSessionNode(
                                  child,
                                  Math.min(depth + 1, 4),
                                  projectName,
                                  false,
                                  true,
                                ),
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    };

                    if (threadViewMode === 'threads') {
                      type FlatEntry =
                        | {
                            readonly kind: 'worker';
                            readonly group: 'attention' | 'active' | 'recent';
                            readonly projectName: string;
                            readonly parentSessionId: string;
                            readonly node: SidebarWorkerNode;
                          }
                        | {
                            readonly kind: 'session';
                            readonly group: 'attention' | 'active' | 'recent';
                            readonly projectName: string;
                            readonly node: SidebarSessionNode;
                          };
                      const flatItems: FlatEntry[] = [];
                      const historical: {
                        worker: SidebarWorkerNode;
                        sessionId: string;
                        projectName: string;
                      }[] = [];
                      const collectFlat = (
                        projectName: string,
                        sn: SidebarSessionNode,
                      ): void => {
                        for (const worker of sn.historyNodes)
                          historical.push({
                            worker,
                            sessionId: sn.session.id,
                            projectName,
                          });
                        for (const w of sn.workerNodes) {
                          flatItems.push({
                            kind: 'worker',
                            group: w.isNeedsAttention
                              ? 'attention'
                              : w.isSpinning || w.isActive
                                ? 'active'
                                : 'recent',
                            projectName,
                            parentSessionId: sn.session.id,
                            node: w,
                          });
                        }
                        flatItems.push({
                          kind: 'session',
                          group:
                            sn.needsYouCount > 0 || sn.attentionWorkerCount > 0
                              ? 'attention'
                              : sn.activeWorkerCount > 0
                                ? 'active'
                                : 'recent',
                          projectName,
                          node: sn,
                        });
                        for (const f of sn.forkChildren) {
                          collectFlat(projectName, f);
                        }
                      };
                      for (const proj of projectTree.projects) {
                        for (const w of proj.directWorkers) {
                          flatItems.push({
                            kind: 'worker',
                            group: w.isNeedsAttention
                              ? 'attention'
                              : w.isSpinning || w.isActive
                                ? 'active'
                                : 'recent',
                            projectName: proj.folderName,
                            parentSessionId: w.thread.sessionId,
                            node: w,
                          });
                        }
                        for (const sn of proj.sessions) {
                          collectFlat(proj.folderName, sn);
                        }
                      }
                      const sections: readonly {
                        readonly id: 'attention' | 'active' | 'recent';
                        readonly title: string;
                      }[] = [
                        {
                          id: 'attention',
                          title: t(language, '待处理', 'NEEDS ATTENTION'),
                        },
                        {
                          id: 'active',
                          title: t(language, '进行中', 'ACTIVE'),
                        },
                        {
                          id: 'recent',
                          title: t(language, '最近', 'RECENT'),
                        },
                      ];
                      return (
                        <div
                          className="csb-flat-list"
                          data-testid="sidebar-flat-threads"
                        >
                          {sections.map(sec => {
                            const items = flatItems.filter(
                              it => it.group === sec.id,
                            );
                            if (items.length === 0) return null;
                            return (
                              <div key={sec.id} className="csb-flat-group">
                                <div className="csb-flat-head">
                                  <span>{sec.title}</span>
                                  <small>{items.length}</small>
                                </div>
                                {items.map(it =>
                                  it.kind === 'worker'
                                    ? renderWorkerNode(
                                        it.node,
                                        it.parentSessionId,
                                        2,
                                        it.projectName,
                                      )
                                    : renderSessionNode(
                                        it.node,
                                        0,
                                        it.projectName,
                                        true,
                                      ),
                                )}
                              </div>
                            );
                          })}
                          {historical.length > 0 ? (
                            <details>
                              <summary className="csb-quiet-link">
                                {t(language, '历史线程', 'Thread history')} (
                                {historical.length})
                              </summary>
                              {historical.map(
                                ({worker, sessionId, projectName}) =>
                                  renderWorkerNode(
                                    worker,
                                    sessionId,
                                    2,
                                    projectName,
                                  ),
                              )}
                            </details>
                          ) : null}
                        </div>
                      );
                    }

                    return projectTree.projects.map(project => {
                      const hasActionableDirectWorker =
                        project.directWorkers.some(
                          w =>
                            w.isActive ||
                            w.isNeedsAttention ||
                            w.dotTone === 'error',
                        );
                      const folderExpanded =
                        expandedWorkflows[`ws:${project.key}`] ??
                        (project.isActiveProject ||
                          project.activeWorkerCount > 0 ||
                          hasActionableDirectWorker ||
                          Boolean(searchQuery.trim()));

                      return (
                        <div
                          key={project.key}
                          className={`csb-project-group${project.isActiveProject ? ' is-active-project' : ''}`}
                          data-testid={`sidebar-workspace-group-${project.folderName}`}
                          data-level="1"
                        >
                          <div className="csb-project-head">
                            <button
                              type="button"
                              className="csb-project-toggle"
                              aria-expanded={folderExpanded}
                              title={project.folderPath || project.folderName}
                              onClick={() =>
                                setExpandedWorkflows(prev => ({
                                  ...prev,
                                  [`ws:${project.key}`]: !folderExpanded,
                                }))
                              }
                            >
                              <span
                                className="csb-fold-chevron"
                                data-open={folderExpanded ? 'true' : undefined}
                              >
                                <CdsIcon name="CaretDown" size="xs" />
                              </span>
                              <span
                                className="csb-project-dot-slot"
                                aria-hidden="true"
                              >
                                <span
                                  className="csb-project-dot"
                                  style={{
                                    background: resolveProjectDotColor(
                                      project.folderName,
                                    ),
                                  }}
                                />
                              </span>
                              <span className="csb-project-name">
                                {project.folderName}
                              </span>
                            </button>

                            <div className="csb-project-actions">
                              {project.repoIds[0] &&
                                !project.isCrossRepoBucket && (
                                  <button
                                    type="button"
                                    className="csb-hdr-btn"
                                    data-testid="sidebar-manage-project"
                                    aria-label={t(
                                      language,
                                      '管理项目',
                                      'Manage project',
                                    )}
                                    title={t(
                                      language,
                                      '管理项目',
                                      'Manage project',
                                    )}
                                    onClick={() =>
                                      onManageItem({
                                        kind: 'project',
                                        id: project.repoIds[0]!,
                                        name: project.folderName,
                                      })
                                    }
                                  >
                                    <MoreDotsIcon />
                                  </button>
                                )}
                              {project.isActiveProject ? (
                                <button
                                  type="button"
                                  className="csb-hdr-btn"
                                  data-testid="sidebar-active-project-docs"
                                  title={t(
                                    language,
                                    `${project.folderName} 项目文档`,
                                    `${project.folderName} project docs`,
                                  )}
                                  onClick={() => {
                                    if (onOpenProjectDocs) {
                                      onOpenProjectDocs();
                                    } else {
                                      onSelectNav('notes');
                                    }
                                  }}
                                >
                                  <CdsIcon name="BookText" size="xs" />
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="csb-hdr-btn"
                                title={t(
                                  language,
                                  `在 ${project.folderName} 新建对话`,
                                  `New thread in ${project.folderName}`,
                                )}
                                onClick={() => {
                                  onSelectNav('chat');
                                  const repoId = project.repoIds[0];
                                  if (repoId && !project.isCrossRepoBucket)
                                    onNewProjectConversation(repoId);
                                  else onNewSession();
                                }}
                              >
                                <CdsIcon name="Add" size="xs" />
                              </button>
                            </div>
                          </div>

                          {folderExpanded ? (
                            <div
                              className="csb-project-body"
                              data-testid={`sidebar-project-body-${project.folderName}`}
                            >
                              {project.sessions.map(sessionNode =>
                                renderSessionNode(
                                  sessionNode,
                                  0,
                                  project.folderName,
                                ),
                              )}
                              {project.directWorkers.map(worker =>
                                renderWorkerNode(
                                  worker,
                                  worker.thread.sessionId,
                                  1,
                                  undefined,
                                  false,
                                ),
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    });
                  })()}
                </div>
              )
            ) : null}
          </div>
        </div>

        <div className="mpw-foot" ref={footRef}>
          <button
            ref={footerBtnRef}
            type="button"
            className="mp-account-footer"
            id="account-footer"
            aria-label="Local account and provider"
            aria-haspopup="menu"
            aria-expanded={accountMenuOpen}
            title={`zjz65 · ${profileBadge}`}
            onClick={() => {
              setAccountMenuOpen(prev => {
                if (prev) {
                  setAccountSubmenu(null);
                  return false;
                }
                return true;
              });
            }}
          >
            <span className="mp-account-mark" aria-hidden="true" />
            <span className="mp-account-name">
              <strong>zjz65</strong>
            </span>
          </button>

          <div
            ref={accountMenuRef}
            className="mp-account-menu"
            id="account-menu"
            hidden={!accountMenuOpen}
            role="menu"
            aria-label="Harnessless account menu"
            style={{left: accountMenuPos.left, top: accountMenuPos.top}}
          >
            <p className="mp-account-menu-header">zjz65 · {profileBadge}</p>
            <button
              type="button"
              role="menuitem"
              data-account-command="settings"
              onPointerEnter={() => setAccountSubmenu(null)}
              onClick={() => {
                setAccountMenuOpen(false);
                setAccountSubmenu(null);
                onOpenSettings('general');
              }}
            >
              <CdsIcon name="Settings" size="small" />
              <span>{t(language, '设置', 'Settings')}</span>
              <kbd>Ctrl+,</kbd>
            </button>
            <button
              type="button"
              role="menuitem"
              data-account-command="bots"
              onPointerEnter={() => setAccountSubmenu(null)}
              onClick={() => {
                setAccountMenuOpen(false);
                setAccountSubmenu(null);
                onSelectNav('bots');
              }}
            >
              <CdsIcon name="Sparkle" size="small" />
              <span>{t(language, 'Bot 配置与人设', 'Bot configuration')}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              data-account-command="apps"
              onPointerEnter={() => setAccountSubmenu(null)}
              onClick={() => {
                setAccountMenuOpen(false);
                setAccountSubmenu(null);
                onSelectNav('apps');
              }}
            >
              <CdsIcon name="CommandLinePrompt" size="small" />
              <span>{t(language, '应用与 MCP 市场', 'App Library')}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              data-account-command="themes"
              onPointerEnter={() => setAccountSubmenu(null)}
              onClick={() => {
                setAccountMenuOpen(false);
                setAccountSubmenu(null);
                onOpenThemes?.();
              }}
            >
              <CdsIcon name="Sun" size="small" />
              <span>{t(language, '主题与密度', 'Themes')}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              data-account-command="usage"
              onPointerEnter={() => setAccountSubmenu(null)}
              onClick={() => {
                setAccountMenuOpen(false);
                setAccountSubmenu(null);
                onSelectNav('dashboard');
              }}
            >
              <CdsIcon name="UsageGaugeMiddle" size="small" />
              <span>{t(language, '全局总览', 'Overview')}</span>
            </button>
            <button
              ref={languageRowRef}
              type="button"
              role="menuitem"
              data-account-command="language"
              aria-haspopup="menu"
              aria-expanded={accountSubmenu === 'language'}
              onPointerEnter={() =>
                openSubmenuAt('language', languageRowRef.current)
              }
              onClick={() => openSubmenuAt('language', languageRowRef.current)}
            >
              <CdsIcon name="Globe" size="small" />
              <span>{t(language, '语言 / Language', 'Language')}</span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>
            <button
              type="button"
              role="menuitem"
              data-account-command="models"
              onPointerEnter={() => setAccountSubmenu(null)}
              onClick={() => {
                setAccountMenuOpen(false);
                setAccountSubmenu(null);
                onOpenSettings('models');
              }}
            >
              <CdsIcon name="Wrench" size="small" />
              <span>
                {t(language, '模型与推理配置', 'Inference configuration')}
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              data-account-command="help"
              onPointerEnter={() => setAccountSubmenu(null)}
              onClick={() => {
                setAccountMenuOpen(false);
                setAccountSubmenu(null);
                onOpenInfoDialog('help');
              }}
            >
              <CdsIcon name="Help" size="small" />
              <span>{t(language, '流程指引与帮助', 'Get help')}</span>
            </button>
            <hr />
            <button
              type="button"
              role="menuitem"
              data-account-command="changelog"
              onPointerEnter={() => setAccountSubmenu(null)}
              onClick={() => {
                setAccountMenuOpen(false);
                setAccountSubmenu(null);
                onOpenInfoDialog('changelog');
              }}
            >
              <CdsIcon name="Scroll" size="small" />
              <span>{t(language, '更新日志', 'View changelog')}</span>
            </button>
            <button
              ref={learnMoreRowRef}
              type="button"
              role="menuitem"
              data-account-command="learn-more"
              aria-haspopup="menu"
              aria-expanded={accountSubmenu === 'learn-more'}
              onPointerEnter={() =>
                openSubmenuAt('learn-more', learnMoreRowRef.current)
              }
              onClick={() =>
                openSubmenuAt('learn-more', learnMoreRowRef.current)
              }
            >
              <CdsIcon name="Info" size="small" />
              <span>{t(language, '了解更多', 'Learn more')}</span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>

            <div
              className="mp-compact-menu mp-account-submenu"
              id="account-submenu"
              hidden={!accountMenuOpen || !accountSubmenu}
              role="menu"
              style={{left: submenuPos.left, top: submenuPos.top}}
            >
              {accountSubmenu === 'language' ? (
                <>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={language === 'en'}
                    className="mp-compact-menu-row"
                    onClick={() => {
                      onChangeLanguage('en');
                      setAccountSubmenu(null);
                      setAccountMenuOpen(false);
                    }}
                  >
                    <span className="mp-compact-menu-label">English</span>
                    {language === 'en' ? <kbd>✓</kbd> : null}
                  </button>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={language === 'zh-CN'}
                    className="mp-compact-menu-row"
                    onClick={() => {
                      onChangeLanguage('zh-CN');
                      setAccountSubmenu(null);
                      setAccountMenuOpen(false);
                    }}
                  >
                    <span className="mp-compact-menu-label">中文</span>
                    {language === 'zh-CN' ? <kbd>✓</kbd> : null}
                  </button>
                </>
              ) : accountSubmenu === 'learn-more' ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="mp-compact-menu-row"
                    onClick={() => {
                      setAccountSubmenu(null);
                      setAccountMenuOpen(false);
                      onOpenInfoDialog('shortcuts');
                    }}
                  >
                    <span className="mp-compact-menu-label">
                      {t(language, '快捷键说明', 'Keyboard shortcuts')}
                    </span>
                    <kbd>Ctrl+/</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="mp-compact-menu-row"
                    onClick={() => {
                      setAccountSubmenu(null);
                      setAccountMenuOpen(false);
                      onOpenInfoDialog('about');
                    }}
                  >
                    <span className="mp-compact-menu-label">
                      {t(language, '关于 Harnessless', 'About Harnessless')}
                    </span>
                  </button>
                </>
              ) : null}
            </div>
          </div>

          <div className="cds-foot-icon-actions">
            <button
              type="button"
              className="mp-theme-toggle"
              data-testid="sidebar-nav-settings"
              aria-label={t(language, '系统设置', 'Settings')}
              title={t(language, '系统设置', 'Settings')}
              onClick={() => onOpenSettings('general')}
            >
              <CdsIcon name="Settings" size="small" />
            </button>
            <button
              type="button"
              className="mp-theme-toggle"
              id="theme-toggle"
              aria-label={
                theme === 'light'
                  ? 'Switch to dark theme'
                  : 'Switch to light theme'
              }
              title={
                theme === 'light'
                  ? t(language, '切换深色主题', 'Switch to dark theme')
                  : t(language, '切换浅色主题', 'Switch to light theme')
              }
              onClick={onToggleTheme}
            >
              <CdsIcon
                name={theme === 'light' ? 'MoonStars' : 'Sun'}
                size="small"
              />
            </button>
          </div>
        </div>
      </div>
      {threadCtxMenu && onThreadMenuAction ? (
        <ThreadContextMenu
          thread={threadCtxMenu.thread}
          anchorRect={threadCtxMenu.rect}
          siblingThreads={liveThreads.filter(
            item => item.sessionId === threadCtxMenu.thread.sessionId,
          )}
          language={language}
          onAction={action => onThreadMenuAction(threadCtxMenu.thread, action)}
          onClose={() => setThreadCtxMenu(null)}
        />
      ) : null}
      {sessionCtxMenu ? (
        <div
          ref={sessionMenuRef}
          className="csb-session-menu"
          data-testid="session-context-menu"
          role="menu"
          style={{top: sessionCtxMenu.top, left: sessionCtxMenu.left}}
          onClick={e => e.stopPropagation()}
        >
          {!sessionCtxMenu.isOrchestrationInbox ? (
            <button
              type="button"
              className="csb-session-menu-item"
              role="menuitem"
              onClick={() => {
                const target = sessionCtxMenu.session;
                setSessionCtxMenu(null);
                onManageItem({
                  kind: 'conversation',
                  id: target.id,
                  name: target.title,
                });
              }}
            >
              <span>{t(language, '重命名 / 管理对话', 'Rename / Manage')}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="csb-session-menu-item"
            role="menuitem"
            onClick={() => {
              const {session, isOrchestrationInbox} = sessionCtxMenu;
              setSessionCtxMenu(null);
              onSelectNav('chat');
              if (session.repoId && !isOrchestrationInbox)
                onNewProjectConversation(session.repoId);
              else onNewSession();
            }}
          >
            <span>{t(language, '新建对话', 'New thread')}</span>
          </button>
          <div className="csb-session-menu-sep" />
          <button
            type="button"
            className="csb-session-menu-item"
            role="menuitem"
            onClick={() => {
              const id = sessionCtxMenu.session.id;
              setSessionCtxMenu(null);
              void navigator.clipboard?.writeText(id);
            }}
          >
            <span>{t(language, '复制会话 ID', 'Copy session ID')}</span>
          </button>
          {sessionCtxMenu.session.workspacePath ? (
            <button
              type="button"
              className="csb-session-menu-item"
              role="menuitem"
              onClick={() => {
                const folder = sessionCtxMenu.session.workspacePath;
                setSessionCtxMenu(null);
                if (folder) void navigator.clipboard?.writeText(folder);
              }}
            >
              <span>
                {t(language, '复制工作区路径', 'Copy workspace path')}
              </span>
            </button>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}

export type {KernelId};
