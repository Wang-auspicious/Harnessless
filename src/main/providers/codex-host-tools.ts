// These settings apply to a single app-server process and its native thread.
export const restrictedCodexArgs = [
  'shell_tool',
  'unified_exec',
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
].flatMap(feature => ['--disable', feature]);

export function restrictedCodexThread(
  servers: unknown,
  hostTools: boolean,
  resume: boolean,
  scopedWorktree = false,
) {
  if (
    servers !== undefined &&
    servers !== null &&
    (typeof servers !== 'object' || Array.isArray(servers))
  )
    throw new Error('Could not inspect the Codex MCP configuration.');
  const config: Record<string, unknown> = {
    web_search: 'disabled',
    project_doc_max_bytes: 0,
    'skills.config': [],
    'features.memories': false,
  };
  if (scopedWorktree) {
    config['sandbox_workspace_write.writable_roots'] = [];
    config['sandbox_workspace_write.network_access'] = false;
    config['sandbox_workspace_write.exclude_tmpdir_env_var'] = true;
    config['sandbox_workspace_write.exclude_slash_tmp'] = true;
  }
  for (const name of Object.keys(servers ?? {})) {
    if (hostTools && name === 'harnessless') continue;
    if (!/^[\w-]+$/.test(name))
      throw new Error('Unsupported Codex MCP server name.');
    config['mcp_servers.' + name + '.enabled'] = false;
  }
  return {
    sandbox: scopedWorktree ? 'workspace-write' : 'read-only',
    approvalPolicy: hostTools ? 'on-request' : 'never',
    ...(resume
      ? {}
      : {
          allowProviderModelFallback: false,
          ...(scopedWorktree ? {} : {environments: []}),
          selectedCapabilityRoots: [],
          dynamicTools: [],
        }),
    config,
  };
}
