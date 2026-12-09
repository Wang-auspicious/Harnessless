import type {LocalCliId} from '../main/providers/local-cli-discovery.ts';
import {
  DEFAULT_CLI_PERMISSION_MODE,
  normalizeCliPermissionMode,
  type CliPermissionMode,
} from './cli-permission-mode.ts';

export interface CliPermissionModeSupport {
  readonly modes: readonly CliPermissionMode[];
}

export interface CliNativePermissionOption {
  readonly mode: CliPermissionMode;
  readonly nativeName: string;
  readonly flagHint: string;
  readonly descZh: string;
  readonly descEn: string;
  readonly isDefault?: boolean;
}

const CLAUDE_CHAT_PERMISSION_MODES: CliPermissionModeSupport = {
  modes: ['ask', 'plan', 'accept-edits', 'dont-ask', 'auto', 'full-access'],
};

const AGY_CHAT_PERMISSION_MODES: CliPermissionModeSupport = {
  modes: ['ask', 'plan', 'accept-edits', 'auto', 'full-access'],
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
 * Canonical per-CLI permission mode matrix; `pi` never raises interactive
 * approval popups (`chatAsksNoApprovals('pi') === true`) while still offering
 * native `full-access` vs `--tools read,grep,find,ls` (`read-only`) switching.
 */
const CLI_PERMISSION_MODES_BY_CLI: Record<
  LocalCliId,
  CliPermissionModeSupport | null
> = {
  claude: CLAUDE_CHAT_PERMISSION_MODES,
  codex: CODEX_CHAT_PERMISSION_MODES,
  agy: AGY_CHAT_PERMISSION_MODES,
  pi: SIMPLE_CLI_PERMISSION_MODES,
  gemini: SIMPLE_CLI_PERMISSION_MODES,
  cursor: SIMPLE_CLI_PERMISSION_MODES,
  opencode: SIMPLE_CLI_PERMISSION_MODES,
  kimi: ASK_AUTO_FULL_PERMISSION_MODES,
  hermes: EDIT_ACCEPTING_PERMISSION_MODES,
};

/**
 * Native CLI mode descriptors shown verbatim in the composer permission picker.
 * Ordered most-permissive (default) first for quick visual scanning.
 */
const CLI_NATIVE_PERMISSION_OPTIONS: Record<
  LocalCliId,
  readonly CliNativePermissionOption[]
> = {
  claude: [
    {
      mode: 'full-access',
      nativeName: 'bypassPermissions',
      flagHint: '--dangerously-skip-permissions',
      descZh: '跳过全部权限确认，直接执行所有工具与命令',
      descEn: 'Bypass all permission checks and run tools directly',
      isDefault: true,
    },
    {
      mode: 'auto',
      nativeName: 'auto',
      flagHint: '--permission-mode auto',
      descZh: '自动评估安全操作，仅对高风险动作询问',
      descEn: 'Auto-approve safe operations, ask on risky ones',
    },
    {
      mode: 'accept-edits',
      nativeName: 'acceptEdits',
      flagHint: '--permission-mode acceptEdits',
      descZh: '自动应用文件编辑，执行命令前确认',
      descEn: 'Auto-accept file edits, prompt before shell commands',
    },
    {
      mode: 'dont-ask',
      nativeName: 'dontAsk',
      flagHint: '--permission-mode dontAsk',
      descZh: '免弹窗模式：未预先放行的工具静默拒绝',
      descEn: 'Never prompt; deny tools that are not pre-allowed',
    },
    {
      mode: 'plan',
      nativeName: 'plan',
      flagHint: '--permission-mode plan',
      descZh: '只读规划模式，仅分析与制定方案不改文件',
      descEn: 'Read-only planning mode without editing files',
    },
    {
      mode: 'ask',
      nativeName: 'default',
      flagHint: '--permission-mode default',
      descZh: '标准交互确认模式，写入或执行前逐项询问',
      descEn: 'Standard mode prompting before edits and commands',
    },
  ],
  codex: [
    {
      mode: 'full-access',
      nativeName: 'danger-full-access',
      flagHint: '--dangerously-bypass-approvals-and-sandbox',
      descZh: '无沙箱免审批，直接读写与执行命令',
      descEn: 'No sandbox and never ask for approval',
      isDefault: true,
    },
    {
      mode: 'auto',
      nativeName: 'workspace-write',
      flagHint: '-s workspace-write -a on-request',
      descZh: '工作区可写沙箱并自动审查审批请求',
      descEn: 'Workspace-write sandbox with automatic approval review',
    },
    {
      mode: 'ask',
      nativeName: 'read-only',
      flagHint: '-s read-only -a on-request',
      descZh: '只读沙箱，修改与高风险操作需人工批准',
      descEn: 'Read-only sandbox with manual approval on request',
    },
  ],
  agy: [
    {
      mode: 'full-access',
      nativeName: 'bypassPermissions',
      flagHint: '--dangerously-skip-permissions',
      descZh: '自动批准所有工具权限请求，无需弹窗',
      descEn: 'Auto-approve all tool permission requests without prompting',
      isDefault: true,
    },
    {
      mode: 'auto',
      nativeName: 'auto',
      flagHint: '--mode auto',
      descZh: 'AGY 自动执行模式',
      descEn: 'AGY auto execution mode',
    },
    {
      mode: 'accept-edits',
      nativeName: 'accept-edits',
      flagHint: '--mode accept-edits',
      descZh: '自动接受文件修改，命令仍需确认',
      descEn: 'Automatically accept file edits, prompt for commands',
    },
    {
      mode: 'plan',
      nativeName: 'plan',
      flagHint: '--mode plan',
      descZh: '规划模式，只读分析并输出计划',
      descEn: 'Plan mode for read-only analysis and planning',
    },
    {
      mode: 'ask',
      nativeName: 'sandbox',
      flagHint: '--sandbox',
      descZh: '受限沙箱模式，启用终端限制与确认',
      descEn: 'Run in a sandbox with terminal restrictions enabled',
    },
  ],
  pi: [
    {
      mode: 'full-access',
      nativeName: 'full-access',
      flagHint: 'all native tools',
      descZh: 'Pi 原生全工具放行，无审批弹窗',
      descEn: 'Pi native full tool access without approval prompts',
      isDefault: true,
    },
    {
      mode: 'ask',
      nativeName: 'read-only',
      flagHint: '--tools read,grep,find,ls',
      descZh: '只读工具集，仅允许检索与读取源码',
      descEn: 'Read-only built-in tool allowlist (read, grep, find, ls)',
    },
  ],
  gemini: [
    {
      mode: 'full-access',
      nativeName: 'yolo',
      flagHint: '--yolo',
      descZh: '自动批准全部工具操作',
      descEn: 'Auto-approve all tool actions',
      isDefault: true,
    },
    {
      mode: 'ask',
      nativeName: 'default',
      flagHint: 'default',
      descZh: '标准确认模式',
      descEn: 'Default confirmation mode',
    },
  ],
  cursor: [
    {
      mode: 'full-access',
      nativeName: 'yolo',
      flagHint: '--yolo',
      descZh: '自动批准全部工具操作',
      descEn: 'Auto-approve all tool actions',
      isDefault: true,
    },
    {
      mode: 'ask',
      nativeName: 'default',
      flagHint: 'default',
      descZh: '标准确认模式',
      descEn: 'Default confirmation mode',
    },
  ],
  opencode: [
    {
      mode: 'full-access',
      nativeName: 'full-access',
      flagHint: 'auto allow',
      descZh: '自动放行全部工具调用',
      descEn: 'Automatically allow all tool calls',
      isDefault: true,
    },
    {
      mode: 'ask',
      nativeName: 'ask',
      flagHint: 'prompt',
      descZh: '工具调用前向你确认',
      descEn: 'Prompt before tool execution',
    },
  ],
  kimi: [
    {
      mode: 'full-access',
      nativeName: 'auto',
      flagHint: '--auto',
      descZh: '完全自动执行全部工具',
      descEn: 'Full automatic tool execution',
      isDefault: true,
    },
    {
      mode: 'auto',
      nativeName: 'yolo',
      flagHint: '--yolo',
      descZh: '快速自动放行模式',
      descEn: 'Fast yolo auto-approve mode',
    },
    {
      mode: 'ask',
      nativeName: 'default',
      flagHint: 'default',
      descZh: '标准确认模式',
      descEn: 'Standard confirmation mode',
    },
  ],
  hermes: [
    {
      mode: 'full-access',
      nativeName: 'yolo',
      flagHint: '--yolo',
      descZh: '完全免确认模式',
      descEn: 'Full auto-approve mode',
      isDefault: true,
    },
    {
      mode: 'accept-edits',
      nativeName: 'workspace_session',
      flagHint: 'workspace_session',
      descZh: '工作区会话内自动接受编辑',
      descEn: 'Accept workspace edits within session',
    },
    {
      mode: 'ask',
      nativeName: 'ask',
      flagHint: 'ask',
      descZh: '每次操作前询问',
      descEn: 'Ask before actions',
    },
  ],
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
    plan: ['--permission-mode', 'plan'],
    'accept-edits': ['--permission-mode', 'acceptEdits'],
    'dont-ask': ['--permission-mode', 'dontAsk'],
    auto: ['--permission-mode', 'auto'],
    'full-access': ['--dangerously-skip-permissions'],
  },
  agy: {
    ask: ['--sandbox'],
    plan: ['--mode', 'plan'],
    'accept-edits': ['--mode', 'accept-edits'],
    auto: ['--mode', 'auto'],
    'full-access': ['--dangerously-skip-permissions'],
  },
  pi: {
    ask: ['--tools', 'read,grep,find,ls'],
    'full-access': [],
  },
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
 * Maps canonical `CliPermissionMode` to Claude CLI's exact native
 * `--permission-mode` / `set_permission_mode` wire identifier.
 */
export function claudeNativePermissionMode(mode: CliPermissionMode): string {
  switch (mode) {
    case 'full-access':
      return 'bypassPermissions';
    case 'auto':
      return 'auto';
    case 'accept-edits':
      return 'acceptEdits';
    case 'dont-ask':
      return 'dontAsk';
    case 'plan':
      return 'plan';
    case 'ask':
      return 'default';
  }
}

/**
 * Returns the exact native permission mode list for `cliId` (default first).
 */
export function cliNativePermissionOptions(
  cliId?: string | null,
): readonly CliNativePermissionOption[] {
  const normalized =
    cliId === 'claude-code'
      ? 'claude'
      : cliId === 'gemini-cli'
        ? 'gemini'
        : cliId;
  if (normalized && isKnownCliId(normalized)) {
    return CLI_NATIVE_PERMISSION_OPTIONS[normalized];
  }
  return [];
}

/**
 * Supported permission modes for `cliId`, or `null` when unknown.
 */
export function agentChatPermissionModes(
  cliId: string,
): CliPermissionModeSupport | null {
  return isKnownCliId(cliId) ? CLI_PERMISSION_MODES_BY_CLI[cliId] : null;
}

export function chatAsksNoApprovals(cliId: string): boolean {
  return cliId === 'pi';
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
