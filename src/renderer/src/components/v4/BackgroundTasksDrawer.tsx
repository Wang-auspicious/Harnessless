import {useState, type ReactElement} from 'react';
import type {BackgroundTaskRecord} from '../../../../shared/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface BackgroundTasksDrawerProps {
  readonly open: boolean;
  readonly tasks: readonly BackgroundTaskRecord[];
  readonly focusedTaskId?: string | null;
  readonly language: StudioLang;
  readonly onClose: () => void;
  readonly onStopTask?: (taskId: string) => Promise<void> | void;
  readonly onOpenThread?: (threadId: string) => void;
}

export function BackgroundTasksDrawer({
  open,
  tasks,
  focusedTaskId,
  language,
  onClose,
  onStopTask,
  onOpenThread,
}: BackgroundTasksDrawerProps): ReactElement | null {
  const [expandedId, setExpandedId] = useState<string | null>(
    focusedTaskId ?? null,
  );
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  if (!open) return null;

  const activeExpanded = expandedId ?? focusedTaskId ?? tasks[0]?.id ?? null;
  const runningCount = tasks.filter(item => item.status === 'running').length;

  return (
    <aside
      className="cds-bg-drawer"
      data-testid="background-tasks-drawer"
      aria-label={t(language, '后台任务', 'Background tasks')}
    >
      <header className="cds-bg-drawer-head">
        <div className="cds-bg-drawer-title-group">
          <CdsIcon name="Terminal" size="small" />
          <h3>{t(language, '后台任务', 'Background tasks')}</h3>
          <span className="cds-bg-drawer-badge">
            {runningCount > 0
              ? t(language, `${runningCount} 运行中`, `${runningCount} running`)
              : `${tasks.length}`}
          </span>
        </div>
        <button
          type="button"
          className="cds-bg-drawer-close"
          aria-label={t(language, '关闭后台任务栏', 'Close background tasks')}
          onClick={onClose}
        >
          <CdsIcon name="X" size="xs" />
        </button>
      </header>

      <div className="cds-bg-drawer-body">
        {tasks.length === 0 ? (
          <div className="cds-bg-drawer-empty">
            {t(
              language,
              '当前会话暂无后台命令或子代理任务。',
              'No background commands or subagents in this session.',
            )}
          </div>
        ) : (
          tasks.map(task => {
            const isExpanded = activeExpanded === task.id;
            return (
              <div
                key={task.id}
                className={`cds-bg-task-item is-${task.status}${isExpanded ? ' is-expanded' : ''}`}
                data-testid={`bg-task-${task.id}`}
                data-status={task.status}
              >
                <button
                  type="button"
                  className="cds-bg-task-head"
                  onClick={() =>
                    setExpandedId(prev => (prev === task.id ? null : task.id))
                  }
                >
                  <span
                    className={`cds-bg-task-dot is-${task.status}`}
                    aria-hidden="true"
                  />
                  <span className="cds-bg-task-copy">
                    <span className="cds-bg-task-title">{task.title}</span>
                    <span className="cds-bg-task-meta">
                      {task.kind === 'subagent'
                        ? t(language, '子代理', 'Subagent')
                        : t(language, '后台命令', 'Background command')}
                      {typeof task.exitCode === 'number'
                        ? ` · exit ${task.exitCode}`
                        : ''}
                    </span>
                  </span>
                  <CdsIcon
                    name={isExpanded ? 'CaretDown' : 'CaretRight'}
                    size="xs"
                  />
                </button>

                {isExpanded ? (
                  <div className="cds-bg-task-detail">
                    {task.command ? (
                      <code className="cds-bg-task-cmd">$ {task.command}</code>
                    ) : null}
                    {task.outputTail ? (
                      <pre className="cds-bg-task-output">
                        {task.outputTail}
                      </pre>
                    ) : null}
                    <div className="cds-bg-task-actions">
                      {task.status === 'running' && onStopTask ? (
                        <button
                          type="button"
                          className="sd-btn"
                          disabled={stoppingId === task.id}
                          onClick={() => {
                            setStoppingId(task.id);
                            void Promise.resolve(onStopTask(task.id)).finally(
                              () => setStoppingId(null),
                            );
                          }}
                        >
                          {t(language, '停止任务', 'Stop')}
                        </button>
                      ) : null}
                      {task.threadId && onOpenThread ? (
                        <button
                          type="button"
                          className="sd-btn"
                          onClick={() => onOpenThread(task.threadId!)}
                        >
                          {t(language, '打开子线程', 'Open thread')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
