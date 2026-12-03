import {spawn} from 'node:child_process';
import {readProviderPlan} from './conversation-plan.ts';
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
    model?: string;
  };
  params?: {
    plan?: unknown;
    itemId?: string;
    summaryIndex?: number;
    threadId?: string;
    delta?: string;
    item?: CodexItem;
    turn?: {status: string; error?: {message: string}};
  };
}

// Run a decision-only thread. The host executes every registered project tool.
export async function invokeCodexDecision(
  executable: string,
  prefix: string[],
  req: LocalCliInvokeRequest,
  model: string,
): Promise<LocalCliInvokeResult> {
  const started = Date.now();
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
  let final = '';
  let threadId = '';
  let commentary = false;
  let lastSummaryPart: string | undefined;
  let commentarySerial = 0;
  let diagnostic = '';
  return await new Promise<LocalCliInvokeResult>(resolve => {
    let settled = false;
    const send = (message: object) => {
      if (!settled) child.stdin.write(JSON.stringify(message) + '\n');
    };
    const finish = (error = '', timedOut = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', abort);
      lines.close();
      child.stdin.end();
      const killTimer = setTimeout(() => child.kill(), 1500);
      killTimer.unref();
      child.once('close', () => clearTimeout(killTimer));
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
    child.on('error', e => finish(e.message));
    child.stdin.on('error', e => finish(e.message));
    child.stderr.setEncoding('utf8').on('data', chunk => {
      diagnostic = (diagnostic + chunk).slice(-1200);
    });
    child.on('close', code =>
      finish('Codex 连接提前关闭 (' + code + ')。' + diagnostic),
    );
    if (req.signal?.aborted) return abort();
    req.signal?.addEventListener('abort', abort, {once: true});
    lines.on('line', line => {
      if (settled) return;
      let ev: RpcEvent;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (!ev || typeof ev !== 'object') return;
      if (ev.error) return finish(ev.error.message || 'Codex 请求失败。');
      if (ev.method && ev.id !== undefined) {
        send({
          id: ev.id,
          error: {
            code: -32601,
            message: 'Native tool calls are disabled for this thread.',
          },
        });
        return;
      }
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
        for (const name of Object.keys(ev.result?.config?.mcp_servers ?? {})) {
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
        threadId = ev.result?.thread?.id ?? '';
        if (!threadId || ev.result?.model !== model)
          return finish('Codex 没有启动所选模型 ' + model + '。');
        const effort =
          req.thinkingLevel === 'off'
            ? 'minimal'
            : req.thinkingLevel === 'max' ? 'xhigh' : (req.thinkingLevel ?? 'low');
        send({
          id: 4,
          method: 'turn/start',
          params: {
            threadId,
            effort,
            summary: 'auto',
            environments: [],
            input: [{type: 'text', text: req.userPrompt, text_elements: []}],
          },
        });
      } else if (threadId && ev.params?.threadId === threadId) {
        const p = ev.params;
        if (ev.method === 'turn/plan/updated' && req.onPlan) {
          const plan = readProviderPlan(p.plan);
          if (plan) req.onPlan(plan);
        }
        if (ev.method === 'item/reasoning/summaryTextDelta' && p.delta) {
          const part = String(p.itemId ?? '') + ':' + String(p.summaryIndex ?? 0);
          req.onProgress?.('summary', (lastSummaryPart !== undefined && part !== lastSummaryPart ? '\n\n' : '') + p.delta);
          lastSummaryPart = part;
        }
        if (ev.method === 'item/completed' && p.item?.type === 'agentMessage' &&
          p.item.phase === 'commentary' && typeof p.item.text === 'string' && p.item.text.trim()) {
          req.onCommentary?.(p.item.id ?? String(++commentarySerial), p.item.text);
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
    });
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
