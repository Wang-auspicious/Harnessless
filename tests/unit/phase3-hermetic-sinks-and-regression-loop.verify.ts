import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ProtocolLoopbackSinkHub} from '../../src/main/verification/protocol-loopback-sinks.ts';
import {
  assertBuilderWriteAllowed,
  gradeObjectiveChangeRisk,
} from '../../src/main/verification/write-isolation-and-risk.ts';
import {SignalIntakeService} from '../../src/main/core/signal-intake.ts';
import {RegressionFeedbackLoopService} from '../../src/main/verification/regression-feedback-loop.ts';

test('ProtocolLoopbackSinkHub runs real local HTTP Webhook, RFC-5321 SMTP, and RFC-6455 WebSocket servers with fault injection', async () => {
  const hub = new ProtocolLoopbackSinkHub();
  try {
    const started = await hub.start();
    assert.equal(started.running, true);
    assert.ok(started.httpWebhookUrl?.startsWith('http://127.0.0.1:'));
    assert.ok(started.smtpEndpoint?.startsWith('127.0.0.1:'));
    assert.ok(started.websocketUrl?.startsWith('ws://127.0.0.1:'));

    // Normal 3-protocol live self-test
    const normal = await hub.runSelfTestTraffic();
    assert.equal(normal.httpStatus, 200);
    assert.equal(normal.smtpAccepted, true);
    assert.equal(normal.wsEchoReceived, true);
    assert.equal(normal.status.captures.length, 3);
    assert.ok(normal.status.captures.some(c => c.protocol === 'http_webhook'));
    assert.ok(normal.status.captures.some(c => c.protocol === 'smtp'));
    assert.ok(normal.status.captures.some(c => c.protocol === 'websocket'));

    // Fault injection: HTTP 503
    hub.setFaultMode('http_503');
    const fault503 = await fetch(started.httpWebhookUrl!, {
      method: 'POST',
      body: '{"test":1}',
    });
    assert.equal(fault503.status, 503);

    // Fault injection: malformed JSON
    hub.setFaultMode('malformed_json');
    const badRes = await fetch(started.httpWebhookUrl!, {
      method: 'POST',
      body: '{}',
    });
    const badText = await badRes.text();
    assert.throws(() => JSON.parse(badText));
  } finally {
    await hub.stop();
  }
});

test('Worker write-isolation rejects builder edits to test.md / verify/ and risk grading triggers targeted P0/P1 audit', () => {
  assert.throws(
    () => assertBuilderWriteAllowed('builder', 'docs/changes/chg-1/test.md'),
    /POLICY_DENIED/,
  );
  assert.throws(
    () => assertBuilderWriteAllowed('builder', 'verify/blind.spec.ts'),
    /POLICY_DENIED/,
  );
  // QA and human remain authorized
  assert.doesNotThrow(() =>
    assertBuilderWriteAllowed('qa', 'docs/changes/chg-1/test.md'),
  );

  const high = gradeObjectiveChangeRisk({
    touchedFiles: ['src/auth/token-store.ts', 'src/db/migration-04.sql'],
    hasSchemaOrMigration: true,
    hasNewExternalDependency: false,
    liveProbeCoverageRatio: 1,
    allProbesPassed: true,
  });
  assert.equal(high.grade, 'High');
  assert.equal(high.requiresTargetedP0P1Audit, true);
  assert.equal(high.releaseRoute, 'mandatory_p0_p1_audit');

  const low = gradeObjectiveChangeRisk({
    touchedFiles: ['src/renderer/label.ts'],
    hasSchemaOrMigration: false,
    hasNewExternalDependency: false,
    liveProbeCoverageRatio: 1,
    allProbesPassed: true,
  });
  assert.equal(low.grade, 'Low');
  assert.equal(low.releaseRoute, 'auto_merge_eligible');
});

test('Post-merge regression loop attributes origin, emits critical remediation Signal, appends CONSTRAINTS.md guard, and adjusts Earned Autonomy', () => {
  const ws = mkdtempSync(join(tmpdir(), 'harnessless-regloop-'));
  const db = new DatabaseSync(':memory:');
  try {
    const signals = new SignalIntakeService(db);
    const loop = new RegressionFeedbackLoopService(db, signals);

    for (let i = 1; i <= 5; i++) {
      loop.recordMergedDelivery({
        projectPath: ws,
        changeId: `chg-${i}`,
        commitSha: `sha00${i}`,
        reqIds: [`REQ-0${i}`],
        evidenceId: `EV-0${i}`,
        riskLevel: 'Low',
      });
    }
    const before = loop.computeRegretFreeMetrics(ws);
    assert.equal(before.regretFreeRatePct, 100);
    assert.equal(before.autonomyLevel, 'Guided');

    const reg = loop.recordPostMergeRegression({
      projectPath: ws,
      symptom: 'Export button fails on empty list N=0',
      reproductionCommand: 'npm test -- export-empty',
      suspectCommitSha: 'sha005',
    });
    assert.equal(reg.attributedChangeId, 'chg-5');
    assert.equal(reg.attributedCommitSha, 'sha005');
    assert.equal(reg.attributedEvidenceId, 'EV-05');

    const after = loop.computeRegretFreeMetrics(ws);
    assert.equal(after.regretFreeRatePct, 80);
    assert.equal(after.autonomyLevel, 'Supervised');

    const queuedSignals = signals.list({projectPath: ws, status: 'queued'});
    assert.equal(queuedSignals.length, 1);
    assert.equal(queuedSignals[0]?.source, 'post_merge_regression');
    assert.equal(queuedSignals[0]?.severity, 'critical');

    const constraintsText = readFileSync(
      join(ws, 'docs', 'CONSTRAINTS.md'),
      'utf8',
    );
    assert.ok(
      constraintsText.includes('Export button fails on empty list N=0'),
    );
  } finally {
    db.close();
    rmSync(ws, {recursive: true, force: true});
  }
});
