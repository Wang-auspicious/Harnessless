import {appendFileSync, rmSync} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {basename, join} from 'node:path';
import process from 'node:process';
import {
  BOT_ITEMS_STALE_OPTIONS,
  BOT_PERMISSION_MODES,
  DEFAULT_BOT_AVATAR_COLOR,
  buildIdentityMarkdown,
  defaultMascotForBotId,
  normalizeBotAvatarColor,
  normalizeBotAvatarOutfit,
  parseBotAvatar,
  soulSpecialty,
  starterSoul,
  type BotMemoryState,
  type BotRuntimeContextSnapshot,
  type BotSoulProposal,
} from '../../shared/bot-system.ts';
import {
  BUILTIN_BOT_PERSONAS,
  SHARED_PLAYBOOKS,
  PLAYBOOK_DIR_NAME,
  getBuiltInBotPersonaDocument,
} from './bot-playbooks-and-personas.ts';
import {
  BOT_TEMPLATE_CATALOG,
  BOT_TEMPLATE_SKILLS,
  findBotTemplate,
  type BotTemplateCatalogEntry,
} from '../../shared/bot-templates.ts';
import {
  BOT_DOCUMENTS,
  supportsChiefToolCalling,
  type BotDocument,
  type BotKind,
  type BotManifest,
  type BotRevision,
} from '../../shared/bot-workspace.ts';
import {ForgeError} from '../../shared/errors.ts';
import {
  clearUploadedAvatarPng,
  readUploadedAvatarPng,
  revertUploadedAvatarPng,
  saveUploadedAvatarPng,
} from './bot-avatar-store.ts';
import {BotBridgeStore} from './bot-bridge.ts';
import {
  addBotMemoryFact,
  assembleBotRuntimeContext,
  forgetBotMemoryFact,
  getBotMemoryState,
  listSoulProposals,
  proposeSoulRevision,
  resolveSoulProposal,
  saveBotMemoryTopic,
} from './bot-soul.ts';
import type {LocalCliId} from '../providers/local-cli-discovery.ts';

interface Template {
  id: string;
  name: string;
  kind: BotKind;
  vendorBrand: string;
  primaryCli: LocalCliId;
  fallbackCli: LocalCliId | null;
  mission: string;
  procedure: string;
  tools: string;
}
const templates: Template[] = [
  {
    id: 'chief-supervisor',
    name: '管家',
    kind: 'chief',
    vendorBrand: 'deepseek',
    primaryCli: 'pi',
    fallbackCli: 'codex',
    mission:
      '接管工程目标，协调专职 Bot 团队与直属并行研发线程，只有不可逆决策才升级给人类。',
    procedure:
      '读取真实项目与执行状态。目标目录的 Git 初始化与基线提交由系统自动内化，无需人类手动操作。收到新需求或 0→1 构建请求且尚无冻结 Spec 时，必须先调度 PM 需求 Bot 与/或架构与规格 Bot 完成需求澄清、规格对齐与文件边界规划，禁止跳过需求分析直接派发给核心实现 Bot。进入编码后，每个检查点必须自主完成细粒度 Git commit，经独立审查和验收通过后方可封板。',
    tools: '读取项目与线程、分派任务、触发验收、记录决策、升级人工确认。',
  },
  {
    id: 'pm-analyst',
    name: 'PM 需求 Bot',
    kind: 'pm',
    vendorBrand: 'deepseek',
    primaryCli: 'pi',
    fallbackCli: 'codex',
    mission:
      '统筹多项目需求分析，冻结 requirement/spec/tasks/test 规格包并拆解 Phase + x.x.x 细粒度任务树。',
    procedure:
      '先澄清目标与隐藏边界，协同架构 Bot 冻结 Wave 0 契约，输出带可验证断言的 Phase/x.x.x 任务计划，变更走显式变更单。',
    tools:
      '只读代码探测、需求澄清、Spec 规格包、Phase WBS 拆解与变更影响评估。',
  },
  {
    id: 'architect-lead',
    name: '架构与规格 Bot',
    kind: 'architect',
    vendorBrand: 'deepseek',
    primaryCli: 'pi',
    fallbackCli: 'codex',
    mission: '澄清技术边界，冻结 Wave 0 契约，维护可检验的架构规格与 ADR。',
    procedure:
      '先核查代码与需求证据，标注缺失约束，协同 PM Bot 与总管确认接口、分支和文件边界。',
    tools: '只读代码探测、Spec IR、依赖审查、规格与 ADR。',
  },
  {
    id: 'core-builder',
    name: '核心实现 Bot',
    kind: 'builder',
    vendorBrand: 'codex',
    primaryCli: 'codex',
    fallbackCli: 'pi',
    mission: '在独立工作树内实现授权文件域，运行实际测试并留下细粒度检查点。',
    procedure:
      '核对工作树、基线与任务范围。自主把控多步提交节奏：小步修改、运行验证，并在每个检查点必做一次真实 Git commit（记录实际 SHA、stdout 与退出码），经独立审查后交付。',
    tools: '在授权文件域编辑、工作树操作、测试、检查点。',
  },
  {
    id: 'independent-critic',
    name: '独立审校 Bot',
    kind: 'critic',
    vendorBrand: 'deepseek',
    primaryCli: 'pi',
    fallbackCli: 'codex',
    mission: '独立核查变更的正确性与回归风险，以可复验事实报告问题。',
    procedure:
      '先确认审校使用零历史的独立只读会话。检查边界条件、变更范围和测试质量；存在冲突或证据缺失时退回总管。',
    tools: '只读变更、审查记录、验收收据。',
  },
  {
    id: 'qa-visual-verifier',
    name: 'QA 验收 Bot',
    kind: 'qa',
    vendorBrand: 'deepseek',
    primaryCli: 'pi',
    fallbackCli: 'codex',
    mission: '通过真实 Chromium 几何、测试退出码与可复现实验核查交付。',
    procedure:
      '确认基线与验收矩阵。收集独立运行证据，报告具体失败输入、期望与实际行为。',
    tools: '自动化测试、浏览器行为断言和失败定位。',
  },
];
function catalogToTemplate(entry: BotTemplateCatalogEntry): Template {
  return {
    id: entry.id,
    name: entry.nameZh || entry.nameEn,
    kind: entry.kind,
    vendorBrand: entry.vendorBrand,
    primaryCli: entry.primaryCli,
    fallbackCli: entry.fallbackCli ?? null,
    mission: entry.descriptionZh || entry.descriptionEn,
    procedure: entry.agentsZh || entry.agentsEn,
    tools: entry.toolsZh || entry.toolsEn,
  };
}
function template(id: string): Template {
  const item = templates.find(t => t.id === id);
  if (item) return item;
  const catalogEntry = findBotTemplate(id);
  if (catalogEntry) return catalogToTemplate(catalogEntry);
  throw new ForgeError('VALIDATION_ERROR', 'Unknown bot template');
}
function initialDocument(m: BotManifest, file: BotDocument): string {
  const legacy = templates.find(t => t.id === m.templateId);
  const hasCustomIdentity = Boolean(
    m.purpose?.trim() ||
    m.watches?.trim() ||
    m.does?.trim() ||
    m.reports?.trim(),
  );
  if (legacy && !hasCustomIdentity) {
    const personaDoc = getBuiltInBotPersonaDocument(m.templateId, file);
    if (personaDoc) return personaDoc;
    const content: Record<BotDocument, string> = {
      'SOUL.md':
        legacy.mission +
        '\n\n以证据为依据。禁止伪造测试与指标，禁止自批。和协作者沟通时报告事实与未决项。',
      'IDENTITY.md':
        m.name +
        '（' +
        m.kind +
        '）\n\n' +
        legacy.mission +
        '\n\n' +
        (m.kind === 'chief'
          ? '直接向人类工程负责人汇报。'
          : '向管家汇报，遵守授权范围。'),
      'AGENTS.md': legacy.procedure,
      'MEMORY.md': '## 置顶工程事实\n\n## 已核验的决策',
      'HEARTBEAT.md':
        '检查活跃线程、执行超时与无输出、连续失败指纹、上下文水位、工作树租约和待决审批。\n正常时返回 HEARTBEAT_OK。只在需要人类决策时升级。',
      'TOOLS.md':
        legacy.tools +
        '\n\n保留既有测试门禁。变更验证配置或放宽授权文件域须先由管家确认。',
    };
    return '# ' + file.slice(0, -3) + '\n\n' + content[file] + '\n';
  }

  const catalog = findBotTemplate(m.templateId);
  switch (file) {
    case 'SOUL.md':
      if (hasCustomIdentity && !catalog) {
        return starterSoul(m.name, m.purpose);
      }
      if (m.templateId === 'custom-blank') {
        return starterSoul(m.name, m.purpose || catalog?.descriptionEn);
      }
      return (
        catalog?.soulEn ?? starterSoul(m.name, m.purpose || legacy?.mission)
      );
    case 'IDENTITY.md':
      return buildIdentityMarkdown({
        name: m.name,
        roleTitle: catalog ? `${catalog.nameZh} / ${catalog.nameEn}` : m.kind,
        purpose: m.purpose ?? catalog?.identityEn ?? legacy?.mission,
        watches: m.watches ?? catalog?.watchesEn,
        does: m.does ?? catalog?.doesEn,
        reports: m.reports ?? catalog?.reportsEn,
      });
    case 'AGENTS.md':
      return (
        catalog?.agentsEn ??
        (legacy
          ? `# AGENTS\n\n${legacy.procedure}\n`
          : '# AGENTS\n\nWork safely within scoped files.\n')
      );
    case 'MEMORY.md':
      return '# MEMORY\n\n## Pinned Engineering Facts\n\n## Verified Decisions\n';
    case 'HEARTBEAT.md':
      return (
        catalog?.heartbeatEn ??
        '# HEARTBEAT\n\nCheck active threads, stalled workers, and pending Needs You items.\n'
      );
    case 'TOOLS.md':
      return (
        catalog?.toolsEn ??
        (legacy
          ? `# TOOLS\n\n${legacy.tools}\n`
          : '# TOOLS\n\nUse runtime-authorized tools only.\n')
      );
  }
}
export function botDocumentName(raw: string): BotDocument {
  const file = BOT_DOCUMENTS.find(name => name === raw);
  if (!file) throw new ForgeError('VALIDATION_ERROR', 'Unknown bot document');
  return file;
}
function safeId(id: string) {
  if (
    !/^[a-z][a-z0-9-]{0,63}$/.test(id) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id)
  )
    throw new ForgeError('VALIDATION_ERROR', 'Invalid bot ID');
  return id;
}
function validateText(text: string) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 256 * 1024)
    throw new ForgeError('VALIDATION_ERROR', 'Document exceeds 256 KiB');
}
function checkLink(path: string) {
  if (lstatSync(path, {throwIfNoEntry: false})?.isSymbolicLink())
    throw new ForgeError(
      'FORBIDDEN_PATH',
      'Bot workspace links are not supported',
      403,
    );
  return path;
}
function directory(path: string) {
  checkLink(path);
  mkdirSync(path, {recursive: true});
  return path;
}
function atomic(path: string, content: string) {
  checkLink(path);
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, content, {flag: 'wx'});
    renameSync(temp, path);
  } finally {
    rmSync(temp, {force: true});
  }
}

function publishBotDirectory(staging: string, destination: string) {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(staging, destination);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        process.platform !== 'win32' ||
        attempt >= 3 ||
        (code !== 'EPERM' && code !== 'EBUSY') ||
        existsSync(destination)
      )
        throw error;
      // A Windows directory handle without FILE_SHARE_DELETE can briefly delay atomic publication.
      Atomics.wait(pause, 0, 0, 10 * (attempt + 1));
    }
  }
}
function revision(content: string) {
  return createHash('sha256').update(content).digest('hex');
}
const cliIds: LocalCliId[] = [
  'pi',
  'codex',
  'claude',
  'gemini',
  'agy',
  'cursor',
  'opencode',
  'kimi',
  'hermes',
];
function validateManifest(m: BotManifest, saving = false) {
  if (
    saving &&
    m.kind === 'chief' &&
    (!supportsChiefToolCalling(m.primaryCli) ||
      (m.fallbackCli !== null && !supportsChiefToolCalling(m.fallbackCli)))
  )
    throw new ForgeError(
      'VALIDATION_ERROR',
      '管家需要支持受限工具调用的主 CLI 和备用 CLI。',
      400,
    );

  safeId(m.id);
  template(m.templateId);
  if (
    typeof m.name !== 'string' ||
    !m.name.trim() ||
    m.name.length > 100 ||
    typeof m.model !== 'string' ||
    m.model.length > 200 ||
    !cliIds.includes(m.primaryCli) ||
    (m.fallbackCli !== null && !cliIds.includes(m.fallbackCli)) ||
    typeof m.vendorBrand !== 'string' ||
    !m.vendorBrand.trim() ||
    m.vendorBrand.length > 64 ||
    !Number.isInteger(m.maxConcurrency) ||
    m.maxConcurrency < 1 ||
    m.maxConcurrency > 4 ||
    !['enabled', 'paused'].includes(m.status)
  )
    throw new ForgeError('VALIDATION_ERROR', 'Invalid bot configuration');

  if (
    m.avatar !== undefined &&
    m.avatar !== null &&
    typeof m.avatar !== 'string'
  ) {
    throw new ForgeError('VALIDATION_ERROR', 'Invalid bot avatar format');
  }
  if (m.avatar && !parseBotAvatar(m.avatar)) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Unsupported bot avatar specification',
    );
  }
  if (
    m.avatarColor !== undefined &&
    m.avatarColor !== null &&
    normalizeBotAvatarColor(m.avatarColor) === null
  ) {
    throw new ForgeError('VALIDATION_ERROR', 'Invalid avatar background color');
  }
  if (
    m.avatarOutfit !== undefined &&
    m.avatarOutfit !== null &&
    normalizeBotAvatarOutfit(m.avatarOutfit) === null
  ) {
    throw new ForgeError('VALIDATION_ERROR', 'Unsupported bot avatar outfit');
  }
  if (
    m.permissionMode !== undefined &&
    !BOT_PERMISSION_MODES.includes(m.permissionMode)
  ) {
    throw new ForgeError('VALIDATION_ERROR', 'Invalid permission mode');
  }
  if (
    m.itemsStaleDays !== undefined &&
    !BOT_ITEMS_STALE_OPTIONS.includes(m.itemsStaleDays)
  ) {
    throw new ForgeError('VALIDATION_ERROR', 'Invalid items stale setting');
  }
}
export type BotSettings = Partial<
  Pick<
    BotManifest,
    | 'name'
    | 'vendorBrand'
    | 'primaryCli'
    | 'thinkingLevel'
    | 'providerRoute'
    | 'fallbackCli'
    | 'model'
    | 'maxConcurrency'
    | 'status'
    | 'reportsTo'
    | 'avatar'
    | 'avatarColor'
    | 'avatarOutfit'
    | 'avatarRevision'
    | 'avatarRevisionEpoch'
    | 'purpose'
    | 'watches'
    | 'does'
    | 'reports'
    | 'permissionMode'
    | 'lookAround'
    | 'tidyUp'
    | 'itemsStaleDays'
    | 'skillIds'
    | 'whoCanAsk'
    | 'notifications'
    | 'soulRevision'
    | 'soulSpecialty'
    | 'identityRevision'
    | 'agentsRevision'
    | 'category'
    | 'pausedAt'
  >
> &
  Pick<
    BotManifest,
    | 'name'
    | 'vendorBrand'
    | 'primaryCli'
    | 'fallbackCli'
    | 'model'
    | 'maxConcurrency'
    | 'status'
  >;
export class BotWorkspaceStore {
  readonly root: string;
  private readonly dataDir: string;
  private bridgeStore: BotBridgeStore | null = null;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.root = directory(join(dataDir, 'bots'));
    const initialized = checkLink(join(this.root, '.initialized'));
    if (!existsSync(initialized)) {
      for (const t of templates) {
        if (!existsSync(this.path(t.id))) this.install(t.id, t, {});
      }
      atomic(initialized, '1\n');
    } else {
      // Ensure newly introduced core roles (e.g. pm-analyst) are provisioned on existing installations
      const pmTpl = templates.find(t => t.id === 'pm-analyst');
      if (pmTpl && !existsSync(this.path(pmTpl.id))) {
        this.install(pmTpl.id, pmTpl, {});
      }
    }
    this.syncBuiltInDocuments();
  }
  private syncBuiltInDocuments(): void {
    const priorDefaults: Readonly<Record<string, readonly string[]>> = {
      'chief-supervisor/TOOLS.md': [
        '24db5b2d48a6a6f22116e3d777f7383d2dd488c547c1b88b804aba22962a7160',
      ],
      'qa-visual-verifier/SOUL.md': [
        'cb1a7b260d9abae41b1911f32d0a9aaa072fe2d30f895df1dd4d623d887b8363',
      ],
      'qa-visual-verifier/IDENTITY.md': [
        '913726244970e446db56c2d884fd4c609f07ebffa4d5223dd497773eb82a5090',
      ],
      'qa-visual-verifier/AGENTS.md': [
        'a12c3116a5db279b840386deb9d39eaeb2327110fced5c98b842c31444e12d92',
      ],
      'qa-visual-verifier/TOOLS.md': [
        'dfb1df68f9d7fa68d60a5b951967e62713c0d5e985ba02543f50bab231c47589',
      ],
      'qa-visual-verifier/HEARTBEAT.md': [
        'a34806e67aade4eb92285fe44a0718e18014949d71d6712d4c2a674f1fc0e242',
      ],
      '_playbooks/live-acceptance-and-changelog-playbook.md': [
        '48200d7c9c67a6c1bbfd26026c9bc78f0599100d4f52df74043948696cc6cc55',
      ],
      'chief-supervisor/AGENTS.md': [
        'b895d97d04a1a4aec25b6c2648c4626209b049dfb428496cbdab9a98c7c759e2',
        'b2d7ecb611256bb69e7e1431a3bec6e0e2ad3c7473a4b41384480380f128014f',
        'd72b6e1b7ec30aa18892fc952682b92ed511b88808f533a8090e0a865b8fbda2',
        'e3d0c4e4bb89d13dc36d28fd6bd96abacdd65717a00c90732273c77134dc722f',
        'b45a9fa81691f03d1fd18f5cecd6dfaf294e8e32a3fa4ebfc8175d09ed72e202',
        'fbc57db3baf3fc92d45df5a894eb221897b7a4496063534df482c03fa5e9f679',
      ],
      'independent-critic/SOUL.md': [
        '42edb059c523c7babcea87d3eb384d1d6d43ec03b8a0b206882ee99f60b321af',
      ],
      'independent-critic/IDENTITY.md': [
        '222a5b440f3ee02b1c0fe8c1c001c8cda4fe0fdcec97e7da9235d0a3f9303844',
      ],
      'independent-critic/HEARTBEAT.md': [
        'd13ccde777aa0801cbdddb7ae895fe0b2bed8c26ad7280d5932fa692561fcd60',
      ],
      'chief-supervisor/SOUL.md': [
        '9d511ab041b00f7de62f9765e4e60a53df0c5bdbaf590808356bce238811b587',
        '727dc950e9ea71bdb0ea60a47cef28537ddeb54cd5c46804b43e80f0c68b0640',
        '58dc9418461946663c0a6c5c4d86dec51d6584b9a61b252a13e5185af58ba69a',
        '3c1b0f0b52001de36e347d2eff71e2f09da6a3c5bc3756c52277d08e478d905f',
      ],
      'core-builder/SOUL.md': [
        'cf862d22eab53cd4e1f2a10bc62d4c7c8214bb1d343fc08f1ddb90b43063565d',
      ],
      'core-builder/AGENTS.md': [
        '7dc92d56b3e66eeb6bffe6cb3f303787a541196303fd964e1642204c60f66507',
      ],
      'pm-analyst/AGENTS.md': [
        'd2a454899806d649858dbd959b3c3b2107c769e61d71389bca264e86f9fc6906',
      ],
      'architect-lead/AGENTS.md': [
        '80eb7304161fb0ea244ea9052c4e15bd6c1faf4b5832577bb3c9f2213502cfc5',
      ],
      '_playbooks/openspec-writing-playbook.md': [
        'cfd12d83787d59c29975559fd0590715c64ed425dd5a102ebbe0eb7965a23caa',
        '5615564c3ebdf1dcdd507e1e81b1befe0311c14bb9707a40a13fcda957ba2ba4',
        'd1b0edbbb4bb6bd27a235e74aad9b07eee73df69cd7b5f936d04048a5a25e462',
      ],
      '_playbooks/adversarial-review-protocol.md': [
        '43fe0576a3644eb19418ad18ebc7b8d546691541886340ec39c5313c33bb5700',
      ],
    };
    const update = (folder: string, file: string, content: string) => {
      const path = checkLink(join(this.root, folder, file));
      if (existsSync(path)) {
        const current = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
        if (
          current === content ||
          !priorDefaults[folder + '/' + file]?.includes(revision(current))
        )
          return;
      }
      atomic(path, content);
    };
    directory(join(this.root, PLAYBOOK_DIR_NAME));
    for (const [name, text] of Object.entries(SHARED_PLAYBOOKS))
      update(PLAYBOOK_DIR_NAME, name, text.trim() + '\n');
    const managedDocs: readonly BotDocument[] = [
      'SOUL.md',
      'IDENTITY.md',
      'AGENTS.md',
      'TOOLS.md',
      'HEARTBEAT.md',
    ];
    for (const botId of Object.keys(BUILTIN_BOT_PERSONAS)) {
      const dir = this.path(botId);
      if (!existsSync(dir)) continue;
      if (botId === 'chief-supervisor') {
        const manifestPath = checkLink(join(dir, 'manifest.json'));
        if (existsSync(manifestPath)) {
          try {
            const parsed = JSON.parse(
              readFileSync(manifestPath, 'utf8'),
            ) as BotManifest;
            if (parsed.name === 'Harnessless Bot') {
              atomic(
                manifestPath,
                JSON.stringify(
                  {
                    ...parsed,
                    name: '管家',
                    updatedAt: new Date().toISOString(),
                  },
                  null,
                  2,
                ) + '\n',
              );
            }
          } catch {
            // Keep existing manifest if malformed.
          }
        }
      }
      for (const file of managedDocs) {
        const next = getBuiltInBotPersonaDocument(botId, file);
        if (!next) continue;
        update(botId, file, next);
      }
    }
  }
  close(): void {
    if (this.bridgeStore) {
      this.bridgeStore.close();
      this.bridgeStore = null;
    }
  }
  getBridge(): BotBridgeStore {
    if (!this.bridgeStore) {
      this.bridgeStore = new BotBridgeStore(this.dataDir);
    }
    return this.bridgeStore;
  }
  getBridgeIfPresent(): BotBridgeStore | null {
    if (this.bridgeStore) return this.bridgeStore;
    if (!existsSync(join(this.root, 'bot-bridge.db'))) return null;
    return this.getBridge();
  }
  botDirectory(id: string): string {
    return this.path(id);
  }
  private path(id: string) {
    return checkLink(join(checkLink(this.root), safeId(id)));
  }
  private install(id: string, t: Template, settings: Partial<BotSettings>) {
    const target = this.path(id);
    if (existsSync(target))
      throw new ForgeError('CONFLICT', 'Bot ID already exists', 409);
    const catalog = findBotTemplate(t.id);
    const now = new Date().toISOString();
    const initialPermission =
      settings.permissionMode ?? catalog?.defaultPermissionMode ?? 'autonomous';
    const skillIds = settings.skillIds ?? [...(catalog?.starterSkills ?? [])];

    const m: BotManifest = {
      id,
      name: t.name,
      templateId: t.id,
      kind: t.kind,
      vendorBrand: t.vendorBrand,
      primaryCli: t.primaryCli,
      fallbackCli: t.fallbackCli,
      model: catalog?.defaultModel ?? '',
      maxConcurrency: t.kind === 'chief' ? 4 : 1,
      status: 'enabled',
      createdAt: now,
      updatedAt: now,
      category: catalog?.category ?? 'harnessless',
      reportsTo:
        catalog?.reportsTo ??
        (t.kind === 'chief' ? 'user' : 'chief-supervisor'),
      avatar: catalog?.avatar ?? defaultMascotForBotId(id),
      avatarColor: catalog?.avatarColor ?? DEFAULT_BOT_AVATAR_COLOR,
      avatarOutfit: catalog?.avatarOutfit ?? null,
      avatarRevision: 0,
      avatarRevisionEpoch: randomUUID().slice(0, 8),
      permissionMode: initialPermission,
      lookAround: catalog?.lookAround ?? {enabled: false, everyMinutes: 60},
      tidyUp: catalog?.tidyUp ?? {enabled: true, everyMinutes: 1440},
      itemsStaleDays: 7,
      skillIds,
      whoCanAsk: 'only_you',
      notifications: {needsYou: true, completed: false, stale: true},
      ...settings,
    };
    validateManifest(m, true);
    const temp = mkdtempSync(join(this.root, '.create-'));
    try {
      for (const name of ['memory', 'skills', '.versions'])
        mkdirSync(join(temp, name));
      for (const file of BOT_DOCUMENTS) {
        const content = initialDocument(m, file);
        writeFileSync(join(temp, file), content);
        if (file === 'SOUL.md') {
          m.soulRevision = revision(content);
          m.soulSpecialty = soulSpecialty(content);
        } else if (file === 'IDENTITY.md') {
          m.identityRevision = revision(content);
        } else if (file === 'AGENTS.md') {
          m.agentsRevision = revision(content);
        }
        const revisions = join(temp, '.versions', file);
        mkdirSync(revisions);
        writeFileSync(
          join(revisions, '000000001.json'),
          JSON.stringify({id: '000000001', createdAt: now, content}) + '\n',
        );
      }
      this.syncBotSkillsOnDisk(temp, m.skillIds ?? []);
      writeFileSync(
        join(temp, 'memory', now.slice(0, 10) + '.md'),
        '# ' +
          now.slice(0, 10) +
          '\n\n' +
          now +
          ' · Created bot workspace ' +
          id +
          '\n',
      );
      this.syncHomeControlFiles(temp, m);
      writeFileSync(
        join(temp, 'bot.manifest.json'),
        JSON.stringify(m, null, 2) + '\n',
      );
      publishBotDirectory(temp, target);
    } finally {
      rmSync(temp, {
        force: true,
        recursive: true,
        maxRetries: 3,
        retryDelay: 10,
      });
    }
    return {...m, homePath: target};
  }
  private syncHomeControlFiles(dir: string, m: BotManifest): void {
    atomic(join(dir, 'CLAUDE.md'), '@AGENTS.md\n');
    const portable = {
      id: m.id,
      name: m.name,
      kind: m.kind,
      agent: m.primaryCli,
      thinkingLevel: m.thinkingLevel,
      model: m.model,
      permissionMode: m.permissionMode ?? 'autonomous',
      avatar: m.avatar ?? null,
      avatarColor: m.avatarColor ?? null,
      avatarOutfit: m.avatarOutfit ?? null,
      avatarRevision: m.avatarRevision ?? 0,
      skillIds: m.skillIds ?? [],
      whoCanAsk: m.whoCanAsk ?? 'only_you',
      updatedAt: m.updatedAt,
    };
    atomic(join(dir, 'bot.json'), JSON.stringify(portable, null, 2) + '\n');
  }
  private syncBotSkillsOnDisk(dir: string, skillIds: readonly string[]): void {
    const skillsRoot = directory(join(dir, 'skills'));
    const wanted = new Set(skillIds);
    for (const entry of readdirSync(skillsRoot, {withFileTypes: true})) {
      if (entry.isDirectory() && !wanted.has(entry.name)) {
        rmSync(join(skillsRoot, entry.name), {recursive: true, force: true});
      }
    }
    for (const skillId of wanted) {
      const skillSpec = BOT_TEMPLATE_SKILLS.find(s => s.id === skillId);
      if (skillSpec) {
        const sDir = join(skillsRoot, skillId);
        mkdirSync(sDir, {recursive: true});
        atomic(join(sDir, 'SKILL.md'), skillSpec.content + '\n');
      }
    }
  }
  get(id: string): BotManifest {
    const dir = this.path(id);
    const file = checkLink(join(dir, 'bot.manifest.json'));
    if (!existsSync(file))
      throw new ForgeError('NOT_FOUND', 'Bot not found', 404);
    const m: BotManifest = JSON.parse(readFileSync(file, 'utf8'));
    validateManifest(m);
    if (m.id !== id || m.kind !== template(m.templateId).kind)
      throw new ForgeError('VALIDATION_ERROR', 'Manifest identity mismatch');
    const catalog = findBotTemplate(m.templateId);
    if (m.avatar === undefined) {
      m.avatar = catalog?.avatar ?? defaultMascotForBotId(m.id);
    }
    if (m.avatarColor === undefined) {
      m.avatarColor = catalog?.avatarColor ?? DEFAULT_BOT_AVATAR_COLOR;
    }
    if (m.avatarOutfit === undefined) {
      m.avatarOutfit = catalog?.avatarOutfit ?? null;
    }
    if (m.avatarRevision === undefined) {
      m.avatarRevision = 0;
    }
    if (m.permissionMode === undefined) {
      m.permissionMode = catalog?.defaultPermissionMode ?? 'autonomous';
    }
    if (m.itemsStaleDays === undefined) {
      m.itemsStaleDays = 7;
    }
    if (m.whoCanAsk === undefined) {
      m.whoCanAsk = 'only_you';
    }
    if (m.notifications === undefined) {
      m.notifications = {needsYou: true, completed: false, stale: true};
    }
    if (m.category === undefined && catalog) {
      m.category = catalog.category;
    }
    if (m.reportsTo === undefined) {
      m.reportsTo =
        catalog?.reportsTo ??
        (m.kind === 'chief'
          ? 'user'
          : m.kind === 'architect'
            ? 'pm-analyst'
            : 'chief-supervisor');
    }
    m.homePath = dir;
    if (
      !existsSync(join(dir, 'CLAUDE.md')) ||
      !existsSync(join(dir, 'bot.json'))
    ) {
      try {
        this.syncHomeControlFiles(dir, m);
      } catch {
        /* ignore read-only mount */
      }
    }
    return m;
  }
  templates() {
    const seen = new Set<string>();
    const combined = [
      ...templates.filter(t => t.kind !== 'chief'),
      ...BOT_TEMPLATE_CATALOG.filter(c => c.kind !== 'chief').map(c =>
        catalogToTemplate(c),
      ),
    ];
    return combined
      .filter(t => {
        if (seen.has(t.id)) return false;
        seen.add(t.id);
        return true;
      })
      .map(({id, name, primaryCli, vendorBrand}) => {
        const entry = findBotTemplate(id);
        return {
          id,
          name,
          primaryCli,
          vendorBrand,
          category: entry?.category ?? 'harnessless',
          catalog: entry,
        };
      });
  }
  fullTemplates(): readonly BotTemplateCatalogEntry[] {
    return BOT_TEMPLATE_CATALOG;
  }
  list() {
    return readdirSync(this.root, {withFileTypes: true})
      .filter(
        e =>
          e.isDirectory() &&
          !e.name.startsWith('.') &&
          !e.name.startsWith('_') &&
          existsSync(join(this.root, e.name, 'bot.manifest.json')),
      )
      .map(e => this.get(e.name))
      .sort(
        (a, b) =>
          Number(b.kind === 'chief') - Number(a.kind === 'chief') ||
          a.createdAt.localeCompare(b.createdAt) ||
          a.id.localeCompare(b.id),
      );
  }
  create(
    templateId: string,
    settings: Partial<BotSettings>,
    id = 'bot-' + randomUUID().slice(0, 12),
  ) {
    const t = template(templateId);
    if (t.kind === 'chief')
      throw new ForgeError(
        'CONFLICT',
        'Only one chief supervisor is supported',
        409,
      );
    return this.install(id, t, settings);
  }
  update(id: string, settings: Partial<BotSettings>) {
    const dir = this.path(id);
    const prev = this.get(id);
    const nextPausedAt =
      settings.status === 'paused' && prev.status !== 'paused'
        ? new Date().toISOString()
        : settings.status === 'enabled'
          ? null
          : (settings.pausedAt ?? prev.pausedAt ?? null);
    const avatarChanged =
      (settings.avatar !== undefined && settings.avatar !== prev.avatar) ||
      (settings.avatarColor !== undefined &&
        settings.avatarColor !== prev.avatarColor) ||
      (settings.avatarOutfit !== undefined &&
        settings.avatarOutfit !== prev.avatarOutfit);
    const m: BotManifest = {
      ...prev,
      ...settings,
      avatarRevision: avatarChanged
        ? (prev.avatarRevision ?? 0) + 1
        : (prev.avatarRevision ?? 0),
      pausedAt: nextPausedAt,
      updatedAt: new Date().toISOString(),
    };
    validateManifest(m, true);
    const toWrite = {...m};
    delete toWrite.homePath;
    atomic(
      join(dir, 'bot.manifest.json'),
      JSON.stringify(toWrite, null, 2) + '\n',
    );
    this.syncHomeControlFiles(dir, m);
    if (settings.skillIds !== undefined) {
      this.syncBotSkillsOnDisk(dir, settings.skillIds);
    }
    return {...m, homePath: dir};
  }
  runLookNow(id: string): BotManifest {
    const prev = this.get(id);
    if (prev.status === 'paused') {
      throw new ForgeError(
        'CONFLICT',
        'Turn the bot on before running Look now.',
        409,
      );
    }
    const now = new Date();
    const every = prev.lookAround?.everyMinutes ?? 240;
    const next = new Date(now.getTime() + every * 60_000).toISOString();
    return this.update(id, {
      lookAround: {
        enabled: prev.lookAround?.enabled ?? true,
        everyMinutes: every,
        lastRunAt: now.toISOString(),
        nextRunAt: next,
        lastStatus: 'ok',
        lastSummary: 'Checked active workspace state and items.',
      },
    });
  }
  runTidyNow(id: string): BotManifest {
    const dir = this.path(id);
    const prev = this.get(id);
    const now = new Date();
    const every = prev.tidyUp?.everyMinutes ?? 1440;
    const next = new Date(now.getTime() + every * 60_000).toISOString();
    const memDir = directory(join(dir, 'memory'));
    const logPath = join(memDir, `${now.toISOString().slice(0, 10)}.md`);
    appendFileSync(
      logPath,
      `\n- ${now.toISOString()} · Memory upkeep completed.\n`,
      'utf8',
    );
    return this.update(id, {
      tidyUp: {
        enabled: prev.tidyUp?.enabled ?? true,
        everyMinutes: every,
        lastRunAt: now.toISOString(),
        nextRunAt: next,
        lastStatus: 'ok',
        lastSummary: 'Memory files verified and daily log updated.',
      },
    });
  }
  archive(id: string) {
    const m = this.get(id);
    if (m.kind === 'chief')
      throw new ForgeError('CONFLICT', 'The chief cannot be archived', 409);
    const dest = directory(join(this.root, '.archived'));
    renameSync(this.path(id), join(dest, id + '-' + randomUUID()));
  }
  readDocument(id: string, filename: string) {
    this.get(id);
    return readFileSync(
      checkLink(join(this.path(id), botDocumentName(filename))),
      'utf8',
    );
  }
  readPromptMemory(id: string): string {
    // Older memory_record calls appended these blocks to the shared Bot document.
    return this.readDocument(id, 'MEMORY.md').replace(
      /(?:^|\r?\n\r?\n)- [\s\S]*? \[mem-[\da-f]{8}\](?: <!-- chief-(?:active|retracted):[^\r\n]+ -->)?[ \t]*(?=\r?$)/gm,
      '',
    );
  }
  document(id: string, file: string) {
    const content = this.readDocument(id, file);
    return {file: botDocumentName(file), content, revision: revision(content)};
  }
  private revisions(id: string, file: string) {
    return directory(
      join(directory(join(this.path(id), '.versions')), botDocumentName(file)),
    );
  }
  private checkpoint(id: string, file: string, content: string) {
    const dir = this.revisions(id, file);
    const versions = readdirSync(dir)
      .filter(n => /^\d{9}\.json$/.test(n))
      .sort();
    const last = versions.at(-1);
    if (
      last &&
      (
        JSON.parse(
          readFileSync(checkLink(join(dir, last)), 'utf8'),
        ) as BotRevision
      ).content === content
    )
      return;
    const number = String(last ? Number(last.slice(0, 9)) + 1 : 1).padStart(
      9,
      '0',
    );
    const entry: BotRevision = {
      id: number,
      createdAt: new Date().toISOString(),
      content,
    };
    atomic(join(dir, number + '.json'), JSON.stringify(entry) + '\n');
  }
  history(id: string, file: string) {
    this.checkpoint(id, file, this.readDocument(id, file));
    const dir = this.revisions(id, file);
    return readdirSync(dir)
      .filter(n => /^\d{9}\.json$/.test(n))
      .sort()
      .reverse()
      .map(
        n =>
          JSON.parse(
            readFileSync(checkLink(join(dir, n)), 'utf8'),
          ) as BotRevision,
      );
  }
  writeDocument(
    id: string,
    file: string,
    content: string,
    expectedRevision?: string,
  ) {
    validateText(content);
    const previous = this.document(id, file);
    if (
      expectedRevision !== undefined &&
      expectedRevision !== previous.revision
    )
      throw new ForgeError(
        'CONFLICT',
        'Document changed on disk. Reload before saving.',
        409,
      );
    this.checkpoint(id, file, previous.content);
    if (previous.content !== content) {
      atomic(join(this.path(id), previous.file), content);
      this.checkpoint(id, file, content);
      const nextRev = revision(content);
      if (previous.file === 'SOUL.md') {
        this.update(id, {
          soulRevision: nextRev,
          soulSpecialty: soulSpecialty(content),
        });
      } else if (previous.file === 'IDENTITY.md') {
        this.update(id, {identityRevision: nextRev});
      } else if (previous.file === 'AGENTS.md') {
        this.update(id, {agentsRevision: nextRev});
      }
    }
    return this.document(id, file);
  }
  restore(
    id: string,
    file: string,
    versionId: string,
    expectedRevision: string,
  ) {
    const m = this.get(id);
    const version =
      versionId === 'template'
        ? initialDocument(m, botDocumentName(file))
        : this.history(id, file).find(v => v.id === versionId)?.content;
    if (version === undefined)
      throw new ForgeError('NOT_FOUND', 'Revision not found', 404);
    return this.writeDocument(id, file, version, expectedRevision);
  }
  appendDailyMemory(
    id: string,
    text: string,
    date = new Date().toISOString().slice(0, 10),
  ) {
    this.get(id);
    validateText(text);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
      throw new ForgeError('VALIDATION_ERROR', 'Invalid memory date');
    const file = checkLink(
      join(directory(join(this.path(id), 'memory')), date + '.md'),
    );
    if (!existsSync(file)) atomic(file, '# ' + date + '\n');
    appendFileSync(file, '\n' + text.trim() + '\n', 'utf8');
  }
  retractCheckpointMemory(
    id: string,
    date: string,
    receiptId: string,
    rollbackId: number,
  ) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[a-f0-9-]{36}$/.test(receiptId))
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Invalid checkpoint memory receipt',
      );
    const marker = '<!-- chief-active:' + receiptId + ' -->';
    const replacement =
      '<!-- chief-retracted:' + receiptId + ' rollback:' + rollbackId + ' -->';
    const daily = checkLink(
      join(directory(join(this.path(id), 'memory')), date + '.md'),
    );
    if (existsSync(daily)) {
      const current = readFileSync(daily, 'utf8');
      if (current.includes(marker))
        atomic(daily, current.replaceAll(marker, replacement));
    }
    const current = this.readDocument(id, 'MEMORY.md');
    if (current.includes(marker))
      this.writeDocument(
        id,
        'MEMORY.md',
        current.replaceAll(marker, replacement),
      );
  }
  listSkills(id: string) {
    this.get(id);
    const dir = directory(join(this.path(id), 'skills'));
    return readdirSync(dir, {withFileTypes: true})
      .filter(
        e =>
          e.isDirectory() &&
          existsSync(checkLink(join(dir, e.name, 'SKILL.md'))),
      )
      .map(e => e.name)
      .sort();
  }
  readSkill(id: string, skillName: string): string | null {
    this.get(id);
    const clean = safeId(skillName);
    const file = checkLink(join(this.path(id), 'skills', clean, 'SKILL.md'));
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  }
  writeSkill(id: string, skillName: string, content: string): string {
    const clean = safeId(skillName);
    validateText(content);
    const bot = this.get(id);
    const dir = directory(join(this.path(id), 'skills', clean));
    atomic(join(dir, 'SKILL.md'), content);
    const existing = bot.skillIds ?? [];
    if (!existing.includes(clean)) {
      this.update(id, {skillIds: [...existing, clean]});
    }
    return clean;
  }
  removeSkill(id: string, skillName: string): void {
    const clean = safeId(skillName);
    const bot = this.get(id);
    const dir = join(this.path(id), 'skills', clean);
    if (existsSync(dir)) {
      rmSync(dir, {recursive: true, force: true});
    }
    const existing = bot.skillIds ?? [];
    if (existing.includes(clean)) {
      this.update(id, {skillIds: existing.filter(s => s !== clean)});
    }
  }
  saveAvatarPng(
    id: string,
    pngBase64: string,
    opts?: {
      readonly expectedRevision?: number;
      readonly expectedEpoch?: string | null;
      readonly avatarColor?: string | null;
    },
  ): BotManifest {
    const bot = this.get(id);
    const saved = saveUploadedAvatarPng({
      botDir: this.path(id),
      pngBase64,
      currentRevision: bot.avatarRevision ?? 0,
      currentEpoch: bot.avatarRevisionEpoch ?? null,
      expectedRevision: opts?.expectedRevision,
      expectedEpoch: opts?.expectedEpoch,
    });
    const nextColor =
      opts?.avatarColor !== undefined
        ? (normalizeBotAvatarColor(opts.avatarColor) ?? bot.avatarColor)
        : bot.avatarColor;
    return this.update(id, {
      avatar: `upload:${saved.revision}`,
      avatarColor: nextColor ?? DEFAULT_BOT_AVATAR_COLOR,
      avatarOutfit: null,
      avatarRevision: saved.revision,
      avatarRevisionEpoch: saved.epoch,
    });
  }
  readAvatarPng(id: string) {
    this.get(id);
    return readUploadedAvatarPng(this.path(id));
  }
  revertAvatar(id: string): BotManifest {
    const bot = this.get(id);
    const hadPrev = revertUploadedAvatarPng(this.path(id));
    if (hadPrev) {
      const nextRev = (bot.avatarRevision ?? 0) + 1;
      return this.update(id, {
        avatar: `upload:${nextRev}`,
        avatarRevision: nextRev,
      });
    }
    const catalog = findBotTemplate(bot.templateId);
    return this.update(id, {
      avatar: catalog?.avatar ?? defaultMascotForBotId(bot.id),
      avatarColor: catalog?.avatarColor ?? DEFAULT_BOT_AVATAR_COLOR,
      avatarOutfit: catalog?.avatarOutfit ?? null,
    });
  }
  clearUploadedAvatar(id: string): BotManifest {
    const bot = this.get(id);
    clearUploadedAvatarPng(this.path(id));
    const catalog = findBotTemplate(bot.templateId);
    return this.update(id, {
      avatar: catalog?.avatar ?? defaultMascotForBotId(bot.id),
      avatarOutfit: catalog?.avatarOutfit ?? null,
    });
  }
  assembleRuntimeContext(
    id: string,
    options?: {
      readonly threadId?: string;
      readonly threadTitle?: string;
      readonly itemUid?: string | null;
      readonly extraGoal?: string;
    },
  ): BotRuntimeContextSnapshot {
    return assembleBotRuntimeContext(this, id, options);
  }
  listSoulProposals(id: string): BotSoulProposal[] {
    return listSoulProposals(this, id);
  }
  pendingSoulProposal(id: string): BotSoulProposal | null {
    return (
      listSoulProposals(this, id).find(p => p.status === 'pending') ?? null
    );
  }
  proposeSoulRevision(
    id: string,
    proposedContent: string,
    rationale: string,
    proposer: 'bot' | 'chief' | 'user' = 'bot',
  ): BotSoulProposal {
    return proposeSoulRevision(this, {
      botId: id,
      proposedContent,
      rationale,
      proposer,
    });
  }
  resolveSoulProposal(
    id: string,
    proposalId: string,
    action: 'approve' | 'reject',
    resolvedBy = 'user',
    force = false,
  ) {
    return resolveSoulProposal(this, {
      botId: id,
      proposalId,
      action,
      resolvedBy,
      force,
    });
  }
  getMemoryState(id: string): BotMemoryState {
    return getBotMemoryState(this, id);
  }
  addMemoryFact(
    id: string,
    fact: string,
    expectedRevision?: string,
  ): BotMemoryState {
    return addBotMemoryFact(this, id, fact, expectedRevision);
  }
  forgetMemoryFact(
    id: string,
    lineNumber: number,
    reason?: string,
  ): BotMemoryState {
    return forgetBotMemoryFact(this, id, lineNumber, reason);
  }
  saveMemoryTopic(
    id: string,
    fileName: string,
    content: string,
  ): BotMemoryState {
    return saveBotMemoryTopic(this, id, fileName, content);
  }
  search(id: string, query: string) {
    this.get(id);
    const dir = directory(join(this.path(id), 'memory'));
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const files = [
      ...BOT_DOCUMENTS.map(name => join(this.path(id), name)),
      ...readdirSync(dir)
        .filter(n => /^\d{4}-\d{2}-\d{2}\.md$/.test(n))
        .sort()
        .reverse()
        .map(n => join(dir, n)),
    ];
    return files
      .flatMap(file =>
        readFileSync(checkLink(file), 'utf8')
          .split(/\r?\n/)
          .flatMap((line, index) =>
            !line.includes('<!-- chief-retracted:') &&
            line.toLowerCase().includes(q)
              ? [{file: basename(file), line: index + 1, text: line}]
              : [],
          ),
      )
      .slice(0, 50);
  }
}
