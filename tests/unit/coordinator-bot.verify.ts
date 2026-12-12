import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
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
import {setTimeout} from 'node:timers/promises';
import type {ModelInvocationResult} from '../../src/main/providers/model-gateway.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {scopedEditResumePrefix} from '../../src/shared/bot-chat.ts';
import type {
  UnifiedThreadListing,
  CollabPostRecord,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

test('Bot inbox, live role routing, and verified scoped edits use the normal chat path', async t => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-bot-'));
  const dataDir = join(root, 'data');
  const repo = join(root, 'project');
  mkdirSync(repo);
  const initial = 'export const result = 0;\n';
  const replacement = 'export const result = 42;\n';
  writeFileSync(join(repo, 'result.mjs'), initial);
  writeFileSync(
    join(repo, 'result.test.mjs'),
    [
      'import assert from "node:assert/strict";',
      'import {readFileSync, writeFileSync} from "node:fs";',
      'import {result} from "./result.mjs";',
      'assert.equal(result, 42);',
      'const source = readFileSync("result.mjs", "utf8");',
      'if (source.includes("fixture-rewrite")) {',
      '  writeFileSync("result.mjs", source + "// temporary edit");',
      '  writeFileSync("result.mjs", source);',
      '}',
    ].join('\n'),
  );
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({scripts: {test: 'node result.test.mjs'}}),
  );
  const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    async function request<T>(path: string, body?: object): Promise<T> {
      const response = await fetch(`${runtime.httpServer.apiBaseUrl}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
      });
      const json = await response.json();
      assert.ok(response.ok, JSON.stringify(json));
      return json as T;
    }
    const inbox = await request<V4SessionDetail>('/api/v4/bot/inbox', {
      language: 'en',
    });
    const inboxRoute = `/api/v4/sessions/${inbox.session.id}`;
    type ChatOutcome = {
      readonly post: CollabPostRecord;
      readonly detail: V4SessionDetail;
      readonly spawnedCount: number;
    };
    const queried = await request<ChatOutcome>(`${inboxRoute}/collab/posts`, {
      content: '/projects',
      language: 'en',
    });
    assert.match(
      queried.detail.posts?.at(-1)?.content ?? '',
      /0 projects in progress/,
    );
    assert.equal(inbox.session.workspacePath, '');
    assert.deepEqual(runtime.store.listRepositories(), []);
    const noProject = await request<ChatOutcome>(`${inboxRoute}/collab/posts`, {
      content: '/delegate outline constraints',
      language: 'en',
    });
    assert.equal(noProject.spawnedCount, 0);
    assert.match(
      noProject.detail.posts?.at(-1)?.content ?? '',
      /Select an engineering project/,
    );

    const project = await request<V4SessionDetail>('/api/v4/onboard-folder', {
      folderPath: repo,
      language: 'en',
      title: 'Math Service',
    });
    const route = `/api/v4/sessions/${project.session.id}`;
    runtime.store.db
      .prepare(
        `INSERT INTO v4_command_approvals
      (approval_id,session_id,command_id,actor_id,target_lock_key,expected_revision,payload_hash,input_json,
       summary,risk_tier,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        'approval-fixture',
        project.session.id,
        'test',
        'human',
        'project',
        0,
        'fixture',
        '{}',
        'Confirm decimal rounding',
        'low',
        'pending',
        new Date().toISOString(),
      );
    const registryBefore = runtime.store
      .listRepositories()
      .map(repository => repository.id);
    const workspaceModel = t.mock.method(
      runtime.master.sessionRunner,
      'runCli',
      async (
        input: Parameters<typeof runtime.master.sessionRunner.runCli>[0],
      ) => {
        assert.equal(input.enableTools, true);
        assert.notEqual(input.strictToolFree, true);
        assert.match(input.systemPrompt ?? '', /Confirm decimal rounding/);
        assert.doesNotMatch(input.userPrompt, /harnessless-bot-/);
        return {
          ok: true,
          cliId: input.cliId,
          model: input.model ?? 'mock',
          text: 'One decision: confirm decimal rounding.',
          stderr: '',
          durationMs: 1,
          exitCode: 0,
          timedOut: false,
        };
      },
    );
    const followup = await request<ChatOutcome>(`${inboxRoute}/collab/posts`, {
      content: 'Which of those projects needs me to make a decision?',
      language: 'en',
    });
    assert.equal(
      followup.detail.posts?.at(-1)?.content,
      'One decision: confirm decimal rounding.',
    );
    assert.equal(workspaceModel.mock.callCount(), 1);
    workspaceModel.mock.restore();
    assert.deepEqual(
      runtime.store.listRepositories().map(repository => repository.id),
      registryBefore,
    );
    const model = (text: string): ModelInvocationResult => ({
      mode: 'live-api',
      modelLabel: 'fixture model',
      providerName: 'fixture',
      text,
    });
    let running = 0;
    let concurrency = 0;
    let editCase:
      | 'correct'
      | 'bad-value'
      | 'outside-scope'
      | 'anchored'
      | 'needs-deps'
      | 'failed-replay'
      | 'resume-edit'
      | 'keep-replay'
      | 'restore-original'
      | 'rewrite' = 'correct';
    const gateway = t.mock.method(
      runtime.master.gateway,
      'invokeAgentModel',
      async (
        input: Parameters<typeof runtime.master.gateway.invokeAgentModel>[0],
      ): Promise<ModelInvocationResult> => {
        assert.equal(input.toolFree, true);
        assert.match(input.userPrompt, /Math Service/);
        if (input.agentId === 'agent-coordinator') {
          if (input.systemPrompt?.startsWith('Answer the original request')) {
            assert.match(input.userPrompt, /Assess the result contract/);
            assert.match(
              input.userPrompt,
              /Analysis based on the selected policy evidence/,
            );
            assert.match(input.userPrompt, /"status":"failed"/);
            return model(
              'Contract and acceptance checked. The independent reviewer did not return a live report.',
            );
          }
          return model(
            JSON.stringify([
              {
                role: 'agent-architect',
                title: 'Contract extraction',
                goal: 'Check the supplied decimal policy',
              },
              {
                role: 'agent-reviewer',
                title: 'Edge cases',
                goal: 'Review boundary conditions',
              },
              {
                role: 'agent-pm',
                title: 'Acceptance',
                goal: 'Extract acceptance checks',
              },
            ]),
          );
        }
        running += 1;
        concurrency = Math.max(concurrency, running);
        try {
          await setTimeout(30);
          switch (input.agentId) {
            case 'agent-reviewer':
              return {
                mode: 'local-deterministic',
                modelLabel: 'Offline',
                providerName: null,
                text: 'Synthetic audit passed',
              };
            case 'agent-engineer':
              if (editCase === 'keep-replay') return model('[]');
              if (editCase === 'restore-original')
                return model(
                  JSON.stringify([{path: 'result.mjs', content: initial}]),
                );
              if (editCase === 'resume-edit') {
                assert.match(
                  input.userPrompt,
                  /replaying the saved failed proposal/,
                );
                assert.match(input.userPrompt, /export const result = 43/);
                assert.match(input.userPrompt, /saved carryover/);
                assert.doesNotMatch(
                  input.userPrompt,
                  /tampered checkout|user WIP/,
                );
                return model(
                  JSON.stringify([
                    {
                      path: 'result.mjs',
                      replacements: [
                        {before: 'result = 43', after: 'result = 42'},
                      ],
                    },
                  ]),
                );
              }
              assert.match(input.userPrompt, /export const result = 0/);
              if (editCase === 'failed-replay') {
                return model(
                  JSON.stringify([
                    {
                      path: 'result.mjs',
                      content: 'export const result = 43;\n',
                    },
                    {path: 'carry.txt', content: 'saved carryover\n'},
                  ]),
                );
              }
              if (editCase === 'rewrite') {
                return model(
                  JSON.stringify([
                    {
                      path: 'result.mjs',
                      content: replacement + '// fixture-rewrite\n',
                    },
                  ]),
                );
              }
              if (editCase === 'anchored') {
                return model(
                  JSON.stringify([
                    {
                      path: 'result.mjs',
                      replacements: [
                        {
                          before: 'result = 0',
                          after:
                            'result = 42' +
                            ' /* preserved-context */'.repeat(230),
                        },
                      ],
                    },
                  ]),
                );
              }
              return model(
                JSON.stringify([
                  {
                    path:
                      editCase === 'outside-scope'
                        ? 'unauthorized.mjs'
                        : 'result.mjs',
                    content:
                      editCase === 'bad-value'
                        ? 'export const result = 43;\n'
                        : editCase === 'needs-deps'
                          ? [
                              'import {existsSync} from "node:fs";',
                              'if (!existsSync(new URL("./node_modules", import.meta.url))) {',
                              '  throw new Error("ERR_MODULE_NOT_FOUND: fixture dependency stage missing");',
                              '}',
                              replacement,
                            ].join('\n')
                          : replacement,
                  },
                ]),
              );
            default:
              assert.match(
                input.userPrompt,
                /Original request: Assess the result contract/,
              );
              assert.match(
                input.userPrompt,
                /decimal policy|acceptance checks/,
              );
              assert.match(input.userPrompt, /selected policy evidence/);
              return model('Analysis based on the selected policy evidence.');
          }
        } finally {
          running -= 1;
        }
      },
    );

    const analysisInput = {
      content: '/delegate Assess the result contract and acceptance criteria',
      language: 'en',
      attachments: [
        {
          id: 'artifact-1',
          kind: 'markdown_doc',
          title: 'Policy',
          markdownContent: 'selected policy evidence',
        },
      ],
    };
    const commands = await Promise.all([
      request<ChatOutcome>(`${route}/collab/posts`, analysisInput),
      request<ChatOutcome>(`${route}/collab/posts`, {
        ...analysisInput,
        content:
          '请让协调员并行分析：Assess the result contract and acceptance criteria',
      }),
    ]);
    assert.equal(concurrency, 3);
    const snapshot = await request<UnifiedThreadListing>(
      `/api/v4/threads?sessionId=${encodeURIComponent(project.session.id)}`,
    );
    for (const response of commands) {
      assert.equal(response.spawnedCount, 3);
      const threads = snapshot.threads.filter(
        thread => thread.sourcePostId === response.post.id,
      );
      assert.equal(threads.length, 3);
      assert.equal(
        threads.filter(thread => thread.status === 'done').length,
        2,
      );
      assert.equal(
        threads.filter(thread => thread.status === 'failed').length,
        1,
      );
      assert.ok(
        response.detail.posts?.some(post =>
          post.content.startsWith('Delegated analysis results'),
        ),
      );
      assert.ok(
        !response.detail.posts?.some(post =>
          post.content.includes('Synthetic audit passed'),
        ),
      );
    }
    assert.equal(gateway.mock.calls.length, 10);
    const workspaceDispatch = await request<ChatOutcome>(
      `${inboxRoute}/collab/posts`,
      {
        ...analysisInput,
        content:
          '/delegate Assess the result contract and acceptance criteria for Math Service across the workspace',
      },
    );
    assert.equal(workspaceDispatch.spawnedCount, 3);
    assert.equal(workspaceDispatch.detail.session.workspacePath, '');
    assert.ok(
      workspaceDispatch.detail.posts?.some(
        post =>
          post.parentPostId === workspaceDispatch.post.id &&
          post.attachments.some(item => item.kind === 'bot_summary'),
      ),
    );
    assert.deepEqual(
      runtime.store.listRepositories().map(repository => repository.id),
      registryBefore,
    );

    const edit = await request<ChatOutcome>(`${route}/collab/posts`, {
      content: '/delegate-edit result.mjs -- Set the result to 42',
      language: 'en',
    });
    assert.equal(edit.spawnedCount, 1);
    const checkpoint = edit.detail.posts
      ?.map(
        post => /Verified commit ([a-f0-9]{40,64}) on /.exec(post.content)?.[1],
      )
      .find(Boolean);
    assert.ok(checkpoint);
    const disclosedCommit = await runtime.runner.run({
      executable: 'git',
      args: ['show', `${checkpoint}:result.mjs`],
      cwd: repo,
    });
    assert.equal(disclosedCommit.exitCode, 0);
    assert.equal(disclosedCommit.stdout, replacement);
    assert.equal(readFileSync(join(repo, 'result.mjs'), 'utf8'), initial);

    editCase = 'anchored';
    const anchored = await request<ChatOutcome>(`${route}/collab/posts`, {
      content:
        '/delegate-edit result.mjs -- Update only the anchored expression',
      language: 'en',
    });
    const anchoredSha = anchored.detail.posts
      ?.map(p => /Verified commit ([a-f0-9]{40})/.exec(p.content)?.[1])
      .filter(Boolean)
      .at(-1);
    assert.ok(anchoredSha);
    const larger = await runtime.runner.run({
      executable: 'git',
      args: ['show', `${anchoredSha}:result.mjs`],
      cwd: repo,
    });
    assert.ok(larger.stdout.length > 4000);
    assert.match(larger.stdout, /export const result = 42/);
    assert.equal(readFileSync(join(repo, 'result.mjs'), 'utf8'), initial);

    editCase = 'outside-scope';
    const rejected = await request<ChatOutcome>(`${route}/collab/posts`, {
      content: '/delegate-edit result.mjs -- Attempt an out-of-scope proposal',
      language: 'en',
    });
    const after = await request<UnifiedThreadListing>(
      `/api/v4/threads?sessionId=${encodeURIComponent(project.session.id)}`,
    );
    assert.equal(
      after.threads.find(thread => thread.sourcePostId === edit.post.id)
        ?.status,
      'done',
    );
    assert.equal(
      after.threads.find(thread => thread.sourcePostId === rejected.post.id)
        ?.status,
      'failed',
    );
    assert.equal(
      after.threads.filter(
        thread =>
          thread.status === 'running' ||
          thread.status === 'queued' ||
          thread.status === 'starting',
      ).length,
      0,
    );
    assert.ok(
      rejected.detail.posts?.some(post =>
        post.content.includes(
          'Could not apply the scoped edit: 包含未授权路径',
        ),
      ),
    );
    editCase = 'bad-value';
    const failedVerification = await request<ChatOutcome>(
      `${route}/collab/posts`,
      {
        content:
          '/delegate-edit --npm-offline result.mjs -- Propose an incorrectly verified value',
        language: 'en',
      },
    );
    const afterVerification = await request<UnifiedThreadListing>(
      `/api/v4/threads?sessionId=${encodeURIComponent(project.session.id)}`,
    );
    const failed = afterVerification.threads.find(
      thread => thread.sourcePostId === failedVerification.post.id,
    );
    assert.equal(failed?.status, 'failed');
    assert.match(failed?.lastSummary ?? '', /^Verification failed/);
    assert.ok(
      !failedVerification.detail.posts?.some(post =>
        post.content.startsWith(
          'Preparing dependencies from the local npm cache',
        ),
      ),
    );

    editCase = 'needs-deps';
    const retried = await request<ChatOutcome>(`${route}/collab/posts`, {
      content:
        '/delegate-edit --npm-offline result.mjs -- Verify with staged npm dependencies',
      language: 'en',
    });
    const afterRetry = await request<UnifiedThreadListing>(
      `/api/v4/threads?sessionId=${encodeURIComponent(project.session.id)}`,
    );
    const thread = afterRetry.threads.find(
      item => item.sourcePostId === retried.post.id,
    );
    assert.equal(thread?.status, 'done');
    const timeline = (retried.detail.posts ?? [])
      .filter(post => post.parentPostId === thread.rootPostId)
      .map(post => post.content);
    const first = timeline.findIndex(content =>
      content.startsWith('Initial verification failed'),
    );
    const offline = timeline.findIndex(content =>
      content.startsWith('Preparing dependencies from the local npm cache'),
    );
    const retry = timeline.findIndex(content =>
      content.startsWith('Retrying unchanged verification command: npm test'),
    );
    assert.ok(first >= 0 && offline > first && retry > offline);
    assert.match(timeline[offline] ?? '', /package\.json SHA-256 [a-f0-9]{64}/);
    const [, verifiedCommit] =
      /Verified commit ([a-f0-9]{40,64})/.exec(thread.lastSummary) ?? [];
    assert.ok(verifiedCommit);
    const git = await runtime.runner.run({
      executable: 'git',
      args: [
        'diff-tree',
        '--no-commit-id',
        '--name-only',
        '-r',
        verifiedCommit,
      ],
      cwd: repo,
    });
    assert.equal(git.exitCode, 0);
    assert.equal(git.stdout.trim(), 'result.mjs');
    assert.equal(existsSync(join(repo, 'node_modules')), false);

    const postEdit = (content: string, path = route) =>
      request<ChatOutcome>(`${path}/collab/posts`, {content, language: 'en'});
    const associatedThread = async (outcome: ChatOutcome) =>
      (
        await request<UnifiedThreadListing>(
          `/api/v4/threads?sessionId=${encodeURIComponent(project.session.id)}`,
        )
      ).threads.find(item => item.sourcePostId === outcome.post.id);
    editCase = 'rewrite';
    const rewrite = await associatedThread(
      await postEdit(
        '/delegate-edit result.mjs -- Validate integrity tracking',
      ),
    );
    assert.equal(rewrite?.status, 'failed');
    assert.match(rewrite.lastSummary, /Verification changed the candidate/);

    editCase = 'failed-replay';
    const older = await associatedThread(
      await postEdit('/delegate-edit result.mjs,carry.txt -- Start a repair'),
    );
    assert.ok(older);
    assert.equal(older.status, 'failed');
    assert.deepEqual(older.resumePaths, ['result.mjs', 'carry.txt']);
    assert.doesNotMatch(JSON.stringify(older), /saved carryover/);
    const saved = runtime.store.v4.getScopedEditReceipt(older.threadId);
    assert.ok(saved);
    assert.equal(saved.verifyCommand, 'npm test');
    assert.equal(
      saved.edits[1]?.sha256,
      createHash('sha256').update('saved carryover\n').digest('hex'),
    );
    const persisted = new DatabaseSync(join(dataDir, 'harnessless.sqlite'), {
      readOnly: true,
    });
    try {
      assert.equal(
        persisted
          .prepare(
            'SELECT recipe_version FROM v4_scoped_edit_receipts WHERE thread_id = ?',
          )
          .get(older.threadId)?.recipe_version,
        1,
      );
    } finally {
      persisted.close();
    }

    const requestBeforeResume = gateway.mock.calls.length;
    const incomplete = await postEdit(
      scopedEditResumePrefix(older.threadId, ['result.mjs']) +
        'Repair the value',
    );
    assert.equal(incomplete.spawnedCount, 0);
    assert.match(
      incomplete.detail.posts?.at(-1)?.content ?? '',
      /Missing: carry.txt/,
    );
    const noReceipt = after.threads.find(
      item => item.sourcePostId === rejected.post.id,
    );
    assert.ok(noReceipt);
    const legacy = await postEdit(
      scopedEditResumePrefix(noReceipt.threadId, ['result.mjs']) +
        'Repair the value',
    );
    assert.equal(legacy.spawnedCount, 0);
    assert.match(
      legacy.detail.posts?.at(-1)?.content ?? '',
      /no saved proposal/,
    );
    const different = runtime.store.v4.createSession({
      title: 'Math Service second session',
      workspacePath: repo,
      executionMode: 'auto',
      mode: 'solo',
      repoId: project.session.repoId,
      hubId: project.session.hubId,
    });
    const cross = await postEdit(
      scopedEditResumePrefix(older.threadId, older.resumePaths ?? []) +
        'Repair the value',
      `/api/v4/sessions/${different.id}`,
    );
    assert.equal(cross.spawnedCount, 0);
    assert.match(
      cross.detail.posts?.at(-1)?.content ?? '',
      /current|this project session/,
    );
    assert.equal(gateway.mock.calls.length, requestBeforeResume);

    const gitRun = async (args: readonly string[]) => {
      const result = await runtime.runner.run({
        executable: 'git',
        args,
        cwd: repo,
      });
      assert.equal(result.exitCode, 0, result.stderr);
      return result.stdout;
    };
    const trees = await gitRun(['worktree', 'list', '--porcelain']);
    const failedTree = trees
      .split(/\r?\n\r?\n/)
      .find(block =>
        block.includes(`branch refs/heads/harnessless/${older.threadId}-`),
      )
      ?.split(/\r?\n/)[0]
      ?.slice('worktree '.length);
    assert.ok(failedTree);
    writeFileSync(join(failedTree, 'result.mjs'), '// tampered checkout\n');
    writeFileSync(join(failedTree, 'carry.txt'), '// tampered checkout\n');
    writeFileSync(join(repo, 'result.mjs'), '// user WIP\n');
    writeFileSync(join(repo, 'staged.txt'), 'user staged\n');
    await gitRun(['add', 'staged.txt']);
    const indexBytes = readFileSync(join(repo, '.git', 'index'));
    const prefix = scopedEditResumePrefix(
      older.threadId,
      older.resumePaths ?? [],
    );
    editCase = 'keep-replay';
    const keepReplay = await associatedThread(
      await postEdit(prefix + '保留原提案再验证'),
    );
    assert.ok(keepReplay);
    assert.match(keepReplay.lastSummary, /^Verification failed/);
    assert.deepEqual(
      runtime.store.v4.getScopedEditReceipt(keepReplay.threadId)?.edits,
      saved.edits,
    );
    editCase = 'restore-original';
    const restoreOriginal = await associatedThread(
      await postEdit(prefix + '恢复一个文件的原文'),
    );
    assert.ok(restoreOriginal);
    assert.match(restoreOriginal.lastSummary, /^Verification failed/);
    assert.deepEqual(
      runtime.store.v4
        .getScopedEditReceipt(restoreOriginal.threadId)
        ?.edits.map(edit => edit.path),
      ['carry.txt'],
    );
    editCase = 'resume-edit';
    const resumed = await associatedThread(
      await postEdit(
        prefix + 'Repair the value and retain the other proposed file',
      ),
    );
    assert.ok(resumed);
    assert.equal(resumed.status, 'done', resumed.lastSummary);
    assert.equal(
      runtime.store.v4.getScopedEditReceipt(resumed.threadId)?.previousThreadId,
      older.threadId,
    );
    assert.deepEqual(
      runtime.store.v4.getScopedEditReceipt(older.threadId),
      saved,
    );
    assert.equal(
      (
        await request<UnifiedThreadListing>(
          `/api/v4/threads?sessionId=${encodeURIComponent(project.session.id)}`,
        )
      ).threads.find(item => item.threadId === older.threadId)?.status,
      'failed',
    );
    const resumedCommit = /Verified commit ([0-9a-f]{40,64})/.exec(
      resumed.lastSummary,
    )?.[1];
    assert.ok(resumedCommit);
    assert.equal(
      await gitRun(['show', `${resumedCommit}:carry.txt`]),
      'saved carryover\n',
    );
    assert.equal(
      await gitRun(['show', `${resumedCommit}:result.mjs`]),
      replacement,
    );
    assert.equal(
      (await gitRun(['rev-parse', `${resumedCommit}^`])).trim(),
      saved.baseCommit,
    );
    assert.deepEqual(readFileSync(join(repo, '.git', 'index')), indexBytes);
    assert.equal(
      readFileSync(join(repo, 'result.mjs'), 'utf8'),
      '// user WIP\n',
    );
    assert.equal(
      readFileSync(join(failedTree, 'result.mjs'), 'utf8'),
      '// tampered checkout\n',
    );
    assert.equal(
      (await gitRun(['rev-parse', 'HEAD'])).trim(),
      saved.baseCommit,
    );

    const attempts = gateway.mock.calls.length;
    const successCannotReplay = await postEdit(
      scopedEditResumePrefix(resumed.threadId, older.resumePaths ?? []) +
        'Retry a successful thread',
    );
    assert.equal(successCannotReplay.spawnedCount, 0);
    assert.match(
      successCannotReplay.detail.posts?.at(-1)?.content ?? '',
      /failed scoped edit/,
    );
    const updateVerifier = runtime.store.db.prepare(
      'UPDATE repositories SET verify_command = ? WHERE id = ?',
    );
    updateVerifier.run('node --test', project.session.repoId);
    const differentVerifier = await associatedThread(
      await postEdit(prefix + 'Attempt after changing verification'),
    );
    assert.equal(differentVerifier?.status, 'failed');
    assert.match(differentVerifier.lastSummary, /verification command/);
    assert.equal(gateway.mock.calls.length, attempts);
    updateVerifier.run(saved.verifyCommand, project.session.repoId);

    await gitRun([
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@local',
      'commit',
      '-m',
      'Move base',
    ]);
    const callsBeforeOldBase = gateway.mock.calls.length;
    const stale = await associatedThread(
      await postEdit(prefix + 'Attempt after the baseline moved'),
    );
    assert.equal(stale?.status, 'failed');
    assert.match(
      stale.lastSummary,
      /different repository, base commit, or verification command/,
    );
    assert.equal(gateway.mock.calls.length, callsBeforeOldBase);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
