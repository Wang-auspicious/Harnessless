import {
  BaseEdge,
  Controls,
  Handle,
  MarkerType,
  Position,
  Panel,
  ReactFlow,
  ViewportPortal,
  useReactFlow,
  useStore,
  useViewport,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {useEffect, useMemo} from 'react';
import type {
  TwinCheckpointEdge,
  TwinCheckpointNode,
  TwinWorkflowGraph,
} from '../../../../src/shared/twin-checkpoint-types.ts';
import type {TaskDecompositionPlan} from '../../api/v4-types.ts';
import {
  AgentBrandIcon,
  normalizeVendorBrand,
  vendorDisplayName,
} from './AgentAvatar.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import {
  twinGraphLayout,
  type Box,
  type Orientation,
} from './twinGraphLayout.ts';

import {CdsIcon} from './CdsIcon.tsx';
import './twin-workstation.css';

const NODE_SEMANTICS = {
  start: ['PlayCircle', '起点', 'Start'],
  phase: ['FolderOpen', '阶段', 'Phase'],
  task: ['CheckSquare', '任务', 'Task'],
  gate: ['LockShield', '门禁', 'Gate'],
  decision: ['Warning', '决策', 'Decision'],
  checkpoint: ['Flag', '检查点', 'Checkpoint'],
  restore: ['History', '恢复', 'Restore'],
  archive: ['Archive', '归档', 'Archive'],
} as const;
type Drawing = ReturnType<typeof twinGraphLayout>;
type Card = Node<
  {
    node: TwinCheckpointNode;
    stages: TwinCheckpointNode[];
    orientation: Orientation;
    vendor: string;
    language: StudioLang;
    theme: 'dark' | 'light';
    selected: boolean;
    history: boolean;
    onToggle: (id: string) => void;
  },
  'checkpoint'
>;
function CheckpointCard({data}: NodeProps<Card>) {
  const {node, stages, orientation, history, language, theme} = data;
  const horizontal = orientation === 'horizontal';
  const phase = node.kind === 'phase' && !history;
  const brand = normalizeVendorBrand(data.vendor);
  const passed = stages.filter(n => n.status === 'passed').length;
  const side = horizontal ? Position.Right : Position.Bottom;
  const mirror = horizontal ? Position.Top : Position.Left;
  const timing = stages
    .filter(n => n.confirmedBy && n.status === 'passed')
    .map(n => Date.parse(n.updatedAt))
    .filter(Number.isFinite);
  const elapsed =
    timing.length > 1
      ? Math.round((Math.max(...timing) - Math.min(...timing)) / 1000)
      : null;
  const state = {
    active: t(language, '执行中', 'Active'),
    passed: t(language, '已封板', 'Passed'),
    pending: t(language, '待执行', 'Pending'),
    awaiting_human: t(language, '待拍板', 'Needs you'),
    failed: t(language, '失败', 'Failed'),
    ghost: 'Ghost',
    rolled_back: t(language, '已回退', 'Rewound'),
  }[node.status];
  const [icon, zhKind, enKind] = NODE_SEMANTICS[node.kind];
  const kind =
    history && node.status === 'ghost' ? 'Ghost' : t(language, zhKind, enKind);
  return (
    <div
      className={`twg-dag-card is-${node.status} ${phase ? 'is-phase' : ''} ${data.selected ? 'is-selected' : ''}`}
      data-track={history ? 'history' : 'main'}
      data-kind={node.kind}
      data-testid={`twin-${node.status === 'ghost' ? 'ghost' : 'node'}-${node.code}`}
    >
      <Handle
        type="target"
        id="in"
        position={horizontal ? Position.Left : Position.Top}
      />
      <Handle
        type="source"
        id="out"
        position={horizontal ? Position.Right : Position.Bottom}
      />
      <Handle
        type="target"
        id="history-in"
        position={history ? mirror : side}
      />
      <Handle
        type="source"
        id="history-out"
        position={history ? mirror : side}
      />
      <div className="twg-dag-meta">
        <span className="twg-kind">
          <CdsIcon name={node.status === 'ghost' ? 'Copy' : icon} size="xs" />
          {kind}
          <code>{node.code}</code>
        </span>
        {phase ? (
          <button
            className="nodrag nopan"
            type="button"
            aria-expanded={!node.collapsed}
            aria-label={t(
              language,
              '展开或折叠阶段',
              'Expand or collapse phase',
            )}
            onClick={event => {
              event.stopPropagation();
              data.onToggle(node.id);
            }}
          >
            {passed}/{stages.length} {node.collapsed ? '▸' : '▾'}
          </button>
        ) : (
          <span className="twg-state">
            <i />
            {state}
          </span>
        )}
      </div>
      <div className="twg-dag-title" title={node.title}>
        {node.kind === 'task' && (
          <AgentBrandIcon kernelId={brand} theme={theme} size={16} />
        )}
        <strong>{node.title}</strong>
      </div>
      {phase && (
        <>
          <div className="twg-dag-telemetry">
            <span>
              <AgentBrandIcon kernelId={brand} theme={theme} size={12} />{' '}
              {vendorDisplayName(brand)}
            </span>
            <span
              title={t(
                language,
                '已确认切片的首末时间差',
                'Time between first and last confirmed slice',
              )}
            >
              {[
                elapsed !== null ? elapsed + 's' : null,
                node.contextBudgetPct
                  ? 'ctx ' + node.contextBudgetPct + '%'
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          <progress value={passed} max={Math.max(stages.length, 1)} />
        </>
      )}
    </div>
  );
}
const nodeTypes = {checkpoint: CheckpointCard};
type Link = Edge<
  {kind: TwinCheckpointEdge['kind']; horizontal: boolean; corridor: number},
  'orthogonal'
>;
function OrthogonalEdge({
  id,
  sourcePosition,
  targetPosition,
  sourceX,
  sourceY,
  targetX,
  targetY,
  markerEnd,
  style,
  data,
}: EdgeProps<Link>) {
  if (!data) return null;
  const history = data.kind === 'rollback' || data.kind === 'ghost_branch';
  const throughX = history ? !data.horizontal : data.horizontal;
  const bend = history
    ? data.corridor
    : throughX
      ? (sourceX + targetX) / 2
      : (sourceY + targetY) / 2;
  let path = throughX
    ? `M ${sourceX} ${sourceY} H ${bend} V ${targetY} H ${targetX}`
    : `M ${sourceX} ${sourceY} V ${bend} H ${targetX} V ${targetY}`;
  if (history) {
    // Leave a parallel worker through the inter-rank gutter before crossing to history.
    const fromMain =
      sourcePosition === (data.horizontal ? Position.Right : Position.Bottom);
    const toMain =
      targetPosition === (data.horizontal ? Position.Right : Position.Bottom);
    if (data.horizontal) {
      const entry = fromMain ? sourceX + 18 : sourceX;
      const exit = toMain ? targetX + 18 : targetX;
      path = `M ${sourceX} ${sourceY} H ${entry} V ${bend} H ${exit} V ${targetY} H ${targetX}`;
    } else {
      const entry = fromMain ? sourceY + 18 : sourceY;
      const exit = toMain ? targetY + 18 : targetY;
      path = `M ${sourceX} ${sourceY} V ${entry} H ${bend} V ${exit} H ${targetX} V ${targetY}`;
    }
  }
  return (
    <g data-twin-edge={data.kind}>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />
    </g>
  );
}
const edgeTypes = {orthogonal: OrthogonalEdge};
const gap = (a: Box, b: Box) =>
  Math.hypot(
    Math.max(0, b.x - a.x - a.width, a.x - b.x - b.width),
    Math.max(0, b.y - a.y - a.height, a.y - b.y - b.height),
  );

const LABEL_OFFSETS = [
  0, 18, -18, 38, -38, 60, -60, 86, -86, 112, -112, 146, -146,
]
  .flatMap(along =>
    [0, 18, -18, 36, -36].map(across => [along, across] as const),
  )
  .sort(([ax, ay], [bx, by]) => Math.hypot(ax, ay) - Math.hypot(bx, by));

function CanvasDetails({
  drawing,
  orientation,
  language,
  selectedId,
  reading,
  onReadingChange,
}: {
  reading: boolean;
  onReadingChange: (value: boolean) => void;
  selectedId: string | null;
  drawing: Drawing;
  orientation: Orientation;
  language: StudioLang;
}) {
  const {fitBounds, setCenter, viewportInitialized} = useReactFlow();

  const focus = reading
    ? drawing.placed.find(item => item.node.id === selectedId)
    : undefined;
  const width = useStore(state => state.width);
  const height = useStore(state => state.height);
  const {x, y, zoom} = useViewport();
  useEffect(() => {
    if (!viewportInitialized || !width || !height) return;
    const frame = requestAnimationFrame(() => {
      if (focus) {
        const group = drawing.phaseBoxes.find(
          box => box.id === (focus.node.parentPhaseId ?? focus.node.id),
        );
        const groupZoom = group
          ? Math.min((width - 48) / group.width, (height - 110) / group.height)
          : 1.1;
        const zoom = Math.max(1, Math.min(1.16, groupZoom));
        const fitsGroup =
          group &&
          group.width * zoom <= width - 32 &&
          group.height * zoom <= height - 70;
        const centerX = fitsGroup
          ? group.x + group.width / 2
          : focus.x + focus.width / 2;
        const centerY = fitsGroup
          ? group.y + Math.max(group.height / 2, (height / 2 - 59) / zoom)
          : focus.y + focus.height / 2;
        void setCenter(centerX, centerY, {zoom, duration: 200});
        return;
      }
      if (!drawing.placed.length) return;
      const left = Math.min(...drawing.placed.map(node => node.x));
      const top = Math.min(...drawing.placed.map(node => node.y));
      const right = Math.max(
        ...drawing.placed.map(node => node.x + node.width),
      );
      const bottom = Math.max(
        ...drawing.placed.map(node => node.y + node.height),
      );
      void fitBounds(
        {x: left, y: top, width: right - left, height: bottom - top},
        {
          padding: 0.16,
          duration: 200,
        },
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [
    viewportInitialized,
    width,
    height,
    drawing,
    focus,
    setCenter,
    fitBounds,
  ]);
  const horizontal = orientation === 'horizontal';
  const history = drawing.placed.filter(p => p.history);
  const positions = new Map(drawing.placed.map(p => [p.node.id, p]));
  const occupied: Box[] = drawing.placed.map(p => ({
    x: x + p.x * zoom,
    y: y + p.y * zoom,
    width: p.width * zoom,
    height: p.height * zoom,
  }));
  const labels: (Box & {
    id: string;
    text: string;
    anchorX: number;
    anchorY: number;
  })[] = [];
  const dedup = new Set<string>();
  for (const e of drawing.edges) {
    if (
      e.kind === 'sequence' ||
      (e.kind === 'gate_pass' && positions.get(e.target)?.node.kind !== 'gate')
    )
      continue;
    const text =
      e.kind === 'gate_pass'
        ? t(language, '验收', 'Verify')
        : e.label || (e.kind === 'ghost_branch' ? 'Ghost' : 'Restore');
    const key = JSON.stringify([
      e.kind === 'ghost_branch' ? e.source : e.target,
      e.kind,
      text,
    ]);
    if (dedup.has(key)) continue;
    const a = positions.get(e.source),
      b = positions.get(e.target);
    if (!a || !b) continue;
    if (reading && (a.history || b.history)) {
      const historical = a.history ? a : b;
      const left = x + historical.x * zoom,
        top = y + historical.y * zoom;
      if (
        left >= width ||
        top >= height ||
        left + historical.width * zoom <= 0 ||
        top + historical.height * zoom <= 0
      )
        continue;
    }
    const historyLink = e.kind !== 'gate_pass';
    const cx =
      x +
      zoom *
        (historyLink && !horizontal
          ? drawing.lane - 54
          : horizontal && !historyLink
            ? (a.x + a.width + b.x) / 2
            : (a.x + a.width / 2 + b.x + b.width / 2) / 2);
    const cy =
      y +
      zoom *
        (historyLink && horizontal
          ? drawing.lane - 54
          : !horizontal && !historyLink
            ? (a.y + a.height + b.y) / 2
            : (a.y + a.height / 2 + b.y + b.height / 2) / 2);
    if (cx < 0 || cx > width || cy < 0 || cy > height) continue;
    const w = Math.max(
      38,
      Math.min(
        126,
        [...text].reduce(
          (sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 11 : 6.7),
          14,
        ),
      ),
    );
    for (const [along, across] of LABEL_OFFSETS) {
      const box = {
        x: cx - w / 2 + (horizontal ? across : along),
        y: cy - 9 + (horizontal ? along : across),
        width: w,
        height: 18,
      };
      if (
        box.x < 2 ||
        box.y < 2 ||
        box.x + w + 2 > width ||
        box.y + 20 > height ||
        occupied.some(n => gap(n, box) < 2) ||
        labels.some(l => gap(l, box) < 12.5)
      )
        continue;
      labels.push({...box, id: e.id, text, anchorX: cx, anchorY: cy});
      dedup.add(key);
      break;
    }
  }
  return (
    <>
      <Panel position="top-left">
        <button
          type="button"
          className="cds-btn is-sm"
          data-testid="twin-reading-toggle"
          disabled={
            !reading && !drawing.placed.some(p => p.node.id === selectedId)
          }
          aria-pressed={reading}
          onClick={() => onReadingChange(!reading)}
        >
          {reading
            ? t(language, '查看完整拓扑', 'Full graph')
            : t(language, '聚焦当前阶段', 'Focus phase')}
        </button>
      </Panel>
      <ViewportPortal>
        {drawing.phaseBoxes.map(b => (
          <div
            key={b.id}
            aria-hidden
            className="twg-phase-boundary"
            data-focused={drawing.placed.some(
              item =>
                item.node.id === selectedId &&
                (item.node.parentPhaseId === b.id || item.node.id === b.id),
            )}
            style={{left: b.x, top: b.y, width: b.width, height: b.height}}
          />
        ))}
        {history.length > 0 && (
          <div
            className="twg-history-track"
            style={
              horizontal
                ? {
                    left: history[0]!.x - 14,
                    top: drawing.lane - 24,
                    width:
                      history.at(-1)!.x +
                      history.at(-1)!.width -
                      history[0]!.x +
                      28,
                    height: 102,
                  }
                : {
                    left: drawing.lane - 14,
                    top: history[0]!.y - 24,
                    width: 254,
                    height:
                      history.at(-1)!.y +
                      history.at(-1)!.height -
                      history[0]!.y +
                      40,
                  }
            }
          >
            <span>{t(language, '历史回退轨道', 'Ghost Track')}</span>
          </div>
        )}
      </ViewportPortal>
      <div className="twg-edge-labels">
        <svg aria-hidden width="100%" height="100%">
          {labels.map(l => (
            <line
              key={l.id}
              x1={l.anchorX}
              y1={l.anchorY}
              x2={Math.max(l.x, Math.min(l.x + l.width, l.anchorX))}
              y2={Math.max(l.y, Math.min(l.y + l.height, l.anchorY))}
            />
          ))}
        </svg>
        {labels.map(l => (
          <span
            key={l.id}
            data-edge-label={l.id}
            style={{left: l.x, top: l.y, width: l.width, height: l.height}}
            title={l.text}
          >
            {l.text}
          </span>
        ))}
      </div>
    </>
  );
}

export function TwinGraphCanvas({
  graph,
  reading,
  onReadingChange,
  plan,
  orientation,
  showGhosts,
  selectedId,
  theme,
  language,
  onSelect,
  onToggle,
}: {
  graph: TwinWorkflowGraph;
  reading: boolean;
  onReadingChange: (value: boolean) => void;
  plan: TaskDecompositionPlan | null;
  orientation: Orientation;
  showGhosts: boolean;
  selectedId: string | null;
  theme: 'light' | 'dark';
  language: StudioLang;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
}) {
  const drawing = useMemo(
    () => twinGraphLayout(graph, plan, orientation, showGhosts),
    [graph, plan, orientation, showGhosts],
  );
  const nodes: Card[] = drawing.placed.map(
    ({node, x, y, width, height, history}) => ({
      id: node.id,
      type: 'checkpoint',
      position: {x, y},
      width,
      height,
      data: {
        node,
        history,
        stages: drawing.children.get(node.id) ?? [],
        selected: node.id === selectedId,
        orientation,
        vendor:
          (node.taskId && drawing.planTasks.get(node.taskId)?.assignedKernel) ||
          graph.executor.modelLabel ||
          graph.executor.kernelId,
        theme,
        language,
        onToggle,
      },
    }),
  );
  const horizontal = orientation === 'horizontal';
  const edges: Link[] = drawing.edges.map(edge => {
    const history = edge.kind === 'rollback' || edge.kind === 'ghost_branch';
    const color = history
      ? 'var(--cds-ink-muted)'
      : edge.kind === 'gate_pass' &&
          graph.nodes.find(n => n.id === edge.target)?.status === 'passed'
        ? 'var(--twin-green)'
        : 'var(--twin-link)';
    return {
      ...edge,
      label: undefined,
      type: 'orthogonal',
      sourceHandle: history ? 'history-out' : 'out',
      targetHandle: history ? 'history-in' : 'in',
      data: {kind: edge.kind, horizontal, corridor: drawing.lane - 54},
      style: {
        stroke: color,
        strokeWidth: 1.6,
        strokeDasharray: history ? '6 5' : undefined,
      },
      markerEnd: {type: MarkerType.ArrowClosed, color},
    };
  });
  return (
    <div
      className="twg-flow"
      data-testid="twin-canvas"
      data-direction={orientation}
    >
      <ReactFlow
        key={orientation}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        minZoom={0.025}
        maxZoom={2}
        colorMode={theme}
        onNodeClick={(_e, node) => onSelect(node.id)}
        proOptions={{hideAttribution: true}}
      >
        <CanvasDetails
          reading={reading}
          onReadingChange={onReadingChange}
          drawing={drawing}
          selectedId={selectedId}
          orientation={orientation}
          language={language}
        />
        <Controls
          showInteractive={false}
          onFitView={() => onReadingChange(false)}
          fitViewOptions={{padding: 0.16, duration: 200}}
        />
      </ReactFlow>
    </div>
  );
}
