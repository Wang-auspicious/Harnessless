import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import type {ServerResponse} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

async function readChunkWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs = 3_000,
): Promise<string> {
  const decoder = new TextDecoder();
  const result = await Promise.race([
    reader.read(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('SSE read timeout')), timeoutMs),
    ),
  ]);
  if (result.done || !result.value) return '';
  return decoder.decode(result.value);
}

test('SSE broadcast isolates failing/disconnected sockets, prunes dead clients, and delivers frames to healthy subscribers', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-sse-resilience-'));
  const dataDir = join(scratch, 'data');
  mkdirSync(dataDir, {recursive: true});

  const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  const ac1 = new AbortController();
  const ac2 = new AbortController();
  try {
    await runtime.start();
    const url = `${runtime.httpServer.apiBaseUrl}/api/events?token=${encodeURIComponent(runtime.httpServer.sessionToken)}`;

    const res1 = await fetch(url, {signal: ac1.signal});
    assert.equal(res1.status, 200);
    const reader1 = res1.body!.getReader();
    const hello1 = await readChunkWithTimeout(reader1);
    assert.ok(hello1.includes(': connected'));

    const res2 = await fetch(url, {signal: ac2.signal});
    assert.equal(res2.status, 200);
    const reader2 = res2.body!.getReader();
    const hello2 = await readChunkWithTimeout(reader2);
    assert.ok(hello2.includes(': connected'));

    assert.equal(runtime.httpServer.getSseClientCount(), 2);

    // Inject a broken socket ahead of healthy subscribers to prove broadcast never aborts fan-out
    let brokenDestroyed = false;
    const brokenClient = {
      get destroyed() {
        return brokenDestroyed;
      },
      writableEnded: false,
      write() {
        throw new Error('EPIPE simulated broken pipe');
      },
      destroy() {
        brokenDestroyed = true;
      },
    } as unknown as ServerResponse;
    (
      runtime.httpServer as unknown as {sseClients: Set<ServerResponse>}
    ).sseClients.add(brokenClient);
    assert.equal(runtime.httpServer.getSseClientCount(), 3);

    // Abort client 1 abruptly
    ac1.abort();
    await reader1.cancel().catch(() => {});
    await new Promise(r => setTimeout(r, 80));

    // Broadcast must survive the broken socket and deliver intact JSON to client 2
    runtime.httpServer.broadcast({
      type: 'v4.spec_workflow.updated',
      workflow: {id: 'wf-sse-check'},
    } as never);

    const frame = await readChunkWithTimeout(reader2);
    assert.ok(
      frame.includes('wf-sse-check'),
      `Expected healthy client 2 to receive broadcast frame, got: ${frame}`,
    );
    assert.equal(
      runtime.httpServer.getSseClientCount(),
      1,
      'Dead and broken SSE clients must be pruned immediately',
    );

    ac2.abort();
    await reader2.cancel().catch(() => {});
    await new Promise(r => setTimeout(r, 80));
    assert.equal(runtime.httpServer.getSseClientCount(), 0);
  } finally {
    ac1.abort();
    ac2.abort();
    await runtime.stop();
    await rm(scratch, {recursive: true, force: true});
  }
});
