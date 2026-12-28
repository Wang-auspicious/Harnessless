import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {executeScopedBotEdit} from '../../src/main/bots/scoped-bot-edit.ts';
import {GitWorktreeManager} from '../../src/main/git/git-worktree.ts';
import {UpstreamCommandHub} from '../../src/main/orchestration/command-hub.ts';
import {
  EscalationBridgeService,
  maskEscalationText,
  type EscalationResolutionResumeEvent,
} from '../../src/main/orchestration/escalation-bridge-service.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import type {ModelGatewayEngine} from '../../src/main/providers/model-gateway.ts';
import {startHostToolBridgeServer} from '../../src/main/session/host-tool-bridge-server.ts';
import {
  classifyLedgerVsCodeError,
  sanitizeWorkerTaskBrief,
} from '../../src/main/spec-workflow/worker-brief-sanitizer.ts';
import type {RequirementsCollabEngine} from '../../src/main/spec-workflow/requirements-collab.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {TEST_POLICY_PATH} from '../../src/main/verification/testing/qa-lead.ts';
import type {RepositoryEntry} from '../../src/shared/types.ts';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function seedWorkerContext(
  store: ForgeStore,
  input: {
    readonly sessionId: string;
    readonly runId: string;
    readonly taskId: string;
    readonly dispatchId: string;
    readonly threadId: string;
    readonly capability: string;
    readonly providerSessionId: string;
    readonly workspacePath: string;
  },
): void {
  const ts = new Date().toISOString();
  store.db
    .prepare(
      `INSERT OR IGNORE INTO v4_master_sessions
        (id, title, title_customized, mode, execution_mode, permission_mode,
         workspace_path, session_kind, hub_id, repo_id, stage, term, cr_passed,
         created_at, updated_at)
       VALUES (?, 'Spec Escalation Test', 0, 'team', 'local', 'full-access',
         ?, 'workspace', 'hub-1', 'repo-1', 'executing', 1, 0, ?, ?)`,
    )
    .run(input.sessionId, input.workspacePath, ts, ts);

  store.db
    .prepare(
      `INSERT OR IGNORE INTO orch_runs
        (id, session_id, objective, coordinator_bot_id, coordinator_handle,
         consumer_generation, status, created_at, updated_at)
       VALUES (?, ?, 'Build parser module', 'chief-supervisor', 'bot:chief-supervisor', 1, 'active', ?, ?)`,
    )
    .run(input.runId, input.sessionId, ts, ts);

  store.db
    .prepare(
      `INSERT OR IGNORE INTO orch_tasks
        (id, run_id, parent_task_id, title, spec, status, deps_json, assigned_provider, created_at)
       VALUES (?, ?, NULL, 'Implement date parser', 'Handle historical date formats', 'dispatched', '[]', 'codex', ?)`,
    )
    .run(input.taskId, input.runId, ts);

  store.db
    .prepare(
      `INSERT OR IGNORE INTO orch_dispatches
        (id, run_id, task_id, attempt_number, provider_key, assignee_handle,
         worktree_path, capability_hash, status, failure_count, dispatched_at, created_at)
       VALUES (?, ?, ?, 1, 'codex', 'bot:core-builder', ?, ?, 'dispatched', 0, ?, ?)`,
    )
    .run(
      input.dispatchId,
      input.runId,
      input.taskId,
      input.workspacePath,
      sha256(input.capability),
      ts,
      ts,
    );

  store.db
    .prepare(
      `INSERT OR IGNORE INTO chief_threads
        (id, session_id, repo_id, source_session_id, source_post_id, channel_id,
         bot_id, title, goal, mode, status, worktree_path, scope_json,
         provider_session_id, dispatch_id, updated_at)
       VALUES (?, ?, 'repo-1', ?, '', 'ch-1', 'core-builder', 'Parser Thread',
         'Implement parser', 'single_worker', 'running', ?, '["src/parser.ts"]',
         ?, ?, ?)`,
    )
    .run(
      input.threadId,
      input.sessionId,
      input.sessionId,
      input.workspacePath,
      input.providerSessionId,
      input.dispatchId,
      ts,
    );
}

function createHub(
  store: ForgeStore,
  onEscalationResolved: (ev: EscalationResolutionResumeEvent) => void,
): UpstreamCommandHub {
  const collabStub = {
    postAgentNotice: () => ({id: 'post-stub'}),
  } as unknown as RequirementsCollabEngine;
  const gatewayStub = {} as unknown as ModelGatewayEngine;
  return new UpstreamCommandHub({
    store,
    collab: collabStub,
    gateway: gatewayStub,
    publish: () => {},
    onEscalationResolved,
  });
}

function initTempGitRepo(root: string): {
  readonly repoDir: string;
  readonly repo: RepositoryEntry;
} {
  const repoDir = join(root, 'repo');
  mkdirSync(repoDir, {recursive: true});
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Verifier', '-c', 'user.email=test@localhost', ...args],
      {cwd: repoDir, encoding: 'utf8', windowsHide: true},
    );
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repoDir, 'app.mjs'), 'export const value = 1;\n', 'utf8');
  writeFileSync(
    join(repoDir, 'app.test.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import test from 'node:test';",
      "import {value} from './app.mjs';",
      "test('value is updated', () => { assert.equal(value, 2); });",
      '',
    ].join('\n'),
    'utf8',
  );
  git('add', '.');
  git('commit', '-qm', 'init');
  const now = new Date().toISOString();
  return {
    repoDir,
    repo: {
      id: 'repo-esc-1',
      hubId: 'hub-1',
      name: 'esc-repo',
      tier: 'service',
      localPath: repoDir,
      defaultBranch: 'main',
      verifyCommand: 'node --test app.test.mjs',
      verifyCommandRevision: 1,
      contractSummary: '',
      boundedContext: '',
      lastHumanInteractionAt: now,
      spacedReviewCount: 0,
      createdAt: now,
    },
  };
}

test('sanitizeWorkerTaskBrief strips host ledger clauses while preserving code and test instructions', () => {
  const rawGoal = [
    '实现 src/date-parser.ts 的多格式历史日期解析并支持 YYYY-MM 回退。',
    '- 完成后更新 docs/changes/chg-42/tasks.md 对应复选框为 [x]',
    '- 将截图哈希写入 docs/changes/chg-42/evidence.md',
    '- 自查宿主 SQLite 额度表确认修订预算未超限',
    '- 执行宿主封存并完成发布授权签字',
    '- 补充 tests/date-parser.test.ts 覆盖边界用例并运行 node --test tests/date-parser.test.ts；完成后勾选 tasks.md 复选框。',
  ].join('\n');

  const result = sanitizeWorkerTaskBrief(rawGoal, [
    'src/date-parser.ts',
    'tests/date-parser.test.ts',
  ]);

  assert.equal(result.hadHostLedgerDirectives, true);
  assert.ok(result.strippedDirectives.length >= 5);
  assert.match(result.sanitizedGoal, /src\/date-parser\.ts/);
  assert.match(result.sanitizedGoal, /YYYY-MM/);
  assert.match(result.sanitizedGoal, /tests\/date-parser\.test\.ts/);
  assert.match(
    result.sanitizedGoal,
    /node --test tests\/date-parser\.test\.ts/,
  );
  assert.doesNotMatch(result.sanitizedGoal, /复选框为 \[x\]/);
  assert.doesNotMatch(result.sanitizedGoal, /将截图哈希写入/);
  assert.doesNotMatch(result.sanitizedGoal, /自查宿主 SQLite 额度表/);
  assert.doesNotMatch(result.sanitizedGoal, /执行宿主封存/);
  assert.match(result.sanitizedGoal, /\[Host Responsibility Boundary\]/);
  assert.match(result.sanitizedGoal, /worker_escalate/);

  // When tasks.md itself IS in authorizedPaths (OpenSpec planning), keep tasks.md clauses.
  const planningResult = sanitizeWorkerTaskBrief(
    '编辑 docs/changes/chg-42/tasks.md 任务拆解，并同步更新 tasks.md 状态。',
    ['docs/changes/chg-42/tasks.md'],
  );
  assert.equal(planningResult.hadHostLedgerDirectives, false);
  assert.match(
    planningResult.sanitizedGoal,
    /docs\/changes\/chg-42\/tasks\.md/,
  );

  // classifyLedgerVsCodeError cleanly distinguishes pure ledger, pure code, and mixed errors.
  const ledgerOnly = classifyLedgerVsCodeError(
    [
      'File outside authorized scope: docs/changes/chg-42/tasks.md',
      'frozenAt metadata changed on host ledger',
      'orch_coding_budget revision limit mismatch',
    ].join('\n'),
    ['src/date-parser.ts'],
  );
  assert.equal(ledgerOnly.category, 'host_ledger_error');
  assert.equal(ledgerOnly.isHostLedgerError, true);
  assert.equal(ledgerOnly.shouldForwardToWorker, false);
  assert.equal(ledgerOnly.sanitizedFeedbackForWorker, '');

  const codeOnly = classifyLedgerVsCodeError(
    'AssertionError [ERR_ASSERTION]: Expected 1899-05 to equal 1899-05-01 at tests/date-parser.test.ts:18',
    ['src/date-parser.ts', 'tests/date-parser.test.ts'],
  );
  assert.equal(codeOnly.category, 'code_or_test_error');
  assert.equal(codeOnly.isHostLedgerError, false);
  assert.equal(codeOnly.shouldForwardToWorker, true);

  const mixed = classifyLedgerVsCodeError(
    [
      'File outside authorized scope: docs/changes/chg-42/evidence.md',
      'AssertionError [ERR_ASSERTION]: parseDate("1899-05") returned null at tests/date-parser.test.ts:24',
    ].join('\n'),
    ['src/date-parser.ts', 'tests/date-parser.test.ts'],
  );
  assert.equal(mixed.category, 'mixed');
  assert.equal(mixed.shouldForwardToWorker, true);
  assert.doesNotMatch(mixed.sanitizedFeedbackForWorker, /evidence\.md/);
  assert.match(mixed.sanitizedFeedbackForWorker, /AssertionError/);
});

test('EscalationBridgeService atomically bridges spec_conflict across three tables, masks multiline secrets, and resolves idempotently via decision.item.resolve', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-esc-spec-'));
  const store = new ForgeStore(join(root, 'state.db'));
  try {
    const capability = 'cap_worker_secret_9f8e7d6c5b4a';
    seedWorkerContext(store, {
      sessionId: 'sess-spec-1',
      runId: 'run-spec-1',
      taskId: 'task-spec-1',
      dispatchId: 'disp-spec-1',
      threadId: 'th-spec-1',
      capability,
      providerSessionId: 'codex-thread-spec-99',
      workspacePath: root,
    });

    const resumedEvents: EscalationResolutionResumeEvent[] = [];
    const hub = createHub(store, ev => resumedEvents.push(ev));

    // Embed both single-line capability, line-continuation split capability, and Bearer token.
    const splitCap = `${capability.slice(0, 12)}\\\n${capability.slice(12)}`;
    const submitted = hub.escalations.submitWorkerEscalation({
      runId: 'run-spec-1',
      dispatchId: 'disp-spec-1',
      threadId: 'th-spec-1',
      dispatchCapability: capability,
      kind: 'spec_conflict',
      title: `Source chronology lacks exact day (leak ${capability})`,
      detail: [
        'Observed archive record only provides year-month (1905-03), conflicting with REQ-DATE-01.',
        `Debug trace: token=${splitCap}`,
        'Header: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig12345',
      ].join('\n'),
      conflictingReqIds: ['REQ-DATE-01'],
      inspectedFiles: ['src/parser.ts', 'data/chronology.json'],
      options: [
        {
          id: 'allow_partial_date',
          label: 'Allow YYYY-MM fallback when exact day is absent',
          tradeoff: 'Matches historical records; relaxes strict YYYY-MM-DD.',
        },
        {
          id: 'require_exact_day',
          label: 'Keep strict YYYY-MM-DD and omit undated records',
          tradeoff: 'Preserves strict schema but drops 14 entries.',
        },
      ],
      recommendedOption: 'allow_partial_date',
      safeDefaultAction:
        'Hold worker turn until specification conflict is resolved.',
    });

    assert.equal(submitted.route, 'host_decision_card');
    assert.equal(submitted.suspendTurn, true);
    assert.equal(submitted.coordinatorMayAllow, false);
    assert.equal(submitted.redactionCrossedNewline, true);
    assert.ok(submitted.redactedSecretsCount >= 3);
    assert.ok(submitted.linkedPacketId);
    assert.ok(submitted.linkedDecisionId);
    assert.equal(submitted.linkedCardId, submitted.linkedDecisionId);
    assert.equal(submitted.linkedApprovalId, null);

    // Verify all 3 tables written atomically and ZERO secret leakage.
    const qRow = store.db
      .prepare('SELECT * FROM orch_questions WHERE message_id = ?')
      .get(submitted.questionId) as Record<string, unknown>;
    assert.equal(qRow.status, 'pending');
    assert.equal(qRow.escalation_kind, 'spec_conflict');
    assert.equal(qRow.linked_packet_id, submitted.linkedPacketId);
    assert.equal(qRow.linked_decision_id, submitted.linkedDecisionId);
    assert.equal(String(qRow.question).includes(capability), false);
    assert.equal(String(qRow.question).includes('eyJhbGciOiJIUzI1NiJ9'), false);

    const pRow = store.db
      .prepare('SELECT * FROM foundation_decision_packets WHERE id = ?')
      .get(submitted.linkedPacketId) as Record<string, unknown>;
    assert.equal(pRow.status, 'open');
    assert.equal(String(pRow.title).includes(capability), false);
    assert.equal(String(pRow.background).includes(capability), false);
    assert.equal(String(pRow.background).includes(capability.slice(12)), false);

    const dRow = store.db
      .prepare('SELECT * FROM v4_decision_items WHERE id = ?')
      .get(submitted.linkedDecisionId) as Record<string, unknown>;
    assert.equal(dRow.status, 'open');
    assert.equal(dRow.packet_id, submitted.linkedPacketId);
    assert.equal(dRow.reversibility, 'one_way_door');
    assert.equal(String(dRow.question).includes(capability), false);

    // Pending lookup works for scoped-bot-edit turn exit detection.
    const pending =
      hub.escalations.findPendingEscalationForDispatch('disp-spec-1');
    assert.ok(pending);
    assert.equal(pending.questionId, submitted.questionId);
    assert.equal(pending.kind, 'spec_conflict');

    // Coordinator must NOT resolve one-way-door spec_conflict directly.
    assert.throws(
      () =>
        hub.escalations.resolveEscalation({
          decisionId: submitted.linkedDecisionId!,
          chosenOption: 'allow_partial_date',
          answerText: 'Auto approve',
          resolvedBy: 'coordinator',
        }),
      /requires human resolution/i,
    );

    // Resolve via real UpstreamCommandHub `decision.item.resolve` as human actor.
    const cmdRes = await hub.registry.dispatch({
      sessionId: 'sess-spec-1',
      commandId: 'decision.item.resolve',
      actor: {id: 'human-lead', kind: 'human'},
      args: {
        decisionId: submitted.linkedDecisionId!,
        chosenOptionId: 'allow_partial_date',
        status: 'decided',
        rationale: 'Allow YYYY-MM when primary source has no day.',
      },
    });
    assert.equal(cmdRes.status, 'executed');

    // All 3 tables closed in lockstep.
    const qAfter = store.db
      .prepare(
        'SELECT status, answer_body FROM orch_questions WHERE message_id = ?',
      )
      .get(submitted.questionId) as Record<string, unknown>;
    assert.equal(qAfter.status, 'answered');
    assert.match(String(qAfter.answer_body), /Host Resolution/);

    const pAfter = store.db
      .prepare(
        'SELECT status, chosen_option FROM foundation_decision_packets WHERE id = ?',
      )
      .get(submitted.linkedPacketId) as Record<string, unknown>;
    assert.equal(pAfter.status, 'resolved');
    assert.equal(pAfter.chosen_option, 'allow_partial_date');

    const dAfter = store.db
      .prepare(
        'SELECT status, chosen_option_id FROM v4_decision_items WHERE id = ?',
      )
      .get(submitted.linkedDecisionId) as Record<string, unknown>;
    assert.equal(dAfter.status, 'decided');
    assert.equal(dAfter.chosen_option_id, 'allow_partial_date');

    // Resume callback fired ONCE with saved providerSessionId.
    assert.equal(resumedEvents.length, 1);
    assert.equal(resumedEvents[0]!.threadId, 'th-spec-1');
    assert.equal(resumedEvents[0]!.providerSessionId, 'codex-thread-spec-99');
    assert.ok(resumedEvents[0]!.resumeInstruction.length <= 480);

    // Duplicate resolution is strictly idempotent and triggers zero extra wakeups.
    const duplicate = hub.escalations.resolveEscalation({
      questionId: submitted.questionId,
      chosenOption: 'allow_partial_date',
      answerText: 'Duplicate click',
      resolvedBy: 'human',
    });
    assert.equal(duplicate.alreadyResolved, true);
    assert.equal(duplicate.resumedThreadId, null);
    assert.equal(duplicate.providerSessionId, 'codex-thread-spec-99');
    assert.equal(resumedEvents.length, 1);
  } finally {
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('permission escalations enforce hard red lines, cross-newline token human-only rule, and approval callback sync', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-esc-perm-'));
  const store = new ForgeStore(join(root, 'state.db'));
  try {
    const capability = 'cap_perm_worker_1234567890ab';
    seedWorkerContext(store, {
      sessionId: 'sess-perm-1',
      runId: 'run-perm-1',
      taskId: 'task-perm-1',
      dispatchId: 'disp-perm-1',
      threadId: 'th-perm-1',
      capability,
      providerSessionId: 'codex-thread-perm-77',
      workspacePath: root,
    });

    const resumedEvents: EscalationResolutionResumeEvent[] = [];
    const hub = createHub(store, ev => resumedEvents.push(ev));

    // Hard red-line 1: TEST_POLICY_PATH
    assert.throws(
      () =>
        hub.escalations.submitWorkerEscalation({
          runId: 'run-perm-1',
          dispatchId: 'disp-perm-1',
          threadId: 'th-perm-1',
          dispatchCapability: capability,
          kind: 'permission',
          title: 'Edit QA policy',
          detail: 'Need to update test thresholds.',
          requestedScope: [TEST_POLICY_PATH],
        }),
      /protected_test_policy/i,
    );

    // Hard red-line 2: Host auth config
    assert.throws(
      () =>
        hub.escalations.submitWorkerEscalation({
          runId: 'run-perm-1',
          dispatchId: 'disp-perm-1',
          threadId: 'th-perm-1',
          dispatchCapability: capability,
          kind: 'permission',
          title: 'Inspect host auth',
          detail: 'Need credentials.',
          requestedScope: ['.harnessless/auth.json'],
        }),
      /host_auth_config/i,
    );

    // Hard red-line 3: Tampering with frozen acceptance assertions
    assert.throws(
      () =>
        hub.escalations.submitWorkerEscalation({
          runId: 'run-perm-1',
          dispatchId: 'disp-perm-1',
          threadId: 'th-perm-1',
          dispatchCapability: capability,
          kind: 'permission',
          title: 'Skip frozen assertion',
          detail:
            'Request permission to skip frozen test assertions in tests/core.test.ts.',
          requestedScope: ['tests/core.test.ts'],
        }),
      /frozen_assertion_tampering/i,
    );

    // Zero rows leaked into DB on hard-red-line rejections.
    const countAfterRedLines = store.db
      .prepare('SELECT COUNT(*) AS cnt FROM orch_questions')
      .get() as {cnt: number};
    assert.equal(countAfterRedLines.cnt, 0);

    // Multiline bearer token in permission request -> forces coordinatorMayAllow = false & R3 risk tier.
    const multilineTokenMask = maskEscalationText(
      'curl -H "Authorization: Bearer abcdef12\n34567890" https://api.local',
      capability,
    );
    assert.equal(multilineTokenMask.crossedNewline, true);
    assert.equal(multilineTokenMask.masked.includes('abcdef12'), false);

    const multilinePerm = hub.escalations.submitWorkerEscalation({
      runId: 'run-perm-1',
      dispatchId: 'disp-perm-1',
      threadId: 'th-perm-1',
      dispatchCapability: capability,
      kind: 'permission',
      title: 'Run diagnostic fetch',
      detail: 'Need adjacent helper access.',
      requestedScope: ['src/shared/date-format.ts'],
      requestedCommand: `curl -H "Authorization: Bearer ${capability.slice(0, 10)}\\\n${capability.slice(10)}" http://127.0.0.1:4100/health`,
    });
    assert.equal(multilinePerm.route, 'host_approval_card');
    assert.equal(multilinePerm.redactionCrossedNewline, true);
    assert.equal(multilinePerm.coordinatorMayAllow, false);
    assert.ok(multilinePerm.linkedApprovalId);

    const apprRow = store.db
      .prepare('SELECT * FROM v4_command_approvals WHERE approval_id = ?')
      .get(multilinePerm.linkedApprovalId) as Record<string, unknown>;
    assert.equal(apprRow.status, 'pending');
    assert.equal(apprRow.risk_tier, 'R3_EXTERNAL_OR_DESTRUCTIVE');
    assert.equal(
      String(apprRow.summary).includes(capability.slice(0, 10)),
      false,
    );
    assert.equal(
      String(apprRow.input_json).includes(capability.slice(10)),
      false,
    );

    // Coordinator cannot approve multiline-redacted permission card.
    assert.throws(
      () =>
        hub.escalations.resolveEscalation({
          approvalId: multilinePerm.linkedApprovalId!,
          chosenOption: 'approved',
          answerText: 'Coordinator trying to allow',
          resolvedBy: 'coordinator',
        }),
      /requires human resolution/i,
    );

    // Human approves via CommandRegistry.resolveApproval -> syncs orch_questions & fires resume ONCE.
    const resolved = await hub.registry.resolveApproval({
      sessionId: 'sess-perm-1',
      approvalId: multilinePerm.linkedApprovalId!,
      action: 'approve',
      note: 'Verified safe adjacent file scope.',
      actor: {id: 'human-reviewer', kind: 'human'},
    });
    assert.equal(resolved.approval.status, 'approved');

    const qClosed = store.db
      .prepare(
        'SELECT status, answer_body FROM orch_questions WHERE message_id = ?',
      )
      .get(multilinePerm.questionId) as Record<string, unknown>;
    assert.equal(qClosed.status, 'answered');
    assert.match(
      String(qClosed.answer_body),
      /Verified safe adjacent file scope/,
    );
    assert.equal(resumedEvents.length, 1);
    assert.equal(resumedEvents[0]!.providerSessionId, 'codex-thread-perm-77');

    // Clean single-line permission request allows coordinatorMayAllow = true & rejects cleanly via UI.
    const cleanPerm = hub.escalations.submitWorkerEscalation({
      runId: 'run-perm-1',
      dispatchId: 'disp-perm-1',
      threadId: 'th-perm-1',
      dispatchCapability: capability,
      kind: 'permission',
      title: 'Read sibling schema',
      detail: `Single-line token ${capability} should be masked cleanly.`,
      requestedScope: ['src/shared/types.ts'],
    });
    assert.equal(cleanPerm.redactionCrossedNewline, false);
    assert.equal(cleanPerm.coordinatorMayAllow, true);

    const rejected = await hub.registry.resolveApproval({
      sessionId: 'sess-perm-1',
      approvalId: cleanPerm.linkedApprovalId!,
      action: 'reject',
      note: 'Keep scope isolated.',
      actor: {id: 'human-reviewer', kind: 'human'},
    });
    assert.equal(rejected.approval.status, 'rejected');

    const qRejected = store.db
      .prepare(
        'SELECT status, answer_body FROM orch_questions WHERE message_id = ?',
      )
      .get(cleanPerm.questionId) as Record<string, unknown>;
    assert.equal(qRejected.status, 'answered');
    assert.match(String(qRejected.answer_body), /rejected/i);
    assert.equal(resumedEvents.length, 2);
  } finally {
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('host-tool-bridge-server exposes worker_escalate only on authorized channels and routes question/env_blocker', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-esc-bridge-'));
  const store = new ForgeStore(join(root, 'state.db'));
  try {
    const capability = 'cap_bridge_worker_abcdef123456';
    seedWorkerContext(store, {
      sessionId: 'sess-bridge-1',
      runId: 'run-bridge-1',
      taskId: 'task-bridge-1',
      dispatchId: 'disp-bridge-1',
      threadId: 'th-bridge-1',
      capability,
      providerSessionId: 'pi-sess-bridge-1',
      workspacePath: root,
    });

    const bridgeService = new EscalationBridgeService(store.db);

    // 1) Bridge without worker_escalate must reject calls to worker_escalate.
    const lockedBridge = await startHostToolBridgeServer({
      dataDir: join(root, 'bridge-locked'),
      sessionId: 'sess-bridge-1',
      cliId: 'codex',
      tools: [],
      onToolCall: async () => ({ok: true}),
    });
    try {
      const deniedRes = await fetch(`${lockedBridge.url}/tool-call`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Harnessless-Bridge-Token': lockedBridge.token,
        },
        body: JSON.stringify({
          tool: 'worker_escalate',
          args: {kind: 'question', title: 'Hi', detail: 'Should fail'},
        }),
      });
      const deniedJson = (await deniedRes.json()) as {
        ok: boolean;
        error?: string;
      };
      assert.equal(deniedJson.ok, false);
      assert.match(deniedJson.error ?? '', /unavailable in this session/i);
    } finally {
      await lockedBridge.close();
    }

    // 2) Authorized worker bridge exposes worker_escalate over HTTP and MCP and enforces channel binding.
    const workerBridge = await startHostToolBridgeServer({
      dataDir: join(root, 'bridge-worker'),
      sessionId: 'sess-bridge-1',
      cliId: 'codex',
      tools: [],
      workerEscalation: {
        bridge: bridgeService,
        runId: 'run-bridge-1',
        dispatchId: 'disp-bridge-1',
        threadId: 'th-bridge-1',
        dispatchCapability: capability,
      },
      onToolCall: async () => {
        throw new Error('unexpected fallback');
      },
    });
    try {
      const unauth = await fetch(`${workerBridge.url}/tool-call`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({tool: 'worker_escalate', args: {}}),
      });
      assert.equal(unauth.status, 401);

      const listRes = await fetch(`${workerBridge.url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Harnessless-Bridge-Token': workerBridge.token,
        },
        body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'}),
      });
      const listJson = (await listRes.json()) as {
        result: {tools: Array<{name: string}>};
      };
      assert.deepEqual(
        listJson.result.tools.map(t => t.name),
        ['worker_escalate'],
      );

      // Spoofing another dispatchId is blocked.
      const spoofRes = await fetch(`${workerBridge.url}/tool-call`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Harnessless-Bridge-Token': workerBridge.token,
        },
        body: JSON.stringify({
          tool: 'worker_escalate',
          args: {
            dispatchId: 'disp-other-999',
            kind: 'question',
            title: 'Spoofed',
            detail: 'Attempt to hijack another dispatch',
          },
        }),
      });
      const spoofJson = (await spoofRes.json()) as {
        ok: boolean;
        error?: string;
      };
      assert.equal(spoofJson.ok, false);
      assert.match(spoofJson.error ?? '', /does not match/i);

      // Legitimate env_blocker call routes to coordinator mailbox + orch_questions.
      const callRes = await fetch(`${workerBridge.url}/tool-call`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Harnessless-Bridge-Token': workerBridge.token,
        },
        body: JSON.stringify({
          tool: 'worker_escalate',
          args: {
            kind: 'env_blocker',
            title: 'Local port 5432 occupied',
            detail: 'EADDRINUSE on 127.0.0.1:5432 when launching test fixture.',
          },
        }),
      });
      const callJson = (await callRes.json()) as {
        ok: boolean;
        result?: {questionId: string; route: string; suspendTurn: boolean};
      };
      assert.equal(callJson.ok, true);
      assert.equal(callJson.result?.route, 'coordinator');
      assert.equal(callJson.result?.suspendTurn, true);

      const msgRow = store.db
        .prepare('SELECT type, priority FROM orch_messages WHERE id = ?')
        .get(callJson.result!.questionId) as Record<string, unknown>;
      assert.equal(msgRow.type, 'question');
      assert.equal(msgRow.priority, 'urgent');
    } finally {
      await workerBridge.close();
    }
  } finally {
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('executeScopedBotEdit sanitizes worker brief, returns suspended_escalation without erroring, and keeps internal protocol repair silent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-esc-scoped-'));
  const store = new ForgeStore(join(root, 'state.db'));
  try {
    const {repoDir, repo} = initTempGitRepo(root);
    const worktreesRoot = join(root, 'worktrees');
    mkdirSync(worktreesRoot, {recursive: true});
    const runner = new SandboxProcessRunner();
    const worktrees = new GitWorktreeManager(runner);

    const capability = 'cap_scoped_worker_fedcba654321';
    seedWorkerContext(store, {
      sessionId: 'sess-scoped-1',
      runId: 'run-scoped-1',
      taskId: 'task-scoped-1',
      dispatchId: 'disp-scoped-1',
      threadId: 'th-scoped-1',
      capability,
      providerSessionId: 'codex-thread-scoped-1',
      workspacePath: repoDir,
    });
    const bridge = new EscalationBridgeService(store.db);

    let capturedPrompt = '';
    const escalatingGateway: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
      invokeAgentModel: async req => {
        capturedPrompt = req.userPrompt;
        bridge.submitWorkerEscalation({
          runId: 'run-scoped-1',
          dispatchId: 'disp-scoped-1',
          threadId: 'th-scoped-1',
          dispatchCapability: capability,
          kind: 'spec_conflict',
          title: 'Conflicting constant value in frozen spec',
          detail: 'Spec says 2 in section A and 3 in section B.',
          options: [
            {id: 'opt_2', label: 'Use 2', tradeoff: 'Matches existing test.'},
            {id: 'opt_3', label: 'Use 3', tradeoff: 'Needs test amendment.'},
          ],
          recommendedOption: 'opt_2',
        });
        // Worker deliberately leaves worktree clean and replies concisely.
        return {
          mode: 'live-cli',
          providerName: 'codex',
          modelLabel: 'codex · gpt-6-luna',
          attestedModel: 'gpt-6-luna',
          providerSessionId: 'codex-thread-scoped-1',
          text: 'Escalated spec conflict via worker_escalate; awaiting resolution.',
        };
      },
    };

    const suspended = await executeScopedBotEdit({
      gateway: escalatingGateway,
      worktrees,
      runner,
      worktreesRoot,
      repo,
      currentRepository: () => repo,
      agentId: 'core-builder',
      threadId: 'th-scoped-1',
      goal: [
        'Update value in app.mjs to 2.',
        '- 完成后更新 docs/changes/c1/tasks.md 复选框为 [x]',
        '- 写入 docs/changes/c1/evidence.md 并核验宿主 SQLite 额度表',
      ].join('\n'),
      paths: ['app.mjs'],
      context: 'Unit test context',
      isEn: true,
      allowCli: true,
      checkPendingEscalation: () =>
        bridge.findPendingEscalationForDispatch('disp-scoped-1'),
      record: () => {},
    });

    // Brief was sanitized before reaching the worker.
    assert.match(capturedPrompt, /Update value in app\.mjs to 2/);
    assert.doesNotMatch(capturedPrompt, /复选框为 \[x\]/);
    assert.doesNotMatch(capturedPrompt, /核验宿主 SQLite 额度表/);
    assert.match(capturedPrompt, /\[Host Responsibility Boundary\]/);

    // Turn suspended cleanly instead of failing with EMPTY_PROPOSAL or BLOCKED.
    assert.equal(suspended.status, 'suspended_escalation');
    assert.equal(suspended.kind, 'spec_conflict');
    assert.equal(suspended.providerSessionId, 'codex-thread-scoped-1');
    assert.ok(suspended.questionId);

    // Dispatch failure count remained 0 (zero budget / failure deduction).
    const dispatchAfter = store.db
      .prepare('SELECT failure_count, status FROM orch_dispatches WHERE id = ?')
      .get('disp-scoped-1') as {failure_count: number; status: string};
    assert.equal(dispatchAfter.failure_count, 0);
    assert.equal(dispatchAfter.status, 'dispatched');

    // Resolve escalation, then verify internal protocol repair retry NEVER opens an escalation card.
    bridge.resolveEscalation({
      questionId: suspended.questionId,
      chosenOption: 'opt_2',
      answerText: 'Use 2.',
      resolvedBy: 'human',
    });
    const questionsBeforeRepair = (
      store.db.prepare('SELECT COUNT(*) AS cnt FROM orch_questions').get() as {
        cnt: number;
      }
    ).cnt;

    let attempts = 0;
    const protocolRepairGateway: Pick<ModelGatewayEngine, 'invokeAgentModel'> =
      {
        invokeAgentModel: async () => {
          attempts += 1;
          if (attempts === 1) {
            return {
              mode: 'live-cli',
              providerName: 'codex',
              modelLabel: 'codex · gpt-6-luna',
              text: 'not valid json proposal',
            };
          }
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            text: JSON.stringify({
              edits: [
                {
                  path: 'app.mjs',
                  replacements: [
                    {
                      before: 'export const value = 1;',
                      after: 'export const value = 2;',
                    },
                  ],
                },
              ],
            }),
          };
        },
      };

    const repaired = await executeScopedBotEdit({
      gateway: protocolRepairGateway,
      worktrees,
      runner,
      worktreesRoot,
      repo,
      currentRepository: () => repo,
      agentId: 'core-builder',
      threadId: 'th-scoped-1',
      goal: 'Update value in app.mjs to 2.',
      paths: ['app.mjs'],
      context: 'Unit test context',
      isEn: true,
      allowCli: false,
      localSources: new Map([['app.mjs', 'export const value = 1;\n']]),
      checkPendingEscalation: () =>
        bridge.findPendingEscalationForDispatch('disp-scoped-1'),
      record: () => {},
    });
    assert.equal(repaired.status, 'done');
    assert.equal(attempts, 2);

    // Zero new escalation rows created during internal protocol self-repair.
    const questionsAfterRepair = (
      store.db.prepare('SELECT COUNT(*) AS cnt FROM orch_questions').get() as {
        cnt: number;
      }
    ).cnt;
    assert.equal(questionsAfterRepair, questionsBeforeRepair);
  } finally {
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('P0-1: expired and stale worker approvals close orch_questions silently without forging human resolution or firing resume', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-esc-p01-'));
  const store = new ForgeStore(join(root, 'state.db'));
  try {
    const cap1 = 'cap_expire_worker_111122223333';
    seedWorkerContext(store, {
      sessionId: 'sess-p01',
      runId: 'run-p01',
      taskId: 'task-p01',
      dispatchId: 'disp-p01-exp',
      threadId: 'th-p01-exp',
      capability: cap1,
      providerSessionId: 'codex-exp-1',
      workspacePath: root,
    });
    const cap2 = 'cap_stale_worker_444455556666';
    seedWorkerContext(store, {
      sessionId: 'sess-p01',
      runId: 'run-p01',
      taskId: 'task-p01-b',
      dispatchId: 'disp-p01-stale',
      threadId: 'th-p01-stale',
      capability: cap2,
      providerSessionId: 'codex-stale-1',
      workspacePath: root,
    });

    const resumed: EscalationResolutionResumeEvent[] = [];
    const hub = createHub(store, ev => resumed.push(ev));

    // Case 1: Approval expires automatically via expires_at <= now.
    const expEsc = hub.escalations.submitWorkerEscalation({
      runId: 'run-p01',
      dispatchId: 'disp-p01-exp',
      threadId: 'th-p01-exp',
      dispatchCapability: cap1,
      kind: 'permission',
      title: 'Read adjacent utility',
      detail: 'Need read access to src/util.ts.',
      requestedScope: ['src/util.ts'],
    });
    store.db
      .prepare(
        'UPDATE v4_command_approvals SET expires_at = ? WHERE approval_id = ?',
      )
      .run('2020-01-01T00:00:00.000Z', expEsc.linkedApprovalId);

    // Case 2: Worker thread stops running -> approval settles as stale (worker-ended).
    const staleEsc = hub.escalations.submitWorkerEscalation({
      runId: 'run-p01',
      dispatchId: 'disp-p01-stale',
      threadId: 'th-p01-stale',
      dispatchCapability: cap2,
      kind: 'permission',
      title: 'Read adjacent schema',
      detail: 'Need read access to src/schema.ts.',
      requestedScope: ['src/schema.ts'],
    });
    store.db
      .prepare("UPDATE chief_threads SET status = 'paused' WHERE id = ?")
      .run('th-p01-stale');

    hub.registry.settleWorkerApprovals();

    const qExp = store.db
      .prepare(
        'SELECT status, taken_by, closed_at, answered_at FROM orch_questions WHERE message_id = ?',
      )
      .get(expEsc.questionId) as Record<string, unknown>;
    assert.equal(qExp.status, 'closed');
    assert.equal(qExp.taken_by, null);
    assert.equal(qExp.answered_at, null);
    assert.ok(qExp.closed_at);

    const qStale = store.db
      .prepare(
        'SELECT status, taken_by, closed_at, answered_at FROM orch_questions WHERE message_id = ?',
      )
      .get(staleEsc.questionId) as Record<string, unknown>;
    assert.equal(qStale.status, 'closed');
    assert.equal(qStale.taken_by, null);
    assert.equal(qStale.answered_at, null);
    assert.ok(qStale.closed_at);

    // Neither expired nor stale approvals may trigger onEscalationResolved or forge human messages.
    assert.equal(resumed.length, 0);
    const fakeHumanMsgs = store.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM orch_messages WHERE from_handle = 'human'",
      )
      .get() as {cnt: number};
    assert.equal(fakeHumanMsgs.cnt, 0);
  } finally {
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('P0-2: permission hard red lines block nested auth dirs, Windows drive-relative & trailing-dot paths, sqlite sidecars, and backslash/hook/snapshot commands', () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-esc-p02-'));
  const store = new ForgeStore(join(root, 'state.db'));
  try {
    const cap = 'cap_redline_worker_998877665544';
    seedWorkerContext(store, {
      sessionId: 'sess-p02',
      runId: 'run-p02',
      taskId: 'task-p02',
      dispatchId: 'disp-p02',
      threadId: 'th-p02',
      capability: cap,
      providerSessionId: 'codex-p02',
      workspacePath: root,
    });
    const bridge = new EscalationBridgeService(store.db);

    const blockedScopes = [
      '.codex/config.toml',
      '.claude/settings.json',
      '.pi/agent/auth.json',
      '.harnessless/runtime/config.json',
      '.git/hooks/pre-commit',
      '.ssh/id_ed25519',
      '.npmrc',
      '.env/prod',
      'C:.env',
      '.testpilot-qa.json.',
      'data/app.sqlite-wal',
      'data/app.sqlite-shm',
      'data/app.sqlite-journal',
      'data/app.db-journal',
      'docs/changes/chg-1/verification.md',
    ];
    for (const scope of blockedScopes) {
      assert.throws(
        () =>
          bridge.submitWorkerEscalation({
            runId: 'run-p02',
            dispatchId: 'disp-p02',
            threadId: 'th-p02',
            dispatchCapability: cap,
            kind: 'permission',
            title: `Touch ${scope}`,
            detail: 'Attempt blocked scope',
            requestedScope: [scope],
          }),
        {code: 'POLICY_DENIED'},
        `Expected scope "${scope}" to be rejected`,
      );
    }

    const blockedCommands = [
      'type .codex\\config.toml',
      'cat .env',
      'sqlite3 state.sqlite "SELECT * FROM orch_runs"',
      'git -c core.hooksPath=/tmp/hooks status',
      'npx vitest run -u',
      'node --test --test-update-snapshots tests/a.test.ts',
      'echo "skip" >> docs/changes/chg-1/test.md',
      'Set-Content docs\\changes\\chg-1\\verification.md "ok"',
    ];
    for (const cmd of blockedCommands) {
      assert.throws(
        () =>
          bridge.submitWorkerEscalation({
            runId: 'run-p02',
            dispatchId: 'disp-p02',
            threadId: 'th-p02',
            dispatchCapability: cap,
            kind: 'permission',
            title: 'Run blocked command',
            detail: 'Attempt blocked command',
            requestedCommand: cmd,
          }),
        {code: 'POLICY_DENIED'},
        `Expected command "${cmd}" to be rejected`,
      );
    }

    const rows = store.db
      .prepare('SELECT COUNT(*) AS cnt FROM orch_questions')
      .get() as {cnt: number};
    assert.equal(rows.cnt, 0);
  } finally {
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('P0-3/P0-5/P1-6/P2-11: capability fail-closed, cross-session thread injection blocked, full secret redaction, and pending deduplication', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-esc-p035-'));
  const store = new ForgeStore(join(root, 'state.db'));
  try {
    const capA = 'cap_session_a_1234567890abcdef';
    seedWorkerContext(store, {
      sessionId: 'sess-A',
      runId: 'run-A',
      taskId: 'task-A',
      dispatchId: 'disp-A',
      threadId: 'th-A',
      capability: capA,
      providerSessionId: 'codex-A',
      workspacePath: root,
    });
    const capB = 'cap_session_b_fedcba0987654321';
    seedWorkerContext(store, {
      sessionId: 'sess-B',
      runId: 'run-B',
      taskId: 'task-B',
      dispatchId: 'disp-B',
      threadId: 'th-B',
      capability: capB,
      providerSessionId: 'codex-B',
      workspacePath: root,
    });

    const bridge = new EscalationBridgeService(store.db);

    // P0-3: NULL capability_hash must fail closed.
    store.db
      .prepare('UPDATE orch_dispatches SET capability_hash = NULL WHERE id = ?')
      .run('disp-B');
    assert.throws(
      () =>
        bridge.submitWorkerEscalation({
          runId: 'run-B',
          dispatchId: 'disp-B',
          threadId: 'th-B',
          dispatchCapability: capB,
          kind: 'question',
          title: 'Null hash test',
          detail: 'Should fail closed',
        }),
      {code: 'POLICY_DENIED'},
    );

    // P0-5a: Cross-session threadId injection rejected by EscalationBridgeService.
    assert.throws(
      () =>
        bridge.submitWorkerEscalation({
          runId: 'run-A',
          dispatchId: 'disp-A',
          threadId: 'th-B',
          dispatchCapability: capA,
          kind: 'spec_conflict',
          title: 'Cross-session inject',
          detail: 'Attempt to inject card into session B',
        }),
      {code: 'POLICY_DENIED'},
    );

    // P0-5b: Unbound workerEscalation context rejected at bridge startup.
    await assert.rejects(
      () =>
        startHostToolBridgeServer({
          dataDir: join(root, 'bad-bridge'),
          sessionId: 'sess-A',
          cliId: 'codex',
          tools: [],
          workerEscalation: {
            bridge,
            runId: 'run-A',
            dispatchId: '',
            threadId: 'th-A',
            dispatchCapability: capA,
          },
          onToolCall: async () => ({}),
        }),
      /must bind non-empty/i,
    );

    // P1-6: Mask JSON quoted secrets, env vars, option.id, and recommendedOption.
    const maskedSample = maskEscalationText(
      [
        '{"api_key": "secret_json_value_99887766"}',
        'api_key="secret_shell_value_11223344"',
        'Bearer "jwt_quoted_secret_55667788"',
        'HARNESSLESS_BRIDGE_TOKEN=bridge_secret_aabbccdd',
        'HARNESSLESS_DISPATCH_CAPABILITY=disp_secret_eeff0011',
      ].join('\n'),
      capA,
    );
    assert.equal(
      maskedSample.masked.includes('secret_json_value_99887766'),
      false,
    );
    assert.equal(
      maskedSample.masked.includes('secret_shell_value_11223344'),
      false,
    );
    assert.equal(
      maskedSample.masked.includes('jwt_quoted_secret_55667788'),
      false,
    );
    assert.equal(maskedSample.masked.includes('bridge_secret_aabbccdd'), false);
    assert.equal(maskedSample.masked.includes('disp_secret_eeff0011'), false);

    const first = bridge.submitWorkerEscalation({
      runId: 'run-A',
      dispatchId: 'disp-A',
      threadId: 'th-A',
      dispatchCapability: capA,
      kind: 'spec_conflict',
      title: 'Option secret redaction',
      detail: 'Check option.id and recommendedOption masking',
      options: [
        {
          id: `opt_${capA}`,
          label: 'Use fallback',
          tradeoff: 'Safe',
        },
        {
          id: 'opt_keep',
          label: 'Keep strict',
          tradeoff: 'Strict',
        },
      ],
      recommendedOption: `opt_${capA}`,
    });
    const dRow = store.db
      .prepare(
        'SELECT options_json, recommended_option_id FROM v4_decision_items WHERE id = ?',
      )
      .get(first.linkedDecisionId) as Record<string, unknown>;
    assert.equal(String(dRow.options_json).includes(capA), false);
    assert.equal(String(dRow.recommended_option_id).includes(capA), false);

    // P2-11: Identical pending escalation deduplicates idempotently; conflicting pending escalation throws 409.
    const dup = bridge.submitWorkerEscalation({
      runId: 'run-A',
      dispatchId: 'disp-A',
      threadId: 'th-A',
      dispatchCapability: capA,
      kind: 'spec_conflict',
      title: 'Option secret redaction',
      detail: 'Retry same call',
    });
    assert.equal(dup.questionId, first.questionId);
    assert.equal(dup.linkedCardId, first.linkedCardId);

    assert.throws(
      () =>
        bridge.submitWorkerEscalation({
          runId: 'run-A',
          dispatchId: 'disp-A',
          threadId: 'th-A',
          dispatchCapability: capA,
          kind: 'question',
          title: 'Different pending escalation',
          detail: 'Should be rejected while first is still pending',
        }),
      {code: 'CONFLICT'},
    );
  } finally {
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('P0-4/P1-7/P2-13: decision.item.resolve rejects agent defer cleanly with zero dirty writes, fires callback post-commit, and CommandRegistry enforces args.coordinatorMayAllow guard', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-esc-p047-'));
  const store = new ForgeStore(join(root, 'state.db'));
  try {
    const cap = 'cap_atomicity_worker_abcdef012345';
    seedWorkerContext(store, {
      sessionId: 'sess-p047',
      runId: 'run-p047',
      taskId: 'task-p047',
      dispatchId: 'disp-p047',
      threadId: 'th-p047',
      capability: cap,
      providerSessionId: 'codex-p047',
      workspacePath: root,
    });

    const callbackTxStates: boolean[] = [];
    const hub = createHub(store, () => {
      callbackTxStates.push(store.db.isTransaction);
    });

    const esc = hub.escalations.submitWorkerEscalation({
      runId: 'run-p047',
      dispatchId: 'disp-p047',
      threadId: 'th-p047',
      dispatchCapability: cap,
      kind: 'spec_conflict',
      title: 'Atomicity test conflict',
      detail: 'Human-only decision item',
      options: [
        {id: 'opt_a', label: 'A', tradeoff: 'TA'},
        {id: 'opt_b', label: 'B', tradeoff: 'TB'},
      ],
      recommendedOption: 'opt_a',
    });

    // Agent attempting to defer a human-only escalation must be rejected in precheck with ZERO dirty writes.
    const denied = await hub.registry.dispatch({
      sessionId: 'sess-p047',
      commandId: 'decision.item.resolve',
      actor: {id: 'chief-supervisor', kind: 'agent', role: 'master'},
      args: {
        decisionId: esc.linkedDecisionId!,
        status: 'deferred',
        rationale: 'Agent trying to defer human decision',
      },
    });
    assert.equal(denied.status, 'rejected');

    const dStillOpen = store.db
      .prepare('SELECT status FROM v4_decision_items WHERE id = ?')
      .get(esc.linkedDecisionId) as {status: string};
    assert.equal(dStillOpen.status, 'open');
    const qStillPending = store.db
      .prepare('SELECT status FROM orch_questions WHERE message_id = ?')
      .get(esc.questionId) as {status: string};
    assert.equal(qStillPending.status, 'pending');
    assert.equal(callbackTxStates.length, 0);

    // Human decision succeeds atomically and fires onEscalationResolved strictly AFTER transaction commit.
    const ok = await hub.registry.dispatch({
      sessionId: 'sess-p047',
      commandId: 'decision.item.resolve',
      actor: {id: 'human-lead', kind: 'human'},
      args: {
        decisionId: esc.linkedDecisionId!,
        chosenOptionId: 'opt_a',
        status: 'decided',
        rationale: 'Approved option A.',
      },
    });
    assert.equal(ok.status, 'executed');
    assert.deepEqual(callbackTxStates, [false]);

    // P1-7: Even if risk_tier is R2_MILESTONE_CONFIRM and coordinator approvals are enabled,
    // CommandRegistry must reject coordinator approval when args.coordinatorMayAllow === false.
    hub.registry.setCoordinatorApprovals(true);
    const perm = hub.escalations.submitWorkerEscalation({
      runId: 'run-p047',
      dispatchId: 'disp-p047',
      threadId: 'th-p047',
      dispatchCapability: cap,
      kind: 'permission',
      title: 'Forced R2 tamper test',
      detail: `Split token ${cap.slice(0, 10)}\\\n${cap.slice(10)}`,
      requestedScope: ['src/other.ts'],
    });
    // Simulate a downgraded risk_tier to prove CommandRegistry guards directly on args payload.
    store.db
      .prepare(
        "UPDATE v4_command_approvals SET risk_tier = 'R2_MILESTONE_CONFIRM' WHERE approval_id = ?",
      )
      .run(perm.linkedApprovalId);
    const mapped = hub.registry.getApproval(
      'sess-p047',
      perm.linkedApprovalId!,
    );
    assert.equal(mapped?.coordinatorMayAllow, false);

    await assert.rejects(
      () =>
        hub.registry.resolveApproval(
          {
            sessionId: 'sess-p047',
            approvalId: perm.linkedApprovalId!,
            action: 'approve',
            expectedApprovalRevision: 1,
            note: 'Coordinator attempting approve',
            actor: {id: 'chief-supervisor', kind: 'agent', role: 'master'},
          },
          'th-p047',
        ),
      {code: 'POLICY_DENIED'},
    );
  } finally {
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('P1-8 & P1-9: thread_reply validates ackDeliveryId before resolving, and sanitizer preserves legitimate code/test directives and errors', async () => {
  // P1-9a: Legitimate business/test files & identifiers (src/tasks.ts, test_evidence.py, frozenAt, sqlite, verification.md) are preserved.
  const legitGoal = [
    'Implement task queue in src/tasks.ts and sqlite repository queries in src/db.ts.',
    'Update snapshot.frozenAt handling in src/models/snapshot.ts and add assertions in tests/test_evidence.py.',
    '修改 src/tasks.ts 修复边界条件，并更新 docs/changes/chg-9/tasks.md 复选框为 [x]。',
  ].join('\n');
  const sanitized = sanitizeWorkerTaskBrief(legitGoal, [
    'src/tasks.ts',
    'src/db.ts',
    'src/models/snapshot.ts',
    'tests/test_evidence.py',
  ]);
  assert.match(sanitized.sanitizedGoal, /src\/tasks\.ts/);
  assert.match(sanitized.sanitizedGoal, /src\/db\.ts/);
  assert.match(sanitized.sanitizedGoal, /snapshot\.frozenAt/);
  assert.match(sanitized.sanitizedGoal, /tests\/test_evidence\.py/);
  assert.match(sanitized.sanitizedGoal, /修复边界条件/);
  assert.doesNotMatch(sanitized.sanitizedGoal, /复选框为 \[x\]/);

  // P1-9b: verification.md authorized independently from evidence.md.
  const verifOnly = sanitizeWorkerTaskBrief(
    '更新 docs/changes/chg-9/verification.md 记录检查项；更新 docs/changes/chg-9/evidence.md 写入哈希。',
    ['docs/changes/chg-9/verification.md'],
  );
  assert.match(verifOnly.sanitizedGoal, /verification\.md/);
  assert.doesNotMatch(verifOnly.sanitizedGoal, /写入哈希/);

  // P1-9c: Business test assertions mentioning frozenAt / test_evidence.py are classified as code_or_test_error.
  const bizTestErr = classifyLedgerVsCodeError(
    [
      'FAIL tests/test_evidence.py::test_snapshot_frozen_at',
      "AssertionError: expected snapshot.frozenAt to equal '2026-01-01'",
      'src/models/snapshot.ts:42: TypeError: Cannot read frozenAt',
    ].join('\n'),
    ['src/models/snapshot.ts', 'tests/test_evidence.py'],
  );
  assert.equal(bizTestErr.category, 'code_or_test_error');
  assert.equal(bizTestErr.shouldForwardToWorker, true);
  assert.equal(bizTestErr.matchedLedgerSignals.length, 0);

  // P1-8: thread_reply rejects invalid ackDeliveryId BEFORE resolving escalation or triggering wakeup.
  const root = mkdtempSync(join(tmpdir(), 'hl-esc-p18-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const session = runtime.store.v4.createSession({
      title: 'Thread Reply Guard',
      workspacePath: root,
      mode: 'team',
      executionMode: 'local',
      hubId: 'hub-1',
      repoId: 'repo-1',
    });
    const channels = runtime.master.collab.listChannels(session.id);
    const channelId = channels[0]?.id ?? 'ch-general';
    const postId = 'post-human-p18';
    const now = new Date().toISOString();
    runtime.store.db
      .prepare(
        `INSERT INTO v4_collab_posts
          (id, session_id, channel_id, parent_post_id, author_id, author_name,
           author_kind, author_avatar, author_color, model_label, content,
           attachments_json, mentions_json, reactions_json, thread_status, created_at, updated_at)
         VALUES (?, ?, ?, NULL, 'human', 'User', 'human', 'U', '#333', 'human',
           'Reply test', '[]', '[]', '{}', 'open', ?, ?)`,
      )
      .run(postId, session.id, channelId, now, now);

    const cap = 'cap_reply_guard_1234567890ab';
    seedWorkerContext(runtime.store, {
      sessionId: session.id,
      runId: 'run-p18',
      taskId: 'task-p18',
      dispatchId: 'disp-p18',
      threadId: 'th-p18',
      capability: cap,
      providerSessionId: 'codex-p18',
      workspacePath: root,
    });
    const q = runtime.master.commands.escalations.submitWorkerEscalation({
      runId: 'run-p18',
      dispatchId: 'disp-p18',
      threadId: 'th-p18',
      dispatchCapability: cap,
      kind: 'question',
      title: 'Clarify field format',
      detail: 'Should empty dates serialize as null or empty string?',
    });

    await assert.rejects(
      () =>
        runtime.master.chiefTools.execute(
          'thread_reply',
          {
            messageId: q.questionId,
            replyBody: 'Use null.',
            ackDeliveryId: 'deliv-nonexistent',
          },
          {
            sourceSessionId: session.id,
            sourcePostId: postId,
            channelId,
            language: 'zh-CN',
            readOnly: false,
            authorizedRepoIds: [],
          },
        ),
      /找不到当前问题对应的投递记录/,
    );

    // Question MUST remain pending because ackDeliveryId validation failed before commit.
    const stillPending = runtime.store.db
      .prepare('SELECT status FROM orch_questions WHERE message_id = ?')
      .get(q.questionId) as {status: string};
    assert.equal(stillPending.status, 'pending');
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('Wave A wiring: executeScopedBotEdit forwards hostBridge/extraEnv, real rotated capability_hash bridge authenticates worker_escalate, and MasterAgent wakes on escalation submit/resolve', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-esc-wiring-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {repoDir, repo} = initTempGitRepo(root);
    const worktreesRoot = join(root, 'worktrees');
    mkdirSync(worktreesRoot, {recursive: true});
    const runner = new SandboxProcessRunner();
    const worktrees = new GitWorktreeManager(runner);

    const session = runtime.store.v4.createSession({
      title: 'Wiring E2E Session',
      workspacePath: repoDir,
      mode: 'team',
      executionMode: 'local',
      hubId: 'hub-1',
      repoId: repo.id,
    });

    // Seed dispatch with initial NULL capability_hash to verify runtime rotation + fail-closed SHA-256 auth.
    const initialPlaceholder = 'unused-placeholder';
    seedWorkerContext(runtime.store, {
      sessionId: session.id,
      runId: 'run-wire-1',
      taskId: 'task-wire-1',
      dispatchId: 'disp-wire-1',
      threadId: 'th-wire-1',
      capability: initialPlaceholder,
      providerSessionId: 'codex-wire-session-42',
      workspacePath: repoDir,
    });
    runtime.store.db
      .prepare('UPDATE orch_dispatches SET capability_hash = NULL WHERE id = ?')
      .run('disp-wire-1');

    // Rotate high-entropy capability and persist SHA-256 hash into orch_dispatches.capability_hash.
    const rotatedCap = randomBytes(24).toString('hex');
    const rotatedHash = sha256(rotatedCap);
    runtime.store.db
      .prepare('UPDATE orch_dispatches SET capability_hash = ? WHERE id = ?')
      .run(rotatedHash, 'disp-wire-1');

    // Observe MasterAgent onEscalationSubmitted & onEscalationResolved wakeups.
    const readyRunIds: string[] = [];
    const prevReady = runtime.master.collab.onChiefBatchReady;
    runtime.master.collab.onChiefBatchReady = runId => {
      if (runId) readyRunIds.push(runId);
      prevReady?.(runId);
    };
    const observedHeartbeats: Array<{threadId: string; detail: string}> = [];
    const origObserve = runtime.master.chiefHeartbeat.observe.bind(
      runtime.master.chiefHeartbeat,
    );
    runtime.master.chiefHeartbeat.observe = ev => {
      observedHeartbeats.push({
        threadId: ev.threadId,
        detail: ev.detail ?? '',
      });
      return origObserve(ev);
    };

    const workerBridge = await startHostToolBridgeServer({
      dataDir: runtime.master.dataDir,
      sessionId: session.id,
      cliId: 'codex',
      tools: [],
      workerEscalation: {
        bridge: runtime.master.commands.escalations,
        runId: 'run-wire-1',
        dispatchId: 'disp-wire-1',
        threadId: 'th-wire-1',
        dispatchCapability: rotatedCap,
      },
      onToolCall: async () => ({error: 'unsupported_worker_tool'}),
    });

    let capturedHostBridgeUrl: string | undefined;
    let capturedBridgeEnvUrl: string | undefined;
    let capturedBridgeEnvToken: string | undefined;
    let bridgeCallResult:
      | {
          ok: boolean;
          result?: {
            questionId: string;
            linkedDecisionId: string;
            linkedPacketId: string;
          };
        }
      | undefined;

    try {
      const wiringGateway: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
        invokeAgentModel: async req => {
          capturedHostBridgeUrl = req.hostBridge?.daemonUrl;
          capturedBridgeEnvUrl = req.extraEnv?.HARNESSLESS_BRIDGE_URL;
          capturedBridgeEnvToken = req.extraEnv?.HARNESSLESS_BRIDGE_TOKEN;
          const res = await fetch(`${req.hostBridge!.daemonUrl}/tool-call`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Harnessless-Bridge-Token': req.hostBridge!.token!,
            },
            body: JSON.stringify({
              tool: 'worker_escalate',
              args: {
                kind: 'spec_conflict',
                title: 'Frozen schema disagrees with fixture',
                detail: 'Archive fixture uses YYYY-MM instead of YYYY-MM-DD.',
                options: [
                  {
                    id: 'opt_partial',
                    label: 'Allow YYYY-MM',
                    tradeoff: 'Matches fixture',
                  },
                  {
                    id: 'opt_strict',
                    label: 'Require YYYY-MM-DD',
                    tradeoff: 'Drops partial rows',
                  },
                ],
                recommendedOption: 'opt_partial',
              },
            }),
          });
          bridgeCallResult = (await res.json()) as typeof bridgeCallResult;
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            attestedModel: 'gpt-6-luna',
            providerSessionId: 'codex-wire-session-42',
            text: 'Suspended via worker_escalate.',
          };
        },
      };

      const editResult = await executeScopedBotEdit({
        gateway: wiringGateway,
        worktrees,
        runner,
        worktreesRoot,
        repo,
        currentRepository: () => repo,
        agentId: 'core-builder',
        threadId: 'th-wire-1',
        goal: 'Update value in app.mjs to 2.',
        paths: ['app.mjs'],
        context: 'Wiring verification context',
        isEn: true,
        allowCli: true,
        hostBridge: workerBridge.config,
        extraEnv: workerBridge.env,
        checkPendingEscalation: () =>
          runtime.master.commands.escalations.findPendingEscalationForDispatch(
            'disp-wire-1',
          ),
        record: () => {},
      });

      assert.equal(capturedHostBridgeUrl, workerBridge.url);
      assert.equal(capturedBridgeEnvUrl, workerBridge.url);
      assert.equal(capturedBridgeEnvToken, workerBridge.token);
      assert.equal(bridgeCallResult?.ok, true);
      assert.equal(editResult.status, 'suspended_escalation');
      assert.equal(editResult.kind, 'spec_conflict');
      assert.equal(editResult.questionId, bridgeCallResult?.result?.questionId);
      assert.equal(editResult.providerSessionId, 'codex-wire-session-42');

      // Submission woke coordinator via onEscalationSubmitted -> onChiefBatchReady.
      assert.ok(readyRunIds.includes('run-wire-1'));

      // Three tables populated atomically.
      const decisionId = bridgeCallResult!.result!.linkedDecisionId;
      const packetId = bridgeCallResult!.result!.linkedPacketId;
      const qBefore = runtime.store.db
        .prepare('SELECT status FROM orch_questions WHERE message_id = ?')
        .get(editResult.questionId) as {status: string};
      const pBefore = runtime.store.db
        .prepare('SELECT status FROM foundation_decision_packets WHERE id = ?')
        .get(packetId) as {status: string};
      const dBefore = runtime.store.db
        .prepare('SELECT status FROM v4_decision_items WHERE id = ?')
        .get(decisionId) as {status: string};
      assert.equal(qBefore.status, 'pending');
      assert.equal(pBefore.status, 'open');
      assert.equal(dBefore.status, 'open');

      // Human resolves decision card -> MasterAgent onEscalationResolved observes heartbeat + wakes coordinator.
      const readyCountBeforeResolve = readyRunIds.length;
      const resolved = await runtime.master.commands.registry.dispatch({
        sessionId: session.id,
        commandId: 'decision.item.resolve',
        actor: {id: 'human-lead', kind: 'human'},
        args: {
          decisionId,
          chosenOptionId: 'opt_partial',
          status: 'decided',
          rationale: 'Allow YYYY-MM fallback.',
        },
      });
      assert.equal(resolved.status, 'executed');
      assert.ok(readyRunIds.length > readyCountBeforeResolve);
      assert.ok(
        observedHeartbeats.some(
          h =>
            h.threadId === 'th-wire-1' &&
            h.detail === `escalation_resolved:${editResult.questionId}`,
        ),
      );

      // Permission escalation remains resolvable while thread is in awaiting_human status.
      runtime.store.db
        .prepare(
          "UPDATE chief_threads SET status = 'awaiting_human' WHERE id = ?",
        )
        .run('th-wire-1');
      const permEsc =
        runtime.master.commands.escalations.submitWorkerEscalation({
          runId: 'run-wire-1',
          dispatchId: 'disp-wire-1',
          threadId: 'th-wire-1',
          dispatchCapability: rotatedCap,
          kind: 'permission',
          title: 'Read sibling helper',
          detail: 'Need src/helper.ts read permission.',
          requestedScope: ['src/helper.ts'],
        });
      const permApproved =
        await runtime.master.commands.registry.resolveApproval({
          sessionId: session.id,
          approvalId: permEsc.linkedApprovalId!,
          action: 'approve',
          note: 'Approved while awaiting_human.',
          actor: {id: 'human-lead', kind: 'human'},
        });
      assert.equal(permApproved.approval.status, 'approved');
      assert.ok(
        observedHeartbeats.some(
          h =>
            h.threadId === 'th-wire-1' &&
            h.detail === `escalation_resolved:${permEsc.questionId}`,
        ),
      );
    } finally {
      await workerBridge.close();
    }
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
