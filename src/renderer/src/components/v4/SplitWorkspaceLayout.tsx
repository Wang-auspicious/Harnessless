import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface SplitWorkspaceLayoutProps {
  readonly primaryTitle: string;
  readonly secondaryTitle: string;
  readonly primaryPane: ReactNode;
  readonly secondaryPane: ReactNode;
  readonly language: StudioLang;
  readonly focusedPane: 'primary' | 'secondary';
  readonly onFocusPane: (pane: 'primary' | 'secondary') => void;
  readonly onSwapPanes?: () => void;
  readonly onCloseSplit: () => void;
  readonly onDropThread?: (
    threadId: string,
    zone: 'primary' | 'secondary' | 'swap',
  ) => void;
}

const MIN_WEIGHT = 0.25;
const MAX_WEIGHT = 0.75;

/**
 * Resizable 2-pane fractional split workbench (`fr` weights + `role="separator"` + drop overlay).
 */
export function SplitWorkspaceLayout({
  primaryTitle,
  secondaryTitle,
  primaryPane,
  secondaryPane,
  language,
  focusedPane,
  onFocusPane,
  onSwapPanes,
  onCloseSplit,
  onDropThread,
}: SplitWorkspaceLayoutProps): ReactElement {
  const [weightA, setWeightA] = useState(0.5);
  const [draggingResizer, setDraggingResizer] = useState(false);
  const [dropZone, setDropZone] = useState<'primary' | 'secondary' | null>(
    null,
  );
  const containerRef = useRef<HTMLDivElement>(null);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDraggingResizer(true);
    },
    [],
  );

  useEffect(() => {
    if (!draggingResizer) return;
    const onMove = (event: PointerEvent) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const ratio = (event.clientX - rect.left) / rect.width;
      const clamped = Math.max(MIN_WEIGHT, Math.min(MAX_WEIGHT, ratio));
      setWeightA(clamped);
    };
    const onUp = () => setDraggingResizer(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingResizer]);

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (
      !event.dataTransfer.types.includes('application/x-harnessless-thread')
    ) {
      return;
    }
    event.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setDropZone(
      event.clientX < rect.left + rect.width / 2 ? 'primary' : 'secondary',
    );
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    const threadId = event.dataTransfer.getData(
      'application/x-harnessless-thread',
    );
    const zone = dropZone;
    setDropZone(null);
    if (threadId && zone && onDropThread) {
      event.preventDefault();
      onDropThread(threadId, zone);
    }
  };

  return (
    <div
      ref={containerRef}
      className={`cds-split-workspace${draggingResizer ? ' is-resizing' : ''}`}
      data-testid="split-workspace-layout"
      style={{
        gridTemplateColumns: `${weightA}fr 5px ${1 - weightA}fr`,
      }}
      onDragOver={handleDragOver}
      onDragLeave={() => setDropZone(null)}
      onDrop={handleDrop}
    >
      <section
        className={`cds-split-pane${focusedPane === 'primary' ? ' is-focused' : ''}`}
        data-testid="split-pane-primary"
        onMouseDown={() => onFocusPane('primary')}
      >
        <div className="cds-split-pane-bar">
          <span className="cds-split-pane-title" title={primaryTitle}>
            {primaryTitle}
          </span>
        </div>
        <div className="cds-split-pane-body">{primaryPane}</div>
        {dropZone === 'primary' ? (
          <div className="dframe-drop-overlay" aria-hidden="true">
            <div className="dframe-drop-overlay-badge">
              {t(language, '在此打开', 'Open here')}
            </div>
          </div>
        ) : null}
      </section>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t(language, '调整分屏比例', 'Resize split panes')}
        aria-valuenow={Math.round(weightA * 100)}
        aria-valuemin={25}
        aria-valuemax={75}
        tabIndex={0}
        className="cds-split-resizer"
        data-testid="split-pane-resizer"
        onPointerDown={handlePointerDown}
        onDoubleClick={() => setWeightA(0.5)}
        onKeyDown={event => {
          if (event.key === 'ArrowLeft') {
            setWeightA(prev => Math.max(MIN_WEIGHT, prev - 0.05));
          } else if (event.key === 'ArrowRight') {
            setWeightA(prev => Math.min(MAX_WEIGHT, prev + 0.05));
          }
        }}
      />

      <section
        className={`cds-split-pane${focusedPane === 'secondary' ? ' is-focused' : ''}`}
        data-testid="split-pane-secondary"
        onMouseDown={() => onFocusPane('secondary')}
      >
        <div className="cds-split-pane-bar">
          <span className="cds-split-pane-title" title={secondaryTitle}>
            {secondaryTitle}
          </span>
          <div className="cds-split-pane-actions">
            {onSwapPanes ? (
              <button
                type="button"
                className="cds-split-icon-btn"
                title={t(language, '交换左右分屏', 'Swap split panes')}
                onClick={onSwapPanes}
              >
                <CdsIcon name="ArrowRightLeft" size="xs" />
              </button>
            ) : null}
            <button
              type="button"
              className="cds-split-icon-btn"
              data-testid="split-pane-close-btn"
              title={t(language, '关闭分屏', 'Close split view')}
              onClick={onCloseSplit}
            >
              <CdsIcon name="X" size="xs" />
            </button>
          </div>
        </div>
        <div className="cds-split-pane-body">{secondaryPane}</div>
        {dropZone === 'secondary' ? (
          <div className="dframe-drop-overlay" aria-hidden="true">
            <div className="dframe-drop-overlay-badge">
              {t(language, '分屏打开', 'Split view')}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
