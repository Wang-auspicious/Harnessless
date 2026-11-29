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
import {setTimeout} from 'node:timers/promises';
import type {ModelInvocationResult} from '../src/engines/model-gateway.ts';
import {ForgeRuntime} from '../src/server/runtime.ts';
import type {SwarmSnapshot} from '../src/shared/swarm-types.ts';
import type {
  CollabPostRecord,
  V4SessionDetail,
} from '../src/shared/v4-types.ts';

test('Bot inbox, live role routing, and verified scoped edits use the normal chat path', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forgeops-bot-'));
  const dataDir = join(root, 'data');
  const repo = join(root, 'project');
  mkdirSync(repo);
  const initial = 'export const result = 0;\n';
  const replacement = 'export const result = 42;\n';
  writeFileSync(join(repo, 'result.mjs'), initial);
  writeFileSync(
    join(repo, 'result.test.mjs'),
    'import assert from "node:assert/strict";\nimport {result} from "./result.mjs";\nassert.equal(result, 42);\n',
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
    const model = (text: string): ModelInvocationResult => ({
      mode: 'live-api',
      modelLabel: 'fixture model',
      providerName: 'fixture',
      text,
    });
    let running = 0;
    let concurrency = 0;
    let editCase: 'correct' | 'bad-value' | 'outside-scope' | 'anchored' =
      'correct';
    const gateway = t.mock.method(
      runtime.master.gateway,
      'invokeAgentModel',
      async (
        input: Parameters<typeof runtime.master.gateway.invokeAgentModel>[0],
      ): Promise<ModelInvocationResult> => {
        assert.equal(input.toolFree, true);
        assert.match(input.userPrompt, /Math Service/);
        if (input.agentId === 'agent-coordinator') {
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
              assert.match(input.userPrompt, /export const result = 0/);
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
                        : replacement,
                  },
                ]),
              );
            default:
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
      request<ChatOutcome>(`${route}/collab/posts`, analysisInput),
    ]);
    assert.equal(concurrency, 3);
    const snapshot = await request<SwarmSnapshot>(`${route}/swarm`);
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
    assert.equal(gateway.mock.calls.length, 8);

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
    const after = await request<SwarmSnapshot>(`${route}/swarm`);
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
      after.leases.filter(lease => lease.status === 'active').length,
      0,
    );
    assert.ok(
      rejected.detail.posts?.some(post =>
        post.content.includes('did not return a valid live edit proposal'),
      ),
    );
    editCase = 'bad-value';
    const failedVerification = await request<ChatOutcome>(
      `${route}/collab/posts`,
      {
        content:
          '/delegate-edit result.mjs -- Propose an incorrectly verified value',
        language: 'en',
      },
    );
    const afterVerification = await request<SwarmSnapshot>(`${route}/swarm`);
    const failed = afterVerification.threads.find(
      thread => thread.sourcePostId === failedVerification.post.id,
    );
    assert.equal(failed?.status, 'failed');
    assert.match(failed?.summary ?? '', /^Verification failed/);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
