import {previousNativeSelection} from './previous-native-selection.ts';
import {currentRepository} from '../persistence/project-identity.ts';
import {sessionWorkflowScope} from './workflow-scope.ts';
import {
  availableLocalTasks,
  localTaskAuthor,
} from '../spec-workflow/local-task-plan.ts';
import {
  frozenPlan,
  frozenProgress,
  type ThreadFact,
} from './frozen-task-progress.ts';
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import {dirname, join, relative, isAbsolute} from 'node:path';
import {
  boundTaskExecution,
  frozenExecution,
} from '../spec-workflow/frozen-execution.ts';
import {authorizedEntryLink} from '../spec-workflow/entry-link-repair.ts';
import {frozenTestFiles} from '../spec-workflow/initial-verification.ts';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import type {QualityExecution} from '../../shared/quality-acceptance.ts';
import {acceptanceSpecDigest} from '../verification/testing/acceptance-plan.ts';
import {isCompleteTestPass} from '../verification/testing/report.ts';
import {parseBotRoomSessionId} from '../../shared/bot-group.ts';
import type {SessionJournalEntry} from '../../shared/session-journal-types.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {
  parseTasksMarkdown,
  taskCardEntries,
  taskCardFile,
} from '../orchestration/spec-task-graph.ts';
import {
  normalizePlanTaskStatus,
  normalizePlanTaskTitle,
  summarizeSessionPlan,
  type PlanUpdatePhaseInput,
  type SessionPlanHistoryEntry,
  type SessionPlanPhase,
  type SessionPlanSource,
  type SessionPlanTaskItem,
  type SessionPlanTaskStatus,
  type SessionPlanView,
} from '../../shared/session-plan-types.ts';
import type {ConversationPlanItem, V4SseEvent} from '../../shared/v4-types.ts';
import {
  failedCandidateCheck,
  nodeRepairFindings,
  historicalSignoffs,
  nodeAcceptancePlan,
  originalTestInputs,
} from '../verification/testing/node-acceptance.ts';
import {SessionJournalStore} from './session-journal-store.ts';
import {draftDocumentWorkflow} from '../spec-workflow/draft-document-gate.ts';
import {
  SpecWorkflowStore,
  availableWorkflow,
} from '../spec-workflow/spec-workflow-store.ts';

const DEFAULT_CHANNEL_ID = 'ch-req-room';
const DEFAULT_PHASE_TITLE = 'Phase 1: 执行计划';
const DEFAULT_THREADS_PHASE_TITLE = 'Phase 1: 执行线程';

interface RawPhaseSeed {
  readonly id: string;
  readonly title: string;
  readonly order: number;
  readonly tasks: SessionPlanTaskItem[];
}

export interface ProjectSessionPlanOptions {
  readonly repairThreadId?: string;
  readonly channelId?: string;
  readonly journalStore?: SessionJournalStore;
  readonly workspacePath?: string;
}

export interface NormalizedPlanUpdatePayload {
  readonly phases: readonly PlanUpdatePhaseInput[];
  readonly items: readonly ConversationPlanItem[];
}

const trimStr = (val: unknown): string =>
  typeof val === 'string' ? val.trim() : '';

export function mapThreadStatusToPlanStatus(
  rawStatus: string | null | undefined,
): SessionPlanTaskStatus {
  switch ((rawStatus ?? '').trim().toLowerCase()) {
    case 'done':
    case 'completed':
    case 'passed':
      return 'completed';
    case 'running':
    case 'starting':
    case 'monitoring':
    case 'waiting':
    case 'dispatched':
    case 'in_progress':
    case 'active':
      return 'in_progress';
    case 'failed':
    case 'circuit_broken':
    case 'interrupted':
      return 'failed';
    case 'paused':
    case 'awaiting_human':
    case 'stalled':
    case 'blocked':
      return 'blocked';
    default:
      return 'pending';
  }
}

function tableExists(store: ForgeStore, name: string): boolean {
  try {
    const row = store.db
      .prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(name) as {ok?: number} | undefined;
    return row?.ok === 1;
  } catch {
    return false;
  }
}

function formatPhaseTitle(order: number, rawTitle: string): string {
  const cleaned = normalizePlanTaskTitle(rawTitle, 96);
  if (!cleaned) return `Phase ${order}`;
  return /^(?:Phase\s*\d+|P\d+|阶段\s*\d+)/i.test(cleaned)
    ? cleaned
    : `Phase ${order}: ${cleaned}`;
}

function stripLeadingTaskCode(rawTitle: string): {
  readonly explicitCode: string | null;
  readonly title: string;
} {
  const cleaned = normalizePlanTaskTitle(rawTitle);
  const m = cleaned.match(
    /^(?:Task\s+(\d+(?:\.\d+)*)|T(\d+(?:\.\d+)*))\s*[:：·-]?\s+(.+)$/i,
  );
  return m
    ? {
        explicitCode: `Task ${m[1] ?? m[2]!}`,
        title: normalizePlanTaskTitle(m[3]!),
      }
    : {explicitCode: null, title: cleaned};
}

function normalizeTaskCode(
  rawCode: unknown,
  phaseOrder: number,
  taskOrder: number,
): string {
  const s = trimStr(rawCode);
  if (!s) return `Task ${phaseOrder}.${taskOrder}`;
  if (/^Task\s+/i.test(s)) return `Task ${s.replace(/^Task\s+/i, '').trim()}`;
  if (/^T\d/i.test(s)) return `Task ${s.slice(1)}`;
  return /^\d+(?:\.\d+)*$/.test(s) ? `Task ${s}` : s;
}

function toStringList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const cleaned = value
    .map(v => trimStr(v))
    .filter((v): v is string => Boolean(v));
  return cleaned.length > 0 ? cleaned : undefined;
}

function buildTaskSeed(
  rec: Record<string, unknown>,
  body: string,
  phase: {readonly id: string; readonly title: string; readonly order: number},
  taskIdx: number,
  fallbackTs: string,
): SessionPlanTaskItem | null {
  const {explicitCode, title} = stripLeadingTaskCode(body);
  if (!title) return null;
  const linkedThreadId = trimStr(rec.linkedThreadId);
  const ownerLabel = trimStr(rec.ownerLabel);
  const executionGroupId = trimStr(rec.executionGroupId);
  const description = trimStr(rec.description);
  const specFile = trimStr(rec.specFile);
  const checkpointId = trimStr(rec.checkpointId);
  const verifyCommand = trimStr(rec.verifyCommand);
  const reqIds = toStringList(rec.reqIds);
  const fileScope = toStringList(rec.fileScope);
  const deps =
    Array.isArray(rec.deps) && !rec.deps.length ? [] : toStringList(rec.deps);
  return {
    id: trimStr(rec.id) || `${phase.id}-task-${taskIdx}`,
    code: normalizeTaskCode(rec.code ?? explicitCode, phase.order, taskIdx),
    title,
    ...(description ? {description} : {}),
    ...(specFile ? {specFile} : {}),
    ...(checkpointId ? {checkpointId} : {}),
    ...(rec.stale === true ? {stale: true} : {}),
    ...(reqIds ? {reqIds} : {}),
    ...(fileScope ? {fileScope} : {}),
    ...(verifyCommand ? {verifyCommand} : {}),
    ...(deps ? {deps} : {}),
    phaseId: phase.id,
    phaseTitle: phase.title,
    status: normalizePlanTaskStatus(rec.status) ?? 'pending',
    ...(linkedThreadId ? {linkedThreadId} : {}),
    ...(ownerLabel ? {ownerLabel} : {}),
    ...(executionGroupId ? {executionGroupId} : {}),
    updatedAt: trimStr(rec.updatedAt) || fallbackTs,
  };
}

function parseSnapshotPhases(
  payload: Record<string, unknown>,
  fallbackTs: string,
  appendTo: readonly PlanUpdatePhaseInput[] = [],
): RawPhaseSeed[] {
  const offset = appendTo.reduce(
    (max, phase) => Math.max(max, phase.order ?? 0),
    appendTo.length,
  );
  const existingIds = new Set(appendTo.map(p => p.id));
  const phases: RawPhaseSeed[] = [];
  const rawPhases = Array.isArray(payload.phases) ? payload.phases : [];
  if (rawPhases.length) {
    for (const rawPhase of rawPhases) {
      if (!rawPhase || typeof rawPhase !== 'object') continue;
      const pRec = rawPhase as Record<string, unknown>;
      if (existingIds.has(trimStr(pRec.id))) continue;
      const rawTasks = Array.isArray(pRec.tasks) ? pRec.tasks : [];
      if (rawTasks.length === 0) continue;
      const order =
        !offset &&
        typeof pRec.order === 'number' &&
        Number.isFinite(pRec.order) &&
        pRec.order > 0
          ? Math.floor(pRec.order)
          : offset + phases.length + 1;
      const phase: RawPhaseSeed = {
        id: trimStr(pRec.id) || `phase-${order}`,
        title: formatPhaseTitle(order, trimStr(pRec.title) || `Phase ${order}`),
        order,
        tasks: [],
      };
      for (const rawTask of rawTasks) {
        if (!rawTask || typeof rawTask !== 'object') continue;
        const tRec = rawTask as Record<string, unknown>;
        const body = trimStr(tRec.title ?? tRec.content);
        const task = body
          ? buildTaskSeed(tRec, body, phase, phase.tasks.length + 1, fallbackTs)
          : null;
        if (task) phase.tasks.push(task);
      }
      if (phase.tasks.length > 0) phases.push(phase);
    }
    phases.sort((a, b) => a.order - b.order);
  }

  if (
    !phases.length &&
    !(offset && rawPhases.length) &&
    Array.isArray(payload.items) &&
    payload.items.length > 0
  ) {
    const phaseMap = new Map<string, RawPhaseSeed>();
    for (const rawItem of payload.items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as Record<string, unknown>;
      if (existingIds.has(trimStr(item.phaseId))) continue;
      const rawText = trimStr(item.title ?? item.content);
      if (!rawText) continue;
      const bracket = rawText.match(/^\[([^\]]+)\]\s*(.+)$/);
      const phaseLabel =
        trimStr(item.phaseTitle ?? item.phase) ||
        bracket?.[1]?.trim() ||
        DEFAULT_PHASE_TITLE;
      const phaseKey = trimStr(item.phaseId) || phaseLabel.toLowerCase();
      let phase = phaseMap.get(phaseKey);
      if (!phase) {
        const order = offset + phaseMap.size + 1;
        phase = {
          id: trimStr(item.phaseId) || `phase-${order}`,
          title: formatPhaseTitle(order, phaseLabel),
          order,
          tasks: [],
        };
        phaseMap.set(phaseKey, phase);
      }
      const task = buildTaskSeed(
        item,
        bracket?.[2]?.trim() ?? rawText,
        phase,
        phase.tasks.length + 1,
        fallbackTs,
      );
      if (task) phase.tasks.push(task);
    }
    phases.push(
      ...Array.from(phaseMap.values()).filter(p => p.tasks.length > 0),
    );
  }

  // Older appends changed only order, leaving the heading and local task numbers behind.
  const used = new Set(appendTo.flatMap(p => p.tasks.map(t => t.code)));
  const prefix = /^(Phase\s*|阶段\s*P?|P)([1-9]\d*)(?=\s|[:：·-]|$)/i;
  return phases.map(phase => {
    const oldOrder = prefix.exec(phase.title)?.[2];
    const title =
      Number(oldOrder) < phase.order
        ? phase.title.replace(prefix, (_, label: string) => label + phase.order)
        : phase.title;
    const tasks = phase.tasks.map((task, index) => {
      const local = /^Task (\d+)\.\d+$/.exec(task.code);
      let code = task.code;
      if (
        local &&
        (used.has(code) || (title !== phase.title && local[1] === oldOrder))
      ) {
        let n = index + 1;
        do {
          code = normalizeTaskCode(null, phase.order, n++);
        } while (used.has(code));
      }
      used.add(code);
      return {...task, phaseTitle: title, code};
    });
    return {...phase, title, tasks};
  });
}

export function normalizePlanUpdatePayload(
  rawArgs: unknown,
  priorPhases: readonly PlanUpdatePhaseInput[] = [],
): NormalizedPlanUpdatePayload | null {
  if (!rawArgs || typeof rawArgs !== 'object') return null;
  const record = rawArgs as Record<string, unknown>;
  const rawPhases = Array.isArray(record.phases) ? record.phases : null;
  const rawItems = Array.isArray(record.items) ? record.items : null;
  if (!rawPhases?.length && !rawItems?.length) return null;

  if (rawPhases?.length) {
    for (const p of rawPhases.slice(0, 12)) {
      if (!p || typeof p !== 'object') return null;
      const pRec = p as Record<string, unknown>;
      if (
        !trimStr(pRec.title) ||
        !Array.isArray(pRec.tasks) ||
        pRec.tasks.length === 0
      ) {
        return null;
      }
      for (const tk of pRec.tasks.slice(0, 24)) {
        if (!tk || typeof tk !== 'object') return null;
        const tRec = tk as Record<string, unknown>;
        if (
          !trimStr(tRec.title ?? tRec.content) ||
          !normalizePlanTaskStatus(tRec.status)
        ) {
          return null;
        }
      }
    }
  } else if (rawItems?.length) {
    for (const entry of rawItems.slice(0, 48)) {
      if (!entry || typeof entry !== 'object') return null;
      const item = entry as Record<string, unknown>;
      if (
        !trimStr(item.title ?? item.content) ||
        !normalizePlanTaskStatus(item.status)
      ) {
        return null;
      }
    }
  }

  const appendTo = record.mode === 'append_phase' ? priorPhases : [];
  const parsed = parseSnapshotPhases(
    record,
    new Date().toISOString(),
    appendTo,
  );
  if (!parsed.length && !appendTo.length) return null;

  const phases: PlanUpdatePhaseInput[] = parsed.map(phase => ({
    id: phase.id,
    title: phase.title,
    order: phase.order,
    tasks: phase.tasks.map(task => ({
      id: task.id,
      code: task.code,
      title: task.title,
      content: task.title,
      ...(task.description ? {description: task.description} : {}),
      ...(task.specFile ? {specFile: task.specFile} : {}),
      ...(task.checkpointId ? {checkpointId: task.checkpointId} : {}),
      ...(task.stale ? {stale: true} : {}),
      ...(task.reqIds ? {reqIds: task.reqIds} : {}),
      ...(task.fileScope ? {fileScope: task.fileScope} : {}),
      ...(task.verifyCommand ? {verifyCommand: task.verifyCommand} : {}),
      ...(task.deps ? {deps: task.deps} : {}),
      status: task.status,
      ...(task.ownerLabel ? {ownerLabel: task.ownerLabel} : {}),
      ...(task.executionGroupId
        ? {executionGroupId: task.executionGroupId}
        : {}),
      ...(task.linkedThreadId ? {linkedThreadId: task.linkedThreadId} : {}),
    })),
  }));

  const merged = [...appendTo, ...phases];
  const items = conversationPlanItems(merged);
  return items.length > 0 ? {phases: merged, items} : null;
}

function taskRange(code?: string) {
  return /^(?:Task\s+|T)(\d+)\s*(?:[-–—~至])\s*(?:Task\s+|T)?(\d+)$/i.exec(
    code ?? '',
  );
}

export function validatePlanReplacement(
  prior: readonly PlanUpdatePhaseInput[],
  next: readonly PlanUpdatePhaseInput[],
) {
  const seen = new Set<string>();
  const tasks = next.flatMap(p => p.tasks);
  for (const task of tasks) {
    const id = task.id?.toLowerCase();
    if (id && seen.has(id))
      throw new Error(
        'Duplicate task ID ' + task.id + '. Keep one row per task.',
      );
    if (id) seen.add(id);
    if (taskRange(task.code))
      throw new Error(
        'Keep one row per task instead of ' +
          task.code +
          '. Use amend for status changes. The previous plan is unchanged.',
      );
  }
  const byId = new Map(tasks.map(t => [t.id?.toLowerCase(), t]));
  for (const old of prior.flatMap(p => p.tasks)) {
    if (!old.id || !old.title) continue;
    const replacement = byId.get(old.id.toLowerCase());
    if (!replacement || replacement.title === old.title) continue;
    if (tasks.some(t => t !== replacement && t.title === old.title))
      throw new Error(
        'Keep ' +
          old.id +
          ' for "' +
          old.title +
          '". Use a new ID for new work. The previous plan is unchanged.',
      );
  }
}

export function activeSnapshotPhases(
  snapshot: SessionJournalEntry,
  previous?: SessionJournalEntry,
) {
  const phases = parseSnapshotPhases(snapshot.payload, snapshot.updatedAt);
  if (
    !previous ||
    (snapshot.payload.changeId &&
      previous.payload.changeId &&
      snapshot.payload.changeId !== previous.payload.changeId) ||
    !phases.some(p => p.tasks.some(t => taskRange(t.code)))
  )
    return phases;
  // Older replacements combined rows and copied a displaced task's title onto its old ID.
  const prior = parseSnapshotPhases(previous.payload, previous.updatedAt);
  const ids = new Set(phases.flatMap(p => p.tasks.map(t => t.id)));
  const referenced = new Set(
    phases.flatMap(p => p.tasks.flatMap(t => t.deps ?? [])),
  );
  return phases.map(phase => {
    const old = prior.find(p => p.id === phase.id);
    if (!old) return phase;
    const byId = new Map(old.tasks.map(t => [t.id, t]));
    const tasks = phase.tasks.flatMap(task => {
      const range = taskRange(task.code);
      if (!range) return [task];
      const first = old.tasks.findIndex(
        t => t.id === task.id && t.code === 'Task ' + range[1],
      );
      const last = old.tasks.findIndex(t => t.code === 'Task ' + range[2]);
      if (
        first < 0 ||
        last <= first ||
        last - first !== Number(range[2]) - Number(range[1])
      )
        return [task];
      const rows = old.tasks.slice(first, last + 1);
      if (rows.some((t, i) => t.code !== 'Task ' + (Number(range[1]) + i)))
        return [task];
      return rows
        .filter(t => t.id === task.id || !ids.has(t.id))
        .map(t => ({...t, phaseTitle: phase.title}));
    });
    for (const task of [...tasks]) {
      const priorTask = byId.get(task.id);
      if (
        task.status !== 'completed' ||
        priorTask?.title !== task.title ||
        priorTask.status === 'completed'
      )
        continue;
      const duplicate = tasks.find(
        t =>
          t.title === task.title &&
          t.status === 'blocked' &&
          !byId.has(t.id) &&
          !referenced.has(t.id) &&
          !t.linkedThreadId &&
          !t.specFile,
      );
      if (!duplicate || tasks.filter(t => t.title === task.title).length !== 2)
        continue;
      tasks.splice(tasks.indexOf(duplicate), 1);
      tasks[tasks.indexOf(task)] = {...task, status: duplicate.status};
    }
    return {...phase, tasks};
  });
}

export function handoffProgress(
  view: SessionPlanView,
  wf: Pick<
    RequirementSpecWorkflow,
    'id' | 'changeId' | 'taskBindings' | 'handedOffTaskIds'
  > & {
    freezeManifest?: {frozenAt: string} | null;
  },
) {
  const expected = wf.taskBindings;
  const frozenAt = wf.freezeManifest?.frozenAt;
  if (
    !expected?.length ||
    !frozenAt ||
    view.changeId !== wf.changeId ||
    view.source !== 'spec_tasks' ||
    view.missingTaskCards?.length ||
    expected.length !== wf.handedOffTaskIds.length
  )
    return;
  const bindings = view.phases
    .flatMap(p => p.tasks)
    .filter(t => !t.parentId && t.bindingId);
  if (
    bindings.length !== expected.length ||
    new Set(bindings.map(t => t.bindingId)).size !== expected.length ||
    bindings.some(
      t =>
        t.workflowId !== wf.id ||
        !wf.handedOffTaskIds.includes(t.bindingId!) ||
        !expected.some(
          b =>
            b.taskId === t.bindingId &&
            b.code === t.id &&
            b.frozenAt === frozenAt,
        ),
    )
  )
    return;
  const integrated = bindings.filter(
    t =>
      t.integratedTree &&
      t.reportedComplete &&
      t.linkedThreadId &&
      !t.stale &&
      !t.writerBusy,
  );
  const canDispatch = bindings.every(
    t =>
      !t.stale &&
      !t.writerBusy &&
      ((t.status === 'pending' && !t.linkedThreadId && !t.integratedTree) ||
        (integrated.includes(t) &&
          t.status === 'completed' &&
          t.acceptance?.state === 'passed')),
  );
  return {bindings, integrated, canDispatch};
}

export function conversationPlanItems(
  phases: readonly PlanUpdatePhaseInput[],
  unfinishedOnly = false,
): ConversationPlanItem[] {
  return phases.flatMap(phase =>
    phase.tasks
      .filter(
        task =>
          !unfinishedOnly ||
          (task.acceptance
            ? !!task.acceptance.basis && task.acceptance.state !== 'passed'
            : task.status !== 'completed'),
      )
      .map((task): ConversationPlanItem => ({
        content: `[${phase.title}] ${task.title ?? task.content ?? ''}`.slice(
          0,
          240,
        ),
        status:
          task.status === 'completed' || task.status === 'in_progress'
            ? task.status
            : 'pending',
      })),
  );
}

function resolveSessionWorkspacePath(
  store: ForgeStore,
  sessionId: string,
  explicitPath?: string,
): string | null {
  if (explicitPath && existsSync(explicitPath)) return explicitPath;
  try {
    const session = store.v4.getSession(sessionId);
    const registration = session?.repoId
      ? store.getRepository(session.repoId)
      : null;
    if (registration && !currentRepository(store, registration)) return null;
    if (session?.workspacePath && existsSync(session.workspacePath)) {
      return session.workspacePath;
    }
    const repo = session?.repoId ? store.getRepository(session.repoId) : null;
    if (repo?.localPath && existsSync(repo.localPath)) return repo.localPath;
  } catch {
    // Ignore missing session rows in isolated test stores.
  }
  return null;
}

function findActiveTasksMarkdownFile(
  store: ForgeStore,
  workspacePath: string,
  sessionId: string,
  channelId: string,
  onlyChange?: string,
  snapshotChange?: string,
): {readonly path: string; readonly mtimeMs: number} | null {
  const candidates: Array<{
    path: string;
    mtimeMs: number;
    changeId: string;
    managedRoot: boolean;
  }> = [];
  for (const rel of [join('docs', 'changes'), join('openspec', 'changes')]) {
    const baseDir = join(workspacePath, rel);
    const managedRoot = rel === join('docs', 'changes');
    if (!existsSync(baseDir)) continue;
    let names: string[];
    try {
      names = readdirSync(baseDir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (onlyChange && (name !== onlyChange || !managedRoot)) continue;
      if (name === 'archive' || name === '_archive' || name.startsWith('.')) {
        continue;
      }
      const p = join(baseDir, name, 'tasks.md');
      if (!existsSync(p)) continue;
      try {
        const st = statSync(p);
        if (st.isFile())
          candidates.push({
            path: p,
            mtimeMs: st.mtimeMs,
            changeId: name,
            managedRoot,
          });
      } catch {
        // Ignore unreadable files.
      }
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (onlyChange) return candidates[0] ?? null;
  if (snapshotChange)
    return candidates.find(c => c.changeId === snapshotChange) ?? null;
  if (candidates.length > 1 && tableExists(store, 'req_spec_workflows')) {
    if (tableExists(store, 'chief_thread_events')) {
      const recent = store.db
        .prepare(
          `SELECT w.change_id, MAX(e.id) AS latest FROM chief_thread_events e
         JOIN v4_visible_chief_threads t ON t.id=e.thread_id
         JOIN req_spec_workflows w ON w.id=json_extract(e.data_json,'$.workflowId')
         WHERE t.session_id=? AND t.source_session_id=? AND t.channel_id=?
         AND w.workspace_path=? AND e.kind IN ('local-task-binding','local-source-checked')
         GROUP BY w.change_id ORDER BY latest DESC`,
        )
        .all(sessionId, sessionId, channelId, workspacePath);
      for (const row of recent) {
        const file = candidates.find(
          c => c.managedRoot && c.changeId === row.change_id,
        );
        if (!file) continue;
        const workflow = SpecWorkflowStore.readByChangeId(
          store.db,
          workspacePath,
          file.changeId,
        );
        if (
          workflow &&
          availableLocalTasks(store, sessionId, channelId, workflow).some(
            t => t.current || t.active,
          )
        )
          return file;
      }
    }
    const registered = candidates.find(candidate => {
      if (!candidate.managedRoot) return false;
      const workflow = SpecWorkflowStore.readByChangeId(
        store.db,
        workspacePath,
        candidate.changeId,
      );
      return workflow?.generatedFiles?.includes(
        'docs/changes/' + candidate.changeId + '/tasks.md',
      );
    });
    if (registered) return registered;
  }
  if (candidates.length) return candidates[0]!;
  const rootTasks = join(workspacePath, 'tasks.md');
  if (existsSync(rootTasks)) {
    try {
      const st = statSync(rootTasks);
      if (st.isFile()) return {path: rootTasks, mtimeMs: st.mtimeMs};
    } catch {
      return null;
    }
  }
  return null;
}

function readTaskSpecMarkdown(
  tasksFilePath: string | undefined,
  taskId: string,
  explicitSpecFile?: string | null,
): {readonly specFile?: string; readonly markdown?: string} {
  if (!tasksFilePath) return {};
  const changeDir = dirname(tasksFilePath);
  const cleanId = taskId.replace(/[^a-zA-Z0-9._-]+/g, '');
  const candidates = [taskCardFile(cleanId, explicitSpecFile)];
  const tasksSubDir = join(changeDir, 'tasks');
  if (existsSync(tasksSubDir)) {
    try {
      const files = readdirSync(tasksSubDir);
      const lowerId = cleanId.toLowerCase();
      const numericOnly = lowerId.replace(/^(?:task[-_]?|t)/i, '');
      for (const f of files) {
        if (!f.toLowerCase().endsWith('.md')) continue;
        const fl = f.toLowerCase();
        if (
          fl === `${lowerId}.md` ||
          fl === `t${lowerId}.md` ||
          fl === `task-${numericOnly}.md` ||
          fl === `task_${numericOnly}.md` ||
          fl === `task-${lowerId}.md` ||
          fl.startsWith(`${lowerId}-`) ||
          fl.startsWith(`t${lowerId}-`) ||
          fl.startsWith(`task-${numericOnly}-`) ||
          fl.startsWith(`${lowerId}_`) ||
          fl.startsWith(`t${lowerId}_`)
        ) {
          candidates.push(`tasks/${f}`);
        }
      }
    } catch {
      // Ignore unreadable tasks subdirectory.
    }
  }
  for (const rel of candidates) {
    const abs = join(changeDir, rel);
    if (!existsSync(abs)) continue;
    try {
      const local = relative(realpathSync(changeDir), realpathSync(abs));
      if (local.startsWith('..') || isAbsolute(local)) continue;
      const st = statSync(abs);
      if (st.isFile() && st.size <= 64_000) {
        return {
          specFile: rel.replace(/\\/g, '/'),
          markdown: readFileSync(abs, 'utf8'),
        };
      }
    } catch {
      // Ignore unreadable task spec file.
    }
  }
  return explicitSpecFile ? {specFile: explicitSpecFile} : {};
}

function taskCardSteps(task: SessionPlanTaskItem): SessionPlanTaskItem[] {
  if (!task.markdown || task.parentId) return [];
  const steps: SessionPlanTaskItem[] = [];
  for (const step of taskCardEntries(task.markdown)) {
    const number = steps.length + 1;
    steps.push({
      id: task.id + '/step-' + number,
      code: task.code + ' · ' + number,
      title: step.title,
      parentId: task.id,
      phaseId: task.phaseId,
      phaseTitle: task.phaseTitle,
      specFile: task.specFile,
      ownerLabel: task.ownerLabel,
      reqIds: task.reqIds,
      updatedAt: task.updatedAt,
      status:
        step.checked === undefined
          ? task.status
          : step.checked
            ? 'completed'
            : 'pending',
      ...(number > 1 && step.checked === undefined
        ? {deps: [steps[number - 2]!.id]}
        : {}),
    });
  }
  return steps;
}

function parseSpecTasksMarkdown(
  markdown: string,
  updatedAt: string,
  tasksFilePath?: string,
): RawPhaseSeed[] {
  const parsed = parseTasksMarkdown(markdown);
  if (parsed.tasks.length === 0) return [];
  const phaseMap = new Map<string, RawPhaseSeed>();
  for (const stage of parsed.stages) {
    const order = phaseMap.size + 1;
    phaseMap.set(stage.stageId, {
      id: `phase-${stage.stageId.toLowerCase()}`,
      title: formatPhaseTitle(order, stage.name),
      order,
      tasks: [],
    });
  }
  for (const item of parsed.tasks) {
    let phase = phaseMap.get(item.stageId);
    if (!phase) {
      const order = phaseMap.size + 1;
      phase = {
        id: `phase-${item.stageId.toLowerCase()}`,
        title: formatPhaseTitle(order, item.stageName || `Phase ${order}`),
        order,
        tasks: [],
      };
      phaseMap.set(item.stageId, phase);
    }
    const split = item.title.match(/^([^：]{2,28})：(.+)$/);
    const {explicitCode, title} = stripLeadingTaskCode(
      split?.[1] ?? item.title,
    );
    const specDoc = readTaskSpecMarkdown(tasksFilePath, item.id, item.specFile);
    phase.tasks.push({
      id: item.id,
      ...(item.parentId ? {parentId: item.parentId} : {}),
      description:
        split?.[2]?.trim() ??
        (item.title.length > title.length ? item.title : undefined),
      code: normalizeTaskCode(
        explicitCode ?? item.id,
        phase.order,
        phase.tasks.length + 1,
      ),
      title: title || normalizePlanTaskTitle(item.title),
      phaseId: phase.id,
      phaseTitle: phase.title,
      status: item.checked ? 'completed' : 'pending',
      ...(item.owner ? {ownerLabel: item.owner} : {}),
      ...(item.executionGroupId
        ? {executionGroupId: item.executionGroupId}
        : {}),
      ...(item.checkpointId ? {checkpointId: item.checkpointId} : {}),
      ...(item.reqIds.length > 0 ? {reqIds: item.reqIds} : {}),
      ...(item.scope && item.scope.length > 0 ? {fileScope: item.scope} : {}),
      ...(item.inputs?.length
        ? {testInputs: originalTestInputs(item, parsed.tasks)}
        : {}),
      ...(item.depsDeclared || item.deps.length ? {deps: item.deps} : {}),
      ...(item.verifyCommand ? {verifyCommand: item.verifyCommand} : {}),
      ...(specDoc.specFile ? {specFile: specDoc.specFile} : {}),
      ...(specDoc.markdown ? {markdown: specDoc.markdown} : {}),
      updatedAt,
    });
  }
  return Array.from(phaseMap.values()).filter(p => p.tasks.length > 0);
}

interface PlanThread extends ThreadFact {
  readonly publishedWorkflowId?: string;
  readonly scope?: readonly string[];
}

function collectSessionThreadFacts(
  store: ForgeStore,
  sessionId: string,
  frozenWorkspace?: string,
): {readonly threads: PlanThread[]; readonly latestThreadEventId: number} {
  const threads: PlanThread[] = [];
  const seen = new Set<string>();
  let latestThreadEventId = 0;

  if (tableExists(store, 'chief_threads')) {
    const rows = store.db
      .prepare(
        `SELECT id, title, goal, status, bot_id, model_label, created_at, updated_at,
         CASE WHEN json_valid(scope_json) THEN scope_json END scope_json,
         (SELECT CASE WHEN e.kind='draft-documents-written' AND json_valid(e.data_json)
                   AND json_array_length(e.data_json,'$.files')>0
                   THEN json_extract(e.data_json,'$.workflowId') END
          FROM chief_thread_events e WHERE e.thread_id=chief_threads.id
          AND e.kind IN ('draft-documents-written','instruction','worker-start','worker-end',
                         'worker-failed','failed-checkpoint','rollback')
          ORDER BY e.id DESC LIMIT 1) published_workflow_id,
         (SELECT json_extract(data_json,'$.taskId') FROM chief_thread_events e WHERE e.thread_id=chief_threads.id AND e.kind='frozen-task-binding' AND json_valid(data_json) ORDER BY e.id DESC LIMIT 1) binding_id,
         (SELECT CASE WHEN e.kind='worker-end' AND json_valid(e.data_json) THEN substr(json_extract(e.data_json,'$.summary'),1,12000) END
          FROM chief_thread_events e WHERE e.thread_id=chief_threads.id AND e.kind IN ('worker-start','worker-end','worker-failed') ORDER BY e.id DESC LIMIT 1) receipt
         FROM chief_threads WHERE session_id = ? ORDER BY created_at ASC, id ASC`,
      )
      .all(sessionId) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const id = trimStr(r.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const ownerLabel =
        trimStr(r.bot_id) || trimStr(r.model_label) || undefined;
      const publishedWorkflowId = trimStr(r.published_workflow_id);
      const scope = r.scope_json ? JSON.parse(String(r.scope_json)) : [];
      threads.push({
        id,
        publishedWorkflowId,
        scope:
          Array.isArray(scope) && scope.every(p => typeof p === 'string')
            ? scope
            : [],
        bindingId: trimStr(r.binding_id) || undefined,
        receipt: r.binding_id ? trimStr(r.receipt) : undefined,
        title: normalizePlanTaskTitle(String(r.title ?? id)),
        goal: String(r.goal ?? ''),
        status:
          r.status === 'ready' && publishedWorkflowId && !r.binding_id
            ? 'completed'
            : mapThreadStatusToPlanStatus(String(r.status ?? 'ready')),
        ownerLabel,
        createdAt: String(r.created_at ?? r.updated_at ?? ''),
        updatedAt: String(r.updated_at ?? r.created_at ?? ''),
      });
    }
  }

  if (tableExists(store, 'chief_thread_events') && threads.length > 0) {
    const row = store.db
      .prepare(
        `SELECT MAX(e.id) AS max_id FROM chief_thread_events e
         JOIN chief_threads t ON e.thread_id = t.id WHERE t.session_id = ?`,
      )
      .get(sessionId) as {max_id?: number | null} | undefined;
    latestThreadEventId = Number(row?.max_id ?? 0) || 0;
  }

  if (
    tableExists(store, 'orch_runs') &&
    tableExists(store, 'orch_tasks') &&
    tableExists(store, 'orch_dispatches')
  ) {
    const orchRows = store.db
      .prepare(
        `SELECT t.id, t.title, t.spec, t.status AS task_status, t.assigned_provider,
                t.created_at, t.completed_at, d.status AS dispatch_status,
                CASE WHEN json_valid(t.result_json) THEN substr(json_extract(t.result_json,'$.body'),1,12000) END receipt,
                ${tableExists(store, 'orch_chief_batches') ? '(SELECT post_id FROM orch_chief_batches b WHERE b.run_id=r.id)' : 'NULL'} post_id,
                d.assignee_handle, d.completed_at AS dispatch_completed_at
         FROM orch_tasks t
         JOIN orch_runs r ON t.run_id = r.id
         LEFT JOIN orch_dispatches d ON d.id = (
           SELECT d2.id FROM orch_dispatches d2
           WHERE d2.task_id = t.id ORDER BY d2.attempt_number DESC, d2.rowid DESC LIMIT 1
         )
         WHERE r.session_id = ? ORDER BY t.created_at ASC, t.id ASC`,
      )
      .all(sessionId) as Array<Record<string, unknown>>;
    for (const r of orchRows) {
      const id = trimStr(r.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const tSt = String(r.task_status ?? 'pending');
      const dSt = String(r.dispatch_status ?? '');
      const effective =
        tSt === 'completed' || dSt === 'completed'
          ? 'completed'
          : tSt === 'failed' || dSt === 'failed' || dSt === 'circuit_broken'
            ? 'failed'
            : tSt === 'blocked'
              ? 'blocked'
              : tSt === 'dispatched' || dSt === 'dispatched'
                ? 'running'
                : tSt;
      threads.push({
        id,
        title: normalizePlanTaskTitle(String(r.title ?? id)),
        goal: String(r.spec ?? ''),
        postId: trimStr(r.post_id) || undefined,
        receipt: trimStr(r.receipt),
        status: mapThreadStatusToPlanStatus(effective),
        ownerLabel:
          trimStr(r.assignee_handle) ||
          trimStr(r.assigned_provider) ||
          undefined,
        createdAt: String(r.created_at ?? ''),
        updatedAt: String(
          r.dispatch_completed_at ?? r.completed_at ?? r.created_at ?? '',
        ),
      });
    }
  }

  if (
    frozenWorkspace &&
    tableExists(store, 'v4_chief_tool_calls') &&
    tableExists(store, 'bot_group_messages')
  ) {
    const replies = store.db
      .prepare(
        `SELECT c.id,c.post_id,c.created_at, m.created_at started_at,
      json_extract(c.result_json,'$.botId') bot, json_extract(c.result_json,'$.cwd') cwd,
      json_extract(m.record_json,'$.text') goal, json_extract(c.result_json,'$.reply') reply,
      json_extract(c.result_json,'$.ok') ok
      FROM v4_chief_tool_calls c JOIN v4_collab_posts p ON c.post_id=p.id
      JOIN bot_group_messages m ON m.id=json_extract(c.result_json,'$.messageId')
      WHERE p.session_id=? AND c.name='bot_message' AND c.state='done' AND json_valid(c.result_json)
      AND json_extract(c.result_json,'$.mode')='sync'`,
      )
      .all(sessionId);
    for (const row of replies) {
      if (!row.cwd || relative(frozenWorkspace, String(row.cwd))) continue;
      threads.push({
        id: String(row.id),
        title: '',
        goal: trimStr(row.goal),
        receipt: trimStr(row.reply),
        ownerLabel: 'bot:' + trimStr(row.bot),
        status: row.ok ? 'completed' : 'failed',
        postId: String(row.post_id),
        createdAt: String(row.started_at),
        updatedAt: String(row.created_at),
      });
    }
  }
  const context = sessionWorkflowScope(store, sessionId);
  return {
    threads: context
      ? threads.filter(t => t.createdAt >= context.startedAt)
      : threads,
    latestThreadEventId,
  };
}

function threadPhase(
  threads: readonly ThreadFact[],
  authoring = false,
): SessionPlanPhase {
  const id = authoring ? 'spec-authoring' : 'phase-1';
  const title = authoring ? '规格编写' : DEFAULT_THREADS_PHASE_TITLE;
  return {
    id,
    title,
    order: authoring ? 0 : 1,
    totalCount: threads.length,
    completedCount: threads.filter(thread => thread.status === 'completed')
      .length,
    tasks: threads.map((th, idx) => ({
      id: th.id,
      code: authoring ? `DOC-${idx + 1}` : `Task 1.${idx + 1}`,
      title: th.title || th.id,
      ...(th.goal.trim() ? {description: th.goal.trim()} : {}),
      phaseId: id,
      phaseTitle: title,
      status: th.status,
      linkedThreadId: th.id,
      ...(th.ownerLabel ? {ownerLabel: th.ownerLabel} : {}),
      updatedAt: th.updatedAt || th.createdAt || new Date().toISOString(),
    })),
  };
}

const normalizeMatchText = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[`*_#[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function scoreThreadMatch(
  task: SessionPlanTaskItem,
  thread: ThreadFact,
): number {
  if (task.linkedThreadId === thread.id) return 1000;
  if (task.id === thread.id) return 950;

  const haystack = `${thread.title} ${thread.goal}`;
  const numCode = task.code.replace(/^Task\s+/i, '').trim();
  if (
    numCode &&
    new RegExp(
      `(?:^|[^a-z0-9])(?:task\\s*${escapeRegExp(numCode)}|t${escapeRegExp(numCode)})(?:$|[^a-z0-9.])`,
      'i',
    ).test(haystack)
  ) {
    return 500;
  }

  if (
    !/^phase-\d+-task-\d+$/i.test(task.id) &&
    task.id.length >= 2 &&
    new RegExp(
      `(?:^|[^a-z0-9])${escapeRegExp(task.id)}(?:$|[^a-z0-9])`,
      'i',
    ).test(haystack)
  ) {
    return 450;
  }

  const taskNorm = normalizeMatchText(task.title);
  const threadNorm = normalizeMatchText(thread.title);
  if (!taskNorm || !threadNorm) return 0;
  if (taskNorm === threadNorm) return 400;
  if (taskNorm.length >= 6 && threadNorm.includes(taskNorm)) return 300;
  if (threadNorm.length >= 6 && taskNorm.includes(threadNorm)) return 260;
  return taskNorm.length >= 8 && normalizeMatchText(haystack).includes(taskNorm)
    ? 220
    : 0;
}

function mergeTaskStatusWithThread(
  planStatus: SessionPlanTaskStatus,
  thread: ThreadFact,
  planUpdatedAt: string,
): SessionPlanTaskStatus {
  if (thread.status === 'completed') {
    return planStatus === 'pending' || planStatus === 'in_progress'
      ? 'completed'
      : planStatus;
  }
  if (thread.status === 'in_progress') {
    return planStatus === 'pending' ||
      (planStatus === 'completed' && thread.updatedAt > planUpdatedAt)
      ? 'in_progress'
      : planStatus;
  }
  if (thread.status === 'failed' || thread.status === 'blocked') {
    return planStatus !== 'completed' || thread.updatedAt > planUpdatedAt
      ? thread.status
      : planStatus;
  }
  return planStatus;
}

function overlayThreadsOnPhases(
  phases: readonly RawPhaseSeed[],
  threads: readonly PlanThread[],
  planUpdatedAt: string,
): Omit<SessionPlanPhase, 'completedCount' | 'totalCount'>[] {
  if (threads.length === 0) return [...phases];

  const pairs: Array<{taskId: string; thread: ThreadFact; score: number}> = [];
  for (const phase of phases) {
    for (const task of phase.tasks) {
      for (const thread of threads) {
        if (thread.publishedWorkflowId) continue;
        const score = scoreThreadMatch(task, thread);
        if (score > 0) pairs.push({taskId: task.id, thread, score});
      }
    }
  }
  pairs.sort((a, b) => b.score - a.score);

  const matched = new Map<string, ThreadFact>();
  const usedThreads = new Set<string>();
  for (const pair of pairs) {
    if (matched.has(pair.taskId) || usedThreads.has(pair.thread.id)) continue;
    matched.set(pair.taskId, pair.thread);
    usedThreads.add(pair.thread.id);
  }

  return phases.map(phase => ({
    ...phase,
    tasks: phase.tasks.map(task => {
      const thread = matched.get(task.id);
      if (!thread) return task;
      return {
        ...task,
        status: mergeTaskStatusWithThread(task.status, thread, planUpdatedAt),
        linkedThreadId: thread.id,
        ownerLabel: task.ownerLabel ?? thread.ownerLabel,
        description:
          task.description ||
          (thread.goal.trim() ? thread.goal.trim() : undefined),
        updatedAt:
          thread.updatedAt > task.updatedAt ? thread.updatedAt : task.updatedAt,
      };
    }),
  }));
}

export function normalizeSessionChannelId(
  store: ForgeStore,
  sessionId: string,
  channelId?: string,
): string | undefined {
  const trimmed = channelId?.trim();
  if (!trimmed) return undefined;
  if (parseBotRoomSessionId(sessionId)) {
    return trimmed;
  }
  if (trimmed !== 'main' && trimmed !== 'default') {
    try {
      const matched = store.db
        .prepare(
          `SELECT id FROM v4_collab_channels
           WHERE session_id = ? AND (id = ? OR slug = ?)
           LIMIT 1`,
        )
        .get(sessionId, trimmed, trimmed) as {id?: unknown} | undefined;
      if (typeof matched?.id === 'string' && matched.id.trim()) {
        return matched.id;
      }
    } catch {
      // Table may not exist in minimal unit test stores.
    }
    return trimmed;
  }
  try {
    const row = store.db
      .prepare(
        `SELECT id FROM v4_collab_channels
         WHERE session_id = ?
         ORDER BY CASE WHEN id LIKE '%-requirements' THEN 0 ELSE 1 END, created_at ASC, rowid ASC
         LIMIT 1`,
      )
      .get(sessionId) as {id?: unknown} | undefined;
    if (typeof row?.id === 'string' && row.id.trim()) {
      return row.id;
    }
  } catch {
    // Table may not exist in minimal unit test stores.
  }
  const fallback = store.db
    .prepare(
      `SELECT channel_id FROM session_journal_entries
       WHERE session_id = ?
       ORDER BY seq DESC
       LIMIT 1`,
    )
    .get(sessionId) as {channel_id?: unknown} | undefined;
  if (typeof fallback?.channel_id === 'string' && fallback.channel_id.trim()) {
    return fallback.channel_id;
  }
  return `ch-${sessionId}-requirements`;
}

function enrichPhasesWithSpecTasks(
  phases: readonly Omit<SessionPlanPhase, 'completedCount' | 'totalCount'>[],
  specPhases: readonly RawPhaseSeed[],
  historical = false,
): Omit<SessionPlanPhase, 'completedCount' | 'totalCount'>[] {
  if (specPhases.length === 0) return [...phases];
  const specTasks = specPhases.flatMap(p => p.tasks);
  if (specTasks.length === 0) return [...phases];
  const byId = new Map<string, SessionPlanTaskItem>();
  const byCode = new Map<string, SessionPlanTaskItem>();
  for (const st of specTasks) {
    byId.set(st.id.toLowerCase(), st);
    byCode.set(st.code.replace(/^Task\s+/i, '').toLowerCase(), st);
  }
  const matchedIds = new Map<string, string>();
  const merged = phases.map(phase => ({
    ...phase,
    tasks: phase.tasks.map(task => {
      const keyCode = task.code.replace(/^Task\s+/i, '').toLowerCase();
      const matched =
        byId.get(task.id.toLowerCase()) ??
        byCode.get(keyCode) ??
        specTasks.find(
          st => normalizeMatchText(st.title) === normalizeMatchText(task.title),
        );
      if (!matched || matchedIds.has(matched.id)) return task;
      if (historical)
        return {
          ...task,
          specFile: task.specFile ?? matched.specFile,
          markdown: task.markdown ?? matched.markdown,
          verifyCommand: task.verifyCommand ?? matched.verifyCommand,
        };
      matchedIds.set(matched.id, task.id);
      // Preserve canonical immutable title from tasks.md so post-completion telemetry
      // passed via plan_update never overwrites a clean Task x.x.x title.
      return {
        ...task,
        code: matched.code || task.code,
        parentId: matched.parentId,
        status:
          matched.status === 'completed' &&
          task.status !== 'blocked' &&
          task.status !== 'failed' &&
          !task.linkedThreadId
            ? ('completed' as const)
            : task.status,
        title: matched.title || task.title,
        description: task.description ?? matched.description,
        specFile: task.specFile ?? matched.specFile,
        markdown: task.markdown ?? matched.markdown,
        checkpointId: task.checkpointId ?? matched.checkpointId,
        reqIds: task.reqIds ?? matched.reqIds,
        fileScope: task.fileScope ?? matched.fileScope,
        verifyCommand: task.verifyCommand ?? matched.verifyCommand,
        deps: matched.deps ?? task.deps,
        ownerLabel: task.ownerLabel ?? matched.ownerLabel,
        executionGroupId: task.executionGroupId ?? matched.executionGroupId,
      };
    }),
  }));
  if (!matchedIds.size) return merged;
  const remap = (id: string) => matchedIds.get(id) ?? id;
  for (const stage of specPhases) {
    const missing = stage.tasks.filter(
      t => !t.parentId && !matchedIds.has(t.id),
    );
    if (!missing.length) continue;
    const siblingIds = new Set(
      stage.tasks.filter(t => matchedIds.has(t.id)).map(t => remap(t.id)),
    );
    let phase = merged.find(p => p.tasks.some(t => siblingIds.has(t.id)));
    if (!phase) {
      const order = merged.length + 1;
      phase = {
        id: 'spec-' + stage.id,
        title: formatPhaseTitle(
          order,
          stage.title.replace(/^Phase\s*\d+[:：]\s*/i, ''),
        ),
        order,
        tasks: [],
      };
      merged.push(phase);
    }
    for (const item of missing)
      phase.tasks.push({...item, phaseTitle: phase.title, phaseId: phase.id});
  }
  for (const item of specTasks) {
    if (!item.parentId || matchedIds.has(item.id)) continue;
    const phase = merged.find(p =>
      p.tasks.some(t => t.id === remap(item.parentId!)),
    );
    if (phase)
      phase.tasks.push({...item, phaseTitle: phase.title, phaseId: phase.id});
  }
  return merged.map(phase => ({
    ...phase,
    tasks: phase.tasks.map(task => ({
      ...task,
      ...(task.parentId ? {parentId: remap(task.parentId)} : {}),
      ...(task.deps ? {deps: task.deps.map(remap)} : {}),
    })),
  }));
}

function coversDraftTasks(
  phases: readonly Pick<SessionPlanPhase, 'tasks'>[],
  disk: readonly RawPhaseSeed[],
) {
  const planned = new Map(
    phases
      .flatMap(p => p.tasks)
      .filter(t => !t.parentId)
      .map(task => [task.id.toLowerCase(), task]),
  );
  // Reused IDs alone cannot bind a drafting checklist to an execution plan.
  return disk.every(phase => {
    const roots = phase.tasks.filter(t => !t.parentId);
    let anchored = !roots.length;
    for (const t of roots) {
      const plannedTask = planned.get(t.id.toLowerCase());
      if (
        !plannedTask ||
        plannedTask.code.toLowerCase() !== t.code.toLowerCase()
      )
        return false;
      const title = normalizeMatchText(t.title);
      const label = normalizeMatchText(plannedTask.title);
      anchored ||=
        title === label || (title.length >= 4 && label.includes(title));
    }
    return anchored;
  });
}

function passedSystemTests(
  store: ForgeStore,
  sessionId: string,
  workflow: RequirementSpecWorkflow,
) {
  if (
    !workflow.repoId ||
    !workflow.freezeManifest ||
    !workflow.integrity?.ok ||
    !tableExists(store, 'orch_quality_attempts') ||
    !tableExists(store, 'chief_thread_events')
  )
    return;
  const latest = store.db
    .prepare(
      `SELECT a.report_json, t.status, d.status AS dispatch_status
     FROM orch_quality_attempts a
     JOIN orch_task_quality q ON q.task_id=a.task_id
     JOIN orch_tasks t ON t.id=a.task_id JOIN orch_runs r ON r.id=t.run_id
     JOIN orch_dispatches d ON d.id=a.dispatch_id AND d.task_id=t.id
     WHERE r.session_id=? AND json_extract(q.binding_json,'$.workflowId')=?
       AND json_extract(q.binding_json,'$.stage')='system'
       AND json_extract(q.binding_json,'$.candidateThreadId') IS NULL
     ORDER BY a.rowid DESC LIMIT 1`,
    )
    .get(sessionId, workflow.id);
  if (latest?.status !== 'completed' || latest.dispatch_status !== 'completed')
    return;
  const result = JSON.parse(String(latest.report_json)) as QualityExecution;
  if (
    result.decision !== 'PASS' ||
    result.specDigest !== acceptanceSpecDigest(workflow) ||
    !result.reports?.length ||
    result.reports.some(({report}) => !isCompleteTestPass(report))
  )
    return;
  const head = store.db
    .prepare(
      `SELECT json_extract(e.data_json,'$.commit') AS revision, json_extract(e.data_json,'$.tree') AS tree
     FROM chief_thread_events e JOIN chief_threads t ON t.id=e.thread_id
     WHERE e.kind='frozen-integration' AND t.session_id=? AND t.repo_id=?
       AND json_extract(e.data_json,'$.workflowId')=? AND json_extract(e.data_json,'$.frozenAt')=?
     ORDER BY e.id DESC LIMIT 1`,
    )
    .get(
      sessionId,
      workflow.repoId,
      workflow.id,
      workflow.freezeManifest.frozenAt,
    );
  if (head?.revision === result.revision && head.tree === result.tree)
    return result.id;
}

function verifiedModuleCommand(
  draft: RequirementSpecWorkflow,
  task: SessionPlanTaskItem,
  binding: string,
  receipt: {command: string; taskTest?: string},
) {
  const check = receipt.taskTest;
  if (!check || (check !== task.verifyCommand && check !== receipt.command))
    return false;
  if (frozenTestFiles(check).length) return true;
  if (
    draft.triage?.tier !== 'T1' ||
    !task.fileScope ||
    check !== task.verifyCommand
  )
    return false;
  try {
    return (
      frozenExecution(draft, binding, task.fileScope, receipt.command).dataBuild
        ?.command === check
    );
  } catch {
    return false;
  }
}

export function projectSessionPlan(
  store: ForgeStore,
  sessionId: string,
  options?: ProjectSessionPlanOptions,
): SessionPlanView {
  const journalStore = options?.journalStore ?? new SessionJournalStore(store);
  const resolvedChannelId = normalizeSessionChannelId(
    store,
    sessionId,
    options?.channelId,
  );
  const scope = sessionWorkflowScope(store, sessionId);
  const distinctSnapshots = journalStore
    .listDistinctTurnPlanSnapshots(sessionId, resolvedChannelId, 6)
    .filter(s => !scope || s.createdAt >= scope.startedAt);
  const snapshot =
    distinctSnapshots[0] ??
    (scope
      ? undefined
      : journalStore.getLatestPlanSnapshot(sessionId, resolvedChannelId));
  const ws = resolveSessionWorkspacePath(
    store,
    sessionId,
    options?.workspacePath,
  );
  const frozen =
    ws && tableExists(store, 'req_spec_workflows')
      ? frozenPlan(store, sessionId, ws)
      : undefined;
  const {threads, latestThreadEventId} = collectSessionThreadFacts(
    store,
    sessionId,
    frozen?.wf.workspacePath,
  );

  const selected =
    scope && ws && scope.changeId && tableExists(store, 'req_spec_workflows')
      ? SpecWorkflowStore.readByChangeId(store.db, ws, scope.changeId)
      : null;
  const activeTasksFile =
    !frozen && ws && (!scope || (selected && selected.id === scope.workflowId))
      ? findActiveTasksMarkdownFile(
          store,
          ws,
          sessionId,
          resolvedChannelId ?? snapshot?.channelId ?? DEFAULT_CHANNEL_ID,
          scope?.changeId,
          typeof snapshot?.payload.changeId === 'string'
            ? snapshot.payload.changeId
            : undefined,
        )
      : null;
  let activeChangeId: string | undefined;
  let diskSpecPhases: RawPhaseSeed[] = [];
  let diskSpecUpdatedAt = '';
  if (activeTasksFile) {
    const chgMatch = activeTasksFile.path
      .replace(/\\/g, '/')
      .match(/\/changes\/([^/]+)\/tasks\.md$/i);
    activeChangeId = chgMatch?.[1];
    const owned =
      activeChangeId && ws && tableExists(store, 'req_spec_workflows')
        ? SpecWorkflowStore.recordByChangeId(store.db, ws, activeChangeId)
        : null;
    if (owned && !availableWorkflow(owned)) activeChangeId = undefined;
    else
      try {
        diskSpecUpdatedAt = new Date(activeTasksFile.mtimeMs).toISOString();
        diskSpecPhases = parseSpecTasksMarkdown(
          readFileSync(activeTasksFile.path, 'utf8'),
          diskSpecUpdatedAt,
          activeTasksFile.path,
        );
      } catch {
        diskSpecPhases = [];
      }
  }

  let channelId =
    resolvedChannelId ??
    snapshot?.channelId ??
    (frozen
      ? normalizeSessionChannelId(store, sessionId, 'main')
      : undefined) ??
    DEFAULT_CHANNEL_ID;
  let source: SessionPlanSource = 'threads';
  let phases: Omit<SessionPlanPhase, 'completedCount' | 'totalCount'>[] = [];
  let updatedAt = '';
  const draft =
    frozen?.wf ??
    (ws &&
    activeChangeId &&
    diskSpecPhases.length &&
    activeTasksFile?.path ===
      join(ws, 'docs', 'changes', activeChangeId, 'tasks.md') &&
    tableExists(store, 'req_spec_workflows')
      ? SpecWorkflowStore.readByChangeId(store.db, ws, activeChangeId)
      : null);
  // Authoring plans can reuse task numbers before implementation is authorized.
  const managedDraft =
    draft &&
    !draft.importedPackage &&
    !draft.freezeManifest &&
    !draft.handedOffAt &&
    !draft.handedOffTaskIds.length &&
    draft.generatedFiles.includes(
      'docs/changes/' + activeChangeId + '/tasks.md',
    );
  const parsed = snapshot
    ? activeSnapshotPhases(snapshot, distinctSnapshots[1])
    : [];
  const separateDraft =
    managedDraft &&
    (!snapshot ||
      snapshot.updatedAt < draft.createdAt ||
      (typeof snapshot.payload.changeId === 'string' &&
        snapshot.payload.changeId !== activeChangeId) ||
      !coversDraftTasks(parsed, diskSpecPhases));
  const snapshotSeq = snapshot?.seq ?? 0;
  const handedOff =
    !!frozen ||
    (!!draft?.taskBindings?.length &&
      !!draft.freezeManifest &&
      diskSpecPhases.length > 0);
  if (frozen) {
    activeChangeId = frozen.wf.changeId;
    source = 'spec_tasks';
    updatedAt = frozen.frozenAt;
    const progress = frozenProgress(frozen, threads);
    diskSpecPhases = parseSpecTasksMarkdown(
      frozen.markdown,
      updatedAt,
      frozen.file,
    );
    const bound = diskSpecPhases
      .map(p => ({...p, tasks: p.tasks.filter(t => frozen.expected.has(t.id))}))
      .filter(p => p.tasks.length);
    const visible = new Set(bound.flatMap(p => p.tasks.map(t => t.id)));
    const missing = [...frozen.expected.keys()].filter(
      code => !visible.has(code),
    );
    if (missing.length) {
      bound.push({
        id: 'handed-off',
        title: '冻结任务 · 请核对规格文件',
        order: bound.length + 1,
        tasks: missing.map(code => ({
          id: code,
          code: 'Task ' + code,
          title: frozen.bindings.get(code)?.title ?? code,
          phaseId: 'handed-off',
          phaseTitle: '冻结任务',
          status: 'blocked',
          updatedAt,
        })),
      });
    }
    diskSpecPhases = bound.map(p => ({...p, tasks: p.tasks.map(progress)}));
  } else if (snapshot && !separateDraft && !handedOff) {
    if (parsed.length > 0) {
      source = 'journal_plan';
      channelId = snapshot.channelId;
      updatedAt = snapshot.updatedAt;
      phases = enrichPhasesWithSpecTasks(
        managedDraft
          ? parsed
          : overlayThreadsOnPhases(parsed, threads, snapshot.updatedAt),
        diskSpecPhases,
      );
    }
  }

  const missingIdentity = new Map<string, string>();
  const passedTests = new Map<string, string>();
  const systemTests =
    handedOff && draft ? passedSystemTests(store, sessionId, draft) : undefined;
  if (phases.length === 0 && diskSpecPhases.length > 0) {
    source = 'spec_tasks';
    updatedAt = frozen?.frozenAt ?? diskSpecUpdatedAt;
    phases =
      handedOff && tableExists(store, 'chief_thread_events')
        ? diskSpecPhases.map(phase => ({
            ...phase,
            tasks: phase.tasks.map(task => {
              const binding = draft?.taskBindings?.find(
                b =>
                  b.code === task.id &&
                  b.frozenAt === draft.freezeManifest?.frozenAt,
              );
              if (!binding || !draft) return task;
              const row = boundTaskExecution(store, sessionId, {
                ...binding,
                workflowId: draft.id,
              });
              const integratedTree = row?.receipt?.tree;
              if (
                row?.unchanged &&
                row.status === 'ready' &&
                row.receipt &&
                (systemTests ||
                  verifiedModuleCommand(
                    draft,
                    task,
                    binding.taskId,
                    row.receipt,
                  )) &&
                draft.integrity?.ok &&
                !task.stale &&
                !task.writerBusy
              )
                passedTests.set(
                  task.id,
                  systemTests ?? String(row.receipt.eventId),
                );
              // Admission claims the thread before dispatch. Check repair eligibility against the unchanged candidate.
              const retain =
                row?.retainedFailure ||
                (row?.unchanged &&
                  row.id === options?.repairThreadId &&
                  row.status === 'running');
              const reviewable =
                !task.writerBusy &&
                !task.stale &&
                ((row?.receipt?.local &&
                  row.unchanged &&
                  task.status !== 'blocked' &&
                  task.status !== 'in_progress') ||
                  (retain &&
                    (task.status === 'failed' ||
                      (row?.status === 'paused' && task.status === 'blocked') ||
                      task.status === 'in_progress')));
              if (row?.legacyTree) missingIdentity.set(task.id, row.legacyTree);
              return row
                ? {
                    ...task,
                    integratedTree,
                    reportedComplete:
                      row.unchanged &&
                      (row.status === 'ready' || row.retainedFailure),
                    linkedThreadId: String(row.id),
                    status: reviewable
                      ? ('in_review' as const)
                      : frozen
                        ? task.status
                        : integratedTree || task.status === 'completed'
                          ? ('completed' as const)
                          : mapThreadStatusToPlanStatus(String(row.status)),
                  }
                : task;
            }),
          }))
        : frozen || managedDraft
          ? diskSpecPhases
          : overlayThreadsOnPhases(diskSpecPhases, threads, diskSpecUpdatedAt);
  }

  if (phases.length === 0 && threads.length > 0) {
    source = 'threads';
    phases = [threadPhase(threads)];
  }

  if (
    managedDraft &&
    source === 'spec_tasks' &&
    tableExists(store, 'chief_thread_events')
  ) {
    const progress = new Map(
      availableLocalTasks(store, sessionId, channelId, draft)
        .filter(t => !t.checked && (t.current || t.active))
        .map(t => [t.code, t]),
    );
    phases = phases.map(phase => ({
      ...phase,
      tasks: phase.tasks.map((task): SessionPlanTaskItem => {
        const current = progress.get(task.id);
        if (!current || task.parentId || task.stale) return task;
        const check =
          current.waitingFor.length ||
          current.reasons.length ||
          current.excluded.length
            ? 'pending'
            : current.check;
        const localReceipt =
          current.reviewStamp && localTaskAuthor(store, current)
            ? current.reviewStamp
            : undefined;
        if (!current.active && check === 'passed' && localReceipt)
          passedTests.set(task.id, localReceipt);
        return {
          ...task,
          workflowId: draft.id,
          linkedThreadId: current.threadId,
          writerBusy: current.active,
          localCheck: current.active ? undefined : check,
          localReceipt,
          status: current.active
            ? 'in_progress'
            : check === 'passed'
              ? 'completed'
              : check === 'failed'
                ? 'failed'
                : 'pending',
        };
      }),
    }));
  }
  const missingTaskCards = activeChangeId
    ? diskSpecPhases.flatMap(p =>
        p.tasks.filter(t => !t.parentId && !t.markdown?.trim()).map(t => t.id),
      )
    : [];
  const parents = new Set(phases.flatMap(p => p.tasks.map(t => t.parentId)));
  phases = phases.map(phase => ({
    ...phase,
    tasks: phase.tasks.flatMap(task => {
      if (parents.has(task.id)) return [task];
      const steps = taskCardSteps(task);
      if (steps.length && task.localReceipt)
        return [
          {...task, stepReview: 'batch' as const},
          ...steps.map(step => ({...step, deps: undefined})),
        ];
      if (
        steps.length > 1 &&
        frozen &&
        (frozen.wf.triage?.tier === 'T1' || task.integratedTree) &&
        task.workflowId === frozen.wf.id &&
        task.bindingId
      ) {
        if (
          (!task.integratedTree && task.status !== 'completed') ||
          task.writerBusy ||
          ['blocked', 'failed', 'in_progress'].includes(task.status)
        )
          return [
            {...task, stepReview: 'awaiting_execution' as const},
            ...steps,
          ];
        return [
          {...task, stepReview: 'batch' as const},
          ...steps.map(step => ({...step, deps: undefined})),
        ];
      }
      return [task, ...steps];
    }),
  }));

  if (activeChangeId && ws && source !== 'threads') {
    const reviewRound =
      managedDraft && draft.status === 'changes_requested'
        ? draft.reviewRounds?.at(-1)?.round
        : undefined;
    const awaitingRepair =
      reviewRound !== undefined &&
      draft &&
      journalStore.repairDecision(
        sessionId,
        channelId === DEFAULT_CHANNEL_ID
          ? (normalizeSessionChannelId(store, sessionId, 'main') ?? channelId)
          : channelId,
        draft.id,
        reviewRound,
      ) === 'pending';
    phases = nodeAcceptancePlan(
      store,
      {sessionId, channelId, workspace: ws, changeId: activeChangeId},
      phases,
      awaitingRepair
        ? 'awaiting_repair'
        : reviewRound !== undefined
          ? 'changes_requested'
          : undefined,
      passedTests,
    );
  }
  const previousPlans: SessionPlanHistoryEntry[] = [];
  let authoringPhase: SessionPlanPhase | undefined;
  if (draft && (managedDraft || draft.freezeManifest)) {
    const writers = threads.filter(
      thread =>
        !thread.bindingId &&
        thread.createdAt >= draft.createdAt &&
        (thread.publishedWorkflowId
          ? thread.publishedWorkflowId === draft.id
          : managedDraft && draftDocumentWorkflow([draft], thread.scope ?? [])),
    );
    if (writers.length) {
      const phase = threadPhase(writers, true);
      if (managedDraft) authoringPhase = phase;
      else
        previousPlans.push({
          id: 'authoring-' + draft.id,
          turnId: draft.id,
          label: phase.title,
          phases: [phase],
          completedCount: phase.completedCount,
          totalCount: phase.totalCount,
          percent: Math.round((100 * phase.completedCount) / phase.totalCount),
          updatedAt: draft.freezeManifest!.frozenAt,
        });
    }
  }
  for (const older of distinctSnapshots.slice(
    frozen || separateDraft ? 0 : 1,
  )) {
    const olderRaw = parseSnapshotPhases(older.payload, older.updatedAt);
    if (olderRaw.length === 0) continue;
    const enrichedOlder =
      frozen ||
      managedDraft ||
      (typeof older.payload.changeId === 'string' &&
        older.payload.changeId !== activeChangeId)
        ? olderRaw
        : enrichPhasesWithSpecTasks(olderRaw, diskSpecPhases, true);
    const summarizedOlder = summarizeSessionPlan({
      sessionId,
      channelId: older.channelId,
      revision: older.seq,
      source: 'journal_plan',
      phases: enrichedOlder,
      updatedAt: older.updatedAt,
    });
    const firstPhaseTitle =
      summarizedOlder.phases[0]?.title.replace(
        /^Phase\s*\d+\s*[:：·-]?\s*/i,
        '',
      ) || older.turnId;
    previousPlans.push({
      id: `hist-${older.seq}`,
      turnId: older.turnId,
      label: firstPhaseTitle,
      phases: summarizedOlder.phases,
      totalCount: summarizedOlder.totalCount,
      completedCount: summarizedOlder.completedCount,
      percent: summarizedOlder.percent,
      updatedAt: older.updatedAt,
    });
  }

  for (const phase of phases) {
    for (const task of phase.tasks) {
      if (task.updatedAt && task.updatedAt > updatedAt) {
        updatedAt = task.updatedAt;
      }
    }
  }

  if (authoringPhase) {
    for (const item of authoringPhase.tasks)
      if (item.updatedAt > updatedAt) updatedAt = item.updatedAt;
  }
  const revision = frozen
    ? Math.max(Date.parse(updatedAt) || 0, Date.parse(frozen.wf.updatedAt) || 0)
    : Math.max(
        1,
        snapshotSeq * 1000 +
          latestThreadEventId * 10 +
          phases.reduce((acc, p) => acc + p.tasks.length, 0),
      );

  const plan = summarizeSessionPlan({
    sessionId,
    channelId,
    revision,
    source,
    ...(activeChangeId ? {changeId: activeChangeId, missingTaskCards} : {}),
    phases,
    ...(previousPlans.length > 0 ? {previousPlans} : {}),
    updatedAt: updatedAt || new Date().toISOString(),
  });
  const prior =
    activeChangeId && ws
      ? historicalSignoffs(
          store,
          {sessionId, channelId, workspace: ws, changeId: activeChangeId},
          phases,
          missingIdentity,
        )
      : undefined;
  return {
    ...plan,
    ...(authoringPhase ? {authoringPhase} : {}),
    ...(prior ? {historicalSignoffs: prior} : {}),
    nativeSelection: previousNativeSelection(store, sessionId, channelId),
  };
}

export function publishSessionPlanUpdate(
  store: ForgeStore,
  publish: (event: V4SseEvent) => void,
  sessionId: string,
  options?: ProjectSessionPlanOptions,
): SessionPlanView {
  const plan = projectSessionPlan(store, sessionId, options);
  publish({
    type: 'session.plan.updated',
    sessionId,
    channelId: plan.channelId,
    plan,
  });
  return plan;
}

export interface IntegratedRepairSource {
  reportedDefect?(
    sessionId: string,
    workflowId: string,
    taskId: string,
  ): ReturnType<IntegratedRepairSource['directedRepairs']>[number] | undefined;
  directedRepairs(
    sessionId: string,
    workflowId: string,
  ): readonly {
    threadId: string;
    taskId: string;
    commit: string;
    tree: string;
    previousCommit: string;
    sourceFile?: string;
    extraNodeRepairs?: number;
    contextRetry?: boolean;
    observationRetry?: boolean;
    reproduction?: import('../verification/testing/candidate-return.ts').RegressionProof;
    comparison?: import('../verification/testing/candidate-return.ts').ReturnComparison;
    browserRegression?: string;
    protectedCases?: readonly string[];
    restriction?: import('../../shared/quality-acceptance.ts').ReturnFile;
    testExtension?: import('../../shared/quality-acceptance.ts').TestExtension;
    replay?: import('../../shared/quality-acceptance.ts').ReplayProposal & {
      blocked: string;
      model: string;
      cli: string;
      sessionHash: string;
    };
    reason: string;
    evidenceId: string;
    issueId: string;
    lane: 'business' | 'acceptance';
    operatorReopen?: boolean;
  }[];
}

export function failedIntegratedNode(
  store: ForgeStore,
  sessionId: string,
  threadId: string,
  acceptance?: IntegratedRepairSource,
) {
  const thread = store.db
    .prepare(
      `SELECT t.channel_id,t.repo_id,c.id AS cp_event_id,c.data_json FROM chief_threads t JOIN chief_thread_events c ON t.id=c.thread_id
    WHERE t.session_id=? AND t.source_session_id=? AND t.id=? AND t.bot_id='core-builder' AND c.kind='frozen-integration' ORDER BY c.id DESC LIMIT 1`,
    )
    .get(sessionId, sessionId, threadId);
  if (!thread) return;
  const cp = JSON.parse(String(thread.data_json));
  const workspace = store.v4.getSessionOrThrow(sessionId).workspacePath;
  const plan = projectSessionPlan(store, sessionId, {
    workspacePath: workspace,
    channelId: String(thread.channel_id),
    repairThreadId: threadId,
  });
  if (
    !plan.changeId ||
    !plan.phases
      .flatMap(p => p.tasks)
      .some(
        t =>
          t.id === cp.code &&
          t.bindingId === cp.taskId &&
          t.workflowId === cp.workflowId &&
          t.integratedTree === cp.tree &&
          t.linkedThreadId === threadId,
      )
  )
    return;
  const directed = acceptance
    ?.directedRepairs(sessionId, cp.workflowId)
    .find(
      r =>
        r.threadId === threadId &&
        r.taskId === cp.taskId &&
        r.previousCommit === cp.commit,
    );
  const system =
    directed ??
    acceptance?.reportedDefect?.(sessionId, cp.workflowId, cp.taskId);
  if (
    !system?.restriction &&
    !system?.testExtension?.paired?.source &&
    plan.phases.some(p =>
      p.tasks.some(
        t =>
          t.id === cp.code &&
          t.acceptance?.state === 'failed' &&
          !t.acceptance.reportFollowup,
      ),
    ) &&
    failedCandidateCheck(
      store,
      {
        sessionId,
        workspace,
        channelId: plan.channelId,
        changeId: plan.changeId,
      },
      cp.code,
      cp,
      threadId,
    )
  )
    return {
      commit: String(cp.commit),
      previousCommit: String(cp.commit),
      integratedTree: String(cp.tree),
      taskId: String(cp.taskId),
      failures: nodeRepairFindings(
        plan.phases.flatMap(p => p.tasks),
        cp.code,
      ),
      system: undefined,
    };
  if (system)
    return {
      commit: system.commit,
      previousCommit: system.previousCommit,
      taskId: system.taskId,
      system,
    };
  const entryLink = authorizedEntryLink(store, sessionId, threadId, cp);
  if (entryLink)
    return {
      commit: entryLink.base,
      previousCommit: entryLink.base,
      integratedTree: String(cp.tree),
      taskId: String(cp.taskId),
      system: undefined,
      entryLink,
    };
  const opRow = store.db
    .prepare(
      `SELECT data_json FROM chief_thread_events
       WHERE thread_id=? AND kind='operator-reopen' AND id>?
       ORDER BY id DESC LIMIT 1`,
    )
    .get(threadId, Number(thread.cp_event_id));
  if (opRow) {
    const op = JSON.parse(String(opRow.data_json)) as {
      evidenceId?: string;
      previousCommit?: string;
      reason?: string;
    };
    const latestRow = store.db
      .prepare(
        `SELECT e.data_json FROM chief_thread_events e JOIN chief_threads t ON t.id=e.thread_id
         WHERE t.repo_id=? AND t.session_id=? AND e.kind='frozen-integration'
           AND json_extract(e.data_json,'$.workflowId')=?
           AND json_extract(e.data_json,'$.frozenAt')=?
         ORDER BY e.id DESC LIMIT 1`,
      )
      .get(
        String(thread.repo_id),
        sessionId,
        String(cp.workflowId),
        String(cp.frozenAt),
      );
    if (op.evidenceId && op.previousCommit === String(cp.commit) && latestRow) {
      const latestCp = JSON.parse(String(latestRow.data_json));
      const opCount = Number(
        (
          store.db
            .prepare(
              "SELECT COUNT(*) AS n FROM chief_thread_events WHERE thread_id=? AND kind='operator-reopen'",
            )
            .get(threadId) as {n?: number} | undefined
        )?.n ?? 1,
      );
      return {
        commit: String(latestCp.commit),
        previousCommit: String(cp.commit),
        taskId: String(cp.taskId),
        system: {
          threadId,
          taskId: String(cp.taskId),
          commit: String(latestCp.commit),
          previousCommit: String(cp.commit),
          tree: String(latestCp.tree),
          evidenceId: op.evidenceId,
          issueId: 'operator-reopen',
          lane: 'business' as const,
          reason: op.reason || 'Operator authorized reopen',
          extraNodeRepairs: opCount + 2,
          operatorReopen: true,
        },
      };
    }
  }
}
