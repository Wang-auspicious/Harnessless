import {
  nativeAttempt,
  recordNativeInput,
} from '../../providers/native-usage.ts';
import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {nodeExecutable} from '../../verification/sandbox/node-host.ts';
import {
  buildPersistentCliEnv,
  classifyCliExit,
  gracefulInterruptOrReap,
  NdjsonLineFramer,
} from '../../providers/jsonl-rpc-transport.ts';
import {buildCliHostBridgeArgs} from '../../providers/host-control-plane-bridge.ts';
import {ensurePiShellDescriptionExtension} from '../../providers/pi-shell-description-extension.ts';
import {resolveNormalizedModelLaunch} from '../../providers/agent-model-probe.ts';
import {
  getDiscoveredCli,
  piAssistantOutcome,
  type LocalCliInvokeResult,
} from '../../providers/local-cli-discovery.ts';
import {reapProcessTree} from '../../providers/process-tree-reap.ts';
import {createStreamIdleWatchdog} from '../../providers/stream-idle-watchdog.ts';
import {
  extractPiSkippedEvent,
  PiExtensionDialogBridge,
} from './pi-extension-dialogs.ts';
import {
  buildPersistentIdentity,
  type NativeForkOutcome,
  type NativeRewindOutcome,
  type PersistentCliHandle,
  type PersistentCliLaunchSpec,
  type PersistentCliTurnRequest,
  type PersistentTurnContextUsage,
} from './persistent-cli-types.ts';
import {getNativeCliHistoryCapabilities} from '../../../shared/cli-history-capabilities.ts';

interface PendingRpcReply {
  readonly command: string;
  readonly resolve: (frame: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface ActivePiTurn {
  readonly req: PersistentCliTurnRequest;
  readonly startedAt: number;
  readonly settle: (result: LocalCliInvokeResult) => void;
  readonly settledPromise: Promise<void>;
  readonly resolveSettled: () => void;
  readonly watchdog: ReturnType<typeof createStreamIdleWatchdog>;
  readonly toolStarts: Map<string, number>;
  text: string;
  thinking: string;
  lastError: string;
  modelError?: string;
  attestedModel?: string;
  usage?: PersistentTurnContextUsage;
  measured?: NonNullable<LocalCliInvokeResult['measured']>;
  started: boolean;
  settled: boolean;
}

const PI_RPC_COMMAND_TIMEOUT_MS = 30_000;
const PI_RPC_PROMPT_TIMEOUT_MS = 60_000;
const PI_READ_ONLY_TOOLS = 'read,grep,find,ls';

function splitProviderAndModel(model: string): {
  readonly provider?: string;
  readonly modelId: string;
} {
  const trimmed = model.trim();
  const slash = trimmed.indexOf('/');
  if (slash > 0 && slash < trimmed.length - 1) {
    return {
      provider: trimmed.slice(0, slash),
      modelId: trimmed.slice(slash + 1),
    };
  }
  return {modelId: trimmed};
}

function extractPiToolResultText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (!raw || typeof raw !== 'object') return '';
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.content)) {
    const parts = obj.content
      .map(block => {
        if (!block || typeof block !== 'object') return '';
        const text = (block as Record<string, unknown>).text;
        return typeof text === 'string' ? text : '';
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join('\n');
  }
  if (typeof obj.text === 'string') return obj.text;
  try {
    return JSON.stringify(raw).slice(0, 1600);
  } catch {
    return '';
  }
}

function readPiUsage(raw: unknown): PersistentTurnContextUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const inputTokens =
    typeof obj.input === 'number'
      ? obj.input
      : typeof obj.inputTokens === 'number'
        ? obj.inputTokens
        : undefined;
  const outputTokens =
    typeof obj.output === 'number'
      ? obj.output
      : typeof obj.outputTokens === 'number'
        ? obj.outputTokens
        : undefined;
  const cacheReadTokens =
    typeof obj.cacheRead === 'number' ? obj.cacheRead : undefined;
  const cacheWriteTokens =
    typeof obj.cacheWrite === 'number' ? obj.cacheWrite : undefined;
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
 * Persistent `pi --mode rpc` session handle.
 * Isolates third-party extensions by default (`--no-extensions`, while keeping
 * `-e <host-bridge>`) unless `inheritExternalMcp` is enabled, bridges
 * `extension_ui_request` dialogs safely so extensions never deadlock, supports
 * live `steer`, graceful `abort`, dynamic model/thinking switching, and
 * oversized JSONL event recovery.
 */
export class PiPersistentSession implements PersistentCliHandle {
  readonly cliId = 'pi' as const;
  readonly key: string;
  readonly identity: string;
  readonly capabilities = getNativeCliHistoryCapabilities('pi');

  private readonly spec: PersistentCliLaunchSpec;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly tempDir: string | null;
  private readonly framer: NdjsonLineFramer;
  private readonly dialogs: PiExtensionDialogBridge;
  private readonly pendingReplies = new Map<string, PendingRpcReply>();

  private activeTurn: ActivePiTurn | null = null;
  private currentModel: string;
  private currentThinking: string | undefined;
  private _providerSessionId: string | undefined;
  private _currentSessionFile: string | undefined;
  private _lastUsedAt = Date.now();
  private closed = false;
  private stderrTail = '';
  private spawnError: Error | null = null;

  constructor(spec: PersistentCliLaunchSpec) {
    this.spec = spec;
    this.key = spec.key;
    this.identity = buildPersistentIdentity(spec);
    this._currentSessionFile = spec.sessionFile;

    const cli = getDiscoveredCli('pi');
    if (!cli?.available || (!cli.directNodeEntry && !cli.resolvedPath)) {
      throw new Error('Pi CLI is not available on this machine.');
    }

    const normalized = resolveNormalizedModelLaunch(
      'pi',
      spec.model ?? '',
      spec.thinkingLevel,
    );
    this.currentModel = spec.model?.trim() ?? '';
    this.currentThinking = normalized.thinkingLevel;

    const args: string[] = cli.directNodeEntry ? [cli.directNodeEntry] : [];
    args.push('--mode', 'rpc');

    if (spec.isolateExtensions || !spec.inheritExternalMcp) {
      args.push('--no-extensions');
    }

    if (spec.sessionFile) {
      mkdirSync(dirname(spec.sessionFile), {recursive: true});
      args.push('--session', spec.sessionFile);
    } else if (spec.persistSession === false) {
      args.push('--no-session');
    }

    if (this.currentModel) {
      const {provider, modelId} = splitProviderAndModel(this.currentModel);
      if (provider) {
        args.push('--provider', provider, '--model', modelId);
      } else {
        args.push('--model', modelId);
      }
    }

    if (this.currentThinking) {
      args.push('--thinking', this.currentThinking);
    }

    const hostBridgeArgs = buildCliHostBridgeArgs('pi', spec.hostBridge);
    if (
      (spec.readOnly || spec.permissionMode === 'ask') &&
      hostBridgeArgs.length === 0
    ) {
      args.push('--tools', PI_READ_ONLY_TOOLS, '--no-mcp');
    }

    let tempDir: string | null = null;
    if (spec.systemPrompt?.trim()) {
      tempDir = mkdtempSync(join(tmpdir(), 'harnessless-pi-rpc-'));
      const instructionsPath = join(tempDir, 'instructions.md');
      writeFileSync(instructionsPath, spec.systemPrompt.trim(), {
        encoding: 'utf8',
        mode: 0o600,
      });
      args.push('--append-system-prompt', instructionsPath);
    }
    this.tempDir = tempDir;

    for (const skillDir of spec.skillDirs ?? []) {
      if (skillDir.trim()) {
        args.push('--skill', skillDir.trim());
      }
    }

    if (hostBridgeArgs.length > 0) {
      args.push(...hostBridgeArgs);
    } else if (!spec.readOnly) {
      args.push(
        '-e',
        ensurePiShellDescriptionExtension({
          directNodeEntry: cli.directNodeEntry,
        }),
      );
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

    this.dialogs = new PiExtensionDialogBridge(frame => this.writeFrame(frame));
    this.framer = new NdjsonLineFramer({
      onRecord: record => this.handleRecord(record),
      onOversizedLine: info => {
        const synthetic = extractPiSkippedEvent(info.prefix);
        if (synthetic) {
          this.handleRecord(synthetic);
        }
      },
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

  private sendCommand(
    type: string,
    payload: Record<string, unknown> = {},
    timeoutMs = PI_RPC_COMMAND_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    if (!this.isAlive) {
      return Promise.reject(new Error(`Pi RPC session is closed (${type}).`));
    }
    const id = `hl-${randomUUID()}`;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingReplies.delete(id);
        reject(new Error(`Pi RPC command timed out: ${type}`));
      }, timeoutMs);
      timer.unref?.();
      this.pendingReplies.set(id, {command: type, resolve, reject, timer});
      const ok = this.writeFrame({id, type, ...payload});
      if (!ok) {
        clearTimeout(timer);
        this.pendingReplies.delete(id);
        reject(new Error(`Failed to write Pi RPC command: ${type}`));
      }
    });
  }

  private async syncLiveOptions(req: PersistentCliTurnRequest): Promise<void> {
    const requestedModel = req.model?.trim();
    if (requestedModel && requestedModel !== this.currentModel) {
      const {provider, modelId} = splitProviderAndModel(requestedModel);
      await this.sendCommand('set_model', {
        ...(provider ? {provider} : {}),
        modelId,
      });
      this.currentModel = requestedModel;
    }
    const normalized = resolveNormalizedModelLaunch(
      'pi',
      this.currentModel,
      req.thinkingLevel,
    );
    const nextThinking = normalized.thinkingLevel;
    if (nextThinking && nextThinking !== this.currentThinking) {
      try {
        await this.sendCommand('set_thinking_level', {level: nextThinking});
        this.currentThinking = nextThinking;
      } catch {
        // Non-fatal if model does not support dynamic thinking change.
      }
    }
  }

  async runTurn(req: PersistentCliTurnRequest): Promise<LocalCliInvokeResult> {
    return nativeAttempt('pi', req.model ?? this.currentModel, () =>
      this.executeTurn(req),
    );
  }
  private async executeTurn(
    req: PersistentCliTurnRequest,
  ): Promise<LocalCliInvokeResult> {
    if (!this.isAlive) {
      throw new Error('Pi persistent RPC process is no longer alive.');
    }
    if (this.activeTurn && !this.activeTurn.settled) {
      throw new Error('Pi persistent session already has an active turn.');
    }

    this._lastUsedAt = Date.now();
    const startedAt = Date.now();

    if (req.signal?.aborted) {
      return {
        ok: false,
        cliId: 'pi',
        model: this.currentModel,
        text: '',
        stderr: 'Aborted',
        durationMs: 0,
        exitCode: null,
        timedOut: false,
        aborted: true,
      };
    }

    await this.syncLiveOptions(req);

    const images = (req.inputImages ?? [])
      .map(img => {
        try {
          return {
            type: 'image',
            data: readFileSync(img.filePath).toString('base64'),
            mimeType: img.mimeType,
          };
        } catch {
          return null;
        }
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    return await new Promise<LocalCliInvokeResult>(resolve => {
      let resolveSettled!: () => void;
      const settledPromise = new Promise<void>(r => {
        resolveSettled = r;
      });

      const idleTimeoutMs = req.idleTimeoutMs ?? 180_000;
      const hardCeilingMs =
        req.hardCeilingMs ?? Math.max(idleTimeoutMs * 4, 1_200_000);

      const finishTurn = (opts: {
        readonly ok: boolean;
        readonly error?: string;
        readonly timedOut?: boolean;
        readonly aborted?: boolean;
      }): void => {
        const turn = this.activeTurn;
        if (!turn || turn.settled) return;
        turn.settled = true;
        turn.watchdog.dispose();
        this.dialogs.detachTurn();
        this.activeTurn = null;
        this._lastUsedAt = Date.now();
        turn.resolveSettled();

        resolve({
          ok: opts.ok,
          cliId: 'pi',
          model: this.currentModel,
          text: turn.text.trim(),
          stderr: opts.error ?? turn.modelError ?? turn.lastError,
          durationMs: Date.now() - turn.startedAt,
          exitCode: opts.ok ? 0 : null,
          timedOut: Boolean(opts.timedOut),
          ...(opts.aborted ? {aborted: true} : {}),
          ...(this._currentSessionFile || this.spec.sessionFile
            ? {
                transcriptPath:
                  this._currentSessionFile || this.spec.sessionFile,
              }
            : {}),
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
              ? `Pi RPC stream idle timeout after ${idleTimeoutMs}ms`
              : `Pi RPC hard ceiling exceeded after ${hardCeilingMs}ms`;
          void this.interrupt(1_500);
          finishTurn({ok: false, error: msg, timedOut: true});
        },
        onAbort: () => {
          void this.interrupt(2_500);
          finishTurn({ok: false, error: 'Aborted', aborted: true});
        },
      });

      this.activeTurn = {
        req,
        startedAt,
        settle: resolve,
        settledPromise,
        resolveSettled,
        watchdog,
        toolStarts: new Map(),
        text: '',
        thinking: '',
        lastError: '',
        started: false,
        settled: false,
      };

      let hostWaiting = false;
      let dialogWaiting = false;
      req.hostPermission?.observeWait?.((waiting, executing) => {
        watchdog.setExecuting(!!executing);
        hostWaiting = waiting;
        if (waiting || dialogWaiting) watchdog.pause();
        else watchdog.resume();
      });
      this.dialogs.attachTurn({
        publish: req.onNativePrompt,
        onWaiting: waiting => {
          dialogWaiting = waiting;
          if (waiting || hostWaiting) watchdog.pause();
          else if (this.activeTurn && !this.activeTurn.settled) {
            watchdog.resume();
          }
        },
      });

      recordNativeInput(this.spec.systemPrompt, req.prompt);
      void this.sendCommand(
        'prompt',
        {
          message: req.prompt,
          ...(images.length > 0 ? {images} : {}),
        },
        PI_RPC_PROMPT_TIMEOUT_MS,
      ).catch(err => {
        if (this.activeTurn?.started) return;
        const message = err instanceof Error ? err.message : String(err);
        finishTurn({ok: false, error: message});
      });
    });
  }

  get currentSessionFile(): string | undefined {
    return this._currentSessionFile;
  }

  private static unwrapRpcData(res: unknown): Record<string, unknown> {
    if (!res || typeof res !== 'object') return {};
    const rec = res as Record<string, unknown>;
    if (rec.data && typeof rec.data === 'object') {
      return rec.data as Record<string, unknown>;
    }
    return rec;
  }

  async rewindBeforeMessage(input: {
    readonly targetText?: string;
    readonly entryId?: string;
    readonly turnIndex?: number;
  }): Promise<NativeRewindOutcome> {
    if (!this.isAlive || this.isRunning) {
      return {ok: false, reason: 'Pi session is busy or closed.'};
    }
    try {
      let targetEntryId = input.entryId?.trim() || '';
      if (!targetEntryId) {
        const listRes = await this.sendCommand('get_fork_messages', {});
        const data = PiPersistentSession.unwrapRpcData(listRes);
        const rawMessages = Array.isArray(data.messages)
          ? (data.messages as Array<{entryId?: string; text?: string}>)
          : [];
        const wanted = input.targetText?.replace(/\r\n/g, '\n').trim() ?? '';
        if (wanted) {
          for (let i = rawMessages.length - 1; i >= 0; i -= 1) {
            const m = rawMessages[i];
            const txt = (m?.text ?? '').replace(/\r\n/g, '\n').trim();
            if (
              m?.entryId &&
              (txt === wanted || txt.endsWith(wanted) || wanted.endsWith(txt))
            ) {
              targetEntryId = m.entryId;
              break;
            }
          }
        }
        if (
          !targetEntryId &&
          typeof input.turnIndex === 'number' &&
          rawMessages[input.turnIndex]?.entryId
        ) {
          targetEntryId = rawMessages[input.turnIndex]!.entryId!;
        }
      }
      if (!targetEntryId) {
        return {
          ok: false,
          reason: 'Could not find matching Pi entry to rewind.',
        };
      }
      const forkRes = await this.sendCommand('fork', {entryId: targetEntryId});
      const forkData = PiPersistentSession.unwrapRpcData(forkRes);
      if (forkData.cancelled === true) {
        return {ok: false, reason: 'Pi fork was cancelled.'};
      }
      const stateRes = await this.sendCommand('get_state', {});
      const stateData = PiPersistentSession.unwrapRpcData(stateRes);
      const nextFile =
        typeof stateData.sessionFile === 'string' && stateData.sessionFile
          ? stateData.sessionFile
          : this._currentSessionFile;
      const nextId =
        typeof stateData.sessionId === 'string' && stateData.sessionId
          ? stateData.sessionId
          : this._providerSessionId;
      this._currentSessionFile = nextFile;
      this._providerSessionId = nextId;
      this._lastUsedAt = Date.now();
      return {
        ok: true,
        newSessionFile: nextFile,
        newProviderSessionId: nextId,
        removedText:
          typeof forkData.text === 'string' ? forkData.text : input.targetText,
      };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async forkAtMessage(): Promise<NativeForkOutcome> {
    if (!this.isAlive || this.isRunning) {
      return {ok: false, reason: 'Pi session is busy or closed.'};
    }
    try {
      const cloneRes = await this.sendCommand('clone', {});
      const cloneData = PiPersistentSession.unwrapRpcData(cloneRes);
      if (cloneData.cancelled === true) {
        return {ok: false, reason: 'Pi clone was cancelled.'};
      }
      const stateRes = await this.sendCommand('get_state', {});
      const stateData = PiPersistentSession.unwrapRpcData(stateRes);
      const nextFile =
        typeof stateData.sessionFile === 'string' && stateData.sessionFile
          ? stateData.sessionFile
          : this._currentSessionFile;
      const nextId =
        typeof stateData.sessionId === 'string' && stateData.sessionId
          ? stateData.sessionId
          : this._providerSessionId;
      this._currentSessionFile = nextFile;
      this._providerSessionId = nextId;
      return {
        ok: true,
        newSessionFile: nextFile,
        newProviderSessionId: nextId,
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
    if (!trimmed || !this.isAlive || !this.isRunning) return false;
    this._lastUsedAt = Date.now();
    try {
      await this.sendCommand('prompt', {
        message: trimmed,
        streamingBehavior: 'steer',
      });
      return true;
    } catch {
      return false;
    }
  }

  async interrupt(graceMs = 2_500): Promise<'graceful' | 'reaped' | 'idle'> {
    const turn = this.activeTurn;
    if (!turn || turn.settled) {
      return 'idle';
    }
    this.dialogs.cancelAll('cancelled');
    const outcome = await gracefulInterruptOrReap({
      child: this.child,
      graceMs,
      waitSettled: turn.settledPromise,
      sendInterrupt: () =>
        this.writeFrame({id: `hl-abort-${randomUUID()}`, type: 'abort'}),
    });
    if (outcome === 'reaped') {
      this.closed = true;
    }
    return outcome;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.dialogs.detachTurn();
    if (this.activeTurn && !this.activeTurn.settled) {
      const turn = this.activeTurn;
      turn.settled = true;
      turn.watchdog.dispose();
      turn.resolveSettled();
      this.activeTurn = null;
      turn.settle({
        measured: turn.measured,
        ok: false,
        cliId: 'pi',
        model: this.currentModel,
        text: turn.text.trim(),
        stderr: 'Pi persistent session closed',
        durationMs: Date.now() - turn.startedAt,
        exitCode: null,
        timedOut: false,
        aborted: true,
      });
    }
    for (const pending of this.pendingReplies.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Pi persistent session closed'));
    }
    this.pendingReplies.clear();

    await reapProcessTree(this.child, {timeoutMs: 2_000}).catch(() => false);
    if (this.tempDir) {
      rmSync(this.tempDir, {recursive: true, force: true});
    }
  }

  private handleRecord(record: Record<string, unknown>): void {
    const type = typeof record.type === 'string' ? record.type : '';

    if (type === 'extension_ui_request') {
      this.dialogs.handleRequest(record, this._providerSessionId);
      return;
    }

    if (type === 'response' && typeof record.id === 'string') {
      const pending = this.pendingReplies.get(record.id);
      if (pending) {
        this.pendingReplies.delete(record.id);
        clearTimeout(pending.timer);
        if (record.success === false) {
          const errMsg =
            typeof record.error === 'string'
              ? record.error
              : `Pi RPC ${pending.command} failed`;
          pending.reject(new Error(errMsg));
        } else {
          pending.resolve(record);
        }
      }
      const data =
        record.data && typeof record.data === 'object'
          ? (record.data as Record<string, unknown>)
          : undefined;
      if (data && typeof data.sessionId === 'string' && data.sessionId) {
        this._providerSessionId = data.sessionId;
      }
      return;
    }

    if (type === 'session' && typeof record.id === 'string') {
      this._providerSessionId = record.id;
      return;
    }

    const turn = this.activeTurn;
    if (!turn || turn.settled) return;

    if (
      type === 'agent_start' ||
      type === 'turn_start' ||
      type === 'message_start'
    ) {
      if (!turn.started) turn.req.onSteerReady?.();
      turn.started = true;
      for (const [id, pending] of this.pendingReplies) {
        if (pending.command === 'prompt') {
          this.pendingReplies.delete(id);
          clearTimeout(pending.timer);
          pending.resolve({type: 'response', id, success: true});
        }
      }
      return;
    }

    if (type === 'message_update') {
      if (!turn.started) turn.req.onSteerReady?.();
      turn.started = true;
      const ev =
        record.assistantMessageEvent &&
        typeof record.assistantMessageEvent === 'object'
          ? (record.assistantMessageEvent as Record<string, unknown>)
          : undefined;
      const subType = typeof ev?.type === 'string' ? ev.type : '';
      const delta = typeof ev?.delta === 'string' ? ev.delta : '';
      if (subType === 'thinking_delta' && delta) {
        turn.thinking += delta;
        turn.req.onProgress?.('summary', delta);
      } else if (subType === 'text_delta' && delta) {
        turn.text += delta;
        turn.req.onProgress?.('text', delta);
      }
      return;
    }

    if (type === 'message_end') {
      const message =
        record.message && typeof record.message === 'object'
          ? (record.message as Record<string, unknown>)
          : undefined;
      if (message?.role === 'assistant') {
        if (typeof message.model === 'string' && message.model) {
          const actual =
            typeof message.provider === 'string' && message.provider
              ? `${message.provider}/${message.model}`
              : message.model;
          turn.attestedModel = actual;
          const requested = splitProviderAndModel(this.currentModel);
          if (
            requested.modelId &&
            (requested.provider
              ? actual !== this.currentModel
              : message.model !== requested.modelId)
          )
            turn.modelError = `Pi reported ${actual} instead of the selected model ${this.currentModel}.`;
        }
        const usage = readPiUsage(message.usage ?? record.usage);
        if (usage) {
          const previous = turn.measured;
          const sum = (a?: number, b?: number) =>
            a === undefined || b === undefined ? undefined : a + b;
          const aggregate = (a?: number, b?: number) =>
            previous ? sum(a, b) : b;
          turn.measured = {
            responses: (previous?.responses ?? 0) + 1,
            inputTokens: aggregate(
              previous?.inputTokens,
              sum(
                usage.inputTokens,
                sum(usage.cacheReadTokens, usage.cacheWriteTokens),
              ),
            ),
            cacheReadTokens: aggregate(
              previous?.cacheReadTokens,
              usage.cacheReadTokens,
            ),
            outputTokens: aggregate(previous?.outputTokens, usage.outputTokens),
          };
          turn.usage = usage;
          turn.req.onContextUsage?.(usage);
        }
        const outcome = piAssistantOutcome(message);
        if (outcome.failure || outcome.completed)
          turn.lastError = outcome.failure ?? '';
        if (outcome.completed || (!turn.text.trim() && outcome.text))
          turn.text = outcome.text;
      }
      return;
    }

    if (type === 'tool_execution_start') {
      const callId =
        typeof record.toolCallId === 'string'
          ? record.toolCallId
          : randomUUID();
      const toolName =
        typeof record.toolName === 'string' ? record.toolName : 'tool';
      turn.toolStarts.set(callId, Date.now());
      turn.req.onToolEvent?.({
        phase: 'start',
        callId,
        toolName,
        args:
          record.args && typeof record.args === 'object'
            ? (record.args as Record<string, unknown>)
            : {},
      });
      return;
    }

    if (type === 'tool_execution_end') {
      const callId =
        typeof record.toolCallId === 'string'
          ? record.toolCallId
          : randomUUID();
      const toolName =
        typeof record.toolName === 'string' ? record.toolName : 'tool';
      turn.toolStarts.delete(callId);
      turn.req.onToolEvent?.({
        phase: 'end',
        callId,
        toolName,
        ok: record.isError !== true,
        summary: extractPiToolResultText(record.result).slice(0, 600),
      });
      return;
    }

    if (type === 'agent_settled') {
      if (!turn.started) return;
      this.settleActiveTurn(turn);
      return;
    }

    if (type === 'agent_end') {
      if (!turn.started) return;
      // Older Pi releases end with `agent_end` without `agent_settled`; Pi 1.5+
      // emits `agent_settled` right after `agent_end`. Confirm idle via
      // `get_state` if `agent_settled` does not arrive within 120ms so a
      // trailing `agent_settled` can never leak into the next turn.
      const capturedTurn = turn;
      const timer = setTimeout(() => {
        if (this.activeTurn !== capturedTurn || capturedTurn.settled) return;
        void this.sendCommand('get_state', {}, 5_000)
          .then(resp => {
            if (this.activeTurn !== capturedTurn || capturedTurn.settled) {
              return;
            }
            const data =
              resp.data && typeof resp.data === 'object'
                ? (resp.data as Record<string, unknown>)
                : {};
            const stillBusy =
              data.isStreaming === true ||
              data.isCompacting === true ||
              (typeof data.pendingMessageCount === 'number' &&
                data.pendingMessageCount > 0);
            if (!stillBusy) {
              this.settleActiveTurn(capturedTurn);
            }
          })
          .catch(() => {
            if (this.activeTurn === capturedTurn && !capturedTurn.settled) {
              this.settleActiveTurn(capturedTurn);
            }
          });
      }, 120);
      timer.unref?.();
    }
  }

  private settleActiveTurn(turn: ActivePiTurn): void {
    if (this.activeTurn !== turn || turn.settled) return;
    const hasText = Boolean(turn.text.trim());
    const error = turn.modelError ?? turn.lastError;
    const ok = !error && hasText;
    turn.settled = true;
    turn.watchdog.dispose();
    this.dialogs.detachTurn();
    this.activeTurn = null;
    this._lastUsedAt = Date.now();
    turn.resolveSettled();
    turn.settle({
      measured: turn.measured,
      ok,
      cliId: 'pi',
      model: this.currentModel,
      ...(turn.attestedModel ? {attestedModel: turn.attestedModel} : {}),
      text: ok ? turn.text.trim() : '',
      stderr: error || (hasText ? '' : 'Pi turn ended without response.'),
      durationMs: Date.now() - turn.startedAt,
      exitCode: ok ? 0 : null,
      timedOut: false,
      ...(this.spec.sessionFile ? {transcriptPath: this.spec.sessionFile} : {}),
      ...(this._providerSessionId
        ? {providerSessionId: this._providerSessionId}
        : {}),
    });
  }

  private handleProcessExit(
    code: number | null,
    signal: NodeJS.Signals | null,
    spawnError: Error | null,
  ): void {
    if (this.closed) return;
    this.closed = true;
    this.dialogs.detachTurn();

    const classified = classifyCliExit({
      cliId: 'pi',
      exitCode: code,
      signal,
      spawnError,
      stderr: this.stderrTail,
    });

    for (const pending of this.pendingReplies.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(classified.detail));
    }
    this.pendingReplies.clear();

    if (this.activeTurn && !this.activeTurn.settled) {
      const turn = this.activeTurn;
      turn.settled = true;
      turn.watchdog.dispose();
      this.activeTurn = null;
      turn.resolveSettled();
      turn.settle({
        measured: turn.measured,
        ok: false,
        cliId: 'pi',
        model: this.currentModel,
        text: turn.text.trim(),
        stderr: classified.detail,
        durationMs: Date.now() - turn.startedAt,
        exitCode: code,
        timedOut: false,
      });
    }

    if (this.tempDir) {
      rmSync(this.tempDir, {recursive: true, force: true});
    }
  }
}
