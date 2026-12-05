import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';

test('requirements-collab excludes internal protocol self-repair entries from user-facing tool_trace', () => {
  const src = readFileSync(
    join(process.cwd(), 'src/main/spec-workflow/requirements-collab.ts'),
    'utf8',
  );
  assert.match(src, /filter\(note => note\.tool !== 'protocol'\)/);
  assert.match(
    src,
    /const visibleObs = obs\.filter\(note => note\.tool !== 'protocol'\)/,
  );
});

test('ClaudeStreamCards maps task_upsert and filters legacy protocol repair rows', () => {
  const src = readFileSync(
    join(process.cwd(), 'src/renderer/src/components/v4/ClaudeStreamCards.tsx'),
    'utf8',
  );
  assert.match(src, /task_upsert:\s*\[/);
  assert.match(src, /toolIdentifier\(it\.name\) !== 'protocol'/);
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
