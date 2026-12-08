import type {ForgePreloadBridge} from '../../../shared/api.ts';
import type {CliPermissionMode} from '../../../shared/cli-permission-mode.ts';
import type {
  ChatReasoningEffort,
  ConversationRunOptions,
} from '../../../shared/v4-types.ts';

declare global {
  interface Window {
    readonly harnessless?: ForgePreloadBridge;
  }
}
/**
 * Typed HTTP + Multiplexed SSE client for SDLC-Studio v4 (`/api/v4/*`).
 */

import type {LocalCliRegistrySnapshot} from '../../../main/providers/local-cli-discovery.ts';
import type {ProjectVerificationConfig} from '../../../shared/v4-types.ts';
import type {
  ProactiveRuleRecord,
  ProactiveTrustMode,
  SuperAgentOverviewPayload,
  TwinWorkflowGraph,
} from '../../../shared/twin-checkpoint-types.ts';
import type {BotCandidateReviewPage} from '../../../shared/swarm-types.ts';
import type {
  AgentBindingKind,
  AgentPersonaRecord,
  AgentRoleKey,
  ArtifactPin,
  ArtifactSurfaceType,
  BoardSceneDoc,
  CatchupSummaryItem,
  CollabChannelRecord,
  CollabDocSnapshot,
  CollabFeedItem,
  CollabPostRecord,
  ConsensusLogEntry,
  DashboardSummaryPayload,
  ExternalConnectorRecord,
  GatewaySnapshot,
  HostedAppCard,
  KanoAhpInputItem,
  KernelId,
  MasterSession,
  ModelProviderRecord,
  NativeKernelCard,
  PostAttachment,
  PrivacyMaskingConfig,
  ProviderModelEntry,
  ProviderPresetKind,
  QuantizationResult,
  RoutingGroupRecord,
  RoutingStrategy,
  RoutingTarget,
  ScheduledTriggerRecord,
  SessionExecutionMode,
  SessionJournalResponse,
  SessionMode,
  SessionPlanView,
  ShipReviewBundle,
  SpecIRContract,
  TaskDecompositionPlan,
  TaskMutation,
  TaskNodeRole,
  TurnDiffSnapshot,
  UnifiedThreadEventItem,
  UnifiedThreadProjection,
  UnfurledLinkMeta,
  V4BootstrapPayload,
  V4SessionDetail,
  V4SseEnvelope,
  WorkspaceFileContent,
  WorkspaceFileEntry,
  WorkspaceGitInfo,
} from './v4-types.ts';
import type {
  AgentToolBundle,
  ApprovalStatus,
  ChangePacketRecord,
  CommandActor,
  CommandCatalogEntry,
  CommandDispatchResult,
  CommandDomain,
  DecisionLedgerItem,
  PendingApprovalRecord,
} from '../../../shared/command-types.ts';

export class V4ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly payload: Readonly<Record<string, unknown>>;

  constructor(
    message: string,
    status: number,
    code: string | null,
    payload: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'V4ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export function getBridgeConfig(): {
  readonly apiBaseUrl: string;
  readonly sessionToken: string;
} {
  if (window.harnessless?.apiBaseUrl) {
    return {
      apiBaseUrl: window.harnessless.apiBaseUrl,
      sessionToken: window.harnessless.sessionToken,
    };
  }
  const params = new URLSearchParams(window.location.search);
  return {
    apiBaseUrl: params.get('apiBaseUrl') ?? 'http://127.0.0.1:4190',
    sessionToken: params.get('token') ?? '',
  };
}

function getCurrentUiLanguage(): 'en' | 'zh-CN' {
  try {
    return window.localStorage.getItem('mp:language:v1') === 'en'
      ? 'en'
      : 'zh-CN';
  } catch {
    return 'zh-CN';
  }
}

export async function v4Fetch<T>(
  path: string,
  options?: {
    readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    readonly body?: unknown;
  },
): Promise<T> {
  const cfg = getBridgeConfig();
  const res = await fetch(`${cfg.apiBaseUrl}${path}`, {
    method: options?.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${cfg.sessionToken}`,
      'Content-Type': 'application/json',
      'X-Forge-Language': getCurrentUiLanguage(),
    },
    body:
      options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  let parsed: Record<string, unknown> = {};
  try {
    parsed = (await res.json()) as Record<string, unknown>;
  } catch {
    parsed = {};
  }

  if (!res.ok) {
    const message =
      typeof parsed['error'] === 'string'
        ? parsed['error']
        : typeof parsed['message'] === 'string'
          ? parsed['message']
          : `HTTP ${res.status}`;
    const code = typeof parsed['code'] === 'string' ? parsed['code'] : null;
    throw new V4ApiError(message, res.status, code, parsed);
  }
  return parsed as T;
}

export function resolveApiMediaUrl(
  rawUrl: string | undefined,
): string | undefined {
  if (!rawUrl) return undefined;
  if (rawUrl.startsWith('/api/v4/media/')) {
    const cfg = getBridgeConfig();
    const base = cfg.apiBaseUrl.replace(/\/+$/, '');
    const sep = rawUrl.includes('?') ? '&' : '?';
    return cfg.sessionToken
      ? `${base}${rawUrl}${sep}token=${encodeURIComponent(cfg.sessionToken)}`
      : `${base}${rawUrl}`;
  }
  return rawUrl;
}

export function buildPtyWsUrl(terminalId: string): string {
  const cfg = getBridgeConfig();
  const base = cfg.apiBaseUrl.replace(/^http/i, 'ws').replace(/\/+$/, '');
  return `${base}/ws/pty/${encodeURIComponent(terminalId)}?token=${encodeURIComponent(cfg.sessionToken)}`;
}

export const v4Api = {
  recoverHistoricalWorkspaceQuery: (
    sessionId: string,
    failedId: string,
    language: 'en' | 'zh-CN',
  ) =>
    v4Fetch<{post: CollabPostRecord; detail: V4SessionDetail}>(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/posts/${encodeURIComponent(failedId)}/requery-workspace`,
      {method: 'POST', body: {language}},
    ),
  getBootstrap: (): Promise<V4BootstrapPayload> =>
    v4Fetch<V4BootstrapPayload>('/api/v4/bootstrap'),

  getCatchup: (): Promise<{readonly items: readonly CatchupSummaryItem[]}> =>
    v4Fetch<{readonly items: readonly CatchupSummaryItem[]}>('/api/v4/catchup'),

  askQuickChat: async (
    scope: import('../../../shared/quick-chat.ts').QuickChatScope,
    content: string,
    requestId: string,
    sourceSessionId?: string | null,
  ): Promise<import('../../../shared/quick-chat.ts').QuickChatAnswer> => {
    const reply = await v4Fetch<
      import('../../../shared/quick-chat.ts').QuickChatAnswer
    >('/api/v4/bot/quick-chat', {
      method: 'POST',
      body: {...scope, content, requestId, sourceSessionId},
    });
    if (
      typeof reply?.content !== 'string' ||
      typeof reply.modelLabel !== 'string' ||
      typeof reply.title !== 'string' ||
      typeof reply.href !== 'string'
    ) {
      throw new Error(
        getCurrentUiLanguage() === 'en'
          ? 'The reply could not be read. Retry to retrieve it.'
          : '未能读取回复，请重试取回。',
      );
    }
    return reply;
  },

  openBotInbox: (language: 'en' | 'zh-CN') =>
    v4Fetch<V4SessionDetail>('/api/v4/bot/inbox', {
      method: 'POST',
      body: {language},
    }),

  startNewProject: (body: {
    readonly requestId: string;
    readonly title: string;
    readonly mode: SessionMode;
    readonly language: 'en' | 'zh-CN';
  }): Promise<V4SessionDetail> =>
    v4Fetch('/api/v4/new-project', {method: 'POST', body}),

  onboardFolder: (body: {
    readonly folderPath: string;
    readonly title?: string;
    readonly mode?: SessionMode;
    readonly executionMode?: SessionExecutionMode;
  }): Promise<V4SessionDetail> =>
    v4Fetch<V4SessionDetail>('/api/v4/onboard-folder', {
      method: 'POST',
      body,
    }),

  demoRun: (body?: {readonly mode?: SessionMode}): Promise<V4SessionDetail> =>
    v4Fetch<V4SessionDetail>('/api/v4/demo-run', {
      method: 'POST',
      body: body ?? {},
    }),

  pruneDemos: (): Promise<{removedSessions: number; removedFolders: number}> =>
    v4Fetch('/api/v4/sessions/prune-demos', {method: 'POST'}),

  listSessions: (): Promise<{readonly sessions: readonly MasterSession[]}> =>
    v4Fetch<{readonly sessions: readonly MasterSession[]}>('/api/v4/sessions'),

  getSession: (sessionId: string): Promise<V4SessionDetail> =>
    v4Fetch<V4SessionDetail>(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}`,
    ),

  removeConversation: (id: string) =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(id)}`, {method: 'DELETE'}),

  manageProject: (id: string, title?: string) =>
    v4Fetch<{readonly removedSessionIds: readonly string[]}>(
      `/api/v4/projects/${encodeURIComponent(id)}`,
      title === undefined
        ? {method: 'DELETE'}
        : {method: 'PATCH', body: {title}},
    ),

  createProjectConversation: (repoId: string, language: 'en' | 'zh-CN') =>
    v4Fetch<V4SessionDetail>(
      `/api/v4/projects/${encodeURIComponent(repoId)}/conversations`,
      {method: 'POST', body: {language}},
    ),

  patchSession: (
    sessionId: string,
    body: {
      readonly mode?: SessionMode;
      readonly executionMode?: SessionExecutionMode;
      readonly permissionMode?: CliPermissionMode;
      readonly title?: string;
    },
  ): Promise<{readonly session: MasterSession}> =>
    v4Fetch<{readonly session: MasterSession}>(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}`,
      {method: 'PATCH', body},
    ),

  setSessionPermissionMode: (
    sessionId: string,
    permissionMode: CliPermissionMode,
  ): Promise<{readonly session: MasterSession}> =>
    v4Fetch<{readonly session: MasterSession}>(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/permission-mode`,
      {method: 'PUT', body: {permissionMode}},
    ),

  getCliRuntimeSettings: (): Promise<{readonly inheritExternalMcp: boolean}> =>
    v4Fetch<{readonly inheritExternalMcp: boolean}>(
      '/api/v4/settings/cli-runtime',
    ),

  setCliRuntimeSettings: (body: {
    readonly inheritExternalMcp: boolean;
  }): Promise<{readonly inheritExternalMcp: boolean}> =>
    v4Fetch<{readonly inheritExternalMcp: boolean}>(
      '/api/v4/settings/cli-runtime',
      {method: 'PUT', body},
    ),

  convertToTeam: (
    sessionId: string,
    body?: {readonly disclosureScope?: string},
  ): Promise<{readonly session: MasterSession}> =>
    v4Fetch<{readonly session: MasterSession}>(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/convert-to-team`,
      {method: 'POST', body: body ?? {}},
    ),

  sendTurn: (
    sessionId: string,
    body: {
      readonly text: string;
      readonly targetKernel?: KernelId;
      readonly executionMode?: SessionExecutionMode;
      readonly action?:
        'chat' | 'freeze_spec' | 'decompose' | 'execute' | 'ship';
    },
  ): Promise<V4SessionDetail> =>
    v4Fetch<V4SessionDetail>(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/turn`,
      {method: 'POST', body},
    ),

  submitGrilling: (
    sessionId: string,
    body: {
      readonly messageId?: string;
      readonly answers: Readonly<Record<string, string>>;
      readonly acceptRecommended?: boolean;
      readonly freezeSpec?: boolean;
    },
  ): Promise<V4SessionDetail> =>
    v4Fetch<V4SessionDetail>(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/grilling/submit`,
      {method: 'POST', body},
    ),

  appendConsensus: (
    sessionId: string,
    body: {
      readonly authorPrincipalId?: string;
      readonly authorKind?: string;
      readonly entryType: string;
      readonly specAnchorId?: string;
      readonly payload: unknown;
      readonly commit?: boolean;
    },
  ): Promise<{
    readonly entry: ConsensusLogEntry;
    readonly consensusLog: readonly ConsensusLogEntry[];
  }> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/consensus`, {
      method: 'POST',
      body,
    }),

  quantize: async (
    sessionId: string,
    body: {
      readonly items: readonly KanoAhpInputItem[];
      readonly pairwiseMatrix: readonly (readonly number[])[];
    },
  ): Promise<{
    readonly ok: boolean;
    readonly result: QuantizationResult;
    readonly errorMessage?: string;
  }> => {
    try {
      const result = await v4Fetch<QuantizationResult>(
        `/api/v4/sessions/${encodeURIComponent(sessionId)}/quantize`,
        {method: 'POST', body},
      );
      return {ok: true, result};
    } catch (err) {
      if (
        err instanceof V4ApiError &&
        err.status === 422 &&
        err.code === 'AHP_INCONSISTENT' &&
        err.payload['result']
      ) {
        return {
          ok: false,
          result: err.payload['result'] as QuantizationResult,
          errorMessage: err.message,
        };
      }
      throw err;
    }
  },

  saveBoard: (
    sessionId: string,
    body: {
      readonly board: BoardSceneDoc;
      readonly expectedRevision?: number;
    },
  ): Promise<{
    readonly board: BoardSceneDoc;
    readonly specIR: SpecIRContract;
  }> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/board`, {
      method: 'PUT',
      body,
    }),

  saveSpec: (
    sessionId: string,
    body: {
      readonly specIR: SpecIRContract;
      readonly expectedRevision?: number;
    },
  ): Promise<{
    readonly board: BoardSceneDoc;
    readonly specIR: SpecIRContract;
  }> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/spec`, {
      method: 'PUT',
      body,
    }),

  createPin: (
    sessionId: string,
    body: {
      readonly surfaceType: ArtifactSurfaceType;
      readonly anchorJson: string;
      readonly specNodeId?: string;
      readonly promptText: string;
    },
  ): Promise<{readonly pin: ArtifactPin; readonly specIR: SpecIRContract}> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/pins`, {
      method: 'POST',
      body,
    }),

  updatePin: (
    sessionId: string,
    pinId: string,
    body: {
      readonly status?: 'waiting_on_agent' | 'waiting_on_human' | 'resolved';
      readonly replyText?: string;
      readonly askAgent?: boolean;
    },
  ): Promise<{readonly pin: ArtifactPin; readonly detail?: V4SessionDetail}> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/pins/${encodeURIComponent(pinId)}`,
      {method: 'PATCH', body},
    ),

  decomposeTasks: (
    sessionId: string,
    body?: {readonly force?: boolean},
  ): Promise<{
    readonly plan: TaskDecompositionPlan;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/tasks/decompose`,
      {method: 'POST', body: body ?? {}},
    ),

  mutateTasks: (
    sessionId: string,
    mutation: TaskMutation,
  ): Promise<{readonly plan: TaskDecompositionPlan}> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/tasks/mutate`, {
      method: 'PATCH',
      body: mutation,
    }),

  executeTasks: (
    sessionId: string,
    body?: {
      readonly resumeOnly?: boolean;
      readonly taskIds?: readonly string[];
    },
  ): Promise<{
    readonly plan: TaskDecompositionPlan;
    readonly diffs: readonly TurnDiffSnapshot[];
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/tasks/execute`, {
      method: 'POST',
      body: body ?? {},
    }),

  resolveConversationFiles: (
    sessionId: string,
    refs: readonly string[],
    threadId?: string,
  ) =>
    v4Fetch<
      Record<
        string,
        | import('../../../shared/conversation-files.ts').ConversationFileTarget
        | null
      >
    >(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/conversation-files?thread=${encodeURIComponent(threadId ?? '')}`,
      {method: 'POST', body: {references: refs}},
    ),
  readConversationFile: (sessionId: string, path: string, threadId?: string) =>
    v4Fetch<{path: string; content: string}>(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/conversation-files?thread=${encodeURIComponent(threadId ?? '')}&path=${encodeURIComponent(path)}`,
    ),
  workspaceRoot: (sessionId: string, threadId?: string) =>
    v4Fetch<{name: string}>(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/conversation-files?view=root&thread=${encodeURIComponent(threadId ?? '')}`,
    ),
  workspaceTree: (sessionId: string, path: string, threadId?: string) =>
    v4Fetch<
      import('../../../shared/workspace-browser.ts').WorkspaceTreeEntry[]
    >(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/conversation-files?view=tree&thread=${encodeURIComponent(threadId ?? '')}&path=${encodeURIComponent(path)}`,
    ),
  searchWorkspaceFiles: (sessionId: string, query: string, threadId?: string) =>
    v4Fetch<
      import('../../../shared/workspace-browser.ts').WorkspaceTreeEntry[]
    >(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/conversation-files?view=search&thread=${encodeURIComponent(threadId ?? '')}&q=${encodeURIComponent(query)}`,
    ),
  workspacePreview: (sessionId: string, path: string, threadId?: string) =>
    v4Fetch<import('../../../shared/workspace-browser.ts').WorkspacePreview>(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/conversation-files?view=preview&thread=${encodeURIComponent(threadId ?? '')}&path=${encodeURIComponent(path)}`,
    ),
  workspaceAsset: async (
    sessionId: string,
    path: string,
    threadId: string | undefined,
    signal: AbortSignal,
  ) => {
    const cfg = getBridgeConfig();
    const response = await fetch(
      `${cfg.apiBaseUrl}/api/v4/sessions/${encodeURIComponent(sessionId)}/conversation-files?view=asset&thread=${encodeURIComponent(threadId ?? '')}&path=${encodeURIComponent(path)}`,
      {signal, headers: {Authorization: 'Bearer ' + cfg.sessionToken}},
    );
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response.blob();
  },
  listFiles: (
    sessionId: string,
  ): Promise<{
    readonly workspacePath: string;
    readonly files: readonly WorkspaceFileEntry[];
  }> => v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/files`),

  readFile: (
    sessionId: string,
    relPath: string,
  ): Promise<WorkspaceFileContent> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/file?path=${encodeURIComponent(relPath)}`,
    ),

  listDiffs: (
    sessionId: string,
  ): Promise<{readonly diffs: readonly TurnDiffSnapshot[]}> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/diffs`),

  runShipReview: async (
    sessionId: string,
    body?: {
      readonly reviewDepth?: 'fast' | 'standard' | 'deep';
      readonly reviewerKernel?: KernelId;
      readonly policyMode?: 'shadow' | 'enforced';
    },
  ): Promise<{
    readonly blocked: boolean;
    readonly errorMessage?: string;
    readonly review?: ShipReviewBundle;
    readonly detail?: V4SessionDetail;
  }> => {
    try {
      const res = await v4Fetch<{
        readonly review: ShipReviewBundle;
        readonly detail: V4SessionDetail;
      }>(`/api/v4/sessions/${encodeURIComponent(sessionId)}/ship`, {
        method: 'POST',
        body: body ?? {},
      });
      return {blocked: false, review: res.review, detail: res.detail};
    } catch (err) {
      if (
        err instanceof V4ApiError &&
        err.status === 409 &&
        err.code === 'SELF_APPROVAL_BLOCKED'
      ) {
        return {blocked: true, errorMessage: err.message};
      }
      throw err;
    }
  },

  submitShipVerdict: (
    sessionId: string,
    reviewId: string,
    body: {
      readonly verdict: 'passed' | 'rejected';
      readonly comment?: string;
    },
  ): Promise<{
    readonly review: ShipReviewBundle;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/ship/${encodeURIComponent(reviewId)}/verdict`,
      {method: 'POST', body},
    ),

  getProjectVerification: (
    sessionId: string,
  ): Promise<ProjectVerificationConfig> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/verification`),

  saveProjectVerification: (
    sessionId: string,
    body: {
      readonly repositoryId: string;
      readonly expectedRevision: number;
      readonly command: string;
    },
  ): Promise<ProjectVerificationConfig> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/verification`, {
      method: 'PATCH',
      body,
    }),

  deliverSession: (
    sessionId: string,
    body?: {readonly appName?: string; readonly versionTag?: string},
  ): Promise<{
    readonly deliveredCommitSha: string;
    readonly deliveryBranch: string;
    readonly hostedApp: HostedAppCard;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/deliver`, {
      method: 'POST',
      body: body ?? {},
    }),

  mergeDelivery: (
    sessionId: string,
  ): Promise<{
    readonly mergedCommitSha: string;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/deliver/merge`, {
      method: 'POST',
      body: {},
    }),

  listKernels: (): Promise<{
    readonly kernels: readonly NativeKernelCard[];
    readonly roleRouting: Record<TaskNodeRole, KernelId>;
  }> => v4Fetch('/api/v4/kernels'),

  probeKernels: (): Promise<{
    readonly kernels: readonly NativeKernelCard[];
    readonly roleRouting: Record<TaskNodeRole, KernelId>;
  }> => v4Fetch('/api/v4/kernels/probe', {method: 'POST', body: {}}),

  updateKernelRouting: (
    roleRouting: Partial<Record<TaskNodeRole, KernelId>>,
  ): Promise<{readonly roleRouting: Record<TaskNodeRole, KernelId>}> =>
    v4Fetch('/api/v4/kernels/routing', {
      method: 'PUT',
      body: {roleRouting},
    }),

  listCollab: (
    sessionId: string,
    reader?: string,
  ): Promise<{readonly items: readonly CollabFeedItem[]}> => {
    const query = new URLSearchParams({sessionId});
    if (reader) {
      query.set('reader', reader);
    }
    return v4Fetch(`/api/v4/collab?${query.toString()}`);
  },

  postCollab: (body: {
    readonly sessionId: string;
    readonly fromKernel: KernelId;
    readonly toKernel: KernelId;
    readonly kind: string;
    readonly taskId?: string;
    readonly audienceScope?: string;
    readonly content: string;
  }): Promise<{readonly item: CollabFeedItem}> =>
    v4Fetch('/api/v4/collab', {method: 'POST', body}),

  listApps: (): Promise<{readonly apps: readonly HostedAppCard[]}> =>
    v4Fetch('/api/v4/apps'),

  controlApp: (
    appId: string,
    action: 'start' | 'stop' | 'restart' | 'fork_v2',
  ): Promise<{
    readonly app: HostedAppCard;
    readonly forkedSession?: MasterSession;
  }> =>
    v4Fetch(`/api/v4/apps/${encodeURIComponent(appId)}/control`, {
      method: 'POST',
      body: {action},
    }),

  subscribeEvents: (onEvent: (ev: V4SseEnvelope) => void): (() => void) => {
    const cfg = getBridgeConfig();
    const url = `${cfg.apiBaseUrl}/api/events?token=${encodeURIComponent(cfg.sessionToken)}`;
    const es = new EventSource(url);
    es.onmessage = msg => {
      try {
        const parsed = JSON.parse(msg.data) as V4SseEnvelope;
        if (parsed && typeof parsed.type === 'string') {
          onEvent(parsed);
        }
      } catch {
        // Ignore malformed SSE frame.
      }
    };
    return () => es.close();
  },

  // Magpie-inspired Model Gateway, Providers, Routing, Profiles, Agents, Connectors
  getGateway: (sync = false): Promise<GatewaySnapshot> =>
    v4Fetch<GatewaySnapshot>(
      sync ? '/api/v4/gateway?sync=1' : '/api/v4/gateway',
    ),

  syncLocalGateway: (): Promise<{
    readonly sync: import('./v4-types.ts').GatewayLocalSyncResult;
    readonly gateway: GatewaySnapshot;
  }> => v4Fetch('/api/v4/gateway/sync', {method: 'POST', body: {}}),

  getSessionJournal: (
    sessionId: string,
    channelId?: string,
  ): Promise<SessionJournalResponse> =>
    v4Fetch<SessionJournalResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/journal${
        channelId ? `?channelId=${encodeURIComponent(channelId)}` : ''
      }`,
    ),

  resolveSessionDecision: (
    sessionId: string,
    entryId: string,
    body: {
      readonly optionId?: string;
      readonly label: string;
      readonly rationale?: string;
      readonly continueSession?: boolean;
      readonly composerRun?: ConversationRunOptions;
      readonly thinkingLevel?: ChatReasoningEffort;
    },
  ): Promise<{
    readonly ok: boolean;
    readonly entry: import('../../../shared/session-journal-types.ts').SessionJournalEntry;
    readonly continued: boolean;
  }> =>
    v4Fetch(
      `/api/sessions/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(entryId)}/resolve`,
      {
        method: 'POST',
        body,
      },
    ),

  interruptSession: (
    sessionId: string,
  ): Promise<{readonly interrupted: boolean}> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/interrupt`, {
      method: 'POST',
      body: {},
    }),

  retrySessionTurn: (
    sessionId: string,
    body: {
      readonly noticePostId: string;
      readonly turnId?: string;
      readonly composerRun?: ConversationRunOptions;
      readonly thinkingLevel?: ChatReasoningEffort;
    },
  ): Promise<{
    readonly retried: boolean;
    readonly sourcePostId: string;
    readonly turnId?: string;
    readonly attemptId?: number;
    readonly session?: V4SessionDetail;
  }> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/retry`, {
      method: 'POST',
      body,
    }),

  getDashboard: (): Promise<DashboardSummaryPayload> =>
    v4Fetch<DashboardSummaryPayload>('/api/v4/dashboard'),

  upsertProvider: (body: {
    readonly id?: string;
    readonly name: string;
    readonly kind: ProviderPresetKind;
    readonly baseUrl: string;
    readonly newApiKey?: string;
    readonly newKeyLabel?: string;
    readonly models?: readonly ProviderModelEntry[];
    readonly enabled?: boolean;
  }): Promise<{
    readonly provider: ModelProviderRecord;
    readonly gateway: GatewaySnapshot;
  }> => v4Fetch('/api/v4/providers', {method: 'PUT', body}),

  testProvider: (
    providerId: string,
  ): Promise<{
    readonly provider: ModelProviderRecord;
    readonly gateway: GatewaySnapshot;
  }> =>
    v4Fetch(`/api/v4/providers/${encodeURIComponent(providerId)}/test`, {
      method: 'POST',
      body: {},
    }),

  deleteProvider: (
    providerId: string,
  ): Promise<{readonly gateway: GatewaySnapshot}> =>
    v4Fetch(`/api/v4/providers/${encodeURIComponent(providerId)}`, {
      method: 'DELETE',
    }),

  upsertRoutingGroup: (body: {
    readonly id?: string;
    readonly name: string;
    readonly strategy: RoutingStrategy;
    readonly targets: readonly RoutingTarget[];
    readonly failoverEnabled?: boolean;
  }): Promise<{
    readonly group: RoutingGroupRecord;
    readonly gateway: GatewaySnapshot;
  }> => v4Fetch('/api/v4/routing-groups', {method: 'PUT', body}),

  activateProfile: (
    profileId: string,
  ): Promise<{readonly gateway: GatewaySnapshot}> =>
    v4Fetch(`/api/v4/profiles/${encodeURIComponent(profileId)}/activate`, {
      method: 'POST',
      body: {},
    }),

  updateAgentBinding: (
    agentId: string,
    body: {
      readonly bindingKind?: AgentBindingKind;
      readonly providerId?: string | null;
      readonly modelId?: string | null;
      readonly routingGroupId?: string | null;
      readonly harnessId?: KernelId | null;
      readonly systemPrompt?: string;
      readonly enabled?: boolean;
    },
  ): Promise<{readonly gateway: GatewaySnapshot}> =>
    v4Fetch(`/api/v4/agents/${encodeURIComponent(agentId)}`, {
      method: 'PATCH',
      body,
    }),

  updateConnector: (
    connectorId: string,
    body: {
      readonly enabled?: boolean;
      readonly config?: Readonly<Record<string, string>>;
    },
  ): Promise<{
    readonly connector: ExternalConnectorRecord;
    readonly gateway: GatewaySnapshot;
  }> =>
    v4Fetch(`/api/v4/connectors/${encodeURIComponent(connectorId)}`, {
      method: 'PUT',
      body,
    }),

  updatePrivacyMasking: (
    body: Partial<PrivacyMaskingConfig>,
  ): Promise<{
    readonly privacyMasking: PrivacyMaskingConfig;
    readonly gateway: GatewaySnapshot;
  }> => v4Fetch('/api/v4/privacy-masking', {method: 'PUT', body}),

  // Vercel-Board Channels, Threads, Reactions, Queues, Schedules & Co-Edited PRD
  getChannelPostReceipt: (
    sessionId: string,
    requestId: string,
  ): Promise<{readonly received: boolean}> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/post-receipts/${encodeURIComponent(requestId)}`,
    ),

  changePostHistory: (
    sessionId: string,
    channelId: string,
    postId: string,
    action: 'fork' | 'rewind' | 'undo' | 'redo',
    options: {expectedLastPostId?: string; markerId?: string},
  ): Promise<{
    readonly detail: V4SessionDetail;
    readonly channelId: string;
    readonly draft: string;
    readonly draftAttachments?: readonly PostAttachment[];
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/channels/${encodeURIComponent(channelId)}/posts/${encodeURIComponent(postId)}/${action}`,
      {method: 'POST', body: {...options, requestId: crypto.randomUUID()}},
    ),

  postChannelMessage: (
    sessionId: string,
    body: {
      readonly channelId?: string;
      readonly requestId?: string;
      readonly thinkingLevel?: ChatReasoningEffort;
      readonly composerRun?: ConversationRunOptions;
      readonly content: string;
      readonly parentPostId?: string | null;
      readonly attachments?: readonly PostAttachment[];
    },
  ): Promise<{
    readonly post: CollabPostRecord;
    readonly triggeredCommand: string | null;
    readonly spawnedCount: number;
    readonly deliveryState?: 'completed' | 'unconfirmed';
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/posts`, {
      method: 'POST',
      body,
    }),

  reactToPost: (
    sessionId: string,
    postId: string,
    emoji: string,
  ): Promise<{
    readonly post: CollabPostRecord;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/posts/${encodeURIComponent(postId)}/react`,
      {method: 'POST', body: {emoji}},
    ),

  setPostThreadStatus: (
    sessionId: string,
    postId: string,
    status: 'open' | 'resolved',
  ): Promise<{
    readonly post: CollabPostRecord;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/posts/${encodeURIComponent(postId)}/status`,
      {method: 'POST', body: {status}},
    ),

  selectPollOption: (
    sessionId: string,
    postId: string,
    attachmentId: string,
    optionId: string,
  ): Promise<{
    readonly post: CollabPostRecord;
    readonly doc: CollabDocSnapshot;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/posts/${encodeURIComponent(postId)}/poll`,
      {method: 'POST', body: {attachmentId, optionId}},
    ),

  updateHtmlMockup: (
    sessionId: string,
    postId: string,
    attachmentId: string,
    htmlContent: string,
  ): Promise<{
    readonly post: CollabPostRecord;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/posts/${encodeURIComponent(postId)}/mockup`,
      {method: 'PUT', body: {attachmentId, htmlContent}},
    ),

  drainUnreadQueue: (
    sessionId: string,
  ): Promise<{readonly processed: number; readonly detail: V4SessionDetail}> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/unread/drain`,
      {method: 'POST', body: {}},
    ),

  createSchedule: (
    sessionId: string,
    body: {
      readonly channelId?: string;
      readonly targetAgentId: string;
      readonly intervalLabel: string;
      readonly promptText: string;
    },
  ): Promise<{
    readonly schedule: ScheduledTriggerRecord;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/schedules`,
      {method: 'POST', body},
    ),

  runScheduleNow: (
    scheduleId: string,
  ): Promise<{
    readonly schedule: ScheduledTriggerRecord;
    readonly dashboard: DashboardSummaryPayload;
  }> =>
    v4Fetch(`/api/v4/collab/schedules/${encodeURIComponent(scheduleId)}/run`, {
      method: 'POST',
      body: {},
    }),

  deleteSchedule: (scheduleId: string): Promise<{readonly ok: boolean}> =>
    v4Fetch(`/api/v4/collab/schedules/${encodeURIComponent(scheduleId)}`, {
      method: 'DELETE',
    }),

  updateCollabDocBlock: (
    sessionId: string,
    blockId: string,
    body: {
      readonly markdown: string;
      readonly title?: string;
      readonly alreadyShared?: boolean;
    },
  ): Promise<{
    readonly doc: CollabDocSnapshot;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/doc/blocks/${encodeURIComponent(blockId)}`,
      {method: 'PATCH', body},
    ),

  commentCollabDocBlock: (
    sessionId: string,
    blockId: string,
    body: {
      readonly text: string;
      readonly channelId?: string;
      readonly anchorQuote?: string;
      readonly suggestedReplacement?: string;
      readonly queuedForSteering?: boolean;
    },
  ): Promise<{
    readonly doc: CollabDocSnapshot;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/doc/blocks/${encodeURIComponent(blockId)}/comment`,
      {method: 'POST', body},
    ),

  updateDocComment: (
    sessionId: string,
    blockId: string,
    commentId: string,
    body: {
      readonly action:
        'resolve' | 'reopen' | 'accept' | 'dismiss' | 'reply' | 'toggle_queue';
      readonly replyText?: string;
    },
  ): Promise<{
    readonly doc: CollabDocSnapshot;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/doc/blocks/${encodeURIComponent(blockId)}/comments/${encodeURIComponent(commentId)}`,
      {method: 'PATCH', body},
    ),

  applyQueuedDocComments: (
    sessionId: string,
    body: {
      readonly prompt?: string;
      readonly commentIds?: readonly string[];
    },
  ): Promise<{
    readonly doc: CollabDocSnapshot;
    readonly specIR: SpecIRContract;
    readonly appliedCount: number;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/doc/apply-comments`,
      {method: 'POST', body},
    ),

  runNestedReviewCouncil: (
    sessionId: string,
    body?: {readonly focusBlockId?: string},
  ): Promise<{
    readonly doc: CollabDocSnapshot;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/doc/council-review`,
      {method: 'POST', body: body ?? {}},
    ),

  compilePrdToSpec: (
    sessionId: string,
  ): Promise<{
    readonly specIR: SpecIRContract;
    readonly board: BoardSceneDoc;
    readonly doc: CollabDocSnapshot;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/doc/compile-spec`,
      {method: 'POST', body: {}},
    ),

  getCollabDocSyncInfo: (
    sessionId: string,
  ): Promise<{
    readonly roomKey: string;
    readonly localWsUrl: string;
    readonly peerCount: number;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/doc/sync-info`,
    ),

  getWorkspaceGitInfo: (workspacePath?: string): Promise<WorkspaceGitInfo> =>
    v4Fetch<WorkspaceGitInfo>(
      `/api/v4/workspace/git-info?path=${encodeURIComponent(workspacePath ?? '.')}`,
    ),

  checkoutWorkspaceBranch: (body: {
    readonly folderPath: string;
    readonly branch: string;
  }): Promise<{readonly ok: boolean; readonly currentBranch: string}> =>
    v4Fetch('/api/v4/workspace/checkout-branch', {method: 'POST', body}),

  unfurlLink: (url: string): Promise<UnfurledLinkMeta> =>
    v4Fetch<UnfurledLinkMeta>('/api/v4/posts/unfurl', {
      method: 'POST',
      body: {url},
    }),

  getCommandBundle: (
    role = 'master',
    maxHotTools = 8,
  ): Promise<{readonly bundle: AgentToolBundle}> =>
    v4Fetch(
      `/api/v4/commands/bundle?role=${encodeURIComponent(role)}&maxHotTools=${maxHotTools}`,
    ),

  searchCommandCatalog: (params?: {
    readonly q?: string;
    readonly domain?: CommandDomain;
    readonly limit?: number;
  }): Promise<{readonly entries: readonly CommandCatalogEntry[]}> => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.domain) qs.set('domain', params.domain);
    if (params?.limit) qs.set('limit', String(params.limit));
    return v4Fetch(`/api/v4/commands/catalog?${qs.toString()}`);
  },

  dispatchCommand: (
    sessionId: string,
    body: {
      readonly commandId: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly actor?: CommandActor;
      readonly expectedRevision?: number;
      readonly idempotencyKey?: string;
      readonly confirmed?: boolean;
    },
  ): Promise<CommandDispatchResult> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/commands/dispatch`,
      {method: 'POST', body},
    ),

  undoCommand: (
    sessionId: string,
    executionId: string,
  ): Promise<CommandDispatchResult> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/commands/undo`, {
      method: 'POST',
      body: {executionId},
    }),

  listCommandApprovals: (
    sessionId: string,
    status?: ApprovalStatus,
  ): Promise<{readonly approvals: readonly PendingApprovalRecord[]}> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/commands/approvals${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),

  resolveCommandApproval: async (
    sessionId: string,
    approvalId: string,
    body: {
      readonly action: 'approve' | 'reject';
      readonly note?: string;
      readonly expectedApprovalRevision?: number;
    },
  ): Promise<{readonly approval: PendingApprovalRecord}> => {
    if (window.harnessless?.resolveCommandApproval) {
      const revision = body.expectedApprovalRevision ?? 1;
      return window.harnessless.resolveCommandApproval({
        sessionId,
        approvalId,
        ...body,
        expectedApprovalRevision: revision,
      });
    }
    return v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/commands/approvals/${encodeURIComponent(approvalId)}`,
      {method: 'POST', body},
    );
  },

  listPackets: (
    sessionId: string,
  ): Promise<{readonly packets: readonly ChangePacketRecord[]}> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/packets`),

  listDecisions: (
    sessionId: string,
    packetId?: string,
  ): Promise<{readonly decisions: readonly DecisionLedgerItem[]}> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/decisions${packetId ? `?packetId=${encodeURIComponent(packetId)}` : ''}`,
    ),

  getScopedCandidateReview: (
    sessionId: string,
    threadId: string,
    page?: {
      readonly commit?: string;
      readonly file?: string;
      readonly offset?: number;
    },
  ): Promise<BotCandidateReviewPage> => {
    const params = new URLSearchParams();
    if (page?.commit) params.set('commit', page.commit);
    if (page?.file) params.set('file', page.file);
    if (page?.offset !== undefined) params.set('offset', String(page.offset));
    return v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/swarm/threads/${encodeURIComponent(threadId)}/candidate?${params}`,
    );
  },

  createAgentPersona: (body: {
    readonly displayName: string;
    readonly handle?: string;
    readonly roleKey?: AgentRoleKey;
    readonly avatarKey?: string;
    readonly bindingKind?: AgentBindingKind;
    readonly providerId?: string | null;
    readonly modelId?: string | null;
    readonly routingGroupId?: string | null;
    readonly harnessId?: KernelId | null;
    readonly systemPrompt?: string;
  }): Promise<{
    readonly agent: AgentPersonaRecord;
    readonly gateway: GatewaySnapshot;
  }> => v4Fetch('/api/v4/agents', {method: 'POST', body}),

  deleteAgentPersona: (
    agentId: string,
  ): Promise<{readonly ok: boolean; readonly gateway: GatewaySnapshot}> =>
    v4Fetch(`/api/v4/agents/${encodeURIComponent(agentId)}`, {
      method: 'DELETE',
    }),

  createChannel: (
    sessionId: string,
    body: {
      readonly title: string;
      readonly slug?: string;
      readonly description?: string;
    },
  ): Promise<{
    readonly channel: CollabChannelRecord;
    readonly detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/collab/channels`,
      {method: 'POST', body},
    ),

  getDetectedClis: (refresh = false): Promise<LocalCliRegistrySnapshot> =>
    v4Fetch(`/api/v4/cli/detected${refresh ? '?refresh=1' : ''}`),

  getSuperAgentOverview: (): Promise<SuperAgentOverviewPayload> =>
    v4Fetch('/api/v4/superagent/overview'),

  seedParallelWorkflows: (
    language?: 'en' | 'zh-CN',
  ): Promise<SuperAgentOverviewPayload> =>
    v4Fetch('/api/v4/superagent/seed-parallel', {
      method: 'POST',
      body: {language},
    }),

  updateProactiveRuleTrust: (
    ruleId: string,
    trustMode: ProactiveTrustMode,
  ): Promise<{readonly rules: readonly ProactiveRuleRecord[]}> =>
    v4Fetch(`/api/v4/superagent/rules/${encodeURIComponent(ruleId)}`, {
      method: 'PATCH',
      body: {trustMode},
    }),

  getSessionPlan: (
    sessionId: string,
    channelId?: string,
  ): Promise<{readonly plan: SessionPlanView}> => {
    const qs = channelId ? `?channelId=${encodeURIComponent(channelId)}` : '';
    return v4Fetch(`/api/sessions/${encodeURIComponent(sessionId)}/plan${qs}`);
  },

  getTwinGraph: (
    sessionId: string,
  ): Promise<{readonly graph: TwinWorkflowGraph}> =>
    v4Fetch(`/api/v4/sessions/${encodeURIComponent(sessionId)}/twin-graph`),

  advanceTwinGraph: (
    sessionId: string,
    note?: string,
  ): Promise<{readonly graph: TwinWorkflowGraph}> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/twin-graph/advance`,
      {method: 'POST', body: {note}},
    ),

  rollbackTwinGraph: (
    sessionId: string,
    targetNodeId: string,
    reason?: string,
  ): Promise<{readonly graph: TwinWorkflowGraph}> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/twin-graph/rollback`,
      {method: 'POST', body: {targetNodeId, reason}},
    ),

  toggleTwinPhase: (
    sessionId: string,
    phaseId: string,
  ): Promise<{readonly graph: TwinWorkflowGraph}> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/twin-graph/toggle-phase`,
      {method: 'POST', body: {phaseId}},
    ),

  listThreads: (
    sessionId?: string,
  ): Promise<{readonly threads: readonly UnifiedThreadProjection[]}> =>
    v4Fetch(
      sessionId
        ? `/api/v4/threads?sessionId=${encodeURIComponent(sessionId)}`
        : '/api/v4/threads',
    ),

  changeThreadHistory: (
    sessionId: string,
    threadId: string,
    anchor: string,
    action: 'fork' | 'rewind',
    expectedLastPostId?: string,
  ): Promise<{
    sessionId: string;
    channelId: string;
    draft: string;
    detail: V4SessionDetail;
  }> =>
    v4Fetch(
      `/api/v4/sessions/${encodeURIComponent(sessionId)}/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(anchor)}/${action}`,
      {
        method: 'POST',
        body: {expectedLastPostId, requestId: crypto.randomUUID()},
      },
    ),

  getThreadEvents: (
    threadId: string,
  ): Promise<{
    readonly thread: UnifiedThreadProjection;
    readonly events: readonly UnifiedThreadEventItem[];
    readonly hiddenEventIds?: readonly string[];
  }> => v4Fetch(`/api/v4/threads/${encodeURIComponent(threadId)}/events`),

  pickDirectory: async (): Promise<string | null> => {
    if (window.harnessless?.pickDirectory) {
      return window.harnessless.pickDirectory();
    }
    return null;
  },

  openExternal: async (url: string): Promise<boolean> => {
    if (window.harnessless?.openExternal) {
      return window.harnessless.openExternal(url);
    }
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  },

  steerThread: (
    threadId: string,
    body: {
      readonly action: 'continue' | 'pause' | 'retry';
      readonly instruction?: string;
      readonly composerRun?: ConversationRunOptions;
      readonly language?: 'en' | 'zh-CN';
    },
  ): Promise<{
    readonly ok?: boolean;
    readonly thread: UnifiedThreadProjection | null;
  }> =>
    v4Fetch(`/api/v4/threads/${encodeURIComponent(threadId)}/steer`, {
      method: 'POST',
      body,
    }),
};
