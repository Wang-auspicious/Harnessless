import type {TurnNoticeRecord, TurnRetryState} from '../../shared/v4-types.ts';

export const DEFAULT_MAX_RETRY_ATTEMPTS = 10;

export class ModelGatewayCallError extends Error {
  readonly notice: TurnNoticeRecord;

  constructor(notice: TurnNoticeRecord) {
    super(notice.details || notice.label);
    this.name = 'ModelGatewayCallError';
    this.notice = notice;
  }
}

export function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = 'name' in error ? String(error.name) : '';
  return name === 'AbortError' || name === 'ChiefTurnStopped';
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
      : String(input.error ?? ''));
  const parsed = extractErrorTextFromBody(bodyRaw);
  const bodyMsg = parsed.message || bodyRaw;
  const combined = `${parsed.errorType ?? ''} ${bodyMsg}`.trim();
  const status = input.statusCode;

  const prefix = status
    ? `Request rejected (${status})${input.providerName ? ` · ${input.providerName}` : ''}`
    : `${input.providerName ?? 'Model gateway'}`;
  const formattedDetails = bodyMsg ? `${prefix}: ${bodyMsg}` : prefix;

  const isHardUsageLimit =
    /FreeUsageLimitError|GoUsageLimitError|usage limit reached|insufficient_quota|quota exhausted|exceeded your current quota|monthly limit|daily limit/i.test(
      combined,
    ) ||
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
    /model_not_found|unknown model|model_not_in_accessible_catalog|deprecated|retired|does not exist/i.test(
      combined,
    )
  ) {
    return {
      kind: 'model_unavailable',
      label: isEn ? 'Selected model is unavailable' : '所选模型不可用',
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
    /unauthorized|invalid.?api.?key|authentication|forbidden|not authenticated|not logged in/i.test(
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

  const isTransient =
    (status !== undefined &&
      [408, 409, 425, 500, 502, 503, 504, 529].includes(status)) ||
    /ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EPIPE|fetch failed|network error|timeout|timed out|overloaded|bad gateway|service unavailable/i.test(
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
    attempt += 1;
    try {
      return await operation(attempt);
    } catch (error) {
      if (options.signal?.aborted || isAbortLikeError(error)) {
        throw error;
      }
      const notice =
        error instanceof ModelGatewayCallError ? error.notice : undefined;
      const canRetry =
        attempt <= maxRetries && (notice ? Boolean(notice.retryable) : true);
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
        statusCode: notice?.statusCode,
        reason:
          notice?.label ??
          (error instanceof Error ? error.message : String(error)),
      });
      await delayWithSignal(retryInMs, options.signal);
    }
  }
}
