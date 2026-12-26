import {
  DEFAULT_CLI_PERMISSION_MODE,
  type CliPermissionMode,
} from '../../shared/cli-permission-mode.ts';
import {
  codexStructuredPermissionPolicy,
  type CodexApprovalsReviewer,
} from '../../shared/codex-permission-policy.ts';

const RESTRICTED_CODEX_FEATURES = [
  'apps',
  'plugins',
  'hooks',
  'multi_agent',
  'multi_agent_v2',
  'browser_use',
  'computer_use',
  'image_generation',
  'standalone_web_search',
  'view_image',
  'memories',
  'skill_mcp_dependency_install',
];

export function restrictedCodexLaunchArgs(allowScopedShell: boolean): string[] {
  return [
    ...['shell_tool', 'unified_exec'].flatMap(feature => [
      allowScopedShell ? '--enable' : '--disable',
      feature,
    ]),
    ...RESTRICTED_CODEX_FEATURES.flatMap(feature => ['--disable', feature]),
  ];
}

export {codexThreadHasActiveWriter} from '../../shared/turn-notice-classifier.ts';

export interface BuildCodexThreadConfigInput {
  readonly permissionMode?: CliPermissionMode;
  readonly inheritExternalMcp?: boolean;
  readonly servers?: unknown;
  readonly hostTools?: boolean;
  readonly hostToolsOnly?: boolean;
  readonly strictToolFree?: boolean;
  readonly scopedWorktree?: boolean;
  readonly readOnly?: boolean;
  readonly resume?: boolean;
  readonly ephemeral?: boolean;
  readonly persistSession?: boolean;
}

export interface CodexThreadOpenConfig {
  readonly sandbox: 'danger-full-access' | 'workspace-write' | 'read-only';
  readonly approvalPolicy: 'never' | 'on-request';
  readonly approvalsReviewer?: CodexApprovalsReviewer;
  readonly ephemeral?: boolean;
  readonly allowProviderModelFallback?: false;
  readonly environments?: readonly [];
  readonly selectedCapabilityRoots?: readonly [];
  readonly dynamicTools?: readonly [];
  readonly config?: Readonly<Record<string, unknown>>;
}

/**
 * Builds `thread/start` and `thread/resume` parameters from the unified
 * permission policy while enforcing read-only sandboxing for read-only tasks
 * and optional isolation of third-party local MCP servers.
 */
export function buildCodexThreadOpenConfig(
  input: BuildCodexThreadConfigInput,
): CodexThreadOpenConfig {
  const effectiveMode = input.permissionMode ?? DEFAULT_CLI_PERMISSION_MODE;
  const policy = codexStructuredPermissionPolicy(effectiveMode);

  let sandbox = policy.sandbox;
  let approvalPolicy = policy.approvalPolicy;
  let approvalsReviewer: CodexApprovalsReviewer | undefined =
    'approvalsReviewer' in policy ? policy.approvalsReviewer : undefined;

  if (input.strictToolFree || (input.scopedWorktree && input.readOnly)) {
    sandbox = 'read-only';
    approvalPolicy = 'never';
    approvalsReviewer = undefined;
  } else if (input.readOnly) {
    sandbox = 'read-only';
  } else if (input.scopedWorktree) {
    sandbox = 'workspace-write';
    if (effectiveMode === 'ask') {
      approvalPolicy = 'on-request';
      approvalsReviewer = 'user';
    } else if (effectiveMode === 'auto') {
      approvalPolicy = 'on-request';
      approvalsReviewer = 'auto_review';
    } else {
      approvalPolicy = 'never';
      approvalsReviewer = undefined;
    }
  }

  const config: Record<string, unknown> = {};
  // Native memories are shared across repositories. The host supplies scoped recall.
  if (
    input.hostTools ||
    input.hostToolsOnly ||
    input.strictToolFree ||
    input.scopedWorktree
  ) {
    config['memories.use_memories'] = false;
    config['memories.generate_memories'] = false;
  }
  if (input.hostToolsOnly || input.strictToolFree || input.scopedWorktree) {
    config['web_search'] = 'disabled';
    config['project_doc_max_bytes'] = 0;
    config['skills.config'] = [];
    config['features.memories'] = false;
  }
  if (input.scopedWorktree) {
    config['sandbox_workspace_write.writable_roots'] = [];
    config['sandbox_workspace_write.network_access'] = false;
    config['sandbox_workspace_write.exclude_tmpdir_env_var'] = true;
    config['sandbox_workspace_write.exclude_slash_tmp'] = true;
  }

  if (!input.inheritExternalMcp) {
    if (
      input.servers !== undefined &&
      input.servers !== null &&
      (typeof input.servers !== 'object' || Array.isArray(input.servers))
    ) {
      throw new Error('Could not inspect the Codex MCP configuration.');
    }
    for (const name of Object.keys(input.servers ?? {})) {
      if (input.hostTools && name === 'harnessless') continue;
      if (!/^[\w-]+$/.test(name)) {
        throw new Error('Unsupported Codex MCP server name.');
      }
      config[`mcp_servers.${name}.enabled`] = false;
    }
  }

  return {
    sandbox,
    approvalPolicy,
    ...(approvalsReviewer ? {approvalsReviewer} : {}),
    ...(input.resume
      ? {}
      : {
          ephemeral: Boolean(
            input.ephemeral ||
            input.strictToolFree ||
            input.persistSession === false,
          ),
          allowProviderModelFallback: false as const,
          ...(input.hostToolsOnly || input.strictToolFree
            ? {
                ...(input.scopedWorktree ? {} : {environments: [] as const}),
                selectedCapabilityRoots: [] as const,
                dynamicTools: [] as const,
              }
            : {}),
        }),
    ...(Object.keys(config).length > 0 ? {config} : {}),
  };
}
