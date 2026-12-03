import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {useMemo, useState, type ReactElement} from 'react';
import {clampVisualName} from '../../../../src/shared/naming-budget.ts';
import type {
  TwinCheckpointNode,
  TwinWorkflowGraph,
} from '../../../../src/shared/twin-checkpoint-types.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './phase-nested-twin.css';

interface PhaseContainerData extends Record<string, unknown> {
  readonly phase: TwinCheckpointNode;
  readonly tasks: readonly TwinCheckpointNode[];
  readonly selectedNodeId: string | null;
  readonly collapsed: boolean;
  readonly onSelectNode: (id: string) => void;
  readonly onToggleCollapse: (phaseId: string) => void;
}

interface GovNodeData extends Record<string, unknown> {
  readonly node: TwinCheckpointNode;
  readonly selected: boolean;
  readonly onSelectNode: (id: string) => void;
}

function PhaseContainerNodeView({
  data,
}: NodeProps<Node<PhaseContainerData, 'phaseContainer'>>): ReactElement {
  const {phase, tasks, selectedNodeId, collapsed, onSelectNode, onToggleCollapse} =
    data;
  const passedCount = tasks.filter(n => n.status === 'passed').length;
  const hasActive = tasks.some(n => n.status === 'active');
  const tone =
    passedCount === tasks.length && tasks.length > 0
      ? 'is-passed'
      : hasActive
        ? 'is-active'
        : 'is-pending';

  return (
    <div
      className={`pnt-phase-node ${tone}`}
      data-testid={`phase-container-${phase.code}`}
    >
      <Handle type="target" position={Position.Top} />
      <Handle type="source" position={Position.Bottom} />
      <Handle type="source" id="right" position={Position.Right} />
      <Handle type="target" id="left" position={Position.Left} />

      <div
        className="pnt-phase-head"
        onClick={() => onSelectNode(phase.id)}
        style={{cursor: 'pointer'}}
      >
        <span>
          □ {clampVisualName(phase.title)} ({phase.code})
        </span>
        <button
          type="button"
          className="nodrag nopan"
          style={{
            border: 0,
            background: 'transparent',
            fontSize: 11,
            fontWeight: 600,
            color: 'inherit',
            cursor: 'pointer',
          }}
          onClick={e => {
            e.stopPropagation();
            onToggleCollapse(phase.id);
          }}
        >
          {passedCount}/{tasks.length} {collapsed ? '▸' : '▾'}
        </button>
      </div>

      {!collapsed && tasks.length > 0 ? (
        <div className="pnt-subgrid">
          {tasks.map(task => {
            const stateText =
              task.status === 'passed'
                ? 'completed'
                : task.status === 'active'
                  ? 'in_progress'
                  : 'pending';
            const stateCls =
              task.status === 'passed'
                ? ''
                : task.status === 'active'
                  ? 'is-active'
                  : 'is-pending';
            return (
              <button
                key={task.id}
                type="button"
                className={`pnt-cell nodrag ${selectedNodeId === task.id ? 'is-selected' : ''}`}
                data-testid={`nested-task-${task.code}`}
                title={`${task.code}: ${task.title}`}
                onClick={e => {
                  e.stopPropagation();
                  onSelectNode(task.id);
                }}
              >
                <span className="pnt-cell-code">
                  <span className={`pnt-dot is-${task.status}`} />
                  {task.code}
                </span>
                <span className="pnt-cell-title">
                  {clampVisualName(task.title, 18)}
                </span>
                <span className={`pnt-cell-state ${stateCls}`}>{stateText}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function GovNodeView({
  data,
}: NodeProps<Node<GovNodeData, 'govNode'>>): ReactElement {
  const {node, selected, onSelectNode} = data;
  const isDecision = node.kind === 'decision';
  return (
    <div
      className={`pnt-gov-node ${isDecision ? 'is-decision' : ''} ${selected ? 'is-selected' : ''}`}
      data-testid={`gov-node-${node.code}`}
      onClick={() => onSelectNode(node.id)}
    >
      <Handle type="target" position={Position.Top} />
      <Handle type="target" id="left" position={Position.Left} />
      <Handle type="source" position={Position.Bottom} />
      <Handle type="source" id="right" position={Position.Right} />
      <div className="pnt-gov-tag">
        {isDecision ? '△ DECISIONNODE' : '🛡 GATENODE ✓'}
      </div>
      <div className="pnt-gov-title" title={node.title}>
        {clampVisualName(node.title, 22)}
      </div>
    </div>
  );
}

const NODE_TYPES = {
  phaseContainer: PhaseContainerNodeView,
  govNode: GovNodeView,
};

export interface PhaseNestedTwinCanvasProps {
  readonly graph: TwinWorkflowGraph;
  readonly sessionTitle: string;
  readonly theme: 'light' | 'dark';
  readonly language: StudioLang;
  readonly onOpenFullTwinGraph?: () => void;
}

export function PhaseNestedTwinCanvas({
  graph,
  sessionTitle,
  theme,
  language,
  onOpenFullTwinGraph,
}: PhaseNestedTwinCanvasProps): ReactElement {
  const [tab, setTab] = useState<'twin_graph' | 'task_details' | 'activity'>(
    'twin_graph',
  );
  const [collapsedPhaseIds, setCollapsedPhaseIds] = useState<Set<string>>(
    () => new Set(),
  );

  const liveNodes = useMemo(
    () => graph.nodes.filter(n => n.status !== 'ghost'),
    [graph.nodes],
  );

  const phases = useMemo(
    () => liveNodes.filter(n => n.kind === 'phase'),
    [liveNodes],
  );

  const allSubtasks = useMemo(
    () => liveNodes.filter(n => n.kind === 'task'),
    [liveNodes],
  );

  const [expandedSidebarPhases, setExpandedSidebarPhases] = useState<Set<string>>(
    () => new Set(phases.slice(0, 2).map(p => p.id)),
  );

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    () => allSubtasks[0]?.id ?? phases[0]?.id ?? null,
  );

  const passedTasks = allSubtasks.filter(n => n.status === 'passed').length;
  const totalTasks = Math.max(1, allSubtasks.length);
  const progressPct = Math.round((passedTasks / totalTasks) * 100);

  const selectedNode =
    liveNodes.find(n => n.id === selectedNodeId) ??
    allSubtasks[0] ??
    phases[0] ??
    null;

  const toggleCanvasPhase = (phaseId: string): void => {
    setCollapsedPhaseIds(prev => {
      const next = new Set(prev);
      if (next.has(phaseId)) next.delete(phaseId);
      else next.add(phaseId);
      return next;
    });
  };

  const toggleSidebarPhase = (phaseId: string): void => {
    setExpandedSidebarPhases(prev => {
      const next = new Set(prev);
      if (next.has(phaseId)) next.delete(phaseId);
      else next.add(phaseId);
      return next;
    });
  };

  // Build zig-zag Workstation DAG: Phase Container -> GateNode -> DecisionNode -> Next Phase Container
  const {rfNodes, rfEdges} = useMemo(() => {
    const nodesOut: Node[] = [];
    const edgesOut: Edge[] = [];
    const govNodes = liveNodes.filter(
      n => n.kind === 'gate' || n.kind === 'decision',
    );

    let currentY = 26;
    let prevAnchorId: string | null = null;

    const edgeLabelProps = {
      label: 'logic',
      style: {stroke: '#6366f1', strokeWidth: 1.4, strokeDasharray: '4 3'},
      labelStyle: {
        fontSize: 10,
        fill: theme === 'dark' ? '#94a3b8' : '#64748b',
        fontFamily: "'JetBrains Mono', Consolas, monospace",
      },
      labelBgStyle: {
        fill: theme === 'dark' ? '#141518' : '#f8fafc',
        fillOpacity: 0.92,
      },
      labelBgPadding: [4, 2] as [number, number],
      markerEnd: {type: MarkerType.ArrowClosed, color: '#6366f1'},
    };

    phases.forEach((phase, pIdx) => {
      const pTasks = liveNodes.filter(
        n => n.parentPhaseId === phase.id && n.kind === 'task',
      );
      const isCollapsed = collapsedPhaseIds.has(phase.id);
      const rows = isCollapsed ? 0 : Math.ceil(Math.max(1, pTasks.length) / 4);
      const naturalHeight = 42 + (isCollapsed ? 0 : rows * 62 + 18);
      const estHeight = Math.max(166, naturalHeight);
      const x = pIdx % 2 === 0 ? 24 : 148;

      nodesOut.push({
        id: phase.id,
        type: 'phaseContainer',
        position: {x, y: currentY},
        data: {
          phase,
          tasks: pTasks,
          selectedNodeId,
          collapsed: isCollapsed,
          onSelectNode: (id: string) => setSelectedNodeId(id),
          onToggleCollapse: toggleCanvasPhase,
        },
      });

      if (prevAnchorId) {
        edgesOut.push({
          id: `e-${prevAnchorId}-${phase.id}`,
          source: prevAnchorId,
          target: phase.id,
          type: 'smoothstep',
          ...edgeLabelProps,
        });
      }

      // Attach matching GateNode & DecisionNode to the right of this Phase container with >=72px clearance
      const gateForPhase = govNodes.find(
        g =>
          g.kind === 'gate' &&
          (g.parentPhaseId === phase.id || g.code === `G${pIdx + 1}`),
      );
      const decForPhase = govNodes.find(
        d =>
          d.kind === 'decision' &&
          (d.parentPhaseId === phase.id || d.code === `D${pIdx + 1}`),
      );

      let tailId = phase.id;
      const sideX = x + 624;

      if (gateForPhase) {
        nodesOut.push({
          id: gateForPhase.id,
          type: 'govNode',
          position: {x: sideX, y: currentY + 4},
          data: {
            node: gateForPhase,
            selected: selectedNodeId === gateForPhase.id,
            onSelectNode: (id: string) => setSelectedNodeId(id),
          },
        });
        edgesOut.push({
          id: `e-${phase.id}-${gateForPhase.id}`,
          source: phase.id,
          sourceHandle: 'right',
          target: gateForPhase.id,
          targetHandle: 'left',
          type: 'smoothstep',
          ...edgeLabelProps,
        });
        tailId = gateForPhase.id;
      }

      if (decForPhase) {
        const decY = currentY + Math.max(106, estHeight - 54);
        nodesOut.push({
          id: decForPhase.id,
          type: 'govNode',
          position: {x: sideX, y: decY},
          data: {
            node: decForPhase,
            selected: selectedNodeId === decForPhase.id,
            onSelectNode: (id: string) => setSelectedNodeId(id),
          },
        });
        edgesOut.push({
          id: `e-${tailId}-${decForPhase.id}`,
          source: tailId,
          target: decForPhase.id,
          type: 'smoothstep',
          ...edgeLabelProps,
        });
        tailId = decForPhase.id;
      }

      prevAnchorId = tailId;
      currentY += estHeight + 68;
    });

    return {rfNodes: nodesOut, rfEdges: edgesOut};
  }, [phases, liveNodes, collapsedPhaseIds, selectedNodeId, theme]);

  const executorBrand = normalizeVendorBrand(
    graph.executor.modelLabel || graph.executor.kernelId || 'pi',
  );

  return (
    <section
      className="pnt-workstation"
      data-testid="phase-nested-workstation"
      data-theme={theme}
    >
      <header className="pnt-header">
        <div className="pnt-header-left">
          <span className="pnt-title-pill" title={sessionTitle}>
            {clampVisualName(sessionTitle)}
          </span>
          <span className="pnt-tier-badge">
            {phases.length} Phases · {allSubtasks.length} Tasks
          </span>
          <span style={{display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: '#64748b'}}>
            <AgentBrandIcon kernelId={executorBrand} theme={theme} size={13} />
            <span>{graph.executor.modelLabel}</span>
          </span>
        </div>

        <div style={{display: 'flex', alignItems: 'center', gap: 12}}>
          <div className="pnt-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'task_details'}
              className={`pnt-tab ${tab === 'task_details' ? 'is-active' : ''}`}
              onClick={() => setTab('task_details')}
            >
              Task Details
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'activity'}
              className={`pnt-tab ${tab === 'activity' ? 'is-active' : ''}`}
              onClick={() => setTab('activity')}
            >
              Activity
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'twin_graph'}
              className={`pnt-tab ${tab === 'twin_graph' ? 'is-active' : ''}`}
              onClick={() => setTab('twin_graph')}
            >
              Twin Graph
            </button>
          </div>

          {onOpenFullTwinGraph ? (
            <button
              type="button"
              className="mp-toolbar-button"
              title={t(language, '全屏打开检查点工作台', 'Fullscreen Workstation')}
              onClick={onOpenFullTwinGraph}
            >
              <CdsIcon name="ArrowsOut" size="xs" />
            </button>
          ) : null}
        </div>
      </header>

      <div className="pnt-body">
        <aside className="pnt-sidebar" data-testid="pnt-phase-sidebar">
          <div className="pnt-progress-box">
            <div className="pnt-progress-row">
              <span>Progress</span>
              <span className="pnt-progress-pct">{progressPct}%</span>
            </div>
            <div className="pnt-progress-track">
              <div
                className="pnt-progress-fill"
                style={{width: `${progressPct}%`}}
              />
            </div>
            <div className="pnt-progress-sub">
              {passedTasks} / {allSubtasks.length} tasks
            </div>
          </div>

          <div className="pnt-phase-list">
            {phases.map((phase, idx) => {
              const pTasks = liveNodes.filter(
                n => n.parentPhaseId === phase.id && n.kind === 'task',
              );
              const done = pTasks.filter(n => n.status === 'passed').length;
              const pct =
                pTasks.length > 0 ? Math.round((done / pTasks.length) * 100) : 0;
              const isOpen = expandedSidebarPhases.has(phase.id);
              return (
                <div key={phase.id} className="pnt-phase-group">
                  <button
                    type="button"
                    className="pnt-phase-toggle"
                    onClick={() => toggleSidebarPhase(phase.id)}
                  >
                    <span>
                      {isOpen ? '▾' : '▸'} Phase {idx + 1}
                    </span>
                    <span
                      className={`pnt-phase-count ${done === 0 ? 'is-pending' : ''}`}
                    >
                      {done}/{pTasks.length} ({pct}%)
                    </span>
                  </button>

                  {isOpen ? (
                    <div className="pnt-task-cards">
                      {pTasks.map(tk => (
                        <button
                          key={tk.id}
                          type="button"
                          className={`pnt-task-item ${selectedNode?.id === tk.id ? 'is-selected' : ''}`}
                          onClick={() => {
                            setSelectedNodeId(tk.id);
                          }}
                        >
                          <div className="pnt-task-row1" title={tk.title}>
                            <span className={`pnt-dot is-${tk.status}`} />
                            <span>
                              Task {tk.code.replace(/^T/i, '')}:{' '}
                              {clampVisualName(tk.title, 18)}
                            </span>
                          </div>
                          <div className="pnt-task-code">{tk.code}</div>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </aside>

        <div className="pnt-stage">
          {tab === 'twin_graph' ? (
            <>
              <div className="pnt-canvas-banner">
                Twin Graph (Phase 容器 + Task 嵌套)
              </div>
              <ReactFlow
                nodes={rfNodes}
                edges={rfEdges}
                nodeTypes={NODE_TYPES}
                fitView
                fitViewOptions={{padding: 0.14}}
                minZoom={0.35}
                maxZoom={1.6}
                proOptions={{hideAttribution: true}}
              >
                <Background
                  gap={22}
                  size={1}
                  color={theme === 'dark' ? 'rgba(255, 255, 255, 0.08)' : '#cbd5e1'}
                />
                <Controls position="bottom-left" showInteractive={true} />
                <Panel position="bottom-right">
                  <div className="pnt-legend">
                    <span>
                      <i className="pnt-legend-box" />
                      Phase 容器
                    </span>
                    <span>
                      <i
                        className="pnt-dot is-passed"
                        style={{display: 'inline-block', marginRight: 4}}
                      />
                      Completed
                    </span>
                    <span>
                      <i
                        className="pnt-dot is-active"
                        style={{display: 'inline-block', marginRight: 4}}
                      />
                      In Progress
                    </span>
                    <span>
                      <i
                        className="pnt-dot"
                        style={{display: 'inline-block', marginRight: 4}}
                      />
                      Pending
                    </span>
                  </div>
                </Panel>
              </ReactFlow>
            </>
          ) : tab === 'task_details' && selectedNode ? (
            <div className="pnt-detail-pane" data-testid="pnt-task-details">
              <div style={{fontSize: 11.5, color: '#64748b', fontFamily: 'monospace'}}>
                {selectedNode.code} · {selectedNode.kind.toUpperCase()} ·{' '}
                {selectedNode.status}
              </div>
              <h2 style={{margin: '6px 0 8px', fontSize: 17}}>
                {selectedNode.title}
              </h2>
              <p style={{margin: 0, fontSize: 13, lineHeight: 1.6, color: '#475569'}}>
                {selectedNode.description}
              </p>

              <div className="pnt-detail-grid">
                <div className="pnt-detail-key">授权写域文件</div>
                <div style={{fontFamily: 'monospace', fontSize: 12}}>
                  {selectedNode.fileScope.length > 0
                    ? selectedNode.fileScope.join(', ')
                    : '只读契约 / 门禁检查'}
                </div>

                <div className="pnt-detail-key">输入契约</div>
                <div>{selectedNode.inputContract}</div>

                <div className="pnt-detail-key">产出契约</div>
                <div>{selectedNode.outputContract}</div>

                <div className="pnt-detail-key">验收门禁断言</div>
                <div>
                  {selectedNode.acceptanceChecks.map((chk, idx) => (
                    <div key={idx} style={{fontFamily: 'monospace', fontSize: 12}}>
                      ✓ {chk}
                    </div>
                  ))}
                </div>

                {selectedNode.checkpointHash ? (
                  <>
                    <div className="pnt-detail-key">Git 检查点快照</div>
                    <div style={{fontFamily: 'monospace', fontSize: 12}}>
                      {selectedNode.checkpointHash}
                    </div>
                  </>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="pnt-detail-pane">
              <h2 style={{margin: '0 0 12px', fontSize: 16}}>
                检查点与门禁推进流水
              </h2>
              {liveNodes.map(n => (
                <div
                  key={n.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    padding: '7px 0',
                    borderBottom: '1px solid rgba(128,128,128,0.12)',
                    fontSize: 12.5,
                  }}
                >
                  <span>
                    <strong style={{fontFamily: 'monospace', marginRight: 8}}>
                      {n.code}
                    </strong>
                    {clampVisualName(n.title, 26)}
                  </span>
                  <span style={{color: n.status === 'passed' ? '#16a34a' : '#64748b', fontFamily: 'monospace'}}>
                    {n.status}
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
