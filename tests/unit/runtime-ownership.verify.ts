import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {createInterface} from 'node:readline';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  acquireRuntimeOwnership,
  desktopDataDirectory,
  runtimeNamespace,
} from '../../src/main/daemon/runtime-ownership.ts';
import type {SwarmSnapshot} from '../../src/shared/swarm-types.ts';
import type {V4SessionDetail} from '../../src/shared/v4-types.ts';

test('runtime startup recovers closed scoped requests and preserves live owners, approvals, and worktree files', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-runtime-recovery-'));
  const dataDir = join(dir, 'data');
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    const http = async (path: string, body?: unknown): Promise<Response> =>
      fetch(`${runtime.httpServer.apiBaseUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
          'X-Forge-Language': 'zh-CN',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const onboarded = await http('/api/v4/onboard-folder', {
      folderPath: repo,
      title: '中断恢复夹具',
    });
    assert.equal(onboarded.status, 201);
    const detail = (await onboarded.json()) as V4SessionDetail;
    const sessionId = detail.session.id;
    const channelId = detail.channels![0]!.id;
    const root = runtime.master.collab.postAgentNotice(sessionId, {
      channelId,
      content: 'Running',
      modelLabel: 'Bot Dispatch',
    });
    const residual = join(runtime.worktreesRoot, 'preserved-fixture');
    mkdirSync(residual);
    writeFileSync(
      join(residual, 'uncommitted.txt'),
      'Preserve the unfinished change.',
    );
    const now = new Date().toISOString();
    const put = runtime.store.db.prepare(
      `INSERT INTO v4_swarm_threads
        (thread_id, session_id, root_post_id, title, phase_id, color_token, status, active_agent_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'implementation', 'sage', ?, 'agent-engineer', ?, ?)`,
    );
    const source = runtime.store.db.prepare(
      'INSERT INTO v4_swarm_dispatch_sources (thread_id, source_post_id) VALUES (?, ?)',
    );
    for (const [id, state, path] of [
      ['orphan-fixture', 'running', 'src/claimed.txt'],
      ['approval-fixture', 'awaiting_human', 'docs/held.txt'],
    ] as const) {
      put.run(id, sessionId, root.id, id, state, now, now);
      source.run(id, root.id);
      runtime.master.swarm.acquireFileLease({
        sessionId,
        threadId: id,
        ownerAgentId: 'agent-engineer',
        patterns: [path],
      });
    }
    let noteEntered!: () => void;
    const entered = new Promise<void>(resolve => {
      noteEntered = resolve;
    });
    let releaseRequest!: () => void;
    const held = new Promise<void>(resolve => {
      releaseRequest = resolve;
    });
    t.mock.method(runtime.master.collab, 'postToChannel', async () => {
      noteEntered();
      await held;
      throw new Error('Finished the held fixture handler');
    });
    const activePost = http(`/api/v4/sessions/${sessionId}/collab/posts`, {
      channelId,
      content: 'Scoped request fixture',
    }).catch(() => undefined);
    await entered;
    const stopping = runtime.stop();
    const other = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    try {
      await assert.rejects(other.start(), {code: 'CONFLICT'});
      assert.equal(
        runtime.master.swarm.getThread('orphan-fixture')?.status,
        'running',
      );
      assert.equal(runtime.master.swarm.listLeases(sessionId, true).length, 2);
    } finally {
      releaseRequest();
      await other.stop();
      await stopping;
      await activePost;
    }

    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await runtime.start();
    const response = await http(`/api/v4/sessions/${sessionId}/swarm`);
    assert.equal(response.status, 200);
    const snapshot = (await response.json()) as SwarmSnapshot;
    const orphan = snapshot.threads.find(
      thread => thread.threadId === 'orphan-fixture',
    );
    assert.equal(orphan?.status, 'failed');
    assert.equal(orphan?.sourcePostId, root.id);
    assert.match(orphan?.summary ?? '', /运行中断/);
    assert.equal(
      snapshot.threads.find(thread => thread.threadId === 'approval-fixture')
        ?.status,
      'awaiting_human',
    );
    assert.deepEqual(
      runtime.master.swarm
        .listLeases(sessionId, true)
        .map(lease => lease.threadId),
      ['approval-fixture'],
    );
    assert.equal(
      readFileSync(join(residual, 'uncommitted.txt'), 'utf8'),
      'Preserve the unfinished change.',
    );
    runtime.store.db
      .prepare(
        `INSERT INTO v4_swarm_threads
          (thread_id, session_id, root_post_id, title, phase_id, color_token, status, active_agent_id, created_at, updated_at)
          VALUES ('retry-fixture', ?, ?, 'retry', 'implementation', 'sage', 'queued', 'agent-engineer', ?, ?)`,
      )
      .run(sessionId, root.id, now, now);
    const retry = runtime.master.swarm.acquireFileLease({
      sessionId,
      threadId: 'retry-fixture',
      ownerAgentId: 'agent-engineer',
      patterns: ['src/claimed.txt'],
    });
    assert.equal(retry.status, 'active');
  } finally {
    await runtime.stop();
    rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50});
  }
});

test('runtime ownership remains exclusive across processes and is released on process termination', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-process-owner-'));
  const module = pathToFileURL(
    resolve(import.meta.dirname, '../../src/main/daemon/runtime-ownership.ts'),
  ).href;
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {acquireRuntimeOwnership} from ${JSON.stringify(module)};
    const owner = acquireRuntimeOwnership(${JSON.stringify(dir)});
    process.stdout.write('owned\\n');
    setInterval(() => owner.isOpen, 1000);
  `,
    ],
    {stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true},
  );
  const exited = once(child, 'exit');
  const lines = createInterface({input: child.stdout});
  try {
    assert.equal(
      await Promise.race([
        once(lines, 'line').then(([line]) => line),
        exited.then(() => 'exited'),
      ]),
      'owned',
    );
    assert.throws(() => acquireRuntimeOwnership(dir), {code: 'CONFLICT'});
  } finally {
    lines.close();
    child.kill();
    await exited;
    try {
      acquireRuntimeOwnership(dir).close();
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  }
});

test('desktopDataDirectory always resolves harnessless-v2.2 and copies legacy v2.2 store safely once', () => {
  const profile = mkdtempSync(join(tmpdir(), 'harnessless-migrate-profile-'));
  try {
    const legacyDir = join(profile, 'legacyapp-v2.2');
    mkdirSync(join(legacyDir, 'bots', 'chief-supervisor'), {recursive: true});
    writeFileSync(join(legacyDir, 'legacyapp.sqlite'), 'sqlite-sentinel-bytes');
    writeFileSync(
      join(legacyDir, 'bots', 'chief-supervisor', 'bot.manifest.json'),
      JSON.stringify({id: 'chief-supervisor'}),
    );
    const resolved = desktopDataDirectory(profile);
    assert.equal(resolved, join(profile, 'harnessless-v2.2'));
    assert.equal(runtimeNamespace(resolved), 'harnessless');
    assert.equal(
      readFileSync(join(resolved, 'harnessless.sqlite'), 'utf8'),
      'sqlite-sentinel-bytes',
    );
    assert.equal(
      readFileSync(join(legacyDir, 'legacyapp.sqlite'), 'utf8'),
      'sqlite-sentinel-bytes',
    );
  } finally {
    rmSync(profile, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  }
});
