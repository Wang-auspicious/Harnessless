import type {BotAvatarOutfit} from '../../../../../src/shared/bot-system.ts';
import {BOT_TEMPLATE_CATALOG} from '../../../../../src/shared/bot-templates.ts';
import type {BotManifest} from '../../../../../src/shared/bot-workspace.ts';

export interface ResolvedBotVisual {
  readonly botId: string;
  readonly nameZh: string;
  readonly nameEn: string;
  readonly avatar: string;
  readonly avatarColor: string;
  readonly avatarOutfit: BotAvatarOutfit | string | null;
}

const ROLE_ALIASES: Record<string, string> = {
  'chief': 'chief-supervisor',
  'chief-bot': 'chief-supervisor',
  'harnessless-bot': 'chief-supervisor',
  'master': 'chief-supervisor',
  'orchestrator': 'chief-supervisor',
  'pm': 'pm-analyst',
  'pm-bot': 'pm-analyst',
  'pm-analyst': 'pm-analyst',
  'agent-pm-lead': 'pm-analyst',
  'architect': 'architect-lead',
  'builder': 'core-builder',
  'coder': 'core-builder',
  'critic': 'independent-critic',
  'review-bot': 'independent-critic',
  'reviewer': 'independent-critic',
  'qa': 'qa-visual-verifier',
  'qa-bot': 'qa-visual-verifier',
  'verifier': 'qa-visual-verifier',
};

export function resolveBotVisual(
  rawId: string | null | undefined,
  liveBots?: readonly BotManifest[] | null,
): ResolvedBotVisual | null {
  if (!rawId) return null;
  const trimmed = rawId.trim();
  if (!trimmed || trimmed === 'human' || trimmed === 'user') return null;
  const canonicalId = ROLE_ALIASES[trimmed.toLowerCase()] ?? trimmed;

  if (liveBots && liveBots.length > 0) {
    const custom = liveBots.find(
      b => b.id === trimmed || b.id === canonicalId || b.templateId === canonicalId,
    );
    if (custom) {
      return {
        botId: custom.id,
        nameZh: custom.name,
        nameEn: custom.name,
        avatar: custom.avatar || 'mascot:A1',
        avatarColor: custom.avatarColor || '#1f3349',
        avatarOutfit: custom.avatarOutfit ?? null,
      };
    }
  }

  const tpl = BOT_TEMPLATE_CATALOG.find(
    entry => entry.id === trimmed || entry.id === canonicalId,
  );
  if (tpl) {
    return {
      botId: tpl.id,
      nameZh: tpl.nameZh,
      nameEn: tpl.nameEn,
      avatar: tpl.avatar,
      avatarColor: tpl.avatarColor,
      avatarOutfit: tpl.avatarOutfit,
    };
  }

  return null;
}
