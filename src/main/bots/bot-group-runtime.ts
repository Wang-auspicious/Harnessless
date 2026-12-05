import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {
  MAX_GROUP_CONCURRENT_TURNS,
  MAX_GROUP_HANDOFF_DEPTH,
  MAX_GROUP_HANDOFFS_PER_ROOT,
  botGroupContext,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupReplyMode,
  type BotGroupTurn,
} from '../../shared/bot-group.ts';
import {
  botGroupOwnerTargets,
  botGroupReplyMentions,
  type BotMentionCandidate,
} from '../../shared/bot-group-mentions.ts';
import {
  BOT_QUIET_MARKER,
  isQuietBotResult,
  quietBotResultText,
} from '../../shared/bot-quiet-result.ts';
import type {BotManifest} from '../../shared/bot-workspace.ts';
import {ForgeError} from '../../shared/errors.ts';
import type {ModelGatewayEngine} from '../providers/model-gateway.ts';
import {
  BotGroupStore,
  type AppendMessageInput,
  type PendingGroupDelivery,
} from './bot-group-store.ts';
import type {BotWorkspaceStore} from './bot-workspace.ts';

export interface GroupMemberInvokeInput {
  readonly group: BotGroup;
  readonly bot: BotManifest;
  readonly sessionId: string;
  readonly operationId: string;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly signal: AbortSignal;
}

export interface GroupMemberInvokeResult {
  readonly text: string;
  readonly modelLabel: string;
  readonly error?: string;
}

export interface BotGroupRuntimeOptions {
  readonly db: DatabaseSync;
  readonly botWorkspaces: BotWorkspaceStore;
  readonly gateway: Pick<ModelGatewayEngine, 'invokeAgentModel'>;
  readonly publish?: (event: unknown) => void;
  readonly invokeMember?: (
    input: GroupMemberInvokeInput,
  ) => Promise<GroupMemberInvokeResult>;
}

export class BotGroupRuntime {
  readonly store: BotGroupStore;
  private readonly botWorkspaces: BotWorkspaceStore;
  private readonly gateway: Pick<ModelGatewayEngine, 'invokeAgentModel'>;
  private readonly publish?: (event: unknown) => void;
  private readonly customInvoke?: BotGroupRuntimeOptions['invokeMember'];
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly activeTurns = new Map<
    string,
    {
      readonly groupId: string;
      readonly botId: string;
      readonly sessionId: string;
      readonly controller: AbortController;
    }
  >();
  private readonly inflightTasks = new Set<Promise<void>>();
  private runningTurnSlots = 0;
  private readonly turnSlotWaiters: Array<() => void> = [];

  constructor(options: BotGroupRuntimeOptions) {
    this.store = new BotGroupStore(options.db);
    this.botWorkspaces = options.botWorkspaces;
    this.gateway = options.gateway;
    this.publish = options.publish;
    this.customInvoke = options.invokeMember;
  }

  private enqueue<T>(groupId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(groupId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(groupId, settled);
    void settled.finally(() => {
      if (this.queues.get(groupId) === settled) {
        this.queues.delete(groupId);
      }
    });
    return next;
  }

  private emit(type: string, payload: Record<string, unknown>): void {
    this.publish?.({type, ...payload});
  }

  listGroups(): BotGroup[] {
    return this.store.listGroups();
  }

  getGroup(groupId: string): BotGroup {
    return this.store.requireGroup(groupId);
  }

  createGroup(input: {
    readonly name: string;
    readonly memberBotIds: readonly string[];
    readonly replyMode?: BotGroupReplyMode;
    readonly projectPath?: string;
  }): BotGroup {
    const known = new Set(this.botWorkspaces.list().map(b => b.id));
    for (const botId of input.memberBotIds) {
      if (!known.has(botId)) {
        throw new ForgeError('NOT_FOUND', `Unknown member bot: ${botId}`, 404);
      }
    }
    const group = this.store.createGroup(input);
    this.emit('v4.bot_group.updated', {group});
    return group;
  }

  updateGroup(
    groupId: string,
    patch: Parameters<BotGroupStore['updateGroup']>[1],
  ): BotGroup {
    const previous = this.store.requireGroup(groupId);
    if (patch.memberBotIds) {
      const known = new Set(this.botWorkspaces.list().map(b => b.id));
      for (const botId of patch.memberBotIds) {
        if (!known.has(botId)) {
          throw new ForgeError(
            'NOT_FOUND',
            `Unknown member bot: ${botId}`,
            404,
          );
        }
      }
    }
    const group = this.store.updateGroup(groupId, patch);
    if (patch.memberBotIds) {
      const nextMemberSet = new Set(group.members.map(m => m.botId));
      const removedBotIds = previous.members
        .map(m => m.botId)
        .filter(botId => !nextMemberSet.has(botId));
      if (removedBotIds.length > 0) {
        this.abortAndCancelBots(groupId, removedBotIds);
      }
    }
    this.emit('v4.bot_group.updated', {group});
    return group;
  }

  revokeBotAcrossGroups(botId: string): {
    readonly stoppedOperationIds: readonly string[];
  } {
    const outcome = this.abortAndCancelBots(null, [botId]);
    if (outcome.stoppedOperationIds.length > 0) {
      this.emit('v4.bot_group.member_revoked', {
        botId,
        stoppedOperationIds: outcome.stoppedOperationIds,
      });
    }
    return outcome;
  }

  private abortAndCancelBots(
    groupId: string | null,
    botIds: readonly string[],
  ): {readonly stoppedOperationIds: readonly string[]} {
    const targetSet = new Set(botIds);
    const cancelled = this.store.cancelOperationsForBots(groupId, botIds);
    for (const [opId, active] of this.activeTurns.entries()) {
      if (
        targetSet.has(active.botId) &&
        (groupId === null || active.groupId === groupId)
      ) {
        active.controller.abort();
        this.activeTurns.delete(opId);
      }
    }
    return cancelled;
  }

  private isDeliveryAuthorized(
    delivery: PendingGroupDelivery,
    expectedSessionId: string,
  ): boolean {
    const group = this.store.getGroup(delivery.groupId);
    if (!group) return false;
    const member = group.members.find(m => m.botId === delivery.botId);
    if (!member || member.sessionId !== expectedSessionId) return false;
    if (group.formerSessionIds.includes(expectedSessionId)) return false;
    if (member.stoppedThroughSequence >= delivery.rootSequence) return false;
    const bot = this.botWorkspaces.list().find(b => b.id === delivery.botId);
    if (!bot || bot.status === 'paused') return false;
    return true;
  }

  async deleteGroup(groupId: string): Promise<void> {
    await this.stopGroup(groupId);
    this.store.deleteGroup(groupId);
    this.emit('v4.bot_group.deleted', {groupId});
  }

  listMessages(
    groupId: string,
    threadId = '',
    options?: {readonly limit?: number; readonly beforeSequence?: number},
  ): BotGroupMessage[] {
    this.store.requireGroup(groupId);
    return this.store.listMessages(groupId, threadId, options);
  }

  private memberCandidates(
    group: BotGroup,
    botsById: ReadonlyMap<string, BotManifest>,
  ): BotMentionCandidate[] {
    const out: BotMentionCandidate[] = [];
    for (const m of group.members) {
      const bot = botsById.get(m.botId);
      if (bot) out.push({id: bot.id, name: bot.name});
    }
    return out;
  }

  private buildTurnRecord(bot: BotManifest, sessionId: string): BotGroupTurn {
    return {
      operationId: `gop-${randomUUID().slice(0, 12)}`,
      botId: bot.id,
      botName: bot.name,
      avatar: bot.avatar ?? null,
      avatarColor: bot.avatarColor ?? null,
      avatarOutfit: bot.avatarOutfit ?? null,
      modelLabel: bot.model || bot.primaryCli || 'bot',
      sessionId,
      status: 'queued',
      reply: null,
      startedAt: new Date().toISOString(),
    };
  }

  async sendMessage(input: {
    readonly groupId: string;
    readonly threadId?: string;
    readonly text: string;
    readonly protocolPrompt?: string;
    readonly authorName?: string;
    readonly clientMessageId?: string;
  }): Promise<{
    readonly message: BotGroupMessage;
    readonly deduplicated: boolean;
    readonly wokenBotIds: readonly string[];
  }> {
    const text = input.text.trim();
    if (!text) {
      throw new ForgeError('VALIDATION_ERROR', 'Message text is required', 400);
    }
    const threadId = input.threadId ?? '';
    const result = await this.enqueue(input.groupId, async () => {
      const group = this.store.requireGroup(input.groupId);
      const bots = this.botWorkspaces.list();
      const botsById = new Map(bots.map(b => [b.id, b]));
      const candidates = this.memberCandidates(group, botsById);
      const targetIds = botGroupOwnerTargets(
        text,
        candidates,
        group.replyMode,
      ).filter(id => {
        const bot = botsById.get(id);
        return Boolean(bot && bot.status !== 'paused');
      });

      const history = this.store.listMessages(input.groupId, threadId, {
        limit: 200,
      });
      const turns: BotGroupTurn[] = [];
      const pendingContexts = new Map<string, string>();
      const syntheticOwnerMsg: BotGroupMessage = {
        id: input.clientMessageId || 'pending',
        groupId: input.groupId,
        threadId,
        sequence: Number.MAX_SAFE_INTEGER,
        author: {kind: 'owner', name: input.authorName?.trim() || 'You'},
        text,
        createdAt: new Date().toISOString(),
        rootRequestId: input.clientMessageId || 'pending',
        rootSequence: Number.MAX_SAFE_INTEGER,
        handoffDepth: 0,
        turns: [],
      };

      for (const botId of targetIds) {
        const bot = botsById.get(botId);
        const member = group.members.find(m => m.botId === botId);
        if (!bot || !member) continue;
        const turn = this.buildTurnRecord(bot, member.sessionId);
        turns.push(turn);
        const ctx = [
          botGroupContext([...history, syntheticOwnerMsg], member.sessionId),
          input.protocolPrompt?.trim()
            ? `[Out-of-band room protocol — follow strictly, do not echo verbatim]:\n${input.protocolPrompt.trim()}`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        pendingContexts.set(turn.operationId, ctx);
      }

      return this.store.appendMessageWithPending({
        id: input.clientMessageId,
        groupId: input.groupId,
        threadId,
        author: {kind: 'owner', name: input.authorName?.trim() || 'You'},
        text,
        handoffDepth: 0,
        turns,
        pendingContexts,
      });
    });

    if (!result.deduplicated) {
      this.emit('v4.bot_group.message', {
        groupId: input.groupId,
        message: result.message,
      });
      for (const delivery of result.pending) {
        this.scheduleDelivery(delivery);
      }
    }

    return {
      message: result.message,
      deduplicated: result.deduplicated,
      wokenBotIds: result.message.turns.map(t => t.botId),
    };
  }

  async stopGroup(groupId: string): Promise<{
    readonly stoppedThroughSequence: number;
    readonly stoppedOperationIds: readonly string[];
  }> {
    return this.enqueue(groupId, async () => {
      const outcome = this.store.stopGroup(groupId);
      for (const opId of outcome.stoppedOperationIds) {
        const active = this.activeTurns.get(opId);
        if (active) {
          active.controller.abort();
          this.activeTurns.delete(opId);
        }
      }
      this.emit('v4.bot_group.stopped', {
        groupId,
        stoppedThroughSequence: outcome.stoppedThroughSequence,
      });
      return outcome;
    });
  }

  async rewindGroup(
    groupId: string,
    messageId: string,
  ): Promise<{
    readonly removedCount: number;
    readonly removedText: string;
    readonly stoppedOperationIds: readonly string[];
  }> {
    return this.enqueue(groupId, async () => {
      const outcome = this.store.rewindFromMessage(groupId, messageId);
      for (const opId of outcome.stoppedOperationIds) {
        const active = this.activeTurns.get(opId);
        if (active) {
          active.controller.abort();
          this.activeTurns.delete(opId);
        }
      }
      this.emit('v4.bot_group.updated', {
        group: this.store.getGroup(groupId),
      });
      return outcome;
    });
  }

  recoverOnStartup(): {
    readonly interruptedCount: number;
    readonly droppedStoppedCount: number;
    readonly resumedCount: number;
  } {
    const recovered = this.store.recoverOnStartup();
    for (const delivery of recovered.pending) {
      this.scheduleDelivery(delivery);
    }
    return {
      interruptedCount: recovered.interruptedCount,
      droppedStoppedCount: recovered.droppedStoppedCount,
      resumedCount: recovered.pending.length,
    };
  }

  async waitForIdle(): Promise<void> {
    while (this.inflightTasks.size > 0) {
      await Promise.allSettled(Array.from(this.inflightTasks));
    }
  }

  private async acquireTurnSlot(): Promise<void> {
    if (this.runningTurnSlots < MAX_GROUP_CONCURRENT_TURNS) {
      this.runningTurnSlots += 1;
      return;
    }
    await new Promise<void>(resolve => {
      this.turnSlotWaiters.push(resolve);
    });
    this.runningTurnSlots += 1;
  }

  private releaseTurnSlot(): void {
    this.runningTurnSlots = Math.max(0, this.runningTurnSlots - 1);
    const next = this.turnSlotWaiters.shift();
    if (next) next();
  }

  private scheduleDelivery(delivery: PendingGroupDelivery): void {
    const task = (async () => {
      await this.acquireTurnSlot();
      try {
        await this.executeDelivery(delivery);
      } finally {
        this.releaseTurnSlot();
      }
    })().finally(() => {
      this.inflightTasks.delete(task);
    });
    this.inflightTasks.add(task);
  }

  private async executeDelivery(delivery: PendingGroupDelivery): Promise<void> {
    const claimed = this.store.markOperationRunning(delivery.operationId);
    if (!claimed) return;

    const controller = new AbortController();
    let activeSessionId = '';

    try {
      const group = this.store.getGroup(delivery.groupId);
      if (!group) return;
      const member = group.members.find(m => m.botId === delivery.botId);
      const bot = this.botWorkspaces.list().find(b => b.id === delivery.botId);
      if (!member || !bot || bot.status === 'paused') {
        this.store.updateTurn(delivery.messageId, delivery.operationId, {
          status: 'stopped',
          completedAt: new Date().toISOString(),
        });
        return;
      }
      if (member.stoppedThroughSequence >= delivery.rootSequence) {
        this.store.updateTurn(delivery.messageId, delivery.operationId, {
          status: 'stopped',
          completedAt: new Date().toISOString(),
        });
        return;
      }

      activeSessionId = member.sessionId;
      this.activeTurns.set(delivery.operationId, {
        groupId: delivery.groupId,
        botId: delivery.botId,
        sessionId: activeSessionId,
        controller,
      });

      const peerNames = group.members
        .filter(m => m.botId !== bot.id)
        .map(m => this.botWorkspaces.list().find(b => b.id === m.botId)?.name)
        .filter((name): name is string => Boolean(name));
      const soul = this.botWorkspaces.readDocument(bot.id, 'SOUL.md');
      const systemPrompt = [
        `You are "${bot.name}" participating in a read-only multi-bot room "${group.name}".`,
        peerNames.length > 0
          ? `Other room members you can hand off to via @Name: ${peerNames.join(', ')}.`
          : '',
        'Read-only rule: never claim to have edited files or run destructive commands in this room; code changes must be delegated to isolated worktree workers.',
        'Conciseness rule: lead with your core conclusion in 1 sentence, followed by at most 4 crisp bullet points (keep ordinary room replies under ~180 words). Do not repeat prior room history or restate points another member already covered.',
        'Handoff restraint: only @Name a peer when you have a concrete open question or blocker for them; once your point is complete or consensus is reached, end cleanly without @mentioning anyone.',
        'Tool-free room rule: all relevant context is provided inline in the prompt; respond directly in clean Markdown without attempting file or shell tool calls.',
        `Quiet rule: if you have nothing substantive to add, reply with exactly ${BOT_QUIET_MARKER}.`,
        soul ? `\n---\n${soul.slice(0, 3000)}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const invokeInput: GroupMemberInvokeInput = {
        group,
        bot,
        sessionId: member.sessionId,
        operationId: delivery.operationId,
        systemPrompt,
        userPrompt: delivery.contextText,
        signal: controller.signal,
      };
      const outcome = this.customInvoke
        ? await this.customInvoke(invokeInput)
        : await this.defaultInvokeMember(invokeInput);

      if (
        controller.signal.aborted ||
        !this.isDeliveryAuthorized(delivery, activeSessionId)
      ) {
        const stoppedMsg = this.store.updateTurn(
          delivery.messageId,
          delivery.operationId,
          {
            status: 'stopped',
            completedAt: new Date().toISOString(),
          },
        );
        if (stoppedMsg) {
          this.emit('v4.bot_group.message', {
            groupId: delivery.groupId,
            message: stoppedMsg,
          });
        }
        return;
      }

      const completedAt = new Date().toISOString();
      if (outcome.error && !outcome.text.trim()) {
        const failedMsg = this.store.updateTurn(
          delivery.messageId,
          delivery.operationId,
          {
            status: 'failed',
            error: outcome.error,
            modelLabel: outcome.modelLabel,
            completedAt,
          },
        );
        if (failedMsg) {
          this.emit('v4.bot_group.message', {
            groupId: delivery.groupId,
            message: failedMsg,
          });
        }
        return;
      }

      if (isQuietBotResult(outcome.text)) {
        const quietMsg = this.store.updateTurn(
          delivery.messageId,
          delivery.operationId,
          {
            status: 'completed',
            reply: null,
            quiet: true,
            handedOff: [],
            modelLabel: outcome.modelLabel,
            completedAt,
          },
        );
        if (quietMsg) {
          this.emit('v4.bot_group.message', {
            groupId: delivery.groupId,
            message: quietMsg,
          });
        }
        return;
      }

      const cleanedReply = quietBotResultText(outcome.text).trim();
      const settledMsg = this.store.updateTurn(
        delivery.messageId,
        delivery.operationId,
        {
          status: 'completed',
          reply: cleanedReply,
          quiet: false,
          modelLabel: outcome.modelLabel,
          completedAt,
        },
      );
      if (settledMsg) {
        this.emit('v4.bot_group.message', {
          groupId: delivery.groupId,
          message: settledMsg,
        });
        await this.handOffMentions(
          delivery.groupId,
          delivery.messageId,
          delivery.operationId,
          cleanedReply,
        );
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const msg = this.store.updateTurn(
          delivery.messageId,
          delivery.operationId,
          {
            status: 'failed',
            error: error instanceof Error ? error.message : String(error),
            completedAt: new Date().toISOString(),
          },
        );
        if (msg) {
          this.emit('v4.bot_group.message', {
            groupId: delivery.groupId,
            message: msg,
          });
        }
      }
    } finally {
      this.activeTurns.delete(delivery.operationId);
    }
  }

  private async defaultInvokeMember(
    input: GroupMemberInvokeInput,
  ): Promise<GroupMemberInvokeResult> {
    const offlineDeterministic =
      process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] === '1';
    const res = await this.gateway.invokeAgentModel({
      agentId: input.bot.id,
      allowCli: !offlineDeterministic,
      toolFree: true,
      enableTools: false,
      cliOverride: input.bot.primaryCli,
      modelOverride: input.bot.model || undefined,
      cwd: input.group.projectPath || undefined,
      cliTimeoutMs: 120_000,
      systemPrompt: input.systemPrompt,
      userPrompt: input.userPrompt,
    });
    return {
      text: res.text ?? '',
      modelLabel: res.modelLabel,
      error: res.error ?? undefined,
    };
  }

  async handOffMentions(
    groupId: string,
    messageId: string,
    operationId: string,
    replyText: string,
  ): Promise<readonly string[]> {
    const scheduled = await this.enqueue(groupId, async () => {
      const group = this.store.getGroup(groupId);
      const msg = this.store.getMessage(messageId);
      if (!group || !msg)
        return {targets: [] as string[], pending: [] as PendingGroupDelivery[]};
      const turn = msg.turns.find(t => t.operationId === operationId);
      if (!turn || turn.handedOff !== undefined) {
        return {targets: [] as string[], pending: [] as PendingGroupDelivery[]};
      }
      const speakerMember = group.members.find(
        m => m.botId === turn.botId && m.sessionId === turn.sessionId,
      );
      if (
        !speakerMember ||
        speakerMember.stoppedThroughSequence >= msg.rootSequence
      ) {
        this.store.commitHandoffs({
          sourceMessageId: messageId,
          sourceOperationId: operationId,
          targetBotIds: [],
          followUps: [],
        });
        return {targets: [] as string[], pending: [] as PendingGroupDelivery[]};
      }

      const bots = this.botWorkspaces.list();
      const botsById = new Map(bots.map(b => [b.id, b]));
      const mailed = new Set(turn.mailed ?? []);
      const candidates = this.memberCandidates(group, botsById);
      const targets = botGroupReplyMentions(replyText, candidates, turn.botId)
        .map(hit => hit.id)
        .filter(id => {
          if (mailed.has(id)) return false;
          const bot = botsById.get(id);
          const member = group.members.find(m => m.botId === id);
          return Boolean(
            bot &&
            bot.status !== 'paused' &&
            member &&
            member.stoppedThroughSequence < msg.rootSequence,
          );
        });

      if (targets.length === 0) {
        this.store.commitHandoffs({
          sourceMessageId: messageId,
          sourceOperationId: operationId,
          targetBotIds: [],
          followUps: [],
        });
        return {targets: [] as string[], pending: [] as PendingGroupDelivery[]};
      }

      const history = this.store.listMessages(groupId, msg.threadId, {
        limit: 200,
      });
      const existingRootHandoffs = history.filter(
        m =>
          m.rootRequestId === msg.rootRequestId &&
          m.handoffDepth > 0 &&
          m.author.kind === 'bot',
      ).length;
      const capNoticeId = `handoff-cap:root:${msg.rootRequestId}`;
      const hasCapNotice = history.some(m => m.id === capNoticeId);
      const remainingBudget = Math.max(
        0,
        MAX_GROUP_HANDOFFS_PER_ROOT - existingRootHandoffs,
      );

      if (msg.handoffDepth >= MAX_GROUP_HANDOFF_DEPTH || remainingBudget <= 0) {
        const reasonText =
          msg.handoffDepth >= MAX_GROUP_HANDOFF_DEPTH
            ? `自动接力已达 ${MAX_GROUP_HANDOFF_DEPTH} 轮上限并暂停`
            : `自动接力已达 ${MAX_GROUP_HANDOFFS_PER_ROOT} 次上限并暂停`;
        this.store.commitHandoffs({
          sourceMessageId: messageId,
          sourceOperationId: operationId,
          targetBotIds: [],
          followUps: hasCapNotice
            ? []
            : [
                {
                  id: capNoticeId,
                  groupId,
                  threadId: msg.threadId,
                  author: {kind: 'system', name: 'System'},
                  text: reasonText,
                  rootRequestId: msg.rootRequestId,
                  rootSequence: msg.rootSequence,
                  handoffDepth: msg.handoffDepth,
                  turns: [],
                  pendingContexts: new Map(),
                },
              ],
        });
        return {targets: [] as string[], pending: [] as PendingGroupDelivery[]};
      }

      const budgetedTargets = targets.slice(0, remainingBudget);
      const followUps: AppendMessageInput[] = [];
      for (const targetBotId of budgetedTargets) {
        const targetBot = botsById.get(targetBotId);
        const targetMember = group.members.find(m => m.botId === targetBotId);
        if (!targetBot || !targetMember) continue;
        const nextTurn = this.buildTurnRecord(
          targetBot,
          targetMember.sessionId,
        );
        const contextText = [
          botGroupContext(history, targetMember.sessionId),
          `[${turn.botName} mentioned you directly in this room]:\n${replyText}`,
        ]
          .filter(Boolean)
          .join('\n\n');
        const pendingContexts = new Map<string, string>([
          [nextTurn.operationId, contextText],
        ]);
        followUps.push({
          id: `handoff:${operationId}:${targetBotId}`,
          groupId,
          threadId: msg.threadId,
          author: {kind: 'bot', id: turn.botId, name: turn.botName},
          text: `${turn.botName} @${targetBot.name}`,
          rootRequestId: msg.rootRequestId,
          rootSequence: msg.rootSequence,
          handoffDepth: msg.handoffDepth + 1,
          requester: {id: turn.botId, name: turn.botName},
          mentioned: true,
          turns: [nextTurn],
          pendingContexts,
        });
      }

      const pending = this.store.commitHandoffs({
        sourceMessageId: messageId,
        sourceOperationId: operationId,
        targetBotIds: budgetedTargets,
        followUps,
      });
      return {targets: budgetedTargets, pending};
    });

    for (const delivery of scheduled.pending) {
      this.scheduleDelivery(delivery);
    }
    return scheduled.targets;
  }
}
