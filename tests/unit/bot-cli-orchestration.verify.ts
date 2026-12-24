import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {BotItem} from '../../src/shared/bot-system.ts';

const execFileAsync = promisify(execFile);

async function runCliJson(argv: readonly string[]): Promise<unknown> {
  const {stdout} = await execFileAsync(
    process.execPath,
    ['--experimental-strip-types', 'src/cli/harnessless.ts', ...argv],
    {
      cwd: process.cwd(),
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    },
  );
  return JSON.parse(stdout.trim()) as unknown;
}

test('bot item set persists a pending question across direct SQLite updates', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-item-ask-'));
  try {
    const db = join(root, 'items.sqlite');
    const item = async (...args: string[]) => {
      const result = (await runCliJson([
        'bot',
        'item',
        ...args,
        '--db',
        db,
        '--json',
      ])) as {item: BotItem};
      return result.item;
    };
    const {uid} = await item('add', '--title', 'Schedule delivery');
    await item(
      'set',
      uid,
      '--status',
      'needs_you',
      '--ask',
      'Which day?',
      '--options',
      'Monday, Friday',
      '--recommended',
      'Friday',
    );
    await item('set', uid, '--status', 'needs_you', '--note', 'Follow up');
    const saved = await item('show', uid);
    assert.equal(saved.status, 'needs_you');
    assert.deepEqual(saved.ask, {
      question: 'Which day?',
      options: ['Monday', 'Friday'],
      recommended: 'Friday',
    });
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('harnessless CLI executes repo list, worktree ps, bot item lifecycle, and worker-start over live HTTP runtime', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-bot-cli-orch-'));
  const runtime = new ForgeRuntime({dataDir: root, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    const baseFlags = [
      '--api-url',
      runtime.httpServer.apiBaseUrl,
      '--token',
      runtime.httpServer.sessionToken,
      '--json',
    ];

    const reposRes = (await runCliJson(['repo', 'list', ...baseFlags])) as {
      repos: unknown[];
    };
    assert.ok(Array.isArray(reposRes.repos));

    const psRes = (await runCliJson([
      'worktree',
      'ps',
      '--since',
      '7d',
      ...baseFlags,
    ])) as {repos: unknown[]; workers: unknown[]};
    assert.ok(Array.isArray(psRes.workers));

    const botsRes = (await runCliJson(['bot', 'list', ...baseFlags])) as {
      bots: {id: string; name: string}[];
    };
    assert.ok(botsRes.bots.some(b => b.id === 'pm-analyst'));

    const createdItem = (await runCliJson([
      'bot',
      'item',
      'add',
      '--bot',
      'pm-analyst',
      '--title',
      'Verify multi-workspace supervision',
      '--done-means',
      'Both workspaces reported',
      ...baseFlags,
    ])) as {item: {uid: string; status: string}};
    assert.ok(createdItem.item.uid);

    const commented = (await runCliJson([
      'bot',
      'item',
      'comment',
      createdItem.item.uid,
      '--bot',
      'pm-analyst',
      '--text',
      'Started workers across two repos',
      ...baseFlags,
    ])) as {event?: {body: string}};
    assert.equal(commented.event?.body, 'Started workers across two repos');

    const doneRes = (await runCliJson([
      'bot',
      'item',
      'done',
      createdItem.item.uid,
      '--bot',
      'pm-analyst',
      '--note',
      'All checks green',
      ...baseFlags,
    ])) as {item: {status: string}};
    assert.equal(doneRes.item.status, 'done');

    const workerRes = (await runCliJson([
      'orchestration',
      'worker-start',
      '--bot',
      'pm-analyst',
      '--title',
      'Read-only workspace audit',
      '--spec',
      'Summarize project layout',
      '--item',
      createdItem.item.uid,
      ...baseFlags,
    ])) as {threadId?: string; binding?: {id: string}};
    assert.ok(workerRes.threadId);
    assert.ok(workerRes.binding?.id);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
