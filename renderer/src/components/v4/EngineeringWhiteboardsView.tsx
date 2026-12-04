import {Suspense} from 'react';
import {lazyWithRetry} from '../../lib/lazy-with-retry.ts';
import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
import {useEffect, useRef, useState, type ReactElement} from 'react';
import type {TwinWorkflowGraph} from '../../../../src/shared/twin-checkpoint-types.ts';
import type {
  EngineeringTaskRecord,
  MeetingRecord,
  WhiteboardElement,
  WhiteboardEmbeddedEntity,
  WhiteboardRecord,
  WhiteboardTemplate,
} from '../../../../src/shared/workspace-suite-types.ts';
import {
  createWhiteboard,
  deleteWhiteboard,
  fetchMeetings,
  fetchTasks,
  fetchWhiteboards,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {
  EngineeringWhiteboardCanvas,
  WhiteboardPreview,
  type WhiteboardRenderedEntity,
  type WhiteboardSourcePage,
} from './EngineeringWhiteboardCanvas.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {getWhiteboardSaves, type BoardPatch} from './whiteboard-saves.ts';
import './engineering-whiteboards.css';

export interface EngineeringWhiteboardsViewProps {
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly twinGraph: TwinWorkflowGraph | null;
  readonly boardId?: string;
  readonly onQuickChatRecordChange?: (board: WhiteboardRecord | null) => void;
  readonly onOpenEntity?: (
    boardId: string,
    page: WhiteboardSourcePage,
    id: string,
  ) => void;
  readonly onBackToChat: () => void;
}

const TEMPLATE_NAMES: Record<WhiteboardTemplate, readonly [string, string]> = {
  blank: ['空白画布', 'Blank Canvas'],
  architecture: ['架构拓扑', 'Architecture Topology'],
  requirements: ['需求拆解', 'Requirements Breakdown'],
  postmortem: ['故障复盘', 'Incident Postmortem'],
  release_warroom: ['发布作战室', 'Release War Room'],
};

const TEMPLATE_SECTIONS: Record<
  Exclude<WhiteboardTemplate, 'blank'>,
  readonly [string, string][]
> = {
  architecture: [
    ['模块职责与边界', 'Modules and Boundaries'],
    ['接口契约与依赖', 'Contracts and Dependencies'],
    ['验证和风险', 'Verification and Risk'],
  ],
  requirements: [
    ['用户路径', 'User Journeys'],
    ['优先级与范围', 'Priority and Scope'],
    ['验收标准', 'Acceptance Criteria'],
  ],
  postmortem: [
    ['现象与影响', 'Symptoms and Impact'],
    ['时间线与根因', 'Timeline and Root Cause'],
    ['纠正措施', 'Corrective Actions'],
  ],
  release_warroom: [
    ['发布检查点', 'Release Checkpoints'],
    ['验证记录', 'Verification Evidence'],
    ['发布与回滚决策', 'Go/No-go and Rollback'],
  ],
};

type EntitySource = Omit<WhiteboardEmbeddedEntity, 'id' | 'x' | 'y' | 'width'>;
type SourceCollection<T> =
  {kind: 'ready'; records: readonly T[]} | {kind: 'loading' | 'unavailable'};

const TASK_STATUS_LABELS = {
  open: ['待处理', 'Open'],
  blocked: ['受阻', 'Blocked'],
  in_review: ['审查中', 'In review'],
  done: ['已完成', 'Done'],
} as const;
const TASK_PRIORITY_LABELS = {
  low: ['低优先级', 'Low priority'],
  medium: ['中优先级', 'Medium priority'],
  high: ['高优先级', 'High priority'],
  urgent: ['紧急', 'Urgent'],
} as const;

const QUICK_CARDS: readonly EntitySource[] = [
  {
    entityType: 'spec_ir',
    entityId: 'spec-ir-reference',
    title: 'Spec IR · Contract Boundary',
    subtitle: 'Frozen schema & API invariant',
    status: 'Reference',
    vendorBrand: 'anthropic',
  },
  {
    entityType: 'pr_diff',
    entityId: 'pr-diff-reference',
    title: 'PR Diff · Verification Bundle',
    subtitle: 'Changed files and cross-model review',
    status: 'Reference',
    vendorBrand: 'deepseek',
  },
  {
    entityType: 'agent_badge',
    entityId: 'pi-agent-reference',
    title: 'Pi · CLI Executor',
    subtitle: 'Local execution agent',
    status: 'Reference',
    vendorBrand: 'pi',
  },
];

const FrameworkCanvas = lazyWithRetry(() => import('./FrameworkCanvas.tsx'), {
  reloadKey: 'WhiteboardFrameworkCanvas',
});

export function EngineeringWhiteboardsView({
  language,
  theme,
  twinGraph,
  boardId,
  onQuickChatRecordChange,
  onOpenEntity,
  onBackToChat,
}: EngineeringWhiteboardsViewProps): ReactElement {
  const [boards, setBoards] = useState<WhiteboardRecord[]>([]);
  const boardsRef = useRef<WhiteboardRecord[]>([]);
  const saves = getWhiteboardSaves();
  const [native, setNative] = useState(true);
  const [activeBoardId, setActiveBoardId] = useState<string | null>(
    boardId ?? null,
  );
  const [tasks, setTasks] = useState<SourceCollection<EngineeringTaskRecord>>({
    kind: 'loading',
  });
  const [meetings, setMeetings] = useState<SourceCollection<MeetingRecord>>({
    kind: 'loading',
  });
  const [query, setQuery] = useState('');
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<'load' | 'create' | 'delete' | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTemplate, setNewTemplate] = useState<WhiteboardTemplate>('blank');
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  function replaceBoards(next: WhiteboardRecord[]): void {
    boardsRef.current = next;
    setBoards(next);
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchWhiteboards()
      .then(({whiteboards}) => {
        if (!cancelled)
          replaceBoards(whiteboards.map(board => saves.observe(board)));
      })
      .catch(() => {
        if (!cancelled) setError('load');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reload, saves]);

  useEffect(() => {
    if (!activeBoardId) return;
    let disposed = false;
    let pending = false;
    async function refreshSources() {
      if (pending || document.visibilityState === 'hidden') return;
      pending = true;
      await Promise.all([
        fetchTasks().then(
          ({tasks}) => {
            if (!disposed) setTasks({kind: 'ready', records: tasks});
          },
          () => {
            if (!disposed) setTasks({kind: 'unavailable'});
          },
        ),
        fetchMeetings().then(
          ({meetings}) => {
            if (!disposed) setMeetings({kind: 'ready', records: meetings});
          },
          () => {
            if (!disposed) setMeetings({kind: 'unavailable'});
          },
        ),
      ]);
      pending = false;
    }
    void refreshSources();
    window.addEventListener('focus', refreshSources);
    document.addEventListener('visibilitychange', refreshSources);
    return () => {
      disposed = true;
      window.removeEventListener('focus', refreshSources);
      document.removeEventListener('visibilitychange', refreshSources);
    };
  }, [activeBoardId]);

  useEffect(
    () =>
      saves.subscribe(() => {
        replaceBoards(boardsRef.current.map(board => saves.project(board)));
      }),
    [saves],
  );

  function changeBoard(
    id: string,
    change: (board: WhiteboardRecord) => BoardPatch,
  ): void {
    const board = boardsRef.current.find(candidate => candidate.id === id);
    if (board) saves.change(board, change(board));
  }

  async function handleCreate(): Promise<void> {
    const title = newTitle.trim();
    if (!title || creating) return;
    const elements: WhiteboardElement[] =
      newTemplate === 'blank'
        ? []
        : TEMPLATE_SECTIONS[newTemplate].map(([zh, en], index) => ({
            id: crypto.randomUUID(),
            kind: 'frame',
            x: index * 282,
            y: 0,
            width: 252,
            height: 190,
            title: t(language, zh, en),
            text: '',
            tone: 'neutral',
          }));
    setCreating(true);
    setError(null);
    try {
      const {whiteboard} = await createWhiteboard({
        title,
        template: newTemplate,
        elements,
      });
      replaceBoards([saves.observe(whiteboard), ...boardsRef.current]);
      setNewTitle('');
      setShowCreate(false);
      setActiveBoardId(whiteboard.id);
    } catch {
      setError('create');
    } finally {
      setCreating(false);
    }
  }

  async function handleDelete(board: WhiteboardRecord): Promise<void> {
    if (saves.status(board.id) || deletingId) return;
    if (
      !window.confirm(
        t(language, `删除白板「${board.title}」？`, `Delete “${board.title}”?`),
      )
    )
      return;
    setDeletingId(board.id);
    setError(null);
    try {
      await deleteWhiteboard(board.id);
      saves.forget(board.id);
      replaceBoards(boardsRef.current.filter(item => item.id !== board.id));
      setActiveBoardId(current => (current === board.id ? null : current));
    } catch {
      setError('delete');
    } finally {
      setDeletingId(null);
    }
  }

  const activeBoard = boards.find(board => board.id === activeBoardId);
  useEffect(() => {
    if (boardId) setActiveBoardId(boardId);
  }, [boardId]);
  useEffect(() => {
    onQuickChatRecordChange?.(activeBoard ?? null);
  }, [activeBoard, onQuickChatRecordChange]);
  useEffect(
    () => () => onQuickChatRecordChange?.(null),
    [onQuickChatRecordChange],
  );
  const searchable = query.trim().toLocaleLowerCase();
  const filteredBoards = boards.filter(board => {
    const name = t(language, ...TEMPLATE_NAMES[board.template]);
    return `${board.title} ${board.summary} ${name}`
      .toLocaleLowerCase()
      .includes(searchable);
  });

  const checkpoints = (twinGraph?.nodes ?? []).map(node => ({
    node,
    card: {
      entityType: 'twin_checkpoint',
      entityId: node.id,
      title: `${node.code} · ${node.title}`,
      subtitle:
        node.contextBudgetPct > 0
          ? `ctx ${node.contextBudgetPct}% · rev ${node.revision}`
          : `rev ${node.revision}`,
      status: node.status,
      vendorBrand: 'pi',
    } satisfies EntitySource,
  }));
  const taskSources = (tasks.kind === 'ready' ? tasks.records : []).map(
    (task): EntitySource => {
      const priority: readonly [string, string] = TASK_PRIORITY_LABELS[
        task.priority
      ] ?? [task.priority, task.priority];
      const status: readonly [string, string] = TASK_STATUS_LABELS[
        task.status
      ] ?? [task.status, task.status];
      return {
        entityType: 'task',
        entityId: task.id,
        title: task.title,
        subtitle: `${task.assigneeName || t(language, '未分配', 'Unassigned')} · ${t(language, ...priority)}`,
        status: t(language, ...status),
        vendorBrand: task.assigneeVendor,
      };
    },
  );
  const meetingSources = (
    meetings.kind === 'ready' ? meetings.records : []
  ).map((meeting): EntitySource => ({
    entityType: 'meeting_decision',
    entityId: meeting.id,
    title: meeting.title,
    subtitle: t(
      language,
      `${meeting.participants.length} 位参会者`,
      `${meeting.participants.length} participants`,
    ),
    status: {
      live: t(language, '进行中', 'Live'),
      ended: t(language, '已记录', 'Recorded'),
      scheduled: t(language, '已安排', 'Scheduled'),
    }[meeting.status],
    vendorBrand: meeting.participants[0]?.vendorBrand,
  }));
  const groups = [
    {label: t(language, '工程任务', 'Engineering Tasks'), cards: taskSources},
    {
      label: t(language, 'Twin 检查点', 'Twin Checkpoints'),
      cards: checkpoints
        .filter(({node}) => node.kind === 'checkpoint' || node.kind === 'gate')
        .map(({card}) => card),
    },
    {label: t(language, '会议记录', 'Meeting Records'), cards: meetingSources},
    {label: t(language, '参考卡片', 'Reference Cards'), cards: QUICK_CARDS},
  ];
  const taskById = new Map(taskSources.map(card => [card.entityId, card]));
  const meetingById = new Map(
    meetingSources.map(card => [card.entityId, card]),
  );
  const syncedEntities =
    activeBoard?.embeddedEntities.map((entity): WhiteboardRenderedEntity => {
      if (entity.entityType === 'adr')
        return {...entity, source: {kind: 'linked', page: 'notes'}};
      if (
        entity.entityType === 'task' ||
        entity.entityType === 'meeting_decision'
      ) {
        const isTask = entity.entityType === 'task';
        const collection = isTask ? tasks : meetings;
        if (collection.kind !== 'ready')
          return {...entity, source: {kind: collection.kind}};
        const linked = (isTask ? taskById : meetingById).get(entity.entityId);
        return linked
          ? {
              ...entity,
              ...linked,
              source: {kind: 'linked', page: isTask ? 'tasks' : 'meetings'},
            }
          : {...entity, source: {kind: 'missing'}};
      }
      const linked =
        entity.entityType === 'twin_checkpoint'
          ? checkpoints.find(
              ({node}) =>
                node.id === entity.entityId || node.code === entity.entityId,
            )?.card
          : undefined;
      return linked
        ? {...entity, ...linked, entityId: entity.entityId}
        : entity;
    }) ?? [];

  return (
    <section
      className="suite-page wb-page"
      data-testid="engineering-whiteboards-view"
    >
      <header className="suite-header wb-header">
        <div className="wb-heading ws-page-title-group">
          <button
            type="button"
            className="ws-back-icon-btn"
            title={
              activeBoard
                ? t(language, '返回白板库', 'Back to Whiteboards')
                : t(language, '返回主对话', 'Back to Master Agent')
            }
            onClick={activeBoard ? () => setActiveBoardId(null) : onBackToChat}
          >
            <CdsIcon name={activeBoard ? 'ArrowLeft' : 'Edit'} size="small" />
          </button>
          <h1 title={activeBoard?.title}>
            {activeBoard?.title ?? t(language, '工程白板', 'Whiteboards')}
          </h1>
        </div>
        <div className="wb-heading-actions">
          <QuickChatToolbarSlot className="wb-quick-ask-slot" />
          {activeBoard && (
            <>
              {saves.status(activeBoard.id) === 'saving' && (
                <span className="wb-save-status" role="status">
                  {t(language, '正在保存…', 'Saving…')}
                </span>
              )}
              {saves.status(activeBoard.id) === 'error' && (
                <button
                  type="button"
                  className="cds-btn is-sm"
                  onClick={() => void saves.flush(activeBoard.id)}
                >
                  {t(language, '保存失败 · 重试', 'Save failed · Retry')}
                </button>
              )}
              {saves.status(activeBoard.id) === 'conflict' && (
                <div className="wb-heading-actions" role="alert">
                  <span className="wb-save-status">
                    {t(
                      language,
                      '同一内容已在别处更新，草稿仍保留。',
                      'This content changed elsewhere. Your draft is kept.',
                    )}
                  </span>
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    onClick={() => {
                      if (
                        window.confirm(
                          t(
                            language,
                            '放弃本地草稿并载入已保存内容？',
                            'Discard this draft and load the saved board?',
                          ),
                        )
                      ) {
                        saves.discardConflictedDraft(activeBoard.id);
                      }
                    }}
                  >
                    {t(language, '载入已保存版本', 'Load saved board')}
                  </button>
                </div>
              )}
              <button
                type="button"
                className="cds-btn is-sm"
                data-testid="board-view-toggle"
                onClick={() => setNative(!native)}
              >
                {native
                  ? t(language, '查看关联事项', 'Linked records')
                  : t(language, '打开手绘画布', 'Open drawing')}
              </button>
              <div className="wb-collaborators">
                {activeBoard.collaborators.map((brand, index) => (
                  <AgentBrandIcon
                    key={`${brand}-${index}`}
                    kernelId={normalizeVendorBrand(brand)}
                    theme={theme}
                    size={19}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      </header>

      {error && (
        <div className="wb-error" role="alert">
          {error === 'load'
            ? t(language, '无法加载白板。', 'Could not load whiteboards.')
            : error === 'create'
              ? t(
                  language,
                  '无法创建白板。',
                  'Could not create the whiteboard.',
                )
              : t(
                  language,
                  '无法删除白板。',
                  'Could not delete the whiteboard.',
                )}
          {error === 'load' && (
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => setReload(value => value + 1)}
            >
              {t(language, '重试', 'Retry')}
            </button>
          )}
        </div>
      )}

      {activeBoard ? (
        native ? (
          <Suspense
            fallback={
              <p role="status">
                {t(language, '正在打开画布…', 'Opening canvas…')}
              </p>
            }
          >
            <FrameworkCanvas
              key={activeBoard.id}
              board={{...activeBoard, embeddedEntities: syncedEntities}}
              theme={theme}
              language={language}
              onSave={json =>
                changeBoard(activeBoard.id, () => ({excalidrawJson: json}))
              }
            />
          </Suspense>
        ) : (
          <EngineeringWhiteboardCanvas
            key={activeBoard.id}
            board={activeBoard}
            entities={syncedEntities}
            onOpenEntity={
              onOpenEntity &&
              ((page, id) => onOpenEntity(activeBoard.id, page, id))
            }
            groups={groups}
            language={language}
            theme={theme}
            onChange={change => changeBoard(activeBoard.id, change)}
          />
        )
      ) : (
        <>
          <div className="suite-subbar wb-library-bar">
            <label className="wb-search">
              <CdsIcon name="Search" size="xs" />
              <input
                type="search"
                aria-label={t(language, '搜索白板', 'Search whiteboards')}
                placeholder={t(language, '搜索白板…', 'Search whiteboards…')}
                value={query}
                onChange={event => setQuery(event.currentTarget.value)}
              />
            </label>
            <button
              type="button"
              className="cds-btn is-sm is-primary"
              data-testid="whiteboard-new-btn"
              disabled={loading || error === 'load'}
              aria-expanded={showCreate}
              onClick={() => setShowCreate(value => !value)}
            >
              <CdsIcon name="Add" size="xs" />
              {t(language, '新建白板', 'New Whiteboard')}
            </button>
          </div>
          {showCreate && (
            <form
              className="suite-subbar wb-create"
              onSubmit={event => {
                event.preventDefault();
                void handleCreate();
              }}
            >
              <input
                autoFocus
                className="suite-input"
                aria-label={t(language, '白板名称', 'Whiteboard title')}
                placeholder={t(language, '白板名称…', 'Whiteboard title…')}
                value={newTitle}
                onChange={event => setNewTitle(event.currentTarget.value)}
              />
              <select
                className="suite-select"
                aria-label={t(language, '白板模板', 'Whiteboard template')}
                value={newTemplate}
                onChange={event =>
                  setNewTemplate(
                    event.currentTarget.value as WhiteboardTemplate,
                  )
                }
              >
                {Object.entries(TEMPLATE_NAMES).map(([id, [zh, en]]) => (
                  <option key={id} value={id}>
                    {t(language, zh, en)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="cds-btn is-sm"
                disabled={creating}
                onClick={() => setShowCreate(false)}
              >
                {t(language, '取消', 'Cancel')}
              </button>
              <button
                type="submit"
                className="cds-btn is-sm is-primary"
                disabled={creating || !newTitle.trim()}
              >
                {t(language, '创建白板', 'Create Board')}
              </button>
            </form>
          )}
          <div className="wb-library">
            {loading ? (
              <p className="wb-empty" role="status">
                {t(language, '正在加载白板…', 'Loading whiteboards…')}
              </p>
            ) : !filteredBoards.length && error !== 'load' ? (
              <p className="wb-empty">
                {query.trim()
                  ? t(language, '没有匹配的白板。', 'No matching whiteboards.')
                  : t(
                      language,
                      '新建白板，开始整理方案。',
                      'Create a whiteboard to organize your work.',
                    )}
              </p>
            ) : (
              <div className="wb-board-grid">
                {filteredBoards.map(board => (
                  <article key={board.id} className="suite-card wb-board-card">
                    <button
                      type="button"
                      className="wb-board-open"
                      onClick={() => setActiveBoardId(board.id)}
                    >
                      <WhiteboardPreview board={board} />
                      <span className="wb-board-meta">
                        <strong>{board.title}</strong>
                        {saves.status(board.id) && (
                          <span role="status">
                            {saves.status(board.id) === 'saving'
                              ? t(language, '正在保存…', 'Saving…')
                              : t(
                                  language,
                                  '有未保存的更改',
                                  'Unsaved changes',
                                )}
                          </span>
                        )}
                        <span className="wb-board-foot-row">
                          <span className="wb-board-foot-meta">
                            <span
                              className="ws-entity-swatch"
                              aria-hidden="true"
                            />
                            <span>
                              {t(
                                language,
                                ...(TEMPLATE_NAMES[board.template] ??
                                  TEMPLATE_NAMES.blank),
                              )}{' '}
                              ·{' '}
                              {t(
                                language,
                                `${board.elements.length + board.embeddedEntities.length} 项`,
                                `${board.elements.length + board.embeddedEntities.length} items`,
                              )}
                            </span>
                          </span>
                          <span className="wb-board-foot-agents">
                            {(board.collaborators.length > 0
                              ? board.collaborators.slice(0, 2)
                              : (['codex'] as const)
                            ).map((brand, idx) => (
                              <span
                                key={`${brand}-${idx}`}
                                className="ws-agent-circle-avatar is-xs"
                              >
                                <AgentBrandIcon
                                  kernelId={normalizeVendorBrand(brand)}
                                  theme={theme}
                                  size={12}
                                />
                              </span>
                            ))}
                          </span>
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm wb-delete-board"
                      aria-label={t(
                        language,
                        `删除白板 ${board.title}`,
                        `Delete ${board.title}`,
                      )}
                      disabled={Boolean(deletingId || saves.status(board.id))}
                      onClick={() => void handleDelete(board)}
                    >
                      <CdsIcon name="Trash" size="xs" />
                    </button>
                  </article>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
