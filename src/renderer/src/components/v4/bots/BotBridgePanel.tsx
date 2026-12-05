import {useCallback, useEffect, useState} from 'react';
import type {
  BotActivitySnapshot,
  BotBridgeThreadSummary,
  BotItem,
  BotItemEvent,
  BotItemPriority,
  BotItemStatus,
} from '../../../../../shared/bot-system.ts';
import type {BotManifest} from '../../../../../shared/bot-workspace.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import {botApi} from './botApi.ts';
import type {HandoverTargetSource} from './HandToBotModal.tsx';

type ItemFilter =
  'all' | 'needs_you' | 'working' | 'waiting' | 'planned' | 'closed';

const STATUS_LABELS: Record<
  BotItemStatus,
  {readonly zh: string; readonly en: string}
> = {
  needs_you: {zh: '待你决策', en: 'Needs you'},
  working: {zh: '推进中', en: 'Working'},
  waiting: {zh: '等待中', en: 'Waiting'},
  planned: {zh: '已规划', en: 'Planned'},
  done: {zh: '已完成', en: 'Done'},
  canceled: {zh: '已取消', en: 'Canceled'},
};

function addHoursIso(hours: number): string {
  return new Date(Date.now() + hours * 3600_000).toISOString();
}

export function BotBridgePanel({
  language,
  bot,
  onOpenChiefChat,
  onOpenTwin,
  onHandOverThread,
  onRefreshState,
}: {
  readonly language: StudioLang;
  readonly bot: BotManifest;
  readonly onOpenChiefChat: () => void;
  readonly onOpenTwin: (sessionId: string) => void;
  readonly onHandOverThread: (source: HandoverTargetSource) => void;
  readonly onRefreshState: () => void;
}) {
  const [activity, setActivity] = useState<BotActivitySnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<ItemFilter>('all');

  const [selectedItemUid, setSelectedItemUid] = useState<string | null>(null);
  const [selectedEvents, setSelectedEvents] = useState<readonly BotItemEvent[]>(
    [],
  );
  const [replyDraftByUid, setReplyDraftByUid] = useState<
    Record<string, string>
  >({});
  const [commentDraft, setCommentDraft] = useState('');

  // New deliverable form
  const [showNewItem, setShowNewItem] = useState(false);
  const [newItemTitle, setNewItemTitle] = useState('');
  const [newItemDoneMeans, setNewItemDoneMeans] = useState('');
  const [newItemPriority, setNewItemPriority] =
    useState<BotItemPriority>('medium');
  const [newItemAskQ, setNewItemAskQ] = useState('');
  const [newItemAskOptions, setNewItemAskOptions] = useState('');

  // Quick thread dispatch form
  const [showDispatch, setShowDispatch] = useState(false);
  const [dispatchTitle, setDispatchTitle] = useState('');
  const [dispatchGoal, setDispatchGoal] = useState('');
  const [dispatchItemUid, setDispatchItemUid] = useState('');

  const loadActivity = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const snap = await botApi.getActivity(bot.id);
      setActivity(snap);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [bot.id]);

  useEffect(() => {
    setSelectedItemUid(null);
    setSelectedEvents([]);
    void loadActivity();
  }, [loadActivity]);

  const loadItemDetail = useCallback(
    async (uid: string) => {
      setSelectedItemUid(uid);
      try {
        const res = await botApi.getItemDetail(bot.id, uid);
        setSelectedEvents(res.events);
      } catch {
        setSelectedEvents([]);
      }
    },
    [bot.id],
  );

  const filteredItems = (activity?.items ?? []).filter(item => {
    if (filter === 'all') return true;
    if (filter === 'closed')
      return item.status === 'done' || item.status === 'canceled';
    return item.status === filter;
  });

  const selectedItem: BotItem | null =
    activity?.items.find(i => i.uid === selectedItemUid) ?? null;

  const handleAnswer = async (item: BotItem, answerText: string) => {
    if (!answerText.trim()) return;
    await botApi.answerItem(bot.id, item.uid, answerText.trim(), 'working');
    setReplyDraftByUid(prev => ({...prev, [item.uid]: ''}));
    await loadActivity();
    if (selectedItemUid === item.uid) {
      await loadItemDetail(item.uid);
    }
    onRefreshState();
  };

  const handleCreateItem = async () => {
    if (!newItemTitle.trim()) return;
    const opts = newItemAskOptions
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    await botApi.createItem(bot.id, {
      title: newItemTitle.trim(),
      doneMeans: newItemDoneMeans.trim(),
      priority: newItemPriority,
      ask: newItemAskQ.trim()
        ? {
            question: newItemAskQ.trim(),
            options: opts.length ? opts : undefined,
            recommended: opts[0],
          }
        : null,
    });
    setNewItemTitle('');
    setNewItemDoneMeans('');
    setNewItemAskQ('');
    setNewItemAskOptions('');
    setShowNewItem(false);
    await loadActivity();
    onRefreshState();
  };

  const handleDispatchThread = async () => {
    if (!dispatchTitle.trim() || !dispatchGoal.trim()) return;
    await botApi.dispatchThread(bot.id, {
      title: dispatchTitle.trim(),
      goal: dispatchGoal.trim(),
      itemUid: dispatchItemUid || undefined,
      threadKind: 'bot_task',
    });
    setDispatchTitle('');
    setDispatchGoal('');
    setDispatchItemUid('');
    setShowDispatch(false);
    await loadActivity();
    onRefreshState();
  };

  const renderThreadCard = (th: BotBridgeThreadSummary) => (
    <div key={th.id} className="bot-bridge-thread-card">
      <div className="bot-bridge-thread-top">
        <strong>{th.title}</strong>
        <span className={`bot-status-pill is-${th.status}`}>{th.status}</span>
      </div>
      <div className="bot-bridge-thread-meta">
        <span>{th.repoLabel}</span>
        {th.branch && <span>· {th.branch}</span>}
        {th.soulRevision && (
          <span className="bot-mini-pill">
            SOUL {th.soulRevision.slice(0, 7)}
          </span>
        )}
        {th.itemNumber && (
          <span className="bot-mini-pill">#{th.itemNumber}</span>
        )}
      </div>
      {th.lastSummary && (
        <p className="bot-bridge-thread-summary">{th.lastSummary}</p>
      )}
      <div className="bot-bridge-thread-actions">
        {th.sessionId && (
          <button
            type="button"
            className="bot-chip-btn"
            onClick={() => onOpenTwin(th.sessionId)}
          >
            {t(language, '打开 Flow', 'Open Flow')}
          </button>
        )}
        <button
          type="button"
          className="bot-chip-btn"
          onClick={() =>
            onHandOverThread({
              source: th.source === 'swarm' ? 'swarm_thread' : 'chief_thread',
              externalId: th.id,
              title: th.title,
              repoId: th.repoId,
              sessionId: th.sessionId,
              branch: th.branch ?? undefined,
              worktreePath: th.worktreePath,
              currentBotId: bot.id,
            })
          }
        >
          {t(language, '移交给其他 Bot…', 'Hand to Bot…')}
        </button>
      </div>
    </div>
  );

  return (
    <div className="bot-bridge-workspace">
      <div className="bot-bridge-toolbar">
        <div className="bot-bridge-metrics">
          <span
            className={`bot-runtime-pill is-${activity?.runtimeStatus ?? 'idle'}`}
          >
            {activity?.statusReason ?? t(language, '就绪', 'Ready')}
          </span>
          <span
            className="bot-mini-pill"
            title={t(language, '角色权限边界', 'Role permission tier')}
          >
            {bot.id === 'chief-supervisor' || bot.kind === 'chief'
              ? t(language, '调度编排层', 'Orchestrator')
              : bot.kind === 'builder'
                ? t(language, '工作树读写', 'Worktree RW')
                : t(language, '只读审查/分析', 'Read-only')}
          </span>
          <span
            className="bot-mini-pill"
            title={t(
              language,
              '原生 CLI 严格绑定（禁止静默回退）',
              'Pinned native CLI (no silent fallback)',
            )}
          >
            {bot.primaryCli} · {bot.model || 'default'}
          </span>
          <span className="bot-mini-pill">
            {t(language, '待决策', 'Needs you')}: {activity?.needsYouCount ?? 0}
          </span>
          <span className="bot-mini-pill">
            {t(language, '名下线程', 'Threads')}:{' '}
            {activity?.activeThreads.length ?? 0}
          </span>
          <span className="bot-mini-pill">
            SOUL rev{' '}
            {(activity?.activeSoulRevision ?? bot.soulRevision ?? '').slice(
              0,
              8,
            ) || 'init'}
          </span>
        </div>

        <div className="bot-bridge-actions">
          <button
            type="button"
            className="bot-btn-secondary"
            onClick={() => setShowNewItem(v => !v)}
          >
            {t(language, '+ 新增交付项 / 问询', '+ New Item / Ask')}
          </button>
          <button
            type="button"
            className="bot-btn-secondary"
            onClick={() => setShowDispatch(v => !v)}
          >
            {t(language, '+ 派发并发线程', '+ Dispatch Thread')}
          </button>
          <button
            type="button"
            className="bot-btn-primary"
            onClick={onOpenChiefChat}
          >
            {t(language, '与总管/Bot 对话', 'Open Bot Chat')}
          </button>
        </div>
      </div>

      {showNewItem && (
        <div className="bot-inline-form-card">
          <h4>
            {t(
              language,
              '创建交付项或决策问询',
              'New Deliverable / Decision Ask',
            )}
          </h4>
          <div className="bot-form-two-col">
            <input
              type="text"
              value={newItemTitle}
              onChange={e => setNewItemTitle(e.target.value)}
              placeholder={t(
                language,
                '交付标题 (必填)',
                'Item title (required)',
              )}
            />
            <select
              value={newItemPriority}
              onChange={e =>
                setNewItemPriority(e.target.value as BotItemPriority)
              }
            >
              <option value="urgent">urgent</option>
              <option value="high">high</option>
              <option value="medium">medium</option>
              <option value="low">low</option>
            </select>
          </div>
          <input
            type="text"
            value={newItemDoneMeans}
            onChange={e => setNewItemDoneMeans(e.target.value)}
            placeholder={t(
              language,
              '完成验收标准 (Done means，例如：单测全绿 + 渲染对比通过)',
              'Done means (e.g. All specs green + UI visual check passed)',
            )}
          />
          <div className="bot-form-two-col">
            <input
              type="text"
              value={newItemAskQ}
              onChange={e => setNewItemAskQ(e.target.value)}
              placeholder={t(
                language,
                '可选：附带 Needs You 人类决策问询',
                'Optional: Needs You question for user',
              )}
            />
            <input
              type="text"
              value={newItemAskOptions}
              onChange={e => setNewItemAskOptions(e.target.value)}
              placeholder={t(
                language,
                '可选选项（英文逗号分隔，首项为推荐）',
                'Quick options CSV (first is recommended)',
              )}
            />
          </div>
          <div className="bot-modal-actions">
            <button
              type="button"
              className="bot-btn-secondary"
              onClick={() => setShowNewItem(false)}
            >
              {t(language, '取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="bot-btn-primary"
              disabled={!newItemTitle.trim()}
              onClick={() => void handleCreateItem()}
            >
              {t(language, '创建交付项', 'Create Item')}
            </button>
          </div>
        </div>
      )}

      {showDispatch && (
        <div className="bot-inline-form-card">
          <h4>
            {t(
              language,
              `从 ${bot.name} 派发新线程（自动绑定 SOUL rev）`,
              `Dispatch Thread from ${bot.name} (Pinned SOUL)`,
            )}
          </h4>
          <div className="bot-form-two-col">
            <input
              type="text"
              value={dispatchTitle}
              onChange={e => setDispatchTitle(e.target.value)}
              placeholder={t(language, '线程标题', 'Thread title')}
            />
            <select
              value={dispatchItemUid}
              onChange={e => setDispatchItemUid(e.target.value)}
            >
              <option value="">
                {t(language, '自动新建关联交付项', 'Auto-create linked item')}
              </option>
              {(activity?.items ?? []).map(i => (
                <option key={i.uid} value={i.uid}>
                  #{i.number} {i.title}
                </option>
              ))}
            </select>
          </div>
          <textarea
            rows={2}
            value={dispatchGoal}
            onChange={e => setDispatchGoal(e.target.value)}
            placeholder={t(
              language,
              '输入具体执行目标与边界，线程将携当前 SOUL.md 快照运行…',
              'Thread instruction and acceptance boundary…',
            )}
          />
          <div className="bot-modal-actions">
            <button
              type="button"
              className="bot-btn-secondary"
              onClick={() => setShowDispatch(false)}
            >
              {t(language, '取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="bot-btn-primary"
              disabled={!dispatchTitle.trim() || !dispatchGoal.trim()}
              onClick={() => void handleDispatchThread()}
            >
              {t(language, '立即派发', 'Dispatch Thread')}
            </button>
          </div>
        </div>
      )}

      {error && <p className="bot-inline-error">{error}</p>}

      <div className="bot-bridge-grid">
        {/* Left/Main: Items & Needs You */}
        <div className="bot-bridge-col">
          <div className="bot-category-chips">
            {(
              [
                ['all', t(language, '全部交付', 'All')],
                ['needs_you', t(language, '待决策', 'Needs you')],
                ['working', t(language, '推进中', 'Working')],
                ['waiting', t(language, '等待中', 'Waiting')],
                ['planned', t(language, '已规划', 'Planned')],
                ['closed', t(language, '已完结', 'Closed')],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`bot-chip-btn ${filter === k ? 'is-active' : ''}`}
                onClick={() => setFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="bot-items-list">
            {loading && !activity && (
              <p className="bot-muted-sub">
                {t(language, '加载中…', 'Loading…')}
              </p>
            )}
            {filteredItems.map(item => {
              const stLabel = STATUS_LABELS[item.status];
              const isSelected = selectedItemUid === item.uid;
              return (
                <div
                  key={item.uid}
                  className={`bot-item-card ${isSelected ? 'is-selected' : ''} ${item.status === 'needs_you' ? 'is-needs-you' : ''}`}
                >
                  <button
                    type="button"
                    className="bot-item-header-btn"
                    onClick={() => void loadItemDetail(item.uid)}
                  >
                    <div className="bot-item-title-row">
                      <span className="bot-item-num">#{item.number}</span>
                      <strong>{item.title}</strong>
                      <span className={`bot-status-pill is-${item.status}`}>
                        {t(language, stLabel.zh, stLabel.en)}
                      </span>
                    </div>
                    {item.doneMeans && (
                      <div className="bot-item-done-means">
                        {t(language, '完成标准：', 'Done means: ')}
                        {item.doneMeans}
                      </div>
                    )}
                    <div className="bot-item-meta-line">
                      <span>{item.priority}</span>
                      <span>
                        · {item.links.length} {t(language, '关联引用', 'links')}
                      </span>
                      {item.snoozeUntil && (
                        <span>
                          · {t(language, '延后至', 'Snoozed until')}{' '}
                          {new Date(item.snoozeUntil).toLocaleDateString()}
                        </span>
                      )}
                    </div>
                  </button>

                  {item.status === 'needs_you' &&
                    item.ask &&
                    !item.ask.answered && (
                      <div className="bot-needs-you-card">
                        <div className="bot-needs-you-q">
                          {item.ask.question}
                        </div>
                        {item.ask.options && item.ask.options.length > 0 && (
                          <div className="bot-ask-options">
                            {item.ask.options.map(opt => {
                              const rec = item.ask?.recommended === opt;
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  className={`bot-chip-btn ${rec ? 'is-recommended' : ''}`}
                                  onClick={() => void handleAnswer(item, opt)}
                                >
                                  {opt}
                                  {rec
                                    ? t(language, ' (推荐)', ' (Recommended)')
                                    : ''}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        <div className="bot-ask-reply-row">
                          <input
                            type="text"
                            value={replyDraftByUid[item.uid] ?? ''}
                            onChange={e =>
                              setReplyDraftByUid(prev => ({
                                ...prev,
                                [item.uid]: e.target.value,
                              }))
                            }
                            placeholder={t(
                              language,
                              '或输入自定义回复后继续执行…',
                              'Or type custom decision reply…',
                            )}
                          />
                          <button
                            type="button"
                            className="bot-btn-primary"
                            disabled={!(replyDraftByUid[item.uid] ?? '').trim()}
                            onClick={() =>
                              void handleAnswer(
                                item,
                                replyDraftByUid[item.uid] ?? '',
                              )
                            }
                          >
                            {t(language, '回复并继续', 'Reply')}
                          </button>
                        </div>
                      </div>
                    )}
                </div>
              );
            })}
            {filteredItems.length === 0 && (
              <div className="bot-empty-box">
                {t(
                  language,
                  '当前筛选下暂无交付项，可点击上方“新增交付项”或“交接工作区”开始。',
                  'No items match this filter yet. Add a deliverable item or hand over a thread.',
                )}
              </div>
            )}
          </div>

          {/* Item Detail Drawer inline */}
          {selectedItem && (
            <div className="bot-item-detail-drawer">
              <div className="bot-item-detail-head">
                <div>
                  <strong>
                    #{selectedItem.number} {selectedItem.title}
                  </strong>
                  <span className="bot-muted-sub">
                    SOUL rev {(selectedItem.soulRevision || '').slice(0, 8)}
                  </span>
                </div>
                <div className="bot-item-detail-controls">
                  <select
                    value={selectedItem.status}
                    onChange={async e => {
                      await botApi.setItemStatus(
                        bot.id,
                        selectedItem.uid,
                        e.target.value as BotItemStatus,
                      );
                      await loadActivity();
                      await loadItemDetail(selectedItem.uid);
                      onRefreshState();
                    }}
                  >
                    {(Object.keys(STATUS_LABELS) as BotItemStatus[]).map(st => (
                      <option key={st} value={st}>
                        {t(
                          language,
                          STATUS_LABELS[st].zh,
                          STATUS_LABELS[st].en,
                        )}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="bot-chip-btn"
                    onClick={async () => {
                      await botApi.snoozeItem(
                        bot.id,
                        selectedItem.uid,
                        selectedItem.snoozeUntil ? null : addHoursIso(24),
                      );
                      await loadActivity();
                      await loadItemDetail(selectedItem.uid);
                    }}
                  >
                    {selectedItem.snoozeUntil
                      ? t(language, '取消延后', 'Unsnooze')
                      : t(language, '延后 1 天', 'Snooze 24h')}
                  </button>
                  <button
                    type="button"
                    className="bot-icon-btn"
                    onClick={() => setSelectedItemUid(null)}
                  >
                    ✕
                  </button>
                </div>
              </div>

              {selectedItem.description && (
                <p className="bot-item-detail-desc">
                  {selectedItem.description}
                </p>
              )}

              {selectedItem.links.length > 0 && (
                <div className="bot-item-links-list">
                  {selectedItem.links.map(l => (
                    <span key={l.id} className="bot-mini-pill">
                      [{l.kind}] {l.title}
                    </span>
                  ))}
                </div>
              )}

              <div className="bot-item-timeline">
                {selectedEvents.map(ev => (
                  <div key={ev.id} className="bot-timeline-row">
                    <span className="bot-timeline-badge">{ev.kind}</span>
                    <strong>{ev.actorName}</strong>
                    <span>{ev.body}</span>
                    <time>{new Date(ev.createdAt).toLocaleTimeString()}</time>
                  </div>
                ))}
              </div>

              <div className="bot-ask-reply-row">
                <input
                  type="text"
                  value={commentDraft}
                  onChange={e => setCommentDraft(e.target.value)}
                  placeholder={t(
                    language,
                    '补充备注或指引…',
                    'Add comment or steer note…',
                  )}
                />
                <button
                  type="button"
                  className="bot-btn-secondary"
                  disabled={!commentDraft.trim()}
                  onClick={async () => {
                    await botApi.commentItem(
                      bot.id,
                      selectedItem.uid,
                      commentDraft.trim(),
                    );
                    setCommentDraft('');
                    await loadItemDetail(selectedItem.uid);
                  }}
                >
                  {t(language, '留言', 'Comment')}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Live Threads, Up Next Suggestions & Bot Chats */}
        <div className="bot-bridge-col">
          <section className="bot-bridge-section">
            <div className="bot-bridge-section-head">
              <strong>
                {t(language, 'Bot 托管运行中线程', 'Managed Active Threads')}
              </strong>
              <span className="bot-mini-pill">
                {activity?.activeThreads.length ?? 0}
              </span>
            </div>
            {(activity?.activeThreads ?? []).map(renderThreadCard)}
            {(activity?.activeThreads.length ?? 0) === 0 && (
              <p className="bot-muted-sub">
                {t(
                  language,
                  '暂未挂载运行中线程，可通过“派发并发线程”或“交接工作区”接入。',
                  'No active threads under this bot yet.',
                )}
              </p>
            )}
          </section>

          {(activity?.suggestions.length ?? 0) > 0 && (
            <section className="bot-bridge-section">
              <div className="bot-bridge-section-head">
                <strong>
                  {t(language, '建议下一步 (Up Next)', 'Suggested Up Next')}
                </strong>
              </div>
              {activity?.suggestions.map(sug => (
                <div key={sug.id} className="bot-suggestion-card">
                  <strong>{sug.title}</strong>
                  <p>{sug.rationale}</p>
                  <div className="bot-bridge-thread-actions">
                    <button
                      type="button"
                      className="bot-btn-primary"
                      onClick={async () => {
                        await botApi.dispatchThread(bot.id, {
                          title: sug.title,
                          goal: sug.suggestedGoal,
                          itemUid: sug.itemUid ?? undefined,
                        });
                        await botApi.dismissSuggestion(bot.id, sug.id);
                        await loadActivity();
                        onRefreshState();
                      }}
                    >
                      {t(language, '采纳并派工', 'Dispatch')}
                    </button>
                    <button
                      type="button"
                      className="bot-chip-btn"
                      onClick={async () => {
                        await botApi.dismissSuggestion(bot.id, sug.id);
                        await loadActivity();
                      }}
                    >
                      {t(language, '忽略', 'Dismiss')}
                    </button>
                  </div>
                </div>
              ))}
            </section>
          )}

          <section className="bot-bridge-section">
            <div className="bot-bridge-section-head">
              <strong>
                {t(language, '会话与线程入口', 'Bot Chats & Workers')}
              </strong>
            </div>
            <div className="bot-chats-list">
              {(activity?.chats ?? []).map(chat => (
                <button
                  key={chat.id}
                  type="button"
                  className="bot-chat-link-row"
                  onClick={onOpenChiefChat}
                >
                  <div>
                    <strong>{chat.title}</strong>
                    <span className="bot-mini-pill">{chat.kind}</span>
                  </div>
                  <p>{chat.preview}</p>
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
