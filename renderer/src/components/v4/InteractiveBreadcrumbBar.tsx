import {useEffect, useRef, useState, type ReactElement} from 'react';
import type {WorkspaceTabId} from '../../api/v4-types.ts';
import {clampVisualName} from '../../../../src/shared/naming-budget.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {resolveProjectDotColor} from './sidebarProjectTree.ts';
import {t, type StudioLang} from './studioLocale.ts';

export type BreadcrumbStatusTone =
  'running' | 'done' | 'paused' | 'attention' | 'failed' | 'idle';

export interface InteractiveBreadcrumbBarProps {
  readonly projectName?: string | null;
  readonly parentTitle?: string | null;
  readonly currentTitle: string;
  readonly statusTone?: BreadcrumbStatusTone;
  readonly statusLabel?: string;
  readonly statusDetail?: string;
  readonly needsYouCount?: number;
  readonly inspectorOpen: boolean;
  readonly activeTab: WorkspaceTabId;
  readonly showDocButton?: boolean;
  readonly menuOpen?: boolean;
  readonly language: StudioLang;
  readonly onClickProject?: () => void;
  readonly onClickParent?: () => void;
  readonly onToggleTitleMenu?: () => void;
  readonly onOpenNeedsYou?: () => void;
  readonly onOpenFullTwinGraph?: () => void;
  readonly onToggleFlow: () => void;
  readonly onToggleDocs: () => void;
  readonly onOpenTerminal: () => void;
  readonly onSteerAction?: (action: 'pause' | 'continue' | 'retry') => void;
}

export function InteractiveBreadcrumbBar({
  projectName,
  parentTitle,
  currentTitle,
  statusTone = 'idle',
  statusLabel,
  statusDetail,
  needsYouCount = 0,
  inspectorOpen,
  activeTab,
  showDocButton = true,
  menuOpen = false,
  language,
  onClickProject,
  onClickParent,
  onToggleTitleMenu,
  onOpenNeedsYou,
  onOpenFullTwinGraph,
  onToggleFlow,
  onToggleDocs,
  onOpenTerminal,
  onSteerAction,
}: InteractiveBreadcrumbBarProps): ReactElement {
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false);
  const statusWrapRef = useRef<HTMLDivElement | null>(null);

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

  const cleanProject =
    projectName && !/^sdlc-v4-demo-/i.test(projectName.trim())
      ? projectName.trim()
      : null;

  const isFlowActive = inspectorOpen && activeTab === 'dag';
  const isDocsActive =
    inspectorOpen && (activeTab === 'doc' || activeTab === 'board');

  return (
    <div
      className="mpw-title-row cds-breadcrumb-bar"
      data-testid="interactive-breadcrumb-bar"
    >
      <div className="mpw-title-cluster cds-breadcrumb-cluster">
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
                else onToggleDocs();
              }}
            >
              <span
                className="cds-crumb-project-dot"
                style={{background: resolveProjectDotColor(cleanProject)}}
                aria-hidden="true"
              />
              <span className="cds-crumb-project-label">{cleanProject}</span>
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
          {onToggleTitleMenu ? <CdsIcon name="CaretDown" size="xs" /> : null}
        </button>

        <div className="cds-crumb-status-wrap" ref={statusWrapRef}>
          <button
            type="button"
            className="cds-crumb-status-btn"
            data-testid="breadcrumb-status-dot"
            data-tone={statusTone}
            aria-label={statusLabel || t(language, '线程状态', 'Thread status')}
            title={
              statusLabel || t(language, '查看状态与操作', 'Inspect status')
            }
            onClick={() => setStatusPopoverOpen(prev => !prev)}
          >
            <span className="cds-crumb-status-dot" data-tone={statusTone} />
          </button>

          {statusPopoverOpen ? (
            <div
              className="cds-crumb-status-popover"
              role="dialog"
              aria-label={t(language, '运行状态', 'Run status')}
            >
              <div className="cds-crumb-status-pop-head">
                <span className="cds-crumb-status-dot" data-tone={statusTone} />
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
      </div>

      <div className="mpw-header-actions cds-topbar-right">
        {needsYouCount > 0 && onOpenNeedsYou ? (
          <button
            type="button"
            className="cds-header-pill is-attention"
            data-testid="header-needs-you-pill"
            onClick={onOpenNeedsYou}
          >
            <span className="cds-attention-dot" aria-hidden="true" />
            <span>
              {t(
                language,
                `${needsYouCount} 待拍板`,
                `${needsYouCount} need you`,
              )}
            </span>
          </button>
        ) : null}

        <div
          className="cds-split-switcher"
          role="group"
          aria-label={t(language, '工作区视角', 'Workspace view')}
        >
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

          {showDocButton ? (
            <button
              type="button"
              className={`cds-split-seg ${isDocsActive ? 'is-active' : ''}`}
              data-testid="v4-open-doc-btn"
              aria-pressed={isDocsActive}
              title={t(
                language,
                '浏览工作区文件',
                'Browse workspace files',
              )}
              onClick={onToggleDocs}
            >
              <CdsIcon name="File" size="xs" />
              <span>{t(language, '文件', 'Files')}</span>
            </button>
          ) : null}

          <button
            type="button"
            className="cds-split-seg"
            data-testid="topbar-toggle-terminal"
            title={t(language, '打开集成终端', 'Open integrated terminal')}
            onClick={onOpenTerminal}
          >
            <CdsIcon name="Terminal" size="xs" />
            <span>Terminal</span>
          </button>
        </div>

        {onOpenFullTwinGraph ? (
          <button
            type="button"
            className="mp-toolbar-button"
            data-testid="header-twin-graph-pill"
            aria-label={t(
              language,
              '全屏检查点图',
              'Fullscreen Checkpoint Graph',
            )}
            title={t(language, '全屏检查点图', 'Fullscreen Checkpoint Graph')}
            onClick={onOpenFullTwinGraph}
          >
            <CdsIcon name="GitBranch" size="small" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
