import {Suspense} from 'react';
import {lazyWithRetry} from '../../lib/lazy-with-retry.ts';
import '@xyflow/react/dist/style.css';
import {TwinGraphCanvas} from './TwinGraphCanvas.tsx';
import type {Orientation} from './twinGraphLayout.ts';
import type {TaskDecompositionPlan} from '../../api/v4-types.ts';
import {useMemo, useState, type ReactElement} from 'react';
import type {
  TwinCheckpointNode,
  TwinWorkflowGraph,
} from '../../../../src/shared/twin-checkpoint-types.ts';
import {
  AgentBrandIcon,
  normalizeVendorBrand,
  vendorDisplayName,
} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface TwinGraphViewProps {
  readonly graph: TwinWorkflowGraph | null;
  readonly plan?: TaskDecompositionPlan | null;
  readonly language: StudioLang;
  readonly theme?: 'light' | 'dark';
  readonly busy: boolean;
  readonly onAdvance: () => Promise<void>;
  readonly onRollback: (targetNodeId: string, reason: string) => Promise<void>;
  readonly onTogglePhase: (phaseId: string) => Promise<void>;
  readonly onBackToChat: () => void;
}

type InspectorTab = 'overview' | 'scope' | 'history';

function statusBadgeLabel(
  status: TwinCheckpointNode['status'],
  language: StudioLang,
): string {
  switch (status) {
    case 'passed':
      return t(language, '已封板', 'Passed');
    case 'active':
      return t(language, '执行中', 'Active');
    case 'awaiting_human':
      return t(language, '待拍板', 'Needs you');
    case 'failed':
      return t(language, '失败', 'Failed');
    case 'ghost':
      return t(language, 'Ghost 旧版', 'Ghost');
    case 'rolled_back':
      return t(language, '已回退', 'Rewound');
    default:
      return t(language, '待执行', 'Pending');
  }
}

function statusPillClass(status: TwinCheckpointNode['status']): string {
  switch (status) {
    case 'passed':
      return 'suite-pill is-ok';
    case 'active':
      return 'suite-pill is-info';
    case 'awaiting_human':
      return 'suite-pill is-warn';
    case 'failed':
      return 'suite-pill is-danger';
    default:
      return 'suite-pill';
  }
}

const FrameworkCanvas = lazyWithRetry(() => import('./FrameworkCanvas.tsx'), {
  reloadKey: 'TwinGraphFrameworkCanvas',
});

export function TwinGraphView({
  graph,
  plan = null,
  language,
  theme = 'light',
  busy,
  onAdvance,
  onRollback,
  onTogglePhase,
  onBackToChat,
}: TwinGraphViewProps): ReactElement {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [rollbackReason, setRollbackReason] = useState('');
  const [sketch, setSketch] = useState(false);
  const [orientation, setOrientation] = useState<Orientation>('vertical');
  const [showGhosts, setShowGhosts] = useState(true);
  const [reading, setReading] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('overview');

  const effectiveSelectedId =
    graph?.nodes.find(node => node.id === selectedNodeId)?.id ??
    graph?.activeNodeId ??
    graph?.nodes.find(n => n.kind === 'checkpoint')?.id ??
    graph?.nodes[0]?.id ??
    null;

  const selectedNode = useMemo(
    () => graph?.nodes.find(n => n.id === effectiveSelectedId) ?? null,
    [graph, effectiveSelectedId],
  );

  const executorBrand = useMemo(
    () =>
      normalizeVendorBrand(
        graph?.executor.modelLabel || graph?.executor.kernelId || 'pi',
      ),
    [graph],
  );

  const selectedTask =
    plan?.sessionId === graph?.sessionId
      ? plan?.tasks.find(task => task.id === selectedNode?.taskId)
      : undefined;
  const selectedBrand = normalizeVendorBrand(
    selectedTask?.assignedKernel ?? executorBrand,
  );
  const ghostNodes = useMemo(
    () => (graph?.nodes ?? []).filter(n => n.status === 'ghost'),
    [graph],
  );

  if (!graph || graph.nodes.length === 0) {
    return (
      <section className="twg-page" data-testid="twin-graph-view">
        <div className="twg-topbar">
          <div style={{display: 'flex', alignItems: 'center', gap: 10}}>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={onBackToChat}
            >
              <CdsIcon name="ArrowLeft" size="xs" />
              <span>{t(language, '返回对话', 'Back to Chat')}</span>
            </button>
            <strong style={{fontSize: 14}}>
              {t(language, 'Twin 双生检查点图', 'Twin Checkpoint Graph')}
            </strong>
          </div>
        </div>
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--cds-ink-muted)',
            fontSize: 13,
          }}
        >
          {graph
            ? t(
                language,
                '暂无计划检查点。完成任务拆解后，计划和进度将在这里显示。',
                'No checkpoints yet. Your task plan and progress will appear here once the tasks are planned.',
              )
            : t(
                language,
                '正在加载当前流程的双生检查点图…',
                'Loading Twin Checkpoint Graph…',
              )}
        </div>
      </section>
    );
  }

  const progressPct =
    graph.totalCheckpoints > 0
      ? Math.round((graph.passedCheckpoints / graph.totalCheckpoints) * 100)
      : 0;

  const demo = graph.source === 'demo';
  const canAdvance =
    Boolean(graph.activeNodeId) &&
    (demo || graph.executor.status !== 'working');
  const canRollbackSelected =
    selectedNode &&
    selectedNode.status !== 'ghost' &&
    selectedNode.kind !== 'restore' &&
    (demo ||
      (selectedNode.status === 'passed' &&
        Boolean(selectedNode.confirmedBy))) &&
    selectedNode.id !== graph.activeNodeId;

  const active = graph.nodes.find(node => node.id === graph.activeNodeId);
  const phases = graph.nodes.filter(
    node => node.kind === 'phase' && node.status !== 'ghost',
  );
  const needsAttention = graph.nodes.filter(
    node =>
      node.kind !== 'phase' &&
      (node.status === 'failed' || node.status === 'awaiting_human'),
  );
  const recentRollback = graph.rollbackHistory.at(-1);
  const selectedPhase = phases.find(
    phase => phase.id === (selectedNode?.parentPhaseId ?? selectedNode?.id),
  );
  const goTo = (id: string) => {
    setSelectedNodeId(id);
    setInspectorOpen(true);
    setReading(true);
  };
  return (
    <section className="twg-page" data-testid="twin-graph-view">
      <div className="twg-topbar">
        <div className="twg-heading">
          <button
            type="button"
            className="twg-back"
            aria-label={t(language, '返回对话', 'Back to chat')}
            onClick={onBackToChat}
          >
            <CdsIcon name="ArrowLeft" />
          </button>
          <div>
            <div className="twg-breadcrumb">
              {t(language, '工程工作台', 'Workstation')} <span>/</span>{' '}
              {demo
                ? t(language, '演练 · 双生检查点', 'Demo · Twin graph')
                : t(language, '双生检查点', 'Twin graph')}
            </div>
            <h1>{graph.title}</h1>
          </div>
        </div>
        <div className="twg-actions">
          <button
            type="button"
            className="cds-btn is-sm"
            data-testid="twin-framework-toggle"
            aria-pressed={sketch}
            onClick={() => setSketch(!sketch)}
          >
            {sketch
              ? t(language, '运行图', 'Live graph')
              : t(language, '手绘框架图', 'Framework drawing')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() =>
              setOrientation(o =>
                o === 'horizontal' ? 'vertical' : 'horizontal',
              )
            }
          >
            {orientation === 'horizontal'
              ? t(language, '横向波次', 'Horizontal Waves')
              : t(language, '纵向主干', 'Vertical Spine')}
          </button>

          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => setShowGhosts(g => !g)}
          >
            {showGhosts
              ? t(
                  language,
                  `隐藏 Ghost (${ghostNodes.length})`,
                  `Hide Ghosts (${ghostNodes.length})`,
                )
              : t(
                  language,
                  `显示 Ghost (${ghostNodes.length})`,
                  `Show Ghosts (${ghostNodes.length})`,
                )}
          </button>

          <button
            type="button"
            className="cds-btn is-sm"
            onClick={() => setInspectorOpen(v => !v)}
          >
            {inspectorOpen
              ? t(language, '收起检视器', 'Hide Inspector')
              : t(language, '展开检视器', 'Show Inspector')}
          </button>

          <button
            type="button"
            className="cds-btn is-sm is-primary"
            data-testid="twin-advance-btn"
            disabled={busy || !canAdvance}
            onClick={() => void onAdvance()}
          >
            <CdsIcon name="Play" size="xs" />
            <span>{t(language, '确认当前检查点', 'Confirm Checkpoint')}</span>
          </button>
        </div>
      </div>

      <div className="twg-run-summary" data-testid="twin-run-summary">
        <div className="twg-run-progress">
          <div className="twg-summary-label">
            {t(language, '检查点进度', 'Checkpoint progress')}
          </div>
          <div className="twg-progress-line">
            <strong>
              {progressPct}
              <small>%</small>
            </strong>
            <progress
              max={Math.max(1, graph.totalCheckpoints)}
              value={graph.passedCheckpoints}
            />
            <span>
              {graph.passedCheckpoints} / {graph.totalCheckpoints}
            </span>
          </div>
        </div>
        <div className="twg-summary-item">
          <span className="twg-summary-label">
            {t(language, '当前检查点', 'Current checkpoint')}
          </span>
          {active ? (
            <button type="button" onClick={() => goTo(active.id)}>
              <i className="twg-live-dot" />
              {active.title}
              <small>{active.code}</small>
            </button>
          ) : (
            <strong>
              {t(language, '暂无待推进节点', 'No pending checkpoint')}
            </strong>
          )}
        </div>
        <div className="twg-summary-item">
          <span className="twg-summary-label">
            {t(language, '需处理', 'Needs attention')}
          </span>
          {needsAttention[0] ? (
            <button
              className="twg-attention"
              type="button"
              onClick={() => goTo(needsAttention[0]!.id)}
            >
              <CdsIcon name="WarningShield" size="xs" />
              {needsAttention.length} · {needsAttention[0].title}
            </button>
          ) : (
            <strong>
              <CdsIcon name="CheckCircle" size="xs" />
              {t(language, '无待处理项', 'All clear')}
            </strong>
          )}
        </div>
        {recentRollback && (
          <div className="twg-summary-item twg-last-change">
            <span className="twg-summary-label">
              {t(language, '最近回退', 'Latest rollback')}
            </span>
            <button
              type="button"
              title={recentRollback.reason}
              onClick={() => {
                goTo(recentRollback.targetCheckpointId);
                setInspectorTab('history');
              }}
            >
              <CdsIcon name="History" size="xs" />
              <span>{recentRollback.reason}</span>
              <small>r{recentRollback.restoredRevision}</small>
            </button>
          </div>
        )}
      </div>
      {/* Interactive DAG canvas and docked inspector */}
      <div className="twg-canvas-shell">
        {sketch ? (
          <Suspense
            fallback={
              <p role="status">
                {t(language, '正在打开框架图…', 'Opening diagram…')}
              </p>
            }
          >
            <FrameworkCanvas
              graph={graph}
              plan={plan ?? null}
              orientation={orientation}
              ghosts={showGhosts}
              language={language}
              theme={theme}
              onSelect={goTo}
            />
          </Suspense>
        ) : (
          <TwinGraphCanvas
            graph={graph}
            reading={reading}
            onReadingChange={setReading}
            plan={plan}
            orientation={orientation}
            showGhosts={showGhosts}
            selectedId={effectiveSelectedId}
            theme={theme}
            language={language}
            onToggle={onTogglePhase}
            onSelect={goTo}
          />
        )}

        {inspectorOpen && selectedNode ? (
          <aside
            className="twg-inspector-drawer"
            data-testid="twin-node-inspector"
          >
            <div className="twg-phase-index">
              <h2>
                {t(language, '阶段与任务分解树', 'Phases & Task Decomposition')}
              </h2>
              <div className="twg-tree-list">
                {phases.map((phase, pIdx) => {
                  const tasks = graph.nodes.filter(
                    n => n.parentPhaseId === phase.id && n.status !== 'ghost',
                  );
                  const done = tasks.filter(n => n.status === 'passed').length;
                  const pct =
                    tasks.length > 0
                      ? Math.round((done / tasks.length) * 100)
                      : 0;
                  const isCurrentPhase = selectedPhase?.id === phase.id;
                  return (
                    <div
                      key={phase.id}
                      className={`twg-tree-phase ${isCurrentPhase ? 'is-current' : ''}`}
                    >
                      <button
                        type="button"
                        className={isCurrentPhase ? 'is-current' : ''}
                        onClick={() => goTo(phase.id)}
                      >
                        <span className="twg-index-code">{phase.code}</span>
                        <span className="twg-index-title">{phase.title}</span>
                        <span className="twg-index-count">
                          {done}/{tasks.length}
                        </span>
                      </button>
                      <div className="twg-tree-bar">
                        <div style={{width: `${pct}%`}} />
                      </div>
                      {tasks.length > 0 ? (
                        <div className="twg-tree-children">
                          {tasks.map((task, tIdx) => (
                            <button
                              key={task.id}
                              type="button"
                              className={`twg-tree-task is-${task.status} ${effectiveSelectedId === task.id ? 'is-selected' : ''}`}
                              onClick={() => goTo(task.id)}
                            >
                              <i className="twg-tree-dot" />
                              <code>{`P${pIdx + 1}-${String(tIdx + 1).padStart(2, '0')}`}</code>
                              <span>{task.title}</span>
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '11px 14px',
                borderBottom: '1px solid var(--cds-hairline)',
                background: 'var(--cds-surface-0)',
              }}
            >
              <div style={{minWidth: 0}}>
                <div style={{display: 'flex', alignItems: 'center', gap: 6}}>
                  <span
                    style={{
                      fontFamily: 'var(--mp-font-mono)',
                      fontSize: 11,
                      color: 'var(--cds-ink-muted)',
                    }}
                  >
                    {selectedNode.code}
                  </span>
                  <span className={statusPillClass(selectedNode.status)}>
                    {statusBadgeLabel(selectedNode.status, language)}
                  </span>
                </div>
                <div
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    marginTop: 3,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {selectedNode.title}
                </div>
              </div>
              <button
                type="button"
                className="cds-quiet-action"
                onClick={() => setInspectorOpen(false)}
                aria-label="Close inspector"
              >
                <CdsIcon name="X" size="xs" />
              </button>
            </div>

            {/* Inspector Subtabs */}
            <div
              style={{
                display: 'flex',
                gap: 4,
                padding: '7px 12px',
                borderBottom: '1px solid var(--cds-hairline)',
              }}
            >
              {(
                [
                  ['overview', t(language, '概览契约', 'Overview')],
                  ['scope', t(language, '文件与门禁', 'Scope & Checks')],
                  ['history', t(language, '回退与日志', 'Diff & Logs')],
                ] as const
              ).map(([tabId, label]) => (
                <button
                  key={tabId}
                  type="button"
                  className={`suite-tab-btn ${inspectorTab === tabId ? 'is-active' : ''}`}
                  style={{padding: '4px 8px', fontSize: 11.5}}
                  onClick={() => setInspectorTab(tabId)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                fontSize: 12.2,
              }}
            >
              {inspectorTab === 'overview' ? (
                <>
                  <div style={{display: 'flex', flexWrap: 'wrap', gap: 6}}>
                    <span className="suite-pill">
                      <AgentBrandIcon
                        kernelId={selectedBrand}
                        theme={theme}
                        size={13}
                      />
                      <span>{vendorDisplayName(selectedBrand)}</span>
                    </span>
                    <span
                      className="suite-pill"
                      style={{fontFamily: 'var(--mp-font-mono)'}}
                    >
                      {t(language, '修订', 'Revision')} {selectedNode.revision}
                    </span>
                    {selectedNode.checkpointHash ? (
                      <span
                        className="suite-pill"
                        style={{fontFamily: 'var(--mp-font-mono)'}}
                      >
                        {selectedNode.confirmedBy === 'human'
                          ? t(language, '人工确认', 'Manually confirmed')
                          : `sha:${selectedNode.checkpointHash.slice(0, 8)}`}
                      </span>
                    ) : null}
                  </div>

                  {selectedNode.description &&
                    selectedNode.description !== selectedNode.title && (
                      <p
                        style={{
                          margin: 0,
                          color: 'var(--cds-ink-secondary)',
                          lineHeight: 1.55,
                        }}
                      >
                        {selectedNode.description}
                      </p>
                    )}

                  {(selectedNode.contextDigest || demo) && (
                    <div
                      className="suite-card"
                      style={{padding: 10, background: 'var(--cds-surface-0)'}}
                    >
                      <div
                        style={{
                          fontSize: 10.5,
                          fontWeight: 600,
                          color: 'var(--cds-ink-muted)',
                          textTransform: 'uppercase',
                          letterSpacing: '0.04em',
                          marginBottom: 6,
                        }}
                      >
                        {t(
                          language,
                          '认知移交摘要 (Context Digest)',
                          'Epistemic Context Digest',
                        )}
                      </div>
                      <div style={{lineHeight: 1.5, color: 'var(--cds-ink)'}}>
                        {selectedNode.contextDigest}
                      </div>
                      {demo ? (
                        <div
                          style={{
                            marginTop: 8,
                            display: 'flex',
                            justifyContent: 'space-between',
                            fontSize: 11,
                            color: 'var(--cds-ink-muted)',
                          }}
                        >
                          <span>
                            {t(language, '上下文占用', 'Context Budget')}
                          </span>
                          <span style={{fontFamily: 'var(--mp-font-mono)'}}>
                            {selectedNode.contextBudgetPct}%
                          </span>
                        </div>
                      ) : null}
                    </div>
                  )}

                  {selectedTask ? (
                    <dl className="twg-facts">
                      <dt>{t(language, '前置任务', 'Dependencies')}</dt>
                      <dd>
                        {selectedTask.dependsOn.length
                          ? selectedTask.dependsOn
                              .map(
                                id =>
                                  plan?.tasks.find(other => other.id === id)
                                    ?.title ?? id,
                              )
                              .join(' · ')
                          : t(language, '可独立执行', 'Ready independently')}
                      </dd>
                      <dt>{t(language, '文件范围', 'File scope')}</dt>
                      <dd>
                        {selectedTask.fileScope.length
                          ? selectedTask.fileScope.join(' · ')
                          : t(language, '未指定文件', 'No files specified')}
                      </dd>
                      {!!selectedTask.acceptanceChecks.length && (
                        <>
                          <dt>
                            {t(language, '验收条件', 'Acceptance criteria')}
                          </dt>
                          <dd>{selectedTask.acceptanceChecks.join(' · ')}</dd>
                        </>
                      )}
                    </dl>
                  ) : (
                    <div
                      style={{display: 'flex', flexDirection: 'column', gap: 8}}
                    >
                      <div>
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: 'var(--cds-ink-muted)',
                          }}
                        >
                          {t(language, '输入契约', 'Input Contract')}
                        </div>
                        <div
                          style={{
                            marginTop: 2,
                            color: 'var(--cds-ink-secondary)',
                          }}
                        >
                          {selectedNode.inputContract}
                        </div>
                      </div>
                      <div>
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: 'var(--cds-ink-muted)',
                          }}
                        >
                          {t(language, '输出契约', 'Output Contract')}
                        </div>
                        <div
                          style={{
                            marginTop: 2,
                            color: 'var(--cds-ink-secondary)',
                          }}
                        >
                          {selectedNode.outputContract}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              ) : inspectorTab === 'scope' ? (
                <>
                  <div>
                    <div
                      style={{fontSize: 11.5, fontWeight: 600, marginBottom: 6}}
                    >
                      {t(language, '文件隔离边界', 'File Scope Boundaries')} (
                      {selectedNode.fileScope.length})
                    </div>
                    <div style={{display: 'flex', flexWrap: 'wrap', gap: 6}}>
                      {selectedNode.fileScope.length > 0 ? (
                        selectedNode.fileScope.map(f => (
                          <code
                            key={f}
                            className="suite-pill"
                            style={{
                              fontFamily: 'var(--mp-font-mono)',
                              fontSize: 11,
                            }}
                          >
                            {f}
                          </code>
                        ))
                      ) : (
                        <span style={{color: 'var(--cds-ink-muted)'}}>
                          {t(
                            language,
                            '全局只读 / 协调节点',
                            'Workspace coordination node',
                          )}
                        </span>
                      )}
                    </div>
                  </div>

                  <div>
                    <div
                      style={{fontSize: 11.5, fontWeight: 600, marginBottom: 6}}
                    >
                      {t(language, '确定性验收门禁', 'Acceptance Checks')} (
                      {selectedNode.acceptanceChecks.length})
                    </div>
                    <div
                      style={{display: 'flex', flexDirection: 'column', gap: 6}}
                    >
                      {selectedNode.acceptanceChecks.map((chk, idx) => (
                        <div
                          key={idx}
                          className="suite-card"
                          style={{
                            padding: '7px 10px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            fontSize: 11.8,
                          }}
                        >
                          <span
                            style={{
                              color:
                                selectedNode.status === 'passed'
                                  ? '#16a34a'
                                  : 'var(--cds-ink-muted)',
                            }}
                          >
                            {selectedNode.status === 'passed' ? '✓' : '○'}
                          </span>
                          <span>{chk}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="suite-card" style={{padding: 10}}>
                    <div
                      style={{fontSize: 11, fontWeight: 600, marginBottom: 5}}
                    >
                      {t(language, '检查点快照摘要', 'Checkpoint Snapshot')}
                    </div>
                    <pre
                      style={{
                        margin: 0,
                        fontFamily: 'var(--mp-font-mono)',
                        fontSize: 11,
                        whiteSpace: 'pre-wrap',
                        color: 'var(--cds-ink-secondary)',
                        lineHeight: 1.5,
                      }}
                    >
                      {[
                        `checkpoint ${selectedNode.code} · status=${selectedNode.status}`,
                        selectedNode.checkpointHash,
                        selectedNode.contextDigest,
                        `updated=${selectedNode.updatedAt}`,
                      ]
                        .filter(Boolean)
                        .join('\n')}
                    </pre>
                  </div>

                  <div>
                    <div
                      style={{fontSize: 11.5, fontWeight: 600, marginBottom: 6}}
                    >
                      {t(
                        language,
                        '回退与 Ghost 历史',
                        'Rollback & Ghost History',
                      )}{' '}
                      ({graph.rollbackHistory.length})
                    </div>
                    {graph.rollbackHistory.length === 0 ? (
                      <div
                        style={{color: 'var(--cds-ink-muted)', fontSize: 11.8}}
                      >
                        {t(
                          language,
                          '尚未发生回退；选中任意已通过检查点可随时安全回退并保留 Ghost 分支。',
                          'No rollbacks yet. Select any checkpoint to rewind safely with Ghost preservation.',
                        )}
                      </div>
                    ) : (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        {graph.rollbackHistory.map(rb => (
                          <div
                            key={rb.id}
                            className="suite-card"
                            style={{padding: '8px 10px', fontSize: 11.5}}
                          >
                            <div style={{fontWeight: 600}}>
                              → {rb.targetCheckpointId} (rev{' '}
                              {rb.restoredRevision})
                            </div>
                            <div
                              style={{
                                color: 'var(--cds-ink-secondary)',
                                marginTop: 2,
                              }}
                            >
                              {rb.reason}
                            </div>
                            <div
                              style={{
                                fontSize: 10.5,
                                color: 'var(--cds-ink-muted)',
                                marginTop: 3,
                              }}
                            >
                              {rb.ghostedNodeIds.length}{' '}
                              {t(
                                language,
                                '个旧节点已归档为 Ghost',
                                'nodes archived as Ghost',
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            {canRollbackSelected && (
              <div
                style={{
                  padding: '10px 14px',
                  borderTop: '1px solid var(--cds-hairline)',
                  background: 'var(--cds-surface-0)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{display: 'flex', gap: 6}}>
                  <input
                    type="text"
                    className="suite-input"
                    value={rollbackReason}
                    onChange={e => setRollbackReason(e.target.value)}
                    placeholder={t(
                      language,
                      '回退原因（保留 Ghost 分支）…',
                      'Rollback reason (keeps Ghost branch)…',
                    )}
                    style={{flex: 1, minWidth: 0, height: 30, fontSize: 11.8}}
                  />
                  <button
                    type="button"
                    className="cds-btn is-sm is-danger"
                    data-testid="twin-rollback-btn"
                    disabled={busy}
                    onClick={() => {
                      void onRollback(
                        selectedNode.id,
                        rollbackReason.trim() ||
                          t(
                            language,
                            `回退至检查点 ${selectedNode.code}`,
                            `Rollback to ${selectedNode.code}`,
                          ),
                      );
                      setRollbackReason('');
                    }}
                  >
                    {t(
                      language,
                      `回退至 ${selectedNode.code}`,
                      `Rollback ${selectedNode.code}`,
                    )}
                  </button>
                </div>
              </div>
            )}
          </aside>
        ) : null}
      </div>
    </section>
  );
}
