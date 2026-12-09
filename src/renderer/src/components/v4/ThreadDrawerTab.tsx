import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from 'react';
import {getBridgeConfig, v4Api} from '../../api/v4-client.ts';
import {postToolActivity} from './post-tool-activity.ts';
import {TranscriptViewMenu} from './TranscriptViewMenu.tsx';
import {
  ConversationFiles,
  ConversationFileReceipts,
  fileReceipt,
} from './ConversationFileReceipts.tsx';
import {postTurnTails, type TurnFiles} from './turn-file-activity.ts';
import type {
  AgentPersonaRecord,
  CollabPostRecord,
  PostAttachment,
  UnifiedThreadEventItem,
  UnifiedThreadProjection,
  UnreadQueueItem,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import {buildComposerModels} from './composer-models.ts';
import {
  ConversationTurn,
  ConversationTail,
  ConversationTranscript,
} from './ConversationTurn.tsx';
import {inferCliHistoryCapabilitiesFromLabel} from '../../../../shared/cli-history-capabilities.ts';
import {MessageActions, type ActionMessage} from './MessageActions.tsx';
import {ThreadComposer} from './ThreadComposer.tsx';
import {NativeClaudeTerminal} from './NativeClaudeTerminal.tsx';
import {
  useComposerRun,
  hasCliEffort,
  contextUsage,
} from './ConversationComposer.tsx';
import type {ConversationRunOptions} from '../../../../shared/v4-types.ts';
import {classifyTurnFailureText} from '../../../../shared/turn-notice-classifier.ts';
import type {DiscoveredLocalCli} from '../../../../main/providers/local-cli-discovery.ts';
import type {ChatDrafts} from './chat-drafts.ts';
import {BotCandidateReview} from './BotCandidateReview.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {TurnActivityBlocks, TurnInlineNoticeRow} from './ClaudeStreamCards.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {NativeProviderPromptCard} from './approval/NativeProviderPromptCard.tsx';
import {InteractiveBreadcrumbBar} from './InteractiveBreadcrumbBar.tsx';
import type {BreadcrumbSegment} from './conversation-breadcrumb-model.ts';
import {
  localizeAgentName,
  localizeThreadTitle,
  t,
  type StudioLang,
} from './studioLocale.ts';
import {projectThreadEventsToTimeline} from '../session/session-timeline-projection.ts';
import {SessionTimeline} from '../session/SessionTimeline.tsx';

export interface ThreadDrawerTabProps {
  readonly draftBuffer: ReturnType<ChatDrafts['forChannel']>;
  readonly rootPost: CollabPostRecord | null;
  readonly onThreadHistory?: (
    sessionId: string,
    threadId: string,
    postId: string,
    action: 'rewind' | 'fork',
    tail?: string,
  ) => Promise<boolean>;
  readonly replies: readonly CollabPostRecord[];
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly onSelectLiveThread?: (thread: UnifiedThreadProjection) => void;
  readonly focusedLiveThread?: UnifiedThreadProjection | null;
  readonly unreadQueue?: readonly UnreadQueueItem[];
  readonly focusedThreadEvents?: readonly UnifiedThreadEventItem[];
  readonly detectedClis?: readonly DiscoveredLocalCli[];
  readonly gateway?: import('../../api/v4-types.ts').GatewaySnapshot | null;
  readonly kernels?: readonly import('../../api/v4-types.ts').NativeKernelCard[];
  readonly onSteerLiveThread?: (
    threadId: string,
    action: 'continue' | 'pause' | 'retry',
    instruction?: string,
    composerRun?: ConversationRunOptions,
  ) => Promise<void>;
  readonly agents: readonly AgentPersonaRecord[];
  readonly channelTitle?: string;
  readonly theme: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly onReplyThread: (
    parentPostId: string,
    text: string,
    composerRun?: ConversationRunOptions,
  ) => Promise<boolean>;
  readonly onToggleResolve: (
    postId: string,
    nextStatus: 'open' | 'resolved',
  ) => Promise<void>;
  readonly onRecoverWorkspaceQuery?: (failedId: string) => Promise<void>;
  readonly onOpenTab: (
    tab: WorkspaceTabId,
    extra?: {readonly blockId?: string; readonly threadId?: string},
  ) => void;
  readonly breadcrumbContext?: {
    readonly segments?: readonly BreadcrumbSegment[];
    readonly projectName?: string | null;
    readonly parentTitle?: string | null;
    readonly inspectorOpen: boolean;
    readonly activeTab: WorkspaceTabId;
    readonly onBackToParent: () => void;
    readonly onToggleFlow: () => void;
    readonly onToggleDocs: () => void;
  };
}

function isRunningThreadStatus(status: string): boolean {
  return (
    status === 'running' ||
    status === 'starting' ||
    status === 'queued' ||
    status === 'monitoring' ||
    status === 'waiting' ||
    status === 'awaiting_human' ||
    status === 'stalled'
  );
}

interface ThreadDecisionOption {
  readonly id: string;
  readonly label: string;
  readonly summary?: string;
}

interface ThreadDecisionCardData {
  readonly decisionId: string;
  readonly question: string;
  readonly context?: string;
  readonly options: readonly ThreadDecisionOption[];
  readonly recommendedOptionId?: string;
  readonly status: 'open' | 'decided';
  readonly chosenOptionId?: string;
  readonly chosenOptionLabel?: string;
  readonly rationale?: string;
  readonly decidedBy?: string;
  readonly senderKind?: 'human' | 'bot';
  readonly senderName?: string;
}

function ThreadDecisionCard({
  threadId,
  card,
  language,
  busy,
}: {
  readonly threadId: string;
  readonly card: ThreadDecisionCardData;
  readonly language: StudioLang;
  readonly busy: boolean;
}): ReactElement {
  const [selectedId, setSelectedId] = useState(
    card.chosenOptionId ||
      card.recommendedOptionId ||
      card.options[0]?.id ||
      '',
  );
  const [rationale, setRationale] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localResolved, setLocalResolved] = useState<{
    chosenOptionId: string;
    chosenOptionLabel: string;
    rationale?: string;
    decidedBy: string;
  } | null>(null);

  const isDecided = card.status === 'decided' || localResolved !== null;
  const effectiveChosenId =
    localResolved?.chosenOptionId ?? card.chosenOptionId;
  const effectiveChosenLabel =
    localResolved?.chosenOptionLabel ??
    card.chosenOptionLabel ??
    card.options.find(o => o.id === effectiveChosenId)?.label ??
    effectiveChosenId ??
    '';
  const effectiveRationale = localResolved?.rationale ?? card.rationale;
  const effectiveDecider =
    localResolved?.decidedBy ??
    (card.senderKind === 'bot'
      ? t(
          language,
          `Bot 代决策 · ${card.senderName || card.decidedBy || 'Harnessless Bot'}`,
          `Bot decision · ${card.senderName || card.decidedBy || 'Harnessless Bot'}`,
        )
      : card.decidedBy || t(language, '人工已拍板', 'Decided by you'));

  const handleConfirm = async (): Promise<void> => {
    if (!selectedId || submitting || isDecided) return;
    setSubmitting(true);
    setError(null);
    try {
      const bridge = getBridgeConfig();
      const res = await fetch(
        `${bridge.apiBaseUrl}/api/v4/threads/${encodeURIComponent(threadId)}/decisions/${encodeURIComponent(card.decisionId)}/resolve`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bridge.sessionToken}`,
          },
          body: JSON.stringify({
            chosenOptionId: selectedId,
            rationale: rationale.trim() || undefined,
            senderKind: 'human',
          }),
        },
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `HTTP ${res.status}`);
      }
      const picked = card.options.find(o => o.id === selectedId);
      setLocalResolved({
        chosenOptionId: selectedId,
        chosenOptionLabel: picked?.label ?? selectedId,
        rationale: rationale.trim() || undefined,
        decidedBy: t(language, '人工已拍板', 'Decided by you'),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      className="cds-thread-decision-card"
      data-testid={`thread-decision-card-${card.decisionId}`}
      data-status={isDecided ? 'decided' : 'open'}
    >
      <div className="cds-thread-decision-head">
        <span className="cds-thread-decision-badge">
          {isDecided
            ? effectiveDecider
            : t(language, '等待拍板 · 问题卡片', 'Needs decision')}
        </span>
      </div>
      <p className="cds-thread-decision-question">{card.question}</p>
      {card.context ? (
        <p className="cds-thread-decision-context">{card.context}</p>
      ) : null}
      <div className="cds-thread-decision-options" role="radiogroup">
        {card.options.map(opt => {
          const isChosen = isDecided && effectiveChosenId === opt.id;
          const isSelected = !isDecided && selectedId === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              disabled={isDecided || submitting || busy}
              className={`cds-thread-decision-option${isSelected ? ' is-selected' : ''}${isChosen ? ' is-chosen' : ''}`}
              onClick={() => setSelectedId(opt.id)}
            >
              <span aria-hidden="true">
                {isChosen ? '✓' : isSelected ? '●' : '○'}
              </span>
              <span className="cds-thread-decision-option-body">
                <span className="cds-thread-decision-option-label">
                  {opt.label}
                  {!isDecided && opt.id === card.recommendedOptionId
                    ? t(language, '（推荐）', ' (Recommended)')
                    : ''}
                </span>
                {opt.summary ? (
                  <span className="cds-thread-decision-option-summary">
                    {opt.summary}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
      {isDecided ? (
        <div
          className="cds-thread-decision-resolution"
          data-testid="thread-decision-resolution"
        >
          <strong>{t(language, '已选方案：', 'Chosen: ')}</strong>
          {effectiveChosenLabel}
          {effectiveRationale ? ` · ${effectiveRationale}` : ''}
        </div>
      ) : (
        <div className="cds-thread-decision-foot">
          <input
            type="text"
            className="cds-thread-decision-rationale"
            value={rationale}
            disabled={submitting || busy}
            placeholder={t(language, '补充理由（可选）', 'Optional rationale…')}
            onChange={e => setRationale(e.target.value)}
          />
          <button
            type="button"
            className="sd-btn is-primary"
            disabled={!selectedId || submitting || busy}
            onClick={() => void handleConfirm()}
          >
            {submitting
              ? t(language, '提交并继续…', 'Resuming…')
              : t(language, '确认并继续执行', 'Confirm & Continue')}
          </button>
        </div>
      )}
      {error ? <div className="history-error">{error}</div> : null}
    </section>
  );
}

function formatThreadRightStatus(
  th: UnifiedThreadProjection,
  language: StudioLang,
): {readonly text: string; readonly isDanger: boolean} {
  if (th.status === 'failed' || th.status === 'stalled') {
    return {text: t(language, '失败', 'Failed'), isDanger: true};
  }
  if (th.status === 'paused') {
    return {text: t(language, '已停止', 'Stopped'), isDanger: false};
  }
  const startMs = Date.parse(th.createdAt);
  const endMs = Date.parse(th.updatedAt);
  const elapsedMs =
    Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
      ? endMs - startMs
      : 0;
  if (elapsedMs >= 1000) {
    const sec = Math.floor(elapsedMs / 1000);
    if (sec >= 60) {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return {
        text: `${m}m ${String(s).padStart(2, '0')}s`,
        isDanger: false,
      };
    }
    return {text: `${sec}s`, isDanger: false};
  }
  if (isRunningThreadStatus(th.status)) {
    return {text: t(language, '运行中', 'Running'), isDanger: false};
  }
  return {text: t(language, '已完成', 'Done'), isDanger: false};
}

function eventFiles(event?: UnifiedThreadEventItem): PostAttachment[] {
  return event && Array.isArray(event.data.attachments)
    ? event.data.attachments.filter(
        (att): att is PostAttachment =>
          att &&
          typeof att === 'object' &&
          typeof att.id === 'string' &&
          typeof att.title === 'string' &&
          Boolean(fileReceipt(att)),
      )
    : [];
}
export function ThreadDrawerTab(props: ThreadDrawerTabProps): ReactElement {
  const attachments = useMemo(
    () =>
      [...(props.rootPost ? [props.rootPost] : []), ...props.replies]
        .filter(p => p.authorKind !== 'human')
        .flatMap(p => p.attachments)
        .concat((props.focusedThreadEvents ?? []).flatMap(eventFiles)),
    [props.rootPost, props.replies, props.focusedThreadEvents],
  );
  const thread = props.focusedLiveThread;
  return (
    <ConversationFiles
      key={thread?.threadId ?? props.rootPost?.id}
      sessionId={thread?.sessionId ?? props.rootPost?.sessionId}
      threadId={thread?.threadId}
      attachments={attachments}
      language={props.language ?? 'zh-CN'}
    >
      <ThreadConversation {...props} />
    </ConversationFiles>
  );
}
function ThreadConversation({
  rootPost,
  onThreadHistory,
  draftBuffer,
  replies,
  liveThreads = [],
  onSelectLiveThread,
  focusedLiveThread = null,
  focusedThreadEvents = [],
  unreadQueue = [],
  onSteerLiveThread,
  detectedClis,
  gateway,
  kernels,
  theme,
  language = 'zh-CN',
  busy,
  onReplyThread,
  breadcrumbContext,
}: ThreadDrawerTabProps): ReactElement {
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const menuHeader = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!viewMenuOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!menuHeader.current?.contains(event.target as Node))
        setViewMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setViewMenuOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [viewMenuOpen]);
  const {text} = useSyncExternalStore(draftBuffer.subscribe, draftBuffer.read);
  const setText = (value: string) =>
    draftBuffer.update(draft => ({...draft, text: value}));
  const models = useMemo(
    () => buildComposerModels(detectedClis, gateway, kernels),
    [detectedClis, gateway, kernels],
  );
  const [run, updateRun] = useComposerRun(
    'thread:' + (focusedLiveThread?.threadId ?? rootPost?.id ?? 'none'),
  );
  const nextRun: ConversationRunOptions = {
    mode: 'auto',
    ...run,
    thinkingLevel: hasCliEffort(run.cliId)
      ? (run.thinkingLevel ?? 'high')
      : undefined,
  };
  const [steerError, setSteerError] = useState('');
  const [steering, setSteering] = useState(false);
  const [finishedOpen, setFinishedOpen] = useState(true);

  const sendSteer = async (
    action: 'continue' | 'pause' | 'retry',
    customInstruction?: string,
    options = nextRun,
  ): Promise<void> => {
    if (
      !focusedLiveThread ||
      !onSteerLiveThread ||
      (steering && action !== 'pause')
    )
      return;
    setSteering(true);
    setSteerError('');
    try {
      await onSteerLiveThread(
        focusedLiveThread.threadId,
        action,
        customInstruction?.trim() || undefined,
        action === 'pause' ? undefined : options,
      );
      if (customInstruction)
        draftBuffer.update(draft =>
          draft.text === customInstruction ? {...draft, text: ''} : draft,
        );
    } catch (error) {
      setSteerError(error instanceof Error ? error.message : String(error));
    } finally {
      setSteering(false);
    }
  };

  const viewport = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const focusComposer = () =>
    pane.current
      ?.querySelector<HTMLTextAreaElement>('textarea.mpw-input')
      ?.focus();
  const renderMessage = (
    post: ActionMessage,
    tail: string,
    body: ReactElement,
    testId?: string,
    files?: TurnFiles,
  ) => {
    const storedFiles =
      [rootPost, ...replies].find(p => p?.id === post.id)?.attachments ?? [];
    const projectedFiles = eventFiles(
      focusedThreadEvents.find(event => String(event.id) === post.id),
    );
    const attachments =
      post.authorKind === 'human'
        ? []
        : [
            ...new Map(
              [...storedFiles, ...projectedFiles].map(att => [att.id, att]),
            ).values(),
          ];
    const scope = focusedLiveThread?.threadId ?? rootPost?.id;
    const actions = (
      <MessageActions
        post={post}
        lastPostId={tail}
        busy={busy || steering}
        language={language}
        timeLabel={new Date(post.createdAt).toLocaleTimeString(language, {
          hour: '2-digit',
          minute: '2-digit',
        })}
        focusComposer={focusComposer}
        onHistory={async (action, target, expectedTail, editText) => {
          if (!scope || !onThreadHistory) return false;
          if (
            !(await onThreadHistory(
              target.sessionId,
              scope,
              target.id,
              action === 'edit' ? 'rewind' : action,
              expectedTail,
            ))
          )
            return false;
          if (action === 'fork') return true;
          const nextText = editText ?? target.content;
          setText(nextText);
          if (action === 'edit') {
            if (focusedLiveThread && onSteerLiveThread)
              await sendSteer('continue', nextText);
            else if (
              rootPost &&
              (await onReplyThread(rootPost.id, nextText, nextRun))
            ) {
              draftBuffer.update(draft =>
                draft.text === nextText ? {...draft, text: ''} : draft,
              );
            } else return false;
          }
          return true;
        }}
      />
    );
    return (
      <ConversationTurn
        key={post.id}
        human={post.authorKind === 'human'}
        actions={actions}
        testId={testId}
      >
        {body}
        <ConversationFileReceipts
          attachments={attachments}
          {...files}
          settled={Boolean(files)}
        />
      </ConversationTurn>
    );
  };

  /* ---- Unified Conversation View for Any Focused Live Thread ---- */
  if (focusedLiveThread) {
    const th = focusedLiveThread;
    const isRunning =
      th.status === 'running' ||
      th.status === 'starting' ||
      th.status === 'monitoring';

    const {blocks: threadBlocks, pendingNativePrompt} =
      projectThreadEventsToTimeline({
        thread: th,
        events: focusedThreadEvents,
        rootPost,
        replies,
        language,
      });

    const elapsedSec = Math.max(
      0,
      Math.floor((Date.now() - Date.parse(th.createdAt)) / 1000),
    );
    const thinking =
      th.activeTool === 'model_invoke' || th.activeOperation === 'bot-turn';
    const activityLabel = thinking
      ? t(language, '正在思考…', 'Thinking…')
      : t(language, '正在执行…', 'Working…');

    return (
      <div ref={pane} className="mp-subagent-pane" data-testid="v4-thread-tab">
        {breadcrumbContext ? (
          <header ref={menuHeader} className="mpw-header code-thread-header">
            <InteractiveBreadcrumbBar
              segments={breadcrumbContext.segments}
              projectName={
                breadcrumbContext.projectName || th.repoLabel || null
              }
              parentTitle={breadcrumbContext.parentTitle}
              currentTitle={localizeThreadTitle(th.title, language)}
              menuOpen={viewMenuOpen}
              onToggleTitleMenu={() => setViewMenuOpen(v => !v)}
              statusTone={
                isRunning
                  ? 'running'
                  : th.status === 'done'
                    ? 'done'
                    : th.status === 'paused'
                      ? 'paused'
                      : th.status === 'awaiting_human' ||
                          th.status === 'stalled'
                        ? 'attention'
                        : th.status === 'failed' || th.status === 'interrupted'
                          ? 'failed'
                          : 'idle'
              }
              statusLabel={
                isRunning
                  ? t(language, '运行中', 'Running')
                  : th.status === 'done'
                    ? t(language, '已完成', 'Done')
                    : th.status === 'paused'
                      ? t(language, '已停止', 'Paused')
                      : th.status === 'awaiting_human'
                        ? t(language, '等待拍板', 'Needs input')
                        : t(language, '就绪', 'Ready')
              }
              statusDetail={[
                th.modelLabel ? `${th.modelLabel}` : '',
                th.branch ? `branch ${th.branch}` : '',
                th.lastSummary || '',
              ]
                .filter(Boolean)
                .join(' · ')}
              inspectorOpen={breadcrumbContext.inspectorOpen}
              activeTab={breadcrumbContext.activeTab}
              language={language}
              onClickProject={breadcrumbContext.onToggleDocs}
              onClickParent={breadcrumbContext.onBackToParent}
              onToggleFlow={breadcrumbContext.onToggleFlow}
              onToggleDocs={breadcrumbContext.onToggleDocs}
              onSteerAction={
                onSteerLiveThread ? action => void sendSteer(action) : undefined
              }
            />
            {viewMenuOpen && (
              <div
                className="code-thread-view-menu"
                role="menu"
                aria-label={t(language, '对话显示', 'Transcript view')}
              >
                <TranscriptViewMenu
                  language={language}
                  onClose={() => setViewMenuOpen(false)}
                />
              </div>
            )}
          </header>
        ) : null}
        <div
          ref={viewport}
          className="mp-subagent-stream"
          data-testid="live-thread-drawer"
        >
          <ConversationTranscript
            scope={th.threadId}
            data-testid="live-thread-events-list"
          >
            <SessionTimeline
              blocks={threadBlocks}
              language={language}
              busy={steering || busy}
              activeModelLabel={th.modelLabel || undefined}
              showLiveFooter={isRunning && !th.error}
              liveFooterLabel={activityLabel}
              liveFooterActivity={thinking ? 'think' : 'default'}
              liveFooterElapsedSec={elapsedSec}
              testId="v4-thread-replay-list"
              onRetryTurn={
                onSteerLiveThread ? () => void sendSteer('retry') : undefined
              }
              renderMessageActions={
                onThreadHistory
                  ? post => {
                      const lastMsgId = [...threadBlocks]
                        .reverse()
                        .find(
                          b =>
                            b.kind === 'user_message' ||
                            (b.kind === 'assistant_text' && !b.intermediate),
                        );
                      const tailId =
                        lastMsgId?.kind === 'user_message'
                          ? lastMsgId.postId
                          : lastMsgId?.kind === 'assistant_text'
                            ? lastMsgId.postId
                            : post.id;
                      const caps = inferCliHistoryCapabilitiesFromLabel(
                        th.modelLabel,
                      );
                      return (
                        <MessageActions
                          post={{
                            id: post.id,
                            sessionId: th.sessionId,
                            authorKind:
                              post.authorKind === 'human' ? 'human' : 'agent',
                            createdAt: post.createdAt,
                            content: post.content,
                          }}
                          lastPostId={tailId}
                          busy={busy || steering || isRunning}
                          language={language}
                          capabilities={caps}
                          timeLabel={new Date(
                            post.createdAt,
                          ).toLocaleTimeString(language, {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                          focusComposer={focusComposer}
                          onHistory={async (
                            action,
                            target,
                            expectedTail,
                            editText,
                          ) => {
                            if (
                              !(await onThreadHistory(
                                th.sessionId,
                                th.threadId,
                                target.id,
                                action === 'edit' ? 'rewind' : action,
                                expectedTail,
                              ))
                            )
                              return false;
                            if (action === 'fork') return true;
                            const nextText = editText ?? target.content;
                            setText(nextText);
                            if (action === 'edit' && onSteerLiveThread) {
                              await sendSteer('continue', nextText);
                            }
                            return true;
                          }}
                        />
                      );
                    }
                  : undefined
              }
              renderDecisionPrompt={prompt => (
                <ThreadDecisionCard
                  threadId={th.threadId}
                  card={{
                    decisionId: prompt.decisionId,
                    question: prompt.question,
                    context: prompt.summary,
                    options: prompt.options.map(opt => ({
                      id: opt.id,
                      label: opt.label,
                      summary: opt.description,
                    })),
                    recommendedOptionId: prompt.options.find(o => o.recommended)
                      ?.id,
                    status: prompt.status === 'resolved' ? 'decided' : 'open',
                    chosenOptionId: prompt.chosenOptionId,
                    chosenOptionLabel: prompt.chosenLabel,
                    rationale: prompt.rationale,
                    decidedBy: prompt.decidedBy,
                  }}
                  language={language}
                  busy={steering || busy}
                />
              )}
            />
            {threadBlocks.length === 0 && !isRunning ? (
              <div className="mp-subagent-stopped-note">
                {t(
                  language,
                  '暂无输出 — 任务已停止',
                  'No result — task stopped',
                )}
              </div>
            ) : null}
            <div ref={end} className="chat-end-sentinel" />
          </ConversationTranscript>
        </div>
        <ConversationTail
          viewport={viewport}
          end={end}
          streaming={isRunning}
          language={language}
          scope={th.threadId}
        />

        {steerError && (
          <TurnInlineNoticeRow
            notice={classifyTurnFailureText({
              rawText: steerError,
              isEn: language === 'en',
              modelLabel: th.modelLabel || undefined,
            })}
            language={language}
            canRetry={Boolean(onSteerLiveThread) && !isRunning}
            busy={steering || busy}
            activeModelLabel={th.modelLabel || undefined}
            onRetryTurn={
              onSteerLiveThread ? () => void sendSteer('retry') : undefined
            }
          />
        )}
        {th.terminalId && (
          <NativeClaudeTerminal
            key={th.terminalId}
            terminalId={th.terminalId}
            language={language}
          />
        )}
        {pendingNativePrompt && (
          <NativeProviderPromptCard
            key={pendingNativePrompt.id}
            prompt={pendingNativePrompt}
            language={language}
          />
        )}
        {onSteerLiveThread ? (
          <ThreadComposer
            key={th.threadId}
            theme={theme}
            connectors={gateway?.connectors}
            messageChars={focusedThreadEvents.reduce(
              (n, event) => n + event.summary.length,
              0,
            )}
            usage={focusedThreadEvents
              .map(event => contextUsage(event.data?.usage))
              .filter(Boolean)
              .at(-1)}
            value={text}
            setValue={setText}
            disabled={
              (steering && !th.terminalId && !pendingNativePrompt) || busy
            }
            language={language}
            modelLabel={
              th.modelLabel ||
              th.botName ||
              t(language, '默认模型', 'Default model')
            }
            models={models}
            run={run}
            update={updateRun}
            onChangePermissionMode={mode => {
              updateRun({permissionMode: mode});
              void v4Api.setThreadPermissionMode(th.threadId, mode);
            }}
            submit={() => void sendSteer('continue', text)}
            stop={
              isRunning && th.source === 'chief'
                ? () => void sendSteer('pause')
                : undefined
            }
          />
        ) : null}
      </div>
    );
  }

  /* ---- Background Tasks List View ---- */
  if (!rootPost) {
    const runningList = liveThreads.filter(th =>
      isRunningThreadStatus(th.status),
    );
    const finishedList = liveThreads.filter(
      th => !isRunningThreadStatus(th.status),
    );

    if (liveThreads.length === 0) {
      return (
        <div className="mp-bgtasks-empty" data-testid="v4-thread-tab">
          <CdsIcon name="AgentsSimple" size="large" />
          <p>
            {t(
              language,
              '后台运行的线程与子 Agent 任务会显示在这里。',
              'Background tasks appear here.',
            )}
          </p>
        </div>
      );
    }

    return (
      <div className="mp-bgtasks-scroll" data-testid="v4-thread-tab">
        {runningList.length > 0 ? (
          <section className="mp-bgtasks-section">
            <h4 className="mp-bgtasks-heading">
              <span>{t(language, '运行中', 'Running')}</span>
              <span className="mp-bgtasks-count">{runningList.length}</span>
            </h4>
            <div className="mp-bgtasks-list">
              {runningList.map(th => {
                const displayBot = th.botName
                  ? localizeAgentName(
                      {id: th.botId, displayName: th.botName},
                      language,
                    )
                  : undefined;
                const title = localizeThreadTitle(
                  th.title,
                  language,
                  displayBot,
                );
                const st = formatThreadRightStatus(th, language);
                return (
                  <button
                    key={th.threadId}
                    type="button"
                    className="mp-bgtask-row"
                    data-testid={`bgtask-row-${th.threadId}`}
                    onClick={() => onSelectLiveThread?.(th)}
                  >
                    <span className="mp-bgtask-title-wrap">
                      <span className="mp-bgtask-title">{title}</span>
                      <CdsIcon
                        name="CaretRight"
                        size="xs"
                        className="mp-bgtask-chev"
                      />
                    </span>
                    <span
                      className={`mp-bgtask-status ${st.isDanger ? 'is-danger' : ''}`}
                    >
                      {st.text}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {finishedList.length > 0 ? (
          <section className="mp-bgtasks-section">
            <button
              type="button"
              className="mp-bgtasks-heading is-collapsible"
              aria-expanded={finishedOpen}
              onClick={() => setFinishedOpen(v => !v)}
            >
              <span
                className={`mp-bgtasks-caret ${finishedOpen ? 'is-open' : ''}`}
                aria-hidden="true"
              >
                <CdsIcon name="CaretRight" size="xs" />
              </span>
              <span>{t(language, '已完成', 'Finished')}</span>
              <span className="mp-bgtasks-count">{finishedList.length}</span>
            </button>

            {finishedOpen ? (
              <div className="mp-bgtasks-list">
                {finishedList.map(th => {
                  const displayBot = th.botName
                    ? localizeAgentName(
                        {id: th.botId, displayName: th.botName},
                        language,
                      )
                    : undefined;
                  const title = localizeThreadTitle(
                    th.title,
                    language,
                    displayBot,
                  );
                  const st = formatThreadRightStatus(th, language);
                  return (
                    <button
                      key={th.threadId}
                      type="button"
                      className="mp-bgtask-row"
                      data-testid={`bgtask-row-${th.threadId}`}
                      onClick={() => onSelectLiveThread?.(th)}
                    >
                      <span className="mp-bgtask-title-wrap">
                        <span className="mp-bgtask-title">{title}</span>
                        <CdsIcon
                          name="CaretRight"
                          size="xs"
                          className="mp-bgtask-chev"
                        />
                      </span>
                      <span
                        className={`mp-bgtask-status ${st.isDanger ? 'is-danger' : ''}`}
                      >
                        {st.text}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    );
  }

  /* ---- Persisted Thread Fallback ---- */
  const swarmAtt = rootPost.attachments.find(a => a.kind === 'swarm_thread');

  const sendReply = (): void => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    void onReplyThread(rootPost.id, trimmed, nextRun).then(ok => {
      if (ok)
        draftBuffer.update(draft =>
          draft.text === text ? {...draft, text: ''} : draft,
        );
    });
  };

  const historyPosts = [rootPost, ...replies].filter(
    post => !post.hiddenInThread,
  );
  const activeIds = new Set(
    unreadQueue.filter(q => q.status !== 'done').map(q => q.postId),
  );
  const historyFiles = postTurnTails(
    historyPosts,
    postToolActivity,
    activeIds,
    true,
  );
  return (
    <div ref={pane} className="mp-subagent-pane" data-testid="v4-thread-tab">
      <div ref={viewport} className="mp-subagent-stream">
        <ConversationTranscript
          scope={rootPost.id}
          data-testid="v4-thread-replay-list"
        >
          {rootPost.authorKind === 'agent' &&
            swarmAtt?.swarmCandidateAvailable &&
            swarmAtt.swarmThreadId && (
              <BotCandidateReview
                key={swarmAtt.swarmThreadId}
                sessionId={rootPost.sessionId}
                threadId={swarmAtt.swarmThreadId}
                language={language}
              />
            )}

          {historyPosts.map(post => {
            const tail =
              [rootPost, ...replies]
                .filter(p => !p.hiddenInThread && p.content.trim())
                .at(-1)?.id ?? post.id;
            const {items: tools, activity, summary} = postToolActivity(post);
            if (
              !post.content.trim() &&
              !tools.length &&
              !activity?.length &&
              !summary &&
              !post.attachments.some(fileReceipt)
            ) {
              return null;
            }
            return renderMessage(
              post,
              tail,
              <>
                <TurnActivityBlocks
                  items={tools}
                  activity={activity}
                  summary={summary}
                  language={language}
                />
                {post.content && <MpMarkdown text={post.content} />}
              </>,
              undefined,
              historyFiles.get(post.id),
            );
          })}
          <div ref={end} className="chat-end-sentinel" />
        </ConversationTranscript>
      </div>
      <ConversationTail
        viewport={viewport}
        end={end}
        streaming={false}
        language={language}
        scope={rootPost.id}
      />

      <ThreadComposer
        theme={theme}
        connectors={gateway?.connectors}
        messageChars={historyPosts.reduce(
          (n, post) => n + post.content.length,
          0,
        )}
        value={text}
        setValue={setText}
        submit={sendReply}
        disabled={busy}
        language={language}
        modelLabel={
          rootPost.modelLabel || t(language, '默认模型', 'Default model')
        }
        models={models}
        run={run}
        update={updateRun}
        onChangePermissionMode={mode => {
          updateRun({permissionMode: mode});
          if (rootPost.id) {
            void v4Api.setThreadPermissionMode(rootPost.id, mode);
          }
        }}
        isReply
      />
    </div>
  );
}
