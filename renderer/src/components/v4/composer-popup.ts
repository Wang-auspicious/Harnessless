export interface AnchoredPopupPos {
  readonly left: number;
  readonly top?: number;
  readonly bottom?: number;
}

export function anchorAboveRect(
  triggerEl: HTMLElement | null,
  estWidth: number,
  estHeight: number,
  alignRight = false,
): AnchoredPopupPos {
  if (!triggerEl) {
    return {left: 16, bottom: 48};
  }
  const rect = triggerEl.getBoundingClientRect();
  const margin = 10;
  const rawLeft = alignRight ? rect.right - estWidth : rect.left;
  const left = Math.max(
    margin,
    Math.min(rawLeft, window.innerWidth - estWidth - margin),
  );
  // Anchor bottom-edge directly 6px above the clicked trigger button (exact
  // Auto-grow straight up from the bottom control row.
  if (rect.top >= Math.min(180, estHeight + 48)) {
    return {
      left: Math.round(left),
      bottom: Math.max(8, Math.round(window.innerHeight - rect.top + 6)),
    };
  }
  return {
    left: Math.round(left),
    top: Math.round(
      Math.min(
        rect.bottom + 6,
        Math.max(42, window.innerHeight - estHeight - margin),
      ),
    ),
  };
}

export function popupPosToStyle(pos: AnchoredPopupPos): React.CSSProperties {
  if (pos.bottom !== undefined) {
    return {left: pos.left, bottom: pos.bottom, top: 'auto'};
  }
  return {left: pos.left, top: pos.top ?? 200};
}
