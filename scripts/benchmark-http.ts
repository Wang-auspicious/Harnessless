import {request} from 'node:http';
import {URL} from 'node:url';

type HttpFailure =
  | 'canceled'
  | 'deadline-exceeded'
  | 'http-status'
  | 'invalid-response'
  | 'transport-error';

export class BenchmarkHttpError extends Error {
  readonly category: HttpFailure;
  readonly httpStatus?: number;

  constructor(category: HttpFailure, httpStatus?: number) {
    const messages: Record<HttpFailure, string> = {
      canceled: '产品接口请求已取消。',
      'deadline-exceeded': '产品接口超过显式等待预算。',
      'http-status': `产品接口返回 HTTP ${httpStatus}。`,
      'invalid-response': '产品接口回复无有效 JSON。',
      'transport-error': '产品接口连接中断。',
    };
    super(messages[category]);
    this.name = 'BenchmarkHttpError';
    this.category = category;
    this.httpStatus = httpStatus;
  }
}

export function requestBenchmarkJson(
  endpoint: string,
  options: {
    readonly token: string;
    readonly signal: AbortSignal;
    readonly body?: unknown;
    readonly method?: 'PATCH';
  },
): Promise<unknown> {
  const {token, signal, body} = options;
  const url = new URL(endpoint);
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  ) {
    return Promise.reject(new BenchmarkHttpError('transport-error'));
  }
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const failure = (): BenchmarkHttpError => {
    if (!signal.aborted) return new BenchmarkHttpError('transport-error');
    return new BenchmarkHttpError(
      signal.reason?.name === 'TimeoutError' ? 'deadline-exceeded' : 'canceled',
    );
  };
  // The explicit signal covers headers and body. node:http has no separate
  // response-header deadline that can expire before a long product turn.
  return new Promise((resolve, reject) => {
    const outbound = request(
      url,
      {
        method: options.method ?? (payload === undefined ? 'GET' : 'POST'),
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Forge-Language': 'zh-CN',
          ...(payload === undefined
            ? {}
            : {'Content-Length': Buffer.byteLength(payload)}),
        },
        signal,
      },
      response => {
        const status = response.statusCode ?? 0;
        response.once('error', () => reject(failure()));
        response.once('aborted', () => reject(failure()));
        if (status < 200 || status >= 300) {
          response.resume();
          reject(new BenchmarkHttpError('http-status', status));
          return;
        }
        response.setEncoding('utf8');
        let text = '';
        response.on('data', chunk => {
          text += String(chunk);
        });
        response.once('end', () => {
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new BenchmarkHttpError('invalid-response'));
          }
        });
      },
    );
    outbound.once('error', () => reject(failure()));
    outbound.end(payload);
  });
}
