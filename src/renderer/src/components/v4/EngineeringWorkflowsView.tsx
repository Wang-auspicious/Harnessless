import {useEffect, useState, type ReactElement} from 'react';
import {clampVisualName} from '../../../../shared/naming-budget.ts';
import type {
  AutomationRunRecord,
  AutomationWorkflowRecord,
  VendorBrandId,
  WorkflowStep,
  WorkflowTriggerType,
} from '../../../../shared/workspace-suite-types.ts';
import {
  createWorkflow,
  deleteWorkflow,
  fetchWorkflows,
  triggerWorkflow,
  updateWorkflow,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface EngineeringWorkflowsViewProps {
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onBackToChat: () => void;
  readonly onOpenSessionId?: (sessionId: string) => void;
  readonly resetKey?: number;
}

export function EngineeringWorkflowsView({
  language,
  theme,
  onBackToChat,
  resetKey = 0,
}: EngineeringWorkflowsViewProps): ReactElement {
  const [workflows, setWorkflows] = useState<AutomationWorkflowRecord[]>([]);
  const [runs, setRuns] = useState<AutomationRunRecord[]>([]);
  const [filter, setFilter] = useState<'all' | 'on' | 'paused'>('all');
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newTriggerType, setNewTriggerType] =
    useState<WorkflowTriggerType>('pr_changed');
  const [newTriggerExpr, setNewTriggerExpr] = useState(
    'github.pull_request.synchronize',
  );
  const [newStepKind, setNewStepKind] =
    useState<WorkflowStep['kind']>('cross_review');
  const [newVendor, setNewVendor] = useState<VendorBrandId>('deepseek');
  const [triggeringId, setTriggeringId] = useState<string | null>(null);

  const loadAll = async (): Promise<void> => {
    const res = await fetchWorkflows();
    setWorkflows(res.workflows);
    setRuns(res.runs);
  };

  useEffect(() => {
    setShowCreate(false);
    setFilter('all');
    void loadAll();
  }, [resetKey]);

  const filtered = workflows.filter(w =>
    filter === 'all' ? true : filter === 'on' ? w.enabled : !w.enabled,
  );

  const handleToggle = async (wf: AutomationWorkflowRecord): Promise<void> => {
    const res = await updateWorkflow(wf.id, {enabled: !wf.enabled});
    setWorkflows(prev => prev.map(x => (x.id === wf.id ? res.workflow : x)));
  };

  const handleTrigger = async (wfId: string): Promise<void> => {
    setTriggeringId(wfId);
    try {
      const res = await triggerWorkflow(wfId, 'manual-ui');
      setWorkflows(prev => prev.map(x => (x.id === wfId ? res.workflow : x)));
      setRuns(prev => [res.run, ...prev]);
    } finally {
      setTriggeringId(null);
    }
  };

  const handleCreate = async (): Promise<void> => {
    const clean = clampVisualName(newName.trim());
    if (!clean) return;
    const res = await createWorkflow({
      name: clean,
      description: `Automated SE rule triggered on ${newTriggerExpr}`,
      triggerType: newTriggerType,
      triggerExpr: newTriggerExpr.trim() || 'github.pull_request.synchronize',
      scheduleLabel:
        newTriggerType === 'schedule' ? 'Daily 09:00' : 'When it happens',
      steps: [
        {
          kind: newStepKind,
          label: `${newStepKind.replace('_', ' ')} (${newVendor})`,
          vendorBrand: newVendor,
        },
        {
          kind: 'notify_inbox',
          label: 'Post Result to Inbox',
          vendorBrand: 'pi',
        },
      ],
      enabled: true,
    });
    setWorkflows(prev => [res.workflow, ...prev]);
    setNewName('');
    setShowCreate(false);
  };

  const handleDelete = async (wfId: string): Promise<void> => {
    await deleteWorkflow(wfId);
    setWorkflows(prev => prev.filter(x => x.id !== wfId));
  };

  return (
    <section className="suite-page" data-testid="engineering-workflows-view">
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
            {t(language, '工程自动化工作流 Loops', 'Automation Loops')}
          </strong>
        </div>

        <div className="suite-quick-actions">
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            data-testid="workflows-new-btn"
            onClick={() => setShowCreate(v => !v)}
          >
            + {t(language, '新建规则', 'New Workflow')}
          </button>
        </div>
      </header>

      <div className="suite-subbar">
        <div style={{display: 'flex', gap: 4}}>
          <button
            type="button"
            className={`suite-tab-btn ${filter === 'all' ? 'is-active' : ''}`}
            onClick={() => setFilter('all')}
          >
            {t(language, '全部', 'All')} {workflows.length}
          </button>
          <button
            type="button"
            className={`suite-tab-btn ${filter === 'on' ? 'is-active' : ''}`}
            onClick={() => setFilter('on')}
          >
            {t(language, '已启用', 'On')}{' '}
            {workflows.filter(w => w.enabled).length}
          </button>
          <button
            type="button"
            className={`suite-tab-btn ${filter === 'paused' ? 'is-active' : ''}`}
            onClick={() => setFilter('paused')}
          >
            {t(language, '已暂停', 'Paused')}{' '}
            {workflows.filter(w => !w.enabled).length}
          </button>
        </div>
        <span style={{fontSize: 11.5, color: 'var(--cds-ink-muted)'}}>
          {runs.length}{' '}
          {t(language, '条执行历史记录', 'recorded execution runs')}
        </span>
      </div>

      {showCreate ? (
        <div
          style={{
            padding: '12px 20px',
            borderBottom: '1px solid var(--cds-hairline)',
            background: 'var(--cds-surface-0)',
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <input
            type="text"
            className="suite-input"
            placeholder={t(
              language,
              '规则名称（最多15字宽，如：测试失败拉起会诊）…',
              'Workflow rule name…',
            )}
            value={newName}
            onChange={e => setNewName(e.target.value)}
            style={{flex: '1 1 220px'}}
          />
          <select
            className="suite-select"
            value={newTriggerType}
            onChange={e =>
              setNewTriggerType(e.target.value as WorkflowTriggerType)
            }
          >
            <option value="pr_changed">PR Changed</option>
            <option value="test_failed">Test Failed</option>
            <option value="checkpoint_passed">Checkpoint Passed</option>
            <option value="spec_drift">Spec Drift</option>
            <option value="schedule">Schedule</option>
          </select>
          <input
            type="text"
            className="suite-input"
            value={newTriggerExpr}
            onChange={e => setNewTriggerExpr(e.target.value)}
            style={{width: 210}}
          />
          <select
            className="suite-select"
            value={newStepKind}
            onChange={e =>
              setNewStepKind(e.target.value as WorkflowStep['kind'])
            }
          >
            <option value="cross_review">Cross-Model Review</option>
            <option value="create_meeting">Create Triage Meeting</option>
            <option value="create_task">Create Engineering Task</option>
            <option value="archive_memory">Archive to Memory</option>
          </select>
          <select
            className="suite-select"
            value={newVendor}
            onChange={e => setNewVendor(e.target.value as VendorBrandId)}
          >
            <option value="deepseek">Pi · DeepSeek</option>
            <option value="anthropic">Claude</option>
            <option value="codex">OpenAI Codex</option>
            <option value="gemini">Gemini</option>
          </select>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            disabled={!newName.trim()}
            onClick={() => void handleCreate()}
          >
            {t(language, '保存规则', 'Save Rule')}
          </button>
        </div>
      ) : null}

      <div
        className="suite-body"
        style={{display: 'flex', flexDirection: 'column', gap: 18}}
      >
        <div className="suite-card" style={{overflowX: 'auto', flexShrink: 0}}>
          <table className="suite-table" data-testid="loops-suite-table">
            <thead>
              <tr>
                <th>{t(language, '自动化工作流', 'Workflow')}</th>
                <th>{t(language, '开关', 'Status')}</th>
                <th>{t(language, '触发事件', 'Trigger')}</th>
                <th>{t(language, '调度', 'Schedule')}</th>
                <th>{t(language, '执行步骤', 'Steps')}</th>
                <th>{t(language, '最近运行', 'Last Run')}</th>
                <th>{t(language, '操作', 'Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(wf => (
                <tr key={wf.id}>
                  <td>
                    <div style={{fontWeight: 600}}>
                      {clampVisualName(wf.name)}
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--cds-ink-muted)',
                        marginTop: 2,
                      }}
                    >
                      {wf.description}
                    </div>
                  </td>
                  <td>
                    <div
                      style={{display: 'flex', alignItems: 'center', gap: 7}}
                    >
                      <button
                        type="button"
                        role="switch"
                        aria-checked={wf.enabled}
                        className={`suite-switch ${wf.enabled ? 'is-on' : ''}`}
                        onClick={() => void handleToggle(wf)}
                      >
                        <span className="suite-switch-knob" />
                      </button>
                      <span
                        style={{
                          fontSize: 11.5,
                          color: 'var(--cds-ink-secondary)',
                        }}
                      >
                        {wf.enabled ? 'On' : 'Paused'}
                      </span>
                    </div>
                  </td>
                  <td>
                    <code
                      className="suite-pill"
                      title={wf.triggerExpr}
                      style={{
                        fontFamily: 'var(--mp-font-mono)',
                        fontSize: 10.8,
                        maxWidth: 168,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        display: 'inline-block',
                        verticalAlign: 'middle',
                      }}
                    >
                      {wf.triggerExpr}
                    </code>
                  </td>
                  <td style={{color: 'var(--cds-ink-secondary)', fontSize: 12}}>
                    {wf.scheduleLabel}
                  </td>
                  <td>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                        flexWrap: 'wrap',
                      }}
                    >
                      {wf.steps.map((s, idx) => (
                        <span key={idx} className="suite-pill" style={{gap: 4}}>
                          {s.vendorBrand ? (
                            <AgentBrandIcon
                              kernelId={normalizeVendorBrand(s.vendorBrand)}
                              theme={theme}
                              size={12}
                            />
                          ) : null}
                          <span>{s.label}</span>
                        </span>
                      ))}
                    </div>
                  </td>
                  <td
                    style={{
                      fontSize: 11.5,
                      color: 'var(--cds-ink-muted)',
                      fontFamily: 'var(--mp-font-mono)',
                    }}
                  >
                    {wf.runCount > 0
                      ? `${wf.runCount} runs · ${wf.lastStatus}`
                      : 'Never'}
                  </td>
                  <td>
                    <div
                      style={{
                        display: 'flex',
                        gap: 6,
                        whiteSpace: 'nowrap',
                        alignItems: 'center',
                      }}
                    >
                      <button
                        type="button"
                        className="cds-btn is-sm is-primary"
                        data-testid={`workflow-run-${wf.id}`}
                        disabled={triggeringId === wf.id}
                        onClick={() => void handleTrigger(wf.id)}
                      >
                        {triggeringId === wf.id
                          ? t(language, '运行中…', 'Running…')
                          : t(language, '立即触发', 'Run Now')}
                      </button>
                      <button
                        type="button"
                        className="cds-btn is-sm"
                        onClick={() => void handleDelete(wf.id)}
                      >
                        ×
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="suite-card" style={{padding: 16, flexShrink: 0}}>
          <div style={{fontSize: 13, fontWeight: 600, marginBottom: 10}}>
            {t(
              language,
              '真实执行日志与产出实体',
              'Execution Run History & Created Artifacts',
            )}
          </div>
          {runs.length === 0 ? (
            <div style={{fontSize: 12, color: 'var(--cds-ink-muted)'}}>
              {t(
                language,
                '点击任意规则右侧的「立即触发」，将在后端真实创建会议 / 任务 / 收件箱告警或记忆归档并记录在此。',
                'Click "Run Now" on any rule to execute real backend actions and log created artifacts here.',
              )}
            </div>
          ) : (
            <div style={{display: 'flex', flexDirection: 'column', gap: 8}}>
              {runs.slice(0, 8).map(r => (
                <div
                  key={r.id}
                  style={{
                    padding: '9px 12px',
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
                  <div>
                    <div style={{fontSize: 12.5, fontWeight: 600}}>
                      {clampVisualName(r.workflowName)}{' '}
                      <span className="suite-pill is-ok">{r.status}</span>
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--cds-ink-secondary)',
                        marginTop: 2,
                      }}
                    >
                      {r.summary}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        gap: 5,
                        flexWrap: 'wrap',
                        marginTop: 5,
                      }}
                    >
                      {r.createdEntities.map(ent => (
                        <span
                          key={ent.id}
                          className="suite-pill"
                          style={{fontSize: 10.5}}
                        >
                          {ent.type}: {ent.label}
                        </span>
                      ))}
                    </div>
                  </div>
                  <span
                    style={{
                      fontSize: 11,
                      color: 'var(--cds-ink-muted)',
                      fontFamily: 'var(--mp-font-mono)',
                    }}
                  >
                    {r.durationMs}ms
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
