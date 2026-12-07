import {existsSync, statSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import type {BotWorkspaceStore} from '../bots/bot-workspace.ts';
import {
  checkRequirementStageGate,
  preferredPlanningBot,
} from '../bots/chief-stage-routing.ts';
import {listChiefThreads} from '../bots/chief-thread-tools.ts';
import type {ChiefToolContext} from '../bots/chief-tool-contract.ts';
import {chiefToolOutput, chiefToolTarget} from '../bots/chief-tool-display.ts';
import type {ChiefTools} from '../bots/chief-tools.ts';
import type {ChiefWorkerEscalation} from '../bots/chief-worker-reports.ts';
import {extractIntentKeywords} from '../core/codebase-probe.ts';
import type {ResolvedInputImage} from '../media/local-media-store.ts';
import {listOpenFormalDecisions} from '../orchestration/formal-decisions.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {
  isDemoWorkspacePath,
  workspacePathKey,
} from '../persistence/workspace-path.ts';
import {
  BENCHMARK_PI_MODEL,
  benchmarkModelLocked,
  benchmarkTimeoutMs,
  withChiefModelSource,
} from '../providers/benchmark-model-lock.ts';
import {summarizeAvailableCliModels} from '../providers/flexible-model-resolver.ts';
import {
  invokeLocalCli,
  type CliLiveToolEvent,
  type LocalCliInvokeRequest,
  type LocalCliInvokeResult,
} from '../providers/local-cli-discovery.ts';
import {isBotInboxConversation} from '../../shared/bot-chat.ts';
import type {BotDocument} from '../../shared/bot-workspace.ts';
import {
  buildJournalItemKey,
  type SessionJournalEntry,
} from '../../shared/session-journal-types.ts';
import type {
  ChiefToolLiveEvent,
  ChiefTurnLiveState,
  CollabPostRecord,
  ConversationActivity,
  ConversationPlanItem,
  MasterSession,
  TurnRetryState,
  V4SseEvent,
} from '../../shared/v4-types.ts';
import {
  buildHostToolDefinitions,
  normalizePlanUpdatePayload,
  startHostToolBridgeServer,
} from './host-tool-bridge-server.ts';
import {PersistentCliUnsupportedError} from './persistent-cli/codex-persistent-session.ts';
import {
  isPersistentCliId,
  PersistentCliPool,
} from './persistent-cli/persistent-cli-pool.ts';
import {SessionJournalStore} from './session-journal-store.ts';
import {publishSessionPlanUpdate} from './session-plan-projection.ts';
import {
  extractTurnAbortReason,
  TurnStateMachine,
} from './turn-state-machine.ts';

const COORDINATOR_BOT_ID = 'chief-supervisor';
const DOCUMENT_ORDER: readonly BotDocument[] = [
  'SOUL.md',
  'IDENTITY.md',
  'AGENTS.md',
  'TOOLS.md',
  'HEARTBEAT.md',
  'MEMORY.md',
];

export class SessionTransportUnavailable extends Error {
  constructor(message?: string) {
    super(message);
    this.name = 'SessionTransportUnavailable';
  }
}

export class SessionTurnStopped extends Error {
  constructor(message?: string) {
    super(message);
    this.name = 'SessionTurnStopped';
  }
}

export class SessionTurnSuperseded extends Error {
  constructor(message = 'Turn attempt was superseded by a retry') {
    super(message);
    this.name = 'SessionTurnSuperseded';
  }
}

export interface TurnToolObservation {
  readonly target?: string;
  readonly displayOutput?: string;
  readonly references?: readonly Record<string, string>[];
  readonly tool: string;
  readonly callId?: string;
  readonly ok: boolean;
  readonly result: string;
}

export interface NativeSessionProviderHook {
  readonly kind: 'provider';
  readonly invokeWithTools: (input: {
    readonly systemPrompt: string;
    readonly userPrompt: string;
    readonly tools: readonly {
      readonly name: string;
      readonly description: string;
      readonly inputSchema: Readonly<Record<string, unknown>>;
    }[];
    readonly executeTool: (
      toolName: string,
      args: Record<string, unknown>,
      callId: string,
    ) => Promise<unknown>;
    readonly signal?: AbortSignal;
    readonly onRetry?: (retry: TurnRetryState) => void;
    readonly onResponseText?: (text: string) => void;
    readonly onThinkingText?: (thinking: string) => void;
    readonly onToolEvent?: (event: CliLiveToolEvent) => void;
  }) => Promise<{
    readonly text: string;
    readonly thinking?: string;
    readonly modelLabel: string;
  }>;
}

export interface NativeSessionTurnInput {
  readonly session: MasterSession;
  readonly post: CollabPostRecord;
  readonly language: 'en' | 'zh-CN';
  readonly turnId?: string;
  readonly attemptId?: number;
  readonly binding?:
    | {
        readonly kind: 'cli';
        readonly cliId: LocalCliInvokeRequest['cliId'];
        readonly model: string | null;
      }
    | NativeSessionProviderHook;
  readonly thinkingLevel?: LocalCliInvokeRequest['thinkingLevel'];
  readonly inputImages?: readonly ResolvedInputImage[];
  readonly workerReports?: readonly Record<string, unknown>[];
  readonly workerEscalations?: readonly ChiefWorkerEscalation[];
  readonly inFlightWorkers?: number;
  readonly readOnly?: boolean;
  readonly signal?: AbortSignal;
}

export interface NativeSessionTurnReply {
  readonly turnId: string;
  readonly attemptId: number;
  readonly waitingRunId?: string;
  readonly modelLabel: string;
  readonly content: string;
  readonly summary?: string;
  readonly tools: readonly TurnToolObservation[];
  readonly activity?: readonly ConversationActivity[];
  readonly planItems?: readonly ConversationPlanItem[];
  readonly transcriptPath?: string | null;
  readonly providerSessionId?: string | null;
}

export interface NativeSessionRunnerOptions {
  readonly dataDir: string;
  readonly invoke?: typeof invokeLocalCli;
  readonly timeoutMs?: number;
  readonly benchmarkRepos?: ReadonlySet<string>;
  readonly publish?: (event: V4SseEvent) => void;
  readonly journalStore?: SessionJournalStore;
  readonly turnMachine?: TurnStateMachine;
  readonly persistentPool?: PersistentCliPool;
}

function clipText(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`;
}

function safeFileSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80) || 'session';
}

function summarizeToolFailure(reply: LocalCliInvokeResult): string {
  if (reply.timedOut) return '请求超时';
  const rawErr = (reply.stderr || '').trim().replace(/\s+/g, ' ');
  if (rawErr) return rawErr.slice(0, 400);
  return reply.exitCode !== null && reply.exitCode !== 0
    ? `CLI 退出码 ${reply.exitCode}`
    : '没有完整的模型输出';
}

function extractReferences(value: unknown): Record<string, string>[] {
  const records = Array.isArray(value) ? value : [value];
  return records.slice(0, 16).flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const refs = Object.fromEntries(
      Object.entries(item)
        .filter(
          ([key, val]) =>
            [
              'id',
              'repoId',
              'threadId',
              'sessionId',
              'botId',
              'slot',
              'title',
              'modelLabel',
              'commitSha',
              'branch',
              'name',
              'status',
            ].includes(key) && typeof val === 'string',
        )
        .map(([key, val]) => [key, clipText(String(val), 180)]),
    );
    return Object.keys(refs).length > 0 ? [refs] : [];
  });
}

function nativeToolTarget(
  toolName: string,
  args?: Record<string, unknown>,
): string | undefined {
  if (!args) return undefined;
  const fromChief = chiefToolTarget(args);
  if (fromChief) return fromChief;
  for (const key of ['file_path', 'command', 'pattern', 'query']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim().slice(0, 180);
    }
  }
  if (toolName === 'plan_update') {
    if (Array.isArray(args.phases) && args.phases.length > 0) {
      const taskTotal = args.phases.reduce((sum, phase) => {
        const tasks =
          phase && typeof phase === 'object'
            ? (phase as {tasks?: unknown[]}).tasks
            : undefined;
        return sum + (Array.isArray(tasks) ? tasks.length : 0);
      }, 0);
      return `${args.phases.length} phases · ${taskTotal} tasks`;
    }
    if (Array.isArray(args.items)) {
      return `${args.items.length} plan items`;
    }
  }
  if (toolName === 'decision_ask' && typeof args.question === 'string') {
    return args.question.slice(0, 180);
  }
  return undefined;
}

export class NativeSessionRunner {
  private readonly store: ForgeStore;
  private readonly bots: BotWorkspaceStore;
  private readonly tools: ChiefTools;
  private readonly dataDir: string;
  private readonly invoke: typeof invokeLocalCli;
  private readonly timeoutMs: number;
  private readonly benchmarkRepos: ReadonlySet<string>;
  private readonly publish?: (event: V4SseEvent) => void;
  readonly journalStore: SessionJournalStore;
  readonly turnMachine: TurnStateMachine;
  readonly persistentPool: PersistentCliPool;

  constructor(
    store: ForgeStore,
    bots: BotWorkspaceStore,
    tools: ChiefTools,
    options: NativeSessionRunnerOptions,
  ) {
    this.store = store;
    this.bots = bots;
    this.tools = tools;
    this.dataDir = options.dataDir;
    this.invoke = options.invoke ?? invokeLocalCli;
    this.timeoutMs =
      options.timeoutMs ??
      (benchmarkModelLocked() ? benchmarkTimeoutMs('model') : 180_000);
    this.benchmarkRepos = options.benchmarkRepos ?? new Set();
    this.publish = options.publish;
    this.journalStore = options.journalStore ?? new SessionJournalStore(store);
    this.turnMachine =
      options.turnMachine ??
      new TurnStateMachine({
        store,
        journal: this.journalStore,
        publish: options.publish,
      });
    this.persistentPool = options.persistentPool ?? new PersistentCliPool();

    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS session_native_bindings (
        session_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        cli_id TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        session_file TEXT,
        provider_session_id TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (session_id, channel_id)
      )
    `);
  }

  get providerRoute() {
    return this.bots.get(COORDINATOR_BOT_ID).providerRoute;
  }

  runCli(input: LocalCliInvokeRequest): Promise<LocalCliInvokeResult> {
    return this.invoke(input);
  }

  static persistentKey(sessionId: string, channelId: string): string {
    return `${sessionId}::${channelId}`;
  }

  async steerActiveTurn(
    sessionId: string,
    channelId: string,
    text: string,
  ): Promise<boolean> {
    const key = NativeSessionRunner.persistentKey(sessionId, channelId);
    return await this.persistentPool.steer(key, text);
  }

  async interruptSession(sessionId: string, graceMs = 2_500): Promise<boolean> {
    return await this.persistentPool.interruptBySessionPrefix(
      sessionId,
      graceMs,
    );
  }

  async close(): Promise<void> {
    await this.persistentPool.closeAll();
  }

  getBinding(
    sessionId: string,
    channelId: string,
  ): {
    readonly cliId: string;
    readonly model: string;
    readonly sessionFile: string | null;
    readonly providerSessionId: string | null;
  } | null {
    const row = this.store.db
      .prepare(
        'SELECT cli_id, model, session_file, provider_session_id FROM session_native_bindings WHERE session_id=? AND channel_id=?',
      )
      .get(sessionId, channelId) as
      | {
          cli_id?: string;
          model?: string;
          session_file?: string | null;
          provider_session_id?: string | null;
        }
      | undefined;
    if (!row?.cli_id) return null;
    return {
      cliId: row.cli_id,
      model: row.model ?? '',
      sessionFile: row.session_file ?? null,
      providerSessionId: row.provider_session_id ?? null,
    };
  }

  private saveBinding(input: {
    readonly sessionId: string;
    readonly channelId: string;
    readonly cliId: string;
    readonly model: string;
    readonly sessionFile: string | null;
    readonly providerSessionId: string | null;
  }): void {
    this.store.db
      .prepare(
        `INSERT INTO session_native_bindings
         (session_id, channel_id, cli_id, model, session_file, provider_session_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, channel_id) DO UPDATE SET
           cli_id = excluded.cli_id,
           model = excluded.model,
           session_file = COALESCE(excluded.session_file, session_native_bindings.session_file),
           provider_session_id = COALESCE(excluded.provider_session_id, session_native_bindings.provider_session_id),
           updated_at = excluded.updated_at`,
      )
      .run(
        input.sessionId,
        input.channelId,
        input.cliId,
        input.model,
        input.sessionFile,
        input.providerSessionId,
        new Date().toISOString(),
      );
  }

  private authorizedRepos(session: MasterSession): string[] {
    const sessions = [
      ...this.store.v4.listWorkspaceSessions(),
      ...this.store.v4
        .listSessions('benchmark')
        .filter(s => this.benchmarkRepos.has(s.repoId)),
    ];
    const valid = new Set(sessions.map(s => s.repoId));
    const repos = this.store.listRepositories().filter(repo => {
      if (isDemoWorkspacePath(repo.localPath) || !valid.has(repo.id)) {
        return false;
      }
      if (!isBotInboxConversation(session.id) && session.repoId !== repo.id) {
        return false;
      }
      return (
        existsSync(repo.localPath) && statSync(repo.localPath).isDirectory()
      );
    });
    return repos.map(r => r.id);
  }

  private resolveWorkingDirectory(
    session: MasterSession,
    authorizedRepoIds: readonly string[],
  ): string {
    if (session.repoId) {
      const repo = this.store.getRepository(session.repoId);
      if (
        repo?.localPath &&
        isAbsolute(repo.localPath) &&
        existsSync(repo.localPath) &&
        statSync(repo.localPath).isDirectory()
      ) {
        return repo.localPath;
      }
    }
    for (const repoId of authorizedRepoIds) {
      const repo = this.store.getRepository(repoId);
      if (
        repo?.localPath &&
        isAbsolute(repo.localPath) &&
        existsSync(repo.localPath) &&
        statSync(repo.localPath).isDirectory()
      ) {
        return repo.localPath;
      }
    }
    return this.dataDir;
  }

  private listActiveProjectsSummary(repoIds: readonly string[]) {
    const repos = this.store
      .listRepositories()
      .filter(r => repoIds.includes(r.id));
    return repos.map(r => ({
      repoId: r.id,
      name: r.name,
      localPath: r.localPath,
      defaultBranch: r.defaultBranch,
    }));
  }

  private listRecentSpecWorkflows(repoIds: readonly string[]): readonly {
    readonly changeId: string;
    readonly status: string;
    readonly frozen: boolean;
  }[] {
    const repoPathKeys = new Set(
      this.store
        .listRepositories()
        .filter(r => repoIds.includes(r.id))
        .map(r => workspacePathKey(r.localPath)),
    );
    if (repoPathKeys.size === 0) return [];
    try {
      const rows = this.store.db
        .prepare(
          'SELECT change_id, workspace_path, status FROM v4_spec_workflows ORDER BY updated_at DESC LIMIT 12',
        )
        .all() as Array<{
        change_id: string;
        workspace_path: string;
        status: string;
      }>;
      return rows
        .filter(row => repoPathKeys.has(workspacePathKey(row.workspace_path)))
        .slice(0, 6)
        .map(row => ({
          changeId: row.change_id,
          status: row.status,
          frozen: row.status === 'frozen' || row.status === 'handed_off',
        }));
    } catch {
      return [];
    }
  }

  private hasSpecAlignmentEvidence(
    session: MasterSession,
    repoIds: readonly string[],
    observations: readonly TurnToolObservation[],
  ): boolean {
    for (const note of observations) {
      if (!note.ok) continue;
      if (
        note.tool === 'meeting_convene' ||
        note.tool === 'note_or_adr_write'
      ) {
        return true;
      }
      if (note.tool === 'thread_spawn') {
        const refs = note.references ?? [];
        if (
          refs.some(ref =>
            [
              'pm-analyst',
              'architect-lead',
              'agent-pm',
              'agent-architect',
            ].includes(ref.botId ?? ''),
          )
        ) {
          return true;
        }
      }
    }
    const relatedSessions = [
      ...new Set([
        session.id,
        ...this.store.v4
          .listSessions()
          .filter(s => s.sessionKind !== 'demo' && repoIds.includes(s.repoId))
          .map(s => s.id),
      ]),
    ];
    if (relatedSessions.length === 0) return false;
    const sessionJson = JSON.stringify(relatedSessions);
    const db = this.store.db;
    try {
      const plannerThread = db
        .prepare(
          "SELECT 1 FROM chief_threads WHERE bot_id IN ('pm-analyst','architect-lead','agent-pm','agent-architect') AND status IN ('ready','running','starting','done') AND (session_id IN (SELECT value FROM json_each(?)) OR source_session_id IN (SELECT value FROM json_each(?))) LIMIT 1",
        )
        .get(sessionJson, sessionJson);
      if (plannerThread) return true;
    } catch {
      // Ignore if table absent.
    }
    try {
      const specNote = db
        .prepare(
          "SELECT 1 FROM v4_notes WHERE kind IN ('ai_spec','adr') AND session_id IN (SELECT value FROM json_each(?)) LIMIT 1",
        )
        .get(sessionJson);
      if (specNote) return true;
    } catch {
      // Ignore if table absent.
    }
    try {
      const specMeeting = db
        .prepare(
          "SELECT 1 FROM v4_meetings WHERE kind IN ('req_clarification','architecture_review') AND session_id IN (SELECT value FROM json_each(?)) LIMIT 1",
        )
        .get(sessionJson);
      if (specMeeting) return true;
    } catch {
      // Ignore if table absent.
    }
    return false;
  }

  private buildSystemPrompt(input: {
    readonly session: MasterSession;
    readonly post: CollabPostRecord;
    readonly language: 'en' | 'zh-CN';
    readonly repoIds: readonly string[];
    readonly cwd: string;
  }): string {
    const docs = DOCUMENT_ORDER.map(name => {
      const content = this.bots.readDocument(COORDINATOR_BOT_ID, name).trim();
      return content ? `## ${name}\n${clipText(content, 2400)}` : '';
    })
      .filter(Boolean)
      .join('\n\n');

    const keywords = extractIntentKeywords(input.post.content).slice(0, 6);
    const memoryRows = (() => {
      try {
        return this.store.db
          .prepare(
            'SELECT title, summary FROM v4_workspace_memories WHERE session_id=? OR session_id IS NULL ORDER BY pinned DESC, updated_at DESC LIMIT 8',
          )
          .all(input.session.id) as Array<{title?: string; summary?: string}>;
      } catch {
        return [];
      }
    })();
    const memories = memoryRows
      .filter(
        row =>
          keywords.length === 0 ||
          keywords.some(k =>
            `${row.title ?? ''} ${row.summary ?? ''}`.toLowerCase().includes(k),
          ),
      )
      .slice(0, 5)
      .map(row => `- ${row.title}: ${clipText(String(row.summary ?? ''), 240)}`)
      .join('\n');

    const enabledBots = this.bots
      .list()
      .filter(b => b.status === 'enabled')
      .map(
        b =>
          `${b.id} (${b.name}, ${b.primaryCli}${b.model ? ` · ${b.model}` : ''})`,
      )
      .join('; ');
    const projects = this.listActiveProjectsSummary(input.repoIds);
    const openThreads = listChiefThreads(this.store)
      .filter(
        t =>
          (t.repoId
            ? input.repoIds.includes(t.repoId)
            : t.sessionId === input.session.id) &&
          ['starting', 'running', 'ready', 'blocked', 'failed'].includes(
            t.status,
          ),
      )
      .slice(0, 10)
      .map(
        t =>
          `- ${t.id} [${t.status}] bot=${t.botId} title="${t.title}"${t.lastSummary ? ` — ${clipText(t.lastSummary, 140)}` : ''}`,
      )
      .join('\n');
    const openDecisions = listOpenFormalDecisions(this.store.db, [
      input.session.id,
    ])
      .slice(0, 6)
      .map(d => `- ${d.id}: ${clipText(d.question, 160)}`)
      .join('\n');
    const pendingApprovals = (() => {
      try {
        const rows = this.store.db
          .prepare(
            "SELECT summary, risk_tier FROM v4_command_approvals WHERE status='pending' ORDER BY created_at DESC LIMIT 8",
          )
          .all() as Array<{summary?: string; risk_tier?: string}>;
        return rows
          .map(
            r =>
              `- [${r.risk_tier ?? 'normal'}] ${clipText(String(r.summary ?? ''), 160)}`,
          )
          .join('\n');
      } catch {
        return '';
      }
    })();
    const cliModelsSummary = summarizeAvailableCliModels()
      .map(
        entry =>
          `${entry.cliId}${entry.models.length > 0 ? `: ${entry.models.slice(0, 4).join(', ')}` : ''}`,
      )
      .join(' | ');

    const preferredPlanner = preferredPlanningBot(
      this.bots
        .list()
        .filter(b => b.status === 'enabled')
        .map(b => b.id),
    );
    const langInstruction =
      input.language === 'en'
        ? 'Respond in concise, natural English Markdown.'
        : '默认使用简洁、自然的中文 Markdown 回复。';

    return [
      'You are the Harnessless Project Coordinator running inside a persistent native CLI coding session.',
      langInstruction,
      'Execution rules:',
      '- You have BOTH native coding tools (Read, Edit, Write, Bash) in the active workspace AND Harnessless host orchestration tools (plan_update, thread_spawn, thread_steer, thread_list_status, thread_inspect_trace, thread_inspect_diff, thread_audit_turn, thread_verify_claim, decision_ask, repo_inspect, etc.).',
      '- Use native tools directly when reading, searching, editing, or running verification commands in the workspace.',
      '- For multi-step engineering tasks, call plan_update in Step 1 with the COMPLETE multi-phase plan upfront (using `phases` containing every phase and all of its concrete sub-tasks), then update each task status in-place (`pending` -> `in_progress` -> `completed` / `blocked` / `failed`) as work progresses. Never drip-feed tasks one by one as child threads are dispatched.',
      '- When delegating parallel or specialist work, use thread_spawn / thread_steer. Child threads run asynchronously in the background: NEVER run `sleep`, polling loops, or wait commands in Bash after spawning child threads. End your current turn immediately with a concise dispatch note; the host automatically enters waiting_children and wakes you with the full child report once all child threads finish. Inspect worker results with thread_inspect_diff / thread_inspect_trace / thread_audit_turn when needed.',
      preferredPlanner
        ? `- For greenfield 0-to-1 requirements without an existing spec, align requirements first (e.g. dispatch ${preferredPlanner} or draft a spec) before dispatching core-builder.`
        : '',
      '- Reply directly in natural prose/Markdown. Never wrap your final answer in JSON protocol envelopes.',
      `Active workspace directory: ${input.cwd}`,
      projects.length > 0
        ? `Authorized projects:\n${projects.map(p => `- ${p.repoId}: ${p.name} (${p.localPath}, branch ${p.defaultBranch})`).join('\n')}`
        : '',
      enabledBots ? `Available specialist bots: ${enabledBots}` : '',
      cliModelsSummary
        ? `Available CLI models: ${clipText(cliModelsSummary, 600)}`
        : '',
      openThreads ? `Active/recent child threads:\n${openThreads}` : '',
      openDecisions ? `Open formal decisions:\n${openDecisions}` : '',
      pendingApprovals ? `Pending approvals:\n${pendingApprovals}` : '',
      memories ? `Relevant pinned memories:\n${memories}` : '',
      docs ? `Persona & workspace instructions:\n${docs}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private buildTurnPrompt(
    turn: NativeSessionTurnInput,
    continuingNativeSession: boolean,
    currentPlan?: readonly ConversationPlanItem[],
  ): string {
    const sections: string[] = [];
    if (currentPlan?.length) {
      sections.push(
        'Current active plan:\n' +
          currentPlan
            .map((item, idx) => `${idx + 1}. [${item.status}] ${item.content}`)
            .join('\n'),
      );
    }
    if (!continuingNativeSession) {
      const historyRows = this.store.db
        .prepare(
          "SELECT author_kind AS role, content FROM v4_visible_channel_posts WHERE session_id=? AND channel_id=? AND (parent_post_id IS ? OR id=?) AND model_label<>'Local Workspace Records' AND rowid<(SELECT rowid FROM v4_collab_posts WHERE id=?) ORDER BY rowid DESC LIMIT 6",
        )
        .all(
          turn.session.id,
          turn.post.channelId,
          turn.post.parentPostId,
          turn.post.parentPostId,
          turn.post.id,
        )
        .reverse() as Array<{role?: string; content?: string}>;
      if (historyRows.length > 0) {
        sections.push(
          'Recent conversation history:\n' +
            historyRows
              .map(
                r => `[${r.role}]: ${clipText(String(r.content ?? ''), 480)}`,
              )
              .join('\n'),
        );
      }
    }

    if (turn.post.attachments.length > 0) {
      const attSummary = turn.post.attachments
        .slice(0, 8)
        .map(a =>
          a.kind === 'image'
            ? `- Image: ${a.fileName ?? a.title}`
            : `- ${a.kind}: ${a.title}${a.markdownContent ? `\n  ${clipText(a.markdownContent, 500)}` : ''}`,
        )
        .join('\n');
      sections.push(`Message attachments:\n${attSummary}`);
    }

    sections.push(`Current user request:\n${turn.post.content}`);

    if (turn.workerEscalations?.length) {
      sections.push(
        `Worker escalations requiring attention (in-flight workers: ${turn.inFlightWorkers ?? 0}):\n` +
          JSON.stringify(turn.workerEscalations, null, 2) +
          '\nInspect approval requests with worker_approval_review and answer with worker_approval_answer when authorized; for transient worker failures retry at most twice via thread_steer(action="continue").',
      );
    }

    if (turn.workerReports?.length) {
      sections.push(
        'Completed child worker reports:\n' +
          JSON.stringify(turn.workerReports, null, 2) +
          '\nReview the reports carefully. If any worker result is partial, unverified, or mismatched, drill down with thread_inspect_diff / thread_inspect_trace / thread_audit_turn and follow up via thread_steer or thread_reassign before summarizing final verified outcomes to the user.',
      );
    }

    return sections.join('\n\n');
  }

  private queryActiveBatch(
    postId: string,
  ): {readonly runId: string; readonly workers: number} | null {
    const row = this.store.db
      .prepare(
        `SELECT b.run_id, COUNT(d.id) AS workers
         FROM orch_chief_batches b
         JOIN orch_dispatches d ON d.run_id = b.run_id
         WHERE b.post_id = ?
           AND b.phase IN ('collecting', 'waiting')
           AND d.status IN ('pending', 'dispatched')
         GROUP BY b.run_id
         HAVING COUNT(d.id) > 0`,
      )
      .get(postId) as {run_id?: unknown; workers?: unknown} | undefined;
    if (!row?.run_id) return null;
    const workers = Number(row.workers ?? 0);
    return workers > 0 ? {runId: String(row.run_id), workers} : null;
  }

  async respond(turn: NativeSessionTurnInput): Promise<NativeSessionTurnReply> {
    const {post, session, language} = turn;
    if (post.authorKind !== 'human' || post.sessionId !== session.id) {
      throw new Error('源消息与会话不匹配。');
    }
    const manifest = this.bots.get(COORDINATOR_BOT_ID);
    if (manifest.status !== 'enabled') {
      throw new Error('Harnessless Bot已暂停。');
    }

    const locked = benchmarkModelLocked();
    const binding = locked ? undefined : turn.binding;
    const selectedCli = binding?.kind === 'cli' ? binding : undefined;
    const cliId = locked ? 'pi' : (selectedCli?.cliId ?? manifest.primaryCli);
    const model = locked
      ? BENCHMARK_PI_MODEL
      : (selectedCli ? selectedCli.model : manifest.model.trim()) || '';

    const turnId = turn.turnId ?? post.id;
    let managedLocally = false;
    let attemptId = turn.attemptId ?? 0;
    let signal = turn.signal;

    if (!attemptId) {
      const startedTurn = this.turnMachine.startTurn({
        sessionId: session.id,
        channelId: post.channelId,
        sourcePostId: post.id,
        turnId,
        modelLabel: [cliId, model].filter(Boolean).join(' · ') || null,
        provider: binding?.kind === 'provider' ? 'provider' : cliId,
      });
      attemptId = startedTurn.turn.attemptId;
      signal = signal ?? startedTurn.controller.signal;
      managedLocally = true;
    }

    const isCurrent = () =>
      this.turnMachine.isCurrentAttempt(turnId, attemptId);

    const emitEntry = (entry: SessionJournalEntry) => {
      if (!isCurrent()) return;
      this.publish?.({
        type: 'session.journal.entry',
        sessionId: session.id,
        entry,
      });
    };

    let planItems: readonly ConversationPlanItem[] | undefined =
      this.journalStore.getLatestPlan(session.id, post.channelId, {
        onlyIncomplete: true,
        excludeTurnId: turnId,
      });

    // Append returning child results strictly at the tail of the journal timeline.
    if (turn.workerReports?.length) {
      for (let i = 0; i < turn.workerReports.length; i += 1) {
        const report = turn.workerReports[i]!;
        const reportId =
          typeof report.dispatchId === 'string'
            ? report.dispatchId
            : typeof report.threadId === 'string'
              ? report.threadId
              : `${turnId}-report-${attemptId}-${i}`;
        const entry = this.journalStore.upsertStreamItem({
          sessionId: session.id,
          channelId: post.channelId,
          turnId,
          attemptId,
          kind: 'child_result',
          itemKey: buildJournalItemKey('child_result', reportId, attemptId),
          status: 'completed',
          payload: {
            kind: 'worker_report',
            report,
          },
        });
        emitEntry(entry);
      }
    }
    if (turn.workerEscalations?.length) {
      for (const esc of turn.workerEscalations) {
        const entry = this.journalStore.upsertStreamItem({
          sessionId: session.id,
          channelId: post.channelId,
          turnId,
          attemptId,
          kind: 'child_result',
          itemKey: buildJournalItemKey(
            'child_result',
            'esc',
            esc.messageId,
            attemptId,
          ),
          status: 'completed',
          payload: {
            kind: 'worker_escalation',
            escalation: esc,
          },
        });
        emitEntry(entry);
      }
    }

    const startedAt = Date.now();
    // Per-attempt local audit buffers: never reprint prior attempt tool cards.
    const notes: TurnToolObservation[] = [];
    const activity: ConversationActivity[] = [];

    let liveStatus: Omit<ChiefTurnLiveState, 'elapsedMs' | 'heartbeatAt'> = {
      sessionId: session.id,
      postId: post.id,
      channelId: post.channelId,
      phase: 'planning',
      planItems,
      step: 1,
      maxSteps: 1,
      activeTool: null,
      toolSummary: null,
      activeWorkers: 0,
      completedTools: 0,
      message:
        language === 'en' ? 'Starting native session' : '正在启动原生会话',
    };

    const recordActivity = (entry: ConversationActivity) => {
      const idx = activity.findIndex(block => block.id === entry.id);
      if (idx < 0) activity.push(entry);
      else activity[idx] = entry;
    };

    const emitStatus = (patch?: Partial<typeof liveStatus>) => {
      if (!isCurrent()) return;
      if (patch) liveStatus = {...liveStatus, ...patch};
      const nowMs = Date.now();
      this.publish?.({
        type: 'v4.chief.status',
        sessionId: session.id,
        status: {
          ...liveStatus,
          activity: activity.slice(),
          elapsedMs: Math.max(0, nowMs - startedAt),
          heartbeatAt: new Date(nowMs).toISOString(),
        },
      });
    };

    let thinkingSegmentIndex = 0;
    let activeThinkingSegment = '';
    const sealedThinkingSegments: string[] = [];
    let lastThinkingFlushMs = 0;
    const upsertThinking = (
      text: string,
      status: 'streaming' | 'completed',
      force = false,
    ) => {
      if (!isCurrent() || !text.trim()) return;
      const nowMs = Date.now();
      if (!force && status === 'streaming' && nowMs - lastThinkingFlushMs < 200)
        return;
      lastThinkingFlushMs = nowMs;
      const itemKey =
        thinkingSegmentIndex === 0
          ? buildJournalItemKey('thinking', turnId, attemptId)
          : buildJournalItemKey(
              'thinking',
              turnId,
              attemptId,
              thinkingSegmentIndex,
            );
      const entry = this.journalStore.upsertStreamItem({
        sessionId: session.id,
        channelId: post.channelId,
        turnId,
        attemptId,
        kind: 'thinking',
        itemKey,
        status,
        payload: {text},
      });
      emitEntry(entry);
    };

    let assistantSegmentIndex = 0;
    let activeAssistantSegment = '';
    let lastTextFlushMs = 0;
    const upsertAssistantText = (
      text: string,
      status: 'streaming' | 'completed',
      extra?: {readonly modelLabel?: string},
      force = false,
    ) => {
      if (!isCurrent() || !text.trim()) return;
      const nowMs = Date.now();
      if (!force && status === 'streaming' && nowMs - lastTextFlushMs < 200)
        return;
      lastTextFlushMs = nowMs;
      const itemKey =
        assistantSegmentIndex === 0
          ? buildJournalItemKey('assistant_text', turnId, attemptId)
          : buildJournalItemKey(
              'assistant_text',
              turnId,
              attemptId,
              assistantSegmentIndex,
            );
      const entry = this.journalStore.upsertStreamItem({
        sessionId: session.id,
        channelId: post.channelId,
        turnId,
        attemptId,
        kind: 'assistant_text',
        itemKey,
        status,
        payload: {
          text,
          ...(extra?.modelLabel ? {modelLabel: extra.modelLabel} : {}),
        },
      });
      emitEntry(entry);
    };

    const sealActiveStreamingSegments = () => {
      if (activeThinkingSegment.trim()) {
        const trimmed = activeThinkingSegment.trim();
        upsertThinking(trimmed, 'completed', true);
        sealedThinkingSegments.push(trimmed);
        activeThinkingSegment = '';
        lastThinkingFlushMs = 0;
        thinkingSegmentIndex += 1;
      }
      if (activeAssistantSegment.trim()) {
        upsertAssistantText(
          activeAssistantSegment.trim(),
          'completed',
          undefined,
          true,
        );
        activeAssistantSegment = '';
        lastTextFlushMs = 0;
        assistantSegmentIndex += 1;
      }
    };

    const emitTool = (
      ev: Omit<ChiefToolLiveEvent, 'sessionId' | 'postId' | 'timestamp'>,
    ) => {
      if (!isCurrent()) return;
      if (ev.status === 'started') {
        sealActiveStreamingSegments();
      }
      recordActivity({
        kind: 'tool',
        id: ev.callId,
        tool: ev.tool,
        status: ev.status,
        target: ev.target,
        detail: ev.output,
      });
      const journalStatus =
        ev.status === 'started'
          ? 'running'
          : ev.status === 'completed'
            ? 'completed'
            : 'failed';
      const entry = this.journalStore.upsertStreamItem({
        sessionId: session.id,
        channelId: post.channelId,
        turnId,
        attemptId,
        kind: 'tool_call',
        itemKey: buildJournalItemKey('tool_call', ev.callId),
        status: journalStatus,
        payload: {
          callId: ev.callId,
          tool: ev.tool,
          target: ev.target ?? null,
          summary: ev.summary ?? ev.tool,
          output: ev.output ?? null,
          durationMs: ev.durationMs ?? null,
          ok: ev.ok ?? ev.status === 'completed',
        },
      });
      emitEntry(entry);
      if (ev.status === 'started') {
        this.turnMachine.recordToolStart(turnId, attemptId, ev.tool);
      } else {
        this.turnMachine.recordToolEnd(turnId, attemptId, ev.ok !== false);
      }
      this.publish?.({
        type: 'v4.chief.tool',
        sessionId: session.id,
        event: {
          sessionId: session.id,
          postId: post.id,
          timestamp: new Date().toISOString(),
          ...ev,
        },
      });
    };

    emitStatus();
    const heartbeatTimer = setInterval(() => emitStatus(), 5_000);
    heartbeatTimer.unref();

    const activeCallStarts = new Map<
      string,
      {startedAt: number; toolName: string; target?: string}
    >();
    const hostHandledCallIds = new Set<string>();
    const hostTools = buildHostToolDefinitions(this.tools, {
      readOnly: turn.readOnly,
    });
    const hostToolNames = new Set(hostTools.map(t => t.name));

    const handleLiveToolEvent = (ev: CliLiveToolEvent) => {
      if (hostToolNames.has(ev.toolName) || hostHandledCallIds.has(ev.callId)) {
        return;
      }
      if (ev.phase === 'start') {
        const target = nativeToolTarget(ev.toolName, ev.args);
        activeCallStarts.set(ev.callId, {
          startedAt: Date.now(),
          toolName: ev.toolName,
          target,
        });
        const label = target ? `${ev.toolName} · ${target}` : ev.toolName;
        emitTool({
          callId: ev.callId,
          tool: ev.toolName,
          status: 'started',
          target,
          summary: label,
        });
        emitStatus({
          phase: 'tool_running',
          activeTool: ev.toolName,
          toolSummary: label,
          message:
            language === 'en' ? `Running ${label}…` : `正在执行 ${label}…`,
        });
      } else {
        const started = activeCallStarts.get(ev.callId);
        activeCallStarts.delete(ev.callId);
        const toolName = started?.toolName ?? ev.toolName;
        const target = started?.target;
        const ok = ev.ok !== false;
        const durationMs = started ? Date.now() - started.startedAt : undefined;
        const output = ev.summary?.slice(0, 1200) || undefined;
        notes.push({
          tool: toolName,
          callId: ev.callId,
          ok,
          target,
          displayOutput: output,
          result: output ?? (ok ? 'completed' : 'tool error'),
        });
        emitTool({
          callId: ev.callId,
          tool: toolName,
          status: ok ? 'completed' : 'failed',
          target,
          output,
          summary: target ? `${toolName} · ${target}` : toolName,
          durationMs,
          ok,
        });
        emitStatus({
          phase: 'thinking',
          activeTool: null,
          toolSummary: null,
          completedTools: notes.filter(n => n.ok).length,
          message:
            language === 'en' ? 'Processing tool result' : '正在整理工具结果',
        });
      }
    };

    try {
      signal?.throwIfAborted();
      const repoIds = this.authorizedRepos(session);
      const cwd = this.resolveWorkingDirectory(session, repoIds);
      const toolContextBase: ChiefToolContext = {
        sourceSessionId: session.id,
        sourcePostId: post.id,
        channelId: post.channelId,
        language,
        readOnly: turn.readOnly ?? false,
        authorizedRepoIds: repoIds,
        signal,
      };

      const executeHostTool = async (
        toolName: string,
        args: Record<string, unknown>,
        callId?: string,
      ): Promise<unknown> => {
        signal?.throwIfAborted();
        const effectiveCallId =
          callId ||
          `host-${toolName}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        hostHandledCallIds.add(effectiveCallId);
        const target = nativeToolTarget(toolName, args);
        const label = target ? `${toolName} · ${target}` : toolName;
        const toolStartedAt = Date.now();
        emitTool({
          callId: effectiveCallId,
          tool: toolName,
          status: 'started',
          target,
          summary: label,
        });
        emitStatus({
          phase: 'tool_running',
          activeTool: toolName,
          toolSummary: label,
          message:
            language === 'en' ? `Running ${label}…` : `正在执行 ${label}…`,
        });

        try {
          let result: unknown;
          if (toolName === 'plan_update') {
            const normalized = normalizePlanUpdatePayload(args);
            if (!normalized) {
              throw new Error(
                'plan_update requires a non-empty phases array (title + tasks[]) or items array with content/title and valid status (pending|in_progress|completed|blocked|failed).',
              );
            }
            planItems = normalized.items;
            let projectedPlan = null;
            if (isCurrent()) {
              const planEntry = this.journalStore.upsertStreamItem({
                sessionId: session.id,
                channelId: post.channelId,
                turnId,
                attemptId,
                kind: 'plan_snapshot',
                itemKey: buildJournalItemKey(
                  'plan_snapshot',
                  turnId,
                  attemptId,
                ),
                status: 'completed',
                payload: {
                  phases: normalized.phases,
                  items: normalized.items,
                },
              });
              emitEntry(planEntry);
              if (this.publish) {
                projectedPlan = publishSessionPlanUpdate(
                  this.store,
                  this.publish,
                  session.id,
                  {
                    channelId: post.channelId,
                    journalStore: this.journalStore,
                  },
                );
              }
            }
            emitStatus({planItems: normalized.items});
            result = {
              ok: true,
              phases: normalized.phases.length,
              count: normalized.items.length,
              completedCount: projectedPlan?.completedCount ?? 0,
              totalCount: projectedPlan?.totalCount ?? normalized.items.length,
              items: normalized.items,
            };
          } else if (toolName === 'decision_ask') {
            const question =
              typeof args.question === 'string' ? args.question.trim() : '';
            if (!question) {
              throw new Error('decision_ask requires a non-empty question.');
            }
            const options = Array.isArray(args.options) ? args.options : [];
            const summary =
              typeof args.summary === 'string' ? args.summary : undefined;
            if (isCurrent()) {
              const decEntry = this.journalStore.upsertStreamItem({
                sessionId: session.id,
                channelId: post.channelId,
                turnId,
                attemptId,
                kind: 'decision_prompt',
                itemKey: buildJournalItemKey(
                  'decision_prompt',
                  effectiveCallId,
                ),
                status: 'pending',
                payload: {question, summary, options},
              });
              emitEntry(decEntry);
            }
            result = {
              ok: true,
              recorded: true,
              question,
              summary,
              options,
            };
          } else if (toolName === 'repo_inspect') {
            const repoId =
              typeof args.repoId === 'string' ? args.repoId.trim() : '';
            result = repoId
              ? await this.tools.execute(
                  'workspace_probe_repo',
                  {
                    repoId,
                    focusQuery:
                      typeof args.focusQuery === 'string'
                        ? args.focusQuery
                        : '',
                  },
                  {...toolContextBase, callId: effectiveCallId},
                )
              : await this.tools.execute(
                  'workspace_list_projects',
                  {},
                  {...toolContextBase, callId: effectiveCallId},
                );
          } else {
            if (
              toolName === 'thread_spawn' ||
              toolName === 'thread_fanout_subagents'
            ) {
              const stageGateError = checkRequirementStageGate({
                instruction: post.content,
                tool: toolName,
                args,
                enabledBotIds: this.bots
                  .list()
                  .filter(b => b.status === 'enabled')
                  .map(b => b.id),
                hasFrozenSpec: this.listRecentSpecWorkflows(repoIds).some(
                  wf => wf.frozen,
                ),
                hasSpecAlignmentEvidence: this.hasSpecAlignmentEvidence(
                  session,
                  repoIds,
                  notes,
                ),
                language,
              });
              if (stageGateError) {
                throw new Error(stageGateError);
              }
            }
            result = await this.tools.execute(toolName, args, {
              ...toolContextBase,
              callId: effectiveCallId,
            });
          }

          const displayOutput = chiefToolOutput(result);
          const resultStr =
            typeof result === 'string'
              ? result
              : JSON.stringify(result ?? null);
          notes.push({
            tool: toolName,
            callId: effectiveCallId,
            ok: true,
            target,
            displayOutput,
            references: extractReferences(result),
            result: clipText(resultStr, 8000),
          });
          emitTool({
            callId: effectiveCallId,
            tool: toolName,
            status: 'completed',
            target,
            output: displayOutput,
            summary: label,
            durationMs: Date.now() - toolStartedAt,
            ok: true,
          });
          emitStatus({
            phase: 'thinking',
            activeTool: null,
            toolSummary: null,
            completedTools: notes.filter(n => n.ok).length,
          });
          return result;
        } catch (error) {
          const errMessage =
            error instanceof Error ? error.message : String(error);
          notes.push({
            tool: toolName,
            callId: effectiveCallId,
            ok: false,
            target,
            result: clipText(errMessage, 1200),
          });
          emitTool({
            callId: effectiveCallId,
            tool: toolName,
            status: 'failed',
            target,
            output: clipText(errMessage, 800),
            summary: label,
            durationMs: Date.now() - toolStartedAt,
            ok: false,
          });
          emitStatus({
            phase: 'thinking',
            activeTool: null,
            toolSummary: null,
          });
          throw error;
        }
      };

      const systemPrompt = this.buildSystemPrompt({
        session,
        post,
        language,
        repoIds,
        cwd,
      });

      let finalText = '';
      let finalThinking = '';
      let modelLabel = '';
      let transcriptPath: string | null = null;
      let providerSessionId: string | null = null;

      if (binding?.kind === 'provider') {
        const userPrompt = this.buildTurnPrompt(turn, false, planItems);
        emitStatus({
          phase: 'thinking',
          message: language === 'en' ? 'Waiting for model' : '等待模型响应',
        });
        const providerReply = await binding.invokeWithTools({
          systemPrompt,
          userPrompt,
          tools: hostTools,
          executeTool: (name, args, callId) =>
            executeHostTool(name, args, callId),
          signal,
          onRetry: retry => {
            emitStatus({
              phase: 'retrying',
              retry,
              message:
                language === 'en'
                  ? `Transient error, retrying (${retry.attempt}/${retry.maxRetries})…`
                  : `网络波动，正在自动重试 (${retry.attempt}/${retry.maxRetries})…`,
            });
          },
          onThinkingText: thinking => {
            activeThinkingSegment = thinking;
            finalThinking = thinking;
            upsertThinking(thinking, 'streaming');
            emitStatus({phase: 'thinking', summary: thinking});
          },
          onResponseText: text => {
            activeAssistantSegment = text;
            finalText = text;
            upsertAssistantText(text, 'streaming');
            emitStatus({responseText: text});
          },
          onToolEvent: handleLiveToolEvent,
        });
        finalText = providerReply.text;
        finalThinking = providerReply.thinking ?? finalThinking;
        modelLabel = providerReply.modelLabel;
      } else {
        const isDefaultInvoker =
          this.invoke === invokeLocalCli &&
          this.runCli === NativeSessionRunner.prototype.runCli;
        if (
          isDefaultInvoker &&
          (process.env.HARNESSLESS_OFFLINE_DETERMINISTIC === '1' ||
            (process.env.NODE_TEST_CONTEXT && !benchmarkModelLocked()))
        ) {
          throw new SessionTransportUnavailable('模型传输当前处于离线模式。');
        }

        const existingBinding = this.getBinding(session.id, post.channelId);
        const sameCliBinding =
          existingBinding?.cliId === cliId ? existingBinding : null;
        const sessionFile =
          cliId === 'pi' && !locked
            ? (sameCliBinding?.sessionFile ??
              join(
                this.dataDir,
                'native-sessions',
                `main-${safeFileSegment(session.id)}.jsonl`,
              ))
            : undefined;
        const resumeSessionId =
          (cliId === 'codex' || cliId === 'claude') &&
          sameCliBinding?.providerSessionId
            ? sameCliBinding.providerSessionId
            : undefined;
        const continuingNativeSession = Boolean(
          (sessionFile && existsSync(sessionFile)) || resumeSessionId,
        );
        const userPrompt = this.buildTurnPrompt(
          turn,
          continuingNativeSession,
          planItems,
        );

        let streamedThinking = '';
        let streamedText = '';

        const handleProgress = (kind: 'summary' | 'text', delta: string) => {
          if (kind === 'summary') {
            activeThinkingSegment += delta;
            streamedThinking = [
              ...sealedThinkingSegments,
              activeThinkingSegment.trim(),
            ]
              .filter(Boolean)
              .join('\n\n');
            upsertThinking(activeThinkingSegment, 'streaming');
            emitStatus({phase: 'thinking', summary: streamedThinking});
          } else {
            activeAssistantSegment += delta;
            streamedText = activeAssistantSegment;
            upsertAssistantText(activeAssistantSegment, 'streaming');
            emitStatus({responseText: activeAssistantSegment});
          }
        };

        const handlePlanUpdate = (items: readonly ConversationPlanItem[]) => {
          const normalized = normalizePlanUpdatePayload({items});
          const nextItems = normalized?.items ?? items;
          planItems = nextItems;
          if (isCurrent()) {
            const planEntry = this.journalStore.upsertStreamItem({
              sessionId: session.id,
              channelId: post.channelId,
              turnId,
              attemptId,
              kind: 'plan_snapshot',
              itemKey: buildJournalItemKey('plan_snapshot', turnId, attemptId),
              status: 'completed',
              payload: normalized
                ? {phases: normalized.phases, items: normalized.items}
                : {items: nextItems},
            });
            emitEntry(planEntry);
            if (this.publish) {
              publishSessionPlanUpdate(this.store, this.publish, session.id, {
                channelId: post.channelId,
                journalStore: this.journalStore,
              });
            }
          }
          emitStatus({planItems: nextItems});
        };

        const handleNativePrompt = (
          prompt: import('../../shared/native-provider-prompt.ts').NativeProviderPrompt,
        ) => {
          if (!isCurrent()) return;
          const promptEntry = this.journalStore.upsertStreamItem({
            sessionId: session.id,
            channelId: post.channelId,
            turnId,
            attemptId,
            kind: 'native_prompt',
            itemKey: buildJournalItemKey('native_prompt', prompt.id),
            status: prompt.status === 'pending' ? 'running' : 'completed',
            payload: {prompt},
          });
          emitEntry(promptEntry);
        };

        const poolKey = NativeSessionRunner.persistentKey(
          session.id,
          post.channelId,
        );
        const usePersistentCli =
          isDefaultInvoker &&
          isPersistentCliId(cliId) &&
          !locked &&
          !this.persistentPool.isProtocolUnsupported(cliId) &&
          process.env['HARNESSLESS_DISABLE_PERSISTENT_CLI'] !== '1';

        let reply: LocalCliInvokeResult | null = null;

        if (usePersistentCli) {
          emitStatus({
            phase: 'thinking',
            message:
              language === 'en'
                ? `Running persistent native ${cliId} session`
                : `正在运行常驻原生 ${cliId} 会话`,
          });
          try {
            const acquired = await this.persistentPool.acquire({
              spec: {
                key: poolKey,
                cliId,
                cwd,
                model: model || undefined,
                thinkingLevel: turn.thinkingLevel,
                systemPrompt,
                readOnly: turn.readOnly,
                sessionFile,
                resumeSessionId,
                persistSession: true,
              },
              dataDir: this.dataDir,
              sessionId: session.id,
              hostTools,
              onToolCall: (name, args, callId) =>
                executeHostTool(name, args, callId),
            });
            try {
              reply = await withChiefModelSource(
                {
                  sessionId: session.id,
                  postId: post.id,
                  step: 1,
                  phase: 'decision',
                },
                () =>
                  acquired.handle.runTurn({
                    prompt: userPrompt,
                    model: model || undefined,
                    thinkingLevel: turn.thinkingLevel,
                    inputImages: turn.inputImages,
                    idleTimeoutMs: this.timeoutMs,
                    signal,
                    onProgress: handleProgress,
                    onToolEvent: handleLiveToolEvent,
                    onPlan: handlePlanUpdate,
                    onNativePrompt: handleNativePrompt,
                  }),
                receipt => this.journalStore.attestModelReceipt(receipt),
              );
            } finally {
              if (!acquired.handle.isAlive) {
                await this.persistentPool.invalidate(poolKey);
              }
            }
          } catch (error) {
            await this.persistentPool.invalidate(poolKey);
            if (error instanceof PersistentCliUnsupportedError) {
              this.persistentPool.markProtocolUnsupported(cliId);
              reply = null;
            } else {
              throw error;
            }
          }
        }

        if (!reply) {
          const bridge = await startHostToolBridgeServer({
            dataDir: this.dataDir,
            sessionId: session.id,
            cliId,
            tools: hostTools,
            onToolCall: (name, args, callId) =>
              executeHostTool(name, args, callId),
          });

          try {
            emitStatus({
              phase: 'thinking',
              message:
                language === 'en'
                  ? `Running native ${cliId} session`
                  : `正在运行原生 ${cliId} 会话`,
            });

            const invokeRequest: LocalCliInvokeRequest = {
              cliId,
              model: model || undefined,
              systemPrompt,
              userPrompt,
              cwd,
              enableTools: true,
              readOnly: turn.readOnly,
              sessionFile,
              resumeSessionId,
              persistSession: true,
              hostBridge: bridge.config,
              extraEnv: bridge.env,
              inputImages: turn.inputImages,
              thinkingLevel: turn.thinkingLevel,
              idleTimeoutMs: this.timeoutMs,
              signal,
              onProgress: handleProgress,
              onToolEvent: handleLiveToolEvent,
              onPlan: handlePlanUpdate,
              onNativePrompt: handleNativePrompt,
              onRetry: retry => {
                emitStatus({
                  phase: 'retrying',
                  retry,
                  message:
                    language === 'en'
                      ? `Transient error, retrying (${retry.attempt}/${retry.maxRetries})…`
                      : `网络波动，正在自动重试 (${retry.attempt}/${retry.maxRetries})…`,
                });
              },
              ...(locked ? {requirePinnedPi: true as const} : {}),
            };

            reply = await withChiefModelSource(
              {
                sessionId: session.id,
                postId: post.id,
                step: 1,
                phase: 'decision',
              },
              () => this.runCli(invokeRequest),
              receipt => this.journalStore.attestModelReceipt(receipt),
            );
          } finally {
            await bridge.close();
          }
        }

        if (!isCurrent()) {
          throw new SessionTurnSuperseded();
        }
        if (reply.aborted) {
          const abortReason = extractTurnAbortReason(signal);
          if (abortReason?.kind === 'superseded_by_retry') {
            throw new SessionTurnSuperseded(abortReason.message);
          }
          throw new SessionTurnStopped(
            abortReason?.message ||
              (language === 'en' ? 'Turn stopped by user' : '用户主动停止会话'),
          );
        }
        if (!reply.ok || (!reply.text.trim() && notes.length === 0)) {
          const target = [cliId, model].filter(Boolean).join(' · ');
          throw new SessionTransportUnavailable(
            `${target || cliId} 未返回有效答复（${summarizeToolFailure(reply)}）。`,
          );
        }

        finalText =
          activeAssistantSegment.trim() ||
          reply.text.trim() ||
          streamedText.trim();
        finalThinking =
          [...sealedThinkingSegments, activeThinkingSegment.trim()]
            .filter(Boolean)
            .join('\n\n') ||
          reply.thinking?.trim() ||
          streamedThinking.trim();
        modelLabel = [reply.cliId, reply.attestedModel || reply.model]
          .filter(Boolean)
          .join(' · ');
        transcriptPath = reply.transcriptPath ?? sessionFile ?? null;
        providerSessionId = reply.providerSessionId ?? resumeSessionId ?? null;

        this.saveBinding({
          sessionId: session.id,
          channelId: post.channelId,
          cliId,
          model: reply.attestedModel || reply.model || model,
          sessionFile: transcriptPath,
          providerSessionId,
        });
      }

      if (!isCurrent()) {
        throw new SessionTurnSuperseded();
      }

      if (activeThinkingSegment.trim()) {
        upsertThinking(activeThinkingSegment.trim(), 'completed', true);
        sealedThinkingSegments.push(activeThinkingSegment.trim());
        activeThinkingSegment = '';
      } else if (thinkingSegmentIndex === 0 && finalThinking) {
        upsertThinking(finalThinking, 'completed', true);
      }

      const activeBatch = !locked ? this.queryActiveBatch(post.id) : null;
      if (activeBatch) {
        if (activeAssistantSegment.trim()) {
          upsertAssistantText(
            activeAssistantSegment.trim(),
            'completed',
            {modelLabel: modelLabel || 'Harnessless'},
            true,
          );
          activeAssistantSegment = '';
        }
        const dispatchContent =
          finalText ||
          (language === 'en'
            ? `Dispatched ${activeBatch.workers} child thread(s). I will continue here once results arrive.`
            : `已派发 ${activeBatch.workers} 条子线程。可在侧栏查看进展，全部返回后我会在这里汇总并继续。`);
        const dispatchEntry = this.journalStore.upsertStreamItem({
          sessionId: session.id,
          channelId: post.channelId,
          turnId,
          attemptId,
          kind: 'dispatch_notice',
          itemKey: buildJournalItemKey(
            'dispatch_notice',
            activeBatch.runId,
            attemptId,
          ),
          status: 'completed',
          payload: {
            runId: activeBatch.runId,
            workers: activeBatch.workers,
            content: dispatchContent,
            modelLabel: modelLabel || 'Harnessless',
          },
        });
        emitEntry(dispatchEntry);
        if (managedLocally) {
          this.turnMachine.markWaitingChildren(
            turnId,
            attemptId,
            activeBatch.runId,
            activeBatch.workers,
          );
        }
        emitStatus({
          phase: 'done',
          activeTool: null,
          activeWorkers: activeBatch.workers,
          summary: finalThinking || undefined,
          responseText: dispatchContent,
          message: dispatchContent,
        });
        return {
          turnId,
          attemptId,
          waitingRunId: activeBatch.runId,
          content: dispatchContent,
          summary: finalThinking || undefined,
          modelLabel: modelLabel || 'Harnessless',
          tools: notes,
          activity,
          planItems,
          transcriptPath,
          providerSessionId,
        };
      }

      const resolvedContent =
        finalText ||
        (language === 'en'
          ? 'Completed requested actions.'
          : '已完成请求的操作。');
      const resolvedModelLabel = modelLabel || cliId;
      upsertAssistantText(
        resolvedContent,
        'completed',
        {modelLabel: resolvedModelLabel},
        true,
      );
      if (managedLocally) {
        this.turnMachine.completeTurn(turnId, attemptId, {
          modelLabel: resolvedModelLabel,
          summary: finalThinking || undefined,
        });
      }
      emitStatus({
        phase: 'done',
        activeTool: null,
        activeWorkers: 0,
        summary: finalThinking || undefined,
        responseText: resolvedContent,
        message: language === 'en' ? 'Completed' : '已完成',
      });
      return {
        turnId,
        attemptId,
        modelLabel: resolvedModelLabel,
        content: resolvedContent,
        summary: finalThinking || undefined,
        tools: notes,
        activity,
        planItems,
        transcriptPath,
        providerSessionId,
      };
    } catch (error) {
      const abortReason = extractTurnAbortReason(signal, error);
      if (
        error instanceof SessionTurnSuperseded ||
        abortReason?.kind === 'superseded_by_retry' ||
        !isCurrent()
      ) {
        throw new SessionTurnSuperseded(abortReason?.message);
      }
      const reason = error instanceof Error ? error.message : String(error);
      const userStopped =
        abortReason?.kind === 'user_stopped' ||
        error instanceof SessionTurnStopped ||
        (Boolean(signal?.aborted) && abortReason?.kind !== 'idle_timeout');
      if (managedLocally) {
        this.turnMachine.failTurn(turnId, attemptId, {
          reason,
          kind: userStopped
            ? 'user_stopped'
            : abortReason?.kind === 'idle_timeout'
              ? 'idle_timeout'
              : error instanceof SessionTransportUnavailable
                ? 'transport_unavailable'
                : 'unknown_error',
          retryable: !userStopped,
        });
      }
      emitStatus({
        phase: 'failed',
        activeTool: null,
        activeWorkers: 0,
        message: reason,
        error: reason,
      });
      if (userStopped && !(error instanceof SessionTurnStopped)) {
        throw new SessionTurnStopped(reason);
      }
      throw error;
    } finally {
      clearInterval(heartbeatTimer);
      if (managedLocally) {
        this.turnMachine.releaseAttempt(turnId, attemptId);
      }
    }
  }
}
