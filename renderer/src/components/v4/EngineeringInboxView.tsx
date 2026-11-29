import {useEffect, useMemo, useState, type ReactElement} from 'react';
import type {
  InboxCategory,
  InboxItemRecord,
} from '../../../../src/shared/workspace-suite-types.ts';
import type {SuperAgentAttentionItem} from '../../../../src/shared/twin-checkpoint-types.ts';
import {
  escalateInboxToMeeting,
  escalateInboxToTask,
  fetchInbox,
  markAllInboxRead,
  updateInboxItem,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface EngineeringInboxViewProps {
  readonly superagentItems: readonly SuperAgentAttentionItem[];
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly busy: boolean;
  readonly onResolveSuperagent: (
    item: SuperAgentAttentionItem,
    optionId: string,
  ) => Promise<void>;
  readonly onFocusInChat: (sessionId: string) => void;
  readonly onOpenPage: (page: 'tasks' | 'meetings') => void;
  readonly onBackToChat: () => void;
}

const CATEGORIES: readonly {
  readonly id: 'all' | 'unread' | InboxCategory;
  readonly zh: string;
  readonly en: string;
}[] = [
  {id: 'all', zh: '全部', en: 'All'},
  {id: 'unread', zh: '未读', en: 'Unread'},
  {id: 'approvals', zh: '审批拍板', en: 'Approvals'},
  {id: 'reviews', zh: '代码审校', en: 'Reviews'},
  {id: 'ci_tests', zh: 'CI 与测试', en: 'CI & Tests'},
  {id: 'meetings', zh: '工程会议', en: 'Meetings'},
  {id: 'escalations', zh: '阻塞升级', en: 'Escalations'},
];

export function EngineeringInboxView({
  superagentItems,
  language,
  theme,
  busy,
  onResolveSuperagent,
  onFocusInChat,
  onOpenPage,
  onBackToChat,
}: EngineeringInboxViewProps): ReactElement {
  const [items, setItems] = useState<InboxItemRecord[]>([]);
  const [activeTab, setActiveTab] = useState<'all' | 'unread' | InboxCategory>(
    'all',
  );
  const [notice, setNotice] = useState<string | null>(null);

  const loadInbox = async (): Promise<void> => {
    const res = await fetchInbox();
    setItems(res.items);
  };

  useEffect(() => {
    void loadInbox();
  }, []);

  const filtered = useMemo(() => {
    if (activeTab === 'all') return items;
    if (activeTab === 'unread')
      return items.filter(i => !i.read && !i.resolved);
    return items.filter(i => i.category === activeTab);
  }, [items, activeTab]);

  const handleMarkAllRead = async (): Promise<void> => {
    await markAllInboxRead();
    setItems(prev => prev.map(i => ({...i, read: true})));
  };

  const handleResolveItem = async (id: string): Promise<void> => {
    const res = await updateInboxItem(id, {read: true, resolved: true});
    setItems(prev => prev.map(i => (i.id === id ? res.item : i)));
  };

  const handleEscalateTask = async (id: string): Promise<void> => {
    const res = await escalateInboxToTask(id);
    setItems(prev => prev.map(i => (i.id === id ? res.inboxItem : i)));
    setNotice(
      t(
        language,
        `已转为工程任务：${res.task.title}`,
        `Converted to task: ${res.task.title}`,
      ),
    );
  };

  const handleEscalateMeeting = async (id: string): Promise<void> => {
    const res = await escalateInboxToMeeting(id);
    setItems(prev => prev.map(i => (i.id === id ? res.inboxItem : i)));
    setNotice(
      t(
        language,
        `已拉起会诊会议：${res.meeting.title}`,
        `Opened triage meeting: ${res.meeting.title}`,
      ),
    );
  };

  return (
    <section className="suite-page" data-testid="engineering-inbox-view">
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
            {t(language, '研发收件箱 Inbox', 'Engineering Inbox')}
          </strong>
        </div>

        <button
          type="button"
          className="cds-btn is-sm"
          onClick={() => void handleMarkAllRead()}
        >
          ✓ {t(language, '全部标为已读', 'Mark all as read')}
        </button>
      </header>

      <div className="suite-subbar">
        <div style={{display: 'flex', gap: 4, flexWrap: 'wrap'}}>
          {CATEGORIES.map(cat => {
            const count =
              cat.id === 'all'
                ? items.length
                : cat.id === 'unread'
                  ? items.filter(i => !i.read && !i.resolved).length
                  : items.filter(i => i.category === cat.id).length;
            return (
              <button
                key={cat.id}
                type="button"
                className={`suite-tab-btn ${activeTab === cat.id ? 'is-active' : ''}`}
                onClick={() => setActiveTab(cat.id)}
              >
                <span>{language === 'zh-CN' ? cat.zh : cat.en}</span>
                <span style={{fontSize: 11, color: 'var(--cds-ink-muted)'}}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {notice ? (
        <div
          style={{
            padding: '9px 20px',
            borderBottom: '1px solid var(--cds-hairline)',
            background: 'rgba(22, 163, 74, 0.08)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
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
              {t(language, '前往任务', 'Tasks')}
            </button>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={() => onOpenPage('meetings')}
            >
              {t(language, '前往会议', 'Meetings')}
            </button>
            <button
              type="button"
              className="cds-quiet-action"
              onClick={() => setNotice(null)}
            >
              ×
            </button>
          </div>
        </div>
      ) : null}

      <div
        className="suite-body"
        style={{display: 'flex', flexDirection: 'column', gap: 14}}
      >
        {/* Live Super-Agent Needs-You Approvals */}
        {superagentItems.length > 0 &&
        (activeTab === 'all' || activeTab === 'approvals') ? (
          <div className="suite-card" style={{padding: 14}}>
            <div style={{fontSize: 12, fontWeight: 600, marginBottom: 10}}>
              {t(
                language,
                '并行流程实时待拍板 (Needs You)',
                'Live Workflow Approvals (Needs You)',
              )}{' '}
              ({superagentItems.length})
            </div>
            <div style={{display: 'flex', flexDirection: 'column', gap: 8}}>
              {superagentItems.map(item => (
                <div
                  key={item.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 9,
                    border: '1px solid var(--cds-hairline)',
                    background: 'var(--cds-surface-0)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{minWidth: 0, flex: '1 1 280px'}}>
                    <div style={{fontSize: 12.6, fontWeight: 600}}>
                      {item.title}
                    </div>
                    <div
                      style={{
                        fontSize: 11.8,
                        color: 'var(--cds-ink-secondary)',
                        marginTop: 2,
                      }}
                    >
                      {item.question}
                    </div>
                  </div>
                  <div style={{display: 'flex', gap: 6, flexWrap: 'wrap'}}>
                    {item.options.map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`cds-btn is-sm ${opt.id === item.recommendedOptionId ? 'is-primary' : ''}`}
                        disabled={busy}
                        onClick={() => void onResolveSuperagent(item, opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      onClick={() => onFocusInChat(item.sessionId)}
                    >
                      {t(language, '定位流程', 'Focus')}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {/* Accordee-style Categorized Inbox Stream */}
        <div className="suite-card" style={{overflow: 'hidden'}}>
          {filtered.map((item, idx) => (
            <div
              key={item.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '12px 16px',
                borderTop: idx > 0 ? '1px solid var(--cds-hairline)' : 'none',
                opacity: item.resolved ? 0.56 : 1,
                background: item.read ? 'transparent' : 'var(--cds-surface-0)',
                flexWrap: 'wrap',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  minWidth: 0,
                  flex: '1 1 340px',
                }}
              >
                <AgentBrandIcon
                  kernelId={normalizeVendorBrand(item.vendorBrand)}
                  theme={theme}
                  size={18}
                />
                <div style={{minWidth: 0}}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      flexWrap: 'wrap',
                    }}
                  >
                    <strong style={{fontSize: 13}}>{item.title}</strong>
                    <span
                      className={`suite-pill ${item.severity === 'critical' ? 'is-danger' : item.severity === 'high' ? 'is-warn' : ''}`}
                    >
                      {item.category}
                    </span>
                    <span className="suite-pill">{item.sourceLabel}</span>
                    {!item.read && !item.resolved ? (
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 99,
                          background: '#2563eb',
                        }}
                      />
                    ) : null}
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: 'var(--cds-ink-secondary)',
                      marginTop: 3,
                    }}
                  >
                    {item.body}
                  </div>
                  {item.resolutionNote ? (
                    <div style={{fontSize: 11, color: '#15803d', marginTop: 3}}>
                      ✓ {item.resolutionNote}
                    </div>
                  ) : null}
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexShrink: 0,
                }}
              >
                <button
                  type="button"
                  className="cds-btn is-sm"
                  onClick={() => void handleEscalateTask(item.id)}
                >
                  {t(language, '转任务', 'To Task')}
                </button>
                <button
                  type="button"
                  className="cds-btn is-sm"
                  onClick={() => void handleEscalateMeeting(item.id)}
                >
                  {t(language, '进会议', 'Meet')}
                </button>
                {!item.resolved ? (
                  <button
                    type="button"
                    className="cds-btn is-sm is-primary"
                    onClick={() => void handleResolveItem(item.id)}
                  >
                    {t(language, '处理完成', 'Resolve')}
                  </button>
                ) : (
                  <span className="suite-pill is-ok">
                    {t(language, '已处理', 'Resolved')}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
