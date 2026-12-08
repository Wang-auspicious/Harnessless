import {
  restrictedCodexArgs,
  restrictedCodexThread,
} from './codex-host-tools.ts';
import {CodexApprovals, isCodexApproval} from './codex-approvals.ts';
import {buildCliHostBridgeArgs} from './host-control-plane-bridge.ts';
import {spawn} from 'node:child_process';
import {readProviderPlan} from '../orchestration/conversation-plan.ts';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline';
import {CodexNativeQuestions} from './codex-native-questions.ts';
import {nativeProviderImages} from './native-provider-images.ts';
import {ShellToolCalls} from './shell-tool-trace.ts';
import type {
  LocalCliInvokeRequest,
  LocalCliInvokeResult,
} from './local-cli-discovery.ts';
import {reapProcessTree} from './process-tree-reap.ts';
import {createStreamIdleWatchdog} from './stream-idle-watchdog.ts';

interface CodexFileChangeEntry {
  path?: string;
  kind?: string;
  diff?: string;
}
interface CodexItem {
  id?: string;
  type?: string;
  text?: string;
  phase?: string;
  command?: string;
  aggregatedOutput?: string;
  exitCode?: number;
  status?: string;
  changes?: readonly CodexFileChangeEntry[];
}
interface RpcEvent {
  id?: number | string;
  method?: string;
  error?: {message?: string};
  result?: {
    config?: {mcp_servers?: Record<string, unknown>};
    thread?: {id: string};
    turn?: {id: string};
    model?: string;
  };
  params?: {
    requestId?: string | number;
    plan?: unknown;
    itemId?: string;
    summaryIndex?: number;
    threadId?: string;
    turnId?: string;
    delta?: string;
    item?: CodexItem;
    turn?: {id?: string; status: string; error?: {message: string}};
  };
}

function openConnection(
  executable: string,
  prefix: string[],
  tools?: LocalCliInvokeRequest,
) {
  const cwd = tools?.cwd || tmpdir();
  const args = [...prefix, 'app-server', '--listen', 'stdio://'];
  if (!tools || tools.hostToolsOnly || tools.scopedWorktree)
    args.push(...restrictedCodexArgs);
  if (tools && !tools.scopedWorktree)
    args.push(
      '--enable',
      'default_mode_request_user_input',
      ...buildCliHostBridgeArgs('codex', tools.hostBridge),
    );
  const child = spawn(executable, args, {
    cwd,
    env: tools?.extraEnv ? {...process.env, ...tools.extraEnv} : process.env,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: 'pipe',
  });
  const lines = createInterface({input: child.stdout});
  let closed = false;
  const connection = {
    threadId: '',
    model: '',
    nextRequestId: 4,
    lastTurnId: '',
    diagnostic: '',
    onActivity: undefined as (() => void) | undefined,
    handleLine: undefined as ((ev: RpcEvent) => void) | undefined,
    handleFailure: undefined as ((reason: string) => void) | undefined,
    get closed() {
      return closed;
    },
    send(message: object) {
      if (closed || child.stdin.destroyed || child.stdin.writableEnded)
        return false;
      child.stdin.write(JSON.stringify(message) + '\n');
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      lines.close();
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) {
        const timer = setTimeout(() => {
          void reapProcessTree(child);
        }, 1500);
        timer.unref();
        child.once('close', () => clearTimeout(timer));
      }
    },
  };
  const failed = (reason: string) => {
    connection.close();
    connection.handleFailure?.(reason);
  };
  child.on('error', e => failed(e.message));
  child.stdin.on('error', e => failed(e.message));
  child.stderr.setEncoding('utf8').on('data', chunk => {
    connection.diagnostic = (connection.diagnostic + chunk).slice(-1200);
  });
  child.once('close', code =>
    failed('Codex 连接提前关闭 (' + code + ')。' + connection.diagnostic),
  );
  lines.on('line', line => {
    connection.onActivity?.();
    let ev: RpcEvent;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (!ev || typeof ev !== 'object') return;
    if (!tools && ev.method && ev.id !== undefined) {
      connection.send({
        id: ev.id,
        error: {
          code: -32601,
          message: 'Native tools are disabled for this thread.',
        },
      });
    } else {
      connection.handleLine?.(ev);
    }
  });
  return connection;
}

export class CodexDecisionSession {
  private connection?: ReturnType<typeof openConnection>;
  private identity = '';

  close() {
    this.connection?.close();
    this.connection?.handleFailure?.('Codex 会话已结束。');
    this.connection = undefined;
  }

  async invoke(
    executable: string,
    prefix: string[],
    req: LocalCliInvokeRequest,
    model: string,
  ): Promise<LocalCliInvokeResult> {
    const tools = req.enableTools && !req.strictToolFree ? req : undefined;
    if (this.connection?.handleLine)
      throw new Error('Concurrent Codex decision on the same session.');
    const identity = JSON.stringify([
      executable,
      prefix,
      model,
      req.systemPrompt,
      tools?.hostBridge,
      tools?.hostToolsOnly,
      tools?.scopedWorktree,
      tools?.cwd,
      tools?.readOnly,
    ]);
    if (
      !this.connection ||
      this.connection.closed ||
      identity !== this.identity
    ) {
      this.close();
      this.connection = openConnection(executable, prefix, tools);
      this.identity = identity;
    }
    const conn = this.connection;
    const started = Date.now();
    const send = conn.send;
    const cwd = tools?.cwd || tmpdir();
    const warm = Boolean(conn.threadId);
    const turnRequest = conn.nextRequestId++;
    let turnId = '';
    let final = '';
    let commentary = false;
    let lastSummaryPart: string | undefined;
    let commentarySerial = 0;
    let hasNativeImage = false;
    const shellCalls = new ShellToolCalls(req.onShellCalls);
    const fileChangeTraces = new Map<
      string,
      NonNullable<LocalCliInvokeResult['toolTraces']>[number]
    >();
    const hasOutput = () =>
      Boolean(
        final.trim() ||
        hasNativeImage ||
        (tools?.scopedWorktree &&
          [...fileChangeTraces.values()].some(trace => trace.ok === true)),
      );
    return await new Promise<LocalCliInvokeResult>(resolve => {
      if (req.signal?.aborted) {
        resolve({
          ok: false,
          cliId: 'codex',
          model: conn.model || model,
          text: '',
          stderr: 'Codex 请求已中止。',
          durationMs: Date.now() - started,
          exitCode: null,
          timedOut: false,
          aborted: true,
        });
        return;
      }
      let settled = false;
      const idleTimeoutMs = req.idleTimeoutMs ?? req.timeoutMs ?? 180_000;
      const hardCeilingMs =
        req.hardCeilingMs ??
        Math.max(
          idleTimeoutMs * 3,
          req.timeoutMs !== undefined && req.timeoutMs < 10_000
            ? idleTimeoutMs * 4
            : 900_000,
        );
      let waitingQuestions = false;
      let waitingApprovals = false;
      const syncIdle = () => {
        if (waitingQuestions || waitingApprovals) watchdog.pause();
        else watchdog.resume();
      };
      const approvals = new CodexApprovals(tools?.onNativePrompt, waiting => {
        waitingApprovals = waiting;
        syncIdle();
      });
      const questions = tools?.onNativePrompt
        ? new CodexNativeQuestions(tools?.onNativePrompt, waiting => {
            waitingQuestions = waiting;
            syncIdle();
          })
        : undefined;

      const finish = (error = '', timedOut = false, aborted = false) => {
        if (settled) return;
        settled = true;
        watchdog.dispose();
        questions?.close();
        approvals.close();
        shellCalls.settleOrphanedCalls(
          error || 'Codex closed this turn before a shell result arrived.',
        );
        conn.onActivity = undefined;
        conn.handleLine = undefined;
        conn.handleFailure = undefined;
        conn.lastTurnId = turnId;
        if (error) conn.close();
        resolve({
          ...(error || !conn.model ? {} : {attestedModel: conn.model}),
          ok: !error && hasOutput(),
          cliId: 'codex',
          model: conn.model || model,
          text: final.trim(),
          stderr: error,
          durationMs: Date.now() - started,
          exitCode: error ? null : 0,
          timedOut,
          ...(aborted ? {aborted: true} : {}),
          ...(hasNativeImage ? {hasNativeImage} : {}),
          ...(tools ? {providerSessionId: conn.threadId || undefined} : {}),
          ...(shellCalls.calls.size || fileChangeTraces.size
            ? {
                toolTraces: [
                  ...[...shellCalls.calls.values()].map(call => ({
                    callId: call.id,
                    toolName: call.toolName,
                    shell: call.shell,
                    summary:
                      call.shell.description ||
                      call.shell.command ||
                      call.toolName,
                    ok: call.state === 'done',
                  })),
                  ...fileChangeTraces.values(),
                ],
              }
            : {}),
        });
      };
      const watchdog = createStreamIdleWatchdog({
        idleTimeoutMs,
        hardCeilingMs,
        signal: req.signal,
        onTimeout: reason =>
          finish(
            reason === 'idle_timeout'
              ? 'Codex 模型响应空闲超时。'
              : 'Codex 模型请求达到总时长上限。',
            true,
            false,
          ),
        onAbort: () => finish('Codex 请求已中止。', false, true),
      });
      conn.onActivity = () => watchdog.touch();
      conn.handleFailure = reason => finish(reason);
      const startTurn = () => {
        const effort =
          req.thinkingLevel === 'off'
            ? 'minimal'
            : req.thinkingLevel === 'max'
              ? 'xhigh'
              : (req.thinkingLevel ?? 'low');
        send({
          id: turnRequest,
          method: 'turn/start',
          params: {
            threadId: conn.threadId,
            effort,
            summary: 'auto',
            ...(req.outputSchema ? {outputSchema: req.outputSchema} : {}),
            ...(tools && !tools.hostToolsOnly ? {} : {environments: []}),
            input: [
              {
                type: 'text',
                text: (warm ? req.decisionDelta : undefined) ?? req.userPrompt,
                text_elements: [],
              },
            ],
          },
        });
      };
      conn.handleLine = ev => {
        if (tools && ev.method && ev.id !== undefined) {
          const id = ev.id;
          if (
            ev.method === 'item/tool/requestUserInput' &&
            ev.params?.threadId === conn.threadId &&
            ev.params.turnId === turnId &&
            questions?.receive(
              id,
              ev.params,
              result => send({id, result}),
              () => {
                send({
                  id: conn.nextRequestId++,
                  method: 'turn/interrupt',
                  params: {threadId: conn.threadId, turnId},
                });
              },
            )
          )
            return;
          if (isCodexApproval(ev.method)) {
            approvals.receive(
              id,
              ev.method,
              ev.params ?? {},
              {
                threadId: conn.threadId,
                turnId,
                cwd,
                mountedHost: Boolean(tools.hostBridge?.bridgeScriptPath),
                hostPermission: tools.hostPermission,
                promptTimeoutMs: tools.promptTimeoutMs,
              },
              result => send({id, result}),
            );
          } else {
            send({
              id,
              error: {
                code: -32601,
                message: 'This server request is unavailable in this host.',
              },
            });
          }
          return;
        }
        if (
          ev.method === 'serverRequest/resolved' &&
          ev.params?.threadId === conn.threadId &&
          ev.params?.requestId !== undefined
        ) {
          questions?.settle(ev.params.requestId, 'cancelled');
          approvals.resolved(ev.params.requestId);
          return;
        }
        if (ev.error) return finish(ev.error.message || 'Codex 请求失败。');
        if (ev.id === 1) {
          send({method: 'initialized'});
          if (tools && !tools.hostToolsOnly && !tools.scopedWorktree)
            send({
              id: 3,
              method: req.resumeSessionId ? 'thread/resume' : 'thread/start',
              params: {
                ...(req.resumeSessionId
                  ? {threadId: req.resumeSessionId}
                  : {ephemeral: !req.persistSession}),
                ...(model ? {model} : {}),
                cwd,
                developerInstructions: req.systemPrompt,
                ...(req.readOnly
                  ? {sandbox: 'read-only', approvalPolicy: 'never'}
                  : {sandbox: 'workspace-write', approvalPolicy: 'on-request'}),
                allowProviderModelFallback: false,
              },
            });
          else
            send({
              id: 2,
              method: 'config/read',
              params: {includeLayers: false, cwd},
            });
        } else if (ev.id === 2) {
          try {
            if (!ev.result?.config)
              throw new Error('Codex configuration unavailable.');
            const resume = Boolean(tools && req.resumeSessionId);
            send({
              id: 3,
              method: resume ? 'thread/resume' : 'thread/start',
              params: {
                ...(model ? {model} : {}),
                cwd,
                ...(resume
                  ? {threadId: req.resumeSessionId}
                  : {ephemeral: !tools || !req.persistSession}),
                baseInstructions: req.systemPrompt,
                ...restrictedCodexThread(
                  ev.result.config.mcp_servers,
                  Boolean(tools && !tools.scopedWorktree),
                  resume,
                  tools?.scopedWorktree,
                ),
              },
            });
          } catch (error) {
            return finish(
              error instanceof Error ? error.message : String(error),
            );
          }
        } else if (ev.id === 3) {
          conn.threadId = ev.result?.thread?.id ?? '';
          conn.model = ev.result?.model ?? '';
          if (!conn.threadId || !conn.model || (model && conn.model !== model))
            return finish('Codex 没有启动所选模型 ' + model + '。');
          startTurn();
        } else if (ev.id === turnRequest) {
          turnId = ev.result?.turn?.id ?? turnId;
        } else if (conn.threadId && ev.params?.threadId === conn.threadId) {
          const incoming = ev.params.turnId ?? ev.params.turn?.id;
          if (
            incoming &&
            (incoming === conn.lastTurnId || (turnId && incoming !== turnId))
          )
            return;
          if (incoming) turnId = incoming;
          const p = ev.params;
          if (
            p.item?.type === 'commandExecution' &&
            (ev.method === 'item/started' || ev.method === 'item/completed')
          ) {
            shellCalls.observe({
              type: ev.method.replace('/', '.'),
              item: {
                ...p.item,
                type: 'command_execution',
                aggregated_output: p.item.aggregatedOutput,
                exit_code: p.item.exitCode,
              },
            });
          }
          if (
            p.item?.type === 'fileChange' &&
            (ev.method === 'item/started' || ev.method === 'item/completed')
          ) {
            const changes = Array.isArray(p.item.changes) ? p.item.changes : [];
            const phase = ev.method === 'item/started' ? 'start' : 'end';
            const ok =
              p.item.status !== 'failed' && p.item.status !== 'declined';
            for (const [idx, ch] of changes.entries()) {
              const filePath = typeof ch.path === 'string' ? ch.path : '';
              if (!filePath) continue;
              const callId = `${p.item.id ?? 'fc'}:${idx}`;
              const patch = typeof ch.diff === 'string' ? ch.diff : '';
              let added = 0;
              let removed = 0;
              for (const line of patch.split(/\r?\n/)) {
                if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
                else if (line.startsWith('-') && !line.startsWith('---'))
                  removed += 1;
              }
              const rawKind = String(ch.kind ?? '').toLowerCase();
              const isAdd = rawKind === 'add' || rawKind === 'create';
              const toolName = isAdd ? 'Write' : 'Edit';
              req.onToolEvent?.({
                phase,
                callId,
                toolName,
                args: {path: filePath},
                summary: `${toolName} ${filePath}`,
                ok: phase === 'end' ? ok : undefined,
              });
              if (phase === 'end') {
                fileChangeTraces.set(callId, {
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
          if (ev.method === 'item/completed' && req.onNativeImage) {
            for (const image of nativeProviderImages(
              'codex',
              {type: 'item.completed', item: p.item},
              cwd,
              conn.threadId,
            )) {
              hasNativeImage = true;
              req.onNativeImage(image);
            }
          }
          if (ev.method === 'turn/plan/updated' && req.onPlan) {
            const plan = readProviderPlan(p.plan);
            if (plan) req.onPlan(plan);
          }
          if (ev.method === 'item/reasoning/summaryTextDelta' && p.delta) {
            const part =
              String(p.itemId ?? '') + ':' + String(p.summaryIndex ?? 0);
            req.onProgress?.(
              'summary',
              (lastSummaryPart !== undefined && part !== lastSummaryPart
                ? '\n\n'
                : '') + p.delta,
            );
            lastSummaryPart = part;
          }
          if (
            ev.method === 'item/completed' &&
            p.item?.type === 'agentMessage' &&
            p.item.phase === 'commentary' &&
            typeof p.item.text === 'string' &&
            p.item.text.trim()
          ) {
            req.onCommentary?.(
              p.item.id ?? String(++commentarySerial),
              p.item.text,
            );
          }
          if (ev.method === 'item/started' && p.item?.type === 'agentMessage')
            commentary = p.item.phase === 'commentary';
          if (ev.method === 'item/agentMessage/delta' && !commentary && p.delta)
            req.onProgress?.('text', p.delta);
          if (
            ev.method === 'item/completed' &&
            p.item?.type === 'agentMessage' &&
            p.item.phase !== 'commentary'
          )
            final = p.item.text ?? '';
          if (ev.method === 'model/rerouted')
            return finish('Codex 未能使用所选模型 ' + model + '。');
          if (ev.method === 'turn/completed') {
            finish(
              p.turn?.status === 'completed' && hasOutput()
                ? ''
                : p.turn?.error?.message || 'Codex 未返回完整答复。',
            );
          }
        }
      };
      if (warm) return startTurn();
      send({
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: {name: 'harnessless', title: 'harnessless', version: '1'},
          capabilities: {
            experimentalApi: true,
            extensions: {'openai/standard-form-input': {}},
          },
        },
      });
    });
  }
}

export async function invokeCodexDecision(
  executable: string,
  prefix: string[],
  req: LocalCliInvokeRequest,
  model: string,
) {
  const session = req.decisionSession ?? new CodexDecisionSession();
  try {
    return await session.invoke(executable, prefix, req, model);
  } finally {
    if (!req.decisionSession) session.close();
  }
}
