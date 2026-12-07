import {Fragment, useEffect, useState, type ReactElement} from 'react';
import type {SessionTurnSnapshot} from '../../../../shared/session-journal-types.ts';
import {ClaudeLiveTurnFooter} from '../v4/ClaudeStreamCards.tsx';
import {t, type StudioLang} from '../v4/studioLocale.ts';
import {
  isActiveTurnState,
  type SessionTimelineBlock,
} from './session-timeline-projection.ts';
import {
  SessionTurnView,
  type SessionTurnViewProps,
} from './SessionTurnView.tsx';
import {formatToolLabel, inferToolDisplayKind} from './tool-label-catalog.ts';
import './session-timeline.css';

export interface SessionTimelineProps extends Omit<
  SessionTurnViewProps,
  'block'
> {
  readonly blocks: readonly SessionTimelineBlock[];
  readonly activeTurn?: SessionTurnSnapshot | null;
  readonly liveFooterLabel?: string;
  readonly liveFooterActivity?: 'default' | 'think';
  readonly liveFooterElapsedSec?: number;
  readonly showLiveFooter?: boolean;
  readonly testId?: string;
}

function useTurnElapsedSeconds(activeTurn: SessionTurnSnapshot | null): number {
  const active = isActiveTurnState(activeTurn?.state);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, activeTurn?.turnId, activeTurn?.attemptId]);

  if (!active || !activeTurn) return 0;
  const startedMs = Date.parse(activeTurn.startedAt);
  if (Number.isFinite(startedMs)) {
    return Math.max(
      Math.floor(activeTurn.elapsedMs / 1000),
      Math.floor((nowMs - startedMs) / 1000),
    );
  }
  return Math.max(0, Math.floor(activeTurn.elapsedMs / 1000));
}

function buildActiveTurnLabel(
  activeTurn: SessionTurnSnapshot,
  language: StudioLang,
): string {
  if (activeTurn.state === 'waiting_children') {
    const count = Math.max(1, activeTurn.waitingChildrenCount);
    return t(
      language,
      `等待 ${count} 条子线程返回…`,
      `Waiting for ${count} child thread(s)…`,
    );
  }
  if (activeTurn.activeToolName) {
    const kind = inferToolDisplayKind({
      name: activeTurn.activeToolName,
      state: 'busy',
    });
    const formatted = formatToolLabel(
      {name: activeTurn.activeToolName, state: 'busy'},
      kind,
      language,
    );
    return formatted.summary
      ? `${formatted.verb} ${formatted.summary}`
      : `${formatted.verb}…`;
  }
  return t(language, '正在处理中…', 'Working…');
}

/**
 * Shared monotonic timeline renderer used by both the main session chat pane
 * and child thread drawers. Blocks always render strictly in `seq ASC` order,
 * and live turn progress always anchors at the tail (never mid-stream).
 */
export function SessionTimeline({
  blocks,
  activeTurn = null,
  liveFooterLabel,
  liveFooterActivity,
  liveFooterElapsedSec,
  showLiveFooter,
  language,
  testId = 'session-timeline',
  ...turnViewProps
}: SessionTimelineProps): ReactElement {
  const turnElapsedSec = useTurnElapsedSeconds(activeTurn);
  const turnActive = isActiveTurnState(activeTurn?.state);
  const shouldRenderFooter = showLiveFooter ?? turnActive;
  const footerLabel =
    liveFooterLabel ??
    (activeTurn
      ? buildActiveTurnLabel(activeTurn, language)
      : t(language, '正在处理中…', 'Working…'));
  const footerActivity =
    liveFooterActivity ?? (activeTurn?.activeToolName ? 'default' : 'think');
  const elapsedSec = liveFooterElapsedSec ?? turnElapsedSec;

  return (
    <div className="session-timeline-stack" data-testid={testId}>
      {blocks.map(block => (
        <Fragment key={block.key}>
          <SessionTurnView
            block={block}
            language={language}
            {...turnViewProps}
          />
        </Fragment>
      ))}
      {shouldRenderFooter ? (
        <ClaudeLiveTurnFooter
          label={footerLabel}
          activity={footerActivity}
          elapsedSec={elapsedSec}
          runningTasksCount={activeTurn?.waitingChildrenCount ?? 0}
          language={language}
        />
      ) : null}
    </div>
  );
}
