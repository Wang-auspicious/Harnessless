import '@xyflow/react/dist/style.css';
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  type Edge,
  type Node,
} from '@xyflow/react';
import {useMemo, useState, type ReactElement} from 'react';
import type {
  TwinCheckpointNode,
  TwinWorkflowGraph,
} from '../../../../src/shared/twin-checkpoint-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface TwinGraphViewProps {
  readonly graph: TwinWorkflowGraph | null;
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly onAdvance: () => Promise<void>;
  readonly onRollback: (targetNodeId: string, reason: string) => Promise<void>;
  readonly onTogglePhase: (phaseId: string) => Promise<void>;
  readonly onBackToChat: () => void;
}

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

export function TwinGraphView({
  graph,
  language,
  busy,
  onAdvance,
  onRollback,
  onTogglePhase,
  onBackToChat,
}: TwinGraphViewProps): ReactElement {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [rollbackReason, setRollbackReason] = useState('');

  const effectiveSelectedId =
    selectedNodeId ??
    graph?.activeNodeId ??
    graph?.nodes.find(n => n.kind === 'checkpoint')?.id ??
    null;

  const selectedNode = useMemo(
    () => graph?.nodes.find(n => n.id === effectiveSelectedId) ?? null,
    [graph, effectiveSelectedId],
  );

  const phases = useMemo(
    () =>
      (graph?.nodes ?? []).filter(
        n => n.kind === 'phase' && n.status !== 'ghost',
      ),
    [graph],
  );

  const ghostNodes = useMemo(
    () => (graph?.nodes ?? []).filter(n => n.status === 'ghost'),
    [graph],
  );

  const {rfNodes, rfEdges} = useMemo(() => {
    if (!graph) {
      return {rfNodes: [] as Node[], rfEdges: [] as Edge[]};
    }

    const nodesOut: Node[] = [];
    const edgesOut: Edge[] = [];
    const liveSpine = graph.nodes.filter(
      n => n.status !== 'ghost' && n.kind !== 'task' && n.kind !== 'restore',
    );
    const restores = graph.nodes.filter(n => n.kind === 'restore');
    const ghosts = graph.nodes.filter(n => n.status === 'ghost');

    let y = 24;
    for (const node of liveSpine) {
      if (node.kind === 'phase') {
        const childTasks = graph.nodes.filter(
          n => n.parentPhaseId === node.id && n.status !== 'ghost',
        );
        const passedCount = childTasks.filter(
          c => c.status === 'passed',
        ).length;
        const isCollapsed = Boolean(node.collapsed);

        nodesOut.push({
          id: node.id,
          position: {x: 80, y},
          data: {
            label: (
              <div
                className={`cds-twin-phase-box is-${node.status}`}
                data-testid={`twin-node-${node.code}`}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    marginBottom: isCollapsed ? 0 : 8,
                  }}
                >
                  <strong style={{fontSize: 12.5}}>{node.title}</strong>
                  <span
                    style={{
                      fontSize: 11,
                      fontFamily: 'var(--mp-font-mono)',
                      color: 'var(--cds-ink-muted)',
                    }}
                  >
                    {passedCount}/{childTasks.length}
                  </span>
                </div>
                {!isCollapsed ? (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns:
                        'repeat(auto-fit, minmax(140px, 1fr))',
                      gap: 6,
                    }}
                  >
                    {childTasks.map(ct => (
                      <div
                        key={ct.id}
                        role="button"
                        tabIndex={0}
                        onClick={e => {
                          e.stopPropagation();
                          setSelectedNodeId(ct.id);
                        }}
                        onKeyDown={e => {
                          if (e.key === 'Enter') setSelectedNodeId(ct.id);
                        }}
                        style={{
                          padding: '6px 8px',
                          borderRadius: 8,
                          border:
                            ct.id === effectiveSelectedId
                              ? '1.5px solid var(--cds-clay)'
                              : '1px solid var(--cds-hairline-strong)',
                          background: 'var(--cds-surface-2)',
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            fontSize: 10.5,
                            fontFamily: 'var(--mp-font-mono)',
                            color:
                              ct.status === 'active'
                                ? 'var(--cds-clay)'
                                : ct.status === 'passed'
                                  ? 'var(--cds-ok)'
                                  : 'var(--cds-ink-muted)',
                          }}
                        >
                          <span>{ct.code}</span>
                          <span>{statusBadgeLabel(ct.status, language)}</span>
                        </div>
                        <div
                          style={{
                            fontSize: 11.5,
                            fontWeight: 520,
                            marginTop: 2,
                            color: 'var(--cds-ink)',
                          }}
                        >
                          {ct.title}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ),
          },
          style: {
            background: 'transparent',
            border: 0,
            padding: 0,
            width: 500,
          },
        });
        y += isCollapsed ? 86 : 165;
      } else {
        const isSelected = node.id === effectiveSelectedId;
        nodesOut.push({
          id: node.id,
          position: {x: 195, y},
          data: {
            label: (
              <div
                className={`cds-twin-node is-${node.status}`}
                data-testid={`twin-node-${node.code}`}
                style={
                  isSelected
                    ? {outline: '2px solid var(--cds-clay)', outlineOffset: 2}
                    : undefined
                }
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 10.5,
                    fontFamily: 'var(--mp-font-mono)',
                    color: 'var(--cds-ink-muted)',
                    marginBottom: 3,
                  }}
                >
                  <span>
                    {node.code} · {node.kind.toUpperCase()}
                  </span>
                  <span>{statusBadgeLabel(node.status, language)}</span>
                </div>
                <div style={{fontWeight: 560, fontSize: 12.5}}>
                  {node.title}
                </div>
                {node.checkpointHash ? (
                  <div
                    style={{
                      marginTop: 3,
                      fontSize: 10.5,
                      fontFamily: 'var(--mp-font-mono)',
                      color: 'var(--cds-ink-muted)',
                    }}
                  >
                    sha:{node.checkpointHash} · ctx {node.contextBudgetPct}%
                  </div>
                ) : null}
              </div>
            ),
          },
          style: {
            background: 'transparent',
            border: 0,
            padding: 0,
            width: 270,
          },
        });
        y += 108;
      }
    }

    // Place Restore & Ghost revision nodes cleanly on the right revision lane
    let rightY = 140;
    for (const rn of restores) {
      nodesOut.push({
        id: rn.id,
        position: {x: 640, y: rightY},
        data: {
          label: (
            <div
              className="cds-twin-node is-restore"
              data-testid={`twin-node-${rn.code}`}
            >
              <div
                style={{
                  fontSize: 10.5,
                  fontFamily: 'var(--mp-font-mono)',
                  color: 'var(--cds-clay)',
                }}
              >
                {rn.code} · ROLLBACK
              </div>
              <div style={{fontWeight: 580, marginTop: 2}}>{rn.title}</div>
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--cds-ink-secondary)',
                  marginTop: 2,
                }}
              >
                {rn.description}
              </div>
            </div>
          ),
        },
        style: {background: 'transparent', border: 0, padding: 0, width: 250},
      });
      rightY += 126;
    }

    for (const gn of ghosts.slice(0, 6)) {
      nodesOut.push({
        id: gn.id,
        position: {x: 640, y: rightY},
        data: {
          label: (
            <div
              className="cds-twin-node is-ghost"
              data-testid={`twin-ghost-${gn.code}`}
            >
              <div
                style={{
                  fontSize: 10.5,
                  fontFamily: 'var(--mp-font-mono)',
                  color: 'var(--cds-ink-muted)',
                }}
              >
                {gn.code} · GHOST
              </div>
              <div
                style={{
                  fontWeight: 520,
                  marginTop: 2,
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                }}
              >
                {gn.title}
              </div>
            </div>
          ),
        },
        style: {background: 'transparent', border: 0, padding: 0, width: 240},
      });
      rightY += 108;
    }

    const visibleIds = new Set(nodesOut.map(n => n.id));
    for (const edge of graph.edges) {
      if (!visibleIds.has(edge.source) || !visibleIds.has(edge.target)) {
        continue;
      }
      const isRollback = edge.kind === 'rollback';
      const isGhost = edge.kind === 'ghost_branch';
      edgesOut.push({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        label: edge.label || undefined,
        animated: isRollback,
        labelStyle: {
          fontSize: 10,
          fill: isRollback ? '#d97757' : '#8a877f',
          fontWeight: 500,
        },
        labelBgStyle: {
          fill: 'var(--cds-surface-1)',
          fillOpacity: 0.92,
        },
        labelBgPadding: [4, 2] as [number, number],
        labelBgBorderRadius: 4,
        style: {
          stroke: isRollback
            ? 'var(--cds-clay)'
            : isGhost
              ? 'var(--cds-ink-muted)'
              : 'var(--cds-hairline-strong)',
          strokeWidth: isRollback ? 2 : 1.5,
          strokeDasharray: isRollback || isGhost ? '5 4' : undefined,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: isRollback ? '#d97757' : '#8a877f',
        },
      });
    }

    return {rfNodes: nodesOut, rfEdges: edgesOut};
  }, [graph, effectiveSelectedId, language]);

  if (!graph) {
    return (
      <section className="cds-page" data-testid="v4-view-twin">
        <div className="cds-page-inner">
          <div className="cds-page-header">
            <div>
              <h1>
                {t(
                  language,
                  '双生检查点图 (Single-Executor Twin Graph)',
                  'Single-Executor Twin Checkpoint Graph',
                )}
              </h1>
              <p>
                {t(
                  language,
                  '先在主对话启动一个软件研发流程，PM 将自动生成细粒度检查点双生图。',
                  'Start a software workflow in Master Chat to generate its fine-grained Twin Checkpoint Graph.',
                )}
              </p>
            </div>
            <button type="button" className="cds-btn" onClick={onBackToChat}>
              {t(language, '返回主对话', 'Back to Master Chat')}
            </button>
          </div>
        </div>
      </section>
    );
  }

  const pct = Math.round(
    (graph.passedCheckpoints / Math.max(1, graph.totalCheckpoints)) * 100,
  );
  const canRollbackSelected =
    selectedNode &&
    selectedNode.status !== 'ghost' &&
    selectedNode.kind !== 'phase' &&
    selectedNode.kind !== 'archive' &&
    selectedNode.kind !== 'restore';

  return (
    <section
      className="cds-twin-shell"
      data-testid="v4-view-twin"
      aria-label="Single-Executor Twin Checkpoint Graph"
    >
      {/* Left Progress & Phase Outline Rail (ASF Workstation clarity in Claude warmth) */}
      <aside className="cds-twin-rail">
        <div className="cds-twin-rail-head">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <strong style={{fontSize: 13}}>
              {t(language, '单一执行器进度', 'Single-Worker Progress')}
            </strong>
            <span
              style={{
                fontFamily: 'var(--mp-font-mono)',
                fontSize: 12,
                color: 'var(--cds-clay)',
                fontWeight: 600,
              }}
            >
              {pct}%
            </span>
          </div>
          <div className="cds-progress-track">
            <div className="cds-progress-fill" style={{width: `${pct}%`}} />
          </div>
          <div
            style={{
              fontSize: 11.5,
              color: 'var(--cds-ink-muted)',
              display: 'flex',
              justifyContent: 'space-between',
            }}
          >
            <span>
              {graph.passedCheckpoints}/{graph.totalCheckpoints}{' '}
              {t(language, '检查点', 'checkpoints')}
            </span>
            <span>
              {t(language, '稳定度', 'Stability')} {graph.contextStabilityScore}
              %
            </span>
          </div>
          <div
            style={{
              padding: '7px 9px',
              borderRadius: 9,
              border: '1px solid var(--cds-hairline)',
              background: 'var(--cds-surface-2)',
              fontSize: 11.5,
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <span style={{fontWeight: 560, color: 'var(--cds-ink)'}}>
              1 Worker · {graph.executor.modelLabel}
            </span>
            <span style={{color: 'var(--cds-ink-muted)'}}>
              {t(
                language,
                `上下文占用 ${graph.executor.contextBudgetPct}% · 自动压缩 ${graph.executor.compactionCount} 次 · rev ${graph.revision}`,
                `Context ${graph.executor.contextBudgetPct}% · ${graph.executor.compactionCount} compactions · rev ${graph.revision}`,
              )}
            </span>
          </div>
        </div>

        <div className="cds-twin-rail-list">
          {phases.map(phase => {
            const tasks = graph.nodes.filter(
              n => n.parentPhaseId === phase.id && n.status !== 'ghost',
            );
            const done = tasks.filter(n => n.status === 'passed').length;
            return (
              <div
                key={phase.id}
                style={{
                  border: '1px solid var(--cds-hairline)',
                  borderRadius: 10,
                  background: 'var(--cds-surface-2)',
                  padding: '8px 9px',
                }}
              >
                <button
                  type="button"
                  onClick={() => void onTogglePhase(phase.id)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    border: 0,
                    background: 'transparent',
                    padding: 0,
                    cursor: 'pointer',
                    color: 'var(--cds-ink)',
                    fontSize: 12,
                    fontWeight: 560,
                  }}
                >
                  <span>{phase.title}</span>
                  <span
                    style={{
                      fontSize: 11,
                      fontFamily: 'var(--mp-font-mono)',
                      color: 'var(--cds-ink-muted)',
                    }}
                  >
                    {done}/{tasks.length}
                  </span>
                </button>
                {!phase.collapsed ? (
                  <div
                    style={{
                      marginTop: 6,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    {tasks.map(task => (
                      <button
                        key={task.id}
                        type="button"
                        onClick={() => setSelectedNodeId(task.id)}
                        style={{
                          textAlign: 'left',
                          padding: '5px 7px',
                          borderRadius: 7,
                          border:
                            task.id === effectiveSelectedId
                              ? '1px solid var(--cds-clay-border)'
                              : '1px solid transparent',
                          background:
                            task.id === effectiveSelectedId
                              ? 'var(--cds-clay-subtle)'
                              : 'transparent',
                          cursor: 'pointer',
                          fontSize: 11.8,
                          color: 'var(--cds-ink-secondary)',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            gap: 6,
                          }}
                        >
                          <strong style={{color: 'var(--cds-ink)'}}>
                            {task.code}
                          </strong>
                          <span style={{fontSize: 10.5}}>
                            {statusBadgeLabel(task.status, language)}
                          </span>
                        </div>
                        <div style={{marginTop: 1}}>{task.title}</div>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}

          {ghostNodes.length > 0 ? (
            <div
              style={{
                marginTop: 6,
                padding: '8px 10px',
                borderRadius: 10,
                border: '1px dashed var(--cds-hairline-strong)',
                fontSize: 11.5,
                color: 'var(--cds-ink-muted)',
              }}
            >
              {t(
                language,
                `已归档 ${ghostNodes.length} 个 Ghost 回退历史节点（共 ${graph.rollbackHistory.length} 次回退）`,
                `${ghostNodes.length} Ghost revision node(s) archived (${graph.rollbackHistory.length} rollback(s))`,
              )}
            </div>
          ) : null}
        </div>
      </aside>

      {/* Right Interactive ReactFlow Canvas + Bottom Checkpoint Inspector */}
      <div className="cds-twin-canvas-wrap">
        <div className="cds-twin-toolbar">
          <div style={{display: 'flex', alignItems: 'center', gap: 10}}>
            <button
              type="button"
              className="cds-btn is-sm"
              onClick={onBackToChat}
            >
              <CdsIcon name="ArrowLeft" size="xs" />
              <span>{t(language, '主对话', 'Master Chat')}</span>
            </button>
            <div>
              <strong style={{fontSize: 13.5}}>{graph.title}</strong>
              <span
                style={{
                  marginLeft: 8,
                  fontSize: 11.5,
                  color: 'var(--cds-ink-muted)',
                }}
              >
                {t(
                  language,
                  'PM 细粒度拆解 · 单一持久 Worker 推进与检查点回退',
                  'PM fine-grained plan · Single persistent worker & checkpoint rollback',
                )}
              </span>
            </div>
          </div>

          <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
            <button
              type="button"
              className="cds-btn is-sm is-primary"
              data-testid="twin-advance-btn"
              disabled={busy || !graph.activeNodeId}
              onClick={() => void onAdvance()}
            >
              {t(
                language,
                '单一 Worker 推进下一步 →',
                'Advance Single Worker →',
              )}
            </button>
          </div>
        </div>

        <div className="cds-twin-flow-seat">
          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            fitView
            onNodeClick={(_ev, node) => setSelectedNodeId(node.id)}
            proOptions={{hideAttribution: true}}
          >
            <Background gap={20} size={1} color="var(--cds-hairline-strong)" />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>

        {/* Selected Node Details & 1-Click Checkpoint Rollback */}
        {selectedNode ? (
          <div
            className="cds-twin-inspector-bar"
            data-testid="twin-node-inspector"
          >
            <div style={{minWidth: 0, flex: '1 1 320px'}}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12.5,
                }}
              >
                <strong>
                  {selectedNode.code} · {selectedNode.title}
                </strong>
                <span className="cds-side-btn-badge">
                  {statusBadgeLabel(selectedNode.status, language)}
                </span>
                {selectedNode.checkpointHash ? (
                  <code style={{fontSize: 11, color: 'var(--cds-ink-muted)'}}>
                    sha:{selectedNode.checkpointHash}
                  </code>
                ) : null}
              </div>
              <div
                style={{
                  marginTop: 3,
                  fontSize: 12,
                  color: 'var(--cds-ink-secondary)',
                }}
              >
                {selectedNode.contextDigest}
              </div>
            </div>

            {canRollbackSelected ? (
              <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
                <input
                  type="text"
                  value={rollbackReason}
                  onChange={e => setRollbackReason(e.target.value)}
                  placeholder={t(
                    language,
                    '回退原因（可选）…',
                    'Rollback reason (optional)…',
                  )}
                  style={{
                    height: 28,
                    padding: '0 9px',
                    borderRadius: 8,
                    border: '1px solid var(--cds-hairline-strong)',
                    background: 'var(--cds-surface-1)',
                    color: 'var(--cds-ink)',
                    fontSize: 12,
                    width: 190,
                  }}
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
                          `手动回退至检查点 ${selectedNode.code}`,
                          `Manual rollback to ${selectedNode.code}`,
                        ),
                    );
                    setRollbackReason('');
                  }}
                >
                  {t(
                    language,
                    `回退至 ${selectedNode.code}`,
                    `Rollback to ${selectedNode.code}`,
                  )}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
