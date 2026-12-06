import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type {
  ConversationRunOptions,
  AgentPersonaRecord,
} from '../../../../shared/v4-types.ts';
import {ComposerToolbar} from './ConversationComposer.tsx';
import type {ModelCatalogEntry} from './composer-models.ts';
import {
  anchorAboveRect,
  popupPosToStyle,
  type AnchoredPopupPos,
} from './composer-popup.ts';
import {AgentBrandIcon, resolveBrandForAgent} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {
  localizeResolvedModelLabel,
  t,
  type StudioLang,
} from './studioLocale.ts';
export type EffortLevelValue = 'low' | 'medium' | 'high' | 'extra' | 'max';

const EFFORT_LEVELS: readonly {
  readonly value: EffortLevelValue;
  readonly backendValue: import('../../../../shared/v4-types.ts').ChatReasoningEffort;
  readonly label: string;
  readonly description: string;
  readonly descriptionZh: string;
  readonly isDefault?: boolean;
  readonly hasInfo?: boolean;
}[] = [
  {
    value: 'low',
    backendValue: 'low',
    label: 'Low',
    description: 'Quick replies to simple questions',
    descriptionZh: '简单问题快速回复',
  },
  {
    value: 'medium',
    backendValue: 'medium',
    label: 'Medium',
    description: 'Light, casual tasks',
    descriptionZh: '轻量日常任务',
  },
  {
    value: 'high',
    backendValue: 'high',
    label: 'High',
    description: 'Balanced for everyday work',
    descriptionZh: '日常工程默认推荐',
    isDefault: true,
  },
  {
    value: 'extra',
    backendValue: 'xhigh',
    label: 'Extra',
    description: 'Complex, detailed work',
    descriptionZh: '复杂细致工程分析',
  },
  {
    value: 'max',
    backendValue: 'max',
    label: 'Max',
    description: 'The hardest problems. Takes longest.',
    descriptionZh: '最高难度问题，耗时最长',
    hasInfo: true,
  },
];

const MODEL_PIN_LIMIT = 14;
const PINNED_MODELS_STORAGE_KEY = 'mp:composer:pinnedModels:v3';

export function ComposerRunControls({
  modelCatalog,
  coordinator,
  activeEntry,
  language,
  theme,
  modelLabel,
  runOptions,
  setRunOptions,
  canSetEffort,
  executionMode,
  onOpenSettings,
  onRefreshModels,
  allowLocal = true,
  fixedLive = false,
  thread = false,
  context,
}: {
  modelCatalog: readonly ModelCatalogEntry[];
  coordinator?: AgentPersonaRecord;
  activeEntry?: ModelCatalogEntry;
  language: StudioLang;
  theme: 'light' | 'dark';
  modelLabel?: string;
  runOptions: ConversationRunOptions;
  setRunOptions: (patch: Partial<ConversationRunOptions>) => void;
  executionMode: NonNullable<ConversationRunOptions['mode']>;
  canSetEffort?: boolean;
  onOpenSettings?: () => void;
  onRefreshModels?: () => void;
  allowLocal?: boolean;
  fixedLive?: boolean;
  thread?: boolean;
  context: ReactNode;
}) {
  type Menu = 'model' | 'permission';
  const uid = useId();
  const idPrefix = thread ? 'thread-composer-' + uid : 'composer';
  const [activePopup, setActivePopup] = useState<Menu | null>(null);
  const [popupPos, setPopupPos] = useState<AnchoredPopupPos>({left: 0});
  const root = useRef<HTMLDivElement>(null);
  const executionLabel =
    executionMode === 'live'
      ? t(language, '实时', 'Live')
      : executionMode === 'local'
        ? t(language, '沙箱', 'Sandbox')
        : 'Auto';
  function openAnchoredPopup(
    id: Menu,
    anchor: HTMLElement | null,
    width: number,
    height: number,
    align: boolean,
  ) {
    setPopupPos(anchorAboveRect(anchor, width, height, align));
    setActivePopup(current => (current === id ? null : id));
    setModelMoreOpen(false);
  }
  useEffect(() => {
    if (!activePopup) return;
    const dismiss = (e: PointerEvent) => {
      if (
        !root.current?.contains(e.target as Node) ||
        (e.target as Element).closest('.is-claude-ring')
      )
        setActivePopup(null);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActivePopup(null);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [activePopup]);
  const permBtnRef = useRef<HTMLButtonElement | null>(null);
  const modelBtnRef = useRef<HTMLButtonElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const modelOpeningFocus = useRef<'current' | 'first' | 'last'>('current');

  const [modelMoreOpen, setModelMoreOpen] = useState(false);
  const [effortSubmenuOpen, setEffortSubmenuOpen] = useState(false);
  const availableEffortLevels = useMemo(() => {
    const modelEfforts = activeEntry?.supportedEfforts;
    if (Array.isArray(modelEfforts)) {
      return EFFORT_LEVELS.filter(lvl =>
        modelEfforts.includes(lvl.backendValue),
      );
    }
    if (canSetEffort) {
      return EFFORT_LEVELS.filter(lvl =>
        (['low', 'medium', 'high'] as const).includes(
          lvl.backendValue as 'low' | 'medium' | 'high',
        ),
      );
    }
    return [];
  }, [activeEntry?.supportedEfforts, canSetEffort]);
  const hasEffortChoices = availableEffortLevels.length > 0;
  const rawEffort: EffortLevelValue =
    runOptions.thinkingLevel === 'xhigh'
      ? 'extra'
      : (runOptions.thinkingLevel ?? 'high');
  const effortMeta =
    availableEffortLevels.find(e => e.value === rawEffort) ??
    availableEffortLevels.find(
      e => e.backendValue === activeEntry?.defaultEffort,
    ) ??
    availableEffortLevels.find(e => e.value === 'high') ??
    availableEffortLevels[0];
  const effort: EffortLevelValue = effortMeta?.value ?? 'high';
  const setEffort = (value: EffortLevelValue) =>
    setRunOptions({thinkingLevel: value === 'extra' ? 'xhigh' : value});
  const [pinnedModelKeys, setPinnedModelKeys] = useState<string[] | null>(
    () => {
      try {
        const raw = window.localStorage.getItem(PINNED_MODELS_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) {
            return parsed.filter((x): x is string => typeof x === 'string');
          }
        }
      } catch {
        // Ignore storage read errors.
      }
      return null;
    },
  );

  const modelOptions = (): HTMLButtonElement[] =>
    Array.from(
      modelMenuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="option"]',
      ) ?? [],
    );

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (
        !thread &&
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'i'
      ) {
        event.preventDefault();
        setEffortSubmenuOpen(false);
        openAnchoredPopup('model', modelBtnRef.current, 326, 420, true);
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [thread]);

  useEffect(() => {
    if (activePopup !== 'model') return;
    onRefreshModels?.();
    const options = modelOptions();
    const target =
      modelOpeningFocus.current === 'last'
        ? options.at(-1)
        : modelOpeningFocus.current === 'first'
          ? options[0]
          : (options.find(
              option => option.getAttribute('aria-selected') === 'true',
            ) ?? options[0]);
    (
      target ?? modelMenuRef.current?.querySelector<HTMLButtonElement>('button')
    )?.focus();
    modelOpeningFocus.current = 'current';
  }, [activePopup, onRefreshModels]);

  function closeModelMenu(): void {
    setActivePopup(null);
    setModelMoreOpen(false);
    setEffortSubmenuOpen(false);
    modelBtnRef.current?.focus();
  }

  function onModelKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeModelMenu();
      return;
    }
    const options = modelOptions();
    if (/^[1-9]$/.test(event.key)) {
      const target = options.find(
        option => option.getAttribute('aria-keyshortcuts') === event.key,
      );
      if (target) {
        event.preventDefault();
        target.click();
      }
      return;
    }
    if (
      !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) ||
      !options.length
    )
      return;
    const current = options.findIndex(
      option => option === document.activeElement,
    );
    const index =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? options.length - 1
          : event.key === 'ArrowDown'
            ? (current + 1) % options.length
            : current <= 0
              ? options.length - 1
              : current - 1;
    event.preventDefault();
    options[index]?.focus();
  }

  const effectivePinnedEntries = useMemo<readonly ModelCatalogEntry[]>(() => {
    const byKey = new Map(modelCatalog.map(m => [m.key, m]));
    if (!pinnedModelKeys) return modelCatalog.slice(0, MODEL_PIN_LIMIT);
    return pinnedModelKeys
      .flatMap(key => byKey.get(key) ?? [])
      .slice(0, MODEL_PIN_LIMIT);
  }, [modelCatalog, pinnedModelKeys]);

  function selectModel(entry: ModelCatalogEntry) {
    closeModelMenu();
    const supported = entry.supportedEfforts;
    const currentEffort = runOptions.thinkingLevel ?? 'high';
    const nextEffort =
      supported && supported.length > 0
        ? supported.includes(currentEffort)
          ? currentEffort
          : (entry.defaultEffort ?? supported[0])
        : undefined;
    setRunOptions({
      cliId: entry.cliId,
      providerId: entry.providerId,
      model: entry.modelId,
      thinkingLevel: nextEffort,
    });
    const recent = [
      entry.key,
      ...effectivePinnedEntries
        .map(e => e.key)
        .filter(key => key !== entry.key),
    ].slice(0, MODEL_PIN_LIMIT);
    setPinnedModelKeys(recent);
    try {
      window.localStorage.setItem(
        PINNED_MODELS_STORAGE_KEY,
        JSON.stringify(recent),
      );
    } catch {
      /* Keep the selection for this window. */
    }
  }

  return (
    <div
      ref={root}
      className="composer-run-controls"
      style={{display: 'contents'}}
    >
      <ComposerToolbar
        context={context}
        model={
          <button
            ref={modelBtnRef}
            type="button"
            className="mpw-claude-foot-btn is-model is-model-effort"
            id={idPrefix + '-model'}
            data-testid={thread ? 'thread-composer-model' : undefined}
            aria-haspopup="listbox"
            aria-controls={
              activePopup === 'model' ? idPrefix + '-model-menu' : undefined
            }
            aria-expanded={activePopup === 'model'}
            onKeyDown={event => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
              event.preventDefault();
              const edge = event.key === 'ArrowDown' ? 'first' : 'last';
              if (activePopup === 'model') {
                const options = modelOptions();
                (edge === 'first' ? options[0] : options.at(-1))?.focus();
                return;
              }
              modelOpeningFocus.current = edge;
              openAnchoredPopup('model', modelBtnRef.current, 326, 420, true);
            }}
            title={t(language, 'Model · Ctrl+Shift+I', 'Model · Ctrl+Shift+I')}
            onClick={() => {
              setEffortSubmenuOpen(false);
              openAnchoredPopup('model', modelBtnRef.current, 326, 420, true);
            }}
          >
            {coordinator || activeEntry ? (
              <AgentBrandIcon
                kernelId={resolveBrandForAgent({
                  avatarKey: activeEntry ? undefined : coordinator?.avatarKey,
                  bindingKind:
                    activeEntry?.bindingKind ?? coordinator?.bindingKind,
                  providerId:
                    activeEntry?.providerId ?? coordinator?.providerId,
                  harnessId: activeEntry?.harnessId ?? coordinator?.harnessId,
                })}
                theme={theme}
                size={14}
              />
            ) : null}
            <span className="mpw-perm-label" id={idPrefix + '-model-label'}>
              {activeEntry?.label ||
                (runOptions.model && activeEntry?.provider
                  ? activeEntry.provider +
                    ' · ' +
                    runOptions.model.split('/').at(-1)
                  : runOptions.model?.split('/').at(-1)) ||
                (coordinator?.resolvedModelLabel
                  ? localizeResolvedModelLabel(
                      coordinator.resolvedModelLabel,
                      language,
                    )
                  : (modelLabel ?? t(language, '默认模型', 'Default model')))}
            </span>
            {hasEffortChoices && effortMeta ? (
              <span
                className="mpw-effort-inline"
                id={idPrefix + '-effort-label'}
                data-testid={
                  thread ? 'thread-composer-effort' : 'composer-effort-label'
                }
              >
                {effortMeta.label}
              </span>
            ) : null}
          </button>
        }
        mode={
          fixedLive ? null : (
            <button
              ref={permBtnRef}
              type="button"
              className="mpw-claude-foot-btn is-perm"
              id={idPrefix + '-permission'}
              data-testid={thread ? 'thread-composer-mode' : undefined}
              aria-haspopup="listbox"
              aria-expanded={activePopup === 'permission'}
              title={t(language, '切换执行策略模式', 'Agent execution mode')}
              onClick={() =>
                openAnchoredPopup(
                  'permission',
                  permBtnRef.current,
                  224,
                  150,
                  true,
                )
              }
            >
              <span className="mpw-perm-label">{executionLabel}</span>
            </button>
          )
        }
      />

      {/* 1:1 Image 5 Model Picker + Inline Effort Submenu */}
      {activePopup === 'model' ? (
        <div
          ref={modelMenuRef}
          className="mpw-model-menu is-claude-model-card"
          id={idPrefix + '-model-menu'}
          role="listbox"
          aria-label="Model catalog"
          onKeyDown={onModelKeyDown}
          style={{
            ...popupPosToStyle(popupPos),
            overflow: 'visible',
          }}
        >
          {thread && (
            <button
              type="button"
              role="option"
              className="mpw-model-row is-claude-model-row"
              aria-selected={!runOptions.cliId && !runOptions.providerId}
              onClick={() => {
                setRunOptions({
                  cliId: undefined,
                  providerId: undefined,
                  model: undefined,
                });
                closeModelMenu();
              }}
            >
              <span className="mpw-model-label">{modelLabel}</span>
              {!runOptions.cliId && !runOptions.providerId && (
                <CdsIcon name="Check" size="xs" />
              )}
            </button>
          )}
          <div className="mpw-model-card-header">
            <span>
              {t(language, '模型 · 当前会话', 'Model · this session')}
            </span>
          </div>
          {effectivePinnedEntries.length === 0 ? (
            <div className="mpw-model-note">
              {t(
                language,
                '暂无已启用模型，请在设置中自动导入本地网关或添加供应商。',
                'No models available. Sync local gateway or add providers in Settings.',
              )}
            </div>
          ) : (
            <div className="mpw-model-pin-scroll">
              {effectivePinnedEntries.map((entry, idx) => {
                const isCurrent =
                  runOptions.cliId || runOptions.providerId
                    ? runOptions.model === entry.modelId &&
                      runOptions.cliId === entry.cliId &&
                      runOptions.providerId === entry.providerId
                    : coordinator?.bindingKind === entry.bindingKind &&
                      (entry.bindingKind === 'cli_harness'
                        ? coordinator?.harnessId === entry.harnessId &&
                          (!entry.modelId ||
                            coordinator?.modelId === entry.modelId)
                        : coordinator?.providerId === entry.providerId &&
                          coordinator?.modelId === entry.modelId);
                const brandId = resolveBrandForAgent({
                  bindingKind: entry.bindingKind,
                  providerId: entry.providerId,
                  harnessId: entry.harnessId,
                });
                const ctxK = Math.round(
                  (entry.contextWindow || 272_000) / 1000,
                );
                return (
                  <button
                    key={entry.key}
                    type="button"
                    role="option"
                    aria-selected={isCurrent}
                    aria-keyshortcuts={
                      !isCurrent && idx < 9 ? String(idx + 1) : undefined
                    }
                    className={`mpw-model-row is-claude-model-row ${isCurrent ? 'is-active' : ''}`}
                    onMouseEnter={() => {
                      setEffortSubmenuOpen(false);
                      setModelMoreOpen(false);
                    }}
                    onClick={() => selectModel(entry)}
                  >
                    <span className="mpw-model-row-stack">
                      <span className="mpw-model-row-title">
                        <AgentBrandIcon
                          kernelId={brandId}
                          theme={theme}
                          size={13}
                        />
                        <span className="mpw-model-label" title={entry.label}>
                          {entry.label}
                        </span>
                        {entry.provider ? (
                          <span className="mpw-model-dot-sep">
                            · {entry.provider}
                          </span>
                        ) : null}
                      </span>
                      <span className="mpw-model-ctx-sub">
                        {ctxK}K {t(language, '上下文窗口', 'context window')}
                      </span>
                    </span>
                    {isCurrent ? (
                      <span className="mpw-claude-check">
                        <CdsIcon name="Check" size="xs" />
                      </span>
                    ) : idx < 9 ? (
                      <kbd className="mpw-model-key">{idx + 1}</kbd>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}

          <hr className="mpw-model-divider" />

          {/* Dynamic Model-Driven Effort Row */}
          {hasEffortChoices ? (
            <button
              type="button"
              data-testid="effort-menu-trigger"
              className={`mpw-model-row mpw-effort-trigger-row ${effortSubmenuOpen ? 'is-open' : ''}`}
              aria-expanded={effortSubmenuOpen}
              onMouseEnter={() => {
                setModelMoreOpen(false);
                setEffortSubmenuOpen(true);
              }}
              onClick={() => {
                setModelMoreOpen(false);
                setEffortSubmenuOpen(prev => !prev);
              }}
            >
              <span className="mpw-model-label">
                {t(language, '推理深度 (Effort)', 'Effort')}
              </span>
              <span className="mpw-effort-row-val">
                <span>{effortMeta?.label ?? 'High'}</span>
                <CdsIcon name="CaretRight" size="xs" />
              </span>
            </button>
          ) : null}

          {modelCatalog.length > effectivePinnedEntries.length ? (
            <button
              type="button"
              className="mpw-model-row mpw-model-more"
              aria-expanded={modelMoreOpen}
              onMouseEnter={() => {
                setEffortSubmenuOpen(false);
                setModelMoreOpen(true);
              }}
              onClick={() => {
                setEffortSubmenuOpen(false);
                setModelMoreOpen(true);
              }}
            >
              <span className="mpw-model-label">
                {t(language, '全部模型', 'More models')}
              </span>
              <span className="mpw-model-chevron">
                <CdsIcon name="CaretRight" size="xs" />
              </span>
            </button>
          ) : null}

          {onOpenSettings && (
            <button
              type="button"
              className="mpw-model-row"
              onMouseEnter={() => {
                setEffortSubmenuOpen(false);
                setModelMoreOpen(false);
              }}
              onClick={() => {
                setActivePopup(null);
                onOpenSettings?.();
              }}
            >
              <span className="mpw-model-label">
                {t(
                  language,
                  '配置供应商与角色路由…',
                  'Configure providers & roles…',
                )}
              </span>
              <CdsIcon name="Settings" size="xs" />
            </button>
          )}

          {/* Docked Right-Side Dynamic Effort Submenu */}
          {effortSubmenuOpen && hasEffortChoices ? (
            <div
              className="mpw-effort-submenu"
              id={idPrefix + '-effort-menu'}
              data-testid="effort-submenu-popup"
              role="dialog"
              aria-label="Reasoning effort"
            >
              <p className="mpw-effort-intro">
                {t(
                  language,
                  '更高的推理深度会给出更严谨的分析，但耗时更长并更快消耗额度。',
                  'Higher effort means more thorough responses, but takes longer and uses your limits faster.',
                )}
              </p>
              <div className="mpw-effort-options">
                {availableEffortLevels.map(lvl => {
                  const selected = effort === lvl.value;
                  return (
                    <button
                      key={lvl.value}
                      type="button"
                      data-testid={`effort-option-${lvl.value}`}
                      className={`mpw-effort-option ${selected ? 'is-selected' : ''}`}
                      onClick={() => {
                        setEffort(lvl.value);
                      }}
                    >
                      <span className="mpw-effort-opt-copy">
                        <span className="mpw-effort-opt-head">
                          <strong>{lvl.label}</strong>
                          {lvl.isDefault ? (
                            <span className="mpw-effort-default-pill">
                              {t(language, '默认', 'Default')}
                            </span>
                          ) : null}
                          {lvl.hasInfo ? (
                            <span
                              className="mpw-effort-info-dot"
                              title={lvl.description}
                            >
                              i
                            </span>
                          ) : null}
                        </span>
                        <small>
                          {language === 'en'
                            ? lvl.description
                            : lvl.descriptionZh}
                        </small>
                      </span>
                      {selected ? (
                        <span className="mpw-claude-check">
                          <CdsIcon name="Check" size="xs" />
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {modelMoreOpen ? (
            <div
              className="mpw-model-menu mpw-model-more-panel"
              role="group"
              aria-label="More models"
              style={{
                left:
                  popupPos.left + 324 + 312 <= window.innerWidth
                    ? popupPos.left + 324
                    : Math.max(12, popupPos.left - 320),
                ...(popupPos.bottom !== undefined
                  ? {bottom: popupPos.bottom, top: 'auto'}
                  : {
                      top: Math.max(42, (popupPos.top ?? 200) - 40),
                    }),
              }}
            >
              {modelCatalog.map(entry => {
                const selected = activeEntry?.key === entry.key;
                const brandId = resolveBrandForAgent({
                  bindingKind: entry.bindingKind,
                  providerId: entry.providerId,
                  harnessId: entry.harnessId,
                });
                return (
                  <button
                    key={entry.key}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className="mpw-model-pin-row"
                    onClick={() => selectModel(entry)}
                  >
                    <span className="mpw-model-pin-box">
                      {selected ? <CdsIcon name="Check" size="xs" /> : null}
                    </span>
                    <span className="mpw-model-name">
                      <AgentBrandIcon
                        kernelId={brandId}
                        theme={theme}
                        size={14}
                      />
                      <span className="mpw-model-label" title={entry.label}>
                        {entry.label}
                      </span>
                      <span className="mpw-model-source" title={entry.provider}>
                        {entry.provider}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Permission Mode Popover */}
      {activePopup === 'permission' ? (
        <div
          className="mpw-perm-menu mp-permission-menu-seat"
          id={idPrefix + '-permission-menu'}
          role="listbox"
          style={popupPosToStyle(popupPos)}
        >
          {(
            [
              {
                id: 'auto',
                label: t(language, '自动协同 (Auto)', 'Auto'),
                desc: t(
                  language,
                  '优先真实接入，本地自动兜底',
                  'Route automatically',
                ),
              },
              {
                id: 'live',
                label: t(language, '实时 CLI (Live)', 'Live CLI'),
                desc: t(
                  language,
                  '严格使用真实 API / CLI 内核',
                  'Strict live provider/CLI',
                ),
              },
              {
                id: 'local',
                label: t(language, '本地沙箱 (Sandbox)', 'Sandbox only'),
                desc: t(
                  language,
                  '离线确定性本地推演',
                  'Offline deterministic mode',
                ),
              },
            ] as const
          )
            .filter(opt => allowLocal || opt.id !== 'local')
            .map(opt => {
              const isActive = executionMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  className={`mpw-perm-row ${isActive ? 'is-active' : ''}`}
                  onClick={() => {
                    setActivePopup(null);
                    setRunOptions({mode: opt.id});
                  }}
                >
                  <span className="mpw-perm-row-text">
                    <span className="mpw-perm-action">{opt.label}</span>
                    <small>{opt.desc}</small>
                  </span>
                  <span className="mpw-perm-trail">
                    {isActive ? (
                      <span className="mpw-claude-check">
                        <CdsIcon name="Check" size="xs" />
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
        </div>
      ) : null}
    </div>
  );
}
