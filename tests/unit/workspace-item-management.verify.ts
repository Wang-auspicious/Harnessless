import assert from 'node:assert/strict';
import {
  existsSync,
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

test('workspace removal stays scoped across reopen and preserves source files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-project-management-'));
  const dataDir = join(root, 'state');
  const project = join(root, 'project');
  const neighbor = join(root, 'other', 'project');
  for (const path of [project, neighbor]) mkdirSync(path, {recursive: true});
  const file = join(project, 'notes.txt');
  writeFileSync(file, 'Keep the source files');
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    const register = (name: string, path: string) => {
      const hub = runtime.store.createHub({
        name,
        rootPath: path,
        description: '',
        permissionTier: 'supervised',
      });
      return runtime.store.registerRepository({
        hubId: hub.id,
        name,
        localPath: path,
        tier: 'service',
        verifyCommand: '',
        contractSummary: '',
        boundedContext: name,
      });
    };
    const main = register('Project', project);
    const alias = register('Alias', project);
    const other = register('Other project', neighbor);
    for (const [id, repo] of [
      ['original', main],
      ['retained', main],
      ['alias-chat', alias],
      ['neighbor-chat', other],
    ] as const) {
      runtime.store.v4.createSession({
        id,
        title: id,
        repoId: repo.id,
        hubId: repo.hubId,
        workspacePath: repo.localPath,
        mode: 'solo',
        executionMode: 'local',
      });
    }

    runtime.master.removeConversation('original');
    runtime.master.updateSessionMeta('retained', {
      title: 'Renamed conversation',
    });
    runtime.master.manageProject(main.id, 'Renamed project');
    assert.deepEqual(
      runtime.store.v4
        .listSessions('workspace')
        .map(item => [item.id, item.title, item.projectName])
        .sort(([left], [right]) => left!.localeCompare(right!)),
      [
        ['alias-chat', 'alias-chat', 'Renamed project'],
        ['neighbor-chat', 'neighbor-chat', 'Other project'],
        ['retained', 'Renamed conversation', 'Renamed project'],
      ],
    );

    const created = runtime.master.createProjectConversation(main.id, 'zh-CN');
    assert.equal(created.session.workspacePath, project);
    assert.equal(created.session.repoId, main.id);
    assert.equal(created.session.title, '新对话');
    assert.equal(existsSync(join(project, '.git')), false);
    const renamed = runtime.master.updateSessionMeta(created.session.id, {
      title: 'Renamed project',
    });
    assert.equal(renamed.titleCustomized, true);
    assert.equal(
      runtime.master.listSessions().some(s => s.id === created.session.id),
      true,
    );
    assert.equal(
      runtime.store.v4
        .listWorkspaceSessions()
        .some(s => s.id === created.session.id),
      false,
    );

    assert.deepEqual(
      runtime.master.manageProject(main.id).sort(),
      ['alias-chat', 'retained', created.session.id].sort(),
    );
    await runtime.stop();
    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    assert.deepEqual(
      runtime.master.listSessions().map(item => item.id),
      ['neighbor-chat'],
    );
    assert.equal(readFileSync(file, 'utf8'), 'Keep the source files');
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
