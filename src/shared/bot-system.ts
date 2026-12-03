export const BOT_NAME_MAX_LENGTH = 64;
export const BOT_IDENTITY_MAX_LENGTH = 200;
export const BOT_MAX_MEMBERS = 200;
export const BOT_HANDED_PAIRED_WORKSPACES_MAX = 50;

export const BOT_AVATAR_FILE = 'avatar.png';
export const BOT_AVATAR_SIZE = 512;
export const MAX_BOT_AVATAR_SIZE = 2000;
export const MAX_BOT_AVATAR_BYTES = 2 * 1024 * 1024;
export const MIN_BOT_AVATAR_SOURCE_SIDE = 128;
export const MAX_BOT_AVATAR_SOURCE_BYTES = 10 * 1024 * 1024;

export const BOT_MASCOT_IDS = [
  'A1',
  'B1',
  'D1',
  'E1',
  'F1',
  'G1',
  'H1',
  'H2',
  'I1',
  'J1',
  'K2',
  'L2',
  'M1',
  'N1',
  'O1',
  'P3',
  'Q1',
  'R3',
  'S2',
  'T1',
] as const;
export type BotMascotId = (typeof BOT_MASCOT_IDS)[number];

export const RETIRED_BOT_MASCOT_IDS = ['S2'] as const;
const RETIRED_SET = new Set<string>(RETIRED_BOT_MASCOT_IDS);

export const PICKABLE_BOT_MASCOT_IDS: readonly BotMascotId[] =
  BOT_MASCOT_IDS.filter(id => !RETIRED_SET.has(id));

export const DEFAULT_BOT_AVATAR_COLOR = '#b3dbf4';

export interface BotAvatarColorSwatch {
  readonly hex: string;
  readonly labelEn: string;
  readonly labelZh: string;
}

export const BOT_AVATAR_COLORS: readonly BotAvatarColorSwatch[] = [
  {hex: '#b3dbf4', labelEn: 'Sky', labelZh: '晴空蓝'},
  {hex: '#c5e6c3', labelEn: 'Meadow', labelZh: '草木绿'},
  {hex: '#f3d9a4', labelEn: 'Sand', labelZh: '暖沙金'},
  {hex: '#f7c5be', labelEn: 'Coral', labelZh: '珊瑚粉'},
  {hex: '#d7ccf6', labelEn: 'Lavender', labelZh: '薰衣草'},
  {hex: '#c4e3e3', labelEn: 'Mint', labelZh: '薄荷青'},
  {hex: '#fce1b0', labelEn: 'Apricot', labelZh: '杏子橙'},
  {hex: '#e6cfc2', labelEn: 'Clay', labelZh: '陶土褐'},
  {hex: '#1f3349', labelEn: 'Midnight', labelZh: '深夜蓝'},
  {hex: '#35284c', labelEn: 'Plum', labelZh: '暮色紫'},
  {hex: '#233b33', labelEn: 'Forest', labelZh: '松林绿'},
] as const;

export const BOT_AVATAR_OUTFITS = [
  'tie',
  'detective',
  'hard-hat',
  'reviewer',
  'night-shift',
  'artist',
  'scientist',
  'party',
  'security',
] as const;
export type BotAvatarOutfit = (typeof BOT_AVATAR_OUTFITS)[number];

export interface BotOutfitLabel {
  readonly id: BotAvatarOutfit;
  readonly labelEn: string;
  readonly labelZh: string;
}

export const BOT_OUTFIT_LABELS: readonly BotOutfitLabel[] = [
  {id: 'tie', labelEn: 'Tie', labelZh: '领带'},
  {id: 'detective', labelEn: 'Detective', labelZh: '侦探帽'},
  {id: 'hard-hat', labelEn: 'Hard Hat', labelZh: '安全帽'},
  {id: 'reviewer', labelEn: 'Reviewer', labelZh: '审阅镜'},
  {id: 'night-shift', labelEn: 'Night Shift', labelZh: '夜班帽'},
  {id: 'artist', labelEn: 'Artist', labelZh: '画家帽'},
  {id: 'scientist', labelEn: 'Scientist', labelZh: '护目镜'},
  {id: 'party', labelEn: 'Party', labelZh: '派对帽'},
  {id: 'security', labelEn: 'Security', labelZh: '安全徽'},
] as const;

export type ParsedBotAvatar =
  | {readonly kind: 'mascot'; readonly id: BotMascotId}
  | {readonly kind: 'upload'; readonly version: string}
  | {readonly kind: 'emoji'; readonly emoji: string};

const MASCOT_SET = new Set<string>(BOT_MASCOT_IDS);
const OUTFIT_SET = new Set<string>(BOT_AVATAR_OUTFITS);

export function isBotMascotId(value: unknown): value is BotMascotId {
  return typeof value === 'string' && MASCOT_SET.has(value);
}

export function normalizeBotAvatarOutfit(
  value: unknown,
): BotAvatarOutfit | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return OUTFIT_SET.has(trimmed) ? (trimmed as BotAvatarOutfit) : null;
}

export function normalizeBotAvatarColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    return (
      '#' +
      trimmed[1] +
      trimmed[1] +
      trimmed[2] +
      trimmed[2] +
      trimmed[3] +
      trimmed[3]
    );
  }
  return null;
}

export function isDarkBotAvatarColor(hex: string | null | undefined): boolean {
  const norm = normalizeBotAvatarColor(hex) ?? DEFAULT_BOT_AVATAR_COLOR;
  const r = parseInt(norm.slice(1, 3), 16) / 255;
  const g = parseInt(norm.slice(3, 5), 16) / 255;
  const b = parseInt(norm.slice(5, 7), 16) / 255;
  const toLinear = (c: number) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  const luminance =
    0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  return luminance < 0.18;
}

export function parseBotAvatar(
  raw: string | null | undefined,
): ParsedBotAvatar | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (s.startsWith('mascot:')) {
    const id = s.slice('mascot:'.length);
    return isBotMascotId(id) ? {kind: 'mascot', id} : null;
  }
  if (s.startsWith('upload:')) {
    const version = s.slice('upload:'.length).trim();
    return version ? {kind: 'upload', version} : {kind: 'upload', version: '1'};
  }
  if (isBotMascotId(s)) {
    return {kind: 'mascot', id: s};
  }
  return {kind: 'emoji', emoji: s};
}

export function randomMascotAvatar(excludeId?: string | null): string {
  const pool = excludeId
    ? PICKABLE_BOT_MASCOT_IDS.filter(id => id !== excludeId)
    : PICKABLE_BOT_MASCOT_IDS;
  const pick =
    pool[Math.floor(Math.random() * pool.length)] ??
    PICKABLE_BOT_MASCOT_IDS[0] ??
    'A1';
  return `mascot:${pick}`;
}

export function defaultMascotForBotId(botId: string): string {
  let hash = 0;
  for (let i = 0; i < botId.length; i += 1) {
    hash = (hash * 31 + botId.charCodeAt(i)) >>> 0;
  }
  const id =
    PICKABLE_BOT_MASCOT_IDS[hash % PICKABLE_BOT_MASCOT_IDS.length] ?? 'A1';
  return `mascot:${id}`;
}

export function botInitial(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toUpperCase() : '?';
}

export type BotPermissionMode =
  'supervised' | 'standard' | 'autonomous' | 'readonly';

export const BOT_PERMISSION_MODES: readonly BotPermissionMode[] = [
  'supervised',
  'standard',
  'autonomous',
  'readonly',
];

export const BOT_ITEMS_STALE_OPTIONS = [3, 5, 7, 14, 'never'] as const;
export type BotItemsStaleSetting = (typeof BOT_ITEMS_STALE_OPTIONS)[number];

export interface BotScheduleConfig {
  enabled: boolean;
  everyMinutes: number;
  cronLabel?: string;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
  lastStatus?: 'ok' | 'idle' | 'paused' | 'error';
  lastSummary?: string | null;
}

export type BotTemplateCategory =
  | 'harnessless'
  | 'coding'
  | 'releases'
  | 'support'
  | 'planning'
  | 'ops'
  | 'personal';

export interface BotSkillCatalogEntry {
  readonly id: string;
  readonly labelEn: string;
  readonly labelZh: string;
  readonly summaryEn: string;
  readonly summaryZh: string;
  readonly content: string;
}

export const BOT_STARTER_LINE =
  'A specialist role ready to coordinate threads and own deliverables.';

export function starterSoul(name: string, purpose?: string): string {
  const headline = (purpose || BOT_STARTER_LINE).trim();
  return [
    `# ${name.trim() || 'Specialist Bot'}`,
    '',
    headline,
    '',
    '## Role & Judgment Principles',
    '- Own clear deliverables through multi-thread execution, verification, and handoff.',
    '- Escalate ambiguous tradeoffs early with concrete options and a clear recommendation.',
    '- Separate evidence from speculation: cite exact file paths, commits, test outputs, and command logs.',
    '- Respect runtime capability boundaries; editing markdown instructions never grants extra tools or permissions.',
    '',
  ].join('\n');
}

export function soulDescription(soulMarkdown: string): string {
  const lines = soulMarkdown.split(/\r?\n/);
  let current: string[] = [];
  const paragraphs: string[] = [];
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (current.length > 0) {
        paragraphs.push(current.join(' '));
        current = [];
      }
      continue;
    }
    if (
      trimmed.startsWith('#') ||
      trimmed.startsWith('>') ||
      trimmed.startsWith('```')
    ) {
      if (current.length > 0) {
        paragraphs.push(current.join(' '));
        current = [];
      }
      continue;
    }
    current.push(trimmed);
  }
  if (current.length > 0) {
    paragraphs.push(current.join(' '));
  }
  for (const p of paragraphs) {
    if (p && p !== BOT_STARTER_LINE) {
      return p;
    }
  }
  return '';
}

export function soulSpecialty(soulMarkdown: string, maxLen = 120): string {
  const desc = soulDescription(soulMarkdown);
  if (!desc) return '';
  if (desc.length <= maxLen) return desc;
  return desc.slice(0, maxLen - 1).trimEnd() + '…';
}

export function buildIdentityMarkdown(input: {
  name: string;
  roleTitle?: string;
  watches?: string;
  does?: string;
  reports?: string;
  purpose?: string;
}): string {
  const title = input.name.trim() || 'Specialist Bot';
  const lines = [
    `# ${title}`,
    '',
    input.roleTitle ? `- Role: ${input.roleTitle}` : `- Role: ${title}`,
  ];
  if (input.purpose?.trim()) {
    lines.push(`- Mission: ${input.purpose.trim()}`);
  }
  if (input.watches?.trim()) {
    lines.push(`- Watches: ${input.watches.trim()}`);
  }
  if (input.does?.trim()) {
    lines.push(`- Does: ${input.does.trim()}`);
  }
  if (input.reports?.trim()) {
    lines.push(`- Reports: ${input.reports.trim()}`);
  }
  lines.push('');
  return lines.join('\n');
}

export type BotItemStatus =
  'planned' | 'working' | 'waiting' | 'needs_you' | 'done' | 'canceled';

export type BotItemPriority = 'urgent' | 'high' | 'medium' | 'low';

export type BotItemLinkKind =
  'thread' | 'session' | 'worktree' | 'dispatch' | 'pr' | 'url' | 'file';

export interface BotItemAsk {
  readonly question: string;
  readonly options?: readonly string[];
  readonly recommended?: string;
  readonly answered?: boolean;
  readonly answerText?: string;
  readonly answeredAt?: string;
}

export interface BotItemLink {
  readonly id: string;
  readonly itemUid: string;
  readonly kind: BotItemLinkKind;
  readonly refId: string;
  readonly title: string;
  readonly href?: string;
  readonly metaJson?: string;
  readonly createdAt: string;
}

export interface BotItemEvent {
  readonly id: string;
  readonly itemUid: string;
  readonly actorKind: 'bot' | 'user' | 'chief' | 'system';
  readonly actorId: string;
  readonly actorName: string;
  readonly kind:
    | 'created'
    | 'status'
    | 'commented'
    | 'answered'
    | 'linked'
    | 'snoozed'
    | 'unsnoozed'
    | 'handed_over';
  readonly body: string;
  readonly meta?: Record<string, unknown>;
  readonly createdAt: string;
}

export interface BotItem {
  readonly uid: string;
  readonly botId: string;
  readonly number: number;
  readonly title: string;
  readonly description: string;
  readonly doneMeans: string;
  readonly status: BotItemStatus;
  readonly priority: BotItemPriority;
  readonly snoozeUntil: string | null;
  readonly ask: BotItemAsk | null;
  readonly tags: readonly string[];
  readonly links: readonly BotItemLink[];
  readonly createdBy: string;
  readonly soulRevision: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
}

export interface BotWorkBinding {
  readonly id: string;
  readonly botId: string;
  readonly source:
    'chief_thread' | 'swarm_thread' | 'session' | 'automation' | 'wait';
  readonly externalId: string;
  readonly title: string;
  readonly repoId: string;
  readonly sessionId: string;
  readonly branch: string;
  readonly worktreePath: string;
  readonly itemUid: string | null;
  readonly itemNumber: number | null;
  readonly soulRevision: string;
  readonly modelLabel: string;
  readonly status: string;
  readonly goal: string;
  readonly current: boolean;
  readonly closeReason: string | null;
  readonly handedFromBotId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BotBridgeThreadSummary {
  readonly id: string;
  readonly source: 'chief' | 'swarm' | 'session' | 'work_binding';
  readonly botId: string;
  readonly sessionId: string;
  readonly repoId: string;
  readonly repoLabel: string;
  readonly title: string;
  readonly goal: string;
  readonly status: string;
  readonly mode: string | null;
  readonly branch: string | null;
  readonly worktreePath: string;
  readonly terminalId: string | null;
  readonly modelLabel: string;
  readonly lastSummary: string;
  readonly itemUid: string | null;
  readonly itemNumber: number | null;
  readonly soulRevision: string;
  readonly activeWorkers: number | null;
  readonly contextBudgetPct: number | null;
  readonly updatedAt: string;
}

export interface BotChatSummary {
  readonly id: string;
  readonly title: string;
  readonly kind: 'home' | 'side' | 'worker';
  readonly sessionId: string;
  readonly threadId?: string;
  readonly status: string;
  readonly preview: string;
  readonly updatedAt: string;
  readonly unreadCount: number;
}

export interface BotUpNextSuggestion {
  readonly id: string;
  readonly botId: string;
  readonly title: string;
  readonly rationale: string;
  readonly suggestedGoal: string;
  readonly kind: 'dispatch' | 'review' | 'cleanup' | 'followup';
  readonly itemUid: string | null;
  readonly repoId: string | null;
  readonly dismissed: boolean;
  readonly createdAt: string;
}

export interface BotSoulProposal {
  readonly id: string;
  readonly botId: string;
  readonly proposer: 'bot' | 'chief' | 'user';
  readonly baseRevision: string;
  readonly proposedContent: string;
  readonly rationale: string;
  readonly status: 'pending' | 'approved' | 'rejected';
  readonly createdAt: string;
  readonly resolvedAt: string | null;
  readonly resolvedBy: string | null;
}

export interface BotRuntimeContextSnapshot {
  readonly botId: string;
  readonly botName: string;
  readonly vendorBrand: string;
  readonly primaryCli: string;
  readonly model: string;
  readonly permissionMode: BotPermissionMode;
  readonly soulRevision: string;
  readonly identityRevision: string;
  readonly agentsRevision: string;
  readonly memoryRevision: string;
  readonly soulDescription: string;
  readonly assembledPrompt: string;
  readonly loadedAt: string;
}

export interface BotMemoryFact {
  readonly id: string;
  readonly lineNumber: number;
  readonly text: string;
  readonly retracted: boolean;
}

export interface BotMemoryTopic {
  readonly file: string;
  readonly updatedAt: string;
  readonly bytes: number;
  readonly preview: string;
  readonly content: string;
}

export interface BotMemoryState {
  readonly botId: string;
  readonly mainRevision: string;
  readonly mainContent: string;
  readonly facts: readonly BotMemoryFact[];
  readonly topics: readonly BotMemoryTopic[];
}

export interface BotActivitySnapshot {
  readonly botId: string;
  readonly runtimeStatus: 'working' | 'waiting' | 'idle' | 'paused';
  readonly statusReason: string;
  readonly nextRunAt: string | null;
  readonly workers: readonly BotWorkBinding[];
  readonly activeThreads: readonly BotBridgeThreadSummary[];
  readonly completedThreads: readonly BotBridgeThreadSummary[];
  readonly chats: readonly BotChatSummary[];
  readonly items: readonly BotItem[];
  readonly needsYouCount: number;
  readonly inProgressCount: number;
  readonly completedCount: number;
  readonly suggestions: readonly BotUpNextSuggestion[];
  readonly pendingSoulProposal: BotSoulProposal | null;
  readonly activeSoulRevision: string;
  readonly identityRevision: string;
  readonly agentsRevision: string;
}

export interface HandOverThreadResult {
  readonly binding: BotWorkBinding;
  readonly previousBotId: string | null;
  readonly newBotId: string;
  readonly item: BotItem | null;
  readonly kickoffPrompt: string;
  readonly notified: boolean;
}
