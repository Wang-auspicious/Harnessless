import {useState, type ReactElement} from 'react';
import type {PostAttachment, WorkspaceTabId} from '../../api/v4-types.ts';
import {AgentBrandIcon, resolveBrandForAgent} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface MeetingThreadCardProps {
  readonly attachment: PostAttachment;
  readonly replyCount: number;
  readonly theme: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly onOpenDiscussion: () => void;
  readonly onOpenMemberProfile?: (memberId: string) => void;
  readonly onOpenTab?: (
    tab: WorkspaceTabId,
    extra?: {readonly blockId?: string},
  ) => void;
}

/**
 * Transitions.dev-inspired Meeting Thread Card:
 * Groups specialist discussion turns, attendees, Design Doc anchor, and live summary
 * into one calm, scannable entry point inside the flat X/Slack timeline.
 */
export function MeetingThreadCard({
  attachment,
  replyCount,
  theme,
  language = 'zh-CN',
  onOpenDiscussion,
  onOpenMemberProfile,
  onOpenTab,
}: MeetingThreadCardProps): ReactElement {
  const [summaryOpen, setSummaryOpen] = useState(false);

  const now = new Date();
  const monthShort = now
    .toLocaleDateString('en-US', {month: 'short'})
    .replace('.', '');
  const dayNum = String(now.getDate());
  const attendees = attachment.attendees ?? [];
  const summaryPoints = attachment.summaryPoints ?? [];
  const statusLabel =
    attachment.meetingStatus === 'live'
      ? t(language, '讨论中', 'In session')
      : attachment.meetingStatus === 'scheduled'
        ? t(language, '已排期', 'Scheduled')
        : t(language, '已收敛', 'Converged');

  return (
    <div className="sd-meeting-card" data-testid="sd-meeting-card">
      <div className="sd-meeting-top">
        <div className="sd-meeting-date-tile" aria-hidden="true">
          <span className="sd-meeting-date-mon">{monthShort}</span>
          <strong className="sd-meeting-date-day">{dayNum}</strong>
        </div>
        <span className="sd-meeting-status-pill">{statusLabel}</span>
      </div>

      <h4 className="sd-meeting-title">
        {attachment.meetingTitle || attachment.title}
      </h4>

      <div className="sd-meeting-meta-list">
        <div className="sd-meeting-meta-row">
          <CdsIcon name="Clock" size="xs" />
          <span>
            {attachment.meetingTime ||
              attachment.meetingDuration ||
              t(language, '实时协同会议', 'Async meeting thread')}
            {attachment.meetingTime && attachment.meetingDuration
              ? ` · ${attachment.meetingDuration}`
              : ''}
          </span>
        </div>
        <div className="sd-meeting-meta-row">
          <CdsIcon name="BookText" size="xs" />
          <span>{attachment.subtitle || 'Design Doc'}</span>
          {onOpenTab ? (
            <button
              type="button"
              className="sd-meeting-doc-link"
              onClick={() => onOpenTab('doc', {blockId: attachment.blockId})}
            >
              {t(language, '查看文档 ›', 'Open doc ›')}
            </button>
          ) : null}
        </div>
      </div>

      {attendees.length > 0 ? (
        <div className="sd-meeting-attendees-block">
          <div className="sd-meeting-attendees-head">
            <span>{t(language, '参会成员', 'Attendees')}</span>
            <span>
              {t(
                language,
                `${attendees.length} 位参与 · ${replyCount} 条发言`,
                `${attendees.length} aligned · ${replyCount} turns`,
              )}
            </span>
          </div>
          <div className="sd-meeting-attendees-row">
            <span className="sd-meeting-avatar-stack">
              {attendees.slice(0, 5).map(att => (
                <button
                  key={att.id}
                  type="button"
                  className="sd-meeting-avatar-btn"
                  title={`${att.name} (@${att.handle})`}
                  onClick={() => onOpenMemberProfile?.(att.id)}
                >
                  <AgentBrandIcon
                    kernelId={
                      att.avatarKey === 'human'
                        ? 'human'
                        : resolveBrandForAgent({avatarKey: att.avatarKey})
                    }
                    theme={theme}
                    size={22}
                  />
                </button>
              ))}
            </span>
            <span className="sd-meeting-attendee-names">
              {attendees
                .slice(0, 3)
                .map(a => a.name)
                .join(', ')}
              {attendees.length > 3 ? ` +${attendees.length - 3}` : ''}
            </span>
          </div>
        </div>
      ) : null}

      {summaryOpen && summaryPoints.length > 0 ? (
        <ul className="sd-meeting-summary-list">
          {summaryPoints.map((pt, idx) => (
            <li key={idx}>{pt}</li>
          ))}
        </ul>
      ) : null}

      <div className="sd-meeting-actions">
        <button
          type="button"
          className="sd-meeting-primary-btn"
          data-testid="sd-meeting-open-btn"
          onClick={onOpenDiscussion}
        >
          <CdsIcon name="Chat" size="xs" />
          <span>{t(language, '进入会议与回看', 'Open discussion')}</span>
        </button>
        {summaryPoints.length > 0 ? (
          <button
            type="button"
            className="sd-meeting-secondary-btn"
            onClick={() => setSummaryOpen(prev => !prev)}
          >
            {summaryOpen
              ? t(language, '收起纪要', 'Hide summary')
              : t(language, '会议纪要', 'Summary')}
          </button>
        ) : null}
      </div>
    </div>
  );
}
