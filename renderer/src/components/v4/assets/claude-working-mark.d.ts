import type {ReactElement} from 'react';

export type WorkingMarkActivity = 'default' | 'think' | 'blocked';
export function ClaudeWorkingMark(props: {
  activity?: 'default' | 'think';
  state?: 'working' | 'blocked';
  standalone?: boolean;
  paused?: boolean;
  className?: string;
}): ReactElement;

export function formatTurnElapsed(seconds: number, locale: string): string;
