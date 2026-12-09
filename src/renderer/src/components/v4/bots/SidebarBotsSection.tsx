import {useMemo, useState, type ReactElement} from 'react';
import {
  botHomeRoomId,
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
      botIdsToClear.add(groupId.slice('home-'.length));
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
  onOpenBotGroup,
  onOpenWorker,
  onOpenCreateGroup,
  onOpenBotManager,
}: SidebarBotsSectionProps): ReactElement {
  const [specGroupsExpanded, setSpecGroupsExpanded] = useState(false);
  const [projectGroupsExpanded, setProjectGroupsExpanded] = useState(false);
  const [expandedWorkerBots, setExpandedWorkerBots] = useState<Set<string>>(
    () => new Set(),
  );
  const liveBotActivity = useSessionStoreSelector(s => s.liveBotActivity);

  const [showSearch, setShowSearch] = useState(false);
  const [query, setQuery] = useState('');
  const needle = showSearch ? query.trim().toLowerCase() : '';
  const bots = summary?.bots ?? [];
  const groups = summary?.groups ?? [];
  const totals = summary?.totals ?? {
    totalBots: 0,
    totalGroups: 0,
    attention: 0,
    unread: 0,
    working: 0,
  };

  const botsById = useMemo(() => new Map(bots.map(b => [b.botId, b])), [bots]);

  const rankedCollapsedBots = useMemo(
    () => selectCollapsedSidebarBots(bots),
    [bots],
  );

  // Harnessless Bot (chief-supervisor / kind === 'chief') is permanently pinned and never hidden.
  const visibleBots = useMemo(() => {
    if (!hideSleeping) return bots;
    return bots.filter(
      b =>
        isChiefBot(b) ||
        b.signal !== null ||
        b.botId === activeBotId ||
        activeBotGroupId === botHomeRoomId(b.botId) ||
        (chiefHomeActive && b.botId === 'chief-supervisor') ||
        b.workingCount > 0 ||
        b.attentionCount > 0,
    );
  }, [bots, hideSleeping, activeBotId, activeBotGroupId, chiefHomeActive]);

  const hiddenSleepingCount = Math.max(0, bots.length - visibleBots.length);

  const visibleGroups = useMemo(() => {
    if (!hideSleeping) return groups;
    return groups.filter(
      g => g.signal !== null || g.groupId === activeBotGroupId,
    );
  }, [groups, hideSleeping, activeBotGroupId]);

  const {regularGroups, projectArchiveGroups, specReviewGroups} =
    useMemo(() => {
      const regular: BotSidebarGroupSummary[] = [];
      const projectArchive: BotSidebarGroupSummary[] = [];
      const spec: BotSidebarGroupSummary[] = [];
      for (const g of visibleGroups) {
        if (/^Spec\s*评审/i.test(g.name) && !needle) {
          spec.push(g);
        } else if (
          Boolean(g.projectPath) &&
          !needle &&
          g.signal === null &&
          g.groupId !== activeBotGroupId
        ) {
          projectArchive.push(g);
        } else {
          regular.push(g);
        }
      }
      return {
        regularGroups: regular,
        projectArchiveGroups: projectArchive,
        specReviewGroups: spec,
      };
    }, [visibleGroups, needle, activeBotGroupId]);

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
    const isHome =
      activeBotGroupId === botHomeRoomId(bot.botId) ||
      (chiefHomeActive && bot.botId === 'chief-supervisor');
    const isActive = isHome || activeBotId === bot.botId;
    const liveActivity = liveBotActivity[bot.botId] || bot.activeActivity || '';
    const tone = resolveBotSignalTone(bot, Boolean(liveBotActivity[bot.botId]));
    const tooltip = [
      bot.name,
      isChief ? t(language, '主调度 Bot', 'Chief coordinator') : '',
      liveActivity || bot.latestPreview,
    ]
      .filter(Boolean)
      .join(' · ');

    const workers = [
      ...(bot.runningWorkers ?? []),
      ...(bot.finishedWorkers ?? []),
    ];
    const hasSelectedWorker = workers.some(
      w => w.threadId === activeLiveThreadId,
    );
    const hasActiveWorker = workers.some(w => w.active || w.needsAttention);
    const showWorkers =
      workers.length > 0 &&
      (expandedWorkerBots.has(bot.botId) ||
        hasSelectedWorker ||
        hasActiveWorker);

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
                name={bot.name}
                size={20}
                rounded="square"
              />
            </span>
            <span className="sbs-row-name">{bot.name}</span>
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
                setExpandedWorkerBots(prev => {
                  const next = new Set(prev);
                  if (next.has(bot.botId)) next.delete(bot.botId);
                  else next.add(bot.botId);
                  return next;
                });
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
            {workers.slice(0, 6).map(w => {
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
          </div>
        ) : null}
      </div>
    );
  };

  const renderGroupRow = (group: BotSidebarGroupSummary): ReactElement => {
    const isActive = activeBotGroupId === group.groupId;
    const faceBots = group.memberBotIds
      .map(id => botsById.get(id))
      .filter((b): b is BotSidebarBotSummary => Boolean(b))
      .slice(0, 2);
    const groupTone =
      group.signal === 'working' || group.activeTurnCount > 0
        ? 'running'
        : group.signal === 'attention'
          ? 'attention'
          : group.hasFailed
            ? 'error'
            : 'idle';

    return (
      <div
        key={group.groupId}
        className="sbs-entry"
        data-testid={`sidebar-bot-group-row-${group.groupId}`}
      >
        <div className={`sbs-row${isActive ? ' is-active' : ''}`}>
          <button
            type="button"
            className="sbs-row-main"
            onClick={() => onOpenBotGroup(group.groupId)}
            title={`${group.name} (${group.memberBotIds.length})`}
          >
            <span className="sbs-group-faces" aria-hidden="true">
              {faceBots.map(member => (
                <span key={member.botId} className="sbs-group-face">
                  <BotAvatar
                    avatar={member.avatar}
                    avatarColor={member.avatarColor}
                    avatarOutfit={member.avatarOutfit}
                    name={member.name}
                    size={14}
                    rounded="circle"
                  />
                </span>
              ))}
            </span>
            <span className="sbs-row-name">{group.name}</span>
            <span className="sbs-group-count">{group.memberBotIds.length}</span>
            <SidebarStatusMark tone={groupTone} language={language} />
          </button>
        </div>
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
          <span className="sbs-count">
            {totals.totalBots + totals.totalGroups}
          </span>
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
              aria-label={t(
                language,
                '搜索 Bot 和群聊',
                'Search bots and groups',
              )}
              title={t(language, '搜索 Bot 和群聊', 'Search bots and groups')}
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
              data-testid="sidebar-bots-new-group"
              title={t(language, '新建多 Bot 群聊', 'New Bot Group')}
              onClick={onOpenCreateGroup}
            >
              <CdsIcon name="Add" size="xs" />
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
                aria-label={t(
                  language,
                  '筛选 Bot 和群聊',
                  'Filter bots and groups',
                )}
                placeholder={t(
                  language,
                  '搜索 Bot 或群聊',
                  'Search bots or groups',
                )}
                value={query}
                onChange={event => setQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Escape') setShowSearch(false);
                }}
              />
            </label>
          )}
          {[...visibleBots, ...regularGroups]
            .filter(
              entry => !needle || entry.name.toLowerCase().includes(needle),
            )
            .sort((a, b) => {
              const aChief = 'botId' in a && isChiefBot(a) ? 0 : 1;
              const bChief = 'botId' in b && isChiefBot(b) ? 0 : 1;
              if (aChief !== bChief) return aChief - bChief;
              const aBot = 'botId' in a ? 0 : 1;
              const bBot = 'botId' in b ? 0 : 1;
              if (aBot !== bBot) return aBot - bBot;
              const aTone =
                'botId' in a
                  ? resolveBotSignalTone(a, Boolean(liveBotActivity[a.botId]))
                  : a.signal === 'working' || a.activeTurnCount > 0
                    ? 'running'
                    : a.signal === 'attention'
                      ? 'attention'
                      : a.hasFailed
                        ? 'error'
                        : 'idle';
              const bTone =
                'botId' in b
                  ? resolveBotSignalTone(b, Boolean(liveBotActivity[b.botId]))
                  : b.signal === 'working' || b.activeTurnCount > 0
                    ? 'running'
                    : b.signal === 'attention'
                      ? 'attention'
                      : b.hasFailed
                        ? 'error'
                        : 'idle';
              if (LAMP_SORT_ORDER[aTone] !== LAMP_SORT_ORDER[bTone]) {
                return LAMP_SORT_ORDER[aTone] - LAMP_SORT_ORDER[bTone];
              }
              return b.updatedAt.localeCompare(a.updatedAt);
            })
            .map(entry =>
              'botId' in entry ? renderBotRow(entry) : renderGroupRow(entry),
            )}
          {projectArchiveGroups.length > 0 ? (
            <div
              className="sbs-spec-folder"
              data-testid="sidebar-project-groups-folder"
            >
              <button
                type="button"
                className="sbs-spec-folder-toggle"
                aria-expanded={projectGroupsExpanded}
                onClick={() => setProjectGroupsExpanded(prev => !prev)}
              >
                <span
                  className="sbs-spec-folder-chevron"
                  data-open={projectGroupsExpanded || undefined}
                >
                  <CdsIcon name="CaretDown" size="xs" />
                </span>
                <span>{t(language, '项目讨论组', 'Project discussions')}</span>
                <span className="sbs-count">{projectArchiveGroups.length}</span>
              </button>
              {projectGroupsExpanded ? (
                <div className="sbs-spec-folder-list">
                  {projectArchiveGroups.map(renderGroupRow)}
                </div>
              ) : null}
            </div>
          ) : null}
          {specReviewGroups.length === 1 ? (
            renderGroupRow(specReviewGroups[0]!)
          ) : specReviewGroups.length > 1 ? (
            <div
              className="sbs-spec-folder"
              data-testid="sidebar-spec-review-folder"
            >
              <button
                type="button"
                className="sbs-spec-folder-toggle"
                aria-expanded={
                  specGroupsExpanded ||
                  specReviewGroups.some(
                    g =>
                      g.groupId === activeBotGroupId || g.signal === 'working',
                  )
                }
                onClick={() => setSpecGroupsExpanded(prev => !prev)}
              >
                <span
                  className="sbs-spec-folder-chevron"
                  data-open={specGroupsExpanded || undefined}
                >
                  <CdsIcon name="CaretDown" size="xs" />
                </span>
                <span>{t(language, 'Spec 评审记录', 'Spec reviews')}</span>
                <span className="sbs-count">{specReviewGroups.length}</span>
              </button>
              {specGroupsExpanded ? (
                <div className="sbs-spec-folder-list">
                  {specReviewGroups.map(renderGroupRow)}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
