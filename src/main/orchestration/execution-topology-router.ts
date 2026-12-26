import {independentVendors, stalledWorker} from '../daemon/runtime-watchdog.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {MAX_GROUP_CONCURRENT_TURNS} from '../../shared/bot-group.ts';
import {randomUUID} from 'node:crypto';
import {scopesOverlap as topologyScopesOverlap} from '../core/glob-scope.ts';
import {ForgeError} from '../../shared/errors.ts';

export type ExecutionTopology =
  | 'readonly_fanout'
  | 'single_architect'
  | 'single_persistent'
  | 'isolated_fanout'
  | 'independent_council'
  | 'multi_vendor_meeting';
export interface TopologyLimits {
  activeThreads: number;
  subagentsPerThread: number;
  globalWorkers: number;
}
export function topologyLimits(): TopologyLimits {
  function read(key: string, fallback: number) {
    const num = Number(process.env[key] ?? fallback);
    return Number.isSafeInteger(num) && num >= 1 ? num : fallback;
  }
  return {
    activeThreads: read('MAX_ACTIVE_THREADS', 4),
    subagentsPerThread: read(
      'MAX_SUBAGENTS_PER_THREAD',
      MAX_GROUP_CONCURRENT_TURNS,
    ),
    globalWorkers: read('MAX_GLOBAL_LIVE_WORKERS', 6),
  };
}
export interface TopologyFacts {
  readonly stage: 'recon' | 'contract' | 'implementation' | 'certification';
  readonly taskKind: string;
  readonly writeIntent: boolean;
  readonly analysisDimensions: readonly string[];
  readonly predictedFiles: readonly string[];
  readonly moduleScopes: readonly (readonly string[])[];
  readonly estimatedModuleSloc: readonly (number | null)[];
  readonly sharedPrivateState: boolean;
  readonly wave: number;
  readonly wave0ContractFrozen: boolean;
  readonly compileReceiptFresh: boolean;
  readonly pendingMergeCandidate: boolean;
  readonly builders: readonly string[];
  readonly reviewers: readonly string[];
  readonly oneWayDoor: boolean;
  readonly workerMode: 'auto' | 'single' | 'fanout';
  readonly mergeConflicts: number;
  readonly integrationTypeFailures: number;
  readonly consecutiveGateFailures: number;
  readonly identicalErrorFingerprints: number;
  readonly contextRatio: number | null;
  readonly compactedWithoutProgress: boolean;
  readonly requestedWorkers: number;
  readonly limits: TopologyLimits;
  readonly activeThreads: number;
  readonly threadWorkers: number;
  readonly liveWorkers: number;
  readonly operation?: 'spawn_thread' | 'run';
  readonly conflictingModules?: readonly string[];
}
export interface TopologyDecision {
  readonly topology: ExecutionTopology;
  readonly desiredWorkers: number;
  readonly admitted: number;
  readonly queued: boolean;
  readonly reasonCodes: readonly string[];
  readonly wave1Unlocked: boolean;
  readonly effect:
    | 'run'
    | 'block_until_freeze'
    | 'serialize_conflicting_subset'
    | 'freeze_and_consult_critic'
    | 'await_independent_vendor';
  readonly independentApproval: false;
  readonly eligibleReviewVendors: readonly string[];
  readonly conflictScopes: readonly string[];
}

export {scopesOverlap as topologyScopesOverlap} from '../core/glob-scope.ts';

export function decideTopology(f: TopologyFacts): TopologyDecision {
  const frozen = f.wave0ContractFrozen && f.compileReceiptFresh;
  const {builders, eligible} = independentVendors(f.builders, f.reviewers);
  const conflictScopes = new Set(f.conflictingModules ?? []);
  for (let i = 0; i < f.moduleScopes.length; i++)
    for (const other of f.moduleScopes.slice(i + 1)) {
      if (topologyScopesOverlap(f.moduleScopes[i]!, other))
        for (const p of [...f.moduleScopes[i]!, ...other])
          conflictScopes.add(p);
    }
  let topology: ExecutionTopology = 'single_persistent';
  let effect: TopologyDecision['effect'] = 'run',
    workers = 1;
  const reasons: string[] = [];
  const rescue =
    f.writeIntent &&
    f.workerMode === 'single' &&
    stalledWorker(
      f.identicalErrorFingerprints,
      f.contextRatio,
      f.compactedWithoutProgress,
    );
  if (rescue) {
    topology = 'independent_council';
    effect = 'freeze_and_consult_critic';
    reasons.push(rescue);
  } else if (
    f.workerMode === 'fanout' &&
    (f.mergeConflicts > 0 || f.integrationTypeFailures > 1)
  ) {
    effect = 'serialize_conflicting_subset';
    reasons.push(
      f.mergeConflicts ? 'git_merge_conflict' : 'integration_type_failures',
    );
  } else if (f.consecutiveGateFailures >= 2 || f.oneWayDoor) {
    topology = 'multi_vendor_meeting';
    workers = Math.max(3, Math.min(4, f.requestedWorkers));
    reasons.push(f.oneWayDoor ? 'one_way_door' : 'consecutive_gate_failures');
  } else if (f.pendingMergeCandidate || f.stage === 'certification') {
    topology = 'independent_council';
    workers = Math.max(2, Math.min(3, f.requestedWorkers));
    reasons.push('merge_candidate');
    if (!builders.length) effect = 'await_independent_vendor';
  } else if (f.stage === 'contract' || f.wave === 0) {
    topology = 'single_architect';
    reasons.push('shared_contract');
  } else if (!f.writeIntent && new Set(f.analysisDimensions).size >= 2) {
    topology = 'readonly_fanout';
    workers = Math.max(2, Math.min(4, new Set(f.analysisDimensions).size));
    reasons.push('independent_read_dimensions');
  } else if (f.writeIntent && f.wave >= 1 && !frozen) {
    topology = 'single_architect';
    effect = 'block_until_freeze';
    reasons.push('missing_fresh_wave0_compile');
  } else if (
    f.predictedFiles.length <= 4 ||
    f.sharedPrivateState ||
    ['bugfix', 'protocol_core', 'refactor', 'db_migration'].includes(f.taskKind)
  ) {
    reasons.push(
      f.sharedPrivateState
        ? 'shared_private_state'
        : f.predictedFiles.length <= 4
          ? 'small_file_domain'
          : 'coupled_task_kind',
    );
  } else if (conflictScopes.size || f.moduleScopes.length < 2) {
    reasons.push(
      conflictScopes.size ? 'overlapping_write_scopes' : 'single_module',
    );
  } else if (
    f.writeIntent &&
    f.moduleScopes.length === f.estimatedModuleSloc.length &&
    f.estimatedModuleSloc.every(n => n !== null && n >= 150 && n <= 450)
  ) {
    topology = 'isolated_fanout';
    workers = Math.max(2, Math.min(4, f.moduleScopes.length));
    reasons.push('frozen_disjoint_bounded_modules');
  } else reasons.push('insufficient_module_evidence');
  // Eligibility does not grant a verdict. Successful independent reviews are persisted separately.
  const blocked =
    effect === 'await_independent_vendor' ||
    effect === 'block_until_freeze' ||
    (effect === 'freeze_and_consult_critic' && !builders.length);
  const hasThreadRoom =
    f.operation !== 'spawn_thread' || f.activeThreads < f.limits.activeThreads;
  const admitted =
    blocked || !hasThreadRoom
      ? 0
      : Math.max(
          0,
          Math.min(
            workers,
            f.limits.subagentsPerThread - f.threadWorkers,
            f.limits.globalWorkers - f.liveWorkers,
          ),
        );
  const queued = !blocked && admitted < workers;
  if (queued)
    reasons.push(hasThreadRoom ? 'worker_capacity' : 'thread_capacity');
  return {
    topology,
    desiredWorkers: workers,
    admitted,
    queued,
    reasonCodes: reasons,
    wave1Unlocked: frozen,
    effect,
    independentApproval: false,
    eligibleReviewVendors: eligible,
    conflictScopes: [...conflictScopes].sort(),
  };
}

interface Waiter {
  nativeWriter?: string;
  amount: number;
  threadId: string;
  priority: number;
  sequence: number;
  signal?: AbortSignal;
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  abort: () => void;
}
export class ExecutionTopologyBudget {
  private readonly shutdown = new AbortController();
  private live = 0;
  private sequence = 0;
  private byThread = new Map<string, number>();
  private waiters: Waiter[] = [];
  private readonly writers = new Set<string>();
  readonly limits: TopologyLimits;
  constructor(limits = topologyLimits()) {
    this.limits = limits;
  }
  snapshot(threadId: string) {
    return {
      liveWorkers: this.live,
      threadWorkers: this.byThread.get(threadId) ?? 0,
      queued: this.waiters.length,
    };
  }
  acquire(
    threadId: string,
    priority: number,
    signal?: AbortSignal,
    amount = 1,
    nativeWriter?: string,
  ): Promise<() => void> {
    if (
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      amount >
        Math.min(this.limits.globalWorkers, this.limits.subagentsPerThread)
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        '该组 Worker 数超过可用预算。',
        400,
      );
    if (this.isClosed || signal?.aborted)
      return Promise.reject(new ForgeError('CONFLICT', '调度已取消。', 409));
    return new Promise((resolve, reject) => {
      const ticket: Waiter = {
        nativeWriter,
        amount,
        threadId,
        priority,
        sequence: this.sequence++,
        resolve,
        reject,
        signal,
        abort: () => {
          this.waiters = this.waiters.filter(w => w !== ticket);
          reject(new ForgeError('CONFLICT', '排队期间调度已取消。', 409));
          this.drain();
        },
      };
      this.waiters.push(ticket);
      signal?.addEventListener('abort', ticket.abort, {once: true});
      this.drain();
    });
  }
  get shutdownSignal(): AbortSignal {
    return this.shutdown.signal;
  }
  get isClosed() {
    return this.shutdownSignal.aborted;
  }
  close() {
    this.shutdown.abort();
    for (const waiter of this.waiters.splice(0)) {
      waiter.signal?.removeEventListener('abort', waiter.abort);
      waiter.reject(new ForgeError('CONFLICT', '运行时已停止。', 409));
    }
  }
  private drain() {
    this.waiters.sort(
      (a, b) => a.priority - b.priority || a.sequence - b.sequence,
    );
    while (this.live < this.limits.globalWorkers) {
      const index = this.waiters.findIndex(
        w =>
          (!w.nativeWriter || !this.writers.has(w.nativeWriter)) &&
          this.live + w.amount <= this.limits.globalWorkers &&
          (this.byThread.get(w.threadId) ?? 0) + w.amount <=
            this.limits.subagentsPerThread,
      );
      if (index < 0) return;
      const ticket = this.waiters.splice(index, 1)[0]!;
      ticket.signal?.removeEventListener('abort', ticket.abort);
      if (ticket.nativeWriter) this.writers.add(ticket.nativeWriter);
      this.live += ticket.amount;
      this.byThread.set(
        ticket.threadId,
        (this.byThread.get(ticket.threadId) ?? 0) + ticket.amount,
      );
      let released = false;
      ticket.resolve(() => {
        if (released) return;
        released = true;
        if (ticket.nativeWriter) this.writers.delete(ticket.nativeWriter);
        this.live -= ticket.amount;
        const n = this.byThread.get(ticket.threadId)! - ticket.amount;
        if (n) this.byThread.set(ticket.threadId, n);
        else this.byThread.delete(ticket.threadId);
        this.drain();
      });
    }
  }
}
const sessions = new WeakMap<ForgeStore, ExecutionTopologyBudget>();
export function executionBudget(store: ForgeStore) {
  let budget = sessions.get(store);
  if (!budget) {
    budget = new ExecutionTopologyBudget();
    sessions.set(store, budget);
  }
  return budget;
}
export function topologyDecisionId() {
  return 'route-' + randomUUID();
}
