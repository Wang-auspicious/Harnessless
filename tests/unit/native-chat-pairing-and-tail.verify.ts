import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  ShellToolCalls,
  shellAttachment,
} from '../../src/main/providers/shell-tool-trace.ts';
import {readBoundedJsonlTail} from '../../src/main/daemon/bounded-transcript-tail.ts';

test('ShellToolCalls pairs out-of-order tool_result, supports Windows shells, and settles orphaned running calls', () => {
  const snapshots: Array<readonly {id: string; state: string}[]> = [];
  const tracker = new ShellToolCalls(calls => {
    snapshots.push(calls.map(c => ({id: c.id, state: c.state})));
  });

  // 1. Out-of-order tool_result arrives BEFORE tool_use
  tracker.observe({
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'call-early',
          content: 'build succeeded',
          is_error: false,
        },
      ],
    },
  });
  tracker.observe({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id: 'call-early',
          name: 'run_command',
          input: {CommandLine: 'npm run build'},
        },
      ],
    },
  });
  const earlyCall = tracker.calls.get('call-early');
  assert.equal(earlyCall?.state, 'done');
  assert.equal(earlyCall?.shell.output, 'build succeeded');

  // 2. Active call without tool_result -> settleOrphanedCalls prevents eternal spinner
  tracker.observe({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id: 'call-orphan',
          name: 'powershell',
          input: {command: 'git status'},
        },
      ],
    },
  });
  assert.equal(
    shellAttachment('att-1', [...tracker.calls.values()]).traceStatus,
    'running',
  );

  const settledCount = tracker.settleOrphanedCalls('CLI timed out');
  assert.equal(settledCount, 1);
  const orphan = tracker.calls.get('call-orphan');
  assert.equal(orphan?.state, 'failed');
  assert.ok(orphan?.shell.output?.includes('CLI timed out'));
  assert.equal(
    shellAttachment('att-1', [...tracker.calls.values()]).traceStatus,
    'done',
  );
  assert.ok(snapshots.length >= 3);
});

test('readBoundedJsonlTail paginates backwards cleanly while skipping incomplete trailing, malformed, and oversized lines', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-tail-'));
  const filePath = join(scratch, 'transcript.jsonl');
  try {
    const lines = [
      JSON.stringify({seq: 1, text: 'first'}),
      '{"broken-json',
      JSON.stringify({seq: 2, text: 'x'.repeat(4000)}), // oversized for 2KB test cap
      JSON.stringify({seq: 3, text: 'third'}),
      JSON.stringify({seq: 4, text: 'fourth'}),
      JSON.stringify({seq: 5, text: 'fifth'}),
    ];
    // Append an incomplete trailing line without newline to simulate active writer
    writeFileSync(
      filePath,
      `${lines.join('\n')}\n{"seq":6,"partial":true`,
      'utf8',
    );

    const page1 = await readBoundedJsonlTail<{seq: number; text: string}>(
      filePath,
      {
        limit: 2,
        chunkBytes: 300,
        maxRecordBytes: 2048,
      },
    );
    assert.deepEqual(
      page1.records.map(r => r.seq),
      [4, 5],
    );
    assert.equal(page1.hasMore, true);
    assert.ok(page1.beforeOffset > 0);

    const page2 = await readBoundedJsonlTail<{seq: number; text: string}>(
      filePath,
      {
        limit: 5,
        endOffset: page1.beforeOffset,
        chunkBytes: 300,
        maxRecordBytes: 2048,
      },
    );
    assert.deepEqual(
      page2.records.map(r => r.seq),
      [1, 3],
    );
    assert.equal(page2.malformedCount, 1);
    assert.equal(page2.oversizedCount, 1);
    assert.equal(page2.hasMore, false);
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
});
