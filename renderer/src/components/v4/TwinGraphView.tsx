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
  const [orientation, setOrientation] = useState<Orientation>('vertical');
  const [showGhosts, setShowGhosts] = useState(true);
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

  const selectedBrand = normalizeVendorBrand(
    plan?.sessionId === graph?.sessionId && selectedNode?.taskId
      ? plan?.tasks.find(task => task.id === selectedNode.taskId)
          ?.assignedKernel || executorBrand
      : executorBrand,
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

  return (
    <section className="twg-page" data-testid="twin-graph-view">
      {/* Top Action Header */}
      <div className="twg-topbar">
        <div
          style={{display: 'flex', alignItems: 'center', gap: 10, minWidth: 0}}
        >
          <button
            type="button"
            className="cds-btn is-sm"
            onClick={onBackToChat}
          >
            <CdsIcon name="ArrowLeft" size="xs" />
            <span>{t(language, '返回对话', 'Chat')}</span>
          </button>
          <div style={{minWidth: 0}}>
            <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
              <strong
                style={{
                  fontSize: 14,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {graph.title}
              </strong>
              <span className="suite-pill">rev {graph.revision}</span>
            </div>
            <div style={{fontSize: 11.5, color: 'var(--cds-ink-muted)'}}>
              {demo
                ? t(
                    language,
                    '演示 · 双生检查点与 Ghost 回退分支',
                    'Demo · Twin checkpoints and ghost rollback',
                  )
                : t(
                    language,
                    '工程计划与检查点记录',
                    'Project plan and checkpoint history',
                  )}
            </div>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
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

      {/* Telemetry & Single-Executor Binding Strip */}
      <div className="twg-strip">
        {demo ? (
          <div className="twg-metric-pill">
            <AgentBrandIcon kernelId={executorBrand} theme={theme} size={15} />
            <span>{t(language, '执行器', 'Executor')}</span>
            <strong>
              {graph.executor.modelLabel || graph.executor.displayName}
            </strong>
          </div>
        ) : null}

        <div className="twg-metric-pill">
          <span>{t(language, '检查点进度', 'Checkpoints')}</span>
          <strong>
            {graph.passedCheckpoints}/{graph.totalCheckpoints} ({progressPct}%)
          </strong>
          <div
            style={{
              width: 64,
              height: 5,
              borderRadius: 99,
              background: 'var(--cds-surface-3)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${progressPct}%`,
                height: '100%',
                background: '#16a34a',
              }}
            />
          </div>
        </div>

        {demo ? (
          <>
            <div className="twg-metric-pill">
              <span>{t(language, '上下文稳定性', 'Context Stability')}</span>
              <strong>{graph.contextStabilityScore}%</strong>
            </div>

            <div className="twg-metric-pill">
              <span>{t(language, '压缩重置', 'Compactions')}</span>
              <strong>{graph.executor.compactionCount}</strong>
            </div>
          </>
        ) : null}

        <div className="twg-metric-pill">
          <span>{t(language, '回退记录', 'Rollbacks')}</span>
          <strong>{graph.rollbackHistory.length}</strong>
        </div>
      </div>

      {/* Interactive DAG canvas and docked inspector */}
      <div className="twg-canvas-shell">
        <TwinGraphCanvas
          graph={graph}
          plan={plan}
          orientation={orientation}
          showGhosts={showGhosts}
          selectedId={effectiveSelectedId}
          theme={theme}
          language={language}
          onToggle={onTogglePhase}
          onSelect={id => {
            setSelectedNodeId(id);
            setInspectorOpen(true);
          }}
        />

        {inspectorOpen && selectedNode ? (
          <aside
            className="twg-inspector-drawer"
            data-testid="twin-node-inspector"
          >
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
                      attempt #{selectedNode.attempt} · rev{' '}
                      {selectedNode.revision}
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

                  <p
                    style={{
                      margin: 0,
                      color: 'var(--cds-ink-secondary)',
                      lineHeight: 1.55,
                    }}
                  >
                    {selectedNode.description}
                  </p>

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

            {/* Footer Actions: Rollback or Advance */}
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
              {canRollbackSelected ? (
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
              ) : canAdvance ? (
                <button
                  type="button"
                  className="cds-btn is-sm is-primary"
                  disabled={busy}
                  onClick={() => void onAdvance()}
                >
                  <CdsIcon name="Play" size="xs" />
                  <span>
                    {t(
                      language,
                      '确认当前检查点',
                      'Confirm Current Checkpoint',
                    )}
                  </span>
                </button>
              ) : null}
            </div>
          </aside>
        ) : null}
      </div>
    </section>
  );
}
