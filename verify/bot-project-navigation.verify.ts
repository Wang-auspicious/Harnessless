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
import {ForgeRuntime} from '../src/server/runtime.ts';
import type {
  CollabPostRecord,
  V4SessionDetail,
} from '../src/shared/v4-types.ts';

test('Bot inventory and its read-only delegation reference exact registered conversations for same-name repositories', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-bot-project-reference-'));
  const dataDir = join(root, 'data');
  let app = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await app.start();
    const request = async <T>(path: string, input?: object): Promise<T> => {
      const response = await fetch(app.httpServer.apiBaseUrl + path, {
        method: input ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${app.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: input && JSON.stringify(input),
      });
      const data: unknown = await response.json();
      assert.ok(response.ok, JSON.stringify(data));
      return data as T;
    };
    const projects: V4SessionDetail[] = [];
    for (const parent of ['east', 'west']) {
      const repo = join(root, parent, 'Desk');
      mkdirSync(repo, {recursive: true});
      writeFileSync(join(repo, 'data.txt'), parent);
      projects.push(
        await request<V4SessionDetail>('/api/v4/onboard-folder', {
          folderPath: repo,
          title: 'Same engineering project',
          language: 'en',
        }),
      );
    }
    assert.notEqual(projects[0]?.session.id, projects[1]?.session.id);
    assert.notEqual(projects[0]?.session.repoId, projects[1]?.session.repoId);
    const {session: inbox} = await request<V4SessionDetail>(
      '/api/v4/bot/inbox',
      {language: 'en'},
    );
    const path = `/api/v4/sessions/${inbox.id}/collab/posts`;
    let modelCalls = 0;
    app.master.gateway.invokeAgentModel = async input => {
      modelCalls++;
      assert.equal(input.toolFree, true);
      return {
        mode: 'live-api',
        modelLabel: 'fixture',
        providerName: 'fixture',
        text: input.systemPrompt?.startsWith('Decompose the engineering goal')
          ? JSON.stringify([
              {
                role: 'agent-pm',
                title: 'Acceptance',
                goal: 'Review acceptance gates',
              },
              {
                role: 'agent-architect',
                title: 'Interfaces',
                goal: 'Review deployment boundaries',
              },
            ])
          : 'A fabricated project name should not become a route.',
      };
    };
    type Outcome = {
      readonly detail: V4SessionDetail;
      readonly post: CollabPostRecord;
      readonly spawnedCount: number;
    };
    const inventory = await request<Outcome>(path, {
      content: '/projects',
      language: 'en',
    });
    const answer = inventory.detail.posts?.find(
      post => post.modelLabel === 'Local Workspace Records',
    );
    assert.ok(answer);
    assert.match(answer.content, /2 projects in progress/);
    assert.equal(modelCalls, 0);
    const expected = (sourcePostId: string) =>
      projects
        .map(({session}) => ({
          sessionId: session.id,
          repositoryId: session.repoId,
          workspacePath: session.workspacePath,
          sourcePostId,
        }))
        .sort((a, b) => a.sessionId.localeCompare(b.sessionId));
    const references = (post: CollabPostRecord) =>
      post.attachments
        .flatMap(attachment =>
          attachment.kind === 'workspace_project' && attachment.workspaceProject
            ? [attachment.workspaceProject]
            : [],
        )
        .sort((a, b) => a.sessionId.localeCompare(b.sessionId));
    assert.deepEqual(references(answer), expected(inventory.post.id));

    const delegated = await request<Outcome>(path, {
      content: '/delegate Inventory the engineering work',
      language: 'en',
    });
    assert.equal(delegated.spawnedCount, 2);
    assert.equal(modelCalls, 4);
    const combined = delegated.detail.posts?.find(
      post =>
        post.parentPostId === delegated.post.id &&
        post.attachments.some(attachment => attachment.kind === 'bot_summary'),
    );
    assert.ok(combined);
    assert.match(combined.content, /fabricated project name/);
    assert.deepEqual(references(combined), expected(delegated.post.id));

    const injected = await request<Outcome>(path, {
      content: 'An attachment supplied by a human',
      language: 'en',
      attachments: [
        {
          id: 'spoof',
          kind: 'workspace_project',
          title: 'Fake',
          workspaceProject: references(answer)[0],
        },
      ],
    });
    assert.deepEqual(references(injected.post), []);

    await app.stop();
    app = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await app.start();
    const persisted = await request<{posts: readonly CollabPostRecord[]}>(path);
    assert.deepEqual(
      references(persisted.posts.find(post => post.id === answer.id)!),
      expected(inventory.post.id),
    );
    assert.deepEqual(
      references(persisted.posts.find(post => post.id === combined.id)!),
      expected(delegated.post.id),
    );
    for (const project of projects) {
      const original = await request<V4SessionDetail>(
        `/api/v4/sessions/${project.session.id}`,
      );
      assert.equal(original.session.repoId, project.session.repoId);
      assert.equal(
        original.session.workspacePath,
        project.session.workspacePath,
      );
      assert.equal(
        readFileSync(join(original.session.workspacePath, 'data.txt'), 'utf8'),
        project.session.workspacePath.includes('east') ? 'east' : 'west',
      );
    }
  } finally {
    await app.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
