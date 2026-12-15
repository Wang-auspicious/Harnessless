import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import {getNativeCliHistoryCapabilities} from '../../../../../shared/cli-history-capabilities.ts';
import {DEFAULT_CLI_PERMISSION_MODE} from '../../../../../shared/cli-permission-mode.ts';
import type {
  BotGroup,
  BotGroupReplyMode,
  BotSidebarBotSummary,
} from '../../../../../shared/bot-group.ts';
import {
  botRoomSessionId,
  parseBotHomeRoomId,
} from '../../../../../shared/bot-group.ts';
import type {
  GatewaySnapshot,
  UnifiedThreadProjection,
  WorkspaceTabId,
} from '../../../api/v4-types.ts';
import {v4Api} from '../../../api/v4-client.ts';
import type {DiscoveredLocalCli} from '../../../../../main/providers/local-cli-discovery.ts';
import {
  sessionStore,
  useSessionChannelState,
} from '../../../store/session-store.ts';
import {
  isActiveTurnState,
  projectSessionTimeline,
} from '../../session/session-timeline-projection.ts';
import {SessionActionButton} from '../../session/SessionComposer.tsx';
import {SessionTimeline} from '../../session/SessionTimeline.tsx';
import {CdsIcon} from '../CdsIcon.tsx';
import {ComposerRunControls} from '../ComposerRunControls.tsx';
import {
  buildComposerModels,
  isUnavailableCliModel,
} from '../composer-models.ts';
import {
  ComposerContext,
  ComposerInput,
  ComposerSeat,
  contextUsage,
  hasCliEffort,
  useComposerRun,
} from '../ConversationComposer.tsx';
import {
  ConversationTail,
  ConversationTranscript,
} from '../ConversationTurn.tsx';
import {MessageActions, type ActionMessage} from '../MessageActions.tsx';
import {InteractiveBreadcrumbBar} from '../InteractiveBreadcrumbBar.tsx';
import type {BreadcrumbSegment} from '../conversation-breadcrumb-model.ts';
import type {MailTraceTarget} from '../ClaudeStreamCards.tsx';
import {
  buildMinimapItemsFromTimeline,
  ConversationDotMinimap,
} from '../ConversationDotMinimap.tsx';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar} from './BotAvatar.tsx';
import {
  botApi,
  deleteBotGroup,
  getBotGroup,
  openBotHomeRoom,
  rewindBotGroup,
  sendBotGroupMessage,
  setBotGroupPermissionMode,
  stopBotGroup,
  updateBotGroup,
} from './botApi.ts';
import './bot-group-room.css';

export interface BotGroupRoomViewProps {
  readonly onRefreshModels?: () => void;
  readonly detectedClis: readonly DiscoveredLocalCli[];
  readonly gateway?: GatewaySnapshot | null;
  readonly theme: 'light' | 'dark';
  readonly groupId: string;
  readonly projectPath?: string;
  readonly bots: readonly BotSidebarBotSummary[];
  readonly language: StudioLang;
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly onOpenLiveThread?: (thread: UnifiedThreadProjection) => void;
  readonly onOpenTab?: (
    tab: WorkspaceTabId,
    extra?: {readonly blockId?: string; readonly threadId?: string},
  ) => void;
  readonly breadcrumbSegments?: readonly BreadcrumbSegment[];
  readonly inspectorOpen?: boolean;
  readonly activeTab?: WorkspaceTabId;
  readonly onToggleFlow?: () => void;
  readonly onToggleDocs?: () => void;
  readonly onGroupChanged?: () => void;
  readonly onGroupDeleted?: (groupId: string) => void;
  readonly onOpenMailTarget?: (target: MailTraceTarget) => void;
  readonly groupNameLookup?: Readonly<Record<string, string>>;
  readonly readOnlyDrawer?: boolean;
}

function formatClock(iso: string, language: StudioLang): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleTimeString(language === 'en' ? 'en-US' : 'zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: language === 'en',
  });
}

export function BotGroupRoomView({
  groupId,
  projectPath,
  onRefreshModels,
  detectedClis,
  gateway = null,
  theme,
  bots,
  language,
  liveThreads = [],
  onOpenLiveThread,
  onOpenTab,
  breadcrumbSegments,
  inspectorOpen = false,
  activeTab = 'thread',
  onToggleFlow,
  onToggleDocs,
  onGroupChanged,
  onGroupDeleted,
  onOpenMailTarget,
  groupNameLookup,
  readOnlyDrawer = false,
}: BotGroupRoomViewProps): ReactElement {
  const roomSessionId = useMemo(() => botRoomSessionId(groupId), [groupId]);
  const homeBotId = parseBotHomeRoomId(groupId)?.botId ?? null;
  const homeBot = bots.find(bot => bot.botId === homeBotId);
  const homeName = homeBot?.name;
  const [run, setRun] = useComposerRun('bot:' + groupId);
  const modelCatalog = useMemo(
    () => buildComposerModels(detectedClis, gateway),
    [detectedClis, gateway],
  );
  const handleRunChange = useCallback(
    (patch: Parameters<typeof setRun>[0]) => {
      setRun(patch);
      if (
        homeBotId &&
        (patch.cliId !== undefined || patch.model !== undefined)
      ) {
        const nextCli = patch.cliId ?? run.cliId ?? homeBot?.primaryCli;
        const nextModel = patch.model ?? run.model ?? homeBot?.model ?? '';
        if (nextCli) {
          void botApi
            .updateBot(homeBotId, {
              primaryCli: nextCli,
              model: nextModel,
            })
            .then(() => onGroupChanged?.())
            .catch(() => {
              // Keep local composer selection even if backend manifest write fails transiently.
            });
        }
      }
    },
    [
      homeBot?.model,
      homeBot?.primaryCli,
      homeBotId,
      onGroupChanged,
      run.cliId,
      run.model,
      setRun,
    ],
  );
  const cliId = run.cliId ?? homeBot?.primaryCli;
  const model = run.model ?? homeBot?.model;
  const unavailableModel = isUnavailableCliModel(detectedClis, cliId, model);
  const activeModel = modelCatalog.find(
    entry =>
      (entry.cliId && entry.cliId === cliId && entry.modelId === model) ||
      (run.providerId &&
        entry.providerId === run.providerId &&
        entry.modelId === model),
  );
  const initialized = useRef<string | null>(null);
  const [group, setGroup] = useState<BotGroup | null>(null);
  const roomChannel = useSessionChannelState(roomSessionId, 'main');
  const journalEntries = roomChannel.entries;
  const activeTurn = roomChannel.activeTurn;
  const latestTurn = roomChannel.latestTurn;
  const supersededByTurn = roomChannel.supersededByTurn;
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [editingMembers, setEditingMembers] = useState(false);
  const [memberDraft, setMemberDraft] = useState<string[]>([]);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const botsById = useMemo(() => new Map(bots.map(b => [b.botId, b])), [bots]);

  const loadRoom = useCallback(async () => {
    try {
      if (homeBotId && initialized.current !== groupId) {
        await openBotHomeRoom(homeBotId, projectPath);
        initialized.current = groupId;
      }
      const liveSince = sessionStore.getChannelState(roomSessionId, 'main');
      const [groupRes, journalRes] = await Promise.all([
        getBotGroup(groupId),
        v4Api.getSessionJournal(roomSessionId, 'main'),
      ]);
      setGroup(groupRes.group);
      sessionStore.hydrateChannel({
        sessionId: roomSessionId,
        channelId: 'main',
        entries: journalRes.entries,
        activeTurn: journalRes.activeTurn ?? null,
        latestTurn: journalRes.latestTurn ?? journalRes.activeTurn ?? null,
        liveSince,
      });
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [groupId, homeBotId, projectPath, roomSessionId]);

  useEffect(() => {
    void loadRoom();
  }, [loadRoom]);

  useEffect(() => {
    const releaseSse = sessionStore.connectSse();
    const unsubEvents = sessionStore.subscribeRawEvents(ev => {
      if (ev.type === 'session.turn.state' && ev.sessionId === roomSessionId) {
        onGroupChanged?.();
        return;
      }
      const data = ev as unknown as Record<string, unknown>;
      if (data['groupId'] === groupId && ev.type === 'v4.bot_group.updated') {
        void loadRoom();
        onGroupChanged?.();
      }
    });
    return () => {
      unsubEvents();
      releaseSse();
    };
  }, [groupId, roomSessionId, loadRoom, onGroupChanged]);

  const memberBots = useMemo(
    () =>
      (group?.members ?? [])
        .map(m => botsById.get(m.botId))
        .filter((b): b is BotSidebarBotSummary => Boolean(b)),
    [group, botsById],
  );

  const isRunning = isActiveTurnState(activeTurn?.state) || sending;

  const speakingBotIds = useMemo(() => {
    const active = new Set<string>();
    if (isActiveTurnState(activeTurn?.state)) {
      for (const entry of journalEntries) {
        if (
          entry.turnId === activeTurn?.turnId &&
          entry.attemptId === activeTurn.attemptId &&
          entry.supersededByAttemptId === null
        ) {
          const bid = entry.payload['botId'];
          if (typeof bid === 'string' && bid) active.add(bid);
        }
      }
    }
    return active;
  }, [activeTurn, journalEntries]);

  const mentionOptions = useMemo(() => {
    if (homeBotId || mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    const list: {id: string; name: string; bot?: BotSidebarBotSummary}[] = [
      {id: 'everyone', name: 'everyone'},
      ...memberBots.map(b => ({id: b.botId, name: b.name, bot: b})),
    ];
    return list.filter(item => item.name.toLowerCase().includes(q));
  }, [homeBotId, mentionQuery, memberBots]);

  const timelineBlocks = useMemo(
    () =>
      projectSessionTimeline({
        entries: journalEntries,
        posts: [],
        activeTurn,
        latestTurn,
        language,
        supersededByTurn,
      }),
    [journalEntries, activeTurn, latestTurn, language, supersededByTurn],
  );

  const roomContextUsage = useMemo(() => {
    for (let i = journalEntries.length - 1; i >= 0; i -= 1) {
      const entry = journalEntries[i];
      if (entry?.supersededByAttemptId !== null) continue;
      const u = contextUsage(entry.payload['usage']);
      if (u) return u;
    }
    return undefined;
  }, [journalEntries]);

  const roomMessageChars = useMemo(() => {
    let chars = 0;
    for (const block of timelineBlocks) {
      if (block.kind === 'user_message') chars += block.content.length;
      else if (block.kind === 'assistant_text') chars += block.text.length;
      else if (block.kind === 'thinking') chars += block.text.length;
    }
    return chars;
  }, [timelineBlocks]);

  const lastUserPostId = useMemo(() => {
    for (let i = timelineBlocks.length - 1; i >= 0; i -= 1) {
      const b = timelineBlocks[i]!;
      if (b.kind === 'user_message') return b.postId;
    }
    return undefined;
  }, [timelineBlocks]);

  const handleDraftChange = (next: string) => {
    setDraft(next);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(next);
    setMentionQuery(match ? match[1]! : null);
    setMentionIndex(0);
  };

  const insertMention = (name: string) => {
    setDraft(prev => {
      if (/(?:^|\s)@[^\s@]*$/.test(prev)) {
        return prev.replace(/(^|\s)@[^\s@]*$/, `$1@${name} `);
      }
      const prefix = prev.trim() ? `${prev.trimEnd()} ` : '';
      return `${prefix}@${name} `;
    });
    setMentionQuery(null);
    inputRef.current?.focus();
  };

  const resolveHomeThinkingLevel = () =>
    hasCliEffort(cliId)
      ? run.thinkingLevel === 'max' && cliId !== 'claude'
        ? ('high' as const)
        : (run.thinkingLevel ?? ('high' as const))
      : undefined;

  const buildHomeComposerRun = () => {
    if (!homeBotId) return undefined;
    const thinkingLevel = resolveHomeThinkingLevel();
    return {
      ...run,
      cliId,
      model: model || undefined,
      thinkingLevel,
      permissionMode: run.permissionMode ?? DEFAULT_CLI_PERMISSION_MODE,
    };
  };

  const sendDirectText = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || sending || (homeBotId && unavailableModel)) return;
    setSending(true);
    setError('');
    try {
      await sendBotGroupMessage(groupId, {
        text,
        composerRun: buildHomeComposerRun(),
        clientMessageId:
          typeof crypto !== 'undefined' && 'randomUUID' in crypto
            ? crypto.randomUUID()
            : `gmsg-${Date.now()}`,
      });
      onGroupChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || sending || (homeBotId && unavailableModel)) return;
    setDraft('');
    setMentionQuery(null);
    await sendDirectText(text);
  };

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await stopBotGroup(groupId);
      onGroupChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStopping(false);
    }
  };

  const handleRetryTurn = async (input: {
    readonly turnId: string;
    readonly attemptId: number;
    readonly noticePostId: string;
    readonly sourcePostId?: string;
  }): Promise<boolean> => {
    try {
      const res = await sessionStore.retryTurn({
        sessionId: roomSessionId,
        channelId: 'main',
        turnId: input.turnId,
        noticePostId: input.noticePostId,
        sourcePostId: input.sourcePostId ?? input.turnId,
        failedAttemptId: input.attemptId,
        modelLabel: [cliId, model].filter(Boolean).join(' · ') || null,
        composerRun: buildHomeComposerRun(),
        thinkingLevel: homeBotId ? resolveHomeThinkingLevel() : undefined,
      });
      if (!res.retried) {
        await loadRoom();
        return false;
      }
      onGroupChanged?.();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await loadRoom();
      return false;
    }
  };

  const handleHistoryAction = async (
    action: 'rewind' | 'fork' | 'edit',
    post: ActionMessage,
    _lastPostId?: string,
    editText?: string,
  ): Promise<boolean> => {
    if (action === 'fork') {
      const snippet = post.content.trim();
      if (!snippet) return false;
      setDraft(prev =>
        prev.trim()
          ? `${prev.trim()}\n> ${snippet.slice(0, 200)}\n`
          : `> ${snippet.slice(0, 200)}\n`,
      );
      inputRef.current?.focus();
      return true;
    }
    try {
      const res = await rewindBotGroup(groupId, post.id);
      await loadRoom();
      onGroupChanged?.();
      if (action === 'edit' && editText?.trim()) {
        await sendDirectText(editText.trim());
      } else {
        setDraft(res.removedText);
        inputRef.current?.focus();
      }
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  const handleToggleReplyMode = async () => {
    if (!group) return;
    const nextMode: BotGroupReplyMode =
      group.replyMode === 'all' ? 'mentions_only' : 'all';
    try {
      const updated = await updateBotGroup(group.id, {
        revision: group.revision,
        replyMode: nextMode,
      });
      setGroup(updated.group);
      onGroupChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveMembers = async () => {
    if (!group || memberDraft.length < 2) return;
    try {
      const updated = await updateBotGroup(group.id, {
        revision: group.revision,
        memberBotIds: memberDraft,
      });
      setGroup(updated.group);
      setEditingMembers(false);
      onGroupChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async () => {
    if (!group) return;
    try {
      await deleteBotGroup(group.id);
      onGroupDeleted?.(group.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      mentionOptions.length > 0 &&
      !e.nativeEvent.isComposing &&
      e.nativeEvent.keyCode !== 229
    ) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIndex(
          i =>
            (i + (e.key === 'ArrowDown' ? 1 : mentionOptions.length - 1)) %
            mentionOptions.length,
        );
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const chosen = mentionOptions[mentionIndex] ?? mentionOptions[0];
        if (chosen) insertMention(chosen.name);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionQuery(null);
        return;
      }
    }
    if (
      e.key === 'Enter' &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing &&
      e.nativeEvent.keyCode !== 229
    ) {
      e.preventDefault();
      void handleSend();
    }
  };

  const canSend =
    Boolean(draft.trim()) && !sending && !(homeBotId && unavailableModel);

  const minimapItems = useMemo(
    () =>
      buildMinimapItemsFromTimeline(timelineBlocks, {
        mode: homeBotId ? 'chat' : 'group',
        language,
      }),
    [timelineBlocks, homeBotId, language],
  );

  return (
    <div
      className={`bgr-page${readOnlyDrawer ? ' is-readonly-drawer' : ''}`}
      data-testid={
        readOnlyDrawer ? 'bot-group-readonly-drawer' : 'bot-group-room-view'
      }
    >
      {!readOnlyDrawer ? (
        <header className="mpw-header bgr-header-bar">
          <InteractiveBreadcrumbBar
            segments={breadcrumbSegments}
            currentTitle={
              homeBotId
                ? `${homeName || group?.name || ''} · ${t(language, '主聊天', 'Home chat')}`
                : group?.name || t(language, 'Bot 群聊', 'Bot Group')
            }
            statusTone={
              isRunning
                ? 'running'
                : latestTurn?.state === 'failed'
                  ? 'failed'
                  : 'idle'
            }
            statusLabel={
              isRunning
                ? t(language, '运行中', 'Running')
                : t(language, '就绪', 'Ready')
            }
            inspectorOpen={inspectorOpen}
            activeTab={activeTab}
            showFlowButton={Boolean(onToggleFlow)}
            showDocButton={Boolean(onToggleDocs)}
            language={language}
            onToggleFlow={onToggleFlow}
            onToggleDocs={onToggleDocs}
            rightExtra={
              <div className="bgr-header-actions">
                {isRunning ? (
                  <button
                    type="button"
                    className="bgr-btn is-danger"
                    data-testid="bot-group-stop-btn"
                    disabled={stopping}
                    onClick={() => void handleStop()}
                  >
                    {t(language, '停止回复', 'Stop')}
                  </button>
                ) : null}
                {!homeBotId && (
                  <>
                    <button
                      type="button"
                      className="bgr-btn"
                      data-testid="bot-group-reply-mode-btn"
                      onClick={() => void handleToggleReplyMode()}
                    >
                      {group?.replyMode === 'all'
                        ? t(language, '全员回复', 'All reply')
                        : t(language, '仅 @ 回复', '@mentions only')}
                    </button>
                    <button
                      type="button"
                      className="bgr-btn"
                      onClick={() => {
                        setMemberDraft(
                          (group?.members ?? []).map(m => m.botId),
                        );
                        setEditingMembers(true);
                      }}
                    >
                      {t(language, '成员', 'Members')}
                    </button>
                    <button
                      type="button"
                      className="bgr-btn"
                      onClick={() => void handleDelete()}
                    >
                      {t(language, '删除', 'Delete')}
                    </button>
                  </>
                )}
              </div>
            }
          />
        </header>
      ) : null}
      {!homeBotId && memberBots.length > 0 ? (
        <div className="bgr-member-bar">
          <div className="bgr-member-strip">
            {memberBots.map(bot =>
              readOnlyDrawer ? (
                <span
                  key={bot.botId}
                  className={`bgr-member-chip${speakingBotIds.has(bot.botId) ? ' is-speaking' : ''}`}
                >
                  <BotAvatar
                    avatar={bot.avatar}
                    avatarColor={bot.avatarColor}
                    avatarOutfit={bot.avatarOutfit}
                    name={bot.name}
                    size={16}
                    rounded="circle"
                  />
                  <span>{bot.name}</span>
                </span>
              ) : (
                <button
                  key={bot.botId}
                  type="button"
                  className={`bgr-member-chip${speakingBotIds.has(bot.botId) ? ' is-speaking' : ''}`}
                  title={t(
                    language,
                    `点名 @${bot.name}`,
                    `Mention @${bot.name}`,
                  )}
                  onClick={() => insertMention(bot.name)}
                >
                  <BotAvatar
                    avatar={bot.avatar}
                    avatarColor={bot.avatarColor}
                    avatarOutfit={bot.avatarOutfit}
                    name={bot.name}
                    size={16}
                    rounded="circle"
                  />
                  <span>{bot.name}</span>
                </button>
              ),
            )}
          </div>
        </div>
      ) : null}

      <div className="bgr-stream-host">
        <ConversationDotMinimap
          items={minimapItems}
          viewportRef={viewportRef}
          language={language}
          testId={
            readOnlyDrawer ? 'group-drawer-dot-minimap' : 'bot-room-dot-minimap'
          }
        />
        <div
          ref={viewportRef}
          className="mp-subagent-stream bgr-viewport"
          data-testid="bot-group-messages"
        >
          <ConversationTranscript scope={roomSessionId}>
            {error ? (
              <div className="bgr-peer-line is-error" role="alert">
                {error}
              </div>
            ) : null}

            {timelineBlocks.length === 0 && !isRunning ? (
              <div className="bgr-empty">
                {homeBotId
                  ? t(language, '开始主聊天', 'Start a conversation')
                  : t(
                      language,
                      '输入 @成员名 或 @everyone 发起同室讨论。各 Bot 在独立会话中读取上下文并按需 @接力。',
                      'Type @Name or @everyone to start a room discussion. Members reply in isolated sessions and hand off via @Name.',
                    )}
              </div>
            ) : (
              <SessionTimeline
                blocks={timelineBlocks}
                activeTurn={activeTurn}
                language={language}
                busy={isRunning}
                groupRoomMode={!homeBotId}
                activeModelLabel={
                  [cliId, model].filter(Boolean).join(' · ') || undefined
                }
                liveThreads={liveThreads}
                onOpenLiveThread={onOpenLiveThread}
                onOpenTab={onOpenTab}
                onOpenMailTarget={onOpenMailTarget}
                groupNameLookup={groupNameLookup}
                testId="bot-room-session-timeline"
                onRetryTurn={readOnlyDrawer ? undefined : handleRetryTurn}
                onResolveDecision={
                  readOnlyDrawer
                    ? undefined
                    : async input => {
                        setError('');
                        try {
                          await sessionStore.resolveDecision({
                            sessionId: roomSessionId,
                            entryId: input.entryId,
                            optionId: input.optionId,
                            rationale: input.rationale,
                            label: input.label,
                            composerRun: buildHomeComposerRun(),
                            thinkingLevel: homeBotId
                              ? resolveHomeThinkingLevel()
                              : undefined,
                          });
                        } catch (err) {
                          setError(
                            err instanceof Error ? err.message : String(err),
                          );
                          throw err;
                        }
                      }
                }
                onMentionClick={
                  readOnlyDrawer
                    ? undefined
                    : handle => insertMention(handle.replace(/^@/, ''))
                }
                renderMessageActions={
                  readOnlyDrawer
                    ? undefined
                    : post => (
                        <MessageActions
                          post={{
                            id: post.id,
                            sessionId: roomSessionId,
                            authorKind:
                              post.authorKind === 'human' ? 'human' : 'agent',
                            createdAt: post.createdAt,
                            content: post.content,
                          }}
                          timeLabel={formatClock(post.createdAt, language)}
                          language={language}
                          busy={isRunning}
                          lastPostId={lastUserPostId}
                          capabilities={
                            cliId
                              ? getNativeCliHistoryCapabilities(cliId)
                              : undefined
                          }
                          onHistory={handleHistoryAction}
                          focusComposer={() => inputRef.current?.focus()}
                        />
                      )
                }
              />
            )}
            <div ref={endRef} className="chat-end-sentinel" />
          </ConversationTranscript>
        </div>
      </div>

      <ConversationTail
        viewport={viewportRef}
        end={endRef}
        streaming={isRunning}
        language={language}
        scope={roomSessionId}
      />

      {!readOnlyDrawer ? (
        <ComposerSeat>
          <div className="bgr-composer-anchor">
            {mentionOptions.length > 0 ? (
              <div className="bgr-mention-menu" role="listbox">
                {mentionOptions.map((opt, idx) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="option"
                    aria-selected={idx === mentionIndex}
                    className={`bgr-mention-option${idx === mentionIndex ? ' is-active' : ''}`}
                    onClick={() => insertMention(opt.name)}
                  >
                    {opt.bot ? (
                      <BotAvatar
                        avatar={opt.bot.avatar}
                        avatarColor={opt.bot.avatarColor}
                        avatarOutfit={opt.bot.avatarOutfit}
                        name={opt.bot.name}
                        size={18}
                        rounded="circle"
                      />
                    ) : null}
                    <span>@{opt.name}</span>
                  </button>
                ))}
              </div>
            ) : null}

            <div className="mpw-input-form mp-compact-composer mp-claude-composer">
              <div className="mpw-input-root">
                <div className="mpw-card is-claude-pill">
                  <ComposerInput
                    add={
                      !homeBotId && (
                        <button
                          type="button"
                          className="mpw-add is-claude-plus"
                          aria-label={t(language, '点名成员', 'Mention member')}
                          title={t(
                            language,
                            '点名成员 (@)',
                            'Mention member (@)',
                          )}
                          onClick={() => {
                            setMentionQuery(prev =>
                              prev === null ? '' : null,
                            );
                            setMentionIndex(0);
                            inputRef.current?.focus();
                          }}
                        >
                          <CdsIcon name="Add" size="small" />
                        </button>
                      )
                    }
                    field={{
                      ref: inputRef,
                      value: draft,
                      'data-testid': 'bot-group-composer',
                      placeholder: homeBotId
                        ? t(
                            language,
                            `给 ${homeName || group?.name || 'Bot'} 发消息…`,
                            `Message ${homeName || group?.name || 'bot'}…`,
                          )
                        : t(
                            language,
                            '输入 @点名成员 或直接发消息，支持 Markdown…',
                            'Mention @Bot or send a message (Markdown supported)…',
                          ),
                      onChange: e => handleDraftChange(e.currentTarget.value),
                      onKeyDown: onComposerKeyDown,
                    }}
                    submit={
                      <SessionActionButton
                        activeTurn={activeTurn}
                        isRunning={isRunning}
                        allowSteer={Boolean(homeBotId)}
                        canSend={canSend}
                        language={language}
                        testId="bot-group-send-btn"
                        onStop={() => void handleStop()}
                        onSend={() => void handleSend()}
                      />
                    }
                  />
                </div>
              </div>
            </div>
          </div>
          {homeBotId && unavailableModel && (
            <small role="status">
              {t(
                language,
                '这个模型已不可用，请在下方选择其他模型。',
                'This model is unavailable. Choose another below.',
              )}
            </small>
          )}
          {homeBotId && (
            <div className="mpw-claude-footer">
              <ComposerRunControls
                onRefreshModels={onRefreshModels}
                modelCatalog={modelCatalog}
                activeEntry={activeModel}
                defaultCliId={cliId}
                language={language}
                theme={theme}
                modelLabel={[cliId, model].filter(Boolean).join(' · ')}
                runOptions={run}
                setRunOptions={handleRunChange}
                canSetEffort={hasCliEffort(cliId)}
                permissionMode={
                  run.permissionMode ?? DEFAULT_CLI_PERMISSION_MODE
                }
                onChangePermissionMode={mode => {
                  setRun({permissionMode: mode});
                  void setBotGroupPermissionMode(groupId, mode);
                }}
                context={
                  <ComposerContext
                    usage={roomContextUsage}
                    language={language}
                    limit={activeModel?.contextWindow}
                    estimate={{messages: Math.round(roomMessageChars / 3.2)}}
                  />
                }
              />
            </div>
          )}
        </ComposerSeat>
      ) : null}

      {!readOnlyDrawer && editingMembers ? (
        <div
          className="bgr-modal-backdrop"
          onClick={() => setEditingMembers(false)}
        >
          <div className="bgr-modal" onClick={e => e.stopPropagation()}>
            <h2>{t(language, '管理群成员', 'Manage group members')}</h2>
            <div className="bgr-member-picker">
              {bots.map(bot => {
                const checked = memberDraft.includes(bot.botId);
                return (
                  <label key={bot.botId} className="bgr-member-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={e => {
                        setMemberDraft(prev =>
                          e.currentTarget.checked
                            ? [...prev, bot.botId]
                            : prev.filter(id => id !== bot.botId),
                        );
                      }}
                    />
                    <BotAvatar
                      avatar={bot.avatar}
                      avatarColor={bot.avatarColor}
                      avatarOutfit={bot.avatarOutfit}
                      name={bot.name}
                      size={18}
                      rounded="circle"
                    />
                    <span>{bot.name}</span>
                  </label>
                );
              })}
            </div>
            <div className="bgr-modal-foot">
              <button
                type="button"
                className="bgr-btn"
                onClick={() => setEditingMembers(false)}
              >
                {t(language, '取消', 'Cancel')}
              </button>
              <button
                type="button"
                className="bgr-btn is-primary"
                disabled={memberDraft.length < 2}
                onClick={() => void handleSaveMembers()}
              >
                {t(language, '保存', 'Save')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
