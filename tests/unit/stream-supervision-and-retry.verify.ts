import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  classifyModelFailure,
  isAbortLikeError,
  isTimeoutLikeError,
  ModelGatewayCallError,
  retryWithBackoff,
} from '../../src/main/providers/gateway-resilience.ts';
import {createStreamIdleWatchdog} from '../../src/main/providers/stream-idle-watchdog.ts';
import {reapProcessTree} from '../../src/main/providers/process-tree-reap.ts';
import {ModelGatewayEngine} from '../../src/main/providers/model-gateway.ts';
import {invokeLocalCli} from '../../src/main/providers/local-cli-discovery.ts';
import {resolveFlexibleCliModel} from '../../src/main/providers/flexible-model-resolver.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import type {TurnRetryState} from '../../src/shared/v4-types.ts';

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

test('classifies TimeoutError as retryable transient failure and AbortError/hard errors as non-retryable', async () => {
  const timeoutErr = new DOMException(
    'The operation was aborted due to timeout',
    'TimeoutError',
  );
  const wrappedTimeout = new DOMException('Aborted', 'AbortError');
  (wrappedTimeout as Error & {cause?: unknown}).cause = timeoutErr;
  const abortErr = new DOMException('Aborted', 'AbortError');
  const stoppedErr = Object.assign(new Error('Stopped by operator'), {
    name: 'ChiefTurnStopped',
  });

  assert.equal(isTimeoutLikeError(timeoutErr), true);
  assert.equal(isAbortLikeError(timeoutErr), false);
  assert.equal(isTimeoutLikeError(wrappedTimeout), true);
  assert.equal(isAbortLikeError(wrappedTimeout), false);

  assert.equal(isAbortLikeError(abortErr), true);
  assert.equal(isTimeoutLikeError(abortErr), false);
  assert.equal(isAbortLikeError(stoppedErr), true);
  assert.equal(isTimeoutLikeError(stoppedErr), false);

  assert.equal(classifyModelFailure({error: timeoutErr}).retryable, true);
  assert.equal(classifyModelFailure({error: abortErr}).kind, 'interrupted');
  assert.equal(classifyModelFailure({error: abortErr}).retryable, false);

  // Hard errors: usage_limit, auth, model_unavailable, HTTP 400, EACCES.
  for (const hardInput of [
    {
      statusCode: 429,
      rawBody: '{"error":{"type":"FreeUsageLimitError","message":"limit"}}',
    },
    {statusCode: 401, rawBody: 'Unauthorized'},
    {statusCode: 410, rawBody: '{"type":"ModelDeprecated"}'},
    {statusCode: 400, rawBody: 'invalid_request_error: bad schema'},
    {
      error: new TypeError('fetch failed', {
        cause: Object.assign(new Error('denied'), {code: 'EACCES'}),
      }),
    },
    {
      rawBody: 'CLI hard ceiling exceeded after 900000ms',
      error: new DOMException('Request timed out', 'TimeoutError'),
      providerName: 'pi',
    },
  ]) {
    const notice = classifyModelFailure(hardInput);
    assert.equal(notice.retryable, false, JSON.stringify(notice));
    let attempts = 0;
    await assert.rejects(
      retryWithBackoff(
        async () => {
          attempts += 1;
          throw new ModelGatewayCallError(notice);
        },
        {maxRetries: 5, computeDelayMs: () => 1},
      ),
    );
    assert.equal(attempts, 1, 'Hard errors must never retry');
  }

  // Transient failures: 429 rate limit, 502, TimeoutError, empty response.
  for (const transientInput of [
    {statusCode: 429, rawBody: 'Too many requests'},
    {statusCode: 502, rawBody: 'Bad Gateway'},
    {error: timeoutErr},
    {rawBody: 'Empty response from model stream'},
  ]) {
    let attempts = 0;
    const retries: TurnRetryState[] = [];
    const out = await retryWithBackoff(
      async () => {
        attempts += 1;
        if (attempts < 2) {
          throw new ModelGatewayCallError(classifyModelFailure(transientInput));
        }
        return 'ok';
      },
      {
        maxRetries: 3,
        computeDelayMs: () => 1,
        onRetry: r => retries.push(r),
      },
    );
    assert.equal(out, 'ok');
    assert.equal(retries.length, 1);
    assert.equal(retries[0]!.attempt, 1);
  }
});

test('stream idle watchdog resets on activity, enforces hard ceiling, and distinguishes user abort', async () => {
  const watchdog = createStreamIdleWatchdog({
    idleTimeoutMs: 90,
    hardCeilingMs: 400,
  });
  try {
    for (let i = 0; i < 3; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 45));
      watchdog.touch();
      assert.equal(watchdog.signal.aborted, false);
    }
    watchdog.pause();
    await new Promise(resolve => setTimeout(resolve, 110));
    assert.equal(watchdog.signal.aborted, false);
    watchdog.resume();
    await new Promise(resolve => setTimeout(resolve, 130));
    assert.equal(watchdog.timedOut, true);
    assert.equal(watchdog.stopReason, 'idle_timeout');
    assert.equal(isTimeoutLikeError(watchdog.signal.reason), true);
  } finally {
    watchdog.dispose();
  }

  const ceiling = createStreamIdleWatchdog({
    idleTimeoutMs: 80,
    hardCeilingMs: 140,
  });
  try {
    const touchLoop = setInterval(() => ceiling.touch(), 30);
    await new Promise(resolve => setTimeout(resolve, 190));
    clearInterval(touchLoop);
    assert.equal(ceiling.timedOut, true);
    assert.equal(ceiling.stopReason, 'hard_timeout');
  } finally {
    ceiling.dispose();
  }

  const external = new AbortController();
  const abortedWatchdog = createStreamIdleWatchdog({
    idleTimeoutMs: 500,
    signal: external.signal,
  });
  try {
    external.abort(new DOMException('User clicked stop', 'AbortError'));
    assert.equal(abortedWatchdog.aborted, true);
    assert.equal(abortedWatchdog.timedOut, false);
    assert.equal(isAbortLikeError(abortedWatchdog.signal.reason), true);
  } finally {
    abortedWatchdog.dispose();
  }
});

test('reapProcessTree terminates nested parent and grandchild processes cleanly', async () => {
  const script = [
    'const {spawn} = require("node:child_process");',
    'const grand = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {stdio: "ignore", windowsHide: true});',
    'console.log(String(grand.pid));',
    'setInterval(() => {}, 1000);',
  ].join(' ');

  const parent = spawn(process.execPath, ['-e', script], {
    stdio: ['ignore', 'pipe', 'ignore'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });

  let stdout = '';
  const grandPid = await new Promise<number>((resolve, reject) => {
    const guard = setTimeout(
      () => reject(new Error('Child did not emit PID')),
      5_000,
    );
    parent.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += String(chunk);
      const parsed = Number(stdout.trim());
      if (Number.isInteger(parsed) && parsed > 0) {
        clearTimeout(guard);
        resolve(parsed);
      }
    });
    parent.once('error', err => {
      clearTimeout(guard);
      reject(err);
    });
  });

  assert.ok(parent.pid && isPidAlive(parent.pid));
  assert.ok(isPidAlive(grandPid));

  const reaped = await reapProcessTree(parent);
  assert.equal(reaped, true);

  // Allow OS process table a brief settle window after termination signal.
  const deadline = Date.now() + 2_000;
  while (
    (isPidAlive(parent.pid!) || isPidAlive(grandPid)) &&
    Date.now() < deadline
  ) {
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  assert.equal(isPidAlive(parent.pid!), false, 'Parent PID must be terminated');
  assert.equal(
    isPidAlive(grandPid),
    false,
    'Grandchild PID must be terminated',
  );
});

test('ModelGatewayEngine streams reasoning_content via onThinkingText and retries transient 503 SSE errors', async () => {
  let requests = 0;
  const server = createServer((req, res) => {
    if (req.url?.endsWith('/chat/completions')) {
      requests += 1;
      if (requests === 1) {
        res.statusCode = 503;
        res.end('Service Unavailable');
        return;
      }
      res.writeHead(200, {'Content-Type': 'text/event-stream'});
      const frames = [
        {choices: [{delta: {reasoning_content: 'Step 1: '}}]},
        {choices: [{delta: {reasoning: 'analyze'}}]},
        {choices: [{delta: {content: 'Final '}}]},
        {choices: [{delta: {content: 'answer'}}]},
      ];
      let idx = 0;
      const timer = setInterval(() => {
        if (idx < frames.length) {
          res.write(`data: ${JSON.stringify(frames[idx++])}\n\n`);
        } else {
          clearInterval(timer);
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }, 20);
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const tmpDir = mkdtempSync(join(tmpdir(), 'hl-sse-thinking-'));
  const store = new ForgeStore(join(tmpDir, 'test.sqlite'));
  try {
    const gateway = new ModelGatewayEngine({
      store,
      runner: {} as ConstructorParameters<
        typeof ModelGatewayEngine
      >[0]['runner'],
      publish: () => {},
    });
    const provider = gateway.upsertProvider({
      name: 'TestOpenAI',
      kind: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      apiKeys: [{id: 'k1', label: 'k1', rawKey: 'test-key-123', enabled: true}],
      models: [
        {
          id: 'reasoning-test',
          label: 'Reasoning Test',
          contextK: 128,
          supportsReasoning: true,
        },
      ],
    });

    const thinkingEvents: string[] = [];
    const textEvents: string[] = [];
    const retries: TurnRetryState[] = [];
    const res = await gateway.invokeAgentModel({
      agentId: 'agent-coordinator',
      allowCli: false,
      composerRun: {
        mode: 'live',
        providerId: provider.id,
        model: 'reasoning-test',
        thinkingLevel: 'high',
      },
      userPrompt: 'Explain briefly',
      onRetry: r => retries.push(r),
      onThinkingText: t => thinkingEvents.push(t),
      onResponseText: t => textEvents.push(t),
    });

    assert.equal(res.mode, 'live-api');
    assert.equal(res.text, 'Final answer');
    assert.equal(retries.length, 1);
    assert.equal(retries[0]!.statusCode, 503);
    assert.equal(thinkingEvents.at(-1), 'Step 1: analyze');
    assert.equal(textEvents.at(-1), 'Final answer');
  } finally {
    store.close();
    rmSync(tmpDir, {recursive: true, force: true});
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
});

test('resolveFlexibleCliModel rejects retired models and invokeLocalCli honors pre-aborted signals without retrying', async () => {
  assert.throws(
    () =>
      resolveFlexibleCliModel({
        cliId: 'pi',
        model: 'opencode-go/beam-free',
      }),
    {code: 'VALIDATION_ERROR'},
  );

  const ac = new AbortController();
  ac.abort(new DOMException('Stopped', 'AbortError'));
  const retries: TurnRetryState[] = [];
  const abortedResult = await invokeLocalCli({
    cliId: 'pi',
    model: 'magpie/workbuddy/hy4flash',
    userPrompt: 'hello',
    signal: ac.signal,
    maxRetries: 3,
    onRetry: r => retries.push(r),
  });
  assert.equal(abortedResult.ok, false);
  assert.equal(abortedResult.aborted, true);
  assert.equal(abortedResult.timedOut, false);
  assert.equal(retries.length, 0);
});
