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
import {clampVisualName} from '../../../../shared/naming-budget.ts';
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
  readonly onToggleVerify?: () => void;
  readonly onSteerAction?: (action: 'pause' | 'continue' | 'retry') => void;
}

function toLampTone(tone: BreadcrumbStatusTone): ConversationLampTone {
  if (tone === 'running') return 'running';
  if (tone === 'attention' || tone === 'paused') return 'attention';
  if (tone === 'failed') return 'error';
  return 'idle';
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

export function InteractiveBreadcrumbBar({
  segments,
  projectName,
  parentTitle,
  currentTitle,
  statusTone = 'idle',
  statusLabel,
  statusDetail,
  inspectorOpen,
  activeTab,
  showFlowButton = true,
  showDocButton = true,
  menuOpen = false,
  language,
  rightExtra,
  onClickProject,
  onClickParent,
  onToggleTitleMenu,
  onToggleFlow,
  onToggleDocs,
  onToggleVerify,
  onSteerAction,
}: InteractiveBreadcrumbBarProps): ReactElement {
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false);
  const [openSegmentId, setOpenSegmentId] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{top: number; left: number} | null>(
    null,
  );
  const [focusedItemIdx, setFocusedItemIdx] = useState(0);
  const statusWrapRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const openSegment = segments?.find(seg => seg.id === openSegmentId) ?? null;

  useEffect(() => {
    if (!statusPopoverOpen) return;
    const onDown = (e: MouseEvent): void => {
      if (
        statusWrapRef.current &&
        !statusWrapRef.current.contains(e.target as Node)
      ) {
        setStatusPopoverOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [statusPopoverOpen]);

  useEffect(() => {
    if (!openSegmentId) return;
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (barRef.current?.contains(target)) return;
      setOpenSegmentId(null);
    };
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape') setOpenSegmentId(null);
    };
    const onResize = (): void => setOpenSegmentId(null);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [openSegmentId]);

  const openSegmentMenu = (
    seg: BreadcrumbSegment,
    anchor: HTMLElement,
  ): void => {
    if (!seg.items || seg.items.length === 0) {
      setOpenSegmentId(null);
      seg.onClick?.();
      return;
    }
    if (openSegmentId === seg.id) {
      setOpenSegmentId(null);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const menuWidth = 288;
    const left = Math.max(
      8,
      Math.min(rect.left, window.innerWidth - menuWidth - 12),
    );
    const top = Math.min(rect.bottom + 5, window.innerHeight - 120);
    setMenuPos({top, left});
    const activeIdx = Math.max(
      0,
      seg.items.findIndex(item => item.active),
    );
    setFocusedItemIdx(activeIdx);
    setOpenSegmentId(seg.id);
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
        setOpenSegmentId(null);
        chosen.onSelect();
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setOpenSegmentId(null);
    }
  };

  const cleanProject =
    projectName && !/^sdlc-v4-demo-/i.test(projectName.trim())
      ? projectName.trim()
      : null;

  const isFlowActive = inspectorOpen && activeTab === 'dag';
  const isDocsActive =
    inspectorOpen && (activeTab === 'doc' || activeTab === 'board');
  const isVerifyActive = inspectorOpen && activeTab === 'verify';
  const normalizedLamp = toLampTone(statusTone);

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
      <div className="mpw-title-cluster cds-breadcrumb-cluster">
        {segments && segments.length > 0 ? (
          <nav
            className="cds-conv-trail"
            aria-label={t(language, '对话层级导航', 'Conversation hierarchy')}
          >
            {segments.map((seg, index) => {
              const hasMenu = Boolean(seg.items && seg.items.length > 0);
              const isOpen = openSegmentId === seg.id;
              return (
                <Fragment key={seg.id}>
                  {index > 0 ? (
                    <span className="cds-crumb-sep" aria-hidden="true">
                      /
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
                      {clampVisualName(seg.label)}
                    </span>

                    {typeof seg.countBadge === 'number' &&
                    seg.countBadge > 0 ? (
                      <span className="cds-crumb-count">{seg.countBadge}</span>
                    ) : null}

                    {seg.lamp ? (
                      <span
                        className="cds-nav-lamp"
                        data-tone={seg.lamp}
                        title={lampTitle(seg.lamp, language)}
                        aria-hidden="true"
                      />
                    ) : null}

                    {hasMenu ? (
                      <span className="cds-crumb-caret" aria-hidden="true">
                        <CdsIcon name="CaretDown" size="xs" />
                      </span>
                    ) : null}
                  </button>
                </Fragment>
              );
            })}

            {onToggleTitleMenu ? (
              <button
                type="button"
                className={`cds-crumb-more-btn${menuOpen ? ' is-open' : ''}`}
                id="thread-more"
                aria-label={t(language, '更多对话操作', 'Conversation actions')}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title={t(language, '更多对话操作', 'Conversation actions')}
                onClick={onToggleTitleMenu}
              >
                <CdsIcon name="DotsHorizontal" size="xs" />
              </button>
            ) : null}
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
                  /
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
                  /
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
                {clampVisualName(currentTitle)}
              </b>
              {onToggleTitleMenu ? (
                <CdsIcon name="CaretDown" size="xs" />
              ) : null}
            </button>
          </>
        )}

        {onSteerAction || statusDetail ? (
          <div className="cds-crumb-status-wrap" ref={statusWrapRef}>
            <button
              type="button"
              className="cds-crumb-status-btn"
              data-testid="breadcrumb-status-dot"
              data-tone={normalizedLamp}
              aria-label={
                statusLabel || t(language, '线程状态', 'Thread status')
              }
              title={
                statusLabel || t(language, '查看状态与操作', 'Inspect status')
              }
              onClick={() => setStatusPopoverOpen(prev => !prev)}
            >
              <span
                className="cds-crumb-status-dot"
                data-tone={normalizedLamp}
              />
            </button>

            {statusPopoverOpen ? (
              <div
                className="cds-crumb-status-popover"
                role="dialog"
                aria-label={t(language, '运行状态', 'Run status')}
              >
                <div className="cds-crumb-status-pop-head">
                  <span
                    className="cds-crumb-status-dot"
                    data-tone={normalizedLamp}
                  />
                  <strong>{statusLabel || t(language, '就绪', 'Ready')}</strong>
                </div>
                {statusDetail ? (
                  <p className="cds-crumb-status-pop-detail">{statusDetail}</p>
                ) : null}
                {onSteerAction ? (
                  <div className="cds-crumb-status-pop-actions">
                    {statusTone === 'running' ? (
                      <button
                        type="button"
                        className="cds-btn is-sm"
                        onClick={() => {
                          setStatusPopoverOpen(false);
                          onSteerAction('pause');
                        }}
                      >
                        {t(language, '暂停', 'Pause')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="cds-btn is-sm"
                        onClick={() => {
                          setStatusPopoverOpen(false);
                          onSteerAction('continue');
                        }}
                      >
                        {t(language, '继续', 'Resume')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="cds-btn is-sm"
                      onClick={() => {
                        setStatusPopoverOpen(false);
                        onSteerAction('retry');
                      }}
                    >
                      {t(language, '重试', 'Retry')}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="mpw-header-actions cds-topbar-right">
        {rightExtra}
        {(showFlowButton && onToggleFlow) ||
        (showDocButton && onToggleDocs) ||
        onToggleVerify ? (
          <div
            className="cds-split-switcher"
            role="group"
            aria-label={t(language, '工作区视角', 'Workspace view')}
          >
            {showFlowButton && onToggleFlow ? (
              <button
                type="button"
                className={`cds-split-seg ${isFlowActive ? 'is-active' : ''}`}
                data-testid="topbar-toggle-flow"
                aria-pressed={isFlowActive}
                title={t(
                  language,
                  '打开任务执行流程图与检查点',
                  'Toggle Execution Flow & Checkpoints',
                )}
                onClick={onToggleFlow}
              >
                <CdsIcon name="Tasks" size="xs" />
                <span>Flow</span>
              </button>
            ) : null}

            {showDocButton && onToggleDocs ? (
              <button
                type="button"
                className={`cds-split-seg ${isDocsActive ? 'is-active' : ''}`}
                data-testid="v4-open-doc-btn"
                aria-pressed={isDocsActive}
                title={t(
                  language,
                  '浏览工作区文件与规格文档',
                  'Browse workspace files & specs',
                )}
                onClick={onToggleDocs}
              >
                <CdsIcon name="File" size="xs" />
                <span>{t(language, '文件', 'Files')}</span>
              </button>
            ) : null}

            {onToggleVerify ? (
              <button
                type="button"
                className={`cds-split-seg ${isVerifyActive ? 'is-active' : ''}`}
                data-testid="topbar-toggle-verify"
                aria-pressed={isVerifyActive}
                title={t(
                  language,
                  '查看变更自然语言账单、实机验收环境与交付证据',
                  'Open natural-language change digest & live acceptance verification',
                )}
                onClick={onToggleVerify}
              >
                <CdsIcon name="Check" size="xs" />
                <span>{t(language, '验收', 'Verify')}</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {openSegment && openSegment.items && menuPos
        ? createPortal(
            <div
              ref={menuRef}
              className="cds-crumb-dropdown"
              role="menu"
              tabIndex={-1}
              data-testid={`breadcrumb-dropdown-${openSegment.kind}`}
              style={{top: menuPos.top, left: menuPos.left}}
              onKeyDown={handleMenuKeyDown}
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
                    setOpenSegmentId(null);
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
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
