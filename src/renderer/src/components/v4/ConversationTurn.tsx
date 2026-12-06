import {ChapterScope, TranscriptChapters} from './TranscriptChapters.tsx';
import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
  type RefObject,
} from 'react';
import {ClaudeJumpToLatestButton} from './ClaudeStreamCards.tsx';
import type {StudioLang} from './studioLocale.ts';

export function ConversationTranscript({
  scope,
  ...props
}: ComponentProps<'div'> & {scope: string}) {
  return (
    <ChapterScope.Provider value={scope}>
      <div {...props} className="cds-chat-column mp-chat-flow" />
    </ChapterScope.Provider>
  );
}

export function ConversationTail({
  viewport,
  end,
  streaming,
  language,
  scope,
}: {
  viewport: RefObject<HTMLDivElement | null>;
  end: RefObject<HTMLDivElement | null>;
  streaming: boolean;
  language: StudioLang;
  scope: string;
}) {
  const [away, setAway] = useState(false);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const panel = viewport.current,
      sentinel = end.current;
    if (!panel || !sentinel) {
      setAway(false);
      return;
    }
    const distance = () =>
      sentinel.getBoundingClientRect().top -
      panel.getBoundingClientRect().bottom;
    const sync = () => {
      const gap = distance();
      pinned.current = gap <= 48;
      setAway(gap > 200);
    };
    panel.scrollTop = panel.scrollHeight;
    sync();
    panel.addEventListener('scroll', sync, {passive: true});
    const observer = new ResizeObserver(() => {
      if (pinned.current) panel.scrollTop = panel.scrollHeight;
      sync();
    });
    observer.observe(panel);
    if (sentinel.parentElement) observer.observe(sentinel.parentElement);
    return () => {
      panel.removeEventListener('scroll', sync);
      observer.disconnect();
    };
  }, [scope, viewport, end]);
  return (
    <div className="chat-tail-anchor">
      <TranscriptChapters
        viewport={viewport}
        scope={scope}
        language={language}
      />
      <ClaudeJumpToLatestButton
        visible={away}
        isStreaming={streaming}
        language={language}
        onClick={() => {
          const panel = viewport.current;
          panel?.scrollTo({
            top: panel.scrollHeight,
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)')
              .matches
              ? 'instant'
              : 'smooth',
          });
        }}
      />
    </div>
  );
}

// Both transcript sources use this column, bubble, and action rail.
export function ConversationTurn({
  human,
  actions,
  children,
  beforeBubble,
  additions,
  heading,
  testId,
  tabIndex,
}: {
  human: boolean;
  children: ReactNode;
  actions: ReactNode;
  beforeBubble?: ReactNode;
  additions?: ReactNode;
  heading?: ReactNode;
  testId?: string;
  tabIndex?: number;
}) {
  return (
    <article
      className={human ? 'mp-chat-user' : 'mp-chat-assistant'}
      data-testid={testId}
      tabIndex={tabIndex}
    >
      {heading}
      {human ? (
        <div className="mp-chat-user-stack">
          {beforeBubble}
          <div className="mp-chat-bubble">{children}</div>
          {additions}
        </div>
      ) : (
        <div className="mp-chat-assistant-body">{children}</div>
      )}
      {actions}
    </article>
  );
}
