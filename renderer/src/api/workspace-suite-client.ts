/**
 * Typed HTTP client for the Harnessless Software-Engineering Workspace Suite
 * (`/api/v4/dashboard/*`, `/api/v4/meetings*`, `/api/v4/whiteboards*`,
 * `/api/v4/notes*`, `/api/v4/tasks*`, `/api/v4/workflows*`, `/api/v4/inbox*`,
 * `/api/v4/messages*`, `/api/v4/memories*`, `/api/v4/apps*`, `/api/v4/theme`).
 */

import type {
  AppIntegrationRecord,
  AutomationRunRecord,
  AutomationWorkflowRecord,
  DashboardMetricsSnapshot,
  DashboardViewLayout,
  EngineeringTaskPriority,
  EngineeringTaskRecord,
  EngineeringTaskDispatchRun,
  EngineeringTaskProject,
  EngineeringTaskStatus,
  InboxCategory,
  InboxItemRecord,
  InboxSeverity,
  MeetingAgendaItem,
  MeetingDetailPayload,
  MeetingDistillResult,
  MeetingKind,
  MeetingParticipant,
  MeetingRecord,
  MeetingStatus,
  MeetingTurnRecord,
  MemoryKind,
  MessageItemRecord,
  MessageThreadDetail,
  MessageThreadRecord,
  NoteKind,
  VendorBrandId,
  WhiteboardElement,
  WhiteboardEmbeddedEntity,
  WhiteboardRecord,
  WhiteboardTemplate,
  WorkspaceMemoryRecord,
  WorkspaceNoteRecord,
  WorkspaceThemePrefs,
  WorkflowStep,
  WorkflowTriggerType,
} from '../../../src/shared/workspace-suite-types.ts';
import {getBridgeConfig} from './v4-client.ts';

async function suiteReq<T>(
  path: string,
  init: {method?: string; body?: unknown} = {},
): Promise<T> {
  const {apiBaseUrl, sessionToken} = getBridgeConfig();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (sessionToken) {
    headers['Authorization'] = `Bearer ${sessionToken}`;
  }
  const url = new URL(apiBaseUrl + path, window.location.href);
  const sessionId = document.getElementById('shell')?.dataset.suiteSession;
  if (sessionId) url.searchParams.set('suiteSessionId', sessionId);
  const resp = await fetch(url, {
    method: init.method ?? 'GET',
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await resp.text();
  const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!resp.ok) {
    throw new Error(
      typeof parsed.error === 'string'
        ? parsed.error
        : `HTTP ${resp.status} for ${path}`,
    );
  }
  return parsed as T;
}

/* ------------------------------ Dashboard ------------------------------- */

export const fetchDashboardLayouts = (): Promise<{
  layouts: DashboardViewLayout[];
}> => suiteReq('/api/v4/dashboard/layout');

export const saveDashboardLayout = (
  layout: DashboardViewLayout,
): Promise<{layout: DashboardViewLayout; layouts: DashboardViewLayout[]}> =>
  suiteReq('/api/v4/dashboard/layout', {method: 'PUT', body: layout});

export const resetDashboardLayouts = (): Promise<{
  layouts: DashboardViewLayout[];
}> => suiteReq('/api/v4/dashboard/layout/reset', {method: 'POST', body: {}});

export const fetchDashboardMetrics = (): Promise<{
  metrics: DashboardMetricsSnapshot;
}> => suiteReq('/api/v4/dashboard/metrics');

/* ------------------------------- Meetings ------------------------------- */

export const fetchMeetings = (): Promise<{meetings: MeetingRecord[]}> =>
  suiteReq('/api/v4/meetings');

export const fetchMeetingDetail = (id: string): Promise<MeetingDetailPayload> =>
  suiteReq(`/api/v4/meetings/${encodeURIComponent(id)}`);

export const createMeeting = (input: {
  title: string;
  kind: MeetingKind;
  status?: MeetingStatus;
  scheduledStart?: string;
  scheduledEnd?: string;
  repoLabel?: string;
  participants?: readonly MeetingParticipant[];
  agenda?: readonly MeetingAgendaItem[];
}): Promise<{meeting: MeetingRecord}> =>
  suiteReq('/api/v4/meetings', {method: 'POST', body: input});

export const updateMeeting = (
  id: string,
  patch: Partial<{
    title: string;
    status: MeetingStatus;
    scheduledStart: string;
    scheduledEnd: string;
    agenda: readonly MeetingAgendaItem[];
    participants: readonly MeetingParticipant[];
    summaryMarkdown: string;
  }>,
): Promise<{meeting: MeetingRecord}> =>
  suiteReq(`/api/v4/meetings/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  });

export const postMeetingTurn = (
  id: string,
  input: {
    content: string;
    speakerName?: string;
    kind?: 'human' | 'decision';
    mentionedAgents?: readonly string[];
  },
): Promise<{turn: MeetingTurnRecord; detail: MeetingDetailPayload}> =>
  suiteReq(`/api/v4/meetings/${encodeURIComponent(id)}/turns`, {
    method: 'POST',
    body: input,
  });

export const runMeetingRound = (
  id: string,
  options?: {prompt?: string; targetSpeakerId?: string; useLiveCli?: boolean},
): Promise<{
  detail: MeetingDetailPayload;
  newTurns: readonly MeetingTurnRecord[];
}> =>
  suiteReq(`/api/v4/meetings/${encodeURIComponent(id)}/run-round`, {
    method: 'POST',
    body: options ?? {},
  });

export const distillMeeting = (id: string): Promise<MeetingDistillResult> =>
  suiteReq(`/api/v4/meetings/${encodeURIComponent(id)}/distill`, {
    method: 'POST',
    body: {},
  });

/* ------------------------------ Whiteboards ----------------------------- */

export const fetchWhiteboards = (): Promise<{
  whiteboards: WhiteboardRecord[];
}> => suiteReq('/api/v4/whiteboards');

export const fetchWhiteboard = (
  id: string,
): Promise<{whiteboard: WhiteboardRecord}> =>
  suiteReq(`/api/v4/whiteboards/${encodeURIComponent(id)}`);

export const createWhiteboard = (input: {
  title: string;
  template: WhiteboardTemplate;
  summary?: string;
  collaborators?: readonly VendorBrandId[];
  elements?: readonly WhiteboardElement[];
  embeddedEntities?: readonly WhiteboardEmbeddedEntity[];
}): Promise<{whiteboard: WhiteboardRecord}> =>
  suiteReq('/api/v4/whiteboards', {method: 'POST', body: input});

export const updateWhiteboard = (
  id: string,
  patch: Partial<{
    title: string;
    summary: string;
    collaborators: readonly VendorBrandId[];
    elements: readonly WhiteboardElement[];
    embeddedEntities: readonly WhiteboardEmbeddedEntity[];
    excalidrawJson: string | null;
    expectedUpdatedAt: string;
  }>,
): Promise<{whiteboard: WhiteboardRecord}> =>
  suiteReq(`/api/v4/whiteboards/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  });

export const deleteWhiteboard = (id: string): Promise<{deleted: boolean}> =>
  suiteReq(`/api/v4/whiteboards/${encodeURIComponent(id)}`, {method: 'DELETE'});

/* --------------------------- Notes & Documents -------------------------- */

export const fetchNotes = (params?: {
  kind?: NoteKind;
  q?: string;
}): Promise<{notes: WorkspaceNoteRecord[]}> => {
  const qs = new URLSearchParams();
  if (params?.kind) qs.set('kind', params.kind);
  if (params?.q) qs.set('q', params.q);
  const qStr = qs.toString();
  return suiteReq(`/api/v4/notes${qStr ? `?${qStr}` : ''}`);
};

export const createNote = (input: {
  title: string;
  kind?: NoteKind;
  docFormat?: 'markdown' | 'spec' | 'pdf' | 'sheet' | 'diagram';
  contentMarkdown?: string;
  authorName?: string;
  vendorBrand?: VendorBrandId;
  workflowLabel?: string;
  tags?: readonly string[];
  pinned?: boolean;
}): Promise<{note: WorkspaceNoteRecord}> =>
  suiteReq('/api/v4/notes', {method: 'POST', body: input});

export const updateNote = (
  id: string,
  patch: Partial<{
    title: string;
    contentMarkdown: string;
    kind: NoteKind;
    tags: readonly string[];
    pinned: boolean;
    workflowLabel: string;
  }>,
): Promise<{note: WorkspaceNoteRecord}> =>
  suiteReq(`/api/v4/notes/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  });

export const deleteNote = (id: string): Promise<{deleted: boolean}> =>
  suiteReq(`/api/v4/notes/${encodeURIComponent(id)}`, {method: 'DELETE'});

/* --------------------------- Engineering Tasks -------------------------- */

export const fetchTasks = (): Promise<{
  tasks: EngineeringTaskRecord[];
  projects: EngineeringTaskProject[];
}> => suiteReq('/api/v4/tasks');

export const createTask = (input: {
  sessionId?: string | null;
  title: string;
  description?: string;
  status?: EngineeringTaskStatus;
  priority?: EngineeringTaskPriority;
  assigneeName?: string;
  assigneeVendor?: VendorBrandId;
  linkedEntityType?: EngineeringTaskRecord['linkedEntityType'];
  linkedEntityId?: string | null;
  linkedEntityLabel?: string;
  repoLabel?: string;
  dueLabel?: string;
}): Promise<{task: EngineeringTaskRecord}> =>
  suiteReq('/api/v4/tasks', {method: 'POST', body: input});

export const updateTask = (
  id: string,
  patch: Partial<{
    title: string;
    description: string;
    status: EngineeringTaskStatus;
    priority: EngineeringTaskPriority;
    assigneeName: string;
    assigneeVendor: VendorBrandId;
    dueLabel: string;
  }>,
): Promise<{task: EngineeringTaskRecord}> =>
  suiteReq(`/api/v4/tasks/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  });

export const saveTaskContext = (
  id: string,
  sessionId: string,
  authorizedPaths: readonly string[],
): Promise<{task: EngineeringTaskRecord}> =>
  suiteReq(`/api/v4/tasks/${encodeURIComponent(id)}/context`, {
    method: 'PATCH',
    body: {sessionId, authorizedPaths},
  });

export const dispatchTask = (
  id: string,
  input: {
    expectedRunId: string | null;
    sessionId: string;
    repoId?: string;
    fileScope: readonly string[];
    language: 'en' | 'zh-CN';
  },
): Promise<{task: EngineeringTaskRecord}> =>
  suiteReq(`/api/v4/tasks/${encodeURIComponent(id)}/dispatch`, {
    method: 'POST',
    body: input,
  });

export const fetchTaskArtifact = (
  id: string,
): Promise<{run: EngineeringTaskDispatchRun; patch: string}> =>
  suiteReq(`/api/v4/tasks/${encodeURIComponent(id)}/artifact`);

export const deleteTask = (id: string): Promise<{deleted: boolean}> =>
  suiteReq(`/api/v4/tasks/${encodeURIComponent(id)}`, {method: 'DELETE'});

/* ------------------------- Automation Workflows ------------------------- */

export const fetchWorkflows = (): Promise<{
  workflows: AutomationWorkflowRecord[];
  runs: AutomationRunRecord[];
}> => suiteReq('/api/v4/workflows');

export const createWorkflow = (input: {
  name: string;
  description?: string;
  triggerType: WorkflowTriggerType;
  triggerExpr: string;
  scheduleLabel?: string;
  steps: readonly WorkflowStep[];
  enabled?: boolean;
}): Promise<{workflow: AutomationWorkflowRecord}> =>
  suiteReq('/api/v4/workflows', {method: 'POST', body: input});

export const updateWorkflow = (
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    triggerExpr: string;
    scheduleLabel: string;
    enabled: boolean;
  }>,
): Promise<{workflow: AutomationWorkflowRecord}> =>
  suiteReq(`/api/v4/workflows/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  });

export const triggerWorkflow = (
  id: string,
  triggerSource = 'manual',
): Promise<{
  run: AutomationRunRecord;
  workflow: AutomationWorkflowRecord;
  runs: AutomationRunRecord[];
}> =>
  suiteReq(`/api/v4/workflows/${encodeURIComponent(id)}/trigger`, {
    method: 'POST',
    body: {triggerSource},
  });

export const deleteWorkflow = (id: string): Promise<{deleted: boolean}> =>
  suiteReq(`/api/v4/workflows/${encodeURIComponent(id)}`, {method: 'DELETE'});

/* --------------------------------- Inbox -------------------------------- */

export const fetchInbox = (
  category?: InboxCategory,
): Promise<{items: InboxItemRecord[]}> =>
  suiteReq(category ? `/api/v4/inbox?category=${category}` : '/api/v4/inbox');

export const createInboxItem = (input: {
  category: InboxCategory;
  severity?: InboxSeverity;
  title: string;
  body: string;
  sourceLabel?: string;
  vendorBrand?: VendorBrandId;
}): Promise<{item: InboxItemRecord}> =>
  suiteReq('/api/v4/inbox', {method: 'POST', body: input});

export const updateInboxItem = (
  id: string,
  patch: Partial<{read: boolean; resolved: boolean; resolutionNote: string}>,
): Promise<{item: InboxItemRecord}> =>
  suiteReq(`/api/v4/inbox/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  });

export const markAllInboxRead = (): Promise<{marked: number}> =>
  suiteReq('/api/v4/inbox/mark-all-read', {method: 'POST', body: {}});

export const escalateInboxToTask = (
  id: string,
): Promise<{inboxItem: InboxItemRecord; task: EngineeringTaskRecord}> =>
  suiteReq(`/api/v4/inbox/${encodeURIComponent(id)}/escalate-task`, {
    method: 'POST',
    body: {},
  });

export const escalateInboxToMeeting = (
  id: string,
): Promise<{inboxItem: InboxItemRecord; meeting: MeetingRecord}> =>
  suiteReq(`/api/v4/inbox/${encodeURIComponent(id)}/escalate-meeting`, {
    method: 'POST',
    body: {},
  });

/* ------------------------------- Messages ------------------------------- */

export const fetchMessageThreads = (): Promise<{
  threads: MessageThreadRecord[];
}> => suiteReq('/api/v4/messages');

export const fetchMessageThreadDetail = (
  id: string,
): Promise<MessageThreadDetail> =>
  suiteReq(`/api/v4/messages/${encodeURIComponent(id)}`);

export const createMessageThread = (input: {
  title: string;
  channelTag?: string;
  workflowLabel?: string;
  specLabel?: string;
  content?: string;
  participants?: readonly VendorBrandId[];
}): Promise<{thread: MessageThreadRecord}> =>
  suiteReq('/api/v4/messages', {method: 'POST', body: input});

export const replyToMessageThread = (
  id: string,
  input: {
    content: string;
    authorName?: string;
    authorKind?: 'human' | 'agent';
    vendorBrand?: VendorBrandId;
  },
): Promise<{message: MessageItemRecord; detail: MessageThreadDetail}> =>
  suiteReq(`/api/v4/messages/${encodeURIComponent(id)}/reply`, {
    method: 'POST',
    body: input,
  });

export const draftMessageReply = (id: string): Promise<{draft: string}> =>
  suiteReq(`/api/v4/messages/${encodeURIComponent(id)}/ai-draft`, {
    method: 'POST',
    body: {},
  });

export const convertThreadToTask = (
  id: string,
): Promise<{task: EngineeringTaskRecord}> =>
  suiteReq(`/api/v4/messages/${encodeURIComponent(id)}/to-task`, {
    method: 'POST',
    body: {},
  });

export const convertThreadToMeeting = (
  id: string,
): Promise<{meeting: MeetingRecord}> =>
  suiteReq(`/api/v4/messages/${encodeURIComponent(id)}/to-meeting`, {
    method: 'POST',
    body: {},
  });

/* ------------------------------- Memories ------------------------------- */

export const fetchMemories = (params?: {
  vendor?: string;
  kind?: MemoryKind;
  q?: string;
}): Promise<{memories: WorkspaceMemoryRecord[]}> => {
  const qs = new URLSearchParams();
  if (params?.vendor) qs.set('vendor', params.vendor);
  if (params?.kind) qs.set('kind', params.kind);
  if (params?.q) qs.set('q', params.q);
  const qStr = qs.toString();
  return suiteReq(`/api/v4/memories${qStr ? `?${qStr}` : ''}`);
};

export const createMemory = (input: {
  agentName: string;
  vendorBrand: VendorBrandId;
  kind: MemoryKind;
  title: string;
  summary: string;
  pinned?: boolean;
}): Promise<{memory: WorkspaceMemoryRecord}> =>
  suiteReq('/api/v4/memories', {method: 'POST', body: input});

export const updateMemory = (
  id: string,
  patch: Partial<{pinned: boolean; title: string; summary: string}>,
): Promise<{memory: WorkspaceMemoryRecord}> =>
  suiteReq(`/api/v4/memories/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  });

export const deleteMemory = (id: string): Promise<{deleted: boolean}> =>
  suiteReq(`/api/v4/memories/${encodeURIComponent(id)}`, {method: 'DELETE'});

export const pruneMemories = (): Promise<{pruned: number}> =>
  suiteReq('/api/v4/memories/prune', {method: 'POST', body: {}});

/* ------------------------------ App Library ----------------------------- */

export const fetchApps = (): Promise<{apps: AppIntegrationRecord[]}> =>
  suiteReq('/api/v4/apps');

export const updateAppIntegration = (
  id: string,
  patch: Partial<{
    connected: boolean;
    configSummary: string;
    statusText: string;
  }>,
): Promise<{app: AppIntegrationRecord}> =>
  suiteReq(`/api/v4/apps/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  });

/* ------------------------------ Theme Prefs ----------------------------- */

export const fetchThemePrefs = (): Promise<{theme: WorkspaceThemePrefs}> =>
  suiteReq('/api/v4/theme');

export const saveThemePrefs = (
  patch: Partial<WorkspaceThemePrefs>,
): Promise<{theme: WorkspaceThemePrefs}> =>
  suiteReq('/api/v4/theme', {method: 'PUT', body: patch});
