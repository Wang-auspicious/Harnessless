import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import type {
  EngineeringTaskPriority,
  EngineeringTaskProject,
  EngineeringTaskRecord,
  EngineeringTaskStatus,
} from '../../../../src/shared/workspace-suite-types.ts';
import {taskReceiptVendor} from '../../../../src/shared/workspace-suite-types.ts';
import {useInlineCreateForm} from './use-inline-create-form.ts';
import {
  createTask,
  deleteTask,
  dispatchTask,
  fetchTaskArtifact,
  fetchTasks,
  updateTask,
  saveTaskContext,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './engineering-tasks.css';

export interface EngineeringTasksViewProps {
  readonly onQuickChatRecordChange?: (
    record: {readonly id: string; readonly title: string} | null,
  ) => void;
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onBackToChat: () => void;
  readonly activeSessionId?: string | null;
  readonly taskId?: string;
  readonly onOpenMeeting?: (id: string) => void;
}

const STATUS_COLS: readonly {
  readonly id: EngineeringTaskStatus;
  readonly zh: string;
  readonly en: string;
}[] = [
  {id: 'open', zh: '待办', en: 'Open'},
  {id: 'blocked', zh: '阻塞', en: 'Blocked'},
  {id: 'in_review', zh: '评审中', en: 'In Review'},
  {id: 'done', zh: '已完成', en: 'Done'},
];

const PRIORITY_LABELS = {
  urgent: ['紧急', 'Urgent'],
  high: ['高', 'High'],
  medium: ['中', 'Medium'],
  low: ['低', 'Low'],
} satisfies Record<EngineeringTaskPriority, readonly [string, string]>;

const DISPATCH_LABELS = {
  idle: ['', ''],
  historical_unverified: [
    '历史派工 · 未验证',
    'Historical dispatch · unverified',
  ],
  queued: ['已排队', 'Queued'],
  running: ['执行中', 'Running'],
  failed: ['派工失败', 'Dispatch failed'],
  verified: ['已验证', 'Verified'],
} satisfies Record<
  EngineeringTaskRecord['dispatchStatus'],
  readonly [string, string]
>;

function isDispatchActive(task: EngineeringTaskRecord): boolean {
  return task.dispatchStatus === 'queued' || task.dispatchStatus === 'running';
}

export function EngineeringTasksView({
  language,
  theme,
  onBackToChat,
  activeSessionId,
  taskId,
  onOpenMeeting,
  onQuickChatRecordChange,
}: EngineeringTasksViewProps): ReactElement {
  const [tasks, setTasks] = useState<EngineeringTaskRecord[]>([]);
  const [projects, setProjects] = useState<EngineeringTaskProject[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [tableTaskId, setTableTaskId] = useState<string | null>(null);
  const selectedTaskId = tableTaskId ?? (showAll ? undefined : taskId);
  const quickChatTask = tasks.find(task => task.id === selectedTaskId);
  useEffect(() => {
    onQuickChatRecordChange?.(quickChatTask ?? null);
    return () => onQuickChatRecordChange?.(null);
  }, [onQuickChatRecordChange, quickChatTask]);
  const [viewMode, setViewMode] = useState<'kanban' | 'table' | 'list'>(
    'kanban',
  );
  const [statusFilter, setStatusFilter] = useState<
    'all' | EngineeringTaskStatus
  >('all');
  const createForm = useInlineCreateForm();
  const [newTitle, setNewTitle] = useState('');
  const activeRequests = useRef(new Set<string>());
  const statusFocus = useRef<HTMLSelectElement | null>(null);
  useLayoutEffect(() => {
    const previous = statusFocus.current;
    statusFocus.current = null;
    if (
      previous &&
      !previous.isConnected &&
      document.activeElement === document.body
    ) {
      document.getElementById(previous.id)?.focus();
    }
  }, [tasks]);
  const [drafts, setDrafts] = useState<
    Record<string, {sessionId: string; paths: string}>
  >({});
  const [dispatchErrors, setDispatchErrors] = useState<Record<string, string>>(
    {},
  );
  const [artifact, setArtifact] = useState<
    (Awaited<ReturnType<typeof fetchTaskArtifact>> & {taskId: string}) | null
  >(null);

  const loadTasks = useCallback(async (): Promise<void> => {
    const res = await fetchTasks();
    setTasks(prev => {
      const prior = new Map(prev.map(task => [task.id, task]));
      return res.tasks.map(task => {
        const previous = prior.get(task.id);
        return previous && previous.updatedAt > task.updatedAt
          ? previous
          : task;
      });
    });
    setProjects(res.projects);
  }, []);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);
  const polling = tasks.some(isDispatchActive);
  useEffect(() => {
    if (!polling) return;
    const timer = window.setInterval(() => {
      void loadTasks().catch(() => {});
    }, 750);
    return () => window.clearInterval(timer);
  }, [loadTasks, polling]);

  const filtered = useMemo(
    () =>
      statusFilter === 'all'
        ? tasks
        : tasks.filter(tk => tk.status === statusFilter),
    [tasks, statusFilter],
  );

  const handleCreate = async (): Promise<void> => {
    const clean = newTitle.trim();
    if (!clean) return;
    await createForm.submit(async () => {
      const res = await createTask({title: clean, sessionId: activeSessionId});
      setTasks(prev => [
        res.task,
        ...prev.filter(task => task.id !== res.task.id),
      ]);
      setNewTitle('');
    });
  };

  const handleStatusChange = async (
    taskId: string,
    status: EngineeringTaskStatus,
    control: HTMLSelectElement,
  ): Promise<void> => {
    const res = await updateTask(taskId, {status});
    if (document.activeElement === control) {
      statusFocus.current = control;
    }
    setTasks(prev => prev.map(tk => (tk.id === taskId ? res.task : tk)));
  };

  const getDraft = (task: EngineeringTaskRecord) =>
    drafts[task.id] ?? {
      sessionId:
        projects.find(project => project.sessionId === task.sessionId)
          ?.sessionId ??
        projects.find(project => project.path === task.repoPath)?.sessionId ??
        '',
      paths: (task.authorizedPaths.length
        ? task.authorizedPaths
        : task.proposedPaths
      ).join(', '),
    };

  const handleDispatch = async (task: EngineeringTaskRecord): Promise<void> => {
    const project = projects.find(
      project => project.sessionId === task.sessionId,
    );
    const fileScope = task.authorizedPaths.length
      ? task.authorizedPaths
      : task.proposedPaths;
    if (
      !task.sessionId ||
      !fileScope.length ||
      activeRequests.current.has(task.id) ||
      isDispatchActive(task)
    )
      return;
    activeRequests.current.add(task.id);
    setDispatchErrors(prev => ({...prev, [task.id]: ''}));
    setTasks(prev =>
      prev.map(item =>
        item.id === task.id
          ? {...item, dispatchStatus: 'queued', dispatchOutput: ''}
          : item,
      ),
    );
    try {
      const res = await dispatchTask(task.id, {
        expectedRunId: task.dispatchRun?.id ?? null,
        sessionId: task.sessionId,
        repoId: project?.repoId,
        fileScope,
        language,
      });
      setTasks(prev =>
        prev.map(item =>
          item.id === task.id && res.task.updatedAt >= item.updatedAt
            ? res.task
            : item,
        ),
      );
    } catch (error) {
      setDispatchErrors(prev => ({
        ...prev,
        [task.id]: error instanceof Error ? error.message : String(error),
      }));
      setTasks(prev =>
        prev.map(item =>
          item.id === task.id && item.dispatchRun?.id === task.dispatchRun?.id
            ? task
            : item,
        ),
      );
      await loadTasks().catch(() => {});
    } finally {
      activeRequests.current.delete(task.id);
    }
  };

  const handleArtifact = async (taskId: string): Promise<void> => {
    if (artifact?.taskId === taskId) {
      setArtifact(null);
      return;
    }
    try {
      const result = await fetchTaskArtifact(taskId);
      setDispatchErrors(prev => ({...prev, [taskId]: ''}));
      setArtifact({...result, taskId});
    } catch (error) {
      setDispatchErrors(prev => ({
        ...prev,
        [taskId]: error instanceof Error ? error.message : String(error),
      }));
    }
  };

  const handleDelete = async (taskId: string): Promise<void> => {
    const result = await deleteTask(taskId);
    if (result.deleted) setTasks(prev => prev.filter(tk => tk.id !== taskId));
    else await loadTasks();
  };

  const renderTaskSource = (
    task: EngineeringTaskRecord,
  ): ReactElement | string =>
    task.linkedEntityType === 'meeting' &&
    task.linkedEntityId &&
    onOpenMeeting ? (
      <button
        type="button"
        className="cds-btn is-sm"
        data-testid="task-source-meeting"
        onClick={() => onOpenMeeting(task.linkedEntityId!)}
      >
        {task.linkedEntityLabel || t(language, '来源会议', 'Source meeting')}
      </button>
    ) : (
      task.linkedEntityLabel || task.repoLabel
    );

  const renderStatus = (task: EngineeringTaskRecord): ReactElement => (
    <select
      id={`engineering-task-status-${task.id}`}
      className="suite-select task-status-select"
      aria-label={t(
        language,
        `更改「${task.title}」的状态`,
        `Change status for ${task.title}`,
      )}
      data-testid={`task-status-${task.id}`}
      value={task.status}
      onChange={event =>
        void handleStatusChange(
          task.id,
          event.target.value as EngineeringTaskStatus,
          event.currentTarget,
        )
      }
    >
      {STATUS_COLS.map(({id, zh, en}) => (
        <option key={id} value={id}>
          {t(language, zh, en)}
        </option>
      ))}
    </select>
  );

  const renderPriority = (priority: EngineeringTaskPriority): ReactElement => (
    <span className="suite-pill task-priority" data-priority={priority}>
      {t(language, ...PRIORITY_LABELS[priority])}
    </span>
  );

  const closeDrawer = () => {
    setShowAll(true);
    setTableTaskId(null);
    setArtifact(null);
    window.requestAnimationFrame(() =>
      document.getElementById('task-title-' + selectedTaskId)?.focus(),
    );
  };
  const drawerClose = useRef<HTMLButtonElement>(null);
  const drawerTaskId = quickChatTask?.id;
  useEffect(() => {
    if (drawerTaskId) drawerClose.current?.focus();
  }, [drawerTaskId]);

  const renderBadges = (task: EngineeringTaskRecord) => (
    <div className="engineering-task-badges">
      <span className="suite-pill">
        {task.repoPath ? task.repoLabel : t(language, '待绑定工程', 'Unbound')}
      </span>
      <span className="suite-pill">
        {task.authorizedPaths.length || task.proposedPaths.length}{' '}
        {t(language, '个文件', 'files')}
      </span>
      <span className="suite-pill">
        {task.linkedEntityLabel || t(language, '手动创建', 'Manual')}
      </span>
    </div>
  );
  const statusPill = (task: EngineeringTaskRecord) => {
    const status = STATUS_COLS.find(item => item.id === task.status)!;
    return (
      <span className="suite-pill" aria-live="polite">
        {task.dispatchStatus === 'idle' || task.dispatchStatus === 'verified'
          ? t(language, status.zh, status.en)
          : t(language, ...DISPATCH_LABELS[task.dispatchStatus])}
      </span>
    );
  };
  const openArtifact = (task: EngineeringTaskRecord) => {
    setTableTaskId(task.id);
    void handleArtifact(task.id);
  };
  const renderAction = (task: EngineeringTaskRecord) => {
    if (task.dispatchStatus === 'verified') {
      return (
        <button
          type="button"
          className="cds-btn is-sm"
          data-testid={`task-artifact-${task.id}`}
          onClick={() => openArtifact(task)}
        >
          {t(language, '查看产物', 'View artifact')}
        </button>
      );
    }
    const needsConsent =
      !task.authorizedPaths.length && task.proposedPaths.length > 0;
    const consentText = t(language, '授权并派发', 'Authorize and dispatch');
    const scopeLabel = [task.repoLabel, ...task.proposedPaths].join(' · ');
    return (
      <span className="engineering-task-dispatch">
        <button
          type="button"
          className="cds-btn is-sm is-primary"
          disabled={isDispatchActive(task)}
          data-testid={`task-dispatch-${task.id}`}
          aria-label={needsConsent ? consentText + ' ' + scopeLabel : undefined}
          onClick={() =>
            task.sessionId && (needsConsent || task.authorizedPaths.length)
              ? void handleDispatch(task)
              : setTableTaskId(task.id)
          }
        >
          {needsConsent
            ? consentText
            : task.dispatchStatus === 'failed'
              ? t(language, '重新派工', 'Retry')
              : t(language, '派发执行', 'Dispatch')}
        </button>
        {needsConsent && (
          <span className="engineering-task-scope-tip">{scopeLabel}</span>
        )}
      </span>
    );
  };
  const renderAssignee = (task: EngineeringTaskRecord) => {
    const actual =
      task.dispatchStatus === 'verified' ? task.dispatchRun?.modelLabel : null;
    const vendor = actual ? taskReceiptVendor(actual) : task.assigneeVendor;
    const name =
      actual ||
      (task.assigneeName === 'Unassigned'
        ? t(language, '未分配', 'Unassigned')
        : task.assigneeName);
    return (
      <span className="engineering-task-assignee">
        {vendor !== 'unassigned' &&
          (actual || task.assigneeName !== 'Unassigned') && (
            <AgentBrandIcon
              kernelId={normalizeVendorBrand(vendor)}
              theme={theme}
              size={16}
            />
          )}
        {name}
      </span>
    );
  };
  const renderTaskCard = (task: EngineeringTaskRecord) => (
    <article
      key={task.id}
      className="suite-card engineering-task-card"
      data-testid={`task-card-${task.id}`}
      onClick={event => {
        if (!(event.target as HTMLElement).closest('button'))
          setTableTaskId(task.id);
      }}
    >
      <div className="engineering-task-heading">
        <button
          id={'task-title-' + task.id}
          className="engineering-task-title"
          onClick={() => setTableTaskId(task.id)}
        >
          {task.title}
        </button>
        {renderPriority(task.priority)}
      </div>
      {task.description && (
        <p className="engineering-task-summary">
          {task.description.split('\n')[0]}
        </p>
      )}
      {renderAssignee(task)}
      {renderBadges(task)}
      <div className="engineering-task-actions">
        {statusPill(task)}
        {renderAction(task)}
      </div>
      {dispatchErrors[task.id] && (
        <span role="alert">{dispatchErrors[task.id]}</span>
      )}
    </article>
  );

  const renderDrawer = (task: EngineeringTaskRecord) => {
    const draft = getDraft(task);
    const paths = task.authorizedPaths.length
      ? task.authorizedPaths
      : task.proposedPaths;
    const locked = isDispatchActive(task) || task.dispatchStatus === 'verified';
    const save = async () => {
      try {
        const result = await saveTaskContext(
          task.id,
          draft.sessionId,
          draft.paths
            .split(',')
            .map(path => path.trim())
            .filter(Boolean),
        );
        setTasks(prev =>
          prev.map(tk => (tk.id === task.id ? result.task : tk)),
        );
        setDispatchErrors(prev => ({...prev, [task.id]: ''}));
      } catch (error) {
        setDispatchErrors(prev => ({...prev, [task.id]: String(error)}));
      }
    };
    return (
      <aside
        className="engineering-task-drawer"
        data-testid="task-detail-drawer"
        aria-label={t(language, '任务详情', 'Task details')}
        onKeyDown={event => {
          if (event.key === 'Escape') closeDrawer();
        }}
      >
        <div className="engineering-task-heading">
          <strong>{t(language, '任务详情', 'Task details')}</strong>
          <button
            ref={drawerClose}
            className="cds-btn is-sm"
            onClick={closeDrawer}
            aria-label={t(language, '关闭任务详情', 'Close task details')}
          >
            ×
          </button>
        </div>
        <h2>{task.title}</h2>
        {task.description && <p>{task.description}</p>}
        {renderBadges(task)}
        {task.linkedEntityType === 'meeting' && renderTaskSource(task)}
        {renderStatus(task)}
        <div>
          <strong>
            {task.authorizedPaths.length
              ? t(language, '已授权文件', 'Authorized files')
              : t(language, '建议文件域', 'Suggested files')}
          </strong>
          {paths.length ? (
            <ul>
              {paths.map(path => (
                <li key={path}>
                  <code>{path}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t(language, '尚未确定文件范围', 'File scope is unresolved')}</p>
          )}
        </div>
        <div>
          <strong>{t(language, '验证命令', 'Verification command')}</strong>
          <p>
            <code>{task.verifyCommand || '—'}</code>
          </p>
        </div>
        {!locked && (
          <details data-testid="task-advanced">
            <summary>{t(language, '高级覆盖', 'Advanced overrides')}</summary>
            <label>
              {t(language, '工程项目', 'Engineering project')}
              <select
                className="suite-select"
                data-testid={`task-project-${task.id}`}
                value={draft.sessionId}
                onChange={e =>
                  setDrafts(prev => ({
                    ...prev,
                    [task.id]: {sessionId: e.target.value, paths: ''},
                  }))
                }
              >
                <option value="">
                  {t(language, '选择工程项目', 'Select project')}
                </option>
                {projects.map(project => (
                  <option key={project.sessionId} value={project.sessionId}>
                    {project.title} · {project.path}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t(
                language,
                '允许修改的文件（逗号分隔）',
                'Authorized files (comma separated)',
              )}
              <input
                className="suite-input"
                data-testid={`task-scope-${task.id}`}
                value={draft.paths}
                onChange={e =>
                  setDrafts(prev => ({
                    ...prev,
                    [task.id]: {...draft, paths: e.target.value},
                  }))
                }
              />
            </label>
            <button
              className="cds-btn is-sm"
              disabled={!draft.sessionId}
              onClick={() => void save()}
            >
              {t(language, '保存文件授权', 'Save file authorization')}
            </button>
          </details>
        )}
        {!locked && (
          <button
            className="cds-btn is-primary"
            disabled={!task.sessionId || !paths.length}
            onClick={() => void handleDispatch(task)}
          >
            {task.authorizedPaths.length
              ? t(language, '派发执行', 'Dispatch')
              : t(
                  language,
                  '授权上述文件并派发',
                  'Authorize listed files and dispatch',
                )}
          </button>
        )}
        {task.dispatchStatus !== 'idle' && (
          <span className="suite-pill">
            {t(language, ...DISPATCH_LABELS[task.dispatchStatus])}
          </span>
        )}
        {task.dispatchOutput && <p>{task.dispatchOutput}</p>}
        {dispatchErrors[task.id] && (
          <p role="alert">{dispatchErrors[task.id]}</p>
        )}
        {task.dispatchStatus === 'verified' && renderAction(task)}
        {artifact?.taskId === task.id && artifact.run.artifact && (
          <div data-testid={`task-artifact-detail-${task.id}`}>
            <p>{artifact.run.artifact.branch}</p>
            <code>{artifact.run.artifact.commitSha}</code>
            <p>{artifact.run.artifact.changedFiles.join(', ')}</p>
            <code>{artifact.run.artifact.verification.command}</code>
            <p>{artifact.run.modelLabel}</p>
            <pre>{artifact.run.artifact.verification.output}</pre>
            <pre>{artifact.patch}</pre>
          </div>
        )}
        <button
          className="cds-btn is-sm"
          disabled={isDispatchActive(task)}
          onClick={() => {
            void handleDelete(task.id);
            closeDrawer();
          }}
        >
          {t(language, '删除任务', 'Delete task')}
        </button>
      </aside>
    );
  };

  return (
    <section className="suite-page" data-testid="engineering-tasks-view">
      <header className="suite-header">
        <div style={{display: 'flex', alignItems: 'center', gap: 10}}>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={onBackToChat}
          >
            <CdsIcon name="ArrowLeft" size="xs" />
            <span>{t(language, '主对话', 'Agents')}</span>
          </button>
          <strong style={{fontSize: 15}}>
            {t(language, '工程任务看板', 'Engineering Tasks')}
          </strong>
        </div>

        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          <QuickChatToolbarSlot />
          <div style={{display: 'flex', gap: 3}}>
            {(
              [
                ['kanban', t(language, '看板', 'Kanban')],
                ['table', t(language, '表格', 'Table')],
                ['list', t(language, '列表', 'List')],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                className={`suite-tab-btn ${viewMode === m ? 'is-active' : ''}`}
                onClick={() => setViewMode(m)}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            data-testid="tasks-new-btn"
            ref={createForm.triggerRef}
            aria-expanded={createForm.open}
            disabled={createForm.pending}
            onClick={createForm.toggle}
          >
            + {t(language, '新建任务', 'New Task')}
          </button>
        </div>
      </header>

      <div className="suite-subbar">
        <div style={{display: 'flex', gap: 4, flexWrap: 'wrap'}}>
          <button
            type="button"
            className={`suite-tab-btn ${statusFilter === 'all' ? 'is-active' : ''}`}
            onClick={() => setStatusFilter('all')}
          >
            {t(language, '全部', 'All')} ({tasks.length})
          </button>
          {STATUS_COLS.map(c => (
            <button
              key={c.id}
              type="button"
              className={`suite-tab-btn ${statusFilter === c.id ? 'is-active' : ''}`}
              onClick={() => setStatusFilter(c.id)}
            >
              {language === 'zh-CN' ? c.zh : c.en} (
              {tasks.filter(tk => tk.status === c.id).length})
            </button>
          ))}
        </div>
      </div>

      {createForm.open ? (
        <form
          data-testid="tasks-create-form"
          onSubmit={event => {
            event.preventDefault();
            void handleCreate();
          }}
          onKeyDown={createForm.onKeyDown}
          onCompositionStart={createForm.onCompositionStart}
          onCompositionEnd={createForm.onCompositionEnd}
          style={{
            padding: '12px 20px',
            borderBottom: '1px solid var(--cds-hairline)',
            background: 'var(--cds-surface-0)',
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <input
            ref={createForm.titleRef}
            type="text"
            className="suite-input"
            placeholder={t(language, '任务标题…', 'Task title…')}
            value={newTitle}
            onChange={e => setNewTitle(e.target.value)}
            style={{flex: '1 1 240px'}}
          />
          <button
            type="button"
            className="cds-btn is-sm"
            disabled={createForm.pending}
            onClick={createForm.cancel}
          >
            {t(language, '取消', 'Cancel')}
          </button>
          <button
            type="submit"
            className="cds-btn is-sm is-primary"
            disabled={!newTitle.trim() || createForm.pending}
          >
            {t(language, '创建任务', 'Create')}
          </button>
          {createForm.error ? <div role="alert">{createForm.error}</div> : null}
        </form>
      ) : null}

      <div className="engineering-task-layout">
        <div className="suite-body engineering-task-body">
          {taskId && !showAll && quickChatTask ? (
            renderTaskCard(quickChatTask)
          ) : viewMode === 'kanban' ? (
            <div className="engineering-task-board">
              {STATUS_COLS.map(col => {
                const colTasks = filtered.filter(tk => tk.status === col.id);
                return (
                  <div
                    key={col.id}
                    style={{display: 'flex', flexDirection: 'column', gap: 10}}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '0 4px',
                      }}
                    >
                      <strong style={{fontSize: 12.5}}>
                        {language === 'zh-CN' ? col.zh : col.en}
                      </strong>
                      <span className="suite-pill">{colTasks.length}</span>
                    </div>
                    {colTasks.map(renderTaskCard)}
                  </div>
                );
              })}
            </div>
          ) : viewMode === 'table' ? (
            <div className="suite-card engineering-task-table">
              <table className="suite-table">
                <thead>
                  <tr>
                    <th>{t(language, '任务', 'Task')}</th>
                    <th>{t(language, '状态', 'Status')}</th>
                    <th>{t(language, '优先级', 'Priority')}</th>
                    <th>{t(language, '执行者', 'Assigned Agent')}</th>
                    <th>{t(language, '关联实体', 'Linked')}</th>
                    <th>{t(language, '操作', 'Action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(tk => (
                    <tr key={tk.id}>
                      <td>
                        <div style={{fontWeight: 600}}>{tk.title}</div>
                        <p className="engineering-task-summary">
                          {tk.description.split('\n')[0]}
                        </p>
                      </td>
                      <td>{statusPill(tk)}</td>
                      <td>{renderPriority(tk.priority)}</td>
                      <td>{renderAssignee(tk)}</td>
                      <td>{renderBadges(tk)}</td>
                      <td>
                        <button
                          type="button"
                          className="cds-btn is-sm is-primary"
                          onClick={() => setTableTaskId(tk.id)}
                        >
                          {t(language, '打开任务', 'Open task')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="engineering-task-list">
              {filtered.map(renderTaskCard)}
            </div>
          )}
        </div>
        {quickChatTask && renderDrawer(quickChatTask)}
      </div>
    </section>
  );
}
