import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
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
import {MasterAgentEngine} from '../../src/main/bots/master-agent.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {SwarmSnapshot} from '../../src/shared/swarm-types.ts';
import type {
  CollabPostRecord,
  DecomposedTaskNode,
  ProjectVerificationConfig,
  ShipReviewBundle,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

test('selected repository configuration uses CAS and binds real hybrid verification to its revision', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forge-project-verification-'));
  const dataDir = join(root, 'app');
  const workspace = join(root, 'hybrid');
  const web = join(workspace, 'web');
  mkdirSync(web, {recursive: true});
  writeFileSync(
    join(workspace, 'go.mod'),
    'module example.test/hybrid\n\ngo 1.20\n',
  );
  writeFileSync(
    join(workspace, 'main.go'),
    'package hybrid\n\nfunc value() int { return 42 }\n',
  );
  writeFileSync(
    join(workspace, 'main_test.go'),
    'package hybrid\n\nimport "testing"\nfunc TestValue(t *testing.T) { if value() != 42 { t.Fatal("value must be 42") } }\n',
  );
  writeFileSync(
    join(workspace, '.gitignore'),
    'build-ran.txt\nnode_modules/\n',
  );
  writeFileSync(
    join(web, 'package.json'),
    '{"private":true,"scripts":{"build":"node build.mjs"}}',
  );
  writeFileSync(
    join(web, 'build.mjs'),
    'import {writeFileSync} from "node:fs"; writeFileSync("build-ran.txt", "built");\n',
  );
  const marker = join(web, 'build-ran.txt');
  const app = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    if (!app.runner.resolveExecutable('go')) {
      t.skip('This end-to-end fixture requires the Go toolchain');
      return;
    }
    await app.start();
    const raw = (path: string, method = 'GET', data?: object) =>
      fetch(app.httpServer.apiBaseUrl + path, {
        method,
        headers: {
          Authorization: `Bearer ${app.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: data && JSON.stringify(data),
      });
    const request = async <T>(
      path: string,
      method = 'GET',
      data?: object,
    ): Promise<T> => {
      const response = await raw(path, method, data);
      const result: unknown = await response.json();
      assert.ok(response.ok, JSON.stringify(result));
      return result as T;
    };
    const created = await request<V4SessionDetail>(
      '/api/v4/new-project',
      'POST',
      {
        requestId: randomUUID(),
        title: 'Fresh verification config',
      },
    );
    const emptyPath = `/api/v4/sessions/${created.session.id}/verification`;
    const empty = await request<ProjectVerificationConfig>(emptyPath);
    assert.equal(empty.command, 'git status --short');
    assert.equal(empty.revision, 0);
    assert.deepEqual(empty.suggestions, []);
    const emptySaved = await request<ProjectVerificationConfig>(
      emptyPath,
      'PATCH',
      {
        repositoryId: empty.repositoryId,
        command: 'node --version',
        expectedRevision: 0,
      },
    );
    assert.equal(emptySaved.revision, 1);

    const mounted = await request<V4SessionDetail>(
      '/api/v4/onboard-folder',
      'POST',
      {
        folderPath: workspace,
        title: 'Hybrid verification',
        executionMode: 'auto',
        language: 'en',
      },
    );
    const page = `/api/v4/sessions/${mounted.session.id}`;
    const verificationPath = `${page}/verification`;
    const initially =
      await request<ProjectVerificationConfig>(verificationPath);
    assert.equal(initially.command, 'go test ./...');
    const joined = 'go test ./... && npm --prefix web run build';
    assert.deepEqual(initially.suggestions[0], {
      command: joined,
      manifests: ['go.mod', 'web/package.json'],
    });
    const change = (command: string, revision: number) =>
      request<ProjectVerificationConfig>(verificationPath, 'PATCH', {
        repositoryId: initially.repositoryId,
        expectedRevision: revision,
        command,
      });
    const noOp = await change('go test ./...', 0);
    assert.equal(noOp.revision, 0);
    const wrongProject = await raw(verificationPath, 'PATCH', {
      repositoryId: empty.repositoryId,
      expectedRevision: 0,
      command: joined,
    });
    assert.equal(wrongProject.status, 409);
    const racing = await Promise.all(
      [joined, 'node --version'].map(command =>
        raw(verificationPath, 'PATCH', {
          repositoryId: initially.repositoryId,
          expectedRevision: 0,
          command,
        }),
      ),
    );
    assert.deepEqual(
      racing.map(response => response.status).sort(),
      [200, 409],
    );
    const active = await request<ProjectVerificationConfig>(verificationPath);
    assert.equal(active.revision, 1);
    const updated =
      active.command === joined
        ? active
        : await change(joined, active.revision);
    assert.equal(updated.command, joined);
    assert.equal(existsSync(marker), false);
    assert.equal(
      app.store.getRepository(initially.repositoryId)?.verifyCommand,
      joined,
    );

    const actual = await app.runner.runCommandString(
      joined,
      workspace,
      120_000,
    );
    assert.equal(actual.exitCode, 0, actual.stderr + actual.stdout);
    assert.match(actual.stdout, /ok\s+example\.test\/hybrid/);
    assert.equal(readFileSync(marker, 'utf8'), 'built');
    rmSync(marker);
    const goSource = join(workspace, 'main.go');
    const originalGo = readFileSync(goSource, 'utf8');
    writeFileSync(goSource, originalGo.replace('return 42', 'return 7'));
    const rejectedBackend = await app.runner.runCommandString(
      joined,
      workspace,
      120_000,
    );
    assert.notEqual(rejectedBackend.exitCode, 0);
    assert.equal(existsSync(marker), false);
    writeFileSync(goSource, originalGo);
    const buildScript = join(web, 'build.mjs');
    const originalBuild = readFileSync(buildScript, 'utf8');
    writeFileSync(buildScript, 'process.exitCode = 3;\n');
    const rejectedFrontend = await app.runner.runCommandString(
      joined,
      workspace,
      120_000,
    );
    assert.equal(rejectedFrontend.exitCode, 3);
    assert.match(rejectedFrontend.stdout, /ok\s+example\.test\/hybrid/);
    writeFileSync(buildScript, originalBuild);
    assert.equal(
      app.store.getRepository(empty.repositoryId)?.verifyCommand,
      'node --version',
    );

    const planId = randomUUID();
    const task: DecomposedTaskNode = {
      id: 'hybrid-source',
      planId,
      title: 'Record verification fixture',
      description: '',
      role: 'coder',
      assignedKernel: 'codex',
      dependsOn: [],
      fileScope: ['main.go'],
      acceptanceChecks: [],
      status: 'ready',
      waveIndex: 0,
      worktreeBranch: null,
      worktreePath: null,
      checkpointId: null,
      outputSummary: '',
      diffStats: {added: 0, removed: 0, filesChanged: 0},
    };
    app.store.v4.saveTaskPlan({
      id: planId,
      sessionId: mounted.session.id,
      specRevision: mounted.specIR.revision,
      status: 'approved',
      tasks: [task],
    });
    app.store.v4.updateSession(mounted.session.id, {activePlanId: planId});
    const executor = new MasterAgentEngine({
      store: app.store,
      worktrees: app.worktrees,
      runner: app.runner,
      worktreesRoot: app.worktreesRoot,
      dataDir,
      adapters: app.adapters,
      publish() {},
      async invokeTaskCli(input) {
        assert.ok(input.cwd);
        const file = join(input.cwd, 'main.go');
        writeFileSync(
          file,
          readFileSync(file, 'utf8') + '\n// verified hybrid candidate\n',
        );
        return {
          ok: true,
          cliId: input.cliId,
          model: 'fixture',
          text: 'written',
          stderr: '',
          durationMs: 1,
          exitCode: 0,
          timedOut: false,
        };
      },
    });
    const execution = await executor.executeTaskPlan(mounted.session.id);
    assert.equal(
      execution.plan.status,
      'completed',
      execution.plan.tasks[0]?.error ?? '',
    );
    assert.equal(
      execution.plan.verifiedCandidate?.verifyCommandRevision,
      updated.revision,
    );
    assert.equal(execution.plan.verifiedCandidate?.verifyCommand, joined);
    const ship = (
      await request<{review: ShipReviewBundle}>(`${page}/ship`, 'POST', {})
    ).review;
    const verdictPath = `${page}/ship/${ship.id}/verdict`;
    await request(verdictPath, 'POST', {verdict: 'passed'});
    const alternate = await change('node --version', updated.revision);
    const reverted = await change(joined, alternate.revision);
    assert.equal(reverted.revision, updated.revision + 2);
    for (const [path, body] of [
      [`${page}/ship`, {}],
      [verdictPath, {verdict: 'passed'}],
      [`${page}/deliver`, {}],
    ] as const) {
      assert.equal((await raw(path, 'POST', body)).status, 409);
    }

    let workerInvocations = 0;
    app.master.gateway.invokeAgentModel = async () => {
      workerInvocations++;
      return {
        mode: 'live-api',
        modelLabel: 'fixture',
        providerName: 'fixture',
        text: JSON.stringify([
          {
            path: 'main.go',
            replacements: [{before: 'return 42', after: 'return 7'}],
          },
        ]),
      };
    };
    const scopeRoute = `${page}/collab/posts`;
    const failedPost = await request<{post: CollabPostRecord}>(
      scopeRoute,
      'POST',
      {
        content: '/delegate-edit main.go -- Propose a correction',
        language: 'en',
      },
    );
    const swarm = () => request<SwarmSnapshot>(`${page}/swarm`);
    const failed = (await swarm()).threads.find(
      thread => thread.sourcePostId === failedPost.post.id,
    );
    assert.equal(failed?.status, 'failed');
    assert.match(failed.summary, /Verification failed.*go test/);
    const receipt = app.store.v4.getScopedEditReceipt(failed.threadId);
    assert.equal(receipt?.verifyCommandRevision, reverted.revision);
    const alternateAgain = await change('node --version', reverted.revision);
    await change(joined, alternateAgain.revision);
    const replay = await request<{post: CollabPostRecord}>(scopeRoute, 'POST', {
      content: `/delegate-edit --resume-failed ${failed.threadId} main.go -- Make it pass`,
      language: 'en',
    });
    const replayThread = (await swarm()).threads.find(
      thread => thread.sourcePostId === replay.post.id,
    );
    assert.equal(replayThread?.status, 'failed');
    assert.match(replayThread.summary, /verification command/);
    assert.equal(workerInvocations, 1);
  } finally {
    await app.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
