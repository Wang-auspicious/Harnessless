import {useEffect, useRef, useState, type ReactElement} from 'react';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../src/engines/local-cli-discovery.ts';
import type {PtyTerminalRecord} from '../../../../src/server/pty-hub.ts';
import {clampVisualName} from '../../../../src/shared/naming-budget.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export type CenterWorkspaceTab =
  | {
      readonly kind: 'session';
      readonly id: string;
      readonly sessionId: string;
      readonly title: string;
    }
  | {
      readonly kind: 'terminal';
      readonly id: string;
      readonly terminal: PtyTerminalRecord;
    };

export interface TitleBarProps {
  readonly quickChatHost?: (element: HTMLSpanElement | null) => void;
  readonly sidebarCollapsed: boolean;
  readonly onToggleSidebar: () => void;
  readonly onOpenSearch: () => void;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly onGoBack: () => void;
  readonly onGoForward: () => void;
  readonly onNewSession: () => void;
  readonly onOpenFolderPrompt: () => Promise<void>;
  readonly onDemoRun: () => Promise<void>;
  readonly inspectorOpen: boolean;
  readonly onToggleInspector: () => void;
  readonly theme: 'light' | 'dark';
  readonly onToggleTheme: () => void;
  readonly language: StudioLang;
  readonly onOpenSettings: () => void;
  readonly onSwitchToLegacy: () => void;
  readonly hasNativeOverlay: boolean;
  readonly openTabs?: readonly CenterWorkspaceTab[];
  readonly activeCenterTabId?: string | null;
  readonly detectedClis?: readonly DiscoveredLocalCli[];
  readonly onSelectCenterTab?: (tabId: string) => void;
  readonly onCloseCenterTab?: (tabId: string) => void;
  readonly onLaunchCliTerminal?: (
    cliId: LocalCliId | 'shell',
    opts?: {readonly model?: string; readonly title?: string},
  ) => void;
  readonly onOpenInspectorTab?: (
    tab: 'code' | 'thread' | 'doc' | 'verify',
  ) => void;
  readonly onOpenLoops?: () => void;
  readonly loopsActive?: boolean;
  readonly activeInspectorTab?: string | null;
  readonly liveThreadsCount?: number;
}

export function TitleBar({
  quickChatHost,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenSearch,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onNewSession,
  onOpenFolderPrompt,
  onDemoRun,
  inspectorOpen,
  onToggleInspector,
  theme,
  onToggleTheme,
  language,
  onOpenSettings,
  onSwitchToLegacy,
  hasNativeOverlay,
  openTabs = [],
  activeCenterTabId = null,
  detectedClis = [],
  onSelectCenterTab,
  onCloseCenterTab,
  onLaunchCliTerminal,
  onOpenInspectorTab,
  onOpenLoops,
  loopsActive = false,
  activeInspectorTab = null,
  liveThreadsCount = 0,
}: TitleBarProps): ReactElement {
  const [menuOpen, setMenuOpen] = useState(false);
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [launcherPos, setLauncherPos] = useState<{top: number; left: number}>({
    top: 38,
    left: 280,
  });
  const menuRef = useRef<HTMLDivElement | null>(null);
  const launcherBtnRef = useRef<HTMLButtonElement | null>(null);
  const launcherMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen && !launcherOpen) {
      return;
    }
    const onDocDown = (e: MouseEvent): void => {
      const target = e.target as Node;
      if (menuOpen && menuRef.current && !menuRef.current.contains(target)) {
        setMenuOpen(false);
      }
      if (
        launcherOpen &&
        launcherMenuRef.current &&
        !launcherMenuRef.current.contains(target) &&
        launcherBtnRef.current &&
        !launcherBtnRef.current.contains(target)
      ) {
        setLauncherOpen(false);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, [menuOpen, launcherOpen]);

  const availablePtyClis = detectedClis.filter(
    c => c.available && c.supportsInteractivePty,
  );

  const toggleLauncher = (): void => {
    if (!launcherOpen && launcherBtnRef.current) {
      const rect = launcherBtnRef.current.getBoundingClientRect();
      setLauncherPos({
        top: Math.round(rect.bottom + 4),
        left: Math.min(Math.round(rect.left), window.innerWidth - 270),
      });
    }
    setLauncherOpen(prev => !prev);
  };

  return (
    <header
      className="mp-window-titlebar mp-window-bar"
      id="window-titlebar"
      data-testid="v4-titlebar"
    >
      {/* Preserve leading dynamic navigation controls untouched */}
      <div className="mp-window-titlebar-leading" ref={menuRef}>
        <button
          type="button"
          className="mp-toolbar-button"
          id="app-menu"
          aria-label="App menu"
          title={t(language, '应用菜单', 'App menu')}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(prev => !prev)}
        >
          <CdsIcon name="Menu" size="small" />
        </button>

        <button
          type="button"
          className="mp-toolbar-button"
          id="sidebar-toggle"
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={
            sidebarCollapsed
              ? t(language, '展开侧边栏 (Ctrl+B)', 'Expand sidebar (Ctrl+B)')
              : t(language, '收起侧边栏 (Ctrl+B)', 'Collapse sidebar (Ctrl+B)')
          }
          aria-expanded={!sidebarCollapsed}
          onClick={onToggleSidebar}
        >
          <CdsIcon name="Sidebar" size="small" />
        </button>

        <button
          type="button"
          className="mp-toolbar-button"
          id="global-search-toggle"
          aria-label="Global search"
          title={t(
            language,
            '全局搜索会话、任务与文件 (Ctrl+K)',
            'Global search sessions, tasks & files (Ctrl+K)',
          )}
          onClick={onOpenSearch}
        >
          <CdsIcon name="Search" size="small" />
        </button>

        <button
          type="button"
          className="mp-toolbar-button"
          id="window-back"
          aria-label="Back"
          title={t(language, '后退', 'Back')}
          disabled={!canGoBack}
          onClick={onGoBack}
        >
          <CdsIcon name="ArrowLeft" size="small" />
        </button>

        <button
          type="button"
          className="mp-toolbar-button"
          id="window-forward"
          aria-label="Forward"
          title={t(language, '前进', 'Forward')}
          disabled={!canGoForward}
          onClick={onGoForward}
        >
          <CdsIcon name="ArrowRight" size="small" />
        </button>

        {menuOpen ? (
          <div className="mp-window-menu-popover" role="menu">
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onNewSession();
              }}
            >
              <span>{t(language, '新建协同会话', 'New session')}</span>
              <kbd>Ctrl+N</kbd>
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                void onOpenFolderPrompt();
              }}
            >
              <span>{t(language, '打开本地项目…', 'Open folder…')}</span>
              <kbd>Ctrl+O</kbd>
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                void onDemoRun();
              }}
            >
              <span>
                {t(language, '一键跑通示例全流程', 'Run demo workflow')}
              </span>
              <kbd />
            </button>
            <hr />
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onToggleSidebar();
              }}
            >
              <span>
                {sidebarCollapsed
                  ? t(language, '展开侧边栏', 'Expand sidebar')
                  : t(language, '收起侧边栏', 'Collapse sidebar')}
              </span>
              <kbd>Ctrl+B</kbd>
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onToggleInspector();
              }}
            >
              <span>
                {inspectorOpen
                  ? t(language, '关闭右侧工作区', 'Close workspace panel')
                  : t(language, '打开右侧工作区', 'Open workspace panel')}
              </span>
              <kbd>Ctrl+Shift+B</kbd>
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onToggleTheme();
              }}
            >
              <span>
                {theme === 'light'
                  ? t(language, '切换深色外观', 'Switch to dark theme')
                  : t(language, '切换浅色外观', 'Switch to light theme')}
              </span>
              <kbd />
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onOpenSettings();
              }}
            >
              <span>{t(language, '设置', 'Settings')}</span>
              <kbd>Ctrl+,</kbd>
            </button>
            <hr />
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onSwitchToLegacy();
              }}
            >
              <span>
                {t(language, '切换至专家控制面板', 'Legacy Expert Console')}
              </span>
              <kbd />
            </button>
          </div>
        ) : null}
      </div>

      {/* True Multi-Tab Workspace Strip: Unlimited concurrent Sessions & Real Native CLI PTYs */}
      <nav
        className="hrd-tab-strip"
        role="tablist"
        aria-label={t(language, '多标签工作区', 'Workspace tabs')}
        data-testid="hrd-tab-strip"
      >
        {openTabs.map(tab => {
          const isActive = activeCenterTabId === tab.id;
          const isTerminal = tab.kind === 'terminal';
          const rawLabel = isTerminal ? tab.terminal.title : tab.title;
          const label = clampVisualName(rawLabel);
          const dotClass = isTerminal
            ? tab.terminal.status === 'running'
              ? 'is-running'
              : 'is-done'
            : 'is-coordinator';
          return (
            <div
              key={tab.id}
              role="tab"
              tabIndex={0}
              aria-selected={isActive}
              className={`hrd-tab-pill ${isActive ? 'is-active' : ''}`}
              data-testid={`hrd-tab-${tab.kind}-${tab.id}`}
              onClick={() => onSelectCenterTab?.(tab.id)}
              onKeyDown={e => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectCenterTab?.(tab.id);
                }
              }}
            >
              <span className={`hrd-tab-dot ${dotClass}`} aria-hidden="true" />
              <span className="hrd-tab-label">{label}</span>
              {onCloseCenterTab ? (
                <button
                  type="button"
                  className="hrd-tab-close"
                  data-testid={`hrd-tab-close-${tab.id}`}
                  aria-label={t(language, `关闭 ${label}`, `Close ${label}`)}
                  title={t(language, '关闭标签页', 'Close tab')}
                  onClick={e => {
                    e.stopPropagation();
                    onCloseCenterTab(tab.id);
                  }}
                >
                  ×
                </button>
              ) : null}
            </div>
          );
        })}

        <div className="hrd-tab-add-wrap">
          <button
            ref={launcherBtnRef}
            type="button"
            className="hrd-tab-add"
            data-testid="hrd-tab-add-btn"
            title={t(
              language,
              '多开新会话或本机 CLI 原生终端',
              'Open new session or native CLI terminal tab',
            )}
            aria-label="Open new tab"
            aria-expanded={launcherOpen}
            onClick={toggleLauncher}
          >
            <CdsIcon name="Add" size="xs" />
          </button>

          {launcherOpen ? (
            <div
              ref={launcherMenuRef}
              className="hrd-tab-launcher-menu"
              data-testid="hrd-tab-launcher-menu"
              style={{top: launcherPos.top, left: launcherPos.left}}
              role="menu"
            >
              <button
                type="button"
                className="hrd-tab-launcher-item"
                data-testid="hrd-launch-new-session"
                onClick={() => {
                  setLauncherOpen(false);
                  onNewSession();
                }}
              >
                <span>
                  {t(language, '+ 新建需求协同会话', '+ New Session')}
                </span>
                <span className="hrd-tab-launcher-model">Chat</span>
              </button>

              {onLaunchCliTerminal ? (
                <>
                  <div className="hrd-tab-launcher-section">
                    {t(
                      language,
                      `已自动检测本机 CLI (${availablePtyClis.length})`,
                      `Auto-Detected Local CLIs (${availablePtyClis.length})`,
                    )}
                  </div>
                  {availablePtyClis.map(cli => (
                    <button
                      key={cli.id}
                      type="button"
                      className="hrd-tab-launcher-item"
                      data-testid={`hrd-launch-cli-${cli.id}`}
                      onClick={() => {
                        setLauncherOpen(false);
                        onLaunchCliTerminal(cli.id, {
                          model: cli.fastModel,
                          title: `${cli.id} · ${cli.fastModel.split('/').pop() ?? cli.fastModel}`,
                        });
                      }}
                    >
                      <span>{cli.label}</span>
                      <span className="hrd-tab-launcher-model">
                        {cli.fastModel.split('/').pop() ?? cli.fastModel}
                      </span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="hrd-tab-launcher-item"
                    data-testid="hrd-launch-cli-shell"
                    onClick={() => {
                      setLauncherOpen(false);
                      onLaunchCliTerminal('shell', {
                        title: t(language, '本地终端', 'Local Shell'),
                      });
                    }}
                  >
                    <span>{t(language, '本地 Shell 终端', 'Local Shell')}</span>
                    <span className="hrd-tab-launcher-model">ConPTY</span>
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      </nav>

      <div className="hrd-titlebar-trailing mp-claude-titlebar-icons">
        <button
          type="button"
          className={`mp-toolbar-button ${inspectorOpen ? 'is-on' : ''}`}
          data-testid="titlebar-pane-toggle"
          aria-label={inspectorOpen ? 'Hide right panel' : 'Show right panel'}
          title={
            inspectorOpen
              ? t(language, '收起右侧面板', 'Hide side panel')
              : t(language, '展开右侧面板', 'Show side panel')
          }
          aria-pressed={inspectorOpen}
          onClick={onToggleInspector}
        >
          <CdsIcon name="SidebarRight" size="small" />
        </button>

        <button
          type="button"
          className="mp-toolbar-button"
          data-testid="titlebar-terminal-btn"
          aria-label={t(language, '终端', 'Terminal')}
          title={t(language, '打开本地终端 / CLI', 'Terminal')}
          onClick={() => {
            if (onLaunchCliTerminal) {
              onLaunchCliTerminal('shell', {
                title: t(language, '本地终端', 'Terminal'),
              });
            }
          }}
        >
          <CdsIcon name="CommandLinePrompt" size="small" />
        </button>

        <button
          type="button"
          className={`mp-toolbar-button ${inspectorOpen && activeInspectorTab === 'code' ? 'is-on' : ''}`}
          data-testid="titlebar-changes-btn"
          aria-label={t(language, '代码变更', 'Changes')}
          title={t(language, '代码变更与差异', 'Changes')}
          onClick={() => onOpenInspectorTab?.('code')}
        >
          <CdsIcon name="ChangesPlusMinus" size="small" />
        </button>

        <button
          type="button"
          className={`mp-toolbar-button mp-toolbar-with-dot ${inspectorOpen && activeInspectorTab === 'thread' ? 'is-on' : ''}`}
          data-testid="titlebar-tasks-btn"
          aria-label={t(language, '后台线程与任务', 'Background tasks')}
          title={t(
            language,
            `后台线程 (${liveThreadsCount})`,
            `Background tasks (${liveThreadsCount})`,
          )}
          onClick={() => onOpenInspectorTab?.('thread')}
        >
          <CdsIcon name="AgentsSimple" size="small" />
          {liveThreadsCount > 0 ? (
            <span className="mp-toolbar-count-dot" aria-hidden="true" />
          ) : null}
        </button>

        <button
          type="button"
          className={`mp-toolbar-button ${loopsActive ? 'is-on' : ''}`}
          data-testid="titlebar-preview-btn"
          aria-label={t(language, '自动化流程 (Loops)', 'Automation Loops')}
          title={t(language, '打开自动化流程主页面 (Loops)', 'Open Loops main page')}
          onClick={() => {
            if (onOpenLoops) {
              onOpenLoops();
            } else {
              onOpenInspectorTab?.('verify');
            }
          }}
        >
          <CdsIcon name="Play" size="small" />
        </button>

        <button
          type="button"
          className={`mp-toolbar-button ${inspectorOpen && activeInspectorTab === 'doc' ? 'is-on' : ''}`}
          data-testid="titlebar-files-btn"
          aria-label={t(language, '文件与文档', 'Files & Docs')}
          title={t(language, '文件与文档', 'Files & Docs')}
          onClick={() => onOpenInspectorTab?.('doc')}
        >
          <CdsIcon name="Folder" size="small" />
        </button>

        <button
          type="button"
          className="mp-toolbar-button"
          data-testid="titlebar-more-btn"
          aria-label={t(language, '搜索与更多操作', 'Search & More')}
          title={t(language, '全局搜索 (Ctrl+K)', 'Find & More (Ctrl+K)')}
          onClick={onOpenSearch}
        >
          <CdsIcon name="DotsHorizontal" size="small" />
        </button>
      </div>

      {hasNativeOverlay ? (
        <div className="mp-window-caption-safe" aria-hidden="true" />
      ) : null}
    </header>
  );
}
