import {listWorkspaceChanges} from '../git/live-workspace-diff.ts';
import {workspaceGit} from '../git/workspace-git.ts';
import {validTestCounts} from '../../shared/acceptance-digest.ts';
import type {ArtifactPin} from '../../shared/v4-types.ts';
import {reviewDocuments} from '../spec-workflow/change-package-documents.ts';
import {sha256Canonical} from '../core/canonical-json.ts';
import {ForgeError} from '../../shared/errors.ts';
import {execFile} from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import {basename, extname, join, relative, resolve, sep} from 'node:path';
import {promisify} from 'node:util';
import type {
  AcceptanceBlockerItem,
  AcceptanceCheckRow,
  AcceptanceDigestPayload,
  AcceptanceEvidenceDoc,
  AcceptanceVisualArtifact,
  ChangeDigestGroup,
  ChangeDigestItem,
  LiveAcceptanceProbeEntry,
} from '../../shared/acceptance-digest.ts';
import {
  needsAnnotationDecision,
  listDocAnnotations,
} from '../spec-workflow/doc-review-annotations.ts';
import {loadWorkspaceExecutionLedger} from '../orchestration/execution-ledger-store.ts';
import type {ChangeExecutionLedger} from '../../shared/execution-ledger.ts';

const execFileAsync = promisify(execFile);

const CHANGELOG_TEMPLATE_MD = `## 变更摘要账单（验收呈现模板）

> 面向人类 30 秒审阅：每文件一句话说清改动目的与影响，附精确行号索引，替代原始红绿 Diff。

### 1. 控制面与核心逻辑
- \`src/main/bots/master-agent.ts#L710-L765\`：开放管家跨项目派发与多 Bot 评审工具。（\`REQ-01\` · \`Task 2.1.1\`）

### 2. 规格评审与门禁
- \`src/main/spec-workflow/doc-review-annotations.ts#L1-L160\`：落盘文档行级批注并在存在未决议 BLOCKING 项时拦截冻结与审批。（\`REQ-02\` · \`Task 1.2.1\`）

### 3. 实机运行证明（Live Runtime Proof）
- **隔离环境**：独立数据目录 + 动态端口 + Commit \`<sha>\`
- **实机探针**：真实启动应用/Agent/服务并发送真实请求，确认退出码 \`0\`、真实响应正文与截图。`;

async function runGit(
  cwd: string,
  args: readonly string[],
): Promise<string | null> {
  try {
    const {stdout} = await execFileAsync('git', [...args], {
      cwd,
      timeout: 8_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

function classifyCategory(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.startsWith('docs/') || lower.endsWith('.md')) return '规格与文档';
  if (
    /(^|[./_-])(?:__tests__|tests?|verify|acceptance|specs?)(?=$|[./_-])/.test(
      lower,
    )
  )
    return '验收与测试';
  if (
    lower.includes('renderer') ||
    lower.includes('components') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.css') ||
    lower.endsWith('.html')
  )
    return '界面与交互';
  if (
    lower.includes('bots/') ||
    lower.includes('session/') ||
    lower.includes('orchestration/') ||
    lower.includes('daemon/')
  )
    return '控制面与调度';
  return '核心实现与配置';
}

function inferNaturalSummary(
  filePath: string,
  status: ChangeDigestItem['status'],
  added: number,
  deleted: number,
  firstAddedSnippet: string,
): string {
  const name = basename(filePath);
  const verb =
    status === 'added'
      ? '新增'
      : status === 'deleted'
        ? '删除废弃模块'
        : '更新';
  const cleanSnippet = firstAddedSnippet
    .replace(
      /^(export\s+)?(async\s+)?(function|class|interface|type|const)\s+/,
      '',
    )
    .replace(/[{(;=].*$/, '')
    .trim();

  if (filePath.endsWith('proposal.md'))
    return `${verb}变更提案（背景、能力范围与 Non-Goals）。`;
  if (filePath.endsWith('prd.md'))
    return `${verb}表格化需求规格与 EARS 验收契约。`;
  if (filePath.endsWith('design.md'))
    return `${verb}技术方案、数据结构与模块边界设计。`;
  if (filePath.endsWith('tasks.md'))
    return `${verb}分阶段 Task x.x.x 与检查点 CP-x 任务账本。`;
  if (filePath.endsWith('test.md'))
    return `${verb}隔离实机验收环境与黑盒探针清单。`;
  if (filePath.endsWith('evidence.md'))
    return `${verb}实机运行验收证据与回执索引。`;
  if (status === 'deleted')
    return `删除废弃文件 \`${name}\`（移除 ${deleted} 行）。`;
  if (
    cleanSnippet &&
    cleanSnippet.length <= 42 &&
    /^[A-Za-z0-9_$-]+$/.test(cleanSnippet)
  ) {
    return `${verb} \`${name}\` 中的 \`${cleanSnippet}\` 相关逻辑（+${added} / -${deleted} 行）。`;
  }
  return `${verb} \`${name}\`（+${added} / -${deleted} 行）。`;
}

interface ParsedDiffInfo {
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly firstSymbolLine: string;
}

function parseUnifiedZeroDiff(rawDiff: string): Map<string, ParsedDiffInfo> {
  const map = new Map<string, ParsedDiffInfo>();
  let currentFile = '';
  for (const line of rawDiff.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      currentFile = '';
    }
    if (!currentFile && line.startsWith('+++ b/')) {
      currentFile = line.slice(6).replace(/\t$/, '');
      continue;
    }
    if (!currentFile) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      const start = Math.max(1, Number(hunk[1]));
      const count = hunk[2] !== undefined ? Number(hunk[2]) : 1;
      const end = Math.max(start, start + Math.max(1, count) - 1);
      const prev = map.get(currentFile);
      if (!prev) {
        map.set(currentFile, {
          lineStart: start,
          lineEnd: end,
          firstSymbolLine: '',
        });
      } else {
        map.set(currentFile, {
          lineStart: Math.min(prev.lineStart, start),
          lineEnd: Math.max(prev.lineEnd, end),
          firstSymbolLine: prev.firstSymbolLine,
        });
      }
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      const prev = map.get(currentFile);
      if (prev && !prev.firstSymbolLine) {
        const trimmed = line.slice(1).trim();
        if (
          /^(export\s+)?(async\s+)?(function|class|interface|type|const)\s+/.test(
            trimmed,
          )
        ) {
          map.set(currentFile, {...prev, firstSymbolLine: trimmed});
        }
      }
    }
  }
  return map;
}

function discoverRunnableProbes(
  workspacePath: string,
): AcceptanceDigestPayload['runnableProbes'] {
  const probes: Array<{
    readonly id: string;
    readonly label: string;
    readonly command: string;
    readonly kind: LiveAcceptanceProbeEntry['kind'];
  }> = [];
  const pkgPath = join(workspacePath, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        readonly scripts?: Record<string, string>;
      };
      const scripts = pkg.scripts ?? {};
      const preferred: Array<{
        key: string;
        label: string;
        kind: LiveAcceptanceProbeEntry['kind'];
      }> = [
        {
          key: 'acceptance',
          label: '实机验收套件 (npm run acceptance)',
          kind: 'ui_browser',
        },
        {key: 'verify', label: '端到端核验 (npm run verify)', kind: 'cli_api'},
        {key: 'test', label: '项目测试套件 (npm test)', kind: 'unit_gate'},
        {
          key: 'typecheck',
          label: '类型检查门禁 (npm run typecheck)',
          kind: 'unit_gate',
        },
        {key: 'build', label: '产物构建核验 (npm run build)', kind: 'cli_api'},
      ];
      for (const item of preferred) {
        if (scripts[item.key]) {
          probes.push({
            id: `script-${item.key}`,
            label: item.label,
            command: item.key === 'test' ? 'npm test' : `npm run ${item.key}`,
            kind: item.kind,
          });
        }
      }
    } catch {
      // ignore invalid package.json
    }
  }
  return probes;
}

function discoverEvidenceProbesFromDocs(
  workspacePath: string,
  changeId: string | null,
): LiveAcceptanceProbeEntry[] {
  const changesDir = join(workspacePath, 'docs', 'changes');
  if (!existsSync(changesDir)) return [];
  const entries = new Map<string, LiveAcceptanceProbeEntry>();
  try {
    if (!changeId) return [];
    const evidencePath = join(changesDir, changeId, 'evidence.md');
    const testPath = join(changesDir, changeId, 'test.md');
    const hasReceipt = existsSync(evidencePath);
    const sourceText = hasReceipt
      ? readFileSync(evidencePath, 'utf8')
      : existsSync(testPath)
        ? readFileSync(testPath, 'utf8')
        : '';
    if (!sourceText) return [];
    for (const line of sourceText.split(/\r?\n/)) {
      const m =
        /^\|\s*`?(PROBE-[A-Za-z0-9_-]+|AC-[A-Za-z0-9_-]+|TC-[A-Za-z0-9_-]+)`?\s*\|\s*([^|]+)\|\s*([^|]*)\|/.exec(
          line.trim(),
        );
      if (!m) continue;
      const id = m[1]!.trim();
      const title = m[2]!.trim();
      const rest = title.toLowerCase();
      const result = m[3]!.trim();
      const status: LiveAcceptanceProbeEntry['status'] = !hasReceipt
        ? 'pending'
        : /^(?:pass(?:ed)?|通过|✅)$/i.test(result)
          ? 'passed'
          : /^(?:fail(?:ed)?|失败|❌)$/i.test(result)
            ? 'failed'
            : 'pending';
      entries.set(id, {
        id,
        title,
        kind: /\b(?:unit|jest|vitest|pytest)\b|单元测试|单测/.test(rest)
          ? 'unit_gate'
          : /\b(?:browser|playwright|chromium|ui)\b|浏览器|截图/.test(rest)
            ? 'ui_browser'
            : /\b(?:agent|bot|mcp)\b|回复/.test(rest)
              ? 'agent_runtime'
              : 'cli_api',
        status,
      });
    }
  } catch {
    // ignore fs scan errors
  }
  return [...entries.values()];
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const MAX_VISUAL_ARTIFACTS = 24;
const MAX_VISUAL_SCAN_DEPTH = 4;

type VisualRole = 'before' | 'after' | 'neutral';

interface RawVisualFile {
  readonly relPath: string;
  readonly fileName: string;
  readonly dirParts: readonly string[];
  readonly stem: string;
  readonly role: VisualRole;
  readonly cleanStem: string;
  readonly slotDirKey: string;
  readonly plainDirKey: string;
  readonly group?: string;
}

function stripBeforeAfterAffix(stem: string): {
  readonly role: VisualRole;
  readonly cleanStem: string;
} {
  const suffixMatch = /^(.+?)[-_.\s]+(before|after)$/i.exec(stem);
  if (suffixMatch) {
    return {
      role: suffixMatch[2]!.toLowerCase() as 'before' | 'after',
      cleanStem: suffixMatch[1]!.trim(),
    };
  }
  const prefixMatch = /^(before|after)[-_.\s]+(.+)$/i.exec(stem);
  if (prefixMatch) {
    return {
      role: prefixMatch[1]!.toLowerCase() as 'before' | 'after',
      cleanStem: prefixMatch[2]!.trim(),
    };
  }
  const middleMatch = /^(.+?)[-_.\s]+(before|after)[-_.\s]+(.+)$/i.exec(stem);
  if (middleMatch) {
    return {
      role: middleMatch[2]!.toLowerCase() as 'before' | 'after',
      cleanStem: `${middleMatch[1]!.trim()}-${middleMatch[3]!.trim()}`,
    };
  }
  return {role: 'neutral', cleanStem: stem};
}

function normalizePairStem(stem: string): string {
  return stem
    .toLowerCase()
    .replace(/[-_.\s]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function inferVisualViewport(
  fileName: string,
  relPath: string,
): 'desktop' | 'mobile' {
  const target = `${fileName} ${relPath}`;
  return /(?:390|mobile|phone)/i.test(target) ? 'mobile' : 'desktop';
}

function inferVisualTheme(
  fileName: string,
  relPath: string,
): 'light' | 'dark' | undefined {
  const fileLower = fileName.toLowerCase();
  if (fileLower.includes('dark')) return 'dark';
  if (fileLower.includes('light')) return 'light';
  const pathLower = relPath.toLowerCase();
  if (pathLower.includes('dark')) return 'dark';
  if (pathLower.includes('light')) return 'light';
  return undefined;
}

function inferVisualGroup(dirParts: readonly string[]): string | undefined {
  const filtered = dirParts.filter(
    part => !/^(?:before|after|docs|changes)$/i.test(part),
  );
  const meaningful = filtered.at(-1);
  return meaningful && meaningful !== 'artifacts' ? meaningful : undefined;
}

function humanizeVisualCaption(
  fileName: string,
  relPath = '',
  overrideRole?: 'before' | 'after',
): string {
  const rawStem = fileName.replace(/\.[^.]+$/, '');
  const {cleanStem} = stripBeforeAfterAffix(rawStem);
  const displayStem = cleanStem || rawStem;
  const lower = displayStem.toLowerCase();
  const viewport = inferVisualViewport(fileName, relPath);
  const theme = inferVisualTheme(fileName, relPath);
  const roleTag =
    overrideRole === 'before'
      ? '改前基线 · '
      : overrideRole === 'after'
        ? '改后效果 · '
        : '';

  if (lower.includes('empty') && viewport === 'mobile')
    return `${roleTag}空态视图（移动端）`;
  if (lower.includes('empty')) return `${roleTag}空态视图（桌面端）`;
  if (lower.includes('data') && viewport === 'mobile')
    return `${roleTag}完整数据态（移动端）`;
  if (lower.includes('data') && lower.includes('desktop'))
    return `${roleTag}完整数据态（桌面端）`;
  if (lower.includes('interaction')) return `${roleTag}核心交互态`;

  const readableName = displayStem
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const metaParts: string[] = [];
  if (theme === 'dark') metaParts.push('暗色');
  else if (theme === 'light') metaParts.push('亮色');
  if (viewport === 'mobile') metaParts.push('移动端');
  else if (lower.includes('desktop')) metaParts.push('桌面端');
  const suffix = metaParts.length ? ` · ${metaParts.join(' / ')}` : '';
  return `${roleTag}${readableName}${suffix}`;
}

function classifyRawVisualFile(relPath: string): RawVisualFile {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/');
  const fileName = segments.at(-1) ?? normalized;
  const dirParts = segments.slice(0, -1);
  const stem = fileName.replace(/\.[^.]+$/, '');

  let dirRole: VisualRole = 'neutral';
  let slotIndex = -1;
  for (let i = dirParts.length - 1; i >= 0; i -= 1) {
    const seg = dirParts[i]!.toLowerCase();
    if (seg === 'before' || seg === 'after') {
      dirRole = seg;
      slotIndex = i;
      break;
    }
  }

  const nameParsed = stripBeforeAfterAffix(stem);
  const role: VisualRole = dirRole !== 'neutral' ? dirRole : nameParsed.role;
  const cleanStem = nameParsed.cleanStem || stem;

  const slotDirParts =
    slotIndex >= 0
      ? dirParts.map((part, idx) => (idx === slotIndex ? '__slot__' : part))
      : [...dirParts];
  const plainDirParts =
    slotIndex >= 0
      ? dirParts.filter((_, idx) => idx !== slotIndex)
      : [...dirParts];

  return {
    relPath: normalized,
    fileName,
    dirParts,
    stem,
    role,
    cleanStem,
    slotDirKey: slotDirParts.join('/').toLowerCase(),
    plainDirKey: plainDirParts.join('/').toLowerCase(),
    group: inferVisualGroup(dirParts),
  };
}

export function availableChanges(workspacePath: string): string[] {
  const docs = join(workspacePath, 'docs');
  const dir = join(docs, 'changes');
  if (
    ![docs, dir].every(path =>
      lstatSync(path, {throwIfNoEntry: false})?.isDirectory(),
    )
  )
    return [];
  return readdirSync(dir, {withFileTypes: true})
    .filter(item => item.isDirectory())
    .map(item => item.name)
    .sort();
}

function discoverEvidenceDocs(
  workspacePath: string,
  changeId: string | null,
): readonly AcceptanceEvidenceDoc[] {
  const docs: AcceptanceEvidenceDoc[] = [];
  const basePrefix = changeId ? `docs/changes/${changeId}` : 'docs';
  const candidates: Array<{
    id: string;
    title: string;
    subtitle: string;
    paths: string[];
  }> = [
    {
      id: 'test-md',
      title: 'test.md',
      subtitle: '测试计划及验收矩阵',
      paths: [`${basePrefix}/test.md`, 'docs/test.md', 'test.md'],
    },
    {
      id: 'evidence-md',
      title: 'evidence.md',
      subtitle: '实际命令、执行结果及证据索引',
      paths: [`${basePrefix}/evidence.md`, 'docs/evidence.md', 'evidence.md'],
    },
    {
      id: 'test-report-json',
      title: 'test-report.json',
      subtitle: '结构化测试框架执行结果',
      paths: [
        `${basePrefix}/test-report.json`,
        'artifacts/test-report.json',
        '.qa-artifacts/test-report.json',
        'test-report.json',
      ],
    },
    {
      id: 'execution-ledger-json',
      title: 'execution-ledger.json',
      subtitle: '细粒度节点运行日志与 CI 门禁完整存档',
      paths: [`${basePrefix}/execution-ledger.json`],
    },
    {
      id: 'prd-md',
      title: 'prd.md',
      subtitle: '表格化需求规格与验收契约',
      paths: [`${basePrefix}/prd.md`, 'docs/prd.md'],
    },
  ];
  for (const cand of candidates) {
    const found = cand.paths.find(p => existsSync(join(workspacePath, p)));
    if (found) {
      docs.push({
        id: cand.id,
        title: cand.title,
        subtitle: cand.subtitle,
        filePath: found,
        exists: true,
      });
    }
  }
  return docs;
}

export function discoverVisualArtifacts(
  workspacePath: string,
  changeId: string | null,
): readonly AcceptanceVisualArtifact[] {
  const roots = [
    ...(changeId
      ? [
          `docs/changes/${changeId}/visual`,
          `docs/changes/${changeId}/prototype`,
          `docs/changes/${changeId}/artifacts`,
          `docs/changes/${changeId}/screenshots`,
          `docs/changes/${changeId}/evidence`,
        ]
      : []),
    'artifacts',
    'artifacts/visual',
    'artifacts/before',
    'artifacts/after',
    'evidence',
    '.qa-artifacts',
    'screenshots',
  ];
  const rootAbs = resolve(workspacePath);
  let realRoot = rootAbs;
  try {
    realRoot = realpathSync(rootAbs);
  } catch {
    return [];
  }

  const seenPaths = new Set<string>();
  const rawFiles: RawVisualFile[] = [];

  const scanDir = (absDir: string, relDir: string, depth: number) => {
    if (depth > MAX_VISUAL_SCAN_DEPTH) return;
    let realDir: string;
    try {
      realDir = realpathSync(absDir);
    } catch {
      return;
    }
    if (realDir !== realRoot && !realDir.startsWith(`${realRoot}${sep}`)) {
      return;
    }
    let entries;
    try {
      entries = readdirSync(absDir, {withFileTypes: true});
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const childAbs = join(absDir, ent.name);
      const childRel = `${relDir}/${ent.name}`.replace(/\\/g, '/');
      if (ent.isDirectory()) {
        scanDir(childAbs, childRel, depth + 1);
        continue;
      }
      if (!ent.isFile() && !ent.isSymbolicLink()) continue;
      const ext = extname(ent.name).toLowerCase();
      if (!IMAGE_EXTS.has(ext)) continue;
      if (seenPaths.has(childRel)) continue;
      try {
        const realFile = realpathSync(childAbs);
        if (
          realFile !== realRoot &&
          !realFile.startsWith(`${realRoot}${sep}`)
        ) {
          continue;
        }
        if (!lstatSync(realFile).isFile()) continue;
      } catch {
        continue;
      }
      seenPaths.add(childRel);
      rawFiles.push(classifyRawVisualFile(childRel));
    }
  };

  for (const relDir of roots) {
    const absDir = join(rootAbs, relDir);
    if (!existsSync(absDir)) continue;
    scanDir(absDir, relDir, 0);
  }

  const used = new Set<string>();
  const artifacts: AcceptanceVisualArtifact[] = [];

  const bySlotKey = new Map<string, RawVisualFile[]>();
  for (const file of rawFiles) {
    const key = `${file.slotDirKey}::${normalizePairStem(file.cleanStem)}`;
    const bucket = bySlotKey.get(key) ?? [];
    bucket.push(file);
    bySlotKey.set(key, bucket);
  }

  const pushArtifact = (
    primary: RawVisualFile,
    before?: RawVisualFile,
  ): void => {
    used.add(primary.relPath);
    if (before) used.add(before.relPath);
    const viewport = inferVisualViewport(primary.fileName, primary.relPath);
    const theme =
      inferVisualTheme(primary.fileName, primary.relPath) ??
      (before ? inferVisualTheme(before.fileName, before.relPath) : undefined);
    artifacts.push({
      id: `img-${artifacts.length + 1}`,
      fileName: primary.fileName,
      relPath: primary.relPath,
      caption: humanizeVisualCaption(primary.fileName, primary.relPath),
      beforeRelPath: before?.relPath,
      beforeCaption: before
        ? humanizeVisualCaption(before.fileName, before.relPath, 'before')
        : undefined,
      viewport,
      theme,
      group: primary.group ?? before?.group,
    });
  };

  // Pass 1: exact same container/slot directory pairing (before/ + after/, or stem-before + stem-after/stem)
  for (const group of bySlotKey.values()) {
    const afters = group.filter(
      f => f.role === 'after' && !used.has(f.relPath),
    );
    const befores = group.filter(
      f => f.role === 'before' && !used.has(f.relPath),
    );
    const neutrals = group.filter(
      f => f.role === 'neutral' && !used.has(f.relPath),
    );

    if (afters.length > 0 && befores.length > 0) {
      const pairCount = Math.min(afters.length, befores.length);
      for (let i = 0; i < pairCount; i += 1) {
        pushArtifact(afters[i]!, befores[i]!);
      }
    }
    const remainingBefores = befores.filter(f => !used.has(f.relPath));
    if (neutrals.length > 0 && remainingBefores.length > 0) {
      const pairCount = Math.min(neutrals.length, remainingBefores.length);
      for (let i = 0; i < pairCount; i += 1) {
        pushArtifact(neutrals[i]!, remainingBefores[i]!);
      }
    }
  }

  // Pass 2: cross-directory pairing when before/ is paired with a neutral image in its parent dir
  const byPlainKey = new Map<string, RawVisualFile[]>();
  for (const file of rawFiles) {
    if (used.has(file.relPath)) continue;
    const key = `${file.plainDirKey}::${normalizePairStem(file.cleanStem)}`;
    const bucket = byPlainKey.get(key) ?? [];
    bucket.push(file);
    byPlainKey.set(key, bucket);
  }
  for (const group of byPlainKey.values()) {
    const befores = group.filter(
      f => f.role === 'before' && !used.has(f.relPath),
    );
    const targets = group.filter(
      f => f.role !== 'before' && !used.has(f.relPath),
    );
    if (befores.length > 0 && targets.length > 0) {
      const pairCount = Math.min(befores.length, targets.length);
      for (let i = 0; i < pairCount; i += 1) {
        pushArtifact(targets[i]!, befores[i]!);
      }
    }
  }

  // Pass 3: remaining unpaired single visuals
  for (const file of rawFiles) {
    if (used.has(file.relPath)) continue;
    pushArtifact(file);
  }

  // Sort: paired before/after comparisons first, then desktop before mobile, then path order
  artifacts.sort((a, b) => {
    const pairDiff =
      Number(Boolean(b.beforeRelPath)) - Number(Boolean(a.beforeRelPath));
    if (pairDiff !== 0) return pairDiff;
    const vpDiff =
      (a.viewport === 'mobile' ? 1 : 0) - (b.viewport === 'mobile' ? 1 : 0);
    if (vpDiff !== 0) return vpDiff;
    return a.relPath.localeCompare(b.relPath);
  });

  return artifacts.slice(0, MAX_VISUAL_ARTIFACTS).map((item, idx) => ({
    ...item,
    id: `img-${idx + 1}`,
  }));
}

export function resolveWorkspaceVisualArtifactPath(
  workspacePath: string,
  relPath: string,
): {readonly absPath: string; readonly mimeType: string} | null {
  const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (
    !cleaned ||
    cleaned.includes('..') ||
    cleaned.includes('\0') ||
    /^[a-zA-Z]:/.test(cleaned)
  ) {
    return null;
  }
  const ext = extname(cleaned).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) return null;
  const root = resolve(workspacePath);
  const abs = resolve(root, cleaned);
  if (abs !== root && !abs.startsWith(`${root}${sep}`)) return null;
  if (!existsSync(abs)) return null;
  const relCheck = relative(root, abs);
  if (relCheck.startsWith('..') || !relCheck) return null;
  try {
    const realRoot = realpathSync(root);
    const realAbs = realpathSync(abs);
    if (realAbs !== realRoot && !realAbs.startsWith(`${realRoot}${sep}`)) {
      return null;
    }
    if (!lstatSync(realAbs).isFile()) return null;
  } catch {
    return null;
  }
  const mimeType =
    ext === '.png'
      ? 'image/png'
      : ext === '.webp'
        ? 'image/webp'
        : 'image/jpeg';
  return {absPath: abs, mimeType};
}

function buildOverviewSummary(
  workspacePath: string,
  changeId: string | null,
  runnableProbes: AcceptanceDigestPayload['runnableProbes'],
  docProbes: readonly LiveAcceptanceProbeEntry[],
  visualArtifacts: readonly AcceptanceVisualArtifact[],
  annotationGate: AcceptanceDigestPayload['annotationGate'],
  ledger: ChangeExecutionLedger | null,
): {
  readonly checks: readonly AcceptanceCheckRow[];
  readonly autoTestSummary: {readonly passed: number; readonly total: number};
  readonly objectiveSummary: {readonly passed: number; readonly total: number};
  readonly humanConfirmItems: readonly string[];
} {
  const evidencePath = changeId
    ? join(workspacePath, 'docs', 'changes', changeId, 'evidence.md')
    : '';
  const evidenceText =
    evidencePath && existsSync(evidencePath)
      ? readFileSync(evidencePath, 'utf8')
      : '';
  const review = evidenceText
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line =>
      /^(?:[-*]\s*)?(?:(?:independent review|review|独立审查|审查)\s*[:：]\s*)?(?:(?:not\s+)?approved|rejected|pending|changes requested)\b/i.test(
        line,
      ),
    )
    .at(-1);
  const reviewApproved =
    !!review &&
    /^(?:[-*]\s*)?(?:(?:independent review|review|独立审查|审查)\s*[:：]\s*)?approved\s*\(0 blocking\)\s*$/i.test(
      review,
    );
  const hasProbe = (name: string) =>
    runnableProbes.some(p => p.id === 'script-' + name);
  const hasTestScript = hasProbe('test');
  const hasBuildScript = hasProbe('build');
  const hasVisualEvidence = visualArtifacts.length > 0;
  const browserProbes = docProbes.filter(p => p.kind === 'ui_browser');
  const browserStatus = browserProbes.some(p => p.status === 'failed')
    ? 'failed'
    : browserProbes.length && browserProbes.every(p => p.status === 'passed')
      ? 'passed'
      : 'pending';

  const units = docProbes.filter(p => p.kind === 'unit_gate');
  let testPassed = units.filter(p => p.status === 'passed').length;
  let testTotal = units.length;
  const countMatch = [
    ...evidenceText.matchAll(/(\d+)\s*\/\s*(\d+)\s*(?:tests?\b|用例|通过)/gi),
  ].at(-1);
  const counts =
    ledger?.testTotals ??
    (countMatch
      ? {passed: Number(countMatch[1]), total: Number(countMatch[2])}
      : null);
  const invalidCounts =
    !!counts && !validTestCounts(counts.passed, counts.total);
  if (counts && !invalidCounts) {
    testPassed = counts.passed;
    testTotal = counts.total;
  }
  const unitFailed =
    invalidCounts ||
    units.some(p => p.status === 'failed') ||
    (!!counts && testPassed < testTotal);
  const unitPassed = !unitFailed && testTotal > 0 && testPassed === testTotal;
  const ciJobs = ledger?.ciSummary?.jobs ?? [];
  const ciPassedJobs = ciJobs.filter(
    j => j.status === 'passed' && j.exitCode === 0,
  ).length;
  const ciPassed =
    ledger?.ciSummary?.status === 'passed' &&
    ciJobs.length > 0 &&
    ciPassedJobs === ciJobs.length;
  const ciFailed =
    ledger?.ciSummary?.status === 'failed' ||
    ciJobs.some(
      j => j.status === 'failed' || (j.exitCode !== null && j.exitCode !== 0),
    );
  const stageStatus = (stage: 'build' | 'regression') => {
    const jobs = ciJobs.filter(j => j.stage === stage);
    if (
      jobs.some(
        j => j.status === 'failed' || (j.exitCode !== null && j.exitCode !== 0),
      )
    )
      return 'failed';
    return jobs.length &&
      jobs.every(j => j.status === 'passed' && j.exitCode === 0)
      ? 'passed'
      : 'pending';
  };
  const build = stageStatus('build');
  const regression = stageStatus('regression');
  const ciDurSec = ledger?.ciSummary?.totalDurationMs
    ? `${(ledger.ciSummary.totalDurationMs / 1000).toFixed(1)}s`
    : '';

  const checks: AcceptanceCheckRow[] = [
    {
      id: 'ci_pipeline',
      label: 'CI 流水线门禁（Lint · Type · Build · 回归）',
      status: ciPassed ? 'passed' : ciFailed ? 'failed' : 'pending',
      statusText: ciPassed
        ? `通过 (${ciPassedJobs}/${ciJobs.length} Jobs · ${ciDurSec})`
        : ciFailed
          ? 'CI 失败（阻断交付）'
          : '待运行 CI',
    },
    {
      id: 'build',
      label: '构建检查',
      status: build,
      statusText:
        build === 'passed'
          ? '通过'
          : build === 'failed'
            ? '失败'
            : hasBuildScript
              ? '可运行'
              : '待执行',
      probeId: hasBuildScript ? 'script-build' : undefined,
    },
    {
      id: 'unit',
      label: '单元测试',
      status: unitFailed ? 'failed' : unitPassed ? 'passed' : 'pending',
      statusText: invalidCounts
        ? '计数无效'
        : unitFailed
          ? '失败'
          : unitPassed
            ? '通过 (' + testPassed + '/' + testTotal + ')'
            : hasTestScript
              ? '可运行'
              : '待执行',
      probeId: runnableProbes.find(p => p.id === 'script-test')?.id,
    },
    {
      id: 'integration',
      label: 'Bottom-Up 集成测试',
      status: 'pending',
      statusText: hasProbe('verify') ? '可运行' : '待执行',
      probeId: runnableProbes.find(p => p.id === 'script-verify')?.id,
    },
    {
      id: 'regression',
      label: '回归测试',
      status: regression,
      statusText:
        regression === 'passed'
          ? '通过'
          : regression === 'failed'
            ? '失败'
            : '待执行',
    },
    {
      id: 'browser',
      label: '浏览器功能测试',
      status: browserStatus,
      statusText:
        browserStatus === 'passed'
          ? '通过'
          : browserStatus === 'failed'
            ? '失败'
            : hasProbe('acceptance')
              ? '可运行'
              : '待执行',
      probeId: runnableProbes.find(p => p.id === 'script-acceptance')?.id,
    },
    {
      id: 'independent_review',
      label: '独立代码审查',
      status: !annotationGate.ok
        ? 'failed'
        : reviewApproved
          ? 'passed'
          : 'pending',
      statusText: !annotationGate.ok
        ? `${annotationGate.openBlockingCount + annotationGate.openVetoCount} 条评审意见待处理`
        : reviewApproved
          ? '通过'
          : '待审校',
    },
    {
      id: 'human_visual',
      label: '主观视觉验收',
      status: 'confirm_required',
      statusText: '待确认',
    },
  ];

  const objectiveChecks = checks.filter(c => c.id !== 'human_visual');
  const objectivePassed = objectiveChecks.filter(
    c => c.status === 'passed',
  ).length;
  const objectiveTotal = objectiveChecks.length;
  const humanConfirmItems = [
    '当前界面的配色、字体大小及整体风格是否符合预期。',
    ...(!hasVisualEvidence
      ? [
          '可在「视觉证据」中预览 UI Mock 交互原型并切换 5 类 API 边界态，确认后再进入编码交付。',
        ]
      : []),
  ];

  return {
    checks,
    autoTestSummary: {
      passed: testPassed,
      total: testTotal,
    },
    objectiveSummary: {
      passed: objectivePassed,
      total: objectiveTotal,
    },
    humanConfirmItems,
  };
}

export function acceptanceEvidence(
  workspacePath: string,
  selection?: string | null,
  pins: readonly ArtifactPin[] = [],
) {
  const changeIds = availableChanges(workspacePath);
  if (selection && !changeIds.includes(selection)) {
    throw new ForgeError('CONFLICT', '所选变更包已不存在，请重新选择。', 409);
  }
  const changeId = selection || (changeIds.length === 1 ? changeIds[0]! : null);
  const {gate: annotationGate, annotations} = listDocAnnotations(workspacePath);
  const blockers = annotations.filter(
    a => a.status === 'open' && a.severity !== 'advisory',
  );
  let digest: string | undefined;
  if (changeId && blockers.some(a => a.votes.some(v => v.documentDigest))) {
    try {
      digest = sha256Canonical(reviewDocuments({workspacePath, changeId}));
    } catch {
      /* An unavailable revision cannot establish a match. */
    }
  }
  const openBlockers: AcceptanceBlockerItem[] = blockers.map(a => ({
    id: a.id,
    severity: a.severity === 'veto' ? 'veto' : 'blocking',
    title: a.claim,
    annotation: {
      proposedFix: a.proposedFix || '',
      createdAt: a.createdAt,
      needsDecision: needsAnnotationDecision(a),
      priorVersion: Boolean(
        digest &&
        a.filePath.startsWith('docs/changes/' + changeId + '/') &&
        a.votes.some(v => v.documentDigest) &&
        !a.votes.some(v => v.documentDigest === digest),
      ),
    },
    author: a.raisedByName || a.raisedById,
    filePath: a.filePath,
    lineStart: a.lineStart,
    lineEnd: a.lineEnd,
  }));
  const runnableProbes = discoverRunnableProbes(workspacePath);
  const docProbes = discoverEvidenceProbesFromDocs(workspacePath, changeId);
  const evidenceDocs = discoverEvidenceDocs(workspacePath, changeId);
  const visualArtifacts = discoverVisualArtifacts(workspacePath, changeId);
  const loadedLedger = changeId
    ? loadWorkspaceExecutionLedger(workspacePath, changeId)
    : null;
  const overview = buildOverviewSummary(
    workspacePath,
    changeId,
    runnableProbes,
    docProbes,
    visualArtifacts,
    annotationGate,
    loadedLedger?.ledger ?? null,
  );

  for (const pin of pins) {
    if (pin.surfaceType === 'html_verify' && pin.status !== 'resolved') {
      openBlockers.push({
        id: pin.id,
        revisionPinId: pin.id,
        severity: 'blocking',
        title: pin.promptText,
        author: '退回修改',
      });
    }
  }
  const failures = docProbes.filter(probe => probe.status === 'failed');
  for (const probe of failures) {
    openBlockers.push({
      id: 'probe-' + probe.id,
      severity: 'blocking',
      title: probe.title,
      author: probe.id,
    });
  }
  for (const row of overview.checks) {
    if (
      row.status !== 'failed' ||
      (row.id === 'independent_review' &&
        !annotationGate.ok &&
        openBlockers.length) ||
      (row.id === 'browser' && failures.some(p => p.kind === 'ui_browser')) ||
      (row.id === 'unit' && failures.some(p => p.kind === 'unit_gate'))
    ) {
      continue;
    }
    openBlockers.push({
      id: 'check-' + row.id,
      severity: 'blocking',
      title: row.label,
      author: row.statusText,
    });
  }
  return {
    changeIds,
    changeId,
    annotationGate,
    openBlockers,
    runnableProbes,
    docProbes,
    evidenceDocs,
    visualArtifacts,
    overview,
    loadedLedger,
  };
}

export async function buildAcceptanceDigest(
  workspacePath: string,
  selection?: string | null,
  pins: readonly ArtifactPin[] = [],
): Promise<AcceptanceDigestPayload> {
  const projectName = basename(workspacePath) || workspacePath;
  const {
    changeIds,
    changeId,
    annotationGate,
    openBlockers,
    runnableProbes,
    docProbes,
    evidenceDocs,
    visualArtifacts,
    overview,
    loadedLedger,
  } = acceptanceEvidence(workspacePath, selection, pins);
  const gitRoot = await runGit(workspacePath, ['rev-parse', '--show-toplevel']);
  const isGitRepo =
    !!gitRoot && !relative(gitRoot, realpathSync(workspacePath));
  const head = isGitRepo
    ? await runGit(workspacePath, ['rev-parse', '--short', 'HEAD'])
    : null;
  const headSha = head ?? 'workspace';
  const branch = !isGitRepo
    ? 'non-git'
    : (await runGit(workspacePath, [
        'symbolic-ref',
        '--short',
        '-q',
        'HEAD',
      ])) || 'detached @ ' + headSha;
  const items: ChangeDigestItem[] = [];
  let sourceLabel = '工作区文件扫描';
  if (isGitRepo) {
    const {files} = await listWorkspaceChanges(workspacePath);
    const history = !!head && files.length === 0;
    const operation = history
      ? ['show', '--format=', '--first-parent']
      : ['diff'];
    sourceLabel = history
      ? '最近一次提交 (' + headSha + ')'
      : '当前工作区未提交改动';
    const rawDiff = head
      ? await runGit(workspacePath, [
          '-c',
          'core.quotePath=false',
          ...operation,
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          '--src-prefix=a/',
          '--dst-prefix=b/',
          '--unified=0',
          'HEAD',
          '--',
        ])
      : null;
    if (history) {
      const fields = (
        await workspaceGit(workspacePath, [
          ...operation,
          '--numstat',
          '-z',
          'HEAD',
          '--',
        ])
      )
        .toString('utf8')
        .split('\0');
      const types = (
        await workspaceGit(workspacePath, [
          ...operation,
          '--name-status',
          '-z',
          'HEAD',
          '--',
        ])
      )
        .toString('utf8')
        .split('\0');
      const byPath = new Map<string, string>();
      for (let i = 0; i < types.length - 1;) {
        const type = types[i++]!;
        if (/^[RC]/.test(type)) {
          i++;
        }
        byPath.set(types[i++]!, type);
      }
      for (let i = 0; i < fields.length - 1;) {
        const entry = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[i++]!);
        if (!entry) {
          continue;
        }
        const previousPath = entry[3] ? undefined : fields[i++];
        const path = entry[3] || fields[i++];
        if (!path) {
          continue;
        }
        const type = byPath.get(path);
        files.push({
          path,
          previousPath,
          status: previousPath
            ? 'R'
            : type === 'A'
              ? 'A'
              : type === 'D'
                ? 'D'
                : 'M',
          added: Number(entry[1]) || 0,
          removed: Number(entry[2]) || 0,
        });
      }
    }
    const diffMeta = parseUnifiedZeroDiff(rawDiff ?? '');
    for (const {
      path: filePath,
      previousPath,
      status,
      added,
      removed,
    } of files) {
      const st =
        status === 'R'
          ? 'renamed'
          : status === 'D'
            ? 'deleted'
            : status === 'A' || status === 'U'
              ? 'added'
              : 'modified';
      const meta = diffMeta.get(filePath);
      items.push({
        filePath,
        previousPath,
        lineStart: meta?.lineStart ?? 1,
        lineEnd: meta?.lineEnd ?? Math.max(1, added ?? 0),
        status: st,
        addedLines: added ?? 0,
        deletedLines: removed ?? 0,
        summary: previousPath
          ? '重命名 ' + previousPath + ' → ' + filePath
          : added === null
            ? '变更 ' + filePath + '（无行统计）'
            : inferNaturalSummary(
                filePath,
                st,
                added,
                removed ?? 0,
                meta?.firstSymbolLine ?? '',
              ),
      });
    }
  }
  if (!isGitRepo && changeId) {
    const changesDir = join(workspacePath, 'docs', 'changes', changeId);
    if (existsSync(changesDir)) {
      sourceLabel = '项目 OpenSpec 文档包';
      const walk = (dir: string, relBase: string) => {
        for (const ent of readdirSync(dir, {withFileTypes: true})) {
          const full = join(dir, ent.name);
          const rel = `${relBase}/${ent.name}`;
          if (ent.isDirectory()) {
            walk(full, rel);
          } else if (ent.name.endsWith('.md')) {
            const lines = readFileSync(full, 'utf8').split(/\r?\n/).length;
            items.push({
              filePath: rel,
              lineStart: 1,
              lineEnd: lines,
              status: 'existing',
              addedLines: 0,
              deletedLines: 0,
              summary: '文档 ' + rel,
            });
          }
        }
      };
      walk(changesDir, 'docs/changes/' + changeId);
    }
  }

  const grouped = new Map<string, ChangeDigestItem[]>();
  for (const item of items) {
    const cat = classifyCategory(item.filePath);
    const list = grouped.get(cat) ?? [];
    list.push(item);
    grouped.set(cat, list);
  }
  const groups: ChangeDigestGroup[] = [...grouped.entries()].map(
    ([category, list]) => ({category, items: list}),
  );

  return {
    projectName,
    changeIds,
    changeId,
    workspacePath,
    isGitRepo,
    branch,
    headSha,
    sourceLabel,
    annotationGate,
    groups,
    totalFiles: items.length,
    liveProbes: docProbes,
    runnableProbes,
    evidenceDocs,
    visualArtifacts,
    overviewChecks: overview.checks,
    openBlockers,
    humanConfirmItems: overview.humanConfirmItems,
    autoTestSummary: overview.autoTestSummary,
    objectiveSummary: overview.objectiveSummary,
    ciSummary: loadedLedger?.ledger.ciSummary ?? null,
    markdownTemplate: CHANGELOG_TEMPLATE_MD,
  };
}

export async function runLiveAcceptanceProbe(
  workspacePath: string,
  probeId: string,
): Promise<LiveAcceptanceProbeEntry> {
  const runnable = discoverRunnableProbes(workspacePath);
  const matched = runnable.find(p => p.id === probeId);
  if (!matched) {
    return {
      id: probeId,
      title: probeId,
      kind: 'cli_api',
      status: 'failed',
      exitCode: 1,
      durationMs: 0,
      outputExcerpt:
        '未找到匹配的已登记验收脚本，请确认目标项目 package.json 中已声明对应脚本。',
      ranAt: new Date().toISOString(),
    };
  }

  const started = Date.now();
  const isWin = process.platform === 'win32';
  const bin = isWin ? 'cmd.exe' : 'sh';
  const args = isWin
    ? ['/d', '/s', '/c', matched.command]
    : ['-lc', matched.command];
  try {
    const {stdout, stderr} = await execFileAsync(bin, args, {
      cwd: workspacePath,
      timeout: 90_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env: {
        ...process.env,
        CI: '1',
        HARNESSLESS_ACCEPTANCE_ISOLATED: '1',
      },
    });
    const merged = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
    const tail = merged.split(/\r?\n/).slice(-14).join('\n');
    return {
      id: matched.id,
      title: matched.label,
      kind: matched.kind,
      command: matched.command,
      status: 'passed',
      exitCode: 0,
      durationMs: Date.now() - started,
      outputExcerpt: tail || '(退出码 0，无额外输出)',
      ranAt: new Date().toISOString(),
    };
  } catch (err) {
    const e = err as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    const merged = [e.stdout?.trim(), e.stderr?.trim(), e.message?.trim()]
      .filter(Boolean)
      .join('\n');
    const tail = merged.split(/\r?\n/).slice(-14).join('\n');
    return {
      id: matched.id,
      title: matched.label,
      kind: matched.kind,
      command: matched.command,
      status: 'failed',
      exitCode: typeof e.code === 'number' ? e.code : 1,
      durationMs: Date.now() - started,
      outputExcerpt: tail || '执行失败',
      ranAt: new Date().toISOString(),
    };
  }
}
