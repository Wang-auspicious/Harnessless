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
import {MpMarkdown} from '../MpMarkdown.tsx';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar} from './BotAvatar.tsx';
import {
  createBotGroup,
  deleteBotGroup,
  listBotGroupMessages,
  sendBotGroupMessage,
  stopBotGroup,
  updateBotGroup,
} from './botApi.ts';
import './bot-group-room.css';

export interface BotGroupRoomViewProps {
  readonly groupId: string;
  readonly bots: readonly BotSidebarBotSummary[];
  readonly language: StudioLang;
  readonly onGroupChanged?: () => void;
  readonly onGroupDeleted?: (groupId: string) => void;
}

function formatMinute(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function BotGroupRoomView({
  groupId,
  bots,
  language,
  onGroupChanged,
  onGroupDeleted,
}: BotGroupRoomViewProps): ReactElement {
  const [group, setGroup] = useState<BotGroup | null>(null);
  const [messages, setMessages] = useState<readonly BotGroupMessage[]>([]);
  const [activeTurnCount, setActiveTurnCount] = useState(0);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [editingMembers, setEditingMembers] = useState(false);
  const [memberDraft, setMemberDraft] = useState<string[]>([]);
  const endRef = useRef<HTMLDivElement | null>(null);

  const botsById = useMemo(() => new Map(bots.map(b => [b.botId, b])), [bots]);

  const loadRoom = useCallback(async () => {
    try {
      const res = await listBotGroupMessages(groupId, {limit: 200});
      setGroup(res.group);
      setMessages(res.messages);
      setActiveTurnCount(res.activeTurnCount);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [groupId]);

  useEffect(() => {
    void loadRoom();
  }, [loadRoom]);

  useEffect(() => {
    const interval = window.setInterval(
      () => {
        void loadRoom();
      },
      activeTurnCount > 0 ? 1500 : 5000,
    );
    return () => window.clearInterval(interval);
  }, [loadRoom, activeTurnCount]);

  useEffect(() => {
    endRef.current?.scrollIntoView({behavior: 'smooth', block: 'end'});
  }, [messages.length]);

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
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    const list: {id: string; name: string; bot?: BotSidebarBotSummary}[] = [
      {id: 'everyone', name: 'everyone'},
      ...memberBots.map(b => ({id: b.botId, name: b.name, bot: b})),
    ];
    return list.filter(item => item.name.toLowerCase().includes(q));
  }, [mentionQuery, memberBots]);

  const handleDraftChange = (next: string) => {
    setDraft(next);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(next);
    setMentionQuery(match ? match[1]! : null);
  };

  const insertMention = (name: string) => {
    setDraft(prev => prev.replace(/(^|\s)@[^\s@]*$/, `$1@${name} `));
    setMentionQuery(null);
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError('');
    try {
      await sendBotGroupMessage(groupId, {
        text,
        clientMessageId:
          typeof crypto !== 'undefined' && 'randomUUID' in crypto
            ? crypto.randomUUID()
            : `gmsg-${Date.now()}`,
      });
      setDraft('');
      setMentionQuery(null);
      await loadRoom();
      onGroupChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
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
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const renderTurn = (turn: BotGroupTurn): ReactElement | null => {
    if (turn.quiet) return null;
    const statusText =
      turn.status === 'queued'
        ? t(language, '排队中…', 'Queued…')
        : turn.status === 'running'
          ? t(language, '回复中…', 'Replying…')
          : turn.status === 'stopped'
            ? t(language, '已停止', 'Stopped')
            : turn.status === 'interrupted'
              ? t(language, '重启中断', 'Interrupted')
              : turn.status === 'failed'
                ? turn.error || t(language, '回复失败', 'Failed')
                : '';

    return (
      <div
        key={turn.operationId}
        className="bgr-turn"
        data-testid={`bot-group-turn-${turn.botId}`}
      >
        <BotAvatar
          avatar={turn.avatar}
          avatarColor={turn.avatarColor}
          avatarOutfit={turn.avatarOutfit}
          name={turn.botName}
          size={24}
          rounded="square"
        />
        <div className="bgr-turn-body">
          <div className="bgr-turn-head">
            <span className="bgr-turn-name">{turn.botName}</span>
            {turn.modelLabel ? (
              <span className="bgr-turn-model">{turn.modelLabel}</span>
            ) : null}
            {turn.completedAt ? (
              <span className="bgr-turn-status">
                {formatMinute(turn.completedAt)}
              </span>
            ) : null}
            {statusText ? (
              <span
                className={`bgr-turn-status${turn.status === 'failed' ? ' is-error' : ''}`}
              >
                {statusText}
              </span>
            ) : null}
          </div>
          {turn.reply ? (
            <div className="bgr-turn-prose">
              <MpMarkdown text={turn.reply} />
            </div>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="bgr-page" data-testid="bot-group-room-view">
      <header className="bgr-header">
        <div className="bgr-header-left">
          <h1 className="bgr-title">
            {group?.name || t(language, 'Bot 群聊', 'Bot Group')}
          </h1>
          <div className="bgr-member-strip">
            {memberBots.map(bot => (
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
            ))}
          </div>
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
        </div>
      </header>

      <div className="bgr-stream" data-testid="bot-group-messages">
        {error ? <div className="bgr-system-note">{error}</div> : null}
        {messages.length === 0 ? (
          <div className="bgr-empty">
            {t(
              language,
              '输入 @成员名 或 @everyone 发起同室讨论。各 Bot 在独立只读会话中读取上下文并可互相 @接力。',
              'Type @Name or @everyone to start a same-room discussion. Members reply in isolated read-only sessions and hand off via @Name.',
            )}
          </div>
        ) : null}

        {messages.map(msg => (
          <div key={msg.id} className="bgr-msg-block">
            {msg.author.kind === 'owner' ? (
              <div className="bgr-owner-row">{msg.text}</div>
            ) : msg.author.kind === 'system' ? (
              <div className="bgr-system-note">{msg.text}</div>
            ) : msg.mentioned ? (
              <div className="bgr-handoff-label">{msg.text}</div>
            ) : null}
            {msg.turns.map(renderTurn)}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <div className="bgr-composer-wrap">
        {mentionOptions.length > 0 ? (
          <div className="bgr-mention-menu" role="listbox">
            {mentionOptions.map(opt => (
              <button
                key={opt.id}
                type="button"
                className="bgr-mention-option"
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

        <div className="bgr-composer">
          <textarea
            className="bgr-textarea"
            data-testid="bot-group-composer"
            rows={1}
            value={draft}
            placeholder={t(
              language,
              '输入 @点名某位 Bot 或 @everyone，回车发送…',
              'Mention @Bot or @everyone, press Enter to send…',
            )}
            onChange={e => handleDraftChange(e.currentTarget.value)}
            onKeyDown={onComposerKeyDown}
          />
          <button
            type="button"
            className="bgr-btn is-primary"
            data-testid="bot-group-send-btn"
            disabled={!draft.trim() || sending}
            onClick={() => void handleSend()}
          >
            {t(language, '发送', 'Send')}
          </button>
        </div>
      </div>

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

export function NewBotGroupModal({
  open,
  bots,
  language,
  onClose,
  onCreated,
}: {
  readonly open: boolean;
  readonly bots: readonly BotSidebarBotSummary[];
  readonly language: StudioLang;
  readonly onClose: () => void;
  readonly onCreated: (group: BotGroup) => void;
}): ReactElement | null {
  const [name, setName] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [replyMode, setReplyMode] =
    useState<BotGroupReplyMode>('mentions_only');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState('');
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setName('');
      setSelectedIds(bots.slice(0, 3).map(b => b.botId));
      setReplyMode('mentions_only');
      setErr('');
    } else if (open && selectedIds.length === 0 && bots.length >= 2) {
      setSelectedIds(bots.slice(0, 3).map(b => b.botId));
    }
    wasOpenRef.current = open;
  }, [open, bots, selectedIds.length]);

  if (!open) return null;

  const submit = async () => {
    if (!name.trim() || selectedIds.length < 2 || submitting) return;
    setSubmitting(true);
    setErr('');
    try {
      const res = await createBotGroup({
        name: name.trim(),
        memberBotIds: selectedIds,
        replyMode,
      });
      onCreated(res.group);
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="bgr-modal-backdrop" onClick={onClose}>
      <div
        className="bgr-modal"
        data-testid="new-bot-group-modal"
        onClick={e => e.stopPropagation()}
      >
        <h2>{t(language, '新建多 Bot 群聊', 'New Bot Group')}</h2>
        <label className="bgr-field">
          <span>{t(language, '群聊名称', 'Group name')}</span>
          <input
            type="text"
            className="bgr-input"
            data-testid="new-bot-group-name"
            autoFocus
            value={name}
            placeholder={t(
              language,
              '例如：DiskSentry 需求评审室',
              'e.g. Architecture Review Room',
            )}
            onChange={e => setName(e.currentTarget.value)}
          />
        </label>
        <div className="bgr-field">
          <span>
            {t(
              language,
              '选择成员（至少 2 位）',
              'Select members (at least 2)',
            )}
          </span>
          <div className="bgr-member-picker">
            {bots.map(bot => {
              const checked = selectedIds.includes(bot.botId);
              return (
                <label key={bot.botId} className="bgr-member-check">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={e => {
                      setSelectedIds(prev =>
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
        </div>
        <label className="bgr-field">
          <span>{t(language, '触发模式', 'Reply mode')}</span>
          <select
            className="bgr-input"
            value={replyMode}
            onChange={e =>
              setReplyMode(
                e.currentTarget.value === 'all' ? 'all' : 'mentions_only',
              )
            }
          >
            <option value="mentions_only">
              {t(
                language,
                '仅 @ 点名时回复（推荐）',
                '@mentions only (recommended)',
              )}
            </option>
            <option value="all">
              {t(language, '无 @ 时全员回复', 'All members reply')}
            </option>
          </select>
        </label>
        {err ? <div className="bgr-turn-status is-error">{err}</div> : null}
        <div className="bgr-modal-foot">
          <button type="button" className="bgr-btn" onClick={onClose}>
            {t(language, '取消', 'Cancel')}
          </button>
          <button
            type="button"
            className="bgr-btn is-primary"
            data-testid="new-bot-group-submit"
            disabled={!name.trim() || selectedIds.length < 2 || submitting}
            onClick={() => void submit()}
          >
            {t(language, '创建群聊', 'Create')}
          </button>
        </div>
      </div>
    </div>
  );
}
