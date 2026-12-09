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
  Home,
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
  readonly draftUrl: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canBack: boolean;
  readonly canForward: boolean;
  readonly loadError: string;
}

const STORAGE_KEY = 'harnessless.right_browser.tabs.v1';

function normalizeBrowserAddress(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^:\d{2,5}(\/.*)?$/.test(trimmed)) {
    return `http://localhost${trimmed}`;
  }
  if (
    /^(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d+)?(\/.*)?$/i.test(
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

const DEFAULT_BOOKMARKS: readonly {
  readonly label: string;
  readonly url: string;
}[] = [
  {label: 'localhost:3000', url: 'http://localhost:3000'},
  {label: 'localhost:5173', url: 'http://localhost:5173'},
  {label: 'GitHub', url: 'https://github.com'},
  {label: 'MDN Docs', url: 'https://developer.mozilla.org'},
];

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
    if (!useElectronWebview || !tab.url) return;
    const view = wvRef.current;
    if (!view) return;
    const syncNav = () => {
      try {
        onPatch(tab.id, {
          canBack: view.canGoBack(),
          canForward: view.canGoForward(),
          title: view.getTitle() || tab.title,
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
      const ev = e as Event & {url?: string};
      onPatch(tab.id, {
        ...(ev.url ? {draftUrl: ev.url} : {}),
      });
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
  }, [useElectronWebview, tab.id, tab.url, tab.title, language, onPatch]);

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
          src: tab.url,
          partition: 'persist:harnessless-browser',
          allowpopups: 'false',
        })
      ) : (
        <iframe
          ref={node => onRegisterNode(tab.id, node)}
          className="wbr-webview"
          src={tab.url}
          title={tab.title || tab.url}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          onLoad={() => onPatch(tab.id, {loading: false})}
        />
      )}
    </div>
  );
}

export function WorkspaceBrowserPane({
  language,
  initialUrl,
  quickUrls,
}: WorkspaceBrowserPaneProps): ReactElement {
  const nextTabSeq = useRef(2);
  const [tabs, setTabs] = useState<readonly BrowserTabState[]>(() => {
    if (initialUrl?.trim()) {
      return [createEmptyTab('btab-1', normalizeBrowserAddress(initialUrl))];
    }
    try {
      const saved = window.sessionStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Array<{
          id?: string;
          url?: string;
          title?: string;
        }>;
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.slice(0, 12).map((item, idx) => ({
            ...createEmptyTab(item.id || `btab-${idx + 1}`, item.url || ''),
            title: item.title || '',
          }));
        }
      }
    } catch {
      // Ignore storage error.
    }
    return [createEmptyTab('btab-1')];
  });
  const [activeTabId, setActiveTabId] = useState<string>(
    () => tabs[0]?.id ?? 'btab-1',
  );
  const nodeMapRef = useRef(
    new Map<string, ElectronWebViewElement | HTMLIFrameElement>(),
  );
  const useElectronWebview = useMemo(() => isElectronRenderer(), []);
  const bookmarks = quickUrls?.length ? quickUrls : DEFAULT_BOOKMARKS;

  const activeTab = useMemo(
    () => tabs.find(tb => tb.id === activeTabId) ?? tabs[0]!,
    [tabs, activeTabId],
  );

  useEffect(() => {
    try {
      window.sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(
          tabs.map(tb => ({id: tb.id, url: tb.url, title: tb.title})),
        ),
      );
    } catch {
      // Ignore storage quota.
    }
  }, [tabs]);

  const patchTab = useCallback(
    (tabId: string, patch: Partial<BrowserTabState>) => {
      setTabs(prev =>
        prev.map(tb => (tb.id === tabId ? {...tb, ...patch} : tb)),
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
      patchTab(tabId, {
        url: next,
        draftUrl: next,
        loadError: '',
        loading: true,
      });
    },
    [patchTab],
  );

  const handleAddTab = () => {
    const id = `btab-${nextTabSeq.current++}`;
    setTabs(prev => [...prev, createEmptyTab(id)]);
    setActiveTabId(id);
  };

  const handleCloseTab = (tabId: string) => {
    if (tabs.length <= 1) {
      patchTab(tabId, {
        url: '',
        draftUrl: '',
        title: '',
        loadError: '',
        loading: false,
        canBack: false,
        canForward: false,
      });
      return;
    }
    const idx = tabs.findIndex(tb => tb.id === tabId);
    const nextTabs = tabs.filter(tb => tb.id !== tabId);
    setTabs(nextTabs);
    if (activeTabId === tabId) {
      const fallback = nextTabs[Math.max(0, idx - 1)] ?? nextTabs[0]!;
      setActiveTabId(fallback.id);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    navigateTabTo(activeTab.id, activeTab.draftUrl);
  };

  const activeNode = nodeMapRef.current.get(activeTab.id);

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
    if (activeNode && 'src' in activeNode) {
      activeNode.src = activeTab.url;
    }
  };

  return (
    <div
      className="wbr-shell"
      data-testid="workspace-browser-pane"
      data-loading={activeTab.loading ? 'true' : undefined}
    >
      <div
        className="wbr-tabbar"
        role="tablist"
        aria-label={t(language, '浏览器标签页', 'Browser tabs')}
      >
        <div className="wbr-tabs">
          {tabs.map(tab => {
            const isActive = tab.id === activeTab.id;
            const label = shortTabTitle(tab, language);
            return (
              <div
                key={tab.id}
                className="wbr-tab"
                data-active={isActive ? 'true' : undefined}
                data-testid="browser-tab"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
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
        >
          <Plus size={14} aria-hidden="true" />
        </button>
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
            disabled={!activeTab.url}
            aria-label={
              activeTab.loading
                ? t(language, '停止加载', 'Stop')
                : t(language, '刷新', 'Reload')
            }
            title={
              activeTab.loading
                ? t(language, '停止加载', 'Stop')
                : t(language, '刷新', 'Reload')
            }
            onClick={handleReloadOrStop}
          >
            {activeTab.loading ? (
              <X size={14} aria-hidden="true" />
            ) : (
              <RotateCw size={13.5} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className="wbr-icon-btn"
            aria-label={t(language, '主页', 'Home')}
            title={t(language, '浏览器起始页', 'Browser Home')}
            onClick={() =>
              patchTab(activeTab.id, {
                url: '',
                draftUrl: '',
                title: '',
                loadError: '',
                loading: false,
                canBack: false,
                canForward: false,
              })
            }
          >
            <Home size={13.5} aria-hidden="true" />
          </button>
        </div>

        <form className="wbr-address-form" onSubmit={handleSubmit}>
          <Globe size={13} className="wbr-address-icon" aria-hidden="true" />
          <input
            type="text"
            className="wbr-address-input"
            data-testid="workspace-browser-url"
            value={activeTab.draftUrl}
            onChange={e => patchTab(activeTab.id, {draftUrl: e.target.value})}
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
          <div className="wbr-start">
            <div className="wbr-start-head">
              <Globe size={18} aria-hidden="true" />
              <span>{t(language, '工作区浏览器', 'Workspace Browser')}</span>
            </div>
            <p className="wbr-start-desc">
              {t(
                language,
                '在右侧栏多标签预览本地开发服务、交互原型或参考网页。',
                'Preview local dev servers, prototypes, or docs across multiple tabs in the right pane.',
              )}
            </p>
            <div className="wbr-bookmarks">
              {bookmarks.map(bm => (
                <button
                  key={bm.url}
                  type="button"
                  className="wbr-bookmark-btn"
                  onClick={() => navigateTabTo(activeTab.id, bm.url)}
                >
                  <span className="wbr-bookmark-label">{bm.label}</span>
                  <span className="wbr-bookmark-url">{bm.url}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
