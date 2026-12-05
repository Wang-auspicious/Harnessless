import {useCallback, useEffect, useRef, useState} from 'react';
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
import {CdsIcon} from '../CdsIcon.tsx';
import {ClaudeTooltip} from '../ClaudeUiPrimitives.tsx';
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
  onOpenTwin,
  onHandOverThread,
  onRefreshState,
}: {
  readonly language: StudioLang;
  readonly bot: BotManifest;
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
  const [form, setForm] = useState<'item' | 'thread' | null>(null);
  const [saving, setSaving] = useState(false);
  const detailRequest = useRef(0);
  const [newItemTitle, setNewItemTitle] = useState('');
  const [newItemDoneMeans, setNewItemDoneMeans] = useState('');
  const [newItemPriority, setNewItemPriority] =
    useState<BotItemPriority>('medium');
  const [newItemAskQ, setNewItemAskQ] = useState('');
  const [newItemAskOptions, setNewItemAskOptions] = useState('');

  // Quick thread dispatch form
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
      const request = ++detailRequest.current;
      setSelectedItemUid(uid);
      setSelectedEvents([]);
      try {
        const res = await botApi.getItemDetail(bot.id, uid);
        if (request === detailRequest.current) setSelectedEvents(res.events);
      } catch (err) {
        if (request === detailRequest.current) setError(String(err));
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
    setForm(null);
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
    setForm(null);
    await loadActivity();
    onRefreshState();
  };

  const runAction = async (action: () => Promise<void>) => {
    setSaving(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const renderThreadCard = (th: BotBridgeThreadSummary) => (
    <details key={th.id} className="bot-bridge-thread-card">
      <summary>
        <div className="bot-bridge-thread-top">
          <strong>{th.title}</strong>
          <span className={`bot-status-pill is-${th.status}`}>{th.status}</span>
        </div>
        <div className="bot-bridge-thread-meta">
          <span>{th.repoLabel}</span>
          {th.branch && <span>· {th.branch}</span>}
          {th.itemNumber && (
            <span className="bot-muted-sub">#{th.itemNumber}</span>
          )}
        </div>
      </summary>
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
    </details>
  );

  return (
    <div className="bot-bridge-workspace">
      {!selectedItem && (
        <header className="bset-panel-tools">
          <strong>{t(language, '交付项', 'Items')}</strong>
          <div className="bset-panel-controls">
            {!form && Boolean(activity?.items.length) && (
              <label className="bset-panel-filter">
                <CdsIcon name="Filter" size="xs" />
                <select
                  aria-label={t(language, '筛选交付项', 'Filter items')}
                  value={filter}
                  onChange={event =>
                    setFilter(event.target.value as ItemFilter)
                  }
                >
                  <option value="all">{t(language, '全部', 'All')}</option>
                  {(
                    ['needs_you', 'working', 'waiting', 'planned'] as const
                  ).map(status => (
                    <option key={status} value={status}>
                      {t(
                        language,
                        STATUS_LABELS[status].zh,
                        STATUS_LABELS[status].en,
                      )}
                    </option>
                  ))}
                  <option value="closed">
                    {t(language, '已完结', 'Closed')}
                  </option>
                </select>
              </label>
            )}
            <ClaudeTooltip
              title={t(
                language,
                '新建交付项或派发线程',
                'Create an item or dispatch a thread',
              )}
              align="end"
            >
              <label className="bset-add-control">
                <CdsIcon name="Add" size="small" />
                <select
                  aria-label={t(language, '新建', 'Create')}
                  value=""
                  onChange={e =>
                    setForm(e.target.value === 'thread' ? 'thread' : 'item')
                  }
                >
                  <option value="" disabled>
                    {t(language, '新建', 'Create')}
                  </option>
                  <option value="item">
                    {t(language, '新建交付项', 'New item')}
                  </option>
                  <option value="thread">
                    {t(language, '派发线程', 'Dispatch thread')}
                  </option>
                </select>
              </label>
            </ClaudeTooltip>
          </div>
        </header>
      )}

      {form === 'item' && (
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
              onClick={() => setForm(null)}
            >
              {t(language, '取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="bot-btn-primary"
              disabled={saving || !newItemTitle.trim()}
              onClick={() => void runAction(handleCreateItem)}
            >
              {t(language, '创建交付项', 'Create Item')}
            </button>
          </div>
        </div>
      )}

      {form === 'thread' && (
        <div className="bot-inline-form-card">
          <h4>{t(language, '派发线程', 'Dispatch thread')}</h4>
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
              onClick={() => setForm(null)}
            >
              {t(language, '取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="bot-btn-primary"
              disabled={saving || !dispatchTitle.trim() || !dispatchGoal.trim()}
              onClick={() => void runAction(handleDispatchThread)}
            >
              {t(language, '立即派发', 'Dispatch Thread')}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="bot-inline-error" role="alert">
          {error}{' '}
          <button
            type="button"
            className="bset-ghost-btn"
            onClick={() => void loadActivity()}
          >
            {t(language, '重试', 'Retry')}
          </button>
        </p>
      )}

      {!form && !selectedItem && (
        <div className="bot-items-list">
          {loading && !activity && (
            <p className="bot-muted-sub">
              {t(language, '加载中…', 'Loading…')}
            </p>
          )}
          {filteredItems.map(item => {
            const stLabel = STATUS_LABELS[item.status];
            return (
              <div key={item.uid} className="bot-item-row">
                <button
                  type="button"
                  className="bset-thread-row"
                  onClick={() => {
                    setCommentDraft('');
                    void loadItemDetail(item.uid);
                  }}
                >
                  <CdsIcon
                    name={item.status === 'done' ? 'Check' : 'ListBullet'}
                    size="small"
                  />
                  <span className="bset-row-copy">
                    <strong>{item.title}</strong>
                    <small>
                      #{item.number} · {t(language, stLabel.zh, stLabel.en)}
                    </small>
                  </span>
                  <CdsIcon name="CaretRight" size="xs" />
                </button>
              </div>
            );
          })}
          {activity && !error && filteredItems.length === 0 && (
            <div className="bset-panel-empty" role="status">
              <CdsIcon name="ListBullet" size="md" />
              <span>
                {filter === 'all'
                  ? t(language, '暂无交付项', 'No items yet')
                  : t(
                      language,
                      '没有符合筛选条件的交付项',
                      'No matching items',
                    )}
              </span>
            </div>
          )}
        </div>
      )}
      {selectedItem && (
        <div className="bot-item-detail-drawer">
          <button
            className="bset-back-link"
            type="button"
            onClick={() => setSelectedItemUid(null)}
          >
            <CdsIcon name="ArrowLeft" size="xs" />
            {t(language, '交付项', 'Items')}
          </button>
          <div className="bot-item-detail-head">
            <div>
              <strong>
                #{selectedItem.number} {selectedItem.title}
              </strong>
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
                    {t(language, STATUS_LABELS[st].zh, STATUS_LABELS[st].en)}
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
            </div>
          </div>

          {selectedItem.status === 'needs_you' &&
            selectedItem.ask &&
            !selectedItem.ask.answered && (
              <div className="bot-needs-you-card">
                <div className="bot-needs-you-q">
                  {selectedItem.ask.question}
                </div>
                {selectedItem.ask.options &&
                  selectedItem.ask.options.length > 0 && (
                    <div className="bot-ask-options">
                      {selectedItem.ask.options.map(opt => {
                        const rec = selectedItem.ask?.recommended === opt;
                        return (
                          <button
                            key={opt}
                            type="button"
                            disabled={saving}
                            className={`bot-chip-btn ${rec ? 'is-recommended' : ''}`}
                            onClick={() =>
                              void runAction(() =>
                                handleAnswer(selectedItem, opt),
                              )
                            }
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
                    value={replyDraftByUid[selectedItem.uid] ?? ''}
                    onChange={e =>
                      setReplyDraftByUid(prev => ({
                        ...prev,
                        [selectedItem.uid]: e.target.value,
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
                    disabled={
                      saving ||
                      !(replyDraftByUid[selectedItem.uid] ?? '').trim()
                    }
                    onClick={() =>
                      void runAction(() =>
                        handleAnswer(
                          selectedItem,
                          replyDraftByUid[selectedItem.uid] ?? '',
                        ),
                      )
                    }
                  >
                    {t(language, '回复并继续', 'Reply')}
                  </button>
                </div>
              </div>
            )}

          {selectedItem.doneMeans && (
            <p className="bot-muted-sub">
              {t(language, '完成标准', 'Done when')} · {selectedItem.doneMeans}
            </p>
          )}
          {selectedItem.description && (
            <p className="bot-item-detail-desc">{selectedItem.description}</p>
          )}

          {selectedItem.links.length > 0 && (
            <div className="bot-item-links-list">
              {selectedItem.links.map(l => (
                <span key={l.id} className="bot-muted-sub">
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
      {!form && !selectedItem && (
        <>
          {Boolean(activity?.activeThreads.length) && (
            <section className="bot-bridge-section">
              <div className="bot-bridge-section-head">
                <strong>{t(language, '运行中的线程', 'Active threads')}</strong>
                <span className="bot-muted-sub">
                  {activity?.activeThreads.length ?? 0}
                </span>
              </div>
              {(activity?.activeThreads ?? []).map(renderThreadCard)}
            </section>
          )}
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
        </>
      )}
    </div>
  );
}
