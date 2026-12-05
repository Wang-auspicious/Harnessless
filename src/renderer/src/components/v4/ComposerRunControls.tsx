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
  readonly label: string;
  readonly description: string;
  readonly descriptionZh: string;
  readonly isDefault?: boolean;
  readonly hasInfo?: boolean;
}[] = [
  {
    value: 'low',
    label: 'Low',
    description: 'Quick replies to simple questions',
    descriptionZh: '简单问题快速回复',
  },
  {
    value: 'medium',
    label: 'Medium',
    description: 'Light, casual tasks',
    descriptionZh: '轻量日常任务',
  },
  {
    value: 'high',
    label: 'High',
    description: 'Balanced for everyday work',
    descriptionZh: '日常工程默认推荐',
    isDefault: true,
  },
  {
    value: 'extra',
    label: 'Extra',
    description: 'Complex, detailed work',
    descriptionZh: '复杂细致工程分析',
  },
  {
    value: 'max',
    label: 'Max',
    description: 'The hardest problems. Takes longest.',
    descriptionZh: '最高难度问题，耗时最长',
    hasInfo: true,
  },
];

const MODEL_PIN_LIMIT = 6;
const PINNED_MODELS_STORAGE_KEY = 'mp:composer:pinnedModels:v2';
const ULTRACODE_STORAGE_KEY = 'mp:composer:ultracode:v1';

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
  allowLocal = true,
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
  allowLocal?: boolean;
  thread?: boolean;
  context: ReactNode;
}) {
  type Menu = 'model' | 'permission' | 'effort';
  const uid = useId();
  const idPrefix = thread ? 'thread-composer-' + uid : 'composer';
  const [activePopup, setActivePopup] = useState<Menu | null>(null);
  const [popupPos, setPopupPos] = useState<AnchoredPopupPos>({left: 0});
  const root = useRef<HTMLDivElement>(null);
  const activeCli =
    activeEntry?.cliId ?? runOptions.cliId ?? coordinator?.harnessId;
  const canSelectMax = ['claude', 'claude-code', 'agy'].includes(
    activeCli ?? '',
  );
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
  const effortBtnRef = useRef<HTMLButtonElement | null>(null);

  const [modelMoreOpen, setModelMoreOpen] = useState(false);
  const [effortSubmenuOpen, setEffortSubmenuOpen] = useState(false);
  const [ultracode, setUltracode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(ULTRACODE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const effort: EffortLevelValue =
    runOptions.thinkingLevel === 'xhigh'
      ? 'extra'
      : (runOptions.thinkingLevel ?? 'high');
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
    if (activePopup !== 'model') return;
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
  }, [activePopup]);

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

  const togglePinModel = (key: string): void => {
    setPinnedModelKeys(prev => {
      const base = prev ?? effectivePinnedEntries.map(e => e.key);
      const exists = base.includes(key);
      const next = exists
        ? base.filter(k => k !== key)
        : [...base.slice(0, MODEL_PIN_LIMIT - 1), key];
      try {
        window.localStorage.setItem(
          PINNED_MODELS_STORAGE_KEY,
          JSON.stringify(next),
        );
      } catch {
        // Ignore quota errors.
      }
      return next;
    });
  };

  const effortMeta =
    EFFORT_LEVELS.find(e => e.value === effort) ?? EFFORT_LEVELS[2]!;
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
            className="mpw-claude-foot-btn is-model"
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
              openAnchoredPopup('model', modelBtnRef.current, 318, 340, true);
            }}
            title={t(
              language,
              '切换模型与推理深度',
              'Switch model & reasoning effort',
            )}
            onClick={() => {
              setEffortSubmenuOpen(false);
              openAnchoredPopup('model', modelBtnRef.current, 318, 340, true);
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
              {(runOptions.model && activeEntry?.provider
                ? activeEntry.provider + ' · ' + runOptions.model
                : runOptions.model) ||
                (coordinator?.resolvedModelLabel
                  ? localizeResolvedModelLabel(
                      coordinator.resolvedModelLabel,
                      language,
                    )
                  : (modelLabel ?? t(language, '默认模型', 'Default model')))}
            </span>
          </button>
        }
        effort={
          <button
            disabled={!canSetEffort}
            ref={effortBtnRef}
            type="button"
            className="mpw-claude-foot-btn is-effort-muted"
            id={idPrefix + '-effort'}
            data-testid={thread ? 'thread-composer-effort' : undefined}
            aria-label={`Reasoning effort: ${effortMeta.label}`}
            aria-haspopup="dialog"
            aria-expanded={
              activePopup === 'effort' ||
              (activePopup === 'model' && effortSubmenuOpen)
            }
            title={t(
              language,
              `推理强度：${effortMeta.label}`,
              `Effort: ${effortMeta.label}`,
            )}
            onClick={() => {
              if (activePopup === 'model') {
                setEffortSubmenuOpen(prev => !prev);
              } else {
                setEffortSubmenuOpen(true);
                openAnchoredPopup(
                  'effort',
                  effortBtnRef.current,
                  280,
                  320,
                  true,
                );
              }
            }}
          >
            <span id={idPrefix + '-effort-label'}>
              {canSetEffort
                ? effortMeta.label
                : t(language, '模型默认', 'Model default')}
            </span>
          </button>
        }
        mode={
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
          {effectivePinnedEntries.length === 0 ? (
            <div className="mpw-model-note">
              {t(
                language,
                '暂无已启用模型，请在设置中添加供应商。',
                'No models available. Configure providers in Settings.',
              )}
            </div>
          ) : (
            effectivePinnedEntries.map((entry, idx) => {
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
              const ctxK = Math.round((entry.contextWindow || 272_000) / 1000);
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
                  onClick={() => {
                    closeModelMenu();
                    setRunOptions({
                      cliId: entry.cliId,
                      providerId: entry.providerId,
                      model: entry.modelId,
                      thinkingLevel:
                        runOptions.thinkingLevel === 'max' &&
                        !['claude', 'agy'].includes(entry.cliId ?? '')
                          ? 'xhigh'
                          : runOptions.thinkingLevel,
                    });
                  }}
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
            })
          )}

          <hr className="mpw-model-divider" />

          {/* Effort Row Inside Model Menu (1:1 Image 5) */}
          <button
            type="button"
            disabled={!canSetEffort}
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
              <span>{effortMeta.label}</span>
              <CdsIcon name="CaretRight" size="xs" />
            </span>
          </button>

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
              setModelMoreOpen(prev => !prev);
            }}
          >
            <span className="mpw-model-label">
              {t(language, '更多模型 (Pin)', 'More models')}
            </span>
            <span className="mpw-model-chevron">
              <CdsIcon name="CaretRight" size="xs" />
            </span>
          </button>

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

          {/* Docked Right-Side Effort Submenu (1:1 Image 5) */}
          {effortSubmenuOpen ? (
            <div
              className="mpw-effort-submenu"
              id={idPrefix + '-effort-menu'}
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
                {EFFORT_LEVELS.filter(
                  lvl => lvl.value !== 'max' || canSelectMax,
                ).map(lvl => {
                  const selected = effort === lvl.value;
                  return (
                    <button
                      key={lvl.value}
                      type="button"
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
              <hr className="mpw-model-divider" />
              <label className="mpw-ultracode-row">
                <span>Ultracode</span>
                <input
                  type="checkbox"
                  checked={ultracode}
                  onChange={e => {
                    const next = e.target.checked;
                    setUltracode(next);
                    try {
                      window.localStorage.setItem(
                        ULTRACODE_STORAGE_KEY,
                        next ? '1' : '0',
                      );
                    } catch {
                      // ignore
                    }
                  }}
                />
                <span
                  className={`mpw-ios-switch ${ultracode ? 'is-on' : ''}`}
                  aria-hidden="true"
                />
              </label>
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
                const pinned = effectivePinnedEntries.some(
                  p => p.key === entry.key,
                );
                const brandId = resolveBrandForAgent({
                  bindingKind: entry.bindingKind,
                  providerId: entry.providerId,
                  harnessId: entry.harnessId,
                });
                return (
                  <button
                    key={entry.key}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={pinned}
                    className="mpw-model-pin-row"
                    onClick={() => togglePinModel(entry.key)}
                  >
                    <span className="mpw-model-pin-box">
                      {pinned ? <CdsIcon name="Check" size="xs" /> : null}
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

      {/* Standalone Effort Popover when clicking muted "High" directly */}
      {activePopup === 'effort' ? (
        <div
          className="mpw-effort-submenu is-standalone"
          id={idPrefix + '-effort-menu'}
          role="dialog"
          aria-label="Reasoning effort"
          style={popupPosToStyle(popupPos)}
        >
          <p className="mpw-effort-intro">
            {t(
              language,
              '更高的推理深度会给出更严谨的分析，但耗时更长并更快消耗额度。',
              'Higher effort means more thorough responses, but takes longer and uses your limits faster.',
            )}
          </p>
          <div className="mpw-effort-options">
            {EFFORT_LEVELS.filter(
              lvl => lvl.value !== 'max' || canSelectMax,
            ).map(lvl => {
              const selected = effort === lvl.value;
              return (
                <button
                  key={lvl.value}
                  type="button"
                  className={`mpw-effort-option ${selected ? 'is-selected' : ''}`}
                  onClick={() => {
                    setEffort(lvl.value);
                    setActivePopup(null);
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
                      {language === 'en' ? lvl.description : lvl.descriptionZh}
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
          <hr className="mpw-model-divider" />
          <label className="mpw-ultracode-row">
            <span>Ultracode</span>
            <input
              type="checkbox"
              checked={ultracode}
              onChange={e => {
                const next = e.target.checked;
                setUltracode(next);
                try {
                  window.localStorage.setItem(
                    ULTRACODE_STORAGE_KEY,
                    next ? '1' : '0',
                  );
                } catch {
                  // ignore
                }
              }}
            />
            <span
              className={`mpw-ios-switch ${ultracode ? 'is-on' : ''}`}
              aria-hidden="true"
            />
          </label>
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
