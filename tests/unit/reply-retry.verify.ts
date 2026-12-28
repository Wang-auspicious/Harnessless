import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

it('settles a native hard ceiling without replaying the request through the unread queue', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forge-ceiling-'));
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
      title: 'Ceiling check',
      language: 'en',
    });
    const {collab, sessionRunner} = runtime.master;
    t.mock.method(sessionRunner, 'runCli', async () => {
      throw new Error('达到原生请求硬时限 (hard ceiling exceeded)');
    });
    const {post} = await collab.postToChannel(session.id, {
      content: '@coordinator Review the current draft',
      language: 'en',
      allowCli: true,
    });
    const turn = sessionRunner.journalStore.getTurn(post.id);
    assert.ok(turn);
    const status = () =>
      collab.listUnreadQueue(session.id).find(q => q.postId === post.id)
        ?.status;
    assert.deepEqual(
      [turn?.errorKind, status()],
      ['hard_ceiling_timeout', 'done'],
    );
    assert.throws(
      () => collab.retrySessionTurn(session.id, {noticePostId: post.id}),
      /hard ceiling/i,
    );
    runtime.store.db
      .prepare(
        "UPDATE v4_collab_unread_queue SET status='queued' WHERE post_id=?",
      )
      .run(post.id);
    assert.equal(
      await collab.drainUnreadQueue(session.id, post.id, true, true),
      0,
    );
    assert.equal(status(), 'done');
    assert.equal(
      sessionRunner.journalStore.getTurn(post.id)?.attemptId,
      turn.attemptId,
    );
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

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
    const broadcasts = t.mock.method(runtime.httpServer, 'broadcast');
    const prompts: string[] = [];
    let failing = false;
    t.mock.method(
      runtime.master.sessionRunner,
      'runCli',
      async (input: {
        cliId: 'pi' | 'codex' | 'claude' | 'agy' | 'opencode' | 'gemini';
        model?: string;
        userPrompt: string;
      }) => {
        prompts.push(input.userPrompt);
        if (failing) throw new Error('connection interrupted');
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model ?? 'mock',
          text: 'reply delivered',
          stderr: '',
          durationMs: 1,
          exitCode: 0,
          timedOut: false,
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
    const turnStates = broadcasts.mock.calls
      .map(call => call.arguments[0])
      .filter(ev => ev.type === 'session.turn.state')
      .map(ev => ev.turn)
      .filter(turn => turn.sourcePostId === failed.post.id);
    assert.equal(turnStates.at(-1)?.state, 'failed');
    assert.equal(turnStates.filter(turn => turn.state === 'failed').length, 1);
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

    const failedReply = collab
      .listPosts(session.id)
      .find(p => p.modelLabel === 'Model request failed');
    await collab.drainUnreadQueue(session.id, failed.post.id, true, true);
    assert.equal(
      collab
        .listPosts(session.id)
        .filter(p => p.modelLabel === 'Model request failed').length,
      1,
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
    assert.equal(
      collab.listPosts(session.id).find(p => p.id === failedReply?.id)?.content,
      'reply delivered',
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

it('orders unsteerable messages per native conversation without blocking other projects', async t => {
  const root = mkdtempSync(join(tmpdir(), 'channel-writer-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  let release!: () => void;
  const hold = new Promise<void>(resolve => {
    release = resolve;
  });
  try {
    const {master} = runtime;
    const open = async (name: string) => {
      const folderPath = join(root, name);
      mkdirSync(folderPath);
      return (await master.onboardFolder({folderPath, language: 'en'})).session;
    };
    const first = await open('first');
    const second = await open('second');
    let started!: () => void;
    const writing = new Promise<void>(resolve => {
      started = resolve;
    });
    const order: string[] = [];
    t.mock.method(
      master.sessionRunner,
      'runCli',
      async (input: {cliId: string; cwd: string}) => {
        if (input.cwd === first.workspacePath && order.length === 0) {
          order.push('started');
          started();
          await hold;
          order.push('finished');
        } else {
          order.push(
            input.cwd === first.workspacePath ? 'follow-up' : 'independent',
          );
        }
        return {
          ok: true,
          cliId: input.cliId,
          model: 'fixture',
          text: 'Inspection complete.',
          stderr: '',
          durationMs: 1,
          exitCode: 0,
          timedOut: false,
        };
      },
    );
    const send = (id: string, content: string) =>
      master.collab.postToChannel(id, {
        content,
        language: 'en',
        allowCli: true,
      });
    const initial = send(first.id, 'Inspect the source folder.');
    await writing;
    t.mock.method(master.sessionRunner, 'steerActiveTurn', async () => true);
    const followUp = master.collab.postToChannel(first.id, {
      requestId: 'budget-grant-dsp_review',
      content: 'Continue the original review using the single granted attempt.',
      language: 'en',
      allowCli: true,
      skipSteerIfBusy: true,
    });
    await send(second.id, 'Inspect the independent folder.');
    const queued = master.collab.getActiveTurn(first.id);
    const independent = master.collab.getActiveTurn(second.id);
    const third = send(first.id, 'Inspect the release folder last.');
    const lastQueued = master.collab.getActiveTurn(first.id);
    release();
    const replies = await Promise.all([initial, followUp, third]);
    assert.equal(replies[1].triggeredCommand, null);
    assert.equal(replies[2].triggeredCommand, null);
    assert.equal(lastQueued?.turnId, replies[2].post.id);
    assert.equal(lastQueued?.waitingForChannel, true);
    assert.equal(queued?.turnId, replies[1].post.id);
    assert.equal(queued?.waitingForChannel, true);
    assert.equal(queued?.activeToolCount, 0);
    assert.equal(independent, null);
    assert.equal(master.collab.getActiveTurn(first.id), null);
    assert.deepEqual(order, [
      'started',
      'independent',
      'finished',
      'follow-up',
      'follow-up',
    ]);
    for (const reply of replies) {
      assert.equal(
        master.sessionRunner.journalStore.getTurn(reply.post.id)?.state,
        'completed',
      );
    }
  } finally {
    release();
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
