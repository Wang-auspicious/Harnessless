import {needsSignatureSupplement} from './session-timeline-projection.ts';
import {useState, type ReactElement, type ReactNode} from 'react';
import type {
  CollabPostRecord,
  UnifiedThreadProjection,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import {
  ClaudeSessionLaunchCard,
  type SessionCardState,
} from '../v4/ClaudeSessionLaunchCard.tsx';
import {
  ClaudeThinkingCard,
  ClaudeToolActivityStack,
  IncomingMailReceiptCard,
  TurnInlineNoticeRow,
  type MailTraceTarget,
  type StreamToolCallItem,
} from '../v4/ClaudeStreamCards.tsx';
import {ConversationTurn} from '../v4/ConversationTurn.tsx';
import {ConversationFileReceipts} from '../v4/ConversationFileReceipts.tsx';
import {MpMarkdown} from '../v4/MpMarkdown.tsx';
import {
  NativeProviderPromptCard,
  NativeProviderPromptReceipt,
} from '../v4/approval/NativeProviderPromptCard.tsx';
import {BotAvatar} from '../v4/bots/BotAvatar.tsx';
import {resolveBotVisual} from '../v4/bots/resolveBotIdentity.ts';
import {normalizeChiefDisplayName} from '../v4/ConversationDotMinimap.tsx';
import {CdsIcon} from '../v4/CdsIcon.tsx';
import type {LightboxImageItem} from '../v4/ImageCarouselLightbox.tsx';
import {t, type StudioLang} from '../v4/studioLocale.ts';
import type {
  SessionTimelineBlock,
  TimelineDecisionPrompt,
} from './session-timeline-projection.ts';

export interface SessionTurnViewProps {
  readonly block: SessionTimelineBlock;
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly activeModelLabel?: string;
  readonly modelRecovery?: {
    readonly turnId: string;
    readonly attemptId: number;
    readonly changed: boolean;
    readonly chooseModel: () => void;
  };
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly renderUserPost?: (
    post: CollabPostRecord,
    block: Extract<SessionTimelineBlock, {kind: 'user_message'}>,
  ) => ReactElement;
  readonly renderLegacyPost?: (post: CollabPostRecord) => ReactElement | null;
  readonly renderDecisionPrompt?: (
    prompt: TimelineDecisionPrompt,
  ) => ReactElement | null;
  readonly renderAssistantExtras?: (post: CollabPostRecord) => ReactNode;
  readonly renderMessageActions?: (post: CollabPostRecord) => ReactNode;
  readonly onRetryTurn?: (input: {
    readonly turnId: string;
    readonly attemptId: number;
    readonly noticePostId: string;
    readonly sourcePostId?: string;
  }) => Promise<boolean> | boolean | void;
  readonly onResolveDecision?: (input: {
    readonly rationale?: string;
    readonly entryId: string;
    readonly optionId?: string;
    readonly label: string;
  }) => Promise<void> | void;
  readonly onOpenLiveThread?: (thread: UnifiedThreadProjection) => void;
  readonly onOpenTab?: (
    tab: WorkspaceTabId,
    opts?: {readonly threadId?: string; readonly memberId?: string},
  ) => void;
  readonly onOpenPlanDrawer?: () => void;
  readonly onMentionClick?: (handle: string) => void;
  readonly onImageClick?: (src: string, alt: string) => void;
  readonly onOpenLightbox?: (
    images: readonly LightboxImageItem[],
    index: number,
  ) => void;
  readonly onOpenMailTarget?: (target: MailTraceTarget) => void;
  readonly groupNameLookup?: Readonly<Record<string, string>>;
  readonly groupRoomMode?: boolean;
}

function formatClock(iso: string, language: StudioLang): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  return new Date(ts).toLocaleTimeString(
    language === 'en' ? 'en-US' : 'zh-CN',
    {
      hour: '2-digit',
      minute: '2-digit',
      hour12: language === 'en',
    },
  );
}

function buildActionPostForBlock(
  block: Extract<
    SessionTimelineBlock,
    {kind: 'user_message' | 'assistant_text'}
  >,
): CollabPostRecord {
  if (block.post) return block.post;
  const isHuman = block.kind === 'user_message' && block.senderKind !== 'bot';
  return {
    id: block.postId || block.key,
    sessionId: '',
    channelId: '',
    parentPostId: null,
    authorId: isHuman ? 'user' : 'assistant',
    authorName:
      block.kind === 'user_message'
        ? block.senderName || 'You'
        : block.authorName || 'Assistant',
    authorKind: isHuman ? 'human' : 'agent',
    authorAvatar: '',
    authorColor: '',
    modelLabel: block.kind === 'assistant_text' ? (block.modelLabel ?? '') : '',
    content: block.kind === 'user_message' ? block.content : block.text,
    attachments: [],
    mentions: [],
    reactions: [],
    threadStatus: 'open',
    resolvedBy: null,
    createdAt: block.createdAt,
    updatedAt: block.createdAt,
  };
}

function decisionText(text: string, language: StudioLang) {
  return text
    .replace(/\[VETO\]|\bVETO\b/g, t(language, '否决意见', 'Objection'))
    .replace(/\[BLOCKING\]/g, t(language, '需要修正', 'Needs revision'))
    .replace(/\[ADVISORY\]/g, t(language, '建议', 'Suggestion'));
}

export function PendingDecisions({
  blocks,
  language,
  busy,
  onResolveDecision,
}: Pick<SessionTurnViewProps, 'language' | 'busy' | 'onResolveDecision'> & {
  readonly blocks: readonly Extract<
    SessionTimelineBlock,
    {kind: 'decision_prompt'}
  >[];
}) {
  const first = blocks[0];
  if (!first) return null;
  return (
    <details
      className="session-review-queue"
      data-testid="chat-review-queue"
      onKeyDown={event => {
        const queue = event.currentTarget;
        if (
          event.key !== 'Escape' ||
          !queue.open ||
          event.nativeEvent.isComposing
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        queue.open = false;
        queue.querySelector('summary')?.focus();
      }}
    >
      <summary>
        <CdsIcon name="Help" size="xs" />
        <span className="session-review-count">
          {t(language, `${blocks.length} 项待确认`, `${blocks.length} pending`)}
        </span>
        <span className="session-review-preview">
          {decisionText(first.prompt.question, language)}
        </span>
        <CdsIcon name="CaretDown" size="xs" className="session-review-toggle" />
      </summary>
      <div className="session-review-choices">
        {blocks.map(({prompt, seq}) => (
          <InlineDecisionPromptCard
            key={prompt.decisionId}
            prompt={prompt}
            language={language}
            busy={busy}
            seq={seq}
            onResolveDecision={onResolveDecision}
          />
        ))}
      </div>
    </details>
  );
}

function InlineDecisionPromptCard({
  prompt,
  seq,
  busy,
  language,
  onResolveDecision,
  onOpenTab,
}: {
  readonly onOpenTab?: SessionTurnViewProps['onOpenTab'];
  readonly prompt: TimelineDecisionPrompt;
  readonly seq: number;
  readonly busy: boolean;
  readonly language: StudioLang;
  readonly onResolveDecision?: SessionTurnViewProps['onResolveDecision'];
}): ReactElement {
  const [resolvingOptionId, setResolvingOptionId] = useState<string | null>(
    null,
  );
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [signature, setSignature] = useState('');
  const supplement = needsSignatureSupplement(prompt);
  const isResolved = prompt.status === 'resolved' && !supplement;
  const options = supplement
    ? prompt.options.filter(o => o.id === prompt.chosenOptionId)
    : prompt.options;
  const needsSignature = options.some(o => o.requiresSignature);
  const locked =
    resolvingOptionId !== null ||
    !onResolveDecision ||
    (busy && needsSignature);
  const summary = prompt.summary && (
    <div className="session-decision-inline-summary">
      {decisionText(prompt.summary, language)}
    </div>
  );
  const longSummary =
    prompt.summary &&
    (prompt.summary.length > 96 || prompt.summary.includes('\n'));

  const handleChoose = async (opt: {
    readonly id?: string;
    readonly label: string;
  }): Promise<void> => {
    if (!onResolveDecision || locked) return;
    setResolvingOptionId(opt.id ?? 'detect');
    setDecisionError(null);
    try {
      await onResolveDecision({
        entryId: prompt.decisionId,
        optionId: opt.id,
        label: opt.label,
        rationale: options.find(o => o.id === opt.id)?.requiresSignature
          ? signature.trim()
          : undefined,
      });
    } catch (err) {
      setDecisionError(err instanceof Error ? err.message : String(err));
    } finally {
      setResolvingOptionId(null);
    }
  };

  return (
    <div
      className={`session-decision-inline${isResolved ? ' is-resolved' : ''}`}
      data-testid="session-timeline-decision"
      data-decision-status={prompt.status}
      data-seq={seq}
    >
      <div className="session-decision-inline-q">
        {decisionText(prompt.question, language)}
      </div>
      {longSummary && !isResolved ? (
        <details className="session-decision-context">
          <summary>
            {t(language, '查看依据', 'Review context')}
            <CdsIcon name="CaretDown" size="xs" />
          </summary>
          {summary}
        </details>
      ) : (
        summary
      )}
      {needsSignature && !isResolved && onResolveDecision && (
        <label className="session-decision-signature">
          {t(language, '审阅署名', 'Reviewer name')}
          <input
            maxLength={120}
            value={signature}
            placeholder={t(
              language,
              '填写你希望登记的署名',
              'Enter your name for the record',
            )}
            onChange={e => setSignature(e.target.value)}
          />
        </label>
      )}
      {isResolved && prompt.chosenLabel ? (
        <div className="session-decision-resolved">
          <CdsIcon name="Check" size="xs" />
          <span>
            {t(
              language,
              `已选择：${prompt.chosenLabel}`,
              `Selected: ${prompt.chosenLabel}`,
            )}
          </span>
          {needsSignature && prompt.rationale && (
            <span>{prompt.rationale}</span>
          )}
        </div>
      ) : options.length > 0 ? (
        <div className="session-decision-inline-options">
          {options.map(opt =>
            onResolveDecision ? (
              <button
                key={opt.id}
                type="button"
                disabled={
                  locked || (opt.requiresSignature && !signature.trim())
                }
                aria-busy={resolvingOptionId === opt.id ? 'true' : undefined}
                data-testid={`session-decision-option-${opt.id}`}
                className={`session-decision-chip is-interactive${opt.recommended ? ' is-recommended' : ''}${resolvingOptionId === opt.id ? ' is-submitting' : ''}`}
                title={opt.description || opt.label}
                onClick={() => void handleChoose(opt)}
              >
                <span>
                  {resolvingOptionId === opt.id
                    ? t(language, '提交中…', 'Submitting…')
                    : supplement
                      ? t(language, '补充署名', 'Add signature')
                      : opt.label}
                </span>
              </button>
            ) : (
              <span key={opt.id} className="session-decision-chip">
                {opt.label}
              </span>
            ),
          )}
        </div>
      ) : null}
      {!isResolved &&
        onOpenTab &&
        /验收命令|验证命令|package\.json|verification command/i.test(
          prompt.question,
        ) && (
          <div className="session-decision-inline-options">
            {onResolveDecision && (
              <button
                type="button"
                className="session-decision-chip is-interactive"
                disabled={locked}
                onClick={() =>
                  void handleChoose({
                    label: t(
                      language,
                      '自动检测并重试。按原冻结范围恢复原线程，仅运行可信验收，未确认任何人工操作或签批。',
                      'Detect and retry the same frozen task with trusted checks. No manual action or sign-off confirmed.',
                    ),
                  })
                }
              >
                {t(language, '自动检测并重试', 'Detect and retry')}
              </button>
            )}
            <button
              type="button"
              className="session-decision-chip is-interactive"
              onClick={() => onOpenTab('verify')}
            >
              {t(
                language,
                '实机验收 → 工程验收命令',
                'Verification → Project command',
              )}
            </button>
            <details>
              <summary>
                {t(language, '查看阻塞详情', 'View blocker details')}
              </summary>
              {decisionText(prompt.summary || prompt.question, language)}
              {prompt.options.map(o => (
                <p key={o.id}>{o.description || o.label}</p>
              ))}
            </details>
          </div>
        )}
      {decisionError ? (
        <div
          role="alert"
          className="session-decision-inline-error"
          data-testid="session-decision-error"
        >
          {decisionError}
        </div>
      ) : null}
    </div>
  );
}

function mapLiveThreadToCardState(
  status: UnifiedThreadProjection['status'],
): SessionCardState {
  if (status === 'running' || status === 'monitoring' || status === 'queued') {
    return 'running';
  }
  if (status === 'starting') return 'starting';
  if (
    status === 'awaiting_human' ||
    status === 'stalled' ||
    status === 'waiting'
  ) {
    return 'needs_you';
  }
  if (status === 'paused') return 'stopped';
  if (status === 'failed' || status === 'interrupted') return 'failed';
  return 'done';
}

function mapLiveThreadToToolState(
  status: UnifiedThreadProjection['status'],
): StreamToolCallItem['state'] {
  if (status === 'running' || status === 'monitoring' || status === 'queued') {
    return 'busy';
  }
  if (status === 'starting') return 'pending';
  if (
    status === 'awaiting_human' ||
    status === 'stalled' ||
    status === 'waiting'
  ) {
    return 'blocked';
  }
  if (status === 'paused') return 'stopped';
  if (status === 'failed' || status === 'interrupted') return 'failed';
  return 'done';
}

export function SessionTurnView({
  block,
  language,
  busy,
  activeModelLabel,
  modelRecovery,
  liveThreads = [],
  renderUserPost,
  renderLegacyPost,
  renderDecisionPrompt,
  renderAssistantExtras,
  renderMessageActions,
  onRetryTurn,
  onResolveDecision,
  onOpenLiveThread,
  onOpenTab,
  onOpenPlanDrawer,
  onMentionClick,
  onImageClick,
  onOpenLightbox,
  onOpenMailTarget,
  groupNameLookup,
  groupRoomMode = false,
}: SessionTurnViewProps): ReactElement | null {
  const [expandedChild, setExpandedChild] = useState(false);

  const renderGroupAuthorHeader = (meta: {
    readonly isGroupRoom?: boolean;
    readonly authorName?: string;
    readonly botId?: string;
    readonly avatar?: string;
    readonly avatarColor?: string;
    readonly avatarOutfit?: string;
    readonly modelLabel?: string;
    readonly hideAuthorHeader?: boolean;
  }): ReactElement | null => {
    if (!(groupRoomMode || meta.isGroupRoom) || meta.hideAuthorHeader) {
      return null;
    }
    const vis = resolveBotVisual(meta.botId || meta.authorName);
    const displayName =
      meta.authorName ||
      (vis ? (language === 'en' ? vis.nameEn : vis.nameZh) : '');
    if (!displayName) return null;
    const rawModel = (meta.modelLabel ?? '').trim();
    const shortModel = rawModel.includes('/')
      ? rawModel.slice(rawModel.lastIndexOf('/') + 1).trim()
      : rawModel.includes('·')
        ? rawModel.split('·').at(-1)!.trim()
        : rawModel;
    return (
      <div className="session-group-bot-head" data-testid="group-author-head">
        <BotAvatar
          avatar={meta.avatar || vis?.avatar}
          avatarColor={meta.avatarColor || vis?.avatarColor}
          avatarOutfit={meta.avatarOutfit || vis?.avatarOutfit}
          name={displayName}
          size={18}
          rounded="circle"
        />
        <span className="session-group-author-name">{displayName}</span>
        {shortModel ? (
          <span className="session-sender-model">{shortModel}</span>
        ) : null}
      </div>
    );
  };

  switch (block.kind) {
    case 'user_message': {
      if (block.mailReceipts && block.mailReceipts.length > 0) {
        return (
          <ConversationTurn
            human={false}
            actions={null}
            testId={`collab-post-${block.postId}`}
          >
            <IncomingMailReceiptCard
              receipts={block.mailReceipts}
              createdAt={block.createdAt}
              language={language}
              liveThreads={liveThreads}
              onOpenLiveThread={onOpenLiveThread}
            />
          </ConversationTurn>
        );
      }
      if (block.post && renderUserPost) {
        return renderUserPost(block.post, block);
      }
      const actionPost = renderMessageActions
        ? buildActionPostForBlock(block)
        : null;
      if (groupRoomMode) {
        const hostName = normalizeChiefDisplayName(block.senderName, language);
        const isChief =
          !block.senderName ||
          /^(?:Harnessless Bot|管家|Chief|chief-supervisor|master)$/i.test(
            block.senderName.trim(),
          );
        const hostVis = isChief
          ? resolveBotVisual('chief')
          : resolveBotVisual(block.senderName);
        return (
          <div
            className="session-group-host-turn"
            data-testid="group-host-turn"
          >
            <div className="session-group-host-head">
              <span className="session-group-author-name">{hostName}</span>
              <BotAvatar
                avatar={hostVis?.avatar}
                avatarColor={hostVis?.avatarColor}
                avatarOutfit={hostVis?.avatarOutfit}
                name={hostName}
                size={18}
                rounded="circle"
              />
            </div>
            <ConversationTurn
              human
              testId={`collab-post-${block.postId}`}
              actions={
                actionPost && renderMessageActions
                  ? renderMessageActions(actionPost)
                  : null
              }
            >
              <MpMarkdown
                text={block.content}
                onMentionClick={onMentionClick}
                onImageClick={onImageClick}
              />
            </ConversationTurn>
          </div>
        );
      }
      return (
        <ConversationTurn
          human
          testId={`collab-post-${block.postId}`}
          actions={
            actionPost && renderMessageActions
              ? renderMessageActions(actionPost)
              : null
          }
        >
          {block.senderKind === 'bot' &&
          block.senderName &&
          !/^(?:Harnessless Bot|管家|Chief|chief-supervisor)$/i.test(
            block.senderName.trim(),
          ) ? (
            <div
              className="session-sender-tag"
              data-testid="thread-bot-decision-badge"
            >
              {block.senderName}
            </div>
          ) : null}
          <MpMarkdown
            text={block.content}
            onMentionClick={onMentionClick}
            onImageClick={onImageClick}
          />
        </ConversationTurn>
      );
    }

    case 'thinking': {
      return (
        <div
          className="mp-chat-assistant-body"
          data-testid="session-timeline-thinking"
          data-seq={block.seq}
        >
          {renderGroupAuthorHeader(block)}
          <ClaudeThinkingCard
            thinkingText={block.text}
            isStreaming={block.isStreaming}
            language={language}
          />
        </div>
      );
    }

    case 'tool_batch': {
      const enrichedItems: StreamToolCallItem[] = block.items.map(item => {
        if (!item.sessionMeta) return item;
        const threadId = item.sessionMeta.threadId;
        const matchedThread = threadId
          ? liveThreads.find(th => th.threadId === threadId)
          : undefined;
        const openDispatched =
          matchedThread && onOpenLiveThread
            ? () => onOpenLiveThread(matchedThread)
            : threadId && onOpenTab
              ? () => onOpenTab('thread', {threadId})
              : undefined;
        return {
          ...item,
          state: matchedThread
            ? mapLiveThreadToToolState(matchedThread.status)
            : item.state,
          sessionMeta: {
            ...item.sessionMeta,
            title: matchedThread?.title || item.sessionMeta.title,
            modelLabel:
              matchedThread?.modelLabel || item.sessionMeta.modelLabel,
            caption:
              item.sessionMeta.caption ||
              matchedThread?.lastSummary?.slice(0, 140),
            pullRequest: matchedThread?.pullRequest ?? null,
          },
          onSelect: openDispatched,
        };
      });
      return (
        <div
          className="mp-chat-assistant-body"
          data-testid="session-timeline-tool-batch"
          data-seq={block.seq}
        >
          {renderGroupAuthorHeader(block)}
          <ClaudeToolActivityStack
            items={enrichedItems}
            language={language}
            batchLabel={enrichedItems.find(item => item.batchLabel)?.batchLabel}
            onOpenLightbox={onOpenLightbox}
            onOpenMailTarget={onOpenMailTarget}
            groupNameLookup={groupNameLookup}
          />
        </div>
      );
    }

    case 'assistant_text': {
      if (block.intermediate) {
        return (
          <div
            className="mp-chat-assistant-body mp-chat-commentary"
            data-testid="session-timeline-assistant"
            data-seq={block.seq}
          >
            {renderGroupAuthorHeader(block)}
            <MpMarkdown
              text={block.text}
              onMentionClick={onMentionClick}
              onImageClick={onImageClick}
            />
          </div>
        );
      }
      const actionPost = renderMessageActions
        ? buildActionPostForBlock(block)
        : null;
      return (
        <ConversationTurn
          human={false}
          testId={
            block.postId
              ? `collab-post-${block.postId}`
              : `session-assistant-${block.seq}`
          }
          actions={
            actionPost && renderMessageActions
              ? renderMessageActions(actionPost)
              : null
          }
        >
          {renderGroupAuthorHeader(block)}
          <div
            className="mp-chat-answer"
            data-testid="session-timeline-assistant"
            data-seq={block.seq}
          >
            <MpMarkdown
              text={block.text}
              onMentionClick={onMentionClick}
              onImageClick={onImageClick}
            />
          </div>
          {block.post && renderAssistantExtras
            ? renderAssistantExtras(block.post)
            : null}
        </ConversationTurn>
      );
    }

    case 'dispatch_notice': {
      if (block.threadId) {
        const matchedThread = liveThreads.find(
          th => th.threadId === block.threadId,
        );
        const cardState: SessionCardState = matchedThread
          ? mapLiveThreadToCardState(matchedThread.status)
          : 'running';
        const openDispatched =
          matchedThread && onOpenLiveThread
            ? () => onOpenLiveThread(matchedThread)
            : onOpenTab
              ? () => onOpenTab('thread', {threadId: block.threadId})
              : undefined;
        return (
          <div
            className="mp-chat-assistant-body"
            data-testid="session-timeline-dispatch"
            data-seq={block.seq}
          >
            <ClaudeSessionLaunchCard
              title={matchedThread?.title || block.title || block.content}
              caption={
                block.caption || matchedThread?.lastSummary?.slice(0, 140)
              }
              meta={matchedThread?.modelLabel || block.modelLabel}
              state={cardState}
              language={language}
              threadId={block.threadId}
              pullRequest={matchedThread?.pullRequest ?? null}
              canOpen={Boolean(openDispatched)}
              onOpen={openDispatched}
              testId={`dispatch-launch-card-${block.threadId}`}
            />
          </div>
        );
      }
      const clock = formatClock(block.createdAt, language);
      return (
        <div
          className="session-dispatch-strip"
          data-testid="session-timeline-dispatch"
          data-seq={block.seq}
          role="status"
        >
          <span className="session-dispatch-dot" aria-hidden="true" />
          <div className="session-dispatch-body">
            <div>{block.content}</div>
            {block.modelLabel || clock ? (
              <div className="session-dispatch-meta">
                {[
                  block.workers > 0
                    ? t(
                        language,
                        `${block.workers} 条并行线程`,
                        `${block.workers} parallel thread(s)`,
                      )
                    : '',
                  block.modelLabel ?? '',
                  clock,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            ) : null}
          </div>
        </div>
      );
    }

    case 'child_result': {
      const matchedThread = block.threadId
        ? liveThreads.find(th => th.threadId === block.threadId)
        : undefined;
      const isEscalation = block.variant === 'worker_escalation';
      const preview =
        !expandedChild && block.summary.length > 220
          ? `${block.summary.slice(0, 220)}…`
          : block.summary;
      return (
        <div
          className={`session-child-result ${isEscalation ? 'is-escalation' : ''}`}
          data-testid="session-timeline-child-result"
          data-seq={block.seq}
        >
          <div className="session-child-result-head">
            <span className="session-child-result-title">
              <CdsIcon
                name={isEscalation ? 'Warning' : 'AgentsSimple'}
                size="xs"
              />
              <span>{block.title}</span>
              {block.status ? (
                <span className="session-child-result-badge">
                  {block.status}
                </span>
              ) : null}
            </span>
            <div style={{display: 'flex', alignItems: 'center', gap: 4}}>
              {block.summary.length > 220 ? (
                <button
                  type="button"
                  className="session-child-result-link"
                  onClick={() => setExpandedChild(prev => !prev)}
                >
                  {expandedChild
                    ? t(language, '收起', 'Less')
                    : t(language, '展开', 'More')}
                </button>
              ) : null}
              {block.threadId && (matchedThread || onOpenTab) ? (
                <button
                  type="button"
                  className="session-child-result-link"
                  onClick={() => {
                    if (matchedThread && onOpenLiveThread) {
                      onOpenLiveThread(matchedThread);
                    } else if (onOpenTab) {
                      onOpenTab('thread', {threadId: block.threadId});
                    }
                  }}
                >
                  {t(language, '查看线程记录', 'Open thread')}
                </button>
              ) : null}
            </div>
          </div>
          {preview ? (
            <div className="session-child-result-summary">
              <MpMarkdown text={preview} />
            </div>
          ) : null}
        </div>
      );
    }

    case 'plan_snapshot': {
      return (
        <button
          type="button"
          className="session-plan-pill"
          data-testid="session-timeline-plan"
          data-seq={block.seq}
          onClick={() => onOpenPlanDrawer?.()}
        >
          <CdsIcon name="Task" size="xs" />
          <span>{t(language, '计划已更新', 'Plan updated')}</span>
          <span className="session-plan-pill-progress">
            {block.completedCount}/{block.totalCount}
          </span>
        </button>
      );
    }

    case 'decision_prompt': {
      if (renderDecisionPrompt) {
        return renderDecisionPrompt(block.prompt);
      }
      return (
        <InlineDecisionPromptCard
          key={block.prompt.decisionId}
          prompt={block.prompt}
          seq={block.seq}
          busy={busy}
          language={language}
          onOpenTab={onOpenTab}
          onResolveDecision={onResolveDecision}
        />
      );
    }

    case 'turn_notice': {
      const unavailable = block.notice.kind === 'model_unavailable';
      const recovery =
        unavailable &&
        modelRecovery?.turnId === block.turnId &&
        modelRecovery.attemptId === block.attemptId
          ? modelRecovery
          : undefined;
      return (
        <div data-testid="session-timeline-notice" data-seq={block.seq}>
          <TurnInlineNoticeRow
            notice={block.notice}
            language={language}
            canRetry={
              Boolean(onRetryTurn) &&
              (unavailable ? !!recovery?.changed : block.canRetry)
            }
            onChooseModel={
              !recovery?.changed ? recovery?.chooseModel : undefined
            }
            busy={busy}
            activeModelLabel={activeModelLabel}
            onRetryTurn={
              onRetryTurn
                ? () =>
                    onRetryTurn({
                      turnId: block.turnId,
                      attemptId: block.attemptId,
                      noticePostId: block.noticePostId ?? block.turnId,
                      sourcePostId: block.sourcePostId ?? block.turnId,
                    })
                : undefined
            }
          />
        </div>
      );
    }

    case 'native_prompt': {
      if (block.prompt.status === 'pending') {
        return (
          <NativeProviderPromptCard prompt={block.prompt} language={language} />
        );
      }
      return (
        <NativeProviderPromptReceipt
          prompt={block.prompt}
          language={language}
        />
      );
    }

    case 'native_image': {
      return (
        <img
          className="mp-chat-image native-provider-image"
          src={block.url}
          alt={block.alt ?? t(language, '原生输出图片', 'Native output image')}
        />
      );
    }

    case 'file_receipts': {
      return (
        <ConversationFileReceipts attachments={block.attachments} settled />
      );
    }

    case 'legacy_post': {
      const receipt = renderLegacyPost?.(block.post);
      if (!receipt || !block.historical) return receipt ?? null;
      return (
        <div>
          <div className="text-xs text-muted-foreground">
            {t(language, '历史回执', 'Earlier receipt')} ·{' '}
            <time dateTime={block.post.createdAt}>
              {new Date(block.post.createdAt).toLocaleString(language)}
            </time>
          </div>
          {receipt}
        </div>
      );
    }
  }
}
