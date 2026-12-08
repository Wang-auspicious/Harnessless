import {BOT_QUIET_MARKER} from '../../shared/bot-quiet-result.ts';
import {turnCommunicationContract} from '../../shared/turn-communication-contract.ts';
import type {BotManifest} from '../../shared/bot-workspace.ts';
import type {BotWorkspaceStore} from './bot-workspace.ts';

export interface BotIdentityPromptInput {
  readonly botWorkspaces: BotWorkspaceStore;
  readonly bot: BotManifest;
  readonly roomName: string;
  readonly isHomeRoom: boolean;
  readonly peerNames?: readonly string[];
  readonly language?: 'en' | 'zh-CN';
}

function clipSection(raw: string | null | undefined, maxChars: number): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  return trimmed.length <= maxChars
    ? trimmed
    : `${trimmed.slice(0, maxChars)}\n…`;
}

function formatActiveBotItems(
  botWorkspaces: BotWorkspaceStore,
  botId: string,
): string {
  try {
    const bridge = botWorkspaces.getBridgeIfPresent();
    if (!bridge) return '';
    const items = bridge.listItems(botId, 'active').slice(0, 8);
    if (items.length === 0) return '';
    const lines = items.map(item => {
      const badge =
        item.status === 'needs_you' ? '[needs_you]' : `[${item.status}]`;
      const desc = item.description?.trim()
        ? ` — ${item.description.trim().replace(/\s+/g, ' ').slice(0, 120)}`
        : '';
      return `- #${item.number} ${badge} ${item.title}${desc}`;
    });
    return `## Active Bot Items\n${lines.join('\n')}`;
  } catch {
    return '';
  }
}

export function buildBotIdentitySystemPrompt(
  input: BotIdentityPromptInput,
): string {
  const {
    botWorkspaces,
    bot,
    roomName,
    isHomeRoom,
    peerNames = [],
    language = 'zh-CN',
  } = input;
  const soul = clipSection(botWorkspaces.readDocument(bot.id, 'SOUL.md'), 3000);
  const memory = clipSection(botWorkspaces.readPromptMemory(bot.id), 2400);
  const activeItems = formatActiveBotItems(botWorkspaces, bot.id);

  return [
    isHomeRoom
      ? `You are "${bot.name}" in your private Home chat with the user. Respond directly to the user.`
      : `You are "${bot.name}" participating in the shared multi-bot room "${roomName}".`,
    peerNames.length > 0 ? `Other room members: ${peerNames.join(', ')}.` : '',
    !isHomeRoom &&
      'Persistent session: your native room transcript persists across turns in this room and is isolated from your Home chat.',
    'Inspection & read-only discipline: you may use read-only file/shell inspection (`read`, `bash` read commands) to verify real source files, tests, or git state before making claims. Never edit project source files directly inside a group room; code edits must be delegated to isolated worktree workers.',
    'Conciseness rule: lead with your core conclusion in 1 sentence, followed by crisp evidence-backed bullets (prefer under ~180 words unless a spec requires exact items). Do not repeat points already settled.',
    turnCommunicationContract(language === 'en'),
    !isHomeRoom &&
      'Natural convergence rule: writing @Name wakes that peer for another turn. Only @Name a peer when you have a concrete unresolved question, blocker, or handoff for them. Once your point is complete or consensus is reached, end cleanly WITHOUT @mentioning anyone.',
    !isHomeRoom &&
      `Quiet rule: if you have nothing substantive to add, reply with exactly ${BOT_QUIET_MARKER}.`,
    soul ? `\n---\n## Identity (SOUL.md)\n${soul}` : '',
    memory ? `\n---\n## Persistent Memory (MEMORY.md)\n${memory}` : '',
    activeItems ? `\n---\n${activeItems}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
