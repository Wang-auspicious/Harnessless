import {currentRepository} from '../persistence/project-identity.ts';
import {currentReviewScreens} from './visual-run.ts';
import {resumeChiefThreadQueue} from './chief-thread-tools.ts';
import {projectSessionPlan} from '../session/session-plan-projection.ts';
import {acceptanceEvidence} from '../verification/change-digest-builder.ts';
import type {CliPermissionMode} from '../../shared/cli-permission-mode.ts';
import {
  formatProjectSessionId,
  formatSessionId,
} from '../../shared/session-id-prefixes.ts';
import {
  listLiveDeliveries,
  readLiveDelivery,
} from '../orchestration/delivery-history.ts';
import {certifyScopedCandidate} from '../verification/candidate-certification.ts';
import {RunAcceptance} from '../verification/testing/run-acceptance.ts';
import type {ProductGuestBackend} from '../orchestration/product-guest-backend.ts';
import type {HindsightEngine} from '../memory/hindsight-engine.ts';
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

import {
  listWorkspaceChanges,
  readWorkspaceChangePatch,
} from '../git/live-workspace-diff.ts';
import {createHash, randomUUID} from 'node:crypto';
import {
  realpathSync,
  lstatSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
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
import {listChannelHistoryMarkers} from './channel-history.ts';
import {BOT_INBOX_SESSION_ID} from '../../shared/bot-chat.ts';
import {botHomeRoomId} from '../../shared/bot-group.ts';
import {
  applyTaskMutation,
  decomposeSpecToTasks,
  DEFAULT_ROLE_ROUTING,
} from '../core/task-decomposer.ts';
import type {
  IGitWorktreeManager,
  ISandboxProcessRunner,
} from '../verification/sandbox/contracts.ts';
import {
  detectRepoVerifyCommand,
  scanRepositoriesForProbe,
  suggestRepositoryVerificationCommands,
} from '../git/repo-scanner.ts';
import {parseCommandChain} from '../verification/sandbox/command-chain.ts';
import {ForgeError} from '../../shared/errors.ts';
import {isConfiguredVerifyCommand} from '../../shared/repository-verification.ts';
import {benchmarkModelLocked} from '../providers/benchmark-model-lock.ts';
import {SuperAgentHub} from './superagent-hub.ts';
import {CoordinatorBot} from './coordinator-bot.ts';
import {WorkspaceSuiteEngine} from '../orchestration/workspace-suite-engine.ts';
import {
  isDemoWorkspacePath,
  workspacePathKey,
} from '../persistence/workspace-path.ts';
import type {CodebaseProbeReport} from '../../shared/runtime-domain-types.ts';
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
  HostedAppCard,
  KernelId,
  MasterChatMessage,
  MasterExecutionMode,
  MasterSession,
  MasterSessionMode,
  NativeKernelCard,
  NativeRuntimeBridge,
  ProjectVerificationConfig,
  SpecIRContract,
  SpecIRModule,
  TaskDecompositionPlan,
  TaskMutation,
  TaskNodeRole,
  TraceSummaryItem,
  TurnDiffSnapshot,
  V4BootstrapPayload,
  V4SessionDetail,
  V4SseEvent,
  WorkspaceFileContent,
  WorkspaceFileEntry,
} from '../../shared/v4-types.ts';
import {ForgeStore} from '../persistence/database.ts';
import {
  discoverLocalClis,
  invokeLocalCli,
} from '../providers/local-cli-discovery.ts';
import {ModelGatewayEngine} from '../providers/model-gateway.ts';
import {RequirementsCollabEngine} from '../spec-workflow/requirements-collab.ts';
import {buildJournalItemKey} from '../../shared/session-journal-types.ts';
import {UpstreamCommandHub} from '../orchestration/command-hub.ts';
import {TaskGitCandidate} from '../git/task-git-candidate.ts';
import {OrchestrationStore} from '../orchestration/index.ts';
import {executionBudget} from '../orchestration/execution-topology-router.ts';

export interface MasterAgentEngineOptions {
  readonly guestBackend?: ProductGuestBackend;
  readonly hindsight?: HindsightEngine;
  readonly store: ForgeStore;
  readonly orchestration?: OrchestrationStore;
  readonly worktrees: IGitWorktreeManager;
  readonly runner: ISandboxProcessRunner;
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
      '请先在「实机验收 → 工程验收命令」登记实际的测试或构建命令，然后重新执行任务计划。',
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
    kanoSummary: [],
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
  private readonly worktreesRoot: string;
  readonly dataDir: string;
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
  readonly chiefHeartbeat: HeartbeatWatchdog;
  readonly suiteEngine: WorkspaceSuiteEngine;
  readonly mediaStore: LocalMediaStore;
  readonly backgroundTasks: BackgroundTaskRegistry;

  async withWorkspaceSuite<T>(
    _sessionId: string | null,
    run: (store: ForgeStore, engine: WorkspaceSuiteEngine) => Promise<T>,
  ): Promise<T> {
    return run(this.store, this.suiteEngine);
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
        onNodePassed: () => {
          this.store.suite.onDecisionChanged?.();
          void resumeChiefThreadQueue({
            master: this,
            store: this.store,
            runner: options.runner,
            worktrees: options.worktrees,
            dataDir: this.dataDir,
          }).catch(() => undefined);
        },
        getOrchestration: () => this.orchestration,
        getTaskAdapter: () => ({
          listTasks: () => this.store.suite.listTasks(),
          createTask: input => this.suiteEngine.createTask(input),
          refreshTask: (id, input) =>
            this.suiteEngine.refreshSpecTask(id, input),
        }),
      },
    );
    this.publish = event => {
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
      resolveScreens: (binding, workspace, reviewer) => {
        const current = currentReviewScreens(
          this.store,
          id => this.specWorkflows.getWorkflow(id),
          binding,
          workspace,
          reviewer,
        );
        if (current.source.gateId !== binding.gateId)
          throw Error('The browser check changed during review.');
        return current.images;
      },
      budget: executionBudget(this.store),
      onDispatchStarted: id => this.orchestration.markDispatchStarted(id),
      dataDir: this.dataDir,
      botWorkspaces: this.botWorkspaces,
      gateway: this.gateway,
      journalStore: this.sessionRunner.journalStore,
      turnMachine: this.sessionRunner.turnMachine,
      persistentPool: this.sessionRunner.persistentPool,
      getInheritExternalMcp: () => this.store.v4.getInheritExternalMcpSetting(),
      publish: event => this.publish(event as V4SseEvent),
      getBotActiveWorkSummary: botId => {
        const workspaces = this.store.v4.listWorkspaceSessions().filter(s => {
          const repo = this.store.getRepository(s.repoId);
          return repo && currentRepository(this.store, repo);
        });
        const rows = this.store.db
          .prepare(
            `SELECT COALESCE(NULLIF(trim(m.custom_title), ''), t.title) AS title,
                    t.status, t.model_label, t.worktree_path
             FROM v4_visible_chief_threads t
             JOIN v4_master_sessions s ON s.id=t.session_id AND s.session_kind='workspace'
             LEFT JOIN v4_thread_user_meta m ON m.thread_id=t.id
             WHERE t.bot_id=? AND t.status<>'archived'
               AND (t.repo_id IN (SELECT value FROM json_each(?))
                    OR (t.repo_id='' AND t.source_session_id=?))
               AND NOT EXISTS (SELECT 1 FROM v4_removed_conversations
                               WHERE session_id IN (t.session_id,t.source_session_id))
               AND COALESCE(m.archived, EXISTS(
                 SELECT 1 FROM v4_rewound_threads WHERE thread_id=t.id
               ))=0
             ORDER BY t.updated_at DESC, t.id LIMIT 8`,
          )
          .all(
            botId,
            JSON.stringify(workspaces.map(s => s.repoId)),
            botHomeRoomId(botId),
          ) as Array<{
          title: string;
          status: string;
          model_label: string;
          worktree_path: string;
        }>;
        const lines: string[] = [];
        if (rows.length > 0) {
          lines.push('### 当前关联工作树线程（实时计算，不写入 MEMORY.md）');
          for (const r of rows) {
            const folder = r.worktree_path
              .split(/[\\/]/)
              .filter(Boolean)
              .at(-1);
            lines.push(
              `- [${r.status}] ${r.title}${folder ? ` @ ${folder}` : ''}${r.model_label ? ` (${r.model_label})` : ''}`,
            );
          }
        }
        if (workspaces.length > 0) {
          lines.push('### 可调度项目工作区');
          for (const s of workspaces.slice(0, 8)) {
            lines.push(`- ${s.projectName || s.title} (${s.workspacePath})`);
          }
        }
        return lines.join('\n');
      },
      homeHostTools: [
        ...this.chiefTools.definitions
          .filter(def =>
            [
              'workspace_list_projects',
              'workspace_probe_repo',
              'bot_list',
              'bot_wake',
              'bot_message',
              'group_convene',
              'group_message',
              'thread_spawn',
              'thread_steer',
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
        callId,
        signal,
        publishModelApproval,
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
              '仅管家主控官可发起全组正交评审。',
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
            pendingAnnotations: this.specWorkflows.annotationBlockers(updated),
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
          callId: callId ?? `bot-home-${randomUUID()}`,
          botId,
          readOnly: false,
          signal,
          publishModelApproval,
          authorizedRepoIds: this.store.v4
            .listWorkspaceSessions()
            .map(s => s.repoId)
            .filter((r): r is string => Boolean(r)),
        });
      },
    });
    this.specWorkflows = new SpecWorkflowService({
      getEngineeringTask: id => this.store.suite.getTask(id),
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
      botWorkspaces: this.botWorkspaces,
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
      {
        checkReadiness: (workspacePath, changeId, taskId) =>
          this.specWorkflows.checkDispatchReadiness(
            workspacePath,
            changeId,
            taskId,
          ),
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
    const legacySessionId = `v4s-${key}`;
    if (this.store.v4.getSession(legacySessionId))
      return this.getSessionDetail(legacySessionId);
    const sessionId = formatSessionId(key);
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
    if (!existsSync(join(absPath, '.git')) && readdirSync(absPath).length > 0) {
      const tracked = await this.runner.run({
        executable: 'git',
        args: ['ls-files', '--error-unmatch', '--', '.'],
        cwd: absPath,
        timeoutMs: 5000,
      });
      if (tracked.exitCode === 0 && tracked.stdout.trim())
        absPath = await this.taskGit.root(absPath);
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
      await this.worktrees.ensureGitRepoInitialized(
        absPath,
        'harnessless/bootstrap',
      );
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
      .find(
        r =>
          workspacePathKey(r.localPath) === normalizedRoot &&
          currentRepository(this.store, r),
      );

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
    this.store.v4.updateSession(session.id, {crPassed: true});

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
    this.sessionRunner.turnMachine.interruptSession(
      sessionId,
      'Conversation removed',
    );
    this.sessionRunner.refreshRestoredPrompts();
    this.store.suite.onDecisionChanged?.();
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
      .filter(
        repo =>
          workspacePathKey(repo.localPath) === root &&
          (repo.id === repoId ||
            (currentRepository(this.store, repository) &&
              currentRepository(this.store, repo))),
      )
      .map(repo => repo.id);
    const removed = this.store.atomic(() => {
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
    for (const id of removed)
      this.sessionRunner.turnMachine.interruptSession(id, 'Project removed');
    this.sessionRunner.refreshRestoredPrompts();
    this.store.suite.onDecisionChanged?.();
    return removed;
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
    await this.sessionRunner.persistentPool.applyPermissionModeByPrefix(
      sessionId,
      permissionMode,
    );
    this.publish({type: 'v4.session.updated', session: updated});
    return updated;
  }

  async updateThreadPermissionMode(
    threadId: string,
    permissionMode: CliPermissionMode,
  ): Promise<{readonly appliedLive: number; readonly invalidated: number}> {
    return await this.sessionRunner.persistentPool.applyPermissionModeByPrefix(
      threadId,
      permissionMode,
    );
  }

  createProjectConversation(
    repoId: string,
    language: 'en' | 'zh-CN',
  ): V4SessionDetail {
    const repo = this.store.getRepository(repoId);
    if (
      !repo ||
      isDemoWorkspacePath(repo.localPath) ||
      !currentRepository(this.store, repo)
    ) {
      throw new ForgeError('NOT_FOUND', 'Project not found.', 404);
    }
    const session = this.store.atomic(() => {
      const created = this.store.v4.createSession({
        id: formatProjectSessionId(randomUUID()),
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

  private projectPlanTasks(plan: TaskDecompositionPlan): void {
    const {sessionId} = plan;
    const find = this.store.db.prepare(
      'SELECT record_id FROM v4_suite_projection_state WHERE source_key=?',
    );
    const save = this.store.db.prepare(
      'INSERT INTO v4_suite_projection_state (source_key,session_id,revision,record_id) VALUES (?,?,?,?)',
    );
    for (const task of plan.tasks) {
      const key = `wbs/${sessionId}/${plan.id}/${task.id}`;
      if (find.get(key)) {
        continue;
      }
      const created = this.suiteEngine.createTask({
        sessionId,
        title: task.title,
        description: task.description,
        assigneeName: task.assignedKernel,
        linkedEntityType: 'plan',
        linkedEntityId: task.id,
        linkedEntityLabel: task.role,
        proposedPaths: task.fileScope,
      });
      save.run(key, sessionId, String(plan.specRevision), created.id);
    }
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
      const plan = detail.activePlan;
      this.store.atomic(() => this.projectPlanTasks(plan));
      return {plan, detail};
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

      this.projectPlanTasks(plan);
      const updatedSession = this.store.v4.updateSession(sessionId, {
        stage: 'tasks',
        activePlanId: plan.id,
      });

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
      /[\r\n\0]/.test(command)
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Enter one command or a chain joined with &&, up to 512 characters',
        400,
      );
    }
    parseCommandChain(command);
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
    const approved = this.store.db
      .prepare(
        "SELECT a.id FROM orch_quality_attempts a JOIN orch_quality_decisions d ON d.evidence_id=a.id JOIN orch_tasks t ON t.id=a.task_id JOIN orch_runs r ON r.id=t.run_id WHERE r.session_id=? AND json_extract(d.decision_json,'$.action')='approve' AND t.status='completed' AND a.rowid=(SELECT MAX(rowid) FROM orch_quality_attempts WHERE task_id=t.id)",
      )
      .all(detail.session.id);
    this.specWorkflows.checkRequiredDelivery(
      candidate.repositoryRoot,
      candidate.commit,
      new Set(approved.map(a => String(a.id))),
    );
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

  async mergeDeliveredSession(sessionId: string, changeId?: string | null) {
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
      const evidence = acceptanceEvidence(
        root,
        changeId,
        this.store.v4.listPins(sessionId),
      );
      if (!evidence.changeId && evidence.changeIds.length > 1) {
        throw new ForgeError('CONFLICT', '请先选择要验收的变更包。', 409);
      }
      const plan = projectSessionPlan(this.store, sessionId, {
        workspacePath: root,
        journalStore: this.sessionRunner.journalStore,
      });
      if (
        plan.changeId === evidence.changeId &&
        plan.phases.some(p =>
          p.tasks.some(
            t =>
              t.acceptance &&
              t.acceptance.state !== 'passed' &&
              t.acceptance.state !== 'held',
          ),
        )
      ) {
        throw new ForgeError(
          'CONFLICT',
          '尚有节点未通过独立验收，不能交付。',
          409,
        );
      }
      if (evidence.openBlockers.length || !evidence.annotationGate.ok) {
        throw new ForgeError('CONFLICT', '仍有未解决的验收阻断项。', 409);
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

  getLiveWorkspaceDiff(sessionId: string) {
    return listWorkspaceChanges(
      this.store.v4.getSessionOrThrow(sessionId).workspacePath,
    );
  }

  getLiveWorkspacePatch(sessionId: string, path: string) {
    return readWorkspaceChangePatch(
      this.store.v4.getSessionOrThrow(sessionId).workspacePath,
      path,
    );
  }
}
