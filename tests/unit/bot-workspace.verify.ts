import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it} from 'node:test';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {
  BOT_DOCUMENTS,
  supportsChiefToolCalling,
} from '../../src/shared/bot-workspace.ts';
import {ForgeError} from '../../src/shared/errors.ts';

it('persists the built-in role templates and custom workspaces, checks stale edits, restores snapshots, preserves archived bots across restart', () => {
  const data = mkdtempSync(join(tmpdir(), 'forge-bot-store-'));
  try {
    const store = new BotWorkspaceStore(data);
    const defaultIds = store.list().map(bot => bot.id);
    assert.ok(defaultIds.includes('pm-analyst'));
    assert.equal(defaultIds.length, 6);
    assert.equal(store.list().filter(m => m.kind === 'chief').length, 1);
    assert.equal(supportsChiefToolCalling('codex'), true);
    assert.equal(
      store.update('chief-supervisor', {primaryCli: 'codex'}).primaryCli,
      'codex',
    );
    assert.throws(
      () => store.update('chief-supervisor', {primaryCli: 'cursor'}),
      /受限工具调用/,
    );
    assert.throws(
      () => store.update('chief-supervisor', {fallbackCli: 'cursor'}),
      /受限工具调用/,
    );
    assert.equal(
      store.update('chief-supervisor', {primaryCli: 'gemini'}).primaryCli,
      'gemini',
    );
    const m = store.create('core-builder', {
      name: 'Verification specialist',
      primaryCli: 'codex',
      model: 'test-model',
    });
    const path = join(data, 'bots', m.id);
    assert.equal(
      JSON.parse(readFileSync(join(path, 'bot.manifest.json'), 'utf8')).model,
      'test-model',
    );
    for (const file of BOT_DOCUMENTS)
      assert.equal(
        readFileSync(join(path, file), 'utf8'),
        store.readDocument(m.id, file),
      );
    const before = store.document(m.id, 'SOUL.md');
    const edited = store.writeDocument(
      m.id,
      'SOUL.md',
      'Custom soul',
      before.revision,
    );
    assert.notEqual(edited.revision, before.revision);
    assert.throws(
      () => store.writeDocument(m.id, 'SOUL.md', 'stale', before.revision),
      (e: unknown) => e instanceof ForgeError && e.status === 409,
    );
    const boot = new BotWorkspaceStore(data);
    assert.equal(boot.document(m.id, 'SOUL.md').content, 'Custom soul');
    const versions = boot.history(m.id, 'SOUL.md');
    assert.equal(versions.length, 2);
    assert.equal(
      boot.restore(m.id, 'SOUL.md', versions[1]!.id, edited.revision).content,
      before.content,
    );
    writeFileSync(join(path, 'SOUL.md'), 'Hand edited on disk');
    assert.equal(
      boot.history(m.id, 'SOUL.md')[0]?.content,
      'Hand edited on disk',
    );
    const restored = boot.restore(
      m.id,
      'SOUL.md',
      'template',
      boot.document(m.id, 'SOUL.md').revision,
    );
    assert.equal(restored.content, before.content);
    boot.appendDailyMemory(m.id, 'Verified original log', '2026-10-21');
    assert.ok(
      boot
        .search(m.id, 'original log')
        .some(hit => hit.file === '2026-10-21.md'),
    );
    assert.throws(
      () => boot.readDocument(m.id, '../bot.manifest.json'),
      ForgeError,
    );
    assert.throws(() => boot.readDocument('../outside', 'SOUL.md'), ForgeError);
    assert.throws(() => boot.archive('chief-supervisor'), ForgeError);
    assert.throws(() => boot.create('chief-supervisor', {}), ForgeError);
    boot.archive(m.id);
    boot.archive('architect-lead');
    const restarted = new BotWorkspaceStore(data);
    assert.deepEqual(
      restarted
        .list()
        .map(bot => bot.id)
        .sort(),
      defaultIds.filter(id => id !== 'architect-lead').sort(),
    );
    assert.ok(restarted.templates().some(t => t.id === 'architect-lead'));
  } finally {
    rmSync(data, {recursive: true, force: true});
  }
});
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

it('serves the same edited bot after a complete HTTP runtime shutdown and restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'forge-bot-reboot-'));
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    const bot = runtime.master.botWorkspaces.create('core-builder', {
      name: 'Reboot check',
    });
    const path = '/api/v4/bots/' + bot.id + '/documents/IDENTITY.md';
    const request = (method: string, body?: unknown) =>
      globalThis.fetch(runtime.httpServer.apiBaseUrl + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const original = (await (await request('GET')).json()) as {
      revision: string;
    };
    const updated = await request('PUT', {
      expectedRevision: original.revision,
      content: 'Persisted across the runtime boundary.',
    });
    assert.equal(updated.status, 200);
    await runtime.stop();
    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await runtime.start();
    const loaded = await request('GET');
    assert.equal(loaded.status, 200);
    assert.equal(
      ((await loaded.json()) as {content: string}).content,
      'Persisted across the runtime boundary.',
    );
    const history = runtime.master.botWorkspaces.history(bot.id, 'IDENTITY.md');
    assert.equal(history.length, 2);
    assert.equal(
      (
        await request('PUT', {
          expectedRevision: original.revision,
          content: 'stale overwrite',
        })
      ).status,
      409,
    );
  } finally {
    await runtime.stop();
    rmSync(dataDir, {recursive: true, force: true});
  }
});
