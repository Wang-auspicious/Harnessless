import {publishSessionPlanUpdate} from '../session/session-plan-projection.ts';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import type {ForgeSseEvent} from '../../shared/api.ts';
import {waitForCleanup} from '../../shared/cleanup-deadline.ts';
import type {NativeRuntimeBridge, V4SseEvent} from '../../shared/v4-types.ts';
import {BotMailboxWakeup} from '../bots/bot-mailbox-wakeup.ts';
import {
  listChiefThreads,
  resumeChiefThreadQueue,
  waitForChiefThreadQueue,
} from '../bots/chief-thread-tools.ts';
import {MasterAgentEngine} from '../bots/master-agent.ts';
import {replayCheckpointRetractions} from '../memory/checkpoint-memory.ts';
import {HindsightEngine} from '../memory/hindsight-engine.ts';
import {executionBudget} from '../orchestration/execution-topology-router.ts';
import {OrchestrationStore} from '../orchestration/index.ts';
import type {ProductGuestBackend} from '../orchestration/product-guest-backend.ts';
import {ForgeStore} from '../persistence/database.ts';
import {setActiveWalCheckpointWorker} from '../persistence/wal-checkpoint-worker.ts';
import {
  benchmarkDesktopView,
  benchmarkModelLocked,
  readBenchmarkModelEvidence,
} from '../providers/benchmark-model-lock.ts';
import {closeClaudeTerminals} from '../providers/claude-terminal.ts';
import {setRuntimeCliBridgeEnv} from '../providers/local-cli-discovery.ts';
import {sharedChildProcessRegistry} from '../providers/process-growth-breaker.ts';
import {
  GitWorktreeManager,
  SandboxProcessRunner,
} from '../verification/sandbox/index.ts';
import {
  EventLoopWatchdog,
  setActiveEventLoopWatchdog,
} from './event-loop-watchdog.ts';
import {ForgeHttpServer} from './http-router.ts';
import {disposeSpecWatchersForMaster} from './v4-routes.ts';
import {OutboxWorker} from './outbox-worker.ts';
import {
  acquireRuntimeOwnership,
  runtimeNamespace,
} from './runtime-ownership.ts';
import {HostSecretVault} from './secret-vault.ts';

export interface ForgeRuntimeOptions {
  readonly onHumanQueueChanged?: () => void;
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
  readonly hindsight: HindsightEngine;
  readonly orchestration: OrchestrationStore;
  readonly outboxWorker: OutboxWorker;
  readonly master: MasterAgentEngine;
  readonly botMailboxWakeup: BotMailboxWakeup;
  readonly httpServer: ForgeHttpServer;

  private readonly daemonTimers: NodeJS.Timeout[] = [];
  readonly eventLoopWatchdog: EventLoopWatchdog;
  private readonly activeDaemonPromises = new Set<Promise<unknown>>();
  private ownership: DatabaseSync | null = null;
  private unregisterWorktreeHold: (() => void) | null = null;
  private shuttingDown?: Promise<void>;

  constructor(options: ForgeRuntimeOptions) {
    benchmarkModelLocked();
    this.dataDir = options.dataDir;
    this.worktreesRoot = join(this.dataDir, 'worktrees');
    mkdirSync(this.worktreesRoot, {recursive: true});
    this.eventLoopWatchdog = new EventLoopWatchdog({
      hangMarkerPath: join(this.dataDir, 'hang-recovery.json'),
    });

    this.store = new ForgeStore(
      join(this.dataDir, runtimeNamespace(this.dataDir) + '.sqlite'),
    );
    this.vault = new HostSecretVault(join(this.dataDir, 'secrets.vault.json'));
    this.runner = new SandboxProcessRunner();
    this.worktrees = new GitWorktreeManager(this.runner);

    const publish = (ev: ForgeSseEvent): void => {
      this.httpServer.broadcast(ev);
    };

    this.hindsight = new HindsightEngine(this.store, {
      synthesizeText: (prompt: string, systemPrompt: string) =>
        this.synthesizeMemoryText(prompt, systemPrompt),
      embedRemote: (text: string) => this.embedMemoryRemote(text),
    });
    this.orchestration = new OrchestrationStore(this.store.db, {
      onOutboxEnqueued: () => this.outboxWorker.wake(),
      onWorkerReport: runId => {
        options.onHumanQueueChanged?.();
        return this.wakeChief(runId);
      },
    });
    this.outboxWorker = new OutboxWorker({
      store: this.store,
      hindsight: this.hindsight,
      orchestration: this.orchestration,
      publish,
      signal: this.rootAbortController.signal,
    });
    this.store.suite.onDecisionChanged = options.onHumanQueueChanged;
    const publishV4 = (ev: V4SseEvent): void => {
      if (
        ev.type === 'session.turn.state' ||
        ev.type === 'v4.session.updated' ||
        ev.type === 'v4.spec_workflow.updated'
      )
        this.master?.sessionRunner.refreshRestoredPrompts();
      if (
        ev.type === 'v4.session.updated' ||
        ev.type === 'v4.command.updated' ||
        ev.type === 'session.turn.state' ||
        (ev.type === 'session.journal.entry' &&
          ev.entry.kind === 'decision_prompt') ||
        ev.type === 'v4.spec_workflow.updated'
      )
        options.onHumanQueueChanged?.();
      this.httpServer.broadcast(ev);
    };

    this.master = new MasterAgentEngine({
      guestBackend: options.guestBackend,
      hindsight: this.hindsight,
      store: this.store,
      orchestration: this.orchestration,
      worktrees: this.worktrees,
      runner: this.runner,
      worktreesRoot: this.worktreesRoot,
      dataDir: this.dataDir,
      publish: publishV4,
      collabBridge: options.collabBridge,
    });
    this.botMailboxWakeup = new BotMailboxWakeup({
      orchestration: this.orchestration,
      botGroups: this.master.botGroups,
      hasActiveWorkersForBot: (_botId, homeId) => {
        return listChiefThreads(this.store).some(
          t =>
            t.sourceSessionId === homeId &&
            ['starting', 'running', 'queued'].includes(t.status),
        );
      },
      onDelegationSettled: req => {
        if (req.sessionId && !this.shuttingDown)
          publishSessionPlanUpdate(this.store, publishV4, req.sessionId, {
            channelId: req.channelId,
            journalStore: this.master.sessionRunner.journalStore,
          });
      },
      onWakeProjectRun: runId => this.wakeChief(runId),
    });
    this.unregisterWorktreeHold = this.worktrees.registerRemovalHoldChecker(
      wtPath => {
        if (
          this.master.sessionRunner.persistentPool.hasRunningSessionInside(
            wtPath,
          )
        ) {
          return `Refusing worktree removal while a live CLI session is running inside ${wtPath}`;
        }
        const norm = (p: string): string => {
          const r = resolve(p);
          return process.platform === 'win32'
            ? r.replace(/\\/g, '/').toLowerCase()
            : r;
        };
        const targetKey = norm(wtPath);
        if (this.store.isOpen) {
          const rows = this.store.db
            .prepare(
              `SELECT id, worktree_path FROM orch_dispatches
               WHERE status IN ('pending', 'dispatched') AND worktree_path IS NOT NULL
               UNION ALL SELECT id, worktree_path FROM chief_threads
               WHERE worktree_path <> '' AND (
                 status IN ('queued','starting','running','paused','awaiting_human')
                 OR (operation IS NOT NULL AND operation <> 'cleanup')
                 OR terminal_id IS NOT NULL
               )`,
            )
            .all() as Array<{id: unknown; worktree_path: unknown}>;
          for (const row of rows) {
            if (typeof row.worktree_path !== 'string') continue;
            const dKey = norm(row.worktree_path);
            if (dKey === targetKey || dKey.startsWith(`${targetKey}/`)) {
              return `Refusing worktree removal while active task ${String(row.id)} holds ${wtPath}`;
            }
          }
        }
        return null;
      },
    );
    this.httpServer = new ForgeHttpServer({
      store: this.store,
      master: this.master,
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
    sharedChildProcessRegistry.configureDiskPath(
      join(this.dataDir, 'active-child-pids.json'),
    );
    void sharedChildProcessRegistry
      .reapOrphansFromDisk()
      .catch(() => undefined);
    this.master.collab.onChiefBatchReady = runId => this.wakeChief(runId);
    this.botMailboxWakeup.start();
    this.store.db
      .prepare(
        `UPDATE chief_threads SET status='failed',error='Interrupted before a verified result was recorded',updated_at=?
      WHERE mode='delegated' AND status='running'`,
      )
      .run(new Date().toISOString());
    this.store.suite.recoverInterruptedTaskDispatches();
    const interrupted =
      this.master.sessionRunner.turnMachine.reconcileInterruptedOnStartup(
        'Process restarted before turn completed',
      );
    this.master.sessionRunner.journalStore.retireVerifiedBlockers();
    this.master.botGroups.recoverOnStartup();
    this.master.sessionRunner.restoreHostPrompts(
      (sessionId, noticePostId) =>
        this.master.collab.retrySessionTurn(sessionId, {noticePostId})
          .attemptId,
    );
    this.store.db.exec(
      "UPDATE v4_collab_unread_queue SET status = 'queued' WHERE status = 'processing'",
    );
    replayCheckpointRetractions(this.store, this.master);
    await this.httpServer.start();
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
    for (const row of this.store.db
      .prepare(
        `SELECT d.id, t.id AS thread_id FROM orch_dispatches d
      LEFT JOIN orch_chief_batches b ON b.run_id=d.run_id
      LEFT JOIN chief_threads t ON t.dispatch_id=d.id
      WHERE d.status IN ('pending','dispatched')
        AND (b.run_id IS NULL OR b.phase <> 'finished')`,
      )
      .all()) {
      this.orchestration.failDispatch(
        String(row.id),
        'Worker interrupted by host restart.',
        'interrupted',
      );
      if (typeof row.thread_id === 'string' && row.thread_id) {
        this.store.db
          .prepare(
            'UPDATE chief_heartbeat_threads SET consecutive=0,fingerprint=NULL,acted_on=NULL WHERE id=?',
          )
          .run(row.thread_id);
      }
    }
    this.store.db
      .prepare(
        `UPDATE chief_heartbeat_threads
         SET consecutive=0, fingerprint=NULL, acted_on=NULL
         WHERE consecutive>=2 AND id IN (
           SELECT t.id FROM chief_threads t
           LEFT JOIN orch_dispatches d ON d.id=t.dispatch_id
           WHERE t.error LIKE '%ACTIVE_DISPATCH%'
              OR t.error LIKE '%Worker interrupted by host restart%'
              OR t.error LIKE '%验收命令已变化%'
              OR t.error LIKE '%文件超过体积限制%'
              OR t.error LIKE '%workspace routing discovery failed%'
              OR d.last_failure LIKE '%ACTIVE_DISPATCH%'
              OR d.last_failure LIKE '%Worker interrupted by host restart%'
              OR d.last_failure LIKE '%验收命令已变化%'
              OR d.last_failure LIKE '%文件超过体积限制%'
              OR d.last_failure LIKE '%workspace routing discovery failed%'
         )`,
      )
      .run();
    if (
      this.store.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='orch_coding_budget'",
        )
        .get()
    ) {
      this.store.db
        .prepare(
          `UPDATE orch_coding_budget
           SET failure='context'
           WHERE failure='blocked' AND dispatch IN (
             SELECT id FROM orch_dispatches WHERE last_failure LIKE '%文件超过体积限制%'
           )`,
        )
        .run();
      this.store.db
        .prepare(
          `UPDATE orch_coding_budget
           SET failure='infrastructure'
           WHERE failure='blocked' AND dispatch IN (
             SELECT id FROM orch_dispatches
             WHERE last_failure LIKE '%workspace routing discovery failed%'
                OR last_failure LIKE '%PROVIDER_FAILURE:%'
                OR last_failure LIKE '%工作树未继承已验证的最新基线%'
           )`,
        )
        .run();
      this.store.db
        .prepare(
          `UPDATE orch_coding_budget
           SET failure='infrastructure'
           WHERE failure='verification' AND dispatch IN (
             SELECT id FROM orch_dispatches
             WHERE last_failure LIKE '%集成复验失败：%'
               AND last_failure LIKE '%OK%'
               AND last_failure NOT LIKE '%FAIL%'
               AND last_failure NOT LIKE '%ERROR%'
               AND last_failure NOT LIKE '%AssertionError%'
           )`,
        )
        .run();
      this.store.db
        .prepare(
          `UPDATE orch_coding_budget
           SET failure='infrastructure'
           WHERE failure='blocked' AND dispatch IN (
             SELECT id FROM orch_dispatches
             WHERE last_failure LIKE '%受保护的测试断言、用例或执行条件发生变化%'
           ) AND task IN (
             SELECT task FROM orch_coding_budget WHERE failure='diagnosis'
           )`,
        )
        .run();
    }
    this.wakeChief(undefined, true);
    if (!benchmarkModelLocked()) {
      await this.master.collab.resumeInterruptedReviews(
        interrupted.reconciledTurns,
        this,
      );
      this.master.collab.resumeQueuedDecisions();
    }
    this.master.chiefHeartbeat.start();
    if (benchmarkModelLocked()) return;
    this.outboxWorker.start();

    this.master.commands.registry.settleWorkerApprovals();
    const approvalTimer = setInterval(
      () => this.master.commands.registry.settleWorkerApprovals(),
      1000,
    );
    approvalTimer.unref();
    this.daemonTimers.push(approvalTimer);
    this.eventLoopWatchdog.start();
    setActiveEventLoopWatchdog(this.eventLoopWatchdog);
    setActiveWalCheckpointWorker(this.store.walWorker);
  }

  stop(): Promise<void> {
    this.shuttingDown ??= Promise.resolve().then(() => this.finishStop());
    return this.shuttingDown;
  }

  private async finishStop(): Promise<void> {
    const ownership = this.ownership;
    try {
      this.master.sessionRunner.detachRestoredPrompts();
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
        await this.store.closeAsync();
        ownership?.close();
        this.ownership = null;
      }
    }
  }

  private async stopOwnedRuntime(): Promise<void> {
    disposeSpecWatchersForMaster(this.master);
    executionBudget(this.store).close();
    await this.master.sessionRunner.close();
    await closeClaudeTerminals();
    this.botMailboxWakeup.stop();
    await this.master.chiefHeartbeat.stop();
    await Promise.all([
      waitForChiefThreadQueue(this.store),
      this.master.chiefTools.waitForThreadCalls(),
    ]);
    for (const timer of this.daemonTimers) {
      clearInterval(timer);
    }
    this.daemonTimers.length = 0;
    this.eventLoopWatchdog.stop();
    setActiveEventLoopWatchdog(null);
    setActiveWalCheckpointWorker(null);
    this.unregisterWorktreeHold?.();
    this.unregisterWorktreeHold = null;

    if (!this.rootAbortController.signal.aborted) {
      this.rootAbortController.abort('shutdown');
    }
    setRuntimeCliBridgeEnv(null);
    await this.httpServer.stop();
    await waitForCleanup(
      Promise.allSettled([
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
}
