import {useEffect, useRef, useState, type ReactElement} from 'react';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../src/engines/local-cli-discovery.ts';
import type {SwarmThreadRecord} from '../../../../src/shared/swarm-types.ts';
import type {
  AgentPersonaRecord,
  CollabChannelRecord,
  HostedAppCard,
  KernelId,
  MasterSession,
  NativeKernelCard,
  SessionMode,
} from '../../api/v4-types.ts';
import {AgentBrandIcon, resolveBrandForAgent} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import type {SettingsPageId} from './SettingsModal.tsx';
import {
  localizeAgentName,
  localizeProfileName,
  localizeResolvedModelLabel,
  localizeSessionTitle,
  t,
  type StudioLang,
} from './studioLocale.ts';
import {sessionStatusDot} from './v4-labels.ts';

export type SidebarNavView =
  | 'chat'
  | 'dashboard'
  | 'projects'
  | 'tasks'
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
  readonly onOpenInfoDialog: (kind: StudioInfoDialogKind) => void;
  readonly onSwitchToLegacy: () => void;
  readonly busy: boolean;
}

function repoBaseName(pathStr: string): string {
  const parts = pathStr.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? 'Workspace';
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
  activeSwarmThreadId = null,
  onOpenSwarmThread,
  detectedClis = [],
  onLaunchCliTerminal,
  agents,
  onMentionHandle,
  onSelectMemberProfile,
  onCreateMemberPersona,
  sessions,
  activeSessionId,
  onSelectSession,
  onNewSession,
  onOpenFolderPrompt,
  catchupOnly,
  onToggleCatchup,
  kernels,
  activeProfileName,
  searchQuery,
  theme,
  onToggleTheme,
  language,
  onChangeLanguage,
  onOpenSettings,
  onOpenInfoDialog,
  onSwitchToLegacy,
  busy,
}: StudioSidebarProps): ReactElement {
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [accountSubmenu, setAccountSubmenu] = useState<
    'language' | 'learn-more' | null
  >(null);
  const [accountMenuPos, setAccountMenuPos] = useState<{
    readonly left: number;
    readonly top: number;
  }>({left: 8, top: 360});
  const [submenuPos, setSubmenuPos] = useState<{
    readonly left: number;
    readonly top: number;
  }>({left: 232, top: 360});
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<
    Record<string, boolean>
  >({});
  const [localSearch, setLocalSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [addingMember, setAddingMember] = useState(false);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberHandle, setNewMemberHandle] = useState('');
  const [newMemberKind, setNewMemberKind] = useState<
    'human' | 'claude-code' | 'codex' | 'gemini-cli' | 'model'
  >('claude-code');
  const [newMemberSpecialty, setNewMemberSpecialty] = useState('');

  const sidebarRef = useRef<HTMLElement | null>(null);
  const footRef = useRef<HTMLDivElement | null>(null);
  const footerBtnRef = useRef<HTMLButtonElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const languageRowRef = useRef<HTMLButtonElement | null>(null);
  const learnMoreRowRef = useRef<HTMLButtonElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocDown = (e: MouseEvent): void => {
      const target = e.target as Node | null;
      if (footRef.current && target && !footRef.current.contains(target)) {
        setAccountMenuOpen(false);
        setAccountSubmenu(null);
      }
      if (moreRef.current && target && !moreRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setAccountMenuOpen(false);
        setAccountSubmenu(null);
        setMoreMenuOpen(false);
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
    if (!accountMenuOpen) {
      return;
    }
    const updatePosition = (): void => {
      const sidebarRect = sidebarRef.current?.getBoundingClientRect();
      const footerRect = footerBtnRef.current?.getBoundingClientRect();
      const menuEl = accountMenuRef.current;
      if (!sidebarRect || !footerRect) {
        return;
      }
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
    if (!triggerEl) {
      return;
    }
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

  const normalizedQuery = (localSearch || searchQuery).trim().toLowerCase();
  const visibleSessions = sessions.filter(s => {
    if (catchupOnly && s.stage !== 'spec' && s.stage !== 'review') {
      return false;
    }
    if (!normalizedQuery) return true;
    return (
      s.title.toLowerCase().includes(normalizedQuery) ||
      s.workspacePath.toLowerCase().includes(normalizedQuery) ||
      s.stage.toLowerCase().includes(normalizedQuery)
    );
  });

  const grouped = new Map<string, MasterSession[]>();
  const demoBucketName = t(language, '示例工作区', 'Demo Workspace');
  for (const s of visibleSessions) {
    const rawFolder = repoBaseName(s.workspacePath);
    const isDemo = /^sdlc-v4-demo-/i.test(rawFolder);
    const groupName = isDemo ? demoBucketName : rawFolder;
    const list = grouped.get(groupName) ?? [];
    if (isDemo && list.length >= 3 && s.id !== activeSessionId) {
      continue;
    }
    list.push(s);
    grouped.set(groupName, list);
  }

  const readyKernels = kernels.filter(
    k => k.status === 'ready' && k.kernelId !== ('master' as KernelId),
  ).length;

  const toggleGroup = (key: string): void => {
    setCollapsedGroups(prev => ({...prev, [key]: !prev[key]}));
  };

  const profileBadge = activeProfileName
    ? localizeProfileName(activeProfileName, language)
    : 'Gateway';

  return (
    <aside
      ref={sidebarRef}
      className="mpw-sidebar-col"
      id="studio-sidebar"
      aria-label="Sidebar"
      data-testid="v4-sidebar"
    >
      <div className="mpw-sidebar">
        <div
          className="sd-sidebar-brand-header"
          data-testid="sidebar-brand-header"
        >
          <div className="sd-sidebar-brand-left">
            <span className="sd-sidebar-brand-mark" aria-hidden="true">
              F
            </span>
            <div className="sd-sidebar-brand-copy">
              <strong>ForgeOps</strong>
              <span>{t(language, '研发协同空间', 'Workspace')}</span>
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

        <nav className="mp-main-navigation" aria-label="Main navigation">
          <button
            type="button"
            className={`mpw-new-session ${activeNav === 'chat' && !activeSessionId ? 'is-on' : ''}`}
            disabled={busy}
            onClick={() => {
              onSelectNav('chat');
              onNewSession();
            }}
          >
            <span className="mp-nav-leading">
              <span className="mp-new-circle">
                <CdsIcon name="Add" size="small" />
              </span>
            </span>
            <span className="mp-nav-label mpw-new-session-label">
              {t(language, '新建会话', 'New')}
            </span>
          </button>

          <button
            type="button"
            className={`mpw-customize ${activeNav === 'projects' ? 'is-on' : ''}`}
            onClick={() => onSelectNav('projects')}
          >
            <span className="mp-nav-leading">
              <CdsIcon name="Projects" size="small" anim="ANIM" />
            </span>
            <span className="mp-nav-label">
              {t(language, '工程项目', 'Projects')}
            </span>
          </button>

          <div ref={moreRef} style={{position: 'relative'}}>
            <button
              type="button"
              className={`mpw-customize ${moreMenuOpen ? 'is-on' : ''}`}
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
              onClick={() => setMoreMenuOpen(prev => !prev)}
            >
              <span className="mp-nav-leading">
                <CdsIcon name="CaretDown" size="small" />
              </span>
              <span className="mp-nav-label">
                {t(language, '更多', 'More')}
              </span>
            </button>

            {moreMenuOpen ? (
              <div
                className="mp-account-menu"
                role="menu"
                style={{position: 'absolute', top: 30, left: 0}}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onSelectNav('dashboard');
                  }}
                >
                  <CdsIcon name="Chart" size="small" />
                  <span>{t(language, '协同调度台', 'Orchestrator')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onSelectNav('artifacts');
                  }}
                >
                  <CdsIcon name="Artifacts" size="small" />
                  <span>{t(language, '产物与交付', 'Artifacts')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onSelectNav('triage');
                  }}
                >
                  <CdsIcon name="Mailbox" size="small" />
                  <span>{t(language, '议题与评审', 'Triage')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onSelectNav('customize');
                  }}
                >
                  <CdsIcon name="Customize" size="small" />
                  <span>{t(language, '能力与连接', 'Customize')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onSelectNav('tasks');
                  }}
                >
                  <CdsIcon name="Tasks" size="small" />
                  <span>
                    {t(language, '任务与检查点', 'Tasks & Checkpoints')}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenSettings('clis');
                  }}
                >
                  <CdsIcon name="CommandLinePrompt" size="small" />
                  <span>
                    {t(
                      language,
                      `本地 CLI 引擎 (${readyKernels})`,
                      `CLI Engines (${readyKernels})`,
                    )}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onToggleCatchup();
                    setMoreMenuOpen(false);
                  }}
                >
                  <CdsIcon name="Filter" size="small" />
                  <span>
                    {catchupOnly
                      ? t(language, '显示全部会话', 'Show all sessions')
                      : t(language, '仅看待确认会话', 'Needs review only')}
                  </span>
                </button>
                <hr />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenSettings('general');
                  }}
                >
                  <CdsIcon name="Settings" size="small" />
                  <span>{t(language, '设置', 'Settings')}</span>
                  <kbd>Ctrl+,</kbd>
                </button>
              </div>
            ) : null}
          </div>
        </nav>

        <section
          className={`mpw-workspace-browser ${searchFocused || localSearch ? 'is-searching' : ''}`}
          aria-label="Channels, Agents and Sessions"
        >
          <div className="mpw-workspace-header">
            <span className="mp-projects-label">
              {t(language, '工作区', 'Workspace')}
            </span>
            <div className="mpw-workspace-search">
              <button
                type="button"
                className="mpw-workspace-search-button"
                id="side-search-toggle"
                aria-label="Search sessions"
                title={t(language, '筛选会话或项目', 'Search conversations')}
                onClick={() => setSearchFocused(prev => !prev)}
              >
                <CdsIcon name="Search" size="small" />
              </button>
              <input
                id="side-search"
                type="search"
                value={localSearch}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(Boolean(localSearch))}
                onChange={e => setLocalSearch(e.target.value)}
                placeholder={t(language, '筛选…', 'Search conversations')}
                aria-label="Filter sessions"
              />
            </div>
            <button
              type="button"
              className="mpw-workspace-action"
              id="workspace-add"
              aria-label="Open project"
              title={t(language, '打开本地项目文件夹', 'Open project folder')}
              onClick={() => void onOpenFolderPrompt()}
            >
              <CdsIcon name="FolderPlus" size="small" />
            </button>
          </div>

          <div className="mpw-session-list-seat">
            <div id="side-convos">
              {swarmThreads.length > 0 ? (
                <div
                  className="mpw-project"
                  data-open={!collapsedGroups['__threads'] ? 'true' : 'false'}
                >
                  <div className="mpw-project-row">
                    <button
                      type="button"
                      className="mpw-project-toggle"
                      onClick={() => toggleGroup('__threads')}
                    >
                      <span className="mpw-project-chevron">
                        <CdsIcon name="CaretRight" size="xs" />
                      </span>
                      <span className="mpw-project-name">
                        {t(language, '并行线程', 'Swarm Threads')}
                      </span>
                    </button>
                  </div>
                  <div className="mpw-project-sessions">
                    {swarmThreads.map(th => (
                      <button
                        key={th.threadId}
                        type="button"
                        className={`side-item sl-sidebar-thread-row ${activeSwarmThreadId === th.threadId ? 'is-active-thread' : ''}`}
                        data-testid={`sidebar-swarm-thread-${th.threadId}`}
                        onClick={() => {
                          onSelectNav('chat');
                          onOpenSwarmThread?.(th.rootPostId);
                        }}
                      >
                        <span
                          className={`sl-morandi-dot is-${th.colorToken}`}
                          aria-hidden="true"
                        />
                        <span className="side-title">{th.title}</span>
                        <span className="sl-sidebar-thread-status">
                          {th.status === 'awaiting_human'
                            ? t(language, '待确认', 'Gate')
                            : th.status === 'running'
                              ? t(language, '运行中', 'Live')
                              : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {detectedClis.some(c => c.available) ? (
                <div
                  className="mpw-project"
                  data-open={
                    !collapsedGroups['__local_clis'] ? 'true' : 'false'
                  }
                >
                  <div className="mpw-project-row">
                    <button
                      type="button"
                      className="mpw-project-toggle"
                      onClick={() => toggleGroup('__local_clis')}
                    >
                      <span className="mpw-project-chevron">
                        <CdsIcon name="CaretRight" size="xs" />
                      </span>
                      <span className="mpw-project-name">
                        {t(language, '本机 CLI 终端', 'Local CLIs')}
                      </span>
                    </button>
                  </div>
                  <div className="mpw-project-sessions">
                    {detectedClis
                      .filter(c => c.available)
                      .map(cli => (
                        <button
                          key={cli.id}
                          type="button"
                          className="side-item sl-sidebar-thread-row"
                          data-testid={`sidebar-cli-${cli.id}`}
                          title={`${cli.resolvedPath ?? cli.command} (${cli.authNote})`}
                          disabled={!cli.supportsInteractivePty}
                          onClick={() => {
                            if (!cli.supportsInteractivePty) return;
                            onSelectNav('chat');
                            onLaunchCliTerminal?.(cli.id, {
                              model: cli.fastModel,
                              title: `${cli.id} · ${cli.fastModel.split('/').pop() ?? cli.fastModel}`,
                            });
                          }}
                        >
                          <span
                            className="hrd-tab-dot is-running"
                            aria-hidden="true"
                          />
                          <span className="side-title">{cli.label}</span>
                          <span className="sl-sidebar-thread-status">
                            {cli.fastModel.split('/').pop() ?? cli.id}
                          </span>
                        </button>
                      ))}
                  </div>
                </div>
              ) : null}

              <div
                className="mpw-project"
                data-open={!collapsedGroups['__agents'] ? 'true' : 'false'}
              >
                <div className="mpw-project-row">
                  <button
                    type="button"
                    className="mpw-project-toggle"
                    onClick={() => toggleGroup('__agents')}
                  >
                    <span className="mpw-project-chevron">
                      <CdsIcon name="CaretRight" size="xs" />
                    </span>
                    <span className="mpw-project-name">
                      {t(language, '成员与智能体', 'Team & Agents')}
                    </span>
                  </button>
                  <div className="mpw-project-actions">
                    {onCreateMemberPersona ? (
                      <button
                        type="button"
                        aria-label="Add member or agent persona"
                        data-testid="sidebar-add-member-btn"
                        title={t(
                          language,
                          '新增队友或自定义智能体角色',
                          'Add teammate or agent persona',
                        )}
                        onClick={() => setAddingMember(prev => !prev)}
                      >
                        <CdsIcon name="Add" size="small" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      aria-label="Configure models and agents"
                      title={t(
                        language,
                        '配置模型与角色绑定',
                        'Configure models & agents',
                      )}
                      onClick={() => onOpenSettings('models')}
                    >
                      <CdsIcon name="Settings" size="small" />
                    </button>
                  </div>
                </div>
                {addingMember && onCreateMemberPersona ? (
                  <form
                    className="sd-sidebar-inline-form"
                    data-testid="sidebar-add-member-form"
                    onSubmit={e => {
                      e.preventDefault();
                      const name = newMemberName.trim();
                      if (!name) return;
                      void onCreateMemberPersona({
                        displayName: name,
                        handle: newMemberHandle.trim() || name,
                        kind: newMemberKind,
                        specialty: newMemberSpecialty.trim(),
                      }).then(() => {
                        setNewMemberName('');
                        setNewMemberHandle('');
                        setNewMemberSpecialty('');
                        setAddingMember(false);
                      });
                    }}
                  >
                    <input
                      type="text"
                      className="sd-input"
                      autoFocus
                      value={newMemberName}
                      onChange={e => setNewMemberName(e.target.value)}
                      placeholder={t(
                        language,
                        '名称，例如 Security Reviewer',
                        'Name (e.g. Security Reviewer)',
                      )}
                    />
                    <div style={{display: 'flex', gap: 4}}>
                      <input
                        type="text"
                        className="sd-input"
                        style={{flex: 1, minWidth: 0}}
                        value={newMemberHandle}
                        onChange={e => setNewMemberHandle(e.target.value)}
                        placeholder="@handle"
                      />
                      <select
                        className="sd-input"
                        style={{flex: 1, minWidth: 0}}
                        value={newMemberKind}
                        onChange={e =>
                          setNewMemberKind(
                            e.target.value as
                              | 'human'
                              | 'claude-code'
                              | 'codex'
                              | 'gemini-cli'
                              | 'model',
                          )
                        }
                      >
                        <option value="claude-code">Claude Code</option>
                        <option value="codex">Codex CLI</option>
                        <option value="gemini-cli">Gemini CLI</option>
                        <option value="model">
                          {t(language, '模型路由', 'Model Router')}
                        </option>
                        <option value="human">
                          {t(language, '真人队友', 'Human Teammate')}
                        </option>
                      </select>
                    </div>
                    <input
                      type="text"
                      className="sd-input"
                      value={newMemberSpecialty}
                      onChange={e => setNewMemberSpecialty(e.target.value)}
                      placeholder={t(
                        language,
                        '专长描述，可选…',
                        'Specialty / instructions (optional)',
                      )}
                    />
                    <div
                      style={{
                        display: 'flex',
                        gap: 4,
                        justifyContent: 'flex-end',
                      }}
                    >
                      <button
                        type="button"
                        className="sd-btn"
                        style={{height: 22, fontSize: 11}}
                        onClick={() => setAddingMember(false)}
                      >
                        {t(language, '取消', 'Cancel')}
                      </button>
                      <button
                        type="submit"
                        className="sd-btn is-primary"
                        style={{height: 22, fontSize: 11}}
                        disabled={busy || !newMemberName.trim()}
                      >
                        {t(language, '加入', 'Add')}
                      </button>
                    </div>
                  </form>
                ) : null}
                <div className="mpw-project-sessions">
                  {agents.map(ag => (
                    <div
                      key={ag.id}
                      className="side-item sd-agent-dm-row"
                      data-testid={`sidebar-member-${ag.id}`}
                    >
                      <button
                        type="button"
                        className="sd-agent-profile-trigger"
                        onClick={() => {
                          onSelectNav('chat');
                          if (onSelectMemberProfile) {
                            onSelectMemberProfile(ag.id);
                          } else {
                            onMentionHandle(ag.handle);
                          }
                        }}
                        title={`@${ag.handle} · ${localizeResolvedModelLabel(ag.resolvedModelLabel, language)}`}
                      >
                        <AgentBrandIcon
                          kernelId={
                            ag.roleKey === 'human_teammate'
                              ? 'human'
                              : resolveBrandForAgent({
                                  avatarKey: ag.avatarKey,
                                  bindingKind: ag.bindingKind,
                                  providerId: ag.providerId,
                                  harnessId: ag.harnessId,
                                })
                          }
                          theme={theme}
                          size={15}
                          status={ag.enabled ? 'ready' : 'offline'}
                        />
                        <span className="side-title">
                          {localizeAgentName(ag, language)}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="sd-agent-mention-quick"
                        title={t(
                          language,
                          `提及 @${ag.handle}`,
                          `Mention @${ag.handle}`,
                        )}
                        onClick={e => {
                          e.stopPropagation();
                          onSelectNav('chat');
                          onMentionHandle(ag.handle);
                        }}
                      >
                        @
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {grouped.size === 0 ? (
                <div className="side-empty">
                  {t(language, '暂无协同会话', 'No conversations yet')}
                </div>
              ) : (
                Array.from(grouped.entries()).map(([groupName, items]) => {
                  const isOpen = !collapsedGroups[groupName];
                  return (
                    <div
                      key={groupName}
                      className={`mpw-project ${items.some(s => s.id === activeSessionId) ? 'is-active' : ''}`}
                      data-open={isOpen ? 'true' : 'false'}
                    >
                      <div className="mpw-project-row">
                        <button
                          type="button"
                          className="mpw-project-toggle"
                          onClick={() => toggleGroup(groupName)}
                        >
                          <span className="mpw-project-chevron">
                            <CdsIcon name="CaretRight" size="xs" />
                          </span>
                          <span className="mpw-project-name">{groupName}</span>
                        </button>
                        <div className="mpw-project-actions">
                          <button
                            type="button"
                            aria-label="New session in project"
                            title={t(language, '新建会话', 'New session')}
                            onClick={() => {
                              onSelectNav('chat');
                              onNewSession();
                            }}
                          >
                            <CdsIcon name="Add" size="small" />
                          </button>
                        </div>
                      </div>

                      <div className="mpw-project-sessions">
                        {items.map(s => {
                          const dot = sessionStatusDot(s.stage);
                          const status = mapSessionStatus(dot);
                          const isSelected =
                            activeNav === 'chat' && s.id === activeSessionId;
                          return (
                            <button
                              key={s.id}
                              type="button"
                              className={`side-item ${isSelected ? 'is-on' : ''}`}
                              data-status={status}
                              onClick={() => {
                                onSelectNav('chat');
                                onSelectSession(s.id);
                              }}
                              title={localizeSessionTitle(s.title, language)}
                            >
                              <span className="side-title">
                                {localizeSessionTitle(s.title, language)}
                              </span>
                              <span className="side-actions">
                                <span
                                  className="status-dot"
                                  data-status={status}
                                />
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </section>

        {/* 1:1 Magic Pointer Footer & Account Menu */}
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
            aria-label="SDLC-Studio account menu"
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
              <span>{t(language, '调度与用量', 'Usage')}</span>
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
                      {t(language, '关于 SDLC-Studio', 'About SDLC-Studio')}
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
