import type {ReactElement} from 'react';
import type {SwarmThreadRecord} from '../../../../shared/swarm-types.ts';
import type {PostAttachment} from '../../api/v4-types.ts';
import {ClaudeSessionApprovalCard} from './ClaudeSessionLaunchCard.tsx';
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

export function SwarmThreadCard({
  attachment,
  liveThread,
  language,
  busy,
  onResumeThread,
}: SwarmThreadCardProps): ReactElement | null {
  const threadId = liveThread?.threadId ?? attachment.swarmThreadId ?? '';
  const status = liveThread?.status ?? attachment.swarmStatus ?? 'done';
  const fileScope = liveThread?.fileScope ?? attachment.swarmFileScope ?? [];
  const isAwaiting = status === 'awaiting_human';
  const title = liveThread?.title ?? attachment.title;

  if (!isAwaiting || !threadId || !onResumeThread) {
    return null;
  }

  const subtitle =
    fileScope.length > 0
      ? t(
          language,
          `在独立工作树中运行 · ${fileScope[0]}`,
          `Works in its own worktree · ${fileScope[0]}`,
        )
      : t(language, '在独立工作树中运行', 'Works in its own worktree');

  return (
    <ClaudeSessionApprovalCard
      title={title}
      subtitle={subtitle}
      promptText={liveThread?.humanGatePrompt ?? undefined}
      language={language}
      busy={busy}
      threadId={threadId}
      onDeny={() => void onResumeThread(threadId, 'reject')}
      onApprove={() => void onResumeThread(threadId, 'approve')}
    />
  );
}
