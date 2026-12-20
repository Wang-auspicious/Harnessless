import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  sourceLines,
  sourceStatus,
  sourceMessages,
  checkInputSize,
} from '../../src/main/spec-workflow/user-input.ts';
import {requirementDigest} from '../../src/main/spec-workflow/change-package-documents.ts';

test('ground binds the exact human post across restarts, range reads, amendments and same-path replacements', async () => {
  const root = mkdtempSync(join(tmpdir(), 'source-history-'));
  const workspacePath = join(root, 'target');
  mkdirSync(workspacePath);
  const open = () =>
    new ForgeRuntime({dataDir: join(root, 'store'), seedDemoOnEmpty: false});
  let host = open();
  try {
    const {session} = await host.master.onboardFolder({
      folderPath: workspacePath,
    });
    const {repoId, id: sessionId} = session;
    const service = () => host.master.specWorkflows;
    const channelId = host.master.collab.getPrimaryChannelId(sessionId);
    const input = async (content: string) => ({
      sessionId,
      channelId,
      messageId: (
        await host.master.collab.postToChannel(sessionId, {
          content,
          channelId,
          allowCli: false,
        })
      ).post.id,
    });
    const body =
      'Keep 50% of the data.\n' + '完整原文🌟'.repeat(900) + '\nDo not export.';
    const sourcePost = await input(body);
    const draft = await service().startWorkflow({
      workspacePath,
      repoId,
      changeId: 'keep-data',
      rawRequest: 'summary',
      sourcePost,
    });
    assert.equal(draft.rawRequest, body);
    assert.equal(
      sourceLines(draft)
        .map(l => l.text)
        .join(''),
      body,
    );
    const fetchPage = (page: number) => {
      const result = sourceStatus(
        host.store.db,
        draft,
        sessionId,
        channelId,
        page,
      );
      assert.ok('data' in result && result.data);
      return result.data.text;
    };
    assert.equal(fetchPage(1) + fetchPage(2), body);
    assert.throws(() => fetchPage(3), /SOURCE_PAGE/);
    assert.equal(
      sourceStatus(host.store.db, draft, sessionId, 'wrong', 1).trust,
      'gap',
    );
    const amended = await input('Change 50% to 60%.');
    const next = service().recordUserInput(draft.id, amended);
    assert.notEqual(requirementDigest(next), requirementDigest(draft));
    assert.equal(
      service().recordUserInput(draft.id, amended).userInput?.versions.length,
      2,
    );
    assert.throws(() => service().store.save(draft), /SOURCE_STALE/);
    assert.throws(
      () => sourceMessages({...next, rawRequest: 'summary'}),
      /SOURCE_VERSION/,
    );
    assert.throws(
      () =>
        service().recordUserInput(draft.id, {
          ...amended,
          sessionId: 'unrelated',
        }),
      /SOURCE_SCOPE/,
    );
    assert.throws(() => checkInputSize('文'.repeat(32001)), /SOURCE_TOO_LARGE/);
    await host.stop();
    host = open();
    const stored = service().getWorkflow(draft.id);
    assert.equal(stored.userInput?.digest, next.userInput?.digest);
    assert.deepEqual(
      sourceMessages(stored).map(v => v.text),
      [body, 'Change 50% to 60%.'],
    );
    renameSync(workspacePath, join(root, 'preserved'));
    mkdirSync(workspacePath);
    assert.equal(service().store.get(draft.id), null);
  } finally {
    await host.stop();
    rmSync(root, {force: true, recursive: true});
  }
});
