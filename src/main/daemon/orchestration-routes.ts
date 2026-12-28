import type {IncomingMessage, ServerResponse} from 'node:http';
import {runConsistencyGate} from '../spec-workflow/doc-consistency-gate.ts';
import type {MasterAgentEngine} from '../bots/master-agent.ts';
import {
  createStarterBoardContent,
  initProjectBaselineDocs,
  listProjectDocs,
  readProjectDoc,
  writeProjectDoc,
} from '../spec-workflow/project-docs-workspace.ts';
import {
  ReqLeadOrchestrator,
  type ReqRequirementSpec,
} from '../spec-workflow/req-lead-orchestrator.ts';
import {parseTasksMarkdown} from '../orchestration/spec-task-graph.ts';
import {
  ORCHESTRATION_CLI_VERSION,
  buildOrchestrationSkillGuide,
  normalizeProviderKey,
  type OrchMessageType,
  type OrchTaskStatus,
} from '../orchestration/index.ts';
import {ForgeError} from '../../shared/errors.ts';
import {getEventLoopWatchdogSnapshot} from './event-loop-watchdog.ts';
import {getActiveWalDiagnostics} from '../persistence/wal-checkpoint-worker.ts';
import {sharedProcessGrowthBreaker} from '../providers/process-growth-breaker.ts';
import {
  asRecord,
  optString,
  reqEnum,
  reqString,
} from '../../shared/validation.ts';
import type {V4RouteHelpers} from './v4-routes.ts';
import {readQualityBinding} from '../verification/testing/acceptance-plan.ts';

const reqLeadByMaster = new WeakMap<MasterAgentEngine, ReqLeadOrchestrator>();
function getReqLead(master: MasterAgentEngine): ReqLeadOrchestrator {
  let inst = reqLeadByMaster.get(master);
  if (!inst) {
    inst = new ReqLeadOrchestrator();
    reqLeadByMaster.set(master, inst);
  }
  return inst;
}

function optStr(
  obj: Record<string, unknown>,
  key: string,
  maxLen = 16_000,
): string | undefined {
  const val = optString(obj, key, '', maxLen);
  return val.length > 0 ? val : undefined;
}

function parseStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string')
      .map(s => s.trim())
      .filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return value
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
  }
  return [];
}

export async function handleOrchestrationRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  master: MasterAgentEngine,
  helpers: V4RouteHelpers,
): Promise<boolean> {
  const path = url.pathname;
  if (
    path !== '/api/v4/orchestration' &&
    !path.startsWith('/api/v4/orchestration/')
  ) {
    return false;
  }

  const orch = master.orchestration;

  if (req.method === 'GET' && path === '/api/v4/orchestration/status') {
    const runs = orch.listRuns();
    helpers.sendJson(res, 200, {
      ok: true,
      version: ORCHESTRATION_CLI_VERSION,
      activeRunCount: runs.filter(r => r.status === 'active').length,
      totalRunCount: runs.length,
      eventLoop: getEventLoopWatchdogSnapshot(),
      wal: getActiveWalDiagnostics(),
      processGrowth: sharedProcessGrowthBreaker.snapshot(),
    });
    return true;
  }

  if (
    req.method === 'GET' &&
    path === '/api/v4/orchestration/skills/orchestration'
  ) {
    const cli = url.searchParams.get('cli') || 'harnessless';
    helpers.sendJson(res, 200, {
      name: 'orchestration',
      version: ORCHESTRATION_CLI_VERSION,
      guide: buildOrchestrationSkillGuide(cli),
    });
    return true;
  }

  if (req.method === 'GET' && path === '/api/v4/orchestration/runs') {
    const sessionId = url.searchParams.get('sessionId');
    helpers.sendJson(res, 200, {runs: orch.listRuns(sessionId)});
    return true;
  }

  if (req.method === 'POST' && path === '/api/v4/orchestration/runs') {
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const objective = reqString(body, 'objective', 2000);
    const requestId = optStr(body, 'requestId', 120);
    const callerId = optStr(body, 'callerId', 120) ?? 'http-client';
    const {replayed, result} = orch.runIdempotent({
      callerId,
      requestId,
      method: 'run.create',
      payload: body,
      execute: () =>
        orch.createRun({
          objective,
          sessionId: optStr(body, 'sessionId', 120) ?? null,
          coordinatorBotId: optStr(body, 'coordinatorBotId', 120),
          coordinatorHandle: optStr(body, 'coordinatorHandle', 120),
        }),
    });
    helpers.sendJson(res, 200, {run: result, replayed});
    return true;
  }

  const runMatch = /^\/api\/v4\/orchestration\/runs\/([^/]+)$/.exec(path);
  if (req.method === 'GET' && runMatch) {
    const runId = decodeURIComponent(runMatch[1]!);
    const snapshot = orch.getRunSnapshot(runId);
    if (!snapshot) {
      throw new ForgeError('NOT_FOUND', `Run ${runId} not found`, 404);
    }
    helpers.sendJson(res, 200, snapshot);
    return true;
  }

  const takeoverMatch =
    /^\/api\/v4\/orchestration\/runs\/([^/]+)\/takeover$/.exec(path);
  if (req.method === 'POST' && takeoverMatch) {
    const runId = decodeURIComponent(takeoverMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const run = orch.takeoverRun({
      runId,
      newCoordinatorHandle: reqString(body, 'newCoordinatorHandle', 120),
      newCoordinatorBotId: optStr(body, 'newCoordinatorBotId', 120),
    });
    helpers.sendJson(res, 200, {run});
    return true;
  }

  const tasksMatch = /^\/api\/v4\/orchestration\/runs\/([^/]+)\/tasks$/.exec(
    path,
  );
  if (tasksMatch) {
    const runId = decodeURIComponent(tasksMatch[1]!);
    if (req.method === 'GET') {
      const readyOnly = url.searchParams.get('ready') === '1';
      const status = url.searchParams.get('status') as OrchTaskStatus | null;
      helpers.sendJson(res, 200, {
        tasks: orch.listTasks(runId, {
          readyOnly,
          status: status ?? undefined,
        }),
      });
      return true;
    }
    if (req.method === 'POST') {
      const body = asRecord(await helpers.readJsonBody(req), 'body');
      const task = orch.createTask({
        runId,
        title: reqString(body, 'title', 200),
        spec: reqString(body, 'spec', 16000),
        deps: parseStringArray(body.deps),
        parentTaskId: optStr(body, 'parentTaskId', 120) ?? null,
        quality:
          body.quality === undefined
            ? undefined
            : readQualityBinding(body.quality),
        assignedProvider:
          typeof body.provider === 'string'
            ? normalizeProviderKey(body.provider)
            : null,
      });
      helpers.sendJson(res, 200, {task});
      return true;
    }
  }

  const dispatchMatch =
    /^\/api\/v4\/orchestration\/runs\/([^/]+)\/dispatch$/.exec(path);
  if (req.method === 'POST' && dispatchMatch) {
    const runId = decodeURIComponent(dispatchMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const dispatched = orch.dispatchTask({
      runId,
      taskId: reqString(body, 'taskId', 120),
      providerKey: normalizeProviderKey(
        optStr(body, 'provider', 64) ?? 'codex',
      ),
      assigneeHandle: reqString(body, 'assigneeHandle', 120),
      worktreePath: optStr(body, 'worktreePath', 500) ?? null,
      appThreadId: optStr(body, 'appThreadId', 120) ?? null,
      immediateStart: body.immediateStart === true,
      enqueueOutbox: body.enqueueOutbox !== false,
    });
    helpers.sendJson(res, 200, dispatched);
    return true;
  }

  const failDispatchMatch =
    /^\/api\/v4\/orchestration\/dispatches\/([^/]+)\/fail$/.exec(path);
  if (req.method === 'POST' && failDispatchMatch) {
    const dispatchId = decodeURIComponent(failDispatchMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const failed = orch.failDispatch(
      dispatchId,
      optStr(body, 'error', 2000) ?? 'Worker failed',
    );
    helpers.sendJson(res, 200, failed);
    return true;
  }

  const sendMatch = /^\/api\/v4\/orchestration\/runs\/([^/]+)\/send$/.exec(
    path,
  );
  if (req.method === 'POST' && sendMatch) {
    const runId = decodeURIComponent(sendMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const sent = orch.sendMessage({
      runId,
      fromHandle: reqString(body, 'fromHandle', 120),
      toHandle: optStr(body, 'toHandle', 120),
      type: (optStr(body, 'type', 64) ?? 'status') as OrchMessageType,
      subject: reqString(body, 'subject', 240),
      body: optStr(body, 'body', 16000) ?? '',
      threadId: optStr(body, 'threadId', 120) ?? null,
      payload:
        body.payload &&
        typeof body.payload === 'object' &&
        !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : null,
      dispatchCapability: optStr(body, 'dispatchCapability', 160),
    });
    helpers.sendJson(res, 200, sent);
    return true;
  }

  const checkMatch = /^\/api\/v4\/orchestration\/runs\/([^/]+)\/check$/.exec(
    path,
  );
  if (req.method === 'POST' && checkMatch) {
    const runId = decodeURIComponent(checkMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    let ackResult = null;
    const ackDeliveryId = optStr(body, 'ackDeliveryId', 120);
    if (ackDeliveryId) {
      ackResult = orch.ackDelivery({
        deliveryId: ackDeliveryId,
        consumerGeneration:
          typeof body.consumerGeneration === 'number'
            ? body.consumerGeneration
            : undefined,
      });
    }
    if (body.peek === true) {
      const messages = orch.peekInbox({
        runId,
        toHandle: optStr(body, 'toHandle', 120),
        unreadOnly: body.all !== true,
      });
      helpers.sendJson(res, 200, {ack: ackResult, messages, delivery: null});
      return true;
    }
    const delivery = orch.claimDelivery({
      runId,
      limit: typeof body.limit === 'number' ? body.limit : 50,
    });
    helpers.sendJson(res, 200, {
      ack: ackResult,
      delivery,
      messages: delivery?.messages ?? [],
    });
    return true;
  }

  const approvalMatch =
    /^\/api\/v4\/orchestration\/runs\/([^/]+)\/worker-approvals(?:\/([^/]+))?$/.exec(
      path,
    );
  if (approvalMatch && req.method === 'POST') {
    const runId = decodeURIComponent(approvalMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req));
    const dispatch = orch.getActiveWorkerDispatch(
      runId,
      reqString(body, 'dispatchId', 120),
      reqString(body, 'dispatchCapability', 160),
    );
    if (!dispatch)
      throw new ForgeError(
        'POLICY_DENIED',
        'An active dispatch capability is required.',
        403,
      );
    const worker = orch.db
      .prepare(
        `SELECT id, session_id, bot_id, source_post_id, source_session_id
      FROM chief_threads WHERE dispatch_id=? AND status='running'`,
      )
      .get(dispatch.id);
    if (!worker)
      throw new ForgeError(
        'CONFLICT',
        'The dispatch is not attached to a running work thread.',
        409,
      );
    const sessionId = String(worker.session_id);
    const threadId = String(worker.id);
    const registry = master.commands.registry;
    if (approvalMatch[2]) {
      const approval = registry
        .listApprovals(sessionId)
        .find(
          item =>
            item.approvalId === decodeURIComponent(approvalMatch[2]!) &&
            item.threadId === threadId,
        );
      if (!approval)
        throw new ForgeError(
          'NOT_FOUND',
          'Approval not found for this worker.',
          404,
        );
      helpers.sendJson(res, 200, {approval});
      return true;
    }

    const commandId = reqEnum(body, 'commandId', [
      'doc.block.edit',
      'packet.spec.freeze',
    ] as const);
    const requestId = reqString(body, 'requestId', 120);
    const timeout = body.timeoutMs;
    if (
      timeout !== undefined &&
      (typeof timeout !== 'number' ||
        !Number.isInteger(timeout) ||
        timeout < 1000 ||
        timeout > 600_000)
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Worker approval timeout must be between 1000 and 600000 ms.',
        400,
      );
    const idempotencyKey = `worker:${dispatch.id}:${requestId}`;
    const result = await registry.dispatch(
      {
        sessionId,
        commandId,
        threadId,
        idempotencyKey,
        args: asRecord(body.args, 'args'),
        sourcePostId:
          worker.source_session_id === sessionId && worker.source_post_id
            ? String(worker.source_post_id)
            : undefined,
        actor: {
          id: String(worker.bot_id),
          kind: 'agent',
          role: commandId === 'packet.spec.freeze' ? 'architect' : undefined,
        },
      },
      {
        workerDispatchId: dispatch.id,
      },
    );

    if (result.status !== 'pending_approval') {
      helpers.sendJson(res, result.status === 'rejected' ? 409 : 200, result);
      return true;
    }
    const approval = result.approval;
    const subject = 'Worker permission request ' + approval.approvalId;
    const seen = orch.db
      .prepare(
        "SELECT 1 FROM orch_messages WHERE run_id=? AND subject=? AND type='escalation'",
      )
      .get(runId, subject);
    if (!seen && approval.status === 'pending') {
      orch.sendMessage({
        runId,
        fromHandle: dispatch.assigneeHandle,
        type: 'escalation',
        priority: 'high',
        subject,
        threadId,
        body: JSON.stringify({
          approvalId: approval.approvalId,
          revision: approval.revision,
          threadId,
          commandId,
          expiresAt: approval.expiresAt || null,
          mayAllow:
            approval.coordinatorMayAllow &&
            registry.coordinatorApprovalsEnabled(),
        }),
        payload: {dispatchId: dispatch.id, approvalId: approval.approvalId},
      });
      master.collab.onChiefBatchReady?.(runId);
    }
    helpers.sendJson(res, 202, {approval});
    return true;
  }

  const askMatch = /^\/api\/v4\/orchestration\/runs\/([^/]+)\/ask$/.exec(path);
  if (req.method === 'POST' && askMatch) {
    const runId = decodeURIComponent(askMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const resumeId = optStr(body, 'resumeMessageId', 120);
    if (resumeId) {
      const existing = orch.getQuestion(resumeId);
      if (!existing) {
        throw new ForgeError(
          'NOT_FOUND',
          `Question ${resumeId} not found`,
          404,
        );
      }
      helpers.sendJson(res, 200, {question: existing, resumed: true});
      return true;
    }
    const created = orch.askQuestion({
      runId,
      dispatchId: reqString(body, 'dispatchId', 120),
      askerHandle: reqString(body, 'askerHandle', 120),
      question: reqString(body, 'question', 4000),
      options: parseStringArray(body.options),
    });
    helpers.sendJson(res, 200, {question: created, resumed: false});
    return true;
  }

  const questionGetMatch =
    /^\/api\/v4\/orchestration\/questions\/([^/]+)$/.exec(path);
  if (req.method === 'GET' && questionGetMatch) {
    const messageId = decodeURIComponent(questionGetMatch[1]!);
    const question = orch.getQuestion(messageId);
    if (!question) {
      throw new ForgeError('NOT_FOUND', `Question ${messageId} not found`, 404);
    }
    helpers.sendJson(res, 200, {question});
    return true;
  }

  const replyMatch =
    /^\/api\/v4\/orchestration\/questions\/([^/]+)\/reply$/.exec(path);
  if (req.method === 'POST' && replyMatch) {
    const messageId = decodeURIComponent(replyMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const question = orch.answerQuestion({
      messageId,
      responderHandle: reqString(body, 'responderHandle', 120),
      answerBody: reqString(body, 'answerBody', 16000),
      consumerGeneration:
        typeof body.consumerGeneration === 'number'
          ? body.consumerGeneration
          : undefined,
    });
    helpers.sendJson(res, 200, {question});
    return true;
  }

  const turnsMatch = /^\/api\/v4\/orchestration\/threads\/([^/]+)\/turns$/.exec(
    path,
  );
  if (turnsMatch) {
    const appThreadId = decodeURIComponent(turnsMatch[1]!);
    if (req.method === 'GET') {
      const after = Number(url.searchParams.get('after') ?? '0') || 0;
      helpers.sendJson(res, 200, {
        appThreadId,
        turns: orch.listAppTurns(appThreadId, after),
        spans: orch.getDelegationSpans(appThreadId),
        providers: orch.listProviderThreads(appThreadId),
      });
      return true;
    }
    if (req.method === 'POST') {
      const body = asRecord(await helpers.readJsonBody(req), 'body');
      const role = optStr(body, 'role', 32) ?? 'assistant';
      if (role !== 'user' && role !== 'assistant' && role !== 'system') {
        throw new ForgeError('VALIDATION_ERROR', `Invalid turn role ${role}`);
      }
      const turn = orch.appendAppTurn({
        appThreadId,
        role,
        content: reqString(body, 'content', 64000),
        summary: optStr(body, 'summary', 2000),
        providerKey:
          typeof body.provider === 'string'
            ? normalizeProviderKey(body.provider)
            : null,
        botId: optStr(body, 'botId', 120) ?? null,
        dispatchId: optStr(body, 'dispatchId', 120) ?? null,
        postId: optStr(body, 'postId', 120) ?? null,
      });
      helpers.sendJson(res, 200, {
        turn,
        spans: orch.getDelegationSpans(appThreadId),
      });
      return true;
    }
  }

  const handoffMatch =
    /^\/api\/v4\/orchestration\/threads\/([^/]+)\/handoff$/.exec(path);
  if (req.method === 'GET' && handoffMatch) {
    const appThreadId = decodeURIComponent(handoffMatch[1]!);
    const provider = normalizeProviderKey(
      url.searchParams.get('provider') ?? 'codex',
    );
    helpers.sendJson(
      res,
      200,
      orch.prepareProviderHandoff({appThreadId, targetProvider: provider}),
    );
    return true;
  }

  const syncMatch = /^\/api\/v4\/orchestration\/threads\/([^/]+)\/sync$/.exec(
    path,
  );
  if (req.method === 'POST' && syncMatch) {
    const appThreadId = decodeURIComponent(syncMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const binding = orch.commitProviderTurnSync({
      appThreadId,
      providerKey: normalizeProviderKey(reqString(body, 'provider', 64)),
      nativeSessionId: optStr(body, 'nativeSessionId', 240) ?? null,
      resumeCursor: body.resumeCursor,
      syncedThroughTurnSeq:
        typeof body.syncedThroughTurnSeq === 'number'
          ? body.syncedThroughTurnSeq
          : 0,
      promptCacheTtlMs:
        typeof body.promptCacheTtlMs === 'number'
          ? body.promptCacheTtlMs
          : undefined,
    });
    helpers.sendJson(res, 200, {binding});
    return true;
  }

  const spansMatch = /^\/api\/v4\/orchestration\/threads\/([^/]+)\/spans$/.exec(
    path,
  );
  if (req.method === 'GET' && spansMatch) {
    const appThreadId = decodeURIComponent(spansMatch[1]!);
    helpers.sendJson(res, 200, {
      appThreadId,
      spans: orch.getDelegationSpans(appThreadId),
      providers: orch.listProviderThreads(appThreadId),
    });
    return true;
  }

  /* ---- Wave 3: Project Docs & Boards Vault Routes ---- */
  if (req.method === 'GET' && path === '/api/v4/orchestration/docs/tree') {
    const ws = url.searchParams.get('workspacePath')?.trim() || '';
    if (!ws) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'workspacePath is required',
        400,
      );
    }
    helpers.sendJson(res, 200, listProjectDocs(ws));
    return true;
  }

  if (req.method === 'GET' && path === '/api/v4/orchestration/docs/read') {
    const ws = url.searchParams.get('workspacePath')?.trim() || '';
    const rel = url.searchParams.get('path')?.trim() || '';
    if (!ws || !rel) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'workspacePath and path are required',
        400,
      );
    }
    const doc = readProjectDoc(ws, rel);
    const parsedTasks =
      !doc.isBoard &&
      (rel.toLowerCase().endsWith('tasks.md') ||
        doc.frontmatter?.type === 'tasks')
        ? parseTasksMarkdown(doc.body)
        : null;
    helpers.sendJson(res, 200, {doc, parsedTasks});
    return true;
  }

  if (req.method === 'POST' && path === '/api/v4/orchestration/docs/write') {
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const ws = reqString(body, 'workspacePath', 512);
    const rel = reqString(body, 'path', 260);
    const rawContent =
      typeof body.content === 'string'
        ? body.content
        : rel.toLowerCase().endsWith('.board')
          ? createStarterBoardContent(optStr(body, 'title', 120) ?? 'Board')
          : '';
    const doc = writeProjectDoc(ws, rel, rawContent);
    const tree = listProjectDocs(ws);
    helpers.sendJson(res, 200, {doc, tree});
    return true;
  }

  if (
    req.method === 'POST' &&
    path === '/api/v4/orchestration/docs/init-baseline'
  ) {
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const ws = reqString(body, 'workspacePath', 512);
    const subDir = optStr(body, 'subDir', 64) ?? 'docs';
    const created = initProjectBaselineDocs(ws, subDir);
    const tree = listProjectDocs(ws);
    helpers.sendJson(res, 200, {created, tree});
    return true;
  }

  if (
    req.method === 'POST' &&
    path === '/api/v4/orchestration/docs/consistency'
  ) {
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const changeDir = reqString(body, 'changeDir', 512);
    const report = runConsistencyGate(changeDir);
    helpers.sendJson(res, 200, {report});
    return true;
  }

  /* ---- Wave 4: Req Lead Bot Convergent Requirements Meetings ---- */
  if (path === '/api/v4/orchestration/req/meetings') {
    const reqLead = getReqLead(master);
    if (req.method === 'GET') {
      helpers.sendJson(res, 200, {meetings: reqLead.listSessions()});
      return true;
    }
    if (req.method === 'POST') {
      const body = asRecord(await helpers.readJsonBody(req), 'body');
      const meeting = reqLead.startMeeting({
        workspacePath: reqString(body, 'workspacePath', 512),
        changeId: optStr(body, 'changeId', 120),
        rawRequest: reqString(body, 'rawRequest', 8000),
        modules: parseStringArray(body.modules),
        requirements: Array.isArray(body.requirements)
          ? (body.requirements as ReqRequirementSpec[])
          : undefined,
        runtimeEnvSetup: optStr(body, 'runtimeEnvSetup', 2000),
        nonGoals: parseStringArray(body.nonGoals),
        humanDecisionsNeeded: Array.isArray(body.humanDecisionsNeeded)
          ? (body.humanDecisionsNeeded as Array<{
              topic: string;
              question: string;
            }>)
          : undefined,
      });
      helpers.sendJson(res, 200, {meeting});
      return true;
    }
  }

  const reqDecideMatch =
    /^\/api\/v4\/orchestration\/req\/meetings\/([^/]+)\/decide$/.exec(path);
  if (req.method === 'POST' && reqDecideMatch) {
    const id = decodeURIComponent(reqDecideMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const answers =
      body.answers && typeof body.answers === 'object'
        ? (body.answers as Record<string, string>)
        : {};
    const confirmInitialSpec = body.confirmInitialSpec !== false;
    const meeting = getReqLead(master).submitHumanDecision(
      id,
      answers,
      confirmInitialSpec,
    );
    helpers.sendJson(res, 200, {meeting});
    return true;
  }

  /* ---- Requirement-to-Spec Closed-Loop Workflows ---- */
  if (req.method === 'POST' && path === '/api/v4/orchestration/req/ground') {
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const workspacePath = reqString(body, 'workspacePath', 512);
    const grounding = await master.specWorkflows.groundWorkspace(workspacePath);
    helpers.sendJson(res, 200, {grounding});
    return true;
  }

  if (req.method === 'GET' && path === '/api/v4/orchestration/req/readiness') {
    const workspacePath = url.searchParams.get('workspacePath')?.trim() || '';
    const changeId = url.searchParams.get('changeId')?.trim() || '';
    if (!workspacePath || !changeId) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'workspacePath and changeId are required',
        400,
      );
    }
    const readiness = master.specWorkflows.checkDispatchReadiness(
      workspacePath,
      changeId,
    );
    helpers.sendJson(res, 200, {readiness});
    return true;
  }

  if (path === '/api/v4/orchestration/req/workflows') {
    if (req.method === 'GET') {
      const workspacePath =
        url.searchParams.get('workspacePath')?.trim() || undefined;
      const workflows = master.specWorkflows.listWorkflows(workspacePath);
      helpers.sendJson(res, 200, {workflows});
      return true;
    }
    if (req.method === 'POST') {
      const body = asRecord(await helpers.readJsonBody(req), 'body');
      const workflow = await master.specWorkflows.startWorkflow({
        workspacePath: reqString(body, 'workspacePath', 512),
        changeId: optStr(body, 'changeId', 120),
        independent: body.independent === true,
        rawRequest: reqString(body, 'rawRequest', 96_000),
        modules: parseStringArray(body.modules),
        requirements: Array.isArray(body.requirements)
          ? (body.requirements as ReqRequirementSpec[])
          : undefined,
        acceptancePlan: body.acceptancePlan,
        runtimeEnvSetup: optStr(body, 'runtimeEnvSetup', 2000),
        nonGoals: parseStringArray(body.nonGoals),
        humanDecisionsNeeded: Array.isArray(body.humanDecisionsNeeded)
          ? (body.humanDecisionsNeeded as Array<{
              topic: string;
              question: string;
            }>)
          : undefined,
      });
      helpers.sendJson(res, 200, {workflow});
      return true;
    }
  }

  const wfDetailMatch =
    /^\/api\/v4\/orchestration\/req\/workflows\/([^/]+)$/.exec(path);
  if (req.method === 'GET' && wfDetailMatch) {
    const id = decodeURIComponent(wfDetailMatch[1]!);
    const workflow = master.specWorkflows.getWorkflow(id);
    helpers.sendJson(res, 200, {workflow});
    return true;
  }

  const wfReviewMatch =
    /^\/api\/v4\/orchestration\/req\/workflows\/([^/]+)\/review$/.exec(path);
  if (req.method === 'POST' && wfReviewMatch) {
    const id = decodeURIComponent(wfReviewMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const botIds = parseStringArray(body.botIds);
    const extraGuidance = optStr(body, 'extraGuidance', 4000);
    const workflow = await master.specWorkflows.runBotGroupReview(id, {
      skipUnchangedRejection: true,
      reviewStage:
        body.reviewStage === 'spec' ||
        body.reviewStage === 'tasks_and_test' ||
        body.reviewStage === 'full'
          ? body.reviewStage
          : undefined,
      botIds: botIds.length > 0 ? botIds : undefined,
      extraGuidance,
    });
    helpers.sendJson(res, 200, {workflow});
    return true;
  }

  const wfDecideMatch =
    /^\/api\/v4\/orchestration\/req\/workflows\/([^/]+)\/decide$/.exec(path);
  if (req.method === 'POST' && wfDecideMatch) {
    const id = decodeURIComponent(wfDecideMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const answers =
      body.answers && typeof body.answers === 'object'
        ? (body.answers as Record<string, string>)
        : undefined;
    const resolveFindings =
      body.resolveFindings && typeof body.resolveFindings === 'object'
        ? (body.resolveFindings as Record<string, string>)
        : undefined;
    const confirmSpec =
      typeof body.confirmSpec === 'boolean' ? body.confirmSpec : undefined;
    const workflow = master.specWorkflows.submitDecision(id, {
      answers,
      resolveFindings,
      confirmSpec,
      acceptancePlan: body.acceptancePlan,
      runtimeEnvSetup: optStr(body, 'runtimeEnvSetup', 2000),
      nonGoals: parseStringArray(body.nonGoals),
    });
    helpers.sendJson(res, 200, {workflow});
    return true;
  }

  const wfFreezeMatch =
    /^\/api\/v4\/orchestration\/req\/workflows\/([^/]+)\/freeze$/.exec(path);
  if (req.method === 'POST' && wfFreezeMatch) {
    const id = decodeURIComponent(wfFreezeMatch[1]!);
    await master.specWorkflows.prepareFreeze(id);
    const workflow = master.specWorkflows.freezeWorkflow(id);
    helpers.sendJson(res, 200, {workflow});
    return true;
  }

  const wfHandoffMatch =
    /^\/api\/v4\/orchestration\/req\/workflows\/([^/]+)\/handoff$/.exec(path);
  if (req.method === 'POST' && wfHandoffMatch) {
    const id = decodeURIComponent(wfHandoffMatch[1]!);
    const body = asRecord(await helpers.readJsonBody(req), 'body');
    const sessionId = optStr(body, 'sessionId', 120) ?? null;
    const result = await master.withWorkspaceSuite(
      sessionId,
      async (suiteStore, suiteEngine) =>
        master.specWorkflows.handoffToTasks(
          id,
          {
            listTasks: () => suiteStore.suite.listTasks(),
            createTask: input => suiteEngine.createTask(input),
            refreshTask: (id, input) => suiteEngine.refreshSpecTask(id, input),
          },
          {sessionId},
        ),
    );
    helpers.sendJson(res, 200, result);
    return true;
  }

  return false;
}
