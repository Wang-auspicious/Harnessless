import {BOT_INBOX_SESSION_ID} from '../../../../shared/bot-chat.ts';
import type {SwarmThreadRecord} from '../../../../shared/swarm-types.ts';
import type {SuperAgentOverviewPayload} from '../../../../shared/twin-checkpoint-types.ts';
import type {
  MasterSession,
  UnifiedThreadProjection,
  UnifiedThreadStatus,
} from '../../api/v4-types.ts';
import {t, type StudioLang} from './studioLocale.ts';

export type SidebarWorkerBrand =
  | 'claude-code'
  | 'codex'
  | 'gemini-cli'
  | 'opencode'
  | 'deepseek'
  | 'pi'
  | 'master';

export type SidebarDotTone = 'running' | 'attention' | 'error' | 'idle';

export interface SidebarWorkerNode {
  readonly thread: UnifiedThreadProjection;
  readonly brand: SidebarWorkerBrand;
  readonly dotTone: SidebarDotTone;
  readonly isActive: boolean;
  readonly isSpinning: boolean;
  readonly isNeedsAttention: boolean;
  readonly durationLabel: string;
  readonly relativeTimeLabel: string;
  readonly statusTag: string;
  readonly branchLabel: string | null;
  readonly children: readonly SidebarWorkerNode[];
}

export interface SidebarSessionNode {
  readonly rowKey: string;
  readonly session: MasterSession;
  readonly isOrchestrationInbox: boolean;
  readonly baseTitle: string;
  readonly forkBadge: string | null;
  readonly needsYouCount: number;
  readonly relativeTimeLabel: string;
  readonly workerNodes: readonly SidebarWorkerNode[];
  readonly historyNodes: readonly SidebarWorkerNode[];
  readonly forkChildren: readonly SidebarSessionNode[];
  readonly totalWorkerCount: number;
  readonly activeWorkerCount: number;
  readonly attentionWorkerCount: number;
}

export interface SidebarProjectBotPresence {
  readonly brand: SidebarWorkerBrand;
  readonly botId?: string;
  readonly label: string;
  readonly isWorking: boolean;
}

export interface SidebarProjectGroup {
  readonly key: string;
  readonly folderName: string;
  readonly folderPath: string;
  readonly repoIds: readonly string[];
  readonly isActiveProject: boolean;
  readonly isCrossRepoBucket: boolean;
  readonly directWorkers: readonly SidebarWorkerNode[];
  readonly sessions: readonly SidebarSessionNode[];
  readonly totalSessionCount: number;
  readonly totalWorkerCount: number;
  readonly activeWorkerCount: number;
  readonly attentionCount: number;
  readonly bots: readonly SidebarProjectBotPresence[];
}

export interface SidebarProjectTreeResult {
  readonly projects: readonly SidebarProjectGroup[];
  readonly totalThreadCount: number;
  readonly activeWorkerCount: number;
  readonly allMergedThreads: readonly UnifiedThreadProjection[];
}

export interface BuildSidebarProjectTreeInput {
  readonly sessions: readonly MasterSession[];
  readonly liveThreads: readonly UnifiedThreadProjection[];
  readonly swarmThreads?: readonly SwarmThreadRecord[];
  readonly superagentOverview?: SuperAgentOverviewPayload | null;
  readonly activeSessionId: string | null;
  readonly activeLiveThreadId?: string | null;
  readonly catchupOnly: boolean;
  readonly searchQuery: string;
  readonly language: StudioLang;
  readonly nowMs?: number;
}

const PROJECT_DOT_PALETTE = [
  '#2563eb', // crisp cobalt
  '#7c3aed', // violet
  '#059669', // emerald
  '#d97706', // amber
  '#db2777', // rose
  '#0891b2', // cyan
] as const;

export function resolveProjectDotColor(projectName: string): string {
  const key = projectName.trim().toLowerCase();
  if (!key) return '#6b7280';
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return PROJECT_DOT_PALETTE[hash % PROJECT_DOT_PALETTE.length]!;
}

export function resolveSidebarDotTone(
  status: UnifiedThreadStatus,
  isStalled = false,
): SidebarDotTone {
  if (status === 'failed' || status === 'interrupted') {
    return 'error';
  }
  if (
    isStalled ||
    status === 'awaiting_human' ||
    status === 'waiting' ||
    status === 'stalled' ||
    status === 'paused'
  ) {
    return 'attention';
  }
  if (
    status === 'running' ||
    status === 'starting' ||
    status === 'queued' ||
    status === 'monitoring'
  ) {
    return 'running';
  }
  return 'idle';
}

export function cleanSidebarDisplayTitle(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const stripped = trimmed
    .replace(
      /^(?:\[(?:worker|auto|bot|task|thread|agent|swarm)\]\s*|已派发(?:只读分析|线程)?[「"']|Dispatched\s+(?:thread|task)\s+["'])/i,
      '',
    )
    .replace(
      /[」"']\s*(?:[，,]\s*小队正在独立工作区内推进。?|\.\s*Working inside isolated scope\.?)?$/i,
      '',
    )
    .trim();
  return stripped || trimmed;
}

function isSettledSuccessStatus(status: UnifiedThreadStatus): boolean {
  return status === 'done' || status === 'ready';
}

function parseThreadTimestampMs(iso: string | undefined): number {
  if (!iso) return Number.NaN;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function compareThreadTimestamps(
  aIso: string | undefined,
  bIso: string | undefined,
): number {
  const aMs = parseThreadTimestampMs(aIso);
  const bMs = parseThreadTimestampMs(bIso);
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    return aMs - bMs;
  }
  return (aIso ?? '').localeCompare(bIso ?? '');
}

function isThreadNewerThan(
  a: Pick<UnifiedThreadProjection, 'createdAt' | 'updatedAt'>,
  b: Pick<UnifiedThreadProjection, 'createdAt' | 'updatedAt'>,
): boolean {
  const updatedCmp = compareThreadTimestamps(
    a.updatedAt || a.createdAt,
    b.updatedAt || b.createdAt,
  );
  if (updatedCmp !== 0) return updatedCmp > 0;
  return compareThreadTimestamps(a.createdAt, b.createdAt) > 0;
}

function buildSupersededFailureChecker(
  threads: readonly UnifiedThreadProjection[],
): (th: UnifiedThreadProjection) => boolean {
  const latestSucceededByTitle = new Map<string, UnifiedThreadProjection>();
  for (const th of threads) {
    if (th.archived || !isSettledSuccessStatus(th.status)) {
      continue;
    }
    const key = th.title.trim().toLowerCase();
    if (!key) continue;
    const prev = latestSucceededByTitle.get(key);
    if (!prev || isThreadNewerThan(th, prev)) {
      latestSucceededByTitle.set(key, th);
    }
  }
  return (th: UnifiedThreadProjection): boolean => {
    if (th.status !== 'failed' && th.status !== 'interrupted') return false;
    const key = th.title.trim().toLowerCase();
    if (!key) return false;
    const newerSuccess = latestSucceededByTitle.get(key);
    return Boolean(newerSuccess && isThreadNewerThan(newerSuccess, th));
  };
}

function collectAncestorsOfCurrentThreads(
  threads: readonly UnifiedThreadProjection[],
  isDirectlyCurrent: (th: UnifiedThreadProjection) => boolean,
): Set<string> {
  const byId = new Map(threads.map(th => [th.threadId, th]));
  const keep = new Set<string>();
  for (const th of threads) {
    if (!isDirectlyCurrent(th)) continue;
    let cursor = th.parentThreadId;
    const seen = new Set<string>([th.threadId]);
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const parent = byId.get(cursor);
      if (!parent || parent.archived) break;
      keep.add(parent.threadId);
      cursor = parent.parentThreadId;
    }
  }
  return keep;
}

export function isWorkerThreadActive(status: UnifiedThreadStatus): boolean {
  return (
    status === 'running' ||
    status === 'starting' ||
    status === 'queued' ||
    status === 'monitoring' ||
    status === 'waiting' ||
    status === 'awaiting_human' ||
    status === 'stalled'
  );
}

export function resolveWorkerBrand(
  vendorBrand: string,
  botId: string,
): SidebarWorkerBrand {
  const raw = `${vendorBrand} ${botId}`.toLowerCase();
  if (raw.includes('claude') || raw.includes('architect')) return 'claude-code';
  if (
    raw.includes('codex') ||
    raw.includes('openai') ||
    raw.includes('builder')
  )
    return 'codex';
  if (raw.includes('gemini') || raw.includes('google') || raw.includes('qa'))
    return 'gemini-cli';
  if (raw.includes('opencode')) return 'opencode';
  if (raw.includes('deepseek') || raw.includes('critic')) return 'deepseek';
  if (raw.includes('pi')) return 'pi';
  return 'master';
}

export function formatWorkerDuration(
  createdAt: string,
  updatedAt: string,
  isActive: boolean,
  nowMs: number,
): string {
  const start = Date.parse(createdAt);
  const end = isActive ? nowMs : Date.parse(updatedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
  const secs = Math.max(0, Math.round((end - start) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) {
    return `${mins}m ${String(remSecs).padStart(2, '0')}s`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

export function formatRelativeCompact(
  iso: string | undefined,
  language: StudioLang,
  nowMs: number,
): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.max(0, Math.floor((nowMs - ts) / 60_000));
  if (diffMin < 1) return t(language, '刚刚', 'now');
  if (diffMin < 60) return t(language, `${diffMin}分钟`, `${diffMin}m`);
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t(language, `${diffHr}小时`, `${diffHr}h`);
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return t(language, `${diffDay}天`, `${diffDay}d`);
  return t(
    language,
    `${Math.floor(diffDay / 30)}月`,
    `${Math.floor(diffDay / 30)}mo`,
  );
}

export function formatWorkerStatusTag(
  status: UnifiedThreadStatus,
  isStalled: boolean,
  language: StudioLang,
): string {
  if (isStalled || status === 'stalled')
    return t(language, '无响应', 'Stalled');
  if (status === 'awaiting_human') return t(language, '待拍板', 'Input');
  if (status === 'paused') return t(language, '已停止', 'Paused');
  if (status === 'failed' || status === 'interrupted')
    return t(language, '失败', 'Failed');
  if (status === 'running' || status === 'starting')
    return t(language, '运行中', 'Live');
  if (status === 'queued' || status === 'waiting' || status === 'monitoring')
    return t(language, '排队中', 'Queued');
  return '';
}

function cleanPathName(
  rawPath: string,
  fallback: string,
): {
  readonly key: string;
  readonly folderName: string;
  readonly folderPath: string;
} {
  const cleanPath = rawPath.trim().replace(/[\\/]+$/, '');
  if (!cleanPath) {
    return {key: '__orchestration__', folderName: fallback, folderPath: ''};
  }
  const parts = cleanPath.split(/[\\/]/).filter(Boolean);
  const folderName = parts[parts.length - 1] || fallback;
  const windowsPath = /^(?:[a-z]:[\\/]|\\\\)/i.test(cleanPath);
  return {
    key: windowsPath ? cleanPath.replace(/\\/g, '/').toLowerCase() : cleanPath,
    folderName,
    folderPath: cleanPath,
  };
}

function parseForkTitle(s: MasterSession): {
  readonly baseTitle: string;
  readonly forkBadge: string | null;
} {
  if (!s.forkParentSessionId) {
    return {baseTitle: s.title, forkBadge: null};
  }
  const forkMatch = s.title.match(/\s*(\(fork(?: \d+)?\)|（分叉）)$/i);
  const forkBadge =
    forkMatch?.[1] && /^\(fork(?: \d+)?\)$/i.test(forkMatch[1])
      ? forkMatch[1]
      : '(fork)';
  const baseTitle = s.title.replace(/(?: \(fork(?: \d+)?\)|（分叉）)$/i, '');
  return {baseTitle, forkBadge};
}

function swarmToUnified(
  th: SwarmThreadRecord,
  sessionId: string,
): UnifiedThreadProjection {
  const mappedStatus: UnifiedThreadStatus =
    th.status === 'running'
      ? 'running'
      : th.status === 'awaiting_human'
        ? 'awaiting_human'
        : th.status === 'failed'
          ? 'failed'
          : th.status === 'queued'
            ? 'queued'
            : 'done';
  return {
    threadId: th.threadId,
    source: 'swarm',
    threadKind: 'engineering',
    sessionId,
    sourceSessionId: sessionId,
    sourcePostId: th.sourcePostId ?? th.rootPostId,
    rootPostId: th.rootPostId,
    repoId: '',
    repoLabel: '',
    botId: th.activeAgentId,
    botName: th.activeAgentId,
    vendorBrand: th.activeAgentId,
    modelLabel: '',
    title: th.title,
    goal: th.summary,
    mode: th.phaseId,
    priority: 'medium',
    status: mappedStatus,
    activeTool: null,
    activeOperation: null,
    lastSummary: th.summary,
    error: null,
    branch: null,
    worktreePath: null,
    terminalId: null,
    parentThreadId: null,
    colorToken: th.colorToken,
    eventCount: 0,
    unread: false,
    isStalled: false,
    heartbeatAt: th.updatedAt,
    updatedAt: th.updatedAt,
    createdAt: th.createdAt,
  };
}

export function buildSidebarProjectTree(
  input: BuildSidebarProjectTreeInput,
): SidebarProjectTreeResult {
  const nowMs = input.nowMs ?? Date.now();
  const normalizedQuery = input.searchQuery.trim().toLowerCase();

  // 1. Partition workspace sessions vs non-workspace (demo/benchmark) sessions first
  // so isolated demo/exercise swarm threads NEVER leak into the real Projects tree.
  const inboxSession =
    input.sessions.find(s => s.id === BOT_INBOX_SESSION_ID) ?? null;
  const excludedNonWorkspaceIds = new Set(
    input.sessions
      .filter(
        s => s.id !== BOT_INBOX_SESSION_ID && s.sessionKind !== 'workspace',
      )
      .map(s => s.id),
  );
  const workspaceSessions = input.sessions.filter(s => {
    if (s.id === BOT_INBOX_SESSION_ID) return false;
    if (s.sessionKind !== 'workspace') return false;
    if (input.catchupOnly && s.stage !== 'spec' && s.stage !== 'review') {
      return false;
    }
    return true;
  });
  const workspaceSessionIdSet = new Set(workspaceSessions.map(s => s.id));

  // 2. Merge and deduplicate all real live/overview/swarm worker threads by threadId.
  const threadById = new Map<string, UnifiedThreadProjection>();
  const isExcludedDemoThread = (th: UnifiedThreadProjection): boolean => {
    if (
      excludedNonWorkspaceIds.has(th.sessionId) ||
      (Boolean(th.sourceSessionId) &&
        excludedNonWorkspaceIds.has(th.sourceSessionId!))
    ) {
      return true;
    }
    if (
      /^sdlc-v4-demo-/i.test(th.repoLabel) ||
      /sdlc-v4-demo-/i.test(th.worktreePath ?? '')
    ) {
      return true;
    }
    if (
      th.source === 'swarm' &&
      th.sessionId !== BOT_INBOX_SESSION_ID &&
      !workspaceSessionIdSet.has(th.sessionId)
    ) {
      return true;
    }
    return false;
  };

  for (const item of input.superagentOverview?.threads ?? []) {
    if (!isExcludedDemoThread(item)) {
      threadById.set(item.threadId, item);
    }
  }
  for (const item of input.liveThreads) {
    if (!isExcludedDemoThread(item)) {
      threadById.set(item.threadId, item);
    }
  }
  for (const sw of input.swarmThreads ?? []) {
    const belongsToRealSession =
      sw.sessionId === BOT_INBOX_SESSION_ID ||
      workspaceSessionIdSet.has(sw.sessionId);
    if (belongsToRealSession && !threadById.has(sw.threadId)) {
      threadById.set(sw.threadId, swarmToUnified(sw, sw.sessionId));
    }
  }
  const allMergedThreads = [...threadById.values()];

  const matchesThreadQuery = (th: UnifiedThreadProjection): boolean => {
    if (!normalizedQuery) return true;
    return (
      th.title.toLowerCase().includes(normalizedQuery) ||
      th.botName.toLowerCase().includes(normalizedQuery) ||
      th.botId.toLowerCase().includes(normalizedQuery) ||
      th.repoLabel.toLowerCase().includes(normalizedQuery) ||
      (th.branch ?? '').toLowerCase().includes(normalizedQuery) ||
      th.lastSummary.toLowerCase().includes(normalizedQuery)
    );
  };

  const filteredThreads = allMergedThreads.filter(matchesThreadQuery);

  // Build repoId -> projectKey lookup from real workspace sessions so inbox/cross-repo
  // orchestration sessions attach right inside their owning repository project!
  const repoIdToProjectKey = new Map<string, string>();
  const folderNameToProjectKey = new Map<string, string | null>();
  const projectBuckets = new Map<
    string,
    {
      readonly key: string;
      readonly folderName: string;
      readonly folderPath: string;
      readonly repoIds: Set<string>;
      readonly isCrossRepoBucket: boolean;
      readonly sessions: MasterSession[];
    }
  >();

  const defaultBucketLabel = t(input.language, '编排工作区', 'Orchestration');

  const ensureBucket = (
    rawPath: string,
    fallbackName: string,
    isCrossRepoBucket = false,
    projectName?: string,
  ) => {
    const info = cleanPathName(rawPath, fallbackName);
    let bucket = projectBuckets.get(info.key);
    if (!bucket) {
      bucket = {
        key: info.key,
        folderName: projectName || info.folderName,
        folderPath: info.folderPath,
        repoIds: new Set<string>(),
        isCrossRepoBucket,
        sessions: [],
      };
      projectBuckets.set(info.key, bucket);
    }
    return bucket;
  };

  for (const s of workspaceSessions) {
    const bucket = ensureBucket(
      s.workspacePath ?? '',
      t(input.language, '默认项目', 'Workspace'),
      false,
      s.projectName,
    );
    bucket.sessions.push(s);
    if (s.repoId) {
      bucket.repoIds.add(s.repoId);
      repoIdToProjectKey.set(s.repoId, bucket.key);
    }
    const name = bucket.folderName.toLowerCase();
    if (!folderNameToProjectKey.has(name))
      folderNameToProjectKey.set(name, bucket.key);
    else if (folderNameToProjectKey.get(name) !== bucket.key)
      folderNameToProjectKey.set(name, null);
  }

  const visibleThreads = filteredThreads;
  const sessionIdToProjectKey = new Map<string, string>();
  for (const [key, bucket] of projectBuckets.entries()) {
    for (const s of bucket.sessions) {
      sessionIdToProjectKey.set(s.id, key);
    }
  }
  const workersBySessionId = new Map<string, UnifiedThreadProjection[]>();
  const directWorkersByProject = new Map<string, UnifiedThreadProjection[]>();
  const inboxByProject = new Map<string, UnifiedThreadProjection[]>();
  for (const th of visibleThreads) {
    const dispatchedFromMainBot =
      th.sessionId !== BOT_INBOX_SESSION_ID &&
      th.sourceSessionId !== BOT_INBOX_SESSION_ID &&
      Boolean(th.sourceSessionId) &&
      th.sourceSessionId !== th.sessionId;
    if (dispatchedFromMainBot) {
      const projectKey =
        (th.repoId ? repoIdToProjectKey.get(th.repoId) : undefined) ??
        sessionIdToProjectKey.get(th.sessionId) ??
        folderNameToProjectKey.get(th.repoLabel.toLowerCase()) ??
        undefined;
      if (projectKey && projectBuckets.has(projectKey)) {
        const list = directWorkersByProject.get(projectKey) ?? [];
        list.push(th);
        directWorkersByProject.set(projectKey, list);
        continue;
      }
    }
    const sessionId = workspaceSessionIdSet.has(th.sessionId)
      ? th.sessionId
      : workspaceSessionIdSet.has(th.sourceSessionId)
        ? th.sourceSessionId
        : null;
    if (sessionId) {
      const siblings = workersBySessionId.get(sessionId) ?? [];
      siblings.push(th);
      workersBySessionId.set(sessionId, siblings);
      continue;
    }
    const projectKey = th.repoId
      ? repoIdToProjectKey.get(th.repoId)
      : folderNameToProjectKey.get(th.repoLabel.toLowerCase());
    const bucket =
      (projectKey && projectBuckets.get(projectKey)) ||
      ensureBucket('', defaultBucketLabel, true);
    const siblings = inboxByProject.get(bucket.key) ?? [];
    if (!siblings.length) {
      bucket.sessions.push(
        inboxSession ?? {
          id: BOT_INBOX_SESSION_ID,
          title: t(input.language, 'Bot 编排任务', 'Bot orchestration'),
          mode: 'team',
          executionMode: 'local',
          workspacePath: bucket.folderPath,
          sessionKind: 'workspace',
          hubId: '',
          repoId: th.repoId,
          stage: 'executing',
          term: 1,
          crPassed: false,
          activePlanId: null,
          createdAt: th.createdAt,
          updatedAt: th.updatedAt,
        },
      );
    }
    siblings.push(th);
    inboxByProject.set(bucket.key, siblings);
  }

  const buildWorkerTree = (
    threads: readonly UnifiedThreadProjection[],
  ): readonly SidebarWorkerNode[] => {
    const idSet = new Set(threads.map(th => th.threadId));
    const byParent = new Map<string, UnifiedThreadProjection[]>();
    for (const th of threads) {
      const parentKey =
        th.parentThreadId &&
        th.parentThreadId !== th.threadId &&
        idSet.has(th.parentThreadId)
          ? th.parentThreadId
          : '';
      const arr = byParent.get(parentKey) ?? [];
      arr.push(th);
      byParent.set(parentKey, arr);
    }

    const sortWorkers = (list: UnifiedThreadProjection[]) =>
      list.slice().sort((a, b) => {
        const aActive = isWorkerThreadActive(a.status) ? 0 : 1;
        const bActive = isWorkerThreadActive(b.status) ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        const aPaused = a.status === 'paused' || a.status === 'failed' ? 0 : 1;
        const bPaused = b.status === 'paused' || b.status === 'failed' ? 0 : 1;
        if (aPaused !== bPaused) return aPaused - bPaused;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      });

    const buildNode = (
      th: UnifiedThreadProjection,
      seen: ReadonlySet<string>,
    ): SidebarWorkerNode => {
      const nextSeen = new Set(seen);
      nextSeen.add(th.threadId);
      const isActive = isWorkerThreadActive(th.status);
      const isSpinning = th.status === 'running' || th.status === 'starting';
      const isNeedsAttention =
        th.status === 'awaiting_human' ||
        th.status === 'stalled' ||
        th.isStalled;
      const children = sortWorkers(
        (byParent.get(th.threadId) ?? []).filter(
          c => !nextSeen.has(c.threadId),
        ),
      ).map(c => buildNode(c, nextSeen));
      return {
        thread: th,
        brand: resolveWorkerBrand(th.vendorBrand, th.botId),
        dotTone: resolveSidebarDotTone(th.status, th.isStalled),
        isActive,
        isSpinning,
        isNeedsAttention,
        durationLabel: formatWorkerDuration(
          th.createdAt,
          th.updatedAt,
          isActive,
          nowMs,
        ),
        relativeTimeLabel: formatRelativeCompact(
          th.updatedAt ?? th.createdAt,
          input.language,
          nowMs,
        ),
        statusTag: formatWorkerStatusTag(
          th.status,
          th.isStalled,
          input.language,
        ),
        branchLabel: th.branch ? th.branch.trim() : null,
        children,
      };
    };

    return sortWorkers(byParent.get('') ?? []).map(th =>
      buildNode(th, new Set()),
    );
  };

  const countWorkerSubtree = (
    nodes: readonly SidebarWorkerNode[],
  ): {total: number; active: number; attention: number} => {
    let total = 0;
    let active = 0;
    let attention = 0;
    for (const node of nodes) {
      total += 1;
      if (node.isActive) active += 1;
      if (node.isNeedsAttention) attention += 1;
      const sub = countWorkerSubtree(node.children);
      total += sub.total;
      active += sub.active;
      attention += sub.attention;
    }
    return {total, active, attention};
  };

  const wfSummaryById = new Map(
    (input.superagentOverview?.workflows ?? []).map(wf => [wf.sessionId, wf]),
  );

  // 4. Build Level-1 Projects -> Level-2 Sessions/Forks -> Level-3 Worker Trees.
  const projects: SidebarProjectGroup[] = [];
  for (const bucket of projectBuckets.values()) {
    const memberIds = new Set(bucket.sessions.map(s => s.id));
    const byForkParent = new Map<string, MasterSession[]>();
    for (const s of bucket.sessions) {
      const parentKey =
        s.forkParentSessionId &&
        s.forkParentSessionId !== s.id &&
        memberIds.has(s.forkParentSessionId)
          ? s.forkParentSessionId
          : '';
      const arr = byForkParent.get(parentKey) ?? [];
      arr.push(s);
      byForkParent.set(parentKey, arr);
    }

    const buildSessionNode = (
      s: MasterSession,
      seen: ReadonlySet<string>,
    ): SidebarSessionNode | null => {
      const nextSeen = new Set(seen);
      nextSeen.add(s.id);

      const workers =
        (s.id === BOT_INBOX_SESSION_ID
          ? inboxByProject.get(bucket.key)
          : workersBySessionId.get(s.id)) ?? [];
      const isSupersededFailure = buildSupersededFailureChecker(workers);
      const isDirectlyCurrent = (th: UnifiedThreadProjection): boolean => {
        if (normalizedQuery) return true;
        if (th.archived || isSupersededFailure(th)) return false;
        if (
          isSettledSuccessStatus(th.status) &&
          th.threadId !== input.activeLiveThreadId
        ) {
          return false;
        }
        return true;
      };
      const ancestorKeepIds = collectAncestorsOfCurrentThreads(
        workers,
        isDirectlyCurrent,
      );
      const isCurrent = (th: UnifiedThreadProjection) =>
        isDirectlyCurrent(th) || ancestorKeepIds.has(th.threadId);
      const workerNodes = buildWorkerTree(workers.filter(isCurrent));
      const historyNodes = buildWorkerTree(
        workers.filter(th => !isCurrent(th)),
      );
      const forkChildren = (byForkParent.get(s.id) ?? [])
        .filter(child => !nextSeen.has(child.id))
        .map(child => buildSessionNode(child, nextSeen))
        .filter((node): node is SidebarSessionNode => node !== null);

      const matchesSelf =
        !normalizedQuery ||
        s.title.toLowerCase().includes(normalizedQuery) ||
        (s.workspacePath ?? '').toLowerCase().includes(normalizedQuery) ||
        bucket.folderName.toLowerCase().includes(normalizedQuery);

      if (
        normalizedQuery &&
        !matchesSelf &&
        workerNodes.length === 0 &&
        forkChildren.length === 0
      ) {
        return null;
      }

      const ownCounts = countWorkerSubtree(workerNodes);
      const forkTotal = forkChildren.reduce(
        (acc, c) => acc + c.totalWorkerCount,
        0,
      );
      const forkActive = forkChildren.reduce(
        (acc, c) => acc + c.activeWorkerCount,
        0,
      );
      const forkAttention = forkChildren.reduce(
        (acc, c) => acc + c.attentionWorkerCount,
        0,
      );
      const summary = wfSummaryById.get(s.id);
      const {baseTitle, forkBadge} = parseForkTitle(s);

      return {
        rowKey:
          s.id === BOT_INBOX_SESSION_ID
            ? JSON.stringify([bucket.key, s.id])
            : s.id,
        session: s,
        isOrchestrationInbox: s.id === BOT_INBOX_SESSION_ID,
        baseTitle,
        forkBadge,
        needsYouCount: summary?.needsYouCount ?? 0,
        relativeTimeLabel: formatRelativeCompact(
          s.updatedAt ?? s.createdAt,
          input.language,
          nowMs,
        ),
        workerNodes,
        historyNodes,
        forkChildren,
        totalWorkerCount: ownCounts.total + forkTotal,
        activeWorkerCount: ownCounts.active + forkActive,
        attentionWorkerCount: ownCounts.attention + forkAttention,
      };
    };

    const rootSessions = (byForkParent.get('') ?? [])
      .map(s => buildSessionNode(s, new Set()))
      .filter((n): n is SidebarSessionNode => n !== null)
      .sort((a, b) => {
        // Sessions with active workers first, then most recently updated.
        if (a.activeWorkerCount !== b.activeWorkerCount) {
          return b.activeWorkerCount - a.activeWorkerCount;
        }
        return (
          Date.parse(b.session.updatedAt ?? b.session.createdAt) -
          Date.parse(a.session.updatedAt ?? a.session.createdAt)
        );
      });

    const projectDirectCandidates =
      directWorkersByProject.get(bucket.key) ?? [];
    const isDirectSupersededFailure = buildSupersededFailureChecker(
      projectDirectCandidates,
    );
    const isDirectWorkerCurrent = (th: UnifiedThreadProjection): boolean => {
      if (normalizedQuery) return true;
      if (th.archived || isDirectSupersededFailure(th)) return false;
      if (
        isSettledSuccessStatus(th.status) &&
        th.threadId !== input.activeLiveThreadId
      ) {
        return false;
      }
      return true;
    };
    const directAncestorKeepIds = collectAncestorsOfCurrentThreads(
      projectDirectCandidates,
      isDirectWorkerCurrent,
    );
    const rawDirectWorkers = projectDirectCandidates.filter(
      th => isDirectWorkerCurrent(th) || directAncestorKeepIds.has(th.threadId),
    );
    const directWorkers = buildWorkerTree(rawDirectWorkers);
    const directCounts = countWorkerSubtree(directWorkers);

    if (rootSessions.length === 0 && directWorkers.length === 0) continue;

    const countSessions = (nodes: readonly SidebarSessionNode[]): number =>
      nodes.reduce((acc, n) => acc + 1 + countSessions(n.forkChildren), 0);

    const hasActiveWorkerInSubtree = (
      nodes: readonly SidebarWorkerNode[],
    ): boolean =>
      nodes.some(
        w =>
          w.thread.threadId === input.activeLiveThreadId ||
          hasActiveWorkerInSubtree(w.children),
      );

    const hasActiveSession = (nodes: readonly SidebarSessionNode[]): boolean =>
      hasActiveWorkerInSubtree(directWorkers) ||
      nodes.some(
        n =>
          (n.session.id !== BOT_INBOX_SESSION_ID &&
            n.session.id === input.activeSessionId) ||
          hasActiveSession(n.forkChildren) ||
          hasActiveWorkerInSubtree(n.workerNodes),
      );

    const totalWorkerCount =
      directCounts.total +
      rootSessions.reduce((acc, n) => acc + n.totalWorkerCount, 0);
    const activeWorkerCount =
      directCounts.active +
      rootSessions.reduce((acc, n) => acc + n.activeWorkerCount, 0);
    const attentionCount =
      directCounts.attention +
      rootSessions.reduce(
        (acc, n) => acc + n.needsYouCount + n.attentionWorkerCount,
        0,
      );

    const botPresenceMap = new Map<
      string,
      {
        brand: SidebarWorkerBrand;
        botId?: string;
        label: string;
        isWorking: boolean;
      }
    >();
    const collectWorkerBots = (workers: readonly SidebarWorkerNode[]): void => {
      for (const w of workers) {
        const key = w.thread.botId || w.brand;
        const existing = botPresenceMap.get(key);
        const working = w.isSpinning || w.isActive;
        const label = w.thread.botName || w.thread.modelLabel || w.brand;
        if (!existing) {
          botPresenceMap.set(key, {
            brand: w.brand,
            botId: w.thread.botId || undefined,
            label,
            isWorking: working,
          });
        } else if (working && !existing.isWorking) {
          botPresenceMap.set(key, {...existing, isWorking: true});
        }
        if (w.children.length > 0) collectWorkerBots(w.children);
      }
    };
    const collectSessionBots = (nodes: readonly SidebarSessionNode[]): void => {
      for (const n of nodes) {
        collectWorkerBots(n.workerNodes);
        if (n.forkChildren.length > 0) collectSessionBots(n.forkChildren);
      }
    };
    collectWorkerBots(directWorkers);
    collectSessionBots(rootSessions);
    if (botPresenceMap.size === 0) {
      botPresenceMap.set('chief-supervisor', {
        brand: 'master',
        botId: 'chief-supervisor',
        label: '管家',
        isWorking: activeWorkerCount > 0,
      });
    }
    const bots: SidebarProjectBotPresence[] = [...botPresenceMap.values()]
      .map(info => ({
        brand: info.brand,
        botId: info.botId,
        label: info.label,
        isWorking: info.isWorking,
      }))
      .sort((a, b) => Number(b.isWorking) - Number(a.isWorking));

    projects.push({
      key: bucket.key,
      folderName: bucket.folderName,
      folderPath: bucket.folderPath,
      repoIds: [...bucket.repoIds],
      isActiveProject: hasActiveSession(rootSessions),
      isCrossRepoBucket: bucket.isCrossRepoBucket,
      directWorkers,
      sessions: rootSessions,
      totalSessionCount: countSessions(rootSessions),
      totalWorkerCount,
      activeWorkerCount,
      attentionCount,
      bots,
    });
  }

  // Sort Projects: active worker projects first, then most worker/session richness,
  // keeping cross-repo fallback last unless it is the only active one.
  const latestProjectUpdatedMs = (p: SidebarProjectGroup): number => {
    let best = 0;
    for (const w of p.directWorkers) {
      const wMs = Date.parse(w.thread.updatedAt);
      if (Number.isFinite(wMs) && wMs > best) best = wMs;
    }
    for (const s of p.sessions) {
      const sMs = Date.parse(s.session.updatedAt);
      if (Number.isFinite(sMs) && sMs > best) best = sMs;
      for (const w of s.workerNodes) {
        const wMs = Date.parse(w.thread.updatedAt);
        if (Number.isFinite(wMs) && wMs > best) best = wMs;
      }
    }
    return best;
  };
  projects.sort((a, b) => {
    if (a.activeWorkerCount !== b.activeWorkerCount) {
      return b.activeWorkerCount - a.activeWorkerCount;
    }
    if (a.isCrossRepoBucket !== b.isCrossRepoBucket) {
      return a.isCrossRepoBucket ? 1 : -1;
    }
    const aMs = latestProjectUpdatedMs(a);
    const bMs = latestProjectUpdatedMs(b);
    if (aMs !== bMs) {
      return bMs - aMs;
    }
    return a.folderName.localeCompare(b.folderName);
  });

  const totalThreadCount = projects.reduce(
    (acc, p) => acc + p.totalSessionCount + p.totalWorkerCount,
    0,
  );
  const activeWorkerCount = projects.reduce(
    (acc, p) => acc + p.activeWorkerCount,
    0,
  );

  return {
    projects,
    totalThreadCount,
    activeWorkerCount,
    allMergedThreads,
  };
}
