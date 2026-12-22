import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  batchInput,
  assignmentSupplement,
  evidenceCorrection,
  checkBatchReview,
  returnedReviewBatches,
  browserRecheck,
  nodeAssertionExcerpts,
  referencedSuiteFile,
  coverageSupplement,
  linkedCoverageDispute,
  linkedReviewSources,
  reviewParts,
  sourceDispute,
  pairSourceWithChecks,
} from '../../src/main/verification/testing/review-batches.ts';

test('an unexplained repair rejection needs correction and a reason cannot resolve a finding', () => {
  const issue = {id: '171dca572d60e0d3c674', openedRevision: 'before'};
  const input = {
    revision: 'after',
    openFindings: [issue],
    criteria: [],
    parts: ['+  render();'],
    repairs: {before: '+  render();'},
  } as unknown as Parameters<typeof checkBatchReview>[1];
  const rejection = {
    approved: false,
    revision: 'after',
    findings: [],
    rechecks: [],
  };
  const empty = JSON.stringify(rejection);
  assert.equal(checkBatchReview('review', input, empty).valid, false);
  const batch = batchInput(input, 0);
  assert.equal(evidenceCorrection(batch, empty), 'rejection');
  const reason =
    '171dca572d60e0d3c674 The display still repeats the initial value.';
  const explained = JSON.stringify({...rejection, unresolvedReason: reason});
  const result = checkBatchReview('review', input, explained);
  assert.equal(result.valid, true);
  assert.equal(result.approved, false);
  assert.equal(result.unresolvedReason, reason);
  assert.deepEqual(result.findings, [issue]);
  assert.equal(evidenceCorrection(batch, explained), undefined);
  assert.equal(
    checkBatchReview(
      'review',
      input,
      JSON.stringify({...rejection, approved: true, unresolvedReason: reason}),
    ).approved,
    false,
  );
});

test('a conflicting review needs an unchanged batch, a signed prior fix and fresh source evidence', () => {
  const file = 'src/limit.mjs';
  const anchor = '+  return Math.min(limit, value);';
  const evidence = '+  const limit = 80;';
  const parts = [
    ['diff --git a/' + file + ' b/' + file, evidence, anchor].join('\n'),
    'diff --git a/README.md b/README.md\n+new',
  ];
  const issue = {
    id: 'open',
    openedBy: 'current',
    openedRevision: 'next',
    criterionId: 'AC-1',
    summary: '`src/limit.mjs`, limit may be 100',
    kind: 'implementation',
    owner: 'core-builder',
  } as const;
  const current = {
    decision: 'REVIEW_REQUIRED',
    charge: 'formal',
    id: 'current',
    revision: 'next',
    taskId: 'review',
    specDigest: 'freeze',
    environment: 'env',
    tree: 'next-tree',
    dispatchId: 'dispatch',
    startedAt: 'start',
    finishedAt: 'end',
    reason: 'review',
    reports: [],
    files: [],
    findings: [issue],
  } satisfies Parameters<typeof sourceDispute>[2];
  const earlier = {
    ...current,
    decision: 'PASS',
    charge: 'recheck',
    id: 'prior',
    revision: 'base',
    tree: 'base-tree',
    findings: [
      {
        ...issue,
        id: 'priorIssue',
        openedRevision: 'old',
        openedBy: 'oldReview',
        summary: file + ', clamp required',
        verification: {evidenceId: 'prior', note: anchor},
      },
    ],
  } satisfies Parameters<typeof sourceDispute>[3];
  const previousParts = [parts[0]!, 'diff --git a/README.md b/README.md\n+old'];
  const dispute = sourceDispute(parts, previousParts, current, earlier);
  assert.ok(dispute);
  const testDiff =
    'diff --git a/limit.test.mjs b/limit.test.mjs\n+assert.equal(f(200), 80);';
  const suites = new Map([
    ['limit', {files: ['limit.test.mjs'], acceptanceCases: {'AC-1': 'clamps'}}],
  ]) as unknown as Parameters<typeof pairSourceWithChecks>[2];
  const packet = [parts[0]! + '\n' + parts[1]!, testDiff];
  const paired = pairSourceWithChecks(packet, dispute, suites, 'AC-1');
  assert.deepEqual(paired?.parts, [parts[0] + '\n' + testDiff, parts[1]]);
  assert.deepEqual(paired?.dispute.assignedTests, ['limit.test.mjs']);
  assert.equal(
    pairSourceWithChecks(packet, dispute, suites, 'other'),
    undefined,
  );
  assert.equal(
    pairSourceWithChecks(
      [packet[0]!, testDiff + 'x'.repeat(30000)],
      dispute,
      suites,
      'AC-1',
    ),
    undefined,
  );
  assert.equal(
    pairSourceWithChecks(paired!.parts, paired!.dispute, suites, 'AC-1'),
    undefined,
  );
  assert.equal(sourceDispute(parts, ['changed'], current, earlier), undefined);
  for (const patch of [
    {taskId: 'other'},
    {specDigest: 'changed'},
    {environment: 'other'},
    {findings: []},
    {id: 'other'},
  ])
    assert.equal(
      sourceDispute(parts, previousParts, current, {...earlier, ...patch}),
      undefined,
    );
  assert.equal(
    sourceDispute(
      parts,
      previousParts,
      {...current, charge: 'recheck'},
      earlier,
    ),
    undefined,
  );
  const input = {
    dispute,
    parts,
    revision: 'next',
    openFindings: [issue],
    repairs: {},
    criteria: [],
  } as unknown as Parameters<typeof checkBatchReview>[1];
  const reply = (session: string, recheck?: Record<string, string>) => ({
    sessionHash: session.repeat(64),
    text: JSON.stringify({
      revision: 'next',
      approved: true,
      findings: [],
      rechecks: recheck ? [recheck] : [],
    }),
  });
  const proof = {
    id: 'open',
    evidence,
    context: anchor,
    rationale:
      'The local constant is 80 and the function explicitly caps its output at that value.',
  };
  const last = reply('b');
  const verify = (r: Record<string, string>) =>
    checkBatchReview('verified', input, [reply('a', r), last]);
  assert.ok(verify(proof).approved);
  const partial = checkBatchReview('partial', input, [
    reply('a', proof),
    {
      sessionHash: 'b'.repeat(64),
      text: JSON.stringify({
        revision: 'next',
        approved: false,
        findings: [
          {kind: 'verification', summary: 'New issue in second batch'},
        ],
      }),
    },
  ]);
  assert.equal(partial.approved, false);
  assert.equal(
    partial.findings.find(f => f.id === issue.id)?.verification?.evidenceId,
    'partial',
  );
  assert.equal(partial.findings.filter(f => !f.verification).length, 1);
  for (const invalid of [
    {evidence: '+new'},
    {context: evidence},
    {evidence: anchor},
    {rationale: ''},
  ])
    assert.equal(verify({...proof, ...invalid}).approved, false);
  assert.equal(
    checkBatchReview('missing', input, [reply('a', proof)]).approved,
    false,
  );
  assert.equal(
    checkBatchReview('reject', input, [
      {
        sessionHash: 'c'.repeat(64),
        text: '{"approved":false,"revision":"next","findings":[],"rechecks":[]}',
      },
    ]).findings[0]?.id,
    issue.id,
  );
});

test('a browser finding stays bound to its assigned file, executed case and fresh independent assertion', () => {
  const file = 'tests/page.spec.js';
  const issue = {
    id: 'reopen',
    kind: 'verification',
    owner: 'qa-visual-verifier',
    criterionId: 'AC-1',
    openedBy: 'review',
    openedRevision: 'prev',
    summary: '`tests/page.spec.js`：缺少浏览器重开的执行证据',
  } as const;
  const suites = new Map([
    [
      'web',
      {
        framework: 'playwright' as const,
        level: 'acceptance' as const,
        timeoutMs: 5000,
        afterCoding: true,
        files: [file],
        acceptanceCases: {'AC-1': 'reopens'},
      },
    ],
  ]);
  assert.equal(referencedSuiteFile(issue, suites), file);
  assert.equal(
    referencedSuiteFile({...issue, summary: file + '.bak: old'}, suites),
    undefined,
  );
  const line = '+  expect(reopened.title).toBe(before);';
  const other = '+  expect(button.enabled).toBe(true);';
  const diff = [
    'diff --git a/' + file + ' b/' + file,
    'new file mode 100644',
    "+test('reopens', async()=>{",
    line,
    '+});',
    "+test('button', async()=>{",
    other,
    '+});',
  ].join('\n');
  const target = browserRecheck([diff], [issue], suites);
  assert.deepEqual(target?.cases[issue.id]?.lines, [line]);
  assert.equal(
    browserRecheck([diff + '\n' + diff], [issue], suites),
    undefined,
  );
  const input = {
    revision: 'now',
    parts: [diff],
    openFindings: [issue],
    browserEvidence: {target},
    criteria: [],
    repairs: {prev: '+unrelated'},
  } as unknown as Parameters<typeof checkBatchReview>[1];
  const approve = (
    caseName: string,
    evidence: string,
    rationale = 'Reopening returns the previously recorded title.',
  ) =>
    checkBatchReview(
      'new-review',
      input,
      JSON.stringify({
        approved: true,
        revision: 'now',
        findings: [],
        rechecks: [{id: 'reopen', caseName, evidence, rationale}],
      }),
    ).approved;
  assert.equal(approve('reopens', line), true);
  assert.equal(approve('button', line), false);
  assert.equal(approve('reopens', other), false);
  assert.equal(approve('reopens', '+unrelated'), false);
  assert.equal(approve('reopens', line, ''), false);
});

test('an executed suite in another batch needs both quotations and stays within the review limit', () => {
  const file = 'tests/data.test.js';
  const line = '+  assert.equal(actual, expected);';
  const diff = [
    'diff --git a/' + file + ' b/' + file,
    'new file mode 100644',
    '+// assert.ok(true)',
    line,
    line,
  ].join('\n');
  const suites = new Map([
    [
      'data',
      {
        framework: 'node' as const,
        level: 'unit' as const,
        timeoutMs: 5000,
        afterCoding: true,
        files: [file],
        acceptanceCases: {'AC-2': 'saves'},
      },
    ],
  ]);
  const excerpts = nodeAssertionExcerpts([diff, 'browser'], 1, suites);
  assert.deepEqual(excerpts, [{suite: 'data', files: [{file, lines: [line]}]}]);
  assert.equal(
    nodeAssertionExcerpts([diff, diff, 'browser'], 2, suites),
    undefined,
  );
  assert.equal(
    nodeAssertionExcerpts([diff, 'x'.repeat(29999)], 1, suites),
    undefined,
  );
  const web = '+  expect(page).toHaveTitle(title);';
  const input = {
    revision: 'current',
    parts: ['browser'],
    criteria: [],
    repairs: {},
    openFindings: [{id: 'i', kind: 'verification'}],
    browserEvidence: {
      target: {index: 0, cases: {i: {name: 'view', lines: [web]}}},
      supporting: excerpts,
    },
  } as unknown as Parameters<typeof checkBatchReview>[1];
  const closes = (evidence: string, supportingAssertion?: string) =>
    checkBatchReview(
      'next',
      input,
      JSON.stringify({
        approved: true,
        revision: 'current',
        findings: [],
        rechecks: [
          {
            id: 'i',
            caseName: 'view',
            evidence,
            supportingAssertion,
            rationale: 'Compares the saved record and the visible title.',
          },
        ],
      }),
    ).approved;
  assert.equal(closes(web), false);
  assert.equal(closes(line, web), false);
  assert.equal(closes(web, '+  assert.ok(true);'), false);
  assert.equal(closes(web, line), true);
});

test('each returned issue needs a citation from its own repair and a separate review of every batch', () => {
  const header = (file: string) => 'diff --git a/' + file + ' b/' + file + '\n';
  const parts = [
    header('start.ts') + '+start();',
    header('other.ts') + 'new file mode 100644\n+other();',
    header('finish.ts') + '+finish();',
  ];
  const repairs = {first: parts[0]!, second: parts[2]!};
  const openFindings = ['first', 'second'].map(id => ({
    id,
    kind: 'implementation' as const,
    owner: 'core-builder' as const,
    openedBy: 'returned',
    summary: id,
    openedRevision: id,
  }));
  const input = {
    revision: 'current',
    parts,
    criteria: [],
    repairs,
    openFindings,
    returnBatches: returnedReviewBatches(parts, repairs, openFindings),
  } as unknown as Parameters<typeof checkBatchReview>[1];
  const reply = (key: string, id?: string, evidence?: string) => ({
    sessionHash: key.repeat(64),
    text: JSON.stringify({
      approved: true,
      revision: 'current',
      findings: [],
      rechecks: id ? [{id, evidence}] : [],
    }),
  });
  const first = reply('a', 'first', '+start();');
  const middle = reply('b');
  const last = reply('c', 'second', '+finish();');
  const check = (...r: (typeof first)[]) =>
    checkBatchReview('review', input, r);
  const result = check(first, middle, last);
  assert.equal(result.approved, true);
  assert.deepEqual(
    result.findings.map(f => f.verification?.note),
    ['+start();', '+finish();'],
  );
  assert.equal(check(first, last).approved, false);
  assert.equal(
    check(first, middle, reply('c', 'second', '+start();')).approved,
    false,
  );
  assert.equal(check(last, middle, first).approved, false);

  const strict = {...input, requireBatchBasis: true} as const;
  const cited = (r: typeof first, evidence: string) => ({
    ...r,
    text: JSON.stringify({
      ...JSON.parse(r.text),
      basis: {evidence, rationale: 'This line calls the expected operation.'},
    }),
  });
  const review = (r: typeof first) =>
    checkBatchReview('review', strict, [
      cited(first, '+start();'),
      r,
      cited(last, '+finish();'),
    ]);
  assert.equal(review(middle).approved, false);
  assert.equal(review(cited(middle, '+start();')).approved, false);
  assert.equal(review(cited(middle, '+other();')).approved, true);
  const empty = JSON.stringify({
    revision: 'current',
    approved: false,
    findings: [],
    rechecks: [],
  });
  const scope = batchInput(strict, 0);
  assert.equal(evidenceCorrection(scope, empty), 'rejection');
  assert.equal(
    evidenceCorrection(scope, empty.replace('current', 'old')),
    undefined,
  );
  const reason = JSON.stringify({
    ...JSON.parse(empty),
    unresolvedReason: 'The first branch cannot reach the expected operation.',
  });
  assert.equal(evidenceCorrection(scope, reason), undefined);
  const blocked = checkBatchReview('review', strict, [
    {...first, text: reason},
  ]);
  assert.equal(blocked.valid, true);
  assert.equal(blocked.approved, false);
  assert.equal(blocked.findings.filter(f => !f.verification).length, 2);

  const action = "+await input.press('Enter');";
  const proof = '+await expect(page).toHaveTitle("submitted");';
  const diff = parts.map((p, i) =>
    i === 2
      ? p.replace(
          '+finish();',
          [
            'new file mode 100644',
            '+finish();',
            '+await submit.click();',
            action,
            proof,
          ].join('\n'),
        )
      : p,
  );
  const dispute = {
    issueId: 'gap',
    criterionId: 'ac',
    assigned: 'other.ts',
    browser: 'finish.ts',
  };
  const supplement = assignmentSupplement(diff, dispute, 'test both controls');
  assert.equal(supplement?.index, 1);
  assert.equal(
    assignmentSupplement(
      diff.map(p => p.replace('new file mode 100644\n+other', '+other')),
      dispute,
      'test both controls',
    ),
    undefined,
  );
  assert.equal(
    assignmentSupplement(diff, dispute, 'X'.repeat(30000)),
    undefined,
  );
  const revised = {
    ...strict,
    parts: diff,
    supplement,
    openFindings: [
      ...openFindings,
      {
        ...openFindings[0]!,
        kind: 'verification' as const,
        id: 'gap',
        openedRevision: 'current',
      },
    ],
  };
  const verifyGap = (evidence: string) =>
    checkBatchReview('review', revised, [
      cited(first, '+start();'),
      cited(
        {
          ...middle,
          text: JSON.stringify({
            ...JSON.parse(middle.text),
            rechecks: [
              {
                id: 'gap',
                evidence,
                rationale:
                  'The title changes to submitted for the two input methods.',
              },
            ],
          }),
        },
        '+other();',
      ),
      cited(last, '+finish();'),
    ]);
  assert.equal(verifyGap(action).approved, false);
  assert.equal(verifyGap(proof).approved, true);
  assert.throws(
    () => returnedReviewBatches(parts.slice(0, 2), repairs, openFindings),
    /Missing returned/,
  );
});

test('every diff batch needs its own approval for this revision', () => {
  const input = {
    revision: 'candidate',
    parts: ['first', 'second'],
    criteria: [],
    repairs: {},
    openFindings: [],
  } as unknown as Parameters<typeof checkBatchReview>[1];
  const text = JSON.stringify({
    revision: 'candidate',
    approved: true,
    findings: [],
  });
  const first = {sessionHash: 'a'.repeat(64), text};
  const second = {sessionHash: 'b'.repeat(64), text};
  const check = (...rows: (typeof first)[]) =>
    checkBatchReview('review', input, rows).approved;
  assert.equal(check(first, second), true);
  assert.equal(check(first), false);
  assert.equal(check(first, first), false);
  assert.equal(
    check(first, {...second, text: text.replace('candidate', 'old')}),
    false,
  );
  assert.equal(
    check(first, {...second, text: text.replace('true', 'false')}),
    false,
  );
});

test('large changes retain whole files and reject truncated evidence', async () => {
  const diff = (name: string) =>
    'diff --git a/' + name + ' b/' + name + '\n+' + name.repeat(16000);
  const files = [diff('a'), diff('b')] as const;
  const split = (last: string) =>
    reviewParts(
      async args => {
        if (args.includes('--name-only')) return 'a\0b\0';
        if (args.at(-1) === '--') return files.join('\n');
        return args.at(-1) === 'a' ? files[0] : last;
      },
      'base',
      'head',
    );
  assert.deepEqual(await split(files[1]), files);
  await assert.rejects(split(files[1] + ' output truncated'), /oversized/);
  await assert.rejects(split(files[1] + files[1]), /oversized/);
});

test('cross-suite recheck requires an independent citation from the omitted frozen suite', () => {
  const parts = [
    'diff --git a/domain.test.js b/domain.test.js\nnew file mode 100644\n+assert.equal(state.reset, true);',
    'diff --git a/page.spec.js b/page.spec.js\nnew file mode 100644\n+expect(page.title).toBeDefined();',
  ];
  const suite = (id: string, file: string) => ({
    framework: 'node' as const,
    level: 'unit' as const,
    timeoutMs: 1000,
    afterCoding: false,
    files: [file],
    acceptanceCases: {[id]: 'assert ' + id},
  });
  const suites = new Map([
    ['domain', suite('AC-01', 'domain.test.js')],
    ['page', suite('AC-02', 'page.spec.js')],
  ]);
  const issue = {
    id: 'issue',
    openedRevision: 'rev',
    openedBy: 'previous',
    kind: 'verification',
    criterionId: 'AC-01',
    summary: 'page.spec.js: missing reset check',
  };
  const previous = {
    decision: 'REVIEW_REQUIRED',
    charge: 'formal',
    id: 'previous',
    environment: 'test',
    revision: 'rev',
    tree: 'tree',
    findings: [issue],
  } as unknown as NonNullable<Parameters<typeof coverageSupplement>[2]>;
  const supplement = coverageSupplement(
    parts,
    suites,
    previous,
    'rev',
    'tree',
    'test',
  );
  assert.ok(supplement);
  const diff = [
    'diff --git a/domain.test.js b/domain.test.js',
    'new file mode 100644',
    '@@ -0,0 +1,7 @@',
    '+// ' + 'x'.repeat(31000),
    "+describe('module', () => {",
    "+  test('assert AC-01（边界）', () => {",
    '+    assert.equal(state.reset, true);',
    '+  });',
    "+  test('assert AC-010', () => { assert.fail(); });",
    '+});',
  ].join('\n');
  const focused = coverageSupplement(
    [diff, parts[1]!],
    suites,
    {
      ...previous,
      findings: previous.findings?.map(f => ({
        ...f,
        summary: 'page.spec.js 的检查未覆盖重置',
      })),
    },
    'rev',
    'tree',
    'test',
  );
  assert.deepEqual(focused?.evidence.issue, [
    '+    assert.equal(state.reset, true);',
  ]);
  assert.ok(!focused?.excerpts['domain.test.js']?.includes('assert.fail'));
  assert.equal(
    coverageSupplement(parts, suites, previous, 'rev', 'different', 'test'),
    undefined,
  );
  assert.equal(
    coverageSupplement(
      parts,
      suites,
      {...previous, charge: 'recheck'},
      'rev',
      'tree',
      'test',
    ),
    undefined,
  );
  const input = {
    supplement,
    parts,
    revision: 'rev',
    openFindings: [issue],
    repairs: {},
    criteria: [],
  } as unknown as Parameters<typeof checkBatchReview>[1];
  const reply = (session: string, evidence?: string) => ({
    sessionHash: session.repeat(64),
    text: JSON.stringify({
      revision: 'rev',
      approved: true,
      findings: [],
      rechecks: evidence
        ? [
            {
              id: 'issue',
              evidence,
              rationale: 'The reset flag is explicitly asserted.',
            },
          ]
        : [],
    }),
  });
  const good = reply('b', '+assert.equal(state.reset, true);');
  const first = reply('a');
  assert.ok(checkBatchReview('next', input, [first, good]).approved);
  assert.ok(!checkBatchReview('next', input, [first, reply('b')]).approved);
  assert.ok(
    !checkBatchReview('next', input, [
      first,
      reply('b', '+expect(page.title).toBeDefined();'),
    ]).approved,
  );
  assert.ok(!checkBatchReview('next', input, [good, first]).approved);

  const linkedParts = [
    [
      'diff --git a/domain.test.js b/domain.test.js',
      'new file mode 100644',
      '@@ -0,0 +1,4 @@',
      "+const state = require('./state.js');",
      "+test('assert AC-01', () => {",
      '+assert.equal(state.reset, true);',
      '+});',
    ].join('\n'),
    parts[1]!,
    'diff --git a/state.js b/state.js\nnew file mode 100644\n@@ -0,0 +1 @@\n+exports.reset = true;',
  ];
  const current = {
    ...previous,
    id: 'recheck',
    charge: 'recheck' as const,
    findings: [
      ...previous.findings!,
      {
        ...previous.findings![0]!,
        id: 'second',
        openedBy: 'recheck',
        summary: 'domain.test.js: initial state is not set',
      },
    ],
  };
  const imports = linkedReviewSources(linkedParts, suites);
  const dispute = (tree: string) =>
    linkedCoverageDispute(
      linkedParts,
      suites,
      {...current, tree},
      previous,
      imports,
    );
  assert.equal(dispute('changed'), undefined);
  const linked = dispute('tree');
  assert.ok(linked);
  const linkedInput = {
    ...input,
    parts: linkedParts,
    openFindings: current.findings,
    supplement: {...linked.earlier, linked, resolvedSupplement: undefined},
    imports,
  };
  const resolve = (context: string) =>
    checkBatchReview('new', linkedInput, [
      {
        sessionHash: 'a'.repeat(64),
        text: JSON.stringify({
          revision: 'rev',
          approved: true,
          findings: [],
          rechecks: [
            {
              id: 'second',
              evidence: '+assert.equal(state.reset, true);',
              context,
              rationale:
                'The imported state exports the reset flag checked by this assertion.',
            },
          ],
        }),
      },
      good,
      reply('c'),
    ]).approved;
  assert.ok(resolve('+exports.reset = true;'));
  assert.ok(!resolve('+assert.equal(state.reset, true);'));
  assert.ok(!resolve('+exports.reset = false;'));
});
