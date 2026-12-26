import type {DatabaseSync} from 'node:sqlite';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';

export type SupersededThreadReason =
  | 'superseded_by_task_binding'
  | 'superseded_by_scope'
  | 'superseded_by_spec_phase'
  | 'pre_freeze_spec_draft';

export interface SupersededThreadMatch {
  readonly threadId: string;
  readonly sessionId: string;
  readonly repoId: string;
  readonly reason: SupersededThreadReason;
  readonly supersededByThreadId?: string;
  readonly workflowId?: string;
}

export interface CleanupSupersededThreadsOptions {
  readonly sessionId?: string;
  readonly repoId?: string;
  readonly now?: string;
}

export interface CleanupSupersededThreadsResult {
  readonly archivedThreadIds: readonly string[];
  readonly matches: readonly SupersededThreadMatch[];
  readonly persisted: boolean;
}

export interface FrozenWorkflowCutoffs {
  readonly byReviewGroupId: ReadonlyMap<string, string>;
  readonly byWorkspacePath: ReadonlyMap<string, string>;
}

const FAILED_THREAD_STATUSES = new Set(['failed', 'interrupted']);
const SUCCEEDED_THREAD_STATUSES = new Set(['ready', 'done', 'completed']);
const READ_ONLY_THREAD_MODES = new Set(['read_only', 'readonly', 'review']);
const SPEC_DOC_BASENAMES = new Set([
  'proposal.md',
  'design.md',
  'tasks.md',
  'spec.md',
  'requirements.md',
  'verification.md',
  'plan.md',
  'acceptance.md',
]);

interface TaskBindingInfo {
  readonly taskId: string;
  readonly code: string;
  readonly workflowId: string;
  readonly frozenAt: string;
  readonly changeId: string;
}

interface FrozenIntegrationInfo {
  readonly eventId: number;
  readonly taskId: string;
  readonly code: string;
  readonly workflowId: string;
  readonly frozenAt: string;
  readonly createdAt: string;
}

interface DraftDocumentsInfo {
  readonly changeId: string;
  readonly workflowId: string;
  readonly files: readonly string[];
  readonly createdAt: string;
}

interface LocalTaskBindingInfo {
  readonly workflowId: string;
  readonly changeId: string;
  readonly code: string;
  readonly taskId: string;
}

interface ThreadCandidate {
  readonly id: string;
  readonly sessionId: string;
  readonly repoId: string;
  readonly botId: string;
  readonly mode: string;
  readonly status: string;
  readonly orcaTaskId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly createdMs: number;
  readonly updatedMs: number;
  readonly scopePaths: readonly string[];
  readonly scopeKey: string;
  readonly archivedFlag: number | null;
  readonly isRewound: boolean;
  readonly frozenBinding: TaskBindingInfo | null;
  readonly frozenIntegration: FrozenIntegrationInfo | null;
  readonly latestReopenOrRepairEventId: number;
  readonly draftDocs: DraftDocumentsInfo | null;
  readonly localBinding: LocalTaskBindingInfo | null;
  readonly specChangeId: string;
  readonly hasMultipleSpecChangeIds: boolean;
  readonly specDocPaths: readonly string[];
  readonly isSpecDocPhase: boolean;
}

interface WorkflowScopeRecord {
  readonly id: string;
  readonly changeId: string;
  readonly workspacePath: string;
  readonly normalizedWorkspacePath: string;
  readonly repoId: string;
  readonly userInputSessionId: string;
  readonly reviewGroupId: string;
  readonly linkedSessionIds: ReadonlySet<string>;
}

interface FrozenWorkflowRecord extends WorkflowScopeRecord {
  readonly frozenAt: string;
  readonly frozenMs: number;
}

function tableExists(db: DatabaseSync, name: string): boolean {
  try {
    const row = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name=?",
      )
      .get(name);
    return Boolean(row);
  } catch {
    return false;
  }
}

export function normalizeCleanupPath(raw: string | null | undefined): string {
  const cleaned = (raw ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
  if (!cleaned) return '';
  return /^[a-z]:\//i.test(cleaned) || process.platform === 'win32'
    ? cleaned.toLowerCase()
    : cleaned;
}

function normalizeScopeEntry(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function parseScopePaths(raw: unknown): readonly string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const normalized = normalizeScopeEntry(item);
      if (normalized) unique.add(normalized);
    }
    return [...unique].sort();
  } catch {
    return [];
  }
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseTimestampMs(raw: string | null | undefined): number {
  if (!raw) return Number.NaN;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function compareTime(
  aMs: number,
  aStr: string,
  bMs: number,
  bStr: string,
): number {
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    if (aMs !== bMs) return aMs - bMs;
    return 0;
  }
  return aStr.localeCompare(bStr);
}

function extractChangeIdFromPath(normalizedPath: string): string {
  const match =
    /(?:^|\/)(?:docs\/changes|openspec\/changes)\/([^/]+)(?:\/|$)/.exec(
      normalizedPath,
    );
  return match?.[1] ?? '';
}

function isSpecDocPath(normalizedPath: string): boolean {
  if (extractChangeIdFromPath(normalizedPath)) return true;
  const lastSlash = normalizedPath.lastIndexOf('/');
  const base =
    lastSlash >= 0 ? normalizedPath.slice(lastSlash + 1) : normalizedPath;
  if (SPEC_DOC_BASENAMES.has(base)) return true;
  return (
    normalizedPath.startsWith('docs/specs/') ||
    normalizedPath.startsWith('openspec/')
  );
}

function asTrimmedString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function hasExplicitFrozenBinding(th: ThreadCandidate): boolean {
  return Boolean(
    th.frozenBinding && (th.frozenBinding.taskId || th.frozenBinding.code),
  );
}

function hasExplicitTaskBinding(th: ThreadCandidate): boolean {
  return (
    hasExplicitFrozenBinding(th) ||
    Boolean(
      th.localBinding && (th.localBinding.taskId || th.localBinding.code),
    ) ||
    Boolean(th.orcaTaskId)
  );
}

function hasActiveFrozenIntegration(th: ThreadCandidate): boolean {
  return Boolean(
    th.frozenIntegration &&
    th.latestReopenOrRepairEventId <= th.frozenIntegration.eventId,
  );
}

function collectTaskIdEntries(
  th: ThreadCandidate,
): {readonly taskId: string; readonly workflowId: string}[] {
  const entries: {readonly taskId: string; readonly workflowId: string}[] = [];
  if (th.frozenBinding?.taskId) {
    entries.push({
      taskId: th.frozenBinding.taskId,
      workflowId: th.frozenBinding.workflowId,
    });
  }
  if (th.frozenIntegration?.taskId) {
    entries.push({
      taskId: th.frozenIntegration.taskId,
      workflowId: th.frozenIntegration.workflowId,
    });
  }
  if (th.localBinding?.taskId) {
    entries.push({
      taskId: th.localBinding.taskId,
      workflowId: th.localBinding.workflowId,
    });
  }
  if (th.orcaTaskId) {
    entries.push({
      taskId: th.orcaTaskId,
      workflowId:
        th.frozenBinding?.workflowId ||
        th.frozenIntegration?.workflowId ||
        th.localBinding?.workflowId ||
        '',
    });
  }
  return entries;
}

function collectTaskCodes(th: ThreadCandidate): {
  readonly code: string;
  readonly workflowId: string;
  readonly frozenAt: string;
}[] {
  const result: {
    readonly code: string;
    readonly workflowId: string;
    readonly frozenAt: string;
  }[] = [];
  if (th.frozenBinding?.code) {
    result.push({
      code: th.frozenBinding.code.toLowerCase(),
      workflowId: th.frozenBinding.workflowId,
      frozenAt: th.frozenBinding.frozenAt,
    });
  }
  if (th.frozenIntegration?.code) {
    result.push({
      code: th.frozenIntegration.code.toLowerCase(),
      workflowId: th.frozenIntegration.workflowId,
      frozenAt: th.frozenIntegration.frozenAt,
    });
  }
  if (th.localBinding?.code) {
    result.push({
      code: th.localBinding.code.toLowerCase(),
      workflowId: th.localBinding.workflowId,
      frozenAt: '',
    });
  }
  return result;
}

function matchesSameTaskBinding(
  failed: ThreadCandidate,
  successor: ThreadCandidate,
): boolean {
  const failedIds = collectTaskIdEntries(failed);
  const succIds = collectTaskIdEntries(successor);
  for (const fi of failedIds) {
    for (const si of succIds) {
      if (fi.taskId !== si.taskId) continue;
      if (fi.workflowId && si.workflowId && fi.workflowId !== si.workflowId) {
        continue;
      }
      return true;
    }
  }
  const failedCodes = collectTaskCodes(failed);
  const succCodes = collectTaskCodes(successor);
  for (const fc of failedCodes) {
    for (const sc of succCodes) {
      if (fc.code !== sc.code) continue;
      if (fc.workflowId && sc.workflowId && fc.workflowId !== sc.workflowId) {
        continue;
      }
      if (fc.frozenAt && sc.frozenAt && fc.frozenAt !== sc.frozenAt) {
        continue;
      }
      return true;
    }
  }
  return false;
}

function hasConflictingTaskIdentity(
  failed: ThreadCandidate,
  successor: ThreadCandidate,
): boolean {
  const fIds = collectTaskIdEntries(failed);
  const sIds = collectTaskIdEntries(successor);
  const fCodes = collectTaskCodes(failed);
  const sCodes = collectTaskCodes(successor);
  const failedHasIdentity = fIds.length > 0 || fCodes.length > 0;
  const succHasIdentity = sIds.length > 0 || sCodes.length > 0;
  if (!failedHasIdentity || !succHasIdentity) return false;
  return !matchesSameTaskBinding(failed, successor);
}

function isSucceededThread(th: ThreadCandidate): boolean {
  if (th.archivedFlag === 1 || th.isRewound) return false;
  const integrationInvalidated = Boolean(
    th.frozenIntegration &&
    th.latestReopenOrRepairEventId > th.frozenIntegration.eventId,
  );
  if (integrationInvalidated) {
    return false;
  }
  if (SUCCEEDED_THREAD_STATUSES.has(th.status)) return true;
  if (
    hasActiveFrozenIntegration(th) &&
    !FAILED_THREAD_STATUSES.has(th.status)
  ) {
    return true;
  }
  return false;
}

function effectiveCompletion(th: ThreadCandidate): {
  readonly ms: number;
  readonly str: string;
} {
  const integStr = hasActiveFrozenIntegration(th)
    ? (th.frozenIntegration?.createdAt ?? '')
    : '';
  const integMs = parseTimestampMs(integStr);
  if (
    integStr &&
    compareTime(integMs, integStr, th.updatedMs, th.updatedAt) > 0
  ) {
    return {ms: integMs, str: integStr};
  }
  return {ms: th.updatedMs, str: th.updatedAt};
}

function isNewerSuccessor(
  successor: ThreadCandidate,
  failed: ThreadCandidate,
): boolean {
  if (successor.id === failed.id) return false;
  const succDone = effectiveCompletion(successor);
  const failedUpdatedCmp = compareTime(
    succDone.ms,
    succDone.str,
    failed.updatedMs,
    failed.updatedAt,
  );
  if (failedUpdatedCmp > 0) return true;
  if (
    failedUpdatedCmp === 0 &&
    compareTime(
      successor.createdMs,
      successor.createdAt,
      failed.createdMs,
      failed.createdAt,
    ) > 0
  ) {
    return true;
  }
  return false;
}

function isSupersededByTaskIntegration(
  successor: ThreadCandidate,
  failed: ThreadCandidate,
): boolean {
  if (successor.id === failed.id) return false;
  if (!hasActiveFrozenIntegration(successor)) return false;
  if (hasActiveFrozenIntegration(failed)) return false;
  const succDone = effectiveCompletion(successor);
  return (
    compareTime(succDone.ms, succDone.str, failed.updatedMs, failed.updatedAt) >
    0
  );
}

function matchesSameSpecDocPhase(
  failed: ThreadCandidate,
  successor: ThreadCandidate,
): boolean {
  if (hasExplicitTaskBinding(failed)) return false;
  if (failed.hasMultipleSpecChangeIds || successor.hasMultipleSpecChangeIds) {
    return false;
  }
  if (!failed.isSpecDocPhase || !successor.isSpecDocPhase) return false;
  if (
    failed.specChangeId &&
    successor.specChangeId &&
    failed.specChangeId !== successor.specChangeId
  ) {
    return false;
  }
  if (failed.specChangeId && successor.specChangeId === failed.specChangeId) {
    if (successor.draftDocs) return true;
    if (failed.specDocPaths.length === 0) return true;
    const succSet = new Set(successor.specDocPaths);
    if (failed.specDocPaths.every(p => succSet.has(p))) return true;
  }
  if (failed.specDocPaths.length > 0 && successor.specDocPaths.length > 0) {
    const succSet = new Set(successor.specDocPaths);
    if (failed.specDocPaths.every(p => succSet.has(p))) return true;
  }
  return false;
}

function loadWorkflowRecords(db: DatabaseSync): {
  readonly frozen: readonly FrozenWorkflowRecord[];
  readonly unfrozen: readonly WorkflowScopeRecord[];
} {
  if (!tableExists(db, 'req_spec_workflows')) {
    return {frozen: [], unfrozen: []};
  }
  const linkedByChangeId = new Map<string, Set<string>>();
  if (tableExists(db, 'v4_engineering_tasks')) {
    try {
      const taskRows = db
        .prepare(
          "SELECT DISTINCT session_id, linked_entity_id FROM v4_engineering_tasks WHERE linked_entity_type='change_spec' AND linked_entity_id IS NOT NULL",
        )
        .all() as Array<{session_id?: string; linked_entity_id?: string}>;
      for (const row of taskRows) {
        const sid = asTrimmedString(row.session_id);
        const cid = asTrimmedString(row.linked_entity_id);
        if (!sid || !cid) continue;
        const set = linkedByChangeId.get(cid) ?? new Set<string>();
        set.add(sid);
        linkedByChangeId.set(cid, set);
      }
    } catch {
      // Ignore optional linkage table errors.
    }
  }

  const frozen: FrozenWorkflowRecord[] = [];
  const unfrozen: WorkflowScopeRecord[] = [];
  const rows = db
    .prepare(
      'SELECT id, change_id, workspace_path, review_group_id, record_json FROM req_spec_workflows ORDER BY updated_at DESC, id DESC',
    )
    .all() as Array<{
    id?: string;
    change_id?: string;
    workspace_path?: string;
    review_group_id?: string;
    record_json?: string;
  }>;
  for (const row of rows) {
    const rec = parseJsonObject(
      row.record_json,
    ) as Partial<RequirementSpecWorkflow>;
    const id = asTrimmedString(rec.id) || asTrimmedString(row.id);
    const changeId =
      asTrimmedString(rec.changeId) || asTrimmedString(row.change_id);
    const workspacePath =
      asTrimmedString(rec.workspacePath) || asTrimmedString(row.workspace_path);
    const baseScope: WorkflowScopeRecord = {
      id,
      changeId,
      workspacePath,
      normalizedWorkspacePath: normalizeCleanupPath(workspacePath),
      repoId: asTrimmedString(rec.repoId),
      userInputSessionId: asTrimmedString(rec.userInput?.sessionId),
      reviewGroupId:
        asTrimmedString(rec.reviewGroupId) ||
        asTrimmedString(row.review_group_id),
      linkedSessionIds: linkedByChangeId.get(changeId) ?? new Set<string>(),
    };
    const freezeManifest = rec.freezeManifest;
    const integrity = rec.integrity;
    const frozenAt = asTrimmedString(freezeManifest?.frozenAt);
    const frozenMs = parseTimestampMs(frozenAt);
    if (frozenAt && Number.isFinite(frozenMs) && integrity?.ok === true) {
      frozen.push({
        ...baseScope,
        frozenAt,
        frozenMs,
      });
    } else if (changeId) {
      unfrozen.push(baseScope);
    }
  }
  return {frozen, unfrozen};
}

export function loadFrozenWorkflowCutoffs(
  db: DatabaseSync,
): FrozenWorkflowCutoffs {
  const {frozen} = loadWorkflowRecords(db);
  const byReviewGroupId = new Map<string, string>();
  const byWorkspacePath = new Map<string, string>();
  for (const wf of frozen) {
    if (wf.reviewGroupId) {
      const prev = byReviewGroupId.get(wf.reviewGroupId);
      if (
        !prev ||
        compareTime(wf.frozenMs, wf.frozenAt, parseTimestampMs(prev), prev) > 0
      ) {
        byReviewGroupId.set(wf.reviewGroupId, wf.frozenAt);
      }
    }
    if (wf.normalizedWorkspacePath) {
      const prev = byWorkspacePath.get(wf.normalizedWorkspacePath);
      if (
        !prev ||
        compareTime(wf.frozenMs, wf.frozenAt, parseTimestampMs(prev), prev) > 0
      ) {
        byWorkspacePath.set(wf.normalizedWorkspacePath, wf.frozenAt);
      }
    }
  }
  return {byReviewGroupId, byWorkspacePath};
}

function loadSessionWorkspacePaths(db: DatabaseSync): Map<string, string> {
  const map = new Map<string, string>();
  if (!tableExists(db, 'v4_master_sessions')) return map;
  try {
    const rows = db
      .prepare('SELECT id, workspace_path FROM v4_master_sessions')
      .all() as Array<{id?: string; workspace_path?: string}>;
    for (const row of rows) {
      const id = asTrimmedString(row.id);
      const ws = normalizeCleanupPath(asTrimmedString(row.workspace_path));
      if (id && ws) map.set(id, ws);
    }
  } catch {
    // Ignore optional table errors.
  }
  return map;
}

function loadRepositoryPaths(db: DatabaseSync): Map<string, string> {
  const map = new Map<string, string>();
  if (!tableExists(db, 'repositories')) return map;
  try {
    const rows = db
      .prepare('SELECT id, local_path FROM repositories')
      .all() as Array<{id?: string; local_path?: string}>;
    for (const row of rows) {
      const id = asTrimmedString(row.id);
      const localPath = normalizeCleanupPath(asTrimmedString(row.local_path));
      if (id && localPath) map.set(id, localPath);
    }
  } catch {
    // Ignore optional table errors.
  }
  return map;
}

function workflowBelongsToThread(
  wf: WorkflowScopeRecord,
  thread: ThreadCandidate,
  sessionWs: string,
  repoWs: string,
): boolean {
  const sessionMatches =
    (wf.userInputSessionId && wf.userInputSessionId === thread.sessionId) ||
    wf.linkedSessionIds.has(thread.sessionId);
  const repoMatches = Boolean(wf.repoId && wf.repoId === thread.repoId);
  const wsMatches = Boolean(
    wf.normalizedWorkspacePath &&
    ((sessionWs && wf.normalizedWorkspacePath === sessionWs) ||
      (repoWs && wf.normalizedWorkspacePath === repoWs)),
  );
  return sessionMatches || repoMatches || wsMatches;
}

function isStrictlyBeforeFreeze(
  thread: ThreadCandidate,
  wf: FrozenWorkflowRecord,
): boolean {
  return (
    compareTime(thread.createdMs, thread.createdAt, wf.frozenMs, wf.frozenAt) <
      0 &&
    compareTime(thread.updatedMs, thread.updatedAt, wf.frozenMs, wf.frozenAt) <
      0
  );
}

function findMatchingFrozenWorkflow(
  thread: ThreadCandidate,
  frozenWorkflows: readonly FrozenWorkflowRecord[],
  unfrozenWorkflows: readonly WorkflowScopeRecord[],
  sessionWorkspacePaths: ReadonlyMap<string, string>,
  repoPaths: ReadonlyMap<string, string>,
): FrozenWorkflowRecord | null {
  if (hasExplicitFrozenBinding(thread)) return null;
  if (thread.hasMultipleSpecChangeIds) return null;

  const sessionWs = sessionWorkspacePaths.get(thread.sessionId) ?? '';
  const repoWs = repoPaths.get(thread.repoId) ?? '';
  const matchingFrozen = frozenWorkflows.filter(wf =>
    workflowBelongsToThread(wf, thread, sessionWs, repoWs),
  );
  if (matchingFrozen.length === 0) return null;

  const matchingUnfrozenChangeIds = new Set(
    unfrozenWorkflows
      .filter(wf => workflowBelongsToThread(wf, thread, sessionWs, repoWs))
      .map(wf => wf.changeId.toLowerCase())
      .filter(Boolean),
  );

  const threadChangeId = (
    thread.specChangeId ||
    thread.localBinding?.changeId ||
    ''
  ).toLowerCase();

  if (threadChangeId) {
    if (matchingUnfrozenChangeIds.has(threadChangeId)) {
      return null;
    }
    const exact = matchingFrozen
      .filter(wf => wf.changeId.toLowerCase() === threadChangeId)
      .sort((a, b) =>
        compareTime(b.frozenMs, b.frozenAt, a.frozenMs, a.frozenAt),
      )[0];
    if (!exact) return null;
    return isStrictlyBeforeFreeze(thread, exact) ? exact : null;
  }

  if (thread.localBinding?.workflowId) {
    const boundFrozen = matchingFrozen.find(
      wf => wf.id === thread.localBinding?.workflowId,
    );
    if (!boundFrozen) return null;
    return isStrictlyBeforeFreeze(thread, boundFrozen) ? boundFrozen : null;
  }

  // Only spec-document phase threads may fall back to latestFrozen, and never
  // when an unfrozen workflow exists in the same workspace/session.
  if (!thread.isSpecDocPhase) return null;
  if (matchingUnfrozenChangeIds.size > 0) return null;

  const latestFrozen = matchingFrozen
    .slice()
    .sort((a, b) =>
      compareTime(b.frozenMs, b.frozenAt, a.frozenMs, a.frozenAt),
    )[0];
  if (!latestFrozen) return null;
  return isStrictlyBeforeFreeze(thread, latestFrozen) ? latestFrozen : null;
}

function loadThreadCandidates(
  db: DatabaseSync,
  options?: {readonly sessionId?: string; readonly repoId?: string},
): ThreadCandidate[] {
  if (!tableExists(db, 'chief_threads')) return [];

  const hasRemovedTable = tableExists(db, 'v4_removed_threads');
  const clauses: string[] = [];
  const params: string[] = [];
  if (hasRemovedTable) {
    clauses.push(
      'NOT EXISTS (SELECT 1 FROM v4_removed_threads r WHERE r.thread_id = t.id)',
    );
  }
  if (options?.sessionId) {
    clauses.push('t.session_id = ?');
    params.push(options.sessionId);
  }
  if (options?.repoId) {
    clauses.push('t.repo_id = ?');
    params.push(options.repoId);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const cols = new Set(
    (
      db.prepare('PRAGMA table_info(chief_threads)').all() as Array<{
        name?: string;
      }>
    ).map(c => String(c.name ?? '')),
  );
  const createdCol = cols.has('created_at') ? 't.created_at' : "''";
  const orcaTaskCol = cols.has('orca_task_id') ? 't.orca_task_id' : 'NULL';

  const rows = db
    .prepare(
      `SELECT t.id, t.session_id, t.repo_id, t.bot_id, t.mode, t.status, t.scope_json,
              ${createdCol} AS created_at, t.updated_at, ${orcaTaskCol} AS orca_task_id
       FROM chief_threads t
       ${whereSql}`,
    )
    .all(...params) as Array<Record<string, unknown>>;
  if (rows.length === 0) return [];

  const archivedByThread = new Map<string, number | null>();
  if (tableExists(db, 'v4_thread_user_meta')) {
    const metaRows = db
      .prepare('SELECT thread_id, archived FROM v4_thread_user_meta')
      .all() as Array<{thread_id?: string; archived?: number | null}>;
    for (const m of metaRows) {
      const tid = asTrimmedString(m.thread_id);
      if (!tid) continue;
      archivedByThread.set(
        tid,
        m.archived === null || m.archived === undefined
          ? null
          : Number(m.archived),
      );
    }
  }

  const rewoundIds = new Set<string>();
  if (tableExists(db, 'v4_rewound_threads')) {
    try {
      const rewoundRows = db
        .prepare('SELECT thread_id FROM v4_rewound_threads')
        .all() as Array<{thread_id?: string}>;
      for (const r of rewoundRows) {
        const tid = asTrimmedString(r.thread_id);
        if (tid) rewoundIds.add(tid);
      }
    } catch {
      // Ignore view errors on partial test schemas.
    }
  }

  const bindingByThread = new Map<string, TaskBindingInfo>();
  const integrationByThread = new Map<string, FrozenIntegrationInfo>();
  const latestReopenByThread = new Map<string, number>();
  const draftDocsByThread = new Map<string, DraftDocumentsInfo>();
  const localBindingByThread = new Map<string, LocalTaskBindingInfo>();

  if (tableExists(db, 'chief_thread_events')) {
    const eventClauses: string[] = [
      "e.kind IN ('frozen-task-binding','frozen-integration','draft-documents-written','local-task-binding','operator-reopen','node-repair')",
    ];
    const eventParams: string[] = [];
    if (options?.sessionId) {
      eventClauses.push('t.session_id = ?');
      eventParams.push(options.sessionId);
    }
    if (options?.repoId) {
      eventClauses.push('t.repo_id = ?');
      eventParams.push(options.repoId);
    }
    const eventSql =
      options?.sessionId || options?.repoId
        ? `SELECT e.id, e.thread_id, e.kind, e.data_json, e.created_at
           FROM chief_thread_events e
           JOIN chief_threads t ON t.id = e.thread_id
           WHERE ${eventClauses.join(' AND ')}
           ORDER BY e.id ASC`
        : `SELECT e.id, e.thread_id, e.kind, e.data_json, e.created_at
           FROM chief_thread_events e
           WHERE ${eventClauses[0]}
           ORDER BY e.id ASC`;
    const eventRows = db.prepare(eventSql).all(...eventParams) as Array<{
      id?: number;
      thread_id?: string;
      kind?: string;
      data_json?: string;
      created_at?: string;
    }>;
    for (const ev of eventRows) {
      const tid = asTrimmedString(ev.thread_id);
      if (!tid) continue;
      const evId = Number(ev.id ?? 0);
      if (ev.kind === 'operator-reopen' || ev.kind === 'node-repair') {
        const prev = latestReopenByThread.get(tid) ?? 0;
        if (evId > prev) latestReopenByThread.set(tid, evId);
        continue;
      }
      const data = parseJsonObject(ev.data_json);
      if (ev.kind === 'frozen-task-binding') {
        bindingByThread.set(tid, {
          taskId: asTrimmedString(data.taskId),
          code: asTrimmedString(data.code),
          workflowId: asTrimmedString(data.workflowId),
          frozenAt: asTrimmedString(data.frozenAt),
          changeId: asTrimmedString(data.changeId),
        });
      } else if (ev.kind === 'frozen-integration') {
        integrationByThread.set(tid, {
          eventId: evId,
          taskId: asTrimmedString(data.taskId),
          code: asTrimmedString(data.code),
          workflowId: asTrimmedString(data.workflowId),
          frozenAt: asTrimmedString(data.frozenAt),
          createdAt: asTrimmedString(ev.created_at),
        });
      } else if (ev.kind === 'draft-documents-written') {
        const rawFiles = Array.isArray(data.files)
          ? data.files
              .filter((f): f is string => typeof f === 'string')
              .map(normalizeScopeEntry)
              .filter(Boolean)
          : [];
        draftDocsByThread.set(tid, {
          changeId: asTrimmedString(data.changeId),
          workflowId: asTrimmedString(data.workflowId),
          files: rawFiles,
          createdAt: asTrimmedString(ev.created_at),
        });
      } else if (ev.kind === 'local-task-binding') {
        localBindingByThread.set(tid, {
          workflowId: asTrimmedString(data.workflowId),
          changeId: asTrimmedString(data.changeId),
          code: asTrimmedString(data.code),
          taskId: asTrimmedString(data.taskId),
        });
      }
    }
  }

  return rows.map(row => {
    const id = asTrimmedString(row.id);
    const updatedAt = asTrimmedString(row.updated_at);
    const rawCreatedAt = asTrimmedString(row.created_at);
    const createdAt = rawCreatedAt || updatedAt;
    const scopePaths = parseScopePaths(row.scope_json);
    const draftDocs = draftDocsByThread.get(id) ?? null;
    const specDocPaths = [
      ...new Set([
        ...scopePaths.filter(isSpecDocPath),
        ...(draftDocs?.files ?? []),
      ]),
    ].sort();
    const changeIdsFromScope = [
      ...new Set([
        ...scopePaths.map(extractChangeIdFromPath).filter(Boolean),
        ...(draftDocs?.files ?? [])
          .map(extractChangeIdFromPath)
          .filter(Boolean),
      ]),
    ];
    const hasMultipleSpecChangeIds = changeIdsFromScope.length > 1;
    const specChangeId = hasMultipleSpecChangeIds
      ? ''
      : draftDocs?.changeId ||
        (changeIdsFromScope.length === 1 ? changeIdsFromScope[0]! : '');
    const isSpecDocPhase =
      Boolean(draftDocs) ||
      (scopePaths.length > 0 && scopePaths.every(isSpecDocPath));

    return {
      id,
      sessionId: asTrimmedString(row.session_id),
      repoId: asTrimmedString(row.repo_id),
      botId: asTrimmedString(row.bot_id),
      mode: asTrimmedString(row.mode).toLowerCase(),
      status: asTrimmedString(row.status).toLowerCase(),
      orcaTaskId: asTrimmedString(row.orca_task_id),
      createdAt,
      updatedAt: updatedAt || createdAt,
      createdMs: parseTimestampMs(createdAt),
      updatedMs: parseTimestampMs(updatedAt || createdAt),
      scopePaths,
      scopeKey: scopePaths.join('\n'),
      archivedFlag: archivedByThread.has(id)
        ? (archivedByThread.get(id) ?? null)
        : null,
      isRewound: rewoundIds.has(id),
      frozenBinding: bindingByThread.get(id) ?? null,
      frozenIntegration: integrationByThread.get(id) ?? null,
      latestReopenOrRepairEventId: latestReopenByThread.get(id) ?? 0,
      draftDocs,
      localBinding: localBindingByThread.get(id) ?? null,
      specChangeId,
      hasMultipleSpecChangeIds,
      specDocPaths,
      isSpecDocPhase,
    };
  });
}

export function findSupersededFailedThreads(
  db: DatabaseSync,
  options?: {readonly sessionId?: string; readonly repoId?: string},
): SupersededThreadMatch[] {
  const candidates = loadThreadCandidates(db, options);
  if (candidates.length === 0) return [];

  const groups = new Map<string, ThreadCandidate[]>();
  for (const candidate of candidates) {
    const key = `${candidate.sessionId}\0${candidate.repoId}`;
    const list = groups.get(key) ?? [];
    list.push(candidate);
    groups.set(key, list);
  }

  const {frozen: frozenWorkflows, unfrozen: unfrozenWorkflows} =
    loadWorkflowRecords(db);
  const sessionWorkspacePaths =
    frozenWorkflows.length > 0
      ? loadSessionWorkspacePaths(db)
      : new Map<string, string>();
  const repoPaths =
    frozenWorkflows.length > 0
      ? loadRepositoryPaths(db)
      : new Map<string, string>();

  const matches: SupersededThreadMatch[] = [];

  for (const group of groups.values()) {
    const succeeded = group.filter(isSucceededThread);
    for (const failed of group) {
      if (!FAILED_THREAD_STATUSES.has(failed.status)) continue;
      if (
        failed.archivedFlag === 1 ||
        failed.archivedFlag === 0 ||
        failed.isRewound
      ) {
        continue;
      }

      const taskSuperseder = succeeded.find(
        s =>
          matchesSameTaskBinding(failed, s) &&
          (isNewerSuccessor(s, failed) ||
            isSupersededByTaskIntegration(s, failed)),
      );
      if (taskSuperseder) {
        matches.push({
          threadId: failed.id,
          sessionId: failed.sessionId,
          repoId: failed.repoId,
          reason: 'superseded_by_task_binding',
          supersededByThreadId: taskSuperseder.id,
        });
        continue;
      }

      const failedIsWriteTask =
        hasExplicitTaskBinding(failed) ||
        !READ_ONLY_THREAD_MODES.has(failed.mode);
      const scopeSuperseder = failed.scopeKey
        ? succeeded.find(s => {
            if (!s.scopeKey || s.scopeKey !== failed.scopeKey) return false;
            if (hasConflictingTaskIdentity(failed, s)) return false;
            if (
              failedIsWriteTask &&
              READ_ONLY_THREAD_MODES.has(s.mode) &&
              !hasActiveFrozenIntegration(s)
            ) {
              return false;
            }
            return isNewerSuccessor(s, failed);
          })
        : undefined;
      if (scopeSuperseder) {
        matches.push({
          threadId: failed.id,
          sessionId: failed.sessionId,
          repoId: failed.repoId,
          reason: 'superseded_by_scope',
          supersededByThreadId: scopeSuperseder.id,
        });
        continue;
      }

      const specPhaseSuperseder = succeeded.find(
        s => matchesSameSpecDocPhase(failed, s) && isNewerSuccessor(s, failed),
      );
      if (specPhaseSuperseder) {
        matches.push({
          threadId: failed.id,
          sessionId: failed.sessionId,
          repoId: failed.repoId,
          reason: 'superseded_by_spec_phase',
          supersededByThreadId: specPhaseSuperseder.id,
        });
        continue;
      }

      const frozenWf = findMatchingFrozenWorkflow(
        failed,
        frozenWorkflows,
        unfrozenWorkflows,
        sessionWorkspacePaths,
        repoPaths,
      );
      if (frozenWf) {
        matches.push({
          threadId: failed.id,
          sessionId: failed.sessionId,
          repoId: failed.repoId,
          reason: 'pre_freeze_spec_draft',
          workflowId: frozenWf.id,
        });
      }
    }
  }

  return matches;
}

function ensureThreadUserMetaTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS v4_thread_user_meta (
      thread_id TEXT PRIMARY KEY,
      pinned INTEGER,
      unread INTEGER,
      completed INTEGER,
      custom_title TEXT,
      section TEXT,
      parent_thread_id TEXT,
      forked_from_thread_id TEXT,
      archived INTEGER,
      keep_awake INTEGER,
      pr_json TEXT,
      updated_at TEXT NOT NULL
    )
  `);
}

function isReadOnlyOrBusySqliteError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /readonly|read-only|attempt to write a readonly database|SQLITE_BUSY|database is locked|database table is locked/i.test(
    msg,
  );
}

export function archiveSupersededFailedThreads(
  db: DatabaseSync,
  options?: CleanupSupersededThreadsOptions,
): CleanupSupersededThreadsResult {
  const matches = findSupersededFailedThreads(db, options);
  if (matches.length === 0) {
    return {archivedThreadIds: [], matches: [], persisted: false};
  }

  const now = options?.now ?? new Date().toISOString();
  const archivedThreadIds: string[] = [];
  const savepoint = 'sp_archive_superseded_threads';

  try {
    db.exec(`SAVEPOINT ${savepoint}`);
    try {
      ensureThreadUserMetaTable(db);
      const stmt = db.prepare(
        `INSERT INTO v4_thread_user_meta (thread_id, archived, unread, updated_at)
         VALUES (?, 1, 0, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           archived = 1,
           unread = 0,
           updated_at = excluded.updated_at
         WHERE v4_thread_user_meta.archived IS NULL`,
      );
      for (const match of matches) {
        const res = stmt.run(match.threadId, now);
        if (Number(res.changes ?? 0) > 0) {
          archivedThreadIds.push(match.threadId);
        }
      }
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return {archivedThreadIds, matches, persisted: true};
    } catch (innerErr) {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      } catch {
        // Ignore rollback failure on read-only or busy handles.
      }
      throw innerErr;
    }
  } catch (err) {
    if (isReadOnlyOrBusySqliteError(err)) {
      return {archivedThreadIds: [], matches, persisted: false};
    }
    throw err;
  }
}
