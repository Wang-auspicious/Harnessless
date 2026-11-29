import {QuickChatToolbarSlot} from './QuickChatToolbarSlot.tsx';
import {useEffect, useState, type ReactElement} from 'react';
import type {
  MessageThreadDetail,
  MessageThreadRecord,
} from '../../../../src/shared/workspace-suite-types.ts';
import {
  convertThreadToMeeting,
  convertThreadToTask,
  createMessageThread,
  draftMessageReply,
  fetchMessageThreadDetail,
  fetchMessageThreads,
  replyToMessageThread,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface EngineeringMessagesViewProps {
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onOpenPage: (page: 'tasks' | 'meetings') => void;
  readonly onBackToChat: () => void;
}

export function EngineeringMessagesView({
  language,
  theme,
  onOpenPage,
  onBackToChat,
}: EngineeringMessagesViewProps): ReactElement {
  const [threads, setThreads] = useState<MessageThreadRecord[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MessageThreadDetail | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newMsg, setNewMsg] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const loadThreads = async (focusId?: string): Promise<void> => {
    const res = await fetchMessageThreads();
    setThreads(res.threads);
    const next = focusId ?? activeId ?? res.threads[0]?.id ?? null;
    if (next) {
      setActiveId(next);
      setDetail(await fetchMessageThreadDetail(next));
    }
  };

  useEffect(() => {
    void loadThreads();
  }, []);

  const handleSelect = async (id: string): Promise<void> => {
    setActiveId(id);
    setNotice(null);
    setDetail(await fetchMessageThreadDetail(id));
  };

  const handleSendReply = async (): Promise<void> => {
    if (!detail || !replyDraft.trim()) return;
    const text = replyDraft.trim();
    setReplyDraft('');
    const res = await replyToMessageThread(detail.thread.id, {
      content: text,
      authorName: 'Engineer',
      authorKind: 'human',
      vendorBrand: 'human',
    });
    setDetail(res.detail);
    setThreads(prev =>
      prev.map(th => (th.id === res.detail.thread.id ? res.detail.thread : th)),
    );
  };

  const handleAiDraft = async (): Promise<void> => {
    if (!detail) return;
    const res = await draftMessageReply(detail.thread.id);
    setReplyDraft(res.draft);
  };

  const handleToTask = async (): Promise<void> => {
    if (!detail) return;
    const res = await convertThreadToTask(detail.thread.id);
    setNotice(
      t(
        language,
        `已创建任务：${res.task.title}`,
        `Created task: ${res.task.title}`,
      ),
    );
  };

  const handleToMeeting = async (): Promise<void> => {
    if (!detail) return;
    const res = await convertThreadToMeeting(detail.thread.id);
    setNotice(
      t(
        language,
        `已拉起同步会议：${res.meeting.title}`,
        `Started sync meeting: ${res.meeting.title}`,
      ),
    );
  };

  const handleCreateThread = async (): Promise<void> => {
    if (!newTitle.trim()) return;
    const res = await createMessageThread({
      title: newTitle.trim(),
      content: newMsg.trim() || undefined,
      channelTag: 'engineering',
      workflowLabel: 'Harnessless',
      specLabel: 'Spec IR',
    });
    setNewTitle('');
    setNewMsg('');
    setShowNew(false);
    await loadThreads(res.thread.id);
  };

  return (
    <section className="suite-page" data-testid="engineering-messages-view">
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
            {t(language, '跨实体工程消息流 Messages', 'Engineering Messages')}
          </strong>
        </div>

        <div className="suite-quick-actions">
          <QuickChatToolbarSlot />
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            onClick={() => setShowNew(v => !v)}
          >
            + {t(language, '新建讨论线程', 'New Thread')}
          </button>
        </div>
      </header>

      {showNew ? (
        <div
          style={{
            padding: '12px 20px',
            borderBottom: '1px solid var(--cds-hairline)',
            background: 'var(--cds-surface-0)',
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <input
            type="text"
            className="suite-input"
            placeholder={t(language, '讨论主题…', 'Thread title…')}
            value={newTitle}
            onChange={e => setNewTitle(e.target.value)}
            style={{flex: '1 1 220px'}}
          />
          <input
            type="text"
            className="suite-input"
            placeholder={t(language, '首条消息内容…', 'Opening message…')}
            value={newMsg}
            onChange={e => setNewMsg(e.target.value)}
            style={{flex: '2 1 280px'}}
          />
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            disabled={!newTitle.trim()}
            onClick={() => void handleCreateThread()}
          >
            {t(language, '创建', 'Create')}
          </button>
        </div>
      ) : null}

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: '290px minmax(0, 1fr)',
        }}
      >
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
          {threads.map(th => {
            const active = th.id === activeId;
            return (
              <button
                key={th.id}
                type="button"
                onClick={() => void handleSelect(th.id)}
                className="suite-card"
                style={{
                  padding: '10px 12px',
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
                  <span className="suite-pill" style={{fontSize: 10}}>
                    #{th.channelTag}
                  </span>
                  <span className="suite-pill" style={{fontSize: 10}}>
                    {th.specLabel}
                  </span>
                </div>
                <div style={{fontSize: 12.6, fontWeight: 600, marginTop: 5}}>
                  {th.title}
                </div>
                <div
                  style={{
                    fontSize: 11.5,
                    color: 'var(--cds-ink-muted)',
                    marginTop: 4,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {th.lastPreview}
                </div>
                <div style={{display: 'flex', gap: 4, marginTop: 6}}>
                  {th.participants.map((p, idx) => (
                    <AgentBrandIcon
                      key={`${p}-${idx}`}
                      kernelId={normalizeVendorBrand(p)}
                      theme={theme}
                      size={13}
                    />
                  ))}
                </div>
              </button>
            );
          })}
        </aside>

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
                  <strong style={{fontSize: 14}}>{detail.thread.title}</strong>
                  <div style={{display: 'flex', gap: 6, marginTop: 4}}>
                    <span className="suite-pill">
                      {detail.thread.workflowLabel}
                    </span>
                    <span className="suite-pill">
                      {detail.thread.specLabel}
                    </span>
                  </div>
                </div>
                <div style={{display: 'flex', gap: 6}}>
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    onClick={() => void handleToTask()}
                  >
                    {t(language, '一键转任务', 'To Task')}
                  </button>
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    onClick={() => void handleToMeeting()}
                  >
                    {t(language, '拉起会议', 'Start Meeting')}
                  </button>
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    onClick={() => void handleAiDraft()}
                  >
                    {t(language, 'AI 起草回复', 'AI Draft')}
                  </button>
                </div>
              </div>

              {notice ? (
                <div
                  style={{
                    padding: '8px 18px',
                    background: 'rgba(22, 163, 74, 0.08)',
                    borderBottom: '1px solid var(--cds-hairline)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 12,
                  }}
                >
                  <span>✓ {notice}</span>
                  <div style={{display: 'flex', gap: 6}}>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      onClick={() => onOpenPage('tasks')}
                    >
                      Tasks
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      onClick={() => onOpenPage('meetings')}
                    >
                      Meetings
                    </button>
                  </div>
                </div>
              ) : null}

              <div
                style={{
                  flex: 1,
                  overflowY: 'auto',
                  padding: '16px 20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                {detail.messages.map(m => (
                  <div
                    key={m.id}
                    className="suite-card"
                    style={{padding: '11px 14px'}}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 7,
                        marginBottom: 5,
                      }}
                    >
                      <AgentBrandIcon
                        kernelId={normalizeVendorBrand(m.vendorBrand)}
                        theme={theme}
                        size={16}
                      />
                      <strong style={{fontSize: 12.6}}>{m.authorName}</strong>
                      {m.modelLabel ? (
                        <span
                          style={{
                            fontSize: 11,
                            fontFamily: 'var(--mp-font-mono)',
                            color: 'var(--cds-ink-muted)',
                          }}
                        >
                          {m.modelLabel}
                        </span>
                      ) : null}
                    </div>
                    <div style={{fontSize: 13, lineHeight: 1.58}}>
                      {m.content}
                    </div>
                  </div>
                ))}
              </div>

              <div
                style={{
                  padding: '12px 18px',
                  borderTop: '1px solid var(--cds-hairline)',
                  background: 'var(--cds-surface-0)',
                  display: 'flex',
                  gap: 8,
                }}
              >
                <input
                  type="text"
                  className="suite-input"
                  value={replyDraft}
                  onChange={e => setReplyDraft(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendReply();
                    }
                  }}
                  placeholder={t(
                    language,
                    '输入回复或点击右上角 AI 起草回复…',
                    'Write a reply or click AI Draft…',
                  )}
                  style={{flex: 1, height: 36}}
                />
                <button
                  type="button"
                  className="cds-btn is-primary"
                  disabled={!replyDraft.trim()}
                  onClick={() => void handleSendReply()}
                >
                  {t(language, '发送', 'Send')}
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
