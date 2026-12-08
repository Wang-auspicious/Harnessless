import type {LocalCliId} from '../main/providers/local-cli-discovery.ts';
import {
  DEFAULT_CLI_PERMISSION_MODE,
  normalizeCliPermissionMode,
  type CliPermissionMode,
} from './cli-permission-mode.ts';

export interface CliPermissionModeSupport {
  readonly modes: readonly CliPermissionMode[];
}

const CLAUDE_CHAT_PERMISSION_MODES: CliPermissionModeSupport = {
  modes: ['ask', 'accept-edits', 'auto', 'full-access'],
};

const CODEX_CHAT_PERMISSION_MODES: CliPermissionModeSupport = {
  modes: ['ask', 'auto', 'full-access'],
};

const SIMPLE_CLI_PERMISSION_MODES: CliPermissionModeSupport = {
  modes: ['ask', 'full-access'],
};

const ASK_AUTO_FULL_PERMISSION_MODES: CliPermissionModeSupport = {
  modes: ['ask', 'auto', 'full-access'],
};

const EDIT_ACCEPTING_PERMISSION_MODES: CliPermissionModeSupport = {
  modes: ['ask', 'accept-edits', 'full-access'],
};

/**
 * Canonical per-CLI permission mode matrix; `null` indicates the CLI runs
 * natively with full tool access and has no interactive approval gating.
 */
const CLI_PERMISSION_MODES_BY_CLI: Record<
  LocalCliId,
  CliPermissionModeSupport | null
> = {
  claude: CLAUDE_CHAT_PERMISSION_MODES,
  codex: CODEX_CHAT_PERMISSION_MODES,
  agy: CLAUDE_CHAT_PERMISSION_MODES,
  pi: null,
  gemini: SIMPLE_CLI_PERMISSION_MODES,
  cursor: SIMPLE_CLI_PERMISSION_MODES,
  opencode: SIMPLE_CLI_PERMISSION_MODES,
  kimi: ASK_AUTO_FULL_PERMISSION_MODES,
  hermes: EDIT_ACCEPTING_PERMISSION_MODES,
};

/**
 * Single authoritative lookup table mapping each CLI and permission mode to
 * native CLI launch flags.
 */
const CLI_PERMISSION_ARGS_BY_CLI: Record<
  LocalCliId,
  Partial<Record<CliPermissionMode, readonly string[]>>
> = {
  codex: {
    ask: [
      '-a',
      'on-request',
      '-s',
      'read-only',
      '-c',
      'approvals_reviewer="user"',
    ],
    auto: [
      '-a',
      'on-request',
      '-s',
      'workspace-write',
      '-c',
      'approvals_reviewer="auto_review"',
    ],
    'full-access': ['--dangerously-bypass-approvals-and-sandbox'],
  },
  claude: {
    ask: ['--permission-prompt-tool', 'stdio'],
    'accept-edits': ['--permission-mode', 'acceptEdits'],
    auto: ['--permission-mode', 'auto'],
    'full-access': ['--dangerously-skip-permissions'],
  },
  agy: {
    ask: ['--sandbox'],
    'accept-edits': ['--mode', 'accept-edits'],
    auto: ['--mode', 'auto'],
    'full-access': ['--dangerously-skip-permissions'],
  },
  pi: {},
  gemini: {
    ask: [],
    'full-access': ['--yolo'],
  },
  cursor: {
    ask: [],
    'full-access': ['--yolo'],
  },
  opencode: {
    ask: [],
    'full-access': [],
  },
  kimi: {
    ask: [],
    auto: ['--yolo'],
    'full-access': ['--auto'],
  },
  hermes: {
    ask: [],
    'accept-edits': [],
    'full-access': ['--yolo'],
  },
};

const CLI_MCP_ISOLATION_ARGS: Partial<Record<LocalCliId, readonly string[]>> = {
  claude: ['--strict-mcp-config'],
  pi: ['--no-extensions'],
};

function isKnownCliId(cliId: string): cliId is LocalCliId {
  return Object.prototype.hasOwnProperty.call(
    CLI_PERMISSION_MODES_BY_CLI,
    cliId,
  );
}

/**
 * Supported permission modes for `cliId`, or `null` when the CLI is natively
 * approval-free (such as `pi`).
 */
export function agentChatPermissionModes(
  cliId: string,
): CliPermissionModeSupport | null {
  return isKnownCliId(cliId) ? CLI_PERMISSION_MODES_BY_CLI[cliId] : null;
}

export function chatAsksNoApprovals(cliId: string): boolean {
  return isKnownCliId(cliId) && CLI_PERMISSION_MODES_BY_CLI[cliId] === null;
}

/**
 * Clamp a desired permission mode to the subset supported by the target CLI;
 * unsupported or invalid inputs fail safe to `'ask'`.
 */
export function savedChatPermissionMode(
  support: CliPermissionModeSupport,
  intent: unknown,
): CliPermissionMode {
  const normalized = normalizeCliPermissionMode(intent);
  return support.modes.find(mode => mode === normalized) ?? 'ask';
}

/**
 * Effective permission mode for `cliId`: approval-free CLIs resolve to
 * `'full-access'`; configurable CLIs clamp unsupported modes to `'ask'`.
 */
export function resolveCliPermissionMode(
  cliId: string,
  intent: unknown = DEFAULT_CLI_PERMISSION_MODE,
): CliPermissionMode {
  const support = agentChatPermissionModes(cliId);
  if (!support) {
    return chatAsksNoApprovals(cliId) ? 'full-access' : 'ask';
  }
  return savedChatPermissionMode(support, intent);
}

/**
 * Native CLI launch flags for `(cliId, mode)` looked up directly from the
 * capability table.
 */
export function cliPermissionLaunchArgs(
  cliId: string,
  intent: unknown = DEFAULT_CLI_PERMISSION_MODE,
): readonly string[] {
  if (!isKnownCliId(cliId)) {
    return [];
  }
  const support = CLI_PERMISSION_MODES_BY_CLI[cliId];
  if (!support) {
    return [];
  }
  const effective = savedChatPermissionMode(support, intent);
  return [...(CLI_PERMISSION_ARGS_BY_CLI[cliId][effective] ?? [])];
}

/**
 * Native CLI isolation flags when `inheritExternalMcp` is `false`.
 */
export function cliMcpIsolationArgs(
  cliId: string,
  inheritExternalMcp: boolean,
): readonly string[] {
  if (inheritExternalMcp || !isKnownCliId(cliId)) {
    return [];
  }
  return [...(CLI_MCP_ISOLATION_ARGS[cliId] ?? [])];
}
