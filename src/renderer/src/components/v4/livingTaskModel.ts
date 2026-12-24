import type {UnifiedThreadProjection} from '../../../../shared/v4-types.ts';
import type {
  EngineeringTaskRecord,
  VendorBrandId,
} from '../../../../shared/workspace-suite-types.ts';
import {taskReceiptVendor} from '../../../../shared/workspace-suite-types.ts';
import {getEffectiveTaskPaths} from '../../../../main/orchestration/task-conflict-detector.ts';

export interface LivingSubtask {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
  readonly assignee?: string;
}

export interface LivingTaskNote {
  readonly id: string;
  readonly author: string;
  readonly text: string;
  readonly timestamp: string;
}

export interface ParsedTaskDocument {
  readonly prose: string;
  readonly subtasks: readonly LivingSubtask[];
  readonly notes: readonly LivingTaskNote[];
}

export interface LiveExecutionStep {
  readonly id: string;
  readonly label: string;
  readonly state: 'done' | 'running' | 'failed' | 'pending';
}

export interface LiveExecutionSnapshot {
  readonly agentName: string;
  readonly vendor: VendorBrandId;
  readonly state: 'working' | 'passed' | 'failed' | 'blocked' | 'idle';
  readonly statusLine: string;
  readonly elapsedLabel: string;
  readonly currentAction: string;
  readonly steps: readonly LiveExecutionStep[];
  readonly linkedThread: UnifiedThreadProjection | null;
}

export interface TaskActivityEvent {
  readonly id: string;
  readonly kind:
    'created' | 'status' | 'scope' | 'agent' | 'comment' | 'verified';
  readonly actor: string;
  readonly actorVendor?: VendorBrandId;
  readonly actionText: string;
  readonly quote?: string;
  readonly timestamp: string;
}

const SUBTASKS_HEADING_RE = /\n*##\s*(?:Sub-tasks|子任务)\s*\n/i;
const NOTES_HEADING_RE = /\n*##\s*(?:Notes|备注|讨论记录)\s*\n/i;

/**
 * Routine greeting or read-only communication threads projected as tasks
 * shouldn't pollute the Engineering Tasks living-document index by default.
 */
export function isRoutineChatThreadTask(
  task: Pick<
    EngineeringTaskRecord,
    | 'title'
    | 'description'
    | 'linkedEntityType'
    | 'authorizedPaths'
    | 'proposedPaths'
  >,
): boolean {
  const combined = `${task.title} ${task.description}`;
  if (
    /问候线程\s*\d+\/\d+|仅输出问候语|纯通信任务|不修改任何文件，不运行测试/.test(
      combined,
    )
  ) {
    return true;
  }
  if (
    task.linkedEntityType === 'thread' &&
    task.authorizedPaths.length === 0 &&
    task.proposedPaths.length === 0 &&
    /问候|早上好/.test(combined)
  ) {
    return true;
  }
  return false;
}

export function cleanTaskRepoName(
  repoLabel: string | null | undefined,
): string {
  const raw = (repoLabel ?? '').trim();
  if (!raw) return '';
  // Trim noisy timestamp suffixes like `harnessless-qa-loan-20261202-215720` -> `harnessless-qa-loan`
  return raw.replace(/-\d{8}-\d{6}$/, '');
}

export function parseTaskDocumentBody(
  rawDescription: string,
): ParsedTaskDocument {
  const raw = (rawDescription ?? '').replace(/\r\n/g, '\n').trim();
  if (!raw) {
    return {prose: '', subtasks: [], notes: []};
  }

  let prosePart = raw;
  let subtasksPart = '';
  let notesPart = '';

  const notesMatch = NOTES_HEADING_RE.exec(prosePart);
  if (notesMatch && notesMatch.index >= 0) {
    notesPart = prosePart.slice(notesMatch.index + notesMatch[0].length);
    prosePart = prosePart.slice(0, notesMatch.index);
  }

  const subMatch = SUBTASKS_HEADING_RE.exec(prosePart);
  if (subMatch && subMatch.index >= 0) {
    subtasksPart = prosePart.slice(subMatch.index + subMatch[0].length);
    prosePart = prosePart.slice(0, subMatch.index);
  }

  const subtasks: LivingSubtask[] = [];
  const remainingProseLines: string[] = [];

  const parseSubtaskLine = (line: string, idx: number): boolean => {
    const m = /^\s*[-*]\s*\[([ xX])\]\s+(.+)$/.exec(line);
    if (!m) return false;
    const rawTitle = m[2]!.trim();
    const assigneeMatch = /\s+@([a-zA-Z0-9_-]{2,20})$/.exec(rawTitle);
    subtasks.push({
      id: `sub-${idx}-${rawTitle.slice(0, 12)}`,
      title: assigneeMatch
        ? rawTitle.slice(0, assigneeMatch.index).trim()
        : rawTitle,
      done: m[1]!.toLowerCase() === 'x',
      assignee: assigneeMatch?.[1],
    });
    return true;
  };

  if (subtasksPart) {
    subtasksPart.split('\n').forEach((line, idx) => {
      parseSubtaskLine(line, idx);
    });
  } else {
    // Also extract trailing markdown checklist lines if present directly in prose
    const lines = prosePart.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!parseSubtaskLine(lines[i]!, i)) {
        remainingProseLines.push(lines[i]!);
      }
    }
    prosePart = remainingProseLines.join('\n');
  }

  const notes: LivingTaskNote[] = [];
  if (notesPart) {
    notesPart.split('\n').forEach((line, idx) => {
      const m = /^\s*-\s*\*\*(.+?)\*\*\s*(?:\(([^)]+)\))?\s*[:：]\s*(.+)$/.exec(
        line,
      );
      if (m) {
        notes.push({
          id: `note-${idx}`,
          author: m[1]!.trim(),
          timestamp: m[2]?.trim() || '',
          text: m[3]!.trim(),
        });
      }
    });
  }

  return {
    prose: prosePart.trim(),
    subtasks,
    notes,
  };
}

export function serializeTaskDocumentBody(doc: ParsedTaskDocument): string {
  const sections: string[] = [];
  if (doc.prose.trim()) {
    sections.push(doc.prose.trim());
  }
  if (doc.subtasks.length > 0) {
    const lines = doc.subtasks.map(
      st =>
        `- [${st.done ? 'x' : ' '}] ${st.title}${st.assignee ? ` @${st.assignee}` : ''}`,
    );
    sections.push(`## Sub-tasks\n${lines.join('\n')}`);
  }
  if (doc.notes.length > 0) {
    const lines = doc.notes.map(
      n =>
        `- **${n.author}**${n.timestamp ? ` (${n.timestamp})` : ''}: ${n.text}`,
    );
    sections.push(`## Notes\n${lines.join('\n')}`);
  }
  return sections.join('\n\n').trim();
}

export function findLinkedThread(
  task: EngineeringTaskRecord,
  liveThreads: readonly UnifiedThreadProjection[],
): UnifiedThreadProjection | null {
  if (task.linkedEntityType === 'thread' && task.linkedEntityId) {
    const exact = liveThreads.find(
      th =>
        th.threadId === task.linkedEntityId ||
        (th as {id?: string}).id === task.linkedEntityId,
    );
    if (exact) return exact;
  }
  if (task.dispatchRun?.id) {
    const byRun = liveThreads.find(th => th.threadId === task.dispatchRun?.id);
    if (byRun) return byRun;
  }
  if (task.sessionId) {
    const bySession = liveThreads.find(
      th =>
        th.sessionId === task.sessionId &&
        (th.title === task.title || th.status === 'running'),
    );
    if (bySession) return bySession;
  }
  return null;
}

export function buildTaskLiveExecution(
  task: EngineeringTaskRecord,
  liveThreads: readonly UnifiedThreadProjection[],
  language: 'zh' | 'en' = 'zh',
): LiveExecutionSnapshot {
  const linkedThread = findLinkedThread(task, liveThreads);
  const paths = getEffectiveTaskPaths(task);
  const modelLabel =
    task.dispatchRun?.modelLabel ||
    linkedThread?.modelLabel ||
    task.assigneeName ||
    '';
  const lowerModel = modelLabel.toLowerCase();
  const vendor: VendorBrandId = lowerModel.includes('claude')
    ? 'anthropic'
    : lowerModel.includes('codex') || lowerModel.includes('openai')
      ? 'codex'
      : lowerModel.includes('gemini')
        ? 'gemini'
        : task.dispatchRun?.modelLabel
          ? taskReceiptVendor(task.dispatchRun.modelLabel)
          : task.assigneeVendor;

  const isRunning =
    task.dispatchStatus === 'running' ||
    task.dispatchStatus === 'queued' ||
    linkedThread?.status === 'running';
  const isFailed =
    task.dispatchStatus === 'failed' || linkedThread?.status === 'failed';
  const isBlocked =
    !isRunning &&
    !isFailed &&
    (task.status === 'blocked' ||
      linkedThread?.status === 'waiting' ||
      linkedThread?.status === 'paused');
  const isPassed =
    !isFailed &&
    !isBlocked &&
    (task.dispatchStatus === 'verified' ||
      task.status === 'done' ||
      linkedThread?.status === 'done');

  const state: LiveExecutionSnapshot['state'] = isRunning
    ? 'working'
    : isFailed
      ? 'failed'
      : isBlocked
        ? 'blocked'
        : isPassed
          ? 'passed'
          : 'idle';

  const agentName =
    linkedThread?.botName ||
    (task.assigneeName && task.assigneeName !== 'Unassigned'
      ? task.assigneeName
      : '') ||
    (vendor === 'anthropic'
      ? 'Claude Code'
      : vendor === 'codex'
        ? 'Codex'
        : language === 'en'
          ? 'Harnessless Agent'
          : 'Harnessless 执行 Agent');

  const elapsedMs = task.dispatchRun?.startedAt
    ? Math.max(
        1000,
        (task.dispatchRun.finishedAt
          ? Date.parse(task.dispatchRun.finishedAt)
          : Date.now()) - Date.parse(task.dispatchRun.startedAt),
      )
    : null;
  const elapsedLabel =
    elapsedMs !== null
      ? elapsedMs < 60_000
        ? `${Math.max(1, Math.round(elapsedMs / 1000))}s`
        : `${Math.floor(elapsedMs / 60_000)}m ${Math.round((elapsedMs % 60_000) / 1000)}s`
      : '';

  const steps: LiveExecutionStep[] = [];
  steps.push({
    id: 'step-spec',
    label:
      language === 'en'
        ? 'Reading task context and spec'
        : '读取任务上下文与规格约束',
    state: state === 'idle' || state === 'blocked' ? 'pending' : 'done',
  });

  if (paths.length > 0) {
    steps.push({
      id: 'step-read',
      label:
        language === 'en'
          ? `Inspecting ${paths[0]}${paths.length > 1 ? ` (+${paths.length - 1})` : ''}`
          : `核对作用域文件 ${paths.slice(0, 2).join(', ')}`,
      state: state === 'idle' || state === 'blocked' ? 'pending' : 'done',
    });
    steps.push({
      id: 'step-edit',
      label:
        language === 'en'
          ? `Applying scoped edits to ${paths[0]}`
          : '在授权文件域内实施修改',
      state:
        state === 'idle' || state === 'blocked'
          ? 'pending'
          : state === 'working' && !linkedThread?.activeTool
            ? 'running'
            : 'done',
    });
  }

  const verifyCmd = task.verifyCommand?.trim();
  steps.push({
    id: 'step-verify',
    label: verifyCmd
      ? language === 'en'
        ? `Running ${verifyCmd}`
        : `执行验证命令：${verifyCmd}`
      : language === 'en'
        ? 'Running verification checks'
        : '运行验收门禁与测试检查',
    state:
      state === 'working'
        ? 'running'
        : state === 'failed'
          ? 'failed'
          : state === 'passed'
            ? 'done'
            : 'pending',
  });

  const currentAction =
    linkedThread?.activeOperation ||
    (state === 'working'
      ? language === 'en'
        ? 'Running checks & streaming progress…'
        : '正在执行并实时回传进度…'
      : state === 'failed'
        ? linkedThread?.error ||
          task.dispatchOutput ||
          (language === 'en'
            ? 'Verification failed — needs adjustment before landing'
            : '验证未通过，需调整命令或修复失败用例')
        : state === 'blocked'
          ? language === 'en'
            ? 'Waiting on upstream dependencies or paused'
            : '等待上游依赖或已暂停，尚未进入失败态'
          : state === 'passed'
            ? task.dispatchOutput ||
              (language === 'en'
                ? 'Verification receipt signed and ready'
                : '门禁验收通过，回执已签发')
            : language === 'en'
              ? 'Ready to assign or run on authorized file scope'
              : '准备就绪，可直接派发 Agent 在受控文件域内执行');

  const statusLine =
    state === 'working'
      ? `${language === 'en' ? 'Working' : '执行中'}${elapsedLabel ? ` · ${elapsedLabel}` : ''}`
      : state === 'failed'
        ? `${language === 'en' ? 'Failed' : '执行失败'}${elapsedLabel ? ` · ${elapsedLabel}` : ''}`
        : state === 'blocked'
          ? `${language === 'en' ? 'Waiting upstream' : '等待上游'}${elapsedLabel ? ` · ${elapsedLabel}` : ''}`
          : state === 'passed'
            ? `${language === 'en' ? 'Completed' : '已完成验收'}${elapsedLabel ? ` · ${elapsedLabel}` : ''}`
            : modelLabel && modelLabel !== 'Unassigned'
              ? modelLabel
              : language === 'en'
                ? 'Idle'
                : '待派发';

  return {
    agentName,
    vendor,
    state,
    statusLine,
    elapsedLabel,
    currentAction,
    steps,
    linkedThread,
  };
}

export function buildTaskActivityTimeline(
  task: EngineeringTaskRecord,
  liveThreads: readonly UnifiedThreadProjection[],
  notes: readonly LivingTaskNote[],
  language: 'zh' | 'en' = 'zh',
): readonly TaskActivityEvent[] {
  const events: TaskActivityEvent[] = [];
  const paths = getEffectiveTaskPaths(task);
  const linkedThread = findLinkedThread(task, liveThreads);

  events.push({
    id: `act-created-${task.id}`,
    kind: 'created',
    actor:
      task.linkedEntityType === 'thread'
        ? '管家'
        : language === 'en'
          ? 'Workspace'
          : '工作台',
    actorVendor: 'master',
    actionText:
      task.linkedEntityType === 'thread'
        ? language === 'en'
          ? 'created this task document from an orchestrated thread'
          : '从编排线程生成了该任务活文档'
        : language === 'en'
          ? 'created this task'
          : '创建了该任务',
    timestamp: task.createdAt,
  });

  if (paths.length > 0) {
    events.push({
      id: `act-scope-${task.id}`,
      kind: 'scope',
      actor: '管家',
      actorVendor: 'master',
      actionText:
        language === 'en'
          ? `fenced write scope to ${paths.join(', ')}`
          : `锁定了授权写域：${paths.join(', ')}`,
      timestamp: task.updatedAt,
    });
  }

  if (task.dispatchRun || linkedThread || task.dispatchOutput) {
    const actor =
      linkedThread?.botName ||
      (task.assigneeName && task.assigneeName !== 'Unassigned'
        ? task.assigneeName
        : 'Agent');
    const vendor = task.dispatchRun?.modelLabel
      ? taskReceiptVendor(task.dispatchRun.modelLabel)
      : task.assigneeVendor;
    const isFailed =
      task.dispatchStatus === 'failed' || linkedThread?.status === 'failed';
    const isBlocked = !isFailed && task.status === 'blocked';
    const isVerified =
      !isFailed &&
      !isBlocked &&
      (task.dispatchStatus === 'verified' || task.status === 'done');

    events.push({
      id: `act-run-${task.id}`,
      kind: isVerified ? 'verified' : 'agent',
      actor,
      actorVendor: vendor,
      actionText: isFailed
        ? language === 'en'
          ? 'reported a failed check and paused for review'
          : '上报验证失败，等待排查与修复'
        : isBlocked
          ? language === 'en'
            ? 'is waiting on upstream dependencies'
            : '正在等待上游依赖完成'
          : isVerified
            ? language === 'en'
              ? 'completed verification and attached receipt'
              : '完成门禁验证并附带回执'
            : language === 'en'
              ? `moved status to ${task.status}`
              : '更新了当前执行状态',
      quote:
        (
          linkedThread?.error ||
          linkedThread?.lastSummary ||
          task.dispatchOutput ||
          ''
        ).trim() || undefined,
      timestamp: task.dispatchRun?.finishedAt || task.updatedAt,
    });
  }

  for (const note of notes) {
    events.push({
      id: `act-note-${note.id}`,
      kind: 'comment',
      actor: note.author,
      actionText: language === 'en' ? 'commented' : '添加了记录',
      quote: note.text,
      timestamp: note.timestamp || task.updatedAt,
    });
  }

  return events;
}
