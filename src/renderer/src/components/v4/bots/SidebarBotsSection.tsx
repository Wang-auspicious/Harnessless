import {useMemo, useState, type ReactElement} from 'react';
import {
  parseBotHomeRoomId,
  rankBotsBySignal,
  type BotSidebarBotSummary,
  type BotSidebarGroupSummary,
  type BotSidebarSummaryPayload,
  type BotSidebarWorkerSummary,
} from '../../../../../shared/bot-group.ts';
import {useSessionStoreSelector} from '../../../store/session-store.ts';
import {AgentBrandIcon, resolveBrandFromModelOrCli} from '../AgentAvatar.tsx';
import {CdsIcon} from '../CdsIcon.tsx';
import {SidebarStatusMark} from '../SidebarStatusMark.tsx';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar} from './BotAvatar.tsx';
import './sidebar-bots-section.css';

export interface SidebarBotsSectionProps {
  readonly summary: BotSidebarSummaryPayload | null;
  readonly activeBotId: string | null;
  readonly activeBotGroupId: string | null;
  readonly activeLiveThreadId: string | null;
  readonly activeSessionId?: string | null;
  readonly chiefHomeActive: boolean;
  readonly collapsed: boolean;
  readonly hideSleeping: boolean;
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onToggleCollapsed: () => void;
  readonly onToggleHideSleeping: () => void;
  readonly onOpenBot: (botId: string) => void;
  readonly onOpenBotGroup: (groupId: string) => void;
  readonly onOpenWorker: (worker: BotSidebarWorkerSummary) => void;
  readonly onOpenCreateGroup: () => void;
  readonly onOpenBotManager: () => void;
}

function resolveBotSignalTone(
  bot: BotSidebarBotSummary,
  hasLiveStream: boolean,
): 'attention' | 'running' | 'error' | 'idle' {
  if (hasLiveStream || bot.workingCount > 0 || bot.signal === 'working') {
    return 'running';
  }
  if (bot.attentionCount > 0 || bot.signal === 'attention' || bot.paused) {
    return 'attention';
  }
  if (bot.hasFailed) return 'error';
  return 'idle';
}

const LAMP_SORT_ORDER: Readonly<
  Record<'running' | 'attention' | 'error' | 'idle', number>
> = {
  running: 0,
  attention: 1,
  error: 2,
  idle: 3,
};

function isChiefBot(bot: BotSidebarBotSummary): boolean {
  return bot.botId === 'chief-supervisor' || bot.kind === 'chief';
}

export function clearStoppedGroupBotActivity(
  prev: Readonly<Record<string, string>>,
  eventData: Readonly<Record<string, unknown>>,
  groups: readonly BotSidebarGroupSummary[],
): Readonly<Record<string, string>> {
  const botIdsToClear = new Set<string>();
  const rawBotId = eventData['botId'];
  if (typeof rawBotId === 'string' && rawBotId) {
    botIdsToClear.add(rawBotId);
  }
  const rawBotIds = eventData['botIds'];
  if (Array.isArray(rawBotIds)) {
    for (const id of rawBotIds) {
      if (typeof id === 'string' && id) botIdsToClear.add(id);
    }
  }
  const groupId = eventData['groupId'];
  if (typeof groupId === 'string' && groupId) {
    if (groupId.startsWith('home-')) {
      const parsed = parseBotHomeRoomId(groupId);
      if (parsed) botIdsToClear.add(parsed.botId);
    } else {
      const group = groups.find(g => g.groupId === groupId);
      if (group) {
        for (const memberId of group.memberBotIds) {
          if (memberId) botIdsToClear.add(memberId);
        }
      }
    }
  }
  if (botIdsToClear.size === 0) return prev;
  let changed = false;
  const next = {...prev};
  for (const id of botIdsToClear) {
    if (id in next) {
      delete next[id];
      changed = true;
    }
  }
  return changed ? next : prev;
}

export function selectCollapsedSidebarBots(
  bots: readonly BotSidebarBotSummary[],
): readonly BotSidebarBotSummary[] {
  const chief = bots.find(isChiefBot);
  const others = rankBotsBySignal(bots.filter(b => !isChiefBot(b)));
  return chief ? [chief, ...others.slice(0, 3)] : others.slice(0, 4);
}

export function isSidebarBotWorkerActionable(
  worker: BotSidebarWorkerSummary,
): boolean {
  if (worker.active || worker.needsAttention) return true;
  return worker.status === 'failed' || worker.status === 'interrupted';
}

export function selectSidebarBotVisibleWorkers(
  bot: BotSidebarBotSummary,
  activeLiveThreadId: string | null,
): readonly BotSidebarWorkerSummary[] {
  const seen = new Set<string>();
  const visible: BotSidebarWorkerSummary[] = [];
  const pushIfVisible = (worker: BotSidebarWorkerSummary): void => {
    if (seen.has(worker.threadId)) return;
    if (
      !isSidebarBotWorkerActionable(worker) &&
      worker.threadId !== activeLiveThreadId
    ) {
      return;
    }
    seen.add(worker.threadId);
    visible.push(worker);
  };
  for (const w of bot.runningWorkers ?? []) pushIfVisible(w);
  for (const w of bot.finishedWorkers ?? []) pushIfVisible(w);
  return visible;
}

export function SidebarBotsSection({
  summary,
  activeBotId,
  activeBotGroupId,
  activeLiveThreadId,
  chiefHomeActive,
  collapsed,
  hideSleeping,
  language,
  theme,
  onToggleCollapsed,
  onToggleHideSleeping,
  onOpenBot,
  onOpenWorker,
  onOpenBotManager,
}: SidebarBotsSectionProps): ReactElement {
  const [workerListOverrides, setWorkerListOverrides] = useState<
    Record<string, boolean>
  >({});
  const [expandedAllWorkersByBot, setExpandedAllWorkersByBot] = useState<
    Record<string, boolean>
  >({});
  const liveBotActivity = useSessionStoreSelector(s => s.liveBotActivity);

  const [showSearch, setShowSearch] = useState(false);
  const [query, setQuery] = useState('');
  const needle = showSearch ? query.trim().toLowerCase() : '';
  const bots = summary?.bots ?? [];
  const totals = summary?.totals ?? {
    totalBots: 0,
    totalGroups: 0,
    attention: 0,
    unread: 0,
    working: 0,
  };

  const rankedCollapsedBots = useMemo(
    () => selectCollapsedSidebarBots(bots),
    [bots],
  );

  // Chief (chief-supervisor / kind === 'chief') is permanently pinned and never hidden.
  const activeHomeBotId = parseBotHomeRoomId(activeBotGroupId)?.botId ?? null;
  const visibleBots = useMemo(() => {
    if (!hideSleeping) return bots;
    return bots.filter(
      b =>
        isChiefBot(b) ||
        b.signal !== null ||
        b.botId === activeBotId ||
        activeHomeBotId === b.botId ||
        (chiefHomeActive && b.botId === 'chief-supervisor') ||
        b.workingCount > 0 ||
        b.attentionCount > 0,
    );
  }, [bots, hideSleeping, activeBotId, activeHomeBotId, chiefHomeActive]);

  const hiddenSleepingCount = Math.max(0, bots.length - visibleBots.length);

  const urgencyLabel =
    totals.attention > 0
      ? t(
          language,
          `${totals.attention} 需确认`,
          `${totals.attention} needs you`,
        )
      : totals.working > 0
        ? t(language, `${totals.working} 运行中`, `${totals.working} working`)
        : null;

  const renderBotRow = (bot: BotSidebarBotSummary): ReactElement => {
    const isChief = isChiefBot(bot);
    const displayName = isChief ? t(language, '管家', 'Chief') : bot.name;
    const isHome =
      activeHomeBotId === bot.botId ||
      (chiefHomeActive && bot.botId === 'chief-supervisor');
    const isActive = isHome || activeBotId === bot.botId;
    const liveActivity = liveBotActivity[bot.botId] || bot.activeActivity || '';
    const tone = resolveBotSignalTone(bot, Boolean(liveBotActivity[bot.botId]));
    const tooltip = [
      displayName,
      isChief ? t(language, '跨项目主控', 'Chief coordinator') : '',
      liveActivity || bot.latestPreview,
    ]
      .filter(Boolean)
      .join(' · ');

    const workers = selectSidebarBotVisibleWorkers(bot, activeLiveThreadId);
    const hasSelectedWorker = workers.some(
      w => w.threadId === activeLiveThreadId,
    );
    const hasActionableWorker = workers.some(isSidebarBotWorkerActionable);
    const defaultShowWorkers =
      workers.length > 0 &&
      (hasSelectedWorker || (isChief && hasActionableWorker));
    const showWorkers =
      workers.length > 0 &&
      (hasSelectedWorker ||
        (workerListOverrides[bot.botId] ?? defaultShowWorkers));
    const previewLimit = 6;
    const showAllBotWorkers = Boolean(expandedAllWorkersByBot[bot.botId]);
    const selectedIndex = activeLiveThreadId
      ? workers.findIndex(w => w.threadId === activeLiveThreadId)
      : -1;
    const visibleWorkers = showAllBotWorkers
      ? workers
      : selectedIndex >= previewLimit
        ? [...workers.slice(0, previewLimit - 1), workers[selectedIndex]!]
        : workers.slice(0, previewLimit);
    const hiddenWorkerCount = Math.max(
      0,
      workers.length - visibleWorkers.length,
    );

    return (
      <div
        key={bot.botId}
        className="sbs-entry"
        data-testid={`sidebar-bot-row-${bot.botId}`}
        data-chief={isChief ? 'true' : undefined}
      >
        <div
          className={`sbs-row${isActive ? ' is-active' : ''}${bot.paused ? ' is-dimmed' : ''}`}
        >
          <button
            type="button"
            className="sbs-row-main"
            aria-current={isHome ? 'page' : undefined}
            onClick={() => onOpenBot(bot.botId)}
            title={tooltip}
          >
            <span className="sbs-avatar-wrap">
              <BotAvatar
                avatar={bot.avatar}
                avatarColor={bot.avatarColor}
                avatarOutfit={bot.avatarOutfit}
                name={displayName}
                size={20}
                rounded="square"
              />
            </span>
            <span className="sbs-row-name">{displayName}</span>
            <SidebarStatusMark tone={tone} language={language} />
          </button>
          {workers.length > 0 ? (
            <button
              type="button"
              className={`sbs-worker-toggle${showWorkers ? ' is-open' : ''}`}
              data-testid={`sidebar-bot-workers-toggle-${bot.botId}`}
              title={t(
                language,
                `${workers.length} 条关联工作树线程`,
                `${workers.length} attached worktree thread(s)`,
              )}
              onClick={e => {
                e.stopPropagation();
                setWorkerListOverrides(prev => ({
                  ...prev,
                  [bot.botId]: !showWorkers,
                }));
              }}
            >
              <span>{workers.length}</span>
              <CdsIcon
                name={showWorkers ? 'CaretDown' : 'CaretRight'}
                size="xs"
              />
            </button>
          ) : null}
        </div>
        {showWorkers ? (
          <div
            className="sbs-worker-list"
            data-testid={`sidebar-bot-workers-${bot.botId}`}
          >
            {visibleWorkers.map(w => {
              const workerActive = activeLiveThreadId === w.threadId;
              const workerTone =
                w.status === 'failed' || w.status === 'interrupted'
                  ? 'error'
                  : w.needsAttention
                    ? 'attention'
                    : w.active
                      ? 'running'
                      : 'idle';
              return (
                <button
                  key={w.threadId}
                  type="button"
                  className={`sbs-worker-row${workerActive ? ' is-active' : ''}`}
                  data-testid={`sidebar-bot-worker-${w.threadId}`}
                  title={[w.title, w.projectName, w.modelLabel]
                    .filter(Boolean)
                    .join(' · ')}
                  onClick={() => onOpenWorker(w)}
                >
                  <span className="csb-harness-icon" aria-hidden="true">
                    <AgentBrandIcon
                      kernelId={resolveBrandFromModelOrCli(w.modelLabel)}
                      theme={theme}
                      size={14}
                    />
                  </span>
                  <span className="sbs-worker-title">{w.title}</span>
                  {w.projectName ? (
                    <span className="sbs-worker-meta">{w.projectName}</span>
                  ) : null}
                  <SidebarStatusMark tone={workerTone} language={language} />
                </button>
              );
            })}
            {hiddenWorkerCount > 0 ? (
              <button
                type="button"
                className="csb-quiet-link"
                data-testid={`sidebar-bot-workers-more-${bot.botId}`}
                onClick={() =>
                  setExpandedAllWorkersByBot(prev => ({
                    ...prev,
                    [bot.botId]: true,
                  }))
                }
              >
                {t(
                  language,
                  `展开其余 ${hiddenWorkerCount} 条线程`,
                  `Show ${hiddenWorkerCount} more`,
                )}
              </button>
            ) : showAllBotWorkers && workers.length > previewLimit ? (
              <button
                type="button"
                className="csb-quiet-link"
                data-testid={`sidebar-bot-workers-less-${bot.botId}`}
                onClick={() =>
                  setExpandedAllWorkersByBot(prev => ({
                    ...prev,
                    [bot.botId]: false,
                  }))
                }
              >
                {t(language, '收起', 'Show fewer')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <section
      className="sbs-section"
      data-testid="sidebar-bots-section"
      aria-label="Bots"
    >
      <div className="sbs-header">
        <button
          type="button"
          className="sbs-header-left"
          data-testid="sidebar-bots-collapse-toggle"
          aria-expanded={!collapsed}
          onClick={onToggleCollapsed}
        >
          <span
            className="sbs-header-chevron"
            data-open={!collapsed || undefined}
          >
            <CdsIcon name="CaretDown" size="xs" />
          </span>
          <span>Bots</span>
          <span className="sbs-count">{totals.totalBots}</span>
          {collapsed && rankedCollapsedBots.length > 0 ? (
            <span
              className="sbs-collapsed-strip"
              data-testid="sidebar-bots-collapsed-preview"
            >
              {rankedCollapsedBots.map(bot => (
                <span
                  key={bot.botId}
                  className={`sbs-face-pill${bot.signal === 'attention' ? ' is-attention' : bot.signal === 'working' ? ' is-working' : ''}`}
                  title={bot.name}
                  onClick={e => {
                    e.stopPropagation();
                    onOpenBot(bot.botId);
                  }}
                >
                  <BotAvatar
                    avatar={bot.avatar}
                    avatarColor={bot.avatarColor}
                    avatarOutfit={bot.avatarOutfit}
                    name={bot.name}
                    size={16}
                    rounded="circle"
                  />
                </span>
              ))}
              {urgencyLabel ? (
                <span
                  className={`sbs-urgency-badge${totals.attention > 0 ? ' is-attention' : ''}`}
                >
                  {urgencyLabel}
                </span>
              ) : null}
            </span>
          ) : null}
        </button>

        {!collapsed ? (
          <div className="sbs-header-actions">
            <button
              type="button"
              className="sbs-icon-btn"
              aria-expanded={showSearch}
              aria-label={t(language, '搜索 Bot', 'Search bots')}
              title={t(language, '搜索 Bot', 'Search bots')}
              onClick={() => setShowSearch(value => !value)}
            >
              <CdsIcon name="Search" size="xs" />
            </button>
            <button
              type="button"
              className={`sbs-icon-btn${hideSleeping ? ' is-active' : ''}`}
              data-testid="sidebar-bots-hide-sleeping"
              aria-pressed={hideSleeping}
              title={
                hideSleeping
                  ? t(
                      language,
                      `显示休眠 Bot (${hiddenSleepingCount})`,
                      `Show sleeping bots (${hiddenSleepingCount})`,
                    )
                  : t(language, '隐藏休眠 Bot', 'Hide sleeping bots')
              }
              onClick={onToggleHideSleeping}
            >
              <CdsIcon name="Filter" size="xs" />
            </button>
            <button
              type="button"
              className="sbs-icon-btn"
              data-testid="sidebar-bots-manage"
              title={t(language, '管理全部 Bot', 'Manage Bots')}
              onClick={onOpenBotManager}
            >
              <CdsIcon name="Settings" size="xs" />
            </button>
          </div>
        ) : null}
      </div>

      {!collapsed ? (
        <div className="sbs-list" data-testid="sidebar-bots-list">
          {showSearch && (
            <label className="wb-search">
              <CdsIcon name="Search" size="xs" />
              <input
                type="search"
                autoFocus
                aria-label={t(language, '筛选 Bot', 'Filter bots')}
                placeholder={t(language, '搜索 Bot', 'Search bots')}
                value={query}
                onChange={event => setQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Escape') setShowSearch(false);
                }}
              />
            </label>
          )}
          {visibleBots
            .filter(entry => {
              if (!needle) return true;
              const name = isChiefBot(entry)
                ? `${entry.name} 管家 chief`
                : entry.name;
              return name.toLowerCase().includes(needle);
            })
            .sort((a, b) => {
              const aChief = isChiefBot(a) ? 0 : 1;
              const bChief = isChiefBot(b) ? 0 : 1;
              if (aChief !== bChief) return aChief - bChief;
              const aTone = resolveBotSignalTone(
                a,
                Boolean(liveBotActivity[a.botId]),
              );
              const bTone = resolveBotSignalTone(
                b,
                Boolean(liveBotActivity[b.botId]),
              );
              if (LAMP_SORT_ORDER[aTone] !== LAMP_SORT_ORDER[bTone]) {
                return LAMP_SORT_ORDER[aTone] - LAMP_SORT_ORDER[bTone];
              }
              return b.updatedAt.localeCompare(a.updatedAt);
            })
            .map(renderBotRow)}
        </div>
      ) : null}
    </section>
  );
}
