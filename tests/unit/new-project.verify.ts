import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {V4SessionDetail} from '../../src/shared/v4-types.ts';

test('首页新建工程使用独立 Git，重复发送与重启沿用同一工程', async () => {
  const outer = mkdtempSync(join(tmpdir(), 'forge-new-project-'));
  const dataDir = join(outer, 'application-data');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  git(outer, 'init', '-q', '-b', 'main');
  writeFileSync(
    join(outer, 'launch-directory.txt'),
    '应用启动位置的原有文件\n',
  );
  git(outer, 'add', 'launch-directory.txt');
  git(
    outer,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-qm',
    'user file',
  );
  const original = git(outer, 'rev-parse', 'HEAD');
  let app = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  const key = randomUUID();
  const start = async (requestId: string, title = '整理工程照片 / 第一版') => {
    const response = await fetch(
      app.httpServer.apiBaseUrl + '/api/v4/new-project',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${app.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          requestId,
          title,
          mode: 'team',
          language: 'zh-CN',
        }),
      },
    );
    return response;
  };
  try {
    await app.start();
    const replies = await Promise.all([start(key), start(key)]);
    const detail: V4SessionDetail[] = [];
    for (const res of replies) {
      assert.equal(res.status, 201);
      detail.push((await res.json()) as V4SessionDetail);
    }
    assert.equal(detail[0]!.session.id, detail[1]!.session.id);
    const ws = detail[0]!.session.workspacePath;
    assert.equal(dirname(ws), realpathSync(join(dataDir, 'projects')));
    assert.equal(
      realpathSync(git(ws, 'rev-parse', '--show-toplevel')),
      realpathSync(ws),
    );
    assert.equal(
      realpathSync(
        git(ws, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
      ),
      realpathSync(join(ws, '.git')),
    );
    assert.equal(existsSync(join(ws, 'launch-directory.txt')), false);
    assert.equal(git(ws, 'status', '--porcelain'), '');
    assert.equal(app.store.listRepositories().length, 1);
    assert.equal(
      app.store.listRepositories()[0]!.name,
      detail[0]!.session.title,
    );
    assert.equal((await start('../invalid')).status, 400);
    await app.stop();
    app = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await app.start();
    const resumed = (await (await start(key)).json()) as V4SessionDetail;
    assert.equal(resumed.session.id, detail[0]!.session.id);
    assert.equal(resumed.session.workspacePath, ws);
    const other = (await (await start(randomUUID())).json()) as V4SessionDetail;
    assert.notEqual(other.session.workspacePath, ws);
    assert.equal(app.store.listRepositories().length, 2);
    assert.equal(git(outer, 'rev-parse', 'HEAD'), original);
    assert.equal(
      readFileSync(join(outer, 'launch-directory.txt'), 'utf8'),
      '应用启动位置的原有文件\n',
    );
  } finally {
    await app.stop();
    rmSync(outer, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
});
