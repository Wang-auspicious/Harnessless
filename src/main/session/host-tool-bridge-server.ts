import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type {AddressInfo} from 'node:net';
import {join} from 'node:path';
import type {ChiefTools} from '../bots/chief-tools.ts';
import type {
  EscalationBridgeService,
  SubmitWorkerEscalationResult,
} from '../orchestration/escalation-bridge-service.ts';
import type {
  WorkerEscalationKind,
  WorkerEscalationOption,
  WorkerEscalationRequest,
} from '../orchestration/types.ts';
import {ForgeError} from '../../shared/errors.ts';
import {
  handleHostControlRpc,
  type HostBridgeLaunchConfig,
  type HostControlToolDefinition,
} from '../providers/host-control-plane-bridge.ts';
import {
  getDiscoveredCli,
  type LocalCliId,
} from '../providers/local-cli-discovery.ts';
import {
  buildPiShellDescriptionSnippet,
  resolvePiPackageSpecifier,
} from '../providers/pi-shell-description-extension.ts';
import {withToolDescriptionSchema} from '../../shared/tool-description-fields.ts';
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
  'bot_list',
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
      'Plan the requested stage only. Requirements end at specification review. After approval, derive coding tasks from the reviewed spec. Preserve stable phase and task IDs during status updates, including retries.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {type: 'string', enum: ['replace', 'append_phase', 'amend']},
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
      'Only ask for a material user decision on scope, cost, permissions, conflicting product goals or irreversible publication. Never send implementation defects, QA findings or retry limits to the user for resolution. Summarize the background and recommendation. Give each option a label and tradeoff, and mark the recommended option.',
    inputSchema: {
      type: 'object',
      properties: {
        question: {type: 'string'},
        kind: {
          type: 'string',
          enum: ['scope', 'cost', 'authorization', 'product', 'irreversible'],
        },
        summary: {type: 'string'},
        options: {
          type: 'array',
          minItems: 2,
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              id: {type: 'string'},
              label: {type: 'string'},
              prompt: {type: 'string'},
              requiresSignature: {
                type: 'boolean',
                description:
                  'Require the user to supply a reviewer name for this option only.',
              },
              tradeoff: {type: 'string'},
              recommended: {type: 'boolean'},
            },
            required: ['id', 'label'],
          },
        },
      },
      required: ['question', 'kind', 'options'],
    },
  },
  {
    name: 'repo_inspect',
    description:
      'For initial orientation use repoId and view="summary" to read the registered project and verification command. Omit repoId to list projects. Pass repoId without view for a full filesystem and Git probe.',
    inputSchema: {
      type: 'object',
      properties: {
        repoId: {type: 'string'},
        view: {type: 'string', enum: ['summary']},
        focusQuery: {type: 'string'},
      },
    },
  },
  {
    name: 'spec_workflow_run',
    description:
      'Drive the staged OpenSpec workflow and fixed Multi-Bot Spec Review Group in the active workspace. Use status or start with a current workflowId to resume without creating a workflow. Follow draftDispatch directly from the last receipt. Phased lifecycle: (1) action="ground" initializes baseline docs and change directories (docs/changes/<change-id>/specs/ & tasks/) WITHOUT dumping stub templates; (2) follow draftDispatch one document per call in dependency order: proposal, PRD, required design, then modular specs; use the next draftDispatch from the verified publication receipt; (3) action="review" with reviewStage="spec" runs evidence-based HAMA-Loop review in the fixed council group. When draftDispatch requests adjudicate, the chief must resolve the current technical dispute with the offered verdict and cited evidence before further editing or review; (4) action="revise" records genuine finding resolutions after specialists patch files on disk (also supports living mid-flight spec/task version bumps); (5) only for requested implementation after spec approval, publish tasks.md, use action=compile_cards with the returned digest to synchronize structured fields and fill missing cards, then author only remaining content, then QA writes test.md with automated checks for required behavior and UI state, then reviewStage="tasks_and_test" verifies them; (6) action="freeze" validates consistency & zero open BLOCKING findings, promotes frontmatter to frozen without overwriting specialist Markdown, writes SHA-256 evidence.md, and hands off tasks.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'ground',
            'start',
            'review',
            'adjudicate',
            'revise',
            'freeze',
            'status',
            'compile_cards',
          ],
        },
        documentDigest: {
          type: 'string',
          description:
            'Exact digest returned in draftDispatch for compile_cards.',
        },
        reviewDigest: {
          type: 'string',
          description:
            'On adjudicate, copy the digest from the current chief decision request.',
        },
        verdict: {
          type: 'string',
          enum: ['accept', 'repair'],
          description:
            'Offered technical ruling only. Accept the verified snapshot or direct a targeted repair and independent review.',
        },
        findings: {
          type: 'array',
          description:
            'On adjudicate, cover each listed ID once with a literal single-line quote from its file and a specific reason.',
          items: {
            type: 'object',
            required: ['id', 'quote', 'reason'],
            properties: {
              id: {type: 'string'},
              quote: {type: 'string'},
              reason: {type: 'string'},
            },
          },
        },
        workflowId: {type: 'string'},
        changeId: {
          type: 'string',
          description:
            'Use an ASCII slug starting with a letter or digit, 2-81 characters, no paths.',
        },
        rawRequest: {
          type: 'string',
          description: 'Legacy display hint only. Ground binds the human post.',
        },
        recordUserInput: {
          type: 'boolean',
          description:
            'On revise, bind only the actual current user supplement. No agent-supplied text, no signoff.',
        },
        sourcePage: {
          type: 'integer',
          minimum: 1,
          description:
            'On status with a specific workflowId, read this 1-based input page (business data only).',
        },
        runtimeEnvSetup: {type: 'string'},
        nonGoals: {type: 'array', items: {type: 'string'}},
        reviewStage: {
          type: 'string',
          enum: ['spec', 'tasks_and_test', 'full'],
        },
        extraGuidance: {type: 'string'},
        bumpVersion: {
          type: 'boolean',
          description:
            'Reopen a frozen change or deliberately version the whole package. This rewrites upstream versions and invalidates approval. Omit for draft task or test corrections.',
        },
        resolveFindings: {
          type: 'object',
          additionalProperties: {type: 'string'},
          description:
            'Map of finding ID (e.g. CRIT-R1-1) to concrete resolution describing the exact file edit made on disk.',
        },
        requirements: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              reqId: {type: 'string'},
              title: {type: 'string'},
              deltaKind: {
                type: 'string',
                enum: ['ADDED', 'MODIFIED', 'REMOVED'],
              },
              detail: {type: 'string'},
              owner: {type: 'string'},
              verificationCheck: {type: 'string'},
              moduleName: {type: 'string'},
            },
            required: [
              'reqId',
              'title',
              'deltaKind',
              'detail',
              'owner',
              'verificationCheck',
            ],
          },
        },
        acceptancePlan: {
          type: 'object',
          description:
            'Only after QA publishes test.md, call revise with workflowId and acceptancePlan: {"fromTest":true}. Omit acceptancePlan on ground, start, review and freeze. The host reads the QA block.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'qa_acceptance_run',
    description:
      'Run registered automated tests with mode=run for a frozen workflow. Passing the tests is sufficient for verification across all projects. Never require manual records, a replay, or screenshots. Use mode=node to check the status of a bound task. Pass the task ID and omit artifacts. Repair any failed tests before dependent work. Use mode=measure for non-approving TSV checks, including an ordinary folder. Preview IDs are optional and cannot authorize acceptance. Use {file: relative .tsv, operation: rows|nonempty|sum|columns|rowSumMismatches, column: required for nonempty/sum/rowSumMismatches}. Omit expected to inspect unknown counts or columns. Never use zero as a placeholder. For comparison and for every frozen check include expected (integer or names for columns). For rowSumMismatches include {column: total field, addends: field names to sum per row, expected: 0}. Freeze the same check without id as criterion.tableCheck. Use the returned rework list to route each defect. Pass its runId as retryRunId after repairs to recheck outstanding work and refresh stale evidence.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: {type: 'string'},
        runTitle: {type: 'string'},
        retryRunId: {type: 'string'},
        mode: {type: 'string', enum: ['node', 'measure', 'run']},
        taskId: {type: 'string'},
        artifacts: {type: 'array', items: {type: 'string'}},
        checks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: {type: 'string'},
              file: {type: 'string'},
              operation: {
                type: 'string',
                enum: [
                  'rows',
                  'nonempty',
                  'sum',
                  'columns',
                  'rowSumMismatches',
                ],
              },
              column: {type: 'string'},
              addends: {type: 'array', items: {type: 'string'}},
              expected: {
                oneOf: [
                  {type: 'integer'},
                  {type: 'array', items: {type: 'string'}},
                ],
              },
            },
            required: ['file', 'operation'],
          },
        },
      },
    },
  },
];

export const WORKER_ESCALATE_TOOL_DEFINITION: HostControlToolDefinition = {
  name: 'worker_escalate',
  description:
    'Escalate a genuine question, out-of-scope permission need, specification-vs-fact conflict, or environment blocker to the host control plane. Calling worker_escalate cleanly suspends the current worker turn without failing or consuming retry budget. Never use it for host-managed ledger files (tasks.md checkboxes, evidence.md) or to request modification of protected test policy or host auth config.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['question', 'permission', 'spec_conflict', 'env_blocker'],
        description:
          'Escalation category: question (local ambiguity), permission (additional scope or command), spec_conflict (observed fact conflicts with frozen spec), env_blocker (missing dependency/port/service).',
      },
      title: {
        type: 'string',
        minLength: 1,
        maxLength: 240,
        description: 'Short factual title describing the blocker or conflict.',
      },
      detail: {
        type: 'string',
        minLength: 1,
        maxLength: 8000,
        description:
          'Self-contained factual background, observed evidence, and exact impact.',
      },
      runId: {type: 'string'},
      dispatchId: {type: 'string'},
      threadId: {type: 'string'},
      dispatchCapability: {type: 'string'},
      inspectedFiles: {
        type: 'array',
        items: {type: 'string'},
        maxItems: 32,
      },
      conflictingReqIds: {
        type: 'array',
        items: {type: 'string'},
        maxItems: 32,
      },
      requestedScope: {
        type: 'array',
        items: {type: 'string'},
        maxItems: 32,
      },
      requestedCommand: {
        type: 'string',
        maxLength: 2000,
      },
      options: {
        type: 'array',
        maxItems: 6,
        items: {
          type: 'object',
          properties: {
            id: {type: 'string'},
            label: {type: 'string'},
            tradeoff: {type: 'string'},
            specPatch: {},
          },
          required: ['id', 'label', 'tradeoff'],
        },
      },
      recommendedOption: {type: 'string'},
      safeDefaultAction: {type: 'string', maxLength: 1000},
    },
    required: ['kind', 'title', 'detail'],
  },
};

export function buildWorkerEscalationToolDefinitions(): readonly HostControlToolDefinition[] {
  return [
    {
      ...WORKER_ESCALATE_TOOL_DEFINITION,
      inputSchema: withToolDescriptionSchema(
        WORKER_ESCALATE_TOOL_DEFINITION.inputSchema,
      ),
    },
  ];
}

export function buildHostToolDefinitions(
  chiefTools: ChiefTools,
  options: {
    readonly readOnly?: boolean;
    readonly includeWorkerTools?: boolean;
  } = {},
): readonly HostControlToolDefinition[] {
  const all: HostControlToolDefinition[] = [
    ...EXTRA_HOST_TOOLS.map(tool => ({
      ...tool,
      inputSchema: withToolDescriptionSchema(tool.inputSchema),
    })),
    ...(options.includeWorkerTools && !options.readOnly
      ? buildWorkerEscalationToolDefinitions()
      : []),
    ...chiefTools.definitions.map(def => ({
      name: def.name,
      description: def.description,
      inputSchema: withToolDescriptionSchema(def.parameters),
    })),
  ];
  if (!options.readOnly) return all;
  return all.filter(tool => READ_ONLY_HOST_TOOLS.has(tool.name));
}

export interface WorkerEscalationBridgeContext {
  readonly bridge: EscalationBridgeService;
  readonly runId: string;
  readonly dispatchId: string;
  readonly threadId: string;
  readonly dispatchCapability: string;
}

const WORKER_ESCALATION_KINDS = new Set<WorkerEscalationKind>([
  'question',
  'permission',
  'spec_conflict',
  'env_blocker',
]);

function readStringArray(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items = raw
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.trim())
    .filter(Boolean);
  return items.length ? items : undefined;
}

function readEscalationOptions(
  raw: unknown,
): readonly WorkerEscalationOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: WorkerEscalationOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const label = typeof rec.label === 'string' ? rec.label.trim() : '';
    const tradeoff =
      typeof rec.tradeoff === 'string' ? rec.tradeoff.trim() : '';
    if (!id || !label) continue;
    out.push({
      id,
      label,
      tradeoff,
      ...(rec.specPatch !== undefined ? {specPatch: rec.specPatch} : {}),
    });
  }
  return out.length ? out : undefined;
}

function resolveBoundField(
  fieldName: 'runId' | 'dispatchId' | 'threadId' | 'dispatchCapability',
  provided: unknown,
  bound: string,
): string {
  const fromBound = bound.trim();
  if (!fromBound) {
    throw new ForgeError(
      'POLICY_DENIED',
      `worker_escalate channel is missing host-bound ${fieldName}.`,
      403,
    );
  }
  const fromArgs = typeof provided === 'string' ? provided.trim() : '';
  if (fromArgs && fromArgs !== fromBound) {
    throw new ForgeError(
      'POLICY_DENIED',
      `worker_escalate ${fieldName} does not match the authorized worker bridge channel.`,
      403,
    );
  }
  return fromBound;
}

export function parseWorkerEscalationToolArgs(
  args: Record<string, unknown>,
  boundContext: Omit<WorkerEscalationBridgeContext, 'bridge'>,
): WorkerEscalationRequest {
  const rawKind = typeof args.kind === 'string' ? args.kind.trim() : '';
  if (!WORKER_ESCALATION_KINDS.has(rawKind as WorkerEscalationKind)) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'worker_escalate requires kind in question | permission | spec_conflict | env_blocker.',
      400,
    );
  }
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const detail = typeof args.detail === 'string' ? args.detail.trim() : '';
  if (!title || !detail) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'worker_escalate requires non-empty title and detail.',
      400,
    );
  }
  return {
    runId: resolveBoundField('runId', args.runId, boundContext.runId),
    dispatchId: resolveBoundField(
      'dispatchId',
      args.dispatchId,
      boundContext.dispatchId,
    ),
    threadId: resolveBoundField(
      'threadId',
      args.threadId,
      boundContext.threadId,
    ),
    dispatchCapability: resolveBoundField(
      'dispatchCapability',
      args.dispatchCapability,
      boundContext.dispatchCapability,
    ),
    kind: rawKind as WorkerEscalationKind,
    title,
    detail,
    inspectedFiles: readStringArray(args.inspectedFiles),
    conflictingReqIds: readStringArray(args.conflictingReqIds),
    requestedScope: readStringArray(args.requestedScope),
    requestedCommand:
      typeof args.requestedCommand === 'string' && args.requestedCommand.trim()
        ? args.requestedCommand.trim()
        : undefined,
    options: readEscalationOptions(args.options),
    recommendedOption:
      typeof args.recommendedOption === 'string' &&
      args.recommendedOption.trim()
        ? args.recommendedOption.trim()
        : undefined,
    safeDefaultAction:
      typeof args.safeDefaultAction === 'string' &&
      args.safeDefaultAction.trim()
        ? args.safeDefaultAction.trim()
        : undefined,
  };
}

export function dispatchWorkerEscalateTool(
  bridge: EscalationBridgeService,
  args: Record<string, unknown>,
  boundContext: Omit<WorkerEscalationBridgeContext, 'bridge'>,
): SubmitWorkerEscalationResult {
  const req = parseWorkerEscalationToolArgs(args, boundContext);
  return bridge.submitWorkerEscalation(req);
}

export function normalizePlanUpdateItems(
  raw: unknown,
): readonly ConversationPlanItem[] | null {
  const normalized = normalizePlanUpdatePayload({items: raw});
  return normalized ? normalized.items : null;
}

function buildPiBridgeExtensionSource(packageSpecifier: string): string {
  return `import {readFileSync} from 'node:fs';
import * as piPkg from ${JSON.stringify(packageSpecifier)};

${buildPiShellDescriptionSnippet()}

export default function registerHarnesslessHostBridge(pi) {
  registerShellDescriptionOverrides(pi, piPkg);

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
}

const MCP_STDIO_BRIDGE_SOURCE = `import {randomUUID} from 'node:crypto';
const argv = process.argv.slice(2);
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
    const requestId = randomUUID();
    const send = async path => {
      const response = await fetch(baseUrl + path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Harnessless-Request': requestId,
          ...(token ? {'X-Harnessless-Bridge-Token': token} : {}),
        },
        body: JSON.stringify(body),
      });
      return await response.json();
    };
    const result = await send('/mcp').catch(async error => {
      if (body.method !== 'tools/call') throw error;
      return send('/mcp-receipt').catch(() => {
        throw new Error('MCP transport lost for ' + requestId + '. Receipt lookup failed. Check workflow or thread status before retrying.');
      });
    });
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
  const CRLF2 = Buffer.from('\\r\\n\\r\\n');
  const LF2 = Buffer.from('\\n\\n');
  while (buffer.length > 0) {
    let start = 0;
    while (start < buffer.length && (buffer[start] === 0x0d || buffer[start] === 0x0a)) {
      start += 1;
    }
    if (start > 0) {
      buffer = buffer.subarray(start);
      if (buffer.length === 0) return;
    }

    const firstByte = buffer[0];
    if (firstByte === 0x7b || firstByte === 0x5b) {
      const nl = buffer.indexOf(0x0a);
      if (nl < 0) return;
      const line = buffer.subarray(0, nl).toString('utf8').trim();
      buffer = buffer.subarray(nl + 1);
      if (!line) continue;
      try {
        void dispatchRpc(JSON.parse(line));
      } catch {
        // Ignore malformed NDJSON line.
      }
      continue;
    }

    const crlfIdx = buffer.indexOf(CRLF2);
    const lfIdx = buffer.indexOf(LF2);
    let sepIdx = -1;
    let sepLen = 0;
    if (crlfIdx >= 0 && (lfIdx < 0 || crlfIdx <= lfIdx)) {
      sepIdx = crlfIdx;
      sepLen = 4;
    } else if (lfIdx >= 0) {
      sepIdx = lfIdx;
      sepLen = 2;
    }

    if (sepIdx < 0) {
      const firstNl = buffer.indexOf(0x0a);
      if (firstNl < 0) return;
      const firstLine = buffer.subarray(0, firstNl).toString('latin1').trim();
      if (/^[A-Za-z0-9-]+\\s*:/.test(firstLine)) {
        return;
      }
      buffer = buffer.subarray(firstNl + 1);
      if (!firstLine) continue;
      try {
        void dispatchRpc(JSON.parse(firstLine));
      } catch {
        // Ignore non-JSON noise line.
      }
      continue;
    }

    const headerText = buffer.subarray(0, sepIdx).toString('latin1');
    let bodyLen = -1;
    for (const rawLine of headerText.split(/\\r?\\n/)) {
      const match = /^Content-Length\\s*:\\s*(\\d+)\\s*$/i.exec(rawLine.trim());
      if (match) {
        bodyLen = Number(match[1]);
        break;
      }
    }
    if (!Number.isFinite(bodyLen) || bodyLen < 0) {
      const firstNl = buffer.indexOf(0x0a);
      if (firstNl < 0) return;
      const line = buffer.subarray(0, firstNl).toString('utf8').trim();
      buffer = buffer.subarray(firstNl + 1);
      try {
        if (line) void dispatchRpc(JSON.parse(line));
      } catch {
        // Ignore malformed header line.
      }
      continue;
    }

    useContentLength = true;
    const bodyStart = sepIdx + sepLen;
    if (buffer.length < bodyStart + bodyLen) return;
    const payloadText = buffer.subarray(bodyStart, bodyStart + bodyLen).toString('utf8');
    buffer = buffer.subarray(bodyStart + bodyLen);
    try {
      void dispatchRpc(JSON.parse(payloadText));
    } catch {
      // Ignore malformed frame.
    }
  }
}

process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  drainBuffer();
});
process.stdin.resume();
`;

function sha256Text(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function writeScriptIfChangedAtomic(filePath: string, content: string): void {
  const expectedHash = sha256Text(content);
  if (existsSync(filePath)) {
    try {
      if (sha256Text(readFileSync(filePath, 'utf8')) === expectedHash) {
        return;
      }
    } catch {
      // Fall through to atomic rewrite when existing file is unreadable.
    }
  }
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmpPath, content, {encoding: 'utf8', mode: 0o600});
  try {
    renameSync(tmpPath, filePath);
  } catch (error) {
    rmSync(tmpPath, {force: true});
    if (existsSync(filePath)) {
      try {
        if (sha256Text(readFileSync(filePath, 'utf8')) === expectedHash) {
          return;
        }
      } catch {
        // Re-throw original rename error if target is still inconsistent.
      }
    }
    throw error;
  }
}

function ensureBridgeScripts(dataDir: string): {
  readonly piExtensionPath: string;
  readonly mcpStdioPath: string;
  readonly bridgeDir: string;
} {
  const bridgeDir = join(dataDir, 'host-bridge');
  mkdirSync(bridgeDir, {recursive: true});
  const piExtensionPath = join(bridgeDir, 'pi-host-bridge-extension.mjs');
  const mcpStdioPath = join(bridgeDir, 'mcp-host-bridge.mjs');
  const piPackage = resolvePiPackageSpecifier(
    getDiscoveredCli('pi')?.directNodeEntry,
  );
  writeScriptIfChangedAtomic(
    piExtensionPath,
    buildPiBridgeExtensionSource(piPackage),
  );
  writeScriptIfChangedAtomic(mcpStdioPath, MCP_STDIO_BRIDGE_SOURCE);
  return {piExtensionPath, mcpStdioPath, bridgeDir};
}

function tokensMatchConstantTime(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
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
  if (!res.headersSent)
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
  readonly workerEscalation?: WorkerEscalationBridgeContext;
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
  if (options.workerEscalation) {
    const {runId, dispatchId, threadId, dispatchCapability} =
      options.workerEscalation;
    if (
      !runId?.trim() ||
      !dispatchId?.trim() ||
      !threadId?.trim() ||
      !dispatchCapability?.trim()
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'workerEscalation bridge context must bind non-empty runId, dispatchId, threadId, and dispatchCapability.',
        400,
      );
    }
  }
  const token = randomBytes(24).toString('hex');
  const nonce = randomBytes(8).toString('hex');
  const {piExtensionPath, mcpStdioPath, bridgeDir} = ensureBridgeScripts(
    options.dataDir,
  );
  const effectiveTools: readonly HostControlToolDefinition[] =
    options.workerEscalation &&
    !options.tools.some(tool => tool.name === 'worker_escalate')
      ? [...options.tools, ...buildWorkerEscalationToolDefinitions()]
      : options.tools;
  const toolsFilePath = join(bridgeDir, `tools-${nonce}.json`);
  writeFileSync(toolsFilePath, JSON.stringify(effectiveTools), {
    encoding: 'utf8',
    mode: 0o600,
  });

  const receipts = new Map<
    string,
    {hash: string; rpc: Promise<Record<string, unknown>>}
  >();
  let activeOnToolCall = options.onToolCall;
  const names = new Set(effectiveTools.map(tool => tool.name));
  const dispatch = async (
    name: string,
    args: Record<string, unknown>,
    callId?: string,
  ) => {
    if (!names.has(name))
      throw new Error('Tool is unavailable in this session: ' + name);
    if (name === 'worker_escalate' && options.workerEscalation) {
      return dispatchWorkerEscalateTool(
        options.workerEscalation.bridge,
        args,
        options.workerEscalation,
      );
    }
    return activeOnToolCall(name, args, callId);
  };

  const server: Server = createServer(async (req, res) => {
    const providedToken = req.headers[BRIDGE_HEADER];
    if (
      typeof providedToken !== 'string' ||
      !tokensMatchConstantTime(providedToken, token) ||
      req.method !== 'POST'
    ) {
      writeJsonResponse(res, 401, {ok: false, error: 'Unauthorized'});
      return;
    }

    try {
      const body = await readJsonRequest(req);
      const urlPath = (req.url ?? '').split('?')[0] ?? '';

      if (['/tool-call', '/mcp', '/mcp-receipt'].includes(urlPath)) {
        const keepAlive = setInterval(() => {
          if (!res.headersSent)
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
            });
          if (!res.destroyed && !res.writableEnded && !res.writableNeedDrain)
            res.write(' ');
        }, 30000);
        keepAlive.unref();
        res.once('close', () => clearInterval(keepAlive));
      }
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
          const result = await dispatch(toolName, args, callId);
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

      if (urlPath === '/mcp' || urlPath === '/mcp-receipt') {
        const header = req.headers['x-harnessless-request'];
        const id =
          typeof header === 'string' && /^[a-f0-9-]{36}$/.test(header)
            ? header
            : undefined;
        const original = id && receipts.get(id);
        const hash = createHash('sha256')
          .update(JSON.stringify(body))
          .digest('hex');
        if (urlPath === '/mcp-receipt' || original) {
          writeJsonResponse(
            res,
            200,
            original && original.hash === hash
              ? await original.rpc
              : {
                  jsonrpc: '2.0',
                  id: body.id,
                  error: {
                    code: -32001,
                    message:
                      'MCP receipt unknown. Check workflow or thread status before retrying.',
                  },
                },
          );
          return;
        }
        const rpc = handleHostControlRpc(body, {
          tools: effectiveTools,
          onToolCall: (name, args) => dispatch(name, args, id),
        });
        if (id && body.method === 'tools/call') {
          receipts.set(id, {hash, rpc});
          if (receipts.size > 64)
            receipts.delete(receipts.keys().next().value!);
          res.once('close', () => {
            if (!res.writableFinished)
              console.warn(
                JSON.stringify({
                  event: 'host_tool',
                  stage: 'transport',
                  status: 'disconnected',
                  requestId: id,
                  sessionId: options.sessionId,
                }),
              );
          });
        }
        writeJsonResponse(res, 200, await rpc);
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
      receipts.clear();
      activeOnToolCall = handler;
    },
    async close() {
      if (closed) return;
      closed = true;
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(toolsFilePath, {force: true});
      if (claudeMcpConfigPath) rmSync(claudeMcpConfigPath, {force: true});
    },
  };
}
