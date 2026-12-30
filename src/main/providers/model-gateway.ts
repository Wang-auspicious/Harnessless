import {
  isProviderUsageLimit,
  modelAccessDenied,
} from '../../shared/turn-notice-classifier.ts';
import {
  DEFAULT_CLI_PERMISSION_MODE,
  type CliPermissionMode,
} from '../../shared/cli-permission-mode.ts';
import {resolveCliPermissionMode} from '../../shared/cli-permission-support.ts';
import {isModelDeprecatedError} from '../../shared/retired-cli-models.ts';
/**
 * Unified Model Gateway, Provider/Account Pooling, Routing Groups, Named Profiles,
 * Agent Persona Bindings, External Connectors, and Local Privacy Secret Masking.
 */

import {randomUUID} from 'node:crypto';
import {
  DEEPSEEK_MODELS,
  deepSeekCatalog,
  deepSeekModelId,
  isDeepSeekOfficial,
  openAiEndpoint,
  providerHttpError,
  redactProviderDiagnostic,
} from './deepseek-api.ts';
import type {
  IGitWorktreeManager,
  ISandboxProcessRunner,
} from '../verification/sandbox/contracts.ts';
import {readFileSync, statSync} from 'node:fs';
import type {ResolvedInputImage} from '../media/local-media-store.ts';
import {runNativeApiSession} from './native-api.ts';
import {BUILTIN_ADAPTER_MANIFESTS} from '../persistence/schema.ts';
import type {BotProviderRoute} from '../../shared/bot-workspace.ts';
import {ForgeError} from '../../shared/errors.ts';
import {
  BENCHMARK_PI_MODEL,
  benchmarkModelLocked,
  benchmarkTimeoutMs,
  blockBenchmarkModelRoute,
} from './benchmark-model-lock.ts';
import type {HostBridgeLaunchConfig} from './host-control-plane-bridge.ts';
import {
  invokeLocalCli,
  pickBestCallableCliModel,
  type CliToolTraceItem,
  type LocalCliInvokeRequest,
  type LocalCliId,
  type LocalCliInvokeResult,
} from './local-cli-discovery.ts';
import type {
  AgentBindingKind,
  AgentPersonaRecord,
  AgentRoleKey,
  ChatReasoningEffort,
  ConnectorKind,
  ExternalConnectorRecord,
  GatewayLocalSyncResult,
  GatewaySnapshot,
  KernelId,
  ModelProfileRecord,
  ModelProviderRecord,
  PrivacyMaskingConfig,
  ProviderApiKeyEntry,
  ProviderModelEntry,
  ProviderPresetKind,
  RoutingGroupRecord,
  RoutingStrategy,
  RoutingTarget,
  TurnNoticeRecord,
  TurnRetryState,
  V4SseEvent,
} from '../../shared/v4-types.ts';
import {
  classifyModelFailure,
  ModelGatewayCallError,
  parseRetryAfterMs,
  retryWithBackoff,
} from './gateway-resilience.ts';
import {createStreamIdleWatchdog} from './stream-idle-watchdog.ts';
import {
  discoverLocalMagpieAsync,
  discoverLocalMagpieSync,
  type MagpieGatewayDiscovery,
} from './magpie-sync.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {DatabaseSync} from 'node:sqlite';

interface InternalKeyEntry {
  readonly id: string;
  readonly label: string;
  readonly rawKey: string;
  readonly enabled: boolean;
  readonly quotaExhausted?: boolean;
}

interface SqlRow {
  [key: string]: unknown;
}

const DEFAULT_PRIVACY_CONFIG: PrivacyMaskingConfig = {
  enabled: false,
  maskSecrets: true,
  maskEmails: true,
  allowDomains: ['example.com', '.test', '.invalid'],
};

const SEED_PROVIDERS: readonly {
  readonly id: string;
  readonly name: string;
  readonly kind: ProviderPresetKind;
  readonly baseUrl: string;
  readonly priority: number;
  readonly models: readonly ProviderModelEntry[];
}[] = [
  {
    id: 'prov-deepseek',
    name: 'DeepSeek',
    kind: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    priority: 10,
    models: DEEPSEEK_MODELS,
  },
  {
    id: 'prov-anthropic',
    name: 'Anthropic',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    priority: 20,
    models: [
      {
        id: 'claude-sonnet-4-6',
        label: 'Claude Sonnet 4.6',
        contextK: 200,
        supportsTools: true,
        supportsReasoning: true,
      },
      {
        id: 'claude-opus-4-6',
        label: 'Claude Opus 4.6',
        contextK: 200,
        supportsTools: true,
        supportsReasoning: true,
      },
    ],
  },
  {
    id: 'prov-openai',
    name: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    priority: 30,
    models: [
      {
        id: 'gpt-6.2-sol',
        label: 'GPT-6.2 Sol',
        contextK: 500,
        supportsTools: true,
        supportsReasoning: true,
      },
      {
        id: 'gpt-6.2-astra',
        label: 'GPT-6.2 Astra',
        contextK: 500,
        supportsTools: true,
        supportsReasoning: true,
      },
    ],
  },
  {
    id: 'prov-gemini',
    name: 'Google Gemini',
    kind: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    priority: 40,
    models: [
      {
        id: 'gemini-4-neon-high',
        label: 'Gemini 4 Neon High',
        contextK: 1000,
        supportsTools: true,
        supportsReasoning: true,
      },
      {
        id: 'gemini-4-argon',
        label: 'Gemini 4 Argon',
        contextK: 1000,
        supportsTools: true,
      },
    ],
  },
  {
    id: 'prov-moonshot',
    name: 'Kimi (Moonshot)',
    kind: 'moonshot',
    baseUrl: 'https://api.moonshot.cn/v1',
    priority: 50,
    models: [
      {
        id: 'kimi-k2.5',
        label: 'Kimi K2.5',
        contextK: 256,
        supportsTools: true,
      },
    ],
  },
  {
    id: 'prov-ollama',
    name: 'Ollama (Local)',
    kind: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    priority: 90,
    models: [
      {
        id: 'qwen2.5-coder:32b',
        label: 'Qwen 2.5 Coder 32B',
        contextK: 64,
      },
    ],
  },
];

const SEED_ROUTING_GROUPS: readonly {
  readonly id: string;
  readonly name: string;
  readonly strategy: RoutingStrategy;
  readonly targets: readonly RoutingTarget[];
}[] = [
  {
    id: 'grp-reasoning',
    name: '主力深度推理路由',
    strategy: 'order',
    targets: [
      {
        id: 't-1',
        providerId: 'prov-deepseek',
        modelId: 'deepseek-v4.1-flash',
        maxContextK: 1000,
      },
      {
        id: 't-2',
        providerId: 'prov-openai',
        modelId: 'gpt-6.2-sol',
        maxContextK: 500,
      },
      {
        id: 't-3',
        providerId: 'prov-anthropic',
        modelId: 'claude-sonnet-4-6',
        maxContextK: 200,
      },
      {
        id: 't-4',
        providerId: 'prov-gemini',
        modelId: 'gemini-4-neon-high',
        maxContextK: 1000,
      },
    ],
  },
  {
    id: 'grp-fast',
    name: '快速起草与摘要路由',
    strategy: 'rotate',
    targets: [
      {
        id: 't-f1',
        providerId: 'prov-deepseek',
        modelId: 'deepseek-v4.1-flash',
        maxContextK: 1000,
      },
      {
        id: 't-f2',
        providerId: 'prov-gemini',
        modelId: 'gemini-4-argon',
        maxContextK: 1000,
      },
      {
        id: 't-f3',
        providerId: 'prov-deepseek',
        modelId: 'deepseek-chat',
        maxContextK: 128,
      },
    ],
  },
  {
    id: 'grp-longctx',
    name: '长上下文自动分级路由',
    strategy: 'context-tiered',
    targets: [
      {
        id: 't-l1',
        providerId: 'prov-deepseek',
        modelId: 'deepseek-chat',
        maxContextK: 64,
      },
      {
        id: 't-l2',
        providerId: 'prov-anthropic',
        modelId: 'claude-sonnet-4-6',
        maxContextK: 180,
      },
      {
        id: 't-l3',
        providerId: 'prov-deepseek',
        modelId: 'deepseek-v4.1-flash',
        maxContextK: 1000,
      },
    ],
  },
];

const STALE_MODEL_IDS = new Set([
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'claude-sonnet-4-5',
  'claude-haiku-4-5',
  'claude-opus-4-5',
  'gpt-5.2-codex',
  'gpt-5.2',
  'magpie/auto/deepseek-v4.1-flash',
]);

function cliIdToKernelId(cliId: LocalCliId): KernelId {
  if (cliId === 'claude') return 'claude-code';
  if (cliId === 'gemini') return 'gemini-cli';
  if (cliId === 'codex') return 'codex';
  if (cliId === 'pi') return 'pi';
  if (cliId === 'opencode') return 'opencode';
  return 'master';
}

export function kernelIdToCliId(harnessId: string | null): LocalCliId | null {
  if (!harnessId) return null;
  const map: Partial<Record<string, LocalCliId>> = {
    agy: 'agy',
    codex: 'codex',
    pi: 'pi',
    'claude-code': 'claude',
    claude: 'claude',
    'gemini-cli': 'gemini',
    gemini: 'gemini',
    opencode: 'opencode',
  };
  return map[harnessId] ?? null;
}

interface SeedAgentSpec {
  readonly id: string;
  readonly displayName: string;
  readonly handle: string;
  readonly roleKey: AgentRoleKey;
  readonly avatarKey: string;
  readonly accentColor: string;
  readonly bindingKind: AgentBindingKind;
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly routingGroupId: string | null;
  readonly harnessId: KernelId | null;
  readonly systemPrompt: string;
}

const SEED_AGENTS: readonly SeedAgentSpec[] = [
  {
    id: 'agent-coordinator',
    displayName: '统筹协调官',
    handle: 'coordinator',
    roleKey: 'coordinator',
    avatarKey: 'pi',
    accentColor: '#141413',
    bindingKind: 'cli_harness',
    providerId: null,
    modelId: null,
    routingGroupId: null,
    harnessId: 'pi',
    systemPrompt:
      '你是团队的软件研发统筹协调官，负责推动需求共识收敛、调度各专业角色协同编写 PRD 与 Spec、直接执行真实工作区任务并把控阶段推进与风险。回答务必清晰、可执行，避免空洞术语。',
  },
  {
    id: 'agent-pm',
    displayName: '需求分析官',
    handle: 'pm',
    roleKey: 'pm_analyst',
    avatarKey: 'pi',
    accentColor: '#141413',
    bindingKind: 'cli_harness',
    providerId: null,
    modelId: null,
    routingGroupId: null,
    harnessId: 'pi',
    systemPrompt:
      '你是资深产品需求分析官。负责将自然语言想法拆解为结构化目标、用户故事、范围边界与验收标准，提出关键分叉问题并直接更新协作 PRD 文档。',
  },
  {
    id: 'agent-architect',
    displayName: '系统架构师',
    handle: 'architect',
    roleKey: 'architect',
    avatarKey: 'claude-code',
    accentColor: '#141413',
    bindingKind: 'cli_harness',
    providerId: null,
    modelId: null,
    routingGroupId: null,
    harnessId: 'pi',
    systemPrompt:
      '你是系统架构师。负责评估技术可行性、模块边界、数据流与非功能指标（安全/性能/一致性），将 PRD 转为严谨的结构化 Spec 并维护架构白板。',
  },
  {
    id: 'agent-designer',
    displayName: '交互原型师',
    handle: 'designer',
    roleKey: 'ui_prototyper',
    avatarKey: 'cursor',
    accentColor: '#141413',
    bindingKind: 'cli_harness',
    providerId: null,
    modelId: null,
    routingGroupId: null,
    harnessId: 'pi',
    systemPrompt:
      '你是资深产品交互原型师。负责产出可对比、可交互的 HTML 页面原型与界面规格，帮助团队在需求阶段直观对齐交互方案。',
  },
  {
    id: 'agent-engineer',
    displayName: '开发工程师',
    handle: 'engineer',
    roleKey: 'engineer',
    avatarKey: 'codex',
    accentColor: '#141413',
    bindingKind: 'cli_harness',
    providerId: null,
    modelId: null,
    routingGroupId: null,
    harnessId: 'pi',
    systemPrompt:
      '你是高级软件工程师。负责依据冻结后的 Spec 合同，在隔离 Git Worktree 中按波次编写、测试并验证模块化代码实现。',
  },
  {
    id: 'agent-reviewer',
    displayName: '独立审校官',
    handle: 'reviewer',
    roleKey: 'reviewer',
    avatarKey: 'opencode',
    accentColor: '#141413',
    bindingKind: 'cli_harness',
    providerId: null,
    modelId: null,
    routingGroupId: null,
    harnessId: 'pi',
    systemPrompt:
      '你是独立审校官，严格遵循实现与审校分离原则。负责挑出需求漏洞、竞态边界、契约遗漏及安全风险，提供可落地的修订建议。',
  },
];

const SEED_CONNECTORS: readonly {
  readonly id: string;
  readonly kind: ConnectorKind;
  readonly displayName: string;
  readonly config: Readonly<Record<string, string>>;
}[] = [
  {
    id: 'conn-slack',
    kind: 'slack',
    displayName: 'Slack 频道双向同步',
    config: {channel: '#product-specs', workspace: ''},
  },
  {
    id: 'conn-github',
    kind: 'github',
    displayName: 'GitHub Issues & PRs',
    config: {repo: '', branch: 'main'},
  },
  {
    id: 'conn-notion',
    kind: 'notion',
    displayName: 'Notion 知识库同步',
    config: {databaseId: ''},
  },
  {
    id: 'conn-gdocs',
    kind: 'google_docs',
    displayName: 'Google Docs 协同文档',
    config: {folderUrl: ''},
  },
];

function nowIso(): string {
  return new Date().toISOString();
}

function str(row: SqlRow, key: string): string {
  const v = row[key];
  return typeof v === 'string' ? v : '';
}

function nullableStr(row: SqlRow, key: string): string | null {
  const v = row[key];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function num(row: SqlRow, key: string, fallback = 0): number {
  const v = row[key];
  return typeof v === 'number' ? v : fallback;
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function maskSecretValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****`;
  return `${trimmed.slice(0, 5)}…${trimmed.slice(-4)}`;
}

export function applyPrivacyMask(
  text: string,
  config: PrivacyMaskingConfig,
): {
  readonly maskedText: string;
  readonly tokenMap: Map<string, string>;
} {
  if (!config.enabled || !text) {
    return {maskedText: text, tokenMap: new Map()};
  }
  const tokenMap = new Map<string, string>();
  let out = text;
  let seq = 1;
  const stash = (prefix: string, original: string): string => {
    for (const [placeholder, val] of tokenMap.entries()) {
      if (val === original) return placeholder;
    }
    const placeholder = `{{${prefix}_${seq++}}}`;
    tokenMap.set(placeholder, original);
    return placeholder;
  };

  if (config.maskSecrets) {
    out = out.replace(
      /\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|xoxb-[A-Za-z0-9-]{16,})\b/g,
      match => stash('API_KEY', match),
    );
  }
  if (config.maskEmails) {
    out = out.replace(
      /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g,
      (match, domain: string) => {
        const lower = domain.toLowerCase();
        const allowed = config.allowDomains.some(
          d => lower === d.replace(/^\./, '') || lower.endsWith(d),
        );
        return allowed ? match : stash('EMAIL', match);
      },
    );
  }
  return {maskedText: out, tokenMap};
}

export function restorePrivacyMask(
  text: string,
  tokenMap: ReadonlyMap<string, string>,
): string {
  let out = text;
  for (const [placeholder, original] of tokenMap.entries()) {
    out = out.split(placeholder).join(original);
  }
  return out;
}

// CLI stderr may include the entire prompt, local paths and account metadata.
// Return a reason the operator can act on without persisting the raw transcript.
function cliFailure(result: LocalCliInvokeResult): string {
  const target = [result.cliId, result.model].filter(Boolean).join(' · ');
  if (result.aborted) return `${target}: aborted`;
  if (modelAccessDenied(result.stderr)) {
    const phase = /remote compact task|context compaction/i.test(result.stderr)
      ? ' during context compaction'
      : '';
    return `${target}: model unavailable for this account${phase}`;
  }
  if (isModelDeprecatedError(result.stderr))
    return `${target} 已下线，请在输入框下方切换模型。`;
  if (result.timedOut) return `${target}: request timed out`;
  if (/model_not_found|unknown model/i.test(result.stderr)) {
    return `${target}: model_not_found`;
  }
  if (
    /unauthorized|not authenticated|not logged in|invalid.api.key|\b401\b/i.test(
      result.stderr,
    )
  ) {
    return `${target}: sign-in required`;
  }
  if (isProviderUsageLimit(result.stderr)) {
    return `${target}: ${redactProviderDiagnostic(result.stderr)}`;
  }
  if (/rate.limit|\b429\b/i.test(result.stderr)) {
    return `${target}: rate limit reached`;
  }
  if (/connection error|ECONNRESET|ENOTFOUND|fetch failed/i.test(result.stderr))
    return `${target}: provider connection failed`;
  const detail = redactProviderDiagnostic(result.stderr);
  if (result.exitCode === null)
    return `${target}: could not start CLI${detail ? ': ' + detail : ''}`;
  return result.exitCode === 0
    ? `${target}: empty response`
    : `${target}: CLI exited with code ${result.exitCode}${detail ? ': ' + detail : ''}`;
}

export interface ModelInvocationResult {
  readonly diagnostics?: LocalCliInvokeResult['diagnostics'];
  readonly terminalExit?: true;
  readonly hasNativeImage?: boolean;
  readonly attestedModel?: string;
  readonly isolatedSessionHash?: string;
  readonly mode: 'live-api' | 'live-cli' | 'local-deterministic';
  readonly modelLabel: string;
  readonly providerName: string | null;
  readonly text: string | null;
  readonly thinking?: string;
  readonly toolTraces?: readonly CliToolTraceItem[];
  readonly error?: string;
  readonly notice?: TurnNoticeRecord;
  readonly providerSessionId?: string;
  readonly transcriptPath?: string;
  readonly contextWindowTokens?: number;
}

export class ModelGatewayEngine {
  private readonly worktrees?: IGitWorktreeManager;
  private readonly store: ForgeStore;
  private readonly runner: ISandboxProcessRunner;
  private readonly publish: (event: V4SseEvent) => void;
  private rotateCursor = 0;

  constructor(options: {
    readonly store: ForgeStore;
    readonly runner: ISandboxProcessRunner;
    readonly worktrees?: IGitWorktreeManager;
    readonly publish: (event: V4SseEvent) => void;
  }) {
    this.store = options.store;
    this.runner = options.runner;
    this.worktrees = options.worktrees;
    this.publish = options.publish;
    this.ensureDefaults();
  }

  private get db(): DatabaseSync {
    return this.store.db;
  }

  private botProvider(route: BotProviderRoute) {
    const row = this.db
      .prepare('SELECT * FROM v4_model_providers WHERE id=? AND enabled=1')
      .get(route.providerId) as SqlRow | undefined;
    const record = row && this.mapProvider(row);
    const key = record?.internalKeys.find(
      k => k.id === route.keyId && k.enabled && !k.quotaExhausted,
    );
    if (
      !record ||
      !isDeepSeekOfficial(record.publicRecord.baseUrl) ||
      !key?.rawKey ||
      !/^[\x21-\x7E]+$/.test(key.rawKey)
    ) {
      throw new ForgeError(
        'SETUP_REQUIRED',
        'Select an enabled DeepSeek official provider and an active API key in Bot settings.',
        409,
      );
    }
    if (
      !/^[a-z\d][a-z\d._-]{0,199}$/i.test(route.model) ||
      /^default$/i.test(route.model)
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Enter a DeepSeek API model ID.',
      );
    }
    return {provider: record.publicRecord, key};
  }

  validateBotProvider(route: BotProviderRoute): void {
    this.botProvider(route);
  }

  async invokeBotProvider(input: {
    route: BotProviderRoute;
    sessionId: string;
    cwd?: string;
    systemPrompt: string;
    userPrompt: string;
    decision?: boolean;
    textOnly?: boolean;
    signal?: AbortSignal;
    onResponseText?: (text: string) => void;
  }): Promise<ModelInvocationResult> {
    if (!this.worktrees)
      throw new ForgeError(
        'SETUP_REQUIRED',
        'Native API workspace tools are unavailable.',
        409,
      );
    const {provider, key} = this.botProvider(input.route);
    if (
      !input.decision &&
      !input.textOnly &&
      (!input.cwd ||
        !statSync(input.cwd, {throwIfNoEntry: false})?.isDirectory())
    ) {
      throw new ForgeError(
        'SETUP_REQUIRED',
        'Open a valid project folder before starting a DeepSeek read-only Worker.',
        409,
      );
    }
    const model = deepSeekModelId(input.route.model);
    const modelLabel = `${provider.name} / ${model}`;
    const {maskedText, tokenMap} = applyPrivacyMask(
      input.userPrompt,
      this.getPrivacyMasking(),
    );
    const toolTraces: CliToolTraceItem[] = [];
    let streamedText = '';
    const result = await runNativeApiSession(
      {
        sessionId: input.sessionId,
        hubId: input.sessionId,
        changeId: null,
        nodeId: null,
        role: input.decision ? 'lead' : 'worker',
        adapter: BUILTIN_ADAPTER_MANIFESTS.find(
          manifest => manifest.transport === 'native-api',
        )!,
        model,
        providerId: provider.id,
        permissionTier: 'strict',
        cwd: input.cwd ?? '',
        systemPrompt: input.systemPrompt,
        userPrompt: maskedText,
        readOnly: true,
        textOnly: input.decision || input.textOnly,
        responseFormat: input.decision ? 'json_object' : undefined,
        thinking: input.route.thinking,
        stream: true,
        timeoutMs: 120_000,
        signal: input.signal,
        onChunk: (role, content) => {
          if (role === 'assistant') {
            streamedText += content;
            input.onResponseText?.(restorePrivacyMask(streamedText, tokenMap));
          }
        },
        onToolResult: result =>
          toolTraces.push({
            callId: result.callId,
            toolName: result.name,
            summary: result.ok ? 'Completed' : 'Tool failed',
            ok: result.ok,
          }),
      },
      this.worktrees,
      () => ({
        providerId: provider.id,
        protocol: 'openai-compatible',
        baseUrl: provider.baseUrl,
        apiKey: key.rawKey,
      }),
    );
    return {
      mode: 'live-api',
      modelLabel: result.attestedModel
        ? `${provider.name} / ${result.attestedModel}`
        : provider.name,
      attestedModel: result.attestedModel,
      providerName: provider.name,
      text:
        result.outcome === 'completed'
          ? restorePrivacyMask(
              result.finalText || result.mcpSubmission?.summary || '',
              tokenMap,
            )
          : null,
      error:
        result.outcome === 'completed'
          ? undefined
          : `${modelLabel}: ${result.diagnostic}`,
      toolTraces,
    };
  }

  ensureDefaults(): void {
    const now = nowIso();
    const provCount = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM v4_model_providers')
      .get() as SqlRow;
    if (num(provCount, 'cnt', 0) === 0) {
      const insertProv = this.db.prepare(
        `INSERT OR IGNORE INTO v4_model_providers
         (id, name, kind, base_url, api_keys_json, models_json, enabled, priority, health_status, last_error, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'untested', NULL, ?)`,
      );
      for (const p of SEED_PROVIDERS) {
        const envKey = this.readEnvFallbackKey(p.kind);
        const seedKeys: InternalKeyEntry[] = envKey
          ? [
              {
                id: `${p.id}-env`,
                label: '环境变量自动探测',
                rawKey: envKey,
                enabled: true,
              },
            ]
          : [];
        insertProv.run(
          p.id,
          p.name,
          p.kind,
          p.baseUrl,
          JSON.stringify(seedKeys),
          JSON.stringify(p.models),
          p.priority,
          now,
        );
      }
    }

    const grpCount = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM v4_routing_groups')
      .get() as SqlRow;
    if (num(grpCount, 'cnt', 0) === 0) {
      const insertGrp = this.db.prepare(
        `INSERT OR IGNORE INTO v4_routing_groups
         (id, name, strategy, targets_json, failover_enabled, updated_at)
         VALUES (?, ?, ?, ?, 1, ?)`,
      );
      for (const g of SEED_ROUTING_GROUPS) {
        insertGrp.run(g.id, g.name, g.strategy, JSON.stringify(g.targets), now);
      }
    }

    const agentCount = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM v4_agent_roster')
      .get() as SqlRow;
    if (num(agentCount, 'cnt', 0) === 0) {
      const insertAgent = this.db.prepare(
        `INSERT OR IGNORE INTO v4_agent_roster
         (id, display_name, handle, role_key, avatar_key, accent_color, binding_kind, provider_id, model_id, routing_group_id, harness_id, system_prompt, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      );
      for (const a of SEED_AGENTS) {
        insertAgent.run(
          a.id,
          a.displayName,
          a.handle,
          a.roleKey,
          a.avatarKey,
          a.accentColor,
          a.bindingKind,
          a.providerId,
          a.modelId,
          a.routingGroupId,
          a.harnessId,
          a.systemPrompt,
          now,
        );
      }
    }

    const profileCount = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM v4_model_profiles')
      .get() as SqlRow;
    if (num(profileCount, 'cnt', 0) === 0) {
      const insertProfile = this.db.prepare(
        `INSERT OR IGNORE INTO v4_model_profiles
         (id, name, description, bindings_json, active, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      insertProfile.run(
        'prof-balanced',
        '平衡协同方案',
        '零配置自动绑定本机可用 CLI 与主力模型',
        JSON.stringify({
          coordinator: {
            bindingKind: 'cli_harness',
            harnessId: 'pi',
          },
          pm: {
            bindingKind: 'cli_harness',
            harnessId: 'pi',
          },
          architect: {
            bindingKind: 'cli_harness',
            harnessId: 'pi',
          },
          engineer: {
            bindingKind: 'cli_harness',
            harnessId: 'pi',
          },
          reviewer: {
            bindingKind: 'cli_harness',
            harnessId: 'pi',
          },
        }),
        1,
        now,
      );
      insertProfile.run(
        'prof-fast',
        '极速省流方案',
        '优先低延迟本地 CLI 快速模型完成多轮需求与编码',
        JSON.stringify({
          coordinator: {
            bindingKind: 'cli_harness',
            harnessId: 'pi',
          },
          pm: {
            bindingKind: 'cli_harness',
            harnessId: 'pi',
          },
          architect: {
            bindingKind: 'cli_harness',
            harnessId: 'pi',
          },
        }),
        0,
        now,
      );
      insertProfile.run(
        'prof-local',
        '本地离线方案',
        '仅使用本地 Ollama 模型与本机 CLI 工具',
        JSON.stringify({
          coordinator: {
            bindingKind: 'provider_model',
            providerId: 'prov-ollama',
            modelId: 'qwen2.5-coder:32b',
          },
          pm: {
            bindingKind: 'provider_model',
            providerId: 'prov-ollama',
            modelId: 'qwen2.5-coder:32b',
          },
        }),
        0,
        now,
      );
    }

    const connCount = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM v4_connectors')
      .get() as SqlRow;
    if (num(connCount, 'cnt', 0) === 0) {
      const insertConn = this.db.prepare(
        `INSERT OR IGNORE INTO v4_connectors
         (id, kind, display_name, enabled, config_json, status, last_sync_at, updated_at)
         VALUES (?, ?, ?, 0, ?, 'disconnected', NULL, ?)`,
      );
      for (const c of SEED_CONNECTORS) {
        insertConn.run(
          c.id,
          c.kind,
          c.displayName,
          JSON.stringify(c.config),
          now,
        );
      }
    }

    this.db
      .prepare(
        "UPDATE v4_agent_roster SET avatar_key = 'agy' WHERE id = 'agent-coordinator' AND avatar_key = 'claude-code'",
      )
      .run();

    // Zero-config migration: upgrade stale hardcoded model rows in existing SQLite DBs
    // so agents without manual API keys automatically use the host's verified live local CLI model.
    const staleProvRows = this.db
      .prepare('SELECT id, api_keys_json, models_json FROM v4_model_providers')
      .all() as SqlRow[];
    for (const row of staleProvRows) {
      const id = str(row, 'id');
      const keys = parseJson<InternalKeyEntry[]>(str(row, 'api_keys_json'), []);
      const models = parseJson<ProviderModelEntry[]>(
        str(row, 'models_json'),
        [],
      );
      const hasStale = models.some(m => STALE_MODEL_IDS.has(m.id));
      if (hasStale && keys.length === 0) {
        const freshSeed = SEED_PROVIDERS.find(p => p.id === id);
        if (freshSeed) {
          this.db
            .prepare(
              'UPDATE v4_model_providers SET models_json = ?, updated_at = ? WHERE id = ?',
            )
            .run(JSON.stringify(freshSeed.models), now, id);
        }
      }
    }

    const bestCli = pickBestCallableCliModel();
    if (bestCli) {
      const kernelId = cliIdToKernelId(bestCli.cliId);
      const agentRows = this.db
        .prepare(
          'SELECT id, binding_kind, provider_id, model_id, routing_group_id, harness_id FROM v4_agent_roster',
        )
        .all() as SqlRow[];
      const providersById = new Map(this.listProviders().map(p => [p.id, p]));
      for (const ar of agentRows) {
        const aid = str(ar, 'id');
        const bKind = str(ar, 'binding_kind');
        const pid = nullableStr(ar, 'provider_id');
        const mid = nullableStr(ar, 'model_id');
        const hid = nullableStr(ar, 'harness_id');

        const isStaleModel = Boolean(mid && STALE_MODEL_IDS.has(mid));
        const hasLiveHttpKey =
          pid !== null &&
          Boolean(providersById.get(pid)?.apiKeys.some(k => k.enabled));
        const needsAutoBind =
          isStaleModel ||
          (bKind === 'provider_model' && !hasLiveHttpKey) ||
          (bKind === 'routing_group' && !hasLiveHttpKey) ||
          (bKind === 'cli_harness' && (!hid || !mid));

        if (needsAutoBind) {
          this.db
            .prepare(
              `UPDATE v4_agent_roster
               SET binding_kind = 'cli_harness', provider_id = NULL, model_id = ?, routing_group_id = NULL, harness_id = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(bestCli.model, kernelId, now, aid);
        }
      }
    }

    const isTestRunner =
      process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] === '1' ||
      Boolean(process.env['NODE_TEST_CONTEXT']) ||
      process.argv.includes('--test');
    if (!isTestRunner) {
      const localDiscovery = discoverLocalMagpieSync();
      if (localDiscovery.gatewayUrl && localDiscovery.providers.length > 0) {
        this.applyMagpieDiscovery(localDiscovery);
      }
    }
  }

  applyMagpieDiscovery(
    discovery: MagpieGatewayDiscovery,
  ): GatewayLocalSyncResult {
    const now = nowIso();
    if (!discovery.gatewayUrl || discovery.providers.length === 0) {
      return {
        gatewayUrl: discovery.gatewayUrl,
        reachable: discovery.reachable,
        providersImported: 0,
        modelsImported: 0,
        routingGroupsImported: 0,
        syncedAt: now,
      };
    }

    const activeProvIds = new Set<string>();
    const activeGroupIds = new Set<string>();
    this.store.atomic(() => {
      for (const p of discovery.providers) {
        activeProvIds.add(p.id);
        const keyEntry: InternalKeyEntry[] = [
          {
            id: `${p.id}-auto`,
            label: '本地网关零配置',
            rawKey: discovery.authToken,
            enabled: true,
          },
        ];
        const health = discovery.reachable ? 'ok' : 'untested';
        this.db
          .prepare(
            `INSERT INTO v4_model_providers
             (id, name, kind, base_url, api_keys_json, models_json, enabled, priority, health_status, last_error, updated_at)
             VALUES (?, ?, 'openai-compatible', ?, ?, ?, 1, ?, ?, NULL, ?)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               base_url = excluded.base_url,
               api_keys_json = excluded.api_keys_json,
               models_json = excluded.models_json,
               enabled = 1,
               priority = excluded.priority,
               health_status = CASE WHEN excluded.health_status = 'ok' THEN 'ok' ELSE v4_model_providers.health_status END,
               last_error = CASE WHEN excluded.health_status = 'ok' THEN NULL ELSE v4_model_providers.last_error END,
               updated_at = excluded.updated_at`,
          )
          .run(
            p.id,
            p.name,
            p.baseUrl,
            JSON.stringify(keyEntry),
            JSON.stringify(p.models),
            p.priority,
            health,
            now,
          );
      }

      if (discovery.reachable) {
        const existingMagpie = this.db
          .prepare("SELECT id FROM v4_model_providers WHERE id LIKE 'magpie-%'")
          .all() as SqlRow[];
        for (const row of existingMagpie) {
          const pid = str(row, 'id');
          if (!activeProvIds.has(pid)) {
            this.db
              .prepare('DELETE FROM v4_model_providers WHERE id = ?')
              .run(pid);
          }
        }
      }

      for (const grp of discovery.routingGroups) {
        activeGroupIds.add(grp.id);
        this.db
          .prepare(
            `INSERT INTO v4_routing_groups
             (id, name, strategy, targets_json, failover_enabled, updated_at)
             VALUES (?, ?, ?, ?, 1, ?)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               strategy = excluded.strategy,
               targets_json = excluded.targets_json,
               failover_enabled = 1,
               updated_at = excluded.updated_at`,
          )
          .run(
            grp.id,
            grp.name,
            grp.strategy,
            JSON.stringify(grp.targets),
            now,
          );
      }

      if (discovery.reachable) {
        const existingGroups = this.db
          .prepare(
            "SELECT id FROM v4_routing_groups WHERE id LIKE 'grp-magpie-%'",
          )
          .all() as SqlRow[];
        for (const row of existingGroups) {
          const gid = str(row, 'id');
          if (!activeGroupIds.has(gid)) {
            this.db
              .prepare('DELETE FROM v4_routing_groups WHERE id = ?')
              .run(gid);
          }
        }
      }
    });

    this.publish({type: 'v4.gateway.updated', scope: 'providers'});
    this.publish({type: 'v4.gateway.updated', scope: 'routing'});
    return {
      gatewayUrl: discovery.gatewayUrl,
      reachable: discovery.reachable,
      providersImported: discovery.providers.length,
      modelsImported: discovery.modelCount,
      routingGroupsImported: discovery.routingGroups.length,
      syncedAt: now,
    };
  }

  async syncLocalGateway(options?: {
    readonly configDir?: string;
    readonly cacheDir?: string;
    readonly fetchImpl?: typeof fetch;
  }): Promise<{
    readonly sync: GatewayLocalSyncResult;
    readonly gateway: GatewaySnapshot;
  }> {
    const discovery = await discoverLocalMagpieAsync(options);
    const sync = this.applyMagpieDiscovery(discovery);
    return {sync, gateway: this.getSnapshot()};
  }

  private readEnvFallbackKey(kind: ProviderPresetKind): string {
    const candidates: Record<ProviderPresetKind, readonly string[]> = {
      anthropic: ['ANTHROPIC_API_KEY'],
      openai: ['OPENAI_API_KEY'],
      gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
      deepseek: ['DEEPSEEK_API_KEY'],
      moonshot: ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
      zhipu: ['ZHIPU_API_KEY', 'GLM_API_KEY'],
      openrouter: ['OPENROUTER_API_KEY'],
      ollama: [],
      'openai-compatible': [],
    };
    for (const envName of candidates[kind] ?? []) {
      const val = process.env[envName];
      if (typeof val === 'string' && val.trim().length > 0) {
        return val.trim();
      }
    }
    return '';
  }

  private mapProvider(row: SqlRow): {
    readonly publicRecord: ModelProviderRecord;
    readonly internalKeys: readonly InternalKeyEntry[];
  } {
    const rawKeys = parseJson<InternalKeyEntry[]>(
      str(row, 'api_keys_json'),
      [],
    );
    const publicKeys: ProviderApiKeyEntry[] = rawKeys.map(k => ({
      id: k.id,
      label: k.label,
      keyPreview: maskSecretValue(k.rawKey),
      enabled: k.enabled,
      quotaExhausted: k.quotaExhausted,
    }));
    const models = parseJson<ProviderModelEntry[]>(str(row, 'models_json'), []);
    const healthRaw = str(row, 'health_status');
    const healthStatus: ModelProviderRecord['healthStatus'] =
      healthRaw === 'ok' || healthRaw === 'degraded' || healthRaw === 'error'
        ? healthRaw
        : 'untested';
    return {
      publicRecord: {
        id: str(row, 'id'),
        name: str(row, 'name'),
        kind: str(row, 'kind') as ProviderPresetKind,
        baseUrl: str(row, 'base_url'),
        apiKeys: publicKeys,
        models: isDeepSeekOfficial(str(row, 'base_url'))
          ? deepSeekCatalog(models)
          : models,
        enabled: num(row, 'enabled', 1) === 1,
        priority: num(row, 'priority', 100),
        healthStatus,
        lastError: nullableStr(row, 'last_error'),
        updatedAt: str(row, 'updated_at'),
      },
      internalKeys: rawKeys,
    };
  }

  listProviders(): ModelProviderRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM v4_model_providers ORDER BY priority ASC, name ASC',
      )
      .all() as SqlRow[];
    return rows.map(r => this.mapProvider(r).publicRecord);
  }

  upsertProvider(input: {
    readonly id?: string;
    readonly name: string;
    readonly kind: ProviderPresetKind;
    readonly baseUrl: string;
    readonly apiKeys?: readonly {
      readonly id?: string;
      readonly label: string;
      readonly rawKey?: string;
      readonly enabled?: boolean;
    }[];
    readonly newApiKey?: string;
    readonly newKeyLabel?: string;
    readonly models?: readonly ProviderModelEntry[];
    readonly enabled?: boolean;
    readonly priority?: number;
  }): ModelProviderRecord {
    const id = input.id?.trim() || `prov-${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    const existing = this.db
      .prepare('SELECT * FROM v4_model_providers WHERE id = ?')
      .get(id) as SqlRow | undefined;
    const existingKeys = existing
      ? parseJson<InternalKeyEntry[]>(str(existing, 'api_keys_json'), [])
      : [];
    const existingKeyById = new Map(existingKeys.map(k => [k.id, k]));

    let nextKeys: InternalKeyEntry[] = existingKeys;
    if (input.apiKeys) {
      nextKeys = input.apiKeys.map(k => {
        const kid = k.id?.trim() || `key-${randomUUID().slice(0, 6)}`;
        const prev = existingKeyById.get(kid);
        const rawKey =
          typeof k.rawKey === 'string' && k.rawKey.trim().length > 0
            ? k.rawKey.trim()
            : (prev?.rawKey ?? '');
        return {
          id: kid,
          label: k.label.trim() || 'API Key',
          rawKey,
          enabled: k.enabled ?? true,
        };
      });
    }
    if (
      input.newApiKey?.trim() &&
      !nextKeys.some(key => key.rawKey === input.newApiKey?.trim())
    ) {
      nextKeys = [
        ...nextKeys,
        {
          id: `key-${randomUUID().slice(0, 6)}`,
          label: input.newKeyLabel?.trim() || `Key #${nextKeys.length + 1}`,
          rawKey: input.newApiKey.trim(),
          enabled: true,
        },
      ];
    }

    const models =
      input.models ??
      (existing
        ? parseJson<ProviderModelEntry[]>(str(existing, 'models_json'), [])
        : []);
    const enabled = input.enabled ?? true;
    const priority =
      input.priority ?? (existing ? num(existing, 'priority', 60) : 60);

    if (existing) {
      this.db
        .prepare(
          `UPDATE v4_model_providers
           SET name = ?, kind = ?, base_url = ?, api_keys_json = ?, models_json = ?,
               enabled = ?, priority = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.name.trim(),
          input.kind,
          input.baseUrl.trim(),
          JSON.stringify(nextKeys),
          JSON.stringify(models),
          enabled ? 1 : 0,
          priority,
          now,
          id,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO v4_model_providers
           (id, name, kind, base_url, api_keys_json, models_json, enabled, priority, health_status, last_error, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'untested', NULL, ?)`,
        )
        .run(
          id,
          input.name.trim(),
          input.kind,
          input.baseUrl.trim(),
          JSON.stringify(nextKeys),
          JSON.stringify(models),
          enabled ? 1 : 0,
          priority,
          now,
        );
    }
    this.publish({type: 'v4.gateway.updated', scope: 'providers'});
    const updated = this.db
      .prepare('SELECT * FROM v4_model_providers WHERE id = ?')
      .get(id) as SqlRow;
    return this.mapProvider(updated).publicRecord;
  }

  deleteProvider(providerId: string): void {
    this.db
      .prepare('DELETE FROM v4_model_providers WHERE id = ?')
      .run(providerId);
    this.publish({type: 'v4.gateway.updated', scope: 'providers'});
  }

  async testProviderConnection(
    providerId: string,
  ): Promise<ModelProviderRecord> {
    const row = this.db
      .prepare('SELECT * FROM v4_model_providers WHERE id = ?')
      .get(providerId) as SqlRow | undefined;
    if (!row) {
      throw new ForgeError(
        'NOT_FOUND',
        `Provider "${providerId}" not found`,
        404,
      );
    }
    const mapped = this.mapProvider(row);
    const provider = mapped.publicRecord;
    const activeKey = mapped.internalKeys.find(
      k => k.enabled && k.rawKey.length > 0,
    );
    const now = nowIso();

    let healthStatus: ModelProviderRecord['healthStatus'] = 'untested';
    let lastError: string | null = null;

    if (provider.kind !== 'ollama' && !activeKey) {
      healthStatus = 'degraded';
      lastError = '尚未配置 API Key，将回退到其他可用路由或本地规则。';
    } else {
      try {
        const base = provider.baseUrl.replace(/\/+$/, '');
        if (provider.kind === 'anthropic') {
          const res = await fetch(`${base}/v1/models`, {
            headers: {
              'x-api-key': activeKey?.rawKey ?? '',
              'anthropic-version': '2023-06-01',
            },
            signal: AbortSignal.timeout(5000),
          });
          if (res.ok) {
            healthStatus = 'ok';
          } else {
            healthStatus = 'error';
            lastError = `HTTP ${res.status} (${res.statusText})`;
          }
        } else if (provider.kind === 'gemini') {
          const res = await fetch(
            `${base}/models?key=${encodeURIComponent(activeKey?.rawKey ?? '')}`,
            {signal: AbortSignal.timeout(5000)},
          );
          if (res.ok) {
            healthStatus = 'ok';
          } else {
            healthStatus = 'error';
            lastError = `HTTP ${res.status} (${res.statusText})`;
          }
        } else {
          const headers: Record<string, string> = {};
          if (activeKey?.rawKey) {
            headers['Authorization'] = `Bearer ${activeKey.rawKey}`;
          }
          const res = await fetch(openAiEndpoint(base, 'models'), {
            headers,
            signal: AbortSignal.timeout(5000),
          });
          if (res.ok) {
            if (isDeepSeekOfficial(base)) {
              const catalog = (await res.json()) as {data?: {id?: unknown}[]};
              if (!Array.isArray(catalog.data))
                throw new Error('Invalid provider model catalog');
              const discovered = catalog.data.flatMap(model =>
                typeof model?.id === 'string' && model.id.trim()
                  ? [{id: model.id, label: model.id, contextK: 0}]
                  : [],
              );
              this.db
                .prepare(
                  'UPDATE v4_model_providers SET models_json = ? WHERE id = ? AND base_url = ? AND models_json = ?',
                )
                .run(
                  JSON.stringify(
                    deepSeekCatalog([...provider.models, ...discovered]),
                  ),
                  providerId,
                  provider.baseUrl,
                  str(row, 'models_json'),
                );
            }
            healthStatus = 'ok';
          } else {
            healthStatus = 'error';
            lastError = await providerHttpError(res, activeKey?.rawKey ?? '');
          }
        }
      } catch (err) {
        healthStatus = 'error';
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    this.db
      .prepare(
        `UPDATE v4_model_providers
         SET health_status = ?, last_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(healthStatus, lastError, now, providerId);
    this.publish({type: 'v4.gateway.updated', scope: 'providers'});
    const updated = this.db
      .prepare('SELECT * FROM v4_model_providers WHERE id = ?')
      .get(providerId) as SqlRow;
    return this.mapProvider(updated).publicRecord;
  }

  listRoutingGroups(): RoutingGroupRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM v4_routing_groups ORDER BY name ASC')
      .all() as SqlRow[];
    return rows.map(r => ({
      id: str(r, 'id'),
      name: str(r, 'name'),
      strategy: str(r, 'strategy') as RoutingStrategy,
      targets: parseJson<RoutingTarget[]>(str(r, 'targets_json'), []),
      failoverEnabled: num(r, 'failover_enabled', 1) === 1,
      updatedAt: str(r, 'updated_at'),
    }));
  }

  upsertRoutingGroup(input: {
    readonly id?: string;
    readonly name: string;
    readonly strategy: RoutingStrategy;
    readonly targets: readonly RoutingTarget[];
    readonly failoverEnabled?: boolean;
  }): RoutingGroupRecord {
    const id = input.id?.trim() || `grp-${randomUUID().slice(0, 8)}`;
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO v4_routing_groups (id, name, strategy, targets_json, failover_enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           strategy = excluded.strategy,
           targets_json = excluded.targets_json,
           failover_enabled = excluded.failover_enabled,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        input.name.trim(),
        input.strategy,
        JSON.stringify(input.targets),
        (input.failoverEnabled ?? true) ? 1 : 0,
        now,
      );
    this.publish({type: 'v4.gateway.updated', scope: 'routing'});
    return this.listRoutingGroups().find(g => g.id === id)!;
  }

  deleteRoutingGroup(groupId: string): void {
    this.db.prepare('DELETE FROM v4_routing_groups WHERE id = ?').run(groupId);
    this.publish({type: 'v4.gateway.updated', scope: 'routing'});
  }

  listProfiles(): ModelProfileRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM v4_model_profiles ORDER BY active DESC, name ASC')
      .all() as SqlRow[];
    return rows.map(r => ({
      id: str(r, 'id'),
      name: str(r, 'name'),
      description: str(r, 'description'),
      bindings: parseJson(str(r, 'bindings_json'), {}),
      active: num(r, 'active', 0) === 1,
      updatedAt: str(r, 'updated_at'),
    }));
  }

  activateProfile(profileId: string): GatewaySnapshot {
    const profile = this.listProfiles().find(p => p.id === profileId);
    if (!profile) {
      throw new ForgeError(
        'NOT_FOUND',
        `Profile "${profileId}" not found`,
        404,
      );
    }
    const now = nowIso();
    this.db.prepare('UPDATE v4_model_profiles SET active = 0').run();
    this.db
      .prepare(
        'UPDATE v4_model_profiles SET active = 1, updated_at = ? WHERE id = ?',
      )
      .run(now, profileId);

    for (const [handle, binding] of Object.entries(profile.bindings)) {
      this.db
        .prepare(
          `UPDATE v4_agent_roster
           SET binding_kind = ?, provider_id = ?, model_id = ?, routing_group_id = ?, harness_id = ?, updated_at = ?
           WHERE handle = ?`,
        )
        .run(
          binding.bindingKind,
          binding.providerId ?? null,
          binding.modelId ?? null,
          binding.routingGroupId ?? null,
          binding.harnessId ?? null,
          now,
          handle,
        );
    }
    this.publish({type: 'v4.gateway.updated', scope: 'profiles'});
    return this.getSnapshot();
  }

  listAgents(): AgentPersonaRecord[] {
    const providers = new Map(this.listProviders().map(p => [p.id, p]));
    const groups = new Map(this.listRoutingGroups().map(g => [g.id, g]));
    const rows = this.db
      .prepare('SELECT * FROM v4_agent_roster ORDER BY id ASC')
      .all() as SqlRow[];

    return rows.map(r => {
      const bindingKind = str(r, 'binding_kind') as AgentBindingKind;
      const providerId = nullableStr(r, 'provider_id');
      const savedModel = nullableStr(r, 'model_id');
      const boundProvider = providerId ? providers.get(providerId) : undefined;
      const modelId =
        savedModel && boundProvider && isDeepSeekOfficial(boundProvider.baseUrl)
          ? deepSeekModelId(savedModel)
          : savedModel;
      const routingGroupId = nullableStr(r, 'routing_group_id');
      const harnessId = nullableStr(r, 'harness_id') as KernelId | null;
      const roleKey = str(r, 'role_key') as AgentRoleKey;

      let resolvedModelLabel = '本地规则引擎 (未配置密钥)';
      if (roleKey === 'human_teammate') {
        resolvedModelLabel = 'Human Teammate';
      } else if (bindingKind === 'cli_harness' && harnessId) {
        resolvedModelLabel = modelId
          ? `${harnessId} · ${modelId}`
          : `CLI · ${harnessId}`;
      } else if (bindingKind === 'routing_group' && routingGroupId) {
        const g = groups.get(routingGroupId);
        const firstTarget = g?.targets[0];
        const hasConfiguredKey = g?.targets.some(t => {
          const p = providers.get(t.providerId);
          return p && (p.kind === 'ollama' || p.apiKeys.some(k => k.enabled));
        });
        resolvedModelLabel = g
          ? hasConfiguredKey
            ? `${g.name} (${firstTarget?.modelId ?? g.strategy})`
            : `${g.name} · 本地引擎回退`
          : '未绑定路由组';
      } else if (providerId && modelId) {
        const p = providers.get(providerId);
        const hasKey =
          p && (p.kind === 'ollama' || p.apiKeys.some(k => k.enabled));
        resolvedModelLabel = p
          ? hasKey
            ? `${p.name} / ${modelId}`
            : `${modelId} (未配密钥·本地回退)`
          : modelId;
      }

      return {
        id: str(r, 'id'),
        displayName: str(r, 'display_name'),
        handle: str(r, 'handle'),
        roleKey: str(r, 'role_key') as AgentRoleKey,
        avatarKey: str(r, 'avatar_key'),
        accentColor: str(r, 'accent_color'),
        bindingKind,
        providerId,
        modelId,
        routingGroupId,
        harnessId,
        systemPrompt: str(r, 'system_prompt'),
        resolvedModelLabel,
        enabled: num(r, 'enabled', 1) === 1,
        updatedAt: str(r, 'updated_at'),
      };
    });
  }

  updateAgentBinding(
    agentId: string,
    patch: {
      readonly displayName?: string;
      readonly bindingKind?: AgentBindingKind;
      readonly providerId?: string | null;
      readonly modelId?: string | null;
      readonly routingGroupId?: string | null;
      readonly harnessId?: KernelId | null;
      readonly systemPrompt?: string;
      readonly enabled?: boolean;
    },
  ): AgentPersonaRecord {
    const existing = this.db
      .prepare('SELECT * FROM v4_agent_roster WHERE id = ?')
      .get(agentId) as SqlRow | undefined;
    if (!existing) {
      throw new ForgeError('NOT_FOUND', `Agent "${agentId}" not found`, 404);
    }
    const now = nowIso();
    const nextKind = patch.bindingKind ?? str(existing, 'binding_kind');
    const providerId =
      nextKind === 'provider_model'
        ? patch.providerId === undefined
          ? nullableStr(existing, 'provider_id')
          : patch.providerId
        : null;
    const harnessId =
      nextKind === 'cli_harness'
        ? patch.harnessId === undefined
          ? nullableStr(existing, 'harness_id')
          : patch.harnessId
        : null;
    const routeChanged =
      nextKind !== str(existing, 'binding_kind') ||
      providerId !== nullableStr(existing, 'provider_id') ||
      harnessId !== nullableStr(existing, 'harness_id');
    const provider = providerId
      ? this.listProviders().find(p => p.id === providerId)
      : undefined;
    const requestedModel =
      patch.modelId === undefined
        ? routeChanged
          ? (provider?.models[0]?.id ?? null)
          : nullableStr(existing, 'model_id')
        : patch.modelId;
    const modelId =
      requestedModel && !/^default$/i.test(requestedModel)
        ? provider && isDeepSeekOfficial(provider.baseUrl)
          ? deepSeekModelId(requestedModel)
          : requestedModel
        : null;
    if (
      nextKind === 'provider_model' &&
      routeChanged &&
      providerId &&
      !provider
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Choose a configured API provider.',
      );
    if (
      modelId &&
      provider?.models.length &&
      !provider.models.some(model => model.id === modelId)
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Select a model configured for this API provider.',
      );
    this.db
      .prepare(
        `UPDATE v4_agent_roster
         SET display_name = ?, binding_kind = ?, provider_id = ?, model_id = ?,
             routing_group_id = ?, harness_id = ?, system_prompt = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.displayName?.trim() || str(existing, 'display_name'),
        nextKind,
        providerId,
        modelId,
        patch.routingGroupId !== undefined
          ? patch.routingGroupId
          : nullableStr(existing, 'routing_group_id'),
        harnessId,
        patch.systemPrompt !== undefined
          ? patch.systemPrompt
          : str(existing, 'system_prompt'),
        patch.enabled !== undefined
          ? patch.enabled
            ? 1
            : 0
          : num(existing, 'enabled', 1),
        now,
        agentId,
      );
    // When the user switches the coordinator's active CLI/model in the chat composer,
    // propagate to other default CLI-bound roster roles so subsequent turns immediately
    // run on the selected model without requiring per-role manual configuration.
    if (
      agentId === 'agent-coordinator' &&
      (patch.bindingKind === 'cli_harness' || patch.harnessId)
    ) {
      const nextHarness =
        patch.harnessId !== undefined
          ? patch.harnessId
          : nullableStr(existing, 'harness_id');
      const nextModel = modelId;
      if (nextHarness) {
        this.db
          .prepare(
            `UPDATE v4_agent_roster
             SET binding_kind = 'cli_harness', provider_id = NULL, routing_group_id = NULL,
                 harness_id = ?, model_id = ?, updated_at = ?
             WHERE id != 'agent-coordinator' AND role_key != 'human_teammate' AND binding_kind = 'cli_harness'`,
          )
          .run(nextHarness, nextModel, now);
      }
    }
    this.publish({type: 'v4.gateway.updated', scope: 'agents'});
    return this.listAgents().find(a => a.id === agentId)!;
  }

  createAgentPersona(input: {
    readonly displayName: string;
    readonly handle?: string;
    readonly roleKey?: AgentRoleKey;
    readonly avatarKey?: string;
    readonly accentColor?: string;
    readonly bindingKind?: AgentBindingKind;
    readonly providerId?: string | null;
    readonly modelId?: string | null;
    readonly routingGroupId?: string | null;
    readonly harnessId?: KernelId | null;
    readonly systemPrompt?: string;
  }): AgentPersonaRecord {
    const displayName = input.displayName.trim();
    if (!displayName) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'displayName is required to create a team member or agent persona',
        400,
      );
    }
    const existing = this.listAgents();
    const rawSlug = (input.handle || displayName)
      .toLowerCase()
      .replace(/^@+/, '')
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    let handle = rawSlug.slice(0, 28) || `member-${randomUUID().slice(0, 4)}`;
    if (existing.some(a => a.handle.toLowerCase() === handle.toLowerCase())) {
      handle = `${handle.slice(0, 22)}-${randomUUID().slice(0, 4)}`;
    }
    const roleKey: AgentRoleKey = input.roleKey ?? 'custom';
    const isHuman = roleKey === 'human_teammate';
    const id = `${isHuman ? 'member' : 'agent'}-${randomUUID().slice(0, 8)}`;
    const bindingKind: AgentBindingKind = isHuman
      ? 'provider_model'
      : (input.bindingKind ??
        (input.harnessId ? 'cli_harness' : 'routing_group'));
    const avatarKey =
      input.avatarKey?.trim() ||
      (isHuman
        ? 'human'
        : input.harnessId || input.providerId || 'claude-code');
    const accentColor = input.accentColor?.trim() || '#141413';
    const now = nowIso();

    this.db
      .prepare(
        `INSERT INTO v4_agent_roster
         (id, display_name, handle, role_key, avatar_key, accent_color, binding_kind,
          provider_id, model_id, routing_group_id, harness_id, system_prompt, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        id,
        displayName,
        handle,
        roleKey,
        avatarKey,
        accentColor,
        bindingKind,
        isHuman ? null : (input.providerId ?? null),
        isHuman ? null : (input.modelId ?? null),
        isHuman
          ? null
          : (input.routingGroupId ??
              (bindingKind === 'routing_group' ? 'grp-reasoning' : null)),
        isHuman ? null : (input.harnessId ?? null),
        input.systemPrompt?.trim() ||
          (isHuman
            ? `${displayName} collaborates with teammates and agents in the timeline.`
            : `Specialized ${displayName} persona running independently in the workspace.`),
        now,
      );
    this.publish({type: 'v4.gateway.updated', scope: 'agents'});
    return this.listAgents().find(a => a.id === id)!;
  }

  deleteAgentPersona(agentId: string): void {
    if (agentId === 'agent-coordinator') {
      throw new ForgeError(
        'POLICY_DENIED',
        'Cannot remove the primary Lead Orchestrator persona',
        403,
      );
    }
    const existing = this.listAgents().find(a => a.id === agentId);
    if (!existing) {
      throw new ForgeError('NOT_FOUND', `Agent "${agentId}" not found`, 404);
    }
    this.db.prepare('DELETE FROM v4_agent_roster WHERE id = ?').run(agentId);
    this.publish({type: 'v4.gateway.updated', scope: 'agents'});
  }

  listConnectors(): ExternalConnectorRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM v4_connectors ORDER BY id ASC')
      .all() as SqlRow[];
    return rows.map(r => {
      const statusRaw = str(r, 'status');
      const status: ExternalConnectorRecord['status'] =
        statusRaw === 'configured' || statusRaw === 'synced'
          ? statusRaw
          : 'disconnected';
      return {
        id: str(r, 'id'),
        kind: str(r, 'kind') as ConnectorKind,
        displayName: str(r, 'display_name'),
        enabled: num(r, 'enabled', 0) === 1,
        config: parseJson<Record<string, string>>(str(r, 'config_json'), {}),
        status,
        lastSyncAt: nullableStr(r, 'last_sync_at'),
        updatedAt: str(r, 'updated_at'),
      };
    });
  }

  updateConnector(
    connectorId: string,
    patch: {
      readonly enabled?: boolean;
      readonly config?: Readonly<Record<string, string>>;
    },
  ): ExternalConnectorRecord {
    const existing = this.db
      .prepare('SELECT * FROM v4_connectors WHERE id = ?')
      .get(connectorId) as SqlRow | undefined;
    if (!existing) {
      throw new ForgeError(
        'NOT_FOUND',
        `Connector "${connectorId}" not found`,
        404,
      );
    }
    const prevCfg = parseJson<Record<string, string>>(
      str(existing, 'config_json'),
      {},
    );
    const nextCfg = patch.config ? {...prevCfg, ...patch.config} : prevCfg;
    const enabled =
      patch.enabled !== undefined
        ? patch.enabled
        : num(existing, 'enabled', 0) === 1;
    const hasValues = Object.values(nextCfg).some(v => v.trim().length > 0);
    const status = enabled
      ? hasValues
        ? 'configured'
        : 'disconnected'
      : 'disconnected';
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE v4_connectors
         SET enabled = ?, config_json = ?, status = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(enabled ? 1 : 0, JSON.stringify(nextCfg), status, now, connectorId);
    this.publish({type: 'v4.gateway.updated', scope: 'connectors'});
    return this.listConnectors().find(c => c.id === connectorId)!;
  }

  getPrivacyMasking(): PrivacyMaskingConfig {
    const row = this.db
      .prepare(
        "SELECT value_json FROM v4_settings_kv WHERE key = 'privacy_masking'",
      )
      .get() as SqlRow | undefined;
    if (!row) return DEFAULT_PRIVACY_CONFIG;
    return {
      ...DEFAULT_PRIVACY_CONFIG,
      ...parseJson<Partial<PrivacyMaskingConfig>>(str(row, 'value_json'), {}),
    };
  }

  updatePrivacyMasking(
    patch: Partial<PrivacyMaskingConfig>,
  ): PrivacyMaskingConfig {
    const next = {...this.getPrivacyMasking(), ...patch};
    this.db
      .prepare(
        `INSERT INTO v4_settings_kv (key, value_json, updated_at)
         VALUES ('privacy_masking', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(next), nowIso());
    this.publish({type: 'v4.gateway.updated', scope: 'providers'});
    return next;
  }

  getSnapshot(): GatewaySnapshot {
    return {
      providers: this.listProviders(),
      routingGroups: this.listRoutingGroups(),
      profiles: this.listProfiles(),
      agents: this.listAgents(),
      connectors: this.listConnectors(),
      privacyMasking: this.getPrivacyMasking(),
    };
  }

  private resolveOrderedTargets(
    agent: AgentPersonaRecord,
    contextChars: number,
  ): readonly {
    readonly providerId: string;
    readonly modelId: string;
  }[] {
    if (agent.bindingKind === 'routing_group' && agent.routingGroupId) {
      const group = this.listRoutingGroups().find(
        g => g.id === agent.routingGroupId,
      );
      if (group && group.targets.length > 0) {
        const targets = [...group.targets];
        if (group.strategy === 'rotate') {
          const offset = this.rotateCursor % targets.length;
          this.rotateCursor += 1;
          return [...targets.slice(offset), ...targets.slice(0, offset)];
        }
        if (group.strategy === 'context-tiered') {
          const estimatedK = Math.ceil(contextChars / 3200);
          targets.sort((a, b) => {
            const aFits = (a.maxContextK ?? 128) >= estimatedK ? 0 : 1;
            const bFits = (b.maxContextK ?? 128) >= estimatedK ? 0 : 1;
            if (aFits !== bFits) return aFits - bFits;
            return (a.maxContextK ?? 128) - (b.maxContextK ?? 128);
          });
        }
        return targets;
      }
    }
    if (agent.providerId && agent.modelId) {
      return [{providerId: agent.providerId, modelId: agent.modelId}];
    }
    return [];
  }

  /**
   * Executes a real model invocation using the agent's bound Provider/RoutingGroup
   * or Local CLI harness. Returns `mode: 'local-deterministic'` cleanly without
   * masquerading as a live external model when no key or CLI is configured.
   */
  async invokeAgentModel(input: {
    readonly claudeTerminal?: LocalCliInvokeRequest['claudeTerminal'];
    readonly onNativeTerminal?: LocalCliInvokeRequest['onNativeTerminal'];
    readonly onNativeImage?: LocalCliInvokeRequest['onNativeImage'];
    readonly onNativePrompt?: LocalCliInvokeRequest['onNativePrompt'];
    readonly onWebFetch?: LocalCliInvokeRequest['onWebFetch'];
    readonly onCommentary?: LocalCliInvokeRequest['onCommentary'];
    readonly onResponseText?: (text: string) => void;
    readonly onThinkingText?: (thinking: string) => void;
    readonly onRetry?: (retry: TurnRetryState) => void;
    readonly onShellCalls?: LocalCliInvokeRequest['onShellCalls'];
    readonly onToolEvent?: LocalCliInvokeRequest['onToolEvent'];
    readonly composerRun?: import('../../shared/v4-types.ts').ConversationRunOptions;
    readonly onPlan?: LocalCliInvokeRequest['onPlan'];
    readonly agentId: string;
    readonly userPrompt: string;
    readonly systemPrompt?: string;
    readonly allowCli?: boolean;
    readonly cwd?: string;
    readonly enableTools?: boolean;
    readonly readOnly?: boolean;
    readonly permissionMode?: CliPermissionMode;
    readonly inheritExternalMcp?: boolean;
    readonly toolsOverride?: string;
    readonly toolFree?: boolean;
    readonly outputSchema?: LocalCliInvokeRequest['outputSchema'];
    readonly scopedWorktree?: boolean;
    readonly signal?: AbortSignal;
    readonly cliTimeoutMs?: number;
    readonly cliHardCeilingMs?: number;
    readonly cliWorkerExecutionMs?: number;
    readonly thinkingLevel?: LocalCliInvokeRequest['thinkingLevel'];
    readonly boundProviderAgent?: AgentPersonaRecord;
    readonly cliOverride?: LocalCliId;
    readonly modelOverride?: string;
    readonly sessionFile?: string;
    readonly resumeSessionId?: string;
    readonly persistSession?: boolean;
    readonly ephemeral?: boolean;
    readonly extraEnv?: Readonly<Record<string, string>>;
    readonly hostBridge?: HostBridgeLaunchConfig;
    readonly inputImages?: readonly ResolvedInputImage[];
  }): Promise<ModelInvocationResult> {
    const locked = benchmarkModelLocked();
    const run = input.composerRun;
    if (run?.mode === 'local' && !locked)
      return {
        mode: 'local-deterministic',
        modelLabel: '本地规则引擎',
        providerName: null,
        text: null,
      };
    const thinkingLevel = run?.thinkingLevel ?? input.thinkingLevel;
    const allAgents = this.listAgents();
    const agent =
      input.boundProviderAgent ??
      allAgents.find(
        a => a.id === input.agentId || a.handle === input.agentId,
      ) ??
      allAgents[0];
    if (!agent) {
      if (locked)
        throw new ForgeError('NOT_FOUND', '基准请求找不到模型角色。', 404);
      return {
        mode: 'local-deterministic',
        modelLabel: '本地规则引擎 (未配置角色)',
        providerName: null,
        text: null,
      };
    }

    const privacy = this.getPrivacyMasking();
    const {maskedText, tokenMap} = applyPrivacyMask(input.userPrompt, privacy);
    const systemPrompt = input.systemPrompt || agent.systemPrompt;

    if (locked) {
      if (input.allowCli === false) blockBenchmarkModelRoute('offline-gateway');
      // A normal desktop coordinator is told to act using tools. In a blind
      // requirements conversation the only available action is a text reply.
      const lockedInstructions =
        input.enableTools && !input.toolFree
          ? `你是工程工作台中的${agent.displayName}。本轮是文字对话，请直接回应当前用户。需求不清楚时请列出具体问题，供用户确认。`
          : systemPrompt;
      const result = await invokeLocalCli({
        cliId: 'pi',
        model: BENCHMARK_PI_MODEL,
        systemPrompt: `${lockedInstructions}\n默认使用中文回答。若任务要求固定 JSON 结构，请遵守原字段名和格式。你没有外部工具，只能依据提供的材料作答，不可声称已检查文件、执行命令或应用修改。`,
        userPrompt: maskedText,
        inputImages: input.inputImages,
        cwd: input.cwd,
        enableTools: false,
        thinkingLevel,
        timeoutMs: benchmarkTimeoutMs('model'),
      });
      if (!result.ok || !result.text) {
        throw new ForgeError(
          'ADAPTER_UNAVAILABLE',
          '锁定的基准 Pi 模型未返回可验证的响应。',
          503,
        );
      }
      return {
        mode: 'live-cli',
        modelLabel: `pi · ${BENCHMARK_PI_MODEL}`,
        attestedModel: result.attestedModel,
        providerName: 'pi',
        text: restorePrivacyMask(result.text, tokenMap),
      };
    }

    // Live local CLI invocation is enabled by default in real runtime; unit tests
    // under `node --test` or HARNESSLESS_OFFLINE_DETERMINISTIC=1 stay fast & offline.
    const isTestRunner =
      process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] === '1' ||
      Boolean(process.env['NODE_TEST_CONTEXT']) ||
      process.argv.includes('--test');
    const allowLiveCli = input.allowCli ?? !isTestRunner;

    let lastError: string | undefined;
    let lastNotice: TurnNoticeRecord | undefined;

    const attempted = new Set<string>();
    const tryCli = async (
      cliId: LocalCliId,
      model: string | undefined,
    ): Promise<ModelInvocationResult | null> => {
      const key = JSON.stringify([cliId, model ?? '']);
      if (attempted.has(key)) return null;
      attempted.add(key);
      const publishPlan = input.onPlan;
      let responseText = '';
      let thinkingText = '';
      let nextTextAt = 0;
      let nextThinkingAt = 0;
      const idleTimeoutMs =
        input.cliTimeoutMs ?? (input.enableTools ? 150_000 : 120_000);
      const hardCeilingMs =
        input.cliHardCeilingMs ??
        input.cliWorkerExecutionMs ??
        (input.cliTimeoutMs
          ? Math.min(Math.max(input.cliTimeoutMs * 3, 900_000), 1_200_000)
          : input.enableTools
            ? 1_200_000
            : 600_000);
      const result = await invokeLocalCli({
        claudeTerminal: input.claudeTerminal,
        onNativeTerminal: input.onNativeTerminal,
        cliId,
        model,
        systemPrompt,
        userPrompt: maskedText,
        inputImages: input.inputImages,
        cwd: input.cwd,
        ...(input.toolFree && cliId === 'pi' && model === BENCHMARK_PI_MODEL
          ? {requirePinnedPi: true}
          : {}),
        strictToolFree: input.toolFree,
        outputSchema: input.outputSchema,
        scopedWorktree: input.scopedWorktree,
        onNativePrompt: input.onNativePrompt,
        onNativeImage: input.onNativeImage,
        onWebFetch: input.onWebFetch,
        onRetry: retry => {
          responseText = '';
          thinkingText = '';
          nextTextAt = 0;
          nextThinkingAt = 0;
          input.onRetry?.(retry);
        },
        onCommentary:
          input.onCommentary &&
          ((id, text) => {
            responseText = '';
            thinkingText = '';
            nextTextAt = 0;
            nextThinkingAt = 0;
            input.onCommentary?.(id, restorePrivacyMask(text, tokenMap));
          }),
        onProgress:
          input.onResponseText || input.onThinkingText
            ? (kind, delta) => {
                if (kind === 'summary') {
                  if (!input.onThinkingText) return;
                  thinkingText = (thinkingText + delta).slice(-16_000);
                  if (Date.now() < nextThinkingAt) return;
                  input.onThinkingText(
                    restorePrivacyMask(thinkingText, tokenMap),
                  );
                  nextThinkingAt = Date.now() + 80;
                  return;
                }
                if (!input.onResponseText) return;
                responseText = (responseText + delta).slice(0, 65536);
                if (Date.now() < nextTextAt) return;
                input.onResponseText(
                  restorePrivacyMask(responseText, tokenMap),
                );
                nextTextAt = Date.now() + 80;
              }
            : undefined,
        onShellCalls:
          input.onShellCalls &&
          (calls => {
            input.onShellCalls!(calls);
          }),
        onToolEvent: input.onToolEvent,
        onPlan:
          publishPlan &&
          (items => {
            publishPlan(
              items.map(item => ({
                ...item,
                content: restorePrivacyMask(item.content, tokenMap),
              })),
            );
          }),
        enableTools: input.toolFree ? false : input.enableTools,
        readOnly: input.readOnly,
        permissionMode: resolveCliPermissionMode(
          cliId,
          input.permissionMode ??
            run?.permissionMode ??
            DEFAULT_CLI_PERMISSION_MODE,
        ),
        inheritExternalMcp:
          input.inheritExternalMcp ??
          this.store.v4?.getInheritExternalMcpSetting?.() ??
          false,
        toolsOverride: input.toolFree ? undefined : input.toolsOverride,
        signal: input.signal,
        sessionFile: input.sessionFile,
        resumeSessionId: input.resumeSessionId,
        persistSession: input.persistSession,
        ephemeral: input.ephemeral,
        extraEnv: input.extraEnv,
        hostBridge: input.hostBridge,
        thinkingLevel,
        idleTimeoutMs,
        hardCeilingMs,
        workerClock:
          input.cliWorkerExecutionMs !== undefined &&
          input.cliHardCeilingMs === undefined,
      });
      attempted.add(JSON.stringify([cliId, result.model]));
      if (
        !result.ok ||
        (!result.text &&
          !result.terminalExit &&
          !result.hasNativeImage &&
          !result.toolTraces?.some(
            trace =>
              trace.publication ||
              trace.artifactOpen ||
              (input.scopedWorktree && trace.ok === true && trace.fileChange),
          ))
      ) {
        lastError = cliFailure(result);
        lastNotice = classifyModelFailure({
          rawBody: result.stderr || lastError,
          error: result.aborted
            ? new DOMException('Aborted', 'AbortError')
            : result.timedOut
              ? new DOMException('Request timed out', 'TimeoutError')
              : undefined,
          providerName: cliId,
          modelId: result.model,
        });
        if (input.signal?.aborted || result.aborted) {
          throw new ModelGatewayCallError(lastNotice);
        }
        return null;
      }
      if (result.thinking && input.onThinkingText) {
        input.onThinkingText(
          restorePrivacyMask(result.thinking.slice(-16_000), tokenMap),
        );
      }
      if (result.text && input.onResponseText) {
        input.onResponseText(restorePrivacyMask(result.text, tokenMap));
      }
      return {
        mode: 'live-cli',
        modelLabel: [result.cliId, result.attestedModel]
          .filter(Boolean)
          .join(' · '),
        isolatedSessionHash: result.isolatedSessionHash,
        diagnostics: result.diagnostics,
        attestedModel: result.attestedModel,
        providerName: result.cliId,
        terminalExit: result.terminalExit,
        hasNativeImage: result.hasNativeImage,
        text: restorePrivacyMask(result.text, tokenMap),
        thinking: result.thinking,
        toolTraces: result.toolTraces,
        providerSessionId: result.providerSessionId,
        transcriptPath: result.transcriptPath,
        contextWindowTokens: result.contextWindowTokens,
      };
    };

    const chosenCli = run?.providerId
      ? undefined
      : (run?.cliId ?? input.cliOverride);
    if (run?.cliId && !allowLiveCli) {
      throw new ForgeError(
        'ADAPTER_UNAVAILABLE',
        '当前运行环境已关闭所选 CLI。',
        503,
      );
    }
    // Fail-fast discipline: never silently fall through to a different CLI or model
    // when a caller or Bot explicitly selected a CLI.
    if (allowLiveCli && chosenCli) {
      const requestedModel = run?.model ?? input.modelOverride;
      const response = await tryCli(chosenCli, requestedModel);
      if (response) return response;
      const failLabel = requestedModel
        ? `${chosenCli} · ${requestedModel}`
        : chosenCli;
      const failMsg = lastError || `${failLabel} 未返回有效结果。`;
      if (run?.cliId || run?.mode === 'live') {
        throw new ModelGatewayCallError(
          lastNotice ??
            classifyModelFailure({
              rawBody: failMsg,
              providerName: chosenCli,
              modelId: requestedModel,
            }),
        );
      }
      return {
        mode: 'local-deterministic',
        modelLabel: failLabel,
        providerName: chosenCli,
        text: null,
        error: failMsg,
        notice: lastNotice,
      };
    }

    const effectiveCliAgent =
      agent.bindingKind === 'cli_harness' && agent.harnessId ? agent : null;
    if (
      !input.boundProviderAgent &&
      !run?.providerId &&
      allowLiveCli &&
      effectiveCliAgent?.harnessId
    ) {
      const cliId = kernelIdToCliId(effectiveCliAgent.harnessId);
      if (cliId) {
        const response = await tryCli(
          cliId,
          effectiveCliAgent.modelId ?? undefined,
        );
        if (response) return response;
        const boundLabel = effectiveCliAgent.modelId
          ? `${cliId} · ${effectiveCliAgent.modelId}`
          : cliId;
        return {
          mode: 'local-deterministic',
          text: null,
          providerName: cliId,
          modelLabel: boundLabel,
          error: lastError || `${boundLabel} 未返回有效结果。`,
          notice: lastNotice,
        };
      }
    }

    // Try the selected provider or the configured routing group.
    const targets = run?.providerId
      ? run.model
        ? [{providerId: run.providerId, modelId: run.model}]
        : []
      : this.resolveOrderedTargets(agent, maskedText.length);
    const allProviderRows = this.db
      .prepare('SELECT * FROM v4_model_providers WHERE enabled = 1')
      .all() as SqlRow[];
    const providerMap = new Map(
      allProviderRows.map(r => {
        const mapped = this.mapProvider(r);
        return [mapped.publicRecord.id, mapped] as const;
      }),
    );

    for (const target of targets) {
      const pEntry = providerMap.get(target.providerId);
      if (!pEntry) continue;
      const provider = pEntry.publicRecord;
      const modelId = isDeepSeekOfficial(provider.baseUrl)
        ? deepSeekModelId(target.modelId)
        : target.modelId;
      if (isDeepSeekOfficial(provider.baseUrl) && /[/]|^gpt-/i.test(modelId)) {
        lastError = `${provider.name}: ${modelId} is not an official DeepSeek model ID.`;
        continue;
      }
      const candidateKeys =
        provider.kind === 'ollama'
          ? [{id: 'local', label: 'local', rawKey: 'ollama', enabled: true}]
          : pEntry.internalKeys.filter(
              k => k.enabled && !k.quotaExhausted && k.rawKey.length > 0,
            );
      if (candidateKeys.length === 0) continue;

      const modelMeta = provider.models.find(m => m.id === modelId);
      const supportedEfforts = modelMeta?.supportedEfforts;
      const chatEffort: ChatReasoningEffort | undefined =
        thinkingLevel && thinkingLevel !== 'off' && thinkingLevel !== 'minimal'
          ? thinkingLevel
          : undefined;
      const effectiveEffort: ChatReasoningEffort | undefined =
        chatEffort &&
        modelMeta?.supportsReasoning &&
        [
          'deepseek',
          'openai',
          'openrouter',
          'openai-compatible',
          'anthropic',
        ].includes(provider.kind) &&
        (!supportedEfforts ||
          supportedEfforts.length === 0 ||
          supportedEfforts.includes(chatEffort))
          ? chatEffort
          : modelMeta?.defaultEffort;

      for (const keyEntry of candidateKeys) {
        try {
          const text = await this.callProviderHttp(
            provider,
            modelId,
            keyEntry.rawKey,
            systemPrompt,
            maskedText,
            {
              effort: effectiveEffort,
              signal: input.signal,
              inputImages: input.inputImages,
              onRetry: input.onRetry,
              onThinkingText: input.onThinkingText
                ? partial =>
                    input.onThinkingText?.(
                      restorePrivacyMask(partial, tokenMap),
                    )
                : undefined,
              onResponseText: input.onResponseText
                ? partial =>
                    input.onResponseText?.(
                      restorePrivacyMask(partial, tokenMap),
                    )
                : undefined,
            },
          );
          if (text) {
            return {
              mode: 'live-api',
              modelLabel: `${provider.name} / ${modelMeta?.label ?? modelId}`,
              providerName: provider.name,
              text: restorePrivacyMask(text, tokenMap),
              contextWindowTokens: modelMeta?.contextK
                ? modelMeta.contextK * 1000
                : undefined,
            };
          }
        } catch (err) {
          if (err instanceof ModelGatewayCallError) {
            lastNotice = err.notice;
            lastError = err.notice.details || err.notice.label;
          } else {
            lastNotice = classifyModelFailure({
              error: err,
              providerName: provider.name,
              modelId: target.modelId,
            });
            lastError = lastNotice.details || lastNotice.label;
          }
          if (input.signal?.aborted || lastNotice.kind === 'interrupted') {
            throw new ModelGatewayCallError(lastNotice);
          }
        }
      }
    }

    if (lastNotice && (run?.providerId || run?.mode === 'live')) {
      throw new ModelGatewayCallError(lastNotice);
    }
    if (run?.providerId || run?.mode === 'live') {
      throw new ModelGatewayCallError(
        classifyModelFailure({
          rawBody: lastError || '所选服务商没有返回结果。',
          modelId: run?.model,
        }),
      );
    }
    return {
      mode: 'local-deterministic',
      modelLabel: lastError
        ? '模型调用失败'
        : '本地规则引擎 (未检测到可用 CLI 或密钥)',
      providerName: null,
      text: null,
      error: lastError,
      notice: lastNotice,
    };
  }

  private async callProviderHttp(
    provider: ModelProviderRecord,
    modelId: string,
    apiKey: string,
    systemPrompt: string,
    userPrompt: string,
    options: {
      readonly effort?: ChatReasoningEffort;
      readonly signal?: AbortSignal;
      readonly inputImages?: readonly ResolvedInputImage[];
      readonly onRetry?: (retry: TurnRetryState) => void;
      readonly onResponseText?: (partialText: string) => void;
      readonly onThinkingText?: (partialThinking: string) => void;
      readonly idleTimeoutMs?: number;
      readonly hardCeilingMs?: number;
    } = {},
  ): Promise<string | null> {
    const encodedImages = (options.inputImages ?? [])
      .map(img => {
        try {
          return {
            mimeType: img.mimeType,
            base64: readFileSync(img.filePath).toString('base64'),
          };
        } catch {
          return null;
        }
      })
      .filter((item): item is {mimeType: string; base64: string} =>
        Boolean(item),
      );
    const base = provider.baseUrl.replace(/\/+$/, '');
    return retryWithBackoff(
      async () => {
        const watchdog = createStreamIdleWatchdog({
          idleTimeoutMs: options.idleTimeoutMs ?? 150_000,
          hardCeilingMs: options.hardCeilingMs ?? 900_000,
          signal: options.signal,
        });
        const signal = watchdog.signal;

        const throwHttpFailure = async (res: Response): Promise<never> => {
          const rawBody = isDeepSeekOfficial(base)
            ? await providerHttpError(res, apiKey)
            : redactProviderDiagnostic(
                await res.text().catch(() => ''),
                apiKey,
              );
          const retryAfter = res.headers.get('retry-after');
          const notice = classifyModelFailure({
            statusCode: res.status,
            rawBody,
            retryAfterHeader: retryAfter,
            providerName: provider.name,
            modelId,
          });
          const err = new ModelGatewayCallError(notice);
          throw err;
        };

        try {
          if (provider.kind === 'anthropic') {
            const res = await fetch(`${base}/v1/messages`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01',
              },
              body: JSON.stringify({
                model: modelId,
                max_tokens: 8192,
                system: systemPrompt,
                messages: [
                  {
                    role: 'user',
                    content:
                      encodedImages.length > 0
                        ? [
                            ...encodedImages.map(img => ({
                              type: 'image',
                              source: {
                                type: 'base64',
                                media_type: img.mimeType,
                                data: img.base64,
                              },
                            })),
                            {type: 'text', text: userPrompt},
                          ]
                        : userPrompt,
                  },
                ],
                ...(options.effort
                  ? {output_config: {effort: options.effort}}
                  : {}),
              }),
              signal,
            });
            if (!res.ok) await throwHttpFailure(res);
            watchdog.touch();
            const data = (await res.json()) as {
              readonly content?: readonly {readonly text?: string}[];
            };
            return data.content?.map(c => c.text ?? '').join('') || null;
          }

          if (provider.kind === 'gemini') {
            const res = await fetch(
              `${base}/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`,
              {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                  systemInstruction: {parts: [{text: systemPrompt}]},
                  contents: [
                    {
                      role: 'user',
                      parts: [
                        ...encodedImages.map(img => ({
                          inlineData: {
                            mimeType: img.mimeType,
                            data: img.base64,
                          },
                        })),
                        {text: userPrompt},
                      ],
                    },
                  ],
                }),
                signal,
              },
            );
            if (!res.ok) await throwHttpFailure(res);
            watchdog.touch();
            const data = (await res.json()) as {
              readonly candidates?: readonly {
                readonly content?: {
                  readonly parts?: readonly {readonly text?: string}[];
                };
              }[];
            };
            return (
              data.candidates?.[0]?.content?.parts
                ?.map(p => p.text ?? '')
                .join('') || null
            );
          }

          const useStream = Boolean(
            options.onResponseText || options.onThinkingText,
          );
          const res = await fetch(openAiEndpoint(base, 'chat/completions'), {
            method: 'POST',
            ...(isDeepSeekOfficial(base) ? {redirect: 'error' as const} : {}),
            headers: {
              'Content-Type': 'application/json',
              ...(apiKey && apiKey !== 'ollama'
                ? {Authorization: `Bearer ${apiKey}`}
                : {}),
            },
            body: JSON.stringify({
              model: modelId,
              stream: useStream,
              ...(isDeepSeekOfficial(base)
                ? {
                    max_tokens: 4096,
                    thinking: {type: options.effort ? 'enabled' : 'disabled'},
                    ...(options.effort
                      ? {reasoning_effort: options.effort}
                      : {}),
                  }
                : options.effort
                  ? {
                      reasoning_effort: options.effort,
                      max_completion_tokens: 8192,
                    }
                  : {temperature: 0.3, max_tokens: 8192}),
              messages: [
                {role: 'system', content: systemPrompt},
                {
                  role: 'user',
                  content:
                    encodedImages.length > 0
                      ? [
                          ...encodedImages.map(img => ({
                            type: 'image_url',
                            image_url: {
                              url: `data:${img.mimeType};base64,${img.base64}`,
                            },
                          })),
                          {type: 'text', text: userPrompt},
                        ]
                      : userPrompt,
                },
              ],
            }),
            signal,
          });
          if (!res.ok) await throwHttpFailure(res);
          watchdog.touch();

          const ctype = res.headers.get('content-type') ?? '';
          if (useStream && ctype.includes('text/event-stream') && res.body) {
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buf = '';
            let full = '';
            let fullThinking = '';
            let lastTextEmit = 0;
            let lastThinkingEmit = 0;
            const consumeLine = (rawLine: string) => {
              const trimmed = rawLine.trim();
              if (!trimmed.startsWith('data:')) return;
              const payload = trimmed.slice(5).trim();
              if (!payload || payload === '[DONE]') return;
              try {
                const chunk = JSON.parse(payload) as {
                  choices?: readonly {
                    delta?: {
                      content?: string;
                      reasoning_content?: string;
                      reasoning?: string;
                    };
                  }[];
                };
                const deltaObj = chunk.choices?.[0]?.delta;
                const thinkDelta =
                  typeof deltaObj?.reasoning_content === 'string'
                    ? deltaObj.reasoning_content
                    : typeof deltaObj?.reasoning === 'string'
                      ? deltaObj.reasoning
                      : '';
                if (thinkDelta) {
                  fullThinking = (fullThinking + thinkDelta).slice(-16_000);
                  if (Date.now() >= lastThinkingEmit) {
                    options.onThinkingText?.(fullThinking);
                    lastThinkingEmit = Date.now() + 80;
                  }
                }
                const delta = deltaObj?.content;
                if (typeof delta === 'string' && delta.length > 0) {
                  full += delta;
                  if (Date.now() >= lastTextEmit) {
                    options.onResponseText?.(full);
                    lastTextEmit = Date.now() + 80;
                  }
                }
              } catch {
                // Ignore malformed SSE delta frame.
              }
            };
            try {
              while (true) {
                const {value, done} = await reader.read();
                if (done) break;
                watchdog.touch();
                buf += decoder.decode(value, {stream: true});
                const lines = buf.split(/\r?\n/);
                buf = lines.pop() ?? '';
                for (const line of lines) consumeLine(line);
              }
              buf += decoder.decode();
              if (buf.trim()) consumeLine(buf);
            } finally {
              await reader.cancel().catch(() => undefined);
              reader.releaseLock();
            }
            if (fullThinking) {
              options.onThinkingText?.(fullThinking);
            }
            const trimmedFull = full.trim();
            if (trimmedFull) {
              options.onResponseText?.(full);
              return trimmedFull;
            }
            throw new ModelGatewayCallError(
              classifyModelFailure({
                rawBody: 'Empty response from model stream',
                providerName: provider.name,
                modelId,
              }),
            );
          }

          const data = (await res.json()) as {
            readonly choices?: readonly {
              readonly message?: {
                readonly content?: string;
                readonly reasoning_content?: string;
                readonly reasoning?: string;
              };
            }[];
          };
          const msgThinking =
            data.choices?.[0]?.message?.reasoning_content ??
            data.choices?.[0]?.message?.reasoning;
          if (typeof msgThinking === 'string' && msgThinking.trim()) {
            options.onThinkingText?.(msgThinking.trim());
          }
          const out = data.choices?.[0]?.message?.content?.trim() || null;
          if (out && options.onResponseText) {
            options.onResponseText(out);
          }
          if (!out) {
            throw new ModelGatewayCallError(
              classifyModelFailure({
                rawBody: 'Empty response from model provider',
                providerName: provider.name,
                modelId,
              }),
            );
          }
          return out;
        } catch (err) {
          if (err instanceof ModelGatewayCallError) throw err;
          const mappedError = watchdog.aborted
            ? (options.signal?.reason ??
              new DOMException('Aborted', 'AbortError'))
            : watchdog.timedOut
              ? new DOMException('Model stream timed out', 'TimeoutError')
              : err;
          throw new ModelGatewayCallError(
            classifyModelFailure({
              error: mappedError,
              providerName: provider.name,
              modelId,
            }),
          );
        } finally {
          watchdog.dispose();
        }
      },
      {
        maxRetries: 10,
        signal: options.signal,
        onRetry: options.onRetry,
        computeDelayMs: (_attempt, err) => {
          if (err instanceof ModelGatewayCallError) {
            return parseRetryAfterMs(undefined, err.notice.details);
          }
          return undefined;
        },
      },
    );
  }

  /**
   * Standard OpenAI-compatible Function Calling loop for HTTP API models
   * when no local native CLI harness is selected.
   */
  async invokeToolCallingSession(input: {
    readonly route?: BotProviderRoute | null;
    readonly providerId?: string | null;
    readonly modelId?: string | null;
    readonly agent?: AgentPersonaRecord | null;
    readonly systemPrompt: string;
    readonly userPrompt: string;
    readonly tools: readonly {
      readonly name: string;
      readonly description: string;
      readonly inputSchema: Readonly<Record<string, unknown>>;
    }[];
    readonly executeTool: (
      toolName: string,
      args: Record<string, unknown>,
      callId: string,
    ) => Promise<unknown>;
    readonly maxRounds?: number;
    readonly signal?: AbortSignal;
    readonly onRetry?: (retry: TurnRetryState) => void;
    readonly onResponseText?: (text: string) => void;
    readonly onThinkingText?: (thinking: string) => void;
    readonly onToolEvent?: (event: {
      readonly phase: 'start' | 'end';
      readonly callId: string;
      readonly toolName: string;
      readonly args?: Record<string, unknown>;
      readonly ok?: boolean;
      readonly summary?: string;
    }) => void;
  }): Promise<{
    readonly text: string;
    readonly thinking?: string;
    readonly modelLabel: string;
  }> {
    let provider: ModelProviderRecord;
    let modelId: string;
    let apiKey: string;

    if (input.route) {
      const resolved = this.botProvider(input.route);
      provider = resolved.provider;
      apiKey = resolved.key.rawKey;
      modelId = isDeepSeekOfficial(provider.baseUrl)
        ? deepSeekModelId(input.route.model)
        : input.route.model;
    } else {
      const targets =
        input.providerId && input.modelId
          ? [{providerId: input.providerId, modelId: input.modelId}]
          : input.agent
            ? this.resolveOrderedTargets(input.agent, input.userPrompt.length)
            : [];
      const rows = this.db
        .prepare('SELECT * FROM v4_model_providers WHERE enabled = 1')
        .all() as SqlRow[];
      const providerMap = new Map(
        rows.map(r => {
          const mapped = this.mapProvider(r);
          return [mapped.publicRecord.id, mapped] as const;
        }),
      );
      let picked: {
        provider: ModelProviderRecord;
        modelId: string;
        apiKey: string;
      } | null = null;
      for (const target of targets) {
        const entry = providerMap.get(target.providerId);
        if (!entry) continue;
        const key =
          entry.publicRecord.kind === 'ollama'
            ? {rawKey: 'ollama'}
            : entry.internalKeys.find(
                k => k.enabled && !k.quotaExhausted && k.rawKey.length > 0,
              );
        if (!key) continue;
        picked = {
          provider: entry.publicRecord,
          modelId: isDeepSeekOfficial(entry.publicRecord.baseUrl)
            ? deepSeekModelId(target.modelId)
            : target.modelId,
          apiKey: key.rawKey,
        };
        break;
      }
      if (!picked) {
        throw new ForgeError(
          'ADAPTER_UNAVAILABLE',
          '没有可用的 HTTP 模型供应商或有效 API 密钥。',
          503,
        );
      }
      provider = picked.provider;
      modelId = picked.modelId;
      apiKey = picked.apiKey;
    }

    const base = provider.baseUrl.replace(/\/+$/, '');
    const modelLabel = `${provider.name} / ${modelId}`;
    const openAiTools = input.tools.map(t => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      },
    }));

    const messages: Array<Record<string, unknown>> = [
      {role: 'system', content: input.systemPrompt},
      {role: 'user', content: input.userPrompt},
    ];
    const maxRounds = input.maxRounds ?? 16;
    const thinkingParts: string[] = [];

    for (let round = 0; round < maxRounds; round++) {
      input.signal?.throwIfAborted();
      const responseData = await retryWithBackoff(
        async () => {
          const watchdog = createStreamIdleWatchdog({
            idleTimeoutMs: 150_000,
            hardCeilingMs: 900_000,
            signal: input.signal,
          });
          try {
            const res = await fetch(openAiEndpoint(base, 'chat/completions'), {
              method: 'POST',
              ...(isDeepSeekOfficial(base) ? {redirect: 'error' as const} : {}),
              headers: {
                'Content-Type': 'application/json',
                ...(apiKey && apiKey !== 'ollama'
                  ? {Authorization: `Bearer ${apiKey}`}
                  : {}),
              },
              body: JSON.stringify({
                model: modelId,
                stream: false,
                messages,
                ...(openAiTools.length > 0
                  ? {tools: openAiTools, tool_choice: 'auto'}
                  : {}),
              }),
              signal: watchdog.signal,
            });
            if (!res.ok) {
              const rawBody = isDeepSeekOfficial(base)
                ? await providerHttpError(res, apiKey)
                : redactProviderDiagnostic(
                    await res.text().catch(() => ''),
                    apiKey,
                  );
              throw new ModelGatewayCallError(
                classifyModelFailure({
                  statusCode: res.status,
                  rawBody,
                  retryAfterHeader: res.headers.get('retry-after'),
                  providerName: provider.name,
                  modelId,
                }),
              );
            }
            watchdog.touch();
            return (await res.json()) as {
              readonly choices?: readonly {
                readonly message?: {
                  readonly role?: string;
                  readonly content?: string | null;
                  readonly reasoning_content?: string | null;
                  readonly tool_calls?: readonly {
                    readonly id?: string;
                    readonly type?: string;
                    readonly function?: {
                      readonly name?: string;
                      readonly arguments?: string;
                    };
                  }[];
                };
              }[];
            };
          } catch (err) {
            if (err instanceof ModelGatewayCallError) throw err;
            const mapped = watchdog.aborted
              ? (input.signal?.reason ??
                new DOMException('Aborted', 'AbortError'))
              : watchdog.timedOut
                ? new DOMException('Model request timed out', 'TimeoutError')
                : err;
            throw new ModelGatewayCallError(
              classifyModelFailure({
                error: mapped,
                providerName: provider.name,
                modelId,
              }),
            );
          } finally {
            watchdog.dispose();
          }
        },
        {
          maxRetries: 4,
          signal: input.signal,
          onRetry: input.onRetry,
        },
      );

      const message = responseData.choices?.[0]?.message;
      const content =
        typeof message?.content === 'string' ? message.content : '';
      const reasoning =
        typeof message?.reasoning_content === 'string'
          ? message.reasoning_content.trim()
          : '';
      if (reasoning) {
        thinkingParts.push(reasoning);
        input.onThinkingText?.(thinkingParts.join('\n\n'));
      }
      const toolCalls = Array.isArray(message?.tool_calls)
        ? message.tool_calls
        : [];
      if (toolCalls.length === 0) {
        if (content) input.onResponseText?.(content);
        return {
          text: content.trim(),
          thinking: thinkingParts.join('\n\n') || undefined,
          modelLabel,
        };
      }

      messages.push({
        role: 'assistant',
        content: content || null,
        tool_calls: toolCalls,
      });

      for (let i = 0; i < toolCalls.length; i++) {
        input.signal?.throwIfAborted();
        const tc = toolCalls[i]!;
        const callId = tc.id || `fc-${round}-${i}`;
        const toolName = tc.function?.name?.trim() ?? '';
        let args: Record<string, unknown> = {};
        if (typeof tc.function?.arguments === 'string') {
          try {
            const parsed = JSON.parse(tc.function.arguments) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
              args = parsed as Record<string, unknown>;
          } catch {
            args = {};
          }
        }
        input.onToolEvent?.({phase: 'start', callId, toolName, args});
        try {
          const result = await input.executeTool(toolName, args, callId);
          const text =
            typeof result === 'string'
              ? result
              : JSON.stringify(result ?? null);
          input.onToolEvent?.({
            phase: 'end',
            callId,
            toolName,
            ok: true,
            summary: text.slice(0, 1200),
          });
          messages.push({
            role: 'tool',
            tool_call_id: callId,
            content: text,
          });
        } catch (error) {
          const errText =
            error instanceof Error ? error.message : String(error);
          input.onToolEvent?.({
            phase: 'end',
            callId,
            toolName,
            ok: false,
            summary: errText.slice(0, 1200),
          });
          messages.push({
            role: 'tool',
            tool_call_id: callId,
            content: JSON.stringify({error: errText}),
          });
        }
      }
    }

    throw new ForgeError(
      'INTERNAL_ERROR',
      `HTTP 工具调用达到最大轮次 (${maxRounds}) 仍未结束。`,
      500,
    );
  }
}
