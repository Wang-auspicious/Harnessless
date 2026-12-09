import type {ShellToolTrace} from '../../../../shared/v4-types.ts';
import {extractToolDescription} from '../../../../shared/tool-description-fields.ts';
import {readWebFetchInput} from '../../../../shared/web-fetch-input.ts';
import {inferToolCategory, toolIdentifier} from '../v4/chat-tool-summary.ts';
import {
  parseSkillTool,
  parseToolSearchResult,
  parseWebFetchOutcome,
  parseWebSearchResult,
} from '../v4/tool-card-parsers.ts';
import {t, type StudioLang} from '../v4/studioLocale.ts';

export interface ToolLabelInput extends Partial<ShellToolTrace> {
  readonly name: string;
  readonly kind?: 'read' | 'edit' | 'bash' | 'search' | 'agent' | 'mcp';
  readonly target?: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly output?: string;
  readonly state: 'pending' | 'busy' | 'done' | 'failed';
  readonly fileChange?: {readonly created?: boolean};
}

export interface FormattedToolLabel {
  readonly verb: string;
  readonly summary: string;
  readonly primarySummary?: boolean;
}

type ToolLabelTuple = readonly [
  enRunning: string,
  enDone: string,
  enFailed: string,
  zhRunning: string,
  zhDone: string,
  zhFailed: string,
];

// Complete EN/ZH verb catalog for all host orchestration and workspace tools.
export const HOST_TOOL_LABELS: Readonly<Record<string, ToolLabelTuple>> = {
  plan_update: [
    'Updating plan',
    'Updated plan',
    'Failed to update plan',
    '正在更新执行计划',
    '已更新执行计划',
    '更新执行计划失败',
  ],
  update_plan: [
    'Updating plan',
    'Updated plan',
    'Failed to update plan',
    '正在更新执行计划',
    '已更新执行计划',
    '更新执行计划失败',
  ],
  todowrite: [
    'Updating checklist',
    'Updated checklist',
    'Failed to update checklist',
    '正在更新待办清单',
    '已更新待办清单',
    '更新待办清单失败',
  ],
  workspace_list_projects: [
    'Listing workspace projects',
    'Listed workspace projects',
    'Failed to list workspace projects',
    '正在列出工作区项目',
    '已列出工作区项目',
    '列出工作区项目失败',
  ],
  workspace_probe_repo: [
    'Inspecting repository',
    'Inspected repository',
    'Failed to inspect repository',
    '正在检视仓库',
    '已检视仓库',
    '检视仓库失败',
  ],
  repo_inspect: [
    'Inspecting repository',
    'Inspected repository',
    'Failed to inspect repository',
    '正在检视仓库',
    '已检视仓库',
    '检视仓库失败',
  ],
  thread_read_report: [
    'Reading worker report',
    'Read worker report',
    'Failed to read worker report',
    '正在读取线程回执',
    '已读取线程回执',
    '读取线程回执失败',
  ],
  thread_list_status: [
    'Checking thread status',
    'Checked thread status',
    'Failed to check thread status',
    '正在查看线程状态',
    '已查看线程状态',
    '查看线程状态失败',
  ],
  thread_fanout_subagents: [
    'Dispatching subtasks',
    'Dispatched subtasks',
    'Failed to dispatch subtasks',
    '正在派发子任务',
    '已派发子任务',
    '派发子任务失败',
  ],
  bot_list: [
    'Listing Bots',
    'Listed Bots',
    'Failed to list Bots',
    '正在查看专职 Bot 列表',
    '已查看专职 Bot 列表',
    '查看专职 Bot 列表失败',
  ],
  bot_wake: [
    'Waking Bot CLI',
    'Woke Bot CLI',
    'Failed to wake Bot CLI',
    '正在唤醒专职 Bot 原生 CLI',
    '已唤醒专职 Bot 原生 CLI',
    '唤醒专职 Bot 原生 CLI 失败',
  ],
  bot_message: [
    'Messaging Bot',
    'Messaged Bot',
    'Failed to message Bot',
    '正在向专职 Bot 发消息',
    '已向专职 Bot 发消息',
    '向专职 Bot 发消息失败',
  ],
  group_convene: [
    'Convening Bot group',
    'Convened Bot group',
    'Failed to convene Bot group',
    '正在拉起 Bot 讨论组',
    '已拉起 Bot 讨论组',
    '拉起 Bot 讨论组失败',
  ],
  group_message: [
    'Posting to Bot group',
    'Posted to Bot group',
    'Failed to post to Bot group',
    '正在向 Bot 讨论组发消息',
    '已向 Bot 讨论组发消息',
    '向 Bot 讨论组发消息失败',
  ],
  thread_spawn: [
    'Starting thread',
    'Started thread',
    'Failed to start thread',
    '正在派发线程',
    '已派发线程',
    '派发线程失败',
  ],
  thread_steer: [
    'Steering thread',
    'Steered thread',
    'Failed to steer thread',
    '正在推进线程',
    '已推进线程',
    '推进线程失败',
  ],
  thread_inspect_diff: [
    'Inspecting thread diff',
    'Inspected thread diff',
    'Failed to inspect thread diff',
    '正在检查线程变更',
    '已检查线程变更',
    '检查线程变更失败',
  ],
  thread_inspect_trace: [
    'Inspecting thread trace',
    'Inspected thread trace',
    'Failed to inspect thread trace',
    '正在查看线程轨迹',
    '已查看线程轨迹',
    '查看线程轨迹失败',
  ],
  thread_audit_turn: [
    'Auditing turn',
    'Audited turn',
    'Failed to audit turn',
    '正在审计回合记录',
    '已审计回合记录',
    '审计回合记录失败',
  ],
  decision_ask: [
    'Requesting decision',
    'Requested decision',
    'Failed to request decision',
    '正在发起决策确认',
    '已发起决策确认',
    '发起决策确认失败',
  ],
  start_session: [
    'Starting session',
    'Started session',
    'Failed to start session',
    '正在启动会话',
    '已启动会话',
    '启动会话失败',
  ],
  turn_wrap_up: [
    'Wrapping up turn',
    'Wrapped up turn',
    'Failed to wrap up turn',
    '正在收尾汇总',
    '已完成收尾汇总',
    '收尾汇总失败',
  ],
  note_or_adr_write: [
    'Saving note or decision',
    'Saved note or decision',
    'Failed to save note or decision',
    '正在保存笔记或决策',
    '已保存笔记或决策',
    '保存笔记或决策失败',
  ],
  note_or_adr_read: [
    'Reading note or decision',
    'Read note or decision',
    'Failed to read note or decision',
    '正在读取笔记或决策',
    '已读取笔记或决策',
    '读取笔记或决策失败',
  ],
  task_upsert: [
    'Updating task',
    'Updated task',
    'Failed to update task',
    '正在登记任务',
    '已登记任务',
    '登记任务失败',
  ],
  task_update: [
    'Updating task',
    'Updated task',
    'Failed to update task',
    '正在更新任务',
    '已更新任务',
    '更新任务失败',
  ],
  task_list: [
    'Listing tasks',
    'Listed tasks',
    'Failed to list tasks',
    '正在查看任务清单',
    '已查看任务清单',
    '查看任务清单失败',
  ],
  meeting_convene: [
    'Convening review meeting',
    'Convened review meeting',
    'Failed to convene meeting',
    '正在发起协作会诊',
    '已发起协作会诊',
    '发起协作会诊失败',
  ],
  inbox_resolve: [
    'Resolving inbox item',
    'Resolved inbox item',
    'Failed to resolve inbox item',
    '正在归档待处理项',
    '已归档待处理项',
    '归档待处理项失败',
  ],
};

const GENERIC_TOOL_VERBS: Readonly<Record<string, ToolLabelTuple>> = {
  read: ['Reading', 'Read', 'Failed to read', '正在读取', '读取了', '未能读取'],
  edit: [
    'Editing',
    'Edited',
    'Failed to edit',
    '正在编辑',
    '编辑了',
    '未能编辑',
  ],
  write: [
    'Writing',
    'Wrote',
    'Failed to write',
    '正在写入',
    '写入了',
    '未能写入',
  ],
  search: [
    'Searching',
    'Searched',
    'Failed to search',
    '正在搜索',
    '搜索了',
    '未能搜索',
  ],
  glob: [
    'Finding files',
    'Found files',
    'Failed to find files',
    '正在查找文件',
    '查找了文件',
    '未能查找文件',
  ],
  fetch: [
    'Fetching',
    'Fetched',
    'Failed to fetch',
    '正在获取',
    '获取了',
    '未能获取',
  ],
  web: [
    'Searching web',
    'Searched web',
    'Failed to search web',
    '正在搜索网页',
    '搜索了网页',
    '未能搜索网页',
  ],
  agent: [
    'Running subtask',
    'Ran subtask',
    'Subtask failed',
    '正在执行子任务',
    '已完成子任务',
    '子任务执行失败',
  ],
  mcp: ['Using', 'Used', 'Failed to use', '正在调用', '调用了', '未能调用'],
};

export function inferToolDisplayKind(
  item: ToolLabelInput,
): NonNullable<ToolLabelInput['kind']> {
  if (item.command !== undefined) return 'bash';
  if (item.kind) return item.kind;
  const cat = inferToolCategory(item.name);
  if (cat === 'bash') return 'bash';
  if (cat === 'edit' || cat === 'write') return 'edit';
  if (cat === 'read' || cat === 'view') return 'read';
  if (cat === 'task' || cat === 'steer') return 'agent';
  if (cat === 'grep' || cat === 'glob' || cat === 'fetch' || cat === 'web') {
    return 'search';
  }
  return 'mcp';
}

function humanizeToolIdentifier(rawName: string): string {
  return rawName
    .replace(/^mcp__.*?__/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
}

function extractTargetFromInput(
  input: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  if (!input) return undefined;
  const keys = [
    'description',
    'toolSummary',
    'url',
    'query',
    'pattern',
    'file_path',
    'filePath',
    'path',
    'title',
    'question',
    'repoId',
    'threadId',
    'taskId',
    'command',
  ] as const;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function defaultShellTitle(
  item: ToolLabelInput,
  language: StudioLang,
): FormattedToolLabel {
  const pending = item.state === 'busy' || item.state === 'pending';
  const failed = item.state === 'failed';
  const verb = failed
    ? t(language, '执行失败', 'Failed to run')
    : pending
      ? t(language, '正在执行', 'Running')
      : t(language, '执行了', 'Ran');
  const command = item.command?.trim() || item.target?.trim() || '';
  return {
    verb,
    summary: command || t(language, '一条命令', 'a command'),
  };
}

export function formatToolLabel(
  item: ToolLabelInput,
  kind: NonNullable<ToolLabelInput['kind']>,
  language: StudioLang,
  formatShell?: (
    shellItem: Partial<ShellToolTrace> & {name: string; state: string},
    lang: StudioLang,
  ) => FormattedToolLabel,
): FormattedToolLabel {
  const skill = parseSkillTool(item.name, item.input, item.target);
  if (skill) {
    const verb =
      item.state === 'failed'
        ? t(language, '调用技能失败', 'Failed to run skill')
        : item.state === 'busy' || item.state === 'pending'
          ? t(language, '正在调用技能', 'Running skill')
          : t(language, '调用了技能', 'Ran skill');
    return {verb, summary: skill.slashName, primarySummary: true};
  }

  const toolSearch = parseToolSearchResult(
    item.name,
    item.input,
    item.output,
    item.target,
  );
  if (toolSearch) {
    const verb =
      item.state === 'failed'
        ? t(language, '加载工具失败', 'Failed to load tools')
        : item.state === 'busy' || item.state === 'pending'
          ? t(language, '正在加载工具', 'Loading tools')
          : t(language, '已加载工具', 'Loaded tools');
    return {
      verb,
      summary: toolSearch.summaryNames,
      primarySummary: true,
    };
  }

  const fetch =
    readWebFetchInput(item.name, item.input) ??
    parseWebFetchOutcome(
      item.name,
      item.input,
      item.output,
      item.target,
      item.state === 'failed',
    );
  if (fetch) {
    return {
      verb:
        item.state === 'done'
          ? t(language, '已获取', 'Fetched')
          : item.state === 'failed'
            ? t(language, '获取失败', 'Failed to fetch')
            : t(language, '正在获取', 'Fetching'),
      summary: fetch.url,
      primarySummary: true,
    };
  }

  const webSearch = parseWebSearchResult(
    item.name,
    item.input,
    item.output,
    item.target,
  );
  if (webSearch && webSearch.query) {
    return {
      verb:
        item.state === 'failed'
          ? t(language, '检索网页失败', 'Failed to search')
          : item.state === 'busy' || item.state === 'pending'
            ? t(language, '正在检索网页', 'Searching')
            : t(language, '检索了', 'Searched'),
      summary: webSearch.query,
      primarySummary: true,
    };
  }

  if (kind === 'bash') {
    const embedded = /^(?:bash|powershell|sh)\s+(.+)$/is.exec(item.name)?.[1];
    const shellDesc =
      item.description?.trim() || extractToolDescription(item.input);
    const shellInput = {
      ...item,
      command: item.command ?? embedded,
      ...(shellDesc ? {description: shellDesc} : {}),
    };
    return formatShell
      ? formatShell(shellInput, language)
      : defaultShellTitle(shellInput, language);
  }

  const id = toolIdentifier(item.name);
  const category = inferToolCategory(item.name);
  const hostEntry = HOST_TOOL_LABELS[id];
  const explicitDesc =
    (kind === 'agent' || kind === 'mcp' || Boolean(hostEntry)) &&
    category !== 'read' &&
    category !== 'edit' &&
    category !== 'write' &&
    category !== 'grep' &&
    category !== 'glob'
      ? item.description?.trim() || extractToolDescription(item.input)
      : undefined;
  if (explicitDesc && !/^chief-[0-9a-f]{10,}$/i.test(explicitDesc)) {
    return item.state === 'failed'
      ? {
          verb: t(language, '执行失败', 'Failed'),
          summary: explicitDesc,
          primarySummary: true,
        }
      : {
          verb: explicitDesc,
          summary: '',
          primarySummary: true,
        };
  }
  const vocab =
    hostEntry ??
    GENERIC_TOOL_VERBS[
      category === 'fetch' ||
      category === 'web' ||
      category === 'write' ||
      category === 'glob'
        ? category
        : kind
    ] ??
    GENERIC_TOOL_VERBS.mcp!;

  const tense =
    item.state === 'failed'
      ? 2
      : item.state === 'busy' || item.state === 'pending'
        ? 0
        : 1;

  if (
    kind === 'edit' &&
    item.fileChange?.created === true &&
    item.state === 'done'
  ) {
    return {verb: t(language, '创建了', 'Created'), summary: item.target ?? ''};
  }

  const verb = vocab[(language === 'en' ? 0 : 3) + tense]!;
  const remainder = item.name.replace(/^\S+(?:\s*·\s*|\s+)/u, '').trim();
  const target = item.target?.trim() || extractTargetFromInput(item.input);

  if (!hostEntry && kind === 'mcp') {
    const humanized = humanizeToolIdentifier(item.name);
    if (humanized && humanized !== 'tool') {
      return {
        verb: `${verb} ${humanized}`,
        summary: target && target !== item.name ? target : '',
      };
    }
  }

  const rawSummary =
    target && toolIdentifier(target) !== id
      ? target
      : remainder !== item.name && remainder !== '(error)'
        ? remainder
        : !hostEntry && (kind === 'mcp' || kind === 'agent')
          ? humanizeToolIdentifier(item.name) || item.name
          : '';

  const cleanedSummary = /^chief-[0-9a-f]{10,}$/i.test(rawSummary.trim())
    ? ''
    : rawSummary.trim();

  return {verb, summary: cleanedSummary};
}
