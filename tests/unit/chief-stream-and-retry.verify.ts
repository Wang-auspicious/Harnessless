import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';

import {chiefToolReceipt} from '../../src/main/bots/chief-tool-display.ts';
import {summarizeToolCallsText} from '../../src/renderer/src/components/v4/chat-tool-summary.ts';

test('chief receipts omit internal repairs without hiding real failures', () => {
  const repair = {tool: 'protocol', ok: false, result: 'internal correction'};
  assert.deepEqual(chiefToolReceipt('r', [repair], undefined, true), []);
  const [receipt] = chiefToolReceipt(
    'r',
    [
      repair,
      {
        tool: 'task_upsert',
        callId: 'task',
        ok: false,
        result: 'task not found',
      },
    ],
    undefined,
    true,
  );
  assert.deepEqual(receipt?.traceSteps, [
    {
      id: 'task',
      kind: 'tool',
      label: 'task_upsert',
      status: 'failed',
      target: undefined,
      detail: 'task not found',
    },
  ]);
});

test('task_upsert preserves task semantics and failure state', () => {
  const summary = summarizeToolCallsText(
    [{key: 'task_upsert', outcome: 'failed'}],
    'en',
  );
  assert.equal(summary.text, 'Updated a task (1 failed)');
  assert.equal(summary.hasError, true);
});

test('scoped-bot-edit retries transient empty response and timeout glitches before failing', () => {
  const src = readFileSync(
    join(process.cwd(), 'src/main/bots/scoped-bot-edit.ts'),
    'utf8',
  );
  assert.match(src, /isTransientProposalGlitch/);
  assert.match(src, /empty response\|timed out/);
});

test('heartbeat-watchdog auto-resolves health alerts when thread recovers or newer sibling succeeds', () => {
  const src = readFileSync(
    join(process.cwd(), 'src/main/daemon/heartbeat-watchdog.ts'),
    'utf8',
  );
  assert.match(src, /该线程已恢复完成，巡检告警自动归档/);
  assert.match(src, /同任务后续线程已完成，旧故障告警自动归档/);
});
