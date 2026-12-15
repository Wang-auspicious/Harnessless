import {useState} from 'react';
import {
  Check,
  CirclePause,
  Plus,
  Minus,
  RotateCcw,
  ScanSearch,
} from 'lucide-react';
import type {SessionPlanView} from '../../../../shared/session-plan-types.ts';
import {t, type StudioLang} from './studioLocale.ts';

export function AcceptanceProgress({
  plan,
  language,
  busy,
  onContinue,
}: {
  plan: SessionPlanView;
  language: StudioLang;
  busy: boolean;
  onContinue: (taskId: string) => void;
}) {
  const phases = plan.phases
    .map(phase => ({
      ...phase,
      tasks: phase.tasks.filter(
        task =>
          task.acceptance &&
          task.acceptance.state !== 'group' &&
          task.acceptance.state !== 'held' &&
          !phase.tasks.some(child => child.parentId === task.id),
      ),
    }))
    .filter(p => p.tasks.length);
  const items = phases.flatMap(p => p.tasks);
  const held = plan.phases
    .flatMap(p => p.tasks)
    .find(task => task.acceptance?.state === 'held');
  const current =
    items.find(item => item.acceptance?.state === 'failed') ??
    items.find(
      item => item.acceptance?.basis && item.acceptance.state !== 'passed',
    );
  const passed = items.filter(
    item => item.acceptance?.state === 'passed',
  ).length;
  const claimed = items.filter(t => t.reportedComplete).length;
  const [expanded, setExpanded] = useState<string>();
  if (!items.length) return null;
  const repair = current?.acceptance?.state === 'failed';
  const conflicts = current?.acceptance?.problems?.length ?? 0;
  return (
    <section
      className="qa-path"
      aria-label={t(language, '独立验收进度', 'Independent checks')}
    >
      <div className="qa-path-focus">
        {repair ? <RotateCcw size={18} /> : <ScanSearch size={19} />}
        <div>
          <div className="qa-path-caption">
            {repair
              ? t(language, '管家跟进修订', 'Rework with the supervisor')
              : passed === items.length
                ? t(language, '节点已验完', 'Checks complete')
                : t(
                    language,
                    busy ? '正在处理' : '下一项复核',
                    busy ? 'In progress' : 'Up next',
                  )}
          </div>
          <h3>
            {current?.title ??
              (passed === items.length
                ? t(language, '各步均有复验记录', 'Every step has evidence')
                : t(language, '检查任务依赖', 'Inspect task dependencies'))}
          </h3>
          {current && (
            <p>
              {conflicts
                ? t(
                    language,
                    '发现 ' +
                      conflicts +
                      ' 处数据不一致，由管家核对，修订后再验。',
                    conflicts +
                      ' discrepancies need correction and another check.',
                  )
                : current.acceptance?.reason}
            </p>
          )}
        </div>
      </div>
      {current && !busy && (
        <button
          type="button"
          className="qa-btn-subtle"
          data-testid="resume-node-review"
          onClick={() => onContinue(current.id)}
        >
          {t(language, '继续验收', 'Continue verification')}
        </button>
      )}
      {claimed > passed && (
        <div className="qa-origin">
          {t(
            language,
            '已报完成 ' + claimed + ' 步，以下只计独立验收。',
            claimed +
              ' reported complete. Only independent checks count below.',
          )}
        </div>
      )}
      <div className="qa-path-label">
        <span>{t(language, '独立验收', 'Independent checks')}</span>
        <strong>
          {passed} / {items.length} {t(language, '步已通过', 'steps passed')}
        </strong>
      </div>
      {phases.map((phase, i) => {
        const done = phase.tasks.filter(
          t => t.acceptance?.state === 'passed',
        ).length;
        const focus = phase.id === current?.phaseId;
        const open = expanded === phase.id;
        return (
          <div
            className="qa-path-phase"
            data-phase={
              focus
                ? 'active'
                : done === phase.tasks.length
                  ? 'done'
                  : 'pending'
            }
            key={phase.id}
          >
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setExpanded(open ? undefined : phase.id)}
            >
              <span className="qa-path-node">
                {done === phase.tasks.length ? <Check size={14} /> : i + 1}
              </span>
              <span>{phase.title.replace(/^Phase\s*\d+\s*[:：]\s*/i, '')}</span>
              <span className="qa-path-count">
                {done} / {phase.tasks.length}
              </span>
              {open ? <Minus size={15} /> : <Plus size={15} />}
            </button>
            {open && (
              <ol>
                {phase.tasks.map(task => (
                  <li key={task.id}>
                    <span>{task.title}</span>
                    {task.acceptance?.problems?.length ? (
                      task.acceptance.problems.map((problem, i) => (
                        <small key={i}>{problem}</small>
                      ))
                    ) : (
                      <small>{task.acceptance?.reason}</small>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        );
      })}
      {held && (
        <p className="qa-path-held">
          <CirclePause size={15} />
          {held.acceptance?.reason}
        </p>
      )}
    </section>
  );
}
