/**
 * Verification Gate: Privacy Masking & Yjs CRDT WebSocket Authentication/Sync.
 */

import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  applyPrivacyMask,
  restorePrivacyMask,
} from '../../src/main/providers/model-gateway.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {V4SessionDetail} from '../../src/shared/v4-types.ts';

interface JsonResponse<T> {
  readonly status: number;
  readonly body: T;
}

async function apiJson<T>(
  baseUrl: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<JsonResponse<T>> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? {'Content-Type': 'application/json'} : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const parsed = (await res.json()) as T;
  return {status: res.status, body: parsed};
}

describe('Privacy Masking & Yjs CRDT WebSocket Sync', () => {
  it('masks sensitive keys/emails locally and restores them accurately', () => {
    const input =
      'Use sk-secret-abcdef1234567890 and ghp_1234567890abcdef1234 with alice@private-corp.org or qa@example.com.';
    const {maskedText, tokenMap} = applyPrivacyMask(input, {
      enabled: true,
      maskSecrets: true,
      maskEmails: true,
      allowDomains: ['example.com'],
    });
    assert.ok(!maskedText.includes('sk-secret-abcdef1234567890'));
    assert.ok(!maskedText.includes('ghp_1234567890abcdef1234'));
    assert.ok(!maskedText.includes('alice@private-corp.org'));
    assert.ok(maskedText.includes('qa@example.com'));
    const restored = restorePrivacyMask(maskedText, tokenMap);
    assert.equal(restored, input);
  });

  it('synchronizes real Yjs CRDT WebSocket updates across authenticated clients and enforces WS auth', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'harnessless-yjs-data-'));
    const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});

    try {
      await runtime.start();
      const base = runtime.httpServer.apiBaseUrl;
      const token = runtime.httpServer.sessionToken;

      const created = await apiJson<V4SessionDetail>(
        base,
        token,
        'POST',
        '/api/v4/bot/inbox',
        {language: 'en'},
      );
      assert.equal(created.status, 200);
      const sid = created.body.session.id;

      const info = await apiJson<{
        readonly roomKey: string;
        readonly localWsUrl: string;
        readonly peerCount: number;
      }>(base, token, 'GET', `/api/v4/sessions/${sid}/collab/doc/sync-info`);
      assert.equal(info.status, 200);
      assert.ok(info.body.localWsUrl.includes('/ws/yjs/'));
      assert.equal(info.body.peerCount, 0);

      // 1. Unauthenticated upgrade must be rejected
      await assert.rejects(
        () =>
          new Promise<void>((resolve, reject) => {
            const unauth = new WebSocket(info.body.localWsUrl);
            unauth.once('open', () => {
              unauth.close();
              resolve();
            });
            unauth.once('unexpected-response', (_req, res) => {
              reject(new Error(`Rejected with HTTP ${res.statusCode}`));
            });
            unauth.once('error', err => {
              reject(err);
            });
          }),
      );

      // 2. Two authenticated Yjs WebSocket peers connect and merge updates
      const authedUrl = `${info.body.localWsUrl}?token=${encodeURIComponent(token)}`;
      const wsA = new WebSocket(authedUrl);
      const wsB = new WebSocket(authedUrl);

      const waitForMessage = (
        ws: WebSocket,
        type: string,
      ): Promise<{
        readonly type: string;
        readonly updateB64?: string;
        readonly peers?: readonly {readonly clientId: string}[];
      }> =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`Timeout waiting for WS message: ${type}`)),
            5000,
          );
          const onMsg = (raw: WebSocket.RawData): void => {
            const text =
              typeof raw === 'string'
                ? raw
                : Buffer.isBuffer(raw)
                  ? raw.toString('utf8')
                  : String(raw);
            const parsed = JSON.parse(text) as {
              readonly type: string;
              readonly updateB64?: string;
              readonly peers?: readonly {readonly clientId: string}[];
            };
            if (parsed.type === type) {
              clearTimeout(timer);
              ws.off('message', onMsg);
              resolve(parsed);
            }
          };
          ws.on('message', onMsg);
        });

      const [syncA, syncB] = await Promise.all([
        waitForMessage(wsA, 'sync-state'),
        waitForMessage(wsB, 'sync-state'),
      ]);
      assert.ok(typeof syncA.updateB64 === 'string');
      assert.ok(typeof syncB.updateB64 === 'string');

      const infoConnected = await apiJson<{readonly peerCount: number}>(
        base,
        token,
        'GET',
        `/api/v4/sessions/${sid}/collab/doc/sync-info`,
      );
      assert.equal(infoConnected.status, 200);
      assert.equal(infoConnected.body.peerCount, 2);

      const docA = new Y.Doc();
      const docB = new Y.Doc();
      if (syncA.updateB64) {
        Y.applyUpdate(
          docA,
          new Uint8Array(Buffer.from(syncA.updateB64, 'base64')),
        );
      }
      if (syncB.updateB64) {
        Y.applyUpdate(
          docB,
          new Uint8Array(Buffer.from(syncB.updateB64, 'base64')),
        );
      }

      const bUpdatePromise = waitForMessage(wsB, 'yjs-update');
      docA.on('update', (update: Uint8Array) => {
        wsA.send(
          JSON.stringify({
            type: 'yjs-update',
            updateB64: Buffer.from(update).toString('base64'),
          }),
        );
      });
      docA.getText('crdt-check').insert(0, 'Live CRDT Sync OK');

      const relayed = await bUpdatePromise;
      assert.ok(relayed.updateB64);
      Y.applyUpdate(
        docB,
        new Uint8Array(Buffer.from(relayed.updateB64, 'base64')),
      );
      assert.equal(docB.getText('crdt-check').toString(), 'Live CRDT Sync OK');

      wsA.close();
      wsB.close();
    } finally {
      await runtime.stop();
      rmSync(dataDir, {recursive: true, force: true});
    }
  });
});
