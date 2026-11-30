import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactElement,
} from 'react';
import type {
  EmbeddedEntityType,
  WhiteboardElement,
  WhiteboardEmbeddedEntity,
  WhiteboardRecord,
} from '../../../../src/shared/workspace-suite-types.ts';
import {AgentBrandIcon, normalizeVendorBrand} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

type Point = {x: number; y: number};
type Box = Point & {width: number; height: number};
type Camera = Point & {zoom: number};
type Item = WhiteboardElement | WhiteboardEmbeddedEntity;
type EntitySource = Omit<WhiteboardEmbeddedEntity, 'id' | 'x' | 'y' | 'width'>;
type EntityGroup = {label: string; cards: readonly EntitySource[]};
type Drag = {
  pointerId: number;
  start: Point;
  target:
    | {kind: 'pan'; camera: Camera}
    | {kind: 'element' | 'entity'; id: string; origin: Point; zoom: number};
};
type Position = {id: string; point: Point};
export type WhiteboardSourcePage = 'tasks' | 'meetings' | 'notes';
type SourceStatus =
  | {kind: 'linked'; page: WhiteboardSourcePage}
  | {kind: 'loading' | 'unavailable' | 'missing'};
export type WhiteboardRenderedEntity = WhiteboardEmbeddedEntity & {
  source?: SourceStatus;
};
type ViewportSize = Pick<Box, 'width' | 'height'>;

const OVERVIEW_WIDTH = 144;
const OVERVIEW_HEIGHT = 72;

const ENTITY_LABELS: Record<EmbeddedEntityType, readonly [string, string]> = {
  adr: ['架构决策记录', 'ADR'],
  spec_ir: ['Spec IR', 'Spec IR'],
  twin_checkpoint: ['双生检查点', 'Twin'],
  pr_diff: ['PR 变更', 'PR Diff'],
  meeting_decision: ['会议', 'Meeting'],
  task: ['任务', 'Task'],
  agent_badge: ['智能体', 'Agent'],
};

function itemHeight(item: Item): number {
  if ('height' in item) return item.height;
  return 132;
}

function boardItems(board: WhiteboardRecord): Item[] {
  return [
    ...board.elements.filter(element => element.kind !== 'connector'),
    ...board.embeddedEntities,
  ];
}

function itemBounds(
  items: readonly Item[],
  moving: Position | null = null,
): Box | null {
  if (!items.length) return null;
  const left = Math.min(...items.map(item => worldPosition(item, moving).x));
  const top = Math.min(...items.map(item => worldPosition(item, moving).y));
  const right = Math.max(
    ...items.map(item => worldPosition(item, moving).x + item.width),
  );
  const bottom = Math.max(
    ...items.map(item => worldPosition(item, moving).y + itemHeight(item)),
  );
  return {x: left, y: top, width: right - left, height: bottom - top};
}

function worldPosition(item: Item, moving: Position | null): Point {
  return moving?.id === item.id ? moving.point : item;
}

function overviewProjection(bounds: Box, view: Camera, viewport: ViewportSize) {
  const scale = Math.min(
    (OVERVIEW_WIDTH - 12) / Math.max(1, bounds.width),
    (OVERVIEW_HEIGHT - 12) / Math.max(1, bounds.height),
  );
  const x = (OVERVIEW_WIDTH - bounds.width * scale) / 2 - bounds.x * scale;
  const y = (OVERVIEW_HEIGHT - bounds.height * scale) / 2 - bounds.y * scale;
  const factor = scale / view.zoom;
  function range(offset: number, start: number, size: number, limit: number) {
    const min = Math.max(1, Math.min(limit - 4, offset - start * factor));
    const max = Math.max(
      min + 3,
      Math.min(limit - 1, offset + (size - start) * factor),
    );
    return [min, max - min];
  }
  const [left = 0, width = 0] = range(
    x,
    view.x,
    viewport.width,
    OVERVIEW_WIDTH,
  );
  const [top = 0, height = 0] = range(
    y,
    view.y,
    viewport.height,
    OVERVIEW_HEIGHT,
  );
  return {x, y, scale, visible: {x: left, y: top, width, height}};
}

export function WhiteboardPreview({
  board,
}: {
  board: WhiteboardRecord;
}): ReactElement {
  const items = boardItems(board);
  const bounds = itemBounds(items);
  return (
    <span className="wb-preview" aria-hidden="true">
      {bounds && bounds.width > 0 && bounds.height > 0 ? (
        <span className="wb-preview-art">
          <span
            className="wb-preview-scene"
            style={{
              width: `min(100cqw, ${(100 * bounds.width) / bounds.height}cqh)`,
              aspectRatio: bounds.width / bounds.height,
            }}
          >
            {items.map(item => {
              const kind = 'entityType' in item ? 'entity' : item.kind;
              const tone = 'tone' in item ? item.tone : undefined;
              return (
                <span
                  key={item.id}
                  className="wb-preview-item"
                  data-kind={kind}
                  data-tone={tone}
                  style={{
                    left: `${((item.x - bounds.x) / bounds.width) * 100}%`,
                    top: `${((item.y - bounds.y) / bounds.height) * 100}%`,
                    width: `${(item.width / bounds.width) * 100}%`,
                    height: `${(itemHeight(item) / bounds.height) * 100}%`,
                  }}
                >
                  {'entityType' in item
                    ? item.title
                    : (item.title ?? item.text)}
                </span>
              );
            })}
          </span>
        </span>
      ) : (
        <CdsIcon name="Frame" size="large" />
      )}
    </span>
  );
}

interface CanvasProps {
  readonly board: WhiteboardRecord;
  readonly entities: readonly WhiteboardRenderedEntity[];
  readonly onOpenEntity?: (page: WhiteboardSourcePage, id: string) => void;
  readonly groups: readonly EntityGroup[];
  readonly language: StudioLang;
  readonly theme: 'light' | 'dark';
  readonly onChange: (
    change: (
      current: WhiteboardRecord,
    ) => Partial<Pick<WhiteboardRecord, 'elements' | 'embeddedEntities'>>,
  ) => void;
}

export function EngineeringWhiteboardCanvas({
  board,
  entities,
  onOpenEntity,
  groups,
  language,
  theme,
  onChange,
}: CanvasProps): ReactElement {
  const host = useRef<HTMLDivElement | null>(null);
  const scene = useRef(board);
  const drag = useRef<Drag | null>(null);
  const fitOnResize = useRef(true);
  const camera = useRef<Camera>({x: 0, y: 0, zoom: 1});
  const [view, setView] = useState(camera.current);
  const [viewportSize, setViewportSize] = useState<ViewportSize>({
    width: 0,
    height: 0,
  });
  const [moving, setMoving] = useState<Position | null>(null);
  const [dragKind, setDragKind] = useState<Drag['target']['kind'] | null>(null);
  const [handMode, setHandMode] = useState(false);
  const [tone, setTone] =
    useState<NonNullable<WhiteboardElement['tone']>>('blue');
  const [trayOpen, setTrayOpen] = useState(false);
  const [trayQuery, setTrayQuery] = useState('');
  const [focusItem, setFocusItem] = useState<string | null>(null);

  function showCamera(next: Camera): void {
    camera.current = next;
    setView(next);
  }

  function fit(): void {
    const viewport = host.current;
    if (!viewport) return;
    const bounds = itemBounds(boardItems(scene.current));
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (!width || !height) return;
    fitOnResize.current = true;
    if (!bounds) {
      showCamera({x: width / 2, y: height / 2, zoom: 1});
      return;
    }
    const padding = Math.min(112, width / 5, height / 5);
    const zoom = Math.min(
      1,
      (width - padding) / Math.max(1, bounds.width),
      (height - padding) / Math.max(1, bounds.height),
    );
    showCamera({
      x: (width - bounds.width * zoom) / 2 - bounds.x * zoom,
      y: (height - bounds.height * zoom) / 2 - bounds.y * zoom,
      zoom,
    });
  }

  function zoomAt(scale: number, point: Point): void {
    const current = camera.current;
    const zoom = Math.max(0.15, Math.min(3, current.zoom * scale));
    const ratio = zoom / current.zoom;
    fitOnResize.current = false;
    showCamera({
      x: point.x - (point.x - current.x) * ratio,
      y: point.y - (point.y - current.y) * ratio,
      zoom,
    });
  }

  useLayoutEffect(() => {
    scene.current = board;
  }, [board]);

  useLayoutEffect(() => {
    const viewport = host.current;
    if (!viewport) return;
    let previous = {width: 0, height: 0};
    function resize() {
      if (!viewport) return;
      const next = {width: viewport.clientWidth, height: viewport.clientHeight};
      if (next.width === previous.width && next.height === previous.height)
        return;
      setViewportSize(next);
      if (fitOnResize.current) {
        fit();
      } else {
        const current = camera.current;
        const nextCamera = {
          x: current.x + (next.width - previous.width) / 2,
          y: current.y + (next.height - previous.height) / 2,
          zoom: current.zoom,
        };
        const editor = document.activeElement;
        if (
          editor instanceof HTMLTextAreaElement &&
          viewport.contains(editor)
        ) {
          const bounds = editor.getBoundingClientRect();
          const hostBounds = viewport.getBoundingClientRect();
          const x =
            bounds.left +
            bounds.width / 2 -
            hostBounds.left +
            nextCamera.x -
            current.x;
          const y =
            bounds.top +
            bounds.height / 2 -
            hostBounds.top +
            nextCamera.y -
            current.y;
          if (x < 18 || x > next.width - 18) nextCamera.x += next.width / 2 - x;
          if (y < 18 || y > next.height - 18)
            nextCamera.y += next.height / 2 - y;
        }
        showCamera(nextCamera);
      }
      previous = next;
    }
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const viewport = host.current;
    if (!viewport) return;
    function wheel(event: WheelEvent): void {
      if (
        (event.target as HTMLElement).closest(
          'textarea, select, button, .wb-toolbar',
        )
      )
        return;
      event.preventDefault();
      if (drag.current) return;
      const rect = viewport!.getBoundingClientRect();
      const multiplier =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      if (event.ctrlKey || event.metaKey) {
        zoomAt(Math.exp(-event.deltaY * multiplier * 0.002), {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        });
      } else {
        fitOnResize.current = false;
        const {x, y, zoom} = camera.current;
        showCamera({
          x: x - (event.shiftKey ? event.deltaY : event.deltaX) * multiplier,
          y: y - (event.shiftKey ? 0 : event.deltaY) * multiplier,
          zoom,
        });
      }
    }
    viewport.addEventListener('wheel', wheel, {passive: false});
    return () => viewport.removeEventListener('wheel', wheel);
  }, []);

  function findInsertionPoint(
    width: number,
    height: number,
    includeFrames = false,
  ): Point {
    const viewport = host.current;
    const {x, y, zoom} = camera.current;
    const viewportWidth = viewport?.clientWidth ?? 0;
    const viewportHeight = viewport?.clientHeight ?? 0;
    const center = {
      x: Math.round((viewportWidth / 2 - x) / zoom - width / 2),
      y: Math.round((viewportHeight / 2 - y) / zoom - height / 2),
    };
    const items: Item[] = [
      ...board.elements.filter(
        element =>
          element.kind !== 'connector' &&
          (includeFrames || element.kind !== 'frame'),
      ),
      ...entities,
    ];
    const gap = 18;
    const candidates = (
      [
        [0, 0],
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
      ] as const
    ).map(([column, row]) => ({
      x: center.x + column * (width + gap),
      y: center.y + row * (height + gap),
    }));
    const available = candidates.find(
      point =>
        point.x * zoom + x >= 8 &&
        point.y * zoom + y >= 8 &&
        (point.x + width) * zoom + x <= viewportWidth - 8 &&
        (point.y + height) * zoom + y <= viewportHeight - 8 &&
        items.every(
          item =>
            point.x + width + gap <= item.x ||
            point.x >= item.x + item.width + gap ||
            point.y + height + gap <= item.y ||
            point.y >= item.y + itemHeight(item) + gap,
        ),
    );
    fitOnResize.current = false;
    if (available || !items.length) return available ?? center;
    const point = {
      x: Math.max(...items.map(item => item.x + item.width)) + gap,
      y: center.y,
    };
    showCamera({x: x + (center.x - point.x) * zoom, y, zoom});
    return point;
  }

  function addElement(kind: 'sticky' | 'frame' | 'text'): void {
    const width = kind === 'frame' ? 286 : 196;
    const height = kind === 'frame' ? 188 : kind === 'text' ? 74 : 130;
    const item: WhiteboardElement = {
      id: crypto.randomUUID(),
      kind,
      ...findInsertionPoint(width, height, kind === 'frame'),
      width,
      height,
      title: kind === 'frame' ? t(language, '分区', 'Section') : undefined,
      text: '',
      tone: kind === 'sticky' ? tone : 'neutral',
    };
    onChange(current => ({elements: [...current.elements, item]}));
    if (kind !== 'frame') setFocusItem(item.id);
  }

  function addEntity(entity: EntitySource): void {
    const width = 250;
    const item = {
      ...entity,
      ...findInsertionPoint(width, 132),
      id: crypto.randomUUID(),
      width,
    };
    onChange(current => ({
      embeddedEntities: [...current.embeddedEntities, item],
    }));
  }

  function beginDrag(event: PointerEvent, item?: Item): void {
    const viewport = host.current;
    if (!viewport || drag.current || (event.button !== 0 && event.button !== 1))
      return;
    const target = event.target as HTMLElement;
    if (target.closest('textarea, input, button, select, .wb-toolbar')) return;
    if (item) event.stopPropagation();
    const point = {x: event.clientX, y: event.clientY};
    const targetState: Drag['target'] =
      !item || handMode || event.button === 1
        ? {kind: 'pan', camera: camera.current}
        : {
            kind: 'entityType' in item ? 'entity' : 'element',
            id: item.id,
            origin: item,
            zoom: view.zoom,
          };
    if (document.activeElement instanceof HTMLTextAreaElement)
      document.activeElement.blur();
    event.preventDefault();
    viewport.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      start: point,
      target: targetState,
    };
    setDragKind(targetState.kind);
  }

  function itemPosition(active: Drag, event: PointerEvent): Point {
    const target = active.target;
    if (target.kind === 'pan') return target.camera;
    return {
      x: Math.round(
        target.origin.x + (event.clientX - active.start.x) / target.zoom,
      ),
      y: Math.round(
        target.origin.y + (event.clientY - active.start.y) / target.zoom,
      ),
    };
  }

  function moveDrag(event: PointerEvent): void {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (active.target.kind === 'pan') {
      const origin = active.target.camera;
      fitOnResize.current = false;
      showCamera({
        x: origin.x + event.clientX - active.start.x,
        y: origin.y + event.clientY - active.start.y,
        zoom: origin.zoom,
      });
    } else {
      setMoving({id: active.target.id, point: itemPosition(active, event)});
    }
  }

  function endDrag(event: PointerEvent, save: boolean): void {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    drag.current = null;
    setMoving(null);
    setDragKind(null);
    if (!save || active.target.kind === 'pan') return;
    const {kind, id, origin} = active.target;
    const point = itemPosition(active, event);
    if (point.x === origin.x && point.y === origin.y) return;
    fitOnResize.current = false;
    onChange(current =>
      kind === 'element'
        ? {
            elements: current.elements.map(item =>
              item.id === id ? {...item, ...point} : item,
            ),
          }
        : {
            embeddedEntities: current.embeddedEntities.map(item =>
              item.id === id ? {...item, ...point} : item,
            ),
          },
    );
  }

  const zoomCenter = (factor: number): void =>
    zoomAt(factor, {
      x: (host.current?.clientWidth ?? 0) / 2,
      y: (host.current?.clientHeight ?? 0) / 2,
    });
  const label = (zh: string, en: string): string => t(language, zh, en);
  const positions = new Map<string, Item>(
    [...board.elements, ...entities].map(item => [item.id, item]),
  );
  const query = trayQuery.trim().toLocaleLowerCase();
  const overviewItems = boardItems(board);
  const overviewBounds = itemBounds(overviewItems, moving);
  const overview =
    overviewBounds && overviewProjection(overviewBounds, view, viewportSize);

  function navigateTo(point: Point): void {
    fitOnResize.current = false;
    showCamera({
      x: viewportSize.width / 2 - point.x * view.zoom,
      y: viewportSize.height / 2 - point.y * view.zoom,
      zoom: view.zoom,
    });
  }

  return (
    <div className="wb-workspace" data-tray-open={trayOpen}>
      <div
        className="wb-canvas"
        ref={host}
        data-testid="whiteboard-canvas"
        data-hand={handMode}
        data-dragging={dragKind ?? undefined}
        onFocusCapture={event => {
          if (event.target instanceof HTMLTextAreaElement)
            fitOnResize.current = false;
        }}
        onPointerDown={event => beginDrag(event)}
        onPointerMove={moveDrag}
        onPointerUp={event => endDrag(event, true)}
        onPointerCancel={event => endDrag(event, false)}
        onLostPointerCapture={event => endDrag(event, false)}
      >
        {!positions.size && (
          <p className="wb-canvas-hint">
            {label(
              '用便签、文字或工程实体开始整理。',
              'Start with a note, text, or an engineering entity.',
            )}
          </p>
        )}
        <div
          className="wb-scene"
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
          }}
        >
          {board.elements.map(item => {
            if (item.kind === 'connector') {
              const from = positions.get(item.fromId ?? '');
              const to = positions.get(item.toId ?? '');
              if (!from || !to) return null;
              const start = worldPosition(from, moving);
              const end = worldPosition(to, moving);
              const dx = end.x + to.width / 2 - start.x - from.width / 2;
              const dy =
                end.y + itemHeight(to) / 2 - start.y - itemHeight(from) / 2;
              return (
                <span
                  key={item.id}
                  className="wb-connector"
                  style={{
                    left: start.x + from.width / 2,
                    top: start.y + itemHeight(from) / 2,
                    width: Math.hypot(dx, dy),
                    transform: `rotate(${Math.atan2(dy, dx)}rad)`,
                  }}
                />
              );
            }
            const point = worldPosition(item, moving);
            const itemLabel =
              item.title ??
              (item.kind === 'text'
                ? label('文字', 'Text')
                : label('便签', 'Note'));
            return (
              <div
                key={item.id}
                className="wb-item"
                data-kind={item.kind}
                data-tone={item.tone}
                data-testid={`wb-element-${item.id}`}
                style={{
                  left: point.x,
                  top: point.y,
                  width: item.width,
                  height: item.height,
                }}
                onPointerDown={event => beginDrag(event, item)}
              >
                <div className="wb-item-head">
                  <span title={itemLabel}>{itemLabel}</span>
                  <button
                    type="button"
                    className="wb-item-remove"
                    aria-label={label(
                      `移除${itemLabel}`,
                      `Remove ${itemLabel}`,
                    )}
                    onClick={() =>
                      onChange(current => ({
                        elements: current.elements.filter(
                          element =>
                            element.id !== item.id &&
                            element.fromId !== item.id &&
                            element.toId !== item.id,
                        ),
                      }))
                    }
                  >
                    <CdsIcon name="X" size="xs" />
                  </button>
                </div>
                {item.kind === 'frame' ? (
                  <p>{item.text}</p>
                ) : (
                  <textarea
                    autoFocus={focusItem === item.id}
                    aria-label={itemLabel}
                    value={item.text}
                    placeholder={label('输入内容…', 'Write here…')}
                    onChange={event => {
                      const value = event.currentTarget.value;
                      onChange(current => {
                        const previous = current.elements.find(
                          element => element.id === item.id,
                        );
                        if (!previous || previous.text === value) return {};
                        return {
                          elements: current.elements.map(element =>
                            element.id === item.id
                              ? {...element, text: value}
                              : element,
                          ),
                        };
                      });
                    }}
                    onBlur={() => {
                      if (focusItem === item.id) setFocusItem(null);
                    }}
                  />
                )}
              </div>
            );
          })}
          {entities.map(entity => {
            const point = worldPosition(entity, moving);
            const source = entity.source;
            const page = source?.kind === 'linked' ? source.page : undefined;
            const status =
              source?.kind === 'loading'
                ? label('正在读取来源…', 'Loading source…')
                : source?.kind === 'unavailable'
                  ? label('暂时无法读取来源', 'Source temporarily unavailable')
                  : source?.kind === 'missing'
                    ? label('来源已不存在', 'Source no longer exists')
                    : entity.status;
            return (
              <article
                key={entity.id}
                className="wb-item wb-entity"
                data-entity={entity.entityType}
                data-testid={`wb-entity-${entity.id}`}
                style={{left: point.x, top: point.y, width: entity.width}}
                onPointerDown={event => beginDrag(event, entity)}
              >
                <div className="wb-item-head">
                  <span>{label(...ENTITY_LABELS[entity.entityType])}</span>
                  <button
                    type="button"
                    className="wb-item-remove"
                    aria-label={label('移除实体', 'Remove entity')}
                    onClick={() =>
                      onChange(current => ({
                        embeddedEntities: current.embeddedEntities.filter(
                          item => item.id !== entity.id,
                        ),
                        elements: current.elements.filter(
                          element =>
                            element.fromId !== entity.id &&
                            element.toId !== entity.id,
                        ),
                      }))
                    }
                  >
                    <CdsIcon name="X" size="xs" />
                  </button>
                </div>
                <div className="wb-entity-name">
                  {entity.vendorBrand && (
                    <AgentBrandIcon
                      kernelId={normalizeVendorBrand(entity.vendorBrand)}
                      theme={theme}
                      size={16}
                    />
                  )}
                  {page && onOpenEntity ? (
                    <button
                      type="button"
                      className="wb-entity-link"
                      title={label('打开来源记录', 'Open source record')}
                      onClick={() => onOpenEntity(page, entity.entityId)}
                    >
                      {entity.title}
                    </button>
                  ) : (
                    <strong>{entity.title}</strong>
                  )}
                </div>
                <p>{entity.subtitle}</p>
                <span className="suite-pill" data-source={source?.kind}>
                  {status}
                </span>
              </article>
            );
          })}
        </div>
      </div>
      <div className="wb-controls">
        <div
          className="wb-toolbar"
          role="toolbar"
          aria-label={label('白板工具', 'Whiteboard tools')}
        >
          <div className="wb-tool-group">
            <button
              type="button"
              className="cds-btn is-sm wb-icon-tool"
              title={label('选择', 'Select')}
              aria-label={label('选择', 'Select')}
              aria-pressed={!handMode}
              onClick={() => setHandMode(false)}
            >
              <CdsIcon name="Cursor" size="xs" />
            </button>
            <button
              type="button"
              className="cds-btn is-sm wb-icon-tool"
              title={label('平移', 'Pan')}
              aria-label={label('平移', 'Pan')}
              aria-pressed={handMode}
              onClick={() => setHandMode(true)}
            >
              <CdsIcon name="Hand" size="xs" />
            </button>
          </div>
          <div className="wb-tool-group">
            <button
              type="button"
              className="cds-btn is-sm wb-icon-tool"
              title={label('添加便签', 'Add note')}
              aria-label={label('添加便签', 'Add note')}
              onClick={() => addElement('sticky')}
            >
              <CdsIcon name="Note" size="xs" />
            </button>
            <select
              className="wb-tone-select"
              title={label('便签颜色', 'Note color')}
              aria-label={label('便签颜色', 'Note color')}
              value={tone}
              onChange={event =>
                setTone(
                  event.currentTarget.value as NonNullable<
                    WhiteboardElement['tone']
                  >,
                )
              }
            >
              <option value="blue">{label('蓝色', 'Blue')}</option>
              <option value="green">{label('绿色', 'Green')}</option>
              <option value="amber">{label('黄色', 'Amber')}</option>
            </select>
            <button
              type="button"
              className="cds-btn is-sm wb-icon-tool"
              title={label('添加文字', 'Add text')}
              aria-label={label('添加文字', 'Add text')}
              onClick={() => addElement('text')}
            >
              <CdsIcon name="TextAa" size="xs" />
            </button>
            <button
              type="button"
              className="cds-btn is-sm wb-icon-tool"
              title={label('添加分区框', 'Add section')}
              aria-label={label('添加分区框', 'Add section')}
              onClick={() => addElement('frame')}
            >
              <CdsIcon name="Frame" size="xs" />
            </button>
          </div>
          <div className="wb-tool-group">
            <button
              type="button"
              className="cds-btn is-sm wb-icon-tool"
              title={label('缩小', 'Zoom out')}
              aria-label={label('缩小', 'Zoom out')}
              onClick={() => zoomCenter(1 / 1.2)}
            >
              <CdsIcon name="Minus" size="xs" />
            </button>
            <output aria-label={label('缩放比例', 'Zoom level')}>
              {Math.round(view.zoom * 100)}%
            </output>
            <button
              type="button"
              className="cds-btn is-sm wb-icon-tool"
              title={label('放大', 'Zoom in')}
              aria-label={label('放大', 'Zoom in')}
              onClick={() => zoomCenter(1.2)}
            >
              <CdsIcon name="Add" size="xs" />
            </button>
            <button
              type="button"
              className="cds-btn is-sm wb-icon-tool"
              title={label('适配内容', 'Fit content')}
              aria-label={label('适配内容', 'Fit content')}
              onClick={fit}
            >
              <CdsIcon name="Expand" size="xs" />
            </button>
          </div>
        </div>
        <div className="wb-navigation">
          {!trayOpen && (
            <button
              type="button"
              className="cds-btn is-sm wb-tray-toggle"
              aria-expanded={trayOpen}
              aria-controls="whiteboard-entity-tray"
              onPointerDown={event => event.preventDefault()}
              onClick={() => setTrayOpen(true)}
            >
              <CdsIcon name="Add" size="xs" />{' '}
              {label('工程实体', 'Engineering entities')}
            </button>
          )}
          {overview && (
            <button
              type="button"
              className="wb-overview"
              data-testid="whiteboard-overview"
              aria-label={label('画布全览', 'Canvas overview')}
              title={label(
                '画布全览 · 点击定位',
                'Canvas overview · Click to navigate',
              )}
              onClick={event => {
                if (!event.detail) {
                  fit();
                  return;
                }
                const rect = event.currentTarget
                  .querySelector('svg')
                  ?.getBoundingClientRect();
                if (!rect?.width || !rect.height) return;
                navigateTo({
                  x:
                    (((event.clientX - rect.left) * OVERVIEW_WIDTH) /
                      rect.width -
                      overview.x) /
                    overview.scale,
                  y:
                    (((event.clientY - rect.top) * OVERVIEW_HEIGHT) /
                      rect.height -
                      overview.y) /
                    overview.scale,
                });
              }}
              onKeyDown={event => {
                const dx =
                  Number(event.key === 'ArrowRight') -
                  Number(event.key === 'ArrowLeft');
                const dy =
                  Number(event.key === 'ArrowDown') -
                  Number(event.key === 'ArrowUp');
                if (!dx && !dy) return;
                event.preventDefault();
                navigateTo({
                  x:
                    (viewportSize.width * (0.5 + dx * 0.25) - view.x) /
                    view.zoom,
                  y:
                    (viewportSize.height * (0.5 + dy * 0.25) - view.y) /
                    view.zoom,
                });
              }}
            >
              <svg
                aria-hidden="true"
                viewBox={`0 0 ${OVERVIEW_WIDTH} ${OVERVIEW_HEIGHT}`}
              >
                {overviewItems.map(item => {
                  const point = worldPosition(item, moving);
                  const kind = 'entityType' in item ? 'entity' : item.kind;
                  return (
                    <rect
                      key={item.id}
                      className="wb-overview-item"
                      data-kind={kind}
                      data-tone={'tone' in item ? item.tone : undefined}
                      x={overview.x + point.x * overview.scale}
                      y={overview.y + point.y * overview.scale}
                      width={Math.max(1.5, item.width * overview.scale)}
                      height={Math.max(1.5, itemHeight(item) * overview.scale)}
                      rx="1"
                    />
                  );
                })}
                <rect
                  className="wb-overview-range"
                  data-testid="whiteboard-visible-range"
                  {...overview.visible}
                  rx="2"
                />
              </svg>
            </button>
          )}
        </div>
      </div>
      {trayOpen && (
        <aside className="wb-tray" id="whiteboard-entity-tray">
          <div className="wb-tray-heading">
            <strong>{label('工程实体', 'Engineering entities')}</strong>
            <button
              type="button"
              className="cds-btn is-sm wb-icon-tool"
              aria-label={label('关闭实体托盘', 'Close entity tray')}
              onClick={() => setTrayOpen(false)}
            >
              <CdsIcon name="X" size="xs" />
            </button>
          </div>
          <label className="wb-search">
            <CdsIcon name="Search" size="xs" />
            <input
              type="search"
              value={trayQuery}
              onChange={event => setTrayQuery(event.currentTarget.value)}
              aria-label={label('搜索实体', 'Search entities')}
              placeholder={label('搜索实体…', 'Search entities…')}
            />
          </label>
          <div className="wb-tray-scroll">
            {groups.map(group => {
              const cards = group.cards.filter(entity =>
                `${entity.title} ${entity.subtitle}`
                  .toLocaleLowerCase()
                  .includes(query),
              );
              if (!cards.length) return null;
              return (
                <section key={group.label}>
                  <h2>{group.label}</h2>
                  {cards.map(entity => (
                    <button
                      key={entity.entityId}
                      type="button"
                      className="wb-tray-card"
                      onClick={() => addEntity(entity)}
                    >
                      <span>
                        <strong>{entity.title}</strong>
                        <small>{entity.subtitle}</small>
                      </span>
                      <CdsIcon name="Add" size="xs" />
                    </button>
                  ))}
                </section>
              );
            })}
          </div>
        </aside>
      )}
    </div>
  );
}
