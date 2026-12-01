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
function convert(nodes: Shape[], edges: Link[], theme: 'dark' | 'light') {
  const ink = theme === 'dark' ? '#e4e4e7' : '#172033';
  const connector = theme === 'dark' ? '#94a3b8' : '#64748b';
  const shapes: ExcalidrawElementSkeleton[] = nodes.map(n => ({
    id: n.id,
    type: n.type,
    x: n.x,
    y: n.y,
    width: n.width,
    height: n.height,
    roughness: 0.5,
    strokeWidth: 1.5,
    fillStyle: 'solid',
    strokeColor: theme === 'dark' ? '#aab4c3' : '#94a3b8',
    backgroundColor: n.fill,
    roundness: {type: 3},
    customData: {
      sourceId: n.id,
      sourceLabel: n.title,
      sourceStatus: n.status || '',
    },
    label: {
      text: n.title + (n.status ? '\n' + n.status : ''),
      fontSize: 13,
      fontFamily: 2,
      strokeColor: ink,
    },
  }));
  const map = new Map(nodes.map(n => [n.id, n]));
  for (const e of edges) {
    const a = map.get(e.source),
      b = map.get(e.target);
    if (!a || !b) continue;
    const acx = a.x + a.width / 2;
    const acy = a.y + a.height / 2;
    const bcx = b.x + b.width / 2;
    const bcy = b.y + b.height / 2;
    const dx = bcx - acx;
    const dy = bcy - acy;
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const gap = 6;
    const startX =
      acx + (horizontal ? Math.sign(dx || 1) * (a.width / 2 + gap) : 0);
    const startY =
      acy + (horizontal ? 0 : Math.sign(dy || 1) * (a.height / 2 + gap));
    const endX =
      bcx - (horizontal ? Math.sign(dx || 1) * (b.width / 2 + gap) : 0);
    const endY =
      bcy - (horizontal ? 0 : Math.sign(dy || 1) * (b.height / 2 + gap));
    const offsetX = endX - startX;
    const offsetY = endY - startY;
    const diagonal = Math.abs(dx) > 1 && Math.abs(dy) > 1;
    const points = diagonal
      ? [
          [0, 0],
          [horizontal ? offsetX / 2 : 0, horizontal ? 0 : offsetY / 2],
          [
            horizontal ? offsetX / 2 : offsetX,
            horizontal ? offsetY : offsetY / 2,
          ],
          [offsetX, offsetY],
        ]
      : [
          [0, 0],
          [offsetX, offsetY],
        ];
    shapes.push({
      id: e.id,
      type: 'arrow',
      x: startX,
      y: startY,
      points,
      start: {id: a.id},
      end: {id: b.id},
      endArrowhead: 'arrow',
      strokeColor: connector,
      strokeWidth: 1.5,
      roughness: 0.5,
    } as ExcalidrawElementSkeleton);
  }
  return convertToExcalidrawElements(shapes, {regenerateIds: false});
}
function fromBoard(board: WhiteboardRecord, theme: 'dark' | 'light') {
  const nodes: Shape[] = board.elements
    .filter(e => e.kind !== 'connector')
    .map(e => {
      const title = e.text || e.title || '';
      return {
        id: e.id,
        type: 'rectangle',
        x: e.x,
        y: e.y,
        width: Math.max(210, e.width, Math.min(360, 118 + title.length * 4)),
        height: Math.max(88, e.height, 58 + Math.ceil(title.length / 34) * 18),
        title,
        fill:
          e.kind === 'sticky'
            ? theme === 'dark'
              ? '#422006'
              : '#fefce8'
            : theme === 'dark'
              ? '#172554'
              : '#eff6ff',
      };
    });
  for (const e of board.embeddedEntities)
    nodes.push({
      id: e.id,
      type: 'rectangle',
      x: e.x,
      y: e.y,
      width: Math.max(210, e.width),
      height: 92,
      title: e.title,
      status: e.status,
      fill: theme === 'dark' ? '#2e1065' : '#f5f3ff',
    });
  return convert(
    nodes,
    board.elements
      .filter(e => e.kind === 'connector' && e.fromId && e.toId)
      .map(e => ({id: e.id, source: e.fromId!, target: e.toId!})),
    theme,
  );
}
function fromTwin(
  graph: TwinWorkflowGraph,
  plan: TaskDecompositionPlan | null,
  orientation: Orientation,
  ghosts: boolean,
  theme: 'dark' | 'light',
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
        ? theme === 'dark'
          ? '#27272a'
          : '#f4f4f5'
        : p.node.kind === 'phase'
          ? theme === 'dark'
            ? '#172554'
            : '#eff6ff'
          : p.node.kind === 'gate'
            ? theme === 'dark'
              ? '#064e3b'
              : '#ecfdf5'
            : theme === 'dark'
              ? '#1f1f22'
              : '#ffffff',
    })),
    edges.map(e => ({id: e.id, source: e.source, target: e.target})),
    theme,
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
        ? fromBoard(board, theme)
        : graph
          ? fromTwin(graph, plan ?? null, orientation, ghosts, theme)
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
