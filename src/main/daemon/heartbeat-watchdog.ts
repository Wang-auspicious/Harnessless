import {needsContextCompression, stalledWorker} from './runtime-watchdog.ts';
import {createHash} from 'node:crypto';
import type {MasterAgentEngine} from '../bots/master-agent.ts';
import {listChiefThreads} from '../bots/chief-thread-tools.ts';
import {
  publishThreadEvent,
  publishThreadSnapshot,
} from '../bots/thread-projection.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {isNativeProviderPromptLive} from '../providers/native-provider-prompts.ts';
import {codingScopeConflict} from '../spec-workflow/initial-verification.ts';

interface Observation {
  threadId: string;
  kind: 'progress' | 'failed' | 'blocked' | 'verified';
  detail?: string;
  contextRatio?: number;
  checkpointId?: string;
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
  private active: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private queued = false;
  constructor(store: ForgeStore, master: MasterAgentEngine) {
    this.store = store;
    this.master = master;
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
    await this.active;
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
    db.prepare(
      'INSERT OR IGNORE INTO chief_heartbeat_threads(id,last_progress) VALUES(?,?)',
    ).run(e.threadId, time);
    if (e.kind === 'failed') {
      const fp = failureFingerprint(e.detail);
      db.prepare(
        "UPDATE chief_heartbeat_threads SET last_signal='failed',consecutive=CASE WHEN fingerprint=? THEN consecutive+1 ELSE 1 END, fingerprint=? WHERE id=?",
      ).run(fp, fp, e.threadId);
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
        }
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
        .get(t.id);
      if (!h) continue;
      const overdue =
        t.status === 'running' &&
        Date.now() - Date.parse(String(h.last_progress)) >
          timeoutSeconds * 1000;
      const failed = t.status === 'failed' && h.last_signal === 'failed';
      if (!failed && !overdue) continue;
      if (
        overdue &&
        (t.terminalId ||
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
                typeof row.id === 'string' &&
                isNativeProviderPromptLive(row.id),
            ))
      )
        continue;
      if (overdue) {
        publishThreadSnapshot(this.store, this.master, t.id);
        publishThreadEvent(this.master, t.sessionId, {
          id: 'hb-' + Date.now(),
          threadId: t.id,
          kind: 'stalled',
          summary: `线程已超过 ${timeoutSeconds}s 无新进展，巡检正在介入`,
          data: {timeoutSeconds, lastProgress: h.last_progress},
          createdAt: now(),
        });
      }
      const token = [
        h.fingerprint || 'stalled',
        h.last_progress,
        h.consecutive,
      ].join('/');
      if (h.acted_on === token) continue;
      db.prepare(
        'UPDATE chief_heartbeat_threads SET acted_on=? WHERE id=?',
      ).run(token, t.id);
      actions++;
      // Managed work must use the current binding for every retry.
      const managedDraft = t.targetFiles.some(file =>
        file.startsWith('docs/changes/'),
      );
      const boundTask = db
        .prepare(
          "SELECT 1 FROM chief_thread_events WHERE thread_id=? AND kind IN ('frozen-task-binding','local-task-binding')",
        )
        .get(t.id);
      const settledDispatch =
        failed &&
        db
          .prepare(
            `SELECT 1 FROM chief_threads th JOIN orch_dispatches d ON d.id=th.dispatch_id
         JOIN orch_chief_batches b ON b.run_id=d.run_id
         WHERE th.id=? AND d.status IN ('completed','failed','circuit_broken')`,
          )
          .get(t.id);
      if (
        !managedDraft &&
        !boundTask &&
        !settledDispatch &&
        !h.retries &&
        !stalledWorker(Number(h.consecutive), null, false) &&
        !t.operation
      ) {
        db.prepare(
          'UPDATE chief_heartbeat_threads SET retries=1 WHERE id=?',
        ).run(t.id);
        try {
          await this.master.chiefTools.execute(
            'thread_steer',
            {
              threadId: t.id,
              action: 'continue',
              instruction: '根据原始授权重试上一项未完成的操作一次。',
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
      }
      if (
        !managedDraft &&
        !boundTask &&
        !settledDispatch &&
        h.checkpoint_id &&
        !t.operation
      ) {
        try {
          await this.master.chiefTools.execute(
            'thread_steer',
            {
              threadId: t.id,
              action: 'rollback',
              checkpointId: String(h.checkpoint_id),
              instruction: '恢复到已验证的线程检查点，保留原候选。',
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
          body: t.error || '线程持续没有新输出，自动恢复条件不足。',
          sourceLabel: '总管巡检',
          entityType: 'thread',
          entityId: t.id,
        });
      }
    }
    const result = actions ? '已处理 ' + actions + ' 项异常' : 'HEARTBEAT_OK';
    this.master.botWorkspaces.appendDailyMemory('chief-supervisor', result);
    db.prepare(
      'UPDATE chief_heartbeat_state SET last_checked=?,result=? WHERE id=1',
    ).run(now(), result);
  }
}
