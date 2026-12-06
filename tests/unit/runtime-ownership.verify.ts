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
    runtime.master.sessionRunner.journalStore.upsertTurn({
      sessionId,
      channelId,
      turnId: 'orphan-turn',
      sourcePostId: root.id,
      attemptId: 1,
      state: 'running',
      modelLabel: 'pi',
      provider: 'pi',
      startedAt: now,
      updatedAt: now,
      completedAt: null,
      elapsedMs: 0,
      errorReason: null,
      errorKind: null,
      activeToolCount: 0,
      activeToolName: null,
      waitingRunId: null,
      waitingChildrenCount: 0,
      stepCount: 0,
      errorCount: 0,
    });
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
        runtime.master.sessionRunner.journalStore.getTurn('orphan-turn')?.state,
        'running',
      );
    } finally {
      releaseRequest();
      await other.stop();
      await stopping;
      await activePost;
    }

    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await runtime.start();
    const recovered =
      runtime.master.sessionRunner.journalStore.getTurn('orphan-turn');
    assert.equal(recovered?.state, 'interrupted');
    assert.match(recovered?.errorReason ?? '', /restarted/i);
    assert.equal(
      readFileSync(join(residual, 'uncommitted.txt'), 'utf8'),
      'Preserve the unfinished change.',
    );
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
