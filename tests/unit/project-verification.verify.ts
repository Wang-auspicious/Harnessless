import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {
  UnifiedThreadListing,
  CollabPostRecord,
  ProjectVerificationConfig,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

test('Archived run discovery isolates projects and rejects linked files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hl-history-'));
  const dataDir = join(root, 'state');
  const app = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await app.start();
    const openProject = async (title: string) => {
      const folderPath = join(root, title);
      for (const change of ['first', 'second'])
        mkdirSync(join(folderPath, 'docs', 'changes', change), {
          recursive: true,
        });
      return (await app.master.onboardFolder({folderPath, title})).session;
    };
    const east = await openProject('east');
    const west = await openProject('west');
    const archive = join(dataDir, 'acceptance-history');
    mkdirSync(archive, {recursive: true});
    const file = (change: string) =>
      join(
        archive,
        createHash('sha256')
          .update(JSON.stringify([east.id, east.workspacePath, change]))
          .digest('hex') + '.json',
      );
    const runs = [
      {
        title: 'Inspection',
        startedAt: '2026-01-01T08:00:00Z',
        source: 'QA',
        text: 'Private notes',
      },
    ];
    writeFileSync(file('first'), JSON.stringify(runs));
    const unrelated = join(root, 'outside.json');
    writeFileSync(unrelated, JSON.stringify(runs));
    linkSync(unrelated, file('second'));
    const history = (sessionId: string, query: string) =>
      fetch(
        app.httpServer.apiBaseUrl +
          '/api/v4/sessions/' +
          sessionId +
          '/acceptance-digest/history?' +
          query,
        {
          headers: {Authorization: 'Bearer ' + app.httpServer.sessionToken},
        },
      );
    assert.deepEqual(await (await history(east.id, 'index=1')).json(), {
      changes: ['first'],
    });
    assert.deepEqual(await (await history(west.id, 'index=1')).json(), {
      changes: [],
    });
    assert.deepEqual(await (await history(east.id, 'changeId=first')).json(), {
      runs,
    });
    assert.equal((await history(east.id, 'changeId=second')).status, 404);
    assert.equal((await history(west.id, 'changeId=first')).status, 404);
  } finally {
    await app.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('malformed command chains fail before any step runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'verify-chain-'));
  const runner = new SandboxProcessRunner();
  const first = "node -e \"require('node:fs').writeFileSync('ran', 'yes')\"";
  try {
    for (const invalid of [
      'node "incomplete',
      'MODE=test node --version',
      '&& node --version',
      '',
    ]) {
      await assert.rejects(
        runner.runCommandString(first + ' && ' + invalid, root),
        {code: 'VALIDATION_ERROR'},
      );
      assert.equal(existsSync(join(root, 'ran')), false);
    }
    const result = await runner.runCommandString(
      first +
        ' && node -e "console.log(JSON.stringify(process.argv.slice(1)))" "a&&b" "" "MODE=test"',
      root,
    );
    assert.equal(result.exitCode, 0);
    assert.deepEqual(JSON.parse(result.stdout), ['a&&b', '', 'MODE=test']);
    assert.equal(readFileSync(join(root, 'ran'), 'utf8'), 'yes');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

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

    const alternate = await change('node --version', updated.revision);
    const reverted = await change(joined, alternate.revision);
    assert.equal(reverted.revision, updated.revision + 2);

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
    const listingResult = () =>
      request<UnifiedThreadListing>(
        `/api/v4/threads?sessionId=${encodeURIComponent(mounted.session.id)}`,
      );
    const failed = (await listingResult()).threads.find(
      thread => thread.sourcePostId === failedPost.post.id,
    );
    assert.equal(failed?.status, 'failed');
    assert.match(failed.lastSummary, /Verification failed.*go test/);
    const receipt = app.store.v4.getScopedEditReceipt(failed.threadId);
    assert.equal(receipt?.verifyCommandRevision, reverted.revision);
    const alternateAgain = await change('node --version', reverted.revision);
    await change(joined, alternateAgain.revision);
    const replay = await request<{post: CollabPostRecord}>(scopeRoute, 'POST', {
      content: `/delegate-edit --resume-failed ${failed.threadId} main.go -- Make it pass`,
      language: 'en',
    });
    const replayThread = (await listingResult()).threads.find(
      thread => thread.sourcePostId === replay.post.id,
    );
    assert.equal(replayThread?.status, 'failed');
    assert.match(replayThread.lastSummary, /verification command/);
    assert.equal(workerInvocations, 1);
  } finally {
    await app.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
