import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {BOT_INBOX_SESSION_ID} from '../../src/shared/bot-chat.ts';
import {MAX_REQUEST_BODY_BYTES} from '../../src/shared/request-limits.ts';

function atRequestLimit(payload: object): string {
  const json = JSON.stringify({...payload, fixture: '边界'});
  return json + ' '.repeat(MAX_REQUEST_BODY_BYTES - Buffer.byteLength(json));
}

function postJson(
  url: string,
  token: string,
  body?: string,
): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body,
    signal: AbortSignal.timeout(10_000),
  });
}

test('HTTP and MCP enforce the same request-body byte limit', async t => {
  assert.equal(MAX_REQUEST_BODY_BYTES, 2_097_152);
  const dataDir = mkdtempSync(join(tmpdir(), 'forge-request-limits-'));
  const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await runtime.start();

    await t.test(
      'HTTP API accepts the boundary and preserves JSON parsing',
      async () => {
        const url = `${runtime.httpServer.apiBaseUrl}/api/v4/bot/inbox`;
        const post = (body?: string) =>
          postJson(url, runtime.httpServer.sessionToken, body);

        const exact = atRequestLimit({language: 'zh-CN'});
        const accepted = await post(exact);
        assert.equal(accepted.status, 200);
        assert.partialDeepStrictEqual(await accepted.json(), {
          session: {id: BOT_INBOX_SESSION_ID},
        });

        const oversized = await post(exact + ' ');
        assert.equal(oversized.status, 413);
        assert.partialDeepStrictEqual(await oversized.json(), {
          code: 'PAYLOAD_TOO_LARGE',
          details: {limitBytes: MAX_REQUEST_BODY_BYTES},
        });

        const empty = await post();
        assert.equal(empty.status, 200);
        assert.partialDeepStrictEqual(await empty.json(), {
          session: {id: BOT_INBOX_SESSION_ID},
        });

        const malformed = await post('{"language":');
        assert.equal(malformed.status, 400);
        assert.partialDeepStrictEqual(await malformed.json(), {
          code: 'VALIDATION_ERROR',
          message: 'Malformed JSON body',
        });
      },
    );

    await t.test(
      'MCP preserves JSON-RPC error codes and returns the domain code',
      async () => {
        const attempt = runtime.mcpStation.registerAttempt({
          hubId: 'test-hub',
          changeId: 'test-change',
          nodeId: 'test-node',
          worktreePath: dataDir,
          contractMarkdown: '',
        });
        const post = (body?: string) =>
          postJson(attempt.mcpEndpointUrl, attempt.attemptToken, body);

        const exact = atRequestLimit({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
        });
        const accepted = await post(exact);
        assert.equal(accepted.status, 200);
        assert.partialDeepStrictEqual(await accepted.json(), {
          id: 1,
          result: {serverInfo: {name: 'forge_station'}},
        });

        const oversized = await post(exact + ' ');
        assert.equal(oversized.status, 413);
        assert.partialDeepStrictEqual(await oversized.json(), {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32000,
            data: {
              code: 'PAYLOAD_TOO_LARGE',
              limitBytes: MAX_REQUEST_BODY_BYTES,
            },
          },
        });

        const empty = await post();
        assert.equal(empty.status, 200);
        assert.partialDeepStrictEqual(await empty.json(), {
          error: {code: -32601},
        });

        const malformed = await post('{"method":');
        assert.equal(malformed.status, 400);
        assert.partialDeepStrictEqual(await malformed.json(), {
          error: {code: -32700},
        });
      },
    );
  } finally {
    await runtime.stop();
    rmSync(dataDir, {recursive: true, force: true});
  }
});
