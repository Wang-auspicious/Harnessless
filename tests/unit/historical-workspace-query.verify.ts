import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {V4SessionDetail} from '../../src/shared/v4-types.ts';

test('旧版项目盘点可只读补查，一条旧失败只产生一份新答案', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-historical-query-'));
  const root = join(dir, '资料整理');
  mkdirSync(root);
  const app = new ForgeRuntime({
    dataDir: join(dir, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await app.start();
    const detail = await app.master.onboardFolder({
      folderPath: root,
      executionMode: 'local',
      language: 'zh-CN',
    });
    const id = detail.session.id;
    const channel = detail.channels![0]!.id;
    const add = app.store.db.prepare(`INSERT INTO v4_collab_posts
      (id,session_id,channel_id,parent_post_id,author_id,author_name,author_kind,author_avatar,author_color,
       model_label,content,attachments_json,mentions_json,reactions_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,'master','#141413',?,?,'[]','[]','[]',?,?)`);
    let tick = Date.now() + 1;
    const put = (
      key: string,
      text: string,
      human: boolean,
      label: string,
      thread: string | null = null,
    ) => {
      const stamp = new Date(tick++).toISOString();
      add.run(
        key,
        id,
        channel,
        thread,
        human ? 'human' : 'agent-coordinator',
        human ? '人' : '协调员',
        human ? 'human' : 'agent',
        label,
        text,
        stamp,
        stamp,
      );
    };
    const question = '你能给我解答一下，我目前正在同步推进的项目有什么吗？';
    const failure = '当前未能收到实时模型响应（旧命令行输出：私有本机记录）。';
    const local = '本地规则引擎 (未检测到可用 CLI 或密钥)';
    put('human-q', question, true, 'Human');
    put('old-failure', failure, false, local);
    put('ordinary', '请记录一个新的工程任务。', true, 'Human');
    put('unrelated-failure', failure, false, local);
    put('ambiguous-1', question, true, 'Human', 'thread-two');
    put('ambiguous-2', question, true, 'Human', 'thread-two');
    put('ambiguous-failure', failure, false, local, 'thread-two');
    const projectPath = '/api/v4/sessions/' + id;
    const request = async (path: string, body?: object) =>
      fetch(app.httpServer.apiBaseUrl + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer ' + app.httpServer.sessionToken,
          'content-type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    const get = async () =>
      (await (await request(projectPath)).json()) as V4SessionDetail;
    const prior = (await get()).posts!;
    assert.equal(
      prior.find(p => p.id === 'old-failure')?.historicalFailure?.sourceQueryId,
      'human-q',
    );
    assert.ok(!JSON.stringify(prior).includes('私有本机记录'));
    assert.ok(
      !prior.find(p => p.id === 'ambiguous-failure')?.historicalFailure
        ?.sourceQueryId,
    );
    const model = t.mock.method(app.master.gateway, 'invokeAgentModel', () => {
      throw Error('本地补查不能调用模型');
    });
    const recover = (key: string) =>
      request(projectPath + '/collab/posts/' + key + '/requery-workspace', {
        language: 'zh-CN',
      });
    assert.equal((await recover('unrelated-failure')).status, 400);
    const both = await Promise.all([
      recover('old-failure'),
      recover('old-failure'),
    ]);
    for (const r of both) assert.equal(r.status, 200);
    const after = (await get()).posts!;
    assert.equal(after.length, prior.length + 1);
    const restored = after.find(p => p.id === 'old-failure')!;
    const answer = after.find(
      p => p.id === restored.historicalFailure?.answerId,
    );
    assert.match(answer?.content ?? '', /资料整理/);
    assert.equal(answer?.modelLabel, 'Local Workspace Records');
    assert.equal(model.mock.callCount(), 0);
    assert.equal(
      app.store.db
        .prepare('SELECT content FROM v4_collab_posts WHERE id=?')
        .get('old-failure')?.content,
      failure,
    );
  } finally {
    await app.stop();
    rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
});
