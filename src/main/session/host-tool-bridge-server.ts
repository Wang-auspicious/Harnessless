import {randomBytes} from 'node:crypto';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type {AddressInfo} from 'node:net';
import {join} from 'node:path';
import type {ChiefTools} from '../bots/chief-tools.ts';
import {
  handleHostControlRpc,
  type HostBridgeLaunchConfig,
  type HostControlToolDefinition,
} from '../providers/host-control-plane-bridge.ts';
import type {LocalCliId} from '../providers/local-cli-discovery.ts';
import type {ConversationPlanItem} from '../../shared/v4-types.ts';
import {
  normalizePlanUpdatePayload,
  type NormalizedPlanUpdatePayload,
} from './session-plan-projection.ts';

export {normalizePlanUpdatePayload, type NormalizedPlanUpdatePayload};

const BRIDGE_HEADER = 'x-harnessless-bridge-token';

const READ_ONLY_HOST_TOOLS = new Set<string>([
  'plan_update',
  'repo_inspect',
  'workspace_list_projects',
  'workspace_probe_repo',
  'thread_list_status',
  'thread_read_report',
  'thread_search_history',
  'thread_mailbox_check',
  'thread_inspect_trace',
  'thread_inspect_diff',
  'thread_audit_turn',
  'project_supervision_pulse',
  'worker_approval_review',
]);

export const EXTRA_HOST_TOOLS: readonly HostControlToolDefinition[] = [
  {
    name: 'plan_update',
    description:
      'Publish or update the full multi-phase execution plan for the current session upfront in Step 1 (with all phases and concrete sub-tasks), then update statuses in-place as each task starts, completes, blocks, or fails.',
    inputSchema: {
      type: 'object',
      properties: {
        phases: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          items: {
            type: 'object',
            properties: {
              id: {type: 'string'},
              title: {type: 'string'},
              order: {type: 'number'},
              tasks: {
                type: 'array',
                minItems: 1,
                maxItems: 24,
                items: {
                  type: 'object',
                  properties: {
                    id: {type: 'string'},
                    code: {type: 'string'},
                    title: {type: 'string'},
                    content: {type: 'string'},
                    status: {
                      type: 'string',
                      enum: [
                        'pending',
                        'in_progress',
                        'completed',
                        'blocked',
                        'failed',
                      ],
                    },
                    ownerLabel: {type: 'string'},
                    linkedThreadId: {type: 'string'},
                  },
                  required: ['status'],
                },
              },
            },
            required: ['title', 'tasks'],
          },
        },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 48,
          items: {
            type: 'object',
            properties: {
              id: {type: 'string'},
              code: {type: 'string'},
              phase: {type: 'string'},
              phaseId: {type: 'string'},
              phaseTitle: {type: 'string'},
              title: {type: 'string'},
              content: {type: 'string'},
              status: {
                type: 'string',
                enum: [
                  'pending',
                  'in_progress',
                  'completed',
                  'blocked',
                  'failed',
                ],
              },
              ownerLabel: {type: 'string'},
              linkedThreadId: {type: 'string'},
            },
            required: ['status'],
          },
        },
      },
    },
  },
  {
    name: 'decision_ask',
    description:
      'Present a structured decision question with explicit options and tradeoffs when user confirmation is needed before proceeding.',
    inputSchema: {
      type: 'object',
      properties: {
        question: {type: 'string'},
        summary: {type: 'string'},
        options: {
          type: 'array',
          minItems: 2,
          maxItems: 6,
          items: {
            type: 'object',
            properties: {
              id: {type: 'string'},
              label: {type: 'string'},
              prompt: {type: 'string'},
              tradeoff: {type: 'string'},
            },
            required: ['id', 'label'],
          },
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'repo_inspect',
    description:
      'Inspect registered repositories in the workspace (omit repoId to list projects, or pass repoId to probe its files and verification commands).',
    inputSchema: {
      type: 'object',
      properties: {
        repoId: {type: 'string'},
        focusQuery: {type: 'string'},
      },
    },
  },
];

export function buildHostToolDefinitions(
  chiefTools: ChiefTools,
  options: {readonly readOnly?: boolean} = {},
): readonly HostControlToolDefinition[] {
  const all: HostControlToolDefinition[] = [
    ...EXTRA_HOST_TOOLS,
    ...chiefTools.definitions.map(def => ({
      name: def.name,
      description: def.description,
      inputSchema: def.parameters,
    })),
  ];
  if (!options.readOnly) return all;
  return all.filter(tool => READ_ONLY_HOST_TOOLS.has(tool.name));
}

export function normalizePlanUpdateItems(
  raw: unknown,
): readonly ConversationPlanItem[] | null {
  const normalized = normalizePlanUpdatePayload({items: raw});
  return normalized ? normalized.items : null;
}

const PI_BRIDGE_EXTENSION_SOURCE = `import {readFileSync} from 'node:fs';

export default function registerHarnesslessHostBridge(pi) {
  const bridgeUrl = process.env.HARNESSLESS_BRIDGE_URL;
  const bridgeToken = process.env.HARNESSLESS_BRIDGE_TOKEN;
  const toolsFile = process.env.HARNESSLESS_BRIDGE_TOOLS_FILE;
  if (!bridgeUrl || !bridgeToken || !toolsFile) return;

  let tools = [];
  try {
    const parsed = JSON.parse(readFileSync(toolsFile, 'utf8'));
    if (Array.isArray(parsed)) tools = parsed;
  } catch {
    return;
  }

  for (const tool of tools) {
    if (!tool || typeof tool.name !== 'string') continue;
    pi.registerTool({
      name: tool.name,
      label: tool.name,
      description: String(tool.description || tool.name),
      promptSnippet: tool.name + ': ' + String(tool.description || tool.name).slice(0, 140),
      parameters: tool.inputSchema || {type: 'object', properties: {}},
      async execute(toolCallId, params, signal) {
        try {
          const response = await fetch(bridgeUrl + '/tool-call', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Harnessless-Bridge-Token': bridgeToken,
            },
            body: JSON.stringify({
              tool: tool.name,
              args: params && typeof params === 'object' ? params : {},
              callId: toolCallId,
            }),
            ...(signal ? {signal} : {}),
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok || data.ok === false) {
            const msg = String(data.error || ('Host tool HTTP ' + response.status));
            return {
              content: [{type: 'text', text: msg}],
              details: {ok: false, error: msg},
              isError: true,
            };
          }
          const text = typeof data.text === 'string'
            ? data.text
            : JSON.stringify(data.result ?? null);
          return {
            content: [{type: 'text', text}],
            details: data.result ?? null,
          };
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          return {
            content: [{type: 'text', text: 'Host tool bridge error: ' + msg}],
            details: {ok: false, error: msg},
            isError: true,
          };
        }
      },
    });
  }
}
`;

const MCP_STDIO_BRIDGE_SOURCE = `const argv = process.argv.slice(2);
function flag(name) {
  const idx = argv.indexOf(name);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : '';
}

const baseUrl = flag('--url') || process.env.HARNESSLESS_BRIDGE_URL || '';
const token = flag('--token') || process.env.HARNESSLESS_BRIDGE_TOKEN || '';

let buffer = Buffer.alloc(0);
let useContentLength = false;

function writeMessage(payload) {
  const json = JSON.stringify(payload);
  if (useContentLength) {
    const bytes = Buffer.byteLength(json, 'utf8');
    process.stdout.write('Content-Length: ' + bytes + '\\r\\n\\r\\n' + json);
  } else {
    process.stdout.write(json + '\\n');
  }
}

async function dispatchRpc(body) {
  if (!baseUrl) {
    if (body && body.id !== undefined) {
      writeMessage({
        jsonrpc: '2.0',
        id: body.id,
        error: {code: -32000, message: 'Host bridge URL not configured'},
      });
    }
    return;
  }
  try {
    const response = await fetch(baseUrl + '/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? {'X-Harnessless-Bridge-Token': token} : {}),
      },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (body && body.id !== undefined) {
      writeMessage(result);
    }
  } catch (error) {
    if (body && body.id !== undefined) {
      writeMessage({
        jsonrpc: '2.0',
        id: body.id,
        error: {
          code: -32000,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }
}

function drainBuffer() {
  while (buffer.length > 0) {
    const asText = buffer.toString('utf8');
    const headerMatch = /^Content-Length:\\s*(\\d+)\\r?\\n\\r?\\n/i.exec(asText);
    if (headerMatch) {
      useContentLength = true;
      const headerLen = Buffer.byteLength(headerMatch[0], 'utf8');
      const bodyLen = Number(headerMatch[1]);
      if (buffer.length < headerLen + bodyLen) return;
      const payloadText = buffer.subarray(headerLen, headerLen + bodyLen).toString('utf8');
      buffer = buffer.subarray(headerLen + bodyLen);
      try {
        void dispatchRpc(JSON.parse(payloadText));
      } catch {
        // Ignore malformed frame.
      }
      continue;
    }
    const nl = buffer.indexOf(0x0a);
    if (nl < 0) return;
    const line = buffer.subarray(0, nl).toString('utf8').trim();
    buffer = buffer.subarray(nl + 1);
    if (!line) continue;
    try {
      void dispatchRpc(JSON.parse(line));
    } catch {
      // Ignore non-JSON noise line.
    }
  }
}

process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  drainBuffer();
});
process.stdin.resume();
`;

function ensureBridgeScripts(dataDir: string): {
  readonly piExtensionPath: string;
  readonly mcpStdioPath: string;
  readonly bridgeDir: string;
} {
  const bridgeDir = join(dataDir, 'host-bridge');
  mkdirSync(bridgeDir, {recursive: true});
  const piExtensionPath = join(bridgeDir, 'pi-host-bridge-extension.mjs');
  const mcpStdioPath = join(bridgeDir, 'mcp-host-bridge.mjs');
  writeFileSync(piExtensionPath, PI_BRIDGE_EXTENSION_SOURCE, {
    encoding: 'utf8',
    mode: 0o600,
  });
  writeFileSync(mcpStdioPath, MCP_STDIO_BRIDGE_SOURCE, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return {piExtensionPath, mcpStdioPath, bridgeDir};
}

function readJsonRequest(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > 2_000_000) {
        reject(new Error('Host tool bridge request too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        const parsed = raw ? (JSON.parse(raw) as unknown) : {};
        resolve(
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {},
        );
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function writeJsonResponse(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

export interface HostToolBridgeHandle {
  readonly url: string;
  readonly token: string;
  readonly config: HostBridgeLaunchConfig;
  readonly env: Readonly<Record<string, string>>;
  setToolCallHandler(handler: StartHostToolBridgeOptions['onToolCall']): void;
  close(): Promise<void>;
}

export interface StartHostToolBridgeOptions {
  readonly dataDir: string;
  readonly sessionId: string;
  readonly cliId: LocalCliId;
  readonly tools: readonly HostControlToolDefinition[];
  readonly onToolCall: (
    toolName: string,
    args: Record<string, unknown>,
    callId?: string,
  ) => Promise<unknown>;
}

/**
 * Starts a turn-scoped loopback HTTP server that bridges native CLI tool calls
 * (`pi` extension `-e`, `codex` MCP stdio, `claude` MCP config) directly into
 * the Harnessless host tool runtime.
 */
export async function startHostToolBridgeServer(
  options: StartHostToolBridgeOptions,
): Promise<HostToolBridgeHandle> {
  const token = randomBytes(24).toString('hex');
  const nonce = randomBytes(8).toString('hex');
  const {piExtensionPath, mcpStdioPath, bridgeDir} = ensureBridgeScripts(
    options.dataDir,
  );
  const toolsFilePath = join(bridgeDir, `tools-${nonce}.json`);
  writeFileSync(toolsFilePath, JSON.stringify(options.tools), {
    encoding: 'utf8',
    mode: 0o600,
  });

  let activeOnToolCall = options.onToolCall;

  const server: Server = createServer(async (req, res) => {
    const providedToken = req.headers[BRIDGE_HEADER];
    if (
      typeof providedToken !== 'string' ||
      providedToken !== token ||
      req.method !== 'POST'
    ) {
      writeJsonResponse(res, 401, {ok: false, error: 'Unauthorized'});
      return;
    }

    try {
      const body = await readJsonRequest(req);
      const urlPath = (req.url ?? '').split('?')[0] ?? '';

      if (urlPath === '/tool-call') {
        const toolName = typeof body.tool === 'string' ? body.tool.trim() : '';
        const args =
          body.args &&
          typeof body.args === 'object' &&
          !Array.isArray(body.args)
            ? (body.args as Record<string, unknown>)
            : {};
        const callId =
          typeof body.callId === 'string' ? body.callId : undefined;
        if (!toolName) {
          writeJsonResponse(res, 400, {
            ok: false,
            error: 'Missing tool name',
          });
          return;
        }
        try {
          const result = await activeOnToolCall(toolName, args, callId);
          const text =
            typeof result === 'string'
              ? result
              : JSON.stringify(result ?? null);
          writeJsonResponse(res, 200, {ok: true, result, text});
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          writeJsonResponse(res, 200, {ok: false, error: message});
        }
        return;
      }

      if (urlPath === '/mcp') {
        const rpc = await handleHostControlRpc(body, {
          tools: options.tools,
          onToolCall: (name, args) => activeOnToolCall(name, args),
        });
        writeJsonResponse(res, 200, rpc);
        return;
      }

      writeJsonResponse(res, 404, {ok: false, error: 'Not found'});
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      writeJsonResponse(res, 500, {ok: false, error: message});
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${addr.port}`;

  let claudeMcpConfigPath: string | undefined;
  if (options.cliId === 'claude') {
    claudeMcpConfigPath = join(bridgeDir, `claude-mcp-${nonce}.json`);
    writeFileSync(
      claudeMcpConfigPath,
      JSON.stringify(
        {
          mcpServers: {
            harnessless: {
              command: process.execPath,
              args: [mcpStdioPath, '--url', url, '--token', token],
            },
          },
        },
        null,
        2,
      ),
      {encoding: 'utf8', mode: 0o600},
    );
  }

  const config: HostBridgeLaunchConfig = {
    daemonUrl: url,
    sessionId: options.sessionId,
    token,
    bridgeScriptPath: options.cliId === 'pi' ? piExtensionPath : mcpStdioPath,
    ...(claudeMcpConfigPath ? {claudeMcpConfigPath} : {}),
  };

  const env: Record<string, string> = {
    HARNESSLESS_BRIDGE_URL: url,
    HARNESSLESS_BRIDGE_TOKEN: token,
    HARNESSLESS_BRIDGE_TOOLS_FILE: toolsFilePath,
  };

  let closed = false;
  return {
    url,
    token,
    config,
    env,
    setToolCallHandler(handler) {
      activeOnToolCall = handler;
    },
    async close() {
      if (closed) return;
      closed = true;
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(toolsFilePath, {force: true});
      if (claudeMcpConfigPath) rmSync(claudeMcpConfigPath, {force: true});
    },
  };
}
