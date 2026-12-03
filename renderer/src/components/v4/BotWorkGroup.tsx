import type {ReactElement} from 'react';
import type {SwarmThreadRecord} from '../../../../src/shared/swarm-types.ts';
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
  const completed = work.workers.filter(
    ({thread}) => thread.status === 'done',
  ).length;
  const failed = work.workers.filter(
    ({thread}) => thread.status === 'failed',
  ).length;
  const waiting = work.workers.filter(
    ({thread}) => thread.status === 'awaiting_human',
  ).length;
  return (
    <section
      className="cds-bot-work"
      aria-label={t(language, 'Bot 分工', 'Bot assignments')}
    >
      {work.workers.length > 0 && (
        <details>
          <summary>
            <span className="cds-bot-work-summary-title">
              <span className="cds-bot-work-status-dot" aria-hidden="true" />
              {t(language, '后台协作', 'Background work')}
            </span>
            <span className="cds-bot-work-summary-progress">
              <strong>
                {completed}/{work.workers.length}
              </strong>{' '}
              {t(language, '已完成', 'done')}
            </span>
            <span className="cds-bot-work-summary-trail">
              {t(language, 'Harnessless Bot → ', 'Harnessless Bot → ')}
              {work.workers.slice(0, 3).map(({thread}, index) => (
                <span key={thread.threadId}>
                  {index > 0 ? ' · ' : ''}
                  {thread.title}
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
          {work.workers.map(({thread, post, attachment}) => (
            <div
              className="cds-bot-worker"
              data-status={thread.status}
              key={thread.threadId}
            >
              <div className="cds-bot-worker-heading">
                <span className="cds-bot-worker-name">
                  <span className="cds-bot-worker-dot" aria-hidden="true" />
                  <strong>{thread.title}</strong>
                </span>
                <span className="cds-bot-worker-status">
                  {t(
                    language,
                    statusText[thread.status][0],
                    statusText[thread.status][1],
                  )}
                </span>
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
          ))}
        </details>
      )}
      {work.summary && (
        <div className="cds-editorial-body">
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
