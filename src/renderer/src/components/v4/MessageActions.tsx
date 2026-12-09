import {useChapterPin} from './TranscriptChapters.tsx';
import {useEffect, useId, useRef, useState, type ReactNode} from 'react';
import type {CollabPostRecord} from '../../api/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './message-actions.css';

export type ActionMessage = Pick<
  CollabPostRecord,
  'sessionId' | 'id' | 'authorKind' | 'createdAt' | 'content' | 'readBy'
>;
export interface MessageHistoryCapabilities {
  readonly rewind: boolean;
  readonly fork: boolean;
}

interface MessageActionsProps<T extends ActionMessage> {
  post: T;
  timeLabel: string;
  language: StudioLang;
  busy: boolean;
  lastPostId?: string;
  capabilities?: MessageHistoryCapabilities;
  onHistory: (
    action: 'rewind' | 'fork' | 'edit',
    post: T,
    lastPostId?: string,
    editText?: string,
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
      <span
        role="tooltip"
        className="history-tip-popup"
        data-multiline={detail ? 'true' : undefined}
      >
        <span className="history-tip-title">{title}</span>
        {detail && <small>{detail}</small>}
      </span>
    </span>
  );
}

export function MessageActions<T extends ActionMessage>({
  post,
  timeLabel,
  language,
  busy,
  lastPostId,
  capabilities,
  onHistory: performHistory,
  focusComposer,
}: MessageActionsProps<T>) {
  const canRewind = capabilities?.rewind ?? true;
  const canFork = capabilities?.fork ?? true;
  const [historyError, setHistoryError] = useState('');
  const onHistory: MessageActionsProps<T>['onHistory'] = async (...args) => {
    setHistoryError('');
    try {
      const ok = await performHistory(...args);
      if (!ok)
        setHistoryError(
          t(
            language,
            '操作未完成，请查看最新消息后重试。',
            'Review the latest messages and retry.',
          ),
        );
      return ok;
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : String(error));
      return false;
    }
  };
  const human = post.authorKind === 'human';
  const chapter = useChapterPin(post.id, post.content);
  const [showReceipt, setShowReceipt] = useState(false);
  const read = Boolean(post.readBy?.length);
  const receiptLabel = read
    ? t(language, '已读', 'Read')
    : t(language, '已送达', 'Delivered');
  const receiptId = useId();
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>(
    'idle',
  );
  const editKey = `harnessless.message-edit.${post.sessionId}.${post.id}`;
  const [edit, setEdit] = useState<string | null>(() =>
    sessionStorage.getItem(editKey),
  );
  function changeEdit(value: string | null) {
    setEdit(value);
    if (value === null) sessionStorage.removeItem(editKey);
    else sessionStorage.setItem(editKey, value);
  }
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
    const rawNotice = button
      .closest('article')
      ?.querySelector('[data-testid="turn-inline-notice"]')
      ?.textContent?.trim();
    const text = post.content.trim() || rawNotice || '';
    const rendered = button
      .closest('article')
      ?.querySelector(
        '.mp-chat-answer .mp-chat-markdown, .mp-chat-bubble .mp-chat-markdown, .mp-chat-assistant-body > .mp-chat-markdown',
      )
      ?.cloneNode(true);
    const fragment = rendered instanceof HTMLElement ? rendered : null;
    fragment?.querySelectorAll('button').forEach(button => button.remove());
    const html = fragment?.innerHTML;
    try {
      if (window.harnessless?.copyMessage) {
        if (!(await window.harnessless.copyMessage(text, html)))
          throw new Error('Clipboard write declined');
      } else if (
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
        <span className="history-receipt">
          <button
            type="button"
            className="history-action"
            data-read={read}
            aria-label={receiptLabel}
            aria-expanded={showReceipt}
            aria-controls={showReceipt ? receiptId : undefined}
            title={receiptLabel}
            onClick={() => setShowReceipt(open => !open)}
            onBlur={() => setShowReceipt(false)}
            onKeyDown={event => {
              if (event.key === 'Escape') setShowReceipt(false);
            }}
          >
            <CdsIcon name={read ? 'CheckDouble' : 'Check'} size="small" />
          </button>
          {showReceipt && (
            <span
              id={receiptId}
              role="status"
              className="history-receipt-detail"
            >
              {read
                ? receiptLabel + ' · ' + post.readBy!.join('、')
                : t(
                    language,
                    '已送达，等待接收方处理',
                    'Delivered · awaiting recipient',
                  )}
            </span>
          )}
        </span>
      )}
      <ActionTip title={fullTime}>
        <time dateTime={post.createdAt} aria-label={fullTime}>
          {label}
        </time>
      </ActionTip>
    </span>
  );
  return (
    <div
      className="history-actions"
      data-chapter-anchor={post.id}
      data-align={human ? 'user' : 'assistant'}
    >
      {historyError && (
        <span className="history-error" role="alert">
          {historyError}
        </span>
      )}
      {edit !== null && (
        <form
          className="history-inline-edit"
          onSubmit={async event => {
            event.preventDefault();
            if (busy || !edit.trim()) return;
            if (
              await onHistory(
                'edit',
                post,
                expectedTail.current ?? lastPostId,
                edit,
              )
            )
              changeEdit(null);
          }}
        >
          <textarea
            aria-label={t(language, '编辑消息正文', 'Edit message text')}
            autoFocus
            value={edit}
            onChange={e => changeEdit(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                e.preventDefault();
                changeEdit(null);
              } else if (
                e.key === 'Enter' &&
                (e.metaKey || e.ctrlKey) &&
                !e.nativeEvent.isComposing &&
                !busy &&
                edit.trim()
              ) {
                e.preventDefault();
                void onHistory(
                  'edit',
                  post,
                  expectedTail.current ?? lastPostId,
                  edit,
                ).then(ok => {
                  if (ok) changeEdit(null);
                });
              }
            }}
          />
          <footer>
            <button
              type="button"
              className="history-inline-edit-cancel"
              onClick={() => changeEdit(null)}
            >
              {t(language, '取消', 'Cancel')}
            </button>
            <button
              type="submit"
              className="history-inline-edit-save"
              disabled={busy || !edit.trim()}
            >
              {t(language, '保存并发送', 'Save and send')}
            </button>
          </footer>
        </form>
      )}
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
          <CdsIcon
            name={copyState === 'copied' ? 'Check' : 'Copy'}
            size="small"
          />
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
      {human && canRewind && (
        <ActionTip
          title={t(language, '编辑', 'Edit')}
          detail={t(
            language,
            '回退到这里，然后发送编辑后的消息。',
            'Rewinds to here, then sends your edit.',
          )}
        >
          <button
            type="button"
            className="history-action"
            disabled={busy}
            aria-label={t(language, '编辑消息', 'Edit message')}
            onClick={() => {
              expectedTail.current = lastPostId;
              changeEdit(post.content);
            }}
          >
            <CdsIcon name="Edit" size="small" />
          </button>
        </ActionTip>
      )}
      {human && canRewind && (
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
            <CdsIcon name="ArrowCounterClockwise" size="small" />
          </button>
        </ActionTip>
      )}
      {canFork && (
        <ActionTip title={forkLabel} detail={forkDetail}>
          <button
            type="button"
            className="history-action"
            disabled={busy}
            aria-label={forkLabel}
            onClick={() => void onHistory('fork', post)}
          >
            <CdsIcon name="ArrowSplitRight" size="small" />
          </button>
        </ActionTip>
      )}
      {!human && chapter.available && (
        <ActionTip
          title={
            chapter.pinned
              ? t(language, '取消固定章节', 'Unpin chapter')
              : t(language, '固定为章节', 'Pin as chapter')
          }
        >
          <button
            type="button"
            className="history-action"
            aria-pressed={chapter.pinned}
            aria-label={
              chapter.pinned
                ? t(language, '取消固定章节', 'Unpin chapter')
                : t(language, '固定为章节', 'Pin as chapter')
            }
            onClick={chapter.toggle}
          >
            <CdsIcon name={chapter.pinned ? 'PinFilled' : 'Pin'} size="small" />
          </button>
        </ActionTip>
      )}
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
