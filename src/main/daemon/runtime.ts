import {DesignService} from '../spec-workflow/software-design/service.ts';
import {closeClaudeTerminals} from '../providers/claude-terminal.ts';
import {DesignGenerator} from '../spec-workflow/software-design/generator.ts';
import {DesignReviewService} from '../spec-workflow/software-design/reviews.ts';
import {DesignHandoffService} from '../spec-workflow/software-design/handoff.ts';
import type {ProductGuestBackend} from '../orchestration/product-guest-backend.ts';
import {executionBudget} from '../orchestration/execution-topology-router.ts';
import {replayCheckpointRetractions} from '../memory/checkpoint-memory.ts';
import {
  resumeChiefThreadQueue,
  stopChiefThreadQueue,
} from '../bots/chief-thread-tools.ts';
import {stopPersistentPi} from './persistent-pi-worker.ts';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {
  AgentAdapterHub,
  CollabBus,
  McpStationServer,
  isValidAudienceScope,
  probeNativeKernels,
  type AudienceScope,
  type CollabMessage,
} from './adapters/index.ts';
import {
  CompletionCertifier,
  ContinuityEngine,
  DreamingEngine,
  InfraStewardEngine,
  MissionOrchestrator,
  OutboxWorker,
  RequirementClosureEngine,
} from '../orchestration/engine-exports.ts';
import {MasterAgentEngine} from '../bots/master-agent.ts';
import {setRuntimeCliBridgeEnv} from '../providers/local-cli-discovery.ts';
import {
  benchmarkDesktopView,
  benchmarkModelLocked,
  readBenchmarkModelEvidence,
} from '../providers/benchmark-model-lock.ts';
import {
  acquireRuntimeOwnership,
  runtimeNamespace,
} from './runtime-ownership.ts';
import {
  EventLoopWatchdog,
  setActiveEventLoopWatchdog,
} from './event-loop-watchdog.ts';
import {HindsightEngine} from '../memory/hindsight-engine.ts';
import {HamaEngine} from '../spec-workflow/requirements/hama-engine.ts';
import {
  GitWorktreeManager,
  SandboxProcessRunner,
} from '../verification/sandbox/index.ts';
import type {ForgeSseEvent} from '../../shared/api.ts';
import {waitForCleanup} from '../../shared/cleanup-deadline.ts';
import type {
  CollabFeedItem,
  KernelId,
  NativeKernelCard,
  NativeRuntimeBridge,
  TaskNodeRole,
  V4SseEvent,
} from '../../shared/v4-types.ts';
import {ForgeStore} from '../persistence/database.ts';
import {OrchestrationStore} from '../orchestration/index.ts';
import {ForgeHttpServer} from './http-router.ts';
import {EngineeringRoomsService} from './rooms-service.ts';
import {HostSecretVault} from './secret-vault.ts';

const VALID_KERNEL_IDS = new Set<string>([
  'master',
  'claude-code',
  'codex',
  'gemini-cli',
  'opencode',
  'pi',
  'native-api',
]);

function asKernelId(raw: string | null | undefined): KernelId {
  if (raw && VALID_KERNEL_IDS.has(raw)) {
    return raw as KernelId;
  }
  return 'native-api';
}

function mapAdapterRoles(roles: readonly string[]): readonly TaskNodeRole[] {
  const mapped = new Set<TaskNodeRole>();
  for (const r of roles) {
    if (r === 'lead') mapped.add('architect');
    else if (r === 'worker') mapped.add('coder');
    else if (r === 'evaluator') mapped.add('reviewer');
    else if (r === 'infra_steward') mapped.add('steward');
    else if (r === 'specialist') mapped.add('tester');
  }
  return mapped.size > 0 ? Array.from(mapped) : ['coder'];
}

function toCollabFeedItem(msg: CollabMessage): CollabFeedItem {
  return {
    id: msg.id,
    sessionId: msg.missionId,
    seq: msg.seq,
    fromKernel: asKernelId(msg.fromKernel),
    toKernel: msg.toAgent ? asKernelId(msg.toAgent) : 'all',
    kind: msg.kind,
    taskId: msg.taskId,
    audienceScope: msg.audienceScope,
    content: msg.summary,
    createdAt: msg.createdAt,
  };
}

export interface ForgeRuntimeOptions {
  readonly guestBackend?: ProductGuestBackend;
  readonly dataDir: string;
  readonly seedDemoOnEmpty?: boolean;
  readonly desktopApprovalTransport?: boolean;
  readonly sessionToken?: string;
  readonly maxConcurrentSlots?: number;
  readonly collabBridge?: NativeRuntimeBridge;
}

export class ForgeRuntime {
  readonly dataDir: string;
  readonly worktreesRoot: string;
  readonly rootAbortController = new AbortController();
  readonly store: ForgeStore;
  readonly vault: HostSecretVault;
  readonly runner: SandboxProcessRunner;
  readonly worktrees: GitWorktreeManager;
  readonly mcpStation: McpStationServer;
  readonly collabBus: CollabBus;
  readonly adapters: AgentAdapterHub;
  readonly hindsight: HindsightEngine;
  readonly hama: HamaEngine;
  readonly closure: RequirementClosureEngine;
  readonly certifier: CompletionCertifier;
  readonly steward: InfraStewardEngine;
  readonly dreaming: DreamingEngine;
  readonly continuity: ContinuityEngine;
  readonly orchestration: OrchestrationStore;
  readonly outboxWorker: OutboxWorker;
  readonly missions: MissionOrchestrator;
  readonly master: MasterAgentEngine;
  readonly rooms: EngineeringRoomsService;
  readonly httpServer: ForgeHttpServer;

  private readonly daemonTimers: NodeJS.Timeout[] = [];
  readonly eventLoopWatchdog = new EventLoopWatchdog();
  private readonly activeDaemonPromises = new Set<Promise<unknown>>();
  private readonly seedDemoOnEmpty: boolean;
  private ownership: DatabaseSync | null = null;
  private shuttingDown = false;

  constructor(options: ForgeRuntimeOptions) {
    const benchmarkLocked = benchmarkModelLocked();
    this.dataDir = options.dataDir;
    this.seedDemoOnEmpty =
      !benchmarkLocked && (options.seedDemoOnEmpty ?? true);
    this.worktreesRoot = join(this.dataDir, 'worktrees');
    mkdirSync(this.worktreesRoot, {recursive: true});

    this.store = new ForgeStore(
      join(this.dataDir, runtimeNamespace(this.dataDir) + '.sqlite'),
    );
    this.vault = new HostSecretVault(join(this.dataDir, 'secrets.vault.json'));
    this.runner = new SandboxProcessRunner();
    this.worktrees = new GitWorktreeManager(this.runner);
    this.collabBus = new CollabBus();
    this.mcpStation = new McpStationServer(this.store, this.worktrees);
    const maxSlots = Math.max(
      1,
      Math.min(32, Math.trunc(options.maxConcurrentSlots ?? 8)),
    );
    this.adapters = new AgentAdapterHub(
      this.store,
      this.runner,
      this.worktrees,
      this.mcpStation,
      model => this.vault.resolveProviderForModel(this.store, model),
      maxSlots,
    );

    const publish = (ev: ForgeSseEvent): void => {
      this.httpServer.broadcast(ev);
    };

    this.hindsight = new HindsightEngine(this.store, {
      synthesizeText: (prompt: string, systemPrompt: string) =>
        this.synthesizeMemoryText(prompt, systemPrompt),
      embedRemote: (text: string) => this.embedMemoryRemote(text),
    });
    this.closure = new RequirementClosureEngine(
      this.store,
      this.worktrees,
      this.adapters,
    );
    this.certifier = new CompletionCertifier(
      this.store,
      this.runner,
      this.worktrees,
      this.adapters,
    );
    this.steward = new InfraStewardEngine(
      this.store,
      this.runner,
      this.worktrees,
      this.adapters,
      this.closure,
    );
    this.dreaming = new DreamingEngine(
      this.store,
      this.worktrees,
      this.hindsight,
    );
    this.continuity = new ContinuityEngine({
      store: this.store,
      worktrees: this.worktrees,
      adapters: this.adapters,
      mcpStation: this.mcpStation,
      certifier: this.certifier,
      steward: this.steward,
      publish,
      hindsight: this.hindsight,
      runner: this.runner,
      rootSignal: this.rootAbortController.signal,
    });
    this.hama = new HamaEngine({
      store: this.store,
      adapters: this.adapters,
      memory: {
        recall: q => this.hindsight.recall(q),
        retain: inp => this.hindsight.retain(inp),
      },
      publish,
    });
    this.orchestration = new OrchestrationStore(this.store.db, {
      onOutboxEnqueued: () => this.outboxWorker.wake(),
      onWorkerReport: runId => this.wakeChief(runId),
    });
    this.outboxWorker = new OutboxWorker({
      store: this.store,
      hindsight: this.hindsight,
      steward: this.steward,
      orchestration: this.orchestration,
      publish,
      signal: this.rootAbortController.signal,
    });
    this.missions = new MissionOrchestrator({
      store: this.store,
      worktrees: this.worktrees,
      adapters: this.adapters,
      hindsight: this.hindsight,
      hama: this.hama,
      closure: this.closure,
      continuity: this.continuity,
      steward: this.steward,
      lookupProvider: model =>
        this.vault.resolveProviderForModel(this.store, model),
      worktreesRoot: this.worktreesRoot,
      publish,
      runner: this.runner,
      rootSignal: this.rootAbortController.signal,
    });
    const publishV4 = (ev: V4SseEvent): void => {
      this.httpServer.broadcast(ev);
    };

    const defaultBridge: NativeRuntimeBridge = {
      probeKernels: async (): Promise<readonly NativeKernelCard[]> => {
        const probed = await probeNativeKernels(
          this.runner,
          this.store.listAdapterProfiles(),
        );
        const now = new Date().toISOString();
        return probed
          .filter(k => VALID_KERNEL_IDS.has(k.id))
          .map(k => ({
            kernelId: asKernelId(k.id),
            displayName: k.label,
            command: k.command,
            installed: k.resolvedPath !== null,
            version: k.version,
            binaryPath: k.resolvedPath,
            defaultRoles: mapAdapterRoles(k.supportedRoles),
            status:
              k.transport === 'native-api'
                ? 'builtin'
                : k.available
                  ? 'ready'
                  : k.resolvedPath
                    ? 'degraded'
                    : 'missing',
            statusDetail: k.statusDetail,
            lastCheckedAt: now,
          }));
      },
      postCollab: input => {
        const audienceScope: AudienceScope = isValidAudienceScope(
          input.audienceScope,
        )
          ? input.audienceScope
          : 'team';
        const posted = this.collabBus.post({
          missionId: input.sessionId,
          taskId: input.taskId ?? null,
          fromAgent: input.fromKernel,
          fromKernel: input.fromKernel,
          toAgent: input.toKernel === 'all' ? null : input.toKernel,
          kind: input.kind,
          audienceScope,
          allowedReaders: input.allowedReaders,
          summary: input.content,
        });
        return toCollabFeedItem(posted);
      },
      queryCollab: input =>
        this.collabBus
          .query({
            missionId: input.sessionId,
            readerId: input.readerPrincipal,
            limit: input.limit,
          })
          .map(toCollabFeedItem),
      subscribeCollab: cb =>
        this.collabBus.subscribe(msg => cb(toCollabFeedItem(msg))),
    };

    this.master = new MasterAgentEngine({
      guestBackend: options.guestBackend,
      hindsight: this.hindsight,
      store: this.store,
      orchestration: this.orchestration,
      worktrees: this.worktrees,
      runner: this.runner,
      adapters: this.adapters,
      worktreesRoot: this.worktreesRoot,
      dataDir: this.dataDir,
      publish: publishV4,
      collabBridge: options.collabBridge ?? defaultBridge,
    });
    this.rooms = new EngineeringRoomsService({
      store: this.store,
      adapters: this.adapters,
      closure: this.closure,
      publish,
      worktreesRoot: this.worktreesRoot,
      hindsight: this.hindsight,
      hama: this.hama,
    });
    const designs = new DesignService(
      this.store,
      join(this.dataDir, 'design-inputs'),
    );
    const designReviews = new DesignReviewService(this.store.db, designs);
    const designGenerator = new DesignGenerator(
      designs,
      this.store,
      this.adapters,
      id => this.vault.resolveProviderForModel(this.store, id),
      join(this.dataDir, 'design-generations'),
    );
    this.httpServer = new ForgeHttpServer({
      softwareDesign: {
        designs,
        designReviews,
        designGenerator,
        designHandoffs: new DesignHandoffService(this.store, designs),
      },
      store: this.store,
      vault: this.vault,
      worktrees: this.worktrees,
      runner: this.runner,
      adapters: this.adapters,
      closure: this.closure,
      continuity: this.continuity,
      steward: this.steward,
      dreaming: this.dreaming,
      rooms: this.rooms,
      hindsight: this.hindsight,
      hama: this.hama,
      missions: this.missions,
      master: this.master,
      worktreesRoot: this.worktreesRoot,
      sessionToken: options.sessionToken,
      desktopApprovalTransport: options.desktopApprovalTransport,
    });
  }

  async start(): Promise<void> {
    if (this.ownership) return;
    this.ownership = acquireRuntimeOwnership(this.dataDir);
    try {
      await this.startOwnedRuntime();
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  private wakeChief(runId?: string, recovering = false): void {
    if (this.shuttingDown) return;
    const work = Promise.resolve().then(() =>
      this.master.collab.resumeChiefBatches(runId, recovering),
    );
    this.activeDaemonPromises.add(work);
    void work
      .catch(error => console.error('Chief continuation failed', error))
      .finally(() => this.activeDaemonPromises.delete(work));
  }

  private async startOwnedRuntime(): Promise<void> {
    this.master.collab.onChiefBatchReady = runId => this.wakeChief(runId);
    this.store.suite.recoverInterruptedTaskDispatches();
    this.store.db
      .prepare(
        "UPDATE session_turns SET state = 'interrupted', error_reason = 'Process restarted before turn completed', error_kind = 'unknown_error', updated_at = ? WHERE state = 'running'",
      )
      .run(new Date().toISOString());
    this.master.botGroups.recoverOnStartup();
    // A closed desktop process cannot finish the reply it claimed. Leave
    // interrupted work available for explicit retry, without rerunning tools.
    this.store.db.exec(
      "UPDATE v4_collab_unread_queue SET status = 'queued' WHERE status = 'processing'",
    );
    this.continuity.recoverInterruptedState();
    replayCheckpointRetractions(this.store, this.master);
    await Promise.all([this.mcpStation.start(), this.httpServer.start()]);
    setRuntimeCliBridgeEnv({
      apiUrl: this.httpServer.apiBaseUrl,
      apiToken: this.httpServer.sessionToken,
    });
    void resumeChiefThreadQueue({
      master: this.master,
      store: this.store,
      runner: this.runner,
      worktrees: this.worktrees,
      dataDir: this.dataDir,
    }).catch(() => undefined);
    // Only this runtime owned these in-process worker turns. Native reports
    // committed before shutdown take precedence over interruption recovery.
    for (const row of this.store.db
      .prepare(
        `SELECT d.id FROM orch_dispatches d
      JOIN orch_chief_batches b ON b.run_id=d.run_id
      WHERE d.status IN ('pending','dispatched') AND b.phase <> 'finished'`,
      )
      .all()) {
      this.orchestration.failDispatch(
        String(row.id),
        'Worker interrupted by host restart.',
      );
    }
    this.wakeChief(undefined, true);
    this.master.chiefHeartbeat.start();
    if (benchmarkModelLocked()) return;
    this.outboxWorker.start();

    if (this.seedDemoOnEmpty && this.store.listHubs(true).length === 0) {
      await this.seedEnterpriseWorkspace();
    }

    const watchdogTimer = setInterval(() => {
      if (this.shuttingDown || !this.store.isOpen) {
        return;
      }
      const d = this.store
        .getDaemons()
        .find(x => x.id === 'continuity_watchdog');
      if (d?.enabled) {
        const p = this.continuity
          .tickWatchdog()
          .catch(error => {
            if (!this.shuttingDown) {
              console.error('[daemon] continuity_watchdog tick failed:', error);
            }
          })
          .finally(() => {
            this.activeDaemonPromises.delete(p);
          });
        this.activeDaemonPromises.add(p);
      }
    }, 30_000);
    watchdogTimer.unref();

    const dreamTimer = setInterval(() => {
      if (this.shuttingDown || !this.store.isOpen) {
        return;
      }
      const d = this.store
        .getDaemons()
        .find(x => x.id === 'dreaming_consolidator');
      if (d?.enabled) {
        const p = this.dreaming
          .runSleepConsolidation()
          .catch(error => {
            if (!this.shuttingDown) {
              console.error(
                '[daemon] dreaming_consolidator tick failed:',
                error,
              );
            }
          })
          .finally(() => {
            this.activeDaemonPromises.delete(p);
          });
        this.activeDaemonPromises.add(p);
      }
    }, 180_000);
    dreamTimer.unref();

    this.master.commands.registry.settleWorkerApprovals();
    const approvalTimer = setInterval(
      () => this.master.commands.registry.settleWorkerApprovals(),
      1000,
    );
    this.daemonTimers.push(watchdogTimer, dreamTimer, approvalTimer);
    this.eventLoopWatchdog.start();
    setActiveEventLoopWatchdog(this.eventLoopWatchdog);
  }

  async stop(): Promise<void> {
    if (this.shuttingDown) {
      return;
    }
    this.shuttingDown = true;
    const ownership = this.ownership;
    try {
      this.master.sessionRunner.turnMachine.interruptAll(
        'Runtime shutting down',
      );
      await this.master.collab.waitForPendingRetries();
      if (ownership) await this.stopOwnedRuntime();
    } finally {
      try {
        if (ownership && benchmarkDesktopView()) {
          writeFileSync(
            join(this.dataDir, 'desktop-model-evidence.json'),
            JSON.stringify(readBenchmarkModelEvidence(), null, 2),
            {mode: 0o600},
          );
        }
      } finally {
        this.master.closeDemoSuites();
        this.store.close();
        ownership?.close();
        this.ownership = null;
      }
    }
  }

  private async stopOwnedRuntime(): Promise<void> {
    executionBudget(this.store).close();
    stopPersistentPi(this.store);
    await this.master.sessionRunner.close();
    await closeClaudeTerminals();
    await this.master.chiefHeartbeat.stop();
    await stopChiefThreadQueue(this.store);
    for (const timer of this.daemonTimers) {
      clearInterval(timer);
    }
    this.daemonTimers.length = 0;
    this.eventLoopWatchdog.stop();
    setActiveEventLoopWatchdog(null);

    if (!this.rootAbortController.signal.aborted) {
      this.rootAbortController.abort('shutdown');
    }
    setRuntimeCliBridgeEnv(null);
    await this.httpServer.stop();
    await waitForCleanup(
      Promise.allSettled([
        this.continuity.abortAll(),
        this.outboxWorker.stop(),
        ...this.activeDaemonPromises,
      ]),
      3_000,
    );

    if (this.store.isOpen) {
      this.store.db
        .prepare(
          "UPDATE sessions SET status = 'interrupted', ended_at = ? WHERE status = 'running'",
        )
        .run(new Date().toISOString());
    }

    await this.mcpStation.stop();
  }

  private async synthesizeMemoryText(
    prompt: string,
    systemPrompt: string,
  ): Promise<string | null> {
    if (
      this.shuttingDown ||
      this.rootAbortController.signal.aborted ||
      benchmarkModelLocked() ||
      process.env['HARNESSLESS_OFFLINE_VERIFY'] === '1'
    ) {
      return null;
    }
    const providers = this.store.listModelProviders(id =>
      this.vault.getKeyStatus(id),
    );
    const chosen = ['opencode-go', 'deepseek', 'openai', 'anthropic']
      .map(id => providers.find(p => p.id === id))
      .find(p => p && p.hasApiKey);
    if (!chosen) {
      return null;
    }
    const apiKey = this.vault.getRawApiKey(chosen.id);
    if (!apiKey) {
      return null;
    }
    const model = chosen.models[0]?.id;
    if (!model) {
      return null;
    }
    const signal = AbortSignal.any([
      this.rootAbortController.signal,
      AbortSignal.timeout(20_000),
    ]);
    try {
      const base = chosen.baseUrl.replace(/\/+$/, '');
      if (chosen.protocol === 'anthropic-messages') {
        const endpoint = base.endsWith('/messages')
          ? base
          : base.endsWith('/v1')
            ? `${base}/messages`
            : `${base}/v1/messages`;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: 1024,
            system: systemPrompt,
            messages: [{role: 'user', content: prompt}],
          }),
          signal,
        });
        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          return null;
        }
        const data = (await res.json()) as {
          content?: Array<{type?: string; text?: string}>;
        };
        const text = (data.content ?? [])
          .filter(b => b.type === 'text' && typeof b.text === 'string')
          .map(b => b.text!)
          .join('\n')
          .trim();
        return text || null;
      }

      const endpoint = base.endsWith('/chat/completions')
        ? base
        : `${base}/chat/completions`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          max_tokens: 1024,
          messages: [
            {role: 'system', content: systemPrompt},
            {role: 'user', content: prompt},
          ],
        }),
        signal,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      const data = (await res.json()) as {
        choices?: Array<{message?: {content?: string}}>;
      };
      const text = data.choices?.[0]?.message?.content?.trim();
      return text || null;
    } catch {
      return null;
    }
  }

  private async embedMemoryRemote(text: string): Promise<{
    readonly embeddingSpace: string;
    readonly dims: number;
    readonly vector: Float32Array;
  } | null> {
    if (
      this.shuttingDown ||
      this.rootAbortController.signal.aborted ||
      benchmarkModelLocked() ||
      process.env['HARNESSLESS_OFFLINE_VERIFY'] === '1'
    ) {
      return null;
    }
    const apiKey = this.vault.getRawApiKey('openai');
    if (!apiKey) {
      return null;
    }
    const openai = this.store
      .listModelProviders(id => this.vault.getKeyStatus(id))
      .find(p => p.id === 'openai');
    if (!openai) {
      return null;
    }
    const base = openai.baseUrl.replace(/\/+$/, '');
    const endpoint = base.endsWith('/embeddings') ? base : `${base}/embeddings`;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: 'text-embedding-3-small',
          input: text.slice(0, 8_000),
        }),
        signal: AbortSignal.any([
          this.rootAbortController.signal,
          AbortSignal.timeout(15_000),
        ]),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      const data = (await res.json()) as {
        data?: Array<{embedding?: number[]}>;
      };
      const vec = data.data?.[0]?.embedding;
      if (!Array.isArray(vec) || vec.length === 0) {
        return null;
      }
      return {
        embeddingSpace: 'openai:text-embedding-3-small',
        dims: vec.length,
        vector: new Float32Array(vec),
      };
    } catch {
      return null;
    }
  }

  private async seedEnterpriseWorkspace(): Promise<void> {
    const fedRoot = join(this.dataDir, 'federation-hub');
    const infraPath = join(fedRoot, 'platform-harness-infra');
    const settlementPath = join(fedRoot, 'settlement-ledger-svc');
    const orderPath = join(fedRoot, 'order-orchestrator-svc');

    for (const [dir, readme] of [
      [
        infraPath,
        '# Platform Harness Infra\nOwns shared CI gates, agent skills, and deployment policies.\n',
      ],
      [
        settlementPath,
        '# Settlement Ledger Service\nProcesses canonical SettlementVoucher entries.\n',
      ],
      [
        orderPath,
        '# Order Orchestrator Service\nCoordinates FulfillmentMandate lifecycles across warehouses.\n',
      ],
    ] as const) {
      mkdirSync(dir, {recursive: true});
      writeFileSync(join(dir, 'README.md'), readme, 'utf8');
      await this.worktrees.ensureGitRepoInitialized(dir, 'main');
    }

    const hub = this.store.createHub({
      name: 'Commerce & Settlement Federation',
      rootPath: fedRoot,
      description:
        'Enterprise multi-repository control hub unifying Settlement, Order Fulfillment, and Platform Infra governance.',
      permissionTier: 'turbo',
    });

    this.store.registerRepository({
      hubId: hub.id,
      name: 'platform-harness-infra',
      tier: 'infra',
      localPath: infraPath,
      verifyCommand: 'node --version',
      boundedContext: 'PlatformGovernance',
      contractSummary:
        'Shared Skills Bank, Soul Constitution baselines, and cross-service verification scripts.',
    });

    const settlementRepo = this.store.registerRepository({
      hubId: hub.id,
      name: 'settlement-ledger-svc',
      tier: 'service',
      localPath: settlementPath,
      verifyCommand: 'node --version',
      boundedContext: 'Settlement',
      contractSummary:
        'Idempotent double-entry ledger recording SettlementVoucher postings and reconciliation.',
    });

    const orderRepo = this.store.registerRepository({
      hubId: hub.id,
      name: 'order-orchestrator-svc',
      tier: 'service',
      localPath: orderPath,
      verifyCommand: 'node --version',
      boundedContext: 'OrderFulfillment',
      contractSummary:
        'Issues FulfillmentMandate events and listens for SettlementVoucher clearance.',
    });

    this.store.upsertDomainTerm({
      hubId: hub.id,
      boundedContext: 'Settlement',
      owningRepoIds: [settlementRepo.id],
      canonicalTerm: 'SettlementVoucher',
      localLabel: '结算凭证',
      definition:
        'Immutable double-entry ledger voucher representing verified monetary settlement.',
      forbiddenAliases: ['BillItem', 'PaySlip', 'RawInvoice'],
      schemaAnchors: ['settlement_vouchers'],
    });

    this.store.upsertDomainTerm({
      hubId: hub.id,
      boundedContext: 'OrderFulfillment',
      owningRepoIds: [orderRepo.id],
      canonicalTerm: 'FulfillmentMandate',
      localLabel: '履约指令',
      definition:
        'Authoritative warehouse dispatch instruction emitted only after SettlementVoucher lock.',
      forbiddenAliases: ['ShipTicket', 'RawDispatch'],
      schemaAnchors: ['fulfillment_mandates'],
    });

    const chg = await this.closure.createAndPlanChange({
      hubId: hub.id,
      repoId: settlementRepo.id,
      executionMode: 'simulation',
      title: 'Enforce Idempotent SettlementVoucher Reconciliation',
      summary:
        'Ensure duplicate settlement callbacks resolve deterministically against canonical SettlementVoucher keys without double-posting.',
      permissionTier: 'turbo',
      worktreesRoot: this.worktreesRoot,
    });

    this.steward.runRetroOptimization(chg.id);
  }
}
