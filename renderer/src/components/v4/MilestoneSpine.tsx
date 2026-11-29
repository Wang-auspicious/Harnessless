import {useState, type ReactElement} from 'react';
import type {
  SwarmSnapshot,
  TaskPhaseId,
} from '../../../../src/shared/swarm-types.ts';
import type {WorkspaceTabId} from '../../api/v4-types.ts';
import {t, type StudioLang} from './studioLocale.ts';

export interface MilestoneSpineProps {
  readonly snapshot: SwarmSnapshot | null;
  readonly selectedPhase: TaskPhaseId | null;
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly onSelectPhaseFilter: (phase: TaskPhaseId | null) => void;
  readonly onOpenTab: (tab: WorkspaceTabId) => void;
  readonly onDispatchThread?: (input: {
    readonly title: string;
    readonly goal: string;
    readonly phaseId: TaskPhaseId;
    readonly fileScope: readonly string[];
  }) => Promise<void>;
}

const DEFAULT_MILESTONES: readonly {
  readonly phaseId: TaskPhaseId;
  readonly labelZh: string;
  readonly labelEn: string;
}[] = [
  {phaseId: 'intake', labelZh: '需求与目标', labelEn: 'Requirements'},
  {phaseId: 'architecture', labelZh: '架构与切分', labelEn: 'Architecture'},
  {phaseId: 'implementation', labelZh: '并行实现', labelEn: 'Implementation'},
  {phaseId: 'review', labelZh: '集成审校', labelEn: 'Review'},
];

/**
 * Compact Milestone Progress Spine pinned beneath the Task Room header.
 * Replaces 3 separate stage channels with one live lifecycle tracker + Twin Graph jump.
 */
export function MilestoneSpine({
  snapshot,
  selectedPhase,
  language,
  busy,
  onSelectPhaseFilter,
  onOpenTab,
  onDispatchThread,
}: MilestoneSpineProps): ReactElement {
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [scope, setScope] = useState('');

  const milestones = snapshot?.milestones.length
    ? snapshot.milestones
    : DEFAULT_MILESTONES.map((m, idx) => ({
        ...m,
        status: idx === 0 ? ('active' as const) : ('pending' as const),
        threadCount: 0,
        awaitingCount: 0,
      }));

  const blackboardCount = snapshot?.blackboard.length ?? 0;

  return (
    <div className="sl-milestone-wrap" data-testid="sd-milestone-spine">
      <div className="sl-milestone-row">
        <div className="sl-milestone-steps" role="tablist">
          {milestones.map((m, idx) => {
            const isFiltered = selectedPhase === m.phaseId;
            return (
              <div key={m.phaseId} className="sl-milestone-item-wrap">
                {idx > 0 ? (
                  <span className="sl-milestone-arrow" aria-hidden="true">
                    ›
                  </span>
                ) : null}
                <button
                  type="button"
                  role="tab"
                  aria-selected={isFiltered}
                  className={`sl-milestone-step is-${m.status} ${isFiltered ? 'is-filtered' : ''}`}
                  data-testid={`milestone-${m.phaseId}`}
                  onClick={() =>
                    onSelectPhaseFilter(isFiltered ? null : m.phaseId)
                  }
                >
                  <span className="sl-milestone-dot" aria-hidden="true" />
                  <span>{language === 'en' ? m.labelEn : m.labelZh}</span>
                  {m.threadCount > 0 ? (
                    <span className="sl-milestone-count">{m.threadCount}</span>
                  ) : null}
                </button>
              </div>
            );
          })}
        </div>

        <div className="sl-milestone-actions">
          {blackboardCount > 0 ? (
            <span
              className="sl-milestone-bb-meta"
              title={t(
                language,
                '任务级版本化共享黑板条目数（硬决议 + 模块契约）',
                'Shared versioned Blackboard entries (decisions + contracts)',
              )}
            >
              {t(
                language,
                `黑板 ${blackboardCount}`,
                `Blackboard ${blackboardCount}`,
              )}
            </span>
          ) : null}
          <button
            type="button"
            className="sl-milestone-btn"
            onClick={() => onOpenTab('board')}
          >
            {t(language, '双生图', 'Twin Graph')}
          </button>
          {onDispatchThread ? (
            <button
              type="button"
              className="sl-milestone-btn"
              data-testid="sd-dispatch-thread-toggle"
              disabled={busy}
              onClick={() => setCreating(prev => !prev)}
            >
              {t(language, '+ 派发线程', '+ Thread')}
            </button>
          ) : null}
        </div>
      </div>

      {creating && onDispatchThread ? (
        <form
          className="sl-dispatch-inline-form"
          onSubmit={e => {
            e.preventDefault();
            const cleanTitle = title.trim();
            if (!cleanTitle) return;
            const patterns = scope
              .split(',')
              .map(s => s.trim())
              .filter(Boolean);
            void onDispatchThread({
              title: cleanTitle,
              goal: cleanTitle,
              phaseId:
                selectedPhase ?? snapshot?.activePhase ?? 'implementation',
              fileScope: patterns,
            }).then(() => {
              setTitle('');
              setScope('');
              setCreating(false);
            });
          }}
        >
          <input
            type="text"
            className="sd-input"
            autoFocus
            value={title}
            onChange={e => setTitle(e.target.value)}
            placeholder={t(
              language,
              '线程任务名（如：支付回调幂等校验）',
              'Thread title (e.g. Payment webhook idempotency)',
            )}
          />
          <input
            type="text"
            className="sd-input"
            value={scope}
            onChange={e => setScope(e.target.value)}
            placeholder={t(
              language,
              '独占目录（可选，如 src/payments/**）',
              'Exclusive fileScope (optional, e.g. src/payments/**)',
            )}
          />
          <button
            type="submit"
            className="sl-outline-btn"
            style={{height: 28, fontSize: 12}}
            disabled={busy || !title.trim()}
          >
            {t(language, '派发', 'Dispatch')}
          </button>
        </form>
      ) : null}
    </div>
  );
}
