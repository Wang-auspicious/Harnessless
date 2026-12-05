import {useState, type ReactElement} from 'react';
import type {SuperAgentAttentionItem} from '../../../../shared/twin-checkpoint-types.ts';
import type {InboxItemRecord} from '../../../../shared/workspace-suite-types.ts';
import type {
  MasterSession,
  UnifiedThreadProjection,
} from '../../api/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {
  cleanInboxTitle,
  formatInboxBodyForMarkdown,
  humanizeInboxSource,
  stripMarkdownToSummary,
} from './triageInboxModel.ts';
import './bot-inline-triage.css';

export interface BotSettledTriageReceipt {
  readonly id: string;
  readonly title: string;
  readonly actionLabel: string;
}

export interface BotInlineTriageCardProps {
  readonly superagentItems: readonly SuperAgentAttentionItem[];
  readonly inboxItems: readonly InboxItemRecord[];
  readonly settledReceipts?: readonly BotSettledTriageReceipt[];
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly sessions?: readonly MasterSession[];
  readonly language: StudioLang;
  readonly busy?: boolean;
  readonly onResolveSuperagent?: (
    item: SuperAgentAttentionItem,
    optionId: string,
  ) => Promise<void>;
  readonly onOpenFormalDecision?: (item: SuperAgentAttentionItem) => void;
  readonly onResolveInboxItem?: (
    item: InboxItemRecord,
    note?: string,
  ) => Promise<void>;
  readonly onHandleInboxWithBot?: (item: InboxItemRecord) => Promise<void>;
  readonly onOpenLiveThread?: (thread: UnifiedThreadProjection) => void;
  readonly onOpenInbox?: () => void;
}

function toneForInbox(item: InboxItemRecord): 'danger' | 'warn' | 'info' {
  if (item.severity === 'critical' || item.category === 'ci_tests')
    return 'danger';
  if (item.severity === 'high' || item.category === 'escalations')
    return 'warn';
  return 'info';
}

function iconForInbox(item: InboxItemRecord): string {
  if (item.category === 'ci_tests') return 'Terminal';
  if (item.category === 'escalations') return 'Warning';
  if (item.category === 'approvals') return 'CheckCircle';
  return 'GitPullRequest';
}

export function BotInlineTriageCard({
  superagentItems,
  inboxItems,
  settledReceipts = [],
  liveThreads = [],
  sessions = [],
  language,
  busy = false,
  onResolveSuperagent,
  onOpenFormalDecision,
  onResolveInboxItem,
  onHandleInboxWithBot,
  onOpenLiveThread,
  onOpenInbox,
}: BotInlineTriageCardProps): ReactElement | null {
  const [expandedIds, setExpandedIds] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [pendingId, setPendingId] = useState<string | null>(null);

  const totalOpen = superagentItems.length + inboxItems.length;
  if (totalOpen === 0 && settledReceipts.length === 0) return null;

  const sourceCtx = {liveThreads, sessions, language};

  const toggleExpand = (id: string) => {
    setExpandedIds(prev => ({...prev, [id]: !prev[id]}));
  };

  const runItemAction = async (id: string, fn: () => Promise<void>) => {
    setPendingId(id);
    try {
      await fn();
    } finally {
      setPendingId(cur => (cur === id ? null : cur));
    }
  };

  return (
    <div className="bot-triage-wrap" data-testid="bot-inline-triage">
      {totalOpen > 0 && (
        <section
          className="bot-triage-tray"
          aria-label={t(language, '实时待确认事项', 'Live review & decisions')}
        >
          <header className="bot-triage-tray-head">
            <span className="bot-triage-tray-title">
              <CdsIcon name="Warning" size="xs" />
              <span>
                {t(language, '需要你在对话中确认', 'Needs your call in chat')}
              </span>
              <span className="bot-triage-count">{totalOpen}</span>
            </span>
            <span className="bot-triage-sync-hint">
              {t(
                language,
                '此处处理后自动归档到 Inbox',
                'Handled here → archived in Inbox',
              )}
              {onOpenInbox && (
                <>
                  {' · '}
                  <button
                    type="button"
                    className="bot-triage-expand-btn"
                    style={{margin: 0, display: 'inline'}}
                    onClick={onOpenInbox}
                  >
                    {t(language, '打开 Inbox', 'Open Inbox')}
                  </button>
                </>
              )}
            </span>
          </header>

          <ul className="bot-triage-list">
            {superagentItems.map(item => {
              const isBusy = busy || pendingId === item.id;
              const tone =
                item.impact === 'one_way_door' ||
                item.stage === 'person_blocked'
                  ? 'warn'
                  : 'info';
              return (
                <li
                  key={item.id}
                  className="bot-triage-item"
                  data-testid={`bot-triage-attention-${item.id}`}
                >
                  <div className="bot-triage-row">
                    <div className="bot-triage-main">
                      <div className="bot-triage-head-line">
                        <span className="bot-triage-icon" data-tone={tone}>
                          <CdsIcon
                            name={item.decision ? 'CheckCircle' : 'Warning'}
                            size="xs"
                          />
                        </span>
                        <h4 className="bot-triage-title">{item.title}</h4>
                        {item.workflowTitle && (
                          <span className="bot-triage-source">
                            {item.workflowTitle}
                          </span>
                        )}
                      </div>
                      <p className="bot-triage-summary">{item.question}</p>
                    </div>
                    <div className="bot-triage-actions">
                      {item.decision && onOpenFormalDecision ? (
                        <button
                          type="button"
                          className="cds-btn is-sm is-primary"
                          disabled={isBusy}
                          onClick={() => onOpenFormalDecision(item)}
                        >
                          {t(language, '拍板决策', 'Decide')}
                        </button>
                      ) : (
                        item.options.slice(0, 2).map(option => (
                          <button
                            key={option.id}
                            type="button"
                            disabled={isBusy || !onResolveSuperagent}
                            className={
                              'cds-btn is-sm' +
                              (option.id === item.recommendedOptionId
                                ? ' is-primary'
                                : '')
                            }
                            onClick={() => {
                              if (!onResolveSuperagent) return;
                              void runItemAction(item.id, () =>
                                onResolveSuperagent(item, option.id),
                              );
                            }}
                          >
                            {option.label}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </li>
              );
            })}

            {inboxItems.map(item => {
              const isBusy = busy || pendingId === item.id;
              const cleanTitle = cleanInboxTitle(item.title);
              const summary = stripMarkdownToSummary(item.body, 130);
              const source = humanizeInboxSource(item, sourceCtx);
              const hasMore = item.body.trim().length > summary.length + 18;
              const expanded = Boolean(expandedIds[item.id]);
              const linkedThread = liveThreads.find(
                th =>
                  th.threadId === item.sourceLabel ||
                  th.threadId === item.entityId,
              );
              return (
                <li
                  key={item.id}
                  className="bot-triage-item"
                  data-testid={`bot-triage-inbox-${item.id}`}
                >
                  <div className="bot-triage-row">
                    <div className="bot-triage-main">
                      <div className="bot-triage-head-line">
                        <span
                          className="bot-triage-icon"
                          data-tone={toneForInbox(item)}
                        >
                          <CdsIcon name={iconForInbox(item)} size="xs" />
                        </span>
                        <h4 className="bot-triage-title">{cleanTitle}</h4>
                        <span className="bot-triage-source">{source}</span>
                      </div>
                      <p className="bot-triage-summary">{summary}</p>
                      {(hasMore || linkedThread) && (
                        <div
                          style={{display: 'flex', gap: 10, paddingLeft: 21}}
                        >
                          {hasMore && (
                            <button
                              type="button"
                              className="bot-triage-expand-btn"
                              style={{margin: '2px 0 0 0'}}
                              onClick={() => toggleExpand(item.id)}
                            >
                              {expanded
                                ? t(language, '收起详情', 'Hide details')
                                : t(language, '展开详情', 'Read details')}
                            </button>
                          )}
                          {linkedThread && onOpenLiveThread && (
                            <button
                              type="button"
                              className="bot-triage-expand-btn"
                              style={{margin: '2px 0 0 0'}}
                              onClick={() => onOpenLiveThread(linkedThread)}
                            >
                              {t(language, '查看线程', 'Inspect thread')}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="bot-triage-actions">
                      {onHandleInboxWithBot && (
                        <button
                          type="button"
                          className="cds-btn is-sm bot-triage-btn-act"
                          disabled={isBusy}
                          onClick={() =>
                            void runItemAction(item.id, () =>
                              onHandleInboxWithBot(item),
                            )
                          }
                        >
                          {t(language, '让 Bot 处理', 'Handle in chat')}
                        </button>
                      )}
                      {onResolveInboxItem && (
                        <button
                          type="button"
                          className="cds-btn is-sm bot-triage-btn-quiet"
                          disabled={isBusy}
                          onClick={() =>
                            void runItemAction(item.id, () =>
                              onResolveInboxItem(
                                item,
                                t(
                                  language,
                                  '已在 Bot 主对话处理',
                                  'Handled in Bot chat',
                                ),
                              ),
                            )
                          }
                        >
                          <CdsIcon name="Check" size="xs" />{' '}
                          {t(language, '已处理', 'Done')}
                        </button>
                      )}
                    </div>
                  </div>
                  {expanded && (
                    <div className="bot-triage-detail">
                      <MpMarkdown
                        text={formatInboxBodyForMarkdown(item.body)}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {settledReceipts.map(receipt => (
        <div
          key={receipt.id}
          className="bot-triage-settled"
          data-testid={`bot-triage-settled-${receipt.id}`}
        >
          <span className="bot-triage-settled-check">
            <CdsIcon name="Check" size="xs" />
          </span>
          <span className="bot-triage-settled-title">{receipt.title}</span>
          <span>· {receipt.actionLabel}</span>
          <span className="bot-triage-settled-tag">
            {t(language, '已同步归档到 Inbox', 'Archived in Inbox')}
          </span>
        </div>
      ))}
    </div>
  );
}
