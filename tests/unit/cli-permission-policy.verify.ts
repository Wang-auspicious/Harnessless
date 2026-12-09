import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  buildPersistentIdentity,
  type PersistentCliHandle,
  type PersistentCliLaunchSpec,
} from '../../src/main/session/persistent-cli/persistent-cli-types.ts';
import {
  CLI_PERMISSION_MODES,
  DEFAULT_CLI_PERMISSION_MODE,
  isCliPermissionMode,
  normalizeCliPermissionMode,
  resolveSessionCliPermissionMode,
} from '../../src/shared/cli-permission-mode.ts';
import {
  agentChatPermissionModes,
  chatAsksNoApprovals,
  claudeNativePermissionMode,
  cliMcpIsolationArgs,
  cliNativePermissionOptions,
  cliPermissionLaunchArgs,
  resolveCliPermissionMode,
  savedChatPermissionMode,
} from '../../src/shared/cli-permission-support.ts';
import {codexStructuredPermissionPolicy} from '../../src/shared/codex-permission-policy.ts';

describe('shared CLI permission mode & policy', () => {
  it('defaults new sessions to full-access and fails safe on invalid input', () => {
    assert.equal(DEFAULT_CLI_PERMISSION_MODE, 'full-access');
    assert.deepEqual(CLI_PERMISSION_MODES, [
      'ask',
      'plan',
      'accept-edits',
      'dont-ask',
      'auto',
      'full-access',
    ]);
    assert.equal(isCliPermissionMode('full-access'), true);
    assert.equal(isCliPermissionMode('plan'), true);
    assert.equal(isCliPermissionMode('dont-ask'), true);
    assert.equal(isCliPermissionMode('yolo'), false);
    assert.equal(normalizeCliPermissionMode('auto'), 'auto');
    assert.equal(normalizeCliPermissionMode('yolo'), 'ask');
    assert.equal(normalizeCliPermissionMode(undefined), 'ask');
    assert.equal(normalizeCliPermissionMode(null), 'ask');
    assert.equal(normalizeCliPermissionMode(123), 'ask');
    assert.equal(resolveSessionCliPermissionMode(undefined), 'full-access');
    assert.equal(resolveSessionCliPermissionMode(''), 'full-access');
    assert.equal(resolveSessionCliPermissionMode('auto'), 'auto');
    assert.equal(resolveSessionCliPermissionMode('invalid'), 'ask');
  });

  it('exposes the exact permission capability matrix per CLI', () => {
    assert.deepEqual(agentChatPermissionModes('codex')?.modes, [
      'ask',
      'auto',
      'full-access',
    ]);
    assert.deepEqual(agentChatPermissionModes('claude')?.modes, [
      'ask',
      'plan',
      'accept-edits',
      'dont-ask',
      'auto',
      'full-access',
    ]);
    assert.deepEqual(agentChatPermissionModes('agy')?.modes, [
      'ask',
      'plan',
      'accept-edits',
      'auto',
      'full-access',
    ]);
    assert.deepEqual(agentChatPermissionModes('pi')?.modes, [
      'ask',
      'full-access',
    ]);
    assert.equal(chatAsksNoApprovals('pi'), true);
    assert.equal(chatAsksNoApprovals('codex'), false);
    assert.equal(resolveCliPermissionMode('pi', 'full-access'), 'full-access');
    assert.equal(resolveCliPermissionMode('pi', 'ask'), 'ask');

    assert.deepEqual(
      cliNativePermissionOptions('claude').map(o => o.nativeName),
      [
        'bypassPermissions',
        'auto',
        'acceptEdits',
        'dontAsk',
        'plan',
        'default',
      ],
    );
    assert.deepEqual(
      cliNativePermissionOptions('codex').map(o => o.nativeName),
      ['danger-full-access', 'workspace-write', 'read-only'],
    );
    assert.deepEqual(
      cliNativePermissionOptions('agy').map(o => o.nativeName),
      ['bypassPermissions', 'auto', 'accept-edits', 'plan', 'sandbox'],
    );
    assert.deepEqual(
      cliNativePermissionOptions('pi').map(o => o.nativeName),
      ['full-access', 'read-only'],
    );
    assert.equal(
      claudeNativePermissionMode('full-access'),
      'bypassPermissions',
    );
    assert.equal(claudeNativePermissionMode('dont-ask'), 'dontAsk');
    assert.equal(claudeNativePermissionMode('plan'), 'plan');

    const codexSupport = agentChatPermissionModes('codex')!;
    assert.equal(savedChatPermissionMode(codexSupport, 'accept-edits'), 'ask');
    assert.equal(savedChatPermissionMode(codexSupport, 'bogus'), 'ask');
    assert.equal(
      savedChatPermissionMode(codexSupport, 'full-access'),
      'full-access',
    );
  });

  it('maps Codex structured permission policy across all three modes and safe fallback', () => {
    assert.deepEqual(codexStructuredPermissionPolicy('full-access'), {
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
    });
    assert.deepEqual(codexStructuredPermissionPolicy('auto'), {
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      approvalsReviewer: 'auto_review',
    });
    assert.deepEqual(codexStructuredPermissionPolicy('ask'), {
      approvalPolicy: 'on-request',
      sandbox: 'read-only',
      approvalsReviewer: 'user',
    });
    assert.deepEqual(codexStructuredPermissionPolicy('accept-edits'), {
      approvalPolicy: 'on-request',
      sandbox: 'read-only',
      approvalsReviewer: 'user',
    });
    assert.deepEqual(codexStructuredPermissionPolicy('unknown-mode'), {
      approvalPolicy: 'on-request',
      sandbox: 'read-only',
      approvalsReviewer: 'user',
    });
  });

  it('returns deterministic native CLI launch arguments and MCP isolation flags', () => {
    assert.deepEqual(cliPermissionLaunchArgs('claude', 'full-access'), [
      '--dangerously-skip-permissions',
    ]);
    assert.deepEqual(cliPermissionLaunchArgs('claude', 'auto'), [
      '--permission-mode',
      'auto',
    ]);
    assert.deepEqual(cliPermissionLaunchArgs('claude', 'accept-edits'), [
      '--permission-mode',
      'acceptEdits',
    ]);
    assert.deepEqual(cliPermissionLaunchArgs('claude', 'dont-ask'), [
      '--permission-mode',
      'dontAsk',
    ]);
    assert.deepEqual(cliPermissionLaunchArgs('claude', 'plan'), [
      '--permission-mode',
      'plan',
    ]);
    assert.deepEqual(cliPermissionLaunchArgs('claude', 'ask'), [
      '--permission-prompt-tool',
      'stdio',
    ]);

    assert.deepEqual(cliPermissionLaunchArgs('agy', 'full-access'), [
      '--dangerously-skip-permissions',
    ]);
    assert.deepEqual(cliPermissionLaunchArgs('agy', 'auto'), [
      '--mode',
      'auto',
    ]);
    assert.deepEqual(cliPermissionLaunchArgs('agy', 'accept-edits'), [
      '--mode',
      'accept-edits',
    ]);
    assert.deepEqual(cliPermissionLaunchArgs('agy', 'plan'), [
      '--mode',
      'plan',
    ]);
    assert.deepEqual(cliPermissionLaunchArgs('agy', 'ask'), ['--sandbox']);

    assert.deepEqual(cliPermissionLaunchArgs('pi', 'ask'), [
      '--tools',
      'read,grep,find,ls',
    ]);
    assert.deepEqual(cliPermissionLaunchArgs('pi', 'full-access'), []);

    assert.deepEqual(cliMcpIsolationArgs('claude', false), [
      '--strict-mcp-config',
    ]);
    assert.deepEqual(cliMcpIsolationArgs('claude', true), []);
    assert.deepEqual(cliMcpIsolationArgs('pi', false), ['--no-extensions']);
    assert.deepEqual(cliMcpIsolationArgs('pi', true), []);
  });

  it('persists session permissionMode and global inheritExternalMcp across restarts and invalidates pooled CLI handles on change', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hl-perm-persist-'));
    const dataDir = join(root, 'data');
    const projectDir = join(root, 'repo');
    mkdirSync(projectDir, {recursive: true});

    let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    let closedHandles = 0;
    try {
      const hub = runtime.store.createHub({
        name: 'perm-hub',
        rootPath: projectDir,
        description: '',
        permissionTier: 'supervised',
      });
      const repo = runtime.store.registerRepository({
        hubId: hub.id,
        name: 'perm-repo',
        localPath: projectDir,
        tier: 'service',
        verifyCommand: '',
        contractSummary: '',
        boundedContext: 'core',
      });
      const {session} = runtime.master.createProjectConversation(repo.id, 'en');
      assert.equal(session.permissionMode, 'full-access');
      assert.equal(runtime.master.getInheritExternalMcp(), false);
      assert.equal(
        (await runtime.master.getBootstrap()).inheritExternalMcp,
        false,
      );

      const pool = runtime.master.sessionRunner.persistentPool;
      const fakePool = new (
        pool.constructor as typeof import('../../src/main/session/persistent-cli/persistent-cli-pool.ts').PersistentCliPool
      )({
        createHandle: (spec: PersistentCliLaunchSpec): PersistentCliHandle => ({
          cliId: spec.cliId,
          key: spec.key,
          identity: buildPersistentIdentity(spec),
          capabilities: {rewind: true, fork: true, steer: true},
          isAlive: true,
          isRunning: false,
          lastUsedAt: Date.now(),
          runTurn: async () => ({
            ok: true,
            cliId: spec.cliId,
            model: 'mock',
            text: 'ok',
            stderr: '',
            durationMs: 1,
            exitCode: 0,
            timedOut: false,
          }),
          steer: async () => false,
          interrupt: async () => 'idle',
          close: async () => {
            closedHandles += 1;
          },
        }),
      });
      // Replace pool entries check using runtime's actual pool via acquire mock or test fakePool identity directly:
      const firstAcquire = await fakePool.acquire({
        spec: {
          key: `${session.id}::main`,
          cliId: 'codex',
          cwd: projectDir,
          permissionMode: 'full-access',
          inheritExternalMcp: false,
        },
        dataDir,
        sessionId: session.id,
        hostTools: [],
        onToolCall: async () => ({ok: true}),
      });
      assert.equal(firstAcquire.reused, false);
      const secondAcquire = await fakePool.acquire({
        spec: {
          key: `${session.id}::main`,
          cliId: 'codex',
          cwd: projectDir,
          permissionMode: 'ask',
          inheritExternalMcp: false,
        },
        dataDir,
        sessionId: session.id,
        hostTools: [],
        onToolCall: async () => ({ok: true}),
      });
      assert.equal(secondAcquire.reused, false);
      assert.equal(closedHandles, 1);

      const thirdAcquire = await fakePool.acquire({
        spec: {
          key: `${session.id}::main`,
          cliId: 'codex',
          cwd: projectDir,
          permissionMode: 'ask',
          inheritExternalMcp: true,
        },
        dataDir,
        sessionId: session.id,
        hostTools: [],
        onToolCall: async () => ({ok: true}),
      });
      assert.equal(thirdAcquire.reused, false);
      assert.equal(closedHandles, 2);

      assert.equal(await fakePool.invalidateBySessionPrefix(session.id), 1);
      assert.equal(closedHandles, 3);
      await fakePool.closeAll();

      const updated = await runtime.master.updateSessionPermissionMode(
        session.id,
        'ask',
      );
      assert.equal(updated.permissionMode, 'ask');
      assert.equal(await runtime.master.setInheritExternalMcp(true), true);

      await runtime.start();
      const apiHeaders = {
        Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
        'Content-Type': 'application/json',
      };
      const putPerm = await fetch(
        `${runtime.httpServer.apiBaseUrl}/api/v4/sessions/${encodeURIComponent(session.id)}/permission-mode`,
        {
          method: 'PUT',
          headers: apiHeaders,
          body: JSON.stringify({permissionMode: 'auto'}),
        },
      );
      assert.equal(putPerm.status, 200);
      const putPermBody = (await putPerm.json()) as {
        session: {permissionMode: string};
      };
      assert.equal(putPermBody.session.permissionMode, 'auto');

      const putMcp = await fetch(
        `${runtime.httpServer.apiBaseUrl}/api/v4/settings/cli-runtime`,
        {
          method: 'PUT',
          headers: apiHeaders,
          body: JSON.stringify({inheritExternalMcp: false}),
        },
      );
      assert.equal(putMcp.status, 200);
      assert.deepEqual(await putMcp.json(), {inheritExternalMcp: false});

      const patchBack = await fetch(
        `${runtime.httpServer.apiBaseUrl}/api/v4/sessions/${encodeURIComponent(session.id)}`,
        {
          method: 'PATCH',
          headers: apiHeaders,
          body: JSON.stringify({permissionMode: 'ask'}),
        },
      );
      assert.equal(patchBack.status, 200);

      await runtime.stop();
      runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
      const reloaded = runtime.store.v4.getSessionOrThrow(session.id);
      assert.equal(reloaded.permissionMode, 'ask');
      assert.equal(runtime.master.getInheritExternalMcp(), false);
      assert.equal(
        (await runtime.master.getBootstrap()).inheritExternalMcp,
        false,
      );
    } finally {
      await runtime.stop();
      rmSync(root, {recursive: true, force: true});
    }
  });
});
