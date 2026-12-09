import {useMemo, useState, type ReactElement} from 'react';
import {
  FileCode2,
  FolderOpen,
  GitBranch,
  GitPullRequest,
  Globe,
  Search,
  ShieldCheck,
  Users,
  Workflow,
  FileText,
  CheckCircle2,
  Circle,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import type {
  UnifiedThreadProjection,
  V4SessionDetail,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import type {BotSidebarGroupSummary} from '../../../../shared/bot-group.ts';
import type {SessionPlanView} from '../../../../shared/session-plan-types.ts';
import {localizeThreadTitle, t, type StudioLang} from './studioLocale.ts';
import './workspace-overview.css';

export interface WorkspaceOverviewSurfaceProps {
  readonly mode: 'popover' | 'drawer';
  readonly language: StudioLang;
  readonly detail: V4SessionDetail | null;
  readonly sessionPlan?: SessionPlanView | null;
  readonly liveThreads: readonly UnifiedThreadProjection[];
  readonly discussionGroups?: readonly BotSidebarGroupSummary[];
  readonly onOpenDiscussionGroup?: (groupId: string) => void;
  readonly onOpenTab: (
    tab: WorkspaceTabId,
    extra?: {readonly threadId?: string},
  ) => void;
  readonly onSelectLiveThread?: (thread: UnifiedThreadProjection) => void;
  readonly onOpenSettings?: () => void;
  readonly onClosePopover?: () => void;
}

function summarizeDiffStats(detail: V4SessionDetail | null): {
  readonly files: number;
  readonly added: number;
  readonly removed: number;
} {
  const diffs = detail?.diffs ?? [];
  const filePaths = new Set<string>();
  let added = 0;
  let removed = 0;
  for (const snap of diffs) {
    for (const file of snap.files) {
      filePaths.add(file.path);
      added += file.added ?? 0;
      removed += file.removed ?? 0;
    }
  }
  return {files: filePaths.size, added, removed};
}

function ThreadMiniIcon({
  status,
}: {
  readonly status: UnifiedThreadProjection['status'];
}): ReactElement {
  if (status === 'running' || status === 'starting' || status === 'queued') {
    return (
      <Loader2
        size={14}
        className="wov-status-icon is-running"
        aria-hidden="true"
      />
    );
  }
  if (status === 'failed' || status === 'interrupted') {
    return (
      <AlertCircle
        size={14}
        className="wov-status-icon is-error"
        aria-hidden="true"
      />
    );
  }
  if (status === 'done') {
    return (
      <CheckCircle2
        size={14}
        className="wov-status-icon is-done"
        aria-hidden="true"
      />
    );
  }
  return <Circle size={13} className="wov-status-icon" aria-hidden="true" />;
}

export function WorkspaceOverviewSurface({
  mode,
  language,
  detail,
  sessionPlan = null,
  liveThreads,
  discussionGroups = [],
  onOpenDiscussionGroup,
  onOpenTab,
  onSelectLiveThread,
  onClosePopover,
}: WorkspaceOverviewSurfaceProps): ReactElement {
  const [query, setQuery] = useState('');
  const [showAllPrs, setShowAllPrs] = useState(false);
  const needle = mode === 'drawer' ? query.trim().toLowerCase() : '';

  const diffStats = useMemo(() => summarizeDiffStats(detail), [detail]);

  const activeThreads = useMemo(
    () =>
      liveThreads
        .filter(th => !th.archived)
        .filter(
          th =>
            !needle ||
            th.title.toLowerCase().includes(needle) ||
            (th.botName ?? '').toLowerCase().includes(needle) ||
            (th.branch ?? '').toLowerCase().includes(needle),
        ),
    [liveThreads, needle],
  );

  const prThreads = useMemo(
    () => activeThreads.filter(th => Boolean(th.pullRequest)),
    [activeThreads],
  );

  const artifacts = useMemo(() => {
    const items: {
      readonly id: string;
      readonly label: string;
      readonly tab: WorkspaceTabId;
    }[] = [];
    if (sessionPlan && sessionPlan.phases.length > 0) {
      items.push({
        id: 'artifact:plan',
        label: t(language, '任务执行计划', 'Task Plan'),
        tab: 'dag',
      });
    }
    if (detail?.collabDoc) {
      items.push({
        id: 'artifact:spec',
        label:
          detail.collabDoc.title || t(language, '需求与规格文档', 'Spec Doc'),
        tab: 'doc',
      });
    }
    if (detail?.activePlan?.verifiedCandidate) {
      items.push({
        id: 'artifact:verify',
        label: t(language, '交付与验收证据', 'Verification Report'),
        tab: 'verify',
      });
    }
    return items.filter(
      item => !needle || item.label.toLowerCase().includes(needle),
    );
  }, [detail, sessionPlan, language, needle]);

  const quickActions = useMemo(() => {
    const rows: {
      readonly id: string;
      readonly label: string;
      readonly icon: ReactElement;
      readonly badge?: ReactElement | null;
      readonly onClick: () => void;
    }[] = [
      {
        id: 'review',
        label: t(language, '代码变更', 'Review'),
        icon: <FileCode2 size={15} aria-hidden="true" />,
        badge:
          diffStats.added > 0 || diffStats.removed > 0 ? (
            <span className="wov-diff-counts">
              <span className="is-add">+{diffStats.added}</span>
              <span className="is-del">-{diffStats.removed}</span>
            </span>
          ) : diffStats.files > 0 ? (
            <span className="wov-muted-count">{diffStats.files}</span>
          ) : null,
        onClick: () => {
          onOpenTab('code');
          onClosePopover?.();
        },
      },
      {
        id: 'files',
        label: t(language, '文件', mode === 'drawer' ? 'Open File' : 'Files'),
        icon: <FolderOpen size={15} aria-hidden="true" />,
        onClick: () => {
          onOpenTab('doc');
          onClosePopover?.();
        },
      },
      {
        id: 'flow',
        label: t(language, '执行流程', 'Flow'),
        icon: <Workflow size={15} aria-hidden="true" />,
        onClick: () => {
          onOpenTab('dag');
          onClosePopover?.();
        },
      },
      {
        id: 'verify',
        label: t(language, '实机验收', 'Verify'),
        icon: <ShieldCheck size={15} aria-hidden="true" />,
        onClick: () => {
          onOpenTab('verify');
          onClosePopover?.();
        },
      },
      {
        id: 'browser',
        label: t(language, '浏览器', 'Browser'),
        icon: <Globe size={15} aria-hidden="true" />,
        onClick: () => {
          onOpenTab('browser');
          onClosePopover?.();
        },
      },
    ];
    return rows.filter(r => !needle || r.label.toLowerCase().includes(needle));
  }, [diffStats, language, mode, needle, onClosePopover, onOpenTab]);

  const visiblePrs = showAllPrs ? prThreads : prThreads.slice(0, 4);
  const visibleThreads = activeThreads.slice(0, mode === 'popover' ? 6 : 12);

  return (
    <div
      className={`wov-surface is-${mode}`}
      data-testid={
        mode === 'popover'
          ? 'workspace-overview-popover'
          : 'workspace-drawer-launcher'
      }
    >
      {mode === 'popover' ? (
        <div className="wov-popover-head">
          <span className="wov-section-title">
            {t(language, '概览', 'Overview')}
          </span>
        </div>
      ) : (
        <div className="wov-drawer-search">
          <Search size={14} className="wov-search-icon" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.currentTarget.value)}
            placeholder={t(
              language,
              '搜索文件、线程或视图…',
              'Search files, threads, or views…',
            )}
            aria-label={t(
              language,
              '搜索文件、线程或视图',
              'Search files, threads, or views',
            )}
          />
        </div>
      )}

      <div className="wov-section">
        {quickActions.map(action => (
          <button
            key={action.id}
            type="button"
            className="wov-row"
            data-testid={`overview-action-${action.id}`}
            onClick={action.onClick}
          >
            <span className="wov-row-icon">{action.icon}</span>
            <span className="wov-row-label">{action.label}</span>
            {action.badge}
          </button>
        ))}
      </div>

      {artifacts.length > 0 ? (
        <div className="wov-section">
          <div className="wov-section-head">
            <span className="wov-section-title">
              {t(language, '规格与产物', 'Artifacts')}
            </span>
            <span className="wov-pill">{artifacts.length}</span>
          </div>
          {artifacts.map(art => (
            <button
              key={art.id}
              type="button"
              className="wov-row"
              onClick={() => {
                onOpenTab(art.tab);
                onClosePopover?.();
              }}
            >
              <span className="wov-row-icon">
                <FileText size={14} aria-hidden="true" />
              </span>
              <span className="wov-row-label">{art.label}</span>
            </button>
          ))}
        </div>
      ) : null}

      {prThreads.length > 0 ? (
        <div className="wov-section">
          <div className="wov-section-head">
            <span className="wov-section-title">
              {t(language, 'Pull Requests', 'Pull Requests')}
            </span>
            <span className="wov-pill">{prThreads.length}</span>
          </div>
          {visiblePrs.map(th => (
            <button
              key={`pr-${th.threadId}`}
              type="button"
              className="wov-row"
              onClick={() => {
                onSelectLiveThread?.(th);
                onOpenTab('thread', {threadId: th.threadId});
                onClosePopover?.();
              }}
            >
              <span className="wov-row-icon is-pr">
                <GitPullRequest size={14} aria-hidden="true" />
              </span>
              <span className="wov-row-label">
                {th.pullRequest?.number ? `#${th.pullRequest.number} ` : ''}
                {th.pullRequest?.title || th.title}
              </span>
            </button>
          ))}
          {prThreads.length > 4 && !showAllPrs ? (
            <button
              type="button"
              className="wov-more-link"
              onClick={() => setShowAllPrs(true)}
            >
              {t(language, '查看全部', 'See all')}
            </button>
          ) : null}
        </div>
      ) : null}

      {discussionGroups.length > 0 && onOpenDiscussionGroup ? (
        <div className="wov-section">
          <div className="wov-section-head">
            <span className="wov-section-title">
              {t(language, '讨论记录', 'Discussions')}
            </span>
            <span className="wov-pill">{discussionGroups.length}</span>
          </div>
          {discussionGroups
            .filter(g => !needle || g.name.toLowerCase().includes(needle))
            .slice(0, 8)
            .map(group => (
              <button
                key={group.groupId}
                type="button"
                className="wov-row"
                data-testid={`overview-group-${group.groupId}`}
                onClick={() => {
                  onOpenDiscussionGroup(group.groupId);
                  onClosePopover?.();
                }}
              >
                <span className="wov-row-icon">
                  <Users size={14} aria-hidden="true" />
                </span>
                <span className="wov-row-label">{group.name}</span>
                <span className="wov-muted-count">
                  {group.memberBotIds.length}
                </span>
              </button>
            ))}
        </div>
      ) : null}

      <div className="wov-section">
        <div className="wov-section-head">
          <button
            type="button"
            className="wov-section-head-btn"
            data-testid="overview-open-all-threads"
            onClick={() => {
              onOpenTab('thread');
              onClosePopover?.();
            }}
          >
            <span className="wov-section-title">
              {t(language, '后台线程', 'Background Threads')}
            </span>
            <span className="wov-pill">{activeThreads.length}</span>
          </button>
        </div>
        {visibleThreads.length === 0 ? (
          <div className="wov-empty-note">
            <GitBranch size={13} aria-hidden="true" />
            <span>
              {t(language, '当前暂无关联线程', 'No active threads yet')}
            </span>
          </div>
        ) : (
          visibleThreads.map(th => {
            const label = localizeThreadTitle(th.title, language, th.botName);
            return (
              <button
                key={th.threadId}
                type="button"
                className="wov-row"
                data-testid={`overview-thread-${th.threadId}`}
                title={label}
                onClick={() => {
                  onSelectLiveThread?.(th);
                  onOpenTab('thread', {threadId: th.threadId});
                  onClosePopover?.();
                }}
              >
                <span className="wov-row-icon">
                  <ThreadMiniIcon status={th.status} />
                </span>
                <span className="wov-row-label">{label}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
