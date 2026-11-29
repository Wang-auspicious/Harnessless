import type {ReactElement} from 'react';
import type {SwarmThreadRecord} from '../../../../src/shared/swarm-types.ts';
import type {PostAttachment} from '../../api/v4-types.ts';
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
 * Minimalist single-entry Swarm Thread footer inside a flat borderless row.
 * Clicking opens the thread drawer; optionally launches a real native CLI PTY
 * terminal tab for direct handoff into agy / codex / pi / claude.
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

  return (
    <div
      className="sl-swarm-inline-footer"
      data-testid="sd-swarm-thread-entry"
      data-swarm-thread-id={threadId}
    >
      {isAwaiting && threadId && onResumeThread ? (
        <div
          className="sl-action-btn-row"
          style={{marginTop: 2, marginBottom: 4}}
        >
          <button
            type="button"
            className="sl-outline-btn"
            data-testid="sd-swarm-approve-btn"
            disabled={busy}
            onClick={() => void onResumeThread(threadId, 'approve')}
          >
            {t(language, '同意放行', 'Yes')}
          </button>
          <button
            type="button"
            className="sl-outline-btn"
            data-testid="sd-swarm-reject-btn"
            disabled={busy}
            onClick={() => void onResumeThread(threadId, 'reject')}
          >
            {t(language, '拒绝', 'No')}
          </button>
        </div>
      ) : null}

      <div className="sl-swarm-meta-strip">
        <button
          type="button"
          className="sl-swarm-open-link"
          data-testid="sd-swarm-open-btn"
          onClick={onOpenThread}
        >
          <span>
            {replyCount > 0
              ? t(
                  language,
                  `查看线程执行过程 (${replyCount})`,
                  `Open thread (${replyCount})`,
                )
              : t(language, '进入线程', 'Open thread')}
          </span>
        </button>

        {liveThread && onLaunchNativeTerminal ? (
          <button
            type="button"
            className="sl-swarm-open-link"
            data-testid="sd-swarm-pty-btn"
            style={{opacity: 0.85, fontWeight: 500}}
            onClick={() => onLaunchNativeTerminal(liveThread)}
          >
            {t(language, '原生终端接管', 'Open in CLI terminal')}
          </button>
        ) : null}

        {fileScope.length > 0 ? (
          <code className="sl-swarm-scope-tag">{fileScope[0]}</code>
        ) : null}
      </div>
    </div>
  );
}
