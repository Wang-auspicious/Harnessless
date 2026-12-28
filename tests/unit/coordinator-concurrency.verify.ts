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
import {setTimeout as delay} from 'node:timers/promises';
import {ChatDrafts} from '../../src/renderer/src/components/v4/chat-drafts.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {
  UnifiedThreadListing,
  CollabPostRecord,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

function gate() {
  let release = () => {};
  const waiting = new Promise<void>(resolve => {
    release = resolve;
  });
  return {waiting, release};
}

async function waitFor(label: string, check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(40);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

test('conversation sends use ownership tokens across channels, Home and late release', () => {
  const drafts = new ChatDrafts();
  const projectA = drafts.beginSend('project-a');
  const bot = drafts.beginSend('bot');
  const home = drafts.beginSend(null);
  assert.ok(projectA && bot && home);
  assert.equal(drafts.beginSend('project-a'), null);
  assert.equal(home.transfer('bot'), false);
  assert.equal(drafts.isPending(null), true);
  assert.equal(drafts.isPending('bot'), true);

  bot.release();
  assert.equal(home.transfer('bot'), true);
  bot.release();
  assert.equal(drafts.isPending('bot'), true);
  assert.equal(drafts.isPending(null), false);
  const nextHome = drafts.beginSend(null);
  assert.ok(nextHome);
  home.release();
  assert.equal(drafts.isPending('bot'), false);
  assert.equal(drafts.isPending(null), true);
  assert.equal(drafts.isPending('project-a'), true);
  nextHome.release();
  projectA.release();
});

test('Bot coordinates concurrent repos, linked checkout overlaps, three slots, and older ready groups', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-bot-parallel-'));
  const app = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  const gates = new Map<string, ReturnType<typeof gate>>();
  const started: string[] = [];
  const pending: Promise<unknown>[] = [];
  let active = 0;
  let peak = 0;
  let finishing = false;
  const response = (text: string) => ({
    mode: 'live-api' as const,
    text,
    modelLabel: 'fixture',
    providerName: 'fixture',
  });
  const mockGate = async (name: string) => {
    started.push(name);
    if (finishing) return;
    const hold = gate();
    gates.set(name, hold);
    await hold.waiting;
  };
  try {
    await app.start();
    app.master.gateway.invokeAgentModel = async input => {
      active++;
      peak = Math.max(peak, active);
      try {
        if (input.systemPrompt?.startsWith('Decompose the engineering goal')) {
          started.push('plan');
          return response(
            JSON.stringify([
              {
                role: 'agent-architect',
                title: 'Architecture',
                goal: 'Inspect the interfaces',
              },
              {role: 'agent-pm', title: 'Acceptance', goal: 'List checks'},
              {
                role: 'agent-reviewer',
                title: 'Review',
                goal: 'Find open questions',
              },
            ]),
          );
        }
        if (input.systemPrompt?.startsWith('Answer the original request')) {
          started.push('summary');
          return response('Combined specialist evidence');
        }
        if (input.systemPrompt?.startsWith('Act as')) {
          await mockGate(input.agentId);
          return response('Independent inspection');
        }
        const kind = /^Goal: (\S+)/m.exec(input.userPrompt)?.[1];
        assert.ok(kind);
        await mockGate(kind);
        return response(
          JSON.stringify([
            {
              path: kind === 'disjoint' ? 'secondary.mjs' : 'result.mjs',
              content: `export const result = ${kind === 'failed' ? '-1' : '42'};\n`,
            },
          ]),
        );
      } finally {
        active--;
      }
    };
    const request = async <T>(path: string, payload?: object): Promise<T> => {
      const result = await fetch(app.httpServer.apiBaseUrl + path, {
        method: payload ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${app.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: payload && JSON.stringify(payload),
      });
      const json: unknown = await result.json();
      assert.ok(result.ok, JSON.stringify(json));
      return json as T;
    };
    const onboard = (path: string, title: string) =>
      request<V4SessionDetail>('/api/v4/onboard-folder', {
        folderPath: path,
        title,
        language: 'en',
      });
    const newProject = async (title: string) => {
      const path = join(root, title);
      mkdirSync(path);
      for (const file of ['result.mjs', 'secondary.mjs'])
        writeFileSync(join(path, file), 'export const result = 0;\n');
      writeFileSync(
        join(path, 'package.json'),
        '{"scripts":{"test":"node verify.mjs"}}',
      );
      writeFileSync(
        join(path, 'verify.mjs'),
        [
          'import assert from "node:assert/strict";',
          'import {result as a} from "./result.mjs";',
          'import {result as b} from "./secondary.mjs";',
          'assert.ok(a === 42 || b === 42);',
        ].join('\n'),
      );
      return {path, ...(await onboard(path, title))};
    };
    const alpha = await newProject('Alpha');
    const beta = await newProject('Beta');
    const gamma = await newProject('Gamma');
    const linked = join(root, 'linked');
    const git = await app.runner.run({
      executable: 'git',
      args: ['worktree', 'add', '-b', 'fixture-linked', linked],
      cwd: alpha.path,
    });
    assert.equal(git.exitCode, 0, git.stderr);
    const alphaLinked = await onboard(linked, 'Alpha linked');
    const channelPath = (origin: V4SessionDetail) =>
      `/api/v4/sessions/${origin.session.id}/collab/posts`;
    const submit = (origin: V4SessionDetail, content: string) => {
      const post = request<{post: CollabPostRecord; spawnedCount: number}>(
        channelPath(origin),
        {requestId: randomUUID(), content, language: 'en'},
      );
      pending.push(post);
      return post;
    };
    const worker = (
      origin: V4SessionDetail,
      name: string,
      path = 'result.mjs',
    ) => submit(origin, `/delegate-edit ${path} -- ${name}`);
    const received = (origin: V4SessionDetail, name: string) =>
      waitFor(name, async () =>
        (
          await request<{posts: CollabPostRecord[]}>(channelPath(origin))
        ).posts.some(
          post => post.authorKind === 'human' && post.content.endsWith(name),
        ),
      );
    const running = (name: string) => waitFor(name, () => gates.has(name));
    const release = (name: string) => gates.get(name)?.release();

    const first = worker(alpha, 'first');
    await running('first');
    const blocked = worker(alphaLinked, 'overlap');
    await received(alphaLinked, 'overlap');
    const independent = worker(alphaLinked, 'disjoint', 'secondary.mjs');
    const secondRepo = worker(beta, 'second');
    await Promise.all([running('disjoint'), running('second')]);
    assert.equal(active, 3);
    assert.ok(!started.includes('overlap'));

    const batch = submit(gamma, '/delegate Read three work streams');
    await received(gamma, 'streams');
    release('second');
    await waitFor('queued planner', () => started.includes('plan'));
    // The planner is complete by the time the user can see the next accepted post.
    const late = worker(beta, 'late');
    await received(beta, 'late');
    release('disjoint');
    await delay(200);
    assert.ok(!started.includes('late'));
    release('first');
    await running('overlap');
    assert.ok(!started.includes('late'));
    release('overlap');
    const roles = ['agent-architect', 'agent-pm', 'agent-reviewer'];
    await Promise.all(roles.map(running));
    assert.equal(active, 3);
    assert.equal(peak, 3);
    for (const role of roles) release(role);
    await running('late');
    release('late');
    await Promise.all([first, blocked, independent, secondRepo, batch, late]);

    const failed = worker(gamma, 'failed');
    await running('failed');
    release('failed');
    const gammaPost = await failed;
    assert.equal(gammaPost.spawnedCount, 1);
    const snapshot = await request<UnifiedThreadListing>(
      `/api/v4/threads?sessionId=${encodeURIComponent(gamma.session.id)}`,
    );
    const failedRun = snapshot.threads.find(
      thread => thread.sourcePostId === gammaPost.post.id,
    );
    assert.equal(failedRun?.status, 'failed');
    assert.match(failedRun.lastSummary, /Verification failed.*npm test/);
    const allGammaPosts = (
      await request<{posts: CollabPostRecord[]}>(channelPath(gamma))
    ).posts;
    assert.ok(
      allGammaPosts.some(post =>
        post.content.includes('Combined specialist evidence'),
      ),
    );
    assert.equal(
      snapshot.threads.filter(
        thread => thread.sourcePostId === failedRun.sourcePostId,
      ).length,
      1,
    );
    const alphaSnapshot = await request<UnifiedThreadListing>(
      `/api/v4/threads?sessionId=${encodeURIComponent(alpha.session.id)}`,
    );
    assert.match(
      alphaSnapshot.threads[0]?.lastSummary ?? '',
      /Verified commit.*npm test/,
    );
    assert.equal(
      readFileSync(join(alpha.path, 'result.mjs'), 'utf8'),
      'export const result = 0;\n',
    );
    assert.equal(peak, 3);
  } finally {
    finishing = true;
    for (const hold of gates.values()) hold.release();
    await Promise.allSettled(pending);
    await app.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('restart preserves running and queued Bot requests without launching them again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-queued-bot-restart-'));
  const dataDir = join(root, 'data');
  const repo = join(root, 'repo');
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
  const script = `
    import {ForgeRuntime} from './src/main/daemon/runtime.ts';
    const app = new ForgeRuntime({dataDir: process.argv[1], seedDemoOnEmpty: false});
    await app.start();
    const {session} = await app.master.onboardFolder({folderPath: process.argv[2], title:'Queued Bot'});
    app.master.gateway.invokeAgentModel = () => {
      process.send({kind:'started'});
      return new Promise(() => {});
    };
    process.send({kind:'ready', apiBaseUrl: app.httpServer.apiBaseUrl, sessionToken: app.httpServer.sessionToken, sessionId: session.id});
  `;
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
  const childExit = once(child, 'exit');
  let restarted: ForgeRuntime | undefined;
  try {
    const signal = () =>
      Promise.race([
        once(child, 'message').then(([message]) => message),
        childExit.then(() => {
          throw new Error('Fixture process exited before the gate');
        }),
      ]);
    let address = await signal();
    assert.equal(address.kind, 'ready');
    const sessionId = address.sessionId;
    const page = `/api/v4/sessions/${sessionId}`;
    const postsPath = `${page}/collab/posts`;
    const send = (payload?: object, path = postsPath) =>
      fetch(address.apiBaseUrl + path, {
        method: payload ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${address.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: payload && JSON.stringify(payload),
      });
    async function read<T>(response: Response): Promise<T> {
      assert.ok(response.ok);
      return (await response.json()) as T;
    }
    const getThreads = async () =>
      read<UnifiedThreadListing>(
        await send(
          undefined,
          `/api/v4/threads?sessionId=${encodeURIComponent(sessionId)}`,
        ),
      );
    const running = {
      requestId: randomUUID(),
      content: '/delegate-edit result.mjs -- Held at model',
    };
    const waiting = {
      requestId: randomUUID(),
      content: '/delegate-edit result.mjs -- Wait for overlapping file',
    };
    const started = signal();
    const first = send(running).catch(() => undefined);
    assert.equal((await started).kind, 'started');
    const next = send(waiting).catch(() => undefined);
    await waitFor('queued original post', async () => {
      const {posts} = await read<{posts: CollabPostRecord[]}>(await send());
      return posts.some(
        (post: CollabPostRecord) =>
          post.authorKind === 'human' && post.content === waiting.content,
      );
    });
    const active = await getThreads();
    assert.equal(active.threads.length, 1);
    assert.equal(active.threads[0]?.status, 'running');
    child.kill();
    await childExit;
    assert.deepEqual(await Promise.all([first, next]), [undefined, undefined]);

    restarted = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await restarted.start();
    address = restarted.httpServer;
    let invocations = 0;
    restarted.master.gateway.invokeAgentModel = async () => {
      invocations++;
      return {
        mode: 'live-api',
        modelLabel: 'fixture',
        providerName: 'fixture',
        text: JSON.stringify([
          {path: 'result.mjs', content: 'export const result = 42;\n'},
        ]),
      };
    };
    for (const payload of [running, waiting]) {
      const reply = await send(payload);
      assert.equal(reply.status, 201);
      const accepted = await read<{
        post: CollabPostRecord;
        deliveryState: string;
      }>(reply);
      assert.equal(accepted.post.content, payload.content);
      assert.equal(accepted.deliveryState, 'unconfirmed');
    }
    const state = await getThreads();
    assert.equal(state.threads.length, 1);
    assert.equal(state.threads[0]?.status, 'failed');
    assert.equal(invocations, 0);
    const retry = await send({...waiting, requestId: randomUUID()});
    assert.equal(retry.status, 201);
    const data = await read<{post: CollabPostRecord}>(retry);
    const after = await getThreads();
    assert.equal(
      after.threads.find(thread => thread.sourcePostId === data.post.id)
        ?.status,
      'done',
    );
    assert.equal(invocations, 1);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await childExit;
    await restarted?.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
