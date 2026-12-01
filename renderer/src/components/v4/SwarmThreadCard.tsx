import type {ReactElement} from 'react';
import type {SwarmThreadRecord} from '../../../../src/shared/swarm-types.ts';
import type {PostAttachment} from '../../api/v4-types.ts';
import {MpMarkdown} from './MpMarkdown.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface SwarmThreadCardProps {
  readonly attachment: PostAttachment;
  readonly liveThread?: SwarmThreadRecord;
  readonly replyCount: number;
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly onOpenThread: () => void;
  readonly onLaunchNativeTerminal?: (thread: SwarmThreadRecord) => void;
  readonly onResumeThread?: (
    threadId: string,
    decision: 'approve' | 'reject',
  ) => Promise<void>;
}

/**
 * Calm Claude Desktop inline thread & decision surface.
 * Replaces loud Slack blue links with a quiet clay hairline disclosure and
 * McpToolDecisionCard-inspired single-question confirmation when human input is needed.
 */
export function SwarmThreadCard({
  attachment,
  liveThread,
  replyCount,
  language,
  busy,
  onOpenThread,
  onLaunchNativeTerminal,
  onResumeThread,
}: SwarmThreadCardProps): ReactElement {
  const threadId = liveThread?.threadId ?? attachment.swarmThreadId ?? '';
  const status = liveThread?.status ?? attachment.swarmStatus ?? 'done';
  const fileScope = liveThread?.fileScope ?? attachment.swarmFileScope ?? [];
  const isAwaiting = status === 'awaiting_human';
  const title = liveThread?.title ?? attachment.title;

  return (
    <div
      className="cds-thread-disclosure"
      data-testid="sd-swarm-thread-entry"
      data-swarm-thread-id={threadId}
      data-status={status}
    >
      {isAwaiting && threadId && onResumeThread ? (
        <div className="cds-decision-card">
          <div className="cds-decision-head">
            <div>
              <span className="cds-decision-kicker">
                <span className="cds-decision-icon" aria-hidden="true">
                  !
                </span>
                {t(language, 'Decision · 等待拍板', 'Decision · Needs input')}
              </span>
              <span className="cds-decision-title">
                <span>{title}</span>
              </span>
            </div>
            <span className="cds-decision-badge">
              {t(language, '等待拍板', 'Needs decision')}
            </span>
          </div>
          {liveThread?.humanGatePrompt ? (
            <div className="cds-decision-body">
              <MpMarkdown text={liveThread.humanGatePrompt} />
              {fileScope.length > 0 ? (
                <code className="cds-decision-scope">{fileScope[0]}</code>
              ) : null}
            </div>
          ) : null}
          <div className="cds-decision-foot">
            <button
              type="button"
              className="cds-btn is-sm is-danger"
              data-testid="sd-swarm-reject-btn"
              disabled={busy}
              onClick={() => void onResumeThread(threadId, 'reject')}
            >
              {t(language, '暂缓 / 拒绝', 'Decline')}
            </button>
            <button
              type="button"
              className="cds-btn is-sm is-primary"
              data-testid="sd-swarm-approve-btn"
              disabled={busy}
              onClick={() => void onResumeThread(threadId, 'approve')}
            >
              {t(language, '同意放行', 'Approve & Continue')}
            </button>
          </div>
        </div>
      ) : null}

      <div className="cds-thread-meta-row">
        <button
          type="button"
          className="cds-thread-link-btn"
          data-testid="sd-swarm-open-btn"
          onClick={onOpenThread}
        >
          <span>
            {replyCount > 0
              ? t(
                  language,
                  `展开线程详情 (${replyCount})`,
                  `Inspect thread (${replyCount})`,
                )
              : t(language, '展开线程详情', 'Inspect thread')}
          </span>
        </button>

        {liveThread && onLaunchNativeTerminal ? (
          <button
            type="button"
            className="cds-thread-link-btn"
            data-testid="sd-swarm-pty-btn"
            onClick={() => onLaunchNativeTerminal(liveThread)}
          >
            {t(language, '终端接管', 'Open CLI terminal')}
          </button>
        ) : null}

        {fileScope.length > 0 ? (
          <code className="sl-swarm-scope-tag">{fileScope[0]}</code>
        ) : null}
      </div>
    </div>
  );
}
