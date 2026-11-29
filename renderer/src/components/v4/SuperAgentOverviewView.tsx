import type {ReactElement} from 'react';
import type {
  SuperAgentAttentionItem,
  SuperAgentOverviewPayload,
} from '../../../../src/shared/twin-checkpoint-types.ts';
import {localizeSessionTitle, t, type StudioLang} from './studioLocale.ts';

export interface SuperAgentOverviewViewProps {
  readonly overview: SuperAgentOverviewPayload | null;
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly onRefresh: () => Promise<void>;
  readonly onSeedParallel: () => Promise<void>;
  readonly onFocusWorkflow: (sessionId: string) => void;
  readonly onOpenTwinForWorkflow: (sessionId: string) => void;
  readonly onResolveAttention: (
    item: SuperAgentAttentionItem,
    decision: 'approve' | 'reject',
  ) => Promise<void>;
  readonly onOpenPage: (page: 'attention' | 'memory' | 'apps') => void;
  readonly onBackToChat: () => void;
}

/**
 * Super-Agent Executive Overview (DeepSeek Super-Agent 005-panel + Accordee /home).
 * Answers three questions in exact priority order:
 *   1. Does anything need me now?
 *   2. Are my 3-4 parallel software workflows healthy?
 *   3. What decisions & checkpoints were sealed recently?
 */
export function SuperAgentOverviewView({
  overview,
  language,
  busy,
  onRefresh,
  onSeedParallel,
  onFocusWorkflow,
  onOpenTwinForWorkflow,
  onResolveAttention,
  onOpenPage,
  onBackToChat,
}: SuperAgentOverviewViewProps): ReactElement {
  const needsYou = overview?.needsYou ?? [];
  const workflows = overview?.workflows ?? [];
  const stats = overview?.stats24h;

  return (
    <section
      className="cds-page"
      data-testid="v4-view-dashboard"
      aria-label="Super-Agent Overview"
    >
      <div className="cds-page-inner">
        <header className="cds-page-header">
          <div>
            <h1>{t(language, '超级软件工厂总览', 'Super-Agent Overview')}</h1>
            <p>
              {t(
                language,
                '最少注意力原则：健康流程静默推进，仅置顶需要你拍板的不可逆决策与并行检查点健康度。',
                'Minimal-attention principle: healthy workflows stay quiet; only decisions needing you surface here.',
              )}
            </p>
          </div>
          <div style={{display: 'flex', gap: 8, flexWrap: 'wrap'}}>
            {workflows.filter(workflow => workflow.source === 'demo').length <
            3 ? (
              <button
                type="button"
                className="cds-btn is-sm is-primary"
                data-testid="overview-seed-parallel-btn"
                disabled={busy}
                onClick={() => void onSeedParallel()}
              >
                {t(
                  language,
                  '演练 3 条并行研发流程',
                  'Seed 3 parallel workflows',
                )}
              </button>
            ) : null}
            <button
              type="button"
              className="cds-btn is-sm"
              disabled={busy}
              onClick={() => void onRefresh()}
            >
              {t(language, '刷新', 'Refresh')}
            </button>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={onBackToChat}
            >
              {t(language, '返回主对话', 'Master Chat')}
            </button>
          </div>
        </header>

        {/* Compact KPI Strip */}
        <div className="cds-kpi-grid">
          <div className="cds-kpi-card">
            <span className="cds-kpi-label">
              {t(language, '需要你拍板', 'Needs your decision')}
            </span>
            <span
              className={`cds-kpi-val ${(stats?.totalNeedsYou ?? 0) > 0 ? 'is-accent' : ''}`}
            >
              {stats?.totalNeedsYou ?? 0}
            </span>
          </div>
          <div className="cds-kpi-card">
            <span className="cds-kpi-label">
              {t(language, '并行大流程', 'Parallel workflows')}
            </span>
            <span className="cds-kpi-val">{stats?.activeWorkflows ?? 0}</span>
          </div>
          <div className="cds-kpi-card">
            <span className="cds-kpi-label">
              {t(language, '后台子线程', 'Active sub-threads')}
            </span>
            <span className="cds-kpi-val">{stats?.activeSubThreads ?? 0}</span>
          </div>
          <div className="cds-kpi-card">
            <span className="cds-kpi-label">
              {t(language, '已封板检查点', 'Checkpoints sealed')}
            </span>
            <span className="cds-kpi-val">{stats?.checkpointsPassed ?? 0}</span>
          </div>
        </div>

        {/* Question 1: Does anything need me now? */}
        <div className="cds-section-card" data-testid="overview-needs-you-card">
          <div className="cds-section-head">
            <h2>
              {t(
                language,
                `1. 现在需要你拍板的事项 (${needsYou.length})`,
                `1. Needs your attention now (${needsYou.length})`,
              )}
            </h2>
            {needsYou.length > 0 ? (
              <button
                type="button"
                className="cds-btn is-sm"
                onClick={() => onOpenPage('attention')}
              >
                {t(language, '进入完整收件箱', 'Open Attention Inbox')}
              </button>
            ) : null}
          </div>

          {needsYou.length === 0 ? (
            <div style={{fontSize: 13, color: 'var(--cds-ink-muted)'}}>
              {t(
                language,
                '全部并行流程运行健康，暂无阻塞或待审批事项。',
                'All clear — every active workflow is progressing quietly without blockers.',
              )}
            </div>
          ) : (
            <div style={{display: 'flex', flexDirection: 'column', gap: 10}}>
              {needsYou.slice(0, 4).map(item => (
                <div
                  key={item.id}
                  className="cds-decision-card"
                  style={{marginTop: 0}}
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
                    <span className="cds-decision-badge">
                      {item.sourceLabel}
                    </span>
                  </div>
                  <div className="cds-decision-body">{item.question}</div>
                  <div className="cds-decision-foot">
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      onClick={() => onFocusWorkflow(item.sessionId)}
                    >
                      {t(language, '在主对话处理', 'Handle in Master Chat')}
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm is-danger"
                      disabled={busy}
                      onClick={() => void onResolveAttention(item, 'reject')}
                    >
                      {t(language, '暂缓', 'Decline')}
                    </button>
                    <button
                      type="button"
                      className="cds-btn is-sm is-primary"
                      disabled={busy}
                      onClick={() => void onResolveAttention(item, 'approve')}
                    >
                      {t(language, '同意放行', 'Approve')}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Question 2: Parallel Workflows Health Matrix */}
        <div className="cds-section-card">
          <div className="cds-section-head">
            <h2>
              {t(
                language,
                `2. 并行软件研发流程矩阵 (${workflows.length})`,
                `2. Parallel Software Workflows (${workflows.length})`,
              )}
            </h2>
            <div style={{display: 'flex', gap: 6}}>
              <button
                type="button"
                className="cds-btn is-sm"
                onClick={() => onOpenPage('memory')}
              >
                {t(language, '记忆与规则', 'Memory & Rules')}
              </button>
              <button
                type="button"
                className="cds-btn is-sm"
                onClick={() => onOpenPage('apps')}
              >
                {t(language, '终端与连接', 'Terminals & Apps')}
              </button>
            </div>
          </div>

          {workflows.length === 0 ? (
            <div style={{fontSize: 13, color: 'var(--cds-ink-muted)'}}>
              {t(
                language,
                '尚未创建研发流程。回到主对话输入一句话即可启动。',
                'No workflows yet. Describe a goal in Master Chat to begin.',
              )}
            </div>
          ) : (
            <div className="cds-wf-grid">
              {workflows.map(wf => {
                const pct = Math.round(
                  (wf.passedCheckpoints / Math.max(1, wf.totalCheckpoints)) *
                    100,
                );
                return (
                  <div key={wf.sessionId} className="cds-wf-card">
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: 8,
                      }}
                    >
                      <div>
                        <strong style={{fontSize: 13.5}}>
                          {localizeSessionTitle(wf.title, language)}
                        </strong>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: 'var(--cds-ink-muted)',
                            marginTop: 2,
                          }}
                        >
                          {wf.source === 'demo'
                            ? t(
                                language,
                                `演示 · ${wf.executorLabel}`,
                                `Demo · ${wf.executorLabel}`,
                              )
                            : wf.workspaceLabel}
                        </div>
                      </div>
                      {wf.needsYouCount > 0 ? (
                        <span className="cds-decision-badge">
                          {wf.needsYouCount} {t(language, '待拍板', 'need you')}
                        </span>
                      ) : (
                        <span
                          style={{
                            fontSize: 11,
                            color: 'var(--cds-ok)',
                            fontWeight: 540,
                          }}
                        >
                          {t(language, '暂无待确认事项', 'No open decisions')}
                        </span>
                      )}
                    </div>

                    <div className="cds-progress-track">
                      <div
                        className="cds-progress-fill"
                        style={{width: `${pct}%`}}
                      />
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11.5,
                        fontFamily: 'var(--mp-font-mono)',
                        color: 'var(--cds-ink-muted)',
                      }}
                    >
                      <span>
                        {wf.totalCheckpoints > 0
                          ? `${wf.passedCheckpoints}/${wf.totalCheckpoints} ${t(language, '检查点', 'checkpoints')}`
                          : t(language, '待拆解', 'No plan')}
                      </span>
                      {wf.source === 'demo' ? (
                        <span>
                          {t(language, '稳定度', 'Stability')}{' '}
                          {wf.contextStabilityScore}%
                        </span>
                      ) : null}
                    </div>

                    {wf.threads.length > 0 ? (
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 5,
                        }}
                      >
                        {wf.threads.map(th => (
                          <span
                            key={th.threadId}
                            className="cds-assistant-lens-pill"
                          >
                            <span
                              className={`sl-morandi-dot is-${th.colorToken}`}
                              aria-hidden="true"
                            />
                            <span>{th.title}</span>
                          </span>
                        ))}
                      </div>
                    ) : null}

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'flex-end',
                        gap: 6,
                        marginTop: 'auto',
                      }}
                    >
                      <button
                        type="button"
                        className="cds-btn is-sm"
                        onClick={() => onOpenTwinForWorkflow(wf.sessionId)}
                      >
                        {t(language, '双生图', 'Twin Graph')}
                      </button>
                      <button
                        type="button"
                        className="cds-btn is-sm is-primary"
                        onClick={() => onFocusWorkflow(wf.sessionId)}
                      >
                        {t(language, '进入主对话', 'Open in Chat')}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
