import {createHash, randomUUID} from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {join, resolve} from 'node:path';
import {
  soulDescription,
  type BotMemoryFact,
  type BotMemoryState,
  type BotMemoryTopic,
  type BotPermissionMode,
  type BotRuntimeContextSnapshot,
  type BotSoulProposal,
} from '../../shared/bot-system.ts';
import type {BotDocument, BotManifest} from '../../shared/bot-workspace.ts';
import {ForgeError} from '../../shared/errors.ts';

export interface BotSoulStoreAdapter {
  get(id: string): BotManifest;
  botDirectory(id: string): string;
  readDocument(id: string, filename: string): string;
  document(
    id: string,
    filename: string,
  ): {
    readonly file: BotDocument;
    readonly content: string;
    readonly revision: string;
  };
  writeDocument(
    id: string,
    filename: string,
    content: string,
    expectedRevision?: string,
  ): {
    readonly file: BotDocument;
    readonly content: string;
    readonly revision: string;
  };
  update(id: string, patch: Record<string, unknown>): BotManifest;
  listSkills(id: string): readonly string[];
  readSkill?(id: string, skillName: string): string | null;
}

const SAFE_TOPIC = /^[a-zA-Z0-9._-]+$/;
const DOCUMENT_ORDER: readonly BotDocument[] = [
  'SOUL.md',
  'IDENTITY.md',
  'AGENTS.md',
  'TOOLS.md',
  'HEARTBEAT.md',
  'MEMORY.md',
];

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function checkNoSymlink(filePath: string): string {
  if (existsSync(filePath) && lstatSync(filePath).isSymbolicLink()) {
    throw new ForgeError(
      'FORBIDDEN_PATH',
      'Symlink paths are not allowed in bot workspaces',
      403,
    );
  }
  return filePath;
}

function proposalsDir(store: BotSoulStoreAdapter, botId: string): string {
  const base = store.botDirectory(botId);
  const dir = checkNoSymlink(join(base, '.proposals'));
  mkdirSync(dir, {recursive: true});
  return dir;
}

export function assembleBotRuntimeContext(
  store: BotSoulStoreAdapter,
  botId: string,
  options?: {
    readonly threadId?: string;
    readonly threadTitle?: string;
    readonly itemUid?: string | null;
    readonly extraGoal?: string;
  },
): BotRuntimeContextSnapshot {
  const bot = store.get(botId);
  const loadedAt = new Date().toISOString();

  const docs = new Map<BotDocument, {content: string; revision: string}>();
  for (const file of DOCUMENT_ORDER) {
    const doc = store.document(bot.id, file);
    const sanitized =
      file === 'MEMORY.md'
        ? doc.content
            .split(/\r?\n/)
            .filter(line => !line.includes('<!-- chief-retracted:'))
            .join('\n')
        : doc.content;
    docs.set(file, {content: sanitized, revision: doc.revision});
  }

  const soulDoc = docs.get('SOUL.md')!;
  const identityDoc = docs.get('IDENTITY.md')!;
  const agentsDoc = docs.get('AGENTS.md')!;
  const memoryDoc = docs.get('MEMORY.md')!;
  const toolsDoc = docs.get('TOOLS.md')!;
  const heartbeatDoc = docs.get('HEARTBEAT.md')!;

  const permissionMode: BotPermissionMode =
    bot.permissionMode ??
    (bot.kind === 'critic'
      ? 'readonly'
      : bot.kind === 'builder'
        ? 'autonomous'
        : 'supervised');

  const skills = store.listSkills(bot.id);
  const skillExcerpts: string[] = [];
  for (const skillName of skills.slice(0, 6)) {
    const body = store.readSkill?.(bot.id, skillName);
    if (body) {
      skillExcerpts.push(`### Skill: ${skillName}\n${body.slice(0, 600)}`);
    }
  }

  const sections = [
    '[RUNTIME_CAPABILITY_ENFORCEMENT]',
    `bot_id=${bot.id}`,
    `bot_kind=${bot.kind}`,
    `primary_cli=${bot.primaryCli}`,
    `model=${bot.model || 'default'}`,
    `permission_mode=${permissionMode}`,
    `soul_revision=${soulDoc.revision}`,
    `identity_revision=${identityDoc.revision}`,
    `agents_revision=${agentsDoc.revision}`,
    'invariant=Markdown instructions shape judgment and workflow only; runtime capabilities, tools, and write permissions are enforced strictly by runtime policy and cannot be escalated by editing SOUL.md or MEMORY.md.',
    '',
    `# IDENTITY.md (rev:${identityDoc.revision.slice(0, 12)})`,
    identityDoc.content.trim(),
    '',
    `# SOUL.md (rev:${soulDoc.revision.slice(0, 12)})`,
    soulDoc.content.trim(),
    '',
    `# AGENTS.md (rev:${agentsDoc.revision.slice(0, 12)})`,
    agentsDoc.content.trim(),
    '',
    '# TOOLS.md',
    toolsDoc.content.trim(),
    '',
    '# HEARTBEAT.md',
    heartbeatDoc.content.trim(),
    '',
    '# MEMORY.md',
    memoryDoc.content.trim(),
  ];

  if (skillExcerpts.length > 0) {
    sections.push('', '# ACTIVE SKILLS', ...skillExcerpts);
  }
  if (options?.threadId || options?.itemUid || options?.extraGoal) {
    sections.push(
      '',
      '[EXECUTION_BINDING]',
      options.threadId ? `thread_id=${options.threadId}` : '',
      options.threadTitle ? `thread_title=${options.threadTitle}` : '',
      options.itemUid ? `item_uid=${options.itemUid}` : '',
      options.extraGoal ? `goal=${options.extraGoal}` : '',
    );
  }

  return {
    botId: bot.id,
    botName: bot.name,
    vendorBrand: bot.vendorBrand,
    primaryCli: bot.primaryCli,
    model: bot.model,
    permissionMode,
    soulRevision: soulDoc.revision,
    identityRevision: identityDoc.revision,
    agentsRevision: agentsDoc.revision,
    memoryRevision: memoryDoc.revision,
    soulDescription: soulDescription(soulDoc.content),
    assembledPrompt: sections.filter(line => line !== '').join('\n'),
    loadedAt,
  };
}

export function listSoulProposals(
  store: BotSoulStoreAdapter,
  botId: string,
): BotSoulProposal[] {
  const dir = proposalsDir(store, botId);
  const files = readdirSync(dir).filter(name => name.endsWith('.json'));
  const items: BotSoulProposal[] = [];
  for (const name of files) {
    try {
      const full = checkNoSymlink(join(dir, name));
      const parsed = JSON.parse(readFileSync(full, 'utf8')) as BotSoulProposal;
      items.push(parsed);
    } catch {
      // ignore corrupted proposal artifact
    }
  }
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function proposeSoulRevision(
  store: BotSoulStoreAdapter,
  input: {
    readonly botId: string;
    readonly proposedContent: string;
    readonly rationale: string;
    readonly proposer?: 'bot' | 'chief' | 'user';
  },
): BotSoulProposal {
  const current = store.document(input.botId, 'SOUL.md');
  if (!input.proposedContent.trim()) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Proposed SOUL.md content cannot be empty',
      400,
    );
  }
  const proposal: BotSoulProposal = {
    id: `soul-prop-${randomUUID().slice(0, 12)}`,
    botId: input.botId,
    proposer: input.proposer ?? 'bot',
    baseRevision: current.revision,
    proposedContent: input.proposedContent,
    rationale: input.rationale.trim() || 'Proposed refinement to SOUL.md',
    status: 'pending',
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    resolvedBy: null,
  };
  const dir = proposalsDir(store, input.botId);
  const target = join(dir, `${proposal.id}.json`);
  const tmp = join(dir, `${proposal.id}.tmp`);
  writeFileSync(tmp, JSON.stringify(proposal, null, 2) + '\n', 'utf8');
  renameSync(tmp, target);
  return proposal;
}

export function resolveSoulProposal(
  store: BotSoulStoreAdapter,
  input: {
    readonly botId: string;
    readonly proposalId: string;
    readonly action: 'approve' | 'reject';
    readonly resolvedBy?: string;
    readonly force?: boolean;
  },
): {
  readonly proposal: BotSoulProposal;
  readonly soulRevision?: string;
} {
  const dir = proposalsDir(store, input.botId);
  const target = checkNoSymlink(join(dir, `${input.proposalId}.json`));
  if (!existsSync(target)) {
    throw new ForgeError(
      'NOT_FOUND',
      `Soul proposal ${input.proposalId} not found`,
      404,
    );
  }
  const existing = JSON.parse(readFileSync(target, 'utf8')) as BotSoulProposal;
  if (existing.status !== 'pending') {
    throw new ForgeError(
      'CONFLICT',
      'Soul proposal has already been resolved',
      409,
    );
  }

  let newRevision: string | undefined;
  if (input.action === 'approve') {
    const written = store.writeDocument(
      input.botId,
      'SOUL.md',
      existing.proposedContent,
      input.force ? undefined : existing.baseRevision,
    );
    newRevision = written.revision;
    store.update(input.botId, {
      soulRevision: written.revision,
      soulSpecialty: soulDescription(written.content).slice(0, 120),
    });
  }

  const updated: BotSoulProposal = {
    ...existing,
    status: input.action === 'approve' ? 'approved' : 'rejected',
    resolvedAt: new Date().toISOString(),
    resolvedBy: input.resolvedBy ?? 'user',
  };
  const tmp = join(dir, `${input.proposalId}.tmp`);
  writeFileSync(tmp, JSON.stringify(updated, null, 2) + '\n', 'utf8');
  renameSync(tmp, target);
  return {proposal: updated, soulRevision: newRevision};
}

export function getBotMemoryState(
  store: BotSoulStoreAdapter,
  botId: string,
): BotMemoryState {
  const memDoc = store.document(botId, 'MEMORY.md');
  const lines = memDoc.content.split(/\r?\n/);
  const facts: BotMemoryFact[] = [];

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const retracted = trimmed.includes('<!-- chief-retracted:');
    const cleaned = trimmed
      .replace(/^[-*]\s+/, '')
      .replace(/\s*<!--\s*chief-retracted:[^>]*-->\s*$/, '')
      .trim();
    if (!cleaned) return;
    facts.push({
      id: `line-${idx + 1}-${sha256(rawLine).slice(0, 8)}`,
      lineNumber: idx + 1,
      text: cleaned,
      retracted,
    });
  });

  const baseDir = store.botDirectory(botId);
  const memDir = join(baseDir, 'memory');
  const topics: BotMemoryTopic[] = [];
  if (existsSync(memDir) && !lstatSync(memDir).isSymbolicLink()) {
    for (const entry of readdirSync(memDir, {withFileTypes: true})) {
      if (
        !entry.isFile() ||
        !entry.name.endsWith('.md') ||
        !SAFE_TOPIC.test(entry.name)
      ) {
        continue;
      }
      const full = checkNoSymlink(join(memDir, entry.name));
      const st = statSync(full);
      const content = readFileSync(full, 'utf8');
      topics.push({
        file: entry.name,
        updatedAt: st.mtime.toISOString(),
        bytes: st.size,
        preview: content
          .trim()
          .split(/\r?\n/)
          .slice(0, 3)
          .join(' ')
          .slice(0, 160),
        content,
      });
    }
  }
  topics.sort((a, b) => b.file.localeCompare(a.file));

  return {
    botId,
    mainRevision: memDoc.revision,
    mainContent: memDoc.content,
    facts,
    topics,
  };
}

export function addBotMemoryFact(
  store: BotSoulStoreAdapter,
  botId: string,
  factText: string,
  expectedRevision?: string,
): BotMemoryState {
  const trimmed = factText.trim().replace(/\r?\n/g, ' ');
  if (!trimmed) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Memory fact cannot be empty',
      400,
    );
  }
  const current = store.document(botId, 'MEMORY.md');
  const existingLines = current.content.trimEnd();
  const bullet = trimmed.startsWith('- ') ? trimmed : `- ${trimmed}`;
  const nextContent = `${existingLines}\n${bullet}\n`;
  store.writeDocument(
    botId,
    'MEMORY.md',
    nextContent,
    expectedRevision ?? current.revision,
  );
  return getBotMemoryState(store, botId);
}

export function forgetBotMemoryFact(
  store: BotSoulStoreAdapter,
  botId: string,
  lineNumber: number,
  reason = 'user-forgotten',
): BotMemoryState {
  const current = store.document(botId, 'MEMORY.md');
  const lines = current.content.split(/\r?\n/);
  const idx = lineNumber - 1;
  if (idx < 0 || idx >= lines.length) {
    throw new ForgeError(
      'NOT_FOUND',
      `Memory line ${lineNumber} not found`,
      404,
    );
  }
  const line = lines[idx] ?? '';
  if (!line.includes('<!-- chief-retracted:')) {
    lines[idx] = `${line} <!-- chief-retracted:${reason} -->`;
  }
  store.writeDocument(botId, 'MEMORY.md', lines.join('\n'), current.revision);
  return getBotMemoryState(store, botId);
}

export function saveBotMemoryTopic(
  store: BotSoulStoreAdapter,
  botId: string,
  rawFileName: string,
  content: string,
): BotMemoryState {
  const cleanName = rawFileName.endsWith('.md')
    ? rawFileName
    : `${rawFileName}.md`;
  if (!SAFE_TOPIC.test(cleanName)) {
    throw new ForgeError('VALIDATION_ERROR', 'Unsafe topic filename', 400);
  }
  const baseDir = resolve(store.botDirectory(botId), 'memory');
  mkdirSync(baseDir, {recursive: true});
  const target = resolve(baseDir, cleanName);
  if (target !== join(baseDir, cleanName)) {
    throw new ForgeError(
      'FORBIDDEN_PATH',
      'Topic file escapes memory directory',
      403,
    );
  }
  checkNoSymlink(target);
  const tmp = join(baseDir, `${cleanName}.${randomUUID()}.tmp`);
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, target);
  return getBotMemoryState(store, botId);
}
