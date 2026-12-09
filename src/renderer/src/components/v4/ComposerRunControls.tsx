import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Compass,
  FilePenLine,
  Hand,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import {
  DEFAULT_CLI_PERMISSION_MODE,
  type CliPermissionMode,
} from '../../../../shared/cli-permission-mode.ts';
import {
  agentChatPermissionModes,
  cliNativePermissionOptions,
  savedChatPermissionMode,
  type CliNativePermissionOption,
} from '../../../../shared/cli-permission-support.ts';
import type {
  ConversationRunOptions,
  AgentPersonaRecord,
} from '../../../../shared/v4-types.ts';
import {ComposerToolbar, hasCliEffort} from './ConversationComposer.tsx';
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

const KNOWN_CLI_PREFIXES = new Set([
  'pi',
  'codex',
  'claude',
  'claude-code',
  'agy',
  'antigravity',
  'gemini',
  'gemini-cli',
  'cursor',
  'opencode',
  'kimi',
  'hermes',
]);

export function parseCompactModelHint(raw?: string | null): {
  readonly cliId?: string;
  readonly shortModel?: string;
} {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const dotParts = trimmed
    .split(/\s*·\s*/)
    .map(p => p.trim())
    .filter(Boolean);
  let cliId: string | undefined;
  let modelPart = trimmed;
  if (dotParts.length >= 2) {
    const firstLower = dotParts[0]!.toLowerCase();
    if (KNOWN_CLI_PREFIXES.has(firstLower)) {
      cliId =
        firstLower === 'claude-code'
          ? 'claude'
          : firstLower === 'gemini-cli'
            ? 'gemini'
            : firstLower === 'antigravity'
              ? 'agy'
              : firstLower;
      modelPart = dotParts.slice(1).join(' · ');
    } else {
      modelPart = dotParts[dotParts.length - 1]!;
    }
  } else if (KNOWN_CLI_PREFIXES.has(trimmed.toLowerCase())) {
    const lower = trimmed.toLowerCase();
    cliId =
      lower === 'claude-code'
        ? 'claude'
        : lower === 'gemini-cli'
          ? 'gemini'
          : lower === 'antigravity'
            ? 'agy'
            : lower;
    return {cliId};
  }
  const shortModel = modelPart.includes('/')
    ? modelPart.split('/').at(-1)?.trim() || modelPart
    : modelPart;
  return {cliId, shortModel};
}

function resolveCliIdForPermission(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'claude-code') return 'claude';
  if (lower === 'gemini-cli') return 'gemini';
  if (lower === 'antigravity') return 'agy';
  if (lower === 'master' || lower === 'native-api') return undefined;
  return lower;
}

function PermissionModeIcon({mode}: {readonly mode: CliPermissionMode}) {
  if (mode === 'full-access') return <ShieldAlert size={13} />;
  if (mode === 'auto') return <ShieldCheck size={13} />;
  if (mode === 'dont-ask') return <ShieldOff size={13} />;
  if (mode === 'accept-edits') return <FilePenLine size={13} />;
  if (mode === 'plan') return <Compass size={13} />;
  return <Hand size={13} />;
}

function fallbackPermissionOption(
  mode: CliPermissionMode,
): CliNativePermissionOption {
  switch (mode) {
    case 'full-access':
      return {
        mode,
        nativeName: 'full-access',
        flagHint: 'full-access',
        descZh: '免确认直接执行工具与命令',
        descEn: 'Run tools and commands without confirmation prompts',
        isDefault: true,
      };
    case 'auto':
      return {
        mode,
        nativeName: 'auto',
        flagHint: 'auto',
        descZh: '自动评估安全操作，高风险仍询问',
        descEn: 'Auto-approve safe actions, ask on risky ones',
      };
    case 'dont-ask':
      return {
        mode,
        nativeName: 'dontAsk',
        flagHint: 'dontAsk',
        descZh: '免弹窗模式，拒绝未放行工具',
        descEn: 'Never prompt; deny non-allowed tools',
      };
    case 'accept-edits':
      return {
        mode,
        nativeName: 'acceptEdits',
        flagHint: 'acceptEdits',
        descZh: '自动应用文件编辑，命令执行前询问',
        descEn: 'Approve file edits automatically, ask before commands',
      };
    case 'plan':
      return {
        mode,
        nativeName: 'plan',
        flagHint: 'plan',
        descZh: '只读规划模式，制定方案不改文件',
        descEn: 'Read-only planning mode',
      };
    default:
      return {
        mode: 'ask',
        nativeName: 'default',
        flagHint: 'default',
        descZh: '编辑文件或执行命令前向你确认',
        descEn: 'Ask before editing files or running commands',
      };
  }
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
  const [modelSearch, setModelSearch] = useState('');
  const [popupPos, setPopupPos] = useState<AnchoredPopupPos>({
    left: 10,
    maxHeight: window.innerHeight - 20,
  });
  const lastModelRefreshAtRef = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const modelHint = parseCompactModelHint(modelLabel);
  const activeCli =
    activeEntry?.cliId ??
    runOptions.cliId ??
    coordinator?.harnessId ??
    defaultCliId ??
    modelHint.cliId;
  const resolvedPermissionCli =
    activeEntry?.bindingKind === 'provider_model'
      ? undefined
      : resolveCliIdForPermission(activeCli);
  const permissionSupport = resolvedPermissionCli
    ? agentChatPermissionModes(resolvedPermissionCli)
    : null;
  const nativeOptions = resolvedPermissionCli
    ? cliNativePermissionOptions(resolvedPermissionCli)
    : [];
  const effectivePermissionMode = permissionSupport
    ? savedChatPermissionMode(
        permissionSupport,
        permissionMode ??
          runOptions.permissionMode ??
          DEFAULT_CLI_PERMISSION_MODE,
      )
    : DEFAULT_CLI_PERMISSION_MODE;
  const activeNativeOption =
    nativeOptions.find(opt => opt.mode === effectivePermissionMode) ??
    fallbackPermissionOption(effectivePermissionMode);
  const resolvedBrand = resolveBrandForAgent({
    avatarKey: activeEntry ? undefined : coordinator?.avatarKey,
    bindingKind:
      activeEntry?.bindingKind ??
      (activeCli ? 'cli_harness' : coordinator?.bindingKind),
    providerId: activeEntry?.providerId ?? coordinator?.providerId,
    harnessId:
      activeEntry?.harnessId ??
      (activeCli === 'claude' ? 'claude-code' : activeCli) ??
      coordinator?.harnessId,
  });
  const compactModelDisplay = (() => {
    if (activeEntry?.label) {
      return (
        parseCompactModelHint(activeEntry.label).shortModel || activeEntry.label
      );
    }
    if (runOptions.model) {
      return (
        parseCompactModelHint(runOptions.model).shortModel || runOptions.model
      );
    }
    if (modelHint.shortModel) return modelHint.shortModel;
    if (coordinator?.resolvedModelLabel) {
      const localized = localizeResolvedModelLabel(
        coordinator.resolvedModelLabel,
        language,
      );
      return parseCompactModelHint(localized).shortModel || localized;
    }
    return modelLabel ?? t(language, '默认模型', 'Default model');
  })();
  function openAnchoredPopup(
    id: Menu,
    anchor: HTMLElement | null,
    width: number,
    height: number,
    align: boolean,
  ) {
    setPopupPos(anchorAboveRect(anchor, width, height, align));
    setModelSearch('');
    setActivePopup(current => (current === id ? null : id));
  }
  useEffect(() => {
    if (!activePopup) return;
    const dismiss = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.('.is-claude-popup, .mp-permission-menu-seat')) {
        return;
      }
      if (!root.current?.contains(target) || target?.closest('.is-claude-ring'))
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
        openAnchoredPopup('model', modelBtnRef.current, 344, 460, true);
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [thread]);

  useEffect(() => {
    if (activePopup !== 'model') return;
    const now = Date.now();
    if (
      onRefreshModels &&
      (modelCatalog.length === 0 ||
        now - lastModelRefreshAtRef.current > 30_000)
    ) {
      lastModelRefreshAtRef.current = now;
      queueMicrotask(() => onRefreshModels());
    }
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
  }, [activePopup, modelCatalog.length, onRefreshModels]);

  function closeModelMenu(): void {
    setActivePopup(null);
    setModelSearch('');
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
    if (modelCatalog.length === 0) return [];
    const byKey = new Map(modelCatalog.map(m => [m.key, m]));
    const resolved = (pinnedModelKeys ?? [])
      .flatMap(key => byKey.get(key) ?? [])
      .slice(0, MODEL_PIN_LIMIT);
    return resolved.length > 0
      ? resolved
      : modelCatalog.slice(0, Math.min(4, MODEL_PIN_LIMIT));
  }, [modelCatalog, pinnedModelKeys]);

  const groupedCatalog = useMemo(() => {
    const needle = modelSearch.trim().toLowerCase();
    const matches = (entry: ModelCatalogEntry) => {
      if (!needle) return true;
      return (
        entry.label.toLowerCase().includes(needle) ||
        (entry.modelId ?? '').toLowerCase().includes(needle) ||
        entry.provider.toLowerCase().includes(needle) ||
        (entry.cliId ?? '').toLowerCase().includes(needle)
      );
    };
    const filtered = modelCatalog.filter(matches);
    const groupLabelFor = (entry: ModelCatalogEntry): string => {
      if (entry.bindingKind === 'provider_model') {
        return entry.provider || t(language, 'API 模型', 'API Models');
      }
      switch (entry.cliId) {
        case 'pi':
          return 'Pi';
        case 'codex':
          return 'Codex';
        case 'claude':
          return 'Claude Code';
        case 'agy':
          return 'Antigravity';
        case 'opencode':
          return 'OpenCode';
        case 'gemini':
          return 'Gemini CLI';
        default:
          return entry.provider || 'CLI';
      }
    };
    const sections: {
      readonly id: string;
      readonly title: string;
      readonly entries: ModelCatalogEntry[];
    }[] = [];
    const seenInRecent = new Set<string>();
    if (!needle && effectivePinnedEntries.length > 0) {
      const recentList: ModelCatalogEntry[] = [];
      if (activeEntry) {
        recentList.push(activeEntry);
        seenInRecent.add(activeEntry.key);
      }
      for (const e of effectivePinnedEntries) {
        if (!seenInRecent.has(e.key) && recentList.length < 4) {
          recentList.push(e);
          seenInRecent.add(e.key);
        }
      }
      if (recentList.length > 0) {
        sections.push({
          id: 'recent',
          title: t(language, '最近 / 常用', 'Recent'),
          entries: recentList,
        });
      }
    }
    const byGroup = new Map<string, ModelCatalogEntry[]>();
    for (const entry of filtered) {
      if (!needle && seenInRecent.has(entry.key)) continue;
      const label = groupLabelFor(entry);
      const list = byGroup.get(label) ?? [];
      list.push(entry);
      byGroup.set(label, list);
    }
    for (const [title, entries] of byGroup.entries()) {
      sections.push({id: `grp:${title}`, title, entries});
    }
    return sections;
  }, [
    activeEntry,
    effectivePinnedEntries,
    language,
    modelCatalog,
    modelSearch,
  ]);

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
              openAnchoredPopup('model', modelBtnRef.current, 344, 460, true);
            }}
            title={t(language, 'Model · Ctrl+Shift+I', 'Model · Ctrl+Shift+I')}
            onClick={() => {
              openAnchoredPopup('model', modelBtnRef.current, 344, 460, true);
            }}
          >
            {coordinator || activeEntry || activeCli ? (
              <AgentBrandIcon
                kernelId={resolvedBrand}
                theme={theme}
                size={14}
              />
            ) : null}
            <span className="mpw-perm-label" id={idPrefix + '-model-label'}>
              {compactModelDisplay}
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
          !fixedLive && permissionSupport && nativeOptions.length > 0 ? (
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
              title={
                language === 'zh-CN'
                  ? `CLI 权限模式 · ${activeNativeOption.nativeName} (${activeNativeOption.flagHint})`
                  : `CLI permission mode · ${activeNativeOption.nativeName} (${activeNativeOption.flagHint})`
              }
              onClick={() =>
                openAnchoredPopup(
                  'permission',
                  permBtnRef.current,
                  286,
                  Math.min(340, 44 + nativeOptions.length * 48),
                  true,
                )
              }
            >
              <PermissionModeIcon mode={effectivePermissionMode} />
              <span className="mpw-perm-label">
                {activeNativeOption.nativeName}
              </span>
            </button>
          ) : null
        }
      />

      {/* Instant Single-Panel Full Model Picker (0ms render, CLI-grouped, viewport-clamped) */}
      {activePopup === 'model' ? (
        <div
          ref={modelMenuRef}
          className="mpw-model-menu is-claude-model-card is-claude-popup"
          id={idPrefix + '-model-menu'}
          data-testid="composer-model-menu"
          role="listbox"
          aria-label="Model catalog"
          onKeyDown={onModelKeyDown}
          style={popupPosToStyle(popupPos)}
        >
          {modelCatalog.length > 6 ? (
            <div className="mpw-model-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                value={modelSearch}
                onChange={e => setModelSearch(e.currentTarget.value)}
                onKeyDown={e => e.stopPropagation()}
                placeholder={t(
                  language,
                  `筛选全部 ${modelCatalog.length} 个模型…`,
                  `Filter ${modelCatalog.length} models…`,
                )}
                aria-label={t(language, '筛选模型', 'Filter models')}
              />
            </div>
          ) : (
            <div className="mpw-model-card-header">
              <span>
                {t(
                  language,
                  `全部模型 (${modelCatalog.length})`,
                  `All models (${modelCatalog.length})`,
                )}
              </span>
            </div>
          )}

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

          {modelCatalog.length === 0 ? (
            <div className="mpw-model-note">
              {t(
                language,
                '暂未检测到可用模型，请在设置中同步本机 CLI 或添加供应商。',
                'No models detected yet. Sync local CLIs or add providers in Settings.',
              )}
            </div>
          ) : groupedCatalog.length === 0 ? (
            <div className="mpw-model-note">
              {t(language, '没有匹配的模型', 'No matching models')}
            </div>
          ) : (
            <div className="mpw-model-pin-scroll">
              {groupedCatalog.map(section => (
                <div key={section.id} className="mpw-model-group">
                  <div className="mpw-model-group-label">
                    <span>{section.title}</span>
                    <span>{section.entries.length}</span>
                  </div>
                  {section.entries.map(entry => {
                    const isCurrent =
                      activeEntry?.key === entry.key ||
                      (runOptions.cliId || runOptions.providerId
                        ? runOptions.model === entry.modelId &&
                          runOptions.cliId === entry.cliId &&
                          runOptions.providerId === entry.providerId
                        : coordinator?.bindingKind === entry.bindingKind &&
                          (entry.bindingKind === 'cli_harness'
                            ? coordinator?.harnessId === entry.harnessId &&
                              (!entry.modelId ||
                                coordinator?.modelId === entry.modelId)
                            : coordinator?.providerId === entry.providerId &&
                              coordinator?.modelId === entry.modelId));
                    const brandId = resolveBrandForAgent({
                      bindingKind: entry.bindingKind,
                      providerId: entry.providerId,
                      harnessId: entry.harnessId,
                    });
                    const shortLabel =
                      parseCompactModelHint(entry.label).shortModel ||
                      entry.label;
                    const ctxK = Math.round(
                      (entry.contextWindow || 272_000) / 1000,
                    );
                    return (
                      <button
                        key={entry.key}
                        type="button"
                        role="option"
                        aria-selected={isCurrent}
                        data-model-key={entry.key}
                        className={`mpw-model-row is-claude-model-row is-compact-model-row ${isCurrent ? 'is-active' : ''}`}
                        onClick={() => selectModel(entry)}
                      >
                        <span className="mpw-model-row-stack">
                          <span className="mpw-model-row-title">
                            <AgentBrandIcon
                              kernelId={brandId}
                              theme={theme}
                              size={13}
                            />
                            <span
                              className="mpw-model-label"
                              title={entry.label}
                            >
                              {shortLabel}
                            </span>
                            {entry.provider ? (
                              <span
                                className="mpw-model-source"
                                title={entry.provider}
                              >
                                {entry.provider}
                              </span>
                            ) : null}
                          </span>
                          <span className="mpw-model-ctx-sub">{ctxK}K</span>
                        </span>
                        {isCurrent ? (
                          <span className="mpw-claude-check">
                            <CdsIcon name="Check" size="xs" />
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}

          {hasEffortChoices ? (
            <>
              <hr className="mpw-model-divider" />
              <div
                className="mpw-effort-inline-bar"
                data-testid="effort-inline-bar"
              >
                <span className="mpw-effort-inline-title">
                  {t(language, '推理深度', 'Effort')}
                </span>
                <div className="mpw-effort-pill-group" role="radiogroup">
                  {availableEffortLevels.map(lvl => {
                    const selected = effort === lvl.value;
                    return (
                      <button
                        key={lvl.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`mpw-effort-pill ${selected ? 'is-active' : ''}`}
                        title={
                          language === 'en'
                            ? lvl.description
                            : lvl.descriptionZh
                        }
                        onClick={() => setEffort(lvl.value)}
                      >
                        {lvl.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          ) : null}

          {onOpenSettings && (
            <>
              <hr className="mpw-model-divider" />
              <button
                type="button"
                className="mpw-model-row"
                onClick={() => {
                  setActivePopup(null);
                  onOpenSettings?.();
                }}
              >
                <span className="mpw-model-label">
                  {t(
                    language,
                    '配置供应商与模型…',
                    'Configure providers & models…',
                  )}
                </span>
                <CdsIcon name="Settings" size="xs" />
              </button>
            </>
          )}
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
          {nativeOptions.map(opt => {
            const isActive = effectivePermissionMode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                role="option"
                aria-selected={isActive}
                data-permission-mode={opt.mode}
                data-native-permission={opt.nativeName}
                className={`mpw-perm-row ${isActive ? 'is-active' : ''}`}
                onClick={() => {
                  setActivePopup(null);
                  setRunOptions({permissionMode: opt.mode});
                  void onChangePermissionMode?.(opt.mode);
                }}
              >
                <PermissionModeIcon mode={opt.mode} />
                <span className="mpw-perm-row-text">
                  <span className="mpw-perm-action">
                    {opt.nativeName}
                    {opt.isDefault ? (
                      <span className="mpw-perm-default-tag">
                        {t(language, ' · 默认', ' · default')}
                      </span>
                    ) : null}
                  </span>
                  <small>
                    {language === 'zh-CN' ? opt.descZh : opt.descEn}
                  </small>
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
