import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash, randomUUID} from 'node:crypto';
import {sha256Canonical} from '../core/canonical-json.ts';
import process from 'node:process';
import {ForgeError} from '../../shared/errors.ts';

export const BENCHMARK_PI_MODEL = 'opencode-go/deepseek-v4.1-flash';
export const BENCHMARK_MODEL_LOCK_ENV = 'HARNESSLESS_BENCHMARK_MODEL_LOCK';
export const BENCHMARK_MODEL_LOCK_VALUE = `pi@${BENCHMARK_PI_MODEL}`;

export const BENCHMARK_MODEL_SECONDS_ENV =
  'HARNESSLESS_BENCHMARK_MODEL_SECONDS';
export const BENCHMARK_VERIFY_SECONDS_ENV =
  'HARNESSLESS_BENCHMARK_VERIFY_SECONDS';
export const BENCHMARK_DESKTOP_VIEW_ENV = 'HARNESSLESS_BENCHMARK_DESKTOP_VIEW';

export function benchmarkDesktopView(): boolean {
  return (
    process.env[BENCHMARK_DESKTOP_VIEW_ENV] === '1' && benchmarkModelLocked()
  );
}

export function benchmarkTimeoutMs(kind: 'model' | 'verify'): number {
  const model = kind === 'model';
  const raw =
    process.env[
      model ? BENCHMARK_MODEL_SECONDS_ENV : BENCHMARK_VERIFY_SECONDS_ENV
    ];
  const seconds = raw === undefined ? (model ? 300 : 120) : Number(raw);
  if (
    !Number.isSafeInteger(seconds) ||
    seconds < 1 ||
    seconds > (model ? 900 : 3600)
  ) {
    throw new ForgeError('VALIDATION_ERROR', '基准时间预算超出允许范围。', 400);
  }
  return seconds * 1000;
}

type Outcome =
  'ok' | 'failed' | 'timeout' | 'blocked' | 'model-mismatch' | 'unattested';
type Route =
  | 'local-cli'
  | 'offline-gateway'
  | 'legacy-adapter'
  | 'interactive-terminal'
  | 'rest';

export interface ChiefModelSource {
  readonly sessionId: string;
  readonly postId: string;
  readonly step: number;
  readonly phase: 'decision' | 'tool';
  readonly callId?: string;
}
const chiefSource = new AsyncLocalStorage<{
  source: ChiefModelSource;
  persist?: (receipt: BenchmarkModelEvidence) => void;
}>();
export function withChiefModelSource<T>(
  source: ChiefModelSource,
  fn: () => T,
  persist?: (receipt: BenchmarkModelEvidence) => void,
): T {
  return chiefSource.run({source, persist}, fn);
}
function decodedDecisionHashes(raw: string) {
  const text = raw.trim();
  try {
    const obj = JSON.parse(
      text.startsWith('```json\n') && text.endsWith('```')
        ? text.slice(8, -3)
        : text,
    );
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    if (Object.keys(obj).length === 1 && Array.isArray(obj.parallel))
      return {
        batchHash: sha256Canonical(obj.parallel),
        batchMembers: obj.parallel.map((member: unknown) => {
          if (!member || typeof member !== 'object') return null;
          const call = member as Record<string, unknown>;
          return typeof call.tool === 'string' &&
            call.args &&
            typeof call.args === 'object'
            ? {tool: call.tool, argumentHash: sha256Canonical(call.args)}
            : null;
        }),
      };
    if (Object.keys(obj).length === 1 && typeof obj.final === 'string')
      return {
        finalTextHash: createHash('sha256').update(obj.final).digest('hex'),
      };
    if (
      typeof obj.tool === 'string' &&
      obj.args &&
      typeof obj.args === 'object' &&
      !Array.isArray(obj.args)
    )
      return {toolName: obj.tool, argumentsHash: sha256Canonical(obj.args)};
  } catch {
    /* Invalid protocol output is attested by its raw hash only. */
  }
  return {};
}

export interface BenchmarkModelEvidence {
  readonly receiptId?: string;
  readonly finalTextHash?: string;
  readonly toolName?: string;
  readonly argumentsHash?: string;
  readonly batchHash?: string;
  readonly batchMembers?: readonly ({
    tool: string;
    argumentHash: string;
  } | null)[];
  readonly chiefSource?: ChiefModelSource;
  readonly outputHash?: string;
  readonly route: Route;
  readonly requestedModel: typeof BENCHMARK_PI_MODEL;
  readonly actualModels: readonly string[];
  readonly outcome: Outcome;
  readonly durationMs: number;
  readonly 失败原因?: string;
  readonly 结束状态?: readonly string[];
  readonly 回复形态?: readonly string[];
}

const evidence: BenchmarkModelEvidence[] = [];

const pinnedInvocations = new AsyncLocalStorage<true>();
export function withPinnedBenchmarkModel<T>(invoke: () => T): T {
  return pinnedInvocations.run(true, invoke);
}
export function benchmarkModelLocked(): boolean {
  const flag = process.env[BENCHMARK_MODEL_LOCK_ENV];
  if (flag === undefined) return pinnedInvocations.getStore() === true;
  if (flag === BENCHMARK_MODEL_LOCK_VALUE) return true;
  throw new ForgeError(
    'VALIDATION_ERROR',
    '基准模型锁无效。请使用精确的 Pi 模型锁标志。',
    400,
  );
}

export function readBenchmarkModelEvidence(): readonly BenchmarkModelEvidence[] {
  return evidence.map(entry => ({
    ...entry,
    actualModels: [...entry.actualModels],
  }));
}

export function blockBenchmarkModelRoute(route: Route): never {
  evidence.push({
    route,
    requestedModel: BENCHMARK_PI_MODEL,
    actualModels: [],
    outcome: 'blocked',
    durationMs: 0,
  });
  throw new ForgeError('POLICY_DENIED', '基准模型锁拒绝这条调用路径。', 403);
}

export function assertBenchmarkLocalModel(
  cli: string,
  model?: string,
): boolean {
  const locked = benchmarkModelLocked();
  if (locked && (cli !== 'pi' || model !== BENCHMARK_PI_MODEL)) {
    blockBenchmarkModelRoute('local-cli');
  }
  return locked;
}

// Only persist a category. Providers can include request bodies and credentials
// in error descriptions, so raw model events never belong in the journal.
export function providerFailureCategory(message: string): string {
  if (
    /429|quota|rate.?limit|usage.limit|余额|额度|too many requests|insufficient.credit/i.test(
      message,
    )
  )
    return '用量或速率限制';
  if (
    /401|403|authoriz|authenticat|api.key|forbidden|unauth|权限/i.test(message)
  )
    return '身份或权限错误';
  if (
    /context.length|context.window|too many tokens|maximum.context|input.*too long/i.test(
      message,
    )
  )
    return '上下文超限';
  if (/timeout|timed out|deadline/i.test(message)) return '上游超时';
  if (
    /ECONN|fetch failed|network|socket|connection|ENOTFOUND|DNS/i.test(message)
  )
    return '模型服务连接失败';
  if (
    /capacity|overload|temporarily|unavailable|502|503|504|500|internal.server/i.test(
      message,
    )
  )
    return '上游服务暂不可用';
  if (
    /invalid.request|bad.request|unsupported|invalid.argument|400/i.test(
      message,
    )
  )
    return '上游拒绝请求参数';
  if (/abort|cancel/i.test(message)) return '请求中断';
  return '上游返回未分类错误';
}

export function recordBenchmarkPiResult(
  stdout: string,
  result: {
    readonly ok: boolean;
    readonly timedOut: boolean;
    readonly durationMs: number;
    readonly text?: string;
    readonly stderr?: string;
    readonly exitCode?: number | null;
  },
  recordEvidence = true,
): Outcome {
  const actualModels = new Set<string>();
  let missingIdentity = false;
  let completed = false;
  let failureReason: string | undefined;
  const stopReasons = new Set<string>();
  const contentTypes = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trimStart().startsWith('{')) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (!value || typeof value !== 'object' || !('type' in value)) continue;
    if (value.type !== 'message_end' && value.type !== 'turn_end') continue;
    if (
      !('message' in value) ||
      !value.message ||
      typeof value.message !== 'object'
    )
      continue;
    const message = value.message as Record<string, unknown>;
    if (message['role'] !== 'assistant') continue;
    if (
      message['stopReason'] === 'error' ||
      message['stopReason'] === 'aborted'
    ) {
      failureReason = providerFailureCategory(
        String(message['errorMessage'] ?? message['stopReason']),
      );
    }
    if (message['stopReason'] === 'length') failureReason = '输出长度达到上限';
    const knownReasons = ['stop', 'length', 'toolUse', 'aborted', 'error'];
    const reason = String(message['stopReason'] ?? '');
    stopReasons.add(knownReasons.includes(reason) ? reason : '其他');
    if (Array.isArray(message['content'])) {
      for (const block of message['content']) {
        const kind = block?.type;
        if (kind === 'text') {
          const t = typeof block.text === 'string' ? block.text.trim() : '';
          contentTypes.add(
            !t
              ? '空文本'
              : /<[｜|]DSML[｜|]/.test(t)
                ? '含工具标记的文本'
                : '正文',
          );
        } else if (kind === 'thinking') contentTypes.add('推理');
        else if (kind === 'toolCall') contentTypes.add('工具请求');
        else contentTypes.add('其他');
      }
    }
    const provider = message['provider'];
    const model = message['model'];
    if (
      typeof provider !== 'string' ||
      !/^[a-z0-9._-]{1,80}$/i.test(provider) ||
      typeof model !== 'string' ||
      !/^[a-z0-9._:/-]{1,140}$/i.test(model)
    ) {
      missingIdentity = true;
      continue;
    }
    actualModels.add(`${provider}/${model}`);
    if (message['stopReason'] === 'stop' && Array.isArray(message['content'])) {
      completed ||= message['content'].some(
        (block: unknown) =>
          block !== null &&
          typeof block === 'object' &&
          'type' in block &&
          block.type === 'text' &&
          'text' in block &&
          typeof block.text === 'string' &&
          block.text.trim().length > 0,
      );
    }
  }
  let outcome: Outcome = 'ok';
  if ([...actualModels].some(model => model !== BENCHMARK_PI_MODEL))
    outcome = 'model-mismatch';
  else if (result.timedOut) outcome = 'timeout';
  else if (!result.ok) outcome = 'failed';
  else if (missingIdentity || actualModels.size !== 1 || !completed)
    outcome = 'unattested';
  if (recordEvidence) {
    const context = chiefSource.getStore();
    const entry: BenchmarkModelEvidence = {
      ...(context
        ? {
            chiefSource: context.source,
            receiptId: randomUUID(),
            ...(context.source.phase === 'decision' &&
            typeof result.text === 'string'
              ? decodedDecisionHashes(result.text)
              : {}),
            ...(typeof result.text === 'string'
              ? {
                  outputHash: createHash('sha256')
                    .update(result.text)
                    .digest('hex'),
                }
              : {}),
          }
        : {}),
      route: 'local-cli',
      requestedModel: BENCHMARK_PI_MODEL,
      actualModels: [...actualModels],
      outcome,
      durationMs: result.durationMs,
      ...(outcome !== 'ok' && {
        结束状态: [...stopReasons],
        回复形态: [...contentTypes],
        失败原因:
          failureReason ??
          (result.timedOut
            ? '本地调用超时'
            : result.stderr
              ? providerFailureCategory(result.stderr)
              : result.exitCode
                ? `CLI 退出码 ${result.exitCode}`
                : '没有已完成的可核验回复'),
      }),
    };
    evidence.push(entry);
    context?.persist?.(entry);
  }
  return outcome;
}

export function assertBenchmarkRestRoute(
  method: string,
  path: string,
  sessionId?: string | null,
): void {
  if (!benchmarkModelLocked()) return;
  if (method === 'GET' && path === '/api/v4/threads' && sessionId?.trim()) {
    return;
  }
  if (
    (method === 'GET' || method === 'PATCH') &&
    /^\/api\/v4\/sessions\/[^/]+\/verification$/.test(path)
  ) {
    return;
  }
  if (
    method === 'POST' &&
    /^\/api\/v4\/sessions\/[^/]+\/swarm\/threads\/(?:sw|wk)-[a-f0-9]{8}\/candidate\/certify$/.test(
      path,
    )
  )
    return;
  if (
    method === 'GET' &&
    /^\/api\/v4\/sessions\/[^/]+\/swarm\/threads\/(?:sw|wk)-[a-f0-9]{8}\/candidate$/.test(
      path,
    )
  )
    return;
  if (
    benchmarkDesktopView() &&
    ((method === 'POST' &&
      ['/api/v4/bot/quick-chat', '/api/v4/new-project'].includes(path)) ||
      (method === 'GET' &&
        (/^\/api\/v4\/(?:inbox|tasks|notes|meetings|whiteboards|workflows)$/.test(
          path,
        ) ||
          /^\/api\/v4\/(?:meetings|whiteboards)\/[^/]+$/.test(path) ||
          /^\/api\/v4\/dashboard\/(?:layout|metrics)$/.test(path))))
  )
    return;
  if (
    benchmarkDesktopView() &&
    method === 'GET' &&
    ([
      '/api/events',
      '/api/v4/bootstrap',
      '/api/v4/superagent/overview',
      '/api/v4/theme',
      '/api/v4/gateway',
      '/api/v4/cli/detected',
      '/api/v4/terminals',
    ].includes(path) ||
      /^\/api\/v4\/sessions\/[^/]+\/(?:commands\/approvals|twin-graph)$/.test(
        path,
      ))
  )
    return;
  if (
    method === 'POST' &&
    ['/api/v4/onboard-folder', '/api/v4/bot/inbox'].includes(path)
  )
    return;
  const route = /^\/api\/v4\/sessions\/[^/]+(\/turn|\/collab\/posts)?$/.exec(
    path,
  );
  if (
    route &&
    ((method === 'GET' && route[1] !== '/turn') ||
      (method === 'POST' &&
        (route[1] === '/turn' || route[1] === '/collab/posts')))
  )
    return;
  blockBenchmarkModelRoute('rest');
}
