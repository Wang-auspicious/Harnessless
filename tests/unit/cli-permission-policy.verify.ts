import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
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
  cliMcpIsolationArgs,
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
      'accept-edits',
      'auto',
      'full-access',
    ]);
    assert.equal(isCliPermissionMode('full-access'), true);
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
      'accept-edits',
      'auto',
      'full-access',
    ]);
    assert.deepEqual(agentChatPermissionModes('agy')?.modes, [
      'ask',
      'accept-edits',
      'auto',
      'full-access',
    ]);
    assert.equal(agentChatPermissionModes('pi'), null);
    assert.equal(chatAsksNoApprovals('pi'), true);
    assert.equal(chatAsksNoApprovals('codex'), false);
    assert.equal(resolveCliPermissionMode('pi', 'ask'), 'full-access');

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
    assert.deepEqual(cliPermissionLaunchArgs('agy', 'ask'), ['--sandbox']);

    assert.deepEqual(cliPermissionLaunchArgs('pi', 'ask'), []);
    assert.deepEqual(cliPermissionLaunchArgs('pi', 'full-access'), []);

    assert.deepEqual(cliMcpIsolationArgs('claude', false), [
      '--strict-mcp-config',
    ]);
    assert.deepEqual(cliMcpIsolationArgs('claude', true), []);
    assert.deepEqual(cliMcpIsolationArgs('pi', false), ['--no-extensions']);
    assert.deepEqual(cliMcpIsolationArgs('pi', true), []);
  });
});
