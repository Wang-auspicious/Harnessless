import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {
  GitWorktreeManager,
  verifyWorktreeSetupHookTrust,
} from '../../src/main/git/git-worktree.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {
  extractOversizedJsonRpcEnvelope,
  jsonStructureExceedsMaxDepth,
  NdjsonLineFramer,
} from '../../src/main/providers/jsonl-rpc-transport.ts';
import {
  ChildProcessRegistry,
  ProcessGrowthCircuitBreaker,
} from '../../src/main/providers/process-growth-breaker.ts';

test('ProcessGrowthCircuitBreaker trips on spawn burst and recovers after cooldown', () => {
  const breaker = new ProcessGrowthCircuitBreaker({
    maxSpawnsInWindow: 4,
    windowMs: 1_000,
    cooldownMs: 2_000,
  });

  for (let i = 0; i < 4; i += 1) {
    breaker.recordSpawn('git', 10_000 + i * 10);
  }
  assert.equal(breaker.delayForHeadroom(10_050), 961);
  assert.equal(breaker.delayForHeadroom(11_011), 0);
  assert.throws(
    () => breaker.recordSpawn('git', 10_050),
    /Process growth circuit breaker tripped/,
  );
  assert.equal(breaker.snapshot(10_500).state, 'open');
  assert.equal(breaker.delayForHeadroom(10_500), 0);

  // Cooldown active: rejects immediately.
  assert.throws(
    () => breaker.recordSpawn('git', 11_000),
    /Process growth circuit breaker open/,
  );

  // Cooldown expired: allows spawns again.
  breaker.recordSpawn('git', 12_500);
  assert.equal(breaker.snapshot(12_500).state, 'closed');
});

test('ChildProcessRegistry skips PID whose live image mismatches hint and protects host/parent PIDs', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-pid-reg-'));
  const registryPath = join(scratch, 'active-child-pids.json');
  try {
    writeFileSync(
      registryPath,
      JSON.stringify([
        {
          pid: process.pid,
          imageHint: 'node',
          label: 'self-pid-must-never-be-killed',
          startedAt: new Date().toISOString(),
        },
        {
          pid: 999_991,
          imageHint: 'codex',
          label: 'reused-unrelated-pid',
          startedAt: new Date().toISOString(),
        },
      ]),
      'utf8',
    );
    const registry = new ChildProcessRegistry(registryPath);
    const reaped = await registry.reapOrphansFromDisk(() => 'explorer');
    assert.equal(reaped, 0);
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
});

test('NdjsonLineFramer blocks deeply nested JSON bombs and extracts JSON-RPC envelopes from oversized lines', () => {
  assert.equal(jsonStructureExceedsMaxDepth('{"a":{"b":1}}', 4), false);
  assert.equal(jsonStructureExceedsMaxDepth('[[[[[[1]]]]]]', 4), true);

  const deepPrefix: string[] = [];
  const oversizedEnvelopes: Array<{
    id?: string | number;
    method?: string;
    type?: string;
  }> = [];
  const records: Record<string, unknown>[] = [];

  const framer = new NdjsonLineFramer({
    maxLineBytes: 200,
    prefixBytes: 160,
    maxJsonDepth: 10,
    onRecord: rec => records.push(rec),
    onDeepJsonLine: prefix => deepPrefix.push(prefix),
    onOversizedLine: info => {
      oversizedEnvelopes.push(extractOversizedJsonRpcEnvelope(info.prefix));
    },
  });

  const depthBomb = `${'{"x":'.repeat(14)}1${'}'.repeat(14)}\n`;
  const hugeRpc = `{"id":42,"result":{"blob":"${'Z'.repeat(512)}"}}\n`;
  framer.push(depthBomb);
  framer.push(hugeRpc);
  framer.push('{"id":43,"result":{"ok":true}}\n');
  framer.flush();

  assert.equal(deepPrefix.length, 1);
  assert.equal(oversizedEnvelopes.length, 1);
  assert.equal(oversizedEnvelopes[0]?.id, 42);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.id, 43);
});

test('GitWorktreeManager blocks removal of held or caller-cwd worktrees and verifies setup hook sha256', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'harnessless-wt-guard-'));
  try {
    const runner = new SandboxProcessRunner();
    const manager = new GitWorktreeManager(runner);
    const unregister = manager.registerRemovalHoldChecker(wtPath =>
      wtPath.includes('active-wt') ? 'Held by live CLI session' : null,
    );

    await assert.rejects(
      () =>
        manager.removeWorktreeSafe({
          repoPath: join(scratch, 'repo'),
          worktreePath: process.cwd(),
        }),
      /caller-cwd/,
    );

    await assert.rejects(
      () =>
        manager.removeWorktreeSafe({
          repoPath: join(scratch, 'repo'),
          worktreePath: join(scratch, 'active-wt'),
        }),
      /Held by live CLI session/,
    );
    unregister();

    const hookPath = join(scratch, 'setup.ps1');
    const scriptBody = 'Write-Output "safe setup"\n';
    writeFileSync(hookPath, scriptBody, 'utf8');
    const digest = createHash('sha256').update(scriptBody).digest('hex');

    assert.equal(verifyWorktreeSetupHookTrust(hookPath, []).trusted, false);
    assert.equal(
      verifyWorktreeSetupHookTrust(hookPath, ['0'.repeat(64)]).trusted,
      false,
    );
    assert.equal(
      verifyWorktreeSetupHookTrust(hookPath, [digest]).trusted,
      true,
    );
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
});
