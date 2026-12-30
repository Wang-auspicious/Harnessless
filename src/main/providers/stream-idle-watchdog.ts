export type WatchdogStopReason = 'idle_timeout' | 'hard_timeout' | 'aborted';

let suspendedAt: number | undefined;
let completedSleepMs = 0;

export function recordWorkerPower(event: 'suspend' | 'resume') {
  if (event === 'suspend') suspendedAt ??= performance.now();
  else if (suspendedAt !== undefined) {
    completedSleepMs += performance.now() - suspendedAt;
    suspendedAt = undefined;
  }
}

export interface StreamIdleWatchdogOptions {
  readonly idleTimeoutMs: number;
  readonly hardCeilingMs?: number;
  readonly workerClock?: boolean;
  readonly signal?: AbortSignal;
  readonly onTimeout?: (reason: 'idle_timeout' | 'hard_timeout') => void;
  readonly onAbort?: (reason: unknown) => void;
}

export interface StreamIdleWatchdog {
  readonly signal: AbortSignal;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly stopReason: WatchdogStopReason | null;
  touch(): void;
  setExecuting(active: boolean): void;
  pause(): void;
  resume(): void;
  dispose(): void;
}

export function createStreamIdleWatchdog(
  options: StreamIdleWatchdogOptions,
): StreamIdleWatchdog {
  const idleTimeoutMs = Math.max(1, Math.floor(options.idleTimeoutMs));
  const hardCeilingMs =
    options.hardCeilingMs !== undefined
      ? Math.max(1, Math.floor(options.hardCeilingMs))
      : undefined;

  const controller = new AbortController();
  let stopReason: WatchdogStopReason | null = null;
  let disposed = false;
  let paused = false;
  let executing = false;
  let remaining = hardCeilingMs;
  const now = () =>
    options.workerClock
      ? (suspendedAt ?? performance.now()) - completedSleepMs
      : performance.now();
  let resumedAt = now();
  const armCeiling = () => {
    if (remaining === undefined) return;
    resumedAt = now();
    hardTimer = schedule('hard_timeout', remaining);
  };
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let hardTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = (): void => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    if (hardTimer !== undefined) {
      clearTimeout(hardTimer);
      hardTimer = undefined;
    }
  };

  const onExternalAbort = (): void => {
    triggerAbort(options.signal?.reason);
  };

  const detachExternalSignal = (): void => {
    options.signal?.removeEventListener('abort', onExternalAbort);
  };

  const triggerAbort = (reason: unknown): void => {
    if (disposed || stopReason !== null) return;
    stopReason = 'aborted';
    clearTimers();
    detachExternalSignal();
    const abortError =
      reason !== undefined ? reason : new DOMException('Aborted', 'AbortError');
    if (!controller.signal.aborted) {
      controller.abort(abortError);
    }
    options.onAbort?.(abortError);
  };

  const triggerTimeout = (reason: 'idle_timeout' | 'hard_timeout'): void => {
    if (disposed || stopReason !== null) return;
    stopReason = reason;
    clearTimers();
    detachExternalSignal();
    const msg =
      reason === 'idle_timeout'
        ? `Stream idle timeout after ${idleTimeoutMs}ms`
        : `Request hard ceiling exceeded after ${hardCeilingMs}ms`;
    const err = new DOMException(msg, 'TimeoutError');
    if (!controller.signal.aborted) {
      controller.abort(err);
    }
    options.onTimeout?.(reason);
  };

  function schedule(reason: 'idle_timeout' | 'hard_timeout', ms: number) {
    const deadline = now() + ms;
    const check = () => {
      if ((reason === 'idle_timeout' ? idleTimer : hardTimer) !== timer) return;
      const left = deadline - (performance.now() - completedSleepMs);
      if (!options.workerClock || left <= 0) return triggerTimeout(reason);
      timer = arm(left);
      if (reason === 'idle_timeout') idleTimer = timer;
      else hardTimer = timer;
    };
    const arm = (delay: number) => {
      const next = setTimeout(
        () => {
          // A queued resume may arrive after the overdue timer. Credit only paired events.
          if (options.workerClock && suspendedAt !== undefined)
            setImmediate(check);
          else check();
        },
        Math.max(1, Math.ceil(delay)),
      );
      next.unref?.();
      return next;
    };
    let timer = arm(ms);
    return timer;
  }

  const armIdleTimer = (): void => {
    if (disposed || stopReason !== null || paused || executing) return;
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = schedule('idle_timeout', idleTimeoutMs);
  };

  if (options.signal?.aborted) {
    stopReason = 'aborted';
    const abortError =
      options.signal.reason !== undefined
        ? options.signal.reason
        : new DOMException('Aborted', 'AbortError');
    controller.abort(abortError);
    if (options.onAbort) {
      queueMicrotask(() => {
        if (!disposed) options.onAbort?.(abortError);
      });
    }
  } else {
    options.signal?.addEventListener('abort', onExternalAbort, {once: true});
    armIdleTimer();
    armCeiling();
  }

  return {
    get signal() {
      return controller.signal;
    },
    get timedOut() {
      return stopReason === 'idle_timeout' || stopReason === 'hard_timeout';
    },
    get aborted() {
      return stopReason === 'aborted';
    },
    get stopReason() {
      return stopReason;
    },
    touch: armIdleTimer,
    setExecuting(active) {
      if (executing === active) return;
      executing = active;
      if (active) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
      } else armIdleTimer();
    },
    pause() {
      if (disposed || stopReason !== null || paused) return;
      paused = true;
      if (remaining !== undefined) remaining -= now() - resumedAt;
      clearTimers();
    },
    resume() {
      if (disposed || stopReason !== null || !paused) return;
      paused = false;
      armCeiling();
      armIdleTimer();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimers();
      detachExternalSignal();
    },
  };
}
