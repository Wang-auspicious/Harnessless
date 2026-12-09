import type {ReactElement} from 'react';
import {t, type StudioLang} from './studioLocale.ts';

export type SidebarStatusMarkTone =
  'running' | 'attention' | 'error' | 'done' | 'idle';

export function SidebarStatusMark({
  tone,
  compact = true,
  language = 'zh-CN',
}: {
  readonly tone: SidebarStatusMarkTone;
  readonly compact?: boolean;
  readonly language?: StudioLang;
}): ReactElement {
  if (tone === 'attention' || tone === 'error') {
    const label =
      tone === 'error'
        ? '!'
        : compact
          ? '!'
          : t(language, '待确认', 'Needs you');
    return (
      <span
        className={`csb-status-pill is-${tone}${compact ? ' is-compact' : ''}`}
        data-tone={tone}
        aria-hidden="true"
      >
        {label}
      </span>
    );
  }
  if (tone === 'running') {
    return (
      <span className="csb-status-slot" data-tone="running" aria-hidden="true">
        <svg
          className="csb-status-spinner"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="3.2"
          strokeLinecap="round"
        >
          <circle cx="12" cy="12" r="9.4" strokeOpacity="0.24" />
          <path d="M12 2.6a9.4 9.4 0 0 1 9.4 9.4" />
        </svg>
      </span>
    );
  }
  if (tone === 'done') {
    return (
      <span className="csb-status-slot" data-tone="done" aria-hidden="true">
        <span className="csb-status-dot-filled" />
      </span>
    );
  }
  return (
    <span className="csb-status-slot" data-tone="idle" aria-hidden="true">
      <span className="csb-status-ring-idle" />
    </span>
  );
}
