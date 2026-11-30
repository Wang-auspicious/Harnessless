import {Graph} from 'dagre-d3-es/src/graphlib/graph.js';
import {layout} from 'dagre-d3-es/src/dagre/layout.js';
import type {
  TwinCheckpointEdge,
  TwinCheckpointNode,
  TwinWorkflowGraph,
} from '../../../../src/shared/twin-checkpoint-types.ts';
import type {TaskDecompositionPlan} from '../../api/v4-types.ts';

export type Orientation = 'horizontal' | 'vertical';
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface PlacedNode extends Box {
  node: TwinCheckpointNode;
  history: boolean;
}
const historyEdge = (edge: TwinCheckpointEdge) =>
  edge.kind === 'rollback' || edge.kind === 'ghost_branch';
const historyNode = (node: TwinCheckpointNode) =>
  node.status === 'ghost' || node.kind === 'restore';

export function twinGraphLayout(
  graph: TwinWorkflowGraph,
  plan: TaskDecompositionPlan | null,
  orientation: Orientation,
  showGhosts: boolean,
) {
  const horizontal = orientation === 'horizontal';
  const planTasks = new Map(
    (plan?.sessionId === graph.sessionId ? plan.tasks : []).map(task => [
      task.id,
      task,
    ]),
  );
  const main = graph.nodes.filter(node => !historyNode(node));
  const children = new Map<string, TwinCheckpointNode[]>();
  for (const node of main) {
    if (!node.parentPhaseId) continue;
    const group = children.get(node.parentPhaseId) ?? [];
    group.push(node);
    children.set(node.parentPhaseId, group);
  }
  const collapsed = new Set(
    main.filter(node => node.collapsed).map(node => node.id),
  );
  const owner = new Map(
    main
      .filter(node => node.parentPhaseId && collapsed.has(node.parentPhaseId))
      .map(node => [node.id, node.parentPhaseId!]),
  );
  const placed: PlacedNode[] = [];
  const seenEdges = new Set<string>();
  const edges: TwinCheckpointEdge[] = [];
  function add(edge: TwinCheckpointEdge) {
    const source = owner.get(edge.source) ?? edge.source;
    const target = owner.get(edge.target) ?? edge.target;
    const key = JSON.stringify([source, target, edge.kind]);
    if (source === target || seenEdges.has(key)) return;
    seenEdges.add(key);
    edges.push({...edge, source, target});
  }
  const liveEdges = graph.edges.filter(edge => !historyEdge(edge));
  const replaced = new Set<string>();
  for (const [phase, tasks] of children) {
    if (collapsed.has(phase)) continue;
    const ids = new Set(tasks.map(task => task.id));
    const taskNodes = new Map(tasks.map(node => [node.taskId, node.id]));
    const internal = liveEdges.filter(
      edge => ids.has(edge.source) && ids.has(edge.target),
    );
    let dependencies = internal;
    if (tasks.every(task => task.taskId && planTasks.has(task.taskId))) {
      for (const edge of internal) replaced.add(edge.id);
      dependencies = tasks.flatMap(node =>
        (planTasks.get(node.taskId!)?.dependsOn ?? []).flatMap(id => {
          const source = taskNodes.get(id);
          return source
            ? [
                {
                  id: JSON.stringify([source, node.id]),
                  source,
                  target: node.id,
                  kind: 'sequence' as const,
                  label: '',
                },
              ]
            : [];
        }),
      );
      dependencies.forEach(add);
    }
    const inputs = new Set(dependencies.map(edge => edge.target));
    const outputs = new Set(dependencies.map(edge => edge.source));
    for (const node of tasks.filter(task => !inputs.has(task.id))) {
      add({
        id: JSON.stringify([phase, node.id]),
        source: phase,
        target: node.id,
        kind: 'sequence',
        label: '',
      });
    }
    for (const edge of liveEdges.filter(
      edge => edge.source === phase && !ids.has(edge.target),
    )) {
      replaced.add(edge.id);
      for (const node of tasks.filter(task => !outputs.has(task.id))) {
        add({
          ...edge,
          id: JSON.stringify([node.id, edge.target]),
          source: node.id,
        });
      }
    }
  }
  for (const edge of liveEdges) if (!replaced.has(edge.id)) add(edge);
  const dag = new Graph<Record<string, string | number>, Box>();
  dag.setGraph({
    rankdir: horizontal ? 'LR' : 'TB',
    ranksep: 36,
    nodesep: 20,
    marginx: 20,
    marginy: 20,
  });
  dag.setDefaultEdgeLabel(() => ({}));
  for (const node of main.filter(node => !owner.has(node.id))) {
    const width =
      node.kind === 'phase' ? 254 : node.kind === 'task' ? 173 : 206;
    const height = node.kind === 'phase' ? 76 : node.kind === 'task' ? 68 : 70;
    dag.setNode(node.id, {x: 0, y: 0, width, height});
  }
  for (const edge of edges)
    if (dag.hasNode(edge.source) && dag.hasNode(edge.target))
      dag.setEdge(edge.source, edge.target);
  layout(dag, {});
  for (const node of main) {
    const box = dag.node(node.id);
    if (!box) continue;
    const {x, y, width, height} = box;
    placed.push({
      node,
      x: x - width / 2,
      y: y - height / 2,
      width,
      height,
      history: false,
    });
  }
  // The phase header spans its entire parallel wave; its center remains the fan-out port.
  if (!horizontal) {
    for (const p of placed.filter(item => item.node.kind === 'phase')) {
      const tasks = placed.filter(
        item => item.node.parentPhaseId === p.node.id,
      );
      if (!tasks.length) continue;
      const center = p.x + p.width / 2;
      const half = Math.max(
        p.width / 2,
        ...tasks.map(t => Math.max(center - t.x, t.x + t.width - center)),
      );
      p.x = center - half;
      p.width = 2 * half;
    }
  }
  const phaseBoxes = [...children.keys()].flatMap(id => {
    const members = placed.filter(
      p => p.node.id === id || p.node.parentPhaseId === id,
    );
    if (members.length <= 1) return [];
    const x = Math.min(...members.map(p => p.x)) - 12;
    const y = Math.min(...members.map(p => p.y)) - 12;
    return [
      {
        id,
        x,
        y,
        width: Math.max(...members.map(p => p.x + p.width)) + 12 - x,
        height: Math.max(...members.map(p => p.y + p.height)) + 12 - y,
      },
    ];
  });
  const positions = new Map(placed.map(p => [p.node.id, p]));
  const lane =
    Math.max(
      0,
      ...placed.map(p => (horizontal ? p.y + p.height : p.x + p.width)),
    ) + 112;
  let cursor = 0;
  for (const node of graph.nodes
    .filter(
      node => historyNode(node) && (showGhosts || node.status !== 'ghost'),
    )
    .sort((a, b) => {
      return a.revision - b.revision || a.id.localeCompare(b.id);
    })) {
    const id = node.restoreTargetId ?? node.ghostOfNodeId ?? '';
    const anchor = positions.get(owner.get(id) ?? id);
    const along = Math.max(
      cursor,
      anchor ? (horizontal ? anchor.x : anchor.y) : 0,
    );
    placed.push({
      node,
      x: horizontal ? along : lane,
      y: horizontal ? lane : along,
      width: 226,
      height: 64,
      history: true,
    });
    cursor = along + (horizontal ? 226 : 64) + 38;
  }
  if (placed.some(p => p.history)) {
    const visible = new Set(placed.map(p => p.node.id));
    for (const edge of graph.edges.filter(historyEdge)) {
      if (
        visible.has(owner.get(edge.source) ?? edge.source) &&
        visible.has(owner.get(edge.target) ?? edge.target)
      )
        add(edge);
    }
  }
  return {placed, edges, phaseBoxes, children, planTasks, lane};
}
