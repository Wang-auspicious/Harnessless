import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import type {
  BotGroup,
  BotGroupMessage,
  BotGroupReplyMode,
  BotGroupTurn,
  BotSidebarBotSummary,
} from '../../../../../shared/bot-group.ts';
import {isBotHomeRoom} from '../../../../../shared/bot-group.ts';
import {v4Api} from '../../../api/v4-client.ts';
import {CdsIcon} from '../CdsIcon.tsx';
import {ComposerRunControls} from '../ComposerRunControls.tsx';
import {
  buildComposerModels,
  isUnavailableCliModel,
} from '../composer-models.ts';
import type {DiscoveredLocalCli} from '../../../../../main/providers/local-cli-discovery.ts';
import {
  ComposerInput,
  ComposerSeat,
  hasCliEffort,
  useComposerRun,
} from '../ConversationComposer.tsx';
import {
  ConversationTail,
  ConversationTranscript,
  ConversationTurn,
} from '../ConversationTurn.tsx';
import {MessageActions, type ActionMessage} from '../MessageActions.tsx';
import {MpMarkdown} from '../MpMarkdown.tsx';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar} from './BotAvatar.tsx';
import {
  deleteBotGroup,
  listBotGroupMessages,
  openBotHomeRoom,
  rewindBotGroup,
  sendBotGroupMessage,
  stopBotGroup,
  updateBotGroup,
} from './botApi.ts';
import './bot-group-room.css';

export interface BotGroupRoomViewProps {
  readonly onRefreshModels?: () => void;
  readonly detectedClis: readonly DiscoveredLocalCli[];
  readonly theme: 'light' | 'dark';
  readonly groupId: string;
  readonly bots: readonly BotSidebarBotSummary[];
  readonly language: StudioLang;
  readonly onGroupChanged?: () => void;
  readonly onGroupDeleted?: (groupId: string) => void;
}

const PROTOCOL_SECTION_RE =
  /\n##\s+(?:Parallel Grounding Evidence|Critique Protocol(?:\s*\(Strict\))?)\b/i;
const LEGACY_REVIEW_HEADER_RE =
  /^((?:@[^\n]+\n)?)\[Zero-History Spec Review\s*·\s*Round\s*(\d+)\]\n/i;
const COLLAPSE_LINE_LIMIT = 14;
const COLLAPSE_CHAR_LIMIT = 900;

function formatClock(iso: string, language: StudioLang): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleTimeString(language === 'en' ? 'en-US' : 'zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: language === 'en',
  });
}

function splitOwnerProtocol(raw: string): {
  readonly visible: string;
  readonly protocol: string | null;
} {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  const match = PROTOCOL_SECTION_RE.exec(normalized);
  if (!match || match.index === undefined) {
    return {visible: normalized, protocol: null};
  }
  const head = normalized.slice(0, match.index).trim();
  const tail = normalized.slice(match.index).trim();
  const headerMatch = LEGACY_REVIEW_HEADER_RE.exec(head);
  if (headerMatch) {
    const mentions = headerMatch[1]?.trim() ?? '';
    const round = headerMatch[2] ?? '1';
    const rest = head.slice(headerMatch[0].length);
    const project =
      /Target Project:\s*([^\n(]+)/i.exec(rest)?.[1]?.trim() ?? '';
    const request = /Raw Request:\s*([^\n]+)/i.exec(rest)?.[1]?.trim() ?? '';
    const summary = [
      mentions,
      project
        ? `**Spec 评审 · 第 ${round} 轮** · \`${project}\``
        : `**Spec 评审 · 第 ${round} 轮**`,
      request ? `\n${request}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    return {visible: summary, protocol: `${rest}\n\n${tail}`.trim()};
  }
  return {visible: head || normalized, protocol: tail};
}

function collapsePreviewText(raw: string): {
  readonly preview: string;
  readonly isLong: boolean;
} {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (
    lines.length <= COLLAPSE_LINE_LIMIT &&
    raw.length <= COLLAPSE_CHAR_LIMIT
  ) {
    return {preview: raw, isLong: false};
  }
  const clippedLines = lines.slice(0, 10).join('\n');
  const preview =
    clippedLines.length > 680
      ? `${clippedLines.slice(0, 680).trimEnd()}…`
      : `${clippedLines}\n…`;
  return {preview, isLong: true};
}

interface LiveTurnStreamState {
  readonly activity?: string;
  readonly liveCommand?: string;
  readonly liveText?: string;
  readonly toolCount?: number;
  readonly startedAt?: number;
}

function sanitizeDisplayCommand(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (
    /-EncodedCommand\b/i.test(clean) ||
    /powershell(?:\.exe)?\s+-NoLogo/i.test(clean)
  ) {
    return '环境初始化脚本（已隐藏内部参数）';
  }
  return clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
}

function formatDurationSeconds(
  ms: number | undefined,
  language: StudioLang,
): string {
  if (!ms || ms < 500) return '';
  const sec = Math.max(1, Math.round(ms / 1000));
  return language === 'en' ? `Worked ${sec}s` : `工作了 ${sec}s`;
}

function isHandoffPauseNotice(msg: BotGroupMessage): boolean {
  return (
    msg.author.kind === 'system' &&
    (msg.id.startsWith('handoff-cap:') ||
      msg.text.includes('接力') ||
      msg.text.toLowerCase().includes('hand-off'))
  );
}

export function BotGroupRoomView({
  groupId,
  onRefreshModels,
  detectedClis,
  theme,
  bots,
  language,
  onGroupChanged,
  onGroupDeleted,
}: BotGroupRoomViewProps): ReactElement {
  const homeBotId = isBotHomeRoom(groupId)
    ? groupId.slice('home-'.length)
    : null;
  const homeBot = bots.find(bot => bot.botId === homeBotId);
  const homeName = homeBot?.name;
  const [run, setRun] = useComposerRun('bot:' + groupId);
  const modelCatalog = useMemo(
    () => buildComposerModels(detectedClis),
    [detectedClis],
  );
  const cliId = run.cliId ?? homeBot?.primaryCli;
  const model = run.model ?? homeBot?.model;
  const unavailableModel = isUnavailableCliModel(detectedClis, cliId, model);
  const activeModel = modelCatalog.find(
    entry => entry.cliId === cliId && entry.modelId === model,
  );
  const initialized = useRef<string | null>(null);
  const [group, setGroup] = useState<BotGroup | null>(null);
  const [messages, setMessages] = useState<readonly BotGroupMessage[]>([]);
  const [activeTurnCount, setActiveTurnCount] = useState(0);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [expandedTurns, setExpandedTurns] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [expandedTraces, setExpandedTraces] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [liveStreams, setLiveStreams] = useState<
    Readonly<Record<string, LiveTurnStreamState>>
  >({});
  const [editingMembers, setEditingMembers] = useState(false);
  const [memberDraft, setMemberDraft] = useState<string[]>([]);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const botsById = useMemo(() => new Map(bots.map(b => [b.botId, b])), [bots]);

  const loadRoom = useCallback(async () => {
    try {
      if (homeBotId && initialized.current !== groupId) {
        await openBotHomeRoom(homeBotId);
        initialized.current = groupId;
      }
      const res = await listBotGroupMessages(groupId, {limit: 200});
      setGroup(res.group);
      setMessages(res.messages);
      setActiveTurnCount(res.activeTurnCount);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [groupId, homeBotId]);

  useEffect(() => {
    void loadRoom();
  }, [loadRoom]);

  useEffect(() => {
    const unsubscribe = v4Api.subscribeEvents(ev => {
      const data = ev as unknown as Record<string, unknown>;
      if (data['groupId'] !== groupId) return;
      if (ev.type === 'v4.bot_group.turn_stream') {
        const opId = String(data['operationId'] ?? '');
        if (!opId) return;
        setLiveStreams(prev => ({
          ...prev,
          [opId]: {
            ...prev[opId],
            ...(typeof data['activity'] === 'string'
              ? {activity: data['activity']}
              : {}),
            ...(typeof data['liveCommand'] === 'string'
              ? {liveCommand: data['liveCommand']}
              : {}),
            ...(typeof data['liveText'] === 'string'
              ? {liveText: data['liveText']}
              : {}),
            ...(typeof data['toolCount'] === 'number'
              ? {toolCount: data['toolCount']}
              : {}),
            ...(typeof data['startedAt'] === 'number'
              ? {startedAt: data['startedAt']}
              : {}),
          },
        }));
        return;
      }
      if (
        ev.type === 'v4.bot_group.message' ||
        ev.type === 'v4.bot_group.updated' ||
        ev.type === 'v4.bot_group.stopped'
      ) {
        void loadRoom();
        onGroupChanged?.();
      }
    });
    return unsubscribe;
  }, [groupId, loadRoom, onGroupChanged]);

  useEffect(() => {
    const interval = window.setInterval(
      () => {
        void loadRoom();
      },
      activeTurnCount > 0 ? 2500 : 8000,
    );
    return () => window.clearInterval(interval);
  }, [loadRoom, activeTurnCount]);

  const memberBots = useMemo(
    () =>
      (group?.members ?? [])
        .map(m => botsById.get(m.botId))
        .filter((b): b is BotSidebarBotSummary => Boolean(b)),
    [group, botsById],
  );

  const speakingBotIds = useMemo(() => {
    const active = new Set<string>();
    for (const msg of messages) {
      for (const turn of msg.turns) {
        if (turn.status === 'queued' || turn.status === 'running') {
          active.add(turn.botId);
        }
      }
    }
    return active;
  }, [messages]);

  const mentionOptions = useMemo(() => {
    if (homeBotId || mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    const list: {id: string; name: string; bot?: BotSidebarBotSummary}[] = [
      {id: 'everyone', name: 'everyone'},
      ...memberBots.map(b => ({id: b.botId, name: b.name, bot: b})),
    ];
    return list.filter(item => item.name.toLowerCase().includes(q));
  }, [homeBotId, mentionQuery, memberBots]);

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

  const sendDirectText = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || sending || (homeBotId && unavailableModel)) return;
    setSending(true);
    setError('');
    try {
      await sendBotGroupMessage(groupId, {
        text,
        composerRun: homeBotId
          ? {
              ...run,
              cliId,
              model: model || undefined,
              thinkingLevel: hasCliEffort(cliId)
                ? run.thinkingLevel === 'max' && cliId !== 'claude'
                  ? 'high'
                  : (run.thinkingLevel ?? 'high')
                : undefined,
            }
          : undefined,
        clientMessageId:
          typeof crypto !== 'undefined' && 'randomUUID' in crypto
            ? crypto.randomUUID()
            : `gmsg-${Date.now()}`,
      });
      await loadRoom();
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
      await loadRoom();
      onGroupChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStopping(false);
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

  const toggleExpandTurn = (operationId: string) => {
    setExpandedTurns(prev => {
      const next = new Set(prev);
      if (next.has(operationId)) next.delete(operationId);
      else next.add(operationId);
      return next;
    });
  };

  const toggleExpandTraces = (operationId: string) => {
    setExpandedTraces(prev => {
      const next = new Set(prev);
      if (next.has(operationId)) next.delete(operationId);
      else next.add(operationId);
      return next;
    });
  };

  const lastMessageId = messages.at(-1)?.id;

  const renderTurn = (
    msg: BotGroupMessage,
    turn: BotGroupTurn,
  ): ReactElement | null => {
    if (turn.quiet) return null;
    const isWorking = turn.status === 'queued' || turn.status === 'running';
    const stream = isWorking ? liveStreams[turn.operationId] : undefined;
    const durationText = formatDurationSeconds(turn.durationMs, language);
    const statusText =
      turn.status === 'queued'
        ? t(language, '排队中…', 'Queued…')
        : turn.status === 'running'
          ? stream?.liveCommand
            ? sanitizeDisplayCommand(stream.liveCommand)
            : t(language, '回复中…', 'Replying…')
          : turn.status === 'stopped'
            ? t(language, '已停止', 'Stopped')
            : turn.status === 'interrupted'
              ? t(language, '重启中断', 'Interrupted')
              : turn.status === 'failed'
                ? turn.error || t(language, '回复失败', 'Failed')
                : durationText;

    const rawReply = (turn.reply ?? '').trim();
    const traceCount = turn.toolTraces?.length ?? 0;
    const hasProcessDetails = traceCount > 0 || Boolean(turn.thinking?.trim());
    const tracesOpen = expandedTraces.has(turn.operationId);
    const isExpanded = expandedTurns.has(turn.operationId);
    const {preview, isLong} = collapsePreviewText(rawReply);
    const displayedReply = isExpanded ? rawReply : preview;
    const actionPost: ActionMessage = {
      id: turn.operationId,
      sessionId: `bot-group:${groupId}`,
      authorKind: 'agent',
      createdAt: turn.completedAt || turn.startedAt || msg.createdAt,
      content: rawReply,
    };

    const heading = (
      <div className="mp-chat-speaker-quiet bgr-turn-heading">
        <span className="bot-speaker-mascot" aria-hidden="true">
          <BotAvatar
            avatar={turn.avatar}
            avatarColor={turn.avatarColor}
            avatarOutfit={turn.avatarOutfit}
            name={turn.botName}
            size={20}
            rounded="circle"
          />
        </span>
        <span className="cds-assistant-name">{turn.botName}</span>
        {turn.modelLabel ? (
          <span className="bgr-turn-model">{turn.modelLabel}</span>
        ) : null}
        {statusText ? (
          <span
            className={`bgr-turn-status${turn.status === 'failed' ? ' is-error' : ''}`}
          >
            {statusText}
          </span>
        ) : null}
        <span className="bgr-turn-inline-actions">
          <button
            type="button"
            className="bgr-icon-action"
            title={t(
              language,
              `回复 @${turn.botName}`,
              `Reply to @${turn.botName}`,
            )}
            aria-label={t(
              language,
              `回复 @${turn.botName}`,
              `Reply to @${turn.botName}`,
            )}
            onClick={() => insertMention(turn.botName)}
          >
            @
          </button>
        </span>
      </div>
    );

    const actions = rawReply ? (
      <MessageActions
        post={actionPost}
        timeLabel={formatClock(actionPost.createdAt, language)}
        language={language}
        busy={sending || activeTurnCount > 0}
        lastPostId={lastMessageId}
        onHistory={handleHistoryAction}
        focusComposer={() => inputRef.current?.focus()}
      />
    ) : null;

    return (
      <ConversationTurn
        key={turn.operationId}
        human={false}
        heading={heading}
        actions={actions}
        testId={`bot-group-turn-${turn.botId}`}
      >
        {hasProcessDetails ? (
          <div className="bgr-turn-trace">
            <button
              type="button"
              className="bgr-turn-trace-toggle"
              onClick={() => toggleExpandTraces(turn.operationId)}
            >
              <span>
                {traceCount > 0
                  ? language === 'en'
                    ? `Ran ${traceCount} command${traceCount === 1 ? '' : 's'}`
                    : `已运行 ${traceCount} 条命令`
                  : t(language, '查看推理过程', 'View reasoning')}
                {durationText ? ` · ${durationText}` : ''}
              </span>
              <span aria-hidden="true">{tracesOpen ? '▾' : '▸'}</span>
            </button>
            {tracesOpen ? (
              <div className="bgr-turn-trace-list">
                {turn.thinking?.trim() ? (
                  <div className="bgr-turn-thinking">
                    {turn.thinking.trim().slice(0, 1200)}
                  </div>
                ) : null}
                {(turn.toolTraces ?? []).map((trace, idx) => (
                  <div
                    key={`${turn.operationId}-t-${idx}`}
                    className="bgr-turn-trace-item"
                  >
                    <span
                      className={`bgr-trace-dot${trace.ok ? ' is-ok' : ' is-fail'}`}
                      aria-hidden="true"
                    />
                    <span className="bgr-trace-tool">{trace.toolName}</span>
                    <code className="bgr-trace-cmd">
                      {sanitizeDisplayCommand(trace.command || trace.summary)}
                    </code>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {rawReply ? (
          <div className="mp-chat-answer">
            <MpMarkdown
              text={displayedReply}
              onMentionClick={handle => insertMention(handle.replace(/^@/, ''))}
            />
            {isLong ? (
              <button
                type="button"
                className="bgr-expand-toggle"
                onClick={() => toggleExpandTurn(turn.operationId)}
              >
                {isExpanded
                  ? t(language, '收起长回复', 'Show less')
                  : t(language, '展开完整回复', 'Show full reply')}
              </button>
            ) : null}
          </div>
        ) : isWorking ? (
          <div className="bgr-working-placeholder">
            {stream?.liveText?.trim() ? (
              <div className="mp-chat-answer">
                <MpMarkdown text={stream.liveText.trim()} />
              </div>
            ) : (
              <span>
                {stream?.liveCommand
                  ? `${t(language, '正在执行', 'Running')}: ${sanitizeDisplayCommand(stream.liveCommand)}`
                  : t(language, '正在整理观点…', 'Drafting response…')}
              </span>
            )}
          </div>
        ) : null}
      </ConversationTurn>
    );
  };

  const canSend = Boolean(draft.trim());
  const showStop = !canSend && activeTurnCount > 0;

  return (
    <div className="bgr-page" data-testid="bot-group-room-view">
      <header className="bgr-header">
        <div className="bgr-header-left">
          <h1 className="bgr-title">
            {homeBotId
              ? `${homeName || group?.name || ''} · ${t(language, '主聊天', 'Home chat')}`
              : group?.name || t(language, 'Bot 群聊', 'Bot Group')}
          </h1>
          {!homeBotId && (
            <div className="bgr-member-strip">
              {memberBots.map(bot => (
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
              ))}
            </div>
          )}
        </div>

        <div className="bgr-header-actions">
          {activeTurnCount > 0 ? (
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
                  setMemberDraft((group?.members ?? []).map(m => m.botId));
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
      </header>

      <div
        ref={viewportRef}
        className="mp-subagent-stream bgr-viewport"
        data-testid="bot-group-messages"
      >
        <ConversationTranscript scope={`bot-group:${groupId}`}>
          {error ? (
            <div className="bgr-peer-line is-error" role="alert">
              {error}
            </div>
          ) : null}

          {messages.length === 0 ? (
            <div className="bgr-empty">
              {homeBotId
                ? t(language, '开始主聊天', 'Start a conversation')
                : t(
                    language,
                    '输入 @成员名 或 @everyone 发起同室讨论。各 Bot 在独立会话中读取上下文并按需 @接力。',
                    'Type @Name or @everyone to start a room discussion. Members reply in isolated sessions and hand off via @Name.',
                  )}
            </div>
          ) : null}

          {messages.map(msg => {
            if (msg.author.kind === 'owner') {
              const {visible, protocol} = splitOwnerProtocol(msg.text);
              const ownerActionPost: ActionMessage = {
                id: msg.id,
                sessionId: `bot-group:${groupId}`,
                authorKind: 'human',
                createdAt: msg.createdAt,
                content: visible,
                readBy: msg.turns
                  .filter(
                    item =>
                      item.status === 'completed' || item.status === 'running',
                  )
                  .map(item => item.botName),
              };
              return (
                <div key={msg.id} className="bgr-msg-group">
                  <ConversationTurn
                    human
                    testId={`bot-group-owner-${msg.id}`}
                    actions={
                      <MessageActions
                        post={ownerActionPost}
                        timeLabel={formatClock(msg.createdAt, language)}
                        language={language}
                        busy={sending || activeTurnCount > 0}
                        lastPostId={lastMessageId}
                        onHistory={handleHistoryAction}
                        focusComposer={() => inputRef.current?.focus()}
                      />
                    }
                    additions={
                      protocol ? (
                        <details className="bgr-protocol-fold">
                          <summary>
                            {t(
                              language,
                              '查看附带的上下文与评审协议',
                              'View attached context & review protocol',
                            )}
                          </summary>
                          <div className="bgr-protocol-body">
                            <MpMarkdown text={protocol} />
                          </div>
                        </details>
                      ) : undefined
                    }
                  >
                    <MpMarkdown
                      text={visible}
                      onMentionClick={handle =>
                        insertMention(handle.replace(/^@/, ''))
                      }
                    />
                  </ConversationTurn>
                  {msg.turns.map(turn => renderTurn(msg, turn))}
                </div>
              );
            }

            if (msg.author.kind === 'system') {
              const pauseCap = isHandoffPauseNotice(msg);
              return (
                <div key={msg.id} className="bgr-peer-line" role="status">
                  <span>
                    {pauseCap
                      ? t(
                          language,
                          '自动接力已暂停 · 回复即可继续',
                          'Auto hand-offs paused · reply to continue',
                        )
                      : msg.text}
                  </span>
                  {pauseCap ? (
                    <span className="bgr-peer-actions">
                      <button
                        type="button"
                        className="bgr-peer-action-btn"
                        disabled={sending || activeTurnCount > 0}
                        onClick={() =>
                          void sendDirectText(
                            t(
                              language,
                              '@everyone 请各用 3 条以内收敛最终结论，无需再互相点名。',
                              '@everyone Summarize final consensus in <= 3 bullets without further hand-offs.',
                            ),
                          )
                        }
                      >
                        {t(language, '收敛结论', 'Summarize consensus')}
                      </button>
                    </span>
                  ) : null}
                </div>
              );
            }

            return (
              <div key={msg.id} className="bgr-msg-group">
                {msg.mentioned && msg.requester ? (
                  <div className="bgr-peer-line">
                    <span>
                      {t(
                        language,
                        `${msg.requester.name} 接力点名 ${msg.turns[0]?.botName ?? ''}`.trim(),
                        `${msg.requester.name} asked ${msg.turns[0]?.botName ?? ''}`.trim(),
                      )}
                    </span>
                  </div>
                ) : null}
                {msg.turns.map(turn => renderTurn(msg, turn))}
              </div>
            );
          })}
          <div ref={endRef} className="chat-end-sentinel" />
        </ConversationTranscript>
      </div>

      <ConversationTail
        viewport={viewportRef}
        end={endRef}
        streaming={activeTurnCount > 0}
        language={language}
        scope={`bot-group:${groupId}`}
      />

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
                          setMentionQuery(prev => (prev === null ? '' : null));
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
                    <button
                      type="button"
                      className={
                        'mpw-primary ' +
                        (canSend
                          ? 'is-ready'
                          : showStop
                            ? 'is-stop'
                            : 'is-quiet')
                      }
                      data-testid="bot-group-send-btn"
                      disabled={
                        sending ||
                        (!showStop &&
                          (!canSend || Boolean(homeBotId && unavailableModel)))
                      }
                      aria-label={
                        showStop
                          ? t(language, '停止回复', 'Stop')
                          : t(language, '发送', 'Send')
                      }
                      onClick={
                        showStop
                          ? () => void handleStop()
                          : () => void handleSend()
                      }
                    >
                      <CdsIcon
                        name={showStop ? 'Stop' : 'ArrowReturn'}
                        size="small"
                      />
                    </button>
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
              language={language}
              theme={theme}
              modelLabel={[cliId, model].filter(Boolean).join(' · ')}
              runOptions={run}
              setRunOptions={setRun}
              canSetEffort={hasCliEffort(cliId)}
              executionMode="live"
              fixedLive
              context={null}
            />
          </div>
        )}
      </ComposerSeat>

      {editingMembers ? (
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
