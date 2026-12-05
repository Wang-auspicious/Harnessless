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
  const view = useTranscriptView();
  const [open, setOpen] = useState(true);
  const label = t(language, '思考过程', 'Thought process');

  if (view === 'normal' || !thinkingText.trim()) return null;
  // Older app-server records concatenated adjacent bold-only summary parts.
  const markdown = thinkingText
    .split('\n')
    .map(line =>
      /^(?:\*\*[^*]+\*\*){2,}$/.test(line)
        ? line.replace(/\*\*\*\*/g, '**\n\n**')
        : line,
    )
    .join('\n');
  return (
    <div
      className="mp-chat-disclosure mp-chat-think"
      data-cds="TurnStatus"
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
  readonly addedLines?: number;
  readonly removedLines?: number;
  readonly exitCode?: number;
  readonly truncated?: boolean;
  readonly state:
    'pending' | 'busy' | 'done' | 'failed' | 'stopped' | 'blocked';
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
) {
  const fetch = nativeWebFetch(item);
  if (fetch)
    return {
      verb:
        item.state === 'done'
          ? t(language, '已获取', 'Fetched')
          : t(language, '获取', 'Fetching'),
      summary: fetch.url,
    };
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
    (['url', 'query', 'file_path', 'title', 'repoId', 'threadId'] as const)
      .map(key => item.input?.[key])
      .find(
        (value): value is string =>
          typeof value === 'string' && Boolean(value.trim()),
      );
  if (!project && kind === 'mcp') {
    const name = item.name
      .replace(/^mcp__[^_]+__/, '')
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
function visibleToolInput(item: StreamToolCallItem): [string, string][] {
  return Object.entries(item.input ?? {}).flatMap(([key, value]) => {
    const text =
      typeof value === 'string'
        ? value
        : value === null || value === undefined
          ? ''
          : JSON.stringify(value);
    return text?.trim()
      ? [
          [
            key.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2'),
            text,
          ] as [string, string],
        ]
      : [];
  });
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
}: {
  readonly items: readonly StreamToolCallItem[];
  readonly language: StudioLang;
  readonly defaultExpanded?: boolean;
  readonly thinkingText?: string;
  readonly triggerTestId?: string;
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

  if (cleanedItems.length === 0) return null;

  const isSingle = cleanedItems.length === 1 && !thinkingText;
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
    const webFetch = nativeWebFetch(item);
    if (webFetch)
      return (
        <div className="code-webfetch-details">
          <p>
            {t(language, '提问：', 'Asked: ')}
            <bdi>{webFetch.prompt}</bdi>
          </p>
          {actualOutput && (
            <div className="code-tool-result" data-error={isError || undefined}>
              {actualOutput}
            </div>
          )}
        </div>
      );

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
          <div className="code-tool-details">
            {visibleToolInput(item).length > 0 && (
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
                  {visibleToolInput(item).map(([key, value]) => (
                    <div className="code-tool-field" key={key}>
                      <span>{key}</span> {value}
                    </div>
                  ))}
                </div>
              </section>
            )}
            {actualOutput && (
              <section>
                {visibleToolInput(item).length > 0 && (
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
            )}
          </div>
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
          <EditFileSummary
            path={item.target!}
            added={item.addedLines || undefined}
            removed={item.removedLines || undefined}
          />
        ) : (
          title.summary && (
            <span
              className="code-tool-meta"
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

  if (singleItem && !singleItem.onSelect && !hasToolDetail(singleItem)) {
    return (
      <div className="code-tool-transcript">
        <div className="code-tool-static">{label(singleItem)}</div>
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
          label(singleItem)
        ) : (
          <>
            <ClaudeShimmerText text={summary.text} active={hasActive} />
            {(totalAdded > 0 || totalRemoved > 0) && (
              <DiffStat
                added={totalAdded || undefined}
                removed={totalRemoved || undefined}
              />
            )}
          </>
        )}
        {caret(groupOpen)}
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
              return (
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
                      {label(item)}
                      {caret(open)}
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

export function TurnActivityBlocks({
  activity,
  items,
  summary,
  thinking = false,
  language,
  triggerTestId,
}: {
  activity?: readonly ConversationActivity[];
  items: readonly StreamToolCallItem[];
  summary?: string;
  thinking?: boolean;
  language: StudioLang;
  triggerTestId?: string;
}) {
  const view = useTranscriptView();
  const blocks = toolBlocks(items, activity, summary, view !== 'normal');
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
        label={turn.message}
        activity={
          turn.phase === 'stalled'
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

  const showElapsed = activity !== 'blocked' && tickSec >= 5;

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
