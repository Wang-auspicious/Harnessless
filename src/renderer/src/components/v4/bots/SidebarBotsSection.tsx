import {useEffect, useMemo, useState, type ReactElement} from 'react';
import {BOT_INBOX_SESSION_ID} from '../../../../../shared/bot-chat.ts';
import {
  botHomeRoomId,
  rankBotsBySignal,
  rankWorkersByLive,
  type BotSidebarBotSummary,
  type BotSidebarGroupSummary,
  type BotSidebarSummaryPayload,
  type BotSidebarWorkerSummary,
} from '../../../../../shared/bot-group.ts';
import {v4Api} from '../../../api/v4-client.ts';
import {CdsIcon} from '../CdsIcon.tsx';
import {t, type StudioLang} from '../studioLocale.ts';
import {AgentBrandIcon, normalizeVendorBrand} from '../AgentAvatar.tsx';
import {BotAvatar} from './BotAvatar.tsx';
import {
  botThreadSteps,
  capBotWorkerLines,
  observeBotActiveThread,
  pruneBotActiveThreadMemory,
  pruneBotThreadPaging,
  setBotThreadSteps,
} from './sidebar-thread-caps.ts';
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

function formatShortAge(iso: string | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return 'now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function sanitizeActivity(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (/-EncodedCommand\b/i.test(clean)) return '环境初始化中…';
  return clean.length > 84 ? `${clean.slice(0, 84)}…` : clean;
}

/** What a folded bot row's right edge says: its most urgent live thread's status, or none. */
function botFoldLiveStatus(
  bot: BotSidebarBotSummary,
): 'attention' | 'working' | null {
  if (bot.attentionCount > 0) return 'attention';
  if (bot.workingCount > 0) return 'working';
  return null;
}

export function SidebarBotsSection({
  summary,
  activeBotId,
  activeBotGroupId,
  activeLiveThreadId,
  activeSessionId = null,
  collapsed,
  chiefHomeActive,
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
  // Each bot's home chat owns its worker fold; opening one never folds another.
  const [openThreadIds, setOpenThreadIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [specGroupsExpanded, setSpecGroupsExpanded] = useState(false);
  const [liveBotActivity, setLiveBotActivity] = useState<
    Readonly<Record<string, string>>
  >({});
  // Paging steps live outside React so a scroll or fold cannot drop them; this counter only
  // tells the list a step changed.
  const [, setPagingVersion] = useState(0);

  useEffect(() => {
    return v4Api.subscribeEvents(ev => {
      const data = ev as unknown as Record<string, unknown>;
      if (ev.type === 'v4.bot_group.turn_stream') {
        const botId = typeof data['botId'] === 'string' ? data['botId'] : '';
        const rawActivity =
          typeof data['liveCommand'] === 'string' && data['liveCommand'].trim()
            ? `bash: ${data['liveCommand'].trim()}`
            : typeof data['activity'] === 'string'
              ? data['activity']
              : '';
        if (!botId || !rawActivity) return;
        const clean = sanitizeActivity(rawActivity);
        if (!clean) return;
        setLiveBotActivity(prev =>
          prev[botId] === clean ? prev : {...prev, [botId]: clean},
        );
        return;
      }
      if (
        ev.type === 'v4.bot_group.message' ||
        ev.type === 'v4.bot_group.stopped'
      ) {
        const msg = data['message'] as
          | {
              readonly turns?: readonly {
                readonly botId?: string;
                readonly status?: string;
              }[];
            }
          | undefined;
        if (ev.type === 'v4.bot_group.stopped') {
          setLiveBotActivity({});
          return;
        }
        if (msg?.turns?.length) {
          setLiveBotActivity(prev => {
            let changed = false;
            const next = {...prev};
            for (const turn of msg.turns!) {
              if (
                turn.botId &&
                turn.status &&
                turn.status !== 'running' &&
                turn.status !== 'queued' &&
                turn.botId in next
              ) {
                delete next[turn.botId];
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
      }
    });
  }, []);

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

  const workspaceScopeSessionId =
    !needle &&
    activeSessionId &&
    activeSessionId !== BOT_INBOX_SESSION_ID &&
    !activeBotId &&
    !activeBotGroupId
      ? activeSessionId
      : null;

  // A bot's threads in one merged order, workspace-scoped when inside a project session.
  const mergedWorkersByBot = useMemo(() => {
    const map = new Map<string, readonly BotSidebarWorkerSummary[]>();
    for (const bot of bots) {
      const combined = [...bot.runningWorkers, ...bot.finishedWorkers];
      const scoped = workspaceScopeSessionId
        ? combined.filter(
            w =>
              w.sessionId === workspaceScopeSessionId ||
              w.threadId === activeLiveThreadId,
          )
        : combined;
      map.set(bot.botId, rankWorkersByLive(scoped));
    }
    return map;
  }, [bots, workspaceScopeSessionId, activeLiveThreadId]);

  const rankedCollapsedBots = useMemo(
    () => rankBotsBySignal(bots).slice(0, 4),
    [bots],
  );

  const isChiefBot = (bot: BotSidebarBotSummary): boolean =>
    bot.botId === 'chief-supervisor' || bot.kind === 'chief';

  const visibleBots = useMemo(() => {
    if (!hideSleeping) return bots;
    return bots.filter(
      b =>
        isChiefBot(b) ||
        b.signal !== null ||
        b.botId === activeBotId ||
        activeBotGroupId === botHomeRoomId(b.botId) ||
        (chiefHomeActive && b.botId === 'chief-supervisor') ||
        (mergedWorkersByBot.get(b.botId)?.length ?? 0) > 0 ||
        b.runningWorkers.some(w => w.threadId === activeLiveThreadId) ||
        b.finishedWorkers.some(w => w.threadId === activeLiveThreadId),
    );
  }, [
    bots,
    hideSleeping,
    activeBotId,
    activeLiveThreadId,
    activeBotGroupId,
    chiefHomeActive,
    mergedWorkersByBot,
  ]);

  const hiddenSleepingCount = Math.max(0, bots.length - visibleBots.length);

  const visibleGroups = useMemo(() => {
    if (!hideSleeping) return groups;
    return groups.filter(
      g => g.signal !== null || g.groupId === activeBotGroupId,
    );
  }, [groups, hideSleeping, activeBotGroupId]);

  const {regularGroups, specReviewGroups} = useMemo(() => {
    const regular: BotSidebarGroupSummary[] = [];
    const spec: BotSidebarGroupSummary[] = [];
    for (const g of visibleGroups) {
      if (/^Spec\s*评审/i.test(g.name) && !needle) spec.push(g);
      else regular.push(g);
    }
    return {regularGroups: regular, specReviewGroups: spec};
  }, [visibleGroups, needle]);

  // A thread the owner just opened unfolds its home chat once; a fold the owner chose stays.
  useEffect(() => {
    if (!activeLiveThreadId) return;
    const owner = bots.find(b =>
      [...b.runningWorkers, ...b.finishedWorkers].some(
        w => w.threadId === activeLiveThreadId,
      ),
    );
    if (!owner) return;
    if (observeBotActiveThread(owner.botId, activeLiveThreadId)) {
      setOpenThreadIds(prev => {
        if (prev.has(owner.botId)) return prev;
        const next = new Set(prev);
        next.add(owner.botId);
        return next;
      });
    }
  }, [activeLiveThreadId, bots]);

  const listedBotIds = useMemo(() => new Set(bots.map(b => b.botId)), [bots]);
  useEffect(() => {
    pruneBotThreadPaging(listedBotIds);
    pruneBotActiveThreadMemory(listedBotIds);
  }, [listedBotIds]);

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

  const toggleHomeThreads = (botId: string): void => {
    setOpenThreadIds(prev => {
      const next = new Set(prev);
      if (next.has(botId)) {
        next.delete(botId);
      } else {
        next.add(botId);
      }
      return next;
    });
  };

  const stepBot = (botId: string, steps: number): void => {
    setBotThreadSteps(botId, steps);
    setPagingVersion(version => version + 1);
  };

  const renderBotRow = (bot: BotSidebarBotSummary): ReactElement => {
    const allWorkers = mergedWorkersByBot.get(bot.botId) ?? [];
    const totalWorkers = allWorkers.length;
    const isHome =
      activeBotGroupId === botHomeRoomId(bot.botId) ||
      (chiefHomeActive && bot.botId === 'chief-supervisor');
    const ownsSelection = allWorkers.some(
      w => w.threadId === activeLiveThreadId,
    );
    const searchHit = Boolean(
      needle &&
      allWorkers.some(worker => worker.title.toLowerCase().includes(needle)),
    );
    // A search lists a bot's hits in place; otherwise only the owner's own fold decides.
    const isExpanded = needle ? searchHit : openThreadIds.has(bot.botId);
    const isActive =
      isHome || (!isExpanded && ownsSelection) || activeBotId === bot.botId;
    const steps = botThreadSteps(bot.botId);
    const capped = capBotWorkerLines(allWorkers, steps, activeLiveThreadId);
    const shownWorkers = needle
      ? allWorkers.filter(worker => worker.title.toLowerCase().includes(needle))
      : capped.visible;
    const hiddenCount = needle ? 0 : capped.hiddenCount;
    const liveMark = botFoldLiveStatus(bot);
    const subtitle =
      liveBotActivity[bot.botId] ||
      bot.activeActivity ||
      bot.latestPreview ||
      (isChiefBot(bot) ? t(language, '主调度 Bot', 'Chief coordinator') : '');

    return (
      <div
        key={bot.botId}
        className="sbs-entry"
        data-testid={`sidebar-bot-row-${bot.botId}`}
      >
        <div
          className={`sbs-row${isActive ? ' is-active' : ''}${bot.paused ? ' is-dimmed' : ''}`}
          aria-expanded={totalWorkers > 0 ? isExpanded : undefined}
        >
          <button
            type="button"
            className="sbs-row-main"
            aria-current={isHome ? 'page' : undefined}
            onClick={() => onOpenBot(bot.botId)}
            title={bot.name}
          >
            <span className="sbs-avatar-wrap">
              <BotAvatar
                avatar={bot.avatar}
                avatarColor={bot.avatarColor}
                avatarOutfit={bot.avatarOutfit}
                name={bot.name}
                size={28}
                rounded="square"
              />
              {bot.signal && bot.signal !== 'working' ? (
                <span
                  className="sbs-status-dot"
                  data-signal={bot.signal}
                  aria-hidden="true"
                />
              ) : null}
            </span>
            <span className="sbs-row-text">
              <span className="sbs-row-head">
                <span className="sbs-row-name">{bot.name}</span>
                {subtitle && formatShortAge(bot.updatedAt) ? (
                  <span className="sbs-row-age">
                    {liveBotActivity[bot.botId]
                      ? 'now'
                      : formatShortAge(bot.updatedAt)}
                  </span>
                ) : null}
              </span>
              {subtitle ? (
                <span
                  className={`sbs-row-sub${
                    liveBotActivity[bot.botId] || bot.signal === 'working'
                      ? ' is-live'
                      : bot.signal === 'attention'
                        ? ' is-attention'
                        : ''
                  }`}
                >
                  {subtitle}
                </span>
              ) : null}
            </span>
          </button>
          {totalWorkers > 0 ? (
            <button
              type="button"
              className="sbs-fold-btn"
              data-testid={`sidebar-bot-fold-${bot.botId}`}
              aria-expanded={isExpanded}
              aria-label={
                isExpanded
                  ? t(language, '收起线程', 'Collapse threads')
                  : t(
                      language,
                      `展开线程 (${totalWorkers})`,
                      `Expand threads (${totalWorkers})`,
                    )
              }
              title={
                isExpanded
                  ? t(language, '收起线程', 'Collapse threads')
                  : t(
                      language,
                      `展开 ${totalWorkers} 条线程`,
                      `Expand ${totalWorkers} threads`,
                    )
              }
              onClick={e => {
                e.stopPropagation();
                toggleHomeThreads(bot.botId);
              }}
            >
              {liveMark ? (
                <span
                  className="sbs-fold-mark"
                  data-mark={liveMark}
                  aria-hidden="true"
                />
              ) : null}
              <span className="sbs-fold-count">{totalWorkers}</span>
              <span
                className="sbs-fold-chevron"
                data-open={isExpanded || undefined}
              >
                <CdsIcon name="CaretDown" size="xs" />
              </span>
            </button>
          ) : null}
        </div>

        {isExpanded && totalWorkers > 0 ? (
          <div
            className="sbs-workers"
            data-testid={`sidebar-bot-workers-${bot.botId}`}
          >
            {shownWorkers.map(worker => (
              <button
                key={worker.threadId}
                type="button"
                data-testid={`sidebar-bot-worker-${worker.threadId}`}
                className={`sbs-worker-row${activeLiveThreadId === worker.threadId ? ' is-active' : ''}`}
                onClick={() => onOpenWorker(worker)}
                title={`${worker.title} · ${worker.projectName}`}
              >
                <span
                  className={`sbs-worker-dot${worker.needsAttention ? ' is-attention' : worker.active ? ' is-active' : ''}`}
                  aria-hidden="true"
                />
                {worker.modelLabel && (
                  <AgentBrandIcon
                    kernelId={normalizeVendorBrand(worker.modelLabel)}
                    size={12}
                    theme={theme}
                  />
                )}
                <span className="sbs-worker-title">{worker.title}</span>
                {worker.projectName && (
                  <span
                    className="sbs-project-mark"
                    aria-label={worker.projectName}
                  >
                    {worker.projectName.slice(0, 1)}
                  </span>
                )}
              </button>
            ))}
            {hiddenCount > 0 || steps > 0 ? (
              <div className="sbs-paging">
                {hiddenCount > 0 ? (
                  <button
                    type="button"
                    className="sbs-paging-link"
                    onClick={() => stepBot(bot.botId, steps + 1)}
                  >
                    {t(
                      language,
                      `展开其余 ${hiddenCount} 条`,
                      `Show ${hiddenCount} more`,
                    )}
                  </button>
                ) : null}
                {steps > 0 ? (
                  <button
                    type="button"
                    className="sbs-paging-link"
                    onClick={() => stepBot(bot.botId, 0)}
                  >
                    {t(language, '收起', 'Show fewer')}
                  </button>
                ) : null}
              </div>
            ) : null}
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
            title={group.name}
          >
            <span className="sbs-group-faces" aria-hidden="true">
              {faceBots.map(member => (
                <span key={member.botId} className="sbs-group-face">
                  <BotAvatar
                    avatar={member.avatar}
                    avatarColor={member.avatarColor}
                    avatarOutfit={member.avatarOutfit}
                    name={member.name}
                    size={19}
                    rounded="circle"
                  />
                </span>
              ))}
              {group.signal && group.signal !== 'working' ? (
                <span className="sbs-status-dot" data-signal={group.signal} />
              ) : null}
            </span>
            <span className="sbs-row-text">
              <span className="sbs-row-head">
                <span className="sbs-row-name">{group.name}</span>
                {formatShortAge(group.updatedAt) ? (
                  <span className="sbs-row-age">
                    {group.signal === 'working'
                      ? 'now'
                      : formatShortAge(group.updatedAt)}
                  </span>
                ) : null}
              </span>
              <span
                className={`sbs-row-sub${group.signal === 'working' ? ' is-live' : ''}`}
              >
                {group.latestPreview ||
                  t(
                    language,
                    `${group.memberBotIds.length} 位成员`,
                    `${group.memberBotIds.length} members`,
                  )}
              </span>
            </span>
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
                    size={17}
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
                  '筛选 Bot、群聊和线程',
                  'Filter bots, groups and threads',
                )}
                placeholder={t(
                  language,
                  '搜索 Bot、群聊和线程',
                  'Search bots, groups and threads',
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
              entry =>
                !needle ||
                entry.name.toLowerCase().includes(needle) ||
                ('botId' in entry &&
                  [...entry.runningWorkers, ...entry.finishedWorkers].some(
                    worker => worker.title.toLowerCase().includes(needle),
                  )),
            )
            .sort((a, b) => {
              const aChief = 'botId' in a && isChiefBot(a) ? 0 : 1;
              const bChief = 'botId' in b && isChiefBot(b) ? 0 : 1;
              if (aChief !== bChief) return aChief - bChief;
              const aBot = 'botId' in a ? 0 : 1;
              const bBot = 'botId' in b ? 0 : 1;
              if (aBot !== bBot) return aBot - bBot;
              return b.updatedAt.localeCompare(a.updatedAt);
            })
            .map(entry =>
              'botId' in entry ? renderBotRow(entry) : renderGroupRow(entry),
            )}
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
