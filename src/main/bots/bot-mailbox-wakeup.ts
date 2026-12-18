import {
  botHomeRoomId,
  isBotHomeRoom,
  type IncomingMailReceiptItem,
} from '../../shared/bot-group.ts';
import type {OrchMessageRecord} from '../orchestration/types.ts';
import type {OrchestrationStore} from '../orchestration/store.ts';
import type {
  BotGroupRuntime,
  BotTurnRequester,
  BotTurnSettledEvent,
} from './bot-group-runtime.ts';

export interface WakeLatencyReceipt {
  readonly targetHandle: string;
  readonly botId: string;
  readonly runId: string;
  readonly batchCount: number;
  readonly enqueuedAtMs: number;
  readonly wokeAtMs: number;
  readonly latencyMs: number;
  readonly mailIds: readonly string[];
}

export interface BotMailboxWakeupOptions {
  readonly orchestration: OrchestrationStore;
  readonly botGroups: Pick<
    BotGroupRuntime,
    'isGroupBusy' | 'deliverMailboxWake' | 'onTurnSettled'
  >;
  readonly hasActiveWorkersForBot: (botId: string, groupId: string) => boolean;
  readonly onDelegationSettled?: (req: BotTurnRequester) => void;
  readonly onWakeProjectRun: (runId: string) => void;
  readonly burstWindowMs?: number;
  readonly onWakeRecorded?: (receipt: WakeLatencyReceipt) => void;
}

interface PendingMailBucket {
  readonly targetHandle: string;
  readonly botId: string;
  readonly targetGroupId: string;
  readonly runId: string;
  readonly firstEnqueuedAtMs: number;
  readonly mails: OrchMessageRecord[];
  timer: ReturnType<typeof setTimeout> | null;
  parkedOnBusy: boolean;
}

function parseBotHandle(handle: string | null | undefined): string | null {
  const raw = (handle ?? '').trim();
  if (!raw.startsWith('bot:')) return null;
  const rest = raw.slice(4);
  if (!rest || rest.includes(':')) return null;
  return rest;
}

/**
 * Millisecond event-driven mailbox router:
 * - Subscribes directly to `OrchestrationStore.subscribeMailArrived` (zero polling).
 * - Coalesces simultaneous arrivals into one batch card per recipient turn (`burstWindowMs`).
 * - Parks arrivals when the target Bot is mid-turn and flushes immediately on `onTurnSettled`.
 * - Bridges async Bot-to-Bot delegations (`BotTurnRequester`) cleanly, waiting if the specialist
 *   Bot spawned pure native CLI workers until the specialist synthesizes their results.
 */
export class BotMailboxWakeup {
  private readonly orchestration: OrchestrationStore;
  private readonly botGroups: BotMailboxWakeupOptions['botGroups'];
  private readonly hasActiveWorkersForBot: (
    botId: string,
    groupId: string,
  ) => boolean;
  private readonly onDelegationSettled: BotMailboxWakeupOptions['onDelegationSettled'];
  private readonly onWakeProjectRun: (runId: string) => void;
  private readonly burstWindowMs: number;
  private readonly onWakeRecorded?: (receipt: WakeLatencyReceipt) => void;

  private readonly buckets = new Map<string, PendingMailBucket>();
  private readonly parkedDelegationsByHome = new Map<
    string,
    BotTurnRequester[]
  >();
  private readonly recentReceipts: WakeLatencyReceipt[] = [];
  private unsubMail: (() => void) | null = null;
  private unsubTurn: (() => void) | null = null;
  private stopped = false;

  constructor(options: BotMailboxWakeupOptions) {
    this.orchestration = options.orchestration;
    this.botGroups = options.botGroups;
    this.hasActiveWorkersForBot = options.hasActiveWorkersForBot;
    this.onDelegationSettled = options.onDelegationSettled;
    this.onWakeProjectRun = options.onWakeProjectRun;
    this.burstWindowMs = Math.max(0, options.burstWindowMs ?? 50);
    this.onWakeRecorded = options.onWakeRecorded;
  }

  start(): void {
    if (this.unsubMail) return;
    this.stopped = false;
    this.unsubMail = this.orchestration.subscribeMailArrived(msg => {
      this.handleMailArrived(msg);
    });
    this.unsubTurn = this.botGroups.onTurnSettled(ev => {
      this.handleBotTurnSettled(ev);
    });
  }

  stop(): void {
    this.stopped = true;
    this.unsubMail?.();
    this.unsubMail = null;
    this.unsubTurn?.();
    this.unsubTurn = null;
    for (const bucket of this.buckets.values()) {
      if (bucket.timer) clearTimeout(bucket.timer);
    }
    this.buckets.clear();
    this.parkedDelegationsByHome.clear();
  }

  getRecentReceipts(): readonly WakeLatencyReceipt[] {
    return this.recentReceipts;
  }

  private handleMailArrived(msg: OrchMessageRecord): void {
    if (this.stopped) return;
    const toHandle = msg.toHandle?.trim() ?? '';
    const botId = parseBotHandle(toHandle);
    if (!botId) return;

    // Project workspace runs coordinated by chief-supervisor wake the project session directly.
    const run = this.orchestration.getRun(msg.runId);
    if (
      botId === 'chief-supervisor' &&
      run?.sessionId &&
      !run.sessionId.startsWith('home-')
    ) {
      const nowMs = Date.now();
      const receipt: WakeLatencyReceipt = {
        targetHandle: toHandle,
        botId,
        runId: msg.runId,
        batchCount: 1,
        enqueuedAtMs: nowMs,
        wokeAtMs: nowMs,
        latencyMs: 0,
        mailIds: [msg.id],
      };
      this.recordReceipt(receipt);
      this.onWakeProjectRun(msg.runId);
      return;
    }

    const targetGroupId =
      run?.sessionId && isBotHomeRoom(run.sessionId)
        ? run.sessionId
        : botHomeRoomId(botId);
    const bucketKey = `${toHandle}:${targetGroupId}`;
    let bucket = this.buckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        targetHandle: toHandle,
        botId,
        targetGroupId,
        runId: msg.runId,
        firstEnqueuedAtMs: Date.now(),
        mails: [],
        timer: null,
        parkedOnBusy: false,
      };
      this.buckets.set(bucketKey, bucket);
    }
    if (!bucket.mails.some(m => m.id === msg.id)) {
      bucket.mails.push(msg);
    }

    if (this.botGroups.isGroupBusy(targetGroupId)) {
      bucket.parkedOnBusy = true;
      if (bucket.timer) {
        clearTimeout(bucket.timer);
        bucket.timer = null;
      }
      return;
    }

    if (!bucket.timer) {
      bucket.timer = setTimeout(() => {
        bucket!.timer = null;
        void this.flushBucket(bucketKey);
      }, this.burstWindowMs);
      bucket.timer.unref?.();
    }
  }

  private handleBotTurnSettled(ev: BotTurnSettledEvent): void {
    if (this.stopped) return;

    // 1. Complete or park async Bot-to-Bot delegations.
    const requesters: BotTurnRequester[] = [];
    if (ev.requester) {
      requesters.push(ev.requester);
    }
    const parked =
      ev.requester || ev.coldReview
        ? undefined
        : this.parkedDelegationsByHome.get(ev.groupId);
    if (parked?.length) {
      requesters.push(...parked);
      this.parkedDelegationsByHome.delete(ev.groupId);
    }

    if (requesters.length > 0) {
      const stillWaitingWorkers =
        ev.status === 'completed' &&
        !ev.coldReview &&
        this.hasActiveWorkersForBot(ev.botId, ev.groupId);
      if (stillWaitingWorkers) {
        // Keep delegation open until this specialist Bot synthesizes its spawned worker threads.
        this.parkedDelegationsByHome.set(ev.groupId, [
          ...(this.parkedDelegationsByHome.get(ev.groupId) ?? []),
          ...requesters,
        ]);
      } else {
        for (const req of requesters) {
          this.deliverDelegationReply(ev, req);
        }
      }
    }

    // 2. Immediately flush any mailbox arrivals parked while this Bot was busy (0ms idle edge).
    const exactKey = `bot:${ev.botId}:${ev.groupId}`;
    const fallbackKey = `bot:${ev.botId}:${botHomeRoomId(ev.botId)}`;
    const bucketKey = this.buckets.has(exactKey) ? exactKey : fallbackKey;
    const bucket = this.buckets.get(bucketKey);
    if (
      bucket &&
      bucket.parkedOnBusy &&
      !this.botGroups.isGroupBusy(bucket.targetGroupId)
    ) {
      bucket.parkedOnBusy = false;
      void this.flushBucket(bucketKey);
    }
  }

  private deliverDelegationReply(
    ev: BotTurnSettledEvent,
    req: BotTurnRequester,
  ): void {
    if (!req.runId) return;
    const summaryBody =
      ev.status === 'completed'
        ? ev.reply || `（${ev.botName} 已完成处理）`
        : `执行失败：${ev.error || '未知错误'}`;
    try {
      this.orchestration.sendMessage({
        runId: req.runId,
        fromHandle: `bot:${ev.botId}`,
        toHandle: req.handle,
        type: 'worker_done',
        priority: ev.status === 'failed' ? 'high' : 'normal',
        dispatchCapability: req.dispatchCapability,
        subject: `${ev.botName} ${ev.status === 'completed' ? '回复' : '失败'}`,
        body: summaryBody,
        threadId: ev.groupId,
        payload: {
          botId: ev.botId,
          botName: ev.botName,
          groupId: ev.groupId,
          messageId: ev.messageId,
          taskId: req.taskId,
          dispatchId: req.dispatchId,
          toolCallsCount: ev.toolCallsCount,
          durationMs: ev.durationMs,
          settledAtMs: ev.settledAtMs,
          outcome: ev.status === 'completed' ? 'succeeded' : 'failed',
          ...(ev.status === 'stopped'
            ? {
                supervisionAudit: {
                  canAutoContinue: false,
                  escalationSummary:
                    'The Bot turn was stopped. Do not resume it without a new user request.',
                },
              }
            : {}),
        },
      });
    } catch {
      // Ignore duplicate settlement.
      return;
    }
    this.onDelegationSettled?.(req);
  }

  private async flushBucket(bucketKey: string): Promise<void> {
    if (this.stopped) return;
    const bucket = this.buckets.get(bucketKey);
    if (!bucket || bucket.mails.length === 0) return;

    const homeGroupId = bucket.targetGroupId || botHomeRoomId(bucket.botId);
    if (this.botGroups.isGroupBusy(homeGroupId)) {
      bucket.parkedOnBusy = true;
      return;
    }

    this.buckets.delete(bucketKey);
    const mails = bucket.mails.slice();
    const mailIds = mails.map(m => m.id);
    const targetKey = `bot-home:${homeGroupId}`;
    const claim = this.orchestration.claimMailWake({
      targetKey,
      runId: bucket.runId,
    });
    if (!claim.claimed) {
      // Another wake is already in-flight; re-queue on busy edge.
      this.buckets.set(bucketKey, {
        ...bucket,
        mails,
        timer: null,
        parkedOnBusy: true,
      });
      return;
    }

    const wokeAtMs = Date.now();
    const latencyMs = Math.max(0, wokeAtMs - bucket.firstEnqueuedAtMs);
    const mailReceipts: IncomingMailReceiptItem[] = mails.map(m => {
      const sender = (m.fromHandle || 'worker').trim();
      const payloadRec =
        m.payload && typeof m.payload === 'object'
          ? (m.payload as Record<string, unknown>)
          : undefined;
      const payloadBotName =
        typeof payloadRec?.botName === 'string' && payloadRec.botName.trim()
          ? payloadRec.botName.trim()
          : undefined;
      const outcome =
        payloadRec?.outcome === 'failed' || m.type === 'escalation'
          ? 'failed'
          : 'succeeded';
      return {
        id: m.id,
        fromHandle: sender,
        senderName: payloadBotName || sender,
        subject: (m.subject || m.type || '').trim() || undefined,
        type: m.type,
        outcome,
        body: (m.body || '').trim(),
        threadId: m.threadId || undefined,
      };
    });
    const lines = [
      ...mailReceipts.map((item, idx) => {
        const heading =
          mailReceipts.length > 1
            ? `${idx + 1}. **${item.subject || item.type || '回执'}**（来自 \`${item.fromHandle || 'worker'}\`）`
            : `**${item.subject || item.type || '线程回执'}**（来自 \`${item.fromHandle || 'worker'}\`）`;
        const excerpt = item.body.slice(0, 3200);
        return excerpt ? `${heading}\n${excerpt}` : heading;
      }),
      '',
      '请基于以上回执继续处理或给出汇总结论。',
    ];
    const receipt: WakeLatencyReceipt = {
      targetHandle: bucket.targetHandle,
      botId: bucket.botId,
      runId: bucket.runId,
      batchCount: mails.length,
      enqueuedAtMs: bucket.firstEnqueuedAtMs,
      wokeAtMs,
      latencyMs,
      mailIds,
    };
    this.recordReceipt(receipt);
    console.info(
      `[bot-mailbox-wakeup] handle=${bucket.targetHandle} count=${mails.length} latencyMs=${latencyMs}`,
    );

    try {
      await this.botGroups.deliverMailboxWake({
        botId: bucket.botId,
        targetGroupId: homeGroupId,
        text: lines.join('\n'),
        batchCount: mails.length,
        latencyMs,
        mailIds,
        mailReceipts,
      });
    } finally {
      this.orchestration.settleMailWake(targetKey, claim.wakeId);
    }
  }

  private recordReceipt(receipt: WakeLatencyReceipt): void {
    this.recentReceipts.push(receipt);
    if (this.recentReceipts.length > 200) {
      this.recentReceipts.splice(0, this.recentReceipts.length - 200);
    }
    this.onWakeRecorded?.(receipt);
  }
}
