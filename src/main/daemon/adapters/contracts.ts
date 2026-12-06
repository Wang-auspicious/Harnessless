/**
 * Universal Multi-Agent Adapter Hub, Scoped `forge_station` MCP, and
 * Concurrency Slot Broker contracts.
 */

import type {
  AdapterOperationalProfile,
  AgentAdapterManifest,
  AgentRole,
  AttentionItem,
  GraphNode,
  ModelCatalogEntry,
  PermissionTier,
  SlotLoadSnapshot,
} from '../../../shared/types.ts';
import type {ExecutionMode} from '../../../shared/v3-types.ts';
import type {
  AudienceScope,
  CollabBus,
  CollabMessage,
  CollabMessageKind,
  CollabPostInput,
  CollabQueryOptions,
  DelegateKernelRequest,
  DelegateKernelResult,
} from './collab-bus.ts';
import type {NativeKernelStatus} from './native-kernels.ts';

export type {
  AudienceScope,
  CollabMessage,
  CollabMessageKind,
  CollabPostInput,
  CollabQueryOptions,
  DelegateKernelRequest,
  DelegateKernelResult,
  NativeKernelStatus,
};

export interface McpSubmissionPayload {
  readonly summary: string;
  readonly specConfirmedFacts: readonly string[];
  readonly agentHypotheses: readonly string[];
  readonly openConflicts: readonly string[];
  readonly certifiedCriteriaIds: readonly string[];
}

export interface McpHindsightBridge {
  recall(query: string, limit?: number): unknown;
  reflect(question: string): unknown;
  retainObserved(
    title: string,
    claim: string,
    subjectKey?: string,
    confidence?: number,
  ): unknown;
}

export interface McpAttemptRegistrationInput {
  readonly hubId: string;
  readonly missionId?: string;
  readonly changeId: string;
  readonly nodeId: string;
  readonly worktreePath: string;
  readonly contractMarkdown: string;
  readonly executionMode?: ExecutionMode;
  readonly fileScope?: readonly string[];
  readonly collabBus?: CollabBus;
  readonly agentIdentity?: string;
  readonly audienceScope?: AudienceScope;
  readonly onCollabDelegate?: (
    req: DelegateKernelRequest,
  ) => DelegateKernelResult | Promise<DelegateKernelResult>;
  readonly hindsight?: McpHindsightBridge;
  readonly onProgress?: (summary: string) => void;
  readonly onAskHuman?: (
    question: string,
    options: readonly string[],
    contextSnippet: string,
  ) => AttentionItem;
  readonly onProposeAmendment?: (
    title: string,
    description: string,
    gateCommand?: string,
  ) => GraphNode;
  readonly onSubmitted?: (payload: McpSubmissionPayload) => void;
}

export interface McpAttemptRegistration {
  readonly attemptToken: string;
  readonly mcpEndpointUrl: string;
  readonly revoke: () => void;
}

export interface IMcpStationServer {
  readonly baseUrl: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  registerAttempt(input: McpAttemptRegistrationInput): McpAttemptRegistration;
  getSubmission(attemptToken: string): McpSubmissionPayload | null;
}

export interface ProviderSecretResolved {
  readonly providerId: string;
  readonly protocol: 'openai-compatible' | 'anthropic-messages';
  readonly baseUrl: string;
  readonly apiKey: string | null;
  readonly models?: readonly ModelCatalogEntry[];
}

export type ProviderSecretLookup = (
  providerId: string,
) => ProviderSecretResolved | null;

export interface AgentInvocationRequest {
  readonly sessionId: string;
  readonly hubId: string;
  readonly changeId: string | null;
  readonly nodeId: string | null;
  readonly role: AgentRole;
  readonly adapter: AgentAdapterManifest;
  readonly model: string;
  readonly providerId?: string;
  readonly permissionTier: PermissionTier;
  readonly cwd: string;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly readOnly: boolean;
  readonly textOnly?: boolean;
  readonly responseFormat?: 'json_object';
  readonly thinking?: 'off' | 'low' | 'high' | 'max';
  readonly stream?: boolean;
  readonly onToolResult?: (result: {
    name: string;
    callId: string;
    ok: boolean;
  }) => void;
  readonly maxOutputTokens?: number;
  readonly maxToolTurns?: number;
  readonly fileScope?: readonly string[];
  readonly cacheStablePrefix?: boolean;
  readonly mcpEndpointUrl?: string;
  readonly mcpAttemptToken?: string;
  readonly timeoutMs?: number;
  readonly prioritySlot?: boolean;
  readonly signal?: AbortSignal;
  readonly onChunk?: (
    role: 'assistant' | 'tool',
    content: string,
    toolName?: string | null,
  ) => void;
}

export interface AgentInvocationResult {
  readonly outcome: 'completed' | 'rate_limited' | 'env_fault' | 'task_failure';
  readonly finalText: string;
  readonly mcpSubmission: McpSubmissionPayload | null;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly firstTurnCachedTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly durationSec: number;
  readonly diagnostic: string;
  readonly retryAfterSeconds?: number;
}

export interface IAgentAdapterHub {
  acquireAuxiliarySlot?(signal?: AbortSignal): Promise<() => void>;
  probeAdapter(
    manifest: AgentAdapterManifest,
  ): Promise<{readonly ok: boolean; readonly message: string}>;
  probeAllAdapters(): Promise<readonly AdapterOperationalProfile[]>;
  invoke(req: AgentInvocationRequest): Promise<AgentInvocationResult>;
  getSlotLoad(): SlotLoadSnapshot;
}
