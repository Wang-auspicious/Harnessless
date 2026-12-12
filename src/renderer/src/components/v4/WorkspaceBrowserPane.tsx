import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  MoreHorizontal,
  Plus,
  RotateCw,
  X,
} from 'lucide-react';
import {t, type StudioLang} from './studioLocale.ts';
import './workspace-browser-pane.css';

interface ElectronWebViewElement extends HTMLElement {
  src: string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  getURL(): string;
  getTitle(): string;
}

export interface WorkspaceBrowserPaneProps {
  readonly projectKey: string;
  readonly language: StudioLang;
  readonly initialUrl?: string;
  readonly quickUrls?: readonly {
    readonly label: string;
    readonly url: string;
  }[];
}

interface BrowserTabState {
  readonly id: string;
  readonly url: string;
  readonly sourceUrl: string;
  readonly draftUrl: string;
  readonly editing?: boolean;
  readonly title: string;
  readonly loading: boolean;
  readonly canBack: boolean;
  readonly canForward: boolean;
  readonly loadError: string;
}

const STORAGE_KEY = 'harnessless.right_browser.tabs.v1';
const ACTIVE_KEY = 'harnessless.right_browser.active-tab';
const MAX_TABS = 12;

function normalizeBrowserAddress(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^:\d{1,5}([/?#].*)?$/.test(trimmed)) {
    return `http://localhost${trimmed}`;
  }
  if (
    /^(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d+)?([/?#].*)?$/i.test(
      trimmed,
    )
  ) {
    return `http://${trimmed}`;
  }
  if (/^[^\s/]+\.[^\s/]+/.test(trimmed) && !/\s/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://www.bing.com/search?q=${encodeURIComponent(trimmed)}`;
}

function isElectronRenderer(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    Boolean((window as {harnessless?: unknown}).harnessless) ||
    navigator.userAgent.includes('Electron')
  );
}

function createEmptyTab(id: string, url = ''): BrowserTabState {
  return {
    id,
    url,
    sourceUrl: url,
    draftUrl: url,
    title: '',
    loading: false,
    canBack: false,
    canForward: false,
    loadError: '',
  };
}

function shortTabTitle(tab: BrowserTabState, language: StudioLang): string {
  if (tab.title.trim()) return tab.title.trim();
  if (!tab.url) return t(language, '新标签页', 'New Tab');
  try {
    const parsed = new URL(tab.url);
    return parsed.host || tab.url;
  } catch {
    return tab.url;
  }
}

function BrowserTabWebview({
  tab,
  active,
  useElectronWebview,
  language,
  onRegisterNode,
  onPatch,
}: {
  readonly tab: BrowserTabState;
  readonly active: boolean;
  readonly useElectronWebview: boolean;
  readonly language: StudioLang;
  readonly onRegisterNode: (
    tabId: string,
    node: ElectronWebViewElement | HTMLIFrameElement | null,
  ) => void;
  readonly onPatch: (tabId: string, patch: Partial<BrowserTabState>) => void;
}): ReactElement {
  const wvRef = useRef<ElectronWebViewElement | null>(null);

  useEffect(() => {
    if (!useElectronWebview) {
      return;
    }
    const view = wvRef.current;
    if (!view) return;
    const syncNav = () => {
      try {
        onPatch(tab.id, {
          canBack: view.canGoBack(),
          canForward: view.canGoForward(),
          title: view.getTitle(),
        });
      } catch {
        // Ignore before attach.
      }
    };
    const onStart = () => onPatch(tab.id, {loading: true, loadError: ''});
    const onStop = () => {
      onPatch(tab.id, {loading: false});
      syncNav();
    };
    const onNavigate = (e: Event) => {
      const ev = e as Event & {url?: string; isMainFrame?: boolean};
      if (ev.isMainFrame === false) {
        return;
      }
      if (ev.url) {
        onPatch(tab.id, {url: ev.url});
      }
      syncNav();
    };
    const onTitle = (e: Event) => {
      const ev = e as Event & {title?: string};
      if (ev.title) onPatch(tab.id, {title: ev.title});
    };
    const onFail = (e: Event) => {
      const ev = e as Event & {
        errorCode?: number;
        errorDescription?: string;
        isMainFrame?: boolean;
      };
      if (ev.errorCode === -3 || ev.isMainFrame === false) return;
      onPatch(tab.id, {
        loading: false,
        loadError:
          ev.errorDescription ||
          t(
            language,
            '页面加载失败，请检查地址或服务状态。',
            'Failed to load page.',
          ),
      });
    };

    view.addEventListener('did-start-loading', onStart);
    view.addEventListener('did-stop-loading', onStop);
    view.addEventListener('did-navigate', onNavigate);
    view.addEventListener('did-navigate-in-page', onNavigate);
    view.addEventListener('page-title-updated', onTitle);
    view.addEventListener('did-fail-load', onFail);
    return () => {
      view.removeEventListener('did-start-loading', onStart);
      view.removeEventListener('did-stop-loading', onStop);
      view.removeEventListener('did-navigate', onNavigate);
      view.removeEventListener('did-navigate-in-page', onNavigate);
      view.removeEventListener('page-title-updated', onTitle);
      view.removeEventListener('did-fail-load', onFail);
    };
  }, [useElectronWebview, tab.id, language, onPatch]);

  return (
    <div
      className={`wbr-tab-surface${active ? '' : ' is-hidden'}`}
      data-browser-tab-id={tab.id}
    >
      {useElectronWebview ? (
        createElement('webview', {
          ref: (node: ElectronWebViewElement | null) => {
            wvRef.current = node;
            onRegisterNode(tab.id, node);
          },
          className: 'wbr-webview',
          src: tab.sourceUrl,
          partition: 'persist:harnessless-browser',
        })
      ) : (
        <iframe
          ref={node => onRegisterNode(tab.id, node)}
          className="wbr-webview"
          src={tab.sourceUrl}
          title={tab.title || tab.url}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          onLoad={() => onPatch(tab.id, {loading: false})}
        />
      )}
    </div>
  );
}

export function WorkspaceBrowserPane(
  props: WorkspaceBrowserPaneProps,
): ReactElement {
  return <ProjectBrowser key={props.projectKey} {...props} />;
}
function ProjectBrowser({
  projectKey,
  language,
  initialUrl,
  quickUrls,
}: WorkspaceBrowserPaneProps): ReactElement {
  const tabsKey = STORAGE_KEY + ':' + projectKey;
  const activeKey = ACTIVE_KEY + ':' + projectKey;
  const address = useRef<HTMLInputElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const [lastClosed, setLastClosed] = useState<BrowserTabState>();
  const moveFrom = useRef<string | null>(null);
  const [tabs, setTabs] = useState<readonly BrowserTabState[]>(() => {
    if (initialUrl?.trim()) {
      return [createEmptyTab('btab-1', normalizeBrowserAddress(initialUrl))];
    }
    try {
      const saved = window.sessionStorage.getItem(tabsKey);
      if (saved) {
        const parsed = JSON.parse(saved) as Array<{
          id?: string;
          url?: string;
          title?: string;
        }>;
        if (Array.isArray(parsed) && parsed.length > 0) {
          const ids = new Set<string>();
          return parsed.slice(0, MAX_TABS).map((item, index) => {
            const candidate = typeof item?.id === 'string' ? item.id : '';
            const id =
              candidate && !ids.has(candidate)
                ? candidate
                : 'restored-' + index;
            ids.add(id);
            const savedUrl =
              typeof item?.url === 'string' && /^https?:\/\//i.test(item.url)
                ? item.url
                : '';
            return {
              ...createEmptyTab(id, savedUrl),
              title: typeof item?.title === 'string' ? item.title : '',
            };
          });
        }
      }
    } catch {
      // Ignore storage error.
    }
    return [createEmptyTab('btab-1')];
  });
  const [activeTabId, setActiveTabId] = useState<string>(() => {
    try {
      const stored = window.sessionStorage.getItem(activeKey);
      if (stored && tabs.some(tab => tab.id === stored)) {
        return stored;
      }
    } catch {
      // Storage is optional.
    }
    return tabs[0]?.id ?? 'btab-1';
  });
  const nodeMapRef = useRef(
    new Map<string, ElectronWebViewElement | HTMLIFrameElement>(),
  );
  const useElectronWebview = useMemo(() => isElectronRenderer(), []);

  const activeTab = useMemo(
    () => tabs.find(tb => tb.id === activeTabId) ?? tabs[0]!,
    [tabs, activeTabId],
  );

  useEffect(() => {
    try {
      window.sessionStorage.setItem(
        tabsKey,
        JSON.stringify(
          tabs.map(tb => ({id: tb.id, url: tb.url, title: tb.title})),
        ),
      );
    } catch {
      // Ignore storage quota.
    }
  }, [tabs, tabsKey]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(activeKey, activeTab.id);
    } catch {
      // Storage is optional.
    }
    const tab = strip.current?.querySelector('[data-active="true"]');
    tab?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  }, [activeTab.id, activeKey]);

  const patchTab = useCallback(
    (tabId: string, patch: Partial<BrowserTabState>) => {
      setTabs(prev =>
        prev.map(tb =>
          tb.id !== tabId
            ? tb
            : {
                ...tb,
                ...patch,
                ...(patch.url !== undefined &&
                !tb.editing &&
                patch.draftUrl === undefined
                  ? {draftUrl: patch.url}
                  : {}),
              },
        ),
      );
    },
    [],
  );

  const registerNode = useCallback(
    (
      tabId: string,
      node: ElectronWebViewElement | HTMLIFrameElement | null,
    ) => {
      if (node) nodeMapRef.current.set(tabId, node);
      else nodeMapRef.current.delete(tabId);
    },
    [],
  );

  const navigateTabTo = useCallback(
    (tabId: string, raw: string) => {
      const next = normalizeBrowserAddress(raw);
      if (!next) return;
      if (nodeMapRef.current.get(tabId)?.src === next) {
        const node = nodeMapRef.current.get(tabId);
        if (node && 'reload' in node) {
          node.reload();
        } else if (node) {
          node.src = next;
        }
      }
      patchTab(tabId, {
        url: next,
        sourceUrl: next,
        draftUrl: next,
        editing: false,
        loadError: '',
        loading: true,
      });
    },
    [patchTab],
  );

  const handleAddTab = () => {
    if (tabs.length >= MAX_TABS) {
      return;
    }
    const id = crypto.randomUUID();
    setTabs(current => [...current, createEmptyTab(id)]);
    setActiveTabId(id);
    address.current?.focus();
  };

  const handleCloseTab = (tabId: string) => {
    const index = tabs.findIndex(tab => tab.id === tabId);
    const closing = tabs[index];
    if (!closing) {
      return;
    }
    setLastClosed(closing);
    const next = tabs.filter(tab => tab.id !== tabId);
    if (!next.length) {
      next.push(createEmptyTab(crypto.randomUUID()));
    }
    setTabs(next);
    if (activeTab.id === tabId) {
      setActiveTabId((next[index] ?? next[index - 1] ?? next[0])!.id);
    }
  };

  const chooseTab = (id: string) => {
    setActiveTabId(id);
    if (menu.current) {
      menu.current.open = false;
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    navigateTabTo(activeTab.id, activeTab.draftUrl);
  };

  const activeNode = nodeMapRef.current.get(activeTab.id);

  const canStop = useElectronWebview && activeTab.loading;
  const handleReloadOrStop = () => {
    if (!activeTab.url) return;
    if (useElectronWebview && activeNode && 'reload' in activeNode) {
      try {
        if (activeTab.loading) activeNode.stop();
        else activeNode.reload();
      } catch {
        // Ignore before attach.
      }
      return;
    }
    if (!activeTab.loading && activeNode && 'src' in activeNode) {
      activeNode.src = activeTab.url;
    }
  };

  return (
    <div
      className="wbr-shell"
      data-testid="workspace-browser-pane"
      data-loading={activeTab.loading ? 'true' : undefined}
    >
      <div className="wbr-tabbar">
        <div
          className="wbr-tabs"
          ref={strip}
          role="tablist"
          aria-label={t(language, '浏览器标签页', 'Browser tabs')}
        >
          {tabs.map(tab => {
            const isActive = tab.id === activeTab.id;
            const label = shortTabTitle(tab, language);
            return (
              <div
                key={tab.id}
                className="wbr-tab"
                data-active={isActive ? 'true' : undefined}
                data-testid="browser-tab"
                draggable
                onDragStart={event => {
                  moveFrom.current = tab.id;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', label);
                }}
                onDragEnd={() => {
                  moveFrom.current = null;
                }}
                onDragOver={event => {
                  if (moveFrom.current) {
                    event.preventDefault();
                  }
                }}
                onDrop={event => {
                  event.preventDefault();
                  const from = moveFrom.current;
                  moveFrom.current = null;
                  if (!from || from === tab.id) {
                    return;
                  }
                  setTabs(current => {
                    const moved = current.find(item => item.id === from);
                    if (!moved) {
                      return current;
                    }
                    const next = current.filter(item => item.id !== from);
                    next.splice(
                      current.findIndex(item => item.id === tab.id),
                      0,
                      moved,
                    );
                    return next;
                  });
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  onKeyDown={event => {
                    const index = tabs.indexOf(tab);
                    const step =
                      event.key === 'ArrowRight'
                        ? 1
                        : event.key === 'ArrowLeft'
                          ? -1
                          : 0;
                    if (event.key === 'Delete') {
                      handleCloseTab(tab.id);
                    } else if (step) {
                      event.preventDefault();
                      const next = (index + step + tabs.length) % tabs.length;
                      const target = tabs[next];
                      if (target) {
                        chooseTab(target.id);
                      }
                      strip.current
                        ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                        [next]?.focus();
                    }
                  }}
                  className="wbr-tab-select"
                  title={tab.url || label}
                  onClick={() => setActiveTabId(tab.id)}
                >
                  <Globe
                    size={12.5}
                    aria-hidden="true"
                    style={{flex: 'none'}}
                  />
                  <span className="wbr-tab-title">{label}</span>
                </button>
                <button
                  type="button"
                  className="wbr-tab-close"
                  aria-label={t(language, `关闭 ${label}`, `Close ${label}`)}
                  onClick={() => handleCloseTab(tab.id)}
                >
                  <X size={11.5} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className="wbr-icon-btn"
          data-testid="browser-new-tab"
          title={t(language, '新建标签页', 'New tab')}
          aria-label={t(language, '新建标签页', 'New tab')}
          onClick={handleAddTab}
          disabled={tabs.length >= MAX_TABS}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
        {tabs.length > 1 || lastClosed ? (
          <details className="wbr-tab-menu" ref={menu}>
            <summary
              className="wbr-icon-btn"
              aria-label={t(language, '所有标签页', 'All tabs')}
            >
              <MoreHorizontal size={15} />
            </summary>
            <div className="wbr-tab-menu-items">
              {tabs.map(tab => (
                <button
                  type="button"
                  key={tab.id}
                  onClick={() => chooseTab(tab.id)}
                  aria-current={tab.id === activeTab.id || undefined}
                >
                  {shortTabTitle(tab, language)}
                </button>
              ))}
              {lastClosed && tabs.length < MAX_TABS ? (
                <button
                  type="button"
                  onClick={() => {
                    const reopened = {
                      ...createEmptyTab(lastClosed.id, lastClosed.url),
                      title: lastClosed.title,
                    };
                    setTabs(current => [...current, reopened]);
                    setLastClosed(undefined);
                    chooseTab(reopened.id);
                  }}
                >
                  {t(language, '恢复关闭的标签页', 'Reopen closed tab')}
                </button>
              ) : null}
            </div>
          </details>
        ) : null}
      </div>

      <div className="wbr-toolbar">
        <div className="wbr-nav-group">
          <button
            type="button"
            className="wbr-icon-btn"
            disabled={!activeTab.canBack}
            aria-label={t(language, '后退', 'Back')}
            title={t(language, '后退', 'Back')}
            onClick={() => {
              if (activeNode && 'goBack' in activeNode) activeNode.goBack();
            }}
          >
            <ArrowLeft size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wbr-icon-btn"
            disabled={!activeTab.canForward}
            aria-label={t(language, '前进', 'Forward')}
            title={t(language, '前进', 'Forward')}
            onClick={() => {
              if (activeNode && 'goForward' in activeNode)
                activeNode.goForward();
            }}
          >
            <ArrowRight size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wbr-icon-btn"
            disabled={
              !activeTab.url || (!useElectronWebview && activeTab.loading)
            }
            aria-label={
              canStop
                ? t(language, '停止加载', 'Stop')
                : t(language, '刷新', 'Reload')
            }
            title={
              canStop
                ? t(language, '停止加载', 'Stop')
                : t(language, '刷新', 'Reload')
            }
            onClick={handleReloadOrStop}
          >
            {canStop ? (
              <X size={14} aria-hidden="true" />
            ) : (
              <RotateCw size={13.5} aria-hidden="true" />
            )}
          </button>
        </div>

        <form className="wbr-address-form" onSubmit={handleSubmit}>
          <Globe size={13} className="wbr-address-icon" aria-hidden="true" />
          <input
            ref={address}
            type="text"
            className="wbr-address-input"
            data-testid="workspace-browser-url"
            value={activeTab.draftUrl}
            onChange={e =>
              patchTab(activeTab.id, {draftUrl: e.target.value, editing: true})
            }
            onKeyDown={e => {
              if (e.key === 'Escape') {
                patchTab(activeTab.id, {
                  draftUrl: activeTab.url,
                  editing: false,
                });
              }
            }}
            placeholder={t(
              language,
              '输入网址或 localhost:端口…',
              'Enter URL or localhost:port…',
            )}
            aria-label={t(language, '浏览器地址栏', 'Browser URL')}
          />
        </form>

        {activeTab.url ? (
          <button
            type="button"
            className="wbr-icon-btn"
            aria-label={t(
              language,
              '在系统浏览器打开',
              'Open in external browser',
            )}
            title={t(language, '在系统浏览器打开', 'Open externally')}
            onClick={() =>
              window.open(activeTab.url, '_blank', 'noopener,noreferrer')
            }
          >
            <ExternalLink size={13.5} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {activeTab.loadError ? (
        <div className="wbr-error-banner" role="alert">
          <span>{activeTab.loadError}</span>
          <button
            type="button"
            className="wbr-error-retry"
            onClick={handleReloadOrStop}
          >
            {t(language, '重试', 'Retry')}
          </button>
        </div>
      ) : null}

      <div className="wbr-viewport">
        {tabs
          .filter(tb => Boolean(tb.url))
          .map(tb => (
            <BrowserTabWebview
              key={tb.id}
              tab={tb}
              active={tb.id === activeTab.id}
              useElectronWebview={useElectronWebview}
              language={language}
              onRegisterNode={registerNode}
              onPatch={patchTab}
            />
          ))}

        {!activeTab.url ? (
          <div className="wbr-blank">
            <button type="button" onClick={() => address.current?.focus()}>
              <Globe size={16} />
              {t(language, '输入网址', 'Enter a URL')}
            </button>
            {quickUrls?.map(link => (
              <button
                type="button"
                key={link.url}
                onClick={() => navigateTabTo(activeTab.id, link.url)}
              >
                {link.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
