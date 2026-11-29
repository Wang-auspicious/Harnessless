import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import type {
  InboxCategory,
  InboxItemRecord,
} from '../../../../src/shared/workspace-suite-types.ts';
import type {SuperAgentAttentionItem} from '../../../../src/shared/twin-checkpoint-types.ts';
import {
  escalateInboxToMeeting,
  escalateInboxToTask,
  fetchInbox,
  fetchMeetingDetail,
  fetchNotes,
  fetchTasks,
  fetchWhiteboards,
  fetchWorkflows,
  markAllInboxRead,
  updateInboxItem,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './engineering-inbox.css';

type InboxPage = 'tasks' | 'meetings' | 'notes' | 'whiteboards' | 'workflows';
type InboxTab = 'all' | 'unread' | InboxCategory;
type LinkedRecord = {id: string; title: string; page: InboxPage};
const PAGE_LINKS: Record<InboxPage, readonly [string, string]> = {
  tasks: ['打开任务', 'Open task'],
  meetings: ['打开会议', 'Open meeting'],
  notes: ['打开笔记', 'Open note'],
  whiteboards: ['打开白板', 'Open whiteboard'],
  workflows: ['前往工作流列表', 'Open workflow list'],
};
type LinkState =
  {kind: 'loading'} | {kind: 'missing'} | {kind: 'ready'; record: LinkedRecord};

export interface EngineeringInboxViewProps {
  readonly inboxItemId?: string;
  readonly onQuickChatRecordChange?: (
    record: {readonly id: string; readonly title: string} | null,
  ) => void;
  readonly superagentItems: readonly SuperAgentAttentionItem[];
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly busy: boolean;
  readonly onResolveSuperagent: (
    item: SuperAgentAttentionItem,
    optionId: string,
  ) => Promise<void>;
  readonly onFocusInChat: (sessionId: string) => void;
  readonly onOpenFormalDecision?: (item: SuperAgentAttentionItem) => void;
  readonly onOpenRecord: (
    page: InboxPage,
    id: string,
    inboxItemId: string,
  ) => void;
  readonly onBackToChat: () => void;
}

const CATEGORIES: readonly {
  id: InboxTab;
  zh: string;
  en: string;
  icon: string;
}[] = [
  {id: 'all', zh: '全部', en: 'All', icon: 'Inbox'},
  {id: 'unread', zh: '未读', en: 'Unread', icon: 'Inbox'},
  {id: 'approvals', zh: '审批', en: 'Approvals', icon: 'CheckCircle'},
  {id: 'reviews', zh: '审校', en: 'Reviews', icon: 'GitPullRequest'},
  {id: 'ci_tests', zh: 'CI 与测试', en: 'CI & Tests', icon: 'Terminal'},
  {id: 'meetings', zh: '会议', en: 'Meetings', icon: 'VideoCamera'},
  {id: 'escalations', zh: '升级', en: 'Escalations', icon: 'Warning'},
];

function entityPage(kind: string | null): InboxPage | null {
  switch (kind) {
    case 'task':
      return 'tasks';
    case 'meeting':
      return 'meetings';
    case 'note':
    case 'document':
      return 'notes';
    case 'whiteboard':
      return 'whiteboards';
    case 'workflow':
      return 'workflows';
    default:
      return null;
  }
}

async function loadLinkedRecord(
  page: InboxPage,
  id: string,
): Promise<LinkedRecord | null> {
  switch (page) {
    case 'tasks': {
      const item = (await fetchTasks()).tasks.find(task => task.id === id);
      return item ? {id, title: item.title, page} : null;
    }
    case 'meetings':
      return {id, title: (await fetchMeetingDetail(id)).meeting.title, page};
    case 'notes': {
      const item = (await fetchNotes()).notes.find(note => note.id === id);
      return item ? {id, title: item.title, page} : null;
    }
    case 'whiteboards': {
      const item = (await fetchWhiteboards()).whiteboards.find(
        board => board.id === id,
      );
      return item ? {id, title: item.title, page} : null;
    }
    case 'workflows': {
      const item = (await fetchWorkflows()).workflows.find(
        workflow => workflow.id === id,
      );
      return item ? {id, title: item.name, page} : null;
    }
  }
}

export function EngineeringInboxView({
  superagentItems,
  language,
  theme,
  busy,
  onResolveSuperagent,
  onFocusInChat,
  onOpenFormalDecision,
  onOpenRecord,
  onBackToChat,
  inboxItemId,
  onQuickChatRecordChange,
}: EngineeringInboxViewProps): ReactElement {
  const [items, setItems] = useState<InboxItemRecord[]>([]);
  const [activeTab, setActiveTab] = useState<InboxTab>('all');
  const [activeId, setActiveId] = useState<string | null>(null);
  const linkedRow = useRef<HTMLLIElement>(null);
  const [links, setLinks] = useState<Record<string, LinkState | undefined>>({});
  const [notice, setNotice] = useState<
    (LinkedRecord & {inboxItemId: string}) | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<'load' | 'action' | null>(null);

  useEffect(() => {
    if (inboxItemId) {
      setActiveTab('all');
      setActiveId(inboxItemId);
    }
  }, [inboxItemId]);
  useLayoutEffect(() => {
    if (inboxItemId && activeId === inboxItemId && !loading) {
      linkedRow.current?.scrollIntoView({block: 'nearest'});
    }
  }, [activeId, inboxItemId, loading]);

  useEffect(() => {
    let stale = false;
    void fetchInbox()
      .then(
        result => {
          if (!stale) {
            setItems(result.items);
            setError(null);
          }
        },
        () => {
          if (!stale) setError('load');
        },
      )
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [reload]);

  function updateItem(updated: InboxItemRecord): void {
    setItems(previous =>
      previous.map(item => (item.id === updated.id ? updated : item)),
    );
  }

  async function runAction(action: () => Promise<void>): Promise<void> {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await action();
    } catch {
      setError('action');
    } finally {
      setPending(false);
    }
  }

  function open(item: InboxItemRecord, source = false): void {
    setActiveId(!source && activeId === item.id ? null : item.id);
    if (!item.read && !pending) {
      void runAction(async () =>
        updateItem((await updateInboxItem(item.id, {read: true})).item),
      );
    }
  }

  const selectedItem = items.find(item => item.id === activeId);
  const linkedPage = entityPage(selectedItem?.entityType ?? null);
  const linkedId = selectedItem?.entityId;
  useEffect(() => {
    if (!activeId || !linkedPage || !linkedId) return;
    let stale = false;
    setLinks(previous => ({...previous, [activeId]: {kind: 'loading'}}));
    void loadLinkedRecord(linkedPage, linkedId).then(
      record => {
        if (stale) return;
        setLinks(previous => ({
          ...previous,
          [activeId]: record ? {kind: 'ready', record} : {kind: 'missing'},
        }));
      },
      () => {
        if (!stale)
          setLinks(previous => ({...previous, [activeId]: {kind: 'missing'}}));
      },
    );
    return () => {
      stale = true;
    };
  }, [activeId, linkedPage, linkedId]);

  const unread = items.filter(item => !item.read && !item.resolved);
  const visible = items.filter(
    item =>
      activeTab === 'all' ||
      (activeTab === 'unread'
        ? (!item.read && !item.resolved) || item.id === activeId
        : item.category === activeTab),
  );
  const quickChatItem = visible.find(item => item.id === activeId);
  useEffect(() => {
    onQuickChatRecordChange?.(quickChatItem ?? null);
    return () => onQuickChatRecordChange?.(null);
  }, [onQuickChatRecordChange, quickChatItem]);
  const showingApprovals =
    (activeTab === 'all' || activeTab === 'approvals') &&
    superagentItems.length > 0;
  const groups = new Map<string, InboxItemRecord[]>();
  for (const item of [...visible].sort((left, right) =>
    right.createdAt.localeCompare(left.createdAt),
  )) {
    const parsed = new Date(item.createdAt);
    const day = Number.isNaN(parsed.valueOf()) ? '' : parsed.toDateString();
    const group = groups.get(day) ?? [];
    group.push(item);
    groups.set(day, group);
  }
  const today = new Date();
  const yesterday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - 1,
  );
  const dateLabel = new Intl.DateTimeFormat(language, {
    month: 'long',
    day: 'numeric',
  });
  const timeLabel = new Intl.DateTimeFormat(language, {
    hour: 'numeric',
    minute: '2-digit',
  });
  const showDate = (day: string) =>
    !day
      ? t(language, '日期未知', 'Unknown date')
      : day === today.toDateString()
        ? t(language, '今天', 'Today')
        : day === yesterday.toDateString()
          ? t(language, '昨天', 'Yesterday')
          : dateLabel.format(new Date(day));

  return (
    <section
      className="suite-page eng-inbox"
      data-testid="engineering-inbox-view"
    >
      <header className="suite-header eng-inbox-header">
        <button type="button" className="cds-btn is-sm" onClick={onBackToChat}>
          <CdsIcon name="ArrowLeft" size="xs" />{' '}
          {t(language, '主对话', 'Agents')}
        </button>
        <h1>{t(language, '研发收件箱', 'Engineering Inbox')}</h1>
        <QuickChatToolbarSlot />
      </header>
      <div className="suite-subbar eng-inbox-toolbar">
        <div
          className="eng-inbox-tabs"
          role="group"
          aria-label={t(language, '收件箱筛选', 'Inbox filters')}
        >
          {CATEGORIES.map(category => {
            const count =
              category.id === 'all'
                ? items.length + superagentItems.length
                : category.id === 'unread'
                  ? unread.length
                  : items.filter(item => item.category === category.id).length +
                    (category.id === 'approvals' ? superagentItems.length : 0);
            return (
              <button
                key={category.id}
                type="button"
                className={
                  'suite-tab-btn' +
                  (activeTab === category.id ? ' is-active' : '')
                }
                aria-pressed={activeTab === category.id}
                onClick={() => {
                  setActiveTab(category.id);
                  setActiveId(null);
                }}
              >
                {t(language, category.zh, category.en)}
                <small>{count}</small>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="cds-btn is-sm"
          disabled={!unread.length || pending}
          onClick={() =>
            void runAction(async () => {
              await markAllInboxRead();
              setItems(previous =>
                previous.map(item => ({...item, read: true})),
              );
            })
          }
        >
          <CdsIcon name="Check" size="xs" />{' '}
          {t(language, '全部标为已读', 'Mark all as read')}
        </button>
      </div>

      <div className="suite-body eng-inbox-body">
        {error && (
          <div className="eng-inbox-notice" role="alert">
            {error === 'load'
              ? t(language, '无法加载收件箱。', 'Could not load the inbox.')
              : t(
                  language,
                  '操作失败，请重试。',
                  'The action failed. Try again.',
                )}
            {error === 'load' && (
              <button
                type="button"
                className="cds-btn is-sm"
                onClick={() => {
                  setLoading(true);
                  setReload(value => value + 1);
                }}
              >
                {t(language, '重试', 'Retry')}
              </button>
            )}
          </div>
        )}
        {notice && (
          <div className="eng-inbox-notice" role="status">
            <span>
              {t(language, '已创建', 'Created')} · {notice.title}
            </span>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() =>
                onOpenRecord(notice.page, notice.id, notice.inboxItemId)
              }
            >
              {t(language, ...PAGE_LINKS[notice.page])}
            </button>
            <button
              type="button"
              className="cds-btn is-sm"
              aria-label={t(language, '关闭提示', 'Close notice')}
              onClick={() => setNotice(null)}
            >
              <CdsIcon name="X" size="xs" />
            </button>
          </div>
        )}
        {loading && (
          <p className="eng-inbox-empty" role="status">
            {t(language, '正在加载…', 'Loading inbox…')}
          </p>
        )}
        {!loading && !error && !groups.size && !showingApprovals && (
          <p className="eng-inbox-empty">
            {activeTab === 'unread'
              ? t(language, '没有未读消息。', 'No unread notifications.')
              : t(
                  language,
                  '当前筛选下没有消息。',
                  'No notifications match this view.',
                )}
          </p>
        )}
        {showingApprovals && (
          <section className="eng-inbox-group">
            <h2>{t(language, '流程决策', 'Workflow decisions')}</h2>
            <ul className="suite-card eng-inbox-list">
              {superagentItems.map(item => (
                <li key={item.id} className="eng-inbox-approval">
                  <div>
                    <strong>{item.title}</strong>
                    <p>{item.question}</p>
                  </div>
                  <div className="eng-inbox-actions">
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      data-testid={
                        item.decision
                          ? `formal-decision-open-${item.decision.id}`
                          : undefined
                      }
                      onClick={() => {
                        if (item.decision && onOpenFormalDecision)
                          onOpenFormalDecision(item);
                        else onFocusInChat(item.sessionId);
                      }}
                    >
                      {item.workflowTitle}{' '}
                      <CdsIcon name="ArrowRight" size="xs" />
                    </button>
                    {item.decision ? (
                      <span>
                        {item.options.map(option => option.label).join(' / ')}
                      </span>
                    ) : (
                      item.options.map(option => (
                        <button
                          key={option.id}
                          type="button"
                          disabled={busy || pending}
                          className={
                            'cds-btn is-sm' +
                            (option.id === item.recommendedOptionId
                              ? ' is-primary'
                              : '')
                          }
                          onClick={() =>
                            void runAction(() =>
                              onResolveSuperagent(item, option.id),
                            )
                          }
                        >
                          {option.label}
                        </button>
                      ))
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {[...groups].map(([day, group]) => (
          <section key={day} className="eng-inbox-group">
            <h2>{showDate(day)}</h2>
            <ul className="suite-card eng-inbox-list">
              {group.map(item => {
                const category = CATEGORIES.find(
                  entry => entry.id === item.category,
                );
                const link = links[item.id];
                const expanded = activeId === item.id;
                return (
                  <li
                    className="eng-inbox-item"
                    key={item.id}
                    ref={item.id === inboxItemId ? linkedRow : undefined}
                    data-testid={'inbox-item-' + item.id}
                    data-unread={!item.read && !item.resolved}
                    data-resolved={item.resolved}
                  >
                    <div className="eng-inbox-row">
                      <button
                        type="button"
                        className="eng-inbox-summary"
                        aria-expanded={expanded}
                        onClick={() => open(item)}
                      >
                        <span
                          className="eng-inbox-icon"
                          data-severity={item.severity}
                          title={
                            category
                              ? t(language, category.zh, category.en)
                              : undefined
                          }
                        >
                          <CdsIcon name={category?.icon ?? 'Inbox'} size="xs" />
                        </span>
                        <strong>{item.title}</strong>
                        <span>{item.body}</span>
                      </button>
                      {item.sourceLabel &&
                        ((item.entityId && entityPage(item.entityType)) ||
                        item.sessionId ? (
                          <button
                            type="button"
                            className="cds-btn is-sm eng-inbox-source"
                            onClick={() => open(item, true)}
                          >
                            <AgentBrandIcon
                              kernelId={normalizeVendorBrand(item.vendorBrand)}
                              theme={theme}
                              size={15}
                            />
                            <span>{item.sourceLabel}</span>
                          </button>
                        ) : (
                          <span className="eng-inbox-source">
                            {item.sourceLabel}
                          </span>
                        ))}
                      <time dateTime={item.createdAt}>
                        {day ? timeLabel.format(new Date(item.createdAt)) : '—'}
                      </time>
                      <span
                        className="eng-inbox-indicator"
                        aria-label={
                          !item.read && !item.resolved
                            ? t(language, '未读', 'Unread')
                            : undefined
                        }
                      />
                    </div>
                    {expanded && (
                      <div className="eng-inbox-detail">
                        <p>{item.body}</p>
                        {item.resolutionNote && <p>{item.resolutionNote}</p>}
                        {link?.kind === 'loading' && (
                          <span role="status">
                            {t(
                              language,
                              '正在载入关联记录…',
                              'Loading linked record…',
                            )}
                          </span>
                        )}
                        {link?.kind === 'missing' && (
                          <span>
                            {t(
                              language,
                              '关联记录不可用。',
                              'Linked record is unavailable.',
                            )}
                          </span>
                        )}
                        {link?.kind === 'ready' && (
                          <p className="eng-inbox-linked-title">
                            {link.record.title}
                          </p>
                        )}
                        <div className="eng-inbox-actions">
                          {link?.kind === 'ready' && (
                            <button
                              type="button"
                              className="cds-btn is-sm"
                              onClick={() =>
                                onOpenRecord(
                                  link.record.page,
                                  link.record.id,
                                  item.id,
                                )
                              }
                            >
                              {t(language, ...PAGE_LINKS[link.record.page])}{' '}
                              <CdsIcon name="ArrowRight" size="xs" />
                            </button>
                          )}
                          {item.sessionId && (
                            <button
                              type="button"
                              className="cds-btn is-sm"
                              onClick={() => onFocusInChat(item.sessionId!)}
                            >
                              {t(
                                language,
                                '打开关联流程',
                                'Open linked workflow',
                              )}
                            </button>
                          )}
                          {!item.resolved && (
                            <>
                              <button
                                type="button"
                                className="cds-btn is-sm"
                                disabled={pending}
                                onClick={() =>
                                  void runAction(async () => {
                                    const result = await escalateInboxToTask(
                                      item.id,
                                    );
                                    updateItem(result.inboxItem);
                                    setNotice({
                                      page: 'tasks',
                                      id: result.task.id,
                                      title: result.task.title,
                                      inboxItemId: item.id,
                                    });
                                  })
                                }
                              >
                                {t(language, '转为任务', 'Create task')}
                              </button>
                              <button
                                type="button"
                                className="cds-btn is-sm"
                                disabled={pending}
                                onClick={() =>
                                  void runAction(async () => {
                                    const result = await escalateInboxToMeeting(
                                      item.id,
                                    );
                                    updateItem(result.inboxItem);
                                    setNotice({
                                      page: 'meetings',
                                      id: result.meeting.id,
                                      title: result.meeting.title,
                                      inboxItemId: item.id,
                                    });
                                  })
                                }
                              >
                                {t(language, '召开会议', 'Start meeting')}
                              </button>
                              <button
                                type="button"
                                className="cds-btn is-sm"
                                disabled={pending}
                                onClick={() =>
                                  void runAction(async () =>
                                    updateItem(
                                      (
                                        await updateInboxItem(item.id, {
                                          read: true,
                                          resolved: true,
                                        })
                                      ).item,
                                    ),
                                  )
                                }
                              >
                                {t(language, '标为已处理', 'Resolve')}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}
