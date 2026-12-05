import type {SuperAgentAttentionItem} from '../../../../shared/twin-checkpoint-types.ts';
import type {
  InboxCategory,
  InboxItemRecord,
  MessageThreadRecord,
} from '../../../../shared/workspace-suite-types.ts';

export type UnifiedTriageFilter =
  | 'all'
  | 'pending'
  | 'unread'
  | 'done'
  | 'needs_you'
  | 'entities'
  | InboxCategory;

export interface InboxSourceContext {
  readonly liveThreads?: readonly {
    readonly id?: string;
    readonly threadId?: string;
    readonly title?: string;
    readonly repoLabel?: string | null;
    readonly workerAgent?: string | null;
    readonly botName?: string | null;
  }[];
  readonly sessions?: readonly {
    readonly id: string;
    readonly title?: string;
    readonly workspacePath?: string | null;
  }[];
  readonly language?: string;
}

const OPAQUE_ID_RE =
  /^(?:chief|repo|thread|sess|run|task|inb|decision|worker|delivery)-[0-9a-z_-]{6,}$/i;
const BARE_HASH_RE = /^[0-9a-f]{8,}$/i;

export function isOpaqueInternalId(label: string | null | undefined): boolean {
  const trimmed = (label ?? '').trim();
  if (!trimmed) return false;
  return OPAQUE_ID_RE.test(trimmed) || BARE_HASH_RE.test(trimmed);
}

export function cleanInboxTitle(rawTitle: string): string {
  const trimmed = rawTitle.trim();
  const stripped = trimmed
    .replace(
      /^(?:工作者回执|需要复核|Worker receipt|Needs review)\s*[·:：-]\s*/i,
      '',
    )
    .trim();
  return stripped || trimmed;
}

export function isRoutineWorkerReceipt(item: InboxItemRecord): boolean {
  if (item.severity === 'critical' || item.severity === 'high') return false;
  if (item.category !== 'reviews') return false;
  if (/^工作者回执\s*[·:：-]/i.test(item.title)) return true;
  if (item.id.startsWith('delivery-')) return true;
  if (
    /问候线程|只读工程复核|纯通信类任务|早上好[！!]?\s*——/.test(
      `${item.title} ${item.body}`,
    )
  ) {
    return true;
  }
  return false;
}

export function isResolvedInBotChat(item: InboxItemRecord): boolean {
  return (
    item.resolved &&
    Boolean(
      item.resolutionNote &&
      /Bot\s*主对话|Bot\s*对话|Bot\s*chat|主对话/i.test(item.resolutionNote),
    )
  );
}

export function humanizeInboxSource(
  item: Pick<InboxItemRecord, 'sourceLabel' | 'sessionId' | 'category'>,
  context?: InboxSourceContext,
): string {
  const raw = (item.sourceLabel ?? '').trim();
  const lang = context?.language?.startsWith('en') ? 'en' : 'zh';
  const matchedThread = raw
    ? context?.liveThreads?.find(th => th.id === raw || th.threadId === raw)
    : undefined;
  if (matchedThread) {
    const repo = matchedThread.repoLabel?.trim();
    if (repo && !isOpaqueInternalId(repo)) return repo;
    const worker = (matchedThread.workerAgent ?? matchedThread.botName)?.trim();
    if (worker && !isOpaqueInternalId(worker)) return worker;
    const title = matchedThread.title?.trim();
    if (title && !isOpaqueInternalId(title)) {
      return title.length > 20 ? `${title.slice(0, 19)}…` : title;
    }
  }

  if (!raw || isOpaqueInternalId(raw)) {
    const matchedSession = item.sessionId
      ? context?.sessions?.find(s => s.id === item.sessionId)
      : undefined;
    if (matchedSession) {
      const folder = matchedSession.workspacePath
        ?.trim()
        .replace(/[\\/]+$/, '')
        .split(/[\\/]/)
        .pop();
      if (folder && !isOpaqueInternalId(folder)) return folder;
      const title = matchedSession.title?.trim();
      if (title && !isOpaqueInternalId(title)) {
        return title.length > 20 ? `${title.slice(0, 19)}…` : title;
      }
    }
    if (/^chief-/i.test(raw)) {
      return lang === 'en' ? 'Orchestrator' : '编排线程';
    }
    if (item.category === 'ci_tests') {
      return lang === 'en' ? 'Checks' : '执行复核';
    }
    return lang === 'en' ? 'Worker' : '执行线程';
  }

  return raw.length > 22 ? `${raw.slice(0, 21)}…` : raw;
}

export function stripMarkdownToSummary(raw: string, maxLen = 110): string {
  if (!raw) return '';
  let text = raw.replace(/\r\n/g, '\n').trim();
  // Remove fenced code blocks
  text = text.replace(/```[\s\S]*?```/g, ' ');
  // Prefer explicit conclusion section when the body starts with a structured report header
  const conclusionMatch = text.match(
    /(?:^|[\n\s])#{1,4}\s*(?:结论|总结|Conclusion|Summary)\s*[:：]?\s*([\s\S]+)/i,
  );
  if (conclusionMatch?.[1]) {
    text = conclusionMatch[1];
  }
  // Cut off before secondary report sections or flattened markdown tables
  text = text.replace(
    /\s+#{1,4}\s*(?:复核依据|证据|交付文本|详情|Evidence|Details|Deliverable)[\s\S]*$/i,
    '',
  );
  // Drop markdown table lines / flattened pipe tables
  text = text
    .split('\n')
    .filter(
      line =>
        !/^\s*\|.*\|\s*$/.test(line) && !/\|[\s:-]*---[\s:-]*\|/.test(line),
    )
    .join(' ');
  text = text.replace(/\|[^|\n]*\|[\s:-]*---[\s\S]*$/, '');
  // Strip inline markdown formatting
  text = text
    .replace(/(?:^|\s)#{1,6}\s+/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length <= maxLen) return text;
  const sliced = text.slice(0, maxLen);
  const lastBreak = Math.max(
    sliced.lastIndexOf('。'),
    sliced.lastIndexOf('；'),
    sliced.lastIndexOf('. '),
    sliced.lastIndexOf(' '),
  );
  if (lastBreak > maxLen * 0.55) {
    return `${sliced.slice(0, lastBreak + (sliced[lastBreak] === '。' ? 1 : 0)).trim()}`;
  }
  return `${sliced.trim()}…`;
}

export function formatInboxBodyForMarkdown(raw: string): string {
  if (!raw) return '';
  const trimmed = raw.replace(/\r\n/g, '\n').trim();
  // If already multi-line markdown, keep as-is
  if (trimmed.includes('\n')) return trimmed;
  // Restore line breaks in flattened single-line markdown reports
  let formatted = trimmed
    .replace(/\s+(#{2,4}\s+)/g, '\n\n$1')
    .replace(/^(#\s+[^\n#]+?)\s+(?=#{2,4}\s+)/, '$1\n\n')
    // Split short section headings like `## 结论 正文...` into heading + paragraph
    .replace(
      /(^|\n)(#{2,4}\s+(?:结论|总结|复核依据(?:[（(][^）)]+[）)])?|交付文本(?:[（(][^）)]+[）)])?|背景|建议|风险|Conclusion|Summary|Evidence|Details))\s+(?=[^\n|])/gi,
      '$1$2\n\n',
    );

  // Reconstruct flattened pipe tables (e.g. `|A|B|C|---|---|---| |x|y|z| |a|b|c|`)
  formatted = formatted
    // Separate intro text / heading from table start
    .replace(/([^\n|])\s+(\|[^|\n]+\|[^|\n]+\|)/g, '$1\n\n$2')
    // Split separator row `|---|---|` right after header row `|A|B|C|---|`
    .replace(/(\|[^|\n]+)\|\s*((?::?-{3,}:?\|)+)/g, '$1|\n|$2')
    // Split rows separated by `| |` or `||`
    .replace(/\|\s+\|/g, '|\n|')
    .replace(/\|\|/g, '|\n|');

  // Normalize separator column count to match the preceding header row so GFM table parses reliably
  const lines = formatted.split('\n');
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1]!.trim();
    const cur = lines[i]!.trim();
    if (
      prev.startsWith('|') &&
      prev.endsWith('|') &&
      /^\|(?:\s*:?-{3,}:?\s*\|)+$/.test(cur)
    ) {
      const headerCols = prev.slice(1, -1).split('|').length;
      if (headerCols >= 2) {
        lines[i] = `|${Array(headerCols).fill('---').join('|')}|`;
      }
    }
  }
  return lines.join('\n');
}

export type UnifiedTriageItem =
  | {
      readonly kind: 'needs_you';
      readonly id: string;
      readonly title: string;
      readonly preview: string;
      readonly unread: boolean;
      readonly urgent: boolean;
      readonly timestamp: string;
      readonly sourceLabel: string;
      readonly attention: SuperAgentAttentionItem;
    }
  | {
      readonly kind: 'inbox';
      readonly id: string;
      readonly title: string;
      readonly preview: string;
      readonly unread: boolean;
      readonly urgent: boolean;
      readonly timestamp: string;
      readonly sourceLabel: string;
      readonly inbox: InboxItemRecord;
    }
  | {
      readonly kind: 'entity_thread';
      readonly id: string;
      readonly title: string;
      readonly preview: string;
      readonly unread: boolean;
      readonly urgent: boolean;
      readonly timestamp: string;
      readonly sourceLabel: string;
      readonly thread: MessageThreadRecord;
    };

export interface BuildUnifiedTriageInput {
  readonly superagentItems: readonly SuperAgentAttentionItem[];
  readonly inboxItems: readonly InboxItemRecord[];
  readonly entityThreads: readonly MessageThreadRecord[];
  readonly filter: UnifiedTriageFilter;
  readonly searchQuery?: string;
}

export interface UnifiedTriageResult {
  readonly items: readonly UnifiedTriageItem[];
  readonly totalUnreadCount: number;
  readonly counts: {
    readonly all: number;
    readonly unread: number;
    readonly needsYou: number;
    readonly entities: number;
    readonly inbox: number;
  };
}

function parseTime(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

export function buildUnifiedTriageList(
  input: BuildUnifiedTriageInput,
): UnifiedTriageResult {
  const allItems: UnifiedTriageItem[] = [];

  for (const att of input.superagentItems) {
    allItems.push({
      kind: 'needs_you',
      id: `needs:${att.id}`,
      title: att.title,
      preview: att.question || att.workflowTitle,
      unread: true,
      urgent: att.impact === 'one_way_door' || att.stage === 'person_blocked',
      timestamp: att.createdAt,
      sourceLabel: att.sourceLabel || att.workflowTitle || att.stage,
      attention: att,
    });
  }

  for (const rec of input.inboxItems) {
    allItems.push({
      kind: 'inbox',
      id: `inbox:${rec.id}`,
      title: rec.title,
      preview: rec.body,
      unread: !rec.read && !rec.resolved,
      urgent: rec.severity === 'critical' || rec.severity === 'high',
      timestamp: rec.createdAt,
      sourceLabel: rec.sourceLabel || rec.category,
      inbox: rec,
    });
  }

  for (const th of input.entityThreads) {
    allItems.push({
      kind: 'entity_thread',
      id: `entity:${th.id}`,
      title: th.title,
      preview: th.lastPreview || th.workflowLabel || th.specLabel,
      unread: th.unreadCount > 0 && th.status !== 'resolved',
      urgent: false,
      timestamp: th.updatedAt || th.createdAt,
      sourceLabel: th.channelTag || th.workflowLabel || 'Message',
      thread: th,
    });
  }

  // Sort: needs_you first (urgent -> newest), then unread -> newest
  allItems.sort((a, b) => {
    const aPriority = a.kind === 'needs_you' ? 3 : a.unread ? 2 : 1;
    const bPriority = b.kind === 'needs_you' ? 3 : b.unread ? 2 : 1;
    if (aPriority !== bPriority) return bPriority - aPriority;
    if (a.urgent !== b.urgent) return a.urgent ? -1 : 1;
    return parseTime(b.timestamp) - parseTime(a.timestamp);
  });

  const query = (input.searchQuery ?? '').trim().toLowerCase();
  const matchesQuery = (item: UnifiedTriageItem): boolean => {
    if (!query) return true;
    return (
      item.title.toLowerCase().includes(query) ||
      item.preview.toLowerCase().includes(query) ||
      item.sourceLabel.toLowerCase().includes(query)
    );
  };

  const filtered = allItems.filter(item => {
    if (!matchesQuery(item)) return false;
    switch (input.filter) {
      case 'all':
        return true;
      case 'pending':
        if (item.kind === 'needs_you') return true;
        if (item.kind === 'inbox') {
          return !item.inbox.resolved && !isRoutineWorkerReceipt(item.inbox);
        }
        return item.unread;
      case 'done':
        return item.kind === 'inbox' && item.inbox.resolved;
      case 'unread':
        return item.unread;
      case 'needs_you':
        return item.kind === 'needs_you';
      case 'entities':
        return item.kind === 'entity_thread';
      default:
        return item.kind === 'inbox' && item.inbox.category === input.filter;
    }
  });

  const needsYouCount = input.superagentItems.length;
  const unreadInbox = input.inboxItems.filter(
    i => !i.read && !i.resolved,
  ).length;
  const unreadEntities = input.entityThreads.reduce(
    (sum, th) => sum + (th.status === 'resolved' ? 0 : th.unreadCount),
    0,
  );
  const totalUnreadCount = needsYouCount + unreadInbox + unreadEntities;

  return {
    items: filtered,
    totalUnreadCount,
    counts: {
      all: allItems.length,
      unread: allItems.filter(i => i.unread).length,
      needsYou: needsYouCount,
      entities: input.entityThreads.length,
      inbox: input.inboxItems.length,
    },
  };
}
