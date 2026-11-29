import type {ReactElement} from 'react';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../src/engines/local-cli-discovery.ts';
import type {SettingsPageId} from './SettingsModal.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface TerminalsAppsViewProps {
  readonly detectedClis: readonly DiscoveredLocalCli[];
  readonly language: StudioLang;
  readonly onLaunchCliTerminal: (
    cliId: LocalCliId | 'shell',
    opts?: {readonly model?: string; readonly title?: string},
  ) => void;
  readonly onOpenSettings: (page?: SettingsPageId) => void;
  readonly onBackToChat: () => void;
}

/**
 * Dedicated Terminals & Connected Apps view (keeps the main sidebar serene
 * by housing the auto-discovered official CLIs and external connectors here).
 */
export function TerminalsAppsView({
  detectedClis,
  language,
  onLaunchCliTerminal,
  onOpenSettings,
  onBackToChat,
}: TerminalsAppsViewProps): ReactElement {
  const available = detectedClis.filter(c => c.available);
  const missing = detectedClis.filter(c => !c.available);

  return (
    <section
      className="cds-page"
      data-testid="v4-view-apps"
      aria-label="Terminals and Connected Apps"
    >
      <div className="cds-page-inner">
        <header className="cds-page-header">
          <div>
            <h1>
              {t(
                language,
                '原生 CLI 终端与外部连接',
                'Native CLI Terminals & Apps',
              )}
            </h1>
            <p>
              {t(
                language,
                '自动发现本机官方 Agent CLI（零反代、零手工配密钥），一键在顶部标签页启动真实 ConPTY 终端。',
                'Auto-discovered official local Agent CLIs (zero reverse proxy). Launch real ConPTY tabs in one click.',
              )}
            </p>
          </div>
          <div style={{display: 'flex', gap: 8}}>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => onLaunchCliTerminal('shell')}
            >
              {t(language, '打开本地终端', 'Open Shell')}
            </button>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => onOpenSettings('connectors')}
            >
              {t(language, '连接器设置', 'Connectors')}
            </button>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={onBackToChat}
            >
              {t(language, '返回主对话', 'Master Chat')}
            </button>
          </div>
        </header>

        <div className="cds-section-card">
          <div className="cds-section-head">
            <h2>
              {t(
                language,
                `本机就绪官方 CLI (${available.length})`,
                `Ready Local CLIs (${available.length})`,
              )}
            </h2>
          </div>

          <div className="cds-wf-grid">
            {available.map(cli => {
              const liveCount = cli.models.filter(
                m => m.reachable !== false && m.authReady !== false,
              ).length;
              return (
                <div key={cli.id} className="cds-wf-card">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <strong style={{fontSize: 13.5}}>{cli.label}</strong>
                    <span
                      style={{
                        fontSize: 11,
                        color: cli.authReady
                          ? 'var(--cds-ok)'
                          : 'var(--cds-ink-muted)',
                        fontWeight: 560,
                      }}
                    >
                      {cli.authReady
                        ? t(
                            language,
                            `已认证 · ${liveCount} 模型`,
                            `Authenticated · ${liveCount} models`,
                          )
                        : t(language, '已安装 · 未登录', 'Installed · Sign in')}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: 11.8,
                      fontFamily: 'var(--mp-font-mono)',
                      color: 'var(--cds-ink-muted)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={cli.defaultModel || cli.authNote}
                  >
                    {cli.defaultModel || cli.version || cli.command}
                  </div>
                  <div style={{display: 'flex', justifyContent: 'flex-end'}}>
                    <button
                      type="button"
                      className="cds-btn is-sm is-primary"
                      onClick={() =>
                        onLaunchCliTerminal(cli.id, {
                          model: cli.defaultModel || undefined,
                          title: cli.label,
                        })
                      }
                    >
                      {t(language, '启动原生终端', 'Launch PTY Terminal')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {missing.length > 0 ? (
          <div className="cds-section-card">
            <div className="cds-section-head">
              <h2>
                {t(
                  language,
                  `未安装的 CLI (${missing.length})`,
                  `Not Installed (${missing.length})`,
                )}
              </h2>
            </div>
            <div style={{display: 'flex', gap: 8, flexWrap: 'wrap'}}>
              {missing.map(cli => (
                <span key={cli.id} className="cds-assistant-lens-pill">
                  {cli.label} ({cli.command})
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
