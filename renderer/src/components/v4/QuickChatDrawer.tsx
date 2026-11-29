import {useEffect, useRef, useState, type ReactElement} from 'react';
import {createPortal} from 'react-dom';
import type {
  QuickChatAnswer,
  QuickChatScope,
} from '../../../../src/shared/quick-chat.ts';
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
  const [answer, setAnswer] = useState<QuickChatAnswer | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  const visible = open && scope !== null;

  useEffect(() => {
    if (visible) input.current?.focus();
  }, [visible]);

  if (!scope) return null;
  const label = t(language, '快捷问答', 'Quick Chat');
  const bottom = 24;

  async function send(source: QuickChatScope): Promise<void> {
    if (!draft.trim() || submitting.current) return;
    const submitted = draft;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const reply = await onAsk(source, submitted.trim());
      setAnswer(reply);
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

  if (!open) {
    const trigger = (
      <button
        className={triggerHost ? 'cds-btn is-sm' : 'cds-btn is-primary'}
        data-testid="quick-chat-trigger"
        style={
          triggerHost
            ? undefined
            : {
                position: 'fixed',
                right: scope.page === 'twin' ? 'clamp(20px, 28vw, 386px)' : 20,
                bottom,
                borderRadius: 999,
                zIndex: 55,
              }
        }
        type="button"
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
    );
    return triggerHost ? createPortal(trigger, triggerHost) : trigger;
  }

  return (
    <section
      role="dialog"
      aria-label={label}
      data-testid="quick-chat-drawer"
      className="cds-quick-chat-drawer"
      style={{
        position: 'fixed',
        right: 20,
        bottom,
        width: 380,
        maxWidth: 'calc(100vw - 32px)',
        maxHeight: `calc(100vh - ${bottom + 24}px)`,
        borderRadius: 14,
        background: 'var(--cds-surface-1)',
        border: '1px solid var(--cds-hairline)',
        boxShadow: '0 16px 40px rgba(0, 0, 0, 0.18)',
        overflow: 'auto',
        zIndex: 60,
      }}
    >
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          gap: 8,
          padding: '11px 14px',
          borderBottom: '1px solid var(--cds-hairline)',
        }}
      >
        <div>
          <strong>{label}</strong>
          <div data-testid="quick-chat-context">{sourceTitle}</div>
        </div>
        <button
          type="button"
          className="cds-quiet-action"
          aria-label={t(language, '关闭快捷问答', 'Close quick chat')}
          onClick={() => setOpen(false)}
        >
          <CdsIcon name="X" size="xs" />
        </button>
      </header>
      <form
        style={{padding: 12, display: 'grid', gap: 9}}
        onSubmit={event => {
          event.preventDefault();
          void send(scope);
        }}
      >
        <textarea
          ref={input}
          rows={3}
          value={draft}
          aria-label={t(language, '问题', 'Question')}
          onChange={event => setDraft(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') setOpen(false);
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
          style={{width: '100%', resize: 'vertical'}}
        />
        {error ? (
          <div role="alert" data-testid="quick-chat-error">
            {error}
          </div>
        ) : null}
        {busy ? (
          <div role="status">
            {t(language, '等待回复…', 'Waiting for reply…')}
          </div>
        ) : null}
        {answer ? (
          <div
            data-testid="quick-chat-answer"
            style={{display: 'grid', gap: 6}}
          >
            <div style={{whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'}}>
              {answer.content}
            </div>
            <a
              href={answer.href}
              onClick={() => setOpen(false)}
              data-testid="quick-chat-source"
            >
              {answer.title}
            </a>
          </div>
        ) : null}
        <div style={{display: 'flex', justifyContent: 'space-between', gap: 8}}>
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
            {error ? t(language, '重试', 'Retry') : t(language, '发送', 'Send')}
          </button>
        </div>
      </form>
    </section>
  );
}
