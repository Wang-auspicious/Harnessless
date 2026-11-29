import {useEffect, useRef, useState, type ReactElement} from 'react';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../src/engines/local-cli-discovery.ts';
import type {SwarmThreadRecord} from '../../../../src/shared/swarm-types.ts';
import type {SuperAgentOverviewPayload} from '../../../../src/shared/twin-checkpoint-types.ts';
import type {
  AgentPersonaRecord,
  CollabChannelRecord,
  HostedAppCard,
  KernelId,
  MasterSession,
  NativeKernelCard,
  SessionMode,
} from '../../api/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {BOT_INBOX_SESSION_ID} from '../../../../src/shared/bot-chat.ts';
import type {SettingsPageId} from './SettingsModal.tsx';
import {
  localizeProfileName,
  localizeSessionTitle,
  t,
  type StudioLang,
} from './studioLocale.ts';
import {sessionStatusDot} from './v4-labels.ts';

export type SidebarNavView =
  | 'chat'
  | 'dashboard'
  | 'twin'
  | 'attention'
  | 'messages'
  | 'meetings'
  | 'tasks'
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
  readonly swarmThreads?: readonly SwarmThreadRecord[];
  readonly activeSwarmThreadId?: string | null;
  readonly onOpenSwarmThread?: (rootPostId: string) => void;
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
  readonly onSelectSession: (sessionId: string) => void;
  readonly onNewSession: () => void;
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
  readonly onSwitchToLegacy: () => void;
  readonly busy: boolean;
  readonly superagentOverview?: SuperAgentOverviewPayload | null;
  readonly onOpenSearch?: () => void;
  readonly onSeedParallel?: () => Promise<void>;
}

function mapSessionStatus(
  dot: 'active' | 'done' | 'awaiting' | 'failed',
): 'running' | 'ready' | 'awaiting' | 'error' {
  if (dot === 'active') return 'running';
  if (dot === 'awaiting') return 'awaiting';
  if (dot === 'failed') return 'error';
  return 'ready';
}

export function StudioSidebar({
  activeNav,
  onSelectNav,
  swarmThreads = [],
  onOpenSwarmThread,
  sessions,
  activeSessionId,
  onSelectSession,
  onNewSession,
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
  onSwitchToLegacy,
  busy,
  superagentOverview,
  onOpenSearch,
  onSeedParallel,
}: StudioSidebarProps): ReactElement {
  const [viewsExpanded, setViewsExpanded] = useState(true);
  const [spaceExpanded, setSpaceExpanded] = useState(true);
  const [engExpanded, setEngExpanded] = useState(true);
  const [expandedWorkflows, setExpandedWorkflows] = useState<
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
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setAccountMenuOpen(false);
        setAccountSubmenu(null);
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

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const visibleSessions = sessions.filter(s => {
    if (s.id === BOT_INBOX_SESSION_ID) return false;
    if (catchupOnly && s.stage !== 'spec' && s.stage !== 'review') {
      return false;
    }
    if (!normalizedQuery) return true;
    return (
      s.title.toLowerCase().includes(normalizedQuery) ||
      s.workspacePath.toLowerCase().includes(normalizedQuery)
    );
  });

  const wfSummaryById = new Map(
    (superagentOverview?.workflows ?? []).map(wf => [wf.sessionId, wf]),
  );
  const needsYouCount = superagentOverview?.stats24h.totalNeedsYou ?? 0;

  const profileBadge = activeProfileName
    ? localizeProfileName(activeProfileName, language)
    : 'Gateway';

  type NavEntry = {
    readonly id: SidebarNavView;
    readonly label: string;
    readonly icon: Parameters<typeof CdsIcon>[0]['name'];
    readonly badge?: number;
  };

  const primaryPages: readonly NavEntry[] = [
    {
      id: 'dashboard',
      label: t(language, '工程驾驶舱', 'Dashboard'),
      icon: 'Chart',
    },
    {
      id: 'twin',
      label: t(language, '双生检查点图', 'Twin Graph'),
      icon: 'Tasks',
    },
    {
      id: 'attention',
      label: t(language, '研发收件箱', 'Inbox'),
      icon: 'Mailbox',
      badge: needsYouCount > 0 ? needsYouCount : undefined,
    },
    {
      id: 'messages',
      label: t(language, '跨实体消息', 'Messages'),
      icon: 'Chat',
    },
  ];

  const yourSpacePages: readonly NavEntry[] = [
    {
      id: 'meetings',
      label: t(language, '多 Agent 会议', 'Meetings'),
      icon: 'Users',
    },
    {
      id: 'tasks',
      label: t(language, '工程任务', 'Tasks'),
      icon: 'Check',
    },
    {
      id: 'notes',
      label: t(language, '笔记与 ADR', 'Notes'),
      icon: 'Document',
    },
    {
      id: 'whiteboards',
      label: t(language, '工程白板', 'Whiteboards'),
      icon: 'Edit',
    },
  ];

  const engineeringPages: readonly NavEntry[] = [
    {
      id: 'documents',
      label: t(language, '规格文档库', 'Documents'),
      icon: 'FolderOpen',
    },
    {
      id: 'workflows',
      label: t(language, '自动化工作流', 'Workflows'),
      icon: 'Play',
    },
    {
      id: 'memory',
      label: t(language, '厂商记忆库', 'Memory'),
      icon: 'Scroll',
    },
  ];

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
          <div className="cds-sidebar-brand-left">
            <span className="cds-brand-spark" aria-hidden="true">
              <CdsIcon name="Sparkle" size="xs" />
            </span>
            <div>
              <div className="cds-brand-title">Harnessless</div>
              <span className="cds-brand-sub">
                {t(language, '超级软件工厂', 'Super-Agent SDLC')}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="mpw-workspace-action"
            title={t(language, '设置与模型', 'Settings & Models')}
            onClick={() => onOpenSettings('models')}
          >
            <CdsIcon name="Settings" size="small" />
          </button>
        </div>

        {/* Minimal Primary Controls: New + Command Palette + Needs-You (quiet when 0) */}
        <div className="cds-sidebar-primary-actions">
          <button
            type="button"
            className={`cds-side-btn ${activeNav === 'chat' && !activeSessionId ? 'is-active' : ''}`}
            disabled={busy}
            onClick={() => {
              onSelectNav('chat');
              onNewSession();
            }}
          >
            <CdsIcon name="Add" size="small" />
            <span>{t(language, '新建研发流程', 'New workflow')}</span>
          </button>

          <button
            type="button"
            className={`cds-side-btn ${activeNav === 'chat' && activeSessionId === BOT_INBOX_SESSION_ID ? 'is-active' : ''}`}
            onClick={() => onSelectSession(BOT_INBOX_SESSION_ID)}
          >
            <CdsIcon name="Sparkle" size="small" />
            <span>{t(language, '工程 Bot', 'Engineering Bot')}</span>
          </button>

          <button
            type="button"
            className="cds-side-btn"
            data-testid="sidebar-quick-search"
            onClick={() => onOpenSearch?.()}
          >
            <CdsIcon name="Search" size="small" />
            <span>{t(language, '全局直达', 'Search & jump')}</span>
            <span className="cds-side-btn-badge">⌘K</span>
          </button>

          {needsYouCount > 0 ? (
            <button
              type="button"
              className={`cds-side-btn is-attention ${activeNav === 'attention' ? 'is-active' : ''}`}
              data-testid="sidebar-needs-you-btn"
              onClick={() => onSelectNav('attention')}
            >
              <span className="cds-attention-dot" aria-hidden="true" />
              <span>{t(language, '需要你拍板', 'Needs you')}</span>
              <span className="cds-side-btn-badge">{needsYouCount}</span>
            </button>
          ) : null}
        </div>

        {/* Scrollable Hero: Parallel Workflows & Compact Workspace Views */}
        <div
          className="mpw-session-list-seat"
          style={{flex: '1 1 auto', overflowY: 'auto'}}
        >
          <div className="cds-side-section">
            <div className="cds-side-section-head">
              <span className="cds-side-section-label">
                {t(
                  language,
                  `并行研发流程 (${visibleSessions.length})`,
                  `Parallel Workflows (${visibleSessions.length})`,
                )}
              </span>
              <button
                type="button"
                className="mpw-workspace-action"
                title={t(language, '关联本地代码目录', 'Open local repository')}
                onClick={() => void onOpenFolderPrompt()}
              >
                <CdsIcon name="FolderPlus" size="xs" />
              </button>
            </div>

            {visibleSessions.length === 0 ? (
              <div
                style={{
                  padding: '8px 10px',
                  fontSize: 12,
                  color: 'var(--cds-ink-muted)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <span>
                  {t(
                    language,
                    '暂无活跃流程，可直接和主 Agent 对话启动。',
                    'No active workflows yet. Start directly in Master chat.',
                  )}
                </span>
                {onSeedParallel ? (
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    disabled={busy}
                    onClick={() => void onSeedParallel()}
                  >
                    {t(language, '加载 3 条并行示例', 'Load 3 parallel demos')}
                  </button>
                ) : null}
              </div>
            ) : (
              <div>
                {visibleSessions.slice(0, 8).map(s => {
                  const dot = sessionStatusDot(s.stage);
                  const status = mapSessionStatus(dot);
                  const isSelected =
                    activeNav === 'chat' && s.id === activeSessionId;
                  const summary = wfSummaryById.get(s.id);
                  const subThreads =
                    summary?.threads ??
                    (s.id === activeSessionId
                      ? swarmThreads.map(th => ({
                          threadId: th.threadId,
                          rootPostId: th.rootPostId,
                          title: th.title,
                          status: th.status,
                          colorToken: th.colorToken,
                          activeAgentId: th.activeAgentId,
                          summary: th.summary,
                        }))
                      : []);
                  const isExpanded =
                    expandedWorkflows[s.id] ?? s.id === activeSessionId;
                  const wfNeeds = summary?.needsYouCount ?? 0;

                  return (
                    <div key={s.id} className="cds-wf-item">
                      <button
                        type="button"
                        className={`cds-wf-row ${isSelected ? 'is-active' : ''}`}
                        data-status={status}
                        onClick={() => {
                          onSelectNav('chat');
                          onSelectSession(s.id);
                          setExpandedWorkflows(prev => ({
                            ...prev,
                            [s.id]: !isExpanded,
                          }));
                        }}
                        title={localizeSessionTitle(s.title, language)}
                      >
                        <span
                          className={
                            wfNeeds > 0 ? 'cds-attention-dot' : 'status-dot'
                          }
                          data-status={status}
                          aria-hidden="true"
                        />
                        <span className="cds-wf-title">
                          {localizeSessionTitle(s.title, language)}
                        </span>
                        <span className="cds-wf-meta">
                          {summary?.source === 'demo'
                            ? t(language, '演示 · ', 'Demo · ')
                            : ''}
                          {summary
                            ? summary.totalCheckpoints > 0
                              ? `${summary.passedCheckpoints}/${summary.totalCheckpoints}`
                              : t(language, '待拆解', 'No plan')
                            : null}
                        </span>
                      </button>

                      {isExpanded && subThreads.length > 0 ? (
                        <div className="cds-wf-subthreads">
                          {subThreads.map(th => (
                            <button
                              key={th.threadId}
                              type="button"
                              className="cds-wf-subrow"
                              data-testid={`sidebar-swarm-thread-${th.threadId}`}
                              onClick={() => {
                                if (s.id !== activeSessionId) {
                                  onSelectSession(s.id);
                                }
                                onSelectNav('chat');
                                onOpenSwarmThread?.(th.rootPostId);
                              }}
                            >
                              <span
                                className={`sl-morandi-dot is-${th.colorToken}`}
                                aria-hidden="true"
                              />
                              <span className="cds-wf-subrow-title">
                                {th.title}
                              </span>
                              {th.status === 'awaiting_human' ? (
                                <span className="cds-wf-subrow-tag">
                                  {t(language, '待决', 'Gate')}
                                </span>
                              ) : null}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}

                {visibleSessions.length < 3 && onSeedParallel ? (
                  <button
                    type="button"
                    className="cds-side-btn"
                    style={{marginTop: 4, fontSize: 12}}
                    data-testid="sidebar-seed-parallel-btn"
                    disabled={busy}
                    onClick={() => void onSeedParallel()}
                  >
                    <CdsIcon name="Add" size="xs" />
                    <span>
                      {t(
                        language,
                        '演练 3 条并行研发流程',
                        'Demo 3 parallel workflows',
                      )}
                    </span>
                  </button>
                ) : null}
              </div>
            )}
          </div>

          {/* Accordee-Structured SE Workspace Navigation */}
          <div className="cds-side-section">
            <div className="cds-side-section-head">
              <button
                type="button"
                className="cds-side-section-label"
                onClick={() => setViewsExpanded(prev => !prev)}
              >
                <CdsIcon
                  name={viewsExpanded ? 'CaretDown' : 'CaretRight'}
                  size="xs"
                />
                <span>{t(language, '核心工作台', 'Workspace')}</span>
              </button>
            </div>
            {viewsExpanded ? (
              <div style={{display: 'flex', flexDirection: 'column', gap: 2}}>
                {primaryPages.map(page => (
                  <button
                    key={page.id}
                    type="button"
                    className={`cds-side-btn ${activeNav === page.id ? 'is-active' : ''}`}
                    data-testid={`sidebar-nav-${page.id}`}
                    onClick={() => onSelectNav(page.id)}
                  >
                    <CdsIcon name={page.icon} size="small" />
                    <span>{page.label}</span>
                    {page.badge ? (
                      <span className="cds-side-btn-badge">{page.badge}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="cds-side-section">
            <div className="cds-side-section-head">
              <button
                type="button"
                className="cds-side-section-label"
                onClick={() => setSpaceExpanded(prev => !prev)}
              >
                <CdsIcon
                  name={spaceExpanded ? 'CaretDown' : 'CaretRight'}
                  size="xs"
                />
                <span>{t(language, '协同空间', 'Your Space')}</span>
              </button>
            </div>
            {spaceExpanded ? (
              <div style={{display: 'flex', flexDirection: 'column', gap: 2}}>
                {yourSpacePages.map(page => (
                  <button
                    key={page.id}
                    type="button"
                    className={`cds-side-btn ${activeNav === page.id ? 'is-active' : ''}`}
                    data-testid={`sidebar-nav-${page.id}`}
                    onClick={() => onSelectNav(page.id)}
                  >
                    <CdsIcon name={page.icon} size="small" />
                    <span>{page.label}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="cds-side-section">
            <div className="cds-side-section-head">
              <button
                type="button"
                className="cds-side-section-label"
                onClick={() => setEngExpanded(prev => !prev)}
              >
                <CdsIcon
                  name={engExpanded ? 'CaretDown' : 'CaretRight'}
                  size="xs"
                />
                <span>{t(language, '工程资产与规则', 'Engineering')}</span>
              </button>
            </div>
            {engExpanded ? (
              <div style={{display: 'flex', flexDirection: 'column', gap: 2}}>
                {engineeringPages.map(page => (
                  <button
                    key={page.id}
                    type="button"
                    className={`cds-side-btn ${activeNav === page.id ? 'is-active' : ''}`}
                    data-testid={`sidebar-nav-${page.id}`}
                    onClick={() => onSelectNav(page.id)}
                  >
                    <CdsIcon name={page.icon} size="small" />
                    <span>{page.label}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {/* Bottom Config & Extension Rail (Accordee style: App Library / Themes / Settings) */}
          <div
            className="cds-side-section"
            style={{
              borderTop: '1px solid var(--cds-hairline)',
              paddingTop: 8,
              marginTop: 6,
            }}
          >
            <div style={{display: 'flex', flexDirection: 'column', gap: 2}}>
              <button
                type="button"
                className={`cds-side-btn ${activeNav === 'apps' ? 'is-active' : ''}`}
                data-testid="sidebar-nav-apps"
                onClick={() => onSelectNav('apps')}
              >
                <CdsIcon name="CommandLinePrompt" size="small" />
                <span>{t(language, '应用与 MCP 市场', 'App Library')}</span>
              </button>
              <button
                type="button"
                className="cds-side-btn"
                data-testid="sidebar-nav-themes"
                onClick={() => onOpenThemes?.()}
              >
                <CdsIcon name="Sparkle" size="small" />
                <span>{t(language, '主题与密度', 'Themes')}</span>
              </button>
              <button
                type="button"
                className="cds-side-btn"
                data-testid="sidebar-nav-settings"
                onClick={() => onOpenSettings('general')}
              >
                <CdsIcon name="Settings" size="small" />
                <span>{t(language, '系统设置', 'Settings')}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Preserved Claude Desktop Footer & Account Menu */}
        <div className="mpw-foot" ref={footRef}>
          <button
            ref={footerBtnRef}
            type="button"
            className="mp-account-footer"
            id="account-footer"
            aria-label="Local account and provider"
            aria-haspopup="menu"
            aria-expanded={accountMenuOpen}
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
            <span className="mp-account-mark" aria-hidden="true">
              Z
            </span>
            <span>
              <strong>zjz65</strong>
              <small>{profileBadge}</small>
            </span>
            <CdsIcon name="CaretDown" size="micro" />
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
                      onSwitchToLegacy();
                    }}
                  >
                    <span className="mp-compact-menu-label">
                      {t(language, '专家控制面板', 'Legacy Expert Console')}
                    </span>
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
    </aside>
  );
}

export type {KernelId};
