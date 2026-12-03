import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
import {useEffect, useState, type ReactElement} from 'react';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../src/engines/local-cli-discovery.ts';
import type {
  AppCategory,
  AppIntegrationRecord,
} from '../../../../src/shared/workspace-suite-types.ts';
import {
  fetchApps,
  updateAppIntegration,
} from '../../api/workspace-suite-client.ts';
import {
  AgentBrandIcon,
  AppBrandIcon,
  normalizeVendorBrand,
  type AppBrandId,
} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import type {SettingsPageId} from './SettingsModal.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface AppLibraryViewProps {
  readonly detectedClis: readonly DiscoveredLocalCli[];
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onLaunchCliTerminal: (
    cliId: LocalCliId | 'shell',
    opts?: {readonly model?: string; readonly title?: string},
  ) => void;
  readonly onOpenSettings: (page?: SettingsPageId) => void;
  readonly onBackToChat: () => void;
}

const APP_BRAND_SET = new Set<string>([
  'github',
  'linear',
  'slack',
  'figma',
  'vscode',
  'cursor',
  'antigravity',
]);

const CATEGORIES: readonly {
  readonly id: 'all' | AppCategory;
  readonly zh: string;
  readonly en: string;
}[] = [
  {id: 'all', zh: '全部应用与连接器', en: 'All Apps & MCP'},
  {id: 'cli', zh: '本机模型 CLI', en: 'Local Model CLIs'},
  {id: 'mcp', zh: 'MCP 工具站', en: 'MCP Servers'},
  {id: 'vcs', zh: '代码托管', en: 'VCS'},
  {id: 'issues', zh: '项目追踪', en: 'Issues'},
  {id: 'ide', zh: '本地 IDE', en: 'IDEs'},
  {id: 'comms', zh: '团队通信', en: 'Comms'},
  {id: 'design', zh: '原型设计', en: 'Design'},
];

export function AppLibraryView({
  detectedClis,
  language,
  theme,
  onLaunchCliTerminal,
  onOpenSettings,
  onBackToChat,
}: AppLibraryViewProps): ReactElement {
  const [apps, setApps] = useState<AppIntegrationRecord[]>([]);
  const [category, setCategory] = useState<'all' | AppCategory>('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    void fetchApps().then(res => setApps(res.apps));
  }, []);

  const filteredApps = apps.filter(a => {
    if (category !== 'all' && a.category !== category) return false;
    if (query.trim()) {
      const q = query.toLowerCase();
      return (
        a.name.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const handleToggleApp = async (app: AppIntegrationRecord): Promise<void> => {
    const res = await updateAppIntegration(app.id, {connected: !app.connected});
    setApps(prev => prev.map(x => (x.id === app.id ? res.app : x)));
  };

  return (
    <section className="suite-page" data-testid="app-library-view">
      <header className="suite-header">
        <div className="ws-page-title-group">
          <button
            type="button"
            className="ws-back-icon-btn"
            title={t(language, '返回主对话', 'Back to Master Agent')}
            onClick={onBackToChat}
          >
            <CdsIcon name="CommandLinePrompt" size="small" />
          </button>
          <h1>{t(language, '应用与 MCP 市场', 'App Library')}</h1>
        </div>

        <div className="suite-quick-actions">
          <QuickChatToolbarSlot />
        </div>
      </header>

      <div className="suite-subbar">
        <div className="ws-subbar-tabs">
          <button
            type="button"
            className={`suite-tab-btn ${category === 'all' ? 'is-active' : ''}`}
            onClick={() => setCategory('all')}
          >
            <span>{t(language, '全部应用', 'All apps')}</span>
            <span className="ws-tab-count">
              {apps.length + detectedClis.length}
            </span>
          </button>
          <button
            type="button"
            className={`suite-tab-btn ${category === 'cli' ? 'is-active' : ''}`}
            onClick={() => setCategory('cli')}
          >
            <span>{t(language, '本机 CLI', 'Local CLIs')}</span>
            <span className="ws-tab-count">
              {detectedClis.filter(c => c.available).length}
            </span>
          </button>
          <span className="ws-subbar-stat">
            {t(language, '已连接', 'Connected')}{' '}
            {apps.filter(a => a.connected).length}
          </span>
        </div>

        <div className="ws-subbar-right">
          <label className="wb-search ws-subbar-search">
            <CdsIcon name="Search" size="xs" />
            <input
              type="search"
              placeholder={t(language, '搜索应用或 CLI…', 'Search apps…')}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() =>
              onLaunchCliTerminal('shell', {title: 'Workspace Shell'})
            }
          >
            {t(language, '原生终端', 'Open Shell')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => onOpenSettings('connectors')}
          >
            {t(language, '连接设置', 'Settings')}
          </button>
        </div>
      </div>

      <div className="suite-body ws-apps-body">
        <div className="ws-pill-filter-row">
          {CATEGORIES.map(c => (
            <button
              key={c.id}
              type="button"
              className={`ws-pill-chip ${category === c.id ? 'is-active' : ''}`}
              onClick={() => setCategory(c.id)}
            >
              {language === 'zh-CN' ? c.zh : c.en}
            </button>
          ))}
        </div>

        {category === 'all' || category === 'cli' ? (
          <div>
            <div className="ws-section-kicker">
              {t(language, '本机模型 CLI', 'Local Model CLIs')}
            </div>
            <div className="ws-apps-grid">
              {detectedClis.map(cli => (
                <div key={cli.id} className="ws-app-card">
                  <div className="ws-app-card-top">
                    <div className="ws-app-card-ident">
                      <span className="ws-app-icon-box">
                        <AgentBrandIcon
                          kernelId={normalizeVendorBrand(cli.id)}
                          theme={theme}
                          size={19}
                        />
                      </span>
                      <strong className="ws-app-name">{cli.label}</strong>
                      <span
                        className={`suite-pill ${cli.available && cli.authReady ? 'is-ok' : cli.available ? 'is-warn' : ''}`}
                      >
                        {cli.available && cli.authReady
                          ? t(language, '已就绪', 'Ready')
                          : cli.available
                            ? t(language, '已安装', 'Installed')
                            : t(language, '未安装', 'Missing')}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={`ws-app-action-btn ${cli.available ? 'is-connected' : ''}`}
                      disabled={!cli.available}
                      onClick={() =>
                        onLaunchCliTerminal(cli.id, {
                          model: cli.defaultModel || undefined,
                          title: cli.label,
                        })
                      }
                    >
                      {t(language, '终端', 'Launch')}
                    </button>
                  </div>
                  <div className="ws-app-card-sub">
                    {cli.defaultModel || cli.command}
                  </div>
                  <div className="ws-app-card-desc">
                    {cli.authNote || cli.resolvedPath || cli.command}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <div>
          <div className="ws-section-kicker">
            {t(language, '研发工具与 MCP 连接器', 'Integrations & MCP')}
          </div>
          <div className="ws-apps-grid">
            {filteredApps.map(app => (
              <div key={app.id} className="ws-app-card">
                <div className="ws-app-card-top">
                  <div className="ws-app-card-ident">
                    <span className="ws-app-icon-box">
                      {APP_BRAND_SET.has(app.iconKey) ? (
                        <AppBrandIcon
                          app={app.iconKey as AppBrandId}
                          theme={theme}
                          size={19}
                        />
                      ) : (
                        <AgentBrandIcon
                          kernelId={normalizeVendorBrand(app.iconKey)}
                          theme={theme}
                          size={19}
                        />
                      )}
                    </span>
                    <strong className="ws-app-name">{app.name}</strong>
                    {app.essential ? (
                      <span className="suite-pill">Essential</span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className={`ws-app-action-btn ${app.connected ? 'is-connected' : ''}`}
                    onClick={() => void handleToggleApp(app)}
                  >
                    {app.connected
                      ? t(language, '✓ 已连接', '✓ Connected')
                      : t(language, '连接', 'Connect')}
                  </button>
                </div>
                <div className="ws-app-card-sub">{app.configSummary}</div>
                <div className="ws-app-card-desc">{app.description}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
