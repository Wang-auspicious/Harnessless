import {readFileSync} from 'node:fs';
import type {ResolvedInputImage} from '../media/local-media-store.ts';
import {withToolDescriptionSchema} from '../../shared/tool-description-fields.ts';
import type {LocalCliId} from './local-cli-discovery.ts';

export interface HostControlToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export const HOST_CONTROL_TOOLS: readonly HostControlToolDefinition[] = [
  {
    name: 'start_session',
    description:
      'Spawn an isolated child session thread in its own worktree for a delegated engineering or research task.',
    inputSchema: withToolDescriptionSchema({
      type: 'object',
      properties: {
        title: {type: 'string'},
        prompt: {type: 'string'},
        fileScope: {type: 'array', items: {type: 'string'}},
        requiresApproval: {type: 'boolean'},
      },
      required: ['title', 'prompt'],
    }),
  },
  {
    name: 'turn_wrap_up',
    description:
      'Pause at a decision boundary with a concise summary and structured one-click continuation options for the user.',
    inputSchema: withToolDescriptionSchema({
      type: 'object',
      properties: {
        question: {type: 'string'},
        summary: {type: 'string'},
        options: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: {type: 'string'},
              label: {type: 'string'},
              prompt: {type: 'string'},
            },
            required: ['id', 'label'],
          },
        },
      },
      required: ['question'],
    }),
  },
  {
    name: 'list_background_tasks',
    description:
      'Inspect currently running or recently finished background commands and subagents in this session.',
    inputSchema: withToolDescriptionSchema({
      type: 'object',
      properties: {
        sessionId: {type: 'string'},
      },
    }),
  },
];

/**
 * Builds native CLI arguments to attach local disk image files without breaking
 * non-interactive execution across `pi`, `codex`, and `claude`.
 */
export function buildCliImageArgs(
  cliId: LocalCliId,
  images: readonly ResolvedInputImage[],
): {
  readonly extraArgs: readonly string[];
  readonly promptPrefix: string;
  readonly claudeContentBlocks: readonly Record<string, unknown>[];
} {
  if (!images.length) {
    return {extraArgs: [], promptPrefix: '', claudeContentBlocks: []};
  }

  if (cliId === 'pi') {
    return {
      extraArgs: images.map(img => `@${img.filePath}`),
      promptPrefix: '',
      claudeContentBlocks: [],
    };
  }

  if (cliId === 'codex') {
    const extraArgs: string[] = [];
    for (const img of images) {
      extraArgs.push('-i', img.filePath);
    }
    return {extraArgs, promptPrefix: '', claudeContentBlocks: []};
  }

  if (cliId === 'claude') {
    const blocks: Record<string, unknown>[] = [];
    for (const img of images) {
      try {
        const b64 = readFileSync(img.filePath).toString('base64');
        blocks.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: img.mimeType,
            data: b64,
          },
        });
      } catch {
        // Skip unreadable image rather than aborting the whole turn.
      }
    }
    const pathsHint = images
      .map(img => `[Attached image: ${img.fileName} -> ${img.filePath}]`)
      .join('\n');
    return {
      extraArgs: [],
      promptPrefix: pathsHint,
      claudeContentBlocks: blocks,
    };
  }

  const fallbackHint = images
    .map(img => `[Attached image file: ${img.fileName} at ${img.filePath}]`)
    .join('\n');
  return {
    extraArgs: [],
    promptPrefix: fallbackHint,
    claudeContentBlocks: [],
  };
}

export interface HostBridgeLaunchConfig {
  readonly daemonUrl: string;
  readonly sessionId: string;
  readonly bridgeScriptPath?: string;
  readonly claudeMcpConfigPath?: string;
  readonly token?: string;
}

/**
 * Generates native CLI flags to mount the Harnessless host control-plane bridge
 * without overriding any native coding tools.
 */
export function buildCliHostBridgeArgs(
  cliId: LocalCliId,
  config: HostBridgeLaunchConfig | undefined,
): readonly string[] {
  if (!config) return [];
  if (cliId === 'codex') {
    if (!config.bridgeScriptPath) return [];
    const bridgeArgs = [
      config.bridgeScriptPath,
      '--url',
      config.daemonUrl,
      '--session',
      config.sessionId,
      ...(config.token ? ['--token', config.token] : []),
    ];
    return [
      '-c',
      'mcp_servers.harnessless.command="node"',
      '-c',
      'mcp_servers.harnessless.tool_timeout_sec=1200',
      '-c',
      `mcp_servers.harnessless.args=${JSON.stringify(bridgeArgs)}`,
    ];
  }
  if (cliId === 'claude') {
    if (!config.claudeMcpConfigPath) return [];
    return ['--mcp-config', config.claudeMcpConfigPath];
  }
  if (cliId === 'pi') {
    if (!config.bridgeScriptPath) return [];
    return ['-e', config.bridgeScriptPath];
  }
  return [];
}

export interface HostControlRpcHandlers {
  readonly tools?: readonly HostControlToolDefinition[];
  readonly onToolCall?: (
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>;
  readonly onStartSession?: (
    args: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  readonly onTurnWrapUp?: (
    args: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  readonly onListBackgroundTasks?: (
    args: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
}

/**
 * Handles JSON-RPC 2.0 MCP requests (`initialize`, `tools/list`, `tools/call`)
 * against the running Harnessless host control-plane.
 */
export async function handleHostControlRpc(
  body: Record<string, unknown>,
  handlers: HostControlRpcHandlers,
): Promise<Record<string, unknown>> {
  const id = body.id ?? null;
  const method = typeof body.method === 'string' ? body.method : '';
  const params =
    body.params && typeof body.params === 'object'
      ? (body.params as Record<string, unknown>)
      : {};

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: {tools: {}},
        serverInfo: {name: 'harnessless-host-control', version: '1.0.0'},
      },
    };
  }

  if (method === 'notifications/initialized') {
    return {jsonrpc: '2.0', id, result: {}};
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {tools: handlers.tools ?? HOST_CONTROL_TOOLS},
    };
  }

  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name : '';
    const args =
      params.arguments && typeof params.arguments === 'object'
        ? (params.arguments as Record<string, unknown>)
        : {};
    if (handlers.onToolCall) {
      try {
        const result = await handlers.onToolCall(toolName, args);
        const text =
          typeof result === 'string' ? result : JSON.stringify(result ?? null);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{type: 'text', text}],
          },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{type: 'text', text: message}],
          },
        };
      }
    }
    let payload: Record<string, unknown>;
    if (toolName === 'start_session' && handlers.onStartSession) {
      payload = await handlers.onStartSession(args);
    } else if (toolName === 'turn_wrap_up' && handlers.onTurnWrapUp) {
      payload = await handlers.onTurnWrapUp(args);
    } else if (
      toolName === 'list_background_tasks' &&
      handlers.onListBackgroundTasks
    ) {
      payload = await handlers.onListBackgroundTasks(args);
    } else {
      return {
        jsonrpc: '2.0',
        id,
        error: {code: -32601, message: `Unknown host tool: ${toolName}`},
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{type: 'text', text: JSON.stringify(payload)}],
      },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: {code: -32601, message: `Unsupported MCP method: ${method}`},
  };
}
