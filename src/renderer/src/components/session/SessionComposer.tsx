import type {ReactElement} from 'react';
import type {SessionTurnSnapshot} from '../../../../shared/session-journal-types.ts';
import {CdsIcon} from '../v4/CdsIcon.tsx';
import {t, type StudioLang} from '../v4/studioLocale.ts';
import {isActiveTurnState} from './session-timeline-projection.ts';

export interface SessionActionButtonProps {
  readonly activeTurn?: SessionTurnSnapshot | null;
  readonly isRunning?: boolean;
  readonly canSend: boolean;
  readonly allowSteer?: boolean;
  readonly language: StudioLang;
  readonly testId?: string;
  readonly onStop?: () => void;
  readonly onSend?: () => void;
}

/**
 * Unified send / steer / stop action control driven directly by
 * `SessionTurnSnapshot.state` (or explicit `isRunning`):
 * - Idle: Send button.
 * - Running with empty draft: Destructive Stop button.
 * - Running with non-empty draft (when `allowSteer` is enabled):
 *   show a follow-up action beside Stop. Queued turns cannot receive steering.
 */
export function SessionActionButton({
  activeTurn,
  isRunning = false,
  canSend,
  allowSteer = false,
  language,
  testId = 'v4-send-btn',
  onStop,
  onSend,
}: SessionActionButtonProps): ReactElement {
  const active = isActiveTurnState(activeTurn?.state) || isRunning;
  const stopping = active && Boolean(onStop);
  if (stopping && allowSteer && canSend) {
    const queued = activeTurn?.waitingForChannel;
    const action = queued ? 'queue' : 'steer';
    return (
      <span className="session-action-group">
        <button
          type={onSend ? 'button' : 'submit'}
          data-testid={`v4-${action}-btn`}
          data-action={action}
          className="mpw-primary is-ready is-steer"
          title={
            queued
              ? t(language, '排队发送 (Enter)', 'Queue message (Enter)')
              : t(language, '插话纠偏 (Enter)', 'Steer active turn (Enter)')
          }
          aria-label={
            queued ? t(language, '排队发送', 'Queue message') : 'Steer'
          }
          onClick={
            onSend
              ? () => {
                  onSend();
                }
              : undefined
          }
        >
          <CdsIcon name="ArrowReturn" size="small" strong />
        </button>
        <button
          type="button"
          data-testid={testId}
          data-action="stop"
          className="mpw-primary is-stop is-ready"
          title={t(language, '停止响应', 'Stop generating')}
          aria-label="Stop"
          onClick={() => {
            onStop?.();
          }}
        >
          <CdsIcon name="Stop" size="small" strong={false} />
        </button>
      </span>
    );
  }

  return (
    <button
      type={stopping ? 'button' : onSend ? 'button' : 'submit'}
      data-testid={testId}
      data-action={stopping ? 'stop' : 'send'}
      className={`mpw-primary ${stopping ? 'is-stop' : ''} ${stopping || canSend ? 'is-ready' : 'is-quiet'}`}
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
