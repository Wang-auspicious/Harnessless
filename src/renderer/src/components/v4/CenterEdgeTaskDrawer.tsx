import {useMemo, useRef, useState, type ReactElement} from 'react';
import {clampVisualName} from '../../../../shared/naming-budget.ts';
import type {
  TwinCheckpointNode,
  TwinWorkflowGraph,
} from '../../../../shared/twin-checkpoint-types.ts';
import type {TaskDecompositionPlan} from '../../api/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './center-edge-task-drawer.css';

export interface DrawerTaskItem {
  readonly id: string;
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
  readonly twinGraph: TwinWorkflowGraph | null;
  readonly activePlan: TaskDecompositionPlan | null;
  readonly activeTaskId?: string | null;
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onOpenTaskInFlow: (task: DrawerTaskItem) => void;
}

function cleanPhaseLabel(code: string, title: string): string {
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const num = code.replace(/^P/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stripped = title
    .replace(
      new RegExp(
        `^(?:阶段\\s*(?:${escaped}|${num})|Phase\\s*(?:${escaped}|${num})|${escaped})\\s*[·:\\-]?\\s*`,
        'i',
      ),
      '',
    )
    .trim();
  return stripped || title;
}

function buildTaskMarkdown(
  node: TwinCheckpointNode,
  phaseCode: string,
  phaseTitle: string,
  language: StudioLang,
): string {
  const code = node.code.replace(/^T/i, '');
  const cleanPhase = cleanPhaseLabel(phaseCode, phaseTitle);
  const sha = node.checkpointHash ? node.checkpointHash.slice(0, 10) : 'none';
  const scopeList = node.fileScope?.length ? node.fileScope : [];
  const frontmatter = [
    '---',
    `task: "${code}"`,
    `title: "${node.title.replace(/"/g, '\\"')}"`,
    `phase: "${phaseCode} · ${cleanPhase.replace(/"/g, '\\"')}"`,
    `status: "${node.status}"`,
    `commit: "${sha}"`,
    ...(scopeList.length
      ? [`file_scope: [${scopeList.map(f => `"${f}"`).join(', ')}]`]
      : []),
    ...(node.updatedAt ? [`updated_at: "${node.updatedAt}"`] : []),
    '---',
  ];

  const lines = [
    ...frontmatter,
    '',
    `# ${code} · ${node.title}`,
    '',
    `| ${t(language, '字段', 'Field')} | ${t(language, '内容', 'Value')} |`,
    '| --- | --- |',
    `| **${t(language, '阶段', 'Phase')}** | \`${phaseCode}\` ${cleanPhase} |`,
    `| **${t(language, '状态', 'Status')}** | \`${node.status}\` |`,
    `| **Commit** | ${node.checkpointHash ? `\`${sha}\`` : '—'} |`,
  ];

  if (scopeList.length) {
    lines.push(
      `| **${t(language, '文件域', 'File Scope')}** | ${scopeList.map(f => `\`${f}\``).join(', ')} |`,
    );
  }
  if (typeof node.attempt === 'number' && node.attempt > 1) {
    lines.push(
      `| **${t(language, '尝试轮次', 'Attempt')}** | #${node.attempt} |`,
    );
  }

  const desc = (node.description || '').trim();
  const inputC = (node.inputContract || '').trim();
  const outputC = (node.outputContract || '').trim();
  if (desc || inputC || outputC) {
    lines.push('', `## ${t(language, '规格与交付契约', 'Spec & Contract')}`);
    if (desc) lines.push('', desc);
    if (inputC) {
      lines.push(
        '',
        `**${t(language, '输入前置', 'Input Contract')}**: ${inputC}`,
      );
    }
    if (outputC && outputC !== desc) {
      lines.push(
        '',
        `**${t(language, '交付输出', 'Output Contract')}**: ${outputC}`,
      );
    }
  }

  if (node.acceptanceChecks?.length) {
    const checked = node.status === 'passed' ? 'x' : ' ';
    lines.push(
      '',
      `## ${t(language, '验收检查项', 'Verification Checklist')}`,
      '',
      ...node.acceptanceChecks.map(c => `- [${checked}] ${c}`),
    );
  }

  return lines.join('\n');
}

export function CenterEdgeTaskDrawer({
  sessionTitle,
  twinGraph,
  activePlan,
  activeTaskId = null,
  language,
  onOpenTaskInFlow,
}: CenterEdgeTaskDrawerProps): ReactElement | null {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [collapsedPhases, setCollapsedPhases] = useState<Set<string>>(
    () => new Set(),
  );
  const leaveTimer = useRef<number | null>(null);

  const groups = useMemo(() => {
    const out: {
      readonly code: string;
      readonly title: string;
      readonly tasks: DrawerTaskItem[];
    }[] = [];

    if (twinGraph && twinGraph.nodes.length > 0) {
      const liveNodes = twinGraph.nodes.filter(n => n.status !== 'ghost');
      const phases = liveNodes.filter(n => n.kind === 'phase');
      const tasks = liveNodes.filter(n => n.kind === 'task');
      if (phases.length > 0 && tasks.length > 0) {
        for (const p of phases) {
          const pTasks = tasks
            .filter(tk => tk.parentPhaseId === p.id)
            .map(tk => ({
              id: tk.id,
              code: tk.code.replace(/^T/i, ''),
              phaseCode: p.code,
              phaseTitle: p.title,
              title: tk.title,
              status:
                tk.status === 'passed'
                  ? ('passed' as const)
                  : tk.status === 'active'
                    ? ('active' as const)
                    : tk.status === 'failed'
                      ? ('failed' as const)
                      : ('pending' as const),
              markdown: buildTaskMarkdown(tk, p.code, p.title, language),
              linkedTaskId: tk.id,
            }));
          if (pTasks.length > 0) {
            out.push({code: p.code, title: p.title, tasks: pTasks});
          }
        }
      }
    }

    if (out.length === 0 && activePlan && activePlan.tasks.length > 0) {
      const byWave = new Map<number, DrawerTaskItem[]>();
      activePlan.tasks.forEach((tk, idx) => {
        const wave =
          typeof tk.waveIndex === 'number' && Number.isFinite(tk.waveIndex)
            ? tk.waveIndex
            : 0;
        const arr = byWave.get(wave) ?? [];
        const code = `${wave + 1}.${arr.length + 1}`;
        const phaseCode = `P${wave + 1}`;
        const phaseTitle = t(
          language,
          `阶段 P${wave + 1}`,
          `Phase ${wave + 1}`,
        );
        const st =
          tk.status === 'completed'
            ? 'passed'
            : tk.status === 'running'
              ? 'active'
              : tk.status === 'failed'
                ? 'failed'
                : 'pending';
        const scope =
          Array.isArray(tk.fileScope) && tk.fileScope.length
            ? tk.fileScope.map(f => `\`${f}\``).join(', ')
            : '—';
        arr.push({
          id: tk.id || `plan-t-${idx}`,
          code,
          phaseCode,
          phaseTitle,
          title: tk.title,
          status: st,
          markdown: [
            '---',
            `task: "${code}"`,
            `title: "${tk.title.replace(/"/g, '\\"')}"`,
            `phase: "${phaseCode}"`,
            `status: "${st}"`,
            ...(Array.isArray(tk.fileScope) && tk.fileScope.length
              ? [`file_scope: [${tk.fileScope.map(f => `"${f}"`).join(', ')}]`]
              : []),
            '---',
            '',
            `# ${code} · ${tk.title}`,
            '',
            `| ${t(language, '字段', 'Field')} | ${t(language, '内容', 'Value')} |`,
            '| --- | --- |',
            `| **${t(language, '阶段', 'Phase')}** | \`${phaseCode}\` |`,
            `| **${t(language, '状态', 'Status')}** | \`${st}\` |`,
            ...(Array.isArray(tk.fileScope) && tk.fileScope.length
              ? [`| **${t(language, '文件域', 'File Scope')}** | ${scope} |`]
              : []),
            ...(tk.description?.trim()
              ? [
                  '',
                  `## ${t(language, '规格摘要', 'Spec Summary')}`,
                  '',
                  tk.description.trim(),
                ]
              : []),
          ].join('\n'),
          linkedTaskId: tk.id,
        });
        byWave.set(wave, arr);
      });
      for (const [w, tasks] of Array.from(byWave.entries()).sort(
        (a, b) => a[0] - b[0],
      )) {
        out.push({
          code: `P${w + 1}`,
          title: t(language, `阶段 P${w + 1}`, `Phase ${w + 1}`),
          tasks,
        });
      }
    }

    return out;
  }, [twinGraph, activePlan, language]);

  const allTasks = useMemo(() => groups.flatMap(g => g.tasks), [groups]);
  if (allTasks.length === 0) return null;

  const doneCount = allTasks.filter(tk => tk.status === 'passed').length;
  const pct = Math.round((doneCount / Math.max(1, allTasks.length)) * 100);
  const isOpen = hovered || pinned;

  const handleEnter = (): void => {
    if (leaveTimer.current !== null) {
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
    setHovered(true);
  };

  const handleLeave = (): void => {
    if (pinned) return;
    leaveTimer.current = window.setTimeout(() => {
      setHovered(false);
    }, 180);
  };

  return (
    <div
      className={`ced-root ${isOpen ? 'is-open' : ''}`}
      data-testid="center-edge-task-drawer"
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
    >
      {/* Semi-hidden right-edge vertical progress tab */}
      <button
        type="button"
        className="ced-edge-handle"
        data-testid="center-edge-task-handle"
        aria-label={t(
          language,
          `任务进度 ${doneCount}/${allTasks.length} (${pct}%)`,
          `Task progress ${doneCount}/${allTasks.length} (${pct}%)`,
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
          {doneCount}/{allTasks.length}
        </span>
      </button>

      {/* Floating Hover Task Menu Drawer */}
      <aside
        className="ced-drawer"
        data-testid="center-edge-task-panel"
        aria-label={t(language, '任务进度与规格抽屉', 'Task progress drawer')}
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
            </div>
          </div>

          <div className="ced-progress-meta">
            <span>
              {t(
                language,
                `已完成 ${doneCount} / ${allTasks.length} 个任务`,
                `${doneCount} / ${allTasks.length} tasks done`,
              )}
            </span>
            <strong>{pct}%</strong>
          </div>
          <div className="ced-hbar-track">
            <div className="ced-hbar-fill" style={{width: `${pct}%`}} />
          </div>
        </header>

        <div className="ced-body">
          {groups.map(grp => {
            const folded = collapsedPhases.has(grp.code);
            const gDone = grp.tasks.filter(tk => tk.status === 'passed').length;
            return (
              <section key={grp.code} className="ced-phase-group">
                <button
                  type="button"
                  className="ced-phase-head"
                  onClick={() =>
                    setCollapsedPhases(prev => {
                      const next = new Set(prev);
                      if (next.has(grp.code)) next.delete(grp.code);
                      else next.add(grp.code);
                      return next;
                    })
                  }
                >
                  <div className="ced-phase-left">
                    <CdsIcon
                      name={folded ? 'CaretRight' : 'CaretDown'}
                      size="xs"
                    />
                    <span className="ced-phase-code">{grp.code}</span>
                    <span
                      className="ced-phase-title"
                      title={cleanPhaseLabel(grp.code, grp.title)}
                    >
                      {clampVisualName(
                        cleanPhaseLabel(grp.code, grp.title),
                        26,
                      )}
                    </span>
                  </div>
                  <span className="ced-phase-count">
                    {gDone}/{grp.tasks.length} (
                    {Math.round((gDone / Math.max(1, grp.tasks.length)) * 100)}
                    %)
                  </span>
                </button>

                {!folded ? (
                  <div className="ced-task-list">
                    {grp.tasks.map(task => (
                      <div
                        key={task.id}
                        className={`ced-task-row ${activeTaskId === task.id ? 'is-active' : ''}`}
                      >
                        <button
                          type="button"
                          className="ced-task-main"
                          data-testid={`ced-task-${task.code}`}
                          title={`${task.code} · ${task.title}`}
                          onClick={() => {
                            setPinned(false);
                            setHovered(false);
                            onOpenTaskInFlow(task);
                          }}
                        >
                          <span className={`ced-task-dot is-${task.status}`} />
                          <span className="ced-task-name">
                            {`Task ${task.code}: ${task.title}`}
                          </span>
                          <span className="ced-task-code">{`T${task.code}`}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      </aside>
    </div>
  );
}
