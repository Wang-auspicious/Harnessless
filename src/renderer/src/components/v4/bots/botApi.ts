import type {CliPermissionMode} from '../../../../../shared/cli-permission-mode.ts';
import type {BotGroupTurn} from '../../../../../shared/bot-group.ts';
import {v4Fetch} from '../../../api/v4-client.ts';
import type {
  BotGroup,
  BotGroupMessage,
  BotGroupReplyMode,
  BotSidebarSummaryPayload,
} from '../../../../../shared/bot-group.ts';
import type {MasterSession} from '../../../api/v4-types.ts';
import type {DiscoveredLocalCli} from '../../../../../main/providers/local-cli-discovery.ts';
import {
  MAX_BOT_AVATAR_SOURCE_BYTES,
  MIN_BOT_AVATAR_SOURCE_SIDE,
  BOT_AVATAR_SIZE,
  normalizeBotAvatarColor,
  type BotActivitySnapshot,
  type BotAvatarOutfit,
  type BotItem,
  type BotItemAsk,
  type BotItemEvent,
  type BotItemLinkKind,
  type BotItemPriority,
  type BotItemStatus,
  type BotItemsStaleSetting,
  type BotMemoryState,
  type BotPermissionMode,
  type BotRuntimeContextSnapshot,
  type BotScheduleConfig,
  type BotSkillCatalogEntry,
  type BotSoulProposal,
  type HandOverThreadResult,
} from '../../../../../shared/bot-system.ts';
import type {BotTemplateCatalogEntry} from '../../../../../shared/bot-templates.ts';
import type {
  BotControlView,
  BotDocument,
  BotManifest,
  BotProviderRoute,
  BotRevision,
} from '../../../../../shared/bot-workspace.ts';
import type {LocalCliId} from '../../../../../main/providers/local-cli-discovery.ts';

export interface BotTemplatesResponse {
  readonly templates: Array<{
    readonly id: string;
    readonly name: string;
    readonly primaryCli: LocalCliId;
    readonly vendorBrand: string;
    readonly category: string;
    readonly catalog?: BotTemplateCatalogEntry;
  }>;
  readonly fullTemplates: readonly BotTemplateCatalogEntry[];
  readonly skills: readonly BotSkillCatalogEntry[];
}

export interface BotBridgeCounts {
  readonly items: number;
  readonly needsYou: number;
  readonly activeWork: number;
}

export interface BotListResponse {
  readonly bots: readonly BotManifest[];
  readonly bridgeCounts?: Record<string, BotBridgeCounts>;
}

export type BotStateResponse = BotControlView & {
  readonly bridgeCounts?: Record<string, BotBridgeCounts>;
};

export interface CreateBotPayload {
  readonly templateId: string;
  readonly name: string;
  readonly primaryCli: LocalCliId;
  readonly fallbackCli: LocalCliId | null;
  readonly model: string;
  readonly providerRoute?: BotProviderRoute | null;
  readonly vendorBrand: string;
  readonly maxConcurrency: number;
  readonly status?: 'enabled' | 'paused';
  readonly reportsTo?: string | null;
  readonly avatar?: string | null;
  readonly avatarColor?: string | null;
  readonly avatarOutfit?: BotAvatarOutfit | null;
  readonly purpose?: string;
  readonly watches?: string;
  readonly does?: string;
  readonly reports?: string;
  readonly permissionMode?: BotPermissionMode;
  readonly skillIds?: readonly string[];
  readonly lookAround?: BotScheduleConfig;
  readonly tidyUp?: BotScheduleConfig;
  readonly itemsStaleDays?: BotItemsStaleSetting;
  readonly whoCanAsk?: 'only_you' | 'team_and_bots';
  readonly notifications?: {
    readonly needsYou: boolean;
    readonly completed: boolean;
    readonly stale: boolean;
  };
}

export interface AvatarStateResponse {
  readonly avatar: string | null;
  readonly avatarColor: string | null;
  readonly avatarOutfit: BotAvatarOutfit | null;
  readonly avatarRevision: number;
  readonly avatarRevisionEpoch: string | null;
  readonly hasUpload: boolean;
  readonly dataUrl: string | null;
}

let cachedClisPromise: Promise<{
  readonly clis: readonly DiscoveredLocalCli[];
}> | null = null;
let cachedClisAt = 0;

export const botApi = {
  getTemplates: (): Promise<BotTemplatesResponse> =>
    v4Fetch<BotTemplatesResponse>('/api/v4/bots/templates'),

  listBots: (): Promise<BotListResponse> =>
    v4Fetch<BotListResponse>('/api/v4/bots'),

  getBot: (
    id: string,
  ): Promise<{
    readonly bot: BotManifest;
    readonly skills: readonly string[];
  }> => v4Fetch(`/api/v4/bots/${encodeURIComponent(id)}`),

  getState: (botId: string): Promise<BotStateResponse> =>
    v4Fetch<BotStateResponse>(
      `/api/v4/bots/state?botId=${encodeURIComponent(botId)}`,
    ),

  createBot: (
    payload: CreateBotPayload,
  ): Promise<{readonly bot: BotManifest}> =>
    v4Fetch<{readonly bot: BotManifest}>('/api/v4/bots', {
      method: 'POST',
      body: payload,
    }),

  updateBot: (
    id: string,
    payload: Partial<CreateBotPayload>,
  ): Promise<{readonly bot: BotManifest}> =>
    v4Fetch<{readonly bot: BotManifest}>(
      `/api/v4/bots/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: payload,
      },
    ),

  archiveBot: (id: string): Promise<{readonly archived: string}> =>
    v4Fetch<{readonly archived: string}>(
      `/api/v4/bots/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      },
    ),

  lookNow: (id: string): Promise<{readonly bot: BotManifest}> =>
    v4Fetch<{readonly bot: BotManifest}>(
      `/api/v4/bots/${encodeURIComponent(id)}/look-now`,
      {method: 'POST'},
    ),

  tidyNow: (id: string): Promise<{readonly bot: BotManifest}> =>
    v4Fetch<{readonly bot: BotManifest}>(
      `/api/v4/bots/${encodeURIComponent(id)}/tidy-now`,
      {method: 'POST'},
    ),

  controlHeartbeat: (action: 'trigger' | 'pause' | 'resume') =>
    v4Fetch<BotControlView['heartbeat']>(
      '/api/v4/bots/chief-supervisor/heartbeat',
      {
        method: 'POST',
        body: {action},
      },
    ),

  getDocument: (
    botId: string,
    file: BotDocument,
  ): Promise<{
    readonly file: BotDocument;
    readonly content: string;
    readonly revision: string;
  }> => v4Fetch(`/api/v4/bots/${encodeURIComponent(botId)}/documents/${file}`),

  saveDocument: (
    botId: string,
    file: BotDocument,
    content: string,
    expectedRevision: string,
  ): Promise<{
    readonly file: BotDocument;
    readonly content: string;
    readonly revision: string;
  }> =>
    v4Fetch(`/api/v4/bots/${encodeURIComponent(botId)}/documents/${file}`, {
      method: 'PUT',
      body: {content, expectedRevision},
    }),

  getDocumentHistory: (
    botId: string,
    file: BotDocument,
  ): Promise<{readonly versions: readonly BotRevision[]}> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/documents/${file}/history`,
    ),

  restoreDocument: (
    botId: string,
    file: BotDocument,
    versionId: string,
    expectedRevision: string,
  ): Promise<{
    readonly file: BotDocument;
    readonly content: string;
    readonly revision: string;
  }> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/documents/${file}/restore`,
      {
        method: 'POST',
        body: {versionId, expectedRevision},
      },
    ),

  searchDocuments: (
    botId: string,
    q: string,
  ): Promise<{
    readonly results: ReadonlyArray<{
      readonly file: string;
      readonly line: number;
      readonly text: string;
    }>;
  }> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/search?q=${encodeURIComponent(q)}`,
    ),

  getAvatar: (botId: string): Promise<AvatarStateResponse> =>
    v4Fetch<AvatarStateResponse>(
      `/api/v4/bots/${encodeURIComponent(botId)}/avatar`,
    ),

  uploadAvatar: (
    botId: string,
    payload: {
      readonly pngBase64: string;
      readonly avatarColor?: string | null;
      readonly expectedRevision?: number;
      readonly expectedEpoch?: string | null;
    },
  ): Promise<{readonly bot: BotManifest; readonly dataUrl: string | null}> =>
    v4Fetch(`/api/v4/bots/${encodeURIComponent(botId)}/avatar`, {
      method: 'POST',
      body: {action: 'upload', ...payload},
    }),

  revertAvatar: (
    botId: string,
  ): Promise<{readonly bot: BotManifest; readonly dataUrl: string | null}> =>
    v4Fetch(`/api/v4/bots/${encodeURIComponent(botId)}/avatar`, {
      method: 'POST',
      body: {action: 'revert'},
    }),

  clearAvatar: (
    botId: string,
  ): Promise<{readonly bot: BotManifest; readonly dataUrl: null}> =>
    v4Fetch(`/api/v4/bots/${encodeURIComponent(botId)}/avatar`, {
      method: 'POST',
      body: {action: 'clear'},
    }),

  updateAvatarStyle: (
    botId: string,
    payload: {
      readonly avatar?: string | null;
      readonly avatarColor?: string | null;
      readonly avatarOutfit?: BotAvatarOutfit | null;
    },
  ): Promise<{readonly bot: BotManifest}> =>
    v4Fetch(`/api/v4/bots/${encodeURIComponent(botId)}/avatar`, {
      method: 'POST',
      body: {action: 'update', ...payload},
    }),

  getActivity: (botId: string): Promise<BotActivitySnapshot> =>
    v4Fetch<BotActivitySnapshot>(
      `/api/v4/bots/${encodeURIComponent(botId)}/activity`,
    ),

  getRuntimeContext: (
    botId: string,
    extra?: {readonly threadId?: string; readonly extraGoal?: string},
  ): Promise<BotRuntimeContextSnapshot> =>
    v4Fetch<BotRuntimeContextSnapshot>(
      `/api/v4/bots/${encodeURIComponent(botId)}/runtime-context`,
      extra ? {method: 'POST', body: extra} : undefined,
    ),

  listSoulProposals: (
    botId: string,
  ): Promise<{readonly proposals: readonly BotSoulProposal[]}> =>
    v4Fetch(`/api/v4/bots/${encodeURIComponent(botId)}/soul/proposals`),

  proposeSoulRevision: (
    botId: string,
    proposedContent: string,
    rationale: string,
    proposer: 'bot' | 'chief' | 'user' = 'user',
  ): Promise<{readonly proposal: BotSoulProposal}> =>
    v4Fetch(`/api/v4/bots/${encodeURIComponent(botId)}/soul/propose`, {
      method: 'POST',
      body: {proposedContent, rationale, proposer},
    }),

  resolveSoulProposal: (
    botId: string,
    proposalId: string,
    action: 'approve' | 'reject',
    force = false,
  ): Promise<{
    readonly proposal: BotSoulProposal;
    readonly soulRevision?: string;
  }> =>
    v4Fetch(`/api/v4/bots/${encodeURIComponent(botId)}/soul/resolve`, {
      method: 'POST',
      body: {proposalId, action, force},
    }),

  getMemory: (botId: string): Promise<BotMemoryState> =>
    v4Fetch<BotMemoryState>(`/api/v4/bots/${encodeURIComponent(botId)}/memory`),

  addMemoryFact: (
    botId: string,
    text: string,
    expectedRevision?: string,
  ): Promise<BotMemoryState> =>
    v4Fetch<BotMemoryState>(
      `/api/v4/bots/${encodeURIComponent(botId)}/memory`,
      {
        method: 'POST',
        body: {action: 'add_fact', text, expectedRevision},
      },
    ),

  forgetMemoryFact: (
    botId: string,
    lineNumber: number,
    reason?: string,
  ): Promise<BotMemoryState> =>
    v4Fetch<BotMemoryState>(
      `/api/v4/bots/${encodeURIComponent(botId)}/memory`,
      {
        method: 'POST',
        body: {action: 'forget_fact', lineNumber, reason},
      },
    ),

  saveMemoryTopic: (
    botId: string,
    fileName: string,
    content: string,
  ): Promise<BotMemoryState> =>
    v4Fetch<BotMemoryState>(
      `/api/v4/bots/${encodeURIComponent(botId)}/memory`,
      {
        method: 'POST',
        body: {action: 'save_topic', fileName, content},
      },
    ),

  saveSkill: (
    botId: string,
    skillId: string,
    content?: string,
  ): Promise<{readonly skills: readonly string[]}> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/skills/${encodeURIComponent(skillId)}`,
      {
        method: 'PUT',
        body: {content},
      },
    ),

  removeSkill: (
    botId: string,
    skillId: string,
  ): Promise<{readonly skills: readonly string[]}> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/skills/${encodeURIComponent(skillId)}`,
      {method: 'DELETE'},
    ),

  listItems: (
    botId: string,
    status: BotItemStatus | 'active' | 'all' = 'all',
  ): Promise<{readonly items: readonly BotItem[]}> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/items?status=${encodeURIComponent(status)}`,
    ),

  createItem: (
    botId: string,
    payload: {
      readonly title: string;
      readonly description?: string;
      readonly doneMeans?: string;
      readonly status?: BotItemStatus;
      readonly priority?: BotItemPriority;
      readonly ask?: BotItemAsk | null;
      readonly tags?: readonly string[];
    },
  ): Promise<{readonly item: BotItem}> =>
    v4Fetch(`/api/v4/bots/${encodeURIComponent(botId)}/items`, {
      method: 'POST',
      body: payload,
    }),

  getItemDetail: (
    botId: string,
    uid: string,
  ): Promise<{
    readonly item: BotItem;
    readonly events: readonly BotItemEvent[];
  }> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/items/${encodeURIComponent(uid)}`,
    ),

  setItemStatus: (
    botId: string,
    uid: string,
    status: BotItemStatus,
    note?: string,
    ask?: BotItemAsk | null,
  ): Promise<{readonly item: BotItem}> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/items/${encodeURIComponent(uid)}/status`,
      {
        method: 'POST',
        body: {status, note, ask},
      },
    ),

  commentItem: (
    botId: string,
    uid: string,
    body: string,
  ): Promise<{readonly item: BotItem; readonly event: BotItemEvent}> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/items/${encodeURIComponent(uid)}/comment`,
      {
        method: 'POST',
        body: {body},
      },
    ),

  answerItem: (
    botId: string,
    uid: string,
    answerText: string,
    nextStatus: BotItemStatus = 'working',
  ): Promise<{readonly item: BotItem}> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/items/${encodeURIComponent(uid)}/answer`,
      {
        method: 'POST',
        body: {answerText, nextStatus},
      },
    ),

  snoozeItem: (
    botId: string,
    uid: string,
    until: string | null,
  ): Promise<{readonly item: BotItem}> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/items/${encodeURIComponent(uid)}/snooze`,
      {
        method: 'POST',
        body: {until},
      },
    ),

  linkItem: (
    botId: string,
    uid: string,
    kind: BotItemLinkKind,
    refId: string,
    title: string,
  ): Promise<{readonly item: BotItem}> =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/items/${encodeURIComponent(uid)}/link`,
      {
        method: 'POST',
        body: {kind, refId, title},
      },
    ),

  handOver: (
    targetBotId: string,
    payload: {
      readonly source: 'chief_thread' | 'swarm_thread' | 'session';
      readonly externalId: string;
      readonly title: string;
      readonly repoId?: string;
      readonly sessionId?: string;
      readonly branch?: string;
      readonly worktreePath?: string;
      readonly goal?: string;
      readonly itemUid?: string;
    },
  ): Promise<HandOverThreadResult> =>
    v4Fetch(`/api/v4/bots/${encodeURIComponent(targetBotId)}/handover`, {
      method: 'POST',
      body: payload,
    }),

  dispatchThread: (
    botId: string,
    payload: {
      readonly title: string;
      readonly goal: string;
      readonly repoId?: string;
      readonly sessionId?: string;
      readonly itemUid?: string;
      readonly threadKind?:
        'bot_task' | 'conversation' | 'research' | 'engineering';
    },
  ) =>
    v4Fetch<{
      readonly threadId: string;
      readonly item: BotItem | null;
    }>(`/api/v4/bots/${encodeURIComponent(botId)}/dispatch`, {
      method: 'POST',
      body: payload,
    }),

  dismissSuggestion: (botId: string, suggestionId: string) =>
    v4Fetch(
      `/api/v4/bots/${encodeURIComponent(botId)}/suggestions/${encodeURIComponent(suggestionId)}/dismiss`,
      {method: 'POST'},
    ),

  detectClis: (): Promise<{readonly clis: readonly DiscoveredLocalCli[]}> => {
    const now = Date.now();
    if (cachedClisPromise && now - cachedClisAt < 30_000) {
      return cachedClisPromise;
    }
    cachedClisAt = now;
    cachedClisPromise = v4Fetch<{readonly clis: readonly DiscoveredLocalCli[]}>(
      '/api/v4/cli/detected',
    ).catch(err => {
      cachedClisPromise = null;
      throw err;
    });
    return cachedClisPromise;
  },

  listSessions: (): Promise<{readonly sessions: readonly MasterSession[]}> =>
    v4Fetch('/api/v4/sessions'),
};

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const hue2rgb = (p: number, q: number, tVal: number) => {
    let t = tVal;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const r = Math.round(hue2rgb(p, q, h + 1 / 3) * 255);
  const g = Math.round(hue2rgb(p, q, h) * 255);
  const b = Math.round(hue2rgb(p, q, h - 1 / 3) * 255);
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/**
 * Center-crops an image File/Blob to a 512x512 square PNG and samples its
 * outer border to derive a harmonious tint swatch.
 */
export async function processUploadedAvatarImage(blob: Blob): Promise<{
  readonly pngBase64: string;
  readonly dataUrl: string;
  readonly extractedColor: string | null;
}> {
  if (blob.size > MAX_BOT_AVATAR_SOURCE_BYTES) {
    throw new Error('Image exceeds 10 MB limit.');
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file.'));
      el.src = url;
    });
    const minSide = Math.min(img.naturalWidth, img.naturalHeight);
    if (minSide < MIN_BOT_AVATAR_SOURCE_SIDE) {
      throw new Error(
        `Image must be at least ${MIN_BOT_AVATAR_SOURCE_SIDE}px on its shortest side.`,
      );
    }
    const sx = Math.floor((img.naturalWidth - minSide) / 2);
    const sy = Math.floor((img.naturalHeight - minSide) / 2);

    const canvas = document.createElement('canvas');
    canvas.width = BOT_AVATAR_SIZE;
    canvas.height = BOT_AVATAR_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');
    ctx.drawImage(
      img,
      sx,
      sy,
      minSide,
      minSide,
      0,
      0,
      BOT_AVATAR_SIZE,
      BOT_AVATAR_SIZE,
    );

    const dataUrl = canvas.toDataURL('image/png');
    const pngBase64 = dataUrl.slice('data:image/png;base64,'.length);

    // Sample outer ~10% margin pixels for a gentle tint swatch
    let extractedColor: string | null = null;
    try {
      const imgData = ctx.getImageData(
        0,
        0,
        BOT_AVATAR_SIZE,
        BOT_AVATAR_SIZE,
      ).data;
      const band = Math.max(4, Math.floor(BOT_AVATAR_SIZE * 0.1));
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let count = 0;
      const step = 8;
      for (let y = 0; y < BOT_AVATAR_SIZE; y += step) {
        for (let x = 0; x < BOT_AVATAR_SIZE; x += step) {
          if (
            x >= band &&
            x < BOT_AVATAR_SIZE - band &&
            y >= band &&
            y < BOT_AVATAR_SIZE - band
          ) {
            continue;
          }
          const idx = (y * BOT_AVATAR_SIZE + x) * 4;
          if ((imgData[idx + 3] ?? 0) < 128) continue;
          rSum += imgData[idx] ?? 0;
          gSum += imgData[idx + 1] ?? 0;
          bSum += imgData[idx + 2] ?? 0;
          count += 1;
        }
      }
      if (count > 0) {
        const [h, s, l] = rgbToHsl(rSum / count, gSum / count, bSum / count);
        const clampedS = Math.min(0.6, s);
        const clampedL = Math.max(0.35, Math.min(0.8, l));
        extractedColor = normalizeBotAvatarColor(
          hslToHex(h, clampedS, clampedL),
        );
      }
    } catch {
      extractedColor = null;
    }

    return {pngBase64, dataUrl, extractedColor};
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function openBotHomeRoom(botId: string, projectPath?: string) {
  return v4Fetch<{room: BotGroup}>(
    `/api/v4/bots/${encodeURIComponent(botId)}/home`,
    {
      method: 'POST',
      body: projectPath?.trim() ? {projectPath: projectPath.trim()} : {},
    },
  );
}

export async function getBotSidebarSummary(): Promise<BotSidebarSummaryPayload> {
  return v4Fetch<BotSidebarSummaryPayload>('/api/v4/bots/sidebar-summary');
}

export async function listBotGroups(): Promise<{
  readonly groups: readonly BotGroup[];
}> {
  return v4Fetch('/api/v4/bot-groups');
}

export async function getBotGroup(
  groupId: string,
): Promise<{readonly group: BotGroup}> {
  return v4Fetch(`/api/v4/bot-groups/${encodeURIComponent(groupId)}`);
}

export async function createBotGroup(payload: {
  readonly name: string;
  readonly memberBotIds: readonly string[];
  readonly replyMode?: BotGroupReplyMode;
  readonly projectPath?: string;
}): Promise<{readonly group: BotGroup}> {
  return v4Fetch('/api/v4/bot-groups', {
    method: 'POST',
    body: payload,
  });
}

export async function updateBotGroup(
  groupId: string,
  payload: {
    readonly revision?: number;
    readonly name?: string;
    readonly replyMode?: BotGroupReplyMode;
    readonly memberBotIds?: readonly string[];
    readonly projectPath?: string;
  },
): Promise<{readonly group: BotGroup}> {
  return v4Fetch(`/api/v4/bot-groups/${encodeURIComponent(groupId)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteBotGroup(
  groupId: string,
): Promise<{readonly deleted: string}> {
  return v4Fetch(`/api/v4/bot-groups/${encodeURIComponent(groupId)}`, {
    method: 'DELETE',
  });
}

export async function listBotGroupMessages(
  groupId: string,
  options?: {readonly threadId?: string; readonly limit?: number},
): Promise<{
  readonly group: BotGroup;
  readonly messages: readonly BotGroupMessage[];
  readonly activeTurnCount: number;
}> {
  const qs = new URLSearchParams();
  if (options?.threadId) qs.set('threadId', options.threadId);
  if (options?.limit) qs.set('limit', String(options.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return v4Fetch(
    `/api/v4/bot-groups/${encodeURIComponent(groupId)}/messages${suffix}`,
  );
}

export async function sendBotGroupMessage(
  groupId: string,
  payload: {
    readonly composerRun?: BotGroupTurn['composerRun'];
    readonly text: string;
    readonly threadId?: string;
    readonly authorName?: string;
    readonly clientMessageId?: string;
  },
): Promise<{
  readonly message: BotGroupMessage;
  readonly deduplicated: boolean;
  readonly wokenBotIds: readonly string[];
}> {
  return v4Fetch(`/api/v4/bot-groups/${encodeURIComponent(groupId)}/messages`, {
    method: 'POST',
    body: payload,
  });
}

export async function stopBotGroup(groupId: string): Promise<{
  readonly stoppedThroughSequence: number;
  readonly stoppedOperationIds: readonly string[];
}> {
  return v4Fetch(`/api/v4/bot-groups/${encodeURIComponent(groupId)}/stop`, {
    method: 'POST',
    body: {},
  });
}

export async function rewindBotGroup(
  groupId: string,
  messageId: string,
): Promise<{
  readonly removedCount: number;
  readonly removedText: string;
  readonly stoppedOperationIds: readonly string[];
}> {
  return v4Fetch(`/api/v4/bot-groups/${encodeURIComponent(groupId)}/rewind`, {
    method: 'POST',
    body: {messageId},
  });
}

export async function setBotGroupPermissionMode(
  groupId: string,
  permissionMode: CliPermissionMode,
): Promise<{
  readonly permissionMode: CliPermissionMode;
  readonly appliedLive: number;
  readonly invalidated: number;
}> {
  return v4Fetch(
    `/api/v4/bot-groups/${encodeURIComponent(groupId)}/permission-mode`,
    {
      method: 'PUT',
      body: {permissionMode},
    },
  );
}
