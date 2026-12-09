import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  getNativeCliHistoryCapabilities,
  inferCliIdFromModelLabel,
} from '../../src/shared/cli-history-capabilities.ts';
import {
  sliceClaudeJsonlSession,
  slicePiJsonlSession,
} from '../../src/main/session/native-history-ops.ts';

test('capability matrix gates rewind/fork accurately across native CLIs and unknown providers', () => {
  assert.deepEqual(getNativeCliHistoryCapabilities('pi'), {
    rewind: true,
    fork: true,
    steer: true,
  });
  assert.deepEqual(getNativeCliHistoryCapabilities('codex'), {
    rewind: true,
    fork: true,
    steer: true,
  });
  assert.deepEqual(getNativeCliHistoryCapabilities('claude'), {
    rewind: true,
    fork: true,
    steer: false,
  });
  assert.deepEqual(getNativeCliHistoryCapabilities('custom-readonly-cli'), {
    rewind: false,
    fork: false,
    steer: false,
  });
  assert.equal(
    inferCliIdFromModelLabel('pi · opencode-go/deepseek-v4.1-flash'),
    'pi',
  );
  assert.equal(inferCliIdFromModelLabel('codex · gpt-6-luna'), 'codex');
  assert.equal(inferCliIdFromModelLabel('claude · sonnet'), 'claude');
  assert.equal(inferCliIdFromModelLabel('unknown-engine'), null);
});

test('Pi JSONL slice rewinds strictly before target user message and forks through assistant turn', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-pi-slice-'));
  try {
    const src = join(dir, 'orig.jsonl');
    const lines = [
      {
        type: 'session',
        version: 3,
        id: 'sess-orig',
        timestamp: '2026-12-09T00:00:00.000Z',
        cwd: dir,
      },
      {
        type: 'message',
        id: 'u1',
        parentId: null,
        message: {role: 'user', content: 'Remember secret code ALPHA-42'},
      },
      {
        type: 'message',
        id: 'a1',
        parentId: 'u1',
        message: {
          role: 'assistant',
          content: [{type: 'text', text: 'Noted ALPHA-42.'}],
        },
      },
      {
        type: 'message',
        id: 'u2',
        parentId: 'a1',
        message: {role: 'user', content: 'Now remember secret code BETA-99'},
      },
      {
        type: 'message',
        id: 'a2',
        parentId: 'u2',
        message: {
          role: 'assistant',
          content: [{type: 'text', text: 'Noted BETA-99.'}],
        },
      },
    ];
    writeFileSync(src, lines.map(l => JSON.stringify(l)).join('\n') + '\n');

    const rewoundFile = join(dir, 'rewound.jsonl');
    const rewound = slicePiJsonlSession({
      sessionFile: src,
      mode: 'before',
      targetText: 'Now remember secret code BETA-99',
      outputFile: rewoundFile,
    });
    assert.equal(rewound.ok, true);
    assert.equal(rewound.keptEntries, 2);
    assert.equal(rewound.removedText, 'Now remember secret code BETA-99');
    const parsedRewound = readFileSync(rewoundFile, 'utf8')
      .trim()
      .split('\n')
      .map(l => JSON.parse(l) as Record<string, unknown>);
    assert.equal(parsedRewound.length, 3);
    assert.equal(parsedRewound[0]?.type, 'session');
    assert.equal(parsedRewound[0]?.parentSession, src);
    assert.equal(parsedRewound[1]?.id, 'u1');
    assert.equal(parsedRewound[2]?.id, 'a1');

    const forkedFile = join(dir, 'forked.jsonl');
    const forked = slicePiJsonlSession({
      sessionFile: src,
      mode: 'at',
      targetText: 'Noted ALPHA-42.',
      outputFile: forkedFile,
    });
    assert.equal(forked.ok, true);
    assert.equal(forked.keptEntries, 2);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Claude JSONL slice rewinds by parentUuid, skips caveat meta rows, and rewrites sessionId', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-claude-slice-'));
  try {
    const src = join(dir, 'orig-claude.jsonl');
    const lines = [
      {
        type: 'user',
        uuid: 'c-u1',
        parentUuid: null,
        sessionId: 'old-uuid',
        message: {role: 'user', content: 'First prompt'},
      },
      {
        type: 'assistant',
        uuid: 'c-a1',
        parentUuid: 'c-u1',
        sessionId: 'old-uuid',
        message: {
          role: 'assistant',
          content: [{type: 'text', text: 'First answer'}],
        },
      },
      {
        type: 'user',
        uuid: 'c-meta',
        parentUuid: 'c-a1',
        sessionId: 'old-uuid',
        isMeta: true,
        message: {
          role: 'user',
          content: '<local-command-caveat>ignore</local-command-caveat>',
        },
      },
      {
        type: 'user',
        uuid: 'c-u2',
        parentUuid: 'c-a1',
        sessionId: 'old-uuid',
        message: {role: 'user', content: 'Second prompt to rewind'},
      },
      {
        type: 'assistant',
        uuid: 'c-a2',
        parentUuid: 'c-u2',
        sessionId: 'old-uuid',
        message: {
          role: 'assistant',
          content: [{type: 'text', text: 'Second answer'}],
        },
      },
    ];
    writeFileSync(src, lines.map(l => JSON.stringify(l)).join('\n') + '\n');

    const res = sliceClaudeJsonlSession({
      sessionFile: src,
      mode: 'before',
      targetText: 'Second prompt to rewind',
      outputDir: dir,
    });
    assert.equal(res.ok, true);
    assert.equal(res.keptEntries, 2);
    assert.ok(res.newSessionId && res.newSessionId !== 'old-uuid');
    assert.ok(res.outputFile);
    const out = readFileSync(res.outputFile!, 'utf8')
      .trim()
      .split('\n')
      .map(l => JSON.parse(l) as Record<string, unknown>);
    assert.equal(out.length, 2);
    assert.equal(out[0]?.uuid, 'c-u1');
    assert.equal(out[1]?.uuid, 'c-a1');
    assert.equal(out[0]?.sessionId, res.newSessionId);
    assert.equal(out[1]?.sessionId, res.newSessionId);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
