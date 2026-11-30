import {
  lazy,
  Suspense,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
} from 'react';
import type {
  AgentPersonaRecord,
  BoardSceneDoc,
  CollabPostRecord,
  KernelId,
  NativeKernelCard,
  ShipReviewFinding,
  TaskMutation,
  TaskNodeRole,
  V4SessionDetail,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {CodeDiffTab} from './CodeDiffTab.tsx';
import {DagCheckpointTab} from './DagCheckpointTab.tsx';
import {MediaPreviewTab} from './MediaPreviewTab.tsx';
import {MemberProfileTab} from './MemberProfileTab.tsx';
import {MountedKernelsTab} from './MountedKernelsTab.tsx';
import {TasksPlanTab} from './TasksPlanTab.tsx';
import {ThreadDrawerTab} from './ThreadDrawerTab.tsx';
import {VerifyHtmlTab} from './VerifyHtmlTab.tsx';
import {t, type StudioLang} from './studioLocale.ts';

const BoardSpecTab = lazy(() =>
  import('./BoardSpecTab.tsx').then(m => ({default: m.BoardSpecTab})),
);
const CollabDocPane = lazy(() =>
  import('./CollabDocPane.tsx').then(m => ({default: m.CollabDocPane})),
);
const DeliveryHistoryPane = lazy(() => import('./DeliveryHistoryPane.tsx'));

export interface RightWorkspacePaneProps {
  readonly isOpen: boolean;
  readonly widthPx: number;
  readonly isDragging: boolean;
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
  readonly onReplyThread: (parentPostId: string, text: string) => Promise<void>;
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
}

const EMPTY_BOARD: BoardSceneDoc = {nodes: [], edges: [], revision: 0};

export function RightWorkspacePane({
  isOpen,
  widthPx,
  isDragging,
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
  focusedDocBlockId,
  kernels,
  roleRouting,
  theme,
  language = 'zh-CN',
  selfApprovalBlockedMsg,
  busy,
  onSaveDocBlock,
  onAddDocComment,
  onUpdateDocComment,
  onApplyQueuedComments,
  onRunNestedCouncil,
  onCompilePrdToSpec,
  onReplyThread,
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
}: RightWorkspacePaneProps): ReactElement {
  const posts = detail?.posts ?? [];
  const openDocCommentsCount =
    detail?.collabDoc?.blocks.reduce(
      (sum, blk) =>
        sum + blk.comments.filter(c => (c.status ?? 'open') === 'open').length,
      0,
    ) ?? 0;
  const diffCount = detail?.diffs.length ?? 0;
  const pinCount =
    detail?.pins.filter(p => p.status !== 'resolved').length ?? 0;
  const primaryCoderKernel =
    detail?.activePlan?.tasks.find(t => t.role === 'coder')?.assignedKernel ??
    roleRouting.coder;

  // Locate selected thread root or first post that has replies
  const topPosts = posts.filter(p => !p.parentPostId);
  const rootPost: CollabPostRecord | null =
    (activeThreadRootId
      ? topPosts.find(p => p.id === activeThreadRootId)
      : null) ??
    topPosts.find(p => (p.replyCount ?? 0) > 0) ??
    topPosts[topPosts.length - 1] ??
    null;
  const threadReplies = rootPost
    ? posts.filter(p => p.parentPostId === rootPost.id)
    : [];
  const activeChannelObj = detail?.channels?.find(
    c =>
      c.id === activeChannel ||
      c.slug === activeChannel ||
      c.id === rootPost?.channelId,
  );

  const tabs: readonly {
    readonly id: WorkspaceTabId;
    readonly label: string;
    readonly badge?: number;
  }[] = [
    {
      id: 'doc',
      label: t(language, '文档', 'Design Doc'),
      badge: openDocCommentsCount || undefined,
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

  return (
    <aside
      className="mp-inspector"
      id="workspace-inspector"
      hidden={!isOpen}
      style={{'--mp-inspector-width': `${widthPx}px`} as CSSProperties}
      data-testid="v4-right-workspace"
    >
      <div
        className="mp-inspector-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label={t(language, '调整右侧工作区宽度', 'Resize right workspace')}
        data-dragging={isDragging ? 'true' : undefined}
        onMouseDown={onStartResize}
      />

      <header className="mp-inspector-header">
        {isContextualView ? (
          <div className="sd-inspector-context-bar">
            <button
              type="button"
              className="sd-btn"
              style={{height: 24, padding: '0 8px', fontSize: 12}}
              onClick={() =>
                onSelectTab(activeTab === 'verify' ? 'code' : 'doc')
              }
            >
              <CdsIcon name="ArrowLeft" size="xs" />
              <span>
                {activeTab === 'verify'
                  ? t(language, '返回变更', 'Back to changes')
                  : t(language, '返回文档', 'Design Doc')}
              </span>
            </button>
            <strong style={{fontSize: 13}}>{contextualTitle}</strong>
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
          <button
            type="button"
            className="mp-toolbar-button"
            aria-label="Close workspace panel"
            title={t(language, '关闭右侧面板', 'Close panel')}
            onClick={onClose}
          >
            <CdsIcon name="X" size="small" />
          </button>
        </div>
      </header>

      <section className="mp-inspector-panel">
        <Suspense fallback={null}>
          {activeTab === 'delivery' && <DeliveryHistoryPane theme={theme} />}
          {activeTab === 'doc' ? (
            detail ? (
              <CollabDocPane
                doc={detail.collabDoc}
                specIR={detail.specIR}
                agents={agents}
                focusedBlockId={focusedDocBlockId}
                language={language}
                busy={busy}
                onSaveBlock={onSaveDocBlock}
                onAddComment={onAddDocComment}
                onUpdateComment={onUpdateDocComment}
                onApplyQueuedComments={onApplyQueuedComments}
                onRunNestedCouncil={onRunNestedCouncil}
                onCompileSpec={onCompilePrdToSpec}
                onOpenBoard={() => onSelectTab('board')}
                onOpenTasks={() => onSelectTab('tasks')}
              />
            ) : (
              <p className="mp-inspector-empty">
                {t(
                  language,
                  '新建或打开会话后，可在此进行实时多人 / 多智能体 PRD 共编并生成结构化 Spec。',
                  'Start or select a session to co-edit PRD and compile Spec IR.',
                )}
              </p>
            )
          ) : null}

          {activeTab === 'thread' ? (
            <ThreadDrawerTab
              rootPost={rootPost}
              replies={threadReplies}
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
                detail?.session.repoId ? () => onSelectTab('verify') : undefined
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
              verificationSessionId={
                detail?.session.repoId ? detail.session.id : undefined
              }
              verifiedCandidate={detail?.activePlan?.verifiedCandidate}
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
            <DagCheckpointTab
              plan={detail?.activePlan ?? null}
              language={language}
              busy={busy}
              onRetryTask={taskId => onExecuteTasks({taskIds: [taskId]})}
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
      </section>
    </aside>
  );
}
