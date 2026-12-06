import {existsSync} from 'node:fs';
import {basename} from 'node:path';
import {
  fileReadOutput,
  readFileChange,
  type ConversationFileRead,
} from '../../shared/conversation-files.ts';
import {classifyTurnFailureText} from '../../shared/turn-notice-classifier.ts';
import {orderedThreadReplies} from '../../shared/thread-conversation.ts';
import {providerRecord} from '../../shared/native-provider-prompt.ts';
import {isNativeProviderPromptLive} from '../providers/native-provider-prompts.ts';
import {
  archivedThreadFileScope,
  restoreArchivedToolDetails,
} from '../daemon/archived-thread-files.ts';
import {
  detectNativeTranscriptCli,
  readNativeTranscriptIncremental,
} from '../providers/native-transcript-decoder.ts';
import {readTracePlan} from '../orchestration/conversation-plan.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {MasterAgentEngine} from './master-agent.ts';
import {BOT_INBOX_SESSION_ID} from '../../shared/bot-chat.ts';
import {botModelLabel} from '../../shared/bot-workspace.ts';
import type {
  UnifiedThreadEventItem,
  UnifiedThreadKind,
  UnifiedThreadProjection,
  UnifiedThreadStatus,
} from '../../shared/v4-types.ts';
import {
  detectWorktreePullRequest,
  getCachedWorktreePullRequest,
} from '../git/thread-pr-tracker.ts';
import {readThreadUserMetaMap} from '../daemon/runtime-media-and-thread-routes.ts';
import type {
  SwarmThreadRecord,
  ThreadPullRequestMeta,
} from '../../shared/swarm-types.ts';

const TINTS: readonly UnifiedThreadProjection['colorToken'][] = [
  'sage',
  'mist',
  'sand',
  'lavender',
];

const STALL_MS = 120_000;

function pickTint(key: string): UnifiedThreadProjection['colorToken'] {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return TINTS[hash % TINTS.length] ?? 'sage';
}

function safeJson(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function resolveBotIdentity(
  master: MasterAgentEngine,
  botId: string,
  fallbackModel: string,
): {botName: string; vendorBrand: string; modelLabel: string} {
  try {
    const bot = master.botWorkspaces.get(botId);
    const model = botModelLabel(bot);
    return {
      botName: bot.name,
      vendorBrand: bot.vendorBrand || 'master',
      modelLabel: fallbackModel || model,
    };
  } catch {
    const agent = master.gateway
      .listAgents()
      .find(a => a.id === botId || a.handle === botId);
    if (agent) {
      return {
        botName: agent.displayName,
        vendorBrand: agent.harnessId ?? agent.avatarKey ?? 'master',
        modelLabel:
          fallbackModel || agent.modelId || agent.harnessId || 'gateway',
      };
    }
    return {
      botName: botId === 'chief-supervisor' ? 'Harnessless Bot' : botId,
      vendorBrand: 'master',
      modelLabel: fallbackModel || 'chief',
    };
  }
}

function summarizeChiefEvent(
  kind: string,
  data: Record<string, unknown>,
): string {
  if (typeof data.summary === 'string' && data.summary.trim()) {
    return data.summary.trim();
  }
  if (typeof data.text === 'string' && data.text.trim()) {
    return data.text.trim();
  }
  if (typeof data.message === 'string' && data.message.trim()) {
    return data.message.trim();
  }
  if (typeof data.error === 'string' && data.error.trim()) {
    return data.error.trim();
  }
  if (typeof data.digest === 'string' && data.digest.trim()) {
    return data.digest.trim();
  }
  if (typeof data.instruction === 'string' && data.instruction.trim()) {
    return data.instruction.trim();
  }
  switch (kind) {
    case 'worker-start':
      return typeof data.title === 'string'
        ? `启动执行：${data.title}`
        : '开始执行工作线程';
    case 'worker-end':
      return '工作线程已完成本轮响应';
    case 'worker-failed':
      return '工作线程执行失败';
    case 'checkpoint':
      return typeof data.nodeId === 'string'
        ? `检查点 ${data.nodeId}`
        : '记录检查点';
    case 'gate':
      return data.passed ? '验收门禁通过' : '验收门禁未通过';
    case 'stalled':
      return '检测到线程无新输出，已触发巡检';
    default:
      return kind;
  }
}

function mapChiefStatus(
  rawStatus: string,
  operation: string | null,
  activeTool: string | null,
  isStalled: boolean,
): UnifiedThreadStatus {
  if (isStalled) return 'stalled';
  if (rawStatus === 'running') {
    if (activeTool === 'monitor' || operation === 'monitor')
      return 'monitoring';
    return 'running';
  }
  if (
    rawStatus === 'queued' ||
    rawStatus === 'starting' ||
    rawStatus === 'ready' ||
    rawStatus === 'done' ||
    rawStatus === 'failed' ||
    rawStatus === 'paused' ||
    rawStatus === 'awaiting_human' ||
    rawStatus === 'waiting' ||
    rawStatus === 'interrupted'
  ) {
    return rawStatus;
  }
  return 'ready';
}

function statusSortRank(status: UnifiedThreadStatus): number {
  switch (status) {
    case 'running':
      return 0;
    case 'starting':
      return 1;
    case 'monitoring':
      return 2;
    case 'stalled':
      return 3;
    case 'awaiting_human':
    case 'waiting':
      return 4;
    case 'queued':
      return 5;
    case 'failed':
      return 6;
    case 'ready':
      return 7;
    case 'paused':
    case 'interrupted':
      return 8;
    case 'done':
      return 9;
  }
}

function ensureChiefTablesReadable(store: ForgeStore): boolean {
  const row = store.db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_threads'",
    )
    .get();
  return Boolean(row);
}

function threadIsArchived(store: ForgeStore, threadId: string) {
  return Boolean(
    store.db
      .prepare('SELECT 1 FROM v4_rewound_threads WHERE thread_id=?')
      .get(threadId),
  );
}

function parseStoredPr(
  raw: string | null | undefined,
): ThreadPullRequestMeta | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ThreadPullRequestMeta;
    return parsed &&
      typeof parsed.number === 'number' &&
      typeof parsed.url === 'string'
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function resolvePullRequestNonBlocking(
  worktreePath: string | null,
  branch: string | null,
  storedPrJson: string | null | undefined,
): ThreadPullRequestMeta | null {
  const cached = getCachedWorktreePullRequest(worktreePath, branch);
  if (cached !== undefined) return cached;
  if (worktreePath && branch && branch !== 'main' && branch !== 'master') {
    void detectWorktreePullRequest(worktreePath, branch).catch(() => null);
  }
  return parseStoredPr(storedPrJson);
}

function projectChiefRow(
  store: ForgeStore,
  master: MasterAgentEngine,
  row: Record<string, unknown>,
  nowMs = Date.now(),
  metaMap?: ReturnType<typeof readThreadUserMetaMap>,
): UnifiedThreadProjection {
  const id = String(row.id);
  const sessionId = String(row.session_id);
  const sourceSessionId = String(row.source_session_id || sessionId);
  const repoId = String(row.repo_id ?? '');
  const botId = String(row.bot_id || 'chief-supervisor');
  const rawModelLabel = String(row.model_label ?? '');
  const identity = resolveBotIdentity(master, botId, rawModelLabel);
  const repo = repoId ? store.getRepository(repoId) : null;
  const sess = store.v4.getSession(sessionId);
  const repoLabel =
    repo?.name ||
    (sessionId === BOT_INBOX_SESSION_ID
      ? 'Harnessless Bot'
      : sess?.title ||
        (row.worktree_path ? basename(String(row.worktree_path)) : 'Bot 协同'));

  const stats = store.db
    .prepare(
      'SELECT COUNT(*) AS cnt, MAX(created_at) AS last_at FROM chief_thread_events WHERE thread_id=?',
    )
    .get(id) as {cnt?: number; last_at?: string | null} | undefined;
  const latestEventRow = store.db
    .prepare(
      'SELECT kind, data_json, created_at FROM chief_thread_events WHERE thread_id=? ORDER BY id DESC LIMIT 1',
    )
    .get(id) as
    {kind?: string; data_json?: string; created_at?: string} | undefined;
  const latestData = safeJson(latestEventRow?.data_json);

  const hasHbTable = Boolean(
    store.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_heartbeat_threads'",
      )
      .get(),
  );
  const hbRow = hasHbTable
    ? (store.db
        .prepare(
          'SELECT last_progress, last_signal FROM chief_heartbeat_threads WHERE id=?',
        )
        .get(id) as {last_progress?: string; last_signal?: string} | undefined)
    : undefined;

  const updatedAt = String(row.updated_at);
  const createdAt = String(row.created_at || updatedAt);
  const heartbeatAt =
    hbRow?.last_progress || latestEventRow?.created_at || updatedAt;
  const rawStatus = String(row.status);
  const operation = typeof row.operation === 'string' ? row.operation : null;
  const activeTool =
    typeof row.active_tool === 'string' && row.active_tool
      ? row.active_tool
      : operation;
  const parsedHeartbeat = Date.parse(heartbeatAt);
  const isStalled =
    ['running', 'starting'].includes(rawStatus) &&
    Number.isFinite(parsedHeartbeat) &&
    nowMs - parsedHeartbeat > STALL_MS;
  const status = mapChiefStatus(rawStatus, operation, activeTool, isStalled);

  const threadKindRaw = String(row.thread_kind || '');
  const threadKind: UnifiedThreadKind =
    threadKindRaw === 'bot_task' ||
    threadKindRaw === 'research' ||
    threadKindRaw === 'conversation' ||
    threadKindRaw === 'engineering'
      ? threadKindRaw
      : repoId
        ? 'engineering'
        : 'bot_task';

  const errorText = typeof row.error === 'string' ? row.error : null;
  const storedSummary =
    typeof row.last_summary === 'string' ? row.last_summary.trim() : '';
  const eventSummary = latestEventRow?.kind
    ? summarizeChiefEvent(String(latestEventRow.kind), latestData)
    : '';
  const lastSummary =
    storedSummary ||
    errorText ||
    eventSummary ||
    String(row.goal ?? '').slice(0, 160);

  const userMeta = (metaMap ?? readThreadUserMetaMap(store.db)).get(id);
  const branch =
    typeof row.branch === 'string' && row.branch ? row.branch : null;
  const worktreePath =
    typeof row.worktree_path === 'string' && row.worktree_path
      ? row.worktree_path
      : null;
  const pullRequest = resolvePullRequestNonBlocking(
    worktreePath,
    branch,
    userMeta?.prJson,
  );
  return {
    threadId: id,
    source: 'chief',
    archived: userMeta?.archived ?? threadIsArchived(store, id),
    pinned: userMeta?.pinned ?? false,
    completed: userMeta?.completed ?? false,
    section: userMeta?.section,
    keepAwake: userMeta?.keepAwake ?? false,
    forkedFromThreadId: userMeta?.forkedFromThreadId ?? null,
    pullRequest,
    threadKind,
    sessionId,
    sourceSessionId,
    sourcePostId: String(row.source_post_id || ''),
    rootPostId: null,
    repoId,
    repoLabel,
    botId,
    botName: identity.botName,
    vendorBrand: identity.vendorBrand,
    modelLabel: identity.modelLabel,
    title: userMeta?.customTitle || String(row.title),
    goal: String(row.goal),
    mode: String(row.mode || 'auto'),
    priority:
      row.priority === 'urgent' ||
      row.priority === 'high' ||
      row.priority === 'low'
        ? row.priority
        : 'medium',
    status,
    activeTool,
    activeOperation: operation,
    lastSummary,
    error: errorText,
    branch,
    worktreePath,
    terminalId: typeof row.terminal_id === 'string' ? row.terminal_id : null,
    parentThreadId:
      userMeta?.parentThreadId !== undefined
        ? userMeta.parentThreadId
        : typeof row.parent_thread_id === 'string' && row.parent_thread_id
          ? row.parent_thread_id
          : null,
    colorToken: pickTint(botId + ':' + id),
    eventCount: Number(stats?.cnt ?? 0),
    unread:
      userMeta?.unread !== undefined
        ? userMeta.unread
        : status === 'done' ||
          status === 'failed' ||
          status === 'awaiting_human',
    isStalled,
    heartbeatAt,
    updatedAt,
    createdAt,
  };
}

function projectSwarmRow(
  store: ForgeStore,
  master: MasterAgentEngine,
  th: SwarmThreadRecord,
  parentChiefId: string | null,
  metaMap?: ReturnType<typeof readThreadUserMetaMap>,
): UnifiedThreadProjection {
  const sess = store.v4.getSession(th.sessionId);
  const repo = sess?.repoId ? store.getRepository(sess.repoId) : null;
  const botId = th.activeAgentId || th.subagents[0] || 'agent-coordinator';
  const identity = resolveBotIdentity(master, botId, th.modelLabel ?? '');
  const userMeta = (metaMap ?? readThreadUserMetaMap(store.db)).get(
    th.threadId,
  );
  const pullRequest =
    th.pullRequest ??
    resolvePullRequestNonBlocking(
      sess?.workspacePath ?? null,
      null,
      userMeta?.prJson,
    );
  const status: UnifiedThreadStatus =
    th.status === 'awaiting_human'
      ? 'awaiting_human'
      : th.status === 'failed'
        ? 'failed'
        : th.status === 'done'
          ? 'done'
          : th.status === 'queued'
            ? 'queued'
            : 'running';
  let goalText = '';
  if (th.rootPostId) {
    const rootRow = store.db
      .prepare('SELECT content FROM v4_collab_posts WHERE id=? LIMIT 1')
      .get(th.rootPostId) as {content?: string} | undefined;
    if (rootRow?.content) {
      goalText = String(rootRow.content)
        .replace(
          /^已派发(?:只读分析|线程|任务)[「「][^」」]+[」」][。.:：\s]*/u,
          '',
        )
        .replace(
          /^Dispatched\s+(?:read-only\s+)?(?:thread|analysis)\s+["“][^"”]+["”][.:\s]*/i,
          '',
        )
        .replace(/^在你的工作树中执行[:：]\s*/u, '')
        .trim();
    }
  }
  return {
    threadId: th.threadId,
    source: 'swarm',
    archived: userMeta?.archived ?? threadIsArchived(store, th.threadId),
    pinned: userMeta?.pinned ?? false,
    completed: userMeta?.completed ?? false,
    section: userMeta?.section,
    keepAwake: userMeta?.keepAwake ?? false,
    forkedFromThreadId: userMeta?.forkedFromThreadId ?? null,
    pullRequest,
    threadKind: th.fileScope.length > 0 ? 'engineering' : 'bot_task',
    sessionId: th.sessionId,
    sourceSessionId: th.sessionId,
    sourcePostId: th.sourcePostId ?? th.rootPostId,
    rootPostId: th.rootPostId,
    repoId: sess?.repoId ?? '',
    repoLabel:
      repo?.name ||
      (th.sessionId === BOT_INBOX_SESSION_ID
        ? 'Harnessless Bot'
        : sess?.title || ''),
    botId,
    botName: identity.botName,
    vendorBrand: identity.vendorBrand,
    modelLabel: th.modelLabel || identity.modelLabel,
    title: userMeta?.customTitle || th.title,
    goal: goalText,
    mode: th.phaseId,
    priority: 'medium',
    status,
    activeTool: status === 'running' ? th.phaseId : null,
    activeOperation: status === 'running' ? th.phaseId : null,
    lastSummary: th.summary,
    error: status === 'failed' ? th.summary : null,
    branch: pullRequest?.branch ?? null,
    worktreePath: sess?.workspacePath ?? null,
    terminalId: null,
    parentThreadId:
      userMeta?.parentThreadId !== undefined
        ? userMeta.parentThreadId
        : parentChiefId,
    colorToken: th.colorToken,
    eventCount: 1,
    unread:
      userMeta?.unread !== undefined
        ? userMeta.unread
        : status === 'done' ||
          status === 'failed' ||
          status === 'awaiting_human',
    isStalled: false,
    heartbeatAt: th.updatedAt,
    updatedAt: th.updatedAt,
    createdAt: th.createdAt,
  };
}

export function getUnifiedThread(
  store: ForgeStore,
  master: MasterAgentEngine,
  threadId: string,
): UnifiedThreadProjection | null {
  if (ensureChiefTablesReadable(store)) {
    const row = store.db
      .prepare('SELECT * FROM chief_threads WHERE id=?')
      .get(threadId) as Record<string, unknown> | undefined;
    if (row) return projectChiefRow(store, master, row);
  }
  const swarm = master.swarm.getThread(threadId);
  if (swarm) return projectSwarmRow(store, master, swarm, null);
  return null;
}

export function listUnifiedThreads(
  store: ForgeStore,
  master: MasterAgentEngine,
  sessionId?: string,
): UnifiedThreadProjection[] {
  const results: UnifiedThreadProjection[] = [];
  const childWorkerToChief = new Map<string, string>();
  const nowMs = Date.now();

  if (ensureChiefTablesReadable(store)) {
    const rows = (
      sessionId
        ? store.db
            .prepare(
              'SELECT * FROM chief_threads WHERE session_id=? OR source_session_id=? ORDER BY updated_at DESC, id',
            )
            .all(sessionId, sessionId)
        : store.db
            .prepare(
              `SELECT * FROM chief_threads t WHERE NOT EXISTS (
                SELECT 1 FROM v4_removed_conversations WHERE session_id IN (t.session_id,t.source_session_id)
              ) ORDER BY updated_at DESC, id`,
            )
            .all()
    ) as Record<string, unknown>[];

    for (const row of rows) {
      results.push(projectChiefRow(store, master, row, nowMs));
    }

    const links = store.db
      .prepare(
        "SELECT thread_id, json_extract(data_json, '$.workerId') AS wid FROM chief_thread_events WHERE kind='worker-start'",
      )
      .all() as {thread_id?: string; wid?: string}[];
    for (const link of links) {
      if (link.thread_id && link.wid) {
        childWorkerToChief.set(String(link.wid), String(link.thread_id));
      }
    }
  }

  const sessions = sessionId ? [{id: sessionId}] : store.v4.listSessions();
  const seen = new Set(results.map(r => r.threadId));
  for (const s of sessions) {
    for (const sw of master.swarm.listThreads(s.id)) {
      if (seen.has(sw.threadId)) continue;
      const parentChiefId = childWorkerToChief.get(sw.threadId) ?? null;
      // Avoid cluttering standalone list when a chief worker has identical title and no distinct sub-info
      results.push(projectSwarmRow(store, master, sw, parentChiefId));
      seen.add(sw.threadId);
    }
  }

  return results.sort(
    (a, b) =>
      statusSortRank(a.status) - statusSortRank(b.status) ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.threadId.localeCompare(b.threadId),
  );
}

const SYNTHETIC_THREAD_CHATTER = new Set([
  '已发起实时模型调用。',
  'Requested a live model response.',
  '已受理只读派工，正在请求统筹模型制定分工。',
  'Accepted for read-only delegation. Requesting a plan from the coordinator model.',
]);

function isSyntheticThreadChatter(text: string): boolean {
  return SYNTHETIC_THREAD_CHATTER.has(text.trim());
}

function unwrapNativeUserPrompt(rawText: string): {
  readonly text: string;
  readonly senderKind?: 'human' | 'bot';
  readonly senderName?: string;
} {
  let text = rawText.trim();
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (
        typeof parsed.instruction === 'string' &&
        parsed.instruction.trim() &&
        ('priorConversation' in parsed || 'threadTitle' in parsed)
      ) {
        text = parsed.instruction.trim();
      }
    } catch {
      // Keep original text if not JSON.
    }
  }
  const botMatch = /^\[主管 Bot 决策 · ([^\]]+)\]\s*\n?([\s\S]*)$/.exec(text);
  if (botMatch) {
    return {
      text: (botMatch[2] || '').trim() || text,
      senderKind: 'bot',
      senderName: botMatch[1]!.trim(),
    };
  }
  return {text};
}

function buildNativeFileRead(
  path: string,
  inputObj: Record<string, unknown> | undefined,
  output: string,
): ConversationFileRead {
  const parsed = fileReadOutput(path, output);
  const rawOffset =
    typeof inputObj?.offset === 'number'
      ? inputObj.offset
      : typeof inputObj?.start_line === 'number'
        ? inputObj.start_line
        : undefined;
  const firstLine =
    rawOffset && Number.isSafeInteger(rawOffset) && rawOffset > 0
      ? rawOffset
      : parsed.firstLine;
  const lineCount = parsed.content ? parsed.content.split('\n').length : 0;
  const endLine =
    parsed.endLine ?? (lineCount > 0 ? firstLine + lineCount - 1 : undefined);
  return {
    path,
    content: parsed.content,
    firstLine,
    ...(endLine && endLine >= firstLine ? {endLine} : {}),
  };
}

function extractBatchLabelMap(
  events: readonly UnifiedThreadEventItem[],
): Map<string, string> {
  const labels = new Map<string, string>();
  for (const ev of events) {
    if (ev.kind !== 'activity') continue;
    const list = ev.data.activity;
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (
        rec.kind === 'tool' &&
        typeof rec.id === 'string' &&
        typeof rec.batchLabel === 'string' &&
        rec.batchLabel.trim()
      ) {
        labels.set(rec.id, rec.batchLabel.trim());
      }
    }
  }
  return labels;
}

function projectNativeTranscriptEvents(
  thread: UnifiedThreadProjection,
  filePath: string,
  batchLabels?: ReadonlyMap<string, string>,
): UnifiedThreadEventItem[] {
  const cliId = detectNativeTranscriptCli(thread.modelLabel, filePath);
  const {messages} = readNativeTranscriptIncremental(filePath, cliId, 0);
  if (messages.length === 0) return [];
  const events: UnifiedThreadEventItem[] = [];
  const toolCallsById = new Map<
    string,
    {
      readonly item: UnifiedThreadEventItem;
      readonly toolName: string;
      readonly pathCandidate?: string;
      readonly inputObj?: Record<string, unknown>;
    }
  >();
  let pendingThinking: string[] = [];
  const flushStandaloneThinking = (baseId: string, createdAt: string): void => {
    if (pendingThinking.length === 0) return;
    const text = pendingThinking.join('\n\n').trim();
    pendingThinking = [];
    if (!text) return;
    events.push({
      id: `${baseId}:think`,
      threadId: thread.threadId,
      kind: 'thinking',
      summary: text.slice(0, 140),
      data: {text},
      createdAt,
    });
  };
  let seq = 0;
  for (const msg of messages) {
    const createdAt =
      msg.timestamp !== null
        ? new Date(msg.timestamp).toISOString()
        : thread.createdAt;
    if (msg.errorMessage?.trim() || msg.stopReason === 'error') {
      seq += 1;
      const errText =
        msg.errorMessage?.trim() ||
        'Model invocation terminated with error status.';
      const notice = classifyTurnFailureText({
        rawText: errText,
        isEn: false,
        modelLabel: thread.modelLabel || undefined,
      });
      events.push({
        id: `native:${msg.id}:err:${seq}`,
        threadId: thread.threadId,
        kind: 'turn-notice',
        summary: notice.label,
        data: {notice, error: errText},
        createdAt,
      });
    }
    for (const block of msg.blocks) {
      seq += 1;
      const eventId = `native:${msg.id}:${seq}`;
      if (block.type === 'thinking') {
        const text = block.text.trim();
        if (!text) continue;
        events.push({
          id: `${eventId}:think`,
          threadId: thread.threadId,
          kind: 'thinking',
          summary: text.slice(0, 140),
          data: {text},
          createdAt,
        });
      } else if (block.type === 'tool-call') {
        flushStandaloneThinking(eventId, createdAt);
        const callId = block.toolCallId ?? eventId;
        const inputObj =
          block.input &&
          typeof block.input === 'object' &&
          !Array.isArray(block.input)
            ? (block.input as Record<string, unknown>)
            : undefined;
        const pathCandidate =
          typeof inputObj?.['path'] === 'string'
            ? inputObj['path']
            : typeof inputObj?.['file_path'] === 'string'
              ? inputObj['file_path']
              : undefined;
        const commandCandidate =
          typeof inputObj?.['command'] === 'string'
            ? inputObj['command']
            : typeof block.input === 'string'
              ? block.input
              : undefined;
        const batchLabel = batchLabels?.get(callId);
        const item: UnifiedThreadEventItem = {
          id: eventId,
          threadId: thread.threadId,
          kind: 'tool-call',
          summary: block.name,
          data: {
            callId,
            toolName: block.name,
            toolInput: block.input,
            ...(pathCandidate ? {path: pathCandidate} : {}),
            ...(commandCandidate ? {command: commandCandidate} : {}),
            ...(batchLabel ? {batchLabel} : {}),
            status: 'done',
          },
          createdAt,
        };
        toolCallsById.set(callId, {
          item,
          toolName: block.name,
          pathCandidate,
          inputObj,
        });
        events.push(item);
      } else if (block.type === 'tool-result') {
        const callId = block.toolCallId;
        const existing = callId ? toolCallsById.get(callId) : undefined;
        if (existing) {
          const isReadTool =
            /^(?:read|read_file)$/i.test(existing.toolName) &&
            Boolean(existing.pathCandidate) &&
            block.isError !== true;
          Object.assign(existing.item.data, {
            output: block.output,
            isError: block.isError === true,
            status: block.isError === true ? 'failed' : 'done',
            ...(isReadTool && existing.pathCandidate
              ? {
                  fileRead: buildNativeFileRead(
                    existing.pathCandidate,
                    existing.inputObj,
                    block.output,
                  ),
                }
              : {}),
          });
        } else {
          events.push({
            id: eventId,
            threadId: thread.threadId,
            kind: 'tool-result',
            summary: block.output.slice(0, 140) || 'tool-result',
            data: {
              callId: callId ?? eventId,
              output: block.output,
              isError: block.isError === true,
              status: block.isError === true ? 'failed' : 'done',
            },
            createdAt,
          });
        }
      } else if (block.type === 'text') {
        const rawText = block.text.trim();
        if (!rawText || isSyntheticThreadChatter(rawText)) continue;
        if (msg.role === 'reasoning') {
          pendingThinking.push(rawText);
          continue;
        }
        if (msg.role === 'user') {
          flushStandaloneThinking(eventId, createdAt);
          const unwrapped = unwrapNativeUserPrompt(rawText);
          if (!unwrapped.text) continue;
          events.push({
            id: eventId,
            threadId: thread.threadId,
            kind: 'user_message',
            summary: unwrapped.text.slice(0, 240),
            data: {
              text: unwrapped.text,
              ...(unwrapped.senderKind
                ? {senderKind: unwrapped.senderKind}
                : {}),
              ...(unwrapped.senderName
                ? {senderName: unwrapped.senderName}
                : {}),
            },
            createdAt,
          });
          continue;
        }
        flushStandaloneThinking(eventId, createdAt);
        const cleanedAssistantText = rawText
          .replace(
            /<harnessless_decision>\s*[\s\S]*?\s*<\/harnessless_decision>/gi,
            '',
          )
          .trim();
        if (!cleanedAssistantText) continue;
        events.push({
          id: eventId,
          threadId: thread.threadId,
          kind: 'assistant-message',
          summary: cleanedAssistantText.slice(0, 240),
          data: {text: cleanedAssistantText},
          createdAt,
        });
      }
    }
  }
  if (pendingThinking.length > 0) {
    flushStandaloneThinking(`native:tail:${seq}`, thread.updatedAt);
  }
  return events;
}

export function readThreadEventLog(
  store: ForgeStore,
  master: MasterAgentEngine,
  threadId: string,
): {thread: UnifiedThreadProjection; events: UnifiedThreadEventItem[]} | null {
  const thread = getUnifiedThread(store, master, threadId);
  if (!thread) return null;

  if (thread.source === 'chief' && ensureChiefTablesReadable(store)) {
    const pathRow = store.db
      .prepare(
        'SELECT transcript_path, archived_transcript_path FROM chief_threads WHERE id=?',
      )
      .get(threadId) as
      | {
          transcript_path?: string | null;
          archived_transcript_path?: string | null;
        }
      | undefined;
    const nativeFile = [
      pathRow?.archived_transcript_path,
      pathRow?.transcript_path,
    ].find(
      (p): p is string =>
        typeof p === 'string' && p.trim().length > 0 && existsSync(p),
    );
    const rows = store.db
      .prepare(
        'SELECT id, thread_id, kind, data_json, created_at FROM chief_thread_events WHERE thread_id=? ORDER BY id ASC',
      )
      .all(threadId) as Record<string, unknown>[];
    const events: UnifiedThreadEventItem[] = rows.map(r => {
      const kind = String(r.kind);
      let data = safeJson(r.data_json);
      if (kind === 'native-prompt') {
        const prompt = providerRecord(data.prompt);
        if (
          prompt.status === 'pending' &&
          typeof prompt.id === 'string' &&
          !isNativeProviderPromptLive(prompt.id)
        )
          data = {...data, prompt: {...prompt, status: 'worker-ended'}};
      }
      return {
        id: Number(r.id),
        threadId,
        kind,
        summary: summarizeChiefEvent(kind, data),
        data,
        createdAt: String(r.created_at),
      };
    });
    if (nativeFile) {
      const batchLabels = extractBatchLabelMap(events);
      const nativeEvents = projectNativeTranscriptEvents(
        thread,
        nativeFile,
        batchLabels,
      );
      if (nativeEvents.length > 0) {
        const preservedKinds = new Set([
          'native-prompt',
          'native-image',
          'turn-notice',
          'worker-failed',
          'interrupted',
          'stalled',
          'bot-decision',
          'decision-card',
        ]);
        const overlayEvents = events.filter(event =>
          preservedKinds.has(event.kind),
        );
        return {
          thread,
          events: orderedThreadReplies(
            [...nativeEvents, ...overlayEvents].sort((a, b) =>
              a.createdAt.localeCompare(b.createdAt),
            ),
          ),
        };
      }
    }
    const archived =
      events.some(event => event.kind === 'tool-call' && event.data.path) &&
      archivedThreadFileScope(store, thread);
    return {
      thread,
      events: orderedThreadReplies(
        archived ? restoreArchivedToolDetails(archived, events) : events,
      ),
    };
  }

  const posts = store.db
    .prepare(
      'SELECT id, author_name, author_kind, model_label, content, attachments_json, created_at, updated_at FROM v4_collab_posts WHERE session_id=? AND (id=? OR parent_post_id=?) ORDER BY rowid ASC',
    )
    .all(thread.sessionId, thread.rootPostId, thread.rootPostId) as Record<
    string,
    unknown
  >[];
  const events: UnifiedThreadEventItem[] = [];
  for (const p of posts) {
    const postId = String(p.id);
    const content = String(p.content ?? '');
    const createdAt = String(p.created_at ?? '');
    const isRootDispatch =
      postId === thread.rootPostId && String(p.author_kind) !== 'human';
    let parsedAtts: Array<Record<string, unknown>> = [];
    if (typeof p.attachments_json === 'string' && p.attachments_json.trim()) {
      try {
        const raw = JSON.parse(p.attachments_json);
        if (Array.isArray(raw)) parsedAtts = raw;
      } catch {
        parsedAtts = [];
      }
    }
    const traceEvents = new Map<string, UnifiedThreadEventItem>();
    for (const att of parsedAtts) {
      if (att.kind === 'tool_trace' && Array.isArray(att.traceSteps)) {
        const items = readTracePlan(att);
        if (items) {
          events.push({
            id: postId + ':' + att.id,
            threadId,
            kind: 'plan-updated',
            summary: String(att.title ?? ''),
            data: {items, postId, planId: att.id},
            createdAt: String(p.updated_at ?? createdAt),
          });
          continue;
        }
        for (const step of att.traceSteps as Array<Record<string, unknown>>) {
          const stepId = String(step.id ?? `${postId}-step`);
          const change = readFileChange(step.fileChange);
          const stepLabel = String(step.label ?? '');
          const stepDetail = String(step.detail ?? '');
          const stepKind = String(step.kind ?? 'tool');
          const sources = Array.isArray(step.sources)
            ? (step.sources as Array<Record<string, unknown>>)
            : [];
          const firstPath =
            typeof sources[0]?.path === 'string'
              ? String(sources[0].path)
              : typeof sources[0]?.label === 'string'
                ? String(sources[0].label)
                : undefined;
          traceEvents.set(stepId, {
            id: `${postId}:${stepId}`,
            threadId,
            kind:
              stepKind === 'thinking' || stepKind === 'reasoning'
                ? 'thinking'
                : 'tool-call',
            summary: stepLabel || stepDetail.slice(0, 140),
            data: {
              callId: stepId,
              ...(change
                ? {
                    fileChange: change,
                    path: change.path,
                    output: change.patch,
                    diffAdd: change.added,
                    diffDel: change.removed,
                  }
                : {}),
              ...(step.publication ? {publication: step.publication} : {}),
              ...(step.artifactOpen ? {artifactOpen: step.artifactOpen} : {}),
              ...(step.staged !== undefined ? {staged: step.staged} : {}),
              toolName: stepLabel,
              fileRead: step.fileRead,
              fileEvidence: step.fileEvidence,
              toolInput: step.toolInput,
              webFetch: step.webFetch,
              ...(step.webFetch ? {output: step.detail} : {}),
              shell: step.shell,
              ...(!change
                ? {
                    path:
                      typeof step.target === 'string' ? step.target : firstPath,
                  }
                : {}),
              text: stepDetail,
              status: String(step.status ?? 'done'),
            },
            createdAt:
              step.shell || step.webFetch
                ? String(p.updated_at ?? createdAt)
                : createdAt,
          });
        }
      }
    }
    const activity = parsedAtts.find(
      att => att.kind === 'tool_trace' && Array.isArray(att.activity),
    )?.activity;
    if (Array.isArray(activity)) {
      for (const block of activity) {
        if (!block || typeof block.id !== 'string') continue;
        if (block.kind === 'tool') {
          const trace = traceEvents.get(block.id);
          if (trace) {
            events.push(trace);
            traceEvents.delete(block.id);
          } else if (typeof block.tool === 'string') {
            events.push({
              id: postId + ':' + block.id,
              threadId,
              kind: 'tool-call',
              summary: block.tool,
              data: {
                callId: block.id,
                toolName: block.tool,
                status: block.status,
                path: block.target,
                detail: block.detail,
              },
              createdAt,
            });
          }
        } else if (
          (block.kind === 'commentary' || block.kind === 'summary') &&
          typeof block.text === 'string'
        ) {
          events.push({
            id: postId + ':' + block.id,
            threadId,
            kind:
              block.kind === 'commentary' ? 'assistant-message' : 'thinking',
            summary: block.text.slice(0, 140),
            data: {text: block.text, phase: block.kind},
            createdAt,
          });
        }
      }
    }
    events.push(...traceEvents.values());
    if (isRootDispatch) {
      const cleanedPrompt = content
        .replace(
          /^已派发(?:只读分析|线程|任务)[「「][^」」]+[」」][。.:：\s]*/u,
          '',
        )
        .replace(
          /^Dispatched\s+(?:read-only\s+)?(?:thread|analysis)\s+["“][^"”]+["”][.:\s]*/i,
          '',
        )
        .replace(/^在你的工作树中执行[:：]\s*/u, '')
        .trim();
      events.push({
        id: postId,
        threadId,
        kind: 'instruction',
        summary: cleanedPrompt.slice(0, 240),
        data: {
          authorName: String(p.author_name),
          model: String(p.model_label),
          instruction: cleanedPrompt,
          text: cleanedPrompt,
        },
        createdAt,
      });
    } else if (
      !isSyntheticThreadChatter(content) &&
      (content.trim() ||
        parsedAtts.some(
          att =>
            att.kind === 'file' ||
            att.kind === 'html_mockup' ||
            att.kind === 'markdown_doc',
        ) ||
        !parsedAtts.some(att => att.traceMode === 'plan'))
    ) {
      events.push({
        id: postId,
        threadId,
        kind:
          String(p.author_kind) === 'human'
            ? 'user_message'
            : 'assistant-message',
        summary: content.slice(0, 240),
        data: {
          authorName: String(p.author_name),
          model: String(p.model_label),
          attachments: parsedAtts.filter(
            att =>
              att.kind === 'html_mockup' ||
              att.kind === 'markdown_doc' ||
              att.kind === 'file',
          ),
          text: content,
        },
        createdAt,
      });
    }
  }
  return {thread, events};
}

export function getUnifiedThreadEvents(
  store: ForgeStore,
  master: MasterAgentEngine,
  threadId: string,
) {
  const stream = readThreadEventLog(store, master, threadId);
  if (!stream) return null;
  const {thread, events} = stream;
  if (
    thread.goal &&
    !events.some(
      e =>
        e.kind === 'instruction' &&
        (!e.data.action || e.data.action === 'spawn'),
    )
  ) {
    events.unshift({
      id: 'thread-prompt',
      threadId,
      kind: 'instruction',
      summary: thread.goal,
      data: {instruction: thread.goal, action: 'spawn'},
      createdAt: thread.createdAt,
    });
  }
  const hidden = store.db
    .prepare('SELECT event_id FROM v4_thread_hidden_events WHERE thread_id=?')
    .all(threadId);
  const hiddenEventIds = hidden.map(row => String(row.event_id));
  const blocked = new Set(hiddenEventIds);
  return {
    thread,
    events: events.filter(event => !blocked.has(String(event.id))),
    hiddenEventIds,
  };
}

export function publishThreadSnapshot(
  store: ForgeStore,
  master: MasterAgentEngine,
  threadId: string,
): void {
  const thread = getUnifiedThread(store, master, threadId);
  if (!thread) return;
  master.publish({
    type: 'v4.thread.updated',
    sessionId: thread.sessionId,
    thread,
  });
}

export function publishThreadEvent(
  master: MasterAgentEngine,
  sessionId: string,
  event: UnifiedThreadEventItem,
): void {
  master.publish({
    type: 'v4.thread.event',
    sessionId,
    event,
  });
}
