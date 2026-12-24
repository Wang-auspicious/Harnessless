import type {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {
  closeHardenedDatabase,
  openHardenedDatabase,
} from '../main/persistence/sqlite-hardening.ts';
import {BotBridgeStore} from '../main/bots/bot-bridge.ts';
import {BotGroupStore} from '../main/bots/bot-group-store.ts';
import type {BotItemAsk} from '../shared/bot-system.ts';
import {runParallelCodebaseGrounding} from '../main/spec-workflow/codebase-grounding.ts';
import {runConsistencyGate} from '../main/spec-workflow/doc-consistency-gate.ts';
import {initProjectBaselineDocs} from '../main/spec-workflow/project-docs-workspace.ts';
import {ReqLeadOrchestrator} from '../main/spec-workflow/req-lead-orchestrator.ts';
import {SpecWorkflowStore} from '../main/spec-workflow/spec-workflow-store.ts';
import {
  formatDoctorReport,
  runEnvironmentDoctor,
} from './environment-doctor.ts';
import {
  ORCHESTRATION_CLI_VERSION,
  OrchestrationStore,
  buildOrchestrationSkillGuide,
  normalizeProviderKey,
  type OrchMessageType,
  type OrchTaskStatus,
} from '../main/orchestration/index.ts';

interface ParsedArgs {
  readonly positionals: string[];
  readonly flags: Record<string, string | boolean>;
}

function parseArgv(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    if (eq > 2) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return {positionals, flags};
}

function strFlag(
  flags: Record<string, string | boolean>,
  key: string,
): string | undefined {
  const val = flags[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function numFlag(
  flags: Record<string, string | boolean>,
  key: string,
): number | undefined {
  const raw = strFlag(flags, key);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function boolFlag(
  flags: Record<string, string | boolean>,
  key: string,
): boolean {
  return flags[key] === true || flags[key] === 'true' || flags[key] === '1';
}

function parseList(raw: string | undefined): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.map(String).filter(Boolean);
    }
  }
  return trimmed
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function parseItemAsk(flags: ParsedArgs['flags']): BotItemAsk | undefined {
  const question = strFlag(flags, 'ask');
  if (!question) return undefined;
  const options = parseList(strFlag(flags, 'options'));
  return {
    question,
    options: options.length ? options : undefined,
    recommended: strFlag(flags, 'recommended'),
  };
}

function parseKeyValueMap(
  raw: string | undefined,
): Record<string, string> | undefined {
  if (!raw?.trim()) return undefined;
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function printOutput(data: unknown, asJson: boolean): void {
  if (asJson || typeof data !== 'string') {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  } else {
    process.stdout.write(`${data}\n`);
  }
}

async function callApi(
  apiUrl: string,
  token: string,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${apiUrl.replace(/\/+$/, '')}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as unknown) : {};
  if (!res.ok) {
    const msg =
      parsed && typeof parsed === 'object' && 'message' in parsed
        ? String((parsed as {message: unknown}).message)
        : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return parsed;
}

function openDirectStore(dbPath: string): {
  readonly db: DatabaseSync;
  readonly orch: OrchestrationStore;
} {
  const db = openHardenedDatabase(dbPath);
  const orch = new OrchestrationStore(db, {cliCommand: 'harnessless'});
  return {db, orch};
}

export async function runForgeOrchCli(
  argv: readonly string[],
): Promise<number> {
  const {positionals, flags} = parseArgv(argv);
  const asJson = boolFlag(flags, 'json');
  const [cmd, sub] = positionals;

  if (!cmd || cmd === 'help' || boolFlag(flags, 'help')) {
    process.stdout.write(`${buildOrchestrationSkillGuide('harnessless')}\n`);
    return 0;
  }

  if (cmd === 'doctor') {
    const dbPath = strFlag(flags, 'db') ?? process.env['HARNESSLESS_ORCH_DB'];
    const apiUrl =
      strFlag(flags, 'api-url') ?? process.env['HARNESSLESS_API_URL'] ?? '';
    const apiToken =
      strFlag(flags, 'token') ?? process.env['HARNESSLESS_API_TOKEN'] ?? '';
    const report = await runEnvironmentDoctor({
      workspacePath: strFlag(flags, 'workspace') ?? process.cwd(),
      dbPath: dbPath || undefined,
      apiUrl: apiUrl || undefined,
      apiToken: apiToken || undefined,
      pruneStaleGitLock: boolFlag(flags, 'prune-stale-git-lock'),
      skipCliProbe: boolFlag(flags, 'skip-cli-probe'),
    });
    printOutput(asJson ? report : formatDoctorReport(report), asJson);
    return report.ok ? 0 : 1;
  }

  if (cmd === 'skills' && sub === 'get') {
    const guide = buildOrchestrationSkillGuide('harnessless');
    if (asJson) {
      printOutput(
        {
          name: positionals[2] ?? 'orchestration',
          version: ORCHESTRATION_CLI_VERSION,
          guide,
        },
        true,
      );
    } else {
      process.stdout.write(`${guide}\n`);
    }
    return 0;
  }

  const dbPath = strFlag(flags, 'db') ?? process.env['HARNESSLESS_ORCH_DB'];
  const apiUrl =
    strFlag(flags, 'api-url') ?? process.env['HARNESSLESS_API_URL'] ?? '';
  const apiToken =
    strFlag(flags, 'token') ?? process.env['HARNESSLESS_API_TOKEN'] ?? '';

  if (!dbPath && !apiUrl) {
    throw new Error(
      'Missing target runtime. Set --db <sqlite_path> (or HARNESSLESS_ORCH_DB) or --api-url <url> (or HARNESSLESS_API_URL).',
    );
  }

  if (cmd === 'approval' && !apiUrl)
    throw new Error('Worker approvals require a live runtime API.');
  if (apiUrl && (!dbPath || cmd === 'approval')) {
    const result = await dispatchOverHttp(apiUrl, apiToken, positionals, flags);
    printOutput(result, true);
    return 0;
  }

  const {db, orch} = openDirectStore(dbPath!);
  try {
    const result = await dispatchDirect(orch, positionals, flags);
    printOutput(result, asJson || true);
    return 0;
  } finally {
    closeHardenedDatabase(db, {dbPath: dbPath!});
  }
}

async function dispatchOverHttp(
  apiUrl: string,
  token: string,
  positionals: readonly string[],
  flags: Record<string, string | boolean>,
): Promise<unknown> {
  const [cmd, sub] = positionals;
  if (cmd === 'status') {
    return callApi(apiUrl, token, 'GET', '/api/v4/orchestration/status');
  }
  if (cmd === 'repo' && sub === 'list') {
    return callApi(apiUrl, token, 'GET', '/api/v4/bots/repos');
  }
  if (cmd === 'worktree' && sub === 'ps') {
    const params = new URLSearchParams();
    const since = strFlag(flags, 'since');
    if (since) {
      const m = /^(\d+)d$/i.exec(since.trim());
      if (m) params.set('sinceDays', m[1]!);
    }
    if (strFlag(flags, 'bot')) params.set('botId', strFlag(flags, 'bot')!);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return callApi(apiUrl, token, 'GET', `/api/v4/bots/worktree-ps${qs}`);
  }
  if (cmd === 'bot' && sub === 'list') {
    return callApi(apiUrl, token, 'GET', '/api/v4/bots');
  }
  if (cmd === 'bot' && (sub === 'chats' || sub === 'work')) {
    const botId = strFlag(flags, 'bot') ?? 'chief-supervisor';
    return callApi(
      apiUrl,
      token,
      'GET',
      `/api/v4/bots/${encodeURIComponent(botId)}/activity`,
    );
  }
  if (cmd === 'bot' && sub === 'item') {
    const action = positionals[2] ?? 'list';
    const botId = strFlag(flags, 'bot') ?? 'chief-supervisor';
    const itemRef = positionals[3] ?? strFlag(flags, 'item') ?? '';
    const base = `/api/v4/bots/${encodeURIComponent(botId)}/items`;
    if (action === 'list') {
      const st = boolFlag(flags, 'all')
        ? 'all'
        : (strFlag(flags, 'status') ?? 'active');
      return callApi(
        apiUrl,
        token,
        'GET',
        `${base}?status=${encodeURIComponent(st)}`,
      );
    }
    if (action === 'show') {
      if (!itemRef) throw new Error('item uid or number is required');
      return callApi(
        apiUrl,
        token,
        'GET',
        `${base}/${encodeURIComponent(itemRef)}`,
      );
    }
    if (action === 'add') {
      return callApi(apiUrl, token, 'POST', base, {
        title: strFlag(flags, 'title') ?? positionals.slice(3).join(' '),
        description: strFlag(flags, 'description') ?? '',
        doneMeans: strFlag(flags, 'done-means') ?? '',
        status: strFlag(flags, 'status') ?? 'working',
        priority: strFlag(flags, 'priority') ?? 'medium',
        createdBy: strFlag(flags, 'from') ?? 'bot',
      });
    }
    if (action === 'comment') {
      if (!itemRef) throw new Error('item uid or number is required');
      return callApi(
        apiUrl,
        token,
        'POST',
        `${base}/${encodeURIComponent(itemRef)}/comment`,
        {
          body: strFlag(flags, 'text') ?? strFlag(flags, 'body') ?? '',
          actorKind: 'bot',
          actorId: botId,
          actorName: strFlag(flags, 'actor-name') ?? botId,
        },
      );
    }
    if (action === 'set' || action === 'done' || action === 'cancel') {
      if (!itemRef) throw new Error('item uid or number is required');
      const nextStatus =
        action === 'done'
          ? 'done'
          : action === 'cancel'
            ? 'canceled'
            : (strFlag(flags, 'status') ?? 'working');
      return callApi(
        apiUrl,
        token,
        'POST',
        `${base}/${encodeURIComponent(itemRef)}/status`,
        {
          status: nextStatus,
          note:
            strFlag(flags, 'note') ??
            strFlag(flags, 'reason') ??
            strFlag(flags, 'comment'),
          ask: parseItemAsk(flags),
          actorKind: 'bot',
          actorId: botId,
          actorName: strFlag(flags, 'actor-name') ?? botId,
        },
      );
    }
    if (action === 'link') {
      if (!itemRef) throw new Error('item uid or number is required');
      return callApi(
        apiUrl,
        token,
        'POST',
        `${base}/${encodeURIComponent(itemRef)}/link`,
        {
          kind: strFlag(flags, 'kind') ?? 'thread',
          refId: strFlag(flags, 'ref') ?? positionals[4] ?? '',
          title: strFlag(flags, 'title') ?? strFlag(flags, 'ref') ?? 'Link',
          href: strFlag(flags, 'href') ?? '',
        },
      );
    }
  }
  if (cmd === 'orchestration' && sub === 'worker-start') {
    const botId = strFlag(flags, 'bot') ?? 'chief-supervisor';
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/bots/${encodeURIComponent(botId)}/dispatch`,
      {
        title:
          strFlag(flags, 'title') ??
          strFlag(flags, 'spec')?.slice(0, 64) ??
          'Worker Task',
        goal: strFlag(flags, 'spec') ?? strFlag(flags, 'goal') ?? '',
        repoId: strFlag(flags, 'repo'),
        sessionId: strFlag(flags, 'session'),
        itemUid: strFlag(flags, 'item'),
        taskId: strFlag(flags, 'task'),
        threadKind: strFlag(flags, 'kind') ?? 'bot_task',
        start: true,
      },
    );
  }
  if (cmd === 'orchestration' && sub === 'worker-list') {
    const botId = strFlag(flags, 'bot');
    const qs = botId ? `?botId=${encodeURIComponent(botId)}` : '';
    return callApi(apiUrl, token, 'GET', `/api/v4/bots/worktree-ps${qs}`);
  }
  if (cmd === 'bot-group' && sub === 'list') {
    return callApi(apiUrl, token, 'GET', '/api/v4/bot-groups');
  }
  if (cmd === 'bot-group' && sub === 'create') {
    return callApi(apiUrl, token, 'POST', '/api/v4/bot-groups', {
      name: strFlag(flags, 'name') ?? '',
      memberBotIds: parseList(strFlag(flags, 'members')),
      replyMode: strFlag(flags, 'reply-mode') ?? 'mentions_only',
      projectPath: strFlag(flags, 'project') ?? '',
    });
  }
  if (cmd === 'bot-group' && sub === 'send') {
    const groupId = strFlag(flags, 'group') ?? '';
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/bot-groups/${encodeURIComponent(groupId)}/messages`,
      {
        text: strFlag(flags, 'text') ?? positionals.slice(2).join(' '),
        threadId: strFlag(flags, 'thread') ?? '',
        clientMessageId: strFlag(flags, 'id'),
      },
    );
  }
  if (cmd === 'bot-group' && sub === 'stop') {
    const groupId = strFlag(flags, 'group') ?? '';
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/bot-groups/${encodeURIComponent(groupId)}/stop`,
      {},
    );
  }
  if (cmd === 'run' && sub === 'create') {
    return callApi(apiUrl, token, 'POST', '/api/v4/orchestration/runs', {
      objective: strFlag(flags, 'objective') ?? '',
      sessionId: strFlag(flags, 'session'),
      coordinatorBotId: strFlag(flags, 'bot'),
      coordinatorHandle: strFlag(flags, 'handle'),
      requestId: strFlag(flags, 'request-id'),
      callerId: strFlag(flags, 'from') ?? 'cli',
    });
  }
  if (cmd === 'run' && sub === 'list') {
    const session = strFlag(flags, 'session');
    const qs = session ? `?sessionId=${encodeURIComponent(session)}` : '';
    return callApi(apiUrl, token, 'GET', `/api/v4/orchestration/runs${qs}`);
  }
  if (cmd === 'run' && sub === 'show') {
    const runId = strFlag(flags, 'run') ?? '';
    return callApi(
      apiUrl,
      token,
      'GET',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}`,
    );
  }
  if (cmd === 'run' && sub === 'takeover') {
    const runId = strFlag(flags, 'run') ?? '';
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/takeover`,
      {
        newCoordinatorHandle: strFlag(flags, 'handle') ?? '',
        newCoordinatorBotId: strFlag(flags, 'bot'),
      },
    );
  }
  if (cmd === 'task' && sub === 'create') {
    const runId = strFlag(flags, 'run') ?? '';
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/tasks`,
      {
        title:
          strFlag(flags, 'title') ??
          strFlag(flags, 'spec')?.slice(0, 64) ??
          'Task',
        spec: strFlag(flags, 'spec') ?? '',
        deps: parseList(strFlag(flags, 'deps')),
        quality: strFlag(flags, 'quality-stage')
          ? {
              stage: strFlag(flags, 'quality-stage'),
              workflowId: strFlag(flags, 'workflow'),
              suite: strFlag(flags, 'suite'),
              candidateThreadId: strFlag(flags, 'candidate-thread'),
            }
          : undefined,
        parentTaskId: strFlag(flags, 'parent'),
        provider: strFlag(flags, 'provider'),
      },
    );
  }
  if (cmd === 'req' && sub === 'init-baseline') {
    return callApi(
      apiUrl,
      token,
      'POST',
      '/api/v4/orchestration/docs/init-baseline',
      {
        workspacePath: strFlag(flags, 'workspace') ?? process.cwd(),
        subDir: strFlag(flags, 'dir') ?? 'docs',
      },
    );
  }
  if (cmd === 'req' && sub === 'check-consistency') {
    return callApi(
      apiUrl,
      token,
      'POST',
      '/api/v4/orchestration/docs/consistency',
      {
        changeDir: strFlag(flags, 'change-dir') ?? '',
      },
    );
  }
  if (cmd === 'req' && sub === 'ground') {
    return callApi(apiUrl, token, 'POST', '/api/v4/orchestration/req/ground', {
      workspacePath: strFlag(flags, 'workspace') ?? process.cwd(),
    });
  }
  if (cmd === 'req' && sub === 'list') {
    const ws = strFlag(flags, 'workspace');
    const qs = ws ? `?workspacePath=${encodeURIComponent(ws)}` : '';
    return callApi(
      apiUrl,
      token,
      'GET',
      `/api/v4/orchestration/req/workflows${qs}`,
    );
  }
  if (cmd === 'req' && sub === 'show') {
    const id = positionals[2] ?? strFlag(flags, 'id');
    if (!id) throw new Error('workflow id is required');
    return callApi(
      apiUrl,
      token,
      'GET',
      `/api/v4/orchestration/req/workflows/${encodeURIComponent(id)}`,
    );
  }
  if (cmd === 'req' && sub === 'readiness') {
    const ws = strFlag(flags, 'workspace') ?? process.cwd();
    const changeId = strFlag(flags, 'change-id') ?? positionals[2] ?? '';
    if (!changeId) throw new Error('--change-id is required');
    return callApi(
      apiUrl,
      token,
      'GET',
      `/api/v4/orchestration/req/readiness?workspacePath=${encodeURIComponent(ws)}&changeId=${encodeURIComponent(changeId)}`,
    );
  }
  if (cmd === 'req' && sub === 'start') {
    const planFile = strFlag(flags, 'acceptance-plan');
    const input = planFile
      ? (JSON.parse(readFileSync(planFile, 'utf8')) as {
          requirements?: unknown;
          acceptancePlan?: unknown;
        })
      : {};
    return callApi(
      apiUrl,
      token,
      'POST',
      '/api/v4/orchestration/req/workflows',
      {
        workspacePath: strFlag(flags, 'workspace') ?? process.cwd(),
        changeId: strFlag(flags, 'change-id'),
        rawRequest:
          strFlag(flags, 'request') ??
          (positionals.slice(2).join(' ') || 'Incremental feature request'),
        modules: parseList(strFlag(flags, 'modules')),
        nonGoals: parseList(strFlag(flags, 'non-goals')),
        runtimeEnvSetup: strFlag(flags, 'env'),
        requirements: input.requirements,
        acceptancePlan: input.acceptancePlan,
      },
    );
  }
  if (cmd === 'req' && sub === 'review') {
    const id = positionals[2] ?? strFlag(flags, 'id');
    if (!id) throw new Error('workflow id is required');
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/req/workflows/${encodeURIComponent(id)}/review`,
      {
        botIds: parseList(strFlag(flags, 'bots')),
        extraGuidance: strFlag(flags, 'guidance'),
      },
    );
  }
  if (cmd === 'req' && sub === 'decide') {
    const id = positionals[2] ?? strFlag(flags, 'id');
    if (!id) throw new Error('workflow id is required');
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/req/workflows/${encodeURIComponent(id)}/decide`,
      {
        answers: parseKeyValueMap(strFlag(flags, 'answer')),
        resolveFindings: parseKeyValueMap(strFlag(flags, 'resolve')),
        confirmSpec: boolFlag(flags, 'confirm') ? true : undefined,
        runtimeEnvSetup: strFlag(flags, 'env'),
      },
    );
  }
  if (cmd === 'req' && sub === 'freeze') {
    const id = positionals[2] ?? strFlag(flags, 'id');
    if (!id) throw new Error('workflow id is required');
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/req/workflows/${encodeURIComponent(id)}/freeze`,
      {},
    );
  }
  if (cmd === 'req' && sub === 'handoff') {
    const id = positionals[2] ?? strFlag(flags, 'id');
    if (!id) throw new Error('workflow id is required');
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/req/workflows/${encodeURIComponent(id)}/handoff`,
      {
        sessionId: strFlag(flags, 'session'),
      },
    );
  }
  if (cmd === 'task' && sub === 'list') {
    const runId = strFlag(flags, 'run') ?? '';
    const params = new URLSearchParams();
    if (boolFlag(flags, 'ready')) params.set('ready', '1');
    if (strFlag(flags, 'status'))
      params.set('status', strFlag(flags, 'status')!);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return callApi(
      apiUrl,
      token,
      'GET',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/tasks${qs}`,
    );
  }
  if (cmd === 'dispatch' && sub === 'fail') {
    const dispatchId = strFlag(flags, 'dispatch') ?? '';
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/dispatches/${encodeURIComponent(dispatchId)}/fail`,
      {error: strFlag(flags, 'error') ?? 'Worker failed'},
    );
  }
  if (cmd === 'dispatch') {
    const runId = strFlag(flags, 'run') ?? '';
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/dispatch`,
      {
        taskId: strFlag(flags, 'task') ?? '',
        provider: strFlag(flags, 'provider') ?? 'codex',
        assigneeHandle: strFlag(flags, 'to') ?? '',
        worktreePath: strFlag(flags, 'worktree'),
        appThreadId: strFlag(flags, 'thread'),
        immediateStart: boolFlag(flags, 'immediate'),
      },
    );
  }
  if (cmd === 'send') {
    const runId = strFlag(flags, 'run') ?? '';
    const payload: Record<string, unknown> = {};
    if (strFlag(flags, 'task-id')) payload.taskId = strFlag(flags, 'task-id');
    if (strFlag(flags, 'dispatch-id'))
      payload.dispatchId = strFlag(flags, 'dispatch-id');
    if (strFlag(flags, 'outcome')) payload.outcome = strFlag(flags, 'outcome');
    if (strFlag(flags, 'files-modified'))
      payload.filesModified = parseList(strFlag(flags, 'files-modified'));
    if (strFlag(flags, 'report-path'))
      payload.reportPath = strFlag(flags, 'report-path');
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/send`,
      {
        fromHandle: strFlag(flags, 'from') ?? 'worker',
        toHandle: strFlag(flags, 'to'),
        type: strFlag(flags, 'type') ?? 'status',
        subject: strFlag(flags, 'subject') ?? '',
        body: strFlag(flags, 'body') ?? '',
        payload: Object.keys(payload).length > 0 ? payload : null,
        dispatchCapability: strFlag(flags, 'dispatch-capability'),
      },
    );
  }
  if (cmd === 'check') {
    const runId = strFlag(flags, 'run') ?? '';
    const wait = boolFlag(flags, 'wait');
    const timeoutMs = numFlag(flags, 'timeout-ms') ?? 30_000;
    const deadline = Date.now() + timeoutMs;
    let ackId = strFlag(flags, 'ack');
    while (true) {
      const res = (await callApi(
        apiUrl,
        token,
        'POST',
        `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/check`,
        {
          ackDeliveryId: ackId,
          consumerGeneration: numFlag(flags, 'generation'),
          peek: boolFlag(flags, 'peek'),
        },
      )) as {messages?: unknown[]; delivery?: unknown};
      ackId = undefined;
      if (!wait || (Array.isArray(res.messages) && res.messages.length > 0)) {
        return res;
      }
      if (Date.now() >= deadline) return res;
      await delay(200);
    }
  }
  if (cmd === 'approval' && (sub === 'request' || sub === 'status')) {
    const run = strFlag(flags, 'run') ?? '';
    const url = `/api/v4/orchestration/runs/${encodeURIComponent(run)}/worker-approvals`;
    const credentials = {
      dispatchId: strFlag(flags, 'dispatch-id'),
      dispatchCapability: strFlag(flags, 'dispatch-capability'),
    };
    const status = (id: string) =>
      callApi(
        apiUrl,
        token,
        'POST',
        url + '/' + encodeURIComponent(id),
        credentials,
      ) as Promise<{
        approval: {approvalId: string; status: string; expiresAt?: string};
      }>;
    if (sub === 'status') return status(strFlag(flags, 'id') ?? '');
    const wait = boolFlag(flags, 'wait');
    let response = (await callApi(apiUrl, token, 'POST', url, {
      ...credentials,
      commandId: strFlag(flags, 'command'),
      requestId: strFlag(flags, 'request-id'),
      args: JSON.parse(strFlag(flags, 'args') ?? '{}'),
      timeoutMs: wait ? numFlag(flags, 'timeout-ms') : undefined,
    })) as Awaited<ReturnType<typeof status>>;
    const waitMs = numFlag(flags, 'timeout-ms');
    const deadline =
      waitMs === undefined ? Number.POSITIVE_INFINITY : Date.now() + waitMs;
    while (
      wait &&
      response.approval.status === 'pending' &&
      Date.now() < deadline
    ) {
      await delay(250);
      response = await status(response.approval.approvalId);
    }
    return response;
  }
  if (cmd === 'ask') {
    const runId = strFlag(flags, 'run') ?? '';
    const res = (await callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/runs/${encodeURIComponent(runId)}/ask`,
      {
        resumeMessageId: strFlag(flags, 'resume'),
        dispatchId: strFlag(flags, 'dispatch-id'),
        askerHandle: strFlag(flags, 'from'),
        question: strFlag(flags, 'question'),
        options: parseList(strFlag(flags, 'options')),
      },
    )) as {question: {messageId: string; status: string}};
    if (!boolFlag(flags, 'wait') || res.question.status !== 'pending') {
      return res;
    }
    const deadline = Date.now() + (numFlag(flags, 'timeout-ms') ?? 30_000);
    while (Date.now() < deadline) {
      await delay(200);
      const polled = (await callApi(
        apiUrl,
        token,
        'GET',
        `/api/v4/orchestration/questions/${encodeURIComponent(res.question.messageId)}`,
      )) as {question: {status: string}};
      if (polled.question.status !== 'pending') return polled;
    }
    return res;
  }
  if (cmd === 'reply') {
    const messageId = strFlag(flags, 'id') ?? '';
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/questions/${encodeURIComponent(messageId)}/reply`,
      {
        responderHandle: strFlag(flags, 'from') ?? 'bot:chief-supervisor',
        answerBody: strFlag(flags, 'body') ?? '',
        consumerGeneration: numFlag(flags, 'generation'),
      },
    );
  }
  if (cmd === 'handoff' && sub === 'append') {
    const threadId = strFlag(flags, 'thread') ?? '';
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/threads/${encodeURIComponent(threadId)}/turns`,
      {
        role: strFlag(flags, 'role') ?? 'assistant',
        content: strFlag(flags, 'content') ?? '',
        summary: strFlag(flags, 'summary'),
        provider: strFlag(flags, 'provider'),
        botId: strFlag(flags, 'bot'),
        dispatchId: strFlag(flags, 'dispatch'),
      },
    );
  }
  if (cmd === 'handoff' && sub === 'plan') {
    const threadId = strFlag(flags, 'thread') ?? '';
    const provider = strFlag(flags, 'provider') ?? 'codex';
    return callApi(
      apiUrl,
      token,
      'GET',
      `/api/v4/orchestration/threads/${encodeURIComponent(threadId)}/handoff?provider=${encodeURIComponent(provider)}`,
    );
  }
  if (cmd === 'handoff' && sub === 'commit') {
    const threadId = strFlag(flags, 'thread') ?? '';
    return callApi(
      apiUrl,
      token,
      'POST',
      `/api/v4/orchestration/threads/${encodeURIComponent(threadId)}/sync`,
      {
        provider: strFlag(flags, 'provider') ?? 'codex',
        nativeSessionId: strFlag(flags, 'native-session'),
        syncedThroughTurnSeq: numFlag(flags, 'through') ?? 0,
        promptCacheTtlMs: numFlag(flags, 'ttl-ms'),
      },
    );
  }
  if (cmd === 'handoff' && sub === 'spans') {
    const threadId = strFlag(flags, 'thread') ?? '';
    return callApi(
      apiUrl,
      token,
      'GET',
      `/api/v4/orchestration/threads/${encodeURIComponent(threadId)}/spans`,
    );
  }
  throw new Error(`Unknown harnessless command: ${positionals.join(' ')}`);
}

async function dispatchDirect(
  orch: OrchestrationStore,
  positionals: readonly string[],
  flags: Record<string, string | boolean>,
): Promise<unknown> {
  const [cmd, sub] = positionals;
  if (cmd === 'status') {
    const runs = orch.listRuns();
    return {
      ok: true,
      version: ORCHESTRATION_CLI_VERSION,
      activeRunCount: runs.filter(r => r.status === 'active').length,
      totalRunCount: runs.length,
    };
  }
  if (cmd === 'bot' && sub === 'item') {
    const action = positionals[2] ?? 'list';
    const botId = strFlag(flags, 'bot') ?? 'chief-supervisor';
    const itemRef = positionals[3] ?? strFlag(flags, 'item') ?? '';
    const bridge = new BotBridgeStore(orch.db);
    if (action === 'list') {
      const st = (
        boolFlag(flags, 'all') ? 'all' : (strFlag(flags, 'status') ?? 'active')
      ) as
        | 'all'
        | 'active'
        | 'planned'
        | 'working'
        | 'waiting'
        | 'needs_you'
        | 'done'
        | 'canceled';
      return {items: bridge.listItems(botId, st)};
    }
    if (action === 'show') {
      if (!itemRef) throw new Error('item uid is required');
      return bridge.getItem(botId, itemRef);
    }
    if (action === 'add') {
      return {
        item: bridge.createItem({
          botId,
          title: strFlag(flags, 'title') ?? positionals.slice(3).join(' '),
          description: strFlag(flags, 'description') ?? '',
          doneMeans: strFlag(flags, 'done-means') ?? '',
          status: (strFlag(flags, 'status') ?? 'working') as
            | 'planned'
            | 'working'
            | 'waiting'
            | 'needs_you'
            | 'done'
            | 'canceled',
          createdBy: strFlag(flags, 'from') ?? 'bot',
        }),
      };
    }
    if (action === 'comment') {
      if (!itemRef) throw new Error('item uid is required');
      return bridge.commentItem({
        botId,
        uid: itemRef,
        body: strFlag(flags, 'text') ?? strFlag(flags, 'body') ?? '',
        actorKind: 'bot',
        actorId: botId,
        actorName: strFlag(flags, 'actor-name') ?? botId,
      });
    }
    if (action === 'done' || action === 'cancel' || action === 'set') {
      if (!itemRef) throw new Error('item uid is required');
      const status = (
        action === 'done'
          ? 'done'
          : action === 'cancel'
            ? 'canceled'
            : (strFlag(flags, 'status') ?? 'working')
      ) as
        'planned' | 'working' | 'waiting' | 'needs_you' | 'done' | 'canceled';
      return {
        item: bridge.setItemStatus({
          botId,
          uid: itemRef,
          status,
          ask: parseItemAsk(flags),
          note:
            strFlag(flags, 'note') ??
            strFlag(flags, 'reason') ??
            strFlag(flags, 'comment'),
          actorKind: 'bot',
          actorId: botId,
          actorName: strFlag(flags, 'actor-name') ?? botId,
        }),
      };
    }
  }
  if (cmd === 'bot-group' && sub === 'list') {
    return {groups: new BotGroupStore(orch.db).listGroups()};
  }
  if (cmd === 'bot-group' && sub === 'create') {
    const group = new BotGroupStore(orch.db).createGroup({
      name: strFlag(flags, 'name') ?? '',
      memberBotIds: parseList(strFlag(flags, 'members')),
      replyMode:
        strFlag(flags, 'reply-mode') === 'all' ? 'all' : 'mentions_only',
      projectPath: strFlag(flags, 'project') ?? '',
    });
    return {group};
  }
  if (cmd === 'bot-group' && sub === 'stop') {
    const groupId = strFlag(flags, 'group');
    if (!groupId) throw new Error('--group is required');
    return new BotGroupStore(orch.db).stopGroup(groupId);
  }
  if (cmd === 'bot-group' && sub === 'send') {
    throw new Error(
      'bot-group send requires --api-url (or HARNESSLESS_API_URL) so live member turns can run.',
    );
  }
  if (cmd === 'run' && sub === 'create') {
    const objective = strFlag(flags, 'objective');
    if (!objective) throw new Error('--objective is required');
    const {replayed, result} = orch.runIdempotent({
      callerId: strFlag(flags, 'from') ?? 'cli',
      requestId: strFlag(flags, 'request-id'),
      method: 'run.create',
      payload: {objective, session: strFlag(flags, 'session')},
      execute: () =>
        orch.createRun({
          objective,
          sessionId: strFlag(flags, 'session') ?? null,
          coordinatorBotId: strFlag(flags, 'bot'),
          coordinatorHandle: strFlag(flags, 'handle'),
        }),
    });
    return {run: result, replayed};
  }
  if (cmd === 'run' && sub === 'list') {
    return {runs: orch.listRuns(strFlag(flags, 'session'))};
  }
  if (cmd === 'run' && sub === 'show') {
    const runId = strFlag(flags, 'run');
    if (!runId) throw new Error('--run is required');
    const snap = orch.getRunSnapshot(runId);
    if (!snap) throw new Error(`Run ${runId} not found`);
    return snap;
  }
  if (cmd === 'run' && sub === 'takeover') {
    const runId = strFlag(flags, 'run');
    const handle = strFlag(flags, 'handle');
    if (!runId || !handle) throw new Error('--run and --handle are required');
    return {
      run: orch.takeoverRun({
        runId,
        newCoordinatorHandle: handle,
        newCoordinatorBotId: strFlag(flags, 'bot'),
      }),
    };
  }
  if (cmd === 'task' && sub === 'create') {
    const runId = strFlag(flags, 'run');
    const spec = strFlag(flags, 'spec');
    if (!runId || !spec) throw new Error('--run and --spec are required');
    return {
      task: orch.createTask({
        runId,
        title: strFlag(flags, 'title') ?? spec.slice(0, 64),
        spec,
        deps: parseList(strFlag(flags, 'deps')),
        parentTaskId: strFlag(flags, 'parent') ?? null,
        assignedProvider: strFlag(flags, 'provider')
          ? normalizeProviderKey(strFlag(flags, 'provider'))
          : null,
      }),
    };
  }
  if (cmd === 'req' && sub === 'init-baseline') {
    const ws = strFlag(flags, 'workspace') ?? process.cwd();
    const created = initProjectBaselineDocs(
      ws,
      strFlag(flags, 'dir') ?? 'docs',
    );
    return {created, workspacePath: ws};
  }
  if (cmd === 'req' && sub === 'check-consistency') {
    const changeDir = strFlag(flags, 'change-dir') ?? '';
    if (!changeDir) throw new Error('--change-dir is required');
    return {report: runConsistencyGate(changeDir)};
  }
  if (cmd === 'req' && sub === 'ground') {
    const ws = strFlag(flags, 'workspace') ?? process.cwd();
    return {grounding: await runParallelCodebaseGrounding(ws)};
  }
  if (cmd === 'req' && sub === 'list') {
    const wfStore = new SpecWorkflowStore(orch.db);
    return {workflows: wfStore.list(strFlag(flags, 'workspace'))};
  }
  if (cmd === 'req' && sub === 'show') {
    const id = positionals[2] ?? strFlag(flags, 'id');
    if (!id) throw new Error('workflow id is required');
    const wfStore = new SpecWorkflowStore(orch.db);
    const workflow = wfStore.get(id);
    if (!workflow) throw new Error(`RequirementSpecWorkflow not found: ${id}`);
    return {workflow};
  }
  if (cmd === 'req' && sub === 'start') {
    const lead = new ReqLeadOrchestrator();
    const meeting = lead.startMeeting({
      workspacePath: strFlag(flags, 'workspace') ?? process.cwd(),
      changeId: strFlag(flags, 'change-id'),
      rawRequest:
        strFlag(flags, 'request') ??
        (positionals.slice(2).join(' ') || 'Incremental feature request'),
      modules: parseList(strFlag(flags, 'modules')),
      runtimeEnvSetup: strFlag(flags, 'env'),
    });
    return {meeting};
  }
  if (
    cmd === 'req' &&
    (sub === 'review' ||
      sub === 'decide' ||
      sub === 'freeze' ||
      sub === 'handoff' ||
      sub === 'readiness')
  ) {
    throw new Error(
      `req ${sub} requires live daemon API (set HARNESSLESS_API_URL and HARNESSLESS_SESSION_TOKEN)`,
    );
  }
  if (cmd === 'task' && sub === 'list') {
    const runId = strFlag(flags, 'run');
    if (!runId) throw new Error('--run is required');
    return {
      tasks: orch.listTasks(runId, {
        readyOnly: boolFlag(flags, 'ready'),
        status: strFlag(flags, 'status') as OrchTaskStatus | undefined,
      }),
    };
  }
  if (cmd === 'dispatch' && sub === 'fail') {
    const dispatchId = strFlag(flags, 'dispatch');
    if (!dispatchId) throw new Error('--dispatch is required');
    return orch.failDispatch(
      dispatchId,
      strFlag(flags, 'error') ?? 'Worker failed',
    );
  }
  if (cmd === 'dispatch') {
    const runId = strFlag(flags, 'run');
    const taskId = strFlag(flags, 'task');
    const to = strFlag(flags, 'to');
    if (!runId || !taskId || !to) {
      throw new Error('--run, --task, and --to are required');
    }
    return orch.dispatchTask({
      runId,
      taskId,
      providerKey: normalizeProviderKey(strFlag(flags, 'provider') ?? 'codex'),
      assigneeHandle: to,
      worktreePath: strFlag(flags, 'worktree') ?? null,
      appThreadId: strFlag(flags, 'thread') ?? null,
      immediateStart: boolFlag(flags, 'immediate'),
    });
  }
  if (cmd === 'send') {
    const runId = strFlag(flags, 'run');
    const from = strFlag(flags, 'from');
    const subject = strFlag(flags, 'subject');
    if (!runId || !from || !subject) {
      throw new Error('--run, --from, and --subject are required');
    }
    const payload: Record<string, unknown> = {};
    if (strFlag(flags, 'task-id')) payload.taskId = strFlag(flags, 'task-id');
    if (strFlag(flags, 'dispatch-id'))
      payload.dispatchId = strFlag(flags, 'dispatch-id');
    if (strFlag(flags, 'outcome')) payload.outcome = strFlag(flags, 'outcome');
    if (strFlag(flags, 'files-modified'))
      payload.filesModified = parseList(strFlag(flags, 'files-modified'));
    if (strFlag(flags, 'report-path'))
      payload.reportPath = strFlag(flags, 'report-path');
    return orch.sendMessage({
      runId,
      fromHandle: from,
      toHandle: strFlag(flags, 'to'),
      type: (strFlag(flags, 'type') ?? 'status') as OrchMessageType,
      subject,
      body: strFlag(flags, 'body') ?? '',
      payload: Object.keys(payload).length > 0 ? payload : null,
      dispatchCapability: strFlag(flags, 'dispatch-capability'),
    });
  }
  if (cmd === 'check') {
    const runId = strFlag(flags, 'run');
    if (!runId) throw new Error('--run is required');
    let ack = null;
    const ackId = strFlag(flags, 'ack');
    if (ackId) {
      ack = orch.ackDelivery({
        deliveryId: ackId,
        consumerGeneration: numFlag(flags, 'generation'),
      });
    }
    if (boolFlag(flags, 'peek')) {
      return {
        ack,
        delivery: null,
        messages: orch.peekInbox({
          runId,
          toHandle: strFlag(flags, 'to'),
          unreadOnly: !boolFlag(flags, 'all'),
        }),
      };
    }
    const wait = boolFlag(flags, 'wait');
    const deadline = Date.now() + (numFlag(flags, 'timeout-ms') ?? 30_000);
    while (true) {
      const delivery = orch.claimDelivery({runId});
      if (!wait || delivery || Date.now() >= deadline) {
        return {ack, delivery, messages: delivery?.messages ?? []};
      }
      await delay(100);
    }
  }
  if (cmd === 'ask') {
    const runId = strFlag(flags, 'run');
    const resumeId = strFlag(flags, 'resume');
    let question = resumeId ? orch.getQuestion(resumeId) : null;
    if (resumeId && !question) {
      throw new Error(`Question ${resumeId} not found`);
    }
    if (!question) {
      const dispatchId = strFlag(flags, 'dispatch-id');
      const from = strFlag(flags, 'from');
      const text = strFlag(flags, 'question');
      if (!runId || !dispatchId || !from || !text) {
        throw new Error(
          '--run, --dispatch-id, --from, and --question (or --resume) are required',
        );
      }
      question = orch.askQuestion({
        runId,
        dispatchId,
        askerHandle: from,
        question: text,
        options: parseList(strFlag(flags, 'options')),
      });
    }
    if (boolFlag(flags, 'wait') && question.status === 'pending') {
      const deadline = Date.now() + (numFlag(flags, 'timeout-ms') ?? 30_000);
      while (Date.now() < deadline) {
        await delay(100);
        const latest = orch.getQuestion(question.messageId);
        if (latest && latest.status !== 'pending') {
          return {question: latest, resumed: Boolean(resumeId)};
        }
      }
    }
    return {question, resumed: Boolean(resumeId)};
  }
  if (cmd === 'reply') {
    const messageId = strFlag(flags, 'id');
    const from = strFlag(flags, 'from') ?? 'bot:chief-supervisor';
    const body = strFlag(flags, 'body');
    if (!messageId || !body) throw new Error('--id and --body are required');
    return {
      question: orch.answerQuestion({
        messageId,
        responderHandle: from,
        answerBody: body,
        consumerGeneration: numFlag(flags, 'generation'),
      }),
    };
  }
  if (cmd === 'handoff' && sub === 'append') {
    const threadId = strFlag(flags, 'thread');
    const content = strFlag(flags, 'content');
    if (!threadId || !content) {
      throw new Error('--thread and --content are required');
    }
    const role = (strFlag(flags, 'role') ?? 'assistant') as
      'user' | 'assistant' | 'system';
    const turn = orch.appendAppTurn({
      appThreadId: threadId,
      role,
      content,
      summary: strFlag(flags, 'summary'),
      providerKey: strFlag(flags, 'provider')
        ? normalizeProviderKey(strFlag(flags, 'provider'))
        : null,
      botId: strFlag(flags, 'bot') ?? null,
      dispatchId: strFlag(flags, 'dispatch') ?? null,
    });
    return {turn, spans: orch.getDelegationSpans(threadId)};
  }
  if (cmd === 'handoff' && sub === 'plan') {
    const threadId = strFlag(flags, 'thread');
    const provider = normalizeProviderKey(
      strFlag(flags, 'provider') ?? 'codex',
    );
    if (!threadId) throw new Error('--thread is required');
    return orch.prepareProviderHandoff({
      appThreadId: threadId,
      targetProvider: provider,
    });
  }
  if (cmd === 'handoff' && sub === 'commit') {
    const threadId = strFlag(flags, 'thread');
    const provider = normalizeProviderKey(
      strFlag(flags, 'provider') ?? 'codex',
    );
    if (!threadId) throw new Error('--thread is required');
    return {
      binding: orch.commitProviderTurnSync({
        appThreadId: threadId,
        providerKey: provider,
        nativeSessionId: strFlag(flags, 'native-session') ?? null,
        syncedThroughTurnSeq: numFlag(flags, 'through') ?? 0,
        promptCacheTtlMs: numFlag(flags, 'ttl-ms'),
      }),
    };
  }
  if (cmd === 'handoff' && sub === 'spans') {
    const threadId = strFlag(flags, 'thread');
    if (!threadId) throw new Error('--thread is required');
    return {
      appThreadId: threadId,
      spans: orch.getDelegationSpans(threadId),
      providers: orch.listProviderThreads(threadId),
    };
  }
  throw new Error(`Unknown harnessless command: ${positionals.join(' ')}`);
}

const isEntry =
  process.argv[1] &&
  (process.argv[1].endsWith('harnessless.mjs') ||
    process.argv[1].endsWith('harnessless.ts'));

if (isEntry) {
  runForgeOrchCli(process.argv.slice(2))
    .then(code => {
      process.exitCode = code;
    })
    .catch(err => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`${JSON.stringify({ok: false, error: msg})}\n`);
      process.exitCode = 1;
    });
}
