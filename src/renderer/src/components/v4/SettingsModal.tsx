import {useEffect, useMemo, useState, type ReactElement} from 'react';
import type {
  AgentBindingKind,
  GatewaySnapshot,
  HostedAppCard,
  KernelId,
  MasterSession,
  NativeKernelCard,
  ProviderPresetKind,
  RoutingStrategy,
  SessionMode,
  TaskNodeRole,
} from '../../api/v4-types.ts';
import {
  AgentBrandIcon,
  AppBrandIcon,
  resolveBrandForAgent,
} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {
  localizeAgentName,
  localizeConnectorName,
  localizeProfileDescription,
  localizeProfileName,
  localizeResolvedModelLabel,
  localizeRoutingGroupName,
  t,
  type StudioLang,
} from './studioLocale.ts';

const NAV_EN: Readonly<
  Record<
    SettingsPageId,
    {
      readonly group: string;
      readonly title: string;
      readonly description: string;
    }
  >
> = {
  general: {
    group: 'General & Models',
    title: 'Appearance & General',
    description:
      'Interface theme, language preference, and default collaborative workspace settings.',
  },
  models: {
    group: 'General & Models',
    title: 'Models & Agent Bindings',
    description:
      'Manage API providers, multi-key pools, and the exact model or CLI assigned to each specialist agent.',
  },
  routing: {
    group: 'General & Models',
    title: 'Routing & Privacy Masking',
    description:
      'Configure multi-provider failover, rotation, or tiered routing groups and local privacy masking.',
  },
  clis: {
    group: 'Routing & Integrations',
    title: 'Local CLI Kernels',
    description:
      'Probe locally installed CLI coding kernels (Claude Code / Codex / Gemini / OpenCode / Pi).',
  },
  connectors: {
    group: 'Routing & Integrations',
    title: 'External Connectors',
    description:
      'Optionally connect Slack, GitHub, Notion, or Google Docs; internal channels and Design Docs run standalone.',
  },
  permissions: {
    group: 'Routing & Integrations',
    title: 'Guardrails & Workspaces',
    description:
      'Independent audit separation policy, Git Worktree physical isolation, and local repositories.',
  },
};

export type SettingsPageId =
  'general' | 'models' | 'routing' | 'clis' | 'connectors' | 'permissions';

export interface StudioPreferences {
  readonly language: 'zh-CN' | 'en';
  readonly defaultMode: SessionMode;
  readonly autoOpenInspector: boolean;
  readonly defaultShipDepth: 'fast' | 'standard' | 'deep';
  readonly defaultPolicyMode: 'enforced' | 'shadow';
  readonly worktreeIsolation: boolean;
  readonly autoGitInit: boolean;
}

export const DEFAULT_PREFERENCES: StudioPreferences = {
  language: 'zh-CN',
  defaultMode: 'team',
  autoOpenInspector: true,
  defaultShipDepth: 'standard',
  defaultPolicyMode: 'enforced',
  worktreeIsolation: true,
  autoGitInit: true,
};

export interface SettingsModalProps {
  readonly onPruneDemos: () => Promise<number>;
  readonly open: boolean;
  readonly activePage: SettingsPageId;
  readonly onChangePage: (page: SettingsPageId) => void;
  readonly onClose: () => void;
  readonly theme: 'light' | 'dark';
  readonly onChangeTheme: (theme: 'light' | 'dark') => void;
  readonly preferences: StudioPreferences;
  readonly onUpdatePreferences: (patch: Partial<StudioPreferences>) => void;
  readonly gateway: GatewaySnapshot | null;
  readonly kernels: readonly NativeKernelCard[];
  readonly roleRouting: Record<TaskNodeRole, KernelId>;
  readonly onUpsertProvider: (input: {
    readonly id?: string;
    readonly name: string;
    readonly kind: ProviderPresetKind;
    readonly baseUrl: string;
    readonly newApiKey?: string;
    readonly newKeyLabel?: string;
    readonly enabled?: boolean;
  }) => Promise<void>;
  readonly onTestProvider: (providerId: string) => Promise<void>;
  readonly onDeleteProvider: (providerId: string) => Promise<void>;
  readonly onActivateProfile: (profileId: string) => Promise<void>;
  readonly onUpsertRoutingGroup: (input: {
    readonly id?: string;
    readonly name: string;
    readonly strategy: RoutingStrategy;
    readonly targets: readonly {
      readonly id: string;
      readonly providerId: string;
      readonly modelId: string;
      readonly maxContextK?: number;
    }[];
  }) => Promise<void>;
  readonly onUpdateAgentBinding: (
    agentId: string,
    patch: {
      readonly bindingKind?: AgentBindingKind;
      readonly providerId?: string | null;
      readonly modelId?: string | null;
      readonly routingGroupId?: string | null;
      readonly harnessId?: KernelId | null;
    },
  ) => Promise<void>;
  readonly onUpdateConnector: (
    connectorId: string,
    patch: {
      readonly enabled?: boolean;
      readonly config?: Readonly<Record<string, string>>;
    },
  ) => Promise<void>;
  readonly onUpdatePrivacyMasking: (patch: {
    readonly enabled?: boolean;
    readonly maskSecrets?: boolean;
    readonly maskEmails?: boolean;
  }) => Promise<void>;
  readonly onProbeKernels: () => Promise<void>;
  readonly sessions: readonly MasterSession[];
  readonly hostedApps: readonly HostedAppCard[];
  readonly onOpenFolder: () => Promise<void>;
  readonly onSwitchToLegacy: () => void;
  readonly busy: boolean;
}

interface NavItemMeta {
  readonly id: SettingsPageId;
  readonly group: '通用与模型' | '调度与接入';
  readonly title: string;
  readonly description: string;
  readonly icon: string;
  readonly keywords: string;
}

const NAV_ITEMS: readonly NavItemMeta[] = [
  {
    id: 'general',
    group: '通用与模型',
    title: '外观与通用',
    description: '界面主题、语言偏好、默认协同工作区设置。',
    icon: 'Laptop',
    keywords: 'theme light dark language solo team general 主题 语言 模式',
  },
  {
    id: 'models',
    group: '通用与模型',
    title: '模型与角色绑定',
    description:
      '独立管理各家 API 供应商、密钥池，以及每位协同智能体实际绑定的模型或 CLI。',
    icon: 'Agent',
    keywords:
      'provider anthropic openai gemini deepseek kimi ollama model agent 模型 供应商 密钥 角色',
  },
  {
    id: 'routing',
    group: '通用与模型',
    title: '路由组与隐私脱敏',
    description:
      '设置按优先级 / 轮询 / 上下文长度自动切换的多供应商路由，以及请求本地脱敏保护。',
    icon: 'GitBranch',
    keywords: 'routing failover profile privacy mask 路由 方案 脱敏',
  },
  {
    id: 'clis',
    group: '调度与接入',
    title: '本地 CLI 引擎',
    description:
      '探测本机已安装的命令行编码助手（Claude Code / Codex / Gemini / OpenCode / Pi）。',
    icon: 'CommandLine',
    keywords: 'cli claude codex gemini opencode pi probe 本地 引擎',
  },
  {
    id: 'connectors',
    group: '调度与接入',
    title: '外部连接器',
    description:
      '可选绑定 Slack、GitHub、Notion、Google Docs；不开启时内部频道与协作文档可独立运行。',
    icon: 'Plug',
    keywords: 'slack github notion google docs sync 连接器 同步',
  },
  {
    id: 'permissions',
    group: '调度与接入',
    title: '研发护栏与工作区',
    description: '独立审校防自批策略、Git Worktree 隔离开关与本地目录管理。',
    icon: 'LockShield',
    keywords: 'review policy worktree git workspace 审校 权限 隔离',
  },
];

const PROVIDER_PRESETS: readonly {
  readonly kind: ProviderPresetKind;
  readonly label: string;
  readonly defaultUrl: string;
}[] = [
  {
    kind: 'anthropic',
    label: 'Anthropic',
    defaultUrl: 'https://api.anthropic.com',
  },
  {kind: 'openai', label: 'OpenAI', defaultUrl: 'https://api.openai.com/v1'},
  {
    kind: 'gemini',
    label: 'Google Gemini',
    defaultUrl: 'https://generativelanguage.googleapis.com/v1beta',
  },
  {
    kind: 'deepseek',
    label: 'DeepSeek',
    defaultUrl: 'https://api.deepseek.com/v1',
  },
  {
    kind: 'moonshot',
    label: 'Kimi (Moonshot)',
    defaultUrl: 'https://api.moonshot.cn/v1',
  },
  {
    kind: 'ollama',
    label: 'Ollama (本地)',
    defaultUrl: 'http://127.0.0.1:11434/v1',
  },
  {kind: 'openai-compatible', label: '自定义 OpenAI 兼容接口', defaultUrl: ''},
];

function SettingSwitch({
  checked,
  label,
  onToggle,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly onToggle: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className={`settings-switch ${checked ? 'is-on' : ''}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
    >
      <span />
    </button>
  );
}

export function SettingsModal({
  onPruneDemos,
  open,
  activePage,
  onChangePage,
  onClose,
  theme,
  onChangeTheme,
  preferences,
  onUpdatePreferences,
  gateway,
  kernels,
  onUpsertProvider,
  onTestProvider,
  onDeleteProvider,
  onActivateProfile,
  onUpsertRoutingGroup,
  onUpdateAgentBinding,
  onUpdateConnector,
  onUpdatePrivacyMasking,
  onProbeKernels,
  sessions,
  hostedApps,
  onOpenFolder,
  onSwitchToLegacy,
  busy,
}: SettingsModalProps): ReactElement {
  const [query, setQuery] = useState('');
  const [pruning, setPruning] = useState(false);
  const [pruneStatus, setPruneStatus] = useState('');
  const [showAddProvider, setShowAddProvider] = useState(false);
  const [newProvKind, setNewProvKind] =
    useState<ProviderPresetKind>('openai-compatible');
  const [newProvName, setNewProvName] = useState('');
  const [newProvUrl, setNewProvUrl] = useState('');
  const [newProvKey, setNewProvKey] = useState('');
  const [keyAddTargetId, setKeyAddTargetId] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const language = preferences.language;
  const filteredNav = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return NAV_ITEMS;
    return NAV_ITEMS.filter(item => {
      const enMeta = NAV_EN[item.id];
      return (
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q) ||
        enMeta.title.toLowerCase().includes(q) ||
        enMeta.description.toLowerCase().includes(q)
      );
    });
  }, [query]);

  const currentMeta =
    NAV_ITEMS.find(item => item.id === activePage) ?? NAV_ITEMS[0]!;
  const currentEn = NAV_EN[currentMeta.id];
  const providers = gateway?.providers ?? [];
  const routingGroups = gateway?.routingGroups ?? [];
  const profiles = gateway?.profiles ?? [];
  const agents = gateway?.agents ?? [];
  const connectors = gateway?.connectors ?? [];
  const privacy = gateway?.privacyMasking ?? {
    enabled: false,
    maskSecrets: true,
    maskEmails: true,
    allowDomains: [],
  };
  const cliKernels = kernels.filter(
    k => k.kernelId !== 'master' && k.kernelId !== 'native-api',
  );

  return (
    <section id="view-settings" hidden={!open} data-testid="v4-settings-modal">
      <div
        className="mpw-settings-overlay"
        role="dialog"
        aria-modal="true"
        aria-label={t(language, '设置与模型中心', 'Settings & Model Hub')}
      >
        <div className="mpw-settings-mask" onClick={onClose} />
        <div className="mpw-settings-panel">
          <aside
            className="mpw-settings-nav"
            aria-label={t(language, '设置导航', 'Settings navigation')}
          >
            <span className="mpw-settings-nav-title">Settings</span>
            <label className="mpw-settings-search">
              <CdsIcon name="Search" size="small" />
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={t(
                  language,
                  '搜索配置项、供应商或模型…',
                  'Search settings, providers, or models…',
                )}
                aria-label="Search settings"
              />
            </label>

            <nav className="mpw-settings-nav-list">
              {(['通用与模型', '调度与接入'] as const).map(group => {
                const items = filteredNav.filter(item => item.group === group);
                if (items.length === 0) return null;
                const groupLabel =
                  group === '通用与模型'
                    ? t(language, '通用与模型', 'General & Models')
                    : t(language, '调度与接入', 'Routing & Integrations');
                return (
                  <div key={group} className="settings-nav-group">
                    <h2>{groupLabel}</h2>
                    {items.map(item => (
                      <button
                        key={item.id}
                        type="button"
                        className={`settings-nav-item ${activePage === item.id ? 'is-on' : ''}`}
                        onClick={() => onChangePage(item.id)}
                      >
                        <CdsIcon name={item.icon} size="small" />
                        <span>
                          {t(language, item.title, NAV_EN[item.id].title)}
                        </span>
                      </button>
                    ))}
                  </div>
                );
              })}
            </nav>

            <button
              type="button"
              className="mp-customize-directory"
              onClick={() => {
                onClose();
                onSwitchToLegacy();
              }}
            >
              <CdsIcon name="Code" size="small" />
              <span>
                {t(language, '切换专家控制面板', 'Switch to Expert Console')}
              </span>
            </button>
          </aside>

          <div className="mpw-settings-content">
            <header className="mpw-settings-header">
              <button
                type="button"
                className="mpw-settings-close"
                aria-label="Close settings"
                title={t(language, '关闭设置 (Esc)', 'Close settings (Esc)')}
                onClick={onClose}
              >
                <CdsIcon name="X" size="small" />
              </button>
            </header>

            <div className="mpw-settings-options">
              <div className="mp-settings-page">
                <header className="mp-settings-page-head">
                  <h2>{t(language, currentMeta.title, currentEn.title)}</h2>
                  <p>
                    {t(
                      language,
                      currentMeta.description,
                      currentEn.description,
                    )}
                  </p>
                </header>

                {activePage === 'general' ? (
                  <section className="mp-settings-section">
                    <h3>
                      {t(language, '外观与偏好', 'Appearance & Preferences')}
                    </h3>
                    <div className="mp-settings-list settings-group-dividers">
                      <div className="mp-settings-row">
                        <button
                          type="button"
                          className="cds-btn"
                          data-testid="prune-demo-workspaces"
                          disabled={busy || pruning}
                          onClick={async () => {
                            setPruning(true);
                            try {
                              const count = await onPruneDemos();
                              setPruneStatus(
                                t(
                                  language,
                                  `已清理 ${count} 个演练会话`,
                                  `Removed ${count} demo sessions`,
                                ),
                              );
                            } catch (error) {
                              setPruneStatus(
                                error instanceof Error
                                  ? error.message
                                  : String(error),
                              );
                            } finally {
                              setPruning(false);
                            }
                          }}
                        >
                          {t(
                            language,
                            '清理全部临时演练工作区',
                            'Clean up all temporary demo workspaces',
                          )}
                        </button>
                        <span role="status">{pruneStatus}</span>
                      </div>
                      <div className="mp-settings-row">
                        <div className="mp-settings-copy">
                          <b>
                            {t(
                              language,
                              '界面语言 (Language)',
                              'Interface Language',
                            )}
                          </b>
                          <small>
                            {t(
                              language,
                              '切换中文或英文工作区界面',
                              'Switch workspace UI between English and Chinese',
                            )}
                          </small>
                        </div>
                        <div className="mp-settings-control">
                          <label className="settings-select">
                            <select
                              aria-label="Language"
                              value={preferences.language}
                              onChange={e =>
                                onUpdatePreferences({
                                  language: e.target.value as 'zh-CN' | 'en',
                                })
                              }
                            >
                              <option value="zh-CN">中文 (简体)</option>
                              <option value="en">English</option>
                            </select>
                            <CdsIcon name="CaretDownSmall" size="xs" />
                          </label>
                        </div>
                      </div>

                      <div className="mp-settings-row">
                        <div className="mp-settings-copy">
                          <b>{t(language, '界面主题 (Theme)', 'Theme')}</b>
                          <small>
                            {t(
                              language,
                              '切换日间柔和米白或夜间深色工作台',
                              'Switch between Warm Light and Dark studio themes',
                            )}
                          </small>
                        </div>
                        <div className="mp-settings-control">
                          <label className="settings-select">
                            <select
                              aria-label="Theme"
                              value={theme}
                              onChange={e =>
                                onChangeTheme(
                                  e.target.value as 'light' | 'dark',
                                )
                              }
                            >
                              <option value="light">
                                {t(language, '浅色日间 (Light)', 'Warm Light')}
                              </option>
                              <option value="dark">
                                {t(language, '深色夜间 (Dark)', 'Dark')}
                              </option>
                            </select>
                            <CdsIcon name="CaretDownSmall" size="xs" />
                          </label>
                        </div>
                      </div>

                      <div className="mp-settings-row">
                        <div className="mp-settings-copy">
                          <b>
                            {t(
                              language,
                              '默认协作方式',
                              'Default Collaboration Mode',
                            )}
                          </b>
                          <small>
                            {t(
                              language,
                              '多人协同模式自动开启频道、实时 PRD 共编与讨论线程',
                              'Team mode opens discussion channels, live Design Doc co-editing, and threads automatically.',
                            )}
                          </small>
                        </div>
                        <div className="mp-settings-control">
                          <label className="settings-select">
                            <select
                              aria-label="Default collaboration mode"
                              value={preferences.defaultMode}
                              onChange={e =>
                                onUpdatePreferences({
                                  defaultMode: e.target.value as SessionMode,
                                })
                              }
                            >
                              <option value="team">
                                {t(
                                  language,
                                  '多人多角色协同 (Team)',
                                  'Team Multi-Agent',
                                )}
                              </option>
                              <option value="solo">
                                {t(
                                  language,
                                  '个人专注对话 (Solo)',
                                  'Solo Focus',
                                )}
                              </option>
                            </select>
                            <CdsIcon name="CaretDownSmall" size="xs" />
                          </label>
                        </div>
                      </div>

                      <div className="mp-settings-row">
                        <div className="mp-settings-copy">
                          <b>
                            {t(
                              language,
                              '打开会话时自动展开右侧文档分屏',
                              'Auto-open Right Workspace on Session Launch',
                            )}
                          </b>
                          <small>
                            {t(
                              language,
                              '方便边在讨论流构思边查看 PRD 与白板改动',
                              'Keep the Google-Docs Design Doc and Board side-by-side while steering.',
                            )}
                          </small>
                        </div>
                        <div className="mp-settings-control">
                          <SettingSwitch
                            checked={preferences.autoOpenInspector}
                            label="Auto open inspector"
                            onToggle={() =>
                              onUpdatePreferences({
                                autoOpenInspector:
                                  !preferences.autoOpenInspector,
                              })
                            }
                          />
                        </div>
                      </div>
                    </div>
                  </section>
                ) : null}

                {activePage === 'models' ? (
                  <>
                    {/* Agent Role Bindings — Transparently bind each specialist role to real model / routing group / CLI */}
                    <div className="model-connections">
                      <div className="model-connections-heading">
                        <h3>
                          {t(
                            language,
                            `团队角色模型绑定 (${agents.length} 个角色)`,
                            `Agent Role Bindings (${agents.length} roles)`,
                          )}
                        </h3>
                        <button
                          type="button"
                          onClick={() => onChangePage('routing')}
                        >
                          {t(
                            language,
                            '管理方案与路由组 →',
                            'Manage profiles & routing →',
                          )}
                        </button>
                      </div>
                      <p className="model-connection-hint">
                        {t(
                          language,
                          '每个专业角色独立选择模型或本地引擎，杜绝黑盒伪装。未配置 API 密钥或 CLI 时会如实标注「本地规则回退」。',
                          'Bind each specialist role to an explicit model, failover route, or CLI kernel. Unconfigured roles transparently report Local Rules Engine.',
                        )}
                      </p>

                      {agents.map(ag => (
                        <div key={ag.id} className="model-connection-row">
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                            }}
                          >
                            <AgentBrandIcon
                              kernelId={resolveBrandForAgent({
                                avatarKey: ag.avatarKey,
                                bindingKind: ag.bindingKind,
                                providerId: ag.providerId,
                                harnessId: ag.harnessId,
                              })}
                              theme={theme}
                              size={20}
                              framed
                            />
                            <div>
                              <strong>{localizeAgentName(ag, language)}</strong>{' '}
                              <span
                                style={{
                                  fontSize: 11.5,
                                  color: 'var(--mp-text-muted)',
                                }}
                              >
                                @{ag.handle}
                              </span>
                              <small>
                                {t(language, '当前生效：', 'Active: ')}
                                {localizeResolvedModelLabel(
                                  ag.resolvedModelLabel,
                                  language,
                                )}
                              </small>
                            </div>
                          </div>

                          <div className="model-connection-actions">
                            <label className="settings-select sd-compact-select">
                              <select
                                aria-label={t(
                                  language,
                                  `${ag.displayName} 绑定方式`,
                                  `Binding mode for ${localizeAgentName(ag, language)}`,
                                )}
                                value={ag.bindingKind}
                                disabled={busy}
                                onChange={e => {
                                  const bk = e.target.value as AgentBindingKind;
                                  if (bk === 'routing_group') {
                                    void onUpdateAgentBinding(ag.id, {
                                      bindingKind: bk,
                                      routingGroupId:
                                        ag.routingGroupId ??
                                        routingGroups[0]?.id ??
                                        'grp-reasoning',
                                    });
                                  } else if (bk === 'cli_harness') {
                                    void onUpdateAgentBinding(ag.id, {
                                      bindingKind: bk,
                                      harnessId: ag.harnessId ?? 'claude-code',
                                    });
                                  } else {
                                    const firstProv = providers[0];
                                    void onUpdateAgentBinding(ag.id, {
                                      bindingKind: bk,
                                      providerId:
                                        ag.providerId ?? firstProv?.id ?? null,
                                      modelId:
                                        providers.find(
                                          p =>
                                            p.id ===
                                            (ag.providerId ?? firstProv?.id),
                                        )?.models[0]?.id ?? null,
                                    });
                                  }
                                }}
                              >
                                <option value="provider_model">指定模型</option>
                                <option value="routing_group">
                                  路由组自动切
                                </option>
                                <option value="cli_harness">
                                  本机 CLI 引擎
                                </option>
                              </select>
                              <CdsIcon name="CaretDownSmall" size="xs" />
                            </label>

                            {ag.bindingKind === 'provider_model' ? (
                              <label className="settings-select sd-compact-select">
                                <select
                                  aria-label={t(
                                    language,
                                    `${ag.displayName} 选择模型`,
                                    `Select model for ${localizeAgentName(ag, language)}`,
                                  )}
                                  value={`${ag.providerId ?? ''}::${ag.modelId ?? ''}`}
                                  disabled={busy}
                                  onChange={e => {
                                    const [pid, mid] =
                                      e.target.value.split('::');
                                    void onUpdateAgentBinding(ag.id, {
                                      bindingKind: 'provider_model',
                                      providerId: pid || null,
                                      modelId: mid || null,
                                    });
                                  }}
                                >
                                  {providers.flatMap(p =>
                                    p.models.map(m => (
                                      <option
                                        key={`${p.id}::${m.id}`}
                                        value={`${p.id}::${m.id}`}
                                      >
                                        {p.name} / {m.label}
                                      </option>
                                    )),
                                  )}
                                </select>
                                <CdsIcon name="CaretDownSmall" size="xs" />
                              </label>
                            ) : null}

                            {ag.bindingKind === 'routing_group' ? (
                              <label className="settings-select sd-compact-select">
                                <select
                                  aria-label={t(
                                    language,
                                    `${ag.displayName} 选择路由组`,
                                    `Select routing group for ${localizeAgentName(ag, language)}`,
                                  )}
                                  value={ag.routingGroupId ?? ''}
                                  disabled={busy}
                                  onChange={e =>
                                    void onUpdateAgentBinding(ag.id, {
                                      bindingKind: 'routing_group',
                                      routingGroupId: e.target.value,
                                    })
                                  }
                                >
                                  {routingGroups.map(g => (
                                    <option key={g.id} value={g.id}>
                                      {localizeRoutingGroupName(
                                        g.name,
                                        language,
                                      )}
                                    </option>
                                  ))}
                                </select>
                                <CdsIcon name="CaretDownSmall" size="xs" />
                              </label>
                            ) : null}

                            {ag.bindingKind === 'cli_harness' ? (
                              <label className="settings-select sd-compact-select">
                                <select
                                  aria-label={t(
                                    language,
                                    `${ag.displayName} 选择 CLI`,
                                    `Select CLI kernel for ${localizeAgentName(ag, language)}`,
                                  )}
                                  value={ag.harnessId ?? 'claude-code'}
                                  disabled={busy}
                                  onChange={e =>
                                    void onUpdateAgentBinding(ag.id, {
                                      bindingKind: 'cli_harness',
                                      harnessId: e.target.value as KernelId,
                                    })
                                  }
                                >
                                  {cliKernels.map(k => (
                                    <option key={k.kernelId} value={k.kernelId}>
                                      {k.displayName} (
                                      {k.installed
                                        ? t(language, '已就绪', 'Ready')
                                        : t(
                                            language,
                                            '未安装',
                                            'Not installed',
                                          )}
                                      )
                                    </option>
                                  ))}
                                </select>
                                <CdsIcon name="CaretDownSmall" size="xs" />
                              </label>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Providers & Multi-Key Pool */}
                    <div className="model-connections">
                      <div className="model-connections-heading">
                        <h3>
                          {t(
                            language,
                            `模型供应商与密钥池 (${providers.length})`,
                            `Model Providers & Key Pool (${providers.length})`,
                          )}
                        </h3>
                        <button
                          type="button"
                          onClick={() => setShowAddProvider(prev => !prev)}
                        >
                          {showAddProvider
                            ? t(language, '取消添加', 'Cancel')
                            : t(language, '+ 添加供应商', '+ Add Provider')}
                        </button>
                      </div>

                      {showAddProvider ? (
                        <form
                          className="model-connection-form"
                          onSubmit={e => {
                            e.preventDefault();
                            if (!newProvName.trim() || !newProvUrl.trim()) {
                              return;
                            }
                            void onUpsertProvider({
                              name: newProvName.trim(),
                              kind: newProvKind,
                              baseUrl: newProvUrl.trim(),
                              newApiKey: newProvKey.trim() || undefined,
                              newKeyLabel: t(
                                language,
                                '默认 Key',
                                'Default Key',
                              ),
                            }).then(() => {
                              setShowAddProvider(false);
                              setNewProvName('');
                              setNewProvKey('');
                            });
                          }}
                        >
                          <fieldset>
                            <label>
                              {t(language, '供应商预设类型', 'Provider Preset')}
                              <select
                                value={newProvKind}
                                onChange={e => {
                                  const kind = e.target
                                    .value as ProviderPresetKind;
                                  setNewProvKind(kind);
                                  const preset = PROVIDER_PRESETS.find(
                                    p => p.kind === kind,
                                  );
                                  if (preset) {
                                    if (!newProvName)
                                      setNewProvName(preset.label);
                                    if (preset.defaultUrl) {
                                      setNewProvUrl(preset.defaultUrl);
                                    }
                                  }
                                }}
                              >
                                {PROVIDER_PRESETS.map(p => (
                                  <option key={p.kind} value={p.kind}>
                                    {p.kind === 'ollama'
                                      ? t(
                                          language,
                                          'Ollama (本地)',
                                          'Ollama (Local)',
                                        )
                                      : p.kind === 'openai-compatible'
                                        ? t(
                                            language,
                                            '自定义 OpenAI 兼容接口',
                                            'Custom OpenAI-Compatible',
                                          )
                                        : p.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label>
                              {t(language, '显示名称', 'Display Name')}
                              <input
                                type="text"
                                required
                                value={newProvName}
                                onChange={e => setNewProvName(e.target.value)}
                                placeholder={t(
                                  language,
                                  '例如 公司内部大模型网关',
                                  'e.g. Internal LLM Gateway',
                                )}
                              />
                            </label>
                            <label>
                              Base URL
                              <input
                                type="url"
                                required
                                value={newProvUrl}
                                onChange={e => setNewProvUrl(e.target.value)}
                                placeholder="https://api.example.com/v1"
                              />
                            </label>
                            <label>
                              {t(
                                language,
                                'API Key (可选，安全存入本地库，列表页脱敏展示)',
                                'API Key (optional, stored locally and masked in lists)',
                              )}
                              <input
                                type="password"
                                value={newProvKey}
                                onChange={e => setNewProvKey(e.target.value)}
                                placeholder="sk-..."
                              />
                            </label>
                            <div className="model-connection-actions">
                              <button type="submit" disabled={busy}>
                                {t(language, '保存供应商', 'Save Provider')}
                              </button>
                            </div>
                          </fieldset>
                        </form>
                      ) : null}

                      {providers.map(p => (
                        <div key={p.id} className="model-connection-row">
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                            }}
                          >
                            <AgentBrandIcon
                              kernelId={p.kind}
                              theme={theme}
                              size={18}
                              framed
                            />
                            <div>
                              <strong>{p.name}</strong>{' '}
                              <span
                                className={`sd-pill ${p.healthStatus === 'ok' ? 'is-success' : ''}`}
                              >
                                {p.apiKeys.length > 0
                                  ? `${p.apiKeys.length} Key · ${p.apiKeys[0]?.keyPreview}`
                                  : p.kind === 'ollama'
                                    ? t(language, '本地免密', 'Local · No Key')
                                    : t(
                                        language,
                                        '未配置 Key',
                                        'No Key Configured',
                                      )}
                              </span>
                              <small>
                                {p.baseUrl} · {p.models.length}{' '}
                                {t(language, '个模型', 'models')}
                                {p.healthStatus === 'ok'
                                  ? t(language, ' · 连接成功', ' · Connected')
                                  : ''}
                                {p.lastError ? ` · ${p.lastError}` : ''}
                              </small>
                            </div>
                          </div>

                          <div className="model-connection-actions">
                            {keyAddTargetId === p.id ? (
                              <>
                                <input
                                  type="password"
                                  className="sd-input"
                                  style={{width: 150}}
                                  value={keyDraft}
                                  onChange={e => setKeyDraft(e.target.value)}
                                  placeholder={t(
                                    language,
                                    '粘贴 sk-...',
                                    'Paste sk-...',
                                  )}
                                />
                                <button
                                  type="button"
                                  disabled={busy || !keyDraft.trim()}
                                  onClick={() => {
                                    void onUpsertProvider({
                                      id: p.id,
                                      name: p.name,
                                      kind: p.kind,
                                      baseUrl: p.baseUrl,
                                      newApiKey: keyDraft.trim(),
                                    }).then(() => {
                                      setKeyDraft('');
                                      setKeyAddTargetId(null);
                                    });
                                  }}
                                >
                                  {t(language, '保存', 'Save')}
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setKeyAddTargetId(p.id)}
                                >
                                  {t(language, '添加密钥', 'Add Key')}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void onTestProvider(p.id)}
                                >
                                  {t(language, '测活', 'Test')}
                                </button>
                                {!p.id.startsWith('prov-') ? (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void onDeleteProvider(p.id)}
                                  >
                                    {t(language, '移除', 'Remove')}
                                  </button>
                                ) : null}
                              </>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                ) : null}

                {activePage === 'routing' ? (
                  <>
                    <section className="mp-settings-section">
                      <h3>
                        {t(
                          language,
                          '一键切换配置方案 (Profiles)',
                          'One-Click Profiles',
                        )}
                      </h3>
                      <div className="mp-settings-list settings-group-dividers">
                        {profiles.map(prof => (
                          <div key={prof.id} className="mp-settings-row">
                            <div className="mp-settings-copy">
                              <b>{localizeProfileName(prof.name, language)}</b>
                              <small>
                                {localizeProfileDescription(
                                  prof.description,
                                  language,
                                )}
                              </small>
                            </div>
                            <button
                              type="button"
                              className={`sd-btn ${prof.active ? 'is-primary' : ''}`}
                              disabled={busy}
                              onClick={() => void onActivateProfile(prof.id)}
                            >
                              {prof.active
                                ? t(language, '当前方案 ✓', 'Active ✓')
                                : t(language, '启用此方案', 'Activate')}
                            </button>
                          </div>
                        ))}
                      </div>
                    </section>

                    <section className="mp-settings-section">
                      <h3>
                        {t(
                          language,
                          '多供应商故障转移路由组',
                          'Multi-Provider Failover Routing Groups',
                        )}
                      </h3>
                      <div className="mp-settings-list settings-group-dividers">
                        {routingGroups.map(grp => (
                          <div key={grp.id} className="mp-settings-row">
                            <div className="mp-settings-copy">
                              <b>
                                {localizeRoutingGroupName(grp.name, language)}
                              </b>
                              <small>
                                {t(language, '策略：', 'Strategy: ')}
                                {grp.strategy} ·{' '}
                                {t(language, '链路：', 'Chain: ')}
                                {grp.targets
                                  .map(tgt => tgt.modelId)
                                  .join(' → ')}
                              </small>
                            </div>
                            <label className="settings-select sd-compact-select">
                              <select
                                aria-label={t(
                                  language,
                                  `${grp.name} 路由策略`,
                                  `Routing strategy for ${localizeRoutingGroupName(grp.name, language)}`,
                                )}
                                value={grp.strategy}
                                onChange={e =>
                                  void onUpsertRoutingGroup({
                                    id: grp.id,
                                    name: grp.name,
                                    strategy: e.target.value as RoutingStrategy,
                                    targets: grp.targets,
                                  })
                                }
                              >
                                <option value="order">
                                  {t(
                                    language,
                                    '按优先级顺序 (Failover)',
                                    'Priority Order (Failover)',
                                  )}
                                </option>
                                <option value="rotate">
                                  {t(
                                    language,
                                    '轮询均衡 (Rotate)',
                                    'Round-Robin (Rotate)',
                                  )}
                                </option>
                                <option value="context-tiered">
                                  {t(
                                    language,
                                    '按上下文长度分层',
                                    'Context-Length Tiered',
                                  )}
                                </option>
                              </select>
                              <CdsIcon name="CaretDownSmall" size="xs" />
                            </label>
                          </div>
                        ))}
                      </div>
                    </section>

                    <section className="mp-settings-section">
                      <h3>
                        {t(
                          language,
                          '请求离开本机前的隐私脱敏保护',
                          'Pre-Flight Privacy Masking',
                        )}
                      </h3>
                      <div className="mp-settings-list settings-group-dividers">
                        <div className="mp-settings-row">
                          <div className="mp-settings-copy">
                            <b>
                              {t(
                                language,
                                '启用本地敏感信息自动脱敏',
                                'Automatically mask secrets & PII before external calls',
                              )}
                            </b>
                            <small>
                              {t(
                                language,
                                '发送外部模型前自动把 API Key、密钥、私密邮箱替换为占位符，模型回复后在本机自动还原',
                                'Replaces API keys, tokens, and private emails with local placeholders outbound, and restores them locally.',
                              )}
                            </small>
                          </div>
                          <SettingSwitch
                            checked={privacy.enabled}
                            label="Enable privacy masking"
                            onToggle={() =>
                              void onUpdatePrivacyMasking({
                                enabled: !privacy.enabled,
                              })
                            }
                          />
                        </div>
                      </div>
                    </section>
                  </>
                ) : null}

                {activePage === 'clis' ? (
                  <div className="model-connections">
                    <div className="model-connections-heading">
                      <h3>
                        {t(
                          language,
                          `本机已探测 CLI 引擎 (${cliKernels.length})`,
                          `Detected Local CLI Kernels (${cliKernels.length})`,
                        )}
                      </h3>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onProbeKernels()}
                      >
                        {t(language, '重新探测 CLI', 'Re-probe CLIs')}
                      </button>
                    </div>
                    <p className="model-connection-hint">
                      {t(
                        language,
                        '当你的团队角色（如开发工程师或独立审校官）选择「本机 CLI 引擎」时，将直接调用此处探测到的命令行工具在隔离 Git Worktree 中工作。',
                        'When a role (e.g., Staff Engineer or Independent Auditor) uses a Local CLI Kernel, the detected CLI runs directly inside an isolated Git Worktree.',
                      )}
                    </p>
                    {cliKernels.map(k => (
                      <div key={k.kernelId} className="model-connection-row">
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                          }}
                        >
                          <AgentBrandIcon
                            kernelId={k.kernelId}
                            theme={theme}
                            size={18}
                            status={k.status}
                            framed
                          />
                          <div>
                            <strong>{k.displayName}</strong>{' '}
                            <span
                              className={`sd-pill ${k.installed ? 'is-success' : ''}`}
                            >
                              {k.installed
                                ? t(language, '已安装可用', 'Installed & Ready')
                                : t(language, '未探测到', 'Not Detected')}
                            </span>
                            <small>
                              {k.version ??
                                t(language, '需确认 PATH', 'Check PATH')}{' '}
                              · {k.binaryPath ?? `cmd: ${k.command}`}
                            </small>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                {activePage === 'connectors' ? (
                  <section className="mp-settings-section">
                    <h3>
                      {t(
                        language,
                        '外部工具同步通道（可选）',
                        'External Sync Connectors (Optional)',
                      )}
                    </h3>
                    <p className="model-connection-hint">
                      {t(
                        language,
                        '不接入任何外部工具时，本应用内置的多人多角色频道讨论、X/Slack 流、实时文档共编与白板已完全自包含可用；若团队已在使用 Slack / GitHub / Notion / Google Docs，可在此绑定双向同步。',
                        'Built-in channels, Design Docs, and whiteboards run standalone. Connect Slack, GitHub, Notion, or Google Docs here for two-way external sync.',
                      )}
                    </p>
                    <div className="mp-settings-list settings-group-dividers">
                      {connectors.map(conn => {
                        const firstCfgKey =
                          Object.keys(conn.config)[0] ?? 'target';
                        const localConnName = localizeConnectorName(
                          conn.displayName,
                          language,
                        );
                        return (
                          <div key={conn.id} className="mp-settings-row">
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 10,
                                flex: 1,
                              }}
                            >
                              <AppBrandIcon
                                app={
                                  conn.kind === 'slack'
                                    ? 'slack'
                                    : conn.kind === 'github'
                                      ? 'github'
                                      : 'figma'
                                }
                                theme={theme}
                                size={18}
                              />
                              <div className="mp-settings-copy">
                                <b>{localConnName}</b>
                                <small>
                                  {t(language, '状态：', 'Status: ')}
                                  {conn.enabled
                                    ? conn.status
                                    : t(
                                        language,
                                        '未启用（内部协同独立运行）',
                                        'Disabled (running standalone)',
                                      )}
                                </small>
                              </div>
                            </div>
                            <div className="sd-toolbar-row">
                              <input
                                type="text"
                                className="sd-input"
                                style={{width: 150}}
                                value={conn.config[firstCfgKey] ?? ''}
                                placeholder={`${firstCfgKey}…`}
                                onChange={e =>
                                  void onUpdateConnector(conn.id, {
                                    config: {[firstCfgKey]: e.target.value},
                                  })
                                }
                              />
                              <SettingSwitch
                                checked={conn.enabled}
                                label={localConnName}
                                onToggle={() =>
                                  void onUpdateConnector(conn.id, {
                                    enabled: !conn.enabled,
                                  })
                                }
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : null}

                {activePage === 'permissions' ? (
                  <section className="mp-settings-section">
                    <h3>
                      {t(
                        language,
                        '研发安全护栏与本地工程',
                        'Delivery Guardrails & Local Workspace',
                      )}
                    </h3>
                    <div className="mp-settings-list settings-group-dividers">
                      <CoordinatorApprovalSetting language={language} />
                      <div className="mp-settings-row">
                        <div className="mp-settings-copy">
                          <b>
                            {t(
                              language,
                              '强制独立交叉审校（禁止自写自批）',
                              'Enforce Independent Cross-Audit (No Self-Approval)',
                            )}
                          </b>
                          <small>
                            {t(
                              language,
                              '编写代码的引擎与审校代码/Spec 的引擎必须分离，冲突时自动拦截',
                              'Coder and Auditor kernels must differ; self-approval attempts are hard-blocked.',
                            )}
                          </small>
                        </div>
                        <SettingSwitch
                          checked={preferences.defaultPolicyMode === 'enforced'}
                          label="Independent review separation"
                          onToggle={() =>
                            onUpdatePreferences({
                              defaultPolicyMode:
                                preferences.defaultPolicyMode === 'enforced'
                                  ? 'shadow'
                                  : 'enforced',
                            })
                          }
                        />
                      </div>

                      <div className="mp-settings-row">
                        <div className="mp-settings-copy">
                          <b>
                            {t(
                              language,
                              '并行任务强制 Git Worktree 物理隔离',
                              'Enforce Git Worktree Physical Isolation',
                            )}
                          </b>
                          <small>
                            {t(
                              language,
                              `共 ${sessions.length} 个协作会话 · ${hostedApps.length} 个已交付应用`,
                              `${sessions.length} collaborative sessions · ${hostedApps.length} delivered apps`,
                            )}
                          </small>
                        </div>
                        <SettingSwitch
                          checked={preferences.worktreeIsolation}
                          label="Git worktree isolation"
                          onToggle={() =>
                            onUpdatePreferences({
                              worktreeIsolation: !preferences.worktreeIsolation,
                            })
                          }
                        />
                      </div>

                      <div className="mp-settings-row">
                        <div className="mp-settings-copy">
                          <b>
                            {t(
                              language,
                              '接入新的本地项目目录',
                              'Onboard Local Repository / Folder',
                            )}
                          </b>
                          <small>
                            {t(
                              language,
                              '自动探测项目技术栈与 Git 状态',
                              'Automatically detects stack, scripts, and Git branch state.',
                            )}
                          </small>
                        </div>
                        <button
                          type="button"
                          className="sd-btn is-primary"
                          onClick={() => {
                            onClose();
                            void onOpenFolder();
                          }}
                        >
                          {t(language, '选择本地目录…', 'Open folder…')}
                        </button>
                      </div>
                    </div>
                  </section>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function CoordinatorApprovalSetting({language}: {language: StudioLang}) {
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState('');
  const setting = window.harnessless?.coordinatorApprovalSetting;
  useEffect(() => {
    void setting?.()
      .then(setEnabled)
      .catch(err => setError(String(err)));
  }, [setting]);
  if (!setting) return null;
  const label = t(
    language,
    '允许协调器代答工作线程的许可',
    'Let the coordinator answer worker approval requests',
  );
  return (
    <div className="mp-settings-row">
      <div className="mp-settings-copy">
        <b>{label}</b>
        <small>
          {t(
            language,
            '协调器只能允许明确可委托的工作线程请求，并需给出理由。以先收到的有效答复为准。',
            'The coordinator can allow eligible worker requests with a reason. The first valid answer wins.',
          )}
        </small>
        {error && <small role="alert">{error}</small>}
      </div>
      <SettingSwitch
        checked={enabled}
        label={label}
        onToggle={() => {
          setError('');
          void setting(!enabled)
            .then(setEnabled)
            .catch(err => setError(String(err)));
        }}
      />
    </div>
  );
}
