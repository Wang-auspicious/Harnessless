import {currentRepository} from '../persistence/project-identity.ts';
import {isCliPermissionMode} from '../../shared/cli-permission-mode.ts';
import {parseComposerRun} from './composer-run-options.ts';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {basename} from 'node:path';
import type {MasterAgentEngine} from '../bots/master-agent.ts';
import {listUnifiedThreads} from '../bots/thread-projection.ts';
import {listChiefThreads} from '../bots/chief-thread-tools.ts';
import {resolveBotBridgeForHost} from '../bots/bot-bridge.ts';
import {botDocumentName, type BotSettings} from '../bots/bot-workspace.ts';
import {discoverLocalClisAsync} from '../providers/local-cli-discovery.ts';
import {
  BOT_ITEMS_STALE_OPTIONS,
  BOT_PERMISSION_MODES,
  normalizeBotAvatarColor,
  normalizeBotAvatarOutfit,
  parseBotAvatar,
  type BotItemAsk,
  type BotItemLinkKind,
  type BotItemPriority,
  type BotItemStatus,
  type BotItemsStaleSetting,
  type BotPermissionMode,
  type BotScheduleConfig,
} from '../../shared/bot-system.ts';
import {
  botHomeRoomId,
  botRoomSessionId,
  isBotHomeRoom,
  parseBotHomeRoomId,
  resolveCanonicalBotId,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupReplyMode,
  type BotGroupTurn,
  type BotSidebarBotSummary,
  type BotSidebarGroupSummary,
  type BotSidebarSignal,
  type BotSidebarSummaryPayload,
  type BotSidebarWorkerSummary,
} from '../../shared/bot-group.ts';
import {
  archiveSupersededFailedThreads,
  loadFrozenWorkflowCutoffs,
  normalizeCleanupPath,
  type FrozenWorkflowCutoffs,
} from '../session/superseded-thread-cleanup.ts';
import {BOT_TEMPLATE_SKILLS} from '../../shared/bot-templates.ts';
import type {
  BotControlView,
  BotThreadView,
} from '../../shared/bot-workspace.ts';
import {ForgeError} from '../../shared/errors.ts';
import {asRecord, reqString} from '../../shared/validation.ts';
import type {V4RouteHelpers} from './v4-routes.ts';

function optionalSchedule(raw: unknown): BotScheduleConfig | undefined {
  if (raw === undefined) return undefined;
  const obj = asRecord(raw, 'schedule');
  const every =
    typeof obj.everyMinutes === 'number' && Number.isFinite(obj.everyMinutes)
      ? Math.max(1, Math.min(10080, Math.round(obj.everyMinutes)))
      : 60;
  return {
    enabled: Boolean(obj.enabled),
    everyMinutes: every,
    cronLabel:
      typeof obj.cronLabel === 'string'
        ? obj.cronLabel.slice(0, 64)
        : undefined,
    lastRunAt: typeof obj.lastRunAt === 'string' ? obj.lastRunAt : null,
    nextRunAt: typeof obj.nextRunAt === 'string' ? obj.nextRunAt : null,
    lastStatus:
      obj.lastStatus === 'ok' ||
      obj.lastStatus === 'idle' ||
      obj.lastStatus === 'paused' ||
      obj.lastStatus === 'error'
        ? obj.lastStatus
        : undefined,
    lastSummary:
      typeof obj.lastSummary === 'string'
        ? obj.lastSummary.slice(0, 240)
        : null,
  };
}

async function settings(
  body: Record<string, unknown>,
  creating: boolean,
  master: MasterAgentEngine,
  previous?: import('../../shared/bot-workspace.ts').BotManifest,
): Promise<Partial<BotSettings>> {
  const values: Partial<BotSettings> = {};
  if (body.providerRoute === null) {
    values.providerRoute = null;
    if (previous?.providerRoute && body.primaryCli === undefined)
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Select an available CLI to switch back from the API.',
      );
  } else if (body.providerRoute !== undefined) {
    if (
      body.primaryCli !== undefined ||
      body.model !== undefined ||
      body.fallbackCli !== undefined
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Choose one Bot execution backend.',
      );
    }
    const route = asRecord(body.providerRoute, 'providerRoute');
    const thinking = route.thinking;
    if (
      thinking !== 'off' &&
      thinking !== 'low' &&
      thinking !== 'high' &&
      thinking !== 'max'
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Invalid DeepSeek thinking mode.',
      );
    }
    values.providerRoute = {
      providerId: reqString(route, 'providerId', 240),
      keyId: reqString(route, 'keyId', 240),
      model: reqString(route, 'model', 200),
      thinking,
    };
    master.gateway.validateBotProvider(values.providerRoute);
  }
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
    const primary = ready.find(
      c => c.id === (body.primaryCli ?? previous?.primaryCli),
    );
    if (!primary)
      throw new ForgeError(
        'SETUP_REQUIRED',
        'Select a locally detected, authenticated CLI.',
        409,
      );
    values.primaryCli = primary.id;
    const model =
      body.model === undefined
        ? primary.id === previous?.primaryCli
          ? previous.model
          : ''
        : typeof body.model === 'string' && /^default$/i.test(body.model.trim())
          ? ''
          : body.model;
    if (
      typeof model !== 'string' ||
      (model &&
        model !== primary.defaultModel &&
        !(
          primary.id === 'codex' &&
          primary.models.length === 0 &&
          /^(?:gpt-[a-z0-9][a-z0-9.-]*|o[134](?:-[a-z0-9.-]+)?)$/i.test(model)
        ) &&
        !primary.models.some(
          m => m.id === model && m.authReady !== false && m.reachable !== false,
        ))
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Model is not available on this CLI.',
      );
    values.model = model;
    if (
      body.fallbackCli === null ||
      (body.fallbackCli === undefined && previous?.primaryCli !== primary.id)
    )
      values.fallbackCli = null;
    else if (body.fallbackCli !== undefined) {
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
  if (body.avatar !== undefined) {
    if (body.avatar === null) {
      values.avatar = null;
    } else if (typeof body.avatar === 'string' && parseBotAvatar(body.avatar)) {
      values.avatar = body.avatar.trim();
    } else {
      throw new ForgeError('VALIDATION_ERROR', 'Invalid bot avatar format');
    }
  }
  if (body.avatarColor !== undefined) {
    if (body.avatarColor === null) {
      values.avatarColor = null;
    } else {
      const color = normalizeBotAvatarColor(body.avatarColor);
      if (!color)
        throw new ForgeError(
          'VALIDATION_ERROR',
          'Invalid avatar background color',
        );
      values.avatarColor = color;
    }
  }
  if (body.avatarOutfit !== undefined) {
    if (body.avatarOutfit === null || body.avatarOutfit === '') {
      values.avatarOutfit = null;
    } else {
      const outfit = normalizeBotAvatarOutfit(body.avatarOutfit);
      if (!outfit)
        throw new ForgeError('VALIDATION_ERROR', 'Invalid bot avatar outfit');
      values.avatarOutfit = outfit;
    }
  }
  if (body.reportsTo !== undefined) {
    if (body.reportsTo === null || body.reportsTo === '') {
      values.reportsTo = null;
    } else if (typeof body.reportsTo === 'string') {
      values.reportsTo = body.reportsTo.trim().slice(0, 64);
    } else {
      throw new ForgeError('VALIDATION_ERROR', 'Invalid reportsTo value');
    }
  }
  for (const field of ['purpose', 'watches', 'does', 'reports'] as const) {
    if (body[field] !== undefined) {
      if (typeof body[field] !== 'string')
        throw new ForgeError(
          'VALIDATION_ERROR',
          `Expected string for ${field}`,
        );
      values[field] = body[field].slice(0, 600);
    }
  }
  if (body.permissionMode !== undefined) {
    if (
      typeof body.permissionMode !== 'string' ||
      !BOT_PERMISSION_MODES.includes(body.permissionMode as BotPermissionMode)
    ) {
      throw new ForgeError('VALIDATION_ERROR', 'Invalid permission mode');
    }
    values.permissionMode = body.permissionMode as BotPermissionMode;
  }
  if (body.lookAround !== undefined) {
    values.lookAround = optionalSchedule(body.lookAround);
  }
  if (body.tidyUp !== undefined) {
    values.tidyUp = optionalSchedule(body.tidyUp);
  }
  if (body.itemsStaleDays !== undefined) {
    if (
      !BOT_ITEMS_STALE_OPTIONS.includes(
        body.itemsStaleDays as BotItemsStaleSetting,
      )
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Invalid itemsStaleDays setting',
      );
    }
    values.itemsStaleDays = body.itemsStaleDays as BotItemsStaleSetting;
  }
  if (body.skillIds !== undefined) {
    if (
      !Array.isArray(body.skillIds) ||
      !body.skillIds.every(s => typeof s === 'string')
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Expected skillIds string array',
      );
    }
    values.skillIds = body.skillIds
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 32);
  }
  if (body.whoCanAsk !== undefined) {
    if (body.whoCanAsk !== 'only_you' && body.whoCanAsk !== 'team_and_bots') {
      throw new ForgeError('VALIDATION_ERROR', 'Invalid whoCanAsk policy');
    }
    values.whoCanAsk = body.whoCanAsk;
  }
  if (body.notifications !== undefined) {
    const n = asRecord(body.notifications, 'notifications');
    values.notifications = {
      needsYou: Boolean(n.needsYou),
      completed: Boolean(n.completed),
      stale: Boolean(n.stale),
    };
  }
  return values;
}

export function buildBotControlView(
  master: MasterAgentEngine,
  botId: string,
): BotControlView & {
  bridgeCounts: Record<
    string,
    {
      readonly items: number;
      readonly needsYou: number;
      readonly activeWork: number;
    }
  >;
} {
  const bots = master.botWorkspaces.list();
  const knownBotIds = new Set(bots.map(b => b.id));
  master.botWorkspaces.get(botId);
  const store = master.getStore();
  const cleanup = archiveSupersededFailedThreads(store.db);
  const supersededIds = new Set(cleanup.matches.map(m => m.threadId));
  const archivedIds = new Set<string>();
  try {
    const metaRows = store.db
      .prepare('SELECT thread_id FROM v4_thread_user_meta WHERE archived=1')
      .all() as Array<{thread_id?: string}>;
    for (const row of metaRows) {
      if (typeof row.thread_id === 'string' && row.thread_id) {
        archivedIds.add(row.thread_id);
      }
    }
  } catch {
    // Table may not exist yet on fresh DBs.
  }
  try {
    const rewoundRows = store.db
      .prepare('SELECT thread_id FROM v4_rewound_threads')
      .all() as Array<{thread_id?: string}>;
    for (const row of rewoundRows) {
      if (typeof row.thread_id === 'string' && row.thread_id) {
        archivedIds.add(row.thread_id);
      }
    }
  } catch {
    // View may not exist yet on fresh DBs.
  }
  const bridge = resolveBotBridgeForHost(store.db, master.botWorkspaces);
  const countsMap = bridge.countsByBot();
  const explicitOwners = new Map<string, string>();
  for (const bot of bots) {
    for (const binding of bridge.listWorkBindings(bot.id)) {
      explicitOwners.set(binding.source + ':' + binding.externalId, bot.id);
    }
  }
  const sessions = master
    .listSessions()
    .filter(s => s.sessionKind === 'workspace');
  const owned = listChiefThreads(store).filter(
    th =>
      !archivedIds.has(th.id) &&
      !supersededIds.has(th.id) &&
      !['done', 'completed', 'closed', 'cancelled', 'archived'].includes(
        th.status,
      ),
  );
  const rows: (BotThreadView & {owners: string[]})[] = [];
  for (const s of sessions) {
    const managed = owned.filter(th => th.sessionId === s.id);
    const plan = s.activePlanId ? store.v4.getTaskPlan(s.activePlanId) : null;
    const running = plan?.tasks.filter(t => t.status === 'running') ?? [];
    if (!managed.length && !running.length && s.stage !== 'executing') continue;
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
    let pushedManaged = 0;
    for (const th of managed) {
      const rawBotId = th.botId.trim();
      const explicitOwner = explicitOwners.get('chief_thread:' + th.id);
      const canonicalBot =
        resolveCanonicalBotId(rawBotId, knownBotIds) ?? undefined;
      const homeOwner =
        th.sourceSessionId && isBotHomeRoom(th.sourceSessionId)
          ? parseBotHomeRoomId(th.sourceSessionId)?.botId
          : undefined;
      const resolvedOwner =
        explicitOwner ??
        (rawBotId && canonicalBot
          ? canonicalBot
          : (homeOwner ?? (!rawBotId ? 'chief-supervisor' : undefined)));
      if (!resolvedOwner) continue;
      pushedManaged += 1;
      rows.push({
        ...metrics,
        id: th.id,
        botId: resolvedOwner,
        title: th.title,
        branch: th.branch,
        worktreePath: th.worktreePath,
        terminalId: th.terminalId,
        stage: th.status,
        mode: th.mode,
        owners: [resolvedOwner],
        activeWorkers: null,
      });
    }
    if (!pushedManaged && (running.length > 0 || s.stage === 'executing'))
      rows.push({
        ...metrics,
        id: s.id,
        botId: 'chief-supervisor',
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
    rows.filter(r =>
      r.owners.length > 0 ? r.owners.includes(id) : id === 'chief-supervisor',
    );
  const bridgeCounts: Record<
    string,
    {items: number; needsYou: number; activeWork: number}
  > = {};
  for (const [k, v] of countsMap.entries()) {
    bridgeCounts[k] = v;
  }
  return {
    bots: bots.map(m => ({
      ...m,
      skills: master.botWorkspaces.listSkills(m.id).length,
      activeThreads: Math.max(
        visible(m.id).length,
        countsMap.get(m.id)?.activeWork ?? 0,
      ),
    })),
    heartbeat: master.chiefHeartbeat.status(),
    threads: visible(botId).map(({owners: _, ...r}) => r),
    bridgeCounts,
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
  const hostStore = master.getStore();
  const bridge = resolveBotBridgeForHost(hostStore.db, store);
  const send = (data: unknown, status = 200) => {
    h.sendJson(res, status, data);
    return true;
  };
  const body = async () => asRecord(await h.readJsonBody(req));
  if (id && action === 'home' && sub.length === 2 && req.method === 'POST') {
    const b = await body();
    const projectPath =
      typeof b.projectPath === 'string' && b.projectPath.trim()
        ? b.projectPath.trim()
        : undefined;
    return send({room: master.botGroups.openHome(id, projectPath)});
  }
  if (id && action === 'mailbox' && req.method === 'GET') {
    store.get(id);
    const before = Number(
      url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER,
    );
    if (!Number.isSafeInteger(before) || before < 1)
      throw new ForgeError('VALIDATION_ERROR', 'Invalid mailbox cursor', 400);
    const messages = hostStore.db
      .prepare(
        `SELECT m.sequence,m.type,m.subject,m.body,m.created_at AS createdAt
      FROM orch_messages m JOIN orch_runs r ON r.id=m.run_id WHERE m.sequence < ? AND (
        (r.coordinator_bot_id=? AND r.coordinator_handle IN (m.from_handle,m.to_handle))
        OR ('bot:' || ?) IN (m.from_handle,m.to_handle)
        OR EXISTS (SELECT 1 FROM orch_dispatches d JOIN chief_threads th ON th.dispatch_id=d.id
          WHERE d.run_id=m.run_id AND th.bot_id=? AND d.assignee_handle IN (m.from_handle,m.to_handle)))
      ORDER BY m.sequence DESC LIMIT 51`,
      )
      .all(before, id, id, id);
    return send({messages: messages.slice(0, 50), more: messages.length > 50});
  }

  if (
    (id === 'templates' || id === 'catalog') &&
    sub.length === 1 &&
    req.method === 'GET'
  ) {
    return send({
      templates: store.templates(),
      fullTemplates: store.fullTemplates(),
      skills: BOT_TEMPLATE_SKILLS,
    });
  }
  if (!id && req.method === 'GET') {
    const counts = bridge.countsByBot();
    const bridgeCounts: Record<
      string,
      {items: number; needsYou: number; activeWork: number}
    > = {};
    for (const [k, v] of counts.entries()) bridgeCounts[k] = v;
    return send({bots: store.list(), bridgeCounts});
  }
  if (!id && req.method === 'POST') {
    const b = await body();
    const bot = store.create(
      reqString(b, 'templateId', 64),
      await settings(b, true, master),
    );
    return send({bot}, 201);
  }
  if (id === 'state' && sub.length === 1 && req.method === 'GET')
    return send(
      buildBotControlView(
        master,
        url.searchParams.get('botId') || 'chief-supervisor',
      ),
    );
  if (id === 'sidebar-summary' && sub.length === 1 && req.method === 'GET')
    return send(buildBotSidebarSummary(master));
  if (id === 'repos' && sub.length === 1 && req.method === 'GET') {
    const repos = hostStore.listRepositories().map(repo => ({
      id: repo.id,
      name: repo.name,
      localPath: repo.localPath,
      defaultBranch: repo.defaultBranch,
      verifyCommand: repo.verifyCommand,
    }));
    return send({repos});
  }
  if (id === 'worktree-ps' && sub.length === 1 && req.method === 'GET') {
    const sinceDays = Number(url.searchParams.get('sinceDays') ?? '0');
    const cutoffMs =
      Number.isFinite(sinceDays) && sinceDays > 0
        ? Date.now() - sinceDays * 24 * 60 * 60 * 1000
        : 0;
    const filterBotId = url.searchParams.get('botId')?.trim() || '';
    const allChief = listChiefThreads(hostStore);
    const sessionsById = new Map(
      hostStore.v4.listConversationSessions().map(s => [s.id, s]),
    );
    const reposById = new Map(hostStore.listRepositories().map(r => [r.id, r]));
    const workers = allChief
      .filter(th => {
        if (filterBotId && th.botId !== filterBotId) return false;
        if (cutoffMs > 0) {
          const ts = Date.parse(th.updatedAt);
          if (Number.isFinite(ts) && ts < cutoffMs) return false;
        }
        return true;
      })
      .map(th => {
        const sess = sessionsById.get(th.sessionId);
        const repo = th.repoId ? reposById.get(th.repoId) : null;
        return {
          threadId: th.id,
          sessionId: th.sessionId,
          repoId: th.repoId || null,
          projectName:
            repo?.name ||
            (sess?.workspacePath
              ? basename(sess.workspacePath)
              : sess?.title) ||
            'Workspace',
          botId: th.botId,
          threadKind: th.threadKind,
          title: th.title,
          status: th.status,
          branch: th.branch || null,
          worktreePath: th.worktreePath || null,
          modelLabel: th.modelLabel || null,
          activeTool: th.activeTool,
          lastSummary: th.lastSummary,
          error: th.error,
          updatedAt: th.updatedAt,
        };
      });
    return send({
      repos: hostStore.listRepositories().map(r => ({
        id: r.id,
        name: r.name,
        localPath: r.localPath,
      })),
      workers,
    });
  }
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
      return send({
        bot: store.get(id),
        skills: store.listSkills(id),
        availableSkills: BOT_TEMPLATE_SKILLS,
      });
    if (req.method === 'PATCH') {
      const updated = store.update(
        id,
        await settings(await body(), false, master, store.get(id)),
      );
      if (updated.status === 'paused') {
        master.botGroups.revokeBotAcrossGroups(updated.id);
      }
      return send({bot: updated});
    }
    if (req.method === 'DELETE') {
      store.archive(id);
      master.botGroups.revokeBotAcrossGroups(id);
      return send({archived: id});
    }
  }
  if (id && action === 'search' && sub.length === 2 && req.method === 'GET')
    return send({results: store.search(id, url.searchParams.get('q') ?? '')});
  if (id && action === 'look-now' && sub.length === 2 && req.method === 'POST')
    return send({bot: store.runLookNow(id)});
  if (id && action === 'tidy-now' && sub.length === 2 && req.method === 'POST')
    return send({bot: store.runTidyNow(id)});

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

  // Avatar APIs
  if (id && action === 'avatar' && sub.length === 2) {
    const bot = store.get(id);
    if (req.method === 'GET') {
      const uploaded = store.readAvatarPng(id);
      return send({
        avatar: bot.avatar ?? null,
        avatarColor: bot.avatarColor ?? null,
        avatarOutfit: bot.avatarOutfit ?? null,
        avatarRevision: bot.avatarRevision ?? 0,
        avatarRevisionEpoch: bot.avatarRevisionEpoch ?? null,
        hasUpload: Boolean(uploaded),
        dataUrl: uploaded?.dataUrl ?? null,
      });
    }
    if (req.method === 'POST') {
      const b = await body();
      const act = typeof b.action === 'string' ? b.action : 'update';
      if (act === 'upload') {
        const pngBase64 = reqString(b, 'pngBase64', 4 * 1024 * 1024);
        const updated = store.saveAvatarPng(id, pngBase64, {
          expectedRevision:
            typeof b.expectedRevision === 'number'
              ? b.expectedRevision
              : undefined,
          expectedEpoch:
            typeof b.expectedEpoch === 'string' ? b.expectedEpoch : undefined,
          avatarColor:
            typeof b.avatarColor === 'string' ? b.avatarColor : undefined,
        });
        const uploaded = store.readAvatarPng(id);
        return send({bot: updated, dataUrl: uploaded?.dataUrl ?? null});
      }
      if (act === 'revert') {
        const updated = store.revertAvatar(id);
        const uploaded = store.readAvatarPng(id);
        return send({bot: updated, dataUrl: uploaded?.dataUrl ?? null});
      }
      if (act === 'clear') {
        return send({bot: store.clearUploadedAvatar(id), dataUrl: null});
      }
      const patch = await settings(b, false, master, store.get(id));
      return send({bot: store.update(id, patch)});
    }
  }

  // Activity & Bridge APIs
  if (id && action === 'activity' && sub.length === 2 && req.method === 'GET') {
    return send(
      bridge.buildBotActivitySnapshot({
        bots: store,
        botId: id,
        hostStore,
        pendingProposal: store.pendingSoulProposal(id),
      }),
    );
  }

  if (id && action === 'runtime-context' && sub.length === 2) {
    if (req.method === 'GET') {
      return send(store.assembleRuntimeContext(id));
    }
    if (req.method === 'POST') {
      const b = await body();
      return send(
        store.assembleRuntimeContext(id, {
          threadId: typeof b.threadId === 'string' ? b.threadId : undefined,
          threadTitle:
            typeof b.threadTitle === 'string' ? b.threadTitle : undefined,
          itemUid: typeof b.itemUid === 'string' ? b.itemUid : undefined,
          extraGoal: typeof b.extraGoal === 'string' ? b.extraGoal : undefined,
        }),
      );
    }
  }

  // SOUL proposals
  if (id && action === 'soul') {
    if (file === 'proposals' && req.method === 'GET') {
      return send({proposals: store.listSoulProposals(id)});
    }
    if (file === 'propose' && req.method === 'POST') {
      const b = await body();
      const proposal = store.proposeSoulRevision(
        id,
        reqString(b, 'proposedContent', 256 * 1024),
        typeof b.rationale === 'string' ? b.rationale : '',
        b.proposer === 'chief' || b.proposer === 'user' ? b.proposer : 'bot',
      );
      return send({proposal}, 201);
    }
    if (file === 'resolve' && req.method === 'POST') {
      const b = await body();
      const propAction = b.action === 'reject' ? 'reject' : 'approve';
      return send(
        store.resolveSoulProposal(
          id,
          reqString(b, 'proposalId', 100),
          propAction,
          typeof b.resolvedBy === 'string' ? b.resolvedBy : 'user',
          Boolean(b.force),
        ),
      );
    }
  }

  // Structured Memory APIs
  if (id && action === 'memory' && sub.length === 2) {
    if (req.method === 'GET') {
      return send(store.getMemoryState(id));
    }
    if (req.method === 'POST') {
      const b = await body();
      if (b.action === 'add_fact') {
        return send(
          store.addMemoryFact(
            id,
            reqString(b, 'text', 2000),
            typeof b.expectedRevision === 'string'
              ? b.expectedRevision
              : undefined,
          ),
        );
      }
      if (b.action === 'forget_fact') {
        if (typeof b.lineNumber !== 'number') {
          throw new ForgeError(
            'VALIDATION_ERROR',
            'Expected numeric lineNumber',
          );
        }
        return send(
          store.forgetMemoryFact(
            id,
            b.lineNumber,
            typeof b.reason === 'string' ? b.reason : undefined,
          ),
        );
      }
      if (b.action === 'save_topic') {
        return send(
          store.saveMemoryTopic(
            id,
            reqString(b, 'fileName', 100),
            reqString(b, 'content', 256 * 1024),
          ),
        );
      }
      throw new ForgeError('VALIDATION_ERROR', 'Unknown memory action');
    }
  }

  // Skills management
  if (id && action === 'skills') {
    if (!file && req.method === 'GET') {
      const installed = store.listSkills(id);
      return send({
        skills: installed,
        details: installed.map(name => ({
          id: name,
          content: store.readSkill(id, name) ?? '',
        })),
        catalog: BOT_TEMPLATE_SKILLS,
      });
    }
    if (file && req.method === 'PUT') {
      const b = await body();
      const preset = BOT_TEMPLATE_SKILLS.find(s => s.id === file);
      const content =
        typeof b.content === 'string' && b.content.trim()
          ? b.content
          : (preset?.content ?? `# SKILL: ${file}\n`);
      const name = store.writeSkill(id, file, content);
      return send({skill: name, skills: store.listSkills(id)});
    }
    if (file && req.method === 'DELETE') {
      store.removeSkill(id, file);
      return send({removed: file, skills: store.listSkills(id)});
    }
  }

  // Deliverables / Items APIs
  if (id && action === 'items') {
    store.get(id);
    if (!file && req.method === 'GET') {
      const st = url.searchParams.get('status') as
        BotItemStatus | 'active' | 'all' | null;
      return send({items: bridge.listItems(id, st ?? 'all')});
    }
    if (!file && req.method === 'POST') {
      const b = await body();
      const askRaw =
        b.ask && typeof b.ask === 'object' && !Array.isArray(b.ask)
          ? (b.ask as Record<string, unknown>)
          : null;
      const ask: BotItemAsk | null =
        askRaw && typeof askRaw.question === 'string'
          ? {
              question: askRaw.question,
              options: Array.isArray(askRaw.options)
                ? askRaw.options.filter(
                    (o): o is string => typeof o === 'string',
                  )
                : undefined,
              recommended:
                typeof askRaw.recommended === 'string'
                  ? askRaw.recommended
                  : undefined,
            }
          : null;
      const soulDoc = store.document(id, 'SOUL.md');
      const item = bridge.createItem({
        botId: id,
        title: reqString(b, 'title', 200),
        description: typeof b.description === 'string' ? b.description : '',
        doneMeans: typeof b.doneMeans === 'string' ? b.doneMeans : '',
        status:
          typeof b.status === 'string'
            ? (b.status as BotItemStatus)
            : 'planned',
        priority:
          typeof b.priority === 'string'
            ? (b.priority as BotItemPriority)
            : 'medium',
        ask,
        tags: Array.isArray(b.tags)
          ? b.tags.filter((t): t is string => typeof t === 'string')
          : [],
        createdBy: typeof b.createdBy === 'string' ? b.createdBy : 'user',
        soulRevision: soulDoc.revision,
      });
      return send({item}, 201);
    }
    if (file && !verb && req.method === 'GET') {
      return send(bridge.getItem(id, file));
    }
    if (file && verb === 'status' && req.method === 'POST') {
      const b = await body();
      const askRaw =
        b.ask && typeof b.ask === 'object' && !Array.isArray(b.ask)
          ? (b.ask as Record<string, unknown>)
          : null;
      const ask: BotItemAsk | null | undefined =
        b.ask === null
          ? null
          : askRaw && typeof askRaw.question === 'string'
            ? {
                question: askRaw.question,
                options: Array.isArray(askRaw.options)
                  ? askRaw.options.filter(
                      (o): o is string => typeof o === 'string',
                    )
                  : undefined,
                recommended:
                  typeof askRaw.recommended === 'string'
                    ? askRaw.recommended
                    : undefined,
              }
            : undefined;
      return send({
        item: bridge.setItemStatus({
          botId: id,
          uid: file,
          status: reqString(b, 'status', 32) as BotItemStatus,
          note: typeof b.note === 'string' ? b.note : undefined,
          ask,
          actorKind:
            b.actorKind === 'bot' || b.actorKind === 'chief'
              ? b.actorKind
              : 'user',
          actorId: typeof b.actorId === 'string' ? b.actorId : 'user',
          actorName: typeof b.actorName === 'string' ? b.actorName : 'User',
        }),
      });
    }
    if (file && verb === 'comment' && req.method === 'POST') {
      const b = await body();
      return send(
        bridge.commentItem({
          botId: id,
          uid: file,
          body: reqString(b, 'body', 8000),
          actorKind: b.actorKind === 'bot' ? 'bot' : 'user',
          actorId: typeof b.actorId === 'string' ? b.actorId : 'user',
          actorName: typeof b.actorName === 'string' ? b.actorName : 'User',
        }),
      );
    }
    if (file && verb === 'answer' && req.method === 'POST') {
      const b = await body();
      return send({
        item: bridge.answerItemQuestion({
          botId: id,
          uid: file,
          answerText: reqString(b, 'answerText', 4000),
          nextStatus:
            typeof b.nextStatus === 'string'
              ? (b.nextStatus as BotItemStatus)
              : 'working',
          actorName: typeof b.actorName === 'string' ? b.actorName : 'User',
        }),
      });
    }
    if (file && verb === 'snooze' && req.method === 'POST') {
      const b = await body();
      return send({
        item: bridge.snoozeItem({
          botId: id,
          uid: file,
          until: typeof b.until === 'string' && b.until ? b.until : null,
        }),
      });
    }
    if (file && verb === 'link' && req.method === 'POST') {
      const b = await body();
      return send({
        item: bridge.linkItem({
          botId: id,
          uid: file,
          kind: reqString(b, 'kind', 32) as BotItemLinkKind,
          refId: reqString(b, 'refId', 200),
          title: reqString(b, 'title', 200),
          href: typeof b.href === 'string' ? b.href : undefined,
        }),
      });
    }
  }

  // Handover workspace/thread to this bot
  if (
    id &&
    action === 'handover' &&
    sub.length === 2 &&
    req.method === 'POST'
  ) {
    const b = await body();
    const resData = await bridge.handOverWork({
      bots: store,
      targetBotId: id,
      source: (typeof b.source === 'string' ? b.source : 'session') as
        'chief_thread' | 'swarm_thread' | 'session' | 'automation' | 'wait',
      externalId: reqString(b, 'externalId', 200),
      title: typeof b.title === 'string' ? b.title : 'Workspace Handover',
      repoId: typeof b.repoId === 'string' ? b.repoId : undefined,
      sessionId: typeof b.sessionId === 'string' ? b.sessionId : undefined,
      branch: typeof b.branch === 'string' ? b.branch : undefined,
      worktreePath:
        typeof b.worktreePath === 'string' ? b.worktreePath : undefined,
      goal: typeof b.goal === 'string' ? b.goal : undefined,
      itemUid: typeof b.itemUid === 'string' ? b.itemUid : undefined,
      hostStore,
    });
    return send(resData);
  }

  // Dispatch new tracked thread from this bot bound to active SOUL.md revision
  if (
    id &&
    action === 'dispatch' &&
    sub.length === 2 &&
    req.method === 'POST'
  ) {
    const b = await body();
    const start = b.start === true;
    const repoId = typeof b.repoId === 'string' ? b.repoId : undefined;
    const sessionId = typeof b.sessionId === 'string' ? b.sessionId : undefined;
    const threadKind =
      b.threadKind === 'conversation' ||
      b.threadKind === 'research' ||
      b.threadKind === 'engineering'
        ? b.threadKind
        : 'bot_task';
    const taskId = typeof b.taskId === 'string' ? b.taskId : undefined;
    const task = taskId ? master.orchestration.getTask(taskId) : null;
    if (taskId && (!task || !start || threadKind !== 'bot_task'))
      throw new ForgeError(
        'VALIDATION_ERROR',
        'A registered Run task and Bot task start are required.',
        400,
      );
    const goal = task?.spec ?? reqString(b, 'goal', 4000);
    const session = start
      ? hostStore.v4
          .listWorkspaceSessions()
          .find(s =>
            task
              ? s.id === master.orchestration.getRun(task.runId)?.sessionId &&
                (!repoId || s.repoId === repoId) &&
                (!sessionId || s.id === sessionId)
              : sessionId
                ? s.id === sessionId && (!repoId || s.repoId === repoId)
                : repoId
                  ? s.repoId === repoId
                  : true,
          )
      : undefined;
    const source =
      session &&
      hostStore.db
        .prepare(
          "SELECT id, channel_id FROM v4_collab_posts WHERE session_id=? AND author_kind='human' ORDER BY rowid DESC LIMIT 1",
        )
        .get(session.id);
    const registered = session && hostStore.getRepository(session.repoId);
    if (
      start &&
      session &&
      (!registered || !currentRepository(hostStore, registered))
    )
      throw new ForgeError(
        'SETUP_REQUIRED',
        'Reopen the current project before starting a worker.',
        409,
      );
    if (start && (repoId || sessionId) && !session) {
      throw new ForgeError(
        'SETUP_REQUIRED',
        'Worker start requires a registered project.',
        409,
      );
    }
    if (task) {
      if (
        !session ||
        typeof source?.id !== 'string' ||
        typeof source.channel_id !== 'string'
      )
        throw new ForgeError(
          'SETUP_REQUIRED',
          'A Run Worker requires a human conversation in its workspace.',
          409,
        );
      const result = await master.chiefTools.execute(
        'thread_spawn',
        {
          title: task.title,
          goal: goal.slice(0, 4000),
          sessionId: session.id,
          botId: id,
          orchTaskId: task.id,
          threadKind: 'bot_task',
          autoStart: true,
        },
        {
          sourceSessionId: session.id,
          sourcePostId: source.id,
          channelId: source.channel_id,
          language: 'zh-CN',
          authorizedRepoIds: session.repoId ? [session.repoId] : [],
          readOnly: false,
          botId: id,
          callId: 'worker-start-' + task.id,
        },
      );
      return send({result}, 201);
    }
    const dispatched = bridge.dispatchThreadFromBot({
      bots: store,
      botId: id,
      title: reqString(b, 'title', 200),
      goal,
      repoId: session?.repoId || repoId,
      sessionId: session?.id ?? sessionId,
      itemUid: typeof b.itemUid === 'string' ? b.itemUid : undefined,
      threadKind,
      hostStore,
    });
    if (
      threadKind === 'bot_task' &&
      session &&
      typeof source?.id === 'string' &&
      typeof source.channel_id === 'string'
    ) {
      const result = await master.chiefTools.execute(
        'thread_steer',
        {threadId: dispatched.threadId, action: 'continue', instruction: goal},
        {
          sourceSessionId: session.id,
          sourcePostId: source.id,
          channelId: source.channel_id,
          language: 'zh-CN',
          authorizedRepoIds: session.repoId ? [session.repoId] : [],
          readOnly: false,
          botId: id,
          callId: 'worker-start-' + dispatched.threadId,
        },
      );
      return send({...dispatched, result}, 201);
    }
    return send(
      start
        ? {
            ...dispatched,
            startBlockedReason:
              'Automatic launch requires a Bot task and a registered project with a human conversation.',
          }
        : dispatched,
      201,
    );
  }

  // Suggestions dismiss
  if (
    id &&
    action === 'suggestions' &&
    file &&
    verb === 'dismiss' &&
    req.method === 'POST'
  ) {
    bridge.dismissSuggestion(id, file);
    return send({dismissed: file});
  }

  throw new ForgeError('NOT_FOUND', 'Unknown bot workspace route', 404);
}

const ACTIVE_WORKER_STATUSES = new Set([
  'running',
  'starting',
  'queued',
  'monitoring',
  'waiting',
  'awaiting_human',
  'stalled',
]);

const ATTENTION_WORKER_STATUSES = new Set([
  'awaiting_human',
  'stalled',
  'failed',
  'interrupted',
]);

const FAILED_WORKER_STATUSES = new Set(['failed', 'interrupted']);
const SUCCEEDED_WORKER_STATUSES = new Set(['ready', 'done', 'completed']);

function parseIsoMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function readRecentRoomMessages(
  groupStore: MasterAgentEngine['botGroups']['store'],
  roomId: string,
  limit = 16,
): BotGroupMessage[] {
  try {
    const rows = groupStore.db
      .prepare(
        `SELECT id, group_id, thread_id, sequence, root_request_id, root_sequence, record_json, created_at
         FROM bot_group_messages
         WHERE group_id = ?
         ORDER BY sequence DESC
         LIMIT ?`,
      )
      .all(roomId, limit) as Array<Record<string, unknown>>;
    return rows.map(row => {
      let rec: Partial<BotGroupMessage> = {};
      if (typeof row.record_json === 'string' && row.record_json.trim()) {
        try {
          const parsed = JSON.parse(row.record_json);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            rec = parsed as Partial<BotGroupMessage>;
          }
        } catch {
          rec = {};
        }
      }
      const id = String(row.id ?? '');
      const sequence = Number(row.sequence ?? 0);
      return {
        id,
        groupId: String(row.group_id ?? roomId),
        threadId: String(row.thread_id ?? ''),
        sequence,
        author: rec.author ?? {kind: 'system', name: 'System'},
        text: typeof rec.text === 'string' ? rec.text : '',
        createdAt: String(row.created_at ?? ''),
        rootRequestId: String(row.root_request_id || id),
        rootSequence: Number(row.root_sequence || sequence),
        handoffDepth: Number(rec.handoffDepth ?? 0),
        requester: rec.requester,
        mentioned: rec.mentioned,
        fromItems: rec.fromItems,
        turns: Array.isArray(rec.turns) ? rec.turns : [],
      };
    });
  } catch {
    const merged = [
      ...groupStore.listMessages(roomId, '', {limit}),
      ...groupStore.listMessages(roomId, 'main', {limit}),
    ];
    const byId = new Map<string, BotGroupMessage>();
    for (const msg of merged) {
      byId.set(msg.id, msg);
    }
    return [...byId.values()]
      .sort((a, b) => b.sequence - a.sequence)
      .slice(0, limit);
  }
}

function isRoomTimestampBeforeFreeze(
  room: Pick<BotGroup, 'id' | 'projectPath'>,
  timestampMs: number,
  cutoffs: FrozenWorkflowCutoffs,
): boolean {
  const byGroup = parseIsoMs(cutoffs.byReviewGroupId.get(room.id));
  if (byGroup !== null && timestampMs < byGroup) return true;
  const normProject = normalizeCleanupPath(room.projectPath);
  if (normProject) {
    const byWorkspace = parseIsoMs(cutoffs.byWorkspacePath.get(normProject));
    if (byWorkspace !== null && timestampMs < byWorkspace) return true;
  }
  return false;
}

function resolveTurnTimestampMs(
  turn: BotGroupTurn,
  fallbackIso: string,
): number | null {
  return (
    parseIsoMs(turn.completedAt) ??
    parseIsoMs(turn.startedAt) ??
    parseIsoMs(turn.queuedAt) ??
    parseIsoMs(fallbackIso)
  );
}

function latestTurnByBot(
  turns: readonly BotGroupTurn[],
  knownBotIds: ReadonlySet<string>,
): Map<string, BotGroupTurn> {
  const map = new Map<string, BotGroupTurn>();
  for (const turn of turns) {
    const canonical =
      resolveCanonicalBotId(turn.botId, knownBotIds) ?? turn.botId;
    if (!canonical) continue;
    map.set(canonical, turn);
  }
  return map;
}

function hasUnresolvedBotRoomFailure(
  botId: string,
  knownBotIds: ReadonlySet<string>,
  rooms: readonly BotGroup[],
  groupStore: MasterAgentEngine['botGroups']['store'],
  cutoffs: FrozenWorkflowCutoffs,
  workerSuccessByProject: ReadonlyMap<string, number>,
): boolean {
  const visited = new Set<string>();

  for (const room of rooms) {
    if (!room || visited.has(room.id)) continue;
    visited.add(room.id);
    const messages = readRecentRoomMessages(groupStore, room.id, 24);
    let roomLatestFailedMs: number | null = null;
    let roomLatestSucceededMs: number | null = null;
    for (const msg of messages) {
      if (!msg.turns.length) continue;
      const turn = latestTurnByBot(msg.turns, knownBotIds).get(botId);
      if (!turn) continue;
      const tsMs = resolveTurnTimestampMs(turn, msg.createdAt);
      if (tsMs === null) continue;
      if (turn.status === 'failed' || turn.status === 'interrupted') {
        if (isRoomTimestampBeforeFreeze(room, tsMs, cutoffs)) continue;
        if (roomLatestFailedMs === null || tsMs > roomLatestFailedMs) {
          roomLatestFailedMs = tsMs;
        }
      } else if (turn.status === 'completed') {
        if (roomLatestSucceededMs === null || tsMs > roomLatestSucceededMs) {
          roomLatestSucceededMs = tsMs;
        }
      }
    }
    if (roomLatestFailedMs === null) continue;
    if (
      roomLatestSucceededMs !== null &&
      roomLatestSucceededMs > roomLatestFailedMs
    ) {
      continue;
    }
    if (isBotHomeRoom(room.id)) {
      const normProject = normalizeCleanupPath(room.projectPath);
      if (normProject) {
        const sameProjectWorkerSuccessMs =
          workerSuccessByProject.get(normProject) ?? null;
        if (
          sameProjectWorkerSuccessMs !== null &&
          sameProjectWorkerSuccessMs > roomLatestFailedMs
        ) {
          continue;
        }
      }
    }
    return true;
  }
  return false;
}

function selectUnsupersededBlockingFailures(
  workers: readonly BotSidebarWorkerSummary[],
): BotSidebarWorkerSummary[] {
  const newerSuccessByTitle = new Map<string, number>();
  for (const worker of workers) {
    if (!SUCCEEDED_WORKER_STATUSES.has(worker.status)) continue;
    const key = worker.title.trim().toLowerCase();
    if (!key) continue;
    const ms = parseIsoMs(worker.updatedAt);
    if (ms === null) continue;
    const prev = newerSuccessByTitle.get(key);
    if (prev === undefined || ms > prev) {
      newerSuccessByTitle.set(key, ms);
    }
  }
  return workers
    .filter(worker => {
      if (worker.active || !FAILED_WORKER_STATUSES.has(worker.status)) {
        return false;
      }
      const key = worker.title.trim().toLowerCase();
      const newerSuccess = key ? newerSuccessByTitle.get(key) : undefined;
      const workerMs = parseIsoMs(worker.updatedAt);
      if (
        newerSuccess !== undefined &&
        workerMs !== null &&
        newerSuccess > workerMs
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function buildBotSidebarSummary(
  master: MasterAgentEngine,
): BotSidebarSummaryPayload {
  const hostStore = master.getStore();
  const cleanup = archiveSupersededFailedThreads(hostStore.db);
  const supersededThreadIds = new Set(cleanup.matches.map(m => m.threadId));
  const frozenCutoffs = loadFrozenWorkflowCutoffs(hostStore.db);
  const bots = master.botWorkspaces.list();
  const knownBotIds = new Set(bots.map(b => b.id));
  const bridge = resolveBotBridgeForHost(hostStore.db, master.botWorkspaces);
  const countsMap = bridge.countsByBot();

  const workersByBot = new Map<string, BotSidebarWorkerSummary[]>();
  const seenThreads = new Set<string>();
  const addWorker = (
    rawBotId: string | undefined,
    w: BotSidebarWorkerSummary,
  ) => {
    const canonical = resolveCanonicalBotId(rawBotId, knownBotIds);
    if (!canonical || seenThreads.has(w.threadId)) return;
    seenThreads.add(w.threadId);
    const list = workersByBot.get(canonical) ?? [];
    list.push(w);
    workersByBot.set(canonical, list);
  };

  const threads = listUnifiedThreads(hostStore, master);
  const workspaceSessionList = hostStore.v4.listSessions('workspace');
  const workspaceSessions = new Set(
    workspaceSessionList.map(session => session.id),
  );
  const workspacePathBySessionId = new Map(
    workspaceSessionList
      .filter(session => session.workspacePath.trim().length > 0)
      .map(session => [session.id, session.workspacePath.trim()]),
  );
  const owners = new Map<string, string>();
  for (const bot of bots) {
    for (const binding of bridge.listWorkBindings(bot.id)) {
      owners.set(binding.source + ':' + binding.externalId, bot.id);
    }
  }
  const chiefMetaById = new Map<
    string,
    {readonly sourceSessionId: string; readonly rawBotId: string}
  >();
  try {
    const rows = hostStore.db
      .prepare('SELECT id, source_session_id, bot_id FROM chief_threads')
      .all() as Array<{
      id?: string;
      source_session_id?: string;
      bot_id?: string;
    }>;
    for (const r of rows) {
      if (typeof r.id === 'string') {
        chiefMetaById.set(r.id, {
          sourceSessionId:
            typeof r.source_session_id === 'string' ? r.source_session_id : '',
          rawBotId: typeof r.bot_id === 'string' ? r.bot_id.trim() : '',
        });
      }
    }
  } catch {
    // Table may not exist yet on fresh DBs.
  }

  for (const th of threads) {
    if (th.archived || supersededThreadIds.has(th.threadId)) continue;
    const chiefMeta = chiefMetaById.get(th.threadId);
    const sourceSessionId =
      chiefMeta?.sourceSessionId ?? th.sourceSessionId ?? '';
    const explicitOwner = owners.get(th.source + '_thread:' + th.threadId);
    const rawBotId = chiefMeta ? chiefMeta.rawBotId : th.botId.trim();
    const threadBotOwner =
      resolveCanonicalBotId(rawBotId || th.botId, knownBotIds) ?? undefined;
    const homeOwner =
      sourceSessionId && isBotHomeRoom(sourceSessionId)
        ? parseBotHomeRoomId(sourceSessionId)?.botId
        : undefined;

    let owner: string | undefined;
    if (explicitOwner) {
      owner = explicitOwner;
    } else if (rawBotId && threadBotOwner) {
      owner = threadBotOwner;
    } else if (homeOwner) {
      owner = homeOwner;
    } else if (!rawBotId && threadBotOwner) {
      owner = threadBotOwner;
    } else if (!rawBotId && workspaceSessions.has(th.sessionId)) {
      owner = 'chief-supervisor';
    }
    if (!owner) continue;
    addWorker(owner, {
      threadId: th.threadId,
      sessionId: th.sessionId,
      title: th.title,
      status: th.status,
      projectName: th.repoLabel,
      modelLabel: th.modelLabel,
      branch: th.branch,
      updatedAt: th.updatedAt,
      needsAttention: ATTENTION_WORKER_STATUSES.has(th.status),
      active: ACTIVE_WORKER_STATUSES.has(th.status),
    });
  }
  const groups = master.botGroups.listGroups();
  const botSummaries: BotSidebarBotSummary[] = bots.map(bot => {
    const counts = countsMap.get(bot.id) ?? {
      items: 0,
      needsYou: 0,
      activeWork: 0,
    };
    const ownedWorkers = (workersByBot.get(bot.id) ?? [])
      .slice()
      .sort((a, b) => {
        if (a.needsAttention !== b.needsAttention)
          return a.needsAttention ? -1 : 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
    const runningWorkers = ownedWorkers.filter(w => w.active);
    const blockingFailedWorkers =
      selectUnsupersededBlockingFailures(ownedWorkers);
    const finishedWorkers = blockingFailedWorkers;
    const workerAttention = runningWorkers.filter(w => w.needsAttention).length;
    const attentionCount = counts.needsYou + workerAttention;
    const liveGroupActivity = master.botGroups.getActiveBotActivity(bot.id);
    const botHomes = master.botGroups.store.listHomeRoomsForBot(bot.id);
    const home =
      botHomes.find(room => room.id === botHomeRoomId(bot.id)) ?? botHomes[0];
    const homeActiveTurn = botHomes.some(room =>
      Boolean(
        master.sessionRunner.journalStore.getActiveTurn(
          botRoomSessionId(room.id),
        ),
      ),
    );
    const workingCount =
      Math.max(runningWorkers.length, counts.activeWork) +
      (liveGroupActivity || homeActiveTurn ? 1 : 0);
    const isPaused = bot.status === 'paused';
    const signal: BotSidebarSignal = isPaused
      ? null
      : attentionCount > 0
        ? 'attention'
        : workingCount > 0
          ? 'working'
          : null;
    const newest = ownedWorkers.reduce<BotSidebarWorkerSummary | undefined>(
      (last, worker) =>
        !last || worker.updatedAt > last.updatedAt ? worker : last,
      undefined,
    );
    const openedProjectPathSet = new Set<string>();
    const homeProjectPath = home?.projectPath?.trim() || undefined;
    for (const room of botHomes) {
      if (room.projectPath?.trim()) {
        openedProjectPathSet.add(room.projectPath.trim());
      }
    }
    const memberGroups = groups.filter(g =>
      g.members.some(m => m.botId === bot.id),
    );
    for (const g of memberGroups) {
      if (g.projectPath?.trim()) {
        openedProjectPathSet.add(g.projectPath.trim());
      }
    }
    for (const worker of ownedWorkers) {
      const workerPath = workspacePathBySessionId.get(worker.sessionId);
      if (workerPath) openedProjectPathSet.add(workerPath);
    }

    const workerSuccessByProject = new Map<string, number>();
    for (const worker of ownedWorkers) {
      if (!SUCCEEDED_WORKER_STATUSES.has(worker.status)) continue;
      const ms = parseIsoMs(worker.updatedAt);
      if (ms === null) continue;
      const normWs = normalizeCleanupPath(
        workspacePathBySessionId.get(worker.sessionId),
      );
      if (!normWs) continue;
      const prev = workerSuccessByProject.get(normWs);
      if (prev === undefined || ms > prev) {
        workerSuccessByProject.set(normWs, ms);
      }
    }
    const hasUnresolvedRoomFailure = hasUnresolvedBotRoomFailure(
      bot.id,
      knownBotIds,
      [...botHomes, ...memberGroups],
      master.botGroups.store,
      frozenCutoffs,
      workerSuccessByProject,
    );
    const hasFailed = Boolean(
      blockingFailedWorkers.length > 0 || hasUnresolvedRoomFailure,
    );

    const latestRoom = [...botHomes, ...memberGroups]
      .filter(g => g?.latest)
      .sort((a, b) =>
        b!.latest!.createdAt.localeCompare(a!.latest!.createdAt),
      )[0];
    const roomMessage = latestRoom?.latest;
    const roomIsLatest =
      roomMessage && (!newest || roomMessage.createdAt >= newest.updatedAt);
    const newestBlockingFailure = blockingFailedWorkers[0];

    const newestRunningChief = threads.find(
      th =>
        !th.archived &&
        !supersededThreadIds.has(th.threadId) &&
        resolveCanonicalBotId(th.botId, knownBotIds) === bot.id &&
        ACTIVE_WORKER_STATUSES.has(String(th.status || '')),
    );
    const cleanActiveTool =
      newestRunningChief?.activeTool &&
      !/-EncodedCommand\b/i.test(newestRunningChief.activeTool)
        ? newestRunningChief.activeTool
        : null;
    const activeActivity = isPaused
      ? '已暂停'
      : liveGroupActivity
        ? liveGroupActivity
        : cleanActiveTool
          ? `${cleanActiveTool} · ${newestRunningChief?.title ?? ''}`.trim()
          : newestRunningChief
            ? `执行中 · ${newestRunningChief.title}`
            : counts.needsYou > 0
              ? `有 ${counts.needsYou} 个事项待你确认`
              : hasFailed && newestBlockingFailure
                ? `失败 · ${newestBlockingFailure.title}`
                : undefined;
    return {
      botId: bot.id,
      name: bot.name,
      kind: bot.kind,
      avatar: bot.avatar ?? null,
      avatarColor: bot.avatarColor ?? null,
      avatarOutfit: bot.avatarOutfit ?? null,
      paused: isPaused,
      signal,
      attentionCount,
      unreadCount: 0,
      workingCount,
      latestPreview:
        liveGroupActivity ||
        (roomIsLatest
          ? latestRoom?.id === home?.id
            ? roomMessage.preview
            : `${latestRoom?.name} · ${roomMessage.preview}`
          : newest?.title) ||
        '',
      activeActivity,
      updatedAt: roomIsLatest
        ? roomMessage.createdAt
        : newest?.updatedAt || bot.updatedAt,
      runningWorkers,
      finishedWorkers,
      primaryCli: bot.primaryCli,
      model: bot.model,
      thinkingLevel: bot.thinkingLevel,
      apiModel: bot.providerRoute
        ? {
            providerId: bot.providerRoute.providerId,
            model: bot.providerRoute.model,
          }
        : undefined,
      homeUpdatedAt: home?.latest?.createdAt,
      homeProjectPath,
      openedProjectPaths: [...openedProjectPathSet],
      hasFailed,
      runningTotal: runningWorkers.length,
      finishedTotal: finishedWorkers.length,
    };
  });

  const groupSummaries: BotSidebarGroupSummary[] = groups.map(group => {
    const activeTurnCount = master.botGroups.store.countActiveOperations(
      group.id,
    );
    const recentGroupMsgs = readRecentRoomMessages(
      master.botGroups.store,
      group.id,
      16,
    );
    let hasFailed = false;
    if (activeTurnCount === 0) {
      const resolvedBotIds = new Set<string>();
      for (const msg of recentGroupMsgs) {
        if (!msg.turns.length) continue;
        for (const [canonicalBotId, turn] of latestTurnByBot(
          msg.turns,
          knownBotIds,
        ).entries()) {
          if (resolvedBotIds.has(canonicalBotId)) continue;
          if (turn.status === 'completed') {
            resolvedBotIds.add(canonicalBotId);
            continue;
          }
          if (turn.status !== 'failed' && turn.status !== 'interrupted') {
            continue;
          }
          const tsMs = resolveTurnTimestampMs(turn, msg.createdAt);
          if (
            tsMs !== null &&
            isRoomTimestampBeforeFreeze(group, tsMs, frozenCutoffs)
          ) {
            resolvedBotIds.add(canonicalBotId);
            continue;
          }
          hasFailed = true;
          break;
        }
        if (hasFailed) break;
      }
    }
    return {
      groupId: group.id,
      name: group.name,
      replyMode: group.replyMode,
      memberBotIds: group.members.map(m => m.botId),
      projectPath: group.projectPath?.trim() || undefined,
      activeTurnCount,
      signal: activeTurnCount > 0 ? 'working' : null,
      hasFailed,
      latestPreview: group.latest
        ? `${group.latest.authorName}: ${group.latest.preview}`
        : '',
      updatedAt: group.latest?.createdAt || group.updatedAt,
    };
  });

  return {
    bots: botSummaries,
    groups: groupSummaries,
    totals: {
      totalBots: botSummaries.length,
      totalGroups: groupSummaries.length,
      attention: botSummaries.filter(b => b.signal === 'attention').length,
      unread: botSummaries.filter(b => b.signal === 'unread').length,
      working:
        botSummaries.filter(b => b.signal === 'working').length +
        groupSummaries.filter(g => g.signal === 'working').length,
    },
  };
}

export async function handleBotGroupRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  master: MasterAgentEngine,
  h: V4RouteHelpers,
): Promise<boolean> {
  const sub = url.pathname
    .slice('/api/v4/bot-groups'.length)
    .split('/')
    .filter(Boolean)
    .map(decodeURIComponent);
  const [groupId, action] = sub;
  const send = (data: unknown, status = 200) => {
    h.sendJson(res, status, data);
    return true;
  };
  const body = async () => asRecord(await h.readJsonBody(req));

  if (!groupId && req.method === 'GET') {
    return send({groups: master.botGroups.listGroups()});
  }
  if (!groupId && req.method === 'POST') {
    const b = await body();
    const memberBotIds = Array.isArray(b.memberBotIds)
      ? b.memberBotIds.map(String)
      : [];
    const replyMode: BotGroupReplyMode =
      b.replyMode === 'all' ? 'all' : 'mentions_only';
    const group = master.botGroups.createGroup({
      name: reqString(b, 'name', 120),
      memberBotIds,
      replyMode,
      projectPath: typeof b.projectPath === 'string' ? b.projectPath : '',
    });
    return send({group}, 201);
  }
  if (groupId && !action && req.method === 'GET') {
    return send({group: master.botGroups.getGroup(groupId)});
  }
  if (groupId && !action && req.method === 'PATCH') {
    const b = await body();
    const group = master.botGroups.updateGroup(groupId, {
      revision: typeof b.revision === 'number' ? b.revision : undefined,
      name: typeof b.name === 'string' ? b.name : undefined,
      replyMode:
        b.replyMode === 'all' || b.replyMode === 'mentions_only'
          ? b.replyMode
          : undefined,
      projectPath:
        typeof b.projectPath === 'string' ? b.projectPath : undefined,
      memberBotIds: Array.isArray(b.memberBotIds)
        ? b.memberBotIds.map(String)
        : undefined,
      sidebarOrder:
        typeof b.sidebarOrder === 'number' ? b.sidebarOrder : undefined,
    });
    return send({group});
  }
  if (groupId && !action && req.method === 'DELETE') {
    await master.botGroups.deleteGroup(groupId);
    return send({deleted: groupId});
  }
  if (groupId && action === 'messages' && req.method === 'GET') {
    const threadId = url.searchParams.get('threadId') ?? '';
    const limitParam = url.searchParams.get('limit');
    const beforeParam = url.searchParams.get('beforeSequence');
    const messages = master.botGroups.listMessages(groupId, threadId, {
      limit: limitParam ? Number(limitParam) : undefined,
      beforeSequence: beforeParam ? Number(beforeParam) : undefined,
    });
    return send({
      group: master.botGroups.getGroup(groupId),
      messages,
      activeTurnCount: master.botGroups.store.countActiveOperations(groupId),
    });
  }
  if (groupId && action === 'messages' && req.method === 'POST') {
    const b = await body();
    const result = await master.botGroups.sendMessage({
      groupId,
      composerRun: parseComposerRun(b.composerRun),
      threadId: typeof b.threadId === 'string' ? b.threadId : '',
      text: reqString(b, 'text', 20_000),
      authorName: typeof b.authorName === 'string' ? b.authorName : undefined,
      clientMessageId:
        typeof b.clientMessageId === 'string' ? b.clientMessageId : undefined,
    });
    return send(result, 201);
  }
  if (groupId && action === 'stop' && req.method === 'POST') {
    const outcome = await master.botGroups.stopGroup(groupId);
    return send(outcome);
  }
  if (groupId && action === 'retry' && req.method === 'POST') {
    const b = await body();
    const turnId =
      (typeof b.turnId === 'string' && b.turnId.trim()) ||
      reqString(b, 'operationId', 200);
    const composerRun = parseComposerRun(b.composerRun);
    const rawThinking = b.thinkingLevel;
    const thinkingLevel =
      rawThinking === 'low' ||
      rawThinking === 'medium' ||
      rawThinking === 'high' ||
      rawThinking === 'xhigh' ||
      rawThinking === 'max'
        ? rawThinking
        : undefined;
    const outcome = await master.botGroups.retryTurn(groupId, turnId, {
      composerRun,
      thinkingLevel: composerRun?.thinkingLevel ?? thinkingLevel,
    });
    return send(outcome);
  }
  if (groupId && action === 'rewind' && req.method === 'POST') {
    const b = await body();
    const messageId = reqString(b, 'messageId', 200);
    const outcome = await master.botGroups.rewindGroup(groupId, messageId);
    return send(outcome);
  }
  if (
    groupId &&
    action === 'permission-mode' &&
    (req.method === 'PUT' || req.method === 'PATCH' || req.method === 'POST')
  ) {
    const b = await body();
    if (!isCliPermissionMode(b.permissionMode)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Invalid permissionMode value',
        400,
      );
    }
    const outcome = await master.botGroups.applyRoomPermissionMode(
      groupId,
      b.permissionMode,
    );
    return send(outcome);
  }

  throw new ForgeError('NOT_FOUND', 'Unknown bot-group route', 404);
}
