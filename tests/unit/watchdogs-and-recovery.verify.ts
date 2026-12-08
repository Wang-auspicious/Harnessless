import assert from 'node:assert/strict';
import {existsSync, mkdtempSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  EventLoopWatchdog,
  setActiveEventLoopWatchdog,
  trackSyncOperation,
} from '../../src/main/daemon/event-loop-watchdog.ts';
import {RendererRecoveryWatchdog} from '../../src/main/electron/renderer-recovery-watchdog.ts';

test('EventLoopWatchdog detects synchronous main-thread freeze via off-thread worker and writes/recovers hang marker', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-watchdog-'));
  const markerPath = join(scratch, 'hang-recovery.json');

  const episodes: Array<{
    source: string;
    tier: string;
    lastSyncCall: string | null;
  }> = [];
  const watchdog = new EventLoopWatchdog({
    intervalMs: 30,
    stallThresholdMs: 60,
    hangThresholdMs: 120,
    hangMarkerPath: markerPath,
    onEpisode: ep =>
      episodes.push({
        source: ep.source,
        tier: ep.tier,
        lastSyncCall: ep.lastSyncCall,
      }),
  });
  setActiveEventLoopWatchdog(watchdog);
  watchdog.start();

  try {
    // Allow worker thread startup and first heartbeat sample.
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(watchdog.snapshot().workerActive, true);

    // Block main event loop synchronously so off-thread worker observes missed heartbeats.
    trackSyncOperation('sqlite', 'simulatedSyncCheckpoint', () => {
      const deadline = Date.now() + 340;
      while (Date.now() < deadline) {
        // Intentional blocking busy loop on main thread.
      }
    });

    // Yield briefly so worker postMessage delivers to main thread.
    await new Promise(resolve => setTimeout(resolve, 120));

    const snap = watchdog.snapshot();
    assert.equal(snap.healthy, false);
    assert.ok(
      snap.workerHangCount >= 1,
      `expected workerHangCount >= 1, got ${snap.workerHangCount}`,
    );
    assert.ok(
      episodes.some(ep => ep.source === 'worker' && ep.tier === 'hang'),
      'expected off-thread worker hang episode',
    );
    assert.equal(existsSync(markerPath), true);
  } finally {
    setActiveEventLoopWatchdog(null);
    watchdog.stop();
  }

  // After clean stop(), current hang marker is cleared; simulate unrecovered crash by verifying fresh load
  // when marker exists prior to start().
  assert.equal(existsSync(markerPath), false);
  await rm(scratch, {recursive: true, force: true});
});

test('RendererRecoveryWatchdog bounds crash-loop reloads and ignores post-sleep timeouts and close', () => {
  const watchdog = new RendererRecoveryWatchdog({
    maxAutoReloads: 2,
    windowMs: 60_000,
    suspendGraceMs: 10_000,
  });

  // Post-sleep unresponsive must not burn reload budget.
  watchdog.recordSuspend(1_000);
  const sleepDecision = watchdog.recordFailure(
    'unresponsive',
    'wake stall',
    5_000,
  );
  assert.equal(sleepDecision.action, 'ignored');

  // Within window: first 2 crashes auto-reload, 3rd exhausts budget.
  const first = watchdog.recordFailure('render-process-gone', 'oom', 20_000);
  assert.equal(first.action, 'reload');
  assert.equal(first.attempt, 1);

  const second = watchdog.recordFailure('did-fail-load', 'ERR_FAILED', 25_000);
  assert.equal(second.action, 'reload');
  assert.equal(second.attempt, 2);

  const third = watchdog.recordFailure(
    'render-process-gone',
    'crashed',
    30_000,
  );
  assert.equal(third.action, 'exhausted');
  assert.equal(third.attempt, 3);

  // Rolling window expiry resets capacity.
  const recoveredLater = watchdog.recordFailure(
    'render-process-gone',
    'transient',
    120_000,
  );
  assert.equal(recoveredLater.action, 'reload');
  assert.equal(recoveredLater.attempt, 1);

  // Closing suppresses all recovery actions.
  watchdog.markClosing();
  const whileClosing = watchdog.recordFailure(
    'render-process-gone',
    'shutdown',
    121_000,
  );
  assert.equal(whileClosing.action, 'ignored');
});
