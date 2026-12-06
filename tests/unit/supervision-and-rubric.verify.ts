import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {
  buildProjectSupervisionPulse,
  evaluateWorkerTurnCompleteness,
  inspectThreadWorktreeDiff,
  readThreadIntermediateTrace,
} from '../../src/main/bots/worker-supervision.ts';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import {
  buildBlindAuditChecklistPrompt,
  evaluateVerificationRubric,
  parseBlindChecklistJson,
  RUBRIC_VERSION,
  scanDeterministicHygieneRules,
} from '../../src/main/verification/verification-rubric.ts';
import {
  classifyTurnFailureText,
  isTruncatedOrProtocolFailureText,
} from '../../src/shared/turn-notice-classifier.ts';

function initTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-sup-'));
  const git = (args: string[]) =>
    execFileSync('git', args, {cwd: dir, encoding: 'utf8', stdio: 'pipe'});
  git(['init']);
  git(['config', 'user.email', 'test@harnessless.local']);
  git(['config', 'user.name', 'Harnessless Test']);
  mkdirSync(join(dir, 'src'), {recursive: true});
  mkdirSync(join(dir, 'verify'), {recursive: true});
  writeFileSync(
    join(dir, 'src', 'app.mjs'),
    'export function add(a, b) { return a + b; }\n',
    'utf8',
  );
  writeFileSync(
    join(dir, 'verify', 'probe.test.mjs'),
    'console.log("OK");\n',
    'utf8',
  );
  git(['add', '.']);
  git(['commit', '-m', 'init']);
  return dir;
}

test('Worker Supervision catches slacking, zero-diff claims, scope drift, thrashing, and bounds auto-nudges', () => {
  const repoDir = initTempGitRepo();
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE chief_thread_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf8',
    }).trim();

    // 1. Zero-diff claim mismatch: worker claims "已实现" without touching any file.
    const cleanDiff = inspectThreadWorktreeDiff({
      worktreePath: repoDir,
      baseCommit,
      targetFiles: ['src/app.mjs'],
    });
    const zeroDiffAudit = evaluateWorkerTurnCompleteness({
      threadId: 'th-zero',
      threadKind: 'engineering',
      goal: 'Implement rate limiter',
      replyText: '已实现完整限流逻辑并更新 src/app.mjs。',
      expectCodeChanges: true,
      diff: cleanDiff,
      autoNudgeCount: 0,
      status: 'done',
    });
    assert.equal(zeroDiffAudit.verdict, 'slacking');
    assert.equal(zeroDiffAudit.canAutoContinue, true);
    assert.ok(
      zeroDiffAudit.signals.some(s => s.code === 'ZERO_DIFF_CLAIM_MISMATCH'),
    );
    assert.ok(
      zeroDiffAudit.autoFollowUpPrompt?.includes('ZERO_DIFF_CLAIM_MISMATCH'),
    );

    // 2. Bounded auto-nudge: after 2 nudges, refuses infinite loop and builds escalationSummary.
    const cappedAudit = evaluateWorkerTurnCompleteness({
      threadId: 'th-zero',
      threadKind: 'engineering',
      goal: 'Implement rate limiter',
      replyText: '先写个占位，其余部分请自行补充。',
      expectCodeChanges: true,
      diff: cleanDiff,
      autoNudgeCount: 2,
      maxAutoNudges: 2,
      status: 'done',
    });
    assert.equal(cappedAudit.verdict, 'slacking');
    assert.equal(cappedAudit.canAutoContinue, false);
    assert.ok(cappedAudit.escalationSummary?.includes('autoNudges=2/2'));

    // 3. Scope drift + TODO stub in real git diff + frozen test tamper detection.
    writeFileSync(
      join(repoDir, 'src', 'app.mjs'),
      'export function add(a, b) {\n  // TODO: implement overflow check\n  return a + b;\n}\n',
      'utf8',
    );
    writeFileSync(
      join(repoDir, 'src', 'unplanned.mjs'),
      'export const x = 1;\n',
      'utf8',
    );
    const driftDiff = inspectThreadWorktreeDiff({
      worktreePath: repoDir,
      baseCommit,
      targetFiles: ['src/app.mjs'],
    });
    assert.deepEqual(driftDiff.outOfScopeFiles, ['src/unplanned.mjs']);
    const stubAndDriftAudit = evaluateWorkerTurnCompleteness({
      threadId: 'th-drift',
      threadKind: 'engineering',
      goal: 'Add overflow check',
      replyText: 'Updated src/app.mjs.',
      expectCodeChanges: true,
      diff: driftDiff,
      status: 'done',
    });
    assert.equal(stubAndDriftAudit.verdict, 'slacking');
    assert.ok(stubAndDriftAudit.signals.some(s => s.code === 'SCOPE_DRIFT'));
    assert.ok(
      stubAndDriftAudit.signals.some(s => s.code === 'SLACKING_PLACEHOLDER'),
    );

    // 4. Zero-friction intermediate trace drill-down + thrashing detection + native JSONL tail.
    const nativeLog = join(repoDir, 'native-session.jsonl');
    writeFileSync(
      nativeLog,
      ['{"turn":1,"tool":"bash"}', '{"turn":2,"exit":1}'].join('\n'),
      'utf8',
    );
    const ins = db.prepare(
      'INSERT INTO chief_thread_events(thread_id, kind, data_json, created_at) VALUES (?,?,?,?)',
    );
    for (let i = 0; i < 3; i++) {
      ins.run(
        'th-thrash',
        'tool-result',
        JSON.stringify({
          toolName: 'bash',
          status: 'failed',
          summary: `attempt ${i + 1} syntax error`,
        }),
        new Date().toISOString(),
      );
    }
    const trace = readThreadIntermediateTrace(db, 'th-thrash', {
      limit: 20,
      includeNativeTailLines: 2,
      nativeSessionFile: nativeLog,
    });
    assert.equal(trace.failedToolCount, 3);
    assert.equal(trace.nativeSessionTail.length, 2);
    const thrashAudit = evaluateWorkerTurnCompleteness({
      threadId: 'th-thrash',
      threadKind: 'engineering',
      goal: 'Fix build',
      replyText: 'Tried running bash.',
      expectCodeChanges: false,
      trace,
      status: 'done',
    });
    assert.equal(thrashAudit.verdict, 'thrashing');
    assert.equal(thrashAudit.canAutoContinue, false);

    // 5. Project supervision pulse combines WIP, stalled threads, flagged threads, and Decision Packets.
    const orch = new OrchestrationStore(db);
    const run = orch.createRun({
      sessionId: 'sess-pulse',
      objective: 'Pulse supervision test',
      coordinatorHandle: 'bot:chief-supervisor',
    });
    const task = orch.createTask({
      runId: run.id,
      title: 'Implement module',
      spec: 'Worker asks clarifying question',
    });
    const disp = orch.dispatchTask({
      runId: run.id,
      taskId: task.id,
      providerKey: 'pi',
      assigneeHandle: 'worker:b1',
      immediateStart: true,
    });
    orch.askQuestion({
      runId: run.id,
      dispatchId: disp.dispatch.id,
      askerHandle: 'worker:b1',
      question: 'Use sliding window or token bucket?',
      contextSummary: 'Implementing REQ-02 rate limiter in src/server.mjs',
      options: ['Sliding window', 'Token bucket'],
      recommendedDefault: 'Sliding window',
    });
    ins.run(
      'th-flagged',
      'supervision-audit',
      JSON.stringify({
        verdict: 'slacking',
        healthy: false,
        signals: [{code: 'SLACKING_PLACEHOLDER', evidence: 'TODO stub found'}],
      }),
      new Date().toISOString(),
    );
    const nowMs = Date.now();
    const pulse = buildProjectSupervisionPulse({
      projectId: 'proj-alpha',
      db,
      orchestration: orch,
      threads: [
        {
          id: 'th-stalled',
          title: 'Stalled worker',
          botId: 'bot-dev',
          status: 'running',
          threadKind: 'engineering',
          goal: 'Build',
          worktreePath: repoDir,
          baseCommit,
          targetFiles: ['src/app.mjs'],
          updatedAt: new Date(nowMs - 20 * 60 * 1000).toISOString(),
        },
        {
          id: 'th-flagged',
          title: 'Slacking worker',
          botId: 'bot-dev',
          status: 'done',
          threadKind: 'engineering',
          goal: 'Build',
          worktreePath: repoDir,
          baseCommit,
          targetFiles: ['src/app.mjs'],
          updatedAt: new Date(nowMs).toISOString(),
        },
      ],
      nowMs,
    });
    assert.equal(pulse.stalledThreads.length, 1);
    assert.equal(pulse.flaggedThreads.length, 1);
    assert.equal(pulse.pendingDecisionPackets.length, 1);
    assert.ok(pulse.unreadMailboxCount >= 1);
    assert.ok(pulse.recommendedNextAction.includes('th-flagged'));
  } finally {
    db.close();
    rmSync(repoDir, {recursive: true, force: true});
  }
});

test('Deterministic Verification Rubric enforces exact arithmetic, hard gates, and evidence-backed blind checklist', () => {
  // 1. Clean PASS with all 5 blind checklist items backed by real citations -> 100/100 Grade A.
  const prompt = buildBlindAuditChecklistPrompt({
    changeId: 'chg-demo',
    specExcerpt: 'REQ-01: GET /api/stats returns JSON.',
    diffExcerpt:
      '+++ b/src/server.mjs\n@@ -1,2 +1,4 @@\n+app.get("/api/stats")',
    probeSummary: 'node verify/http.test.mjs -> exit 0',
  });
  assert.ok(prompt.includes('Do NOT output any numeric score'));
  assert.ok(prompt.includes('CHK-01'));

  const parsedClean = parseBlindChecklistJson(`\`\`\`json
  {
    "items": [
      {"id": "CHK-01", "passed": true, "evidence": "src/server.mjs:18 implements GET /api/stats matching REQ-01"},
      {"id": "CHK-02", "passed": true, "evidence": "src/server.mjs:44 returns 429 with Retry-After header"},
      {"id": "CHK-03", "passed": true, "evidence": "git diff shows full sliding-window implementation with zero TODOs"},
      {"id": "CHK-04", "passed": true, "evidence": "only src/server.mjs modified inside declared scope"},
      {"id": "CHK-05", "passed": true, "evidence": "verify/http.test.mjs made real HTTP calls and verified 200 and 429"}
    ]
  }
  \`\`\``);
  assert.equal(parsedClean?.length, 5);

  const perfect = evaluateVerificationRubric({
    writeIsolationPassed: true,
    writeIsolationSummary: 'PASS (1 file)',
    totalProbes: 2,
    passedProbes: 2,
    consistencyPassed: true,
    consistencyErrorCount: 0,
    totalReqCount: 2,
    coveredReqCount: 2,
    staticFindings: [],
    outOfScopeFiles: [],
    regressionPassed: true,
    blindChecklist: parsedClean,
  });
  assert.equal(perfect.rubricVersion, RUBRIC_VERSION);
  assert.equal(perfect.totalScore, 100);
  assert.equal(perfect.riskScore, 0);
  assert.equal(perfect.grade, 'A');
  assert.equal(perfect.verdict, 'PASS');
  assert.equal(
    perfect.dimensions.reduce((acc, d) => acc + d.earnedPoints, 0),
    perfect.totalScore,
  );

  // 2. Blind checklist with empty/short evidence cannot award free points.
  const weakEvidenceReport = evaluateVerificationRubric({
    writeIsolationPassed: true,
    writeIsolationSummary: 'PASS',
    totalProbes: 2,
    passedProbes: 2,
    consistencyPassed: true,
    consistencyErrorCount: 0,
    totalReqCount: 2,
    coveredReqCount: 2,
    staticFindings: [],
    outOfScopeFiles: [],
    regressionPassed: true,
    blindChecklist: [
      {id: 'CHK-01', passed: true, evidence: 'ok'}, // too short -> rejected!
      {id: 'CHK-02', passed: true, evidence: 'src/server.mjs:44 handles 429'},
      {
        id: 'CHK-03',
        passed: true,
        evidence: 'src/server.mjs:10 no stubs found',
      },
      {
        id: 'CHK-04',
        passed: true,
        evidence: 'git diff touches src/server.mjs only',
      },
      {
        id: 'CHK-05',
        passed: true,
        evidence: 'verify/http.test.mjs real HTTP probes',
      },
    ],
  });
  assert.equal(weakEvidenceReport.totalScore, 98);
  assert.equal(
    weakEvidenceReport.blindChecklistEvaluated[0]?.rejectionReason,
    'missing_evidence_citation',
  );

  // 3. P0 secret finding triggers GATE-SEC-P0 hard fail and caps score <= 49.
  const secretDiff = [
    '+++ b/src/config.mjs',
    '@@ -1,1 +1,2 @@',
    '+const api_key = "sk_live_1234567890abcdef";',
  ].join('\n');
  const findings = scanDeterministicHygieneRules({
    changedFiles: ['src/config.mjs'],
    diffText: secretDiff,
  });
  assert.equal(findings[0]?.ruleId, 'SEC-01');
  assert.equal(findings[0]?.severity, 'P0');
  const failedRubric = evaluateVerificationRubric({
    writeIsolationPassed: true,
    writeIsolationSummary: 'PASS',
    totalProbes: 2,
    passedProbes: 2,
    consistencyPassed: true,
    consistencyErrorCount: 0,
    totalReqCount: 1,
    coveredReqCount: 1,
    staticFindings: findings,
    outOfScopeFiles: [],
    regressionPassed: true,
    blindChecklist: parsedClean,
  });
  assert.equal(failedRubric.hardGateFailed, true);
  assert.equal(failedRubric.verdict, 'FAIL');
  assert.equal(failedRubric.grade, 'F');
  assert.ok(failedRubric.totalScore <= 49);
});

test('Turn notice classifier maps 429, usage limit, auth, and truncated output into structured TurnNoticeRecord', () => {
  const usage = classifyTurnFailureText({
    rawText: 'FreeUsageLimitError: usage limit reached, reset after 2h',
    isEn: false,
  });
  assert.equal(usage.kind, 'usage_limit');
  assert.equal(usage.retryable, false);

  const rate = classifyTurnFailureText({
    rawText: 'HTTP 429 Too Many Requests: rate limit exceeded',
    isEn: false,
  });
  assert.equal(rate.kind, 'rate_limit');
  assert.equal(rate.statusCode, 429);
  assert.equal(rate.retryable, true);

  const truncRaw =
    '[Mailbox Reply · wake=1ms]\nGET /health\n处理器截断，请求体和实际响应待核。';
  assert.equal(isTruncatedOrProtocolFailureText(truncRaw), true);
  const trunc = classifyTurnFailureText({rawText: truncRaw, isEn: false});
  assert.equal(trunc.kind, 'error');
  assert.equal(trunc.errorType, 'truncated_output');
});
