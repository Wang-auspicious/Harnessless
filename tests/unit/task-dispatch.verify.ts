import assert from 'node:assert/strict';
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
import type {V4SessionDetail} from '../../src/shared/v4-types.ts';
import type {
  EngineeringTaskDispatchRun,
  EngineeringTaskProject,
  EngineeringTaskRecord,
} from '../../src/shared/workspace-suite-types.ts';

test('Task cards durably dispatch through a registered project and open the verified Git artifact', async t => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-task-dispatch-'));
  const dataDir = join(root, 'data');
  const repo = join(root, 'verified-task-repo');
  mkdirSync(repo);
  const original = 'export const result = 0;\n';
  writeFileSync(join(repo, 'result.mjs'), original);
  writeFileSync(
    join(repo, 'check.mjs'),
    'import assert from "node:assert/strict";\nimport {result} from "../../verify/result.mjs";\nassert.equal(result, 42);\n',
  );
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({scripts: {test: 'node check.mjs'}}),
  );
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});

  let releaseModel: () => void = () => {};
  let notifyEntered: () => void = () => {};
  const held = new Promise<void>(resolve => {
    releaseModel = resolve;
  });
  const entered = new Promise<void>(resolve => {
    notifyEntered = resolve;
  });
  let calls = 0;
  let originalRequest: Promise<EngineeringTaskRecord> | null = null;

  async function api<T>(path: string, body?: object, status = 200): Promise<T> {
    const response = await fetch(`${runtime.httpServer.apiBaseUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
        'Content-Type': 'application/json',
      },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data as T;
  }
  const tasksUrl = '/api/v4/tasks';
  const getTasks = () =>
    api<{tasks: EngineeringTaskRecord[]; projects: EngineeringTaskProject[]}>(
      tasksUrl,
    );
  const getTask = async (id: string) =>
    (await getTasks()).tasks.find(task => task.id === id);
  const run = async (id: string, body: object) =>
    (
      await api<{task: EngineeringTaskRecord}>(
        `${tasksUrl}/${id}/dispatch`,
        body,
      )
    ).task;

  try {
    await runtime.start();
    const project = await api<V4SessionDetail>(
      '/api/v4/onboard-folder',
      {folderPath: repo, title: 'Task workshop', language: 'en'},
      201,
    );
    const {task} = await api<{task: EngineeringTaskRecord}>(
      tasksUrl,
      {title: 'Set result to 42', repoLabel: 'Untrusted display label'},
      201,
    );
    const historical = runtime.store.suite.createTask({title: 'Old run'});
    runtime.store.db
      .prepare(
        "UPDATE v4_engineering_tasks SET dispatch_status = 'completed', dispatch_output = 'Synthetic success' WHERE id = ?",
      )
      .run(historical.id);
    assert.equal(
      (await getTask(historical.id))?.dispatchStatus,
      'historical_unverified',
    );
    assert.equal((await getTask(historical.id))?.dispatchOutput, '');
    assert.deepEqual((await getTasks()).projects, [
      {
        sessionId: project.session.id,
        repoId: project.session.repoId,
        title: 'Task workshop',
        path: repo,
      },
    ]);
    assert.equal(task.sessionId, project.session.id);
    assert.deepEqual(task.authorizedPaths, []);
    const dispatchInput = {
      expectedRunId: null,
      sessionId: project.session.id,
      repoId: project.session.repoId,
      fileScope: ['result.mjs'],
      language: 'en',
    };
    await api(
      `${tasksUrl}/${task.id}/dispatch`,
      {...dispatchInput, sessionId: undefined},
      400,
    );
    await api(
      `${tasksUrl}/${task.id}/dispatch`,
      {...dispatchInput, repoId: 'mismatched'},
      400,
    );

    t.mock.method(
      runtime.master.gateway,
      'invokeAgentModel',
      async (input: {toolFree?: boolean; userPrompt: string}) => {
        calls++;
        assert.equal(input.toolFree, true);
        assert.match(input.userPrompt, /Set result to 42/);
        if (calls === 1) {
          notifyEntered();
          await held;
        }
        return {
          mode: 'live-api',
          modelLabel: 'Fixture transport',
          providerName: 'Fixture',
          text: JSON.stringify([
            {
              path: 'result.mjs',
              content: `export const result = ${calls === 1 ? 43 : 42};\n`,
            },
          ]),
        };
      },
    );
    originalRequest = run(task.id, dispatchInput);
    await Promise.race([
      entered,
      originalRequest.then(() => {
        throw new Error('Expected dispatch to reach the model');
      }),
    ]);
    const duplicate = await run(task.id, dispatchInput);
    assert.equal(duplicate.dispatchStatus, 'running');
    assert.equal(calls, 1);
    releaseModel();
    const failed = await originalRequest;
    assert.equal(failed.dispatchRun?.id, duplicate.dispatchRun?.id);
    assert.equal(failed.dispatchStatus, 'failed');
    assert.equal(failed.status, 'open');
    assert.match(failed.dispatchOutput, /Verification failed/);
    assert.equal(failed.dispatchRun?.artifact, null);
    assert.equal(runtime.store.suite.listMemories({q: task.title}).length, 0);
    assert.equal(
      (await run(task.id, dispatchInput)).dispatchRun?.id,
      failed.dispatchRun?.id,
    );
    assert.equal(calls, 1);

    const verified = await run(task.id, {
      ...dispatchInput,
      expectedRunId: failed.dispatchRun?.id,
    });
    assert.equal(verified.dispatchStatus, 'verified');
    assert.equal(verified.status, 'in_review');
    assert.equal(verified.sessionId, project.session.id);
    assert.equal(verified.dispatchRun?.repoId, project.session.repoId);
    const artifact = verified.dispatchRun?.artifact;
    assert.ok(artifact);
    assert.match(artifact.commitSha, /^[a-f0-9]{40,64}$/);
    assert.match(artifact.branch, /^harnessless\//);
    assert.deepEqual(artifact.changedFiles, ['result.mjs']);
    assert.equal(artifact.verification.exitCode, 0);
    assert.equal(artifact.verification.command, 'npm test');
    assert.equal(readFileSync(join(repo, 'result.mjs'), 'utf8'), original);
    assert.equal(runtime.store.suite.listMemories({q: task.title}).length, 1);

    const interrupted = runtime.store.suite.createTask({
      title: 'Interrupted run',
    });
    assert.ok(verified.dispatchRun);
    assert.equal(
      runtime.store.suite.claimTaskDispatch(interrupted.id, null, {
        ...verified.dispatchRun,
        id: 'interrupted-fixture',
        artifact: null,
        modelLabel: null,
        startedAt: null,
        finishedAt: null,
      }),
      true,
    );
    assert.equal((await getTask(interrupted.id))?.dispatchStatus, 'queued');
    await runtime.stop();
    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await runtime.start();
    const reopened = await getTask(task.id);
    assert.equal(reopened?.dispatchStatus, 'verified');
    assert.deepEqual(reopened.dispatchRun, verified.dispatchRun);
    const detail = await api<{run: EngineeringTaskDispatchRun; patch: string}>(
      `${tasksUrl}/${task.id}/artifact`,
    );
    assert.deepEqual(detail.run.artifact, artifact);
    assert.match(detail.patch, /^\+export const result = 42;$/m);
    assert.equal((await getTask(interrupted.id))?.dispatchStatus, 'failed');
    assert.equal(
      runtime.store.suite.listMemories({q: interrupted.title}).length,
      0,
    );
  } finally {
    releaseModel();
    await originalRequest?.catch(() => {});
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
