import {createPortal} from 'react-dom';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {FilePenLine, Hand, ShieldAlert, ShieldCheck} from 'lucide-react';
import {
  DEFAULT_CLI_PERMISSION_MODE,
  type CliPermissionMode,
} from '../../../../shared/cli-permission-mode.ts';
import {
  agentChatPermissionModes,
  chatAsksNoApprovals,
  savedChatPermissionMode,
} from '../../../../shared/cli-permission-support.ts';
import type {
  ConversationRunOptions,
  AgentPersonaRecord,
} from '../../../../shared/v4-types.ts';
import {ComposerToolbar, hasCliEffort} from './ConversationComposer.tsx';
import type {ModelCatalogEntry} from './composer-models.ts';
import {
  anchorAboveRect,
  anchorSiblingPopup,
  popupPosToStyle,
  type AnchoredPopupPos,
  type AnchoredPopupPlacement,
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

function resolveCliIdForPermission(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  if (raw === 'claude-code') return 'claude';
  if (raw === 'gemini-cli') return 'gemini';
  if (raw === 'master' || raw === 'native-api') return undefined;
  return raw;
}

function PermissionModeIcon({mode}: {readonly mode: CliPermissionMode}) {
  if (mode === 'full-access') return <ShieldAlert size={13} />;
  if (mode === 'auto') return <ShieldCheck size={13} />;
  if (mode === 'accept-edits') return <FilePenLine size={13} />;
  return <Hand size={13} />;
}

function permissionModeOptionMeta(
  mode: CliPermissionMode,
  language: StudioLang,
): {
  readonly shortLabel: string;
  readonly label: string;
  readonly desc: string;
} {
  if (mode === 'full-access') {
    return {
      shortLabel: t(language, '完全权限', 'Full access'),
      label: t(language, '完全权限 (默认)', 'Full access (default)'),
      desc: t(
        language,
        '免确认直接执行工具与命令',
        'Run tools and commands without confirmation prompts',
      ),
    };
  }
  if (mode === 'auto') {
    return {
      shortLabel: t(language, '自动审批', 'Auto'),
      label: t(language, '自动审批', 'Auto'),
      desc: t(
        language,
        '自动评估安全操作，高风险仍询问',
        'Auto-approve safe actions, ask on risky ones',
      ),
    };
  }
  if (mode === 'accept-edits') {
    return {
      shortLabel: t(language, '自动接受编辑', 'Accept edits'),
      label: t(language, '自动接受编辑', 'Accept edits'),
      desc: t(
        language,
        '自动应用文件编辑，命令执行前询问',
        'Approve file edits automatically, ask before commands',
      ),
    };
  }
  return {
    shortLabel: t(language, '每次询问', 'Ask'),
    label: t(language, '每次询问', 'Ask'),
    desc: t(
      language,
      '编辑文件或执行命令前向你确认',
      'Ask before editing files or running commands',
    ),
  };
}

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
  permissionMode,
  onChangePermissionMode,
  defaultCliId,
  onOpenSettings,
  onRefreshModels,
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
  permissionMode?: CliPermissionMode;
  onChangePermissionMode?: (mode: CliPermissionMode) => void | Promise<void>;
  defaultCliId?: string;
  canSetEffort?: boolean;
  onOpenSettings?: () => void;
  onRefreshModels?: () => void;
  fixedLive?: boolean;
  thread?: boolean;
  context: ReactNode;
}) {
  type Menu = 'model' | 'permission';
  const uid = useId();
  const idPrefix = thread ? 'thread-composer-' + uid : 'composer';
  const [activePopup, setActivePopup] = useState<Menu | null>(null);
  const [popupPos, setPopupPos] = useState<AnchoredPopupPos>({
    left: 10,
    maxHeight: window.innerHeight - 20,
  });
  const [siblingPlacement, setSiblingPlacement] =
    useState<AnchoredPopupPlacement>({
      pos: {left: 10, maxHeight: window.innerHeight - 20},
      side: 'right',
    });
  const root = useRef<HTMLDivElement>(null);
  const activeCli =
    activeEntry?.cliId ?? runOptions.cliId ?? coordinator?.harnessId;
  const resolvedPermissionCli =
    activeEntry?.bindingKind === 'provider_model'
      ? undefined
      : resolveCliIdForPermission(
          activeEntry?.cliId ??
            runOptions.cliId ??
            coordinator?.harnessId ??
            defaultCliId,
        );
  const permissionSupport = resolvedPermissionCli
    ? agentChatPermissionModes(resolvedPermissionCli)
    : null;
  const nativeFullAccessCli = Boolean(
    resolvedPermissionCli && chatAsksNoApprovals(resolvedPermissionCli),
  );
  const effectivePermissionMode = permissionSupport
    ? savedChatPermissionMode(
        permissionSupport,
        permissionMode ??
          runOptions.permissionMode ??
          DEFAULT_CLI_PERMISSION_MODE,
      )
    : DEFAULT_CLI_PERMISSION_MODE;
  const permissionMeta = permissionModeOptionMeta(
    effectivePermissionMode,
    language,
  );
  const pickerModes = permissionSupport
    ? [...permissionSupport.modes].reverse()
    : [];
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
    setEffortSubmenuOpen(false);
  }
  function openSiblingPopup(id: 'effort' | 'more', _width: number): void {
    if (id === 'effort') {
      setModelMoreOpen(false);
      setEffortSubmenuOpen(true);
    } else {
      setEffortSubmenuOpen(false);
      setModelMoreOpen(true);
    }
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
  const effortTriggerRef = useRef<HTMLButtonElement | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);

  const [modelMoreOpen, setModelMoreOpen] = useState(false);
  const [effortSubmenuOpen, setEffortSubmenuOpen] = useState(false);
  useEffect(() => {
    if (activePopup !== 'model' || (!effortSubmenuOpen && !modelMoreOpen))
      return;
    const anchor = effortSubmenuOpen
      ? effortTriggerRef.current
      : moreTriggerRef.current;
    if (!anchor) return;
    const update = () => {
      setSiblingPlacement(
        anchorSiblingPopup(anchor, effortSubmenuOpen ? 280 : 320, 320),
      );
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [activePopup, effortSubmenuOpen, modelMoreOpen]);

  const availableEffortLevels = useMemo(() => {
    const modelEfforts = activeEntry?.supportedEfforts;
    if (Array.isArray(modelEfforts)) {
      return EFFORT_LEVELS.filter(lvl =>
        modelEfforts.includes(lvl.backendValue),
      );
    }
    if (canSetEffort) {
      const allowMax =
        activeEntry?.supportsEffort === true &&
        ['claude', 'claude-code', 'agy'].includes(activeCli ?? '');
      return EFFORT_LEVELS.filter(lvl => lvl.value !== 'max' || allowMax);
    }
    return [];
  }, [
    activeCli,
    activeEntry?.supportedEfforts,
    activeEntry?.supportsEffort,
    canSetEffort,
  ]);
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
    let nextThinkingLevel: ConversationRunOptions['thinkingLevel'];
    if (Array.isArray(supported)) {
      const currentEffort = runOptions.thinkingLevel ?? 'high';
      nextThinkingLevel =
        supported.length > 0
          ? supported.includes(currentEffort)
            ? currentEffort
            : (entry.defaultEffort ?? supported[0])
          : undefined;
    } else {
      const nextCli = entry.cliId ?? undefined;
      const supportsEffort = entry.providerId
        ? entry.supportsEffort === true
        : hasCliEffort(nextCli);
      const nextMax =
        supportsEffort &&
        ['claude', 'claude-code', 'agy'].includes(nextCli ?? '');
      const requested =
        runOptions.thinkingLevel === 'xhigh'
          ? 'extra'
          : (runOptions.thinkingLevel ?? 'high');
      const allowed: readonly EffortLevelValue[] = nextMax
        ? ['low', 'medium', 'high', 'extra', 'max']
        : supportsEffort
          ? ['low', 'medium', 'high', 'extra']
          : [];
      const nextEffort = allowed.includes(requested) ? requested : 'high';
      nextThinkingLevel = allowed.length
        ? nextEffort === 'extra'
          ? 'xhigh'
          : nextEffort
        : undefined;
    }
    setRunOptions({
      cliId: entry.cliId,
      providerId: entry.providerId,
      model: entry.modelId,
      thinkingLevel: nextThinkingLevel,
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
          fixedLive ? null : nativeFullAccessCli ? (
            <span
              className="mpw-claude-foot-btn is-perm is-readonly"
              id={idPrefix + '-permission'}
              data-testid={
                thread ? 'thread-composer-mode' : 'composer-permission-badge'
              }
              title={t(
                language,
                'Pi 原生全权限运行，无需审批弹窗',
                'Pi runs with native full access without approval prompts',
              )}
            >
              <ShieldCheck size={13} />
              <span className="mpw-perm-label">
                {t(language, '原生全权限', 'Native full access')}
              </span>
            </span>
          ) : permissionSupport ? (
            <button
              ref={permBtnRef}
              type="button"
              className="mpw-claude-foot-btn is-perm"
              id={idPrefix + '-permission'}
              data-testid={
                thread ? 'thread-composer-mode' : 'composer-permission-btn'
              }
              aria-haspopup="listbox"
              aria-expanded={activePopup === 'permission'}
              title={t(language, '切换 CLI 权限模式', 'CLI permission mode')}
              onClick={() =>
                openAnchoredPopup(
                  'permission',
                  permBtnRef.current,
                  252,
                  210,
                  true,
                )
              }
            >
              <PermissionModeIcon mode={effectivePermissionMode} />
              <span className="mpw-perm-label">
                {permissionMeta.shortLabel}
              </span>
            </button>
          ) : null
        }
      />

      {/* 1:1 Image 5 Model Picker + Inline Effort Submenu */}
      {activePopup === 'model' ? (
        <div
          ref={modelMenuRef}
          className="mpw-model-menu is-claude-model-card is-claude-popup"
          id={idPrefix + '-model-menu'}
          role="listbox"
          aria-label="Model catalog"
          onKeyDown={onModelKeyDown}
          style={popupPosToStyle(popupPos)}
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
                          <span
                            className="mpw-model-source"
                            title={entry.provider}
                          >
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
              ref={effortTriggerRef}
              type="button"
              data-testid="effort-menu-trigger"
              className={`mpw-model-row mpw-effort-trigger-row ${effortSubmenuOpen ? 'is-open' : ''}`}
              aria-expanded={effortSubmenuOpen}
              onMouseEnter={() => {
                openSiblingPopup('effort', 280);
              }}
              onClick={() => {
                if (effortSubmenuOpen) {
                  setEffortSubmenuOpen(false);
                } else {
                  openSiblingPopup('effort', 280);
                }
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
              ref={moreTriggerRef}
              type="button"
              className="mpw-model-row mpw-model-more"
              aria-expanded={modelMoreOpen}
              onMouseEnter={() => {
                openSiblingPopup('more', 320);
              }}
              onClick={() => {
                openSiblingPopup('more', 320);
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

          {/* Viewport-clamped Dynamic Effort Submenu */}
          {effortSubmenuOpen && hasEffortChoices
            ? createPortal(
                <div
                  className="mpw-effort-submenu is-claude-popup"
                  id={idPrefix + '-effort-menu'}
                  data-testid="effort-submenu-popup"
                  role="dialog"
                  aria-label="Reasoning effort"
                  data-side={siblingPlacement.side}
                  style={popupPosToStyle(siblingPlacement.pos)}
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
                </div>,
                document.body,
              )
            : null}

          {modelMoreOpen
            ? createPortal(
                <div
                  className="mpw-model-menu mpw-model-more-panel is-claude-popup"
                  role="group"
                  aria-label="More models"
                  style={popupPosToStyle(siblingPlacement.pos)}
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
                          <span
                            className="mpw-model-source"
                            title={entry.provider}
                          >
                            · {entry.provider}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>,
                document.body,
              )
            : null}
        </div>
      ) : null}

      {/* Real CLI Permission Mode Popover */}
      {activePopup === 'permission' && permissionSupport ? (
        <div
          className="mpw-perm-menu mp-permission-menu-seat"
          id={idPrefix + '-permission-menu'}
          data-testid="composer-permission-menu"
          role="listbox"
          style={popupPosToStyle(popupPos)}
        >
          {pickerModes.map(modeId => {
            const opt = permissionModeOptionMeta(modeId, language);
            const isActive = effectivePermissionMode === modeId;
            return (
              <button
                key={modeId}
                type="button"
                role="option"
                aria-selected={isActive}
                data-permission-mode={modeId}
                className={`mpw-perm-row ${isActive ? 'is-active' : ''}`}
                onClick={() => {
                  setActivePopup(null);
                  setRunOptions({permissionMode: modeId});
                  void onChangePermissionMode?.(modeId);
                }}
              >
                <PermissionModeIcon mode={modeId} />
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
