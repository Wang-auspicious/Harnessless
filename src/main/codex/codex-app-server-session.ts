import {
  nativeAttempt,
  CodexUsage,
  recordNativeInput,
} from '../providers/native-usage.ts';
import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {sha256Text} from '../core/canonical-json.ts';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {getNativeCliHistoryCapabilities} from '../../shared/cli-history-capabilities.ts';
import {
  DEFAULT_CLI_PERMISSION_MODE,
  type CliPermissionMode,
} from '../../shared/cli-permission-mode.ts';
import {codexStructuredPermissionPolicy} from '../../shared/codex-permission-policy.ts';
import {readProviderPlan} from '../orchestration/conversation-plan.ts';
import {resolveNormalizedModelLaunch} from '../providers/agent-model-probe.ts';
import {parseCodexModelList} from '../../shared/agent-model-probe-spec.ts';
import {CodexNativeQuestions} from '../providers/codex-native-questions.ts';
import {
  buildCliHostBridgeArgs,
  buildCliImageArgs,
} from '../providers/host-control-plane-bridge.ts';
import {
  buildPersistentCliEnv,
  classifyCliExit,
  extractOversizedJsonRpcEnvelope,
  gracefulInterruptOrReap,
  NdjsonLineFramer,
} from '../providers/jsonl-rpc-transport.ts';
import {
  getDiscoveredCli,
  type CliToolTraceItem,
  type LocalCliInvokeRequest,
  type LocalCliInvokeResult,
} from '../providers/local-cli-discovery.ts';
import {nativeProviderImages} from '../providers/native-provider-images.ts';
import {reapProcessTree} from '../providers/process-tree-reap.ts';
import {ShellToolCalls} from '../providers/shell-tool-trace.ts';
import {createStreamIdleWatchdog} from '../providers/stream-idle-watchdog.ts';
import {
  buildPersistentIdentity,
  type NativeRewindOutcome,
  type PersistentCliHandle,
  type PersistentCliLaunchSpec,
  type PersistentCliTurnRequest,
  type PersistentTurnContextUsage,
} from '../session/persistent-cli/persistent-cli-types.ts';
import {nodeExecutable} from '../verification/sandbox/node-host.ts';
import {initializeCodexAppServerConnection} from './codex-app-server-handshake.ts';
import {
  readScopedReview,
  scopedReviewTools,
  type ReviewContent,
} from './codex-review-files.ts';
import {
  CodexApprovals,
  isCodexApproval,
  MCP_ELICITATION,
} from './codex-approvals.ts';
import {
  buildCodexThreadOpenConfig,
  restrictedCodexLaunchArgs,
  codexThreadHasActiveWriter,
} from './codex-thread-config.ts';
import {
  migrateLegacyCodexRollout,
  prepareIsolatedCodexHome,
  resolveSourceCodexHome,
  sameFsPath,
} from './codex-home-isolation.ts';

export class PersistentCliUnsupportedError extends Error {
  readonly cliId: 'pi' | 'codex' | 'claude';

  constructor(cliId: 'pi' | 'codex' | 'claude', message: string) {
    super(message);
    this.name = 'PersistentCliUnsupportedError';
    this.cliId = cliId;
  }
}

interface PendingRpcRequest {
  readonly method: string;
  readonly resolve: (result: Record<string, unknown>) => void;
  readonly reject: (error: Error & {readonly code?: number}) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface ActiveCodexTurn {
  readonly req: PersistentCliTurnRequest;
  readonly startedAt: number;
  readonly settle: (result: LocalCliInvokeResult) => void;
  readonly settledPromise: Promise<void>;
  readonly resolveSettled: () => void;
  readonly watchdog: ReturnType<typeof createStreamIdleWatchdog>;
  readonly shellCalls: ShellToolCalls;
  readonly fileTraces: Map<string, CliToolTraceItem>;
  readonly questions?: CodexNativeQuestions;
  readonly approvals: CodexApprovals;
  readonly toolStarts: Map<string, number>;
  providerRetry?: LocalCliInvokeResult['providerInterruption'];
  turnId: string;
  tokenCounts?: PersistentTurnContextUsage;
  finalText: string;
  streamedText: string;
  commentary: boolean;
  commentarySerial: number;
  lastSummaryPart?: string;
  hasNativeImage: boolean;
  settled: boolean;
}

const CODEX_RPC_TIMEOUT_MS = 25_000;

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isCodexResumeMissingOrUnresumableError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  if (!msg) return false;
  if (
    /Codex app-server (?:connection is closed|request timed out)|Failed to send Codex app-server request/i.test(
      msg,
    )
  ) {
    return false;
  }
  const classified = classifyCliExit({cliId: 'codex', stderr: msg});
  if (
    classified.category === 'protocol_unsupported' ||
    classified.category === 'auth_required'
  ) {
    return false;
  }
  return /rollout|failed to (?:load|open|resume|find)[^\n]*(?:thread|session|rollout)|thread[^\n]*(?:not found|missing|does not exist|unavailable|corrupt|invalid|failed to load|failed to resume)|session[^\n]*(?:not found|missing|does not exist|expired|invalid)|no (?:saved |existing )?(?:thread|session|rollout)|ENOENT|not found/i.test(
    msg,
  );
}

function codexEffortFromThinking(thinkingLevel: string | undefined): string {
  if (thinkingLevel === 'off') return 'minimal';
  return thinkingLevel ?? 'low';
}

function buildCodexTurnInput(
  text: string,
  images?: PersistentCliTurnRequest['inputImages'],
): Record<string, unknown>[] {
  const input: Record<string, unknown>[] = [
    {
      type: 'text',
      text,
      text_elements: [],
    },
  ];
  for (const img of images ?? []) {
    input.push({
      type: 'localImage',
      path: img.filePath,
    });
  }
  return input;
}

function unwrapCodexShellCommand(raw: string): string {
  let cmd = raw.trim();
  if (!cmd) return '';
  // Unwrap Windows PowerShell / pwsh wrappers: "C:\...\powershell.exe" -Command "..."
  const psMatch =
    /^(?:"[^"]*?(?:powershell|pwsh)(?:\.exe)?"|(?:powershell|pwsh)(?:\.exe)?)\s+(?:(?:-\w+(?:\s+(?!-Command\b|-c\b)\S+)?\s+)*)?(?:-[Cc]ommand|-c)\s+([\s\S]+)$/i.exec(
      cmd,
    );
  if (psMatch?.[1]) {
    cmd = psMatch[1].trim();
  } else {
    // Unwrap cmd /c or POSIX /bin/sh -lc / bash -lc
    const shMatch =
      /^(?:"[^"]*?(?:cmd\.exe|bash|zsh|sh)"|cmd(?:\.exe)?|\/(?:usr\/)?bin\/(?:bash|zsh|sh)|bash|zsh|sh)\s+(?:\/[cC]|-[a-zA-Z]*c)\s+([\s\S]+)$/.exec(
        cmd,
      );
    if (shMatch?.[1]) {
      cmd = shMatch[1].trim();
    }
  }
  if (
    (cmd.startsWith('"') && cmd.endsWith('"')) ||
    (cmd.startsWith("'") && cmd.endsWith("'"))
  ) {
    cmd = cmd.slice(1, -1).trim();
  }
  return cmd;
}

function summarizeUnwrappedShellCommand(cmd: string): string | undefined {
  const trimmed = cmd.trim();
  if (!trimmed) return undefined;
  const firstLine =
    trimmed
      .split(/\r?\n/)
      .find(l => l.trim())
      ?.trim() ?? '';
  if (!firstLine) return undefined;
  // Detect Python inline heredoc / script blocks
  if (
    /\bpython3?\b/i.test(trimmed) &&
    (trimmed.includes('\n') || /\s-c\s/.test(trimmed))
  ) {
    return '运行 Python 数据处理脚本';
  }
  // Detect PowerShell Get-Command / Test-Path tool checks
  if (/^Get-Command\b/i.test(firstLine)) {
    return '检查本机命令与工具环境';
  }
  if (/^Get-ChildItem\b/i.test(firstLine)) {
    return '列出工作区目录文件';
  }
  if (/^Get-Content\b/i.test(firstLine)) {
    const fileMatch = /-(?:LiteralPath|Path)\s+['"]?([^'"\s;]+)/i.exec(
      firstLine,
    );
    if (fileMatch?.[1]) {
      const leaf = fileMatch[1].replaceAll('\\', '/').split('/').at(-1);
      return leaf ? `读取 ${leaf}` : undefined;
    }
  }
  if (trimmed.includes('\n')) {
    const compact = firstLine.replace(/\s+/g, ' ').slice(0, 64);
    return compact.length < firstLine.length ? `${compact}…` : compact;
  }
  return undefined;
}

function readCodexToolMeta(item: Record<string, unknown>): {
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly output: string;
  readonly ok: boolean;
} | null {
  const itemType = typeof item.type === 'string' ? item.type : '';
  if (itemType === 'commandExecution') {
    const rawCommand = typeof item.command === 'string' ? item.command : '';
    const unwrapped = unwrapCodexShellCommand(rawCommand);
    const command = unwrapped || rawCommand;
    const exitCode = typeof item.exitCode === 'number' ? item.exitCode : 0;
    const output =
      typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '';
    const ok = exitCode === 0 && item.status !== 'failed';

    const actions = Array.isArray(item.commandActions)
      ? item.commandActions.filter(
          (a): a is Record<string, unknown> =>
            Boolean(a) && typeof a === 'object',
        )
      : [];
    if (actions.length === 1) {
      const action = actions[0]!;
      const actionType = typeof action.type === 'string' ? action.type : '';
      if (actionType === 'read') {
        const filePath =
          (typeof action.path === 'string' && action.path.trim()) ||
          (typeof action.name === 'string' && action.name.trim()) ||
          '';
        if (filePath) {
          return {
            toolName: 'Read',
            args: {file_path: filePath, command},
            output,
            ok,
          };
        }
      } else if (actionType === 'listFiles' || actionType === 'list_files') {
        const dirPath =
          typeof action.path === 'string' ? action.path.trim() : '';
        return {
          toolName: 'Glob',
          args: {path: dirPath || '.', command},
          output,
          ok,
        };
      } else if (actionType === 'search') {
        const query =
          typeof action.query === 'string' ? action.query.trim() : '';
        const dirPath =
          typeof action.path === 'string' ? action.path.trim() : '';
        if (query || dirPath) {
          return {
            toolName: 'Grep',
            args: {
              ...(query ? {pattern: query} : {}),
              ...(dirPath ? {path: dirPath} : {}),
              command,
            },
            output,
            ok,
          };
        }
      }
    }

    // Fallback: single PowerShell Get-Content command -> Read tool when commandActions absent
    if (
      /^Get-Content\b/i.test(command) &&
      !command.includes(';') &&
      !command.includes('\n')
    ) {
      const m = /-(?:LiteralPath|Path)\s+['"]?([^'"\s;]+)/i.exec(command);
      if (m?.[1]) {
        return {
          toolName: 'Read',
          args: {file_path: m[1], command},
          output,
          ok,
        };
      }
    }

    const derivedDescription = summarizeUnwrappedShellCommand(command);
    return {
      toolName: 'Bash',
      args: {
        command,
        ...(derivedDescription ? {description: derivedDescription} : {}),
      },
      output,
      ok,
    };
  }
  if (itemType === 'mcpToolCall') {
    const tool =
      typeof item.tool === 'string'
        ? item.tool
        : typeof item.name === 'string'
          ? item.name
          : 'mcp_tool';
    const args = asObj(item.arguments ?? item.args);
    const resultText =
      typeof item.result === 'string'
        ? item.result
        : item.result !== undefined
          ? JSON.stringify(item.result).slice(0, 1600)
          : '';
    return {
      toolName: tool,
      args,
      output: resultText,
      ok: item.status !== 'failed' && !item.error,
    };
  }
  if (itemType === 'webSearch') {
    const query = typeof item.query === 'string' ? item.query : '';
    return {
      toolName: 'WebSearch',
      args: query ? {query} : {},
      output: '',
      ok: item.status !== 'failed',
    };
  }
  return null;
}

/**
 * Single unified `codex app-server --listen stdio://` session adapter for
 * both persistent multi-turn chats and one-shot / decision invocations.
 */
export class CodexAppServerSession implements PersistentCliHandle {
  readonly cliId = 'codex' as const;
  readonly key: string;
  identity: string;
  readonly capabilities = getNativeCliHistoryCapabilities('codex');

  private readonly spec: PersistentCliLaunchSpec;
  private readonly codexHome: string;
  private readonly sourceCodexHome: string;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly framer: NdjsonLineFramer;
  private readonly pendingRequests = new Map<number, PendingRpcRequest>();

  private nextRequestId = 1;
  private initializedPromise: Promise<void> | null = null;
  private threadId = '';
  private resumedExistingThread = false;
  private currentModel: string;
  private currentPermissionMode: CliPermissionMode;
  private lastTurnId = '';
  private completedTurns = 0;
  private readonly usageCounter = new CodexUsage();
  private retries = 0;
  private activeTurn: ActiveCodexTurn | null = null;
  private _lastUsedAt = Date.now();
  private closed = false;
  private stderrTail = '';
  private spawnError: Error | null = null;

  constructor(spec: PersistentCliLaunchSpec) {
    this.spec = spec;
    this.key = spec.key;
    this.identity = buildPersistentIdentity(spec);
    this.currentModel = '';
    this.currentPermissionMode =
      spec.permissionMode ?? DEFAULT_CLI_PERMISSION_MODE;

    const override = spec.commandOverride;
    let exe: string;
    let args: string[];
    let isCmdShim = false;

    if (override) {
      exe = override.executable;
      args = [...override.prefix];
    } else {
      const cli = getDiscoveredCli('codex');
      if (!cli?.available || (!cli.directNodeEntry && !cli.resolvedPath)) {
        throw new Error('Codex CLI is not available on this machine.');
      }
      args = cli.directNodeEntry ? [cli.directNodeEntry] : [];
      exe = cli.directNodeEntry ? nodeExecutable() : cli.resolvedPath!;
      isCmdShim =
        !cli.directNodeEntry &&
        process.platform === 'win32' &&
        /\.(cmd|bat)$/i.test(exe);
    }

    args.push('app-server', '--listen', 'stdio://');
    args.push('-c', 'notify=[]');

    const restricted = Boolean(
      spec.hostToolsOnly || spec.strictToolFree || spec.scopedWorktree,
    );
    if (spec.hostBridge && !restricted)
      args.push(
        '-c',
        'memories.use_memories=false',
        '-c',
        'memories.generate_memories=false',
      );
    if (restricted) {
      // Allow native shell/exec inside isolated scoped worktrees unless explicitly tool-free.
      args.push(
        ...restrictedCodexLaunchArgs(
          Boolean(spec.scopedWorktree && !spec.strictToolFree),
        ),
      );
    }
    if (!spec.strictToolFree && !spec.scopedWorktree) {
      args.push('--enable', 'default_mode_request_user_input');
      const hostBridgeArgs = buildCliHostBridgeArgs('codex', spec.hostBridge);
      if (hostBridgeArgs.length > 0) {
        args.push(...hostBridgeArgs);
      }
    }

    const explicitCodexHome = spec.extraEnv?.['CODEX_HOME']?.trim();
    const defaultSourceHome = resolveSourceCodexHome();
    if (
      explicitCodexHome &&
      !sameFsPath(explicitCodexHome, defaultSourceHome)
    ) {
      this.codexHome = resolve(explicitCodexHome);
      this.sourceCodexHome = resolveSourceCodexHome(undefined, this.codexHome);
    } else {
      const prepared = prepareIsolatedCodexHome();
      this.codexHome = prepared.isolatedHome;
      this.sourceCodexHome = prepared.sourceHome;
    }

    this.child = spawn(exe, args, {
      cwd: spec.cwd,
      env: buildPersistentCliEnv({
        ...spec.extraEnv,
        CODEX_HOME: this.codexHome,
      }),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
      shell: isCmdShim,
    });

    this.framer = new NdjsonLineFramer({
      allowLargeResponse: id =>
        this.pendingRequests.get(id)?.method === 'thread/resume',
      onRecord: record => this.handleRecord(record),
      onOversizedLine: info => {
        const envelope = extractOversizedJsonRpcEnvelope(info.prefix);
        if (typeof envelope.id === 'number') {
          const pending = this.pendingRequests.get(envelope.id);
          if (pending) {
            this.pendingRequests.delete(envelope.id);
            clearTimeout(pending.timer);
            pending.reject(
              new Error(
                `Codex JSON-RPC response for ${pending.method} exceeded ${info.maxLineBytes} bytes (${info.observedBytes} bytes).`,
              ),
            );
          }
        }
      },
      onDeepJsonLine: (prefix, maxDepth) => {
        const envelope = extractOversizedJsonRpcEnvelope(prefix);
        if (typeof envelope.id === 'number') {
          const pending = this.pendingRequests.get(envelope.id);
          if (pending) {
            this.pendingRequests.delete(envelope.id);
            clearTimeout(pending.timer);
            pending.reject(
              new Error(
                `Codex JSON-RPC response for ${pending.method} exceeded nesting depth limit (${maxDepth}).`,
              ),
            );
          }
        }
      },
    });

    this.child.stdout.on('data', (chunk: Buffer) => this.framer.push(chunk));

    this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-2400);
    });

    this.child.stdin.on('error', err => {
      this.handleProcessExit(null, null, err);
    });

    this.child.once('error', err => {
      this.spawnError = err;
      this.handleProcessExit(null, null, err);
    });

    this.child.once('close', (code, signal) => {
      this.framer.flush();
      this.handleProcessExit(code, signal, this.spawnError);
    });
  }

  get isAlive(): boolean {
    return (
      !this.closed &&
      this.child.exitCode === null &&
      this.child.signalCode === null &&
      !this.child.stdin.destroyed &&
      !this.child.stdin.writableEnded
    );
  }

  get isRunning(): boolean {
    return this.activeTurn !== null && !this.activeTurn.settled;
  }

  get providerSessionId(): string | undefined {
    return this.threadId || this.spec.resumeSessionId || undefined;
  }

  get lastUsedAt(): number {
    return this._lastUsedAt;
  }

  private writeFrame(frame: Record<string, unknown>): boolean {
    if (!this.isAlive) return false;
    try {
      this.child.stdin.write(JSON.stringify(frame) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  private request(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = CODEX_RPC_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    if (!this.isAlive) {
      return Promise.reject(
        new Error(`Codex app-server connection is closed (${method}).`),
      );
    }
    const id = this.nextRequestId++;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`Codex app-server request timed out: ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pendingRequests.set(id, {method, resolve, reject, timer});
      const ok = this.writeFrame({
        id,
        method,
        ...(params !== undefined ? {params} : {}),
      });
      if (!ok) {
        clearTimeout(timer);
        this.pendingRequests.delete(id);
        reject(new Error(`Failed to send Codex app-server request: ${method}`));
      }
    });
  }

  private initializeConnection(timeout: number) {
    return initializeCodexAppServerConnection(
      {
        request: (method, params, timeoutMs) =>
          this.request(method, params, timeoutMs),
        notify: (method, params) => {
          this.writeFrame({method, ...(params !== undefined ? {params} : {})});
        },
      },
      timeout,
    );
  }

  static async listModels(
    commandOverride: NonNullable<PersistentCliLaunchSpec['commandOverride']>,
  ) {
    const session = new CodexAppServerSession({
      cliId: 'codex',
      key: 'codex-model-list',
      cwd: tmpdir(),
      strictToolFree: true,
      readOnly: true,
      persistSession: false,
      commandOverride,
    });
    try {
      const end = Date.now() + 8000;
      await session.initializeConnection(4000);
      const rows: unknown[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const remaining = end - Date.now();
        if (remaining <= 0 || seen.size >= 32)
          throw Error('Codex model/list did not finish');
        const result = await session.request(
          'model/list',
          {limit: 100, includeHidden: false, cursor},
          remaining,
        );
        if (!Array.isArray(result.data))
          throw Error('Invalid Codex model/list response');
        rows.push(...result.data);
        const next = result.nextCursor;
        if (next === null || next === undefined || next === '') break;
        if (typeof next !== 'string' || seen.has(next))
          throw Error('Invalid Codex model/list cursor');
        seen.add(next);
        cursor = next;
      } while (cursor);
      const models = parseCodexModelList(rows);
      if (!models.length)
        throw Error('Codex model/list returned no visible models.');
      return models;
    } finally {
      await session.close();
    }
  }

  private async ensureInitialized(
    modelOverride?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.threadId) return;
    if (!this.initializedPromise) {
      this.initializedPromise = (async () => {
        try {
          await this.initializeConnection(CODEX_RPC_TIMEOUT_MS);

          const requestedModel =
            modelOverride?.trim() || this.spec.model?.trim();
          const restrictedMode = Boolean(
            this.spec.hostToolsOnly ||
            this.spec.strictToolFree ||
            this.spec.scopedWorktree,
          );
          const needsConfigRead =
            !this.spec.inheritExternalMcp || restrictedMode;

          let servers: unknown;
          if (needsConfigRead) {
            const settings = await this.request('config/read', {
              cwd: this.spec.cwd,
              includeLayers: false,
            });
            if (!settings.config) {
              throw new Error('Codex configuration unavailable.');
            }
            servers = asObj(settings.config).mcp_servers;
          }

          const resume = Boolean(
            this.spec.resumeSessionId && !this.spec.strictToolFree,
          );
          const ephemeral = Boolean(
            this.spec.strictToolFree || this.spec.persistSession === false,
          );
          const openMethod = resume ? 'thread/resume' : 'thread/start';
          const buildOpenConfig = (isResume: boolean) =>
            buildCodexThreadOpenConfig({
              permissionMode: this.currentPermissionMode,
              inheritExternalMcp: Boolean(this.spec.inheritExternalMcp),
              servers,
              hostTools:
                Boolean(this.spec.hostBridge?.bridgeScriptPath) &&
                !this.spec.strictToolFree &&
                !this.spec.scopedWorktree,
              hostToolsOnly: this.spec.hostToolsOnly,
              strictToolFree: this.spec.strictToolFree,
              scopedWorktree: this.spec.scopedWorktree,
              readOnly: this.spec.readOnly,
              resume: isResume,
              ephemeral,
              persistSession: this.spec.persistSession,
            });
          const buildStartParams = (summaryNote?: string) => {
            const instructions = [
              this.spec.systemPrompt?.trim(),
              summaryNote?.trim(),
            ]
              .filter(Boolean)
              .join('\n\n');
            return {
              ...(requestedModel ? {model: requestedModel} : {}),
              cwd: this.spec.cwd,
              ...(instructions
                ? {
                    [restrictedMode
                      ? 'baseInstructions'
                      : 'developerInstructions']: instructions,
                  }
                : {}),
              ...buildOpenConfig(false),
              ...(this.spec.scopedWorktree &&
              this.spec.readOnly &&
              !this.spec.strictToolFree
                ? {dynamicTools: scopedReviewTools}
                : {}),
            };
          };
          const resumeFallbackSummary = this.spec.resumeSessionId
            ? `Previous Codex session (${this.spec.resumeSessionId}) was unavailable in the isolated session store; continuing cleanly in a new thread using the supplied task context and current workspace files.`
            : undefined;
          const openParams = resume
            ? {
                threadId: this.spec.resumeSessionId,
                excludeTurns: true,
                ...(requestedModel ? {model: requestedModel} : {}),
                cwd: this.spec.cwd,
                ...(this.spec.systemPrompt?.trim()
                  ? {
                      [restrictedMode
                        ? 'baseInstructions'
                        : 'developerInstructions']:
                        this.spec.systemPrompt.trim(),
                    }
                  : {}),
                ...buildOpenConfig(true),
              }
            : buildStartParams();

          const forkLockedThread = async (originalError: unknown) => {
            signal?.throwIfAborted();
            // Fork the persisted history before turn/start. Never replay a submitted turn.
            const forked = await this.request('thread/fork', {
              ...openParams,
              ephemeral,
              deferGoalContinuation: true,
            });
            if (asObj(forked.thread).id === this.spec.resumeSessionId) {
              throw originalError;
            }
            this.resumedExistingThread = true;
            return forked;
          };

          let openResult: Record<string, unknown>;
          try {
            openResult = await this.request(openMethod, openParams);
            this.resumedExistingThread = resume;
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            const oversizedResume =
              resume && /exceeded \d+ bytes|nesting depth limit/i.test(msg);
            if (oversizedResume) {
              signal?.throwIfAborted();
              openResult = await this.request(
                'thread/start',
                buildStartParams(resumeFallbackSummary),
              );
              this.resumedExistingThread = false;
            } else if (
              resume &&
              error instanceof Error &&
              codexThreadHasActiveWriter(error.message)
            ) {
              openResult = await forkLockedThread(error);
            } else if (
              resume &&
              this.isAlive &&
              !signal?.aborted &&
              isCodexResumeMissingOrUnresumableError(error)
            ) {
              signal?.throwIfAborted();
              const migration = migrateLegacyCodexRollout({
                threadId: this.spec.resumeSessionId!,
                sourceHome: this.sourceCodexHome,
                isolatedHome: this.codexHome,
              });
              if (migration.migrated) {
                try {
                  openResult = await this.request('thread/resume', openParams);
                  this.resumedExistingThread = true;
                } catch (retryError) {
                  if (
                    retryError instanceof Error &&
                    codexThreadHasActiveWriter(retryError.message)
                  ) {
                    openResult = await forkLockedThread(retryError);
                  } else if (
                    this.isAlive &&
                    !signal?.aborted &&
                    isCodexResumeMissingOrUnresumableError(retryError)
                  ) {
                    openResult = await this.request(
                      'thread/start',
                      buildStartParams(resumeFallbackSummary),
                    );
                    this.resumedExistingThread = false;
                  } else {
                    throw retryError;
                  }
                }
              } else {
                openResult = await this.request(
                  'thread/start',
                  buildStartParams(resumeFallbackSummary),
                );
                this.resumedExistingThread = false;
              }
            } else {
              throw error;
            }
          }

          const thread = asObj(openResult.thread);
          const openedId = typeof thread.id === 'string' ? thread.id : '';
          if (!openedId) {
            throw new Error('Codex app-server did not return a thread ID.');
          }
          if (requestedModel && openResult.model !== requestedModel) {
            throw new Error(
              `Codex did not open ${requestedModel}; it reported ${openResult.model || 'no model'}.`,
            );
          }
          this.threadId = openedId;
          if (typeof openResult.model === 'string' && openResult.model) {
            this.currentModel = openResult.model;
          }
        } catch (error) {
          const classified = classifyCliExit({
            cliId: 'codex',
            stderr:
              this.stderrTail ||
              (error instanceof Error ? error.message : String(error)),
            spawnError: this.spawnError,
          });
          if (classified.category === 'protocol_unsupported') {
            throw new PersistentCliUnsupportedError('codex', classified.detail);
          }
          throw error;
        }
      })();
    }
    try {
      await this.initializedPromise;
    } catch (error) {
      this.initializedPromise = null;
      throw error;
    }
  }

  async setPermissionMode(mode: CliPermissionMode): Promise<boolean> {
    if (!this.isAlive) return false;
    if (this.spec.readOnly || this.spec.strictToolFree) return false;
    this.currentPermissionMode = mode;
    this.identity = buildPersistentIdentity({
      ...this.spec,
      permissionMode: mode,
    });
    return true;
  }

  async runTurn(req: PersistentCliTurnRequest): Promise<LocalCliInvokeResult> {
    return nativeAttempt('codex', req.model ?? this.currentModel, () =>
      this.executeTurn(req),
    );
  }
  private async executeTurn(
    req: PersistentCliTurnRequest,
  ): Promise<LocalCliInvokeResult> {
    if (!this.isAlive) {
      throw new Error('Codex app-server process is no longer alive.');
    }
    if (this.activeTurn && !this.activeTurn.settled) {
      throw new Error('Codex persistent session already has an active turn.');
    }

    this._lastUsedAt = Date.now();
    const startedAt = Date.now();

    if (req.signal?.aborted) {
      return {
        ok: false,
        cliId: 'codex',
        model: this.currentModel,
        text: '',
        stderr: 'Aborted',
        durationMs: 0,
        exitCode: null,
        timedOut: false,
        aborted: true,
      };
    }

    await this.ensureInitialized(req.model, req.signal);
    const warm =
      (Boolean(this.threadId) && this.completedTurns > 0) ||
      this.resumedExistingThread;
    req.signal?.throwIfAborted();
    if (req.model?.trim() && req.model.trim() !== this.currentModel)
      throw new Error(
        `This Codex thread uses ${this.currentModel || 'an unconfirmed model'}. Reopen it with ${req.model.trim()}.`,
      );

    const normalized = resolveNormalizedModelLaunch(
      'codex',
      req.model?.trim() || this.currentModel,
      req.thinkingLevel,
    );
    const effort =
      normalized.capability?.thinkingLevels?.length === 0
        ? undefined
        : codexEffortFromThinking(normalized.thinkingLevel);
    if (this.threadId && !this.spec.strictToolFree)
      req.onThreadStarted?.(this.threadId);

    this.retries = 0;
    this.usageCounter.begin(
      !!this.spec.resumeSessionId && !this.spec.strictToolFree,
    );
    return await new Promise<LocalCliInvokeResult>(finish => {
      const resolve = (r: LocalCliInvokeResult) =>
        finish({
          ...r,
          measured: {...this.usageCounter.finish(), retries: this.retries},
        });
      let resolveSettled!: () => void;
      const settledPromise = new Promise<void>(r => {
        resolveSettled = r;
      });

      const idleTimeoutMs = req.idleTimeoutMs ?? 180_000;
      const hardCeilingMs =
        req.hardCeilingMs ?? Math.max(idleTimeoutMs * 4, 1_200_000);
      const shellCalls = new ShellToolCalls(req.onShellCalls);
      const fileTraces = new Map<string, CliToolTraceItem>();
      const collectTraces = (): readonly CliToolTraceItem[] => [
        ...[...shellCalls.calls.values()].map(call => ({
          callId: call.id,
          toolName: call.toolName,
          shell: call.shell,
          summary:
            call.shell.description || call.shell.command || call.toolName,
          ok: call.state === 'done',
        })),
        ...fileTraces.values(),
      ];
      const hasTurnOutput = (turn: ActiveCodexTurn): boolean =>
        Boolean(
          (turn.finalText || turn.streamedText).trim() ||
          turn.hasNativeImage ||
          (this.spec.scopedWorktree &&
            [...fileTraces.values()].some(
              trace => trace.ok === true && trace.fileChange,
            )),
        );

      const finishTurn = (opts: {
        readonly error?: string;
        readonly timedOut?: boolean;
        readonly aborted?: boolean;
      }): void => {
        const turn = this.activeTurn;
        if (!turn || turn.settled || turn.settledPromise !== settledPromise)
          return;
        turn.settled = true;
        turn.watchdog.dispose();
        turn.questions?.close();
        turn.approvals.close();
        if (turn.turnId) this.lastTurnId = turn.turnId;
        shellCalls.settleOrphanedCalls(
          opts.error || 'Codex closed this turn before a shell result arrived.',
        );
        this.activeTurn = null;
        this._lastUsedAt = Date.now();
        turn.resolveSettled();

        const finalOutput = (turn.finalText || turn.streamedText).trim();
        const ok = !opts.error && hasTurnOutput(turn);
        if (ok) this.completedTurns += 1;
        const traces = collectTraces();
        resolve({
          ...(opts.error || !this.currentModel
            ? {}
            : {attestedModel: this.currentModel}),
          ok,
          cliId: 'codex',
          model: this.currentModel || req.model || '',
          text: finalOutput,
          stderr: opts.error ?? '',
          durationMs: Date.now() - turn.startedAt,
          exitCode: opts.error ? null : 0,
          timedOut: Boolean(opts.timedOut),
          ...(opts.aborted ? {aborted: true} : {}),
          ...(turn.hasNativeImage ? {hasNativeImage: true} : {}),
          ...(this.threadId && this.spec.strictToolFree
            ? {isolatedSessionHash: sha256Text(this.threadId)}
            : {}),
          ...(this.threadId && !this.spec.strictToolFree
            ? {providerSessionId: this.threadId}
            : {}),
          ...(traces.length > 0 ? {toolTraces: traces} : {}),
        });
      };

      const watchdog = createStreamIdleWatchdog({
        idleTimeoutMs,
        hardCeilingMs,
        workerClock: req.workerClock,
        signal: req.signal,
        onTimeout: reason => {
          const msg =
            reason === 'idle_timeout'
              ? `Codex app-server idle timeout after ${idleTimeoutMs}ms`
              : `Codex app-server hard ceiling exceeded after ${hardCeilingMs}ms`;
          void this.interrupt(1_500).then(() =>
            finishTurn({error: msg, timedOut: true}),
          );
        },
        onAbort: () => {
          void this.interrupt(2_500).then(() =>
            finishTurn({error: 'Aborted', aborted: true}),
          );
        },
      });

      let waitingHost = false;
      let waitingQuestions = false;
      let waitingApprovals = false;
      const syncIdle = () => {
        if (waitingHost || waitingQuestions || waitingApprovals)
          watchdog.pause();
        else watchdog.resume();
      };
      req.hostPermission?.observeWait?.((waiting, executing) => {
        watchdog.setExecuting(!!executing);
        waitingHost = waiting;
        syncIdle();
      });
      const approvals = new CodexApprovals(req.onNativePrompt, waiting => {
        waitingApprovals = waiting;
        syncIdle();
      });
      const questions = req.onNativePrompt
        ? new CodexNativeQuestions(req.onNativePrompt, waiting => {
            waitingQuestions = waiting;
            syncIdle();
          })
        : undefined;

      this.activeTurn = {
        req,
        startedAt,
        settle: resolve,
        settledPromise,
        resolveSettled,
        watchdog,
        shellCalls,
        fileTraces,
        questions,
        approvals,
        toolStarts: new Map(),
        turnId: '',
        finalText: '',
        streamedText: '',
        commentary: false,
        commentarySerial: 0,
        hasNativeImage: false,
        settled: false,
      };

      const promptText = (warm ? req.decisionDelta : undefined) ?? req.prompt;
      recordNativeInput(this.spec.systemPrompt, promptText, {
        pid: this.child.pid,
        toolFree: !!this.spec.strictToolFree,
      });
      const effectiveMode = req.permissionMode ?? this.currentPermissionMode;
      this.currentPermissionMode = effectiveMode;
      const livePolicy = codexStructuredPermissionPolicy(effectiveMode);
      const sandboxPolicy =
        this.spec.readOnly || this.spec.strictToolFree
          ? {type: 'readOnly'}
          : livePolicy.sandbox === 'danger-full-access'
            ? {type: 'dangerFullAccess'}
            : livePolicy.sandbox === 'workspace-write'
              ? {type: 'workspaceWrite'}
              : {type: 'readOnly'};
      const approvalPolicy =
        this.spec.readOnly || this.spec.strictToolFree
          ? 'never'
          : livePolicy.approvalPolicy;
      void this.request('turn/start', {
        threadId: this.threadId,
        ...(req.model?.trim() ? {model: req.model.trim()} : {}),
        effort,
        summary: 'auto',
        approvalPolicy,
        sandboxPolicy,
        ...(req.outputSchema ? {outputSchema: req.outputSchema} : {}),
        ...(this.spec.hostToolsOnly ? {environments: []} : {}),
        input: buildCodexTurnInput(promptText, req.inputImages),
      })
        .then(result => {
          const turn = this.activeTurn;
          if (!turn || turn.settled || turn.settledPromise !== settledPromise)
            return;
          const startedId = asObj(result.turn).id;
          if (typeof startedId === 'string' && startedId) {
            turn.turnId = startedId;
            req.onSteerReady?.();
          }
        })
        .catch(error => {
          finishTurn({
            error: error instanceof Error ? error.message : String(error),
          });
        });
    });
  }

  async rewindBeforeMessage(input: {
    readonly targetText?: string;
    readonly entryId?: string;
    readonly turnIndex?: number;
  }): Promise<NativeRewindOutcome> {
    if (!this.isAlive || this.isRunning || !this.threadId) {
      return {ok: false, reason: 'Codex thread is busy or uninitialized.'};
    }
    try {
      const readRes = await this.request('thread/read', {
        threadId: this.threadId,
      });
      const threadObj = asObj(readRes.thread);
      const status =
        typeof threadObj.status === 'string' ? threadObj.status : '';
      if (status && status !== 'idle' && status !== 'ready') {
        return {ok: false, reason: `Codex thread status is ${status}.`};
      }
      const turnsRes = await this.request('thread/turns/list', {
        threadId: this.threadId,
      });
      const turns = Array.isArray(turnsRes.turns)
        ? (turnsRes.turns as Array<Record<string, unknown>>)
        : [];
      if (turns.length === 0) {
        return {ok: false, reason: 'Codex thread has no recorded turns.'};
      }
      const wanted = input.targetText?.replace(/\r\n/g, '\n').trim() ?? '';
      let targetIdx = -1;
      if (input.entryId) {
        targetIdx = turns.findIndex(t => t.id === input.entryId);
      }
      if (targetIdx < 0 && wanted) {
        for (let i = turns.length - 1; i >= 0; i -= 1) {
          const serialized = JSON.stringify(turns[i] ?? '');
          if (serialized.includes(wanted.slice(0, 120))) {
            targetIdx = i;
            break;
          }
        }
      }
      if (
        targetIdx < 0 &&
        typeof input.turnIndex === 'number' &&
        input.turnIndex >= 0 &&
        input.turnIndex < turns.length
      ) {
        targetIdx = input.turnIndex;
      }
      if (targetIdx <= 0) {
        // Reverting before the first turn resets the Codex thread cleanly.
        return {ok: true, resetSession: true, removedText: input.targetText};
      }
      const keptTurnId =
        typeof turns[targetIdx - 1]?.id === 'string'
          ? (turns[targetIdx - 1]!.id as string)
          : '';
      if (!keptTurnId) {
        return {ok: false, reason: 'Unable to determine kept Codex turn ID.'};
      }
      await this.request('thread/revert', {
        threadId: this.threadId,
        turnId: keptTurnId,
      });
      this.usageCounter.invalidate();
      this.lastTurnId = keptTurnId;
      this.completedTurns = targetIdx;
      this._lastUsedAt = Date.now();
      return {
        ok: true,
        newProviderSessionId: this.threadId,
        removedText: input.targetText,
      };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async steer(text: string): Promise<boolean> {
    const trimmed = text.trim();
    const turn = this.activeTurn;
    if (
      !trimmed ||
      !this.isAlive ||
      !turn ||
      turn.settled ||
      !this.threadId ||
      !turn.turnId
    ) {
      return false;
    }
    this._lastUsedAt = Date.now();
    try {
      await this.request(
        'turn/steer',
        {
          threadId: this.threadId,
          expectedTurnId: turn.turnId,
          clientUserMessageId: randomUUID(),
          input: buildCodexTurnInput(trimmed),
        },
        10_000,
      );
      return true;
    } catch {
      return false;
    }
  }

  async interrupt(graceMs = 2_500): Promise<'graceful' | 'reaped' | 'idle'> {
    const turn = this.activeTurn;
    if (!turn || turn.settled) return 'idle';
    const targetTurnId = turn.turnId;
    const outcome = await gracefulInterruptOrReap({
      child: this.child,
      graceMs,
      waitSettled: turn.settledPromise,
      sendInterrupt: async () => {
        if (!this.threadId || !targetTurnId) return false;
        try {
          await this.request(
            'turn/interrupt',
            {threadId: this.threadId, turnId: targetTurnId},
            Math.min(graceMs, 2_000),
          );
          return true;
        } catch (error) {
          const code = (error as {code?: number}).code;
          return turn.settled || code === -32600;
        }
      },
    });
    if (outcome === 'reaped') {
      this.closed = true;
    }
    return outcome;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.activeTurn && !this.activeTurn.settled) {
      const turn = this.activeTurn;
      turn.settled = true;
      turn.watchdog.dispose();
      turn.questions?.close();
      turn.approvals.close();
      turn.resolveSettled();
      this.activeTurn = null;
      turn.settle({
        ok: false,
        cliId: 'codex',
        model: this.currentModel,
        text: (turn.finalText || turn.streamedText).trim(),
        stderr: 'Codex persistent session closed',
        durationMs: Date.now() - turn.startedAt,
        exitCode: null,
        timedOut: false,
        aborted: true,
      });
    }
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Codex app-server session closed'));
    }
    this.pendingRequests.clear();
    await reapProcessTree(this.child, {timeoutMs: 2_000}).catch(() => false);
  }

  private handleServerRequest(
    rpcId: string | number,
    method: string,
    params: Record<string, unknown>,
  ): void {
    if (this.spec.strictToolFree) {
      this.writeFrame({
        id: rpcId,
        error: {
          code: -32601,
          message: 'Native tools are disabled for this thread.',
        },
      });
      return;
    }

    const turn = this.activeTurn;
    if (
      method === 'item/tool/call' &&
      this.spec.scopedWorktree &&
      this.spec.readOnly &&
      turn &&
      !turn.settled &&
      params.threadId === this.threadId &&
      typeof params.turnId === 'string' &&
      params.turnId.length > 0 &&
      params.turnId !== this.lastTurnId &&
      (!turn.turnId || params.turnId === turn.turnId) &&
      typeof params.tool === 'string' &&
      scopedReviewTools.some(tool => tool.name === params.tool)
    ) {
      turn.turnId = params.turnId;
      const tool = params.tool;
      const args = asObj(params.arguments);
      const callId = String(params.callId ?? rpcId);
      const trace = {callId, toolName: tool, args};
      turn.req.onToolEvent?.({...trace, phase: 'start'});
      const respond = (result: ReviewContent | string) => {
        if (turn.settled || turn !== this.activeTurn) return;
        const success = typeof result !== 'string';
        const summary = success ? String(args.path) : result;
        const item = success ? result : {type: 'inputText', text: result};
        turn.req.onToolEvent?.({...trace, phase: 'end', ok: success, summary});
        turn.fileTraces.set(callId, {
          callId,
          toolName: tool,
          summary,
          ok: success,
        });
        this.writeFrame({
          id: rpcId,
          result: {success, contentItems: [item]},
        });
      };
      void readScopedReview(this.spec.cwd, tool, args).then(respond, error =>
        respond(error instanceof Error ? error.message : String(error)),
      );
      return;
    }
    if (
      method === 'item/tool/requestUserInput' &&
      turn?.questions &&
      params.threadId === this.threadId &&
      turn.questions.receive(
        rpcId,
        params,
        result => {
          this.writeFrame({id: rpcId, result});
        },
        () => {
          void this.interrupt(1_500);
        },
      )
    ) {
      return;
    }

    if (isCodexApproval(method)) {
      if (
        !turn ||
        turn.settled ||
        (this.spec.scopedWorktree && this.spec.readOnly)
      ) {
        this.writeFrame({
          id: rpcId,
          result:
            method === MCP_ELICITATION
              ? {action: 'cancel'}
              : {decision: 'cancel'},
        });
      } else {
        turn.approvals.receive(
          rpcId,
          method,
          params,
          {
            threadId: this.threadId,
            turnId: turn.turnId,
            cwd: this.spec.cwd,
            mountedHost: Boolean(this.spec.hostBridge?.bridgeScriptPath),
            permissionMode: this.currentPermissionMode,
            hostPermission: turn.req.hostPermission,
          },
          result => this.writeFrame({id: rpcId, result}),
        );
      }
      return;
    }

    this.writeFrame({
      id: rpcId,
      error: {
        code: -32601,
        message: `Server request ${method} is not supported by this host.`,
      },
    });
  }

  private observeFileChange(
    method: 'item/started' | 'item/completed',
    item: Record<string, unknown>,
    turn: ActiveCodexTurn,
  ): void {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const phase = method === 'item/started' ? 'start' : 'end';
    const ok = item.status !== 'failed' && item.status !== 'declined';
    for (const [idx, rawChange] of changes.entries()) {
      const ch = asObj(rawChange);
      const filePath = typeof ch.path === 'string' ? ch.path : '';
      if (!filePath) continue;
      const itemId = typeof item.id === 'string' ? item.id : 'fc';
      const callId = `${itemId}:${idx}`;
      const patch = typeof ch.diff === 'string' ? ch.diff : '';
      let added = 0;
      let removed = 0;
      for (const line of patch.split(/\r?\n/)) {
        if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
        else if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
      }
      const rawKind = String(ch.kind ?? '').toLowerCase();
      const isAdd = rawKind === 'add' || rawKind === 'create';
      const toolName = isAdd ? 'Write' : 'Edit';
      turn.req.onToolEvent?.({
        phase,
        callId,
        toolName,
        args: {path: filePath},
        summary: `${toolName} ${filePath}`,
        ok: phase === 'end' ? ok : undefined,
      });
      if (phase === 'end') {
        turn.fileTraces.set(callId, {
          callId,
          toolName,
          summary: `${toolName} ${filePath}`,
          ok,
          fileChange: {
            operation: isAdd ? 'write' : 'edit',
            created: isAdd,
            path: filePath,
            added,
            removed,
            patch: patch || undefined,
          },
        });
      }
    }
  }

  private handleRecord(record: Record<string, unknown>): void {
    const id = record.id;
    const method = typeof record.method === 'string' ? record.method : '';

    if (method && (typeof id === 'number' || typeof id === 'string')) {
      this.handleServerRequest(id, method, asObj(record.params));
      return;
    }

    if (typeof id === 'number' && !method) {
      const pending = this.pendingRequests.get(id);
      if (pending) {
        this.pendingRequests.delete(id);
        clearTimeout(pending.timer);
        if (record.error) {
          const errObj = asObj(record.error);
          const err = new Error(
            typeof errObj.message === 'string'
              ? errObj.message
              : `Codex RPC ${pending.method} failed`,
          ) as Error & {code?: number};
          if (typeof errObj.code === 'number') err.code = errObj.code;
          pending.reject(err);
        } else {
          pending.resolve(asObj(record.result));
        }
      }
      return;
    }

    const turn = this.activeTurn;
    if (!turn || turn.settled) return;

    const params = asObj(record.params);
    if (
      method === 'serverRequest/resolved' &&
      params.threadId === this.threadId &&
      params.requestId !== undefined
    ) {
      const reqId = params.requestId;
      if (typeof reqId === 'string' || typeof reqId === 'number') {
        turn.questions?.settle(reqId, 'cancelled');
        turn.approvals.resolved(reqId);
      }
      return;
    }

    if (!this.threadId || params.threadId !== this.threadId) return;

    const turnObj = asObj(params.turn);
    const incomingTurnId =
      typeof params.turnId === 'string'
        ? params.turnId
        : typeof turnObj.id === 'string'
          ? turnObj.id
          : '';
    if (
      incomingTurnId &&
      (incomingTurnId === this.lastTurnId ||
        (turn.turnId && incomingTurnId !== turn.turnId))
    ) {
      return;
    }
    if (incomingTurnId && !turn.turnId) {
      turn.turnId = incomingTurnId;
      turn.req.onSteerReady?.();
    }

    if (method === 'error' && incomingTurnId && params.willRetry === true) {
      turn.providerRetry =
        asObj(params.error).codexErrorInfo === 'serverOverloaded'
          ? 'server_overloaded'
          : 'stream_retry';
      this.retries++;
      turn.req.onProviderRetry?.(turn.providerRetry);
      return;
    }

    // Only work on this turn renews its idle budget. Usage and retry frames can repeat without progress.
    if (
      method === 'turn/started' ||
      method === 'turn/plan/updated' ||
      ((method === 'item/started' || method === 'item/completed') &&
        asObj(params.item).type !== 'userMessage') ||
      (method.startsWith('item/') &&
        typeof params.delta === 'string' &&
        params.delta)
    ) {
      turn.watchdog.touch();
      if (
        method === 'item/agentMessage/delta' ||
        method.startsWith('item/reasoning/') ||
        (method === 'item/completed' &&
          ['agentMessage', 'reasoning'].includes(
            String(asObj(params.item).type),
          ))
      )
        turn.providerRetry = undefined;
    }

    if (method === 'thread/tokenUsage/updated') {
      const envelope = asObj(params.tokenUsage ?? params.usage);
      const total = asObj(envelope.total ?? envelope);
      const usage: PersistentTurnContextUsage = {
        inputTokens:
          typeof total.inputTokens === 'number'
            ? total.inputTokens
            : typeof total.input_tokens === 'number'
              ? total.input_tokens
              : undefined,
        outputTokens:
          typeof total.outputTokens === 'number'
            ? total.outputTokens
            : typeof total.output_tokens === 'number'
              ? total.output_tokens
              : undefined,
        cacheReadTokens:
          typeof total.cachedInputTokens === 'number'
            ? total.cachedInputTokens
            : undefined,
        reasoningTokens:
          typeof total.reasoningOutputTokens === 'number'
            ? total.reasoningOutputTokens
            : undefined,
        contextWindow:
          typeof envelope.modelContextWindow === 'number'
            ? envelope.modelContextWindow
            : undefined,
      };
      if (incomingTurnId && envelope.total) this.usageCounter.observe(usage);
      turn.tokenCounts = usage;
      turn.req.onContextUsage?.(usage);
      return;
    }

    if (method === 'turn/plan/updated' && turn.req.onPlan) {
      const plan = readProviderPlan(params.plan);
      if (plan) turn.req.onPlan(plan);
      return;
    }

    if (method === 'item/reasoning/summaryTextDelta') {
      const delta = typeof params.delta === 'string' ? params.delta : '';
      if (delta) {
        const part = `${String(params.itemId ?? '')}:${String(params.summaryIndex ?? 0)}`;
        const prefix =
          turn.lastSummaryPart !== undefined && part !== turn.lastSummaryPart
            ? '\n\n'
            : '';
        turn.lastSummaryPart = part;
        turn.req.onProgress?.('summary', prefix + delta);
      }
      return;
    }

    if (method === 'model/rerouted') {
      const done = this.activeTurn;
      if (!done || done.settled) return;
      const substitute =
        typeof params.toModel === 'string' ? params.toModel : '';
      const errMsg = `Codex rerouted the request for ${done.req.model || this.currentModel || 'the default model'}${substitute ? ` to ${substitute}` : ''}.`;
      done.settled = true;
      if (this.threadId && done.turnId)
        void this.request(
          'turn/interrupt',
          {threadId: this.threadId, turnId: done.turnId},
          2_000,
        ).catch(() => undefined);
      done.watchdog.dispose();
      done.questions?.close();
      done.approvals.close();
      done.shellCalls.settleOrphanedCalls(errMsg);
      this.activeTurn = null;
      done.resolveSettled();
      done.settle({
        ok: false,
        cliId: 'codex',
        model: this.currentModel || done.req.model || '',
        text: '',
        stderr: errMsg,
        durationMs: Date.now() - done.startedAt,
        exitCode: null,
        timedOut: false,
      });
      return;
    }

    const item = asObj(params.item);
    const itemType = typeof item.type === 'string' ? item.type : '';
    const itemId =
      typeof item.id === 'string' && item.id ? item.id : randomUUID();

    if (method === 'item/started' || method === 'item/completed') {
      if (itemType === 'commandExecution') {
        turn.shellCalls.observe({
          type: method.replace('/', '.'),
          item: {
            ...item,
            type: 'command_execution',
            aggregated_output: item.aggregatedOutput,
            exit_code: item.exitCode,
          },
        });
      }

      if (itemType === 'fileChange') {
        this.observeFileChange(method, item, turn);
      } else {
        const toolMeta = readCodexToolMeta(item);
        if (toolMeta) {
          if (method === 'item/started') {
            turn.toolStarts.set(itemId, Date.now());
            turn.req.onToolEvent?.({
              phase: 'start',
              callId: itemId,
              toolName: toolMeta.toolName,
              args: toolMeta.args,
            });
          } else {
            turn.toolStarts.delete(itemId);
            turn.req.onToolEvent?.({
              phase: 'end',
              callId: itemId,
              toolName: toolMeta.toolName,
              args: toolMeta.args,
              summary: toolMeta.output.slice(0, 600),
              ok: toolMeta.ok,
            });
          }
        }
      }

      if (method === 'item/completed' && turn.req.onNativeImage) {
        for (const image of nativeProviderImages(
          'codex',
          {type: 'item.completed', item},
          this.spec.cwd,
          this.threadId,
          this.codexHome,
        )) {
          turn.hasNativeImage = true;
          turn.req.onNativeImage(image);
        }
      }
    }

    if (method === 'item/started' && itemType === 'agentMessage') {
      turn.commentary = item.phase === 'commentary';
      return;
    }

    if (method === 'item/agentMessage/delta' && !turn.commentary) {
      const delta = typeof params.delta === 'string' ? params.delta : '';
      if (delta) {
        turn.streamedText += delta;
        turn.req.onProgress?.('text', delta);
      }
      return;
    }

    if (method === 'item/completed' && itemType === 'agentMessage') {
      const text = typeof item.text === 'string' ? item.text : '';
      if (item.phase === 'commentary') {
        if (text.trim()) {
          turn.req.onCommentary?.(
            itemId || String(++turn.commentarySerial),
            text,
          );
        }
      } else if (text) {
        turn.finalText = text;
      }
      return;
    }

    if (method === 'turn/completed') {
      const status = typeof turnObj.status === 'string' ? turnObj.status : '';
      const errObj = asObj(turnObj.error);
      const errMsg = typeof errObj.message === 'string' ? errObj.message : '';
      const interrupted = status === 'interrupted';
      const timedOut = interrupted && turn.watchdog.timedOut;
      const providerInterruption =
        status === 'failed' && errObj.codexErrorInfo === 'serverOverloaded'
          ? 'server_overloaded'
          : interrupted && turn.watchdog.stopReason === 'idle_timeout'
            ? turn.providerRetry
            : undefined;
      const finalOutput = (turn.finalText || turn.streamedText).trim();
      const hasFileOutput =
        this.spec.scopedWorktree &&
        [...turn.fileTraces.values()].some(
          trace => trace.ok === true && trace.fileChange,
        );
      const failed =
        !interrupted &&
        (status === 'failed' ||
          (!finalOutput && !turn.hasNativeImage && !hasFileOutput));

      const done = this.activeTurn;
      if (!done || done.settled) return;
      done.settled = true;
      done.watchdog.dispose();
      done.questions?.close();
      done.approvals.close();
      if (done.turnId) this.lastTurnId = done.turnId;
      done.shellCalls.settleOrphanedCalls(
        errMsg || 'Codex closed this turn before a shell result arrived.',
      );
      this.activeTurn = null;
      this._lastUsedAt = Date.now();
      done.resolveSettled();

      const ok = !failed && !interrupted;
      if (ok) this.completedTurns += 1;
      const traces: CliToolTraceItem[] = [
        ...[...done.shellCalls.calls.values()].map(call => ({
          callId: call.id,
          toolName: call.toolName,
          shell: call.shell,
          summary:
            call.shell.description || call.shell.command || call.toolName,
          ok: call.state === 'done',
        })),
        ...done.fileTraces.values(),
      ];

      done.settle({
        ...(ok && this.currentModel ? {attestedModel: this.currentModel} : {}),
        ok,
        cliId: 'codex',
        model: this.currentModel || done.req.model || '',
        text: finalOutput,
        ...(this.spec.strictToolFree
          ? {
              diagnostics: {
                finalHash: sha256Text(finalOutput),
                source: done.finalText
                  ? ('item' as const)
                  : done.streamedText
                    ? ('stream' as const)
                    : ('empty' as const),
                ...done.tokenCounts,
              },
            }
          : {}),
        stderr:
          providerInterruption === 'server_overloaded'
            ? 'Codex server overloaded'
            : timedOut
              ? done.watchdog.stopReason === 'hard_timeout'
                ? 'Codex app-server hard ceiling exceeded'
                : 'Codex app-server idle timeout'
              : interrupted
                ? 'Aborted'
                : failed
                  ? errMsg || 'Codex turn failed without a final response.'
                  : '',
        durationMs: Date.now() - done.startedAt,
        exitCode: failed || interrupted ? null : 0,
        timedOut,
        ...(timedOut &&
        (done.watchdog.stopReason === 'idle_timeout' ||
          done.watchdog.stopReason === 'hard_timeout')
          ? {timeoutKind: done.watchdog.stopReason}
          : {}),
        ...(providerInterruption && !done.toolStarts.size
          ? {providerInterruption}
          : {}),
        ...(interrupted && !timedOut ? {aborted: true} : {}),
        ...(done.hasNativeImage ? {hasNativeImage: true} : {}),
        ...(this.threadId && this.spec.strictToolFree
          ? {isolatedSessionHash: sha256Text(this.threadId)}
          : {}),
        ...(this.threadId && !this.spec.strictToolFree
          ? {providerSessionId: this.threadId}
          : {}),
        ...(traces.length > 0 ? {toolTraces: traces} : {}),
      });
    }
  }

  private handleProcessExit(
    code: number | null,
    signal: NodeJS.Signals | null,
    spawnError: Error | null,
  ): void {
    if (this.closed) return;
    this.closed = true;

    const classified = classifyCliExit({
      cliId: 'codex',
      exitCode: code,
      signal,
      spawnError,
      stderr: this.stderrTail,
    });

    const err =
      classified.category === 'protocol_unsupported'
        ? new PersistentCliUnsupportedError('codex', classified.detail)
        : new Error(classified.detail);

    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pendingRequests.clear();

    if (this.activeTurn && !this.activeTurn.settled) {
      const turn = this.activeTurn;
      turn.settled = true;
      turn.watchdog.dispose();
      turn.questions?.close();
      turn.approvals.close();
      this.activeTurn = null;
      turn.resolveSettled();
      turn.settle({
        ok: false,
        cliId: 'codex',
        model: this.currentModel,
        text: (turn.finalText || turn.streamedText).trim(),
        stderr: turn.watchdog.timedOut
          ? 'Codex app-server timed out'
          : classified.detail,
        durationMs: Date.now() - turn.startedAt,
        exitCode: code,
        timedOut: turn.watchdog.timedOut,
        ...(turn.watchdog.aborted ? {aborted: true} : {}),
      });
    }
  }
}

/**
 * Reusable single-session handle for multi-step Codex decision loops and
 * one-shot local CLI calls, backed by `CodexAppServerSession`.
 */
export class CodexDecisionSession {
  private session?: CodexAppServerSession;
  private identity = '';

  async close(): Promise<void> {
    const active = this.session;
    this.session = undefined;
    this.identity = '';
    await active?.close();
  }

  async invoke(
    executable: string,
    prefix: string[],
    req: LocalCliInvokeRequest,
    model: string,
  ): Promise<LocalCliInvokeResult> {
    if (this.session?.isRunning) {
      throw new Error('Concurrent Codex decision on the same session.');
    }
    const strictToolFree = Boolean(req.strictToolFree || !req.enableTools);
    const cwd = req.cwd || tmpdir();
    const spec: PersistentCliLaunchSpec = {
      key: `codex-oneshot::${cwd}`,
      cliId: 'codex',
      cwd,
      model: model || undefined,
      thinkingLevel: req.thinkingLevel,
      systemPrompt: req.systemPrompt,
      readOnly: req.readOnly,
      hostToolsOnly: strictToolFree ? false : req.hostToolsOnly,
      strictToolFree,
      scopedWorktree: strictToolFree ? false : req.scopedWorktree,
      permissionMode: req.permissionMode ?? DEFAULT_CLI_PERMISSION_MODE,
      inheritExternalMcp: Boolean(req.inheritExternalMcp),
      resumeSessionId: strictToolFree ? undefined : req.resumeSessionId,
      persistSession:
        strictToolFree || req.ephemeral === true ? false : req.persistSession,
      hostBridge: strictToolFree ? undefined : req.hostBridge,
      extraEnv: req.extraEnv,
      commandOverride: {executable, prefix},
    };
    const nextIdentity = JSON.stringify([
      executable,
      prefix,
      model,
      buildPersistentIdentity(spec),
      req.systemPrompt ?? '',
    ]);
    if (
      !this.session ||
      !this.session.isAlive ||
      nextIdentity !== this.identity
    ) {
      await this.close();
      this.session = new CodexAppServerSession(spec);
      this.identity = nextIdentity;
    }

    const imageArgs = buildCliImageArgs('codex', req.inputImages ?? []);
    const prompt = imageArgs.promptPrefix
      ? `${imageArgs.promptPrefix}\n\n${req.userPrompt.trim()}`
      : req.userPrompt.trim();

    const result = await this.session.runTurn({
      prompt,
      decisionDelta: req.decisionDelta,
      outputSchema: req.outputSchema,
      model: model || undefined,
      thinkingLevel: req.thinkingLevel,
      inputImages: req.inputImages,
      idleTimeoutMs: req.idleTimeoutMs ?? req.timeoutMs,
      hardCeilingMs: req.hardCeilingMs,
      workerClock: req.workerClock,
      signal: req.signal,
      onProgress: req.onProgress,
      onToolEvent: req.onToolEvent,
      onPlan: req.onPlan,
      hostPermission: req.hostPermission,
      onNativePrompt: req.onNativePrompt,
      onNativeImage: req.onNativeImage,
      onCommentary: req.onCommentary,
      onShellCalls: req.onShellCalls,
      onWebFetch: req.onWebFetch,
    });
    if (!result.ok) {
      await this.close();
    }
    return result;
  }
}

export async function invokeCodexAppServer(
  executable: string,
  prefix: string[],
  req: LocalCliInvokeRequest,
  model: string,
): Promise<LocalCliInvokeResult> {
  const session = req.decisionSession ?? new CodexDecisionSession();
  try {
    const invoke = () => session.invoke(executable, prefix, req, model);
    if (
      !req.scopedWorktree ||
      !req.readOnly ||
      req.persistSession !== false ||
      req.resumeSessionId ||
      req.decisionSession
    ) {
      return await invoke();
    }
    try {
      const result = await invoke();
      if (
        result.ok ||
        !codexThreadHasActiveWriter(result.stderr) ||
        req.signal?.aborted
      )
        return result;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !codexThreadHasActiveWriter(error.message) ||
        req.signal?.aborted
      )
        throw error;
    }
    await session.close();
    return await invoke();
  } finally {
    if (!req.decisionSession) {
      await session.close();
    }
  }
}
