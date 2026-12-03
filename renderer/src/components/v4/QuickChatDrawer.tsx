import {useEffect, useRef, useState, type ReactElement} from 'react';
import {createPortal} from 'react-dom';
import {
  quickChatHref,
  type QuickChatAnswer,
  type QuickChatScope,
} from '../../../../src/shared/quick-chat.ts';
import {V4ApiError} from '../../api/v4-client.ts';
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
    requestId: string,
  ) => Promise<QuickChatAnswer>;
  readonly onOpenBot: () => void;
}

interface QuickChatDraft {
  readonly text: string;
  readonly requestId?: string;
}

interface QuickChatExchange {
  readonly question: string;
  readonly reply: QuickChatAnswer;
}

const DRAFTS_KEY = 'harnessless.quick-chat-drafts.v1';

function readDrafts(): Record<string, QuickChatDraft> {
  try {
    const saved: unknown = JSON.parse(
      sessionStorage.getItem(DRAFTS_KEY) ?? '{}',
    );
    if (!saved || typeof saved !== 'object') return {};
    return Object.fromEntries(
      Object.entries(saved).flatMap(([key, draft]: [string, unknown]) =>
        /^#[a-z]+(?:\/.+)?$/.test(key) &&
        draft &&
        typeof draft === 'object' &&
        'text' in draft &&
        typeof draft.text === 'string' &&
        draft.text.length <= 8_000
          ? [
              [
                key,
                {
                  text: draft.text,
                  requestId:
                    'requestId' in draft && typeof draft.requestId === 'string'
                      ? draft.requestId
                      : undefined,
                },
              ],
            ]
          : [],
      ),
    );
  } catch {
    return {};
  }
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
  const [drafts, setDrafts] = useState(readDrafts);
  const draftRef = useRef(drafts);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [answers, setAnswers] = useState<Record<string, QuickChatExchange>>({});
  const submitting = useRef(new Set<string>());
  const [busyScopes, setBusyScopes] = useState<ReadonlySet<string>>(new Set());
  const triggerRef = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const visible = open && scope !== null;

  useEffect(() => {
    if (visible) input.current?.focus();
  }, [visible]);

  if (!scope) return null;
  const scopeKey = quickChatHref(scope);
  const draft = drafts[scopeKey]?.text ?? '';
  const busy = busyScopes.has(scopeKey);
  const error = errors[scopeKey];
  const answer = answers[scopeKey];
  const label = t(language, '快捷问答', 'Quick Chat');
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  function saveDraft(key: string, next: QuickChatDraft): void {
    const updated = {...draftRef.current};
    if (next.text) updated[key] = next;
    else delete updated[key];
    draftRef.current = updated;
    setDrafts(updated);
    try {
      sessionStorage.setItem(DRAFTS_KEY, JSON.stringify(updated));
    } catch {
      // Drafts remain available in the open window.
    }
  }

  function editDraft(text: string): void {
    const previous = draftRef.current[scopeKey];
    saveDraft(scopeKey, {
      text,
      requestId:
        text.trim() === previous?.text.trim() ? previous.requestId : undefined,
    });
    setErrors(current => ({...current, [scopeKey]: ''}));
  }

  async function send(source: QuickChatScope): Promise<void> {
    const key = quickChatHref(source);
    const existing = draftRef.current[key];
    if (!existing || submitting.current.has(key)) return;
    const question = existing.text.trim();
    if (!question) return;
    const requestId = existing.requestId ?? crypto.randomUUID();
    saveDraft(key, {...existing, requestId});
    submitting.current.add(key);
    setBusyScopes(new Set(submitting.current));
    setErrors(current => ({...current, [key]: ''}));
    try {
      const reply = await onAsk(source, question, requestId);
      setAnswers(current => ({...current, [key]: {question, reply}}));
      if (draftRef.current[key]?.requestId === requestId)
        saveDraft(key, {text: ''});
    } catch (reason) {
      const currentDraft = draftRef.current[key];
      if (currentDraft?.requestId === requestId) {
        if (
          reason instanceof V4ApiError &&
          reason.code === 'QUICK_CHAT_NO_REPLY'
        ) {
          saveDraft(key, {text: currentDraft.text});
        }
        setErrors(current => ({
          ...current,
          [key]:
            reason instanceof Error
              ? reason.message
              : t(language, '发送失败，请重试。', 'Sending failed. Retry.'),
        }));
      }
    } finally {
      submitting.current.delete(key);
      setBusyScopes(new Set(submitting.current));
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
        <span className="quick-chat-trigger-icon" aria-hidden="true">
          <CdsIcon name="Chat" size="xs" />
        </span>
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
            <div className="quick-chat-heading-main">
              <span className="quick-chat-heading-icon" aria-hidden="true">
                <CdsIcon name="Chat" size="xs" />
              </span>
              <div>
                <strong>{label}</strong>
                <span className="quick-chat-heading-subtitle">
                  {t(
                    language,
                    '工程总管 · 当前页面上下文',
                    'Chief · Current page context',
                  )}
                </span>
              </div>
            </div>
            <span className="quick-chat-page-chip" title={sourceTitle}>
              {sourceTitle}
            </span>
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
                <p className="quick-chat-question">
                  <span className="quick-chat-message-label">
                    {t(language, '你', 'You')}
                  </span>
                  {answer.question}
                </p>
                <div className="quick-chat-reply">
                  <span className="quick-chat-message-label">
                    {t(language, '工程总管', 'Chief')}
                  </span>
                  <MpMarkdown text={answer.reply.content} />
                </div>
                <a
                  href={answer.reply.href}
                  onClick={() => setOpen(false)}
                  data-testid="quick-chat-source"
                  className="quick-chat-source"
                >
                  {answer.reply.title}
                </a>
              </div>
            )}
            {busy && (
              <div role="status" className="quick-chat-working">
                <span className="quick-chat-working-dot" aria-hidden="true" />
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
              <span className="quick-chat-context-label">
                {t(language, '上下文', 'Context')}
              </span>
              <span title={sourceTitle}>{sourceTitle}</span>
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
              maxLength={8_000}
              onChange={event => editDraft(event.currentTarget.value)}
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
                {!busy && (error || drafts[scopeKey]?.requestId)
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
