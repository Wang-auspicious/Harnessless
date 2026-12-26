import {createHash} from 'node:crypto';
import {sha256Canonical} from '../core/canonical-json.ts';
import type {
  ProcessLivenessVerdict,
  SupervisedWorkerPhase,
  SupervisorTransitionEvent,
} from '../orchestration/types.ts';

export type {
  ProcessLivenessVerdict,
  SupervisedWorkerPhase,
  SupervisorTransitionEvent,
};

export type SettledOutcome = 'pending' | 'succeeded' | 'failed';
export type SessionPresence = 'absent' | 'attaching' | 'present' | 'detached';

export type SupervisorStallReason =
  | 'launch_timeout'
  | 'model_silence_timeout'
  | 'unsettled_turn_stop'
  | 'repeated_error_fingerprint'
  | 'diff_ping_pong'
  | 'launch_circuit_broken';

export type SupervisorRecoveryAction =
  'none' | 'resume' | 'corrective_steer' | 'rollback' | 'escalate';

export interface SupervisorDecision {
  readonly threadId: string;
  readonly dispatchId: string | null;
  readonly action: SupervisorRecoveryAction;
  readonly severity: 'normal' | 'high';
  readonly reason: string;
  readonly allowWriteRedispatch: boolean;
  readonly attempt: number;
  readonly liveness: ProcessLivenessVerdict;
  readonly diagnosticPrompt?: string;
  readonly failedFingerprints?: readonly string[];
  readonly decidedAtMs: number;
}

export interface SupervisedThreadSnapshot {
  readonly threadId: string;
  readonly dispatchId: string | null;
  readonly phase: SupervisedWorkerPhase;
  readonly settledOutcome: SettledOutcome;
  readonly sessionPresence: SessionPresence;
  readonly processLiveness: ProcessLivenessVerdict;
  readonly modelSilenceMs: number;
  readonly modelSilencePaused: boolean;
  readonly modelSilenceTimeoutMs: number;
  readonly activeToolCallIds: readonly string[];
  readonly openApprovals: number;
  readonly openQuestions: number;
  readonly hasManagedSubprocess: boolean;
  readonly inGroupRestWindow: boolean;
  readonly isDeliberateRest: boolean;
  readonly unsettledQuietDeadlineMs: number | null;
  readonly resumeAttempts: number;
  readonly maxAutoResumeAttempts: number;
  readonly launchStrikes: number;
  readonly consecutiveSameFailure: number;
  readonly lastFailureFingerprint: string | null;
  readonly recentFailedTreeShas: readonly string[];
  readonly breakerTriggers: number;
  readonly circuitBroken: boolean;
  readonly isWriteLockActive: boolean;
  readonly lastStallReason: SupervisorStallReason | null;
  readonly lastDecision: SupervisorDecision | null;
  readonly updatedAtMs: number;
}

export interface SupervisorDiagnostics {
  readonly evaluatedAtMs: number;
  readonly totalTracked: number;
  readonly activeCount: number;
  readonly workingToolCount: number;
  readonly waitingHumanCount: number;
  readonly settledCount: number;
  readonly stalledCount: number;
  readonly threads: readonly SupervisedThreadSnapshot[];
}

export interface ObservedSignalSync {
  readonly dispatchId?: string | null;
  readonly status?: string;
  readonly lastProgressAtMs?: number;
  readonly hasActiveToolOrTerminal?: boolean;
  readonly hasPendingApproval?: boolean;
  readonly hasPendingQuestion?: boolean;
  readonly hasManagedSubprocess?: boolean;
  readonly inGroupRestWindow?: boolean;
  readonly consecutiveFailures?: number;
  readonly retriesUsed?: number;
  readonly liveness?: ProcessLivenessVerdict;
  readonly atMs?: number;
}

export interface RecoveryPolicyInput {
  readonly liveness: ProcessLivenessVerdict;
  readonly retriesUsed?: number;
  readonly managedDraft?: boolean;
  readonly boundTask?: boolean;
  readonly settledDispatch?: boolean;
  readonly hasOperation?: boolean;
  readonly hasCheckpoint?: boolean;
  readonly repeatedFailure?: boolean;
  readonly budgetExhaustedReason?: string | null;
  readonly reason?: string;
  readonly atMs?: number;
}

export interface UnifiedExecutionSupervisorOptions {
  readonly modelSilenceTimeoutMs?: number;
  readonly unsettledQuietWindowMs?: number;
  readonly maxAutoResumeAttempts?: number;
  readonly maxLaunchStrikes?: number;
  readonly diffPingPongWindow?: number;
  readonly now?: () => number;
  readonly enableWallTimers?: boolean;
  readonly probeLiveness?: (
    threadId: string,
    snapshot: SupervisedThreadSnapshot,
  ) => ProcessLivenessVerdict;
  readonly onDecision?: (decision: SupervisorDecision) => void;
}

export const DEFAULT_MODEL_SILENCE_TIMEOUT_MS = 180_000;
export const DEFAULT_UNSETTLED_QUIET_WINDOW_MS = 1_500;
export const DEFAULT_MAX_AUTO_RESUME_ATTEMPTS = 1;
export const DEFAULT_MAX_LAUNCH_STRIKES = 3;
export const DEFAULT_DIFF_PING_PONG_WINDOW = 3;

const ACTIVE_SUPERVISED_PHASES: ReadonlySet<SupervisedWorkerPhase> = new Set([
  'queued',
  'starting',
  'working_model',
  'working_tool',
  'waiting_approval',
  'waiting_answer',
]);

const NON_CONFLICT_TASK_STATUSES = new Set([
  'settled',
  'done',
  'completed',
  'in_review',
  'blocked',
  'failed',
  'archived',
  'cancelled',
  'circuit_broken',
]);

export function isActiveSupervisedPhase(phase: SupervisedWorkerPhase): boolean {
  return ACTIVE_SUPERVISED_PHASES.has(phase);
}

/**
 * Active write-lock conflicts only apply to live execution phases
 * (queued / starting / working_* / waiting_*), never settled, in_review,
 * or historical blocked tasks.
 */
export function isWriteLockPhaseActive(input: {
  readonly phase?: SupervisedWorkerPhase | null;
  readonly taskStatus?: string | null;
  readonly dispatchStatus?: string | null;
}): boolean {
  if (input.taskStatus) {
    const normalized = input.taskStatus.trim().toLowerCase();
    if (NON_CONFLICT_TASK_STATUSES.has(normalized)) return false;
  }
  if (input.dispatchStatus) {
    const normalized = input.dispatchStatus.trim().toLowerCase();
    if (NON_CONFLICT_TASK_STATUSES.has(normalized) || normalized === 'verified')
      return false;
  }
  if (input.phase) {
    return isActiveSupervisedPhase(input.phase);
  }
  if (input.dispatchStatus) {
    const normalized = input.dispatchStatus.trim().toLowerCase();
    return (
      normalized === 'pending' ||
      normalized === 'queued' ||
      normalized === 'starting' ||
      normalized === 'dispatched' ||
      normalized === 'running'
    );
  }
  return false;
}

export function normalizeErrorHead(errorHead?: string): string {
  return (errorHead || 'unknown_failure')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 600);
}

export function computeErrorDiffFingerprint(
  errorHead?: string,
  treeSha?: string,
): string {
  const normalizedError = normalizeErrorHead(errorHead);
  const normalizedTree = (treeSha ?? '').trim();
  if (!normalizedTree) {
    return createHash('sha256').update(normalizedError).digest('hex');
  }
  return sha256Canonical({
    errorHead: normalizedError,
    treeSha: normalizedTree,
  });
}

interface ThreadState {
  threadId: string;
  dispatchId: string | null;
  phase: SupervisedWorkerPhase;
  settledOutcome: SettledOutcome;
  sessionPresence: SessionPresence;
  processLiveness: ProcessLivenessVerdict;
  modelSilenceMs: number;
  modelSilenceStartedAtMs: number | null;
  modelSilenceTimeoutMs: number;
  activeToolCallIds: Set<string>;
  openApprovals: number;
  openQuestions: number;
  hasManagedSubprocess: boolean;
  inGroupRestWindow: boolean;
  unsettledQuietDeadlineMs: number | null;
  resumeAttempts: number;
  launchStrikes: number;
  consecutiveSameFailure: number;
  lastFailureFingerprint: string | null;
  failedFingerprints: string[];
  recentFailedTreeShas: string[];
  breakerTriggers: number;
  circuitBroken: boolean;
  lastStallReason: SupervisorStallReason | null;
  lastDecision: SupervisorDecision | null;
  updatedAtMs: number;
  syntheticToolSeq: number;
}

export class UnifiedExecutionSupervisor {
  private readonly modelSilenceTimeoutMs: number;
  private readonly unsettledQuietWindowMs: number;
  private readonly maxAutoResumeAttempts: number;
  private readonly maxLaunchStrikes: number;
  private readonly diffPingPongWindow: number;
  private readonly clock: () => number;
  private readonly enableWallTimers: boolean;
  private readonly probeLiveness?: UnifiedExecutionSupervisorOptions['probeLiveness'];
  private readonly onDecision?: UnifiedExecutionSupervisorOptions['onDecision'];
  private readonly threads = new Map<string, ThreadState>();
  private readonly quietTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private disposed = false;

  constructor(options: UnifiedExecutionSupervisorOptions = {}) {
    this.modelSilenceTimeoutMs = Math.max(
      1_000,
      options.modelSilenceTimeoutMs ?? DEFAULT_MODEL_SILENCE_TIMEOUT_MS,
    );
    this.unsettledQuietWindowMs = Math.max(
      50,
      options.unsettledQuietWindowMs ?? DEFAULT_UNSETTLED_QUIET_WINDOW_MS,
    );
    this.maxAutoResumeAttempts = Math.max(
      0,
      options.maxAutoResumeAttempts ?? DEFAULT_MAX_AUTO_RESUME_ATTEMPTS,
    );
    this.maxLaunchStrikes = Math.max(
      1,
      options.maxLaunchStrikes ?? DEFAULT_MAX_LAUNCH_STRIKES,
    );
    this.diffPingPongWindow = Math.max(
      1,
      options.diffPingPongWindow ?? DEFAULT_DIFF_PING_PONG_WINDOW,
    );
    this.clock = options.now ?? (() => Date.now());
    this.enableWallTimers =
      options.enableWallTimers ?? options.now === undefined;
    this.probeLiveness = options.probeLiveness;
    this.onDecision = options.onDecision;
  }

  private ensureState(
    threadId: string,
    dispatchId: string | null,
    atMs: number,
  ): ThreadState {
    let state = this.threads.get(threadId);
    if (!state) {
      state = {
        threadId,
        dispatchId,
        phase: 'queued',
        settledOutcome: 'pending',
        sessionPresence: 'absent',
        processLiveness: 'unverifiable',
        modelSilenceMs: 0,
        modelSilenceStartedAtMs: null,
        modelSilenceTimeoutMs: this.modelSilenceTimeoutMs,
        activeToolCallIds: new Set<string>(),
        openApprovals: 0,
        openQuestions: 0,
        hasManagedSubprocess: false,
        inGroupRestWindow: false,
        unsettledQuietDeadlineMs: null,
        resumeAttempts: 0,
        launchStrikes: 0,
        consecutiveSameFailure: 0,
        lastFailureFingerprint: null,
        failedFingerprints: [],
        recentFailedTreeShas: [],
        breakerTriggers: 0,
        circuitBroken: false,
        lastStallReason: null,
        lastDecision: null,
        updatedAtMs: atMs,
        syntheticToolSeq: 0,
      };
      this.threads.set(threadId, state);
    } else if (dispatchId !== null && state.dispatchId !== dispatchId) {
      state.dispatchId = dispatchId;
    }
    return state;
  }

  private clearQuietTimer(threadId: string): void {
    const existing = this.quietTimers.get(threadId);
    if (existing) {
      clearTimeout(existing);
      this.quietTimers.delete(threadId);
    }
  }

  private pauseStopwatch(state: ThreadState, atMs: number): void {
    if (state.modelSilenceStartedAtMs !== null) {
      state.modelSilenceMs += Math.max(0, atMs - state.modelSilenceStartedAtMs);
      state.modelSilenceStartedAtMs = null;
    }
  }

  private resumeStopwatchFresh(state: ThreadState, atMs: number): void {
    state.modelSilenceMs = 0;
    state.modelSilenceStartedAtMs = atMs;
  }

  private computeModelSilenceMs(state: ThreadState, nowMs: number): number {
    if (
      state.phase !== 'working_model' ||
      state.modelSilenceStartedAtMs === null
    ) {
      return state.modelSilenceMs;
    }
    return (
      state.modelSilenceMs + Math.max(0, nowMs - state.modelSilenceStartedAtMs)
    );
  }

  private computeIsDeliberateRest(state: ThreadState): boolean {
    return (
      state.phase === 'waiting_approval' ||
      state.phase === 'waiting_answer' ||
      state.phase === 'deliberate_rest' ||
      state.openApprovals > 0 ||
      state.openQuestions > 0 ||
      state.activeToolCallIds.size > 0 ||
      state.hasManagedSubprocess ||
      state.inGroupRestWindow
    );
  }

  private resolvePhaseAfterUnpause(state: ThreadState): SupervisedWorkerPhase {
    if (state.openApprovals > 0) return 'waiting_approval';
    if (state.openQuestions > 0) return 'waiting_answer';
    if (state.activeToolCallIds.size > 0) return 'working_tool';
    if (state.inGroupRestWindow) return 'deliberate_rest';
    return 'working_model';
  }

  private buildSnapshot(
    state: ThreadState,
    nowMs: number,
  ): SupervisedThreadSnapshot {
    const silenceMs = this.computeModelSilenceMs(state, nowMs);
    return {
      threadId: state.threadId,
      dispatchId: state.dispatchId,
      phase: state.phase,
      settledOutcome: state.settledOutcome,
      sessionPresence: state.sessionPresence,
      processLiveness: state.processLiveness,
      modelSilenceMs: silenceMs,
      modelSilencePaused:
        state.phase !== 'working_model' ||
        state.modelSilenceStartedAtMs === null,
      modelSilenceTimeoutMs: state.modelSilenceTimeoutMs,
      activeToolCallIds: Array.from(state.activeToolCallIds),
      openApprovals: state.openApprovals,
      openQuestions: state.openQuestions,
      hasManagedSubprocess: state.hasManagedSubprocess,
      inGroupRestWindow: state.inGroupRestWindow,
      isDeliberateRest: this.computeIsDeliberateRest(state),
      unsettledQuietDeadlineMs: state.unsettledQuietDeadlineMs,
      resumeAttempts: state.resumeAttempts,
      maxAutoResumeAttempts: this.maxAutoResumeAttempts,
      launchStrikes: state.launchStrikes,
      consecutiveSameFailure: state.consecutiveSameFailure,
      lastFailureFingerprint: state.lastFailureFingerprint,
      recentFailedTreeShas: [...state.recentFailedTreeShas],
      breakerTriggers: state.breakerTriggers,
      circuitBroken: state.circuitBroken,
      isWriteLockActive: isActiveSupervisedPhase(state.phase),
      lastStallReason: state.lastStallReason,
      lastDecision: state.lastDecision,
      updatedAtMs: state.updatedAtMs,
    };
  }

  private emitDecision(
    state: ThreadState,
    decision: SupervisorDecision,
  ): SupervisorDecision {
    state.lastDecision = decision;
    state.updatedAtMs = decision.decidedAtMs;
    this.onDecision?.(decision);
    return decision;
  }

  private resolveLiveness(
    state: ThreadState,
    nowMs: number,
  ): ProcessLivenessVerdict {
    if (this.probeLiveness) {
      const probed = this.probeLiveness(
        state.threadId,
        this.buildSnapshot(state, nowMs),
      );
      state.processLiveness = probed;
      return probed;
    }
    return state.processLiveness;
  }

  private scheduleQuietWindow(state: ThreadState, atMs: number): void {
    this.clearQuietTimer(state.threadId);
    const deadlineMs = atMs + this.unsettledQuietWindowMs;
    state.unsettledQuietDeadlineMs = deadlineMs;
    if (!this.enableWallTimers || this.disposed) return;
    const delayMs = Math.max(0, deadlineMs - this.clock());
    const timer = setTimeout(() => {
      this.quietTimers.delete(state.threadId);
      if (this.disposed) return;
      this.evaluateThread(state.threadId, this.clock());
    }, delayMs);
    timer.unref();
    this.quietTimers.set(state.threadId, timer);
  }

  markStarting(
    threadId: string,
    dispatchId: string | null = null,
    atMs = this.clock(),
  ): SupervisedThreadSnapshot {
    const state = this.ensureState(threadId, dispatchId, atMs);
    this.clearQuietTimer(threadId);
    state.unsettledQuietDeadlineMs = null;
    state.phase = 'starting';
    state.settledOutcome = 'pending';
    state.sessionPresence = 'attaching';
    state.processLiveness = 'live';
    state.modelSilenceMs = 0;
    state.modelSilenceStartedAtMs = null;
    state.updatedAtMs = atMs;
    return this.buildSnapshot(state, atMs);
  }

  setDeliberateRest(
    threadId: string,
    enabled: boolean,
    options?: {
      readonly hasManagedSubprocess?: boolean;
      readonly inGroupRestWindow?: boolean;
      readonly dispatchId?: string | null;
      readonly atMs?: number;
    },
  ): SupervisedThreadSnapshot {
    const atMs = options?.atMs ?? this.clock();
    const state = this.ensureState(threadId, options?.dispatchId ?? null, atMs);
    if (options?.hasManagedSubprocess !== undefined) {
      state.hasManagedSubprocess = options.hasManagedSubprocess;
    }
    if (options?.inGroupRestWindow !== undefined) {
      state.inGroupRestWindow = options.inGroupRestWindow;
    } else {
      state.inGroupRestWindow = enabled;
    }
    if (enabled && state.phase !== 'settled') {
      this.pauseStopwatch(state, atMs);
      this.clearQuietTimer(threadId);
      state.unsettledQuietDeadlineMs = null;
      if (state.openApprovals === 0 && state.openQuestions === 0) {
        state.phase = 'deliberate_rest';
      }
    } else if (!enabled && state.phase === 'deliberate_rest') {
      const next = this.resolvePhaseAfterUnpause(state);
      state.phase = next;
      if (next === 'working_model') {
        this.resumeStopwatchFresh(state, atMs);
      }
    }
    state.updatedAtMs = atMs;
    return this.buildSnapshot(state, atMs);
  }

  setProcessLiveness(
    threadId: string,
    liveness: ProcessLivenessVerdict,
    atMs = this.clock(),
  ): SupervisedThreadSnapshot {
    const state = this.ensureState(threadId, null, atMs);
    state.processLiveness = liveness;
    if (liveness === 'exited' && state.sessionPresence === 'present') {
      state.sessionPresence = 'detached';
    }
    state.updatedAtMs = atMs;
    return this.buildSnapshot(state, atMs);
  }

  recordLaunchFailure(
    threadId: string,
    errorHead?: string,
    dispatchId: string | null = null,
    atMs = this.clock(),
  ): SupervisorDecision {
    const state = this.ensureState(threadId, dispatchId, atMs);
    this.pauseStopwatch(state, atMs);
    this.clearQuietTimer(threadId);
    state.unsettledQuietDeadlineMs = null;
    state.launchStrikes += 1;
    state.processLiveness = 'exited';
    state.sessionPresence = 'absent';
    state.phase = 'stalled_or_lost';
    const broken = state.launchStrikes >= this.maxLaunchStrikes;
    if (broken) {
      state.circuitBroken = true;
      state.settledOutcome = 'failed';
      state.lastStallReason = 'launch_circuit_broken';
      return this.emitDecision(state, {
        threadId,
        dispatchId: state.dispatchId,
        action: 'escalate',
        severity: 'high',
        reason: 'launch_circuit_broken',
        allowWriteRedispatch: false,
        attempt: state.launchStrikes,
        liveness: 'exited',
        diagnosticPrompt: `启动连续失败 ${state.launchStrikes} 次触发熔断：${normalizeErrorHead(errorHead)}`,
        decidedAtMs: atMs,
      });
    }
    state.lastStallReason = 'launch_timeout';
    return this.emitDecision(state, {
      threadId,
      dispatchId: state.dispatchId,
      action: 'resume',
      severity: 'normal',
      reason: 'launch_timeout',
      allowWriteRedispatch: false,
      attempt: state.launchStrikes,
      liveness: 'exited',
      diagnosticPrompt: `原生 CLI 启动未就绪（第 ${state.launchStrikes}/${this.maxLaunchStrikes} 次）：${normalizeErrorHead(errorHead)}`,
      decidedAtMs: atMs,
    });
  }

  transition(event: SupervisorTransitionEvent): SupervisorDecision | null {
    const atMs = event.atMs ?? this.clock();
    const state = this.ensureState(event.threadId, event.dispatchId, atMs);
    state.updatedAtMs = atMs;

    switch (event.edge) {
      case 'spawn_queued': {
        this.clearQuietTimer(state.threadId);
        state.unsettledQuietDeadlineMs = null;
        state.phase = 'queued';
        state.settledOutcome = 'pending';
        state.sessionPresence = 'absent';
        state.processLiveness = 'unverifiable';
        state.modelSilenceMs = 0;
        state.modelSilenceStartedAtMs = null;
        state.activeToolCallIds.clear();
        state.openApprovals = 0;
        state.openQuestions = 0;
        state.lastStallReason = null;
        return null;
      }

      case 'session_ready': {
        this.clearQuietTimer(state.threadId);
        state.unsettledQuietDeadlineMs = null;
        state.settledOutcome = 'pending';
        state.sessionPresence = 'present';
        state.processLiveness = 'live';
        state.inGroupRestWindow = false;
        state.lastStallReason = null;
        const next = this.resolvePhaseAfterUnpause(state);
        state.phase = next;
        if (next === 'working_model') {
          this.resumeStopwatchFresh(state, atMs);
        } else {
          this.pauseStopwatch(state, atMs);
        }
        return null;
      }

      case 'model_stream_delta': {
        this.clearQuietTimer(state.threadId);
        state.unsettledQuietDeadlineMs = null;
        if (state.phase === 'settled') return null;
        state.sessionPresence = 'present';
        state.processLiveness = 'live';
        if (
          state.phase === 'queued' ||
          state.phase === 'starting' ||
          state.phase === 'deliberate_rest' ||
          state.phase === 'stalled_or_lost'
        ) {
          state.phase = this.resolvePhaseAfterUnpause(state);
        }
        if (state.phase === 'working_model') {
          this.resumeStopwatchFresh(state, atMs);
        }
        return null;
      }

      case 'root_tool_start': {
        if (state.phase === 'settled') return null;
        this.clearQuietTimer(state.threadId);
        state.unsettledQuietDeadlineMs = null;
        this.pauseStopwatch(state, atMs);
        const callId =
          event.toolCallId?.trim() || `root-tool-${++state.syntheticToolSeq}`;
        state.activeToolCallIds.add(callId);
        state.sessionPresence = 'present';
        state.processLiveness = 'live';
        if (state.openApprovals === 0 && state.openQuestions === 0) {
          state.phase = 'working_tool';
        }
        return null;
      }

      case 'root_tool_end': {
        if (state.phase === 'settled') return null;
        if (event.toolCallId?.trim()) {
          state.activeToolCallIds.delete(event.toolCallId.trim());
        } else if (state.activeToolCallIds.size > 0) {
          const first = state.activeToolCallIds.values().next().value;
          if (first !== undefined) state.activeToolCallIds.delete(first);
        }
        const next = this.resolvePhaseAfterUnpause(state);
        state.phase = next;
        if (next === 'working_model') {
          this.resumeStopwatchFresh(state, atMs);
        } else {
          this.pauseStopwatch(state, atMs);
        }
        return null;
      }

      case 'approval_opened': {
        if (state.phase === 'settled') return null;
        this.clearQuietTimer(state.threadId);
        state.unsettledQuietDeadlineMs = null;
        this.pauseStopwatch(state, atMs);
        state.openApprovals += 1;
        state.phase = 'waiting_approval';
        return null;
      }

      case 'approval_closed': {
        if (state.phase === 'settled') return null;
        state.openApprovals = Math.max(0, state.openApprovals - 1);
        const next = this.resolvePhaseAfterUnpause(state);
        state.phase = next;
        if (next === 'working_model') {
          this.resumeStopwatchFresh(state, atMs);
        } else {
          this.pauseStopwatch(state, atMs);
        }
        return null;
      }

      case 'question_opened': {
        if (state.phase === 'settled') return null;
        this.clearQuietTimer(state.threadId);
        state.unsettledQuietDeadlineMs = null;
        this.pauseStopwatch(state, atMs);
        state.openQuestions += 1;
        if (state.openApprovals === 0) {
          state.phase = 'waiting_answer';
        }
        return null;
      }

      case 'question_answered': {
        if (state.phase === 'settled') return null;
        state.openQuestions = Math.max(0, state.openQuestions - 1);
        const next = this.resolvePhaseAfterUnpause(state);
        state.phase = next;
        if (next === 'working_model') {
          this.resumeStopwatchFresh(state, atMs);
        } else {
          this.pauseStopwatch(state, atMs);
        }
        return null;
      }

      case 'process_exited': {
        state.activeToolCallIds.clear();
        state.processLiveness = 'exited';
        state.sessionPresence = 'detached';
        if (
          state.phase !== 'settled' &&
          !this.computeIsDeliberateRest(state) &&
          state.unsettledQuietDeadlineMs === null
        ) {
          this.pauseStopwatch(state, atMs);
          this.scheduleQuietWindow(state, atMs);
        }
        return null;
      }

      case 'turn_stopped': {
        if (state.phase === 'settled') {
          this.clearQuietTimer(state.threadId);
          state.unsettledQuietDeadlineMs = null;
          return null;
        }
        if (state.processLiveness === 'exited' || !state.hasManagedSubprocess) {
          state.activeToolCallIds.clear();
        }
        if (this.computeIsDeliberateRest(state)) {
          this.pauseStopwatch(state, atMs);
          return null;
        }
        this.pauseStopwatch(state, atMs);
        this.scheduleQuietWindow(state, atMs);
        return null;
      }

      case 'worker_settled': {
        this.clearQuietTimer(state.threadId);
        state.unsettledQuietDeadlineMs = null;
        this.pauseStopwatch(state, atMs);
        state.activeToolCallIds.clear();
        state.openApprovals = 0;
        state.openQuestions = 0;
        state.hasManagedSubprocess = false;
        state.inGroupRestWindow = false;
        state.phase = 'settled';
        state.settledOutcome = 'succeeded';
        state.consecutiveSameFailure = 0;
        state.lastFailureFingerprint = null;
        state.failedFingerprints = [];
        state.recentFailedTreeShas = [];
        state.breakerTriggers = 0;
        state.circuitBroken = false;
        state.lastStallReason = null;
        return null;
      }

      case 'gate_failed': {
        this.clearQuietTimer(state.threadId);
        state.unsettledQuietDeadlineMs = null;
        this.pauseStopwatch(state, atMs);
        const normalizedError = normalizeErrorHead(event.errorHead);
        const treeSha = (event.treeSha ?? '').trim();
        const fp = computeErrorDiffFingerprint(normalizedError, treeSha);
        const repeatedError =
          state.lastFailureFingerprint !== null &&
          state.lastFailureFingerprint === fp;
        state.consecutiveSameFailure = repeatedError
          ? state.consecutiveSameFailure + 1
          : 1;
        state.lastFailureFingerprint = fp;
        if (!state.failedFingerprints.includes(fp)) {
          state.failedFingerprints.push(fp);
          if (state.failedFingerprints.length > 8) {
            state.failedFingerprints.shift();
          }
        }
        const previousTreeSha = state.recentFailedTreeShas.at(-1) ?? '';
        const pingPong =
          treeSha.length > 0 &&
          treeSha !== previousTreeSha &&
          state.recentFailedTreeShas
            .slice(-this.diffPingPongWindow)
            .includes(treeSha);
        if (treeSha.length > 0) {
          state.recentFailedTreeShas.push(treeSha);
          if (state.recentFailedTreeShas.length > this.diffPingPongWindow) {
            state.recentFailedTreeShas.shift();
          }
        }
        if (state.consecutiveSameFailure >= 2 || pingPong) {
          state.breakerTriggers += 1;
          const stallReason: SupervisorStallReason =
            state.consecutiveSameFailure >= 2
              ? 'repeated_error_fingerprint'
              : 'diff_ping_pong';
          state.lastStallReason = stallReason;
          state.phase = 'stalled_or_lost';
          const liveness = this.resolveLiveness(state, atMs);
          if (state.breakerTriggers === 1 && !state.circuitBroken) {
            return this.emitDecision(state, {
              threadId: state.threadId,
              dispatchId: state.dispatchId,
              action: 'corrective_steer',
              severity: 'normal',
              reason: stallReason,
              allowWriteRedispatch: false,
              attempt: state.breakerTriggers,
              liveness,
              failedFingerprints: [...state.failedFingerprints],
              diagnosticPrompt: `反打转熔断提示：检测到重复失败或工作树快照乒乓回退（${stallReason}，已失败指纹：${state.failedFingerprints.slice(-3).join(', ')}）。禁止重复相同改动，请更换实现路径或调用 worker_escalate 上报阻塞。`,
              decidedAtMs: atMs,
            });
          }
          state.circuitBroken = true;
          state.settledOutcome = 'failed';
          return this.emitDecision(state, {
            threadId: state.threadId,
            dispatchId: state.dispatchId,
            action: 'escalate',
            severity: 'high',
            reason: stallReason,
            allowWriteRedispatch: false,
            attempt: state.breakerTriggers,
            liveness,
            failedFingerprints: [...state.failedFingerprints],
            diagnosticPrompt: `反打转熔断升级：同一派发持续出现相同错误或树快照乒乓回退（${stallReason}），已挂起并上报协调器。`,
            decidedAtMs: atMs,
          });
        }
        return null;
      }
    }
  }

  /**
   * Synchronizes persisted thread signals from SQLite without discarding
   * live in-memory stopwatch pause conditions or unsettled turn-stop traps.
   */
  syncObservedSignals(
    threadId: string,
    signals: ObservedSignalSync,
  ): SupervisedThreadSnapshot {
    const atMs = signals.atMs ?? this.clock();
    const state = this.ensureState(threadId, signals.dispatchId ?? null, atMs);
    if (signals.liveness) {
      state.processLiveness = signals.liveness;
    }
    if (
      typeof signals.retriesUsed === 'number' &&
      signals.retriesUsed > state.resumeAttempts
    ) {
      state.resumeAttempts = signals.retriesUsed;
    }
    if (
      typeof signals.consecutiveFailures === 'number' &&
      signals.consecutiveFailures > state.consecutiveSameFailure
    ) {
      state.consecutiveSameFailure = signals.consecutiveFailures;
    }
    if (signals.hasManagedSubprocess !== undefined) {
      state.hasManagedSubprocess = signals.hasManagedSubprocess;
    }
    if (signals.inGroupRestWindow !== undefined) {
      state.inGroupRestWindow = signals.inGroupRestWindow;
    }

    const dbPaused =
      Boolean(signals.hasActiveToolOrTerminal) ||
      Boolean(signals.hasPendingApproval) ||
      Boolean(signals.hasPendingQuestion);

    if (
      !signals.hasActiveToolOrTerminal &&
      state.processLiveness === 'exited' &&
      state.activeToolCallIds.size > 0
    ) {
      state.activeToolCallIds.clear();
    }

    if (
      signals.status === 'done' ||
      signals.status === 'ready' ||
      signals.status === 'archived'
    ) {
      this.transition({
        threadId,
        dispatchId: state.dispatchId,
        edge: 'worker_settled',
        atMs,
      });
      return this.buildSnapshot(state, atMs);
    }

    if (signals.hasPendingApproval && state.openApprovals === 0) {
      this.pauseStopwatch(state, atMs);
      state.phase = 'waiting_approval';
    } else if (signals.hasPendingQuestion && state.openQuestions === 0) {
      this.pauseStopwatch(state, atMs);
      if (state.phase !== 'waiting_approval') state.phase = 'waiting_answer';
    } else if (
      signals.hasActiveToolOrTerminal &&
      state.activeToolCallIds.size === 0
    ) {
      this.pauseStopwatch(state, atMs);
      if (
        state.phase !== 'waiting_approval' &&
        state.phase !== 'waiting_answer'
      ) {
        state.phase = 'working_tool';
      }
    } else if (
      !dbPaused &&
      signals.status === 'running' &&
      state.phase === 'queued' &&
      typeof signals.lastProgressAtMs === 'number' &&
      Number.isFinite(signals.lastProgressAtMs)
    ) {
      state.phase = 'working_model';
      state.sessionPresence = 'present';
      state.modelSilenceMs = 0;
      state.modelSilenceStartedAtMs = signals.lastProgressAtMs;
    } else if (
      !dbPaused &&
      signals.status === 'running' &&
      state.phase === 'working_model' &&
      state.activeToolCallIds.size === 0 &&
      state.openApprovals === 0 &&
      state.openQuestions === 0 &&
      state.modelSilenceStartedAtMs === null &&
      typeof signals.lastProgressAtMs === 'number' &&
      Number.isFinite(signals.lastProgressAtMs)
    ) {
      state.modelSilenceStartedAtMs = signals.lastProgressAtMs;
    } else if (
      !dbPaused &&
      signals.status === 'running' &&
      state.activeToolCallIds.size === 0 &&
      state.openApprovals === 0 &&
      state.openQuestions === 0 &&
      (state.phase === 'working_tool' ||
        state.phase === 'waiting_approval' ||
        state.phase === 'waiting_answer')
    ) {
      state.phase = 'working_model';
      state.modelSilenceMs = 0;
      state.modelSilenceStartedAtMs = atMs;
    }

    state.updatedAtMs = atMs;
    return this.buildSnapshot(state, atMs);
  }

  evaluateThread(
    threadId: string,
    nowMs = this.clock(),
    silenceTimeoutOverrideMs?: number,
  ): SupervisorDecision | null {
    const state = this.threads.get(threadId);
    if (!state || state.phase === 'settled') return null;

    if (
      state.unsettledQuietDeadlineMs !== null &&
      nowMs >= state.unsettledQuietDeadlineMs
    ) {
      this.clearQuietTimer(threadId);
      state.unsettledQuietDeadlineMs = null;
      if (this.computeIsDeliberateRest(state)) {
        return null;
      }
      state.phase = 'stalled_or_lost';
      state.lastStallReason = 'unsettled_turn_stop';
      const liveness = this.resolveLiveness(state, nowMs);
      return this.buildStallDecision(
        state,
        liveness,
        'unsettled_turn_stop',
        nowMs,
      );
    }

    const silenceLimit =
      silenceTimeoutOverrideMs ?? state.modelSilenceTimeoutMs;
    if (
      state.phase === 'working_model' &&
      state.modelSilenceStartedAtMs !== null &&
      !this.computeIsDeliberateRest(state)
    ) {
      const silenceMs = this.computeModelSilenceMs(state, nowMs);
      if (silenceMs > silenceLimit) {
        this.pauseStopwatch(state, nowMs);
        state.phase = 'stalled_or_lost';
        state.lastStallReason = 'model_silence_timeout';
        const liveness = this.resolveLiveness(state, nowMs);
        return this.buildStallDecision(
          state,
          liveness,
          'model_silence_timeout',
          nowMs,
        );
      }
    }

    return null;
  }

  evaluateAll(
    nowMs = this.clock(),
    silenceTimeoutOverrideMs?: number,
  ): readonly SupervisorDecision[] {
    const decisions: SupervisorDecision[] = [];
    for (const threadId of this.threads.keys()) {
      const decision = this.evaluateThread(
        threadId,
        nowMs,
        silenceTimeoutOverrideMs,
      );
      if (decision) decisions.push(decision);
    }
    return decisions;
  }

  private buildStallDecision(
    state: ThreadState,
    liveness: ProcessLivenessVerdict,
    reason: SupervisorStallReason,
    atMs: number,
  ): SupervisorDecision {
    if (liveness === 'unverifiable') {
      return this.emitDecision(state, {
        threadId: state.threadId,
        dispatchId: state.dispatchId,
        action: 'escalate',
        severity: 'high',
        reason: 'unverifiable_process_liveness',
        allowWriteRedispatch: false,
        attempt: state.resumeAttempts,
        liveness,
        diagnosticPrompt: `进程活性无法核验（unverifiable），严禁重派新写线程覆写工作树，已触发高优升级（${reason}）。`,
        decidedAtMs: atMs,
      });
    }

    if (
      liveness === 'exited' &&
      !state.circuitBroken &&
      state.resumeAttempts < this.maxAutoResumeAttempts
    ) {
      state.resumeAttempts += 1;
      return this.emitDecision(state, {
        threadId: state.threadId,
        dispatchId: state.dispatchId,
        action: 'resume',
        severity: 'normal',
        reason,
        allowWriteRedispatch: false,
        attempt: state.resumeAttempts,
        liveness,
        diagnosticPrompt:
          reason === 'unsettled_turn_stop'
            ? '检测到上一回合未调用 worker_done/worker_escalate 即提前结束，且原进程已确认退出。请保留原绑定与工作树原位续跑一次，完成后务必提交结构化结算回执。'
            : '检测到模型静默超时且原进程已确认退出。请保留原绑定与工作树原位续跑一次并回报真实进展。',
        decidedAtMs: atMs,
      });
    }

    if (liveness === 'exited') {
      state.settledOutcome = 'failed';
    }
    return this.emitDecision(state, {
      threadId: state.threadId,
      dispatchId: state.dispatchId,
      action: 'escalate',
      severity: 'high',
      reason: state.circuitBroken
        ? 'circuit_broken'
        : state.resumeAttempts >= this.maxAutoResumeAttempts
          ? 'resume_budget_exhausted'
          : reason,
      allowWriteRedispatch: false,
      attempt: state.resumeAttempts,
      liveness,
      diagnosticPrompt: `线程已进入 stalled_or_lost（${reason}，liveness=${liveness}，已用自动恢复 ${state.resumeAttempts}/${this.maxAutoResumeAttempts}），需协调器或人工接管。`,
      decidedAtMs: atMs,
    });
  }

  /**
   * Authoritative recovery policy shared with HeartbeatWatchdog.
   * Allows bound tasks with confirmed exited liveness up to 1 in-place resume
   * while strictly forbidding write redispatch when liveness is unverifiable.
   */
  decideRecovery(
    threadId: string,
    input: RecoveryPolicyInput,
  ): SupervisorDecision {
    const atMs = input.atMs ?? this.clock();
    const state = this.ensureState(threadId, null, atMs);
    state.processLiveness = input.liveness;
    const persistedRetries = input.retriesUsed ?? 0;
    const hasPendingAuthorizedResume =
      state.lastDecision?.action === 'resume' &&
      state.lastDecision.attempt > persistedRetries &&
      state.resumeAttempts <= this.maxAutoResumeAttempts;
    const retriesUsed = hasPendingAuthorizedResume
      ? persistedRetries
      : Math.max(state.resumeAttempts, persistedRetries);
    const reason = input.reason ?? state.lastStallReason ?? 'worker_stalled';

    if (input.liveness === 'unverifiable') {
      return this.emitDecision(state, {
        threadId,
        dispatchId: state.dispatchId,
        action: 'escalate',
        severity: 'high',
        reason: 'unverifiable_process_liveness',
        allowWriteRedispatch: false,
        attempt: retriesUsed,
        liveness: 'unverifiable',
        diagnosticPrompt:
          '线程进程活性为 unverifiable，严禁自动重派新写线程，已直接高优升级通知协调器与人工核查。',
        decidedAtMs: atMs,
      });
    }

    if (input.budgetExhaustedReason) {
      return this.emitDecision(state, {
        threadId,
        dispatchId: state.dispatchId,
        action: 'escalate',
        severity: 'high',
        reason: input.budgetExhaustedReason,
        allowWriteRedispatch: false,
        attempt: retriesUsed,
        liveness: input.liveness,
        diagnosticPrompt: `绑定任务编码预算已受限（${input.budgetExhaustedReason}），跳过自动原位续跑并直接高优上报。`,
        decidedAtMs: atMs,
      });
    }

    if (
      input.settledDispatch ||
      input.managedDraft ||
      input.hasOperation ||
      input.repeatedFailure ||
      state.circuitBroken
    ) {
      return this.emitDecision(state, {
        threadId,
        dispatchId: state.dispatchId,
        action: 'escalate',
        severity: 'high',
        reason:
          input.repeatedFailure || state.circuitBroken
            ? 'repeated_error_fingerprint'
            : input.settledDispatch
              ? 'settled_dispatch'
              : reason,
        allowWriteRedispatch: false,
        attempt: retriesUsed,
        liveness: input.liveness,
        diagnosticPrompt:
          input.repeatedFailure || state.circuitBroken
            ? '线程连续出现重复故障或已触发熔断，暂停自动重试并上报。'
            : '线程当前不满足安全自动恢复条件，已上报协调器与收件箱。',
        decidedAtMs: atMs,
      });
    }

    if (
      input.liveness === 'exited' &&
      retriesUsed < this.maxAutoResumeAttempts
    ) {
      state.resumeAttempts = Math.max(state.resumeAttempts, retriesUsed + 1);
      return this.emitDecision(state, {
        threadId,
        dispatchId: state.dispatchId,
        action: 'resume',
        severity: 'normal',
        reason,
        allowWriteRedispatch: false,
        attempt: state.resumeAttempts,
        liveness: 'exited',
        diagnosticPrompt: input.boundTask
          ? '原进程已确认退出，保留原任务绑定与授权范围原位续跑一次，完成后必须提交验证回执或上报阻塞。'
          : '根据原始授权原位重试上一项未完成的操作一次。',
        decidedAtMs: atMs,
      });
    }

    if (
      !input.boundTask &&
      !input.managedDraft &&
      input.hasCheckpoint &&
      input.liveness === 'exited'
    ) {
      return this.emitDecision(state, {
        threadId,
        dispatchId: state.dispatchId,
        action: 'rollback',
        severity: 'normal',
        reason: 'checkpoint_rollback',
        allowWriteRedispatch: false,
        attempt: retriesUsed,
        liveness: 'exited',
        diagnosticPrompt: '恢复到已验证的线程检查点，保留原候选。',
        decidedAtMs: atMs,
      });
    }

    return this.emitDecision(state, {
      threadId,
      dispatchId: state.dispatchId,
      action: 'escalate',
      severity: 'high',
      reason:
        retriesUsed >= this.maxAutoResumeAttempts
          ? 'resume_budget_exhausted'
          : reason,
      allowWriteRedispatch: false,
      attempt: retriesUsed,
      liveness: input.liveness,
      diagnosticPrompt:
        '自动原位恢复次数已耗尽或进程状态不可安全重入，已高优升级等待介入。',
      decidedAtMs: atMs,
    });
  }

  getSnapshot(
    threadId: string,
    nowMs = this.clock(),
  ): SupervisedThreadSnapshot | null {
    const state = this.threads.get(threadId);
    return state ? this.buildSnapshot(state, nowMs) : null;
  }

  listSnapshots(nowMs = this.clock()): readonly SupervisedThreadSnapshot[] {
    return Array.from(this.threads.values()).map(state =>
      this.buildSnapshot(state, nowMs),
    );
  }

  getDiagnostics(nowMs = this.clock()): SupervisorDiagnostics {
    const threads = this.listSnapshots(nowMs);
    let activeCount = 0;
    let workingToolCount = 0;
    let waitingHumanCount = 0;
    let settledCount = 0;
    let stalledCount = 0;
    for (const t of threads) {
      if (isActiveSupervisedPhase(t.phase)) activeCount += 1;
      if (t.phase === 'working_tool') workingToolCount += 1;
      if (t.phase === 'waiting_approval' || t.phase === 'waiting_answer')
        waitingHumanCount += 1;
      if (t.phase === 'settled') settledCount += 1;
      if (t.phase === 'stalled_or_lost') stalledCount += 1;
    }
    return {
      evaluatedAtMs: nowMs,
      totalTracked: threads.length,
      activeCount,
      workingToolCount,
      waitingHumanCount,
      settledCount,
      stalledCount,
      threads,
    };
  }

  forget(threadId: string): void {
    this.clearQuietTimer(threadId);
    this.threads.delete(threadId);
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.quietTimers.values()) {
      clearTimeout(timer);
    }
    this.quietTimers.clear();
  }
}
