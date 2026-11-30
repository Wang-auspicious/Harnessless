import {useEffect, useMemo, useRef, useState} from 'react';
import {
  Excalidraw,
  convertToExcalidrawElements,
  restoreElements,
} from '@excalidraw/excalidraw';
import type {ExcalidrawElementSkeleton} from '@excalidraw/excalidraw/data/transform';
import type {
  ExcalidrawImperativeAPI,
  BinaryFiles,
} from '@excalidraw/excalidraw/types';
import type {OrderedExcalidrawElement} from '@excalidraw/excalidraw/element/types';
import '@excalidraw/excalidraw/index.css';
import type {WhiteboardRecord} from '../../../../src/shared/workspace-suite-types.ts';
import type {TwinWorkflowGraph} from '../../../../src/shared/twin-checkpoint-types.ts';
import type {TaskDecompositionPlan} from '../../api/v4-types.ts';
import {twinGraphLayout, type Orientation} from './twinGraphLayout.ts';

type Shape = {
  id: string;
  type: 'rectangle' | 'ellipse' | 'diamond';
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  status?: string;
  fill: string;
};
type Link = {id: string; source: string; target: string};
function convert(nodes: Shape[], edges: Link[]) {
  const shapes: ExcalidrawElementSkeleton[] = nodes.map(n => ({
    id: n.id,
    type: n.type,
    x: n.x,
    y: n.y,
    width: n.width,
    height: n.height,
    roughness: 1,
    fillStyle: 'solid',
    strokeColor: '#374151',
    backgroundColor: n.fill,
    roundness: {type: 3},
    customData: {
      sourceId: n.id,
      sourceLabel: n.title,
      sourceStatus: n.status || '',
    },
    label: {
      text: n.title + (n.status ? '\n' + n.status : ''),
      fontSize: 16,
      fontFamily: 2,
      strokeColor: '#202838',
    },
  }));
  const map = new Map(nodes.map(n => [n.id, n]));
  for (const e of edges) {
    const a = map.get(e.source),
      b = map.get(e.target);
    if (!a || !b) continue;
    const dx = b.x + b.width / 2 - a.x - a.width / 2;
    const dy = b.y + b.height / 2 - a.y - a.height / 2;
    const horizontal = Math.abs(dx) > Math.abs(dy);
    const x =
      a.x + a.width / 2 + (horizontal ? (Math.sign(dx) * a.width) / 2 : 0);
    const y =
      a.y + a.height / 2 + (horizontal ? 0 : (Math.sign(dy) * a.height) / 2);
    const endX =
      b.x + b.width / 2 - (horizontal ? (Math.sign(dx) * b.width) / 2 : 0);
    const endY =
      b.y + b.height / 2 - (horizontal ? 0 : (Math.sign(dy) * b.height) / 2);
    shapes.push({
      id: e.id,
      type: 'arrow',
      x,
      y,
      points: [
        [0, 0],
        [endX - x, endY - y],
      ],
      start: {id: a.id},
      end: {id: b.id},
      endArrowhead: 'arrow',
      strokeColor: '#526576',
      roughness: 1,
    });
  }
  return convertToExcalidrawElements(shapes, {regenerateIds: false});
}
function fromBoard(board: WhiteboardRecord) {
  const nodes: Shape[] = board.elements
    .filter(e => e.kind !== 'connector')
    .map(e => ({
      id: e.id,
      type: 'rectangle',
      x: e.x,
      y: e.y,
      width: e.width,
      height: e.height,
      title: e.text || e.title || '',
      fill: e.kind === 'sticky' ? '#fff4b8' : '#f1f5f9',
    }));
  for (const e of board.embeddedEntities)
    nodes.push({
      id: e.id,
      type: 'rectangle',
      x: e.x,
      y: e.y,
      width: e.width,
      height: 92,
      title: e.title,
      status: e.status,
      fill: '#e9f2ff',
    });
  return convert(
    nodes,
    board.elements
      .filter(e => e.kind === 'connector' && e.fromId && e.toId)
      .map(e => ({id: e.id, source: e.fromId!, target: e.toId!})),
  );
}
function fromTwin(
  graph: TwinWorkflowGraph,
  plan: TaskDecompositionPlan | null,
  orientation: Orientation,
  ghosts: boolean,
) {
  const {placed, edges} = twinGraphLayout(graph, plan, orientation, ghosts);
  return convert(
    placed.map(p => ({
      id: p.node.id,
      type:
        p.node.kind === 'gate'
          ? 'diamond'
          : p.node.kind === 'checkpoint'
            ? 'ellipse'
            : 'rectangle',
      x: p.x,
      y: p.y,
      width: p.width,
      height: p.height,
      title: p.node.title,
      status:
        (
          {
            passed: '已通过',
            pending: '待执行',
            active: '执行中',
            failed: '失败',
            ghost: '回退历史',
          } as Record<string, string>
        )[p.node.status] || p.node.status,
      fill: p.history
        ? '#e7e9ed'
        : p.node.kind === 'phase'
          ? '#deebff'
          : p.node.kind === 'gate'
            ? '#e0f3e6'
            : '#ffffff',
    })),
    edges.map(e => ({id: e.id, source: e.source, target: e.target})),
  );
}
type Scene = {
  elements: readonly OrderedExcalidrawElement[];
  files: BinaryFiles;
};
function readScene(serialized: string | null | undefined): Scene | null {
  if (!serialized) return null;
  const raw = JSON.parse(serialized);
  if (!Array.isArray(raw.elements)) throw Error('画布文件缺少元素列表');
  return {
    elements: restoreElements(raw.elements, null),
    files: raw.files || {},
  };
}
interface Props {
  theme: 'dark' | 'light';
  language: 'zh-CN' | 'en';
  board?: WhiteboardRecord;
  graph?: TwinWorkflowGraph;
  plan?: TaskDecompositionPlan | null;
  orientation?: Orientation;
  ghosts?: boolean;
  onSave?: (serialized: string) => void;
  onSelect?: (id: string) => void;
}
export default function FrameworkCanvas({
  theme,
  language,
  board,
  graph,
  plan,
  orientation = 'vertical',
  ghosts = false,
  onSave,
  onSelect,
}: Props) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const source = useMemo(
    () =>
      board
        ? fromBoard(board)
        : graph
          ? fromTwin(graph, plan ?? null, orientation, ghosts)
          : [],
    [
      board?.elements,
      board?.embeddedEntities,
      graph,
      plan,
      orientation,
      ghosts,
    ],
  );
  const initial = useRef<{scene: Scene; error: boolean} | null>(null);
  if (!initial.current) {
    try {
      initial.current = {
        scene: readScene(board?.excalidrawJson) ?? {
          elements: source,
          files: {},
        },
        error: false,
      };
    } catch {
      initial.current = {scene: {elements: source, files: {}}, error: true};
    }
  }
  const last = useRef('');
  const [unreadable, setUnreadable] = useState(initial.current.error);
  const mounted = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const sourceRef = useRef<typeof source | null>(
    board?.excalidrawJson ? null : source,
  );
  const selectedRef = useRef('');
  useEffect(() => {
    if (!api) return;
    let frame = 0;
    const fit = () => {
      const elements = api.getSceneElements();
      const graph = graphRef.current;
      const current = graph?.nodes.find(n => n.id === graph.activeNodeId);
      const parent = current?.parentPhaseId || current?.id;
      const ids = new Set(
        graph?.nodes
          .filter(n => n.id === parent || n.parentPhaseId === parent)
          .map(n => n.id),
      );
      const focus = graph ? elements.filter(e => ids.has(e.id)) : elements;
      api.scrollToContent(focus.length ? focus : elements, {
        ...(graph
          ? {fitToViewport: true, viewportZoomFactor: 0.82}
          : {fitToContent: true}),
        maxZoom: 1,
      });
      if (mounted.current) return;
      last.current = JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: api.getSceneElementsIncludingDeleted(),
        files: api.getFiles(),
      });
      mounted.current = true;
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    schedule();
    const observer = graphRef.current ? new ResizeObserver(schedule) : null;
    if (container.current) observer?.observe(container.current);
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      mounted.current = false;
    };
  }, [api]);
  useEffect(() => {
    if (!api || sourceRef.current === source) return;
    sourceRef.current = source;
    if (graph) {
      api.updateScene({elements: source});
      return;
    }
    const current = api.getSceneElementsIncludingDeleted();
    const derived = new Map(
      source.filter(e => e.customData?.sourceId).map(e => [e.id, e]),
    );
    const labels = new Map(
      source.flatMap(e =>
        e.type === 'text' && e.containerId ? [[e.containerId, e] as const] : [],
      ),
    );
    const change = current.map(e => {
      const target = derived.get(e.id);
      if (
        target &&
        e.customData &&
        (e.customData.sourceLabel !== target.customData?.sourceLabel ||
          e.customData.sourceStatus !== target.customData?.sourceStatus)
      ) {
        return {...e, customData: target.customData, version: e.version + 1};
      }
      if (e.type === 'text' && e.containerId) {
        const fresh = labels.get(e.containerId),
          owner = current.find(item => item.id === e.containerId);
        const updated = derived.get(e.containerId);
        if (
          fresh?.type === 'text' &&
          owner?.customData &&
          updated?.customData &&
          e.originalText ===
            [owner.customData.sourceLabel, owner.customData.sourceStatus]
              .filter(Boolean)
              .join('\n') &&
          (owner.customData.sourceLabel !== updated.customData.sourceLabel ||
            owner.customData.sourceStatus !== updated.customData.sourceStatus)
        )
          return {
            ...e,
            text: fresh.text,
            originalText: fresh.originalText,
            version: e.version + 1,
          };
      }
      return e;
    });
    const existing = new Set(current.map(e => e.id));
    const additional = source.filter(
      e =>
        !existing.has(e.id) &&
        (e.type !== 'text' || !e.containerId || !existing.has(e.containerId)),
    );
    if (additional.length || change.some((e, i) => e !== current[i]))
      api.updateScene({elements: [...change, ...additional]});
  }, [api, source, graph]);
  const received = useRef(board?.excalidrawJson);
  useEffect(() => {
    if (
      !api ||
      !board?.excalidrawJson ||
      received.current === board.excalidrawJson
    )
      return;
    received.current = board.excalidrawJson;
    if (last.current === board.excalidrawJson) return;
    let next: Scene | null;
    try {
      next = readScene(board.excalidrawJson);
      setUnreadable(false);
    } catch {
      setUnreadable(true);
      return;
    }
    if (next) {
      last.current = board.excalidrawJson;
      api.addFiles(Object.values(next.files));
      api.updateScene({elements: next.elements});
    }
  }, [api, board?.excalidrawJson]);
  return (
    <div
      className="native-framework-canvas"
      ref={container}
      style={{
        flex: '1 1 0',
        minWidth: 0,
        minHeight: 240,
        position: 'relative',
        overflow: 'hidden',
      }}
      data-testid="native-framework-canvas"
    >
      {unreadable && (
        <div role="alert">
          {language === 'en'
            ? 'Saved drawing could not be loaded. Editing is disabled.'
            : '已保存画布无法读取，已保留原文件。'}
        </div>
      )}
      <Excalidraw
        excalidrawAPI={setApi}
        theme={theme}
        langCode={language === 'en' ? 'en' : 'zh-CN'}
        viewModeEnabled={!!graph || !onSave || unreadable}
        zenModeEnabled={graph ? true : undefined}
        gridModeEnabled={false}
        handleKeyboardGlobally={false}
        onPointerDown={(_, pointer) => {
          const e = pointer.hit.element;
          const id =
            e?.customData?.sourceId ||
            (e?.type === 'text' ? e.containerId : null);
          if (typeof id === 'string') onSelect?.(id);
        }}
        initialData={{
          elements: initial.current.scene.elements,
          files: initial.current.scene.files,
          appState: {viewBackgroundColor: '#ffffff'},
        }}
        UIOptions={{
          canvasActions: {
            loadScene: false,
            saveToActiveFile: false,
            export: false,
            saveAsImage: true,
            toggleTheme: false,
          },
        }}
        onChange={(elements, state, files) => {
          if (graph) {
            const id = Object.keys(state.selectedElementIds)[0];
            if (
              id &&
              id !== selectedRef.current &&
              graph.nodes.some(n => n.id === id)
            )
              onSelect?.(id);
            selectedRef.current = id || '';
            return;
          }
          if (!mounted.current || !onSave || unreadable) return;
          const json = JSON.stringify({
            type: 'excalidraw',
            version: 2,
            elements,
            files,
          });
          if (json === last.current) return;
          last.current = json;
          onSave(json);
        }}
      />
    </div>
  );
}
