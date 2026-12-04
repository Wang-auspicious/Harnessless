import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {
  EngineeringTaskRecord,
  MeetingRecord,
} from '../../src/shared/workspace-suite-types.ts';
import type {V4SessionDetail} from '../../src/shared/v4-types.ts';

test('manual, inbox, meeting and chief tasks bind the originating project without granting writes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-context-'));
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  const repo = join(root, 'ledger');
  mkdirSync(repo);
  writeFileSync(join(repo, 'balance.ts'), 'export const balance = 0;');
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({scripts: {test: 'node --test'}}),
  );
  try {
    await runtime.start();
    const api = async <T>(
      path: string,
      body: object,
      method = 'POST',
      expected?: number,
    ): Promise<T> => {
      const response = await fetch(
        runtime.httpServer.apiBaseUrl + '/api/v4/' + path,
        {
          method,
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
          },
          body: JSON.stringify(body),
        },
      );
      const result = await response.json();
      assert.ok(
        expected ? response.status === expected : response.ok,
        JSON.stringify(result),
      );
      return result as T;
    };
    const {session} = await api<V4SessionDetail>('onboard-folder', {
      folderPath: repo,
      title: 'Ledger',
    });
    const manual = (
      await api<{task: EngineeringTaskRecord}>('tasks', {
        title: '核对 balance.ts',
      })
    ).task;
    const second = join(root, 'second');
    mkdirSync(second);
    await api('onboard-folder', {folderPath: second, title: 'Second'});
    const unique = (
      await api<{task: EngineeringTaskRecord}>('tasks', {
        title: '定位 balance.ts',
      })
    ).task;
    assert.equal(unique.sessionId, session.id);
    assert.deepEqual(unique.authorizedPaths, []);
    writeFileSync(join(second, 'balance.ts'), 'export const balance = 1;');
    const ambiguous = (
      await api<{task: EngineeringTaskRecord}>('tasks', {
        title: '核对 balance.ts',
      })
    ).task;
    assert.equal(ambiguous.sessionId, null);
    const inbox = runtime.store.suite.createInboxItem({
      sessionId: session.id,
      title: '检查 balance.ts',
      body: '',
      category: 'reviews',
    });
    const fromInbox = (
      await api<{task: EngineeringTaskRecord}>(
        `inbox/${inbox.id}/escalate-task`,
        {},
      )
    ).task;
    const {meeting} = await api<{meeting: MeetingRecord}>('meetings', {
      sessionId: session.id,
      title: '账目复核',
      agenda: [{id: 'a', title: '测试 balance.ts', done: false}],
    });
    const fromMeeting = (
      await api<{tasks: EngineeringTaskRecord[]}>(
        `meetings/${meeting.id}/distill`,
        {},
      )
    ).tasks[0]!;
    for (const task of [manual, fromInbox, fromMeeting]) {
      assert.equal(task.sessionId, session.id);
      assert.equal(task.repoPath, repo);
      assert.equal(task.verifyCommand, 'npm test');
      assert.deepEqual(task.proposedPaths, ['balance.ts']);
      assert.deepEqual(task.authorizedPaths, []);
    }
    assert.equal(manual.assigneeName, 'Unassigned');
    assert.equal(fromInbox.assigneeVendor, 'unassigned');
    assert.equal(fromMeeting.assigneeVendor, 'unassigned');
    const detail = await runtime.master.decomposeSessionTasks(session.id);
    const chief = runtime.store.suite
      .listTasks()
      .filter(task => task.linkedEntityType === 'plan');
    assert.equal(chief.length, detail.plan.tasks.length);
    assert.ok(chief.length > 0);
    for (const task of chief) {
      assert.equal(task.repoPath, repo);
      assert.equal(task.sessionId, session.id);
      assert.deepEqual(task.authorizedPaths, []);
    }
    await runtime.master.decomposeSessionTasks(session.id);
    assert.equal(
      runtime.store.suite
        .listTasks()
        .filter(task => task.linkedEntityType === 'plan').length,
      chief.length,
    );
    await api(
      `tasks/${manual.id}/context`,
      {sessionId: session.id, authorizedPaths: ['../outside.ts']},
      'PATCH',
      400,
    );
    const {task: saved} = await api<{task: EngineeringTaskRecord}>(
      `tasks/${manual.id}/context`,
      {sessionId: session.id, authorizedPaths: ['balance.ts']},
      'PATCH',
    );
    assert.deepEqual(saved.authorizedPaths, ['balance.ts']);
    assert.deepEqual(runtime.store.suite.getTask(manual.id)?.authorizedPaths, [
      'balance.ts',
    ]);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
