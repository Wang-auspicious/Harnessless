import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it} from 'node:test';
import {ForgeRuntime} from '../src/server/runtime.ts';

it('keeps a failed reply pending and retries only its original thread and prompt', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forge-reply-retry-'));
  const workspace = join(root, 'project');
  mkdirSync(workspace);
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    const {session} = await runtime.master.onboardFolder({
      folderPath: workspace,
      mode: 'team',
      title: 'Retry check',
      language: 'en',
    });
    const collab = runtime.master.collab;
    const prompts: string[] = [];
    let failing = false;
    t.mock.method(
      runtime.master.gateway,
      'invokeAgentModel',
      async (input: {userPrompt: string}) => {
        prompts.push(input.userPrompt);
        if (failing) throw new Error('connection interrupted');
        return {
          mode: 'live-cli',
          text: 'reply delivered',
          modelLabel: 'test model',
          providerName: 'fixture',
        };
      },
    );
    const send = (content: string, parentPostId?: string) =>
      collab.postToChannel(session.id, {
        content,
        language: 'en',
        allowCli: true,
        parentPostId,
      });
    const parent = await send('@coordinator Discuss the next release');
    const longPrompt =
      '@coordinator ' + 'Original thread content. '.repeat(9) + 'FINAL-MARKER';
    failing = true;
    const failed = await send(longPrompt, parent.post.id);
    assert.equal(failed.spawnedCount, 0);
    assert.equal(
      collab.listUnreadQueue(session.id).find(q => q.postId === failed.post.id)
        ?.status,
      'queued',
    );
    assert.ok(
      collab
        .listPosts(session.id)
        .some(
          p =>
            p.parentPostId === parent.post.id &&
            p.modelLabel === 'Model request failed',
        ),
    );

    failing = false;
    const priorCount = prompts.length;
    await send('@coordinator Separate follow-up');
    assert.equal(prompts.length, priorCount + 1);
    assert.equal(
      collab.listUnreadQueue(session.id).find(q => q.postId === failed.post.id)
        ?.status,
      'queued',
    );

    const counts = await Promise.all([
      collab.drainUnreadQueue(session.id, undefined, true, true),
      collab.drainUnreadQueue(session.id, undefined, true, true),
    ]);
    assert.equal(counts[0]! + counts[1]!, 1);
    assert.ok(prompts.at(-1)?.includes(longPrompt));
    assert.ok(prompts.at(-1)?.includes('Discuss the next release'));
    assert.ok(!prompts.at(-1)?.includes('Separate follow-up'));
    assert.equal(
      collab.listUnreadQueue(session.id).find(q => q.postId === failed.post.id)
        ?.status,
      'done',
    );
    assert.equal(
      collab
        .listPosts(session.id)
        .filter(
          p =>
            p.parentPostId === parent.post.id &&
            p.content === 'reply delivered',
        ).length,
      1,
    );
    // Reopen a database left by a process that exited during a model call.
    runtime.store.db
      .prepare(
        "UPDATE v4_collab_unread_queue SET status = 'processing', processed_at = NULL WHERE post_id = ?",
      )
      .run(failed.post.id);
    const beforeRestart = collab.listPosts(session.id).length;
    await runtime.stop();
    const restarted = new ForgeRuntime({
      dataDir: join(root, 'data'),
      seedDemoOnEmpty: false,
    });
    try {
      await restarted.start();
      assert.equal(
        restarted.master.collab
          .listUnreadQueue(session.id)
          .find(q => q.postId === failed.post.id)?.status,
        'queued',
      );
      assert.equal(
        restarted.master.collab.listPosts(session.id).length,
        beforeRestart,
      );
    } finally {
      await restarted.stop();
    }
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
