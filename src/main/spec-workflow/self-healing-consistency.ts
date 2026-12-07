import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {resolveCustomSpecRoot} from './brownfield-onboarder.ts';

export interface CrossChangeCollision {
  readonly kind: 'duplicate_req_id' | 'overlapping_capability';
  readonly key: string;
  readonly changeIds: readonly string[];
  readonly detail: string;
}

export interface TierBProjectConsistencyReport {
  readonly ok: boolean;
  readonly activeChanges: readonly string[];
  readonly collisions: readonly CrossChangeCollision[];
  readonly durationMs: number;
}

/**
 * Tier B (Project-wide, 0-token, <50ms): scans all active changes/*
 * to catch cross-thread REQ-ID & capability collisions with Windows lowercase normalization.
 */
export function runTierBProjectConsistency(
  workspacePath: string,
): TierBProjectConsistencyReport {
  const started = Date.now();
  const specRoot = resolveCustomSpecRoot(workspacePath);
  const changesDir = join(workspacePath, specRoot, 'changes');
  if (!existsSync(changesDir)) {
    return {
      ok: true,
      activeChanges: [],
      collisions: [],
      durationMs: Date.now() - started,
    };
  }

  const activeChanges = readdirSync(changesDir, {withFileTypes: true})
    .filter(d => d.isDirectory())
    .map(d => d.name);

  const reqOwners = new Map<string, Set<string>>();
  const capOwners = new Map<string, Set<string>>();

  for (const changeId of activeChanges) {
    const prdPath = join(changesDir, changeId, 'prd.md');
    if (existsSync(prdPath)) {
      const text = readFileSync(prdPath, 'utf8');
      const matches = text.match(/\bREQ-[A-Za-z0-9_-]+\b/g) ?? [];
      for (const reqId of new Set(matches)) {
        const key = reqId.toUpperCase();
        const set = reqOwners.get(key) ?? new Set<string>();
        set.add(changeId);
        reqOwners.set(key, set);
      }
    }
    const specsDir = join(changesDir, changeId, 'specs');
    if (existsSync(specsDir)) {
      for (const ent of readdirSync(specsDir, {withFileTypes: true})) {
        if (!ent.isDirectory()) continue;
        const capKey = ent.name.toLowerCase();
        const set = capOwners.get(capKey) ?? new Set<string>();
        set.add(changeId);
        capOwners.set(capKey, set);
      }
    }
  }

  const collisions: CrossChangeCollision[] = [];
  for (const [reqId, owners] of reqOwners.entries()) {
    if (owners.size > 1) {
      const list = [...owners];
      collisions.push({
        kind: 'duplicate_req_id',
        key: reqId,
        changeIds: list,
        detail: `REQ-ID ${reqId} 同时出现在多个活跃变更包中：${list.join(', ')}`,
      });
    }
  }
  for (const [cap, owners] of capOwners.entries()) {
    if (owners.size > 1) {
      const list = [...owners];
      collisions.push({
        kind: 'overlapping_capability',
        key: cap,
        changeIds: list,
        detail: `能力目录 specs/${cap}/ 在多个活跃变更包并行修改：${list.join(', ')}`,
      });
    }
  }

  return {
    ok: collisions.length === 0,
    activeChanges,
    collisions,
    durationMs: Date.now() - started,
  };
}

export interface IncrementalInvalidationTask {
  readonly taskId: string;
  readonly reqIds: readonly string[];
  readonly deps: readonly string[];
}

export interface IncrementalInvalidationPlan {
  readonly greenCutoffTaskIds: readonly string[];
  readonly pausedOnSpecTaskIds: readonly string[];
  readonly abortedScopeCutTaskIds: readonly string[];
}

/**
 * Computes minimal affected subgraph when specific REQ-IDs are modified or removed.
 * Unrelated REQ lanes stay green (Early Cutoff).
 */
export function computeIncrementalInvalidation(input: {
  readonly tasks: readonly IncrementalInvalidationTask[];
  readonly modifiedReqIds: readonly string[];
  readonly removedReqIds: readonly string[];
}): IncrementalInvalidationPlan {
  const modSet = new Set(input.modifiedReqIds.map(r => r.toUpperCase()));
  const remSet = new Set(input.removedReqIds.map(r => r.toUpperCase()));

  const aborted = new Set<string>();
  const paused = new Set<string>();

  for (const task of input.tasks) {
    const reqs = task.reqIds.map(r => r.toUpperCase());
    if (reqs.some(r => remSet.has(r))) {
      aborted.add(task.taskId);
    } else if (reqs.some(r => modSet.has(r))) {
      paused.add(task.taskId);
    }
  }

  // Propagate downstream dependency invalidation
  let changed = true;
  while (changed) {
    changed = false;
    for (const task of input.tasks) {
      if (aborted.has(task.taskId) || paused.has(task.taskId)) continue;
      if (task.deps.some(d => aborted.has(d) || paused.has(d))) {
        paused.add(task.taskId);
        changed = true;
      }
    }
  }

  const green = input.tasks
    .map(t => t.taskId)
    .filter(id => !aborted.has(id) && !paused.has(id));

  return {
    greenCutoffTaskIds: green,
    pausedOnSpecTaskIds: [...paused],
    abortedScopeCutTaskIds: [...aborted],
  };
}
