import {useEffect, useId, useRef, useState, type ReactNode} from 'react';
import type {CollabPostRecord} from '../../api/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './message-actions.css';

interface MessageActionsProps {
  post: CollabPostRecord;
  timeLabel: string;
  language: StudioLang;
  busy: boolean;
  lastPostId?: string;
  onHistory: (
    action: 'rewind' | 'fork',
    post: CollabPostRecord,
    lastPostId?: string,
  ) => Promise<boolean>;
  focusComposer: () => void;
}

function ActionTip({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children: ReactNode;
}) {
  return (
    <span className="history-tip">
      {children}
      <span role="tooltip" className="history-tip-popup">
        {title}
        {detail && <small>{detail}</small>}
      </span>
    </span>
  );
}

export function MessageActions({
  post,
  timeLabel,
  language,
  busy,
  lastPostId,
  onHistory,
  focusComposer,
}: MessageActionsProps) {
  const human = post.authorKind === 'human';
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>(
    'idle',
  );
  const copyRequest = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const expectedTail = useRef<string | undefined>(undefined);
  const titleId = useId();
  const copyLabel = t(language, '复制', 'Copy');
  const successLabel = t(language, '已复制', 'Copied');
  const rewindLabel = t(language, '回退到这里', 'Rewind to here');
  const forkLabel = t(language, '从这里分叉', 'Fork from here');
  const rewindDetail = t(
    language,
    '从对话中移除这条消息和之后的消息。',
    'Takes this message and everything after it out of the conversation.',
  );
  const forkDetail = t(
    language,
    '从这里开启新会话，保留当前会话。',
    'Starts a new session from this point. This one stays as it is.',
  );
  useEffect(
    () => () => {
      copyRequest.current++;
      window.clearTimeout(timer.current);
    },
    [],
  );

  async function copy(button: HTMLButtonElement) {
    const request = ++copyRequest.current;
    window.clearTimeout(timer.current);
    const text = post.content.trim();
    const rendered = button
      .closest('article')
      ?.querySelector('.mp-chat-markdown')
      ?.cloneNode(true);
    const fragment = rendered instanceof HTMLElement ? rendered : null;
    fragment?.querySelectorAll('button').forEach(button => button.remove());
    const html = fragment?.innerHTML;
    try {
      if (
        html &&
        typeof ClipboardItem !== 'undefined' &&
        navigator.clipboard?.write
      ) {
        try {
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/plain': new Blob([text], {type: 'text/plain'}),
              'text/html': new Blob([html], {type: 'text/html'}),
            }),
          ]);
        } catch {
          if (copyRequest.current !== request) return;
          await navigator.clipboard.writeText(text);
        }
      } else {
        await navigator.clipboard.writeText(text);
      }
      if (copyRequest.current !== request) return;
      setCopyState('copied');
    } catch {
      if (copyRequest.current !== request) return;
      setCopyState('error');
    }
    timer.current = window.setTimeout(
      () => setCopyState('idle'),
      human ? 1200 : 2000,
    );
  }

  const sent = Date.parse(post.createdAt);
  const [now, setNow] = useState(Date.now);
  const age = now - sent;
  const relative = age > -60000 && age < 3510000;
  useEffect(() => {
    if (!relative) return;
    const id = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(1, Math.min(60000 - ((age + 30000) % 60000), 3510000 - age)),
    );
    return () => window.clearTimeout(id);
  }, [age, relative]);
  const clock = new Date(sent);
  const fullTime = clock.toLocaleString(
    language,
    relative
      ? {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        }
      : {dateStyle: 'full', timeStyle: 'medium'},
  );
  const minutes = Math.round(age / 60000);
  const label = relative
    ? minutes <= 0
      ? t(language, '刚刚', 'now')
      : new Intl.RelativeTimeFormat(language, {style: 'narrow'}).format(
          -minutes,
          'minute',
        )
    : timeLabel;
  const time = (
    <span className="history-action-time">
      {human && (
        <span title={t(language, '已送达', 'Delivered')}>
          <CdsIcon name="CheckDouble" size="xs" />
        </span>
      )}
      <time title={fullTime} dateTime={post.createdAt} aria-label={fullTime}>
        {label}
      </time>
    </span>
  );
  return (
    <div className="history-actions" data-align={human ? 'user' : 'assistant'}>
      {human && time}
      <ActionTip title={copyState === 'copied' ? successLabel : copyLabel}>
        <button
          type="button"
          className="history-action"
          onClick={event => void copy(event.currentTarget)}
          aria-label={
            human
              ? t(language, '复制消息', 'Copy message')
              : t(language, '复制回复', 'Copy reply')
          }
        >
          <CdsIcon name={copyState === 'copied' ? 'Check' : 'Copy'} size="xs" />
        </button>
      </ActionTip>
      <span
        className={
          copyState === 'error' ? 'history-copy-error' : 'history-sr-only'
        }
        role="status"
      >
        {copyState === 'error'
          ? t(language, '复制失败', 'Copy failed')
          : copyState === 'copied'
            ? successLabel
            : ''}
      </span>
      {human && (
        <ActionTip title={rewindLabel} detail={rewindDetail}>
          <button
            type="button"
            className="history-action"
            disabled={busy}
            aria-label={rewindLabel}
            onClick={() => {
              expectedTail.current = lastPostId;
              dialog.current?.showModal();
            }}
          >
            <CdsIcon name="ArrowCounterClockwise" size="xs" />
          </button>
        </ActionTip>
      )}
      <ActionTip title={forkLabel} detail={forkDetail}>
        <button
          type="button"
          className="history-action"
          disabled={busy}
          aria-label={forkLabel}
          onClick={() => void onHistory('fork', post)}
        >
          <CdsIcon name="ArrowSplitRight" size="xs" />
        </button>
      </ActionTip>
      {!human && time}
      {human && (
        <dialog
          ref={dialog}
          className="history-dialog"
          aria-labelledby={titleId}
          onClick={event => {
            if (event.target === dialog.current) dialog.current?.close();
          }}
        >
          <div className="history-dialog-content">
            <h2 id={titleId}>
              {t(language, '回退到这条消息？', 'Rewind to this message?')}
            </h2>
            <blockquote>{post.content.slice(0, 600)}</blockquote>
            <p>
              {t(
                language,
                '这条消息和后续消息将从当前对话中移除。原文会回到输入框，工作区文件会保留。',
                'This message and everything after it will be removed. Its text returns to the composer. Workspace files are kept.',
              )}
            </p>
            <footer>
              <button
                type="button"
                autoFocus
                onClick={() => dialog.current?.close()}
              >
                {t(language, '取消', 'Cancel')}
              </button>
              <button
                type="button"
                className="history-confirm"
                disabled={busy}
                onClick={async () => {
                  dialog.current?.close();
                  if (await onHistory('rewind', post, expectedTail.current))
                    focusComposer();
                }}
              >
                {t(language, '回退', 'Rewind')}
              </button>
            </footer>
          </div>
        </dialog>
      )}
    </div>
  );
}
