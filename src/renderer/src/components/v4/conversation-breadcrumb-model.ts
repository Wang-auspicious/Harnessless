import {BOT_INBOX_SESSION_ID} from '../../../../shared/bot-chat.ts';
import type {
  BotGroup,
  BotSidebarBotSummary,
  BotSidebarGroupSummary,
  BotSidebarSummaryPayload,
} from '../../../../shared/bot-group.ts';
import {
  isForkSessionId,
  isProjectSessionId,
} from '../../../../shared/session-id-prefixes.ts';
import type {SessionTurnSnapshot} from '../../../../shared/session-journal-types.ts';
import type {
  MasterSession,
  UnifiedThreadProjection,
} from '../../api/v4-types.ts';
import {
  cleanSidebarDisplayTitle,
  resolveProjectDotColor,
  resolveSidebarDotTone,
} from './sidebarProjectTree.ts';
import {
  localizeThreadTitle,
  t,
  workspaceConversationTitle,
  type StudioLang,
} from './studioLocale.ts';

export type ConversationLampTone = 'running' | 'attention' | 'error' | 'idle';

export interface BreadcrumbAvatarSpec {
  readonly avatar: string | null;
  readonly avatarColor: string | null;
  readonly avatarOutfit: string | null;
  readonly name: string;
}

export interface BreadcrumbMenuEntry {
  readonly id: string;
  readonly kind:
    | 'chief'
    | 'project'
    | 'master_chat'
    | 'bot_home'
    | 'bot_group'
    | 'thread'
    | 'action';
  readonly label: string;
  readonly subtitle?: string;
  readonly badge?: string;
  readonly lamp?: ConversationLampTone;
  readonly projectColor?: string;
  readonly botAvatar?: BreadcrumbAvatarSpec;
  readonly groupAvatars?: readonly BreadcrumbAvatarSpec[];
  readonly active?: boolean;
  readonly section?: string;
  readonly updatedAt?: string;
  readonly onSelect: () => void;
}

export interface BreadcrumbSegment {
  readonly id: string;
  readonly kind:
    | 'chief'
    | 'project'
    | 'master_chat'
    | 'collaborator'
    | 'worker'
    | 'explorer';
  readonly label: string;
  readonly title?: string;
  readonly lamp?: ConversationLampTone;
  readonly projectColor?: string;
  readonly botAvatar?: BreadcrumbAvatarSpec;
  readonly groupAvatars?: readonly BreadcrumbAvatarSpec[];
  readonly previewAvatars?: readonly BreadcrumbAvatarSpec[];
  readonly countBadge?: number;
  readonly isLeaf?: boolean;
  readonly items?: readonly BreadcrumbMenuEntry[];
  readonly onClick?: () => void;
}

export type ActiveConversationView =
  | {
      readonly kind: 'master_chat';
      readonly session: MasterSession | null;
      readonly activeTurn?: SessionTurnSnapshot | null;
      readonly latestTurnState?: SessionTurnSnapshot['state'] | null;
      readonly busy?: boolean;
    }
  | {
      readonly kind: 'worker_thread';
      readonly session: MasterSession | null;
      readonly thread: UnifiedThreadProjection;
    }
  | {
      readonly kind: 'bot_home';
      readonly botId: string;
      readonly projectPath?: string;
      readonly group: BotGroup | null;
      readonly isRunning?: boolean;
      readonly hasFailed?: boolean;
    }
  | {
      readonly kind: 'bot_group';
      readonly groupId: string;
      readonly group: BotGroup | null;
      readonly isRunning?: boolean;
      readonly hasFailed?: boolean;
    };

export interface BuildConversationBreadcrumbInput {
  readonly activeView: ActiveConversationView;
  readonly sessions: readonly MasterSession[];
  readonly liveThreads: readonly UnifiedThreadProjection[];
  readonly botSidebarSummary: BotSidebarSummaryPayload | null;
  readonly activeTurnsBySession?: Readonly<Record<string, SessionTurnSnapshot>>;
  readonly liveBotActivity?: Readonly<Record<string, string>>;
  readonly fallbackSession?: MasterSession | null;
  readonly language: StudioLang;
  readonly onOpenChiefInbox: () => void;
  readonly onOpenBotManager: () => void;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onNewProjectConversation?: (repoId: string) => void;
  readonly onOpenBotHome: (botId: string, projectPath?: string) => void;
  readonly onOpenBotGroup: (groupId: string) => void;
  readonly onOpenThread: (thread: UnifiedThreadProjection) => void;
}

const LAMP_RANK: Readonly<Record<ConversationLampTone, number>> = {
  running: 0,
  attention: 1,
  error: 2,
  idle: 3,
};

export function lampSortRank(tone: ConversationLampTone): number {
  return LAMP_RANK[tone];
}

export function normalizePathKey(raw?: string | null): string {
  const trimmed = (raw ?? '').trim().replaceAll('\\', '/').replace(/\/+$/, '');
  if (!trimmed) return '';
  return /^[a-z]:\//i.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

function folderBasename(pathValue: string): string {
  const clean = pathValue.trim().replaceAll('\\', '/').replace(/\/+$/, '');
  return clean.split('/').at(-1) || clean;
}

function shortModelName(modelLabel?: string | null): string {
  if (!modelLabel) return '';
  const tail = modelLabel.split('·').at(-1)?.trim() ?? '';
  const leaf = tail.split('/').at(-1)?.trim() ?? '';
  if (!leaf || leaf === 'CLI default' || leaf === 'chief') return '';
  return leaf;
}

function toAvatarSpec(bot: BotSidebarBotSummary): BreadcrumbAvatarSpec {
  return {
    avatar: bot.avatar,
    avatarColor: bot.avatarColor,
    avatarOutfit: bot.avatarOutfit,
    name: bot.name,
  };
}

export function resolveBotLampTone(
  bot: BotSidebarBotSummary | undefined,
  liveActivity?: string,
  overrideRunning?: boolean,
  overrideFailed?: boolean,
): ConversationLampTone {
  if (
    overrideRunning ||
    liveActivity ||
    bot?.signal === 'working' ||
    (bot?.workingCount ?? 0) > 0
  ) {
    return 'running';
  }
  if (
    bot?.signal === 'attention' ||
    (bot?.attentionCount ?? 0) > 0 ||
    bot?.paused
  ) {
    return 'attention';
  }
  if (overrideFailed || bot?.hasFailed) {
    return 'error';
  }
  return 'idle';
}

export function resolveGroupLampTone(
  group: BotSidebarGroupSummary | undefined,
  overrideRunning?: boolean,
  overrideFailed?: boolean,
): ConversationLampTone {
  if (
    overrideRunning ||
    group?.signal === 'working' ||
    (group?.activeTurnCount ?? 0) > 0
  ) {
    return 'running';
  }
  if (group?.signal === 'attention') {
    return 'attention';
  }
  if (overrideFailed || group?.hasFailed) {
    return 'error';
  }
  return 'idle';
}

export function resolveSessionLampTone(
  session: MasterSession,
  activeTurn?: SessionTurnSnapshot | null,
  busy?: boolean,
  latestTurnState?: SessionTurnSnapshot['state'] | null,
): ConversationLampTone {
  if (
    busy ||
    activeTurn?.state === 'running' ||
    activeTurn?.state === 'waiting_children'
  ) {
    return 'running';
  }
  if (
    activeTurn?.state === 'interrupted' ||
    latestTurnState === 'interrupted'
  ) {
    return 'attention';
  }
  if (activeTurn?.state === 'failed' || latestTurnState === 'failed') {
    return 'error';
  }
  if (session.stage === 'review') return 'attention';
  return 'idle';
}

export function worstLamp(
  tones: readonly ConversationLampTone[],
): ConversationLampTone {
  let best: ConversationLampTone = 'idle';
  for (const tone of tones) {
    if (LAMP_RANK[tone] < LAMP_RANK[best]) best = tone;
  }
  return best;
}

function compareBreadcrumbEntries(
  a: BreadcrumbMenuEntry,
  b: BreadcrumbMenuEntry,
): number {
  const rankA = LAMP_RANK[a.lamp ?? 'idle'];
  const rankB = LAMP_RANK[b.lamp ?? 'idle'];
  if (rankA !== rankB) return rankA - rankB;
  const timeA = a.updatedAt ?? '';
  const timeB = b.updatedAt ?? '';
  if (timeA !== timeB) return timeB.localeCompare(timeA);
  return a.label.localeCompare(b.label);
}

interface ProjectBucket {
  readonly key: string;
  readonly folderName: string;
  readonly workspacePath: string;
  readonly repoId: string;
  readonly sessions: MasterSession[];
  readonly primarySession: MasterSession;
  readonly updatedAt: string;
}

function buildProjectBuckets(
  sessions: readonly MasterSession[],
): ProjectBucket[] {
  const byKey = new Map<string, MasterSession[]>();
  for (const s of sessions) {
    if (s.id === BOT_INBOX_SESSION_ID || s.sessionKind === 'demo') continue;
    const key = normalizePathKey(s.workspacePath) || `repo:${s.repoId}`;
    const list = byKey.get(key) ?? [];
    list.push(s);
    byKey.set(key, list);
  }
  const buckets: ProjectBucket[] = [];
  for (const [key, list] of byKey.entries()) {
    const sorted = [...list].sort((a, b) => {
      const aPrimary =
        !isForkSessionId(a.id) && !isProjectSessionId(a.id) ? 0 : 1;
      const bPrimary =
        !isForkSessionId(b.id) && !isProjectSessionId(b.id) ? 0 : 1;
      if (aPrimary !== bPrimary) return aPrimary - bPrimary;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    const primary = sorted[0]!;
    const folderName =
      primary.projectName?.trim() ||
      folderBasename(primary.workspacePath) ||
      primary.title;
    const newestUpdated = sorted.reduce(
      (max, item) => (item.updatedAt > max ? item.updatedAt : max),
      primary.updatedAt,
    );
    buckets.push({
      key,
      folderName,
      workspacePath: primary.workspacePath,
      repoId: primary.repoId,
      sessions: sorted,
      primarySession: primary,
      updatedAt: newestUpdated,
    });
  }
  return buckets;
}

function resolveThreadOwnerBotId(
  thread: UnifiedThreadProjection,
  bots: readonly BotSidebarBotSummary[],
): string | null {
  for (const bot of bots) {
    if (bot.botId === 'chief-supervisor') continue;
    if (
      bot.runningWorkers.some(w => w.threadId === thread.threadId) ||
      bot.finishedWorkers.some(w => w.threadId === thread.threadId)
    ) {
      return bot.botId;
    }
  }
  if (
    thread.botId &&
    thread.botId !== 'chief-supervisor' &&
    bots.some(b => b.botId === thread.botId)
  ) {
    return thread.botId;
  }
  return null;
}

function findRootMasterSession(
  session: MasterSession,
  sessionsById: ReadonlyMap<string, MasterSession>,
  fallbackPrimary: MasterSession,
): MasterSession {
  let cursor: MasterSession = session;
  const seen = new Set<string>([cursor.id]);
  while (cursor.forkParentSessionId) {
    const parent = sessionsById.get(cursor.forkParentSessionId);
    if (!parent || seen.has(parent.id)) break;
    cursor = parent;
    seen.add(cursor.id);
  }
  return isForkSessionId(cursor.id) ? fallbackPrimary : cursor;
}

export function buildConversationBreadcrumbSegments(
  input: BuildConversationBreadcrumbInput,
): readonly BreadcrumbSegment[] {
  const {
    activeView,
    sessions,
    liveThreads,
    botSidebarSummary,
    activeTurnsBySession,
    liveBotActivity,
    fallbackSession,
    language,
  } = input;

  const bots = botSidebarSummary?.bots ?? [];
  const groups = botSidebarSummary?.groups ?? [];
  const botsById = new Map(bots.map(b => [b.botId, b]));
  const sessionsById = new Map(sessions.map(s => [s.id, s]));
  const chiefBot = botsById.get('chief-supervisor');
  const chiefLabel = t(language, '管家', 'Chief');
  const chiefAvatar: BreadcrumbAvatarSpec = chiefBot
    ? {...toAvatarSpec(chiefBot), name: chiefLabel}
    : {
        avatar: '🐧',
        avatarColor: '#1f2937',
        avatarOutfit: null,
        name: chiefLabel,
      };

  const buckets = buildProjectBuckets(sessions);

  // Determine the active project bucket from the current view
  // A global Bot Home must not inherit the last project's session.
  let targetPathKey = '';
  let targetSession: MasterSession | null = null;
  if (activeView.kind === 'master_chat') {
    targetSession = activeView.session;
    if (targetSession && targetSession.id !== BOT_INBOX_SESSION_ID) {
      targetPathKey = normalizePathKey(targetSession.workspacePath);
    }
  } else if (activeView.kind === 'worker_thread') {
    targetSession =
      activeView.session ??
      sessionsById.get(activeView.thread.sessionId) ??
      null;
    targetPathKey = normalizePathKey(targetSession?.workspacePath);
  } else if (activeView.kind === 'bot_home') {
    const explicitProject =
      activeView.projectPath?.trim() ||
      (activeView.group?.id.includes('--proj-')
        ? activeView.group.projectPath
        : '') ||
      '';
    targetPathKey = normalizePathKey(explicitProject);
  } else if (activeView.kind === 'bot_group') {
    const summaryGroup = groups.find(g => g.groupId === activeView.groupId);
    targetPathKey = normalizePathKey(
      activeView.group?.projectPath ||
        summaryGroup?.projectPath ||
        fallbackSession?.workspacePath,
    );
  }

  let currentBucket = targetPathKey
    ? (buckets.find(b => b.key === targetPathKey) ?? null)
    : null;
  if (
    !currentBucket &&
    activeView.kind === 'worker_thread' &&
    activeView.thread.repoLabel
  ) {
    currentBucket =
      buckets.find(
        b =>
          b.folderName.toLowerCase() ===
          activeView.thread.repoLabel.toLowerCase(),
      ) ?? null;
  }
  if (
    !currentBucket &&
    targetSession &&
    targetSession.id !== BOT_INBOX_SESSION_ID
  ) {
    currentBucket =
      buckets.find(b => b.sessions.some(s => s.id === targetSession!.id)) ??
      null;
  }

  const otherBotHomes: BreadcrumbMenuEntry[] = [];
  if (activeView.kind === 'bot_home') {
    const {botId} = activeView;
    const bot = botsById.get(botId);
    const home = {
      kind: 'bot_home' as const,
      subtitle: bot?.name ?? botId,
      botAvatar: bot ? toAvatarSpec(bot) : undefined,
    };
    if (currentBucket) {
      otherBotHomes.push({
        ...home,
        id: `bot-global:${botId}`,
        label: t(language, '跨项目主聊', 'Global chat'),
        onSelect: () => input.onOpenBotHome(botId),
      });
    }
    const opened = new Set(bot?.openedProjectPaths?.map(normalizePathKey));
    for (const bucket of buckets) {
      if (bucket.key === currentBucket?.key || !opened.has(bucket.key))
        continue;
      otherBotHomes.push({
        ...home,
        id: `bot-project:${bucket.key}`,
        label: bucket.folderName,
        onSelect: () => input.onOpenBotHome(botId, bucket.workspacePath),
      });
    }
  }

  // Compute per-project lamp and build Level 1 dropdown
  const projectEntries: BreadcrumbMenuEntry[] = buckets
    .map(bucket => {
      const bucketSessionIds = new Set(bucket.sessions.map(s => s.id));
      const bucketThreads = liveThreads.filter(
        th => !th.archived && bucketSessionIds.has(th.sessionId),
      );
      const tones: ConversationLampTone[] = [
        ...bucket.sessions.map(s =>
          resolveSessionLampTone(s, activeTurnsBySession?.[s.id]),
        ),
        ...bucketThreads.map(th =>
          resolveSidebarDotTone(th.status, th.isStalled),
        ),
      ];
      for (const g of groups) {
        if (normalizePathKey(g.projectPath) === bucket.key) {
          tones.push(resolveGroupLampTone(g));
        }
      }
      const lamp = worstLamp(tones);
      const activeWorkers = bucketThreads.filter(
        th => resolveSidebarDotTone(th.status, th.isStalled) === 'running',
      ).length;
      return {
        id: `proj:${bucket.key}`,
        kind: 'project' as const,
        label: bucket.folderName,
        projectColor: resolveProjectDotColor(bucket.folderName),
        lamp,
        badge:
          activeWorkers > 0
            ? t(language, `${activeWorkers} 运行中`, `${activeWorkers} live`)
            : undefined,
        active: currentBucket?.key === bucket.key,
        updatedAt: bucket.updatedAt,
        onSelect: () => input.onSelectSession(bucket.primarySession.id),
      };
    })
    .sort(compareBreadcrumbEntries);

  const chiefLamp = worstLamp([
    resolveBotLampTone(
      chiefBot,
      liveBotActivity?.['chief-supervisor'],
      activeView.kind === 'master_chat' &&
        activeView.session?.id === BOT_INBOX_SESSION_ID &&
        Boolean(activeView.busy),
    ),
    ...projectEntries.map(p => p.lamp ?? 'idle'),
  ]);

  // Global perspective: clickable Chief (`管家`) root -> global Bots or Projects explorer
  if (!currentBucket) {
    const globalSegments: BreadcrumbSegment[] = [
      {
        id: 'root:chief',
        kind: 'chief',
        label: chiefLabel,
        title: t(language, '管家 · 跨项目主控', 'Chief · Cross-project hub'),
        botAvatar: chiefAvatar,
        lamp: chiefLamp,
        isLeaf: activeView.kind === 'master_chat',
        onClick: input.onOpenChiefInbox,
        items: [
          {
            id: 'chief:inbox',
            kind: 'chief',
            label: t(language, '管家 · 跨项目主聊', 'Chief · Global chat'),
            botAvatar: chiefAvatar,
            lamp: chiefLamp,
            active:
              activeView.kind === 'master_chat' &&
              activeView.session?.id === BOT_INBOX_SESSION_ID,
            onSelect: input.onOpenChiefInbox,
          },
          ...projectEntries,
          {
            id: 'chief:manage-bots',
            kind: 'action',
            label: t(language, '管理全部 Bots…', 'Manage all Bots…'),
            onSelect: input.onOpenBotManager,
          },
        ],
      },
    ];

    if (activeView.kind === 'master_chat' && projectEntries.length > 0) {
      globalSegments.push({
        id: 'explorer:projects',
        kind: 'explorer',
        label: t(language, '选择项目', 'Projects'),
        countBadge: projectEntries.length,
        items: projectEntries,
      });
    } else if (activeView.kind === 'bot_home') {
      const bot = botsById.get(activeView.botId);
      const globalBotEntries: BreadcrumbMenuEntry[] = bots
        .filter(b => b.botId !== 'chief-supervisor')
        .map(b => ({
          id: `bot:${b.botId}`,
          kind: 'bot_home' as const,
          label: b.name,
          subtitle: t(language, '跨项目主聊', 'Global chat'),
          botAvatar: toAvatarSpec(b),
          lamp: resolveBotLampTone(
            b,
            liveBotActivity?.[b.botId],
            activeView.botId === b.botId ? activeView.isRunning : undefined,
            activeView.botId === b.botId ? activeView.hasFailed : undefined,
          ),
          active: b.botId === activeView.botId,
          updatedAt: b.homeUpdatedAt || b.updatedAt,
          onSelect: () => input.onOpenBotHome(b.botId),
        }))
        .sort(compareBreadcrumbEntries);

      globalSegments.push({
        id: `bot:${activeView.botId}`,
        kind: 'collaborator',
        label: bot?.name || activeView.group?.name || activeView.botId,
        botAvatar: bot ? toAvatarSpec(bot) : undefined,
        lamp: resolveBotLampTone(
          bot,
          liveBotActivity?.[activeView.botId],
          activeView.isRunning,
          activeView.hasFailed,
        ),
        isLeaf: true,
        items: [...globalBotEntries, ...otherBotHomes],
      });
    } else if (activeView.kind === 'bot_group') {
      const groupSummary = groups.find(g => g.groupId === activeView.groupId);
      globalSegments.push({
        id: `group:${activeView.groupId}`,
        kind: 'collaborator',
        label:
          activeView.group?.name || groupSummary?.name || activeView.groupId,
        lamp: resolveGroupLampTone(
          groupSummary,
          activeView.isRunning,
          activeView.hasFailed,
        ),
        isLeaf: true,
      });
    }
    return globalSegments;
  }

  // Scheme A Project perspective: Project is Level 0 root (no dead Chief placeholder).
  const currentProjectEntry = projectEntries.find(
    e => e.id === `proj:${currentBucket!.key}`,
  );
  const projectMenuEntries: BreadcrumbMenuEntry[] = [
    ...projectEntries,
    {
      id: 'chief:inbox',
      kind: 'chief',
      label: t(language, '管家 · 跨项目主聊', 'Chief · Global chat'),
      botAvatar: chiefAvatar,
      lamp: chiefLamp,
      onSelect: input.onOpenChiefInbox,
    },
  ];
  const segments: BreadcrumbSegment[] = [
    {
      id: `proj:${currentBucket.key}`,
      kind: 'project',
      label: currentBucket.folderName,
      title: currentBucket.workspacePath || currentBucket.folderName,
      projectColor: resolveProjectDotColor(currentBucket.folderName),
      lamp: currentProjectEntry?.lamp ?? 'idle',
      items: projectMenuEntries,
    },
  ];

  // Level 2: Master Chats under this Project
  const masterSessions = currentBucket.sessions.filter(
    s => !isForkSessionId(s.id),
  );
  const forkSessions = currentBucket.sessions.filter(s =>
    isForkSessionId(s.id),
  );
  const currentMasterSession =
    targetSession && !isForkSessionId(targetSession.id)
      ? targetSession
      : targetSession && isForkSessionId(targetSession.id)
        ? findRootMasterSession(
            targetSession,
            sessionsById,
            currentBucket.primarySession,
          )
        : currentBucket.primarySession;

  const masterChatEntries: BreadcrumbMenuEntry[] = masterSessions
    .map(s => {
      const isActiveMaster = s.id === currentMasterSession.id;
      const lamp =
        activeView.kind === 'master_chat' && activeView.session?.id === s.id
          ? resolveSessionLampTone(
              s,
              activeView.activeTurn,
              activeView.busy,
              activeView.latestTurnState,
            )
          : resolveSessionLampTone(s, activeTurnsBySession?.[s.id]);
      return {
        id: `master:${s.id}`,
        kind: 'master_chat' as const,
        label: workspaceConversationTitle(s, language),
        badge:
          s.id === currentBucket!.primarySession.id
            ? t(language, '主聊', 'Primary')
            : undefined,
        lamp,
        active:
          isActiveMaster &&
          activeView.kind === 'master_chat' &&
          !isForkSessionId(activeView.session?.id ?? ''),
        updatedAt: s.updatedAt,
        onSelect: () => input.onSelectSession(s.id),
      };
    })
    .sort(compareBreadcrumbEntries);

  if (input.onNewProjectConversation && currentBucket.repoId) {
    const targetRepoId = currentBucket.repoId;
    masterChatEntries.push({
      id: `action:new-master:${targetRepoId}`,
      kind: 'action',
      label: t(language, '+ 新建项目主聊天', '+ New project chat'),
      onSelect: () => input.onNewProjectConversation?.(targetRepoId),
    });
  }

  const currentMasterLamp =
    activeView.kind === 'master_chat' &&
    activeView.session?.id === currentMasterSession.id
      ? resolveSessionLampTone(
          currentMasterSession,
          activeView.activeTurn,
          activeView.busy,
          activeView.latestTurnState,
        )
      : resolveSessionLampTone(
          currentMasterSession,
          activeTurnsBySession?.[currentMasterSession.id],
        );

  const isAtLevel2 =
    activeView.kind === 'master_chat' &&
    (!activeView.session || !isForkSessionId(activeView.session.id));

  segments.push({
    id: `master:${currentMasterSession.id}`,
    kind: 'master_chat',
    label: workspaceConversationTitle(currentMasterSession, language),
    lamp: currentMasterLamp,
    isLeaf: isAtLevel2,
    items: masterChatEntries,
  });

  // Collect all project-scoped threads, opened bots, and project groups for Level 3 & Level 4
  const projectSessionIds = new Set(currentBucket.sessions.map(s => s.id));
  const projectThreads = liveThreads.filter(
    th =>
      !th.archived &&
      (projectSessionIds.has(th.sessionId) ||
        (th.repoLabel &&
          th.repoLabel.toLowerCase() ===
            currentBucket!.folderName.toLowerCase())),
  );
  const projectThreadsById = new Map(
    projectThreads.map(th => [th.threadId, th]),
  );

  // Map threads to their owning specialist bot (null => master-direct thread)
  const specialistThreadsByBot = new Map<string, UnifiedThreadProjection[]>();
  const masterDirectThreads: UnifiedThreadProjection[] = [];
  for (const th of projectThreads) {
    const ownerBotId = resolveThreadOwnerBotId(th, bots);
    if (ownerBotId) {
      const list = specialistThreadsByBot.get(ownerBotId) ?? [];
      list.push(th);
      specialistThreadsByBot.set(ownerBotId, list);
    } else {
      masterDirectThreads.push(th);
    }
  }

  // Map forked sessions to owning specialist bot (if forked from a specialist bot's worker)
  const specialistForksByBot = new Map<string, MasterSession[]>();
  const masterDirectForks: MasterSession[] = [];
  for (const fork of forkSessions) {
    const srcThread = fork.forkSourceThreadId
      ? projectThreadsById.get(fork.forkSourceThreadId)
      : undefined;
    const ownerBotId = srcThread
      ? resolveThreadOwnerBotId(srcThread, bots)
      : null;
    if (ownerBotId) {
      const list = specialistForksByBot.get(ownerBotId) ?? [];
      list.push(fork);
      specialistForksByBot.set(ownerBotId, list);
    } else {
      masterDirectForks.push(fork);
    }
  }

  // Determine active specialist bot (if viewing bot_home, specialist worker, or specialist worker fork)
  let activeLevel3BotId: string | null = null;
  let activeLevel3GroupId: string | null = null;
  let activeLevel3ThreadId: string | null = null;
  let activeLevel3ForkId: string | null = null;
  let activeLevel4ThreadId: string | null = null;
  let activeLevel4ForkId: string | null = null;

  if (activeView.kind === 'bot_home') {
    activeLevel3BotId = activeView.botId;
  } else if (activeView.kind === 'bot_group') {
    activeLevel3GroupId = activeView.groupId;
  } else if (activeView.kind === 'worker_thread') {
    const ownerBotId = resolveThreadOwnerBotId(activeView.thread, bots);
    if (ownerBotId) {
      activeLevel3BotId = ownerBotId;
      activeLevel4ThreadId = activeView.thread.threadId;
    } else {
      activeLevel3ThreadId = activeView.thread.threadId;
    }
  } else if (
    activeView.kind === 'master_chat' &&
    activeView.session &&
    isForkSessionId(activeView.session.id)
  ) {
    const srcThread = activeView.session.forkSourceThreadId
      ? projectThreadsById.get(activeView.session.forkSourceThreadId)
      : undefined;
    const ownerBotId = srcThread
      ? resolveThreadOwnerBotId(srcThread, bots)
      : null;
    if (ownerBotId) {
      activeLevel3BotId = ownerBotId;
      activeLevel4ForkId = activeView.session.id;
    } else {
      activeLevel3ForkId = activeView.session.id;
    }
  }

  // Build Level 3 entries:
  // 1) Specialist bots opened in this project
  const level3Entries: BreadcrumbMenuEntry[] = [];
  for (const bot of bots) {
    if (bot.botId === 'chief-supervisor') continue;
    const botThreads = specialistThreadsByBot.get(bot.botId) ?? [];
    const botForks = specialistForksByBot.get(bot.botId) ?? [];
    const openedHere =
      activeLevel3BotId === bot.botId ||
      botThreads.length > 0 ||
      botForks.length > 0 ||
      normalizePathKey(bot.homeProjectPath) === currentBucket.key ||
      (bot.openedProjectPaths ?? []).some(
        p => normalizePathKey(p) === currentBucket!.key,
      );
    if (!openedHere) continue;
    const botLamp = worstLamp([
      resolveBotLampTone(
        bot,
        liveBotActivity?.[bot.botId],
        activeView.kind === 'bot_home' && activeView.botId === bot.botId
          ? activeView.isRunning
          : undefined,
        activeView.kind === 'bot_home' && activeView.botId === bot.botId
          ? activeView.hasFailed
          : undefined,
      ),
      ...botThreads.map(th => resolveSidebarDotTone(th.status, th.isStalled)),
    ]);
    const childCount = botThreads.length + botForks.length;
    level3Entries.push({
      id: `bot:${bot.botId}`,
      kind: 'bot_home',
      label: bot.name,
      subtitle: t(language, 'Bot 主聊天', 'Bot home'),
      badge:
        childCount > 0
          ? t(language, `${childCount} 线程`, `${childCount} threads`)
          : undefined,
      botAvatar: toAvatarSpec(bot),
      lamp: botLamp,
      active: activeLevel3BotId === bot.botId,
      section: t(language, '已打开的 Bot 主聊天', 'Opened Bots'),
      updatedAt: bot.homeUpdatedAt || bot.updatedAt,
      onSelect: () =>
        input.onOpenBotHome(bot.botId, currentBucket!.workspacePath),
    });
  }

  // 2) Master-direct threads & master-direct forks (persistent discussion groups omitted from nav)
  for (const th of masterDirectThreads) {
    const lamp = resolveSidebarDotTone(th.status, th.isStalled);
    const displayTitle = cleanSidebarDisplayTitle(
      localizeThreadTitle(th.title, language, th.botName),
    );
    level3Entries.push({
      id: `thread:${th.threadId}`,
      kind: 'thread',
      label: displayTitle,
      subtitle: shortModelName(th.modelLabel) || undefined,
      lamp,
      active: activeLevel3ThreadId === th.threadId,
      section: t(language, '主 Bot 直属线程', 'Direct threads'),
      updatedAt: th.updatedAt,
      onSelect: () => input.onOpenThread(th),
    });
  }
  for (const fork of masterDirectForks) {
    const lamp =
      activeView.kind === 'master_chat' && activeView.session?.id === fork.id
        ? resolveSessionLampTone(
            fork,
            activeView.activeTurn,
            activeView.busy,
            activeView.latestTurnState,
          )
        : resolveSessionLampTone(fork, activeTurnsBySession?.[fork.id]);
    level3Entries.push({
      id: `fork:${fork.id}`,
      kind: 'thread',
      label: workspaceConversationTitle(fork, language),
      badge: t(language, '分叉', 'Fork'),
      lamp,
      active: activeLevel3ForkId === fork.id,
      section: t(language, '主 Bot 直属线程', 'Direct threads'),
      updatedAt: fork.updatedAt,
      onSelect: () => input.onSelectSession(fork.id),
    });
  }

  level3Entries.sort(compareBreadcrumbEntries);

  // Append Level 3 segment
  if (isAtLevel2) {
    if (level3Entries.length > 0) {
      const previewAvatars = level3Entries
        .flatMap(entry =>
          entry.botAvatar
            ? [entry.botAvatar]
            : (entry.groupAvatars?.slice(0, 1) ?? []),
        )
        .slice(0, 3);
      segments.push({
        id: 'explorer:level3',
        kind: 'explorer',
        label: t(language, 'Bot 与线程', 'Bots & threads'),
        previewAvatars,
        countBadge: level3Entries.length,
        lamp: worstLamp(level3Entries.map(e => e.lamp ?? 'idle')),
        items: level3Entries,
      });
    }
    return segments;
  }

  if (activeLevel3BotId) {
    const botEntry = level3Entries.find(
      e => e.id === `bot:${activeLevel3BotId}`,
    );
    const bot = botsById.get(activeLevel3BotId);
    const botThreads = specialistThreadsByBot.get(activeLevel3BotId) ?? [];
    const botForks = specialistForksByBot.get(activeLevel3BotId) ?? [];
    const level4Entries: BreadcrumbMenuEntry[] = [
      ...botThreads.map(th => ({
        id: `thread:${th.threadId}`,
        kind: 'thread' as const,
        label: cleanSidebarDisplayTitle(
          localizeThreadTitle(th.title, language, th.botName),
        ),
        subtitle: shortModelName(th.modelLabel) || undefined,
        lamp: resolveSidebarDotTone(th.status, th.isStalled),
        active: activeLevel4ThreadId === th.threadId,
        updatedAt: th.updatedAt,
        onSelect: () => input.onOpenThread(th),
      })),
      ...botForks.map(fork => ({
        id: `fork:${fork.id}`,
        kind: 'thread' as const,
        label: workspaceConversationTitle(fork, language),
        badge: t(language, '分叉', 'Fork'),
        lamp:
          activeView.kind === 'master_chat' &&
          activeView.session?.id === fork.id
            ? resolveSessionLampTone(
                fork,
                activeView.activeTurn,
                activeView.busy,
                activeView.latestTurnState,
              )
            : resolveSessionLampTone(fork, activeTurnsBySession?.[fork.id]),
        active: activeLevel4ForkId === fork.id,
        updatedAt: fork.updatedAt,
        onSelect: () => input.onSelectSession(fork.id),
      })),
    ].sort(compareBreadcrumbEntries);

    segments.push({
      id: `bot:${activeLevel3BotId}`,
      kind: 'collaborator',
      label: botEntry?.label || bot?.name || activeLevel3BotId,
      botAvatar: botEntry?.botAvatar ?? (bot ? toAvatarSpec(bot) : undefined),
      lamp: botEntry?.lamp ?? 'idle',
      isLeaf: !activeLevel4ThreadId && !activeLevel4ForkId,
      items: [...level3Entries, ...otherBotHomes],
    });

    if (activeLevel4ThreadId || activeLevel4ForkId) {
      const activeL4 = level4Entries.find(
        e =>
          e.id ===
          (activeLevel4ThreadId
            ? `thread:${activeLevel4ThreadId}`
            : `fork:${activeLevel4ForkId}`),
      );
      segments.push({
        id:
          activeL4?.id ??
          `worker:${activeLevel4ThreadId ?? activeLevel4ForkId}`,
        kind: 'worker',
        label:
          activeL4?.label ||
          (activeView.kind === 'worker_thread'
            ? cleanSidebarDisplayTitle(activeView.thread.title)
            : targetSession?.title || ''),
        lamp: activeL4?.lamp ?? 'idle',
        isLeaf: true,
        items: level4Entries,
      });
    } else if (level4Entries.length > 0) {
      segments.push({
        id: `explorer:level4:${activeLevel3BotId}`,
        kind: 'explorer',
        label: t(
          language,
          `${level4Entries.length} 条线程`,
          `${level4Entries.length} threads`,
        ),
        lamp: worstLamp(level4Entries.map(e => e.lamp ?? 'idle')),
        items: level4Entries,
      });
    }
    return segments;
  }

  if (activeLevel3GroupId) {
    const groupEntry = level3Entries.find(
      e => e.id === `group:${activeLevel3GroupId}`,
    );
    segments.push({
      id: `group:${activeLevel3GroupId}`,
      kind: 'collaborator',
      label:
        groupEntry?.label ||
        (activeView.kind === 'bot_group' ? activeView.group?.name : '') ||
        activeLevel3GroupId,
      groupAvatars: groupEntry?.groupAvatars,
      lamp: groupEntry?.lamp ?? 'idle',
      isLeaf: true,
      items: level3Entries,
    });
    return segments;
  }

  if (activeLevel3ThreadId || activeLevel3ForkId) {
    const activeL3 = level3Entries.find(
      e =>
        e.id ===
        (activeLevel3ThreadId
          ? `thread:${activeLevel3ThreadId}`
          : `fork:${activeLevel3ForkId}`),
    );
    segments.push({
      id: activeL3?.id ?? `l3:${activeLevel3ThreadId ?? activeLevel3ForkId}`,
      kind: 'collaborator',
      label:
        activeL3?.label ||
        (activeView.kind === 'worker_thread'
          ? cleanSidebarDisplayTitle(activeView.thread.title)
          : targetSession?.title || ''),
      lamp: activeL3?.lamp ?? 'idle',
      isLeaf: true,
      items: level3Entries,
    });
  }

  return segments;
}
