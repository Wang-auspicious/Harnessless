import {toolIdentifier} from '../../../../shared/tool-identifier.ts';
export {toolIdentifier};
/**
 * Natural-language tool-call consolidation and streaming timing utilities
 * for calm, low-noise conversation streams.
 */

export type SummaryOutcome =
  'succeeded' | 'failed' | 'blocked' | 'stopped' | 'pending';
export type SummaryLocale = 'en' | 'zh-CN';

export interface SummaryCall {
  readonly category?: string;
  readonly key: string;
  readonly filePath?: string;
  readonly outcome?: SummaryOutcome;
}

export interface SummaryPart {
  readonly verb: string;
  readonly meta?: string;
  readonly plainMeta?: string;
  readonly count: number;
  readonly failed?: number;
  readonly blocked?: number;
  readonly stopped?: number;
  readonly isError?: boolean;
}

type WordEntry = readonly [string, string, string?];

const EN_WORDS = {
  read: ['Read', 'a file', '# files'],
  view: ['Viewed', 'a file', '# files'],
  write: ['Created', 'a file', '# files'],
  edit: ['Edited', 'a file', '# files'],
  bash: ['Ran', 'a command', '# commands'],
  grep: ['Searched', 'code'],
  glob: ['Found', 'files'],
  web: ['Searched', 'the web'],
  task_update: ['Updated', 'a task', '# tasks'],
  task: ['Dispatched', 'a thread', '# threads'],
  todo: ['Updated', 'plan'],
  projects: ['Listed', 'workspace projects'],
  probe: ['Inspected', 'a repository', '# repositories'],
  steer: ['Steered', 'a thread', '# threads'],
  inspect: ['Inspected', 'thread activity', 'thread activity # times'],
  verify: ['Ran', 'a check', '# checks'],
  workflow: ['Performed', 'a workflow operation', '# workflow operations'],
  note: ['Saved', 'a note or decision', '# notes or decisions'],
  fetch: ['Fetched', 'a page', '# pages'],
  skill: ['Ran', 'a skill', '# skills'],
  tool_search: ['Loaded', 'tools'],
  uncategorized: ['Used', 'a tool', '# tools'],
} as const satisfies Record<string, WordEntry>;

type Category = keyof typeof EN_WORDS;

const ZH_WORDS: Record<Category, WordEntry> = {
  read: ['读取了', '1 个文件', '# 个文件'],
  view: ['查看了', '1 个文件', '# 个文件'],
  write: ['创建了', '1 个文件', '# 个文件'],
  edit: ['编辑了', '1 个文件', '# 个文件'],
  bash: ['执行了', '1 条命令', '# 条命令'],
  grep: ['搜索了', '代码'],
  glob: ['查找了', '文件'],
  web: ['检索了', '网页'],
  task_update: ['更新了', '1 个任务', '# 个任务'],
  task: ['调度了', '1 个线程', '# 个线程'],
  todo: ['更新了', '计划'],
  projects: ['列出了', '工作区项目'],
  probe: ['检查了', '1 个仓库', '# 个仓库'],
  steer: ['下发了', '1 条返修或调度指令', '# 条返修或调度指令'],
  inspect: ['查询了', '1 次线程信息', '# 次线程信息'],
  verify: ['执行了', '1 项核查', '# 项核查'],
  workflow: ['处理了', '1 项需求操作', '# 项需求操作'],
  note: ['保存了', '1 条笔记或决策', '# 条笔记或决策'],
  fetch: ['获取了', '1 个页面', '# 个页面'],
  skill: ['调用了', '1 个技能', '# 个技能'],
  tool_search: ['加载了', '工具'],
  uncategorized: ['调用了', '1 个工具', '# 个工具'],
};

// Tool identifiers are protocol fields. Match complete words so "thread" cannot become "read".
const TOOL_CATEGORIES: Readonly<Record<string, Category>> = {
  workspace_list_projects: 'projects',
  workspace_probe_repo: 'probe',
  repo_inspect: 'probe',
  qa_acceptance_run: 'verify',
  verify_run_gates: 'verify',
  thread_verify_claim: 'verify',
  thread_audit_turn: 'verify',
  thread_list_status: 'inspect',
  thread_resume: 'steer',
  thread_reassign: 'steer',
  thread_reply: 'steer',
  thread_read_mailbox: 'inspect',
  thread_inspect_trace: 'inspect',
  thread_inspect_diff: 'inspect',
  thread_read_report: 'inspect',
  review_list_directory: 'glob',
  thread_spawn: 'task',
  task_upsert: 'task_update',
  thread_steer: 'steer',
  note_or_adr_write: 'note',
  spec_workflow_run: 'workflow',
  decision_ask: 'note',
  bash: 'bash',
  bashtool: 'bash',
  sh: 'bash',
  shell: 'bash',
  powershell: 'bash',
  pwsh: 'bash',
  cmd: 'bash',
  exec_command: 'bash',
  command_execution: 'bash',
  read: 'read',
  read_file: 'read',
  view: 'view',
  edit: 'edit',
  multiedit: 'edit',
  apply_patch: 'edit',
  write: 'write',
  notebookedit: 'edit',
  grep: 'grep',
  glob: 'glob',
  find: 'glob',
  ls: 'glob',
  webfetch: 'fetch',
  websearch: 'web',
  fetch: 'fetch',
  agent: 'task',
  task: 'task',
  start_session: 'task',
  startsession: 'task',
  skill: 'skill',
  run_skill: 'skill',
  toolsearch: 'tool_search',
  tool_search: 'tool_search',
  load_tools: 'tool_search',
  todowrite: 'todo',
  update_plan: 'todo',
  plan_update: 'todo',
};

export function inferToolCategory(name: string): Category {
  const id = toolIdentifier(name);
  if (Object.hasOwn(TOOL_CATEGORIES, id)) return TOOL_CATEGORIES[id]!;
  const words = id.split(/[_-]+/);
  if (
    words.includes('thread') ||
    words.includes('agent') ||
    words.includes('spawn')
  )
    return 'task';
  if (
    words.includes('read') ||
    words.includes('view') ||
    words.includes('open')
  )
    return 'read';
  if (
    words.includes('edit') ||
    words.includes('patch') ||
    words.includes('diff')
  )
    return 'edit';
  if (words.includes('write') || words.includes('create')) return 'write';
  if (words.includes('search') || words.includes('grep')) return 'grep';
  if (words.includes('list') || words.includes('find')) return 'glob';
  return 'uncategorized';
}

export function summarizeToolCallsText(
  calls: readonly SummaryCall[],
  locale: SummaryLocale = 'zh-CN',
): {text: string; hasError: boolean; parts: SummaryPart[]} {
  if (calls.length === 0) {
    return {text: '', hasError: false, parts: []};
  }
  const FILE_CATS = new Set<Category>(['read', 'view', 'write', 'edit']);
  const groups = new Map<Category, Map<string, SummaryOutcome | undefined>>();
  for (const call of calls) {
    const cat =
      call.category && Object.hasOwn(EN_WORDS, call.category)
        ? (call.category as Category)
        : inferToolCategory(call.category ?? call.key);
    let map = groups.get(cat);
    if (!map) {
      map = new Map();
      groups.set(cat, map);
    }
    const dedupeKey =
      FILE_CATS.has(cat) && call.filePath?.trim()
        ? call.filePath.trim().replaceAll('\\', '/').toLowerCase()
        : call.key;
    const prev = map.get(dedupeKey);
    const next =
      prev === 'failed' || call.outcome === 'failed'
        ? 'failed'
        : prev === 'blocked' || call.outcome === 'blocked'
          ? 'blocked'
          : prev === 'stopped' && call.outcome !== 'succeeded'
            ? 'stopped'
            : (call.outcome ?? prev);
    map.set(dedupeKey, next);
  }

  // Merge multi-op file actions on the exact same single file (e.g. "Read, edited foo.ts").
  if (
    groups.size > 1 &&
    [...groups.keys()].every(cat => FILE_CATS.has(cat)) &&
    [...groups.values()].every(m => m.size === 1)
  ) {
    const uniqueFiles = new Set(
      calls.map(c => c.filePath?.trim().replaceAll('\\', '/')).filter(Boolean),
    );
    if (uniqueFiles.size === 1) {
      const fileName = [...uniqueFiles][0]!.split('/').pop() ?? '';
      const table = locale === 'zh-CN' ? ZH_WORDS : EN_WORDS;
      const verbs = [...groups.keys()].map((cat, idx) => {
        const v = table[cat][0];
        return locale === 'en' && idx > 0 ? v.toLowerCase() : v;
      });
      const failed = calls.filter(c => c.outcome === 'failed').length;
      const text =
        locale === 'en'
          ? `${verbs.join(', ')} ${fileName}${failed ? ` (${failed} failed)` : ''}`
          : `${verbs.join('并')} ${fileName}${failed ? `（${failed} 个失败）` : ''}`;
      return {
        text,
        hasError: failed > 0,
        parts: [
          {
            verb: verbs.join(locale === 'en' ? ', ' : '并'),
            meta: fileName,
            plainMeta: fileName,
            count: calls.length,
            ...(failed ? {failed, isError: failed >= calls.length} : {}),
          },
        ],
      };
    }
  }

  const parts: SummaryPart[] = [];
  let hasError = false;
  const table = locale === 'zh-CN' ? ZH_WORDS : EN_WORDS;

  for (const [cat, map] of groups.entries()) {
    const count = map.size;
    const values = [...map.values()];
    const failed = values.filter(v => v === 'failed').length;
    const blocked = values.filter(v => v === 'blocked').length;
    const stopped = values.filter(v => v === 'stopped').length;
    if (failed > 0) hasError = true;
    const [verb, one, many] = table[cat] as WordEntry;
    const baseMeta = (count === 1 || !many ? one : many).replace(
      '#',
      String(count),
    );
    const plainMeta =
      stopped > 0
        ? locale === 'zh-CN'
          ? `${baseMeta}（${stopped} 个已停止）`
          : `${baseMeta} (${stopped} stopped)`
        : baseMeta;
    let meta = plainMeta;
    if (failed > 0 || blocked > 0) {
      const notes =
        locale === 'zh-CN'
          ? [
              ...(failed ? [`${failed} 个失败`] : []),
              ...(blocked ? [`${blocked} 个待批`] : []),
              ...(stopped ? [`${stopped} 个已停止`] : []),
            ].join('，')
          : [
              ...(failed ? [`${failed} failed`] : []),
              ...(blocked ? [`${blocked} blocked`] : []),
              ...(stopped ? [`${stopped} stopped`] : []),
            ].join(', ');
      meta =
        locale === 'zh-CN'
          ? `${baseMeta}（${notes}）`
          : `${baseMeta} (${notes})`;
    }
    parts.push({
      verb,
      meta,
      plainMeta,
      count,
      ...(failed ? {failed} : {}),
      ...(blocked ? {blocked} : {}),
      ...(stopped ? {stopped} : {}),
      ...(failed >= count ? {isError: true} : {}),
    });
  }

  // Code's HO/BO formatter retains four categories. Five or more are
  // the first three plus the number of *calls* in the remaining categories.
  const shortened = parts.length >= 5;
  const visible = shortened ? parts.slice(0, 3) : parts;
  const phrases = visible.map((p, i) => {
    const meta = parts.length === 1 ? p.meta : p.plainMeta;
    const verb = locale === 'en' && i > 0 ? p.verb.toLowerCase() : p.verb;
    return locale === 'en'
      ? `${verb} ${meta ?? ''}`.trim()
      : meta && /^\d/.test(meta)
        ? `${verb} ${meta}`
        : `${verb}${meta ?? ''}`;
  });
  if (shortened) {
    const remaining = parts.slice(3).reduce((count, p) => count + p.count, 0);
    phrases.push(
      locale === 'en'
        ? `and ${remaining} more ${remaining === 1 ? 'action' : 'actions'}`
        : `另有 ${remaining} 项操作`,
    );
  }
  if (parts.length > 1) {
    const failed = parts.reduce((n, p) => n + (p.failed ?? 0), 0);
    const blocked = parts.reduce((n, p) => n + (p.blocked ?? 0), 0);
    if (failed)
      phrases.push(locale === 'en' ? `${failed} failed` : `${failed} 项失败`);
    if (blocked)
      phrases.push(
        locale === 'en' ? `${blocked} blocked` : `${blocked} 项待批`,
      );
  }
  const text = phrases.join(locale === 'en' ? ', ' : '、');
  return {text, hasError, parts};
}

export function formatElapsedTime(elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 2000) {
    return '';
  }
  const totalSeconds = Math.floor(elapsedMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function formatProgressiveThinkingLabel(
  elapsedMs: number,
  locale: SummaryLocale = 'zh-CN',
): string {
  const ms = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  if (locale === 'en') {
    if (ms < 15000) return 'Thinking…';
    if (ms < 30000) return 'Still thinking…';
    if (ms < 45000) return 'Thinking more…';
    if (ms < 60000) return 'Thinking some more…';
    return 'Almost done thinking…';
  }
  if (ms < 15000) return '正在思考…';
  if (ms < 30000) return '仍在推演细节…';
  if (ms < 45000) return '继续深入分析…';
  if (ms < 60000) return '梳理边界条件…';
  return '即将完成思考…';
}
