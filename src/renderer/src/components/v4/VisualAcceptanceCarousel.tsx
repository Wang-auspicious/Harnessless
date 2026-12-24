import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from 'react';
import type {AcceptanceVisualArtifact} from '../../../../shared/acceptance-digest.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

type CompareMode = 'compare' | 'after' | 'before' | 'side-by-side';

export interface VisualAcceptanceCarouselProps {
  readonly artifacts: readonly AcceptanceVisualArtifact[];
  readonly images: Readonly<Record<string, string>>;
  readonly language: StudioLang;
  readonly compact?: boolean;
  readonly onOpenFullscreen?: (relPath: string) => void;
}

async function dataUrlToPngBlob(dataUrl: string): Promise<Blob> {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  if (blob.type === 'image/png') return blob;
  return new Promise<Blob>((resolveBlob, rejectBlob) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolveBlob(blob);
        return;
      }
      ctx.drawImage(img, 0, 0);
      canvas.toBlob(png => {
        resolveBlob(png ?? blob);
      }, 'image/png');
    };
    img.onerror = () => rejectBlob(new Error('Image decode failed'));
    img.src = dataUrl;
  });
}

function downloadDataUrl(dataUrl: string, fileName: string): void {
  const anchor = document.createElement('a');
  anchor.href = dataUrl;
  anchor.download = fileName || 'visual-evidence.png';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

function fileNameFromRelPath(relPath: string, fallback: string): string {
  const seg = relPath.split('/').at(-1);
  return seg && seg.trim() ? seg : fallback;
}

export function VisualAcceptanceCarousel({
  artifacts,
  images,
  language,
  compact = false,
  onOpenFullscreen,
}: VisualAcceptanceCarouselProps): ReactElement | null {
  const [activeIndex, setActiveIndex] = useState(0);
  const [compareMode, setCompareMode] = useState<CompareMode>('compare');
  const [splitPct, setSplitPct] = useState(50);
  const [dragging, setDragging] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<
    'idle' | 'copied' | 'failed'
  >('idle');

  const curtainRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  const total = artifacts.length;
  const safeIndex = Math.max(0, Math.min(activeIndex, Math.max(0, total - 1)));
  const current = artifacts[safeIndex];

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        menuRef.current &&
        event.target instanceof Node &&
        !menuRef.current.contains(event.target)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const selectIndex = useCallback(
    (nextIndex: number) => {
      const clamped = Math.max(0, Math.min(nextIndex, Math.max(0, total - 1)));
      setActiveIndex(clamped);
      setMenuOpen(false);
      setSplitPct(50);
      setCopyFeedback('idle');
    },
    [total],
  );

  const updateSplitFromClientX = useCallback((clientX: number) => {
    const el = curtainRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const next = ((clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.max(0, Math.min(100, next)));
  }, []);

  if (!current) return null;

  const hasBefore = Boolean(current.beforeRelPath);
  const effectiveMode: CompareMode = hasBefore ? compareMode : 'after';
  const afterSrc = images[current.relPath] ?? '';
  const beforeSrc = current.beforeRelPath
    ? (images[current.beforeRelPath] ?? '')
    : '';
  const afterLoaded = current.relPath in images;
  const beforeLoaded = current.beforeRelPath
    ? current.beforeRelPath in images
    : true;

  const activeRelPath =
    effectiveMode === 'before' && current.beforeRelPath
      ? current.beforeRelPath
      : current.relPath;
  const activeSrc =
    effectiveMode === 'before' && current.beforeRelPath ? beforeSrc : afterSrc;
  const activeFileName =
    effectiveMode === 'before' && current.beforeRelPath
      ? fileNameFromRelPath(current.beforeRelPath, current.fileName)
      : current.fileName;

  const handleCarouselKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.getAttribute('role') === 'slider')
    ) {
      return;
    }
    if (event.key === 'ArrowLeft' && safeIndex > 0) {
      event.preventDefault();
      selectIndex(safeIndex - 1);
    } else if (event.key === 'ArrowRight' && safeIndex < total - 1) {
      event.preventDefault();
      selectIndex(safeIndex + 1);
    }
  };

  const handleCurtainPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    updateSplitFromClientX(event.clientX);
  };

  const handleCurtainPointerMove = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (!dragging) return;
    updateSplitFromClientX(event.clientX);
  };

  const handleCurtainPointerEnd = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (!dragging) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
  };

  const handleSliderKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 1 : 5;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      event.stopPropagation();
      setSplitPct(prev => Math.max(0, prev - step));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      setSplitPct(prev => Math.min(100, prev + step));
    } else if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      setSplitPct(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      setSplitPct(100);
    }
  };

  const scheduleFeedbackReset = () => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setCopyFeedback('idle');
    }, 1800);
  };

  const handleCopyImage = async () => {
    if (!activeSrc) return;
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        'write' in navigator.clipboard &&
        typeof ClipboardItem !== 'undefined'
      ) {
        const pngBlob = await dataUrlToPngBlob(activeSrc);
        await navigator.clipboard.write([
          new ClipboardItem({'image/png': pngBlob}),
        ]);
      } else if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(activeRelPath);
      } else {
        throw new Error('Clipboard unavailable');
      }
      setCopyFeedback('copied');
      scheduleFeedbackReset();
      setMenuOpen(false);
    } catch {
      setCopyFeedback('failed');
      scheduleFeedbackReset();
    }
  };

  const handleSaveImage = () => {
    if (!activeSrc) return;
    downloadDataUrl(activeSrc, activeFileName);
    setMenuOpen(false);
  };

  const handleFullscreen = () => {
    setMenuOpen(false);
    onOpenFullscreen?.(activeRelPath);
  };

  const displayCaption =
    effectiveMode === 'before' && current.beforeCaption
      ? current.beforeCaption
      : current.caption;

  const viewportLabel =
    current.viewport === 'mobile'
      ? t(language, '移动端', 'Mobile')
      : current.viewport === 'desktop'
        ? t(language, '桌面端', 'Desktop')
        : null;
  const themeLabel =
    current.theme === 'dark'
      ? t(language, '暗色', 'Dark')
      : current.theme === 'light'
        ? t(language, '亮色', 'Light')
        : null;

  const renderPlaceholder = (loaded: boolean) => (
    <div className="vac-placeholder">
      <span>
        {loaded
          ? t(language, '截图加载失败', 'Image unavailable')
          : t(language, '加载实机截图中…', 'Loading screenshot…')}
      </span>
    </div>
  );

  return (
    <section
      className={`vac-root${compact ? ' is-compact' : ''}`}
      data-testid="visual-acceptance-carousel"
      tabIndex={0}
      aria-roledescription="carousel"
      aria-label={t(language, '视觉验收轮播', 'Visual acceptance carousel')}
      onKeyDown={handleCarouselKeyDown}
    >
      {/* Top navigation bar: Previous | Progress Dots | Next */}
      <div className="vac-nav">
        <button
          type="button"
          className="vac-nav-pill"
          data-testid="vac-prev-btn"
          disabled={safeIndex <= 0}
          aria-label={t(language, '上一张截图', 'Previous screenshot')}
          onClick={() => selectIndex(safeIndex - 1)}
        >
          <CdsIcon name="CaretLeft" size="xs" />
          <span>Previous</span>
        </button>

        <div
          className="vac-dots"
          role="tablist"
          aria-label={t(language, '截图进度', 'Slide progress')}
        >
          {artifacts.map((art, idx) => {
            const isActive = idx === safeIndex;
            return (
              <button
                key={art.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={`${idx + 1} / ${total}: ${art.caption}`}
                className={`vac-dot${isActive ? ' is-active' : ''}`}
                data-testid={`vac-dot-${idx}`}
                onClick={() => selectIndex(idx)}
              />
            );
          })}
        </div>

        <button
          type="button"
          className="vac-nav-pill"
          data-testid="vac-next-btn"
          disabled={safeIndex >= total - 1}
          aria-label={t(language, '下一张截图', 'Next screenshot')}
          onClick={() => selectIndex(safeIndex + 1)}
        >
          <span>Next</span>
          <CdsIcon name="CaretRight" size="xs" />
        </button>
      </div>

      {/* Before / After segmented mode switcher */}
      {hasBefore ? (
        <div
          className="vac-compare-bar"
          role="tablist"
          aria-label={t(language, '对比视图模式', 'Comparison view mode')}
          data-testid="vac-compare-bar"
        >
          {(
            [
              ['compare', '卷帘对比', 'Compare'],
              ['after', '改后', 'After'],
              ['before', '改前', 'Before'],
              ['side-by-side', '并排', 'Side-by-Side'],
            ] as const
          ).map(([mode, zh, en]) => (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={effectiveMode === mode}
              className={`vac-compare-tab${effectiveMode === mode ? ' is-active' : ''}`}
              data-testid={`vac-mode-${mode}`}
              onClick={() => setCompareMode(mode)}
            >
              {t(language, zh, en)}
            </button>
          ))}
        </div>
      ) : null}

      {/* Main image canvas frame */}
      <div className="vac-stage-shell">
        <div className="vac-menu-anchor" ref={menuRef}>
          {copyFeedback !== 'idle' ? (
            <span
              className={`vac-copy-toast${copyFeedback === 'failed' ? ' is-error' : ''}`}
              role="status"
            >
              {copyFeedback === 'copied'
                ? t(language, '已复制', 'Copied')
                : t(language, '复制失败', 'Copy failed')}
            </span>
          ) : null}
          <button
            type="button"
            className="vac-menu-trigger"
            data-testid="vac-menu-btn"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={t(language, '更多操作', 'More actions')}
            onClick={() => setMenuOpen(open => !open)}
          >
            <CdsIcon name="DotsVertical" size="small" />
          </button>

          {menuOpen ? (
            <div
              className="vac-menu-popover"
              role="menu"
              data-testid="vac-menu-popover"
            >
              <button
                type="button"
                role="menuitem"
                className="vac-menu-item"
                disabled={!activeSrc}
                onClick={() => void handleCopyImage()}
              >
                <CdsIcon
                  name={copyFeedback === 'copied' ? 'Check' : 'Copy'}
                  size="xs"
                />
                <span>
                  {copyFeedback === 'copied'
                    ? t(language, '已复制', 'Copied')
                    : t(language, '复制图片', 'Copy Image')}
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="vac-menu-item"
                disabled={!activeSrc}
                onClick={handleSaveImage}
              >
                <CdsIcon name="Download" size="xs" />
                <span>{t(language, '保存图片', 'Save Image')}</span>
              </button>
              {onOpenFullscreen ? (
                <button
                  type="button"
                  role="menuitem"
                  className="vac-menu-item"
                  disabled={!activeSrc}
                  onClick={handleFullscreen}
                >
                  <CdsIcon name="Expand" size="xs" />
                  <span>{t(language, '全屏查看', 'Fullscreen')}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="vac-stage" data-mode={effectiveMode}>
          {effectiveMode === 'compare' && hasBefore ? (
            afterSrc && beforeSrc ? (
              <div
                ref={curtainRef}
                className={`vac-curtain${dragging ? ' is-dragging' : ''}`}
                data-testid="vac-curtain"
                style={{'--vac-split': `${splitPct}%`} as CSSProperties}
                onPointerDown={handleCurtainPointerDown}
                onPointerMove={handleCurtainPointerMove}
                onPointerUp={handleCurtainPointerEnd}
                onPointerCancel={handleCurtainPointerEnd}
                onDoubleClick={() => onOpenFullscreen?.(current.relPath)}
              >
                <img
                  src={afterSrc}
                  alt={current.caption}
                  className="vac-curtain-after"
                  draggable={false}
                />
                <img
                  src={beforeSrc}
                  alt={current.beforeCaption ?? current.caption}
                  className="vac-curtain-before"
                  draggable={false}
                />
                <span
                  className={`vac-corner-pill is-before${splitPct < 14 ? ' is-faded' : ''}`}
                >
                  Before
                </span>
                <span
                  className={`vac-corner-pill is-after${splitPct > 86 ? ' is-faded' : ''}`}
                >
                  After
                </span>
                <div className="vac-curtain-divider" aria-hidden="true" />
                <div
                  className="vac-curtain-handle"
                  role="slider"
                  tabIndex={0}
                  aria-label={t(
                    language,
                    '调整改前改后对比分割位置',
                    'Adjust before and after comparison split',
                  )}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(splitPct)}
                  onKeyDown={handleSliderKeyDown}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M5.75 4.5 2.5 8l3.25 3.5M10.25 4.5 13.5 8l-3.25 3.5"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(splitPct)}
                  aria-label={t(
                    language,
                    '对比卷帘百分比',
                    'Comparison split percentage',
                  )}
                  className="vac-sr-range"
                  tabIndex={-1}
                  onChange={e => setSplitPct(Number(e.target.value))}
                />
              </div>
            ) : afterSrc && beforeLoaded ? (
              <div className="vac-single-frame">
                <img
                  src={afterSrc}
                  alt={current.caption}
                  onClick={() => onOpenFullscreen?.(current.relPath)}
                />
                <span className="vac-corner-pill is-after">After</span>
              </div>
            ) : (
              renderPlaceholder(afterLoaded && beforeLoaded)
            )
          ) : effectiveMode === 'side-by-side' && hasBefore ? (
            <div className="vac-side-by-side" data-testid="vac-side-by-side">
              <div className="vac-side-pane">
                <span className="vac-corner-pill is-before">Before</span>
                {beforeSrc ? (
                  <img
                    src={beforeSrc}
                    alt={current.beforeCaption ?? current.caption}
                    onClick={() =>
                      current.beforeRelPath &&
                      onOpenFullscreen?.(current.beforeRelPath)
                    }
                  />
                ) : (
                  renderPlaceholder(beforeLoaded)
                )}
              </div>
              <div className="vac-side-pane">
                <span className="vac-corner-pill is-after">After</span>
                {afterSrc ? (
                  <img
                    src={afterSrc}
                    alt={current.caption}
                    onClick={() => onOpenFullscreen?.(current.relPath)}
                  />
                ) : (
                  renderPlaceholder(afterLoaded)
                )}
              </div>
            </div>
          ) : (
            <div className="vac-single-frame">
              {activeSrc ? (
                <img
                  src={activeSrc}
                  alt={displayCaption}
                  onClick={() => onOpenFullscreen?.(activeRelPath)}
                />
              ) : (
                renderPlaceholder(
                  effectiveMode === 'before' ? beforeLoaded : afterLoaded,
                )
              )}
              {hasBefore ? (
                <span
                  className={`vac-corner-pill ${effectiveMode === 'before' ? 'is-before' : 'is-after'}`}
                >
                  {effectiveMode === 'before' ? 'Before' : 'After'}
                </span>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {/* Centered caption + subtle metadata */}
      <footer className="vac-caption-block">
        <div className="vac-caption-text" data-testid="vac-caption">
          {displayCaption}
        </div>
        <div className="vac-meta-row">
          {viewportLabel ? (
            <span className="vac-meta-chip">{viewportLabel}</span>
          ) : null}
          {themeLabel ? (
            <span className="vac-meta-chip">{themeLabel}</span>
          ) : null}
          {hasBefore ? (
            <span className="vac-meta-chip">Before / After</span>
          ) : null}
          <span className="vac-meta-counter">
            {safeIndex + 1} / {total}
          </span>
        </div>
      </footer>
    </section>
  );
}
