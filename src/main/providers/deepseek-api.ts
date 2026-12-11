import type {ProviderModelEntry} from '../../shared/v4-types.ts';

export const DEEPSEEK_MODELS: readonly ProviderModelEntry[] = [
  {
    id: 'deepseek-flash',
    label: 'DeepSeek Flash',
    contextK: 1000,
    supportsTools: true,
    supportsReasoning: true,
  },
  {
    id: 'deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    contextK: 1000,
    supportsTools: true,
    supportsReasoning: true,
  },
];

export function isDeepSeekOfficial(baseUrl: string): boolean {
  const url = URL.parse(baseUrl);
  return url?.origin === 'https://api.deepseek.com';
}

export function deepSeekModelId(model: string): string {
  return model === 'deepseek-v4.1-flash' ? 'deepseek-flash' : model;
}

export function deepSeekCatalog(
  models: readonly ProviderModelEntry[],
): readonly ProviderModelEntry[] {
  const catalog = new Map(DEEPSEEK_MODELS.map(model => [model.id, model]));
  for (const model of models) {
    const id = deepSeekModelId(model.id);
    if (!catalog.has(id)) catalog.set(id, {...model, id});
  }
  return [...catalog.values()];
}

export function openAiEndpoint(
  baseUrl: string,
  endpoint: 'models' | 'chat/completions',
): string {
  const base = baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  return `${base}/${endpoint}`;
}

export function redactProviderDiagnostic(message: string, secret = ''): string {
  const redacted = secret ? message.replaceAll(secret, '[redacted]') : message;
  return redacted
    .replaceAll(
      new RegExp(String.fromCharCode(27) + '\\[[0-?]*[ -/]*[@-~]', 'g'),
      '',
    )
    .replace(/\b(?:Bearer\s+\S+|sk-[\w-]+)\b/gi, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

export async function providerHttpError(
  res: Response,
  secret: string,
): Promise<string> {
  const id = res.headers.get('x-request-id') ?? res.headers.get('request-id');
  const requestId =
    id && /^[\w.-]{1,100}$/.test(id) && (!secret || !id.includes(secret))
      ? ` (request ${id})`
      : '';
  const response = (await res.json().catch(() => null)) as {
    error?: {message?: unknown};
  } | null;
  const message =
    typeof response?.error?.message === 'string'
      ? redactProviderDiagnostic(response.error.message, secret)
      : '';
  return `HTTP ${res.status}${requestId}${message ? ': ' + message : ''}`;
}

interface StreamToolCall {
  readonly id?: string;
  readonly index: number;
  readonly function?: {readonly name?: string; readonly arguments?: string};
}

export async function readDeepSeekCompletion(
  res: Response,
  onText?: (delta: string) => void,
): Promise<Record<string, unknown>> {
  if (!res.body) throw new Error('Missing DeepSeek response stream');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const calls = new Map<
    number,
    {id: string; type: 'function'; function: {name: string; arguments: string}}
  >();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let usage: unknown;
  let model: string | undefined;
  let finishReason: string | undefined;
  let done = false;
  try {
    while (!done) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, {stream: !chunk.done});
      const lines = buffer.split('\n');
      buffer = chunk.done ? '' : (lines.pop() ?? '');
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          done = true;
          break;
        }
        const part = JSON.parse(payload) as {
          error?: unknown;
          usage?: unknown;
          model?: unknown;
          choices?: {
            finish_reason?: string;
            delta?: {
              content?: string;
              reasoning_content?: string;
              tool_calls?: StreamToolCall[];
            };
          }[];
        };
        if (part.error)
          throw new Error('DeepSeek returned an error during streaming');
        if (typeof part.model === 'string' && part.model) {
          if (model && model !== part.model)
            throw new Error(
              `DeepSeek changed the reported model from ${model} to ${part.model}.`,
            );
          model = part.model;
        }
        usage = part.usage ?? usage;
        const choice = part.choices?.[0];
        finishReason = choice?.finish_reason ?? finishReason;
        const delta = choice?.delta;
        if (delta?.content) {
          content += delta.content;
          onText?.(delta.content);
        }
        reasoning += delta?.reasoning_content ?? '';
        for (const item of delta?.tool_calls ?? []) {
          const call = calls.get(item.index) ?? {
            id: '',
            type: 'function',
            function: {name: '', arguments: ''},
          };
          if (item.id) call.id = item.id;
          call.function.name += item.function?.name ?? '';
          call.function.arguments += item.function?.arguments ?? '';
          calls.set(item.index, call);
        }
      }
      if (chunk.done) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if (!done || !['stop', 'tool_calls'].includes(finishReason ?? ''))
    throw new Error(
      `DeepSeek stream ended without a complete response (${finishReason ?? 'no finish reason'})`,
    );
  const toolCalls = Array.from(calls.entries())
    .sort(([a], [b]) => a - b)
    .map(([, call]) => call);
  if (
    toolCalls.some(call => !call.id || !call.function.name) ||
    new Set(toolCalls.map(call => call.id)).size !== toolCalls.length ||
    (finishReason === 'tool_calls' && toolCalls.length === 0)
  ) {
    throw new Error('DeepSeek returned incomplete tool calls');
  }
  return {
    ...(model ? {model} : {}),
    choices: [
      {
        message: {
          role: 'assistant',
          content: content || null,
          reasoning_content: reasoning,
          tool_calls: toolCalls,
        },
      },
    ],
    usage,
  };
}
