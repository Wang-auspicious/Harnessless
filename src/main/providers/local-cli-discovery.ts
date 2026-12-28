import {nativeAttempt, recordNativeInput} from './native-usage.ts';
import {
  isRetiredPiModel,
  isModelDeprecatedError,
} from '../../shared/retired-cli-models.ts';
import {ProviderCommentary} from './provider-commentary.ts';
import {FileToolReceipts} from './file-tool-receipts.ts';
import {ClaudeNativePrompts} from './claude-native-prompts.ts';
import {runClaudeTerminal} from './claude-terminal.ts';
import {
  nativeProviderImages,
  type NativeProviderImage,
} from './native-provider-images.ts';
import {
  buildCliHostBridgeArgs,
  buildCliImageArgs,
  type HostBridgeLaunchConfig,
} from './host-control-plane-bridge.ts';
import {ensurePiShellDescriptionExtension} from './pi-shell-description-extension.ts';
import type {ResolvedInputImage} from '../media/local-media-store.ts';
import type {NativeProviderPrompt} from '../../shared/native-provider-prompt.ts';
/**
 * Magpie-Inspired Zero-Config Local CLI & Model Discovery + Direct Native Invocation.
 *
 * Strictly inspects local CLI config/cache metadata (read-only, zero credential
 * extraction or logging) and invokes user-installed official CLI binaries (`pi`,
 * `codex`, `agy`, `claude`, `opencode`, `gemini`, `cursor`, `kimi`, `hermes`)
 * using each CLI's own local login session. Zero reverse-proxying, zero stale
 * hardcoded model names.
 */

import {
  DEFAULT_CLI_PERMISSION_MODE,
  type CliPermissionMode,
} from '../../shared/cli-permission-mode.ts';
import {
  cliMcpIsolationArgs,
  cliPermissionLaunchArgs,
} from '../../shared/cli-permission-support.ts';
import {
  CodexAppServerSession,
  PersistentCliUnsupportedError,
  invokeCodexAppServer,
  type CodexDecisionSession,
} from '../codex/codex-app-server-session.ts';
import {
  prepareIsolatedCodexHome,
  resolveCodexMetadataPaths,
  resolveIsolatedCodexHome,
} from '../codex/codex-home-isolation.ts';
import {WebFetchReceipts} from './web-fetch-receipts.ts';
import {ShellToolCalls, type ShellCall} from './shell-tool-trace.ts';
import {
  ClaudePlanStream,
  readProviderPlan,
} from '../orchestration/conversation-plan.ts';
import type {
  ConversationPlanItem,
  ShellToolTrace,
  TurnRetryState,
} from '../../shared/v4-types.ts';
import {
  classifyModelFailure,
  ModelGatewayCallError,
  parseRetryAfterMs,
  retryWithBackoff,
} from './gateway-resilience.ts';
import {createStreamIdleWatchdog} from './stream-idle-watchdog.ts';
import {reapProcessTree} from './process-tree-reap.ts';
import {execFile, execFileSync, spawn} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {createConnection} from 'node:net';
import {homedir, tmpdir} from 'node:os';
import {dirname, isAbsolute, join} from 'node:path';
import {
  rememberCodexCatalog,
  resolveNormalizedModelLaunch,
} from './agent-model-probe.ts';
import type {ProbedModelCapability} from '../../shared/agent-model-probe-spec.ts';
import {supportsChiefToolCalling} from '../../shared/bot-workspace.ts';
import {nodeExecutable} from '../verification/sandbox/node-host.ts';
import {
  assertBenchmarkLocalModel,
  BENCHMARK_PI_MODEL,
  benchmarkModelLocked,
  blockBenchmarkModelRoute,
  recordBenchmarkPiResult,
} from './benchmark-model-lock.ts';

export type LocalCliId =
  | 'agy'
  | 'codex'
  | 'pi'
  | 'claude'
  | 'gemini'
  | 'cursor'
  | 'opencode'
  | 'kimi'
  | 'hermes';

export interface DiscoveredCliModel {
  readonly id: string;
  readonly label: string;
  readonly provider?: string;
  readonly source?: string;
  readonly contextK?: number;
  readonly maxOutK?: number;
  readonly reasoning?: boolean;
  readonly efforts?: readonly string[];
  readonly defaultEffort?: string;
  readonly images?: boolean;
  readonly reachable?: boolean;
  readonly authReady?: boolean;
  readonly isUserDefault?: boolean;
}

export interface DiscoveredLocalCli {
  readonly id: LocalCliId;
  readonly label: string;
  readonly command: string;
  readonly available: boolean;
  readonly authReady: boolean;
  readonly resolvedPath: string | null;
  readonly directNodeEntry: string | null;
  readonly version: string | null;
  readonly defaultModel: string;
  readonly fastModel: string;
  readonly models: readonly DiscoveredCliModel[];
  readonly nativeCatalog?: boolean;
  readonly catalogIssue?: 'incompatible' | 'unavailable';
  readonly supportsInteractivePty: boolean;
  readonly supportsHeadlessPrint: boolean;
  readonly authNote: string;
}

export interface LocalCliRegistrySnapshot {
  readonly scannedAt: string;
  readonly clis: readonly DiscoveredLocalCli[];
  readonly recommendedCliId: LocalCliId | null;
  readonly recommendedModel: string | null;
}

export interface CliToolTraceItem {
  readonly callId?: string;
  readonly fileRead?: import('../../shared/conversation-files.ts').ConversationFileRead;
  readonly toolInput?: Readonly<Record<string, unknown>>;
  readonly webFetch?: import('../../shared/web-fetch-input.ts').WebFetchInput;
  readonly fileChange?: import('../../shared/conversation-files.ts').ConversationFileChange;
  readonly publication?: import('../../shared/conversation-files.ts').PublishedArtifactReceipt;
  readonly artifactOpen?: import('../../shared/conversation-files.ts').PublishedArtifactReceipt;
  readonly shell?: ShellToolTrace;
  readonly precedingThinking?: readonly string[];
  readonly toolName: string;
  readonly summary: string;
  readonly ok: boolean;
}

let runtimeCliBridgeEnv: Readonly<Record<string, string>> | null = null;

export function setRuntimeCliBridgeEnv(
  env: {readonly apiUrl: string; readonly apiToken: string} | null,
): void {
  runtimeCliBridgeEnv = env
    ? {
        HARNESSLESS_API_URL: env.apiUrl,
        HARNESSLESS_API_TOKEN: env.apiToken,
      }
    : null;
}

export interface CliLiveToolEvent {
  readonly phase: 'start' | 'end';
  readonly callId: string;
  readonly toolName: string;
  readonly args?: Record<string, unknown>;
  readonly ok?: boolean;
  readonly summary?: string;
}

export interface LocalCliInvokeRequest {
  readonly claudeTerminal?: {threadId: string; workerDispatchId?: string};
  readonly onNativeTerminal?: (terminalId: string) => void;
  readonly onNativeImage?: (image: NativeProviderImage) => void;
  readonly hostPermission?: import('../session/project-operation-permission.ts').ProjectHostPermission;
  readonly scopedWorktree?: boolean;
  readonly onNativePrompt?: (prompt: NativeProviderPrompt) => void;
  readonly onWebFetch?: (
    call: import('./web-fetch-receipts.ts').WebFetchCall,
  ) => void;
  readonly onShellCalls?: (calls: readonly ShellCall[]) => void;
  readonly onPlan?: (items: readonly ConversationPlanItem[]) => void;
  readonly onToolEvent?: (event: CliLiveToolEvent) => void;
  readonly signal?: AbortSignal;
  readonly onCommentary?: (id: string, text: string) => void;
  readonly onProgress?: (kind: 'summary' | 'text', delta: string) => void;
  readonly onRetry?: (retry: TurnRetryState) => void;
  readonly requirePinnedPi?: true;
  readonly cliId: LocalCliId;
  readonly readOnly?: boolean;
  readonly model?: string;
  readonly systemPrompt?: string;
  readonly userPrompt: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly hardCeilingMs?: number;
  readonly maxRetries?: number;
  readonly enableTools?: boolean;
  readonly toolsOverride?: string;
  readonly strictToolFree?: boolean;
  readonly hostToolsOnly?: boolean;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly decisionSession?: CodexDecisionSession;
  readonly decisionDelta?: string;
  readonly requireProviderEvidence?: true;
  readonly sessionFile?: string;
  readonly resumeSessionId?: string;
  readonly persistSession?: boolean;
  readonly ephemeral?: boolean;
  readonly permissionMode?: CliPermissionMode;
  readonly inheritExternalMcp?: boolean;
  readonly isolateExtensions?: boolean;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly inputImages?: readonly ResolvedInputImage[];
  readonly hostBridge?: HostBridgeLaunchConfig;
  readonly thinkingLevel?:
    'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export interface PiTokenUsage {
  readonly input: number | null;
  readonly output: number | null;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly totalTokens: number | null;
  readonly lastContextTokens: number | null;
  readonly contextWindow: number | null;
}

export interface LocalCliInvokeResult {
  readonly measured?: {
    responses?: number;
    retries?: number;
    inputTokens?: number;
    cacheReadTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
  };
  readonly diagnostics?: {
    finalHash: string;
    source: 'item' | 'stream' | 'empty';
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
  };
  readonly isolatedSessionHash?: string;
  readonly providerInterruption?: 'server_overloaded' | 'stream_retry';
  readonly terminalExit?: true;
  readonly hasNativeImage?: boolean;
  readonly attestedModel?: string;
  readonly usage?: PiTokenUsage | null;
  readonly ok: boolean;
  readonly cliId: LocalCliId;
  readonly model: string;
  readonly text: string;
  readonly thinking?: string;
  readonly toolTraces?: readonly CliToolTraceItem[];
  readonly stderr: string;
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly timeoutKind?: 'idle_timeout' | 'hard_timeout';
  readonly aborted?: boolean;
  readonly providerSessionId?: string;
  readonly transcriptPath?: string;
  readonly contextWindowTokens?: number;
}

export interface InteractivePtyCommandSpec {
  readonly file: string;
  readonly args: readonly string[];
  readonly displayCommand: string;
  readonly env?: Readonly<Record<string, string>>;
}

interface CliDefinition {
  readonly id: LocalCliId;
  readonly label: string;
  readonly command: string;
  readonly supportsInteractivePty: boolean;
  readonly supportsHeadlessPrint: boolean;
  readonly authNote: string;
  readonly extraWindowsPaths: () => readonly string[];
  readonly npmEntryRelative?: readonly string[];
}

const CLI_DEFINITIONS: readonly CliDefinition[] = [
  {
    id: 'pi',
    label: 'Pi Coding Agent',
    command: 'pi',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote:
      'Reads ~/.pi/agent/{settings,models,auth}.json & `pi --list-models`',
    extraWindowsPaths: () => [
      join(process.env['APPDATA'] ?? '', 'npm', 'pi.cmd'),
    ],
    npmEntryRelative: [
      'node_modules',
      '@mariozechner',
      'pi-coding-agent',
      'dist',
      'cli.js',
    ],
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    command: 'codex',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote:
      'Reads ~/.codex/{config.toml,models_cache.json} (official Codex login)',
    extraWindowsPaths: () => [
      ...windowsCodexDesktopPaths(),
      join(process.env['APPDATA'] ?? '', 'npm', 'codex.cmd'),
    ],
    npmEntryRelative: ['node_modules', '@openai', 'codex', 'bin', 'codex.js'],
  },
  {
    id: 'agy',
    label: 'Antigravity (agy)',
    command: 'agy',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Uses native Antigravity CLI login & `agy models`',
    extraWindowsPaths: () => [
      join(process.env['LOCALAPPDATA'] ?? '', 'agy', 'bin', 'agy.exe'),
    ],
  },
  {
    id: 'claude',
    label: 'Claude Code',
    command: 'claude',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote:
      'Reads ~/.claude.json & ~/.claude/settings.json (official Claude login)',
    extraWindowsPaths: () => [
      join(homedir(), '.local', 'bin', 'claude.exe'),
      join(process.env['APPDATA'] ?? '', 'npm', 'claude.cmd'),
    ],
    npmEntryRelative: [
      'node_modules',
      '@anthropic-ai',
      'claude-code',
      'cli.js',
    ],
  },
  {
    id: 'opencode',
    label: 'OpenCode CLI',
    command: 'opencode',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Reads ~/.config/opencode & ~/.local/share/opencode/auth.json',
    extraWindowsPaths: () => [
      join(process.env['APPDATA'] ?? '', 'npm', 'opencode.cmd'),
    ],
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    command: 'gemini',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Reads ~/.gemini/settings.json (official Gemini CLI login)',
    extraWindowsPaths: () => [
      join(process.env['APPDATA'] ?? '', 'npm', 'gemini.cmd'),
    ],
    npmEntryRelative: [
      'node_modules',
      '@google',
      'gemini-cli',
      'dist',
      'index.js',
    ],
  },
  {
    id: 'cursor',
    label: 'Cursor CLI',
    command: 'cursor',
    supportsInteractivePty: false,
    supportsHeadlessPrint: false,
    authNote: 'Detected official local Cursor IDE CLI',
    extraWindowsPaths: () => [
      join(
        process.env['LOCALAPPDATA'] ?? '',
        'Programs',
        'cursor',
        'resources',
        'app',
        'bin',
        'cursor.cmd',
      ),
    ],
  },
  {
    id: 'kimi',
    label: 'Kimi CLI',
    command: 'kimi',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Uses official local Kimi CLI login',
    extraWindowsPaths: () => [],
  },
  {
    id: 'hermes',
    label: 'Hermes CLI',
    command: 'hermes',
    supportsInteractivePty: true,
    supportsHeadlessPrint: true,
    authNote: 'Uses official local Hermes CLI login',
    extraWindowsPaths: () => [],
  },
];

function safeReadJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function parseCompactK(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const s = raw.trim().toUpperCase();
  const m = /^(\d+(?:\.\d+)?)([KM])?$/.exec(s);
  if (!m) return undefined;
  const val = Number.parseFloat(m[1]!);
  if (!Number.isFinite(val)) return undefined;
  if (m[2] === 'M') return Math.round(val * 1000);
  if (m[2] === 'K') return Math.round(val);
  return val >= 1000 ? Math.round(val / 1000) : Math.round(val);
}

function isLoopbackUrl(rawUrl: string | undefined): {
  readonly isLoopback: boolean;
  readonly host?: string;
  readonly port?: number;
} {
  if (!rawUrl) return {isLoopback: false};
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
      const port =
        Number.parseInt(u.port, 10) || (u.protocol === 'https:' ? 443 : 80);
      return {
        isLoopback: true,
        host: host === 'localhost' ? '127.0.0.1' : host,
        port,
      };
    }
  } catch {
    // Ignore invalid URL.
  }
  return {isLoopback: false};
}

const loopbackReachabilityCache = new Map<
  string,
  {readonly reachable: boolean; readonly atMs: number}
>();
const LOOPBACK_TTL_MS = 20_000;

async function probeLoopbackPortAsync(
  host: string,
  port: number,
  timeoutMs = 220,
): Promise<boolean> {
  const key = `${host}:${port}`;
  const cached = loopbackReachabilityCache.get(key);
  if (cached && Date.now() - cached.atMs < LOOPBACK_TTL_MS) {
    return cached.reachable;
  }
  const reachable = await new Promise<boolean>(resolvePromise => {
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      socket.destroy();
      resolvePromise(ok);
    };
    const socket = createConnection({host, port});
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
  loopbackReachabilityCache.set(key, {reachable, atMs: Date.now()});
  return reachable;
}

function getCachedLoopbackReachable(host: string, port: number): boolean {
  const key = `${host}:${port}`;
  const cached = loopbackReachabilityCache.get(key);
  if (cached && Date.now() - cached.atMs < LOOPBACK_TTL_MS * 3) {
    return cached.reachable;
  }
  // Fire background probe so subsequent calls get the real status without blocking sync reads.
  void probeLoopbackPortAsync(host, port);
  return false;
}

/**
 * Orca-style Windows `.cmd` shim unwrapping: resolves native `.exe` targets
 * directly (e.g. `claude.cmd` -> `node_modules/@anthropic-ai/claude-code/bin/claude.exe`)
 * so spawning never invokes `cmd.exe` or flashes a console window.
 */
function unwrapWindowsDirectExeShim(candidate: string): string {
  if (
    process.platform !== 'win32' ||
    !candidate.toLowerCase().endsWith('.cmd') ||
    !existsSync(candidate)
  ) {
    return candidate;
  }
  try {
    const shim = readFileSync(candidate, 'utf8');
    const m = /"(?:%~dp0|%dp0%)\\?([^"\r\n]+\.(?:exe|com))"/i.exec(shim);
    if (m?.[1]) {
      const dir = candidate.replace(/[\\/][^\\/]+$/, '');
      const target = join(dir, ...m[1].split(/[\\/]+/));
      if (existsSync(target)) {
        return target;
      }
    }
  } catch {
    // Keep original path on unreadable shim.
  }
  return candidate;
}

let installedCodexPath: string | null | undefined;
function windowsCodexDesktopPaths(): string[] {
  if (process.platform !== 'win32') return [];
  if (installedCodexPath && !existsSync(installedCodexPath)) {
    installedCodexPath = undefined;
  }
  if (installedCodexPath === undefined) {
    installedCodexPath = null;
    const packages =
      'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages';
    const registry = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'reg.exe',
    );
    const query = (args: string[]) =>
      execFileSync(registry, ['query', ...args], {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    try {
      const keys = query([packages])
        .split(/\r?\n/)
        .map(row => row.trim())
        .filter(row =>
          /\\OpenAI\.Codex_[\d.]+_[^\\]+__2p2nqsd0c76g0$/i.test(row),
        );
      keys.sort((a, b) => b.localeCompare(a, 'en', {numeric: true}));
      for (const key of keys) {
        const root = /REG_SZ\s+(.+)/
          .exec(query([key, '/v', 'PackageRootFolder']))?.[1]
          ?.trim();
        if (!root) continue;
        const candidate = join(root, 'app', 'resources', 'codex.exe');
        if (existsSync(candidate)) {
          installedCodexPath = candidate;
          break;
        }
      }
    } catch {
      /* Standalone CLI installations are resolved from PATH. */
    }
  }
  return installedCodexPath ? [installedCodexPath] : [];
}

function resolveOnPath(
  command: string,
  extraWindowsPaths: readonly string[],
): string | null {
  const isWin = process.platform === 'win32';
  let firstCmdFallback: string | null = null;
  // Check known fast paths first on Windows (avoids scanning 40+ PATH dirs).
  if (isWin) {
    for (const candidate of extraWindowsPaths) {
      if (candidate && existsSync(candidate)) {
        const unwrapped = unwrapWindowsDirectExeShim(candidate);
        if (unwrapped.toLowerCase().endsWith('.exe')) {
          return unwrapped;
        }
        if (!firstCmdFallback) {
          firstCmdFallback = unwrapped;
        }
      }
    }
    if (firstCmdFallback && command !== 'codex') {
      return firstCmdFallback;
    }
  }
  const pathEnv = process.env['PATH'] ?? '';
  // Prefer native `.exe` over `.cmd` across PATH so Windows never needs cmd.exe
  const exts = isWin ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of pathEnv.split(isWin ? ';' : ':')) {
    const cleanDir = dir.trim().replace(/^"|"$/g, '');
    if (!cleanDir) continue;
    for (const ext of exts) {
      const candidate = join(cleanDir, `${command}${ext}`);
      if (!existsSync(candidate)) continue;
      const unwrapped = unwrapWindowsDirectExeShim(candidate);
      if (!isWin || unwrapped.toLowerCase().endsWith('.exe')) {
        return unwrapped;
      }
      if (!firstCmdFallback) {
        firstCmdFallback = unwrapped;
      }
    }
  }
  return firstCmdFallback;
}

function resolveDirectNodeEntry(
  def: CliDefinition,
  resolvedPath: string | null,
): string | null {
  if (def.id === 'codex' && resolvedPath && /\.exe$/i.test(resolvedPath))
    return null;
  // Dynamically resolve npm `.cmd` shim target on Windows (e.g. `%dp0%\node_modules\...\cli.js`)
  if (
    process.platform === 'win32' &&
    resolvedPath &&
    resolvedPath.toLowerCase().endsWith('.cmd') &&
    existsSync(resolvedPath)
  ) {
    try {
      const shim = readFileSync(resolvedPath, 'utf8');
      const m = /"%dp0%\\([^"]+\.(?:js|cjs|mjs))"/i.exec(shim);
      if (m?.[1]) {
        const dir = resolvedPath.replace(/[\\/][^\\/]+$/, '');
        const candidate = join(dir, ...m[1].split(/[\\/]+/));
        if (existsSync(candidate)) {
          return candidate;
        }
      }
    } catch {
      // Fall through to static hints.
    }
  }
  if (!def.npmEntryRelative) return null;
  const npmRoot =
    process.platform === 'win32'
      ? join(process.env['APPDATA'] ?? '', 'npm')
      : '/usr/local/lib';
  const candidate = join(npmRoot, ...def.npmEntryRelative);
  if (existsSync(candidate)) return candidate;
  if (def.id === 'pi') {
    for (const rel of [
      [
        'node_modules',
        '@earendil-works',
        'pi-coding-agent',
        'dist',
        'bundle',
        'cli.js',
      ],
      ['node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'cli.js'],
    ]) {
      const alt = join(npmRoot, ...rel);
      if (existsSync(alt)) return alt;
    }
  }
  return null;
}

function isInstalledFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function resolveWindowsCodexInstallation(
  registered?: readonly string[],
) {
  const runtime = process.env.CODEX_APP_RUNTIME_CLI_PATH?.trim();
  if (
    runtime &&
    isAbsolute(runtime) &&
    /\.exe$/i.test(runtime) &&
    isInstalledFile(runtime)
  ) {
    return {resolvedPath: runtime, directNodeEntry: null};
  }
  const desktop = (registered ?? windowsCodexDesktopPaths()).find(
    path => isAbsolute(path) && /\.exe$/i.test(path) && isInstalledFile(path),
  );
  if (desktop) return {resolvedPath: desktop, directNodeEntry: null};
  const def = CLI_DEFINITIONS.find(entry => entry.id === 'codex')!;
  const appData = process.env.APPDATA;
  if (def.npmEntryRelative && appData && isAbsolute(appData)) {
    const npm = join(appData, 'npm');
    const resolvedPath = join(npm, 'codex.cmd');
    const directNodeEntry = join(npm, ...def.npmEntryRelative);
    if (isInstalledFile(resolvedPath) && isInstalledFile(directNodeEntry)) {
      return {resolvedPath, directNodeEntry};
    }
  }
}

function resolveCliInstallation(def: CliDefinition) {
  if (process.platform === 'win32' && def.id === 'codex') {
    const installed = resolveWindowsCodexInstallation();
    if (installed) return installed;
  }
  const resolvedPath = resolveOnPath(def.command, def.extraWindowsPaths());
  const directNodeEntry = resolvedPath
    ? resolveDirectNodeEntry(def, resolvedPath)
    : null;
  return {resolvedPath, directNodeEntry};
}

function parsePiListModelsOutput(
  stdout: string,
  loopbackStatusByProvider: ReadonlyMap<string, boolean>,
  userDefaultRef: string | null,
): DiscoveredCliModel[] {
  const models: DiscoveredCliModel[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (
      !trimmed ||
      trimmed.startsWith('provider') ||
      trimmed.startsWith('Warning') ||
      trimmed.startsWith('---')
    ) {
      continue;
    }
    const cols = trimmed.split(/\s+/);
    if (cols.length < 2) continue;
    const provider = cols[0]!;
    const model = cols[1]!;
    if (!provider || !model) continue;
    const fullId = `${provider}/${model}`;
    const isLoopbackProv = loopbackStatusByProvider.has(provider);
    const reachable = isLoopbackProv
      ? Boolean(loopbackStatusByProvider.get(provider))
      : true;
    models.push({
      id: fullId,
      label: `${model} (${provider})`,
      provider,
      source: 'pi-cli',
      contextK: parseCompactK(cols[2]),
      maxOutK: parseCompactK(cols[3]),
      reasoning: cols[4]?.toLowerCase() === 'yes',
      images: cols[5]?.toLowerCase() === 'yes',
      reachable,
      authReady: true,
      isUserDefault: userDefaultRef === fullId,
    });
  }
  return models;
}

interface PiLocalMetadata {
  readonly defaultRef: string | null;
  readonly authProviders: ReadonlySet<string>;
  readonly providerBaseUrls: ReadonlyMap<string, string>;
  readonly configModels: readonly DiscoveredCliModel[];
}

function readPiLocalMetadata(
  loopbackStatusOverride?: ReadonlyMap<string, boolean>,
): PiLocalMetadata {
  const piDir = join(homedir(), '.pi', 'agent');
  const settings = safeReadJsonFile<{
    defaultProvider?: string;
    defaultModel?: string;
    defaultThinkingLevel?: string;
  }>(join(piDir, 'settings.json'));
  const defaultRef =
    settings?.defaultProvider && settings?.defaultModel
      ? `${settings.defaultProvider.trim()}/${settings.defaultModel.trim()}`
      : null;

  // Read ONLY provider key names from auth.json — never read/store/log secret values.
  const authObj = safeReadJsonFile<Record<string, unknown>>(
    join(piDir, 'auth.json'),
  );
  const authProviders = new Set<string>(
    authObj && typeof authObj === 'object' ? Object.keys(authObj) : [],
  );

  const modelsFile = safeReadJsonFile<{
    providers?: Record<
      string,
      {
        baseUrl?: string;
        apiKey?: string;
        models?: Array<{
          id?: string;
          name?: string;
          reasoning?: boolean;
          contextWindow?: number;
          maxTokens?: number;
          input?: string[];
        }>;
      }
    >;
  }>(join(piDir, 'models.json'));

  const providerBaseUrls = new Map<string, string>();
  const configModels: DiscoveredCliModel[] = [];

  if (modelsFile?.providers && typeof modelsFile.providers === 'object') {
    for (const [provId, prov] of Object.entries(modelsFile.providers)) {
      if (prov?.baseUrl) {
        providerBaseUrls.set(provId, prov.baseUrl);
      }
      const lb = isLoopbackUrl(prov?.baseUrl);
      const reachable = lb.isLoopback
        ? loopbackStatusOverride?.has(provId)
          ? Boolean(loopbackStatusOverride.get(provId))
          : getCachedLoopbackReachable(lb.host!, lb.port!)
        : true;
      const authReady =
        lb.isLoopback ||
        authProviders.has(provId) ||
        Boolean(prov?.apiKey && String(prov.apiKey).trim().length > 0);

      for (const m of prov?.models ?? []) {
        const mid = m?.id?.trim();
        if (!mid) continue;
        const fullId = `${provId}/${mid}`;
        configModels.push({
          id: fullId,
          label: `${m.name?.trim() || mid} (${provId})`,
          provider: provId,
          source: 'pi-models-json',
          contextK:
            typeof m.contextWindow === 'number'
              ? Math.round(m.contextWindow / 1000)
              : undefined,
          maxOutK:
            typeof m.maxTokens === 'number'
              ? Math.round(m.maxTokens / 1000)
              : undefined,
          reasoning: Boolean(m.reasoning),
          images: Array.isArray(m.input) && m.input.includes('image'),
          reachable,
          authReady,
          isUserDefault: defaultRef === fullId,
        });
      }
    }
  }

  // Always include user's settings.json defaultRef at highest priority even before CLI list runs
  if (defaultRef && !configModels.some(m => m.id === defaultRef)) {
    const slashIdx = defaultRef.indexOf('/');
    const prov = slashIdx > 0 ? defaultRef.slice(0, slashIdx) : undefined;
    const mod = slashIdx > 0 ? defaultRef.slice(slashIdx + 1) : defaultRef;
    const lb = isLoopbackUrl(prov ? providerBaseUrls.get(prov) : undefined);
    const reachable =
      lb.isLoopback && prov
        ? loopbackStatusOverride?.has(prov)
          ? Boolean(loopbackStatusOverride.get(prov))
          : getCachedLoopbackReachable(lb.host!, lb.port!)
        : true;
    configModels.unshift({
      id: defaultRef,
      label: prov ? `${mod} (${prov})` : mod,
      provider: prov,
      source: 'pi-settings',
      reachable,
      authReady: !prov || authProviders.has(prov) || lb.isLoopback,
      isUserDefault: true,
    });
  }

  return {defaultRef, authProviders, providerBaseUrls, configModels};
}

function mergeAndSortPiModels(
  cliModels: readonly DiscoveredCliModel[],
  meta: PiLocalMetadata,
): DiscoveredCliModel[] {
  const byId = new Map<string, DiscoveredCliModel>();
  for (const m of cliModels) {
    byId.set(m.id, m);
  }
  for (const m of meta.configModels) {
    if (!byId.has(m.id)) {
      byId.set(m.id, m);
    } else if (m.isUserDefault) {
      byId.set(m.id, {...byId.get(m.id)!, isUserDefault: true});
    }
  }
  const merged = Array.from(byId.values());
  const isUserConfiguredPiModel = (m: DiscoveredCliModel): boolean =>
    m.source === 'pi-models-json' ||
    m.source === 'pi-settings' ||
    m.id.startsWith('magpie/');

  merged.sort((a, b) => {
    const aDef = a.isUserDefault && a.reachable !== false ? 1 : 0;
    const bDef = b.isUserDefault && b.reachable !== false ? 1 : 0;
    if (aDef !== bDef) return bDef - aDef;

    // Always preserve user-configured models (~/.pi/agent/models.json, e.g. magpie/*)
    // ahead of huge openrouter/* catalogs so async `pi --list-models` never evicts them.
    const aUserCfg = isUserConfiguredPiModel(a) ? 1 : 0;
    const bUserCfg = isUserConfiguredPiModel(b) ? 1 : 0;
    if (aUserCfg !== bUserCfg) return bUserCfg - aUserCfg;

    const aLive = a.reachable !== false && a.authReady !== false ? 1 : 0;
    const bLive = b.reachable !== false && b.authReady !== false ? 1 : 0;
    if (aLive !== bLive) return bLive - aLive;

    // Prefer direct authenticated providers (opencode-go, openrouter, etc.) over dead proxies
    const aDirect =
      a.provider && !meta.providerBaseUrls.has(a.provider) ? 1 : 0;
    const bDirect =
      b.provider && !meta.providerBaseUrls.has(b.provider) ? 1 : 0;
    if (aDirect !== bDirect) return bDirect - aDirect;

    return a.id.localeCompare(b.id);
  });
  return merged.slice(0, 240);
}

function runPiListModelsAsync(
  exePath: string,
  nodeEntry: string | null,
): Promise<string> {
  if (
    !nodeEntry &&
    process.platform === 'win32' &&
    /\.(cmd|bat)$/i.test(exePath)
  ) {
    // Never launch cmd.exe on Windows (prevents flashing console window).
    return Promise.resolve('');
  }
  return new Promise(resolvePromise => {
    const cmd = nodeEntry ? nodeExecutable() : exePath;
    const args = nodeEntry
      ? [nodeEntry, '--no-extensions', '--list-models']
      : ['--no-extensions', '--list-models'];
    execFile(
      cmd,
      args,
      {
        encoding: 'utf8',
        timeout: 8_000,
        windowsHide: true,
      },
      (_err, stdout) => {
        resolvePromise(`${stdout ?? ''}`);
      },
    );
  });
}

function parseAgyModelsOutput(out: string): DiscoveredCliModel[] {
  const models: DiscoveredCliModel[] = [];
  for (const rawLine of out.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('Fetching')) continue;
    const [id, label] = line.split(/\t+/);
    if (id && /^[a-z0-9][a-z0-9._-]+$/i.test(id.trim())) {
      models.push({
        id: id.trim(),
        label: (label ?? id).trim(),
        provider: 'antigravity',
        source: 'agy-cli',
        reachable: true,
        authReady: true,
      });
    }
  }
  return models;
}

function discoverAgyModelsAsync(
  exePath: string,
): Promise<DiscoveredCliModel[]> {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(exePath)) {
    return Promise.resolve([]);
  }
  return new Promise(resolvePromise => {
    let settled = false;
    let buf = '';
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const child = spawn(exePath, ['models'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(hardTimer);
      try {
        child.kill();
      } catch {
        // Child process may have already exited.
      }
      resolvePromise(parseAgyModelsOutput(buf));
    };
    const hardTimer = setTimeout(finish, 20_000);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      buf += chunk;
      if (parseAgyModelsOutput(buf).length >= 5) {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(finish, 350);
      }
    });
    child.on('error', finish);
    child.on('close', finish);
  });
}

function discoverCodexModels(live?: readonly ProbedModelCapability[]): {
  readonly models: DiscoveredCliModel[];
  readonly authReady: boolean;
  readonly defaultModel: string;
  readonly fastModel: string;
  readonly nativeCatalog?: boolean;
} {
  const codexMeta = resolveCodexMetadataPaths();
  const out: DiscoveredCliModel[] = [];
  const seen = new Set<string>();
  const authReady = codexMeta.authReady;

  let configuredModel = '';
  let reviewModel = '';
  let customProvider = false;
  const configPath = codexMeta.configPath;
  if (configPath && existsSync(configPath)) {
    try {
      const toml = readFileSync(configPath, 'utf8');
      const provider = /^\s*model_provider\s*=\s*["']([^"']+)["']/m.exec(
        toml.split(/^\s*\[/m, 1)[0] ?? '',
      )?.[1];
      customProvider = !!provider && provider !== 'openai';
      const mMain = /^\s*model\s*=\s*"([^"]+)"/m.exec(toml);
      if (mMain?.[1]) configuredModel = mMain[1].trim();
      const mRev = /^\s*review_model\s*=\s*"([^"]+)"/m.exec(toml);
      if (mRev?.[1]) reviewModel = mRev[1].trim();
    } catch {
      // Ignore unreadable config.
    }
  }

  const cachePath = codexMeta.modelsCachePath;
  const parsed = cachePath
    ? safeReadJsonFile<{
        models?: Array<{
          slug?: string;
          display_name?: string;
          id?: string;
          context_window?: number;
          visibility?: string;
        }>;
      }>(cachePath)
    : null;
  const arr = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.models)
      ? parsed.models
      : [];

  for (const item of arr) {
    const id =
      typeof item === 'string' ? item : (item?.slug ?? item?.id ?? '').trim();
    if (
      !id ||
      seen.has(id) ||
      id === 'codex-auto-review' ||
      (item?.visibility && item.visibility !== 'list')
    )
      continue;
    seen.add(id);
    const contextK =
      typeof item === 'object' && typeof item?.context_window === 'number'
        ? Math.round(item.context_window / 1000)
        : undefined;
    out.push({
      id,
      label:
        typeof item === 'object' && item?.display_name ? item.display_name : id,
      provider: 'codex',
      source: 'codex-cache',
      contextK,
      reasoning: true,
      reachable: true,
      authReady,
      isUserDefault: id === configuredModel,
    });
  }

  if (live?.length && !customProvider) {
    const cachedById = new Map(out.map(m => [m.id, m]));
    const defaultModel =
      live.find(m => m.id === configuredModel)?.id ??
      live.find(m => m.isDefault)?.id ??
      live[0]?.id ??
      '';
    const fastModel = live.find(m => m.id === reviewModel)?.id ?? defaultModel;
    rememberCodexCatalog(live);
    const models = live.map(m => ({
      ...cachedById.get(m.id),
      id: m.id,
      label: m.label,
      source: 'codex-native',
      provider: 'codex',
      authReady,
      reachable: true,
      isUserDefault: m.id === defaultModel,
      images: m.supportsImages,
      reasoning: m.thinkingLevels?.length !== 0,
      efforts: m.thinkingLevels?.map(e => e.id),
      defaultEffort: m.defaultThinkingLevel,
    }));
    return {models, authReady, defaultModel, fastModel, nativeCatalog: true};
  }
  for (const cfgId of [configuredModel, reviewModel]) {
    if (cfgId && !seen.has(cfgId)) {
      seen.add(cfgId);
      out.unshift({
        id: cfgId,
        label: cfgId,
        provider: 'codex',
        source: 'codex-config',
        reasoning: true,
        reachable: true,
        authReady,
        isUserDefault: cfgId === configuredModel,
      });
    }
  }

  // Put user's configured model first
  out.sort((a, b) => {
    const aDef = a.isUserDefault ? 1 : 0;
    const bDef = b.isUserDefault ? 1 : 0;
    return bDef - aDef;
  });

  const defaultModel = configuredModel;
  const fastModel =
    reviewModel ||
    out.find(m => /mini|flash|luna|terra/i.test(m.id))?.id ||
    defaultModel;
  return {models: out, authReady, defaultModel, fastModel};
}

/**
 * Magpie-style Claude Code model discovery: reads ~/.claude.json
 * (additionalModelOptionsCache & modelAccessCache) and ~/.claude/settings.json
 * (model, availableModels, ANTHROPIC_DEFAULT_*_MODEL env overrides).
 * Never reads or returns credential tokens.
 */
function discoverClaudeModels(): {
  readonly models: DiscoveredCliModel[];
  readonly authReady: boolean;
  readonly defaultModel: string;
  readonly fastModel: string;
} {
  const home = homedir();
  const seen = new Set<string>();
  const out: DiscoveredCliModel[] = [];

  const settings = safeReadJsonFile<{
    model?: string;
    availableModels?: string[];
    env?: Record<string, string>;
  }>(join(home, '.claude', 'settings.json'));

  const hasAuthEnv = Boolean(
    settings?.env?.['ANTHROPIC_AUTH_TOKEN'] ||
    settings?.env?.['ANTHROPIC_API_KEY'] ||
    process.env['ANTHROPIC_API_KEY'],
  );
  const authReady =
    existsSync(join(home, '.claude', '.credentials.json')) || hasAuthEnv;

  const pushClaudeModel = (
    rawId: string | undefined,
    label: string | undefined,
    source: string,
    isUserDefault = false,
  ): void => {
    if (!rawId) return;
    let id = rawId.trim();
    if (!id || id === 'default') return;
    let contextK: number | undefined;
    const bracketMatch = /\[(\d+)m\]$/i.exec(id);
    if (bracketMatch) {
      contextK = Number.parseInt(bracketMatch[1]!, 10) * 1000;
      id = id.slice(0, bracketMatch.index);
    }
    if (seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      label: label?.trim() || id,
      provider: 'anthropic',
      source,
      contextK,
      reasoning: true,
      reachable: true,
      authReady,
      isUserDefault,
    });
  };

  // 1. ~/.claude.json additionalModelOptionsCache & modelAccessCache (Magpie pattern)
  const claudeJson = safeReadJsonFile<{
    additionalModelOptionsCache?: Array<{
      value?: string | null;
      label?: string;
      disabled?: boolean;
    }>;
    modelAccessCache?: Array<{apiName?: string; entitled?: boolean}>;
  }>(join(home, '.claude.json'));

  for (const opt of claudeJson?.additionalModelOptionsCache ?? []) {
    if (!opt?.value || opt.disabled) continue;
    pushClaudeModel(opt.value, opt.label, 'claude-json');
  }
  for (const acc of claudeJson?.modelAccessCache ?? []) {
    if (acc?.apiName && acc.entitled) {
      pushClaudeModel(acc.apiName, acc.apiName, 'claude-json');
    }
  }

  // 2. ~/.claude/settings.json explicit model & env overrides (non-secret keys only)
  const envMap = settings?.env ?? {};
  const envModelKeys = [
    'ANTHROPIC_DEFAULT_SONNET_MODEL',
    'ANTHROPIC_DEFAULT_OPUS_MODEL',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    'ANTHROPIC_SMALL_FAST_MODEL',
  ] as const;
  for (const key of envModelKeys) {
    const val = envMap[key]?.trim();
    if (val) {
      pushClaudeModel(
        val,
        val,
        'claude-settings',
        key === 'ANTHROPIC_DEFAULT_SONNET_MODEL',
      );
    }
  }
  for (const m of settings?.availableModels ?? []) {
    pushClaudeModel(m, m, 'claude-settings');
  }
  if (settings?.model && !seen.has(settings.model)) {
    pushClaudeModel(settings.model, settings.model, 'claude-settings', true);
  }

  const defaultModel =
    out.find(m => m.isUserDefault)?.id || out[0]?.id || settings?.model || '';
  const fastModel =
    envMap['ANTHROPIC_SMALL_FAST_MODEL']?.trim() ||
    envMap['ANTHROPIC_DEFAULT_HAIKU_MODEL']?.trim() ||
    out.find(m => /haiku|fast/i.test(m.id))?.id ||
    defaultModel;

  return {models: out, authReady, defaultModel, fastModel};
}

function discoverOpenCodeModels(): {
  readonly models: DiscoveredCliModel[];
  readonly authReady: boolean;
  readonly defaultModel: string;
  readonly fastModel: string;
} {
  const home = homedir();
  const xdgData = process.env['XDG_DATA_HOME'] || join(home, '.local', 'share');
  const authJson = safeReadJsonFile<Record<string, unknown>>(
    join(xdgData, 'opencode', 'auth.json'),
  );
  const authProviders =
    authJson && typeof authJson === 'object' ? Object.keys(authJson) : [];

  const cfg = safeReadJsonFile<{
    model?: string;
    small_model?: string;
    provider?: Record<string, {models?: Record<string, {name?: string}>}>;
  }>(join(home, '.config', 'opencode', 'opencode.json'));

  const out: DiscoveredCliModel[] = [];
  const seen = new Set<string>();
  const add = (
    id: string,
    label: string,
    provider?: string,
    isDef = false,
  ): void => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      label,
      provider,
      source: 'opencode-config',
      reachable: true,
      authReady: authProviders.length > 0,
      isUserDefault: isDef,
    });
  };

  if (cfg?.model) {
    add(cfg.model, cfg.model, cfg.model.split('/')[0], true);
  }
  if (cfg?.small_model) {
    add(cfg.small_model, cfg.small_model, cfg.small_model.split('/')[0]);
  }
  for (const [provId, prov] of Object.entries(cfg?.provider ?? {})) {
    for (const [modId, mod] of Object.entries(prov?.models ?? {})) {
      add(`${provId}/${modId}`, mod?.name || `${modId} (${provId})`, provId);
    }
  }

  return {
    models: out,
    authReady: authProviders.length > 0,
    defaultModel: cfg?.model || out[0]?.id || '',
    fastModel: cfg?.small_model || cfg?.model || out[0]?.id || '',
  };
}

function discoverGeminiModels(): {
  readonly models: DiscoveredCliModel[];
  readonly authReady: boolean;
  readonly defaultModel: string;
  readonly fastModel: string;
} {
  const home = homedir();
  const settings = safeReadJsonFile<{
    model?: string | {name?: string};
    security?: {auth?: {selectedType?: string}};
    selectedAuthType?: string;
  }>(join(home, '.gemini', 'settings.json'));

  const authReady = Boolean(
    existsSync(join(home, '.gemini', 'oauth_creds.json')) ||
    process.env['GEMINI_API_KEY'] ||
    process.env['GOOGLE_API_KEY'],
  );

  const configuredModel =
    typeof settings?.model === 'string'
      ? settings.model.trim()
      : settings?.model?.name?.trim() || '';

  const models: DiscoveredCliModel[] = configuredModel
    ? [
        {
          id: configuredModel,
          label: configuredModel,
          provider: 'google',
          source: 'gemini-settings',
          reachable: true,
          authReady,
          isUserDefault: true,
        },
      ]
    : [];

  return {
    models,
    authReady,
    defaultModel: configuredModel,
    fastModel: configuredModel,
  };
}

function probeVersionAsync(
  exePath: string,
  nodeEntry: string | null,
  cliId: LocalCliId,
): Promise<string | null> {
  if (cliId === 'agy') {
    return Promise.resolve('official-cli');
  }
  if (
    !nodeEntry &&
    process.platform === 'win32' &&
    /\.(cmd|bat)$/i.test(exePath)
  ) {
    return Promise.resolve(null);
  }
  return new Promise(resolvePromise => {
    const cmd = nodeEntry ? nodeExecutable() : exePath;
    const args = nodeEntry ? [nodeEntry, '--version'] : ['--version'];
    execFile(
      cmd,
      args,
      {
        encoding: 'utf8',
        timeout: 2_500,
        windowsHide: true,
        ...(cliId === 'codex'
          ? {env: {...process.env, CODEX_HOME: resolveIsolatedCodexHome()}}
          : {}),
      },
      (_err, stdout, stderr) => {
        const line = `${stdout ?? ''}\n${stderr ?? ''}`
          .split(/\r?\n/)
          .map(s => s.trim())
          .find(s => /\d+\.\d+/.test(s));
        resolvePromise(line ? line.slice(0, 64) : null);
      },
    );
  });
}

function pickRecommendedFromClis(clis: readonly DiscoveredLocalCli[]): {
  readonly cliId: LocalCliId | null;
  readonly model: string | null;
} {
  // Priority order: Pi (user's own default model e.g. opencode-go/deepseek-v4.1-flash),
  // then Codex, then Agy, then OpenCode, then Claude, then Gemini.
  const order: readonly LocalCliId[] = [
    'pi',
    'codex',
    'agy',
    'opencode',
    'claude',
    'gemini',
  ];
  for (const id of order) {
    const cli = clis.find(
      c => c.id === id && c.available && c.supportsHeadlessPrint,
    );
    if (!cli) continue;
    const liveModel =
      cli.models.find(
        m => m.isUserDefault && m.reachable !== false && m.authReady !== false,
      ) ?? cli.models.find(m => m.reachable !== false && m.authReady !== false);
    if (liveModel) {
      return {cliId: cli.id, model: liveModel.id};
    }
    if (cli.authReady && cli.defaultModel) {
      return {cliId: cli.id, model: cli.defaultModel};
    }
  }
  return {cliId: null, model: null};
}

const retiredPiModels = new Set<string>();
let cachedSnapshot: LocalCliRegistrySnapshot | null = null;
let cachedAtMs = 0;
let cachedHasAsyncProbes = false;
let inFlightAsyncDiscovery: Promise<LocalCliRegistrySnapshot> | null = null;
const CACHE_TTL_MS = 60_000;

function snapshotBinariesExist(snapshot: LocalCliRegistrySnapshot): boolean {
  return snapshot.clis.every(
    cli => !cli.resolvedPath || existsSync(cli.resolvedPath),
  );
}

function buildSnapshotFromProbes(
  piListStdout: string,
  agyModels: readonly DiscoveredCliModel[],
  piLoopbackStatus: ReadonlyMap<string, boolean>,
  versionsByCli?: ReadonlyMap<LocalCliId, string | null>,
  codex?: {
    resolvedPath: string | null;
    directNodeEntry: string | null;
    models?: readonly ProbedModelCapability[];
    issue?: DiscoveredLocalCli['catalogIssue'];
  },
): LocalCliRegistrySnapshot {
  const now = Date.now();
  const piMeta = readPiLocalMetadata(piLoopbackStatus);

  const clis: DiscoveredLocalCli[] = CLI_DEFINITIONS.map(def => {
    const {resolvedPath, directNodeEntry} = resolveCliInstallation(def);

    if (!resolvedPath) {
      return {
        id: def.id,
        label: def.label,
        command: def.command,
        available: false,
        authReady: false,
        resolvedPath: null,
        directNodeEntry: null,
        version: null,
        defaultModel: '',
        fastModel: '',
        models: [],
        supportsInteractivePty: def.supportsInteractivePty,
        supportsHeadlessPrint: def.supportsHeadlessPrint,
        authNote: def.authNote,
      };
    }

    let models: DiscoveredCliModel[] = [];
    let authReady = false;
    let defaultModel = '';
    let fastModel = '';

    let nativeCatalog: boolean | undefined;
    let catalogIssue: DiscoveredLocalCli['catalogIssue'];
    if (def.id === 'pi') {
      const cliModels = piListStdout
        ? parsePiListModelsOutput(
            piListStdout,
            piLoopbackStatus,
            piMeta.defaultRef,
          )
        : [];
      models = mergeAndSortPiModels(cliModels, piMeta).map(model =>
        isRetiredPiModel(model.id) || retiredPiModels.has(model.id)
          ? {...model, reachable: false}
          : model,
      );
      const liveModels = models.filter(
        m => m.reachable !== false && m.authReady !== false,
      );
      authReady = liveModels.length > 0 || piMeta.authProviders.size > 0;
      defaultModel =
        liveModels.find(m => m.isUserDefault)?.id ?? liveModels[0]?.id ?? '';
      fastModel =
        liveModels.find(m => m.isUserDefault)?.id ??
        liveModels.find(m => /flash|mini|fast|haiku/i.test(m.id))?.id ??
        defaultModel;
    } else if (def.id === 'codex') {
      const probe =
        codex?.resolvedPath === resolvedPath &&
        codex.directNodeEntry === directNodeEntry
          ? codex
          : undefined;
      const res = discoverCodexModels(probe?.models);
      catalogIssue = probe?.issue;
      nativeCatalog = res.nativeCatalog;
      models = res.models;
      authReady = res.authReady;
      defaultModel = res.defaultModel;
      fastModel = res.fastModel;
    } else if (def.id === 'agy') {
      models = [...agyModels];
      authReady = models.length > 0;
      defaultModel = models[0]?.id ?? '';
      fastModel =
        models.find(m => /low|flash|fast/i.test(m.id))?.id ?? defaultModel;
    } else if (def.id === 'claude') {
      const res = discoverClaudeModels();
      models = res.models;
      authReady = res.authReady;
      defaultModel = res.defaultModel;
      fastModel = res.fastModel;
    } else if (def.id === 'opencode') {
      const res = discoverOpenCodeModels();
      models = res.models;
      authReady = res.authReady;
      defaultModel = res.defaultModel;
      fastModel = res.fastModel;
    } else if (def.id === 'gemini') {
      const res = discoverGeminiModels();
      models = res.models;
      authReady = res.authReady;
      defaultModel = res.defaultModel;
      fastModel = res.fastModel;
    }

    const version = versionsByCli?.get(def.id) ?? null;

    return {
      id: def.id,
      label: def.label,
      command: def.command,
      available: true,
      authReady,
      resolvedPath,
      directNodeEntry,
      version,
      defaultModel,
      fastModel,
      models,
      nativeCatalog,
      catalogIssue,
      supportsInteractivePty: def.supportsInteractivePty,
      supportsHeadlessPrint: def.supportsHeadlessPrint,
      authNote:
        catalogIssue === 'incompatible'
          ? '本机 Codex 不支持所需的受限执行协议，请更新 CLI。'
          : catalogIssue
            ? '原生模型目录暂时不可读，仅显示本地配置与缓存。'
            : def.authNote,
    };
  });

  const rec = pickRecommendedFromClis(clis);
  return {
    scannedAt: new Date(now).toISOString(),
    clis,
    recommendedCliId: rec.cliId,
    recommendedModel: rec.model,
  };
}

/**
 * Asynchronous Magpie-grade local CLI & model discovery.
 * Probes local proxy loopback ports (magpie, cliproxy, etc.), queries live
 * CLI catalogs (`pi --list-models`, `agy models`), and checks CLI versions in
 * parallel without ever blocking the Node event loop or spawning cmd.exe.
 */
export async function discoverLocalClisAsync(
  forceRefresh = false,
): Promise<LocalCliRegistrySnapshot> {
  if (benchmarkModelLocked()) return discoverLocalClis();
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedSnapshot &&
    cachedHasAsyncProbes &&
    now - cachedAtMs < CACHE_TTL_MS &&
    snapshotBinariesExist(cachedSnapshot)
  ) {
    return cachedSnapshot;
  }

  if (inFlightAsyncDiscovery) {
    return inFlightAsyncDiscovery;
  }

  const run = (async (): Promise<LocalCliRegistrySnapshot> => {
    const skipSubprobes =
      process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] === '1' ||
      Boolean(process.env['NODE_TEST_CONTEXT']);
    const piMeta = readPiLocalMetadata();

    const loopbackStatus = new Map<string, boolean>();
    const lbProbes: Promise<void>[] = [];
    for (const [provId, baseUrl] of piMeta.providerBaseUrls.entries()) {
      const lb = isLoopbackUrl(baseUrl);
      if (lb.isLoopback && lb.host && lb.port) {
        lbProbes.push(
          probeLoopbackPortAsync(lb.host, lb.port).then(ok => {
            loopbackStatus.set(provId, ok);
          }),
        );
      }
    }

    const resolvedEntries = CLI_DEFINITIONS.map(def => ({
      def,
      ...resolveCliInstallation(def),
    }));

    const piEntry = resolvedEntries.find(e => e.def.id === 'pi');
    const agyEntry = resolvedEntries.find(e => e.def.id === 'agy');
    const codexEntry = resolvedEntries.find(e => e.def.id === 'codex');

    const versionsByCli = new Map<LocalCliId, string | null>();
    const versionProbes = skipSubprobes
      ? []
      : resolvedEntries
          .filter(e => Boolean(e.resolvedPath))
          .map(e =>
            probeVersionAsync(
              e.resolvedPath!,
              e.directNodeEntry,
              e.def.id,
            ).then(ver => {
              versionsByCli.set(e.def.id, ver);
            }),
          );

    const [piOut, agyList, codex] = await Promise.all([
      !skipSubprobes && piEntry?.resolvedPath
        ? runPiListModelsAsync(piEntry.resolvedPath, piEntry.directNodeEntry)
        : Promise.resolve(''),
      !skipSubprobes && agyEntry?.resolvedPath
        ? discoverAgyModelsAsync(agyEntry.resolvedPath)
        : Promise.resolve([] as DiscoveredCliModel[]),
      !skipSubprobes &&
      codexEntry?.resolvedPath &&
      (codexEntry.directNodeEntry ||
        !/\.(?:bat|cmd)$/i.test(codexEntry.resolvedPath))
        ? CodexAppServerSession.listModels({
            executable: codexEntry.directNodeEntry
              ? nodeExecutable()
              : codexEntry.resolvedPath,
            prefix: codexEntry.directNodeEntry
              ? [codexEntry.directNodeEntry]
              : [],
          })
            .then(models => ({...codexEntry, models}))
            .catch((error: unknown) => ({
              ...codexEntry,
              issue:
                error instanceof PersistentCliUnsupportedError ||
                (error instanceof Error &&
                  /unknown feature flag/i.test(error.message))
                  ? ('incompatible' as const)
                  : ('unavailable' as const),
            }))
        : undefined,
      ...lbProbes,
      ...versionProbes,
    ]);

    cachedSnapshot = buildSnapshotFromProbes(
      piOut,
      agyList,
      loopbackStatus,
      versionsByCli,
      codex,
    );
    cachedAtMs = Date.now();
    cachedHasAsyncProbes = !skipSubprobes;
    return cachedSnapshot;
  })();

  inFlightAsyncDiscovery = run;
  try {
    return await run;
  } finally {
    if (inFlightAsyncDiscovery === run) {
      inFlightAsyncDiscovery = null;
    }
  }
}

/**
 * Instant synchronous local CLI discovery (< 5 ms).
 * Reads only local config/cache metadata from disk (zero child process spawns,
 * zero cmd.exe flashes) and schedules a non-blocking background refresh via
 * `discoverLocalClisAsync()` to hydrate live CLI catalogs & versions.
 */
export function discoverLocalClis(
  forceRefresh = false,
): LocalCliRegistrySnapshot {
  if (benchmarkModelLocked()) {
    const def = CLI_DEFINITIONS.find(candidate => candidate.id === 'pi')!;
    const resolvedPath = resolveOnPath(def.command, def.extraWindowsPaths());
    const directNodeEntry =
      process.platform === 'win32'
        ? resolveDirectNodeEntry(def, resolvedPath)
        : null;
    const available = Boolean(
      resolvedPath &&
      (!/\.(?:cmd|bat)$/i.test(resolvedPath) || directNodeEntry),
    );
    return {
      scannedAt: new Date().toISOString(),
      recommendedCliId: available ? 'pi' : null,
      recommendedModel: available ? BENCHMARK_PI_MODEL : null,
      clis: [
        {
          id: 'pi',
          label: def.label,
          command: def.command,
          available,
          authReady: false,
          resolvedPath,
          directNodeEntry,
          version: null,
          defaultModel: BENCHMARK_PI_MODEL,
          fastModel: BENCHMARK_PI_MODEL,
          supportsInteractivePty: false,
          supportsHeadlessPrint: true,
          models: [
            {
              id: BENCHMARK_PI_MODEL,
              label: BENCHMARK_PI_MODEL,
              provider: 'opencode-go',
            },
          ],
          authNote: '基准模型锁通过实际 Pi 回复核验模型身份。',
        },
      ],
    };
  }
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedSnapshot &&
    now - cachedAtMs < CACHE_TTL_MS &&
    snapshotBinariesExist(cachedSnapshot)
  ) {
    return cachedSnapshot;
  }

  const skipSubprobes =
    process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] === '1' ||
    Boolean(process.env['NODE_TEST_CONTEXT']);
  const piMeta = readPiLocalMetadata();
  const loopbackStatus = new Map<string, boolean>();
  for (const [provId, baseUrl] of piMeta.providerBaseUrls.entries()) {
    const lb = isLoopbackUrl(baseUrl);
    if (lb.isLoopback && lb.host && lb.port) {
      loopbackStatus.set(provId, getCachedLoopbackReachable(lb.host, lb.port));
    }
  }

  // Pure filesystem metadata scan: 0ms blocking, immediately yields real models
  // (e.g. pi opencode-go/deepseek-v4.1-flash, codex, claude, opencode, gemini).
  cachedSnapshot = buildSnapshotFromProbes('', [], loopbackStatus);
  cachedAtMs = now;
  cachedHasAsyncProbes = false;

  if (!skipSubprobes && !inFlightAsyncDiscovery) {
    // Hydrate live CLI catalogs (`pi --list-models`, `agy models`, versions,
    // loopback port probes) in the background without stalling startup.
    queueMicrotask(() => {
      void discoverLocalClisAsync(true).catch(() => undefined);
    });
  }

  return cachedSnapshot;
}

export function getDiscoveredCli(
  cliId: LocalCliId,
): DiscoveredLocalCli | undefined {
  return discoverLocalClis().clis.find(c => c.id === cliId);
}

export function pickBestCallableCliModel(): {
  readonly cliId: LocalCliId;
  readonly model: string;
} | null {
  const snap = discoverLocalClis();
  if (snap.recommendedCliId && snap.recommendedModel) {
    return {cliId: snap.recommendedCliId, model: snap.recommendedModel};
  }
  return null;
}

function splitProviderAndModel(model: string): {
  readonly provider: string | null;
  readonly modelId: string;
} {
  const trimmed = model.trim();
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx > 0 && !trimmed.startsWith('auto/')) {
    return {
      provider: trimmed.slice(0, slashIdx),
      modelId: trimmed.slice(slashIdx + 1),
    };
  }
  return {provider: null, modelId: trimmed};
}

/**
 * Strips raw DSML tool-call tags if a model leaks them into plain text output.
 */
function sanitizeAssistantText(raw: string): string {
  return raw.replace(/<[｜|]DSML[｜|][\s\S]*$/g, '').trim();
}

export function piAssistantOutcome(message: Record<string, unknown>) {
  const parts: string[] = [];
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (block?.type === 'text' && typeof block.text === 'string')
        parts.push(block.text);
    }
  }
  const text = sanitizeAssistantText(parts.join('\n'));
  const reason = message.stopReason;
  const error =
    typeof message.errorMessage === 'string' ? message.errorMessage.trim() : '';
  const failure =
    error || reason === 'error' || reason === 'aborted'
      ? error.replace(/[\r\n]+/g, ' ').slice(0, 600) || String(reason)
      : undefined;
  return {text, failure, completed: !failure && reason === 'stop' && !!text};
}

/**
 * Parses `pi --mode json` JSONL event stream into clean assistant text,
 * optional thinking trace, and structured tool execution traces.
 */
export function parsePiJsonlOutput(stdout: string): {
  readonly attestedModel?: string;
  readonly usage: PiTokenUsage | null;
  readonly text: string;
  readonly failure?: string;
  readonly thinking: string;
  readonly toolTraces: readonly CliToolTraceItem[];
} {
  const messageUsage: PiTokenUsage[] = [];
  const reported = new Set<string>();
  const turnUsage: PiTokenUsage[] = [];
  const measured = (v: unknown) =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
  let streamedText = '';
  let streamedThinking = '';
  let lastFinalAssistantText = '';
  let failure: string | undefined;
  const traces: CliToolTraceItem[] = [];
  const shellCalls = new ShellToolCalls();
  const fileReceipts = new FileToolReceipts();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    let evt: Record<string, unknown>;
    try {
      evt = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    shellCalls.observe(evt);
    const evtType = typeof evt['type'] === 'string' ? evt['type'] : '';

    if (evtType === 'message_update') {
      const ame = evt['assistantMessageEvent'] as
        Record<string, unknown> | undefined;
      if (!ame) continue;
      const ameType = typeof ame['type'] === 'string' ? ame['type'] : '';
      if (ameType === 'text_delta' && typeof ame['delta'] === 'string') {
        streamedText += ame['delta'];
      } else if (
        ameType === 'thinking_delta' &&
        typeof ame['delta'] === 'string'
      ) {
        streamedThinking += ame['delta'];
      }
    } else if (evtType === 'message_end' || evtType === 'turn_end') {
      const msg = evt['message'] as Record<string, unknown> | undefined;
      if (msg?.role === 'assistant') {
        const outcome = piAssistantOutcome(msg);
        if (outcome.failure || outcome.completed) failure = outcome.failure;
        if (outcome.text) lastFinalAssistantText = outcome.text;
        if (!Array.isArray(msg.content)) continue;
        if (typeof msg.model === 'string' && msg.model) {
          reported.add(
            typeof msg.provider === 'string' && msg.provider
              ? msg.provider + '/' + msg.model
              : msg.model,
          );
        }
        const raw = msg.usage;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const u = raw as Record<string, unknown>;
          const input = measured(u.input),
            output = measured(u.output),
            cacheRead = measured(u.cacheRead),
            cacheWrite = measured(u.cacheWrite);
          const totalTokens =
            measured(u.totalTokens) ??
            (input !== null &&
            output !== null &&
            cacheRead !== null &&
            cacheWrite !== null
              ? input + output + cacheRead + cacheWrite
              : null);
          const model =
            evt.model && typeof evt.model === 'object'
              ? (evt.model as Record<string, unknown>)
              : null;
          const window =
            measured(msg.contextWindow) ?? measured(model?.contextWindow);
          if (
            [input, output, cacheRead, cacheWrite, totalTokens].some(
              n => n !== null,
            )
          )
            (evtType === 'message_end' ? messageUsage : turnUsage).push({
              input,
              output,
              cacheRead,
              cacheWrite,
              totalTokens,
              lastContextTokens: totalTokens,
              contextWindow: window && window > 0 ? window : null,
            });
        }
        if (!streamedThinking) {
          streamedThinking = msg.content
            .filter(
              block =>
                block?.type === 'thinking' &&
                typeof block.thinking === 'string',
            )
            .map(block => block.thinking)
            .join('\n');
        }
      }
    } else if (
      evtType === 'tool_execution_start' &&
      typeof evt.toolCallId === 'string' &&
      typeof evt.toolName === 'string'
    ) {
      const raw =
        evt.args && typeof evt.args === 'object'
          ? (evt.args as Record<string, unknown>)
          : {};
      const canonical: Record<string, string> = {
        read: 'Read',
        write: 'Write',
        edit: 'Edit',
        bash: 'Bash',
        powershell: 'PowerShell',
      };
      const name = canonical[evt.toolName] ?? evt.toolName;
      const input = ['Read', 'Edit', 'Write'].includes(name)
        ? {
            ...raw,
            file_path: raw.file_path ?? raw.path,
            old_string: raw.old_string ?? raw.oldText,
            new_string: raw.new_string ?? raw.newText,
          }
        : raw;
      fileReceipts.observe({
        type: 'assistant',
        message: {
          content: [{type: 'tool_use', name, id: evt.toolCallId, input}],
        },
      });
    } else if (evtType === 'tool_execution_end') {
      const toolName =
        typeof evt['toolName'] === 'string' ? evt['toolName'] : 'tool';
      const isError = Boolean(evt['isError']);
      let summary = '';
      const result = evt['result'] as Record<string, unknown> | undefined;
      const content =
        result && Array.isArray(result.content) ? result.content : [];
      if (content.length)
        summary = content
          .flatMap(block =>
            block?.type === 'text' && typeof block.text === 'string'
              ? [block.text]
              : [],
          )
          .join('\n')
          .slice(0, 120000);
      const callId =
        typeof evt.toolCallId === 'string' ? evt.toolCallId : undefined;
      fileReceipts.observe({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: callId,
              is_error: isError,
              content,
            },
          ],
        },
      });
      const file = callId ? fileReceipts.traces.get(callId) : undefined;
      traces.push({
        ...file,
        callId,
        toolName,
        shell: shellCalls.calls.get(String(evt.toolCallId))?.shell,
        summary: summary || (isError ? 'tool error' : 'completed'),
        ok: !isError,
      });
    }
  }

  // Pi can report the same assistant message at message_end and turn_end.
  const usageRows = messageUsage.length ? messageUsage : turnUsage;
  const latest = usageRows.at(-1);
  const sum = (
    key: 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'totalTokens',
  ) =>
    usageRows.every(row => row[key] !== null)
      ? usageRows.reduce((n, row) => n + row[key]!, 0)
      : null;
  const usage: PiTokenUsage | null = latest
    ? {
        input: sum('input'),
        output: sum('output'),
        cacheRead: sum('cacheRead'),
        cacheWrite: sum('cacheWrite'),
        totalTokens: sum('totalTokens'),
        lastContextTokens: latest.lastContextTokens,
        contextWindow: latest.contextWindow,
      }
    : null;
  const finalRaw = lastFinalAssistantText || streamedText;
  return {
    usage,
    text: sanitizeAssistantText(finalRaw),
    ...(reported.size === 1 && !failure
      ? {attestedModel: [...reported][0]}
      : {}),
    ...(failure ? {failure} : {}),
    thinking: streamedThinking.trim(),
    toolTraces: traces,
  };
}

/**
 * Builds the exact official command + arguments to launch an interactive CLI
 * inside a real ConPTY / PTY terminal tab.
 */
export function buildInteractivePtySpec(
  cliId: LocalCliId | 'shell',
  opts?: {readonly model?: string; readonly initialPrompt?: string},
): InteractivePtyCommandSpec {
  if (benchmarkModelLocked()) blockBenchmarkModelRoute('interactive-terminal');
  const isWin = process.platform === 'win32';
  if (cliId === 'shell') {
    const shell = isWin
      ? 'powershell.exe'
      : process.env['SHELL'] || '/bin/bash';
    return {
      file: shell,
      args: isWin ? ['-NoLogo'] : [],
      displayCommand: isWin ? 'powershell' : shell,
    };
  }

  const cli = getDiscoveredCli(cliId);
  const model =
    opts?.model?.trim() || cli?.defaultModel || cli?.fastModel || '';
  const prompt = opts?.initialPrompt?.trim() || '';

  if (cliId === 'agy') {
    const file = cli?.resolvedPath || 'agy';
    const args: string[] = [];
    if (model) args.push('--model', model);
    if (prompt) args.push('-i', prompt);
    return {
      file,
      args,
      displayCommand: `agy ${args.join(' ')}`.trim(),
    };
  }

  if (cliId === 'codex') {
    const useNode = Boolean(cli?.directNodeEntry);
    const file = useNode ? nodeExecutable() : cli?.resolvedPath || 'codex';
    const args: string[] = useNode ? [cli!.directNodeEntry!] : [];
    if (model) args.push('-m', model);
    args.push('-c', 'model_reasoning_effort="low"');
    if (prompt) args.push(prompt);
    return {
      file,
      args,
      displayCommand: `codex ${model ? `-m ${model}` : ''}`.trim(),
      env: {CODEX_HOME: prepareIsolatedCodexHome().isolatedHome},
    };
  }

  if (cliId === 'pi') {
    const useNode = Boolean(cli?.directNodeEntry);
    const file = useNode ? nodeExecutable() : cli?.resolvedPath || 'pi';
    const args: string[] = useNode ? [cli!.directNodeEntry!] : [];
    args.push('--no-extensions');
    if (model) {
      const {provider, modelId} = splitProviderAndModel(model);
      if (provider) {
        args.push('--provider', provider, '--model', modelId);
      } else {
        args.push('--model', modelId);
      }
    }
    if (prompt) args.push(prompt);
    return {
      file,
      args,
      displayCommand: `pi ${model ? `--model ${model}` : ''}`.trim(),
    };
  }

  if (cliId === 'claude') {
    const useNode = Boolean(cli?.directNodeEntry);
    const file = useNode ? nodeExecutable() : cli?.resolvedPath || 'claude';
    const args: string[] = useNode ? [cli!.directNodeEntry!] : [];
    if (model) args.push('--model', model);
    if (prompt) args.push(prompt);
    return {
      file,
      args,
      displayCommand: `claude ${model ? `--model ${model}` : ''}`.trim(),
    };
  }

  if (cliId === 'opencode') {
    const file = cli?.resolvedPath || 'opencode';
    const args: string[] = [];
    if (model) args.push('--model', model);
    if (prompt) args.push(prompt);
    return {
      file,
      args,
      displayCommand: `opencode ${model ? `--model ${model}` : ''}`.trim(),
    };
  }

  if (cliId === 'gemini') {
    const useNode = Boolean(cli?.directNodeEntry);
    const file = useNode ? nodeExecutable() : cli?.resolvedPath || 'gemini';
    const args: string[] = useNode ? [cli!.directNodeEntry!] : [];
    if (model) args.push('--model', model);
    if (prompt) args.push('-i', prompt);
    return {
      file,
      args,
      displayCommand: `gemini ${model ? `--model ${model}` : ''}`.trim(),
    };
  }

  return {
    file: cli?.resolvedPath || cliId,
    args: prompt ? [prompt] : [],
    displayCommand: cliId,
  };
}

const DEFAULT_CLI_MAX_RETRIES = 3;

function isOfflineCliRetryDisabled(): boolean {
  return (
    process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] === '1' ||
    (Boolean(process.env['NODE_TEST_CONTEXT']) && !benchmarkModelLocked())
  );
}

function classifyLocalCliResultFailure(result: LocalCliInvokeResult) {
  if (result.aborted) {
    return classifyModelFailure({
      error: new DOMException('Aborted', 'AbortError'),
      providerName: result.cliId,
      modelId: result.model,
    });
  }
  const detail = result.stderr.trim();
  if (
    detail.startsWith('Local CLI "') ||
    detail.includes('尚未提供禁止原生工具的传输') ||
    isModelDeprecatedError(detail)
  ) {
    return classifyModelFailure({
      statusCode: isModelDeprecatedError(detail) ? 410 : undefined,
      rawBody: detail,
      providerName: result.cliId,
      modelId: result.model,
    });
  }
  return classifyModelFailure({
    rawBody:
      detail ||
      (result.timedOut
        ? 'Request timed out'
        : result.exitCode === 0
          ? 'Empty response'
          : `CLI exited with code ${result.exitCode ?? 'unknown'}`),
    error: result.timedOut
      ? new DOMException('Request timed out', 'TimeoutError')
      : undefined,
    providerName: result.cliId,
    modelId: result.model,
  });
}

async function invokeLocalCliWithRetry(
  req: LocalCliInvokeRequest,
  captureOutput?: (stdout: string) => void,
): Promise<LocalCliInvokeResult> {
  if (req.signal?.aborted) {
    return {
      ok: false,
      cliId: req.cliId,
      model: req.model?.trim() ?? '',
      text: '',
      stderr: 'Aborted',
      durationMs: 0,
      exitCode: null,
      timedOut: false,
      aborted: true,
    };
  }
  const maxRetries =
    req.maxRetries ??
    (isOfflineCliRetryDisabled() || req.claudeTerminal
      ? 0
      : DEFAULT_CLI_MAX_RETRIES);

  let lastResult: LocalCliInvokeResult = {
    ok: false,
    cliId: req.cliId,
    model: req.model?.trim() ?? '',
    text: '',
    stderr: '',
    durationMs: 0,
    exitCode: null,
    timedOut: false,
  };

  try {
    return await retryWithBackoff(
      async () => {
        let attemptStdout = '';
        lastResult = await nativeAttempt(req.cliId, req.model, () =>
          invokeLocalCliUnchecked(req, output => {
            attemptStdout = output;
          }),
        );
        if (lastResult.ok || req.signal?.aborted || lastResult.aborted) {
          captureOutput?.(attemptStdout);
          return lastResult;
        }
        const notice = classifyLocalCliResultFailure(lastResult);
        if (!notice.retryable || maxRetries <= 0) {
          captureOutput?.(attemptStdout);
          return lastResult;
        }
        throw new ModelGatewayCallError(notice);
      },
      {
        maxRetries,
        signal: req.signal,
        onRetry: req.onRetry,
        computeDelayMs: (_attempt, err) =>
          err instanceof ModelGatewayCallError
            ? parseRetryAfterMs(undefined, err.notice.details)
            : undefined,
      },
    );
  } catch (error) {
    if (req.signal?.aborted) {
      return {
        ...lastResult,
        ok: false,
        aborted: true,
        timedOut: false,
        stderr: lastResult.stderr || 'Aborted',
      };
    }
    if (error instanceof ModelGatewayCallError) {
      return lastResult;
    }
    throw error;
  }
}

/**
 * Executes a single non-interactive turn through the user's installed official CLI.
 * For `pi`, uses `--mode json` with full JSONL parsing and optional real agent
 * tools (`read,bash,edit,write`) inside `req.cwd`.
 */
export async function invokeLocalCli(
  req: LocalCliInvokeRequest,
): Promise<LocalCliInvokeResult> {
  const benchmark = assertBenchmarkLocalModel(req.cliId, req.model);
  if (!benchmark && !req.requirePinnedPi) {
    return invokeLocalCliWithRetry(req);
  }
  if (req.cliId !== 'pi' || req.model !== BENCHMARK_PI_MODEL)
    throw new Error('Pinned Pi provider and model required.');
  let stdout = '';
  const start = Date.now();
  const result = await invokeLocalCliWithRetry(
    {...req, enableTools: false},
    output => {
      stdout = output;
    },
  ).catch(() => ({
    ok: false,
    cliId: req.cliId,
    model: req.model!,
    text: '',
    stderr: '',
    durationMs: Date.now() - start,
    exitCode: null,
    timedOut: false,
  }));
  const outcome = recordBenchmarkPiResult(stdout, result, benchmark);
  return outcome === 'ok'
    ? {...result, attestedModel: BENCHMARK_PI_MODEL, stderr: ''}
    : {
        ...result,
        ok: false,
        text: '',
        thinking: undefined,
        toolTraces: undefined,
        stderr: `基准 Pi 调用失败（${outcome}）。`,
      };
}

async function invokeLocalCliUnchecked(
  req: LocalCliInvokeRequest,
  captureOutput?: (stdout: string) => void,
): Promise<LocalCliInvokeResult> {
  const t0 = Date.now();
  const cli = getDiscoveredCli(req.cliId);
  const requestedModel = req.model?.trim();
  const model =
    !requestedModel || /^default$/i.test(requestedModel)
      ? req.cliId === 'codex'
        ? ''
        : cli?.defaultModel || cli?.fastModel || ''
      : requestedModel;
  if (!cli || !cli.available || !cli.resolvedPath) {
    return {
      ok: false,
      cliId: req.cliId,
      model,
      text: '',
      stderr: `Local CLI "${req.cliId}" not found on PATH`,
      durationMs: Date.now() - t0,
      exitCode: null,
      timedOut: false,
    };
  }

  if (
    req.strictToolFree &&
    (!supportsChiefToolCalling(req.cliId) ||
      (process.platform === 'win32' &&
        !cli.directNodeEntry &&
        /\.(cmd|bat)$/i.test(cli.resolvedPath)))
  )
    return {
      ok: false,
      cliId: req.cliId,
      model,
      text: '',
      stderr: `该版本的 ${req.cliId} 适配器尚未提供禁止原生工具的传输。`,
      durationMs: 0,
      exitCode: null,
      timedOut: false,
    };
  if (req.cliId === 'codex') {
    const request =
      !req.scopedWorktree && !req.strictToolFree && runtimeCliBridgeEnv
        ? {...req, extraEnv: {...runtimeCliBridgeEnv, ...req.extraEnv}}
        : req;
    return invokeCodexAppServer(
      cli.directNodeEntry ? nodeExecutable() : cli.resolvedPath,
      cli.directNodeEntry ? [cli.directNodeEntry] : [],
      request,
      model,
    );
  }
  if (req.claudeTerminal) {
    if (req.cliId !== 'claude' || req.strictToolFree)
      throw new Error(
        'Claude terminal requires a tool-enabled native Claude session.',
      );
    const launch = buildInteractivePtySpec('claude', {model});
    const bridge = runtimeCliBridgeEnv ?? {};
    return runClaudeTerminal(launch, req, model, {
      ...process.env,
      ...bridge,
      ...req.extraEnv,
    });
  }
  if (req.signal?.aborted) {
    return {
      ok: false,
      cliId: req.cliId,
      model,
      text: '',
      stderr: 'Aborted',
      durationMs: 0,
      exitCode: null,
      timedOut: false,
      aborted: true,
    };
  }
  const imageArgs = buildCliImageArgs(req.cliId, req.inputImages ?? []);
  const hostBridgeArgs = buildCliHostBridgeArgs(req.cliId, req.hostBridge);
  const effectiveUserPrompt = imageArgs.promptPrefix
    ? `${imageArgs.promptPrefix}\n\n${req.userPrompt.trim()}`
    : req.userPrompt.trim();
  recordNativeInput(req.systemPrompt, effectiveUserPrompt);
  const combinedPrompt = req.systemPrompt?.trim()
    ? `${req.systemPrompt.trim()}\n\n${effectiveUserPrompt}`
    : effectiveUserPrompt;
  const idleTimeoutMs =
    req.idleTimeoutMs ?? req.timeoutMs ?? (req.enableTools ? 150_000 : 120_000);
  const hardCeilingMs =
    req.hardCeilingMs ??
    Math.max(
      idleTimeoutMs * 3,
      req.timeoutMs !== undefined && req.timeoutMs < 10_000
        ? idleTimeoutMs * 4
        : req.enableTools
          ? 1_200_000
          : 600_000,
    );
  let cwd = req.cwd || process.cwd();

  let exe = cli.directNodeEntry ? nodeExecutable() : cli.resolvedPath;
  let args: string[] = [];
  let stdinText: string | null = null;
  let tempDir: string | null = null;
  const outputFile: string | null = null;
  const streamClaudePlan =
    req.cliId === 'claude' &&
    Boolean(
      req.onPlan ||
      req.onShellCalls ||
      req.onWebFetch ||
      req.enableTools ||
      req.onNativePrompt ||
      req.onNativeImage,
    ) &&
    !req.strictToolFree;
  const claudeHost = streamClaudePlan && req.enableTools && req.onNativePrompt;

  const normalizedLaunch = resolveNormalizedModelLaunch(
    req.cliId,
    model,
    req.thinkingLevel,
  );
  const effectiveThinking = normalizedLaunch.thinkingLevel;

  if (req.cliId === 'pi') {
    args = cli.directNodeEntry ? [cli.directNodeEntry] : [];
    const usePersistentSession = Boolean(
      req.sessionFile && !req.strictToolFree,
    );
    const isolatePiExtensions = Boolean(
      req.isolateExtensions ||
      !req.inheritExternalMcp ||
      req.strictToolFree ||
      benchmarkModelLocked(),
    );
    if (isolatePiExtensions) {
      args.push('--no-extensions');
    }
    if (usePersistentSession && req.sessionFile) {
      mkdirSync(dirname(req.sessionFile), {recursive: true});
      args.push('--session', req.sessionFile, '--mode', 'json');
    } else {
      args.push('--no-session', '--mode', 'json');
    }
    if (req.enableTools) {
      if (req.toolsOverride?.trim()) {
        args.push('--tools', req.toolsOverride.trim());
      } else if (hostBridgeArgs.length === 0) {
        args.push('--tools', 'read,bash,edit,write');
      }
      if (effectiveThinking) args.push('--thinking', effectiveThinking);
    } else {
      args.push('--no-context-files', '--no-tools');
      if (effectiveThinking) args.push('--thinking', effectiveThinking);
    }
    if (model) {
      const {provider, modelId} = splitProviderAndModel(model);
      if (provider) {
        args.push('--provider', provider, '--model', modelId);
      } else {
        args.push('--model', modelId);
      }
    }
    if (req.systemPrompt?.trim()) {
      tempDir = mkdtempSync(join(tmpdir(), 'forge-pi-'));
      const instructions = join(tempDir, 'instructions.md');
      try {
        writeFileSync(instructions, req.systemPrompt.trim(), {mode: 0o600});
      } catch (error) {
        rmSync(tempDir, {recursive: true, force: true});
        throw error;
      }
      args.push(
        benchmarkModelLocked() || (!req.enableTools && req.strictToolFree)
          ? '--system-prompt'
          : '--append-system-prompt',
        instructions,
      );
    }
    // Keep --no-extensions so only the explicit -e host bridge loads without user global extension noise.
    if (hostBridgeArgs.length > 0) {
      args.push(...hostBridgeArgs);
    } else if (req.enableTools && !req.strictToolFree) {
      const requestedTools = req.toolsOverride
        ?.split(',')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean);
      const allowsShell =
        !requestedTools ||
        requestedTools.includes('bash') ||
        requestedTools.includes('powershell');
      if (allowsShell) {
        args.push(
          '-e',
          ensurePiShellDescriptionExtension({
            directNodeEntry: cli.directNodeEntry,
          }),
        );
      }
    }
    if (imageArgs.extraArgs.length > 0) {
      args.push(...imageArgs.extraArgs);
    }
    args.push('-p');
    stdinText = effectiveUserPrompt;
  } else if (req.cliId === 'agy') {
    exe = cli.resolvedPath;
    args = [];
    if (model) args.push('--model', model);
    if (
      req.thinkingLevel &&
      req.thinkingLevel !== 'off' &&
      req.thinkingLevel !== 'minimal'
    ) {
      args.push('--effort', req.thinkingLevel);
    }
    if (req.strictToolFree) {
      tempDir = mkdtempSync(join(tmpdir(), 'forge-agy-'));
      cwd = tempDir;
      args.push(
        '--mode',
        'plan',
        '--sandbox',
        '--settings',
        JSON.stringify({
          permissions: {deny: ['command(*)', 'write(*)', 'edit(*)']},
        }),
        '--output-format',
        'text',
        '-p',
        combinedPrompt,
      );
    } else {
      if (req.enableTools) {
        args.push(
          ...cliPermissionLaunchArgs(
            'agy',
            req.permissionMode ?? DEFAULT_CLI_PERMISSION_MODE,
          ),
          '--add-dir',
          cwd,
          '--disable-slash-commands',
          '--output-format',
          'stream-json',
          '-p',
          combinedPrompt,
        );
      } else {
        args.push(
          '--disable-slash-commands',
          '--output-format',
          'text',
          '-p',
          combinedPrompt,
        );
      }
    }
  } else if (req.cliId === 'opencode') {
    args = ['run'];
    if (model) args.push('--model', model);
    args.push(combinedPrompt);
  } else if (req.cliId === 'gemini') {
    args = cli.directNodeEntry ? [cli.directNodeEntry] : [];
    if (model) args.push('--model', model);
    if (req.strictToolFree) {
      tempDir = mkdtempSync(join(tmpdir(), 'forge-gemini-'));
      cwd = tempDir;
      if (req.requireProviderEvidence) args.push('--output-format', 'json');
      const policy = join(tempDir, 'chief-policy.toml');
      writeFileSync(
        policy,
        '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n',
        {mode: 0o600},
      );
      args.push(
        '--admin-policy',
        policy,
        '--extensions',
        'none',
        '--prompt',
        'Respond to the instructions on standard input.',
      );
      stdinText = combinedPrompt;
    } else args.push('-p', combinedPrompt);
  } else if (req.cliId === 'claude') {
    args = cli.directNodeEntry ? [cli.directNodeEntry] : [];
    if (model) args.push('--model', model);
    if (
      req.thinkingLevel &&
      req.thinkingLevel !== 'off' &&
      req.thinkingLevel !== 'minimal'
    ) {
      args.push('--effort', req.thinkingLevel);
    }
    if (streamClaudePlan)
      args.push('--output-format', 'stream-json', '--verbose');
    if (req.strictToolFree) {
      tempDir = mkdtempSync(join(tmpdir(), 'forge-claude-'));
      cwd = tempDir;
      if (req.requireProviderEvidence) args.push('--output-format', 'json');
      args.push(
        '--bare',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--tools',
        '',
        '--print',
      );
      stdinText = combinedPrompt;
    } else if (claudeHost) {
      args.push(
        '--print',
        '--input-format',
        'stream-json',
        ...cliPermissionLaunchArgs(
          'claude',
          req.permissionMode ?? DEFAULT_CLI_PERMISSION_MODE,
        ),
        ...cliMcpIsolationArgs('claude', Boolean(req.inheritExternalMcp)),
      );
      if (req.resumeSessionId) args.push('--resume', req.resumeSessionId);
      if (req.toolsOverride !== undefined)
        args.push('--tools', req.toolsOverride);
      if (hostBridgeArgs.length > 0) args.push(...hostBridgeArgs);
    } else {
      args.push(
        ...cliPermissionLaunchArgs(
          'claude',
          req.permissionMode ?? DEFAULT_CLI_PERMISSION_MODE,
        ),
        ...cliMcpIsolationArgs('claude', Boolean(req.inheritExternalMcp)),
      );
      if (req.resumeSessionId) args.push('--resume', req.resumeSessionId);
      if (hostBridgeArgs.length > 0) args.push(...hostBridgeArgs);
      args.push('-p', combinedPrompt);
    }
  } else {
    args = [combinedPrompt];
  }

  const mergedEnv: NodeJS.ProcessEnv =
    req.enableTools && runtimeCliBridgeEnv
      ? {...process.env, ...runtimeCliBridgeEnv, ...(req.extraEnv ?? {})}
      : req.extraEnv
        ? {...process.env, ...req.extraEnv}
        : process.env;

  return await new Promise<LocalCliInvokeResult>(resolvePromise => {
    const child = spawn(exe, args, {
      cwd,
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
      shell:
        !cli.directNodeEntry &&
        process.platform === 'win32' &&
        (exe.endsWith('.cmd') || exe.endsWith('.bat')),
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let claudeResult = '';
    let claudeResultFailed = false;
    let hasNativeImage = false;
    let partial = '';
    let observedProviderSessionId: string | undefined = req.resumeSessionId;
    const shellCalls = new ShellToolCalls(req.onShellCalls);
    const fileReceipts = new FileToolReceipts(cwd);
    const webFetchReceipts = new WebFetchReceipts(req.onWebFetch);
    const claudeToolOrder = new Set<string>();
    const commentary = new ProviderCommentary(req.onCommentary);
    const claudePlan = new ClaudePlanStream();
    let reapPromise: Promise<boolean> | null = null;

    const terminateChild = (
      reason: 'idle_timeout' | 'hard_timeout' | 'aborted',
    ): void => {
      if (!reapPromise) {
        reapPromise = reapProcessTree(child).catch(() => false);
      }
      if (reason === 'aborted') {
        finish(null, false, true, 'Aborted');
        return;
      }
      const note =
        reason === 'idle_timeout'
          ? `CLI stream idle timeout after ${idleTimeoutMs}ms`
          : `CLI hard ceiling exceeded after ${hardCeilingMs}ms`;
      finish(null, true, false, note);
    };

    const watchdog = createStreamIdleWatchdog({
      idleTimeoutMs,
      hardCeilingMs,
      signal: req.signal,
      onTimeout: reason => terminateChild(reason),
      onAbort: () => terminateChild('aborted'),
    });

    const nativePrompts = claudeHost
      ? new ClaudeNativePrompts(
          line => {
            if (settled || child.stdin.destroyed || child.stdin.writableEnded)
              return false;
            child.stdin.write(line);
            return true;
          },
          claudeHost,
          waiting => {
            if (waiting) watchdog.pause();
            else if (!settled) watchdog.resume();
          },
        )
      : undefined;
    const observeLine = (line: string) => {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (!event || typeof event !== 'object') return;
      if (event.type === 'session' && typeof event.id === 'string') {
        observedProviderSessionId = event.id;
      } else if (
        event.type === 'thread.started' &&
        typeof event.thread_id === 'string'
      ) {
        observedProviderSessionId = event.thread_id;
      } else if (streamClaudePlan && typeof event.session_id === 'string') {
        observedProviderSessionId = event.session_id;
      }
      nativePrompts?.observe(event, observedProviderSessionId);
      if (req.onNativeImage) {
        for (const image of nativeProviderImages(
          req.cliId,
          event,
          cwd,
          observedProviderSessionId,
        )) {
          hasNativeImage = true;
          req.onNativeImage(image);
        }
      }
      commentary.observe(event);
      shellCalls.observe(event);
      fileReceipts.observe(event);
      if (streamClaudePlan) {
        webFetchReceipts.observe(event);
        if (
          event.type === 'assistant' &&
          Array.isArray(event.message?.content)
        ) {
          for (const block of event.message.content) {
            if (block?.type === 'tool_use' && typeof block.id === 'string') {
              claudeToolOrder.add(block.id);
              req.onToolEvent?.({
                phase: 'start',
                callId: block.id,
                toolName: typeof block.name === 'string' ? block.name : 'tool',
                args:
                  block.input && typeof block.input === 'object'
                    ? (block.input as Record<string, unknown>)
                    : undefined,
              });
            }
          }
        } else if (
          event.type === 'user' &&
          Array.isArray(event.message?.content)
        ) {
          for (const block of event.message.content) {
            if (
              block?.type === 'tool_result' &&
              typeof block.tool_use_id === 'string'
            ) {
              const summary =
                typeof block.content === 'string'
                  ? block.content.slice(0, 1200)
                  : Array.isArray(block.content)
                    ? block.content
                        .map((item: unknown) =>
                          item &&
                          typeof item === 'object' &&
                          'text' in item &&
                          typeof (item as {text?: unknown}).text === 'string'
                            ? String((item as {text?: unknown}).text)
                            : '',
                        )
                        .filter(Boolean)
                        .join('\n')
                        .slice(0, 1200)
                    : '';
              req.onToolEvent?.({
                phase: 'end',
                callId: block.tool_use_id,
                toolName: 'tool',
                ok: block.is_error !== true,
                summary,
              });
            }
          }
        }
      }
      if (streamClaudePlan && event?.type === 'result') {
        claudeResultFailed = event.is_error === true;
        if (!event.is_error && typeof event.result === 'string')
          claudeResult = event.result;
        if (nativePrompts) {
          nativePrompts.close();
          child.stdin.end();
        }
        return;
      }
      if (streamClaudePlan && req.onPlan) {
        const plan = claudePlan.observe(event);
        if (plan) req.onPlan(plan);
      } else if (req.cliId === 'pi' && event?.type === 'message_update') {
        const update = event.assistantMessageEvent;
        if (update?.type === 'text_delta' && typeof update.delta === 'string') {
          req.onProgress?.('text', update.delta);
        } else if (
          update?.type === 'thinking_delta' &&
          typeof update.delta === 'string'
        ) {
          req.onProgress?.('summary', update.delta);
        }
      } else if (
        req.cliId === 'pi' &&
        event?.type === 'tool_execution_start' &&
        typeof event.toolCallId === 'string' &&
        typeof event.toolName === 'string'
      ) {
        const canonical: Record<string, string> = {
          read: 'Read',
          write: 'Write',
          edit: 'Edit',
          bash: 'Bash',
        };
        req.onToolEvent?.({
          phase: 'start',
          callId: event.toolCallId,
          toolName: canonical[event.toolName] ?? event.toolName,
          args:
            event.args && typeof event.args === 'object'
              ? (event.args as Record<string, unknown>)
              : undefined,
        });
      } else if (
        req.cliId === 'pi' &&
        event?.type === 'tool_execution_end' &&
        typeof event.toolCallId === 'string' &&
        typeof event.toolName === 'string'
      ) {
        const canonical: Record<string, string> = {
          read: 'Read',
          write: 'Write',
          edit: 'Edit',
          bash: 'Bash',
        };
        const resultObj = event.result as Record<string, unknown> | undefined;
        const content =
          resultObj && Array.isArray(resultObj.content)
            ? resultObj.content
            : [];
        const summary = content
          .flatMap((block: unknown) =>
            block &&
            typeof block === 'object' &&
            (block as {type?: unknown}).type === 'text' &&
            typeof (block as {text?: unknown}).text === 'string'
              ? [String((block as {text?: unknown}).text)]
              : [],
          )
          .join('\n')
          .slice(0, 1200);
        req.onToolEvent?.({
          phase: 'end',
          callId: event.toolCallId,
          toolName: canonical[event.toolName] ?? event.toolName,
          ok: !event.isError,
          summary,
        });
      }
    };

    const finish = (
      code: number | null,
      timedOut: boolean,
      aborted = false,
      terminationNote?: string,
    ): void => {
      if (settled) return;
      settled = true;
      watchdog.dispose();
      if (terminationNote && !stderr.includes(terminationNote)) {
        stderr = stderr.trim()
          ? `${stderr.trim()}\n${terminationNote}`
          : terminationNote;
      }

      if (partial) observeLine(partial);
      nativePrompts?.close();
      shellCalls.settleOrphanedCalls(
        timedOut
          ? 'CLI command timed out before tool result arrived'
          : code !== 0 && code !== null
            ? `CLI exited with code ${code} before tool result arrived`
            : 'CLI stream closed before tool result arrived',
      );
      let finalText = streamClaudePlan
        ? claudeResult
        : outputFile
          ? ''
          : stdout.trim();
      let observedModel: string | undefined;
      let usage: PiTokenUsage | null = null;
      let thinking: string | undefined;
      let toolTraces: readonly CliToolTraceItem[] | undefined = shellCalls.calls
        .size
        ? [...shellCalls.calls.values()].map(call => ({
            toolName: call.toolName,
            shell: call.shell,
            summary: call.shell.description || '',
            ok: call.state === 'done',
          }))
        : undefined;

      if (req.cliId === 'pi' && stdout.includes('"type"')) {
        const parsed = parsePiJsonlOutput(stdout);
        observedModel = parsed.attestedModel;
        let cleaned = parsed.failure ? '' : parsed.text;
        if (!req.enableTools && cleaned) {
          cleaned = cleaned.replace(/<[｜|]+DSML[｜|]+[\s\S]*$/g, '').trim();
          if (!cleaned) {
            stderr =
              stderr ||
              'Model emitted raw DSML tool markup while tools were disabled';
          }
        }
        finalText = cleaned;
        if (parsed.failure) {
          stderr = parsed.failure;
          if (isModelDeprecatedError(stderr)) {
            retiredPiModels.add(model);
            cachedSnapshot = null;
          }
        }
        usage = parsed.usage;
        thinking = parsed.thinking || undefined;
        toolTraces =
          parsed.toolTraces.length > 0 ? parsed.toolTraces : undefined;
      } else if (req.cliId === 'agy' && stdout.includes('"event"')) {
        const agyTraces: CliToolTraceItem[] = [];
        let agyResponse = '';
        for (const rawLine of stdout.split(/\r?\n/)) {
          const t = rawLine.trim();
          if (!t.startsWith('{')) continue;
          try {
            const ev = JSON.parse(t) as Record<string, unknown>;
            if (
              ev.event === 'step_update' &&
              ev.step_update &&
              typeof ev.step_update === 'object'
            ) {
              const su = ev.step_update as Record<string, unknown>;
              if (
                su.step_type === 'tool' &&
                su.state === 'DONE' &&
                su.tool_info &&
                typeof su.tool_info === 'object'
              ) {
                const ti = su.tool_info as Record<string, unknown>;
                const params = (
                  ti.parameters && typeof ti.parameters === 'object'
                    ? ti.parameters
                    : {}
                ) as Record<string, unknown>;
                const rawName = String(su.tool_name || ti.name || 'Tool');
                const callId = `agy-step-${String(su.step_index ?? agyTraces.length)}`;
                const outSummary =
                  typeof ti.output === 'string' ? ti.output : '';
                if (rawName === 'read_file' || rawName === 'view_file') {
                  const filePath =
                    typeof params.Path === 'string'
                      ? params.Path
                      : typeof params.AbsolutePath === 'string'
                        ? params.AbsolutePath
                        : '';
                  const startLine =
                    typeof params.StartLine === 'number' ? params.StartLine : 1;
                  const endLine =
                    typeof params.EndLine === 'number'
                      ? params.EndLine
                      : startLine + 60;
                  let snippet = outSummary;
                  if (filePath && existsSync(filePath)) {
                    try {
                      const allLines = readFileSync(filePath, 'utf8').split(
                        /\r?\n/,
                      );
                      snippet = allLines
                        .slice(
                          Math.max(0, startLine - 1),
                          Math.min(allLines.length, endLine),
                        )
                        .join('\n');
                    } catch {
                      // Keep summary output.
                    }
                  }
                  agyTraces.push({
                    callId,
                    toolName: 'Read',
                    fileRead: filePath
                      ? {path: filePath, content: snippet, firstLine: startLine}
                      : undefined,
                    toolInput: params,
                    summary: outSummary || filePath,
                    ok: true,
                  });
                } else if (rawName === 'run_command') {
                  const cmd =
                    typeof params.CommandLine === 'string'
                      ? params.CommandLine
                      : '';
                  const desc =
                    typeof params.toolSummary === 'string'
                      ? params.toolSummary
                      : '';
                  agyTraces.push({
                    callId,
                    toolName: 'Bash',
                    shell: {
                      command: cmd,
                      description: desc,
                      output: outSummary,
                      exitCode: 0,
                    },
                    toolInput: params,
                    summary: outSummary || desc || cmd,
                    ok: true,
                  });
                } else if (
                  rawName === 'update_steps' &&
                  Array.isArray(params.steps)
                ) {
                  const planItems = readProviderPlan(params.steps);
                  if (planItems) req.onPlan?.(planItems);
                } else {
                  agyTraces.push({
                    callId,
                    toolName: rawName,
                    toolInput: params,
                    summary: outSummary || rawName,
                    ok: true,
                  });
                }
              }
            } else if (
              ev.event === 'result' &&
              ev.result &&
              typeof ev.result === 'object'
            ) {
              const resObj = ev.result as Record<string, unknown>;
              if (typeof resObj.response === 'string')
                agyResponse = resObj.response.trim();
              if (resObj.usage && typeof resObj.usage === 'object') {
                const u = resObj.usage as Record<string, unknown>;
                const total = Number(u.total_tokens ?? 0);
                usage = {
                  input: Number(u.input_tokens ?? 0),
                  output: Number(u.output_tokens ?? 0),
                  cacheRead: Number(u.cache_read_tokens ?? 0),
                  cacheWrite: 0,
                  totalTokens: total,
                  lastContextTokens: total,
                  contextWindow: null,
                };
              }
            }
          } catch {
            // Skip non-JSON lines.
          }
        }
        finalText = agyResponse;
        if (agyTraces.length > 0) toolTraces = agyTraces;
      } else if (outputFile && existsSync(outputFile)) {
        try {
          const fromFile = readFileSync(outputFile, 'utf8').trim();
          if (fromFile) finalText = fromFile;
        } catch {
          // Ignore file read errors.
        }
      }

      if (
        req.requireProviderEvidence &&
        (req.cliId === 'claude' || req.cliId === 'gemini')
      ) {
        try {
          const event = JSON.parse(stdout);
          const usage =
            req.cliId === 'claude' ? event.modelUsage : event.stats?.models;
          const names = Object.keys(usage || {}).filter(name =>
            req.cliId === 'claude'
              ? Number(usage[name]?.outputTokens) > 0
              : Number(usage[name]?.tokens?.candidates) > 0,
          );
          if (names.length === 1 && !event.error && !event.is_error) {
            if (typeof event.session_id === 'string')
              observedProviderSessionId = event.session_id;
            observedModel = names[0];
            finalText = req.cliId === 'claude' ? event.result : event.response;
            if (typeof finalText !== 'string') finalText = '';
          } else finalText = '';
        } catch {
          finalText = '';
        }
      }
      if (fileReceipts.traces.size)
        toolTraces = [...(toolTraces ?? []), ...fileReceipts.traces.values()];
      if (
        streamClaudePlan &&
        (fileReceipts.traces.size || webFetchReceipts.traces.size)
      ) {
        const byId = new Map<string, CliToolTraceItem>([
          ...fileReceipts.traces,
          ...webFetchReceipts.traces,
        ]);
        for (const [id, call] of shellCalls.calls) {
          byId.set(id, {
            callId: id,
            toolName: call.toolName,
            shell: call.shell,
            summary: call.shell.description || '',
            ok: call.state === 'done',
          });
        }
        toolTraces = Array.from(claudeToolOrder, id => byId.get(id)).filter(
          (trace): trace is CliToolTraceItem => Boolean(trace),
        );
      }
      captureOutput?.(stdout);
      const result: LocalCliInvokeResult = {
        ...(hasNativeImage ? {hasNativeImage} : {}),
        ...(observedModel ? {attestedModel: observedModel} : {}),
        ...(observedProviderSessionId
          ? {providerSessionId: observedProviderSessionId}
          : {}),
        ...(req.sessionFile && !req.strictToolFree
          ? {transcriptPath: req.sessionFile}
          : {}),
        ...(normalizedLaunch.contextWindowTokens
          ? {contextWindowTokens: normalizedLaunch.contextWindowTokens}
          : {}),
        ok:
          code === 0 &&
          !timedOut &&
          !aborted &&
          !claudeResultFailed &&
          (Boolean(finalText) ||
            hasNativeImage ||
            Boolean(
              toolTraces?.some(
                trace => trace.publication || trace.artifactOpen,
              ),
            )),
        cliId: req.cliId,
        model,
        text: finalText,
        usage,
        thinking,
        toolTraces,
        stderr: stderr.trim(),
        durationMs: Date.now() - t0,
        exitCode: code,
        timedOut,
        ...(aborted ? {aborted: true} : {}),
      };
      if (reapPromise) {
        void reapPromise.finally(() => resolvePromise(result));
      } else {
        resolvePromise(result);
      }
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdin.on('error', err => {
      stderr += `\n${err.message}`;
    });
    child.stdout.on('data', chunk => {
      if (!settled) watchdog.touch();
      stdout += String(chunk);
      if (streamClaudePlan || req.cliId === 'pi') {
        const lines = (partial + chunk).split('\n');
        partial = lines.pop() ?? '';
        for (const line of lines) observeLine(line);
      }
    });
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('error', err => {
      stderr += `\n${err.message}`;
      finish(null, false);
    });
    child.on('close', code => {
      finish(code, false);
    });

    if (nativePrompts) {
      const userContent =
        imageArgs.claudeContentBlocks.length > 0
          ? [
              ...imageArgs.claudeContentBlocks,
              {type: 'text', text: combinedPrompt},
            ]
          : combinedPrompt;
      child.stdin.write(
        JSON.stringify({
          type: 'user',
          session_id: req.resumeSessionId ?? '',
          parent_tool_use_id: null,
          message: {role: 'user', content: userContent},
        }) + '\n',
      );
    } else {
      child.stdin.end(stdinText ?? undefined);
    }
  }).finally(() => {
    if (tempDir) {
      try {
        rmSync(tempDir, {recursive: true, force: true});
      } catch {
        // A cleanup failure does not change the child's recorded result.
      }
    }
  });
}
