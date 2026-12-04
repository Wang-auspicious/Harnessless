import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';

test('BotWorkspaceStore syncs CLAUDE.md, bot.json, skills on disk, homePath, whoCanAsk, notifications, and look/tidy runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-lifecycle-sync-'));
  try {
    const store = new BotWorkspaceStore(dir);
    const created = store.create('architect-lead', {
      name: 'Release Steward',
      primaryCli: 'claude',
      fallbackCli: 'pi',
      model: 'claude-sonnet-4-6',
      vendorBrand: 'anthropic',
      maxConcurrency: 2,
      skillIds: ['code-review'],
      whoCanAsk: 'team_and_bots',
      notifications: {needsYou: true, completed: true, stale: false},
    });

    assert.ok(created.homePath && existsSync(created.homePath));
    assert.equal(
      readFileSync(join(created.homePath, 'CLAUDE.md'), 'utf8'),
      '@AGENTS.md\n',
    );
    const botJson = JSON.parse(
      readFileSync(join(created.homePath, 'bot.json'), 'utf8'),
    );
    assert.equal(botJson.id, created.id);
    assert.equal(botJson.agent, 'claude');
    assert.equal(botJson.whoCanAsk, 'team_and_bots');
    assert.equal(
      existsSync(join(created.homePath, 'skills', 'code-review', 'SKILL.md')),
      true,
    );

    const updated = store.update(created.id, {
      name: 'Release Coordinator',
      skillIds: ['test-triage'],
      whoCanAsk: 'only_you',
    });
    assert.equal(updated.name, 'Release Coordinator');
    assert.equal(
      existsSync(join(created.homePath, 'skills', 'code-review', 'SKILL.md')),
      false,
    );
    assert.equal(
      existsSync(join(created.homePath, 'skills', 'test-triage', 'SKILL.md')),
      true,
    );

    const looked = store.runLookNow(created.id);
    assert.ok(looked.lookAround?.lastRunAt);
    assert.equal(looked.lookAround?.lastStatus, 'ok');

    const tidied = store.runTidyNow(created.id);
    assert.ok(tidied.tidyUp?.lastRunAt);
    assert.equal(tidied.tidyUp?.lastStatus, 'ok');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
