import type {BackgroundTaskRecord} from '../../shared/v4-types.ts';

interface TrackedTask {
  record: BackgroundTaskRecord;
  stopHandler?: () => void;
}

const MAX_TASKS_PER_SESSION = 64;
const MAX_OUTPUT_TAIL_CHARS = 8_000;

export class BackgroundTaskRegistry {
  private readonly sessions = new Map<string, Map<string, TrackedTask>>();
  private readonly listeners = new Set<
    (sessionId: string, task: BackgroundTaskRecord) => void
  >();

  subscribe(
    listener: (sessionId: string, task: BackgroundTaskRecord) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(sessionId: string, task: BackgroundTaskRecord): void {
    for (const listener of this.listeners) {
      try {
        listener(sessionId, task);
      } catch {
        // Isolate subscriber errors so registry state remains intact.
      }
    }
  }

  upsert(
    task: BackgroundTaskRecord,
    stopHandler?: () => void,
  ): BackgroundTaskRecord {
    let bucket = this.sessions.get(task.sessionId);
    if (!bucket) {
      bucket = new Map();
      this.sessions.set(task.sessionId, bucket);
    }
    const existing = bucket.get(task.id);
    const normalized: BackgroundTaskRecord = {
      ...existing?.record,
      ...task,
      outputTail:
        task.outputTail !== undefined
          ? task.outputTail.slice(-MAX_OUTPUT_TAIL_CHARS)
          : existing?.record.outputTail,
    };
    bucket.set(task.id, {
      record: normalized,
      stopHandler: stopHandler ?? existing?.stopHandler,
    });
    if (bucket.size > MAX_TASKS_PER_SESSION) {
      const oldestKey = bucket.keys().next().value;
      if (oldestKey && oldestKey !== task.id) {
        bucket.delete(oldestKey);
      }
    }
    this.emit(task.sessionId, normalized);
    return normalized;
  }

  list(sessionId: string): readonly BackgroundTaskRecord[] {
    const bucket = this.sessions.get(sessionId);
    if (!bucket) return [];
    return [...bucket.values()]
      .map(entry => entry.record)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  stop(sessionId: string, taskId: string): BackgroundTaskRecord | null {
    const bucket = this.sessions.get(sessionId);
    const tracked = bucket?.get(taskId);
    if (!tracked) return null;
    if (tracked.stopHandler) {
      try {
        tracked.stopHandler();
      } catch {
        // Ignore already-exited child process errors.
      }
    }
    const updated: BackgroundTaskRecord = {
      ...tracked.record,
      status: 'stopped',
      endedAt: new Date().toISOString(),
    };
    tracked.record = updated;
    tracked.stopHandler = undefined;
    this.emit(sessionId, updated);
    return updated;
  }
}
