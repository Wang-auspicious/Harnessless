import {useState, type ReactElement} from 'react';
import type {DashboardSummaryPayload} from '../../api/v4-types.ts';
import {AgentBrandIcon, resolveBrandForAgent} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import type {PrdSectionKey} from '../../api/v4-types.ts';
import {
  localizeAgentName,
  localizeResolvedModelLabel,
  localizeSectionTitle,
  t,
  type StudioLang,
} from './studioLocale.ts';

export interface AgentDashboardViewProps {
  readonly dashboard: DashboardSummaryPayload | null;
  readonly activeSessionId: string | null;
  readonly theme: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly onRefresh: () => Promise<void>;
  readonly onDrainUnread: (sessionId: string) => Promise<void>;
  readonly onCreateSchedule: (input: {
    readonly targetAgentId: string;
    readonly intervalLabel: string;
    readonly promptText: string;
  }) => Promise<void>;
  readonly onRunScheduleNow: (scheduleId: string) => Promise<void>;
  readonly onDeleteSchedule: (scheduleId: string) => Promise<void>;
  readonly onOpenSettings: (page?: 'models') => void;
  readonly onBackToChat: () => void;
}

export function AgentDashboardView({
  dashboard,
  activeSessionId,
  theme,
  language = 'zh-CN',
  busy,
  onRefresh,
  onDrainUnread,
  onCreateSchedule,
  onRunScheduleNow,
  onDeleteSchedule,
  onOpenSettings,
  onBackToChat,
}: AgentDashboardViewProps): ReactElement {
  const [schAgentId, setSchAgentId] = useState('agent-pm');
  const [schInterval, setSchInterval] = useState('');
  const [schPrompt, setSchPrompt] = useState('');

  const defaultInterval = t(language, '每 2 小时', 'Every 2h');
  const defaultPrompt = t(
    language,
    '巡检当前 Design Doc 未关闭批注与边界冲突并汇总收敛建议',
    'Scan open Design Doc comments & spec gaps and post a convergence check',
  );

  return (
    <section
      className="sd-library-page"
      data-testid="v4-view-dashboard"
      aria-label="Agent orchestration dashboard"
    >
      <div className="sd-library-inner">
        <header className="sd-library-header">
          <div>
            <h1>
              {t(language, '多智能体协同指挥台', 'Multi-Agent Orchestrator')}
            </h1>
            <p className="sd-triage-subtitle">
              {t(
                language,
                '实时观测每位团队角色所绑定的模型/路由、未读消息唤醒队列与定时巡检任务',
                'Live status of specialist model bindings, pending unread mentions, scheduled checks, and Design Doc revisions',
              )}
            </p>
          </div>
          <div className="sd-toolbar-row">
            <button
              type="button"
              className="sd-btn"
              onClick={() => onOpenSettings('models')}
            >
              {t(language, '配置模型与绑定', 'Configure models & roles')}
            </button>
            <button
              type="button"
              className="sd-btn"
              disabled={busy}
              onClick={() => void onRefresh()}
            >
              <CdsIcon name="Reload" size="xs" />
              <span>{t(language, '刷新状态', 'Refresh')}</span>
            </button>
            <button
              type="button"
              className="sd-btn is-primary"
              onClick={onBackToChat}
            >
              {t(language, '返回协同工作区', 'Back to Workspace')}
            </button>
          </div>
        </header>

        {/* Agent Fleet Matrix */}
        <div className="sd-dash-grid">
          {(dashboard?.agents ?? []).map(agent => (
            <div key={agent.id} className="sd-card">
              <div className="sd-card-head">
                <div className="sd-toolbar-row">
                  <AgentBrandIcon
                    kernelId={resolveBrandForAgent({
                      avatarKey: agent.avatarKey,
                      bindingKind: agent.bindingKind,
                      providerId: agent.providerId,
                      harnessId: agent.harnessId,
                    })}
                    theme={theme}
                    size={18}
                    framed
                  />
                  <strong>{localizeAgentName(agent, language)}</strong>
                  <span style={{fontSize: 11.5, color: 'var(--mp-text-muted)'}}>
                    @{agent.handle}
                  </span>
                </div>
                <span
                  className={`sd-pill ${agent.state === 'working' ? 'is-success' : ''}`}
                >
                  {agent.state === 'working'
                    ? t(language, '运行中', 'Working')
                    : agent.state === 'queued'
                      ? t(
                          language,
                          `${agent.unreadCount} 待处理`,
                          `${agent.unreadCount} queued`,
                        )
                      : t(language, '待命', 'Idle')}
                </span>
              </div>
              <div className="sd-card-body">
                <div style={{fontSize: 12, color: 'var(--mp-text-secondary)'}}>
                  {t(language, '绑定模型：', 'Bound model: ')}{' '}
                  <strong>
                    {localizeResolvedModelLabel(
                      agent.resolvedModelLabel,
                      language,
                    )}
                  </strong>
                </div>
                <div
                  className="sd-toolbar-row"
                  style={{marginTop: 8, justifyContent: 'space-between'}}
                >
                  <span className="sd-pill">
                    {t(
                      language,
                      `文档修订 ${agent.editCount} 次`,
                      `Doc edits: ${agent.editCount}`,
                    )}
                  </span>
                  <span className="sd-pill">
                    {t(
                      language,
                      `未读提及 ${agent.unreadCount}`,
                      `Unread: ${agent.unreadCount}`,
                    )}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Unread Mention Queue + Scheduled Check-ins */}
        <div className="sd-dash-grid">
          <div className="sd-card">
            <div className="sd-card-head">
              <span>
                {t(
                  language,
                  `未读唤醒队列 (${dashboard?.queuedItems.filter(q => q.status !== 'done').length ?? 0})`,
                  `Unread Mention Queue (${dashboard?.queuedItems.filter(q => q.status !== 'done').length ?? 0})`,
                )}
              </span>
              {activeSessionId ? (
                <button
                  type="button"
                  className="sd-btn is-primary"
                  style={{height: 24, fontSize: 11.5}}
                  disabled={busy}
                  onClick={() => void onDrainUnread(activeSessionId)}
                >
                  {t(language, '立即唤醒全部处理', 'Drain queue now')}
                </button>
              ) : null}
            </div>
            <div className="sd-card-body">
              {!dashboard || dashboard.queuedItems.length === 0 ? (
                <div className="mp-inspector-empty">
                  {t(
                    language,
                    '暂无待处理消息。在讨论区或文档批注中使用 @pm / @architect 即可投递任务。',
                    'No queued mentions. Tag @pm or @architect in comments or messages to schedule agent follow-ups.',
                  )}
                </div>
              ) : (
                dashboard.queuedItems.slice(0, 6).map(item => (
                  <div key={item.id} className="sd-wbs-row">
                    <div className="sd-wbs-top">
                      <strong style={{fontSize: 12.5}}>
                        {localizeAgentName(
                          {displayName: item.fromAuthor},
                          language,
                        )}{' '}
                        →{' '}
                        {localizeAgentName(
                          {displayName: item.targetAgentName},
                          language,
                        )}
                      </strong>
                      <span
                        className={`sd-pill ${item.status === 'done' ? 'is-success' : ''}`}
                      >
                        {item.status === 'done'
                          ? t(language, '已完成', 'Done')
                          : t(language, '队列中', 'Queued')}
                      </span>
                    </div>
                    <p className="sd-wbs-desc" style={{paddingLeft: 0}}>
                      {item.summary}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="sd-card">
            <div className="sd-card-head">
              <span>
                {t(
                  language,
                  `定时唤醒巡检 (${dashboard?.schedules.length ?? 0})`,
                  `Scheduled Check-ins (${dashboard?.schedules.length ?? 0})`,
                )}
              </span>
            </div>
            <div
              className="sd-card-body"
              style={{display: 'flex', flexDirection: 'column', gap: 8}}
            >
              {activeSessionId ? (
                <div className="sd-toolbar-row">
                  <label className="settings-select sd-compact-select">
                    <select
                      aria-label={t(language, '调度智能体', 'Target agent')}
                      value={schAgentId}
                      onChange={e => setSchAgentId(e.target.value)}
                    >
                      {(dashboard?.agents ?? []).map(ag => (
                        <option key={ag.id} value={ag.id}>
                          @{ag.handle} ({localizeAgentName(ag, language)})
                        </option>
                      ))}
                    </select>
                  </label>
                  <input
                    type="text"
                    className="sd-input"
                    style={{width: 96}}
                    value={schInterval}
                    onChange={e => setSchInterval(e.target.value)}
                    placeholder={defaultInterval}
                  />
                  <input
                    type="text"
                    className="sd-input"
                    style={{flex: 1, minWidth: 140}}
                    value={schPrompt}
                    onChange={e => setSchPrompt(e.target.value)}
                    placeholder={defaultPrompt}
                  />
                  <button
                    type="button"
                    className="sd-btn is-primary"
                    disabled={busy}
                    onClick={() =>
                      void onCreateSchedule({
                        targetAgentId: schAgentId,
                        intervalLabel: schInterval.trim() || defaultInterval,
                        promptText: schPrompt.trim() || defaultPrompt,
                      })
                    }
                  >
                    {t(language, '添加定时', 'Add check-in')}
                  </button>
                </div>
              ) : null}

              {(dashboard?.schedules ?? []).map(sch => (
                <div key={sch.id} className="sd-wbs-row">
                  <div className="sd-wbs-top">
                    <strong style={{fontSize: 12.5}}>
                      {localizeAgentName(
                        {displayName: sch.targetAgentName},
                        language,
                      )}{' '}
                      · {sch.intervalLabel}
                    </strong>
                    <div className="sd-toolbar-row">
                      <span className="sd-pill">
                        {t(
                          language,
                          `已触发 ${sch.runCount} 次`,
                          `Runs: ${sch.runCount}`,
                        )}
                      </span>
                      <button
                        type="button"
                        className="sd-btn"
                        style={{height: 22, fontSize: 11}}
                        disabled={busy}
                        onClick={() => void onRunScheduleNow(sch.id)}
                      >
                        {t(language, '立即触发', 'Run now')}
                      </button>
                      <button
                        type="button"
                        className="sd-btn"
                        style={{height: 22, fontSize: 11}}
                        disabled={busy}
                        onClick={() => void onDeleteSchedule(sch.id)}
                      >
                        {t(language, '删除', 'Delete')}
                      </button>
                    </div>
                  </div>
                  <p className="sd-wbs-desc" style={{paddingLeft: 0}}>
                    {sch.promptText}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Recent Design Doc Co-editing Trail */}
        <div className="sd-card">
          <div className="sd-card-head">
            <span>
              {t(
                language,
                '最近协同文档变更记录（可追溯每次人机修订）',
                'Recent Design Doc Revisions (Author & Diff Audit)',
              )}
            </span>
          </div>
          <div className="sd-card-body">
            {!dashboard || dashboard.recentEdits.length === 0 ? (
              <div className="mp-inspector-empty">
                {t(
                  language,
                  '暂无最近 Design Doc 改动记录。',
                  'No Design Doc revisions recorded yet.',
                )}
              </div>
            ) : (
              dashboard.recentEdits.map(edit => (
                <div key={edit.id} className="sd-wbs-row">
                  <div className="sd-wbs-top">
                    <div className="sd-toolbar-row">
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          background: edit.authorColor,
                        }}
                      />
                      <strong style={{fontSize: 12.5}}>
                        {localizeAgentName(
                          {id: edit.authorId, displayName: edit.authorName},
                          language,
                        )}
                      </strong>
                      <span className="sd-pill">
                        {edit.blockId.startsWith('blk-')
                          ? localizeSectionTitle(
                              edit.blockId.slice(4) as PrdSectionKey,
                              edit.blockTitle,
                              language,
                            )
                          : edit.blockTitle}
                      </span>
                    </div>
                    <span className="sd-pill">{edit.diffSummary}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
