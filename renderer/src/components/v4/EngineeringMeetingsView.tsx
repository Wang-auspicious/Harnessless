import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
import {useEffect, useMemo, useState, type ReactElement} from 'react';
import type {
  MeetingDetailPayload,
  MeetingKind,
  MeetingParticipant,
  MeetingRecord,
} from '../../../../src/shared/workspace-suite-types.ts';
import {
  createMeeting,
  distillMeeting,
  fetchMeetingDetail,
  fetchMeetings,
  postMeetingTurn,
  runMeetingRound,
  updateMeeting,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {useInlineCreateForm} from './use-inline-create-form.ts';
import './engineering-meetings.css';

export interface EngineeringMeetingsViewProps {
  readonly onQuickChatRecordChange?: (
    record: {readonly id: string; readonly title: string} | null,
  ) => void;
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly meetingId?: string;
  readonly onSelectMeeting: (id: string) => void;
  readonly onOpenPage: (page: 'notes' | 'tasks', id: string) => void;
  readonly onBackToChat: () => void;
}

const MEETING_KINDS: readonly {
  readonly id: MeetingKind;
  readonly zh: string;
  readonly en: string;
}[] = [
  {id: 'architecture_review', zh: '架构评审会', en: 'Architecture Review'},
  {id: 'req_clarification', zh: '需求澄清会', en: 'Requirements Clarification'},
  {id: 'pr_triage', zh: 'PR 风险会诊', en: 'PR Risk Triage'},
  {id: 'incident_postmortem', zh: '故障复盘会', en: 'Incident Postmortem'},
  {id: 'release_go_nogo', zh: '发布放行会', en: 'Release Go / No-Go'},
];

const AGENT_PRESETS: readonly MeetingParticipant[] = [
  {
    id: 'preset-claude',
    displayName: 'Claude Architect',
    role: 'Architecture Lead',
    vendorBrand: 'anthropic',
    cliId: 'claude',
    modelLabel: 'claude-sonnet-4.5',
  },
  {
    id: 'preset-codex',
    displayName: 'Codex Implementer',
    role: 'Core Implementation',
    vendorBrand: 'codex',
    cliId: 'codex',
    modelLabel: 'gpt-5.3-codex',
  },
  {
    id: 'preset-pi',
    displayName: 'Pi · DeepSeek Critic',
    role: 'Independent Reviewer',
    vendorBrand: 'deepseek',
    cliId: 'pi',
    modelLabel: 'pi · opencode-go/deepseek-v4.1-flash',
  },
  {
    id: 'preset-gemini',
    displayName: 'Gemini QA',
    role: 'Test & Verification',
    vendorBrand: 'gemini',
    cliId: 'gemini',
    modelLabel: 'gemini-2.5-pro',
  },
  {
    id: 'preset-opencode',
    displayName: 'OpenCode Steward',
    role: 'Infra & Release',
    vendorBrand: 'opencode',
    cliId: 'opencode',
    modelLabel: 'opencode/deepseek-v4.1',
  },
];

function kindLabel(kind: MeetingKind, language: StudioLang): string {
  const f = MEETING_KINDS.find(k => k.id === kind);
  return f ? (language === 'zh-CN' ? f.zh : f.en) : kind;
}

export function EngineeringMeetingsView({
  language,
  theme,
  meetingId,
  onSelectMeeting,
  onOpenPage,
  onBackToChat,
  onQuickChatRecordChange,
}: EngineeringMeetingsViewProps): ReactElement {
  const [meetings, setMeetings] = useState<MeetingRecord[]>([]);
  const activeId = meetingId ?? meetings[0]?.id;
  const [snapshot, setSnapshot] = useState<MeetingDetailPayload | null>(null);
  const detail = snapshot?.meeting.id === activeId ? snapshot : null;
  const [viewMode, setViewMode] = useState<'room' | 'schedule'>(
    meetingId ? 'room' : 'schedule',
  );
  const quickChatMeeting = viewMode === 'room' ? detail?.meeting : undefined;
  useEffect(() => {
    onQuickChatRecordChange?.(quickChatMeeting ?? null);
    return () => onQuickChatRecordChange?.(null);
  }, [onQuickChatRecordChange, quickChatMeeting]);
  const [draft, setDraft] = useState('');
  const [drawerMeetingId, setDrawerMeetingId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const createForm = useInlineCreateForm();
  const [newTitle, setNewTitle] = useState('');
  const [newKind, setNewKind] = useState<MeetingKind>('architecture_review');
  const [selectedPresetIds, setSelectedPresetIds] = useState<string[]>([
    'preset-claude',
    'preset-codex',
    'preset-pi',
  ]);
  const [newAgendaLine, setNewAgendaLine] = useState('');
  const [newStart, setNewStart] = useState('');
  const [newEnd, setNewEnd] = useState('');
  const [calendarDay, setCalendarDay] = useState(() => new Date());
  const [calendarMode, setCalendarMode] = useState<'week' | 'month'>('week');

  useEffect(() => {
    let active = true;
    const refresh = async (): Promise<void> => {
      try {
        const res = await fetchMeetings();
        if (active) setMeetings(res.meetings);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : String(err));
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (meetingId) setViewMode('room');
  }, [meetingId]);

  useEffect(() => {
    if (!activeId || viewMode !== 'room') return;
    let active = true;
    let next: number;
    const refresh = async (): Promise<void> => {
      try {
        const data = await fetchMeetingDetail(activeId);
        if (active) setSnapshot(data);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (active) next = window.setTimeout(() => void refresh(), 900);
      }
    };
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(next);
    };
  }, [activeId, viewMode]);

  const handleSelectMeeting = (id: string): void => {
    setError(null);
    setDraft('');
    setDrawerMeetingId(null);
    onSelectMeeting(id);
    setViewMode('room');
  };

  const drawerMeeting = drawerMeetingId
    ? (meetings.find(m => m.id === drawerMeetingId) ?? null)
    : null;

  const handleCreateMeeting = async (): Promise<void> => {
    const clean = newTitle.trim();
    if (!clean || running) return;
    await createForm.submit(async () => {
      setRunning(true);
      setError(null);
      try {
        const res = await createMeeting({
          title: clean,
          kind: newKind,
          status: newStart ? 'scheduled' : 'live',
          scheduledStart: newStart
            ? new Date(newStart).toISOString()
            : undefined,
          scheduledEnd: newEnd ? new Date(newEnd).toISOString() : undefined,
          participants: AGENT_PRESETS.filter(p =>
            selectedPresetIds.includes(p.id),
          ),
          agenda: newAgendaLine.trim()
            ? [
                {
                  id: `ag-${Date.now()}`,
                  title: newAgendaLine.trim(),
                  done: false,
                },
              ]
            : [],
        });
        setMeetings(prev => [
          ...prev.filter(meeting => meeting.id !== res.meeting.id),
          res.meeting,
        ]);
        setNewTitle('');
        setNewAgendaLine('');
        setNewStart('');
        setNewEnd('');
        handleSelectMeeting(res.meeting.id);
      } finally {
        setRunning(false);
      }
    });
  };

  const handleRunRound = async (targetSpeakerId?: string): Promise<void> => {
    if (!detail || running || detail.round?.status === 'running') return;
    setRunning(true);
    setError(null);
    try {
      const round = await runMeetingRound(detail.meeting.id, {targetSpeakerId});
      setSnapshot(round.detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleSendHumanTurn = async (
    kind: 'human' | 'decision' = 'human',
  ): Promise<void> => {
    if (!detail || !draft.trim() || sending) return;
    const text = draft.trim();
    const mention =
      kind === 'human' ? /@([a-zA-Z0-9_-]+)/.exec(text)?.[1] : undefined;
    setDraft('');
    setSending(true);
    setError(null);
    try {
      const posted = await postMeetingTurn(detail.meeting.id, {
        content: text,
        speakerName: t(language, '研发负责人', 'Engineering Lead'),
        kind,
        mentionedAgents: mention ? [mention] : [],
      });
      setSnapshot(posted.detail);
    } catch (err) {
      setDraft(current => current || text);
      setError(err instanceof Error ? err.message : String(err));
      return;
    } finally {
      setSending(false);
    }
    if (mention) await handleRunRound(mention);
  };

  const handleToggleAgenda = async (agendaId: string): Promise<void> => {
    if (!detail) return;
    const nextAgenda = detail.meeting.agenda.map(a =>
      a.id === agendaId ? {...a, done: !a.done} : a,
    );
    try {
      const res = await updateMeeting(detail.meeting.id, {agenda: nextAgenda});
      setSnapshot(current =>
        current?.meeting.id === res.meeting.id
          ? {...current, meeting: res.meeting}
          : current,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDistill = async (): Promise<void> => {
    if (!detail || running || detail.round?.status === 'running') return;
    setRunning(true);
    setError(null);
    try {
      const res = await distillMeeting(detail.meeting.id);
      setSnapshot(current =>
        current?.meeting.id === res.meeting.id
          ? {
              ...current,
              meeting: res.meeting,
              outputs: {note: res.note, adrNote: res.adrNote, tasks: res.tasks},
            }
          : current,
      );
      setMeetings(prev =>
        prev.map(meeting =>
          meeting.id === res.meeting.id ? res.meeting : meeting,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const calendar = useMemo(() => {
    const anchor = new Date(
      calendarDay.getFullYear(),
      calendarDay.getMonth(),
      calendarMode === 'month' ? 1 : calendarDay.getDate(),
    );
    const start = new Date(anchor);
    start.setDate(anchor.getDate() - ((anchor.getDay() + 6) % 7));
    const length = calendarMode === 'week' ? 7 : 42;
    const days = Array.from({length}, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return {
        date,
        items: meetings
          .filter(
            meeting =>
              new Date(meeting.scheduledStart).toDateString() ===
              date.toDateString(),
          )
          .sort(
            (first, second) =>
              Date.parse(first.scheduledStart) -
              Date.parse(second.scheduledStart),
          ),
      };
    });
    return {days, start, last: days.at(-1)!.date};
  }, [meetings, calendarDay, calendarMode]);

  const stepCalendar = (direction: number): void => {
    setCalendarDay(day =>
      calendarMode === 'month'
        ? new Date(day.getFullYear(), day.getMonth() + direction, 1)
        : new Date(
            day.getFullYear(),
            day.getMonth(),
            day.getDate() + direction * 7,
          ),
    );
  };

  const upcoming = meetings
    .filter(
      meeting =>
        meeting.status !== 'ended' &&
        Date.parse(meeting.scheduledEnd) >= Date.now(),
    )
    .sort(
      (first, second) =>
        Date.parse(first.scheduledStart) - Date.parse(second.scheduledStart),
    )
    .slice(0, 5);
  const roundRunning = running || detail?.round?.status === 'running';
  const meetingError =
    error ?? (detail?.round?.status === 'failed' ? detail.round.error : null);
  const dateLabel = new Intl.DateTimeFormat(language, {
    month: 'short',
    day: 'numeric',
  });
  const timeLabel = new Intl.DateTimeFormat(language, {
    hour: 'numeric',
    minute: '2-digit',
  });
  return (
    <section
      className="suite-page meeting-page"
      data-testid="engineering-meetings-view"
    >
      {/* Header */}
      <header className="suite-header">
        <div className="ws-page-title-group">
          <button
            type="button"
            className="ws-back-icon-btn"
            title={t(language, '返回主对话', 'Back to Master Agent')}
            onClick={onBackToChat}
          >
            <CdsIcon name="Users" size="small" />
          </button>
          <h1>{t(language, '多 Agent 会议', 'Meetings')}</h1>
        </div>

        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          <QuickChatToolbarSlot />
          <div style={{display: 'flex', gap: 4}}>
            <button
              type="button"
              className={`suite-tab-btn ${viewMode === 'room' ? 'is-active' : ''}`}
              onClick={() => setViewMode('room')}
            >
              {t(language, '实时会议室', 'Live Room')}
            </button>
            <button
              type="button"
              className={`suite-tab-btn ${viewMode === 'schedule' ? 'is-active' : ''}`}
              onClick={() => setViewMode('schedule')}
            >
              {t(language, '周历议程', 'Week Agenda')}
            </button>
          </div>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            data-testid="meetings-new-btn"
            ref={createForm.triggerRef}
            aria-expanded={createForm.open}
            disabled={createForm.pending}
            onClick={createForm.toggle}
          >
            + {t(language, '发起会议', 'New Meeting')}
          </button>
        </div>
      </header>

      {/* Create Meeting Panel */}
      {createForm.open ? (
        <form
          data-testid="meetings-create-form"
          onSubmit={event => {
            event.preventDefault();
            void handleCreateMeeting();
          }}
          onKeyDown={createForm.onKeyDown}
          onCompositionStart={createForm.onCompositionStart}
          onCompositionEnd={createForm.onCompositionEnd}
          style={{
            padding: '14px 20px',
            borderBottom: '1px solid var(--cds-hairline)',
            background: 'var(--cds-surface-0)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{display: 'flex', gap: 8, flexWrap: 'wrap'}}>
            <input
              ref={createForm.titleRef}
              type="text"
              className="suite-input"
              placeholder={t(
                language,
                '会议主题（如：API 幂等性架构评审）…',
                'Meeting title (e.g., API Idempotency Architecture Review)…',
              )}
              value={newTitle}
              onChange={e => setNewTitle(e.target.value)}
              style={{flex: '1 1 260px'}}
            />
            <select
              className="suite-select"
              value={newKind}
              onChange={e => setNewKind(e.target.value as MeetingKind)}
            >
              {MEETING_KINDS.map(k => (
                <option key={k.id} value={k.id}>
                  {language === 'zh-CN' ? k.zh : k.en}
                </option>
              ))}
            </select>
            <input
              type="text"
              className="suite-input"
              placeholder={t(
                language,
                '核心议程项（可选）',
                'Primary agenda item (optional)',
              )}
              value={newAgendaLine}
              onChange={e => setNewAgendaLine(e.target.value)}
              style={{flex: '1 1 220px'}}
            />
          </div>
          <div className="meeting-schedule-fields">
            <label>
              {t(
                language,
                '开始时间（留空则立即开始）',
                'Start time (leave blank to start now)',
              )}
              <input
                type="datetime-local"
                className="suite-input"
                value={newStart}
                onChange={e => setNewStart(e.target.value)}
              />
            </label>
            <label>
              {t(language, '结束时间（可选）', 'End time (optional)')}
              <input
                type="datetime-local"
                className="suite-input"
                min={newStart || undefined}
                value={newEnd}
                onChange={e => setNewEnd(e.target.value)}
              />
            </label>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                flexWrap: 'wrap',
              }}
            >
              <span style={{fontSize: 11.5, color: 'var(--cds-ink-muted)'}}>
                {t(language, '邀请模型 Agent：', 'Invite Vendor Agents:')}
              </span>
              {AGENT_PRESETS.map(p => {
                const checked = selectedPresetIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`suite-pill ${checked ? 'is-info' : ''}`}
                    style={{cursor: 'pointer', padding: '4px 9px'}}
                    onClick={() =>
                      setSelectedPresetIds(prev =>
                        checked
                          ? prev.filter(x => x !== p.id)
                          : [...prev, p.id],
                      )
                    }
                  >
                    <AgentBrandIcon
                      kernelId={normalizeVendorBrand(p.vendorBrand)}
                      theme={theme}
                      size={13}
                    />
                    <span>{p.displayName}</span>
                  </button>
                );
              })}
            </div>
            <div style={{display: 'flex', gap: 6}}>
              <button
                type="button"
                className="cds-btn is-sm"
                disabled={createForm.pending}
                onClick={createForm.cancel}
              >
                {t(language, '取消', 'Cancel')}
              </button>
              <button
                type="submit"
                className="cds-btn is-sm is-primary"
                disabled={!newTitle.trim() || running || createForm.pending}
              >
                {t(language, '创建并进入会议室', 'Create & Enter Room')}
              </button>
            </div>
          </div>
          {createForm.error ? <div role="alert">{createForm.error}</div> : null}
        </form>
      ) : null}

      {meetingError ? (
        <div className="meeting-room-status is-error" role="alert">
          {meetingError}
        </div>
      ) : null}

      {/* Main Content */}
      {viewMode === 'schedule' ? (
        <div className="suite-body meeting-calendar">
          <div className="meeting-calendar-toolbar">
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => setCalendarDay(new Date())}
            >
              {t(language, '今天', 'Today')}
            </button>
            <button
              type="button"
              className="cds-btn is-sm"
              aria-label={t(language, '上一时段', 'Previous period')}
              onClick={() => stepCalendar(-1)}
            >
              ‹
            </button>
            <button
              type="button"
              className="cds-btn is-sm"
              aria-label={t(language, '下一时段', 'Next period')}
              onClick={() => stepCalendar(1)}
            >
              ›
            </button>
            <strong>
              {calendarMode === 'week'
                ? `${dateLabel.format(calendar.start)} – ${dateLabel.format(calendar.last)}`
                : new Intl.DateTimeFormat(language, {
                    year: 'numeric',
                    month: 'long',
                  }).format(calendarDay)}
            </strong>
            <div className="meeting-calendar-switch">
              <button
                type="button"
                className="suite-tab-btn"
                aria-pressed={calendarMode === 'week'}
                onClick={() => setCalendarMode('week')}
              >
                {t(language, '周', 'Week')}
              </button>
              <button
                type="button"
                className="suite-tab-btn"
                aria-pressed={calendarMode === 'month'}
                onClick={() => setCalendarMode('month')}
              >
                {t(language, '月', 'Month')}
              </button>
            </div>
          </div>
          <div className="meeting-calendar-body">
            <div className={`meeting-calendar-grid is-${calendarMode}`}>
              {calendar.days.map(({date, items}) => (
                <section
                  key={date.toDateString()}
                  className="meeting-calendar-day"
                  aria-label={new Intl.DateTimeFormat(language, {
                    dateStyle: 'full',
                  }).format(date)}
                  data-today={date.toDateString() === new Date().toDateString()}
                >
                  <span className="meeting-calendar-date">
                    <span className="ws-cal-weekday">
                      {new Intl.DateTimeFormat(language, {
                        weekday: 'short',
                      }).format(date)}
                    </span>
                    <span className="ws-cal-day-num">{date.getDate()}</span>
                  </span>
                  {items.length ? (
                    <div className="meeting-calendar-day-events">
                      {items.map((meeting, idx) => {
                        const leadBrand = normalizeVendorBrand(
                          meeting.participants[0]?.vendorBrand ?? 'codex',
                        );
                        return (
                          <button
                            key={meeting.id}
                            type="button"
                            className={`meeting-calendar-event is-tone-${idx % 3}`}
                            data-status={meeting.status}
                            onClick={() => setDrawerMeetingId(meeting.id)}
                          >
                            <span className="ws-cal-event-head">
                              <strong>{meeting.title}</strong>
                              <span className="ws-agent-circle-avatar is-xs">
                                <AgentBrandIcon
                                  kernelId={leadBrand}
                                  theme={theme}
                                  size={12}
                                />
                              </span>
                            </span>
                            <span>
                              {timeLabel.format(
                                new Date(meeting.scheduledStart),
                              )}{' '}
                              –{' '}
                              {timeLabel.format(new Date(meeting.scheduledEnd))}
                            </span>
                            {meeting.repoLabel ? (
                              <span className="ws-cal-event-repo">
                                <span
                                  className="ws-entity-swatch"
                                  aria-hidden="true"
                                />
                                <span>{meeting.repoLabel}</span>
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </section>
              ))}
            </div>
            <aside className="meeting-calendar-upcoming">
              <strong>{t(language, '即将开始', 'Up next')}</strong>
              {upcoming.length ? (
                upcoming.map((meeting, idx) => {
                  const leadBrand = normalizeVendorBrand(
                    meeting.participants[0]?.vendorBrand ?? 'codex',
                  );
                  return (
                    <button
                      key={meeting.id}
                      type="button"
                      className={`meeting-calendar-event is-upcoming is-tone-${idx % 3}`}
                      data-status={meeting.status}
                      onClick={() => setDrawerMeetingId(meeting.id)}
                    >
                      <strong>{meeting.title}</strong>
                      <span>
                        {dateLabel.format(new Date(meeting.scheduledStart))} ·{' '}
                        {timeLabel.format(new Date(meeting.scheduledStart))}
                      </span>
                      <span className="ws-cal-upcoming-foot">
                        <span className="ws-cal-event-repo">
                          <span
                            className="ws-entity-swatch"
                            aria-hidden="true"
                          />
                          <span>
                            {meeting.repoLabel ||
                              t(language, '多 Agent 会议', 'Agent Sync')}
                          </span>
                        </span>
                        <span className="ws-agent-circle-avatar is-xs">
                          <AgentBrandIcon
                            kernelId={leadBrand}
                            theme={theme}
                            size={12}
                          />
                        </span>
                      </span>
                    </button>
                  );
                })
              ) : (
                <span>
                  {t(language, '暂无待开始的会议', 'No upcoming meetings')}
                </span>
              )}
            </aside>
            {drawerMeeting ? (
              <aside
                className="ws-meeting-drawer"
                data-testid="meeting-detail-drawer"
                aria-label={t(language, '会议详情', 'Meeting details')}
              >
                <div className="ws-meeting-drawer-head">
                  <span className="ws-meeting-drawer-head-title">
                    <CdsIcon name="Users" size="xs" />
                    <span>{t(language, '会议详情', 'Meeting')}</span>
                  </span>
                  <button
                    type="button"
                    className="ws-back-icon-btn"
                    aria-label={t(language, '关闭', 'Close')}
                    onClick={() => setDrawerMeetingId(null)}
                  >
                    <CdsIcon name="X" size="xs" />
                  </button>
                </div>
                <div className="ws-meeting-drawer-body">
                  <div className="ws-meeting-drawer-title-row">
                    <span className="ws-meeting-dot" aria-hidden="true" />
                    <strong>{drawerMeeting.title}</strong>
                  </div>
                  <div className="ws-meeting-drawer-time">
                    {dateLabel.format(new Date(drawerMeeting.scheduledStart))} ·{' '}
                    {timeLabel.format(new Date(drawerMeeting.scheduledStart))} –{' '}
                    {timeLabel.format(new Date(drawerMeeting.scheduledEnd))}
                  </div>
                  <div className="ws-meeting-join-card">
                    <div className="ws-meeting-join-info">
                      <strong>
                        {t(language, '多 Agent 实时会议室', 'Multi-Agent Room')}
                      </strong>
                      <span>
                        {drawerMeeting.repoLabel ||
                          t(
                            language,
                            '实时讨论与自动纪要',
                            'Live agent discussion',
                          )}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="ws-meeting-join-btn"
                      onClick={() => handleSelectMeeting(drawerMeeting.id)}
                    >
                      {t(language, '进入会议', 'Join')}
                    </button>
                  </div>

                  {drawerMeeting.repoLabel ? (
                    <div className="ws-meeting-drawer-section">
                      <span className="ws-meeting-drawer-label">
                        {t(language, '关联工程', 'Project')}
                      </span>
                      <div className="ws-meeting-drawer-project">
                        <span className="ws-entity-swatch" aria-hidden="true" />
                        <span>{drawerMeeting.repoLabel}</span>
                      </div>
                    </div>
                  ) : null}

                  <div className="ws-meeting-drawer-section">
                    <span className="ws-meeting-drawer-label">
                      {t(
                        language,
                        `${drawerMeeting.participants.length} 位参会 Agent`,
                        `${drawerMeeting.participants.length} agents`,
                      )}
                    </span>
                    <div className="ws-meeting-drawer-people">
                      {drawerMeeting.participants.map(p => (
                        <div key={p.id} className="ws-meeting-person-row">
                          <span className="ws-agent-circle-avatar">
                            <AgentBrandIcon
                              kernelId={normalizeVendorBrand(p.vendorBrand)}
                              theme={theme}
                              size={16}
                            />
                          </span>
                          <div className="ws-meeting-person-copy">
                            <strong>{p.displayName}</strong>
                            <span>{p.role}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="ws-meeting-drawer-section">
                    <span className="ws-meeting-drawer-label">
                      {t(language, '议程', 'Agenda')}
                    </span>
                    {drawerMeeting.agenda.length > 0 ? (
                      <ul className="ws-meeting-drawer-agenda">
                        {drawerMeeting.agenda.map(ag => (
                          <li key={ag.id}>{ag.title}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="ws-meeting-drawer-muted">
                        {t(
                          language,
                          '进入会议室后由多 Agent 动态推进提案与评审议程。',
                          'Agenda progresses dynamically during live multi-agent discussion.',
                        )}
                      </p>
                    )}
                  </div>
                </div>
              </aside>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="meeting-room-layout">
          {/* Left Meeting List */}
          <aside
            className="meeting-room-list"
            style={{
              background: 'var(--cds-surface-0)',
              overflowY: 'auto',
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
            }}
          >
            <div
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: 'var(--cds-ink-muted)',
                padding: '2px 4px',
              }}
            >
              {t(
                language,
                `全部工程会议 (${meetings.length})`,
                `All Engineering Meetings (${meetings.length})`,
              )}
            </div>
            <div className="meeting-room-list-items">
              {meetings.map(m => {
                const active = m.id === activeId;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => void handleSelectMeeting(m.id)}
                    className="suite-card"
                    style={{
                      padding: '10px 11px',
                      textAlign: 'left',
                      cursor: 'pointer',
                      borderColor: active
                        ? 'var(--cds-accent)'
                        : 'var(--cds-hairline)',
                      background: active
                        ? 'var(--cds-surface-1)'
                        : 'transparent',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <span
                        className={`suite-pill ${m.status === 'live' ? 'is-ok' : ''}`}
                        style={{fontSize: 10}}
                      >
                        {m.status === 'live' ? '● Live' : m.status}
                      </span>
                      <span
                        style={{fontSize: 10.5, color: 'var(--cds-ink-muted)'}}
                      >
                        {kindLabel(m.kind, language)}
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        marginTop: 5,
                        lineHeight: 1.35,
                      }}
                    >
                      {m.title}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                        marginTop: 7,
                      }}
                    >
                      {m.participants.map(p => (
                        <AgentBrandIcon
                          key={p.id}
                          kernelId={normalizeVendorBrand(p.vendorBrand)}
                          theme={theme}
                          size={14}
                        />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Center Live Transcript & Controls */}
          <div
            className="meeting-room-main"
            style={{
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              background: 'var(--cds-surface-1)',
            }}
          >
            {detail ? (
              <>
                <div
                  style={{
                    padding: '12px 18px',
                    borderBottom: '1px solid var(--cds-hairline)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div
                      style={{display: 'flex', alignItems: 'center', gap: 8}}
                    >
                      <strong style={{fontSize: 14}}>
                        {detail.meeting.title}
                      </strong>
                      <span
                        className={`suite-pill ${detail.meeting.status === 'live' ? 'is-ok' : ''}`}
                      >
                        {detail.meeting.status}
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--cds-ink-muted)',
                        marginTop: 2,
                      }}
                    >
                      {detail.meeting.repoLabel
                        ? `${detail.meeting.repoLabel} · `
                        : ''}
                      {dateLabel.format(
                        new Date(detail.meeting.scheduledStart),
                      )}{' '}
                      {timeLabel.format(
                        new Date(detail.meeting.scheduledStart),
                      )}{' '}
                      · {detail.turns.length}{' '}
                      {t(language, '条发言记录', 'turns recorded')}
                    </div>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      flexWrap: 'wrap',
                    }}
                  >
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      data-testid="meeting-run-round-btn"
                      disabled={
                        roundRunning || detail.meeting.status === 'ended'
                      }
                      onClick={() => void handleRunRound()}
                    >
                      {roundRunning
                        ? t(language, '多模型讨论中…', 'Running Round…')
                        : t(
                            language,
                            '触发多 Agent 轮次发言',
                            'Run Agent Round',
                          )}
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm is-primary"
                      data-testid="meeting-distill-btn"
                      disabled={roundRunning}
                      onClick={() => void handleDistill()}
                    >
                      {t(
                        language,
                        '一键沉淀纪要 + ADR + 任务',
                        'Distill Minutes + ADR + Tasks',
                      )}
                    </button>
                  </div>
                </div>

                {detail.round?.status === 'running' ? (
                  <div
                    className="meeting-room-status"
                    role="status"
                    data-testid="meeting-current-speaker"
                  >
                    {detail.round.speaker
                      ? t(
                          language,
                          `${detail.round.speaker} 正在发言`,
                          `${detail.round.speaker} is speaking`,
                        )
                      : t(language, '正在连接模型…', 'Connecting to a model…')}
                  </div>
                ) : null}
                {detail.outputs?.note ||
                detail.outputs?.adrNote ||
                detail.outputs?.tasks.length ? (
                  <div className="meeting-room-outputs">
                    {detail.outputs.note ? (
                      <button
                        type="button"
                        className="cds-btn is-sm"
                        data-testid="meeting-open-minutes"
                        onClick={() =>
                          onOpenPage('notes', detail.outputs!.note!.id)
                        }
                      >
                        {t(language, '打开纪要', 'Open minutes')}
                      </button>
                    ) : null}
                    {detail.outputs.adrNote ? (
                      <button
                        type="button"
                        className="cds-btn is-sm"
                        data-testid="meeting-open-adr"
                        onClick={() =>
                          onOpenPage('notes', detail.outputs!.adrNote!.id)
                        }
                      >
                        {t(language, '打开 ADR', 'Open ADR')}
                      </button>
                    ) : null}
                    {detail.outputs.tasks.map(task => (
                      <button
                        key={task.id}
                        type="button"
                        className="cds-btn is-sm"
                        data-testid={`meeting-open-task-${task.id}`}
                        onClick={() => onOpenPage('tasks', task.id)}
                      >
                        {task.title}
                      </button>
                    ))}
                  </div>
                ) : null}
                {/* Transcript Stream */}
                <div
                  style={{
                    flex: 1,
                    overflowY: 'auto',
                    padding: '16px 20px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  {detail.turns.map(turn => (
                    <div
                      key={turn.id}
                      className="suite-card"
                      style={{
                        padding: '12px 14px',
                        background:
                          turn.kind === 'human'
                            ? 'var(--cds-surface-0)'
                            : 'var(--cds-surface-1)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          marginBottom: 6,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                          }}
                        >
                          {turn.vendorBrand === 'kimi' ||
                          turn.vendorBrand === 'hermes' ? (
                            <CdsIcon name="Sparkle" size="sm" />
                          ) : (
                            <AgentBrandIcon
                              kernelId={normalizeVendorBrand(turn.vendorBrand)}
                              theme={theme}
                              size={18}
                            />
                          )}
                          <strong style={{fontSize: 12.8}}>
                            {turn.speakerName}
                          </strong>
                          <span className="suite-pill" data-kind={turn.kind}>
                            {turn.kind === 'decision'
                              ? t(language, '已记录决定', 'Recorded decision')
                              : turn.kind === 'human'
                                ? t(language, '人工发言', 'Human')
                                : turn.kind === 'agent'
                                  ? turn.liveCliUsed
                                    ? t(language, '模型发言', 'Model')
                                    : t(language, '历史演示', 'Historical demo')
                                  : t(language, '系统', 'System')}
                          </span>
                          <span>{turn.speakerRole}</span>
                          {turn.modelLabel ? (
                            <span
                              style={{
                                fontSize: 11,
                                fontFamily: 'var(--mp-font-mono)',
                                color: 'var(--cds-ink-muted)',
                              }}
                            >
                              {turn.modelLabel}
                            </span>
                          ) : null}
                        </div>
                        <span
                          style={{
                            fontSize: 10.5,
                            color: 'var(--cds-ink-muted)',
                            fontFamily: 'var(--mp-font-mono)',
                          }}
                        >
                          #{turn.seq} {turn.liveCliUsed ? '· LIVE CLI' : ''}
                        </span>
                      </div>
                      <div
                        style={{
                          fontSize: 13,
                          lineHeight: 1.6,
                          color: 'var(--cds-ink)',
                        }}
                      >
                        {turn.content}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Clean single-box discussion input (zero inline form clutter) */}
                {detail.meeting.status !== 'ended' ? (
                  <div className="ws-msg-composer-wrap">
                    <div className="ws-msg-composer-box">
                      <textarea
                        rows={2}
                        data-testid="meeting-composer-input"
                        value={draft}
                        onChange={e => setDraft(e.target.value)}
                        onKeyDown={e => {
                          if (
                            e.key === 'Enter' &&
                            !e.shiftKey &&
                            !e.nativeEvent.isComposing &&
                            e.nativeEvent.keyCode !== 229
                          ) {
                            e.preventDefault();
                            void handleSendHumanTurn();
                          }
                        }}
                        placeholder={t(
                          language,
                          '补充观点或输入 @ 提及参会 Agent…',
                          'Add a note or @mention a participating agent…',
                        )}
                      />
                      <div className="ws-msg-composer-bar">
                        <div className="ws-msg-composer-tools">
                          <button
                            type="button"
                            className="ws-msg-tool-btn"
                            disabled={roundRunning}
                            onClick={() => void handleRunRound()}
                          >
                            <span>
                              {t(
                                language,
                                '推进下一轮讨论',
                                'Advance discussion',
                              )}
                            </span>
                          </button>
                        </div>
                        <button
                          type="button"
                          className="ws-msg-send-btn"
                          disabled={sending || !draft.trim()}
                          onClick={() => void handleSendHumanTurn()}
                          aria-label={t(language, '发送', 'Send')}
                        >
                          ↑
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>

          {/* Right Roster & Agenda Sidebar */}
          <aside
            className="meeting-room-roster"
            style={{
              background: 'var(--cds-surface-0)',
              overflowY: 'auto',
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
            }}
          >
            {detail ? (
              <>
                <div>
                  <div
                    style={{fontSize: 11.5, fontWeight: 600, marginBottom: 8}}
                  >
                    {t(language, '参会模型阵容', 'Participating Models')} (
                    {detail.meeting.participants.length})
                  </div>
                  <div
                    style={{display: 'flex', flexDirection: 'column', gap: 7}}
                  >
                    {detail.meeting.participants.map(p => (
                      <div
                        key={p.id}
                        className="suite-card"
                        style={{
                          padding: '8px 10px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            minWidth: 0,
                          }}
                        >
                          <AgentBrandIcon
                            kernelId={normalizeVendorBrand(p.vendorBrand)}
                            theme={theme}
                            size={18}
                          />
                          <div style={{minWidth: 0}}>
                            <div
                              style={{
                                fontSize: 12,
                                fontWeight: 600,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {p.displayName}
                            </div>
                            <div
                              style={{
                                fontSize: 10.5,
                                color: 'var(--cds-ink-muted)',
                              }}
                            >
                              {p.role}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="cds-btn is-sm"
                          style={{height: 24, padding: '0 7px', fontSize: 11}}
                          disabled={
                            roundRunning || detail.meeting.status === 'ended'
                          }
                          onClick={() => void handleRunRound(p.id)}
                        >
                          {t(language, '点名', 'Ask')}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <div
                    style={{fontSize: 11.5, fontWeight: 600, marginBottom: 8}}
                  >
                    {t(language, '会议议程进度', 'Agenda Checklist')}
                  </div>
                  <div
                    style={{display: 'flex', flexDirection: 'column', gap: 6}}
                  >
                    {detail.meeting.agenda.map(ag => (
                      <label
                        key={ag.id}
                        className="suite-card"
                        style={{
                          padding: '8px 10px',
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 8,
                          fontSize: 12,
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={ag.done}
                          onChange={() => void handleToggleAgenda(ag.id)}
                          style={{
                            width: 15,
                            height: 15,
                            flexShrink: 0,
                            marginTop: 2,
                          }}
                        />
                        <span
                          style={{
                            textDecoration: ag.done ? 'line-through' : 'none',
                            color: ag.done
                              ? 'var(--cds-ink-muted)'
                              : 'var(--cds-ink)',
                          }}
                        >
                          {ag.title}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                {detail.meeting.summaryMarkdown ? (
                  <div
                    className="suite-card"
                    style={{padding: 10, fontSize: 11.8}}
                  >
                    <div style={{fontWeight: 600, marginBottom: 4}}>
                      {t(language, '会议沉淀摘要', 'Distilled Summary')}
                    </div>
                    <div
                      style={{
                        color: 'var(--cds-ink-secondary)',
                        lineHeight: 1.5,
                      }}
                    >
                      {detail.meeting.summaryMarkdown}
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </aside>
        </div>
      )}
    </section>
  );
}
