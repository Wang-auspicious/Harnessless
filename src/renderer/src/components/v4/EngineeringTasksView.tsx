import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import {getEffectiveTaskPaths} from '../../../../main/orchestration/task-conflict-detector.ts';
import type {UnifiedThreadProjection} from '../../../../shared/v4-types.ts';
import type {
  EngineeringTaskPriority,
  EngineeringTaskProject,
  EngineeringTaskRecord,
  EngineeringTaskStatus,
} from '../../../../shared/workspace-suite-types.ts';
import {
  createTask,
  deleteTask,
  dispatchTask,
  fetchTasks,
  updateTask,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {
  buildTaskLiveExecution,
  cleanTaskRepoName,
  isRoutineChatThreadTask,
  parseTaskDocumentBody,
} from './livingTaskModel.ts';
import {
  toDrawerTaskItem,
  type DrawerTaskItem,
} from './CenterEdgeTaskDrawer.tsx';
import {nodeAcceptanceLabel} from '../../../../main/orchestration/spec-task-graph.ts';
import {
  displayedPlanProgress,
  isDevelopmentComplete,
  type SessionPlanView,
} from '../../../../shared/session-plan-types.ts';
import './engineering-tasks.css';

export interface EngineeringTasksViewProps {
  readonly onQuickChatRecordChange?: (
    record: {readonly id: string; readonly title: string} | null,
  ) => void;
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onBackToChat: () => void;
  readonly activeSessionId?: string | null;
  readonly taskId?: string;
  readonly initialTasks?: readonly EngineeringTaskRecord[];
  readonly onOpenMeeting?: (id: string) => void;
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly onOpenInbox?: () => void;
  readonly sessionPlan?: SessionPlanView | null;
  readonly projectTitle?: string;
  readonly onOpenTaskFlow?: (sessionId: string, task?: DrawerTaskItem) => void;
}

const STATUS_OPTIONS: readonly {
  readonly value: EngineeringTaskStatus;
  readonly zh: string;
  readonly en: string;
}[] = [
  {value: 'open', zh: '待处理', en: 'Open'},
  {value: 'in_review', zh: '审校中', en: 'In review'},
  {value: 'blocked', zh: '受阻', en: 'Blocked'},
  {value: 'done', zh: '已完成', en: 'Done'},
];

const PRIORITY_OPTIONS: readonly {
  readonly value: EngineeringTaskPriority;
  readonly zh: string;
  readonly en: string;
}[] = [
  {value: 'urgent', zh: '紧急', en: 'Urgent'},
  {value: 'high', zh: '高', en: 'High'},
  {value: 'medium', zh: '中', en: 'Medium'},
  {value: 'low', zh: '低', en: 'Low'},
];

function isDispatchActive(task: EngineeringTaskRecord): boolean {
  return task.dispatchStatus === 'queued' || task.dispatchStatus === 'running';
}

function formatTaskTime(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    pad(d.getMonth() + 1) +
    '-' +
    pad(d.getDate()) +
    ' ' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes())
  );
}

/* ---------------- Pixel-crisp Enobase SVG Icons ---------------- */

function TaskDocGlyph(): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2"
        width="12"
        height="12"
        rx="2.6"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path
        d="M5 6h6M5 9.2h4"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

function StatusGlyph({
  status,
  running,
}: {
  readonly status: EngineeringTaskStatus;
  readonly running?: boolean;
}): ReactElement {
  if (status === 'done') {
    return (
      <svg
        className="eno-icon is-done"
        width="15"
        height="15"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6.2" fill="currentColor" opacity="0.16" />
        <circle
          cx="8"
          cy="8"
          r="6.2"
          stroke="currentColor"
          strokeWidth="1.35"
        />
        <path
          d="M5.3 8.1 7.1 9.9l3.6-3.9"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === 'blocked') {
    return (
      <svg
        className="eno-icon is-blocked"
        width="15"
        height="15"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.4" />
        <path
          d="M8 5v3.5M8 10.9v.3"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (running) {
    return (
      <svg
        className="eno-icon is-progress"
        width="15"
        height="15"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 3.2A4.8 4.8 0 0 1 8 12.8V3.2Z" fill="currentColor" />
      </svg>
    );
  }
  if (status === 'in_review') {
    return (
      <svg
        className="eno-icon is-review"
        width="15"
        height="15"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 3.2A4.8 4.8 0 1 1 3.2 8H8V3.2Z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg
      className="eno-icon is-open"
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeDasharray="2.3 2.1"
      />
    </svg>
  );
}

function PriorityGlyph({
  priority,
}: {
  readonly priority: EngineeringTaskPriority;
}): ReactElement {
  return (
    <svg
      className={`eno-icon is-prio-${priority}`}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <rect x="2" y="2" width="12" height="12" rx="3" fill="currentColor" />
      <path
        d="M8 5v3.6M8 10.8v.4"
        stroke="#ffffff"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function FolderGlyph(): ReactElement {
  return (
    <svg
      className="eno-icon is-muted"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M2.2 4.5A1.3 1.3 0 0 1 3.5 3.2h2.7l1.3 1.5h5a1.3 1.3 0 0 1 1.3 1.3v5.5a1.3 1.3 0 0 1-1.3 1.3h-9a1.3 1.3 0 0 1-1.3-1.3v-7Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PersonOutlineGlyph(): ReactElement {
  return (
    <svg
      className="eno-icon is-muted"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="8"
        cy="5.5"
        r="2.4"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M3.6 13c.6-2.1 2.2-3.2 4.4-3.2s3.8 1.1 4.4 3.2"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

function AiBotPulseGlyph(): ReactElement {
  return (
    <svg
      className="eno-icon is-ai-muted"
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <rect x="2" y="2.5" width="12" height="11" rx="3.4" fill="currentColor" />
      <circle cx="6.2" cy="8" r="1" fill="#ffffff" />
      <circle cx="9.8" cy="8" r="1" fill="#ffffff" />
    </svg>
  );
}

interface EnoActivityRow {
  readonly id: string;
  readonly glyph: ReactElement;
  readonly actor: string;
  readonly verb: string;
  readonly dateLabel: string;
  readonly comment?: string;
}

export function EngineeringTasksView({
  language,
  theme,
  onBackToChat,
  activeSessionId,
  taskId,
  initialTasks,
  onQuickChatRecordChange,
  liveThreads = [],
  onOpenTaskFlow,
  sessionPlan,
  projectTitle,
}: EngineeringTasksViewProps): ReactElement {
  const [records, setTasks] = useState<EngineeringTaskRecord[]>(() =>
    initialTasks ? [...initialTasks] : [],
  );
  const tasks = useMemo(() => {
    const progress = new Map(
      sessionPlan?.phases.flatMap(phase =>
        phase.tasks
          .filter(t => t.bindingId)
          .map(t => [t.bindingId, t] as const),
      ),
    );
    return records.map((task): EngineeringTaskRecord => {
      const item = progress.get(task.id);
      if (
        !item ||
        task.sessionId !== sessionPlan?.sessionId ||
        task.linkedEntityType !== 'change_spec' ||
        task.linkedEntityId !== sessionPlan?.changeId ||
        task.dispatchRun ||
        task.status === 'blocked' ||
        task.status === 'done'
      )
        return task;
      if (item.status === 'completed') return {...task, status: 'done'};
      if (item.status === 'blocked' || item.status === 'in_review')
        return {...task, status: item.status};
      if (item.status === 'failed') return {...task, dispatchStatus: 'failed'};
      if (item.status === 'in_progress')
        return {...task, dispatchStatus: 'running'};
      return task;
    });
  }, [records, sessionPlan]);
  const [projects, setProjects] = useState<EngineeringTaskProject[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(
    taskId ?? null,
  );
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [expandedGroupSections, setExpandedGroupSections] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [showRoutine, setShowRoutine] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const activeRequests = useRef(new Set<string>());
  const switcherRef = useRef<HTMLDivElement>(null);

  const loadTasks = useCallback(async () => {
    if (initialTasks) return;
    try {
      const data = await fetchTasks();
      setTasks(data.tasks);
      setProjects(data.projects);
    } catch {
      /* keep current state */
    }
  }, [initialTasks]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  useEffect(() => {
    if (taskId) setSelectedTaskId(taskId);
  }, [taskId]);

  useEffect(() => {
    if (!switcherOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        switcherRef.current &&
        !switcherRef.current.contains(e.target as Node)
      ) {
        setSwitcherOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [switcherOpen]);

  const hasActiveDispatch = tasks.some(isDispatchActive);
  useEffect(() => {
    if (!hasActiveDispatch || initialTasks) return;
    const timer = window.setInterval(() => void loadTasks(), 2000);
    return () => window.clearInterval(timer);
  }, [hasActiveDispatch, loadTasks, initialTasks]);

  const {visibleTasks, routineCount} = useMemo(() => {
    const routine = tasks.filter(
      tk => !tk.group && isRoutineChatThreadTask(tk),
    );
    const substantive = tasks.filter(
      tk => tk.group || !isRoutineChatThreadTask(tk),
    );
    return {
      visibleTasks:
        showRoutine || substantive.length === 0 ? tasks : substantive,
      routineCount: routine.length,
    };
  }, [tasks, showRoutine]);

  const sheets = useMemo(() => {
    const byId = new Map<
      string,
      {
        id: string;
        title: string;
        isGroup: boolean;
        members: EngineeringTaskRecord[];
      }
    >();
    for (const task of visibleTasks) {
      const isChangeSpecGroup =
        task.linkedEntityType === 'change_spec' && Boolean(task.linkedEntityId);
      const id =
        task.group?.id ??
        (isChangeSpecGroup ? `change-spec:${task.linkedEntityId}` : task.id);
      const sheet = byId.get(id);
      if (sheet) sheet.members.push(task);
      else
        byId.set(id, {
          id,
          title:
            task.group?.title ??
            (isChangeSpecGroup && task.linkedEntityLabel
              ? task.linkedEntityLabel
              : task.title),
          isGroup: Boolean(task.group) || isChangeSpecGroup,
          members: [task],
        });
    }
    return byId;
  }, [visibleTasks]);
  const plan =
    sessionPlan?.sessionId === activeSessionId && sessionPlan?.totalCount
      ? sessionPlan
      : null;
  const showingPlan = Boolean(plan && !selectedTaskId);
  const progress = plan && displayedPlanProgress(plan);
  const effectiveSelectedId = showingPlan
    ? undefined
    : selectedTaskId &&
        (sheets.has(selectedTaskId) ||
          tasks.some(task => task.id === selectedTaskId))
      ? selectedTaskId
      : sheets.keys().next().value;
  const activeSheet = sheets.get(effectiveSelectedId ?? '');
  const selectedGroup = activeSheet?.isGroup ? activeSheet : undefined;
  const owner = (task: EngineeringTaskRecord) =>
    liveThreads.find(th => th.threadId === task.linkedEntityId)?.botName ??
    task.group?.owner ??
    task.assigneeName;

  const selectedTask = useMemo(
    () => tasks.find(tk => tk.id === effectiveSelectedId) ?? null,
    [tasks, effectiveSelectedId],
  );

  useEffect(() => {
    setEditingTitle(false);
  }, [effectiveSelectedId]);

  useEffect(() => {
    onQuickChatRecordChange?.(selectedTask);
    return () => onQuickChatRecordChange?.(null);
  }, [onQuickChatRecordChange, selectedTask]);

  const persistPatch = async (
    task: EngineeringTaskRecord,
    patch: Parameters<typeof updateTask>[1],
  ) => {
    if (initialTasks) {
      setTasks(prev =>
        prev.map(tk =>
          tk.id === task.id
            ? {...tk, ...patch, updatedAt: new Date().toISOString()}
            : tk,
        ),
      );
      return;
    }
    const res = await updateTask(task.id, patch);
    setTasks(prev =>
      prev.map(tk => (tk.id === task.id ? {...res.task, group: tk.group} : tk)),
    );
  };

  const handleCreate = async () => {
    const title = newTitle.trim();
    if (!title) return;
    if (initialTasks) {
      const now = new Date().toISOString();
      const created: EngineeringTaskRecord = {
        id: 'task-' + Date.now(),
        sessionId: activeSessionId ?? null,
        title,
        description: '',
        status: 'open',
        priority: 'medium',
        assigneeName: 'Unassigned',
        assigneeVendor: 'claude-code',
        linkedEntityType: null,
        linkedEntityId: null,
        linkedEntityLabel: '',
        repoLabel: '',
        dueLabel: '',
        repoPath: null,
        authorizedPaths: [],
        proposedPaths: [],
        verifyCommand: '',
        dispatchStatus: 'idle',
        dispatchOutput: '',
        dispatchRun: null,
        createdAt: now,
        updatedAt: now,
      };
      setTasks(prev => [created, ...prev]);
      setSelectedTaskId(created.id);
      setNewTitle('');
      setCreating(false);
      setSwitcherOpen(false);
      return;
    }
    const res = await createTask({
      title,
      sessionId: activeSessionId ?? projects[0]?.sessionId ?? null,
    });
    setTasks(prev => [res.task, ...prev]);
    setSelectedTaskId(res.task.id);
    setNewTitle('');
    setCreating(false);
    setSwitcherOpen(false);
  };

  const handleDispatch = async (task: EngineeringTaskRecord) => {
    if (activeRequests.current.has(task.id) || initialTasks) return;
    activeRequests.current.add(task.id);
    try {
      const paths = getEffectiveTaskPaths(task);
      const sessionId =
        task.sessionId ?? activeSessionId ?? projects[0]?.sessionId;
      if (!sessionId) return;
      const res = await dispatchTask(task.id, {
        expectedRunId: task.dispatchRun?.id ?? null,
        sessionId,
        fileScope: [...paths],
        language,
      });
      setTasks(prev =>
        prev.map(tk =>
          tk.id === task.id ? {...res.task, group: tk.group} : tk,
        ),
      );
    } finally {
      activeRequests.current.delete(task.id);
    }
  };

  const handleDelete = async (task: EngineeringTaskRecord) => {
    if (!initialTasks) await deleteTask(task.id);
    setTasks(prev => prev.filter(tk => tk.id !== task.id));
    if (selectedTaskId === task.id) setSelectedTaskId(null);
    setSwitcherOpen(false);
  };

  const langShort: 'zh' | 'en' = language.startsWith('en') ? 'en' : 'zh';
  const liveExec = useMemo(
    () =>
      selectedTask
        ? buildTaskLiveExecution(selectedTask, liveThreads, langShort)
        : null,
    [selectedTask, liveThreads, langShort],
  );

  const parsedDoc = useMemo(
    () =>
      selectedTask
        ? parseTaskDocumentBody(selectedTask.description)
        : {prose: '', subtasks: [], notes: []},
    [selectedTask],
  );

  const cleanRepo = selectedTask
    ? cleanTaskRepoName(selectedTask.repoLabel)
    : '';
  const scopePaths = selectedTask ? getEffectiveTaskPaths(selectedTask) : [];
  const running = selectedTask ? isDispatchActive(selectedTask) : false;

  const statusText = useMemo(() => {
    if (!selectedTask) return '';
    const opt = STATUS_OPTIONS.find(o => o.value === selectedTask.status);
    return opt ? t(language, opt.zh, opt.en) : selectedTask.status;
  }, [selectedTask, language]);

  const priorityText = useMemo(() => {
    if (!selectedTask) return '';
    const opt = PRIORITY_OPTIONS.find(o => o.value === selectedTask.priority);
    return opt ? t(language, opt.zh, opt.en) : selectedTask.priority;
  }, [selectedTask, language]);

  // Build pure Enobase Activity timeline directly from real task/thread state
  const activityRows = useMemo((): readonly EnoActivityRow[] => {
    if (!selectedTask || !liveExec) return [];
    const rows: EnoActivityRow[] = [];
    const createdDate = formatTaskTime(selectedTask.createdAt);
    const updatedDate = formatTaskTime(selectedTask.updatedAt);
    const reporter = '管家';
    const assignee = liveExec.agentName;

    rows.push({
      id: 'ev-created',
      glyph: (
        <span className="eno-avatar">
          <AgentBrandIcon kernelId="master" theme={theme} size={14} />
        </span>
      ),
      actor: reporter,
      verb:
        selectedTask.linkedEntityType === 'thread'
          ? t(
              language,
              '从编排线程创建了此任务',
              'created the task from an active thread',
            )
          : t(language, '创建了此任务', 'created this task'),
      dateLabel: createdDate,
    });

    if (
      selectedTask.priority === 'urgent' ||
      selectedTask.priority === 'high'
    ) {
      rows.push({
        id: 'ev-prio',
        glyph: <PriorityGlyph priority={selectedTask.priority} />,
        actor: reporter,
        verb: t(
          language,
          `将优先级设为 ${priorityText}`,
          `set the priority to ${priorityText}`,
        ),
        dateLabel: createdDate,
      });
    }

    if (assignee && assignee !== 'Unassigned') {
      rows.push({
        id: 'ev-assign',
        glyph: <PersonOutlineGlyph />,
        actor: reporter,
        verb: t(
          language,
          `将任务分配给 ${assignee}`,
          `assigned the task to ${assignee}`,
        ),
        dateLabel: createdDate,
      });
    }

    const primaryComment = parsedDoc.notes[0]
      ? {
          author: parsedDoc.notes[0].author,
          date: formatTaskTime(parsedDoc.notes[0].timestamp) || updatedDate,
          text: parsedDoc.notes[0].text,
          vendor: 'claude-code' as const,
        }
      : parsedDoc.prose
        ? {
            author: assignee,
            date: createdDate,
            text: parsedDoc.prose,
            vendor: liveExec.vendor,
          }
        : null;

    if (primaryComment) {
      rows.push({
        id: 'ev-comment-primary',
        glyph: (
          <span className="eno-avatar">
            <AgentBrandIcon
              kernelId={normalizeVendorBrand(primaryComment.vendor)}
              theme={theme}
              size={13}
            />
          </span>
        ),
        actor: primaryComment.author,
        verb: t(language, '评论了', 'commented'),
        dateLabel: primaryComment.date,
        comment: primaryComment.text,
      });
    }

    for (const note of parsedDoc.notes.slice(1)) {
      rows.push({
        id: `ev-${note.id}`,
        glyph: (
          <span className="eno-avatar">
            <AgentBrandIcon kernelId="claude-code" theme={theme} size={13} />
          </span>
        ),
        actor: note.author,
        verb: t(language, '评论了', 'commented'),
        dateLabel: formatTaskTime(note.timestamp) || updatedDate,
        comment: note.text,
      });
    }

    const latestOutput = (
      liveExec.linkedThread?.error ||
      (selectedTask.status === 'blocked' ? selectedTask.dispatchOutput : '') ||
      ''
    ).trim();

    if (running || selectedTask.status !== 'open') {
      const movedLabel = running
        ? t(language, '进行中', 'In progress')
        : statusText;
      rows.push({
        id: 'ev-status',
        glyph: <StatusGlyph status={selectedTask.status} running={running} />,
        actor: assignee,
        verb: t(
          language,
          `将状态更新为 ${movedLabel}`,
          `moved the status to ${movedLabel}`,
        ),
        dateLabel: updatedDate,
        comment:
          latestOutput && latestOutput !== primaryComment?.text
            ? latestOutput
            : undefined,
      });
    }

    return rows;
  }, [
    selectedTask,
    liveExec,
    parsedDoc,
    language,
    theme,
    priorityText,
    statusText,
    running,
  ]);

  const liveFooterText = useMemo(() => {
    if (!liveExec) return '';
    if (liveExec.state === 'working') {
      return (
        liveExec.linkedThread?.activeOperation ||
        t(
          language,
          `${liveExec.agentName} 正在实时执行并更新记录…`,
          `${liveExec.agentName} is working and updating this record…`,
        )
      );
    }
    if (liveExec.state === 'failed') {
      return t(
        language,
        '正在等待主对话调整或重新触发验证…',
        'Waiting for next update or verification retry…',
      );
    }
    return t(
      language,
      '正在关联此记录的上下文与后续任务…',
      'Suggesting tasks related to this record…',
    );
  }, [liveExec, language]);

  return (
    <section className="eno-task-page" data-testid="engineering-tasks-view">
      {/* Enobase-exact Top Breadcrumb Header */}
      <header className="eno-topbar">
        <div className="eno-breadcrumb" ref={switcherRef}>
          <button
            type="button"
            className="eno-crumb-trigger"
            aria-expanded={switcherOpen}
            onClick={() => setSwitcherOpen(v => !v)}
          >
            <TaskDocGlyph />
            <span>Tasks</span>
            {sheets.size > 1 && !showingPlan && (
              <span className="eno-crumb-count">{sheets.size}</span>
            )}
          </button>

          {showingPlan && (
            <span className="eno-crumb-title">
              {projectTitle || plan?.changeId}
            </span>
          )}
          {selectedTask?.group && (
            <button
              type="button"
              className="eno-quiet-link"
              onClick={() => setSelectedTaskId(selectedTask.group!.id)}
            >
              {selectedTask.group.title}
            </button>
          )}
          {selectedTask && (
            <>
              <span className="eno-crumb-sep">/</span>
              <span className="eno-crumb-title">{selectedTask.title}</span>
            </>
          )}

          {switcherOpen && (
            <div className="eno-switcher-menu" role="menu">
              <div className="eno-switcher-list">
                {plan && progress && (
                  <button
                    type="button"
                    role="menuitem"
                    className={
                      showingPlan
                        ? 'eno-switcher-item is-active'
                        : 'eno-switcher-item'
                    }
                    onClick={() => {
                      setSelectedTaskId(null);
                      setSwitcherOpen(false);
                    }}
                  >
                    <span className="eno-switcher-title">
                      {projectTitle || plan.changeId} ·{' '}
                      {t(language, '执行计划', 'Execution plan')}
                    </span>
                    <span className="eno-switcher-repo">
                      {progress.doneCount}/{progress.totalCount}
                    </span>
                  </button>
                )}
                {Array.from(sheets.values()).map(sheet => {
                  const tk = sheet.members[0]!;
                  const active = sheet.id === effectiveSelectedId;
                  const repo = cleanTaskRepoName(tk.repoLabel);
                  return (
                    <button
                      key={sheet.id}
                      type="button"
                      role="menuitem"
                      className={`eno-switcher-item${active ? ' is-active' : ''}`}
                      onClick={() => {
                        setSelectedTaskId(sheet.id);
                        setSwitcherOpen(false);
                      }}
                    >
                      <StatusGlyph
                        status={tk.status}
                        running={isDispatchActive(tk)}
                      />
                      <span className="eno-switcher-title">{sheet.title}</span>
                      {repo && (
                        <span className="eno-switcher-repo">{repo}</span>
                      )}
                    </button>
                  );
                })}
                {!plan && visibleTasks.length === 0 && (
                  <div className="eno-switcher-empty">
                    {t(language, '暂无任务文档', 'No tasks yet')}
                  </div>
                )}
              </div>

              <div className="eno-switcher-foot">
                {creating ? (
                  <form
                    className="eno-switcher-create"
                    onSubmit={e => {
                      e.preventDefault();
                      void handleCreate();
                    }}
                  >
                    <input
                      type="text"
                      className="eno-bare-input"
                      autoFocus
                      value={newTitle}
                      onChange={e => setNewTitle(e.currentTarget.value)}
                      placeholder={t(
                        language,
                        '输入标题并回车…',
                        'Task title…',
                      )}
                    />
                  </form>
                ) : (
                  <button
                    type="button"
                    className="eno-switcher-action"
                    onClick={() => setCreating(true)}
                  >
                    + {t(language, '新建任务文档', 'New task')}
                  </button>
                )}

                {routineCount > 0 && (
                  <button
                    type="button"
                    className="eno-switcher-action is-muted"
                    onClick={() => setShowRoutine(v => !v)}
                  >
                    {showRoutine
                      ? t(
                          language,
                          `隐藏 ${routineCount} 条纯对话回执`,
                          `Hide ${routineCount} routine threads`,
                        )
                      : t(
                          language,
                          `显示 ${routineCount} 条纯对话回执`,
                          `Show ${routineCount} routine threads`,
                        )}
                  </button>
                )}

                {selectedTask && (
                  <button
                    type="button"
                    className="eno-switcher-action is-danger"
                    onClick={() => void handleDelete(selectedTask)}
                  >
                    {t(language, '删除当前任务', 'Delete current task')}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Quiet borderless right text links — zero chunky button pills */}
        <div className="eno-topbar-quiet">
          {selectedTask && !running && !initialTasks && (
            <button
              type="button"
              className="eno-quiet-link"
              onClick={() => void handleDispatch(selectedTask)}
            >
              {t(language, '运行', 'Run')}
            </button>
          )}
          {selectedTask?.sessionId && onOpenTaskFlow && (
            <button
              type="button"
              className="eno-quiet-link"
              onClick={() => onOpenTaskFlow(selectedTask.sessionId!)}
            >
              {t(language, 'Flow', 'Flow')}
            </button>
          )}
          <button
            type="button"
            className="eno-quiet-link"
            onClick={onBackToChat}
          >
            {t(language, '返回对话', 'Chat')}
          </button>
        </div>
      </header>

      {/* Pure Enobase Living Document Canvas */}
      <main className="eno-canvas" data-testid="living-task-document">
        {showingPlan && plan && progress ? (
          <article
            className="eno-task-sheet eno-plan"
            data-testid="session-task-sheet"
          >
            <h1>
              {t(language, '执行计划', 'Execution plan')}{' '}
              <small>
                {plan.authoringPhase
                  ? t(language, '规格编写 ', 'Drafts ')
                  : plan.source === 'spec_tasks' &&
                    t(language, '开发完成 ', 'Developed ')}
                {progress.doneCount} / {progress.totalCount}
                {plan.authoringPhase
                  ? t(
                      language,
                      ` · 开发计划 ${plan.totalCount} 项`,
                      ` · ${plan.totalCount} planned`,
                    )
                  : plan.source === 'spec_tasks' &&
                    t(
                      language,
                      ` · 独立验收 ${plan.completedCount}/${plan.totalCount}`,
                      ` · Verified ${plan.completedCount}/${plan.totalCount}`,
                    )}
                {plan.historicalSignoffs && (
                  <span>
                    {' '}
                    ·{' '}
                    {t(
                      language,
                      `历史签收 ${plan.historicalSignoffs.passed.length}/${plan.totalCount}，执行身份缺失 ${plan.historicalSignoffs.missingExecutionIdentity.join('、')}`,
                      `Historical approvals ${plan.historicalSignoffs.passed.length}/${plan.totalCount}, missing execution identity ${plan.historicalSignoffs.missingExecutionIdentity.join(', ')}`,
                    )}
                  </span>
                )}
              </small>
            </h1>
            {progress.phases.map(phase => (
              <section key={phase.id}>
                <h2>
                  {phase === plan.authoringPhase
                    ? t(language, '规格编写', 'Specification')
                    : phase.title}
                  <small>
                    {phase.developmentCount ?? phase.completedCount} /{' '}
                    {phase.totalCount}
                  </small>
                </h2>
                {phase.tasks.map(task => (
                  <button
                    key={task.id}
                    type="button"
                    className="eno-sheet-member"
                    data-plan-task={task.id}
                    data-child={Boolean(task.parentId)}
                    onClick={() =>
                      onOpenTaskFlow?.(
                        plan.sessionId,
                        toDrawerTaskItem(phase, task),
                      )
                    }
                  >
                    <i
                      className={
                        'ced-task-dot is-' +
                        (isDevelopmentComplete(task)
                          ? 'completed'
                          : task.status)
                      }
                      aria-hidden
                    />
                    <small>{task.code}</small>
                    <span>
                      {task.title}
                      {task.acceptance && task.acceptance.state !== 'ready' && (
                        <small className="eno-node-reason">
                          {task.acceptance.reason}
                        </small>
                      )}
                    </span>
                    <small>
                      {isDevelopmentComplete(task) &&
                        task.status !== 'completed' &&
                        t(language, '已开发 · ', 'Built · ')}
                      {task.acceptance && task.acceptance.state !== 'ready'
                        ? nodeAcceptanceLabel(task, language)
                        : task.status === 'completed'
                          ? t(language, '已完成', 'Done')
                          : task.status === 'in_progress'
                            ? t(language, '进行中', 'Active')
                            : task.status === 'in_review'
                              ? t(language, '待复核', 'In review')
                              : task.status === 'failed'
                                ? t(language, '失败', 'Failed')
                                : task.status === 'blocked'
                                  ? t(language, '受阻', 'Blocked')
                                  : t(language, '待处理', 'Pending')}
                    </small>
                    <span className="eno-flow-link">Flow</span>
                  </button>
                ))}
              </section>
            ))}
          </article>
        ) : selectedGroup ? (
          <article
            className="eno-task-sheet"
            data-testid="living-task-group-document"
          >
            <h1>{selectedGroup.title}</h1>
            <dl className="eno-sheet-meta">
              {cleanTaskRepoName(selectedGroup.members[0]?.repoLabel) ? (
                <>
                  <dt>{t(language, '目标项目', 'Project')}</dt>
                  <dd>
                    {cleanTaskRepoName(selectedGroup.members[0]?.repoLabel)}
                  </dd>
                </>
              ) : null}
              <dt>{t(language, '协作负责人', 'Collaborators')}</dt>
              <dd>
                {Array.from(new Set(selectedGroup.members.map(owner))).join(
                  ' · ',
                )}
              </dd>
              <dt>{t(language, '进度', 'Progress')}</dt>
              <dd>
                {t(
                  language,
                  `${selectedGroup.members.filter(m => m.status === 'done').length} / ${selectedGroup.members.length} 已完成`,
                  `${selectedGroup.members.filter(m => m.status === 'done').length} / ${selectedGroup.members.length} done`,
                )}
              </dd>
              <dt>{t(language, '更新时间', 'Updated')}</dt>
              <dd>
                {formatTaskTime(
                  [...selectedGroup.members].sort((a, b) =>
                    b.updatedAt.localeCompare(a.updatedAt),
                  )[0]?.updatedAt ?? '',
                )}
              </dd>
            </dl>

            <div className="eno-chrono-stream">
              {[...selectedGroup.members]
                .sort(
                  (a, b) =>
                    a.createdAt.localeCompare(b.createdAt) ||
                    a.updatedAt.localeCompare(b.updatedAt) ||
                    a.id.localeCompare(b.id),
                )
                .map((task, idx) => {
                  const doc = parseTaskDocumentBody(task.description);
                  const proseText = (
                    doc.prose ||
                    task.dispatchOutput ||
                    ''
                  ).trim();
                  const proseLines = proseText ? proseText.split('\n') : [];
                  const isLong =
                    proseLines.length > 8 || proseText.length > 520;
                  const expanded = Boolean(expandedGroupSections[task.id]);
                  const shownProse =
                    isLong && !expanded
                      ? proseLines.slice(0, 8).join('\n').slice(0, 480) + '…'
                      : proseText;

                  return (
                    <section
                      key={task.id}
                      className="eno-chrono-entry"
                      data-testid={`living-task-chrono-${task.id}`}
                    >
                      <div className="eno-chrono-rail" aria-hidden="true">
                        <span className="eno-chrono-time">
                          {formatTaskTime(task.createdAt)}
                        </span>
                        <span className="eno-chrono-dot" />
                      </div>
                      <div className="eno-chrono-body">
                        <header className="eno-chrono-head">
                          <StatusGlyph
                            status={task.status}
                            running={isDispatchActive(task)}
                          />
                          <h2 className="eno-chrono-title">
                            <span className="eno-chrono-idx">
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                            {task.title}
                          </h2>
                          <span className="eno-chrono-owner">
                            {owner(task)}
                          </span>
                          <div className="eno-chrono-links">
                            {task.sessionId && onOpenTaskFlow ? (
                              <button
                                type="button"
                                className="eno-quiet-link"
                                onClick={() => onOpenTaskFlow(task.sessionId!)}
                              >
                                Flow
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="eno-quiet-link"
                              onClick={() => setSelectedTaskId(task.id)}
                            >
                              {t(language, '编辑单项', 'Edit')}
                            </button>
                          </div>
                        </header>

                        {shownProse ? (
                          <div className="eno-chrono-prose">
                            <MpMarkdown text={shownProse} />
                            {isLong ? (
                              <button
                                type="button"
                                className="eno-quiet-link"
                                onClick={() =>
                                  setExpandedGroupSections(prev => ({
                                    ...prev,
                                    [task.id]: !expanded,
                                  }))
                                }
                              >
                                {expanded
                                  ? t(language, '收起', 'Show less')
                                  : t(language, '展开全文', 'Show full entry')}
                              </button>
                            ) : null}
                          </div>
                        ) : (
                          <p className="eno-chrono-empty">
                            {t(
                              language,
                              '暂无正文摘要，等待执行回执。',
                              'No summary yet; waiting for execution output.',
                            )}
                          </p>
                        )}

                        {doc.subtasks.length > 0 ? (
                          <ul className="eno-chrono-checklist">
                            {doc.subtasks.map(sub => (
                              <li
                                key={sub.id}
                                className={sub.done ? 'is-done' : ''}
                              >
                                <span aria-hidden="true">
                                  {sub.done ? '☑' : '☐'}
                                </span>
                                <span>{sub.title}</span>
                              </li>
                            ))}
                          </ul>
                        ) : null}

                        {doc.notes.length > 0 ? (
                          <div className="eno-chrono-notes">
                            {doc.notes.map(note => (
                              <div key={note.id} className="eno-chrono-note">
                                <strong>{note.author}</strong>
                                {note.timestamp ? (
                                  <time>
                                    {formatTaskTime(note.timestamp) ||
                                      note.timestamp}
                                  </time>
                                ) : null}
                                <span>{note.text}</span>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </section>
                  );
                })}
            </div>
          </article>
        ) : !selectedTask ? (
          <div className="eno-empty">
            <p>
              {t(language, '暂无工程任务记录。', 'No engineering tasks yet.')}
            </p>
            <button
              type="button"
              className="eno-quiet-link is-strong"
              onClick={() => {
                setSwitcherOpen(true);
                setCreating(true);
              }}
            >
              + {t(language, '新建任务文档', 'New task')}
            </button>
          </div>
        ) : (
          <article className="eno-doc">
            {/* Document H1 Title */}
            {editingTitle ? (
              <input
                type="text"
                className="eno-title-input"
                autoFocus
                value={titleDraft}
                onChange={e => setTitleDraft(e.currentTarget.value)}
                onBlur={() => {
                  const next = titleDraft.trim();
                  setEditingTitle(false);
                  if (next && next !== selectedTask.title) {
                    void persistPatch(selectedTask, {title: next});
                  }
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') setEditingTitle(false);
                }}
              />
            ) : (
              <h1
                className="eno-title"
                onClick={() => {
                  setTitleDraft(selectedTask.title);
                  setEditingTitle(true);
                }}
              >
                {selectedTask.title}
              </h1>
            )}

            {/* Properties — Single Vertical Column, Zero Boxes/Borders */}
            <section
              className="eno-section"
              aria-label={t(language, '属性', 'Properties')}
            >
              <h2 className="eno-section-title">
                {t(language, '属性', 'Properties')}
              </h2>

              <dl className="eno-props">
                <div className="eno-prop-row">
                  <dt>{t(language, '状态', 'Status')}</dt>
                  <dd>
                    <StatusGlyph status={selectedTask.status} />
                    <select
                      className="eno-bare-select"
                      aria-label={t(language, '状态', 'Status')}
                      value={selectedTask.status}
                      onChange={e =>
                        void persistPatch(selectedTask, {
                          status: e.currentTarget
                            .value as EngineeringTaskStatus,
                        })
                      }
                    >
                      {STATUS_OPTIONS.map(opt => (
                        <option key={opt.value} value={opt.value}>
                          {t(language, opt.zh, opt.en)}
                        </option>
                      ))}
                    </select>
                  </dd>
                </div>

                <div className="eno-prop-row">
                  <dt>{t(language, '优先级', 'Priority')}</dt>
                  <dd>
                    <PriorityGlyph priority={selectedTask.priority} />
                    <select
                      className="eno-bare-select"
                      aria-label={t(language, '优先级', 'Priority')}
                      value={selectedTask.priority}
                      onChange={e =>
                        void persistPatch(selectedTask, {
                          priority: e.currentTarget
                            .value as EngineeringTaskPriority,
                        })
                      }
                    >
                      {PRIORITY_OPTIONS.map(opt => (
                        <option key={opt.value} value={opt.value}>
                          {t(language, opt.zh, opt.en)}
                        </option>
                      ))}
                    </select>
                  </dd>
                </div>

                <div className="eno-prop-row">
                  <dt>{t(language, '负责人', 'Assignee')}</dt>
                  <dd>
                    {liveExec && (
                      <>
                        <span className="eno-avatar">
                          <AgentBrandIcon
                            kernelId={normalizeVendorBrand(liveExec.vendor)}
                            theme={theme}
                            size={14}
                          />
                        </span>
                        <span>{liveExec.agentName}</span>
                      </>
                    )}
                  </dd>
                </div>

                <div className="eno-prop-row">
                  <dt>{t(language, '发起人', 'Reporter')}</dt>
                  <dd>
                    <span className="eno-avatar">
                      <AgentBrandIcon
                        kernelId="master"
                        theme={theme}
                        size={14}
                      />
                    </span>
                    <span>管家</span>
                  </dd>
                </div>

                <div className="eno-prop-row">
                  <dt>
                    {scopePaths.length > 0
                      ? t(language, '写域文件', 'Scope')
                      : t(language, '更新时间', 'Updated')}
                  </dt>
                  <dd>
                    <span className="eno-prop-plain">
                      {scopePaths.length > 0
                        ? scopePaths.join(', ')
                        : formatTaskTime(selectedTask.updatedAt)}
                    </span>
                  </dd>
                </div>

                <div className="eno-prop-row">
                  <dt>{t(language, '所属项目', 'Project')}</dt>
                  <dd>
                    <FolderGlyph />
                    <span>
                      {cleanRepo || t(language, '当前工作区', 'Workspace')}
                    </span>
                  </dd>
                </div>
              </dl>
            </section>

            {/* Activity — Exact Enobase Hairline Timeline + Quiet Quote Box + Live AI Footer */}
            <section
              className="eno-section eno-activity-section"
              data-testid="living-task-activity"
              aria-label={t(language, '动态', 'Activity')}
            >
              <h2 className="eno-section-title">
                {t(language, '动态', 'Activity')}
              </h2>

              <ol className="eno-timeline">
                {activityRows.map(row => (
                  <li key={row.id} className="eno-tl-item">
                    <span className="eno-tl-glyph" aria-hidden="true">
                      {row.glyph}
                    </span>
                    <div className="eno-tl-content">
                      <div className="eno-tl-line">
                        <strong>{row.actor}</strong>
                        <span className="eno-tl-verb">{row.verb}</span>
                        {row.dateLabel && (
                          <time className="eno-tl-time">{row.dateLabel}</time>
                        )}
                      </div>
                      {row.comment && (
                        <div className="eno-tl-comment">
                          <MpMarkdown text={row.comment} />
                        </div>
                      )}
                    </div>
                  </li>
                ))}

                {/* Whisper-quiet live footer matching Enobase "Suggesting tasks related to this record..." */}
                <li className="eno-tl-item is-ai-footer">
                  <span className="eno-tl-glyph" aria-hidden="true">
                    <AiBotPulseGlyph />
                  </span>
                  <div className="eno-tl-content">
                    <div className="eno-tl-ai-text">{liveFooterText}</div>
                  </div>
                </li>
              </ol>
            </section>
          </article>
        )}
      </main>
    </section>
  );
}
