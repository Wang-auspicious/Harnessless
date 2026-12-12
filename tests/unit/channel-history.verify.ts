import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {V4SessionDetail} from '../../src/shared/v4-types.ts';

test('channel fork and rewind persist the chosen prefix and use it on the next model turn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'channel-history-'));
  const repo = join(dir, 'project');
  mkdirSync(repo);
  const file = join(repo, 'notes.txt');
  writeFileSync(file, 'uncommitted work');
  const config = {dataDir: join(dir, 'data'), seedDemoOnEmpty: false};
  let runtime = new ForgeRuntime(config);
  const raw = (path: string, body?: object) =>
    fetch(runtime.httpServer.apiBaseUrl + '/api/v4/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  async function request<T>(path: string, body?: object) {
    const res = await raw(path, body);
    const json: unknown = await res.json();
    assert.ok(res.ok, JSON.stringify(json));
    return json as T;
  }
  type Result = {detail: V4SessionDetail; channelId: string; draft: string};
  try {
    await runtime.start();
    let history: string[] = [];
    const mockModel = () => {
      runtime.master.sessionRunner.runCli = async input => {
        const prompt = input.userPrompt;
        const histMatch =
          /Recent conversation history:\n([\s\S]*?)\n\n(?:Message attachments:|Current user request:)/.exec(
            prompt,
          );
        history = histMatch
          ? histMatch[1]!
              .split('\n')
              .map(line => line.replace(/^\[[^\]]+\]:\s*/, ''))
          : [];
        const reqMatch = /Current user request:\n([\s\S]*)$/.exec(prompt);
        const latest = (reqMatch?.[1] ?? prompt).trim();
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model ?? 'mock',
          text: 'answer ' + latest,
          stderr: '',
          durationMs: 1,
          exitCode: 0,
          timedOut: false,
        };
      };
    };
    mockModel();
    const source = await request<V4SessionDetail>('onboard-folder', {
      folderPath: repo,
      title: 'Project',
      language: 'en',
    });
    const sid = source.session.id;
    const cid = source.channels![0]!.id;
    const send = async (
      sessionId: string,
      channelId: string,
      content: string,
    ) =>
      request<{detail: V4SessionDetail}>(`sessions/${sessionId}/collab/posts`, {
        channelId,
        content,
        requestId: randomUUID(),
      });
    await send(sid, cid, 'first');
    runtime.master.collab.postAgentNotice(sid, {
      channelId: cid,
      content: 'remaining first-turn output',
      modelLabel: 'fixture',
    });
    const {detail: second} = await send(sid, cid, 'second');
    const posts = second.posts!.filter(p => p.channelId === cid);
    const firstAnswer = posts.find(p => p.content === 'answer first')!;
    const secondQuestion = posts.find(p => p.content === 'second')!;
    const last = posts.at(-1)!;
    const actionPath = (postId: string, action: string, channel = cid) =>
      `sessions/${sid}/channels/${channel}/posts/${postId}/${action}`;
    const requestId = randomUUID();
    const fork = await request<Result>(actionPath(firstAnswer.id, 'fork'), {
      requestId,
    });
    const texts = (detail: V4SessionDetail) =>
      detail.posts!.map(p => p.content);
    assert.deepEqual(
      texts(fork.detail),
      texts(second).slice(0, texts(second).indexOf('second')),
    );
    assert.equal(fork.draft, '');
    const userForkBody = {requestId: randomUUID()};
    const userFork = await request<Result>(
      actionPath(secondQuestion.id, 'fork'),
      userForkBody,
    );
    assert.equal(userFork.draft, '');
    assert.equal(userFork.detail.session.forkParentSessionId, sid);
    assert.deepEqual(texts(userFork.detail), [...texts(fork.detail), 'second']);
    assert.equal(
      (
        await request<Result>(
          actionPath(secondQuestion.id, 'fork'),
          userForkBody,
        )
      ).draft,
      '',
    );
    const tip = await request<Result>(actionPath(last.id, 'fork'), {});
    assert.deepEqual(texts(tip.detail), texts(second));
    assert.notEqual(fork.detail.session.id, sid);
    assert.equal(
      (await request<Result>(actionPath(firstAnswer.id, 'fork'), {requestId}))
        .detail.session.id,
      fork.detail.session.id,
    );
    assert.equal(
      (await raw(actionPath(secondQuestion.id, 'fork'), {requestId})).status,
      409,
    );
    assert.equal(
      (
        await raw(actionPath(secondQuestion.id, 'rewind'), {
          expectedLastPostId: firstAnswer.id,
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await raw(
          actionPath(secondQuestion.id, 'fork', source.channels![1]!.id),
          {},
        )
      ).status,
      404,
    );
    for (const [threadId, sourceId] of [
      ['affected', secondQuestion.id],
      ['retained', posts[0]!.id],
    ] as const) {
      runtime.store.db
        .prepare(
          `INSERT INTO chief_threads
        (id,session_id,source_post_id,channel_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at)
        VALUES(?,?,?,?, '', 'critic', 'review','review','single_worker','failed','[]',datetime('now'))`,
        )
        .run(threadId, sid, sourceId, cid);
      for (const kind of ['thread', 'task'])
        runtime.store.suite.createInboxItem({
          id: threadId + '-' + kind,
          sessionId: sid,
          category: 'escalations',
          title: 'Review',
          body: 'confirm',
          entityType: kind,
          entityId: kind === 'thread' ? threadId : 'task-' + threadId,
          sourceLabel: threadId,
        });
    }
    const checkProjections = async (rewound: boolean) => {
      const items = runtime.store.suite.listInbox().map(item => item.id);
      const {threads} = await request<{
        threads: {threadId: string; archived: boolean; status: string}[];
      }>('threads');
      assert.equal(
        threads.find(t => t.threadId === 'affected')?.archived,
        rewound,
      );
      assert.equal(
        threads.find(t => t.threadId === 'retained')?.archived,
        false,
      );
      assert.equal(
        threads.find(t => t.threadId === 'affected')?.status,
        'failed',
      );
      for (const kind of ['thread', 'task']) {
        assert.equal(items.includes('affected-' + kind), !rewound);
        assert.ok(items.includes('retained-' + kind));
      }
    };
    const rewind = await request<Result>(
      actionPath(secondQuestion.id, 'rewind'),
      {expectedLastPostId: last.id},
    );
    await checkProjections(true);
    assert.equal(rewind.draft, 'second');
    assert.deepEqual(texts(rewind.detail), texts(fork.detail));
    assert.equal(readFileSync(file, 'utf8'), 'uncommitted work');
    await runtime.stop();
    runtime = new ForgeRuntime(config);
    await runtime.start();
    mockModel();
    const listed = await request<{sessions: {id: string}[]}>('sessions');
    assert.ok(
      [sid, fork.detail.session.id].every(id =>
        listed.sessions.some(s => s.id === id),
      ),
    );
    const reloaded = await request<V4SessionDetail>(`sessions/${sid}`);
    const marker = reloaded.historyMarkers!.find(m => m.channelId === cid)!;
    assert.equal(marker.state, 'rewound');
    const markerBody = {markerId: marker.markerId};
    const restored = await request<Result>(
      actionPath(secondQuestion.id, 'undo'),
      markerBody,
    );
    await checkProjections(false);
    assert.deepEqual(texts(restored.detail), texts(second));
    assert.equal(restored.detail.historyMarkers![0]!.state, 'restored');
    assert.equal(
      (await raw(actionPath(secondQuestion.id, 'undo'), markerBody)).status,
      409,
    );
    const redone = await request<Result>(
      actionPath(secondQuestion.id, 'redo'),
      markerBody,
    );
    await checkProjections(true);
    assert.equal(redone.draft, 'second');
    assert.deepEqual(texts(redone.detail), texts(rewind.detail));
    await send(fork.detail.session.id, fork.channelId, 'branch only');
    assert.ok(history.includes('first') && history.includes('answer first'));
    assert.ok(!history.includes('second'));
    const changed = await send(sid, cid, 'changed question');
    assert.deepEqual(changed.detail.historyMarkers, []);
    assert.equal(
      (await raw(actionPath(secondQuestion.id, 'undo'), markerBody)).status,
      409,
    );
    assert.ok(
      history.includes('first') &&
        !history.includes('second') &&
        !history.includes('branch only'),
    );
    assert.equal(readFileSync(file, 'utf8'), 'uncommitted work');
  } finally {
    await runtime.stop();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('removing a history thread survives restart without touching its parent, sibling or CLI evidence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'thread-removal-'));
  const config = {dataDir: join(dir, 'data'), seedDemoOnEmpty: false};
  const project = join(dir, 'project');
  mkdirSync(project);
  let runtime = new ForgeRuntime(config);
  const call = (path: string, method = 'GET') =>
    fetch(runtime.httpServer.apiBaseUrl + '/api/v4/' + path, {
      method,
      headers: {Authorization: 'Bearer ' + runtime.httpServer.sessionToken},
    });
  try {
    await runtime.start();
    const {
      session: {id: sessionId, title},
    } = (await (
      await fetch(runtime.httpServer.apiBaseUrl + '/api/v4/onboard-folder', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({folderPath: project, language: 'en'}),
      })
    ).json()) as V4SessionDetail;
    const insert = runtime.store.db.prepare(`INSERT INTO chief_threads
      (id,session_id,repo_id,bot_id,title,goal,mode,status,scope_json,updated_at,transcript_path)
      VALUES(?,?,'','independent-critic','Repeated review','Review','single_worker',?,'[]',datetime('now'),?)`);
    const transcript = join(dir, 'thread.jsonl');
    writeFileSync(transcript, '{}\n');
    insert.run('old', sessionId, 'failed', transcript);
    insert.run('other', sessionId, 'done', null);
    const url = 'threads?sessionId=' + sessionId;
    const ids = async (path: string) =>
      (
        (await (await call(path)).json()) as {threads: {threadId: string}[]}
      ).threads
        .map(t => t.threadId)
        .sort();
    assert.deepEqual(await ids(url), ['old', 'other']);
    runtime.store.db
      .prepare("UPDATE chief_threads SET status='running' WHERE id='old'")
      .run();
    assert.equal((await call('threads/old', 'DELETE')).status, 409);
    runtime.store.db
      .prepare("UPDATE chief_threads SET status='failed' WHERE id='old'")
      .run();
    assert.equal((await call('threads/old', 'DELETE')).status, 200);
    assert.deepEqual(await ids('threads'), ['other']);
    await runtime.stop();
    runtime = new ForgeRuntime(config);
    await runtime.start();
    assert.deepEqual(await ids(url), ['other']);
    assert.equal((await call('threads/old/events')).status, 404);
    assert.equal((await call('threads/old/transcript')).status, 404);
    assert.equal(runtime.store.v4.getSessionOrThrow(sessionId).title, title);
    assert.equal(readFileSync(transcript, 'utf8'), '{}\n');
  } finally {
    await runtime.stop();
    rmSync(dir, {recursive: true, force: true, maxRetries: 5});
  }
});
