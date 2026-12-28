import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import {SessionJournalStore} from '../../src/main/session/session-journal-store.ts';
import {
  COMPACT_BATCH_MAX_CHARS,
  COMPACT_DIAGNOSTIC_MAX_CHARS,
  COMPACT_LEGACY_BODY_EXCERPT_CHARS,
  COMPACT_RECEIPT_MAX_CHARS,
  advanceBotDomainCursor,
  appendDomainEvent,
  buildCompactDispatchReceipt,
  countCodePoints,
  parseCompactDispatchReceipt,
  persistCompactDispatchReceipt,
  projectCompactBatchForCoordinator,
  readBotDomainEventsSinceCursor,
  serializeCompactReceipt,
  updateDispatchProgressNote,
} from '../../src/main/orchestration/compact-receipt-projector.ts';
import {
  hasNewWorkerReport,
  loadChiefWorkerEscalations,
  loadChiefWorkerReports,
  readChiefWorkerReport,
} from '../../src/main/bots/chief-worker-reports.ts';
import {
  BotMailboxWakeup,
  DEFAULT_BATCH_BURST_WINDOW_MS,
  DEFAULT_URGENT_BURST_WINDOW_MS,
  WAKING_MESSAGE_TYPES,
  classifyWakeBurstTier,
  type WakeLatencyReceipt,
} from '../../src/main/bots/bot-mailbox-wakeup.ts';
import type {BotTurnSettledEvent} from '../../src/main/bots/bot-group-runtime.ts';

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function makeWakeupHarness(store: ForgeStore) {
  const orchestration = new OrchestrationStore(store.db);
  const delivered: Array<{
    botId: string;
    text: string;
    batchCount: number;
    latencyMs: number;
  }> = [];
  const projectWakes: string[] = [];
  const receipts: WakeLatencyReceipt[] = [];
  const settledListeners = new Set<(ev: BotTurnSettledEvent) => void>();

  const wakeup = new BotMailboxWakeup({
    orchestration,
    botGroups: {
      isGroupBusy: () => false,
      deliverMailboxWake: async input => {
        delivered.push({
          botId: input.botId,
          text: input.text,
          batchCount: input.batchCount,
          latencyMs: input.latencyMs,
        });
        return {
          message: {
            id: `msg-${delivered.length}`,
            groupId: `home-${input.botId}`,
            threadId: '',
            sequence: delivered.length,
            rootRequestId: `msg-${delivered.length}`,
            rootSequence: delivered.length,
            author: {kind: 'owner', name: 'Mailbox'},
            text: input.text,
            handoffDepth: 0,
            turns: [],
            createdAt: new Date().toISOString(),
          },
          wokenBotIds: [input.botId],
        };
      },
      onTurnSettled: listener => {
        settledListeners.add(listener);
        return () => settledListeners.delete(listener);
      },
    },
    hasActiveWorkersForBot: () => false,
    onWakeProjectRun: runId => projectWakes.push(runId),
    onWakeRecorded: r => receipts.push(r),
  });
  wakeup.start();

  return {
    orchestration,
    wakeup,
    delivered,
    projectWakes,
    receipts,
    stop: () => wakeup.stop(),
  };
}

test('serializeCompactReceipt enforces <= 450 chars, valid JSON, and persists receipt/progress note cleanly', () => {
  const store = new ForgeStore(':memory:');
  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: 'Compact receipt serialization'});
    const task = orch.createTask({
      runId: run.id,
      title: 'Task 2.3.1 Fix auth token validation',
      spec: 'Ensure expired JWTs return 401',
    });
    const {dispatch} = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:core-builder:th99',
      immediateStart: true,
      enqueueOutbox: false,
    });

    const noisyStderr = [
      'Starting verification suite...',
      'AssertionError [ERR_ASSERTION]: expected status "200" to equal "401" for expired token with quotes \\path\\file and emoji 🪨 ' +
        'x'.repeat(260),
      '    at Object.<anonymous> (tests/auth.test.ts:48:12)',
    ].join('\n');

    const receipt = buildCompactDispatchReceipt({
      dispatchId: dispatch.id,
      taskId: task.id,
      taskCode: '2.3.1',
      executionGroupId: 'grp-auth-wave-1',
      threadId: 'thread-auth-01',
      assigneeBotId: 'bot:core-builder:th99',
      outcome: 'failed_verifiable',
      commitSha: 'abcdef1234567890',
      checkpointId: 'ckpt-001',
      changedFiles: ['src/auth/verify.ts', 'tests/auth.test.ts'],
      diffStat:
        ' src/auth/verify.ts | 34 +++++++++++++++++++++++-----------\n 2 files changed, 84 insertions(+), 12 deletions(-)',
      verifyCommand:
        'node --experimental-strip-types --test tests/unit/auth-token-expiry-and-rotation.verify.ts',
      verifyExitCode: 1,
      verifyStderr: noisyStderr,
      remainingBudget: {business: 2, acceptance: 1, task: 3},
      transcriptRef: {
        sessionFile:
          '/var/data/native-sessions/very-long-session-file-name.jsonl',
        providerSessionId: 'prov-sess-99887766',
        totalChars: 18_420,
      },
    });

    assert.equal(receipt.assigneeBotId, 'core-builder');
    assert.equal(receipt.commitSha, 'abcdef12');
    assert.equal(receipt.diffStat, '+84 -12 across 2 files');
    assert.equal(receipt.verifyExitCode, 1);
    assert.equal(receipt.nextAction, 'steer_retry_once');
    assert.ok(receipt.diagnosticHead);
    assert.ok(receipt.diagnosticHead.length <= COMPACT_DIAGNOSTIC_MAX_CHARS);
    assert.match(receipt.diagnosticHead, /AssertionError/);

    const serialized = serializeCompactReceipt(receipt);
    assert.ok(
      serialized.length <= COMPACT_RECEIPT_MAX_CHARS,
      `Expected serialized length <= ${COMPACT_RECEIPT_MAX_CHARS}, got ${serialized.length}`,
    );
    const parsedJson = JSON.parse(serialized) as Record<string, unknown>;
    assert.equal(parsedJson.dispatchId, dispatch.id);
    assert.equal(parsedJson.verifyExitCode, 1);
    assert.equal(parsedJson.nextAction, 'steer_retry_once');
    assert.equal(typeof parsedJson.diagnosticHead, 'string');
    assert.match(String(parsedJson.diagnosticHead), /AssertionError/);

    const persisted = persistCompactDispatchReceipt(
      store.db,
      dispatch.id,
      receipt,
    );
    assert.equal(persisted, serialized);
    updateDispatchProgressNote(
      store.db,
      dispatch.id,
      'Running auth unit tests after fixing clock skew check',
    );

    const row = store.db
      .prepare(
        'SELECT compact_receipt_json, progress_note, progress_updated_at FROM orch_dispatches WHERE id = ?',
      )
      .get(dispatch.id) as {
      compact_receipt_json: string;
      progress_note: string;
      progress_updated_at: string;
    };
    assert.equal(row.compact_receipt_json, persisted);
    assert.equal(
      row.progress_note,
      'Running auth unit tests after fixing clock skew check',
    );
    assert.ok(row.progress_updated_at.length > 0);

    const roundTripped = parseCompactDispatchReceipt(row.compact_receipt_json);
    assert.ok(roundTripped);
    assert.equal(roundTripped.dispatchId, dispatch.id);
    assert.equal(roundTripped.verifyExitCode, 1);
    assert.equal(roundTripped.nextAction, 'steer_retry_once');
  } finally {
    store.close();
  }
});

test('needs_followup settlement carries explicit diagnosticHead, nextAction, followUp, and never unlocks downstream tasks', () => {
  const store = new ForgeStore(':memory:');
  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: 'Needs followup diagnostic check'});
    store.db
      .prepare("INSERT INTO orch_chief_batches VALUES (?,?,'resuming','zh')")
      .run('post-followup', run.id);

    const task = orch.createTask({
      runId: run.id,
      title: 'Task 2.4 Implement filter parser',
      spec: 'Update src/parser.ts and run tests',
    });
    const downstream = orch.createTask({
      runId: run.id,
      title: 'Task 2.5 Publish release notes',
      spec: 'Publish after 2.4',
      deps: [task.id],
    });
    const {dispatch, dispatchCapability} = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:core-builder:nf1',
      immediateStart: true,
      enqueueOutbox: false,
    });

    const diag =
      '[UNVERIFIED_COMPLETION] Worker claimed completion without running test suite';
    const receipt = buildCompactDispatchReceipt({
      dispatchId: dispatch.id,
      taskId: task.id,
      taskCode: '2.4',
      threadId: 'th-nf-1',
      assigneeBotId: 'core-builder',
      outcome: 'failed_verifiable',
      changedFiles: ['src/parser.ts'],
      verifyCommand: 'npm test',
      verifyExitCode: 1,
      diagnosticHead: diag,
      canAutoContinue: true,
      nextAction: 'steer_retry_once',
      totalChars: 420,
    });
    persistCompactDispatchReceipt(store.db, dispatch.id, receipt);

    orch.sendMessage({
      runId: run.id,
      fromHandle: 'bot:core-builder:nf1',
      type: 'worker_done',
      subject: 'core-builder 待跟进：Task 2.4',
      body: `[needs_followup] ${diag}\n\nDone editing parser.`,
      dispatchCapability,
      payload: {
        taskId: task.id,
        dispatchId: dispatch.id,
        outcome: 'failed',
        needsFollowup: true,
        diagnosticHead: receipt.diagnosticHead,
        nextAction: receipt.nextAction,
        supervisionAudit: {
          healthy: false,
          canAutoContinue: true,
          escalationSummary: diag,
          autoFollowUpPrompt: diag,
        },
      },
    });

    assert.equal(orch.getTask(task.id)?.status, 'failed');
    assert.equal(orch.getTask(downstream.id)?.status, 'pending');

    const reports = loadChiefWorkerReports(store.db, 'post-followup');
    assert.equal(reports.length, 1);
    const report = reports[0]!;
    assert.equal(report.status, 'failed');
    assert.equal(report.outcome, 'failed_verifiable');
    assert.equal(report.verifyExitCode, 1);
    assert.equal(report.nextAction, 'steer_retry_once');
    assert.equal(report.canAutoContinue, 1);
    assert.match(String(report.diagnosticHead), /UNVERIFIED_COMPLETION/);
    assert.match(String(report.followUp), /UNVERIFIED_COMPLETION/);
  } finally {
    store.close();
  }
});

test('20 concurrent settled cards stay strictly <= 4000 chars while preserving all failed diagnostics and consumedDispatches idempotency', () => {
  const store = new ForgeStore(':memory:');
  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: '20-card wave settlement'});
    store.db
      .prepare("INSERT INTO orch_chief_batches VALUES (?,?,'resuming','zh')")
      .run('post-wave-20', run.id);

    const allReceipts = [];
    const expectedFailures: Array<{
      dispatchId: string;
      verifyExitCode: number;
      diagnosticToken: string;
      nextAction: string;
    }> = [];

    for (let i = 1; i <= 20; i += 1) {
      const isFailed = i === 3 || i === 8 || i === 14 || i === 19;
      const taskCode = `1.${Math.ceil(i / 5)}.${((i - 1) % 5) + 1}`;
      const task = orch.createTask({
        runId: run.id,
        title: `Task ${taskCode} Module ${i}`,
        spec: `Implement feature ${i}`,
      });
      const {dispatch, dispatchCapability} = orch.dispatchTask({
        runId: run.id,
        taskId: task.id,
        providerKey: 'pi',
        assigneeHandle: `bot:core-builder:w${i}`,
        immediateStart: true,
        enqueueOutbox: false,
      });

      const exitCode = i === 3 ? 1 : i === 8 ? 2 : i === 14 ? 137 : 1;
      const diagToken = `FAIL_TOKEN_${i}: expected invariant ${i} to hold`;
      const outcome =
        i === 14
          ? 'circuit_broken'
          : i === 19
            ? 'blocked_permission'
            : isFailed
              ? 'failed_verifiable'
              : 'succeeded';
      const receipt = buildCompactDispatchReceipt({
        dispatchId: dispatch.id,
        taskId: task.id,
        taskCode,
        threadId: `th-${i}`,
        assigneeBotId: 'core-builder',
        outcome,
        commitSha: isFailed ? null : `deadbeef${i}`,
        changedFiles: [`src/mod-${i}.ts`, `tests/mod-${i}.test.ts`],
        diffStat: `+${20 + i} -${i} across 2 files`,
        verifyCommand: `npm run test:mod-${i}`,
        verifyExitCode: isFailed ? exitCode : 0,
        diagnosticHead: isFailed ? diagToken : null,
        remainingBudget: isFailed
          ? {business: i === 14 ? 0 : 2, acceptance: 1, task: i === 14 ? 0 : 2}
          : {business: 2, acceptance: 1, task: 3},
        totalChars: 6_500,
      });
      allReceipts.push(receipt);
      persistCompactDispatchReceipt(store.db, dispatch.id, receipt);

      if (isFailed) {
        expectedFailures.push({
          dispatchId: dispatch.id,
          verifyExitCode: exitCode,
          diagnosticToken: `FAIL_TOKEN_${i}`,
          nextAction: receipt.nextAction,
        });
      }

      orch.sendMessage({
        runId: run.id,
        fromHandle: `bot:core-builder:w${i}`,
        type: 'worker_done',
        subject: `Task ${taskCode}`,
        body: isFailed
          ? `${diagToken}\n` + 'verbose stack line\n'.repeat(120)
          : `Implemented module ${i} completely.\n` +
            'detailed prose summary '.repeat(240),
        dispatchCapability,
        payload: {
          taskId: task.id,
          dispatchId: dispatch.id,
          outcome: isFailed ? 'failed' : 'succeeded',
        },
      });
    }

    const projected = projectCompactBatchForCoordinator(
      allReceipts,
      COMPACT_BATCH_MAX_CHARS,
    );
    assert.ok(projected.totalChars <= COMPACT_BATCH_MAX_CHARS);
    assert.equal(projected.serialized.length, projected.totalChars);
    assert.equal(projected.failedCount, 4);
    assert.equal(projected.succeededCount, 16);
    assert.ok(projected.foldedSummary !== null);
    assert.ok(projected.foldedCount >= 12);

    const reports = loadChiefWorkerReports(store.db, 'post-wave-20');
    const compactJson = JSON.stringify(reports);
    const prettyJson = JSON.stringify(reports, null, 2);
    assert.ok(
      compactJson.length <= COMPACT_BATCH_MAX_CHARS,
      `compactJson length ${compactJson.length} exceeded ${COMPACT_BATCH_MAX_CHARS}`,
    );
    assert.ok(
      prettyJson.length <= COMPACT_BATCH_MAX_CHARS,
      `prettyJson length ${prettyJson.length} exceeded ${COMPACT_BATCH_MAX_CHARS}`,
    );

    for (const expected of expectedFailures) {
      const match = reports.find(r => r.dispatchId === expected.dispatchId);
      assert.ok(match, `Missing failed card ${expected.dispatchId}`);
      assert.equal(match.verifyExitCode, expected.verifyExitCode);
      assert.equal(match.nextAction, expected.nextAction);
      assert.ok(
        typeof match.diagnosticHead === 'string' &&
          match.diagnosticHead.includes(expected.diagnosticToken),
        `Missing diagnosticHead for ${expected.dispatchId}: ${String(match.diagnosticHead)}`,
      );
    }

    const foldedEntry = reports.find(
      r => r.kind === 'folded_succeeded_summary',
    );
    assert.ok(foldedEntry, 'Expected tail succeeded cards to be folded');
    assert.ok(Array.isArray(foldedEntry.foldedDispatchIds));
    assert.ok((foldedEntry.foldedDispatchIds as unknown[]).length >= 12);

    // Record all returned reports in session journal and confirm idempotent consumedDispatches deduplication.
    const journal = new SessionJournalStore(store);
    reports.forEach((report, idx) => {
      journal.upsertStreamItem({
        sessionId: 'sess-wave-20',
        channelId: 'chan-wave-20',
        turnId: 'post-wave-20',
        attemptId: 1,
        kind: 'child_result',
        itemKey: `child-${idx}`,
        status: 'completed',
        payload: {kind: 'worker_report', report},
      });
    });
    journal.upsertStreamItem({
      sessionId: 'sess-wave-20',
      channelId: 'chan-wave-20',
      turnId: 'post-wave-20',
      attemptId: 1,
      kind: 'dispatch_notice',
      itemKey: 'notice-1',
      status: 'completed',
      payload: {runId: run.id},
    });

    const afterConsume = loadChiefWorkerReports(
      store.db,
      'post-wave-20',
      'post-wave-20',
    );
    assert.deepEqual(afterConsume, []);

    const hasNewRow = store.db
      .prepare(
        `SELECT ${hasNewWorkerReport} AS hasNew FROM orch_chief_batches b WHERE b.post_id = ?`,
      )
      .get('post-wave-20') as {hasNew: number};
    assert.equal(hasNewRow.hasNew, 0);
  } finally {
    store.close();
  }
});

test('legacy rows with NULL compact_receipt_json degrade to 300-char excerpt and preserve readChiefWorkerReport pagination', () => {
  const store = new ForgeStore(':memory:');
  const tempDir = mkdtempSync(join(tmpdir(), 'compact-receipt-transcript-'));
  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: 'Legacy DB compatibility'});
    store.db
      .prepare("INSERT INTO orch_chief_batches VALUES (?,?,'resuming','zh')")
      .run('post-legacy', run.id);

    const taskOk = orch.createTask({
      runId: run.id,
      title: 'Task 3.1 Legacy long report',
      spec: 'Generate legacy prose report',
    });
    const dOk = orch.dispatchTask({
      runId: run.id,
      taskId: taskOk.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:pm-analyst:legacy',
      immediateStart: true,
      enqueueOutbox: false,
    });
    const fullLegacyBody = '旧库报告🪨'.repeat(1_200) + '尾部验收标志';
    orch.sendMessage({
      runId: run.id,
      fromHandle: 'bot:pm-analyst:legacy',
      type: 'worker_done',
      subject: 'Legacy ok',
      body: fullLegacyBody,
      dispatchCapability: dOk.dispatchCapability,
      payload: {
        taskId: taskOk.id,
        dispatchId: dOk.dispatch.id,
        outcome: 'succeeded',
      },
    });

    // Legacy failed row with plain-text non-JSON last_failure and NULL compact_receipt_json.
    const taskFail = orch.createTask({
      runId: run.id,
      title: 'Task 3.2 Legacy failure',
      spec: 'Fail cleanly',
    });
    const dFail = orch.dispatchTask({
      runId: run.id,
      taskId: taskFail.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:core-builder:legacy',
      immediateStart: true,
      enqueueOutbox: false,
    });
    orch.failDispatch(
      dFail.dispatch.id,
      'Legacy plain failure: ECONNREFUSED 127.0.0.1:9222 ' + 'z'.repeat(400),
    );

    // Ensure compact_receipt_json is explicitly NULL on both legacy rows.
    store.db
      .prepare('UPDATE orch_dispatches SET compact_receipt_json = NULL')
      .run();

    const reports = loadChiefWorkerReports(store.db, 'post-legacy');
    assert.equal(reports.length, 2);
    assert.ok(
      JSON.stringify(reports, null, 2).length <= COMPACT_BATCH_MAX_CHARS,
    );

    const okReport = reports.find(r => r.dispatchId === dOk.dispatch.id)!;
    assert.ok(okReport);
    assert.equal(okReport.outcome, 'succeeded');
    assert.equal(okReport.nextAction, 'promote_downstream');
    assert.equal(okReport.totalChars, countCodePoints(fullLegacyBody));
    assert.equal(
      countCodePoints(String(okReport.result)),
      COMPACT_LEGACY_BODY_EXCERPT_CHARS,
    );
    assert.equal(okReport.nextOffset, COMPACT_LEGACY_BODY_EXCERPT_CHARS);

    // Reconstruct entire legacy body through readChiefWorkerReport pagination.
    let rebuilt = String(okReport.result);
    let cursor: number | null =
      typeof okReport.nextOffset === 'number' ? okReport.nextOffset : null;
    while (typeof cursor === 'number') {
      const page = readChiefWorkerReport(
        store.db,
        'post-legacy',
        dOk.dispatch.id,
        cursor,
      );
      rebuilt += String(page.result);
      cursor = page.nextOffset;
    }
    assert.equal(rebuilt, fullLegacyBody);

    const failReport = reports.find(r => r.dispatchId === dFail.dispatch.id)!;
    assert.ok(failReport);
    assert.equal(failReport.outcome, 'failed_verifiable');
    assert.equal(failReport.nextAction, 'steer_retry_once');
    assert.match(String(failReport.diagnosticHead), /ECONNREFUSED/);

    // Verify external transcriptRef file fallback pagination when DB body is empty.
    const transcriptFile = join(tempDir, 'worker.jsonl');
    const transcriptText = 'TRANSCRIPT_LINE_🪨_'.repeat(300) + 'EOF_MARKER';
    writeFileSync(transcriptFile, transcriptText, 'utf8');
    const taskRef = orch.createTask({
      runId: run.id,
      title: 'Task 3.3 External transcript',
      spec: 'Pointer pagination',
    });
    const dRef = orch.dispatchTask({
      runId: run.id,
      taskId: taskRef.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:core-builder:ref',
      immediateStart: true,
      enqueueOutbox: false,
    });
    persistCompactDispatchReceipt(
      store.db,
      dRef.dispatch.id,
      buildCompactDispatchReceipt({
        dispatchId: dRef.dispatch.id,
        taskId: taskRef.id,
        outcome: 'succeeded',
        assigneeBotId: 'core-builder',
        transcriptRef: {
          sessionFile: transcriptFile,
          totalChars: countCodePoints(transcriptText),
        },
      }),
    );
    orch.sendMessage({
      runId: run.id,
      fromHandle: 'bot:core-builder:ref',
      type: 'worker_done',
      subject: 'External transcript ok',
      body: '',
      dispatchCapability: dRef.dispatchCapability,
      payload: {
        taskId: taskRef.id,
        dispatchId: dRef.dispatch.id,
        outcome: 'succeeded',
      },
    });
    // Without an allowed managed root, arbitrary temp paths must NOT be read.
    const blockedAtZero = readChiefWorkerReport(
      store.db,
      'post-legacy',
      dRef.dispatch.id,
      0,
    );
    assert.equal(blockedAtZero.result, '');
    assert.equal(blockedAtZero.totalChars, 0);
    assert.throws(
      () => readChiefWorkerReport(store.db, 'post-legacy', dRef.dispatch.id, 1),
      /回执/,
    );

    // With explicit managed root whitelist, legitimate transcript pagination succeeds.
    let fromTranscript = '';
    let transcriptCursor: number | null = 0;
    while (typeof transcriptCursor === 'number') {
      const page = readChiefWorkerReport(
        store.db,
        'post-legacy',
        dRef.dispatch.id,
        transcriptCursor,
        {allowedTranscriptRoots: [tempDir]},
      );
      fromTranscript += String(page.result);
      transcriptCursor = page.nextOffset;
    }
    assert.equal(fromTranscript, transcriptText);
  } finally {
    rmSync(tempDir, {recursive: true, force: true});
    store.close();
  }
});

test('passive domain events stay read-only, filter by tags, advance cursors without duplicates, and cause 0 wakeups', async () => {
  const store = new ForgeStore(':memory:');
  const harness = makeWakeupHarness(store);
  try {
    const run = harness.orchestration.createRun({
      sessionId: 'sess-domain-1',
      objective: 'Domain event routing',
      coordinatorHandle: 'bot:chief-supervisor',
    });
    const task = harness.orchestration.createTask({
      runId: run.id,
      title: 'Task 4.1 Schema update',
      spec: 'Update SQLite schema',
    });
    const {dispatch} = harness.orchestration.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:core-builder:d1',
      immediateStart: true,
      enqueueOutbox: false,
    });

    // Write passive progress notes, compact receipts, and domain events.
    updateDispatchProgressNote(
      store.db,
      dispatch.id,
      'Applying schema migration',
    );
    const ev1 = appendDomainEvent(store.db, {
      sessionId: 'sess-domain-1',
      changeId: 'chg-01',
      taskCode: '4.1',
      files: ['src/main/persistence/schema.sql'],
      eventKind: 'dispatch_succeeded',
      summary: 'Added domain cursor table indexes',
      commitSha: '1122334455',
    });
    const ev2 = appendDomainEvent(store.db, {
      sessionId: 'sess-domain-1',
      changeId: 'chg-01',
      taskCode: '4.2',
      files: ['src/renderer/src/components/BoardView.tsx'],
      eventKind: 'dispatch_succeeded',
      summary: 'Updated Kanban status badge styling',
      commitSha: '66778899aa',
    });
    const ev3 = appendDomainEvent(store.db, {
      sessionId: 'sess-domain-1',
      changeId: 'chg-01',
      taskCode: '4.3',
      domainTags: ['security', 'spec'],
      eventKind: 'spec_amended',
      summary: 'Tightened capability scope verification rule',
    });

    assert.ok(ev1.domainTags.includes('data'));
    assert.ok(ev2.domainTags.includes('frontend'));
    assert.deepEqual(ev3.domainTags, ['security', 'spec']);

    await sleep(80);
    assert.equal(harness.delivered.length, 0);
    assert.equal(harness.projectWakes.length, 0);
    assert.equal(harness.receipts.length, 0);

    // Architect reads data + spec events (read-only: cursor does not move until explicitly advanced).
    const firstRead = readBotDomainEventsSinceCursor(
      store.db,
      'bot:architect-lead',
      'sess-domain-1',
      ['data', 'spec'],
    );
    assert.equal(firstRead.readOnly, true);
    assert.equal(firstRead.previousCursorSeq, 0);
    assert.deepEqual(
      firstRead.events.map(e => e.seq),
      [ev1.seq, ev3.seq],
    );
    assert.match(firstRead.digest, /Added domain cursor table indexes/);
    assert.match(firstRead.digest, /Tightened capability scope/);
    assert.ok(!firstRead.digest.includes('Kanban status badge'));

    // Reading again before advancing returns the same unread delta (pure read).
    const repeatBeforeAdvance = readBotDomainEventsSinceCursor(
      store.db,
      'architect-lead',
      'sess-domain-1',
      ['data', 'spec'],
    );
    assert.equal(repeatBeforeAdvance.events.length, 2);

    // Advance cursor -> no duplicates on subsequent read.
    const advanced = advanceBotDomainCursor(
      store.db,
      'architect-lead',
      'sess-domain-1',
      firstRead.latestSeq,
    );
    assert.equal(advanced, ev3.seq);
    // Attempting to roll cursor backwards is ignored monotonically.
    assert.equal(
      advanceBotDomainCursor(store.db, 'architect-lead', 'sess-domain-1', 1),
      ev3.seq,
    );

    const afterAdvance = readBotDomainEventsSinceCursor(
      store.db,
      'architect-lead',
      'sess-domain-1',
      ['data', 'spec'],
    );
    assert.equal(afterAdvance.events.length, 0);
    assert.equal(afterAdvance.previousCursorSeq, ev3.seq);

    // New spec event arrives -> only the new event is returned for architect-lead.
    const ev4 = appendDomainEvent(store.db, {
      sessionId: 'sess-domain-1',
      changeId: 'chg-01',
      taskCode: '4.4',
      domainTags: ['spec'],
      eventKind: 'spec_amended',
      summary: 'Frozen API contract v2',
    });
    const nextDelta = readBotDomainEventsSinceCursor(
      store.db,
      'architect-lead',
      'sess-domain-1',
      ['data', 'spec'],
    );
    assert.deepEqual(
      nextDelta.events.map(e => e.seq),
      [ev4.seq],
    );

    // Independent specialist bot maintains its own cursor and only sees frontend events.
    const feDelta = readBotDomainEventsSinceCursor(
      store.db,
      'frontend-bot',
      'sess-domain-1',
      ['frontend'],
    );
    assert.deepEqual(
      feDelta.events.map(e => e.seq),
      [ev2.seq],
    );

    // Verify orch_tasks was never mutated by readBotDomainEventsSinceCursor.
    assert.equal(harness.orchestration.getTask(task.id)?.status, 'dispatched');
    assert.equal(harness.delivered.length, 0);
    assert.equal(harness.projectWakes.length, 0);
  } finally {
    harness.stop();
    store.close();
  }
});

test('BotMailboxWakeup enforces 0 wakeups for status/heartbeat, 50ms urgent window, 1200ms batch window, and batch->urgent upgrade', async () => {
  assert.equal(WAKING_MESSAGE_TYPES.has('status'), false);
  assert.equal(WAKING_MESSAGE_TYPES.has('heartbeat'), false);
  assert.equal(WAKING_MESSAGE_TYPES.has('dispatch'), false);
  assert.equal(classifyWakeBurstTier('question'), 'urgent');
  assert.equal(classifyWakeBurstTier('escalation'), 'urgent');
  assert.equal(classifyWakeBurstTier('decision_gate'), 'urgent');
  assert.equal(classifyWakeBurstTier('worker_done'), 'batch');
  assert.equal(classifyWakeBurstTier('merge_ready'), 'batch');
  assert.equal(classifyWakeBurstTier('handoff'), 'batch');
  assert.equal(classifyWakeBurstTier('status'), 'none');
  assert.equal(classifyWakeBurstTier('heartbeat'), 'none');

  const store = new ForgeStore(':memory:');
  const harness = makeWakeupHarness(store);
  try {
    assert.equal(
      harness.wakeup.resolveBurstWindowMs('question'),
      DEFAULT_URGENT_BURST_WINDOW_MS,
    );
    assert.equal(
      harness.wakeup.resolveBurstWindowMs('escalation'),
      DEFAULT_URGENT_BURST_WINDOW_MS,
    );
    assert.equal(
      harness.wakeup.resolveBurstWindowMs('decision_gate'),
      DEFAULT_URGENT_BURST_WINDOW_MS,
    );
    assert.equal(
      harness.wakeup.resolveBurstWindowMs('worker_done'),
      DEFAULT_BATCH_BURST_WINDOW_MS,
    );
    assert.equal(
      harness.wakeup.resolveBurstWindowMs('merge_ready'),
      DEFAULT_BATCH_BURST_WINDOW_MS,
    );
    assert.equal(
      harness.wakeup.resolveBurstWindowMs('handoff'),
      DEFAULT_BATCH_BURST_WINDOW_MS,
    );
    assert.equal(harness.wakeup.resolveBurstWindowMs('status'), null);
    assert.equal(harness.wakeup.resolveBurstWindowMs('heartbeat'), null);

    // 1. status & heartbeat & passive domain events -> strictly 0 wakeups.
    const silentRun = harness.orchestration.createRun({
      sessionId: 'v4s-proj-silent',
      objective: 'Silent telemetry check',
      coordinatorHandle: 'bot:chief-supervisor',
    });
    harness.orchestration.sendMessage({
      runId: silentRun.id,
      fromHandle: 'bot:core-builder:w1',
      toHandle: 'bot:chief-supervisor',
      type: 'status',
      subject: 'Progress update',
      body: 'Compiling step 2/5',
    });
    harness.orchestration.sendMessage({
      runId: silentRun.id,
      fromHandle: 'bot:core-builder:w1',
      toHandle: 'bot:chief-supervisor',
      type: 'heartbeat',
      subject: 'Heartbeat',
      body: 'alive',
    });
    appendDomainEvent(store.db, {
      sessionId: 'v4s-proj-silent',
      eventKind: 'progress',
      summary: 'Passive telemetry event',
    });
    await sleep(120);
    assert.equal(harness.projectWakes.length, 0);
    assert.equal(harness.delivered.length, 0);
    assert.equal(harness.receipts.length, 0);

    // 2. question & escalation -> 50ms urgent wakeup window.
    const urgentRun = harness.orchestration.createRun({
      sessionId: 'v4s-proj-urgent',
      objective: 'Urgent escalation check',
      coordinatorHandle: 'bot:chief-supervisor',
    });
    const urgentStart = Date.now();
    harness.orchestration.sendMessage({
      runId: urgentRun.id,
      fromHandle: 'bot:core-builder:u1',
      toHandle: 'bot:chief-supervisor',
      type: 'question',
      priority: 'high',
      subject: 'Need schema choice',
      body: 'Should we keep column nullable?',
    });
    await sleep(160);
    assert.equal(harness.projectWakes.length, 1);
    assert.equal(harness.projectWakes[0], urgentRun.id);
    const urgentReceipt = harness.receipts.at(-1)!;
    assert.equal(urgentReceipt.wakeTier, 'urgent');
    assert.equal(urgentReceipt.windowMs, 50);
    assert.ok(
      urgentReceipt.latencyMs >= 30 && urgentReceipt.latencyMs < 400,
      `Expected ~50ms urgent latency, got ${urgentReceipt.latencyMs}ms`,
    );
    assert.ok(Date.now() - urgentStart < 500);

    // 3. worker_done wave -> 1200ms batch aggregation window (coalesces multiple arrivals into 1 wake).
    const batchRun = harness.orchestration.createRun({
      sessionId: 'v4s-proj-batch',
      objective: 'Batch aggregation check',
      coordinatorHandle: 'bot:chief-supervisor',
    });
    for (let i = 1; i <= 4; i += 1) {
      harness.orchestration.sendMessage({
        runId: batchRun.id,
        fromHandle: `bot:core-builder:b${i}`,
        toHandle: 'bot:chief-supervisor',
        type: 'worker_done',
        subject: `Card ${i} done`,
        body: `Done ${i}`,
      });
      await sleep(30);
    }
    // At ~300ms total elapsed, batch window (1200ms) must NOT have fired yet.
    await sleep(180);
    assert.equal(
      harness.projectWakes.filter(id => id === batchRun.id).length,
      0,
    );

    // Wait past 1200ms window -> fires exactly once for all 4 arrivals.
    await sleep(1_100);
    assert.equal(
      harness.projectWakes.filter(id => id === batchRun.id).length,
      1,
    );
    const batchReceipt = harness.receipts.find(r => r.runId === batchRun.id)!;
    assert.ok(batchReceipt);
    assert.equal(batchReceipt.batchCount, 4);
    assert.equal(batchReceipt.wakeTier, 'batch');
    assert.equal(batchReceipt.windowMs, 1_200);
    assert.ok(
      batchReceipt.latencyMs >= 1_050,
      `Expected >= 1050ms batch latency, got ${batchReceipt.latencyMs}ms`,
    );

    // 4. Open 1200ms batch bucket immediately upgrades to 50ms urgent window when escalation arrives.
    const upgradeRun = harness.orchestration.createRun({
      sessionId: 'v4s-proj-upgrade',
      objective: 'Batch to urgent upgrade check',
      coordinatorHandle: 'bot:chief-supervisor',
    });
    harness.orchestration.sendMessage({
      runId: upgradeRun.id,
      fromHandle: 'bot:core-builder:up1',
      toHandle: 'bot:chief-supervisor',
      type: 'worker_done',
      subject: 'Card 1 done',
      body: 'Finished card 1',
    });
    await sleep(40);
    harness.orchestration.sendMessage({
      runId: upgradeRun.id,
      fromHandle: 'bot:core-builder:up2',
      toHandle: 'bot:chief-supervisor',
      type: 'escalation',
      priority: 'high',
      subject: 'Blocked on permission',
      body: 'Need write scope approval',
    });
    await sleep(180);
    assert.equal(
      harness.projectWakes.filter(id => id === upgradeRun.id).length,
      1,
    );
    const upgradeReceipt = harness.receipts.find(
      r => r.runId === upgradeRun.id,
    )!;
    assert.equal(upgradeReceipt.batchCount, 2);
    assert.equal(upgradeReceipt.wakeTier, 'urgent');
    assert.equal(upgradeReceipt.windowMs, 50);
    assert.ok(
      upgradeReceipt.latencyMs < 400,
      `Expected fast urgent upgrade (<400ms), got ${upgradeReceipt.latencyMs}ms`,
    );
  } finally {
    harness.stop();
    store.close();
  }
});

test('readChiefWorkerReport rejects out-of-bounds, traversal, directory, and symlinked sessionFile paths', () => {
  const store = new ForgeStore(':memory:');
  const baseDir = mkdtempSync(join(tmpdir(), 'compact-receipt-guard-'));
  const managedRoot = join(baseDir, 'native-sessions');
  const outsideDir = join(baseDir, 'outside-secrets');
  mkdirSync(managedRoot, {recursive: true});
  mkdirSync(outsideDir, {recursive: true});
  const secretFile = join(outsideDir, 'secret.txt');
  writeFileSync(secretFile, 'TOP_SECRET_SHOULD_NEVER_LEAK', 'utf8');
  const subDirInside = join(managedRoot, 'subdir');
  mkdirSync(subDirInside, {recursive: true});

  // Directory junction/symlink inside managedRoot pointing outside managedRoot.
  const escapeDirLink = join(managedRoot, 'escape-dir');
  symlinkSync(
    outsideDir,
    escapeDirLink,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const escapeViaDirLink = join(escapeDirLink, 'secret.txt');

  // Optional direct file symlink (tested whenever OS allows file symlinks).
  const directSymlink = join(managedRoot, 'direct-link.jsonl');
  let hasDirectFileSymlink = false;
  try {
    symlinkSync(secretFile, directSymlink, 'file');
    hasDirectFileSymlink = true;
  } catch {
    // Non-elevated Windows without Developer Mode may disallow file symlinks; junction still covers symlink escape.
  }

  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: 'Transcript path security'});
    store.db
      .prepare("INSERT INTO orch_chief_batches VALUES (?,?,'resuming','zh')")
      .run('post-sec', run.id);

    const registerEmptyDispatch = (label: string, sessionFile: string) => {
      const task = orch.createTask({
        runId: run.id,
        title: `Task ${label}`,
        spec: 'Security check',
      });
      const {dispatch, dispatchCapability} = orch.dispatchTask({
        runId: run.id,
        taskId: task.id,
        providerKey: 'pi',
        assigneeHandle: `bot:core-builder:${label}`,
        immediateStart: true,
        enqueueOutbox: false,
      });
      persistCompactDispatchReceipt(
        store.db,
        dispatch.id,
        buildCompactDispatchReceipt({
          dispatchId: dispatch.id,
          taskId: task.id,
          outcome: 'succeeded',
          assigneeBotId: 'core-builder',
          transcriptRef: {sessionFile, totalChars: 100},
        }),
      );
      orch.sendMessage({
        runId: run.id,
        fromHandle: `bot:core-builder:${label}`,
        type: 'worker_done',
        subject: label,
        body: '',
        dispatchCapability,
        payload: {
          taskId: task.id,
          dispatchId: dispatch.id,
          outcome: 'succeeded',
        },
      });
      return dispatch.id;
    };

    const maliciousCases = [
      {name: 'outside-file', path: secretFile},
      {
        name: 'dotdot-traversal',
        path: join(managedRoot, '..', 'outside-secrets', 'secret.txt'),
      },
      {name: 'directory-path', path: subDirInside},
      {name: 'symlink-dir-escape', path: escapeViaDirLink},
      ...(hasDirectFileSymlink
        ? [{name: 'direct-file-symlink', path: directSymlink}]
        : []),
    ];

    for (const tc of maliciousCases) {
      const dispatchId = registerEmptyDispatch(tc.name, tc.path);
      const atZero = readChiefWorkerReport(
        store.db,
        'post-sec',
        dispatchId,
        0,
        {
          allowedTranscriptRoots: [managedRoot],
        },
      );
      assert.equal(
        atZero.result,
        '',
        `Expected empty fallback for malicious path (${tc.name})`,
      );
      assert.throws(
        () =>
          readChiefWorkerReport(store.db, 'post-sec', dispatchId, 1, {
            allowedTranscriptRoots: [managedRoot],
          }),
        /回执/,
        `Expected NOT_FOUND for malicious path (${tc.name}) at offset > 0`,
      );
    }

    // Even inside an allowed root, config/credential extensions (.json/.toml/.env/.sqlite) and
    // filenames matching auth/credential/secret must be strictly rejected with zero leakage.
    const agentDir = join(managedRoot, 'agent');
    const sessionsDir = join(managedRoot, 'sessions');
    mkdirSync(agentDir, {recursive: true});
    mkdirSync(sessionsDir, {recursive: true});
    const sensitiveInsideFiles = [
      {name: 'agent-auth-json', path: join(agentDir, 'auth.json')},
      {name: 'sessions-auth-json', path: join(sessionsDir, 'auth.json')},
      {name: 'config-toml', path: join(managedRoot, 'config.toml')},
      {name: 'dot-env', path: join(managedRoot, '.env')},
      {name: 'state-sqlite', path: join(managedRoot, 'state.sqlite')},
      {name: 'auth-jsonl', path: join(sessionsDir, 'auth-dump.jsonl')},
      {name: 'credential-log', path: join(sessionsDir, 'credential.log')},
      {name: 'secret-txt', path: join(sessionsDir, 'secret-notes.txt')},
    ];
    for (const sf of sensitiveInsideFiles) {
      writeFileSync(sf.path, `LEAK_${sf.name}_TOKEN=sk-secret-12345`, 'utf8');
      const dispatchId = registerEmptyDispatch(sf.name, sf.path);
      const atZero = readChiefWorkerReport(
        store.db,
        'post-sec',
        dispatchId,
        0,
        {
          allowedTranscriptRoots: [managedRoot],
        },
      );
      assert.equal(
        atZero.result,
        '',
        `Expected zero leakage for sensitive file (${sf.name})`,
      );
      assert.equal(atZero.totalChars, 0);
      assert.throws(
        () =>
          readChiefWorkerReport(store.db, 'post-sec', dispatchId, 1, {
            allowedTranscriptRoots: [managedRoot],
          }),
        /回执/,
        `Expected NOT_FOUND for sensitive file (${sf.name}) at offset > 0`,
      );
    }
  } finally {
    rmSync(baseDir, {recursive: true, force: true});
    store.close();
  }
});

test('25 succeeded + 10 failed cards keep all 25 foldedDispatchIds intact for idempotent consumption and tolerate malformed journal rows', () => {
  const store = new ForgeStore(':memory:');
  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: '35-card mixed wave'});
    store.db
      .prepare("INSERT INTO orch_chief_batches VALUES (?,?,'resuming','zh')")
      .run('post-35', run.id);

    const failedIds: string[] = [];
    const succeededIds: string[] = [];

    for (let i = 1; i <= 35; i += 1) {
      const isFailed = i <= 10;
      const task = orch.createTask({
        runId: run.id,
        title: `Task 5.${i} Mixed card`,
        spec: `Card ${i}`,
      });
      const {dispatch, dispatchCapability} = orch.dispatchTask({
        runId: run.id,
        taskId: task.id,
        providerKey: 'pi',
        assigneeHandle: `bot:core-builder:m${i}`,
        immediateStart: true,
        enqueueOutbox: false,
      });
      if (isFailed) failedIds.push(dispatch.id);
      else succeededIds.push(dispatch.id);

      persistCompactDispatchReceipt(
        store.db,
        dispatch.id,
        buildCompactDispatchReceipt({
          dispatchId: dispatch.id,
          taskId: task.id,
          taskCode: `5.${i}`,
          assigneeBotId: 'core-builder',
          outcome: isFailed ? 'failed_verifiable' : 'succeeded',
          verifyCommand: `npm run check:${i}`,
          verifyExitCode: isFailed ? 1 : 0,
          diagnosticHead: isFailed
            ? `ERR_MIX_${i}: assertion mismatch on branch ${i}`
            : null,
          changedFiles: [`src/m-${i}.ts`],
          totalChars: 2_000,
        }),
      );
      orch.sendMessage({
        runId: run.id,
        fromHandle: `bot:core-builder:m${i}`,
        type: 'worker_done',
        subject: `Card ${i}`,
        body: isFailed ? `ERR_MIX_${i}` : `Done ${i}`,
        dispatchCapability,
        payload: {
          taskId: task.id,
          dispatchId: dispatch.id,
          outcome: isFailed ? 'failed' : 'succeeded',
        },
      });
    }

    // Initialize session_journal_entries and insert an unrelated malformed JSON row to ensure consumedDispatches stays resilient.
    const journal = new SessionJournalStore(store);
    store.db
      .prepare(
        `INSERT INTO session_journal_entries
         (entry_id, session_id, channel_id, turn_id, attempt_id, kind, item_key, status, payload_json, superseded_by_attempt_id, created_at, updated_at)
         VALUES ('bad-entry','sess-bad','chan-bad','other-turn',1,'child_result','bad-key','completed','{malformed json',NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`,
      )
      .run();

    const reports = loadChiefWorkerReports(store.db, 'post-35', 'post-35');
    const pretty = JSON.stringify(reports, null, 2);
    assert.ok(
      pretty.length <= COMPACT_BATCH_MAX_CHARS,
      `Expected <= ${COMPACT_BATCH_MAX_CHARS}, got ${pretty.length}`,
    );

    for (const fid of failedIds) {
      const item = reports.find(r => r.dispatchId === fid);
      assert.ok(item, `Missing failed dispatch ${fid}`);
      assert.equal(item.verifyExitCode, 1);
      assert.equal(item.nextAction, 'steer_retry_once');
      assert.ok(
        typeof item.diagnosticHead === 'string' &&
          item.diagnosticHead.includes('ERR_MIX_'),
      );
    }

    const folded = reports.find(r => r.kind === 'folded_succeeded_summary');
    assert.ok(folded, 'Expected folded_succeeded_summary');
    assert.equal(folded.count, 25);
    assert.ok(Array.isArray(folded.foldedDispatchIds));
    assert.equal((folded.foldedDispatchIds as string[]).length, 25);
    for (const sid of succeededIds) {
      assert.ok(
        (folded.foldedDispatchIds as string[]).includes(sid),
        `Missing folded succeeded id ${sid}`,
      );
    }

    reports.forEach((report, idx) => {
      journal.upsertStreamItem({
        sessionId: 'sess-35',
        channelId: 'chan-35',
        turnId: 'post-35',
        attemptId: 1,
        kind: 'child_result',
        itemKey: `c35-${idx}`,
        status: 'completed',
        payload: {kind: 'worker_report', report},
      });
    });
    journal.upsertStreamItem({
      sessionId: 'sess-35',
      channelId: 'chan-35',
      turnId: 'post-35',
      attemptId: 1,
      kind: 'dispatch_notice',
      itemKey: 'notice-35',
      status: 'completed',
      payload: {runId: run.id},
    });

    assert.deepEqual(
      loadChiefWorkerReports(store.db, 'post-35', 'post-35'),
      [],
    );
    const hasNewRow = store.db
      .prepare(
        `SELECT ${hasNewWorkerReport} AS hasNew FROM orch_chief_batches b WHERE b.post_id = ?`,
      )
      .get('post-35') as {hasNew: number};
    assert.equal(hasNewRow.hasNew, 0);
  } finally {
    store.close();
  }
});

test('20 and 45 concurrent failed cards strictly obey <= 4000 char budget and drain cleanly without infinite loops', () => {
  for (const failCount of [20, 45]) {
    const store = new ForgeStore(':memory:');
    try {
      const orch = new OrchestrationStore(store.db);
      const postId = `post-fail-${failCount}`;
      const run = orch.createRun({objective: `${failCount} failures`});
      store.db
        .prepare("INSERT INTO orch_chief_batches VALUES (?,?,'resuming','zh')")
        .run(postId, run.id);

      const allReceipts = [];
      for (let i = 1; i <= failCount; i += 1) {
        const task = orch.createTask({
          runId: run.id,
          title: `Task 6.${i} Long failure title for stress testing overflow`,
          spec: `Stress card ${i}`,
        });
        const {dispatch, dispatchCapability} = orch.dispatchTask({
          runId: run.id,
          taskId: task.id,
          providerKey: 'pi',
          assigneeHandle: `bot:core-builder:f${i}`,
          immediateStart: true,
          enqueueOutbox: false,
        });
        const receipt = buildCompactDispatchReceipt({
          dispatchId: dispatch.id,
          taskId: task.id,
          taskCode: `6.${i}`,
          assigneeBotId: 'core-builder',
          outcome: 'failed_verifiable',
          verifyCommand: `node --test tests/stress-${i}.verify.ts`,
          verifyExitCode: 1,
          diagnosticHead:
            `STRESS_FAIL_${i}: AssertionError expected contract invariant ${i} ` +
            'x'.repeat(120),
          totalChars: 5_000,
        });
        allReceipts.push(receipt);
        persistCompactDispatchReceipt(store.db, dispatch.id, receipt);
        orch.sendMessage({
          runId: run.id,
          fromHandle: `bot:core-builder:f${i}`,
          type: 'worker_done',
          subject: `Fail ${i}`,
          body: `STRESS_FAIL_${i}`,
          dispatchCapability,
          payload: {
            taskId: task.id,
            dispatchId: dispatch.id,
            outcome: 'failed',
          },
        });
      }

      const projected = projectCompactBatchForCoordinator(
        allReceipts,
        COMPACT_BATCH_MAX_CHARS,
      );
      assert.ok(
        projected.totalChars <= COMPACT_BATCH_MAX_CHARS,
        `projectCompactBatchForCoordinator(${failCount} fails) exceeded budget: ${projected.totalChars}`,
      );
      assert.ok(JSON.parse(projected.serialized));

      const journal = new SessionJournalStore(store);
      let attempt = 0;
      const deliveredDispatchIds = new Set<string>();
      while (attempt < 10) {
        attempt += 1;
        const reports = loadChiefWorkerReports(store.db, postId, postId);
        if (reports.length === 0) break;
        const pretty = JSON.stringify(reports, null, 2);
        assert.ok(
          pretty.length <= COMPACT_BATCH_MAX_CHARS,
          `loadChiefWorkerReports(${failCount} fails, attempt ${attempt}) exceeded budget: ${pretty.length}`,
        );
        const pageDispatchIds = reports
          .map(r => (typeof r.dispatchId === 'string' ? r.dispatchId : null))
          .filter((id): id is string => Boolean(id));
        assert.ok(
          pageDispatchIds.length > 0,
          `Expected monotonic progress on attempt ${attempt}`,
        );
        for (const id of pageDispatchIds) deliveredDispatchIds.add(id);

        if (failCount === 45 && attempt === 1) {
          const overflow = reports.find(
            r => r.kind === 'overflow_failed_summary',
          );
          assert.ok(overflow, 'Expected overflow_failed_summary for 45 fails');
          assert.ok(Number(overflow.overflowFailedCount) > 0);
        }

        reports.forEach((report, idx) => {
          journal.upsertStreamItem({
            sessionId: `sess-f-${failCount}`,
            channelId: `chan-f-${failCount}`,
            turnId: postId,
            attemptId: attempt,
            kind: 'child_result',
            itemKey: `cf-${attempt}-${idx}`,
            status: 'completed',
            payload: {kind: 'worker_report', report},
          });
        });
        journal.upsertStreamItem({
          sessionId: `sess-f-${failCount}`,
          channelId: `chan-f-${failCount}`,
          turnId: postId,
          attemptId: attempt,
          kind: 'dispatch_notice',
          itemKey: `nf-${attempt}`,
          status: 'completed',
          payload: {runId: run.id},
        });
      }
      assert.equal(
        deliveredDispatchIds.size,
        failCount,
        `Expected all ${failCount} failed dispatches to drain cleanly`,
      );
      assert.deepEqual(loadChiefWorkerReports(store.db, postId, postId), []);
    } finally {
      store.close();
    }
  }
});

test('serializeCompactReceipt preserves diagnosticHead under 500-char dispatchId and obeys tiny maxChars=80 boundary', () => {
  const hugeDispatchId = 'dsp_' + 'a'.repeat(490) + '_tail99';
  const receipt = buildCompactDispatchReceipt({
    dispatchId: hugeDispatchId,
    taskId: 'task_' + 'b'.repeat(200),
    taskCode: '7.1',
    assigneeBotId: 'core-builder',
    outcome: 'failed_verifiable',
    verifyCommand: 'npm test',
    verifyExitCode: 2,
    diagnosticHead: 'TypeError: cannot read property token of undefined',
    nextAction: 'steer_retry_once',
    totalChars: 9_000,
  });

  const serialized = serializeCompactReceipt(
    receipt,
    COMPACT_RECEIPT_MAX_CHARS,
  );
  assert.ok(
    serialized.length <= COMPACT_RECEIPT_MAX_CHARS,
    `Expected <= ${COMPACT_RECEIPT_MAX_CHARS}, got ${serialized.length}`,
  );
  const parsed = JSON.parse(serialized) as Record<string, unknown>;
  assert.equal(parsed.verifyExitCode, 2);
  assert.equal(parsed.nextAction, 'steer_retry_once');
  assert.match(
    String(parsed.diagnosticHead),
    /TypeError: cannot read property/,
  );
  assert.ok(String(parsed.dispatchId).endsWith('tail99'));

  // Tiny 80-char budget must still produce strictly <= 80 valid JSON.
  const tinyReceipt = buildCompactDispatchReceipt({
    dispatchId: hugeDispatchId,
    taskId: 't1',
    assigneeBotId: 'core-builder',
    outcome: 'blocked_spec_conflict',
    verifyExitCode: 1,
    diagnosticHead: 'Spec conflict on schema',
    nextAction: 'open_spec_amendment_card',
  });
  const tiny = serializeCompactReceipt(tinyReceipt, 80);
  assert.ok(
    tiny.length <= 80,
    `Expected <= 80 chars, got ${tiny.length}: ${tiny}`,
  );
  assert.ok(JSON.parse(tiny));
});

test('batch-to-urgent upgrade near dueAt never delays wakeup past original batch deadline', async () => {
  const store = new ForgeStore(':memory:');
  const orchestration = new OrchestrationStore(store.db);
  const projectWakes: string[] = [];
  const receipts: WakeLatencyReceipt[] = [];
  const wakeup = new BotMailboxWakeup({
    orchestration,
    botGroups: {
      isGroupBusy: () => false,
      deliverMailboxWake: async input => ({
        message: {
          id: 'm1',
          groupId: `home-${input.botId}`,
          threadId: '',
          sequence: 1,
          rootRequestId: 'm1',
          rootSequence: 1,
          author: {kind: 'owner', name: 'Mailbox'},
          text: input.text,
          handoffDepth: 0,
          turns: [],
          createdAt: new Date().toISOString(),
        },
        wokenBotIds: [input.botId],
      }),
      onTurnSettled: () => () => {},
    },
    hasActiveWorkersForBot: () => false,
    onWakeProjectRun: runId => projectWakes.push(runId),
    urgentBurstWindowMs: 250,
    batchBurstWindowMs: 120,
    onWakeRecorded: r => receipts.push(r),
  });
  wakeup.start();
  try {
    const run = orchestration.createRun({
      sessionId: 'v4s-proj-dueat',
      objective: 'DueAt upgrade clamp',
      coordinatorHandle: 'bot:chief-supervisor',
    });
    const t0 = Date.now();
    orchestration.sendMessage({
      runId: run.id,
      fromHandle: 'bot:core-builder:d1',
      toHandle: 'bot:chief-supervisor',
      type: 'worker_done',
      subject: 'Batch item',
      body: 'Done',
    });
    await sleep(90);
    // Only ~30ms left before original 120ms batch dueAt; urgent window is 250ms -> must clamp to remaining ~30ms!
    orchestration.sendMessage({
      runId: run.id,
      fromHandle: 'bot:core-builder:d2',
      toHandle: 'bot:chief-supervisor',
      type: 'escalation',
      priority: 'high',
      subject: 'Late urgent',
      body: 'Urgent',
    });
    await sleep(110);
    assert.equal(projectWakes.length, 1);
    const elapsed = Date.now() - t0;
    assert.ok(
      receipts[0]!.latencyMs < 240 && elapsed < 320,
      `Expected wakeup before original dueAt (+jitter), got latency=${receipts[0]!.latencyMs}ms`,
    );
  } finally {
    wakeup.stop();
    store.close();
  }
});

test('loadChiefWorkerEscalations returns question, urgent decision_gate, and high escalation sorted by priority and exposes orch_questions metadata', () => {
  const store = new ForgeStore(':memory:');
  try {
    const orch = new OrchestrationStore(store.db);
    const run = orch.createRun({objective: 'Multi-kind escalation loading'});
    const task = orch.createTask({
      runId: run.id,
      title: 'Task 8.1 Escalation bridge',
      spec: 'Verify question/decision_gate/escalation loading',
    });
    const {dispatch} = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'bot:core-builder:e1',
      immediateStart: true,
      enqueueOutbox: false,
    });

    // 1. normal-priority question (inserted first) with linked orch_questions row.
    const qMsg = orch.sendMessage({
      runId: run.id,
      fromHandle: 'bot:core-builder:e1',
      toHandle: 'bot:chief-supervisor',
      type: 'question',
      priority: 'normal',
      subject: 'Clarify field default',
      body: 'Should nullable default to empty string?',
      threadId: 'th-q1',
      payload: {botId: 'core-builder'},
    }).message;
    store.db
      .prepare(
        `INSERT INTO orch_questions
         (message_id, run_id, dispatch_id, asker_handle, question, options_json, status, escalation_kind, created_at)
         VALUES (?, ?, ?, ?, ?, '[]', 'pending', 'question', ?)`,
      )
      .run(
        qMsg.id,
        run.id,
        dispatch.id,
        'bot:core-builder:e1',
        'Should nullable default to empty string?',
        new Date().toISOString(),
      );

    // 2. high-priority escalation (inserted second).
    const escMsg = orch.sendMessage({
      runId: run.id,
      fromHandle: 'bot:core-builder:e1',
      toHandle: 'bot:chief-supervisor',
      type: 'escalation',
      priority: 'high',
      subject: 'Worker check failed',
      body: 'Flaky integration endpoint returned 503',
      threadId: 'th-e1',
      payload: {dispatchId: dispatch.id, botId: 'core-builder'},
    }).message;

    // 3. urgent-priority decision_gate (inserted third, must sort FIRST) with linked spec_conflict question row.
    const gateMsg = orch.sendMessage({
      runId: run.id,
      fromHandle: 'bot:core-builder:e1',
      toHandle: 'bot:chief-supervisor',
      type: 'decision_gate',
      priority: 'urgent',
      subject: 'Spec conflict on REQ-04',
      body: 'REQ-04 contradicts existing DB unique constraint',
      threadId: 'th-g1',
      payload: {dispatchId: dispatch.id, botId: 'core-builder'},
    }).message;
    store.db
      .prepare(
        `INSERT INTO orch_questions
         (message_id, run_id, dispatch_id, asker_handle, question, options_json, status, escalation_kind, created_at)
         VALUES (?, ?, ?, ?, ?, '[]', 'pending', 'spec_conflict', ?)`,
      )
      .run(
        gateMsg.id,
        run.id,
        dispatch.id,
        'bot:core-builder:e1',
        'REQ-04 contradicts existing DB unique constraint',
        new Date().toISOString(),
      );

    // Non-escalation status message must be excluded.
    orch.sendMessage({
      runId: run.id,
      fromHandle: 'bot:core-builder:e1',
      toHandle: 'bot:chief-supervisor',
      type: 'status',
      priority: 'urgent',
      subject: 'Status ping',
      body: 'Should not appear in escalations',
    });

    const loaded = loadChiefWorkerEscalations(store.db, run.id);
    assert.equal(loaded.inFlightWorkers, 1);
    assert.equal(loaded.escalations.length, 3);
    assert.deepEqual(
      loaded.escalations.map(e => e.messageId),
      [gateMsg.id, escMsg.id, qMsg.id],
    );

    const [first, second, third] = loaded.escalations;
    assert.equal(first!.messageType, 'decision_gate');
    assert.equal(first!.priority, 'urgent');
    assert.equal(first!.questionId, gateMsg.id);
    assert.equal(first!.escalationKind, 'spec_conflict');

    assert.equal(second!.messageType, 'escalation');
    assert.equal(second!.priority, 'high');
    assert.equal(second!.questionId, undefined);

    assert.equal(third!.messageType, 'question');
    assert.equal(third!.priority, 'normal');
    assert.equal(third!.questionId, qMsg.id);
    assert.equal(third!.escalationKind, 'question');
    assert.equal(third!.dispatchId, dispatch.id);
  } finally {
    store.close();
  }
});
