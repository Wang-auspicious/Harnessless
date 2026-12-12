import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {applyWorkspaceCommentRequest} from '../../src/main/daemon/workspace-comment-route.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';

test('workspace comments reopen once per ID and reject comments on changed text', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'workspace-comment-'));
  const root = join(temp, 'workspace');
  const path = join(root, 'notes.md');
  const dbPath = join(temp, 'test.sqlite');
  mkdirSync(root);
  writeFileSync(path, 'Heading\r\nTwo lines\r\nLast line\r\n');
  let store: ForgeStore | undefined;
  try {
    store = new ForgeStore(dbPath);
    for (const id of ['first', 'second']) {
      store.v4.createSession({
        id,
        title: id,
        mode: 'solo',
        executionMode: 'local',
        hubId: '',
        repoId: '',
        workspacePath: root,
      });
    }
    const id = '14bbd9ec-2f7d-4e17-8446-3b33a0b53424';
    const endpoint = new URL('http://localhost/comments?id=' + id);
    const input = {
      id,
      startLine: 2,
      endLine: 3,
      quote: 'Two lines\nLast line',
      body: 'Explain the boundary',
    };
    const request = (
      current: ForgeStore,
      method: 'GET' | 'POST' | 'DELETE',
      sessionId = 'first',
      target = 'notes.md',
    ) =>
      applyWorkspaceCommentRequest({
        db: current.db,
        scope: {root},
        sessionId,
        target,
        method,
        url: endpoint,
        readBody: async () => input,
      });
    await request(store, 'POST');
    await request(store, 'POST');
    store.close();
    store = new ForgeStore(dbPath);
    const result = await request(store, 'GET');
    assert.ok(Array.isArray(result));
    assert.deepEqual(
      result.map(({updatedAt: _updatedAt, ...row}) => row),
      [
        {
          path: 'notes.md',
          id,
          startLine: 2,
          endLine: 3,
          quote: 'Two lines\nLast line',
          body: 'Explain the boundary',
        },
      ],
    );
    assert.deepEqual(await request(store, 'GET', 'second'), []);
    writeFileSync(path, 'Heading\nRewritten\nLast line\n');
    await assert.rejects(request(store, 'POST'), {code: 'CONFLICT'});
    await assert.rejects(request(store, 'GET', 'first', '../test.sqlite'), {
      code: 'NOT_FOUND',
    });
    unlinkSync(path);
    await request(store, 'DELETE', 'second');
    assert.equal(
      store.db
        .prepare('SELECT COUNT(*) AS total FROM v4_workspace_comments')
        .get()?.total,
      1,
    );
    await request(store, 'DELETE');
    writeFileSync(path, 'Restored');
    assert.deepEqual(await request(store, 'GET'), []);
  } finally {
    store?.close();
    rmSync(temp, {recursive: true, force: true});
  }
});
