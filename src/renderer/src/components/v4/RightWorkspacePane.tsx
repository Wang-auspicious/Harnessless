import {BOT_INBOX_SESSION_ID} from '../../../../shared/bot-chat.ts';
import {WorkspaceFileBrowser} from './WorkspaceFileBrowser.tsx';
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
import {
  PaneLoadingFallback,
  RecoverableErrorBoundary,
} from './RecoverableErrorBoundary.tsx';
import type {
  AgentPersonaRecord,
  BoardSceneDoc,
  CollabPostRecord,
  KernelId,
  NativeKernelCard,
  ShipReviewFinding,
  TaskMutation,
  TaskNodeRole,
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
import {MountedKernelsTab} from './MountedKernelsTab.tsx';
import {TasksPlanTab} from './TasksPlanTab.tsx';
import {
  ThreadDrawerTab,
  type ThreadDrawerTabProps,
} from './ThreadDrawerTab.tsx';
import {VerifyHtmlTab} from './VerifyHtmlTab.tsx';
import {
  localizeAgentName,
  localizeThreadTitle,
  t,
  type StudioLang,
} from './studioLocale.ts';

const BoardSpecTab = lazyWithRetry(
  () => import('./BoardSpecTab.tsx').then(m => ({default: m.BoardSpecTab})),
  {reloadKey: 'BoardSpecTab'},
);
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
export interface RightWorkspacePaneProps {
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
  readonly roleRouting: Record<TaskNodeRole, KernelId>;
  readonly theme: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly selfApprovalBlockedMsg: string | null;
  readonly busy: boolean;
  readonly onSaveDocBlock: (blockId: string, markdown: string) => Promise<void>;
  readonly onAddDocComment: (
    blockId: string,
    input: {
      readonly text: string;
      readonly anchorQuote?: string;
      readonly suggestedReplacement?: string;
      readonly queuedForSteering?: boolean;
    },
  ) => Promise<void>;
  readonly onUpdateDocComment?: (
    blockId: string,
    commentId: string,
    action:
      'resolve' | 'reopen' | 'accept' | 'dismiss' | 'reply' | 'toggle_queue',
    replyText?: string,
  ) => Promise<void>;
  readonly onApplyQueuedComments?: (
    prompt?: string,
    commentIds?: readonly string[],
  ) => Promise<void>;
  readonly onRunNestedCouncil?: (focusBlockId?: string) => Promise<void>;
  readonly onCompilePrdToSpec: () => Promise<void>;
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
  readonly onReactPost: (postId: string, emoji: string) => Promise<void>;
  readonly onRecoverWorkspaceQuery?: (failedId: string) => Promise<void>;
  readonly onSaveMockupHtml: (
    postId: string,
    attachmentId: string,
    htmlContent: string,
  ) => Promise<void>;
  readonly onSelectPollOption: (
    postId: string,
    attachmentId: string,
    optionId: string,
  ) => Promise<void>;
  readonly onDecompose: (force?: boolean) => Promise<void>;
  readonly onMutateTasks: (mutation: TaskMutation) => Promise<void>;
  readonly onExecuteTasks: (opts?: {
    readonly resumeOnly?: boolean;
    readonly taskIds?: readonly string[];
  }) => Promise<void>;
  readonly onSaveBoard: (nextBoard: BoardSceneDoc) => Promise<void>;
  readonly onCreatePin: (input: {
    readonly surfaceType: 'board' | 'spec_ir' | 'code_diff' | 'html_verify';
    readonly anchorJson: string;
    readonly specNodeId?: string;
    readonly promptText: string;
  }) => Promise<void>;
  readonly onResolvePin: (pinId: string, askAgent: boolean) => Promise<void>;
  readonly onRunQuantize: () => Promise<void>;
  readonly onRunShip: (opts: {
    readonly reviewDepth: 'fast' | 'standard' | 'deep';
    readonly reviewerKernel: KernelId;
    readonly policyMode: 'shadow' | 'enforced';
  }) => Promise<void>;
  readonly onApproveAndDeliver: (reviewId: string) => Promise<void>;
  readonly onMergeDelivery: () => Promise<void>;
  readonly onRejectAndPin: (reviewId: string, comment: string) => Promise<void>;
  readonly onSendFindingToTriage?: (finding: ShipReviewFinding) => void;
  readonly onProbeKernels: () => Promise<void>;
  readonly onUpdateRouting: (
    patch: Partial<Record<TaskNodeRole, KernelId>>,
  ) => Promise<void>;
  readonly onPostCollab: (input: {
    readonly fromKernel: KernelId;
    readonly toKernel: KernelId;
    readonly kind: string;
    readonly audienceScope: string;
    readonly content: string;
  }) => Promise<void>;
  readonly twinGraph?: TwinWorkflowGraph | null;
  readonly sessionPlan?:
    import('../../../../shared/session-plan-types.ts').SessionPlanView | null;
  readonly onRollbackTwin?: (nodeId: string, reason: string) => Promise<void>;
  readonly onOpenFullTwinGraph?: () => void;
  readonly focusedFlowTask?: DrawerTaskItem | null;
  readonly onClearFocusedFlowTask?: () => void;
}

const EMPTY_BOARD: BoardSceneDoc = {nodes: [], edges: [], revision: 0};

export function RightWorkspacePane({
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
  roleRouting,
  theme,
  language = 'zh-CN',
  selfApprovalBlockedMsg,
  busy,
  onReplyThread,
  onThreadHistory,
  chatDrafts,
  onToggleResolveThread,
  onReactPost,
  onRecoverWorkspaceQuery,
  onSaveMockupHtml,
  onSelectPollOption,
  onDecompose,
  onMutateTasks,
  onExecuteTasks,
  onSaveBoard,
  onCreatePin,
  onResolvePin,
  onRunQuantize,
  onRunShip,
  onApproveAndDeliver,
  onMergeDelivery,
  onRejectAndPin,
  onSendFindingToTriage,
  onProbeKernels,
  onUpdateRouting,
  onPostCollab,
  twinGraph = null,
  sessionPlan = null,
  onRollbackTwin,
  focusedFlowTask = null,
  onClearFocusedFlowTask,
}: RightWorkspacePaneProps): ReactElement {
  const posts = detail?.posts ?? [];
  const diffCount = detail?.diffs.length ?? 0;
  const pinCount =
    detail?.pins.filter(p => p.status !== 'resolved').length ?? 0;
  const primaryCoderKernel =
    detail?.activePlan?.tasks.find(t => t.role === 'coder')?.assignedKernel ??
    roleRouting.coder;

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

  const tabs: readonly {
    readonly id: WorkspaceTabId;
    readonly label: string;
    readonly badge?: number;
  }[] = [
    {
      id: 'doc',
      label: t(language, '文件', 'Files'),
    },
    {
      id: 'verify',
      label: t(language, '验收', 'Verify'),
    },
    {
      id: 'board',
      label: t(language, '白板', 'Canvas'),
      badge: pinCount || undefined,
    },
    {
      id: 'code',
      label: t(language, '变更', 'Changes'),
      badge: diffCount || undefined,
    },
  ];

  const isContextualView = !tabs.some(tb => tb.id === activeTab);
  const contextualTitle =
    activeTab === 'delivery'
      ? t(language, '工程交付现场', 'Delivery history')
      : activeTab === 'thread'
        ? t(language, '线程讨论', 'Thread')
        : activeTab === 'profile'
          ? t(language, '成员资料', 'Member Profile')
          : activeTab === 'preview'
            ? t(language, '媒体预览', 'Preview')
            : activeTab === 'tasks'
              ? t(language, '任务拆解', 'Tasks')
              : activeTab === 'verify'
                ? t(language, '验证与交付', 'Verify & Deliver')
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
          ) : isContextualView ? (
            <div className="sd-inspector-context-bar">
              <button
                type="button"
                className="mp-pane-back-btn"
                onClick={() =>
                  onSelectTab(activeTab === 'verify' ? 'code' : 'doc')
                }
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
            {activeTab === 'delivery' && <DeliveryHistoryPane theme={theme} />}
            {activeTab === 'doc' && (
              <WorkspaceFileBrowser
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
                onReact={onReactPost}
                onRecoverWorkspaceQuery={onRecoverWorkspaceQuery}
                onOpenTab={onSelectTab}
              />
            ) : null}

            {activeTab === 'board' ? (
              detail ? (
                <BoardSpecTab
                  sessionId={detail.session.id}
                  board={detail.board ?? EMPTY_BOARD}
                  specIR={detail.specIR}
                  quantization={detail.quantization}
                  pins={detail.pins}
                  theme={theme}
                  language={language}
                  busy={busy}
                  onSaveBoard={onSaveBoard}
                  onCreatePin={input => onCreatePin(input)}
                  onResolvePin={onResolvePin}
                  onRunQuantize={onRunQuantize}
                />
              ) : (
                <p className="mp-inspector-empty">
                  {t(
                    language,
                    '打开项目后可在此编辑架构拓扑白板并与 Spec 契约联动。',
                    'Open a project to collaborate on the architecture canvas.',
                  )}
                </p>
              )
            ) : null}

            {activeTab === 'preview' ? (
              <MediaPreviewTab
                posts={posts}
                busy={busy}
                language={language}
                onOpenTab={onSelectTab}
                onSaveMockupHtml={onSaveMockupHtml}
                onSelectPollOption={onSelectPollOption}
              />
            ) : null}

            {activeTab === 'code' ? (
              <CodeDiffTab
                onOpenVerification={
                  detail?.session.repoId
                    ? () => onSelectTab('verify')
                    : undefined
                }
                sessionId={detail?.session.id ?? null}
                diffs={detail?.diffs ?? []}
                pins={detail?.pins ?? []}
                language={language}
                busy={busy}
                onCreateCodePin={input =>
                  onCreatePin({
                    surfaceType: 'code_diff',
                    anchorJson: JSON.stringify({
                      filePath: input.filePath,
                      line: input.line,
                    }),
                    promptText: input.promptText,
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
                onExecute={onExecuteTasks}
              />
            ) : null}

            {activeTab === 'verify' ? (
              <VerifyHtmlTab
                latestShip={detail?.latestShip ?? null}
                sessionId={detail?.session.id}
                verificationSessionId={
                  detail?.session.repoId ? detail.session.id : undefined
                }
                verifiedCandidate={detail?.activePlan?.verifiedCandidate}
                onOpenFileAtLine={openWorkspaceFileAtLine}
                onOpenDiff={() => onSelectTab('code')}
                onOpenThread={id => {
                  const matched = liveThreads.find(th => th.threadId === id);
                  if (matched && onSelectLiveThread) {
                    onSelectLiveThread(matched);
                    onSelectTab('thread');
                  }
                }}
                coderKernel={primaryCoderKernel}
                theme={theme}
                language={language}
                selfApprovalBlockedMsg={selfApprovalBlockedMsg}
                busy={busy}
                onRunShip={onRunShip}
                onApproveAndDeliver={onApproveAndDeliver}
                deliveryReady={detail?.session.stage === 'delivered'}
                onMergeDelivery={onMergeDelivery}
                onRejectAndPin={onRejectAndPin}
                onSendFindingToTriage={onSendFindingToTriage}
              />
            ) : null}

            {activeTab === 'kernels' ? (
              <MountedKernelsTab
                sessionId={detail?.session.id ?? null}
                kernels={kernels}
                roleRouting={roleRouting}
                collabFeed={detail?.collabFeed ?? []}
                theme={theme}
                language={language}
                busy={busy}
                onProbeKernels={onProbeKernels}
                onUpdateRouting={onUpdateRouting}
                onPostCollab={onPostCollab}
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
                focusedTask={focusedFlowTask}
                theme={theme}
                language={language}
                busy={busy}
                onSelectLiveThread={onSelectLiveThread}
                onRollbackCheckpoint={
                  onRollbackTwin
                    ? async cpId => {
                        await onRollbackTwin(cpId, 'Rollback from Flow canvas');
                      }
                    : undefined
                }
                onRetryTask={taskId => onExecuteTasks({taskIds: [taskId]})}
                onOpenDocs={() => onSelectTab('doc')}
                onClearFocusedTask={onClearFocusedFlowTask}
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
