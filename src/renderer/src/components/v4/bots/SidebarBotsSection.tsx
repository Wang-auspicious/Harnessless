import {useEffect, useMemo, useRef, useState, type ReactElement} from 'react';
import {
  botHomeRoomId,
  parseBotRoomSessionId,
  rankBotsBySignal,
  type BotSidebarBotSummary,
  type BotSidebarGroupSummary,
  type BotSidebarSummaryPayload,
  type BotSidebarWorkerSummary,
} from '../../../../../shared/bot-group.ts';
import {v4Api} from '../../../api/v4-client.ts';
import {CdsIcon} from '../CdsIcon.tsx';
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

function sanitizeActivity(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (/-EncodedCommand\b/i.test(clean)) return '初始化中…';
  return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean;
}

function resolveBotSignalTone(
  bot: BotSidebarBotSummary,
  hasLiveStream: boolean,
): 'attention' | 'running' | 'unread' | null {
  if (bot.attentionCount > 0 || bot.signal === 'attention') return 'attention';
  if (hasLiveStream || bot.workingCount > 0 || bot.signal === 'working') {
    return 'running';
  }
  if (bot.signal === 'unread') return 'unread';
  return null;
}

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
  chiefHomeActive,
  collapsed,
  hideSleeping,
  language,
  onToggleCollapsed,
  onToggleHideSleeping,
  onOpenBot,
  onOpenBotGroup,
  onOpenCreateGroup,
  onOpenBotManager,
}: SidebarBotsSectionProps): ReactElement {
  const [specGroupsExpanded, setSpecGroupsExpanded] = useState(false);
  const [liveBotActivity, setLiveBotActivity] = useState<
    Readonly<Record<string, string>>
  >({});
  const groupsRef = useRef<readonly BotSidebarGroupSummary[]>(
    summary?.groups ?? [],
  );
  groupsRef.current = summary?.groups ?? [];

  useEffect(() => {
    return v4Api.subscribeEvents(ev => {
      const data = ev as unknown as Record<string, unknown>;
      if (ev.type === 'session.turn.state' && ev.turn && ev.sessionId) {
        const turn = ev.turn;
        const roomGroupId = parseBotRoomSessionId(ev.sessionId);
        if (roomGroupId && roomGroupId.startsWith('home-')) {
          const botId = roomGroupId.slice('home-'.length);
          const running =
            turn.state === 'running' || turn.state === 'waiting_children';
          setLiveBotActivity(prev => {
            if (running) {
              const label = turn.activeToolName
                ? sanitizeActivity(turn.activeToolName)
                : '处理中…';
              return prev[botId] === label ? prev : {...prev, [botId]: label};
            }
            if (!(botId in prev)) return prev;
            const next = {...prev};
            delete next[botId];
            return next;
          });
        }
        return;
      }
      if (ev.type === 'v4.bot_group.turn_stream') {
        const botId = typeof data['botId'] === 'string' ? data['botId'] : '';
        const rawActivity =
          typeof data['liveCommand'] === 'string' && data['liveCommand'].trim()
            ? data['liveCommand'].trim()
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
          setLiveBotActivity(prev =>
            clearStoppedGroupBotActivity(prev, data, groupsRef.current),
          );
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

  const {regularGroups, specReviewGroups} = useMemo(() => {
    const regular: BotSidebarGroupSummary[] = [];
    const spec: BotSidebarGroupSummary[] = [];
    for (const g of visibleGroups) {
      if (/^Spec\s*评审/i.test(g.name) && !needle) spec.push(g);
      else regular.push(g);
    }
    return {regularGroups: regular, specReviewGroups: spec};
  }, [visibleGroups, needle]);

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
            {tone ? (
              <span
                className="sbs-live-dot"
                data-tone={tone}
                aria-hidden="true"
              />
            ) : null}
          </button>
        </div>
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
      group.signal === 'attention'
        ? 'attention'
        : group.signal === 'working'
          ? 'running'
          : group.signal === 'unread'
            ? 'unread'
            : null;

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
            {groupTone ? (
              <span
                className="sbs-live-dot"
                data-tone={groupTone}
                aria-hidden="true"
              />
            ) : (
              <span className="sbs-group-count">
                {group.memberBotIds.length}
              </span>
            )}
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
