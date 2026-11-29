import '@xyflow/react/dist/style.css';
import {
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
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
  readonly language: StudioLang;
  readonly theme?: 'light' | 'dark';
  readonly busy: boolean;
  readonly onAdvance: () => Promise<void>;
  readonly onRollback: (targetNodeId: string, reason: string) => Promise<void>;
  readonly onTogglePhase: (phaseId: string) => Promise<void>;
  readonly onBackToChat: () => void;
}

type LayoutOrientation = 'horizontal' | 'vertical';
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

function statusDotColor(status: TwinCheckpointNode['status']): string {
  switch (status) {
    case 'passed':
      return '#16a34a';
    case 'active':
      return '#2563eb';
    case 'awaiting_human':
      return '#d97706';
    case 'failed':
      return '#dc2626';
    case 'rolled_back':
      return '#0284c7';
    default:
      return '#94a3b8';
  }
}

interface PhaseNodeData {
  readonly node: TwinCheckpointNode;
  readonly childTasks: readonly TwinCheckpointNode[];
  readonly selectedId: string | null;
  readonly onSelectNode: (id: string) => void;
  readonly onTogglePhase: (phaseId: string) => void;
  readonly vendor: string;
  readonly theme: 'light' | 'dark';
  readonly language: StudioLang;
  readonly orientation: LayoutOrientation;
  [key: string]: unknown;
}

interface CheckpointNodeData {
  readonly node: TwinCheckpointNode;
  readonly isSelected: boolean;
  readonly vendor: string;
  readonly theme: 'light' | 'dark';
  readonly language: StudioLang;
  readonly orientation: LayoutOrientation;
  [key: string]: unknown;
}

function TwinPhaseNode({data}: NodeProps): ReactElement {
  const {
    node,
    childTasks,
    selectedId,
    onSelectNode,
    onTogglePhase,
    vendor,
    theme,
    language,
    orientation,
  } = data as PhaseNodeData;

  const passedCount = childTasks.filter(c => c.status === 'passed').length;
  const pct =
    childTasks.length > 0
      ? Math.round((passedCount / childTasks.length) * 100)
      : 0;
  const isCollapsed = Boolean(node.collapsed);
  const brand = normalizeVendorBrand(vendor);

  return (
    <div
      className={`twg-phase-card is-${node.status}`}
      data-testid={`twin-node-${node.code}`}
    >
      <Handle
        type="target"
        position={orientation === 'horizontal' ? Position.Left : Position.Top}
        style={{background: 'var(--cds-ink-muted)', width: 7, height: 7}}
      />
      <div className="twg-phase-head">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            minWidth: 0,
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: statusDotColor(node.status),
              flexShrink: 0,
            }}
          />
          <span
            style={{
              fontSize: 10.5,
              fontFamily: 'var(--mp-font-mono)',
              color: 'var(--cds-ink-muted)',
              flexShrink: 0,
            }}
          >
            {node.code}
          </span>
          <strong
            style={{
              fontSize: 12.2,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {node.title}
          </strong>
        </div>
        <div
          style={{display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0}}
        >
          <AgentBrandIcon kernelId={brand} theme={theme} size={14} />
          <button
            type="button"
            className="suite-pill"
            style={{cursor: 'pointer', fontFamily: 'var(--mp-font-mono)'}}
            onClick={e => {
              e.stopPropagation();
              onTogglePhase(node.id);
            }}
          >
            {passedCount}/{childTasks.length} {isCollapsed ? '▸' : '▾'}
          </button>
        </div>
      </div>

      {/* Wave completion micro-bar */}
      <div style={{height: 3, background: 'var(--cds-surface-3)'}}>
        <div
          style={{
            width: `${pct}%`,
            height: '100%',
            background:
              passedCount === childTasks.length && childTasks.length > 0
                ? '#16a34a'
                : 'var(--cds-accent)',
            transition: 'width 200ms ease',
          }}
        />
      </div>

      {!isCollapsed && childTasks.length > 0 ? (
        <div className="twg-phase-body">
          {childTasks.map(ct => (
            <button
              key={ct.id}
              type="button"
              className={`twg-task-slice ${ct.id === selectedId ? 'is-selected' : ''}`}
              data-testid={`twin-node-${ct.code}`}
              onClick={e => {
                e.stopPropagation();
                onSelectNode(ct.id);
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  minWidth: 0,
                }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: statusDotColor(ct.status),
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: 10.5,
                    fontFamily: 'var(--mp-font-mono)',
                    color: 'var(--cds-ink-muted)',
                    flexShrink: 0,
                  }}
                >
                  {ct.code}
                </span>
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 520,
                    color: 'var(--cds-ink)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {ct.title}
                </span>
              </div>
              <span
                style={{
                  fontSize: 10,
                  color: 'var(--cds-ink-muted)',
                  fontFamily: 'var(--mp-font-mono)',
                  flexShrink: 0,
                }}
              >
                {statusBadgeLabel(ct.status, language)}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <Handle
        type="source"
        position={
          orientation === 'horizontal' ? Position.Right : Position.Bottom
        }
        style={{background: 'var(--cds-ink-muted)', width: 7, height: 7}}
      />
      <Handle
        type="source"
        id="ghost-out"
        position={Position.Bottom}
        style={{opacity: 0}}
      />
    </div>
  );
}

function TwinCheckpointNodeCard({data}: NodeProps): ReactElement {
  const {node, isSelected, vendor, theme, language, orientation} =
    data as CheckpointNodeData;
  const isGhost = node.status === 'ghost';
  const isRestore = node.kind === 'restore';
  const brand = normalizeVendorBrand(vendor);

  const kindTag = isGhost
    ? 'GHOST'
    : isRestore
      ? 'RESTORE'
      : node.kind.toUpperCase();

  return (
    <div
      className={`twg-node-card is-${isRestore ? 'restore' : node.status} ${isSelected ? 'is-selected' : ''}`}
      data-testid={
        isGhost ? `twin-ghost-${node.code}` : `twin-node-${node.code}`
      }
    >
      <Handle
        type="target"
        position={
          isGhost || isRestore
            ? Position.Top
            : orientation === 'horizontal'
              ? Position.Left
              : Position.Top
        }
        style={{background: 'var(--cds-ink-muted)', width: 7, height: 7}}
      />

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          marginBottom: 5,
        }}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 10.5,
            fontFamily: 'var(--mp-font-mono)',
            color: 'var(--cds-ink-muted)',
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: statusDotColor(node.status),
            }}
          />
          {node.code} · {kindTag}
        </span>
        <span className={statusPillClass(node.status)} style={{fontSize: 10}}>
          {statusBadgeLabel(node.status, language)}
        </span>
      </div>

      <div
        style={{
          fontSize: 12.5,
          fontWeight: 600,
          color: 'var(--cds-ink)',
          lineHeight: 1.35,
          marginBottom: 6,
        }}
      >
        {node.title}
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          fontSize: 10.5,
          color: 'var(--cds-ink-muted)',
        }}
      >
        <span style={{display: 'inline-flex', alignItems: 'center', gap: 5}}>
          <AgentBrandIcon kernelId={brand} theme={theme} size={13} />
          <span>{vendorDisplayName(brand)}</span>
        </span>
        <span style={{fontFamily: 'var(--mp-font-mono)'}}>
          {node.checkpointHash
            ? `#${node.checkpointHash.slice(0, 7)}`
            : `rev ${node.revision}`}
          {node.contextBudgetPct > 0 ? ` · ctx ${node.contextBudgetPct}%` : ''}
        </span>
      </div>

      {/* Subtle context budget bar */}
      {node.contextBudgetPct > 0 ? (
        <div
          style={{
            marginTop: 6,
            height: 3,
            borderRadius: 99,
            background: 'var(--cds-surface-3)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${Math.min(100, Math.max(4, node.contextBudgetPct))}%`,
              height: '100%',
              background:
                node.contextBudgetPct > 75
                  ? '#dc2626'
                  : node.contextBudgetPct > 55
                    ? '#d97706'
                    : 'var(--cds-accent)',
            }}
          />
        </div>
      ) : null}

      <Handle
        type="source"
        position={
          isGhost || isRestore
            ? Position.Bottom
            : orientation === 'horizontal'
              ? Position.Right
              : Position.Bottom
        }
        style={{background: 'var(--cds-ink-muted)', width: 7, height: 7}}
      />
    </div>
  );
}

const TWIN_NODE_TYPES = {
  twinPhase: TwinPhaseNode,
  twinCheckpoint: TwinCheckpointNodeCard,
};

export function TwinGraphView({
  graph,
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
  const [orientation, setOrientation] =
    useState<LayoutOrientation>('horizontal');
  const [showGhosts, setShowGhosts] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('overview');

  const effectiveSelectedId =
    selectedNodeId ??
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
    const ghosts = showGhosts
      ? graph.nodes.filter(n => n.status === 'ghost')
      : [];
    const spinePos = new Map<string, {x: number; y: number}>();

    const PER_ROW = 4;
    let col = 0;
    let rowY = 34;
    let rowMaxH = 150;
    for (const node of liveSpine) {
      const isPhase = node.kind === 'phase';
      const childTasks = isPhase
        ? graph.nodes.filter(
            n => n.parentPhaseId === node.id && n.status !== 'ghost',
          )
        : [];
      const cardHeight = isPhase
        ? node.collapsed
          ? 78
          : 78 + childTasks.length * 38
        : 112;

      let x: number;
      let y: number;
      if (orientation === 'horizontal') {
        if (col >= PER_ROW) {
          col = 0;
          rowY += rowMaxH + 44;
          rowMaxH = 140;
        }
        x = 34 + col * 340;
        y = rowY;
        rowMaxH = Math.max(rowMaxH, cardHeight);
        col += 1;
      } else {
        x = isPhase ? 52 : 84;
        y = rowY;
        rowY += cardHeight + 34;
      }
      spinePos.set(node.id, {x, y});

      if (isPhase) {
        nodesOut.push({
          id: node.id,
          type: 'twinPhase',
          position: {x, y},
          data: {
            node,
            childTasks,
            selectedId: effectiveSelectedId,
            onSelectNode: (id: string) => {
              setSelectedNodeId(id);
              setInspectorOpen(true);
            },
            onTogglePhase: (pid: string) => {
              void onTogglePhase(pid);
            },
            vendor: graph.executor.modelLabel || graph.executor.kernelId,
            theme,
            language,
            orientation,
          },
        });
      } else {
        nodesOut.push({
          id: node.id,
          type: 'twinCheckpoint',
          position: {x, y},
          data: {
            node,
            isSelected: node.id === effectiveSelectedId,
            vendor: graph.executor.modelLabel || graph.executor.kernelId,
            theme,
            language,
            orientation,
          },
        });
      }
    }

    // Place Restore & Ghost revision nodes along the secondary History Lane
    let laneCursor = 34;
    const laneOffset = orientation === 'horizontal' ? rowY + rowMaxH + 56 : 430;
    for (const rn of restores) {
      const anchor = rn.restoreTargetId
        ? spinePos.get(rn.restoreTargetId)
        : null;
      const pos =
        orientation === 'horizontal'
          ? {x: anchor ? anchor.x : laneCursor, y: laneOffset}
          : {x: laneOffset, y: anchor ? anchor.y : laneCursor};
      nodesOut.push({
        id: rn.id,
        type: 'twinCheckpoint',
        position: pos,
        data: {
          node: rn,
          isSelected: rn.id === effectiveSelectedId,
          vendor: graph.executor.modelLabel || graph.executor.kernelId,
          theme,
          language,
          orientation,
        },
      });
      laneCursor += 290;
    }

    let ghostIdx = 0;
    for (const gn of ghosts.slice(0, 8)) {
      const anchor = gn.ghostOfNodeId ? spinePos.get(gn.ghostOfNodeId) : null;
      const pos =
        orientation === 'horizontal'
          ? {
              x: anchor ? anchor.x + 28 : 72 + ghostIdx * 280,
              y: laneOffset + 148,
            }
          : {
              x: laneOffset + 280,
              y: anchor ? anchor.y : 72 + ghostIdx * 136,
            };
      nodesOut.push({
        id: gn.id,
        type: 'twinCheckpoint',
        position: pos,
        data: {
          node: gn,
          isSelected: gn.id === effectiveSelectedId,
          vendor: graph.executor.modelLabel || graph.executor.kernelId,
          theme,
          language,
          orientation,
        },
      });
      ghostIdx += 1;
    }

    const visibleIds = new Set(nodesOut.map(n => n.id));
    for (const edge of graph.edges) {
      if (!visibleIds.has(edge.source) || !visibleIds.has(edge.target)) {
        continue;
      }
      const isRollback = edge.kind === 'rollback';
      const isGhostEdge = edge.kind === 'ghost_branch';
      const isGate = edge.kind === 'gate_pass';
      edgesOut.push({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: 'smoothstep',
        animated: isRollback,
        label: edge.label || undefined,
        labelStyle: {
          fontSize: 10,
          fill: 'var(--cds-ink-muted)',
          fontFamily: 'var(--mp-font-mono)',
        },
        labelBgStyle: {
          fill: 'var(--cds-surface-1)',
          fillOpacity: 0.9,
        },
        style: {
          stroke: isRollback
            ? '#0284c7'
            : isGhostEdge
              ? '#94a3b8'
              : isGate
                ? '#16a34a'
                : 'var(--cds-ink-muted)',
          strokeWidth: isRollback ? 2 : 1.5,
          strokeDasharray: isGhostEdge ? '5 4' : isRollback ? '6 3' : undefined,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 14,
          height: 14,
          color: isRollback ? '#0284c7' : isGate ? '#16a34a' : '#64748b',
        },
      });
    }

    return {rfNodes: nodesOut, rfEdges: edgesOut};
  }, [
    graph,
    effectiveSelectedId,
    language,
    theme,
    orientation,
    showGhosts,
    onTogglePhase,
  ]);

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

      {/* Interactive DAG Canvas + Floating Inspector */}
      <div className="twg-canvas-shell">
        <ReactFlow
          key={`${graph.graphId}-${orientation}`}
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={TWIN_NODE_TYPES}
          fitView
          fitViewOptions={{padding: 0.18}}
          minZoom={0.25}
          maxZoom={1.65}
          colorMode={theme}
          onNodeClick={(_ev, node) => {
            setSelectedNodeId(node.id);
            setInspectorOpen(true);
          }}
          proOptions={{hideAttribution: true}}
        >
          <Controls showInteractive={false} />
          <MiniMap
            pannable
            zoomable
            nodeStrokeWidth={2}
            style={{
              bottom: 14,
              left: 54,
              width: 158,
              height: 94,
              background: 'var(--cds-surface-1)',
              border: '1px solid var(--cds-hairline)',
              borderRadius: 9,
            }}
            nodeColor={n => {
              const d = n.data as {node?: TwinCheckpointNode} | undefined;
              return statusDotColor(d?.node?.status ?? 'pending');
            }}
          />
        </ReactFlow>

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
                        kernelId={executorBrand}
                        theme={theme}
                        size={13}
                      />
                      <span>{vendorDisplayName(executorBrand)}</span>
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
                      {t(
                        language,
                        '检查点快照摘要',
                        'Checkpoint Snapshot Diff',
                      )}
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
                      {selectedNode.fileScope.length > 0
                        ? selectedNode.fileScope
                            .map(
                              f =>
                                `M  ${f}  (+verified @ ${selectedNode.checkpointHash?.slice(0, 7) ?? 'head'})`,
                            )
                            .join('\n')
                        : `checkpoint ${selectedNode.code} · status=${selectedNode.status}\nupdated=${selectedNode.updatedAt}`}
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
