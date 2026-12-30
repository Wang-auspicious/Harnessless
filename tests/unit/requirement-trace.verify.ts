import {
  acceptanceRevision,
  inheritDraftCoverage,
  acceptancePlanBlock,
  acceptanceResolutions,
  draftDiagnostic,
  disputedChecks,
} from '../../src/main/spec-workflow/acceptance-draft.ts';
import {sha256Canonical} from '../../src/main/core/canonical-json.ts';
import {
  acceptanceReviewDigest,
  isSpecificationFile,
  requirementDigest,
  reviewDocuments,
} from '../../src/main/spec-workflow/change-package-documents.ts';
import {
  createDocAnnotation,
  recordAnnotationReview,
} from '../../src/main/spec-workflow/doc-review-annotations.ts';
import {
  bindInput,
  requestedDelivery,
  repairConfirmation,
} from '../../src/main/spec-workflow/user-input.ts';
import {
  checkDraftDocument,
  draftCorrection,
  draftWriteConflict,
} from '../../src/main/spec-workflow/draft-document-gate.ts';
import {
  readSourceCheck,
  reviewToken,
  sourceReviewMap,
} from '../../src/main/spec-workflow/source-review.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {existingChange} from './existing-change.ts';
import {reviewedDraftRecovery} from '../../src/main/spec-workflow/draft-restart.ts';
import type {SpecReviewRound} from '../../src/shared/spec-workflow.ts';
import {pendingHumanCount} from '../../src/main/session/pending-human-count.ts';
import {beginWorkflowScope} from '../../src/main/session/workflow-scope.ts';
import {
  extractAtoms,
  normalizeSourceLabels,
  requireTrace,
  traceInputs,
  workerObligations,
} from '../../src/main/spec-workflow/requirement-trace.ts';

test('source decisions, atomic coverage and evidence are bound to the original post and its approved mapping', async () => {
  const root = mkdtempSync(join(tmpdir(), 'source-trace-'));
  const workspacePath = join(root, 'workspace');
  mkdirSync(workspacePath);
  const host = new ForgeRuntime({
    dataDir: join(root, 'state'),
    seedDemoOnEmpty: false,
  });
  try {
    const {session} = await host.master.onboardFolder({
      folderPath: workspacePath,
    });
    const service = host.master.specWorkflows;
    const channelId = host.master.collab.getPrimaryChannelId(session.id);
    const post = async (content: string) => ({
      sessionId: session.id,
      channelId,
      messageId: (
        await host.master.collab.postToChannel(session.id, {
          channelId,
          content,
          allowCli: false,
        })
      ).post.id,
    });
    const text =
      'Must reserve approximately 20% of slots.\nNever export or log messages.\nSend an email.';
    const original = await service.startWorkflow({
      workspacePath,
      changeId: 'audit',
      repoId: session.repoId,
      rawRequest: 'Reserve',
      sourcePost: await post(text),
    });
    const journal = host.master.sessionRunner.journalStore;
    const decision = journal.upsertStreamItem({
      sessionId: session.id,
      channelId,
      turnId: 'technical-review',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: 'repair',
      status: 'pending',
      payload: {
        workflowId: original.id,
        repairRound: 3,
        question: '已修订 2 次，是否再修订一次？',
        options: [{id: 'repair-once', label: '追加一次定向修订与复评'}],
      },
    });
    journal.resolveDecisionEntry(session.id, decision.entryId, {
      optionId: 'repair-once',
    });
    const textChoice =
      '决策确认：追加一次定向修订与复评\n问题：已修订 2 次，是否再修订一次？';
    const confirmation = await post(textChoice);
    const choice = (input: string) =>
      repairConfirmation(
        service.store.db,
        session.id,
        channelId,
        input,
        confirmation.messageId,
      );
    assert.deepEqual(choice(textChoice), {
      workflowId: original.id,
      round: 3,
      choice: 'repair-once',
    });
    assert.equal(choice(textChoice + '\n补充说明：先别改'), undefined);
    assert.equal(
      service.recordUserInput(original.id, confirmation).userInput?.digest,
      original.userInput?.digest,
    );
    const repeated = await post(textChoice);
    assert.equal(
      repairConfirmation(
        service.store.db,
        session.id,
        channelId,
        textChoice,
        repeated.messageId,
      ),
      undefined,
    );
    const next = service.recordUserInput(
      original.id,
      await post('Remove email from scope.'),
    );
    const lines = [
      'S1.1 REQ-01 must reserve approximately 20% of slots',
      'S1.2 REQ-01 prohibit export messages',
      'S1.2 REQ-01 prohibit log messages',
      'S1.3 excluded S2.1 email removed by user',
      'S2.1 context exclusion of email',
    ].join('\n');
    const prd = (raw: string) =>
      [
        'REQ-01 Reserve slots and protect user messages.',
        '```source-map',
        raw,
        '```',
      ].join('\n');
    for (const malformed of [
      '',
      prd(lines) + '\n' + prd(lines),
      prd(lines) + '\n```source-map',
    ]) {
      const result = extractAtoms(next, malformed);
      assert.deepEqual(
        result.issues.map(i => i.code),
        ['SOURCE_MAP'],
      );
      assert.equal(result.atoms.length, 0);
    }
    const labels = {
      ...next,
      userInput: undefined,
      rawRequest: '## Display\n## Must save entries\n## Limit 30',
    };
    const draft = prd(lines)
      .replace('```source-map', '```text')
      .replace('must reserve', 'must: reserve')
      .replaceAll('\n', '\r\n');
    assert.deepEqual(extractAtoms(next, draft).atoms, []);
    assert.equal(
      normalizeSourceLabels(next, draft),
      prd(lines).replaceAll('\n', '\r\n'),
    );
    const incomplete = draft.replace(/S1\.3 [^\r]+\r\n/, '');
    const ambiguous = draft + '\r\n```text\r\nexample\r\n```';
    assert.equal(normalizeSourceLabels(next, incomplete), incomplete);
    assert.equal(normalizeSourceLabels(next, ambiguous), ambiguous);
    const file = 'docs/changes/audit/prd.md';
    const bulk = {
      ...next,
      rawRequest: Array.from({length: 25}, (_, i) => '保留记录 ' + i).join(
        '\n',
      ),
      userInput: undefined,
    };
    const bound = {
      ...bulk,
      userInput: bindInput(host.store.db, bulk, await post(bulk.rawRequest)),
    };
    const ids = bulk.rawRequest.split('\n').map((_, i) => 'S1.' + (i + 1));
    const malformedRows = [
      ...ids.map(id => id + ' REQ-01 must:保留记录'),
      'S1.25 REQ-01 context 插入的标题',
    ].join('\n');
    const rejectedMap = prd(malformedRows);
    const indexFailures = checkDraftDocument(
      file,
      rejectedMap,
      undefined,
      bound,
    ).filter(line => line.startsWith('ATOM_SCHEMA'));
    assert.deepEqual(
      indexFailures.map(line => line.match(/S\d+\.\d+/g)),
      [ids, ['S1.25']],
    );
    const afterFenceRepair = draftCorrection(
      bound,
      file,
      rejectedMap.replace('```source-map', '```text'),
      ['SOURCE_MAP'],
    )?.sourceMap?.afterSyntaxFix;
    assert.deepEqual(
      afterFenceRepair?.map(([code, source]) => [
        code,
        source?.match(/S\d+\.\d+/g),
      ]),
      [
        ['ATOM_SCHEMA', ids],
        ['ATOM_SCHEMA', ['S1.25']],
      ],
    );
    assert.equal(normalizeSourceLabels(bound, rejectedMap), rejectedMap);
    const typed = ids.map((id, i) => id + ' REQ-01 must:storage 保留记录 ' + i);
    assert.deepEqual(extractAtoms(bound, prd(typed.join('\n'))).issues, []);
    assert.equal(
      draftCorrection(
        bound,
        file,
        prd(malformedRows + '\nS1.2 conflict 需要人选择'),
        indexFailures,
      ),
      undefined,
    );
    const mapErrors = extractAtoms(next, incomplete).issues.map(i => i.code);
    assert.deepEqual(
      draftCorrection(next, file, incomplete, mapErrors)?.sourceMap
        ?.afterSyntaxFix,
      [['SOURCE_OMISSION', 'S1.3', 'S1.3']],
    );
    assert.equal(
      draftCorrection(next, file, incomplete, mapErrors, mapErrors),
      undefined,
    );
    assert.equal(
      draftCorrection(
        next,
        file,
        draft.replace('context exclusion', 'conflict exclusion'),
        mapErrors,
      ),
      undefined,
    );
    assert.deepEqual(
      draftCorrection(
        next,
        file,
        incomplete.replace('```text', '```source-map').replace('must:', 'must'),
        ['SOURCE_OMISSION S1.3'],
        mapErrors,
      )?.issues,
      ['SOURCE_OMISSION'],
    );
    const marked = prd(
      'S1.1 REQ-01 context label\nS1.2 REQ-01 context label\nS1.3 REQ-01 context label',
    );
    assert.equal(
      normalizeSourceLabels(labels, marked),
      marked.replace('S1.1 REQ-01 context', 'S1.1 context'),
    );
    const categories = {
      ...labels,
      rawRequest:
        '一、界面与交互\n\n1. 按钮需要可用。\n二、禁止清空\n1. 保留原记录\n三、清空数据',
    };
    const index = prd(
      'S1.1 REQ-01 context heading\nS1.3 REQ-01 must 按钮可用\nS1.4 REQ-01 context restriction\nS1.6 REQ-01 context label',
    );
    assert.equal(
      normalizeSourceLabels(categories, index),
      index.replace('S1.1 REQ-01 context', 'S1.1 context'),
    );
    const codes = (raw: string) =>
      extractAtoms(next, prd(raw)).issues.map(i => i.code);
    assert.ok(codes(lines.replace('20%', '30%')).includes('SOURCE_NUMBER'));
    assert.ok(
      codes(lines.replace('must reserve', 'should reserve')).includes(
        'WEAKENED_MODALITY',
      ),
    );
    assert.ok(
      codes(lines.replaceAll('prohibit', 'must')).includes('LOST_PROHIBITION'),
    );
    assert.ok(
      codes(lines.replace('S2.1 email', 'S1.1 email')).includes(
        'UNAPPROVED_EXCEPTION',
      ),
    );
    assert.ok(
      codes(lines.split('\n').slice(1).join('\n')).includes('SOURCE_OMISSION'),
    );
    assert.ok(
      codes(lines.replace('context exclusion', 'conflict exclusion')).includes(
        'SOURCE_CONFLICT',
      ),
    );
    assert.deepEqual(codes(lines), []);
    assert.deepEqual(
      extractAtoms(next, prd(lines.replace('must reserve', 'SHALL reserve')))
        .atoms,
      extractAtoms(next, prd(lines)).atoms,
    );
    assert.ok(
      codes(lines.replace('REQ-01 must', 'must')).includes('ATOM_SCHEMA'),
    );
    const second = {...next.requirements[0]!, reqId: 'REQ-02'};
    const split = {...next, requirements: [...next.requirements, second]};
    assert.deepEqual(
      extractAtoms(split, prd(lines)).issues.map(i => [i.code, i.source]),
      [['MISSING_SOURCE_LINK', 'REQ-02']],
    );
    const multi = (v: string) =>
      extractAtoms(
        {...next, requirements: [...next.requirements, second]},
        prd(lines.replace('REQ-01 must', v)),
      );
    const paired = multi('REQ-01, REQ-02 must');
    assert.deepEqual(paired.issues, []);
    assert.deepEqual(
      paired.atoms.map(a => a.requirement),
      ['REQ-01', 'REQ-02', 'REQ-01', 'REQ-01'],
    );
    assert.ok(
      multi('REQ-01, REQ-01 must').issues.some(
        i => i.code === 'DUPLICATE_SOURCE',
      ),
    );
    assert.ok(
      multi('REQ-01, REQ-99 must').issues.some(i => i.code === 'ATOM_SCHEMA'),
    );
    assert.deepEqual(codes(lines.replaceAll('prohibit', 'must prohibit')), []);
    const map = (sourceIds: string[]) => ({
      ...next,
      acceptancePlan: {
        criteria: [
          {
            id: 'AC-01',
            requirementId: 'REQ-01',
            taskId: 'T1',
            kind: 'functional',
            required: true,
            condition: 'Check reservation and absence of export and logging',
            sourceIds,
          },
        ],
        policy: {
          schemaVersion: 2,
          tasks: {
            'Queue/Privacy': {
              framework: 'node',
              level: 'unit',
              files: ['tests/queue.test.mjs'],
              acceptanceCases: {
                'AC-01': 'retains slots without external output',
              },
            },
          },
          integrationGroups: [],
        },
        visualNotApplicable: 'Backend library',
      },
    });
    const docs = Object.entries({
      'prd.md': prd(lines),
      'specs/queue/spec.md':
        'REQ-01 reserve approximately 20% of slots and never export or log messages.',
      'tasks.md':
        '- [ ] **T1** Reserve <!-- id:T1 deps:- owner:core-builder scope:src/queue.mjs,tests/queue.test.mjs req:REQ-01 spec:tasks/T1.md verify:node --test -->',
      'tasks/T1.md': 'T1 REQ-01',
      'test.md': 'Queue/Privacy',
    }).map(([name, content]) => ({
      file: 'docs/changes/audit/' + name,
      content,
    }));
    const w = map(['S1.1', 'S1.2']);
    const withMap = (raw: string) =>
      docs.map(d => (d.file === file ? {...d, content: prd(raw)} : d));
    const broken = withMap(
      lines.replace('must reserve', 'must:reserve:invalid'),
    );
    const shifted = withMap(
      lines.replace('prohibit export', 'prohibit:export:bad'),
    );
    const traceErrors = (snapshot: typeof docs, ...sources: string[]) =>
      traceInputs(map(sources), snapshot, 'tasks_and_test').issues.map(
        i => i.code,
      );
    assert.deepEqual(traceErrors(broken, 'S1.1', 'S1.2'), ['ATOM_SCHEMA']);
    assert.deepEqual(traceErrors(broken, 'U1.1.1', 'S1.2', 'S1.99'), [
      'ATOM_SCHEMA',
      'INVALID_SOURCE_LINK',
    ]);
    assert.deepEqual(traceErrors(shifted, 'S1.1', 'U1.2.2'), ['ATOM_SCHEMA']);
    assert.deepEqual(traceErrors(shifted, 'U1.2.2'), [
      'ATOM_SCHEMA',
      'NO_ASSERTION',
    ]);
    assert.deepEqual(
      traceInputs(map(['S1.1', 'U1.2.1']), shifted, 'tasks_and_test').rows.map(
        row => row.criteria,
      ),
      [['AC-01'], []],
    );
    assert.throws(
      () => requireTrace(map(['S1.1', 'U1.2.2']), shifted, 'tasks_and_test'),
      /ATOM_SCHEMA/,
    );
    const plan = docs.find(d => d.file.endsWith('/tasks.md'))!;
    const uncovered = (content: string) =>
      checkDraftDocument(plan.file, content, [], split).filter(s =>
        s.includes('Unassigned requirements:'),
      );
    assert.match(uncovered(plan.content + '\nREQ-02')[0]!, /REQ-02/);
    assert.deepEqual(
      uncovered(plan.content.replace('req:REQ-01', 'req:REQ-01,REQ-02')),
      [],
    );
    const {probes} = w.grounding;
    const rejected = {
      ...w,
      status: 'changes_requested' as const,
      humanConfirmed: false,
      triage: {...w.triage!, requiresHumanSignOff: true},
      grounding: {
        ...w.grounding,
        probes: {
          ...probes,
          testsAndVcs: {
            ...probes.testsAndVcs,
            isGitRepo: true,
            otherFileCount: 0,
          },
        },
      },
      reviewRounds: [
        {
          round: 2,
          reviewStage: 'tasks_and_test' as const,
          outcome: 'changes_requested' as const,
          startedAt: w.createdAt,
          completedAt: w.createdAt,
          groupId: 'group',
          threadId: 'review',
          participants: [],
          replies: [],
          crossVendor: false,
          blockingCount: 1,
          advisoryCount: 0,
        },
      ],
    };
    const header = '---\ntype: test\nstatus: draft\n---\n';
    const content =
      header +
      'Queue\n\x60\x60\x60acceptance-plan\n' +
      JSON.stringify(w.acceptancePlan) +
      '\n\x60\x60\x60\n';
    const revision = acceptanceRevision(rejected, content);
    assert.ok(revision);
    const suite = {
      name: 'Queue/Privacy',
      framework: 'node',
      level: 'unit',
      files: ['tests/queue.test.mjs'],
      cases: [{id: 'AC-01', title: 'retains slots without external output'}],
    };
    const patch = {
      narrative: 'Updated checks',
      conditions: [],
      additions: [],
      suites: [suite],
    };
    assert.throws(
      () =>
        revision.render({
          ...patch,
          additions: [
            {
              ...w.acceptancePlan.criteria[0],
              id: 'AC-02',
              kind: 'visual-evidence',
            },
          ],
        }),
      /kind.*human_visual/,
    );
    assert.deepEqual(
      acceptancePlanBlock(revision.render({...patch, suites: []})),
      w.acceptancePlan,
    );
    const extraSuite = {
      ...patch,
      suites: [
        {
          ...suite,
          name: 'Queue/Browser',
          framework: 'playwright',
          level: 'acceptance',
          files: ['tests/queue.spec.mjs'],
          cases: [{id: 'AC-01', title: 'retains slots on reload'}],
        },
      ],
    };
    const supplemental = revision.render(extraSuite);
    const correct = (reply: unknown) =>
      revision.render(revision.narrativeCorrection.complete(extraSuite, reply));
    const clarified = correct({
      narrative: 'AC-01 CRIT-R1-1 REQ-01 T1 retains slots',
    });
    assert.ok(
      clarified.startsWith(
        header + 'AC-01 CRIT-R1-1 REQ-01 T1 retains slots\n',
      ),
    );
    assert.deepEqual(
      acceptancePlanBlock(clarified),
      acceptancePlanBlock(supplemental),
    );
    assert.throws(
      () => correct({narrative: 'Updated', suites: []}),
      /unexpected property/,
    );
    assert.throws(
      () =>
        correct({
          narrative: 'Updated\n\x60\x60\x60acceptance-plan\n{}\n\x60\x60\x60',
        }),
      /only the narrative/,
    );
    assert.deepEqual(acceptancePlanBlock(supplemental), {
      ...w.acceptancePlan,
      policy: {
        ...w.acceptancePlan.policy,
        tasks: {
          ...w.acceptancePlan.policy.tasks,
          'Queue/Browser': {
            framework: 'playwright',
            level: 'acceptance',
            files: ['tests/queue.spec.mjs'],
            acceptanceCases: {'AC-01': 'retains slots on reload'},
          },
        },
      },
    });
    const updated = revision.render(patch);
    assert.ok(updated.startsWith(header + 'Updated checks\n'));
    assert.deepEqual(acceptancePlanBlock(updated), w.acceptancePlan);
    assert.throws(
      () =>
        revision.render({
          ...patch,
          conditions: [{id: 'AC-01', condition: 'Any result'}],
        }),
      /disputed/,
    );
    assert.throws(
      () =>
        revision.render({
          ...patch,
          conditions: [{id: 'AC-01', condition: 'Any result'}],
          suites: [{...suite, cases: [{id: 'AC-01', title: 'replacement'}]}],
        }),
      /disputed[\s\S]*original test title[\s\S]*retains slots without external output/,
    );
    const testFile = 'docs/changes/audit/test.md';
    const reviewer = 'independent-critic';
    const annotation = createDocAnnotation(workspacePath, {
      filePath: testFile,
      severity: 'blocking',
      raisedById: 'qa-visual-verifier',
      raisedByName: 'QA',
      claim: 'Missing export check',
      requiredRoles: ['qa', 'critic'],
    });
    recordAnnotationReview(
      workspacePath,
      [annotation],
      new Map([
        [
          annotation.id,
          [
            {
              actorId: reviewer,
              actorName: 'critic',
              role: 'critic',
              stance: 'revise',
              note: 'Add the missing assertion to acceptance-plan AC-01.',
              votedAt: w.createdAt,
              reviewMessageId: 'recheck',
              documentDigest: 'v3',
            },
          ],
        ],
      ]),
      {messageId: 'recheck', documentDigest: 'v3', raisedAgain: new Set()},
    );
    const round = (version: string, number: number) => ({
      ...rejected.reviewRounds[0]!,
      round: number,
      documentDigest: version,
      panelComplete: true,
      annotationMessageId: 'recheck',
      effectiveDigest: 'same-source',
      sourceCheck: {
        token: reviewToken('tasks_and_test', 'same-source', version),
        verdict: 'GAP' as const,
        actualModel: 'fixture',
        sessionId: 'review-' + number,
        operationId: 'op-' + number,
      },
      replies: [annotation.raisedById, reviewer].map(botId => ({
        botId,
        botName: botId,
        modelLabel: 'fixture',
        status: 'completed' as const,
        excerpt: '',
      })),
    });
    const reviewed = {
      ...rejected,
      generatedFiles: [testFile],
      reviewRounds: [round('v2', 2), round('v3', 3)],
      critiqueFindings: [
        {
          id: 'CRIT-R2-1',
          annotationId: annotation.id,
          targetDoc: testFile + '#L4',
          round: 2,
          authorBotId: annotation.raisedById,
          authorBotName: 'QA',
          modelLabel: 'fixture',
          createdAt: w.createdAt,
          citation: null,
          resolution: null,
          status: 'open' as const,
          severity: 'blocking' as const,
          summary: annotation.claim,
          contract: {
            category: 'test',
            owner: 'core-builder',
            requirement: 'REQ-01',
            evidence: 'AC-01 omits export. AC-02 is unrelated.',
            counterexample: 'export',
            impact: 'leak',
            reason: 'no assertion',
            closure: 'reject exported data',
            fix: 'Update acceptance-plan AC-01 to detect exports',
          },
        },
      ],
    };
    assert.deepEqual([...disputedChecks(reviewed).keys()], ['AC-01']);
    for (const instruction of [
      '先暂停任何文件编辑。说明为何条件未修改，不要改文件、不要宣称已解决。',
      'Inspect the plan. Do not edit any files. Report missing assertions.',
    ]) {
      assert.match(
        draftWriteConflict(reviewed, testFile, instruction) ?? '',
        /DRAFT_READ_ONLY/,
      );
    }
    for (const instruction of [
      '独立只读核查已确认缺口。请修订 test.md，不要改文件名。',
      'Edit test.md. Do not edit any other files.',
    ])
      assert.equal(
        draftWriteConflict(reviewed, testFile, instruction),
        undefined,
      );
    const finding = reviewed.critiqueFindings[0]!;
    const crossReference = {
      ...finding,
      id: 'CRIT-R2-2',
      authorBotId: reviewer,
      contract: {
        ...finding.contract,
        requirement: 'REQ-02',
        evidence: 'Compare AC-01 with AC-02.',
      },
    };
    const mixed = {...reviewed, critiqueFindings: [finding, crossReference]};
    assert.deepEqual([...disputedChecks(mixed)], [['AC-01', 'REQ-01']]);
    const allowed = (schema: Record<string, unknown>) =>
      JSON.parse(JSON.stringify(schema)).properties.conditions;
    assert.equal(allowed(revision.schema).maxItems, 0);
    assert.deepEqual(
      allowed(acceptanceRevision(mixed, content)!.schema).items.properties.id
        .enum,
      ['AC-01'],
    );
    assert.throws(
      () =>
        acceptanceRevision(mixed, content)!.render({
          ...patch,
          conditions: [
            {id: 'AC-02', condition: 'Other assertion'},
            {id: 'AC-01', condition: 'Block external output'},
            {id: 'AC-01', condition: 'Block email'},
          ],
        }),
      /conditions\[0\].*AC-02[\s\S]*conditions\[2\].*AC-01/,
    );
    const boundary = {
      ...reviewed,
      critiqueFindings: [
        {
          ...finding,
          contract: {...finding.contract, category: 'boundary'},
        },
      ],
    };
    assert.deepEqual([...disputedChecks(boundary)], [['AC-01', 'REQ-01']]);
    assert.equal(
      disputedChecks({
        ...boundary,
        reviewRounds: [round('v2', 2), round('v4', 4)],
      }).size,
      0,
    );
    assert.throws(
      () => acceptanceRevision(boundary, content)!.render(patch),
      /machine assertions.*AC-01/,
    );
    assert.equal(
      disputedChecks({
        ...reviewed,
        reviewRounds: [round('v2', 2), round('v4', 4)],
      }).size,
      0,
    );
    const current = round('v3', 3);
    const participants = [
      ['pm', 'pm-analyst'],
      ['architect', 'architect-lead'],
      ['critic', 'independent-critic'],
      ['qa', 'qa-visual-verifier'],
    ].map(([role, botId]) => ({
      role: role!,
      botId: botId!,
      botName: botId!,
      modelLabel: 'fixture',
      vendorFamily: 'fixture',
    }));
    const legacy = {
      ...current,
      participants,
      replies: participants.map(p => ({
        ...current.replies[0]!,
        botId: p.botId,
      })),
    };
    Reflect.deleteProperty(legacy, 'panelComplete');
    assert.deepEqual(
      [
        ...disputedChecks({
          ...reviewed,
          reviewRounds: [round('v2', 2), legacy],
        }).keys(),
      ],
      ['AC-01'],
    );
    for (const incomplete of [
      {...legacy, panelComplete: false},
      {...legacy, replies: legacy.replies.slice(1)},
    ])
      assert.equal(
        disputedChecks({
          ...reviewed,
          reviewRounds: [round('v2', 2), incomplete],
        }).size,
        0,
      );
    const repair = acceptanceRevision(reviewed, content)!;
    const objection = createDocAnnotation(workspacePath, {
      filePath: testFile,
      severity: 'blocking',
      raisedById: reviewer,
      raisedByName: 'Independent reviewer',
      claim: 'AC-01 cannot verify application behavior from a unit suite.',
      requiredRoles: ['qa', 'critic'],
    });
    const testFinding = {
      ...finding,
      authorBotId: reviewer,
      authorBotName: objection.raisedByName,
      annotationId: objection.id,
      summary: objection.claim,
      contract: {
        ...finding.contract,
        owner: objection.raisedByName,
        evidence: 'AC-01 asserts a full application action in a unit test.',
      },
    };
    const prefix = 'docs/changes/audit/';
    mkdirSync(join(workspacePath, prefix), {recursive: true});
    writeFileSync(join(workspacePath, prefix, 'prd.md'), prd(lines));
    const spec = reviewDocuments(reviewed, file =>
      isSpecificationFile(file, prefix),
    );
    const joint = {
      ...round('v2', 2),
      requirementDigest: requirementDigest(reviewed),
      acceptanceDigest: acceptanceReviewDigest(reviewed),
      baseline: [...spec, {file: testFile, content}],
    };
    const upstream = {
      ...round('spec-only', 3),
      annotationMessageId: 'spec-only',
      reviewStage: 'spec' as const,
      outcome: 'approved' as const,
      requirementDigest: joint.requirementDigest,
      specDigest: sha256Canonical(spec),
      sourceCheck: {
        ...round('spec-only', 3).sourceCheck,
        token: reviewToken('spec', 'same-source', 'spec-only'),
        verdict: 'OK' as const,
      },
    };
    const formalDraft = {
      ...reviewed,
      triage: {...reviewed.triage, tier: 'T3' as const},
      reviewRounds: [upstream],
      critiqueFindings: [],
      acceptancePlan: undefined,
    };
    const checkDraft = (fields: object) =>
      draftDiagnostic(formalDraft, [
        ...spec,
        {
          file: prefix + 'tasks.md',
          content: [
            '- [ ] **T1** Reserve <!-- id:T1 deps:- owner:core-builder scope:package.json,src/queue.mjs,tests/queue.test.mjs req:REQ-01 spec:tasks/T1.md verify:node --test tests/queue.test.mjs -->',
            '- [ ] **T2** Persist <!-- id:T2 deps:T1 owner:core-builder scope:src/store.mjs,tests/store.test.mjs req:REQ-01 spec:tasks/T2.md verify:node --test tests/store.test.mjs -->',
          ].join('\n'),
        },
        {
          file: prefix + 'tasks/T1.md',
          content: 'T1 REQ-01 node --test tests/queue.test.mjs',
        },
        {
          file: prefix + 'tasks/T2.md',
          content: 'T2 REQ-01 node --test tests/store.test.mjs',
        },
        {
          file: testFile,
          content:
            'node --test tests/queue.test.mjs\n' +
            content.replace(
              JSON.stringify(w.acceptancePlan),
              JSON.stringify({
                ...w.acceptancePlan,
                criteria: [{...w.acceptancePlan.criteria[0], ...fields}],
              }),
            ),
        },
      ]);
    const diagnostic = checkDraft({taskCommand: 'npm test', tableCheck: false});
    assert.equal(diagnostic?.errorCode, 'UNSUPPORTED_FIELD');
    assert.deepEqual(diagnostic?.invalidFields, [
      {field: 'criteria[0].taskCommand', reason: 'unsupported_field'},
      {field: 'criteria[0].tableCheck', reason: 'expected_object'},
    ]);
    assert.deepEqual(diagnostic?.missingTests, [
      {file: 'tests/store.test.mjs', framework: 'node', tasks: ['T2']},
    ]);
    assert.equal(
      checkDraft({tableCheck: false})?.fieldPath,
      'criteria[0].tableCheck',
    );
    assert.equal(checkDraft({})?.errorCode, 'INCOMPATIBLE_EXECUTION');
    const jointDraft = {
      ...reviewed,
      critiqueFindings: [testFinding],
      reviewRounds: [joint],
    };
    const citedLine =
      content
        .split('\n')
        .findIndex(line => line.includes('Check reservation')) + 1;
    for (const role of ['qa', 'pm'] as const) {
      const author = role === 'qa' ? 'qa-visual-verifier' : 'pm-analyst';
      const category = role === 'qa' ? 'test' : 'business';
      const name = role === 'qa' ? 'QA' : 'Product';
      const entry = createDocAnnotation(workspacePath, {
        filePath: testFile,
        severity: 'blocking',
        raisedById: author,
        raisedByName: name,
        claim:
          category +
          ' | REQ-01 | AC-01 specifies “Check reservation,” but does not name the observed count.',
        requiredRoles: [role, 'critic'],
      });
      const disputed = {
        ...finding,
        authorBotId: author,
        authorBotName: name,
        summary: entry.claim,
        targetDoc: testFile + '#L' + citedLine,
        annotationId: entry.id,
        contract: {
          ...finding.contract,
          category,
          owner: role === 'qa' ? author : name,
          evidence:
            'AC-01 specifies “Check reservation,” without the expected count.',
          closure:
            'AC-01 checks the expected reserved count without losing the privacy assertions.',
        },
      };
      const completed = {
        ...joint,
        participants,
        replies: legacy.replies,
      };
      const initial = {
        ...jointDraft,
        reviewRounds: [completed],
        critiqueFindings: [disputed],
      };
      const ownerDraft = (command: string) => ({
        ...initial,
        critiqueFindings: [
          {
            ...disputed,
            contract: {...disputed.contract, owner: 'core-builder'},
          },
        ],
        reviewRounds: [
          {
            ...completed,
            baseline: [
              ...completed.baseline,
              {
                ...plan,
                content: plan.content.replace(
                  'verify:node --test',
                  'verify:' + command,
                ),
              },
              {file: prefix + 'tasks/T1.md', content: 'T1 REQ-01 ' + command},
            ],
          },
        ],
      });
      const assigned = ownerDraft('node --test tests/queue.test.mjs');
      if (role === 'pm') {
        const policy = w.acceptancePlan.policy;
        const privacy = policy.tasks['Queue/Privacy'];
        const original = w.acceptancePlan.criteria[0]!;
        const sharedPlan = {
          ...w.acceptancePlan,
          criteria: [
            original,
            {
              ...original,
              id: 'AC-02',
              requirementId: 'REQ-02',
              condition: 'Check quota',
            },
          ],
          policy: {
            ...policy,
            tasks: {
              'Queue/Privacy': {
                ...privacy,
                acceptanceCases: {
                  ...privacy.acceptanceCases,
                  'AC-02': 'checks quota',
                },
              },
            },
          },
        };
        const sharedText = content.replace(
          JSON.stringify(w.acceptancePlan),
          JSON.stringify(sharedPlan),
        );
        const source = {
          ...assigned,
          requirements: split.requirements,
          acceptancePlan: sharedPlan,
        };
        const baseline = assigned.reviewRounds[0]!.baseline.map(doc => ({
          ...doc,
          content:
            doc.file === testFile
              ? sharedText
              : doc.content.replace('req:REQ-01 ', 'req:REQ-01,REQ-02 '),
        }));
        const first = {
          ...assigned.reviewRounds[0]!,
          baseline,
          acceptanceDigest: acceptanceReviewDigest(source),
          requirementDigest: requirementDigest(source),
        };
        const again = {...first, ...round('v3', 3), replies: first.replies};
        const objection = {
          ...disputed,
          contract: {
            ...disputed.contract,
            requirement: 'REQ-02',
            owner: 'core-builder',
            evidence: 'AC-01 misses the limit checked in AC-02.',
            fix: 'Extend AC-01 with the boundary case.',
          },
        };
        const coupled = {
          ...source,
          reviewRounds: [first, again],
          critiqueFindings: [objection],
        };
        assert.equal(disputedChecks(coupled).size, 0);
        recordAnnotationReview(
          workspacePath,
          [entry],
          new Map([
            [
              entry.id,
              participants
                .filter(p => ['pm', 'critic'].includes(p.role))
                .map(p => ({
                  actorId: p.botId,
                  actorName: p.botName,
                  role: p.role as 'pm' | 'critic',
                  stance: 'revise' as const,
                  note: 'The registered JSON condition for AC-01 still lacks a boundary check.',
                  votedAt: w.createdAt,
                  reviewMessageId: 'recheck',
                  documentDigest: 'v3',
                })),
            ],
          ]),
          {messageId: 'recheck', documentDigest: 'v3', raisedAgain: new Set()},
        );
        assert.deepEqual([...disputedChecks(coupled)], [['AC-01', 'REQ-01']]);
        const change = acceptanceRevision(coupled, sharedText)!;
        assert.throws(() => change.render(patch), /machine assertions.*AC-01/);
        const condition = 'Check the limit before reserving a slot';
        const extended = acceptancePlanBlock(
          change.render({...patch, conditions: [{id: 'AC-01', condition}]}),
        );
        const expected = original.condition + '\n' + condition;
        assert.deepEqual(extended, {
          ...sharedPlan,
          criteria: [
            {...original, condition: expected},
            sharedPlan.criteria[1],
          ],
        });
        assert.deepEqual(
          acceptanceResolutions(coupled, {
            ...coupled,
            acceptancePlan: extended,
            revisionDigest: 'updated',
          }),
          {[objection.id]: 'test.md · AC-01 ' + expected},
        );
        for (const last of [
          {...again, panelComplete: false},
          {...again, annotationMessageId: 'other'},
          {
            ...again,
            baseline: baseline.filter(d => !d.file.endsWith('/tasks.md')),
          },
        ])
          assert.equal(
            disputedChecks({...coupled, reviewRounds: [first, last]}).size,
            0,
          );
      }
      assert.deepEqual(
        [...disputedChecks(assigned)],
        role === 'qa' ? [['AC-01', 'REQ-01']] : [],
      );
      assert.equal(
        disputedChecks(ownerDraft('node --test tests/other.test.mjs')).size,
        0,
      );
      if (role === 'qa') {
        const malformed = {
          ...assigned,
          acceptancePlan: {
            ...w.acceptancePlan,
            criteria: [
              ...w.acceptancePlan.criteria,
              ...w.acceptancePlan.criteria,
            ],
          },
        };
        assert.equal(
          disputedChecks({
            ...malformed,
            reviewRounds: [
              {
                ...assigned.reviewRounds[0]!,
                acceptanceDigest: acceptanceReviewDigest(malformed),
              },
            ],
          }).size,
          0,
        );
        assert.throws(
          () => acceptanceRevision(assigned, content)!.render(patch),
          /machine assertions.*AC-01/,
        );
        assert.equal(
          disputedChecks({
            ...assigned,
            reviewRounds: [
              {...assigned.reviewRounds[0]!, panelComplete: false},
            ],
          }).size,
          0,
        );
      }
      for (const draft of [
        initial,
        {...initial, reviewRounds: [completed, upstream]},
      ]) {
        assert.deepEqual([...disputedChecks(draft)], [['AC-01', 'REQ-01']]);
        const change = acceptanceRevision(draft, content)!;
        assert.throws(() => change.render(patch), /machine assertions.*AC-01/);
        const condition =
          'Check the exact reserved count and absence of export and logging';
        const revised = acceptancePlanBlock(
          change.render({...patch, conditions: [{id: 'AC-01', condition}]}),
        );
        assert.deepEqual(revised, {
          ...w.acceptancePlan,
          criteria: [{...w.acceptancePlan.criteria[0], condition}],
        });
      }
      for (const changed of [
        {...disputed, targetDoc: testFile + '#L1'},
        {
          ...disputed,
          contract: {
            ...disputed.contract,
            evidence: 'AC-01 specifies “Missing data”',
          },
        },
        {
          ...disputed,
          contract: {...disputed.contract, closure: 'AC-02 needs a change'},
        },
        {...disputed, contract: {...disputed.contract, owner: 'unknown'}},
      ])
        assert.equal(
          disputedChecks({...initial, critiqueFindings: [changed]}).size,
          0,
        );
      for (const stale of [
        {...completed, panelComplete: false},
        {...completed, acceptanceDigest: 'different'},
        {
          ...completed,
          sourceCheck: {...completed.sourceCheck, verdict: 'OK' as const},
        },
      ])
        assert.equal(
          disputedChecks({...initial, reviewRounds: [stale]}).size,
          0,
        );
    }
    const carried = {...jointDraft, reviewRounds: [joint, upstream]};
    const rechecked = {
      ...reviewed,
      critiqueFindings: [{...finding, resolution: 'Updated the narrative'}],
      reviewRounds: [
        joint,
        {...joint, ...round('v3', 3)},
        {...upstream, round: 4},
      ],
    };
    const assignment = service
      .reviewAssignments(rechecked)
      .find(job => job.annotationIds.includes(annotation.id));
    assert.equal(assignment?.action, 'revise');
    assert.equal(assignment?.owner, 'qa-visual-verifier');
    assert.match(
      assignment!.remainingObjections[0]!.note,
      /acceptance-plan AC-01/,
    );
    assert.ok(
      service
        .annotationBlockers(rechecked)
        .find(a => a.id === annotation.id)
        ?.missingReviewers.includes('critic'),
    );
    for (const draft of [jointDraft, carried]) {
      assert.deepEqual([...disputedChecks(draft)], [['AC-01', 'REQ-01']]);
      assert.deepEqual(
        allowed(acceptanceRevision(draft, content)!.schema).items.properties.id
          .enum,
        ['AC-01'],
      );
    }
    for (const draft of [
      {...jointDraft, reviewRounds: [{...joint, acceptanceDigest: 'stale'}]},
      {
        ...carried,
        reviewRounds: [joint, {...upstream, effectiveDigest: 'different'}],
      },
      {...carried, reviewRounds: [joint, {...upstream, specDigest: 'stale'}]},
      {
        ...carried,
        reviewRounds: [{...joint, acceptanceDigest: 'stale'}, upstream],
      },
      {
        ...carried,
        reviewRounds: [
          {...joint, sourceCheck: {...joint.sourceCheck, token: 'wrong'}},
          upstream,
        ],
      },
      {
        ...carried,
        reviewRounds: [{...joint, outcome: 'approved' as const}, upstream],
      },
      {...carried, critiqueFindings: [{...testFinding, summary: 'different'}]},
      {
        ...carried,
        critiqueFindings: [
          {
            ...testFinding,
            contract: {...testFinding.contract, owner: 'unknown'},
          },
        ],
      },
      {
        ...carried,
        critiqueFindings: [
          {
            ...testFinding,
            contract: {...testFinding.contract, requirement: 'REQ-02'},
          },
        ],
      },
      {
        ...carried,
        critiqueFindings: [{...testFinding, status: 'resolved' as const}],
      },
    ])
      assert.equal(disputedChecks(draft).size, 0);
    assert.throws(() => repair.render(patch), /machine assertions.*AC-01/);
    assert.throws(
      () =>
        repair.render({
          ...patch,
          additions: [
            {
              ...w.acceptancePlan.criteria[0],
              id: 'AC-02',
              condition: 'Reject empty jobs',
            },
          ],
          suites: [{...suite, cases: [{id: 'AC-02', title: 'empty queue'}]}],
        }),
      /machine assertions.*AC-01/,
    );
    const condition =
      'Verify the reserved slots and assert zero exported or logged messages';
    const fixed = acceptancePlanBlock(
      repair.render({...patch, conditions: [{id: 'AC-01', condition}]}),
    );
    assert.deepEqual(
      acceptanceResolutions(reviewed, {
        ...reviewed,
        acceptancePlan: fixed,
        revisionDigest: 'updated',
      }),
      {
        'CRIT-R2-1': 'test.md · AC-01 ' + condition,
      },
    );
    assert.deepEqual(
      acceptancePlanBlock(
        revision.render({...patch, suites: [{...suite, cases: []}]}),
      ),
      w.acceptancePlan,
    );
    assert.throws(
      () =>
        revision.render({...patch, suites: [{...suite, level: 'integration'}]}),
      /Retain/,
    );
    assert.throws(
      () =>
        revision.render({...patch, suites: [{...suite, name: 'Queue/Other'}]}),
      /Retain/,
    );
    assert.throws(
      () =>
        revision.render({
          ...patch,
          suites: [{...suite, cases: [{id: 'AC-01', title: 'different'}]}],
        }),
      /original test title/,
    );
    assert.throws(() => revision.render({...patch, narrative: content}));
    assert.equal(
      acceptanceRevision(rejected, content.replace('S1.1', 'S1.3')),
      undefined,
    );
    assert.equal(
      acceptanceRevision({...rejected, humanConfirmed: true}, content),
      undefined,
    );
    const result = requireTrace(w, docs, 'tasks_and_test')!;
    assert.deepEqual(
      result.rows.map(r => r.id),
      ['U1.1.1', 'U1.2.1', 'U1.2.2'],
    );
    const linked = sourceReviewMap(result);
    assert.deepEqual(
      linked.approved.map(a => [a.atom, a.source, a.modality, a.criteria]),
      [
        ['U1.1.1', 'S1.1', 'must', ['AC-01']],
        ['U1.2.1', 'S1.2', 'prohibit', ['AC-01']],
        ['U1.2.2', 'S1.2', 'prohibit', ['AC-01']],
      ],
    );
    assert.deepEqual(linked.testRoutes, [
      {
        key: 'Queue/Privacy',
        id: 'AC-01',
        task: 'T1',
        test: 'retains slots without external output',
        framework: 'node',
        level: 'unit',
        files: ['tests/queue.test.mjs'],
      },
    ]);
    const token = reviewToken('spec', result.digest, 'd1');
    const reply = 'SOURCE_CHECK ' + token + '\nAPPROVE';
    assert.equal(readSourceCheck(reply, token)?.text, 'APPROVE');
    assert.equal(
      readSourceCheck(
        reply,
        reviewToken('tasks_and_test', result.digest, 'd1'),
      ),
      undefined,
    );
    assert.equal(
      readSourceCheck(reply, reviewToken('spec', result.digest, 'd2')),
      undefined,
    );
    assert.equal(readSourceCheck(reply + '\n' + reply, token), undefined);
    assert.equal(readSourceCheck('APPROVE', token), undefined);
    assert.equal(result.coverage.input.covered, 4);
    assert.equal(result.coverage.planned.covered, 3);
    assert.equal(result.coverage.verified.covered, 0);
    assert.equal(result.coverage.tasks.covered, 1);
    assert.equal(
      requireTrace(w, docs.slice(0, 2), 'spec')!.digest,
      result.digest,
    );
    assert.throws(
      () => requireTrace(map(['S1.1', 'U1.2.1']), docs, 'tasks_and_test'),
      /NO_ASSERTION/,
    );
    assert.throws(
      () => requireTrace(map(['S1.1', 'S1.2', 'S1.3']), docs, 'tasks_and_test'),
      /INVALID_SOURCE_LINK/,
    );
    assert.throws(
      () =>
        requireTrace(
          w,
          docs.filter(d => !d.file.endsWith('/T1.md')),
          'tasks_and_test',
        ),
      /NO_TASK/,
    );
    assert.throws(
      () => requireTrace(w, docs.slice(0, 1), 'spec'),
      /MISSING_SPEC/,
    );
    const frozen = {
      ...w,
      freezeManifest: {
        effectiveDigest: result.digest,
        sourceDigest: w.userInput!.digest,
        frozenAt: new Date().toISOString(),
        changeDir: 'docs/changes/audit',
        reviewRound: 2,
        consistencySummary: 'OK',
        files: [],
      },
    };
    const input = workerObligations(frozen, prd(lines), ['REQ-01'])!;
    assert.equal(input.obligations.length, 3);
    assert.ok(!input.narrative.includes('```source-map'));
    assert.ok(input.narrative.includes('REQ-01'));
    assert.throws(
      () =>
        workerObligations(frozen, prd(lines.replace('export', 'transfer')), [
          'REQ-01',
        ]),
      /Invalid frozen source/,
    );
    const untested = {id: 'none', revision: 'a', tree: 'b', reports: []};
    assert.equal(
      traceInputs(frozen, docs, 'tasks_and_test', untested).coverage.verified
        .covered,
      0,
    );
    assert.throws(
      () => requireTrace(frozen, docs, 'tasks_and_test', untested),
      /UNVERIFIED/,
    );
  } finally {
    await host.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('a partial QA correction inherits omitted criteria and exact executable titles without repairing broken JSON', () => {
  const draft = (ids: string[]) =>
    [
      '```acceptance-plan',
      JSON.stringify({
        criteria: ids.map(id => ({id, required: true})),
        policy: {
          tasks: {
            'UI/Form': {
              files: ['tests/form.spec.mjs'],
              framework: 'playwright',
              acceptanceCases: Object.fromEntries(
                ids.map(id => [id, 'title ' + id]),
              ),
            },
          },
        },
      }),
      '```',
    ].join('\n');
  const base = draft(['AC-01', 'AC-02']);
  const patch = draft(['AC-02']);
  assert.deepEqual(
    acceptancePlanBlock(inheritDraftCoverage(base, patch)),
    acceptancePlanBlock(draft(['AC-02', 'AC-01'])),
  );
  const broken = patch.replace('}}}}}', '}}}');
  assert.equal(inheritDraftCoverage(base, broken), broken);
  assert.throws(() => acceptancePlanBlock(broken), /INVALID_JSON/);
});

test('restart keeps unanswered decisions and a real pause, never a stopped or failed prompt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'decision-restart-'));
  const workspacePath = join(root, 'project');
  mkdirSync(workspacePath);
  const config = {dataDir: join(root, 'state'), seedDemoOnEmpty: false};
  let host = new ForgeRuntime(config);
  try {
    const {session} = await host.master.onboardFolder({
      folderPath: workspacePath,
    });
    const sessionId = session.id;
    const channelId = host.master.collab.getPrimaryChannelId(sessionId);
    const {turnMachine, journalStore} = host.master.sessionRunner;
    const {post} = await host.master.collab.postToChannel(sessionId, {
      channelId,
      content: 'Develop and test the timer.',
      allowCli: false,
    });
    const wf = await host.master.specWorkflows.startWorkflow({
      workspacePath,
      repoId: session.repoId,
      changeId: 'timer',
      rawRequest: post.content,
      sourcePost: {sessionId, channelId, messageId: post.id},
    });
    existingChange(workspacePath, wf.changeId, ['Develop and test the timer.']);
    host.master.specWorkflows.store.save({
      ...wf,
      status: 'changes_requested',
      generatedFiles: ['docs/changes/timer/spec.md'],
      reviewRounds: [
        {
          round: 3,
          reviewStage: 'spec',
          outcome: 'changes_requested',
          startedAt: wf.createdAt,
          completedAt: wf.createdAt,
          groupId: 'group',
          threadId: 'review',
          participants: [],
          replies: [],
          crossVendor: false,
          blockingCount: 1,
          advisoryCount: 0,
        },
      ],
    });
    const ask = async (
      kind: 'user_stopped' | 'transient_error' | 'restart',
      choosePause = false,
    ) => {
      const {post} = await host.master.collab.postToChannel(sessionId, {
        channelId,
        content: kind,
        composerRun: {mode: 'local'},
      });
      const {turn} = turnMachine.startTurn({
        sessionId,
        channelId,
        sourcePostId: post.id,
      });
      const entry = journalStore.appendEntry({
        sessionId,
        channelId,
        turnId: turn.turnId,
        attemptId: turn.attemptId,
        kind: 'decision_prompt',
        itemKey: 'choice-' + kind,
        status: 'pending',
        payload: {
          question: 'Which option?',
          workflowId: wf.id,
          repairRound: 3,
          options: [{id: 'pause', label: '暂停'}],
        },
      });
      if (choosePause)
        journalStore.resolveDecisionEntry(sessionId, entry.entryId, {
          optionId: 'pause',
          decidedBy: 'user',
        });
      if (kind !== 'restart')
        turnMachine.failTurn(turn.turnId, turn.attemptId, {
          kind,
          reason: kind,
          retryable: false,
        });
      return entry;
    };
    const stopped = await ask('user_stopped');
    const failed = await ask('transient_error');
    const paused = await ask('transient_error', true);
    const prior = () =>
      journalStore.repairDecision(sessionId, channelId, wf.id, 3);
    assert.equal(prior(), 'pause');
    journalStore.markAttemptSuperseded(paused.turnId, 1, 2);
    assert.equal(prior(), 'pause');
    const waiting = await ask('restart');
    await host.stop();
    host = new ForgeRuntime(config);
    host.master.sessionRunner.turnMachine.reconcileInterruptedOnStartup();
    const journal = host.master.sessionRunner.journalStore;
    const repair = () => journal.repairDecision(sessionId, channelId, wf.id, 3);
    assert.equal(repair(), 'pending');
    const service = host.master.specWorkflows;
    assert.throws(() => service.reviseWorkflow(wf.id), /Review held: pending/);
    await assert.rejects(
      service.runBotGroupReview(wf.id, {skipUnchangedRejection: true}),
      /Review held: pending/,
    );
    assert.throws(() =>
      journal.resolveDecisionEntry(sessionId, waiting.entryId, {
        decidedBy: 'user',
        label: '暂时继续',
      }),
    );
    assert.deepEqual(
      journal.pendingDecisions(sessionId, channelId).map(e => e.entryId),
      [waiting.entryId],
    );
    assert.equal(pendingHumanCount(host), 1);
    const overview = () => host.master.superagent.getOverview();
    const attention = overview();
    assert.deepEqual(
      attention.needsYou.map(item => [
        item.sessionId,
        item.prompt?.channelId,
        item.prompt?.entryId,
        item.question,
        item.options,
      ]),
      [[sessionId, channelId, waiting.entryId, 'Which option?', []]],
    );
    assert.equal(attention.stats24h.totalNeedsYou, 1);
    assert.equal(host.store.suite.listInbox().length, 0);
    const original = service.getWorkflow(wf.id);
    service.store.save({
      ...original,
      reviewRounds: [
        ...original.reviewRounds,
        {...original.reviewRounds[0]!, round: 4},
      ],
    });
    assert.throws(
      () =>
        host.master.collab.queueDecision(sessionId, waiting.entryId, {
          optionId: 'pause',
        }),
      /workflow changed/,
    );
    assert.equal(journal.getEntryById(waiting.entryId)?.status, 'pending');
    assert.deepEqual(overview().needsYou, []);
    assert.equal(pendingHumanCount(host), 0);
    service.store.save(original);
    assert.equal(pendingHumanCount(host), 1);
    assert.throws(
      () =>
        host.master.collab.retrySessionTurn(sessionId, {
          noticePostId: waiting.turnId,
        }),
      /decision/i,
    );
    for (const obsolete of [stopped, failed])
      assert.throws(
        () =>
          host.master.collab.queueDecision(sessionId, obsolete.entryId, {
            optionId: 'pause',
          }),
        /decision/i,
      );
    assert.equal(
      journal.resolveDecisionEntry(sessionId, waiting.entryId, {
        optionId: 'pause',
        decidedBy: 'user',
      })?.alreadyResolved,
      false,
    );
    assert.equal(repair(), 'pause');
    assert.throws(
      () => service.recordDraftDocuments(wf.id, []),
      /Review held: pause/,
    );
    assert.throws(
      () => service.compileTaskCards(wf.id, 'stale'),
      /Review held: pause/,
    );
    assert.throws(
      () => service.adjudicateTechnicalReview(wf.id, {}),
      /Review held: pause/,
    );
    assert.throws(
      () => service.submitDecision(wf.id, {resolveFindings: {fake: 'claim'}}),
      /Review held: pause/,
    );
    assert.equal(service.getWorkflow(wf.id).reviewRounds.length, 1);
    assert.equal(pendingHumanCount(host), 0);
    assert.deepEqual(overview().needsYou, []);
    assert.throws(
      () =>
        host.master.collab.retrySessionTurn(sessionId, {
          noticePostId: waiting.turnId,
        }),
      /decision/i,
    );
    assert.equal(journal.getTurn(waiting.turnId)?.attemptId, 1);
  } finally {
    await host.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('a paused task author can resume once on an independently corrected manifest, never on prose or a stale plan', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reviewed-planning-'));
  const workspacePath = join(root, 'project');
  mkdirSync(workspacePath);
  const host = new ForgeRuntime({
    dataDir: join(root, 'state'),
    seedDemoOnEmpty: false,
  });
  try {
    const {session} = await host.master.onboardFolder({
      folderPath: workspacePath,
    });
    const channelId = host.master.collab.getPrimaryChannelId(session.id);
    const {post} = await host.master.collab.postToChannel(session.id, {
      channelId,
      content: 'Build and deliver the reader',
      allowCli: false,
    });
    const initial = await host.master.specWorkflows.startWorkflow({
      workspacePath,
      changeId: 'reader',
      repoId: session.repoId,
      rawRequest: post.content,
      sourcePost: {sessionId: session.id, channelId, messageId: post.id},
    });
    existingChange(workspacePath, 'reader', [post.content]);
    const prefix = 'docs/changes/reader/',
      file = prefix + 'tasks.md';
    const wf = {
      ...initial,
      status: 'changes_requested' as const,
      generatedFiles: [file],
    };
    const stamp = (i: number) =>
      new Date(Date.parse(initial.createdAt) + i).toISOString();
    const review = (i: number, files: string): SpecReviewRound => {
      writeFileSync(
        join(workspacePath, prefix + 'design.md'),
        [
          'First module runs `node --test tests/reader.test.mjs`.',
          'Exact scripts',
          '```json',
          JSON.stringify({
            test: 'npm run test:unit && npm run test:e2e',
            'test:unit': 'node --test ' + files,
            'test:e2e': 'npx playwright test tests/ui.spec.mjs',
          }),
          '```',
        ].join('\n'),
      );
      const baseline = reviewDocuments(wf, f => isSpecificationFile(f, prefix));
      const digest = sha256Canonical(baseline);
      return {
        round: i,
        reviewStage: 'spec',
        startedAt: stamp(i),
        completedAt: stamp(i),
        baseline,
        requirementDigest: requirementDigest(wf),
        effectiveDigest: 'fixture',
        specDigest: digest,
        documentDigest: digest,
        sourceCheck: {
          token: reviewToken('spec', 'fixture', digest),
          verdict: 'OK',
          actualModel: 'fixture',
          sessionId: 'review-' + i,
          operationId: 'op-' + i,
        },
        diagnostics: {
          mode: 'complete',
          changed: [prefix + 'design.md'],
          added: 0,
          closed: 1,
          resolvedBlockers: ['test-script'],
          duplicates: 0,
          missing: [],
          invalid: [],
          stalled: false,
          elapsedMs: 1,
          upstream: [],
        },
        participants: [],
        crossVendor: false,
        panelComplete: true,
        outcome: 'approved',
        groupId: 'review',
        threadId: 'round-' + i,
        blockingCount: 0,
        advisoryCount: 0,
        replies: [
          {
            botId: 'independent-critic',
            botName: 'reviewer',
            modelLabel: 'fixture',
            status: 'completed',
            excerpt: '',
          },
        ],
      };
    };
    const before = review(1, 'tests/parser.test.mjs');
    const joint: SpecReviewRound = {
      ...before,
      reviewStage: 'tasks_and_test',
      outcome: 'changes_requested',
      round: 2,
      baseline: reviewDocuments(wf),
      completedAt: stamp(2),
    };
    const {db} = host.store;
    db.prepare(
      "INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,source_session_id,source_post_id,channel_id,thread_kind,worktree_path,base_commit,branch) VALUES('plan',?,?,'architect-lead','plan','edit','single_worker','paused',?,?,?,?,?,'engineering','worktree','base','branch')",
    ).run(
      session.id,
      session.repoId,
      JSON.stringify([file]),
      stamp(3),
      session.id,
      post.id,
      channelId,
    );
    const event = (kind: string, payload: unknown) =>
      db
        .prepare(
          "INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES('plan',?,?,?)",
        )
        .run(kind, JSON.stringify(payload), stamp(3));
    event('worker-failed', {
      error: file + ' · STALE_CONTRACT scripts.test:unit',
      botId: 'architect-lead',
      fileScope: [file],
      readOnly: false,
    });
    event('route-blocked', {
      sourcePostId: post.id,
      workflowId: wf.id,
      pausedDraft: file,
      effect: 'freeze_and_consult_critic',
      reasonCodes: ['repeated_error_fingerprint'],
    });
    const current = review(4, 'tests/reader.test.mjs tests/parser.test.mjs');
    const eligible = (first = before, last = current) =>
      reviewedDraftRecovery(
        db,
        {...wf, reviewRounds: [first, joint, last]},
        post.id,
        'plan',
      );
    assert.equal(eligible()?.file, file);
    db.prepare(
      "UPDATE chief_thread_events SET data_json=json_set(data_json,'$.botId','pm-analyst') WHERE kind='worker-failed' AND thread_id='plan'",
    ).run();
    assert.equal(eligible(), undefined);
    db.prepare(
      "UPDATE chief_thread_events SET data_json=json_set(data_json,'$.botId','architect-lead') WHERE kind='worker-failed' AND thread_id='plan'",
    ).run();
    assert.equal(
      eligible({
        ...current,
        completedAt: before.completedAt,
        baseline: current.baseline!.map(d => ({
          ...d,
          content: d.content + '\nAdditional explanation.',
        })),
      }),
      undefined,
    );
    assert.equal(
      eligible(before, {...current, panelComplete: false}),
      undefined,
    );
    assert.equal(
      eligible(before, {...current, sourceCheck: undefined}),
      undefined,
    );
    const saved = joint.baseline!.find(d => d.file === file)!.content;
    writeFileSync(join(workspacePath, file), saved + '\nother changes');
    assert.equal(eligible(), undefined);
    writeFileSync(join(workspacePath, file), saved);
    assert.equal(eligible()?.file, file);
    event('resumed', {reviewedDraft: {round: 4}});
    event('route-blocked', {
      sourcePostId: post.id,
      workflowId: wf.id,
      pausedDraft: file,
      effect: 'freeze_and_consult_critic',
      reasonCodes: ['repeated_error_fingerprint'],
    });
    assert.equal(eligible(), undefined);
  } finally {
    await host.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('one repair receipt keeps its original round across repeated question text and copied posts', async () => {
  await checkRepairScope('后续只做规划');
  await checkRepairScope('请不要继续，等我确认');
  await checkRepairScope('这次只要求评审');
  await checkRepairScope('仅验证取消按钮');
});

async function checkRepairScope(stop: string) {
  const root = mkdtempSync(join(tmpdir(), 'repair-receipt-'));
  const workspacePath = join(root, 'project');
  mkdirSync(workspacePath);
  const host = new ForgeRuntime({
    dataDir: join(root, 'state'),
    seedDemoOnEmpty: false,
  });
  try {
    const {session} = await host.master.onboardFolder({
      folderPath: workspacePath,
    });
    const sessionId = session.id;
    const {collab, specWorkflows: service, sessionRunner} = host.master;
    const channelId = collab.getPrimaryChannelId(sessionId);
    const post = async (content: string) =>
      (
        await collab.postToChannel(sessionId, {
          channelId,
          content,
          composerRun: {mode: 'local'},
        })
      ).post.id;
    const rawRequest =
      '请从零开始开发计时器，提供暂停按钮，完成测试和最终交付。普通工程事项无需等我确认。';
    const original = await service.startWorkflow({
      workspacePath,
      repoId: session.repoId,
      changeId: 'timer',
      rawRequest,
      sourcePost: {sessionId, channelId, messageId: await post(rawRequest)},
    });
    existingChange(workspacePath, original.changeId, [rawRequest]);
    const scope = beginWorkflowScope(
      host.store,
      sessionId,
      original.userInput!.versions[0]!.messageId,
      rawRequest,
      original,
    );
    const unitsQuestion = '从零开始的计时器用秒为单位还是暂停开发？';
    const legacy = sessionRunner.journalStore.appendEntry({
      sessionId,
      channelId,
      turnId: 'initial',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: 'units',
      status: 'pending',
      payload: {
        workflowId: original.id,
        question: unitsQuestion,
        options: [{id: 'seconds', label: '用秒'}],
      },
    });
    sessionRunner.journalStore.resolveDecisionEntry(sessionId, legacy.entryId, {
      optionId: 'seconds',
      decidedBy: 'user',
    });
    const units = '决策确认：用秒\n问题：' + unitsQuestion;
    const answer = await post(units);
    assert.equal(
      repairConfirmation(host.store.db, sessionId, channelId, units, answer),
      undefined,
    );
    assert.equal(requestedDelivery(host.store.db, original, answer), true);
    assert.deepEqual(
      beginWorkflowScope(host.store, sessionId, answer, units),
      scope,
    );
    const question = '要暂停还是追加一次？';
    const label = '追加一次定向修订与复评';
    const receipt = '决策确认：' + label + '\n问题：' + question;
    const grant = (round: number, rationale?: string) => {
      const wf = service.getWorkflow(original.id);
      service.store.save({
        ...wf,
        status: 'changes_requested',
        generatedFiles: ['docs/changes/timer/spec.md'],
        reviewRounds: [
          ...wf.reviewRounds,
          {
            round,
            reviewStage: 'spec',
            outcome: 'changes_requested',
            startedAt: wf.createdAt,
            completedAt: wf.createdAt,
            groupId: 'review',
            threadId: 'review',
            participants: [],
            replies: [],
            crossVendor: false,
            blockingCount: 1,
            advisoryCount: 0,
          },
        ],
      });
      const d = sessionRunner.journalStore.appendEntry({
        sessionId,
        channelId,
        turnId: 'review-' + round,
        attemptId: 1,
        kind: 'decision_prompt',
        itemKey: 'repair',
        status: 'pending',
        payload: {
          workflowId: wf.id,
          repairRound: round,
          question,
          options: [{id: 'repair-once', label}],
        },
      });
      collab.queueDecision(
        sessionId,
        d.entryId,
        {optionId: 'repair-once', rationale},
        {mode: 'local'},
      );
      return String(
        host.store.db
          .prepare(
            "SELECT turn_id FROM session_journal_entries WHERE kind='user_message' AND json_extract(payload_json,'$.decisionEntryId')=?",
          )
          .get(d.entryId)?.turn_id,
      );
    };
    const choice = (id: string, text: string) =>
      repairConfirmation(host.store.db, sessionId, channelId, text, id);
    const first = grant(3);
    const second = grant(4, '按已记录反例复核取消按钮');
    const full = receipt + '\n补充说明：按已记录反例复核取消按钮';
    assert.equal(choice(first, receipt)?.round, 3);
    assert.equal(choice(second, full)?.round, 4);
    assert.equal(choice(first, full), undefined);
    const checked = service.recordUserInput(original.id, {
      sessionId,
      channelId,
      messageId: second,
    });
    assert.equal(checked.userInput?.digest, original.userInput?.digest);
    assert.equal(checked.status, 'changes_requested');
    assert.equal(requestedDelivery(host.store.db, checked, second), true);
    const shortened = grant(5, stop);
    assert.equal(
      requestedDelivery(host.store.db, checked, shortened),
      false,
      stop,
    );
    const copy = await post(receipt);
    assert.equal(choice(copy, receipt), undefined);
    assert.equal(requestedDelivery(host.store.db, checked, copy), false);
  } finally {
    await host.stop();
    rmSync(root, {recursive: true, force: true});
  }
}

test('an undelivered decision preserves its authorization and claim after a failed local transaction', async () => {
  const root = mkdtempSync(join(tmpdir(), 'decision-claim-'));
  const workspacePath = join(root, 'project');
  mkdirSync(workspacePath);
  const host = new ForgeRuntime({
    dataDir: join(root, 'state'),
    seedDemoOnEmpty: false,
  });
  try {
    const {session} = await host.master.onboardFolder({
      folderPath: workspacePath,
    });
    const sessionId = session.id;
    const {collab, sessionRunner} = host.master;
    const channelId = collab.getPrimaryChannelId(sessionId);
    const db = host.store.db;
    await host.master.updateSessionPermissionMode(sessionId, 'auto');
    const d = sessionRunner.journalStore.appendEntry({
      sessionId,
      channelId,
      turnId: 'decision',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: 'scope',
      status: 'pending',
      payload: {question: 'Layout?', options: [{id: 'list', label: 'List'}]},
    });
    const submit = () =>
      collab.queueDecision(
        sessionId,
        d.entryId,
        {optionId: 'list'},
        {mode: 'local'},
      );
    assert.throws(
      () =>
        collab.queueDecision(
          sessionId,
          d.entryId,
          {optionId: 'list'},
          {mode: 'local', permissionMode: 'full-access'},
        ),
      /permissions changed/,
    );
    assert.equal(
      sessionRunner.journalStore.getEntryById(d.entryId)?.status,
      'pending',
    );
    assert.equal(submit()?.alreadyResolved, false);
    const item = collab
      .listUnreadQueue(sessionId)
      .find(q => q.status === 'queued')!;
    const status = () =>
      db
        .prepare('SELECT status FROM v4_collab_unread_queue WHERE post_id=?')
        .get(item.postId)?.status;
    const drain = () => collab.drainUnreadQueue(sessionId, item.postId);
    db.exec(`CREATE TEMP TRIGGER local_delivery_failure BEFORE UPDATE OF status ON v4_collab_unread_queue
             WHEN OLD.status='processing' AND NEW.status='done'
             BEGIN SELECT RAISE(ABORT,'local delivery failure'); END`);
    await assert.rejects(drain(), /local delivery failure/);
    db.exec('DROP TRIGGER local_delivery_failure');
    assert.equal(status(), 'queued');
    assert.equal(submit()?.alreadyResolved, true);
    const original = join(root, 'original');
    renameSync(workspacePath, original);
    mkdirSync(workspacePath);
    assert.equal(await drain(), 0);
    assert.equal(status(), 'queued');
    renameSync(workspacePath, join(root, 'replacement'));
    renameSync(original, workspacePath);
    await host.master.updateSessionPermissionMode(sessionId, 'ask');
    assert.equal(await drain(), 0);
    assert.equal(status(), 'queued');
    await host.master.updateSessionPermissionMode(sessionId, 'auto');
    assert.equal(status(), 'done');
    assert.equal(await drain(), 0);
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) n FROM v4_collab_posts WHERE channel_id=? AND author_kind='human'",
        )
        .get(channelId)?.n,
      1,
    );
  } finally {
    await host.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('a workspace decision commits one durable chief queue item with the vote, including across restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'decision-queue-'));
  const workspacePath = join(root, 'project');
  mkdirSync(workspacePath);
  const config = {dataDir: join(root, 'state'), seedDemoOnEmpty: false};
  let host = new ForgeRuntime(config);
  try {
    const {session} = await host.master.onboardFolder({
      folderPath: workspacePath,
    });
    const channelId = host.master.collab.getPrimaryChannelId(session.id);
    const journal = host.master.sessionRunner.journalStore;
    const message = await host.master.collab.postToChannel(session.id, {
      channelId,
      content: '请从零开始开发并完成测试和最终交付',
      allowCli: false,
    });
    const wf = await host.master.specWorkflows.startWorkflow({
      workspacePath,
      changeId: 'goal',
      repoId: session.repoId,
      rawRequest: 'goal',
      sourcePost: {
        sessionId: session.id,
        channelId,
        messageId: message.post.id,
      },
    });
    const duplicate = await host.master.specWorkflows.startWorkflow({
      workspacePath,
      changeId: 'renamed-goal',
      repoId: session.repoId,
      rawRequest: 'goal',
      sourcePost: {
        sessionId: session.id,
        channelId,
        messageId: message.post.id,
      },
    });
    assert.equal(duplicate.id, wf.id);
    const scope = beginWorkflowScope(
      host.store,
      session.id,
      message.post.id,
      message.post.content,
      wf,
    );
    const item = journal.upsertStreamItem({
      sessionId: session.id,
      channelId,
      turnId: 'choice',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: 'choice',
      status: 'pending',
      payload: {
        workflowId: wf.id,
        question: 'Keep the original goal to start from scratch?',
        options: [{id: 'keep', label: 'Keep'}],
      },
    });
    const answer = () =>
      host.master.collab.queueDecision(
        session.id,
        item.entryId,
        {
          optionId: 'keep',
        },
        {mode: 'local'},
      );
    assert.equal(answer()?.alreadyResolved, false);
    const decisionPost = host.master.collab
      .listUnreadQueue(session.id)
      .find(q => q.summary.startsWith('决策确认：'))!;
    for (const content of [
      '现在进展如何？',
      '大概还要多久',
      '预计还要多久全部完成？',
      '还需要多少时间才能全部交付',
      '现在那些问题修复到什么程度了',
      '现在优化的进度如何了',
      '现在通过了吗',
      '有什么需要我点击确认的吗',
      '预计还要多久执行完啊',
      '这些问题现在解决到哪一步了？',
      'How much longer?',
    ]) {
      const progress = await host.master.collab.postToChannel(session.id, {
        channelId,
        content,
        composerRun: {mode: 'local'},
      });
      assert.equal(
        host.master.specWorkflows.recordUserInput(wf.id, {
          sessionId: session.id,
          channelId,
          messageId: progress.post.id,
        }).userInput?.digest,
        wf.userInput?.digest,
        content,
      );
      assert.equal(
        requestedDelivery(host.store.db, wf, progress.post.id),
        false,
      );
    }
    host.master.sessionRunner.turnMachine.startTurn({
      sessionId: session.id,
      channelId,
      sourcePostId: decisionPost.postId,
    });
    await host.stop();
    host = new ForgeRuntime(config);
    host.master.sessionRunner.turnMachine.reconcileInterruptedOnStartup();
    assert.equal(
      host.master.sessionRunner.journalStore.getTurn(decisionPost.postId)
        ?.errorKind,
      'runtime_restarted',
    );
    assert.equal(answer()?.alreadyResolved, true);
    const rows = host.store.db
      .prepare(
        "SELECT p.id,p.content,q.channel_id FROM v4_collab_unread_queue q JOIN v4_collab_posts p ON p.id=q.post_id WHERE q.session_id=? AND q.target_agent_id='chief-supervisor' AND q.status='queued' AND p.content LIKE '决策确认：%'",
      )
      .all(session.id);
    assert.deepEqual(
      rows.map(r => [r.content, r.channel_id]),
      [
        [
          '决策确认：Keep\n问题：Keep the original goal to start from scratch?',
          channelId,
        ],
      ],
    );
    assert.deepEqual(
      beginWorkflowScope(
        host.store,
        session.id,
        String(rows[0]?.id),
        String(rows[0]?.content),
      ),
      scope,
    );
    assert.equal(
      requestedDelivery(host.store.db, wf, String(rows[0]?.id)),
      true,
    );
    const key = 'workflow-scope:' + session.id;
    const originalScope = host.store.getMeta(key);
    host.store.setMeta(key, {postId: 'different', workflowId: 'other'});
    host.master.collab.resumeQueuedDecisions();
    const held = host.store.db
      .prepare('SELECT status FROM v4_collab_unread_queue WHERE post_id=?')
      .get(String(rows[0]?.id))?.status;
    host.store.setMeta(key, originalScope ?? null);
    host.master.collab.resumeQueuedDecisions();
    host.master.collab.resumeQueuedDecisions();
    assert.equal(
      host.store.db
        .prepare('SELECT status FROM v4_collab_unread_queue WHERE post_id=?')
        .get(String(rows[0]?.id))?.status,
      'done',
    );
    assert.equal(
      host.store.db
        .prepare(
          "SELECT count(*) n FROM v4_collab_posts WHERE session_id=? AND author_kind='human'",
        )
        .get(session.id)?.n,
      13,
    );
    const narrowed = await host.master.collab.postToChannel(session.id, {
      channelId,
      content: '这些问题修复到什么程度了？本次缩小范围，只改文档，不做开发。',
      allowCli: false,
    });
    assert.equal(requestedDelivery(host.store.db, wf, narrowed.post.id), false);
    assert.equal(
      requestedDelivery(host.store.db, wf, String(rows[0]?.id)),
      false,
    );
    const restore = await host.master.collab.postToChannel(session.id, {
      channelId,
      content: '恢复原范围，请完成开发、测试和最终交付。',
      allowCli: false,
    });
    const restored = host.master.specWorkflows.recordUserInput(wf.id, {
      sessionId: session.id,
      channelId,
      messageId: restore.post.id,
    });
    assert.equal(
      requestedDelivery(host.store.db, restored, restore.post.id),
      true,
    );
    const legacy = host.master.sessionRunner.journalStore.upsertStreamItem({
      sessionId: session.id,
      channelId,
      turnId: 'legacy',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: 'legacy',
      status: 'resolved',
      payload: {
        workflowId: wf.id,
        repairRound: 3,
        decidedBy: 'user',
        chosenLabel: '暂停',
        chosenOptionId: 'pause',
        question: '追加？',
      },
    });
    assert.equal(legacy.status, 'resolved');
    const pause = await host.master.collab.postToChannel(session.id, {
      channelId,
      content: '决策确认：暂停\n问题：追加？',
      allowCli: false,
    });
    assert.deepEqual(
      [held, requestedDelivery(host.store.db, restored, pause.post.id)],
      ['queued', false],
    );
    const stop = await host.master.collab.postToChannel(session.id, {
      channelId,
      content: '大概还要多久？先暂停开发，只做评审',
      allowCli: false,
    });
    assert.equal(requestedDelivery(host.store.db, wf, stop.post.id), false);
    assert.equal(
      requestedDelivery(host.store.db, wf, String(rows[0]?.id)),
      false,
    );
    host.store.db
      .prepare(
        "UPDATE v4_collab_unread_queue SET status='queued' WHERE post_id=?",
      )
      .run(decisionPost.postId);
    assert.equal(
      await host.master.collab.drainUnreadQueue(
        session.id,
        decisionPost.postId,
      ),
      0,
    );
    assert.equal(
      host.master.collab
        .listUnreadQueue(session.id)
        .find(q => q.postId === decisionPost.postId)?.status,
      'queued',
    );
  } finally {
    await host.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
