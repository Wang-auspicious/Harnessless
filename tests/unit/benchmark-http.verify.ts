import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer, type RequestListener} from 'node:http';
import {test} from 'node:test';
import {setTimeout} from 'node:timers';
import {
  BenchmarkHttpError,
  requestBenchmarkJson,
} from '../../scripts/benchmark-http.ts';

async function withServer(
  listener: RequestListener,
  run: (base: string) => Promise<void>,
): Promise<void> {
  const server = createServer(listener);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

test('product benchmark accepts delayed headers and transmits the full UTF-8 JSON request', async () => {
  const body = {content: '首行中文\r\n**保留第二行与“引号”**'};
  let received: unknown;
  await withServer(
    (req, res) => {
      let text = '';
      req.setEncoding('utf8');
      req.on('data', chunk => {
        text += String(chunk);
      });
      req.once('end', () => {
        received = {
          method: req.method,
          language: req.headers['x-forge-language'],
          authorized: req.headers.authorization === 'Bearer fixture-token',
          body: JSON.parse(text),
        };
        setTimeout(
          () => res.end(JSON.stringify({reply: '延迟后正常响应'})),
          100,
        ).unref();
      });
    },
    async base => {
      const response = await requestBenchmarkJson(`${base}/collab/posts`, {
        token: 'fixture-token',
        body,
        signal: AbortSignal.timeout(5000),
      });
      assert.deepEqual(response, {reply: '延迟后正常响应'});
      assert.deepEqual(received, {
        method: 'POST',
        language: 'zh-CN',
        authorized: true,
        body,
      });
    },
  );
});

test('product benchmark classifies the explicit deadline before headers and cancellation during a partial body', async () => {
  await withServer(
    (_req, _res) => undefined,
    async base => {
      await assert.rejects(
        requestBenchmarkJson(base, {
          token: 'fixture-token',
          signal: AbortSignal.timeout(60),
        }),
        {name: 'BenchmarkHttpError', category: 'deadline-exceeded'},
      );
    },
  );

  const controller = new AbortController();
  await withServer(
    (_req, res) => {
      res.write('{"sensitive request":');
      setTimeout(
        () => controller.abort(new Error('private cancellation reason')),
        80,
      ).unref();
    },
    async base => {
      await assert.rejects(
        requestBenchmarkJson(base, {
          token: 'fixture-token',
          signal: controller.signal,
        }),
        (error: unknown) => {
          assert.ok(error instanceof BenchmarkHttpError);
          assert.equal(error.category, 'canceled');
          assert.doesNotMatch(error.message, /sensitive|private|fixture-token/);
          return true;
        },
      );
    },
  );
});

test('product benchmark errors expose status and category without server response content', async () => {
  await withServer(
    (req, res) => {
      if (req.url === '/failed') res.statusCode = 503;
      res.end('private body from server');
    },
    async base => {
      for (const [path, category, httpStatus] of [
        ['/failed', 'http-status', 503],
        ['/invalid', 'invalid-response', undefined],
      ] as const) {
        await assert.rejects(
          requestBenchmarkJson(`${base}${path}`, {
            token: 'fixture-token',
            signal: AbortSignal.timeout(5000),
          }),
          (error: unknown) => {
            assert.ok(error instanceof BenchmarkHttpError);
            assert.equal(error.category, category);
            assert.equal(error.httpStatus, httpStatus);
            assert.doesNotMatch(error.message, /private body|fixture-token/);
            return true;
          },
        );
      }
    },
  );
});
