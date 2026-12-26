export const SESSION_PLAN_TASK_STATUSES = [
  'pending',
  'in_progress',
  'in_review',
  'completed',
  'blocked',
  'failed',
] as const;

export type SessionPlanTaskStatus = (typeof SESSION_PLAN_TASK_STATUSES)[number];

export type SessionPlanSource = 'journal_plan' | 'spec_tasks' | 'threads';

export interface NodeAcceptance {
  readonly previouslyPassed?: true;
  readonly canSupplement?: boolean;
  readonly waitingOn?: string;
  readonly requiresSystemCapture?: boolean;
  readonly reportFollowup?: 'authorize' | 'evidence' | 'verify' | 'test';
  readonly state:
    'ready' | 'waiting' | 'group' | 'review' | 'passed' | 'failed' | 'held';
  readonly reason: string;
  readonly problems?: readonly string[];
  readonly basis?: string;
  readonly reviewer?: string;
  readonly receipt?: string;
}

export interface SessionPlanTaskItem {
  readonly acceptance?: NodeAcceptance;
  readonly stepReview?: 'awaiting_execution' | 'batch';
  readonly reportedComplete?: boolean;
  readonly localCheck?: 'pending' | 'failed' | 'passed';
  readonly localReceipt?: string;
  readonly integratedTree?: string;
  readonly testInputs?: readonly string[];
  readonly id: string;
  readonly code: string;
  readonly parentId?: string;
  readonly title: string;
  readonly description?: string;
  readonly specFile?: string;
  readonly markdown?: string;
  readonly checkpointId?: string;
  readonly stale?: boolean;
  readonly amendedFrom?: string;
  readonly reqIds?: readonly string[];
  readonly fileScope?: readonly string[];
  readonly verifyCommand?: string;
  readonly deps?: readonly string[];
  readonly phaseId: string;
  readonly phaseTitle: string;
  readonly status: SessionPlanTaskStatus;
  readonly bindingId?: string;
  readonly workflowId?: string;
  readonly batchRecovery?: {
    readonly key: string;
    readonly before: number;
    readonly remaining: number;
    readonly evidenceId: string;
    readonly causes: readonly string[];
    readonly causesAt?: number;
    readonly assigned: readonly string[];
  };
  readonly writerBusy?: boolean;
  readonly stalledPostId?: string;
  readonly stalledRequests?: readonly string[];
  readonly linkedThreadId?: string;
  readonly ownerLabel?: string;
  readonly executionGroupId?: string;
  readonly updatedAt: string;
}

export interface SessionPlanPhase {
  readonly id: string;
  readonly title: string;
  readonly order: number;
  readonly tasks: readonly SessionPlanTaskItem[];
  readonly developmentCount?: number;
  readonly completedCount: number;
  readonly totalCount: number;
}

export interface SessionPlanHistoryEntry {
  readonly id: string;
  readonly turnId: string;
  readonly label: string;
  readonly phases: readonly SessionPlanPhase[];
  readonly totalCount: number;
  readonly completedCount: number;
  readonly percent: number;
  readonly updatedAt: string;
}

export interface SessionPlanView {
  readonly historicalSignoffs?: {
    readonly passed: readonly string[];
    readonly missingExecutionIdentity: readonly string[];
  };
  readonly nativeSelection?: Pick<
    import('./v4-types.ts').ConversationRunOptions,
    'cliId' | 'model' | 'thinkingLevel'
  >;
  readonly sessionId: string;
  readonly channelId: string;
  readonly revision: number;
  readonly source: SessionPlanSource;
  readonly changeId?: string;
  readonly missingTaskCards?: readonly string[];
  readonly phases: readonly SessionPlanPhase[];
  readonly authoringPhase?: SessionPlanPhase;
  readonly previousPlans?: readonly SessionPlanHistoryEntry[];
  readonly totalCount: number;
  readonly completedCount: number;
  readonly developmentCount?: number;
  readonly reviewCount?: number;
  readonly stepCount?: number;
  readonly readyCount?: number;
  readonly waitingCount?: number;
  readonly inProgressCount: number;
  readonly blockedCount: number;
  readonly failedCount: number;
  readonly percent: number;
  readonly updatedAt: string;
}

export interface SessionPlanUpdatedEvent {
  readonly type: 'session.plan.updated';
  readonly sessionId: string;
  readonly channelId: string;
  readonly plan: SessionPlanView;
}

export interface PlanUpdateTaskInput {
  readonly acceptance?: NodeAcceptance;
  readonly id?: string;
  readonly code?: string;
  readonly title?: string;
  readonly content?: string;
  readonly description?: string;
  readonly specFile?: string;
  readonly checkpointId?: string;
  readonly stale?: boolean;
  readonly amend?: boolean;
  readonly reqIds?: readonly string[];
  readonly fileScope?: readonly string[];
  readonly verifyCommand?: string;
  readonly deps?: readonly string[];
  readonly phase?: string;
  readonly phaseId?: string;
  readonly phaseTitle?: string;
  readonly status: SessionPlanTaskStatus;
  readonly linkedThreadId?: string;
  readonly ownerLabel?: string;
  readonly executionGroupId?: string;
}

export interface PlanUpdatePhaseInput {
  readonly id?: string;
  readonly title: string;
  readonly order?: number;
  readonly tasks: readonly PlanUpdateTaskInput[];
}

export interface SessionPlanSnapshotPayload {
  readonly mode?: 'replace' | 'append_phase' | 'amend';
  readonly phases?: readonly PlanUpdatePhaseInput[];
  readonly items?: readonly (PlanUpdateTaskInput & {
    readonly content: string;
    readonly status: SessionPlanTaskStatus;
  })[];
}

const MAX_PLAN_TITLE_LENGTH = 56;

function trimDanglingHighSurrogate(value: string): string {
  if (!value) return value;
  const code = value.charCodeAt(value.length - 1);
  return code >= 0xd800 && code <= 0xdbff ? value.slice(0, -1) : value;
}

export function normalizePlanTaskTitle(
  raw: string | null | undefined,
  maxLength = MAX_PLAN_TITLE_LENGTH,
): string {
  if (!raw) return '';
  const stripped = raw
    .replace(/^\s*(?:[-*+]\s+\[[ xX]\]\s*|#{1,6}\s+)/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return '';
  if (stripped.length <= maxLength) return stripped;
  const body = trimDanglingHighSurrogate(
    stripped.slice(0, Math.max(1, maxLength - 1)),
  ).trimEnd();
  return `${body}…`;
}

export function normalizePlanTaskStatus(
  raw: unknown,
): SessionPlanTaskStatus | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (
    value === 'pending' ||
    value === 'in_progress' ||
    value === 'in_review' ||
    value === 'completed' ||
    value === 'blocked' ||
    value === 'failed'
  ) {
    return value;
  }
  if (value === 'done' || value === 'passed') return 'completed';
  if (value === 'running' || value === 'active') return 'in_progress';
  return null;
}

export function isSessionPlanStep(task: SessionPlanTaskItem) {
  return !!task.parentId && /\/step-\d+$/.test(task.id);
}

export function isDevelopmentComplete(task: SessionPlanTaskItem): boolean {
  if (
    task.integratedTree &&
    task.reportedComplete &&
    !task.stale &&
    task.status === 'failed' &&
    task.acceptance?.state === 'failed'
  )
    return true;
  return (
    !task.stale &&
    task.acceptance?.state !== 'failed' &&
    (task.status === 'completed' ||
      (task.reportedComplete === true &&
        (task.status === 'pending' || task.status === 'in_review')))
  );
}

export function planTaskDotStatus(
  task: SessionPlanTaskItem,
): SessionPlanTaskStatus {
  if (isDevelopmentComplete(task)) return 'completed';
  return !task.stale &&
    (task.status === 'pending' || task.status === 'in_review') &&
    task.acceptance?.state === 'review' &&
    task.acceptance.previouslyPassed
    ? 'completed'
    : task.status;
}

export function displayedPlanProgress(plan: SessionPlanView) {
  const implementation = plan.phases.some(phase =>
    phase.tasks.some(
      task =>
        task.localCheck ||
        task.writerBusy ||
        task.reportedComplete ||
        task.integratedTree,
    ),
  );
  const drafting = !!plan.authoringPhase && !implementation;
  const current = drafting ? plan.authoringPhase! : plan;
  return {
    drafting,
    doneCount: current.developmentCount ?? current.completedCount,
    totalCount: current.totalCount,
    phases: plan.authoringPhase
      ? drafting
        ? [plan.authoringPhase, ...plan.phases]
        : [...plan.phases, plan.authoringPhase]
      : plan.phases,
  };
}

export function summarizeSessionPlan(input: {
  readonly sessionId: string;
  readonly channelId: string;
  readonly revision: number;
  readonly source: SessionPlanSource;
  readonly changeId?: string;
  readonly missingTaskCards?: readonly string[];
  readonly phases: readonly Omit<
    SessionPlanPhase,
    'completedCount' | 'totalCount'
  >[];
  readonly previousPlans?: readonly SessionPlanHistoryEntry[];
  readonly updatedAt: string;
}): SessionPlanView {
  const roots = input.phases.flatMap(phase =>
    phase.tasks.filter(task => !isSessionPlanStep(task)),
  );
  const complete = new Set(
    roots.filter(task => task.status === 'completed').map(task => task.id),
  );
  let stepCount = 0;
  let reviewCount = 0;
  let readyCount = 0;
  let waitingCount = 0;
  let totalCount = 0;
  let completedCount = 0;
  let inProgressCount = 0;
  let blockedCount = 0;
  let failedCount = 0;

  const phases: SessionPlanPhase[] = input.phases.map(phase => {
    let phaseDone = 0;
    let developmentCount = 0;
    for (const task of phase.tasks) {
      if (isSessionPlanStep(task)) {
        stepCount++;
        continue;
      }
      if (isDevelopmentComplete(task)) developmentCount++;
      if (task.status === 'pending' || task.status === 'in_review') {
        if (
          task.acceptance?.state === 'waiting' ||
          task.deps?.some(id => !complete.has(id))
        )
          waitingCount++;
        else if (
          task.status === 'in_review' ||
          task.integratedTree ||
          task.acceptance?.state === 'review'
        )
          reviewCount++;
        else readyCount++;
      }
      totalCount += 1;
      if (task.status === 'completed') {
        completedCount += 1;
        phaseDone += 1;
      } else if (task.status === 'in_progress') {
        inProgressCount += 1;
      } else if (task.status === 'blocked') {
        blockedCount += 1;
      } else if (task.status === 'failed') {
        failedCount += 1;
      }
    }
    return {
      ...phase,
      developmentCount,
      completedCount: phaseDone,
      totalCount: phase.tasks.filter(task => !isSessionPlanStep(task)).length,
    };
  });

  const percent =
    totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return {
    sessionId: input.sessionId,
    channelId: input.channelId,
    revision: input.revision,
    source: input.source,
    ...(input.changeId ? {changeId: input.changeId} : {}),
    ...(input.missingTaskCards?.length
      ? {missingTaskCards: input.missingTaskCards}
      : {}),
    phases,
    ...(input.previousPlans && input.previousPlans.length > 0
      ? {previousPlans: input.previousPlans}
      : {}),
    totalCount,
    completedCount,
    developmentCount: phases.reduce((n, p) => n + (p.developmentCount ?? 0), 0),
    stepCount,
    reviewCount,
    readyCount,
    waitingCount,
    inProgressCount,
    blockedCount,
    failedCount,
    percent,
    updatedAt: input.updatedAt,
  };
}
