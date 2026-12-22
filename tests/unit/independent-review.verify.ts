import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {
  reserveReturnedCheck,
  returnedObservations,
} from '../../src/main/verification/testing/qa-report-revision.ts';
import {testReturnFile} from '../../src/main/verification/testing/returned-test-replay.ts';
import {
  returnedReportMatches,
  screenshotCitations,
  citedScreenshot,
} from '../../src/main/verification/testing/frozen-project-records.ts';
import {sha256Text} from '../../src/main/core/canonical-json.ts';
import {
  independentRead,
  validReviewPair,
  validateReviewer,
} from '../../src/main/verification/independent-review.ts';

test('visual citations resolve only unique original or archived names of the same ordered captures', () => {
  const captures = [
    {name: 'first/shot.png', sha256: 'a'},
    {name: 'second/shot.png', sha256: 'b'},
    {name: 'run/settings-abc.png', sha256: 'c'},
  ];
  const archived = captures.map((c, i) => ({
    ...c,
    file: 'proof/' + (i + 1) + '-shot.png',
  }));
  const names = screenshotCitations(captures, archived).flat();
  assert.equal(citedScreenshot('见 1-shot.png，控件可见', names), '1-shot.png');
  assert.equal(
    citedScreenshot('run/settings-abc.png.', names),
    'settings-abc.png',
  );
  for (const other of [
    'shot.png',
    '11-shot.png',
    '3-shot.png.old',
    '3-shot.png2',
    'no-settings-abc.png',
  ])
    assert.equal(citedScreenshot(other, names), undefined);
  assert.throws(() => screenshotCitations(captures, archived.slice(0, 2)));
  assert.throws(() =>
    screenshotCitations(captures, [archived[1]!, archived[0]!, archived[2]!]),
  );
});

test('browser report keeps its test owner when a later source integration changes the final tree', () => {
  const source = {
    task: 'app',
    lane: 'business',
    commit: 'fixed',
    base: 'suite',
    tree: 'final',
    event: 9,
    precedingImplementation: {commit: 'before'},
  } as const;
  const suite = {
    task: 'tests',
    lane: 'acceptance',
    commit: 'suite',
    base: 'before',
    tree: 'earlier',
    event: 8,
  } as const;
  const proof = {id: 'run', revision: 'fixed', tree: 'final'};
  const checks = {execution: 'run', repairs: [source, suite]};
  assert.ok(returnedReportMatches('tests', proof, checks));
  assert.ok(!returnedReportMatches('app', proof, checks));
  assert.ok(
    !returnedReportMatches('tests', {...proof, tree: suite.tree}, checks),
  );
  assert.ok(
    !returnedReportMatches('tests', proof, {
      ...checks,
      repairs: [{...source, base: 'other'}, suite],
    }),
  );
  assert.ok(
    !returnedReportMatches('tests', proof, {...checks, execution: 'previous'}),
  );
  assert.ok(
    returnedReportMatches(
      'tests',
      {...proof, revision: suite.commit, tree: suite.tree},
      {
        ...checks,
        repairs: [
          {
            ...source,
            precedingImplementation: undefined,
            event: 7,
            commit: 'before',
          },
          suite,
        ],
      },
    ),
  );
});

test('a replay follows its unique acceptance grant and preserves the original run as parent', () => {
  const target = {code: 'check', dispatchId: 'last', criterionId: 'A'};
  const file = {
    dispatchId: 'last',
    criterionId: 'A',
    file: 'tests/case.spec.mjs',
    attempt: 4,
    lane: 'acceptance',
    taskId: 't',
  } as const;
  const node = {
    code: target.code,
    dispatchId: target.dispatchId,
    extraNodeRepair: true,
    restriction: file,
  };
  const allowance = {
    reviewDispatchId: 'review',
    systemDispatchId: 'check',
    nodes: [node],
  };
  assert.deepEqual(testReturnFile(allowance, target), file);
  assert.deepEqual(
    testReturnFile(
      {
        ...allowance,
        nodes: [
          {code: 'app', dispatchId: 'other', extraNodeRepair: false},
          node,
        ],
      },
      target,
    ),
    file,
  );
  assert.equal(
    testReturnFile({...allowance, nodes: [node, node]}, target),
    undefined,
  );
  for (const change of [
    {dispatchId: 'other'},
    {criterionId: 'B'},
    {code: 'app'},
  ])
    assert.equal(testReturnFile(allowance, {...target, ...change}), undefined);
  const proof = {
    id: 'rerun',
    tree: 'verified',
    revision: 'new',
    testOnlyParent: 'original',
  };
  const checks = {
    execution: 'rerun',
    original: {revision: 'base', evidenceId: 'original'},
    testGap: {rejection: 'review'},
    repairs: [
      {
        task: 'check',
        lane: 'acceptance',
        base: 'base',
        commit: 'new',
        tree: 'verified',
        event: 5,
      } as const,
    ],
  };
  assert.ok(returnedReportMatches('check', proof, checks));
  for (const change of [
    {testOnlyParent: 'other'},
    {tree: 'old'},
    {revision: 'base'},
  ])
    assert.equal(
      returnedReportMatches('check', {...proof, ...change}, checks),
      false,
    );
});

test('same-model reviews bind distinct cold sessions to the candidate across restarts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-identities-'));
  const db = join(dir, 'store.sqlite');
  let store = new ForgeStore(db);
  try {
    const bots = new BotWorkspaceStore(dir);
    const model = 'gpt-6-luna';
    const executor = {
      botId: 'core-builder',
      workerId: 'wk-one',
      sessionHash: sha256Text('execution'),
      model,
    };
    const qa = {
      ...bots.get('qa-visual-verifier'),
      primaryCli: 'codex' as const,
      model,
    };
    const critic = {
      ...bots.get('independent-critic'),
      primaryCli: 'codex' as const,
      model,
    };
    const binding = 'project/workflow/task/tree';
    const read = (
      bot: Parameters<typeof validateReviewer>[0],
      role: 'critic' | 'qa',
      session: string,
      attestedModel = bot.model,
      text = 'evidence',
    ) =>
      independentRead({
        store,
        bot,
        role,
        executor,
        binding,
        packet: 'candidate',
        instructions: 'review',
        invoke: async req => {
          assert.ok(
            req.strictToolFree &&
              req.readOnly &&
              !req.enableTools &&
              !req.resumeSessionId &&
              !req.inheritExternalMcp,
          );
          return {
            ok: true,
            cliId: bot.primaryCli,
            model: bot.model,
            attestedModel,
            isolatedSessionHash: session ? sha256Text(session) : undefined,
            text,
            stderr: '',
            durationMs: 1,
            exitCode: 0,
            timedOut: false,
          };
        },
      });
    assert.throws(
      () =>
        validateReviewer(
          {...qa, id: executor.botId, model: 'other'},
          'qa',
          executor,
        ),
      /自行签收/,
    );
    assert.throws(() => validateReviewer(critic, 'qa', executor), /角色/);
    assert.throws(
      () => validateReviewer({...qa, status: 'paused'}, 'qa', executor),
      /未启用/,
    );
    assert.throws(
      () => validateReviewer(qa, 'qa', {...executor, workerId: ''}),
      /执行者/,
    );
    for (const sessionHash of [undefined, '', 'bad-receipt']) {
      assert.throws(
        () => validateReviewer(qa, 'qa', {...executor, sessionHash}),
        /执行者/,
      );
    }
    await assert.rejects(read(qa, 'qa', 'execution'), /复用/);
    await assert.rejects(read(qa, 'qa', ''), /回执/);
    await assert.rejects(read(qa, 'qa', 'session-a', 'different'), /回执/);
    const reserve = (
      step: 'author' | 'review' | 'node',
      author?: Parameters<typeof reserveReturnedCheck>[5],
      chain = 'chain',
    ) =>
      reserveReturnedCheck(
        store,
        'report',
        step === 'author' ? binding : 'review-binding',
        chain,
        step,
        author,
      );
    assert.throws(() => reserve('review'));
    reserve('author');
    const a = (await read(qa, 'qa', 'session-a')).receipt;
    await assert.rejects(read(critic, 'critic', 'session-a'), /复用/);
    const b = (await read(critic, 'critic', 'session-b')).receipt;
    store.close();
    store = new ForgeStore(db);
    assert.throws(() => reserve('author'));
    assert.throws(() => reserve('node'));
    assert.throws(() => reserve('review', b));
    assert.throws(() => reserve('review', a, 'other chain'));
    assert.throws(() => reserve('review', {...a, requestId: 'forged'}));
    reserve('review', a);
    assert.throws(() => reserve('review', a));
    assert.ok(validReviewPair(store, [a, b], binding));
    for (const part of binding.split('/'))
      assert.ok(
        !validReviewPair(store, [a, b], binding.replace(part, 'changed')),
      );
    assert.ok(!validReviewPair(store, [a, {...b, botId: 'forged'}], binding));
    await assert.rejects(read(qa, 'qa', 'session-b'), /复用/);
    const request = {
      key: 'archive',
      binding,
      packet: 'candidate',
      chain: 'verified-chain',
      session: 'desktop',
      workflow: 'frozen',
      task: 'tests',
      count: 1,
      lostAfterSourceRepair: false,
    };
    const text = JSON.stringify({
      images: ['visible result'],
      interactions: 'submitted',
      persistence: 'reopened',
      defects: 'prior failure',
      independentRecheck: 'real rerun',
      limitations: 'desktop only',
    });
    const report = await returnedObservations(store, request, () =>
      read(qa, 'qa', 'observer', model, text),
    );
    store.close();
    store = new ForgeStore(db);
    const recover = (changes: Partial<typeof request>) =>
      returnedObservations(store, {...request, ...changes}, async () => {
        throw Error('unexpected model request');
      });
    await assert.rejects(recover({chain: 'another tree'}), /依据已变化/);
    await assert.rejects(recover({packet: 'changed'}), /回执/);
    assert.deepEqual(await recover({}), report);
    reserveReturnedCheck(
      store,
      request.key,
      'new review',
      request.chain,
      'review',
      report.receipt,
    );
    await assert.rejects(recover({}), /已进入独立复核/);
    const cross = (
      await read(
        {...critic, primaryCli: 'pi', model: 'opencode-go/deepseek-v4.1-flash'},
        'critic',
        'session-c',
      )
    ).receipt;
    assert.ok(validReviewPair(store, [a, cross], binding));
  } finally {
    store.close();
    rmSync(dir, {force: true, recursive: true});
  }
});
