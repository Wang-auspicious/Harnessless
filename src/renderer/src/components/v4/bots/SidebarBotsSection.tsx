import {useMemo, useState, type ReactElement} from 'react';
import {
  BOT_SIDEBAR_WORKER_CAPS,
  rankBotsBySignal,
  type BotSidebarBotSummary,
  type BotSidebarGroupSummary,
  type BotSidebarSummaryPayload,
  type BotSidebarWorkerSummary,
} from '../../../../../shared/bot-group.ts';
import {CdsIcon} from '../CdsIcon.tsx';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar} from './BotAvatar.tsx';
import './sidebar-bots-section.css';

export interface SidebarBotsSectionProps {
  readonly summary: BotSidebarSummaryPayload | null;
  readonly activeBotId: string | null;
  readonly activeBotGroupId: string | null;
  readonly activeLiveThreadId: string | null;
  readonly collapsed: boolean;
  readonly hideSleeping: boolean;
  readonly language: StudioLang;
  readonly onToggleCollapsed: () => void;
  readonly onToggleHideSleeping: () => void;
  readonly onOpenBot: (botId: string) => void;
  readonly onOpenBotGroup: (groupId: string) => void;
  readonly onOpenWorker: (worker: BotSidebarWorkerSummary) => void;
  readonly onOpenCreateGroup: () => void;
  readonly onOpenBotManager: () => void;
}

export function SidebarBotsSection({
  summary,
  activeBotId,
  activeBotGroupId,
  activeLiveThreadId,
  collapsed,
  hideSleeping,
  language,
  onToggleCollapsed,
  onToggleHideSleeping,
  onOpenBot,
  onOpenBotGroup,
  onOpenWorker,
  onOpenCreateGroup,
  onOpenBotManager,
}: SidebarBotsSectionProps): ReactElement {
  const [expandedBots, setExpandedBots] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [workerPageLimits, setWorkerPageLimits] = useState<
    Readonly<Record<string, number>>
  >({});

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
    () => rankBotsBySignal(bots).slice(0, 4),
    [bots],
  );

  const visibleBots = useMemo(() => {
    if (!hideSleeping) return bots;
    return bots.filter(
      b =>
        b.signal !== null ||
        b.botId === activeBotId ||
        b.runningWorkers.some(w => w.threadId === activeLiveThreadId) ||
        b.finishedWorkers.some(w => w.threadId === activeLiveThreadId),
    );
  }, [bots, hideSleeping, activeBotId, activeLiveThreadId]);

  const hiddenSleepingCount = Math.max(0, bots.length - visibleBots.length);

  const visibleGroups = useMemo(() => {
    if (!hideSleeping) return groups;
    return groups.filter(
      g => g.signal !== null || g.groupId === activeBotGroupId,
    );
  }, [groups, hideSleeping, activeBotGroupId]);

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
    const totalWorkers = bot.runningTotal + bot.finishedTotal;
    const isExpanded = Boolean(expandedBots[bot.botId]);
    const isActive = activeBotId === bot.botId && !activeBotGroupId;
    const extraLimit = workerPageLimits[bot.botId] ?? 0;
    const runningCap = BOT_SIDEBAR_WORKER_CAPS.runningShown + extraLimit;
    const finishedCap = BOT_SIDEBAR_WORKER_CAPS.finishedShown + extraLimit;
    const shownRunning = bot.runningWorkers.slice(0, runningCap);
    const shownFinished = bot.finishedWorkers.slice(0, finishedCap);
    const hiddenCount =
      Math.max(0, bot.runningTotal - shownRunning.length) +
      Math.max(0, bot.finishedTotal - shownFinished.length);

    return (
      <div
        key={bot.botId}
        className="sbs-entry"
        data-testid={`sidebar-bot-row-${bot.botId}`}
      >
        <div
          className={`sbs-row${isActive ? ' is-active' : ''}${bot.paused ? ' is-dimmed' : ''}`}
        >
          <button
            type="button"
            className="sbs-row-main"
            onClick={() => onOpenBot(bot.botId)}
            title={bot.name}
          >
            <span className="sbs-avatar-wrap">
              <BotAvatar
                avatar={bot.avatar}
                avatarColor={bot.avatarColor}
                avatarOutfit={bot.avatarOutfit}
                name={bot.name}
                size={22}
                rounded="square"
              />
              {bot.signal ? (
                <span
                  className="sbs-status-dot"
                  data-signal={bot.signal}
                  aria-hidden="true"
                />
              ) : null}
            </span>
            <span className="sbs-row-text">
              <span className="sbs-row-name">{bot.name}</span>
              {bot.latestPreview ? (
                <span className="sbs-row-sub">{bot.latestPreview}</span>
              ) : null}
            </span>
          </button>

          {totalWorkers > 0 ? (
            <button
              type="button"
              className="sbs-fold-btn"
              data-testid={`sidebar-bot-fold-${bot.botId}`}
              aria-expanded={isExpanded}
              title={
                isExpanded
                  ? t(language, '收起线程', 'Collapse workers')
                  : t(
                      language,
                      `展开线程 (${totalWorkers})`,
                      `Expand workers (${totalWorkers})`,
                    )
              }
              onClick={e => {
                e.stopPropagation();
                setExpandedBots(prev => ({
                  ...prev,
                  [bot.botId]: !isExpanded,
                }));
              }}
            >
              <span>{totalWorkers}</span>
              <CdsIcon
                name={isExpanded ? 'CaretDown' : 'CaretRight'}
                size="xs"
              />
            </button>
          ) : null}
        </div>

        {isExpanded && totalWorkers > 0 ? (
          <div
            className="sbs-workers"
            data-testid={`sidebar-bot-workers-${bot.botId}`}
          >
            {[...shownRunning, ...shownFinished].map(worker => (
              <button
                key={worker.threadId}
                type="button"
                className={`sbs-worker-row${activeLiveThreadId === worker.threadId ? ' is-active' : ''}`}
                onClick={() => onOpenWorker(worker)}
                title={`${worker.title} · ${worker.projectName}`}
              >
                <span
                  className={`sbs-worker-dot${worker.needsAttention ? ' is-attention' : worker.active ? ' is-active' : ''}`}
                  aria-hidden="true"
                />
                <span className="sbs-worker-title">{worker.title}</span>
                {worker.projectName ? (
                  <span className="sbs-worker-proj">{worker.projectName}</span>
                ) : null}
              </button>
            ))}
            {hiddenCount > 0 ? (
              <button
                type="button"
                className="sbs-more-btn"
                onClick={() =>
                  setWorkerPageLimits(prev => ({
                    ...prev,
                    [bot.botId]:
                      (prev[bot.botId] ?? 0) + BOT_SIDEBAR_WORKER_CAPS.step,
                  }))
                }
              >
                {t(
                  language,
                  `展开其余 ${hiddenCount} 条`,
                  `Show ${hiddenCount} more`,
                )}
              </button>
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
                    size={15}
                    rounded="circle"
                  />
                </span>
              ))}
              {group.signal ? (
                <span className="sbs-status-dot" data-signal={group.signal} />
              ) : null}
            </span>
            <span className="sbs-row-text">
              <span className="sbs-row-name">{group.name}</span>
              <span className="sbs-row-sub">
                {group.latestPreview ||
                  t(
                    language,
                    `${group.memberBotIds.length} 位成员同室协作`,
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
          <CdsIcon name={collapsed ? 'CaretRight' : 'CaretDown'} size="xs" />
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
              {hideSleeping
                ? t(
                    language,
                    `休眠 ${hiddenSleepingCount}`,
                    `Sleep ${hiddenSleepingCount}`,
                  )
                : t(language, '筛活跃', 'Active')}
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
          {visibleGroups.map(renderGroupRow)}
          {visibleBots.map(renderBotRow)}
        </div>
      ) : null}
    </section>
  );
}
