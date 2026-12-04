import {spawn} from 'node:child_process';
import {readProviderPlan} from '../orchestration/conversation-plan.ts';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline';
import type {
  LocalCliInvokeRequest,
  LocalCliInvokeResult,
} from './local-cli-discovery.ts';

interface CodexItem {
  id?: string;
  type?: string;
  text?: string;
  phase?: string;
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

function openConnection(executable: string, prefix: string[]) {
  const cwd = tmpdir();
  const args = [...prefix, 'app-server', '--listen', 'stdio://'];
  for (const feature of [
    'shell_tool',
    'unified_exec',
    'apps',
    'plugins',
    'hooks',
    'multi_agent',
    'browser_use',
    'computer_use',
    'image_generation',
    'standalone_web_search',
  ]) {
    args.push('--disable', feature);
  }
  const child = spawn(executable, args, {
    cwd,
    windowsHide: true,
    stdio: 'pipe',
  });
  const lines = createInterface({input: child.stdout});
  let closed = false;
  const connection = {
    threadId: '',
    nextRequestId: 4,
    lastTurnId: '',
    diagnostic: '',
    handleLine: undefined as ((ev: RpcEvent) => void) | undefined,
    handleFailure: undefined as ((reason: string) => void) | undefined,
    get closed() {
      return closed;
    },
    send(message: object) {
      if (!closed) child.stdin.write(JSON.stringify(message) + '\n');
    },
    close() {
      if (closed) return;
      closed = true;
      lines.close();
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) {
        const timer = setTimeout(() => child.kill(), 1500);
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
    let ev: RpcEvent;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (!ev || typeof ev !== 'object') return;
    if (ev.method && ev.id !== undefined) {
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
    if (this.connection?.handleLine)
      throw new Error('Concurrent Codex decision on the same session.');
    const identity = JSON.stringify([
      executable,
      prefix,
      model,
      req.systemPrompt,
    ]);
    if (
      !this.connection ||
      this.connection.closed ||
      identity !== this.identity
    ) {
      this.close();
      this.connection = openConnection(executable, prefix);
      this.identity = identity;
    }
    const conn = this.connection;
    const started = Date.now();
    const send = conn.send;
    const cwd = tmpdir();
    const warm = Boolean(conn.threadId);
    const turnRequest = conn.nextRequestId++;
    let turnId = '';
    let final = '';
    let commentary = false;
    let lastSummaryPart: string | undefined;
    let commentarySerial = 0;
    return await new Promise<LocalCliInvokeResult>(resolve => {
      let settled = false;
      const finish = (error = '', timedOut = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', abort);
        conn.handleLine = undefined;
        conn.handleFailure = undefined;
        conn.lastTurnId = turnId;
        if (error) conn.close();
        resolve({
          ...(error ? {} : {attestedModel: model}),
          ok: !error && Boolean(final.trim()),
          cliId: 'codex',
          model,
          text: final.trim(),
          stderr: error,
          durationMs: Date.now() - started,
          exitCode: error ? null : 0,
          timedOut,
        });
      };
      const abort = () => finish('Codex 请求已中止。');
      const timer = setTimeout(
        () => finish('Codex 模型请求超时。', true),
        req.timeoutMs ?? 180000,
      );
      conn.handleFailure = finish;
      if (req.signal?.aborted) return abort();
      req.signal?.addEventListener('abort', abort, {once: true});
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
            environments: [],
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
        if (ev.error) return finish(ev.error.message || 'Codex 请求失败。');
        if (ev.id === 1) {
          send({method: 'initialized'});
          send({id: 2, method: 'config/read', params: {includeLayers: false}});
        } else if (ev.id === 2) {
          const config: Record<string, unknown> = {
            web_search: 'disabled',
            project_doc_max_bytes: 0,
            'skills.config': [],
            'features.memories': false,
          };
          for (const name of Object.keys(
            ev.result?.config?.mcp_servers ?? {},
          )) {
            config['mcp_servers.' + name + '.enabled'] = false;
          }
          send({
            id: 3,
            method: 'thread/start',
            params: {
              model,
              cwd,
              ephemeral: true,
              approvalPolicy: 'never',
              sandbox: 'read-only',
              environments: [],
              selectedCapabilityRoots: [],
              dynamicTools: [],
              allowProviderModelFallback: false,
              baseInstructions: req.systemPrompt,
              config,
            },
          });
        } else if (ev.id === 3) {
          conn.threadId = ev.result?.thread?.id ?? '';
          if (!conn.threadId || ev.result?.model !== model)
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
              p.turn?.status === 'completed' && final.trim()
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
          capabilities: {experimentalApi: true},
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
