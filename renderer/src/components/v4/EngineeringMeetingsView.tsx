import {useEffect, useMemo, useState, type ReactElement} from 'react';
import type {
  MeetingDetailPayload,
  MeetingDistillResult,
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

export interface EngineeringMeetingsViewProps {
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onOpenPage: (page: 'notes' | 'tasks') => void;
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
  onOpenPage,
  onBackToChat,
}: EngineeringMeetingsViewProps): ReactElement {
  const [meetings, setMeetings] = useState<MeetingRecord[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MeetingDetailPayload | null>(null);
  const [viewMode, setViewMode] = useState<'room' | 'schedule'>('room');
  const [draft, setDraft] = useState('');
  const [useLiveCli, setUseLiveCli] = useState(false);
  const [running, setRunning] = useState(false);
  const [distillResult, setDistillResult] =
    useState<MeetingDistillResult | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newKind, setNewKind] = useState<MeetingKind>('architecture_review');
  const [selectedPresetIds, setSelectedPresetIds] = useState<string[]>([
    'preset-claude',
    'preset-codex',
    'preset-pi',
  ]);
  const [newAgendaLine, setNewAgendaLine] = useState('');

  const loadList = async (selectId?: string): Promise<void> => {
    const res = await fetchMeetings();
    setMeetings(res.meetings);
    const nextId = selectId ?? activeId ?? res.meetings[0]?.id ?? null;
    if (nextId) {
      setActiveId(nextId);
      const det = await fetchMeetingDetail(nextId);
      setDetail(det);
    }
  };

  useEffect(() => {
    void loadList();
  }, []);

  const handleSelectMeeting = async (id: string): Promise<void> => {
    setActiveId(id);
    setDistillResult(null);
    setViewMode('room');
    const det = await fetchMeetingDetail(id);
    setDetail(det);
  };

  const handleCreateMeeting = async (): Promise<void> => {
    const clean = newTitle.trim();
    if (!clean) return;
    const participants = AGENT_PRESETS.filter(p =>
      selectedPresetIds.includes(p.id),
    );
    const res = await createMeeting({
      title: clean,
      kind: newKind,
      status: 'live',
      participants:
        participants.length > 0 ? participants : AGENT_PRESETS.slice(0, 3),
      agenda: [
        {
          id: `ag-${Date.now()}`,
          title:
            newAgendaLine.trim() ||
            `Align architecture & acceptance checks for ${clean}`,
          done: false,
        },
      ],
    });
    setNewTitle('');
    setNewAgendaLine('');
    setShowCreate(false);
    await loadList(res.meeting.id);
    setViewMode('room');
  };

  const handleSendHumanTurn = async (): Promise<void> => {
    if (!detail || !draft.trim() || running) return;
    const text = draft.trim();
    setDraft('');
    setRunning(true);
    try {
      const mentionMatch = /@([a-zA-Z0-9_-]+)/.exec(text);
      const posted = await postMeetingTurn(detail.meeting.id, {
        content: text,
        speakerName: 'Engineer',
        vendorBrand: 'human',
        kind: 'human',
        mentionedAgents: mentionMatch ? [mentionMatch[1]!] : [],
      });
      setDetail(posted.detail);
      const round = await runMeetingRound(detail.meeting.id, {
        prompt: text,
        targetSpeakerId: mentionMatch?.[1],
        useLiveCli,
      });
      setDetail(round.detail);
    } finally {
      setRunning(false);
    }
  };

  const handleRunRound = async (targetSpeakerId?: string): Promise<void> => {
    if (!detail || running) return;
    setRunning(true);
    try {
      const round = await runMeetingRound(detail.meeting.id, {
        targetSpeakerId,
        useLiveCli,
      });
      setDetail(round.detail);
      const res = await fetchMeetings();
      setMeetings(res.meetings);
    } finally {
      setRunning(false);
    }
  };

  const handleToggleAgenda = async (agendaId: string): Promise<void> => {
    if (!detail) return;
    const nextAgenda = detail.meeting.agenda.map(a =>
      a.id === agendaId ? {...a, done: !a.done} : a,
    );
    const res = await updateMeeting(detail.meeting.id, {agenda: nextAgenda});
    setDetail({...detail, meeting: res.meeting});
  };

  const handleDistill = async (): Promise<void> => {
    if (!detail || running) return;
    setRunning(true);
    try {
      const res = await distillMeeting(detail.meeting.id);
      setDistillResult(res);
      setDetail({...detail, meeting: res.meeting});
      const listRes = await fetchMeetings();
      setMeetings(listRes.meetings);
    } finally {
      setRunning(false);
    }
  };

  const weekSlots = useMemo(() => {
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    return days.map((d, idx) => ({
      day: d,
      items: meetings.filter((_, mi) => mi % days.length === idx),
    }));
  }, [meetings]);

  return (
    <section className="suite-page" data-testid="engineering-meetings-view">
      {/* Header */}
      <header className="suite-header">
        <div style={{display: 'flex', alignItems: 'center', gap: 10}}>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={onBackToChat}
          >
            <CdsIcon name="ArrowLeft" size="xs" />
            <span>{t(language, '主对话', 'Agents')}</span>
          </button>
          <strong style={{fontSize: 15}}>
            {t(
              language,
              '多 Agent 工程会议室',
              'Multi-Agent Engineering Meetings',
            )}
          </strong>
        </div>

        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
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
            onClick={() => setShowCreate(v => !v)}
          >
            + {t(language, '发起会议', 'New Meeting')}
          </button>
        </div>
      </header>

      {/* Create Meeting Panel */}
      {showCreate ? (
        <div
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
                onClick={() => setShowCreate(false)}
              >
                {t(language, '取消', 'Cancel')}
              </button>
              <button
                type="button"
                className="cds-btn is-sm is-primary"
                disabled={!newTitle.trim()}
                onClick={() => void handleCreateMeeting()}
              >
                {t(language, '创建并进入会议室', 'Create & Enter Room')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Main Content */}
      {viewMode === 'schedule' ? (
        <div className="suite-body">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
              gap: 12,
            }}
          >
            {weekSlots.map(col => (
              <div
                key={col.day}
                className="suite-card"
                style={{padding: 12, minHeight: 360}}
              >
                <div
                  style={{
                    fontSize: 12.5,
                    fontWeight: 600,
                    paddingBottom: 8,
                    borderBottom: '1px solid var(--cds-hairline)',
                    marginBottom: 10,
                  }}
                >
                  {col.day}
                </div>
                <div style={{display: 'flex', flexDirection: 'column', gap: 8}}>
                  {col.items.map(m => (
                    <button
                      key={m.id}
                      type="button"
                      className="suite-card"
                      style={{
                        padding: 10,
                        textAlign: 'left',
                        cursor: 'pointer',
                        borderLeft: `3px solid ${m.status === 'live' ? '#16a34a' : '#2563eb'}`,
                        background: 'var(--cds-surface-0)',
                      }}
                      onClick={() => void handleSelectMeeting(m.id)}
                    >
                      <div
                        style={{fontSize: 11, color: 'var(--cds-ink-muted)'}}
                      >
                        {kindLabel(m.kind, language)}
                      </div>
                      <div
                        style={{fontSize: 12.5, fontWeight: 600, marginTop: 3}}
                      >
                        {m.title}
                      </div>
                      <div style={{display: 'flex', gap: 4, marginTop: 6}}>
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
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'grid',
            gridTemplateColumns: '264px minmax(0, 1fr) 290px',
          }}
        >
          {/* Left Meeting List */}
          <aside
            style={{
              borderRight: '1px solid var(--cds-hairline)',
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
                    background: active ? 'var(--cds-surface-1)' : 'transparent',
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
          </aside>

          {/* Center Live Transcript & Controls */}
          <div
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
                      {detail.meeting.repoLabel} · {detail.turns.length}{' '}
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
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        fontSize: 11.5,
                        color: 'var(--cds-ink-secondary)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={useLiveCli}
                        onChange={e => setUseLiveCli(e.target.checked)}
                        style={{width: 14, height: 14, flexShrink: 0}}
                      />
                      <span>
                        {t(language, '优先真实本机 CLI', 'Live Local CLI')}
                      </span>
                    </label>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      data-testid="meeting-run-round-btn"
                      disabled={running}
                      onClick={() => void handleRunRound()}
                    >
                      {running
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
                      disabled={running}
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

                {/* Distill Confirmation Banner */}
                {distillResult ? (
                  <div
                    style={{
                      padding: '10px 18px',
                      borderBottom: '1px solid var(--cds-hairline)',
                      background: 'rgba(22, 163, 74, 0.07)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      fontSize: 12,
                    }}
                  >
                    <span>
                      ✓ {t(language, '已写入数据库：', 'Persisted to SQLite: ')}{' '}
                      <strong>{distillResult.note.title}</strong> ·{' '}
                      <strong>{distillResult.adrNote.title}</strong> ·{' '}
                      {distillResult.tasks.length}{' '}
                      {t(language, '条任务', 'task(s)')}
                    </span>
                    <div style={{display: 'flex', gap: 6}}>
                      <button
                        type="button"
                        className="cds-btn is-sm"
                        onClick={() => onOpenPage('notes')}
                      >
                        {t(language, '查看笔记/ADR', 'Open Notes')}
                      </button>
                      <button
                        type="button"
                        className="cds-btn is-sm"
                        onClick={() => onOpenPage('tasks')}
                      >
                        {t(language, '查看任务', 'Open Tasks')}
                      </button>
                    </div>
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
                          <AgentBrandIcon
                            kernelId={normalizeVendorBrand(turn.vendorBrand)}
                            theme={theme}
                            size={18}
                          />
                          <strong style={{fontSize: 12.8}}>
                            {turn.speakerName}
                          </strong>
                          <span className="suite-pill">{turn.speakerRole}</span>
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

                {/* Human Interjection Composer */}
                <div
                  style={{
                    padding: '12px 18px',
                    borderTop: '1px solid var(--cds-hairline)',
                    background: 'var(--cds-surface-0)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      gap: 6,
                      flexWrap: 'wrap',
                      alignItems: 'center',
                    }}
                  >
                    <span style={{fontSize: 11, color: 'var(--cds-ink-muted)'}}>
                      {t(language, '点名发言：', 'Mention model:')}
                    </span>
                    {detail.meeting.participants.map(p => (
                      <button
                        key={p.id}
                        type="button"
                        className="suite-pill"
                        style={{cursor: 'pointer'}}
                        onClick={() =>
                          setDraft(d => `${d ? `${d} ` : ''}@${p.vendorBrand} `)
                        }
                      >
                        <AgentBrandIcon
                          kernelId={normalizeVendorBrand(p.vendorBrand)}
                          theme={theme}
                          size={12}
                        />
                        <span>@{p.vendorBrand}</span>
                      </button>
                    ))}
                  </div>
                  <div style={{display: 'flex', gap: 8}}>
                    <input
                      type="text"
                      className="suite-input"
                      data-testid="meeting-composer-input"
                      value={draft}
                      onChange={e => setDraft(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSendHumanTurn();
                        }
                      }}
                      placeholder={t(
                        language,
                        '插话提问或 @anthropic / @codex / @deepseek 点名评审…',
                        'Interject or mention @anthropic / @codex / @deepseek…',
                      )}
                      style={{flex: 1, height: 36}}
                    />
                    <button
                      type="button"
                      className="cds-btn is-primary"
                      disabled={running || !draft.trim()}
                      onClick={() => void handleSendHumanTurn()}
                    >
                      {t(language, '发言并触发回应', 'Speak')}
                    </button>
                  </div>
                </div>
              </>
            ) : null}
          </div>

          {/* Right Roster & Agenda Sidebar */}
          <aside
            style={{
              borderLeft: '1px solid var(--cds-hairline)',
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
                          disabled={running}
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
