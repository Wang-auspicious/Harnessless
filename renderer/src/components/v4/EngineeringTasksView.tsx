import {
  useCallback,
  useEffect,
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
  VendorBrandId,
} from '../../../../src/shared/workspace-suite-types.ts';
import {useInlineCreateForm} from './use-inline-create-form.ts';
import {
  createTask,
  deleteTask,
  dispatchTask,
  fetchTaskArtifact,
  fetchTasks,
  updateTask,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface EngineeringTasksViewProps {
  readonly onQuickChatRecordChange?: (
    record: {readonly id: string; readonly title: string} | null,
  ) => void;
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onBackToChat: () => void;
  readonly taskId?: string;
  readonly onOpenMeeting?: (id: string) => void;
}

const STATUS_COLS: readonly {
  readonly id: EngineeringTaskStatus;
  readonly zh: string;
  readonly en: string;
}[] = [
  {id: 'open', zh: '待办 Open', en: 'Open'},
  {id: 'blocked', zh: '阻塞 Blocked', en: 'Blocked'},
  {id: 'in_review', zh: '评审中 In Review', en: 'In Review'},
  {id: 'done', zh: '已完成 Done', en: 'Done'},
];

const VENDOR_ASSIGNEES: readonly {
  readonly vendor: VendorBrandId;
  readonly name: string;
}[] = [
  {vendor: 'codex', name: 'OpenAI Codex'},
  {vendor: 'anthropic', name: 'Claude Architect'},
  {vendor: 'claude-code', name: 'Claude Code'},
  {vendor: 'deepseek', name: 'Pi · DeepSeek'},
  {vendor: 'gemini', name: 'Gemini QA'},
  {vendor: 'opencode', name: 'OpenCode Steward'},
];

function priorityPill(p: EngineeringTaskPriority): string {
  if (p === 'urgent') return 'suite-pill is-danger';
  if (p === 'high') return 'suite-pill is-warn';
  if (p === 'medium') return 'suite-pill is-info';
  return 'suite-pill';
}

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
  const [newDesc, setNewDesc] = useState('');
  const [newPriority, setNewPriority] =
    useState<EngineeringTaskPriority>('high');
  const [newVendor, setNewVendor] = useState<VendorBrandId>('codex');
  const activeRequests = useRef(new Set<string>());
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
      const assignee = VENDOR_ASSIGNEES.find(v => v.vendor === newVendor)!;
      const res = await createTask({
        title: clean,
        description: newDesc.trim(),
        priority: newPriority,
        assigneeVendor: assignee.vendor,
        assigneeName: assignee.name,
        status: 'open',
        dueLabel: 'Today',
      });
      setTasks(prev => [
        res.task,
        ...prev.filter(task => task.id !== res.task.id),
      ]);
      setNewTitle('');
      setNewDesc('');
    });
  };

  const handleStatusChange = async (
    taskId: string,
    status: EngineeringTaskStatus,
  ): Promise<void> => {
    const res = await updateTask(taskId, {status});
    setTasks(prev => prev.map(tk => (tk.id === taskId ? res.task : tk)));
  };

  const getDraft = (task: EngineeringTaskRecord) =>
    drafts[task.id] ?? {
      sessionId: task.sessionId ?? '',
      paths: task.dispatchRun?.fileScope.join(', ') ?? '',
    };

  const handleDispatch = async (task: EngineeringTaskRecord): Promise<void> => {
    const draft = getDraft(task);
    const project = projects.find(
      project => project.sessionId === draft.sessionId,
    );
    const fileScope = draft.paths
      .split(',')
      .map(path => path.trim())
      .filter(Boolean);
    if (
      !project ||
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
        sessionId: project.sessionId,
        repoId: project.repoId,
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

  const renderTaskCard = (tk: EngineeringTaskRecord): ReactElement => {
    const draft = getDraft(tk);
    const project = projects.find(
      project => project.sessionId === draft.sessionId,
    );
    const active = isDispatchActive(tk);
    const verified = tk.dispatchStatus === 'verified';
    return (
      <div
        key={tk.id}
        className="suite-card"
        data-testid={`task-card-${tk.id}`}
        style={{
          padding: '12px 13px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 8,
          }}
        >
          <div style={{fontSize: 12.8, fontWeight: 600, lineHeight: 1.35}}>
            {tk.title}
          </div>
          <span className={priorityPill(tk.priority)}>{tk.priority}</span>
        </div>

        {tk.description ? (
          <div
            style={{
              fontSize: 11.8,
              color: 'var(--cds-ink-secondary)',
              lineHeight: 1.45,
            }}
          >
            {tk.description}
          </div>
        ) : null}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            flexWrap: 'wrap',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11.5,
            }}
          >
            <AgentBrandIcon
              kernelId={normalizeVendorBrand(tk.assigneeVendor)}
              theme={theme}
              size={15}
            />
            <span>{tk.assigneeName}</span>
          </span>
          {tk.linkedEntityLabel || tk.linkedEntityId
            ? renderTaskSource(tk)
            : null}
        </div>

        {tk.dispatchStatus !== 'idle' ? (
          <div
            aria-live="polite"
            className="suite-pill"
            data-testid={`task-dispatch-status-${tk.id}`}
          >
            {t(language, ...DISPATCH_LABELS[tk.dispatchStatus])}
          </div>
        ) : null}

        {tk.dispatchOutput ? (
          <div
            style={{
              padding: '7px 9px',
              borderRadius: 8,
              background: 'var(--cds-surface-0)',
              border: '1px solid var(--cds-hairline)',
              fontSize: 11,
              color: 'var(--cds-ink-secondary)',
              lineHeight: 1.45,
            }}
          >
            {tk.dispatchOutput}
          </div>
        ) : null}

        {dispatchErrors[tk.id] ? (
          <div role="alert">{dispatchErrors[tk.id]}</div>
        ) : null}

        {verified ? (
          <div>
            <button
              type="button"
              className="cds-btn is-sm"
              data-testid={`task-artifact-${tk.id}`}
              onClick={() => void handleArtifact(tk.id)}
            >
              {artifact?.taskId === tk.id
                ? t(language, '收起产物', 'Hide artifact')
                : t(language, '查看验证产物', 'View verified artifact')}
            </button>
            {artifact?.taskId === tk.id && artifact.run.artifact ? (
              <div data-testid={`task-artifact-detail-${tk.id}`}>
                <div>
                  <code>{artifact.run.artifact.branch}</code>
                </div>
                <div style={{overflowWrap: 'anywhere'}}>
                  <code>{artifact.run.artifact.commitSha}</code>
                </div>
                <div>{artifact.run.artifact.changedFiles.join(', ')}</div>
                <div>
                  <code>{artifact.run.artifact.verification.command}</code>
                </div>
                {artifact.run.modelLabel && (
                  <div>{artifact.run.modelLabel}</div>
                )}
                {artifact.run.artifact.verification.output && (
                  <details>
                    <summary>
                      {t(language, '验证输出', 'Verification output')}
                    </summary>
                    <pre style={{overflow: 'auto', maxHeight: 150}}>
                      {artifact.run.artifact.verification.output}
                    </pre>
                  </details>
                )}
                <pre style={{overflow: 'auto', maxHeight: 260}}>
                  {artifact.patch}
                </pre>
              </div>
            ) : null}
          </div>
        ) : (
          <div style={{display: 'grid', gap: 6}}>
            {!tk.sessionId ? (
              <select
                className="suite-select"
                value={draft.sessionId}
                disabled={active}
                data-testid={`task-project-${tk.id}`}
                aria-label={t(language, '工程项目', 'Engineering project')}
                onChange={event =>
                  setDrafts(prev => ({
                    ...prev,
                    [tk.id]: {...draft, sessionId: event.target.value},
                  }))
                }
              >
                <option value="">
                  {t(language, '选择工程项目', 'Select an engineering project')}
                </option>
                {projects.map(option => (
                  <option key={option.sessionId} value={option.sessionId}>
                    {option.title} · {option.path}
                  </option>
                ))}
              </select>
            ) : (
              <div>
                {project?.path ??
                  t(
                    language,
                    '绑定的工程项目不可用',
                    'The linked engineering project is unavailable',
                  )}
              </div>
            )}
            <input
              className="suite-input"
              value={draft.paths}
              disabled={active}
              data-testid={`task-scope-${tk.id}`}
              aria-label={t(language, '允许修改的文件', 'Authorized files')}
              placeholder={t(
                language,
                '仓库相对路径，以逗号分隔',
                'Repo-relative files, comma separated',
              )}
              onChange={event =>
                setDrafts(prev => ({
                  ...prev,
                  [tk.id]: {...draft, paths: event.target.value},
                }))
              }
            />
          </div>
        )}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            marginTop: 2,
          }}
        >
          <select
            className="suite-select"
            value={tk.status}
            onChange={e =>
              void handleStatusChange(
                tk.id,
                e.target.value as EngineeringTaskStatus,
              )
            }
            style={{height: 26, padding: '0 6px', fontSize: 11}}
          >
            {STATUS_COLS.map(c => (
              <option key={c.id} value={c.id}>
                {language === 'zh-CN' ? c.zh : c.en}
              </option>
            ))}
          </select>

          <div style={{display: 'flex', gap: 5}}>
            {!verified && (
              <button
                type="button"
                className="cds-btn is-sm is-primary"
                style={{height: 26, padding: '0 9px', fontSize: 11}}
                disabled={active || !project || !draft.paths.trim()}
                data-testid={`task-dispatch-${tk.id}`}
                onClick={() => void handleDispatch(tk)}
              >
                {tk.dispatchStatus === 'failed'
                  ? t(language, '重新派工', 'Retry')
                  : t(language, '派发执行', 'Dispatch')}
              </button>
            )}
            <button
              type="button"
              className="cds-btn is-sm"
              style={{height: 26, padding: '0 7px', fontSize: 11}}
              disabled={active}
              onClick={() => void handleDelete(tk.id)}
            >
              ×
            </button>
          </div>
        </div>
      </div>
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
            {t(language, '工程任务看板 Tasks', 'Engineering Tasks')}
          </strong>
        </div>

        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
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
          <input
            type="text"
            className="suite-input"
            placeholder={t(
              language,
              '技术说明（可选）',
              'Technical notes (optional)',
            )}
            value={newDesc}
            onChange={e => setNewDesc(e.target.value)}
            style={{flex: '1 1 220px'}}
          />
          <select
            className="suite-select"
            value={newPriority}
            onChange={e =>
              setNewPriority(e.target.value as EngineeringTaskPriority)
            }
          >
            <option value="urgent">Urgent</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
          <select
            className="suite-select"
            value={newVendor}
            onChange={e => setNewVendor(e.target.value as VendorBrandId)}
          >
            {VENDOR_ASSIGNEES.map(v => (
              <option key={v.vendor} value={v.vendor}>
                {v.name}
              </option>
            ))}
          </select>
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

      <div className="suite-body">
        {selectedTaskId ? (
          <div style={{display: 'grid', gap: 12, maxWidth: 560}}>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => {
                setShowAll(true);
                setTableTaskId(null);
              }}
              style={{justifySelf: 'start'}}
            >
              {t(language, '查看全部任务', 'All tasks')}
            </button>
            {tasks
              .filter(task => task.id === selectedTaskId)
              .map(renderTaskCard)}
          </div>
        ) : viewMode === 'kanban' ? (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
              gap: 14,
              alignItems: 'start',
            }}
          >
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
          <div className="suite-card" style={{overflow: 'hidden'}}>
            <table className="suite-table">
              <thead>
                <tr>
                  <th>{t(language, '任务', 'Task')}</th>
                  <th>{t(language, '状态', 'Status')}</th>
                  <th>{t(language, '优先级', 'Priority')}</th>
                  <th>{t(language, '负责模型 Agent', 'Assigned Agent')}</th>
                  <th>{t(language, '关联实体', 'Linked')}</th>
                  <th>{t(language, '操作', 'Action')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(tk => (
                  <tr key={tk.id}>
                    <td>
                      <div style={{fontWeight: 600}}>{tk.title}</div>
                      {tk.dispatchStatus !== 'idle' && (
                        <span className="suite-pill">
                          {t(language, ...DISPATCH_LABELS[tk.dispatchStatus])}
                        </span>
                      )}
                      {tk.dispatchOutput ? (
                        <div
                          style={{
                            fontSize: 11,
                            color: 'var(--cds-ink-muted)',
                            marginTop: 2,
                          }}
                        >
                          {tk.dispatchOutput}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <select
                        className="suite-select"
                        value={tk.status}
                        onChange={e =>
                          void handleStatusChange(
                            tk.id,
                            e.target.value as EngineeringTaskStatus,
                          )
                        }
                        style={{height: 26, fontSize: 11.5}}
                      >
                        {STATUS_COLS.map(c => (
                          <option key={c.id} value={c.id}>
                            {language === 'zh-CN' ? c.zh : c.en}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <span className={priorityPill(tk.priority)}>
                        {tk.priority}
                      </span>
                    </td>
                    <td>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <AgentBrandIcon
                          kernelId={normalizeVendorBrand(tk.assigneeVendor)}
                          theme={theme}
                          size={15}
                        />
                        <span>{tk.assigneeName}</span>
                      </span>
                    </td>
                    <td>
                      <span className="suite-pill">{renderTaskSource(tk)}</span>
                    </td>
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
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
              gap: 12,
            }}
          >
            {filtered.map(renderTaskCard)}
          </div>
        )}
      </div>
    </section>
  );
}
