import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {initChiefThreadSchema} from '../../src/main/persistence/chief-thread-schema.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  frozenOwnerRoutes,
  alignBrowserTitles,
  parseFileEdits,
  prepareNodeTestMigration,
  retainsNodeMigration,
  supplementsNodeMigration,
  relocateNodeTest,
  reportedMissingDraft,
} from '../../src/main/bots/scoped-bot-edit.ts';
import {
  advanceRepairBase,
  dependencySource,
  reportedSourceDefect,
  parseRecovery,
  recoveryAdmission,
  reserveRecovery,
  recoveryHash,
} from '../../src/main/bots/frozen-recovery.ts';

test('a repaired thread keeps the verified base across retries and rejects stale dispatches', () => {
  const db = new DatabaseSync(':memory:');
  try {
    initChiefThreadSchema(db);
    db.exec(
      "CREATE TABLE v4_master_sessions(id TEXT PRIMARY KEY); INSERT INTO v4_master_sessions VALUES('s'); INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,dispatch_id,base_commit) VALUES ('a','s','p','builder','task','g','coding','running','[]','now','d2','old')",
    );
    assert.equal(advanceRepairBase(db, 'a', 'd1', 'old', 'wrong'), false);
    assert.equal(advanceRepairBase(db, 'a', 'd2', 'old', 'new'), true);
    assert.equal(advanceRepairBase(db, 'a', 'd2', 'old', 'wrong'), false);
    assert.equal(
      db.prepare("SELECT base_commit FROM chief_threads WHERE id='a'").get()
        ?.base_commit,
      'new',
    );
  } finally {
    db.close();
  }
});

test('QA source repair binds the exact request, revision, owner and production file', () => {
  const rev = 'a'.repeat(40);
  const key = rev + ' 1.2 REQ-03 src/app.js';
  const request = 'CHECK ' + key;
  const check = (line: string, scope = ['src/app.js']) =>
    reportedSourceDefect(
      request,
      'FAIL ' + line + '\nObserved mismatch',
      rev,
      '1.2',
      ['REQ-03'],
      scope,
    );
  assert.deepEqual(check(key), {
    requirement: 'REQ-03',
    file: 'src/app.js',
    reason: 'Observed mismatch',
  });
  assert.equal(check(key.replace(rev, 'b'.repeat(40))), undefined);
  assert.equal(check(key, []), undefined);
  assert.equal(check(key.replace('1.2', '1.3')), undefined);
  const testKey = key.replace('app.js', 'app.test.js');
  assert.equal(
    reportedSourceDefect(
      'CHECK ' + testKey,
      'FAIL ' + testKey + '\nMismatch',
      rev,
      '1.2',
      ['REQ-03'],
      ['src/app.test.js'],
    ),
    undefined,
  );
});

test('new Playwright declarations bind only an exact unique AC id and title without altering assertions', () => {
  const mapping = {'AC-01': 'loads'};
  const line = 'test("AC-01 loads",()=>expect("AC-01 loads").toBeTruthy());';
  assert.equal(
    alignBrowserTitles(line, mapping),
    'test("loads",()=>expect("AC-01 loads").toBeTruthy());',
  );
  assert.equal(alignBrowserTitles(line, {'AC-02': 'loads'}), line);
  const duplicate = line + 'test("loads",()=>{});';
  assert.equal(alignBrowserTitles(duplicate, mapping), duplicate);
});

test('migration rebases only declared Node imports into a new matching test', () => {
  const original = [
    "'use strict';",
    "const test = require('node:test');",
    "const app = require('./app.js');",
    'const html = require.resolve("./index.html");',
    "test('keep', () => assert.equal(app(html), './app.js'));",
  ].join('\r\n');
  const expected = original
    .replace("require('./app.js')", "require('../app.js')")
    .replace('resolve("./index.html")', 'resolve("../index.html")');
  const path = 'tests/app.test.js';
  const migrated = relocateNodeTest(original, ['app.js', 'index.html']);
  assert.equal(migrated, expected);
  assert.equal(relocateNodeTest(original, ['app.js']), undefined);
  const migrate = (file: string, existing: string | null) =>
    parseFileEdits(
      JSON.stringify([{path, migrateFrom: file}]),
      new Map([[path, existing]]),
      false,
      true,
      undefined,
      new Map([[path, migrated]]),
    );
  assert.deepEqual(migrate('app.test.js', null), {
    edits: new Map([[path, expected]]),
  });
  assert.ok('reason' in migrate('../app.test.js', null));
  assert.ok('reason' in migrate('app.test.js', original));
  const suites = [
    {key: 'App/State', files: [path], acceptanceCases: {'AC-01': 'keep'}},
  ];
  const baseline =
    "const app = require('../app.js');\ntest('prior', () => assert.ok(app));\n";
  const append = (text: string) =>
    prepareNodeTestMigration(original, ['app.js', 'index.html'], suites, text);
  const combined = append(baseline)!;
  assert.ok(combined.startsWith(baseline));
  assert.ok(combined.includes(expected));
  assert.equal(append(combined), undefined);
  const addition = "test('extra', async t => { assert.ok(t); });\n";
  const update = combined.slice(0, -4) + addition + '});\n';
  assert.equal(retainsNodeMigration(expected, 'App/State', update), true);
  assert.equal(retainsNodeMigration(expected, 'Other', update), false);
  assert.equal(
    retainsNodeMigration(
      expected,
      'App/State',
      update.replace('app(html)', 'app(null)'),
    ),
    false,
  );
  const valid = (after: string) =>
    supplementsNodeMigration(expected, 'App/State', combined, after);
  assert.equal(valid(update), true);
  assert.equal(valid(update.replace('prior', 'renamed')), false);
  assert.equal(valid(update.replace('app(html)', 'app(null)')), false);
  assert.equal(valid(update.replace(addition, 'setup();\n' + addition)), false);
  assert.equal(
    valid(update.replace(addition, "test.skip('extra', () => {});\n")),
    false,
  );
  assert.equal(
    supplementsNodeMigration(
      expected,
      'App/State',
      null,
      expected + '\n' + addition,
    ),
    true,
  );
  assert.deepEqual(
    parseFileEdits(
      JSON.stringify([{path, migrateFrom: 'app.test.js'}]),
      new Map([[path, baseline]]),
      false,
      true,
      undefined,
      new Map([[path, combined]]),
    ),
    {edits: new Map([[path, combined]])},
  );
});

test('frozen proposal distinguishes no output, blockers and a real subset edit', () => {
  const source = new Map<string, string | null>([
    ['src/a.js', 'a\r\nb'],
    ['src/b.js', 'unchanged'],
  ]);
  const parse = (text: string) => parseFileEdits(text, source, false, true);
  for (const [text, code] of [
    ['[]', 'EMPTY_PROPOSAL'],
    ['', 'EMPTY_PROPOSAL'],
    ['oops', 'INVALID_EDIT_FORMAT'],
    ['[{"path":', 'OUTPUT_TRUNCATED'],
    ['[{"path":"src/b.js","content":"unchanged"}]', 'NO_CHANGE_NEEDED'],
    ['[{"path":"index.html","content":"x"}]', 'SCOPE_CONFLICT'],
    [
      '[{"path":"src/a.js","replacements":[{"before":"missing","after":"x"}]}]',
      'ANCHOR_MISMATCH',
    ],
  ] as const) {
    const value = parse(text);
    assert.ok('reason' in value && value.reason.startsWith(code), text);
  }
  for (const status of [
    'MISSING_CONTEXT',
    'SCOPE_CONFLICT',
    'NO_CHANGE_NEEDED',
    'MISSING_SOURCE_FILE',
    'FROZEN_CONSTRAINT',
  ]) {
    assert.deepEqual(parse(JSON.stringify({status, reason: 'index.html'})), {
      reason: status + ': index.html',
    });
  }
  const edit = JSON.stringify([
    {path: 'src/a.js', replacements: [{before: 'a\nb', after: 'x\ny'}]},
  ]);
  assert.deepEqual(parse(edit), {edits: new Map([['src/a.js', 'x\r\ny']])});
  assert.deepEqual(parse(edit + '}'), parse(edit));
  for (const extra of ['}}', '{}', '}{', ' text', ',{}]']) {
    assert.deepEqual(parse(edit + extra), {
      reason: 'INVALID_EDIT_FORMAT: invalid JSON',
    });
  }
  assert.deepEqual(parse('[{"path":"other.js","content":"x"}]}'), {
    reason: 'SCOPE_CONFLICT: 包含未授权路径',
  });
  const draft = {path: 'tests/form.spec.mjs', content: 'test()'};
  assert.equal(
    reportedMissingDraft('MISSING_SOURCE_FILE: `tests/form.spec.mjs`', [draft]),
    draft,
  );
  assert.equal(
    reportedMissingDraft('MISSING_SOURCE_FILE: tests\\form.spec.mjs', [draft]),
    draft,
  );
  for (const reason of [
    'MISSING_CONTEXT: elsewhere/tests/form.spec.mjs',
    'MISSING_CONTEXT: ..\\tests\\form.spec.mjs',
    'MISSING_CONTEXT: tests/form.spec.mjs.old',
    'SCOPE_CONFLICT: tests/form.spec.mjs',
  ])
    assert.equal(reportedMissingDraft(reason, [draft]), undefined);
  source.set('src/new.js', null);
  assert.deepEqual(parse(edit), {reason: 'MISSING_SOURCE_FILE: src/new.js'});
  const prior = new Map([
    ['src/new.js', 'export const x=1'],
    ['outside.js', 'no'],
  ]);
  const revise = () =>
    parseFileEdits(edit, source, false, true, undefined, undefined, prior);
  assert.deepEqual(revise(), {
    edits: new Map([
      ['src/a.js', 'x\r\ny'],
      ['src/new.js', 'export const x=1'],
    ]),
  });
  source.set('tests/new.test.js', null);
  prior.set('tests/new.test.js', 'test.skip()');
  assert.deepEqual(revise(), {
    reason: 'MISSING_SOURCE_FILE: tests/new.test.js',
  });
});

test('saved test suffix resolves repeated anchors without changing the committed baseline', () => {
  const path = 'tests/service.test.mjs';
  const prefix = 'test("first", run);\r\nstop();\r\n';
  const suffix = 'test("next", start);\r\nassert.ok(status);\r\nstop();\r\n';
  const source = new Map([[path, prefix + suffix]]);
  const parse = (before: string, after: string) =>
    parseFileEdits(
      JSON.stringify([{path, replacements: [{before, after}]}]),
      source,
      false,
      true,
      new Map([[path, prefix]]),
    );
  assert.deepEqual(parse('stop();', 'await stop();'), {
    edits: new Map([
      [
        path,
        prefix +
          'test("next", start);\r\nassert.ok(status);\r\nawait stop();\r\n',
      ],
    ]),
  });
  for (const bad of [
    parse('first', 'changed'),
    parse('assert.ok(status);', ''),
    parse('test(', 'test.skip('),
  ])
    assert.ok('reason' in bad);
});

test('dependency context excludes hidden, credential and verification paths', () => {
  assert.equal(dependencySource('engine.js'), false);
  assert.equal(dependencySource('engine.js', ['engine.js']), true);
  for (const file of ['index.html', 'src/app.mjs', 'src/components/Button.tsx'])
    assert.equal(dependencySource(file), true);
  for (const file of [
    '../index.html',
    'src/../index.html',
    'src\\app.mjs',
    'src/.blind-cases/a.js',
    'src/verify/run.js',
    'src/app.spec.js',
    'src/secrets.js',
    'src/.env',
    'tests/app.js',
  ]) {
    assert.equal(dependencySource(file), false);
    assert.equal(dependencySource(file, [file]), false);
  }
});

test('only complete retry decisions with matching category can admit a new attempt', () => {
  const category = 'EMPTY_PROPOSAL';
  const retry = {
    decision: 'RETRY',
    failureCategory: category,
    reason: 'changed protocol',
    evidenceReviewed: ['empty reply'],
    recoveryChanges: ['blocker channel'],
    remainingBlockers: [],
    missingEvidence: [],
    retryConditions: [],
  };
  assert.deepEqual(parseRecovery(JSON.stringify(retry), category), retry);
  for (const text of [
    'RETRY ok',
    '{}',
    ...['reason', 'evidenceReviewed', 'recoveryChanges'].map(field =>
      JSON.stringify({...retry, [field]: undefined}),
    ),
    JSON.stringify({...retry, remainingBlockers: ['unsafe']}),
    JSON.stringify({...retry, failureCategory: 'FAILED_CANDIDATE'}),
  ])
    assert.equal(parseRecovery(text, category), undefined);
  const hold = {
    ...retry,
    decision: 'HOLD',
    remainingBlockers: ['missing interface'],
    missingEvidence: ['entry'],
    retryConditions: ['bind entry'],
  };
  assert.deepEqual(parseRecovery(JSON.stringify(hold), category), hold);
});

test('reservations consume review budget before invocation and survive serialized replay', () => {
  const first = recoveryHash({dispatch: 'a', blob: '1'}),
    second = recoveryHash({dispatch: 'a', blob: '2'});
  const pending = [{inputHash: first}];
  assert.equal(recoveryAdmission(pending, first, 0, false).blocked, true);
  const saved = JSON.parse(
    JSON.stringify([{inputHash: first, result: {decision: 'HOLD'}}]),
  );
  assert.equal(
    recoveryAdmission(saved, first, 0, false).code,
    'UNCHANGED_EVIDENCE',
  );
  assert.equal(recoveryAdmission(saved, second, 0, false).blocked, false);
  assert.equal(
    recoveryAdmission(
      [...saved, {inputHash: second, result: {decision: 'HOLD'}}],
      'third',
      0,
      false,
    ).code,
    'REVIEW_BUDGET_EXHAUSTED',
  );
  assert.equal(recoveryAdmission([], first, 9, false).blocked, true);
  assert.equal(recoveryAdmission([], first, 9, true).blocked, false);
  assert.equal(recoveryAdmission(saved, second, 9, true).blocked, true);
});

test('SQLite reservation fences concurrent callers and reuses HOLD after reopen across threads', () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-sql-'));
  const open = () => new DatabaseSync(join(root, 'task.sqlite'));
  let db = open();
  const other = open();
  try {
    initChiefThreadSchema(db);
    db.exec(
      "CREATE TABLE v4_master_sessions(id TEXT PRIMARY KEY); INSERT INTO v4_master_sessions VALUES('s'); INSERT INTO chief_threads(id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at) VALUES ('a','s','p','builder','task','g','coding','paused','[]','now'),('b','s','p','builder','task','g','coding','paused','[]','now')",
    );
    const save = (thread: string, kind: string, data: object) =>
      db
        .prepare(
          'INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES(?,?,?,?)',
        )
        .run(thread, kind, JSON.stringify(data), 'now');
    const attempt = (thread: string, inputHash: string) =>
      reserveRecovery(db, 'dispatch', inputHash, [], false, () =>
        save(thread, 'recovery-reserved', {failureKey: 'dispatch', inputHash}),
      );
    db.exec('BEGIN IMMEDIATE');
    assert.equal(attempt('a', 'one').blocked, false);
    assert.throws(() => other.exec('BEGIN IMMEDIATE'), /locked/);
    db.exec('COMMIT');
    db.close();
    db = open();
    db.exec('BEGIN IMMEDIATE');
    assert.equal(attempt('b', 'two').code, 'PENDING_OR_INTERRUPTED');
    save('a', 'recovery-review', {
      failureKey: 'dispatch',
      inputHash: 'one',
      outcome: {decision: 'HOLD', missingEvidence: ['entry']},
    });
    db.exec('COMMIT');
    db.close();
    db = open();
    db.exec('BEGIN IMMEDIATE');
    assert.deepEqual(attempt('b', 'one').previous, {
      decision: 'HOLD',
      missingEvidence: ['entry'],
    });
    assert.equal(attempt('b', 'two').blocked, false);
    save('b', 'recovery-review', {
      failureKey: 'dispatch',
      inputHash: 'two',
      outcome: {decision: 'HOLD'},
    });
    assert.equal(attempt('a', 'three').code, 'REVIEW_BUDGET_EXHAUSTED');
    db.exec('COMMIT');
  } finally {
    other.close();
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('owner routes keep off-scope producers separate and name downstream rechecks', () => {
  for (const [file, consumer] of [
    ['index.html', 'theme.css'],
    ['src/parse.mjs', 'src/store.mjs'],
  ] as const) {
    const rows = [
      {
        id: 'a',
        owner: 'builder',
        scope: [file],
        deps: [],
        verifyCommand: 'node --test a',
      },
      {id: 'b', scope: [consumer], deps: ['a'], verifyCommand: 'node --test b'},
      {id: 'c', scope: ['other.mjs'], deps: [], verifyCommand: 'node --test c'},
    ];
    assert.deepEqual(
      frozenOwnerRoutes(
        'SCOPE_CONFLICT: ' + file.replaceAll('/', '\\\\'),
        rows,
        'b',
        [consumer],
      ),
      [
        {
          file,
          task: 'a',
          owner: 'builder',
          dependency: true,
          verify: 'node --test a',
          recheck: [{task: 'b', verify: 'node --test b'}],
        },
      ],
    );
    assert.deepEqual(
      frozenOwnerRoutes('MISSING_CONTEXT: ../' + file, rows, 'b', [consumer]),
      [],
    );
  }
});
