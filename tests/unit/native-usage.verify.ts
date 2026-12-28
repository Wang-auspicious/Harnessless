import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {engineeringSkill} from '../../src/main/bots/engineering-brief.ts';
import {
  CodexUsage,
  nativeAttempt,
  nativeUsage,
  nativeScope,
  recordNativeInput,
} from '../../src/main/providers/native-usage.ts';

test('Codex cumulative notifications count once and cannot leak a prior turn into a resume', () => {
  const account = new CodexUsage();
  const first = {
    inputTokens: 400,
    outputTokens: 32,
    cacheReadTokens: 128,
    reasoningTokens: 22,
  };
  account.begin(false);
  account.observe(first);
  account.observe(first);
  assert.deepEqual(account.finish(), {...first, responses: 1});
  account.begin(false);
  account.observe(first);
  account.observe({
    ...first,
    inputTokens: 600,
    outputTokens: 60,
    cacheReadTokens: 192,
    reasoningTokens: 32,
  });
  assert.deepEqual(account.finish(), {
    responses: 1,
    inputTokens: 200,
    cacheReadTokens: 64,
    outputTokens: 28,
    reasoningTokens: 10,
  });
  account.invalidate();
  account.begin(true);
  account.observe(first);
  assert.equal(account.finish().inputTokens, undefined);
  account.begin(false);
  account.finish();
  account.begin(false);
  account.observe(first);
  assert.equal(account.finish().inputTokens, undefined);
});

test('a restart with unmeasured native work cannot make a configured token ceiling available again', async () => {
  const db = new DatabaseSync(':memory:');
  const key = 'HARNESSLESS_PROJECT_MODEL_TOKENS',
    prior = process.env[key];
  process.env[key] = '1000';
  try {
    const scope = {
      role: 'chief',
      operation: 'one',
      session: 's',
      workspace: process.cwd(),
    };
    const run = () =>
      nativeAttempt('codex', 'model', async () => {
        throw new Error('lost transport');
      });
    const live = nativeScope(db, scope, run);
    const peer = nativeScope(db, {...scope, role: 'pm'}, run);
    await Promise.all(
      [live, peer].map(p => assert.rejects(p, /lost transport/)),
    );
    db.exec('UPDATE native_attempts SET ok=NULL,duration=NULL');
    await assert.rejects(
      () => nativeScope(db, {...scope, session: 'new', operation: 'two'}, run),
      /PROJECT_MODEL_LIMIT/,
    );
    assert.deepEqual(
      nativeUsage(db, scope.workspace).map(r => r.attempts),
      [1, 1],
    );
  } finally {
    if (prior === undefined) delete process.env[key];
    else process.env[key] = prior;
    db.close();
  }
});

test('a nested native transport reserves once, failed attempts consume capacity and unknown fees stay unknown', async () => {
  const db = new DatabaseSync(':memory:');
  const key = 'HARNESSLESS_PROJECT_MODEL_ATTEMPTS',
    prior = process.env[key];
  process.env[key] = '2';
  try {
    const invoke = () =>
      nativeAttempt('codex', 'model', () =>
        nativeAttempt('codex', 'model', async () => {
          recordNativeInput(
            engineeringSkill('review') + '\nRead only',
            'private source text',
          );
          return {
            cliId: 'codex',
            model: 'model',
            text: '',
            stderr: '',
            ok: true,
            timedOut: false,
            exitCode: 0,
            durationMs: 10,
            measured: {
              inputTokens: 600,
              cacheReadTokens: 440,
              outputTokens: 50,
            },
          };
        }),
      );
    const scope = {
      role: 'pm',
      operation: 'one',
      session: 's',
      workspace: process.cwd(),
    };
    await nativeScope(db, scope, invoke);
    db.exec(
      'ALTER TABLE native_attempts RENAME COLUMN prompt_audit TO previous_audit',
    );
    await assert.rejects(
      () =>
        nativeScope(db, scope, () =>
          nativeAttempt('codex', 'model', async () => {
            recordNativeInput(
              undefined,
              engineeringSkill('implementation').slice(0, 65),
            );
            throw Error('interrupted');
          }),
        ),
      /interrupted/,
    );
    await assert.rejects(
      () => nativeScope(db, {...scope, role: 'qa'}, invoke),
      /PROJECT_MODEL_LIMIT/,
    );
    const [row] = nativeUsage(db, scope.workspace);
    assert.equal(row?.attempts, 2);
    assert.equal(row?.failed, 1);
    assert.equal(row?.inputTokens, 600);
    assert.equal(row?.cachedTokens, 440);
    assert.equal(row?.costUSD, null);
    assert.equal(row?.withInput, 1);
    const profiles = db
      .prepare(
        'SELECT coalesce(prompt_audit,previous_audit) AS prompt_audit FROM native_attempts ORDER BY ok DESC',
      )
      .all();
    assert.equal(profiles.length, 2);
    assert.doesNotMatch(
      JSON.stringify(profiles),
      /private source text|Read only/,
    );
    const [review, partial] = profiles.map(row =>
      JSON.parse(String(row.prompt_audit)),
    );
    assert.equal(review.skills[0].name, 'review@2');
    assert.equal(review.skills[0].truncated, false);
    assert.equal(
      review.skills[0].bytes,
      Buffer.byteLength(engineeringSkill('review')),
    );
    assert.match(review.skills[0].digest, /^[a-f0-9]{64}$/);
    assert.equal(partial.skills[0].truncated, true);
    assert.equal(partial.skills[0].bytes, 65);
  } finally {
    if (prior === undefined) delete process.env[key];
    else process.env[key] = prior;
    db.close();
  }
});
