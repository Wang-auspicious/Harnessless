import {appendFileSync} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {basename, join} from 'node:path';
import process from 'node:process';
import {
  BOT_DOCUMENTS,
  supportsChiefToolCalling,
  type BotDocument,
  type BotKind,
  type BotManifest,
  type BotRevision,
} from '../shared/bot-workspace.ts';
import {ForgeError} from '../shared/errors.ts';
import type {LocalCliId} from './local-cli-discovery.ts';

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
    name: '工程总管',
    kind: 'chief',
    vendorBrand: 'anthropic',
    primaryCli: 'pi',
    fallbackCli: 'claude',
    mission:
      '接管工程目标，协调最多四条并行研发线程，只有不可逆决策才升级给人类。',
    procedure:
      '读取真实项目与执行状态。重叠写入交给单个持久 Worker，只读和独立文件域可分派给专职 Bot。只有独立审查和验收通过后才能封板。',
    tools: '读取项目与线程、分派任务、触发验收、记录决策、升级人工确认。',
  },
  {
    id: 'architect-lead',
    name: '架构与规格',
    kind: 'architect',
    vendorBrand: 'anthropic',
    primaryCli: 'claude',
    fallbackCli: 'pi',
    mission: '澄清需求，冻结 Wave 0 契约，维护可检验的规格与 ADR。',
    procedure:
      '先核查代码与需求证据，标注缺失约束，再由工程总管确认接口、分支和文件边界。',
    tools: '只读代码探测、Spec IR、依赖审查、规格与 ADR。',
  },
  {
    id: 'core-builder',
    name: '实现工程师',
    kind: 'builder',
    vendorBrand: 'codex',
    primaryCli: 'codex',
    fallbackCli: 'pi',
    mission: '在独立工作树内实现授权文件域，运行实际测试并留下细粒度检查点。',
    procedure:
      '核对工作树、基线与任务范围。小步修改、验证、提交，记录实际 stdout 与退出码，经异构审查后交付。',
    tools: '在授权文件域编辑、工作树操作、测试、检查点。',
  },
  {
    id: 'independent-critic',
    name: '独立审校',
    kind: 'critic',
    vendorBrand: 'deepseek',
    primaryCli: 'pi',
    fallbackCli: null,
    mission: '独立核查变更的正确性与回归风险，以可复验事实报告问题。',
    procedure:
      '先确认审校模型与实现模型异构。检查边界条件、变更范围和测试质量；存在冲突或证据缺失时退回总管。',
    tools: '只读变更、审查记录、验收收据。',
  },
  {
    id: 'qa-visual-verifier',
    name: '质量与视觉验收',
    kind: 'qa',
    vendorBrand: 'gemini',
    primaryCli: 'gemini',
    fallbackCli: null,
    mission: '通过真实 Chromium 几何、测试退出码与可复现实验核查交付。',
    procedure:
      '确认基线与验收矩阵。收集独立运行证据，报告具体失败输入、期望与实际行为。',
    tools: '测试、浏览器几何与对比度、截图、验收收据。',
  },
];
function template(id: string) {
  const item = templates.find(t => t.id === id);
  if (!item) throw new ForgeError('VALIDATION_ERROR', 'Unknown bot template');
  return item;
}
function initialDocument(m: BotManifest, file: BotDocument): string {
  const t = template(m.templateId);
  const content: Record<BotDocument, string> = {
    'SOUL.md':
      t.mission +
      '\n\n以证据为依据。禁止伪造测试与指标，禁止自批。和协作者沟通时报告事实与未决项。',
    'IDENTITY.md':
      m.name +
      '（' +
      m.kind +
      '）\n\n' +
      t.mission +
      '\n\n' +
      (m.kind === 'chief'
        ? '直接向人类工程负责人汇报。'
        : '向工程总管汇报，遵守授权范围。'),
    'AGENTS.md': t.procedure,
    'MEMORY.md': '## 置顶工程事实\n\n## 已核验的决策',
    'HEARTBEAT.md':
      '检查活跃线程、执行超时与无输出、连续失败指纹、上下文水位、工作树租约和待决审批。\n正常时返回 HEARTBEAT_OK。只在需要人类决策时升级。',
    'TOOLS.md':
      t.tools +
      '\n\n保留既有测试门禁。变更验证配置或放宽授权文件域须先由工程总管确认。',
  };
  return '# ' + file.slice(0, -3) + '\n\n' + content[file] + '\n';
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
      '工程总管需要支持受限工具调用的主 CLI 和备用 CLI。',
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
}
export type BotSettings = Pick<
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
  constructor(dataDir: string) {
    this.root = directory(join(dataDir, 'bots'));
    const initialized = checkLink(join(this.root, '.initialized'));
    if (!existsSync(initialized)) {
      for (const t of templates) {
        if (!existsSync(this.path(t.id))) this.install(t.id, t, {});
      }
      atomic(initialized, '1\n');
    }
  }
  private path(id: string) {
    return checkLink(join(checkLink(this.root), safeId(id)));
  }
  private install(id: string, t: Template, settings: Partial<BotSettings>) {
    const target = this.path(id);
    if (existsSync(target))
      throw new ForgeError('CONFLICT', 'Bot ID already exists', 409);
    const now = new Date().toISOString();
    const m: BotManifest = {
      id,
      name: t.name,
      templateId: t.id,
      kind: t.kind,
      vendorBrand: t.vendorBrand,
      primaryCli: t.primaryCli,
      fallbackCli: t.fallbackCli,
      model: '',
      maxConcurrency: t.kind === 'chief' ? 4 : 1,
      status: 'enabled',
      createdAt: now,
      updatedAt: now,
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
        const revisions = join(temp, '.versions', file);
        mkdirSync(revisions);
        writeFileSync(
          join(revisions, '000000001.json'),
          JSON.stringify({id: '000000001', createdAt: now, content}) + '\n',
        );
      }
      writeFileSync(
        join(temp, 'memory', now.slice(0, 10) + '.md'),
        '# ' +
          now.slice(0, 10) +
          '\n\n' +
          now +
          ' · 创建 Bot 工作空间 ' +
          id +
          '\n',
      );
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
    return m;
  }
  get(id: string): BotManifest {
    const file = checkLink(join(this.path(id), 'bot.manifest.json'));
    if (!existsSync(file))
      throw new ForgeError('NOT_FOUND', 'Bot not found', 404);
    const m: BotManifest = JSON.parse(readFileSync(file, 'utf8'));
    validateManifest(m);
    if (m.id !== id || m.kind !== template(m.templateId).kind)
      throw new ForgeError('VALIDATION_ERROR', 'Manifest identity mismatch');
    return m;
  }
  templates() {
    return templates
      .filter(t => t.kind !== 'chief')
      .map(({id, name, primaryCli, vendorBrand}) => ({
        id,
        name,
        primaryCli,
        vendorBrand,
      }));
  }
  list() {
    return readdirSync(this.root, {withFileTypes: true})
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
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
    const m = {
      ...this.get(id),
      ...settings,
      updatedAt: new Date().toISOString(),
    };
    validateManifest(m, true);
    atomic(
      join(this.path(id), 'bot.manifest.json'),
      JSON.stringify(m, null, 2) + '\n',
    );
    return m;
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
