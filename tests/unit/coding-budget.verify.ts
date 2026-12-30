import {
  confirmReturnAllowance,
  hasReturnedRegression,
} from '../../src/main/verification/testing/candidate-return.ts';
import {initChiefThreadSchema} from '../../src/main/persistence/chief-thread-schema.ts';
import {
  browserDraftIssue,
  protectTest,
  draftCaseIssue,
  failedDraftCase,
  preservesDraftCase,
  semanticEdits,
} from '../../src/main/bots/scoped-bot-edit.ts';
import {
  budgetState,
  classifyFailure,
  recoveryStep,
} from '../../src/main/orchestration/coding-budget.ts';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {OrchestrationStore} from '../../src/main/orchestration/store.ts';
import {
  authorizeCodingRetry,
  codingBudget,
  codingFailure,
  incompleteCheck,
  frozenDispatch,
  verificationStarted,
} from '../../src/main/orchestration/coding-budget.ts';

test('frozen reservations survive restart, reject stale grants and charge only distinct verified attempts', () => {
  const root = mkdtempSync(join(tmpdir(), 'coding-budget-'));
  const path = join(root, 'state.sqlite');
  let db = new DatabaseSync(path);
  const other = new DatabaseSync(path);
  try {
    let orch = new OrchestrationStore(db);
    const run = orch.createRun({sessionId: 's', objective: 'test'});
    const task = orch.createTask({
      runId: run.id,
      title: 'task',
      spec: 'test',
      quality: {workflowId: 'w', stage: 'coding'},
    });
    const params = {
      taskId: task.id,
      runId: run.id,
      providerKey: 'codex',
      assigneeHandle: 'worker',
      immediateStart: true,
      retryFailed: true,
      frozenCard: {
        repo: 'r',
        workflow: 'w',
        fingerprint: 'f',
        card: '1',
        owner: 'worker',
        lane: 'business',
      },
    } as const;
    function dispatch() {
      orch.qualityAdmission = () => {};
      return orch.dispatchTask(params);
    }
    function fail(reason: string, content?: string) {
      const {dispatch: d, dispatchCapability} = dispatch();
      const concurrent = new OrchestrationStore(other);
      concurrent.qualityAdmission = () => {};
      assert.throws(() => concurrent.dispatchTask(params));
      if (content) {
        verificationStarted(db, d.id, 'tree' + content, content);
        verificationStarted(db, d.id, 'tree' + content, content);
      }
      const category = codingFailure(db, d.id, reason);
      orch.settleWorkerReport({
        dispatchCapability,
        taskId: task.id,
        dispatchId: d.id,
        outcome: 'failed',
        result: {reason},
      });
      return {category, id: d.id};
    }
    assert.equal(fail('128,000 bytes settings-1280.png').category, 'context');
    assert.equal(fail('EMPTY_PROPOSAL').category, 'protocol');
    const empty = fail('EMPTY_PROPOSAL: changed text');
    assert.throws(dispatch, /NO_PROGRESS/);
    assert.equal(
      orch.authorizeCodingRetry('other', task.id, empty.id, 'new evidence'),
      false,
    );
    assert.equal(
      orch.authorizeCodingRetry('s', task.id, empty.id, 'new evidence'),
      true,
    );
    assert.equal(
      orch.authorizeCodingRetry('s', task.id, empty.id, 'duplicate'),
      false,
    );
    assert.equal(fail('failed assertion', 'A').category, 'verification');
    fail('failed assertion', 'B');
    db.close();
    db = new DatabaseSync(path);
    orch = new OrchestrationStore(db);
    assert.equal(codingBudget(db, task.id)?.remaining.business, 2);
    const next = dispatch();
    assert.throws(
      () => verificationStarted(db, next.dispatch.id, 'new', 'A'),
      /NO_PROGRESS/,
    );
    assert.equal(codingBudget(db, task.id)?.candidates, 2);
  } finally {
    other.close();
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('test edits cannot remove assertions, lower thresholds or skip failures', () => {
  const finding =
    'TEST_QUALITY: Happy-path-only test diff across tests/x.spec.mjs';
  assert.equal(classifyFailure(finding, false), 'protocol');
  assert.ok(recoveryStep('protocol', finding, false));
  assert.equal(classifyFailure(finding, true), 'verification');
  assert.equal(recoveryStep('blocked', finding, false), null);
  assert.equal(
    classifyFailure('scope violation: ' + finding, false),
    'blocked',
  );
  const test = "test('AC-1',()=>{\nexpect(count).toBe(8);\n});";
  for (const changed of [
    test.replace('8', '7'),
    test.replace('test(', 'test.skip('),
    '',
    test.replace('expect(count).toBe(8);', ''),
  ])
    assert.equal(protectTest(test, changed), false);
  assert.ok(protectTest(test, test + '\n// retain'));
  const suite =
    "test('list',async()=>{\nawait setup();\nawait expect(rows).toHaveCount(3);\n});";
  const fixed = suite.replace('await setup()', 'await openList()');
  assert.match(browserDraftIssue(suite, fixed, false)!, /append/);
  assert.equal(browserDraftIssue(suite, fixed, true), undefined);
  assert.match(
    browserDraftIssue(suite, fixed, true, ['list'])!,
    /passing case/,
  );
  assert.match(
    browserDraftIssue(suite, fixed.replace('Count(3)', 'Count(1)'), true)!,
    /toHaveCount\(3\)/,
  );
  assert.ok(
    browserDraftIssue(suite, fixed.replace('test(', 'test.skip('), true),
  );
  const source = new Map([['src/a.js', 'const n=1;']]);
  assert.equal(
    semanticEdits(
      new Map([['src/a.js', '// fake progress\nconst n = 1;']]),
      source,
    ),
    '',
  );
  assert.ok(semanticEdits(new Map([['src/a.js', 'const n = 2;']]), source));
  assert.equal(
    recoveryStep(
      'verification',
      'Verification failed on test: timeout true',
      true,
    ),
    null,
  );
});
test('a failed stateful draft can insert an omitted transition without replacing the exercised sequence or expected results', () => {
  const path = 'tests/flow.test.mjs';
  const command = 'node --test ' + path;
  const log =
    'Verification failed on fixture\n' +
    command +
    '\ntest at tests/flow.test.mjs:2:1\nAssertionError [ERR_ASSERTION]';
  const prior = [
    "import { begin, apply } from '../src/flow.mjs';",
    "test('flow', () => {",
    '  let now = 2;',
    '  let flow = begin(now);',
    "  flow = apply(flow, 'first').state;",
    '  now = 5;',
    "  flow = apply(flow, 'second').state;",
    '  assert.deepEqual(flow.result, {',
    '    count: 2, elapsed: 3,',
    '  });',
    '  validate(flow);',
    '});',
    "test('passing', other);",
  ].join('\n');
  const span = failedDraftCase(path, prior, command, log);
  assert.ok(span);
  const fixed = prior
    .replace('{ begin,', '{ advance, begin,')
    .replace('  now = 5;', '  flow = advance(flow, now);\n  now = 5;');
  assert.ok(preservesDraftCase(prior, fixed, span));
  const commented = (text: string) => '/*\n' + text.replace(';\n', ';\n*/\n');
  assert.equal(
    preservesDraftCase(commented(prior), commented(fixed), {...span, first: 3}),
    false,
  );
  for (const bad of [
    fixed.replace('let now', 'const advance = () => ({}); let now'),
    fixed.replace('let now', 'const apply = () => ({}); let now'),
    fixed.replace('count: 2', 'count: 0'),
    fixed.replace('now = 5', 'now = 2'),
    fixed.replace('advance(flow, now)', '{ result: {} }'),
    fixed.replace('advance, begin', 'advance, fake as begin'),
    fixed.replace('flow.mjs', 'other.mjs'),
    fixed.replace("  flow = apply(flow, 'second').state;", ''),
    fixed.replace('validate(flow);', 'return;'),
    fixed.replace("test('passing'", "test.skip('passing'"),
  ])
    assert.ok(!preservesDraftCase(prior, bad, span));
});

test('only an actual failed new test can correct its fixture without losing a check', () => {
  const path = 'tests/store.test.mjs';
  const testSource =
    "import test from 'node:test';\ntest('reset', () => {\n  const store = empty();\n  store.clear();\n  assert.equal(store.size, 2);\n  assert.equal(store.size, 0);\n});\ntest('other', check);";
  const command = 'node --test ' + path;
  const log =
    'Verification failed on fixture\n' +
    command +
    '\ntest at tests\\store.test.mjs:2:1\nAssertionError [ERR_ASSERTION]';
  const span = failedDraftCase(path, testSource, command, log);
  assert.ok(span);
  const unlocated = log.replace(
    'on fixture',
    'on fixture: entry npm test (exit 1, timeout false).',
  );
  assert.equal(
    failedDraftCase(path, testSource, command, unlocated),
    undefined,
  );
  assert.deepEqual(
    failedDraftCase(
      path,
      testSource,
      command,
      unlocated.replace('false).', 'false). Failed step:'),
    ),
    span,
  );
  const suite = 'node --test tests/input.test.mjs ' + path;
  const suiteLog = log.replace(command, suite);
  assert.deepEqual(failedDraftCase(path, testSource, suite, suiteLog), span);
  assert.equal(failedDraftCase(path, testSource, command, suiteLog), undefined);
  assert.equal(
    failedDraftCase(
      path,
      testSource,
      suite,
      suiteLog + '\ntest at tests/input.test.mjs:1:1',
    ),
    undefined,
  );
  assert.equal(
    failedDraftCase(
      path,
      testSource,
      command,
      log.replace(command, 'node --test tests/base.test.mjs\n' + command),
    ),
    undefined,
  );
  assert.equal(
    failedDraftCase(path, testSource, command, log.replace('2:1', '3:1')),
    undefined,
  );
  assert.equal(
    failedDraftCase(
      path,
      testSource,
      command,
      log
        .replace('store.test', 'different.test')
        .replace('store.test', 'different.test'),
    ),
    undefined,
  );
  assert.equal(
    failedDraftCase(path, testSource, 'node --test tests/other.test.mjs', log),
    undefined,
  );
  assert.equal(
    failedDraftCase(path, testSource, command, log + '\ntimeout true'),
    undefined,
  );
  const fixed = testSource
    .replace('empty();\n  store.clear();', 'populated();')
    .replace('size, 2);', 'size, 2);\n  store.clear();');
  assert.ok(preservesDraftCase(testSource, fixed, span));
  const append =
    fixed + "\ntest('mapped', () => { assert.equal(empty().size, 0); });";
  assert.ok(preservesDraftCase(testSource, append, span, ['mapped']));
  const changedCheck = append
    .replace('size, 2', 'size, 1')
    .replace(
      'assert.equal(empty().size, 0);',
      'for (const x of []) { assert.equal(x, 0); }',
    );
  const issue = draftCaseIssue(testSource, changedCheck, span, ['mapped']);
  assert.ok(issue);
  assert.match(issue, /assertion #1/);
  assert.match(issue, /Append only missing/);
  assert.equal(classifyFailure(issue, false), 'protocol');
  assert.equal(classifyFailure(issue, true), 'verification');
  assert.ok(recoveryStep('protocol', issue, false));
  assert.ok(!preservesDraftCase(testSource, changedCheck, span, ['mapped']));
  for (const changed of [
    append.replace('mapped', 'another'),
    append.replace('assert.equal(empty().size, 0);', ''),
    append.replace('assert.equal(empty()', 'return; assert.equal(empty()'),
    append.replace("'mapped', ()", "'mapped', (assert)"),
    append.replace(
      'assert.equal(empty()',
      'const assert = pretend; assert.equal(empty()',
    ),
    append + '\nsetup();',
    append.replace('other', 'different'),
  ])
    assert.ok(!preservesDraftCase(testSource, changed, span, ['mapped']));
  assert.ok(!preservesDraftCase(testSource, append, span));
  for (const changed of [
    fixed.replace('size, 2', 'size, 0'),
    fixed.replace('store.clear();', 'return;'),
    fixed.replace('  store.clear();', ''),
    fixed.replace(
      '  assert.equal(store.size, 2);',
      '  if (false) {\n  assert.equal(store.size, 2);\n  }',
    ),
    fixed.replace(
      '  assert.equal(store.size, 0);',
      '  const text = \x60\n  assert.equal(store.size, 0);\n\x60;',
    ),
    fixed.replace('other', 'unrelated'),
    fixed.replace("test('reset", "test.skip('reset"),
    fixed.replace('  assert.equal(store.size, 2);', ''),
    fixed.replace('  store.clear();', '  if (false) {'),
  ])
    assert.ok(!preservesDraftCase(testSource, changed, span));
});

test('mixed pre-candidate failures expose the existing three-attempt resume stop without spending a revision', () => {
  const rows = (['context', 'protocol', 'context'] as const).map(
    (failure, i) => ({
      dispatch: String(i),
      task: 'a',
      lane: 'business' as const,
      status: 'failed',
      candidate: null,
      failure,
      grant_reason: null,
    }),
  );
  assert.equal(budgetState(rows.slice(0, 2), 2).reason, null);
  const halted = budgetState(rows, 3);
  assert.equal(halted.reason, 'NO_PROGRESS');
  assert.equal(halted.remaining.business, 3);
  assert.equal(halted.remaining.task, 7);
  const granted = [
    ...rows.slice(0, 2),
    {...rows[2]!, grant_reason: 'progress'},
  ];
  assert.equal(budgetState(granted, 3).reason, null);
  assert.equal(budgetState(granted, 80).reason, 'RESOURCE_LIMIT');
  assert.equal(
    budgetState(
      [
        {...rows[0]!, candidate: 'tested', failure: 'verification'},
        ...rows.slice(1),
      ],
      3,
    ).reason,
    null,
  );
});

test('acceptance corrections and workflow ceiling remain separate from business', () => {
  const rows = ['initial', 'one', 'two'].map(candidate => ({
    dispatch: candidate,
    candidate,
    task: 'a',
    lane: 'acceptance' as const,
    status: 'failed',
    failure: 'verification' as const,
    grant_reason: null,
  }));
  assert.equal(budgetState(rows, 3).reason, 'REVISION_LIMIT');
  assert.equal(budgetState(rows, 3).remaining.business, 3);
  assert.equal(budgetState(rows.slice(0, 1), 80).reason, 'RESOURCE_LIMIT');
});

test('a browser launch interrupted before execution keeps the bound dispatch without spending a tested candidate', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const orch = new OrchestrationStore(db);
    initChiefThreadSchema(db);
    db.exec(
      "CREATE TABLE v4_master_sessions(id TEXT PRIMARY KEY); INSERT INTO v4_master_sessions VALUES('session')",
    );
    orch.qualityAdmission = () => {};
    const run = orch.createRun({sessionId: 'session', objective: 'exercise'});
    const task = orch.createTask({
      runId: run.id,
      title: 'scope',
      spec: 'contract',
      quality: {workflowId: 'wf', stage: 'coding'},
    });
    const dispatch = () =>
      orch.dispatchTask({
        runId: run.id,
        taskId: task.id,
        worktreePath: 'tree',
        providerKey: 'codex',
        assigneeHandle: 'core-builder',
        immediateStart: true,
        retryFailed: true,
        frozenCard: {
          repo: 'project',
          workflow: 'wf',
          card: 'card-A',
          fingerprint: 'snapshot',
          owner: 'core-builder',
          lane: 'business',
        },
      });
    const first = dispatch();
    db.prepare(
      "INSERT INTO chief_threads(id,session_id,source_session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,orca_task_id,dispatch_id,worktree_path) VALUES('thread','session','session','project','core-builder','task','g','coding','running','[]','now',?,?,'tree')",
    ).run(task.id, first.dispatch.id);
    const owner = () =>
      frozenDispatch(db, 'session', 'project', 'wf', 'card-A');
    assert.equal(owner()?.task, task.id);
    for (const key of [
      ['session', 'project', 'wf', task.id],
      ['foreign', 'project', 'wf', 'card-A'],
      ['session', 'project', 'other', 'card-A'],
      ['session', 'other', 'wf', 'card-A'],
    ] as const)
      assert.equal(
        frozenDispatch(db, key[0], key[1], key[2], key[3]),
        undefined,
      );
    verificationStarted(db, first.dispatch.id, 'a', 'proposal');
    incompleteCheck(db, first.dispatch.id, 'infrastructure');
    const fail = (d: typeof first) =>
      orch.settleWorkerReport({
        dispatchCapability: d.dispatchCapability,
        taskId: task.id,
        dispatchId: d.dispatch.id,
        outcome: 'failed',
        result: {reason: 'failed'},
      });
    assert.equal(
      codingFailure(db, first.dispatch.id, 'failed'),
      'infrastructure',
    );
    fail(first);
    assert.equal(codingBudget(db, task.id)?.candidates, 0);
    const second = dispatch();
    assert.equal(owner(), undefined);
    verificationStarted(db, second.dispatch.id, 'a', 'proposal');
    assert.equal(
      codingFailure(
        db,
        second.dispatch.id,
        'failed assertion containing ENOENT and PNG_CONTEXT',
      ),
      'verification',
    );
    fail(second);
    incompleteCheck(db, second.dispatch.id, 'context');
    assert.equal(codingBudget(db, task.id)?.candidates, 1);
    const third = dispatch();
    assert.throws(
      () => verificationStarted(db, third.dispatch.id, 'a', 'proposal'),
      /NO_PROGRESS/,
    );
  } finally {
    db.close();
  }
});

test('a paired return cannot be split, reordered or redirected to a different file', () => {
  const targets = ['app', 'browser'].map((code, i) => ({
    code,
    taskId: 'card-' + i,
    threadId: 'thread-' + i,
    dispatchId: 'prior-' + i,
    previousCommit: 'rev-' + i,
    issueId: 'issue-' + i,
    criterionId: 'AC-' + i,
    observation: 'observed',
  }));
  const nodes = targets.map(({code, dispatchId, criterionId}, i) => ({
    code,
    dispatchId,
    extraNodeRepair: i === 0,
    restriction: {
      criterionId,
      dispatchId,
      lane: i === 0 ? ('business' as const) : ('acceptance' as const),
      file: i === 0 ? 'src/app.mjs' : 'tests/site.spec.mjs',
      attempt: 12,
      taskId: 'orch-' + i,
    },
  }));
  const expected = {
    reviewDispatchId: 'review',
    systemDispatchId: 'system',
    nodes,
  };
  const chosen = {...expected, note: 'Only this candidate'};
  assert.deepEqual(confirmReturnAllowance(expected, targets, chosen), chosen);
  assert.throws(() =>
    confirmReturnAllowance(expected, targets.slice(0, 1), {
      ...chosen,
      nodes: nodes.slice(0, 1),
    }),
  );
  assert.throws(() =>
    confirmReturnAllowance(expected, targets.slice().reverse(), chosen),
  );
  const changed = structuredClone(chosen);
  changed.nodes[1]!.restriction.file = 'tests/other.spec.mjs';
  assert.throws(() => confirmReturnAllowance(expected, targets, changed));
  assert.throws(() =>
    confirmReturnAllowance(
      expected,
      targets.map(t => ({...t, criterionId: 'AC-other'})),
      chosen,
    ),
  );
});

test('a paired browser edit requires the upstream implementation to have passed the protected suite on its own tree', () => {
  const file = 'tests/browser.spec.mjs';
  const tree = 'a'.repeat(40);
  const repair = {
    lane: 'business' as const,
    evidenceId: 'run',
    issueId: 'issue',
  };
  const browserRegression = {
    tree,
    command: 'npx playwright test tests/browser.spec.mjs',
    passed: 3,
    casesDigest: 'b'.repeat(64),
  };
  const integrated = {tree, systemRepair: {...repair, browserRegression}};
  assert.ok(hasReturnedRegression(integrated, file));
  assert.equal(
    hasReturnedRegression({tree, systemRepair: repair}, file),
    false,
  );
  assert.equal(
    hasReturnedRegression({...integrated, tree: 'c'.repeat(40)}, file),
    false,
  );
  assert.equal(
    hasReturnedRegression(integrated, 'tests/other.spec.mjs'),
    false,
  );
  assert.equal(
    hasReturnedRegression(
      {
        tree,
        systemRepair: {
          ...repair,
          browserRegression: {...browserRegression, passed: 0},
        },
      },
      file,
    ),
    false,
  );
});

test('an additional browser observation binds both case sets and the actual upstream worker candidate', () => {
  const file = 'tests/browser.spec.mjs';
  const request = {
    sessionId: 's',
    repoId: 'r',
    workflowId: 'w',
    evidenceId: 'qa',
    dispatchId: 'prior',
    revision: '1'.repeat(40),
    tree: '2'.repeat(40),
    file: 'src/app.mjs',
    observation: 'observed failure',
    digest: 'a'.repeat(64),
    comparison: {suite: 'b'.repeat(64), total: 2},
  };
  const original = {
    tree: request.tree,
    command: 'npx playwright test ' + file,
    passed: 3,
    casesDigest: 'c'.repeat(64),
  };
  const baseline = {
    revision: request.revision,
    tree: request.tree,
    suite: request.comparison.suite,
    casesDigest: 'd'.repeat(64),
    passed: 1,
    failedCases: ['tap'],
    logDigest: 'e'.repeat(64),
    durationMs: 1100,
  };
  const candidate = '3'.repeat(40),
    tree = '4'.repeat(40);
  const success = {
    ...baseline,
    revision: candidate,
    tree,
    passed: 2,
    failedCases: [],
    logDigest: 'f'.repeat(64),
  };
  const gate = {request, baseline, original};
  const repaired = {...original, tree};
  const check = (comparison: typeof baseline | undefined, browser = repaired) =>
    hasReturnedRegression(
      {
        candidate,
        tree,
        systemRepair: {
          lane: 'business',
          evidenceId: 'qa',
          issueId: 'issue',
          browserRegression: {...browser, comparison},
        },
      },
      file,
      gate,
    );
  assert.ok(check(success));
  assert.equal(check(undefined), false);
  for (const change of [
    {revision: request.revision},
    {tree: request.tree},
    {casesDigest: original.casesDigest},
    {suite: request.digest},
    {logDigest: baseline.logDigest},
    {passed: 1, failedCases: ['tap']},
  ])
    assert.equal(check({...success, ...change}), false);
  assert.equal(
    check(success, {...repaired, casesDigest: baseline.casesDigest}),
    false,
  );
});

function prepareFrozenRetries(db: DatabaseSync, warmup = true) {
  const orch = new OrchestrationStore(db);
  orch.qualityAdmission = () => {};
  const run = orch.createRun({sessionId: 's', objective: 'test'});
  const task = orch.createTask({
    runId: run.id,
    title: 'task',
    spec: 'test',
    quality: {workflowId: 'w', stage: 'coding'},
  });
  const dispatch = (tree = 'tree') =>
    orch.dispatchTask({
      taskId: task.id,
      runId: run.id,
      providerKey: 'codex',
      assigneeHandle: 'worker',
      worktreePath: tree,
      immediateStart: true,
      retryFailed: true,
      frozenCard: {
        repo: 'r',
        workflow: 'w',
        fingerprint: 'f',
        owner: 'worker',
        card: 'a',
        lane: 'business',
      },
    });
  const fail = (reason: string) => {
    const {dispatch: d, dispatchCapability} = dispatch();
    if (reason === 'test') verificationStarted(db, d.id, d.id, d.id);
    codingFailure(db, d.id, reason);
    orch.settleWorkerReport({
      dispatchCapability,
      taskId: task.id,
      dispatchId: d.id,
      outcome: 'failed',
      result: {reason},
    });
    return d.id;
  };
  if (warmup)
    for (const reason of [
      'MISSING_CONTEXT',
      'EMPTY_PROPOSAL',
      'test',
      'MISSING_CONTEXT',
      'EMPTY_PROPOSAL',
      'test',
      'MISSING_CONTEXT',
      'EMPTY_PROPOSAL',
    ])
      fail(reason);
  return {orch, task, dispatch, fail};
}

test('a browser dependency replay uses the original tree across blocked attempts without charging another revision', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const {orch, task, dispatch, fail} = prepareFrozenRetries(db, false);
    const source = fail('test');
    const first = fail('blocked');
    assert.equal(
      orch.authorizeCodingRetry('s', task.id, first, 'check dependencies'),
      true,
    );
    const blocked = fail('blocked');
    assert.throws(() => dispatch(), /MANUAL_DIAGNOSIS/);
    db.prepare(
      "UPDATE orch_coding_budget SET grant_reason='replay', grant_detail=? WHERE dispatch=?",
    ).run(
      JSON.stringify({source, tree: source, browserTest: 'tests/ui.test.mjs'}),
      blocked,
    );
    const replay = dispatch().dispatch.id;
    assert.throws(
      () => verificationStarted(db, replay, source, 'changed'),
      /NO_PROGRESS/,
    );
    assert.throws(
      () => verificationStarted(db, replay, 'changed', source),
      /NO_PROGRESS/,
    );
    verificationStarted(db, replay, source, source);
    assert.equal(codingBudget(db, task.id)?.candidates, 1);
    assert.equal(codingBudget(db, task.id)?.remaining.business, 3);
  } finally {
    db.close();
  }
});

test('a replay after a blocked launch can recheck only the bound tree and consumes no second business revision', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const {task, dispatch, fail} = prepareFrozenRetries(db);
    const source = fail('test');
    const blocked = fail('blocked');
    assert.throws(() => dispatch(), /RESOURCE_LIMIT/);
    db.prepare(
      "UPDATE orch_coding_budget SET grant_reason='replay', grant_detail=? WHERE dispatch=?",
    ).run(JSON.stringify({source, tree: source}), blocked);
    assert.throws(() => dispatch('unrelated'), /RESOURCE_LIMIT/);
    const replay = dispatch().dispatch.id;
    assert.throws(
      () => verificationStarted(db, replay, 'different', source),
      /NO_PROGRESS/,
    );
    assert.throws(
      () => verificationStarted(db, replay, source, 'modified'),
      /NO_PROGRESS/,
    );
    verificationStarted(db, replay, source, source);
    assert.equal(codingBudget(db, task.id)?.candidates, 3);
    assert.equal(codingBudget(db, task.id)?.remaining.business, 1);
    assert.equal(codingBudget(db, task.id)?.remaining.task, 0);
    assert.equal(codingBudget(db, task.id)?.reason, 'RESOURCE_LIMIT');
  } finally {
    db.close();
  }
});

test('one operator-bound task extension spends remaining revisions and cannot open a twelfth dispatch', () => {
  const db = new DatabaseSync(':memory:');
  const old = process.env.HARNESSLESS_TASK_LIMIT_DISPATCH;
  try {
    const {orch, task, dispatch, fail} = prepareFrozenRetries(db);
    fail('ETIMEDOUT');
    const id = fail('test');
    const grant = (session: string) =>
      authorizeCodingRetry(db, session, task.id, id, 'human: TASK_LIMIT', true);
    assert.throws(() => dispatch(), /RESOURCE_LIMIT/);
    process.env.HARNESSLESS_TASK_LIMIT_DISPATCH = 'dsp_000000000000';
    assert.equal(grant('s'), false);
    process.env.HARNESSLESS_TASK_LIMIT_DISPATCH = id;
    db.exec('SAVEPOINT retained_repair');
    db.exec(`
      UPDATE orch_dispatches SET status='completed' WHERE attempt_number=6;
      UPDATE orch_coding_budget SET failure=NULL,tree='accepted-base'
        WHERE dispatch=(SELECT id FROM orch_dispatches WHERE attempt_number=6);
      UPDATE orch_coding_budget SET failure='context',tree=NULL,candidate=NULL
        WHERE dispatch=(SELECT id FROM orch_dispatches WHERE attempt_number=10)`);
    const resume = (integratedTree: string) =>
      authorizeCodingRetry(db, 's', task.id, id, 'human: TASK_LIMIT', true, {
        taskId: 'a',
        integratedTree,
      });
    assert.equal(grant('s'), false);
    assert.equal(resume('stale-base'), false);
    assert.equal(resume('accepted-base'), true);
    assert.equal(codingBudget(db, task.id)?.remaining.task, 1);
    assert.equal(resume('accepted-base'), false);
    db.exec('ROLLBACK TO retained_repair; RELEASE retained_repair');
    assert.equal(
      orch.authorizeCodingRetry('s', task.id, id, 'normal grant'),
      false,
    );
    assert.equal(grant('other'), false);
    assert.equal(grant('s'), true);
    assert.equal(grant('s'), false);
    delete process.env.HARNESSLESS_TASK_LIMIT_DISPATCH;
    assert.equal(codingBudget(db, task.id)?.remaining.business, 1);
    assert.throws(() => dispatch('wrong worktree'), /RESOURCE_LIMIT/);
    const next = fail('test');
    process.env.HARNESSLESS_TASK_LIMIT_DISPATCH = next;
    assert.equal(
      authorizeCodingRetry(db, 's', task.id, next, 'human: TASK_LIMIT', true),
      false,
    );
    assert.equal(codingBudget(db, task.id)?.remaining.business, 0);
    assert.throws(() => dispatch(), /RESOURCE_LIMIT/);
  } finally {
    if (old === undefined) delete process.env.HARNESSLESS_TASK_LIMIT_DISPATCH;
    else process.env.HARNESSLESS_TASK_LIMIT_DISPATCH = old;
    db.close();
  }
});

test('only a newer completed dependency with matching frozen identity reopens a stalled context attempt', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const orch = new OrchestrationStore(db);
    const run = orch.createRun({sessionId: 's', objective: 'context recovery'});
    const a = orch.createTask({runId: run.id, title: 'producer', spec: 'api'});
    const b = orch.createTask({
      runId: run.id,
      title: 'consumer',
      spec: 'usage',
      deps: [a.id],
    });
    const add = db.prepare(
      "INSERT INTO orch_dispatches(id,run_id,task_id,attempt_number,provider_key,assignee_handle,status,created_at,completed_at,capability_revoked_at) VALUES(?,?,?,?,'codex','worker',?,'2026-01-01',?,'2026-01-02')",
    );
    const record = db.prepare(
      "INSERT INTO orch_coding_budget(dispatch,task,project,workflow,card,fingerprint,owner,lane,candidate,tree,failure) VALUES(?,?,'r','w',?,?,'worker','business',?,?,?)",
    );
    for (const [i, id] of ['first', 'second'].entries()) {
      add.run(id, run.id, b.id, i + 1, 'failed', '2026-01-02');
      record.run(id, b.id, 'consumer', 'f', null, null, 'context');
    }
    assert.equal(codingBudget(db, b.id)?.reason, 'NO_PROGRESS');
    add.run('producer', run.id, a.id, 1, 'completed', '2026-01-03');
    db.prepare("UPDATE orch_tasks SET status='completed' WHERE id=?").run(a.id);
    record.run(
      'producer',
      a.id,
      'producer',
      'stale',
      'candidate',
      'tree',
      null,
    );
    assert.equal(codingBudget(db, b.id)?.reason, 'NO_PROGRESS');
    db.exec(
      "UPDATE orch_coding_budget SET fingerprint='f' WHERE dispatch='producer'",
    );
    const state = codingBudget(db, b.id)!;
    assert.equal(state.reason, null);
    assert.equal(state.remaining.task, 8);
    assert.equal(state.remaining.workflow, 77);
    db.exec(
      "UPDATE orch_dispatches SET capability_revoked_at=NULL WHERE id='producer'",
    );
    assert.equal(codingBudget(db, b.id)?.reason, 'NO_PROGRESS');
    db.exec(
      "UPDATE orch_dispatches SET capability_revoked_at='2026-01-03' WHERE id='producer'",
    );
    assert.equal(
      db
        .prepare(
          'SELECT count(*) n FROM orch_coding_budget WHERE grant_reason IS NOT NULL',
        )
        .get()?.n,
      0,
    );
    db.exec(
      "UPDATE orch_dispatches SET completed_at='2026-01-01' WHERE id='producer'",
    );
    assert.equal(codingBudget(db, b.id)?.reason, 'NO_PROGRESS');
  } finally {
    db.close();
  }
});

test('independent runs reopen a frozen consumer only for an exact, newly verified upstream file', () => {
  for (const [file, consumer, kind] of [
    ['index.html', 'theme.css', 'SCOPE_CONFLICT'],
    ['src/parse.mjs', 'src/store.mjs', 'MISSING_SOURCE_FILE'],
  ] as const) {
    const db = new DatabaseSync(':memory:');
    try {
      const orch = new OrchestrationStore(db);
      initChiefThreadSchema(db);
      db.exec(
        "CREATE TABLE v4_master_sessions(id TEXT PRIMARY KEY); INSERT INTO v4_master_sessions VALUES('s')",
      );
      orch.qualityAdmission = () => {};
      const card = (id: string, path: string) => {
        const run = orch.createRun({sessionId: 's', objective: id});
        const task = orch.createTask({
          runId: run.id,
          title: id,
          spec: path,
          quality: {workflowId: 'wf', stage: 'coding'},
        });
        const dispatch = () =>
          orch.dispatchTask({
            taskId: task.id,
            runId: run.id,
            providerKey: 'codex',
            assigneeHandle: 'builder',
            immediateStart: true,
            retryFailed: true,
            frozenCard: {
              repo: 'repo',
              workflow: 'wf',
              fingerprint: 'freeze',
              owner: 'builder',
              card: id,
              lane: 'business',
            },
          });
        db.prepare(
          "INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,orca_task_id) VALUES(?,'s','repo','builder','task','g','coding','ready',?,'now',?)",
        ).run(id, JSON.stringify([path]), task.id);
        return {task, dispatch};
      };
      const a = card('a', file),
        b = card('b', consumer);
      const reason = '未能应用本次修改：' + kind + ': ' + file + '。';
      const fail = (reason: string, verified = false) => {
        const {dispatch: d, dispatchCapability} = b.dispatch();
        db.prepare("UPDATE chief_threads SET dispatch_id=? WHERE id='b'").run(
          d.id,
        );
        if (verified) verificationStarted(db, d.id, 'old', 'proposal');
        codingFailure(db, d.id, reason);
        orch.settleWorkerReport({
          dispatchCapability,
          dispatchId: d.id,
          taskId: b.task.id,
          outcome: 'failed',
          result: {reason, threadId: 'b'},
        });
        return d.id;
      };
      const blocked = kind === 'SCOPE_CONFLICT';
      fail(blocked ? 'assertion failed' : reason, blocked);
      const failed = fail(reason);
      const held = blocked ? 'MANUAL_DIAGNOSIS' : 'NO_PROGRESS';
      const budget = () => codingBudget(db, b.task.id)!;
      assert.equal(budget().reason, held);
      const {dispatch: d, dispatchCapability} = a.dispatch();
      verificationStarted(db, d.id, 'new', 'repair');
      orch.settleWorkerReport({
        dispatchCapability,
        dispatchId: d.id,
        taskId: a.task.id,
        outcome: 'succeeded',
        result: {filesModified: [file]},
      });
      db.prepare("UPDATE chief_threads SET dispatch_id=? WHERE id='a'").run(
        d.id,
      );
      db.prepare(
        "UPDATE orch_dispatches SET completed_at='2026-01-01' WHERE id=?",
      ).run(failed);
      const event = db.prepare(
        'INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES(?,?,?,?)',
      );
      event.run(
        'b',
        'worker-failed',
        JSON.stringify({dispatchId: failed, dependencies: ['1.1.1']}),
        '2026-01-01',
      );
      const integration = {
        workflowId: 'wf',
        taskId: 'a',
        code: '1.1.1',
        fingerprint: 'freeze',
        candidateTree: 'new',
        tree: 'integrated',
        changedFiles: [file],
        verification: {exitCode: 0},
        systemRepair: {issueId: 'qa-1'},
      };
      event.run(
        'a',
        'frozen-integration',
        JSON.stringify(integration),
        d.createdAt,
      );
      const report = (text: string) =>
        db
          .prepare('UPDATE orch_dispatches SET last_failure=? WHERE id=?')
          .run(JSON.stringify({reason: text, threadId: 'b'}), failed);
      report(
        reason.replace(file, 'obsolete-' + file) +
          '\nFrozen owners (data): ' +
          file,
      );
      assert.equal(budget().reason, held);
      report(reason);
      const update = (patch: object) =>
        db
          .prepare(
            "UPDATE chief_thread_events SET data_json=? WHERE thread_id='a'",
          )
          .run(JSON.stringify({...integration, ...patch}));
      for (const invalid of [
        {code: '1.2.3'},
        {changedFiles: ['elsewhere']},
        {verification: {exitCode: 1}},
        {fingerprint: 'other'},
      ]) {
        update(invalid);
        assert.equal(budget().reason, held);
      }
      update({});
      assert.equal(budget().reason, null);
      assert.equal(budget().remaining.workflow, 77);
      fail(reason);
      assert.equal(budget().reason, held);
      assert.equal(budget().remaining.workflow, 76);
    } finally {
      db.close();
    }
  }
});

test('explicit operator-reopen events replenish business and task coding budget for iterative rounds', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const orch = new OrchestrationStore(db);
    orch.qualityAdmission = () => {};
    const run = orch.createRun({sessionId: 's', objective: 'prototype polish'});
    const task = orch.createTask({
      runId: run.id,
      title: 'prototype',
      spec: 'five-screen prototype',
      quality: {workflowId: 'w', stage: 'coding'},
    });
    db.exec(`
      CREATE TABLE chief_threads (
        id TEXT PRIMARY KEY,
        orca_task_id TEXT,
        repo_id TEXT,
        bot_id TEXT
      );
      CREATE TABLE chief_thread_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    db.prepare(
      "INSERT INTO chief_threads (id, orca_task_id, repo_id, bot_id) VALUES ('chief-op-1', ?, 'r', 'core-builder')",
    ).run(task.id);
    const dispatch = () =>
      orch.dispatchTask({
        taskId: task.id,
        runId: run.id,
        providerKey: 'pi',
        assigneeHandle: 'core-builder',
        immediateStart: true,
        retryFailed: true,
        frozenCard: {
          repo: 'r',
          workflow: 'w',
          fingerprint: 'f',
          card: '1.6.2',
          owner: 'core-builder',
          lane: 'business',
        },
      });
    const completeOne = (tag: string) => {
      const {dispatch: d, dispatchCapability} = dispatch();
      verificationStarted(db, d.id, 'tree-' + tag, 'content-' + tag);
      orch.settleWorkerReport({
        dispatchCapability,
        taskId: task.id,
        dispatchId: d.id,
        outcome: 'succeeded',
        result: {tag},
      });
      db.prepare("UPDATE orch_tasks SET status='ready' WHERE id=?").run(
        task.id,
      );
    };
    for (const tag of ['r0', 'r1', 'r2', 'r3']) completeOne(tag);
    assert.equal(codingBudget(db, task.id)?.reason, 'REVISION_LIMIT');
    assert.equal(codingBudget(db, task.id)?.remaining.business, 0);
    assert.throws(() => dispatch(), /REVISION_LIMIT/);

    // Human authorizes an operator-reopen round -> business +1 and task +2
    db.prepare(
      "INSERT INTO chief_thread_events (thread_id, kind, data_json, created_at) VALUES ('chief-op-1', 'operator-reopen', '{}', '2026-12-24T07:00:00Z')",
    ).run();
    const after = codingBudget(db, task.id);
    assert.equal(after?.reason, null);
    assert.equal(after?.remaining.business, 1);
    assert.equal(after?.remaining.task, 8);
    completeOne('r4');
    assert.equal(codingBudget(db, task.id)?.reason, 'REVISION_LIMIT');
  } finally {
    db.close();
  }
});

test('transient CLI connection errors classify as infrastructure instead of manual blocked diagnosis', () => {
  assert.equal(
    classifyFailure('pi: Connection error.', false),
    'infrastructure',
  );
  assert.equal(
    classifyFailure('fetch failed: ECONNREFUSED', false),
    'infrastructure',
  );
  for (const prefix of ['codex: ', 'PROVIDER_FAILURE: ']) {
    const failure = classifyFailure(
      prefix + 'Codex app-server hard ceiling exceeded',
      false,
    );
    assert.equal(failure, 'blocked');
    assert.equal(recoveryStep(failure, '', false), null);
  }
});

test('protocol evidence enables one focused correction after parsing advances, never an identical third failure', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const orch = new OrchestrationStore(db);
    const run = orch.createRun({
      sessionId: 's',
      objective: 'protocol recovery',
    });
    const t = orch.createTask({
      runId: run.id,
      title: 'writer',
      spec: 'api',
      quality: {workflowId: 'w', stage: 'coding'},
    });
    orch.qualityAdmission = () => {};
    const dispatch = () =>
      orch.dispatchTask({
        taskId: t.id,
        runId: run.id,
        providerKey: 'codex',
        assigneeHandle: 'worker',
        immediateStart: true,
        retryFailed: true,
        frozenCard: {
          repo: 'r',
          workflow: 'w',
          fingerprint: 'f',
          card: 'c',
          owner: 'worker',
          lane: 'business',
        },
      });
    const fail = (reason: string) => {
      const {dispatch: d, dispatchCapability} = dispatch();
      codingFailure(db, d.id, reason);
      orch.settleWorkerReport({
        dispatchCapability,
        taskId: t.id,
        dispatchId: d.id,
        outcome: 'failed',
        result: {reason},
      });
    };
    fail('未能应用本次修改：INVALID_EDIT_FORMAT: invalid JSON。');
    const missing =
      '未能应用本次修改：INVALID_EDIT_FORMAT: Missing required CREATE entry for src/a.mjs. Supply complete content. The file is intentionally absent.。';
    fail(missing);
    assert.equal(codingBudget(db, t.id)?.reason, null);
    fail(missing);
    assert.equal(codingBudget(db, t.id)?.remaining.task, 7);
    assert.throws(dispatch, /NO_PROGRESS/);
  } finally {
    db.close();
  }
});
