import {randomUUID} from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';
import {ForgeError} from '../../shared/errors.ts';
import {resolveCustomSpecRoot} from './brownfield-onboarder.ts';

const REQUIRED_FRONTMATTER_KEYS = [
  'id',
  'project',
  'description',
  'type',
  'version',
  'status',
  'depends_on',
  'updated_at',
] as const;

const ALLOWED_TYPES = new Set([
  'proposal',
  'prd',
  'design',
  'spec',
  'tasks',
  'test',
  'evidence',
  'constraints',
  'context',
  'decisions',
  'handoff',
]);

const ALLOWED_STATUSES = new Set([
  'draft',
  'in_review',
  'approved',
  'frozen',
  'stale',
  'archived',
]);

const VAGUE_ADJECTIVE_PATTERNS: readonly RegExp[] = [
  /(?:更快|更好|更优雅|更流畅|显著提升|大幅优化|尽可能快|体验极佳)/g,
  /\b(?:as fast as possible|very fast|much better|clean and elegant|seamlessly)\b/gi,
];

const OMISSION_PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /\/\/\s*\.\.\.\s*(?:rest|existing|unchanged|omitted)/i,
  /(?:\.\.\.\s*其余略|\.\.\.\s*同上省略|其余章节保持不变略)/,
];

export interface SpecWriteValidationResult {
  readonly ok: boolean;
  readonly version: string | null;
  readonly docType: string | null;
  readonly errors: readonly string[];
}

export function extractFrontmatterMap(markdown: string): {
  readonly fields: Readonly<Record<string, string>>;
  readonly body: string;
} | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(markdown);
  if (!match) return null;
  const rawYaml = match[1]!;
  const body = match[2] ?? '';
  const fields: Record<string, string> = {};
  let lastKey = '';
  for (const line of rawYaml.split(/\r?\n/)) {
    const kv = /^([a-z_]+)\s*:\s*(.*)$/.exec(line);
    if (kv) {
      lastKey = kv[1]!;
      fields[lastKey] = kv[2]!.trim();
    } else if (lastKey && /^\s*-\s+(.+)$/.test(line)) {
      const item = /^\s*-\s+(.+)$/.exec(line)![1]!.trim();
      fields[lastKey] = fields[lastKey] ? `${fields[lastKey]}, ${item}` : item;
    }
  }
  return {fields, body};
}

export function validateOpenSpecDocumentContent(
  markdown: string,
  expectedType?: string,
): SpecWriteValidationResult {
  const errors: string[] = [];
  const parsed = extractFrontmatterMap(markdown);
  if (!parsed) {
    return {
      ok: false,
      version: null,
      docType: null,
      errors: ['缺少顶部 8 字段 YAML Frontmatter（必须由 --- 包裹）。'],
    };
  }
  const {fields, body} = parsed;

  for (const key of REQUIRED_FRONTMATTER_KEYS) {
    if (fields[key] === undefined) {
      errors.push(`Frontmatter 缺少必填字段：${key}`);
    }
  }
  const docType = fields.type || null;
  if (docType && !ALLOWED_TYPES.has(docType)) {
    errors.push(`Frontmatter type 非法：${docType}`);
  }
  if (expectedType && docType !== expectedType) {
    errors.push(`Frontmatter type 应为 ${expectedType}，实际为 ${docType}`);
  }
  if (fields.status && !ALLOWED_STATUSES.has(fields.status)) {
    errors.push(`Frontmatter status 非法：${fields.status}`);
  }
  if (fields.version && !/^\d+\.\d+\.\d+$/.test(fields.version)) {
    errors.push(
      `Frontmatter version 必须为 semver (x.y.z)，实际为 ${fields.version}`,
    );
  }

  for (const pat of OMISSION_PLACEHOLDER_PATTERNS) {
    if (pat.test(body)) {
      errors.push(
        '禁止在规格修订中使用省略占位符（如 "... rest unchanged" / "...其余略"）。',
      );
    }
  }

  if (docType === 'prd') {
    for (const pat of VAGUE_ADJECTIVE_PATTERNS) {
      const hits = body.match(pat);
      if (hits && hits.length > 0) {
        errors.push(
          `PRD 禁止未量化的模糊形容词：${[...new Set(hits)].join('、')}（请替换为具体毫秒/数量/百分比阈值）。`,
        );
      }
    }
    if (!/\b(?:WHEN|SHALL|MUST)\b/i.test(body)) {
      errors.push(
        'PRD 必须包含至少一条 EARS 规范句（WHEN ... SHALL / MUST）。',
      );
    }
    if (!/\bGIVEN\b[\s\S]*\bWHEN\b[\s\S]*\bTHEN\b/i.test(body)) {
      errors.push('PRD 必须包含至少一条 GIVEN / WHEN / THEN 验收场景。');
    }
  }

  if (docType === 'proposal') {
    if (!/\[(user_fact|code_fact(?::[^\]]+)?|assumption)\]/i.test(body)) {
      errors.push(
        'proposal.md 至少须为关键前提标注 [user_fact]、[code_fact: path:line] 或 [assumption]。',
      );
    }
  }

  return {
    ok: errors.length === 0,
    version: fields.version || null,
    docType,
    errors,
  };
}

/**
 * Single-writer CAS write guard: prevents stale-version silent overwrites,
 * enforces 8-field frontmatter + EARS quality + no omission placeholders.
 */
export function writeSpecDocumentWithCas(input: {
  readonly filePath: string;
  readonly content: string;
  readonly createOnly?: boolean;
  readonly expectedContent?: string;
  readonly expectedVersion?: string;
  readonly expectedType?: string;
}): {readonly version: string; readonly bytes: number} {
  const check = validateOpenSpecDocumentContent(
    input.content,
    input.expectedType,
  );
  if (!check.ok) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `OpenSpec 写入门禁拒绝：${check.errors.join('；')}`,
      400,
    );
  }

  if (input.expectedVersion !== undefined && existsSync(input.filePath)) {
    const existingRaw = readFileSync(input.filePath, 'utf8');
    const existingParsed = extractFrontmatterMap(existingRaw);
    const currentVersion = existingParsed?.fields.version ?? '';
    if (currentVersion && currentVersion !== input.expectedVersion) {
      throw new ForgeError(
        'CONFLICT',
        `VERSION_CONFLICT · CAS 版本冲突：期望 ${input.expectedVersion}，磁盘当前为 ${currentVersion}。请基于最新版本重新核对后提交。`,
        409,
      );
    }
  }

  mkdirSync(dirname(input.filePath), {recursive: true});
  if (input.createOnly) {
    writeFileSync(input.filePath, input.content, {
      encoding: 'utf8',
      flag: 'wx',
    });
    return {
      version: check.version ?? '1.0.0',
      bytes: Buffer.byteLength(input.content),
    };
  }
  if (
    input.expectedContent !== undefined &&
    (!existsSync(input.filePath) ||
      readFileSync(input.filePath, 'utf8') !== input.expectedContent)
  )
    throw new ForgeError(
      'CONFLICT',
      'The document was edited since the task plan was read.',
      409,
    );
  const tmpPath = `${input.filePath}.tmp-${randomUUID()}`;
  writeFileSync(tmpPath, input.content, {encoding: 'utf8', flag: 'wx'});
  renameSync(tmpPath, input.filePath);
  return {
    version: check.version ?? '1.0.0',
    bytes: Buffer.byteLength(input.content, 'utf8'),
  };
}

export function appendImmutableAdr(input: {
  readonly workspacePath: string;
  readonly adrId: string;
  readonly title: string;
  readonly decidedBy: string;
  readonly decision: string;
  readonly rationale: string;
  readonly rejectedAlternative?: string;
}): string {
  const specRoot = resolveCustomSpecRoot(input.workspacePath);
  const decisionsPath = join(input.workspacePath, specRoot, 'DECISIONS.md');
  mkdirSync(dirname(decisionsPath), {recursive: true});
  if (!existsSync(decisionsPath)) {
    writeFileSync(
      decisionsPath,
      '# Architecture Decisions (Append-Only ADR)\n\n',
      'utf8',
    );
  }
  const stamp = new Date().toISOString();
  const block = [
    '',
    `## ${input.adrId}: ${input.title.trim()} (${stamp.slice(0, 10)})`,
    `- **Decided By**: ${input.decidedBy.trim()}`,
    `- **Decision**: ${input.decision.trim()}`,
    `- **Rationale**: ${input.rationale.trim()}`,
    input.rejectedAlternative?.trim()
      ? `- **Rejected Alternative**: ${input.rejectedAlternative.trim()}`
      : '',
    `- **Recorded At**: ${stamp}`,
    '',
  ]
    .filter(line => line !== '')
    .join('\n');
  appendFileSync(decisionsPath, `${block}\n`, 'utf8');
  return decisionsPath;
}
