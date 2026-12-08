import {DEFAULT_CLI_PERMISSION_MODE} from '../../shared/cli-permission-mode.ts';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {
  botRoomSessionId,
  isBotHomeRoom,
  MAX_GROUP_CONCURRENT_TURNS,
  MAX_GROUP_HANDOFF_DEPTH,
  MAX_GROUP_HANDOFFS_PER_ROOT,
  botGroupContext,
  botGroupTurnBody,
  type BotGroup,
  type BotGroupMember,
  type BotGroupMessage,
  type BotGroupReplyMode,
  type BotGroupToolTrace,
  type BotGroupTurn,
} from '../../shared/bot-group.ts';
import {
  buildJournalItemKey,
  type SessionTurnSnapshot,
} from '../../shared/session-journal-types.ts';
import {
  botGroupOwnerTargets,
  botGroupReplyMentions,
  type BotMentionCandidate,
} from '../../shared/bot-group-mentions.ts';
import {
  isQuietBotResult,
  quietBotResultText,
} from '../../shared/bot-quiet-result.ts';
import type {BotManifest} from '../../shared/bot-workspace.ts';
import {ForgeError} from '../../shared/errors.ts';
import type {HostControlToolDefinition} from '../providers/host-control-plane-bridge.ts';
import type {ModelGatewayEngine} from '../providers/model-gateway.ts';
import type {CliLiveToolEvent} from '../providers/local-cli-discovery.ts';
import {projectNativePromptToInbox} from '../providers/native-provider-prompts.ts';
import type {NativeProviderPrompt} from '../../shared/native-provider-prompt.ts';
import type {SessionJournalStore} from '../session/session-journal-store.ts';
import type {TurnStateMachine} from '../session/turn-state-machine.ts';
import {
  isPersistentCliId,
  type PersistentCliPool,
} from '../session/persistent-cli/persistent-cli-pool.ts';
import {PersistentCliUnsupportedError} from '../codex/codex-app-server-session.ts';
import {
  compactToolInputForJournal,
  extractToolCommand,
  extractToolDescription,
} from '../../shared/tool-description-fields.ts';
import {buildBotIdentitySystemPrompt} from './bot-identity-prompt.ts';
import {
  BotGroupStore,
  type AppendMessageInput,
  type PendingGroupDelivery,
} from './bot-group-store.ts';
import type {BotWorkspaceStore} from './bot-workspace.ts';

export interface GroupMemberInvokeInput {
  readonly coldReview?: boolean;
  readonly group: BotGroup;
  readonly member: BotGroupMember;
  readonly bot: BotManifest;
  readonly sessionId: string;
  readonly sessionFile: string;
  readonly operationId: string;
  readonly messageId: string;
  readonly thinkingLevel?: NonNullable<
    BotGroupTurn['composerRun']
  >['thinkingLevel'];
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly signal: AbortSignal;
  readonly onActivity?: (activity: string) => void;
  readonly onStream?: (patch: {
    readonly liveText?: string;
    readonly liveThinking?: string;
    readonly liveCommand?: string;
    readonly toolCount?: number;
  }) => void;
}

export interface GroupMemberInvokeResult {
  readonly text: string;
  readonly modelLabel: string;
  readonly error?: string;
  readonly thinking?: string;
  readonly toolTraces?: readonly BotGroupToolTrace[];
  readonly durationMs?: number;
  readonly transcriptPath?: string;
  readonly providerSessionId?: string;
}

export interface BotGroupRuntimeOptions {
  readonly db: DatabaseSync;
  readonly dataDir?: string;
  readonly botWorkspaces: BotWorkspaceStore;
  readonly gateway: Pick<ModelGatewayEngine, 'invokeAgentModel'> &
    Partial<Pick<ModelGatewayEngine, 'invokeBotProvider'>>;
  readonly journalStore?: SessionJournalStore;
  readonly turnMachine?: TurnStateMachine;
  readonly persistentPool?: PersistentCliPool;
  readonly getInheritExternalMcp?: () => boolean;
  readonly publish?: (event: unknown) => void;
  readonly getBotActiveWorkSummary?: (botId: string) => string;
  readonly homeHostTools?: readonly HostControlToolDefinition[];
  readonly executeHomeHostTool?: (input: {
    readonly botId: string;
    readonly groupId: string;
    readonly messageId: string;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
  }) => Promise<unknown>;
  readonly invokeMember?: (
    input: GroupMemberInvokeInput,
  ) => Promise<GroupMemberInvokeResult>;
}

export class BotGroupRuntime {
  readonly store: BotGroupStore;
  private readonly dataDir: string;
  private readonly botWorkspaces: BotWorkspaceStore;
  private readonly gateway: BotGroupRuntimeOptions['gateway'];
  private readonly journalStore?: SessionJournalStore;
  private readonly turnMachine?: TurnStateMachine;
  private readonly persistentPool?: PersistentCliPool;
  private readonly getInheritExternalMcp?: () => boolean;
  private readonly publish?: (event: unknown) => void;
  private readonly getBotActiveWorkSummary?: (botId: string) => string;
  private readonly homeHostTools: readonly HostControlToolDefinition[];
  private readonly executeHomeHostTool?: BotGroupRuntimeOptions['executeHomeHostTool'];
  private readonly customInvoke?: BotGroupRuntimeOptions['invokeMember'];
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly activeTurns = new Map<
    string,
    {
      readonly groupId: string;
      readonly groupName: string;
      readonly botId: string;
      readonly sessionId: string;
      readonly attemptId: number;
      readonly controller: AbortController;
      activity: string;
      readonly startedAt: number;
    }
  >();
  private readonly inflightTasks = new Set<Promise<void>>();
  private runningTurnSlots = 0;
  private readonly turnSlotWaiters: Array<() => void> = [];
  private readonly recordedReceiptKeys = new Set<string>();

  constructor(options: BotGroupRuntimeOptions) {
    this.store = new BotGroupStore(options.db);
    this.dataDir = options.dataDir ?? process.cwd();
    this.botWorkspaces = options.botWorkspaces;
    this.gateway = options.gateway;
    this.journalStore = options.journalStore;
    this.turnMachine = options.turnMachine;
    this.persistentPool = options.persistentPool;
    this.getInheritExternalMcp = options.getInheritExternalMcp;
    this.publish = options.publish;
    this.getBotActiveWorkSummary = options.getBotActiveWorkSummary;
    this.homeHostTools = options.homeHostTools ?? [];
    this.executeHomeHostTool = options.executeHomeHostTool;
    this.customInvoke = options.invokeMember;
  }

  static persistentKey(
    groupId: string,
    channelId: string,
    botId: string,
  ): string {
    return `${botRoomSessionId(groupId)}::${channelId}::${botId}`;
  }

  private emitJournalEntry(
    entry: ReturnType<SessionJournalStore['appendEntry']>,
  ): void {
    this.emit('session.journal.entry', {
      sessionId: entry.sessionId,
      entry,
    });
  }

  private journalChannelId(threadId: string): string {
    return threadId.trim() || 'main';
  }

  backfillJournalIfEmpty(groupId: string, threadId = ''): void {
    if (!this.journalStore) return;
    const sessionId = botRoomSessionId(groupId);
    const channelId = this.journalChannelId(threadId);
    if (
      this.journalStore.listTimeline(sessionId, channelId, {
        includeSuperseded: true,
        limit: 1,
      }).length > 0
    ) {
      return;
    }
    const group = this.store.getGroup(groupId);
    if (!group) return;
    const messages = this.store.listMessages(groupId, threadId, {limit: 200});
    for (const msg of messages) {
      if (msg.author.kind === 'owner') {
        this.journalStore.upsertStreamItem({
          sessionId,
          channelId,
          turnId: msg.id,
          attemptId: 1,
          kind: 'user_message',
          itemKey: buildJournalItemKey('user_message', msg.id),
          status: 'completed',
          payload: {
            postId: msg.id,
            content: msg.text,
            senderName: msg.author.name,
            senderKind: 'human',
          },
        });
      } else if (msg.author.kind === 'system') {
        this.journalStore.upsertStreamItem({
          sessionId,
          channelId,
          turnId: msg.id,
          attemptId: 1,
          kind: 'dispatch_notice',
          itemKey: buildJournalItemKey('dispatch_notice', msg.id),
          status: 'completed',
          payload: {content: msg.text, messageId: msg.id},
        });
      }
      for (const turn of msg.turns) {
        if (turn.thinking?.trim()) {
          this.journalStore.upsertStreamItem({
            sessionId,
            channelId,
            turnId: turn.operationId,
            attemptId: 1,
            kind: 'thinking',
            itemKey: buildJournalItemKey('thinking', turn.operationId),
            status: 'completed',
            payload: {
              text: turn.thinking.trim(),
              authorName: turn.botName,
              botId: turn.botId,
            },
          });
        }
        for (let i = 0; i < (turn.toolTraces?.length ?? 0); i += 1) {
          const trace = turn.toolTraces![i]!;
          this.journalStore.upsertStreamItem({
            sessionId,
            channelId,
            turnId: turn.operationId,
            attemptId: 1,
            kind: 'tool_call',
            itemKey: buildJournalItemKey('tool_call', turn.operationId, i),
            status: trace.ok ? 'completed' : 'failed',
            payload: {
              callId: `${turn.operationId}-t-${i}`,
              name: trace.toolName,
              state: trace.ok ? 'ok' : 'err',
              summary: trace.summary,
              command: trace.command,
              exitCode: trace.exitCode,
              authorName: turn.botName,
              botId: turn.botId,
            },
          });
        }
        if (!turn.quiet && turn.reply?.trim()) {
          this.journalStore.upsertStreamItem({
            sessionId,
            channelId,
            turnId: turn.operationId,
            attemptId: 1,
            kind: 'assistant_text',
            itemKey: buildJournalItemKey('assistant_text', turn.operationId),
            status: 'completed',
            payload: {
              postId: turn.operationId,
              text: turn.reply.trim(),
              modelLabel: turn.modelLabel,
              authorName: turn.botName,
              botId: turn.botId,
              durationMs: turn.durationMs,
            },
          });
        } else if (turn.status === 'failed') {
          this.journalStore.upsertStreamItem({
            sessionId,
            channelId,
            turnId: turn.operationId,
            attemptId: 1,
            kind: 'turn_error',
            itemKey: buildJournalItemKey('turn_error', turn.operationId, 1),
            status: 'failed',
            payload: {
              reason: turn.error || 'Bot turn failed.',
              errorKind: 'unknown_error',
              retryable: true,
              postId: turn.operationId,
              sourcePostId: msg.id,
              authorName: turn.botName,
              botId: turn.botId,
            },
          });
        } else if (turn.status === 'stopped' || turn.status === 'interrupted') {
          this.journalStore.upsertStreamItem({
            sessionId,
            channelId,
            turnId: turn.operationId,
            attemptId: 1,
            kind: 'turn_interrupted',
            itemKey: buildJournalItemKey(
              'turn_interrupted',
              turn.operationId,
              1,
            ),
            status: 'interrupted',
            payload: {
              reason: '已停止响应',
              errorKind: 'user_stopped',
              retryable: true,
              postId: turn.operationId,
              sourcePostId: msg.id,
              authorName: turn.botName,
              botId: turn.botId,
            },
          });
        }
      }
    }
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

  getActiveBotActivity(botId: string): string | null {
    let newest: {readonly activity: string; readonly startedAt: number} | null =
      null;
    for (const active of this.activeTurns.values()) {
      if (active.botId !== botId) continue;
      if (!newest || active.startedAt >= newest.startedAt) {
        newest = {activity: active.activity, startedAt: active.startedAt};
      }
    }
    return newest?.activity ?? null;
  }

  private memberSessionFile(botId: string, sessionId: string): string {
    const safeSession = sessionId.replace(/[^a-zA-Z0-9._-]+/g, '-');
    return join(
      this.botWorkspaces.botDirectory(botId),
      'sessions',
      sessionId.startsWith('bot-home-session-') ? 'home' : 'groups',
      `${safeSession}.jsonl`,
    );
  }

  listGroups(): BotGroup[] {
    return this.store.listGroups();
  }

  openHome(botId: string): BotGroup {
    const bot = this.botWorkspaces.get(botId);
    const group = this.store.openHome(
      bot.id,
      bot.name,
      this.botWorkspaces.botDirectory(bot.id),
    );
    try {
      const runtimeLabel = bot.model
        ? `${bot.primaryCli} · ${bot.model}`
        : bot.primaryCli;
      const activeSummary = this.getBotActiveWorkSummary?.(bot.id)?.trim();
      const introText = [
        `**${bot.name}** 已就绪（\`${runtimeLabel}\`）。`,
        '你可以直接在这里发跨项目指令，我会查看项目上下文并协调隔离工程线程，完工后将回执汇总回本主聊。',
        ...(activeSummary ? ['', activeSummary] : []),
      ].join('\n');
      const existing = this.store.listMessages(group.id, '', {limit: 1});
      if (existing.length === 0) {
        const welcome = this.store.appendMessageWithPending({
          id: `home-welcome-${bot.id}`,
          groupId: group.id,
          author: {kind: 'bot', id: bot.id, name: bot.name},
          text: introText,
          turns: [],
          pendingContexts: new Map(),
        });
        this.emit('v4.bot_group.message', {
          groupId: group.id,
          message: welcome.message,
        });
      }
      if (this.journalStore) {
        const roomSessionId = botRoomSessionId(group.id);
        const channelId = this.journalChannelId('');
        const turnId = `home-welcome-${bot.id}`;
        const entry = this.journalStore.upsertStreamItem({
          sessionId: roomSessionId,
          channelId,
          turnId,
          attemptId: 1,
          kind: 'assistant_text',
          itemKey: buildJournalItemKey('assistant_text', turnId),
          status: 'completed',
          payload: {
            postId: turnId,
            text: introText,
            modelLabel: runtimeLabel,
            authorName: bot.name,
            botId: bot.id,
            avatar: bot.avatar ?? null,
            avatarColor: bot.avatarColor ?? null,
            avatarOutfit: bot.avatarOutfit ?? null,
            isGroupRoom: false,
          },
        });
        this.emitJournalEntry(entry);
      }
    } catch {
      // Non-fatal welcome seed failure.
    }
    return group;
  }

  recordWorkerReceipt(input: {
    readonly botId: string;
    readonly threadId: string;
    readonly title: string;
    readonly status: 'done' | 'failed' | 'awaiting_human';
    readonly projectName?: string;
    readonly modelLabel?: string;
    readonly summary?: string;
    readonly error?: string | null;
  }): void {
    const receiptKey = `${input.botId}:${input.threadId}:${input.status}`;
    if (this.recordedReceiptKeys.has(receiptKey)) return;
    this.recordedReceiptKeys.add(receiptKey);
    if (this.recordedReceiptKeys.size > 500) {
      this.recordedReceiptKeys.clear();
    }
    try {
      const bot = this.botWorkspaces.get(input.botId);
      const group = this.store.openHome(
        bot.id,
        bot.name,
        this.botWorkspaces.botDirectory(bot.id),
      );
      const statusBadge =
        input.status === 'done'
          ? '已完成'
          : input.status === 'awaiting_human'
            ? '等待人工拍板'
            : '执行失败';
      const meta = [input.projectName, input.modelLabel]
        .filter(Boolean)
        .join(' · ');
      const detail = input.error?.trim() || input.summary?.trim() || '';
      const receiptText = [
        `**[工作线程回执 · ${statusBadge}]** ${input.title}${meta ? `（\`${meta}\`）` : ''}`,
        ...(detail ? [detail.slice(0, 420)] : []),
      ].join('\n');
      const appended = this.store.appendMessageWithPending({
        groupId: group.id,
        author: {kind: 'system', name: 'Worktree Mailbox'},
        text: receiptText,
        turns: [],
        pendingContexts: new Map(),
      });
      this.emit('v4.bot_group.message', {
        groupId: group.id,
        message: appended.message,
      });
      if (this.journalStore) {
        const roomSessionId = botRoomSessionId(group.id);
        const channelId = this.journalChannelId('');
        const turnId = `worker-receipt-${input.threadId}-${input.status}`;
        const entry = this.journalStore.upsertStreamItem({
          sessionId: roomSessionId,
          channelId,
          turnId,
          attemptId: 1,
          kind: 'assistant_text',
          itemKey: buildJournalItemKey('assistant_text', turnId),
          status: 'completed',
          payload: {
            postId: turnId,
            text: receiptText,
            modelLabel: input.modelLabel || bot.model || bot.primaryCli,
            authorName: bot.name,
            botId: bot.id,
            avatar: bot.avatar ?? null,
            avatarColor: bot.avatarColor ?? null,
            avatarOutfit: bot.avatarOutfit ?? null,
            isGroupRoom: false,
          },
        });
        this.emitJournalEntry(entry);
      }
    } catch {
      // Ignore receipt failures for unknown bots.
    }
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
    if (isBotHomeRoom(groupId))
      throw new ForgeError(
        'VALIDATION_ERROR',
        'A bot home cannot be removed as a group.',
        400,
      );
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
    readonly coldReview?: boolean;
    readonly groupId: string;
    readonly threadId?: string;
    readonly text: string;
    readonly composerRun?: BotGroupTurn['composerRun'];
    readonly protocolPrompt?: string;
    readonly authorName?: string;
    readonly clientMessageId?: string;
  }): Promise<{
    readonly message: BotGroupMessage;
    readonly deduplicated: boolean;
    readonly wokenBotIds: readonly string[];
  }> {
    if (
      input.composerRun &&
      (input.composerRun.providerId || input.composerRun.mode === 'local')
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Bot room requires a native CLI selection.',
        400,
      );
    const text = input.text.trim();
    if (!text) {
      throw new ForgeError('VALIDATION_ERROR', 'Message text is required', 400);
    }
    const threadId = input.threadId ?? '';
    if (isBotHomeRoom(input.groupId) && !threadId && this.persistentPool) {
      const channelId = this.journalChannelId(threadId);
      const runningHomeTurn = [...this.activeTurns.values()].find(
        entry => entry.groupId === input.groupId,
      );
      if (runningHomeTurn) {
        const poolKey = BotGroupRuntime.persistentKey(
          input.groupId,
          channelId,
          runningHomeTurn.botId,
        );
        const steered = await this.persistentPool.steer(poolKey, text);
        if (steered) {
          const steerMsgId = input.clientMessageId || `gmsg-${randomUUID()}`;
          const appended = await this.enqueue(input.groupId, async () =>
            this.store.appendMessageWithPending({
              id: steerMsgId,
              groupId: input.groupId,
              threadId,
              author: {kind: 'owner', name: input.authorName?.trim() || 'You'},
              text,
              handoffDepth: 0,
              turns: [],
              pendingContexts: new Map(),
            }),
          );
          if (this.journalStore) {
            const entry = this.journalStore.upsertStreamItem({
              sessionId: botRoomSessionId(input.groupId),
              channelId,
              turnId: appended.message.id,
              attemptId: 1,
              kind: 'user_message',
              itemKey: buildJournalItemKey('user_message', appended.message.id),
              status: 'completed',
              payload: {
                postId: appended.message.id,
                content: appended.message.text,
                senderName: appended.message.author.name,
                senderKind: 'human',
                steered: true,
              },
            });
            this.emitJournalEntry(entry);
          }
          return {
            message: appended.message,
            deduplicated: false,
            wokenBotIds: [runningHomeTurn.botId],
          };
        }
      }
    }
    const result = await this.enqueue(input.groupId, async () => {
      const group = this.store.requireGroup(input.groupId);
      const bots = this.botWorkspaces.list();
      const botsById = new Map(bots.map(b => [b.id, b]));
      const candidates = this.memberCandidates(group, botsById);
      if (isBotHomeRoom(group.id) && threadId)
        throw new ForgeError(
          'VALIDATION_ERROR',
          'A home chat has one native session.',
          400,
        );
      const targetIds = (
        isBotHomeRoom(group.id)
          ? group.members.map(member => member.botId)
          : botGroupOwnerTargets(text, candidates, group.replyMode)
      ).filter(id => {
        const bot = botsById.get(id);
        return Boolean(bot && bot.status !== 'paused');
      });

      const history = input.coldReview
        ? []
        : this.store.listMessages(input.groupId, threadId, {
            limit: 200,
          });
      const turns: BotGroupTurn[] = [];
      const pendingContexts = new Map<string, string>();

      for (const botId of targetIds) {
        const bot = botsById.get(botId);
        const member = group.members.find(m => m.botId === botId);
        if (!bot || !member) continue;
        const turn = {
          ...this.buildTurnRecord(bot, member.sessionId),
          ...(input.coldReview ? {coldReview: true} : {}),
        };
        turns.push(
          input.composerRun
            ? {
                ...turn,
                composerRun: input.composerRun,
                modelLabel: input.composerRun.model || turn.modelLabel,
              }
            : turn,
        );
        const quotedHistory = botGroupContext(history, member.sessionId);
        const ctx = isBotHomeRoom(group.id)
          ? text
          : botGroupTurnBody({
              roomName: group.name,
              botName: bot.name,
              quotedHistory,
              instructionText: text,
              protocolPrompt: input.protocolPrompt,
            });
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
      if (this.journalStore) {
        const entry = this.journalStore.upsertStreamItem({
          sessionId: botRoomSessionId(input.groupId),
          channelId: this.journalChannelId(threadId),
          turnId: result.message.id,
          attemptId: 1,
          kind: 'user_message',
          itemKey: buildJournalItemKey('user_message', result.message.id),
          status: 'completed',
          payload: {
            postId: result.message.id,
            content: result.message.text,
            senderName: result.message.author.name,
            senderKind: 'human',
          },
        });
        this.emitJournalEntry(entry);
      }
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
    await this.persistentPool
      ?.interruptBySessionPrefix(botRoomSessionId(groupId))
      .catch(() => {});
    return this.enqueue(groupId, async () => {
      const outcome = this.store.stopGroup(groupId);
      const stoppedBotIds = new Set<string>();
      for (const opId of outcome.stoppedOperationIds) {
        const active = this.activeTurns.get(opId);
        if (active) {
          stoppedBotIds.add(active.botId);
          active.controller.abort();
          this.activeTurns.delete(opId);
          this.turnMachine?.failTurn(opId, active.attemptId, {
            reason: '已停止响应',
            kind: 'user_stopped',
            retryable: true,
            postId: opId,
          });
        }
      }
      const group = this.store.getGroup(groupId);
      if (group) {
        for (const member of group.members) stoppedBotIds.add(member.botId);
      }
      this.emit('v4.bot_group.stopped', {
        groupId,
        botIds: [...stoppedBotIds],
        stoppedThroughSequence: outcome.stoppedThroughSequence,
      });
      return outcome;
    });
  }

  async retryTurn(
    groupId: string,
    turnIdOrOperationId: string,
    options?: {
      readonly composerRun?: BotGroupTurn['composerRun'];
      readonly thinkingLevel?: NonNullable<
        BotGroupTurn['composerRun']
      >['thinkingLevel'];
    },
  ): Promise<{
    readonly ok: boolean;
    readonly turn: SessionTurnSnapshot | null;
    readonly operationId: string;
    readonly attemptId: number;
    readonly deduplicated?: boolean;
  }> {
    const mergedComposerRun: BotGroupTurn['composerRun'] =
      options?.composerRun || options?.thinkingLevel
        ? {
            ...(options?.composerRun ?? {}),
            ...(options?.composerRun?.thinkingLevel || options?.thinkingLevel
              ? {
                  thinkingLevel:
                    options?.composerRun?.thinkingLevel ??
                    options?.thinkingLevel,
                }
              : {}),
          }
        : undefined;
    if (
      mergedComposerRun &&
      (mergedComposerRun.providerId || mergedComposerRun.mode === 'local')
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Bot room retry requires a native CLI selection.',
        400,
      );
    }

    const queued = await this.enqueue(groupId, async () => {
      const requeued = this.store.requeueOperationForRetry(
        groupId,
        turnIdOrOperationId,
        {composerRun: mergedComposerRun},
      );
      if (!requeued) {
        throw new ForgeError(
          'NOT_FOUND',
          `Bot turn not found for retry: ${turnIdOrOperationId}`,
          404,
        );
      }
      const nextModelLabel =
        mergedComposerRun?.model || mergedComposerRun?.cliId || null;
      const nextProvider = mergedComposerRun?.cliId || null;
      let turn: SessionTurnSnapshot | null = null;
      let attemptId = 1;
      let deduplicated = false;
      if (this.turnMachine) {
        const prepared = this.turnMachine.retryTurn({
          sessionId: botRoomSessionId(groupId),
          channelId: this.journalChannelId(requeued.delivery.threadId),
          turnId: requeued.delivery.operationId,
          sourcePostId: requeued.delivery.messageId,
          modelLabel: nextModelLabel,
          provider: nextProvider,
        });
        turn = prepared.turn;
        attemptId = prepared.nextAttemptId;
        deduplicated = prepared.deduplicated;
      }
      if (!deduplicated) {
        const existingActive = this.activeTurns.get(
          requeued.delivery.operationId,
        );
        if (existingActive) {
          existingActive.controller.abort();
          this.activeTurns.delete(requeued.delivery.operationId);
        }
      }
      return {requeued, turn, attemptId, deduplicated};
    });

    if (!queued.deduplicated) {
      this.scheduleDelivery(queued.requeued.delivery, {
        prestartedAttemptId: queued.attemptId,
      });
    }
    return {
      ok: true,
      turn: queued.turn,
      operationId: queued.requeued.delivery.operationId,
      attemptId: queued.attemptId,
      ...(queued.deduplicated ? {deduplicated: true} : {}),
    };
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
      this.journalStore?.deleteEntriesForTurns(botRoomSessionId(groupId), [
        ...outcome.removedMessageIds,
        ...outcome.stoppedOperationIds,
      ]);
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

  private scheduleDelivery(
    delivery: PendingGroupDelivery,
    options?: {readonly prestartedAttemptId?: number},
  ): void {
    const task = (async () => {
      await this.acquireTurnSlot();
      try {
        await this.executeDelivery(delivery, options);
      } finally {
        this.releaseTurnSlot();
      }
    })().finally(() => {
      this.inflightTasks.delete(task);
    });
    this.inflightTasks.add(task);
  }

  private async executeDelivery(
    delivery: PendingGroupDelivery,
    options?: {readonly prestartedAttemptId?: number},
  ): Promise<void> {
    const claimed = this.store.markOperationRunning(delivery.operationId);
    if (!claimed) return;

    const controller = new AbortController();
    const roomSessionId = botRoomSessionId(delivery.groupId);
    const channelId = this.journalChannelId(delivery.threadId);
    let activeSessionId = '';
    let attemptId = options?.prestartedAttemptId ?? 1;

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
      const startedMs = Date.now();
      const home = isBotHomeRoom(group.id);
      const requestedTurn = this.store
        .getMessage(delivery.messageId)
        ?.turns.find(t => t.operationId === delivery.operationId);
      const run = requestedTurn?.composerRun;
      const coldReview = requestedTurn?.coldReview === true;
      const cli = run?.cliId ?? bot.primaryCli;
      const previousCli = member.nativeCli ?? bot.primaryCli;
      const native =
        cli === previousCli ? member : member.nativeSessions?.[cli];
      const sessionFile =
        native?.sessionFile ||
        this.memberSessionFile(
          bot.id,
          cli === previousCli ? member.sessionId : member.sessionId + '-' + cli,
        );
      const activeModelLabel =
        run?.model || bot.model || cli || bot.primaryCli || 'bot';

      if (this.turnMachine) {
        const existingTurn = this.turnMachine.getTurn(delivery.operationId);
        if (
          options?.prestartedAttemptId &&
          existingTurn &&
          existingTurn.attemptId === options.prestartedAttemptId &&
          existingTurn.state === 'running'
        ) {
          attemptId = existingTurn.attemptId;
        } else if (existingTurn?.state === 'running') {
          const retried = this.turnMachine.retryTurn({
            sessionId: roomSessionId,
            channelId,
            turnId: delivery.operationId,
            sourcePostId: delivery.messageId,
            modelLabel: activeModelLabel,
            provider: cli,
          });
          attemptId = retried.nextAttemptId;
          retried.controller.signal.addEventListener(
            'abort',
            () => controller.abort(retried.controller.signal.reason),
            {once: true},
          );
        } else {
          const started = this.turnMachine.startTurn({
            sessionId: roomSessionId,
            channelId,
            sourcePostId: delivery.messageId,
            turnId: delivery.operationId,
            modelLabel: activeModelLabel,
            provider: cli,
          });
          attemptId = started.turn.attemptId;
          started.controller.signal.addEventListener(
            'abort',
            () => controller.abort(started.controller.signal.reason),
            {once: true},
          );
        }
      }

      const isCurrentAttempt = () =>
        !this.turnMachine ||
        this.turnMachine.isCurrentAttempt(delivery.operationId, attemptId);

      const activeEntry = {
        groupId: delivery.groupId,
        groupName: group.name,
        botId: delivery.botId,
        sessionId: activeSessionId,
        attemptId,
        controller,
        activity: `在 ${group.name} 思考中…`,
        startedAt: startedMs,
      };
      this.activeTurns.set(delivery.operationId, activeEntry);
      this.emit('v4.bot_group.turn_stream', {
        groupId: delivery.groupId,
        messageId: delivery.messageId,
        operationId: delivery.operationId,
        botId: bot.id,
        botName: bot.name,
        status: 'running',
        activity: activeEntry.activity,
        startedAt: startedMs,
      });

      const peerNames = group.members
        .filter(m => m.botId !== bot.id)
        .map(m => this.botWorkspaces.list().find(b => b.id === m.botId)?.name)
        .filter((name): name is string => Boolean(name));
      const baseSystemPrompt = buildBotIdentitySystemPrompt({
        botWorkspaces: this.botWorkspaces,
        bot,
        roomName: group.name,
        isHomeRoom: home,
        peerNames,
      });
      const liveWorkSection = home
        ? this.getBotActiveWorkSummary?.(bot.id)?.trim()
        : '';
      const systemPrompt = liveWorkSection
        ? `${baseSystemPrompt}\n\n${liveWorkSection}`
        : baseSystemPrompt;

      const recordedToolKeys = new Set<string>();
      const activeBotToolCalls = new Map<
        string,
        {
          readonly command?: string;
          readonly description?: string;
          readonly input?: Record<string, unknown>;
          readonly target?: string;
          readonly summary: string;
        }
      >();
      const botMeta = {
        authorName: bot.name,
        botId: bot.id,
        avatar: bot.avatar ?? null,
        avatarColor: bot.avatarColor ?? null,
        avatarOutfit: bot.avatarOutfit ?? null,
        isGroupRoom: !home,
      };

      let thinkingSegIdx = 0;
      let activeThinkingText = '';
      let textSegIdx = 0;
      let activeAssistantText = '';
      let streamedStructuredTools = false;

      const upsertBotThinking = (
        text: string,
        status: 'streaming' | 'completed',
      ) => {
        if (!this.journalStore || !isCurrentAttempt() || !text.trim()) return;
        const itemKey =
          thinkingSegIdx === 0
            ? buildJournalItemKey('thinking', delivery.operationId)
            : buildJournalItemKey(
                'thinking',
                delivery.operationId,
                thinkingSegIdx,
              );
        const entry = this.journalStore.upsertStreamItem({
          sessionId: roomSessionId,
          channelId,
          turnId: delivery.operationId,
          attemptId,
          kind: 'thinking',
          itemKey,
          status,
          payload: {text: text.trim(), ...botMeta},
        });
        this.emitJournalEntry(entry);
      };

      const upsertBotAssistantText = (
        text: string,
        status: 'streaming' | 'completed',
        modelLabelOverride?: string,
        extra?: {readonly durationMs?: number},
      ) => {
        if (!this.journalStore || !isCurrentAttempt() || !text.trim()) return;
        const itemKey =
          textSegIdx === 0
            ? buildJournalItemKey('assistant_text', delivery.operationId)
            : buildJournalItemKey(
                'assistant_text',
                delivery.operationId,
                textSegIdx,
              );
        const entry = this.journalStore.upsertStreamItem({
          sessionId: roomSessionId,
          channelId,
          turnId: delivery.operationId,
          attemptId,
          kind: 'assistant_text',
          itemKey,
          status,
          payload: {
            postId: delivery.operationId,
            text,
            modelLabel: modelLabelOverride || activeModelLabel,
            ...(extra?.durationMs !== undefined
              ? {durationMs: extra.durationMs}
              : {}),
            ...botMeta,
          },
        });
        this.emitJournalEntry(entry);
      };

      const sealBotSegmentsOnToolStart = () => {
        if (activeThinkingText.trim()) {
          upsertBotThinking(activeThinkingText, 'completed');
          activeThinkingText = '';
          thinkingSegIdx += 1;
        }
        if (activeAssistantText.trim()) {
          upsertBotAssistantText(activeAssistantText, 'completed');
          activeAssistantText = '';
          textSegIdx += 1;
        }
      };

      const handleBotNativePrompt = (prompt: NativeProviderPrompt) => {
        if (!this.journalStore || !isCurrentAttempt()) return;
        projectNativePromptToInbox(prompt, roomSessionId);
        const entry = this.journalStore.upsertStreamItem({
          sessionId: roomSessionId,
          channelId,
          turnId: delivery.operationId,
          attemptId,
          kind: 'native_prompt',
          itemKey: buildJournalItemKey('native_prompt', prompt.id),
          status: prompt.status === 'pending' ? 'running' : 'completed',
          payload: {prompt},
        });
        this.emitJournalEntry(entry);
      };

      const handleBotLiveToolEvent = (ev: CliLiveToolEvent) => {
        if (!this.journalStore || !isCurrentAttempt()) return;
        streamedStructuredTools = true;
        const callId = ev.callId || `${delivery.operationId}-live-tool`;
        const itemKey = buildJournalItemKey('tool_call', callId);
        if (ev.phase === 'start') {
          sealBotSegmentsOnToolStart();
          if (!recordedToolKeys.has(itemKey)) {
            recordedToolKeys.add(itemKey);
            this.turnMachine?.recordToolStart(
              delivery.operationId,
              attemptId,
              ev.toolName,
            );
          }
          const command = extractToolCommand(ev.args);
          const description = extractToolDescription(ev.args);
          const compactInput = compactToolInputForJournal(ev.args);
          const target =
            (typeof ev.args?.['file_path'] === 'string' &&
              ev.args['file_path'].trim()) ||
            (typeof ev.args?.['path'] === 'string' && ev.args['path'].trim()) ||
            (typeof ev.args?.['pattern'] === 'string' &&
              ev.args['pattern'].trim()) ||
            (typeof ev.args?.['query'] === 'string' &&
              ev.args['query'].trim()) ||
            undefined;
          const argSummary =
            description || command || target || ev.summary || ev.toolName;
          activeBotToolCalls.set(callId, {
            command,
            description,
            input: compactInput,
            target,
            summary: argSummary,
          });
          activeEntry.activity = `${ev.toolName}: ${argSummary}`.slice(0, 120);
          const entry = this.journalStore.upsertStreamItem({
            sessionId: roomSessionId,
            channelId,
            turnId: delivery.operationId,
            attemptId,
            kind: 'tool_call',
            itemKey,
            status: 'running',
            payload: {
              callId,
              name: ev.toolName,
              state: 'busy',
              summary: argSummary,
              ...(target ? {target} : {}),
              ...(command ? {command} : {}),
              ...(description ? {description} : {}),
              ...(compactInput ? {input: compactInput} : {}),
              ...botMeta,
            },
          });
          this.emitJournalEntry(entry);
        } else {
          const ok = ev.ok !== false;
          const started = activeBotToolCalls.get(callId);
          activeBotToolCalls.delete(callId);
          this.turnMachine?.recordToolEnd(delivery.operationId, attemptId, ok);
          const entry = this.journalStore.upsertStreamItem({
            sessionId: roomSessionId,
            channelId,
            turnId: delivery.operationId,
            attemptId,
            kind: 'tool_call',
            itemKey,
            status: ok ? 'completed' : 'failed',
            payload: {
              callId,
              name: ev.toolName,
              state: ok ? 'ok' : 'err',
              summary: started?.summary || ev.summary || ev.toolName,
              ...(started?.target ? {target: started.target} : {}),
              ...(started?.command ? {command: started.command} : {}),
              ...(started?.description
                ? {description: started.description}
                : {}),
              ...(started?.input ? {input: started.input} : {}),
              output: ev.summary?.slice(0, 1200) || undefined,
              ...botMeta,
            },
          });
          this.emitJournalEntry(entry);
        }
      };

      const invokeInput: GroupMemberInvokeInput = {
        coldReview,
        group,
        member: {
          ...member,
          providerSessionId: native?.providerSessionId,
          sessionFile,
        },
        bot: {
          ...bot,
          primaryCli: cli,
          model: run?.model ?? (cli === bot.primaryCli ? bot.model : ''),
          providerRoute: run?.cliId ? null : bot.providerRoute,
        },
        thinkingLevel: run?.thinkingLevel,
        sessionId: member.sessionId,
        sessionFile,
        operationId: delivery.operationId,
        messageId: delivery.messageId,
        systemPrompt,
        userPrompt:
          home && cli !== previousCli
            ? [
                botGroupContext(
                  this.store.listMessages(group.id, '', {
                    beforeSequence: delivery.rootSequence,
                  }),
                  '',
                ),
                delivery.contextText,
              ]
                .filter(Boolean)
                .join('\n\n')
            : delivery.contextText,
        signal: controller.signal,
        onActivity: activity => {
          const clean = activity.replace(/\s+/g, ' ').trim().slice(0, 120);
          if (!clean) return;
          activeEntry.activity = clean;
          this.emit('v4.bot_group.turn_stream', {
            groupId: delivery.groupId,
            messageId: delivery.messageId,
            operationId: delivery.operationId,
            botId: bot.id,
            botName: bot.name,
            status: 'running',
            activity: clean,
            startedAt: startedMs,
          });
        },
        onStream: patch => {
          if (this.journalStore && isCurrentAttempt()) {
            if (patch.liveThinking?.trim()) {
              activeThinkingText = patch.liveThinking;
              upsertBotThinking(activeThinkingText, 'streaming');
            }
            if (patch.liveText?.trim()) {
              activeAssistantText = patch.liveText;
              upsertBotAssistantText(activeAssistantText, 'streaming');
            }
          }
          this.emit('v4.bot_group.turn_stream', {
            groupId: delivery.groupId,
            messageId: delivery.messageId,
            operationId: delivery.operationId,
            botId: bot.id,
            botName: bot.name,
            status: 'running',
            activity: activeEntry.activity,
            startedAt: startedMs,
            ...patch,
          });
        },
      };
      const outcome = this.customInvoke
        ? await this.customInvoke(invokeInput)
        : await this.defaultInvokeMember(
            invokeInput,
            calls => {
              if (!this.journalStore || !isCurrentAttempt()) return;
              for (let idx = 0; idx < calls.length; idx += 1) {
                const call = calls[idx]!;
                const callId =
                  call.callId || `${delivery.operationId}-tool-${idx}`;
                const itemKey = buildJournalItemKey('tool_call', callId);
                const cmd =
                  call.shell.command?.trim() ||
                  call.shell.description?.trim() ||
                  call.toolName;
                const finished =
                  call.shell.exitCode !== undefined &&
                  call.shell.exitCode !== null;
                const ok = finished ? call.shell.exitCode === 0 : true;
                if (!recordedToolKeys.has(itemKey)) {
                  sealBotSegmentsOnToolStart();
                  recordedToolKeys.add(itemKey);
                  this.turnMachine?.recordToolStart(
                    delivery.operationId,
                    attemptId,
                    call.toolName,
                  );
                }
                const entry = this.journalStore.upsertStreamItem({
                  sessionId: roomSessionId,
                  channelId,
                  turnId: delivery.operationId,
                  attemptId,
                  kind: 'tool_call',
                  itemKey,
                  status: finished ? (ok ? 'completed' : 'failed') : 'running',
                  payload: {
                    callId,
                    name: call.toolName,
                    state: finished ? (ok ? 'ok' : 'err') : 'busy',
                    summary: cmd,
                    command: call.shell.command?.trim() || undefined,
                    output: call.shell.output?.trim() || undefined,
                    exitCode: call.shell.exitCode ?? undefined,
                    ...botMeta,
                  },
                });
                this.emitJournalEntry(entry);
              }
            },
            {
              channelId,
              onLiveToolEvent: handleBotLiveToolEvent,
              onNativePrompt: handleBotNativePrompt,
            },
          );
      const durationMs =
        outcome.durationMs ?? Math.max(0, Date.now() - startedMs);

      if (
        !coldReview &&
        (outcome.providerSessionId || outcome.transcriptPath)
      ) {
        this.store.updateMemberSession(
          delivery.groupId,
          bot.id,
          activeSessionId,
          {
            ...(home ? {cli, previousCli} : {}),
            providerSessionId: outcome.providerSessionId,
            sessionFile: outcome.transcriptPath || sessionFile,
          },
        );
      }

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
        if (isCurrentAttempt()) {
          this.turnMachine?.failTurn(delivery.operationId, attemptId, {
            reason: '已停止响应',
            kind: 'user_stopped',
            retryable: true,
            postId: delivery.operationId,
          });
        }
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
        if (isCurrentAttempt()) {
          this.turnMachine?.failTurn(delivery.operationId, attemptId, {
            reason: outcome.error,
            kind: /timeout|timed out|stalled/i.test(outcome.error)
              ? 'idle_timeout'
              : /unauthorized|401|auth/i.test(outcome.error)
                ? 'auth_error'
                : 'transient_error',
            retryable: true,
            postId: delivery.operationId,
          });
        }
        if (failedMsg) {
          this.emit('v4.bot_group.message', {
            groupId: delivery.groupId,
            message: failedMsg,
          });
        }
        return;
      }

      if (this.journalStore && isCurrentAttempt()) {
        if (activeThinkingText.trim()) {
          upsertBotThinking(activeThinkingText, 'completed');
          activeThinkingText = '';
        } else if (thinkingSegIdx === 0 && outcome.thinking?.trim()) {
          upsertBotThinking(outcome.thinking.trim(), 'completed');
        }
        if (!streamedStructuredTools && outcome.toolTraces?.length) {
          for (let i = 0; i < outcome.toolTraces.length; i += 1) {
            const trace = outcome.toolTraces[i]!;
            const traceKey = buildJournalItemKey(
              'tool_call',
              `${delivery.operationId}-trace-${i}`,
            );
            const traceEntry = this.journalStore.upsertStreamItem({
              sessionId: roomSessionId,
              channelId,
              turnId: delivery.operationId,
              attemptId,
              kind: 'tool_call',
              itemKey: traceKey,
              status: trace.ok ? 'completed' : 'failed',
              payload: {
                callId: `${delivery.operationId}-trace-${i}`,
                name: trace.toolName,
                state: trace.ok ? 'ok' : 'err',
                summary: trace.summary,
                command: trace.command,
                exitCode: trace.exitCode,
                ...botMeta,
              },
            });
            this.emitJournalEntry(traceEntry);
          }
        }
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
            thinking: outcome.thinking,
            toolTraces: outcome.toolTraces,
            durationMs,
            transcriptPath: outcome.transcriptPath,
            providerSessionId: outcome.providerSessionId,
            modelLabel: outcome.modelLabel,
            completedAt,
          },
        );
        if (isCurrentAttempt()) {
          this.turnMachine?.completeTurn(delivery.operationId, attemptId, {
            modelLabel: outcome.modelLabel,
            postId: delivery.operationId,
            summary: 'quiet',
          });
        }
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
          thinking: outcome.thinking,
          toolTraces: outcome.toolTraces,
          durationMs,
          transcriptPath: outcome.transcriptPath,
          providerSessionId: outcome.providerSessionId,
          modelLabel: outcome.modelLabel,
          completedAt,
        },
      );
      if (this.journalStore && isCurrentAttempt()) {
        const finalSegmentText = activeAssistantText.trim() || cleanedReply;
        if (finalSegmentText) {
          upsertBotAssistantText(
            finalSegmentText,
            'completed',
            outcome.modelLabel,
            {durationMs},
          );
          activeAssistantText = '';
        }
        this.turnMachine?.completeTurn(delivery.operationId, attemptId, {
          modelLabel: outcome.modelLabel,
          postId: delivery.operationId,
        });
      }
      if (settledMsg) {
        this.emit('v4.bot_group.message', {
          groupId: delivery.groupId,
          message: settledMsg,
        });
        if (!coldReview && !isBotHomeRoom(delivery.groupId))
          await this.handOffMentions(
            delivery.groupId,
            delivery.messageId,
            delivery.operationId,
            cleanedReply,
          );
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        const msg = this.store.updateTurn(
          delivery.messageId,
          delivery.operationId,
          {
            status: 'failed',
            error: message,
            completedAt: new Date().toISOString(),
          },
        );
        if (
          !this.turnMachine ||
          this.turnMachine.isCurrentAttempt(delivery.operationId, attemptId)
        ) {
          this.turnMachine?.failTurn(delivery.operationId, attemptId, {
            reason: message,
            kind: /timeout|timed out|stalled/i.test(message)
              ? 'idle_timeout'
              : 'transient_error',
            retryable: true,
            postId: delivery.operationId,
          });
        }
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
    onShellCalls?: (
      calls: readonly {
        readonly callId?: string;
        readonly toolName: string;
        readonly shell: {
          readonly command?: string;
          readonly description?: string;
          readonly output?: string;
          readonly exitCode?: number | null;
        };
      }[],
    ) => void,
    persistentHooks?: {
      readonly channelId: string;
      readonly onLiveToolEvent: (ev: CliLiveToolEvent) => void;
      readonly onNativePrompt: (prompt: NativeProviderPrompt) => void;
    },
  ): Promise<GroupMemberInvokeResult> {
    const offlineDeterministic =
      process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] === '1';
    const allowTools = !offlineDeterministic && !input.coldReview;
    const startedMs = Date.now();
    const route = input.bot.providerRoute;
    if (route && (offlineDeterministic || !this.gateway.invokeBotProvider))
      throw new Error('Native API invocation is unavailable in this session.');

    const cwd =
      input.group.projectPath || this.botWorkspaces.botDirectory(input.bot.id);
    const cliId = input.bot.primaryCli;
    const canUsePersistent =
      !input.coldReview &&
      !route &&
      !offlineDeterministic &&
      !process.env['NODE_TEST_CONTEXT'] &&
      Boolean(this.persistentPool) &&
      Boolean(persistentHooks) &&
      isPersistentCliId(cliId) &&
      !this.persistentPool!.isProtocolUnsupported(cliId) &&
      process.env['HARNESSLESS_DISABLE_PERSISTENT_CLI'] !== '1';

    if (canUsePersistent && this.persistentPool && persistentHooks) {
      const poolKey = BotGroupRuntime.persistentKey(
        input.group.id,
        persistentHooks.channelId,
        input.bot.id,
      );
      let thinkingBuf = '';
      let textBuf = '';
      const collectedTools: BotGroupToolTrace[] = [];
      try {
        const isHomeRoom = isBotHomeRoom(input.group.id);
        const homeTools =
          isHomeRoom && this.executeHomeHostTool
            ? input.bot.id === 'chief-supervisor'
              ? this.homeHostTools
              : this.homeHostTools.filter(t =>
                  [
                    'workspace_list_projects',
                    'workspace_probe_repo',
                    'thread_list_status',
                    'thread_inspect_trace',
                    'thread_inspect_diff',
                    'doc_annotation_gate_check',
                  ].includes(t.name),
                )
            : [];
        const acquired = await this.persistentPool.acquire({
          spec: {
            key: poolKey,
            cliId,
            cwd,
            model: input.bot.model || undefined,
            thinkingLevel: input.thinkingLevel,
            systemPrompt: input.systemPrompt,
            readOnly: false,
            permissionMode: DEFAULT_CLI_PERMISSION_MODE,
            inheritExternalMcp: this.getInheritExternalMcp?.() ?? false,
            sessionFile: cliId === 'pi' ? input.sessionFile : undefined,
            resumeSessionId:
              cliId === 'codex' || cliId === 'claude'
                ? input.member.providerSessionId
                : undefined,
            persistSession: true,
          },
          dataDir: this.dataDir,
          sessionId: botRoomSessionId(input.group.id),
          hostTools: homeTools,
          onToolCall:
            isHomeRoom && this.executeHomeHostTool
              ? async (toolName, args) =>
                  this.executeHomeHostTool!({
                    botId: input.bot.id,
                    groupId: input.group.id,
                    messageId: input.messageId,
                    toolName,
                    args,
                  })
              : async () => null,
        });
        try {
          const reply = await acquired.handle.runTurn({
            prompt: input.userPrompt,
            model: input.bot.model || undefined,
            thinkingLevel: input.thinkingLevel,
            signal: input.signal,
            onProgress: (kind, delta) => {
              if (kind === 'summary') {
                thinkingBuf += delta;
                input.onStream?.({liveThinking: thinkingBuf});
              } else {
                textBuf += delta;
                input.onStream?.({liveText: textBuf});
              }
            },
            onToolEvent: ev => {
              if (ev.phase === 'start') {
                thinkingBuf = '';
                textBuf = '';
              } else {
                collectedTools.push({
                  toolName: ev.toolName,
                  summary: ev.summary || ev.toolName,
                  ok: ev.ok !== false,
                });
              }
              persistentHooks.onLiveToolEvent(ev);
            },
            onNativePrompt: persistentHooks.onNativePrompt,
          });
          return {
            text: reply.text || textBuf,
            modelLabel: [reply.cliId, reply.attestedModel || reply.model]
              .filter(Boolean)
              .join(' · '),
            error: reply.ok
              ? undefined
              : reply.stderr || 'Persistent CLI error',
            thinking: reply.thinking?.trim() || thinkingBuf.trim() || undefined,
            toolTraces: collectedTools.length ? collectedTools : undefined,
            durationMs: Math.max(0, Date.now() - startedMs),
            transcriptPath: reply.transcriptPath || input.sessionFile,
            providerSessionId: reply.providerSessionId,
          };
        } finally {
          if (!acquired.handle.isAlive) {
            await this.persistentPool.invalidate(poolKey);
          }
        }
      } catch (error) {
        await this.persistentPool.invalidate(poolKey);
        if (error instanceof PersistentCliUnsupportedError) {
          this.persistentPool.markProtocolUnsupported(cliId);
        } else {
          throw error;
        }
      }
    }

    const res = route
      ? await this.gateway.invokeBotProvider!({
          route,
          sessionId: input.coldReview ? input.operationId : input.sessionId,
          cwd: input.group.projectPath || undefined,
          systemPrompt: input.systemPrompt,
          userPrompt: input.userPrompt,
          signal: input.signal,
          textOnly: input.coldReview || !input.group.projectPath,
          onResponseText: text => input.onStream?.({liveText: text}),
        })
      : await this.gateway.invokeAgentModel({
          agentId: input.bot.id,
          allowCli: !offlineDeterministic,
          toolFree: !allowTools,
          enableTools: allowTools,
          toolsOverride: allowTools ? 'read,bash' : undefined,
          cliOverride: input.bot.primaryCli,
          modelOverride: input.bot.model || undefined,
          thinkingLevel: input.thinkingLevel,
          cwd,
          sessionFile: input.coldReview ? undefined : input.sessionFile,
          persistSession: !input.coldReview,
          resumeSessionId: input.coldReview
            ? undefined
            : input.member.providerSessionId,
          signal: input.signal,
          systemPrompt: input.systemPrompt,
          userPrompt: input.userPrompt,
          onThinkingText: thinking =>
            input.onStream?.({liveThinking: thinking}),
          onShellCalls: calls => {
            onShellCalls?.(calls);
            const latest = calls.at(-1);
            if (!latest) return;
            const cmd =
              latest.shell.command?.trim() ||
              latest.shell.description?.trim() ||
              latest.toolName;
            input.onActivity?.(`${latest.toolName}: ${cmd}`);
            input.onStream?.({
              liveCommand: cmd,
              toolCount: calls.length,
            });
          },
          onResponseText: text => {
            input.onStream?.({liveText: text});
          },
        });
    const toolTraces: BotGroupToolTrace[] | undefined = res.toolTraces?.length
      ? res.toolTraces.map(trace => ({
          toolName: trace.toolName,
          summary:
            trace.summary?.trim() ||
            trace.shell?.description?.trim() ||
            trace.shell?.command?.trim() ||
            trace.fileRead?.path ||
            trace.toolName,
          command: trace.shell?.command?.trim() || undefined,
          exitCode: trace.shell?.exitCode ?? undefined,
          ok: trace.ok,
        }))
      : undefined;
    return {
      text: res.text ?? '',
      modelLabel: res.modelLabel,
      error: res.error ?? undefined,
      thinking: res.thinking?.trim() || undefined,
      toolTraces,
      durationMs: Math.max(0, Date.now() - startedMs),
      transcriptPath: route
        ? undefined
        : res.transcriptPath || input.sessionFile,
      providerSessionId: res.providerSessionId,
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
        const quotedHistory = botGroupContext(history, targetMember.sessionId);
        const contextText = botGroupTurnBody({
          roomName: group.name,
          botName: targetBot.name,
          quotedHistory,
          instructionText: replyText,
          requesterName: turn.botName,
        });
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
