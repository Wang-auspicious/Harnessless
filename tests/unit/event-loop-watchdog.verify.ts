import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {
  EventLoopWatchdog,
  classifyEventLoopLag,
  trackSyncOperation,
} from '../../src/main/daemon/event-loop-watchdog.ts';

function blockEventLoopMs(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // Deliberate synchronous stall for watchdog verification
  }
}

test('EventLoopWatchdog detects synchronous stalls, attributes recent sync calls, and ignores OS suspend gaps', async () => {
  assert.equal(classifyEventLoopLag(40, 100, 300), null);
  assert.equal(classifyEventLoopLag(120, 100, 300), 'stall');
  assert.equal(classifyEventLoopLag(350, 100, 300), 'hang');

  const episodes: Array<{
    tier: string;
    lagMs: number;
    lastSyncCall: string | null;
  }> = [];
  const watchdog = new EventLoopWatchdog({
    intervalMs: 25,
    stallThresholdMs: 70,
    hangThresholdMs: 220,
    onEpisode: ep => episodes.push(ep),
  });

  try {
    watchdog.start();
    await delay(40);

    // 1. Trigger a real synchronous stall inside trackSyncOperation
    trackSyncOperation('sqlite', 'heavy-scan', () => {
      blockEventLoopMs(110);
    });
    await delay(45);

    const afterStall = watchdog.snapshot();
    assert.equal(afterStall.running, true);
    assert.ok(
      afterStall.stallCount >= 1,
      `Expected stallCount >= 1, got ${afterStall.stallCount}`,
    );
    assert.ok(
      afterStall.recentEpisodes.some(e =>
        e.lastSyncCall?.includes('sqlite:heavy-scan'),
      ),
      `Expected attributed sync call in ${JSON.stringify(afterStall.recentEpisodes)}`,
    );

    // 2. Suspend marker must prevent classifying post-wake interval as a hang
    const prevStalls = afterStall.stallCount;
    const prevHangs = afterStall.hangCount;
    watchdog.recordSuspend();
    blockEventLoopMs(130);
    await delay(45);

    const afterSuspend = watchdog.snapshot();
    assert.equal(afterSuspend.stallCount, prevStalls);
    assert.equal(afterSuspend.hangCount, prevHangs);
  } finally {
    watchdog.stop();
  }

  assert.equal(watchdog.snapshot().running, false);
  assert.ok(episodes.length >= 1);
});
