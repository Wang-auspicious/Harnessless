import {useEffect, useMemo, useState, type ReactElement} from 'react';
import type {
  MessageThreadDetail,
  MessageThreadRecord,
} from '../../../../src/shared/workspace-suite-types.ts';
import {
  convertThreadToMeeting,
  convertThreadToTask,
  createMessageThread,
  draftMessageReply,
  fetchMessageThreadDetail,
  fetchMessageThreads,
  replyToMessageThread,
} from '../../api/workspace-suite-client.ts';
import {
  AgentBrandIcon,
  normalizeVendorBrand,
  vendorDisplayName,
} from './AgentAvatar.tsx';
import {CdsIcon, StarburstMark} from './CdsIcon.tsx';
import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface EngineeringMessagesViewProps {
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onOpenPage: (page: 'tasks' | 'meetings') => void;
  readonly onBackToChat: () => void;
}

function formatClock(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
}

function dayBucket(iso?: string): 'today' | 'yesterday' | 'week' {
  if (!iso) return 'today';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'today';
  const now = new Date();
  const diffDays = Math.floor(
    (new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() -
      new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) /
      86_400_000,
  );
  if (diffDays <= 0) return 'today';
  if (diffDays === 1) return 'yesterday';
  return 'week';
}

export function EngineeringMessagesView({
  language,
  theme,
  onOpenPage,
  onBackToChat,
}: EngineeringMessagesViewProps): ReactElement {
  const [threads, setThreads] = useState<MessageThreadRecord[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MessageThreadDetail | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [filterTab, setFilterTab] = useState<'all' | 'unread'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortAsc, setSortAsc] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newMsg, setNewMsg] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const loadThreads = async (focusId?: string): Promise<void> => {
    const res = await fetchMessageThreads();
    setThreads(res.threads);
    const next = focusId ?? activeId ?? res.threads[0]?.id ?? null;
    if (next) {
      setActiveId(next);
      setDetail(await fetchMessageThreadDetail(next));
    }
  };

  useEffect(() => {
    void loadThreads();
  }, []);

  const handleSelect = async (id: string): Promise<void> => {
    setActiveId(id);
    setNotice(null);
    setDetail(await fetchMessageThreadDetail(id));
  };

  const handleSendReply = async (): Promise<void> => {
    if (!detail || !replyDraft.trim()) return;
    const text = replyDraft.trim();
    setReplyDraft('');
    const res = await replyToMessageThread(detail.thread.id, {
      content: text,
      authorName: language === 'zh-CN' ? '你' : 'You',
      authorKind: 'human',
      vendorBrand: 'human',
    });
    setDetail(res.detail);
    setThreads(prev =>
      prev.map(th => (th.id === res.detail.thread.id ? res.detail.thread : th)),
    );
  };

  const handleAiDraft = async (): Promise<void> => {
    if (!detail) return;
    const res = await draftMessageReply(detail.thread.id);
    setReplyDraft(res.draft);
  };

  const handleToTask = async (): Promise<void> => {
    if (!detail) return;
    const res = await convertThreadToTask(detail.thread.id);
    setNotice(
      t(
        language,
        `已创建工程任务：${res.task.title}`,
        `Created task: ${res.task.title}`,
      ),
    );
  };

  const handleToMeeting = async (): Promise<void> => {
    if (!detail) return;
    const res = await convertThreadToMeeting(detail.thread.id);
    setNotice(
      t(
        language,
        `已拉起多 Agent 同步会议：${res.meeting.title}`,
        `Started sync meeting: ${res.meeting.title}`,
      ),
    );
  };

  const handleCreateThread = async (): Promise<void> => {
    if (!newTitle.trim()) return;
    const res = await createMessageThread({
      title: newTitle.trim(),
      content: newMsg.trim() || undefined,
      channelTag: 'engineering',
      workflowLabel: 'Harnessless',
      specLabel: 'Spec IR',
    });
    setNewTitle('');
    setNewMsg('');
    setShowNew(false);
    await loadThreads(res.thread.id);
  };

  const unreadCount = useMemo(
    () => threads.filter(th => th.unreadCount > 0).length,
    [threads],
  );

  const visibleThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = threads.filter(th => {
      if (filterTab === 'unread' && th.unreadCount <= 0) return false;
      if (!q) return true;
      return `${th.title} ${th.lastPreview} ${th.workflowLabel} ${th.participants.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
    return sortAsc ? [...list].reverse() : list;
  }, [threads, filterTab, searchQuery, sortAsc]);

  const groupedThreads = useMemo(() => {
    const groups: Record<
      'today' | 'yesterday' | 'week',
      MessageThreadRecord[]
    > = {today: [], yesterday: [], week: []};
    for (const th of visibleThreads) {
      groups[dayBucket(th.updatedAt)].push(th);
    }
    return [
      {
        key: 'today',
        label: t(language, '今天', 'TODAY'),
        items: groups.today,
      },
      {
        key: 'yesterday',
        label: t(language, '昨天', 'YESTERDAY'),
        items: groups.yesterday,
      },
      {
        key: 'week',
        label: t(language, '近期', 'THIS WEEK'),
        items: groups.week,
      },
    ].filter(g => g.items.length > 0);
  }, [visibleThreads, language]);

  const primaryLeadBrand = detail
    ? normalizeVendorBrand(detail.thread.participants[0] ?? 'codex')
    : 'codex';

  return (
    <section
      className="suite-page ws-messages-page"
      data-testid="engineering-messages-view"
    >
      <header className="suite-header">
        <div className="ws-page-title-group">
          <button
            type="button"
            className="ws-back-icon-btn"
            title={t(language, '返回主对话', 'Back to Master Agent')}
            onClick={onBackToChat}
          >
            <CdsIcon name="Chat" size="small" />
          </button>
          <h1>{t(language, '多 Agent 对话', 'Messages')}</h1>
        </div>

        <div className="suite-quick-actions">
          <QuickChatToolbarSlot />
        </div>
      </header>

      {showNew ? (
        <div className="ws-inline-create-bar">
          <input
            type="text"
            className="suite-input"
            placeholder={t(
              language,
              '多 Agent 协作议题…',
              'Conversation topic…',
            )}
            value={newTitle}
            onChange={e => setNewTitle(e.target.value)}
            style={{flex: '1 1 220px'}}
          />
          <input
            type="text"
            className="suite-input"
            placeholder={t(language, '首条消息内容…', 'Opening message…')}
            value={newMsg}
            onChange={e => setNewMsg(e.target.value)}
            style={{flex: '2 1 280px'}}
          />
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            disabled={!newTitle.trim()}
            onClick={() => void handleCreateThread()}
          >
            {t(language, '创建对话', 'Create')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => setShowNew(false)}
          >
            {t(language, '取消', 'Cancel')}
          </button>
        </div>
      ) : null}

      <div className="ws-msg-split">
        <aside className="ws-msg-sidebar">
          <div className="ws-msg-sidebar-top">
            <div className="ws-msg-filter-tabs">
              <button
                type="button"
                className={`suite-tab-btn ${filterTab === 'all' ? 'is-active' : ''}`}
                onClick={() => setFilterTab('all')}
              >
                {t(language, '全部', 'All')}
                <span className="ws-tab-count">{threads.length}</span>
              </button>
              <button
                type="button"
                className={`suite-tab-btn ${filterTab === 'unread' ? 'is-active' : ''}`}
                onClick={() => setFilterTab('unread')}
              >
                {t(language, '未读', 'Unread')}
                <span className="ws-tab-count">{unreadCount}</span>
              </button>
            </div>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => setShowNew(v => !v)}
            >
              <CdsIcon name="Edit" size="xs" />
              <span>{t(language, '新对话', 'New Message')}</span>
            </button>
          </div>

          <div className="ws-msg-search-row">
            <label className="wb-search ws-msg-search-box">
              <CdsIcon name="Search" size="xs" />
              <input
                type="search"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder={t(
                  language,
                  '搜索 Agent、工程或消息…',
                  'Search agents, projects, messages…',
                )}
              />
            </label>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => setSortAsc(v => !v)}
            >
              <span>⇅ {t(language, '排序', 'Sort')}</span>
            </button>
          </div>

          <div className="ws-msg-list">
            {groupedThreads.length === 0 ? (
              <div className="ws-msg-empty">
                {t(
                  language,
                  '暂无多 Agent 对话线程，点击右上角「新对话」发起讨论。',
                  'No agent conversation threads yet. Start one with New Message.',
                )}
              </div>
            ) : (
              groupedThreads.map(group => (
                <div key={group.key} className="ws-msg-group">
                  <div className="ws-msg-group-label">{group.label}</div>
                  {group.items.map(th => {
                    const active = th.id === activeId;
                    const lead = normalizeVendorBrand(
                      th.participants[0] ?? 'codex',
                    );
                    const speakerLabel = vendorDisplayName(lead);
                    return (
                      <button
                        key={th.id}
                        type="button"
                        onClick={() => void handleSelect(th.id)}
                        className={`ws-msg-row ${active ? 'is-active' : ''}`}
                      >
                        <span className="ws-agent-circle-avatar">
                          <AgentBrandIcon
                            kernelId={lead}
                            theme={theme}
                            size={18}
                          />
                        </span>
                        <span className="ws-msg-row-body">
                          <span className="ws-msg-row-top">
                            <strong>{speakerLabel}</strong>
                            <span className="ws-msg-row-project">
                              {th.workflowLabel}
                            </span>
                            <time>{formatClock(th.updatedAt)}</time>
                          </span>
                          <span className="ws-msg-row-subject">{th.title}</span>
                          <span className="ws-msg-row-preview">
                            <span>{th.lastPreview}</span>
                            {th.unreadCount > 0 ? (
                              <span
                                className="ws-unread-dot"
                                aria-label="Unread"
                              />
                            ) : null}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </aside>

        <div className="ws-msg-main">
          {detail ? (
            <>
              <div className="ws-msg-thread-header">
                <div className="ws-msg-thread-identity">
                  <span className="ws-agent-circle-avatar is-sm">
                    <AgentBrandIcon
                      kernelId={primaryLeadBrand}
                      theme={theme}
                      size={16}
                    />
                  </span>
                  <strong>{vendorDisplayName(primaryLeadBrand)}</strong>
                  <span className="ws-msg-thread-subtitle">
                    {detail.thread.title}
                  </span>
                </div>
                <div className="ws-msg-thread-pills">
                  <span className="ws-entity-pill">
                    <span className="ws-entity-swatch" aria-hidden="true" />
                    <span>{detail.thread.workflowLabel}</span>
                  </span>
                  <span className="ws-entity-pill">
                    <CdsIcon name="Document" size="xs" />
                    <span>{detail.thread.specLabel}</span>
                  </span>
                </div>
              </div>

              {notice ? (
                <div className="ws-msg-notice">
                  <span>✓ {notice}</span>
                  <div style={{display: 'flex', gap: 6}}>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      onClick={() => onOpenPage('tasks')}
                    >
                      {t(language, '工程任务', 'Tasks')}
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      onClick={() => onOpenPage('meetings')}
                    >
                      {t(language, '多 Agent 会议', 'Meetings')}
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="ws-msg-feed">
                <div className="ws-msg-action-cards">
                  <button
                    type="button"
                    className="ws-msg-action-card is-rose"
                    onClick={() => void handleToTask()}
                  >
                    <span className="ws-msg-action-icon">
                      <CdsIcon name="Check" size="small" />
                    </span>
                    <span className="ws-msg-action-copy">
                      <strong>
                        {t(language, '转为工程任务', 'Track a task')}
                      </strong>
                      <span>
                        {t(
                          language,
                          '将当前多 Agent 讨论直接生成可追踪的工程任务',
                          'Turn this agent conversation into a tracked engineering task',
                        )}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="ws-msg-action-card is-blue"
                    onClick={() => void handleAiDraft()}
                  >
                    <span className="ws-msg-action-icon">
                      <CdsIcon name="Document" size="small" />
                    </span>
                    <span className="ws-msg-action-copy">
                      <strong>
                        {t(language, '生成协同回复草稿', 'Draft response')}
                      </strong>
                      <span>
                        {t(
                          language,
                          '结合当前规格与讨论上下文，由总管自动拟定回复',
                          'Compose a grounded reply from linked specs and thread context',
                        )}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="ws-msg-action-card is-green"
                    onClick={() => void handleToMeeting()}
                  >
                    <span className="ws-msg-action-icon">
                      <CdsIcon name="Users" size="small" />
                    </span>
                    <span className="ws-msg-action-copy">
                      <strong>
                        {t(language, '拉起多 Agent 同步会', 'Schedule a sync')}
                      </strong>
                      <span>
                        {t(
                          language,
                          '召集相关架构、实现与验证 Agent 对齐关键分歧',
                          'Bring architect, builder, and verifier agents into a meeting',
                        )}
                      </span>
                    </span>
                  </button>
                </div>

                <div className="ws-msg-day-divider">
                  <span>{t(language, '今天', 'Today')}</span>
                </div>

                <div className="ws-msg-timeline">
                  {detail.messages.map(m => {
                    const brand = normalizeVendorBrand(m.vendorBrand);
                    return (
                      <article key={m.id} className="ws-msg-turn">
                        <span className="ws-agent-circle-avatar">
                          {brand === 'human' ? (
                            <span className="delivery-human-orb" />
                          ) : (
                            <AgentBrandIcon
                              kernelId={brand}
                              theme={theme}
                              size={18}
                            />
                          )}
                        </span>
                        <div className="ws-msg-turn-body">
                          <header className="ws-msg-turn-head">
                            <strong>{m.authorName}</strong>
                            {m.modelLabel ? (
                              <span className="ws-msg-turn-model">
                                {m.modelLabel}
                              </span>
                            ) : null}
                            <time>{formatClock(m.createdAt)}</time>
                          </header>
                          <div className="ws-msg-turn-text">{m.content}</div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </div>

              <div className="ws-msg-composer-wrap">
                <div className="ws-msg-composer-box">
                  <textarea
                    rows={2}
                    value={replyDraft}
                    onChange={e => setReplyDraft(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendReply();
                      }
                    }}
                    placeholder={t(
                      language,
                      `向 ${vendorDisplayName(primaryLeadBrand)} 与协同 Agent 发消息…`,
                      `Write to ${vendorDisplayName(primaryLeadBrand)}…`,
                    )}
                  />
                  <div className="ws-msg-composer-bar">
                    <div className="ws-msg-composer-tools">
                      <button
                        type="button"
                        className="ws-msg-tool-btn"
                        onClick={() => void handleAiDraft()}
                      >
                        <StarburstMark size={13} prismatic />
                        <span>{t(language, '智能起草', 'Draft')}</span>
                      </button>
                    </div>
                    <button
                      type="button"
                      className="ws-msg-send-btn"
                      disabled={!replyDraft.trim()}
                      onClick={() => void handleSendReply()}
                      aria-label={t(language, '发送', 'Send')}
                    >
                      <CdsIcon name="ArrowUp" size="xs" />
                    </button>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="ws-msg-empty-detail">
              <StarburstMark size={28} prismatic />
              <p>
                {t(
                  language,
                  '选择左侧多 Agent 协作对话，或发起新的跨角色讨论。',
                  'Select an agent conversation on the left or start a new thread.',
                )}
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
