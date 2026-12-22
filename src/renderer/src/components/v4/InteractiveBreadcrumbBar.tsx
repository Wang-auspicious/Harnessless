import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import {createPortal} from 'react-dom';
import type {WorkspaceTabId} from '../../api/v4-types.ts';
import {
  clampMiddleVisualName,
  measureVisualUnits,
} from '../../../../shared/naming-budget.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {BotAvatar} from './bots/BotAvatar.tsx';
import type {
  BreadcrumbMenuEntry,
  BreadcrumbSegment,
  ConversationLampTone,
} from './conversation-breadcrumb-model.ts';
import {resolveProjectDotColor} from './sidebarProjectTree.ts';
import {t, type StudioLang} from './studioLocale.ts';

export type BreadcrumbStatusTone =
  'running' | 'done' | 'paused' | 'attention' | 'failed' | 'idle';

export interface InteractiveBreadcrumbBarProps {
  readonly segments?: readonly BreadcrumbSegment[];
  readonly projectName?: string | null;
  readonly parentTitle?: string | null;
  readonly currentTitle: string;
  readonly statusTone?: BreadcrumbStatusTone;
  readonly statusLabel?: string;
  readonly statusDetail?: string;
  readonly inspectorOpen: boolean;
  readonly activeTab: WorkspaceTabId;
  readonly showFlowButton?: boolean;
  readonly showDocButton?: boolean;
  readonly menuOpen?: boolean;
  readonly language: StudioLang;
  readonly rightExtra?: ReactNode;
  readonly onClickProject?: () => void;
  readonly onClickParent?: () => void;
  readonly onToggleTitleMenu?: () => void;
  readonly onOpenFullTwinGraph?: () => void;
  readonly onToggleFlow?: () => void;
  readonly onToggleDocs?: () => void;
  readonly onSteerAction?: (action: 'pause' | 'continue' | 'retry') => void;
}

function lampTitle(tone: ConversationLampTone, language: StudioLang): string {
  switch (tone) {
    case 'running':
      return t(language, '运行中', 'Running');
    case 'attention':
      return t(language, '等待确认 / 暂停', 'Needs attention');
    case 'error':
      return t(language, '执行失败', 'Failed');
    case 'idle':
      return t(language, '空闲 / 就绪', 'Idle');
  }
}

/**
 * Allocates visual-unit budgets across breadcrumb segments for a given pixel width.
 * Short segments (`<= 8` visual units like `主聊天` or `2 条线程`) keep their full text,
 * while longer segments shrink with middle-ellipsis so both opening & closing characters
 * (including `(fork)` / `Bot`) stay visible even when the right drawer is open.
 */
export function computeBreadcrumbUnitBudgets(
  segments: readonly BreadcrumbSegment[],
  availableWidthPx: number,
): readonly number[] {
  if (segments.length === 0) return [];
  const compact =
    availableWidthPx > 0 &&
    (availableWidthPx < 540 ||
      (segments.length >= 4 && availableWidthPx < 600));
  const UNIT_PX = 7.6; // ~13px font: 1 ASCII unit ≈ 7.6px, 1 CJK char (2 units) ≈ 15.2px
  let fixedChromePx = 20; // safety margin (no trailing `...` / status dot / right buttons)
  const naturalUnits = segments.map((seg, idx) => {
    fixedChromePx += idx > 0 ? (compact ? 10 : 14) : 0; // `>` separator + gap
    fixedChromePx += compact ? 12 : 16; // button padding + internal flex gaps
    if (seg.botAvatar) fixedChromePx += compact ? 18 : 20;
    else if (seg.groupAvatars?.length)
      fixedChromePx += 12 + seg.groupAvatars.slice(0, 2).length * 11;
    else if (seg.previewAvatars?.length)
      fixedChromePx += 10 + seg.previewAvatars.slice(0, 3).length * 10;
    else if (seg.projectColor) fixedChromePx += 12;
    if (typeof seg.countBadge === 'number' && seg.countBadge > 0)
      fixedChromePx += 16;
    if (seg.lamp && (!compact || seg.isLeaf)) fixedChromePx += 11;
    return measureVisualUnits(seg.label.trim());
  });

  const totalNaturalUnits = naturalUnits.reduce((sum, u) => sum + u, 0);
  const availUnits = Math.max(
    segments.length * 4 + 4,
    Math.floor((availableWidthPx - fixedChromePx) / UNIT_PX),
  );
  if (availUnits >= totalNaturalUnits) {
    return naturalUnits.map(u => Math.max(u, 30));
  }

  // Minimum floor per segment: keep short labels intact, reserve extra room for leaf/fork labels.
  const floors = segments.map((seg, idx) => {
    const nat = naturalUnits[idx]!;
    if (nat <= 6) return nat;
    const isFork = /\(fork(?:\s*\d+)?\)|（分叉）$/i.test(seg.label);
    if (seg.isLeaf) return Math.min(nat, isFork ? 14 : 11);
    if (seg.kind === 'master_chat' || seg.kind === 'explorer')
      return Math.min(nat, compact ? 6 : 8);
    return Math.min(nat, compact ? 5 : 8);
  });

  const floorTotal = floors.reduce((sum, u) => sum + u, 0);
  if (floorTotal > availUnits) {
    let over = floorTotal - availUnits;
    for (let i = 0; i < floors.length && over > 0; i += 1) {
      const seg = segments[i]!;
      const minKeep = seg.isLeaf ? 8 : 4;
      const reducible = Math.max(0, floors[i]! - minKeep);
      const cut = Math.min(reducible, over);
      floors[i]! -= cut;
      over -= cut;
    }
  }

  const budgets = [...floors];
  let remaining = availUnits - budgets.reduce((sum, u) => sum + u, 0);
  if (remaining > 0) {
    // Distribute leftover budget weighted toward leaf -> project -> collaborator -> root.
    const weights = segments.map((seg, idx) => {
      if (budgets[idx]! >= naturalUnits[idx]!) return 0;
      if (seg.isLeaf) return 3;
      if (seg.kind === 'project' || seg.kind === 'collaborator') return 1.5;
      return 1;
    });
    for (let pass = 0; pass < 3 && remaining > 0; pass += 1) {
      const activeWeight = weights.reduce<number>(
        (sum, w, idx) => (budgets[idx]! < naturalUnits[idx]! ? sum + w : sum),
        0,
      );
      if (activeWeight <= 0) break;
      let spent = 0;
      for (let i = 0; i < segments.length; i += 1) {
        const deficit = naturalUnits[i]! - budgets[i]!;
        if (deficit <= 0 || weights[i]! <= 0) continue;
        const share = Math.min(
          deficit,
          Math.max(1, Math.floor((remaining * weights[i]!) / activeWeight)),
        );
        budgets[i]! += share;
        spent += share;
      }
      if (spent <= 0) break;
      remaining -= spent;
    }
  }
  return budgets;
}

export function InteractiveBreadcrumbBar({
  segments,
  projectName,
  parentTitle,
  currentTitle,
  menuOpen = false,
  language,
  rightExtra,
  onClickProject,
  onClickParent,
  onToggleTitleMenu,
  onToggleDocs,
}: InteractiveBreadcrumbBarProps): ReactElement {
  const [openSegmentId, setOpenSegmentId] = useState<string | null>(null);
  const [closingSegmentId, setClosingSegmentId] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{top: number; left: number} | null>(
    null,
  );
  const [focusedItemIdx, setFocusedItemIdx] = useState(0);
  const barRef = useRef<HTMLDivElement | null>(null);
  const clusterRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const activeAnchorRef = useRef<HTMLElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const hoverPointRef = useRef<{x: number; y: number} | null>(null);
  const closeAnimTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const openViaRef = useRef<'hover' | 'click' | null>(null);
  const [clusterWidth, setClusterWidth] = useState<number>(720);

  const clearCloseTimer = (): void => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const clearHoverTimer = (): void => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    hoverPointRef.current = null;
  };

  const closeMenuAnimated = (): void => {
    clearHoverTimer();
    clearCloseTimer();
    openViaRef.current = null;
    if (!openSegmentId) return;
    const closingId = openSegmentId;
    setClosingSegmentId(closingId);
    setOpenSegmentId(null);
    activeAnchorRef.current = null;
    if (closeAnimTimerRef.current !== null) {
      window.clearTimeout(closeAnimTimerRef.current);
    }
    closeAnimTimerRef.current = window.setTimeout(() => {
      setClosingSegmentId(prev => (prev === closingId ? null : prev));
      closeAnimTimerRef.current = null;
    }, 175);
  };

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
      if (closeAnimTimerRef.current !== null) {
        window.clearTimeout(closeAnimTimerRef.current);
      }
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = clusterRef.current;
    if (!el) return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setClusterWidth(w);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => update());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const isCompactTrail = Boolean(
    segments?.length &&
    clusterWidth > 0 &&
    (clusterWidth < 540 || (segments.length >= 4 && clusterWidth < 600)),
  );
  const segmentBudgets = segments?.length
    ? computeBreadcrumbUnitBudgets(segments, clusterWidth)
    : [];

  const renderedSegmentId = openSegmentId ?? closingSegmentId;
  const openSegment =
    segments?.find(seg => seg.id === renderedSegmentId) ?? null;
  const isMenuClosing = !openSegmentId && Boolean(closingSegmentId);

  useEffect(() => {
    if (!openSegmentId) return;
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (barRef.current?.contains(target)) return;
      closeMenuAnimated();
    };
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape') closeMenuAnimated();
    };
    const onResize = (): void => closeMenuAnimated();
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [openSegmentId]);

  useEffect(() => {
    if (!openSegmentId || !menuRef.current || !menuPos) return;
    const width = menuRef.current.offsetWidth;
    if (width <= 0) return;
    const maxLeft = Math.max(8, window.innerWidth - width - 12);
    if (menuPos.left > maxLeft) {
      setMenuPos(prev => (prev ? {...prev, left: maxLeft} : prev));
    }
  }, [openSegmentId, menuPos]);

  const openSegmentMenu = (
    seg: BreadcrumbSegment,
    anchor: HTMLElement,
    opts?: {readonly fromHover?: boolean},
  ): void => {
    clearHoverTimer();
    if (!seg.items || seg.items.length === 0) {
      closeMenuAnimated();
      if (!opts?.fromHover) seg.onClick?.();
      return;
    }
    if (openSegmentId === seg.id) {
      if (opts?.fromHover) return;
      if (openViaRef.current === 'hover') {
        openViaRef.current = 'click';
        return;
      }
      closeMenuAnimated();
      return;
    }
    clearCloseTimer();
    openViaRef.current = opts?.fromHover ? 'hover' : 'click';
    if (closeAnimTimerRef.current !== null) {
      window.clearTimeout(closeAnimTimerRef.current);
      closeAnimTimerRef.current = null;
    }
    setClosingSegmentId(null);
    activeAnchorRef.current = anchor;
    const rect = anchor.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - 180));
    const top = Math.min(rect.bottom + 4, window.innerHeight - 120);
    setMenuPos({top, left});
    const activeIdx = Math.max(
      0,
      seg.items.findIndex(item => item.active),
    );
    setFocusedItemIdx(activeIdx);
    setOpenSegmentId(seg.id);
  };

  const scheduleHoverOpen = (
    seg: BreadcrumbSegment,
    anchor: HTMLElement,
    clientX: number,
    clientY: number,
  ): void => {
    if (!seg.items || seg.items.length === 0) return;
    if (openSegmentId === seg.id) return;
    const prevPt = hoverPointRef.current;
    if (
      prevPt &&
      hoverTimerRef.current !== null &&
      Math.hypot(clientX - prevPt.x, clientY - prevPt.y) <= 4
    ) {
      return;
    }
    clearHoverTimer();
    hoverPointRef.current = {x: clientX, y: clientY};
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      openSegmentMenu(seg, anchor, {fromHover: true});
    }, 1000);
  };

  const handleZoneMouseLeave = (nextTarget: EventTarget | null): void => {
    clearHoverTimer();
    if (!openSegmentId) return;
    const node = nextTarget instanceof Node ? nextTarget : null;
    if (
      node &&
      (menuRef.current?.contains(node) ||
        activeAnchorRef.current?.contains(node))
    ) {
      clearCloseTimer();
      return;
    }
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      closeMenuAnimated();
    }, 300);
  };

  const handleSegmentKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    seg: BreadcrumbSegment,
  ): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      openSegmentMenu(seg, event.currentTarget);
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const list = Array.from(
        barRef.current?.querySelectorAll<HTMLButtonElement>(
          '[data-conv-crumb-segment="true"]',
        ) ?? [],
      );
      const idx = list.indexOf(event.currentTarget);
      const next = list[event.key === 'ArrowRight' ? idx + 1 : idx - 1];
      if (idx >= 0 && next) {
        event.preventDefault();
        next.focus();
      }
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const items = openSegment?.items ?? [];
    if (!items.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setFocusedItemIdx(i => (i + 1) % items.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setFocusedItemIdx(i => (i - 1 + items.length) % items.length);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const chosen = items[focusedItemIdx];
      if (chosen) {
        closeMenuAnimated();
        chosen.onSelect();
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeMenuAnimated();
    }
  };

  const cleanProject =
    projectName && !/^sdlc-v4-demo-/i.test(projectName.trim())
      ? projectName.trim()
      : null;

  const renderEntryIcon = (entry: BreadcrumbMenuEntry): ReactElement | null => {
    if (entry.botAvatar) {
      return (
        <span className="cds-crumb-menu-avatar" aria-hidden="true">
          <BotAvatar
            avatar={entry.botAvatar.avatar}
            avatarColor={entry.botAvatar.avatarColor}
            avatarOutfit={entry.botAvatar.avatarOutfit}
            name={entry.botAvatar.name}
            size={18}
            rounded="square"
          />
        </span>
      );
    }
    if (entry.groupAvatars && entry.groupAvatars.length > 0) {
      return (
        <span className="cds-crumb-menu-group-faces" aria-hidden="true">
          {entry.groupAvatars.slice(0, 2).map(av => (
            <BotAvatar
              key={av.name}
              avatar={av.avatar}
              avatarColor={av.avatarColor}
              avatarOutfit={av.avatarOutfit}
              name={av.name}
              size={14}
              rounded="circle"
            />
          ))}
        </span>
      );
    }
    if (entry.projectColor) {
      return (
        <span
          className="cds-crumb-project-dot"
          style={{background: entry.projectColor}}
          aria-hidden="true"
        />
      );
    }
    if (entry.kind === 'master_chat') {
      return <CdsIcon name="ChatSimple" size="xs" />;
    }
    if (entry.kind === 'thread') {
      return <CdsIcon name="GitBranch" size="xs" />;
    }
    if (entry.kind === 'bot_group') {
      return <CdsIcon name="AgentsSimple" size="xs" />;
    }
    if (entry.kind === 'action') {
      return <CdsIcon name="Add" size="xs" />;
    }
    return null;
  };

  return (
    <div
      className="mpw-title-row cds-breadcrumb-bar"
      data-testid="interactive-breadcrumb-bar"
      ref={barRef}
    >
      <div
        className="mpw-title-cluster cds-breadcrumb-cluster"
        ref={clusterRef}
      >
        {segments && segments.length > 0 ? (
          <nav
            className={`cds-conv-trail${isCompactTrail ? ' is-compact' : ''}`}
            aria-label={t(language, '对话层级导航', 'Conversation hierarchy')}
          >
            {segments.map((seg, index) => {
              const hasMenu = Boolean(seg.items && seg.items.length > 0);
              const isOpen = openSegmentId === seg.id;
              return (
                <Fragment key={seg.id}>
                  {index > 0 ? (
                    <span className="cds-crumb-sep" aria-hidden="true">
                      &gt;
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className={`cds-crumb-btn cds-crumb-seg is-${seg.kind}${seg.isLeaf ? ' is-leaf' : ''}${isOpen ? ' is-open' : ''}`}
                    data-conv-crumb-segment="true"
                    data-crumb-kind={seg.kind}
                    data-testid={`breadcrumb-seg-${seg.kind}${index > 0 ? `-${index}` : ''}`}
                    title={seg.title || seg.label}
                    aria-haspopup={hasMenu ? 'menu' : undefined}
                    aria-expanded={hasMenu ? isOpen : undefined}
                    onKeyDown={e => handleSegmentKeyDown(e, seg)}
                    onMouseEnter={e => {
                      clearCloseTimer();
                      scheduleHoverOpen(
                        seg,
                        e.currentTarget,
                        e.clientX,
                        e.clientY,
                      );
                    }}
                    onMouseMove={e =>
                      scheduleHoverOpen(
                        seg,
                        e.currentTarget,
                        e.clientX,
                        e.clientY,
                      )
                    }
                    onMouseLeave={e => {
                      if (openSegmentId === seg.id) {
                        handleZoneMouseLeave(e.relatedTarget);
                      } else {
                        clearHoverTimer();
                      }
                    }}
                    onClick={e => openSegmentMenu(seg, e.currentTarget)}
                  >
                    {seg.botAvatar ? (
                      <span className="cds-crumb-avatar" aria-hidden="true">
                        <BotAvatar
                          avatar={seg.botAvatar.avatar}
                          avatarColor={seg.botAvatar.avatarColor}
                          avatarOutfit={seg.botAvatar.avatarOutfit}
                          name={seg.botAvatar.name}
                          size={16}
                          rounded="square"
                        />
                      </span>
                    ) : seg.groupAvatars && seg.groupAvatars.length > 0 ? (
                      <span
                        className="cds-crumb-group-faces"
                        aria-hidden="true"
                      >
                        {seg.groupAvatars.slice(0, 2).map(av => (
                          <BotAvatar
                            key={av.name}
                            avatar={av.avatar}
                            avatarColor={av.avatarColor}
                            avatarOutfit={av.avatarOutfit}
                            name={av.name}
                            size={14}
                            rounded="circle"
                          />
                        ))}
                      </span>
                    ) : seg.previewAvatars && seg.previewAvatars.length > 0 ? (
                      <span
                        className="cds-crumb-group-faces"
                        aria-hidden="true"
                      >
                        {seg.previewAvatars.slice(0, 3).map(av => (
                          <BotAvatar
                            key={av.name}
                            avatar={av.avatar}
                            avatarColor={av.avatarColor}
                            avatarOutfit={av.avatarOutfit}
                            name={av.name}
                            size={14}
                            rounded="circle"
                          />
                        ))}
                      </span>
                    ) : seg.projectColor ? (
                      <span
                        className="cds-crumb-project-dot"
                        style={{background: seg.projectColor}}
                        aria-hidden="true"
                      />
                    ) : null}

                    <span className="cds-crumb-seg-label">
                      {clampMiddleVisualName(
                        seg.label,
                        segmentBudgets[index] ?? 24,
                        {preserveFork: true},
                      )}
                    </span>

                    {typeof seg.countBadge === 'number' &&
                    seg.countBadge > 0 ? (
                      <span className="cds-crumb-count">{seg.countBadge}</span>
                    ) : null}

                    {seg.lamp && (!isCompactTrail || seg.isLeaf) ? (
                      <span
                        className="cds-nav-lamp"
                        data-tone={seg.lamp}
                        title={lampTitle(seg.lamp, language)}
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                </Fragment>
              );
            })}
          </nav>
        ) : (
          <>
            {cleanProject ? (
              <>
                <button
                  type="button"
                  className="cds-crumb-btn cds-crumb-project"
                  data-testid="breadcrumb-project-btn"
                  title={t(
                    language,
                    `打开 ${cleanProject} 项目文档与概览`,
                    `Open ${cleanProject} docs & overview`,
                  )}
                  onClick={() => {
                    if (onClickProject) onClickProject();
                    else onToggleDocs?.();
                  }}
                >
                  <span
                    className="cds-crumb-project-dot"
                    style={{background: resolveProjectDotColor(cleanProject)}}
                    aria-hidden="true"
                  />
                  <span className="cds-crumb-project-label">
                    {cleanProject}
                  </span>
                </button>
                <span className="cds-crumb-sep" aria-hidden="true">
                  &gt;
                </span>
              </>
            ) : null}

            {parentTitle ? (
              <>
                <button
                  type="button"
                  className="cds-crumb-btn cds-crumb-parent"
                  data-testid="breadcrumb-parent-btn"
                  title={t(
                    language,
                    `返回父会话：${parentTitle}`,
                    `Back to parent thread: ${parentTitle}`,
                  )}
                  onClick={onClickParent}
                >
                  <span>{parentTitle}</span>
                </button>
                <span className="cds-crumb-sep" aria-hidden="true">
                  &gt;
                </span>
              </>
            ) : null}

            <button
              type="button"
              className={`mpw-title-trigger cds-crumb-current ${menuOpen ? 'is-open' : ''}`}
              id="thread-more"
              title={currentTitle}
              aria-haspopup={onToggleTitleMenu ? 'menu' : undefined}
              aria-expanded={onToggleTitleMenu ? menuOpen : undefined}
              onClick={onToggleTitleMenu}
            >
              <b className="mpw-title" id="chat-title">
                {clampMiddleVisualName(currentTitle, 26, {preserveFork: true})}
              </b>
            </button>
          </>
        )}
      </div>

      {rightExtra ? (
        <div className="mpw-header-actions cds-topbar-right">{rightExtra}</div>
      ) : null}

      {openSegment && openSegment.items && menuPos
        ? createPortal(
            <div
              ref={menuRef}
              className={`cds-crumb-dropdown${isMenuClosing ? ' is-closing' : ''}`}
              role="menu"
              tabIndex={-1}
              data-testid={`breadcrumb-dropdown-${openSegment.kind}`}
              style={{top: menuPos.top, left: menuPos.left}}
              onKeyDown={handleMenuKeyDown}
              onMouseEnter={() => clearCloseTimer()}
              onMouseLeave={e => handleZoneMouseLeave(e.relatedTarget)}
            >
              {openSegment.items.map((entry, idx) => (
                <button
                  key={entry.id}
                  type="button"
                  role="menuitem"
                  className={`cds-crumb-dropdown-item${entry.kind === 'action' ? ' is-action' : ''}${idx === focusedItemIdx ? ' is-focused' : ''}`}
                  data-current={entry.active ? 'true' : undefined}
                  data-testid={`breadcrumb-item-${entry.id}`}
                  onMouseEnter={() => setFocusedItemIdx(idx)}
                  onClick={() => {
                    closeMenuAnimated();
                    entry.onSelect();
                  }}
                >
                  <span className="cds-crumb-dropdown-lead">
                    {renderEntryIcon(entry)}
                  </span>
                  <span className="cds-crumb-dropdown-copy">
                    <span className="cds-crumb-dropdown-title">
                      {entry.label}
                    </span>
                    {entry.subtitle ? (
                      <span className="cds-crumb-dropdown-sub">
                        {entry.subtitle}
                      </span>
                    ) : null}
                  </span>
                  {entry.badge || entry.lamp ? (
                    <span className="cds-crumb-dropdown-tail">
                      {entry.badge ? (
                        <span className="cds-crumb-dropdown-badge">
                          {entry.badge}
                        </span>
                      ) : null}
                      {entry.lamp ? (
                        <span
                          className="cds-nav-lamp"
                          data-tone={entry.lamp}
                          title={lampTitle(entry.lamp, language)}
                          aria-hidden="true"
                        />
                      ) : null}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
