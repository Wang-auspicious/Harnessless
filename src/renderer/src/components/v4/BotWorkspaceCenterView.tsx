import {resolveCanonicalBotId} from '../../../../shared/bot-group.ts';
import {BotConversationList} from './bots/BotConversationList.tsx';
import type {
  ModelProviderRecord,
  UnifiedThreadProjection,
} from '../../../../shared/v4-types.ts';
import {v4Api} from '../../api/v4-client.ts';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../main/providers/local-cli-discovery.ts';
import {
  BOT_ITEMS_STALE_OPTIONS,
  BOT_PERMISSION_MODES,
  type BotItemsStaleSetting,
  type BotMemoryState,
  type BotPermissionMode,
} from '../../../../shared/bot-system.ts';
import {
  BOT_TEMPLATE_CATALOG,
  BOT_TEMPLATE_SKILLS,
  type BotTemplateCatalogEntry,
} from '../../../../shared/bot-templates.ts';
import {
  botModelLabel,
  type BotDocument,
  type BotManifest,
  type BotProviderRoute,
} from '../../../../shared/bot-workspace.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {BotAvatar} from './bots/BotAvatar.tsx';
import {BotBridgePanel} from './bots/BotBridgePanel.tsx';
import {BotOrgChartView} from './bots/BotOrgChartView.tsx';
import {BotSettingsModal} from './bots/BotSettingsModal.tsx';
import {BotSoulEditor} from './bots/BotSoulEditor.tsx';
import {BotTemplatesModal} from './bots/BotTemplatesModal.tsx';
import {
  HandToBotModal,
  type HandoverTargetSource,
} from './bots/HandToBotModal.tsx';
import {NewBotModal} from './bots/NewBotModal.tsx';
import {
  botApi,
  type BotStateResponse,
  type BotTemplatesResponse,
} from './bots/botApi.ts';
import './bot-workspace-center.css';

type SettingsSubPage =
  | null
  | 'agent'
  | 'permissions'
  | 'computer'
  | 'look-around'
  | 'tidy-up'
  | 'soul'
  | 'memory'
  | 'skills'
  | 'who-can-ask';

type RightPanelTab = 'home' | 'chats';

function BotProviderSettings({
  bot,
  busy,
  language,
  save,
}: {
  readonly bot: BotManifest;
  readonly busy: boolean;
  readonly language: StudioLang;
  readonly save: (route: BotProviderRoute) => void;
}) {
  const [providers, setProviders] = useState<readonly ModelProviderRecord[]>();
  const [error, setError] = useState('');
  const [route, setRoute] = useState<BotProviderRoute>(
    bot.providerRoute ?? {
      providerId: '',
      keyId: '',
      model: '',
      thinking: 'low',
    },
  );
  useEffect(() => {
    let active = true;
    void v4Api
      .getGateway()
      .then(gateway => {
        if (active)
          setProviders(
            gateway.providers.filter(
              p =>
                p.enabled &&
                URL.parse(p.baseUrl)?.origin === 'https://api.deepseek.com',
            ),
          );
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, []);
  const provider = providers?.find(p => p.id === route.providerId);
  const keys =
    provider?.apiKeys.filter(key => key.enabled && !key.quotaExhausted) ?? [];
  const modelListId = 'bot-api-models-' + bot.id;
  return (
    <div className="bset-card">
      <div className="bset-field-row">
        <label htmlFor="bot-api-provider">
          {t(language, 'API 供应商', 'API provider')}
        </label>
        <select
          id="bot-api-provider"
          className="bset-select"
          value={route.providerId}
          disabled={busy}
          onChange={event => {
            const selected = providers?.find(p => p.id === event.target.value);
            setRoute({
              ...route,
              providerId: selected?.id ?? '',
              keyId: '',
              model: selected?.models[0]?.id ?? '',
            });
          }}
        >
          <option value="">
            {t(language, '选择供应商', 'Choose provider')}
          </option>
          {route.providerId && !provider && (
            <option value={route.providerId} disabled>
              {route.providerId}
            </option>
          )}
          {providers?.map(p => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="bset-field-row">
        <label htmlFor="bot-api-key">
          {t(language, '已保存的密钥', 'Saved key')}
        </label>
        <select
          id="bot-api-key"
          className="bset-select"
          value={route.keyId}
          disabled={busy || !provider}
          onChange={event => setRoute({...route, keyId: event.target.value})}
        >
          <option value="">{t(language, '选择密钥', 'Choose key')}</option>
          {route.keyId && !keys.some(k => k.id === route.keyId) && (
            <option value={route.keyId} disabled>
              {t(language, '已保存的密钥不可用', 'Saved key unavailable')}
            </option>
          )}
          {keys.map(key => (
            <option key={key.id} value={key.id}>
              {key.label} · {key.keyPreview}
            </option>
          ))}
        </select>
      </div>
      <div className="bset-field-row">
        <label htmlFor="bot-api-model">
          {t(language, '模型 ID', 'Model ID')}
        </label>
        <input
          id="bot-api-model"
          className="bset-select"
          list={modelListId}
          value={route.model}
          disabled={busy || !provider}
          onChange={event => setRoute({...route, model: event.target.value})}
        />
        <datalist id={modelListId}>
          {provider?.models.map(model => (
            <option key={model.id} value={model.id}>
              {model.label}
            </option>
          ))}
        </datalist>
      </div>
      <div className="bset-field-row">
        <label htmlFor="bot-api-thinking">
          {t(language, '思考模式', 'Thinking')}
        </label>
        <select
          id="bot-api-thinking"
          className="bset-select"
          value={route.thinking}
          disabled={busy}
          onChange={event =>
            setRoute({
              ...route,
              thinking: event.target.value as BotProviderRoute['thinking'],
            })
          }
        >
          <option value="off">{t(language, '关闭', 'Off')}</option>
          <option value="low">{t(language, '低', 'Low')}</option>
          <option value="high">{t(language, '高', 'High')}</option>
          <option value="max">{t(language, '最大', 'Max')}</option>
        </select>
      </div>
      {error && <p role="alert">{error}</p>}
      {providers?.length === 0 && (
        <p>
          {t(
            language,
            '先在全局供应商设置中配置 DeepSeek。',
            'Configure DeepSeek in global provider settings first.',
          )}
        </p>
      )}
      <div className="bset-field-row">
        <p>
          {t(
            language,
            'API 支持主管编排和只读任务。工程修改和命令执行使用本机 CLI。',
            'API supports coordination and read-only tasks. Use the native CLI for edits and commands.',
          )}
        </p>
        <button
          type="button"
          className="bset-select"
          disabled={
            busy || !keys.some(k => k.id === route.keyId) || !route.model.trim()
          }
          onClick={() => save({...route, model: route.model.trim()})}
        >
          {t(language, '应用 API 配置', 'Apply API configuration')}
        </button>
      </div>
    </div>
  );
}

const PERMISSION_LABELS: Record<
  BotPermissionMode,
  {
    readonly titleEn: string;
    readonly titleZh: string;
    readonly descEn: string;
    readonly descZh: string;
  }
> = {
  readonly: {
    titleEn: 'Read-only',
    titleZh: '只读审计',
    descEn: 'Inspect files, tests, and diffs without writing changes.',
    descZh: '仅可读取文件、日志与差异，禁止写入改动。',
  },
  standard: {
    titleEn: 'Standard',
    titleZh: '标准授权',
    descEn: 'Edit authorized files; ask before irreversible actions.',
    descZh: '可在授权文件域内修改，不可逆动作需人类拍板。',
  },
  supervised: {
    titleEn: 'Supervised',
    titleZh: '受控监督',
    descEn: 'Coordinate workers and escalate irreversible gates to you.',
    descZh: '协调子线程并发推进，关键门禁升级人类确认。',
  },
  autonomous: {
    titleEn: 'Autonomous',
    titleZh: '自主执行',
    descEn:
      'Run scoped edits and verification gates inside isolated worktrees.',
    descZh: '在隔离工作树内自动完成编码、测试与检查点提交。',
  },
};

const LOOK_AROUND_OPTIONS = [
  {
    minutes: 120,
    short: '2h',
    en: 'Every 2 hours, 8 AM to 8 PM',
    zh: '每 2 小时（08:00–20:00）',
  },
  {
    minutes: 240,
    short: '4h',
    en: 'Every 4 hours, 8 AM to 8 PM',
    zh: '每 4 小时（08:00–20:00）',
  },
  {
    minutes: 480,
    short: 'Twice daily',
    en: 'Twice a day, 8 AM and 1 PM',
    zh: '每日两次（08:00 与 13:00）',
  },
  {
    minutes: 1440,
    short: 'Mornings',
    en: 'Each morning at 8 AM',
    zh: '每日早间 08:00',
  },
] as const;

const TIDY_UP_OPTIONS = [
  {
    minutes: 1440,
    short: 'Nightly',
    en: 'Nightly memory consolidation',
    zh: '每晚整理记忆',
  },
  {
    minutes: 10080,
    short: 'Weekly',
    en: 'Weekly memory consolidation',
    zh: '每周整理记忆',
  },
] as const;

function SwitchControl({
  checked,
  label,
  disabled = false,
  onChange,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly disabled?: boolean;
  readonly onChange: (next: boolean) => void;
}): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`bset-switch ${checked ? 'is-on' : ''}`}
      onClick={e => {
        e.stopPropagation();
        onChange(!checked);
      }}
    >
      <span className="bset-switch-thumb" />
    </button>
  );
}

export function BotWorkspaceCenterView({
  language,
  theme,
  onChiefChat,
  onOpenBotHome,
  onTwin,
  onOpenModelSettings,
  liveThreads = [],
  onOpenThread,
  initialBotId = null,
}: {
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onChiefChat: () => void;
  readonly onOpenBotHome: (botId: string) => void;
  readonly onTwin: (sessionId: string) => void;
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly onOpenThread?: (thread: UnifiedThreadProjection) => void;
  readonly onOpenModelSettings?: () => void;
  readonly initialBotId?: string | null;
}): ReactElement {
  const [state, setState] = useState<BotStateResponse | null>(null);
  const [templatesResp, setTemplatesResp] =
    useState<BotTemplatesResponse | null>(null);
  const [clis, setClis] = useState<readonly DiscoveredLocalCli[]>([]);
  const [backendDraft, setBackendDraft] = useState<{
    botId: string;
    api: boolean;
  }>();
  const [selectedBotId, setSelectedBotId] = useState<string>(
    initialBotId || 'chief-supervisor',
  );
  useEffect(() => {
    if (initialBotId) {
      setSelectedBotId(initialBotId);
      setCenterMode('settings');
    }
  }, [initialBotId]);
  const history = useMemo(() => {
    const selectedIds = new Set([selectedBotId]);
    return liveThreads
      .filter(
        th =>
          resolveCanonicalBotId(th.botId, selectedIds) === selectedBotId ||
          (!th.botId &&
            th.source === 'chief' &&
            selectedBotId === 'chief-supervisor'),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [liveThreads, selectedBotId]);
  const [centerMode, setCenterMode] = useState<'org' | 'settings'>('org');
  const [subPage, setSubPage] = useState<SettingsSubPage>(null);
  const [rightTab, setRightTab] = useState<RightPanelTab>('home');
  const [activeFile, setActiveFile] = useState<BotDocument>('SOUL.md');
  const [selectedSkills, setSelectedSkills] = useState<readonly string[]>([]);
  const [memoryState, setMemoryState] = useState<BotMemoryState | null>(null);
  const [newFactText, setNewFactText] = useState('');

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [busyAction, setBusyAction] = useState(false);
  const [heartbeatBusy, setHeartbeatBusy] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [error, setError] = useState('');

  // Modals
  const [showGalleryModal, setShowGalleryModal] = useState(false);
  const [newBotModalConfig, setNewBotModalConfig] = useState<{
    readonly open: boolean;
    readonly initialTemplate?: BotTemplateCatalogEntry | null;
    readonly initialStep?: 'template' | 'model';
    readonly initialPrefill?: {
      readonly name?: string;
      readonly purpose?: string;
      readonly reportsTo?: string | null;
    };
  }>({open: false});
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [handoverModalState, setHandoverModalState] = useState<{
    readonly open: boolean;
    readonly source?: HandoverTargetSource | null;
  }>({open: false});

  const refreshState = useCallback(async (botId: string) => {
    try {
      const [next, detail] = await Promise.all([
        botApi.getState(botId),
        botApi.getBot(botId),
      ]);
      setState(next);
      setSelectedSkills(detail.skills);
    } catch {
      const fallback = await botApi.getState('chief-supervisor');
      setSelectedBotId('chief-supervisor');
      setState(fallback);
    }
  }, []);

  useEffect(() => {
    void botApi
      .getTemplates()
      .then(res => setTemplatesResp(res))
      .catch(() => {});
    void botApi
      .detectClis()
      .then(res => setClis(res.clis))
      .catch(() => {});
  }, []);

  useEffect(() => {
    void refreshState(selectedBotId);
    setSubPage(null);
    setEditingName(false);
    setStatusNotice(null);
  }, [refreshState, selectedBotId]);

  useEffect(() => {
    if (subPage !== 'memory') return;
    void botApi
      .getMemory(selectedBotId)
      .then(setMemoryState)
      .catch(() => setMemoryState(null));
  }, [subPage, selectedBotId]);

  const selectedBot = useMemo(
    () =>
      state?.bots.find(b => b.id === selectedBotId) ?? state?.bots[0] ?? null,
    [state, selectedBotId],
  );

  const coreTemplates = templatesResp?.templates ?? [];
  const fullTemplates = templatesResp?.fullTemplates ?? BOT_TEMPLATE_CATALOG;
  const bridgeCounts = state?.bridgeCounts ?? {};

  const patchBot = async (
    patch: Parameters<typeof botApi.updateBot>[1],
    notice?: string,
  ) => {
    if (!selectedBot) return;
    setBusyAction(true);
    setError('');
    setStatusNotice(null);
    try {
      await botApi.updateBot(selectedBot.id, patch);
      await refreshState(selectedBot.id);
      if (notice) setStatusNotice(notice);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  };

  const handleHeartbeat = async (action: 'trigger' | 'pause' | 'resume') => {
    setHeartbeatBusy(true);
    setError('');
    try {
      await botApi.controlHeartbeat(action);
      await refreshState(selectedBotId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setHeartbeatBusy(false);
    }
  };

  const copyHomePath = (path: string) => {
    void navigator.clipboard?.writeText(path).catch(() => {});
    setStatusNotice(t(language, '已复制工作空间路径', 'Path copied'));
  };

  const subPageLabel = (p: SettingsSubPage): string => {
    switch (p) {
      case 'agent':
        return t(language, 'Agent 与模型', 'Agent');
      case 'permissions':
        return t(language, '权限边界', 'Permissions');
      case 'computer':
        return t(language, '计算机与主目录', 'Computer');
      case 'look-around':
        return t(language, '定时巡检', 'Look around');
      case 'tidy-up':
        return t(language, '记忆整理', 'Memory upkeep');
      case 'soul':
        return 'SOUL';
      case 'memory':
        return t(language, '记忆库', 'Memory');
      case 'skills':
        return t(language, '技能集', 'Skills');
      case 'who-can-ask':
        return t(language, '访问授权', 'Who can ask');
      default:
        return t(language, '设置', 'Settings');
    }
  };

  const renderSettingsSubPage = (bot: BotManifest): ReactElement => {
    const activeCli = clis.find(c => c.id === bot.primaryCli);
    const readyClis = clis.filter(c => c.available && c.authReady);
    const showApi =
      backendDraft?.botId === bot.id
        ? backendDraft.api
        : Boolean(bot.providerRoute);

    switch (subPage) {
      case 'agent':
        return (
          <div className="bset-subpage" data-testid="bot-subpage-agent">
            <div className="bset-sub-intro">
              <h3>{t(language, 'Agent 与模型路由', 'Agent & Model')}</h3>
              <p>
                {t(
                  language,
                  '用于新对话和任务派发。保存后写入 Bot 配置。',
                  'Used for new conversations and tasks. Changes are saved to the Bot configuration.',
                )}
              </p>
            </div>
            <div className="bset-field-row">
              <label htmlFor="bot-backend">
                {t(language, '执行方式', 'Execution backend')}
              </label>
              <select
                id="bot-backend"
                className="bset-select"
                value={showApi ? 'api' : 'cli'}
                disabled={busyAction}
                onChange={event =>
                  setBackendDraft({
                    botId: bot.id,
                    api: event.target.value === 'api',
                  })
                }
              >
                <option value="cli">
                  {t(language, '本机 CLI', 'Native CLI')}
                </option>
                <option value="api">
                  {t(language, 'DeepSeek 官方 API', 'DeepSeek official API')}
                </option>
              </select>
            </div>
            {showApi ? (
              <BotProviderSettings
                key={bot.id}
                bot={bot}
                busy={busyAction}
                language={language}
                save={providerRoute =>
                  void patchBot(
                    {providerRoute},
                    t(language, '已应用 API 配置', 'API configuration saved'),
                  )
                }
              />
            ) : null}
            <div className="bset-card">
              {!showApi && (
                <>
                  <div className="bset-field-row">
                    <div>
                      <strong>
                        {t(language, '首选 CLI 引擎', 'Primary CLI')}
                      </strong>
                      <span>
                        {t(
                          language,
                          '仅展示本机已探测并就绪的 CLI 运行时',
                          'Locally detected and authenticated CLI runtimes',
                        )}
                      </span>
                    </div>
                    <select
                      className="bset-select"
                      value={bot.primaryCli}
                      disabled={busyAction}
                      onChange={e => {
                        const nextCli = e.target.value as LocalCliId;
                        void patchBot(
                          {
                            primaryCli: nextCli,
                            model: '',
                            providerRoute: null,
                          },
                          t(language, '已更新 CLI 路由', 'CLI updated'),
                        );
                      }}
                    >
                      {!readyClis.some(c => c.id === bot.primaryCli) && (
                        <option value={bot.primaryCli} disabled>
                          {bot.primaryCli} (
                          {t(language, '不可用', 'unavailable')})
                        </option>
                      )}
                      {readyClis.map(c => (
                        <option key={c.id} value={c.id}>
                          {c.id} {c.authReady ? '' : '(auth needed)'}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="bset-field-row">
                    <div>
                      <strong>{t(language, '默认模型', 'Model')}</strong>
                      <span>
                        {t(
                          language,
                          '留空则跟随当前 CLI 的默认模型',
                          'Leave blank to use CLI default model',
                        )}
                      </span>
                    </div>
                    <select
                      className="bset-select"
                      value={bot.model}
                      disabled={
                        busyAction ||
                        !readyClis.some(c => c.id === bot.primaryCli)
                      }
                      onChange={e =>
                        void patchBot(
                          {
                            primaryCli: bot.primaryCli,
                            model: e.target.value,
                            providerRoute: null,
                          },
                          t(language, '已更新模型配置', 'Model updated'),
                        )
                      }
                    >
                      <option value="">
                        {activeCli?.defaultModel
                          ? `Default (${activeCli.defaultModel})`
                          : 'Default'}
                      </option>
                      {bot.model &&
                        !activeCli?.models.some(m => m.id === bot.model) && (
                          <option value={bot.model} disabled>
                            {bot.model}
                          </option>
                        )}
                      {(activeCli?.models ?? []).map(m => (
                        <option key={m.id} value={m.id}>
                          {m.id}
                        </option>
                      ))}
                    </select>
                  </div>
                  {bot.providerRoute && (
                    <div className="bset-field-row">
                      <button
                        type="button"
                        className="bset-select"
                        disabled={
                          busyAction ||
                          !readyClis.some(c => c.id === bot.primaryCli)
                        }
                        onClick={() =>
                          void patchBot(
                            {
                              primaryCli: bot.primaryCli,
                              model: bot.model,
                              providerRoute: null,
                            },
                            t(
                              language,
                              '已应用本机 CLI',
                              'Native CLI configuration saved',
                            ),
                          )
                        }
                      >
                        {t(language, '应用本机 CLI', 'Apply native CLI')}
                      </button>
                    </div>
                  )}
                </>
              )}
              <div className="bset-field-row">
                <div>
                  <strong>
                    {t(language, '最大并行线程数', 'Max concurrency')}
                  </strong>
                  <span>
                    {t(
                      language,
                      '限制该 Bot 同时运行的隔离工作树数量',
                      'Maximum isolated worktrees running at once',
                    )}
                  </span>
                </div>
                <select
                  className="bset-select"
                  value={String(bot.maxConcurrency)}
                  disabled={busyAction}
                  onChange={e =>
                    void patchBot(
                      {maxConcurrency: Number(e.target.value)},
                      t(language, '已更新并发上限', 'Concurrency updated'),
                    )
                  }
                >
                  {[1, 2, 3, 4, 6, 8].map(n => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {onOpenModelSettings ? (
              <div className="bset-card">
                <button
                  type="button"
                  className="bset-row-btn"
                  onClick={onOpenModelSettings}
                >
                  <CdsIcon name="Settings" size="xs" />
                  <span className="bset-row-title">
                    {t(
                      language,
                      '全局模型提供商与 API Key 设置',
                      'Global model providers & API keys',
                    )}
                  </span>
                  <CdsIcon name="CaretRight" size="xs" />
                </button>
              </div>
            ) : null}
          </div>
        );

      case 'permissions':
        return (
          <div className="bset-subpage" data-testid="bot-subpage-permissions">
            <div className="bset-sub-intro">
              <h3>{t(language, '权限边界', 'Permissions')}</h3>
              <p>
                {t(
                  language,
                  '新会话默认采用此权限起点；超出边界的操作会在会话中请求人类确认。',
                  'Starting permission for new sessions. Anything beyond it asks you first.',
                )}
              </p>
            </div>
            <div className="bset-card" role="radiogroup">
              {BOT_PERMISSION_MODES.map(mode => {
                const meta = PERMISSION_LABELS[mode];
                const active = (bot.permissionMode ?? 'standard') === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`bset-radio-row ${active ? 'is-selected' : ''}`}
                    onClick={() =>
                      void patchBot(
                        {permissionMode: mode},
                        t(language, '已更新权限模式', 'Permission updated'),
                      )
                    }
                  >
                    <div className="bset-radio-copy">
                      <strong>{t(language, meta.titleZh, meta.titleEn)}</strong>
                      <span>{t(language, meta.descZh, meta.descEn)}</span>
                    </div>
                    <span
                      className={`bset-radio-mark ${active ? 'is-checked' : ''}`}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        );

      case 'computer':
        return (
          <div className="bset-subpage" data-testid="bot-subpage-computer">
            <div className="bset-sub-intro">
              <h3>{t(language, '计算机与工作目录', 'Computer')}</h3>
              <p>
                {t(
                  language,
                  '该 Bot 的 SOUL、记忆、技能与 CLI 引导文件全部持久化在本机工作目录中。',
                  'Its SOUL, memory, skills, and CLI bootstrap files live on this computer.',
                )}
              </p>
            </div>
            <div className="bset-card">
              <div className="bset-field-row">
                <div>
                  <strong>{t(language, '运行宿主', 'Host')}</strong>
                  <span>{t(language, '本机桌面运行时', 'This computer')}</span>
                </div>
                <span className="bset-pill">local</span>
              </div>
              <div className="bset-field-row">
                <div className="bset-path-col">
                  <strong>{t(language, '主目录路径', 'Folder')}</strong>
                  <code className="bset-code-path">
                    {bot.homePath || `bots/${bot.id}`}
                  </code>
                </div>
                {bot.homePath ? (
                  <button
                    type="button"
                    className="bset-ghost-btn"
                    onClick={() => copyHomePath(bot.homePath!)}
                  >
                    {t(language, '复制路径', 'Copy path')}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="bset-card">
              <div className="bset-card-label">
                {t(language, '已自动同步的宿主文件', 'Synced workspace files')}
              </div>
              <div className="bset-file-chips">
                {[
                  'AGENTS.md',
                  'CLAUDE.md',
                  'SOUL.md',
                  'IDENTITY.md',
                  'MEMORY.md',
                  'HEARTBEAT.md',
                  'TOOLS.md',
                  'bot.json',
                ].map(f => (
                  <code key={f} className="bset-file-chip">
                    {f}
                  </code>
                ))}
              </div>
            </div>
          </div>
        );

      case 'look-around':
        return (
          <div className="bset-subpage" data-testid="bot-subpage-look-around">
            <div className="bset-sub-intro">
              <h3>{t(language, '定时巡检 (Look around)', 'Look around')}</h3>
              <p>
                {t(
                  language,
                  '按固定节奏检查线程阻塞、过期任务与未决事项，仅在需要你介入时上报。',
                  'Periodically scans active work and items, escalating only when you are needed.',
                )}
              </p>
            </div>
            <div className="bset-card">
              <div className="bset-field-row">
                <div>
                  <strong>
                    {t(language, '启用定时巡检', 'Enable Look around')}
                  </strong>
                  <span>
                    {bot.lookAround?.lastRunAt
                      ? `Last looked ${new Date(bot.lookAround.lastRunAt).toLocaleTimeString()}`
                      : t(language, '尚未执行过巡检', 'Not run yet')}
                  </span>
                </div>
                <SwitchControl
                  checked={bot.lookAround?.enabled ?? true}
                  label="Enable Look around"
                  disabled={busyAction}
                  onChange={on =>
                    void patchBot({
                      lookAround: {
                        ...(bot.lookAround ?? {everyMinutes: 240}),
                        enabled: on,
                      },
                    })
                  }
                />
              </div>
              {LOOK_AROUND_OPTIONS.map(opt => {
                const active =
                  (bot.lookAround?.everyMinutes ?? 240) === opt.minutes;
                return (
                  <button
                    key={opt.minutes}
                    type="button"
                    className={`bset-radio-row ${active ? 'is-selected' : ''}`}
                    onClick={() =>
                      void patchBot({
                        lookAround: {
                          ...(bot.lookAround ?? {}),
                          enabled: true,
                          everyMinutes: opt.minutes,
                        },
                      })
                    }
                  >
                    <div className="bset-radio-copy">
                      <strong>{t(language, opt.zh, opt.en)}</strong>
                    </div>
                    <span
                      className={`bset-radio-mark ${active ? 'is-checked' : ''}`}
                    />
                  </button>
                );
              })}
            </div>
            <div>
              <button
                type="button"
                className="bset-primary-btn"
                disabled={busyAction || bot.status === 'paused'}
                onClick={async () => {
                  setBusyAction(true);
                  setError('');
                  try {
                    await botApi.lookNow(bot.id);
                    await refreshState(bot.id);
                    setStatusNotice(
                      t(
                        language,
                        '已完成一次立即巡检',
                        'Look around completed',
                      ),
                    );
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setBusyAction(false);
                  }
                }}
              >
                {t(language, '立即巡检', 'Look now')}
              </button>
            </div>
          </div>
        );

      case 'tidy-up':
        return (
          <div className="bset-subpage" data-testid="bot-subpage-tidy-up">
            <div className="bset-sub-intro">
              <h3>
                {t(language, '记忆整理 (Memory upkeep)', 'Memory upkeep')}
              </h3>
              <p>
                {t(
                  language,
                  '定期整理 MEMORY.md 与每日工作日志，归档陈旧条目。',
                  'Periodically consolidates MEMORY.md and daily logs.',
                )}
              </p>
            </div>
            <div className="bset-card">
              <div className="bset-field-row">
                <div>
                  <strong>
                    {t(language, '启用记忆整理', 'Enable Memory upkeep')}
                  </strong>
                  <span>
                    {bot.tidyUp?.lastRunAt
                      ? `Last tidied ${new Date(bot.tidyUp.lastRunAt).toLocaleTimeString()}`
                      : t(language, '尚未整理', 'Not run yet')}
                  </span>
                </div>
                <SwitchControl
                  checked={bot.tidyUp?.enabled ?? true}
                  label="Enable Memory upkeep"
                  disabled={busyAction}
                  onChange={on =>
                    void patchBot({
                      tidyUp: {
                        ...(bot.tidyUp ?? {everyMinutes: 1440}),
                        enabled: on,
                      },
                    })
                  }
                />
              </div>
              {TIDY_UP_OPTIONS.map(opt => {
                const active =
                  (bot.tidyUp?.everyMinutes ?? 1440) === opt.minutes;
                return (
                  <button
                    key={opt.minutes}
                    type="button"
                    className={`bset-radio-row ${active ? 'is-selected' : ''}`}
                    onClick={() =>
                      void patchBot({
                        tidyUp: {
                          ...(bot.tidyUp ?? {}),
                          enabled: true,
                          everyMinutes: opt.minutes,
                        },
                      })
                    }
                  >
                    <div className="bset-radio-copy">
                      <strong>{t(language, opt.zh, opt.en)}</strong>
                    </div>
                    <span
                      className={`bset-radio-mark ${active ? 'is-checked' : ''}`}
                    />
                  </button>
                );
              })}
            </div>
            <div>
              <button
                type="button"
                className="bset-primary-btn"
                disabled={busyAction}
                onClick={async () => {
                  setBusyAction(true);
                  setError('');
                  try {
                    await botApi.tidyNow(bot.id);
                    await refreshState(bot.id);
                    setStatusNotice(
                      t(language, '已完成记忆整理', 'Memory upkeep completed'),
                    );
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setBusyAction(false);
                  }
                }}
              >
                {t(language, '立即整理记忆', 'Run upkeep now')}
              </button>
            </div>
          </div>
        );

      case 'soul':
        return (
          <div
            className="bset-subpage is-editor"
            data-testid="bot-subpage-soul"
          >
            <BotSoulEditor
              language={language}
              botId={bot.id}
              activeFile={activeFile}
              onSelectFile={setActiveFile}
              onBotUpdated={() => void refreshState(bot.id)}
            />
          </div>
        );

      case 'memory':
        return (
          <div className="bset-subpage" data-testid="bot-subpage-memory">
            <div className="bset-sub-intro">
              <h3>{t(language, '结构化记忆库', 'Memory')}</h3>
              <p>
                {t(
                  language,
                  '每行一条带日期的工程事实，修改会同步写入 MEMORY.md。',
                  'One dated fact per line, persisted to MEMORY.md.',
                )}
              </p>
            </div>
            <form
              className="bset-memory-add"
              onSubmit={async e => {
                e.preventDefault();
                const text = newFactText.trim();
                if (!text) return;
                setBusyAction(true);
                try {
                  const nextMemory = await botApi.addMemoryFact(bot.id, text);
                  setMemoryState(nextMemory);
                  setNewFactText('');
                } finally {
                  setBusyAction(false);
                }
              }}
            >
              <input
                type="text"
                className="bset-input"
                placeholder={t(
                  language,
                  '记录一条新事实…',
                  'Add a memory fact…',
                )}
                value={newFactText}
                onChange={e => setNewFactText(e.target.value)}
              />
              <button
                type="submit"
                className="bset-primary-btn"
                disabled={!newFactText.trim() || busyAction}
              >
                {t(language, '记住', 'Save')}
              </button>
            </form>
            <div className="bset-card">
              {(memoryState?.facts ?? []).filter(f => !f.retracted).length ===
              0 ? (
                <div className="bset-empty-row">
                  {t(language, '暂无置顶记忆事实。', 'No facts stored yet.')}
                </div>
              ) : (
                (memoryState?.facts ?? [])
                  .filter(f => !f.retracted)
                  .map(fact => (
                    <div key={fact.id} className="bset-field-row">
                      <div>
                        <strong>{fact.text}</strong>
                        <span>MEMORY.md · L{fact.lineNumber}</span>
                      </div>
                      <button
                        type="button"
                        className="bset-ghost-btn"
                        onClick={async () => {
                          const nextMemory = await botApi.forgetMemoryFact(
                            bot.id,
                            fact.lineNumber,
                          );
                          setMemoryState(nextMemory);
                        }}
                      >
                        {t(language, '遗忘', 'Forget')}
                      </button>
                    </div>
                  ))
              )}
            </div>
          </div>
        );

      case 'skills':
        return (
          <div className="bset-subpage" data-testid="bot-subpage-skills">
            <div className="bset-sub-intro">
              <h3>{t(language, '技能集 (Skills)', 'Skills')}</h3>
              <p>
                {t(
                  language,
                  '勾选后会同步安装对应 SKILL.md 到该 Bot 的 skills/ 目录。',
                  'Selected skills are synced to SKILL.md files inside this bot workspace.',
                )}
              </p>
            </div>
            <div className="bset-card">
              {BOT_TEMPLATE_SKILLS.map(skill => {
                const enabled = selectedSkills.includes(skill.id);
                const skillLabel = t(language, skill.labelZh, skill.labelEn);
                const skillSummary = t(
                  language,
                  skill.summaryZh,
                  skill.summaryEn,
                );
                return (
                  <div key={skill.id} className="bset-field-row">
                    <div>
                      <strong>{skillLabel}</strong>
                      <span>{skillSummary}</span>
                    </div>
                    <SwitchControl
                      checked={enabled}
                      label={skillLabel}
                      disabled={busyAction}
                      onChange={next => {
                        const nextList = next
                          ? [...selectedSkills, skill.id]
                          : selectedSkills.filter(s => s !== skill.id);
                        void patchBot(
                          {skillIds: nextList},
                          t(language, '已同步技能目录', 'Skills synced'),
                        );
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        );

      case 'who-can-ask':
        return (
          <div className="bset-subpage" data-testid="bot-subpage-who-can-ask">
            <div className="bset-sub-intro">
              <h3>{t(language, '访问授权 (Who can ask)', 'Who can ask')}</h3>
              <p>
                {t(
                  language,
                  '控制谁可以向该 Bot 派发任务或跨线程请求协作。',
                  'Controls who can dispatch work or ask this bot for help.',
                )}
              </p>
            </div>
            <div className="bset-card" role="radiogroup">
              {(
                [
                  [
                    'only_you',
                    '仅限你本人',
                    'Only you',
                    '只有你在本地会话与收件箱中的指令可以驱动该 Bot。',
                    'Only your direct chats and decisions can drive this bot.',
                  ],
                  [
                    'team_and_bots',
                    '你与协作者 Bots',
                    'You and peer bots',
                    '允许总管与其他专职 Bot 通过安全交接队列向其派发任务。',
                    'Allows chief and specialist bots to hand off scoped items.',
                  ],
                ] as const
              ).map(([val, zh, en, descZh, descEn]) => {
                const active = (bot.whoCanAsk ?? 'only_you') === val;
                return (
                  <button
                    key={val}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`bset-radio-row ${active ? 'is-selected' : ''}`}
                    onClick={() => void patchBot({whoCanAsk: val})}
                  >
                    <div className="bset-radio-copy">
                      <strong>{t(language, zh, en)}</strong>
                      <span>{t(language, descZh, descEn)}</span>
                    </div>
                    <span
                      className={`bset-radio-mark ${active ? 'is-checked' : ''}`}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        );

      default:
        return <div />;
    }
  };

  const renderSettingsRoot = (
    bot: BotManifest & {skills?: number; activeThreads?: number},
  ): ReactElement => {
    const lookCadence =
      LOOK_AROUND_OPTIONS.find(
        o => o.minutes === (bot.lookAround?.everyMinutes ?? 240),
      )?.short ?? '4h';
    const tidyCadence =
      TIDY_UP_OPTIONS.find(
        o => o.minutes === (bot.tidyUp?.everyMinutes ?? 1440),
      )?.short ?? 'Nightly';
    const permMeta = PERMISSION_LABELS[bot.permissionMode ?? 'standard'];
    const notif = bot.notifications ?? {
      needsYou: true,
      completed: false,
      stale: true,
    };

    return (
      <div className="bset-root" data-bot-settings-root="true">
        {/* Identity Header Card (bg-foreground/[0.035] rounded-[10px] p-3) */}
        <div className="bset-identity-card">
          <button
            type="button"
            className="bset-avatar-trigger"
            title={t(language, '修改头像与外观', 'Change picture')}
            onClick={() => setShowSettingsModal(true)}
          >
            <BotAvatar
              bot={bot}
              size={38}
              rounded="square"
              statusDot={
                bot.status === 'paused'
                  ? 'paused'
                  : (bot.activeThreads ?? 0) > 0
                    ? 'working'
                    : 'idle'
              }
            />
          </button>
          <div className="bset-identity-copy">
            {editingName ? (
              <input
                type="text"
                autoFocus
                className="bset-name-input"
                value={nameDraft}
                onChange={e => setNameDraft(e.target.value)}
                onBlur={() => {
                  setEditingName(false);
                  if (nameDraft.trim() && nameDraft.trim() !== bot.name) {
                    void patchBot({name: nameDraft.trim()});
                  }
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  } else if (e.key === 'Escape') {
                    setEditingName(false);
                  }
                }}
              />
            ) : (
              <button
                type="button"
                className="bset-name-btn"
                title={t(language, '点击重命名', 'Rename bot')}
                onClick={() => {
                  setNameDraft(bot.name);
                  setEditingName(true);
                }}
              >
                <strong>{bot.name}</strong>
                <span className="bset-kind-pill">{bot.kind}</span>
              </button>
            )}
            <p>
              {bot.purpose ||
                bot.soulSpecialty ||
                t(
                  language,
                  '专职软件工程 Agent，通过 SOUL.md 与隔离工作树执行任务。',
                  'Specialist agent running scoped work in isolated worktrees.',
                )}
            </p>
          </div>
          <div className="bset-identity-actions">
            {bot.homePath ? (
              <button
                type="button"
                className="bset-icon-btn"
                title={t(language, '复制主目录路径', 'Copy path')}
                onClick={() => copyHomePath(bot.homePath!)}
              >
                <CdsIcon name="Copy" size="xs" />
              </button>
            ) : null}
            <button
              type="button"
              className="bset-icon-btn"
              title={t(language, '头像与外观设置', 'Appearance & settings')}
              onClick={() => setShowSettingsModal(true)}
            >
              <CdsIcon name="Settings" size="xs" />
            </button>
          </div>
        </div>

        {/* Group 1: Agent */}
        <section className="bset-group">
          <h4 className="bset-group-title">Agent</h4>
          <div className="bset-card">
            <button
              type="button"
              className="bset-row-btn"
              data-testid="bot-row-agent"
              onClick={() => setSubPage('agent')}
            >
              <CdsIcon name="Sparkle" size="xs" />
              <span className="bset-row-title">Agent</span>
              <span className="bset-row-val">{botModelLabel(bot)}</span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>
            <button
              type="button"
              className="bset-row-btn"
              data-testid="bot-row-permissions"
              onClick={() => setSubPage('permissions')}
            >
              <CdsIcon name="ShieldCheck" size="xs" />
              <span className="bset-row-title">
                {t(language, '权限边界', 'Permissions')}
              </span>
              <span className="bset-row-val">
                {t(language, permMeta.titleZh, permMeta.titleEn)}
              </span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>
            <button
              type="button"
              className="bset-row-btn"
              data-testid="bot-row-computer"
              onClick={() => setSubPage('computer')}
            >
              <CdsIcon name="Terminal" size="xs" />
              <span className="bset-row-title">
                {t(language, '计算机与主目录', 'Computer')}
              </span>
              <span className="bset-row-val">
                {t(language, '本机', 'This computer')}
              </span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>
            <div className="bset-row-static">
              <CdsIcon name="Play" size="xs" />
              <span className="bset-row-title">
                {t(language, '启用状态', 'Active')}
              </span>
              <SwitchControl
                checked={bot.status !== 'paused'}
                label="Active"
                disabled={busyAction}
                onChange={on =>
                  void patchBot({status: on ? 'enabled' : 'paused'})
                }
              />
            </div>
          </div>
        </section>

        {/* Group 2: Schedule */}
        <section className="bset-group">
          <h4 className="bset-group-title">
            {t(language, '调度节奏', 'Schedule')}
          </h4>
          <div className="bset-card">
            <div
              role="button"
              tabIndex={0}
              className="bset-row-btn"
              data-testid="bot-row-look-around"
              onClick={() => setSubPage('look-around')}
              onKeyDown={e => {
                if (e.key === 'Enter') setSubPage('look-around');
              }}
            >
              <CdsIcon name="Clock" size="xs" />
              <span className="bset-row-title">
                {t(language, '定时巡检', 'Look around')}
              </span>
              <span className="bset-row-val">
                {bot.lookAround?.enabled === false ? 'Off' : lookCadence}
              </span>
              <SwitchControl
                checked={bot.lookAround?.enabled ?? true}
                label="Look around"
                disabled={busyAction}
                onChange={on =>
                  void patchBot({
                    lookAround: {
                      ...(bot.lookAround ?? {everyMinutes: 240}),
                      enabled: on,
                    },
                  })
                }
              />
              <CdsIcon name="CaretRight" size="xs" />
            </div>
            <div
              role="button"
              tabIndex={0}
              className="bset-row-btn"
              data-testid="bot-row-tidy-up"
              onClick={() => setSubPage('tidy-up')}
              onKeyDown={e => {
                if (e.key === 'Enter') setSubPage('tidy-up');
              }}
            >
              <CdsIcon name="Refresh" size="xs" />
              <span className="bset-row-title">
                {t(language, '记忆整理', 'Memory upkeep')}
              </span>
              <span className="bset-row-val">
                {bot.tidyUp?.enabled === false ? 'Off' : tidyCadence}
              </span>
              <SwitchControl
                checked={bot.tidyUp?.enabled ?? true}
                label="Memory upkeep"
                disabled={busyAction}
                onChange={on =>
                  void patchBot({
                    tidyUp: {
                      ...(bot.tidyUp ?? {everyMinutes: 1440}),
                      enabled: on,
                    },
                  })
                }
              />
              <CdsIcon name="CaretRight" size="xs" />
            </div>
          </div>
        </section>

        {/* Group 3: Items */}
        <section className="bset-group">
          <h4 className="bset-group-title">Items</h4>
          <div className="bset-card">
            <div className="bset-row-static">
              <CdsIcon name="Checklist" size="xs" />
              <span className="bset-row-title">
                {t(language, '任务过期标记阈值', 'Mark items stale after')}
              </span>
              <select
                className="bset-select is-compact"
                value={String(bot.itemsStaleDays ?? 7)}
                disabled={busyAction}
                onChange={e => {
                  const raw = e.target.value;
                  const val: BotItemsStaleSetting =
                    raw === 'never'
                      ? 'never'
                      : (Number(raw) as BotItemsStaleSetting);
                  void patchBot({itemsStaleDays: val});
                }}
              >
                {BOT_ITEMS_STALE_OPTIONS.map(opt => (
                  <option key={String(opt)} value={String(opt)}>
                    {opt === 'never'
                      ? t(language, '永不', 'Never')
                      : t(language, `${opt} 天`, `${opt} days`)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        {/* Group 4: Soul and memory */}
        <section className="bset-group">
          <h4 className="bset-group-title">
            {t(language, 'SOUL 与记忆', 'Soul and memory')}
          </h4>
          <div className="bset-card">
            <button
              type="button"
              className="bset-row-btn"
              data-testid="bot-row-soul"
              onClick={() => setSubPage('soul')}
            >
              <CdsIcon name="BookText" size="xs" />
              <span className="bset-row-title">Soul</span>
              <span className="bset-row-val bset-mono">
                {bot.soulRevision ? bot.soulRevision.slice(0, 7) : 'SOUL.md'}
              </span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>
            <button
              type="button"
              className="bset-row-btn"
              data-testid="bot-row-memory"
              onClick={() => setSubPage('memory')}
            >
              <CdsIcon name="Layers" size="xs" />
              <span className="bset-row-title">
                {t(language, '记忆库', 'Memory')}
              </span>
              <span className="bset-row-val">MEMORY.md</span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>
          </div>
        </section>

        {/* Group 5: Access */}
        <section className="bset-group">
          <h4 className="bset-group-title">
            {t(language, '能力与访问', 'Access')}
          </h4>
          <div className="bset-card">
            <button
              type="button"
              className="bset-row-btn"
              data-testid="bot-row-skills"
              onClick={() => setSubPage('skills')}
            >
              <CdsIcon name="CommandLinePrompt" size="xs" />
              <span className="bset-row-title">
                {t(language, '技能集', 'Skills')}
              </span>
              <span className="bset-row-val">
                {selectedSkills.length} {t(language, '项', 'installed')}
              </span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>
            <div className="bset-field-row">
              <div>
                <strong>{t(language, '汇报上级', 'Reports to')}</strong>
                <span>
                  {t(
                    language,
                    '决定该 Bot 在团队架构树中的直属上级',
                    'Parent node in the team org chart',
                  )}
                </span>
              </div>
              <select
                className="bset-select"
                data-testid="bot-reports-to-select"
                value={
                  bot.reportsTo ??
                  (bot.kind === 'chief' ? 'user' : 'chief-supervisor')
                }
                disabled={bot.kind === 'chief'}
                onChange={e =>
                  void patchBot(
                    {reportsTo: e.target.value},
                    t(language, '已更新架构层级', 'Org hierarchy updated'),
                  )
                }
              >
                <option value="user">
                  {t(language, '你 (zjz65 · 顶层负责人)', 'You (Top Lead)')}
                </option>
                {(state?.bots ?? [])
                  .filter(other => other.id !== bot.id)
                  .map(other => (
                    <option key={other.id} value={other.id}>
                      {other.name} ({other.id})
                    </option>
                  ))}
              </select>
            </div>
            <button
              type="button"
              className="bset-row-btn"
              data-testid="bot-row-who-can-ask"
              onClick={() => setSubPage('who-can-ask')}
            >
              <CdsIcon name="User" size="xs" />
              <span className="bset-row-title">
                {t(language, '谁可以委派', 'Who can ask')}
              </span>
              <span className="bset-row-val">
                {bot.whoCanAsk === 'team_and_bots'
                  ? t(language, '你与协作者', 'You & peers')
                  : t(language, '仅限你本人', 'Only you')}
              </span>
              <CdsIcon name="CaretRight" size="xs" />
            </button>
          </div>
        </section>

        {/* Group 6: Notifications */}
        <section className="bset-group">
          <h4 className="bset-group-title">
            {t(language, '通知提醒', 'Notifications')}
          </h4>
          <div className="bset-card">
            <div className="bset-row-static">
              <span className="bset-row-title">
                {t(language, '需要我拍板时提醒', 'When bot needs you')}
              </span>
              <SwitchControl
                checked={notif.needsYou}
                label="Notify when bot needs you"
                disabled={busyAction}
                onChange={v =>
                  void patchBot({notifications: {...notif, needsYou: v}})
                }
              />
            </div>
            <div className="bset-row-static">
              <span className="bset-row-title">
                {t(language, '任务完成交付回执提醒', 'When items complete')}
              </span>
              <SwitchControl
                checked={notif.completed}
                label="Notify when items complete"
                disabled={busyAction}
                onChange={v =>
                  void patchBot({notifications: {...notif, completed: v}})
                }
              />
            </div>
            <div className="bset-row-static">
              <span className="bset-row-title">
                {t(language, '条目过期告警', 'Stale item warnings')}
              </span>
              <SwitchControl
                checked={notif.stale}
                label="Notify on stale items"
                disabled={busyAction}
                onChange={v =>
                  void patchBot({notifications: {...notif, stale: v}})
                }
              />
            </div>
          </div>
        </section>

        {/* Destructive Delete Bot Footer */}
        {bot.kind !== 'chief' ? (
          <div className="bset-danger-foot">
            <button
              type="button"
              className="bset-danger-btn"
              disabled={busyAction}
              onClick={async () => {
                setBusyAction(true);
                try {
                  await botApi.archiveBot(bot.id);
                  setSelectedBotId('chief-supervisor');
                  await refreshState('chief-supervisor');
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                } finally {
                  setBusyAction(false);
                }
              }}
            >
              {t(language, '归档并删除 Bot…', 'Delete bot…')}
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div
      className={`bot-center bset-shell theme-${theme}`}
      data-testid="agents-studio-view"
    >
      <div
        className={`bset-layout ${centerMode === 'org' ? 'is-org-mode' : ''}`}
      >
        {/* Left Rail: Clean Monochrome Bot Roster */}
        <nav className="bset-roster" aria-label="Bots">
          <div className="bset-roster-head">
            <div className="bset-roster-title">
              <strong>Bots</strong>
              <span className="bset-count">{state?.bots.length ?? 0}</span>
            </div>
            <div className="bset-roster-btns">
              <button
                type="button"
                className="bset-primary-btn is-sm"
                data-testid="bot-new-btn"
                onClick={() =>
                  setNewBotModalConfig({
                    open: true,
                    initialStep: 'template',
                    initialTemplate: null,
                  })
                }
              >
                + {t(language, '新建', 'New bot')}
              </button>
              <button
                type="button"
                className="bset-ghost-btn is-sm"
                onClick={() => setShowGalleryModal(true)}
              >
                {t(language, '模板', 'Templates')}
              </button>
            </div>
          </div>

          <div className="bset-roster-list">
            {(state?.bots ?? []).map(bot => {
              const isSelected = selectedBot?.id === bot.id;
              const counts = bridgeCounts[bot.id];
              const isPaused = bot.status === 'paused';
              const dotStatus: 'working' | 'waiting' | 'idle' | 'paused' =
                isPaused
                  ? 'paused'
                  : (bot.activeThreads ?? 0) > 0
                    ? 'working'
                    : (counts?.needsYou ?? 0) > 0
                      ? 'waiting'
                      : 'idle';

              return (
                <button
                  key={bot.id}
                  type="button"
                  className={`bset-bot-row ${isSelected ? 'is-selected' : ''}`}
                  data-testid={`bot-roster-row-${bot.id}`}
                  onClick={() => {
                    setSelectedBotId(bot.id);
                    setCenterMode('settings');
                  }}
                >
                  <BotAvatar
                    bot={bot}
                    size={30}
                    rounded="square"
                    statusDot={dotStatus}
                  />
                  <div className="bset-bot-row-copy">
                    <div className="bset-bot-row-line1">
                      <span>{bot.name}</span>
                      {bot.kind === 'chief' ? (
                        <small className="bset-role-tag">Chief</small>
                      ) : null}
                    </div>
                    <div className="bset-bot-row-line2">
                      {botModelLabel(bot)} ·{' '}
                      {isPaused ? 'paused' : `${bot.activeThreads ?? 0} active`}
                    </div>
                  </div>
                  {(counts?.needsYou ?? 0) > 0 ? (
                    <span className="bset-warn-count">{counts?.needsYou}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </nav>

        {/* Center Pane: Team Org-Chart Architecture (Image 7) + Full Bot Config */}
        <main className="bset-main">
          {selectedBot && state ? (
            <>
              <nav className="bset-breadcrumb" aria-label="Bot settings">
                <div className="bset-crumb-left">
                  <div
                    className="bset-view-switch"
                    role="tablist"
                    aria-label={t(language, 'Bot 页面视图', 'Bot view mode')}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={centerMode === 'org'}
                      className={`bset-view-tab ${centerMode === 'org' ? 'is-active' : ''}`}
                      data-testid="bot-tab-org"
                      onClick={() => {
                        setCenterMode('org');
                        setSubPage(null);
                      }}
                    >
                      {t(language, '团队架构', 'Your team')}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={centerMode === 'settings'}
                      className={`bset-view-tab ${centerMode === 'settings' ? 'is-active' : ''}`}
                      data-testid="bot-tab-settings"
                      onClick={() => setCenterMode('settings')}
                    >
                      {t(language, 'Bot 配置', 'Bot config')}
                    </button>
                  </div>
                  {centerMode === 'settings' ? (
                    <>
                      <span className="bset-crumb-sep">/</span>
                      {subPage ? (
                        <button
                          type="button"
                          className="bset-icon-btn"
                          aria-label="Back to Settings"
                          onClick={() => setSubPage(null)}
                        >
                          <CdsIcon name="ArrowLeft" size="xs" />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="bset-crumb-btn"
                        onClick={() => setSubPage(null)}
                      >
                        {selectedBot.name}
                      </button>
                      {subPage ? (
                        <>
                          <span className="bset-crumb-sep">/</span>
                          <span className="bset-crumb-current">
                            {subPageLabel(subPage)}
                          </span>
                        </>
                      ) : null}
                    </>
                  ) : null}
                </div>

                <div className="bset-crumb-actions">
                  <button
                    type="button"
                    className="bset-ghost-btn is-sm"
                    onClick={() =>
                      setHandoverModalState({open: true, source: null})
                    }
                  >
                    {t(language, '交接', 'Hand over')}
                  </button>
                  <button
                    type="button"
                    className="bset-primary-btn is-sm"
                    onClick={() => onOpenBotHome(selectedBot.id)}
                  >
                    {t(language, '打开主聊天', 'Open home chat')}
                  </button>
                </div>
              </nav>

              {centerMode === 'org' ? (
                <BotOrgChartView
                  bots={state.bots}
                  threads={state.threads}
                  bridgeCounts={bridgeCounts}
                  selectedBotId={selectedBot.id}
                  language={language}
                  onSelectBot={id => {
                    setSelectedBotId(id);
                    setCenterMode('settings');
                  }}
                  onConfigureBot={id => {
                    setSelectedBotId(id);
                    setSubPage(null);
                    setCenterMode('settings');
                  }}
                  onNewBotUnder={parentId =>
                    setNewBotModalConfig({
                      open: true,
                      initialStep: 'template',
                      initialTemplate: null,
                      initialPrefill: {reportsTo: parentId},
                    })
                  }
                  onOpenTemplates={() => setShowGalleryModal(true)}
                  onOpenFlow={onTwin}
                  onChiefChat={onChiefChat}
                />
              ) : (
                <div className="bset-scroll">
                  <div className="bset-container">
                    {error ? <p className="bset-error">{error}</p> : null}
                    {statusNotice ? (
                      <p className="bset-notice">{statusNotice}</p>
                    ) : null}
                    {subPage
                      ? renderSettingsSubPage(selectedBot)
                      : renderSettingsRoot(selectedBot)}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="bset-loading">Loading Bots…</div>
          )}
        </main>

        {/* Right Panel: BotActivityPanel Mirror (shown in Bot Config mode) */}
        {centerMode === 'settings' ? (
          <aside className="bset-activity" data-testid="bot-activity-panel">
            <div className="bset-activity-head">
              <div className="bset-seg" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'home'}
                  className={`bset-seg-btn ${rightTab === 'home' ? 'is-active' : ''}`}
                  onClick={() => setRightTab('home')}
                >
                  {t(language, '动态', 'Activity')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'chats'}
                  className={`bset-seg-btn ${rightTab === 'chats' ? 'is-active' : ''}`}
                  onClick={() => setRightTab('chats')}
                >
                  {t(language, '对话', 'Chats')}
                  {history.length > 0 && (
                    <span className="bset-tab-count">{history.length}</span>
                  )}
                </button>
              </div>
              {selectedBot?.kind === 'chief' && (
                <div className="bset-watchdog-mini">
                  <span
                    className={`bset-status-dot ${state?.heartbeat.paused ? 'is-paused' : 'is-live'}`}
                    title={
                      state?.heartbeat.lastResult ?? 'Supervisor Heartbeat'
                    }
                  />
                  <button
                    type="button"
                    className="bset-icon-btn"
                    disabled={heartbeatBusy}
                    title={
                      state?.heartbeat.paused
                        ? t(language, '恢复巡检', 'Resume watchdog')
                        : t(language, '立即触发一次巡检', 'Run heartbeat now')
                    }
                    onClick={() =>
                      void handleHeartbeat(
                        state?.heartbeat.paused ? 'resume' : 'trigger',
                      )
                    }
                  >
                    <CdsIcon name="Refresh" size="xs" />
                  </button>
                </div>
              )}
            </div>

            <div className="bset-activity-body">
              {selectedBot && rightTab === 'home' ? (
                <BotBridgePanel
                  language={language}
                  bot={selectedBot}
                  key={selectedBot.id}
                  onOpenTwin={onTwin}
                  onHandOverThread={source =>
                    setHandoverModalState({open: true, source})
                  }
                  onRefreshState={() => void refreshState(selectedBot.id)}
                />
              ) : (
                <BotConversationList
                  key={selectedBotId}
                  botId={selectedBotId}
                  language={language}
                  threads={history}
                  onOpenThread={onOpenThread}
                />
              )}
            </div>
          </aside>
        ) : null}
      </div>

      {/* Existing Modals (conditionally mounted) */}
      {showGalleryModal ? (
        <BotTemplatesModal
          language={language}
          templates={fullTemplates}
          onClose={() => setShowGalleryModal(false)}
          onBlank={() => {
            setShowGalleryModal(false);
            setNewBotModalConfig({
              open: true,
              initialTemplate: null,
              initialStep: 'template',
            });
          }}
          onSelectTemplate={tpl => {
            setShowGalleryModal(false);
            setNewBotModalConfig({
              open: true,
              initialTemplate: tpl,
              initialStep: 'model',
            });
          }}
        />
      ) : null}

      {newBotModalConfig.open ? (
        <NewBotModal
          language={language}
          coreTemplates={coreTemplates}
          fullTemplates={fullTemplates}
          initialTemplate={newBotModalConfig.initialTemplate}
          initialStep={newBotModalConfig.initialStep}
          initialPrefill={newBotModalConfig.initialPrefill}
          onCancel={() => setNewBotModalConfig({open: false})}
          onOpenGallery={() => {
            setNewBotModalConfig({open: false});
            setShowGalleryModal(true);
          }}
          onDone={bot => {
            setNewBotModalConfig({open: false});
            setSelectedBotId(bot.id);
            void refreshState(bot.id);
          }}
        />
      ) : null}

      {showSettingsModal && selectedBot ? (
        <BotSettingsModal
          language={language}
          bot={selectedBot}
          installedSkills={selectedSkills}
          onCancel={() => setShowSettingsModal(false)}
          onArchived={() => {
            setShowSettingsModal(false);
            setSelectedBotId('chief-supervisor');
            void refreshState('chief-supervisor');
          }}
          onSaved={() => {
            setShowSettingsModal(false);
            void refreshState(selectedBot.id);
          }}
        />
      ) : null}

      {handoverModalState.open ? (
        <HandToBotModal
          language={language}
          bots={state?.bots ?? []}
          bridgeCounts={state?.bridgeCounts}
          defaultTargetBotId={selectedBot?.id}
          initialSource={handoverModalState.source}
          onCreateNewBot={prefill => {
            setHandoverModalState({open: false});
            setNewBotModalConfig({
              open: true,
              initialTemplate: null,
              initialStep: 'template',
              initialPrefill: prefill,
            });
          }}
          onClose={() => setHandoverModalState({open: false})}
          onCompleted={result => {
            setHandoverModalState({open: false});
            setSelectedBotId(result.newBotId);
            void refreshState(result.newBotId);
          }}
        />
      ) : null}
    </div>
  );
}
