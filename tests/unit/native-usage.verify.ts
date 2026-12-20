import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {
  CodexUsage,
  nativeAttempt,
  nativeUsage,
  nativeScope,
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

test('a nested native transport reserves once, failed attempts consume capacity and unknown fees stay unknown', async () => {
  const db = new DatabaseSync(':memory:');
  const key = 'HARNESSLESS_PROJECT_MODEL_ATTEMPTS',
    prior = process.env[key];
  process.env[key] = '2';
  try {
    const invoke = () =>
      nativeAttempt('codex', 'model', () =>
        nativeAttempt('codex', 'model', async () => ({
          cliId: 'codex',
          model: 'model',
          text: '',
          stderr: '',
          ok: true,
          timedOut: false,
          exitCode: 0,
          durationMs: 10,
          measured: {inputTokens: 600, cacheReadTokens: 440, outputTokens: 50},
        })),
      );
    const scope = {
      role: 'pm',
      operation: 'one',
      session: 's',
      workspace: process.cwd(),
    };
    await nativeScope(db, scope, invoke);
    await assert.rejects(
      () =>
        nativeScope(db, scope, () =>
          nativeAttempt('codex', 'model', async () => {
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
  } finally {
    if (prior === undefined) delete process.env[key];
    else process.env[key] = prior;
    db.close();
  }
});
