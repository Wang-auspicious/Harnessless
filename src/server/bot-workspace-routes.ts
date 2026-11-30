import type {IncomingMessage, ServerResponse} from 'node:http';
import {basename} from 'node:path';
import type {MasterAgentEngine} from '../engines/master-agent.ts';
import {listChiefThreads} from '../engines/chief-thread-tools.ts';
import {botDocumentName, type BotSettings} from '../engines/bot-workspace.ts';
import {discoverLocalClisAsync} from '../engines/local-cli-discovery.ts';
import type {BotControlView, BotThreadView} from '../shared/bot-workspace.ts';
import {ForgeError} from '../shared/errors.ts';
import {asRecord, reqString} from '../shared/validation.ts';
import type {V4RouteHelpers} from './v4-routes.ts';

async function settings(
  body: Record<string, unknown>,
  creating: boolean,
): Promise<Partial<BotSettings>> {
  const values: Partial<BotSettings> = {};
  if (creating || body.name !== undefined)
    values.name = reqString(body, 'name', 100);
  if (
    creating ||
    body.primaryCli !== undefined ||
    body.fallbackCli !== undefined ||
    body.model !== undefined
  ) {
    const {clis} = await discoverLocalClisAsync();
    const ready = clis.filter(c => c.available && c.authReady);
    const primary = ready.find(c => c.id === body.primaryCli);
    if (!primary)
      throw new ForgeError(
        'SETUP_REQUIRED',
        'Select a locally detected, authenticated CLI.',
        409,
      );
    values.primaryCli = primary.id;
    const model = body.model ?? '';
    if (
      typeof model !== 'string' ||
      (model &&
        model !== primary.defaultModel &&
        !primary.models.some(
          m => m.id === model && m.authReady !== false && m.reachable !== false,
        ))
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Model is not available on this CLI.',
      );
    values.model = model;
    if (body.fallbackCli === null || body.fallbackCli === undefined)
      values.fallbackCli = null;
    else {
      const fallback = ready.find(c => c.id === body.fallbackCli);
      if (!fallback)
        throw new ForgeError(
          'SETUP_REQUIRED',
          'Fallback CLI is unavailable.',
          409,
        );
      values.fallbackCli = fallback.id;
    }
  }
  if (body.vendorBrand !== undefined)
    values.vendorBrand = reqString(body, 'vendorBrand', 64);
  if (body.maxConcurrency !== undefined) {
    if (typeof body.maxConcurrency !== 'number')
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Expected a numeric concurrency limit',
      );
    values.maxConcurrency = body.maxConcurrency;
  }
  if (body.status !== undefined) {
    if (body.status !== 'enabled' && body.status !== 'paused')
      throw new ForgeError('VALIDATION_ERROR', 'Invalid bot status');
    values.status = body.status;
  }
  return values;
}

function control(master: MasterAgentEngine, botId: string): BotControlView {
  const bots = master.botWorkspaces.list();
  master.botWorkspaces.get(botId);
  const store = master.getStore();
  const sessions = master
    .listSessions()
    .filter(s => s.sessionKind === 'workspace');
  const owned = listChiefThreads(store).filter(
    th =>
      !['done', 'completed', 'closed', 'cancelled', 'archived'].includes(
        th.status,
      ),
  );
  const rows: (BotThreadView & {owners: string[]})[] = [];
  for (const s of sessions) {
    const managed = owned.filter(th => th.sessionId === s.id);
    const swarm = master.swarm
      .listThreads(s.id)
      .filter(th =>
        ['queued', 'running', 'awaiting_human'].includes(th.status),
      );
    const plan = s.activePlanId ? store.v4.getTaskPlan(s.activePlanId) : null;
    const running = plan?.tasks.filter(t => t.status === 'running') ?? [];
    if (
      !managed.length &&
      !swarm.length &&
      !running.length &&
      s.stage !== 'executing'
    )
      continue;
    const graph = master.superagent.getTwinGraph(s.id, 'zh-CN');
    const checkpoint =
      graph.nodes.find(n => n.id === graph.activeNodeId)?.code ?? null;
    const metrics = {
      sessionId: s.id,
      repo: store.getRepository(s.repoId)?.name || basename(s.workspacePath),
      checkpoint,
      contextBudgetPct:
        graph.executor.contextBudgetPct > 0
          ? graph.executor.contextBudgetPct
          : null,
    };
    for (const th of managed)
      rows.push({
        ...metrics,
        id: th.id,
        title: th.title,
        branch: th.branch,
        worktreePath: th.worktreePath,
        terminalId: th.terminalId,
        stage: th.status,
        mode: th.mode,
        owners: [th.botId],
        activeWorkers: null,
      });
    for (const th of swarm.filter(
      th => !managed.some(m => m.id === th.threadId),
    ))
      rows.push({
        ...metrics,
        id: th.threadId,
        title: th.title,
        branch: null,
        worktreePath: s.workspacePath,
        terminalId: null,
        stage: th.status,
        mode: null,
        owners: [th.activeAgentId, ...th.subagents],
        activeWorkers: th.status === 'running' && th.activeAgentId ? 1 : null,
      });
    if (!managed.length && !swarm.length)
      rows.push({
        ...metrics,
        id: s.id,
        title: s.title,
        branch: running[0]?.worktreeBranch ?? null,
        worktreePath: running[0]?.worktreePath ?? s.workspacePath,
        terminalId: null,
        stage: s.stage,
        mode: null,
        owners: [],
        activeWorkers: running.length,
      });
  }
  const visible = (id: string) =>
    rows.filter(r => id === 'chief-supervisor' || r.owners.includes(id));
  return {
    bots: bots.map(m => ({
      ...m,
      skills: master.botWorkspaces.listSkills(m.id).length,
      activeThreads: visible(m.id).length,
    })),
    heartbeat: master.chiefHeartbeat.status(),
    threads: visible(botId).map(({owners: _, ...r}) => r),
  };
}

export async function handleBotWorkspaceRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  master: MasterAgentEngine,
  h: V4RouteHelpers,
): Promise<boolean> {
  const sub = url.pathname
    .slice('/api/v4/bots'.length)
    .split('/')
    .filter(Boolean)
    .map(decodeURIComponent);
  const [id, action, file, verb] = sub;
  const store = master.botWorkspaces;
  const send = (data: unknown, status = 200) => {
    h.sendJson(res, status, data);
    return true;
  };
  const body = async () => asRecord(await h.readJsonBody(req));
  if (id === 'templates' && sub.length === 1 && req.method === 'GET')
    return send({templates: store.templates()});
  if (!id && req.method === 'GET') return send({bots: store.list()});
  if (!id && req.method === 'POST') {
    const b = await body();
    return send(
      {
        bot: store.create(
          reqString(b, 'templateId', 64),
          await settings(b, true),
        ),
      },
      201,
    );
  }
  if (id === 'state' && sub.length === 1 && req.method === 'GET')
    return send(
      control(master, url.searchParams.get('botId') || 'chief-supervisor'),
    );
  if (
    id === 'chief-supervisor' &&
    action === 'heartbeat' &&
    req.method === 'POST' &&
    sub.length === 2
  ) {
    const b = await body();
    if (b.action === 'trigger') await master.chiefHeartbeat.trigger();
    else if (b.action === 'pause' || b.action === 'resume')
      master.chiefHeartbeat.setPaused(b.action === 'pause');
    else throw new ForgeError('VALIDATION_ERROR', 'Unknown heartbeat action');
    return send(master.chiefHeartbeat.status());
  }
  if (id && !action) {
    if (req.method === 'GET')
      return send({bot: store.get(id), skills: store.listSkills(id)});
    if (req.method === 'PATCH')
      return send({bot: store.update(id, await settings(await body(), false))});
    if (req.method === 'DELETE') {
      store.archive(id);
      return send({archived: id});
    }
  }
  if (id && action === 'search' && sub.length === 2 && req.method === 'GET')
    return send({results: store.search(id, url.searchParams.get('q') ?? '')});
  if (id && action === 'documents' && file && sub.length <= 4) {
    const name = botDocumentName(file);
    if (req.method === 'GET' && !verb) return send(store.document(id, name));
    if (req.method === 'GET' && verb === 'history')
      return send({versions: store.history(id, name)});
    if (req.method === 'PUT' && !verb) {
      const b = await body();
      if (typeof b.content !== 'string')
        throw new ForgeError('VALIDATION_ERROR', 'Expected document text');
      return send(
        store.writeDocument(
          id,
          name,
          b.content,
          reqString(b, 'expectedRevision', 64),
        ),
      );
    }
    if (req.method === 'POST' && verb === 'restore') {
      const b = await body();
      return send(
        store.restore(
          id,
          name,
          reqString(b, 'versionId', 64),
          reqString(b, 'expectedRevision', 64),
        ),
      );
    }
  }
  throw new ForgeError('NOT_FOUND', 'Unknown bot workspace route', 404);
}
