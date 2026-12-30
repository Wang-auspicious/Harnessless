import type {NativeHistoryCapabilities} from '../../../shared/cli-history-capabilities.ts';
import type {CliPermissionMode} from '../../../shared/cli-permission-mode.ts';
import {DEFAULT_CLI_PERMISSION_MODE} from '../../../shared/cli-permission-mode.ts';
import type {NativeProviderImage} from '../../providers/native-provider-images.ts';
import type {NativeProviderPrompt} from '../../../shared/native-provider-prompt.ts';
import type {ConversationPlanItem} from '../../../shared/v4-types.ts';
import type {ResolvedInputImage} from '../../media/local-media-store.ts';
import type {
  CliLiveToolEvent,
  LocalCliInvokeRequest,
  LocalCliInvokeResult,
} from '../../providers/local-cli-discovery.ts';
import type {HostBridgeLaunchConfig} from '../../providers/host-control-plane-bridge.ts';
import type {ShellCall} from '../../providers/shell-tool-trace.ts';
import type {WebFetchCall} from '../../providers/web-fetch-receipts.ts';

export type PersistentCliId = 'pi' | 'codex' | 'claude';

export interface PersistentTurnContextUsage {
  readonly reasoningTokens?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly contextWindow?: number;
}

export interface PersistentCliLaunchSpec {
  readonly key: string;
  readonly conversationScope?: string;
  readonly cliId: PersistentCliId;
  readonly cwd: string;
  readonly model?: string;
  readonly thinkingLevel?: LocalCliInvokeRequest['thinkingLevel'];
  readonly systemPrompt?: string;
  readonly readOnly?: boolean;
  readonly hostToolsOnly?: boolean;
  readonly strictToolFree?: boolean;
  readonly scopedWorktree?: boolean;
  readonly permissionMode?: CliPermissionMode;
  readonly inheritExternalMcp?: boolean;
  readonly sessionFile?: string;
  readonly resumeSessionId?: string;
  readonly persistSession?: boolean;
  readonly isolateExtensions?: boolean;
  readonly skillDirs?: readonly string[];
  readonly hostBridge?: HostBridgeLaunchConfig;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly commandOverride?: {
    readonly executable: string;
    readonly prefix: readonly string[];
  };
}

export interface PersistentCliTurnRequest {
  readonly prompt: string;
  readonly decisionDelta?: string;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly model?: string;
  readonly thinkingLevel?: LocalCliInvokeRequest['thinkingLevel'];
  readonly inputImages?: readonly ResolvedInputImage[];
  readonly idleTimeoutMs?: number;
  readonly hardCeilingMs?: number;
  readonly workerClock?: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: (kind: 'summary' | 'text', delta: string) => void;
  readonly onProviderRetry?: (
    reason: 'server_overloaded' | 'stream_retry',
  ) => void;
  readonly onThreadStarted?: (threadId: string) => void;
  readonly onSteerReady?: () => void;
  readonly onToolEvent?: (event: CliLiveToolEvent) => void;
  readonly onPlan?: (items: readonly ConversationPlanItem[]) => void;
  readonly hostPermission?: import('../project-operation-permission.ts').ProjectHostPermission;
  readonly onNativePrompt?: (prompt: NativeProviderPrompt) => void;
  readonly onNativeImage?: (image: NativeProviderImage) => void;
  readonly onCommentary?: (id: string, text: string) => void;
  readonly onShellCalls?: (calls: readonly ShellCall[]) => void;
  readonly onWebFetch?: (call: WebFetchCall) => void;
  readonly onContextUsage?: (usage: PersistentTurnContextUsage) => void;
  readonly permissionMode?: CliPermissionMode;
}

export interface NativeRewindOutcome {
  readonly ok: boolean;
  readonly newSessionFile?: string;
  readonly newProviderSessionId?: string;
  readonly removedText?: string;
  readonly resetSession?: boolean;
  readonly reason?: string;
}

export interface NativeForkOutcome {
  readonly ok: boolean;
  readonly newSessionFile?: string;
  readonly newProviderSessionId?: string;
  readonly reason?: string;
}

export interface PersistentCliHandle {
  readonly cliId: PersistentCliId;
  readonly key: string;
  readonly identity: string;
  readonly capabilities: NativeHistoryCapabilities;
  readonly isAlive: boolean;
  readonly isRunning: boolean;
  readonly providerSessionId?: string;
  readonly currentSessionFile?: string;
  readonly lastUsedAt: number;
  runTurn(req: PersistentCliTurnRequest): Promise<LocalCliInvokeResult>;
  steer(text: string): Promise<boolean>;
  setPermissionMode?(mode: CliPermissionMode): Promise<boolean>;
  rewindBeforeMessage?(input: {
    readonly targetText?: string;
    readonly entryId?: string;
    readonly turnIndex?: number;
  }): Promise<NativeRewindOutcome>;
  forkAtMessage?(input: {
    readonly targetText?: string;
    readonly entryId?: string;
  }): Promise<NativeForkOutcome>;
  interrupt(graceMs?: number): Promise<'graceful' | 'reaped' | 'idle'>;
  close(): Promise<void>;
}

export function buildPersistentIdentity(spec: PersistentCliLaunchSpec): string {
  return JSON.stringify({
    cliId: spec.cliId,
    ...(spec.cliId === 'codex' ? {model: spec.model?.trim() || null} : {}),
    conversationScope: spec.conversationScope,
    cwd: spec.cwd,
    readOnly: Boolean(spec.readOnly),
    strictToolFree: Boolean(spec.strictToolFree),
    scopedWorktree: Boolean(spec.scopedWorktree),
    permissionMode: spec.permissionMode ?? DEFAULT_CLI_PERMISSION_MODE,
    inheritExternalMcp: Boolean(spec.inheritExternalMcp),
    sessionFile: spec.sessionFile ?? null,
    resumeSessionId: spec.resumeSessionId ?? null,
    isolateExtensions: Boolean(spec.isolateExtensions),
    skillDirs: spec.skillDirs ?? [],
    hasHostBridge: Boolean(spec.hostBridge),
    hostToolsOnly: Boolean(spec.hostToolsOnly),
  });
}
