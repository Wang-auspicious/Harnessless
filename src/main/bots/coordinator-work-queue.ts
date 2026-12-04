import {scopesOverlap} from '../core/glob-scope.ts';

export interface CoordinatorWriteScope {
  readonly repository: string;
  readonly paths: readonly string[];
}

interface PendingWork {
  readonly slots: number;
  scope: CoordinatorWriteScope | null | undefined;
  readonly start: () => void;
}

const WORKER_LIMIT = 3;

function conflicts(
  left: CoordinatorWriteScope,
  right: CoordinatorWriteScope | null | undefined,
): boolean {
  return (
    !!right &&
    left.repository === right.repository &&
    scopesOverlap(left.paths, right.paths)
  );
}

export class CoordinatorWorkQueue {
  private readonly waiting: PendingWork[] = [];
  private readonly active = new Set<PendingWork>();
  private usedSlots = 0;

  run<T>(
    slots: number,
    operation: () => Promise<T>,
    writeScope?: Promise<CoordinatorWriteScope>,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const job: PendingWork = {
        slots,
        scope: writeScope ? undefined : null,
        start: () => {
          void Promise.resolve()
            .then(operation)
            .then(resolve, reject)
            .finally(() => {
              this.active.delete(job);
              this.usedSlots -= job.slots;
              this.startReadyWork();
            });
        },
      };
      this.waiting.push(job);
      if (writeScope) {
        void writeScope.then(
          scope => {
            job.scope = scope;
            this.startReadyWork();
          },
          error => {
            this.waiting.splice(this.waiting.indexOf(job), 1);
            reject(error);
            this.startReadyWork();
          },
        );
      }
      this.startReadyWork();
    });
  }

  private startReadyWork(): void {
    const earlierScopes: CoordinatorWriteScope[] = [];
    for (let index = 0; index < this.waiting.length;) {
      const job = this.waiting[index]!;
      if (job.scope === undefined) break; // Resolve repository aliases in arrival order.
      if (job.scope) {
        const scope = job.scope;
        if (
          earlierScopes.some(earlier => conflicts(scope, earlier)) ||
          [...this.active].some(active => conflicts(scope, active.scope))
        ) {
          earlierScopes.push(scope);
          index++;
          continue;
        }
      }
      // Retain capacity for the first eligible batch, even if a smaller one would fit.
      if (this.usedSlots + job.slots > WORKER_LIMIT) break;
      this.waiting.splice(index, 1);
      this.active.add(job);
      this.usedSlots += job.slots;
      job.start();
    }
  }
}
