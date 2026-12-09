export interface AnchoredPopupPos {
  readonly left: number;
  readonly top?: number;
  readonly bottom?: number;
  readonly maxHeight: number;
}

export interface AnchoredPopupPlacement {
  readonly pos: AnchoredPopupPos;
  readonly side: 'right' | 'left' | 'above' | 'below';
}

const MARGIN = 10;
const GAP = 2;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, Math.max(min, max)));
}

function verticalFromAnchor(anchor: DOMRect): {
  readonly top?: number;
  readonly bottom?: number;
  readonly maxHeight: number;
} {
  const above = anchor.top - GAP - MARGIN;
  const below = window.innerHeight - anchor.bottom - GAP - MARGIN;
  const maxHeight = Math.max(120, Math.floor(Math.max(above, below)));
  if (above >= below) {
    return {
      bottom: Math.round(window.innerHeight - anchor.top + GAP),
      maxHeight,
    };
  }
  return {
    top: Math.round(Math.min(anchor.bottom + GAP, window.innerHeight - MARGIN)),
    maxHeight,
  };
}

function fromHorizontalAnchor(
  anchor: DOMRect,
  width: number,
  estHeight = 320,
): AnchoredPopupPlacement {
  const rightSpace = window.innerWidth - anchor.right - GAP - MARGIN;
  const leftSpace = anchor.left - GAP - MARGIN;
  const side =
    rightSpace >= width || rightSpace >= leftSpace ? 'right' : 'left';
  const left =
    side === 'right'
      ? Math.min(anchor.right + GAP, window.innerWidth - width - MARGIN)
      : Math.max(MARGIN, anchor.left - GAP - width);
  const spaceBelow = window.innerHeight - anchor.top - MARGIN;
  const spaceAbove = anchor.bottom - MARGIN;
  const openUpward =
    spaceBelow < Math.min(estHeight, 260) && spaceAbove > spaceBelow;
  if (openUpward) {
    return {
      pos: {
        left: Math.round(
          clamp(left, MARGIN, window.innerWidth - width - MARGIN),
        ),
        bottom: Math.max(
          MARGIN,
          Math.round(window.innerHeight - anchor.bottom),
        ),
        maxHeight: Math.max(160, Math.floor(spaceAbove)),
      },
      side,
    };
  }
  return {
    pos: {
      left: Math.round(clamp(left, MARGIN, window.innerWidth - width - MARGIN)),
      top: Math.round(Math.min(anchor.top, window.innerHeight - MARGIN)),
      maxHeight: Math.max(160, Math.floor(spaceBelow)),
    },
    side,
  };
}

export function anchorAboveRect(
  triggerEl: HTMLElement | null,
  estWidth: number,
  _estHeight: number,
  alignRight = false,
): AnchoredPopupPos {
  if (!triggerEl) {
    return {left: MARGIN, bottom: 48, maxHeight: window.innerHeight - 96};
  }
  const rect = triggerEl.getBoundingClientRect();
  const width = Math.min(estWidth, window.innerWidth - MARGIN * 2);
  const rawLeft = alignRight ? rect.right - width : rect.left;
  const left = clamp(rawLeft, MARGIN, window.innerWidth - width - MARGIN);
  return {
    left: Math.round(left),
    ...verticalFromAnchor(rect),
  };
}

export function anchorSiblingPopup(
  triggerEl: HTMLElement | null,
  width: number,
  _height: number,
): AnchoredPopupPlacement {
  if (!triggerEl) {
    return {
      pos: {left: MARGIN, bottom: 48, maxHeight: window.innerHeight - 96},
      side: 'right',
    };
  }
  return fromHorizontalAnchor(
    triggerEl.getBoundingClientRect(),
    Math.min(width, window.innerWidth - MARGIN * 2),
    _height,
  );
}

export function popupPosToStyle(pos: AnchoredPopupPos): React.CSSProperties {
  return {
    left: pos.left,
    ...(pos.bottom !== undefined
      ? {bottom: pos.bottom, top: 'auto'}
      : {top: pos.top ?? MARGIN, bottom: 'auto'}),
    maxHeight: pos.maxHeight,
  };
}
