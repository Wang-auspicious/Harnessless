import {getBridgeConfig} from '../../api/v4-client.ts';
import {postToolActivity} from './post-tool-activity.ts';
import {useEffect} from 'react';
import {TranscriptViewMenu} from './TranscriptViewMenu.tsx';
import {readFileOutput} from '../../../../shared/conversation-files.ts';
import {
  ConversationFiles,
  ConversationFileReceipts,
  fileReceipt,
} from './ConversationFileReceipts.tsx';
import {
  appendToolFiles,
  artifactToolAttachment,
  editFromTool,
  postTurnTails,
  receiptForTool,
  toolBlocks,
  type TurnFiles,
} from './turn-file-activity.ts';
import type {PostAttachment} from '../../api/v4-types.ts';
import {buildComposerModels} from './composer-models.ts';
import {
  ConversationTurn,
  ConversationTail,
  ConversationTranscript,
} from './ConversationTurn.tsx';
import {MessageActions, type ActionMessage} from './MessageActions.tsx';
import {
  orderedThreadReplies,
  threadMessage,
} from '../../../../shared/thread-conversation.ts';
import {readWebFetchInput} from '../../../../shared/web-fetch-input.ts';
import {useRef} from 'react';
import {ThreadComposer} from './ThreadComposer.tsx';
import {NativeClaudeTerminal} from './NativeClaudeTerminal.tsx';
import {
  useComposerRun,
  hasCliEffort,
  contextUsage,
} from './ConversationComposer.tsx';
import type {
  ConversationRunOptions,
  TurnNoticeRecord,
} from '../../../../shared/v4-types.ts';
import {
  classifyTurnFailureText,
  isTruncatedOrProtocolFailureText,
  readStoredTurnNotice,
} from '../../../../shared/turn-notice-classifier.ts';
import type {DiscoveredLocalCli} from '../../../../main/providers/local-cli-discovery.ts';
import {readProviderPlan} from '../../../../main/orchestration/conversation-plan.ts';
import type {ConversationPlanItem} from '../../../../shared/v4-types.ts';
import {
  PlanStreamCard,
  planFromPost,
  chiefPlanPhase,
  threadPlanPhase,
  queuedPlanPhase,
  type PlanPhase,
} from './PlanStreamCard.tsx';
import type {UnreadQueueItem} from '../../api/v4-types.ts';
import type {ChatDrafts} from './chat-drafts.ts';
import {
  Fragment,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from 'react';
import type {
  AgentPersonaRecord,
  ChiefTurnLiveState,
  CollabPostRecord,
  UnifiedThreadEventItem,
  UnifiedThreadProjection,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import {BotCandidateReview} from './BotCandidateReview.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {
  ClaudeLiveTurnFooter,
  ClaudeThinkingCard,
  TurnActivityBlocks,
  TurnInlineNoticeRow,
  type StreamToolCallItem,
} from './ClaudeStreamCards.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {
  NativeProviderPromptCard,
  NativeProviderPromptReceipt,
} from './approval/NativeProviderPromptCard.tsx';
import type {NativeProviderPrompt} from '../../../../shared/native-provider-prompt.ts';
import {InteractiveBreadcrumbBar} from './InteractiveBreadcrumbBar.tsx';
import {
  localizeAgentName,
  localizeThreadTitle,
  t,
  type StudioLang,
} from './studioLocale.ts';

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
  readonly chiefLiveState?: ChiefTurnLiveState | null;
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
  readonly onReact: (postId: string, emoji: string) => Promise<void>;
  readonly onRecoverWorkspaceQuery?: (failedId: string) => Promise<void>;
  readonly onOpenTab: (
    tab: WorkspaceTabId,
    extra?: {readonly blockId?: string; readonly threadId?: string},
  ) => void;
  readonly breadcrumbContext?: {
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

function parseThreadDecisionCard(
  data: Record<string, unknown>,
): ThreadDecisionCardData | null {
  const decisionId =
    typeof data.decisionId === 'string' && data.decisionId.trim()
      ? data.decisionId.trim()
      : '';
  const question =
    typeof data.question === 'string' && data.question.trim()
      ? data.question.trim()
      : '';
  if (!decisionId || !question) return null;
  const rawOptions = Array.isArray(data.options) ? data.options : [];
  const options: ThreadDecisionOption[] = [];
  for (const item of rawOptions) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim()
        : `opt-${options.length + 1}`;
    const label =
      typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : '';
    if (!label) continue;
    options.push({
      id,
      label,
      summary:
        typeof rec.summary === 'string' && rec.summary.trim()
          ? rec.summary.trim()
          : undefined,
    });
  }
  if (options.length === 0) return null;
  return {
    decisionId,
    question,
    context:
      typeof data.context === 'string' && data.context.trim()
        ? data.context.trim()
        : undefined,
    options,
    recommendedOptionId:
      typeof data.recommendedOptionId === 'string'
        ? data.recommendedOptionId
        : undefined,
    status: data.status === 'decided' ? 'decided' : 'open',
    chosenOptionId:
      typeof data.chosenOptionId === 'string' ? data.chosenOptionId : undefined,
    chosenOptionLabel:
      typeof data.chosenOptionLabel === 'string'
        ? data.chosenOptionLabel
        : undefined,
    rationale:
      typeof data.rationale === 'string' && data.rationale.trim()
        ? data.rationale.trim()
        : undefined,
    decidedBy:
      typeof data.decidedBy === 'string' && data.decidedBy.trim()
        ? data.decidedBy.trim()
        : undefined,
    senderKind:
      data.senderKind === 'bot' || data.senderKind === 'human'
        ? data.senderKind
        : undefined,
    senderName:
      typeof data.senderName === 'string' && data.senderName.trim()
        ? data.senderName.trim()
        : undefined,
  };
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

function isThinkingEvent(ev: UnifiedThreadEventItem): boolean {
  const kind = (ev.kind || '').toLowerCase();
  return (
    kind === 'thinking' ||
    kind === 'thought' ||
    kind === 'reasoning' ||
    kind === 'assistant-thinking'
  );
}

function isGenuineToolEvent(ev: UnifiedThreadEventItem): boolean {
  const kind = (ev.kind || '').toLowerCase();
  const summary = (ev.summary || '').trim().toLowerCase();
  if (
    ev.data.tool === 'model_invoke' ||
    ev.data.toolName === 'model_invoke' ||
    kind === 'checkpoint' ||
    kind === 'topology' ||
    kind === 'workers-admitted' ||
    kind === 'instruction' ||
    kind === 'worker-start' ||
    kind === 'started' ||
    kind === 'queued' ||
    kind === 'heartbeat' ||
    kind === 'status' ||
    kind === 'mode' ||
    summary === 'persistent-worker' ||
    summary.startsWith('启动执行:') ||
    summary.startsWith('启动执行：') ||
    summary.startsWith('在你的工作树中执行:') ||
    summary.startsWith('在你的工作树中执行：')
  ) {
    return false;
  }
  return (
    kind === 'tool' ||
    kind === 'tool-call' ||
    kind === 'tool_call' ||
    kind === 'tool-start' ||
    kind === 'tool_start' ||
    kind === 'tool-end' ||
    kind === 'tool_end' ||
    kind === 'tool-result' ||
    kind === 'tool_result' ||
    kind === 'command' ||
    kind === 'bash' ||
    kind === 'read' ||
    kind === 'edit' ||
    kind === 'write' ||
    kind === 'search' ||
    kind === 'gate' ||
    kind === 'verify' ||
    kind === 'failed' ||
    kind === 'stalled' ||
    typeof ev.data?.['command'] === 'string' ||
    typeof ev.data?.['toolName'] === 'string' ||
    typeof ev.data?.['tool'] === 'string'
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
  chiefLiveState,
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
  const replyTurn =
    chiefLiveState &&
    rootPost?.sessionId === chiefLiveState.sessionId &&
    (rootPost.id === chiefLiveState.postId ||
      replies.some(reply => reply.id === chiefLiveState.postId))
      ? chiefLiveState
      : null;

  if (focusedLiveThread) {
    const th = focusedLiveThread;
    const isRunning =
      th.status === 'running' ||
      th.status === 'starting' ||
      th.status === 'monitoring';

    const threadEvents = orderedThreadReplies(
      focusedThreadEvents.filter(event => event.threadId === th.threadId),
    );
    const instructionEv = threadEvents.find(
      ev => threadMessage(ev)?.authorKind === 'human',
    );
    const messagesById = new Map<string, ActionMessage>();
    let lastHuman: ActionMessage | null = null;
    for (const event of threadEvents) {
      const message = threadMessage(event);
      if (message) {
        const saved = replies.find(post => post.id === message.id);
        const item = {
          ...message,
          sessionId: th.sessionId,
          readBy: saved?.readBy,
        };
        messagesById.set(message.id, item);
        if (message.authorKind === 'human') lastHuman = item;
      }
      if (
        lastHuman &&
        (event.kind === 'worker-start' || message?.authorKind === 'agent')
      ) {
        messagesById.set(lastHuman.id, {
          ...lastHuman,
          readBy: lastHuman.readBy?.length
            ? lastHuman.readBy
            : [String(event.data.botName || th.botName)],
        });
        lastHuman = null;
      }
    }
    const initialPost = instructionEv
      ? messagesById.get(String(instructionEv.id))
      : undefined;
    const promptInstruction = initialPost?.content ?? '';
    const tailId = Array.from(messagesById.keys()).at(-1) ?? '';
    const seenTools = new Map<
      string,
      {run: StreamToolCallItem[]; index: number}
    >();
    type StreamEntry =
      | {id: string; kind: 'native-image'; url: string; alt?: string}
      | {id: string; kind: 'native-prompt'; prompt: NativeProviderPrompt}
      | {id: string; kind: 'decision-card'; card: ThreadDecisionCardData}
      | {id: string; kind: 'notice'; notice: TurnNoticeRecord}
      | {id: string; kind: 'summary'; text: string}
      | {
          id: string;
          kind: 'user' | 'assistant';
          text: string;
          senderKind?: 'human' | 'bot';
          senderName?: string;
        }
      | {id: string; kind: 'files'; attachments: PostAttachment[]}
      | {id: string; kind: 'tools'; tools: StreamToolCallItem[]}
      | {
          id: string;
          kind: 'plan';
          items: readonly ConversationPlanItem[];
          turnKey: string;
          owner: string;
        };
    const conversationMessages: StreamEntry[] = [];
    const decisionCardIndex = new Map<string, number>();
    let pendingNativePrompt: NativeProviderPrompt | undefined;
    const planPositions = new Map<string, number>();
    const finished = new Set<string>();
    const addTool = (item: StreamToolCallItem) => {
      const key = turnKey + ':' + (item.callId || item.id);
      const seen = seenTools.get(key);
      if (seen) {
        const prior = seen.run[seen.index]!;
        if (prior.state !== 'done' || item.state === 'done')
          seen.run[seen.index] = {...prior, ...item};
        return;
      }
      const last = conversationMessages.at(-1);
      const run = last?.kind === 'tools' ? last.tools : [];
      if (!run.length)
        conversationMessages.push({
          id: 'tools-' + item.id,
          kind: 'tools',
          tools: run,
        });
      seenTools.set(key, {run, index: run.length});
      run.push(item);
    };
    let turnKey = th.threadId;
    const currentPlans = new Map<string, string>();
    const workerEnds = new Map<string, PlanPhase>();
    const upsertPlan = (
      key: string,
      items: readonly ConversationPlanItem[],
      owner = 'thread',
      ownerTurn = turnKey,
    ) => {
      const index = planPositions.get(key) ?? conversationMessages.length;
      const prior = conversationMessages[index];
      const sourceTurn = prior?.kind === 'plan' ? prior.turnKey : ownerTurn;
      const scopedOwner = sourceTurn + ':' + owner;
      currentPlans.set(scopedOwner, 'plan-' + key);
      planPositions.set(key, index);
      conversationMessages[index] = {
        id: 'plan-' + key,
        kind: 'plan',
        items,
        turnKey: sourceTurn,
        owner: scopedOwner,
      };
    };
    const seenNoticeKeys = new Set<string>();
    const pushNotice = (id: string, notice: TurnNoticeRecord): void => {
      const key = `${turnKey}:${notice.kind}:${notice.label}:${notice.details ?? ''}`;
      if (seenNoticeKeys.has(key)) return;
      seenNoticeKeys.add(key);
      conversationMessages.push({id, kind: 'notice', notice});
    };
    const seenMessageKeys = new Set<string>();

    const pushUniqueMessage = (
      id: string,
      kind: 'user' | 'assistant',
      rawText: string,
      meta?: {
        readonly senderKind?: 'human' | 'bot';
        readonly senderName?: string;
      },
    ): void => {
      let cleaned = rawText.trim();
      const thinkMatch = cleaned.match(/<think>([\s\S]*?)<\/think>/i);
      if (thinkMatch?.[1]?.trim()) {
        conversationMessages.push({
          id: 'summary-' + id,
          kind: 'summary',
          text: thinkMatch[1].trim(),
        });
        cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
      }
      if (!cleaned) return;
      // Never re-render synthetic dispatch chatter as an assistant reply
      if (
        kind === 'assistant' &&
        (cleaned.startsWith('已派发只读分析「') ||
          cleaned.startsWith('已派发线程「') ||
          cleaned === '已发起实时模型调用。' ||
          cleaned === 'Requested a live model response.' ||
          cleaned === promptInstruction)
      ) {
        return;
      }
      const normKey = id;
      if (seenMessageKeys.has(normKey)) return;
      const lastEntry = conversationMessages.at(-1);
      if (
        lastEntry &&
        lastEntry.kind === kind &&
        lastEntry.text.trim() === cleaned
      ) {
        return;
      }
      seenMessageKeys.add(normKey);
      conversationMessages.push({
        id,
        kind,
        text: cleaned,
        ...(meta?.senderKind ? {senderKind: meta.senderKind} : {}),
        ...(meta?.senderName ? {senderName: meta.senderName} : {}),
      });
      if (kind === 'user') turnKey = id;
    };

    for (const ev of threadEvents) {
      if (ev === instructionEv) continue;
      const owner =
        typeof ev.data.workerId === 'string' ? ev.data.workerId : 'thread';
      const scopedOwner = turnKey + ':' + owner;
      if (ev.kind === 'worker-start') {
        finished.delete(turnKey);
        workerEnds.delete(scopedOwner);
        currentPlans.delete(scopedOwner);
      }
      if (ev.kind === 'worker-end' || ev.kind === 'completed')
        workerEnds.set(scopedOwner, 'settled');
      if (
        ev.kind === 'worker-end' ||
        ev.kind === 'completed' ||
        ((ev.kind === 'assistant-message' || ev.kind === 'bot_reply') &&
          ev.data.partial !== true &&
          ev.data.phase !== 'commentary')
      )
        finished.add(turnKey);
      if (ev.kind === 'worker-failed' || ev.kind === 'interrupted')
        workerEnds.set(scopedOwner, 'interrupted');
      if (
        ev.kind === 'turn-notice' ||
        ev.kind === 'worker-failed' ||
        ev.kind === 'interrupted' ||
        ev.kind === 'stalled'
      ) {
        const storedNotice = readStoredTurnNotice(ev.data.notice);
        const rawErr =
          typeof ev.data.error === 'string' && ev.data.error.trim()
            ? ev.data.error.trim()
            : typeof ev.data.message === 'string' && ev.data.message.trim()
              ? ev.data.message.trim()
              : ev.summary || ev.kind;
        const notice: TurnNoticeRecord =
          storedNotice ??
          classifyTurnFailureText({
            rawText:
              ev.kind === 'interrupted' && rawErr === 'interrupted'
                ? language === 'en'
                  ? 'Session was interrupted'
                  : '会话已中断'
                : rawErr,
            isEn: language === 'en',
            modelLabel: th.modelLabel || undefined,
            settled: ev.kind !== 'worker-failed' && !isRunning,
          });
        pushNotice('notice-' + String(ev.id), notice);
        continue;
      }
      if (ev.kind === 'instruction' && threadMessage(ev)) {
        pushUniqueMessage(String(ev.id), 'user', threadMessage(ev)!.content, {
          senderKind:
            ev.data.senderKind === 'bot' || ev.data.senderKind === 'human'
              ? ev.data.senderKind
              : undefined,
          senderName:
            typeof ev.data.senderName === 'string'
              ? ev.data.senderName
              : undefined,
        });
        continue;
      }
      if (ev.kind === 'plan-updated') {
        const items = readProviderPlan(ev.data.items);
        if (items)
          upsertPlan(
            String(ev.data.postId ?? turnKey + ':' + (ev.data.workerId ?? '')),
            items,
            owner,
          );
        continue;
      }
      if (ev.kind === 'native-prompt') {
        const prompt = ev.data.prompt as NativeProviderPrompt | undefined;
        if (prompt?.id) {
          if (prompt.status === 'pending') pendingNativePrompt ??= prompt;
          else
            conversationMessages.push({
              id: String(ev.id),
              kind: 'native-prompt',
              prompt,
            });
        }
        continue;
      }
      if (ev.kind === 'decision-card') {
        const card = parseThreadDecisionCard(ev.data);
        if (card) {
          const existingIdx = decisionCardIndex.get(card.decisionId);
          const entry: StreamEntry = {
            id: 'decision-' + card.decisionId,
            kind: 'decision-card',
            card,
          };
          if (existingIdx !== undefined) {
            conversationMessages[existingIdx] = entry;
          } else {
            decisionCardIndex.set(card.decisionId, conversationMessages.length);
            conversationMessages.push(entry);
          }
        }
        continue;
      }
      if (ev.kind === 'native-image') {
        const image = ev.data.image as
          {url?: unknown; alt?: unknown} | undefined;
        if (
          typeof image?.url === 'string' &&
          /^data:image\/(?:png|jpeg|gif|webp);base64,/.test(image.url)
        ) {
          conversationMessages.push({
            id: String(ev.id),
            kind: 'native-image',
            url: image.url,
            alt: typeof image.alt === 'string' ? image.alt : undefined,
          });
        }
        continue;
      }
      const richText =
        typeof ev.data?.['text'] === 'string'
          ? String(ev.data['text']).trim()
          : typeof ev.data?.['reply'] === 'string'
            ? String(ev.data['reply']).trim()
            : '';

      if (isThinkingEvent(ev)) {
        const thought = richText || ev.summary;
        if (thought.trim())
          conversationMessages.push({
            id: 'summary-' + ev.id,
            kind: 'summary',
            text: thought.trim(),
          });
      } else if (
        ev.kind === 'worker-end' ||
        ev.kind === 'assistant-message' ||
        ev.kind === 'bot_reply' ||
        ev.kind === 'completed'
      ) {
        const storedNotice = readStoredTurnNotice(ev.data.notice);
        const body = threadMessage(ev)?.content ?? '';
        if (storedNotice) {
          pushNotice('notice-' + String(ev.id), storedNotice);
        } else if (
          body &&
          (ev.data.isError === true || isTruncatedOrProtocolFailureText(body))
        ) {
          pushNotice(
            'notice-' + String(ev.id),
            classifyTurnFailureText({
              rawText: body,
              isEn: language === 'en',
              modelLabel: th.modelLabel || undefined,
            }),
          );
        } else if (body) pushUniqueMessage(String(ev.id), 'assistant', body);
        else if (eventFiles(ev).length)
          conversationMessages.push({
            id: String(ev.id),
            kind: 'files',
            attachments: eventFiles(ev),
          });
      } else if (ev.kind === 'steer' || ev.kind === 'user_message') {
        const body = threadMessage(ev)?.content ?? '';
        if (body)
          pushUniqueMessage(String(ev.id), 'user', body, {
            senderKind:
              ev.data.senderKind === 'bot' || ev.data.senderKind === 'human'
                ? ev.data.senderKind
                : undefined,
            senderName:
              typeof ev.data.senderName === 'string'
                ? ev.data.senderName
                : undefined,
          });
      } else if (isGenuineToolEvent(ev)) {
        finished.delete(turnKey);
        const cmd =
          typeof ev.data?.['command'] === 'string'
            ? String(ev.data['command'])
            : undefined;
        const target =
          typeof ev.data?.['path'] === 'string'
            ? String(ev.data['path'])
            : undefined;
        const toolName =
          typeof ev.data?.['toolName'] === 'string'
            ? String(ev.data['toolName'])
            : typeof ev.data?.['tool'] === 'string'
              ? String(ev.data['tool'])
              : ev.summary || ev.kind;
        const rawOutput =
          typeof ev.data?.['output'] === 'string'
            ? String(ev.data['output'])
            : typeof ev.data?.['detail'] === 'string'
              ? String(ev.data['detail'])
              : typeof ev.data?.['summary'] === 'string' &&
                  ev.data['summary'].trim()
                ? String(ev.data['summary'])
                : richText || undefined;
        const diffAdd =
          typeof ev.data?.['diffAdd'] === 'number'
            ? Number(ev.data['diffAdd'])
            : undefined;
        const diffDel =
          typeof ev.data?.['diffDel'] === 'number'
            ? Number(ev.data['diffDel'])
            : undefined;
        const itemId = String(ev.id);
        {
          const callId =
            typeof ev.data.callId === 'string'
              ? ev.data.callId
              : typeof ev.data.toolCallId === 'string'
                ? ev.data.toolCallId
                : itemId;
          const published = artifactToolAttachment(ev.data.publication, callId);
          const opened = artifactToolAttachment(ev.data.artifactOpen, callId);
          const failed =
            ev.kind === 'failed' ||
            ev.kind === 'stalled' ||
            ev.data.status === 'failed' ||
            ev.data.passed === false ||
            ev.data.ok === false ||
            ev.data.isError === true;
          const running =
            ev.data.status === 'started' ||
            ev.data.status === 'running' ||
            ev.kind === 'tool-start' ||
            ev.kind === 'tool_start';
          const fileChange =
            failed || running ? undefined : editFromTool(toolName, ev.data);
          addTool({
            id: itemId,
            callId,
            name: toolName,
            fileChange,
            artifact:
              failed || running ? undefined : receiptForTool(published, opened),
            publication: failed || running ? undefined : published,
            fileEvidence:
              ev.data.fileEvidence === 'archived-base' ||
              ev.data.fileEvidence === 'archived-diff'
                ? ev.data.fileEvidence
                : undefined,
            fileRead: readFileOutput(ev.data.fileRead),
            precedingThinking: Array.isArray(ev.data.precedingThinking)
              ? ev.data.precedingThinking.filter(
                  (line): line is string =>
                    typeof line === 'string' && line.trim().length > 0,
                )
              : undefined,
            batchLabel:
              typeof ev.data.batchLabel === 'string' &&
              ev.data.batchLabel.trim()
                ? ev.data.batchLabel.trim()
                : undefined,
            input:
              readWebFetchInput(toolName, ev.data.webFetch ?? ev.data.input) ??
              ((ev.data.toolInput ?? ev.data.input) &&
              typeof (ev.data.toolInput ?? ev.data.input) === 'object'
                ? ((ev.data.toolInput ?? ev.data.input) as Record<
                    string,
                    unknown
                  >)
                : undefined),
            target:
              fileChange?.path ||
              target ||
              (ev.summary && ev.summary !== toolName && ev.summary !== ev.kind
                ? ev.summary
                : undefined),
            output: fileChange?.patch ?? rawOutput,
            ...(ev.data.shell &&
            typeof ev.data.shell === 'object' &&
            'command' in ev.data.shell &&
            typeof ev.data.shell.command === 'string'
              ? (ev.data
                  .shell as import('../../../../shared/v4-types.ts').ShellToolTrace)
              : {
                  command: cmd,
                  description:
                    typeof ev.data.description === 'string'
                      ? ev.data.description
                      : undefined,
                }),
            addedLines: fileChange?.added ?? diffAdd,
            removedLines: fileChange?.removed ?? diffDel,
            state: failed ? 'failed' : running ? 'busy' : 'done',
          });
        }
      }
    }

    // Merge persisted reply tool traces & any reply messages not already in focusedThreadEvents (deduplicated!)
    if (rootPost && replies.length > 0) {
      for (const r of replies) {
        if (r.hiddenInThread) continue;
        if (!messagesById.has(r.id)) messagesById.set(r.id, r);
        const plan = planFromPost(r);
        if (plan && !planPositions.has(r.id)) {
          const owner = threadEvents
            .filter(
              ev =>
                ev !== instructionEv &&
                ev.createdAt <= r.createdAt &&
                threadMessage(ev)?.authorKind === 'human',
            )
            .at(-1);
          upsertPlan(
            r.id,
            plan,
            'thread',
            owner ? String(owner.id) : th.threadId,
          );
        }
        // The event projection already contains every tool in a projected post.
        if (!threadEvents.some(e => String(e.id) === r.id))
          for (const step of postToolActivity(r).items) addTool(step);
        if (r.content) {
          pushUniqueMessage(
            r.id,
            r.authorKind === 'human' ? 'user' : 'assistant',
            r.content,
          );
        }
      }
    }

    const visibleEntries = conversationMessages;
    const tails = new Map<string, TurnFiles>();
    let fileTurn = th.threadId;
    let fileTail = '';
    let turnFiles: TurnFiles = {edits: [], publications: []};
    const finishFiles = () => {
      if (
        fileTail &&
        turnFiles.edits.length &&
        finished.has(fileTurn) &&
        (fileTurn !== turnKey || !isRunning)
      )
        tails.set(fileTail, turnFiles);
    };
    for (const entry of visibleEntries) {
      if (entry.kind === 'user') {
        finishFiles();
        fileTurn = entry.id;
        fileTail = '';
        turnFiles = {edits: [], publications: []};
      } else {
        fileTail = entry.id;
        if (entry.kind === 'tools') {
          for (const block of toolBlocks(entry.tools)) {
            if (block.kind === 'tools') appendToolFiles(turnFiles, block.items);
            else if (block.kind === 'artifact')
              appendToolFiles(turnFiles, [block.item]);
          }
        }
      }
    }
    finishFiles();
    const startEvent = [...threadEvents]
      .reverse()
      .find(
        event => event.kind === 'instruction' || event.kind === 'user_message',
      );
    const elapsedSec = Math.max(
      0,
      Math.floor(
        (Date.now() - Date.parse(startEvent?.createdAt ?? th.createdAt)) / 1000,
      ),
    );
    const busyStep = [...visibleEntries]
      .reverse()
      .flatMap(entry => (entry.kind === 'tools' ? entry.tools : []))
      .find(item => item.state === 'busy');
    const thinking =
      th.activeTool === 'model_invoke' || th.activeOperation === 'bot-turn';
    const activityLabel =
      busyStep?.description ||
      (thinking
        ? t(language, '正在思考…', 'Thinking…')
        : t(language, '正在执行…', 'Working…'));

    const previousPlan = conversationMessages
      .filter(entry => entry.kind === 'plan')
      .at(-1);
    const stalePlan =
      isRunning &&
      !th.error &&
      previousPlan?.kind === 'plan' &&
      previousPlan.turnKey !== turnKey
        ? previousPlan.items
        : undefined;
    return (
      <div ref={pane} className="mp-subagent-pane" data-testid="v4-thread-tab">
        {breadcrumbContext ? (
          <header ref={menuHeader} className="mpw-header code-thread-header">
            <InteractiveBreadcrumbBar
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
            {initialPost &&
              renderMessage(
                initialPost,
                tailId,
                <MpMarkdown text={promptInstruction} />,
                'live-thread-instruction',
              )}

            {visibleEntries.length > 0 ? (
              <div
                className="chat-transcript-entries"
                data-testid="v4-thread-replay-list"
              >
                {visibleEntries.map((msg, entryIdx) => {
                  const nextEntry = visibleEntries[entryIdx + 1];
                  const isIntermediateAssistant =
                    msg.kind === 'assistant' &&
                    nextEntry !== undefined &&
                    nextEntry.kind !== 'user';
                  return (
                    <Fragment key={msg.id}>
                      {msg.kind === 'native-image' ? (
                        <img
                          className="mp-chat-image native-provider-image"
                          src={msg.url}
                          alt={
                            msg.alt ??
                            t(language, '原生输出图片', 'Native output image')
                          }
                        />
                      ) : msg.kind === 'native-prompt' ? (
                        <NativeProviderPromptReceipt
                          prompt={msg.prompt}
                          language={language}
                        />
                      ) : msg.kind === 'decision-card' ? (
                        <ThreadDecisionCard
                          threadId={th.threadId}
                          card={msg.card}
                          language={language}
                          busy={steering || busy || isRunning}
                        />
                      ) : msg.kind === 'notice' ? (
                        <TurnInlineNoticeRow
                          notice={msg.notice}
                          language={language}
                          canRetry={Boolean(onSteerLiveThread) && !isRunning}
                          busy={steering || busy}
                          activeModelLabel={th.modelLabel || undefined}
                          onRetryTurn={
                            onSteerLiveThread
                              ? () => void sendSteer('retry')
                              : undefined
                          }
                        />
                      ) : msg.kind === 'files' ? (
                        <ConversationFileReceipts
                          attachments={msg.attachments}
                          {...tails.get(msg.id)}
                          settled={tails.has(msg.id)}
                        />
                      ) : msg.kind === 'summary' ? (
                        <ClaudeThinkingCard
                          key={msg.id}
                          thinkingText={msg.text}
                          isStreaming={
                            isRunning && msg === visibleEntries.at(-1)
                          }
                          language={language}
                        />
                      ) : msg.kind === 'tools' ? (
                        <TurnActivityBlocks
                          key={msg.id}
                          items={msg.tools}
                          language={language}
                        />
                      ) : msg.kind === 'plan' ? (
                        <PlanStreamCard
                          key={msg.id}
                          planId={msg.id}
                          items={msg.items}
                          language={language}
                          phase={
                            msg.turnKey !== turnKey ||
                            currentPlans.get(msg.owner) !== msg.id
                              ? 'settled'
                              : (workerEnds.get(msg.owner) ??
                                threadPlanPhase(th))
                          }
                        />
                      ) : isIntermediateAssistant ? (
                        <div
                          key={msg.id}
                          className="mp-chat-assistant-body mp-chat-commentary"
                        >
                          <MpMarkdown text={msg.text} />
                        </div>
                      ) : messagesById.has(msg.id) ? (
                        renderMessage(
                          messagesById.get(msg.id)!,
                          tailId,
                          <>
                            {msg.kind === 'user' && msg.senderKind === 'bot' ? (
                              <div
                                className="mp-thread-bot-steer-badge"
                                data-testid="thread-bot-decision-badge"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  marginBottom: 6,
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  fontSize: 11,
                                  fontWeight: 600,
                                  background: 'var(--ws-surface-active)',
                                  color: 'var(--ws-ink-secondary)',
                                }}
                              >
                                {t(
                                  language,
                                  `来自 ${msg.senderName || 'Harnessless Bot'}`,
                                  `From ${msg.senderName || 'Harnessless Bot'}`,
                                )}
                              </div>
                            ) : null}
                            <MpMarkdown text={msg.text} />
                          </>,
                          msg.kind === 'user'
                            ? 'live-thread-event-steer'
                            : 'live-thread-event-worker-end',
                          tails.get(msg.id),
                        )
                      ) : (
                        <div key={msg.id} className="mp-chat-assistant-body">
                          <MpMarkdown text={msg.text} />
                        </div>
                      )}
                      {tails.has(msg.id) &&
                        msg.kind !== 'files' &&
                        !messagesById.has(msg.id) && (
                          <ConversationFileReceipts
                            attachments={[]}
                            {...tails.get(msg.id)}
                            settled
                          />
                        )}
                    </Fragment>
                  );
                })}
              </div>
            ) : null}

            {stalePlan && (
              <PlanStreamCard
                planId={'stale-' + turnKey}
                items={stalePlan}
                language={language}
                phase="stale"
              />
            )}
            {isRunning && !th.error ? (
              <ClaudeLiveTurnFooter
                label={activityLabel}
                activity={thinking ? 'think' : 'default'}
                elapsedSec={elapsedSec}
                language={language}
              />
            ) : null}

            {th.error &&
            !visibleEntries.some(
              entry =>
                entry.kind === 'notice' &&
                (entry.notice.details === th.error ||
                  entry.notice.label === th.error),
            ) ? (
              <TurnInlineNoticeRow
                notice={classifyTurnFailureText({
                  rawText: th.error,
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
            ) : visibleEntries.length === 0 && !isRunning ? (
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

        {/* Unified Bottom Composer (1:1 identical to Main Chat Composer) */}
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

  /* ---- Persisted Thread Fallback (Unified 1:1 Conversation Style — ZERO legacy Slack chrome) ---- */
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
  if (replyTurn && replyTurn.phase !== 'done' && replyTurn.phase !== 'failed')
    activeIds.add(replyTurn.postId);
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
            const plan = planFromPost(post);
            if (
              !post.content.trim() &&
              !tools.length &&
              !activity?.length &&
              !summary &&
              !post.attachments.some(fileReceipt)
            ) {
              return plan ? (
                <PlanStreamCard
                  key={post.id}
                  planId={post.id}
                  items={plan}
                  language={language}
                  phase={queuedPlanPhase(post, unreadQueue)}
                />
              ) : null;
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
                {plan && (
                  <PlanStreamCard
                    planId={post.id}
                    items={plan}
                    language={language}
                    phase={queuedPlanPhase(post, unreadQueue)}
                  />
                )}
                {post.content && <MpMarkdown text={post.content} />}
              </>,
              undefined,
              historyFiles.get(post.id),
            );
          })}
          <PlanStreamCard
            planId={
              'chief-reply-' +
              (replyTurn?.postId ??
                replies.filter(reply => reply.authorKind === 'human').at(-1)
                  ?.id ??
                rootPost.id)
            }
            items={replyTurn?.planItems}
            language={language}
            phase={chiefPlanPhase(replyTurn)}
          />
          <div ref={end} className="chat-end-sentinel" />
        </ConversationTranscript>
      </div>
      <ConversationTail
        viewport={viewport}
        end={end}
        streaming={chiefPlanPhase(replyTurn) === 'working'}
        language={language}
        scope={rootPost.id}
      />

      {/* Unified Bottom Composer (1:1 identical to Main Chat Composer) */}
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
        modelLabel={t(language, '默认模型', 'Default model')}
        models={models}
        run={run}
        update={updateRun}
        isReply
      />
    </div>
  );
}
