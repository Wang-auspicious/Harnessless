import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {
  MasterSession,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

test('legacy migration classifies temporary paths and groups directory aliases without losing thread history', () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-session-upgrade-'));
  const db = join(root, 'sessions.sqlite');
  let store = new ForgeStore(db);
  try {
    const project = join(root, 'project');
    mkdirSync(project);
    const alias = join(root, 'alias');
    symlinkSync(project, alias, 'junction');
    for (const [id, path] of Object.entries({
      first: project,
      second: alias,
      temp: join(root, 'demo-workspaces', 'archived'),
      external: join(root, 'user', 'sdlc-v4-demo-legacy'),
    })) {
      store.v4.createSession({
        id,
        title: id,
        workspacePath: path,
        repoId: '',
        hubId: '',
        mode: 'solo',
        executionMode: 'local',
      });
    }
    store.db.exec('ALTER TABLE v4_master_sessions DROP COLUMN session_kind');
    store.close();
    store = new ForgeStore(db);
    assert.deepEqual(
      store.v4
        .listSessions('demo')
        .map(item => item.id)
        .sort(),
      ['external', 'temp'],
    );
    assert.equal(store.v4.listWorkspaceSessions().length, 1);
    assert.ok(store.v4.getSession('first'));
    assert.ok(store.v4.getSession('second'));
    assert.throws(() =>
      store.db.exec("UPDATE v4_master_sessions SET session_kind = 'other'"),
    );
  } finally {
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('concurrent explicit demo requests share a workspace and pruning preserves real, benchmark and external folders', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-session-http-'));
  const dataDir = join(root, 'app');
  const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  const originalOffline = process.env.HARNESSLESS_OFFLINE_DETERMINISTIC;
  process.env.HARNESSLESS_OFFLINE_DETERMINISTIC = '1';
  try {
    await runtime.start();
    const api = async <T>(path: string, method = 'GET'): Promise<T> => {
      const response = await fetch(
        runtime.httpServer.apiBaseUrl + '/api/v4/' + path,
        {
          method,
          headers: {Authorization: 'Bearer ' + runtime.httpServer.sessionToken},
        },
      );
      const body = await response.json();
      assert.ok(response.ok, JSON.stringify(body));
      return body as T;
    };
    assert.deepEqual(
      (await api<{sessions: MasterSession[]}>('sessions')).sessions,
      [],
    );
    const [first, second] = await Promise.all([
      api<V4SessionDetail>('demo-run', 'POST'),
      api<V4SessionDetail>('demo-run', 'POST'),
    ]);
    assert.equal(first.session.id, second.session.id);
    assert.equal(first.session.sessionKind, 'demo');
    assert.deepEqual(
      (await api<{sessions: MasterSession[]}>('bootstrap')).sessions,
      [],
    );
    assert.equal(runtime.store.v4.listSessions('demo').length, 1);

    const preserved = join(root, 'my-project');
    mkdirSync(preserved);
    writeFileSync(join(preserved, 'user-file'), 'saved');
    const link = join(dataDir, 'demo-workspaces', 'sdlc-v4-demo-123abc');
    symlinkSync(preserved, link, 'junction');
    const external = join(root, 'sdlc-v4-demo-fedcba');
    mkdirSync(external);
    for (const [id, path, kind] of [
      ['user', preserved, 'workspace'],
      ['benchmark', join(root, 'benchmark'), 'benchmark'],
      ['outside', external, 'demo'],
      ['link', link, 'demo'],
    ] as const) {
      runtime.store.v4.createSession({
        id,
        workspacePath: path,
        sessionKind: kind,
        mode: 'solo',
        executionMode: 'local',
        title: id,
        repoId: '',
        hubId: '',
      });
    }
    assert.deepEqual(
      (await api<{sessions: MasterSession[]}>('sessions')).sessions.map(
        s => s.id,
      ),
      ['user'],
    );
    assert.deepEqual(await api('sessions/prune-demos', 'POST'), {
      removedSessions: 3,
      removedFolders: 1,
    });
    assert.equal(existsSync(first.session.workspacePath), false);
    assert.equal(readFileSync(join(preserved, 'user-file'), 'utf8'), 'saved');
    assert.ok(existsSync(external));
    assert.ok(runtime.store.v4.getSession('benchmark'));
    assert.ok(runtime.store.v4.getSession('user'));
    assert.deepEqual(await api('sessions/prune-demos', 'POST'), {
      removedSessions: 0,
      removedFolders: 0,
    });
  } finally {
    await runtime.stop();
    if (originalOffline === undefined)
      delete process.env.HARNESSLESS_OFFLINE_DETERMINISTIC;
    else process.env.HARNESSLESS_OFFLINE_DETERMINISTIC = originalOffline;
    rmSync(root, {recursive: true, force: true});
  }
});
