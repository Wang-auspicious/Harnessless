/**
 * Domain types for the Harnessless Software-Engineering Workspace Suite
 * (Editable Dashboard, Multi-Agent Engineering Meetings, Live-Entity Whiteboards,
 * Notes & Documents, Engineering Tasks, Automation Workflows, Categorized Inbox,
 * Threaded Messages, Vendor-Agent Memory Archive, App Library, and Live Themes).
 */

export type VendorBrandId =
  | 'unassigned'
  | 'master'
  | 'native-api'
  | 'anthropic'
  | 'claude-code'
  | 'codex'
  | 'pi'
  | 'deepseek'
  | 'gemini'
  | 'opencode'
  | 'agy'
  | 'cursor'
  | 'qwen'
  | 'kimi'
  | 'hermes'
  | 'human';

/* -------------------------------------------------------------------------- */
/* 1. Editable Engineering Dashboard                                          */
/* -------------------------------------------------------------------------- */

export type DashboardPerspectiveId =
  'overview' | 'delivery' | 'quality' | 'pipelines' | 'fleet';

export type DashboardWidgetSize = 'sm' | 'md' | 'lg' | 'full';

export type DashboardWidgetType =
  | 'kpi_active_pipelines'
  | 'kpi_checkpoint_pass_rate'
  | 'kpi_pending_decisions'
  | 'kpi_cli_invocations'
  | 'chart_throughput_7d'
  | 'chart_gate_breakdown'
  | 'chart_vendor_fleet'
  | 'list_active_pipelines'
  | 'list_upcoming_meetings'
  | 'list_open_tasks'
  | 'list_recent_workflows';

export interface DashboardWidgetConfig {
  readonly id: string;
  readonly type: DashboardWidgetType;
  readonly title: string;
  readonly size: DashboardWidgetSize;
  readonly visible: boolean;
  readonly order: number;
  readonly metricWindow?: '7d' | '14d' | '30d';
}

export interface DashboardViewLayout {
  readonly viewId: DashboardPerspectiveId;
  readonly title: string;
  readonly widgets: readonly DashboardWidgetConfig[];
  readonly updatedAt: string;
}

export interface VendorFleetStat {
  readonly vendor: VendorBrandId;
  readonly label: string;
  readonly calls7d: number;
  readonly avgLatencyMs: number | null;
  readonly ready: boolean | null;
}

export interface ThroughputPoint {
  readonly day: string;
  readonly checkpointsPassed: number;
  readonly tasksClosed: number;
  readonly meetingsHeld: number;
  readonly cliTurns: number;
}

export interface DashboardMetricsSnapshot {
  readonly engineeringThreads?: readonly {
    threadId: string;
    sourcePostId: string;
    sessionId: string;
    repoId: string;
    title: string;
    status: string;
    branch: string;
    taskId: string;
    adrId: string;
    whiteboardId: string;
  }[];
  readonly activePipelines: number;
  readonly totalPipelines: number;
  readonly checkpointsPassed: number;
  readonly checkpointsTotal: number;
  readonly checkpointPassRate: number | null;
  readonly pendingDecisions: number;
  readonly openTasks: number;
  readonly blockedTasks: number;
  readonly activeMeetings: number;
  readonly whiteboardsCount: number;
  readonly notesCount: number;
  readonly enabledWorkflows: number;
  readonly unreadInbox: number;
  readonly cliCalls7d: number;
  readonly throughput7d: readonly ThroughputPoint[];
  readonly gateBreakdown: {
    readonly passed: number;
    readonly active: number;
    readonly awaitingHuman: number;
    readonly failed: number;
    readonly pending: number;
  };
  readonly vendorFleet: readonly VendorFleetStat[];
  readonly generatedAt: string;
}

/* -------------------------------------------------------------------------- */
/* 2. Multi-Agent Engineering Meetings                                        */
/* -------------------------------------------------------------------------- */

export type MeetingKind =
  | 'architecture_review'
  | 'req_clarification'
  | 'pr_triage'
  | 'incident_postmortem'
  | 'release_go_nogo';

export type MeetingStatus = 'scheduled' | 'live' | 'ended';

export interface MeetingParticipant {
  readonly id: string;
  readonly displayName: string;
  readonly role: string;
  readonly vendorBrand: VendorBrandId;
  readonly cliId?: string;
  readonly modelLabel: string;
}

export interface MeetingAgendaItem {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
}

export interface MeetingRecord {
  readonly id: string;
  readonly sessionId: string | null;
  readonly title: string;
  readonly kind: MeetingKind;
  readonly status: MeetingStatus;
  readonly scheduledStart: string;
  readonly scheduledEnd: string;
  readonly repoLabel: string;
  readonly participants: readonly MeetingParticipant[];
  readonly agenda: readonly MeetingAgendaItem[];
  readonly summaryMarkdown: string;
  readonly linkedNoteId: string | null;
  readonly linkedAdrNoteId: string | null;
  readonly linkedTaskIds: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MeetingTurnRecord {
  readonly id: string;
  readonly meetingId: string;
  readonly seq: number;
  readonly speakerId: string;
  readonly speakerName: string;
  readonly speakerRole: string;
  readonly vendorBrand: VendorBrandId;
  readonly modelLabel: string;
  readonly kind: 'human' | 'agent' | 'decision' | 'system';
  readonly content: string;
  readonly mentionedAgents: readonly string[];
  readonly latencyMs: number;
  readonly liveCliUsed: boolean;
  readonly createdAt: string;
}

export interface MeetingDetailPayload {
  readonly meeting: MeetingRecord;
  readonly turns: readonly MeetingTurnRecord[];
  readonly outputs?: MeetingOutputs;
  readonly round?: MeetingRoundState;
}

export interface MeetingOutputs {
  readonly note: WorkspaceNoteRecord | null;
  readonly adrNote: WorkspaceNoteRecord | null;
  readonly tasks: readonly EngineeringTaskRecord[];
}

export type MeetingRoundState =
  | {readonly status: 'running'; readonly speaker: string | null}
  | {readonly status: 'failed'; readonly error: string};

export interface MeetingDistillResult {
  readonly meeting: MeetingRecord;
  readonly note: WorkspaceNoteRecord;
  readonly adrNote: WorkspaceNoteRecord;
  readonly tasks: readonly EngineeringTaskRecord[];
}

/* -------------------------------------------------------------------------- */
/* 3. Engineering Whiteboards (with Live SE Entity Cards)                     */
/* -------------------------------------------------------------------------- */

export type WhiteboardTemplate =
  'architecture' | 'requirements' | 'postmortem' | 'release_warroom' | 'blank';

export interface WhiteboardElement {
  readonly id: string;
  readonly kind: 'sticky' | 'frame' | 'text' | 'connector';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly title?: string;
  readonly text: string;
  readonly tone?: 'neutral' | 'blue' | 'green' | 'amber' | 'slate';
  readonly fromId?: string;
  readonly toId?: string;
}

export type EmbeddedEntityType =
  | 'adr'
  | 'spec_ir'
  | 'twin_checkpoint'
  | 'pr_diff'
  | 'meeting_decision'
  | 'task'
  | 'agent_badge';

export interface WhiteboardEmbeddedEntity {
  readonly id: string;
  readonly entityType: EmbeddedEntityType;
  readonly entityId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly status: string;
  readonly vendorBrand?: VendorBrandId;
  readonly x: number;
  readonly y: number;
  readonly width: number;
}

export interface WhiteboardRecord {
  readonly id: string;
  readonly sessionId: string | null;
  readonly title: string;
  readonly template: WhiteboardTemplate;
  readonly summary: string;
  readonly collaborators: readonly VendorBrandId[];
  readonly elements: readonly WhiteboardElement[];
  readonly embeddedEntities: readonly WhiteboardEmbeddedEntity[];
  readonly excalidrawJson: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/* -------------------------------------------------------------------------- */
/* 4. Structured Notes & Formal Documents                                     */
/* -------------------------------------------------------------------------- */

export type NoteKind =
  'manual' | 'ai_spec' | 'meeting_minutes' | 'adr' | 'document';

export type DocumentFormat = 'markdown' | 'spec' | 'pdf' | 'sheet' | 'diagram';

export interface WorkspaceNoteRecord {
  readonly id: string;
  readonly sessionId: string | null;
  readonly meetingId: string | null;
  readonly kind: NoteKind;
  readonly docFormat: DocumentFormat;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly authorName: string;
  readonly vendorBrand: VendorBrandId;
  readonly workflowLabel: string;
  readonly tags: readonly string[];
  readonly pinned: boolean;
  readonly fileSizeLabel: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/* -------------------------------------------------------------------------- */
/* 5. Engineering Tasks (Table / List / Kanban + Vendor Dispatch)             */
/* -------------------------------------------------------------------------- */

export type EngineeringTaskStatus = 'open' | 'blocked' | 'in_review' | 'done';
export type EngineeringTaskPriority = 'urgent' | 'high' | 'medium' | 'low';

export type EngineeringTaskDispatchStatus =
  | 'idle'
  | 'historical_unverified'
  | 'queued'
  | 'running'
  | 'failed'
  | 'verified';

export interface VerifiedEngineeringEdit {
  readonly builderAttestedModel?: string;
  readonly builderSessionHash?: string;
  readonly builderBotId?: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly treeSha?: string;
  readonly changedFiles: readonly string[];
  readonly verification: {
    readonly command: string;
    readonly exitCode: number;
    readonly nodeScreenshotCommand?: string;
    readonly output: string;
  };
}

export interface EngineeringTaskDispatchRun {
  readonly id: string;
  readonly sessionId: string;
  readonly repoId: string;
  readonly fileScope: readonly string[];
  readonly goal: string;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly modelLabel: string | null;
  readonly artifact: VerifiedEngineeringEdit | null;
}

export interface EngineeringTaskProject {
  readonly sessionId: string;
  readonly repoId: string;
  readonly title: string;
  readonly path: string;
}

/** Only identify a vendor from the transport's recorded provider/CLI prefix. */
export function taskReceiptVendor(label: string): VendorBrandId {
  const prefix = label
    .split(/\s+(?:·|\/)\s+/)[0]
    ?.trim()
    .toLowerCase();
  switch (prefix) {
    case 'openai':
    case 'codex':
      return 'codex';
    case 'claude':
    case 'claude-code':
      return 'claude-code';
    case 'anthropic':
      return 'anthropic';
    case 'gemini':
    case 'google':
      return 'gemini';
    case 'pi':
      return 'pi';
    case 'opencode':
      return 'opencode';
    case 'deepseek':
      return 'deepseek';
    default:
      return 'unassigned';
  }
}

export interface EngineeringTaskContext {
  readonly repoPath: string | null;
  readonly proposedPaths: readonly string[];
  readonly authorizedPaths: readonly string[];
  readonly verifyCommand: string | null;
}

export interface EngineeringTaskRecord extends EngineeringTaskContext {
  readonly group?: {
    readonly id: string;
    readonly title: string;
    readonly owner: string;
  };
  readonly id: string;
  readonly sessionId: string | null;
  readonly title: string;
  readonly description: string;
  readonly status: EngineeringTaskStatus;
  readonly priority: EngineeringTaskPriority;
  readonly assigneeName: string;
  readonly assigneeVendor: VendorBrandId;
  readonly linkedEntityType:
    | 'meeting'
    | 'whiteboard'
    | 'checkpoint'
    | 'workflow'
    | 'repo'
    | 'inbox'
    | 'message'
    | 'plan'
    | 'thread'
    | 'change_spec'
    | null;
  readonly linkedEntityId: string | null;
  readonly linkedEntityLabel: string;
  readonly repoLabel: string;
  readonly dueLabel: string;
  readonly dispatchStatus: EngineeringTaskDispatchStatus;
  readonly dispatchOutput: string;
  readonly dispatchRun: EngineeringTaskDispatchRun | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/* -------------------------------------------------------------------------- */
/* 6. Automation Workflows (Event & Scheduled SE Rules)                       */
/* -------------------------------------------------------------------------- */

export type WorkflowTriggerType =
  | 'pr_changed'
  | 'test_failed'
  | 'checkpoint_passed'
  | 'spec_drift'
  | 'schedule';

export interface WorkflowStep {
  readonly kind:
    | 'cross_review'
    | 'create_meeting'
    | 'create_task'
    | 'notify_inbox'
    | 'archive_memory';
  readonly label: string;
  readonly vendorBrand?: VendorBrandId;
}

export interface AutomationWorkflowRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly triggerType: WorkflowTriggerType;
  readonly triggerExpr: string;
  readonly scheduleLabel: string;
  readonly steps: readonly WorkflowStep[];
  readonly enabled: boolean;
  readonly runCount: number;
  readonly lastRunAt: string | null;
  readonly lastStatus: 'never' | 'success' | 'warning' | 'failed';
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AutomationRunRecord {
  readonly id: string;
  readonly workflowId: string;
  readonly workflowName: string;
  readonly triggerSource: string;
  readonly status: 'success' | 'warning' | 'failed';
  readonly summary: string;
  readonly createdEntities: readonly {
    readonly type: string;
    readonly id: string;
    readonly label: string;
  }[];
  readonly durationMs: number;
  readonly createdAt: string;
}

/* -------------------------------------------------------------------------- */
/* 7. Categorized Inbox & Threaded Messages                                   */
/* -------------------------------------------------------------------------- */

export type InboxCategory =
  'approvals' | 'reviews' | 'ci_tests' | 'meetings' | 'escalations';

export type InboxSeverity = 'critical' | 'high' | 'normal';

export interface InboxItemRecord {
  readonly nativePrompt?: import('./native-provider-prompt.ts').NativeProviderPrompt;
  readonly id: string;
  readonly sessionId: string | null;
  readonly category: InboxCategory;
  readonly severity: InboxSeverity;
  readonly title: string;
  readonly body: string;
  readonly sourceLabel: string;
  readonly vendorBrand: VendorBrandId;
  readonly entityType: string | null;
  readonly entityId: string | null;
  readonly read: boolean;
  readonly resolved: boolean;
  readonly resolutionNote: string | null;
  readonly createdAt: string;
}

export interface MessageThreadRecord {
  readonly id: string;
  readonly sessionId: string | null;
  readonly title: string;
  readonly channelTag: string;
  readonly workflowLabel: string;
  readonly specLabel: string;
  readonly participants: readonly VendorBrandId[];
  readonly unreadCount: number;
  readonly status: 'open' | 'resolved';
  readonly lastPreview: string;
  readonly updatedAt: string;
  readonly createdAt: string;
}

export interface MessageItemRecord {
  readonly id: string;
  readonly threadId: string;
  readonly authorName: string;
  readonly authorKind: 'human' | 'agent';
  readonly vendorBrand: VendorBrandId;
  readonly modelLabel: string;
  readonly content: string;
  readonly createdAt: string;
}

export interface MessageThreadDetail {
  readonly thread: MessageThreadRecord;
  readonly messages: readonly MessageItemRecord[];
}

/* -------------------------------------------------------------------------- */
/* 8. Vendor-Agent Memory Archive, App Library & Live Themes                  */
/* -------------------------------------------------------------------------- */

export type MemoryKind =
  'rule' | 'decision' | 'checkpoint' | 'architecture' | 'incident';

export interface WorkspaceMemoryRecord {
  readonly id: string;
  readonly sessionId: string | null;
  readonly agentName: string;
  readonly vendorBrand: VendorBrandId;
  readonly kind: MemoryKind;
  readonly title: string;
  readonly summary: string;
  readonly pinned: boolean;
  readonly retentionDays: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type AppCategory =
  'vcs' | 'issues' | 'comms' | 'design' | 'ide' | 'cli' | 'mcp';

export interface AppIntegrationRecord {
  readonly id: string;
  readonly name: string;
  readonly category: AppCategory;
  readonly iconKey: string;
  readonly description: string;
  readonly connected: boolean;
  readonly essential: boolean;
  readonly configSummary: string;
  readonly statusText: string;
  readonly updatedAt: string;
}

export type ThemeAppearance = 'light' | 'dark' | 'system';
export type ThemeAccent =
  'neutral' | 'blue' | 'indigo' | 'teal' | 'emerald' | 'slate' | 'rose';
export type ThemeDensity = 'comfortable' | 'compact';

export interface WorkspaceThemePrefs {
  readonly appearance: ThemeAppearance;
  readonly accent: ThemeAccent;
  readonly density: ThemeDensity;
  readonly updatedAt: string;
}
