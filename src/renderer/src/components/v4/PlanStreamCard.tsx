import {useEffect, useState, type ReactElement} from 'react';
import type {ConversationPlanItem} from '../../../../shared/v4-types.ts';
import {readTracePlan} from '../../../../main/orchestration/conversation-plan.ts';
import type {
  ChiefTurnLiveState,
  CollabPostRecord,
  UnifiedThreadProjection,
  UnreadQueueItem,
} from '../../api/v4-types.ts';
import planMarks from './assets/claude-plan-marks.json';
import {t, type StudioLang} from './studioLocale.ts';

export type PlanPhase =
  'working' | 'waiting' | 'interrupted' | 'stale' | 'settled';

export function planFromPost(
  post: CollabPostRecord,
): readonly ConversationPlanItem[] | null {
  const attachment = [...post.attachments]
    .reverse()
    .find(att => att.kind === 'tool_trace' && att.traceMode === 'plan');
  return attachment ? readTracePlan(attachment) : null;
}

export function chiefPlanPhase(turn?: ChiefTurnLiveState | null): PlanPhase {
  if (!turn || turn.phase === 'done') return 'settled';
  if (turn.phase === 'stalled' || turn.phase === 'failed') return 'interrupted';
  return turn.phase === 'waiting_workers' ? 'waiting' : 'working';
}

export function threadPlanPhase(thread: UnifiedThreadProjection): PlanPhase {
  if (
    thread.status === 'failed' ||
    thread.status === 'interrupted' ||
    thread.status === 'paused' ||
    thread.isStalled ||
    thread.error
  )
    return 'interrupted';
  if (['waiting', 'awaiting_human'].includes(thread.status)) return 'waiting';
  return ['starting', 'running', 'monitoring'].includes(thread.status)
    ? 'working'
    : 'settled';
}

// A saved provider snapshot describes steps, not whether its owner is still running.
export function queuedPlanPhase(
  post: CollabPostRecord,
  queue: readonly UnreadQueueItem[],
): PlanPhase {
  if (!post.id.startsWith('plan-reply-') || post.content.trim())
    return 'settled';
  const id = post.id.slice('plan-reply-'.length);
  return queue.some(
    item =>
      item.id === id &&
      item.sessionId === post.sessionId &&
      item.status === 'processing',
  )
    ? 'working'
    : 'settled';
}

function markFor(item: ConversationPlanItem, working: boolean) {
  if (item.status === 'pending') return planMarks.Placeholder;
  if (item.status === 'completed') return planMarks.CheckCircleFilled;
  return working ? planMarks.Spinner : planMarks.DotsCircle;
}

export function PlanStreamCard({
  items,
  language,
  phase,
  planId,
}: {
  readonly items?: readonly ConversationPlanItem[] | null;
  readonly planId: string;
  readonly language: StudioLang;
  readonly phase: PlanPhase;
}): ReactElement | null {
  const working = phase === 'working';
  const visible = Boolean(
    items?.length &&
    phase !== 'settled' &&
    ((phase !== 'interrupted' && phase !== 'stale') ||
      items.some(item => item.status !== 'completed')),
  );
  const [last, setLast] = useState<{
    id: string;
    items: readonly ConversationPlanItem[];
  } | null>(null);
  // The Code tail retains the last working snapshot only while its exit is running.
  useEffect(() => {
    if (visible && items)
      setLast(working || phase === 'stale' ? {id: planId, items} : null);
  }, [items, planId, visible, working, phase]);
  const closing = !visible && last?.id === planId;
  useEffect(() => {
    if (!closing) return;
    if (
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.reduceMotion === 'true'
    ) {
      setLast(null);
      return;
    }
    const timer = window.setTimeout(() => setLast(null), 200);
    return () => window.clearTimeout(timer);
  }, [closing, planId]);
  const shown = visible ? items : closing ? last.items : null;
  if (!shown?.length) return null;
  const active = shown.findIndex(item => item.status === 'in_progress');
  const incomplete = shown.findIndex(item => item.status !== 'completed');
  const focus =
    active >= 0 ? active : incomplete >= 0 ? incomplete : shown.length;
  const limit = 12;
  const first = Math.max(0, Math.min(focus - 1, shown.length - limit));
  const rest = shown
    .slice(first + limit)
    .filter(item => item.status !== 'completed').length;
  return (
    <div
      className="chat-plan-presence"
      data-closing={!visible || undefined}
      aria-hidden={!visible || undefined}
    >
      <div className="chat-plan-clip">
        <section
          className="chat-plan"
          data-testid="stream-plan-list-card"
          data-plan-phase={phase}
          aria-label={t(language, '执行计划', 'Task plan')}
        >
          {phase === 'stale' && (
            <p className="chat-plan-count">
              {t(
                language,
                '上条消息之前的计划',
                'Plan from before your last message',
              )}
            </p>
          )}
          {first > 0 && (
            <p className="chat-plan-count">
              {t(
                language,
                `前面还有 ${first} 项`,
                `${first} earlier ${first === 1 ? 'step' : 'steps'}`,
              )}
            </p>
          )}
          <ul className="chat-plan-list" role="list">
            {shown.slice(first, first + limit).map((item, index) => (
              <li
                key={first + index}
                className="chat-plan-step"
                data-state={item.status}
                aria-current={
                  working && item.status === 'in_progress' ? 'step' : undefined
                }
              >
                <div className="chat-plan-row">
                  <span
                    className="chat-plan-mark"
                    aria-hidden="true"
                    dangerouslySetInnerHTML={{
                      __html: markFor(item, working && visible),
                    }}
                  />
                  <span className="mp-visually-hidden">
                    {item.status === 'completed'
                      ? t(language, '已完成', 'Completed')
                      : item.status === 'pending'
                        ? t(language, '待处理', 'Pending')
                        : working
                          ? t(language, '进行中', 'In progress')
                          : t(language, '已暂停或等待处理', 'On hold')}{' '}
                  </span>
                  <span className="chat-plan-label">{item.content}</span>
                </div>
              </li>
            ))}
          </ul>
          {rest > 0 && (
            <p className="chat-plan-count">
              {t(language, `后面还有 ${rest} 项待处理`, `${rest} more to go`)}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
