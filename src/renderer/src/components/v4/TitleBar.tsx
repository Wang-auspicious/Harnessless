import {useEffect, useRef, useState, type ReactElement} from 'react';
import {createPortal} from 'react-dom';
import {FileSpreadsheet} from 'lucide-react';
import type {DiscoveredLocalCli} from '../../../../main/providers/local-cli-discovery.ts';
import {clampMiddleVisualName} from '../../../../shared/naming-budget.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {
  WorkspaceOverviewSurface,
  type WorkspaceOverviewSurfaceProps,
} from './WorkspaceOverviewSurface.tsx';

export type CenterWorkspaceTab = {
  readonly kind: 'session';
  readonly id: string;
  readonly sessionId: string;
  readonly title: string;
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
  readonly inspectorOpen: boolean;
  readonly onToggleInspector: () => void;
  readonly theme: 'light' | 'dark';
  readonly onToggleTheme: () => void;
  readonly language: StudioLang;
  readonly onOpenSettings: () => void;
  readonly hasNativeOverlay: boolean;
  readonly openTabs?: readonly CenterWorkspaceTab[];
  readonly activeCenterTabId?: string | null;
  readonly detectedClis?: readonly DiscoveredLocalCli[];
  readonly onSelectCenterTab?: (tabId: string) => void;
  readonly onCloseCenterTab?: (tabId: string) => void;
  readonly onOpenInspectorTab?: (
    tab: 'overview' | 'code' | 'thread' | 'doc' | 'verify' | 'dag',
    extra?: {readonly threadId?: string},
  ) => void;
  readonly overviewProps?: Omit<
    WorkspaceOverviewSurfaceProps,
    'mode' | 'language' | 'onClosePopover'
  >;
  readonly activeInspectorTab?: string | null;
}

export function TitleBar({
  sidebarCollapsed,
  onToggleSidebar,
  onOpenSearch,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onNewSession,
  onOpenFolderPrompt,
  inspectorOpen,
  onToggleInspector,
  theme,
  onToggleTheme,
  language,
  onOpenSettings,
  hasNativeOverlay,
  openTabs = [],
  activeCenterTabId = null,
  onSelectCenterTab,
  onCloseCenterTab,
  onOpenInspectorTab,
  overviewProps,
}: TitleBarProps): ReactElement {
  const [menuOpen, setMenuOpen] = useState(false);
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [overviewPos, setOverviewPos] = useState<{top: number; right: number}>({
    top: 40,
    right: 16,
  });
  const [launcherPos, setLauncherPos] = useState<{top: number; left: number}>({
    top: 38,
    left: 280,
  });
  const menuRef = useRef<HTMLDivElement | null>(null);
  const launcherBtnRef = useRef<HTMLButtonElement | null>(null);
  const launcherMenuRef = useRef<HTMLDivElement | null>(null);
  const overviewBtnRef = useRef<HTMLButtonElement | null>(null);
  const overviewMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen && !launcherOpen && !overviewOpen) {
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
      if (
        overviewOpen &&
        overviewMenuRef.current &&
        !overviewMenuRef.current.contains(target) &&
        overviewBtnRef.current &&
        !overviewBtnRef.current.contains(target)
      ) {
        setOverviewOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        setLauncherOpen(false);
        setOverviewOpen(false);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen, launcherOpen, overviewOpen]);

  const toggleOverview = (): void => {
    if (!overviewOpen && overviewBtnRef.current) {
      const rect = overviewBtnRef.current.getBoundingClientRect();
      setOverviewPos({
        top: Math.round(rect.bottom + 6),
        right: Math.max(12, Math.round(window.innerWidth - rect.right)),
      });
    }
    setOverviewOpen(prev => !prev);
  };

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
          const label = clampMiddleVisualName(tab.title, 24, {
            preserveFork: true,
          });
          const dotClass = 'is-coordinator';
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
              '新建需求协同会话标签页',
              'Open new session tab',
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
            </div>
          ) : null}
        </div>
      </nav>

      <div className="hrd-titlebar-trailing mp-claude-titlebar-icons">
        <button
          ref={overviewBtnRef}
          type="button"
          className={`mp-toolbar-button ${overviewOpen ? 'is-on' : ''}`}
          data-testid="titlebar-overview-btn"
          aria-label={t(language, '概览', 'Overview')}
          aria-haspopup="dialog"
          aria-expanded={overviewOpen}
          title={t(
            language,
            '工作区概览（变更、文件、Flow、验收与线程）',
            'Workspace Overview (Review, Files, Flow, Verify & Threads)',
          )}
          onClick={() => {
            if (overviewProps) {
              toggleOverview();
            } else {
              onOpenInspectorTab?.('overview');
            }
          }}
        >
          <FileSpreadsheet size={15} aria-hidden="true" />
        </button>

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
          data-testid="titlebar-more-btn"
          aria-label={t(language, '搜索与更多操作', 'Search & More')}
          title={t(language, '全局搜索 (Ctrl+K)', 'Find & More (Ctrl+K)')}
          onClick={onOpenSearch}
        >
          <CdsIcon name="DotsHorizontal" size="small" />
        </button>
      </div>

      {overviewOpen && overviewProps
        ? createPortal(
            <div
              ref={overviewMenuRef}
              className="hrd-overview-popover-portal"
              style={{top: overviewPos.top, right: overviewPos.right}}
              role="dialog"
              aria-label={t(language, '工作区概览', 'Workspace Overview')}
            >
              <WorkspaceOverviewSurface
                {...overviewProps}
                mode="popover"
                language={language}
                onClosePopover={() => setOverviewOpen(false)}
              />
            </div>,
            document.body,
          )
        : null}

      {hasNativeOverlay ? (
        <div className="mp-window-caption-safe" aria-hidden="true" />
      ) : null}
    </header>
  );
}
