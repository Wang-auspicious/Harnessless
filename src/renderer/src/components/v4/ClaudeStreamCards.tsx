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
import type {
  ChiefToolLiveEvent,
  ChiefTurnLiveState,
  TurnNoticeRecord,
} from '../../api/v4-types.ts';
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
import type {PostAttachment} from '../../api/v4-types.ts';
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

/* --------------------- Native Thinking Disclosure ----------------------- */

export function ClaudeThinkingCard({
  thinkingText,
  isStreaming,
  language,
}: {
  readonly thinkingText: string;
  readonly isStreaming: boolean;
  readonly language: StudioLang;
}): ReactElement | null {
  const [open, setOpen] = useState(isStreaming);
  const label = isStreaming
    ? t(language, '正在思考…', 'Thinking…')
    : t(language, '思考过程', 'Thought process');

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
  const firstLine = markdown
    .split('\n')
    .map(l => l.replace(/^\*\*|\*\*$/g, '').trim())
    .find(Boolean);
  const preview =
    !open && firstLine
      ? firstLine.length > 72
        ? `${firstLine.slice(0, 72)}…`
        : firstLine
      : '';
  return (
    <div
      className="mp-chat-disclosure mp-chat-think cds-think-card"
      data-cds="TurnStatus"
      data-testid="chat-thinking-card"
      data-open={open ? 'true' : 'false'}
      data-state={isStreaming ? 'running' : 'done'}
    >
      <div
        className="mp-chat-row"
        data-expandable="true"
        onClick={() => setOpen(v => !v)}
      >
        <span className="mp-chat-title">
          <ClaudeShimmerText text={label} active={isStreaming} />
        </span>
        {preview ? (
          <span className="cds-think-preview" title={firstLine}>
            {preview}
          </span>
        ) : null}
        <button
          type="button"
          className="mp-chat-row-toggle mp-chat-think-toggle"
          aria-expanded={open}
          aria-label={label}
          onClick={e => {
            e.stopPropagation();
            setOpen(v => !v);
          }}
        >
          <span className="mp-chat-row-caret" aria-hidden="true">
            {'\ue02a'}
          </span>
        </button>
      </div>
      {open ? (
        <div className="mp-chat-body-wrap">
          <div className="mp-chat-think-viewport">
            <MpMarkdown className="mp-chat-think-body" text={markdown} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* --------- Native Tool Group + Single-Surface Expandable Rows ----------- */

export interface StreamToolCallItem extends Partial<ShellToolTrace> {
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
  readonly batchLabel?: string;
  readonly addedLines?: number;
  readonly removedLines?: number;
  readonly exitCode?: number;
  readonly truncated?: boolean;
  readonly state:
    'pending' | 'busy' | 'done' | 'failed' | 'stopped' | 'blocked';
  readonly sessionMeta?: {
    readonly title?: string;
    readonly caption?: string;
    readonly modelLabel?: string;
    readonly threadId?: string;
  };
  readonly onSelect?: () => void;
}

function inferToolKind(
  item: StreamToolCallItem,
): NonNullable<StreamToolCallItem['kind']> {
  if (item.command !== undefined) return 'bash';
  if (item.kind) return item.kind;
  const cat = inferToolCategory(item.name);
  if (cat === 'bash') return 'bash';
  if (cat === 'edit' || cat === 'write') return 'edit';
  if (cat === 'read' || cat === 'view') return 'read';
  if (cat === 'task' || cat === 'steer') return 'agent';
  if (cat === 'grep' || cat === 'glob' || cat === 'fetch' || cat === 'web')
    return 'search';
  return 'mcp';
}

// Project tools are local to Harnessless; their labels describe actions in its tool contract.
const PROJECT_TOOL_LABELS: Record<
  string,
  readonly [string, string, string, string, string, string]
> = {
  workspace_list_projects: [
    'Listing workspace projects',
    'Listed workspace projects',
    'Failed to list workspace projects',
    '正在列出工作区项目',
    '已列出工作区项目',
    '未能列出工作区项目',
  ],
  workspace_probe_repo: [
    'Inspecting repository',
    'Inspected repository',
    'Failed to inspect repository',
    '正在检查仓库',
    '已检查仓库',
    '未能检查仓库',
  ],
  thread_read_report: [
    'Reading worker report',
    'Read worker report',
    'Failed to read worker report',
    '正在读取工作回执',
    '已读取工作回执',
    '未能读取工作回执',
  ],
  thread_list_status: [
    'Checking thread status',
    'Checked thread status',
    'Failed to check thread status',
    '正在查看线程状态',
    '已查看线程状态',
    '未能查看线程状态',
  ],
  thread_fanout_subagents: [
    'Dispatching subtasks',
    'Dispatched subtasks',
    'Failed to dispatch subtasks',
    '正在派发子任务',
    '已派发子任务',
    '未能派发子任务',
  ],
  thread_spawn: [
    'Starting thread',
    'Started thread',
    'Failed to start thread',
    '正在启动子线程',
    '已启动子线程',
    '未能启动子线程',
  ],
  thread_steer: [
    'Continuing thread',
    'Continued thread',
    'Failed to continue thread',
    '正在推进工作线程',
    '继续推进了工作线程',
    '未能推进工作线程',
  ],
  note_or_adr_write: [
    'Saving note or decision',
    'Saved note or decision',
    'Failed to save note or decision',
    '正在保存笔记或决策',
    '已保存笔记或决策',
    '未能保存笔记或决策',
  ],
  note_or_adr_read: [
    'Reading note or decision',
    'Read note or decision',
    'Failed to read note or decision',
    '正在读取笔记或决策',
    '已读取笔记或决策',
    '未能读取笔记或决策',
  ],
  task_upsert: [
    'Updating task',
    'Updated task',
    'Failed to update task',
    '正在登记任务',
    '已登记任务',
    '未能登记任务',
  ],
  task_update: [
    'Updating task',
    'Updated task',
    'Failed to update task',
    '正在更新任务',
    '已更新任务',
    '未能更新任务',
  ],
  task_list: [
    'Listing tasks',
    'Listed tasks',
    'Failed to list tasks',
    '正在查看任务清单',
    '已查看任务清单',
    '未能查看任务清单',
  ],
  meeting_convene: [
    'Convening review meeting',
    'Convened review meeting',
    'Failed to convene meeting',
    '正在发起协作会诊',
    '已发起协作会诊',
    '未能发起协作会诊',
  ],
  inbox_resolve: [
    'Resolving inbox item',
    'Resolved inbox item',
    'Failed to resolve inbox item',
    '正在归档待处理项',
    '已归档待处理项',
    '未能归档待处理项',
  ],
};
const TOOL_VERBS = {
  read: ['Reading', 'Read', 'Failed to read', '正在读取', '读取了', '未能读取'],
  edit: [
    'Editing',
    'Edited',
    'Failed to edit',
    '正在编辑',
    '编辑了',
    '未能编辑',
  ],
  search: [
    'Searching',
    'Searched',
    'Failed to search',
    '正在搜索',
    '搜索了',
    '未能搜索',
  ],
  fetch: [
    'Fetching',
    'Fetched',
    'Failed to fetch',
    '正在获取',
    '获取了',
    '未能获取',
  ],
  web: [
    'Searching web',
    'Searched web',
    'Failed to search web',
    '正在搜索网页',
    '搜索了网页',
    '未能搜索网页',
  ],
  agent: [
    'Dispatching',
    'Dispatched',
    'Failed to dispatch',
    '正在派发',
    '已派发',
    '未能派发',
  ],
  mcp: ['Using', 'Used', 'Failed to use', '正在调用', '调用了', '未能调用'],
} as const;

function nativeWebFetch(item: StreamToolCallItem) {
  return readWebFetchInput(item.name, item.input);
}
function formatToolVerbAndSummary(
  item: StreamToolCallItem,
  kind: NonNullable<StreamToolCallItem['kind']>,
  language: StudioLang,
): {verb: string; summary: string; primarySummary?: boolean} {
  const skill = parseSkillTool(item.name, item.input, item.target);
  if (skill) {
    const verb =
      item.state === 'failed'
        ? t(language, '调用技能失败', 'Failed to run skill')
        : item.state === 'busy' || item.state === 'pending'
          ? t(language, '正在调用技能', 'Running skill')
          : t(language, '调用了技能', 'Ran skill');
    return {verb, summary: skill.slashName, primarySummary: true};
  }
  const toolSearch = parseToolSearchResult(
    item.name,
    item.input,
    item.output,
    item.target,
  );
  if (toolSearch) {
    const verb =
      item.state === 'failed'
        ? t(language, '加载工具失败', 'Failed to load tools')
        : item.state === 'busy' || item.state === 'pending'
          ? t(language, '正在加载工具', 'Loading tools')
          : t(language, '已加载工具', 'Loaded tools');
    return {
      verb,
      summary: toolSearch.summaryNames,
      primarySummary: true,
    };
  }
  const fetch =
    nativeWebFetch(item) ??
    parseWebFetchOutcome(
      item.name,
      item.input,
      item.output,
      item.target,
      item.state === 'failed',
    );
  if (fetch)
    return {
      verb:
        item.state === 'done'
          ? t(language, '已获取', 'Fetched')
          : t(language, '获取', 'Fetching'),
      summary: fetch.url,
      primarySummary: true,
    };
  const webSearch = parseWebSearchResult(
    item.name,
    item.input,
    item.output,
    item.target,
  );
  if (webSearch && webSearch.query) {
    return {
      verb:
        item.state === 'failed'
          ? t(language, '检索网页失败', 'Failed to search')
          : item.state === 'busy' || item.state === 'pending'
            ? t(language, '正在检索网页', 'Searching')
            : t(language, '检索了', 'Searched'),
      summary: webSearch.query,
      primarySummary: true,
    };
  }
  if (kind === 'bash') {
    const embedded = /^(?:bash|powershell|sh)\s+(.+)$/is.exec(item.name)?.[1];
    return shellTitle({...item, command: item.command ?? embedded}, language);
  }
  const id = toolIdentifier(item.name),
    category = inferToolCategory(item.name);
  const project = PROJECT_TOOL_LABELS[id];
  const vocab =
    project ??
    TOOL_VERBS[category === 'fetch' || category === 'web' ? category : kind];
  const tense =
    item.state === 'failed'
      ? 2
      : item.state === 'busy' || item.state === 'pending'
        ? 0
        : 1;
  if (
    kind === 'edit' &&
    item.fileChange?.created === true &&
    item.state === 'done'
  )
    return {verb: t(language, '创建了', 'Created'), summary: item.target ?? ''};
  const verb = vocab[(language === 'en' ? 0 : 3) + tense]!;
  const remainder = item.name.replace(/^\S+(?:\s*·\s*|\s+)/u, '').trim();
  const target =
    item.target ??
    (
      [
        'url',
        'query',
        'pattern',
        'file_path',
        'title',
        'repoId',
        'threadId',
      ] as const
    )
      .map(key => item.input?.[key])
      .find(
        (value): value is string =>
          typeof value === 'string' && Boolean(value.trim()),
      );
  if (!project && kind === 'mcp') {
    const name = item.name
      .replace(/^mcp__.*?__/i, '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .trim()
      .toLowerCase();
    if (name && name !== 'tool')
      return {
        verb: verb + ' ' + name,
        summary: target && target !== item.name ? target : '',
      };
  }
  const rawSummary =
    target && toolIdentifier(target) !== id
      ? target
      : remainder !== item.name && remainder !== '(error)'
        ? remainder
        : !project && kind === 'mcp'
          ? item.name
          : '';
  const summary = /^chief-[0-9a-f]{10,}$/i.test(rawSummary.trim())
    ? ''
    : rawSummary;
  return {verb, summary};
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
    parseSkillTool(item.name, item.input, item.target) ||
    parseToolSearchResult(item.name, item.input, item.output, item.target) ||
    parseWebFetchOutcome(item.name, item.input, item.output, item.target) ||
    parseWebSearchResult(item.name, item.input, item.output, item.target) ||
    item.truncated ||
    (typeof item.exitCode === 'number' && item.exitCode !== 0) ||
    /^(?:bash|powershell|sh)\s+\S/i.test(item.name),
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
}): ReactElement | null {
  const cleanedItems = useMemo(() => {
    const filtered = items.filter(it => toolIdentifier(it.name) !== 'protocol');
    const deduped: StreamToolCallItem[] = [];
    for (const item of filtered) {
      const prev = deduped[deduped.length - 1];
      if (
        prev &&
        toolIdentifier(prev.name) === toolIdentifier(item.name) &&
        (prev.target ?? '') === (item.target ?? '') &&
        prev.command === item.command &&
        prev.state === item.state
      ) {
        deduped[deduped.length - 1] = item;
      } else {
        deduped.push(item);
      }
    }
    return deduped;
  }, [items]);

  const hasActive = cleanedItems.some(
    i => i.state === 'busy' || i.state === 'pending',
  );
  const [groupOpen, setGroupOpen] = useState(defaultExpanded);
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

  if (cleanedItems.length === 0) return null;

  const hasPrecedingThinking = cleanedItems.some(
    it => (it.precedingThinking?.length ?? 0) > 0,
  );
  const isSingle =
    cleanedItems.length === 1 && !thinkingText && !hasPrecedingThinking;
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

  const caret = (open: boolean) => (
    <span className="code-tool-caret" aria-hidden="true" data-open={open}>
      {'\uf003'}
    </span>
  );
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

  const singleHeader = (item: StreamToolCallItem) =>
    batchLabel &&
    inferToolKind(item) !== 'edit' &&
    !parseSkillTool(item.name, item.input, item.target) &&
    !parseToolSearchResult(item.name, item.input, item.output, item.target) ? (
      <span
        className="code-tool-label"
        data-failed={item.state === 'failed' || undefined}
      >
        <ClaudeShimmerText text={batchLabel} active={item.state === 'busy'} />
      </span>
    ) : (
      label(item)
    );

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
            <ClaudeShimmerText
              text={batchLabel ?? summary.text}
              active={hasActive}
            />
            {(totalAdded > 0 || totalRemoved > 0) && (
              <DiffStat
                added={totalAdded || undefined}
                removed={totalRemoved || undefined}
              />
            )}
          </>
        )}
        {caret(groupOpen)}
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
          </ClaudeStandaloneCard>
        ) : (
          <ClaudeToolGroupFrame>
            {thinkingText && (
              <div className="code-tool-cell">
                <ClaudeThinkingCard
                  thinkingText={thinkingText}
                  isStreaming={hasActive}
                  language={language}
                />
              </div>
            )}
            {cleanedItems.map(item => {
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
              return (
                <div
                  key={item.id}
                  className="code-tool-cell"
                  data-state={item.state}
                >
                  {item.precedingThinking &&
                  item.precedingThinking.length > 0 ? (
                    <div
                      className="claude-tool-preceding-thinking"
                      data-testid="tool-preceding-thinking"
                    >
                      {item.precedingThinking.map((thought, tIdx) => (
                        <p key={tIdx} className="claude-tool-thinking-line">
                          {thought}
                        </p>
                      ))}
                    </div>
                  ) : null}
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
                        {caret(open)}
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
                    </div>
                  )}
                </div>
              );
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
  onRetryTurn,
}: {
  readonly notice: TurnNoticeRecord;
  readonly language: StudioLang;
  readonly defaultExpanded?: boolean;
  readonly canRetry?: boolean;
  readonly busy?: boolean;
  readonly activeModelLabel?: string;
  readonly hasIncompletePlan?: boolean;
  readonly onRetryTurn?: () => Promise<boolean> | boolean | void;
}): ReactElement {
  const isSettled = Boolean(notice.settled);
  const showWrappedCard = Boolean(canRetry && !isSettled && onRetryTurn);
  const [expanded, setExpanded] = useState(
    isSettled
      ? false
      : (defaultExpanded ??
          (notice.kind === 'usage_limit' ||
            notice.kind === 'model_unavailable' ||
            notice.kind === 'auth')),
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
      if (active?.closest('.mpw-input-form')) return;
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
    const retrySummaryText = activeModelLabel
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
            <p className="cds-inline-retry-summary">{retrySummaryText}</p>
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

export function ChiefTurnActivity({
  turn,
  events,
  language,
}: {
  readonly turn: ChiefTurnLiveState | null;
  readonly events: readonly ChiefToolLiveEvent[];
  readonly language: StudioLang;
}): ReactElement | null {
  if (!turn || turn.phase === 'done' || turn.phase === 'failed') return null;
  const retryText = turn.retry
    ? language === 'en'
      ? `Retrying (${turn.retry.attempt}/${turn.retry.maxRetries})`
      : `正在重试 (${turn.retry.attempt}/${turn.retry.maxRetries})`
    : null;
  const footerLabel = retryText
    ? turn.message &&
      !turn.message.includes('Retrying') &&
      !turn.message.includes('重试')
      ? `${turn.message} · ${retryText}`
      : `${language === 'en' ? 'Waiting for model' : '等待模型响应'} · ${retryText}`
    : turn.message;
  return (
    <div
      className="mp-chat-live-turn-stream"
      data-testid="chief-live-telemetry"
      key={turn.postId}
    >
      <TurnActivityBlocks
        language={language}
        activity={turn.activity}
        summary={turn.summary}
        thinking={turn.phase === 'thinking'}
        items={events
          .filter(
            ev => ev.sessionId === turn.sessionId && ev.postId === turn.postId,
          )
          .map(ev => ({
            id: ev.callId,
            name: ev.tool,
            target: ev.target,
            output:
              ev.output ??
              (ev.status === 'failed' ||
              (ev.summary !== ev.tool &&
                !ev.summary.startsWith(ev.tool + ' · '))
                ? ev.summary
                : undefined),
            state:
              ev.status === 'completed'
                ? 'done'
                : ev.status === 'failed'
                  ? 'failed'
                  : 'busy',
          }))}
      />

      {turn.responseText && (
        <MpMarkdown className="mp-chat-agent-body" text={turn.responseText} />
      )}
      <ClaudeLiveTurnFooter
        label={footerLabel}
        activity={
          turn.phase === 'stalled' || turn.phase === 'retrying'
            ? 'blocked'
            : turn.phase === 'thinking'
              ? 'think'
              : 'default'
        }
        elapsedSec={Math.round(turn.elapsedMs / 1000)}
        runningTasksCount={turn.activeWorkers}
        language={language}
      />
    </div>
  );
}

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
  const [tickSec, setTickSec] = useState(elapsedSec);
  useEffect(() => {
    setTickSec(elapsedSec);
    const id = window.setInterval(() => setTickSec(s => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [elapsedSec]);

  const showElapsed = tickSec >= 3;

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
              {formatTurnElapsed(tickSec, language)}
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
