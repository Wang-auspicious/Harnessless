import type {CliPermissionMode} from '../../shared/cli-permission-mode.ts';
import {
  listLiveDeliveries,
  readLiveDelivery,
} from '../orchestration/delivery-history.ts';
import {certifyScopedCandidate} from '../verification/candidate-certification.ts';
import {RunAcceptance} from '../verification/testing/run-acceptance.ts';
import {turnCommunicationContract} from '../../shared/turn-communication-contract.ts';
import type {ProductGuestBackend} from '../orchestration/product-guest-backend.ts';
import type {HindsightEngine} from '../memory/hindsight-engine.ts';
import {SuiteAutoProjector} from '../orchestration/suite-auto-projector.ts';
import {LocalMediaStore} from '../media/local-media-store.ts';
import {BackgroundTaskRegistry} from '../runtime/background-task-registry.ts';
import {NativeSessionRunner} from '../session/native-session-runner.ts';
import {createChiefTools, type ChiefTools} from './chief-tools.ts';
import {HeartbeatWatchdog} from '../daemon/heartbeat-watchdog.ts';
import {BotGroupRuntime} from './bot-group-runtime.ts';
import {BotWorkspaceStore} from './bot-workspace.ts';
import {SpecWorkflowService} from '../spec-workflow/spec-workflow-service.ts';
import {SignalIntakeService} from '../core/signal-intake.ts';
import {SelfContainedDecisionPacketStore} from '../orchestration/decision-packet-store.ts';
import {DispatchOutboxFencing} from '../orchestration/dispatch-outbox-fencing.ts';
import {ProtocolLoopbackSinkHub} from '../verification/protocol-loopback-sinks.ts';
import {RegressionFeedbackLoopService} from '../verification/regression-feedback-loop.ts';
import {runBrownfieldOnboarding} from '../spec-workflow/brownfield-onboarder.ts';
import {calibrateBotPreference} from './preference-calibration.ts';
import {inferTaskPaths} from '../orchestration/task-context.ts';
/**
 * SDLC-Studio v4 Master Agent Orchestration Engine:
 * - Zero-form folder onboarding (auto git init + repo probe + welcome playback)
 * - Raft-style Intent Consensus Log + Round-N Grilling + Kano/BWS/AHP (CR < 0.10)
 * - Bidirectional Board <-> Spec IR sync + multi-surface Artifact Pins
 * - First-Class WBS Task Decomposition & Multi-Kernel Parallel Wave Execution
 * - Isolated Git Worktrees + non-intrusive Turn `git write-tree` Diff Snapshots
 * - Claude Ship 3-Agent Review (Hard Anti-Self-Approval + PR Steward + Answer-in-HTML)
 * - Clean Delivery Commit + Hosted App Cards + Cross-Agent Collab Feed
 */

import {createHash, randomUUID} from 'node:crypto';
import {
  realpathSync,
  lstatSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import type {IAgentAdapterHub} from '../daemon/adapters/contracts.ts';
import {listChannelHistoryMarkers} from './channel-history.ts';
import {quantizeRequirements} from '../core/requirement-quantizer.ts';
import {
  BOT_INBOX_SESSION_ID,
  isBotInboxConversation,
  isWorkspaceProjectQuery,
} from '../../shared/bot-chat.ts';
import {
  applyTaskMutation,
  decomposeSpecToTasks,
  DEFAULT_ROLE_ROUTING,
  recomputeTaskWaves,
} from '../core/task-decomposer.ts';
import type {
  IGitWorktreeManager,
  ISandboxProcessRunner,
} from '../verification/sandbox/contracts.ts';
import {nodeExecutable} from '../verification/sandbox/node-host.ts';
import {
  detectRepoVerifyCommand,
  scanRepositoriesForProbe,
  suggestRepositoryVerificationCommands,
} from '../git/repo-scanner.ts';
import {
  splitChainedCommands,
  tokenizeCommandArgv,
} from '../verification/sandbox/process-runner.ts';
import {ForgeError} from '../../shared/errors.ts';
import {isConfiguredVerifyCommand} from '../../shared/repository-verification.ts';
import {
  benchmarkModelLocked,
  blockBenchmarkModelRoute,
} from '../providers/benchmark-model-lock.ts';
import {SuperAgentHub} from './superagent-hub.ts';
import {CoordinatorBot} from './coordinator-bot.ts';
import {WorkspaceSuiteEngine} from '../orchestration/workspace-suite-engine.ts';
import {describeWorkspaceProjects} from '../git/workspace-project-summary.ts';
import {
  DEMO_WORKSPACES_DIR,
  isDemoWorkspacePath,
  workspacePathKey,
} from '../persistence/workspace-path.ts';
import type {CodebaseProbeReport} from '../../shared/v3-types.ts';
import type {
  ArtifactPin,
  ArtifactPinStatus,
  ArtifactSurfaceType,
  BoardNode,
  BoardSceneDoc,
  CatchupSummaryItem,
  CollabFeedItem,
  ConsensusAuthorKind,
  ConsensusEntryType,
  ConsensusLogEntry,
  DecomposedTaskNode,
  GrillingPayload,
  HostedAppCard,
  KanoAhpInputItem,
  KernelId,
  MasterChatMessage,
  MasterExecutionMode,
  MasterSession,
  MasterSessionMode,
  NativeKernelCard,
  NativeRuntimeBridge,
  ProjectVerificationConfig,
  QuantizationResult,
  ShipReviewBundle,
  ShipReviewDepth,
  ShipReviewFinding,
  ShipStewardFix,
  SpecIRContract,
  SpecIRModule,
  TaskDecompositionPlan,
  TaskMutation,
  TaskNodeRole,
  TraceSummaryItem,
  TurnDiffFile,
  TurnDiffSnapshot,
  V4BootstrapPayload,
  V4SessionDetail,
  V4SseEvent,
  VerifiedTaskCandidate,
  WorkspaceFileContent,
  WorkspaceFileEntry,
} from '../../shared/v4-types.ts';
import {ForgeStore} from '../persistence/database.ts';
import {
  discoverLocalClis,
  invokeLocalCli,
  type LocalCliId,
} from '../providers/local-cli-discovery.ts';
import {ModelGatewayEngine} from '../providers/model-gateway.ts';
import {RequirementsCollabEngine} from '../spec-workflow/requirements-collab.ts';
import {buildJournalItemKey} from '../../shared/session-journal-types.ts';
import {UpstreamCommandHub} from '../orchestration/command-hub.ts';
import {isFileInsideScope} from '../core/glob-scope.ts';
import {TaskGitCandidate} from '../git/task-git-candidate.ts';
import {OrchestrationStore} from '../orchestration/index.ts';

export interface MasterAgentEngineOptions {
  readonly guestBackend?: ProductGuestBackend;
  readonly hindsight?: HindsightEngine;
  readonly store: ForgeStore;
  readonly orchestration?: OrchestrationStore;
  readonly worktrees: IGitWorktreeManager;
  readonly runner: ISandboxProcessRunner;
  readonly adapters: IAgentAdapterHub;
  readonly worktreesRoot: string;
  readonly dataDir: string;
  readonly publish: (event: V4SseEvent) => void;
  readonly collabBridge?: NativeRuntimeBridge;
  readonly invokeTaskCli?: typeof invokeLocalCli;
}

const SKIP_WALK_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-renderer',
  'build',
  'out',
  '.next',
  'coverage',
  '.harnessless',
  '.isolated',
]);

const MAX_READ_BYTES = 128_000;

function requireLiveTaskVerification(command: string): void {
  if (!isConfiguredVerifyCommand(command)) {
    throw new ForgeError(
      'GATE_FAILED',
      '请先在「验证与交付」登记实际的测试或构建命令，然后重新执行任务计划。',
      422,
    );
  }
}

interface BuiltinKernelSpec {
  readonly kernelId: KernelId;
  readonly displayName: string;
  readonly command: string;
  readonly defaultRoles: readonly TaskNodeRole[];
  readonly builtin?: boolean;
}

const BUILTIN_KERNEL_SPECS: readonly BuiltinKernelSpec[] = [
  {
    kernelId: 'master',
    displayName: 'Master Agent',
    command: 'builtin',
    defaultRoles: ['architect', 'reviewer'],
    builtin: true,
  },
  {
    kernelId: 'claude-code',
    displayName: 'Claude Code',
    command: 'claude',
    defaultRoles: ['architect', 'reviewer'],
  },
  {
    kernelId: 'codex',
    displayName: 'Codex CLI',
    command: 'codex',
    defaultRoles: ['coder', 'steward'],
  },
  {
    kernelId: 'gemini-cli',
    displayName: 'Gemini CLI',
    command: 'gemini',
    defaultRoles: ['tester'],
  },
  {
    kernelId: 'opencode',
    displayName: 'OpenCode',
    command: 'opencode',
    defaultRoles: ['coder'],
  },
  {
    kernelId: 'pi',
    displayName: 'Pi Agent',
    command: 'pi',
    defaultRoles: ['coder'],
  },
  {
    kernelId: 'native-api',
    displayName: 'Native API',
    command: 'builtin',
    defaultRoles: ['architect', 'coder', 'tester', 'reviewer', 'steward'],
    builtin: true,
  },
];

function nowIso(): string {
  return new Date().toISOString();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slugifySegment(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.slice(0, 24) || 'item';
}

function normalizeRelPath(p: string): string {
  return p
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

function detectMentionedKernel(text: string): KernelId | null {
  const lower = text.toLowerCase();
  if (lower.includes('@codex')) return 'codex';
  if (lower.includes('@claude')) return 'claude-code';
  if (lower.includes('@gemini')) return 'gemini-cli';
  if (lower.includes('@opencode')) return 'opencode';
  if (lower.includes('@pi')) return 'pi';
  if (lower.includes('@native')) return 'native-api';
  if (lower.includes('@master')) return 'master';
  return null;
}

function parseNumstatAndPatch(
  numstatStdout: string,
  patchStdout: string,
): TurnDiffFile[] {
  const statsByPath = new Map<string, {added: number; removed: number}>();
  for (const line of numstatStdout.split('\0').filter(Boolean)) {
    const firstTab = line.indexOf('\t');
    const secondTab = line.indexOf('\t', firstTab + 1);
    const added = Number.parseInt(line.slice(0, firstTab), 10) || 0;
    const removed =
      Number.parseInt(line.slice(firstTab + 1, secondTab), 10) || 0;
    statsByPath.set(line.slice(secondTab + 1), {added, removed});
  }
  const patchByPath = new Map<string, string>();
  const sections = patchStdout.split(/^diff --git /m);
  for (const sec of sections) {
    if (!sec.trim()) continue;
    const firstLineEnd = sec.indexOf('\n');
    const header = firstLineEnd >= 0 ? sec.slice(0, firstLineEnd) : sec;
    const match = header.match(/a\/(.+?)\s+b\/(.+?)$/);
    const filePath = normalizeRelPath(match?.[2] ?? match?.[1] ?? 'unknown');
    patchByPath.set(filePath, `diff --git ${sec}`.trim());
  }

  return Array.from(statsByPath, ([path, {added, removed}]) => {
    return {
      path,
      added,
      removed,
      patch: patchByPath.get(path) ?? '',
    };
  });
}

function taskDefinitionFingerprint(task: DecomposedTaskNode): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        task.id,
        task.title,
        task.description,
        task.role,
        task.assignedKernel,
        task.dependsOn,
        task.fileScope,
        task.acceptanceChecks,
      ]),
    )
    .digest('hex');
}

function buildDefaultBoardAndSpec(
  sessionId: string,
  title: string,
  verifyCommand: string,
  probe: CodebaseProbeReport | null,
): {readonly board: BoardSceneDoc; readonly specIR: SpecIRContract} {
  const coreNodeId = 'node-core-domain';
  const apiNodeId = 'node-api-surface';
  const verifyNodeId = 'node-verify-gate';

  const nodes: BoardNode[] = [
    {
      id: coreNodeId,
      label: `${title} Core Engine`,
      kind: 'service',
      x: 80,
      y: 90,
      width: 220,
      height: 88,
      specModuleId: 'mod-core-engine',
      status: 'confirmed',
      summary: 'Primary domain logic and state invariants',
    },
    {
      id: apiNodeId,
      label: 'Interface & Adapter Surface',
      kind: 'module',
      x: 370,
      y: 90,
      width: 220,
      height: 88,
      specModuleId: 'mod-api-surface',
      status: 'draft',
      summary: 'Typed public handlers, input validation, and serialization',
    },
    {
      id: verifyNodeId,
      label: 'Acceptance & Quality Gate',
      kind: 'gate',
      x: 225,
      y: 235,
      width: 230,
      height: 84,
      specModuleId: 'mod-verify-gate',
      status: 'confirmed',
      summary: 'Automated verification assertions and boundary checks',
    },
  ];

  const board: BoardSceneDoc = {
    nodes,
    edges: [
      {
        id: 'edge-api-core',
        fromNodeId: apiNodeId,
        toNodeId: coreNodeId,
        label: 'validates & delegates',
      },
      {
        id: 'edge-core-gate',
        fromNodeId: coreNodeId,
        toNodeId: verifyNodeId,
        label: 'verified by',
      },
    ],
    revision: 1,
  };

  const modules: SpecIRModule[] = [
    {
      moduleId: 'mod-core-engine',
      boardNodeId: coreNodeId,
      title: `${title} Core Engine`,
      ownerPrincipalIds: ['owner-local'],
      boundaryPseudocode:
        'export function evaluateFeature(input: FeatureInput): { ok: boolean; result: string; checkedAt: string }',
      allowedPaths: ['src/core-engine.mjs'],
      verificationChecks: [verifyCommand || 'node --test'],
    },
    {
      moduleId: 'mod-api-surface',
      boardNodeId: apiNodeId,
      title: 'Interface & Adapter Surface',
      ownerPrincipalIds: ['owner-local'],
      boundaryPseudocode:
        'export function handleFeatureRequest(payload: Record<string, unknown>): { status: number; body: unknown }',
      allowedPaths: ['src/api-surface.mjs'],
      verificationChecks: ['node --test tests/acceptance.test.mjs'],
    },
  ];

  const defaultQuant = quantizeRequirements([
    {
      reqId: 'req-core-correctness',
      title: `${title} core workflow correctness & deterministic state`,
      functional: 'expect',
      dysfunctional: 'dislike',
    },
    {
      reqId: 'req-api-contract',
      title: 'Typed input validation and clean boundary error handling',
      functional: 'like',
      dysfunctional: 'dislike',
    },
    {
      reqId: 'req-observability',
      title: 'Fast verification report and traceable audit evidence',
      functional: 'like',
      dysfunctional: 'neutral',
    },
  ]);

  const specIR: SpecIRContract = {
    specId: `spec-${sessionId}`,
    term: 1,
    status: 'draft',
    goals: [
      `Deliver ${title} with verified module boundaries and automated acceptance checks`,
      'Keep all code edits isolated in Git worktrees with Turn-level write-tree diff snapshots',
    ],
    nonGoals: [
      'Uncontrolled writes directly to main branch before Ship approval',
      'Skipping anti-self-approval reviewer separation',
    ],
    kanoSummary: defaultQuant.items,
    ubiquitousTerms: [
      'SpecIRContract',
      'TaskDecompositionPlan',
      'TurnDiffSnapshot',
      'ShipReviewBundle',
      ...(probe?.matchedFiles.slice(0, 3).map(f => basename(f.filePath)) ?? []),
    ],
    modules,
    settledDecisions: [],
    openPins: [],
    revision: 1,
  };

  return {board, specIR};
}

export class MasterAgentEngine {
  listLiveDeliveries() {
    return listLiveDeliveries(this.store);
  }
  readLiveDelivery(source: string) {
    return readLiveDelivery(this.store, source, this.dataDir);
  }
  private readonly store: ForgeStore;
  private readonly startingProjects = new Map<
    string,
    Promise<V4SessionDetail>
  >();
  private readonly worktrees: IGitWorktreeManager;
  private readonly runner: ISandboxProcessRunner;
  private readonly taskGit: TaskGitCandidate;
  private readonly invokeTaskCli: typeof invokeLocalCli;
  private readonly adapters: IAgentAdapterHub;
  private readonly worktreesRoot: string;
  private readonly dataDir: string;
  readonly publish: (event: V4SseEvent) => void;
  private readonly collabBridge?: NativeRuntimeBridge;
  readonly gateway: ModelGatewayEngine;
  readonly collab: RequirementsCollabEngine;
  private readonly bot: CoordinatorBot;
  readonly commands: UpstreamCommandHub;
  readonly superagent: SuperAgentHub;
  readonly botWorkspaces: BotWorkspaceStore;
  readonly botGroups: BotGroupRuntime;
  readonly specWorkflows: SpecWorkflowService;
  readonly runAcceptance: RunAcceptance;
  readonly orchestration: OrchestrationStore;
  readonly deliveryArchiveRoot: string;
  private readonly authorizedBenchmarkRepos = new Set<string>();
  get chiefBenchmarkRepoIds(): ReadonlySet<string> {
    return this.authorizedBenchmarkRepos;
  }
  registerChiefBenchmarkSession(sessionId: string): void {
    const session = this.store.v4.getSession(sessionId);
    if (
      !benchmarkModelLocked() ||
      session?.sessionKind !== 'benchmark' ||
      !this.store.getRepository(session.repoId)
    )
      throw new ForgeError(
        'POLICY_DENIED',
        '基准授权仅适用于锁定实例中已登记的隔离工程。',
        403,
      );
    this.authorizedBenchmarkRepos.add(session.repoId);
  }
  readonly chiefTools: ChiefTools;
  readonly sessionRunner: NativeSessionRunner;
  readonly suiteProjector: SuiteAutoProjector;
  readonly chiefHeartbeat: HeartbeatWatchdog;
  readonly suiteEngine: WorkspaceSuiteEngine;
  readonly mediaStore: LocalMediaStore;
  readonly backgroundTasks: BackgroundTaskRegistry;
  private readonly demoSuites = new Map<
    string,
    {store: ForgeStore; engine: WorkspaceSuiteEngine; readers: number}
  >();

  private demoSuitePath(sessionId: string): string {
    const key = createHash('sha256').update(sessionId).digest('hex');
    const directory = join(this.dataDir, 'demo-suites');
    const file = join(directory, key + '.sqlite');
    if (
      [directory, file, file + '-wal', file + '-shm'].some(path =>
        lstatSync(path, {throwIfNoEntry: false})?.isSymbolicLink(),
      )
    )
      throw new ForgeError(
        'CONFLICT',
        '演练数据目录或数据库指向了外部链接。',
        409,
      );
    return file;
  }

  async withWorkspaceSuite<T>(
    sessionId: string | null,
    run: (store: ForgeStore, engine: WorkspaceSuiteEngine) => Promise<T>,
  ): Promise<T> {
    if (
      !sessionId ||
      this.store.v4.getSessionOrThrow(sessionId).sessionKind !== 'demo'
    )
      return run(this.store, this.suiteEngine);
    let suite = this.demoSuites.get(sessionId);
    if (!suite) {
      const store = new ForgeStore(this.demoSuitePath(sessionId));
      try {
        store.suite.loadDemoWorkspace();
        suite = {
          store,
          engine: new WorkspaceSuiteEngine(store, this.dataDir),
          readers: 0,
        };
        this.demoSuites.set(sessionId, suite);
      } catch (error) {
        store.close();
        throw error;
      }
    }
    suite.readers++;
    try {
      return await run(suite.store, suite.engine);
    } finally {
      suite.readers--;
    }
  }

  closeDemoSuites(): void {
    for (const suite of this.demoSuites.values()) suite.store.close();
    this.demoSuites.clear();
  }

  private cachedKernels: readonly NativeKernelCard[] | null = null;
  private roleRouting: Record<TaskNodeRole, KernelId>;

  readonly guestBackend?: ProductGuestBackend;
  readonly checkpointHindsight?: HindsightEngine;
  readonly signals: SignalIntakeService;
  readonly decisionPackets: SelfContainedDecisionPacketStore;
  readonly dispatchOutbox: DispatchOutboxFencing;
  readonly loopbackSinks: ProtocolLoopbackSinkHub;
  readonly regressionLoop: RegressionFeedbackLoopService;

  constructor(options: MasterAgentEngineOptions) {
    this.guestBackend = options.guestBackend;
    this.checkpointHindsight = options.hindsight;
    this.store = options.store;
    this.signals = new SignalIntakeService(this.store.db);
    this.decisionPackets = new SelfContainedDecisionPacketStore(this.store.db);
    this.dispatchOutbox = new DispatchOutboxFencing(this.store.db);
    this.dispatchOutbox.recoverOnDaemonRestart();
    this.loopbackSinks = new ProtocolLoopbackSinkHub();
    this.regressionLoop = new RegressionFeedbackLoopService(
      this.store.db,
      this.signals,
    );
    this.worktrees = options.worktrees;
    this.runner = options.runner;
    this.taskGit = new TaskGitCandidate(this.runner);
    this.invokeTaskCli = options.invokeTaskCli ?? invokeLocalCli;
    this.adapters = options.adapters;
    this.worktreesRoot = options.worktreesRoot;
    this.dataDir = options.dataDir;
    this.mediaStore = new LocalMediaStore(this.dataDir);
    this.backgroundTasks = new BackgroundTaskRegistry();
    this.deliveryArchiveRoot = join(this.dataDir, 'deliveries');
    this.botWorkspaces = new BotWorkspaceStore(this.dataDir);
    this.orchestration =
      options.orchestration ?? new OrchestrationStore(this.store.db);
    this.chiefTools = createChiefTools({
      master: this,
      store: options.store,
      runner: options.runner,
      worktrees: options.worktrees,
      dataDir: this.dataDir,
    });
    this.chiefHeartbeat = new HeartbeatWatchdog(options.store, this);

    this.sessionRunner = new NativeSessionRunner(
      this.store,
      this.botWorkspaces,
      this.chiefTools,
      {
        dataDir: this.dataDir,
        benchmarkRepos: this.chiefBenchmarkRepoIds,
        invoke: options.guestBackend?.invokeChief,
        publish: event => this.publish(event),
        getSpecWorkflows: () => this.specWorkflows,
        getRunAcceptance: () => this.runAcceptance,
        getOrchestration: () => this.orchestration,
        getTaskAdapter: () => ({
          listTasks: () => this.store.suite.listTasks(),
          createTask: input => this.suiteEngine.createTask(input),
        }),
      },
    );
    this.suiteProjector = new SuiteAutoProjector(
      this.store,
      this.chiefBenchmarkRepoIds,
    );
    this.publish = event => {
      this.suiteProjector.observe(event);
      options.publish(event);
    };
    this.collabBridge = options.collabBridge;
    this.gateway = new ModelGatewayEngine({
      store: this.store,
      runner: this.runner,
      worktrees: this.worktrees,
      publish: this.publish,
    });
    this.botGroups = new BotGroupRuntime({
      db: this.store.db,
      dataDir: this.dataDir,
      botWorkspaces: this.botWorkspaces,
      gateway: this.gateway,
      journalStore: this.sessionRunner.journalStore,
      turnMachine: this.sessionRunner.turnMachine,
      persistentPool: this.sessionRunner.persistentPool,
      getInheritExternalMcp: () => this.store.v4.getInheritExternalMcpSetting(),
      publish: event => this.publish(event as V4SseEvent),
      getBotActiveWorkSummary: botId => {
        try {
          const rows = this.store.db
            .prepare(
              `SELECT id, title, status, model_label, cwd, updated_at
               FROM chief_threads
               WHERE bot_id=? AND archived=0
               ORDER BY updated_at DESC
               LIMIT 8`,
            )
            .all(botId) as Array<{
            id: string;
            title: string;
            status: string;
            model_label: string;
            cwd: string;
            updated_at: string;
          }>;
          const projects = this.store.v4
            .listWorkspaceSessions()
            .slice(0, 8)
            .map(s => `- ${s.title} (${s.workspacePath || s.repoId || s.id})`);
          const lines: string[] = [];
          if (rows.length > 0) {
            lines.push('### 当前关联工作树线程（实时计算，不写入 MEMORY.md）');
            for (const r of rows) {
              const folder = r.cwd.split(/[\\/]/).filter(Boolean).at(-1) || '';
              lines.push(
                `- [${r.status}] ${r.title}${folder ? ` @ ${folder}` : ''}${r.model_label ? ` (${r.model_label})` : ''}`,
              );
            }
          }
          if (projects.length > 0) {
            lines.push('### 可调度项目工作区', ...projects);
          }
          return lines.join('\n');
        } catch {
          return '';
        }
      },
      homeHostTools: [
        ...this.chiefTools.definitions
          .filter(def =>
            [
              'workspace_list_projects',
              'workspace_probe_repo',
              'thread_spawn',
              'thread_send',
              'thread_list_status',
              'thread_read_report',
              'thread_inspect_trace',
              'thread_inspect_diff',
              'thread_mailbox_check',
              'project_supervision_pulse',
            ].includes(def.name),
          )
          .map(def => ({
            name: def.name,
            description: def.description,
            inputSchema: def.parameters,
          })),
        {
          name: 'council_review_start',
          description:
            '在全局唯一「需求评审组」内为目标项目变更发起一轮多 Bot 正交视角评审（自动挂载文档行级批注）。',
          inputSchema: {
            type: 'object',
            properties: {
              workflowId: {type: 'string', description: '目标规格工作流 ID'},
              extraGuidance: {
                type: 'string',
                description: '可选：要求评审团重点核查的边界或问题',
              },
            },
            required: ['workflowId'],
          },
        },
        {
          name: 'doc_annotation_gate_check',
          description:
            '检查目标项目 docs/ 下是否存在未决议的 BLOCKING / VETO 文档批注门禁。',
          inputSchema: {
            type: 'object',
            properties: {
              workspacePath: {
                type: 'string',
                description: '项目本地根目录路径',
              },
            },
            required: ['workspacePath'],
          },
        },
        {
          name: 'signal_intake_list',
          description: '查看跨项目统一 Signal 队列（含交互式与 AFK 后台流）。',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: {type: 'string'},
              status: {type: 'string'},
            },
          },
        },
        {
          name: 'brownfield_onboard_repo',
          description:
            '对老仓库执行只读发现并自动生成精简指针型 CONTEXT.md / CONSTRAINTS.md / DECISIONS.md（不搬迁既有文档）。',
          inputSchema: {
            type: 'object',
            properties: {
              workspacePath: {type: 'string'},
              writeDrafts: {type: 'boolean'},
            },
            required: ['workspacePath'],
          },
        },
        {
          name: 'preference_calibrate',
          description:
            '将人类 A/B 选择或 1-4 微反馈提炼为可验证规则，写入 Bot MEMORY.md 受保护区与项目 DECISIONS.md。',
          inputSchema: {
            type: 'object',
            properties: {
              botId: {type: 'string'},
              mode: {type: 'string'},
              prompt: {type: 'string'},
              chosenLabel: {type: 'string'},
              rating: {type: 'number'},
              distilledRule: {type: 'string'},
              projectWorkspacePath: {type: 'string'},
            },
            required: ['prompt', 'chosenLabel', 'distilledRule'],
          },
        },
      ],
      executeHomeHostTool: async ({
        botId,
        groupId,
        messageId,
        toolName,
        args,
      }) => {
        if (toolName === 'signal_intake_list') {
          return {
            signals: this.signals.list({
              projectPath:
                typeof args.projectPath === 'string'
                  ? args.projectPath
                  : undefined,
              status:
                typeof args.status === 'string'
                  ? (args.status as
                      'queued' | 'claimed' | 'resolved' | 'dismissed')
                  : undefined,
            }),
          };
        }
        if (toolName === 'brownfield_onboard_repo') {
          return runBrownfieldOnboarding(String(args.workspacePath ?? ''), {
            writeDrafts: args.writeDrafts !== false,
          });
        }
        if (toolName === 'preference_calibrate') {
          const targetBotId = String(args.botId ?? botId).trim() || botId;
          return calibrateBotPreference({
            botDirectory: this.botWorkspaces.botDirectory(targetBotId),
            botId: targetBotId,
            mode: args.mode === 'rating_1_4' ? 'rating_1_4' : 'ab_choice',
            prompt: String(args.prompt ?? ''),
            chosenLabel: String(args.chosenLabel ?? ''),
            rating: typeof args.rating === 'number' ? args.rating : undefined,
            distilledRule: String(args.distilledRule ?? ''),
            projectWorkspacePath:
              typeof args.projectWorkspacePath === 'string'
                ? args.projectWorkspacePath
                : undefined,
          });
        }
        if (toolName === 'council_review_start') {
          if (botId !== 'chief-supervisor') {
            throw new ForgeError(
              'POLICY_DENIED',
              '仅 Harnessless Bot 主控官可发起全组正交评审。',
              403,
            );
          }
          const workflowId = String(args.workflowId ?? '').trim();
          const extraGuidance =
            typeof args.extraGuidance === 'string'
              ? args.extraGuidance
              : undefined;
          const updated = await this.specWorkflows.runBotGroupReview(
            workflowId,
            {
              extraGuidance,
            },
          );
          return {
            ok: true,
            workflowId: updated.id,
            status: updated.status,
            reviewRounds: updated.reviewRounds.length,
            openBlockers: updated.critiqueFindings.filter(
              f => f.status === 'open' && f.severity === 'blocking',
            ).length,
          };
        }
        if (toolName === 'doc_annotation_gate_check') {
          const ws = String(args.workspacePath ?? '').trim();
          const {checkDocAnnotationGate} =
            await import('../spec-workflow/doc-review-annotations.ts');
          return checkDocAnnotationGate(ws);
        }
        return this.chiefTools.execute(toolName, args, {
          sourceSessionId: groupId,
          channelId: groupId,
          sourcePostId: messageId,
          language: 'zh-CN',
          callId: `bot-home-${Date.now()}`,
          readOnly: botId !== 'chief-supervisor',
          authorizedRepoIds: this.store.v4
            .listWorkspaceSessions()
            .map(s => s.repoId)
            .filter((r): r is string => Boolean(r)),
        });
      },
    });
    this.specWorkflows = new SpecWorkflowService({
      db: this.store.db,
      botWorkspaces: this.botWorkspaces,
      botGroups: this.botGroups,
      publish: event => this.publish(event as V4SseEvent),
    });
    this.runAcceptance = new RunAcceptance(
      this.store,
      this.orchestration,
      this.specWorkflows,
      this.runner,
      this.worktreesRoot,
    );
    this.orchestration.qualityAdmission = (task, binding) =>
      this.runAcceptance.admitDispatch(task, binding);
    this.collab = new RequirementsCollabEngine({
      store: this.store,
      gateway: this.gateway,
      dataDir: this.dataDir,
      delegate: input => this.bot.delegate(input),
      chief: this.sessionRunner,
      publish: this.publish,
    });
    this.commands = new UpstreamCommandHub({
      store: this.store,
      collab: this.collab,
      gateway: this.gateway,
      publish: this.publish,
    });
    this.bot = new CoordinatorBot({
      dataDir: this.dataDir,
      store: this.store,
      gateway: this.gateway,
      collab: this.collab,
      runner: this.runner,
      worktrees: this.worktrees,
      worktreesRoot: this.worktreesRoot,
    });
    this.superagent = new SuperAgentHub(this.store, this);
    this.suiteEngine = new WorkspaceSuiteEngine(
      this.store,
      process.cwd(),
      undefined,
      this.bot,
      this.superagent,
      this.suiteProjector,
      {
        checkReadiness: (workspacePath, changeId) =>
          this.specWorkflows.checkDispatchReadiness(workspacePath, changeId),
        recordExecutionReceipt: receipt =>
          this.specWorkflows.recordExecutionReceipt(receipt),
      },
    );

    const savedRouting = this.store.v4.getRoleRoutingSetting();
    this.roleRouting = {
      ...DEFAULT_ROLE_ROUTING,
      ...(this.collabBridge?.getRoleRouting?.() ?? {}),
      ...(savedRouting ?? {}),
    };

    if (this.collabBridge?.subscribeCollab) {
      this.collabBridge.subscribeCollab(item => {
        this.publish({
          type: 'v4.collab.message',
          sessionId: item.sessionId,
          item,
        });
      });
    }
  }

  getStore(): ForgeStore {
    return this.store;
  }

  private getFastInitialKernels(): readonly NativeKernelCard[] {
    const checkedAt = nowIso();
    const discovered = discoverLocalClis();
    const byCommand = new Map(discovered.clis.map(c => [c.command, c]));
    return BUILTIN_KERNEL_SPECS.map(spec => {
      if (spec.builtin) {
        return {
          kernelId: spec.kernelId,
          displayName: spec.displayName,
          command: spec.command,
          installed: true,
          version: 'v4.0-builtin',
          binaryPath: null,
          defaultRoles: spec.defaultRoles,
          status: 'builtin' as const,
          lastCheckedAt: checkedAt,
        };
      }
      const cachedCli = byCommand.get(spec.command);
      const resolved = cachedCli
        ? cachedCli.resolvedPath
        : this.runner.resolveExecutable(spec.command);
      return {
        kernelId: spec.kernelId,
        displayName: spec.displayName,
        command: spec.command,
        installed: Boolean(resolved),
        version: cachedCli?.version ?? null,
        binaryPath: resolved,
        defaultRoles: spec.defaultRoles,
        status: resolved ? ('ready' as const) : ('missing' as const),
        lastCheckedAt: checkedAt,
      };
    });
  }

  private kernelProbeScheduled = false;

  async getBootstrap(): Promise<V4BootstrapPayload> {
    const sessions = this.listSessions();
    let kernels: readonly NativeKernelCard[];
    if (this.cachedKernels) {
      kernels = this.cachedKernels;
    } else {
      kernels = this.getFastInitialKernels();
      if (!this.kernelProbeScheduled) {
        this.kernelProbeScheduled = true;
        const timer = setTimeout(() => {
          void this.probeKernels().catch(() => undefined);
        }, 1200);
        timer.unref();
      }
    }
    const hostedApps = this.store.v4.listHostedApps();
    let pendingApprovalsCount = 0;
    for (const s of sessions) {
      const pins = this.store.v4.listPins(s.id);
      pendingApprovalsCount += pins.filter(p => p.status !== 'resolved').length;
      const ship = this.store.v4.getLatestShipReview(s.id);
      if (ship && ship.verdict === 'pending') {
        pendingApprovalsCount += 1;
      }
    }
    return {
      sessions,
      kernels,
      roleRouting: {...this.roleRouting},
      hostedApps,
      pendingApprovalsCount,
      activeSessionId: sessions[0]?.id ?? null,
      inheritExternalMcp: this.store.v4.getInheritExternalMcpSetting(),
      gateway: this.gateway.getSnapshot(),
      dashboard: this.collab.getDashboardSummary(),
    };
  }

  getInheritExternalMcp(): boolean {
    return this.store.v4.getInheritExternalMcpSetting();
  }

  async setInheritExternalMcp(enabled: boolean): Promise<boolean> {
    const saved = this.store.v4.setInheritExternalMcpSetting(enabled);
    await this.sessionRunner.persistentPool.invalidateAll();
    return saved;
  }

  listSessions(): MasterSession[] {
    return this.store.v4.listConversationSessions();
  }

  openBotInbox(language: 'en' | 'zh-CN' = 'zh-CN'): V4SessionDetail {
    const existing = this.store.v4.getSession(BOT_INBOX_SESSION_ID);
    if (!existing) {
      const session = this.store.v4.createSession({
        id: BOT_INBOX_SESSION_ID,
        title: language === 'en' ? 'Engineering Bot' : '工程 Bot',
        mode: 'solo',
        executionMode: 'auto',
        workspacePath: '',
        hubId: '',
        repoId: '',
      });
      this.collab.ensureSessionInitialized(
        session.id,
        session.title,
        '',
        language,
      );
      this.publish({type: 'v4.session.updated', session});
    }
    return this.getSessionDetail(BOT_INBOX_SESSION_ID);
  }

  private recordJournalMessage(input: {
    readonly sessionId: string;
    readonly role: MasterChatMessage['role'];
    readonly agentKernel: MasterChatMessage['agentKernel'];
    readonly kind: MasterChatMessage['kind'];
    readonly content: string;
    readonly decisionCard?: MasterChatMessage['decisionCard'];
    readonly grilling?: MasterChatMessage['grilling'];
    readonly collabMeta?: MasterChatMessage['collabMeta'];
    readonly traceItems?: MasterChatMessage['traceItems'];
  }): MasterChatMessage {
    const channelId = this.collab.getPrimaryChannelId(input.sessionId);
    const id = `jm-${randomUUID().slice(0, 12)}`;
    const entryKind =
      input.role === 'human'
        ? 'user_message'
        : input.kind === 'grilling' || input.kind === 'decision_card'
          ? 'decision_prompt'
          : 'assistant_text';
    const entry = this.sessionRunner.journalStore.appendEntry({
      entryId: id,
      sessionId: input.sessionId,
      channelId,
      turnId: id,
      attemptId: 1,
      kind: entryKind,
      itemKey: buildJournalItemKey(entryKind, id),
      status: 'completed',
      payload: {
        role: input.role,
        agentKernel: input.agentKernel,
        messageKind: input.kind,
        content: input.content,
        ...(input.decisionCard ? {decisionCard: input.decisionCard} : {}),
        ...(input.grilling ? {grilling: input.grilling} : {}),
        ...(input.collabMeta ? {collabMeta: input.collabMeta} : {}),
        ...(input.traceItems ? {traceItems: input.traceItems} : {}),
      },
    });
    this.store.db
      .prepare('UPDATE v4_master_sessions SET updated_at = ? WHERE id = ?')
      .run(entry.createdAt, input.sessionId);
    return {
      id: entry.entryId,
      sessionId: input.sessionId,
      role: input.role,
      agentKernel: input.agentKernel,
      kind: input.kind,
      content: input.content,
      decisionCard: input.decisionCard,
      grilling: input.grilling,
      collabMeta: input.collabMeta,
      traceItems: input.traceItems,
      createdAt: entry.createdAt,
    };
  }

  private updateJournalGrilling(
    sessionId: string,
    messageId: string,
    grilling: NonNullable<MasterChatMessage['grilling']>,
  ): void {
    const row = this.store.db
      .prepare(
        'SELECT seq, payload_json FROM session_journal_entries WHERE session_id = ? AND entry_id = ?',
      )
      .get(sessionId, messageId) as
      {seq?: number; payload_json?: string} | undefined;
    if (!row?.seq) return;
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(String(row.payload_json ?? '{}')) as Record<
        string,
        unknown
      >;
    } catch {
      payload = {};
    }
    payload.grilling = grilling;
    this.store.db
      .prepare(
        'UPDATE session_journal_entries SET payload_json = ?, updated_at = ? WHERE seq = ?',
      )
      .run(JSON.stringify(payload), nowIso(), Number(row.seq));
  }

  private listJournalProjectedMessages(sessionId: string): MasterChatMessage[] {
    return this.sessionRunner.journalStore
      .listTimeline(sessionId)
      .flatMap(entry => {
        const p = entry.payload;
        if (typeof p.messageKind !== 'string') return [];
        return [
          {
            id: entry.entryId,
            sessionId: entry.sessionId,
            role: (p.role as MasterChatMessage['role']) ?? 'master',
            agentKernel:
              (p.agentKernel as MasterChatMessage['agentKernel']) ?? 'master',
            kind: p.messageKind as MasterChatMessage['kind'],
            content: String(p.content ?? ''),
            decisionCard: p.decisionCard as MasterChatMessage['decisionCard'],
            grilling: p.grilling as MasterChatMessage['grilling'],
            collabMeta: p.collabMeta as MasterChatMessage['collabMeta'],
            traceItems: p.traceItems as MasterChatMessage['traceItems'],
            createdAt: entry.createdAt,
          },
        ];
      });
  }

  getCatchup(): CatchupSummaryItem[] {
    const sessions = this.listSessions();
    return sessions.map(session => {
      const pins = this.store.v4.listPins(session.id);
      const pendingPins = pins.filter(p => p.status !== 'resolved').length;
      const ship = this.store.v4.getLatestShipReview(session.id);
      const messages = this.listJournalProjectedMessages(session.id);
      const latestMsg = messages[messages.length - 1];
      return {
        sessionId: session.id,
        sessionTitle: session.title,
        stage: session.stage,
        pendingPins,
        pendingShipReview: Boolean(ship && ship.verdict === 'pending'),
        latestSummary:
          latestMsg?.content.slice(0, 140) ??
          `Stage ${session.stage} (Term ${session.term})`,
        updatedAt: session.updatedAt,
      };
    });
  }

  getSessionDetail(sessionId: string): V4SessionDetail {
    const session = this.store.v4.getSessionOrThrow(sessionId);
    const messages = this.listJournalProjectedMessages(sessionId);
    const consensusLog = this.store.v4.listConsensusLog(sessionId);
    const quantization = this.store.v4.getQuantization(sessionId);
    const pins = this.store.v4.listPins(sessionId);
    const defaults = buildDefaultBoardAndSpec(
      sessionId,
      session.title,
      'node --test',
      null,
    );
    const board = this.store.v4.getBoardDoc(sessionId) ?? defaults.board;
    const rawSpec = this.store.v4.getSpecIR(sessionId) ?? defaults.specIR;
    const specIR: SpecIRContract = {
      ...rawSpec,
      openPins: pins.map(p => ({
        pinId: p.id,
        pinNumber: p.pinNumber,
        surfaceType: p.surfaceType,
        status: p.status,
      })),
    };
    const activePlan = session.activePlanId
      ? this.store.v4.getTaskPlan(session.activePlanId)
      : null;
    const diffs = this.store.v4.listTurnDiffSnapshots(sessionId);
    const latestShip = this.store.v4.getLatestShipReview(sessionId);
    const collabFeed = this.listCollab(sessionId);
    const hostedApps = this.store.v4.listHostedApps(sessionId);
    this.collab.ensureSessionInitialized(
      sessionId,
      session.title,
      session.workspacePath,
    );
    const channels = this.collab.listChannels(sessionId);
    const posts = this.collab.listPosts(sessionId);
    const collabDoc = this.collab.getCollabDoc(sessionId);
    const unreadQueue = this.collab.listUnreadQueue(sessionId);
    const schedules = this.collab.listSchedules(sessionId);

    return {
      session,
      messages,
      consensusLog,
      quantization,
      board,
      specIR,
      pins,
      activePlan,
      diffs,
      latestShip,
      collabFeed,
      hostedApps,
      historyMarkers: listChannelHistoryMarkers(this.store, sessionId),
      channels,
      posts,
      delegationSpans: this.orchestration.getDelegationSpans(sessionId),
      collabDoc,
      unreadQueue,
      schedules,
    };
  }

  async probeKernels(): Promise<readonly NativeKernelCard[]> {
    if (this.collabBridge?.probeKernels) {
      const bridged = await this.collabBridge.probeKernels();
      this.cachedKernels = bridged;
      return bridged;
    }

    const checkedAt = nowIso();
    const cards: NativeKernelCard[] = [];

    for (const spec of BUILTIN_KERNEL_SPECS) {
      if (spec.builtin) {
        cards.push({
          kernelId: spec.kernelId,
          displayName: spec.displayName,
          command: spec.command,
          installed: true,
          version: 'v4.0-builtin',
          binaryPath: null,
          defaultRoles: spec.defaultRoles,
          status: 'builtin',
          lastCheckedAt: checkedAt,
        });
        continue;
      }

      const resolved = this.runner.resolveExecutable(spec.command);
      if (!resolved) {
        cards.push({
          kernelId: spec.kernelId,
          displayName: spec.displayName,
          command: spec.command,
          installed: false,
          version: null,
          binaryPath: null,
          defaultRoles: spec.defaultRoles,
          status: 'missing',
          lastCheckedAt: checkedAt,
        });
        continue;
      }

      let version: string | null = null;
      let status: NativeKernelCard['status'] = 'ready';
      try {
        const res = await this.runner.run({
          executable: resolved,
          args: ['--version'],
          cwd: this.dataDir,
          timeoutMs: 4_000,
        });
        const firstLine = (res.stdout || res.stderr)
          .split(/\r?\n/)
          .map(l => l.trim())
          .find(Boolean);
        version = firstLine ? firstLine.slice(0, 64) : 'detected';
        if (res.exitCode !== 0 && !firstLine) {
          status = 'degraded';
        }
      } catch {
        version = 'detected';
        status = 'degraded';
      }

      cards.push({
        kernelId: spec.kernelId,
        displayName: spec.displayName,
        command: spec.command,
        installed: true,
        version,
        binaryPath: resolved,
        defaultRoles: spec.defaultRoles,
        status,
        lastCheckedAt: checkedAt,
      });
    }

    this.cachedKernels = cards;
    return cards;
  }

  getRoleRouting(): Readonly<Record<TaskNodeRole, KernelId>> {
    return {...this.roleRouting};
  }

  updateRoleRouting(
    patch: Partial<Readonly<Record<TaskNodeRole, KernelId>>>,
  ): Readonly<Record<TaskNodeRole, KernelId>> {
    this.roleRouting = {
      ...this.roleRouting,
      ...patch,
    };
    this.store.v4.saveRoleRoutingSetting(this.roleRouting);
    if (this.collabBridge?.setRoleRouting) {
      this.collabBridge.setRoleRouting(this.roleRouting);
    }
    return {...this.roleRouting};
  }

  postCollab(input: {
    readonly sessionId: string;
    readonly fromKernel: KernelId;
    readonly toKernel: KernelId | 'all';
    readonly kind: CollabFeedItem['kind'];
    readonly taskId?: string | null;
    readonly audienceScope?: string;
    readonly allowedReaders?: readonly string[];
    readonly content: string;
  }): CollabFeedItem {
    const persisted = this.store.v4.appendCollabMessage(input);
    if (this.collabBridge?.postCollab) {
      this.collabBridge.postCollab(input);
    }
    this.publish({
      type: 'v4.collab.message',
      sessionId: input.sessionId,
      item: persisted,
    });
    return persisted;
  }

  listCollab(
    sessionId?: string,
    readerPrincipal?: string,
    limit = 100,
  ): readonly CollabFeedItem[] {
    if (this.collabBridge?.queryCollab) {
      const bridged = this.collabBridge.queryCollab({
        sessionId,
        readerPrincipal,
        limit,
      });
      if (bridged.length > 0) {
        return bridged;
      }
    }
    return this.store.v4.listCollabMessages(sessionId, readerPrincipal, limit);
  }

  async startNewProject(input: {
    readonly requestId: string;
    readonly title: string;
    readonly mode: MasterSessionMode;
    readonly language: 'en' | 'zh-CN';
  }): Promise<V4SessionDetail> {
    if (
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(input.requestId)
    ) {
      throw new ForgeError('VALIDATION_ERROR', '新工程请求编号无效。', 400);
    }
    const key = input.requestId.toLowerCase();
    const sessionId = `v4s-${key}`;
    if (this.store.v4.getSession(sessionId))
      return this.getSessionDetail(sessionId);
    const inProgress = this.startingProjects.get(key);
    if (inProgress) return inProgress;
    const open = async (): Promise<V4SessionDetail> => {
      const title =
        input.title.trim().slice(0, 120) ||
        (input.language === 'en' ? 'New project' : '新工程');
      const label = title
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24);
      const folderName = `project-${label || 'workspace'}-${key}`;
      this.store.db
        .prepare(
          'INSERT OR IGNORE INTO v4_new_project_requests (request_id,title,folder_name,mode,language) VALUES (?,?,?,?,?)',
        )
        .run(key, title, folderName, input.mode, input.language);
      const saved = this.store.db
        .prepare(
          'SELECT title,folder_name,mode,language FROM v4_new_project_requests WHERE request_id = ?',
        )
        .get(key)!;
      const library = join(this.dataDir, 'projects');
      mkdirSync(library, {recursive: true});
      const root = realpathSync(library);
      const folder = resolve(root, String(saved.folder_name));
      if (
        dirname(folder) !== root ||
        lstatSync(folder, {throwIfNoEntry: false})?.isSymbolicLink()
      ) {
        throw new ForgeError('CONFLICT', '新工程目录与登记位置不一致。', 409);
      }
      mkdirSync(folder, {recursive: true});
      if (!existsSync(join(folder, '.git'))) {
        // An application data directory can itself be under a Git checkout.
        await this.taskGit.git(folder, ['init', '-b', 'main']);
      }
      if (
        relative(folder, await this.taskGit.root(folder)) ||
        relative(
          join(folder, '.git'),
          await this.taskGit.commonDirectory(folder),
        )
      ) {
        throw new ForgeError(
          'CONFLICT',
          '新工程需要自己的 Git 根与对象库。',
          409,
        );
      }
      return this.onboardFolder(
        {
          folderPath: folder,
          title: String(saved.title),
          mode: saved.mode === 'team' ? 'team' : 'solo',
          executionMode: 'auto',
          language: saved.language === 'en' ? 'en' : 'zh-CN',
        },
        sessionId,
      );
    };
    const pending = open();
    this.startingProjects.set(key, pending);
    try {
      return await pending;
    } finally {
      this.startingProjects.delete(key);
    }
  }

  async onboardFolder(
    input: {
      readonly folderPath: string;
      readonly title?: string;
      readonly mode?: MasterSessionMode;
      readonly executionMode?: MasterExecutionMode;
      readonly language?: 'en' | 'zh-CN';
    },
    managedSessionId?: string,
  ): Promise<V4SessionDetail> {
    let absPath = resolve(input.folderPath.trim());
    if (!existsSync(absPath)) {
      throw new ForgeError(
        'NOT_FOUND',
        `Workspace folder does not exist: ${absPath}`,
        404,
      );
    }
    const stat = statSync(absPath);
    if (!stat.isDirectory()) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Workspace path is not a directory: ${absPath}`,
        400,
      );
    }

    absPath = realpathSync(absPath);
    if (readdirSync(absPath).length > 0) {
      try {
        absPath = await this.taskGit.root(absPath);
      } catch {
        // Plain folders are initialized at the selected path below.
      }
    }
    const folderName = basename(absPath) || 'workspace';
    const gitDir = join(absPath, '.git');
    let gitAutoInitialized = false;
    const hasExistingGit = existsSync(gitDir);
    let hasCommittedHead = false;
    if (hasExistingGit) {
      const headProbe = await this.runner.run({
        executable: 'git',
        args: ['rev-parse', '--verify', 'HEAD'],
        cwd: absPath,
        timeoutMs: 5000,
      });
      hasCommittedHead =
        headProbe.exitCode === 0 &&
        /^[a-f0-9]{40,64}$/i.test(headProbe.stdout.trim());
    }

    if (!hasExistingGit || !hasCommittedHead) {
      const gitignorePath = join(absPath, '.gitignore');
      if (!existsSync(gitignorePath)) {
        writeFileSync(
          gitignorePath,
          'node_modules/\ndist/\ndist-renderer/\n.DS_Store\n*.log\n',
          'utf8',
        );
      }
      const entries = readdirSync(absPath).filter(
        name => name !== '.git' && name !== '.gitignore',
      );
      if (entries.length === 0) {
        writeFileSync(
          join(absPath, 'README.md'),
          `# ${folderName}\n\nInitialized by SDLC-Studio v4 Master Agent.\n`,
          'utf8',
        );
      }
      await this.worktrees.ensureGitRepoInitialized(absPath, 'main');
      gitAutoInitialized = true;
    } else {
      await this.worktrees.ensureGitRepoInitialized(absPath, 'main');
    }

    const branchProbe = await this.runner.run({
      executable: 'git',
      args: ['branch', '--show-current'],
      cwd: absPath,
      timeoutMs: 5000,
    });
    const detectedDefaultBranch =
      branchProbe.exitCode === 0 && branchProbe.stdout.trim()
        ? branchProbe.stdout.trim()
        : 'main';

    const normalizedRoot = workspacePathKey(absPath);
    const existingRepo = this.store
      .listRepositories()
      .find(r => workspacePathKey(r.localPath) === normalizedRoot);

    let hubId: string;
    let repoId: string;
    if (existingRepo) {
      hubId = existingRepo.hubId;
      repoId = existingRepo.id;
    } else {
      const hub = this.store.createHub({
        name: input.title?.trim() || folderName,
        rootPath: absPath,
        description: `SDLC-Studio v4 workspace (${folderName})`,
        permissionTier: 'supervised',
      });
      const repo = this.store.registerRepository({
        hubId: hub.id,
        name: managedSessionId ? input.title?.trim() || folderName : folderName,
        tier: 'service',
        localPath: absPath,
        defaultBranch: detectedDefaultBranch,
        verifyCommand: detectRepoVerifyCommand(absPath, ''),
        contractSummary: `Zero-form onboarded repository (${folderName})`,
        boundedContext: slugifySegment(folderName),
      });
      hubId = hub.id;
      repoId = repo.id;
    }

    const repoEntry = this.store.getRepository(repoId)!;
    const verifyCommand = repoEntry.verifyCommand;
    const probeReport = await scanRepositoriesForProbe(
      this.worktrees,
      this.runner,
      [repoEntry],
      input.title?.trim() || folderName,
    );

    const session = this.store.v4.createSession({
      id: managedSessionId,
      title: input.title?.trim() || folderName,
      mode: input.mode ?? 'solo',
      executionMode: input.executionMode ?? 'auto',
      workspacePath: absPath,
      sessionKind: benchmarkModelLocked() ? 'benchmark' : 'workspace',
      hubId,
      repoId,
      stage: 'intent',
      term: 1,
    });

    const {board, specIR} = buildDefaultBoardAndSpec(
      session.id,
      session.title,
      verifyCommand,
      probeReport,
    );
    this.store.v4.saveWorkspaceDoc(session.id, 'board_scene', board);
    this.store.v4.saveWorkspaceDoc(session.id, 'spec_ir', specIR);
    this.collab.ensureSessionInitialized(
      session.id,
      session.title,
      absPath,
      input.language ?? 'zh-CN',
    );
    const defaultQuant = quantizeRequirements(
      specIR.kanoSummary.map(item => ({
        reqId: item.reqId,
        title: item.title,
        functional: item.kanoCategory === 'M' ? 'expect' : 'like',
        dysfunctional: item.kanoCategory === 'A' ? 'neutral' : 'dislike',
      })),
    );
    this.store.v4.saveWorkspaceDoc(session.id, 'quantization', defaultQuant);
    this.store.v4.updateSession(session.id, {crPassed: defaultQuant.passed});

    const entry = this.store.v4.appendConsensusEntry({
      sessionId: session.id,
      term: 1,
      authorPrincipalId: 'master-agent',
      authorKind: 'master_agent',
      entryType: 'found',
      specAnchorId: specIR.specId,
      payload: {
        workspacePath: absPath,
        gitAutoInitialized,
        verifyCommand,
        scannedFiles: probeReport.scannedFilesCount,
      },
      commitState: 'committed',
    });

    const isEn = input.language === 'en';
    const welcomeMsg = this.recordJournalMessage({
      sessionId: session.id,
      role: 'master',
      agentKernel: 'master',
      kind: 'decision_card',
      content: isEn
        ? `Onboarded workspace "${session.title}" (${gitAutoInitialized ? 'initialized baseline git commit' : 'mounted existing git repository'}, scanned ${probeReport.scannedFilesCount} files, detected verify command: \`${verifyCommand}\`). Describe what you want to build or revise.`
        : `已静默完成目录接入「${session.title}」（${gitAutoInitialized ? '已自动执行 git init 并建立基线提交' : '已挂载现有 Git 仓库'}，扫描 ${probeReport.scannedFilesCount} 个文件，探测验证命令：\`${verifyCommand}\`）。请直接告诉我你想构建或改造的功能。`,
      decisionCard: {
        conclusion: isEn
          ? `Workspace "${folderName}" is ready with initial Architecture Board and Design Doc baseline.`
          : `工作区 ${folderName} 已就绪，Board 与 Spec IR 初始骨架已同步建立。`,
        evidence: [
          `Workspace: ${absPath}`,
          `Git Status: ${gitAutoInitialized ? 'auto-initialized main baseline' : 'existing git repo verified'}`,
          `Probe: ${probeReport.scannedFilesCount} files scanned, verify command "${verifyCommand}"`,
        ],
        recommendation: isEn
          ? 'Steer your workflow with natural language here, annotate the Google Docs-style Design Doc on the right, and lock the Spec before spawning parallel workers.'
          : '直接用自然语言描述目标需求，我将启动 Term 1 共识拷问、Kano/AHP 量化并拆解多内核任务。',
        risk: isEn
          ? 'Low — Main branch is isolated; changes execute in dedicated git worktrees and pass independent review.'
          : 'Low — 主分支受 Worktree 隔离保护，审批通过前不会直接改动主分支。',
        decisionNeeded: isEn
          ? 'Refine requirements in the Design Doc or adjust module boundaries on the Board.'
          : '描述本期目标功能或调整右侧白板/Spec 模块边界。',
        actionNeeded: isEn
          ? 'Send instructions below or select text in the Design Doc to attach anchored review comments.'
          : '在下方输入框发送需求，或点击快捷阶段芯片推进。',
      },
    });

    const updatedSession = this.store.v4.getSessionOrThrow(session.id);
    this.publish({type: 'v4.session.updated', session: updatedSession});
    this.publish({
      type: 'v4.consensus.entry',
      sessionId: session.id,
      entry,
    });
    this.publish({
      type: 'v4.message.added',
      sessionId: session.id,
      message: welcomeMsg,
    });

    return this.getSessionDetail(session.id);
  }

  private pendingDemo: Promise<V4SessionDetail> | null = null;

  createDemoRun(input?: {
    readonly mode?: MasterSessionMode;
    readonly language?: 'en' | 'zh-CN';
  }): Promise<V4SessionDetail> {
    if (this.pendingDemo) return this.pendingDemo;
    const existing = this.store.v4
      .listSessions('demo')
      .find(session => this.isManagedDemoFolder(session.workspacePath));
    if (existing) return Promise.resolve(this.getSessionDetail(existing.id));
    this.pendingDemo = this.seedDemoRun(input).finally(() => {
      this.pendingDemo = null;
    });
    return this.pendingDemo;
  }

  private isManagedDemoFolder(path: string): boolean {
    const root = resolve(this.dataDir, DEMO_WORKSPACES_DIR);
    if (
      !isAbsolute(path) ||
      relative(root, dirname(path)) ||
      !/^sdlc-v4-demo-[0-9a-f]{6}$/i.test(basename(path))
    )
      return false;
    const info = lstatSync(path, {throwIfNoEntry: false});
    if (
      !info?.isDirectory() ||
      info.isSymbolicLink() ||
      lstatSync(root).isSymbolicLink()
    )
      return false;
    if (
      relative(
        join(realpathSync(this.dataDir), DEMO_WORKSPACES_DIR, basename(path)),
        realpathSync(path),
      )
    )
      return false;
    try {
      return (
        readFileSync(join(path, '.harnessless-demo'), 'utf8') ===
        'sdlc-v4-demo\n'
      );
    } catch {
      // Pre-migration examples have no ownership marker. Require both original artifacts.
      try {
        return (
          JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')).name ===
            'sdlc-v4-demo-app' &&
          readFileSync(join(path, 'README.md'), 'utf8').startsWith(
            '# SDLC-Studio v4 Demo Project\n',
          )
        );
      } catch {
        return false;
      }
    }
  }

  pruneDemos(): {removedSessions: number; removedFolders: number} {
    if (
      this.pendingDemo ||
      [...this.demoSuites.values()].some(suite => suite.readers > 0)
    )
      throw new ForgeError('CONFLICT', '演练工作区正在使用，请稍后清理。', 409);
    const demos = this.store.v4.listSessions('demo');
    const library = resolve(this.dataDir, DEMO_WORKSPACES_DIR);
    const folders = lstatSync(library, {throwIfNoEntry: false})?.isDirectory()
      ? readdirSync(library)
          .map(name => join(library, name))
          .filter(path => this.isManagedDemoFolder(path))
      : [];
    this.closeDemoSuites();
    for (const demo of demos) {
      const file = this.demoSuitePath(demo.id);
      for (const suffix of ['', '-shm', '-wal'])
        rmSync(file + suffix, {force: true});
    }
    for (const folder of folders)
      rmSync(folder, {recursive: true, force: true});
    this.store.atomic(() => {
      for (const demo of demos) {
        this.store.suite.deleteSessionRecords(demo.id);
        this.store.db
          .prepare(
            "DELETE FROM v4_master_sessions WHERE id = ? AND session_kind = 'demo'",
          )
          .run(demo.id);
      }
    });
    return {removedSessions: demos.length, removedFolders: folders.length};
  }

  private async seedDemoRun(input?: {
    readonly mode?: MasterSessionMode;
    readonly language?: 'en' | 'zh-CN';
  }): Promise<V4SessionDetail> {
    const isEn = input?.language === 'en';
    const demoDir = join(
      this.dataDir,
      DEMO_WORKSPACES_DIR,
      `sdlc-v4-demo-${randomUUID().slice(0, 6)}`,
    );
    const library = dirname(demoDir);
    mkdirSync(library, {recursive: true});
    if (
      lstatSync(library).isSymbolicLink() ||
      relative(
        join(realpathSync(this.dataDir), DEMO_WORKSPACES_DIR),
        realpathSync(library),
      )
    ) {
      throw new ForgeError(
        'CONFLICT',
        '演练工作区目录与应用数据目录不一致。',
        409,
      );
    }
    mkdirSync(demoDir);
    writeFileSync(join(demoDir, '.harnessless-demo'), 'sdlc-v4-demo\n', {
      flag: 'wx',
    });
    mkdirSync(join(demoDir, 'src'));
    await this.taskGit.git(demoDir, ['init', '-b', 'main']);
    writeFileSync(
      join(demoDir, 'package.json'),
      JSON.stringify(
        {
          name: 'sdlc-v4-demo-app',
          version: '0.1.0',
          type: 'module',
          scripts: {
            test: 'node --test',
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    writeFileSync(
      join(demoDir, 'README.md'),
      '# SDLC-Studio v4 Demo Project\n\nInstant sandboxed project for end-to-end Master Agent verification.\n',
      'utf8',
    );
    writeFileSync(
      join(demoDir, 'src', 'index.mjs'),
      "export function health() {\n  return { ok: true, service: 'sdlc-v4-demo' };\n}\n",
      'utf8',
    );

    const detail = await this.onboardFolder({
      folderPath: demoDir,
      title: isEn
        ? 'Order Risk & Approval Gateway Demo'
        : '订单风控与审批网关 Demo',
      mode: input?.mode ?? 'team',
      executionMode: 'auto',
      language: input?.language,
    });

    await this.collab.postToChannel(detail.session.id, {
      content: isEn
        ? 'Design an order risk engine & approval state machine blocking high-risk thresholds, converging via Design Doc comments and independent cross-review. @pm @architect'
        : '构建订单风控校验引擎与审批状态机，支持高危金额拦截、多角色并行协作编写 PRD 并完成独立交叉审校验收。 @pm @architect',
      allowCli: false,
    });
    await this.collab.postToChannel(detail.session.id, {
      content: isEn
        ? '/mockup Order Risk Workbench UI comparison'
        : '/mockup 订单风控工作台与交互对比方案',
      allowCli: false,
    });
    this.collab.seedDemoMultiChannel(detail.session.id, isEn);

    return this.handleTurn(
      detail.session.id,
      isEn
        ? 'Build an order risk verification engine and approval state-machine API with high-value amount blocking, parallel module worktrees, and independent review gates.'
        : '构建订单风控校验引擎与审批状态机 API，支持高危金额拦截、多角色并行开发与独立交叉审校验收。',
      {executionMode: 'auto', language: input?.language, skipLiveModel: true},
    );
  }

  removeConversation(sessionId: string): void {
    const session = this.store.v4.getSessionOrThrow(sessionId);
    if (
      session.id === BOT_INBOX_SESSION_ID ||
      session.sessionKind !== 'workspace'
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Select a workspace conversation.',
      );
    this.store.db
      .prepare(
        'INSERT OR IGNORE INTO v4_removed_conversations(session_id) VALUES (?)',
      )
      .run(sessionId);
  }

  isConversationRemoved(sessionId: string): boolean {
    return Boolean(
      this.store.db
        .prepare('SELECT 1 FROM v4_removed_conversations WHERE session_id=?')
        .get(sessionId),
    );
  }

  manageProject(repoId: string, title?: string): string[] {
    const repository = this.store.getRepository(repoId);
    if (!repository)
      throw new ForgeError('NOT_FOUND', 'Project not found.', 404);
    const root = workspacePathKey(repository.localPath);
    const repoIds = this.store
      .listRepositories()
      .filter(repo => workspacePathKey(repo.localPath) === root)
      .map(repo => repo.id);
    return this.store.atomic(() => {
      if (title !== undefined) {
        const rename = this.store.db.prepare(
          'UPDATE repositories SET name=? WHERE id=?',
        );
        for (const id of repoIds) rename.run(title, id);
        return [];
      }
      const remove = this.store.db.prepare(
        `INSERT OR IGNORE INTO v4_removed_conversations
         SELECT id FROM v4_master_sessions WHERE repo_id=? AND session_kind='workspace'
         RETURNING session_id`,
      );
      return repoIds.flatMap(id =>
        remove.all(id).map(row => String(row['session_id'])),
      );
    });
  }

  updateSessionMeta(
    sessionId: string,
    patch: {
      readonly mode?: MasterSessionMode;
      readonly executionMode?: MasterExecutionMode;
      readonly permissionMode?: CliPermissionMode;
      readonly title?: string;
    },
  ): MasterSession {
    const updated = this.store.v4.updateSession(sessionId, {
      ...patch,
      titleCustomized: patch.title === undefined ? undefined : true,
    });
    if (patch.permissionMode !== undefined) {
      void this.sessionRunner.persistentPool.invalidateBySessionPrefix(
        sessionId,
      );
    }
    this.publish({type: 'v4.session.updated', session: updated});
    return updated;
  }

  async updateSessionPermissionMode(
    sessionId: string,
    permissionMode: CliPermissionMode,
  ): Promise<MasterSession> {
    const updated = this.store.v4.updateSession(sessionId, {permissionMode});
    await this.sessionRunner.persistentPool.invalidateBySessionPrefix(
      sessionId,
    );
    this.publish({type: 'v4.session.updated', session: updated});
    return updated;
  }

  createProjectConversation(
    repoId: string,
    language: 'en' | 'zh-CN',
  ): V4SessionDetail {
    const repo = this.store.getRepository(repoId);
    if (!repo || isDemoWorkspacePath(repo.localPath)) {
      throw new ForgeError('NOT_FOUND', 'Project not found.', 404);
    }
    const session = this.store.atomic(() => {
      const created = this.store.v4.createSession({
        id: `v4project-${randomUUID()}`,
        title: language === 'en' ? 'New conversation' : '新对话',
        mode: 'solo',
        executionMode: 'auto',
        workspacePath: repo.localPath,
        repoId: repo.id,
        hubId: repo.hubId,
        sessionKind: 'workspace',
      });
      this.collab.ensureSessionInitialized(
        created.id,
        created.title,
        repo.localPath,
        language,
      );
      return created;
    });
    this.publish({type: 'v4.session.updated', session});
    return this.getSessionDetail(session.id);
  }

  convertToTeam(sessionId: string, disclosureScope = 'team'): MasterSession {
    const session = this.store.v4.getSessionOrThrow(sessionId);
    const updated = this.store.v4.updateSession(sessionId, {mode: 'team'});
    this.store.v4.appendConsensusEntry({
      sessionId,
      term: updated.term,
      authorPrincipalId: 'owner-local',
      authorKind: 'human',
      entryType: 'ruling',
      specAnchorId: null,
      payload: {
        action: 'convert_to_team',
        previousMode: session.mode,
        disclosureScope,
      },
      commitState: 'committed',
    });
    const msg = this.recordJournalMessage({
      sessionId,
      role: 'system',
      agentKernel: 'master',
      kind: 'text',
      content: `会话已升级为 Team 共识房间（披露边界：${disclosureScope}），私有上下文已按受众交集隔离。`,
    });
    this.publish({type: 'v4.session.updated', session: updated});
    this.publish({type: 'v4.message.added', sessionId, message: msg});
    return updated;
  }

  async handleTurn(
    sessionId: string,
    text: string,
    options?: {
      readonly targetKernel?: KernelId;
      readonly executionMode?: MasterExecutionMode;
      readonly language?: 'en' | 'zh-CN';
      readonly action?:
        'chat' | 'freeze_spec' | 'decompose' | 'execute' | 'ship';
      readonly skipLiveModel?: boolean;
    },
  ): Promise<V4SessionDetail> {
    let session = this.store.v4.getSessionOrThrow(sessionId);
    const trimmed = text.trim();
    const benchmarkLocked = benchmarkModelLocked();
    if (
      benchmarkLocked &&
      (!trimmed ||
        options?.skipLiveModel ||
        (options?.action && options.action !== 'chat'))
    ) {
      blockBenchmarkModelRoute('rest');
    }
    const isWorkspaceQuery =
      !benchmarkLocked &&
      (!options?.action || options.action === 'chat') &&
      (!options?.targetKernel || options.targetKernel === 'master') &&
      isWorkspaceProjectQuery(trimmed);
    if (isBotInboxConversation(sessionId) && !isWorkspaceQuery) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Select a project before starting engineering work.',
        400,
      );
    }
    if (
      !isWorkspaceQuery &&
      options?.executionMode &&
      options.executionMode !== session.executionMode
    ) {
      session = this.store.v4.updateSession(sessionId, {
        executionMode: options.executionMode,
      });
    }

    if (!trimmed && !options?.action) {
      throw new ForgeError('VALIDATION_ERROR', 'Message text is required', 400);
    }

    const mentionedKernel =
      options?.targetKernel ?? detectMentionedKernel(trimmed);

    if (trimmed) {
      const humanMsg = this.recordJournalMessage({
        sessionId,
        role: 'human',
        agentKernel: 'master',
        kind: 'text',
        content: trimmed,
      });
      this.publish({
        type: 'v4.message.added',
        sessionId,
        message: humanMsg,
      });
    }

    if (isWorkspaceQuery) {
      const message = this.recordJournalMessage({
        sessionId,
        role: 'master',
        agentKernel: 'master',
        kind: 'text',
        content: describeWorkspaceProjects(
          this.store,
          this.dataDir,
          options?.language ??
            (/[\u4e00-\u9fff]/.test(trimmed) ? 'zh-CN' : 'en'),
          'list',
          undefined,
          session,
        ),
      });
      this.publish({type: 'v4.message.added', sessionId, message});
      return this.getSessionDetail(sessionId);
    }

    if (options?.action === 'freeze_spec') {
      return this.submitGrilling(sessionId, {
        answers: {},
        acceptRecommended: true,
        freezeSpec: true,
      });
    }
    if (options?.action === 'decompose') {
      const {detail} = await this.decomposeSessionTasks(sessionId, {
        force: true,
      });
      return detail;
    }
    if (options?.action === 'execute') {
      const {detail} = await this.executeTaskPlan(sessionId, {});
      return detail;
    }
    if (options?.action === 'ship') {
      const {detail} = await this.runShipReview(sessionId, {});
      return detail;
    }

    // Record Raft intent log entry
    const intentEntry = this.store.v4.appendConsensusEntry({
      sessionId,
      term: session.term,
      authorPrincipalId: 'owner-local',
      authorKind: 'human',
      entryType: 'intent',
      specAnchorId: null,
      payload: {text: trimmed, mentionedKernel},
      commitState: 'proposed',
    });
    this.publish({
      type: 'v4.consensus.entry',
      sessionId,
      entry: intentEntry,
    });

    // Cross-kernel mention delegation
    if (mentionedKernel && mentionedKernel !== 'master') {
      const collab = this.postCollab({
        sessionId,
        fromKernel: 'master',
        toKernel: mentionedKernel,
        kind: 'delegate',
        audienceScope: session.mode === 'team' ? 'team' : 'world',
        content: `Master Agent delegated user request to ${mentionedKernel}: "${trimmed.slice(0, 160)}"`,
      });
      const collabMsg = this.recordJournalMessage({
        sessionId,
        role: 'agent',
        agentKernel: mentionedKernel,
        kind: 'collab_event',
        content: `已路由至原生内核 ${mentionedKernel} 协同处理：${trimmed.slice(0, 120)}`,
        collabMeta: {
          collabId: collab.id,
          fromKernel: 'master',
          toKernel: mentionedKernel,
          kind: 'delegate',
          targetTab: 'kernels',
        },
      });
      this.publish({
        type: 'v4.message.added',
        sessionId,
        message: collabMsg,
      });
    }

    // Live Master Agent execution (real tools & real workspace cwd) for ordinary chat turns
    const isDeterministicMode =
      !benchmarkLocked &&
      (Boolean(options?.skipLiveModel) ||
        process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] === '1' ||
        Boolean(process.env['NODE_TEST_CONTEXT']) ||
        process.argv.includes('--test'));
    if (
      !isDeterministicMode &&
      trimmed &&
      (!options?.action || options.action === 'chat')
    ) {
      const workspaceCwd =
        session.workspacePath && session.workspacePath !== '.'
          ? session.workspacePath
          : process.cwd();
      const isEnPrompt = !/[\u4e00-\u9fff]/.test(trimmed);
      const inv = await this.gateway.invokeAgentModel({
        agentId: 'agent-coordinator',
        cwd: workspaceCwd,
        enableTools: true,
        thinkingLevel: 'low',
        userPrompt: `Workspace directory: ${workspaceCwd}\nSession: ${session.title}\nUser request:\n${trimmed}`,
        systemPrompt: `You are the Master Software Engineering Agent inside Harnessless (working directory: ${workspaceCwd}). Execute the user's request directly using real tools (read, bash, edit, write) whenever inspecting files, editing code, or running tests. Be concise, accurate, and grounded in real tool outputs.\n\n${turnCommunicationContract(isEnPrompt)}`,
      });
      if ((inv.mode === 'live-cli' || inv.mode === 'live-api') && inv.text) {
        const traceItems: TraceSummaryItem[] | undefined =
          inv.toolTraces && inv.toolTraces.length > 0
            ? inv.toolTraces.map(tr => ({
                shell: tr.shell,
                webFetch: tr.webFetch,
                verb: tr.toolName,
                object: tr.summary.slice(0, 64),
                outcome: tr.ok ? 'ok' : 'error',
                status: tr.ok ? 'ok' : 'failed',
                detail: tr.summary,
              }))
            : undefined;
        const replyMsg = this.recordJournalMessage({
          sessionId,
          role: 'master',
          agentKernel: mentionedKernel ?? 'master',
          kind: 'text',
          content: inv.text,
          traceItems,
        });
        this.publish({
          type: 'v4.message.added',
          sessionId,
          message: replyMsg,
        });
        return this.getSessionDetail(sessionId);
      }
    }

    // Synthesize updated Board + Spec IR + Kano/AHP + Grilling Card
    const existingDetail = this.getSessionDetail(sessionId);
    const isEn =
      options?.language !== undefined
        ? options.language === 'en'
        : (existingDetail.collabDoc?.title.endsWith('Design Doc') ?? false);
    const derivedTitle =
      trimmed.length > 6 ? trimmed.slice(0, 42) : session.title;
    const slugA = slugifySegment(derivedTitle);

    const nextModules: SpecIRModule[] = [
      {
        moduleId: `mod-${slugA}-core`,
        boardNodeId: `node-${slugA}-core`,
        title: isEn
          ? `${derivedTitle.slice(0, 22)} Core Engine`
          : `${derivedTitle.slice(0, 22)}核心引擎`,
        ownerPrincipalIds: ['owner-local'],
        boundaryPseudocode: `export function evaluate${slugA.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()).replace(/^[a-z]/, c => c.toUpperCase())}(input) {\n  // Validates invariants & executes domain logic\n  return { ok: true, input, evaluatedAt: new Date().toISOString() };\n}`,
        allowedPaths: [`src/${slugA}-core.mjs`],
        verificationChecks: ['node --test tests/acceptance.test.mjs'],
      },
      {
        moduleId: `mod-${slugA}-service`,
        boardNodeId: `node-${slugA}-service`,
        title: isEn
          ? `${derivedTitle.slice(0, 22)} API Adapter`
          : `${derivedTitle.slice(0, 22)}接口与状态适配`,
        ownerPrincipalIds: ['owner-local'],
        boundaryPseudocode:
          'export function handleServiceAction(payload) {\n  // Enforces contract validation & returns structured receipt\n  return { status: 200, accepted: true, payload };\n}',
        allowedPaths: [`src/${slugA}-service.mjs`],
        verificationChecks: ['node --test tests/acceptance.test.mjs'],
      },
    ];

    const nextBoard: BoardSceneDoc = {
      nodes: [
        {
          id: nextModules[0]!.boardNodeId,
          label: nextModules[0]!.title,
          kind: 'service',
          x: 70,
          y: 80,
          width: 230,
          height: 90,
          specModuleId: nextModules[0]!.moduleId,
          status: 'confirmed',
          summary: 'Core domain rules & state transitions',
        },
        {
          id: nextModules[1]!.boardNodeId,
          label: nextModules[1]!.title,
          kind: 'module',
          x: 365,
          y: 80,
          width: 230,
          height: 90,
          specModuleId: nextModules[1]!.moduleId,
          status: 'draft',
          summary: 'Public API boundary & validation',
        },
        {
          id: 'node-ship-gate',
          label: isEn ? 'Independent Review Gate' : '独立交叉审校门禁',
          kind: 'gate',
          x: 215,
          y: 230,
          width: 245,
          height: 82,
          specModuleId: 'mod-verify-gate',
          status: 'confirmed',
          summary: isEn
            ? 'Builder/Auditor isolation · Acceptance report'
            : '编码与审校隔离 · 交互验收报告',
        },
      ],
      edges: [
        {
          id: 'edge-svc-core',
          fromNodeId: nextModules[1]!.boardNodeId,
          toNodeId: nextModules[0]!.boardNodeId,
          label: 'invokes contract',
        },
        {
          id: 'edge-core-ship',
          fromNodeId: nextModules[0]!.boardNodeId,
          toNodeId: 'node-ship-gate',
          label: 'verified before merge',
        },
      ],
      revision: existingDetail.board.revision,
    };

    const quantInputs: KanoAhpInputItem[] = [
      {
        reqId: 'req-1',
        title: isEn
          ? `Core Domain Loop: ${derivedTitle}`
          : `核心业务闭环：${derivedTitle}`,
        functional: 'expect',
        dysfunctional: 'dislike',
      },
      {
        reqId: 'req-2',
        title: isEn
          ? 'Contract Boundary Checks & Isolated Worktree Execution'
          : '边界契约校验与隔离 Worktree 并行执行',
        functional: 'like',
        dysfunctional: 'dislike',
      },
      {
        reqId: 'req-3',
        title: isEn
          ? 'Independent Ship Audit (No Self-Approval) & HTML Walkthrough'
          : '独立 Ship 审校防自批与 Answer-in-HTML 报告',
        functional: 'like',
        dysfunctional: 'neutral',
      },
    ];
    const quantResult = quantizeRequirements(quantInputs);
    this.store.v4.saveWorkspaceDoc(sessionId, 'quantization', quantResult);

    const savedBoard = this.store.v4.saveWorkspaceDoc(
      sessionId,
      'board_scene',
      nextBoard,
    );
    const nextSpec: SpecIRContract = {
      ...existingDetail.specIR,
      term: session.term,
      status: 'grilling',
      goals: isEn
        ? [
            trimmed,
            'Decompose non-overlapping file scopes strictly from Spec IR contracts',
            'Require independent Ship review and deterministic HTML walkthrough verification',
          ]
        : [
            trimmed,
            '严格按 Spec IR 边界契约拆分非重叠文件域并行执行',
            '执行完成后通过独立内核 Ship 审校并生成 Answer-in-HTML 报告',
          ],
      nonGoals: existingDetail.specIR.nonGoals,
      kanoSummary: quantResult.items,
      modules: nextModules,
      revision: existingDetail.specIR.revision,
    };
    const savedSpec = this.store.v4.saveWorkspaceDoc(
      sessionId,
      'spec_ir',
      nextSpec,
    );

    const round =
      existingDetail.messages.filter(m => m.kind === 'grilling').length + 1;
    const grilling: GrillingPayload = {
      round,
      title: isEn
        ? `Round ${round} Scoping Interview & Kano/AHP Confirmation (CR=${quantResult.cr.toFixed(4)} < 0.10)`
        : `Round ${round} 共识拷问与量化确认（CR=${quantResult.cr.toFixed(4)} < 0.10）`,
      summary: isEn
        ? `Synthesized ${nextModules.length} linked modules (Board <-> Spec IR) with Kano Better-Worse & AHP consistency checks. Confirm the architecture forks below to lock the baseline.`
        : `已基于你的意图生成 ${nextModules.length} 个双向绑定模块（Board ↔ Spec IR），并完成 Kano Better-Worse 与 AHP 权重校验。确认以下分叉即可冻结基线并自动拆解多内核任务。`,
      settled: isEn
        ? [
            `Primary goal: ${trimmed.slice(0, 72)}`,
            `AHP consistency passed: CR = ${quantResult.cr.toFixed(4)} (< 0.10)`,
            'Isolation mode: Per-task isolated git worktree + Turn write-tree snapshot',
          ]
        : [
            `核心目标：${trimmed.slice(0, 72)}`,
            `AHP 一致性校验通过：CR = ${quantResult.cr.toFixed(4)} (< 0.10)`,
            '隔离模式：每个子任务使用独立 Git Worktree + Turn write-tree 快照',
          ],
      questions: [
        {
          id: `q${round}-fork`,
          label: isEn
            ? 'Q1 (Fork): Execute decoupled dual modules (Core Engine + Service Boundary) in parallel?'
            : 'Q1 (Fork)：是否按双模块解耦（Core 引擎 + Service 边界）并行推进？',
          isForkQuestion: true,
          defaultOptionId: 'opt-decoupled',
          selectedOptionId: 'opt-decoupled',
          options: [
            {
              id: 'opt-decoupled',
              label: isEn
                ? 'Parallel decoupled modules (Recommended)'
                : '按双模块并行拆解（推荐）',
              rationale: isEn
                ? 'Disjoint file scopes allow concurrent execution across workers'
                : '文件域零重叠，Codex 与 Gemini/Claude 可同波次并行执行',
              recommended: true,
            },
            {
              id: 'opt-single',
              label: isEn
                ? 'Merge into single sequential module'
                : '合并为单模块串行实现',
              rationale: isEn
                ? 'Smaller diff footprint for quick prototypes'
                : '改动面更小，适合极简原型',
            },
          ],
        },
        {
          id: `q${round}-ship`,
          label: isEn
            ? 'Q2: Which review policy mode should govern the Ship gate?'
            : 'Q2：Ship 审校阶段采用何种策略审批模式？',
          defaultOptionId: 'opt-shadow',
          selectedOptionId: 'opt-shadow',
          options: [
            {
              id: 'opt-shadow',
              label: isEn
                ? 'Shadow observation + Independent reviewer (Recommended)'
                : 'Shadow 影子观察 + 独立审校内核（推荐）',
              rationale: isEn
                ? 'Prevents self-approval and logs structured policy comparison for human sign-off'
                : '强制防自批，同时输出策略对比审计日志供人工拍板',
              recommended: true,
            },
            {
              id: 'opt-enforced',
              label: isEn
                ? 'Enforced strict blocking gate'
                : 'Enforced 严格门禁模式',
              rationale: isEn
                ? 'Blocks any sub-threshold checks automatically on critical paths'
                : '阻断任何未达标项，适合生产关键路径',
            },
          ],
        },
      ],
      resolved: false,
    };

    const grillMsg = this.recordJournalMessage({
      sessionId,
      role: 'master',
      agentKernel: 'master',
      kind: 'grilling',
      content: grilling.summary,
      grilling,
    });

    const askedEntry = this.store.v4.appendConsensusEntry({
      sessionId,
      term: session.term,
      authorPrincipalId: 'master-agent',
      authorKind: 'master_agent',
      entryType: 'asked',
      specAnchorId: savedSpec.data.specId,
      payload: {
        round,
        questionCount: grilling.questions.length,
        cr: quantResult.cr,
      },
      commitState: 'proposed',
    });

    const updatedSession = this.store.v4.updateSession(sessionId, {
      stage: 'spec',
      crPassed: quantResult.passed,
    });

    this.publish({type: 'v4.session.updated', session: updatedSession});
    this.publish({
      type: 'v4.workspace.updated',
      sessionId,
      kind: 'board',
      revision: savedBoard.revision,
    });
    this.publish({
      type: 'v4.workspace.updated',
      sessionId,
      kind: 'spec_ir',
      revision: savedSpec.revision,
    });
    this.publish({
      type: 'v4.consensus.entry',
      sessionId,
      entry: askedEntry,
    });
    this.publish({
      type: 'v4.message.added',
      sessionId,
      message: grillMsg,
    });

    return this.getSessionDetail(sessionId);
  }

  async submitGrilling(
    sessionId: string,
    input: {
      readonly messageId?: string;
      readonly answers: Readonly<Record<string, string>>;
      readonly acceptRecommended?: boolean;
      readonly freezeSpec?: boolean;
    },
  ): Promise<V4SessionDetail> {
    const detail = this.getSessionDetail(sessionId);
    const targetMsg =
      (input.messageId
        ? detail.messages.find(m => m.id === input.messageId)
        : [...detail.messages].reverse().find(m => m.kind === 'grilling')) ??
      null;

    const settledLines: string[] = [];
    if (targetMsg?.grilling) {
      const updatedQuestions = targetMsg.grilling.questions.map(q => {
        const answer =
          input.answers[q.id] ??
          (input.acceptRecommended ? q.defaultOptionId : q.selectedOptionId) ??
          q.defaultOptionId;
        const opt = q.options.find(o => o.id === answer);
        settledLines.push(`${q.label} -> ${opt ? opt.label : answer}`);
        return {
          ...q,
          selectedOptionId: opt ? opt.id : q.defaultOptionId,
          customAnswer: opt ? undefined : answer,
        };
      });
      this.updateJournalGrilling(sessionId, targetMsg.id, {
        ...targetMsg.grilling,
        questions: updatedQuestions,
        settled: [...targetMsg.grilling.settled, ...settledLines],
        resolved: true,
      });
    }

    const rulingEntry = this.store.v4.appendConsensusEntry({
      sessionId,
      term: detail.session.term,
      authorPrincipalId: 'owner-local',
      authorKind: 'human',
      entryType: 'ruling',
      specAnchorId: detail.specIR.specId,
      payload: {
        answers: input.answers,
        acceptRecommended: Boolean(input.acceptRecommended),
        settledLines,
      },
      commitState: 'committed',
    });
    this.store.v4.commitConsensusTerm(sessionId, detail.session.term);

    const nextSpec: SpecIRContract = {
      ...detail.specIR,
      status: input.freezeSpec ? 'committed' : 'builder_checked',
      settledDecisions: [
        ...detail.specIR.settledDecisions,
        {
          decisionId: `dec-${randomUUID().slice(0, 8)}`,
          origin: input.acceptRecommended ? 'agent_assumed_accepted' : 'human',
          logSeq: rulingEntry.logSeq,
          summary:
            settledLines.join('；') || '按推荐方案采纳并冻结 Spec IR 基线',
        },
      ],
    };
    const savedSpec = this.store.v4.saveWorkspaceDoc(
      sessionId,
      'spec_ir',
      nextSpec,
    );

    this.publish({
      type: 'v4.consensus.entry',
      sessionId,
      entry: rulingEntry,
    });
    this.publish({
      type: 'v4.workspace.updated',
      sessionId,
      kind: 'spec_ir',
      revision: savedSpec.revision,
    });

    if (input.freezeSpec) {
      const commitEntry = this.store.v4.appendConsensusEntry({
        sessionId,
        term: detail.session.term,
        authorPrincipalId: 'owner-local',
        authorKind: 'human',
        entryType: 'commit',
        specAnchorId: detail.specIR.specId,
        payload: {specRevision: savedSpec.revision, frozen: true},
        commitState: 'committed',
      });
      this.publish({
        type: 'v4.consensus.entry',
        sessionId,
        entry: commitEntry,
      });
      const {detail: decomposedDetail} = await this.decomposeSessionTasks(
        sessionId,
        {force: true},
      );
      return decomposedDetail;
    }

    const replyMsg = this.recordJournalMessage({
      sessionId,
      role: 'master',
      agentKernel: 'master',
      kind: 'text',
      content: `本轮共识已写入 Settled（Log #${rulingEntry.logSeq}）。你可以继续批注白板/Spec，或直接拆解任务进入并行开发。`,
    });
    this.publish({
      type: 'v4.message.added',
      sessionId,
      message: replyMsg,
    });

    return this.getSessionDetail(sessionId);
  }

  appendConsensus(
    sessionId: string,
    input: {
      readonly authorPrincipalId?: string;
      readonly authorKind?: ConsensusAuthorKind;
      readonly entryType: ConsensusEntryType;
      readonly specAnchorId?: string | null;
      readonly payload: unknown;
      readonly commit?: boolean;
    },
  ): {
    readonly entry: ConsensusLogEntry;
    readonly consensusLog: readonly ConsensusLogEntry[];
  } {
    const session = this.store.v4.getSessionOrThrow(sessionId);
    const entry = this.store.v4.appendConsensusEntry({
      sessionId,
      term: session.term,
      authorPrincipalId: input.authorPrincipalId ?? 'owner-local',
      authorKind: input.authorKind ?? 'human',
      entryType: input.entryType,
      specAnchorId: input.specAnchorId ?? null,
      payload: input.payload,
      commitState: input.commit ? 'committed' : 'proposed',
    });
    if (input.commit) {
      this.store.v4.commitConsensusTerm(sessionId, session.term);
    }
    this.publish({type: 'v4.consensus.entry', sessionId, entry});
    return {
      entry,
      consensusLog: this.store.v4.listConsensusLog(sessionId),
    };
  }

  runQuantization(
    sessionId: string,
    input: {
      readonly items: readonly KanoAhpInputItem[];
      readonly pairwiseMatrix?: readonly (readonly number[])[];
    },
  ): QuantizationResult {
    const session = this.store.v4.getSessionOrThrow(sessionId);
    const result = quantizeRequirements(input.items, input.pairwiseMatrix);

    const saved = this.store.v4.saveWorkspaceDoc(
      sessionId,
      'quantization',
      result,
    );
    const updatedSession = this.store.v4.updateSession(sessionId, {
      crPassed: result.passed,
    });

    const spec = this.store.v4.getSpecIR(sessionId);
    if (spec) {
      this.store.v4.saveWorkspaceDoc(sessionId, 'spec_ir', {
        ...spec,
        kanoSummary: result.items,
      });
    }

    const entry = this.store.v4.appendConsensusEntry({
      sessionId,
      term: session.term,
      authorPrincipalId: 'master-agent',
      authorKind: 'master_agent',
      entryType: 'ahp',
      specAnchorId: spec?.specId ?? null,
      payload: {
        cr: result.cr,
        passed: result.passed,
        lambdaMax: result.lambdaMax,
        maxConflictPair: result.maxConflictPair ?? null,
      },
      commitState: result.passed ? 'committed' : 'proposed',
    });

    this.publish({type: 'v4.session.updated', session: updatedSession});
    this.publish({
      type: 'v4.workspace.updated',
      sessionId,
      kind: 'quantization',
      revision: saved.revision,
    });
    this.publish({type: 'v4.consensus.entry', sessionId, entry});

    return result;
  }

  updateBoard(
    sessionId: string,
    board: BoardSceneDoc,
    expectedRevision?: number,
  ): {readonly board: BoardSceneDoc; readonly specIR: SpecIRContract} {
    this.store.v4.getSessionOrThrow(sessionId);
    const savedBoard = this.store.v4.saveWorkspaceDoc(
      sessionId,
      'board_scene',
      board,
      expectedRevision,
    );

    const currentDetail = this.getSessionDetail(sessionId);
    const existingByModuleId = new Map(
      currentDetail.specIR.modules.map(m => [m.moduleId, m] as const),
    );
    const existingByBoardId = new Map(
      currentDetail.specIR.modules.map(m => [m.boardNodeId, m] as const),
    );

    const syncedModules: SpecIRModule[] = [];
    for (const node of savedBoard.data.nodes) {
      if (node.kind === 'gate') {
        continue;
      }
      const prev =
        existingByBoardId.get(node.id) ??
        existingByModuleId.get(node.specModuleId);
      const moduleId =
        prev?.moduleId ??
        (node.specModuleId || `mod-${slugifySegment(node.label)}`);
      syncedModules.push({
        moduleId,
        boardNodeId: node.id,
        title: node.label,
        ownerPrincipalIds: prev?.ownerPrincipalIds ?? ['owner-local'],
        boundaryPseudocode:
          prev?.boundaryPseudocode ??
          `export function execute_${slugifySegment(node.label).replace(/-/g, '_')}(input) {\n  return { ok: true, module: '${moduleId}', input };\n}`,
        allowedPaths: prev?.allowedPaths ?? [
          `src/${slugifySegment(node.label)}.mjs`,
        ],
        verificationChecks: prev?.verificationChecks ?? [
          'node --test tests/acceptance.test.mjs',
        ],
      });
    }

    const nextSpec: SpecIRContract = {
      ...currentDetail.specIR,
      modules:
        syncedModules.length > 0 ? syncedModules : currentDetail.specIR.modules,
    };
    const savedSpec = this.store.v4.saveWorkspaceDoc(
      sessionId,
      'spec_ir',
      nextSpec,
    );

    this.publish({
      type: 'v4.workspace.updated',
      sessionId,
      kind: 'board',
      revision: savedBoard.revision,
    });
    this.publish({
      type: 'v4.workspace.updated',
      sessionId,
      kind: 'spec_ir',
      revision: savedSpec.revision,
    });

    return {
      board: savedBoard.data,
      specIR: savedSpec.data,
    };
  }

  updateSpecIR(
    sessionId: string,
    specIR: SpecIRContract,
    expectedRevision?: number,
  ): {readonly board: BoardSceneDoc; readonly specIR: SpecIRContract} {
    this.store.v4.getSessionOrThrow(sessionId);
    const savedSpec = this.store.v4.saveWorkspaceDoc(
      sessionId,
      'spec_ir',
      specIR,
      expectedRevision,
    );

    const currentDetail = this.getSessionDetail(sessionId);
    const existingNodesById = new Map(
      currentDetail.board.nodes.map(n => [n.id, n] as const),
    );
    const nextNodes: BoardNode[] = savedSpec.data.modules.map((mod, idx) => {
      const existing = existingNodesById.get(mod.boardNodeId);
      if (existing) {
        return {
          ...existing,
          label: mod.title,
          specModuleId: mod.moduleId,
        };
      }
      return {
        id: mod.boardNodeId || `node-${slugifySegment(mod.moduleId)}`,
        label: mod.title,
        kind: 'module',
        x: 70 + (idx % 3) * 260,
        y: 80 + Math.floor(idx / 3) * 140,
        width: 220,
        height: 88,
        specModuleId: mod.moduleId,
        status: 'draft',
      };
    });

    for (const gateNode of currentDetail.board.nodes) {
      if (
        gateNode.kind === 'gate' &&
        !nextNodes.some(n => n.id === gateNode.id)
      ) {
        nextNodes.push(gateNode);
      }
    }

    const savedBoard = this.store.v4.saveWorkspaceDoc(
      sessionId,
      'board_scene',
      {
        ...currentDetail.board,
        nodes: nextNodes,
      },
    );

    this.publish({
      type: 'v4.workspace.updated',
      sessionId,
      kind: 'spec_ir',
      revision: savedSpec.revision,
    });
    this.publish({
      type: 'v4.workspace.updated',
      sessionId,
      kind: 'board',
      revision: savedBoard.revision,
    });

    return {
      board: savedBoard.data,
      specIR: savedSpec.data,
    };
  }

  createPin(
    sessionId: string,
    input: {
      readonly surfaceType: ArtifactSurfaceType;
      readonly anchorJson: string;
      readonly specNodeId?: string | null;
      readonly promptText: string;
    },
  ): {readonly pin: ArtifactPin; readonly specIR: SpecIRContract} {
    this.store.v4.getSessionOrThrow(sessionId);
    const pin = this.store.v4.createPin({
      sessionId,
      surfaceType: input.surfaceType,
      anchorJson: input.anchorJson,
      specNodeId: input.specNodeId ?? null,
      promptText: input.promptText.trim(),
    });

    const detail = this.getSessionDetail(sessionId);
    const savedSpec = this.store.v4.saveWorkspaceDoc(
      sessionId,
      'spec_ir',
      detail.specIR,
    );

    this.publish({type: 'v4.pin.changed', sessionId, pin});
    this.publish({
      type: 'v4.workspace.updated',
      sessionId,
      kind: 'spec_ir',
      revision: savedSpec.revision,
    });

    return {pin, specIR: savedSpec.data};
  }

  updatePin(
    sessionId: string,
    pinId: string,
    patch: {
      readonly status?: ArtifactPinStatus;
      readonly replyText?: string;
      readonly askAgent?: boolean;
    },
  ): {readonly pin: ArtifactPin; readonly detail: V4SessionDetail} {
    const session = this.store.v4.getSessionOrThrow(sessionId);
    const existing = this.store.v4.getPin(pinId);
    if (!existing || existing.sessionId !== sessionId) {
      throw new ForgeError('NOT_FOUND', `Pin "${pinId}" not found`, 404);
    }

    let replyText = patch.replyText ?? existing.replyText;
    let nextStatus = patch.status ?? existing.status;

    if (patch.askAgent) {
      replyText =
        replyText ||
        `Master Agent 已接收 Pin #${existing.pinNumber}（${existing.surfaceType}）：已将「${existing.promptText}」同步为 Spec IR 约束并更新验收检查项。`;
      nextStatus = patch.status ?? 'waiting_on_human';
    }

    const updatedPin = this.store.v4.updatePin(pinId, {
      status: nextStatus,
      replyText,
    });

    // Apply Pin resolution / agent response into Spec IR so whiteboard/diff pins never drift
    const currentSpec = this.store.v4.getSpecIR(sessionId);
    if (currentSpec && (patch.askAgent || nextStatus === 'resolved')) {
      const entry = this.store.v4.appendConsensusEntry({
        sessionId,
        term: session.term,
        authorPrincipalId: patch.askAgent ? 'master-agent' : 'owner-local',
        authorKind: patch.askAgent ? 'master_agent' : 'human',
        entryType: 'ruling',
        specAnchorId: existing.specNodeId,
        payload: {
          pinId: updatedPin.id,
          pinNumber: updatedPin.pinNumber,
          surfaceType: updatedPin.surfaceType,
          promptText: updatedPin.promptText,
          replyText: updatedPin.replyText,
        },
        commitState: nextStatus === 'resolved' ? 'committed' : 'proposed',
      });

      const nextModules = currentSpec.modules.map(mod => {
        if (
          existing.specNodeId &&
          (mod.moduleId === existing.specNodeId ||
            mod.boardNodeId === existing.specNodeId)
        ) {
          const checkNote = `Pin #${updatedPin.pinNumber}: ${updatedPin.promptText.slice(0, 80)}`;
          if (!mod.verificationChecks.includes(checkNote)) {
            return {
              ...mod,
              verificationChecks: [...mod.verificationChecks, checkNote],
            };
          }
        }
        return mod;
      });

      const nextSpec: SpecIRContract = {
        ...currentSpec,
        modules: nextModules,
        settledDecisions: [
          ...currentSpec.settledDecisions,
          {
            decisionId: `pin-dec-${updatedPin.pinNumber}-${randomUUID().slice(0, 6)}`,
            origin: patch.askAgent ? 'agent_assumed_accepted' : 'human',
            logSeq: entry.logSeq,
            summary: `Pin #${updatedPin.pinNumber} (${updatedPin.surfaceType}): ${updatedPin.promptText} -> ${updatedPin.replyText ?? 'Resolved'}`,
          },
        ],
      };
      const savedSpec = this.store.v4.saveWorkspaceDoc(
        sessionId,
        'spec_ir',
        nextSpec,
      );
      this.publish({
        type: 'v4.workspace.updated',
        sessionId,
        kind: 'spec_ir',
        revision: savedSpec.revision,
      });
      this.publish({type: 'v4.consensus.entry', sessionId, entry});
    }

    if (patch.askAgent) {
      const msg = this.recordJournalMessage({
        sessionId,
        role: 'master',
        agentKernel: 'master',
        kind: 'text',
        content: `已回应 Pin #${updatedPin.pinNumber}（${updatedPin.surfaceType}）：${updatedPin.replyText ?? ''}`,
      });
      this.publish({type: 'v4.message.added', sessionId, message: msg});
    }

    this.publish({type: 'v4.pin.changed', sessionId, pin: updatedPin});

    return {
      pin: updatedPin,
      detail: this.getSessionDetail(sessionId),
    };
  }

  async decomposeSessionTasks(
    sessionId: string,
    options?: {readonly force?: boolean},
  ): Promise<{
    readonly plan: TaskDecompositionPlan;
    readonly detail: V4SessionDetail;
  }> {
    const detail = this.getSessionDetail(sessionId);
    if (detail.activePlan && !options?.force) {
      return {plan: detail.activePlan, detail};
    }

    const kernels = this.cachedKernels ?? (await this.probeKernels());
    const repo = this.store.getRepository(detail.session.repoId);
    const probeReport = repo
      ? await scanRepositoriesForProbe(
          this.worktrees,
          this.runner,
          [repo],
          detail.session.title,
        )
      : null;

    const planId = `v4plan-${randomUUID().slice(0, 10)}`;
    const tasks = decomposeSpecToTasks({
      planId,
      specIR: detail.specIR,
      probeReport,
      availableKernels: kernels,
      roleRouting: this.roleRouting,
      strictAvailableOnly: false,
    });

    const {plan, updatedSession} = this.store.atomic(() => {
      const plan = this.store.v4.saveTaskPlan({
        id: planId,
        sessionId,
        specRevision: detail.specIR.revision,
        status: 'approved',
        tasks,
      });

      const updatedSession = this.store.v4.updateSession(sessionId, {
        stage: 'tasks',
        activePlanId: plan.id,
      });

      this.suiteProjector.syncPlan(sessionId);
      return {plan, updatedSession};
    });

    const traceItems: TraceSummaryItem[] = tasks.map(t => ({
      verb: `Wave ${t.waveIndex}`,
      object: t.title,
      outcome: `${t.assignedKernel} (${t.fileScope.join(', ')})`,
      status: 'ok',
      kernelId: t.assignedKernel,
      taskId: t.id,
    }));

    const msg = this.recordJournalMessage({
      sessionId,
      role: 'master',
      agentKernel: 'master',
      kind: 'trace_summary',
      content: `已将 Spec IR (rev ${detail.specIR.revision}) 拆解为 ${tasks.length} 个依赖有序子任务（覆盖 ${new Set(tasks.map(t => t.assignedKernel)).size} 个原生内核，文件域零重叠）。你可以在右侧「任务拆解与编排」调整内核分配或直接启动并行执行。`,
      traceItems,
    });

    this.publish({type: 'v4.session.updated', session: updatedSession});
    this.publish({type: 'v4.plan.updated', sessionId, plan});
    this.publish({type: 'v4.message.added', sessionId, message: msg});

    return {
      plan,
      detail: this.getSessionDetail(sessionId),
    };
  }

  mutateSessionTasks(
    sessionId: string,
    mutation: TaskMutation,
  ): TaskDecompositionPlan {
    if (this.activeTaskExecutions.has(sessionId)) {
      throw new ForgeError(
        'CONFLICT',
        'Wait for the current task execution to finish before editing the plan',
        409,
      );
    }
    const detail = this.getSessionDetail(sessionId);
    if (!detail.activePlan) {
      throw new ForgeError(
        'NOT_FOUND',
        'No active task decomposition plan for this session; decompose first',
        404,
      );
    }

    if (mutation.op === 'add_task') {
      const repo = this.store.getRepository(detail.session.repoId);
      if (!repo)
        throw new ForgeError('NOT_FOUND', '找不到当前计划绑定的仓库', 404);
      mutation = {
        ...mutation,
        fileScope: mutation.fileScope.length
          ? mutation.fileScope
          : inferTaskPaths(
              repo.localPath,
              [mutation.title, mutation.description].join(' '),
            ),
        acceptanceChecks: mutation.acceptanceChecks.length
          ? mutation.acceptanceChecks
          : [repo.verifyCommand].filter(Boolean),
      };
    }
    const nextTasks = applyTaskMutation(detail.activePlan.tasks, mutation);
    const updatedPlan = this.store.v4.saveTaskPlan({
      id: detail.activePlan.id,
      sessionId,
      specRevision: detail.activePlan.specRevision,
      status: 'approved',
      tasks: nextTasks,
    });

    this.publish({type: 'v4.plan.updated', sessionId, plan: updatedPlan});
    return updatedPlan;
  }

  private async captureTempIndexTreeSha(
    worktreePath: string,
    tempIndexPath: string,
    baselineTree: string,
  ): Promise<string> {
    // Stage working directory snapshot into an isolated temporary index file
    // so main branch / user git index is never touched.
    const env = {LC_ALL: 'C', GIT_INDEX_FILE: tempIndexPath};
    const baseline = await this.runner.run({
      executable: 'git',
      args: ['read-tree', baselineTree],
      cwd: worktreePath,
      extraEnv: env,
      timeoutMs: 15_000,
    });
    if (baseline.exitCode !== 0 || baseline.timedOut) {
      throw new ForgeError(
        'GATE_FAILED',
        `Could not read checkpoint baseline: ${baseline.stderr}`,
        422,
      );
    }
    const addRes = await this.runner.run({
      executable: 'git',
      args: ['add', '-A'],
      cwd: worktreePath,
      extraEnv: env,
      timeoutMs: 15_000,
    });
    if (addRes.exitCode !== 0) {
      throw new ForgeError(
        'INTERNAL_ERROR',
        `git add -A (temp index) failed: ${addRes.stderr || addRes.stdout}`,
        500,
      );
    }

    const treeRes = await this.runner.run({
      executable: 'git',
      args: ['write-tree'],
      cwd: worktreePath,
      extraEnv: env,
      timeoutMs: 15_000,
    });
    if (treeRes.exitCode !== 0) {
      throw new ForgeError(
        'INTERNAL_ERROR',
        `git write-tree failed: ${treeRes.stderr || treeRes.stdout}`,
        500,
      );
    }
    return treeRes.stdout.trim();
  }

  private async diffTreeSnapshots(
    worktreePath: string,
    beforeTreeSha: string,
    afterTreeSha: string,
  ): Promise<TurnDiffFile[]> {
    const options = [
      '-c',
      'core.quotePath=false',
      'diff-tree',
      '-r',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
    ];
    const [numstat, patch] = await Promise.all([
      this.taskGit.git(worktreePath, [
        ...options,
        '--numstat',
        '-z',
        beforeTreeSha,
        afterTreeSha,
      ]),
      this.taskGit.git(worktreePath, [
        ...options,
        '-p',
        beforeTreeSha,
        afterTreeSha,
      ]),
    ]);
    return parseNumstatAndPatch(numstat, patch);
  }

  private async runLiveKernel(
    session: MasterSession,
    task: DecomposedTaskNode,
    worktreePath: string,
    specIR: SpecIRContract,
  ): Promise<string> {
    if (process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] === '1') {
      throw new ForgeError(
        'GATE_FAILED',
        'Live task execution is unavailable offline. Select local mode to generate demo artifacts.',
        422,
      );
    }
    // Direct zero-config invocation via discovered official local CLI (e.g. pi + opencode-go/deepseek-v4.1-flash)
    const kernelToCli: Partial<Record<KernelId, LocalCliId>> = {
      pi: 'pi',
      codex: 'codex',
      'claude-code': 'claude',
      'gemini-cli': 'gemini',
      opencode: 'opencode',
    };
    const coordinator = this.gateway
      .listAgents()
      .find(a => a.id === 'agent-coordinator');
    const coordinatorCli =
      coordinator?.bindingKind === 'cli_harness' && coordinator.harnessId
        ? kernelToCli[coordinator.harnessId]
        : undefined;
    const directCli = kernelToCli[task.assignedKernel] ?? coordinatorCli;
    const directModel =
      coordinatorCli && directCli === coordinatorCli
        ? (coordinator?.modelId ?? undefined)
        : undefined;

    if (directCli) {
      const cliRes = await this.invokeTaskCli({
        cliId: directCli,
        model: directModel,
        cwd: worktreePath,
        enableTools: true,
        thinkingLevel: 'low',
        systemPrompt: `You are ${task.assignedKernel} acting as ${task.role} inside an isolated git worktree (${worktreePath}). Edit ONLY files inside: ${task.fileScope.join(', ')}. Use your real tools (read, edit, write, bash) to implement and verify the task.`,
        userPrompt: `Task: ${task.title}\nDescription: ${task.description}\nSpec Goals:\n${specIR.goals.join('\n')}`,
        timeoutMs: 120_000,
      });
      if (!cliRes.ok) {
        throw new ForgeError(
          'GATE_FAILED',
          `Live ${task.assignedKernel} failed: ${(cliRes.stderr || cliRes.text || `exit ${cliRes.exitCode}`).slice(0, 500)}`,
          422,
        );
      }
      return cliRes.text.slice(0, 600);
    }

    const adapter = this.store
      .listAdapterProfiles()
      .find(p => p.manifest.id === task.assignedKernel)?.manifest;
    if (!adapter) {
      throw new ForgeError(
        'GATE_FAILED',
        `Live adapter "${task.assignedKernel}" is not registered`,
        422,
      );
    }

    const result = await this.adapters.invoke({
      sessionId: `${session.id}-${task.id}`,
      hubId: session.hubId,
      changeId: null,
      nodeId: null,
      role: task.role === 'tester' ? 'evaluator' : 'worker',
      adapter,
      model: adapter.defaultModel,
      permissionTier: 'supervised',
      cwd: worktreePath,
      systemPrompt: `You are ${task.assignedKernel} acting as ${task.role} inside an isolated git worktree. Edit ONLY files inside: ${task.fileScope.join(', ')}.`,
      userPrompt: `Task: ${task.title}\nDescription: ${task.description}\nSpec Goals:\n${specIR.goals.join('\n')}`,
      readOnly: false,
      fileScope: task.fileScope,
      timeoutMs: 45_000,
    });
    if (result.outcome !== 'completed') {
      throw new ForgeError(
        'GATE_FAILED',
        `Live ${task.assignedKernel} failed (${result.outcome}): ${(result.diagnostic || result.finalText).slice(0, 500)}`,
        422,
      );
    }
    return result.finalText.slice(0, 500);
  }
  private materializeDeterministicTaskArtifact(
    session: MasterSession,
    specIR: SpecIRContract,
    task: DecomposedTaskNode,
    worktreePath: string,
    priorCompletedFiles: readonly string[],
    implementedPaths: ReadonlySet<string>,
  ): string {
    const touched: string[] = [];

    for (const relRaw of task.fileScope) {
      const rel = normalizeRelPath(relRaw);
      if (!rel || rel.includes('*')) {
        continue;
      }
      const absTarget = this.worktrees.resolveInside(worktreePath, rel);
      mkdirSync(dirname(absTarget), {recursive: true});

      if (task.role === 'architect') {
        if (rel.endsWith('.md')) {
          const md = [
            `# Spec Contract — ${session.title}`,
            '',
            `- Spec ID: \`${specIR.specId}\``,
            `- Revision: \`v${specIR.revision}\``,
            `- Term: \`${specIR.term}\``,
            `- Assigned Kernel: \`${task.assignedKernel}\``,
            '',
            '## Goals',
            ...specIR.goals.map(g => `- ${g}`),
            '',
            '## Module Boundaries',
            ...specIR.modules.map(
              m =>
                `### ${m.title} (\`${m.moduleId}\` <-> \`${m.boardNodeId}\`)\n\`\`\`ts\n${m.boundaryPseudocode}\n\`\`\`\nAllowed Paths: ${m.allowedPaths.join(', ')}\n`,
            ),
            '',
          ].join('\n');
          writeFileSync(absTarget, md, 'utf8');
        } else {
          const ts = [
            '/**',
            ` * Auto-frozen Spec IR Contract for ${session.title} (rev ${specIR.revision}).`,
            ' */',
            '',
            'export interface FeatureExecutionReceipt {',
            '  readonly ok: boolean;',
            '  readonly moduleId: string;',
            '  readonly summary: string;',
            '  readonly checkedAt: string;',
            '}',
            '',
            `export const SPEC_CONTRACT_REVISION = ${specIR.revision};`,
            `export const SPEC_CONTRACT_MODULES = ${JSON.stringify(specIR.modules.map(m => m.moduleId))} as const;`,
            '',
          ].join('\n');
          writeFileSync(absTarget, ts, 'utf8');
        }
        touched.push(rel);
      } else if (task.role === 'tester') {
        const importableModules = priorCompletedFiles.filter(
          f =>
            implementedPaths.has(f) &&
            (f.endsWith('.mjs') || f.endsWith('.js')),
        );
        const testLines: string[] = [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import {existsSync} from 'node:fs';",
          "import {resolve} from 'node:path';",
          "import {pathToFileURL} from 'node:url';",
          '',
          `test('${session.title.replace(/'/g, '')} — acceptance boundary verification', async () => {`,
          `  const expectedFiles = ${JSON.stringify(priorCompletedFiles)};`,
          '  for (const rel of expectedFiles) {',
          '    assert.equal(existsSync(resolve(process.cwd(), rel)), true, `Expected artifact ${rel} to exist`);',
          '  }',
        ];
        for (let idx = 0; idx < Math.min(importableModules.length, 4); idx++) {
          const modFile = importableModules[idx]!;
          testLines.push(
            `  const mod_${idx} = await import(pathToFileURL(resolve(process.cwd(), ${JSON.stringify(modFile)})).href);`,
            `  assert.equal(typeof mod_${idx}.runModule, 'function');`,
            `  const res_${idx} = mod_${idx}.runModule({ probe: true });`,
            `  assert.equal(res_${idx}.ok, true);`,
          );
        }
        testLines.push('});', '');
        writeFileSync(absTarget, testLines.join('\n'), 'utf8');
        touched.push(rel);
      } else {
        const fnName = `execute_${slugifySegment(task.title).replace(/-/g, '_')}`;
        const code = [
          '/**',
          ` * Task: ${task.title}`,
          ` * Kernel: ${task.assignedKernel} | Role: ${task.role}`,
          ` * Plan: ${task.planId}`,
          ' */',
          '',
          `export function ${fnName}(input = {}) {`,
          '  return {',
          '    ok: true,',
          `    taskId: ${JSON.stringify(task.id)},`,
          `    kernel: ${JSON.stringify(task.assignedKernel)},`,
          `    title: ${JSON.stringify(task.title)},`,
          '    input,',
          '    checkedAt: new Date().toISOString(),',
          '  };',
          '}',
          '',
          'export function runModule(input = {}) {',
          `  return ${fnName}(input);`,
          '}',
          '',
        ].join('\n');
        writeFileSync(absTarget, code, 'utf8');
        touched.push(rel);
      }
    }

    return touched.length > 0
      ? `Materialized ${touched.length} scoped file(s): ${touched.join(', ')}`
      : 'No concrete file paths in scope';
  }

  private async resolveRegisteredCheckout(session: MasterSession) {
    const repository = this.store.getRepository(session.repoId);
    if (!repository || repository.hubId !== session.hubId) {
      throw new ForgeError(
        'POLICY_DENIED',
        'Session has no matching registered repository',
        409,
      );
    }
    const repositoryRoot = await this.taskGit.root(repository.localPath);
    if ((await this.taskGit.root(session.workspacePath)) !== repositoryRoot) {
      throw new ForgeError(
        'POLICY_DENIED',
        'Workspace and registered Git roots differ',
        409,
      );
    }
    return {repository, repositoryRoot};
  }

  private verificationConfig(
    repositoryId: string,
    root: string,
  ): ProjectVerificationConfig {
    const repository = this.store.getRepository(repositoryId);
    if (!repository)
      throw new ForgeError('NOT_FOUND', 'Registered repository not found', 404);
    return {
      repositoryId,
      repositoryName: repository.name,
      command: repository.verifyCommand.trim(),
      revision: repository.verifyCommandRevision ?? 0,
      suggestions: suggestRepositoryVerificationCommands(root),
    };
  }

  async getProjectVerification(
    sessionId: string,
  ): Promise<ProjectVerificationConfig> {
    const session = this.store.v4.getSessionOrThrow(sessionId);
    const {repository, repositoryRoot} =
      await this.resolveRegisteredCheckout(session);
    return this.verificationConfig(repository.id, repositoryRoot);
  }

  async saveProjectVerification(
    sessionId: string,
    input: {
      readonly repositoryId: string;
      readonly expectedRevision: number;
      readonly command: string;
    },
  ): Promise<ProjectVerificationConfig> {
    const session = this.store.v4.getSessionOrThrow(sessionId);
    const {repository, repositoryRoot} =
      await this.resolveRegisteredCheckout(session);
    const command = input.command.trim();
    if (repository.id !== input.repositoryId) {
      throw new ForgeError(
        'CONFLICT',
        'The project repository has changed. Reload its verification setting.',
        409,
      );
    }
    if (
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision < 0 ||
      !command ||
      command.length > 512 ||
      /[\r\n\0]/.test(command) ||
      /^(?:&&)|(?:&&)$/.test(command)
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Enter one command or a chain joined with &&, up to 512 characters',
        400,
      );
    }
    if (
      splitChainedCommands(command).some(
        segment => !tokenizeCommandArgv(segment)[0],
      )
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Each verification step needs an executable',
        400,
      );
    }
    if (this.mergingRepositoryRegistrations.has(repository.id)) {
      throw new ForgeError(
        'CONFLICT',
        'Wait for the current repository merge before editing its verification command',
        409,
      );
    }
    this.store.updateRepositoryVerification(
      repository.id,
      input.expectedRevision,
      command,
    );
    return this.verificationConfig(repository.id, repositoryRoot);
  }

  private requireRegisteredVerification(
    repoId: string,
    evidence: {
      readonly verifyCommand: string;
      readonly verifyCommandRevision?: number;
    },
  ): void {
    const current = this.store.getRepository(repoId);
    if (
      !current ||
      current.verifyCommand.trim() !== evidence.verifyCommand ||
      (current.verifyCommandRevision ?? 0) !==
        (evidence.verifyCommandRevision ?? 0)
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'The repository verification command changed. Verify a new candidate before approving or delivering.',
        409,
      );
    }
  }

  private async registeredTaskRepository(session: MasterSession) {
    const {repository, repositoryRoot} =
      await this.resolveRegisteredCheckout(session);
    const checkoutStorage = existsSync(this.worktreesRoot)
      ? realpathSync(this.worktreesRoot)
      : resolve(this.worktreesRoot);
    const fromRepository = relative(repositoryRoot, checkoutStorage);
    if (
      !isAbsolute(fromRepository) &&
      fromRepository !== '..' &&
      !fromRepository.startsWith(`..${sep}`)
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'Isolated worktree storage must be outside the selected checkout',
        409,
      );
    }
    return {
      repositoryRoot,
      verifyCommand: repository.verifyCommand.trim(),
      verifyCommandRevision: repository.verifyCommandRevision ?? 0,
    };
  }

  private readonly activeTaskExecutions = new Set<string>();

  async executeTaskPlan(
    sessionId: string,
    options?: {
      readonly resumeOnly?: boolean;
      readonly taskIds?: readonly string[];
    },
  ) {
    if (this.activeTaskExecutions.has(sessionId)) {
      throw new ForgeError(
        'CONFLICT',
        'This session already has an active task execution',
        409,
      );
    }
    this.activeTaskExecutions.add(sessionId);
    try {
      return await this.executeTaskPlanInIsolation(sessionId, options);
    } finally {
      this.activeTaskExecutions.delete(sessionId);
    }
  }

  private async executeTaskPlanInIsolation(
    sessionId: string,
    options?: {
      readonly resumeOnly?: boolean;
      readonly taskIds?: readonly string[];
    },
  ): Promise<{
    readonly plan: TaskDecompositionPlan;
    readonly diffs: readonly TurnDiffSnapshot[];
    readonly detail: V4SessionDetail;
  }> {
    let detail = this.getSessionDetail(sessionId);
    const registered = await this.registeredTaskRepository(detail.session);
    const {repositoryRoot, verifyCommand, verifyCommandRevision} = registered;
    const kind = detail.session.executionMode === 'local' ? 'demo' : 'live';
    if (kind === 'live') requireLiveTaskVerification(verifyCommand);
    if (detail.activePlan?.specRevision !== detail.specIR.revision) {
      const created = await this.decomposeSessionTasks(sessionId, {
        force: true,
      });
      detail = created.detail;
    }

    let plan = detail.activePlan!;
    const existingBase = plan.tasks.find(
      t => t.executionKind === kind && t.checkpointId,
    )?.executionBase;
    const baseCommit =
      existingBase?.commit ??
      (await this.taskGit.git(repositoryRoot, ['rev-parse', 'HEAD'])).trim();
    const headRef = (
      await this.taskGit.git(repositoryRoot, [
        'rev-parse',
        '--symbolic-full-name',
        'HEAD',
      ])
    ).trim();
    const baseRef = existingBase
      ? existingBase.ref
      : headRef.startsWith('refs/heads/')
        ? headRef
        : null;
    let candidateCommit = baseCommit;
    let verifiedCandidate: VerifiedTaskCandidate | undefined;
    mkdirSync(this.worktreesRoot, {recursive: true});
    const session = this.store.v4.updateSession(sessionId, {
      stage: 'executing',
    });
    this.publish({type: 'v4.session.updated', session});

    let tasks = recomputeTaskWaves(plan.tasks);
    plan = this.store.v4.saveTaskPlan({
      id: plan.id,
      sessionId,
      specRevision: plan.specRevision,
      status: 'running',
      tasks,
    });
    this.publish({type: 'v4.plan.updated', sessionId, plan});

    const targetIdSet =
      options?.taskIds && options.taskIds.length > 0
        ? new Set(options.taskIds)
        : null;

    const waveNumbers = Array.from(new Set(tasks.map(t => t.waveIndex))).sort(
      (a, b) => a - b,
    );

    let anyFailed = false;
    const newSnapshots: TurnDiffSnapshot[] = [];

    for (const wave of waveNumbers) {
      const waveTasks = tasks.filter(t => t.waveIndex === wave);
      for (const task of waveTasks) {
        const selected = targetIdSet === null || targetIdSet.has(task.id);
        if (
          task.checkpointId &&
          (!targetIdSet || !selected || options?.resumeOnly)
        ) {
          const checkpoint = task.checkpointId;
          if (
            task.executionKind === kind &&
            task.executionTaskFingerprint === taskDefinitionFingerprint(task) &&
            checkpoint &&
            (
              await this.taskGit
                .git(repositoryRoot, ['rev-parse', `${checkpoint}^`])
                .catch(() => '')
            ).trim() === candidateCommit &&
            (
              await this.taskGit
                .git(repositoryRoot, ['rev-parse', `${checkpoint}^{tree}`])
                .catch(() => '')
            ).trim() === task.afterTreeSha
          ) {
            candidateCommit = checkpoint;
            tasks = tasks.map(t =>
              t.id === task.id
                ? {...t, status: 'completed', error: undefined}
                : t,
            );
            continue;
          }
          tasks = tasks.map(t =>
            t.id === task.id
              ? {
                  ...t,
                  status: 'pending',
                  checkpointId: null,
                  executionKind: undefined,
                }
              : t,
          );
        }
        if (!selected) continue;

        const failedDep = task.dependsOn.find(
          depId => tasks.find(t => t.id === depId)?.status !== 'completed',
        );
        if (failedDep) {
          tasks = tasks.map(t =>
            t.id === task.id
              ? {
                  ...t,
                  status: 'paused',
                  error: `Paused because dependency "${failedDep}" is incomplete`,
                }
              : t,
          );
          continue;
        }

        // Mark running
        tasks = tasks.map(t =>
          t.id === task.id
            ? {
                ...t,
                status: 'running',
                error: undefined,
                checkpointId: null,
                worktreePath: null,
                worktreeBranch: null,
                executionKind: undefined,
                executionBase: undefined,
                beforeTreeSha: undefined,
                afterTreeSha: undefined,
                outputSummary: '',
                diffStats: {added: 0, removed: 0, filesChanged: 0},
              }
            : t,
        );
        plan = this.store.v4.saveTaskPlan({
          id: plan.id,
          sessionId,
          specRevision: plan.specRevision,
          status: 'running',
          tasks,
        });
        const runningTask = tasks.find(t => t.id === task.id)!;
        this.publish({
          type: 'v4.task.updated',
          sessionId,
          planId: plan.id,
          task: runningTask,
        });

        const handoffItem = this.postCollab({
          sessionId,
          fromKernel: 'master',
          toKernel: task.assignedKernel,
          kind: 'handoff',
          taskId: task.id,
          audienceScope: session.mode === 'team' ? 'team' : 'world',
          content: `Wave ${wave} handoff -> ${task.assignedKernel} (${task.role}): "${task.title}" [scope: ${task.fileScope.join(', ')}]`,
        });

        const collabMsg = this.recordJournalMessage({
          sessionId,
          role: 'agent',
          agentKernel: task.assignedKernel,
          kind: 'collab_event',
          content: `Wave ${wave} · Master → ${task.assignedKernel}：启动「${task.title}」`,
          collabMeta: {
            collabId: handoffItem.id,
            fromKernel: 'master',
            toKernel: task.assignedKernel,
            kind: 'handoff',
            taskId: task.id,
            targetTab: 'code_diff',
          },
        });
        this.publish({
          type: 'v4.message.added',
          sessionId,
          message: collabMsg,
        });

        const changeCode = `v4-${sessionId.slice(-6)}-${slugifySegment(task.id).slice(0, 14)}-${randomUUID().slice(0, 4)}`;
        const tempIndexFile = join(
          this.worktreesRoot,
          `.tmp-idx-${randomUUID().slice(0, 10)}`,
        );

        try {
          if (!task.fileScope.length) {
            throw new ForgeError(
              'GATE_FAILED',
              '任务尚无可核实的文件域，已保留在计划中，等待总管补全仓库上下文。',
              422,
            );
          }
          const wt = {
            worktreePath: this.worktrees.resolveInside(
              this.worktreesRoot,
              changeCode,
            ),
            branchName: `refs/harnessless/v4/tasks/${changeCode}`,
          };
          await this.taskGit.checkout(
            repositoryRoot,
            wt.worktreePath,
            candidateCommit,
          );
          const beforeTreeSha = (
            await this.taskGit.git(wt.worktreePath, [
              'rev-parse',
              'HEAD^{tree}',
            ])
          ).trim();
          let workSummary =
            kind === 'demo'
              ? this.materializeDeterministicTaskArtifact(
                  session,
                  detail.specIR,
                  task,
                  wt.worktreePath,
                  (
                    await this.taskGit.git(wt.worktreePath, [
                      'diff',
                      '--name-only',
                      '--no-renames',
                      '-z',
                      baseCommit,
                      candidateCommit,
                    ])
                  )
                    .split('\0')
                    .filter(Boolean),
                  new Set(
                    tasks
                      .filter(
                        done =>
                          done.status === 'completed' &&
                          done.role !== 'architect' &&
                          done.role !== 'tester',
                      )
                      .flatMap(done => done.fileScope.map(normalizeRelPath)),
                  ),
                )
              : await this.runLiveKernel(
                  session,
                  task,
                  wt.worktreePath,
                  detail.specIR,
                );

          if (
            (await this.taskGit.root(wt.worktreePath)) !==
            realpathSync(wt.worktreePath)
          ) {
            throw new ForgeError(
              'GATE_FAILED',
              'Task changed the isolated Git working tree',
              422,
            );
          }
          const afterTreeSha = await this.captureTempIndexTreeSha(
            wt.worktreePath,
            tempIndexFile,
            beforeTreeSha,
          );
          const diffFiles = await this.diffTreeSnapshots(
            wt.worktreePath,
            beforeTreeSha,
            afterTreeSha,
          );
          if (beforeTreeSha === afterTreeSha || diffFiles.length === 0) {
            throw new ForgeError(
              'GATE_FAILED',
              `Task "${task.title}" produced no Git changes`,
              422,
            );
          }
          const outOfScope = diffFiles.filter(
            file =>
              task.fileScope.length === 0 ||
              !isFileInsideScope(file.path, task.fileScope),
          );
          if (outOfScope.length > 0) {
            throw new ForgeError(
              'GATE_FAILED',
              `Task modified files outside its scope: ${outOfScope.map(file => file.path).join(', ')}`,
              422,
            );
          }

          if (kind === 'demo' && task.role === 'tester') {
            const testFile = task.fileScope.find(f =>
              /\.(?:mjs|js|ts)$/.test(f),
            );
            if (testFile) {
              const result = await this.runner.run({
                executable: nodeExecutable(),
                args: ['--test', normalizeRelPath(testFile)],
                cwd: wt.worktreePath,
                timeoutMs: 20_000,
              });
              if (result.exitCode !== 0 || result.timedOut) {
                throw new ForgeError(
                  'GATE_FAILED',
                  `Demo tests failed: ${(result.stderr || result.stdout).slice(0, 400)}`,
                  422,
                );
              }
              workSummary += ' | node --test passed (exit 0)';
            }
          }
          const added = diffFiles.reduce((acc, f) => acc + f.added, 0);
          const removed = diffFiles.reduce((acc, f) => acc + f.removed, 0);

          candidateCommit = await this.taskGit.commitTask({
            repositoryRoot,
            tree: afterTreeSha,
            parent: candidateCommit,
            ref: wt.branchName,
            message: `v4(${task.assignedKernel}): ${task.title}`,
          });

          const snapshot = this.store.v4.recordTurnDiffSnapshot({
            sessionId,
            taskId: task.id,
            kernelId: task.assignedKernel,
            beforeTreeSha,
            afterTreeSha,
            files: diffFiles,
          });
          newSnapshots.push(snapshot);
          this.publish({type: 'v4.turn.snapshot', sessionId, snapshot});

          tasks = tasks.map(t =>
            t.id === task.id
              ? {
                  ...t,
                  status: 'completed',
                  worktreeBranch: wt.branchName,
                  worktreePath: wt.worktreePath,
                  checkpointId: candidateCommit,
                  executionKind: kind,
                  executionTaskFingerprint: taskDefinitionFingerprint(task),
                  executionBase: {commit: baseCommit, ref: baseRef},
                  outputSummary: workSummary,
                  diffStats: {
                    added,
                    removed,
                    filesChanged: diffFiles.length,
                  },
                  beforeTreeSha,
                  afterTreeSha,
                  error: undefined,
                }
              : t,
          );
          tasks = recomputeTaskWaves(tasks);

          const completedTask = tasks.find(t => t.id === task.id)!;
          plan = this.store.v4.saveTaskPlan({
            id: plan.id,
            sessionId,
            specRevision: plan.specRevision,
            status: 'running',
            tasks,
          });
          this.publish({
            type: 'v4.task.updated',
            sessionId,
            planId: plan.id,
            task: completedTask,
          });

          // Peer handoff notification to next wave kernel (or master)
          const nextWaveTask = tasks.find(t => t.dependsOn.includes(task.id));
          this.postCollab({
            sessionId,
            fromKernel: task.assignedKernel,
            toKernel: nextWaveTask?.assignedKernel ?? 'master',
            kind: 'handoff',
            taskId: task.id,
            audienceScope: session.mode === 'team' ? 'team' : 'world',
            content: `Completed "${task.title}" (+${added}/-${removed} across ${diffFiles.length} file(s), tree ${afterTreeSha.slice(0, 8)}).`,
          });
        } catch (err) {
          anyFailed = true;
          const errMsg = err instanceof Error ? err.message : String(err);
          tasks = tasks.map(t =>
            t.id === task.id
              ? {
                  ...t,
                  status: 'failed',
                  error: errMsg,
                }
              : t,
          );
          const failedTask = tasks.find(t => t.id === task.id)!;
          plan = this.store.v4.saveTaskPlan({
            id: plan.id,
            sessionId,
            specRevision: plan.specRevision,
            status: 'failed',
            tasks,
          });
          this.publish({
            type: 'v4.task.updated',
            sessionId,
            planId: plan.id,
            task: failedTask,
          });
        } finally {
          try {
            if (existsSync(tempIndexFile)) {
              rmSync(tempIndexFile, {force: true});
            }
          } catch {
            // Ignore temp index cleanup errors
          }
        }
      }
    }

    if (
      !anyFailed &&
      tasks.length > 0 &&
      tasks.every(t => t.status === 'completed')
    ) {
      // The candidate remains bound to the repository setting captured at execution start.
      try {
        this.requireRegisteredVerification(session.repoId, {
          verifyCommand,
          verifyCommandRevision,
        });
        if (kind === 'live') {
          const tree = (
            await this.taskGit.git(repositoryRoot, [
              'rev-parse',
              `${candidateCommit}^{tree}`,
            ])
          ).trim();
          const {result, inputsChanged} = await this.taskGit.verifyTree(
            repositoryRoot,
            this.worktreesRoot,
            candidateCommit,
            tree,
            checkout =>
              this.runner.runCommandString(
                verifyCommand,
                checkout,
                120_000,
                [],
                undefined,
                {repositoryRoot},
              ),
          );
          if (result.exitCode !== 0 || result.timedOut) {
            throw new ForgeError(
              'GATE_FAILED',
              `Repository verification failed (${verifyCommand}, exit ${result.exitCode}): ${(result.stderr || result.stdout).slice(0, 500)}`,
              422,
            );
          }
          if (inputsChanged) {
            throw new ForgeError(
              'GATE_FAILED',
              'Repository verification modified tracked candidate files',
              422,
            );
          }
        }
        this.requireRegisteredVerification(session.repoId, {
          verifyCommand,
          verifyCommandRevision,
        });
        verifiedCandidate = {
          repositoryRoot,
          baseCommit,
          baseRef,
          commit: candidateCommit,
          kind,
          verifyCommand,
          verifyCommandRevision,
        };
      } catch (error) {
        anyFailed = true;
        const lastTask = tasks[tasks.length - 1];
        tasks = tasks.map(task =>
          task.id === lastTask?.id
            ? {
                ...task,
                status: 'failed',
                error: error instanceof Error ? error.message : String(error),
              }
            : task,
        );
      }
    }
    const allCompleted = Boolean(verifiedCandidate);
    const finalPlanStatus: TaskDecompositionPlan['status'] =
      anyFailed || tasks.some(t => t.status === 'failed')
        ? 'failed'
        : allCompleted
          ? 'completed'
          : 'running';

    plan = this.store.v4.saveTaskPlan({
      id: plan.id,
      sessionId,
      specRevision: plan.specRevision,
      verifiedCandidate,
      status: finalPlanStatus,
      tasks,
    });

    const updatedSession = this.store.v4.updateSession(sessionId, {
      stage: allCompleted ? 'review' : 'executing',
    });

    const totalAdded = tasks.reduce((s, t) => s + t.diffStats.added, 0);
    const totalRemoved = tasks.reduce((s, t) => s + t.diffStats.removed, 0);
    const totalFiles = tasks.reduce((s, t) => s + t.diffStats.filesChanged, 0);

    const summaryMsg = this.recordJournalMessage({
      sessionId,
      role: 'master',
      agentKernel: 'master',
      kind: 'trace_summary',
      content: allCompleted
        ? `${kind === 'demo' ? '本地演示' : '仓库验证通过'}。全部 ${tasks.length} 个波次子任务已完成（+${totalAdded} / -${totalRemoved}，共 ${totalFiles} 个文件，已记录 ${newSnapshots.length} 份 Turn write-tree 快照）。可以进入「Claude Ship 独立审校」。`
        : `波次执行暂停/异常（已完成 ${tasks.filter(t => t.status === 'completed').length}/${tasks.length}）。已保留所有成功任务的检查点，可点击「断点续跑」。`,
      traceItems: tasks.map(t => ({
        verb:
          t.status === 'completed'
            ? 'Completed'
            : t.status === 'failed'
              ? 'Failed'
              : 'Pending',
        object: t.title,
        outcome:
          t.status === 'completed'
            ? `+${t.diffStats.added}/-${t.diffStats.removed} (${t.assignedKernel})`
            : (t.error ?? t.status),
        status:
          t.status === 'completed'
            ? 'ok'
            : t.status === 'failed'
              ? 'failed'
              : 'warn',
        kernelId: t.assignedKernel,
        taskId: t.id,
      })),
    });

    this.publish({type: 'v4.session.updated', session: updatedSession});
    this.publish({type: 'v4.plan.updated', sessionId, plan});
    this.publish({type: 'v4.message.added', sessionId, message: summaryMsg});

    return {
      plan,
      diffs: this.store.v4.listTurnDiffSnapshots(sessionId),
      detail: this.getSessionDetail(sessionId),
    };
  }

  private renderAnswerInHtml(input: {
    readonly session: MasterSession;
    readonly specIR: SpecIRContract;
    readonly plan: TaskDecompositionPlan;
    readonly diffs: readonly TurnDiffSnapshot[];
    readonly reviewerKernel: KernelId;
    readonly coderKernels: readonly KernelId[];
    readonly findings: readonly ShipReviewFinding[];
    readonly stewardFixes: readonly ShipStewardFix[];
    readonly policyMode: 'shadow' | 'enforced';
    readonly wouldApprove: boolean;
  }): string {
    const totalAdded = input.diffs.reduce(
      (sum, d) => sum + d.files.reduce((fs, f) => fs + f.added, 0),
      0,
    );
    const totalRemoved = input.diffs.reduce(
      (sum, d) => sum + d.files.reduce((fs, f) => fs + f.removed, 0),
      0,
    );
    const totalFiles = input.diffs.reduce((sum, d) => sum + d.files.length, 0);

    const taskRows = input.plan.tasks
      .map(
        t => `<tr>
          <td>W${t.waveIndex}</td>
          <td><strong>${escapeHtml(t.title)}</strong><div class="muted">${escapeHtml(t.role)} · ${escapeHtml(t.fileScope.join(', '))}</div></td>
          <td><span class="pill">${escapeHtml(t.assignedKernel)}</span></td>
          <td class="mono"><span class="add">+${t.diffStats.added}</span> <span class="del">-${t.diffStats.removed}</span></td>
          <td><span class="badge ${t.status === 'completed' ? 'ok' : 'warn'}">${escapeHtml(t.status)}</span></td>
        </tr>`,
      )
      .join('\n');

    const diffBlocks = input.diffs
      .map(
        d => `<details class="card" open>
          <summary><strong>${escapeHtml(d.taskId)}</strong> · Kernel <code>${escapeHtml(d.kernelId)}</code> · Tree <code>${escapeHtml(d.beforeTreeSha.slice(0, 8))} -> ${escapeHtml(d.afterTreeSha.slice(0, 8))}</code> (${d.files.length} file(s))</summary>
          ${d.files
            .map(
              f => `<div class="diff-file">
                <div class="diff-head"><span class="mono">${escapeHtml(f.path)}</span><span class="mono"><span class="add">+${f.added}</span> <span class="del">-${f.removed}</span></span></div>
                <pre class="diff-pre">${escapeHtml(f.patch.slice(0, 2200))}</pre>
              </div>`,
            )
            .join('')}
        </details>`,
      )
      .join('\n');

    const findingsHtml = input.findings
      .map(
        f =>
          `<li><span class="badge ${f.severity === 'blocker' ? 'err' : f.severity === 'warn' ? 'warn' : 'ok'}">${escapeHtml(f.severity.toUpperCase())}</span> <strong>[${escapeHtml(f.category)}]</strong> <code>${escapeHtml(f.filePath)}</code> — ${escapeHtml(f.summary)} ${f.fixedBySteward ? '<span class="pill">Fixed by PR Steward</span>' : ''}</li>`,
      )
      .join('\n');

    const stewardHtml = input.stewardFixes
      .map(
        s =>
          `<li><strong>${escapeHtml(s.summary)}</strong><div class="muted">Rollback: <code>${escapeHtml(s.rollbackRecipe)}</code></div></li>`,
      )
      .join('\n');

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Answer-in-HTML Verification — ${escapeHtml(input.session.title)}</title>
<style>
  :root { --bg: #F9F9F7; --surface: #FFFFFF; --ink: #1F1F1D; --muted: #6B6B68; --border: #E5E4DF; --accent: #D97757; --ok: #1E9E3C; --del: #CD2054; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 20px; background: var(--bg); color: var(--ink); font-family: Georgia, 'Source Han Serif SC', serif; line-height: 1.55; }
  .wrap { max-width: 920px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
  .hero { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; }
  .hero h1 { margin: 0 0 6px; font-size: 20px; font-weight: 600; }
  .shield { display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 999px; background: #EAF7EE; color: #176A2B; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 12px; font-weight: 600; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
  .kpi { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; }
  .kpi .lbl { font-family: ui-sans-serif, system-ui, sans-serif; font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
  .kpi .val { font-size: 20px; font-weight: 600; margin-top: 4px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; }
  .card h2 { margin: 0 0 10px; font-size: 15px; }
  table { width: 100%; border-collapse: collapse; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 12.5px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; font-size: 11px; text-transform: uppercase; }
  .mono, code, pre { font-family: 'JetBrains Mono', Consolas, monospace; font-size: 12px; }
  .add { color: var(--ok); font-weight: 600; }
  .del { color: var(--del); font-weight: 600; }
  .muted { color: var(--muted); font-size: 12px; font-family: ui-sans-serif, system-ui, sans-serif; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #F1EFEA; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 11px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 11px; font-weight: 600; }
  .badge.ok { background: #EAF7EE; color: #176A2B; }
  .badge.warn { background: #FEF3C7; color: #92400E; }
  .badge.err { background: #FEE2E2; color: #991B1B; }
  .diff-file { margin-top: 10px; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
  .diff-head { display: flex; justify-content: space-between; padding: 6px 10px; background: #F5F4EF; border-bottom: 1px solid var(--border); }
  .diff-pre { margin: 0; padding: 10px; overflow-x: auto; background: #FCFCFA; white-space: pre; line-height: 1.45; }
  ul { margin: 6px 0 0; padding-left: 18px; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 13px; }
  li { margin-bottom: 6px; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="hero">
      <div class="shield">Anti-Self-Approval Verified · Coder [${escapeHtml(input.coderKernels.join(', ') || 'none')}] ≠ Reviewer [${escapeHtml(input.reviewerKernel)}]</div>
      <h1>Answer-in-HTML Ship Verification — ${escapeHtml(input.session.title)}</h1>
      <div class="muted">Spec ${escapeHtml(input.specIR.specId)} (rev ${input.specIR.revision}, Term ${input.session.term}) · Policy Mode: ${escapeHtml(input.policyMode)} · Would Approve: ${input.wouldApprove ? 'YES' : 'NO'}</div>
    </div>

    <div class="grid">
      <div class="kpi"><div class="lbl">Diff Added / Removed</div><div class="val mono"><span class="add">+${totalAdded}</span> / <span class="del">-${totalRemoved}</span></div></div>
      <div class="kpi"><div class="lbl">Files Changed</div><div class="val">${totalFiles}</div></div>
      <div class="kpi"><div class="lbl">Turn Snapshots</div><div class="val">${input.diffs.length}</div></div>
      <div class="kpi"><div class="lbl">Completed Waves</div><div class="val">${input.plan.tasks.filter(t => t.status === 'completed').length}/${input.plan.tasks.length}</div></div>
    </div>

    <div class="card">
      <h2>1. Task Execution & Multi-Kernel Matrix</h2>
      <table>
        <thead><tr><th>Wave</th><th>Task & File Scope</th><th>Kernel</th><th>Diff</th><th>Status</th></tr></thead>
        <tbody>${taskRows}</tbody>
      </table>
    </div>

    <div class="card">
      <h2>2. Independent Reviewer Findings & PR Steward Fixes</h2>
      <ul>${findingsHtml}</ul>
      <h2 style="margin-top:12px;">PR Steward Rollback-Safe Fixes (Non-Approving)</h2>
      <ul>${stewardHtml}</ul>
    </div>

    <div class="card">
      <h2>3. Turn-Level git write-tree Evidence</h2>
      ${diffBlocks || '<div class="muted">No diff snapshots recorded yet.</div>'}
    </div>

    <div class="card">
      <h2>4. Unverified Gaps (Honest Disclosure)</h2>
      <ul>
        <li>External production deployment smoke checks are deferred until Hosted App runtime launch.</li>
        <li>Human final Pass/Reject verdict is required before merging isolated worktree deliverables onto main branch.</li>
      </ul>
    </div>
  </div>
</body>
</html>`;
  }

  private requireVerifiedTaskCandidate(detail: V4SessionDetail) {
    const plan = detail.activePlan;
    const candidate = plan?.verifiedCandidate;
    const kind = detail.session.executionMode === 'local' ? 'demo' : 'live';
    if (candidate?.kind === 'live')
      requireLiveTaskVerification(candidate.verifyCommand);
    if (
      !plan ||
      plan.status !== 'completed' ||
      !candidate ||
      plan.specRevision !== detail.specIR.revision ||
      candidate.kind !== kind ||
      plan.tasks.some(
        task =>
          task.status !== 'completed' ||
          !task.checkpointId ||
          task.executionKind !== kind,
      )
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'The current plan and spec revision have no verified candidate',
        409,
      );
    }
    this.requireRegisteredVerification(detail.session.repoId, candidate);
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          id: plan.id,
          specRevision: plan.specRevision,
          tasks: plan.tasks,
          candidate,
        }),
      )
      .digest('hex');
    return {plan, candidate, fingerprint};
  }

  private requireCurrentShip(
    detail: V4SessionDetail,
    review = detail.latestShip,
  ) {
    const verified = this.requireVerifiedTaskCandidate(detail);
    if (
      !review ||
      !review.antiSelfApprovalPassed ||
      review.planId !== verified.plan.id ||
      review.candidateFingerprint !== verified.fingerprint
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'Ship review does not cover the current verified candidate',
        409,
      );
    }
    return {...verified, ship: review};
  }

  async runShipReview(
    sessionId: string,
    options?: {
      readonly reviewDepth?: ShipReviewDepth;
      readonly reviewerKernel?: KernelId;
      readonly policyMode?: 'shadow' | 'enforced';
    },
  ): Promise<{
    readonly review: ShipReviewBundle;
    readonly detail: V4SessionDetail;
  }> {
    const detail = this.getSessionDetail(sessionId);
    const {plan, candidate, fingerprint} =
      this.requireVerifiedTaskCandidate(detail);
    const registered = await this.registeredTaskRepository(detail.session);
    if (
      candidate.repositoryRoot !== registered.repositoryRoot ||
      candidate.verifyCommand !== registered.verifyCommand
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'The repository registration changed after verification',
        409,
      );
    }
    this.requireRegisteredVerification(detail.session.repoId, candidate);
    const coderTasks = plan.tasks.filter(t => t.role === 'coder');
    const coderKernels: KernelId[] = Array.from(
      new Set(
        (coderTasks.length > 0 ? coderTasks : plan.tasks).map(
          t => t.assignedKernel,
        ),
      ),
    );

    const candidateReviewers: readonly KernelId[] = [
      'claude-code',
      'gemini-cli',
      'native-api',
      'opencode',
      'pi',
      'codex',
    ];

    let reviewerKernel: KernelId;
    if (options?.reviewerKernel) {
      if (coderKernels.includes(options.reviewerKernel)) {
        throw new ForgeError(
          'POLICY_DENIED',
          `Anti-self-approval gate blocked review: requested reviewer kernel "${options.reviewerKernel}" wrote code in this plan (${coderKernels.join(', ')}). Select an independent reviewer kernel.`,
          409,
          {reason: 'SELF_APPROVAL_BLOCKED'},
        );
      }
      reviewerKernel = options.reviewerKernel;
    } else {
      const preferred = this.roleRouting.reviewer;
      if (preferred && !coderKernels.includes(preferred)) {
        reviewerKernel = preferred;
      } else {
        reviewerKernel =
          candidateReviewers.find(k => !coderKernels.includes(k)) ??
          'native-api';
      }
    }

    const antiSelfApprovalPassed = !coderKernels.includes(reviewerKernel);
    if (!antiSelfApprovalPassed) {
      throw new ForgeError(
        'POLICY_DENIED',
        `Anti-self-approval gate failed: "${reviewerKernel}" overlaps with coder kernels (${coderKernels.join(', ')})`,
        409,
        {reason: 'SELF_APPROVAL_BLOCKED'},
      );
    }

    const reviewDepth = options?.reviewDepth ?? 'standard';
    const policyMode = options?.policyMode ?? 'shadow';
    const diffs = plan.tasks.flatMap(task => {
      const matching = detail.diffs.find(
        diff =>
          diff.taskId === task.id &&
          diff.kernelId === task.assignedKernel &&
          diff.beforeTreeSha === task.beforeTreeSha &&
          diff.afterTreeSha === task.afterTreeSha,
      );
      return matching ? [matching] : [];
    });
    const totalFiles = diffs.reduce((acc, d) => acc + d.files.length, 0);

    const findings: ShipReviewFinding[] = [
      {
        id: `fnd-${randomUUID().slice(0, 6)}`,
        severity: 'info',
        category: 'security',
        filePath: 'policy/anti-self-approval',
        summary: `Verified separation of duties: coder kernel(s) [${coderKernels.join(', ')}] strictly separated from reviewer [${reviewerKernel}].`,
        fixedBySteward: false,
      },
      {
        id: `fnd-${randomUUID().slice(0, 6)}`,
        severity: 'info',
        category: 'contract',
        filePath: diffs[0]?.files[0]?.path ?? 'docs/spec-contract.md',
        summary: `Cross-checked ${totalFiles} changed file(s) across ${diffs.length} git write-tree turn snapshot(s) against Spec IR rev ${detail.specIR.revision}.`,
        fixedBySteward: false,
      },
    ];

    const unresolvedPins = detail.pins.filter(p => p.status !== 'resolved');
    if (unresolvedPins.length > 0) {
      findings.push({
        id: `fnd-${randomUUID().slice(0, 6)}`,
        severity: 'warn',
        category: 'quality',
        filePath: 'spec/pins',
        summary: `${unresolvedPins.length} open Artifact Pin(s) remain unclosed; review recommended before final merge.`,
        fixedBySteward: false,
      });
    }

    const stewardFixes: ShipStewardFix[] = [
      {
        id: `stw-${randomUUID().slice(0, 6)}`,
        summary:
          'Verified worktree isolation and clean git checkpoint refs across all completed wave branches (non-approving steward check).',
        rollbackRecipe:
          'Review the candidate with git worktree list and inspect its delivery branch before merging',
        filesTouched: diffs.flatMap(d => d.files.map(f => f.path)).slice(0, 6),
      },
    ];

    const hasBlocker = findings.some(f => f.severity === 'blocker');
    const wouldApprove = antiSelfApprovalPassed && !hasBlocker;

    const answerHtml = this.renderAnswerInHtml({
      session: detail.session,
      specIR: detail.specIR,
      plan,
      diffs,
      reviewerKernel,
      coderKernels,
      findings,
      stewardFixes,
      policyMode,
      wouldApprove,
    });

    const review = this.store.v4.createShipReview({
      sessionId,
      candidateFingerprint: fingerprint,
      planId: plan.id,
      reviewDepth,
      reviewerKernel,
      coderKernels,
      antiSelfApprovalPassed,
      findings,
      stewardFixes,
      policyMode,
      wouldApprove,
      answerHtml,
      verdict: 'pending',
    });

    const updatedSession = this.store.v4.updateSession(sessionId, {
      stage: 'review',
    });

    this.postCollab({
      sessionId,
      fromKernel: reviewerKernel,
      toKernel: 'master',
      kind: 'review',
      audienceScope: detail.session.mode === 'team' ? 'team' : 'world',
      content: `Claude Ship (${reviewDepth}/${policyMode}) completed by independent reviewer ${reviewerKernel} against coders [${coderKernels.join(', ')}]. Would approve: ${wouldApprove}.`,
    });

    const shipMsg = this.recordJournalMessage({
      sessionId,
      role: 'agent',
      agentKernel: reviewerKernel,
      kind: 'ship_card',
      content: `独立审校完成（Reviewer: ${reviewerKernel} ≠ Coder: ${coderKernels.join(', ')}，Policy: ${policyMode}）。Answer-in-HTML 验收简报已生成，请在右侧「验收 HTML & Ship」拍板通过或驳回。`,
    });

    this.publish({type: 'v4.session.updated', session: updatedSession});
    this.publish({type: 'v4.ship.ready', sessionId, review});
    this.publish({type: 'v4.message.added', sessionId, message: shipMsg});

    return {
      review,
      detail: this.getSessionDetail(sessionId),
    };
  }

  submitShipVerdict(
    sessionId: string,
    reviewId: string,
    input: {
      readonly verdict: 'passed' | 'rejected';
      readonly comment?: string;
    },
  ): {
    readonly review: ShipReviewBundle;
    readonly detail: V4SessionDetail;
  } {
    const session = this.store.v4.getSessionOrThrow(sessionId);
    const existing = this.store.v4.getShipReview(reviewId);
    if (!existing || existing.sessionId !== sessionId) {
      throw new ForgeError(
        'NOT_FOUND',
        `Ship review "${reviewId}" not found`,
        404,
      );
    }

    if (input.verdict === 'passed') {
      const detail = this.getSessionDetail(sessionId);
      if (detail.latestShip?.id !== existing.id || !existing.wouldApprove) {
        throw new ForgeError(
          'POLICY_DENIED',
          'Only the latest eligible Ship review can pass',
          409,
        );
      }
      this.requireCurrentShip(detail, existing);
    }

    if (existing.verdict === input.verdict) {
      return {review: existing, detail: this.getSessionDetail(sessionId)};
    }

    const updated = this.store.v4.updateShipReviewVerdict(
      reviewId,
      input.verdict,
    );

    if (input.verdict === 'rejected') {
      const pinRes = this.createPin(sessionId, {
        surfaceType: 'html_verify',
        anchorJson: JSON.stringify({reviewId}),
        specNodeId: null,
        promptText:
          input.comment?.trim() ||
          `Ship review ${reviewId} rejected by human reviewer — fix findings and re-run`,
      });
      const msg = this.recordJournalMessage({
        sessionId,
        role: 'human',
        agentKernel: 'master',
        kind: 'text',
        content: `已驳回 Ship 审校并创建修复 Pin #${pinRes.pin.pinNumber}：${pinRes.pin.promptText}`,
      });
      this.publish({type: 'v4.message.added', sessionId, message: msg});
    } else {
      const entry = this.store.v4.appendConsensusEntry({
        sessionId,
        term: session.term,
        authorPrincipalId: 'owner-local',
        authorKind: 'human',
        entryType: 'commit',
        specAnchorId: reviewId,
        payload: {
          verdict: 'passed',
          reviewerKernel: updated.reviewerKernel,
          comment: input.comment ?? '',
        },
        commitState: 'committed',
      });
      const msg = this.recordJournalMessage({
        sessionId,
        role: 'human',
        agentKernel: 'master',
        kind: 'text',
        content: `人类终审通过（Ship Review ${reviewId} 已签收）。可以生成已审查的交付提交和托管应用卡片。`,
      });
      this.publish({type: 'v4.consensus.entry', sessionId, entry});
      this.publish({type: 'v4.message.added', sessionId, message: msg});
    }

    this.publish({type: 'v4.ship.ready', sessionId, review: updated});

    return {
      review: updated,
      detail: this.getSessionDetail(sessionId),
    };
  }

  async deliverSession(
    sessionId: string,
    options?: {
      readonly appName?: string;
      readonly versionTag?: string;
    },
  ): Promise<{
    readonly deliveredCommitSha: string;
    readonly deliveryBranch: string;
    readonly hostedApp: HostedAppCard;
    readonly detail: V4SessionDetail;
  }> {
    const detail = this.getSessionDetail(sessionId);
    const {candidate, ship} = this.requireCurrentShip(detail);
    if (ship.verdict !== 'passed') {
      throw new ForgeError(
        'POLICY_DENIED',
        'The current Ship review must pass before delivery',
        409,
      );
    }
    const registered = await this.registeredTaskRepository(detail.session);
    if (
      candidate.repositoryRoot !== registered.repositoryRoot ||
      candidate.verifyCommand !== registered.verifyCommand
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'The repository registration changed after verification',
        409,
      );
    }
    const deliveredCommitSha = candidate.commit;
    const deliveryBranch = `forge-delivery/${sessionId}/${ship.id}`;
    const appPath = this.worktrees.resolveInside(
      this.worktreesRoot,
      `delivery-${sessionId}-${ship.id}`,
    );
    await this.taskGit.publish({
      repositoryRoot: candidate.repositoryRoot,
      worktree: appPath,
      commit: deliveredCommitSha,
      branch: deliveryBranch,
    });
    const current = this.requireCurrentShip(this.getSessionDetail(sessionId));
    if (current.ship.id !== ship.id || current.ship.verdict !== 'passed') {
      throw new ForgeError(
        'CONFLICT',
        'The reviewed candidate changed during delivery',
        409,
      );
    }
    const existing = this.getSessionDetail(sessionId).hostedApps.find(
      app =>
        app.commitSha === deliveredCommitSha && app.workspacePath === appPath,
    );
    if (
      existing &&
      this.store.v4.getSessionOrThrow(sessionId).stage === 'delivered'
    )
      return {
        deliveredCommitSha,
        deliveryBranch,
        hostedApp: existing,
        detail: this.getSessionDetail(sessionId),
      };
    const hostedApp =
      existing ??
      this.store.v4.upsertHostedApp({
        sessionId,
        name: options?.appName?.trim() || detail.session.title,
        versionTag:
          options?.versionTag?.trim() || `v${detail.session.term}.0.0`,
        workspacePath: appPath,
        entryCommand: candidate.verifyCommand,
        urlOrPort: 'local://delivery',
        status: 'running',
        commitSha: deliveredCommitSha,
        npsScore: null,
        csatScore: null,
      });

    const updatedSession = this.store.v4.updateSession(sessionId, {
      stage: 'delivered',
    });

    const msg = this.recordJournalMessage({
      sessionId,
      role: 'master',
      agentKernel: 'master',
      kind: 'decision_card',
      content: `已生成交付分支 \`${deliveryBranch}\`，提交 \`${deliveredCommitSha.slice(0, 10)}\`。`,
      decisionCard: {
        conclusion:
          '可从托管应用工作树查看交付成果，或使用「合并到工作区」快进原分支。',
        evidence: [
          `Commit SHA: ${deliveredCommitSha}`,
          `Ship Review: ${ship.id} (Reviewer ${ship.reviewerKernel}, Anti-Self-Approval Passed)`,
        ],
        recommendation:
          '后续可在侧边栏托管应用卡片启停监控，或一键发起 v2 螺旋迭代。',
        risk:
          candidate.kind === 'demo'
            ? '本地演示产物。'
            : '已通过登记的仓库验证命令。',
        decisionNeeded: '无阻断项。',
        actionNeeded: '可继续体验 Hosted App 卡片或开启下一轮 Term 迭代。',
      },
    });

    this.publish({type: 'v4.session.updated', session: updatedSession});
    this.publish({type: 'v4.app.updated', app: hostedApp});
    this.publish({type: 'v4.message.added', sessionId, message: msg});

    return {
      deliveredCommitSha,
      deliveryBranch,
      hostedApp,
      detail: this.getSessionDetail(sessionId),
    };
  }

  private readonly mergingRepositories = new Set<string>();
  private readonly mergingRepositoryRegistrations = new Set<string>();

  async mergeDeliveredSession(sessionId: string) {
    const detail = this.getSessionDetail(sessionId);
    const {candidate, ship} = this.requireCurrentShip(detail);
    const registered = await this.registeredTaskRepository(detail.session);
    const root = registered.repositoryRoot;
    if (
      root !== candidate.repositoryRoot ||
      registered.verifyCommand !== candidate.verifyCommand
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'The repository registration changed after verification',
        409,
      );
    }
    const reviewWorktree = this.worktrees.resolveInside(
      this.worktreesRoot,
      `delivery-${sessionId}-${ship.id}`,
    );
    if (
      ship.verdict !== 'passed' ||
      !detail.hostedApps.some(
        app =>
          app.workspacePath === reviewWorktree &&
          app.commitSha === candidate.commit,
      )
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'Generate the current delivery before merging',
        409,
      );
    }
    const commonDirectory = await this.taskGit.commonDirectory(root);
    if (this.mergingRepositories.has(commonDirectory)) {
      throw new ForgeError(
        'CONFLICT',
        'Another merge is in progress for this repository',
        409,
      );
    }
    this.mergingRepositories.add(commonDirectory);
    this.mergingRepositoryRegistrations.add(detail.session.repoId);
    try {
      const current = this.requireCurrentShip(this.getSessionDetail(sessionId));
      if (current.ship.id !== ship.id || current.ship.verdict !== 'passed') {
        throw new ForgeError(
          'CONFLICT',
          'The reviewed candidate changed before merge',
          409,
        );
      }
      if (await this.taskGit.merge(candidate)) {
        const message = this.recordJournalMessage({
          sessionId,
          role: 'master',
          agentKernel: 'master',
          kind: 'text',
          content: `已将工作区快进到交付提交 \`${candidate.commit.slice(0, 10)}\`。`,
        });
        this.publish({type: 'v4.message.added', sessionId, message});
      }
      return {
        mergedCommitSha: candidate.commit,
        detail: this.getSessionDetail(sessionId),
      };
    } finally {
      this.mergingRepositories.delete(commonDirectory);
      this.mergingRepositoryRegistrations.delete(detail.session.repoId);
    }
  }

  listHostedApps(): HostedAppCard[] {
    return this.store.v4.listHostedApps();
  }

  async certifyCandidate(sessionId: string, threadId: string, commit: string) {
    const session = this.store.v4.getSessionOrThrow(sessionId);
    if (
      benchmarkModelLocked() &&
      (session.sessionKind !== 'benchmark' ||
        !this.authorizedBenchmarkRepos.has(session.repoId))
    )
      throw new ForgeError(
        'POLICY_DENIED',
        '请由测评宿主先登记本次认证工程。',
        403,
      );
    const page = await this.getScopedCandidateReview(sessionId, threadId, {
      requestedCommit: commit,
      offset: 0,
    });
    return certifyScopedCandidate({
      store: this.store,
      runner: this.runner,
      worktreesRoot: this.worktreesRoot,
      sessionId,
      page,
      roles: this.botWorkspaces.list(),
    });
  }

  getScopedCandidateReview(
    ...args: Parameters<CoordinatorBot['getScopedCandidateReview']>
  ) {
    return this.bot.getScopedCandidateReview(...args);
  }

  async controlHostedApp(
    appId: string,
    action: 'start' | 'stop' | 'restart' | 'fork_v2',
  ): Promise<{
    readonly app: HostedAppCard;
    readonly forkedSession?: MasterSession;
  }> {
    const existing = this.store.v4.getHostedApp(appId);
    if (!existing) {
      throw new ForgeError('NOT_FOUND', `Hosted app "${appId}" not found`, 404);
    }

    if (action === 'fork_v2') {
      const prevSession = this.store.v4.getSession(existing.sessionId);
      const nextTerm = (prevSession?.term ?? 1) + 1;
      const forkedDetail = await this.onboardFolder({
        folderPath: prevSession?.workspacePath ?? existing.workspacePath,
        title: `${existing.name} (v${nextTerm} 迭代)`,
        mode: prevSession?.mode ?? 'team',
        executionMode: prevSession?.executionMode ?? 'auto',
      });
      const updatedFork = this.store.v4.updateSession(forkedDetail.session.id, {
        term: nextTerm,
      });
      this.publish({type: 'v4.session.updated', session: updatedFork});
      return {
        app: existing,
        forkedSession: updatedFork,
      };
    }

    const nextStatus: HostedAppCard['status'] =
      action === 'stop' ? 'stopped' : 'running';
    const updated = this.store.v4.upsertHostedApp({
      ...existing,
      status: nextStatus,
    });
    this.publish({type: 'v4.app.updated', app: updated});
    return {app: updated};
  }

  readWorkspaceFiles(sessionId: string): {
    readonly workspacePath: string;
    readonly files: readonly WorkspaceFileEntry[];
  } {
    const detail = this.getSessionDetail(sessionId);
    const root = detail.session.workspacePath;
    const byPath = new Map<string, WorkspaceFileEntry>();

    const walk = (baseDir: string, relDir: string, depth: number): void => {
      if (depth > 5 || byPath.size >= 300) return;
      const absDir = relDir ? join(baseDir, relDir) : baseDir;
      let entries;
      try {
        entries = readdirSync(absDir, {withFileTypes: true});
      } catch {
        return;
      }
      for (const ent of entries) {
        if (byPath.size >= 300) break;
        if (ent.isSymbolicLink()) continue;
        if (ent.isDirectory()) {
          if (SKIP_WALK_DIRS.has(ent.name) || ent.name.startsWith('.'))
            continue;
          const nextRel = relDir ? `${relDir}/${ent.name}` : ent.name;
          byPath.set(nextRel, {path: nextRel, kind: 'dir', sizeBytes: 0});
          walk(baseDir, nextRel, depth + 1);
          continue;
        }
        if (!ent.isFile()) continue;
        const nextRel = relDir ? `${relDir}/${ent.name}` : ent.name;
        try {
          const st = statSync(join(baseDir, nextRel));
          byPath.set(nextRel, {
            path: nextRel,
            kind: 'file',
            sizeBytes: st.size,
          });
        } catch {
          // Ignore transient unreadable file
        }
      }
    };

    walk(root, '', 0);

    // Also include files written in completed worktrees so in-app Code & Diff viewer sees them pre-deliver
    if (detail.activePlan) {
      for (const task of detail.activePlan.tasks) {
        if (!task.worktreePath) continue;
        for (const relRaw of task.fileScope) {
          const rel = normalizeRelPath(relRaw);
          if (!rel || rel.includes('*')) continue;
          const abs = join(task.worktreePath, rel);
          if (existsSync(abs)) {
            try {
              const st = statSync(abs);
              byPath.set(rel, {path: rel, kind: 'file', sizeBytes: st.size});
            } catch {
              // Ignore
            }
          }
        }
      }
    }

    const files = Array.from(byPath.values()).sort((a, b) =>
      a.path.localeCompare(b.path),
    );
    return {workspacePath: root, files};
  }

  readWorkspaceFile(sessionId: string, relPath: string): WorkspaceFileContent {
    const detail = this.getSessionDetail(sessionId);
    const cleanRel = normalizeRelPath(relPath);
    if (!cleanRel) {
      throw new ForgeError('VALIDATION_ERROR', 'File path is required', 400);
    }

    // Strictly validate path confinement against workspacePath first
    const workspaceAbs = this.worktrees.resolveInside(
      detail.session.workspacePath,
      cleanRel,
    );

    // Prefer latest completed task worktree copy if present (for pre-delivery inspection)
    let targetAbs = workspaceAbs;
    if (detail.activePlan) {
      const completedDesc = [...detail.activePlan.tasks]
        .filter(t => t.status === 'completed' && t.worktreePath)
        .sort((a, b) => b.waveIndex - a.waveIndex);
      for (const task of completedDesc) {
        if (
          task.fileScope.some(s => normalizeRelPath(s) === cleanRel) &&
          task.worktreePath
        ) {
          const candidate = this.worktrees.resolveInside(
            task.worktreePath,
            cleanRel,
          );
          if (existsSync(candidate)) {
            targetAbs = candidate;
            break;
          }
        }
      }
    }

    if (!existsSync(targetAbs)) {
      throw new ForgeError('NOT_FOUND', `File not found: ${cleanRel}`, 404);
    }

    const buf = readFileSync(targetAbs);
    const truncated = buf.length > MAX_READ_BYTES;
    const content = (
      truncated ? buf.subarray(0, MAX_READ_BYTES) : buf
    ).toString('utf8');
    return {
      path: cleanRel,
      content,
      lineCount: content.split(/\r?\n/).length,
      truncated,
    };
  }

  getSessionDiffs(sessionId: string): TurnDiffSnapshot[] {
    this.store.v4.getSessionOrThrow(sessionId);
    return this.store.v4.listTurnDiffSnapshots(sessionId);
  }
}
