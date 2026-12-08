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
  for (const name of Object.keys(servers ?? {})) {
    if (hostTools && name === 'harnessless') continue;
    if (!/^[\w-]+$/.test(name))
      throw new Error('Unsupported Codex MCP server name.');
    config['mcp_servers.' + name + '.enabled'] = false;
  }
  return {
    sandbox: 'read-only',
    approvalPolicy: hostTools ? 'on-request' : 'never',
    ...(resume
      ? {}
      : {
          allowProviderModelFallback: false,
          environments: [],
          selectedCapabilityRoots: [],
          dynamicTools: [],
        }),
    config,
  };
}
