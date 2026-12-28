import {needsContextCompression, stalledWorker} from './runtime-watchdog.ts';
import {
  UnifiedExecutionSupervisor,
  type ProcessLivenessVerdict,
  type SupervisorDecision,
  type SupervisorDiagnostics,
  type SupervisorTransitionEvent,
} from './unified-execution-supervisor.ts';
import {createHash} from 'node:crypto';
import type {MasterAgentEngine} from '../bots/master-agent.ts';
import {listChiefThreads} from '../bots/chief-thread-tools.ts';
import {
  publishThreadEvent,
  publishThreadSnapshot,
} from '../bots/thread-projection.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {codingBudget} from '../orchestration/coding-budget.ts';
import {isNativeProviderPromptLive} from '../providers/native-provider-prompts.ts';
import {codingScopeConflict} from '../spec-workflow/initial-verification.ts';

const BUDGET_EXHAUSTED_REASONS = new Set([
  'RESOURCE_LIMIT',
  'REVISION_LIMIT',
  'MANUAL_DIAGNOSIS',
  'NO_PROGRESS',
]);

interface Observation {
  threadId: string;
  kind: 'progress' | 'failed' | 'blocked' | 'verified';
  detail?: string;
  contextRatio?: number;
  checkpointId?: string;
  dispatchId?: string | null;
  toolCallId?: string;
  treeSha?: string;
  liveness?: ProcessLivenessVerdict;
}
type Thread = ReturnType<typeof listChiefThreads>[number];
const live = (t: Thread) => ['starting', 'running', 'ready'].includes(t.status);
const now = () => new Date().toISOString();

function failureFingerprint(detail?: string) {
  return createHash('sha256')
    .update((detail || '未知故障').trim().replace(/\s+/g, ' ').slice(0, 2000))
    .digest('hex');
}

export class HeartbeatWatchdog {
  private readonly store: ForgeStore;
  private readonly master: MasterAgentEngine;
  readonly supervisor: UnifiedExecutionSupervisor;
  private active: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private queued = false;
  constructor(store: ForgeStore, master: MasterAgentEngine) {
    this.store = store;
    this.master = master;
    this.supervisor = new UnifiedExecutionSupervisor({
      probeLiveness: threadId => this.probeThreadLivenessById(threadId),
      onDecision: () => {
        if (!this.stopped) this.schedule();
      },
    });
    store.db.exec(`CREATE TABLE IF NOT EXISTS chief_heartbeat_state(
    id INTEGER PRIMARY KEY CHECK(id=1), paused INTEGER NOT NULL DEFAULT 0, last_checked TEXT, result TEXT);
    INSERT OR IGNORE INTO chief_heartbeat_state(id) VALUES(1);
    CREATE TABLE IF NOT EXISTS chief_context_capsules(thread_id TEXT PRIMARY KEY,checkpoint_id TEXT NOT NULL,digest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chief_heartbeat_threads(
    id TEXT PRIMARY KEY, last_progress TEXT, last_signal TEXT, fingerprint TEXT, consecutive INTEGER NOT NULL DEFAULT 0,
    retries INTEGER NOT NULL DEFAULT 0, context_ratio REAL, checkpoint_id TEXT, acted_on TEXT);
  `);
    this.reconcileLocalChecks();
  }
  private reconcileLocalChecks() {
    const db = this.store.db;
    const streaks = db
      .prepare(
        "SELECT id, fingerprint, consecutive FROM chief_heartbeat_threads WHERE last_signal='failed' AND consecutive>=2",
      )
      .all();
    for (const row of streaks) {
      const count = Number(row.consecutive);
      const events = db
        .prepare(
          `SELECT e.kind,e.data_json,p.data_json AS source
         FROM chief_thread_events e
         LEFT JOIN chief_thread_events p ON e.kind='gate' AND p.thread_id=e.thread_id
           AND p.kind='local-source-checked' AND p.id<e.id
           AND p.id=CASE WHEN json_valid(e.data_json) THEN json_extract(e.data_json,'$.publication') END
         WHERE e.thread_id=? AND e.kind IN ('worker-failed','failed-checkpoint','gate','baseline-verification')
         ORDER BY e.id DESC LIMIT ?`,
        )
        .all(String(row.id), count + 1);
      if (events.length !== count + 1) continue;
      const boundary = events.findIndex(e => e.kind === 'gate');
      if (boundary <= 0 || boundary === count) continue;
      const proven = events.every((e, i) => {
        try {
          const data = JSON.parse(String(e.data_json));
          if (i !== boundary)
            return (
              e.kind === 'worker-failed' &&
              typeof data.error === 'string' &&
              failureFingerprint(data.error.slice(0, 600)) === row.fingerprint
            );
          const source = JSON.parse(String(e.source));
          return (
            data.threadId === row.id &&
            data.scope === 'local-source' &&
            data.tool === 'thread_verify_claim' &&
            data.status === 'completed' &&
            data.passed === true &&
            data.exitCode === 0 &&
            data.timedOut === false &&
            source?.workflowId &&
            data.workflowId === source.workflowId &&
            source.code &&
            data.task === source.code &&
            source.checkCommand &&
            data.command === source.checkCommand
          );
        } catch {
          return false;
        }
      });
      if (proven)
        db.prepare(
          "UPDATE chief_heartbeat_threads SET consecutive=? WHERE id=? AND fingerprint=? AND consecutive=? AND last_signal='failed'",
        ).run(boundary, String(row.id), String(row.fingerprint), count);
    }
  }

  recheckCodingScope(
    threadId: string,
    check: (taskId: string, repair: boolean) => boolean,
  ) {
    const db = this.store.db;
    const fingerprint = failureFingerprint(codingScopeConflict);
    return this.store.atomic(() => {
      const row = db
        .prepare(
          `SELECT t.orca_task_id,t.dispatch_id FROM chief_threads t
           JOIN chief_heartbeat_threads h ON h.id=t.id
           WHERE t.id=? AND t.orca_task_id IS NOT NULL
             AND t.status IN ('failed','paused') AND t.operation IS NULL
             AND h.last_signal='failed' AND h.fingerprint=? AND h.consecutive>=2
             AND (EXISTS (SELECT 1 FROM orch_dispatches d
                    WHERE d.id=t.dispatch_id AND d.task_id=t.orca_task_id AND d.status='completed')
               OR (t.dispatch_id IS NULL
                 AND NOT EXISTS (SELECT 1 FROM orch_dispatches WHERE task_id=t.orca_task_id)
                 AND NOT EXISTS (SELECT 1 FROM chief_thread_events WHERE thread_id=t.id AND kind LIKE 'worker-%')))`,
        )
        .get(threadId, fingerprint);
      if (!row || !check(String(row.orca_task_id), !!row.dispatch_id)) return;
      db.prepare(
        `UPDATE chief_heartbeat_threads SET consecutive=0,fingerprint=NULL,
           last_signal='progress',last_progress=?,acted_on=NULL WHERE id=? AND fingerprint=?`,
      ).run(now(), threadId, fingerprint);
      const alert = this.store.suite.getInboxItem('health-' + threadId);
      if (alert?.body === codingScopeConflict && !alert.resolved)
        this.store.suite.updateInboxItem(alert.id, {
          resolved: true,
          resolutionNote: '原任务已通过派发前文件范围复核。',
        });
      return String(row.orca_task_id);
    });
  }

  capsule(threadId: string): string | null {
    const row = this.store.db
      .prepare('SELECT digest FROM chief_context_capsules WHERE thread_id=?')
      .get(threadId);
    return typeof row?.digest === 'string' ? row.digest : null;
  }

  private sealContext(threadId: string, checkpointId: string) {
    const evidence = this.store.db
      .prepare(
        "SELECT kind,data_json FROM chief_thread_events WHERE thread_id=? AND kind='checkpoint' ORDER BY id DESC LIMIT 12",
      )
      .all(threadId)
      .map(
        row =>
          JSON.parse(String(row.data_json)) as {
            nodeId: string;
            commitSha: string;
            digest: string;
          },
      );
    const target = evidence.find(row => row.nodeId === checkpointId);
    if (!target) return;
    const text = [target, ...evidence.filter(row => row !== target)]
      .slice(0, 4)
      .map(row =>
        [row.nodeId, row.commitSha, String(row.digest).slice(0, 160)].join(' '),
      )
      .join('\n');
    this.store.db
      .prepare(
        `INSERT INTO chief_context_capsules(thread_id,checkpoint_id,digest) VALUES(?,?,?)
      ON CONFLICT(thread_id) DO UPDATE SET checkpoint_id=excluded.checkpoint_id,digest=excluded.digest`,
      )
      .run(threadId, checkpointId, text);
  }

  start() {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => this.schedule(), 20_000);
    this.timer.unref();
  }
  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.supervisor.dispose();
    await this.active;
  }
  transition(event: SupervisorTransitionEvent): SupervisorDecision | null {
    if (this.stopped) return null;
    const decision = this.supervisor.transition(event);
    if (decision || event.edge === 'turn_stopped') {
      this.schedule();
    }
    return decision;
  }
  diagnostics(nowMs?: number): SupervisorDiagnostics {
    return this.supervisor.getDiagnostics(nowMs);
  }
  status() {
    const row = this.store.db
      .prepare('SELECT * FROM chief_heartbeat_state WHERE id=1')
      .get()!;
    return {
      paused: !!row.paused,
      lastCheckedAt:
        typeof row.last_checked === 'string' ? row.last_checked : null,
      lastResult: typeof row.result === 'string' ? row.result : null,
      activeThreadCount: listChiefThreads(this.store).filter(live).length,
    };
  }
  setPaused(paused: boolean) {
    this.store.db
      .prepare('UPDATE chief_heartbeat_state SET paused=? WHERE id=1')
      .run(Number(paused));
    if (!paused) this.schedule();
  }
  observe(e: Observation) {
    if (this.stopped) return;
    const db = this.store.db,
      time = now();
    const atMs = Date.parse(time);
    db.prepare(
      'INSERT OR IGNORE INTO chief_heartbeat_threads(id,last_progress) VALUES(?,?)',
    ).run(e.threadId, time);
    if (e.kind === 'failed') {
      const fp = failureFingerprint(e.detail);
      db.prepare(
        "UPDATE chief_heartbeat_threads SET last_signal='failed',consecutive=CASE WHEN fingerprint=? THEN consecutive+1 ELSE 1 END, fingerprint=? WHERE id=?",
      ).run(fp, fp, e.threadId);
      if (e.liveness) {
        this.supervisor.setProcessLiveness(e.threadId, e.liveness, atMs);
      }
      this.supervisor.transition({
        threadId: e.threadId,
        dispatchId: e.dispatchId ?? null,
        edge: 'gate_failed',
        errorHead: e.detail,
        treeSha: e.treeSha,
        atMs,
      });
    } else {
      db.prepare(
        'UPDATE chief_heartbeat_threads SET last_signal=?,last_progress=?,context_ratio=COALESCE(?,context_ratio),checkpoint_id=COALESCE(?,checkpoint_id) WHERE id=?',
      ).run(
        e.kind,
        time,
        e.contextRatio ?? null,
        e.checkpointId ?? null,
        e.threadId,
      );
      if (e.kind === 'verified' || e.kind === 'progress') {
        const alert = this.store.suite.getInboxItem('health-' + e.threadId);
        if (alert && !alert.resolved && e.kind === 'verified')
          this.store.suite.updateInboxItem(alert.id, {
            resolved: true,
            resolutionNote: '已收到该线程新的真实验收回执。',
          });
        if (e.kind === 'verified') {
          db.prepare(
            'UPDATE chief_heartbeat_threads SET retries=0,consecutive=0,fingerprint=NULL,acted_on=NULL WHERE id=?',
          ).run(e.threadId);
          this.supervisor.transition({
            threadId: e.threadId,
            dispatchId: e.dispatchId ?? null,
            edge: 'worker_settled',
            atMs,
          });
        } else {
          const edge =
            e.detail === 'worker-start' || e.detail === 'starting'
              ? 'session_ready'
              : e.detail === 'root_tool_start'
                ? 'root_tool_start'
                : e.detail === 'root_tool_end'
                  ? 'root_tool_end'
                  : 'model_stream_delta';
          this.supervisor.transition({
            threadId: e.threadId,
            dispatchId: e.dispatchId ?? null,
            edge,
            toolCallId: e.toolCallId,
            atMs,
          });
        }
      } else if (e.kind === 'blocked') {
        this.supervisor.setDeliberateRest(e.threadId, true, {
          dispatchId: e.dispatchId ?? null,
          atMs,
        });
      }
    }
    if (e.checkpointId) {
      const h = db
        .prepare('SELECT context_ratio FROM chief_heartbeat_threads WHERE id=?')
        .get(e.threadId);
      if (needsContextCompression(Number(h?.context_ratio)))
        this.sealContext(e.threadId, e.checkpointId);
    }
    if (e.kind !== 'progress' || needsContextCompression(e.contextRatio))
      this.schedule();
  }
  private schedule() {
    if (!this.timer || this.stopped || this.queued) return;
    this.queued = true;
    setImmediate(() => {
      this.queued = false;
      if (!this.stopped)
        void this.trigger().catch(error => {
          if (!this.stopped)
            this.store.db
              .prepare('UPDATE chief_heartbeat_state SET result=? WHERE id=1')
              .run(String(error).slice(0, 500));
        });
    });
  }
  trigger(): Promise<void> {
    if (this.stopped || this.status().paused) return Promise.resolve();
    if (!this.active)
      this.active = this.inspect().finally(() => {
        this.active = null;
      });
    return this.active;
  }
  private hasTable(name: string): boolean {
    return Boolean(
      this.store.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1",
        )
        .get(name),
    );
  }

  private probeThreadLivenessById(threadId: string): ProcessLivenessVerdict {
    const thread = listChiefThreads(this.store).find(t => t.id === threadId);
    if (!thread) return 'unverifiable';
    return this.probeThreadLiveness(thread);
  }

  private threadOrcaTaskId(threadId: string): string | null {
    const row = this.store.db
      .prepare('SELECT orca_task_id FROM chief_threads WHERE id=?')
      .get(threadId) as {orca_task_id?: unknown} | undefined;
    return typeof row?.orca_task_id === 'string' && row.orca_task_id
      ? row.orca_task_id
      : null;
  }

  private threadDispatchId(threadId: string): string | null {
    const row = this.store.db
      .prepare('SELECT dispatch_id FROM chief_threads WHERE id=?')
      .get(threadId) as {dispatch_id?: unknown} | undefined;
    return typeof row?.dispatch_id === 'string' && row.dispatch_id
      ? row.dispatch_id
      : null;
  }

  private probeThreadLiveness(t: Thread): ProcessLivenessVerdict {
    if (
      t.status === 'done' ||
      t.status === 'ready' ||
      t.status === 'archived'
    ) {
      return 'exited';
    }
    const db = this.store.db;
    const dispatchId = this.threadDispatchId(t.id);
    if (dispatchId && this.hasTable('orch_dispatch_outbox')) {
      const outbox = db
        .prepare(
          'SELECT outbox_state, process_state FROM orch_dispatch_outbox WHERE dispatch_id=?',
        )
        .get(dispatchId) as
        {outbox_state?: string; process_state?: string} | undefined;
      if (outbox) {
        if (
          outbox.outbox_state === 'unverifiable' ||
          outbox.process_state === 'stop_unknown'
        ) {
          return 'unverifiable';
        }
        if (
          outbox.process_state === 'destroyed' ||
          outbox.outbox_state === 'ended' ||
          outbox.outbox_state === 'cancelled'
        ) {
          return 'exited';
        }
        if (
          outbox.process_state === 'alive' &&
          (outbox.outbox_state === 'running' ||
            outbox.outbox_state === 'queued')
        ) {
          return 'live';
        }
      }
    }
    const prior = this.supervisor.getSnapshot(t.id);
    if (prior?.processLiveness === 'exited') {
      return 'exited';
    }
    if (t.status === 'failed' && !t.operation && !t.terminalId) {
      return 'exited';
    }
    return 'unverifiable';
  }

  private emitCoordinatorEscalation(
    t: Thread,
    dispatchId: string | null,
    token: string,
    reason: string,
    body: string,
  ): void {
    if (!dispatchId || !this.hasTable('orch_dispatches')) return;
    const db = this.store.db;
    const row = db
      .prepare(
        `SELECT d.run_id, r.coordinator_handle
         FROM orch_dispatches d
         JOIN orch_runs r ON r.id=d.run_id
         JOIN orch_chief_batches b ON b.run_id=d.run_id
         WHERE d.id=? AND b.phase IN ('collecting','waiting','resuming')`,
      )
      .get(dispatchId) as
      {run_id?: string; coordinator_handle?: string} | undefined;
    if (!row?.run_id) return;
    const runId = String(row.run_id);
    const toHandle = String(row.coordinator_handle || 'coordinator');
    const messageId =
      'hb-esc-' +
      createHash('sha256')
        .update(`${t.id}:${token}:${reason}`)
        .digest('hex')
        .slice(0, 16);
    db.prepare(
      `INSERT OR IGNORE INTO orch_messages(
        id, run_id, from_handle, to_handle, type, priority, subject, body, thread_id, payload_json, read, delivered_at, created_at
      ) VALUES (?, ?, ?, ?, 'escalation', 'high', ?, ?, ?, ?, 0, NULL, ?)`,
    ).run(
      messageId,
      runId,
      `bot:${t.botId}`,
      toHandle,
      `${t.title} 监督状态异常（${reason}）`,
      body,
      t.id,
      JSON.stringify({
        threadId: t.id,
        dispatchId,
        botId: t.botId,
        reason,
        source: 'unified-execution-supervisor',
      }),
      now(),
    );
    this.master.collab.onChiefBatchReady?.(runId);
  }

  private async inspect() {
    const db = this.store.db;
    const checklist = this.master.botWorkspaces.readDocument(
      'chief-supervisor',
      'HEARTBEAT.md',
    );
    if (!checklist.trim()) {
      db.prepare(
        'UPDATE chief_heartbeat_state SET last_checked=?,result=? WHERE id=1',
      ).run(now(), '巡检清单为空');
      return;
    }
    const configured = checklist.match(
      /^\s*stall_timeout_seconds\s*=\s*(\d+)\s*$/m,
    );
    const timeoutSeconds = configured
      ? Math.min(7200, Math.max(30, Number(configured[1])))
      : 300;
    const timeoutMs = timeoutSeconds * 1000;
    const hasQuestionsTable = this.hasTable('orch_questions');
    let actions = 0;
    const allThreads = listChiefThreads(this.store);
    const doneTitleKeys = new Set(
      allThreads
        .filter(th => th.status === 'done' || th.status === 'ready')
        .map(th => `${th.sessionId}::${th.title.trim().toLowerCase()}`),
    );
    for (const t of allThreads) {
      if (this.stopped || this.status().paused) break;
      if (
        t.status === 'done' ||
        t.status === 'ready' ||
        t.status === 'archived'
      ) {
        this.supervisor.transition({
          threadId: t.id,
          dispatchId: this.threadDispatchId(t.id),
          edge: 'worker_settled',
        });
        const alert = this.store.suite.getInboxItem('health-' + t.id);
        if (alert && !alert.resolved) {
          this.store.suite.updateInboxItem(alert.id, {
            resolved: true,
            resolutionNote: '该线程已恢复完成，巡检告警自动归档。',
          });
        }
        continue;
      }
      if (
        t.status === 'failed' &&
        doneTitleKeys.has(`${t.sessionId}::${t.title.trim().toLowerCase()}`)
      ) {
        this.supervisor.transition({
          threadId: t.id,
          dispatchId: this.threadDispatchId(t.id),
          edge: 'worker_settled',
        });
        const alert = this.store.suite.getInboxItem('health-' + t.id);
        if (alert && !alert.resolved) {
          this.store.suite.updateInboxItem(alert.id, {
            resolved: true,
            resolutionNote: '同任务后续线程已完成，旧故障告警自动归档。',
          });
        }
        continue;
      }
      const h = db
        .prepare('SELECT * FROM chief_heartbeat_threads WHERE id=?')
        .get(t.id) as Record<string, unknown> | undefined;
      const priorSnap = this.supervisor.getSnapshot(t.id);
      if (!h && !priorSnap) continue;
      if (h?.last_signal === 'blocked' && t.status === 'failed') continue;

      const nowMs = Date.now();
      const hasPendingApproval = Boolean(
        db
          .prepare(
            "SELECT 1 FROM v4_command_approvals WHERE thread_id=? AND worker_scope=1 AND status='pending'",
          )
          .get(t.id) ||
        db
          .prepare(
            "SELECT json_extract(data_json,'$.prompt.id') AS id FROM chief_thread_events WHERE thread_id=? AND kind='native-prompt' AND json_extract(data_json,'$.prompt.status')='pending'",
          )
          .all(t.id)
          .some(
            row =>
              typeof row.id === 'string' && isNativeProviderPromptLive(row.id),
          ),
      );
      const dispatchId = this.threadDispatchId(t.id);
      const hasPendingQuestion = Boolean(
        dispatchId &&
        hasQuestionsTable &&
        db
          .prepare(
            "SELECT 1 FROM orch_questions WHERE dispatch_id=? AND status='pending'",
          )
          .get(dispatchId),
      );
      const hasActiveToolOrTerminal = Boolean(t.terminalId || t.activeTool);
      const liveness = this.probeThreadLiveness(t);
      const lastProgressAtMs =
        typeof h?.last_progress === 'string'
          ? Date.parse(h.last_progress)
          : undefined;

      this.supervisor.syncObservedSignals(t.id, {
        dispatchId,
        status: t.status,
        lastProgressAtMs,
        hasActiveToolOrTerminal,
        hasPendingApproval,
        hasPendingQuestion,
        consecutiveFailures: Number(h?.consecutive ?? 0),
        retriesUsed: Number(h?.retries ?? 0),
        liveness,
        atMs: nowMs,
      });
      this.supervisor.evaluateThread(t.id, nowMs, timeoutMs);
      const snap = this.supervisor.getSnapshot(t.id, nowMs);
      if (!snap) continue;

      const failed = t.status === 'failed' && h?.last_signal === 'failed';
      const supervisorStalled =
        snap.phase === 'stalled_or_lost' && h?.last_signal !== 'blocked';
      const overdue =
        t.status === 'running' &&
        !snap.modelSilencePaused &&
        !snap.isDeliberateRest &&
        snap.modelSilenceMs > timeoutMs;

      if (!failed && !overdue && !supervisorStalled) continue;

      if (
        overdue ||
        (supervisorStalled &&
          (snap.lastStallReason === 'unsettled_turn_stop' ||
            snap.lastStallReason === 'model_silence_timeout'))
      ) {
        publishThreadSnapshot(this.store, this.master, t.id);
        publishThreadEvent(this.master, t.sessionId, {
          id: 'hb-' + Date.now(),
          threadId: t.id,
          kind: 'stalled',
          summary:
            snap.lastStallReason === 'unsettled_turn_stop'
              ? '子线程回合提前结束且未提交结算回执，统一监督状态机正在介入'
              : `线程已超过 ${timeoutSeconds}s 无新进展，巡检正在介入`,
          data: {
            timeoutSeconds,
            lastProgress: h?.last_progress ?? null,
            phase: snap.phase,
            stallReason: snap.lastStallReason,
            liveness,
          },
          createdAt: now(),
        });
      }

      if (!h) {
        db.prepare(
          'INSERT OR IGNORE INTO chief_heartbeat_threads(id,last_progress,last_signal) VALUES(?,?,?)',
        ).run(t.id, now(), 'stalled');
      }
      const row = (h ??
        db
          .prepare('SELECT * FROM chief_heartbeat_threads WHERE id=?')
          .get(t.id)) as Record<string, unknown>;
      const token = [
        row.fingerprint || snap.lastStallReason || 'stalled',
        row.last_progress || String(snap.updatedAtMs),
        row.consecutive ?? snap.consecutiveSameFailure,
      ].join('/');
      if (row.acted_on === token) continue;
      actions++;

      const managedDraft = t.targetFiles.some(file =>
        file.startsWith('docs/changes/'),
      );
      const boundTask = Boolean(
        db
          .prepare(
            "SELECT 1 FROM chief_thread_events WHERE thread_id=? AND kind IN ('frozen-task-binding','local-task-binding')",
          )
          .get(t.id),
      );
      const orcaTaskId = this.threadOrcaTaskId(t.id);
      const budget =
        boundTask && orcaTaskId && this.hasTable('orch_coding_budget')
          ? codingBudget(db, orcaTaskId)
          : undefined;
      const budgetExhaustedReason =
        budget?.reason && BUDGET_EXHAUSTED_REASONS.has(budget.reason)
          ? budget.reason
          : null;
      const settledDispatch = Boolean(
        failed &&
        db
          .prepare(
            `SELECT 1 FROM chief_threads th JOIN orch_dispatches d ON d.id=th.dispatch_id
         JOIN orch_chief_batches b ON b.run_id=d.run_id
         WHERE th.id=? AND d.status IN ('completed','failed','circuit_broken')`,
          )
          .get(t.id),
      );
      const repeatedFailure = Boolean(
        stalledWorker(Number(row.consecutive ?? 0), null, false) ||
        snap.circuitBroken,
      );
      const decision = this.supervisor.decideRecovery(t.id, {
        liveness,
        retriesUsed: Number(row.retries ?? 0),
        managedDraft,
        boundTask,
        settledDispatch,
        hasOperation: Boolean(t.operation),
        hasCheckpoint: Boolean(row.checkpoint_id),
        repeatedFailure,
        budgetExhaustedReason,
        reason:
          snap.lastStallReason ?? (failed ? 'worker_failed' : 'model_silence'),
        atMs: nowMs,
      });

      if (decision.action === 'resume') {
        db.prepare(
          'UPDATE chief_heartbeat_threads SET retries=?,acted_on=? WHERE id=?',
        ).run(decision.attempt, token, t.id);
        try {
          await this.master.chiefTools.execute(
            'thread_steer',
            {
              threadId: t.id,
              action: 'continue',
              instruction:
                decision.diagnosticPrompt ??
                '根据原始授权原位重试上一项未完成的操作一次。',
            },
            {
              sourceSessionId: t.sourceSessionId,
              sourcePostId: t.sourcePostId,
              channelId: t.channelId,
              language: 'zh-CN',
              readOnly: false,
              authorizedRepoIds: [t.repoId],
              callId: 'heartbeat-' + t.id + '-' + token,
            },
          );
          continue;
        } catch (error) {
          this.master.botWorkspaces.appendDailyMemory(
            'chief-supervisor',
            '重试未完成 ' + t.id + ' ' + String(error).slice(0, 300),
          );
        }
      } else if (decision.action === 'rollback' && row.checkpoint_id) {
        db.prepare(
          'UPDATE chief_heartbeat_threads SET acted_on=? WHERE id=?',
        ).run(token, t.id);
        try {
          await this.master.chiefTools.execute(
            'thread_steer',
            {
              threadId: t.id,
              action: 'rollback',
              checkpointId: String(row.checkpoint_id),
              instruction:
                decision.diagnosticPrompt ??
                '恢复到已验证的线程检查点，保留原候选。',
            },
            {
              sourceSessionId: t.sourceSessionId,
              sourcePostId: t.sourcePostId,
              channelId: t.channelId,
              language: 'zh-CN',
              readOnly: false,
              authorizedRepoIds: [t.repoId],
              callId: 'rollback-' + t.id + '-' + token,
            },
          );
          continue;
        } catch (error) {
          this.master.botWorkspaces.appendDailyMemory(
            'chief-supervisor',
            '回退未完成 ' + t.id + ' ' + String(error).slice(0, 300),
          );
        }
      }

      const alertBody =
        liveness === 'unverifiable'
          ? (decision.diagnosticPrompt ??
            '线程进程活性无法核验（unverifiable），禁止自动重派写线程，请核查后人工或协调器介入。')
          : budgetExhaustedReason
            ? (decision.diagnosticPrompt ??
              `绑定任务编码预算已受限（${budgetExhaustedReason}），已跳过自动续跑并上报。`)
            : t.error ||
              decision.diagnosticPrompt ||
              '线程持续没有新输出，自动恢复条件不足。';
      const itemId = 'health-' + t.id;
      const previousAlert = this.store.suite.getInboxItem(itemId);
      if (previousAlert?.resolved)
        this.store.suite.updateInboxItem(itemId, {
          resolved: false,
          read: false,
          resolutionNote: null,
        });
      if (!previousAlert) {
        this.store.suite.createInboxItem({
          id: itemId,
          sessionId: t.sessionId,
          category: 'escalations',
          severity: 'high',
          title: t.title + '需要处理',
          body: alertBody,
          sourceLabel: '总管巡检',
          entityType: 'thread',
          entityId: t.id,
        });
      }
      if (!settledDispatch) {
        this.emitCoordinatorEscalation(
          t,
          dispatchId,
          token,
          decision.reason,
          alertBody,
        );
      }
      db.prepare(
        'UPDATE chief_heartbeat_threads SET acted_on=? WHERE id=?',
      ).run(token, t.id);
    }
    const result = actions ? '已处理 ' + actions + ' 项异常' : 'HEARTBEAT_OK';
    this.master.botWorkspaces.appendDailyMemory('chief-supervisor', result);
    db.prepare(
      'UPDATE chief_heartbeat_state SET last_checked=?,result=? WHERE id=1',
    ).run(now(), result);
  }
}
