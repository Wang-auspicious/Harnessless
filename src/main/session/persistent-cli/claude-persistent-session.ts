import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {getNativeCliHistoryCapabilities} from '../../../shared/cli-history-capabilities.ts';
import {
  DEFAULT_CLI_PERMISSION_MODE,
  type CliPermissionMode,
} from '../../../shared/cli-permission-mode.ts';
import {
  claudeNativePermissionMode,
  cliMcpIsolationArgs,
  cliPermissionLaunchArgs,
} from '../../../shared/cli-permission-support.ts';
import {ClaudePlanStream} from '../../orchestration/conversation-plan.ts';
import {ClaudeNativePrompts} from '../../providers/claude-native-prompts.ts';
import {
  buildCliHostBridgeArgs,
  buildCliImageArgs,
} from '../../providers/host-control-plane-bridge.ts';
import {
  buildPersistentCliEnv,
  classifyCliExit,
  extractOversizedJsonRpcEnvelope,
  gracefulInterruptOrReap,
  NdjsonLineFramer,
} from '../../providers/jsonl-rpc-transport.ts';
import {resolveNormalizedModelLaunch} from '../../providers/agent-model-probe.ts';
import {
  getDiscoveredCli,
  type LocalCliInvokeResult,
} from '../../providers/local-cli-discovery.ts';
import {nativeProviderImages} from '../../providers/native-provider-images.ts';
import {reapProcessTree} from '../../providers/process-tree-reap.ts';
import {ShellToolCalls} from '../../providers/shell-tool-trace.ts';
import {createStreamIdleWatchdog} from '../../providers/stream-idle-watchdog.ts';
import {WebFetchReceipts} from '../../providers/web-fetch-receipts.ts';
import {nodeExecutable} from '../../verification/sandbox/node-host.ts';
import {
  buildPersistentIdentity,
  type PersistentCliHandle,
  type PersistentCliLaunchSpec,
  type PersistentCliTurnRequest,
  type PersistentTurnContextUsage,
} from './persistent-cli-types.ts';

interface ActiveClaudeTurn {
  readonly req: PersistentCliTurnRequest;
  readonly startedAt: number;
  readonly settle: (result: LocalCliInvokeResult) => void;
  readonly settledPromise: Promise<void>;
  readonly resolveSettled: () => void;
  readonly watchdog: ReturnType<typeof createStreamIdleWatchdog>;
  readonly shellCalls: ShellToolCalls;
  readonly webFetch: WebFetchReceipts;
  readonly planStream: ClaudePlanStream;
  readonly nativePrompts?: ClaudeNativePrompts;
  readonly toolStarts: Map<string, {startedAt: number; toolName: string}>;
  streamedText: string;
  streamedThinking: string;
  resultText: string;
  attestedModel?: string;
  hasNativeImage: boolean;
  settled: boolean;
}

const READ_ONLY_CLAUDE_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'WebFetch',
  'WebSearch',
  'TodoWrite',
  'TaskList',
  'TaskGet',
]);

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part => {
      const obj = asObj(part);
      return typeof obj.text === 'string' ? obj.text : '';
    })
    .filter(Boolean)
    .join('\n');
}

function readClaudeUsage(raw: unknown): PersistentTurnContextUsage | undefined {
  const obj = asObj(raw);
  const inputTokens =
    typeof obj.input_tokens === 'number' ? obj.input_tokens : undefined;
  const outputTokens =
    typeof obj.output_tokens === 'number' ? obj.output_tokens : undefined;
  const cacheReadTokens =
    typeof obj.cache_read_input_tokens === 'number'
      ? obj.cache_read_input_tokens
      : undefined;
  const cacheWriteTokens =
    typeof obj.cache_creation_input_tokens === 'number'
      ? obj.cache_creation_input_tokens
      : undefined;
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined
  ) {
    return undefined;
  }
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
}

/**
 * Persistent bidirectional `claude --print --input-format stream-json --output-format stream-json`
 * session handle.
 * Keeps Claude warm across turns without cold-starting, preserves all native
 * Claude tools while overlaying `--mcp-config`, auto-falls back if org managed
 * settings refuse `--mcp-config`, supports live steer, graceful control_request
 * interrupts, and interactive/policy-based `can_use_tool` handling.
 */
export class ClaudePersistentSession implements PersistentCliHandle {
  readonly cliId = 'claude' as const;
  readonly key: string;
  identity: string;
  readonly capabilities = getNativeCliHistoryCapabilities('claude');

  private readonly spec: PersistentCliLaunchSpec;
  private child: ChildProcessWithoutNullStreams;
  private framer: NdjsonLineFramer;
  private currentModel: string;
  private currentPermissionMode: CliPermissionMode;
  private readonly pendingControlResponses = new Map<
    string,
    {
      readonly resolve: (ok: boolean) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();
  private _providerSessionId: string | undefined;
  private activeTurn: ActiveClaudeTurn | null = null;
  private _lastUsedAt = Date.now();
  private closed = false;
  private mcpConfigRefused = false;
  private stderrTail = '';
  private spawnError: Error | null = null;

  constructor(spec: PersistentCliLaunchSpec) {
    this.spec = spec;
    this.key = spec.key;
    this.identity = buildPersistentIdentity(spec);
    this.currentModel = spec.model?.trim() ?? '';
    this.currentPermissionMode =
      spec.permissionMode ?? DEFAULT_CLI_PERMISSION_MODE;
    this._providerSessionId = spec.resumeSessionId;

    this.framer = this.createFramer();
    this.child = this.spawnClaudeProcess(true);
  }

  private createFramer(): NdjsonLineFramer {
    return new NdjsonLineFramer({
      onRecord: record => this.handleRecord(record),
      onOversizedLine: info => {
        const envelope = extractOversizedJsonRpcEnvelope(info.prefix);
        const turn = this.activeTurn;
        if (envelope.type === 'result' && turn && !turn.settled) {
          turn.settled = true;
          turn.watchdog.dispose();
          turn.nativePrompts?.close();
          turn.shellCalls.settleOrphanedCalls(
            'Claude closed turn with oversized result frame.',
          );
          this.activeTurn = null;
          this._lastUsedAt = Date.now();
          turn.resolveSettled();
          const fallbackText = turn.resultText || turn.streamedText;
          turn.settle({
            ok: fallbackText.trim().length > 0,
            cliId: 'claude',
            model: this.currentModel,
            text: fallbackText.trim(),
            stderr: `Oversized result frame skipped (${info.observedBytes} bytes > ${info.maxLineBytes} limit).`,
            durationMs: Date.now() - turn.startedAt,
            exitCode: 0,
            timedOut: false,
          });
        }
      },
      onDeepJsonLine: () => {
        // Skip pathologically deep non-critical JSON frames without tearing down session.
      },
    });
  }

  private spawnClaudeProcess(
    includeMcpConfig: boolean,
  ): ChildProcessWithoutNullStreams {
    const cli = getDiscoveredCli('claude');
    if (!cli?.available || (!cli.directNodeEntry && !cli.resolvedPath)) {
      throw new Error('Claude CLI is not available on this machine.');
    }

    const normalized = resolveNormalizedModelLaunch(
      'claude',
      this.currentModel,
      this.spec.thinkingLevel,
    );

    const args: string[] = cli.directNodeEntry ? [cli.directNodeEntry] : [];
    const effectiveMode =
      this.currentPermissionMode ??
      this.spec.permissionMode ??
      DEFAULT_CLI_PERMISSION_MODE;
    const permissionArgs = cliPermissionLaunchArgs('claude', effectiveMode);
    const allowLiveBypassArg =
      effectiveMode !== 'full-access' && !this.spec.readOnly
        ? ['--allow-dangerously-skip-permissions']
        : [];
    const mcpIsolationArgs = cliMcpIsolationArgs(
      'claude',
      Boolean(this.spec.inheritExternalMcp),
    );
    args.push(
      '--print',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      ...allowLiveBypassArg,
      ...permissionArgs,
      ...mcpIsolationArgs,
    );
    if (this.currentModel) {
      args.push('--model', this.currentModel);
    }
    if (
      normalized.thinkingLevel &&
      normalized.thinkingLevel !== 'off' &&
      normalized.thinkingLevel !== 'minimal'
    ) {
      args.push('--effort', normalized.thinkingLevel);
    }
    if (this._providerSessionId) {
      args.push('--resume', this._providerSessionId);
    }
    if (this.spec.systemPrompt?.trim()) {
      args.push('--append-system-prompt', this.spec.systemPrompt.trim());
    }
    if (includeMcpConfig) {
      const bridgeArgs = buildCliHostBridgeArgs('claude', this.spec.hostBridge);
      if (bridgeArgs.length > 0) {
        args.push(...bridgeArgs);
      }
    }

    const exe = cli.directNodeEntry ? nodeExecutable() : cli.resolvedPath!;
    const child = spawn(exe, args, {
      cwd: this.spec.cwd,
      env: buildPersistentCliEnv(this.spec.extraEnv),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
      shell:
        !cli.directNodeEntry &&
        process.platform === 'win32' &&
        /\.(cmd|bat)$/i.test(exe),
    });

    child.stdout.on('data', (chunk: Buffer) => {
      this.activeTurn?.watchdog.touch();
      this.framer.push(chunk);
    });

    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-2400);
    });

    child.stdin.on('error', err => {
      this.handleProcessExit(child, null, null, err);
    });

    child.once('error', err => {
      this.spawnError = err;
      this.handleProcessExit(child, null, null, err);
    });

    child.once('close', (code, signal) => {
      this.framer.flush();
      this.handleProcessExit(child, code, signal, this.spawnError);
    });

    return child;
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
    return this._providerSessionId;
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

  private writeRawLine(line: string): boolean {
    if (!this.isAlive) return false;
    try {
      this.child.stdin.write(line);
      return true;
    } catch {
      return false;
    }
  }

  private buildUserFrame(
    prompt: string,
    inputImages?: PersistentCliTurnRequest['inputImages'],
  ): Record<string, unknown> {
    const imgArgs = buildCliImageArgs('claude', inputImages ?? []);
    const text = imgArgs.promptPrefix
      ? `${imgArgs.promptPrefix}\n\n${prompt.trim()}`
      : prompt.trim();
    const content: unknown =
      imgArgs.claudeContentBlocks.length > 0
        ? [...imgArgs.claudeContentBlocks, {type: 'text', text}]
        : text;
    return {
      type: 'user',
      message: {role: 'user', content},
      ...(this._providerSessionId ? {session_id: this._providerSessionId} : {}),
    };
  }

  async runTurn(req: PersistentCliTurnRequest): Promise<LocalCliInvokeResult> {
    if (!this.isAlive) {
      throw new Error('Claude persistent stream-json process is not alive.');
    }
    if (this.activeTurn && !this.activeTurn.settled) {
      throw new Error('Claude persistent session already has an active turn.');
    }

    this._lastUsedAt = Date.now();
    const startedAt = Date.now();

    if (req.signal?.aborted) {
      return {
        ok: false,
        cliId: 'claude',
        model: this.currentModel,
        text: '',
        stderr: 'Aborted',
        durationMs: 0,
        exitCode: null,
        timedOut: false,
        aborted: true,
      };
    }

    const requestedMode = req.permissionMode;
    if (requestedMode && requestedMode !== this.currentPermissionMode) {
      await this.setPermissionMode(requestedMode);
    }

    const requestedModel = req.model?.trim();
    if (requestedModel && requestedModel !== this.currentModel) {
      this.writeFrame({
        type: 'control_request',
        request_id: randomUUID(),
        request: {subtype: 'set_model', model: requestedModel},
      });
      this.currentModel = requestedModel;
    }

    return await new Promise<LocalCliInvokeResult>(resolve => {
      let resolveSettled!: () => void;
      const settledPromise = new Promise<void>(r => {
        resolveSettled = r;
      });

      const idleTimeoutMs = req.idleTimeoutMs ?? 180_000;
      const hardCeilingMs =
        req.hardCeilingMs ?? Math.max(idleTimeoutMs * 4, 1_200_000);
      const shellCalls = new ShellToolCalls(req.onShellCalls);
      const webFetch = new WebFetchReceipts(req.onWebFetch);
      const planStream = new ClaudePlanStream();

      const finishTurn = (opts: {
        readonly error?: string;
        readonly timedOut?: boolean;
        readonly aborted?: boolean;
      }): void => {
        const turn = this.activeTurn;
        if (!turn || turn.settled) return;
        turn.settled = true;
        turn.watchdog.dispose();
        turn.nativePrompts?.close();
        this.activeTurn = null;
        this._lastUsedAt = Date.now();
        turn.resolveSettled();

        const finalOutput = (turn.resultText || turn.streamedText).trim();
        resolve({
          ok: !opts.error && (Boolean(finalOutput) || turn.hasNativeImage),
          cliId: 'claude',
          model: this.currentModel || req.model || '',
          text: finalOutput,
          stderr: opts.error ?? '',
          durationMs: Date.now() - turn.startedAt,
          exitCode: opts.error ? null : 0,
          timedOut: Boolean(opts.timedOut),
          ...(opts.aborted ? {aborted: true} : {}),
          ...(turn.hasNativeImage ? {hasNativeImage: true} : {}),
          ...(this._providerSessionId
            ? {providerSessionId: this._providerSessionId}
            : {}),
        });
      };

      const watchdog = createStreamIdleWatchdog({
        idleTimeoutMs,
        hardCeilingMs,
        signal: req.signal,
        onTimeout: reason => {
          const msg =
            reason === 'idle_timeout'
              ? `Claude stream-json idle timeout after ${idleTimeoutMs}ms`
              : `Claude stream-json hard ceiling exceeded after ${hardCeilingMs}ms`;
          void this.interrupt(1_500);
          finishTurn({error: msg, timedOut: true});
        },
        onAbort: () => {
          void this.interrupt(2_500);
          finishTurn({error: 'Aborted', aborted: true});
        },
      });

      const nativePrompts = req.onNativePrompt
        ? new ClaudeNativePrompts(
            line => this.writeRawLine(line),
            req.onNativePrompt,
            waiting => {
              if (waiting) watchdog.pause();
              else if (this.activeTurn && !this.activeTurn.settled) {
                watchdog.resume();
              }
            },
          )
        : undefined;

      this.activeTurn = {
        req,
        startedAt,
        settle: resolve,
        settledPromise,
        resolveSettled,
        watchdog,
        shellCalls,
        webFetch,
        planStream,
        nativePrompts,
        toolStarts: new Map(),
        streamedText: '',
        streamedThinking: '',
        resultText: '',
        hasNativeImage: false,
        settled: false,
      };

      const wrote = this.writeFrame(
        this.buildUserFrame(req.prompt, req.inputImages),
      );
      if (!wrote) {
        finishTurn({error: 'Failed to write prompt to Claude stream-json.'});
      } else {
        req.onSteerReady?.();
      }
    });
  }

  async steer(text: string): Promise<boolean> {
    const trimmed = text.trim();
    if (!trimmed || !this.isAlive || !this.isRunning) return false;
    this._lastUsedAt = Date.now();
    return this.writeFrame(this.buildUserFrame(trimmed));
  }

  async interrupt(graceMs = 2_500): Promise<'graceful' | 'reaped' | 'idle'> {
    const turn = this.activeTurn;
    if (!turn || turn.settled) return 'idle';
    const outcome = await gracefulInterruptOrReap({
      child: this.child,
      graceMs,
      waitSettled: turn.settledPromise,
      sendInterrupt: () =>
        this.writeFrame({
          type: 'control_request',
          request_id: randomUUID(),
          request: {subtype: 'interrupt'},
        }),
    });
    if (outcome === 'reaped') {
      this.closed = true;
    }
    return outcome;
  }

  async setPermissionMode(mode: CliPermissionMode): Promise<boolean> {
    if (!this.isAlive) return false;
    if (mode === this.currentPermissionMode) return true;
    const requestId = randomUUID();
    const nativeMode = claudeNativePermissionMode(mode);
    const sent = this.writeFrame({
      type: 'control_request',
      request_id: requestId,
      request: {subtype: 'set_permission_mode', mode: nativeMode},
    });
    if (!sent) return false;
    const accepted = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => {
        this.pendingControlResponses.delete(requestId);
        resolve(false);
      }, 2_500);
      timer.unref?.();
      this.pendingControlResponses.set(requestId, {resolve, timer});
    });
    if (accepted) {
      this.currentPermissionMode = mode;
      this.identity = buildPersistentIdentity({
        ...this.spec,
        permissionMode: mode,
      });
    }
    return accepted;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pendingControlResponses.values()) {
      clearTimeout(pending.timer);
      pending.resolve(false);
    }
    this.pendingControlResponses.clear();
    if (this.activeTurn && !this.activeTurn.settled) {
      const turn = this.activeTurn;
      turn.settled = true;
      turn.watchdog.dispose();
      turn.nativePrompts?.close();
      turn.resolveSettled();
      this.activeTurn = null;
      turn.settle({
        ok: false,
        cliId: 'claude',
        model: this.currentModel,
        text: (turn.resultText || turn.streamedText).trim(),
        stderr: 'Claude persistent session closed',
        durationMs: Date.now() - turn.startedAt,
        exitCode: null,
        timedOut: false,
        aborted: true,
      });
    }
    await reapProcessTree(this.child, {timeoutMs: 2_000}).catch(() => false);
  }

  private handleAutonomousControlRequest(
    record: Record<string, unknown>,
  ): void {
    const requestId =
      typeof record.request_id === 'string' ? record.request_id : '';
    if (!requestId) return;
    const reqObj = asObj(record.request);
    const subtype = typeof reqObj.subtype === 'string' ? reqObj.subtype : '';

    if (subtype === 'elicitation') {
      this.writeFrame({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: requestId,
          response: {action: 'cancel'},
        },
      });
      return;
    }

    if (subtype === 'can_use_tool') {
      const toolName =
        typeof reqObj.tool_name === 'string' ? reqObj.tool_name : '';
      const toolUseId =
        typeof reqObj.tool_use_id === 'string' ? reqObj.tool_use_id : undefined;
      const allow =
        toolName !== 'AskUserQuestion' &&
        (!this.spec.readOnly || READ_ONLY_CLAUDE_TOOLS.has(toolName));
      this.writeFrame({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: requestId,
          response: allow
            ? {
                behavior: 'allow',
                updatedInput: asObj(reqObj.input),
                ...(toolUseId ? {toolUseID: toolUseId} : {}),
              }
            : {
                behavior: 'deny',
                message:
                  toolName === 'AskUserQuestion'
                    ? 'Interactive question prompt is not attached for this session.'
                    : `Tool ${toolName} is blocked in read-only mode.`,
                ...(toolUseId ? {toolUseID: toolUseId} : {}),
              },
        },
      });
    }
  }

  private handleRecord(record: Record<string, unknown>): void {
    const type = typeof record.type === 'string' ? record.type : '';
    if (typeof record.session_id === 'string' && record.session_id) {
      this._providerSessionId = record.session_id;
    }

    if (type === 'control_response') {
      const resp = asObj(record.response);
      const reqId =
        typeof resp.request_id === 'string'
          ? resp.request_id
          : typeof record.request_id === 'string'
            ? record.request_id
            : '';
      const pending = reqId
        ? this.pendingControlResponses.get(reqId)
        : undefined;
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingControlResponses.delete(reqId);
        pending.resolve(resp.subtype !== 'error');
      }
      return;
    }

    const turn = this.activeTurn;
    if (type === 'control_request' || type === 'control_cancel_request') {
      if (turn?.nativePrompts) {
        turn.nativePrompts.observe(record, this._providerSessionId);
      } else if (type === 'control_request') {
        this.handleAutonomousControlRequest(record);
      }
      return;
    }

    if (!turn || turn.settled) return;

    turn.nativePrompts?.observe(record, this._providerSessionId);
    turn.shellCalls.observe(record);
    turn.webFetch.observe(record);

    if (turn.req.onNativeImage) {
      for (const img of nativeProviderImages(
        'claude',
        record,
        this.spec.cwd,
        this._providerSessionId,
      )) {
        turn.hasNativeImage = true;
        turn.req.onNativeImage(img);
      }
    }

    if (type === 'stream_event') {
      const event = asObj(record.event);
      const delta = asObj(event.delta);
      const deltaType = typeof delta.type === 'string' ? delta.type : '';
      if (
        deltaType === 'thinking_delta' &&
        typeof delta.thinking === 'string'
      ) {
        turn.streamedThinking += delta.thinking;
        turn.req.onProgress?.('summary', delta.thinking);
      } else if (deltaType === 'text_delta' && typeof delta.text === 'string') {
        turn.streamedText += delta.text;
        turn.req.onProgress?.('text', delta.text);
      }
      return;
    }

    if (type === 'assistant') {
      const msg = asObj(record.message);
      if (
        typeof msg.model === 'string' &&
        msg.model &&
        msg.model !== '<synthetic>'
      )
        turn.attestedModel = msg.model;
      const usage = readClaudeUsage(msg.usage);
      if (usage) turn.req.onContextUsage?.(usage);

      const content = Array.isArray(msg.content) ? msg.content : [];
      for (const rawBlock of content) {
        const block = asObj(rawBlock);
        const blockType = typeof block.type === 'string' ? block.type : '';
        if (blockType === 'thinking' && typeof block.thinking === 'string') {
          if (block.thinking.length > turn.streamedThinking.length) {
            const delta = block.thinking.slice(turn.streamedThinking.length);
            turn.streamedThinking = block.thinking;
            turn.req.onProgress?.('summary', delta);
          }
        } else if (blockType === 'text' && typeof block.text === 'string') {
          if (block.text.length > turn.streamedText.length) {
            const delta = block.text.slice(turn.streamedText.length);
            turn.streamedText = block.text;
            turn.req.onProgress?.('text', delta);
          }
        } else if (blockType === 'tool_use') {
          const callId = typeof block.id === 'string' ? block.id : randomUUID();
          const toolName = typeof block.name === 'string' ? block.name : 'tool';
          const input = asObj(block.input);
          turn.toolStarts.set(callId, {startedAt: Date.now(), toolName});
          turn.req.onToolEvent?.({
            phase: 'start',
            callId,
            toolName,
            args: input,
          });
        }
      }
      const plan = turn.planStream.observe(record);
      if (plan && turn.req.onPlan) {
        turn.req.onPlan(plan);
      }
      return;
    }

    if (type === 'user') {
      const msg = asObj(record.message);
      const content = Array.isArray(msg.content) ? msg.content : [];
      for (const rawBlock of content) {
        const block = asObj(rawBlock);
        if (
          block.type === 'tool_result' &&
          typeof block.tool_use_id === 'string'
        ) {
          const started = turn.toolStarts.get(block.tool_use_id);
          turn.toolStarts.delete(block.tool_use_id);
          turn.req.onToolEvent?.({
            phase: 'end',
            callId: block.tool_use_id,
            toolName: started?.toolName ?? 'tool',
            ok: block.is_error !== true,
            summary: extractTextFromContent(block.content).slice(0, 600),
          });
        }
      }
      const plan = turn.planStream.observe(record);
      if (plan && turn.req.onPlan) {
        turn.req.onPlan(plan);
      }
      return;
    }

    if (type === 'result') {
      const usage = readClaudeUsage(record.usage);
      if (usage) turn.req.onContextUsage?.(usage);
      if (typeof record.result === 'string' && record.result.trim()) {
        turn.resultText = record.result;
      }
      const isError = record.is_error === true;
      const done = this.activeTurn;
      if (!done || done.settled) return;
      done.settled = true;
      done.watchdog.dispose();
      done.nativePrompts?.close();
      this.activeTurn = null;
      this._lastUsedAt = Date.now();
      done.resolveSettled();

      const finalOutput = (done.resultText || done.streamedText).trim();
      done.settle({
        ok: !isError && (Boolean(finalOutput) || done.hasNativeImage),
        cliId: 'claude',
        model: this.currentModel || done.req.model || '',
        ...(!isError && done.attestedModel
          ? {attestedModel: done.attestedModel}
          : {}),
        text: finalOutput,
        stderr: isError
          ? typeof record.result === 'string'
            ? record.result
            : 'Claude turn returned an error result.'
          : '',
        durationMs: Date.now() - done.startedAt,
        exitCode: isError ? null : 0,
        timedOut: false,
        ...(done.hasNativeImage ? {hasNativeImage: true} : {}),
        ...(this._providerSessionId
          ? {providerSessionId: this._providerSessionId}
          : {}),
      });
    }
  }

  private handleProcessExit(
    exitedChild: ChildProcessWithoutNullStreams,
    code: number | null,
    signal: NodeJS.Signals | null,
    spawnError: Error | null,
  ): void {
    if (exitedChild !== this.child || this.closed) return;

    const classified = classifyCliExit({
      cliId: 'claude',
      exitCode: code,
      signal,
      spawnError,
      stderr: this.stderrTail,
    });

    if (
      classified.category === 'mcp_config_refused' &&
      !this.mcpConfigRefused &&
      this.spec.hostBridge?.claudeMcpConfigPath
    ) {
      this.mcpConfigRefused = true;
      this.stderrTail = '';
      this.spawnError = null;
      this.framer = this.createFramer();
      this.child = this.spawnClaudeProcess(false);
      if (this.activeTurn && !this.activeTurn.settled) {
        this.writeFrame(
          this.buildUserFrame(
            this.activeTurn.req.prompt,
            this.activeTurn.req.inputImages,
          ),
        );
      }
      return;
    }

    this.closed = true;
    if (this.activeTurn && !this.activeTurn.settled) {
      const turn = this.activeTurn;
      turn.settled = true;
      turn.watchdog.dispose();
      turn.nativePrompts?.close();
      this.activeTurn = null;
      turn.resolveSettled();
      turn.settle({
        ok: false,
        cliId: 'claude',
        model: this.currentModel,
        text: (turn.resultText || turn.streamedText).trim(),
        stderr: classified.detail,
        durationMs: Date.now() - turn.startedAt,
        exitCode: code,
        timedOut: false,
      });
    }
  }
}
