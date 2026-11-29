import {useEffect, useRef, useState, type ReactElement} from 'react';
import {createPortal} from 'react-dom';
import type {
  QuickChatAnswer,
  QuickChatScope,
} from '../../../../src/shared/quick-chat.ts';
import {MpMarkdown} from './MpMarkdown.tsx';
import './quick-chat-drawer.css';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

interface QuickChatDrawerProps {
  readonly scope: QuickChatScope | null;
  readonly sourceTitle: string;
  readonly triggerHost?: HTMLElement | null;
  readonly language: StudioLang;
  readonly onAsk: (
    scope: QuickChatScope,
    content: string,
  ) => Promise<QuickChatAnswer>;
  readonly onOpenBot: () => void;
}

export function QuickChatDrawer({
  scope,
  sourceTitle,
  triggerHost,
  language,
  onAsk,
  onOpenBot,
}: QuickChatDrawerProps): ReactElement | null {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answer, setAnswer] = useState<{
    question: string;
    reply: QuickChatAnswer;
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  const visible = open && scope !== null;

  useEffect(() => {
    if (visible) input.current?.focus();
  }, [visible]);

  if (!scope) return null;
  const label = t(language, '快捷问答', 'Quick Chat');
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  async function send(source: QuickChatScope): Promise<void> {
    if (!draft.trim() || submitting.current) return;
    const submitted = draft;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const reply = await onAsk(source, submitted.trim());
      setAnswer({question: submitted.trim(), reply});
      setDraft(current => (current === submitted ? '' : current));
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : t(language, '发送失败，请重试。', 'Sending failed. Retry.'),
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const trigger =
    triggerHost &&
    createPortal(
      <button
        ref={triggerRef}
        className="cds-btn is-sm quick-chat-toolbar-button"
        data-testid="quick-chat-trigger"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? 'suite-quick-chat' : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <CdsIcon name="Chat" size="xs" />
        {label}
      </button>,
      triggerHost,
    );

  return (
    <>
      {trigger}
      {open && (
        <section
          id="suite-quick-chat"
          role="dialog"
          aria-label={label}
          data-testid="quick-chat-drawer"
          className="cds-quick-chat-drawer"
          onKeyDown={event => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
        >
          <header className="quick-chat-heading">
            <strong>{label}</strong>
            <button
              type="button"
              className="cds-quiet-action"
              aria-label={t(language, '关闭快捷问答', 'Close quick chat')}
              onClick={close}
            >
              <CdsIcon name="X" size="xs" />
            </button>
          </header>
          <div className="quick-chat-body">
            {answer && (
              <div
                data-testid="quick-chat-answer"
                className="quick-chat-exchange"
              >
                <p className="quick-chat-question">{answer.question}</p>
                <MpMarkdown text={answer.reply.content} />
                <a
                  href={answer.reply.href}
                  onClick={() => setOpen(false)}
                  data-testid="quick-chat-source"
                >
                  {answer.reply.title}
                </a>
              </div>
            )}
            {busy && (
              <div role="status">
                {t(language, '等待回复…', 'Waiting for reply…')}
              </div>
            )}
          </div>
          <form
            className="quick-chat-compose"
            onSubmit={event => {
              event.preventDefault();
              void send(scope);
            }}
          >
            <div
              className="quick-chat-context"
              data-testid="quick-chat-context"
            >
              {sourceTitle}
            </div>
            <textarea
              ref={input}
              rows={3}
              value={draft}
              aria-label={t(language, '问题', 'Question')}
              placeholder={t(
                language,
                '问一个关于当前页面的问题…',
                'Ask about this page…',
              )}
              onChange={event => setDraft(event.currentTarget.value)}
              onKeyDown={event => {
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  event.nativeEvent.keyCode !== 229
                ) {
                  event.preventDefault();
                  void send(scope);
                }
              }}
              className="suite-textarea"
            />
            {error && (
              <div role="alert" data-testid="quick-chat-error">
                {error}
              </div>
            )}
            <div className="quick-chat-controls">
              <button
                type="button"
                className="cds-btn is-sm"
                onClick={() => {
                  setOpen(false);
                  onOpenBot();
                }}
              >
                {t(language, '打开工程 Bot', 'Open workspace bot')}
              </button>
              <button
                type="submit"
                className="cds-btn is-sm is-primary"
                disabled={busy || !draft.trim()}
              >
                {error
                  ? t(language, '重试', 'Retry')
                  : t(language, '发送', 'Send')}
              </button>
            </div>
          </form>
        </section>
      )}
    </>
  );
}
