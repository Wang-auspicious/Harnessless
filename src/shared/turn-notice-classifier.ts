import type {TurnNoticeKind, TurnNoticeRecord} from './v4-types.ts';

export function isHardCeilingFailure(kind: unknown, reason: unknown): boolean {
  return (
    kind === 'hard_ceiling_timeout' ||
    (typeof reason === 'string' && /\bhard ceiling exceeded\b/i.test(reason))
  );
}

const VALID_NOTICE_KINDS = new Set<TurnNoticeKind>([
  'usage_limit',
  'rate_limit',
  'model_unavailable',
  'auth',
  'interrupted',
  'error',
]);

export function readStoredTurnNotice(
  value: unknown,
): TurnNoticeRecord | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const rec = value as Record<string, unknown>;
  if (
    typeof rec.kind !== 'string' ||
    !VALID_NOTICE_KINDS.has(rec.kind as TurnNoticeKind) ||
    typeof rec.label !== 'string' ||
    !rec.label.trim()
  ) {
    return undefined;
  }
  return {
    kind: rec.kind as TurnNoticeKind,
    label: rec.label.trim(),
    ...(typeof rec.hint === 'string' && rec.hint.trim()
      ? {hint: rec.hint.trim()}
      : {}),
    ...(typeof rec.details === 'string' && rec.details.trim()
      ? {details: rec.details.trim()}
      : {}),
    ...(typeof rec.statusCode === 'number' && Number.isFinite(rec.statusCode)
      ? {statusCode: rec.statusCode}
      : {}),
    ...(typeof rec.errorType === 'string' && rec.errorType.trim()
      ? {errorType: rec.errorType.trim()}
      : {}),
    ...(typeof rec.providerName === 'string' && rec.providerName.trim()
      ? {providerName: rec.providerName.trim()}
      : {}),
    ...(typeof rec.modelId === 'string' && rec.modelId.trim()
      ? {modelId: rec.modelId.trim()}
      : {}),
    ...(typeof rec.retryable === 'boolean' ? {retryable: rec.retryable} : {}),
    ...(typeof rec.settled === 'boolean' ? {settled: rec.settled} : {}),
  };
}

export function isTruncatedOrProtocolFailureText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    /处理器截断|输出被截断|响应被截断|truncated output|response truncated/i.test(
      trimmed,
    ) ||
    /^\[Mailbox Reply\b[\s\S]*待核[。.]?\s*$/m.test(trimmed) ||
    /^(?:Error:\s*)?(?:429\b|HTTP\s+429\b|FreeUsageLimitError|GoUsageLimitError|RateLimitError)/i.test(
      trimmed,
    )
  );
}

export function codexThreadHasActiveWriter(message: string): boolean {
  return /\balready has an active writer\b/i.test(message);
}

export function isProviderUsageLimit(message: string): boolean {
  return /FreeUsageLimitError|GoUsageLimitError|usage limit reached|hit your usage limit\b|insufficient_quota|quota exhausted|exceeded your current quota|monthly limit|daily limit/i.test(
    message,
  );
}

export function modelAccessDenied(text: string): boolean {
  return /model_not_in_accessible_catalog|model unavailable for this account|not supported when using Codex with a ChatGPT account/i.test(
    text,
  );
}

export function modelUnavailableLabel(
  text: string,
  model: string | undefined,
  english: boolean,
) {
  if (!modelAccessDenied(text))
    return english ? 'Selected model is unavailable' : '所选模型不可用';
  const name = model?.trim() || (english ? 'this model' : '当前模型');
  if (/remote compact task|context compaction/i.test(text))
    return english
      ? `This account cannot use ${name} to compact this conversation.`
      : `当前账号无法使用 ${name} 压缩这段对话。`;
  return english
    ? `This account cannot use ${name}.`
    : `当前账号无法使用 ${name}。`;
}

export function classifyTurnFailureText(input: {
  readonly rawText: string;
  readonly isEn?: boolean;
  readonly modelLabel?: string;
  readonly settled?: boolean;
}): TurnNoticeRecord {
  const isEn = input.isEn === true;
  const raw = input.rawText.trim();
  if (codexThreadHasActiveWriter(raw)) {
    return {
      kind: 'error',
      errorType: 'active_writer',
      label: isEn
        ? 'Session in use. This request did not start.'
        : '会话被占用，本次请求未启动',
      details: raw,
      modelId: input.modelLabel,
      retryable: true,
      settled: input.settled,
    };
  }
  const statusMatch =
    /\b(400|401|403|404|408|409|425|429|500|502|503|504|529)\b/.exec(raw);
  const statusCode = statusMatch ? Number(statusMatch[1]) : undefined;

  if (
    isProviderUsageLimit(raw) ||
    /额度上限|配额/.test(raw) ||
    (statusCode === 429 && /reset after\s+\d+[hm]/i.test(raw))
  ) {
    return {
      kind: 'usage_limit',
      label: isEn ? 'Usage limit reached' : '已达到使用额度上限',
      details: raw,
      statusCode: statusCode ?? 429,
      errorType: 'usage_limit',
      modelId: input.modelLabel,
      retryable: false,
      settled: input.settled,
    };
  }

  if (
    statusCode === 429 ||
    /rate.?limit|too many requests|retry.?after|请求速率受限/i.test(raw)
  ) {
    return {
      kind: 'rate_limit',
      label: isEn ? 'Rate limit reached' : '请求速率受限',
      details: raw,
      statusCode: statusCode ?? 429,
      errorType: 'rate_limit',
      modelId: input.modelLabel,
      retryable: true,
      settled: input.settled,
    };
  }

  if (
    statusCode === 404 ||
    modelAccessDenied(raw) ||
    /model_not_found|unknown model|deprecated|retired|does not exist|模型不可用/i.test(
      raw,
    )
  ) {
    return {
      kind: 'model_unavailable',
      label: modelUnavailableLabel(raw, input.modelLabel, isEn),
      details: raw,
      statusCode: statusCode ?? 404,
      errorType: 'model_unavailable',
      modelId: input.modelLabel,
      retryable: false,
      settled: input.settled,
    };
  }

  if (
    statusCode === 401 ||
    statusCode === 403 ||
    /unauthorized|invalid.?api.?key|authentication|forbidden|not authenticated|not logged in|需要鉴权/i.test(
      raw,
    )
  ) {
    return {
      kind: 'auth',
      label: isEn ? 'Authentication required' : '需要鉴权或重新登录',
      details: raw,
      statusCode: statusCode ?? 401,
      errorType: 'auth_error',
      modelId: input.modelLabel,
      retryable: false,
      settled: input.settled,
    };
  }

  if (/aborted|interrupted|会话已中断|运行时中断|用户已停止/i.test(raw)) {
    return {
      kind: 'interrupted',
      label: isEn ? 'Session was interrupted' : '会话已中断',
      details: raw,
      modelId: input.modelLabel,
      retryable: true,
      settled: input.settled,
    };
  }

  if (/处理器截断|输出被截断|响应被截断|truncated|待核/i.test(raw)) {
    return {
      kind: 'error',
      label: isEn
        ? 'Response was truncated — review details or retry'
        : '回复被截断，需核对详情或重试',
      details: raw,
      errorType: 'truncated_output',
      modelId: input.modelLabel,
      retryable: true,
      settled: input.settled,
    };
  }

  const isTransient =
    (statusCode !== undefined &&
      [408, 409, 425, 500, 502, 503, 504, 529].includes(statusCode)) ||
    /ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EPIPE|fetch failed|network error|timeout|timed out|overloaded|bad gateway|service unavailable|无新输出|无响应/i.test(
      raw,
    );

  return {
    kind: 'error',
    label:
      statusCode && statusCode >= 500
        ? isEn
          ? 'Model service temporarily unavailable'
          : '模型服务暂时不可用'
        : isEn
          ? 'Thread execution error'
          : '线程执行异常',
    details: raw,
    statusCode,
    modelId: input.modelLabel,
    retryable: isTransient || true,
    settled: input.settled,
  };
}
