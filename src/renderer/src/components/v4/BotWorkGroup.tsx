import type {ReactElement} from 'react';
import type {SwarmThreadRecord} from '../../../../shared/swarm-types.ts';
import type {CollabPostRecord, PostAttachment} from '../../api/v4-types.ts';
import {MpMarkdown} from './MpMarkdown.tsx';
import {BotCandidateReview} from './BotCandidateReview.tsx';
import {
  BotProjectReferences,
  type OpenProjectReference,
} from './BotProjectReferences.tsx';
import {
  ClaudeSessionLaunchCard,
  type SessionCardState,
} from './ClaudeSessionLaunchCard.tsx';
import {
  SwarmThreadCard,
  type SwarmThreadCardProps,
} from './SwarmThreadCard.tsx';
import {t, type StudioLang} from './studioLocale.ts';

interface WorkerEntry {
  readonly thread: SwarmThreadRecord;
  readonly post: CollabPostRecord;
  readonly attachment: PostAttachment;
}

interface BotWork {
  readonly workers: WorkerEntry[];
  summary?: CollabPostRecord;
}

function workerCardState(
  status: SwarmThreadRecord['status'],
): SessionCardState {
  switch (status) {
    case 'queued':
      return 'starting';
    case 'running':
      return 'running';
    case 'done':
      return 'done';
    case 'failed':
      return 'failed';
    case 'awaiting_human':
      return 'needs_you';
    default:
      return 'idle';
  }
}

export function groupBotWork(
  posts: readonly CollabPostRecord[],
  threads: readonly SwarmThreadRecord[],
) {
  const byId = new Map(posts.map(post => [post.id, post]));
  const groups = new Map<string, BotWork>();
  const groupedRoots = new Set<string>();
  for (const thread of threads) {
    const source = thread.sourcePostId && byId.get(thread.sourcePostId);
    const post = byId.get(thread.rootPostId);
    if (
      !source ||
      source.authorKind !== 'human' ||
      !post ||
      post.channelId !== source.channelId
    )
      continue;
    const attachment = post.attachments.find(
      a => a.kind === 'swarm_thread' && a.swarmThreadId === thread.threadId,
    );
    if (!attachment) continue;
    const group = groups.get(source.id) ?? {workers: []};
    group.workers.push({thread, post, attachment});
    groups.set(source.id, group);
    groupedRoots.add(post.id);
  }
  for (const post of posts) {
    if (
      post.parentPostId &&
      post.authorId === 'agent-coordinator' &&
      (post.modelLabel === 'Bot Dispatch' ||
        post.attachments.some(item => item.kind === 'bot_summary'))
    ) {
      const source = byId.get(post.parentPostId);
      if (source?.authorKind !== 'human' || source.channelId !== post.channelId)
        continue;
      const group = groups.get(source.id) ?? {workers: []};
      group.summary = post;
      groups.set(source.id, group);
    }
  }
  return {groups, groupedRoots};
}

export function BotWorkGroup({
  work,
  language,
  busy,
  onOpen,
  onLaunchNativeTerminal,
  onResumeThread,
  onContinueFailedEdit,
  onRevalidateFailedEdit,
  onOpenProject,
}: {
  readonly work: BotWork;
  readonly language: StudioLang;
  readonly onOpen: (rootId: string) => void;
  readonly onOpenProject?: OpenProjectReference;
  readonly onContinueFailedEdit: (
    threadId: string,
    paths: readonly string[],
  ) => void;
  readonly onRevalidateFailedEdit: (threadId: string) => void;
} & Pick<
  SwarmThreadCardProps,
  'busy' | 'onLaunchNativeTerminal' | 'onResumeThread'
>): ReactElement {
  // Collapse superseded failed attempts for the same task title so retries show one clean settled row.
  const dedupedWorkers = (() => {
    const byTitle = new Map<string, WorkerEntry>();
    const retryCounts = new Map<string, number>();
    for (const entry of work.workers) {
      const key = entry.thread.title.trim().toLowerCase();
      retryCounts.set(key, (retryCounts.get(key) ?? 0) + 1);
      const prev = byTitle.get(key);
      if (!prev) {
        byTitle.set(key, entry);
      } else if (
        prev.thread.status === 'failed' &&
        entry.thread.status !== 'failed'
      ) {
        byTitle.set(key, entry);
      } else if (
        entry.thread.status !== 'failed' ||
        prev.thread.status === 'failed'
      ) {
        byTitle.set(key, entry);
      }
    }
    return [...byTitle.entries()].map(([key, entry]) => ({
      entry,
      attempts: retryCounts.get(key) ?? 1,
    }));
  })();

  return (
    <section
      className="cds-bot-work"
      aria-label={t(language, 'Bot 分工', 'Bot assignments')}
    >
      {dedupedWorkers.length > 0 && (
        <div className="claude-session-launch-stack">
          {dedupedWorkers.map(
            ({entry: {thread, post, attachment}, attempts}) => {
              const summaryLine = thread.summary?.trim();
              const caption =
                summaryLine && summaryLine !== thread.title.trim()
                  ? summaryLine
                  : attempts > 1
                    ? t(
                        language,
                        `第 ${attempts} 次尝试`,
                        `Attempt ${attempts}`,
                      )
                    : undefined;
              const meta =
                thread.modelLabel?.trim() ||
                (post.modelLabel && post.modelLabel !== 'Bot Dispatch'
                  ? post.modelLabel
                  : undefined);
              return (
                <div
                  className="claude-session-launch-item"
                  data-status={thread.status}
                  key={thread.threadId}
                >
                  <ClaudeSessionLaunchCard
                    title={thread.title}
                    caption={caption}
                    meta={meta}
                    state={workerCardState(thread.status)}
                    language={language}
                    threadId={thread.threadId}
                    pullRequest={thread.pullRequest}
                    canOpen
                    onOpen={() => onOpen(post.id)}
                  />
                  <SwarmThreadCard
                    attachment={attachment}
                    liveThread={thread}
                    replyCount={post.replyCount ?? 0}
                    language={language}
                    busy={busy}
                    onOpenThread={() => onOpen(post.id)}
                    onLaunchNativeTerminal={onLaunchNativeTerminal}
                    onResumeThread={onResumeThread}
                  />
                  {thread.scopedCandidateAvailable && (
                    <BotCandidateReview
                      sessionId={thread.sessionId}
                      threadId={thread.threadId}
                      language={language}
                    />
                  )}
                  {thread.status === 'failed' &&
                    !!thread.resumePaths?.length && (
                      <div className="cds-bot-worker-actions">
                        <button
                          type="button"
                          className="sd-btn"
                          data-testid="continue-failed-bot-edit"
                          disabled={busy}
                          onClick={() =>
                            onContinueFailedEdit(
                              thread.threadId,
                              thread.resumePaths ?? [],
                            )
                          }
                        >
                          {t(
                            language,
                            '续修失败提案',
                            'Continue failed proposal',
                          )}
                        </button>
                        <button
                          type="button"
                          className="sd-btn"
                          data-testid="revalidate-failed-bot-edit"
                          disabled={busy}
                          title={t(
                            language,
                            '在编辑框填写重验指令。发送后只运行原验收命令。',
                            'Fill the composer with a request to re-run the original verification command.',
                          )}
                          onClick={() =>
                            onRevalidateFailedEdit(thread.threadId)
                          }
                        >
                          {t(
                            language,
                            '按原命令重新验证',
                            'Re-run original verification',
                          )}
                        </button>
                      </div>
                    )}
                </div>
              );
            },
          )}
        </div>
      )}
      {work.summary && (
        <div className="cds-editorial-body mp-chat-answer">
          <MpMarkdown text={work.summary.content} />
          <BotProjectReferences
            post={work.summary}
            language={language}
            onOpenProject={onOpenProject}
          />
        </div>
      )}
    </section>
  );
}
