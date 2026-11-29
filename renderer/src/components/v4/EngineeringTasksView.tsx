import {useEffect, useMemo, useState, type ReactElement} from 'react';
import type {
  EngineeringTaskPriority,
  EngineeringTaskRecord,
  EngineeringTaskStatus,
  VendorBrandId,
} from '../../../../src/shared/workspace-suite-types.ts';
import {
  createTask,
  deleteTask,
  dispatchTask,
  fetchTasks,
  updateTask,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface EngineeringTasksViewProps {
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

export function EngineeringTasksView({
  language,
  theme,
  onBackToChat,
  taskId,
  onOpenMeeting,
}: EngineeringTasksViewProps): ReactElement {
  const [tasks, setTasks] = useState<EngineeringTaskRecord[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [viewMode, setViewMode] = useState<'kanban' | 'table' | 'list'>(
    'kanban',
  );
  const [statusFilter, setStatusFilter] = useState<
    'all' | EngineeringTaskStatus
  >('all');
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPriority, setNewPriority] =
    useState<EngineeringTaskPriority>('high');
  const [newVendor, setNewVendor] = useState<VendorBrandId>('codex');
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);

  const loadTasks = async (): Promise<void> => {
    const res = await fetchTasks();
    setTasks(res.tasks);
  };

  useEffect(() => {
    void loadTasks();
  }, []);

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
    setTasks(prev => [res.task, ...prev]);
    setNewTitle('');
    setNewDesc('');
    setShowCreate(false);
  };

  const handleStatusChange = async (
    taskId: string,
    status: EngineeringTaskStatus,
  ): Promise<void> => {
    const res = await updateTask(taskId, {status});
    setTasks(prev => prev.map(tk => (tk.id === taskId ? res.task : tk)));
  };

  const handleDispatch = async (taskId: string): Promise<void> => {
    setDispatchingId(taskId);
    try {
      const res = await dispatchTask(taskId, false);
      setTasks(prev => prev.map(tk => (tk.id === taskId ? res.task : tk)));
    } finally {
      setDispatchingId(null);
    }
  };

  const handleDelete = async (taskId: string): Promise<void> => {
    await deleteTask(taskId);
    setTasks(prev => prev.filter(tk => tk.id !== taskId));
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

  const renderTaskCard = (tk: EngineeringTaskRecord): ReactElement => (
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
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            style={{height: 26, padding: '0 9px', fontSize: 11}}
            disabled={dispatchingId === tk.id}
            onClick={() => void handleDispatch(tk.id)}
          >
            {dispatchingId === tk.id
              ? t(language, '派发中…', 'Running…')
              : t(language, '派发执行', 'Dispatch')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm"
            style={{height: 26, padding: '0 7px', fontSize: 11}}
            onClick={() => void handleDelete(tk.id)}
          >
            ×
          </button>
        </div>
      </div>
    </div>
  );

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
            onClick={() => setShowCreate(v => !v)}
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

      {showCreate ? (
        <div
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
            onClick={() => setShowCreate(false)}
          >
            {t(language, '取消', 'Cancel')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            disabled={!newTitle.trim()}
            onClick={() => void handleCreate()}
          >
            {t(language, '创建任务', 'Create')}
          </button>
        </div>
      ) : null}

      <div className="suite-body">
        {taskId && !showAll ? (
          <div style={{display: 'grid', gap: 12, maxWidth: 560}}>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => setShowAll(true)}
              style={{justifySelf: 'start'}}
            >
              {t(language, '查看全部任务', 'All tasks')}
            </button>
            {tasks.filter(task => task.id === taskId).map(renderTaskCard)}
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
                        disabled={dispatchingId === tk.id}
                        onClick={() => void handleDispatch(tk.id)}
                      >
                        {dispatchingId === tk.id
                          ? t(language, '执行中…', 'Running…')
                          : t(language, '派发', 'Dispatch')}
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
