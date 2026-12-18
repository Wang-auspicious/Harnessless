import type {ForgeStore} from '../persistence/database.ts';
import {ForgeError} from '../../shared/errors.ts';
import {
  buildJournalItemKey,
  canTransitionTurnState,
  type SessionJournalEntry,
  type SessionTurnSnapshot,
  type TurnFailureReasonKind,
  type TurnState,
} from '../../shared/session-journal-types.ts';
import type {V4SseEvent} from '../../shared/v4-types.ts';
import type {SessionJournalStore} from './session-journal-store.ts';

export type TurnAbortKind =
  'user_stopped' | 'superseded_by_retry' | 'idle_timeout';

export class TurnAbortReason extends Error {
  readonly kind: TurnAbortKind;

  constructor(kind: TurnAbortKind, message: string) {
    super(message);
    this.name = 'TurnAbortReason';
    this.kind = kind;
  }
}

export class InvalidTurnTransitionError extends Error {
  readonly turnId: string;
  readonly from: TurnState;
  readonly to: TurnState;

  constructor(turnId: string, from: TurnState, to: TurnState) {
    super(`Illegal turn state transition for ${turnId}: ${from} -> ${to}`);
    this.name = 'InvalidTurnTransitionError';
    this.turnId = turnId;
    this.from = from;
    this.to = to;
  }
}

interface ActiveAttemptHandle {
  readonly turnId: string;
  readonly sessionId: string;
  readonly channelId: string;
  readonly attemptId: number;
  readonly startedAtMs: number;
  readonly controller: AbortController;
  waitingForChannel?: boolean;
}

export interface TurnStateMachineOptions {
  readonly store: ForgeStore;
  readonly journal: SessionJournalStore;
  readonly publish?: (event: V4SseEvent) => void;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function extractTurnAbortReason(
  signal: AbortSignal | undefined,
  error?: unknown,
): TurnAbortReason | null {
  if (error instanceof TurnAbortReason) return error;
  if (signal?.aborted && signal.reason instanceof TurnAbortReason) {
    return signal.reason;
  }
  return null;
}

export class TurnStateMachine {
  private readonly store: ForgeStore;
  private readonly journal: SessionJournalStore;
  private readonly publish?: (event: V4SseEvent) => void;
  private readonly activeAttempts = new Map<string, ActiveAttemptHandle>();
  private readonly externalControllers = new Map<
    string,
    Set<AbortController>
  >();

  constructor(options: TurnStateMachineOptions) {
    this.store = options.store;
    this.journal = options.journal;
    this.publish = options.publish;
  }

  private emitTurn(turn: SessionTurnSnapshot): void {
    this.publish?.({
      type: 'session.turn.state',
      sessionId: turn.sessionId,
      turn,
    });
  }

  private emitEntry(entry: SessionJournalEntry): void {
    this.publish?.({
      type: 'session.journal.entry',
      sessionId: entry.sessionId,
      entry,
    });
  }

  private abortHandle(
    turnId: string,
    kind: TurnAbortKind,
    message: string,
  ): boolean {
    const existing = this.activeAttempts.get(turnId);
    if (!existing) return false;
    this.activeAttempts.delete(turnId);
    if (!existing.controller.signal.aborted) {
      existing.controller.abort(new TurnAbortReason(kind, message));
    }
    return true;
  }

  private computeElapsedMs(turn: SessionTurnSnapshot): number {
    const handle = this.activeAttempts.get(turn.turnId);
    if (handle && handle.attemptId === turn.attemptId) {
      return Math.max(0, Date.now() - handle.startedAtMs);
    }
    const parsed = Date.parse(turn.startedAt);
    return Number.isFinite(parsed) ? Math.max(0, Date.now() - parsed) : 0;
  }

  isCurrentAttempt(turnId: string, attemptId: number): boolean {
    const turn = this.journal.getTurn(turnId);
    return turn !== null && turn.attemptId === attemptId;
  }

  getTurn(turnId: string): SessionTurnSnapshot | null {
    const turn = this.journal.getTurn(turnId);
    const handle = this.activeAttempts.get(turnId);
    return handle?.waitingForChannel &&
      turn?.state === 'running' &&
      turn.attemptId === handle.attemptId
      ? {...turn, waitingForChannel: true}
      : turn;
  }

  setChannelWait(turnId: string, attemptId: number, waiting: boolean): void {
    const handle = this.activeAttempts.get(turnId);
    if (
      !handle ||
      handle.attemptId !== attemptId ||
      handle.controller.signal.aborted
    )
      return;
    handle.waitingForChannel = waiting;
    const current = this.getTurn(turnId);
    if (current?.state === 'running' && current.attemptId === attemptId)
      this.emitTurn(current);
  }

  getActiveTurn(
    sessionId: string,
    channelId?: string,
  ): SessionTurnSnapshot | null {
    let waiting: ActiveAttemptHandle | undefined;
    for (const handle of this.activeAttempts.values()) {
      if (
        handle.waitingForChannel &&
        handle.sessionId === sessionId &&
        (!channelId || channelId === handle.channelId)
      )
        waiting = handle;
    }
    if (waiting) {
      const queued = this.getTurn(waiting.turnId);
      if (queued?.waitingForChannel) return queued;
    }
    return this.journal.getActiveTurn(sessionId, channelId);
  }

  assertTransition(turnId: string, from: TurnState, to: TurnState): void {
    if (!canTransitionTurnState(from, to)) {
      throw new InvalidTurnTransitionError(turnId, from, to);
    }
  }

  startTurn(input: {
    readonly sessionId: string;
    readonly channelId: string;
    readonly sourcePostId: string;
    readonly turnId?: string;
    readonly modelLabel?: string | null;
    readonly provider?: string | null;
  }): {
    readonly turn: SessionTurnSnapshot;
    readonly controller: AbortController;
  } {
    const turnId = input.turnId ?? input.sourcePostId;
    const existing = this.journal.getTurn(turnId);
    const fromState: TurnState = existing?.state ?? 'idle';
    this.assertTransition(turnId, fromState, 'running');

    const nextAttemptId = existing ? existing.attemptId + 1 : 1;
    const ts = nowIso();
    const startedAtMs = Date.now();
    const controller = new AbortController();

    const turn = this.journal.upsertTurn({
      sessionId: input.sessionId,
      channelId: input.channelId,
      turnId,
      sourcePostId: input.sourcePostId,
      attemptId: nextAttemptId,
      state: 'running',
      modelLabel: input.modelLabel ?? existing?.modelLabel ?? null,
      provider: input.provider ?? existing?.provider ?? null,
      startedAt: existing?.startedAt ?? ts,
      updatedAt: ts,
      completedAt: null,
      elapsedMs: 0,
      errorReason: null,
      errorKind: null,
      activeToolCount: 0,
      activeToolName: null,
      waitingRunId: null,
      waitingChildrenCount: 0,
      stepCount: 0,
      errorCount: 0,
    });

    this.activeAttempts.set(turnId, {
      turnId,
      sessionId: input.sessionId,
      channelId: input.channelId,
      attemptId: nextAttemptId,
      startedAtMs,
      controller,
    });
    this.emitTurn(turn);
    return {turn, controller};
  }

  resumeTurnForChildren(input: {
    readonly turnId: string;
    readonly modelLabel?: string | null;
    readonly provider?: string | null;
  }): {
    readonly turn: SessionTurnSnapshot;
    readonly controller: AbortController;
  } {
    const existing = this.journal.getTurn(input.turnId);
    if (!existing) {
      throw new Error(`Cannot resume unknown turn: ${input.turnId}`);
    }
    this.assertTransition(input.turnId, existing.state, 'running');

    const nextAttemptId = existing.attemptId + 1;
    const ts = nowIso();
    const startedAtMs = Date.now();
    const controller = new AbortController();

    const turn = this.journal.upsertTurn({
      ...existing,
      attemptId: nextAttemptId,
      state: 'running',
      modelLabel: input.modelLabel ?? existing.modelLabel,
      provider: input.provider ?? existing.provider,
      startedAt: existing.startedAt,
      updatedAt: ts,
      completedAt: null,
      elapsedMs: 0,
      errorReason: null,
      errorKind: null,
      activeToolCount: 0,
      activeToolName: null,
      waitingRunId: null,
      waitingChildrenCount: 0,
      stepCount: 0,
      errorCount: 0,
    });

    this.activeAttempts.set(input.turnId, {
      turnId: input.turnId,
      sessionId: existing.sessionId,
      channelId: existing.channelId,
      attemptId: nextAttemptId,
      startedAtMs,
      controller,
    });
    this.emitTurn(turn);
    return {turn, controller};
  }

  retryTurn(input: {
    readonly onPrepare?: () => void;
    readonly sessionId: string;
    readonly channelId: string;
    readonly turnId: string;
    readonly sourcePostId: string;
    readonly modelLabel?: string | null;
    readonly provider?: string | null;
  }): {
    readonly turn: SessionTurnSnapshot;
    readonly controller: AbortController;
    readonly previousAttemptId: number;
    readonly nextAttemptId: number;
    readonly supersededCount: number;
    readonly deduplicated: boolean;
  } {
    const startedAtMs = Date.now();
    const existingHandle = this.activeAttempts.get(input.turnId);

    const prepared = this.store.atomic(() => {
      const existing = this.journal.getTurn(input.turnId);
      if (existing?.state === 'completed') {
        throw new ForgeError(
          'CONFLICT',
          `Cannot retry an already completed turn: ${input.turnId}`,
          409,
        );
      }

      const targetModel = input.modelLabel ?? existing?.modelLabel ?? null;
      const targetProvider = input.provider ?? existing?.provider ?? null;
      if (
        existing?.state === 'running' &&
        existingHandle &&
        existingHandle.attemptId === existing.attemptId &&
        !existingHandle.controller.signal.aborted &&
        existing.errorCount === 0 &&
        startedAtMs - existingHandle.startedAtMs < 1500 &&
        targetModel === existing.modelLabel &&
        targetProvider === existing.provider
      ) {
        return {
          turn: existing,
          previousAttemptId: existing.attemptId,
          nextAttemptId: existing.attemptId,
          supersededCount: 0,
          deduplicated: true,
        };
      }

      input.onPrepare?.();
      const previousAttemptId = existing?.attemptId ?? 0;
      const nextAttemptId = previousAttemptId + 1;
      const supersededCount =
        previousAttemptId > 0
          ? this.journal.markAttemptSuperseded(
              input.turnId,
              previousAttemptId,
              nextAttemptId,
            )
          : 0;
      const ts = nowIso();
      const turn = this.journal.upsertTurn({
        sessionId: input.sessionId,
        channelId: input.channelId,
        turnId: input.turnId,
        sourcePostId: input.sourcePostId,
        attemptId: nextAttemptId,
        state: 'running',
        modelLabel: targetModel,
        provider: targetProvider,
        startedAt: existing?.startedAt ?? ts,
        updatedAt: ts,
        completedAt: null,
        elapsedMs: 0,
        errorReason: null,
        errorKind: null,
        activeToolCount: 0,
        activeToolName: null,
        waitingRunId: null,
        waitingChildrenCount: 0,
        stepCount: 0,
        errorCount: 0,
      });
      return {
        turn,
        previousAttemptId,
        nextAttemptId,
        supersededCount,
        deduplicated: false,
      };
    });

    if (prepared.deduplicated && existingHandle) {
      return {
        ...prepared,
        controller: existingHandle.controller,
      };
    }

    this.abortHandle(
      input.turnId,
      'superseded_by_retry',
      'Superseded by retry attempt',
    );

    const controller = new AbortController();
    this.activeAttempts.set(input.turnId, {
      turnId: input.turnId,
      sessionId: input.sessionId,
      channelId: input.channelId,
      attemptId: prepared.nextAttemptId,
      startedAtMs,
      controller,
    });

    if (prepared.previousAttemptId > 0) {
      this.publish?.({
        type: 'session.journal.superseded',
        sessionId: input.sessionId,
        channelId: input.channelId,
        turnId: input.turnId,
        supersededAttemptId: prepared.previousAttemptId,
        nextAttemptId: prepared.nextAttemptId,
      });
    }
    this.emitTurn(prepared.turn);

    return {
      ...prepared,
      controller,
    };
  }

  recordToolStart(
    turnId: string,
    attemptId: number,
    toolName: string,
  ): SessionTurnSnapshot | null {
    const current = this.journal.getTurn(turnId);
    if (
      !current ||
      current.attemptId !== attemptId ||
      current.state !== 'running'
    ) {
      return null;
    }
    const updated = this.journal.upsertTurn({
      ...current,
      updatedAt: nowIso(),
      elapsedMs: this.computeElapsedMs(current),
      activeToolCount: current.activeToolCount + 1,
      activeToolName: toolName,
    });
    this.emitTurn(updated);
    return updated;
  }

  recordToolEnd(
    turnId: string,
    attemptId: number,
    ok: boolean,
  ): SessionTurnSnapshot | null {
    const current = this.journal.getTurn(turnId);
    if (
      !current ||
      current.attemptId !== attemptId ||
      current.state !== 'running'
    ) {
      return null;
    }
    const nextActive = Math.max(0, current.activeToolCount - 1);
    const updated = this.journal.upsertTurn({
      ...current,
      updatedAt: nowIso(),
      elapsedMs: this.computeElapsedMs(current),
      activeToolCount: nextActive,
      activeToolName: nextActive === 0 ? null : current.activeToolName,
      stepCount: current.stepCount + 1,
      errorCount: ok ? current.errorCount : current.errorCount + 1,
    });
    this.emitTurn(updated);
    return updated;
  }

  markWaitingChildren(
    turnId: string,
    attemptId: number,
    waitingRunId: string,
    waitingChildrenCount: number,
  ): SessionTurnSnapshot | null {
    const current = this.journal.getTurn(turnId);
    if (!current || current.attemptId !== attemptId) return null;
    this.assertTransition(turnId, current.state, 'waiting_children');

    const handle = this.activeAttempts.get(turnId);
    if (handle?.attemptId === attemptId) {
      this.activeAttempts.delete(turnId);
    }

    const updated = this.journal.upsertTurn({
      ...current,
      state: 'waiting_children',
      updatedAt: nowIso(),
      elapsedMs: this.computeElapsedMs(current),
      activeToolCount: 0,
      activeToolName: null,
      waitingRunId,
      waitingChildrenCount,
    });
    this.emitTurn(updated);
    return updated;
  }

  completeTurn(
    turnId: string,
    attemptId: number,
    options?: {
      readonly modelLabel?: string | null;
      readonly postId?: string;
      readonly summary?: string;
    },
  ): SessionTurnSnapshot | null {
    const current = this.journal.getTurn(turnId);
    if (!current || current.attemptId !== attemptId) return null;
    this.assertTransition(turnId, current.state, 'completed');

    const handle = this.activeAttempts.get(turnId);
    if (handle?.attemptId === attemptId) {
      this.activeAttempts.delete(turnId);
    }

    const ts = nowIso();
    const elapsedMs = this.computeElapsedMs(current);
    const {updated, entry} = this.store.atomic(() => {
      const nextTurn = this.journal.upsertTurn({
        ...current,
        state: 'completed',
        modelLabel: options?.modelLabel ?? current.modelLabel,
        updatedAt: ts,
        completedAt: ts,
        elapsedMs,
        errorReason: null,
        errorKind: null,
        activeToolCount: 0,
        activeToolName: null,
        waitingRunId: null,
        waitingChildrenCount: 0,
      });
      const completedEntry = this.journal.upsertStreamItem({
        sessionId: current.sessionId,
        channelId: current.channelId,
        turnId,
        attemptId,
        kind: 'turn_completed',
        itemKey: buildJournalItemKey('turn_completed', turnId, attemptId),
        status: 'completed',
        payload: {
          elapsedMs,
          modelLabel: nextTurn.modelLabel,
          ...(options?.postId ? {postId: options.postId} : {}),
          ...(options?.summary ? {summary: options.summary} : {}),
        },
      });
      return {updated: nextTurn, entry: completedEntry};
    });
    this.emitEntry(entry);
    this.emitTurn(updated);
    return updated;
  }

  failTurn(
    turnId: string,
    attemptId: number,
    input: {
      readonly reason: string;
      readonly kind: TurnFailureReasonKind;
      readonly retryable: boolean;
      readonly hint?: string;
      readonly postId?: string;
    },
  ): {
    readonly turn: SessionTurnSnapshot;
    readonly entry: SessionJournalEntry;
  } | null {
    const current = this.journal.getTurn(turnId);
    if (!current || current.attemptId !== attemptId) return null;

    const targetState: TurnState =
      input.kind === 'user_stopped' ? 'interrupted' : 'failed';
    this.assertTransition(turnId, current.state, targetState);

    const handle = this.activeAttempts.get(turnId);
    if (handle?.attemptId === attemptId) {
      this.activeAttempts.delete(turnId);
    }

    const ts = nowIso();
    const elapsedMs = this.computeElapsedMs(current);
    const entryKind =
      targetState === 'interrupted' ? 'turn_interrupted' : 'turn_error';
    const result = this.store.atomic(() => {
      this.journal.closeDanglingAttemptItems(turnId, attemptId, targetState);
      const nextTurn = this.journal.upsertTurn({
        ...current,
        state: targetState,
        updatedAt: ts,
        completedAt: ts,
        elapsedMs,
        errorReason: input.reason,
        errorKind: input.kind,
        activeToolCount: 0,
        activeToolName: null,
        waitingRunId: null,
        waitingChildrenCount: 0,
        errorCount: current.errorCount + 1,
      });
      const failureEntry = this.journal.upsertStreamItem({
        sessionId: current.sessionId,
        channelId: current.channelId,
        turnId,
        attemptId,
        kind: entryKind,
        itemKey: buildJournalItemKey(entryKind, turnId, attemptId),
        status: targetState,
        payload: {
          reason: input.reason,
          errorKind: input.kind,
          retryable: input.retryable,
          elapsedMs,
          ...(input.hint ? {hint: input.hint} : {}),
          ...(input.postId ? {postId: input.postId} : {}),
        },
      });
      return {turn: nextTurn, entry: failureEntry};
    });

    this.emitEntry(result.entry);
    this.emitTurn(result.turn);
    return result;
  }

  registerExternalController(sessionId: string): AbortController {
    const controller = new AbortController();
    let set = this.externalControllers.get(sessionId);
    if (!set) {
      set = new Set<AbortController>();
      this.externalControllers.set(sessionId, set);
    }
    set.add(controller);
    return controller;
  }

  unregisterExternalController(
    sessionId: string,
    controller: AbortController,
  ): void {
    const set = this.externalControllers.get(sessionId);
    if (!set) return;
    set.delete(controller);
    if (set.size === 0) {
      this.externalControllers.delete(sessionId);
    }
  }

  reconcileInterruptedOnStartup(
    reason = 'Process restarted before turn completed',
  ): {
    readonly reconciledTurns: readonly SessionTurnSnapshot[];
    readonly reconciledEntries: readonly SessionJournalEntry[];
    readonly closedDanglingCount: number;
  } {
    const result = this.journal.reconcileInterruptedOnStartup(reason);
    for (const entry of result.reconciledEntries) {
      this.emitEntry(entry);
    }
    for (const turn of result.reconciledTurns) {
      this.emitTurn(turn);
    }
    return result;
  }

  interruptSession(
    sessionId: string,
    reason = 'Session interrupted by user',
  ): {
    readonly interrupted: boolean;
    readonly turnIds: readonly string[];
    readonly interruptedWaitingRunIds: readonly string[];
  } {
    const turnIdSet = new Set<string>();
    const abortedInMemory = new Set<string>();
    for (const [turnId, handle] of Array.from(this.activeAttempts.entries())) {
      if (handle.sessionId !== sessionId) continue;
      if (this.abortHandle(turnId, 'user_stopped', reason)) {
        turnIdSet.add(turnId);
        abortedInMemory.add(turnId);
      }
    }
    const interruptedWaitingRunIds: string[] = [];
    for (const activeTurn of this.journal.listActiveTurns(sessionId)) {
      if (activeTurn.waitingRunId) {
        interruptedWaitingRunIds.push(activeTurn.waitingRunId);
      }
      if (abortedInMemory.has(activeTurn.turnId)) continue;
      // Turns in waiting_children (or orphaned running turns without an active handle)
      // must be transitioned to interrupted atomically here so the stop button clears.
      const failed = this.failTurn(activeTurn.turnId, activeTurn.attemptId, {
        reason,
        kind: 'user_stopped',
        retryable: true,
      });
      if (failed) {
        turnIdSet.add(activeTurn.turnId);
      }
    }
    let abortedExternal = false;
    const ext = this.externalControllers.get(sessionId);
    if (ext) {
      for (const controller of Array.from(ext)) {
        if (!controller.signal.aborted) {
          controller.abort(new TurnAbortReason('user_stopped', reason));
          abortedExternal = true;
        }
      }
    }
    const turnIds = Array.from(turnIdSet);
    return {
      interrupted: turnIds.length > 0 || abortedExternal,
      turnIds,
      interruptedWaitingRunIds,
    };
  }

  interruptAll(reason = 'Runtime shutting down'): void {
    for (const turnId of Array.from(this.activeAttempts.keys())) {
      this.abortHandle(turnId, 'user_stopped', reason);
    }
    for (const set of Array.from(this.externalControllers.values())) {
      for (const controller of Array.from(set)) {
        if (!controller.signal.aborted) {
          controller.abort(new TurnAbortReason('user_stopped', reason));
        }
      }
    }
    this.externalControllers.clear();
  }

  releaseAttempt(turnId: string, attemptId: number): void {
    const handle = this.activeAttempts.get(turnId);
    if (handle && handle.attemptId === attemptId) {
      this.activeAttempts.delete(turnId);
    }
  }
}
