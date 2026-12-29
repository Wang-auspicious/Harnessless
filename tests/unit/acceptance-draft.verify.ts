import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {turnHostPermission} from '../../src/main/session/project-operation-permission.ts';
import {
  draftDiagnostic,
  planReferences,
  preflightDraft,
} from '../../src/main/spec-workflow/acceptance-draft.ts';
import {
  draftAuthorScope,
  draftCorrection,
  draftInputs,
  nextDraftDocument,
} from '../../src/main/spec-workflow/draft-document-gate.ts';
import {
  reviewDocuments,
  taskReviewDocuments,
  requirementDigest,
  currentSpecificationApproved,
} from '../../src/main/spec-workflow/change-package-documents.ts';
import {taskCardUpdates} from '../../src/main/spec-workflow/task-plan.ts';
import {requiredAcceptance} from '../../src/main/spec-workflow/review-scope.ts';
import {sha256Canonical} from '../../src/main/core/canonical-json.ts';

test('draft rejection survives restart and only corrected QA coverage can advance without sign-off', async () => {
  const root = mkdtempSync(join(tmpdir(), 'qa-draft-'));
  const project = join(root, 'project');
  mkdirSync(project);
  const open = () =>
    new ForgeRuntime({dataDir: join(root, 'state'), seedDemoOnEmpty: false});
  let host = open();
  try {
    const {session} = await host.master.onboardFolder({folderPath: project});
    const service = () => host.master.specWorkflows;
    const original = await service().startWorkflow({
      workspacePath: project,
      repoId: session.repoId,
      changeId: 'demo',
      rawRequest: 'Show result\nSave history',
    });
    const dir = join(project, 'docs/changes/demo');
    mkdirSync(join(dir, 'tasks'), {recursive: true});
    writeFileSync(join(dir, 'prd.md'), 'Show result and save history');
    const baseline = reviewDocuments(original);
    const w = service().store.save({
      ...original,
      generatedFiles: baseline.map(d => d.file),
      humanConfirmed: false,
      reviewRounds: [
        {
          round: 1,
          reviewStage: 'spec',
          outcome: 'approved',
          specDigest: sha256Canonical(baseline),
          requirementDigest: requirementDigest(original),
          startedAt: original.createdAt,
          completedAt: original.createdAt,
          groupId: 'review',
          threadId: 'review',
          participants: [],
          replies: [],
          crossVendor: false,
          blockingCount: 0,
          advisoryCount: 0,
        },
      ],
      critiqueFindings: [
        {
          id: 'CRIT-R1-2',
          severity: 'required',
          status: 'open',
          authorBotId: 'independent-critic',
          authorBotName: 'critic',
          modelLabel: 'review',
          targetDoc: 'prd.md',
          summary: 'browser',
          citation: null,
          round: 1,
          resolution: null,
          createdAt: original.createdAt,
          contract: {
            requirement: 'REQ-01',
            category: 'verification',
            owner: 'qa-visual-verifier',
            fix: 'screenshot',
            evidence: 'browser',
            counterexample: 'overflow',
            impact: 'hidden',
            reason: 'layout',
            closure: 'png',
          },
        },
      ],
    });
    writeFileSync(
      join(dir, 'tasks.md'),
      '- [ ] **T1** Show result <!-- id:T1 deps:- owner:core-builder scope:src/app.ts,tests/show.test.ts req:REQ-01,REQ-02 spec:tasks/T1.md verify:node --test -->',
    );
    const large = '文'.repeat(32_000);
    writeFileSync(join(dir, 'tasks/T1.md'), large);
    writeFileSync(join(dir, 'test.md'), large);
    assert.throws(() => reviewDocuments(w), /192,000/);
    assert.ok(currentSpecificationApproved(w));
    assert.deepEqual(
      draftInputs(w, 'docs/changes/demo/test.md').map(d => d.file),
      [
        'docs/changes/demo/prd.md',
        'docs/changes/demo/tasks.md',
        'docs/changes/demo/tasks/T1.md',
      ],
    );
    writeFileSync(join(dir, 'tasks/T1.md'), 'T1 CRIT-R1-2 REQ-01 REQ-02');
    writeFileSync(join(dir, 'design.md'), 'save(record) returns void');
    mkdirSync(join(dir, 'specs', 'history'), {recursive: true});
    writeFileSync(
      join(dir, 'specs/history/spec.md'),
      'save(record) reports write failures',
    );
    assert.deepEqual(
      draftInputs(
        {...w, status: 'changes_requested'},
        'docs/changes/demo/prd.md',
      )
        .map(d => d.content)
        .sort(),
      ['save(record) reports write failures', 'save(record) returns void'],
    );
    rmSync(join(dir, 'design.md'));
    rmSync(join(dir, 'specs/history/spec.md'));
    const cases = {'AC-01': 'shows result', 'AC-02': 'stores history'};
    const suite = {
      framework: 'playwright',
      level: 'acceptance',
      files: ['tests/show.spec.ts'],
      acceptanceCases: cases,
    };
    const plan = {
      criteria: Object.keys(cases).map((id, i) => ({
        id,
        requirementId: 'REQ-0' + (i + 1),
        taskId: 'T1',
        kind: 'ui',
        condition: cases[id as keyof typeof cases],
        required: true,
      })),
      policy: {
        schemaVersion: 2,
        integrationGroups: [],
        tasks: {'Browser/Show': suite},
      },
    };
    const publish = (value: unknown) =>
      writeFileSync(
        join(dir, 'test.md'),
        'AC-01 CRIT-R1-2 REQ-01 T1 shows result\n```acceptance-plan\n' +
          JSON.stringify(value) +
          '\n```',
      );
    const args = {
      workflowId: w.id,
      action: 'revise',
      acceptancePlan: {fromTest: true},
    };
    const permission = (enabled: boolean) =>
      turnHostPermission(
        host.store,
        session,
        true,
        undefined,
        undefined,
        undefined,
        {
          workflows: () => service().store.list(project),
          enabled: () => enabled,
        },
      );
    const tool = 'spec_workflow_run';
    assert.ok(!permission(false).consume(tool, args));
    assert.ok(!permission(true).consume(tool, {...args, workflowId: 'other'}));
    assert.ok(!permission(true).consume(tool, {...args, confirmSpec: true}));
    const check = () =>
      preflightDraft(
        host.store,
        service().getWorkflow(w.id),
        args.acceptancePlan,
      );
    const register = () =>
      service().reviseWorkflow(w.id, {acceptancePlan: args.acceptancePlan});
    const testFile = 'docs/changes/demo/test.md';
    const upstream = draftInputs(w, testFile);
    assert.deepEqual(
      planReferences(w, upstream).tasks.map(t => [t.taskId, t.requirements]),
      [['T1', ['REQ-01', 'REQ-02']]],
    );
    const candidate = {
      file: testFile,
      content:
        'AC-01 CRIT-R1-2 REQ-01 T1 shows result\n```acceptance-plan\n' +
        JSON.stringify(plan) +
        '\n```',
    };
    assert.equal(draftDiagnostic(w, [...upstream, candidate]), undefined);
    const invalidBlock = (content: string) =>
      draftDiagnostic(w, [...upstream, {...candidate, content}]);
    const row = 'AC-01 CRIT-R1-2 REQ-01 T1 shows result';
    const summary = 'AC-02 保存历史，`CRIT-R1-2` 对应 AC-01，REQ-01，T1';
    const ambiguous = (text: string) =>
      invalidBlock(candidate.content.replace(row, text));
    const conflicted = candidate.content.replace(row, row + ' 与 AC-02');
    writeFileSync(join(dir, 'test.md'), conflicted);
    assert.throws(register, /REQUIRED_TRACE/);
    assert.equal(service().getWorkflow(w.id).acceptancePlan, undefined);
    const conflict = ambiguous(summary);
    const badCondition = invalidBlock(
      conflicted.replace('"condition":"shows result"', '"condition":""'),
    );
    assert.equal(badCondition?.errorCode, 'INVALID_MAPPING');
    assert.deepEqual(badCondition?.missingRequiredIds, ['CRIT-R1-2']);
    assert.ok(!badCondition?.narrativeOnly);
    const embedded = candidate.content
      .replace(row, 'See the registered cases.')
      .replace(
        '"condition":"shows result"',
        '"condition":"see CRIT-R1-2 REQ-01 T1 in the report"',
      );
    assert.equal(invalidBlock(embedded)?.errorCode, 'REQUIRED_TRACE');
    const legacy = {...w, humanConfirmed: true, acceptancePlan: plan};
    assert.equal(
      requiredAcceptance(legacy, [
        ...upstream,
        {...candidate, content: conflicted},
      ])[0]?.test,
      'AC-01',
    );
    assert.deepEqual(conflict?.requiredRows, [
      {
        id: 'CRIT-R1-2',
        requirement: 'REQ-01',
        task: 'T1',
        reason: 'ambiguous',
        references: [{line: 1, acs: ['AC-02', 'AC-01']}],
        candidates: [
          {
            id: 'AC-01',
            cases: [{suite: 'Browser/Show', title: 'shows result'}],
          },
        ],
      },
    ]);
    assert.equal(conflict?.errorCode, 'REQUIRED_TRACE');
    assert.deepEqual(conflict?.missingRequiredIds, ['CRIT-R1-2']);
    const mappingOnly = (issues: string[]) =>
      draftCorrection(w, testFile, conflicted, issues)?.narrativeOnly;
    assert.equal(mappingOnly([JSON.stringify(conflict)]), true);
    assert.ok(!mappingOnly([JSON.stringify(conflict), 'MISSING_HEADER']));
    const extra = {...w.critiqueFindings[0]!, id: 'CRIT-R1-3'};
    const more = {...w, critiqueFindings: [...w.critiqueFindings, extra]};
    const withoutCard = draftDiagnostic(more, [...upstream, candidate]);
    assert.deepEqual(withoutCard?.missingRequiredIds, [extra.id]);
    assert.ok(!mappingOnly([JSON.stringify(withoutCard)]));
    const both = draftDiagnostic(more, [
      ...upstream,
      {...candidate, content: conflicted},
    ]);
    assert.deepEqual(both?.missingRequiredIds, ['CRIT-R1-2', extra.id]);
    assert.ok(!mappingOnly([JSON.stringify(both)]));
    assert.equal(ambiguous(row + ' 与 AC-02')?.errorCode, 'REQUIRED_TRACE');
    assert.equal(ambiguous(row + '\n' + row), undefined);
    assert.equal(
      ambiguous(row + '\n' + row.replace('AC-01', 'AC-02'))?.errorCode,
      'REQUIRED_TRACE',
    );
    assert.equal(
      ambiguous(row.replace('T1', 'T11'))?.errorCode,
      'REQUIRED_TRACE',
    );
    assert.equal(
      ambiguous(row.replace('REQ-01', 'REQ-010'))?.errorCode,
      'REQUIRED_TRACE',
    );
    assert.equal(
      ambiguous('AC-02 保存历史\n' + row + '\n同样检查 AC-01 与 AC-02'),
      undefined,
    );
    assert.equal(
      ambiguous(row.replace('AC-01', 'AC-02'))?.errorCode,
      'INCOMPLETE_COVERAGE',
    );
    const mixed = invalidBlock(
      candidate.content.replace(
        JSON.stringify(plan),
        JSON.stringify({
          ...plan,
          policy: {
            ...plan.policy,
            tasks: {
              ...plan.policy.tasks,
              'Server/Entry': {
                ...suite,
                framework: 'node',
                level: 'unit',
                files: ['tests/server.test.mjs'],
              },
            },
          },
        }),
      ),
    );
    assert.deepEqual(mixed?.invalidMappings, [
      {
        field: 'policy.tasks.Server/Entry.acceptanceCases.AC-01',
        ac: 'AC-01',
        framework: 'node',
        title: 'shows result',
        reason: 'ui_requires_playwright',
      },
      {
        field: 'policy.tasks.Server/Entry.acceptanceCases.AC-02',
        ac: 'AC-02',
        framework: 'node',
        title: 'stores history',
        reason: 'ui_requires_playwright',
      },
    ]);
    const optionalOnly = candidate.content.replace(
      JSON.stringify(plan),
      JSON.stringify({
        ...plan,
        criteria: [plan.criteria[0], {...plan.criteria[1], required: false}],
      }),
    );
    const gap = invalidBlock(optionalOnly);
    assert.deepEqual(gap?.optionalOnly, [
      {id: 'AC-02', requirementId: 'REQ-02', taskId: 'T1'},
    ]);
    const errors = [JSON.stringify(gap)];
    assert.deepEqual(
      draftCorrection(w, testFile, optionalOnly, errors, [
        JSON.stringify(invalidBlock(candidate.content.slice(0, -3))),
      ])?.issues,
      ['INCOMPLETE_COVERAGE'],
    );
    assert.equal(
      draftCorrection(w, testFile, optionalOnly, errors, errors),
      undefined,
    );
    const stale = draftDiagnostic(w, [
      ...upstream.filter(d => !d.file.endsWith('/prd.md')),
      candidate,
    ]);
    assert.equal(stale?.errorCode, 'UPSTREAM_CHANGED');
    assert.equal(
      draftCorrection(w, testFile, candidate.content, [JSON.stringify(stale)]),
      undefined,
    );
    assert.equal(
      invalidBlock(candidate.content.slice(0, -3))?.errorCode,
      'UNCLOSED_PLAN',
    );
    assert.equal(
      invalidBlock(candidate.content + '\n' + candidate.content)?.errorCode,
      'MULTIPLE_PLANS',
    );
    assert.match(
      String(
        invalidBlock(candidate.content.replace('}\n```', '\n```'))
          ?.suggestedRepair,
      ),
      /JSON/,
    );
    assert.equal(
      draftDiagnostic(w, [
        ...upstream,
        {
          ...candidate,
          content: candidate.content.replace('"taskId":"T1"', '"taskId":"T2"'),
        },
      ])?.errorCode,
      'INVALID_TASK',
    );
    publish({...plan, criteria: plan.criteria.slice(0, 1)});
    assert.throws(check, /missingRequirementIds.*REQ-02/);
    assert.throws(register, /missingRequirementIds.*REQ-02/);
    assert.deepEqual(
      service().getWorkflow(w.id),
      JSON.parse(JSON.stringify(w)),
    );
    await host.stop();
    host = open();
    assert.throws(check, /REPAIR_REQUIRED/);
    const badSuite = (fields: object) => ({
      ...plan,
      policy: {...plan.policy, tasks: {'Browser/Show': {...suite, ...fields}}},
    });
    const badCase = (fields: object) => ({
      ...plan,
      criteria: [{...plan.criteria[0], ...fields}, plan.criteria[1]],
    });
    for (const [data, error] of [
      [badCase({id: 'AC-ID'}), /INVALID_AC/],
      [badCase({requirementId: 'REQ-99'}), /INVALID_REQUIREMENT/],
      [badCase({taskId: 'T2'}), /INVALID_TASK/],
      [
        badSuite({framework: 'node'}),
        /missingConfiguration.*playwright.*affected.*AC-.*Browser\/Show.*node/,
      ],
      [
        badSuite({acceptanceCases: {'AC-02': 'stores history'}}),
        /missingRequiredIds.*CRIT-R1-2/,
      ],
      [badSuite({command: 'curl example.org'}), /UNSUPPORTED_FIELD/],
      [badSuite({files: ['../external.ts']}), /invalid or duplicate test path/],
    ] as const) {
      publish(data);
      assert.throws(check, error);
      assert.throws(register, error);
      assert.ok(!permission(true).consume(tool, args));
    }
    publish(badCase({id: 'ac01', taskId: 'T1'}));
    assert.deepEqual(check(), plan);
    publish(plan);
    const pendingReview = () =>
      preflightDraft(
        host.store,
        {
          ...w,
          reviewRounds: w.reviewRounds.map(r => ({
            ...r,
            outcome: 'changes_requested' as const,
          })),
        },
        args.acceptancePlan,
      );
    assert.throws(pendingReview, /UPSTREAM_CHANGED/);
    assert.throws(pendingReview, /UPSTREAM_CHANGED/);
    assert.deepEqual(check(), plan);
    assert.ok(permission(true).consume(tool, args));
    const updated = register();
    assert.deepEqual(updated.acceptancePlan, plan);
    assert.equal(updated.humanConfirmed, false);
    assert.ok(currentSpecificationApproved(updated));
    assert.throws(() => service().freezeWorkflow(w.id));
    const mapped = badSuite({files: ['tests/show.test.ts']});
    publish(mapped);
    assert.throws(register, /CONTRACT_CHANGE/);
    service().store.save({
      ...updated,
      status: 'changes_requested',
      reviewRounds: [
        ...updated.reviewRounds,
        {
          ...updated.reviewRounds[0]!,
          round: 2,
          reviewStage: 'tasks_and_test',
          outcome: 'changes_requested',
          blockingCount: 1,
        },
      ],
      critiqueFindings: [
        ...updated.critiqueFindings,
        {
          ...updated.critiqueFindings[0]!,
          round: 2,
          id: 'CRIT-R2-1',
          targetDoc: 'docs/changes/demo/test.md#L2',
          severity: 'blocking',
        },
      ],
    });
    publish({
      ...mapped,
      criteria: badCase({condition: 'skip the result'}).criteria,
    });
    assert.throws(register, /CONTRACT_CHANGE.*shows result/);
    publish(badSuite({files: ['tests/other.test.ts']}));
    assert.throws(register, /CONTRACT_CHANGE/);
    publish(mapped);
    const corrected = register();
    assert.deepEqual(corrected.acceptancePlan, mapped);
    assert.equal(corrected.humanConfirmed, false);
    assert.ok(currentSpecificationApproved(corrected));
    service().store.save({
      ...corrected,
      reviewRounds: [
        ...corrected.reviewRounds,
        {...updated.reviewRounds[0]!, round: 3},
      ],
    });
    const extended = {
      ...badSuite({
        files: ['tests/show.test.ts'],
        acceptanceCases: {...cases, 'AC-03': 'shows the saved result'},
      }),
      criteria: [
        ...plan.criteria,
        {
          id: 'AC-03',
          taskId: 'T1',
          requirementId: 'REQ-02',
          sourceIds: ['S2.1'],
          kind: 'ui',
          condition: 'The saved result is visible after reload.',
          required: true,
        },
      ],
    };
    publish(extended);
    assert.deepEqual(register().acceptancePlan, extended);
    publish(mapped);
    assert.throws(register, /CONTRACT_CHANGE.*AC-03/);
    service().store.save({
      ...updated,
      status: 'frozen',
      freezeManifest: {
        frozenAt: w.createdAt,
        reviewRound: 2,
        changeDir: dir,
        consistencySummary: 'ok',
        files: [],
      },
    });
    assert.ok(!permission(true).consume(tool, args));
    assert.throws(register, /unapproved draft/);
    assert.throws(
      () => service().checkRequiredDelivery(project, 'head', new Set()),
      /REQUIRED/,
    );

    writeFileSync(join(dir, 'proposal.md'), 'Display saved results.');
    writeFileSync(join(dir, 'spec.md'), 'Show the result after saving.');
    const specs = reviewDocuments(w, file =>
      /\/(?:proposal|prd|spec)\.md$/.test(file),
    );
    const draft = {
      ...more,
      modules: [],
      reviewRounds: w.reviewRounds.map(r => ({
        ...r,
        specDigest: sha256Canonical(specs),
      })),
    };
    const task =
      '- [ ] **T1** Show result <!-- id:T1 deps:- owner:core-builder scope:src/app.ts,tests/show.test.ts req:REQ-01,REQ-02 spec:tasks/T1.md verify:node --test tests/show.test.ts -->';
    writeFileSync(join(dir, 'tasks.md'), task);
    const missingOwner = nextDraftDocument(draft);
    assert.equal(missingOwner.file, 'tasks.md');
    assert.equal(missingOwner.botId, 'architect-lead');
    assert.match(missingOwner.issues?.join(' ') ?? '', /CRIT-R1-3/);
    assert.ok(!draftAuthorScope(draft, 'qa-visual-verifier', [testFile]));
    writeFileSync(
      join(dir, 'tasks.md'),
      task + '\n  - CRIT-R1-3 Show saved results.',
    );
    assert.equal(nextDraftDocument(draft).file, 'tasks/T1.md');
    writeFileSync(
      join(dir, 'tasks/T1.md'),
      'T1 CRIT-R1-2 CRIT-R1-3 REQ-01 REQ-02',
    );
    assert.equal(nextDraftDocument(draft).reviewStage, 'tasks_and_test');
    assert.ok(draftAuthorScope(draft, 'qa-visual-verifier', [testFile]));
  } finally {
    await host.stop();
    rmSync(root, {force: true, recursive: true});
  }
});

test('derived task cards do not double-count against the 192,000 byte task/test stage budget', () => {
  const root = mkdtempSync(join(tmpdir(), 'derived-cards-budget-'));
  try {
    const dir = join(root, 'docs/changes/big');
    mkdirSync(join(dir, 'tasks'), {recursive: true});
    const pad = '史'.repeat(25_000); // 75,000 UTF-8 bytes
    writeFileSync(join(dir, 'proposal.md'), '提案\n');
    writeFileSync(join(dir, 'prd.md'), '需求'.repeat(4_000));
    writeFileSync(join(dir, 'design.md'), pad);
    writeFileSync(join(dir, 'spec.md'), pad);
    const taskLines = [
      '---',
      'id: big-tasks',
      'project: demo',
      'type: tasks',
      'version: 1.0.0',
      'status: draft',
      '---',
      '',
      '<!-- stage: S1 | name: 阶段一 | gate: C1 -->',
      '## CP-1 阶段一',
      '',
    ];
    for (let i = 1; i <= 60; i++) {
      const id = `1.1.${i}`;
      taskLines.push(
        `- [ ] **Task ${id}** 构建模块 ${i} <!-- id:${id} parent:- deps:- owner:core-builder verifier:qa-visual-verifier scope:src/m${i}.ts,tests/m${i}.test.ts req:REQ-01 spec:tasks/Task-${id}.md cp:cp-${id} verify:node --test tests/m${i}.test.ts -->`,
        `  - 实现模块 ${i} 核心逻辑并输出结果。`,
        `  - 验收：断言模块 ${i} 输出与预期一致。`,
      );
    }
    const tasksMd = taskLines.join('\n') + '\n';
    writeFileSync(join(dir, 'tasks.md'), tasksMd);
    const updates = taskCardUpdates(tasksMd, 'big');
    assert.ok(updates.length >= 60);
    for (const u of updates) {
      writeFileSync(join(dir, u.file), u.content);
    }
    const wf = {workspacePath: root, changeId: 'big'} as Parameters<
      typeof draftInputs
    >[0];
    const allDocs = reviewDocuments(wf);
    const trimmed = taskReviewDocuments(allDocs, 'docs/changes/big/');
    assert.ok(trimmed.some(d => d.file === 'docs/changes/big/tasks.md'));
    assert.ok(
      !trimmed.some(d => d.file.startsWith('docs/changes/big/tasks/Task-')),
    );
    const inputsForTest = draftInputs(wf, 'docs/changes/big/test.md');
    assert.ok(inputsForTest.some(d => d.file === 'docs/changes/big/prd.md'));
    assert.ok(inputsForTest.some(d => d.file === 'docs/changes/big/tasks.md'));
    assert.ok(
      !inputsForTest.some(d =>
        d.file.startsWith('docs/changes/big/tasks/Task-'),
      ),
    );
  } finally {
    rmSync(root, {force: true, recursive: true});
  }
});
