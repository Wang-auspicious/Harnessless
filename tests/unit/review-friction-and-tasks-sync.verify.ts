import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {BotGroupRuntime} from '../../src/main/bots/bot-group-runtime.ts';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {executeScopedBotEdit} from '../../src/main/bots/scoped-bot-edit.ts';
import {GitWorktreeManager} from '../../src/main/git/git-worktree.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {
  annotationProtocol,
  listDocAnnotations,
  parseAnnotationVotes,
  resolveReviewQuoteAnchor,
  unwrapReviewReply,
} from '../../src/main/spec-workflow/doc-review-annotations.ts';
import {frozenExecution} from '../../src/main/spec-workflow/frozen-execution.ts';
import {
  remapDerivedTaskCardFinding,
  SpecWorkflowService,
  type TaskProjectionAdapter,
} from '../../src/main/spec-workflow/spec-workflow-service.ts';
import type {DocReviewAnnotation} from '../../src/shared/doc-review-annotations.ts';
import type {SpecCritiqueFinding} from '../../src/shared/spec-workflow.ts';
import type {EngineeringTaskRecord} from '../../src/shared/workspace-suite-types.ts';
import {existingChange} from './existing-change.ts';

async function checkNewModule(
  frozen: ReturnType<typeof frozenExecution>,
  localPath: string,
  scratch: string,
) {
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: localPath,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 10000,
    }).trim();
  git('init', '-q');
  git('config', 'user.email', 'bot@example.test');
  git('config', 'user.name', 'Test Bot');
  git('add', 'src', 'tests', 'package.json');
  git('commit', '-qm', 'baseline');
  const base = git('rev-parse', 'HEAD');
  const repo = {
    id: 'sync-demo',
    hubId: 'hub',
    name: 'sync-demo',
    tier: 'service' as const,
    localPath,
    defaultBranch: 'main',
    verifyCommand: 'node --test tests/c.test.mjs',
    verifyCommandRevision: 1,
    contractSummary: '',
    boundedContext: '',
    lastHumanInteractionAt: new Date().toISOString(),
    spacedReviewCount: 0,
    createdAt: new Date().toISOString(),
  };
  const runner = new SandboxProcessRunner();
  const source =
    "import {b} from './b.mjs';\nexport const display = () => String(b);\n";
  const check = [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import {display} from '../src/c.mjs';",
    "test('uses upstream value', () => { assert.equal(display(), '2'); });",
    '',
  ].join('\n');
  const result = await executeScopedBotEdit({
    frozen,
    frozenProposalBase: base,
    initialTestStillCurrent: () => true,
    repo,
    currentRepository: () => repo,
    worktrees: new GitWorktreeManager(runner),
    runner,
    worktreesRoot: join(scratch, 'worktrees'),
    agentId: 'core-builder',
    threadId: 'wk-new-module',
    goal: 'Display the value from b',
    paths: frozen.task.scope!,
    context: frozen.context + '\n' + git('show', 'HEAD:src/b.mjs'),
    isEn: true,
    allowCli: true,
    record: () => {},
    gateway: {
      invokeAgentModel: async input => {
        assert.ok(input.toolFree && !input.enableTools && !input.hostBridge);
        assert.ok(input.userPrompt.includes('export const b = 2;'));
        return {
          mode: 'live-cli',
          providerName: 'codex',
          modelLabel: 'codex · gpt-6-luna',
          attestedModel: 'gpt-6-luna',
          text: JSON.stringify([
            {path: 'src/c.mjs', content: source},
            {path: 'tests/c.test.mjs', content: check},
          ]),
        };
      },
    },
  });
  assert.equal(result.status, 'done', result.content);
  assert.equal(result.artifact.verification.exitCode, 0);
  assert.match(result.artifact.verification.output, /uses upstream value/);
  const commit = result.artifact.commitSha;
  assert.equal(git('show', commit + ':src/c.mjs'), source.trim());
  assert.equal(git('show', commit + ':tests/c.test.mjs'), check.trim());
  assert.equal(
    git('rev-parse', commit + ':src/b.mjs'),
    git('rev-parse', base + ':src/b.mjs'),
  );
}

function createMemoryTaskAdapter(): TaskProjectionAdapter {
  const tasks: EngineeringTaskRecord[] = [];
  let seq = 1;
  return {
    listTasks: () => tasks,
    createTask: input => {
      const now = new Date().toISOString();
      const record: EngineeringTaskRecord = {
        id: `task-${seq++}`,
        sessionId: input.sessionId ?? null,
        title: input.title,
        description: input.description ?? '',
        status: input.status ?? 'open',
        priority: input.priority ?? 'medium',
        assigneeName: input.assigneeName ?? 'core-builder',
        assigneeVendor: input.assigneeVendor ?? 'codex',
        linkedEntityType: input.linkedEntityType ?? 'change_spec',
        linkedEntityId: input.linkedEntityId ?? null,
        linkedEntityLabel: input.linkedEntityLabel ?? '',
        repoPath: input.workspacePath ?? null,
        repoLabel: input.repoLabel ?? '',
        dueLabel: input.dueLabel ?? '',
        verifyCommand: null,
        proposedPaths: [],
        authorizedPaths: [],
        dispatchStatus: 'idle',
        dispatchRun: null,
        dispatchOutput: '',
        createdAt: now,
        updatedAt: now,
      };
      tasks.push(record);
      return record;
    },
  };
}

function makeAnnotation(
  overrides: Partial<DocReviewAnnotation> = {},
): DocReviewAnnotation {
  const now = '2026-12-23T00:00:00.000Z';
  return {
    id: 'ANN-10000001',
    filePath: 'docs/changes/chg-demo/tasks.md',
    lineStart: 5,
    lineEnd: 5,
    severity: 'blocking',
    raisedById: 'independent-critic',
    raisedByName: '独立审校 Bot',
    claim: 'Missing explicit threshold',
    proposedFix: 'Add threshold clause',
    requiredRoles: ['pm', 'critic'],
    votes: [],
    status: 'open',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test('unwrapReviewReply and parseAnnotationVotes strip Markdown code fences and polite wrappers while rejecting broken or non-protocol replies', () => {
  const item = makeAnnotation();
  const docContent = [
    '# Tasks',
    '## Stage 1',
    '- [ ] **Task 1.2.1** 验证阈值边界（最大 400 字符）',
    '  - 状态：已通过，范围（0.5x ~ 4x）',
    '状态：OK',
  ].join('\n');
  const docs = [{file: item.filePath, content: docContent}];

  const fencedJsonEnvelope = [
    '好的，以下是本轮评审的 JSON 裁决：',
    '',
    '```json',
    JSON.stringify(
      {
        votes: [
          {
            id: item.id,
            stance: 'agree',
            note: '已在 tasks.md#L4 核对边界说明',
            quote: '状态：已通过，范围（0.5x ~ 4x）',
          },
        ],
        verdict: 'APPROVE',
      },
      null,
      2,
    ),
    '```',
    '',
    '以上请查收。',
  ].join('\n');

  const envelopeResult = parseAnnotationVotes(fencedJsonEnvelope, [item], docs);
  assert.deepEqual(envelopeResult.invalid, []);
  assert.equal(envelopeResult.verdict, 'APPROVE');
  assert.equal(envelopeResult.votes.get(item.id)?.stance, 'agree');
  assert.equal(
    envelopeResult.votes.get(item.id)?.quote,
    '状态：已通过，范围（0.5x ~ 4x）',
  );

  const fencedLines = [
    '复核完成，结果如下：',
    '```',
    `REVIEW_VOTE ${JSON.stringify({id: item.id, stance: 'agree', note: '已核对', quote: '状态：已通过，范围（0.5x ~ 4x）'})}`,
    'APPROVE',
    '```',
  ].join('\n');
  const linesResult = parseAnnotationVotes(fencedLines, [item], docs);
  assert.deepEqual(linesResult.invalid, []);
  assert.equal(linesResult.verdict, 'APPROVE');
  assert.equal(linesResult.votes.get(item.id)?.stance, 'agree');

  const multilineVote = [
    '已完成核查：',
    'REVIEW_VOTE',
    '```json',
    '{',
    `  "id": "${item.id}",`,
    '  "stance": "agree",',
    '  "note": "多行 JSON 复核通过",',
    '  "quote": "状态：已通过，范围（0.5x ~ 4x）"',
    '}',
    '```',
    'APPROVE',
  ].join('\n');
  const multilineResult = parseAnnotationVotes(multilineVote, [item], docs);
  assert.deepEqual(multilineResult.invalid, []);
  assert.equal(multilineResult.verdict, 'APPROVE');
  assert.equal(multilineResult.votes.get(item.id)?.stance, 'agree');

  const bareJsonWithPoliteText =
    '这是评审结果：\n' +
    JSON.stringify({
      votes: [
        {
          id: item.id,
          stance: 'agree',
          note: '核对无误',
          quote: '状态：已通过，范围（0.5x ~ 4x）',
        },
      ],
      verdict: 'APPROVE',
    }) +
    '\n谢谢！';
  const bareJsonResult = parseAnnotationVotes(
    bareJsonWithPoliteText,
    [item],
    docs,
  );
  assert.deepEqual(bareJsonResult.invalid, []);
  assert.equal(bareJsonResult.verdict, 'APPROVE');
  assert.equal(bareJsonResult.votes.get(item.id)?.stance, 'agree');

  assert.equal(
    parseAnnotationVotes('REVIEW_VOTE {', [item], docs).invalid[0],
    'json',
  );

  const proseWithUnrelatedFence = [
    'I still see an unresolved failure in auth.ts',
    '```ts',
    'const x = 1;',
    '```',
    'APPROVE',
  ].join('\n');
  assert.notEqual(unwrapReviewReply(proseWithUnrelatedFence), 'APPROVE');

  // P0-1a: Negation/defect prose embedding bare {"verdict":"APPROVE"} MUST NOT pass as APPROVE
  const negatedBareJson =
    '不可直接给出 {"verdict":"APPROVE"}，因为还有阻塞缺陷未修复。';
  assert.equal(unwrapReviewReply(negatedBareJson), negatedBareJson);
  assert.notEqual(
    parseAnnotationVotes(negatedBareJson, [item], docs).verdict,
    'APPROVE',
  );

  // P0-1b: JSON envelope with malformed/dropped blocking finding MUST NOT pass as APPROVE
  const brokenFindingEnvelope = [
    '```json',
    JSON.stringify({
      findings: [
        {
          severity: 'blocking',
          targetDoc: 'tasks.md#L3',
          category: 'technical',
          requirement: 'REQ-01',
          evidence: 'missing check',
          closure: '',
        },
      ],
      verdict: 'APPROVE',
    }),
    '```',
  ].join('\n');
  assert.notEqual(unwrapReviewReply(brokenFindingEnvelope), 'APPROVE');
  assert.notEqual(
    parseAnnotationVotes(brokenFindingEnvelope, [item], docs).verdict,
    'APPROVE',
  );

  const emptySummaryFindingEnvelope = JSON.stringify({
    findings: [{severity: 'blocking', targetDoc: 'tasks.md#L3', summary: '  '}],
    verdict: 'APPROVE',
  });
  assert.notEqual(unwrapReviewReply(emptySummaryFindingEnvelope), 'APPROVE');

  // P1-1a: Mismatched fence markers (``` ... ~~~~) MUST NOT unwrap
  const mismatchedFence = '```json {"verdict":"APPROVE"} ~~~~';
  assert.equal(unwrapReviewReply(mismatchedFence), mismatchedFence);

  // P1-1b: Multi-fence keeps protocol fence only and drops unrelated ts example
  const multiFenceWithTs = [
    '复核完成，结果如下：',
    '```ts',
    'const sample = 42;',
    '```',
    '```json',
    JSON.stringify({
      votes: [
        {
          id: item.id,
          stance: 'agree',
          note: '核对无误',
          quote: '状态：已通过，范围（0.5x ~ 4x）',
        },
      ],
      verdict: 'APPROVE',
    }),
    '```',
  ].join('\n');
  const multiFenceRes = parseAnnotationVotes(multiFenceWithTs, [item], docs);
  assert.deepEqual(multiFenceRes.invalid, []);
  assert.equal(multiFenceRes.verdict, 'APPROVE');
  assert.equal(multiFenceRes.votes.get(item.id)?.stance, 'agree');

  // P1-1c: REVIEW_VOTE followed by broken JSON fence MUST fail with json error
  const bareVoteBrokenFence = [
    'REVIEW_VOTE',
    '```json',
    '{ bad json }',
    '```',
    'APPROVE',
  ].join('\n');
  const brokenVoteRes = parseAnnotationVotes(bareVoteBrokenFence, [item], docs);
  assert.ok(brokenVoteRes.invalid.includes('json'));
  assert.notEqual(brokenVoteRes.verdict, 'APPROVE');

  // P1-1d: Substantive defect prose outside a protocol fence MUST NOT be discarded
  const defectProseWithFence = [
    '存在严重风险，必须先补齐回滚测试才能放行：',
    '```json',
    '{"verdict":"APPROVE"}',
    '```',
  ].join('\n');
  assert.equal(unwrapReviewReply(defectProseWithFence), defectProseWithFence);

  // P1-1e: Existing stance:"revise" vote MUST NOT be injected with APPROVE from a separate JSON fence
  const revisePlusApproveFence = [
    `REVIEW_VOTE ${JSON.stringify({id: item.id, stance: 'revise', note: '仍缺边界校验'})}`,
    '```json',
    '{"verdict":"APPROVE"}',
    '```',
  ].join('\n');
  const reviseRes = parseAnnotationVotes(revisePlusApproveFence, [item], docs);
  assert.equal(reviseRes.votes.get(item.id)?.stance, 'revise');
  assert.notEqual(reviseRes.verdict, 'APPROVE');
});

test('resolveReviewQuoteAnchor tolerates whitespace and full/half-width punctuation on unique hits while rejecting ambiguous or missing quotes', () => {
  const docContent = [
    '# Tasks',
    '## Stage 1',
    '- [ ] **Task 1.2.1** 验证画布缩放（范围 0.5x ~ 4x）',
    '  - 状态：已通过，支持滚轮缩放（含双击复原）',
    '  - 重复条目：用于歧义测试',
    '  - 重复条目：用于歧义测试',
    '状态：OK',
    '  - 多行检查：验证第一行，',
    '　　以及第二行（含全角空格）',
  ].join('\n');

  const item = makeAnnotation({lineStart: 4, lineEnd: 4});

  const exact = resolveReviewQuoteAnchor(
    item,
    docContent,
    '状态：已通过，支持滚轮缩放（含双击复原）',
  );
  assert.ok(exact);
  assert.equal(exact.exact, true);
  assert.equal(exact.lineStart, 4);
  assert.equal(exact.lineEnd, 4);

  // Full/half-width punctuation and space difference -> unique match backfills exact verbatim doc text
  const normalizedHit = resolveReviewQuoteAnchor(
    item,
    docContent,
    '状态: 已通过, 支持滚轮缩放 (含双击复原)',
  );
  assert.ok(normalizedHit);
  assert.equal(normalizedHit.exact, false);
  assert.equal(normalizedHit.quote, '状态：已通过，支持滚轮缩放（含双击复原）');
  assert.equal(normalizedHit.lineStart, 4);
  assert.equal(normalizedHit.lineEnd, 4);

  // Collapsed newline + full-width space (\u3000) + half-width parens -> unique multi-line span
  const multilineHit = resolveReviewQuoteAnchor(
    item,
    docContent,
    '多行检查: 验证第一行, 以及第二行 (含全角空格)',
  );
  assert.ok(multilineHit);
  assert.equal(multilineHit.exact, false);
  assert.equal(multilineHit.lineStart, 8);
  assert.equal(multilineHit.lineEnd, 9);
  assert.equal(
    multilineHit.quote,
    '多行检查：验证第一行，\n　　以及第二行（含全角空格）',
  );

  // Short key-value line at exact anchor line
  const shortKvItem = makeAnnotation({lineStart: 7, lineEnd: 7});
  const shortKvHit = resolveReviewQuoteAnchor(
    shortKvItem,
    docContent,
    '状态: OK',
  );
  assert.ok(shortKvHit);
  assert.equal(shortKvHit.quote, '状态：OK');
  assert.equal(shortKvHit.lineStart, 7);

  // Ambiguous quote (appears on lines 5 and 6) MUST be rejected
  const ambiguous = resolveReviewQuoteAnchor(
    item,
    docContent,
    '重复条目: 用于歧义测试',
  );
  assert.equal(ambiguous, null);

  // Non-existent quote MUST be rejected
  const missing = resolveReviewQuoteAnchor(
    item,
    docContent,
    '不存在的引文条款: 绝对不该命中',
  );
  assert.equal(missing, null);

  // Verify parseAnnotationVotes backfills verbatim quote and rejects ambiguous quote
  const parsedOk = parseAnnotationVotes(
    'REVIEW_VOTE ' +
      JSON.stringify({
        id: item.id,
        stance: 'agree',
        note: '已核验第 4 行',
        quote: '状态: 已通过, 支持滚轮缩放 (含双击复原)',
      }) +
      '\nAPPROVE',
    [item],
    [{file: item.filePath, content: docContent}],
  );
  assert.deepEqual(parsedOk.invalid, []);
  assert.equal(
    parsedOk.votes.get(item.id)?.quote,
    '状态：已通过，支持滚轮缩放（含双击复原）',
  );
  assert.equal(parsedOk.anchors.get(item.id)?.lineStart, 4);

  const parsedAmbiguous = parseAnnotationVotes(
    'REVIEW_VOTE ' +
      JSON.stringify({
        id: item.id,
        stance: 'agree',
        note: '歧义测试',
        quote: '重复条目: 用于歧义测试',
      }) +
      '\nAPPROVE',
    [item],
    [{file: item.filePath, content: docContent}],
  );
  assert.equal(parsedAmbiguous.votes.size, 0);
  assert.deepEqual(parsedAmbiguous.invalid, [`quote:${item.id}`]);
});

test('remapDerivedTaskCardFinding maps tasks/Task-1.2.3.md to exact tasks.md line range and rejects fabricated or hollow findings in runBotGroupReview', async () => {
  const tasksMd = [
    '---',
    'id: chg-remap-tasks',
    'project: demo',
    'type: tasks',
    'version: 1.0.0',
    'depends_on:',
    '  - spec@1.0.0',
    'updated_at: 2026-12-23',
    '---',
    '',
    '<!-- stage: S1 | name: Core -->',
    '- [ ] **Task 1.2.1** Init store <!-- id:1.2.1 deps:- owner:core-builder scope:src/store.ts req:REQ-01 cp:cp-1.2.1 verify:node --test -->',
    '  - Create initial state schema',
    '- [ ] **Task 1.2.3** Zoom canvas <!-- id:1.2.3 deps:1.2.1 owner:core-builder scope:src/canvas.ts req:REQ-01 cp:cp-1.2.3 verify:node --test -->',
    '  - Support wheel zoom 0.5x to 4x',
    '  - Acceptance: double click resets zoom',
    '- [ ] **Task 1.2.4** Export PNG <!-- id:1.2.4 deps:1.2.3 owner:core-builder scope:src/export.ts req:REQ-01 cp:cp-1.2.4 verify:node --test -->',
  ].join('\n');

  const validFinding: SpecCritiqueFinding = {
    id: 'CRIT-R2-1',
    round: 2,
    severity: 'blocking',
    authorBotId: 'independent-critic',
    authorBotName: '独立审校 Bot',
    modelLabel: 'pi · opencode-go/deepseek-v4.1-flash',
    targetDoc: 'tasks/Task-1.2.3.md#L8',
    summary:
      'technical | REQ-01 | Missing zoom clamp guard | Wheel delta -9999 | Canvas vanishes | Blocks safe interaction | Clamp scale in [0.5, 4] | Unit test asserts bounds | core-builder',
    citation: 'tasks/Task-1.2.3.md#L8',
    contract: {
      category: 'technical',
      requirement: 'REQ-01',
      evidence: 'Missing zoom clamp guard',
      counterexample: 'Wheel delta -9999',
      impact: 'Canvas vanishes',
      reason: 'Blocks safe interaction',
      fix: 'Clamp scale in [0.5, 4]',
      closure: 'Unit test asserts bounds',
      owner: 'core-builder',
    },
    status: 'open',
    resolution: null,
    createdAt: '2026-12-23T00:00:00.000Z',
  };

  const remapped = remapDerivedTaskCardFinding(
    validFinding,
    'chg-remap',
    tasksMd,
  );
  assert.ok(remapped);
  assert.equal(remapped.taskId, '1.2.3');
  assert.equal(remapped.lineStart, 14);
  assert.equal(remapped.lineEnd, 16);
  assert.equal(remapped.hollow, false);
  assert.equal(remapped.finding.targetDoc, 'tasks.md#L14-L16');
  assert.match(remapped.finding.summary, /tasks\/Task-1\.2\.3\.md#L8/);
  // P1-2: contract.evidence MUST stay verbatim and unpolluted by derived-card source tag
  assert.equal(remapped.finding.contract?.evidence, 'Missing zoom clamp guard');

  // P1-2: Backtick-wrapped, mixed-case, leading ./ and backslash derived card paths normalize cleanly
  for (const variant of [
    'docs/changes/chg-remap/tasks/Task-1.2.3.md',
    '`./Docs/Changes/CHG-REMAP/tasks/Task-1.2.3.md#L8`',
    '".\\tasks\\Task-1.2.3.md#L8"',
  ]) {
    const mapped = remapDerivedTaskCardFinding(
      {...validFinding, targetDoc: variant, citation: null},
      'chg-remap',
      tasksMd,
    );
    assert.ok(mapped, `Expected remap for ${variant}`);
    assert.equal(mapped.finding.targetDoc, 'tasks.md#L14-L16');
    assert.ok(
      mapped.sourceCard.startsWith('tasks/Task-1.2.3.md'),
      `Expected normalized sourceCard, got: ${mapped.sourceCard}`,
    );
    assert.equal(mapped.finding.contract?.evidence, 'Missing zoom clamp guard');
  }

  // P1-2: Re-review quote fallback checks same-changeDir derived card when tasks.md lacks card-only clause
  const mappedAnnotation = makeAnnotation({
    filePath: 'docs/changes/chg-remap/tasks.md',
    lineStart: 14,
    lineEnd: 16,
    claim: remapped.finding.summary,
  });
  assert.match(
    annotationProtocol([mappedAnnotation]),
    /prefer quoting the corresponding task block in tasks\.md/i,
  );
  const derivedCardContent = [
    '# Task 1.2.3',
    '## 完成校验命令',
    '缩放比例必须严格限制在 0.5x 到 4.0x 闭区间内（含双击复位）。',
  ].join('\n');
  const cardQuoteDocs = [
    {file: 'docs/changes/chg-remap/tasks.md', content: tasksMd},
    {
      file: 'docs/changes/chg-remap/tasks/Task-1.2.3.md',
      content: derivedCardContent,
    },
  ];
  const derivedCardVote = parseAnnotationVotes(
    'REVIEW_VOTE ' +
      JSON.stringify({
        id: mappedAnnotation.id,
        stance: 'agree',
        note: '已在派生卡核验闭区间约束',
        quote: '缩放比例必须严格限制在 0.5x 到 4.0x 闭区间内 (含双击复位)。',
      }) +
      '\nAPPROVE',
    [mappedAnnotation],
    cardQuoteDocs,
  );
  assert.deepEqual(derivedCardVote.invalid, []);
  assert.equal(
    derivedCardVote.votes.get(mappedAnnotation.id)?.quote,
    '缩放比例必须严格限制在 0.5x 到 4.0x 闭区间内（含双击复位）。',
  );
  // Missing quote in both tasks.md and derived card still rejected
  const missingBothVote = parseAnnotationVotes(
    'REVIEW_VOTE ' +
      JSON.stringify({
        id: mappedAnnotation.id,
        stance: 'agree',
        note: '伪造引文',
        quote: '完全不存在于任何文档中的虚构约束条款',
      }) +
      '\nAPPROVE',
    [mappedAnnotation],
    cardQuoteDocs,
  );
  assert.deepEqual(missingBothVote.invalid, [`quote:${mappedAnnotation.id}`]);

  // Non-existent task ID MUST return null
  assert.equal(
    remapDerivedTaskCardFinding(
      {...validFinding, targetDoc: 'tasks/Task-9.9.9.md#L1', citation: null},
      'chg-remap',
      tasksMd,
    ),
    null,
  );

  // Hollow finding without contract MUST be flagged hollow
  const hollowCheck = remapDerivedTaskCardFinding(
    {
      ...validFinding,
      contract: undefined,
      summary: '看起来不太行',
    },
    'chg-remap',
    tasksMd,
  );
  assert.ok(hollowCheck);
  assert.equal(hollowCheck.hollow, true);

  // End-to-end SpecWorkflowService review round:
  // 1) spec stage approved
  // 2) tasks_and_test stage with fenced reply containing valid Task-1.2.3 finding + fabricated Task-9.9.9 finding + hollow Task-1.2.3 finding
  // 3) recheck round using fenced JSON envelope + full/half-width punctuation quote closes cleanly!
  const root = mkdtempSync(join(tmpdir(), 'hl-review-friction-'));
  const targetWs = join(root, 'workspace');
  const dataDir = join(root, 'data');
  mkdirSync(join(targetWs, 'src'), {recursive: true});
  mkdirSync(dataDir, {recursive: true});
  writeFileSync(
    join(targetWs, 'package.json'),
    JSON.stringify({name: 'remap-demo', scripts: {test: 'node --test'}}),
    'utf8',
  );
  const db = new DatabaseSync(':memory:');
  try {
    existingChange(targetWs, 'chg-remap', ['Support canvas zoom and export']);
    const changeDir = join(targetWs, 'docs', 'changes', 'chg-remap');
    writeFileSync(join(changeDir, 'tasks.md'), tasksMd, 'utf8');

    const botWorkspaces = new BotWorkspaceStore(dataDir);
    botWorkspaces.update('independent-critic', {
      primaryCli: 'pi',
      model: 'opencode-go/deepseek-v4.1-flash',
      status: 'enabled',
    });
    botWorkspaces.update('pm-analyst', {
      primaryCli: 'pi',
      model: 'opencode-go/glm-5.3-flash',
      status: 'enabled',
    });
    botWorkspaces.update('architect-lead', {
      primaryCli: 'pi',
      model: 'opencode-go/glm-5.3-flash',
      status: 'enabled',
    });
    botWorkspaces.update('qa-visual-verifier', {
      primaryCli: 'pi',
      model: 'opencode-go/glm-5.3-flash',
      status: 'enabled',
    });

    let phase: 'spec' | 'tasks_first' | 'tasks_recheck' = 'spec';
    let targetAnnotationId = '';
    const botGroups = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {} as never,
      invokeMember: async ({bot}) => {
        if (phase === 'spec') {
          return {
            text: '已完成规格评审：\n```text\nAPPROVE\n```',
            modelLabel: `pi · ${bot.model}`,
          };
        }
        if (phase === 'tasks_first') {
          if (bot.id === 'independent-critic') {
            return {
              text: [
                '以下是我对任务拆解的审查结论：',
                '```markdown',
                '[BLOCKING] [tasks/Task-1.2.3.md#L8] technical | REQ-01 | Missing zoom clamp guard | Wheel delta -9999 | Canvas vanishes | Blocks safe interaction | Clamp scale in [0.5, 4] | Unit test asserts bounds | core-builder',
                '[BLOCKING] [tasks/Task-9.9.9.md#L2] technical | REQ-01 | Fabricated task | input | impact | now | fix | done | core-builder',
                '[BLOCKING] [tasks/Task-1.2.3.md#L3] 写得太糙了',
                '```',
              ].join('\n'),
              modelLabel: `pi · ${bot.model}`,
            };
          }
          return {text: 'APPROVE', modelLabel: `pi · ${bot.model}`};
        }
        // tasks_recheck: fenced JSON envelope + half-width punctuation quote against full-width doc line
        return {
          text: [
            '复审已完成，结果如下：',
            '```json',
            JSON.stringify({
              votes: [
                {
                  id: targetAnnotationId,
                  stance: 'agree',
                  note: 'tasks.md#L16 已补齐缩放上下界校验',
                  quote: 'Acceptance: 双击复原, 缩放范围 (0.5x ~ 4x)',
                },
              ],
              verdict: 'APPROVE',
            }),
            '```',
            '以上供参考。',
          ].join('\n'),
          modelLabel: `pi · ${bot.model}`,
        };
      },
    });

    const service = new SpecWorkflowService({db, botWorkspaces, botGroups});
    const wf = await service.startWorkflow({
      workspacePath: targetWs,
      changeId: 'chg-remap',
      rawRequest: 'Support canvas zoom and export',
    });

    const specDone = await service.runBotGroupReview(wf.id, {
      reviewStage: 'spec',
    });
    assert.equal(specDone.reviewRounds.at(-1)?.outcome, 'approved');

    // tasks/Task-1.2.3.md does NOT exist in baseline (only tasks.md is in review snapshot)
    phase = 'tasks_first';
    const firstTasksReview = await service.runBotGroupReview(wf.id, {
      reviewStage: 'tasks_and_test',
    });
    const r2 = firstTasksReview.reviewRounds.at(-1)!;
    assert.equal(r2.outcome, 'changes_requested');

    // Only the valid Task 1.2.3 finding survives, cleanly remapped to tasks.md#L14-L16!
    assert.equal(firstTasksReview.critiqueFindings.length, 1);
    const savedFinding = firstTasksReview.critiqueFindings[0]!;
    assert.equal(savedFinding.targetDoc, 'tasks.md#L14-L16');
    assert.match(savedFinding.summary, /tasks\/Task-1\.2\.3\.md#L8/);

    const ann = listDocAnnotations(targetWs).annotations.find(
      a => a.id === savedFinding.annotationId,
    )!;
    assert.equal(ann.filePath, 'docs/changes/chg-remap/tasks.md');
    assert.equal(ann.lineStart, 14);
    assert.equal(ann.lineEnd, 16);

    // Fabricated Task-9.9.9 rejected as out-of-scope, hollow finding rejected as contract!
    assert.ok(
      r2.diagnostics?.invalid.some(item =>
        item.includes('independent-critic:out-of-scope:'),
      ),
      `Expected out-of-scope rejection, got: ${JSON.stringify(r2.diagnostics?.invalid)}`,
    );
    assert.ok(
      r2.diagnostics?.invalid.some(item =>
        item.includes('independent-critic:contract:'),
      ),
      `Expected contract rejection for hollow finding, got: ${JSON.stringify(r2.diagnostics?.invalid)}`,
    );

    // Fix tasks.md with Chinese full-width punctuation and verify fenced JSON + tolerant quote closes cleanly
    writeFileSync(
      join(changeDir, 'tasks.md'),
      tasksMd.replace(
        '  - Acceptance: double click resets zoom',
        '  - Acceptance：双击复原，缩放范围（0.5x ~ 4x）',
      ),
      'utf8',
    );
    service.reviseWorkflow(wf.id, {
      resolveFindings: {[savedFinding.id]: '已补充缩放范围上下界校验'},
    });

    targetAnnotationId = ann.id;
    phase = 'tasks_recheck';
    const rechecked = await service.runBotGroupReview(wf.id, {
      reviewStage: 'tasks_and_test',
    });
    assert.equal(rechecked.reviewRounds.at(-1)?.outcome, 'approved');
    assert.deepEqual(rechecked.reviewRounds.at(-1)?.diagnostics?.invalid, []);
    assert.equal(rechecked.critiqueFindings[0]?.status, 'resolved');
  } finally {
    db.close();
    await rm(root, {recursive: true, force: true});
  }
});

test('recordExecutionReceipt(status=verified) checks tasks.md atomically with intact integrity and unchanged frozenExecution fingerprint while status=failed never checks', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'hl-tasks-checkbox-sync-'));
  const targetWs = join(scratch, 'target-app');
  const dataDir = join(scratch, 'data');
  mkdirSync(join(targetWs, 'src'), {recursive: true});
  mkdirSync(join(targetWs, 'tests'), {recursive: true});
  mkdirSync(dataDir, {recursive: true});
  writeFileSync(
    join(targetWs, 'package.json'),
    JSON.stringify({name: 'sync-demo', scripts: {test: 'node --test'}}),
    'utf8',
  );
  writeFileSync(
    join(targetWs, 'src', 'a.mjs'),
    'export const a = 1;\n',
    'utf8',
  );
  writeFileSync(
    join(targetWs, 'tests', 'a.test.mjs'),
    "import test from 'node:test'; test('ok', () => {});\n",
    'utf8',
  );
  writeFileSync(
    join(targetWs, 'src', 'b.mjs'),
    'export const b = 2;\n',
    'utf8',
  );
  writeFileSync(
    join(targetWs, 'tests', 'b.test.mjs'),
    "import test from 'node:test'; test('ok', () => {});\n",
    'utf8',
  );

  const db = new DatabaseSync(':memory:');
  try {
    const changeId = 'chg-checkbox-sync';
    const request = 'Implement three linked modules A, B and C';
    existingChange(targetWs, changeId, [request]);
    const changeDir = join(targetWs, 'docs', 'changes', changeId);
    const design = join(changeDir, 'design.md');
    writeFileSync(
      design,
      [
        readFileSync(design, 'utf8'),
        '## REQ-01 background',
        '编码边界'.repeat(3000),
        '## Public API',
        '| File | Exports |',
        '| --- | --- |',
        '| `src/a.mjs` | `createFrame() -> Frame[]` throws `FrameError` |',
        '| `src/b.mjs` | `listAccounts() -> Account[]` |',
        '| `tests/a.test.mjs` | `privateFixture() -> Fixture` |',
        '| `src/c.mjs` | `display() -> string` |',
        '## Legacy examples',
        '- `Mode = "old"`',
        '## Data contracts',
        '- `Mode = "in" | "out"`',
        '- `Frame = { mode: Mode, prior?: Frame }`',
        '- `FrameError = { code: "RANGE" }`',
        '- `Account = { name: string }`',
      ].join('\n'),
    );
    const tasksFile = join(changeDir, 'tasks.md');
    writeFileSync(
      tasksFile,
      [
        '---',
        `id: ${changeId}-tasks`,
        'project: sync-demo',
        'type: tasks',
        'version: 1.0.0',
        'owner: architect-lead',
        'status: draft',
        'depends_on:',
        '  - spec@1.0.0',
        'updated_at: 2026-12-23',
        '---',
        '',
        '<!-- stage: S1 | name: Core -->',
        '- [ ] **Task 1.2.1** Build module A <!-- id:1.2.1 parent:- deps:- owner:core-builder scope:src/a.mjs,tests/a.test.mjs req:REQ-01 spec:tasks/Task-1.2.1.md cp:cp-1.2.1 verify:node --test tests/a.test.mjs -->',
        '  - [ ] **1.2.1.1** Export helper a <!-- id:1.2.1.1 parent:1.2.1 deps:- owner:core-builder req:REQ-01 -->',
        '- [ ] **Task 1.2.2** Build module B <!-- id:1.2.2 parent:- deps:1.2.1 owner:core-builder scope:src/b.mjs,tests/b.test.mjs req:REQ-01 spec:tasks/Task-1.2.2.md cp:cp-1.2.2 verify:node --test tests/b.test.mjs -->',
        '  - Export helper b',
        '- [ ] **Task 1.2.3** Build module C <!-- id:1.2.3 parent:- deps:1.2.2 owner:core-builder scope:src/c.mjs,tests/c.test.mjs req:REQ-01 spec:tasks/Task-1.2.3.md cp:cp-1.2.3 verify:node --test tests/c.test.mjs -->',
        '  - Display the result',
        '',
      ].join('\n'),
      'utf8',
    );
    mkdirSync(join(changeDir, 'tasks'), {recursive: true});
    for (const [i, name] of ['a', 'b', 'c'].entries()) {
      writeFileSync(
        join(changeDir, 'tasks', `Task-1.2.${i + 1}.md`),
        [
          '---',
          `id: task-1-2-${i + 1}`,
          'project: sync-demo',
          'type: other',
          'version: 1.0.0',
          'depends_on:',
          '  - tasks@1.0.0',
          'updated_at: 2026-12-23',
          '---',
          `# Task 1.2.${i + 1} (REQ-01)`,
          '## 完成校验命令',
          `node --test tests/${name}.test.mjs`,
          '',
        ].join('\n'),
        'utf8',
      );
    }
    writeFileSync(
      join(changeDir, 'test.md'),
      [
        '---',
        `id: ${changeId}-test`,
        'project: sync-demo',
        'type: test',
        'version: 1.0.0',
        'owner: qa-visual-verifier',
        'status: draft',
        'depends_on:',
        '  - spec@1.0.0',
        'updated_at: 2026-12-23',
        '---',
        '',
        '# Runtime environment',
        'Run node --test in an isolated project.',
        'REQ-01',
        '- `node --test tests/a.test.mjs`',
        '- `node --test tests/b.test.mjs`',
        '- `node --test tests/c.test.mjs`',
        '',
      ].join('\n'),
      'utf8',
    );

    const botWorkspaces = new BotWorkspaceStore(dataDir);
    botWorkspaces.update('independent-critic', {
      primaryCli: 'pi',
      model: 'opencode-go/deepseek-v4.1-flash',
      status: 'enabled',
    });
    botWorkspaces.update('pm-analyst', {
      primaryCli: 'pi',
      model: 'opencode-go/glm-5.3-flash',
      status: 'enabled',
    });
    botWorkspaces.update('architect-lead', {
      primaryCli: 'pi',
      model: 'opencode-go/glm-5.3-flash',
      status: 'enabled',
    });
    botWorkspaces.update('qa-visual-verifier', {
      primaryCli: 'pi',
      model: 'opencode-go/glm-5.3-flash',
      status: 'enabled',
    });

    const botGroups = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {} as never,
      invokeMember: async ({bot}) => ({
        text: 'APPROVE',
        modelLabel: `pi · ${bot.model}`,
        ...(bot.id === 'qa-visual-verifier'
          ? {
              toolTraces: [
                {
                  toolName: 'review_read_file',
                  summary: 'Read tests/a.test.mjs',
                  ok: true,
                  readPath: join(targetWs, 'tests', 'a.test.mjs'),
                },
                {
                  toolName: 'review_read_file',
                  summary: 'Read tests/b.test.mjs',
                  ok: true,
                  readPath: join(targetWs, 'tests', 'b.test.mjs'),
                },
              ],
            }
          : {}),
      }),
    });

    const adapter = createMemoryTaskAdapter();
    const service = new SpecWorkflowService({
      db,
      botWorkspaces,
      botGroups,
      getEngineeringTask: id =>
        adapter.listTasks().find(t => t.id === id) ?? null,
    });

    const wf = await service.startWorkflow({
      workspacePath: targetWs,
      changeId,
      rawRequest: request,
    });
    await service.runBotGroupReview(wf.id, {reviewStage: 'spec'});
    await service.runBotGroupReview(wf.id, {reviewStage: 'tasks_and_test'});
    service.submitDecision(wf.id, {confirmSpec: true});
    service.freezeWorkflow(wf.id);

    const handoff = service.handoffToTasks(wf.id, adapter);
    assert.equal(handoff.tasks.length, 3);
    const taskA = handoff.tasks[0]!;
    const taskB = handoff.tasks[1]!;

    const beforeFrozen = frozenExecution(
      service.getWorkflow(wf.id),
      taskA.id,
      ['src/a.mjs', 'tests/a.test.mjs'],
      'node --test tests/a.test.mjs',
    );

    // 1. status='failed' MUST NOT check tasks.md
    const failedReceipt = service.recordExecutionReceipt({
      workspacePath: targetWs,
      changeId,
      taskTitle: taskA.title,
      taskId: taskA.id,
      runId: 'thread-a-fail001',
      status: 'failed',
      modelLabel: 'codex · gpt-6-luna',
      verifyCommand: 'node --test tests/a.test.mjs',
      fileScope: ['src/a.mjs', 'tests/a.test.mjs'],
      outputExcerpt: 'exit 1: assertion failed',
      completedAt: new Date().toISOString(),
    });
    assert.equal(failedReceipt.recorded, true);
    assert.equal(failedReceipt.taskChecked, null);
    assert.match(
      readFileSync(tasksFile, 'utf8'),
      /- \[ \] \*\*Task 1\.2\.1\*\*/,
    );
    assert.equal(service.getWorkflow(wf.id).integrity?.ok, true);

    // 2. status='verified' checks Task 1.2.1, keeps integrity.ok === true and fingerprint identical!
    const verifiedReceipt = service.recordExecutionReceipt({
      workspacePath: targetWs,
      changeId,
      taskTitle: taskA.title,
      taskId: taskA.id,
      runId: 'thread-a-commit123',
      status: 'verified',
      modelLabel: 'codex · gpt-6-luna',
      verifyCommand: 'node --test tests/a.test.mjs',
      fileScope: ['src/a.mjs', 'tests/a.test.mjs'],
      outputExcerpt: 'Isolated inner loop exit 0: commit123',
      completedAt: new Date().toISOString(),
    });
    assert.equal(verifiedReceipt.recorded, true);
    assert.equal(verifiedReceipt.taskChecked, '1.2.1');

    const tasksAfterA = readFileSync(tasksFile, 'utf8');
    assert.match(tasksAfterA, /- \[x\] \*\*Task 1\.2\.1\*\*/);
    assert.match(tasksAfterA, /- \[ \] \*\*Task 1\.2\.2\*\*/);

    const wfAfterA = service.getWorkflow(wf.id);
    assert.equal(
      wfAfterA.integrity?.ok,
      true,
      wfAfterA.integrity?.summary ?? 'integrity should stay ok',
    );
    assert.equal(
      service.checkDispatchReadiness(targetWs, changeId, taskA.id).ready,
      true,
    );

    const afterFrozenA = frozenExecution(
      wfAfterA,
      taskA.id,
      ['src/a.mjs', 'tests/a.test.mjs'],
      'node --test tests/a.test.mjs',
    );
    assert.equal(afterFrozenA.fingerprint, beforeFrozen.fingerprint);

    // 3. Re-recording verified receipt on already checked task is a safe no-op for tasks.md
    const secondVerified = service.recordExecutionReceipt({
      workspacePath: targetWs,
      changeId,
      taskTitle: taskA.title,
      taskId: taskA.id,
      runId: 'thread-a-commit456',
      status: 'verified',
      modelLabel: 'codex · gpt-6-luna',
      verifyCommand: 'node --test tests/a.test.mjs',
      fileScope: ['src/a.mjs', 'tests/a.test.mjs'],
      outputExcerpt: 'Isolated inner loop exit 0: commit456',
      completedAt: new Date().toISOString(),
    });
    assert.equal(secondVerified.recorded, true);
    assert.equal(secondVerified.taskChecked, null);
    assert.equal(service.getWorkflow(wf.id).integrity?.ok, true);

    // 4. markTaskChecked updates Task 1.2.2 directly while preserving integrity & fingerprint
    const beforeFrozenB = frozenExecution(
      service.getWorkflow(wf.id),
      taskB.id,
      ['src/b.mjs', 'tests/b.test.mjs'],
      'node --test tests/b.test.mjs',
    );
    const checkedB = service.markTaskChecked({
      workspacePath: targetWs,
      changeId,
      taskId: taskB.id,
    });
    assert.equal(checkedB.updated, true);
    assert.equal(checkedB.taskCode, '1.2.2');
    assert.match(
      readFileSync(tasksFile, 'utf8'),
      /- \[x\] \*\*Task 1\.2\.2\*\*/,
    );
    assert.equal(service.getWorkflow(wf.id).integrity?.ok, true);
    const afterFrozenB = frozenExecution(
      service.getWorkflow(wf.id),
      taskB.id,
      ['src/b.mjs', 'tests/b.test.mjs'],
      'node --test tests/b.test.mjs',
    );
    assert.equal(afterFrozenB.fingerprint, beforeFrozenB.fingerprint);
    const consumer = JSON.parse(afterFrozenB.resumeContext).contracts[0]
      .content;
    assert.ok(consumer.includes('Account = { name: string }'));
    assert.ok(consumer.includes('createFrame() -> Frame[]'));
    assert.ok(consumer.includes('Mode = "in" | "out"'));
    const display = frozenExecution(
      service.getWorkflow(wf.id),
      handoff.tasks[2]!.id,
      ['src/c.mjs', 'tests/c.test.mjs'],
    );
    assert.deepEqual(display.task.scope, ['src/c.mjs', 'tests/c.test.mjs']);
    for (const doc of [
      JSON.parse(display.resumeContext).contracts[0].content,
      JSON.parse(display.context).documents.find(
        (d: {name: string}) => d.name === 'design.md',
      ).content,
    ]) {
      assert.ok(doc.includes('Mode = "in" | "out"'));
      assert.ok(doc.includes('listAccounts() -> Account[]'));
      assert.ok(!doc.includes('privateFixture()'));
    }
    await checkNewModule(display, targetWs, scratch);

    // 5. P0-2: Checking an indented subtask AND uppercase [X] MUST NOT drift frozenExecution.fingerprint
    const checkedSub = service.markTaskChecked({
      workspacePath: targetWs,
      changeId,
      taskCode: '1.2.1.1',
    });
    assert.equal(checkedSub.updated, true);
    assert.match(
      readFileSync(tasksFile, 'utf8'),
      / {2}- \[x\] \*\*1\.2\.1\.1\*\*/,
    );
    const afterSubFrozen = frozenExecution(
      service.getWorkflow(wf.id),
      taskA.id,
      ['src/a.mjs', 'tests/a.test.mjs'],
      'node --test tests/a.test.mjs',
    );
    assert.equal(afterSubFrozen.fingerprint, beforeFrozen.fingerprint);

    // Also verify uppercase [X] checkbox produces identical fingerprint
    const upperTasks = readFileSync(tasksFile, 'utf8').replace(
      '  - [x] **1.2.1.1**',
      '  - [X] **1.2.1.1**',
    );
    const wfBeforeUpper = service.getWorkflow(wf.id);
    const stagedUpper = service.store.save({
      ...wfBeforeUpper,
      pendingReceipt: {
        runId: 'upper-x-check',
        updates: [
          {relPath: `docs/changes/${changeId}/tasks.md`, content: upperTasks},
        ],
      },
    });
    const wfAfterUpper = service.getWorkflow(stagedUpper.id);
    assert.equal(wfAfterUpper.integrity?.ok, true);
    assert.match(
      readFileSync(tasksFile, 'utf8'),
      / {2}- \[X\] \*\*1\.2\.1\.1\*\*/,
    );
    const afterUpperFrozen = frozenExecution(
      wfAfterUpper,
      taskA.id,
      ['src/a.mjs', 'tests/a.test.mjs'],
      'node --test tests/a.test.mjs',
    );
    assert.equal(afterUpperFrozen.fingerprint, beforeFrozen.fingerprint);
    const rootSpec = join(changeDir, 'spec.md');
    const documents: {name: string; content: string}[] = JSON.parse(
      beforeFrozen.context,
    ).documents;
    const excerpt = documents.find(d => d.name === 'design.md')!.content;
    assert.ok(excerpt.includes('createFrame() -> Frame[]'));
    assert.ok(excerpt.includes('Frame = { mode: Mode, prior?: Frame }'));
    assert.ok(excerpt.includes('Mode = "in" | "out"'));
    assert.ok(excerpt.includes('FrameError = { code: "RANGE" }'));
    assert.doesNotMatch(excerpt, /Account =|Mode = "old"|\uFFFD/);
    assert.ok(Buffer.byteLength(excerpt) <= 9000);
    const resumed = JSON.parse(beforeFrozen.resumeContext);
    assert.equal(resumed.card, beforeFrozen.card);
    assert.ok(resumed.contracts[0].content.includes('Mode = "in" | "out"'));
    assert.doesNotMatch(resumed.contracts[0].content, /Account =|Mode = "old"/);
    assert.deepEqual(
      documents.filter(d => d.name === 'spec.md'),
      [{name: 'spec.md', content: readFileSync(rootSpec, 'utf8')}],
    );
    writeFileSync(rootSpec, 'New text outside the frozen snapshot.');
    assert.throws(
      () =>
        frozenExecution(
          wfAfterUpper,
          taskA.id,
          ['src/a.mjs', 'tests/a.test.mjs'],
          'node --test tests/a.test.mjs',
        ),
      /Frozen input changed: .*\/spec\.md/,
    );
  } finally {
    db.close();
    await rm(scratch, {recursive: true, force: true});
  }
});
