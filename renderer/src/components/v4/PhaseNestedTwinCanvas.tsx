import {
  Background,
  Controls,
  Handle,
  MarkerType,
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
import type {UnifiedThreadProjection} from '../../api/v4-types.ts';
import {BotAvatar} from './bots/BotAvatar.tsx';
import {resolveBotVisual} from './bots/resolveBotIdentity.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './phase-nested-twin.css';

interface PhaseContainerData extends Record<string, unknown> {
  readonly phase: TwinCheckpointNode;
  readonly phaseIndex: number;
  readonly tasks: readonly TwinCheckpointNode[];
  readonly selectedNodeId: string | null;
  readonly collapsed: boolean;
  readonly language: StudioLang;
  readonly onSelectNode: (id: string) => void;
  readonly onToggleCollapse: (phaseId: string) => void;
}

interface FlowGovNodeData extends Record<string, unknown> {
  readonly node: TwinCheckpointNode;
  readonly selected: boolean;
  readonly language: StudioLang;
  readonly onSelectNode: (id: string) => void;
}

const PHASE_DEFAULT_BOTS = [
  'architect-lead',
  'core-builder',
  'core-builder',
  'independent-critic',
  'qa-visual-verifier',
] as const;

function PhaseStageContainerView({
  data,
}: NodeProps<Node<PhaseContainerData, 'phaseContainer'>>): ReactElement {
  const {
    phase,
    phaseIndex,
    tasks,
    selectedNodeId,
    collapsed,
    language,
    onSelectNode,
    onToggleCollapse,
  } = data;
  const doneCount = tasks.filter(tk => tk.status === 'passed').length;
  const isSelected = selectedNodeId === phase.id;
  const isActive =
    phase.status === 'active' || tasks.some(tk => tk.status === 'active');
  const botId =
    phase.confirmedBy ||
    PHASE_DEFAULT_BOTS[phaseIndex % PHASE_DEFAULT_BOTS.length]!;
  const botVis = resolveBotVisual(botId);

  return (
    <div
      className={`hflow-phase-box ${isActive ? 'is-active' : ''} ${doneCount === tasks.length && tasks.length > 0 ? 'is-done' : ''} ${isSelected ? 'is-selected' : ''}`}
      data-testid={`phase-container-${phase.code}`}
      onClick={() => onSelectNode(phase.id)}
    >
      <Handle type="target" position={Position.Top} />
      <Handle type="source" position={Position.Bottom} />
      <Handle type="source" id="right" position={Position.Right} />

      <div className="hflow-phase-head">
        <div className="hflow-phase-head-left">
          {botVis ? (
            <BotAvatar
              avatar={botVis.avatar}
              avatarColor={botVis.avatarColor}
              avatarOutfit={botVis.avatarOutfit}
              name={language === 'zh-CN' ? botVis.nameZh : botVis.nameEn}
              size={18}
              rounded="circle"
            />
          ) : null}
          <span className="hflow-phase-index">P{phaseIndex + 1}</span>
          <strong className="hflow-phase-title" title={phase.title}>
            {clampVisualName(phase.title)}
          </strong>
        </div>
        <button
          type="button"
          className="hflow-phase-fold-btn"
          onClick={e => {
            e.stopPropagation();
            onToggleCollapse(phase.id);
          }}
        >
          <span>
            {doneCount}/{tasks.length}
          </span>
          <CdsIcon name={collapsed ? 'CaretRight' : 'CaretDown'} size="xs" />
        </button>
      </div>

      {!collapsed && tasks.length > 0 ? (
        <div className="hflow-subtask-grid">
          {tasks.map(task => {
            const cellSelected = selectedNodeId === task.id;
            const stateLabel =
              task.status === 'passed'
                ? t(language, '已完成', 'Done')
                : task.status === 'active'
                  ? t(language, '执行中', 'Running')
                  : task.status === 'failed'
                    ? t(language, '受阻', 'Blocked')
                    : t(language, '待执行', 'Pending');
            return (
              <button
                key={task.id}
                type="button"
                className={`hflow-subtask-card status-${task.status} ${cellSelected ? 'is-selected' : ''}`}
                data-testid={`nested-task-${task.code}`}
                title={`${task.code} · ${task.title}\n${task.description}`}
                onClick={e => {
                  e.stopPropagation();
                  onSelectNode(task.id);
                }}
              >
                <div className="hflow-subtask-top">
                  <span className="hflow-subtask-code">
                    <i className={`hflow-dot is-${task.status}`} />
                    {task.code.replace(/^T/i, '')}
                  </span>
                  <span className={`hflow-subtask-state is-${task.status}`}>
                    {stateLabel}
                  </span>
                </div>
                <div className="hflow-subtask-title">
                  {clampVisualName(task.title, 20)}
                </div>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function FlowGovCardView({
  data,
}: NodeProps<Node<FlowGovNodeData, 'govNode'>>): ReactElement {
  const {node, selected, language, onSelectNode} = data;
  const isDecision = node.kind === 'decision';
  const criticVis = resolveBotVisual(
    isDecision ? 'independent-critic' : 'qa-visual-verifier',
  );
  return (
    <div
      className={`hflow-gov-card ${isDecision ? 'is-decision' : 'is-gate'} ${selected ? 'is-selected' : ''}`}
      data-testid={`gov-node-${node.code}`}
      onClick={() => onSelectNode(node.id)}
    >
      <Handle type="target" position={Position.Top} />
      <Handle type="target" id="left" position={Position.Left} />
      <Handle type="source" position={Position.Bottom} />
      <div className="hflow-gov-top">
        {criticVis ? (
          <BotAvatar
            avatar={criticVis.avatar}
            avatarColor={criticVis.avatarColor}
            avatarOutfit={criticVis.avatarOutfit}
            name={criticVis.nameZh}
            size={15}
            rounded="circle"
          />
        ) : null}
        <span className="hflow-gov-badge">
          {isDecision
            ? t(language, '架构与变更裁决', 'Decision')
            : t(language, '门禁实测校验', 'Verify Gate')}
        </span>
      </div>
      <div className="hflow-gov-title" title={node.title}>
        {clampVisualName(node.title)}
      </div>
    </div>
  );
}

const NODE_TYPES = {
  phaseContainer: PhaseStageContainerView,
  govNode: FlowGovCardView,
};

export interface PhaseNestedTwinCanvasProps {
  readonly graph: TwinWorkflowGraph;
  readonly sessionTitle: string;
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly consistencyStatus?: {
    readonly ok: boolean;
    readonly staleCount: number;
    readonly summary: string;
  } | null;
  readonly theme: 'light' | 'dark';
  readonly language: StudioLang;
  readonly busy?: boolean;
  readonly onSelectLiveThread?: (thread: UnifiedThreadProjection) => void;
  readonly onRollbackCheckpoint?: (checkpointId: string) => Promise<void>;
  readonly onOpenDocs?: () => void;
  readonly onOpenFullTwinGraph?: () => void;
}

export function PhaseNestedTwinCanvas({
  graph,
  sessionTitle,
  liveThreads = [],
  consistencyStatus = null,
  theme,
  language,
  busy = false,
  onSelectLiveThread,
  onRollbackCheckpoint,
  onOpenDocs,
  onOpenFullTwinGraph,
}: PhaseNestedTwinCanvasProps): ReactElement {
  const [collapsedPhaseIds, setCollapsedPhaseIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [phaseFilter, setPhaseFilter] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'input' | 'output' | 'diff'>(
    'output',
  );
  const [logsCollapsed, setLogsCollapsed] = useState(false);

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

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    () =>
      allSubtasks.find(tk => tk.status === 'active')?.id ??
      allSubtasks[0]?.id ??
      phases[0]?.id ??
      null,
  );

  const passedTasks = allSubtasks.filter(n => n.status === 'passed').length;
  const progressPct = Math.round(
    (passedTasks / Math.max(1, allSubtasks.length)) * 100,
  );

  const selectedNode =
    liveNodes.find(n => n.id === selectedNodeId) ??
    allSubtasks[0] ??
    phases[0] ??
    null;

  // Match selected node to a real worker Bot thread so clicking "打开对话 ›" jumps straight to the Bot thread!
  const matchedThread = useMemo(() => {
    if (!selectedNode || liveThreads.length === 0) return null;
    if (selectedNode.kind === 'decision') {
      return (
        liveThreads.find(th => th.botId === 'independent-critic') ??
        liveThreads[0] ??
        null
      );
    }
    if (selectedNode.kind === 'gate') {
      return (
        liveThreads.find(
          th =>
            th.botId === 'qa-visual-verifier' || th.botId === 'core-builder',
        ) ??
        liveThreads[0] ??
        null
      );
    }
    const pIdx = phases.findIndex(
      p => p.id === selectedNode.id || p.id === selectedNode.parentPhaseId,
    );
    if (pIdx === 0) {
      return (
        liveThreads.find(th => th.botId === 'architect-lead') ??
        liveThreads[0] ??
        null
      );
    }
    return (
      liveThreads.find(th => th.botId === 'core-builder') ??
      liveThreads.at(-1) ??
      null
    );
  }, [selectedNode, liveThreads, phases]);

  const toggleCanvasPhase = (phaseId: string): void => {
    setCollapsedPhaseIds(prev => {
      const next = new Set(prev);
      if (next.has(phaseId)) next.delete(phaseId);
      else next.add(phaseId);
      return next;
    });
  };

  const visiblePhases = useMemo(
    () => (phaseFilter ? phases.filter(p => p.id === phaseFilter) : phases),
    [phases, phaseFilter],
  );

  const {rfNodes, rfEdges} = useMemo(() => {
    const nodesOut: Node[] = [];
    const edgesOut: Edge[] = [];
    const govNodes = liveNodes.filter(
      n => n.kind === 'gate' || n.kind === 'decision',
    );

    const edgeStyleProps = {
      style: {
        stroke: theme === 'dark' ? '#60a5fa' : '#3b82f6',
        strokeWidth: 1.6,
      },
      labelStyle: {
        fill: theme === 'dark' ? '#93c5fd' : '#475569',
        fontSize: 10.5,
        fontWeight: 500,
      },
      labelBgStyle: {
        fill: theme === 'dark' ? '#17191e' : '#ffffff',
        fillOpacity: 0.92,
      },
      labelBgPadding: [4, 2] as [number, number],
      labelBgBorderRadius: 4,
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 14,
        height: 14,
        color: theme === 'dark' ? '#60a5fa' : '#3b82f6',
      },
    };

    let currentY = 24;
    let prevAnchorId: string | null = null;

    visiblePhases.forEach(phase => {
      const pIdx = phases.findIndex(p => p.id === phase.id);
      const pTasks = liveNodes.filter(
        n => n.parentPhaseId === phase.id && n.kind === 'task',
      );
      const isCollapsed = collapsedPhaseIds.has(phase.id);
      const rows = isCollapsed ? 0 : Math.ceil(Math.max(1, pTasks.length) / 4);
      const naturalHeight = 56 + (isCollapsed ? 0 : rows * 66 + 20);
      const estHeight = Math.max(176, naturalHeight);
      const x = 28;

      nodesOut.push({
        id: phase.id,
        type: 'phaseContainer',
        position: {x, y: currentY},
        data: {
          phase,
          phaseIndex: pIdx,
          tasks: pTasks,
          selectedNodeId,
          collapsed: isCollapsed,
          language,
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
          label: t(language, '推进', 'Next'),
          ...edgeStyleProps,
        });
      }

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
      const sideX = x + 628;

      if (gateForPhase) {
        nodesOut.push({
          id: gateForPhase.id,
          type: 'govNode',
          position: {x: sideX, y: currentY + 6},
          data: {
            node: gateForPhase,
            selected: selectedNodeId === gateForPhase.id,
            language,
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
          label: t(language, '门禁', 'Gate'),
          ...edgeStyleProps,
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
            language,
            onSelectNode: (id: string) => setSelectedNodeId(id),
          },
        });
        edgesOut.push({
          id: `e-${tailId}-${decForPhase.id}`,
          source: tailId,
          target: decForPhase.id,
          type: 'smoothstep',
          label: t(language, '裁决', 'Review'),
          ...edgeStyleProps,
        });
        tailId = decForPhase.id;
      }

      prevAnchorId = phase.id;
      currentY += estHeight + 56;
    });

    return {rfNodes: nodesOut, rfEdges: edgesOut};
  }, [
    visiblePhases,
    phases,
    liveNodes,
    collapsedPhaseIds,
    selectedNodeId,
    language,
    theme,
  ]);

  return (
    <div
      className="eflow-root hflow-native"
      data-testid="phase-nested-workstation"
      data-theme={theme}
    >
      {/* Native Harnessless Flow Top Bar */}
      <div className="eflow-topbar">
        <div className="eflow-crumb-pill" data-testid="flow-level-breadcrumb">
          <button
            type="button"
            className={`eflow-crumb-item ${phaseFilter === null ? 'is-current' : ''}`}
            onClick={() => setPhaseFilter(null)}
          >
            <CdsIcon name="Tasks" size="xs" />
            <span>{clampVisualName(sessionTitle)}</span>
          </button>
          <span className="eflow-crumb-sep">·</span>
          <span className="hflow-progress-inline">
            {passedTasks}/{allSubtasks.length} ({progressPct}%)
          </span>
        </div>

        <div className="eflow-topbar-right">
          <div className="hflow-phase-chips">
            {phases.map((p, idx) => (
              <button
                key={p.id}
                type="button"
                className={`hflow-phase-chip ${phaseFilter === p.id ? 'is-active' : ''}`}
                onClick={() =>
                  setPhaseFilter(cur => (cur === p.id ? null : p.id))
                }
                title={p.title}
              >
                P{idx + 1}
              </button>
            ))}
          </div>

          {consistencyStatus ? (
            <button
              type="button"
              className={`eflow-badge ${consistencyStatus.ok ? 'is-ok' : 'is-warn'}`}
              onClick={onOpenDocs}
              title={consistencyStatus.summary}
            >
              <span className="eflow-badge-dot" />
              <span>
                {consistencyStatus.ok
                  ? t(language, '规格一致', 'Specs synced')
                  : t(
                      language,
                      `${consistencyStatus.staleCount} 处失步`,
                      `${consistencyStatus.staleCount} stale`,
                    )}
              </span>
            </button>
          ) : null}

          {onOpenFullTwinGraph ? (
            <button
              type="button"
              className="eflow-top-btn"
              title={t(language, '全屏打开检查点双生拓扑', 'Fullscreen Twin Graph')}
              onClick={onOpenFullTwinGraph}
            >
              <CdsIcon name="GitBranch" size="xs" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Native Harnessless Flow Dot-Grid Viewport with Decomposed Phase + x.x.x Tasks */}
      <div className="eflow-viewport" style={{minHeight: 0, flex: 1}}>
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={NODE_TYPES}
          fitView
          fitViewOptions={{padding: 0.14}}
          minZoom={0.32}
          maxZoom={1.6}
          proOptions={{hideAttribution: true}}
        >
          <Background
            gap={22}
            size={1}
            color={theme === 'dark' ? 'rgba(255, 255, 255, 0.08)' : '#cbd5e1'}
          />
          <Controls position="bottom-left" showInteractive={false} />
        </ReactFlow>
      </div>

      {/* Native Harnessless Flow Bottom Inspector: Phase/Task Logs + Input/Output/Diff */}
      <div
        className={`eflow-inspector ${logsCollapsed ? 'is-collapsed' : ''}`}
        data-testid="flow-bottom-inspector"
      >
        <div className="eflow-inspector-left">
          <div className="eflow-inspector-head">
            <button
              type="button"
              className="eflow-logs-toggle"
              onClick={() => setLogsCollapsed(prev => !prev)}
            >
              <CdsIcon
                name={logsCollapsed ? 'CaretRight' : 'CaretDown'}
                size="xs"
              />
              <span>{t(language, '阶段与子任务分解', 'Phases & Tasks')}</span>
            </button>
            <span className="eflow-live-pill">
              {passedTasks}/{allSubtasks.length}
            </span>
          </div>

          {!logsCollapsed ? (
            <div className="eflow-logs-list">
              {phases.map((phase, pIdx) => {
                const pTasks = allSubtasks.filter(
                  tk => tk.parentPhaseId === phase.id,
                );
                return (
                  <div key={phase.id} className="eflow-log-group">
                    <span className="eflow-stage-pill is-inline tone-generate">
                      Phase {pIdx + 1} · {clampVisualName(phase.title, 18)}
                    </span>
                    {pTasks.map(tk => (
                      <button
                        key={tk.id}
                        type="button"
                        className={`eflow-log-row ${tk.id === selectedNode?.id ? 'is-selected' : ''}`}
                        onClick={() => setSelectedNodeId(tk.id)}
                      >
                        <span className={`hflow-dot is-${tk.status}`} />
                        <span className="eflow-log-title">
                          {tk.code.replace(/^T/i, '')} ·{' '}
                          {clampVisualName(tk.title, 18)}
                        </span>
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        {!logsCollapsed && selectedNode ? (
          <div className="eflow-inspector-right">
            <div className="eflow-inspector-head">
              <div className="eflow-io-title">
                <strong>
                  {selectedNode.code.replace(/^T/i, '')} ·{' '}
                  {clampVisualName(selectedNode.title)}
                </strong>
                {matchedThread && onSelectLiveThread ? (
                  <button
                    type="button"
                    className="eflow-io-link-btn"
                    onClick={() => onSelectLiveThread(matchedThread)}
                  >
                    {t(language, '打开对话 ›', 'Open thread ›')}
                  </button>
                ) : null}
                {selectedNode.checkpointHash && onRollbackCheckpoint ? (
                  <button
                    type="button"
                    className="eflow-io-link-btn"
                    disabled={busy}
                    onClick={() => void onRollbackCheckpoint(selectedNode.id)}
                  >
                    {t(language, '回退到此检查点', 'Rollback')}
                  </button>
                ) : null}
              </div>

              <div className="eflow-io-tabs" role="tablist">
                {(['input', 'output', 'diff'] as const).map(tabKey => (
                  <button
                    key={tabKey}
                    type="button"
                    role="tab"
                    aria-selected={inspectorTab === tabKey}
                    className={`eflow-io-tab ${inspectorTab === tabKey ? 'is-active' : ''}`}
                    onClick={() => setInspectorTab(tabKey)}
                  >
                    {tabKey === 'input'
                      ? 'Input'
                      : tabKey === 'output'
                        ? 'Output'
                        : 'Diff'}
                  </button>
                ))}
              </div>
            </div>

            <div className="eflow-io-body" data-testid="flow-inspector-io">
              {inspectorTab === 'diff' ? (
                <pre className="eflow-diff-pre">
                  {selectedNode.checkpointHash
                    ? `checkpoint ${selectedNode.checkpointHash}\n` +
                      (selectedNode.fileScope.length > 0
                        ? selectedNode.fileScope.map(f => `M  ${f}`).join('\n')
                        : 'No scoped file changes')
                    : t(
                        language,
                        '该子任务尚未生成提交快照。',
                        'No checkpoint commit recorded yet.',
                      )}
                </pre>
              ) : (
                <table className="eflow-io-table">
                  <tbody>
                    {(inspectorTab === 'input'
                      ? [
                          {
                            key: t(language, '节点编码', 'Code'),
                            value: selectedNode.code,
                          },
                          {
                            key: t(language, '授权写域', 'File scope'),
                            value:
                              selectedNode.fileScope.join(', ') ||
                              t(language, '只读门禁检查', 'Read-only check'),
                          },
                          {
                            key: t(language, '任务说明', 'Spec'),
                            value: selectedNode.description,
                          },
                        ]
                      : [
                          {
                            key: t(language, '执行状态', 'Status'),
                            value: selectedNode.status,
                          },
                          {
                            key: t(language, '门禁与回执', 'Verification'),
                            value:
                              selectedNode.outputContract ||
                              selectedNode.description,
                          },
                          {
                            key: t(language, '执行线程', 'Worker Bot'),
                            value: matchedThread
                              ? `${matchedThread.title} (${matchedThread.modelLabel})`
                              : graph.executor.modelLabel,
                          },
                        ]
                    ).map(row => (
                      <tr key={row.key}>
                        <td className="eflow-io-key">{row.key}</td>
                        <td className="eflow-io-val">{row.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
