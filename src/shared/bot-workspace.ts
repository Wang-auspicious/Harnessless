import type {LocalCliId} from '../engines/local-cli-discovery.ts';

/** Official CLI adapters with a restricted, host-controlled tool calling mode. */
export function supportsChiefToolCalling(
  cli: string,
): cli is 'pi' | 'claude' | 'gemini' {
  return cli === 'pi' || cli === 'claude' || cli === 'gemini';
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
export type BotKind = 'chief' | 'architect' | 'builder' | 'critic' | 'qa';
export interface BotManifest {
  id: string;
  name: string;
  templateId: string;
  kind: BotKind;
  vendorBrand: string;
  primaryCli: LocalCliId;
  fallbackCli: LocalCliId | null;
  model: string;
  maxConcurrency: number;
  status: 'enabled' | 'paused';
  createdAt: string;
  updatedAt: string;
}
export interface BotRevision {
  id: string;
  createdAt: string;
  content: string;
}
export interface BotThreadView {
  id: string;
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
