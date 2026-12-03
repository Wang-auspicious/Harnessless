import {useEffect, useRef, useState, type ReactElement} from 'react';
import type {
  AutomationRunRecord,
  AutomationWorkflowRecord,
  VendorBrandId,
  WorkflowTriggerType,
} from '../../../../src/shared/workspace-suite-types.ts';
import {clampVisualName} from '../../../../src/shared/naming-budget.ts';
import {
  createWorkflow,
  deleteWorkflow,
  fetchWorkflows,
  triggerWorkflow,
  updateWorkflow,
} from '../../api/workspace-suite-client.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {
  REAL_ENGINEERING_LOOPS,
  type EngineeringLoopShowcase,
} from './specLoopsShowcaseModel.ts';
import {t, type StudioLang} from './studioLocale.ts';
import './engineering-loops.css';

export interface EngineeringWorkflowsViewProps {
  readonly resetKey?: number;
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onBackToChat: () => void;
}

export function EngineeringWorkflowsView({
  resetKey = 0,
  language,
  theme,
  onBackToChat,
}: EngineeringWorkflowsViewProps): ReactElement {
  // null = Loops Main Page (Automation Loops + Closed-Loop Archive Index)
  const [selectedLoopId, setSelectedLoopId] = useState<string | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [selectedHopId, setSelectedHopId] = useState<string>('');
  const [selectedSlotFile, setSelectedSlotFile] = useState<string>('spec.md');
  const switcherRef = useRef<HTMLDivElement | null>(null);

  const [workflows, setWorkflows] = useState<AutomationWorkflowRecord[]>([]);
  const [runs, setRuns] = useState<AutomationRunRecord[]>([]);
  const [triggeringId, setTriggeringId] = useState<string | null>(null);
  const [creatingRule, setCreatingRule] = useState(false);
  const [newRuleName, setNewRuleName] = useState('');
  const [newTriggerType, setNewTriggerType] =
    useState<WorkflowTriggerType>('pr_changed');
  const [newTriggerExpr, setNewTriggerExpr] = useState('docs/changes/**/*.md');
  const [newVendor, setNewVendor] = useState<VendorBrandId>('pi');

  // Whenever user clicks top-right Loop button or sidebar Loops, land on Loops Main Page!
  useEffect(() => {
    setSelectedLoopId(null);
    setSwitcherOpen(false);
  }, [resetKey]);

  useEffect(() => {
    void fetchWorkflows()
      .then(res => {
        setWorkflows(res.workflows);
        setRuns(res.runs);
      })
      .catch(() => {});
  }, []);

  const activeLoop: EngineeringLoopShowcase | null = selectedLoopId
    ? (REAL_ENGINEERING_LOOPS.find(l => l.id === selectedLoopId) ?? null)
    : null;

  useEffect(() => {
    if (!activeLoop) return;
    setSelectedHopId(
      activeLoop.runtimeChain[1]?.id ?? activeLoop.runtimeChain[0]?.id ?? '',
    );
    setSelectedSlotFile(
      activeLoop.guidingSpine.find(s => s.fileName === 'spec.md')?.fileName ??
        activeLoop.guidingSpine[0]?.fileName ??
        '',
    );
  }, [activeLoop]);

  useEffect(() => {
    if (!switcherOpen) return;
    const onDown = (ev: MouseEvent): void => {
      if (
        switcherRef.current &&
        !switcherRef.current.contains(ev.target as Node)
      ) {
        setSwitcherOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [switcherOpen]);

  const handleToggleRule = async (wf: AutomationWorkflowRecord): Promise<void> => {
    const res = await updateWorkflow(wf.id, {enabled: !wf.enabled});
    setWorkflows(prev => prev.map(x => (x.id === wf.id ? res.workflow : x)));
  };

  const handleTriggerRule = async (wfId: string): Promise<void> => {
    setTriggeringId(wfId);
    try {
      const res = await triggerWorkflow(wfId, 'manual-ui');
      setWorkflows(prev => prev.map(x => (x.id === wfId ? res.workflow : x)));
      setRuns(prev => [res.run, ...prev]);
    } finally {
      setTriggeringId(null);
    }
  };

  const handleCreateRule = async (): Promise<void> => {
    const clean = clampVisualName(newRuleName.trim());
    if (!clean) return;
    const res = await createWorkflow({
      name: clean,
      description: `触发源 ${newTriggerExpr.trim() || 'git.push'} · 原生 ${newVendor} CLI 执行`,
      triggerType: newTriggerType,
      triggerExpr: newTriggerExpr.trim() || 'git.push',
      scheduleLabel:
        newTriggerType === 'schedule' ? '每日 09:00' : '事件实时触发',
      steps: [
        {
          kind: 'cross_review',
          label: `${newVendor} CLI 自动门禁复核`,
          vendorBrand: newVendor,
        },
      ],
      enabled: true,
    });
    setWorkflows(prev => [res.workflow, ...prev]);
    setNewRuleName('');
    setCreatingRule(false);
  };

  const handleDeleteRule = async (wfId: string): Promise<void> => {
    await deleteWorkflow(wfId);
    setWorkflows(prev => prev.filter(x => x.id !== wfId));
  };

  const activeHop = activeLoop
    ? (activeLoop.runtimeChain.find(h => h.id === selectedHopId) ??
      activeLoop.runtimeChain[0]!)
    : null;
  const activeDocSlot = activeLoop
    ? (activeLoop.guidingSpine.find(s => s.fileName === selectedSlotFile) ??
      activeLoop.guidingSpine[0]!)
    : null;

  return (
    <section
      className="eloop-page"
      data-testid="engineering-workflows-view"
      data-theme={theme}
    >
      <header className="eloop-topbar">
        <div className="eloop-breadcrumb" ref={switcherRef}>
          <button
            type="button"
            className="eloop-crumb-root"
            data-testid="loops-home-crumb"
            onClick={() => {
              if (activeLoop) {
                setSelectedLoopId(null);
              } else {
                onBackToChat();
              }
            }}
            title={
              activeLoop
                ? t(language, '返回 Loops 主页面', 'Back to Loops Home')
                : t(language, '返回对话', 'Back to Chat')
            }
          >
            Loops
          </button>

          {activeLoop ? (
            <>
              <span className="eloop-crumb-sep">/</span>
              <button
                type="button"
                className="eloop-switcher-btn"
                data-testid="loop-switcher-trigger"
                aria-expanded={switcherOpen}
                onClick={() => setSwitcherOpen(prev => !prev)}
              >
                <span>{clampVisualName(activeLoop.title)}</span>
                <CdsIcon name="CaretDown" size="xs" />
              </button>

              {switcherOpen ? (
                <div
                  className="eloop-menu"
                  role="listbox"
                  data-testid="loop-switcher-menu"
                >
                  {REAL_ENGINEERING_LOOPS.map(loop => (
                    <button
                      key={loop.id}
                      type="button"
                      role="option"
                      aria-selected={loop.id === activeLoop.id}
                      className={`eloop-menu-item ${loop.id === activeLoop.id ? 'is-selected' : ''}`}
                      onClick={() => {
                        setSelectedLoopId(loop.id);
                        setSwitcherOpen(false);
                      }}
                    >
                      <div className="eloop-menu-row1">
                        <span className="eloop-menu-tier">{loop.tier}</span>
                        <span>{clampVisualName(loop.title)}</span>
                      </div>
                      <div className="eloop-menu-spot">
                        {loop.projectLabel} · {loop.spotlightModule}
                      </div>
                    </button>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="eloop-topbar-right">
          {activeLoop ? (
            <button
              type="button"
              className="eloop-crumb-root"
              data-testid="loops-back-index-btn"
              onClick={() => setSelectedLoopId(null)}
            >
              ← {t(language, '返回 Loops 主列表', 'All Loops')}
            </button>
          ) : (
            <button
              type="button"
              className="eloop-crumb-root"
              data-testid="loops-new-rule-btn"
              onClick={() => setCreatingRule(v => !v)}
            >
              {creatingRule
                ? t(language, '取消新建', 'Cancel')
                : t(language, '+ 新建自动化规则', '+ New Rule')}
            </button>
          )}
        </div>
      </header>

      <div className="eloop-scroll">
        {!activeLoop ? (
          <article className="eloop-doc" data-testid="loops-main-home">
            <h1 className="eloop-h1">
              {t(language, '自动化巡检与持续闭环', 'Automation Loops')}
            </h1>
            <p className="eloop-subtitle">
              {t(
                language,
                '管理代码提交、规格变更门禁与定时回归等后台自动化流程；下方归档已完成的复杂工程闭环实录。',
                'Manage event-driven and scheduled CLI automation loops, plus completed engineering loop archives.',
              )}
            </p>

            {creatingRule ? (
              <div
                className="eloop-flat-block"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 10,
                  alignItems: 'center',
                  paddingBottom: 14,
                  marginBottom: 14,
                }}
              >
                <input
                  value={newRuleName}
                  maxLength={30}
                  onChange={e => setNewRuleName(e.target.value)}
                  placeholder="规则名（上限15字，如：规格断链门禁）"
                  style={{
                    flex: '1 1 220px',
                    padding: '5px 8px',
                    fontSize: 12.5,
                    border: '1px solid rgba(128,128,128,0.25)',
                    background: 'transparent',
                    color: 'inherit',
                  }}
                />
                <select
                  value={newTriggerType}
                  onChange={e =>
                    setNewTriggerType(e.target.value as WorkflowTriggerType)
                  }
                  style={{padding: '5px 8px', fontSize: 12.5}}
                >
                  <option value="pr_changed">文件/分支变更触发</option>
                  <option value="schedule">定时巡检触发</option>
                </select>
                <input
                  value={newTriggerExpr}
                  onChange={e => setNewTriggerExpr(e.target.value)}
                  placeholder="docs/changes/**/*.md"
                  style={{
                    width: 180,
                    padding: '5px 8px',
                    fontSize: 12,
                    border: '1px solid rgba(128,128,128,0.25)',
                    background: 'transparent',
                    color: 'inherit',
                  }}
                />
                <select
                  value={newVendor}
                  onChange={e => setNewVendor(e.target.value as VendorBrandId)}
                  style={{padding: '5px 8px', fontSize: 12.5}}
                >
                  <option value="pi">pi · dsf4.1</option>
                  <option value="codex">codex CLI</option>
                  <option value="agy">agy CLI</option>
                </select>
                <button
                  type="button"
                  className="eloop-view-tab is-active"
                  onClick={() => void handleCreateRule()}
                >
                  保存启用
                </button>
              </div>
            ) : null}

            <h2 className="eloop-section-heading">
              {t(
                language,
                `活跃自动化规则 (${workflows.length})`,
                `Active Automation Rules (${workflows.length})`,
              )}
            </h2>

            {workflows.length > 0 ? (
              <table className="eloop-probe-table">
                <thead>
                  <tr>
                    <th>{t(language, '规则名称', 'Rule')}</th>
                    <th>{t(language, '触发条件', 'Trigger')}</th>
                    <th>{t(language, '状态与最近结果', 'Status')}</th>
                    <th>{t(language, '操作', 'Action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {workflows.map(wf => {
                    const latest = runs.find(r => r.workflowId === wf.id);
                    return (
                      <tr key={wf.id}>
                        <td>
                          <strong>{clampVisualName(wf.name)}</strong>
                          <div className="eloop-stage-meta">{wf.description}</div>
                        </td>
                        <td className="eloop-mono-path">{wf.triggerExpr}</td>
                        <td>
                          <span className={wf.enabled ? 'eloop-pass' : 'eloop-stage-meta'}>
                            {wf.enabled ? '已启用' : '已暂停'}
                          </span>
                          {latest ? (
                            <div className="eloop-stage-meta">
                              {latest.status} · {latest.summary}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="eloop-crumb-root"
                            disabled={triggeringId === wf.id}
                            onClick={() => void handleTriggerRule(wf.id)}
                          >
                            {triggeringId === wf.id ? '运行中…' : '立即触发'}
                          </button>
                          {' · '}
                          <button
                            type="button"
                            className="eloop-crumb-root"
                            onClick={() => void handleToggleRule(wf)}
                          >
                            {wf.enabled ? '暂停' : '启用'}
                          </button>
                          {' · '}
                          <button
                            type="button"
                            className="eloop-crumb-root"
                            onClick={() => void handleDeleteRule(wf.id)}
                          >
                            删除
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <div className="eloop-flat-block eloop-stage-meta">
                暂无后台触发规则，点击右上角「+ 新建自动化规则」可绑定文件变更或定时 CLI 巡检。
              </div>
            )}

            <h2 className="eloop-section-heading" style={{marginTop: 36}}>
              {t(
                language,
                `工程闭环实录档案 (${REAL_ENGINEERING_LOOPS.length})`,
                `Engineering Closed-Loop Archives (${REAL_ENGINEERING_LOOPS.length})`,
              )}
            </h2>
            <table className="eloop-probe-table" data-testid="loops-archive-table">
              <thead>
                <tr>
                  <th>{t(language, '闭环名称 (<=15字)', 'Loop')}</th>
                  <th>{t(language, '所属项目', 'Project')}</th>
                  <th>{t(language, '分级', 'Tier')}</th>
                  <th>{t(language, '验证模块焦点', 'Module Spotlight')}</th>
                  <th>{t(language, '查看', 'Inspect')}</th>
                </tr>
              </thead>
              <tbody>
                {REAL_ENGINEERING_LOOPS.map(loop => (
                  <tr
                    key={loop.id}
                    style={{cursor: 'pointer'}}
                    onClick={() => setSelectedLoopId(loop.id)}
                  >
                    <td>
                      <strong>{clampVisualName(loop.title)}</strong>
                    </td>
                    <td className="eloop-mono-path">{loop.projectLabel}</td>
                    <td className="eloop-menu-tier">{loop.tier}</td>
                    <td>{loop.spotlightModule}</td>
                    <td>
                      <button
                        type="button"
                        className="eloop-crumb-root"
                        data-testid={`open-loop-${loop.id}`}
                        onClick={e => {
                          e.stopPropagation();
                          setSelectedLoopId(loop.id);
                        }}
                      >
                        详情 →
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </article>
        ) : (
          <article className="eloop-doc">
            <div className="eloop-kicker-row">
              <span className="eloop-tier-flag">
                <span className="eloop-tier-dot" />
                {activeLoop.tierBadge}
              </span>
              <span>{activeLoop.projectLabel}</span>
              <span>·</span>
              <span>{activeLoop.updatedAtLabel}</span>
            </div>

            <h1 className="eloop-h1">{clampVisualName(activeLoop.title)}</h1>
            <p className="eloop-subtitle">{activeLoop.subtitle}</p>

            <h2 className="eloop-section-heading">
              {t(language, '工程分级与架构控制面', 'Governance & Blast-Radius Properties')}
            </h2>
            <div className="eloop-props">
              <div className="eloop-prop-key">
                {t(language, '模块焦点', 'Module Focus')}
              </div>
              <div className="eloop-prop-val">{activeLoop.spotlightModule}</div>

              <div className="eloop-prop-key">
                {t(language, '编排选型依据', 'Routing Rationale')}
              </div>
              <div className="eloop-prop-val">
                {activeLoop.whyMultiAgentOrSingle}
              </div>

              <div className="eloop-prop-key">
                {t(language, '实时派发与回执链', 'Dispatch & Return')}
              </div>
              <div className="eloop-prop-val">
                <div className="eloop-chain-bar" role="tablist">
                  {activeLoop.runtimeChain.map((hop, idx) => (
                    <span
                      key={hop.id}
                      style={{display: 'inline-flex', alignItems: 'center', gap: 6}}
                    >
                      <button
                        type="button"
                        className={`eloop-hop-btn ${activeHop?.id === hop.id ? 'is-active' : ''}`}
                        onClick={() => setSelectedHopId(hop.id)}
                      >
                        <AgentBrandIcon
                          kernelId={normalizeVendorBrand(hop.vendor)}
                          theme={theme}
                          size={14}
                        />
                        <span>{hop.actor}</span>
                      </button>
                      {idx < activeLoop.runtimeChain.length - 1 ? (
                        <span className="eloop-hop-arrow">→</span>
                      ) : null}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {activeHop ? (
              <div className="eloop-hop-detail" data-testid="loop-hop-detail">
                <div className="eloop-prop-key">
                  {t(language, '当前节点职责', 'Role')}
                </div>
                <div className="eloop-prop-val">
                  <strong>{activeHop.actor}</strong> · {activeHop.roleLabel}（{activeHop.tokenMode}）
                </div>
                <div className="eloop-prop-key">
                  {t(language, '输入契约', 'Input')}
                </div>
                <div className="eloop-prop-val">{activeHop.inputContract}</div>
                <div className="eloop-prop-key">
                  {t(language, '产出契约', 'Output')}
                </div>
                <div className="eloop-prop-val">{activeHop.outputContract}</div>
                <div className="eloop-prop-key">
                  {t(language, '闭环回传规则', 'Return Rule')}
                </div>
                <div className="eloop-prop-val">{activeHop.returnRule}</div>
              </div>
            ) : null}

            <h2 className="eloop-section-heading">
              {t(
                language,
                '全局指导文件脊柱 (点击切换契约正文与行级变更色条)',
                'Guiding Artifact Spine & VS Code Gutter Diff',
              )}
            </h2>
            <div className="eloop-spine-tabs" role="tablist">
              {activeLoop.guidingSpine.map(slot => (
                <button
                  key={slot.fileName}
                  type="button"
                  role="tab"
                  aria-selected={slot.fileName === activeDocSlot?.fileName}
                  className={`eloop-slot-btn ${slot.fileName === activeDocSlot?.fileName ? 'is-active' : ''}`}
                  onClick={() => setSelectedSlotFile(slot.fileName)}
                >
                  <span className="eloop-slot-idx">{slot.slotIndex}</span>
                  <span>{slot.fileName}</span>
                  <span
                    className={`eloop-slot-ver ${slot.status === 'locked_readonly' ? 'is-locked' : ''}`}
                  >
                    {slot.version} · {slot.statusLabel}
                  </span>
                </button>
              ))}
            </div>

            {activeDocSlot ? (
              <div data-testid="loop-guiding-doc-reader">
                <div className="eloop-doc-meta">
                  <span className="eloop-mono-path">{activeDocSlot.diskPath}</span>
                  <span>
                    {t(language, '单写者权限：', 'Single-Writer: ')}
                    {activeDocSlot.writeOwner}
                    {activeDocSlot.dependsOn.length > 0
                      ? ` · depends_on: [${activeDocSlot.dependsOn.join(', ')}]`
                      : ''}
                  </span>
                </div>
                <div className="eloop-vscode-pane">
                  {activeDocSlot.lines.map(ln => (
                    <div
                      key={`${activeDocSlot.fileName}-${ln.lineNo}`}
                      className="eloop-code-row"
                      data-gutter={ln.gutter}
                    >
                      <span className="eloop-lineno">{ln.lineNo}</span>
                      <span className="eloop-code-text">{ln.text}</span>
                      {ln.provenanceTag ? (
                        <span className="eloop-prov-tag">[{ln.provenanceTag}]</span>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <h2 className="eloop-section-heading">
              {t(language, '全链路实证闭环轨迹', 'End-to-End Engineering Execution Trace')}
            </h2>

            <div className="eloop-timeline">
              <div className="eloop-stage">
                <span className="eloop-stage-dot is-blue" />
                <div className="eloop-stage-head">
                  <span className="eloop-stage-title">
                    1. 并发仓库只读探底 (Parallel Grounding Snapshots)
                  </span>
                  <span className="eloop-stage-meta">
                    {activeLoop.groundingProbes.length} 路只读探针 · 零原始代码噪音灌入主窗口
                  </span>
                </div>
                <div className="eloop-item-list">
                  {activeLoop.groundingProbes.map(p => (
                    <div key={p.probeId} className="eloop-flat-block">
                      <div className="eloop-row-between">
                        <span className="eloop-mono-path">
                          [{p.repoName}] {p.targetPath}
                        </span>
                        <span className="eloop-stage-meta">
                          {p.durationMs}ms · 节省 {p.tokenSavedPct}% 上下文体积
                        </span>
                      </div>
                      <ul className="eloop-bullet-facts">
                        {p.extractedFacts.map((fact, idx) => (
                          <li key={idx}>{fact}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>

              <div className="eloop-stage">
                <span className="eloop-stage-dot" />
                <div className="eloop-stage-head">
                  <span className="eloop-stage-title">
                    2. 零历史异构对质与不可逆拍板 (Adversarial Contention & ADR)
                  </span>
                  <span className="eloop-stage-meta">
                    {activeLoop.contentions.length > 0
                      ? `${activeLoop.contentions.length} 项实锤代码反例收敛 · 0 轮客套寒暄`
                      : '单仓确定性边界 · 自动跳过多智能体对质直通执行'}
                  </span>
                </div>
                {activeLoop.contentions.length > 0 ? (
                  <div className="eloop-item-list">
                    {activeLoop.contentions.map(c => (
                      <div key={c.id} className="eloop-flat-block">
                        <div className="eloop-row-between">
                          <span className="eloop-actor-pair">
                            <AgentBrandIcon
                              kernelId={normalizeVendorBrand(c.proposerVendor)}
                              theme={theme}
                              size={14}
                            />
                            <span>{c.proposerLabel}</span>
                            <span className="eloop-hop-arrow">vs</span>
                            <AgentBrandIcon
                              kernelId={normalizeVendorBrand(c.criticVendor)}
                              theme={theme}
                              size={14}
                            />
                            <span>{c.criticLabel}</span>
                          </span>
                          <span className="eloop-mono-path">{c.clauseId}</span>
                        </div>
                        <div className="eloop-stage-meta" style={{marginBottom: 4}}>
                          源码依据：{c.codeEvidencePath}
                        </div>
                        <div>
                          <strong>异构反例：</strong>
                          {c.criticCounterexample}
                        </div>
                        <div style={{marginTop: 4}}>
                          <strong>
                            {c.resolutionKind === 'human_adr'
                              ? `人类拍板定案 (${c.adrRef ?? 'ADR'})：`
                              : 'PM Bot 自动收敛：'}
                          </strong>
                          {c.finalResolution}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="eloop-flat-block">
                    前置爆炸半径分类器判定无需跨模块方案博弈，直接进入窄写域修改与确定性像素门禁。
                  </div>
                )}
              </div>

              <div className="eloop-stage">
                <span
                  className={`eloop-stage-dot ${activeLoop.specDrift ? 'is-amber' : 'is-blue'}`}
                />
                <div className="eloop-stage-head">
                  <span className="eloop-stage-title">
                    3. 受控规格演化与局部子图失效 (Spec Drift & Partial Invalidation)
                  </span>
                  <span className="eloop-stage-meta">
                    {activeLoop.specDrift
                      ? `${activeLoop.specDrift.fromVersion} → ${activeLoop.specDrift.toVersion} · 局部回退重跑`
                      : '基线契约一次跑通 · 无中途漂移'}
                  </span>
                </div>
                {activeLoop.specDrift ? (
                  <div className="eloop-flat-block" data-testid="loop-spec-drift-block">
                    <div className="eloop-stage-meta" style={{marginBottom: 4}}>
                      触发源：{activeLoop.specDrift.triggerSource}
                    </div>
                    <div>
                      <strong>受影响条款：</strong>
                      {activeLoop.specDrift.affectedClause}
                    </div>
                    <div className="eloop-diff-pair">
                      <div className="eloop-diff-del">
                        - [{activeLoop.specDrift.fromVersion}] {activeLoop.specDrift.beforeClause}
                      </div>
                      <div className="eloop-diff-add">
                        + [{activeLoop.specDrift.toVersion}] {activeLoop.specDrift.afterClause}
                      </div>
                    </div>
                    <div>
                      <strong>保留不动的并行成果：</strong>
                      {activeLoop.specDrift.preservedTasks.join('；')}
                    </div>
                    <div style={{marginTop: 3}}>
                      <strong>定向回退重跑子图：</strong>
                      {activeLoop.specDrift.reroutedTasks.join('；')}
                    </div>
                  </div>
                ) : (
                  <div className="eloop-flat-block">
                    执行期底层实现与已冻结规格完全一致，全部子任务沿初始血缘图直推验收台。
                  </div>
                )}
              </div>

              <div className="eloop-stage">
                <span className="eloop-stage-dot is-green" />
                <div className="eloop-stage-head">
                  <span className="eloop-stage-title">
                    4. 写隔离密封沙箱与协议回环真实验收 (Hermetic Testbed & Evidence)
                  </span>
                  <span className="eloop-stage-meta">
                    {activeLoop.probes.filter(p => p.passed).length}/
                    {activeLoop.probes.length} 黑盒探针通过 · 已签发只读 evidence.md
                  </span>
                </div>
                <div className="eloop-flat-block">
                  <ul className="eloop-bullet-facts">
                    {activeLoop.testbedTopology.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                  <table className="eloop-probe-table">
                    <thead>
                      <tr>
                        <th>探针 / 条款</th>
                        <th>真实环境触发动作</th>
                        <th>夹具 / 回环接收器</th>
                        <th>客观外部观测断言</th>
                        <th>状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeLoop.probes.map(pr => (
                        <tr key={pr.probeId}>
                          <td className="eloop-mono-path">
                            {pr.probeId} · {pr.reqId}
                          </td>
                          <td>{pr.action}</td>
                          <td className="eloop-mono-path">{pr.sinkOrFixture}</td>
                          <td>{pr.observedAssertion}</td>
                          <td className="eloop-pass">PASS · {pr.durationMs}ms</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <footer className="eloop-receipt-footer">
              <strong>Chief Bot 越级闭环回执：</strong>
              <span>{activeLoop.chiefFinalReceipt}</span>
            </footer>
          </article>
        )}
      </div>
    </section>
  );
}
