import {
  isProviderUsageLimit,
  modelAccessDenied,
  modelUnavailableLabel,
} from '../../shared/turn-notice-classifier.ts';
import type {TurnNoticeRecord, TurnRetryState} from '../../shared/v4-types.ts';

export const DEFAULT_MAX_RETRY_ATTEMPTS = 10;

const TIMEOUT_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ESOCKETTIMEDOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
]);

const TRANSIENT_STATUS_CODES = new Set([
  408, 409, 425, 500, 502, 503, 504, 529,
]);

const HARD_CLIENT_STATUS_CODES = new Set([400, 422]);

const NON_RETRYABLE_ERROR_CODES = new Set([
  'EACCES',
  'EPERM',
  'UND_ERR_INVALID_ARG',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

export class ModelGatewayCallError extends Error {
  readonly notice: TurnNoticeRecord;

  constructor(notice: TurnNoticeRecord) {
    super(notice.details || notice.label);
    this.name = 'ModelGatewayCallError';
    this.notice = notice;
  }
}

function readErrorProps(error: unknown): {
  readonly name: string;
  readonly message: string;
  readonly code: string;
  readonly cause: unknown;
  readonly errors?: readonly unknown[];
} | null {
  if (!error || typeof error !== 'object') return null;
  const rec = error as Record<string, unknown>;
  return {
    name: typeof rec.name === 'string' ? rec.name : '',
    message: typeof rec.message === 'string' ? rec.message : '',
    code: typeof rec.code === 'string' ? rec.code : '',
    cause: rec.cause,
    errors: Array.isArray(rec.errors) ? rec.errors : undefined,
  };
}

function findInErrorChain<T>(
  error: unknown,
  pick: (
    props: NonNullable<ReturnType<typeof readErrorProps>>,
  ) => T | undefined,
  depth = 0,
  seen = new Set<object>(),
): T | undefined {
  if (depth >= 6 || !error || typeof error !== 'object') return undefined;
  if (seen.has(error)) return undefined;
  seen.add(error);
  const props = readErrorProps(error);
  if (!props) return undefined;
  const direct = pick(props);
  if (direct !== undefined) return direct;
  if (props.errors) {
    for (const inner of props.errors) {
      const nested = findInErrorChain(inner, pick, depth + 1, seen);
      if (nested !== undefined) return nested;
    }
  }
  return findInErrorChain(props.cause, pick, depth + 1, seen);
}

export function isTimeoutLikeError(error: unknown): boolean {
  const isSupervisorStop = findInErrorChain(error, props =>
    props.name === 'ChiefTurnStopped' ? true : undefined,
  );
  if (isSupervisorStop) return false;

  return Boolean(
    findInErrorChain(error, props => {
      if (
        props.name === 'TimeoutError' ||
        TIMEOUT_ERROR_CODES.has(props.code.toUpperCase()) ||
        /\b(?:aborted due to timeout|timed out|timeout exceeded|idle timeout|hard ceiling exceeded|ETIMEDOUT)\b/i.test(
          props.message,
        )
      ) {
        return true;
      }
      return undefined;
    }),
  );
}

export function isAbortLikeError(error: unknown): boolean {
  const isSupervisorStop = findInErrorChain(error, props =>
    props.name === 'ChiefTurnStopped' ? true : undefined,
  );
  if (isSupervisorStop) return true;
  if (isTimeoutLikeError(error)) return false;

  return Boolean(
    findInErrorChain(error, props => {
      if (
        props.name === 'AbortError' ||
        /^(?:aborted|this operation was aborted|the operation was aborted)$/i.test(
          props.message.trim(),
        )
      ) {
        return true;
      }
      return undefined;
    }),
  );
}

export function computeRetryDelayMs(attempt: number): number {
  const safeAttempt = Math.max(1, attempt);
  const baseMs = Math.min(1000 * 2 ** (safeAttempt - 1), 30_000);
  const jitter = 0.75 + Math.random() * 0.5;
  return Math.round(baseMs * jitter);
}

export function parseRetryAfterMs(
  retryAfterHeader?: string | null,
  bodyText?: string,
): number | undefined {
  if (retryAfterHeader) {
    const trimmed = retryAfterHeader.trim();
    const numericSec = Number(trimmed);
    if (Number.isFinite(numericSec) && numericSec > 0) {
      return Math.round(numericSec * 1000);
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      const delta = parsedDate - Date.now();
      if (delta > 0) return Math.round(delta);
    }
  }
  if (bodyText) {
    const resetMatch = /reset after\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/i.exec(
      bodyText,
    );
    if (resetMatch) {
      const h = Number(resetMatch[1] ?? 0);
      const m = Number(resetMatch[2] ?? 0);
      const s = Number(resetMatch[3] ?? 0);
      const totalMs = (h * 3600 + m * 60 + s) * 1000;
      if (totalMs > 0) return totalMs;
    }
  }
  return undefined;
}

function extractErrorTextFromBody(rawBody: string): {
  readonly message: string;
  readonly errorType?: string;
} {
  const trimmed = rawBody.trim();
  if (!trimmed) return {message: ''};
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: {message?: unknown; type?: unknown; code?: unknown};
      message?: unknown;
      type?: unknown;
    };
    const msg =
      typeof parsed?.error?.message === 'string'
        ? parsed.error.message
        : typeof parsed?.message === 'string'
          ? parsed.message
          : trimmed;
    const errorType =
      typeof parsed?.error?.type === 'string'
        ? parsed.error.type
        : typeof parsed?.error?.code === 'string'
          ? parsed.error.code
          : typeof parsed?.type === 'string'
            ? parsed.type
            : undefined;
    return {message: msg, errorType};
  } catch {
    return {message: trimmed};
  }
}

function extractHttpStatusFromText(raw: string): number | undefined {
  const match =
    /^(?:Error:\s*)?(400|401|403|404|408|409|410|422|425|429|500|502|503|504|529)(?::|\s|$)/i.exec(
      raw,
    ) ??
    /\b(?:HTTP(?:\/\d\.\d)?\s+|Request rejected \(|status(?:\s*code)?[:=\s]+)(400|401|403|404|408|409|410|422|425|429|500|502|503|504|529)\b/i.exec(
      raw,
    );
  return match?.[1] ? Number(match[1]) : undefined;
}

export function classifyModelFailure(input: {
  readonly statusCode?: number;
  readonly rawBody?: string;
  readonly retryAfterHeader?: string | null;
  readonly error?: unknown;
  readonly providerName?: string;
  readonly modelId?: string;
  readonly isEn?: boolean;
}): TurnNoticeRecord {
  const isEn = input.isEn !== false;
  if (isAbortLikeError(input.error)) {
    return {
      kind: 'interrupted',
      label: isEn ? 'Session was interrupted' : '会话已中断',
      providerName: input.providerName,
      modelId: input.modelId,
      retryable: false,
    };
  }

  const bodyRaw =
    input.rawBody?.trim() ||
    (input.error instanceof Error
      ? input.error.message
      : readErrorProps(input.error)?.message || String(input.error ?? ''));
  const parsed = extractErrorTextFromBody(bodyRaw);
  const bodyMsg = parsed.message || bodyRaw;
  const combined = `${parsed.errorType ?? ''} ${bodyMsg} ${bodyRaw}`.trim();
  const status = input.statusCode ?? extractHttpStatusFromText(bodyRaw);

  const prefix = status
    ? `Request rejected (${status})${input.providerName ? ` · ${input.providerName}` : ''}`
    : `${input.providerName ?? 'Model gateway'}`;
  const formattedDetails = bodyMsg ? `${prefix}: ${bodyMsg}` : prefix;

  const isHardUsageLimit =
    isProviderUsageLimit(combined) ||
    (status === 429 && /reset after\s+\d+[hm]/i.test(combined));

  if (isHardUsageLimit) {
    return {
      kind: 'usage_limit',
      label: isEn ? 'Usage limit reached' : '已达到使用额度上限',
      details: formattedDetails,
      statusCode: status ?? 429,
      errorType: parsed.errorType ?? 'usage_limit',
      providerName: input.providerName,
      modelId: input.modelId,
      retryable: false,
    };
  }

  if (status === 429 || /rate.?limit|too many requests/i.test(combined)) {
    return {
      kind: 'rate_limit',
      label: isEn ? 'Rate limit reached' : '请求速率受限',
      details: formattedDetails,
      statusCode: status ?? 429,
      errorType: parsed.errorType ?? 'rate_limit',
      providerName: input.providerName,
      modelId: input.modelId,
      retryable: true,
    };
  }

  if (
    status === 404 ||
    status === 410 ||
    modelAccessDenied(combined) ||
    /model_not_found|unknown model|ModelDeprecated|deprecated|retired|does not exist/i.test(
      combined,
    )
  ) {
    return {
      kind: 'model_unavailable',
      label: modelUnavailableLabel(combined, input.modelId, isEn),
      details: formattedDetails,
      statusCode: status ?? 404,
      errorType: parsed.errorType ?? 'model_unavailable',
      providerName: input.providerName,
      modelId: input.modelId,
      retryable: false,
    };
  }

  if (
    status === 401 ||
    status === 403 ||
    /unauthorized|invalid.?api.?key|authentication|forbidden|not authenticated|not logged in|sign-in required/i.test(
      combined,
    )
  ) {
    return {
      kind: 'auth',
      label: isEn ? 'Authentication required' : '需要鉴权或重新登录',
      details: formattedDetails,
      statusCode: status ?? 401,
      errorType: parsed.errorType ?? 'auth_error',
      providerName: input.providerName,
      modelId: input.modelId,
      retryable: false,
    };
  }

  const hasPermanentErrorCode = Boolean(
    findInErrorChain(input.error, props =>
      NON_RETRYABLE_ERROR_CODES.has(props.code.toUpperCase())
        ? true
        : undefined,
    ),
  );

  if (
    hasPermanentErrorCode ||
    (status !== undefined && HARD_CLIENT_STATUS_CODES.has(status)) ||
    /invalid_request_error|bad request|context_length_exceeded|maximum context length|not found on PATH|executable not found|\bENOENT\b|\bEACCES\b|禁止原生工具/i.test(
      combined,
    )
  ) {
    return {
      kind: 'error',
      label: isEn ? 'Model request failed' : '模型调用失败',
      details: formattedDetails,
      statusCode: status,
      errorType: parsed.errorType ?? 'invalid_request',
      providerName: input.providerName,
      modelId: input.modelId,
      retryable: false,
    };
  }

  if (/\bhard ceiling exceeded\b/i.test(combined)) {
    return {
      kind: 'error',
      label: isEn ? 'Model turn exceeded time limit' : '模型单轮执行超过时限',
      details: formattedDetails,
      statusCode: status,
      errorType: parsed.errorType ?? 'hard_ceiling_timeout',
      providerName: input.providerName,
      modelId: input.modelId,
      retryable: false,
    };
  }

  if (isTimeoutLikeError(input.error)) {
    return {
      kind: 'error',
      label: isEn ? 'Model request timed out' : '模型请求超时',
      details: formattedDetails,
      statusCode: status,
      errorType: parsed.errorType ?? 'timeout',
      providerName: input.providerName,
      modelId: input.modelId,
      retryable: true,
    };
  }

  const isTransient =
    (status !== undefined && TRANSIENT_STATUS_CODES.has(status)) ||
    /ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EPIPE|ECONNABORTED|UND_ERR_SOCKET|ERR_STREAM_PREMATURE_CLOSE|socket hang up|fetch failed|network error|provider connection failed|timeout|timed out|overloaded|bad gateway|service unavailable|empty response|no response|stream ended|premature close|unexpected end/i.test(
      combined,
    );

  return {
    kind: 'error',
    label:
      status && status >= 500
        ? isEn
          ? 'Model service temporarily unavailable'
          : '模型服务暂时不可用'
        : isEn
          ? 'Model request failed'
          : '模型调用失败',
    details: formattedDetails,
    statusCode: status,
    errorType: parsed.errorType,
    providerName: input.providerName,
    modelId: input.modelId,
    retryable: isTransient,
  };
}

export function delayWithSignal(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException('Aborted', 'AbortError'),
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason instanceof Error
          ? signal.reason
          : new DOMException('Aborted', 'AbortError'),
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, {once: true});
  });
}

export async function retryWithBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  options: {
    readonly maxRetries?: number;
    readonly signal?: AbortSignal;
    readonly onRetry?: (retry: TurnRetryState) => void;
    readonly computeDelayMs?: (
      attempt: number,
      error: unknown,
    ) => number | undefined;
  } = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRY_ATTEMPTS;
  let attempt = 0;

  while (true) {
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new DOMException('Aborted', 'AbortError');
    }
    attempt += 1;
    try {
      return await operation(attempt);
    } catch (error) {
      if (options.signal?.aborted || isAbortLikeError(error)) {
        throw error;
      }
      const notice =
        error instanceof ModelGatewayCallError
          ? error.notice
          : classifyModelFailure({error});
      const canRetry = attempt <= maxRetries && Boolean(notice.retryable);
      if (!canRetry) {
        throw error;
      }
      const customDelay = options.computeDelayMs?.(attempt, error);
      const retryInMs = Math.min(
        customDelay && customDelay > 0
          ? customDelay
          : computeRetryDelayMs(attempt),
        45_000,
      );
      options.onRetry?.({
        attempt,
        maxRetries,
        retryInMs,
        nextAttemptAt: new Date(Date.now() + retryInMs).toISOString(),
        statusCode: notice.statusCode,
        reason:
          notice.label ??
          (error instanceof Error ? error.message : String(error)),
      });
      await delayWithSignal(retryInMs, options.signal);
    }
  }
}
