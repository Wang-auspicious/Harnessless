import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {
  UnifiedThreadListing,
  CollabPostRecord,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

interface PostOutcome {
  readonly post: CollabPostRecord;
  readonly spawnedCount: number;
  readonly triggeredCommand: string | null;
  readonly deliveryState?: 'completed' | 'unconfirmed';
  readonly detail: V4SessionDetail;
}

const model = (text: string) => ({
  mode: 'live-api' as const,
  modelLabel: 'fixture',
  providerName: 'fixture',
  text,
});

function latch() {
  let release = () => {};
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });
  return {promise, release};
}

function client(address: {
  readonly apiBaseUrl: string;
  readonly sessionToken: string;
}) {
  const fetchPath = (path: string, body?: object) =>
    fetch(address.apiBaseUrl + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${address.sessionToken}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  return {
    raw: fetchPath,
    async request<T>(path: string, body?: object): Promise<T> {
      const response = await fetchPath(path, body);
      const data: unknown = await response.json();
      assert.ok(response.ok, JSON.stringify(data));
      return data as T;
    },
  };
}

test('one channel send reaches SQLite and its handler once, including ordinary and delegated work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-message-receipt-'));
  const repo = join(root, 'repo');
  const dataDir = join(root, 'data');
  mkdirSync(repo);
  writeFileSync(join(repo, 'result.mjs'), 'export const result = 0;\n');
  writeFileSync(
    join(repo, 'package.json'),
    '{"scripts":{"test":"node verify.mjs"}}',
  );
  writeFileSync(
    join(repo, 'verify.mjs'),
    'import assert from "node:assert/strict"; import {result} from "./result.mjs"; assert.equal(result, 42);\n',
  );
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    let calls = 0;
    const started = latch();
    const continueReply = latch();
    runtime.master.gateway.invokeAgentModel = async input => {
      calls++;
      if (input.systemPrompt?.startsWith('Decompose the engineering goal')) {
        return model(
          JSON.stringify([
            {
              role: 'agent-pm',
              title: 'Acceptance',
              goal: 'List acceptance criteria',
            },
            {
              role: 'agent-architect',
              title: 'Boundaries',
              goal: 'List the interface',
            },
          ]),
        );
      }
      if (
        input.systemPrompt?.startsWith(
          'Implement the current Goal within the authorized file scope',
        ) ||
        input.systemPrompt?.startsWith('Propose a scoped code edit')
      ) {
        return model(
          JSON.stringify([
            {path: 'result.mjs', content: 'export const result = 42;\n'},
          ]),
        );
      }
      if (calls === 1) {
        started.release();
        await continueReply.promise;
      }
      return model('fixture reply');
    };
    runtime.master.sessionRunner.runCli = async input => {
      calls++;
      if (calls === 1) {
        started.release();
        await continueReply.promise;
      }
      return {
        ok: true,
        cliId: input.cliId,
        model: input.model ?? 'mock',
        text: 'fixture reply',
        stderr: '',
        durationMs: 1,
        exitCode: 0,
        timedOut: false,
      };
    };
    let api = client(runtime.httpServer);
    const {session, channels} = await api.request<V4SessionDetail>(
      '/api/v4/onboard-folder',
      {folderPath: repo, title: 'Message receipt fixture'},
    );
    const page = `/api/v4/sessions/${session.id}`;
    const path = `${page}/collab/posts`;
    const attachment = {
      id: 'fixture-attachment',
      kind: 'link_preview',
      title: 'Fixture',
      url: 'https://example.test/',
    };
    const plain = {
      requestId: randomUUID(),
      content: '@coordinator Check the status.',
      channelId: channels?.[0]?.id,
      attachments: [attachment],
    };
    const primary = api.request<PostOutcome>(path, plain);
    await started.promise;
    const racing = api.request<PostOutcome>(path, {
      ...plain,
      attachments: [
        {
          url: attachment.url,
          title: attachment.title,
          kind: attachment.kind,
          id: attachment.id,
        },
      ],
    });
    try {
      const assertConflict = async (input: object) => {
        const result = await api.raw(path, input);
        assert.equal(result.status, 409);
        assert.match(
          JSON.stringify(await result.json()),
          /IDEMPOTENCY_CONFLICT|already used/,
        );
      };
      await assertConflict({...plain, content: 'Changed request'});
      await assertConflict({...plain, channelId: channels?.[1]?.id});
      await assertConflict({
        ...plain,
        attachments: [{...attachment, title: 'Changed attachment'}],
      });
      assert.equal(calls, 1);
    } finally {
      continueReply.release();
    }
    const [initial, duplicate] = await Promise.all([primary, racing]);
    assert.equal(initial.post.id, duplicate.post.id);
    assert.equal(duplicate.deliveryState, 'completed');
    assert.equal(calls, 1);
    const postedBeforeLoss = await api.request<PostOutcome>(path, plain);
    assert.equal(postedBeforeLoss.post.id, initial.post.id);
    assert.equal(calls, 1);
    const separate = await api.request<PostOutcome>(path, {
      ...plain,
      requestId: randomUUID(),
    });
    assert.notEqual(separate.post.id, initial.post.id);
    assert.equal(calls, 2);
    const legacy = {...plain, requestId: undefined};
    assert.notEqual(
      (await api.request<PostOutcome>(path, legacy)).post.id,
      (await api.request<PostOutcome>(path, legacy)).post.id,
    );
    assert.equal(calls, 4);

    const analysis = {
      requestId: randomUUID(),
      content: '/delegate Assess boundaries',
    };
    const analysisRun = await api.request<PostOutcome>(path, analysis);
    assert.equal(analysisRun.triggeredCommand, 'delegate');
    assert.equal(analysisRun.spawnedCount, 2);
    const analysisCalls = calls;
    const analysisRepeat = await api.request<PostOutcome>(path, analysis);
    assert.equal(analysisRepeat.post.id, analysisRun.post.id);
    assert.equal(analysisRepeat.spawnedCount, 2);
    assert.equal(calls, analysisCalls);

    const edit = {
      requestId: randomUUID(),
      content: '/delegate-edit result.mjs -- Set the value',
      language: 'en',
    };
    const [editRun, editRace] = await Promise.all([
      api.request<PostOutcome>(path, edit),
      api.request<PostOutcome>(path, edit),
    ]);
    assert.equal(editRun.triggeredCommand, 'delegate-edit');
    assert.equal(editRun.spawnedCount, 1);
    assert.equal(editRace.post.id, editRun.post.id);
    const editCalls = calls;
    assert.equal(
      (await api.request<PostOutcome>(path, edit)).post.id,
      editRun.post.id,
    );
    assert.equal(calls, editCalls);
    const threads = (
      await api.request<UnifiedThreadListing>(
        `/api/v4/threads?sessionId=${encodeURIComponent(session.id)}`,
      )
    ).threads;
    assert.equal(
      threads.filter(thread => thread.sourcePostId === editRun.post.id).length,
      1,
    );
    assert.equal(
      threads.filter(thread => thread.sourcePostId === analysisRun.post.id)
        .length,
      2,
    );
    const editThread = threads.find(
      thread => thread.sourcePostId === editRun.post.id,
    );
    const committed = /Verified commit ([a-f0-9]{40,64})/.exec(
      editThread?.lastSummary ?? '',
    )?.[1];
    assert.ok(
      committed,
      editThread?.lastSummary ?? 'Scoped edit thread missing',
    );
    const artifact = await runtime.runner.run({
      executable: 'git',
      args: ['show', `${committed}:result.mjs`],
      cwd: repo,
    });
    assert.equal(artifact.exitCode, 0);
    assert.match(artifact.stdout, /result = 42/);
    assert.match(readFileSync(join(repo, 'result.mjs'), 'utf8'), /result = 0/);

    await runtime.stop();
    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await runtime.start();
    runtime.master.gateway.invokeAgentModel = async () => {
      calls++;
      throw Error('A retry after restart must not invoke the model');
    };
    api = client(runtime.httpServer);
    const after = await Promise.all(
      [plain, analysis, edit].map(body => api.request<PostOutcome>(path, body)),
    );
    assert.deepEqual(
      after.map(item => item.post.id),
      [initial.post.id, analysisRun.post.id, editRun.post.id],
    );
    assert.ok(after.every(item => item.deliveryState === 'completed'));
    assert.equal(calls, editCalls);
    assert.ok(
      after[0]?.detail.posts?.some(post => post.content === 'fixture reply'),
    );
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('an interrupted accepted channel send reopens the original post after a real process restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-message-interrupt-'));
  const dataDir = join(root, 'data');
  const script = `
    import {ForgeRuntime} from './src/main/daemon/runtime.ts';
    const runtime = new ForgeRuntime({dataDir: process.argv[1], seedDemoOnEmpty: false});
    await runtime.start();
    const session = await runtime.master.onboardFolder({folderPath: process.argv[2], title: 'Interrupted send'});
    runtime.master.sessionRunner.runCli = () => {
      process.send({stage:'started'});
      return new Promise(() => {});
    };
    process.send({stage:'ready', address:{
      apiBaseUrl: runtime.httpServer.apiBaseUrl, sessionToken: runtime.httpServer.sessionToken,
    }, sessionId: session.session.id});
  `;
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const child = spawn(
    process.execPath,
    [
      '--experimental-strip-types',
      '--input-type=module',
      '-e',
      script,
      dataDir,
      repo,
    ],
    {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  );
  let runtime: ForgeRuntime | undefined;
  try {
    const nextSignal = async () =>
      Promise.race([
        once(child, 'message').then(([message]) => message),
        once(child, 'exit').then(() => {
          throw new Error('Message fixture exited unexpectedly');
        }),
      ]);
    const ready = await nextSignal();
    assert.equal(ready.stage, 'ready');
    const route = `/api/v4/sessions/${ready.sessionId}/collab/posts`;
    const body = {
      requestId: randomUUID(),
      content: '@coordinator Continue the review.',
    };
    const pending = nextSignal();
    const lost = client(ready.address)
      .raw(route, body)
      .catch(() => undefined);
    assert.equal((await pending).stage, 'started');
    const exit = once(child, 'exit');
    child.kill();
    await exit;
    assert.equal(await lost, undefined);

    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await runtime.start();
    let invocations = 0;
    runtime.master.sessionRunner.runCli = async input => {
      invocations++;
      return {
        ok: true,
        cliId: input.cliId,
        model: input.model ?? 'mock',
        text: 'fresh user request',
        stderr: '',
        durationMs: 1,
        exitCode: 0,
        timedOut: false,
      };
    };
    const api = client(runtime.httpServer);
    const replay = await api.request<PostOutcome>(route, body);
    assert.equal(replay.deliveryState, 'unconfirmed');
    assert.equal(replay.post.content, body.content);
    assert.equal(invocations, 0);
    assert.equal(
      replay.detail.posts?.filter(
        post => post.authorKind === 'human' && post.content === body.content,
      ).length,
      1,
    );
    const explicit = await api.request<PostOutcome>(route, {
      ...body,
      requestId: randomUUID(),
    });
    assert.notEqual(explicit.post.id, replay.post.id);
    assert.equal(invocations, 1);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
    await runtime?.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
