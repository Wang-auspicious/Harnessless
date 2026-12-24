import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from 'react';
import {getEffectiveTaskPaths} from '../../../../main/orchestration/task-conflict-detector.ts';
import type {ParsedTasksMdResult} from '../../../../main/orchestration/spec-task-graph.ts';
import type {
  CollabPostRecord,
  UnifiedThreadProjection,
} from '../../api/v4-types.ts';
import type {
  EngineeringTaskPriority,
  EngineeringTaskProject,
  EngineeringTaskRecord,
  EngineeringTaskStatus,
} from '../../../../shared/workspace-suite-types.ts';
import type {SessionPlanView} from '../../../../shared/session-plan-types.ts';
import {v4Api, v4Fetch} from '../../api/v4-client.ts';
import {
  createTask,
  deleteTask,
  dispatchTask,
  fetchTasks,
  updateTask,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {BotAvatar} from './bots/BotAvatar.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {cleanTaskRepoName, isRoutineChatThreadTask} from './livingTaskModel.ts';
import type {DrawerTaskItem} from './CenterEdgeTaskDrawer.tsx';
import {
  buildMissionDocument,
  type LiveCheckpointEventItem,
  type MissionActivityEntry,
  type MissionStatusKind,
} from './missionTimelineModel.ts';
import './engineering-tasks.css';

export interface TaskViewBotProfile {
  readonly id?: string;
  readonly name?: string;
  readonly avatar?: string | null;
  readonly avatarColor?: string | null;
  readonly avatarOutfit?: string | null;
}

export interface TaskFlowJumpTarget {
  readonly task?: DrawerTaskItem;
  readonly flowNodeId?: string;
  readonly checkpointId?: string;
}

export interface TaskConversationJumpTarget {
  readonly threadId?: string;
  readonly postId?: string;
  readonly channelId?: string;
  readonly parentPostId?: string;
}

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
  readonly workspaceName?: string;
  readonly sessionCreatedAt?: string;
  readonly sessionUpdatedAt?: string;
  readonly sessionPosts?: readonly CollabPostRecord[];
  readonly bots?: readonly TaskViewBotProfile[];
  readonly onOpenTaskFlow?: (
    sessionId: string,
    target?: TaskFlowJumpTarget,
  ) => void;
  readonly onOpenTaskConversation?: (
    sessionId: string,
    target?: TaskConversationJumpTarget,
  ) => void;
}

interface ExecutionFlowSummaryResponse {
  readonly parsedTasksMd?: ParsedTasksMdResult | null;
  readonly plan?: SessionPlanView | null;
  readonly checkpoints?: readonly LiveCheckpointEventItem[] | null;
}

const STATUS_OPTIONS: readonly {
  readonly value: EngineeringTaskStatus;
  readonly zh: string;
  readonly en: string;
}[] = [
  {value: 'open', zh: '待开始', en: 'Open'},
  {value: 'in_review', zh: '验收中', en: 'In review'},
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

/* ---------------- Crisp Minimal Vector Glyphs ---------------- */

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
}: {
  readonly status: MissionStatusKind;
}): ReactElement {
  if (status === 'done') {
    return (
      <svg
        className="eno-icon is-done"
        width="16"
        height="16"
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
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.4" />
        <path
          d="M8 5v3.5M8 10.9h.01"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (status === 'in_progress') {
    return (
      <svg
        className="eno-icon is-progress"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle
          cx="8"
          cy="8"
          r="6.2"
          stroke="currentColor"
          strokeWidth="1.35"
        />
        <path d="M8 3.6a4.4 4.4 0 0 1 0 8.8V3.6Z" fill="currentColor" />
      </svg>
    );
  }
  if (status === 'in_review') {
    return (
      <svg
        className="eno-icon is-review"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle
          cx="8"
          cy="8"
          r="6.2"
          stroke="currentColor"
          strokeWidth="1.35"
        />
        <path d="M8 3.6a4.4 4.4 0 1 1-4.4 4.4H8V3.6Z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg
      className="eno-icon is-open"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="8"
        cy="8"
        r="6.2"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeDasharray="2.6 2.1"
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
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <rect x="2" y="2" width="12" height="12" rx="3.2" fill="currentColor" />
      <path
        d="M8 4.8v4.1M8 11.1h.01"
        stroke="#ffffff"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  );
}

function FolderGlyph(): ReactElement {
  return (
    <svg
      className="eno-icon is-muted"
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M2.2 4.6a1.4 1.4 0 0 1 1.4-1.4h2.7l1.3 1.5h4.8a1.4 1.4 0 0 1 1.4 1.4v5.3a1.4 1.4 0 0 1-1.4 1.4H3.6a1.4 1.4 0 0 1-1.4-1.4V4.6Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PersonOutlineGlyph(): ReactElement {
  return (
    <svg
      className="eno-icon is-muted"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="8" cy="5.4" r="2.4" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M3.6 13.1c.55-2.25 2.15-3.45 4.4-3.45s3.85 1.2 4.4 3.45"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

function AiBotPulseGlyph(): ReactElement {
  return (
    <svg
      className="eno-icon is-ai-muted"
      width="17"
      height="17"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2.6"
        width="12"
        height="10.8"
        rx="4.2"
        fill="currentColor"
      />
      <path
        d="M6.4 6.7v2.4M9.6 6.7v2.4"
        stroke="var(--eno-bg)"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

function resolveBotProfile(
  bots: readonly TaskViewBotProfile[],
  actorName: string,
  actorBotId?: string,
): TaskViewBotProfile | undefined {
  if (!bots.length) return undefined;
  const cleanId = (actorBotId ?? '').trim().toLowerCase();
  const cleanName = actorName.trim().toLowerCase();
  return bots.find(b => {
    const id = (b.id ?? '').toLowerCase();
    const name = (b.name ?? '').toLowerCase();
    if (cleanId && id === cleanId) return true;
    if (cleanName && (name === cleanName || cleanName.includes(name))) {
      return true;
    }
    if (
      (cleanName.includes('管家') || cleanName === 'chief') &&
      id === 'chief'
    ) {
      return true;
    }
    return false;
  });
}

function ActorAvatar({
  actorName,
  actorBotId,
  actorVendor,
  bots,
  theme,
}: {
  readonly actorName: string;
  readonly actorBotId?: string;
  readonly actorVendor?: string;
  readonly bots: readonly TaskViewBotProfile[];
  readonly theme: 'light' | 'dark';
}): ReactElement {
  const matched = resolveBotProfile(bots, actorName, actorBotId);
  if (matched) {
    return (
      <span className="eno-avatar">
        <BotAvatar
          avatar={matched.avatar}
          avatarColor={matched.avatarColor}
          avatarOutfit={matched.avatarOutfit}
          name={matched.name}
          size={20}
          rounded="circle"
        />
      </span>
    );
  }
  const kernelId =
    actorVendor === 'master' || actorName === '管家' || actorName === 'Chief'
      ? 'master'
      : actorName === '你' || actorName === 'You'
        ? 'human'
        : normalizeVendorBrand(actorVendor);
  return (
    <span className="eno-avatar">
      <AgentBrandIcon kernelId={kernelId} theme={theme} size={14} />
    </span>
  );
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
  workspaceName,
  sessionCreatedAt,
  sessionUpdatedAt,
  sessionPosts = [],
  bots = [],
  onOpenTaskConversation,
}: EngineeringTasksViewProps): ReactElement {
  const [records, setTasks] = useState<EngineeringTaskRecord[]>(() =>
    initialTasks ? [...initialTasks] : [],
  );
  const [projects, setProjects] = useState<EngineeringTaskProject[]>([]);
  const [selectedSheetId, setSelectedSheetId] = useState<string | null>(
    taskId ?? null,
  );
  const [liveSessionPlan, setLiveSessionPlan] =
    useState<SessionPlanView | null>(sessionPlan ?? null);
  const [liveParsedTasksMd, setLiveParsedTasksMd] =
    useState<ParsedTasksMdResult | null>(null);
  const [liveCheckpoints, setLiveCheckpoints] = useState<
    readonly LiveCheckpointEventItem[]
  >([]);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [showRoutine, setShowRoutine] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const activeRequests = useRef(new Set<string>());
  const switcherRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLElement>(null);
  const seenActivityIdsRef = useRef<{
    missionId: string;
    mountedAt: number;
    ids: Set<string>;
    hydrated: boolean;
  }>({missionId: '', mountedAt: 0, ids: new Set(), hydrated: false});

  useEffect(() => {
    setLiveSessionPlan(sessionPlan ?? null);
  }, [sessionPlan]);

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

  const refreshLiveExecutionFlow = useCallback(async () => {
    if (!activeSessionId || initialTasks) return;
    try {
      const res = await v4Fetch<ExecutionFlowSummaryResponse>(
        `/api/v4/sessions/${encodeURIComponent(activeSessionId)}/execution-flow`,
      );
      if (res && typeof res === 'object') {
        if (res.parsedTasksMd) {
          setLiveParsedTasksMd(res.parsedTasksMd);
        }
        if (res.plan) {
          setLiveSessionPlan(res.plan);
        }
        if (Array.isArray(res.checkpoints)) {
          setLiveCheckpoints(res.checkpoints);
        }
      }
    } catch {
      /* execution-flow endpoint optional in isolated test shells */
    }
  }, [activeSessionId, initialTasks]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  useEffect(() => {
    setLiveParsedTasksMd(null);
    setLiveCheckpoints([]);
    void refreshLiveExecutionFlow();
  }, [activeSessionId, refreshLiveExecutionFlow]);

  // Real-time SSE live stream subscription so activity rows blur-reveal live as work happens
  useEffect(() => {
    if (initialTasks) return;
    let unsubscribe: (() => void) | null = null;
    try {
      unsubscribe = v4Api.subscribeEvents(ev => {
        if (
          activeSessionId &&
          ev.sessionId &&
          ev.sessionId !== activeSessionId
        ) {
          return;
        }
        if (ev.type === 'session.plan.updated' && ev.plan) {
          setLiveSessionPlan(ev.plan);
          void loadTasks();
          return;
        }
        if (
          ev.type === 'spec_flow_updated' ||
          ev.type === 'spec.flow.updated'
        ) {
          const payload =
            ev.payload && typeof ev.payload === 'object'
              ? (ev.payload as {
                  readonly parsedTasks?: ParsedTasksMdResult;
                  readonly parsedTasksMd?: ParsedTasksMdResult;
                })
              : null;
          const directParsed = payload?.parsedTasks ?? payload?.parsedTasksMd;
          if (directParsed && Array.isArray(directParsed.tasks)) {
            setLiveParsedTasksMd(directParsed);
          }
          void refreshLiveExecutionFlow();
          return;
        }
        if (ev.type === 'checkpoint.rewound') {
          const cpEvent = ev as unknown as {
            readonly checkpointId?: string;
            readonly rewoundAt?: string;
          };
          const cpId =
            typeof cpEvent.checkpointId === 'string'
              ? cpEvent.checkpointId
              : '';
          if (cpId) {
            setLiveCheckpoints(prev => [
              ...prev,
              {
                checkpointId: cpId,
                rewoundAt:
                  typeof cpEvent.rewoundAt === 'string'
                    ? cpEvent.rewoundAt
                    : new Date().toISOString(),
              },
            ]);
          }
          void refreshLiveExecutionFlow();
          void loadTasks();
          return;
        }
        if (
          ev.type === 'thread.updated' ||
          ev.type === 'post.created' ||
          ev.type === 'execution_ledger_updated'
        ) {
          void loadTasks();
        }
      });
    } catch {
      /* SSE unavailable in unit shell */
    }

    const onCustomSpecFlow = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          readonly sessionId?: string;
          readonly parsedTasks?: ParsedTasksMdResult;
        }>
      ).detail;
      if (
        activeSessionId &&
        detail?.sessionId &&
        detail.sessionId !== activeSessionId
      ) {
        return;
      }
      if (detail?.parsedTasks && Array.isArray(detail.parsedTasks.tasks)) {
        setLiveParsedTasksMd(detail.parsedTasks);
      }
      void refreshLiveExecutionFlow();
      void loadTasks();
    };
    window.addEventListener('harnessless:spec-flow-updated', onCustomSpecFlow);

    return () => {
      unsubscribe?.();
      window.removeEventListener(
        'harnessless:spec-flow-updated',
        onCustomSpecFlow,
      );
    };
  }, [activeSessionId, initialTasks, loadTasks, refreshLiveExecutionFlow]);

  useEffect(() => {
    if (taskId) setSelectedSheetId(taskId);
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

  const effectivePlan = useMemo(() => {
    const candidate = liveSessionPlan ?? sessionPlan ?? null;
    if (
      candidate &&
      (!activeSessionId || candidate.sessionId === activeSessionId) &&
      (candidate.totalCount > 0 || candidate.phases.length > 0)
    ) {
      return candidate;
    }
    return null;
  }, [liveSessionPlan, sessionPlan, activeSessionId]);

  const tasks = useMemo(() => {
    const progress = new Map(
      effectivePlan?.phases.flatMap(phase =>
        phase.tasks
          .filter(tk => tk.bindingId)
          .map(tk => [tk.bindingId, tk] as const),
      ),
    );
    return records.map((task): EngineeringTaskRecord => {
      const item = progress.get(task.id);
      if (
        !item ||
        task.sessionId !== effectivePlan?.sessionId ||
        task.linkedEntityType !== 'change_spec' ||
        task.linkedEntityId !== effectivePlan?.changeId ||
        task.dispatchRun ||
        task.status === 'blocked' ||
        task.status === 'done'
      ) {
        return task;
      }
      if (item.status === 'completed') return {...task, status: 'done'};
      if (item.status === 'blocked' || item.status === 'in_review') {
        return {...task, status: item.status};
      }
      if (item.status === 'failed') return {...task, dispatchStatus: 'failed'};
      if (item.status === 'in_progress') {
        return {...task, dispatchStatus: 'running'};
      }
      return task;
    });
  }, [records, effectivePlan]);

  const hasActiveDispatch =
    tasks.some(isDispatchActive) ||
    liveThreads.some(
      th =>
        (!activeSessionId || th.sessionId === activeSessionId) &&
        (th.status === 'running' || th.status === 'starting'),
    );

  useEffect(() => {
    if (!hasActiveDispatch || initialTasks) return;
    const timer = window.setInterval(() => {
      void loadTasks();
      void refreshLiveExecutionFlow();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasActiveDispatch, loadTasks, refreshLiveExecutionFlow, initialTasks]);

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

  // Group records into complete mission sheets (never fragmenting a large mission into tiny subtask pages)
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

  const hasLiveMission = Boolean(
    effectivePlan || (liveParsedTasksMd && liveParsedTasksMd.tasks.length > 0),
  );
  const showingActiveMission = Boolean(hasLiveMission && !selectedSheetId);
  const effectiveSelectedId = showingActiveMission
    ? undefined
    : selectedSheetId &&
        (sheets.has(selectedSheetId) ||
          tasks.some(tk => tk.id === selectedSheetId))
      ? selectedSheetId
      : sheets.keys().next().value;
  const activeSheet = effectiveSelectedId
    ? sheets.get(effectiveSelectedId)
    : undefined;
  const standaloneTask =
    !showingActiveMission && !activeSheet?.isGroup
      ? (tasks.find(tk => tk.id === effectiveSelectedId) ?? null)
      : null;

  const langShort: 'zh' | 'en' = language.startsWith('en') ? 'en' : 'zh';

  const mission = useMemo(() => {
    if (showingActiveMission) {
      const matchingMembers = activeSessionId
        ? visibleTasks.filter(tk => tk.sessionId === activeSessionId)
        : visibleTasks;
      return buildMissionDocument({
        language: langShort,
        sessionId: activeSessionId,
        projectTitle,
        workspaceName,
        sessionCreatedAt,
        sessionUpdatedAt,
        sessionPlan: effectivePlan,
        parsedTasksMd: liveParsedTasksMd,
        groupMembers: matchingMembers,
        liveThreads,
        sessionPosts,
        checkpoints: liveCheckpoints,
      });
    }
    if (activeSheet?.isGroup) {
      const groupSessionId =
        activeSheet.members[0]?.sessionId ?? activeSessionId ?? null;
      return buildMissionDocument({
        language: langShort,
        sessionId: groupSessionId,
        projectTitle: activeSheet.title,
        workspaceName,
        sessionCreatedAt,
        sessionUpdatedAt,
        sessionPlan:
          effectivePlan && effectivePlan.sessionId === groupSessionId
            ? effectivePlan
            : null,
        parsedTasksMd:
          groupSessionId === activeSessionId ? liveParsedTasksMd : null,
        groupTitle: activeSheet.title,
        groupMembers: activeSheet.members,
        liveThreads,
        sessionPosts: groupSessionId === activeSessionId ? sessionPosts : [],
        checkpoints: groupSessionId === activeSessionId ? liveCheckpoints : [],
      });
    }
    if (standaloneTask) {
      return buildMissionDocument({
        language: langShort,
        sessionId: standaloneTask.sessionId,
        workspaceName,
        standaloneTask,
        liveThreads,
      });
    }
    return null;
  }, [
    showingActiveMission,
    activeSheet,
    standaloneTask,
    langShort,
    activeSessionId,
    projectTitle,
    workspaceName,
    sessionCreatedAt,
    sessionUpdatedAt,
    effectivePlan,
    liveParsedTasksMd,
    visibleTasks,
    liveThreads,
    sessionPosts,
    liveCheckpoints,
  ]);

  useEffect(() => {
    setEditingTitle(false);
  }, [mission?.id]);

  useEffect(() => {
    onQuickChatRecordChange?.(
      mission ? {id: mission.id, title: mission.title} : null,
    );
    return () => onQuickChatRecordChange?.(null);
  }, [onQuickChatRecordChange, mission]);

  // Compute smooth entrance stagger on initial mount/switch, and instant 0ms live blur-in for newly arriving SSE events
  const rowDelays = useMemo(() => {
    const delays = new Map<string, number>();
    if (!mission) return delays;
    const tracker = seenActivityIdsRef.current;
    const isNewMission = tracker.missionId !== mission.id;
    let freshCount = 0;
    mission.activities.forEach((row, idx) => {
      if (isNewMission || !tracker.hydrated) {
        const delayMs =
          idx < 8 ? idx * 150 : Math.min(1200 + (idx - 8) * 50, 1750);
        delays.set(row.id, delayMs);
      } else if (!tracker.ids.has(row.id)) {
        delays.set(row.id, freshCount * 130);
        freshCount += 1;
      } else {
        delays.set(row.id, 0);
      }
    });
    return delays;
  }, [mission]);

  useEffect(() => {
    if (!mission) return;
    const tracker = seenActivityIdsRef.current;
    const isNewMission = tracker.missionId !== mission.id;
    const now = Date.now();
    const settledAfterHydration =
      !isNewMission && tracker.hydrated && now - tracker.mountedAt > 1200;
    const hadNewLiveItem =
      settledAfterHydration &&
      mission.activities.some(row => !tracker.ids.has(row.id));

    if (isNewMission) {
      tracker.mountedAt = now;
      if (canvasRef.current) {
        canvasRef.current.scrollTop = 0;
      }
    }
    tracker.missionId = mission.id;
    tracker.hydrated = true;
    tracker.ids = new Set(mission.activities.map(r => r.id));

    if (hadNewLiveItem && canvasRef.current) {
      const el = canvasRef.current;
      const overflowing = el.scrollHeight > el.clientHeight + 24;
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 180;
      if (overflowing && nearBottom) {
        el.scrollTo({top: el.scrollHeight, behavior: 'smooth'});
      }
    }
  }, [mission]);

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
      setSelectedSheetId(created.id);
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
    setSelectedSheetId(res.task.id);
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
    if (selectedSheetId === task.id) setSelectedSheetId(null);
    setSwitcherOpen(false);
  };

  const renderActivityGlyph = (row: MissionActivityEntry): ReactElement => {
    if (row.kind === 'priority') {
      return <PriorityGlyph priority={row.priority ?? 'high'} />;
    }
    if (row.kind === 'assigned') {
      return <PersonOutlineGlyph />;
    }
    if (row.kind === 'status' || row.kind === 'checkpoint') {
      return <StatusGlyph status={row.statusKind ?? 'in_progress'} />;
    }
    return (
      <ActorAvatar
        actorName={row.actor}
        actorBotId={row.actorBotId}
        actorVendor={row.actorVendor}
        bots={bots}
        theme={theme}
      />
    );
  };

  const editableTask = mission?.editableTask ?? null;
  const tailDelayMs = mission
    ? Math.min((mission.activities.length || 1) * 150, 1400)
    : 150;
  const switcherTotalCount = sheets.size + (hasLiveMission ? 1 : 0);

  return (
    <section className="eno-task-page" data-testid="engineering-tasks-view">
      {/* Seamless Top Breadcrumb Bar */}
      <header className="eno-topbar">
        <div className="eno-breadcrumb" ref={switcherRef}>
          <button
            type="button"
            className="eno-crumb-trigger"
            aria-expanded={switcherOpen}
            onClick={() => setSwitcherOpen(v => !v)}
          >
            <TaskDocGlyph />
            <span>{t(language, '任务', 'Tasks')}</span>
            {switcherTotalCount > 1 && (
              <span className="eno-crumb-count">{switcherTotalCount}</span>
            )}
          </button>

          {mission && (
            <>
              <span className="eno-crumb-sep">/</span>
              <span className="eno-crumb-title" title={mission.title}>
                {mission.title}
              </span>
            </>
          )}

          {switcherOpen && (
            <div className="eno-switcher-menu" role="menu">
              <div className="eno-switcher-list">
                {hasLiveMission && (
                  <button
                    type="button"
                    role="menuitem"
                    className={`eno-switcher-item${showingActiveMission ? ' is-active' : ''}`}
                    onClick={() => {
                      setSelectedSheetId(null);
                      setSwitcherOpen(false);
                    }}
                  >
                    <StatusGlyph
                      status={
                        mission && showingActiveMission
                          ? mission.properties.status
                          : 'in_progress'
                      }
                    />
                    <span className="eno-switcher-title">
                      {projectTitle ||
                        effectivePlan?.changeId ||
                        t(language, '当前研发大任务', 'Active Mission')}
                    </span>
                    {effectivePlan && effectivePlan.totalCount > 0 && (
                      <span className="eno-switcher-repo">
                        {effectivePlan.completedCount}/
                        {effectivePlan.totalCount}
                      </span>
                    )}
                  </button>
                )}

                {Array.from(sheets.values()).map(sheet => {
                  const tk = sheet.members[0]!;
                  const active =
                    !showingActiveMission && sheet.id === effectiveSelectedId;
                  const repo = cleanTaskRepoName(tk.repoLabel);
                  const statusKind: MissionStatusKind = isDispatchActive(tk)
                    ? 'in_progress'
                    : tk.status === 'done'
                      ? 'done'
                      : tk.status === 'in_review'
                        ? 'in_review'
                        : tk.status === 'blocked'
                          ? 'blocked'
                          : 'open';
                  return (
                    <button
                      key={sheet.id}
                      type="button"
                      role="menuitem"
                      className={`eno-switcher-item${active ? ' is-active' : ''}`}
                      onClick={() => {
                        setSelectedSheetId(sheet.id);
                        setSwitcherOpen(false);
                      }}
                    >
                      <StatusGlyph status={statusKind} />
                      <span className="eno-switcher-title">{sheet.title}</span>
                      {repo && (
                        <span className="eno-switcher-repo">{repo}</span>
                      )}
                    </button>
                  );
                })}

                {!hasLiveMission && visibleTasks.length === 0 && (
                  <div className="eno-switcher-empty">
                    {t(language, '暂无工程任务', 'No tasks yet')}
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
                        '输入大任务标题并回车…',
                        'Mission title…',
                      )}
                    />
                  </form>
                ) : (
                  <button
                    type="button"
                    className="eno-switcher-action"
                    onClick={() => setCreating(true)}
                  >
                    + {t(language, '新建任务', 'New task')}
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
                          `隐藏 ${routineCount} 条常规回执`,
                          `Hide ${routineCount} routine threads`,
                        )
                      : t(
                          language,
                          `显示 ${routineCount} 条常规回执`,
                          `Show ${routineCount} routine threads`,
                        )}
                  </button>
                )}

                {editableTask && (
                  <button
                    type="button"
                    className="eno-switcher-action is-danger"
                    onClick={() => void handleDelete(editableTask)}
                  >
                    {t(language, '删除当前任务', 'Delete current task')}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="eno-topbar-quiet">
          {editableTask && !isDispatchActive(editableTask) && !initialTasks && (
            <button
              type="button"
              className="eno-quiet-link"
              onClick={() => void handleDispatch(editableTask)}
            >
              {t(language, '运行', 'Run')}
            </button>
          )}
          {mission?.sessionId && onOpenTaskFlow && (
            <button
              type="button"
              className="eno-quiet-link"
              onClick={() => onOpenTaskFlow(mission.sessionId!)}
            >
              Flow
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

      {/* Single Unified Living Mission Document Canvas */}
      <main
        className="eno-canvas"
        ref={canvasRef}
        data-testid="living-task-document"
      >
        {!mission ? (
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
              + {t(language, '新建任务', 'New task')}
            </button>
          </div>
        ) : (
          <article className="eno-doc" key={mission.id}>
            {/* H1 Large Task Title */}
            {editableTask && editingTitle ? (
              <input
                type="text"
                className="eno-title-input"
                autoFocus
                value={titleDraft}
                onChange={e => setTitleDraft(e.currentTarget.value)}
                onBlur={() => {
                  const next = titleDraft.trim();
                  setEditingTitle(false);
                  if (next && next !== editableTask.title) {
                    void persistPatch(editableTask, {title: next});
                  }
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') setEditingTitle(false);
                }}
              />
            ) : (
              <h1
                className={`eno-title${editableTask ? ' is-editable' : ''}`}
                onClick={() => {
                  if (!editableTask) return;
                  setTitleDraft(editableTask.title);
                  setEditingTitle(true);
                }}
              >
                {mission.title}
              </h1>
            )}

            {/* Properties — Clean Borderless Vertical Key-Value Table */}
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
                    <StatusGlyph status={mission.properties.status} />
                    {editableTask ? (
                      <select
                        className="eno-bare-select"
                        aria-label={t(language, '状态', 'Status')}
                        value={editableTask.status}
                        onChange={e =>
                          void persistPatch(editableTask, {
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
                    ) : (
                      <span>{mission.properties.statusLabel}</span>
                    )}
                  </dd>
                </div>

                <div className="eno-prop-row">
                  <dt>{t(language, '优先级', 'Priority')}</dt>
                  <dd>
                    <PriorityGlyph priority={mission.properties.priority} />
                    {editableTask ? (
                      <select
                        className="eno-bare-select"
                        aria-label={t(language, '优先级', 'Priority')}
                        value={editableTask.priority}
                        onChange={e =>
                          void persistPatch(editableTask, {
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
                    ) : (
                      <span>{mission.properties.priorityLabel}</span>
                    )}
                  </dd>
                </div>

                <div className="eno-prop-row">
                  <dt>{t(language, '负责人', 'Assignee')}</dt>
                  <dd>
                    <ActorAvatar
                      actorName={mission.properties.assignee}
                      actorVendor={mission.properties.assigneeVendor}
                      bots={bots}
                      theme={theme}
                    />
                    <span className="eno-prop-plain">
                      {mission.properties.assignee}
                    </span>
                  </dd>
                </div>

                <div className="eno-prop-row">
                  <dt>{t(language, '发起人', 'Reporter')}</dt>
                  <dd>
                    <ActorAvatar
                      actorName={mission.properties.reporter}
                      actorBotId="chief"
                      actorVendor="master"
                      bots={bots}
                      theme={theme}
                    />
                    <span>{mission.properties.reporter}</span>
                  </dd>
                </div>

                <div className="eno-prop-row">
                  <dt>{t(language, '最近更新', 'Updated')}</dt>
                  <dd>
                    <span className="eno-prop-plain">
                      {mission.properties.dateLabel || '—'}
                    </span>
                  </dd>
                </div>

                <div className="eno-prop-row">
                  <dt>{t(language, '所属项目', 'Project')}</dt>
                  <dd>
                    <FolderGlyph />
                    <span className="eno-prop-plain">
                      {mission.properties.projectLabel}
                    </span>
                  </dd>
                </div>
              </dl>
            </section>

            {/* Activity — Complete Large Task Living Vertical Timeline */}
            <section
              className="eno-section eno-activity-section"
              data-testid="living-task-activity"
              aria-label={t(language, '动态', 'Activity')}
            >
              <h2 className="eno-section-title">
                {t(language, '动态', 'Activity')}
              </h2>

              <ol className="eno-timeline">
                {mission.activities.map(row => {
                  const delayMs = rowDelays.get(row.id) ?? 0;
                  const itemStyle = {
                    '--eno-enter-delay': `${delayMs}ms`,
                  } as CSSProperties;
                  const targetSid = row.sessionId ?? mission.sessionId ?? null;
                  const canJumpFlow = Boolean(
                    targetSid &&
                    onOpenTaskFlow &&
                    (row.flowTask || row.flowNodeId || row.checkpointId),
                  );
                  const canJumpChat = Boolean(
                    targetSid &&
                    onOpenTaskConversation &&
                    (row.threadId ||
                      row.postId ||
                      row.flowTask ||
                      row.flowNodeId ||
                      row.kind === 'comment' ||
                      row.kind === 'created'),
                  );
                  const handleJumpFlow = () => {
                    if (!targetSid || !onOpenTaskFlow) return;
                    onOpenTaskFlow(targetSid, {
                      task: row.flowTask,
                      flowNodeId: row.flowNodeId,
                      checkpointId: row.checkpointId,
                    });
                  };
                  const handleJumpChat = () => {
                    if (!targetSid || !onOpenTaskConversation) return;
                    onOpenTaskConversation(targetSid, {
                      threadId: row.threadId,
                      postId: row.postId,
                      channelId: row.channelId,
                      parentPostId: row.parentPostId,
                    });
                  };
                  return (
                    <li
                      key={row.id}
                      className="eno-tl-item"
                      style={itemStyle}
                      data-testid={`mission-activity-${row.id}`}
                    >
                      <span className="eno-tl-glyph" aria-hidden="true">
                        {renderActivityGlyph(row)}
                      </span>
                      <div className="eno-tl-content">
                        <div className="eno-tl-line">
                          <strong>{row.actor}</strong>
                          <span className="eno-tl-verb">{row.verb}</span>
                          {row.dateLabel && (
                            <time className="eno-tl-time">{row.dateLabel}</time>
                          )}
                          {canJumpChat || canJumpFlow ? (
                            <span className="eno-tl-jumps">
                              {canJumpChat ? (
                                <button
                                  type="button"
                                  className="eno-tl-jump-link"
                                  data-testid={`mission-jump-chat-${row.id}`}
                                  onClick={handleJumpChat}
                                >
                                  {t(language, '对话', 'Chat')}
                                </button>
                              ) : null}
                              {canJumpFlow ? (
                                <button
                                  type="button"
                                  className="eno-tl-jump-link"
                                  data-testid={`mission-jump-flow-${row.id}`}
                                  onClick={handleJumpFlow}
                                >
                                  Flow
                                </button>
                              ) : null}
                            </span>
                          ) : null}
                        </div>
                        {row.comment && (
                          <div
                            className={`eno-tl-comment${canJumpChat ? ' is-clickable' : ''}`}
                            role={canJumpChat ? 'button' : undefined}
                            tabIndex={canJumpChat ? 0 : undefined}
                            title={
                              canJumpChat
                                ? t(
                                    language,
                                    '点击跳转到对应对话消息',
                                    'Open corresponding conversation',
                                  )
                                : undefined
                            }
                            onClick={canJumpChat ? handleJumpChat : undefined}
                            onKeyDown={
                              canJumpChat
                                ? e => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      handleJumpChat();
                                    }
                                  }
                                : undefined
                            }
                          >
                            <MpMarkdown text={row.comment} />
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}

                {/* Sweeping Luminous Live Status Tail */}
                <li
                  className="eno-tl-item is-ai-footer"
                  style={
                    {'--eno-enter-delay': `${tailDelayMs}ms`} as CSSProperties
                  }
                  data-testid="mission-live-shimmer"
                >
                  <span className="eno-tl-glyph" aria-hidden="true">
                    <AiBotPulseGlyph />
                  </span>
                  <div className="eno-tl-content">
                    <div className="eno-tl-ai-text">
                      {mission.liveFooterText}
                    </div>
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
