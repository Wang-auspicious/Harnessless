import type {KeyboardEvent, MouseEvent, ReactElement} from 'react';
import type {ThreadPullRequestMeta} from '../../../../shared/swarm-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {ClaudeShimmerText} from './ClaudeStreamCards.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {ThreadPrIcon} from './ThreadPrIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export type SessionCardState =
  'starting' | 'running' | 'idle' | 'done' | 'needs_you' | 'failed' | 'stopped';

export interface ClaudeSessionLaunchCardProps {
  readonly title: string;
  readonly caption?: string;
  readonly meta?: string;
  readonly state: SessionCardState;
  readonly language: StudioLang;
  readonly canOpen?: boolean;
  readonly onOpen?: () => void;
  readonly testId?: string;
  readonly threadId?: string;
  readonly pullRequest?: ThreadPullRequestMeta | null;
  readonly onOpenPr?: (pr: ThreadPullRequestMeta) => void;
}

export function ClaudeSessionLaunchCard({
  title,
  caption,
  meta,
  state,
  language,
  canOpen = true,
  onOpen,
  testId = 'claude-session-launch-card',
  threadId,
  pullRequest,
  onOpenPr,
}: ClaudeSessionLaunchCardProps): ReactElement {
  const isInteractive = Boolean(canOpen && onOpen);
  const isBusy = state === 'starting' || state === 'running';
  const trimmedCaption = caption?.trim() || undefined;
  const trimmedMeta = meta?.trim() || undefined;

  const statusText =
    state === 'needs_you'
      ? t(language, '等待确认', 'Needs your input')
      : state === 'failed'
        ? t(language, '失败', 'Failed')
        : state === 'stopped'
          ? t(language, '已停止', 'Stopped')
          : undefined;

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!isInteractive || !onOpen) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    onOpen();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!isInteractive || !onOpen) return;
    if (
      event.target === event.currentTarget &&
      (event.key === 'Enter' || event.key === ' ')
    ) {
      event.preventDefault();
      onOpen();
    }
  };

  return (
    <div
      className="claude-session-launch-wrap"
      data-testid={testId}
      data-swarm-thread-id={threadId}
      data-session-state={state}
    >
      <div
        className={`claude-session-launch-card${isInteractive ? ' is-interactive' : ''}`}
        role={isInteractive ? 'button' : undefined}
        tabIndex={isInteractive ? 0 : -1}
        aria-disabled={!isInteractive || undefined}
        aria-label={t(language, `打开线程 ${title}`, `Open session ${title}`)}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
      >
        <span className="claude-session-launch-surface" aria-hidden="true" />
        <div className="claude-session-launch-opener">
          <span className="claude-session-launch-copy">
            <ClaudeShimmerText
              text={title}
              active={isBusy}
              className="claude-session-launch-title"
            />
            {trimmedCaption ? (
              <span
                className="claude-session-launch-caption"
                title={trimmedCaption}
              >
                {trimmedCaption}
              </span>
            ) : null}
          </span>
          <span
            className={`claude-session-launch-right${trimmedCaption ? ' is-top' : ''}`}
          >
            {pullRequest ? (
              <ThreadPrIcon
                pr={pullRequest}
                language={language}
                onOpen={onOpenPr}
                size="xs"
              />
            ) : null}
            {trimmedMeta ? (
              <span className="claude-session-launch-meta" title={trimmedMeta}>
                {trimmedMeta}
              </span>
            ) : null}
            {statusText ? (
              <span
                className={`claude-session-launch-status is-${state}`}
                data-status={state}
              >
                {statusText}
              </span>
            ) : (
              <span
                className={`claude-session-launch-dot is-${state}`}
                aria-hidden="true"
              />
            )}
            {isInteractive ? (
              <span className="claude-session-launch-caret" aria-hidden="true">
                <CdsIcon name="CaretRight" size="xs" />
              </span>
            ) : null}
          </span>
        </div>
      </div>
    </div>
  );
}

export interface ClaudeSessionApprovalCardProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly promptText?: string;
  readonly language: StudioLang;
  readonly busy?: boolean;
  readonly onDeny: () => void;
  readonly onApprove: () => void;
  readonly testId?: string;
  readonly threadId?: string;
}

export function ClaudeSessionApprovalCard({
  title,
  subtitle,
  promptText,
  language,
  busy = false,
  onDeny,
  onApprove,
  testId = 'sd-swarm-thread-entry',
  threadId,
}: ClaudeSessionApprovalCardProps): ReactElement {
  return (
    <div
      className="claude-session-approval-wrap"
      data-testid={testId}
      data-swarm-thread-id={threadId}
      data-status="awaiting_human"
    >
      <div className="claude-needs-input-row">
        <span className="claude-needs-input-ring" aria-hidden="true" />
        <span className="claude-needs-input-pill">
          {t(language, '等待你的确认', 'Needs your input')}
        </span>
      </div>
      <div className="claude-session-approval-card" role="group">
        <div className="claude-session-approval-head">
          {language === 'en' ? (
            <>
              Allow starting the session <strong>“{title}”</strong>?
            </>
          ) : (
            <>
              允许启动并继续线程 <strong>「{title}」</strong>？
            </>
          )}
        </div>
        <div className="claude-session-approval-body">
          {subtitle ? (
            <div className="claude-session-approval-subtitle">{subtitle}</div>
          ) : null}
          {promptText ? (
            <div className="claude-session-approval-prompt">
              <MpMarkdown text={promptText} />
            </div>
          ) : null}
        </div>
        <div className="claude-session-approval-foot">
          <button
            type="button"
            className="claude-approval-btn is-secondary"
            data-testid="sd-swarm-reject-btn"
            disabled={busy}
            onClick={onDeny}
          >
            {t(language, '拒绝', 'Deny')}
          </button>
          <button
            type="button"
            className="claude-approval-btn is-primary"
            data-testid="sd-swarm-approve-btn"
            disabled={busy}
            onClick={onApprove}
          >
            <span>{t(language, '允许一次', 'Allow once')}</span>
            <kbd className="claude-approval-kbd" aria-hidden="true">
              Ctrl ↵
            </kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
