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

const statusText = {
  queued: ['排队中', 'Queued'],
  running: ['进行中', 'Running'],
  done: ['已完成', 'Done'],
  failed: ['失败', 'Failed'],
  awaiting_human: ['待确认', 'Needs input'],
} as const;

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

  const completed = dedupedWorkers.filter(
    ({entry}) => entry.thread.status === 'done',
  ).length;
  const failed = dedupedWorkers.filter(
    ({entry}) => entry.thread.status === 'failed',
  ).length;
  const waiting = dedupedWorkers.filter(
    ({entry}) => entry.thread.status === 'awaiting_human',
  ).length;
  return (
    <section
      className="cds-bot-work"
      aria-label={t(language, 'Bot 分工', 'Bot assignments')}
    >
      {dedupedWorkers.length > 0 && (
        <details>
          <summary>
            <span className="cds-bot-work-summary-title">
              {completed === dedupedWorkers.length
                ? language === 'en'
                  ? `Ran ${dedupedWorkers.length} sub-thread${dedupedWorkers.length === 1 ? '' : 's'}`
                  : `已完成 ${dedupedWorkers.length} 个子线程`
                : language === 'en'
                  ? `Running ${dedupedWorkers.length} sub-threads (${completed}/${dedupedWorkers.length} done)`
                  : `子线程执行 ${completed}/${dedupedWorkers.length}`}
            </span>
            <span className="cds-bot-work-summary-trail">
              {dedupedWorkers.slice(0, 3).map(({entry}, index) => (
                <span key={entry.thread.threadId}>
                  {index > 0 ? ' · ' : ''}
                  {entry.thread.title}
                </span>
              ))}
            </span>
            {failed > 0 && (
              <span className="is-failed">
                {failed} {t(language, '项失败', 'failed')}
              </span>
            )}
            {waiting > 0 && (
              <span className="is-waiting">
                {waiting} {t(language, '项待确认', 'need input')}
              </span>
            )}
          </summary>
          {dedupedWorkers.map(
            ({entry: {thread, post, attachment}, attempts}) => (
              <div
                className="cds-bot-worker"
                data-status={thread.status}
                key={thread.threadId}
              >
                <div className="cds-bot-worker-heading">
                  <span className="cds-bot-worker-name">
                    <span className="cds-bot-worker-dot" aria-hidden="true" />
                    <strong>{thread.title}</strong>
                    {attempts > 1 && (
                      <small
                        style={{color: 'var(--ac-text-tertiary)', fontSize: 11}}
                      >
                        {t(
                          language,
                          `第 ${attempts} 次尝试`,
                          `attempt ${attempts}`,
                        )}
                      </small>
                    )}
                  </span>
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <button
                      type="button"
                      className="cds-thread-link-btn"
                      onClick={() => onOpen(post.id)}
                    >
                      {t(language, '查看线程记录', 'Open transcript')}
                    </button>
                    <span className="cds-bot-worker-status">
                      {t(
                        language,
                        statusText[thread.status][0],
                        statusText[thread.status][1],
                      )}
                    </span>
                  </div>
                </div>
                <div className="cds-bot-worker-card">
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
                </div>
                {thread.scopedCandidateAvailable && (
                  <BotCandidateReview
                    sessionId={thread.sessionId}
                    threadId={thread.threadId}
                    language={language}
                  />
                )}
                {thread.status === 'failed' && !!thread.resumePaths?.length && (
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
                      {t(language, '续修失败提案', 'Continue failed proposal')}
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
                      onClick={() => onRevalidateFailedEdit(thread.threadId)}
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
            ),
          )}
        </details>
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
