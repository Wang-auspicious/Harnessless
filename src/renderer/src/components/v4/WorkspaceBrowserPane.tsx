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

const STORAGE_KEY = 'harnessless.right_browser.url';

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

const DEFAULT_BOOKMARKS: readonly {
  readonly label: string;
  readonly url: string;
}[] = [
  {label: 'localhost:3000', url: 'http://localhost:3000'},
  {label: 'localhost:5173', url: 'http://localhost:5173'},
  {label: 'GitHub', url: 'https://github.com'},
  {label: 'MDN Docs', url: 'https://developer.mozilla.org'},
];

export function WorkspaceBrowserPane({
  language,
  initialUrl,
  quickUrls,
}: WorkspaceBrowserPaneProps): ReactElement {
  const [currentUrl, setCurrentUrl] = useState<string>(() => {
    if (initialUrl?.trim()) return normalizeBrowserAddress(initialUrl);
    try {
      return window.sessionStorage.getItem(STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [addressDraft, setAddressDraft] = useState<string>(currentUrl);
  const [pageTitle, setPageTitle] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [canBack, setCanBack] = useState<boolean>(false);
  const [canForward, setCanForward] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string>('');
  const webviewRef = useRef<ElectronWebViewElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const useElectronWebview = useMemo(() => isElectronRenderer(), []);

  const bookmarks = useMemo(() => {
    const merged: {readonly label: string; readonly url: string}[] = [];
    const seen = new Set<string>();
    for (const item of [...(quickUrls ?? []), ...DEFAULT_BOOKMARKS]) {
      const normalized = normalizeBrowserAddress(item.url);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      merged.push({label: item.label, url: normalized});
    }
    return merged;
  }, [quickUrls]);

  const navigateTo = useCallback((raw: string) => {
    const target = normalizeBrowserAddress(raw);
    if (!target) return;
    setLoadError('');
    setCurrentUrl(target);
    setAddressDraft(target);
    try {
      window.sessionStorage.setItem(STORAGE_KEY, target);
    } catch {
      // Ignore restricted sessionStorage.
    }
  }, []);

  useEffect(() => {
    if (!useElectronWebview) return;
    const view = webviewRef.current;
    if (!view) return;
    const syncNav = () => {
      try {
        setCanBack(view.canGoBack());
        setCanForward(view.canGoForward());
        const nextUrl = view.getURL();
        if (nextUrl && nextUrl !== 'about:blank') {
          setAddressDraft(nextUrl);
          try {
            window.sessionStorage.setItem(STORAGE_KEY, nextUrl);
          } catch {
            // Ignore.
          }
        }
      } catch {
        // Webview not yet attached.
      }
    };
    const onStart = () => {
      setLoading(true);
      setLoadError('');
    };
    const onStop = () => {
      setLoading(false);
      syncNav();
    };
    const onNavigate = (e: Event) => {
      const ev = e as Event & {url?: string};
      if (ev.url) {
        setAddressDraft(ev.url);
      }
      syncNav();
    };
    const onTitle = (e: Event) => {
      const ev = e as Event & {title?: string};
      if (ev.title) setPageTitle(ev.title);
    };
    const onFail = (e: Event) => {
      const ev = e as Event & {
        errorCode?: number;
        errorDescription?: string;
        isMainFrame?: boolean;
      };
      // -3 is ERR_ABORTED (normal when quickly redirecting)
      if (ev.errorCode === -3 || ev.isMainFrame === false) return;
      setLoading(false);
      setLoadError(
        ev.errorDescription ||
          t(
            language,
            '页面加载失败，请检查地址或服务状态。',
            'Failed to load page.',
          ),
      );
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
  }, [useElectronWebview, currentUrl, language]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    navigateTo(addressDraft);
  };

  const handleReloadOrStop = () => {
    if (useElectronWebview && webviewRef.current) {
      try {
        if (loading) webviewRef.current.stop();
        else webviewRef.current.reload();
      } catch {
        // Ignore before attach.
      }
      return;
    }
    if (iframeRef.current && currentUrl) {
      iframeRef.current.src = currentUrl;
    }
  };

  const handleGoHome = () => {
    setCurrentUrl('');
    setAddressDraft('');
    setPageTitle('');
    setLoadError('');
    setLoading(false);
    setCanBack(false);
    setCanForward(false);
    try {
      window.sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore.
    }
  };

  return (
    <div
      className="wbr-shell"
      data-testid="workspace-browser-pane"
      data-loading={loading ? 'true' : undefined}
    >
      <div className="wbr-toolbar">
        <div className="wbr-nav-group">
          <button
            type="button"
            className="wbr-icon-btn"
            disabled={!canBack}
            aria-label={t(language, '后退', 'Back')}
            title={t(language, '后退', 'Back')}
            onClick={() => webviewRef.current?.goBack()}
          >
            <ArrowLeft size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wbr-icon-btn"
            disabled={!canForward}
            aria-label={t(language, '前进', 'Forward')}
            title={t(language, '前进', 'Forward')}
            onClick={() => webviewRef.current?.goForward()}
          >
            <ArrowRight size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wbr-icon-btn"
            disabled={!currentUrl}
            aria-label={
              loading
                ? t(language, '停止加载', 'Stop')
                : t(language, '刷新', 'Reload')
            }
            title={
              loading
                ? t(language, '停止加载', 'Stop')
                : t(language, '刷新', 'Reload')
            }
            onClick={handleReloadOrStop}
          >
            {loading ? (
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
            onClick={handleGoHome}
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
            value={addressDraft}
            onChange={e => setAddressDraft(e.target.value)}
            placeholder={t(
              language,
              '输入网址或 localhost:端口…',
              'Enter URL or localhost:port…',
            )}
            aria-label={t(language, '浏览器地址栏', 'Browser URL')}
          />
        </form>

        {currentUrl ? (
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
              window.open(currentUrl, '_blank', 'noopener,noreferrer')
            }
          >
            <ExternalLink size={13.5} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {loadError ? (
        <div className="wbr-error-banner" role="alert">
          <span>{loadError}</span>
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
        {!currentUrl ? (
          <div className="wbr-empty">
            <div className="wbr-empty-head">
              <Globe size={20} aria-hidden="true" />
              <strong>
                {t(language, '工作区浏览器', 'Workspace Browser')}
              </strong>
            </div>
            <p className="wbr-empty-desc">
              {t(
                language,
                '在右侧栏直接预览本地开发服务、交互原型或参考网页。',
                'Preview local dev servers, prototypes, or docs right inside the workspace.',
              )}
            </p>
            <div className="wbr-bookmarks">
              {bookmarks.map(item => (
                <button
                  key={item.url}
                  type="button"
                  className="wbr-bookmark-btn"
                  data-testid={`wbr-bookmark-${item.label}`}
                  onClick={() => navigateTo(item.url)}
                >
                  <span className="wbr-bookmark-label">{item.label}</span>
                  <span className="wbr-bookmark-url">{item.url}</span>
                </button>
              ))}
            </div>
          </div>
        ) : useElectronWebview ? (
          createElement('webview', {
            ref: webviewRef,
            src: currentUrl,
            className: 'wbr-webview',
            partition: 'persist:harnessless-browser',
            'aria-label': pageTitle || currentUrl,
          })
        ) : (
          <iframe
            ref={iframeRef}
            className="wbr-webview"
            src={currentUrl}
            title={pageTitle || currentUrl}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          />
        )}
      </div>
    </div>
  );
}
