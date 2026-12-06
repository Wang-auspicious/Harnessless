import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {parsePullRequestMeta} from '../../src/main/git/thread-pr-tracker.ts';
import {LocalMediaStore} from '../../src/main/media/local-media-store.ts';
import {FileToolReceipts} from '../../src/main/providers/file-tool-receipts.ts';
import {
  buildCliHostBridgeArgs,
  buildCliImageArgs,
  handleHostControlRpc,
} from '../../src/main/providers/host-control-plane-bridge.ts';
import {fileReadOutput} from '../../src/shared/conversation-files.ts';

// Minimal valid 1x1 transparent PNG
const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('LocalMediaStore round-trips valid PNGs and blocks path traversal or forged MIME', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-media-test-'));
  try {
    const store = new LocalMediaStore(dir);
    const saved = store.saveBase64(
      `data:image/png;base64,${VALID_PNG_BASE64}`,
      '../../evil\\Files.png',
    );
    assert.equal(saved.mimeType, 'image/png');
    assert.equal(saved.fileName, 'Files.png');
    assert.match(saved.url, /^\/api\/v4\/media\/[a-f0-9-]{36}$/);

    const readBack = store.readMediaBytes(saved.id);
    assert.ok(readBack);
    assert.equal(readBack.mimeType, 'image/png');
    assert.equal(readBack.bytes.toString('base64'), VALID_PNG_BASE64);

    // Path traversal attempts must return null
    assert.equal(store.readMediaBytes('../package.json'), null);
    assert.equal(store.readMediaBytes('..\\..\\windows\\win.ini'), null);

    // Forged base64 text claiming to be PNG must throw
    assert.throws(() =>
      store.saveBase64(
        `data:image/png;base64,${Buffer.from('not a png at all').toString('base64')}`,
      ),
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('parsePullRequestMeta maps GitHub states into open, draft, queued, merged, closed', () => {
  assert.equal(
    parsePullRequestMeta(
      JSON.stringify({
        number: 42,
        state: 'OPEN',
        isDraft: false,
        url: 'https://github.com/a/b/pull/42',
      }),
      'feat/x',
    )?.state,
    'open',
  );
  assert.equal(
    parsePullRequestMeta(
      JSON.stringify({
        number: 43,
        state: 'OPEN',
        isDraft: true,
        url: 'https://github.com/a/b/pull/43',
      }),
    )?.state,
    'draft',
  );
  assert.equal(
    parsePullRequestMeta(
      JSON.stringify({
        number: 44,
        state: 'OPEN',
        isDraft: false,
        mergeQueueEntry: {position: 1},
        url: 'https://github.com/a/b/pull/44',
      }),
    )?.state,
    'queued',
  );
  assert.equal(
    parsePullRequestMeta(
      JSON.stringify({
        number: 45,
        state: 'MERGED',
        url: 'https://github.com/a/b/pull/45',
      }),
    )?.state,
    'merged',
  );
  assert.equal(
    parsePullRequestMeta(
      JSON.stringify({
        number: 46,
        state: 'CLOSED',
        url: 'https://github.com/a/b/pull/46',
      }),
    )?.state,
    'closed',
  );
  assert.equal(parsePullRequestMeta('not json'), null);
});

test('Host control-plane bridge builds native CLI args for pi, codex, and claude and answers MCP RPC', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-bridge-test-'));
  try {
    const store = new LocalMediaStore(dir);
    const saved = store.saveBase64(VALID_PNG_BASE64, 'Files.png');
    const images = [
      {
        id: saved.id,
        filePath: saved.filePath,
        mimeType: saved.mimeType,
        fileName: saved.fileName,
      },
    ];

    assert.deepEqual(buildCliImageArgs('pi', images).extraArgs, [
      `@${saved.filePath}`,
    ]);
    assert.deepEqual(buildCliImageArgs('codex', images).extraArgs, [
      '-i',
      saved.filePath,
    ]);
    assert.equal(
      buildCliImageArgs('claude', images).claudeContentBlocks.length,
      1,
    );

    const codexBridge = buildCliHostBridgeArgs('codex', {
      daemonUrl: 'http://127.0.0.1:43110',
      sessionId: 'sess-1',
      bridgeScriptPath: '/abs/bridge.mjs',
    });
    assert.ok(
      codexBridge.some(arg => arg.includes('mcp_servers.harnessless.command')),
    );

    const listResp = await handleHostControlRpc(
      {jsonrpc: '2.0', id: 1, method: 'tools/list'},
      {},
    );
    const tools = (listResp.result as {tools: {name: string}[]}).tools;
    assert.deepEqual(
      tools.map(t => t.name),
      ['start_session', 'turn_wrap_up', 'list_background_tasks'],
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('fileReadOutput computes line range and FileToolReceipts attaches precedingThinking', () => {
  const lines = Array.from(
    {length: 25},
    (_, i) => `${210 + i}\tconst line${i} = ${i};`,
  ).join('\n');
  const read = fileReadOutput('src/main.ts', lines);
  assert.equal(read.firstLine, 210);
  assert.equal(read.endLine, 234);

  const receipts = new FileToolReceipts();
  receipts.observe({
    type: 'assistant',
    message: {
      content: [
        {type: 'thinking', thinking: 'Checking main.ts lines 210 to 234.'},
        {
          type: 'tool_use',
          id: 'call-read-1',
          name: 'Read',
          input: {file_path: 'src/main.ts', offset: 210, limit: 25},
        },
      ],
    },
  });
  receipts.observe({
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'call-read-1',
          content: lines,
        },
      ],
    },
  });
  const trace = receipts.traces.get('call-read-1');
  assert.ok(trace);
  assert.deepEqual(trace.precedingThinking, [
    'Checking main.ts lines 210 to 234.',
  ]);
  assert.equal(trace.fileRead?.firstLine, 210);
  assert.equal(trace.fileRead?.endLine, 234);
});
