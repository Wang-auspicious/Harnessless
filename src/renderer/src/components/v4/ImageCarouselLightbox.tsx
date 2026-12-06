import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type ReactElement,
} from 'react';
import {resolveApiMediaUrl} from '../../api/v4-client.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface LightboxImageItem {
  readonly src: string;
  readonly alt: string;
  readonly fileName?: string;
}

export interface ImageCarouselLightboxProps {
  readonly images: readonly LightboxImageItem[];
  readonly activeIndex: number;
  readonly language?: StudioLang;
  readonly onChangeIndex: (nextIndex: number) => void;
  readonly onClose: () => void;
  readonly onCopy?: (image: LightboxImageItem) => void;
  readonly onSave?: (image: LightboxImageItem) => void;
}

export function ImageCarouselLightbox({
  images,
  activeIndex,
  language = 'zh-CN',
  onChangeIndex,
  onClose,
  onCopy,
  onSave,
}: ImageCarouselLightboxProps): ReactElement | null {
  const total = images.length;
  const safeIndex = Math.max(0, Math.min(activeIndex, total - 1));
  const current = images[safeIndex];
  const prevItem = safeIndex > 0 ? images[safeIndex - 1] : undefined;
  const nextItem = safeIndex < total - 1 ? images[safeIndex + 1] : undefined;
  const [naturalSize, setNaturalSize] = useState<{
    readonly src: string;
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));

  useEffect(() => {
    const onResize = () =>
      setViewport({width: window.innerWidth, height: window.innerHeight});
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowLeft' && safeIndex > 0) {
        event.preventDefault();
        onChangeIndex(safeIndex - 1);
      } else if (event.key === 'ArrowRight' && safeIndex < total - 1) {
        event.preventDefault();
        onChangeIndex(safeIndex + 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, onChangeIndex, safeIndex, total]);

  if (!current) return null;

  const displayName = current.fileName || current.alt || 'image.png';
  const resolvedCurrentSrc = resolveApiMediaUrl(current.src) ?? current.src;
  const maxStageW = Math.max(
    320,
    Math.min(viewport.width - 240, viewport.width * 0.78),
  );
  const maxStageH = Math.max(
    240,
    Math.min(viewport.height - 136, viewport.height * 0.8),
  );
  const matchedSize =
    naturalSize && naturalSize.src === resolvedCurrentSrc ? naturalSize : null;
  const fittedStyle = matchedSize
    ? (() => {
        const scale = Math.min(
          maxStageW / Math.max(1, matchedSize.width),
          maxStageH / Math.max(1, matchedSize.height),
        );
        return {
          width: Math.round(matchedSize.width * scale),
          height: Math.round(matchedSize.height * scale),
        };
      })()
    : {
        width: Math.round(maxStageW),
        height: 'auto' as const,
      };

  return (
    <div
      className="cds-carousel-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={displayName}
      data-testid="image-carousel-lightbox"
      onClick={onClose}
    >
      <button
        type="button"
        className="cds-carousel-close"
        aria-label={t(language, '关闭图片预览', 'Close image preview')}
        data-testid="lightbox-close-btn"
        onClick={event => {
          event.stopPropagation();
          onClose();
        }}
      >
        <CdsIcon name="X" size="small" />
      </button>

      <div
        className="cds-carousel-stage"
        onClick={event => event.stopPropagation()}
      >
        {prevItem ? (
          <button
            type="button"
            className="cds-carousel-peek is-left"
            aria-label={t(language, '上一张图片', 'Previous image')}
            onClick={() => onChangeIndex(safeIndex - 1)}
          >
            <img src={resolveApiMediaUrl(prevItem.src)} alt={prevItem.alt} />
          </button>
        ) : (
          <div className="cds-carousel-peek-spacer" aria-hidden="true" />
        )}

        <div className="cds-carousel-frame">
          <img
            src={resolvedCurrentSrc}
            alt={displayName}
            style={fittedStyle}
            data-testid="lightbox-active-image"
            onLoad={event => {
              const img = event.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setNaturalSize({
                  src: resolvedCurrentSrc,
                  width: img.naturalWidth,
                  height: img.naturalHeight,
                });
              }
            }}
          />
        </div>

        {nextItem ? (
          <button
            type="button"
            className="cds-carousel-peek is-right"
            aria-label={t(language, '下一张图片', 'Next image')}
            onClick={() => onChangeIndex(safeIndex + 1)}
          >
            <img src={resolveApiMediaUrl(nextItem.src)} alt={nextItem.alt} />
          </button>
        ) : (
          <div className="cds-carousel-peek-spacer" aria-hidden="true" />
        )}
      </div>

      <div
        className="cds-carousel-footer"
        onClick={event => event.stopPropagation()}
      >
        <span className="cds-carousel-filename" title={displayName}>
          {displayName}
        </span>

        {total > 1 ? (
          <div className="cds-carousel-pager" data-testid="lightbox-pager">
            <button
              type="button"
              className="cds-carousel-nav-btn"
              disabled={safeIndex <= 0}
              aria-label={t(language, '上一张', 'Previous')}
              onClick={() => onChangeIndex(safeIndex - 1)}
            >
              <CdsIcon name="CaretLeft" size="xs" />
            </button>
            <span className="cds-carousel-counter">
              {safeIndex + 1} of {total}
            </span>
            <button
              type="button"
              className="cds-carousel-nav-btn"
              disabled={safeIndex >= total - 1}
              aria-label={t(language, '下一张', 'Next')}
              onClick={() => onChangeIndex(safeIndex + 1)}
            >
              <CdsIcon name="CaretRight" size="xs" />
            </button>
          </div>
        ) : null}
        {onCopy || onSave ? (
          <div className="quality-acceptance-actions">
            {onCopy && (
              <button
                className="cds-carousel-nav-btn"
                type="button"
                onClick={() => onCopy(current)}
              >
                {t(language, '复制图片', 'Copy image')}
              </button>
            )}
            {onSave && (
              <button
                className="cds-carousel-nav-btn"
                type="button"
                onClick={() => onSave(current)}
              >
                {t(language, '保存图片', 'Save image')}
              </button>
            )}
          </div>
        ) : (
          <span className="cds-carousel-footer-spacer" aria-hidden="true" />
        )}
      </div>
    </div>
  );
}

export interface ImageHoverThumbStripProps {
  readonly images: readonly LightboxImageItem[];
  readonly maxVisible?: number;
  readonly onOpenLightbox?: (
    images: readonly LightboxImageItem[],
    index: number,
  ) => void;
}

export function ImageHoverThumbStrip({
  images,
  maxVisible = 4,
  onOpenLightbox,
}: ImageHoverThumbStripProps): ReactElement | null {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, []);

  if (!images.length) return null;
  const visible = images.slice(0, maxVisible);
  const overflow = images.length - visible.length;
  const hovered = hoveredIdx !== null ? images[hoveredIdx] : undefined;

  const scheduleHide = () => {
    if (hideTimerRef.current !== null)
      window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setHoveredIdx(null), 120);
  };
  const cancelHide = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const handleOpen = (event: MouseEvent, idx: number) => {
    event.stopPropagation();
    setHoveredIdx(null);
    onOpenLightbox?.(images, idx);
  };

  const handleKeyDown = (event: ReactKeyboardEvent, idx: number) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      setHoveredIdx(null);
      onOpenLightbox?.(images, idx);
    }
  };

  return (
    <span
      className="cds-tool-thumb-strip"
      data-testid="tool-image-thumb-strip"
      onClick={e => e.stopPropagation()}
      onMouseLeave={scheduleHide}
    >
      {visible.map((img, idx) => (
        <span
          key={`${img.src.slice(0, 32)}-${idx}`}
          role="button"
          tabIndex={0}
          className={`cds-tool-mini-thumb${hoveredIdx === idx ? ' is-hovered' : ''}`}
          data-testid="tool-image-mini-thumb"
          aria-label={img.fileName || img.alt}
          onMouseEnter={() => {
            cancelHide();
            setHoveredIdx(idx);
          }}
          onFocus={() => {
            cancelHide();
            setHoveredIdx(idx);
          }}
          onClick={event => handleOpen(event, idx)}
          onKeyDown={event => handleKeyDown(event, idx)}
        >
          <img
            src={resolveApiMediaUrl(img.src)}
            alt={img.fileName || img.alt}
          />
        </span>
      ))}
      {overflow > 0 ? (
        <span className="cds-tool-thumb-overflow">+{overflow}</span>
      ) : null}

      {hovered && hoveredIdx !== null ? (
        <div
          className="cds-tool-thumb-hovercard"
          data-testid="tool-image-hovercard"
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
          onClick={event => handleOpen(event, hoveredIdx)}
        >
          <div className="cds-tool-thumb-hovercard-media">
            <img
              src={resolveApiMediaUrl(hovered.src)}
              alt={hovered.fileName || hovered.alt}
            />
          </div>
          <div className="cds-tool-thumb-hovercard-foot">
            <span className="cds-tool-thumb-hovercard-name">
              {hovered.fileName || hovered.alt || 'image.png'}
            </span>
            {images.length > 1 ? (
              <span className="cds-tool-thumb-hovercard-count">
                {hoveredIdx + 1} of {images.length}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </span>
  );
}
