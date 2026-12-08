import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ShellToolCalls,
  shellAttachment,
} from '../../src/main/providers/shell-tool-trace.ts';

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
