import {useState, type ReactElement} from 'react';
import type {
  AttentionStage,
  SuperAgentAttentionItem,
} from '../../../../src/shared/twin-checkpoint-types.ts';
import {localizeSessionTitle, t, type StudioLang} from './studioLocale.ts';

export interface AttentionInboxViewProps {
  readonly items: readonly SuperAgentAttentionItem[];
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly onResolve: (
    item: SuperAgentAttentionItem,
    decision: 'approve' | 'reject',
  ) => Promise<void>;
  readonly onFocusInChat: (sessionId: string) => void;
  readonly onBackToChat: () => void;
}

export function AttentionInboxView({
  items,
  language,
  busy,
  onResolve,
  onFocusInChat,
  onBackToChat,
}: AttentionInboxViewProps): ReactElement {
  const [filter, setFilter] = useState<'all' | AttentionStage>('all');

  const filtered =
    filter === 'all' ? items : items.filter(i => i.stage === filter);

  const tabs: readonly {
    readonly id: 'all' | AttentionStage;
    readonly label: string;
  }[] = [
    {
      id: 'all',
      label: t(language, `全部 (${items.length})`, `All (${items.length})`),
    },
    {
      id: 'person_answer',
      label: t(
        language,
        `待决策 (${items.filter(i => i.stage === 'person_answer').length})`,
        `Decisions (${items.filter(i => i.stage === 'person_answer').length})`,
      ),
    },
    {
      id: 'person_review',
      label: t(
        language,
        `待审校 (${items.filter(i => i.stage === 'person_review').length})`,
        `Reviews (${items.filter(i => i.stage === 'person_review').length})`,
      ),
    },
    {
      id: 'person_blocked',
      label: t(
        language,
        `受阻回退 (${items.filter(i => i.stage === 'person_blocked').length})`,
        `Blocked (${items.filter(i => i.stage === 'person_blocked').length})`,
      ),
    },
  ];

  return (
    <section
      className="cds-page"
      data-testid="v4-view-attention"
      aria-label="Attention Inbox"
    >
      <div className="cds-page-inner">
        <header className="cds-page-header">
          <div>
            <h1>{t(language, '待我拍板收件箱', 'Attention Inbox')}</h1>
            <p>
              {t(
                language,
                '跨全部并行流程聚合需要你确认的单一结构化问题，也可以直接在主对话中自然语言解决。',
                'Aggregates every structured decision across all parallel workflows. You can also resolve them directly in Master Chat.',
              )}
            </p>
          </div>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={onBackToChat}
          >
            {t(language, '返回主对话', 'Master Chat')}
          </button>
        </header>

        <div style={{display: 'flex', gap: 6, flexWrap: 'wrap'}}>
          {tabs.map(tab => (
            <button
              key={tab.id}
              type="button"
              className={`cds-header-pill ${filter === tab.id ? 'is-active' : ''}`}
              onClick={() => setFilter(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {filtered.length === 0 ? (
          <div className="cds-section-card">
            <div style={{fontSize: 13.5, color: 'var(--cds-ink-muted)'}}>
              {t(
                language,
                '当前没有等待你介入的事项。所有后台单 Worker 检查点都在静默稳定运行。',
                'Inbox zero. All single-worker checkpoints are progressing quietly.',
              )}
            </div>
          </div>
        ) : (
          <div style={{display: 'flex', flexDirection: 'column', gap: 12}}>
            {filtered.map(item => (
              <div
                key={item.id}
                className="cds-decision-card"
                style={{marginTop: 0}}
                data-testid={`attention-item-${item.id}`}
              >
                <div className="cds-decision-head">
                  <span className="cds-decision-title">
                    <span className="cds-attention-dot" aria-hidden="true" />
                    <span>{item.title}</span>
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 450,
                        color: 'var(--cds-ink-muted)',
                      }}
                    >
                      · {localizeSessionTitle(item.workflowTitle, language)}
                    </span>
                  </span>
                  <div style={{display: 'flex', gap: 6, alignItems: 'center'}}>
                    <span className="cds-side-btn-badge">
                      {item.impact === 'one_way_door'
                        ? t(language, '不可逆决策', 'One-way door')
                        : t(language, '可逆', 'Reversible')}
                    </span>
                    <span className="cds-decision-badge">
                      {item.sourceLabel}
                    </span>
                  </div>
                </div>
                <div className="cds-decision-body">{item.question}</div>
                <div className="cds-decision-foot">
                  <button
                    type="button"
                    className="cds-btn is-sm"
                    onClick={() => onFocusInChat(item.sessionId)}
                  >
                    {t(language, '跳回主对话', 'Open in Master Chat')}
                  </button>
                  <button
                    type="button"
                    className="cds-btn is-sm is-danger"
                    disabled={busy}
                    onClick={() => void onResolve(item, 'reject')}
                  >
                    {t(language, '暂缓 / 拒绝', 'Decline')}
                  </button>
                  <button
                    type="button"
                    className="cds-btn is-sm is-primary"
                    disabled={busy}
                    onClick={() => void onResolve(item, 'approve')}
                  >
                    {t(language, '同意并继续', 'Approve & Continue')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
