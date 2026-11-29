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
        <div style={{display: 'flex', alignItems: 'center', gap: 10}}>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={onBackToChat}
          >
            <CdsIcon name="ArrowLeft" size="xs" />
            <span>{t(language, '主对话', 'Agents')}</span>
          </button>
          <strong style={{fontSize: 15}}>
            {t(
              language,
              '应用与 MCP 集成市场 App Library',
              'App Library & Local CLIs',
            )}
          </strong>
        </div>

        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          <QuickChatToolbarSlot />
          <input
            type="search"
            className="suite-input"
            placeholder={t(
              language,
              '搜索 GitHub、Linear、MCP、CLI…',
              'Search apps, MCPs, CLIs…',
            )}
            value={query}
            onChange={e => setQuery(e.target.value)}
            style={{width: 220}}
          />
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() =>
              onLaunchCliTerminal('shell', {title: 'Workspace Shell'})
            }
          >
            {t(language, '打开原生终端', 'Open Shell')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => onOpenSettings('connectors')}
          >
            {t(language, '高级连接设置', 'Connector Settings')}
          </button>
        </div>
      </header>

      <div className="suite-subbar">
        <div style={{display: 'flex', gap: 4, flexWrap: 'wrap'}}>
          {CATEGORIES.map(c => (
            <button
              key={c.id}
              type="button"
              className={`suite-tab-btn ${category === c.id ? 'is-active' : ''}`}
              onClick={() => setCategory(c.id)}
            >
              {language === 'zh-CN' ? c.zh : c.en}
            </button>
          ))}
        </div>
        <span style={{fontSize: 11.5, color: 'var(--cds-ink-muted)'}}>
          {apps.filter(a => a.connected).length}{' '}
          {t(language, '个已连接', 'connected')} ·{' '}
          {detectedClis.filter(c => c.available).length}{' '}
          {t(language, '个本机 CLI 就绪', 'local CLIs detected')}
        </span>
      </div>

      <div
        className="suite-body"
        style={{display: 'flex', flexDirection: 'column', gap: 20}}
      >
        {/* Detected Native Local CLIs (Zero-config ConPTY launch) */}
        {category === 'all' || category === 'cli' ? (
          <div>
            <div style={{fontSize: 12.5, fontWeight: 600, marginBottom: 10}}>
              {t(
                language,
                '本机已发现模型 CLI（点击直接拉起原生 ConPTY 终端）',
                'Detected Local Model CLIs (1-Click ConPTY Launch)',
              )}
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))',
                gap: 12,
              }}
            >
              {detectedClis.map(cli => (
                <div
                  key={cli.id}
                  className="suite-card"
                  style={{
                    padding: 14,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 9,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{display: 'flex', alignItems: 'center', gap: 8}}
                    >
                      <AgentBrandIcon
                        kernelId={normalizeVendorBrand(cli.id)}
                        theme={theme}
                        size={20}
                      />
                      <div>
                        <div style={{fontSize: 13, fontWeight: 600}}>
                          {cli.label}
                        </div>
                        <div
                          style={{
                            fontSize: 10.5,
                            fontFamily: 'var(--mp-font-mono)',
                            color: 'var(--cds-ink-muted)',
                          }}
                        >
                          {cli.defaultModel || cli.command}
                        </div>
                      </div>
                    </div>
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
                  <div
                    style={{fontSize: 11.5, color: 'var(--cds-ink-secondary)'}}
                  >
                    {cli.authNote || cli.resolvedPath || cli.command}
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'flex-end',
                      marginTop: 'auto',
                    }}
                  >
                    <button
                      type="button"
                      className={`cds-btn is-sm ${cli.available ? 'is-primary' : ''}`}
                      disabled={!cli.available}
                      onClick={() =>
                        onLaunchCliTerminal(cli.id, {
                          model: cli.defaultModel || undefined,
                          title: cli.label,
                        })
                      }
                    >
                      {t(language, '打开 ConPTY 终端', 'Launch Terminal')}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {/* Accordee-style App & MCP Marketplace Cards */}
        <div>
          <div style={{fontSize: 12.5, fontWeight: 600, marginBottom: 10}}>
            {t(
              language,
              '研发工具与 MCP 连接器',
              'Engineering Integrations & MCP Servers',
            )}
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
              gap: 12,
            }}
          >
            {filteredApps.map(app => (
              <div
                key={app.id}
                className="suite-card"
                style={{
                  padding: 15,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{display: 'flex', alignItems: 'center', gap: 9}}>
                    <span
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 9,
                        border: '1px solid var(--cds-hairline)',
                        background: 'var(--cds-surface-0)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {APP_BRAND_SET.has(app.iconKey) ? (
                        <AppBrandIcon
                          app={app.iconKey as AppBrandId}
                          theme={theme}
                          size={18}
                        />
                      ) : (
                        <AgentBrandIcon
                          kernelId={normalizeVendorBrand(app.iconKey)}
                          theme={theme}
                          size={18}
                        />
                      )}
                    </span>
                    <div>
                      <div style={{fontSize: 13.2, fontWeight: 600}}>
                        {app.name}
                      </div>
                      <div
                        style={{fontSize: 10.5, color: 'var(--cds-ink-muted)'}}
                      >
                        {app.category.toUpperCase()}
                      </div>
                    </div>
                  </div>
                  {app.essential ? (
                    <span className="suite-pill">Essential</span>
                  ) : null}
                </div>

                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--cds-ink-secondary)',
                    lineHeight: 1.5,
                  }}
                >
                  {app.description}
                </div>

                <div
                  style={{
                    fontSize: 11,
                    color: 'var(--cds-ink-muted)',
                    fontFamily: 'var(--mp-font-mono)',
                  }}
                >
                  {app.configSummary}
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginTop: 'auto',
                    paddingTop: 8,
                    borderTop: '1px solid var(--cds-hairline)',
                  }}
                >
                  <span
                    className={`suite-pill ${app.connected ? 'is-ok' : ''}`}
                  >
                    {app.statusText}
                  </span>
                  <button
                    type="button"
                    className={`cds-btn is-sm ${app.connected ? '' : 'is-primary'}`}
                    onClick={() => void handleToggleApp(app)}
                  >
                    {app.connected
                      ? t(language, '断开连接', 'Disconnect')
                      : t(language, '立即连接', 'Connect')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
