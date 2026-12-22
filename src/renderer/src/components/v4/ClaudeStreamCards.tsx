import type {JournalDelegation} from '../../../../shared/session-journal-types.ts';
import {isPublicTool} from '../../../../shared/tool-identifier.ts';
import {
  ClaudeStandaloneCard,
  ClaudeToolGroupFrame,
} from './assets/claude-tool-frames.js';
/**
 * Calm, editorial streaming conversation primitives built directly on the
 * native `.mp-chat-tool-group`, `.mp-chat-cmd-stack`, `.mp-chat-think`,
 * `.mp-shimmer`, and `.mp-chat-turn-status` design tokens.
 */

import type {ConversationActivity} from '../../../../shared/v4-types.ts';
import {useTranscriptView} from './transcript-view.ts';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import {AgentBrandIcon, resolveBrandFromModelOrCli} from './AgentAvatar.tsx';
import {BotAvatar} from './bots/BotAvatar.tsx';
import {resolveBotVisual} from './bots/resolveBotIdentity.ts';
import type {TurnNoticeRecord} from '../../api/v4-types.ts';
import {
  formatToolLabel,
  inferToolDisplayKind,
} from '../session/tool-label-catalog.ts';
import {resolveThinkingCardExpanded} from '../session/session-timeline-projection.ts';
import type {ShellToolTrace} from '../../../../shared/v4-types.ts';
import {readWebFetchInput} from '../../../../shared/web-fetch-input.ts';
import {
  ClaudeShellCommand,
  ClaudeShellOutput,
  shellTitle,
} from './ClaudeShell.tsx';
import {outputView} from './assets/claude-shell-label.js';
import {MpMarkdown} from './MpMarkdown.tsx';
import {
  ArtifactReferenceCard,
  EditFileSummary,
  DiffStat,
  type FileReceipt,
} from './ConversationFileReceipts.tsx';
import {ClaudeFileToolContent} from './ClaudeFileToolContent.tsx';
import {fileReadOutput} from '../../../../shared/conversation-files.ts';
import {toolBlocks} from './turn-file-activity.ts';
import type {ConversationFileChange} from '../../../../shared/conversation-files.ts';
import {Mail} from 'lucide-react';
import type {
  PostAttachment,
  UnifiedThreadProjection,
} from '../../api/v4-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {
  inferToolCategory,
  toolIdentifier,
  summarizeToolCallsText,
} from './chat-tool-summary.ts';
import {
  buildStructuredFields,
  parseGlobOutput,
  parseGrepOutput,
  parseJsonObjectFields,
  parseSkillTool,
  parseToolSearchResult,
  parseWebFetchOutcome,
  parseWebSearchResult,
  type StructuredField,
} from './tool-card-parsers.ts';
import {
  ClaudeSessionLaunchCard,
  type SessionCardState,
} from './ClaudeSessionLaunchCard.tsx';
import {resolveApiMediaUrl} from '../../api/v4-client.ts';
import {
  ImageHoverThumbStrip,
  type LightboxImageItem,
} from './ImageCarouselLightbox.tsx';
import {t, type StudioLang} from './studioLocale.ts';
import './claude-stream-cards.css';
import './claude-tool-transcript.css';
import './claude-live-motion.css';
import {
  ClaudeWorkingMark,
  formatTurnElapsed,
  type WorkingMarkActivity,
} from './assets/claude-working-mark.js';

/* ---------------------- Adaptive Streaming Pacer ------------------------ */

const PACER_STEP_CHARS = 22;
const PACER_TARGET_LAG_MS = 550;
const PACER_MIN_STEP_MS = 25;
const PACER_MAX_STEP_MS = 150;
const PACER_REJOIN_CHARS = 600;

function snapSyntaxSafeFrontier(text: string, targetIdx: number): number {
  if (targetIdx >= text.length) return text.length;
  let idx = targetIdx;
  const lookbackStart = Math.max(0, idx - 24);
  const windowSlice = text.slice(lookbackStart, idx);
  const lastSpace = windowSlice.search(/\s[^\s]*$/);
  if (lastSpace > 0) {
    idx = lookbackStart + lastSpace + 1;
  }
  const tail = text.slice(Math.max(0, idx - 4), idx);
  if (tail.endsWith('**') || tail.endsWith('`') || tail.endsWith('__')) {
    idx = Math.max(0, idx - 2);
  }
  return idx;
}

export function useAdaptiveStreamPacer(
  fullText: string,
  isStreaming: boolean,
): string {
  const [revealed, setRevealed] = useState(
    isStreaming ? Math.min(fullText.length, PACER_STEP_CHARS) : fullText.length,
  );
  const revealedRef = useRef(revealed);
  revealedRef.current = revealed;

  useEffect(() => {
    if (!isStreaming) {
      setRevealed(fullText.length);
      return;
    }
    if (
      document.hidden ||
      fullText.length - revealedRef.current > PACER_REJOIN_CHARS
    ) {
      setRevealed(fullText.length);
      return;
    }
    if (revealedRef.current >= fullText.length) return;

    const unrevealed = fullText.length - revealedRef.current;
    const rawInterval =
      (PACER_TARGET_LAG_MS * PACER_STEP_CHARS) / Math.max(1, unrevealed);
    const intervalMs = Math.max(
      PACER_MIN_STEP_MS,
      Math.min(PACER_MAX_STEP_MS, rawInterval),
    );
    const timer = window.setTimeout(() => {
      const nextRaw = Math.min(
        fullText.length,
        revealedRef.current + PACER_STEP_CHARS,
      );
      setRevealed(snapSyntaxSafeFrontier(fullText, nextRaw));
    }, intervalMs);

    return () => window.clearTimeout(timer);
  }, [fullText, isStreaming, revealed]);

  return isStreaming ? fullText.slice(0, revealed) : fullText;
}

/* ---------------------- Native Shimmer & Spark Mark --------------------- */

export function ClaudeShimmerText({
  text,
  active = true,
  className,
}: {
  readonly text: string;
  readonly active?: boolean;
  readonly className?: string;
}): ReactElement {
  const ref = useRef<HTMLSpanElement>(null);
  const [composited, setComposited] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (
      !active ||
      !el ||
      !CSS.supports('(-webkit-mask-clip: text) and (-webkit-app-region: drag)')
    ) {
      setComposited(false);
      return;
    }
    const fits = () => {
      const style = getComputedStyle(el);
      if (
        !['block', 'inline-block', 'flow-root', 'list-item'].includes(
          style.display,
        )
      )
        return false;
      for (
        let node: Element | null = el, depth = 0;
        node && depth <= 16;
        node = node.parentElement, depth++
      ) {
        const box = getComputedStyle(node);
        if (box.getPropertyValue('-webkit-line-clamp') !== 'none') return false;
        if (
          node !== el &&
          !['block', 'flow-root', 'list-item', 'contents', 'inline'].includes(
            box.display,
          )
        )
          break;
      }
      return true;
    };
    setComposited(fits());
    const observer = new ResizeObserver(() => setComposited(fits()));
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, className]);
  return (
    <span
      ref={ref}
      data-cds="ShimmerText"
      data-composited={composited || undefined}
      className={
        className ? `claude-live-shimmer ${className}` : 'claude-live-shimmer'
      }
      data-shimmering={active ? 'true' : 'false'}
    >
      {text}
      {active && composited && (
        <span data-cds-shimmer-clone="" inert aria-hidden="true">
          {text}
        </span>
      )}
    </span>
  );
}

function activityCaret(open: boolean) {
  return (
    <span className="code-tool-caret" aria-hidden="true" data-open={open}>
      {'\uf003'}
    </span>
  );
}

function thoughtCount(count: number, language: StudioLang) {
  return language === 'en'
    ? count === 1
      ? 'Thought once'
      : `Thought ${count} times`
    : `进行了 ${count} 次思考`;
}

export function ClaudeThinkingCard({
  thinkingText,
  isStreaming,
  language,
  embedded = false,
}: {
  readonly thinkingText: string;
  readonly isStreaming: boolean;
  readonly language: StudioLang;
  readonly embedded?: boolean;
}): ReactElement | null {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const open = resolveThinkingCardExpanded(isStreaming, manualOpen);
  const toggleOpen = () => setManualOpen(!open);
  const label = isStreaming
    ? t(language, '正在思考…', 'Thinking…')
    : embedded
      ? t(language, '思考过程', 'Thought process')
      : thoughtCount(1, language);

  if (!thinkingText.trim()) return null;
  // Older app-server records concatenated adjacent bold-only summary parts.
  const markdown = thinkingText
    .split('\n')
    .map(line =>
      /^(?:\*\*[^*]+\*\*){2,}$/.test(line)
        ? line.replace(/\*\*\*\*/g, '**\n\n**')
        : line,
    )
    .join('\n');
  const preview =
    embedded && !open
      ? markdown
          .split('\n')
          .find(line => line.trim())
          ?.trim()
          .replace(/^\*\*|\*\*$/g, '')
      : '';
  const detail = open && (
    <div className="code-tool-cell-detail">
      <div className="mp-chat-think-viewport">
        <MpMarkdown className="mp-chat-think-body" text={markdown} />
      </div>
    </div>
  );
  const title = (
    <span className="code-tool-label">
      <ClaudeShimmerText text={label} active={isStreaming} />
    </span>
  );
  if (embedded) {
    return (
      <div className="code-tool-cell" data-testid="chat-thinking-card">
        <button
          type="button"
          className="code-tool-row"
          aria-expanded={open}
          onClick={toggleOpen}
        >
          <span className="code-tool-row-main">
            {title}
            {preview && <span className="code-tool-meta">{preview}</span>}
            {activityCaret(open)}
          </span>
        </button>
        {detail}
      </div>
    );
  }
  return (
    <details
      className="mp-chat-tool-group code-tool-transcript"
      data-testid="chat-thinking-card"
      open={open}
    >
      <summary
        className="code-tool-trigger"
        aria-expanded={open}
        onClick={event => {
          event.preventDefault();
          toggleOpen();
        }}
      >
        {title}
        {activityCaret(open)}
      </summary>
      {detail}
    </details>
  );
}

/* --------- Native Tool Group + Single-Surface Expandable Rows ----------- */

export interface StreamToolCallItem extends Partial<ShellToolTrace> {
  readonly delegations?: readonly JournalDelegation[];
  readonly fileChange?: ConversationFileChange;
  readonly artifact?: FileReceipt;
  readonly publication?: PostAttachment;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly callId?: string;
  readonly id: string;
  readonly name: string;
  readonly kind?: 'bash' | 'read' | 'edit' | 'search' | 'mcp' | 'agent';
  readonly target?: string;
  readonly command?: string;
  readonly output?: string;
  readonly diff?: string;
  readonly fileEvidence?: 'archived-base' | 'archived-diff';
  readonly fileRead?: import('../../../../shared/conversation-files.ts').ConversationFileRead;
  readonly precedingThinking?: readonly string[];
  readonly followingThinking?: readonly string[];
  readonly batchLabel?: string;
  readonly addedLines?: number;
  readonly removedLines?: number;
  readonly exitCode?: number;
  readonly durationMs?: number;
  readonly truncated?: boolean;
  readonly state:
    'pending' | 'busy' | 'done' | 'failed' | 'stopped' | 'blocked';
  readonly sessionMeta?: {
    readonly title?: string;
    readonly caption?: string;
    readonly modelLabel?: string;
    readonly threadId?: string;
    readonly pullRequest?:
      import('../../../../shared/swarm-types.ts').ThreadPullRequestMeta | null;
  };
  readonly onSelect?: () => void;
}

interface MessageTraceReply {
  readonly botName: string;
  readonly status?: string;
  readonly reply: string;
  readonly toolCallsCount?: number;
  readonly durationMs?: number;
}

interface MessageTraceMailItem {
  readonly from?: string;
  readonly to?: string;
  readonly subject?: string;
  readonly body: string;
  readonly type?: string;
  readonly createdAt?: string;
}

export interface ParsedMessageTrace {
  readonly kind:
    | 'bot_message'
    | 'bot_wake'
    | 'group_convene'
    | 'group_message'
    | 'mailbox'
    | 'steer'
    | 'mail';
  readonly headline: string;
  readonly recipient?: string;
  readonly targetBotId?: string;
  readonly targetGroupId?: string;
  readonly targetThreadId?: string;
  readonly mode?: string;
  readonly modelLabel?: string;
  readonly durationLabel?: string;
  readonly members?: readonly string[];
  readonly sentBody?: string;
  readonly replyBody?: string;
  readonly note?: string;
  readonly replies: readonly MessageTraceReply[];
  readonly mailItems: readonly MessageTraceMailItem[];
}

export interface MailTraceTarget {
  readonly botId?: string;
  readonly groupId?: string;
  readonly threadId?: string;
}

function formatReadOnlyComposerModel(modelLabel?: string): {
  readonly brand: ReturnType<typeof resolveBrandFromModelOrCli> | null;
  readonly label: string;
} | null {
  if (!modelLabel) return null;
  const [provider, ...modelParts] = modelLabel.split(/\s+[·/]\s+/);
  const model = modelParts.join(' · ') || provider!;
  return {brand: resolveBrandFromModelOrCli(model, provider), label: model};
}

function readTraceString(
  obj: Readonly<Record<string, unknown>> | undefined,
  ...keys: readonly string[]
): string {
  if (!obj) return '';
  for (const k of keys) {
    const val = obj[k];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

function parseTraceOutputJson(
  raw?: string,
): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function parseMessageToolTrace(
  item: StreamToolCallItem,
  language: StudioLang,
): ParsedMessageTrace | null {
  const key = toolIdentifier(item.name).toLowerCase();
  const kind: ParsedMessageTrace['kind'] | null =
    key === 'bot_message'
      ? 'bot_message'
      : key === 'bot_wake'
        ? 'bot_wake'
        : key === 'group_convene'
          ? 'group_convene'
          : key === 'group_message'
            ? 'group_message'
            : key === 'thread_mailbox_check' || key.startsWith('mailbox_')
              ? 'mailbox'
              : key === 'thread_steer'
                ? 'steer'
                : key.endsWith('_mail') ||
                    key.startsWith('mail_') ||
                    key.endsWith('_message')
                  ? 'mail'
                  : null;
  if (!kind) return null;

  const inp = item.input;
  const out = parseTraceOutputJson(item.output);
  const botName =
    readTraceString(out, 'botName') ||
    readTraceString(inp, 'botId', 'targetBotId', 'to') ||
    readTraceString(out, 'botId');
  const groupName =
    readTraceString(out, 'name') ||
    readTraceString(inp, 'name', 'groupId') ||
    readTraceString(out, 'groupId');
  const membersRaw = out?.memberBotIds ?? inp?.memberBotIds ?? out?.wokenBotIds;
  const members = Array.isArray(membersRaw)
    ? membersRaw.filter(
        (m): m is string => typeof m === 'string' && m.trim().length > 0,
      )
    : undefined;
  const mode =
    readTraceString(out, 'mode') ||
    (inp?.waitForReply === true || inp?.waitForReplies === true
      ? 'sync'
      : inp?.waitForReply === false || inp?.waitForReplies === false
        ? 'async'
        : '');
  const modelLabel = readTraceString(out, 'actualModelLabel') || undefined;
  const durationMs =
    typeof out?.durationMs === 'number'
      ? out.durationMs
      : typeof item.durationMs === 'number'
        ? item.durationMs
        : undefined;
  const durationLabel =
    typeof durationMs === 'number' && durationMs > 0
      ? durationMs >= 1000
        ? `${(durationMs / 1000).toFixed(1)}s`
        : `${durationMs}ms`
      : undefined;

  const sentBody =
    readTraceString(
      inp,
      'message',
      'initialMessage',
      'instruction',
      'body',
      'goal',
    ) || undefined;
  const replyBody = readTraceString(out, 'reply') || undefined;
  const note =
    out?.status === 'reply_pending' &&
    item.delegations?.some(
      run => run.status === 'completed' || run.status === 'failed',
    )
      ? t(
          language,
          '等待超时，后续结果见下方。',
          'Wait timed out. The later result is below.',
        )
      : readTraceString(out, 'error', 'note', 'summary') ||
        (!out && item.output?.trim() ? item.output.trim() : undefined);

  const replies: MessageTraceReply[] = Array.isArray(out?.replies)
    ? out.replies.flatMap(entry => {
        if (!entry || typeof entry !== 'object') return [];
        const r = entry as Record<string, unknown>;
        const reply = typeof r.reply === 'string' ? r.reply.trim() : '';
        const name =
          (typeof r.botName === 'string' && r.botName.trim()) ||
          (typeof r.botId === 'string' && r.botId.trim()) ||
          'Bot';
        return [
          {
            botName: name,
            status: typeof r.status === 'string' ? r.status : undefined,
            reply,
            toolCallsCount:
              typeof r.toolCallsCount === 'number'
                ? r.toolCallsCount
                : undefined,
            durationMs:
              typeof r.durationMs === 'number' ? r.durationMs : undefined,
          },
        ];
      })
    : [];

  const mailItems: MessageTraceMailItem[] = Array.isArray(out?.messages)
    ? out.messages.flatMap(entry => {
        if (!entry || typeof entry !== 'object') return [];
        const m = entry as Record<string, unknown>;
        const body =
          typeof m.body === 'string'
            ? m.body.trim()
            : typeof m.content === 'string'
              ? m.content.trim()
              : '';
        return [
          {
            from: typeof m.from === 'string' ? m.from : undefined,
            to: typeof m.to === 'string' ? m.to : undefined,
            subject: typeof m.subject === 'string' ? m.subject : undefined,
            body,
            type: typeof m.type === 'string' ? m.type : undefined,
            createdAt:
              typeof m.createdAt === 'string' ? m.createdAt : undefined,
          },
        ];
      })
    : [];

  let headline = item.description?.trim() || '';
  if (!headline) {
    if (kind === 'bot_message') {
      headline = botName
        ? t(language, `向 ${botName} 发消息`, `Message ${botName}`)
        : t(language, '向 Bot 发消息', 'Message Bot');
    } else if (kind === 'bot_wake') {
      headline = botName
        ? t(language, `唤醒 ${botName}`, `Wake ${botName}`)
        : t(language, '唤醒 Bot', 'Wake Bot');
    } else if (kind === 'group_convene') {
      headline = groupName
        ? t(
            language,
            `拉起讨论组 · ${groupName}`,
            `Convene group · ${groupName}`,
          )
        : t(language, '拉起讨论组', 'Convene group');
    } else if (kind === 'group_message') {
      headline = groupName
        ? t(language, `向讨论组「${groupName}」发消息`, `Post to ${groupName}`)
        : t(language, '向讨论组发消息', 'Post to group');
    } else if (kind === 'mailbox') {
      headline = t(language, '查看邮箱回执', 'Check mailbox');
    } else if (kind === 'steer') {
      headline = t(language, '向线程追加指令', 'Steer thread');
    } else {
      headline = t(language, '发送消息', 'Send message');
    }
  }

  const targetBotId =
    readTraceString(out, 'botId') ||
    readTraceString(inp, 'botId', 'targetBotId', 'to') ||
    undefined;
  const targetGroupId =
    readTraceString(out, 'groupId') ||
    readTraceString(inp, 'groupId') ||
    undefined;
  const targetThreadId =
    readTraceString(out, 'threadId') ||
    readTraceString(inp, 'threadId') ||
    undefined;

  return {
    kind,
    headline,
    recipient:
      botName || groupName || readTraceString(inp, 'threadId') || undefined,
    targetBotId,
    targetGroupId,
    targetThreadId,
    mode: mode || undefined,
    modelLabel,
    durationLabel,
    members,
    sentBody,
    replyBody,
    note,
    replies,
    mailItems,
  };
}

function normalizeLabelState(
  state: StreamToolCallItem['state'],
): 'pending' | 'busy' | 'done' | 'failed' {
  if (state === 'stopped' || state === 'blocked') return 'failed';
  return state;
}

function inferToolKind(
  item: StreamToolCallItem,
): NonNullable<StreamToolCallItem['kind']> {
  return inferToolDisplayKind({
    ...item,
    state: normalizeLabelState(item.state),
  });
}

function nativeWebFetch(item: StreamToolCallItem) {
  return readWebFetchInput(item.name, item.input);
}

function formatToolVerbAndSummary(
  item: StreamToolCallItem,
  kind: NonNullable<StreamToolCallItem['kind']>,
  language: StudioLang,
): {verb: string; summary: string; primarySummary?: boolean} {
  return formatToolLabel(
    {...item, state: normalizeLabelState(item.state)},
    kind,
    language,
    shellTitle,
  );
}
function StructuredFieldList({
  fields,
}: {
  readonly fields: readonly StructuredField[];
}): ReactElement | null {
  if (!fields.length) return null;
  return (
    <>
      {fields.map(field =>
        field.children?.length ? (
          <div className="code-tool-field-group" key={field.key}>
            <span className="code-tool-field-key">{field.label}</span>
            <div className="code-tool-field-nested">
              <StructuredFieldList fields={field.children} />
            </div>
          </div>
        ) : (
          <div className="code-tool-field" key={field.key}>
            <span className="code-tool-field-key">{field.label}</span>
            <span
              className={`code-tool-field-val${field.isCode ? ' is-code' : ''}`}
            >
              {field.isPath ? (
                <code className="code-tool-code-chip">{field.value}</code>
              ) : (
                field.value
              )}
            </span>
          </div>
        ),
      )}
    </>
  );
}

function visibleToolInput(item: StreamToolCallItem): StructuredField[] {
  return buildStructuredFields(item.input ?? {});
}

function displayOutput(item: StreamToolCallItem) {
  const text = item.output ?? '';
  const statusReceipt =
    /^(?:(?:已执行|completed)\s*[·•]\s*(?:[a-z0-9_-]{4,})?|tool error|completed)$/i.test(
      text.trim(),
    );
  return !statusReceipt && text.trim() !== item.name.trim() ? text : '';
}
function hasToolDetail(item: StreamToolCallItem) {
  return Boolean(
    item.command ||
    item.diff ||
    item.fileChange?.patch ||
    item.fileChange?.separateText ||
    item.fileRead ||
    displayOutput(item) ||
    visibleToolInput(item).length ||
    parseMessageToolTrace(item, 'en') ||
    parseSkillTool(item.name, item.input, item.target) ||
    parseToolSearchResult(item.name, item.input, item.output, item.target) ||
    parseWebFetchOutcome(item.name, item.input, item.output, item.target) ||
    parseWebSearchResult(item.name, item.input, item.output, item.target) ||
    item.truncated ||
    (typeof item.exitCode === 'number' && item.exitCode !== 0) ||
    /^(?:bash|powershell|sh)\s+\S/i.test(item.name),
  );
}
function DelegatedWork({
  item,
  language,
}: {
  item: StreamToolCallItem;
  language: StudioLang;
}) {
  const [open, setOpen] = useState<number | null>(null);
  if (!item.delegations?.length) return null;
  const sent = parseTraceOutputJson(item.output);
  return (
    <div className="code-delegated-work">
      {item.delegations.map((run, index) => {
        const show = open === index;
        const status =
          run.status === 'completed'
            ? t(language, '已回复', 'Replied')
            : run.status === 'failed'
              ? t(language, '未完成', 'Failed')
              : t(language, '处理中', 'In progress');
        return (
          <section key={index} className="code-mail-trace-section">
            <button
              type="button"
              className="code-delegated-toggle"
              aria-expanded={show}
              onClick={e => {
                e.stopPropagation();
                setOpen(show ? null : index);
              }}
            >
              <span>
                {run.bot} · {status}{' '}
                {run.actions.length
                  ? t(
                      language,
                      ` · ${run.actions.length} 次操作`,
                      ` · ${run.actions.length} actions`,
                    )
                  : ''}
              </span>
              <span aria-hidden="true">{show ? '−' : '+'}</span>
            </button>
            {show && (
              <div className="code-mail-trace-body">
                {run.actions.length > 0 && (
                  <ol>
                    {run.actions.map((step, i) => (
                      <li key={i}>
                        {step.status === 'failed'
                          ? t(language, '失败 · ', 'Failed · ')
                          : null}
                        {step.label}
                      </li>
                    ))}
                  </ol>
                )}
                {run.reply && run.reply !== sent?.reply && (
                  <MpMarkdown text={run.reply} />
                )}
                {run.error && run.error !== sent?.error && <p>{run.error}</p>}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

export function ClaudeToolActivityStack({
  items,
  language,
  defaultExpanded = false,
  thinkingText,
  triggerTestId,
  batchLabel,
  onOpenLightbox,
  onOpenMailTarget,
  groupNameLookup,
}: {
  readonly items: readonly StreamToolCallItem[];
  readonly language: StudioLang;
  readonly defaultExpanded?: boolean;
  readonly thinkingText?: string;
  readonly triggerTestId?: string;
  readonly batchLabel?: string;
  readonly onOpenLightbox?: (
    images: readonly LightboxImageItem[],
    index: number,
  ) => void;
  readonly onOpenMailTarget?: (target: MailTraceTarget) => void;
  readonly groupNameLookup?: Readonly<Record<string, string>>;
}): ReactElement | null {
  const cleanedItems = useMemo(() => {
    const filtered = items.filter(it => isPublicTool(it.name));
    const deduped: StreamToolCallItem[] = [];
    for (const item of filtered) {
      const prev = deduped[deduped.length - 1];
      if (
        prev &&
        toolIdentifier(prev.name) === toolIdentifier(item.name) &&
        (prev.target ?? '') === (item.target ?? '') &&
        prev.command === item.command &&
        prev.state === item.state &&
        !prev.followingThinking?.length &&
        !item.precedingThinking?.length
      ) {
        deduped[deduped.length - 1] = {
          ...item,
          precedingThinking: prev.precedingThinking,
        };
      } else {
        deduped.push(item);
      }
    }
    return deduped;
  }, [items]);

  const hasActive = cleanedItems.some(
    i => i.state === 'busy' || i.state === 'pending',
  );
  const singleMessageTrace = useMemo(() => {
    if (cleanedItems.length !== 1 || thinkingText) return null;
    const only = cleanedItems[0]!;
    const parsed = parseMessageToolTrace(only, language);
    if (!parsed) return null;
    const hasRichContent = Boolean(
      parsed.sentBody ||
      parsed.replyBody ||
      parsed.replies.length > 0 ||
      parsed.mailItems.length > 0,
    );
    return hasRichContent ? parsed : null;
  }, [cleanedItems, thinkingText, language]);
  const [groupOpen, setGroupOpen] = useState(
    () => defaultExpanded || Boolean(singleMessageTrace),
  );
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const summary = useMemo(
    () =>
      summarizeToolCallsText(
        cleanedItems.map(it => ({
          category:
            it.command !== undefined ? 'bash' : inferToolCategory(it.name),
          key: it.id,
          filePath: it.target,
          outcome:
            it.state === 'failed'
              ? 'failed'
              : it.state === 'blocked'
                ? 'blocked'
                : it.state === 'stopped'
                  ? 'stopped'
                  : it.state === 'busy' || it.state === 'pending'
                    ? 'pending'
                    : 'succeeded',
        })),
        language,
      ),
    [cleanedItems, language],
  );

  const totalAdded = cleanedItems.reduce((n, i) => n + (i.addedLines ?? 0), 0);
  const totalRemoved = cleanedItems.reduce(
    (n, i) => n + (i.removedLines ?? 0),
    0,
  );
  const batchReadImages = useMemo<readonly LightboxImageItem[]>(() => {
    const out: LightboxImageItem[] = [];
    for (const item of cleanedItems) {
      if (item.fileRead?.imageUrl) {
        const name =
          item.fileRead.fileName ||
          item.fileRead.path.replaceAll('\\', '/').split('/').at(-1) ||
          'image.png';
        out.push({
          src: item.fileRead.imageUrl,
          alt: name,
          fileName: name,
        });
      }
    }
    return out;
  }, [cleanedItems]);

  const {precedingThinkingCount, followingThinkingCount} = useMemo(() => {
    let pre = 0;
    let post = 0;
    for (const it of cleanedItems) {
      pre += it.precedingThinking?.length ?? 0;
      post += it.followingThinking?.length ?? 0;
    }
    return {precedingThinkingCount: pre, followingThinkingCount: post};
  }, [cleanedItems]);
  const totalEmbeddedThinkingCount =
    precedingThinkingCount + followingThinkingCount + (thinkingText ? 1 : 0);
  const combinedBatchTitle = useMemo(() => {
    const base = batchLabel ?? summary.text;
    if (totalEmbeddedThinkingCount <= 0) return base;
    const thinkPart = thoughtCount(totalEmbeddedThinkingCount, language);
    const sep = language === 'en' ? ', ' : '、';
    if (
      (thinkingText || precedingThinkingCount > 0) &&
      followingThinkingCount === 0
    ) {
      return `${thinkPart}${sep}${base}`;
    }
    return `${base}${sep}${language === 'en' ? thinkPart.toLowerCase() : thinkPart}`;
  }, [
    batchLabel,
    summary.text,
    totalEmbeddedThinkingCount,
    precedingThinkingCount,
    followingThinkingCount,
    thinkingText,
    language,
  ]);

  if (cleanedItems.length === 0) return null;

  const isSingle =
    cleanedItems.length === 1 && totalEmbeddedThinkingCount === 0;
  const singleItem = isSingle ? cleanedItems[0] : null;

  const toggleItem = (id: string): void => {
    setOpenIds(prev => ({...prev, [id]: !prev[id]}));
  };

  const handleCopy = async (id: string, text: string): Promise<void> => {
    if (!navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId(prev => (prev === id ? null : prev));
    }, 1500);
  };

  const renderToolDetail = (
    item: StreamToolCallItem,
    standalone: boolean,
  ): ReactElement => {
    const kind = inferToolKind(item);
    const derivedCommand =
      item.command ||
      (kind === 'bash' && /^bash\s+/i.test(item.name)
        ? item.name.replace(/^bash\s+/i, '').trim()
        : undefined);
    const shellView =
      kind === 'bash'
        ? outputView(
            {
              name: item.name,
              input: {command: derivedCommand},
              status: item.state === 'busy' ? 'running' : 'completed',
              isError: item.state === 'failed',
              toolUseResult: item.toolUseResult,
            },
            item.output ?? '',
          )
        : undefined;
    const shellExit =
      shellView?.exitCode ?? (item.exitCode ? item.exitCode : undefined);
    const shellText = shellView?.text ?? item.output ?? '';
    const prompt = /^(?:pwsh|powershell)/i.test(item.name) ? '>' : '$';
    const copyPayload =
      kind === 'bash'
        ? [derivedCommand && `${prompt} ${derivedCommand}`, item.output]
            .filter(Boolean)
            .join('\n')
        : derivedCommand || item.diff || item.output || '';
    const actualOutput = displayOutput(item);
    const isError =
      item.state === 'failed' ||
      (typeof item.exitCode === 'number' && item.exitCode !== 0);

    const renderCardCopyButton = (
      id: string,
      payload: string,
      alwaysVisible = false,
    ) =>
      payload.trim() ? (
        <button
          type="button"
          className={`code-tool-card-copy${alwaysVisible ? ' is-always' : ''}${copiedId === id ? ' is-copied' : ''}`}
          aria-label={t(language, '复制', 'Copy')}
          title={
            copiedId === id
              ? t(language, '已复制', 'Copied')
              : t(language, '复制', 'Copy')
          }
          onClick={e => {
            e.stopPropagation();
            void handleCopy(id, payload);
          }}
        >
          <CdsIcon name={copiedId === id ? 'Check' : 'Copy'} size="xs" />
        </button>
      ) : null;

    // 0. Inter-bot / group / mailbox message trace card (lossless sent + reply inspection)
    const mailTrace = parseMessageToolTrace(item, language);
    if (mailTrace) {
      const renderInlineCopyBtn = (copyKey: string, payload: string) => (
        <button
          type="button"
          className={`code-mail-trace-copy-btn${copiedId === copyKey ? ' is-copied' : ''}`}
          aria-label={t(language, '复制', 'Copy')}
          title={
            copiedId === copyKey
              ? t(language, '已复制', 'Copied')
              : t(language, '复制', 'Copy')
          }
          onClick={e => {
            e.stopPropagation();
            void handleCopy(copyKey, payload);
          }}
        >
          <CdsIcon name={copiedId === copyKey ? 'Check' : 'Copy'} size="xs" />
        </button>
      );

      const resolvedBot = resolveBotVisual(
        mailTrace.targetBotId || mailTrace.recipient,
      );
      const resolvedGroupLabel =
        mailTrace.targetGroupId && groupNameLookup?.[mailTrace.targetGroupId]
          ? groupNameLookup[mailTrace.targetGroupId]!
          : undefined;
      const toDisplayName =
        resolvedGroupLabel ||
        (resolvedBot
          ? language === 'en'
            ? resolvedBot.nameEn
            : resolvedBot.nameZh
          : mailTrace.recipient || '');
      const jumpTarget: MailTraceTarget | null = mailTrace.targetGroupId
        ? {groupId: mailTrace.targetGroupId}
        : mailTrace.targetBotId || resolvedBot?.botId
          ? {botId: mailTrace.targetBotId || resolvedBot?.botId}
          : mailTrace.targetThreadId
            ? {threadId: mailTrace.targetThreadId}
            : null;
      const canJump = Boolean(jumpTarget && onOpenMailTarget);
      const readonlyModel = formatReadOnlyComposerModel(mailTrace.modelLabel);

      return (
        <div
          className="code-mail-trace-card"
          data-testid="message-trace-card-body"
          data-mail-kind={mailTrace.kind}
        >
          {(toDisplayName || readonlyModel) && (
            <div className="code-mail-trace-meta">
              <div className="code-mail-trace-to-wrap">
                {toDisplayName ? (
                  canJump ? (
                    <button
                      type="button"
                      className="code-mail-trace-to-link"
                      data-testid="mail-trace-jump-target"
                      title={t(
                        language,
                        `进入 ${toDisplayName}`,
                        `Open ${toDisplayName}`,
                      )}
                      onClick={e => {
                        e.stopPropagation();
                        if (jumpTarget) onOpenMailTarget?.(jumpTarget);
                      }}
                    >
                      <span className="code-mail-trace-to-prefix">To:</span>
                      {resolvedBot ? (
                        <BotAvatar
                          avatar={resolvedBot.avatar}
                          avatarColor={resolvedBot.avatarColor}
                          avatarOutfit={resolvedBot.avatarOutfit}
                          name={toDisplayName}
                          size={16}
                          rounded="circle"
                        />
                      ) : mailTrace.targetGroupId ? (
                        <CdsIcon name="AgentsSimple" size="xs" />
                      ) : null}
                      <span className="code-mail-trace-to-name">
                        {toDisplayName}
                      </span>
                    </button>
                  ) : (
                    <span className="code-mail-trace-to-static">
                      <span className="code-mail-trace-to-prefix">To:</span>
                      {resolvedBot ? (
                        <BotAvatar
                          avatar={resolvedBot.avatar}
                          avatarColor={resolvedBot.avatarColor}
                          avatarOutfit={resolvedBot.avatarOutfit}
                          name={toDisplayName}
                          size={16}
                          rounded="circle"
                        />
                      ) : mailTrace.targetGroupId ? (
                        <CdsIcon name="AgentsSimple" size="xs" />
                      ) : null}
                      <span className="code-mail-trace-to-name">
                        {toDisplayName}
                      </span>
                    </span>
                  )
                ) : null}
                {mailTrace.members && mailTrace.members.length > 0 ? (
                  <span className="code-mail-trace-members">
                    ·{' '}
                    {mailTrace.members
                      .map(m => {
                        const vis = resolveBotVisual(m);
                        return vis
                          ? language === 'en'
                            ? vis.nameEn
                            : vis.nameZh
                          : m;
                      })
                      .join('、')}
                  </span>
                ) : null}
              </div>

              {readonlyModel ? (
                <span
                  className="code-mail-trace-model-readonly"
                  aria-label={readonlyModel.label}
                >
                  {readonlyModel.brand ? (
                    <AgentBrandIcon kernelId={readonlyModel.brand} size={13} />
                  ) : null}
                  <span>{readonlyModel.label}</span>
                </span>
              ) : null}
            </div>
          )}

          {mailTrace.sentBody ? (
            <section className="code-mail-trace-section">
              <div className="code-mail-trace-sec-head">
                <span>{t(language, '发送内容', 'Sent message')}</span>
                {renderInlineCopyBtn(`${item.id}:sent`, mailTrace.sentBody)}
              </div>
              <div className="code-mail-trace-body">
                <MpMarkdown text={mailTrace.sentBody} />
              </div>
            </section>
          ) : null}

          {mailTrace.replyBody ? (
            <section className="code-mail-trace-section">
              <div className="code-mail-trace-sec-head">
                <span>{t(language, '返回回执', 'Reply')}</span>
                {renderInlineCopyBtn(`${item.id}:reply`, mailTrace.replyBody)}
              </div>
              <div className="code-mail-trace-body">
                <MpMarkdown text={mailTrace.replyBody} />
              </div>
            </section>
          ) : null}

          {mailTrace.replies.length > 0 ? (
            <section className="code-mail-trace-section">
              <div className="code-mail-trace-sec-head">
                <span>
                  {t(
                    language,
                    `群组回复 (${mailTrace.replies.length})`,
                    `Group replies (${mailTrace.replies.length})`,
                  )}
                </span>
              </div>
              <div className="code-mail-trace-replies">
                {mailTrace.replies.map((r, idx) => (
                  <div
                    key={`${r.botName}-${idx}`}
                    className="code-mail-trace-reply-row"
                  >
                    <div className="code-mail-trace-reply-head">
                      <strong>{r.botName}</strong>
                      <div className="code-mail-trace-reply-actions">
                        <span>
                          {[
                            typeof r.toolCallsCount === 'number'
                              ? t(
                                  language,
                                  `${r.toolCallsCount} 次工具`,
                                  `${r.toolCallsCount} tools`,
                                )
                              : '',
                            typeof r.durationMs === 'number' && r.durationMs > 0
                              ? `${(r.durationMs / 1000).toFixed(1)}s`
                              : '',
                            r.status || '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        {r.reply
                          ? renderInlineCopyBtn(
                              `${item.id}:reply:${idx}`,
                              r.reply,
                            )
                          : null}
                      </div>
                    </div>
                    <div className="code-mail-trace-body">
                      {r.reply ? (
                        <MpMarkdown text={r.reply} />
                      ) : (
                        t(language, '（无正文输出）', '(empty reply)')
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {mailTrace.mailItems.length > 0 ? (
            <section className="code-mail-trace-section">
              <div className="code-mail-trace-sec-head">
                <span>
                  {t(
                    language,
                    `邮箱消息 (${mailTrace.mailItems.length})`,
                    `Mailbox (${mailTrace.mailItems.length})`,
                  )}
                </span>
              </div>
              <div className="code-mail-trace-replies">
                {mailTrace.mailItems.map((m, idx) => (
                  <div
                    key={`${m.subject ?? m.from ?? idx}-${idx}`}
                    className="code-mail-trace-reply-row"
                  >
                    <div className="code-mail-trace-reply-head">
                      <strong>{m.subject || m.from || m.type || 'Mail'}</strong>
                      <div className="code-mail-trace-reply-actions">
                        <span>
                          {[m.from, m.type].filter(Boolean).join(' · ')}
                        </span>
                        {m.body
                          ? renderInlineCopyBtn(
                              `${item.id}:mail:${idx}`,
                              m.body,
                            )
                          : null}
                      </div>
                    </div>
                    <div className="code-mail-trace-body">
                      <MpMarkdown text={m.body} />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {mailTrace.note &&
          !mailTrace.replyBody &&
          mailTrace.replies.length === 0 &&
          mailTrace.mailItems.length === 0 ? (
            <div className="code-mail-trace-note">{mailTrace.note}</div>
          ) : null}
        </div>
      );
    }

    // 1. Skill tool card (Fig 4 & multi-tool inline skill)
    const skill = parseSkillTool(item.name, item.input, item.target);
    if (skill) {
      const skillFields: StructuredField[] = [
        {
          key: 'skill',
          label: t(language, '技能', 'Skill'),
          value: skill.skillName,
        },
        ...(skill.args
          ? [
              {
                key: 'args',
                label: t(language, '参数', 'Args'),
                value: skill.args,
              },
            ]
          : []),
        ...skill.extraFields,
      ];
      if (!standalone && !skill.args && skill.extraFields.length === 0) {
        return (
          <div className="code-skill-inline">
            <div>
              <span className="code-skill-inline-key">skill:</span>{' '}
              <span>{skill.skillName}</span>
            </div>
            <div>
              {actualOutput ||
                t(
                  language,
                  `正在加载技能：${skill.skillName}`,
                  `Launching skill: ${skill.skillName}`,
                )}
            </div>
          </div>
        );
      }
      const skillCopy = [
        `Skill: ${skill.skillName}`,
        skill.args && `Args: ${skill.args}`,
        actualOutput,
      ]
        .filter(Boolean)
        .join('\n');
      return (
        <div className="code-tool-details">
          {standalone && renderCardCopyButton(item.id, skillCopy)}
          <section>
            <div className="code-tool-field-title">
              {t(language, '输入', 'Input')}
            </div>
            <div
              className="code-tool-input"
              tabIndex={0}
              role="group"
              aria-label={t(language, '技能输入', 'Tool call input')}
            >
              <StructuredFieldList fields={skillFields} />
            </div>
          </section>
          {actualOutput && (
            <section className="code-tool-section-divider">
              <div className="code-tool-field-title">
                {t(language, '输出', 'Output')}
              </div>
              <div
                className="code-tool-result"
                data-error={isError || undefined}
              >
                {actualOutput}
              </div>
            </section>
          )}
        </div>
      );
    }

    // 2. Loaded tools / ToolSearch table card (Fig 6 top)
    const toolSearch = parseToolSearchResult(
      item.name,
      item.input,
      item.output,
      item.target,
    );
    if (toolSearch) {
      const hasDesc = toolSearch.rows.some(r => Boolean(r.description));
      const copyTable = toolSearch.rows
        .map(r => (r.description ? `${r.name}\t${r.description}` : r.name))
        .join('\n');
      return (
        <div className="code-tool-table-wrap">
          {renderCardCopyButton(item.id, copyTable, true)}
          <table
            className="code-tool-table"
            aria-label={t(language, '已加载工具', 'Loaded tools')}
          >
            <thead>
              <tr>
                <th scope="col">{t(language, '名称', 'Name')}</th>
                {hasDesc && (
                  <th scope="col">{t(language, '说明', 'Description')}</th>
                )}
              </tr>
            </thead>
            <tbody>
              {toolSearch.rows.length > 0 ? (
                toolSearch.rows.map(row => (
                  <tr key={row.name}>
                    <td>{row.name}</td>
                    {hasDesc && (
                      <td className="is-muted">{row.description ?? ''}</td>
                    )}
                  </tr>
                ))
              ) : (
                <tr>
                  <td className="is-muted" colSpan={hasDesc ? 2 : 1}>
                    {t(language, '无匹配工具', 'Nothing to list')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      );
    }

    // 3. WebFetch card (ky + Ty + Ey)
    const webFetch = parseWebFetchOutcome(
      item.name,
      item.input,
      actualOutput,
      item.target,
      isError,
    );
    if (webFetch) {
      const fetchCopy =
        webFetch.pageMarkdown || webFetch.errorStatus || webFetch.url;
      return (
        <div className="code-webfetch-details">
          {renderCardCopyButton(item.id, fetchCopy)}
          {(webFetch.prompt || webFetch.offset || standalone) && (
            <p className="code-tool-scope-bar">
              {standalone && (
                <span>
                  <code>
                    <bdi dir="ltr">{webFetch.url}</bdi>
                  </code>
                </span>
              )}
              {webFetch.offset && (
                <span>
                  {t(
                    language,
                    `从第 ${webFetch.offset} 字符起`,
                    `From character ${webFetch.offset}`,
                  )}
                </span>
              )}
              {webFetch.prompt && (
                <span>
                  {t(language, '提问：', 'Asked: ')}
                  <bdi>{webFetch.prompt}</bdi>
                </span>
              )}
            </p>
          )}
          {webFetch.errorStatus ? (
            <div className="code-tool-details">
              <div className="code-tool-error-text">{webFetch.errorStatus}</div>
              {webFetch.redirectUrl && (
                <div className="code-tool-muted-note">
                  {t(
                    language,
                    `重定向至 ${webFetch.redirectUrl}，未自动跟随`,
                    `Redirects to ${webFetch.redirectUrl}, which was not followed`,
                  )}
                </div>
              )}
            </div>
          ) : webFetch.isEmpty ? (
            <div className="code-tool-muted-note">
              {item.state === 'busy' || item.state === 'pending'
                ? t(language, '正在读取页面…', 'Reading page…')
                : t(
                    language,
                    '该页面没有可读取的文本',
                    'The page had no text to read',
                  )}
            </div>
          ) : (
            <div className="code-webfetch-body">
              <MpMarkdown text={webFetch.pageMarkdown} />
            </div>
          )}
        </div>
      );
    }

    // 4. WebSearch card (Sy / Cy / ky)
    const webSearch = parseWebSearchResult(
      item.name,
      item.input,
      actualOutput,
      item.target,
    );
    if (webSearch) {
      const searchCopy = [
        ...webSearch.links.map(l => `${l.title} (${l.url})`),
        webSearch.answer,
      ]
        .filter(Boolean)
        .join('\n');
      return (
        <div className="code-webfetch-details">
          {renderCardCopyButton(item.id, searchCopy)}
          {(webSearch.allowedDomains.length > 0 ||
            webSearch.blockedDomains.length > 0) && (
            <p className="code-tool-scope-bar">
              {webSearch.allowedDomains.length > 0 && (
                <span>
                  {t(language, '仅限 ', 'Only ')}
                  {webSearch.allowedDomains.join(', ')}
                </span>
              )}
              {webSearch.blockedDomains.length > 0 && (
                <span>
                  {t(language, '排除 ', 'Not ')}
                  {webSearch.blockedDomains.join(', ')}
                </span>
              )}
            </p>
          )}
          {webSearch.links.length > 0 && (
            <ul className="code-websearch-links" role="list">
              {webSearch.links.map((link, idx) => (
                <li key={`${link.url}-${idx}`}>
                  <a
                    className="code-websearch-link"
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {link.title}
                  </a>
                  {link.domain && (
                    <span className="code-websearch-domain">
                      <bdi dir="ltr">{link.domain}</bdi>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {webSearch.answer && (
            <div className="code-webfetch-body">
              <MpMarkdown text={webSearch.answer} />
            </div>
          )}
          {webSearch.links.length === 0 && !webSearch.answer && (
            <div className="code-tool-muted-note">
              {item.state === 'busy' || item.state === 'pending'
                ? t(language, '正在检索…', 'Searching…')
                : t(language, '没有找到相关结果', 'No results found')}
            </div>
          )}
        </div>
      );
    }

    // 5. Grep structured card (vy / ky)
    const grepView = parseGrepOutput(
      item.name,
      item.input,
      actualOutput,
      item.target,
    );
    if (grepView && (grepView.groups.length > 0 || grepView.pattern)) {
      return (
        <div className="code-grep-card">
          {renderCardCopyButton(item.id, actualOutput)}
          {(grepView.path ||
            grepView.glob ||
            grepView.fileType ||
            grepView.ignoreCase ||
            grepView.multiline) && (
            <p className="code-tool-scope-bar">
              {grepView.path && (
                <span>
                  {t(language, '目录 ', 'In ')}
                  <code>
                    <bdi dir="ltr">{grepView.path}</bdi>
                  </code>
                </span>
              )}
              {grepView.glob && (
                <span>
                  <code>{grepView.glob}</code>
                </span>
              )}
              {grepView.fileType && (
                <span>
                  {t(
                    language,
                    `${grepView.fileType} 文件`,
                    `${grepView.fileType} files`,
                  )}
                </span>
              )}
              {grepView.ignoreCase && (
                <span>{t(language, '忽略大小写', 'Ignoring case')}</span>
              )}
              {grepView.multiline && (
                <span>{t(language, '跨行匹配', 'Across lines')}</span>
              )}
            </p>
          )}
          {grepView.groups.length > 0 ? (
            <div className="code-grep-groups">
              {grepView.groups.map(group => (
                <div className="code-grep-group" key={group.file}>
                  <div className="code-grep-file">{group.file}</div>
                  <div className="code-grep-lines">
                    {group.lines.map((line, idx) => (
                      <div
                        style={{display: 'contents'}}
                        key={`${group.file}:${line.lineNo ?? idx}:${idx}`}
                      >
                        <span className="code-grep-lineno">
                          {line.lineNo ?? ''}
                        </span>
                        <span className="code-grep-text">{line.text}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : actualOutput ? (
            <div className="code-tool-result is-mono">{actualOutput}</div>
          ) : (
            <div className="code-tool-muted-note">
              {t(language, '没有匹配项', 'No matches')}
            </div>
          )}
        </div>
      );
    }

    // 6. Glob / LS file-list card (yy)
    const globView = parseGlobOutput(
      item.name,
      item.input,
      actualOutput,
      item.target,
    );
    if (globView && (globView.files.length > 0 || globView.pattern)) {
      return (
        <div className="code-grep-card">
          {renderCardCopyButton(item.id, actualOutput)}
          {globView.path && (
            <p className="code-tool-scope-bar">
              <span>
                {t(language, '目录 ', 'In ')}
                <code>
                  <bdi dir="ltr">{globView.path}</bdi>
                </code>
              </span>
            </p>
          )}
          {globView.files.length > 0 ? (
            <ul className="code-glob-list" role="list">
              {globView.files.map((file, idx) => (
                <li key={`${file}-${idx}`}>{file}</li>
              ))}
            </ul>
          ) : (
            <div className="code-tool-muted-note">
              {t(language, '没有匹配的文件', 'No matching files')}
            </div>
          )}
        </div>
      );
    }

    const patch = item.fileChange?.patch ?? item.diff;
    const path = item.fileChange?.path ?? item.fileRead?.path ?? item.target;
    if (item.state === 'done' && path) {
      if (kind === 'edit' && item.fileChange?.separateText)
        return (
          <ClaudeFileToolContent
            evidence={item.fileEvidence}
            path={path}
            separateText={item.fileChange.separateText}
            language={language}
          />
        );
      if (
        kind === 'edit' &&
        patch &&
        /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(patch)
      ) {
        return (
          <ClaudeFileToolContent
            evidence={item.fileEvidence}
            path={path}
            patch={patch}
            numbered={
              item.fileChange?.fromSidecar !== false ||
              item.fileChange?.operation === 'write'
            }
            language={language}
          />
        );
      }
      const read =
        item.fileRead ??
        (toolIdentifier(item.name) === 'read' && actualOutput
          ? fileReadOutput(path, actualOutput)
          : undefined);
      if (read?.imageUrl) {
        const imgName =
          read.fileName ||
          read.path.replaceAll('\\', '/').split('/').at(-1) ||
          'image.png';
        const imgIdx = Math.max(
          0,
          batchReadImages.findIndex(x => x.src === read.imageUrl),
        );
        const gallery =
          batchReadImages.length > 0
            ? batchReadImages
            : [{src: read.imageUrl, alt: imgName, fileName: imgName}];
        return (
          <div
            className="claude-read-image-detail"
            data-testid="read-image-detail"
          >
            <div className="claude-read-image-path" title={read.path}>
              {read.path}
            </div>
            <button
              type="button"
              className="claude-read-image-frame"
              onClick={() => onOpenLightbox?.(gallery, imgIdx)}
            >
              <img src={resolveApiMediaUrl(read.imageUrl)} alt={imgName} />
            </button>
          </div>
        );
      }
      if (read)
        return (
          <ClaudeFileToolContent
            evidence={item.fileEvidence}
            path={path}
            content={read.content}
            firstLine={read.firstLine}
            language={language}
          />
        );
    }

    return (
      <>
        {kind === 'bash' || derivedCommand ? (
          <div className="code-tool-shell">
            {standalone && (
              <div className="code-tool-kind">
                {/^(?:pwsh|powershell)/i.test(item.name)
                  ? 'PowerShell'
                  : 'Bash'}
              </div>
            )}
            {derivedCommand ? (
              <div className="code-tool-command-box">
                <button
                  type="button"
                  className={`code-tool-copy ${copiedId === item.id ? 'is-copied' : ''}`}
                  aria-label={t(language, '复制命令', 'Copy command')}
                  title={
                    copiedId === item.id
                      ? t(language, '已复制', 'Copied')
                      : t(language, '复制', 'Copy')
                  }
                  onClick={e => {
                    e.stopPropagation();
                    void handleCopy(item.id, copyPayload);
                  }}
                >
                  <CdsIcon
                    name={copiedId === item.id ? 'Check' : 'Copy'}
                    size="xs"
                  />
                </button>
                <ClaudeShellCommand
                  command={derivedCommand}
                  powershell={/^(?:pwsh|powershell)/i.test(item.name)}
                />
              </div>
            ) : null}
            {typeof shellExit === 'number' && (
              <span
                className="claude-shell-note"
                data-error={shellExit !== 0 || undefined}
              >
                {t(language, '退出码', 'Exit code')} {shellExit}
              </span>
            )}
            {shellText ? (
              <ClaudeShellOutput
                command={derivedCommand ?? ''}
                text={shellText}
                failed={isError && shellExit === undefined}
              />
            ) : item.state === 'done' ? (
              <div className="claude-shell-note">
                {t(language, '无输出', 'No output')}
              </div>
            ) : null}
          </div>
        ) : (
          (() => {
            const inputFields = visibleToolInput(item);
            const structuredOutput = parseJsonObjectFields(actualOutput);
            const hasInput = inputFields.length > 0;
            const waiting =
              (item.state === 'busy' || item.state === 'pending') &&
              !actualOutput;
            const emptyDone = item.state === 'done' && !actualOutput;
            return (
              <div className="code-tool-details">
                {standalone && renderCardCopyButton(item.id, copyPayload)}
                {hasInput && (
                  <section>
                    <div className="code-tool-field-title">
                      {t(language, '输入', 'Input')}
                    </div>
                    <div
                      className="code-tool-input"
                      tabIndex={0}
                      role="group"
                      aria-label={t(language, '工具输入', 'Tool call input')}
                    >
                      <StructuredFieldList fields={inputFields} />
                    </div>
                  </section>
                )}
                {waiting ? (
                  <section
                    className={
                      hasInput ? 'code-tool-section-divider' : undefined
                    }
                  >
                    {hasInput && (
                      <div className="code-tool-field-title">
                        {t(language, '输出', 'Output')}
                      </div>
                    )}
                    <div className="code-tool-muted-note">
                      {t(language, '等待结果…', 'Waiting for the result')}
                    </div>
                  </section>
                ) : structuredOutput ? (
                  <section
                    className={
                      hasInput ? 'code-tool-section-divider' : undefined
                    }
                  >
                    {hasInput && (
                      <div className="code-tool-field-title">
                        {t(language, '输出', 'Output')}
                      </div>
                    )}
                    <div
                      className="code-tool-input"
                      role="group"
                      tabIndex={0}
                      aria-label={t(language, '工具输出', 'Tool output')}
                    >
                      <StructuredFieldList fields={structuredOutput} />
                    </div>
                  </section>
                ) : actualOutput ? (
                  <section
                    className={
                      hasInput ? 'code-tool-section-divider' : undefined
                    }
                  >
                    {hasInput && (
                      <div className="code-tool-field-title">
                        {t(language, '输出', 'Output')}
                      </div>
                    )}
                    <div
                      className="code-tool-result"
                      role="group"
                      tabIndex={0}
                      aria-label={t(language, '工具输出', 'Tool output')}
                      data-error={isError || undefined}
                    >
                      {actualOutput}
                    </div>
                  </section>
                ) : emptyDone && hasInput ? (
                  <section className="code-tool-section-divider">
                    <div className="code-tool-field-title">
                      {t(language, '输出', 'Output')}
                    </div>
                    <div className="code-tool-muted-note">
                      {t(language, '无输出', 'No output')}
                    </div>
                  </section>
                ) : null}
              </div>
            );
          })()
        )}

        {(kind !== 'bash' &&
          typeof item.exitCode === 'number' &&
          item.exitCode !== 0) ||
        item.truncated ? (
          <div
            className={`mp-chat-tool-meta-foot ${isError ? 'is-danger' : ''}`}
          >
            {kind !== 'bash' &&
            typeof item.exitCode === 'number' &&
            item.exitCode !== 0 ? (
              <span>Exit code {item.exitCode}</span>
            ) : null}
            {item.truncated ? (
              <span data-testid="tool-body-truncated-note">
                {t(language, '输出已截断', 'Output truncated')}
              </span>
            ) : null}
          </div>
        ) : null}
      </>
    );
  };

  const label = (item: StreamToolCallItem) => {
    const kind = inferToolKind(item);
    const title = formatToolVerbAndSummary(item, kind, language);
    const fetch = nativeWebFetch(item);
    const file =
      (kind === 'edit' || toolIdentifier(item.name) === 'read') &&
      item.target &&
      (item.target.includes('/') ||
        item.target.includes('\\') ||
        /\.\w+$/.test(item.target));
    return (
      <>
        <span
          className="code-tool-label"
          data-failed={(item.state === 'failed' && !fetch) || undefined}
        >
          <ClaudeShimmerText text={title.verb} active={item.state === 'busy'} />
        </span>
        {file ? (
          <>
            <EditFileSummary
              path={item.target!}
              added={item.addedLines || undefined}
              removed={item.removedLines || undefined}
            />
            {toolIdentifier(item.name) === 'read' &&
            item.fileRead &&
            !item.fileRead.imageUrl &&
            item.fileRead.endLine &&
            (item.fileRead.firstLine > 1 ||
              item.fileRead.endLine > item.fileRead.firstLine) ? (
              <span
                className="code-tool-line-range"
                data-testid="read-line-range"
              >
                ({item.fileRead.firstLine}–{item.fileRead.endLine})
              </span>
            ) : null}
          </>
        ) : (
          title.summary && (
            <span
              className="code-tool-meta"
              data-primary={title.primarySummary ? 'true' : undefined}
              data-fetch-url={fetch ? true : undefined}
              title={title.summary}
            >
              <bdi>{title.summary}</bdi>
            </span>
          )
        )}
        {fetch && item.state === 'failed' && (
          <span className="code-tool-label" data-failed>
            {t(language, '失败', 'Failed')}
          </span>
        )}
        {!file &&
          (item.addedLines !== undefined ||
            item.removedLines !== undefined) && (
            <DiffStat added={item.addedLines} removed={item.removedLines} />
          )}
        {(item.state === 'blocked' || item.state === 'stopped') && (
          <span className="code-tool-meta">
            {item.state === 'blocked'
              ? t(language, '待批准', 'Blocked')
              : t(language, '已停止', 'Stopped')}
          </span>
        )}
      </>
    );
  };

  const singleHeader = (item: StreamToolCallItem) => {
    const mailHeader = parseMessageToolTrace(item, language);
    if (mailHeader) {
      return (
        <span
          className="code-tool-label code-mail-trace-trigger-label"
          data-failed={item.state === 'failed' || undefined}
        >
          <CdsIcon name="Email" size="xs" />
          <ClaudeShimmerText
            text={mailHeader.headline}
            active={item.state === 'busy'}
          />
        </span>
      );
    }
    return batchLabel &&
      inferToolKind(item) !== 'edit' &&
      !parseSkillTool(item.name, item.input, item.target) &&
      !parseToolSearchResult(
        item.name,
        item.input,
        item.output,
        item.target,
      ) ? (
      <span
        className="code-tool-label"
        data-failed={item.state === 'failed' || undefined}
      >
        <ClaudeShimmerText text={batchLabel} active={item.state === 'busy'} />
      </span>
    ) : (
      label(item)
    );
  };

  // Child session / thread launch standalone card (BF — Fig 5 & Fig 6)
  if (
    singleItem &&
    (singleItem.sessionMeta ||
      (singleItem.onSelect &&
        (toolIdentifier(singleItem.name) === 'thread_spawn' ||
          toolIdentifier(singleItem.name) === 'start_session' ||
          singleItem.kind === 'agent'))) &&
    singleItem.state !== 'failed'
  ) {
    const cardState: SessionCardState =
      singleItem.state === 'busy'
        ? 'running'
        : singleItem.state === 'pending'
          ? 'starting'
          : singleItem.state === 'blocked'
            ? 'needs_you'
            : singleItem.state === 'stopped'
              ? 'stopped'
              : 'done';
    return (
      <ClaudeSessionLaunchCard
        title={
          singleItem.sessionMeta?.title ?? singleItem.target ?? singleItem.name
        }
        caption={singleItem.sessionMeta?.caption}
        meta={singleItem.sessionMeta?.modelLabel}
        state={cardState}
        language={language}
        threadId={singleItem.sessionMeta?.threadId}
        pullRequest={singleItem.sessionMeta?.pullRequest}
        canOpen={Boolean(singleItem.onSelect)}
        onOpen={singleItem.onSelect}
        testId={triggerTestId}
      />
    );
  }

  if (singleItem && !singleItem.onSelect && !hasToolDetail(singleItem)) {
    return (
      <div className="code-tool-transcript">
        <div className="code-tool-static">{singleHeader(singleItem)}</div>
      </div>
    );
  }
  return (
    <details
      className="mp-chat-tool-group code-tool-transcript"
      data-testid="claude-tool-activity-stack"
      data-mode={isSingle ? 'single' : 'group'}
      open={groupOpen}
    >
      <summary
        className="code-tool-trigger"
        data-testid={triggerTestId ?? 'collapsed-steps-toggle'}
        aria-expanded={groupOpen}
        onClick={event => {
          event.preventDefault();
          if (singleItem?.onSelect) singleItem.onSelect();
          else setGroupOpen(v => !v);
        }}
      >
        {singleItem ? (
          singleHeader(singleItem)
        ) : (
          <>
            <ClaudeShimmerText text={combinedBatchTitle} active={hasActive} />
            {(totalAdded > 0 || totalRemoved > 0) && (
              <DiffStat
                added={totalAdded || undefined}
                removed={totalRemoved || undefined}
              />
            )}
          </>
        )}
        {activityCaret(groupOpen)}
        {!groupOpen && batchReadImages.length > 0 ? (
          <ImageHoverThumbStrip
            images={batchReadImages}
            onOpenLightbox={onOpenLightbox}
          />
        ) : null}
      </summary>
      {groupOpen &&
        (singleItem ? (
          <ClaudeStandaloneCard>
            {renderToolDetail(singleItem, true)}
            <DelegatedWork item={singleItem} language={language} />
          </ClaudeStandaloneCard>
        ) : (
          <ClaudeToolGroupFrame>
            {thinkingText && (
              <ClaudeThinkingCard
                key="thinking"
                thinkingText={thinkingText}
                isStreaming={hasActive}
                language={language}
                embedded
              />
            )}
            {cleanedItems.flatMap(item => {
              const thoughts = (
                texts: readonly string[] = [],
                position: 'before' | 'after',
              ) =>
                texts.map((thought, index) => (
                  <ClaudeThinkingCard
                    key={`${item.id}-${position}-${index}`}
                    thinkingText={thought}
                    isStreaming={false}
                    language={language}
                    embedded
                  />
                ));
              const open = Boolean(openIds[item.id]);
              const expandable = hasToolDetail(item);
              const readImgUrl = item.fileRead?.imageUrl;
              const readImgName =
                item.fileRead?.fileName ||
                item.fileRead?.path.replaceAll('\\', '/').split('/').at(-1) ||
                'image.png';
              const readImgIdx = readImgUrl
                ? Math.max(
                    0,
                    batchReadImages.findIndex(x => x.src === readImgUrl),
                  )
                : 0;
              return [
                ...thoughts(item.precedingThinking, 'before'),
                <div
                  key={item.id}
                  className="code-tool-cell"
                  data-state={item.state}
                >
                  {item.onSelect || expandable ? (
                    <button
                      type="button"
                      className="code-tool-row"
                      aria-expanded={item.onSelect ? undefined : open}
                      onClick={() =>
                        item.onSelect ? item.onSelect() : toggleItem(item.id)
                      }
                    >
                      <span className="code-tool-row-main">
                        {label(item)}
                        {activityCaret(open)}
                      </span>
                      {!open && readImgUrl ? (
                        <span
                          className="cds-read-row-thumb"
                          data-testid="read-row-mini-thumb"
                          role="button"
                          tabIndex={0}
                          aria-label={readImgName}
                          onClick={event => {
                            event.stopPropagation();
                            onOpenLightbox?.(
                              batchReadImages.length > 0
                                ? batchReadImages
                                : [
                                    {
                                      src: readImgUrl,
                                      alt: readImgName,
                                      fileName: readImgName,
                                    },
                                  ],
                              readImgIdx,
                            );
                          }}
                          onKeyDown={event => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              event.stopPropagation();
                              onOpenLightbox?.(
                                batchReadImages.length > 0
                                  ? batchReadImages
                                  : [
                                      {
                                        src: readImgUrl,
                                        alt: readImgName,
                                        fileName: readImgName,
                                      },
                                    ],
                                readImgIdx,
                              );
                            }
                          }}
                        >
                          <img
                            src={resolveApiMediaUrl(readImgUrl)}
                            alt={readImgName}
                          />
                        </span>
                      ) : null}
                    </button>
                  ) : (
                    <div className="code-tool-static">{label(item)}</div>
                  )}
                  {open && expandable && (
                    <div className="code-tool-cell-detail">
                      {renderToolDetail(item, false)}
                      <DelegatedWork item={item} language={language} />
                    </div>
                  )}
                </div>,
                ...thoughts(item.followingThinking, 'after'),
              ];
            })}
          </ClaudeToolGroupFrame>
        ))}
    </details>
  );
}

export function TurnInlineNoticeRow({
  notice,
  language,
  defaultExpanded,
  canRetry = false,
  busy = false,
  activeModelLabel,
  hasIncompletePlan = false,
  onChooseModel,
  onRetryTurn,
}: {
  readonly notice: TurnNoticeRecord;
  readonly language: StudioLang;
  readonly defaultExpanded?: boolean;
  readonly canRetry?: boolean;
  readonly busy?: boolean;
  readonly activeModelLabel?: string;
  readonly hasIncompletePlan?: boolean;
  readonly onChooseModel?: () => void;
  readonly onRetryTurn?: () => Promise<boolean> | boolean | void;
}): ReactElement {
  const isSettled = Boolean(notice.settled);
  const showWrappedCard = Boolean(canRetry && !isSettled && onRetryTurn);
  const [expanded, setExpanded] = useState(
    isSettled
      ? false
      : (defaultExpanded ??
          (notice.kind === 'usage_limit' || notice.kind === 'auth')),
  );
  const [copied, setCopied] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const hasDetails = Boolean(notice.details?.trim());
  const isLimit = notice.kind === 'usage_limit' || notice.kind === 'rate_limit';

  useEffect(() => {
    if (isSettled) {
      setExpanded(false);
    }
  }, [isSettled]);

  const handleRetry = useCallback(() => {
    if (!onRetryTurn || busy || retrying) return;
    setRetrying(true);
    void Promise.resolve(onRetryTurn()).finally(() => setRetrying(false));
  }, [onRetryTurn, busy, retrying]);

  useEffect(() => {
    if (!showWrappedCard || busy) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key !== 'Enter') return;
      const active = document.activeElement;
      if (
        event.defaultPrevented ||
        active?.closest('.mpw-input-form, dialog, [role="dialog"]')
      )
        return;
      event.preventDefault();
      handleRetry();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showWrappedCard, busy, handleRetry]);

  const noticeHeader = (
    <div className="cds-inline-notice-head">
      <span
        className={`cds-inline-notice-icon ${isLimit ? 'is-limit' : 'is-warning'}`}
        aria-hidden="true"
      >
        <CdsIcon
          name={isLimit ? 'UsageGaugeHigh' : 'Warning'}
          size="sm"
          className="cds-inline-notice-glyph"
        />
      </span>
      <span className="cds-inline-notice-label">{notice.label}</span>
    </div>
  );

  const detailsSection = hasDetails ? (
    <>
      <button
        type="button"
        className="cds-inline-notice-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(prev => !prev)}
      >
        <span>{t(language, '查看详情', 'View details')}</span>
        <span
          className={`cds-inline-notice-chevron ${expanded ? 'is-open' : ''}`}
          aria-hidden="true"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path
              d="M3 4.5L6 7.5L9 4.5"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </button>
      {expanded ? (
        <div
          className="cds-inline-notice-card"
          data-testid="turn-notice-details"
        >
          <button
            type="button"
            className="cds-inline-notice-copy"
            aria-label={t(language, '复制详情', 'Copy details')}
            title={t(language, '复制详情', 'Copy details')}
            onClick={() => {
              const payload = notice.details ?? '';
              if (!payload) return;
              void navigator.clipboard?.writeText(payload).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1600);
              });
            }}
          >
            <CdsIcon name={copied ? 'Check' : 'Copy'} size="xs" />
          </button>
          <pre className="cds-inline-notice-details">{notice.details}</pre>
        </div>
      ) : null}
    </>
  ) : null;

  if (showWrappedCard) {
    const retrySummaryText =
      notice.errorType === 'active_writer'
        ? t(
            language,
            '请重试。若原会话仍被占用，将从已保存的上下文继续。',
            'Retry to continue from saved context if the session is still in use.',
          )
        : activeModelLabel
          ? hasIncompletePlan
            ? t(
                language,
                `当前请求未完成，未完成计划进度已保留。底部已选中「${activeModelLabel}」，点击右下角即可原地重试并继续推进。`,
                `This turn paused with plan progress preserved. Ready to continue with ${activeModelLabel}.`,
              )
            : t(
                language,
                `当前请求未能完成。可先在底部切换模型，当前已选「${activeModelLabel}」，点击右下角即可原地重试。`,
                `This turn could not complete. Ready to retry in place with ${activeModelLabel}.`,
              )
          : hasIncompletePlan
            ? t(
                language,
                '当前请求未完成且计划进度已保留，切换可用模型后点击右下角重试即可继续。',
                'This turn paused with plan progress preserved. Switch models or retry to continue.',
              )
            : t(
                language,
                '切换底部模型或等待配额恢复后，点击右下角重试即可原地继续。',
                'Switch models below or retry in place once ready.',
              );

    return (
      <div
        className="claude-session-approval-wrap cds-recovery-wrap"
        data-testid="turn-retry-card"
      >
        <div className="claude-needs-input-row">
          <span className="claude-needs-input-ring" aria-hidden="true" />
          <span className="claude-needs-input-pill">
            {t(language, '等待操作', 'Needs your input')}
          </span>
        </div>
        <div
          className="claude-session-approval-card cds-recovery-card"
          data-notice-kind={notice.kind}
          data-testid="turn-inline-notice"
          role="group"
        >
          <div className="cds-recovery-card-body">
            {noticeHeader}
            {detailsSection}
            <p className="cds-inline-retry-summary">
              {notice.hint || retrySummaryText}
            </p>
          </div>
          <div className="claude-session-approval-foot">
            <button
              type="button"
              className="claude-approval-btn is-retry-white"
              data-testid="turn-retry-btn"
              disabled={busy || retrying}
              onClick={handleRetry}
            >
              <span>
                {retrying
                  ? t(language, '正在重试…', 'Retrying…')
                  : activeModelLabel
                    ? t(
                        language,
                        `重试 · ${activeModelLabel}`,
                        `Retry · ${activeModelLabel}`,
                      )
                    : t(language, '重试', 'Retry')}
              </span>
              <kbd className="claude-approval-kbd" aria-hidden="true">
                Ctrl ↵
              </kbd>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="cds-inline-notice-row"
      data-notice-kind={notice.kind}
      data-settled={isSettled ? 'true' : undefined}
      data-testid="turn-inline-notice"
      role="status"
    >
      {noticeHeader}
      {onChooseModel && !isSettled && (
        <button
          type="button"
          className="cds-inline-notice-toggle"
          data-testid="notice-choose-model"
          disabled={busy}
          onClick={onChooseModel}
        >
          {t(language, '切换模型', 'Switch model')}{' '}
          <CdsIcon name="CaretDown" size="xs" />
        </button>
      )}
      {detailsSection}
    </div>
  );
}

export function ClaudeInterruptedNotice({
  language,
  label,
}: {
  readonly language: StudioLang;
  readonly label?: string;
}): ReactElement {
  return (
    <TurnInlineNoticeRow
      language={language}
      notice={{
        kind: 'interrupted',
        label: label ?? t(language, '会话已中断', 'Session was interrupted'),
      }}
    />
  );
}

export function TurnActivityBlocks({
  activity,
  items,
  summary,
  thinking = false,
  language,
  triggerTestId,
  onOpenLightbox,
}: {
  activity?: readonly ConversationActivity[];
  items: readonly StreamToolCallItem[];
  summary?: string;
  thinking?: boolean;
  language: StudioLang;
  triggerTestId?: string;
  onOpenLightbox?: (
    images: readonly LightboxImageItem[],
    index: number,
  ) => void;
}) {
  const view = useTranscriptView();
  const blocks = toolBlocks(items, activity, summary, true);
  return (
    <>
      {blocks.map((block, i) =>
        block.kind === 'tools' ? (
          <ClaudeToolActivityStack
            key={block.items[0]!.id}
            items={block.items}
            language={language}
            defaultExpanded={view === 'verbose'}
            triggerTestId={triggerTestId}
            batchLabel={block.label}
            onOpenLightbox={onOpenLightbox}
          />
        ) : block.kind === 'artifact' ? (
          <ArtifactReferenceCard key={block.id} receipt={block.item.artifact} />
        ) : block.kind === 'summary' ? (
          <ClaudeThinkingCard
            key={block.id}
            thinkingText={block.text}
            isStreaming={thinking && i === blocks.length - 1}
            language={language}
          />
        ) : (
          <MpMarkdown
            key={block.id}
            text={block.text}
            className="mp-chat-agent-body"
          />
        ),
      )}
    </>
  );
}

/* -------------- Native Live Turn Status (Spark + Shimmer) --------------- */

export function ClaudeLiveTurnFooter({
  label,
  activity = 'default',
  elapsedSec,
  runningTasksCount = 0,
  isCompacting = false,
  language,
  onOpenTasks,
}: {
  readonly label: string;
  readonly elapsedSec: number;
  readonly activity?: WorkingMarkActivity;
  readonly runningTasksCount?: number;
  readonly isCompacting?: boolean;
  readonly language: StudioLang;
  readonly onOpenTasks?: () => void;
}): ReactElement {
  const normalizedSec = Math.max(0, Math.floor(elapsedSec));
  const showElapsed = normalizedSec >= 3;

  return (
    <>
      {isCompacting ? (
        <div className="cds-compaction-banner" role="status">
          <span className="cds-stream-shimmer-line">
            <ClaudeShimmerText
              text={t(language, '正在压缩会话上下文…', 'Compacting session…')}
              active
            />
          </span>
        </div>
      ) : null}
      <div
        className="mp-chat-turn-status"
        role="status"
        aria-label={label}
        data-thinking="true"
        data-has-tasks={runningTasksCount > 0 ? 'true' : undefined}
      >
        <ClaudeWorkingMark
          activity={activity === 'think' ? 'think' : 'default'}
          state={activity === 'blocked' ? 'blocked' : 'working'}
          className="claude-working-mark"
        />
        <span className="mp-chat-turn-status-copy">
          <ClaudeShimmerText
            className="claude-live-status-label"
            text={label}
          />
          {showElapsed && (
            <span className="claude-live-status-elapsed" aria-hidden="true">
              {formatTurnElapsed(normalizedSec, language)}
            </span>
          )}
          {runningTasksCount > 0 ? (
            <button
              type="button"
              className="mp-chat-turn-status-tasks"
              onClick={onOpenTasks}
            >
              {t(
                language,
                `${runningTasksCount} 个后台任务`,
                `${runningTasksCount} background ${runningTasksCount === 1 ? 'task' : 'tasks'}`,
              )}
            </button>
          ) : null}
        </span>
      </div>
    </>
  );
}

export function ClaudeJumpToLatestButton({
  visible,
  isStreaming,
  onClick,
  language,
}: {
  readonly visible: boolean;
  readonly isStreaming: boolean;
  readonly onClick: () => void;
  readonly language: StudioLang;
}): ReactElement | null {
  const showMark = visible && isStreaming;
  const [retained, setRetained] = useState(showMark);
  useEffect(() => {
    if (showMark) {
      setRetained(true);
      return;
    }
    if (!retained) return;
    const timer = window.setTimeout(() => setRetained(false), 200);
    return () => window.clearTimeout(timer);
  }, [showMark, retained]);

  return (
    <button
      type="button"
      className="claude-jump-to-latest"
      data-testid="jump-to-latest"
      data-visible={visible}
      data-streaming={isStreaming}
      inert={!visible}
      aria-hidden={!visible}
      aria-label={t(language, '滚动到底部', 'Scroll to bottom')}
      onClick={onClick}
      onMouseDown={event => {
        if (
          event.currentTarget.ownerDocument.activeElement?.matches(
            'input, textarea, [contenteditable=true]',
          )
        ) {
          event.preventDefault();
        }
      }}
    >
      <CdsIcon name="ArrowDown" size="md" className="claude-jump-arrow" />
      {(showMark || retained) && (
        <ClaudeWorkingMark
          standalone
          className="claude-working-mark claude-jump-mark"
        />
      )}
    </button>
  );
}

export interface IncomingMailReceiptCardItem {
  readonly id?: string;
  readonly fromHandle?: string;
  readonly senderName?: string;
  readonly subject?: string;
  readonly type?: string;
  readonly outcome?: 'succeeded' | 'failed';
  readonly body: string;
  readonly threadId?: string;
}

function mailPreviewPlainLine(body: string): string {
  const lines = body.split(/\r?\n/);
  let inFence = false;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;
    const plain = trimmed
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .trim();
    if (plain) return plain.slice(0, 160);
  }
  return '';
}

export function IncomingMailReceiptCard({
  receipts,
  createdAt,
  language,
  liveThreads = [],
  onOpenLiveThread,
}: {
  readonly receipts: readonly IncomingMailReceiptCardItem[];
  readonly createdAt?: string;
  readonly language: StudioLang;
  readonly liveThreads?: readonly UnifiedThreadProjection[];
  readonly onOpenLiveThread?: (thread: UnifiedThreadProjection) => void;
}): ReactElement | null {
  const [expanded, setExpanded] = useState(false);
  const [expandedItems, setExpandedItems] = useState<Record<number, boolean>>(
    {},
  );
  if (receipts.length === 0) return null;

  const isMulti = receipts.length > 1;
  const first = receipts[0]!;
  const hasFailed = receipts.some(r => r.outcome === 'failed');
  const firstPreview = mailPreviewPlainLine(first.body);
  const firstTitle =
    first.subject?.trim() ||
    first.senderName?.trim() ||
    t(language, '线程回执', 'Thread update');
  const timeText = (() => {
    if (!createdAt) return '';
    const ts = Date.parse(createdAt);
    if (!Number.isFinite(ts)) return '';
    return new Date(ts).toLocaleTimeString(
      language === 'en' ? 'en-US' : 'zh-CN',
      {hour: '2-digit', minute: '2-digit', hour12: language === 'en'},
    );
  })();

  const findThread = (threadId?: string) =>
    threadId ? liveThreads.find(th => th.threadId === threadId) : undefined;

  return (
    <div
      className={`code-incoming-mail-card${expanded ? ' is-open' : ''}${hasFailed ? ' is-failed' : ''}`}
      data-testid="incoming-mail-receipt-card"
      data-count={receipts.length}
    >
      <button
        type="button"
        className="code-incoming-mail-head"
        aria-expanded={expanded}
        onClick={() => setExpanded(v => !v)}
      >
        <span className="code-incoming-mail-icon" aria-hidden="true">
          <Mail size={13} />
        </span>
        <span
          className="code-incoming-mail-dot"
          data-tone={hasFailed ? 'error' : 'done'}
          aria-hidden="true"
        />
        <span className="code-incoming-mail-lead">
          {isMulti
            ? t(
                language,
                `收到 ${receipts.length} 条线程回执`,
                `${receipts.length} thread updates`,
              )
            : firstTitle}
        </span>
        {firstPreview ? (
          <span className="code-incoming-mail-preview">{firstPreview}</span>
        ) : null}
        {timeText ? (
          <span className="code-incoming-mail-time">{timeText}</span>
        ) : null}
        <span className="code-incoming-mail-chev" aria-hidden="true">
          <CdsIcon name={expanded ? 'CaretDown' : 'CaretRight'} size="xs" />
        </span>
      </button>

      {expanded ? (
        <div className="code-incoming-mail-body">
          {!isMulti ? (
            <div className="code-incoming-mail-single">
              <div className="code-incoming-mail-meta">
                {first.senderName ? (
                  <span className="code-mail-trace-chip">
                    {first.senderName}
                  </span>
                ) : null}
                <span className="code-mail-trace-chip">
                  {first.outcome === 'failed'
                    ? t(language, '失败', 'Failed')
                    : t(language, '已完成', 'Done')}
                </span>
                {(() => {
                  const matched = findThread(first.threadId);
                  if (!matched || !onOpenLiveThread) return null;
                  return (
                    <button
                      type="button"
                      className="code-incoming-mail-jump"
                      onClick={() => onOpenLiveThread(matched)}
                    >
                      {t(language, '打开线程', 'Open thread')}
                    </button>
                  );
                })()}
              </div>
              {first.body ? (
                <div className="code-incoming-mail-md">
                  <MpMarkdown text={first.body} />
                </div>
              ) : null}
            </div>
          ) : (
            <div className="code-incoming-mail-list">
              {receipts.map((item, idx) => {
                const rowOpen = Boolean(expandedItems[idx]);
                const rowPreview = mailPreviewPlainLine(item.body);
                const matched = findThread(item.threadId);
                return (
                  <div
                    key={item.id ?? `${idx}-${item.subject ?? ''}`}
                    className="code-incoming-mail-item"
                  >
                    <button
                      type="button"
                      className="code-incoming-mail-subhead"
                      aria-expanded={rowOpen}
                      onClick={() =>
                        setExpandedItems(prev => ({...prev, [idx]: !rowOpen}))
                      }
                    >
                      <span
                        className="code-incoming-mail-dot"
                        data-tone={item.outcome === 'failed' ? 'error' : 'done'}
                        aria-hidden="true"
                      />
                      <span className="code-incoming-mail-sublead">
                        {item.subject || item.senderName || `#${idx + 1}`}
                      </span>
                      {rowPreview ? (
                        <span className="code-incoming-mail-preview">
                          {rowPreview}
                        </span>
                      ) : null}
                      <span
                        className="code-incoming-mail-chev"
                        aria-hidden="true"
                      >
                        <CdsIcon
                          name={rowOpen ? 'CaretDown' : 'CaretRight'}
                          size="xs"
                        />
                      </span>
                    </button>
                    {rowOpen ? (
                      <div className="code-incoming-mail-subbody">
                        {matched && onOpenLiveThread ? (
                          <button
                            type="button"
                            className="code-incoming-mail-jump"
                            onClick={() => onOpenLiveThread(matched)}
                          >
                            {t(language, '打开线程', 'Open thread')}
                          </button>
                        ) : null}
                        {item.body ? (
                          <div className="code-incoming-mail-md">
                            <MpMarkdown text={item.body} />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
