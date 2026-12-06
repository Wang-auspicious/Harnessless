import {useState, type ReactElement} from 'react';
import type {
  BackgroundTaskRecord,
  CompactionNoticePayload,
  TurnWrapUpOption,
  TurnWrapUpPayload,
} from '../../../../shared/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface TurnWrapUpCardProps {
  readonly postId: string;
  readonly wrapUp: TurnWrapUpPayload;
  readonly language: StudioLang;
  readonly busy?: boolean;
  readonly onRespond?: (
    postId: string,
    wrapUpId: string,
    option: TurnWrapUpOption,
  ) => Promise<void> | void;
}

/**
 * Dual-state turn continuation prompt:
 * - Unanswered: renders as an interactive approval-style prompt card (`Needs your input`).
 * - Settled: collapses into the compact settled recap row with the selected continuation bullet.
 */
export function TurnWrapUpCard({
  postId,
  wrapUp,
  language,
  busy = false,
  onRespond,
}: TurnWrapUpCardProps): ReactElement {
  const [expanded, setExpanded] = useState(true);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const isSettled = Boolean(wrapUp.settledAt || wrapUp.selectedOptionId);

  if (isSettled) {
    const selectedText =
      wrapUp.selectedLabel ||
      wrapUp.options.find(o => o.id === wrapUp.selectedOptionId)?.label ||
      wrapUp.selectedOptionId ||
      t(language, '是的，继续', 'Yes, continue');
    return (
      <div
        className="cds-settled-turn-box"
        data-testid="turn-wrap-up-settled"
        data-wrap-up-id={wrapUp.id}
      >
        <button
          type="button"
          className="cds-settled-turn-head"
          aria-expanded={expanded}
          onClick={() => setExpanded(prev => !prev)}
        >
          <span className="cds-settled-turn-question">{wrapUp.question}</span>
          <CdsIcon
            name={expanded ? 'CaretDown' : 'CaretRight'}
            size="xs"
            className="cds-settled-turn-caret"
          />
        </button>
        {expanded && wrapUp.summary ? (
          <div className="cds-settled-turn-summary">{wrapUp.summary}</div>
        ) : null}
        <div className="cds-settled-turn-choice">
          <span className="cds-settled-turn-bullet" aria-hidden="true">
            •
          </span>
          <span>{selectedText}</span>
        </div>
      </div>
    );
  }

  return (
    <div
      className="claude-session-approval-wrap"
      data-testid="turn-wrap-up-pending"
      data-wrap-up-id={wrapUp.id}
    >
      <div className="claude-needs-input-row">
        <span className="claude-needs-input-ring" aria-hidden="true" />
        <span className="claude-needs-input-pill">
          {t(language, '等待你的确认', 'Needs your input')}
        </span>
      </div>
      <div className="claude-session-approval-card" role="group">
        <div className="claude-session-approval-head">{wrapUp.question}</div>
        {wrapUp.summary ? (
          <div className="claude-session-approval-body">
            <div className="claude-session-approval-subtitle">
              {wrapUp.summary}
            </div>
          </div>
        ) : null}
        <div className="claude-session-approval-foot">
          {wrapUp.options.map((opt, idx) => {
            const isPrimary =
              opt.style === 'primary' ||
              (opt.style === undefined && idx === wrapUp.options.length - 1);
            return (
              <button
                key={opt.id}
                type="button"
                className={`claude-approval-btn ${isPrimary ? 'is-primary' : 'is-secondary'}`}
                data-testid={`wrap-up-option-${opt.id}`}
                disabled={busy || submittingId !== null}
                onClick={() => {
                  if (!onRespond) return;
                  setSubmittingId(opt.id);
                  void Promise.resolve(
                    onRespond(postId, wrapUp.id, opt),
                  ).finally(() => setSubmittingId(null));
                }}
              >
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function BackgroundCommandRow({
  task,
  language,
  onInspect,
}: {
  readonly task: BackgroundTaskRecord;
  readonly language: StudioLang;
  readonly onInspect?: (taskId: string) => void;
}): ReactElement {
  const isFailed = task.status === 'failed';
  const isRunning = task.status === 'running';
  const lead = isFailed
    ? t(language, 'Background command failed', 'Background command failed')
    : isRunning
      ? t(language, 'Background command running', 'Background command running')
      : t(
          language,
          'Background command completed',
          'Background command completed',
        );
  const exitSuffix =
    typeof task.exitCode === 'number' && isFailed
      ? `: exit code ${task.exitCode}`
      : '';

  return (
    <button
      type="button"
      className={`cds-bg-cmd-row is-${task.status}`}
      data-testid="background-command-row"
      data-task-id={task.id}
      data-status={task.status}
      onClick={() => onInspect?.(task.id)}
    >
      <span className={`cds-bg-cmd-lead is-${task.status}`}>{lead}</span>
      <span className="cds-bg-cmd-sep" aria-hidden="true">
        ·
      </span>
      <span className="cds-bg-cmd-desc">
        {task.title}
        {exitSuffix}
      </span>
    </button>
  );
}

export function SessionCompactedDivider({
  compaction,
  language,
}: {
  readonly compaction: CompactionNoticePayload;
  readonly language: StudioLang;
}): ReactElement {
  const formatted =
    compaction.fromTokens >= 1000
      ? `${(compaction.fromTokens / 1000).toFixed(1)}K`
      : String(compaction.fromTokens);
  return (
    <div
      className="cds-compacted-divider"
      data-testid="session-compacted-divider"
    >
      {t(
        language,
        `Compacted session · from ${formatted} tokens`,
        `Compacted session · from ${formatted} tokens`,
      )}
    </div>
  );
}
