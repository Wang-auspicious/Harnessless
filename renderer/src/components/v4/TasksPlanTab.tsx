import {useState, type ReactElement} from 'react';
import type {
  DecomposedTaskNode,
  KernelId,
  TaskDecompositionPlan,
  TaskMutation,
  TaskNodeRole,
} from '../../api/v4-types.ts';
import {AgentBrandIcon} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {ALL_KERNELS, kernelLabel, roleLabel} from './v4-labels.ts';

export interface TasksPlanTabProps {
  readonly plan: TaskDecompositionPlan | null;
  readonly theme?: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly onDecompose: (force?: boolean) => Promise<void>;
  readonly onMutate: (mutation: TaskMutation) => Promise<void>;
  readonly onExecute: (opts?: {
    readonly resumeOnly?: boolean;
    readonly taskIds?: readonly string[];
  }) => Promise<void>;
}

const ROLES: readonly TaskNodeRole[] = [
  'architect',
  'coder',
  'tester',
  'reviewer',
  'steward',
];

export function TasksPlanTab({
  plan,
  theme = 'light',
  language = 'zh-CN',
  busy,
  onDecompose,
  onMutate,
  onExecute,
}: TasksPlanTabProps): ReactElement {
  const [showAddForm, setShowAddForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newRole, setNewRole] = useState<TaskNodeRole>('coder');
  const [newKernel, setNewKernel] = useState<KernelId>('codex');
  const [newScope, setNewScope] = useState('src/feature.ts');

  const handleAddTask = async (): Promise<void> => {
    const title = newTitle.trim();
    if (!title) {
      return;
    }
    const scopes = newScope
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    await onMutate({
      op: 'add_task',
      title,
      description: newDesc.trim() || title,
      role: newRole,
      assignedKernel: newKernel,
      dependsOn: [],
      fileScope: scopes.length > 0 ? scopes : ['src/index.ts'],
      acceptanceChecks: ['npm test'],
    });
    setNewTitle('');
    setNewDesc('');
    setShowAddForm(false);
  };

  const handleSplitTask = async (task: DecomposedTaskNode): Promise<void> => {
    const baseScope = task.fileScope[0] ?? 'src/module.ts';
    const secondScope =
      task.fileScope[1] ?? baseScope.replace(/(\.[^.]+)$/, '.part2$1');
    await onMutate({
      op: 'split',
      taskId: task.id,
      parts: [
        {
          title: t(
            language,
            `${task.title} · Part A (核心逻辑)`,
            `${task.title} · Part A (Core Logic)`,
          ),
          description: `${task.description} — ${t(language, '核心接口与实现', 'Core contracts & implementation')}`,
          role: task.role,
          assignedKernel: task.assignedKernel,
          fileScope: [baseScope],
          acceptanceChecks: task.acceptanceChecks,
        },
        {
          title: t(
            language,
            `${task.title} · Part B (边界与测试)`,
            `${task.title} · Part B (Boundaries & Tests)`,
          ),
          description: `${task.description} — ${t(language, '边界校验与单元测试', 'Edge validation & unit tests')}`,
          role: 'tester',
          assignedKernel:
            task.assignedKernel === 'codex' ? 'claude-code' : 'codex',
          fileScope: [secondScope],
          acceptanceChecks: task.acceptanceChecks,
        },
      ],
    });
  };

  const tasks = plan?.tasks ?? [];
  const waves = Array.from(new Set(tasks.map(tItem => tItem.waveIndex))).sort(
    (a, b) => a - b,
  );
  const hasPausedOrFailed = tasks.some(
    tItem => tItem.status === 'failed' || tItem.status === 'paused',
  );

  return (
    <div className="sd-pane">
      <div className="sd-pane-head">
        <div className="sd-pane-title-group">
          <h3>
            {t(
              language,
              '任务拆解与多内核编排',
              'Task Decomposition & Multi-Kernel Orchestration',
            )}
          </h3>
          <p>
            {t(
              language,
              '为每个子任务指派文件域 Scope 与原生 Agent 内核，在独立 Git Worktree 按波次并行执行。',
              'Assign disjoint file scopes and specialist harnesses per slice, executing by topological wave in isolated git worktrees.',
            )}
          </p>
        </div>

        <div className="sd-toolbar-row">
          <button
            type="button"
            className="sd-btn"
            disabled={busy}
            onClick={() => void onDecompose(Boolean(plan))}
          >
            <CdsIcon name="ArrowClockwise" size="xs" />
            <span>
              {plan
                ? t(language, '重新拆解', 'Re-decompose')
                : t(language, '智能拆解', 'Decompose Plan')}
            </span>
          </button>
          <button
            type="button"
            className="sd-btn"
            disabled={busy || !plan}
            onClick={() => setShowAddForm(prev => !prev)}
          >
            <CdsIcon name="Add" size="xs" />
            <span>{t(language, '新增子任务', 'Add Task')}</span>
          </button>
          {hasPausedOrFailed ? (
            <button
              type="button"
              className="sd-btn"
              disabled={busy}
              onClick={() => void onExecute({resumeOnly: true})}
            >
              <CdsIcon name="Play" size="xs" />
              <span>{t(language, '断点续跑', 'Resume')}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="sd-btn is-primary"
            disabled={busy || tasks.length === 0}
            onClick={() => void onExecute({resumeOnly: false})}
          >
            <CdsIcon name="Play" size="xs" />
            <span>{t(language, '并行启动全部波次', 'Run All Waves')}</span>
          </button>
        </div>
      </div>

      {showAddForm ? (
        <div className="sd-card">
          <div className="sd-card-head">
            <span>{t(language, '新增 WBS 子任务', 'Add Task Slice')}</span>
            <button
              type="button"
              className="sd-btn"
              onClick={() => setShowAddForm(false)}
            >
              {t(language, '取消', 'Cancel')}
            </button>
          </div>
          <div
            className="sd-card-body"
            style={{display: 'flex', flexDirection: 'column', gap: 8}}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: 8,
              }}
            >
              <input
                type="text"
                className="sd-input"
                value={newTitle}
                onChange={e => setNewTitle(e.target.value)}
                placeholder={t(language, '子任务标题', 'Task title')}
              />
              <input
                type="text"
                className="sd-input"
                value={newScope}
                onChange={e => setNewScope(e.target.value)}
                placeholder={t(
                  language,
                  '文件域 Scope (逗号分隔)',
                  'File scope globs (comma-separated)',
                )}
              />
              <select
                className="sd-select"
                value={newRole}
                onChange={e => setNewRole(e.target.value as TaskNodeRole)}
              >
                {ROLES.map(r => (
                  <option key={r} value={r}>
                    {roleLabel(r, language)}
                  </option>
                ))}
              </select>
              <select
                className="sd-select"
                value={newKernel}
                onChange={e => setNewKernel(e.target.value as KernelId)}
              >
                {ALL_KERNELS.map(k => (
                  <option key={k} value={k}>
                    {kernelLabel(k, language)}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="text"
              className="sd-input"
              value={newDesc}
              onChange={e => setNewDesc(e.target.value)}
              placeholder={t(
                language,
                '任务描述与验收边界…',
                'Implementation boundaries & acceptance checks…',
              )}
            />
            <div style={{display: 'flex', justifyContent: 'flex-end'}}>
              <button
                type="button"
                className="sd-btn is-ink"
                disabled={busy || !newTitle.trim()}
                onClick={() => void handleAddTask()}
              >
                {t(language, '加入计划', 'Add to Plan')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {tasks.length === 0 ? (
        <p className="mp-inspector-empty">
          {t(
            language,
            '尚未生成任务计划。请点击「智能拆解」或在聊天中执行 `/decompose`。',
            'No task plan yet. Lock the Design Doc and click "Decompose Plan" or type `/decompose`.',
          )}
        </p>
      ) : (
        waves.map(wave => {
          const waveTasks = tasks.filter(tItem => tItem.waveIndex === wave);
          return (
            <div key={wave} className="sd-card">
              <div className="sd-card-head">
                <span>
                  {t(
                    language,
                    `Wave ${wave + 1} · 并行波次`,
                    `Wave ${wave + 1} · Parallel Execution`,
                  )}
                </span>
                <span className="sd-pill">{waveTasks.length} tasks</span>
              </div>

              <div>
                {waveTasks.map(task => {
                  const tone =
                    task.status === 'completed'
                      ? 'is-success'
                      : task.status === 'running'
                        ? 'is-accent'
                        : task.status === 'failed'
                          ? 'is-danger'
                          : '';
                  return (
                    <div key={task.id} className="sd-wbs-row">
                      <div className="sd-wbs-top">
                        <div className="sd-wbs-title">
                          <span
                            className="status-dot"
                            data-status={
                              task.status === 'completed'
                                ? 'ready'
                                : task.status === 'running'
                                  ? 'running'
                                  : task.status === 'failed'
                                    ? 'error'
                                    : 'awaiting'
                            }
                          />
                          <span>{task.title}</span>
                          <span className={`sd-pill ${tone}`}>
                            {task.status}
                          </span>
                          <span className="sd-pill">
                            {roleLabel(task.role, language)}
                          </span>
                        </div>

                        <div className="sd-toolbar-row">
                          <AgentBrandIcon
                            kernelId={task.assignedKernel}
                            theme={theme}
                            size={15}
                          />
                          <label className="settings-select sd-compact-select">
                            <select
                              aria-label={t(
                                language,
                                `选择 ${task.title} 的原生内核`,
                                `Select kernel for ${task.title}`,
                              )}
                              disabled={busy}
                              value={task.assignedKernel}
                              onChange={e =>
                                void onMutate({
                                  op: 'reassign_kernel',
                                  taskId: task.id,
                                  assignedKernel: e.target.value as KernelId,
                                })
                              }
                            >
                              {ALL_KERNELS.map(k => (
                                <option key={k} value={k}>
                                  {kernelLabel(k, language)}
                                </option>
                              ))}
                            </select>
                            <CdsIcon name="CaretDownSmall" size="xs" />
                          </label>

                          <button
                            type="button"
                            className="sd-btn"
                            disabled={busy}
                            onClick={() => void handleSplitTask(task)}
                          >
                            {t(language, '拆分', 'Split')}
                          </button>
                          <button
                            type="button"
                            className="sd-btn"
                            disabled={busy}
                            onClick={() =>
                              void onMutate({
                                op: 'remove_task',
                                taskId: task.id,
                              })
                            }
                          >
                            {t(language, '移除', 'Remove')}
                          </button>
                        </div>
                      </div>

                      <p className="sd-wbs-desc">{task.description}</p>

                      <div className="sd-wbs-meta">
                        <div className="sd-toolbar-row">
                          {task.fileScope.map(f => (
                            <span
                              key={f}
                              className="sd-pill"
                              style={{fontFamily: 'var(--mp-font-mono)'}}
                            >
                              {f}
                            </span>
                          ))}
                          {task.worktreeBranch ? (
                            <span
                              className="sd-pill"
                              style={{fontFamily: 'var(--mp-font-mono)'}}
                            >
                              <CdsIcon name="GitBranch" size="xs" />
                              <span>{task.worktreeBranch}</span>
                            </span>
                          ) : null}
                        </div>

                        <div className="sd-toolbar-row">
                          {task.diffStats.added > 0 ||
                          task.diffStats.removed > 0 ? (
                            <span
                              style={{
                                fontSize: 11.5,
                                fontFamily: 'var(--mp-font-mono)',
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              <span style={{color: 'var(--mp-git-added)'}}>
                                +{task.diffStats.added}
                              </span>{' '}
                              <span style={{color: 'var(--mp-git-removed)'}}>
                                {'\u2212'}
                                {task.diffStats.removed}
                              </span>
                            </span>
                          ) : null}
                          {task.error ? (
                            <span
                              style={{
                                fontSize: 11.5,
                                color: 'var(--mp-danger)',
                              }}
                            >
                              {task.error}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
