import {dirname} from 'node:path';
import {normalizeRepoPath, scopesOverlap} from '../core/glob-scope.ts';
import type {
  ExecutionGroupCardState,
  ExecutionGroupStatus,
  OrchExecutionGroupRecord,
} from './types.ts';

export const DEFAULT_MAX_EXECUTION_GROUP_SIZE = 4;
export const DEFAULT_CONTEXT_ROLLOVER_THRESHOLD = 0.55;

export interface ExecutionGroupPlanTaskInput {
  readonly id: string;
  readonly title: string;
  readonly owner: string;
  readonly stageId?: string;
  readonly deps: readonly string[];
  readonly scope?: readonly string[];
  readonly executionGroupId?: string | null;
  readonly checkpointId?: string | null;
  readonly verifyCommand?: string | null;
  readonly checked?: boolean;
  readonly lineNumber?: number;
  readonly verifier?: string;
  readonly qualityStage?: 'coding' | 'review' | 'system' | 'acceptance' | 'qa';
}

export interface PlannedExecutionGroup<
  T extends ExecutionGroupPlanTaskInput = ExecutionGroupPlanTaskInput,
> {
  readonly id: string;
  readonly ownerBotId: string;
  readonly stageId: string;
  readonly source: 'explicit' | 'auto' | 'single';
  readonly taskIds: readonly string[];
  readonly tasks: readonly T[];
  readonly externalDeps: readonly string[];
  readonly unfinishedExternalDeps: readonly string[];
  readonly unionScope: readonly string[];
}

export type ExecutionGroupPlanningDiagnosticCode =
  | 'cross_owner_split'
  | 'excluded_independent_verification'
  | 'dag_cycle_split'
  | 'missing_owner'
  | 'input_cycle';

export interface ExecutionGroupPlanningDiagnostic {
  readonly code: ExecutionGroupPlanningDiagnosticCode;
  readonly groupId: string | null;
  readonly taskIds: readonly string[];
  readonly reason: string;
}

export interface PlanExecutionGroupsOptions {
  readonly autoGroup?: boolean;
  readonly maxGroupSize?: number;
  readonly completedTaskIds?: ReadonlySet<string>;
}

export interface PlanExecutionGroupsResult<
  T extends ExecutionGroupPlanTaskInput = ExecutionGroupPlanTaskInput,
> {
  readonly groups: readonly PlannedExecutionGroup<T>[];
  readonly taskToGroupId: ReadonlyMap<string, string>;
  readonly diagnostics: readonly ExecutionGroupPlanningDiagnostic[];
  readonly errors: readonly string[];
}

const INDEPENDENT_REVIEW_OWNER_RE =
  /^(?:qa|critic|review|reviewer|verifier|auditor|blind[-_]?review|acceptance)(?:[-_:]|$)|[-_:](?:qa|critic|review|reviewer|verifier|auditor|acceptance)$/i;

const INDEPENDENT_REVIEW_TITLE_RE =
  /(?:独立验收|黑盒验收|黑盒测试|盲审|独立审校|审校|验收评审|验收测试|交叉审校|交叉审查|最终验收|阶段验收|验收|independent\s+(?:review|verification|acceptance)|blind\s+review|black[- ]?box\s+(?:test|testing|verification|acceptance)|final\s+acceptance|qa\s+(?:verification|acceptance|review|sign[- ]?off)|code\s+audit)/i;

export function normalizeExecutionOwner(
  owner: string | null | undefined,
): string {
  return (owner ?? '').trim().toLowerCase();
}

export function isIndependentReviewOrVerificationTask(
  task: Pick<
    ExecutionGroupPlanTaskInput,
    'owner' | 'title' | 'qualityStage' | 'id'
  >,
): boolean {
  if (task.qualityStage && task.qualityStage !== 'coding') {
    return true;
  }
  const owner = normalizeExecutionOwner(task.owner);
  if (owner && INDEPENDENT_REVIEW_OWNER_RE.test(owner)) {
    return true;
  }
  if (INDEPENDENT_REVIEW_TITLE_RE.test(task.title ?? '')) {
    return true;
  }
  if (/^(?:qa|review|audit|accept)[-_.\d]/i.test((task.id ?? '').trim())) {
    return true;
  }
  return false;
}

function normalizedModuleDirs(
  scope: readonly string[] | undefined,
): Set<string> {
  const dirs = new Set<string>();
  if (!scope) return dirs;
  for (const raw of scope) {
    const clean = normalizeRepoPath(raw).replace(/\/?\*\*.*$/, '');
    if (!clean) continue;
    const withoutWildcard = clean.includes('*')
      ? clean.slice(0, clean.indexOf('*')).replace(/\/+$/, '')
      : clean;
    if (!withoutWildcard) continue;
    const dir = normalizeRepoPath(dirname(withoutWildcard));
    if (dir && dir !== '.') {
      dirs.add(dir);
    }
  }
  return dirs;
}

export function sharesModuleBoundary(
  scopeA: readonly string[] | undefined,
  scopeB: readonly string[] | undefined,
): boolean {
  if (!scopeA?.length || !scopeB?.length) return false;
  if (scopesOverlap(scopeA, scopeB)) return true;
  const dirsA = normalizedModuleDirs(scopeA);
  const dirsB = normalizedModuleDirs(scopeB);
  for (const dir of dirsA) {
    if (dirsB.has(dir)) return true;
  }
  return false;
}

function taskOrderCompare(
  a: ExecutionGroupPlanTaskInput,
  b: ExecutionGroupPlanTaskInput,
): number {
  const lineDiff =
    (a.lineNumber ?? Number.MAX_SAFE_INTEGER) -
    (b.lineNumber ?? Number.MAX_SAFE_INTEGER);
  if (lineDiff !== 0) return lineDiff;
  return a.id.localeCompare(b.id);
}

function buildAdjacency<T extends ExecutionGroupPlanTaskInput>(
  tasks: readonly T[],
): {
  readonly byId: Map<string, T>;
  readonly children: Map<string, string[]>;
  readonly inDegree: Map<string, number>;
} {
  const byId = new Map<string, T>();
  for (const task of tasks) {
    byId.set(task.id, task);
  }
  const children = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const task of tasks) {
    children.set(task.id, []);
    inDegree.set(task.id, 0);
  }
  for (const task of tasks) {
    const seenDeps = new Set<string>();
    for (const dep of task.deps) {
      if (!byId.has(dep) || dep === task.id || seenDeps.has(dep)) continue;
      seenDeps.add(dep);
      children.get(dep)!.push(task.id);
      inDegree.set(task.id, (inDegree.get(task.id) ?? 0) + 1);
    }
  }
  return {byId, children, inDegree};
}

function topologicalSortTasks<T extends ExecutionGroupPlanTaskInput>(
  tasks: readonly T[],
): {readonly ordered: T[]; readonly hasCycle: boolean} {
  const {byId, children, inDegree} = buildAdjacency(tasks);
  const ready: T[] = [];
  for (const task of tasks) {
    if ((inDegree.get(task.id) ?? 0) === 0) {
      ready.push(task);
    }
  }
  ready.sort(taskOrderCompare);
  const ordered: T[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    ordered.push(current);
    for (const nextId of children.get(current.id) ?? []) {
      const nextDeg = (inDegree.get(nextId) ?? 0) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        ready.push(byId.get(nextId)!);
        ready.sort(taskOrderCompare);
      }
    }
  }
  if (ordered.length !== tasks.length) {
    const seen = new Set(ordered.map(t => t.id));
    const remaining = tasks.filter(t => !seen.has(t.id)).sort(taskOrderCompare);
    return {ordered: [...ordered, ...remaining], hasCycle: true};
  }
  return {ordered, hasCycle: false};
}

function computeReachability(
  tasks: readonly ExecutionGroupPlanTaskInput[],
): Map<string, Set<string>> {
  const {children} = buildAdjacency(tasks);
  const reachable = new Map<string, Set<string>>();
  for (const task of tasks) {
    const visited = new Set<string>();
    const stack = [...(children.get(task.id) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (visited.has(next)) continue;
      visited.add(next);
      for (const child of children.get(next) ?? []) {
        if (!visited.has(child)) stack.push(child);
      }
    }
    reachable.set(task.id, visited);
  }
  return reachable;
}

function hasExternalBridgePath(
  memberIds: ReadonlySet<string>,
  reachable: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  for (const src of memberIds) {
    const reachedFromSrc = reachable.get(src);
    if (!reachedFromSrc) continue;
    for (const mid of reachedFromSrc) {
      if (memberIds.has(mid)) continue;
      const reachedFromMid = reachable.get(mid);
      if (!reachedFromMid) continue;
      for (const dst of memberIds) {
        if (reachedFromMid.has(dst)) {
          return true;
        }
      }
    }
  }
  return false;
}

function hasQuotientCycle(
  tasks: readonly ExecutionGroupPlanTaskInput[],
  groupOfTask: ReadonlyMap<string, string>,
): boolean {
  const groupIds = new Set<string>(groupOfTask.values());
  const edges = new Map<string, Set<string>>();
  const inDeg = new Map<string, number>();
  for (const gid of groupIds) {
    edges.set(gid, new Set());
    inDeg.set(gid, 0);
  }
  for (const task of tasks) {
    const toGroup = groupOfTask.get(task.id);
    if (!toGroup) continue;
    for (const dep of task.deps) {
      const fromGroup = groupOfTask.get(dep);
      if (!fromGroup || fromGroup === toGroup) continue;
      const outgoing = edges.get(fromGroup);
      if (outgoing && !outgoing.has(toGroup)) {
        outgoing.add(toGroup);
        inDeg.set(toGroup, (inDeg.get(toGroup) ?? 0) + 1);
      }
    }
  }
  const queue: string[] = [];
  for (const [gid, deg] of inDeg) {
    if (deg === 0) queue.push(gid);
  }
  let visited = 0;
  while (queue.length > 0) {
    const current = queue.shift()!;
    visited += 1;
    for (const next of edges.get(current) ?? []) {
      const nextDeg = (inDeg.get(next) ?? 0) - 1;
      inDeg.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }
  return visited !== groupIds.size;
}

function splitNonConvexMembers<T extends ExecutionGroupPlanTaskInput>(
  orderedMembers: readonly T[],
  reachable: ReadonlyMap<string, ReadonlySet<string>>,
): T[][] {
  if (orderedMembers.length <= 1)
    return orderedMembers.length ? [[orderedMembers[0]!]] : [];
  const fullSet = new Set(orderedMembers.map(t => t.id));
  if (!hasExternalBridgePath(fullSet, reachable)) {
    return [[...orderedMembers]];
  }
  const segments: T[][] = [];
  let current: T[] = [];
  for (const member of orderedMembers) {
    const candidate = new Set([...current.map(t => t.id), member.id]);
    if (current.length > 0 && hasExternalBridgePath(candidate, reachable)) {
      segments.push(current);
      current = [member];
    } else {
      current.push(member);
    }
  }
  if (current.length > 0) {
    segments.push(current);
  }
  return segments;
}

function buildPlannedGroup<T extends ExecutionGroupPlanTaskInput>(
  id: string,
  source: 'explicit' | 'auto' | 'single',
  members: readonly T[],
  completedSet: ReadonlySet<string>,
): PlannedExecutionGroup<T> {
  const {ordered} = topologicalSortTasks(members);
  const memberSet = new Set(ordered.map(t => t.id));
  const externalDeps: string[] = [];
  const seenExternal = new Set<string>();
  const unionScope: string[] = [];
  const seenScope = new Set<string>();

  for (const task of ordered) {
    for (const dep of task.deps) {
      if (memberSet.has(dep) || seenExternal.has(dep)) continue;
      seenExternal.add(dep);
      externalDeps.push(dep);
    }
    for (const path of task.scope ?? []) {
      const norm = normalizeRepoPath(path);
      if (!norm || seenScope.has(norm)) continue;
      seenScope.add(norm);
      unionScope.push(norm);
    }
  }

  const unfinishedExternalDeps = externalDeps.filter(
    dep => !completedSet.has(dep),
  );
  const first = ordered[0]!;
  return {
    id,
    ownerBotId: first.owner.trim(),
    stageId: first.stageId ?? '',
    source,
    taskIds: ordered.map(t => t.id),
    tasks: ordered,
    externalDeps,
    unfinishedExternalDeps,
    unionScope,
  };
}

/**
 * Deterministically groups cohesive sequential tasks into ExecutionGroups.
 * Hard invariants:
 * 1. Never merges tasks across different owners.
 * 2. Never mixes independent QA / blind-review / acceptance tasks into an implementer group.
 * 3. Never creates a cycle in the quotient DAG or bypasses external unfinished dependencies.
 * 4. Single ungrouped tasks degenerate into length-1 groups.
 */
export function planCohesiveExecutionGroups<
  T extends ExecutionGroupPlanTaskInput,
>(
  tasks: readonly T[],
  options: PlanExecutionGroupsOptions = {},
): PlanExecutionGroupsResult<T> {
  const autoGroup = options.autoGroup ?? true;
  const maxGroupSize = Math.max(
    1,
    Math.floor(options.maxGroupSize ?? DEFAULT_MAX_EXECUTION_GROUP_SIZE),
  );
  const diagnostics: ExecutionGroupPlanningDiagnostic[] = [];
  const errors: string[] = [];

  const completedSet = new Set<string>(options.completedTaskIds ?? []);
  for (const task of tasks) {
    if (task.checked) completedSet.add(task.id);
  }

  const {ordered: topoTasks, hasCycle} = topologicalSortTasks(tasks);
  if (hasCycle) {
    errors.push(
      'Input task graph contains a dependency cycle; falling back to single-card isolation.',
    );
    diagnostics.push({
      code: 'input_cycle',
      groupId: null,
      taskIds: topoTasks.map(t => t.id),
      reason: 'Input task graph contains a dependency cycle.',
    });
    const singleGroups = topoTasks.map(task =>
      buildPlannedGroup(`SG-${task.id}`, 'single', [task], completedSet),
    );
    const taskToGroupId = new Map<string, string>();
    for (const group of singleGroups) {
      for (const taskId of group.taskIds) {
        taskToGroupId.set(taskId, group.id);
      }
    }
    return {groups: singleGroups, taskToGroupId, diagnostics, errors};
  }

  const reachable = computeReachability(topoTasks);
  const {byId, children} = buildAdjacency(topoTasks);

  // Track finalized group assignments: taskId -> groupId, and group list
  const groupAssignments = new Map<string, string>();
  const rawGroups: Array<{
    id: string;
    source: 'explicit' | 'auto' | 'single';
    members: T[];
  }> = [];
  const usedGroupIds = new Set<string>();
  const reserveGroupId = (desired: string): string => {
    if (!usedGroupIds.has(desired)) {
      usedGroupIds.add(desired);
      return desired;
    }
    let suffix = 2;
    while (usedGroupIds.has(`${desired}-${suffix}`)) {
      suffix += 1;
    }
    const allocated = `${desired}-${suffix}`;
    usedGroupIds.add(allocated);
    return allocated;
  };

  // Phase 1: Process explicit `group` metadata tasks.
  const explicitBuckets = new Map<string, T[]>();
  const ungrouped: T[] = [];

  for (const task of topoTasks) {
    const rawExplicit = task.executionGroupId?.trim();
    if (!rawExplicit) {
      ungrouped.push(task);
      continue;
    }
    if (isIndependentReviewOrVerificationTask(task)) {
      diagnostics.push({
        code: 'excluded_independent_verification',
        groupId: rawExplicit,
        taskIds: [task.id],
        reason: `Task ${task.id} (${task.owner || 'unassigned'}) is an independent verification/review task and cannot join execution group ${rawExplicit}.`,
      });
      const gid = reserveGroupId(`SG-${task.id}`);
      rawGroups.push({id: gid, source: 'single', members: [task]});
      groupAssignments.set(task.id, gid);
      continue;
    }
    if (!task.owner.trim()) {
      diagnostics.push({
        code: 'missing_owner',
        groupId: rawExplicit,
        taskIds: [task.id],
        reason: `Task ${task.id} has no owner and cannot be merged into execution group ${rawExplicit}.`,
      });
      const gid = reserveGroupId(`SG-${task.id}`);
      rawGroups.push({id: gid, source: 'single', members: [task]});
      groupAssignments.set(task.id, gid);
      continue;
    }
    const bucket = explicitBuckets.get(rawExplicit) ?? [];
    bucket.push(task);
    explicitBuckets.set(rawExplicit, bucket);
  }

  for (const [explicitId, bucket] of explicitBuckets) {
    // Partition by normalized owner so cross-owner tasks NEVER merge.
    const byOwner = new Map<string, T[]>();
    for (const task of bucket) {
      const ownerKey = normalizeExecutionOwner(task.owner);
      const list = byOwner.get(ownerKey) ?? [];
      list.push(task);
      byOwner.set(ownerKey, list);
    }
    if (byOwner.size > 1) {
      diagnostics.push({
        code: 'cross_owner_split',
        groupId: explicitId,
        taskIds: bucket.map(t => t.id),
        reason: `Explicit group ${explicitId} spans multiple owners (${[...byOwner.keys()].join(', ')}); split by owner.`,
      });
    }
    let ownerIndex = 0;
    for (const [ownerKey, ownerTasks] of byOwner) {
      ownerIndex += 1;
      const orderedOwnerTasks = topologicalSortTasks(ownerTasks).ordered;
      const convexSegments = splitNonConvexMembers(
        orderedOwnerTasks,
        reachable,
      );
      if (convexSegments.length > 1) {
        diagnostics.push({
          code: 'dag_cycle_split',
          groupId: explicitId,
          taskIds: orderedOwnerTasks.map(t => t.id),
          reason: `Explicit group ${explicitId} had an external dependency bridge that would create a DAG cycle; split into ${convexSegments.length} convex segments.`,
        });
      }
      convexSegments.forEach((segment, segIdx) => {
        const baseId =
          ownerIndex === 1 && segIdx === 0
            ? explicitId
            : ownerIndex > 1 && segIdx === 0
              ? `${explicitId}:${ownerKey}`
              : `${explicitId}-part${segIdx + 1}`;
        const gid = reserveGroupId(
          segment.length === 1 && byOwner.size > 1 && ownerIndex > 1
            ? `SG-${segment[0]!.id}`
            : baseId,
        );
        rawGroups.push({
          id: gid,
          source:
            segment.length > 1 || (ownerIndex === 1 && segIdx === 0)
              ? 'explicit'
              : 'single',
          members: segment,
        });
        for (const task of segment) {
          groupAssignments.set(task.id, gid);
        }
      });
    }
  }

  // Initialize every ungrouped task as its own tentative single group before auto-chaining.
  const tentativeMap = new Map<string, string>(groupAssignments);
  for (const task of ungrouped) {
    tentativeMap.set(task.id, `SG-${task.id}`);
  }

  // Phase 2: Conservative auto-grouping for eligible ungrouped tasks.
  const autoClaimed = new Set<string>();
  const autoEligible = new Set<string>(
    ungrouped
      .filter(
        t =>
          autoGroup &&
          Boolean(t.owner.trim()) &&
          !isIndependentReviewOrVerificationTask(t),
      )
      .map(t => t.id),
  );

  let autoGroupSeq = 0;
  for (const seed of ungrouped) {
    if (autoClaimed.has(seed.id)) continue;
    if (!autoEligible.has(seed.id) || maxGroupSize <= 1) {
      autoClaimed.add(seed.id);
      const gid = reserveGroupId(`SG-${seed.id}`);
      rawGroups.push({id: gid, source: 'single', members: [seed]});
      groupAssignments.set(seed.id, gid);
      tentativeMap.set(seed.id, gid);
      continue;
    }

    const chain: T[] = [seed];
    const chainIds = new Set<string>([seed.id]);
    const ownerKey = normalizeExecutionOwner(seed.owner);
    const stageId = seed.stageId ?? '';

    while (chain.length < maxGroupSize) {
      const tail = chain[chain.length - 1]!;
      const directChildren = (children.get(tail.id) ?? [])
        .map(id => byId.get(id)!)
        .filter(Boolean);

      // Require single-line chain among eligible same-owner ungrouped tasks.
      const eligibleNext = directChildren.filter(next => {
        if (autoClaimed.has(next.id) || chainIds.has(next.id)) return false;
        if (!autoEligible.has(next.id)) return false;
        if (normalizeExecutionOwner(next.owner) !== ownerKey) return false;
        if ((next.stageId ?? '') !== stageId) return false;
        // Must have no unfinished external dependency outside the current chain.
        const hasUnfinishedExternal = next.deps.some(
          dep => !chainIds.has(dep) && !completedSet.has(dep),
        );
        if (hasUnfinishedExternal) return false;
        // Must share module directory / file scope cohesion with tail or chain.
        if (!sharesModuleBoundary(tail.scope, next.scope)) return false;
        return true;
      });

      if (eligibleNext.length !== 1) break;
      const candidate = eligibleNext[0]!;

      // Convexity check: no external node bridging chain -> external -> candidate.
      const candidateSet = new Set<string>([...chainIds, candidate.id]);
      if (hasExternalBridgePath(candidateSet, reachable)) break;

      // Quotient-DAG check across all groups.
      const probeGroupId = tentativeMap.get(seed.id)!;
      const prevTentative = tentativeMap.get(candidate.id)!;
      tentativeMap.set(candidate.id, probeGroupId);
      const createsCycle = hasQuotientCycle(topoTasks, tentativeMap);
      if (createsCycle) {
        tentativeMap.set(candidate.id, prevTentative);
        break;
      }

      chain.push(candidate);
      chainIds.add(candidate.id);
    }

    for (const member of chain) {
      autoClaimed.add(member.id);
    }
    const gid =
      chain.length > 1
        ? reserveGroupId(`EG-auto-${++autoGroupSeq}`)
        : reserveGroupId(`SG-${seed.id}`);
    rawGroups.push({
      id: gid,
      source: chain.length > 1 ? 'auto' : 'single',
      members: chain,
    });
    for (const member of chain) {
      groupAssignments.set(member.id, gid);
      tentativeMap.set(member.id, gid);
    }
  }

  // Final defensive verification: ensure the full quotient graph is strictly acyclic.
  if (hasQuotientCycle(topoTasks, groupAssignments)) {
    diagnostics.push({
      code: 'dag_cycle_split',
      groupId: null,
      taskIds: topoTasks.map(t => t.id),
      reason:
        'Cross-group cycle detected in quotient graph; degraded conflicting groups to single-card isolation.',
    });
    const singleGroups = topoTasks.map(task =>
      buildPlannedGroup(`SG-${task.id}`, 'single', [task], completedSet),
    );
    const taskToGroupId = new Map<string, string>();
    for (const group of singleGroups) {
      for (const taskId of group.taskIds) {
        taskToGroupId.set(taskId, group.id);
      }
    }
    return {groups: singleGroups, taskToGroupId, diagnostics, errors};
  }

  const plannedGroups = rawGroups.map(raw =>
    buildPlannedGroup(raw.id, raw.source, raw.members, completedSet),
  );
  // Sort planned groups by first task's topological rank.
  const topoRank = new Map<string, number>();
  topoTasks.forEach((task, index) => topoRank.set(task.id, index));
  plannedGroups.sort(
    (a, b) =>
      (topoRank.get(a.taskIds[0]!) ?? Number.MAX_SAFE_INTEGER) -
      (topoRank.get(b.taskIds[0]!) ?? Number.MAX_SAFE_INTEGER),
  );

  const taskToGroupId = new Map<string, string>();
  for (const group of plannedGroups) {
    for (const taskId of group.taskIds) {
      taskToGroupId.set(taskId, group.id);
    }
  }

  return {
    groups: plannedGroups,
    taskToGroupId,
    diagnostics,
    errors,
  };
}

export interface ValidateExecutionGroupAdmissionResult<
  T extends ExecutionGroupPlanTaskInput,
> {
  readonly ok: boolean;
  readonly orderedTasks: readonly T[];
  readonly ownerBotId: string;
  readonly reason?: string;
}

/**
 * Validates that a concrete set of cards is safe to run inside one sequential ExecutionGroup.
 */
export function validateExecutionGroupAdmission<
  T extends ExecutionGroupPlanTaskInput,
>(
  cards: readonly T[],
  options: {
    readonly expectedOwnerBotId?: string;
    readonly completedTaskIds?: ReadonlySet<string>;
  } = {},
): ValidateExecutionGroupAdmissionResult<T> {
  if (cards.length === 0) {
    return {
      ok: false,
      orderedTasks: [],
      ownerBotId: '',
      reason: 'ExecutionGroup requires at least one task card.',
    };
  }

  const expectedOwner = normalizeExecutionOwner(
    options.expectedOwnerBotId || cards[0]!.owner,
  );
  if (!expectedOwner) {
    return {
      ok: false,
      orderedTasks: [],
      ownerBotId: '',
      reason: 'ExecutionGroup requires a non-empty owner bot ID.',
    };
  }

  for (const card of cards) {
    const cardOwner = normalizeExecutionOwner(card.owner);
    if (!cardOwner) {
      return {
        ok: false,
        orderedTasks: [],
        ownerBotId: expectedOwner,
        reason: `Card ${card.id} is missing an explicit owner and cannot be admitted into an ExecutionGroup.`,
      };
    }
    if (cardOwner !== expectedOwner) {
      return {
        ok: false,
        orderedTasks: [],
        ownerBotId: expectedOwner,
        reason: `Cross-owner ExecutionGroup rejected: card ${card.id} belongs to "${card.owner}", expected "${options.expectedOwnerBotId || cards[0]!.owner}".`,
      };
    }
    if (cards.length > 1 && isIndependentReviewOrVerificationTask(card)) {
      return {
        ok: false,
        orderedTasks: [],
        ownerBotId: expectedOwner,
        reason: `Independent QA/review task ${card.id} cannot be merged into an implementer ExecutionGroup.`,
      };
    }
  }

  const {ordered, hasCycle} = topologicalSortTasks(cards);
  if (hasCycle) {
    return {
      ok: false,
      orderedTasks: [],
      ownerBotId: expectedOwner,
      reason: 'ExecutionGroup tasks contain a dependency cycle.',
    };
  }

  const completed = new Set<string>(options.completedTaskIds ?? []);
  const seenInGroup = new Set<string>();
  for (const card of ordered) {
    for (const dep of card.deps) {
      if (!seenInGroup.has(dep) && !completed.has(dep)) {
        return {
          ok: false,
          orderedTasks: [],
          ownerBotId: expectedOwner,
          reason: `Card ${card.id} has an unfinished external dependency "${dep}" and cannot bypass it inside an ExecutionGroup.`,
        };
      }
    }
    seenInGroup.add(card.id);
  }

  return {
    ok: true,
    orderedTasks: ordered,
    ownerBotId: options.expectedOwnerBotId?.trim() || cards[0]!.owner.trim(),
  };
}

export function shouldRolloverExecutionGroupSession(
  contextRatio: number | null | undefined,
  threshold = DEFAULT_CONTEXT_ROLLOVER_THRESHOLD,
): boolean {
  return (
    typeof contextRatio === 'number' &&
    Number.isFinite(contextRatio) &&
    contextRatio >= threshold
  );
}

export interface ExecutionGroupFailureOutcome {
  readonly failedTaskId: string;
  readonly failedDispatchId: string;
  readonly rollbackCommitSha: string | null;
  readonly rollbackCheckpointId: string | null;
  readonly preservedCompletedTaskIds: readonly string[];
  readonly skippedTaskIds: readonly string[];
}

export class ExecutionGroupStateMachine {
  readonly id: string;
  readonly runId: string;
  readonly workflowId: string | null;
  readonly ownerBotId: string;
  threadId: string | null;
  worktreePath: string | null;
  baselineCommitSha: string | null;
  readonly taskIds: readonly string[];
  currentIndex: number;
  status: ExecutionGroupStatus;
  private readonly cards: ExecutionGroupCardState[];

  constructor(input: {
    readonly id: string;
    readonly runId: string;
    readonly workflowId?: string | null;
    readonly ownerBotId: string;
    readonly threadId?: string | null;
    readonly worktreePath?: string | null;
    readonly baselineCommitSha?: string | null;
    readonly taskIds: readonly string[];
    readonly currentIndex?: number;
    readonly status?: ExecutionGroupStatus;
    readonly cardStates?: readonly ExecutionGroupCardState[];
  }) {
    this.id = input.id;
    this.runId = input.runId;
    this.workflowId = input.workflowId ?? null;
    this.ownerBotId = input.ownerBotId;
    this.threadId = input.threadId ?? null;
    this.worktreePath = input.worktreePath ?? null;
    this.baselineCommitSha = input.baselineCommitSha ?? null;
    this.taskIds = [...input.taskIds];
    this.currentIndex = Math.max(
      0,
      Math.min(input.currentIndex ?? 0, this.taskIds.length),
    );
    this.status = input.status ?? 'pending';
    this.cards = this.taskIds.map((taskId, idx) => {
      const existing = input.cardStates?.find(c => c.taskId === taskId);
      return (
        existing ?? {
          taskId,
          groupSeq: idx + 1,
          dispatchId: null,
          checkpointId: null,
          commitSha: null,
          status: idx < this.currentIndex ? 'completed' : 'pending',
          error: null,
        }
      );
    });
  }

  static fromRecord(
    record: OrchExecutionGroupRecord,
  ): ExecutionGroupStateMachine {
    return new ExecutionGroupStateMachine({
      id: record.id,
      runId: record.runId,
      workflowId: record.workflowId,
      ownerBotId: record.ownerBotId,
      threadId: record.threadId,
      worktreePath: record.worktreePath,
      baselineCommitSha: record.baselineCommitSha,
      taskIds: record.taskIds,
      currentIndex: record.currentIndex,
      status: record.status,
      cardStates: record.cardStates,
    });
  }

  getCardStates(): readonly ExecutionGroupCardState[] {
    return this.cards.map(card => ({...card}));
  }

  currentCard(): ExecutionGroupCardState | null {
    return this.currentIndex < this.cards.length
      ? {...this.cards[this.currentIndex]!}
      : null;
  }

  hasMoreCardsAfterCurrent(): boolean {
    return this.currentIndex + 1 < this.cards.length;
  }

  previousDispatchId(): string | null {
    if (this.currentIndex <= 0) return null;
    return this.cards[this.currentIndex - 1]?.dispatchId ?? null;
  }

  lastPassingCard(): ExecutionGroupCardState | null {
    for (
      let i = Math.min(this.currentIndex, this.cards.length - 1);
      i >= 0;
      i -= 1
    ) {
      const card = this.cards[i];
      if (card?.status === 'completed' && card.commitSha) {
        return {...card};
      }
    }
    return null;
  }

  rollbackTargetCommitSha(): string | null {
    return this.lastPassingCard()?.commitSha ?? this.baselineCommitSha;
  }

  startCard(
    taskId: string,
    dispatchId: string,
    context?: {
      readonly threadId?: string | null;
      readonly worktreePath?: string | null;
      readonly baselineCommitSha?: string | null;
    },
  ): ExecutionGroupCardState {
    if (this.status === 'failed' || this.status === 'completed') {
      throw new Error(
        `ExecutionGroup ${this.id} is already terminal (${this.status}); cannot start card ${taskId}.`,
      );
    }
    const active = this.cards[this.currentIndex];
    if (!active || active.taskId !== taskId) {
      throw new Error(
        `ExecutionGroup ${this.id} expects card ${active?.taskId ?? 'none'} at index ${this.currentIndex}, got ${taskId}.`,
      );
    }
    if (
      this.currentIndex > 0 &&
      this.cards[this.currentIndex - 1]?.status !== 'completed'
    ) {
      throw new Error(
        `ExecutionGroup ${this.id} cannot start card ${taskId} before predecessor ${this.cards[this.currentIndex - 1]!.taskId} completes.`,
      );
    }
    if (context?.threadId !== undefined) this.threadId = context.threadId;
    if (context?.worktreePath !== undefined)
      this.worktreePath = context.worktreePath;
    if (context?.baselineCommitSha !== undefined && !this.baselineCommitSha) {
      this.baselineCommitSha = context.baselineCommitSha;
    }
    this.status = 'running';
    const next: ExecutionGroupCardState = {
      ...active,
      dispatchId,
      status: 'running',
      error: null,
    };
    this.cards[this.currentIndex] = next;
    return {...next};
  }

  completeCard(
    taskId: string,
    receipt: {
      readonly dispatchId: string;
      readonly checkpointId: string;
      readonly commitSha: string;
    },
  ): ExecutionGroupCardState {
    const active = this.cards[this.currentIndex];
    if (!active || active.taskId !== taskId) {
      throw new Error(
        `ExecutionGroup ${this.id} cannot complete non-active card ${taskId}.`,
      );
    }
    if (active.dispatchId && active.dispatchId !== receipt.dispatchId) {
      throw new Error(
        `ExecutionGroup ${this.id} dispatch mismatch for card ${taskId}: expected ${active.dispatchId}, got ${receipt.dispatchId}.`,
      );
    }
    const completed: ExecutionGroupCardState = {
      ...active,
      dispatchId: receipt.dispatchId,
      checkpointId: receipt.checkpointId,
      commitSha: receipt.commitSha,
      status: 'completed',
      error: null,
    };
    this.cards[this.currentIndex] = completed;
    this.currentIndex += 1;
    this.status =
      this.currentIndex >= this.cards.length ? 'completed' : 'running';
    return {...completed};
  }

  suspendCard(
    taskId: string,
    info: {readonly dispatchId: string; readonly reason?: string | null},
  ): ExecutionGroupCardState {
    const active = this.cards[this.currentIndex];
    if (!active || active.taskId !== taskId) {
      throw new Error(
        `ExecutionGroup ${this.id} cannot suspend non-active card ${taskId}.`,
      );
    }
    const suspended: ExecutionGroupCardState = {
      ...active,
      dispatchId: info.dispatchId,
      status: 'suspended',
      error: info.reason ?? null,
    };
    this.cards[this.currentIndex] = suspended;
    this.status = 'suspended';
    return {...suspended};
  }

  resumeSuspendedCard(
    taskId: string,
    dispatchId?: string,
  ): ExecutionGroupCardState {
    if (this.status !== 'suspended') {
      throw new Error(
        `ExecutionGroup ${this.id} is not suspended (status=${this.status}).`,
      );
    }
    const active = this.cards[this.currentIndex];
    if (!active || active.taskId !== taskId) {
      throw new Error(
        `ExecutionGroup ${this.id} cannot resume non-active card ${taskId}.`,
      );
    }
    const resumed: ExecutionGroupCardState = {
      ...active,
      dispatchId: dispatchId ?? active.dispatchId,
      status: 'running',
      error: null,
    };
    this.cards[this.currentIndex] = resumed;
    this.status = 'running';
    return {...resumed};
  }

  failCard(
    taskId: string,
    info: {readonly dispatchId: string; readonly error: string},
  ): ExecutionGroupFailureOutcome {
    const active = this.cards[this.currentIndex];
    if (!active || active.taskId !== taskId) {
      throw new Error(
        `ExecutionGroup ${this.id} cannot fail non-active card ${taskId}.`,
      );
    }
    this.cards[this.currentIndex] = {
      ...active,
      dispatchId: info.dispatchId,
      status: 'failed',
      error: info.error,
    };
    const skippedTaskIds: string[] = [];
    for (let i = this.currentIndex + 1; i < this.cards.length; i += 1) {
      const downstream = this.cards[i]!;
      this.cards[i] = {
        ...downstream,
        status: 'skipped',
      };
      skippedTaskIds.push(downstream.taskId);
    }
    this.status = 'failed';
    const lastPassing = this.lastPassingCard();
    return {
      failedTaskId: taskId,
      failedDispatchId: info.dispatchId,
      rollbackCommitSha: lastPassing?.commitSha ?? this.baselineCommitSha,
      rollbackCheckpointId: lastPassing?.checkpointId ?? null,
      preservedCompletedTaskIds: this.cards
        .filter(c => c.status === 'completed')
        .map(c => c.taskId),
      skippedTaskIds,
    };
  }
}
