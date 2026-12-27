/**
 * Deterministic active-task file-scope overlap detector and Factory Queue /
 * Handoff projection helpers.
 *
 * Pure domain logic shared between backend verification, the rewritten Tasks
 * Factory Queue / Timeline / Handoffs screen, and the Inbox Decision Workbench.
 */

import type {
  EngineeringTaskRecord,
  VendorBrandId,
} from '../../shared/workspace-suite-types.ts';
import type {UnifiedThreadProjection} from '../../shared/v4-types.ts';

export type ConflictResolutionAction = 'serialize' | 'narrow_scope' | 'ignore';

export interface TaskScopeConflict {
  readonly id: string;
  readonly code: string;
  readonly taskAId: string;
  readonly taskATitle: string;
  readonly taskBId: string;
  readonly taskBTitle: string;
  readonly projectKey: string;
  readonly overlappingPaths: readonly string[];
  readonly recommendedAction: 'serialize' | 'narrow_scope';
  readonly summary: string;
}

export type FactoryQueueGroupId =
  'needs_decision' | 'running' | 'queued' | 'landed';

export interface FactoryQueueGroup {
  readonly id: FactoryQueueGroupId;
  readonly titleEn: string;
  readonly titleZh: string;
  readonly tasks: readonly EngineeringTaskRecord[];
}

export interface TaskHandoffEntry {
  readonly id: string;
  readonly taskId: string | null;
  readonly sessionId: string | null;
  readonly fromActor: string;
  readonly fromVendor: VendorBrandId;
  readonly toActor: string;
  readonly toVendor: VendorBrandId;
  readonly artifactSummary: string;
  readonly gateState: 'passed' | 'in_progress' | 'needs_you' | 'blocked';
  readonly timestamp: string;
}

export function normalizeScopePath(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '');
  return cleaned;
}

export function pathsOverlap(rawA: string, rawB: string): boolean {
  const a = normalizeScopePath(rawA).toLowerCase();
  const b = normalizeScopePath(rawB).toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.endsWith('/**')) {
    const prefix = a.slice(0, -3);
    return b === prefix || b.startsWith(prefix + '/');
  }
  if (b.endsWith('/**')) {
    const prefix = b.slice(0, -3);
    return a === prefix || a.startsWith(prefix + '/');
  }
  if (a.endsWith('/*')) {
    const prefix = a.slice(0, -1);
    const remainder = b.startsWith(prefix) ? b.slice(prefix.length) : '';
    return Boolean(remainder) && !remainder.includes('/');
  }
  if (b.endsWith('/*')) {
    const prefix = b.slice(0, -1);
    const remainder = a.startsWith(prefix) ? a.slice(prefix.length) : '';
    return Boolean(remainder) && !remainder.includes('/');
  }
  return b.startsWith(`${a}/`) || a.startsWith(`${b}/`);
}

export function getEffectiveTaskPaths(
  task: Pick<
    EngineeringTaskRecord,
    'authorizedPaths' | 'proposedPaths' | 'dispatchRun'
  >,
): readonly string[] {
  const raw =
    task.authorizedPaths.length > 0
      ? task.authorizedPaths
      : task.dispatchRun?.fileScope?.length
        ? task.dispatchRun.fileScope
        : task.proposedPaths;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const norm = normalizeScopePath(item);
    if (!norm) continue;
    const key = norm.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
  }
  return out;
}

export function detectActiveTaskConflicts(
  tasks: readonly EngineeringTaskRecord[],
  ignoredConflictIds: ReadonlySet<string> = new Set(),
): readonly TaskScopeConflict[] {
  const active = tasks.filter(
    t =>
      t.status !== 'done' &&
      t.status !== 'in_review' &&
      t.status !== 'blocked' &&
      t.dispatchStatus !== 'verified',
  );
  const isExecuting = (t: EngineeringTaskRecord): boolean =>
    t.dispatchStatus === 'running' || t.dispatchStatus === 'queued';
  const byProject = new Map<string, EngineeringTaskRecord[]>();
  for (const task of active) {
    const projectKey = (
      task.repoPath ||
      task.repoLabel ||
      task.sessionId ||
      'workspace'
    )
      .trim()
      .toLowerCase();
    const bucket = byProject.get(projectKey) ?? [];
    bucket.push(task);
    byProject.set(projectKey, bucket);
  }

  const conflicts: TaskScopeConflict[] = [];
  let seq = 1;

  for (const [projectKey, list] of byProject.entries()) {
    const ordered = [...list].sort((left, right) =>
      left.id.localeCompare(right.id),
    );
    for (let i = 0; i < ordered.length; i += 1) {
      const a = ordered[i]!;
      const pathsA = getEffectiveTaskPaths(a);
      if (pathsA.length === 0) continue;

      for (let j = i + 1; j < ordered.length; j += 1) {
        const b = ordered[j]!;
        // Planned idle backlog tasks never hold live write locks against each other;
        // only flag when at least one task is actively executing or queued.
        if (!isExecuting(a) && !isExecuting(b)) continue;
        const pathsB = getEffectiveTaskPaths(b);
        if (pathsB.length === 0) continue;

        const overlapping: string[] = [];
        for (const pa of pathsA) {
          for (const pb of pathsB) {
            if (pathsOverlap(pa, pb)) {
              const chosen = pa.length >= pb.length ? pa : pb;
              if (!overlapping.includes(chosen)) {
                overlapping.push(chosen);
              }
            }
          }
        }

        if (overlapping.length === 0) continue;
        overlapping.sort((left, right) => left.localeCompare(right));
        const pairIds = [a.id, b.id].sort();
        const conflictId = `scope-overlap:${pairIds[0]}:${pairIds[1]}`;
        if (ignoredConflictIds.has(conflictId)) continue;

        const code = `c${seq}`;
        seq += 1;
        const canNarrow = pathsB.length > overlapping.length;
        conflicts.push({
          id: conflictId,
          code,
          taskAId: a.id,
          taskATitle: a.title,
          taskBId: b.id,
          taskBTitle: b.title,
          projectKey,
          overlappingPaths: overlapping,
          recommendedAction: canNarrow ? 'narrow_scope' : 'serialize',
          summary: `${code} ${a.title} × ${b.title} overlap on ${overlapping.join(', ')}`,
        });
      }
    }
  }

  return conflicts;
}

export function computeNarrowedScope(
  taskPaths: readonly string[],
  overlappingPaths: readonly string[],
): readonly string[] {
  return taskPaths.filter(
    candidate =>
      !overlappingPaths.some(overlap => pathsOverlap(candidate, overlap)),
  );
}

export function buildFactoryQueueGroups(
  tasks: readonly EngineeringTaskRecord[],
  conflicts: readonly TaskScopeConflict[],
): readonly FactoryQueueGroup[] {
  const conflictTaskIds = new Set<string>();
  for (const c of conflicts) {
    conflictTaskIds.add(c.taskAId);
    conflictTaskIds.add(c.taskBId);
  }

  const needsDecision: EngineeringTaskRecord[] = [];
  const running: EngineeringTaskRecord[] = [];
  const queued: EngineeringTaskRecord[] = [];
  const landed: EngineeringTaskRecord[] = [];

  for (const task of tasks) {
    if (task.status === 'done' || task.dispatchStatus === 'verified') {
      landed.push(task);
    } else if (
      conflictTaskIds.has(task.id) ||
      task.status === 'blocked' ||
      task.dispatchStatus === 'failed'
    ) {
      needsDecision.push(task);
    } else if (
      task.dispatchStatus === 'running' ||
      task.dispatchStatus === 'queued' ||
      task.status === 'in_review'
    ) {
      running.push(task);
    } else {
      queued.push(task);
    }
  }

  return [
    {
      id: 'needs_decision',
      titleEn: 'Needs decision & conflicts',
      titleZh: '待拍板与冲突拦截',
      tasks: needsDecision,
    },
    {
      id: 'running',
      titleEn: 'Running & checking',
      titleZh: '执行与门禁验证中',
      tasks: running,
    },
    {
      id: 'queued',
      titleEn: 'Queued & ready',
      titleZh: '就绪排队',
      tasks: queued,
    },
    {
      id: 'landed',
      titleEn: 'Landed · receipt',
      titleZh: '已交付回执',
      tasks: landed,
    },
  ];
}

export function buildTaskHandoffAudit(
  tasks: readonly EngineeringTaskRecord[],
  liveThreads: readonly UnifiedThreadProjection[] = [],
): readonly TaskHandoffEntry[] {
  const entries: TaskHandoffEntry[] = [];

  for (const task of tasks) {
    const scopeText = getEffectiveTaskPaths(task).slice(0, 3).join(', ');
    if (task.dispatchRun?.artifact) {
      entries.push({
        id: `ho-art-${task.id}`,
        taskId: task.id,
        sessionId: task.sessionId,
        fromActor: task.dispatchRun.modelLabel || task.assigneeName || 'Worker',
        fromVendor: task.assigneeVendor,
        toActor: 'Verification Gate',
        toVendor: 'master',
        artifactSummary: `${task.dispatchRun.artifact.commitSha.slice(0, 8)} · ${task.dispatchRun.artifact.changedFiles.length} files · exit ${task.dispatchRun.artifact.verification.exitCode}`,
        gateState:
          task.dispatchRun.artifact.verification.exitCode === 0
            ? 'passed'
            : 'blocked',
        timestamp: task.dispatchRun.finishedAt || task.updatedAt,
      });
    }
    entries.push({
      id: `ho-task-${task.id}`,
      taskId: task.id,
      sessionId: task.sessionId,
      fromActor: 'Harnessless Orchestrator',
      fromVendor: 'master',
      toActor:
        task.assigneeName || task.dispatchRun?.modelLabel || 'Agent Pool',
      toVendor: task.assigneeVendor,
      artifactSummary: scopeText ? `${task.title} (${scopeText})` : task.title,
      gateState:
        task.status === 'done' || task.dispatchStatus === 'verified'
          ? 'passed'
          : task.status === 'blocked' || task.dispatchStatus === 'failed'
            ? 'blocked'
            : task.status === 'in_review'
              ? 'needs_you'
              : 'in_progress',
      timestamp: task.updatedAt || task.createdAt,
    });
  }

  for (const th of liveThreads.slice(0, 12)) {
    const alreadyCovered = entries.some(e =>
      e.artifactSummary.includes(th.title),
    );
    if (alreadyCovered) continue;
    entries.push({
      id: `ho-th-${th.threadId}`,
      taskId: null,
      sessionId: th.sessionId,
      fromActor: 'Chief Orchestrator',
      fromVendor: 'master',
      toActor: th.botName || th.modelLabel || 'Worker',
      toVendor: (th.vendorBrand as VendorBrandId) || 'pi',
      artifactSummary: th.lastSummary
        ? `${th.title} · ${th.lastSummary.slice(0, 64)}`
        : th.title,
      gateState:
        th.status === 'done'
          ? 'passed'
          : th.status === 'awaiting_human'
            ? 'needs_you'
            : th.status === 'failed' || th.status === 'stalled'
              ? 'blocked'
              : 'in_progress',
      timestamp: th.updatedAt,
    });
  }

  return entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}
