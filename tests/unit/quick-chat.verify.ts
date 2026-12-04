import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {BOT_INBOX_SESSION_ID} from '../../src/shared/bot-chat.ts';

test('Quick Chat scopes real records and preserves a read-only retry path', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'harnessless-quick-chat-'));
  const runtime = new ForgeRuntime({
    dataDir: directory,
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const project = join(directory, 'inventory-fixture');
    mkdirSync(project);
    await runtime.master.onboardFolder({
      folderPath: project,
      title: 'Inventory fixture',
    });
    const item = runtime.store.suite.createInboxItem({
      title: 'Release checklist',
      body: 'Golden record: verify the approval ticket.',
      category: 'reviews',
    });
    runtime.store.suite.createInboxItem({
      title: 'Other inbox item',
      body: 'UNRELATED_BODY_SENTINEL',
      category: 'reviews',
    });
    runtime.store.suite.createWorkflow({
      name: 'Release stagger',
      description: 'Stage the release after tests.',
      triggerType: 'test_failed',
      triggerExpr: '',
      steps: [],
    });
    const repos = runtime.store.listRepositories().map(repo => repo.id);
    const sessions = runtime.store.v4.listSessions().map(session => session.id);
    let calls = 0;
    t.mock.method(
      runtime.master.gateway,
      'invokeAgentModel',
      async (
        invocation: Parameters<
          typeof runtime.master.gateway.invokeAgentModel
        >[0],
      ) => {
        calls++;
        assert.equal(invocation.agentId, 'agent-coordinator');
        assert.equal(invocation.toolFree, true);
        assert.equal(invocation.enableTools, false);
        assert.equal(invocation.cwd, undefined);
        assert.doesNotMatch(invocation.userPrompt, /UNRELATED_BODY_SENTINEL/);
        if (calls === 1) {
          assert.match(invocation.userPrompt, /Golden record/);
          return {
            mode: 'local-deterministic',
            modelLabel: 'fixture error',
            providerName: 'fixture',
            error: 'fixture unavailable',
          };
        }
        if (calls === 2) {
          assert.match(invocation.userPrompt, /Golden record/);
          assert.doesNotMatch(
            invocation.userPrompt,
            /private failed text|inventory-fixture/,
          );
        } else if (calls === 5) {
          assert.match(
            invocation.userPrompt,
            /Release stagger|Stage the release/,
          );
          assert.doesNotMatch(
            invocation.userPrompt,
            /Golden record|inventory-fixture/,
          );
        } else {
          assert.match(invocation.userPrompt, /inventory-fixture/);
          assert.doesNotMatch(
            invocation.userPrompt,
            /Golden record|Release checklist/,
          );
        }
        return {
          mode: 'live-api',
          modelLabel: 'fixture model',
          providerName: 'fixture',
          text: 'A scoped fixture response.',
        };
      },
    );
    const ask = (body: object) =>
      fetch(`${runtime.httpServer.apiBaseUrl}/api/v4/bot/quick-chat`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({...body, language: 'en'}),
      });
    assert.equal(
      (await ask({page: 'attention', recordId: 'missing', content: 'Missing?'}))
        .status,
      404,
    );
    assert.equal(calls, 0);
    const modelFailure = await ask({
      page: 'attention',
      recordId: item.id,
      content: '/delegate-edit main.ts -- private failed text',
      requestId: 'quick-failed-0001',
    });
    assert.equal(modelFailure.status, 502);
    const failure = await modelFailure.json();
    assert.ok(failure && typeof failure === 'object' && 'code' in failure);
    assert.equal(failure.code, 'QUICK_CHAT_NO_REPLY');
    const retryRequest = {
      page: 'attention',
      recordId: item.id,
      content: 'What does this checklist require?',
      requestId: 'quick-review-0001',
    };
    const retry = await ask(retryRequest);
    assert.equal(retry.status, 201);
    const originalAnswer = await retry.json();
    assert.deepEqual(originalAnswer, {
      content: 'A scoped fixture response.',
      modelLabel: 'fixture model',
      title: 'Release checklist',
      href: `#attention/${item.id}`,
    });
    runtime.store.suite.updateInboxItem(item.id, {read: true});
    const originalReplay = await ask(retryRequest);
    assert.equal(originalReplay.status, 201);
    assert.deepEqual(await originalReplay.json(), originalAnswer);
    const changedRequest = await ask({...retryRequest, recordId: 'changed'});
    assert.equal(changedRequest.status, 409);
    assert.equal(calls, 2);
    const workspace = await ask({
      page: 'dashboard',
      content: 'What projects are currently in progress?',
    });
    assert.equal(workspace.status, 201);
    const workspaceReply = await workspace.json();
    assert.ok(
      workspaceReply &&
        typeof workspaceReply === 'object' &&
        'href' in workspaceReply,
    );
    assert.equal(workspaceReply.href, '#dashboard');
    const fallback = await ask({
      page: 'apps',
      content: 'Summarize the stages.',
    });
    assert.equal(fallback.status, 201);
    assert.deepEqual(await fallback.json(), {
      content: 'A scoped fixture response.',
      modelLabel: 'fixture model',
      title: 'Workspace Q&A',
      href: '#apps',
    });
    const workflows = await ask({
      page: 'workflows',
      content: 'Which workflow is configured?',
    });
    assert.equal(workflows.status, 201);
    assert.equal(calls, 5);
    assert.deepEqual(
      runtime.store.listRepositories().map(repo => repo.id),
      repos,
    );
    assert.deepEqual(
      runtime.store.v4
        .listSessions()
        .map(session => session.id)
        .filter(id => id !== BOT_INBOX_SESSION_ID),
      sessions,
    );
    const posts = runtime.master.collab.listPosts(BOT_INBOX_SESSION_ID);
    assert.ok(
      posts.some(
        post =>
          post.authorKind === 'agent' &&
          post.attachments.some(
            attachment => attachment.url === `#attention/${item.id}`,
          ),
      ),
    );
    assert.equal(
      runtime.master.collab
        .listUnreadQueue(BOT_INBOX_SESSION_ID)
        .filter(item => item.status === 'queued').length,
      0,
    );
  } finally {
    await runtime.stop();
    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
});
