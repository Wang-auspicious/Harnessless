import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {sha256Text} from '../../src/main/core/canonical-json.ts';
import {
  independentRead,
  validReviewPair,
  validateReviewer,
} from '../../src/main/verification/independent-review.ts';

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
            text: 'evidence',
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
    const a = (await read(qa, 'qa', 'session-a')).receipt;
    await assert.rejects(read(critic, 'critic', 'session-a'), /复用/);
    const b = (await read(critic, 'critic', 'session-b')).receipt;
    store.close();
    store = new ForgeStore(db);
    assert.ok(validReviewPair(store, [a, b], binding));
    for (const part of binding.split('/'))
      assert.ok(
        !validReviewPair(store, [a, b], binding.replace(part, 'changed')),
      );
    assert.ok(!validReviewPair(store, [a, {...b, botId: 'forged'}], binding));
    await assert.rejects(read(qa, 'qa', 'session-b'), /复用/);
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
