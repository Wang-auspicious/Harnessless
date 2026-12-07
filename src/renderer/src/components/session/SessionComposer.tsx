import type {ReactElement} from 'react';
import type {SessionTurnSnapshot} from '../../../../shared/session-journal-types.ts';
import {CdsIcon} from '../v4/CdsIcon.tsx';
import {t, type StudioLang} from '../v4/studioLocale.ts';
import {isActiveTurnState} from './session-timeline-projection.ts';

export interface SessionActionButtonProps {
  readonly activeTurn?: SessionTurnSnapshot | null;
  readonly isRunning?: boolean;
  readonly canSend: boolean;
  readonly language: StudioLang;
  readonly testId?: string;
  readonly onStop?: () => void;
  readonly onSend?: () => void;
}

/**
 * Unified send / stop action button driven directly by `SessionTurnSnapshot.state`
 * (or explicit `isRunning`) so the stop control lights up immediately whenever
 * a turn is `running` or `waiting_children`, including right after clicking Retry.
 */
export function SessionActionButton({
  activeTurn,
  isRunning = false,
  canSend,
  language,
  testId = 'v4-send-btn',
  onStop,
  onSend,
}: SessionActionButtonProps): ReactElement {
  const active = isActiveTurnState(activeTurn?.state) || isRunning;
  const stopping = active && Boolean(onStop);

  return (
    <button
      type={stopping ? 'button' : onSend ? 'button' : 'submit'}
      data-testid={testId}
      data-action={stopping ? 'stop' : 'send'}
      className={`mpw-primary ${stopping ? 'is-stop' : ''} ${canSend ? 'is-ready' : 'is-quiet'}`}
      title={
        stopping
          ? t(language, '停止响应', 'Stop generating')
          : t(language, '发送 (Enter)', 'Send (Enter)')
      }
      aria-label={stopping ? 'Stop' : 'Send'}
      disabled={!stopping && !canSend}
      onClick={
        stopping
          ? () => {
              onStop?.();
            }
          : onSend
            ? () => {
                onSend();
              }
            : undefined
      }
    >
      <CdsIcon
        name={stopping ? 'Stop' : 'ArrowReturn'}
        size="small"
        strong={!stopping}
      />
    </button>
  );
}
