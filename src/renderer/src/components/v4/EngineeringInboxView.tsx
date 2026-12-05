import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import type {
  EngineeringTaskRecord,
  InboxItemRecord,
} from '../../../../shared/workspace-suite-types.ts';
import {
  computeNarrowedScope,
  detectActiveTaskConflicts,
  getEffectiveTaskPaths,
  type TaskScopeConflict,
} from '../../../../main/orchestration/task-conflict-detector.ts';
import type {SuperAgentAttentionItem} from '../../../../shared/twin-checkpoint-types.ts';
import type {
  MasterSession,
  UnifiedThreadProjection,
} from '../../api/v4-types.ts';
import {
  escalateInboxToMeeting,
  escalateInboxToTask,
  fetchInbox,
  fetchMeetingDetail,
  fetchMessageThreads,
  fetchNotes,
  fetchTasks,
  fetchWhiteboards,
  fetchWorkflows,
  markAllInboxRead,
  saveTaskContext,
  updateInboxItem,
  updateTask,
} from '../../api/workspace-suite-client.ts';
import {EngineeringMessagesView} from './EngineeringMessagesView.tsx';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {
  cleanInboxTitle,
  formatInboxBodyForMarkdown,
  humanizeInboxSource,
  isResolvedInBotChat,
  isRoutineWorkerReceipt,
  stripMarkdownToSummary,
} from './triageInboxModel.ts';
import './engineering-inbox.css';

type InboxPage = 'tasks' | 'meetings' | 'notes' | 'whiteboards' | 'workflows';
type InboxTab = 'pending' | 'unread' | 'done' | 'all' | 'entities';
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
  readonly initialItems?: readonly InboxItemRecord[];
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly sessions?: readonly MasterSession[];
  readonly onInboxItemsChange?: (items: readonly InboxItemRecord[]) => void;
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

function categoryIcon(item: InboxItemRecord): string {
  if (item.resolved) return 'CheckCircle';
  switch (item.category) {
    case 'approvals':
      return 'CheckCircle';
    case 'ci_tests':
      return 'Terminal';
    case 'escalations':
      return 'Warning';
    case 'reviews':
      return 'GitPullRequest';
    default:
      return 'Inbox';
  }
}

function categoryTone(
  item: InboxItemRecord,
): 'done' | 'danger' | 'warn' | 'info' {
  if (item.resolved) return 'done';
  if (item.severity === 'critical') return 'danger';
  if (
    item.severity === 'high' ||
    item.category === 'ci_tests' ||
    item.category === 'escalations'
  ) {
    return 'warn';
  }
  return 'info';
}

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
      try {
        const {meeting} = await fetchMeetingDetail(id);
        return {id, title: meeting.title, page};
      } catch {
        return null;
      }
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
  inboxItemId,
  onQuickChatRecordChange,
  superagentItems,
  initialItems,
  liveThreads = [],
  sessions = [],
  onInboxItemsChange,
  language,
  theme,
  busy,
  onResolveSuperagent,
  onFocusInChat,
  onOpenFormalDecision,
  onOpenRecord,
  onBackToChat,
}: EngineeringInboxViewProps): ReactElement {
  const [items, setItems] = useState<InboxItemRecord[]>(() =>
    initialItems ? [...initialItems] : [],
  );
  const [tasksSnapshot, setTasksSnapshot] = useState<EngineeringTaskRecord[]>(
    [],
  );
  const [ignoredConflicts, setIgnoredConflicts] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [entityThreadCount, setEntityThreadCount] = useState(0);
  const [activeTab, setActiveTab] = useState<InboxTab>('pending');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [showRoutineReceipts, setShowRoutineReceipts] = useState(false);
  const [moreMenuId, setMoreMenuId] = useState<string | null>(null);
  const linkedRow = useRef<HTMLLIElement>(null);
  const [links, setLinks] = useState<Record<string, LinkState | undefined>>({});
  const [notice, setNotice] = useState<
    (LinkedRecord & {inboxItemId: string}) | null
  >(null);
  const [loading, setLoading] = useState(!initialItems);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<'load' | 'action' | null>(null);

  useEffect(() => {
    if (inboxItemId) {
      setActiveTab('all');
      setActiveId(inboxItemId);
      setShowRoutineReceipts(true);
    }
  }, [inboxItemId]);

  useLayoutEffect(() => {
    if (inboxItemId && activeId === inboxItemId && !loading) {
      linkedRow.current?.scrollIntoView({block: 'nearest'});
    }
  }, [activeId, inboxItemId, loading]);

  useEffect(() => {
    if (initialItems) return;
    let stale = false;
    void Promise.allSettled([fetchInbox(), fetchMessageThreads(), fetchTasks()])
      .then(([inboxRes, msgRes, taskRes]) => {
        if (stale) return;
        if (inboxRes.status === 'fulfilled') {
          setItems(inboxRes.value.items);
          onInboxItemsChange?.(inboxRes.value.items);
          setError(null);
        } else {
          setError('load');
        }
        if (msgRes.status === 'fulfilled') {
          setEntityThreadCount(msgRes.value.threads.length);
        }
        if (taskRes.status === 'fulfilled') {
          setTasksSnapshot(taskRes.value.tasks);
        }
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [reload, initialItems, onInboxItemsChange]);

  const scopeConflicts = detectActiveTaskConflicts(
    tasksSnapshot,
    ignoredConflicts,
  );

  async function resolveScopeConflict(
    conflict: TaskScopeConflict,
    action: 'serialize' | 'narrow_scope' | 'ignore',
  ): Promise<void> {
    if (action === 'ignore') {
      setIgnoredConflicts(prev => new Set([...prev, conflict.id]));
      return;
    }
    const taskB = tasksSnapshot.find(tk => tk.id === conflict.taskBId);
    if (!taskB) return;
    if (action === 'serialize') {
      await updateTask(taskB.id, {status: 'blocked'});
    } else {
      const nextPaths = computeNarrowedScope(
        getEffectiveTaskPaths(taskB),
        conflict.overlappingPaths,
      );
      if (taskB.sessionId) {
        await saveTaskContext(taskB.id, taskB.sessionId, [...nextPaths]);
      } else {
        await updateTask(taskB.id, {status: 'blocked'});
      }
    }
    setReload(n => n + 1);
  }

  function updateItem(updated: InboxItemRecord): void {
    setItems(previous => {
      const next = previous.map(item =>
        item.id === updated.id ? updated : item,
      );
      onInboxItemsChange?.(next);
      return next;
    });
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
    setMoreMenuId(null);
    setActiveId(!source && activeId === item.id ? null : item.id);
    if (!item.read && !pending) {
      if (initialItems) {
        updateItem({...item, read: true});
        return;
      }
      void runAction(async () =>
        updateItem((await updateInboxItem(item.id, {read: true})).item),
      );
    }
  }

  async function quickResolve(item: InboxItemRecord): Promise<void> {
    if (initialItems) {
      updateItem({
        ...item,
        read: true,
        resolved: true,
        resolutionNote: t(language, '已在收件箱归档', 'Resolved in Inbox'),
      });
      if (activeId === item.id) setActiveId(null);
      return;
    }
    await runAction(async () => {
      const res = await updateInboxItem(item.id, {
        read: true,
        resolved: true,
        resolutionNote: t(language, '已在收件箱归档', 'Resolved in Inbox'),
      });
      updateItem(res.item);
      if (activeId === item.id) setActiveId(null);
    });
  }

  const selectedItem = items.find(item => item.id === activeId);
  const linkedPage = entityPage(selectedItem?.entityType ?? null);
  const linkedId = selectedItem?.entityId;
  useEffect(() => {
    if (!activeId || !linkedPage || !linkedId || initialItems) return;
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
  }, [activeId, linkedPage, linkedId, initialItems]);

  const sourceCtx = useMemo(
    () => ({liveThreads, sessions, language}),
    [liveThreads, sessions, language],
  );

  // Deduplicate decision inbox rows that are already surfaced as live SuperAgent decision items
  const liveDecisionIds = useMemo(
    () =>
      new Set(
        superagentItems
          .map(it => it.decision?.id)
          .filter((id): id is string => Boolean(id)),
      ),
    [superagentItems],
  );

  const dedupedItems = useMemo(
    () =>
      items.filter(
        item =>
          !(
            !item.resolved &&
            item.entityType === 'decision' &&
            item.entityId &&
            liveDecisionIds.has(item.entityId)
          ),
      ),
    [items, liveDecisionIds],
  );

  const actionablePending = useMemo(
    () =>
      dedupedItems.filter(
        item => !item.resolved && !isRoutineWorkerReceipt(item),
      ),
    [dedupedItems],
  );
  const routinePending = useMemo(
    () =>
      dedupedItems.filter(
        item => !item.resolved && isRoutineWorkerReceipt(item),
      ),
    [dedupedItems],
  );
  const unreadItems = useMemo(
    () => dedupedItems.filter(item => !item.read && !item.resolved),
    [dedupedItems],
  );
  const doneItems = useMemo(
    () => dedupedItems.filter(item => item.resolved),
    [dedupedItems],
  );

  const pendingTotalCount =
    superagentItems.length + scopeConflicts.length + actionablePending.length;

  const {primaryVisible, routineFolded} = useMemo(() => {
    if (activeTab === 'pending') {
      return {
        primaryVisible: actionablePending,
        routineFolded: [] as InboxItemRecord[],
      };
    }
    if (activeTab === 'unread') {
      const primary = unreadItems.filter(
        item => !isRoutineWorkerReceipt(item) || item.id === activeId,
      );
      const routine = unreadItems.filter(
        item => isRoutineWorkerReceipt(item) && item.id !== activeId,
      );
      return {primaryVisible: primary, routineFolded: routine};
    }
    if (activeTab === 'done') {
      return {
        primaryVisible: doneItems,
        routineFolded: [] as InboxItemRecord[],
      };
    }
    // 'all'
    const primary = dedupedItems.filter(
      item =>
        !isRoutineWorkerReceipt(item) || item.resolved || item.id === activeId,
    );
    const routine = dedupedItems.filter(
      item =>
        isRoutineWorkerReceipt(item) && !item.resolved && item.id !== activeId,
    );
    return {primaryVisible: primary, routineFolded: routine};
  }, [
    activeTab,
    actionablePending,
    unreadItems,
    doneItems,
    dedupedItems,
    activeId,
  ]);

  const quickChatItem =
    primaryVisible.find(item => item.id === activeId) ??
    routineFolded.find(item => item.id === activeId);
  useEffect(() => {
    onQuickChatRecordChange?.(quickChatItem ?? null);
    return () => onQuickChatRecordChange?.(null);
  }, [onQuickChatRecordChange, quickChatItem]);

  const showingApprovals =
    (activeTab === 'pending' ||
      activeTab === 'all' ||
      activeTab === 'unread') &&
    superagentItems.length > 0;
  const showingConflicts =
    (activeTab === 'pending' || activeTab === 'all') &&
    scopeConflicts.length > 0;

  const groups = useMemo(() => {
    const map = new Map<string, InboxItemRecord[]>();
    for (const item of [...primaryVisible].sort((left, right) =>
      right.createdAt.localeCompare(left.createdAt),
    )) {
      const parsed = new Date(item.createdAt);
      const day = Number.isNaN(parsed.valueOf()) ? '' : parsed.toDateString();
      const group = map.get(day) ?? [];
      group.push(item);
      map.set(day, group);
    }
    return map;
  }, [primaryVisible]);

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

  const tabs: readonly {id: InboxTab; zh: string; en: string; count: number}[] =
    [
      {id: 'pending', zh: '待处理', en: 'Needs you', count: pendingTotalCount},
      {id: 'unread', zh: '未读', en: 'Unread', count: unreadItems.length},
      {id: 'done', zh: '已完成', en: 'Archive', count: doneItems.length},
      {
        id: 'all',
        zh: '全部',
        en: 'All',
        count:
          dedupedItems.length + superagentItems.length + scopeConflicts.length,
      },
      ...(entityThreadCount > 0
        ? [
            {
              id: 'entities' as const,
              zh: '跨实体消息',
              en: 'Messages',
              count: entityThreadCount,
            },
          ]
        : []),
    ];

  const renderInboxItem = (item: InboxItemRecord, muted = false) => {
    const link = links[item.id];
    const expanded = activeId === item.id;
    const cleanTitle = cleanInboxTitle(item.title);
    const preview = stripMarkdownToSummary(item.body, 110);
    const source = humanizeInboxSource(item, sourceCtx);
    const tone = categoryTone(item);
    const botHandled = isResolvedInBotChat(item);
    const parsed = new Date(item.createdAt);
    const timeText = Number.isNaN(parsed.valueOf())
      ? '—'
      : timeLabel.format(parsed);

    return (
      <li
        className={`eng-inbox-item${muted ? ' is-routine' : ''}`}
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
            <span className="eng-inbox-icon" data-tone={tone}>
              <CdsIcon name={categoryIcon(item)} size="xs" />
            </span>
            <strong className="eng-inbox-title">{cleanTitle}</strong>
            <span className="eng-inbox-preview">{preview}</span>
          </button>

          <div className="eng-inbox-meta">
            {item.resolved ? (
              <span
                className={`eng-inbox-state-pill${botHandled ? ' is-bot' : ''}`}
                title={item.resolutionNote ?? undefined}
              >
                <CdsIcon name="Check" size="xs" />
                <span>
                  {botHandled
                    ? t(language, 'Bot 对话已处理', 'Handled in Bot')
                    : t(language, '已处理', 'Done')}
                </span>
              </span>
            ) : (
              <div className="eng-inbox-hover-actions">
                {item.sessionId && (
                  <button
                    type="button"
                    className="eng-inbox-icon-btn"
                    title={t(
                      language,
                      '在 Bot 对话中处理',
                      'Handle in Bot chat',
                    )}
                    onClick={e => {
                      e.stopPropagation();
                      onFocusInChat(item.sessionId!);
                    }}
                  >
                    <CdsIcon name="Chat" size="xs" />
                  </button>
                )}
                <button
                  type="button"
                  className="eng-inbox-icon-btn"
                  disabled={pending}
                  title={t(language, '标为已处理', 'Mark as done')}
                  onClick={e => {
                    e.stopPropagation();
                    void quickResolve(item);
                  }}
                >
                  <CdsIcon name="Check" size="xs" />
                </button>
              </div>
            )}

            <span className="eng-inbox-source" title={source}>
              <AgentBrandIcon
                kernelId={normalizeVendorBrand(item.vendorBrand)}
                theme={theme}
                size={13}
              />
              <span>{source}</span>
            </span>

            <time dateTime={item.createdAt}>{timeText}</time>

            <span
              className="eng-inbox-indicator"
              aria-label={
                !item.read && !item.resolved
                  ? t(language, '未读', 'Unread')
                  : undefined
              }
            />
          </div>
        </div>

        {expanded && (
          <div className="eng-inbox-detail">
            <div className="eng-inbox-prose">
              <MpMarkdown text={formatInboxBodyForMarkdown(item.body)} />
            </div>

            {item.resolutionNote && (
              <div className="eng-inbox-resolution-bar">
                <CdsIcon name="Check" size="xs" />
                <span>{item.resolutionNote}</span>
              </div>
            )}

            {link?.kind === 'loading' && (
              <span className="eng-inbox-link-hint" role="status">
                {t(language, '正在载入关联记录…', 'Loading linked record…')}
              </span>
            )}
            {link?.kind === 'ready' && (
              <div className="eng-inbox-link-hint">
                <span>{link.record.title}</span>
              </div>
            )}

            <div className="eng-inbox-actions">
              {item.sessionId && (
                <button
                  type="button"
                  className={`cds-btn is-sm${!item.resolved ? ' is-primary' : ''}`}
                  onClick={() => onFocusInChat(item.sessionId!)}
                >
                  {!item.resolved
                    ? t(language, '在 Bot 对话中处理', 'Handle in Bot chat')
                    : t(language, '查看原对话', 'Open chat')}
                </button>
              )}

              {!item.resolved && (
                <button
                  type="button"
                  className="cds-btn is-sm"
                  disabled={pending}
                  onClick={() => void quickResolve(item)}
                >
                  <CdsIcon name="Check" size="xs" />{' '}
                  {t(language, '标为已处理', 'Mark done')}
                </button>
              )}

              {link?.kind === 'ready' && (
                <button
                  type="button"
                  className="cds-btn is-sm"
                  onClick={() =>
                    onOpenRecord(link.record.page, link.record.id, item.id)
                  }
                >
                  {t(language, ...PAGE_LINKS[link.record.page])}{' '}
                  <CdsIcon name="ArrowRight" size="xs" />
                </button>
              )}

              {!item.resolved && !initialItems && (
                <div className="eng-inbox-more-wrap">
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    aria-expanded={moreMenuId === item.id}
                    onClick={() =>
                      setMoreMenuId(cur => (cur === item.id ? null : item.id))
                    }
                  >
                    {t(language, '更多', 'More')}
                  </button>
                  {moreMenuId === item.id && (
                    <div className="eng-inbox-more-menu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        disabled={pending}
                        onClick={() => {
                          setMoreMenuId(null);
                          void runAction(async () => {
                            const result = await escalateInboxToTask(item.id);
                            updateItem(result.inboxItem);
                            setNotice({
                              page: 'tasks',
                              id: result.task.id,
                              title: result.task.title,
                              inboxItemId: item.id,
                            });
                          });
                        }}
                      >
                        {t(language, '转为任务', 'Create task')}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={pending}
                        onClick={() => {
                          setMoreMenuId(null);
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
                          });
                        }}
                      >
                        {t(language, '召开会议', 'Start meeting')}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </li>
    );
  };

  return (
    <section
      className="suite-page eng-inbox"
      data-testid="engineering-inbox-view"
    >
      <header className="suite-header eng-inbox-header">
        <div className="ws-page-title-group">
          <button
            type="button"
            className="ws-back-icon-btn"
            title={t(language, '返回主对话', 'Back to Master Agent')}
            onClick={onBackToChat}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.45"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M2.5 9.2 4.1 3.5h7.8l1.6 5.7" />
              <path d="M2.5 9.2v3.3a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V9.2h-3.1l-1 1.6H6.6l-1-1.6H2.5Z" />
            </svg>
          </button>
          <h1>Inbox</h1>
          <span className="eng-inbox-subtitle">
            {pendingTotalCount > 0
              ? t(
                  language,
                  `${pendingTotalCount} 项需确认 · 对话中已处理的会自动归档`,
                  `${pendingTotalCount} awaiting you · handled in chat auto-archives`,
                )
              : t(
                  language,
                  '当前没有待处理事项',
                  'All clear · nothing awaiting your review',
                )}
          </span>
        </div>
        <div className="suite-quick-actions">
          <QuickChatToolbarSlot />
        </div>
      </header>

      <div className="suite-subbar eng-inbox-toolbar">
        <div
          className="eng-inbox-tabs"
          role="group"
          aria-label={t(language, '收件箱筛选', 'Inbox filters')}
        >
          {tabs.map(tab => (
            <button
              key={tab.id}
              type="button"
              className={
                'suite-tab-btn' + (activeTab === tab.id ? ' is-active' : '')
              }
              data-testid={`inbox-tab-${tab.id}`}
              aria-pressed={activeTab === tab.id}
              onClick={() => {
                setActiveTab(tab.id);
                setActiveId(null);
              }}
            >
              {t(language, tab.zh, tab.en)}
              {tab.count > 0 && <small>{tab.count}</small>}
            </button>
          ))}
        </div>

        {unreadItems.length > 0 && (
          <button
            type="button"
            className="cds-btn is-sm"
            disabled={pending}
            onClick={() => {
              if (initialItems) {
                setItems(prev => prev.map(item => ({...item, read: true})));
                return;
              }
              void runAction(async () => {
                await markAllInboxRead();
                setItems(previous => {
                  const next = previous.map(item => ({...item, read: true}));
                  onInboxItemsChange?.(next);
                  return next;
                });
              });
            }}
          >
            <CdsIcon name="Check" size="xs" />{' '}
            {t(language, '全部标为已读', 'Mark all read')}
          </button>
        )}
      </div>

      {activeTab === 'entities' ? (
        <div
          className="suite-body eng-inbox-entities-wrap"
          data-testid="inbox-entities-panel"
        >
          <EngineeringMessagesView
            language={language}
            theme={theme}
            onOpenPage={page => {
              if (page === 'tasks') onOpenRecord('tasks', '', '');
              else onOpenRecord('meetings', '', '');
            }}
            onBackToChat={() => setActiveTab('pending')}
          />
        </div>
      ) : (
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

          {!loading &&
            !error &&
            !groups.size &&
            !showingApprovals &&
            !showingConflicts &&
            routineFolded.length === 0 && (
              <div className="eng-inbox-empty-state">
                <CdsIcon name="CheckCircle" size="sm" />
                <p>
                  {activeTab === 'pending'
                    ? t(
                        language,
                        '全部处理完毕。有需要拍板或复核的事项会实时出现在 Bot 主对话和这里。',
                        'Inbox zero. New blockers and decisions will appear in Bot chat and here.',
                      )
                    : activeTab === 'unread'
                      ? t(
                          language,
                          '没有未读消息。',
                          'No unread notifications.',
                        )
                      : activeTab === 'done'
                        ? t(
                            language,
                            '暂无已归档记录。在 Bot 主对话里处理过的事项会自动归档到这里。',
                            'No archived items yet. Items handled in Bot chat archive here automatically.',
                          )
                        : t(language, '收件箱为空。', 'No notifications yet.')}
                </p>
                {activeTab === 'pending' && routinePending.length > 0 && (
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    onClick={() => {
                      setActiveTab('all');
                      setShowRoutineReceipts(true);
                    }}
                  >
                    {t(
                      language,
                      `查看 ${routinePending.length} 条常规回执`,
                      `View ${routinePending.length} routine receipts`,
                    )}
                  </button>
                )}
              </div>
            )}

          {showingConflicts && (
            <section
              className="eng-inbox-group"
              data-testid="inbox-scope-conflicts"
            >
              <h2>
                {t(
                  language,
                  `写锁冲突 (${scopeConflicts.length})`,
                  `File-scope conflicts (${scopeConflicts.length})`,
                )}
              </h2>
              <ul className="suite-card eng-inbox-list">
                {scopeConflicts.map(conflict => (
                  <li
                    key={conflict.id}
                    className="eng-inbox-approval is-conflict"
                    data-testid={`inbox-conflict-${conflict.code}`}
                  >
                    <div className="eng-inbox-approval-copy">
                      <div className="eng-conflict-head">
                        <span className="eng-conflict-code">
                          {conflict.code}
                        </span>
                        <strong>
                          {conflict.taskATitle} × {conflict.taskBTitle}
                        </strong>
                      </div>
                      <p>
                        {t(
                          language,
                          `重叠路径：${conflict.overlappingPaths.join(', ')}`,
                          `Overlapping paths: ${conflict.overlappingPaths.join(', ')}`,
                        )}
                      </p>
                    </div>
                    <div className="eng-inbox-actions">
                      <button
                        type="button"
                        disabled={pending}
                        className={`cds-btn is-sm ${conflict.recommendedAction === 'serialize' ? 'is-primary' : ''}`}
                        onClick={() =>
                          void runAction(() =>
                            resolveScopeConflict(conflict, 'serialize'),
                          )
                        }
                      >
                        {t(language, '串行排队', 'Serialize')}
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        className={`cds-btn is-sm ${conflict.recommendedAction === 'narrow_scope' ? 'is-primary' : ''}`}
                        onClick={() =>
                          void runAction(() =>
                            resolveScopeConflict(conflict, 'narrow_scope'),
                          )
                        }
                      >
                        {t(language, '收窄文件域', 'Narrow scope')}
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        className="cds-btn is-sm"
                        onClick={() =>
                          void runAction(() =>
                            resolveScopeConflict(conflict, 'ignore'),
                          )
                        }
                      >
                        {t(language, '忽略', 'Ignore')}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {showingApprovals && (
            <section className="eng-inbox-group">
              <h2>{t(language, '待拍板', 'Needs decision')}</h2>
              <ul className="suite-card eng-inbox-list">
                {superagentItems.map(item => (
                  <li key={item.id} className="eng-inbox-approval">
                    <div className="eng-inbox-approval-copy">
                      <div className="eng-inbox-approval-head">
                        <span className="eng-inbox-icon" data-tone="warn">
                          <CdsIcon
                            name={item.decision ? 'CheckCircle' : 'Warning'}
                            size="xs"
                          />
                        </span>
                        <strong>{item.title}</strong>
                        {item.workflowTitle && (
                          <span className="eng-inbox-source is-static">
                            {item.workflowTitle}
                          </span>
                        )}
                      </div>
                      <p>{item.question}</p>
                    </div>
                    <div className="eng-inbox-actions">
                      {item.decision && onOpenFormalDecision ? (
                        <button
                          type="button"
                          className="cds-btn is-sm is-primary"
                          data-testid={`formal-decision-open-${item.decision.id}`}
                          onClick={() => onOpenFormalDecision(item)}
                        >
                          {t(language, '拍板决策', 'Decide')}
                        </button>
                      ) : (
                        item.options.slice(0, 2).map(option => (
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
                      <button
                        type="button"
                        className="cds-btn is-sm"
                        onClick={() => onFocusInChat(item.sessionId)}
                      >
                        {t(language, '去对话', 'Chat')}
                      </button>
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
                {group.map(item => renderInboxItem(item, false))}
              </ul>
            </section>
          ))}

          {routineFolded.length > 0 && (
            <section className="eng-inbox-group eng-inbox-routine-group">
              <button
                type="button"
                className="eng-inbox-routine-toggle"
                aria-expanded={showRoutineReceipts}
                onClick={() => setShowRoutineReceipts(v => !v)}
              >
                <CdsIcon
                  name={showRoutineReceipts ? 'ChevronDown' : 'ChevronRight'}
                  size="xs"
                />
                <span>
                  {t(
                    language,
                    `常规回执 · ${routineFolded.length} 条（无需人工审批）`,
                    `Routine receipts · ${routineFolded.length} (no action needed)`,
                  )}
                </span>
              </button>
              {showRoutineReceipts && (
                <ul className="suite-card eng-inbox-list">
                  {routineFolded.map(item => renderInboxItem(item, true))}
                </ul>
              )}
            </section>
          )}
        </div>
      )}
    </section>
  );
}
