import type {WorkspaceComment} from '../../../../shared/workspace-comments.ts';
import {BOT_INBOX_SESSION_ID} from '../../../../shared/bot-chat.ts';
import {WorkspaceFileBrowser} from './WorkspaceFileBrowser.tsx';
import {WorkspaceBrowserPane} from './WorkspaceBrowserPane.tsx';
import {
  openWorkspaceFile,
  type WorkspaceFileRequest,
} from './workspace-file-navigation.ts';
import type {ConversationRunOptions} from '../../../../shared/v4-types.ts';
import type {DiscoveredLocalCli} from '../../../../main/providers/local-cli-discovery.ts';
import type {ChatDrafts} from './chat-drafts.ts';
import {
  Suspense,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
} from 'react';
import {lazyWithRetry} from '../../lib/lazy-with-retry.ts';
import {v4Fetch} from '../../api/v4-client.ts';
import type {
  CheckpointRollbackContext,
  CheckpointRollbackReceipt,
} from './ExecutionFlowCanvas.tsx';
import {
  PaneLoadingFallback,
  RecoverableErrorBoundary,
} from './RecoverableErrorBoundary.tsx';
import type {
  AgentPersonaRecord,
  CollabPostRecord,
  NativeKernelCard,
  TaskMutation,
  UnifiedThreadEventItem,
  UnifiedThreadProjection,
  V4SessionDetail,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import type {DrawerTaskItem} from './CenterEdgeTaskDrawer.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {
  ClaudePaneArrangeMenu,
  type PaneDockPosition,
} from './ClaudeUiPrimitives.tsx';
import {CodeDiffTab} from './CodeDiffTab.tsx';
import type {TwinWorkflowGraph} from '../../../../shared/twin-checkpoint-types.ts';
import {MediaPreviewTab} from './MediaPreviewTab.tsx';
import {MemberProfileTab} from './MemberProfileTab.tsx';
import {TasksPlanTab} from './TasksPlanTab.tsx';
import {
  ThreadDrawerTab,
  type ThreadDrawerTabProps,
} from './ThreadDrawerTab.tsx';
import {WorkspaceOverviewSurface} from './WorkspaceOverviewSurface.tsx';
import type {
  BotSidebarBotSummary,
  BotSidebarGroupSummary,
} from '../../../../shared/bot-group.ts';
import type {MailTraceTarget} from './ClaudeStreamCards.tsx';
import {
  localizeAgentName,
  localizeThreadTitle,
  t,
  type StudioLang,
} from './studioLocale.ts';

const DeliveryHistoryPane = lazyWithRetry(
  () => import('./DeliveryHistoryPane.tsx'),
  {reloadKey: 'DeliveryHistoryPane'},
);
const ExecutionFlowCanvas = lazyWithRetry(
  () =>
    import('./ExecutionFlowCanvas.tsx').then(m => ({
      default: m.ExecutionFlowCanvas,
    })),
  {reloadKey: 'ExecutionFlowCanvas'},
);
const BotGroupRoomView = lazyWithRetry(
  () =>
    import('./bots/BotGroupRoomView.tsx').then(m => ({
      default: m.BotGroupRoomView,
    })),
  {reloadKey: 'BotGroupRoomView'},
);
export interface RightWorkspacePaneProps {
  readonly onCommentReference?: (comment: WorkspaceComment) => void;
  readonly chatDrafts: ChatDrafts;
  readonly fileSessionId?: string;
  readonly fileThreadId?: string;
  readonly fileRequest?: WorkspaceFileRequest;
  readonly isOpen: boolean;
  readonly widthPx: number;
  readonly isDragging: boolean;
  readonly paneDock?: PaneDockPosition;
  readonly paneFill?: boolean;
  readonly onPaneDockChange?: (dock: PaneDockPosition) => void;
  readonly onPaneFillChange?: (fill: boolean) => void;
  readonly onPaneSplit?: () => void;
  readonly onOpenNewWindow?: () => void;
  readonly onStartResize: (e: ReactMouseEvent<HTMLDivElement>) => void;
  readonly onClose: () => void;
  readonly activeTab: WorkspaceTabId;
  readonly activeChannel?: string;
  readonly activeProfileMemberId?: string | null;
  readonly onSelectTab: (
    tab: WorkspaceTabId,
    extra?: {
      readonly blockId?: string;
      readonly threadId?: string;
      readonly memberId?: string;
    },
  ) => void;
  readonly onMentionMember?: (handle: string) => void;
  readonly onClonePersona?: (member: AgentPersonaRecord) => Promise<void>;
  readonly onDeleteMember?: (memberId: string) => Promise<void>;
  readonly onOpenSettings?: () => void;
  readonly detail: V4SessionDetail | null;
  readonly agents: readonly AgentPersonaRecord[];
  readonly activeThreadRootId: string | null;
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly focusedLiveThread?: UnifiedThreadProjection | null;
  readonly focusedThreadEvents?: readonly UnifiedThreadEventItem[];
  readonly onSelectLiveThread?: (thread: UnifiedThreadProjection) => void;
  readonly onClearFocusedLiveThread?: () => void;
  readonly detectedClis?: readonly DiscoveredLocalCli[];
  readonly gateway?: import('../../api/v4-types.ts').GatewaySnapshot | null;
  readonly onSteerLiveThread?: (
    threadId: string,
    action: 'continue' | 'pause' | 'retry',
    instruction?: string,
    composerRun?: ConversationRunOptions,
  ) => Promise<void>;
  readonly focusedDocBlockId: string | null;
  readonly kernels: readonly NativeKernelCard[];
  readonly theme: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly onThreadHistory?: ThreadDrawerTabProps['onThreadHistory'];
  readonly onReplyThread: (
    parentPostId: string,
    text: string,
    composerRun?: ConversationRunOptions,
  ) => Promise<boolean>;
  readonly onToggleResolveThread: (
    postId: string,
    nextStatus: 'open' | 'resolved',
  ) => Promise<void>;
  readonly onRecoverWorkspaceQuery?: (failedId: string) => Promise<void>;
  readonly onDecompose: (force?: boolean) => Promise<void>;
  readonly onMutateTasks: (mutation: TaskMutation) => Promise<void>;
  readonly onCreatePin: (input: {
    readonly surfaceType: 'board' | 'spec_ir' | 'code_diff' | 'html_verify';
    readonly anchorJson: string;
    readonly specNodeId?: string;
    readonly promptText: string;
  }) => Promise<boolean>;
  readonly twinGraph?: TwinWorkflowGraph | null;
  readonly sessionPlan?:
    import('../../../../shared/session-plan-types.ts').SessionPlanView | null;
  readonly focusedFlowTask?: DrawerTaskItem | null;
  readonly focusedFlowNodeId?: string | null;
  readonly onClearFocusedFlowTask?: () => void;
  readonly onClearFocusedFlowNode?: () => void;
  readonly onRefreshSession?: () => Promise<void> | void;
  readonly rightBotGroupId?: string | null;
  readonly rightBotGroupName?: string | null;
  readonly bots?: readonly BotSidebarBotSummary[];
  readonly discussionGroups?: readonly BotSidebarGroupSummary[];
  readonly onOpenDiscussionGroup?: (groupId: string) => void;
  readonly onOpenMailTarget?: (target: MailTraceTarget) => void;
  readonly groupNameLookup?: Readonly<Record<string, string>>;
}

export function RightWorkspacePane({
  onCommentReference,
  fileSessionId,
  fileThreadId,
  fileRequest,
  isOpen,
  widthPx,
  isDragging,
  paneDock: controlledDock,
  paneFill: controlledFill,
  onPaneDockChange,
  onPaneFillChange,
  onPaneSplit,
  onOpenNewWindow,
  onStartResize,
  onClose,
  activeTab,
  activeChannel,
  activeProfileMemberId,
  onSelectTab,
  onMentionMember,
  onClonePersona,
  onDeleteMember,
  onOpenSettings,
  detail,
  agents,
  activeThreadRootId,
  liveThreads = [],
  focusedLiveThread = null,
  focusedThreadEvents = [],
  onSelectLiveThread,
  onClearFocusedLiveThread,
  onSteerLiveThread,
  detectedClis,
  gateway,
  kernels,
  theme,
  language = 'zh-CN',
  busy,
  onReplyThread,
  onThreadHistory,
  chatDrafts,
  onToggleResolveThread,
  onRecoverWorkspaceQuery,
  onDecompose,
  onMutateTasks,
  onCreatePin,
  twinGraph = null,
  sessionPlan = null,
  focusedFlowTask = null,
  focusedFlowNodeId = null,
  onClearFocusedFlowTask,
  onClearFocusedFlowNode,
  onRefreshSession,
  rightBotGroupId = null,
  rightBotGroupName = null,
  bots = [],
  discussionGroups = [],
  onOpenDiscussionGroup,
  onOpenMailTarget,
  groupNameLookup,
}: RightWorkspacePaneProps): ReactElement {
  const posts = detail?.posts ?? [];

  const activeWorkspaceSessionId =
    detail?.session.id && detail.session.id !== BOT_INBOX_SESSION_ID
      ? detail.session.id
      : null;
  const activeWorkspaceRepoId = detail?.session.repoId || null;
  const scopedLiveThreads = activeWorkspaceSessionId
    ? liveThreads.filter(
        th =>
          th.sessionId === activeWorkspaceSessionId ||
          th.sourceSessionId === activeWorkspaceSessionId ||
          (activeWorkspaceRepoId ? th.repoId === activeWorkspaceRepoId : false),
      )
    : liveThreads;

  // Locate explicitly selected thread root; when Background Tasks exist and no
  // discussion post is explicitly targeted, keep rootPost null so the
  // Background tasks list (View A) displays cleanly scoped to the active project.
  const topPosts = posts.filter(p => !p.parentPostId);
  const rootPost: CollabPostRecord | null = activeThreadRootId
    ? (topPosts.find(p => p.id === activeThreadRootId) ?? null)
    : scopedLiveThreads.length > 0
      ? null
      : (topPosts.find(p => (p.replyCount ?? 0) > 0) ?? null);
  const threadReplies = rootPost
    ? posts.filter(p => p.parentPostId === rootPost.id)
    : [];
  const activeChannelObj = detail?.channels?.find(
    c =>
      c.id === activeChannel ||
      c.slug === activeChannel ||
      c.id === rootPost?.channelId,
  );

  const openWorkspaceFileAtLine = (
    filePath: string,
    lineStart?: number,
    lineEnd?: number,
  ) => {
    const sid = fileSessionId ?? detail?.session.id;
    if (sid) {
      openWorkspaceFile({
        sessionId: sid,
        threadId: fileThreadId,
        path: filePath,
        line: lineStart,
        endLine: lineEnd,
      });
    }
    onSelectTab('doc');
  };

  const handleRollbackCheckpoint = async (
    checkpointId: string,
    context?: CheckpointRollbackContext,
  ): Promise<CheckpointRollbackReceipt> => {
    const sid = detail?.session.id;
    if (!sid) {
      throw new Error(
        t(
          language,
          '当前无活跃会话，无法回退检查点',
          'No active session for checkpoint rollback',
        ),
      );
    }
    const receipt = await v4Fetch<CheckpointRollbackReceipt>(
      `/api/v4/sessions/${encodeURIComponent(sid)}/phase2/rewind-checkpoint`,
      {
        method: 'POST',
        body: {
          checkpointId,
          targetSha: context?.targetSha ?? undefined,
          taskId: context?.taskId ?? undefined,
        },
      },
    );
    window.dispatchEvent(
      new CustomEvent('harnessless:spec-flow-updated', {
        detail: {
          sessionId: sid,
          reason: 'checkpoint_rewound',
          checkpointId,
        },
      }),
    );
    await onRefreshSession?.();
    return receipt;
  };

  const tabs: readonly {
    readonly id: WorkspaceTabId;
    readonly label: string;
    readonly badge?: number;
  }[] = [
    {
      id: 'doc',
      label: t(language, '文件', 'Files'),
    },
  ];

  const isContextualView = !tabs.some(tb => tb.id === activeTab);
  const contextualTitle =
    activeTab === 'overview'
      ? t(language, '工作区概览', 'Overview')
      : activeTab === 'browser'
        ? t(language, '浏览器', 'Browser')
        : activeTab === 'bot_group'
          ? rightBotGroupName || t(language, '讨论记录', 'Discussion Group')
          : activeTab === 'code'
            ? t(language, '代码变更', 'Changes')
            : activeTab === 'delivery'
              ? t(language, '工程交付现场', 'Delivery history')
              : activeTab === 'thread'
                ? t(language, '线程讨论', 'Thread')
                : activeTab === 'profile'
                  ? t(language, '成员资料', 'Member Profile')
                  : activeTab === 'preview'
                    ? t(language, '媒体预览', 'Preview')
                    : activeTab === 'tasks'
                      ? t(language, '任务拆解', 'Tasks')
                      : activeTab === 'dag'
                        ? t(language, '执行流程', 'Execution Flow')
                        : t(language, '运行详情', 'Inspector');

  const activeMember =
    activeTab === 'profile'
      ? (agents.find(
          a =>
            a.id === activeProfileMemberId ||
            a.handle === activeProfileMemberId,
        ) ?? null)
      : null;
  const fallbackAuthorPost =
    activeTab === 'profile' && !activeMember && activeProfileMemberId
      ? posts.find(p => p.authorId === activeProfileMemberId)
      : undefined;

  const [localExpanded, setLocalExpanded] = useState(false);
  const [localDock, setLocalDock] = useState<PaneDockPosition>('right');
  const [hideFinishedTasks, setHideFinishedTasks] = useState(false);
  const paneDock = controlledDock ?? localDock;
  const paneExpanded = controlledFill ?? localExpanded;
  const handleDockChange = (next: PaneDockPosition): void => {
    setLocalDock(next);
    setLocalExpanded(false);
    onPaneDockChange?.(next);
    onPaneFillChange?.(false);
  };
  const handleToggleExpand = (next: boolean): void => {
    setLocalExpanded(next);
    onPaneFillChange?.(next);
    if (!next) {
      onPaneSplit?.();
    }
  };

  const focusedThreadTitle = focusedLiveThread
    ? localizeThreadTitle(
        focusedLiveThread.title,
        language,
        focusedLiveThread.botName
          ? localizeAgentName(
              {
                id: focusedLiveThread.botId,
                displayName: focusedLiveThread.botName,
              },
              language,
            )
          : undefined,
      )
    : null;

  const isThreadPane = activeTab === 'thread';
  const effectiveWidth = paneExpanded
    ? Math.max(widthPx, Math.min(760, Math.round(window.innerWidth * 0.56)))
    : widthPx;

  return (
    <aside
      className={`mp-inspector ${paneExpanded ? 'is-expanded' : ''}`}
      id="workspace-inspector"
      hidden={!isOpen}
      style={{'--mp-inspector-width': `${effectiveWidth}px`} as CSSProperties}
      data-testid="v4-right-workspace"
      data-dock={paneDock}
    >
      <div
        className="mp-inspector-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label={t(language, '调整右侧工作区宽度', 'Resize right workspace')}
        data-dragging={isDragging ? 'true' : undefined}
        onMouseDown={onStartResize}
      />

      {activeTab !== 'doc' && (
        <header className="mp-inspector-header is-claude-pane-header">
          {isThreadPane ? (
            <div className="mp-pane-title-bar">
              {focusedLiveThread && focusedThreadTitle ? (
                <button
                  type="button"
                  className="mp-pane-back-btn"
                  data-testid="pane-thread-back"
                  title={t(
                    language,
                    '返回后台线程列表',
                    'Back to background tasks',
                  )}
                  onClick={() => onClearFocusedLiveThread?.()}
                >
                  <CdsIcon name="CaretLeft" size="xs" />
                  <span className="mp-pane-back-title">
                    {focusedThreadTitle}
                  </span>
                </button>
              ) : (
                <span className="mp-pane-heading">
                  {t(language, '后台线程', 'Background tasks')}
                </span>
              )}
            </div>
          ) : activeTab === 'overview' ? (
            <div className="mp-pane-title-bar">
              <span className="mp-pane-heading">{contextualTitle}</span>
            </div>
          ) : isContextualView ? (
            <div className="sd-inspector-context-bar">
              <button
                type="button"
                className="mp-pane-back-btn"
                onClick={() => onSelectTab('overview')}
              >
                <CdsIcon name="CaretLeft" size="xs" />
                <span className="mp-pane-back-title">{contextualTitle}</span>
              </button>
            </div>
          ) : (
            <div
              className="mpw-workspace-tabs"
              role="tablist"
              aria-label={t(
                language,
                '右侧协同工作区',
                'Right collaborative workspace',
              )}
            >
              {tabs.map(tb => (
                <div
                  key={tb.id}
                  className={`mpw-workspace-tab ${activeTab === tb.id ? 'is-active' : ''}`}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tb.id}
                    className="mpw-workspace-tab-select"
                    onClick={() => onSelectTab(tb.id)}
                  >
                    <span>{tb.label}</span>
                    {tb.badge !== undefined ? (
                      <span
                        className="sd-pill"
                        style={{marginLeft: 5, height: 16, fontSize: 10}}
                      >
                        {tb.badge}
                      </span>
                    ) : null}
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="mp-inspector-actions">
            {isThreadPane && !focusedLiveThread ? (
              <button
                type="button"
                className="mp-toolbar-button"
                data-testid="pane-clear-finished"
                aria-label={t(
                  language,
                  '清除已完成任务',
                  'Clear finished tasks',
                )}
                title={
                  hideFinishedTasks
                    ? t(language, '显示已完成任务', 'Show finished tasks')
                    : t(language, '清除已完成任务', 'Clear finished tasks')
                }
                onClick={() => setHideFinishedTasks(v => !v)}
              >
                <CdsIcon name="Trash" size="small" />
              </button>
            ) : null}

            <ClaudePaneArrangeMenu
              dock={paneDock}
              expanded={paneExpanded}
              language={language}
              onDockChange={handleDockChange}
              onToggleExpand={handleToggleExpand}
              onOpenNewWindow={() => {
                if (onOpenNewWindow) {
                  onOpenNewWindow();
                } else {
                  window.open(window.location.href, '_blank');
                }
              }}
            />

            <button
              type="button"
              className="mp-toolbar-button"
              data-testid="pane-view-close"
              aria-label="Close workspace panel"
              title={t(language, '关闭面板', 'Close')}
              onClick={onClose}
            >
              <CdsIcon name="X" size="small" />
            </button>
          </div>
        </header>
      )}

      <section className="mp-inspector-panel">
        <RecoverableErrorBoundary
          boundaryId={`right-pane-${activeTab}`}
          language={language}
          compact
          resetKey={`${activeTab}:${fileSessionId ?? detail?.session.id ?? ''}:${focusedLiveThread?.threadId ?? activeThreadRootId ?? ''}`}
        >
          <Suspense fallback={<PaneLoadingFallback language={language} />}>
            {activeTab === 'overview' && (
              <WorkspaceOverviewSurface
                mode="drawer"
                language={language}
                detail={detail}
                sessionPlan={sessionPlan}
                liveThreads={scopedLiveThreads}
                discussionGroups={discussionGroups}
                onOpenDiscussionGroup={onOpenDiscussionGroup}
                onOpenTab={(tab, extra) => onSelectTab(tab, extra)}
                onSelectLiveThread={onSelectLiveThread}
                onOpenSettings={onOpenSettings}
              />
            )}
            {activeTab === 'browser' && (
              <WorkspaceBrowserPane
                language={language}
                projectKey={
                  detail?.session.repoId ||
                  detail?.session.workspacePath ||
                  detail?.session.id ||
                  fileSessionId ||
                  'home'
                }
              />
            )}
            {activeTab === 'bot_group' && rightBotGroupId && (
              <BotGroupRoomView
                key={`drawer-group-${rightBotGroupId}`}
                groupId={rightBotGroupId}
                projectPath={detail?.session.workspacePath}
                detectedClis={detectedClis ?? []}
                gateway={gateway}
                theme={theme}
                bots={bots}
                language={language}
                liveThreads={liveThreads}
                onOpenLiveThread={onSelectLiveThread}
                onOpenTab={onSelectTab}
                onOpenMailTarget={onOpenMailTarget}
                groupNameLookup={groupNameLookup}
                readOnlyDrawer
              />
            )}
            {activeTab === 'delivery' && <DeliveryHistoryPane theme={theme} />}
            {activeTab === 'doc' && (
              <WorkspaceFileBrowser
                onCommentReference={onCommentReference}
                key={
                  (fileSessionId ?? detail?.session.id ?? '') +
                  ':' +
                  (fileThreadId ?? '')
                }
                sessionId={fileSessionId ?? detail?.session.id}
                threadId={fileThreadId}
                request={fileRequest}
                rootLabel={
                  focusedLiveThread?.repoLabel ||
                  detail?.session.workspacePath
                    ?.split(/[\\/]/)
                    .filter(Boolean)
                    .at(-1) ||
                  detail?.session.title
                }
                paneExpanded={paneExpanded}
                onPaneExpand={handleToggleExpand}
                language={language}
                dark={theme === 'dark'}
                onClose={onClose}
              />
            )}
            {activeTab === 'thread' ? (
              <ThreadDrawerTab
                unreadQueue={detail?.unreadQueue}
                draftBuffer={chatDrafts.forChannel(
                  focusedLiveThread?.sessionId ?? rootPost?.sessionId ?? null,
                  `thread:${focusedLiveThread?.threadId ?? rootPost?.id ?? ''}`,
                )}
                rootPost={rootPost}
                replies={threadReplies}
                liveThreads={
                  hideFinishedTasks
                    ? scopedLiveThreads.filter(
                        th =>
                          th.status === 'running' ||
                          th.status === 'starting' ||
                          th.status === 'queued' ||
                          th.status === 'monitoring' ||
                          th.status === 'waiting' ||
                          th.status === 'awaiting_human' ||
                          th.status === 'stalled',
                      )
                    : scopedLiveThreads
                }
                onSelectLiveThread={onSelectLiveThread}
                focusedLiveThread={focusedLiveThread}
                focusedThreadEvents={focusedThreadEvents}
                onSteerLiveThread={onSteerLiveThread}
                detectedClis={detectedClis}
                gateway={gateway}
                kernels={kernels}
                agents={agents}
                channelTitle={
                  activeChannelObj
                    ? language === 'en'
                      ? activeChannelObj.slug
                      : activeChannelObj.title
                    : undefined
                }
                theme={theme}
                language={language}
                busy={busy}
                onReplyThread={onReplyThread}
                onThreadHistory={onThreadHistory}
                onToggleResolve={onToggleResolveThread}
                onRecoverWorkspaceQuery={onRecoverWorkspaceQuery}
                onOpenTab={onSelectTab}
              />
            ) : null}

            {activeTab === 'preview' ? (
              <MediaPreviewTab
                posts={posts}
                busy={busy}
                language={language}
                onOpenTab={onSelectTab}
              />
            ) : null}

            {activeTab === 'code' ? (
              <CodeDiffTab
                key={detail?.session.id}
                onOpenFileAtLine={openWorkspaceFileAtLine}
                sessionId={detail?.session.id ?? null}
                diffs={detail?.diffs ?? []}
                pins={detail?.pins ?? []}
                language={language}
                busy={busy}
                onCreateCodePin={({promptText, ...anchor}) =>
                  onCreatePin({
                    surfaceType: 'code_diff',
                    anchorJson: JSON.stringify(anchor),
                    promptText,
                  })
                }
              />
            ) : null}

            {activeTab === 'tasks' ? (
              <TasksPlanTab
                plan={detail?.activePlan ?? null}
                theme={theme}
                language={language}
                busy={busy}
                onDecompose={onDecompose}
                onMutate={onMutateTasks}
              />
            ) : null}

            {activeTab === 'dag' ? (
              <ExecutionFlowCanvas
                sessionId={detail?.session.id}
                sessionTitle={
                  detail?.session.title ||
                  t(language, '执行总览', 'Execution Overview')
                }
                liveThreads={liveThreads.filter(
                  th =>
                    detail &&
                    (th.sessionId === detail.session.id ||
                      th.sourceSessionId === detail.session.id),
                )}
                sessionPlan={sessionPlan}
                activePlan={detail?.activePlan ?? null}
                twinGraph={twinGraph}
                focusedNodeId={focusedFlowNodeId}
                focusedTask={focusedFlowTask}
                theme={theme}
                language={language}
                busy={busy}
                onSelectLiveThread={onSelectLiveThread}
                onRollbackCheckpoint={handleRollbackCheckpoint}
                onOpenDocs={() => onSelectTab('doc')}
                onOpenWorkspaceFile={openWorkspaceFileAtLine}
                onClearFocusedTask={() => {
                  onClearFocusedFlowTask?.();
                  onClearFocusedFlowNode?.();
                }}
              />
            ) : null}

            {activeTab === 'profile' ? (
              <MemberProfileTab
                member={activeMember}
                fallbackAuthor={
                  fallbackAuthorPost
                    ? {
                        id: fallbackAuthorPost.authorId,
                        name: fallbackAuthorPost.authorName,
                        kind: fallbackAuthorPost.authorKind,
                        avatar: fallbackAuthorPost.authorAvatar,
                        modelLabel: fallbackAuthorPost.modelLabel,
                      }
                    : null
                }
                posts={posts}
                channels={detail?.channels ?? []}
                collabDoc={detail?.collabDoc}
                theme={theme}
                language={language}
                busy={busy}
                onMention={h => onMentionMember?.(h)}
                onClonePersona={onClonePersona}
                onDeleteMember={onDeleteMember}
                onOpenSettings={() => onOpenSettings?.()}
                onJumpToPost={(_chId, threadId) => {
                  if (threadId) {
                    onSelectTab('thread', {threadId});
                  }
                }}
              />
            ) : null}
          </Suspense>
        </RecoverableErrorBoundary>
      </section>
    </aside>
  );
}
