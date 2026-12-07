import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import type {NativeProviderPrompt} from '../../../shared/native-provider-prompt.ts';
import {readProviderPlan} from '../../orchestration/conversation-plan.ts';
import {CodexNativeQuestions} from '../../providers/codex-native-questions.ts';
import {buildCliHostBridgeArgs} from '../../providers/host-control-plane-bridge.ts';
import {
  buildPersistentCliEnv,
  classifyCliExit,
  gracefulInterruptOrReap,
  NdjsonLineFramer,
} from '../../providers/jsonl-rpc-transport.ts';
import {resolveNormalizedModelLaunch} from '../../providers/agent-model-probe.ts';
import {
  getDiscoveredCli,
  type LocalCliInvokeResult,
} from '../../providers/local-cli-discovery.ts';
import {nativeProviderImages} from '../../providers/native-provider-images.ts';
import {
  forgetNativeProviderPrompt,
  registerNativeProviderPrompt,
} from '../../providers/native-provider-prompts.ts';
import {reapProcessTree} from '../../providers/process-tree-reap.ts';
import {ShellToolCalls} from '../../providers/shell-tool-trace.ts';
import {createStreamIdleWatchdog} from '../../providers/stream-idle-watchdog.ts';
import {nodeExecutable} from '../../verification/sandbox/node-host.ts';
import {
  buildPersistentIdentity,
  type PersistentCliHandle,
  type PersistentCliLaunchSpec,
  type PersistentCliTurnRequest,
  type PersistentTurnContextUsage,
} from './persistent-cli-types.ts';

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

interface PendingCodexApproval {
  readonly rpcId: string | number;
  readonly prompt: NativeProviderPrompt;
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
  readonly questions?: CodexNativeQuestions;
  readonly pendingApprovals: Map<string, PendingCodexApproval>;
  readonly toolStarts: Map<string, number>;
  turnId: string;
  finalText: string;
  streamedText: string;
  commentary: boolean;
  commentarySerial: number;
  lastSummaryPart?: string;
  hasNativeImage: boolean;
  settled: boolean;
}

const CODEX_RPC_TIMEOUT_MS = 25_000;
const CODEX_APPROVAL_TIMEOUT_MS = 90_000;

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function codexEffortFromThinking(thinkingLevel: string | undefined): string {
  if (thinkingLevel === 'off') return 'minimal';
  if (thinkingLevel === 'max') return 'xhigh';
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

function readCodexToolMeta(item: Record<string, unknown>): {
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly output: string;
  readonly ok: boolean;
} | null {
  const itemType = typeof item.type === 'string' ? item.type : '';
  if (itemType === 'commandExecution') {
    const command = typeof item.command === 'string' ? item.command : '';
    const exitCode = typeof item.exitCode === 'number' ? item.exitCode : 0;
    const output =
      typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '';
    return {
      toolName: 'Bash',
      args: {command},
      output,
      ok: exitCode === 0 && item.status !== 'failed',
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
  if (itemType === 'fileChange') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const firstPath =
      changes.length > 0 && typeof asObj(changes[0]).path === 'string'
        ? String(asObj(changes[0]).path)
        : '';
    return {
      toolName: 'Edit',
      args: firstPath ? {path: firstPath} : {},
      output:
        changes.length > 0
          ? changes
              .map(c => String(asObj(c).path ?? ''))
              .filter(Boolean)
              .join(', ')
          : '',
      ok: item.status !== 'failed',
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
 * Persistent `codex app-server --listen stdio://` session handle.
 * Keeps the Codex process and thread alive across turns, preserves user
 * `config.toml` MCP servers while overlaying the Harnessless host bridge,
 * supports live `turn/steer`, graceful `turn/interrupt`, interactive approvals
 * and user questions, and clean fallback when `app-server` is unsupported.
 */
export class CodexPersistentSession implements PersistentCliHandle {
  readonly cliId = 'codex' as const;
  readonly key: string;
  readonly identity: string;

  private readonly spec: PersistentCliLaunchSpec;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly framer: NdjsonLineFramer;
  private readonly pendingRequests = new Map<number, PendingRpcRequest>();

  private nextRequestId = 1;
  private initializedPromise: Promise<void> | null = null;
  private threadId = '';
  private currentModel: string;
  private lastTurnId = '';
  private activeTurn: ActiveCodexTurn | null = null;
  private _lastUsedAt = Date.now();
  private closed = false;
  private stderrTail = '';
  private spawnError: Error | null = null;

  constructor(spec: PersistentCliLaunchSpec) {
    this.spec = spec;
    this.key = spec.key;
    this.identity = buildPersistentIdentity(spec);
    this.currentModel = spec.model?.trim() ?? '';

    const cli = getDiscoveredCli('codex');
    if (!cli?.available || (!cli.directNodeEntry && !cli.resolvedPath)) {
      throw new Error('Codex CLI is not available on this machine.');
    }

    const args: string[] = cli.directNodeEntry ? [cli.directNodeEntry] : [];
    args.push('app-server', '--listen', 'stdio://');
    args.push('-c', 'notify=[]');
    args.push('--enable', 'default_mode_request_user_input');

    const hostBridgeArgs = buildCliHostBridgeArgs('codex', spec.hostBridge);
    if (hostBridgeArgs.length > 0) {
      args.push(...hostBridgeArgs);
    }

    const exe = cli.directNodeEntry ? nodeExecutable() : cli.resolvedPath!;
    this.child = spawn(exe, args, {
      cwd: spec.cwd,
      env: buildPersistentCliEnv(spec.extraEnv),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
      shell:
        !cli.directNodeEntry &&
        process.platform === 'win32' &&
        /\.(cmd|bat)$/i.test(exe),
    });

    this.framer = new NdjsonLineFramer({
      onRecord: record => this.handleRecord(record),
    });

    this.child.stdout.on('data', (chunk: Buffer) => {
      this.activeTurn?.watchdog.touch();
      this.framer.push(chunk);
    });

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

  private async ensureInitialized(modelOverride?: string): Promise<void> {
    if (this.threadId) return;
    if (!this.initializedPromise) {
      this.initializedPromise = (async () => {
        try {
          await this.request('initialize', {
            clientInfo: {
              name: 'harnessless',
              title: 'Harnessless',
              version: '1.0.0',
            },
            capabilities: {
              experimentalApi: true,
              extensions: {'openai/standard-form-input': {}},
            },
          });
          this.writeFrame({method: 'initialized'});

          const requestedModel = modelOverride?.trim() || this.currentModel;
          const openMethod = this.spec.resumeSessionId
            ? 'thread/resume'
            : 'thread/start';
          const openResult = await this.request(openMethod, {
            ...(this.spec.resumeSessionId
              ? {threadId: this.spec.resumeSessionId}
              : {ephemeral: this.spec.persistSession === false}),
            ...(requestedModel ? {model: requestedModel} : {}),
            cwd: this.spec.cwd,
            ...(this.spec.systemPrompt?.trim()
              ? {developerInstructions: this.spec.systemPrompt.trim()}
              : {}),
            ...(this.spec.readOnly ? {sandbox: 'read-only'} : {}),
          });
          const thread = asObj(openResult.thread);
          const openedId = typeof thread.id === 'string' ? thread.id : '';
          if (!openedId) {
            throw new Error('Codex app-server did not return a thread ID.');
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

  async runTurn(req: PersistentCliTurnRequest): Promise<LocalCliInvokeResult> {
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

    await this.ensureInitialized(req.model);

    const normalized = resolveNormalizedModelLaunch(
      'codex',
      req.model?.trim() || this.currentModel,
      req.thinkingLevel,
    );
    const effort = codexEffortFromThinking(normalized.thinkingLevel);

    return await new Promise<LocalCliInvokeResult>(resolve => {
      let resolveSettled!: () => void;
      const settledPromise = new Promise<void>(r => {
        resolveSettled = r;
      });

      const idleTimeoutMs = req.idleTimeoutMs ?? 180_000;
      const hardCeilingMs =
        req.hardCeilingMs ?? Math.max(idleTimeoutMs * 4, 1_200_000);
      const shellCalls = new ShellToolCalls(req.onShellCalls);
      const pendingApprovals = new Map<string, PendingCodexApproval>();

      const clearApprovals = (): void => {
        for (const [key, entry] of pendingApprovals.entries()) {
          clearTimeout(entry.timer);
          pendingApprovals.delete(key);
          forgetNativeProviderPrompt(entry.prompt.id);
          this.writeFrame({id: entry.rpcId, result: {decision: 'decline'}});
          req.onNativePrompt?.({...entry.prompt, status: 'worker-ended'});
        }
      };

      const finishTurn = (opts: {
        readonly error?: string;
        readonly timedOut?: boolean;
        readonly aborted?: boolean;
      }): void => {
        const turn = this.activeTurn;
        if (!turn || turn.settled) return;
        turn.settled = true;
        turn.watchdog.dispose();
        turn.questions?.close();
        clearApprovals();
        if (turn.turnId) this.lastTurnId = turn.turnId;
        shellCalls.settleOrphanedCalls(
          opts.error || 'Codex closed this turn before a shell result arrived.',
        );
        this.activeTurn = null;
        this._lastUsedAt = Date.now();
        turn.resolveSettled();

        const finalOutput = (turn.finalText || turn.streamedText).trim();
        resolve({
          ok: !opts.error && (Boolean(finalOutput) || turn.hasNativeImage),
          cliId: 'codex',
          model: this.currentModel || req.model || '',
          text: finalOutput,
          stderr: opts.error ?? '',
          durationMs: Date.now() - turn.startedAt,
          exitCode: opts.error ? null : 0,
          timedOut: Boolean(opts.timedOut),
          ...(opts.aborted ? {aborted: true} : {}),
          ...(turn.hasNativeImage ? {hasNativeImage: true} : {}),
          ...(this.threadId ? {providerSessionId: this.threadId} : {}),
          ...(shellCalls.calls.size
            ? {
                toolTraces: [...shellCalls.calls.values()].map(call => ({
                  callId: call.id,
                  toolName: call.toolName,
                  shell: call.shell,
                  summary:
                    call.shell.description ||
                    call.shell.command ||
                    call.toolName,
                  ok: call.state === 'done',
                })),
              }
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
              ? `Codex app-server idle timeout after ${idleTimeoutMs}ms`
              : `Codex app-server hard ceiling exceeded after ${hardCeilingMs}ms`;
          void this.interrupt(1_500);
          finishTurn({error: msg, timedOut: true});
        },
        onAbort: () => {
          void this.interrupt(2_500);
          finishTurn({error: 'Aborted', aborted: true});
        },
      });

      const questions = req.onNativePrompt
        ? new CodexNativeQuestions(req.onNativePrompt, waiting => {
            if (waiting) watchdog.pause();
            else if (this.activeTurn && !this.activeTurn.settled) {
              watchdog.resume();
            }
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
        questions,
        pendingApprovals,
        toolStarts: new Map(),
        turnId: '',
        finalText: '',
        streamedText: '',
        commentary: false,
        commentarySerial: 0,
        hasNativeImage: false,
        settled: false,
      };

      void this.request('turn/start', {
        threadId: this.threadId,
        ...(req.model?.trim() ? {model: req.model.trim()} : {}),
        effort,
        summary: 'auto',
        input: buildCodexTurnInput(req.prompt, req.inputImages),
      })
        .then(result => {
          const turn = this.activeTurn;
          if (!turn || turn.settled) return;
          const startedId = asObj(result.turn).id;
          if (typeof startedId === 'string' && startedId) {
            turn.turnId = startedId;
          }
        })
        .catch(error => {
          finishTurn({
            error: error instanceof Error ? error.message : String(error),
          });
        });
    });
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
          return code === -32600;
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
    const turn = this.activeTurn;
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

    if (
      method === 'item/commandExecution/requestApproval' ||
      method === 'item/fileChange/requestApproval'
    ) {
      if (!turn || turn.settled) {
        this.writeFrame({id: rpcId, result: {decision: 'decline'}});
        return;
      }
      if (!turn.req.onNativePrompt) {
        this.writeFrame({
          id: rpcId,
          result: {decision: this.spec.readOnly ? 'decline' : 'accept'},
        });
        return;
      }

      const promptId = randomUUID();
      const key = String(rpcId);
      const isCommand = method === 'item/commandExecution/requestApproval';
      const command =
        typeof params.command === 'string'
          ? params.command
          : typeof asObj(params.parsedCmd).command === 'string'
            ? String(asObj(params.parsedCmd).command)
            : '';
      const reason =
        typeof params.reason === 'string' ? params.reason : undefined;
      const prompt: NativeProviderPrompt = {
        provider: 'codex',
        id: promptId,
        sessionId: this.threadId || undefined,
        toolName: isCommand ? 'Bash' : 'Edit',
        title: isCommand
          ? command
            ? `允许执行命令: ${command.slice(0, 120)}`
            : '允许 Codex 执行命令'
          : '允许 Codex 修改工作区文件',
        detail: reason || command || undefined,
        status: 'pending',
        questions: [],
      };

      const timer = setTimeout(() => {
        const active = turn.pendingApprovals.get(key);
        if (!active) return;
        turn.pendingApprovals.delete(key);
        forgetNativeProviderPrompt(active.prompt.id);
        if (turn.pendingApprovals.size === 0 && !turn.settled) {
          turn.watchdog.resume();
        }
        this.writeFrame({id: active.rpcId, result: {decision: 'decline'}});
        turn.req.onNativePrompt?.({...active.prompt, status: 'expired'});
      }, CODEX_APPROVAL_TIMEOUT_MS);
      timer.unref?.();

      turn.pendingApprovals.set(key, {rpcId, prompt, timer});
      turn.watchdog.pause();

      registerNativeProviderPrompt(promptId, answer => {
        const active = turn.pendingApprovals.get(key);
        if (!active) return;
        clearTimeout(active.timer);
        turn.pendingApprovals.delete(key);
        forgetNativeProviderPrompt(active.prompt.id);
        if (turn.pendingApprovals.size === 0 && !turn.settled) {
          turn.watchdog.resume();
        }
        const decision = answer.action === 'allow' ? 'accept' : 'decline';
        this.writeFrame({id: active.rpcId, result: {decision}});
        turn.req.onNativePrompt?.({
          ...active.prompt,
          status: 'answered',
          decision: answer.action === 'allow' ? 'allow' : 'deny',
        });
      });

      turn.req.onNativePrompt(prompt);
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
        const key = String(reqId);
        const approval = turn.pendingApprovals.get(key);
        if (approval) {
          clearTimeout(approval.timer);
          turn.pendingApprovals.delete(key);
          forgetNativeProviderPrompt(approval.prompt.id);
          turn.req.onNativePrompt?.({...approval.prompt, status: 'cancelled'});
        }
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
    if (incomingTurnId) {
      turn.turnId = incomingTurnId;
    }

    if (method === 'thread/tokenUsage/updated') {
      const total = asObj(params.tokenUsage ?? params.usage);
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
        contextWindow:
          typeof total.modelContextWindow === 'number'
            ? total.modelContextWindow
            : undefined,
      };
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

      if (method === 'item/completed' && turn.req.onNativeImage) {
        for (const image of nativeProviderImages(
          'codex',
          {type: 'item.completed', item},
          this.spec.cwd,
          this.threadId,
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
      const finalOutput = (turn.finalText || turn.streamedText).trim();
      const failed =
        !interrupted &&
        (status === 'failed' || (!finalOutput && !turn.hasNativeImage));

      const done = this.activeTurn;
      if (!done || done.settled) return;
      done.settled = true;
      done.watchdog.dispose();
      done.questions?.close();
      for (const [key, entry] of done.pendingApprovals.entries()) {
        clearTimeout(entry.timer);
        done.pendingApprovals.delete(key);
        forgetNativeProviderPrompt(entry.prompt.id);
        this.writeFrame({id: entry.rpcId, result: {decision: 'decline'}});
      }
      if (done.turnId) this.lastTurnId = done.turnId;
      done.shellCalls.settleOrphanedCalls(
        errMsg || 'Codex closed this turn before a shell result arrived.',
      );
      this.activeTurn = null;
      this._lastUsedAt = Date.now();
      done.resolveSettled();

      done.settle({
        ok: !failed && !interrupted,
        cliId: 'codex',
        model: this.currentModel || done.req.model || '',
        text: finalOutput,
        stderr: interrupted
          ? 'Aborted'
          : failed
            ? errMsg || 'Codex turn failed without a final response.'
            : '',
        durationMs: Date.now() - done.startedAt,
        exitCode: failed || interrupted ? null : 0,
        timedOut: false,
        ...(interrupted ? {aborted: true} : {}),
        ...(done.hasNativeImage ? {hasNativeImage: true} : {}),
        ...(this.threadId ? {providerSessionId: this.threadId} : {}),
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
      for (const [key, entry] of turn.pendingApprovals.entries()) {
        clearTimeout(entry.timer);
        turn.pendingApprovals.delete(key);
        forgetNativeProviderPrompt(entry.prompt.id);
      }
      this.activeTurn = null;
      turn.resolveSettled();
      turn.settle({
        ok: false,
        cliId: 'codex',
        model: this.currentModel,
        text: (turn.finalText || turn.streamedText).trim(),
        stderr: classified.detail,
        durationMs: Date.now() - turn.startedAt,
        exitCode: code,
        timedOut: false,
      });
    }
  }
}
