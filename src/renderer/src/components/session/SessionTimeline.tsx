import {useEffect, useState, type ReactElement} from 'react';
import type {SessionTurnSnapshot} from '../../../../shared/session-journal-types.ts';
import {ClaudeLiveTurnFooter} from '../v4/ClaudeStreamCards.tsx';
import {t, type StudioLang} from '../v4/studioLocale.ts';
import {
  isActiveTurnState,
  type projectTurnWait,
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
  readonly hostWait?: ReturnType<typeof projectTurnWait>;
  readonly liveFooterLabel?: string;
  readonly liveFooterActivity?: 'default' | 'think';
  readonly liveFooterElapsedSec?: number;
  readonly showLiveFooter?: boolean;
  readonly testId?: string;
}

export function computeTurnElapsedSeconds(
  activeTurn: SessionTurnSnapshot | null,
  nowMs: number,
  waitMs = 0,
): number {
  if (!activeTurn || !isActiveTurnState(activeTurn.state)) return 0;
  const baseElapsedMs = Math.max(0, activeTurn.elapsedMs || 0);
  if (activeTurn.attemptId > 1) {
    const updatedMs = Date.parse(activeTurn.updatedAt);
    const deltaMs = Number.isFinite(updatedMs)
      ? Math.max(0, nowMs - updatedMs)
      : 0;
    return Math.max(0, Math.floor((baseElapsedMs + deltaMs - waitMs) / 1000));
  }
  const startedMs = Date.parse(activeTurn.startedAt);
  if (Number.isFinite(startedMs)) {
    return Math.max(
      0,
      Math.floor((Math.max(baseElapsedMs, nowMs - startedMs) - waitMs) / 1000),
    );
  }
  return Math.max(0, Math.floor((baseElapsedMs - waitMs) / 1000));
}

function useLiveFooterElapsedSeconds(
  activeTurn: SessionTurnSnapshot | null,
  showFooter: boolean,
  liveFooterElapsedSec?: number,
  wait?: SessionTimelineProps['hostWait'],
): number {
  const [tickAnchor, setTickAnchor] = useState(() => ({
    baseSec: liveFooterElapsedSec ?? 0,
    capturedAtMs: Date.now(),
    nowMs: Date.now(),
  }));

  useEffect(() => {
    const now = Date.now();
    setTickAnchor({
      baseSec: liveFooterElapsedSec ?? 0,
      capturedAtMs: now,
      nowMs: now,
    });
  }, [
    liveFooterElapsedSec,
    activeTurn?.turnId,
    activeTurn?.attemptId,
    showFooter,
  ]);

  useEffect(() => {
    if (!showFooter) return;
    const timer = window.setInterval(() => {
      setTickAnchor(prev => ({...prev, nowMs: Date.now()}));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [showFooter]);

  if (!showFooter) return 0;
  if (typeof wait?.since === 'number')
    return Math.max(0, Math.floor((tickAnchor.nowMs - wait.since) / 1000));
  if (typeof liveFooterElapsedSec === 'number') {
    const deltaSec = Math.max(
      0,
      Math.floor((tickAnchor.nowMs - tickAnchor.capturedAtMs) / 1000),
    );
    return Math.max(0, Math.floor(tickAnchor.baseSec) + deltaSec);
  }
  return computeTurnElapsedSeconds(
    activeTurn,
    tickAnchor.nowMs,
    wait?.elapsedMs,
  );
}

function buildActiveTurnLabel(
  activeTurn: SessionTurnSnapshot,
  language: StudioLang,
): string {
  if (activeTurn.waitingForChannel) {
    return t(language, '等待前一轮结束…', 'Waiting for the previous turn…');
  }
  if (activeTurn.state === 'waiting_children') {
    const count = Math.max(1, activeTurn.waitingChildrenCount);
    return t(
      language,
      `等待 ${count} 条线程返回…`,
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
  hostWait,
  liveFooterLabel,
  liveFooterActivity,
  liveFooterElapsedSec,
  showLiveFooter,
  language,
  testId = 'session-timeline',
  ...turnViewProps
}: SessionTimelineProps): ReactElement {
  const turnActive = isActiveTurnState(activeTurn?.state);
  const shouldRenderFooter = showLiveFooter ?? turnActive;
  const elapsedSec = useLiveFooterElapsedSeconds(
    activeTurn,
    shouldRenderFooter,
    liveFooterElapsedSec,
    hostWait,
  );
  const waiting = typeof hostWait?.since === 'number';
  const footerLabel = waiting
    ? hostWait.signoff
      ? t(
          language,
          '等待你签批规格冻结',
          'Waiting for your specification sign-off',
        )
      : t(language, '等待你确认操作', 'Waiting for your approval')
    : (liveFooterLabel ??
      (activeTurn
        ? buildActiveTurnLabel(activeTurn, language)
        : t(language, '正在处理中…', 'Working…')));
  const footerActivity = waiting
    ? 'blocked'
    : (liveFooterActivity ??
      (activeTurn?.waitingForChannel || activeTurn?.activeToolName
        ? 'default'
        : 'think'));

  return (
    <div className="session-timeline-stack" data-testid={testId}>
      {blocks.map(block => (
        <div
          key={block.key}
          className="session-timeline-anchor"
          data-minimap-anchor={block.key}
        >
          <SessionTurnView
            block={block}
            language={language}
            {...turnViewProps}
          />
        </div>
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
