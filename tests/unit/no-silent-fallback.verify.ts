import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {parsePiJsonlOutput} from '../../src/main/providers/local-cli-discovery.ts';
import {ModelGatewayEngine} from '../../src/main/providers/model-gateway.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';

test('parsePiJsonlOutput preserves exact raw errorMessage on 410 ModelDeprecated (Orca agent-failure-output discipline)', () => {
  const sampleJsonl = [
    JSON.stringify({type: 'session', version: 3, id: 'sess-1'}),
    JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [],
        provider: 'opencode-go',
        model: 'beam-free',
        stopReason: 'error',
        errorMessage:
          '410: {"type":"ModelDeprecated","message":"Model beam-free has been deprecated. Use beam-contributor instead."}',
      },
    }),
  ].join('\n');

  const parsed = parsePiJsonlOutput(sampleJsonl);
  assert.equal(parsed.text, '');
  assert.ok(
    parsed.failure &&
      parsed.failure.includes('410') &&
      parsed.failure.includes('ModelDeprecated'),
    `Expected raw 410 ModelDeprecated error to be preserved, got: ${String(parsed.failure)}`,
  );
});

test('ModelGatewayEngine never silently falls back across CLIs when cliOverride is specified (Orca fail-fast)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hl-no-fallback-'));
  try {
    const store = new ForgeStore(path.join(tmpDir, 'test.sqlite'));
    const noopRunner = {} as ConstructorParameters<
      typeof ModelGatewayEngine
    >[0]['runner'];
    const gateway = new ModelGatewayEngine({
      store,
      runner: noopRunner,
      publish: () => {},
    });
    const res = await gateway.invokeAgentModel({
      agentId: 'agent-reviewer',
      cliOverride: 'pi',
      modelOverride: 'opencode-go/beam-free',
      systemPrompt: 'Say OK',
      userPrompt: 'Reply OK',
      allowCli: true,
      toolFree: true,
    });
    assert.equal(res.text, null);
    assert.equal(
      res.providerName,
      'pi',
      'Must NOT silently switch providerName from pi to codex/claude',
    );
    assert.equal(
      res.modelLabel,
      'pi · opencode-go/beam-free',
      'Model label must stay pinned to the exact requested CLI/model',
    );
    assert.ok(
      res.error &&
        !res.error.includes('claude ·') &&
        !res.error.includes('codex ·'),
      `Error must belong to pi, never a fallback CLI. Got: ${String(res.error)}`,
    );
    store.close();
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});
