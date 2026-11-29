export const QUICK_CHAT_BOUND_PAGES = [
  'dashboard',
  'attention',
  'meetings',
  'whiteboards',
  'tasks',
  'notes',
  'workflows',
] as const;

const WORKSPACE_FALLBACK_PAGES = [
  'twin',
  'messages',
  'documents',
  'memory',
  'apps',
  'projects',
  'artifacts',
  'triage',
  'kernels',
  'customize',
] as const;

const QUICK_CHAT_PAGES = [
  ...QUICK_CHAT_BOUND_PAGES,
  ...WORKSPACE_FALLBACK_PAGES,
] as const;

export type QuickChatPage = (typeof QUICK_CHAT_PAGES)[number];
export type QuickChatBoundPage = (typeof QUICK_CHAT_BOUND_PAGES)[number];
export type QuickChatRecordPage = Exclude<
  QuickChatBoundPage,
  'dashboard' | 'workflows'
>;

export interface QuickChatScope {
  readonly page: QuickChatPage;
  readonly recordId?: string;
}

export interface QuickChatRecordSelection {
  readonly id: string;
  readonly title: string;
}

export interface QuickChatAnswer {
  readonly content: string;
  readonly modelLabel: string;
  readonly title: string;
  readonly href: string;
}

export function isQuickChatPage(value: unknown): value is QuickChatPage {
  return QUICK_CHAT_PAGES.some(page => page === value);
}

export function isWorkspaceFallbackPage(value: unknown): boolean {
  return WORKSPACE_FALLBACK_PAGES.some(page => page === value);
}

export function isQuickChatRecordPage(
  value: unknown,
): value is QuickChatRecordPage {
  return (
    value !== 'dashboard' &&
    value !== 'workflows' &&
    QUICK_CHAT_BOUND_PAGES.some(page => page === value)
  );
}

export function quickChatPageLabel(
  page: QuickChatPage,
  language: 'en' | 'zh-CN',
): string {
  const labels: Partial<Record<QuickChatPage, readonly [string, string]>> = {
    dashboard: ['仪表盘', 'Dashboard'],
    attention: ['收件箱列表', 'Inbox list'],
    meetings: ['会议列表', 'Meeting list'],
    whiteboards: ['白板列表', 'Whiteboard list'],
    tasks: ['任务列表', 'Task list'],
    notes: ['笔记列表', 'Notes list'],
    workflows: ['工作流列表', 'Workflow list'],
  };
  return (
    labels[page]?.[language === 'en' ? 1 : 0] ??
    (language === 'en' ? 'Workspace Q&A' : '工作区问答')
  );
}

export function quickChatHref(scope: QuickChatScope): string {
  return scope.recordId
    ? `#${scope.page}/${encodeURIComponent(scope.recordId)}`
    : `#${scope.page}`;
}
