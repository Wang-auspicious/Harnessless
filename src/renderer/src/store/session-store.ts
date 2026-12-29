import {useSyncExternalStore} from 'react';
import {
  parseBotHomeRoomId,
  parseBotRoomSessionId,
} from '../../../shared/bot-group.ts';
import type {
  SessionJournalEntry,
  SessionTurnSnapshot,
} from '../../../shared/session-journal-types.ts';
import type {SessionPlanView} from '../../../shared/session-plan-types.ts';
import type {
  ChatReasoningEffort,
  ConversationRunOptions,
} from '../../../shared/v4-types.ts';
import {invalidResponse, v4Api, V4ApiError} from '../api/v4-client.ts';
import type {
  UnifiedThreadEventItem,
  UnifiedThreadProjection,
  V4SseEnvelope,
} from '../api/v4-types.ts';
import {
  applySupersededAttempt,
  createOptimisticRetryState,
  isActiveTurnState,
  isTerminalTurnState,
  shouldAcceptJournalEntry,
  shouldAcceptTurnStateUpdate,
  upsertSessionJournalEntry,
} from '../components/session/session-timeline-projection.ts';

export interface SessionChannelAlias {
  readonly id: string;
  readonly slug: string;
}

export interface SessionChannelState {
  readonly sessionId: string;
  readonly channelId: string;
  readonly entries: readonly SessionJournalEntry[];
  readonly activeTurn: SessionTurnSnapshot | null;
  readonly latestTurn: SessionTurnSnapshot | null;
  readonly supersededByTurn: ReadonlyMap<string, number>;
  readonly plan: SessionPlanView | null;
}

export interface SessionStoreSnapshot {
  readonly channels: Readonly<Record<string, SessionChannelState>>;
  readonly activeTurnsBySession: Readonly<Record<string, SessionTurnSnapshot>>;
  readonly liveThreads: readonly UnifiedThreadProjection[];
  readonly focusedThreadId: string | null;
  readonly focusedThreadEvents: readonly UnifiedThreadEventItem[];
  readonly liveBotActivity: Readonly<Record<string, string>>;
}

export const EMPTY_SUPERSEDED_MAP: ReadonlyMap<string, number> = new Map();

export function createEmptyChannelState(
  sessionId: string,
  channelId: string,
): SessionChannelState {
  return {
    sessionId,
    channelId,
    entries: [],
    activeTurn: null,
    latestTurn: null,
    supersededByTurn: EMPTY_SUPERSEDED_MAP,
    plan: null,
  };
}

export function normalizeStoreChannelId(
  sessionId: string,
  rawChannelId: string | undefined | null,
  aliasesBySession: ReadonlyMap<string, readonly SessionChannelAlias[]>,
): string {
  const trimmed = (rawChannelId ?? '').trim();
  const channels = aliasesBySession.get(sessionId);
  if (!channels || channels.length === 0) {
    return trimmed || 'main';
  }
  if (!trimmed || trimmed === 'main') {
    return channels[0]!.id;
  }
  const matched = channels.find(c => c.id === trimmed || c.slug === trimmed);
  return matched ? matched.id : trimmed;
}

export function sessionChannelKey(
  sessionId: string,
  channelId: string,
): string {
  return `${sessionId}::${channelId || 'main'}`;
}

function threadSortRank(status: UnifiedThreadProjection['status']): number {
  switch (status) {
    case 'awaiting_human':
    case 'waiting':
      return 0;
    case 'stalled':
      return 1;
    case 'failed':
      return 2;
    case 'running':
    case 'starting':
    case 'monitoring':
      return 3;
    case 'queued':
    case 'paused':
      return 4;
    default:
      return 5;
  }
}

function sanitizeBotActivity(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (/-EncodedCommand\b/i.test(clean)) return '初始化中…';
  return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean;
}

function computeActiveTurnsBySession(
  channels: Readonly<Record<string, SessionChannelState>>,
): Readonly<Record<string, SessionTurnSnapshot>> {
  const out: Record<string, SessionTurnSnapshot> = {};
  for (const slice of Object.values(channels)) {
    const turn = slice.activeTurn;
    if (!turn || !isActiveTurnState(turn.state)) continue;
    const prev = out[slice.sessionId];
    if (!prev || turn.updatedAt >= prev.updatedAt) {
      out[slice.sessionId] = turn;
    }
  }
  return out;
}

export function applySessionStoreEvent(
  state: SessionStoreSnapshot,
  ev: V4SseEnvelope,
  aliasesBySession: ReadonlyMap<string, readonly SessionChannelAlias[]>,
): SessionStoreSnapshot {
  if (ev.type === 'session.plan.updated' && ev.plan) {
    const nextPlan = ev.plan;
    if (ev.sessionId && ev.sessionId !== nextPlan.sessionId) return state;
    const channelId = normalizeStoreChannelId(
      nextPlan.sessionId,
      nextPlan.channelId || ev.channelId,
      aliasesBySession,
    );
    const key = sessionChannelKey(nextPlan.sessionId, channelId);
    const prev =
      state.channels[key] ??
      createEmptyChannelState(nextPlan.sessionId, channelId);
    if (
      prev.plan &&
      prev.plan.sessionId === nextPlan.sessionId &&
      prev.plan.channelId === nextPlan.channelId &&
      nextPlan.revision < prev.plan.revision
    ) {
      return state;
    }
    return {
      ...state,
      channels: {
        ...state.channels,
        [key]: {...prev, plan: nextPlan},
      },
    };
  }

  if (ev.type === 'session.turn.state' && ev.turn) {
    const nextTurn = ev.turn;
    const channelId = normalizeStoreChannelId(
      nextTurn.sessionId,
      nextTurn.channelId,
      aliasesBySession,
    );
    const key = sessionChannelKey(nextTurn.sessionId, channelId);
    const prev =
      state.channels[key] ??
      createEmptyChannelState(nextTurn.sessionId, channelId);

    const acceptLatest = shouldAcceptTurnStateUpdate(prev.latestTurn, nextTurn);
    if (!acceptLatest && prev.latestTurn?.turnId === nextTurn.turnId)
      return state;
    const acceptActive = shouldAcceptTurnStateUpdate(prev.activeTurn, nextTurn);

    let nextLiveBotActivity = state.liveBotActivity;
    const roomGroupId = parseBotRoomSessionId(nextTurn.sessionId);
    const homeBotId = parseBotHomeRoomId(roomGroupId)?.botId ?? null;
    if (homeBotId) {
      const botId = homeBotId;
      if (isActiveTurnState(nextTurn.state)) {
        const label = nextTurn.activeToolName
          ? sanitizeBotActivity(nextTurn.activeToolName)
          : '处理中…';
        if (state.liveBotActivity[botId] !== label) {
          nextLiveBotActivity = {...state.liveBotActivity, [botId]: label};
        }
      } else if (botId in state.liveBotActivity) {
        const copy = {...state.liveBotActivity};
        delete copy[botId];
        nextLiveBotActivity = copy;
      }
    }

    if (
      !acceptActive &&
      !acceptLatest &&
      nextLiveBotActivity === state.liveBotActivity
    ) {
      return state;
    }

    const nextActiveTurn = acceptActive
      ? isActiveTurnState(nextTurn.state)
        ? nextTurn
        : null
      : prev.activeTurn;
    const nextLatestTurn = acceptLatest ? nextTurn : prev.latestTurn;
    const nextChannels = {
      ...state.channels,
      [key]: {
        ...prev,
        activeTurn: nextActiveTurn,
        latestTurn: nextLatestTurn,
      },
    };

    return {
      ...state,
      channels: nextChannels,
      activeTurnsBySession: computeActiveTurnsBySession(nextChannels),
      liveBotActivity: nextLiveBotActivity,
    };
  }

  if (
    ev.type === 'session.journal.superseded' &&
    ev.sessionId &&
    ev.turnId &&
    typeof ev.supersededAttemptId === 'number' &&
    typeof ev.nextAttemptId === 'number'
  ) {
    const channelId = normalizeStoreChannelId(
      ev.sessionId,
      ev.channelId,
      aliasesBySession,
    );
    const key = sessionChannelKey(ev.sessionId, channelId);
    const prev =
      state.channels[key] ?? createEmptyChannelState(ev.sessionId, channelId);
    const supersededEvent = {
      sessionId: ev.sessionId,
      channelId,
      turnId: ev.turnId,
      supersededAttemptId: ev.supersededAttemptId,
      nextAttemptId: ev.nextAttemptId,
    };
    const nextSuperseded = new Map(prev.supersededByTurn);
    const cur = nextSuperseded.get(ev.turnId) ?? 0;
    if (ev.supersededAttemptId > cur) {
      nextSuperseded.set(ev.turnId, ev.supersededAttemptId);
    }
    const nextEntries = applySupersededAttempt(prev.entries, supersededEvent);
    return {
      ...state,
      channels: {
        ...state.channels,
        [key]: {
          ...prev,
          supersededByTurn: nextSuperseded,
          entries: nextEntries,
        },
      },
    };
  }

  if (ev.type === 'session.journal.entry' && ev.entry) {
    const entry = ev.entry;
    const channelId = normalizeStoreChannelId(
      entry.sessionId,
      entry.channelId,
      aliasesBySession,
    );
    const key = sessionChannelKey(entry.sessionId, channelId);
    const prev =
      state.channels[key] ??
      createEmptyChannelState(entry.sessionId, channelId);
    if (
      !shouldAcceptJournalEntry(
        prev.activeTurn ?? prev.latestTurn,
        entry,
        prev.supersededByTurn,
      )
    ) {
      return state;
    }
    const nextEntries = upsertSessionJournalEntry(prev.entries, entry);
    if (nextEntries === prev.entries) return state;
    return {
      ...state,
      channels: {
        ...state.channels,
        [key]: {
          ...prev,
          entries: nextEntries,
        },
      },
    };
  }

  if (ev.type === 'v4.thread.removed' && ev.threadId) {
    const focused = state.focusedThreadId === ev.threadId;
    return {
      ...state,
      liveThreads: state.liveThreads.filter(t => t.threadId !== ev.threadId),
      ...(focused ? {focusedThreadId: null, focusedThreadEvents: []} : {}),
    };
  }
  if (ev.type === 'v4.thread.updated' && ev.thread) {
    const updated = ev.thread;
    const next = state.liveThreads.slice();
    const idx = next.findIndex(item => item.threadId === updated.threadId);
    if (idx >= 0) next[idx] = updated;
    else next.unshift(updated);
    next.sort(
      (a, b) =>
        threadSortRank(a.status) - threadSortRank(b.status) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
    return {
      ...state,
      liveThreads: next,
    };
  }

  if (ev.type === 'v4.thread.event' && ev.event && 'threadId' in ev.event) {
    const threadEv = ev.event;
    if (state.focusedThreadId !== threadEv.threadId) return state;
    const index = state.focusedThreadEvents.findIndex(
      item =>
        item.threadId === threadEv.threadId &&
        String(item.id) === String(threadEv.id),
    );
    if (index < 0) {
      return {
        ...state,
        focusedThreadEvents: [...state.focusedThreadEvents, threadEv],
      };
    }
    if (
      ![
        'plan-updated',
        'tool-call',
        'assistant-message',
        'native-prompt',
      ].includes(threadEv.kind) ||
      state.focusedThreadEvents[index]!.createdAt > threadEv.createdAt
    ) {
      return state;
    }
    return {
      ...state,
      focusedThreadEvents: state.focusedThreadEvents.map((item, i) =>
        i === index ? threadEv : item,
      ),
    };
  }

  const data = ev as unknown as Record<string, unknown>;
  if (ev.type === 'v4.bot_group.turn_stream') {
    const botId = typeof data['botId'] === 'string' ? data['botId'] : '';
    const rawActivity =
      typeof data['liveCommand'] === 'string' && data['liveCommand'].trim()
        ? data['liveCommand'].trim()
        : typeof data['activity'] === 'string'
          ? data['activity']
          : '';
    if (!botId || !rawActivity) return state;
    const clean = sanitizeBotActivity(rawActivity);
    if (!clean || state.liveBotActivity[botId] === clean) return state;
    return {
      ...state,
      liveBotActivity: {...state.liveBotActivity, [botId]: clean},
    };
  }

  if (ev.type === 'v4.bot_group.stopped') {
    const groupId = typeof data['groupId'] === 'string' ? data['groupId'] : '';
    const stoppedBotIds: string[] = [];
    if (typeof data['botId'] === 'string' && data['botId']) {
      stoppedBotIds.push(data['botId']);
    }
    if (Array.isArray(data['botIds'])) {
      for (const id of data['botIds']) {
        if (typeof id === 'string' && id) stoppedBotIds.push(id);
      }
    }
    const stoppedHomeBotId = parseBotHomeRoomId(groupId)?.botId;
    if (stoppedHomeBotId) {
      stoppedBotIds.push(stoppedHomeBotId);
    }
    if (stoppedBotIds.length === 0) return state;
    let changed = false;
    const next = {...state.liveBotActivity};
    for (const botId of stoppedBotIds) {
      if (botId in next) {
        delete next[botId];
        changed = true;
      }
    }
    return changed ? {...state, liveBotActivity: next} : state;
  }

  if (ev.type === 'v4.bot_group.message') {
    const msg = data['message'] as
      | {
          readonly turns?: readonly {
            readonly botId?: string;
            readonly status?: string;
          }[];
        }
      | undefined;
    if (!msg?.turns?.length) return state;
    let changed = false;
    const next = {...state.liveBotActivity};
    for (const turn of msg.turns) {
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
    return changed ? {...state, liveBotActivity: next} : state;
  }

  return state;
}

export interface RetryChannelTurnInput {
  readonly sessionId: string;
  readonly channelId: string;
  readonly turnId: string;
  readonly noticePostId: string;
  readonly sourcePostId?: string;
  readonly failedAttemptId?: number;
  readonly modelLabel?: string | null;
  readonly composerRun?: ConversationRunOptions;
  readonly thinkingLevel?: ChatReasoningEffort;
}

export interface ResolveChannelDecisionInput {
  readonly rationale?: string;
  readonly sessionId: string;
  readonly entryId: string;
  readonly optionId?: string;
  readonly label: string;
  readonly composerRun?: ConversationRunOptions;
  readonly thinkingLevel?: ChatReasoningEffort;
}

export class SessionStore {
  private state: SessionStoreSnapshot = {
    channels: {},
    activeTurnsBySession: {},
    liveThreads: [],
    focusedThreadId: null,
    focusedThreadEvents: [],
    liveBotActivity: {},
  };
  private readonly removedThreadIds = new Set<string>();
  private readonly aliasesBySession = new Map<
    string,
    readonly SessionChannelAlias[]
  >();
  private readonly listeners = new Set<() => void>();
  private readonly eventListeners = new Set<(ev: V4SseEnvelope) => void>();
  private sseUnsubscribe: (() => void) | null = null;
  private sseRefCount = 0;

  getState = (): SessionStoreSnapshot => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  subscribeRawEvents = (
    listener: (ev: V4SseEnvelope) => void,
  ): (() => void) => {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  };

  private setState(next: SessionStoreSnapshot): void {
    if (next === this.state) return;
    this.state = next;
    for (const listener of this.listeners) {
      listener();
    }
  }

  connectSse(
    subscribeFn: (
      onEvent: (ev: V4SseEnvelope) => void,
    ) => () => void = v4Api.subscribeEvents,
  ): () => void {
    this.sseRefCount += 1;
    if (!this.sseUnsubscribe) {
      this.sseUnsubscribe = subscribeFn(ev => {
        this.dispatchEvent(ev);
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.sseRefCount = Math.max(0, this.sseRefCount - 1);
      if (this.sseRefCount === 0 && this.sseUnsubscribe) {
        this.sseUnsubscribe();
        this.sseUnsubscribe = null;
      }
    };
  }

  dispatchEvent(ev: V4SseEnvelope): void {
    if (ev.type === 'v4.thread.removed' && ev.threadId) {
      if (this.removedThreadIds.has(ev.threadId)) return;
      this.removedThreadIds.add(ev.threadId);
    }
    if (ev.thread && this.removedThreadIds.has(ev.thread.threadId)) return;
    const next = applySessionStoreEvent(this.state, ev, this.aliasesBySession);
    this.setState(next);
    for (const listener of this.eventListeners) {
      listener(ev);
    }
  }

  setSessionChannels(
    sessionId: string,
    channels: readonly SessionChannelAlias[],
  ): void {
    if (!sessionId) return;
    this.aliasesBySession.set(sessionId, channels);
  }

  resolveChannelId(sessionId: string, rawChannelId?: string | null): string {
    return normalizeStoreChannelId(
      sessionId,
      rawChannelId,
      this.aliasesBySession,
    );
  }

  getChannelState(
    sessionId: string | null | undefined,
    channelId?: string | null,
  ): SessionChannelState {
    if (!sessionId) return createEmptyChannelState('', 'main');
    const resolved = this.resolveChannelId(sessionId, channelId);
    const key = sessionChannelKey(sessionId, resolved);
    return (
      this.state.channels[key] ?? createEmptyChannelState(sessionId, resolved)
    );
  }

  hydrateChannel(input: {
    readonly sessionId: string;
    readonly channelId?: string | null;
    readonly entries: readonly SessionJournalEntry[];
    readonly activeTurn: SessionTurnSnapshot | null;
    readonly latestTurn?: SessionTurnSnapshot | null;
    readonly plan?: SessionPlanView | null;
    readonly preservePlan?: boolean;
    readonly liveSince?: SessionChannelState;
  }): void {
    const resolved = this.resolveChannelId(input.sessionId, input.channelId);
    const key = sessionChannelKey(input.sessionId, resolved);
    const prev = this.state.channels[key];
    const liveSince = input.liveSince;
    const supersededByTurn = new Map(
      liveSince && prev && prev.supersededByTurn !== liveSince.supersededByTurn
        ? prev.supersededByTurn
        : EMPTY_SUPERSEDED_MAP,
    );
    for (const entry of input.entries) {
      if (entry.supersededByAttemptId !== null) {
        supersededByTurn.set(
          entry.turnId,
          Math.max(supersededByTurn.get(entry.turnId) ?? 0, entry.attemptId),
        );
      }
    }
    let entries = input.entries;
    if (liveSince && prev && prev.entries !== liveSince.entries) {
      const beforeById = new Map(
        liveSince.entries.map(entry => [entry.entryId, entry]),
      );
      const snapshotById = new Map(
        entries.map(entry => [entry.entryId, entry]),
      );
      for (const entry of prev.entries) {
        const persisted = snapshotById.get(entry.entryId);
        if (
          entry !== beforeById.get(entry.entryId) &&
          (!persisted || persisted.updatedAt < entry.updatedAt) &&
          (entry.supersededByAttemptId !== null ||
            shouldAcceptJournalEntry(null, entry, supersededByTurn))
        ) {
          entries = upsertSessionJournalEntry(entries, entry);
        }
      }
    }
    const latest = input.latestTurn ?? input.activeTurn ?? null;
    const keepLiveTurn = Boolean(
      liveSince &&
      prev?.latestTurn &&
      prev.latestTurn !== liveSince.latestTurn &&
      (!latest || prev.latestTurn.updatedAt >= latest.updatedAt),
    );
    const nextSlice: SessionChannelState = {
      sessionId: input.sessionId,
      channelId: resolved,
      entries,
      activeTurn: keepLiveTurn ? (prev?.activeTurn ?? null) : input.activeTurn,
      latestTurn: keepLiveTurn ? (prev?.latestTurn ?? null) : latest,
      supersededByTurn,
      plan: input.preservePlan ? (prev?.plan ?? null) : (input.plan ?? null),
    };
    const nextChannels = {
      ...this.state.channels,
      [key]: nextSlice,
    };
    this.setState({
      ...this.state,
      channels: nextChannels,
      activeTurnsBySession: computeActiveTurnsBySession(nextChannels),
    });
  }

  hydratePlan(
    sessionId: string,
    channelId: string | null | undefined,
    plan: SessionPlanView | null,
  ): void {
    const resolved = this.resolveChannelId(sessionId, channelId);
    const key = sessionChannelKey(sessionId, resolved);
    const prev =
      this.state.channels[key] ?? createEmptyChannelState(sessionId, resolved);
    this.setState({
      ...this.state,
      channels: {
        ...this.state.channels,
        [key]: {...prev, plan},
      },
    });
  }

  clearChannel(sessionId: string, channelId?: string | null): void {
    const resolved = this.resolveChannelId(sessionId, channelId);
    const key = sessionChannelKey(sessionId, resolved);
    if (!(key in this.state.channels)) return;
    const nextChannels = {...this.state.channels};
    delete nextChannels[key];
    this.setState({
      ...this.state,
      channels: nextChannels,
      activeTurnsBySession: computeActiveTurnsBySession(nextChannels),
    });
  }

  visibleThreads(threads: readonly UnifiedThreadProjection[]) {
    // A list or detail request issued before deletion can finish after the SSE event.
    return this.removedThreadIds.size
      ? threads.filter(t => !this.removedThreadIds.has(t.threadId))
      : threads;
  }

  setLiveThreads(threads: readonly UnifiedThreadProjection[]): void {
    this.setState({
      ...this.state,
      liveThreads: this.visibleThreads(threads),
    });
  }

  upsertLiveThread(thread: UnifiedThreadProjection): void {
    if (this.removedThreadIds.has(thread.threadId)) return;
    this.setState({
      ...this.state,
      liveThreads: [
        ...this.state.liveThreads.filter(th => th.threadId !== thread.threadId),
        thread,
      ],
    });
  }

  focusThread(threadId: string | null): void {
    if (
      this.state.focusedThreadId === threadId ||
      (threadId && this.removedThreadIds.has(threadId))
    )
      return;
    this.setState({
      ...this.state,
      focusedThreadId: threadId,
      focusedThreadEvents: [],
    });
  }

  setFocusedThreadEvents(
    threadId: string,
    events: readonly UnifiedThreadEventItem[],
  ): void {
    if (this.state.focusedThreadId !== threadId) return;
    this.setState({
      ...this.state,
      focusedThreadEvents: events,
    });
  }

  clearBotActivities(botIds: readonly string[]): void {
    if (botIds.length === 0) return;
    let changed = false;
    const next = {...this.state.liveBotActivity};
    for (const id of botIds) {
      if (id in next) {
        delete next[id];
        changed = true;
      }
    }
    if (changed) {
      this.setState({...this.state, liveBotActivity: next});
    }
  }

  async retryTurn(
    input: RetryChannelTurnInput,
    retryApi: typeof v4Api.retrySessionTurn = v4Api.retrySessionTurn,
  ): Promise<{
    readonly retried: boolean;
    readonly detail?: import('../api/v4-types.ts').V4SessionDetail;
  }> {
    const resolvedChannelId = this.resolveChannelId(
      input.sessionId,
      input.channelId,
    );
    const key = sessionChannelKey(input.sessionId, resolvedChannelId);
    const prior =
      this.state.channels[key] ??
      createEmptyChannelState(input.sessionId, resolvedChannelId);
    const optimistic = createOptimisticRetryState({
      currentTurn: prior.activeTurn ?? prior.latestTurn,
      sessionId: input.sessionId,
      channelId: resolvedChannelId,
      turnId: input.turnId,
      sourcePostId: input.sourcePostId ?? input.turnId,
      failedAttemptId: input.failedAttemptId,
      modelLabel: input.modelLabel ?? input.composerRun?.model ?? null,
    });

    const nextSuperseded = new Map(prior.supersededByTurn);
    const prevMax = nextSuperseded.get(input.turnId) ?? 0;
    nextSuperseded.set(
      input.turnId,
      Math.max(prevMax, optimistic.supersededEvent.supersededAttemptId),
    );
    const optimisticSlice: SessionChannelState = {
      ...prior,
      supersededByTurn: nextSuperseded,
      entries: applySupersededAttempt(
        prior.entries,
        optimistic.supersededEvent,
      ),
      activeTurn: optimistic.turn,
      latestTurn: optimistic.turn,
    };
    const nextChannels = {...this.state.channels, [key]: optimisticSlice};
    this.setState({
      ...this.state,
      channels: nextChannels,
      activeTurnsBySession: computeActiveTurnsBySession(nextChannels),
    });

    const rollback = () => {
      const restoredChannels = {...this.state.channels, [key]: prior};
      this.setState({
        ...this.state,
        channels: restoredChannels,
        activeTurnsBySession: computeActiveTurnsBySession(restoredChannels),
      });
    };

    try {
      const res = await retryApi(input.sessionId, {
        noticePostId: input.noticePostId,
        turnId: input.turnId,
        composerRun: input.composerRun,
        thinkingLevel: input.thinkingLevel,
      });
      if (!res.retried) {
        rollback();
        return {retried: false, detail: res.session};
      }
      if (typeof res.attemptId === 'number') {
        const current = this.state.channels[key] ?? optimisticSlice;
        if (
          current.activeTurn?.turnId !== input.turnId ||
          current.activeTurn.attemptId >= res.attemptId
        ) {
          return {retried: true, detail: res.session};
        }
        const syncedTurn: SessionTurnSnapshot = {
          ...current.activeTurn,
          turnId: res.turnId ?? optimistic.turn.turnId,
          sourcePostId: res.sourcePostId || optimistic.turn.sourcePostId,
          attemptId: res.attemptId,
        };
        const syncedChannels = {
          ...this.state.channels,
          [key]: {
            ...current,
            activeTurn: syncedTurn,
            latestTurn: syncedTurn,
          },
        };
        this.setState({
          ...this.state,
          channels: syncedChannels,
          activeTurnsBySession: computeActiveTurnsBySession(syncedChannels),
        });
      }
      return {retried: true, detail: res.session};
    } catch (error) {
      rollback();
      throw error;
    }
  }

  private readonly resolvingDecisions = new Map<string, Promise<void>>();

  private async submitDecision(
    input: ResolveChannelDecisionInput,
    resolveApi: typeof v4Api.resolveSessionDecision,
  ) {
    const {
      sessionId,
      entryId,
      optionId,
      rationale,
      label,
      composerRun,
      thinkingLevel,
    } = input;
    let entry: SessionJournalEntry | undefined;
    try {
      const receipt = await resolveApi(sessionId, entryId, {
        optionId,
        rationale,
        label,
        composerRun,
        thinkingLevel,
      });
      if (!receipt?.ok || !receipt.entry) throw invalidResponse();
      entry = receipt.entry;
    } catch (error) {
      if (
        error instanceof V4ApiError &&
        error.status >= 400 &&
        error.status < 500
      )
        throw error;
      // A lost response can follow a committed choice. Read the journal without resubmitting.
      const journal = await v4Api
        .getSessionJournal(sessionId)
        .catch(() => null);
      entry = journal?.entries.find(item => item.entryId === entryId);
      if (!entry || entry.status !== 'resolved') throw error;
    }
    if (
      entry?.entryId !== entryId ||
      entry.sessionId !== sessionId ||
      entry.kind !== 'decision_prompt' ||
      entry.status !== 'resolved' ||
      entry.supersededByAttemptId !== null ||
      entry.payload?.decidedBy !== 'user' ||
      (optionId
        ? entry.payload.chosenOptionId !== optionId
        : entry.payload.chosenLabel !== label.trim()) ||
      (rationale?.trim() &&
        String(entry.payload.rationale ?? '').trim() !== rationale.trim())
    )
      throw invalidResponse();
    this.setState(
      applySessionStoreEvent(
        this.state,
        {type: 'session.journal.entry', sessionId, entry},
        this.aliasesBySession,
      ),
    );
  }

  async resolveDecision(
    input: ResolveChannelDecisionInput,
    resolveApi: typeof v4Api.resolveSessionDecision = v4Api.resolveSessionDecision,
  ): Promise<void> {
    const key = JSON.stringify([input.sessionId, input.entryId]);
    const pending = this.resolvingDecisions.get(key);
    if (pending) return pending;
    const call = this.submitDecision(input, resolveApi);
    this.resolvingDecisions.set(key, call);
    try {
      await call;
    } finally {
      this.resolvingDecisions.delete(key);
    }
  }

  resetForTest(): void {
    this.removedThreadIds.clear();
    this.aliasesBySession.clear();
    this.setState({
      channels: {},
      activeTurnsBySession: {},
      liveThreads: [],
      focusedThreadId: null,
      focusedThreadEvents: [],
      liveBotActivity: {},
    });
  }
}

export const sessionStore = new SessionStore();

const EMPTY_CHANNEL_CACHE = new Map<string, SessionChannelState>();

function stableEmptyChannel(
  sessionId: string,
  channelId: string,
): SessionChannelState {
  const key = sessionChannelKey(sessionId, channelId);
  let cached = EMPTY_CHANNEL_CACHE.get(key);
  if (!cached) {
    cached = createEmptyChannelState(sessionId, channelId);
    EMPTY_CHANNEL_CACHE.set(key, cached);
  }
  return cached;
}

export function useSessionStoreSelector<T>(
  selector: (state: SessionStoreSnapshot) => T,
): T {
  return useSyncExternalStore(
    sessionStore.subscribe,
    () => selector(sessionStore.getState()),
    () => selector(sessionStore.getState()),
  );
}

export function useSessionChannelState(
  sessionId: string | null | undefined,
  channelId?: string | null,
): SessionChannelState {
  return useSyncExternalStore(
    sessionStore.subscribe,
    () => {
      if (!sessionId) return stableEmptyChannel('', 'main');
      const resolved = sessionStore.resolveChannelId(sessionId, channelId);
      const key = sessionChannelKey(sessionId, resolved);
      return (
        sessionStore.getState().channels[key] ??
        stableEmptyChannel(sessionId, resolved)
      );
    },
    () => {
      if (!sessionId) return stableEmptyChannel('', 'main');
      const resolved = sessionStore.resolveChannelId(sessionId, channelId);
      const key = sessionChannelKey(sessionId, resolved);
      return (
        sessionStore.getState().channels[key] ??
        stableEmptyChannel(sessionId, resolved)
      );
    },
  );
}

export {isActiveTurnState, isTerminalTurnState};
