import type {LocalCliId} from '../main/providers/local-cli-discovery.ts';
import type {
  BotAvatarOutfit,
  BotItemsStaleSetting,
  BotPermissionMode,
  BotScheduleConfig,
  BotTemplateCategory,
} from './bot-system.ts';

export * from './bot-system.ts';

/** Official CLI adapters with a restricted, host-controlled tool calling mode. */
export function supportsChiefToolCalling(
  cli: string,
): cli is 'pi' | 'claude' | 'gemini' | 'codex' | 'agy' {
  return (
    cli === 'codex' ||
    cli === 'pi' ||
    cli === 'claude' ||
    cli === 'gemini' ||
    cli === 'agy'
  );
}

export const BOT_DOCUMENTS = [
  'SOUL.md',
  'IDENTITY.md',
  'AGENTS.md',
  'MEMORY.md',
  'HEARTBEAT.md',
  'TOOLS.md',
] as const;
export type BotDocument = (typeof BOT_DOCUMENTS)[number];
export type BotKind =
  'chief' | 'pm' | 'architect' | 'builder' | 'critic' | 'qa';
export type BotWhoCanAsk = 'only_you' | 'team_and_bots';

export interface BotNotificationSettings {
  readonly needsYou: boolean;
  readonly completed: boolean;
  readonly stale: boolean;
}

export interface BotManifest {
  id: string;
  name: string;
  templateId: string;
  kind: BotKind;
  vendorBrand: string;
  primaryCli: LocalCliId;
  fallbackCli: LocalCliId | null;
  model: string;
  thinkingLevel?: import('./v4-types.ts').ConversationRunOptions['thinkingLevel'];
  providerRoute?: BotProviderRoute | null;
  maxConcurrency: number;
  status: 'enabled' | 'paused';
  createdAt: string;
  updatedAt: string;
  category?: BotTemplateCategory;
  /** Hierarchy parent: 'user' (top human lead) or a supervising bot ID (e.g. 'chief-supervisor', 'pm-analyst'). */
  reportsTo?: string | null;
  avatar?: string | null;
  avatarColor?: string | null;
  avatarOutfit?: BotAvatarOutfit | null;
  avatarRevision?: number;
  avatarRevisionEpoch?: string | null;
  purpose?: string;
  watches?: string;
  does?: string;
  reports?: string;
  permissionMode?: BotPermissionMode;
  lookAround?: BotScheduleConfig;
  tidyUp?: BotScheduleConfig;
  itemsStaleDays?: BotItemsStaleSetting;
  skillIds?: string[];
  whoCanAsk?: BotWhoCanAsk;
  notifications?: BotNotificationSettings;
  homePath?: string;
  soulRevision?: string;
  soulSpecialty?: string;
  identityRevision?: string;
  agentsRevision?: string;
  pausedAt?: string | null;
}

export interface BotProviderRoute {
  readonly providerId: string;
  readonly keyId: string;
  readonly model: string;
  readonly thinking: 'off' | 'low' | 'high' | 'max';
}

export function botModelLabel(
  bot: Pick<BotManifest, 'primaryCli' | 'model' | 'providerRoute'>,
): string {
  if (bot.providerRoute) return `DeepSeek / ${bot.providerRoute.model}`;
  return bot.model ? `${bot.primaryCli} · ${bot.model}` : bot.primaryCli;
}
export interface BotRevision {
  id: string;
  createdAt: string;
  content: string;
}
export interface BotThreadView {
  id: string;
  botId?: string | null;
  worktreePath: string;
  terminalId: string | null;
  mode: string | null;
  sessionId: string;
  title: string;
  repo: string;
  branch: string | null;
  stage: string;
  checkpoint: string | null;
  activeWorkers: number | null;
  contextBudgetPct: number | null;
}
export interface BotMailboxMessage {
  sequence: number;
  subject: string;
  body: string;
  type: string;
  createdAt: string;
}

export interface BotControlView {
  bots: (BotManifest & {skills: number; activeThreads: number})[];
  heartbeat: {
    paused: boolean;
    lastCheckedAt: string | null;
    activeThreadCount: number;
    lastResult: string | null;
  };
  threads: BotThreadView[];
}
