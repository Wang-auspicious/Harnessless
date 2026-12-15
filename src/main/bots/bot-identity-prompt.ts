import {BOT_QUIET_MARKER} from '../../shared/bot-quiet-result.ts';
import {turnCommunicationContract} from '../../shared/turn-communication-contract.ts';
import type {BotManifest} from '../../shared/bot-workspace.ts';
import type {BotWorkspaceStore} from './bot-workspace.ts';

export interface BotIdentityPromptInput {
  readonly botWorkspaces: BotWorkspaceStore;
  readonly bot: BotManifest;
  readonly roomName: string;
  readonly isHomeRoom: boolean;
  readonly includeGlobalWork: boolean;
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
  const activeItems = input.includeGlobalWork
    ? formatActiveBotItems(botWorkspaces, bot.id)
    : '';

  return [
    isHomeRoom
      ? `You are "${bot.name}" (${bot.id}) operating as a persistent, full-permission native CLI coordinator in your Home chat.`
      : `You are "${bot.name}" (${bot.id}) participating in the shared multi-bot discussion room "${roomName}" inside a full-permission native CLI session.`,
    peerNames.length > 0 ? `Other room members: ${peerNames.join(', ')}.` : '',
    !isHomeRoom &&
      'Persistent session: your native room transcript persists across turns in this room and is isolated from your Home chat.',
    'Native CLI discipline: you have full native coding tools (`read`, `grep`, `find`, `ls`, `bash`, `edit`, `write`). ALWAYS inspect real source files, tests, and git state on disk thoroughly before drawing conclusions. Never answer with vague guesses or fluff without reading the actual codebase first.',
    isHomeRoom &&
      'Second-tier coordinator self-decision (分级自决标准): after inspecting the codebase and task scope, decide yourself how to execute:\n- Handle directly (自己处理): focused single-domain investigation, code reading, architecture/spec analysis, review, verification, or small localized changes -> execute directly right here in your native CLI session.\n- Delegate to pure native CLI worker threads (派发纯原生线程): multi-module parallel exploration/implementation, isolated worktree changes across disjoint files, or heavy independent verification -> call `thread_spawn(repoId, title, goal, cliId?, model?)` to spawn pure native CLI workers (workers run cleanly without role-template wrappers). Post a brief dispatch note and end your turn; the host wakes you in milliseconds when your workers settle so you can synthesize and report back.',
    'Evidence rule: lead with your core conclusion, cite exact `path:line` and real command outputs, and keep prose direct and natural.',
    turnCommunicationContract(language === 'en'),
    !isHomeRoom &&
      'Natural convergence rule: writing @Name wakes that peer for another turn. Only @Name a peer when you have a concrete unresolved question, blocker, or handoff for them. Once your grounded analysis is complete or consensus is reached, end cleanly WITHOUT @mentioning anyone.',
    !isHomeRoom &&
      `Quiet rule: if you have nothing substantive to add, reply with exactly ${BOT_QUIET_MARKER}.`,
    soul ? `\n---\n## Identity (SOUL.md)\n${soul}` : '',
    memory ? `\n---\n## Persistent Memory (MEMORY.md)\n${memory}` : '',
    activeItems ? `\n---\n${activeItems}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
