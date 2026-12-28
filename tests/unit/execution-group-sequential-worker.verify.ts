import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {
  createChiefThreadHandlers,
  getChiefThread,
  matchExecutionGroupHandoff,
  runExecutionGroupSequential,
  syncTasksMarkdownCheckbox,
  type ChiefThreadToolContext,
  type ExecutionGroupCardSpec,
} from '../../src/main/bots/chief-thread-tools.ts';
import {executeScopedBotEdit} from '../../src/main/bots/scoped-bot-edit.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {existingChange} from './existing-change.ts';
import {parseCompactDispatchReceipt} from '../../src/main/orchestration/compact-receipt-projector.ts';
import {DispatchOutboxFencing} from '../../src/main/orchestration/dispatch-outbox-fencing.ts';
import {
  ExecutionGroupStateMachine,
  isIndependentReviewOrVerificationTask,
  planCohesiveExecutionGroups,
  shouldRolloverExecutionGroupSession,
  validateExecutionGroupAdmission,
} from '../../src/main/orchestration/execution-group-planner.ts';
import {parseTasksMarkdown} from '../../src/main/orchestration/spec-task-graph.ts';
import type {
  ModelGatewayEngine,
  ModelInvocationResult,
} from '../../src/main/providers/model-gateway.ts';

function gitSync(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Verifier', '-c', 'user.email=test@localhost', ...args],
    {cwd, encoding: 'utf8', windowsHide: true},
  ).trim();
}

function writeTextFile(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), {recursive: true});
  writeFileSync(filePath, content, 'utf8');
}

interface SequentialRepoFixture {
  readonly tempDir: string;
  readonly repoDir: string;
  readonly tasksMdPath: string;
  readonly baselineHead: string;
  readonly runtime: ForgeRuntime;
  readonly ctx: ChiefThreadToolContext;
  readonly repoId: string;
  readonly sessionId: string;
  readonly cleanup: () => Promise<void>;
}

async function createSequentialGroupFixture(
  prefix: string,
  tasksMarkdown: string,
): Promise<SequentialRepoFixture> {
  const tempDir = mkdtempSync(join(tmpdir(), prefix));
  const repoDir = join(tempDir, 'repo');
  mkdirSync(repoDir, {recursive: true});
  gitSync(repoDir, 'init', '-q', '-b', 'main');

  writeTextFile(
    join(repoDir, 'src', 'pipeline.mjs'),
    [
      'export function tokenize(input) {',
      "  return String(input ?? '').trim().split(/\\s+/).filter(Boolean);",
      '}',
      '',
    ].join('\n'),
  );
  writeTextFile(
    join(repoDir, 'tests', 'step-113.test.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import {test} from 'node:test';",
      "import {tokenize} from '../src/pipeline.mjs';",
      "test('baseline tokenize', () => {",
      "  assert.deepEqual(tokenize('a b'), ['a', 'b']);",
      '});',
      '',
    ].join('\n'),
  );
  writeTextFile(
    join(repoDir, 'package.json'),
    JSON.stringify({name: 'eg-fixture', type: 'module'}, null, 2) + '\n',
  );
  const tasksMdPath = join(repoDir, 'docs', 'changes', 'chg-eg', 'tasks.md');
  writeTextFile(tasksMdPath, tasksMarkdown);

  gitSync(repoDir, 'add', '.');
  gitSync(repoDir, 'commit', '-qm', 'baseline');
  const baselineHead = gitSync(repoDir, 'rev-parse', 'HEAD');

  const runtime = new ForgeRuntime({
    dataDir: join(tempDir, 'data'),
    seedDemoOnEmpty: false,
  });
  await runtime.start();
  const detail = await runtime.master.onboardFolder({folderPath: repoDir});
  const channelId = runtime.master.collab.getPrimaryChannelId(
    detail.session.id,
  );
  const userPost = await runtime.master.collab.postToChannel(
    detail.session.id,
    {
      content: 'Run ExecutionGroup sequential verification.',
      channelId,
      allowCli: false,
    },
  );
  const ctx: ChiefThreadToolContext = {
    master: runtime.master,
    store: runtime.store,
    runner: runtime.runner,
    worktrees: runtime.worktrees,
    dataDir: runtime.dataDir,
    invocationSource: {
      sourceSessionId: detail.session.id,
      sourcePostId: userPost.post.id,
      channelId: userPost.post.channelId,
      language: 'zh-CN',
      readOnly: false,
      authorizedRepoIds: [detail.session.repoId],
    },
  };

  return {
    tempDir,
    repoDir,
    tasksMdPath,
    baselineHead,
    runtime,
    ctx,
    repoId: detail.session.repoId,
    sessionId: detail.session.id,
    cleanup: async () => {
      await runtime.stop().catch(() => undefined);
      await rm(tempDir, {recursive: true, force: true}).catch(() => undefined);
    },
  };
}

function buildThreeCardTasksMarkdown(groupId: string): string {
  return [
    '<!-- stage: S1 | name: Pipeline Core | gate: unit -->',
    `- [ ] **1.1.3** 实现解析器核心 <!-- id: 1.1.3 | owner: core-builder | group: ${groupId} | cp: CP-1.1.3 | scope: src/pipeline.mjs,tests/step-113.test.mjs | verify: node --test tests/step-113.test.mjs -->`,
    `- [ ] **1.1.4** 实现状态转换逻辑 <!-- id: 1.1.4 | deps: 1.1.3 | owner: core-builder | group: ${groupId} | cp: CP-1.1.4 | scope: src/pipeline.mjs,tests/step-114.test.mjs | verify: node --test tests/step-114.test.mjs -->`,
    `- [ ] **1.1.5** 补齐边界校验 <!-- id: 1.1.5 | deps: 1.1.4 | owner: core-builder | group: ${groupId} | cp: CP-1.1.5 | scope: src/pipeline.mjs,tests/step-115.test.mjs | verify: node --test tests/step-115.test.mjs -->`,
    '- [ ] **1.2.1** 独立验收回归 <!-- id: 1.2.1 | deps: 1.1.5 | owner: qa-visual-verifier | cp: CP-1.2.1 | scope: tests/step-115.test.mjs | verify: node --test tests/step-115.test.mjs -->',
    '',
  ].join('\n');
}

function applyCard113Files(worktreePath: string): void {
  writeTextFile(
    join(worktreePath, 'src', 'pipeline.mjs'),
    [
      'export function tokenize(input) {',
      "  return String(input ?? '').trim().split(/\\s+/).filter(Boolean);",
      '}',
      'export function parseRecord(raw) {',
      '  const parts = tokenize(raw);',
      "  return {kind: parts[0] ?? 'empty', args: parts.slice(1)};",
      '}',
      '',
    ].join('\n'),
  );
  writeTextFile(
    join(worktreePath, 'tests', 'step-113.test.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import {test} from 'node:test';",
      "import {parseRecord} from '../src/pipeline.mjs';",
      "test('1.1.3 parseRecord splits kind and args', () => {",
      "  assert.deepEqual(parseRecord('SET alpha 42'), {kind: 'SET', args: ['alpha', '42']});",
      '});',
      '',
    ].join('\n'),
  );
}

function applyCard114Files(worktreePath: string): void {
  writeTextFile(
    join(worktreePath, 'src', 'pipeline.mjs'),
    [
      'export function tokenize(input) {',
      "  return String(input ?? '').trim().split(/\\s+/).filter(Boolean);",
      '}',
      'export function parseRecord(raw) {',
      '  const parts = tokenize(raw);',
      "  return {kind: parts[0] ?? 'empty', args: parts.slice(1)};",
      '}',
      'export function transitionState(state, raw) {',
      '  const rec = parseRecord(raw);',
      "  if (rec.kind === 'SET' && rec.args.length >= 2) {",
      '    return {...state, [rec.args[0]]: rec.args[1]};',
      '  }',
      '  return {...state};',
      '}',
      '',
    ].join('\n'),
  );
  writeTextFile(
    join(worktreePath, 'tests', 'step-114.test.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import {test} from 'node:test';",
      "import {transitionState} from '../src/pipeline.mjs';",
      "test('1.1.4 transitionState applies SET mutations', () => {",
      "  assert.deepEqual(transitionState({}, 'SET mode fast'), {mode: 'fast'});",
      '});',
      '',
    ].join('\n'),
  );
}

function applyCard115Files(worktreePath: string): void {
  writeTextFile(
    join(worktreePath, 'src', 'pipeline.mjs'),
    [
      'export function tokenize(input) {',
      "  return String(input ?? '').trim().split(/\\s+/).filter(Boolean);",
      '}',
      'export function parseRecord(raw) {',
      '  const parts = tokenize(raw);',
      "  return {kind: parts[0] ?? 'empty', args: parts.slice(1)};",
      '}',
      'export function transitionState(state, raw) {',
      '  const rec = parseRecord(raw);',
      "  if (rec.kind === 'SET' && rec.args.length >= 2) {",
      '    return {...state, [rec.args[0]]: rec.args[1]};',
      '  }',
      '  return {...state};',
      '}',
      'export function validateBoundary(state) {',
      '  if (!state || typeof state !== "object") return false;',
      '  return Object.keys(state).length <= 16;',
      '}',
      '',
    ].join('\n'),
  );
  writeTextFile(
    join(worktreePath, 'tests', 'step-115.test.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import {test} from 'node:test';",
      "import {transitionState, validateBoundary} from '../src/pipeline.mjs';",
      "test('1.1.5 validateBoundary checks limits on transitioned state', () => {",
      "  const s = transitionState({}, 'SET mode strict');",
      '  assert.equal(validateBoundary(s), true);',
      '  assert.equal(validateBoundary(null), false);',
      '});',
      '',
    ].join('\n'),
  );
}

test('ExecutionGroup happy path (1.1.3 -> 1.1.4 -> 1.1.5): reuses worktree & providerSessionId, seals 3 independent dispatches/checkpoints, checks all 3 tasks.md rows', async () => {
  const fixture = await createSequentialGroupFixture(
    'hl-eg-happy-',
    buildThreeCardTasksMarkdown('EG-1.1'),
  );
  try {
    // 1. Verify parseTasksMarkdown reads meta.group accurately.
    const parsedInitial = parseTasksMarkdown(
      readFileSync(fixture.tasksMdPath, 'utf8'),
      'chg-eg',
    );
    assert.equal(parsedInitial.errors.length, 0);
    assert.equal(parsedInitial.tasks.length, 4);
    assert.equal(parsedInitial.tasks[0]!.executionGroupId, 'EG-1.1');
    assert.equal(parsedInitial.tasks[1]!.executionGroupId, 'EG-1.1');
    assert.equal(parsedInitial.tasks[2]!.executionGroupId, 'EG-1.1');
    assert.equal(parsedInitial.tasks[3]!.executionGroupId, undefined);

    const planned = planCohesiveExecutionGroups(parsedInitial.tasks);
    assert.equal(planned.errors.length, 0);
    const eg11 = planned.groups.find(g => g.id === 'EG-1.1');
    assert.ok(eg11);
    assert.deepEqual(eg11.taskIds, ['1.1.3', '1.1.4', '1.1.5']);
    assert.equal(eg11.ownerBotId, 'core-builder');

    const observedCalls: Array<{
      readonly cwd: string;
      readonly resumeSessionId?: string;
      readonly prompt: string;
    }> = [];
    let callIdx = 0;

    const gatewayOverride: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
      invokeAgentModel: async gwInput => {
        const cwd = gwInput.cwd!;
        observedCalls.push({
          cwd,
          resumeSessionId: gwInput.resumeSessionId,
          prompt: gwInput.userPrompt,
        });
        callIdx += 1;
        if (callIdx === 1) {
          applyCard113Files(cwd);
        } else if (callIdx === 2) {
          applyCard114Files(cwd);
        } else if (callIdx === 3) {
          applyCard115Files(cwd);
        } else {
          throw new Error(`Unexpected extra gateway call #${callIdx}`);
        }
        const reply: ModelInvocationResult & {readonly contextRatio: number} = {
          mode: 'live-cli',
          providerName: 'codex',
          modelLabel: 'codex · gpt-6-luna',
          providerSessionId: 'codex-eg-sess-01',
          text: `Completed card step ${callIdx}`,
          contextRatio: 0.15 * callIdx,
        };
        return reply;
      },
    };

    const result = await runExecutionGroupSequential(fixture.ctx, {
      repoId: fixture.repoId,
      sessionId: fixture.sessionId,
      botId: 'core-builder',
      executionGroupId: 'EG-1.1',
      tasksMdPath: fixture.tasksMdPath,
      gatewayOverride,
    });

    assert.equal(result.status, 'completed');
    assert.equal(result.executionGroupId, 'EG-1.1');
    assert.equal(result.cards.length, 3);
    assert.equal(result.sessionRollovers.length, 0);
    assert.notEqual(result.worktreePath, fixture.repoDir);

    // Same worktreePath & same providerSessionId reused in-place on Cards 2 and 3.
    assert.equal(observedCalls.length, 3);
    assert.equal(observedCalls[0]!.cwd, result.worktreePath);
    assert.equal(observedCalls[1]!.cwd, result.worktreePath);
    assert.equal(observedCalls[2]!.cwd, result.worktreePath);
    assert.equal(observedCalls[0]!.resumeSessionId, undefined);
    assert.equal(observedCalls[1]!.resumeSessionId, 'codex-eg-sess-01');
    assert.equal(observedCalls[2]!.resumeSessionId, 'codex-eg-sess-01');
    assert.match(
      observedCalls[1]!.prompt,
      /Continuing ExecutionGroup EG-1\.1 card 2\/3/,
    );
    assert.match(
      observedCalls[2]!.prompt,
      /Continuing ExecutionGroup EG-1\.1 card 3\/3/,
    );

    // 3 independent orch_dispatches with execution_group_id, group_seq, follow_up_of_dispatch_id, and compact receipts.
    const dispatches =
      fixture.runtime.orchestration.listDispatchesByExecutionGroup('EG-1.1');
    assert.equal(dispatches.length, 3);
    assert.equal(dispatches[0]!.groupSeq, 1);
    assert.equal(dispatches[0]!.followUpOfDispatchId, null);
    assert.equal(dispatches[0]!.status, 'completed');
    assert.equal(dispatches[1]!.groupSeq, 2);
    assert.equal(dispatches[1]!.followUpOfDispatchId, dispatches[0]!.id);
    assert.equal(dispatches[1]!.status, 'completed');
    assert.equal(dispatches[2]!.groupSeq, 3);
    assert.equal(dispatches[2]!.followUpOfDispatchId, dispatches[1]!.id);
    assert.equal(dispatches[2]!.status, 'completed');

    for (let i = 0; i < 3; i += 1) {
      const row = fixture.runtime.store.db
        .prepare('SELECT compact_receipt_json FROM orch_dispatches WHERE id=?')
        .get(dispatches[i]!.id) as {compact_receipt_json: string};
      const receipt = parseCompactDispatchReceipt(row.compact_receipt_json);
      assert.ok(receipt);
      assert.equal(receipt.executionGroupId, 'EG-1.1');
      assert.equal(receipt.outcome, 'succeeded');
      assert.equal(receipt.checkpointId, `CP-1.1.${3 + i}`);
      assert.equal(
        receipt.nextAction,
        i < 2 ? 'advance_group_next_card' : 'promote_downstream',
      );
    }

    // 3 independent orch_dispatch_outbox records sharing worktree_path and lineage.
    const outboxRows = fixture.runtime.store.db
      .prepare(
        'SELECT * FROM orch_dispatch_outbox WHERE execution_group_id=? ORDER BY group_seq ASC',
      )
      .all('EG-1.1') as Array<Record<string, unknown>>;
    assert.equal(outboxRows.length, 3);
    assert.equal(outboxRows[0]!.follow_up_of_dispatch_id, null);
    assert.equal(outboxRows[1]!.follow_up_of_dispatch_id, dispatches[0]!.id);
    assert.equal(outboxRows[2]!.follow_up_of_dispatch_id, dispatches[1]!.id);
    for (const row of outboxRows) {
      assert.equal(row.settled_outcome, 'succeeded');
      assert.equal(row.worktree_path, result.worktreePath);
    }

    // 3 independent Git checkpoint commits on top of baseline + 3 distinct checkpoint events.
    const commitCount = Number(
      gitSync(
        result.worktreePath,
        'rev-list',
        '--count',
        `${fixture.baselineHead}..HEAD`,
      ),
    );
    assert.equal(commitCount, 3);
    const commits = new Set(result.cards.map(c => c.commitSha));
    assert.equal(commits.size, 3);
    assert.deepEqual(
      result.cards.map(c => c.checkpointId),
      ['CP-1.1.3', 'CP-1.1.4', 'CP-1.1.5'],
    );
    const checkpointRows = fixture.runtime.store.db
      .prepare(
        "SELECT data_json FROM chief_thread_events WHERE thread_id=? AND kind='checkpoint'",
      )
      .all(result.threadId) as Array<{data_json: string}>;
    const checkpointNodeIds = checkpointRows.map(
      r => (JSON.parse(r.data_json) as {nodeId: string}).nodeId,
    );
    assert.ok(checkpointNodeIds.includes('CP-1.1.3'));
    assert.ok(checkpointNodeIds.includes('CP-1.1.4'));
    assert.ok(checkpointNodeIds.includes('CP-1.1.5'));

    // orch_execution_groups & chief_threads persistence verification.
    const groupRec = fixture.runtime.orchestration.getExecutionGroup('EG-1.1')!;
    assert.equal(groupRec.status, 'completed');
    assert.equal(groupRec.currentIndex, 3);
    assert.equal(groupRec.worktreePath, result.worktreePath);
    assert.equal(groupRec.cardStates.length, 3);
    assert.ok(groupRec.cardStates.every(c => c.status === 'completed'));

    const thread = getChiefThread(fixture.runtime.store, result.threadId)!;
    assert.equal(thread.executionGroupId, 'EG-1.1');
    assert.equal(thread.boundTaskIds.length, 3);
    const threadRow = fixture.runtime.store.db
      .prepare(
        'SELECT provider_session_id, orca_task_id, dispatch_id FROM chief_threads WHERE id=?',
      )
      .get(result.threadId) as {
      provider_session_id: string;
      orca_task_id: string;
      dispatch_id: string;
    };
    assert.equal(threadRow.provider_session_id, 'codex-eg-sess-01');
    assert.equal(threadRow.dispatch_id, dispatches[2]!.id);
    assert.equal(threadRow.orca_task_id, result.cards[2]!.orchTaskId);

    // Real tasks.md has all 3 group lines checked [x], while independent QA card 1.2.1 stays [ ].
    const parsedAfter = parseTasksMarkdown(
      readFileSync(fixture.tasksMdPath, 'utf8'),
      'chg-eg',
    );
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.3')?.checked, true);
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.4')?.checked, true);
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.5')?.checked, true);
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.2.1')?.checked, false);
  } finally {
    await fixture.cleanup();
  }
});

test('ExecutionGroup contextRatio >= 0.55 (0.62) seals baseline and smoothly rolls over to fresh native session in same worktree', async () => {
  const fixture = await createSequentialGroupFixture(
    'hl-eg-rollover-',
    buildThreeCardTasksMarkdown('EG-1.2'),
  );
  try {
    const calls: Array<{
      readonly cardSeq: number;
      readonly cwd: string;
      readonly resumeSessionId?: string;
    }> = [];
    let step = 0;

    const gatewayOverride: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
      invokeAgentModel: async gwInput => {
        step += 1;
        const cwd = gwInput.cwd!;
        calls.push({
          cardSeq: step,
          cwd,
          resumeSessionId: gwInput.resumeSessionId,
        });
        if (step === 1) {
          applyCard113Files(cwd);
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            providerSessionId: 'codex-sess-v1',
            text: 'card 1 done',
          };
        }
        if (step === 2) {
          applyCard114Files(cwd);
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            providerSessionId: 'codex-sess-v1',
            text: 'card 2 done',
          };
        }
        // Step 3 must see Card 1 & Card 2 artifacts already on disk in the same worktree.
        assert.ok(existsSync(join(cwd, 'tests', 'step-114.test.mjs')));
        applyCard115Files(cwd);
        return {
          mode: 'live-cli',
          providerName: 'codex',
          modelLabel: 'codex · gpt-6-luna',
          providerSessionId: 'codex-sess-v2',
          text: 'card 3 done on rolled-over session',
        };
      },
    };

    const ratios = [0.22, 0.62, 0.19];
    const result = await runExecutionGroupSequential(fixture.ctx, {
      repoId: fixture.repoId,
      sessionId: fixture.sessionId,
      botId: 'core-builder',
      executionGroupId: 'EG-1.2',
      tasksMdPath: fixture.tasksMdPath,
      gatewayOverride,
      contextRatioProvider: ({cardIndex}) => ratios[cardIndex] ?? 0.1,
    });

    assert.equal(result.status, 'completed');
    assert.equal(calls.length, 3);
    // Same worktree across all 3 cards (zero cold worktree rebuild).
    assert.equal(calls[0]!.cwd, result.worktreePath);
    assert.equal(calls[1]!.cwd, result.worktreePath);
    assert.equal(calls[2]!.cwd, result.worktreePath);
    // Card 2 resumed v1; Card 3 started fresh (resumeSessionId undefined) -> v2!
    assert.equal(calls[0]!.resumeSessionId, undefined);
    assert.equal(calls[1]!.resumeSessionId, 'codex-sess-v1');
    assert.equal(calls[2]!.resumeSessionId, undefined);

    assert.equal(result.sessionRollovers.length, 1);
    const rollover = result.sessionRollovers[0]!;
    assert.equal(rollover.afterTaskId, '1.1.4');
    assert.equal(rollover.afterGroupSeq, 2);
    assert.equal(rollover.contextRatio, 0.62);
    assert.equal(rollover.previousProviderSessionId, 'codex-sess-v1');
    assert.equal(rollover.baselineCommitSha, result.cards[1]!.commitSha);

    const savedProviderSession = fixture.runtime.store.db
      .prepare('SELECT provider_session_id FROM chief_threads WHERE id=?')
      .get(result.threadId) as {provider_session_id: string};
    assert.equal(savedProviderSession.provider_session_id, 'codex-sess-v2');

    const parsedAfter = parseTasksMarkdown(
      readFileSync(fixture.tasksMdPath, 'utf8'),
      'chg-eg',
    );
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.3')?.checked, true);
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.4')?.checked, true);
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.5')?.checked, true);
    assert.equal(shouldRolloverExecutionGroupSession(0.54), false);
    assert.equal(shouldRolloverExecutionGroupSession(0.55), true);
    assert.equal(shouldRolloverExecutionGroupSession(0.62), true);
  } finally {
    await fixture.cleanup();
  }
});

test('ExecutionGroup card 1.1.4 verification failure resets worktree strictly to CP-1.1.3, preserves 1.1.3 completed/[x], and never dispatches 1.1.5', async () => {
  const fixture = await createSequentialGroupFixture(
    'hl-eg-rollback-',
    buildThreeCardTasksMarkdown('EG-1.3'),
  );
  try {
    const invokedPrompts: string[] = [];
    const gatewayOverride: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
      invokeAgentModel: async gwInput => {
        const cwd = gwInput.cwd!;
        invokedPrompts.push(gwInput.userPrompt);
        if (invokedPrompts.length === 1) {
          applyCard113Files(cwd);
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            providerSessionId: 'codex-eg-fail-01',
            text: '1.1.3 implemented',
          };
        }
        // Card 1.1.4 initial attempt & 1 in-place repair both produce failing test.
        writeTextFile(
          join(cwd, 'src', 'pipeline.mjs'),
          [
            'export function tokenize(input) {',
            "  return String(input ?? '').trim().split(/\\s+/).filter(Boolean);",
            '}',
            'export function parseRecord(raw) {',
            '  const parts = tokenize(raw);',
            "  return {kind: parts[0] ?? 'empty', args: parts.slice(1)};",
            '}',
            'export function transitionState() {',
            '  return {broken: true};',
            '}',
            '',
          ].join('\n'),
        );
        writeTextFile(
          join(cwd, 'tests', 'step-114.test.mjs'),
          [
            "import assert from 'node:assert/strict';",
            "import {test} from 'node:test';",
            "import {transitionState} from '../src/pipeline.mjs';",
            "test('1.1.4 expects mode=fast', () => {",
            "  assert.deepEqual(transitionState({}, 'SET mode fast'), {mode: 'fast'});",
            '});',
            '',
          ].join('\n'),
        );
        return {
          mode: 'live-cli',
          providerName: 'codex',
          modelLabel: 'codex · gpt-6-luna',
          providerSessionId: 'codex-eg-fail-01',
          text: '1.1.4 broken attempt',
        };
      },
    };

    const result = await runExecutionGroupSequential(fixture.ctx, {
      repoId: fixture.repoId,
      sessionId: fixture.sessionId,
      botId: 'core-builder',
      executionGroupId: 'EG-1.3',
      tasksMdPath: fixture.tasksMdPath,
      allowInPlaceRepair: true,
      gatewayOverride,
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.cards.length, 2);
    assert.equal(result.cards[0]!.taskId, '1.1.3');
    assert.equal(result.cards[0]!.status, 'completed');
    assert.equal(result.cards[1]!.taskId, '1.1.4');
    assert.equal(result.cards[1]!.status, 'failed');
    assert.deepEqual(result.skippedTaskIds, ['1.1.5']);
    assert.equal(result.rollbackCheckpointId, 'CP-1.1.3');
    assert.equal(result.rollbackCommitSha, result.cards[0]!.commitSha);

    // Worktree HEAD is reset exactly to CP-1.1.3 commit, working tree is clean, Card 2 artifacts are purged.
    const worktreeHead = gitSync(result.worktreePath, 'rev-parse', 'HEAD');
    assert.equal(worktreeHead, result.cards[0]!.commitSha);
    assert.equal(gitSync(result.worktreePath, 'status', '--porcelain'), '');
    assert.equal(
      existsSync(join(result.worktreePath, 'tests', 'step-114.test.mjs')),
      false,
    );
    assert.match(
      readFileSync(join(result.worktreePath, 'src', 'pipeline.mjs'), 'utf8'),
      /export function parseRecord/,
    );
    assert.doesNotMatch(
      readFileSync(join(result.worktreePath, 'src', 'pipeline.mjs'), 'utf8'),
      /broken: true/,
    );

    // 1.1.5 was NEVER dispatched or invoked!
    const dispatches =
      fixture.runtime.orchestration.listDispatchesByExecutionGroup('EG-1.3');
    assert.equal(dispatches.length, 2);
    assert.equal(dispatches[0]!.status, 'completed');
    assert.equal(dispatches[1]!.status, 'failed');
    assert.equal(
      invokedPrompts.some(p => p.includes('1.1.5')),
      false,
    );

    const orchTasks = fixture.runtime.orchestration.listTasks(result.runId);
    const t113 = orchTasks.find(t => t.title.includes('[1.1.3]'))!;
    const t114 = orchTasks.find(t => t.title.includes('[1.1.4]'))!;
    const t115 = orchTasks.find(t => t.title.includes('[1.1.5]'))!;
    assert.equal(t113.status, 'completed');
    assert.equal(t114.status, 'failed');
    assert.equal(t115.status, 'pending');
    assert.equal(
      fixture.runtime.orchestration.getLatestDispatchForTask(t115.id),
      null,
    );

    // tasks.md keeps 1.1.3 checked [x], 1.1.4 and 1.1.5 unchecked [ ].
    const parsedAfter = parseTasksMarkdown(
      readFileSync(fixture.tasksMdPath, 'utf8'),
      'chg-eg',
    );
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.3')?.checked, true);
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.4')?.checked, false);
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.5')?.checked, false);

    // ExecutionGroup record marks 1.1.3 completed, 1.1.4 failed, 1.1.5 skipped.
    const groupRec = fixture.runtime.orchestration.getExecutionGroup('EG-1.3')!;
    assert.equal(groupRec.status, 'failed');
    assert.equal(groupRec.cardStates[0]!.status, 'completed');
    assert.equal(groupRec.cardStates[1]!.status, 'failed');
    assert.equal(groupRec.cardStates[2]!.status, 'skipped');
  } finally {
    await fixture.cleanup();
  }
});

test('ExecutionGroup suspended_escalation preserves prior passing card checkpoint without rollback and stops subsequent cards', async () => {
  const fixture = await createSequentialGroupFixture(
    'hl-eg-suspend-',
    buildThreeCardTasksMarkdown('EG-1.4'),
  );
  try {
    let callCount = 0;
    const gatewayOverride: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
      invokeAgentModel: async gwInput => {
        callCount += 1;
        const cwd = gwInput.cwd!;
        if (callCount === 1) {
          applyCard113Files(cwd);
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            providerSessionId: 'codex-eg-susp-01',
            text: '1.1.3 completed cleanly',
          };
        }
        // Card 2 invokes the real host bridge worker_escalate endpoint to trigger spec_conflict suspension.
        const bridgeUrl = gwInput.hostBridge?.daemonUrl;
        const bridgeToken = gwInput.hostBridge?.token;
        assert.ok(bridgeUrl && bridgeToken, 'Host bridge config must be wired');
        const response = await fetch(`${bridgeUrl}/tool-call`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Harnessless-Bridge-Token': bridgeToken,
          },
          body: JSON.stringify({
            tool: 'worker_escalate',
            args: {
              kind: 'spec_conflict',
              title: '1.1.4 state transition rule conflicts with REQ-STATE-02',
              detail: 'Source input uses DELETE op not listed in spec.',
              conflictingReqIds: ['REQ-STATE-02'],
            },
          }),
        });
        assert.equal(response.status, 200);
        const bridgePayload = (await response.json()) as {
          readonly ok: boolean;
          readonly result?: {readonly questionId?: string};
        };
        assert.equal(bridgePayload.ok, true);
        assert.ok(bridgePayload.result?.questionId);
        return {
          mode: 'live-cli',
          providerName: 'codex',
          modelLabel: 'codex · gpt-6-luna',
          providerSessionId: 'codex-eg-susp-01',
          text: 'Escalated spec conflict via worker_escalate.',
        };
      },
    };

    const result = await runExecutionGroupSequential(fixture.ctx, {
      repoId: fixture.repoId,
      sessionId: fixture.sessionId,
      botId: 'core-builder',
      executionGroupId: 'EG-1.4',
      tasksMdPath: fixture.tasksMdPath,
      gatewayOverride,
    });

    assert.equal(result.status, 'suspended');
    assert.equal(result.cards.length, 2);
    assert.equal(result.cards[0]!.status, 'completed');
    assert.equal(result.cards[1]!.status, 'suspended');
    assert.ok(result.suspendedEscalation);
    assert.equal(result.suspendedEscalation.taskId, '1.1.4');
    assert.equal(result.suspendedEscalation.kind, 'spec_conflict');

    // Prior passing card 1.1.3 stays committed at HEAD and checked [x], 1.1.5 has 0 dispatches.
    assert.equal(
      gitSync(result.worktreePath, 'rev-parse', 'HEAD'),
      result.cards[0]!.commitSha,
    );
    const parsedAfter = parseTasksMarkdown(
      readFileSync(fixture.tasksMdPath, 'utf8'),
      'chg-eg',
    );
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.3')?.checked, true);
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.4')?.checked, false);
    assert.equal(parsedAfter.tasks.find(t => t.id === '1.1.5')?.checked, false);

    const groupRec = fixture.runtime.orchestration.getExecutionGroup('EG-1.4')!;
    assert.equal(groupRec.status, 'suspended');
    assert.equal(groupRec.currentIndex, 1);
    assert.equal(
      fixture.runtime.orchestration.listDispatchesByExecutionGroup('EG-1.4')
        .length,
      2,
    );
    const thread = getChiefThread(fixture.runtime.store, result.threadId)!;
    assert.equal(thread.status, 'awaiting_human');

    // P0-2: Suspended dispatch's outbox row is cancelled/destroyed so stale sweep never turns it unverifiable.
    const fencing = new DispatchOutboxFencing(fixture.runtime.store.db);
    const suspOutbox = fencing.getOrThrow(result.cards[1]!.dispatchId);
    assert.equal(suspOutbox.outboxState, 'cancelled');
    assert.equal(suspOutbox.processState, 'destroyed');
    assert.deepEqual(
      fencing.sweepStaleLiveness(1_000, Date.now() + 600_000),
      [],
    );

    // P0-2: Attempting to resume BEFORE resolving the escalation fails closed.
    await assert.rejects(
      () =>
        runExecutionGroupSequential(fixture.ctx, {
          repoId: fixture.repoId,
          sessionId: fixture.sessionId,
          botId: 'core-builder',
          executionGroupId: 'EG-1.4',
          tasksMdPath: fixture.tasksMdPath,
          gatewayOverride,
        }),
      /尚未决议/,
    );

    // Resolve the escalation cleanly, then resume EG-1.4: Card 1 MUST NOT re-run, Cards 2 & 3 complete!
    fixture.runtime.master.commands.escalations.resolveEscalation({
      questionId: result.suspendedEscalation.questionId,
      chosenOption: 'use_set_only',
      answerText: 'Only support SET operation per spec; skip DELETE.',
      resolvedBy: 'human',
    });

    const resumedCalls: Array<{
      readonly cwd: string;
      readonly resumeSessionId?: string;
    }> = [];
    let resumeStep = 0;
    const resumeGateway: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
      invokeAgentModel: async gwInput => {
        resumeStep += 1;
        resumedCalls.push({
          cwd: gwInput.cwd!,
          resumeSessionId: gwInput.resumeSessionId,
        });
        if (resumeStep === 1) {
          applyCard114Files(gwInput.cwd!);
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            providerSessionId: 'codex-eg-susp-01',
            text: '1.1.4 resumed and completed',
          };
        }
        if (resumeStep === 2) {
          applyCard115Files(gwInput.cwd!);
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            providerSessionId: 'codex-eg-susp-01',
            text: '1.1.5 completed after resume',
          };
        }
        throw new Error(`Unexpected extra resume call #${resumeStep}`);
      },
    };

    const orchTaskCountBeforeResume = fixture.runtime.orchestration.listTasks(
      result.runId,
    ).length;
    assert.equal(orchTaskCountBeforeResume, 3);

    const resumed = await runExecutionGroupSequential(fixture.ctx, {
      repoId: fixture.repoId,
      sessionId: fixture.sessionId,
      botId: 'core-builder',
      executionGroupId: 'EG-1.4',
      tasksMdPath: fixture.tasksMdPath,
      gatewayOverride: resumeGateway,
    });

    assert.equal(resumed.status, 'completed');
    assert.equal(resumed.threadId, result.threadId);
    assert.equal(resumed.worktreePath, result.worktreePath);
    // Card 1.1.3 was NOT re-run; only 1.1.4 and 1.1.5 executed!
    assert.equal(resumedCalls.length, 2);
    assert.equal(resumedCalls[0]!.cwd, result.worktreePath);
    assert.equal(resumedCalls[0]!.resumeSessionId, 'codex-eg-susp-01');
    assert.equal(resumedCalls[1]!.cwd, result.worktreePath);
    assert.equal(resumedCalls[1]!.resumeSessionId, 'codex-eg-susp-01');
    assert.deepEqual(
      resumed.cards.map(c => c.taskId),
      ['1.1.4', '1.1.5'],
    );
    // Zero orphan orch_tasks created on resume.
    assert.equal(
      fixture.runtime.orchestration.listTasks(result.runId).length,
      3,
    );
    const completedGroup =
      fixture.runtime.orchestration.getExecutionGroup('EG-1.4')!;
    assert.equal(completedGroup.status, 'completed');
    assert.equal(completedGroup.currentIndex, 3);
    assert.ok(completedGroup.cardStates.every(c => c.status === 'completed'));
    // All 3 tasks checked in tasks.md.
    const parsedResumed = parseTasksMarkdown(
      readFileSync(fixture.tasksMdPath, 'utf8'),
      'chg-eg',
    );
    assert.equal(
      parsedResumed.tasks.find(t => t.id === '1.1.3')?.checked,
      true,
    );
    assert.equal(
      parsedResumed.tasks.find(t => t.id === '1.1.4')?.checked,
      true,
    );
    assert.equal(
      parsedResumed.tasks.find(t => t.id === '1.1.5')?.checked,
      true,
    );
  } finally {
    await fixture.cleanup();
  }
});

test('Planner safety boundaries, DispatchOutboxFencing fail-closed custody transfer, and single-card degenerate compatibility', async () => {
  // 1. Planner hard red lines: cross-owner split, QA/review exclusion, quotient DAG cycle split, auto-grouping, state machine.
  const mixedMd = [
    '<!-- stage: S1 | name: Core -->',
    '- [ ] **1.1** Builder card A <!-- id: 1.1 | owner: core-builder | group: EG-MIX | scope: src/a.ts -->',
    '- [ ] **1.2** Other owner card B <!-- id: 1.2 | deps: 1.1 | owner: frontend-builder | group: EG-MIX | scope: src/a.ts -->',
    '- [ ] **1.3** QA verification card <!-- id: 1.3 | deps: 1.1 | owner: qa-visual-verifier | group: EG-MIX | scope: tests/a.test.ts -->',
    '- [ ] **1.4** Blind review card <!-- id: 1.4 | deps: 1.1 | owner: core-builder | group: EG-MIX | scope: docs/review.md -->',
    '- [ ] **2.1** Cycle start <!-- id: 2.1 | owner: core-builder | group: EG-CYC | scope: src/c.ts -->',
    '- [ ] **2.2** External bridge <!-- id: 2.2 | deps: 2.1 | owner: architect-lead | scope: src/bridge.ts -->',
    '- [ ] **2.3** Cycle end <!-- id: 2.3 | deps: 2.2 | owner: core-builder | group: EG-CYC | scope: src/c.ts -->',
    '- [ ] **3.1** Auto billing 1 <!-- id: 3.1 | owner: core-builder | scope: src/billing/ledger.ts -->',
    '- [ ] **3.2** Auto billing 2 <!-- id: 3.2 | deps: 3.1 | owner: core-builder | scope: src/billing/invoice.ts -->',
    '- [ ] **3.3** Auto unrelated ui <!-- id: 3.3 | deps: 3.2 | owner: core-builder | scope: src/ui/panel.tsx -->',
  ].join('\n');

  const parsed = parseTasksMarkdown(mixedMd);
  assert.equal(parsed.errors.length, 0);
  const plan = planCohesiveExecutionGroups(parsed.tasks, {autoGroup: true});
  assert.equal(plan.errors.length, 0);

  // Cross-owner (1.1 vs 1.2) MUST NOT share a group.
  assert.notEqual(plan.taskToGroupId.get('1.1'), plan.taskToGroupId.get('1.2'));
  // QA card (1.3) and blind-review card (1.4) MUST NOT merge into 1.1's group.
  assert.notEqual(plan.taskToGroupId.get('1.1'), plan.taskToGroupId.get('1.3'));
  assert.notEqual(plan.taskToGroupId.get('1.1'), plan.taskToGroupId.get('1.4'));
  assert.equal(
    isIndependentReviewOrVerificationTask({
      id: '1.3',
      title: 'QA check',
      owner: 'qa-visual-verifier',
    }),
    true,
  );
  assert.equal(
    isIndependentReviewOrVerificationTask({
      id: '1.4',
      title: '独立验收盲审',
      owner: 'core-builder',
    }),
    true,
  );
  // Quotient cycle (2.1 -> 2.2 -> 2.3) MUST split 2.1 and 2.3 into separate groups.
  assert.notEqual(plan.taskToGroupId.get('2.1'), plan.taskToGroupId.get('2.3'));
  assert.ok(plan.diagnostics.some(d => d.code === 'cross_owner_split'));
  assert.ok(
    plan.diagnostics.some(d => d.code === 'excluded_independent_verification'),
  );
  assert.ok(plan.diagnostics.some(d => d.code === 'dag_cycle_split'));

  // Conservative auto-grouping chains 3.1 -> 3.2 in src/billing/, isolates 3.3 in src/ui/.
  assert.equal(plan.taskToGroupId.get('3.1'), plan.taskToGroupId.get('3.2'));
  assert.notEqual(plan.taskToGroupId.get('3.2'), plan.taskToGroupId.get('3.3'));

  // validateExecutionGroupAdmission rejects cross-owner, QA mix, and unfinished external dep bypass.
  const crossOwnerAdm = validateExecutionGroupAdmission([
    {id: 'A', title: 'A', owner: 'core-builder', deps: []},
    {id: 'B', title: 'B', owner: 'other-bot', deps: ['A']},
  ]);
  assert.equal(crossOwnerAdm.ok, false);

  const qaMixAdm = validateExecutionGroupAdmission([
    {id: 'A', title: 'A', owner: 'core-builder', deps: []},
    {id: 'B', title: '独立验收任务', owner: 'core-builder', deps: ['A']},
  ]);
  assert.equal(qaMixAdm.ok, false);

  const externalDepBypass = validateExecutionGroupAdmission(
    [
      {id: 'A', title: 'A', owner: 'core-builder', deps: []},
      {
        id: 'B',
        title: 'B',
        owner: 'core-builder',
        deps: ['A', 'EXT-UNFINISHED'],
      },
    ],
    {expectedOwnerBotId: 'core-builder', completedTaskIds: new Set()},
  );
  assert.equal(externalDepBypass.ok, false);

  // State machine sequential invariant check.
  const sm = new ExecutionGroupStateMachine({
    id: 'EG-SM',
    runId: 'run-sm',
    ownerBotId: 'core-builder',
    taskIds: ['T1', 'T2'],
    baselineCommitSha: '0'.repeat(40),
  });
  sm.startCard('T1', 'dsp-1');
  assert.throws(() => sm.startCard('T2', 'dsp-2'));
  sm.completeCard('T1', {
    dispatchId: 'dsp-1',
    checkpointId: 'CP-1',
    commitSha: '1'.repeat(40),
  });
  assert.equal(sm.previousDispatchId(), 'dsp-1');
  assert.equal(sm.rollbackTargetCommitSha(), '1'.repeat(40));

  // 2. DispatchOutboxFencing fail-closed custody transfer & outside conflict locking.
  const db = new DatabaseSync(':memory:');
  try {
    const outbox = new DispatchOutboxFencing(db);
    const d1 = outbox.enqueueDispatch({
      runId: 'run-1',
      taskId: 'T-1.1.3',
      fileScope: ['src/parser.ts'],
      specVersion: '1.0.0',
      worktreePath: '/wt/eg-f1',
      executionGroupId: 'EG-F1',
      groupSeq: 1,
    });
    outbox.markRunning(d1.dispatchId);

    // Predecessor still running (not terminally succeeded) -> follow-up MUST fail.
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          runId: 'run-1',
          taskId: 'T-1.1.4',
          fileScope: ['src/parser.ts'],
          specVersion: '1.0.0',
          executionGroupId: 'EG-F1',
          groupSeq: 2,
          followUpOfDispatchId: d1.dispatchId,
        }),
      /尚未终态成功/,
    );

    // Settle d1 succeeded while worker stays resident (processState='alive').
    outbox.settleDispatch(d1.dispatchId, d1.dispatchEpoch, 'succeeded');

    // Outside writer without valid followUpOfDispatchId MUST be blocked by resident group lock.
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          runId: 'run-1',
          taskId: 'T-OUTSIDE',
          fileScope: ['src/parser.ts'],
          specVersion: '1.0.0',
        }),
      /文件域冲突/,
    );

    // Forged non-existent followUpOfDispatchId -> blocked.
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          runId: 'run-1',
          taskId: 'T-1.1.4',
          fileScope: ['src/parser.ts'],
          specVersion: '1.0.0',
          executionGroupId: 'EG-F1',
          groupSeq: 2,
          followUpOfDispatchId: 'DSP-forged-999',
        }),
      /伪造或不存在/,
    );

    // Cross-group forged followUpOfDispatchId -> blocked.
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          runId: 'run-1',
          taskId: 'T-1.1.4',
          fileScope: ['src/parser.ts'],
          specVersion: '1.0.0',
          executionGroupId: 'EG-OTHER',
          groupSeq: 2,
          followUpOfDispatchId: d1.dispatchId,
        }),
      /跨执行组/,
    );

    // Cross-run forged followUpOfDispatchId -> blocked.
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          runId: 'run-2',
          taskId: 'T-1.1.4',
          fileScope: ['src/parser.ts'],
          specVersion: '1.0.0',
          executionGroupId: 'EG-F1',
          groupSeq: 2,
          followUpOfDispatchId: d1.dispatchId,
        }),
      /跨 Run/,
    );

    // Valid follow-up custody transfer succeeds and inherits worktreePath!
    const d2 = outbox.enqueueDispatch({
      runId: 'run-1',
      taskId: 'T-1.1.4',
      fileScope: ['src/parser.ts'],
      specVersion: '1.0.0',
      executionGroupId: 'EG-F1',
      groupSeq: 2,
      followUpOfDispatchId: d1.dispatchId,
    });
    assert.equal(d2.followUpOfDispatchId, d1.dispatchId);
    assert.equal(d2.executionGroupId, 'EG-F1');
    assert.equal(d2.groupSeq, 2);
    assert.equal(d2.worktreePath, '/wt/eg-f1');
    outbox.markRunning(d2.dispatchId);
    outbox.settleDispatch(d2.dispatchId, d2.dispatchEpoch, 'succeeded');

    // External active writer holding src/shared.ts STILL blocks d3 even with valid followUpOfDispatchId!
    const ext = outbox.enqueueDispatch({
      runId: 'run-1',
      taskId: 'T-EXT-SHARED',
      fileScope: ['src/shared.ts'],
      specVersion: '1.0.0',
    });
    outbox.markRunning(ext.dispatchId);
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          runId: 'run-1',
          taskId: 'T-1.1.5',
          fileScope: ['src/parser.ts', 'src/shared.ts'],
          specVersion: '1.0.0',
          executionGroupId: 'EG-F1',
          groupSeq: 3,
          followUpOfDispatchId: d2.dispatchId,
        }),
      /文件域冲突/,
    );

    // Failed predecessor cannot transfer custody.
    const dFail = outbox.enqueueDispatch({
      runId: 'run-1',
      taskId: 'T-FAIL-1',
      fileScope: ['src/fail.ts'],
      specVersion: '1.0.0',
      executionGroupId: 'EG-FAIL',
      groupSeq: 1,
    });
    outbox.markRunning(dFail.dispatchId);
    outbox.settleDispatch(dFail.dispatchId, dFail.dispatchEpoch, 'failed');
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          runId: 'run-1',
          taskId: 'T-FAIL-2',
          fileScope: ['src/fail.ts'],
          specVersion: '1.0.0',
          executionGroupId: 'EG-FAIL',
          groupSeq: 2,
          followUpOfDispatchId: dFail.dispatchId,
        }),
      /尚未终态成功/,
    );
  } finally {
    db.close();
  }

  // 3. Single-card degenerate compatibility check (no group tag -> length-1 group).
  const singleMd = [
    '<!-- stage: S1 | name: Single -->',
    '- [ ] **1.9.1** 独立单卡实现 <!-- id: 1.9.1 | owner: core-builder | cp: CP-1.9.1 | scope: src/pipeline.mjs,tests/step-113.test.mjs | verify: node --test tests/step-113.test.mjs -->',
    '',
  ].join('\n');
  const singleFixture = await createSequentialGroupFixture(
    'hl-eg-single-',
    singleMd,
  );
  try {
    const singleCard: ExecutionGroupCardSpec = {
      taskId: '1.9.1',
      taskCode: '1.9.1',
      title: '独立单卡实现',
      goal: 'Implement single card 1.9.1',
      owner: 'core-builder',
      fileScope: ['src/pipeline.mjs', 'tests/step-113.test.mjs'],
      verifyCommand: 'node --test tests/step-113.test.mjs',
      checkpointId: 'CP-1.9.1',
    };
    const res = await runExecutionGroupSequential(singleFixture.ctx, {
      repoId: singleFixture.repoId,
      sessionId: singleFixture.sessionId,
      botId: 'core-builder',
      cards: [singleCard],
      tasksMdPath: singleFixture.tasksMdPath,
      gatewayOverride: {
        invokeAgentModel: async gwInput => {
          applyCard113Files(gwInput.cwd!);
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            providerSessionId: 'codex-single-01',
            text: 'single card done',
          };
        },
      },
    });
    assert.equal(res.status, 'completed');
    assert.equal(res.executionGroupId, 'SG-1.9.1');
    assert.equal(res.cards.length, 1);
    assert.equal(res.cards[0]!.groupSeq, 1);
    assert.equal(res.cards[0]!.followUpOfDispatchId, null);
    assert.equal(
      parseTasksMarkdown(readFileSync(singleFixture.tasksMdPath, 'utf8'))
        .tasks[0]!.checked,
      true,
    );
  } finally {
    await singleFixture.cleanup();
  }
});

test('P0-1/P1-6/P1-9: resident lock cleanup on daemon restart & mid-group exception, plus DispatchOutboxFencing fail-closed bypass closures', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const outbox = new DispatchOutboxFencing(db);
    // P1-6: Reject followUpOfDispatchId when runId is missing/null (even if pred also has null runId).
    const noRunPred = outbox.enqueueDispatch({
      taskId: 'T-NORUN-1',
      fileScope: ['src/norun.ts'],
      specVersion: '1.0.0',
      executionGroupId: 'EG-NORUN',
      groupSeq: 1,
    });
    outbox.markRunning(noRunPred.dispatchId);
    outbox.settleDispatch(
      noRunPred.dispatchId,
      noRunPred.dispatchEpoch,
      'succeeded',
    );
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          taskId: 'T-NORUN-2',
          fileScope: ['src/norun.ts'],
          specVersion: '1.0.0',
          executionGroupId: 'EG-NORUN',
          groupSeq: 2,
          followUpOfDispatchId: noRunPred.dispatchId,
        }),
      /run_id/,
    );

    // P0-1: Resident lock blocks outside writer BEFORE restart, and recoverOnDaemonRestart() releases it!
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          runId: 'run-ext',
          taskId: 'T-EXT-BEFORE-RESTART',
          fileScope: ['src/norun.ts'],
          specVersion: '1.0.0',
        }),
      /文件域冲突/,
    );
    const recovery = outbox.recoverOnDaemonRestart();
    assert.ok(recovery.releasedResidentGroupIds.includes(noRunPred.dispatchId));
    const afterRestart = outbox.enqueueDispatch({
      runId: 'run-ext',
      taskId: 'T-EXT-AFTER-RESTART',
      fileScope: ['src/norun.ts'],
      specVersion: '1.0.0',
    });
    assert.equal(afterRestart.outboxState, 'queued');
    outbox.settleDispatch(
      afterRestart.dispatchId,
      afterRestart.dispatchEpoch,
      'succeeded',
    );
    outbox.markProcessDestroyed(afterRestart.dispatchId, true);

    // P1-6: Reject groupSeq=null and same-taskId replay of already-consumed followUpOfDispatchId.
    const g1 = outbox.enqueueDispatch({
      runId: 'run-seq',
      taskId: 'T-SEQ-1',
      fileScope: ['src/seq.ts'],
      specVersion: '1.0.0',
      executionGroupId: 'EG-SEQ',
      groupSeq: 1,
      worktreePath: '/wt/seq',
    });
    outbox.markRunning(g1.dispatchId);
    outbox.settleDispatch(g1.dispatchId, g1.dispatchEpoch, 'succeeded');

    assert.throws(
      () =>
        outbox.enqueueDispatch({
          runId: 'run-seq',
          taskId: 'T-SEQ-2',
          fileScope: ['src/seq.ts'],
          specVersion: '1.0.0',
          executionGroupId: 'EG-SEQ',
          groupSeq: null,
          followUpOfDispatchId: g1.dispatchId,
        }),
      /groupSeq/,
    );

    const g2 = outbox.enqueueDispatch({
      runId: 'run-seq',
      taskId: 'T-SEQ-2',
      fileScope: ['src/seq.ts'],
      specVersion: '1.0.0',
      executionGroupId: 'EG-SEQ',
      groupSeq: 2,
      followUpOfDispatchId: g1.dispatchId,
    });
    outbox.markRunning(g2.dispatchId);
    outbox.settleDispatch(g2.dispatchId, g2.dispatchEpoch, 'failed');
    outbox.markProcessDestroyed(g2.dispatchId, true);

    // Same taskId T-SEQ-2 MUST NOT replay already-consumed predecessor g1.
    assert.throws(
      () =>
        outbox.enqueueDispatch({
          runId: 'run-seq',
          taskId: 'T-SEQ-2',
          fileScope: ['src/seq.ts'],
          specVersion: '1.0.0',
          executionGroupId: 'EG-SEQ',
          groupSeq: 2,
          followUpOfDispatchId: g1.dispatchId,
          retryOfDispatchId: g2.dispatchId,
        }),
      /已被后续派发.*续接|UNIQUE/,
    );

    // releaseExecutionGroupLock cleanly releases resident locks on demand.
    const relPred = outbox.enqueueDispatch({
      runId: 'run-rel',
      taskId: 'T-REL-1',
      fileScope: ['src/rel.ts'],
      specVersion: '1.0.0',
      executionGroupId: 'EG-REL',
      groupSeq: 1,
    });
    outbox.markRunning(relPred.dispatchId);
    outbox.settleDispatch(
      relPred.dispatchId,
      relPred.dispatchEpoch,
      'succeeded',
    );
    assert.equal(outbox.releaseExecutionGroupLock('EG-REL'), 1);
    const unlocked = outbox.enqueueDispatch({
      runId: 'run-rel',
      taskId: 'T-REL-EXT',
      fileScope: ['src/rel.ts'],
      specVersion: '1.0.0',
    });
    assert.equal(unlocked.outboxState, 'queued');
  } finally {
    db.close();
  }

  // P0-1 & P1-9: Mid-group unexpected exception rolls back worktree, settles outbox, and releases resident lock!
  const fixture = await createSequentialGroupFixture(
    'hl-eg-crash-',
    buildThreeCardTasksMarkdown('EG-CRASH'),
  );
  try {
    let call = 0;
    const crashingGateway: Pick<ModelGatewayEngine, 'invokeAgentModel'> = {
      invokeAgentModel: async gwInput => {
        call += 1;
        if (call === 1) {
          applyCard113Files(gwInput.cwd!);
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            providerSessionId: 'codex-crash-1',
            text: 'card 1 done',
          };
        }
        throw new Error('simulated_unhandled_transport_crash');
      },
    };
    const outbox = new DispatchOutboxFencing(fixture.runtime.store.db);
    await assert.rejects(
      () =>
        runExecutionGroupSequential(fixture.ctx, {
          repoId: fixture.repoId,
          sessionId: fixture.sessionId,
          botId: 'core-builder',
          executionGroupId: 'EG-CRASH',
          tasksMdPath: fixture.tasksMdPath,
          outboxFencing: outbox,
          gatewayOverride: crashingGateway,
        }),
      /simulated_unhandled_transport_crash/,
    );

    // Zero resident or active write locks left behind: external task on src/pipeline.mjs succeeds!
    const extAfterCrash = outbox.enqueueDispatch({
      runId: 'run-after-crash',
      taskId: 'T-EXT-RECOVERY',
      fileScope: ['src/pipeline.mjs'],
      specVersion: '1.0.0',
    });
    assert.equal(extAfterCrash.outboxState, 'queued');
    const groupRec =
      fixture.runtime.orchestration.getExecutionGroup('EG-CRASH')!;
    assert.equal(groupRec.status, 'failed');
  } finally {
    await fixture.cleanup();
  }
});

test('P0-3/P0-4/P0-5/P1-8/P1-11: frozen workflow integrity via thread_spawn + real main repo with linked existingWorktree + STALE_BASELINE check', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'hl-eg-frozen-'));
  const repoDir = join(tempDir, 'repo');
  mkdirSync(repoDir, {recursive: true});
  gitSync(repoDir, 'init', '-q', '-b', 'main');

  writeTextFile(
    join(repoDir, 'src', 'pipeline.mjs'),
    [
      'export function tokenize(input) {',
      "  return String(input ?? '').trim().split(/\\s+/).filter(Boolean);",
      '}',
      '',
    ].join('\n'),
  );
  writeTextFile(
    join(repoDir, 'tests', 'step-113.test.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import {test} from 'node:test';",
      "import {tokenize} from '../src/pipeline.mjs';",
      "test('baseline tokenize', () => {",
      "  assert.deepEqual(tokenize('a b'), ['a', 'b']);",
      '});',
      '',
    ].join('\n'),
  );
  writeTextFile(
    join(repoDir, 'package.json'),
    JSON.stringify({name: 'eg-frozen-fixture', type: 'module'}, null, 2) + '\n',
  );

  const changeId = 'chg-frozen-eg';
  existingChange(repoDir, changeId, ['Build pipeline parser and transitions']);
  const changeDir = join(repoDir, 'docs', 'changes', changeId);
  const frozenTasksPath = join(changeDir, 'tasks.md');
  writeTextFile(
    frozenTasksPath,
    [
      '---',
      `id: ${changeId}-tasks`,
      'project: fixture',
      'type: tasks',
      'version: 1.0.0',
      'owner: architect-lead',
      'status: frozen',
      'depends_on:',
      '  - spec@1.0.0',
      'updated_at: 2026-04-12',
      '---',
      '',
      '<!-- stage: S1 | name: Pipeline Core | gate: unit -->',
      '- [ ] **1.1.3** 实现解析器核心 <!-- id: 1.1.3 | owner: core-builder | group: EG-FRZ | req: REQ-01 | cp: CP-1.1.3 | scope: src/pipeline.mjs,tests/step-113.test.mjs | verify: node --test tests/step-113.test.mjs -->',
      '- [ ] **1.1.4** 实现状态转换逻辑 <!-- id: 1.1.4 | deps: 1.1.3 | owner: core-builder | group: EG-FRZ | req: REQ-01 | cp: CP-1.1.4 | scope: src/pipeline.mjs,tests/step-114.test.mjs | verify: node --test tests/step-114.test.mjs -->',
      '- [ ] **1.1.5** 补齐边界校验 <!-- id: 1.1.5 | deps: 1.1.4 | owner: core-builder | group: EG-FRZ | req: REQ-01 | cp: CP-1.1.5 | scope: src/pipeline.mjs,tests/step-115.test.mjs | verify: node --test tests/step-115.test.mjs -->',
      '- [ ] **1.2.1** 独立验收回归 <!-- id: 1.2.1 | deps: 1.1.5 | owner: qa-visual-verifier | req: REQ-01 | cp: CP-1.2.1 | scope: tests/step-115.test.mjs | verify: node --test tests/step-115.test.mjs -->',
      '',
    ].join('\n'),
  );

  gitSync(repoDir, 'add', '.');
  gitSync(repoDir, 'commit', '-qm', 'frozen baseline');
  const mainBaselineHead = gitSync(repoDir, 'rev-parse', 'HEAD');

  const runtime = new ForgeRuntime({
    dataDir: join(tempDir, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const detail = await runtime.master.onboardFolder({folderPath: repoDir});
    const channelId = runtime.master.collab.getPrimaryChannelId(
      detail.session.id,
    );
    const userPost = await runtime.master.collab.postToChannel(
      detail.session.id,
      {
        content: 'Dispatch frozen ExecutionGroup via thread_spawn.',
        channelId,
        allowCli: false,
      },
    );
    const ctx: ChiefThreadToolContext = {
      master: runtime.master,
      store: runtime.store,
      runner: runtime.runner,
      worktrees: runtime.worktrees,
      dataDir: runtime.dataDir,
      invocationSource: {
        sourceSessionId: detail.session.id,
        sourcePostId: userPost.post.id,
        channelId: userPost.post.channelId,
        language: 'zh-CN',
        readOnly: false,
        authorizedRepoIds: [detail.session.repoId],
      },
    };

    const wf = await runtime.master.specWorkflows.startWorkflow({
      workspacePath: repoDir,
      changeId,
      rawRequest: 'Build pipeline parser and transitions',
    });
    const frozenAt = new Date().toISOString();
    const relFiles = [
      `docs/changes/${changeId}/proposal.md`,
      `docs/changes/${changeId}/prd.md`,
      `docs/changes/${changeId}/design.md`,
      `docs/changes/${changeId}/spec.md`,
      `docs/changes/${changeId}/tasks.md`,
      `docs/changes/${changeId}/test.md`,
    ];
    const manifestFiles = relFiles.map(relPath => {
      const content = readFileSync(join(repoDir, relPath), 'utf8');
      return {
        relPath,
        sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
        bytes: Buffer.byteLength(content, 'utf8'),
      };
    });

    const createdTasks: Array<{code: string; taskId: string}> = [];
    for (const code of ['1.1.3', '1.1.4', '1.1.5', '1.2.1']) {
      const t = runtime.store.suite.createTask({
        sessionId: detail.session.id,
        title: `[${code}] Task ${code}`,
        description: `Frozen task ${code}`,
        status: 'open',
        priority: 'medium',
        assigneeName: code === '1.2.1' ? 'qa-visual-verifier' : 'core-builder',
        assigneeVendor: 'codex',
        linkedEntityType: 'change_spec',
        linkedEntityId: changeId,
        linkedEntityLabel: changeId,
        repoLabel: 'repo',
        context: {
          repoPath: repoDir,
          proposedPaths: ['src/pipeline.mjs', 'tests/step-113.test.mjs'],
          authorizedPaths: ['src/pipeline.mjs', 'tests/step-113.test.mjs'],
          verifyCommand: 'node --test tests/step-113.test.mjs',
        },
      });
      createdTasks.push({code, taskId: t.id});
    }

    runtime.master.specWorkflows.store.save({
      ...wf,
      status: 'frozen',
      humanConfirmed: true,
      freezeManifest: {
        frozenAt,
        changeDir: `docs/changes/${changeId}`,
        reviewRound: 1,
        consistencySummary: 'Verified',
        files: manifestFiles,
      },
      integrity: {
        ok: true,
        status: 'intact',
        checkedAt: frozenAt,
        missingFiles: [],
        modifiedFiles: [],
        consistencyOk: true,
        summary: 'Verified',
      },
      handedOffTaskIds: createdTasks.map(t => t.taskId),
      taskBindings: createdTasks.map(t => ({
        code: t.code,
        taskId: t.taskId,
        frozenAt,
      })),
    });

    assert.equal(
      runtime.master.specWorkflows.verifyFreezeIntegrity(wf.id).ok,
      true,
    );

    // P1-8: matchExecutionGroupHandoff uses real tasks.md titles/deps and rejects unfinished external dep!
    assert.throws(
      () =>
        matchExecutionGroupHandoff(ctx, {
          workspacePath: repoDir,
          sessionId: detail.session.id,
          botId: 'core-builder',
          taskIds: ['1.1.4', '1.1.5'],
        }),
      /unfinished external dependency/,
    );

    // P0-5 + P0-3 + P0-4: Dispatch via production thread_spawn with executionGroupId.
    let step = 0;
    const actions = createChiefThreadHandlers(ctx);
    const spawned = (await actions.thread_spawn({
      repoId: detail.session.repoId,
      sessionId: detail.session.id,
      botId: 'core-builder',
      threadKind: 'engineering',
      title: 'Frozen EG-FRZ sequential run',
      goal: 'Implement 1.1.3 -> 1.1.4 -> 1.1.5',
      executionGroupId: 'EG-FRZ',
      autoStart: true,
      gatewayOverride: {
        invokeAgentModel: async gwInput => {
          step += 1;
          if (step === 1) applyCard113Files(gwInput.cwd!);
          else if (step === 2) applyCard114Files(gwInput.cwd!);
          else applyCard115Files(gwInput.cwd!);
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            providerSessionId: 'codex-frozen-sess-01',
            text: `frozen step ${step} ok`,
          };
        },
      },
    })) as {
      readonly id: string;
      readonly executionGroup?: {
        readonly status: string;
        readonly worktreePath: string;
        readonly cards: readonly {readonly commitSha: string | null}[];
      };
    };

    assert.ok(spawned.executionGroup);
    assert.equal(spawned.executionGroup.status, 'completed');
    assert.equal(spawned.executionGroup.cards.length, 3);
    // P0-4: Main repo HEAD is untouched while linked worktree advanced 3 commits!
    assert.equal(gitSync(repoDir, 'rev-parse', 'HEAD'), mainBaselineHead);
    assert.equal(
      Number(
        gitSync(
          spawned.executionGroup.worktreePath,
          'rev-list',
          '--count',
          `${mainBaselineHead}..HEAD`,
        ),
      ),
      3,
    );
    // P0-3: Frozen workflow integrity remains ok === true AND all 3 tasks are checked [x]!
    assert.equal(
      runtime.master.specWorkflows.verifyFreezeIntegrity(wf.id).ok,
      true,
    );
    const parsedFrozenAfter = parseTasksMarkdown(
      readFileSync(frozenTasksPath, 'utf8'),
      changeId,
    );
    assert.equal(
      parsedFrozenAfter.tasks.find(t => t.id === '1.1.3')?.checked,
      true,
    );
    assert.equal(
      parsedFrozenAfter.tasks.find(t => t.id === '1.1.4')?.checked,
      true,
    );
    assert.equal(
      parsedFrozenAfter.tasks.find(t => t.id === '1.1.5')?.checked,
      true,
    );

    // P0-3 Fail-closed drift check: tampering with frozen tasks.md MUST fail closed (never raw fallback overwrite)!
    const tamperedBefore =
      readFileSync(frozenTasksPath, 'utf8') + '\n<!-- tampered -->\n';
    writeFileSync(frozenTasksPath, tamperedBefore, 'utf8');
    await assert.rejects(
      () =>
        runExecutionGroupSequential(ctx, {
          repoId: detail.session.repoId,
          sessionId: detail.session.id,
          botId: 'core-builder',
          executionGroupId: 'EG-DRIFT-TEST',
          tasksMdPath: frozenTasksPath,
          cards: [
            {
              taskId: '1.2.1',
              taskCode: '1.2.1',
              title: 'Check drift guard',
              goal: 'Check drift guard',
              owner: 'core-builder',
              fileScope: ['src/pipeline.mjs', 'tests/step-113.test.mjs'],
              verifyCommand: 'node --test tests/step-113.test.mjs',
              checkpointId: 'CP-DRIFT',
            },
          ],
          gatewayOverride: {
            invokeAgentModel: async gwInput => {
              applyCard113Files(gwInput.cwd!);
              return {
                mode: 'live-cli',
                providerName: 'codex',
                modelLabel: 'codex · gpt-6-luna',
                providerSessionId: 'codex-drift-01',
                text: 'drift edit done',
              };
            },
          },
        }),
      /drifted|changed/i,
    );
    assert.equal(
      parseTasksMarkdown(
        readFileSync(frozenTasksPath, 'utf8'),
        changeId,
      ).tasks.find(t => t.id === '1.2.1')?.checked,
      false,
    );

    // P0-4 + P1-11: Direct executeScopedBotEdit with real main repo + linked existingWorktree rejects STALE_BASELINE on verifyCommandRevision bump.
    const linkedWt = await runtime.worktrees.provisionWorktree({
      checkout: 'full',
      repoPath: repoDir,
      repoId: detail.session.repoId,
      worktreesRoot: join(tempDir, 'linked-wt'),
      changeCode: 'p04-wt',
      changeId: 'p04-wt',
    });
    const repoEntry = runtime.store.getRepository(detail.session.repoId)!;
    let currentRev = repoEntry.verifyCommandRevision ?? 0;
    const staleRes = await executeScopedBotEdit({
      existingWorktree: {
        worktreePath: linkedWt.worktreePath,
        branchName: linkedWt.branchName,
      },
      verifyCommandOverride: 'node --test tests/step-113.test.mjs',
      repo: {...repoEntry, verifyCommandRevision: currentRev},
      currentRepository: () => ({
        ...repoEntry,
        verifyCommandRevision: currentRev,
      }),
      gateway: {
        invokeAgentModel: async gwInput => {
          applyCard113Files(gwInput.cwd!);
          currentRev += 1;
          return {
            mode: 'live-cli',
            providerName: 'codex',
            modelLabel: 'codex · gpt-6-luna',
            text: 'edited before revision bump',
          };
        },
      },
      runner: runtime.runner,
      worktrees: runtime.worktrees,
      worktreesRoot: join(tempDir, 'linked-wt'),
      agentId: 'agent-engineer',
      builderBotId: 'core-builder',
      threadId: 'th-stale-check',
      goal: 'Test verifyCommandRevision bump',
      paths: ['src/pipeline.mjs', 'tests/step-113.test.mjs'],
      context: 'Test stale baseline',
      isEn: false,
      allowCli: true,
      record: () => {},
    });
    assert.equal(staleRes.status, 'failed');
    assert.match(staleRes.content, /STALE_BASELINE/);
  } finally {
    await runtime.stop().catch(() => undefined);
    await rm(tempDir, {recursive: true, force: true}).catch(() => undefined);
  }
});

test('P1-10 & P2-12/13/14: owner guards, verify embedded group protection, expanded review keywords, and -/*/+ list markers', () => {
  // P1-10: Single-card owner mismatch & empty owner MUST be rejected by validateExecutionGroupAdmission.
  const singleMismatch = validateExecutionGroupAdmission(
    [{id: 'S1', title: 'Single card', owner: 'other-bot', deps: []}],
    {expectedOwnerBotId: 'core-builder'},
  );
  assert.equal(singleMismatch.ok, false);
  const singleEmptyOwner = validateExecutionGroupAdmission(
    [{id: 'S2', title: 'Missing owner', owner: '', deps: []}],
    {expectedOwnerBotId: 'core-builder'},
  );
  assert.equal(singleEmptyOwner.ok, false);

  // P2-12: verify: echo group: fake MUST NOT overwrite earlier group: EG-1.1, and duplicate group/id emits error without overwriting.
  const trickyMd = [
    '<!-- stage: S1 | name: Parse -->',
    '- [ ] **1.1.3** Run command <!-- id: 1.1.3 | owner: core-builder | group: EG-1.1 | verify: echo group: fake | cp: CP-1.1.3 -->',
    '* [ ] **1.1.4** Star bullet <!-- id: 1.1.4 | deps: 1.1.3 | owner: core-builder | group: EG-1.1 | verify: node --test a.test.mjs -->',
    '+ [ ] **1.1.5** Plus bullet <!-- id: 1.1.5 | deps: 1.1.4 | owner: core-builder | group: EG-1.1 | verify: node --test b.test.mjs -->',
  ].join('\n');
  const parsed = parseTasksMarkdown(trickyMd);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.tasks.length, 3);
  assert.equal(parsed.tasks[0]!.executionGroupId, 'EG-1.1');
  assert.equal(parsed.tasks[0]!.verifyCommand, 'echo group: fake');
  assert.equal(parsed.tasks[0]!.checkpointId, 'CP-1.1.3');

  const dupMd =
    '- [ ] **1.1.9** Dup <!-- id: 1.1.9 | id: 9.9.9 | group: EG-REAL | group: EG-FAKE | owner: core-builder -->';
  const parsedDup = parseTasksMarkdown(dupMd);
  assert.equal(parsedDup.tasks[0]!.id, '1.1.9');
  assert.equal(parsedDup.tasks[0]!.executionGroupId, 'EG-REAL');
  assert.ok(parsedDup.errors.some(e => e.includes('Duplicate id')));
  assert.ok(parsedDup.errors.some(e => e.includes('Duplicate group')));

  // P2-13: Expanded independent review/verification title keywords.
  for (const title of [
    '核心模块审校',
    '接口黑盒测试',
    '跨厂商盲审',
    '阶段验收检查',
    'Black-box testing for auth',
  ]) {
    assert.equal(
      isIndependentReviewOrVerificationTask({
        id: '9.1',
        title,
        owner: 'core-builder',
      }),
      true,
      `Expected "${title}" to be classified as independent verification/review`,
    );
  }

  // P2-14: syncTasksMarkdownCheckbox supports -, *, and + list markers.
  const tmp = mkdtempSync(join(tmpdir(), 'hl-eg-bullets-'));
  try {
    const file = join(tmp, 'tasks.md');
    writeFileSync(file, trickyMd + '\n', 'utf8');
    assert.equal(
      syncTasksMarkdownCheckbox({tasksMdPath: file, taskCode: '1.1.3'}).updated,
      true,
    );
    assert.equal(
      syncTasksMarkdownCheckbox({tasksMdPath: file, taskCode: '1.1.4'}).updated,
      true,
    );
    assert.equal(
      syncTasksMarkdownCheckbox({tasksMdPath: file, taskCode: '1.1.5'}).updated,
      true,
    );
    const updated = readFileSync(file, 'utf8');
    assert.match(updated, /^- \[x\] \*\*1\.1\.3\*\*/m);
    assert.match(updated, /^\* \[x\] \*\*1\.1\.4\*\*/m);
    assert.match(updated, /^\+ \[x\] \*\*1\.1\.5\*\*/m);
  } finally {
    void rm(tmp, {recursive: true, force: true});
  }
});
