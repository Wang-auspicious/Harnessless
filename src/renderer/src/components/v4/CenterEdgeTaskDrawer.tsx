import {useEffect, useRef, useState, type ReactElement} from 'react';
import {clampVisualName} from '../../../../shared/naming-budget.ts';
import {nodeAcceptanceLabel} from '../../../../main/orchestration/spec-task-graph.ts';
import {
  displayedPlanProgress,
  isDevelopmentComplete,
  planTaskDotStatus,
} from '../../../../shared/session-plan-types.ts';
import type {
  SessionPlanPhase,
  SessionPlanTaskItem,
  SessionPlanTaskStatus,
  SessionPlanView,
} from '../../../../shared/session-plan-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './center-edge-task-drawer.css';

export interface DrawerTaskItem {
  readonly id: string;
  readonly historyId?: string;
  readonly code: string;
  readonly phaseCode: string;
  readonly phaseTitle: string;
  readonly title: string;
  readonly status: 'passed' | 'active' | 'failed' | 'pending';
  readonly markdown: string;
  readonly linkedTaskId?: string | null;
}

export interface CenterEdgeTaskDrawerProps {
  readonly sessionTitle: string;
  readonly plan: SessionPlanView | null;
  readonly activeTask?: DrawerTaskItem | null;
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onOpenTaskInFlow: (task: DrawerTaskItem) => void;
  readonly onPinnedChange?: (pinned: boolean) => void;
}

function cleanPhaseLabel(order: number, title: string): string {
  const stripped = title
    .replace(
      new RegExp(
        `^(?:阶段\\s*(?:P?${order})|Phase\\s*(?:P?${order})|P${order})\\s*[·:\\-：]?\\s*`,
        'i',
      ),
      '',
    )
    .trim();
  return stripped || title;
}

function formatFullTaskCode(code: string): string {
  const trimmed = code.trim();
  if (/^Task\s+/i.test(trimmed))
    return `Task ${trimmed.replace(/^Task\s+/i, '').trim()}`;
  if (/^T\d/i.test(trimmed)) return `Task ${trimmed.slice(1)}`;
  return /^\d+(?:\.\d+)*$/.test(trimmed) ? `Task ${trimmed}` : trimmed;
}

function phaseBadge(phase: SessionPlanPhase): string {
  return phase.id === 'spec-authoring' ? 'DOC' : `P${phase.order}`;
}

function toFlowStatus(status: SessionPlanTaskStatus): DrawerTaskItem['status'] {
  if (status === 'completed') return 'passed';
  if (status === 'in_progress') return 'active';
  if (status === 'failed' || status === 'blocked') return 'failed';
  return 'pending';
}

function buildTaskSpecMarkdown(
  _phase: SessionPlanPhase,
  task: SessionPlanTaskItem,
): string {
  if (task.markdown?.trim()) {
    return task.markdown.trim();
  }
  const fullCode = formatFullTaskCode(task.code);
  const lines: string[] = [`# ${fullCode} ${task.title}`];
  if (task.description?.trim()) {
    lines.push('', task.description.trim());
  }
  const metaRows: string[] = [];
  if (task.reqIds?.length)
    metaRows.push(`| **需求编号** | \`${task.reqIds.join('`, `')}\` |`);
  if (task.ownerLabel)
    metaRows.push(`| **负责角色** | \`${task.ownerLabel}\` |`);
  if (task.checkpointId)
    metaRows.push(`| **检查点** | \`${task.checkpointId}\` |`);
  if (task.fileScope?.length)
    metaRows.push(`| **目标文件** | \`${task.fileScope.join('`, `')}\` |`);
  if (task.deps?.length)
    metaRows.push(
      `| **前置依赖** | \`${task.deps.map(formatFullTaskCode).join('`, `')}\` |`,
    );
  if (task.verifyCommand)
    metaRows.push(`| **验收命令** | \`${task.verifyCommand}\` |`);
  if (task.specFile)
    metaRows.push(`| **任务规格文件** | \`${task.specFile}\` |`);
  if (task.linkedThreadId)
    metaRows.push(`| **执行线程** | \`${task.linkedThreadId}\` |`);
  if (metaRows.length > 0) {
    lines.push('', '| 属性 | 内容 |', '| --- | --- |', ...metaRows);
  }
  return lines.join('\n');
}

export function toDrawerTaskItem(
  phase: SessionPlanPhase,
  task: SessionPlanTaskItem,
): DrawerTaskItem {
  const status = toFlowStatus(task.status);
  const fullCode = formatFullTaskCode(task.code);
  return {
    id: task.id,
    code: fullCode,
    phaseCode: phaseBadge(phase),
    phaseTitle: phase.title,
    title: task.title,
    status,
    markdown: buildTaskSpecMarkdown(phase, task),
    linkedTaskId: task.linkedThreadId ?? task.id,
  };
}

export function CenterEdgeTaskDrawer({
  sessionTitle,
  plan,
  activeTask = null,
  language,
  onOpenTaskInFlow,
  onPinnedChange,
}: CenterEdgeTaskDrawerProps): ReactElement | null {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [collapsedPhases, setCollapsedPhases] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Set<string>>(
    () => new Set(),
  );
  const leaveTimer = useRef<number | null>(null);
  const hasVisiblePlan = Boolean(plan && plan.totalCount > 0);
  const isOpen = hovered || pinned;

  const clearLeaveTimer = (): void => {
    if (leaveTimer.current !== null) {
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
  };

  const closeDrawer = (): void => {
    clearLeaveTimer();
    setPinned(false);
    setHovered(false);
  };

  useEffect(() => {
    return () => {
      clearLeaveTimer();
    };
  }, []);

  useEffect(() => {
    clearLeaveTimer();
    setHovered(false);
    setPinned(false);
    setCollapsedPhases(new Set());
  }, [plan?.sessionId]);

  useEffect(() => {
    onPinnedChange?.(hasVisiblePlan && pinned);
  }, [hasVisiblePlan, pinned, onPinnedChange]);

  useEffect(() => {
    return () => {
      onPinnedChange?.(false);
    };
  }, [onPinnedChange]);

  useEffect(() => {
    if (!hasVisiblePlan || !isOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        clearLeaveTimer();
        setPinned(false);
        setHovered(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasVisiblePlan, isOpen]);

  if (!plan || plan.totalCount === 0) return null;

  const {doneCount, totalCount, phases, drafting} = displayedPlanProgress(plan);
  const showAcceptance = plan.source !== 'threads' && !drafting;
  const pct = Math.round((doneCount / totalCount) * 100);

  const handleEnter = (): void => {
    clearLeaveTimer();
    setHovered(true);
  };

  const handleLeave = (): void => {
    if (pinned) return;
    clearLeaveTimer();
    leaveTimer.current = window.setTimeout(() => {
      leaveTimer.current = null;
      setHovered(false);
    }, 180);
  };

  return (
    <div
      className={`ced-root ${isOpen ? 'is-open' : ''} ${pinned ? 'is-pinned' : ''}`}
      data-testid="center-edge-task-drawer"
      data-pinned={pinned ? 'true' : 'false'}
      data-plan-source={plan.source}
      data-plan-revision={plan.revision}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
    >
      <button
        type="button"
        className="ced-edge-handle"
        data-testid="center-edge-task-handle"
        aria-label={t(
          language,
          `任务进度 ${doneCount}/${totalCount} (${pct}%)`,
          `Task progress ${doneCount}/${totalCount} (${pct}%)`,
        )}
        onClick={() => setPinned(p => !p)}
      >
        <CdsIcon name="CaretLeft" size="xs" />
        <span className="ced-vbar-track" aria-hidden="true">
          <span
            className="ced-vbar-fill"
            style={{height: `${Math.max(8, pct)}%`}}
          />
        </span>
        <span className="ced-edge-pct">
          {doneCount}/{totalCount}
        </span>
      </button>

      <aside
        className="ced-drawer"
        data-testid="center-edge-task-panel"
        aria-label={t(language, '任务进度与计划抽屉', 'Task progress drawer')}
      >
        <header className="ced-head">
          <div className="ced-head-top">
            <div className="ced-title-wrap">
              <CdsIcon name="Tasks" size="xs" />
              <strong title={sessionTitle}>
                {clampVisualName(sessionTitle, 24)}
              </strong>
            </div>
            <div className="ced-head-actions">
              <button
                type="button"
                className={`ced-icon-btn ${pinned ? 'is-pinned' : ''}`}
                data-testid="center-edge-task-pin"
                onClick={() => setPinned(p => !p)}
              >
                {pinned
                  ? t(language, '已固定', 'Pinned')
                  : t(language, '固定', 'Pin')}
              </button>
              <button
                type="button"
                className="ced-icon-btn ced-close-btn"
                data-testid="center-edge-task-close"
                aria-label={t(language, '关闭任务抽屉', 'Close task drawer')}
                title={t(language, '收起 (Esc)', 'Close (Esc)')}
                onClick={closeDrawer}
              >
                <CdsIcon name="X" size="xs" />
              </button>
            </div>
          </div>

          <div
            className="ced-progress-meta"
            data-testid="center-edge-task-summary"
          >
            <span>
              {drafting
                ? t(
                    language,
                    `规格编写 ${doneCount}/${totalCount} · 开发计划 ${plan.totalCount} 项`,
                    `Drafts ${doneCount}/${totalCount} · ${plan.totalCount} planned`,
                  )
                : showAcceptance
                  ? t(
                      language,
                      `开发完成 ${doneCount}/${totalCount} · 验证通过 ${plan.completedCount}/${totalCount}`,
                      `Developed ${doneCount}/${totalCount} · Verified ${plan.completedCount}/${totalCount}`,
                    )
                  : t(
                      language,
                      `已完成 ${doneCount} / ${totalCount} 个任务`,
                      `${doneCount} / ${totalCount} tasks done`,
                    )}
              {plan.historicalSignoffs && (
                <span>
                  {' '}
                  ·{' '}
                  {t(
                    language,
                    `历史签收 ${plan.historicalSignoffs.passed.length}/${plan.totalCount}，执行身份缺失 ${plan.historicalSignoffs.missingExecutionIdentity.join('、')}`,
                    `Historical approvals ${plan.historicalSignoffs.passed.length}/${plan.totalCount}, missing execution identity ${plan.historicalSignoffs.missingExecutionIdentity.join(', ')}`,
                  )}
                </span>
              )}
            </span>
            <strong>{pct}%</strong>
          </div>
          {showAcceptance && (
            <div className="ced-progress-meta">
              <span>
                {t(
                  language,
                  `${plan.stepCount ?? 0} 步 · 待独验 ${plan.reviewCount ?? 0} · 就绪 ${plan.readyCount ?? 0} · 等依赖 ${plan.waitingCount ?? 0} · 执行 ${plan.inProgressCount} · 阻塞 ${plan.blockedCount + plan.failedCount}`,
                  `${plan.stepCount ?? 0} steps · ${plan.reviewCount ?? 0} awaiting review · ${plan.readyCount ?? 0} ready · ${plan.waitingCount ?? 0} waiting · ${plan.inProgressCount} active · ${plan.blockedCount + plan.failedCount} blocked`,
                )}
              </span>
            </div>
          )}
          <div className="ced-hbar-track">
            <div className="ced-hbar-fill" style={{width: `${pct}%`}} />
          </div>
        </header>

        <div className="ced-body">
          {phases.map(phase => {
            const isAuthoring = phase === plan.authoringPhase;
            const phaseLabel = isAuthoring
              ? t(language, '规格编写', 'Specification')
              : cleanPhaseLabel(phase.order, phase.title);
            const folded = collapsedPhases.has(phase.id);
            const phaseDone = phase.developmentCount ?? phase.completedCount;
            const phasePct = Math.round(
              (phaseDone / Math.max(1, phase.totalCount)) * 100,
            );
            return (
              <section
                key={phase.id}
                className="ced-phase-group"
                data-testid={`ced-phase-${phase.order}`}
              >
                <button
                  type="button"
                  className="ced-phase-head"
                  onClick={() =>
                    setCollapsedPhases(prev => {
                      const next = new Set(prev);
                      if (next.has(phase.id)) next.delete(phase.id);
                      else next.add(phase.id);
                      return next;
                    })
                  }
                >
                  <div className="ced-phase-left">
                    <CdsIcon
                      name={folded ? 'CaretRight' : 'CaretDown'}
                      size="xs"
                    />
                    <span className="ced-phase-code">{phaseBadge(phase)}</span>
                    <span className="ced-phase-title" title={phaseLabel}>
                      {clampVisualName(phaseLabel, 26)}
                    </span>
                  </div>
                  <span className="ced-phase-count">
                    {phaseDone}/{phase.totalCount} ({phasePct}%)
                  </span>
                </button>

                {!folded ? (
                  <div className="ced-task-list">
                    {phase.tasks.map(task => (
                      <div
                        key={task.id}
                        className={`ced-task-row ${!activeTask?.historyId && activeTask?.id === task.id ? 'is-active' : ''}`}
                      >
                        <button
                          type="button"
                          className="ced-task-main"
                          data-testid={`ced-task-${task.id}`}
                          data-task-status={task.status}
                          title={[
                            `${task.code}: ${task.title}`,
                            task.acceptance?.reason,
                          ]
                            .filter(Boolean)
                            .join('\n')}
                          onClick={() => {
                            setPinned(false);
                            setHovered(false);
                            onOpenTaskInFlow(toDrawerTaskItem(phase, task));
                          }}
                        >
                          <span
                            className={`ced-task-dot is-${planTaskDotStatus(task)}`}
                            aria-hidden="true"
                          />
                          <span className="ced-task-name">
                            {`${formatFullTaskCode(task.code)} ${task.title}`}
                          </span>
                          {task.status === 'in_progress' ? (
                            <span className="ced-task-code">
                              {t(language, '执行中', 'Active')}
                            </span>
                          ) : task.acceptance?.previouslyPassed ? (
                            <span className="ced-task-code">
                              {nodeAcceptanceLabel(task, language)}
                            </span>
                          ) : isDevelopmentComplete(task) &&
                            task.status !== 'completed' ? (
                            <span className="ced-task-code">
                              {task.acceptance?.canSupplement
                                ? t(
                                    language,
                                    '已开发 · 待补证',
                                    'Built · Evidence needed',
                                  )
                                : task.acceptance?.state === 'failed'
                                  ? t(
                                      language,
                                      '已开发 · 待返修',
                                      'Built · Repair needed',
                                    )
                                  : task.acceptance?.state === 'waiting'
                                    ? t(
                                        language,
                                        '已开发 · 等依赖',
                                        'Built · Waiting',
                                      )
                                    : t(
                                        language,
                                        '已开发 · 待验收',
                                        'Built · Review',
                                      )}
                            </span>
                          ) : task.status === 'in_review' ? (
                            <span className="ced-task-code">
                              {t(language, '待复核', 'In review')}
                            </span>
                          ) : task.checkpointId ? (
                            <span className="ced-task-code">
                              {task.checkpointId}
                            </span>
                          ) : task.stale ? (
                            <span className="ced-task-code">
                              {t(language, '待重验', 'Stale')}
                            </span>
                          ) : null}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </section>
            );
          })}

          {plan.previousPlans && plan.previousPlans.length > 0 ? (
            <section
              className="ced-phase-group ced-history-group"
              data-testid="ced-previous-plans"
            >
              <div className="ced-phase-head" style={{cursor: 'default'}}>
                <div className="ced-phase-left">
                  <span className="ced-phase-code">HIST</span>
                  <span className="ced-phase-title">
                    {t(
                      language,
                      `历史轮次任务 (${plan.previousPlans.length})`,
                      `Previous Plans (${plan.previousPlans.length})`,
                    )}
                  </span>
                </div>
              </div>
              {plan.previousPlans.map(hist => {
                const open = expandedHistoryIds.has(hist.id);
                return (
                  <div key={hist.id} className="ced-history-item">
                    <button
                      type="button"
                      className="ced-phase-head"
                      aria-expanded={open}
                      aria-label={hist.label}
                      onClick={() =>
                        setExpandedHistoryIds(prev => {
                          const next = new Set(prev);
                          if (next.has(hist.id)) next.delete(hist.id);
                          else next.add(hist.id);
                          return next;
                        })
                      }
                    >
                      <div className="ced-phase-left">
                        <CdsIcon
                          name={open ? 'CaretDown' : 'CaretRight'}
                          size="xs"
                        />
                        <span className="ced-phase-title" title={hist.label}>
                          {open && hist.phases.length > 1
                            ? t(
                                language,
                                `${hist.phases.length} 个阶段`,
                                `${hist.phases.length} phases`,
                              )
                            : clampVisualName(hist.label, 24)}
                        </span>
                      </div>
                      <span className="ced-phase-count">
                        {hist.completedCount}/{hist.totalCount} ({hist.percent}
                        %)
                      </span>
                    </button>
                    {open &&
                      hist.phases.map(hp => (
                        <div key={hp.id} className="ced-task-list">
                          {hist.phases.length > 1 && (
                            <div className="ced-phase-left ced-history-phase">
                              <span className="ced-phase-code">
                                {phaseBadge(hp)}
                              </span>
                              <span
                                className="ced-phase-title"
                                title={hp.title}
                              >
                                {cleanPhaseLabel(hp.order, hp.title)}
                              </span>
                            </div>
                          )}
                          {hp.tasks.map(ht => (
                            <div
                              key={ht.id}
                              className={`ced-task-row ${activeTask?.historyId === hist.id && activeTask.id === ht.id ? 'is-active' : ''}`}
                            >
                              <button
                                type="button"
                                className="ced-task-main"
                                title={`${ht.code}: ${ht.title}`}
                                onClick={() => {
                                  setPinned(false);
                                  setHovered(false);
                                  onOpenTaskInFlow({
                                    ...toDrawerTaskItem(hp, ht),
                                    historyId: hist.id,
                                  });
                                }}
                              >
                                <span
                                  className={`ced-task-dot is-${ht.status}`}
                                  aria-hidden="true"
                                />
                                <span className="ced-task-name">
                                  {`${formatFullTaskCode(ht.code)} ${ht.title}`}
                                </span>
                                {ht.checkpointId ? (
                                  <span className="ced-task-code">
                                    {ht.checkpointId}
                                  </span>
                                ) : null}
                              </button>
                            </div>
                          ))}
                        </div>
                      ))}
                  </div>
                );
              })}
            </section>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
