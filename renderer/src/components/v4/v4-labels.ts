import type {KernelId, SessionStage, TaskNodeRole} from '../../api/v4-types.ts';
import type {StudioLang} from './studioLocale.ts';

export const KERNEL_LABELS: Record<KernelId, string> = {
  master: '统筹协调官',
  'claude-code': 'Claude Code',
  codex: 'Codex CLI',
  'gemini-cli': 'Gemini CLI',
  opencode: 'OpenCode',
  pi: 'Pi CLI',
  'native-api': '直连模型引擎',
};

export const KERNEL_LABELS_EN: Record<KernelId, string> = {
  master: 'Lead Orchestrator',
  'claude-code': 'Claude Code',
  codex: 'Codex CLI',
  'gemini-cli': 'Gemini CLI',
  opencode: 'OpenCode',
  pi: 'Pi CLI',
  'native-api': 'Native Model API',
};

export const ALL_KERNELS: readonly KernelId[] = [
  'codex',
  'claude-code',
  'gemini-cli',
  'opencode',
  'pi',
  'native-api',
];

export const ROLE_LABELS: Record<TaskNodeRole, string> = {
  architect: '系统架构师',
  coder: '开发工程师',
  tester: '质量验证官',
  reviewer: '独立审校官',
  steward: '工程保障官',
};

export const ROLE_LABELS_EN: Record<TaskNodeRole, string> = {
  architect: 'System Architect',
  coder: 'Staff Engineer',
  tester: 'QA & Test Engineer',
  reviewer: 'Independent Auditor',
  steward: 'Infra Steward',
};

export const STAGE_META: Record<
  SessionStage,
  {
    readonly label: string;
    readonly labelEn: string;
    readonly tone: 'clay' | 'success' | 'warning' | 'neutral';
  }
> = {
  intent: {label: '需求协同', labelEn: 'Design Doc', tone: 'neutral'},
  spec: {label: 'Spec 共识', labelEn: 'Spec Locked', tone: 'neutral'},
  tasks: {label: '任务拆解', labelEn: 'Task Plan', tone: 'neutral'},
  executing: {label: '并行开发中', labelEn: 'Executing', tone: 'neutral'},
  review: {label: '交叉审校中', labelEn: 'Review Gate', tone: 'warning'},
  delivered: {label: '已交付', labelEn: 'Delivered', tone: 'success'},
};

export function kernelLabel(
  id: KernelId,
  language: StudioLang = 'zh-CN',
): string {
  const table = language === 'en' ? KERNEL_LABELS_EN : KERNEL_LABELS;
  return table[id] ?? id;
}

export function roleLabel(
  role: TaskNodeRole,
  language: StudioLang = 'zh-CN',
): string {
  const table = language === 'en' ? ROLE_LABELS_EN : ROLE_LABELS;
  return table[role] ?? role;
}

export function stageLabel(
  stage: SessionStage,
  language: StudioLang = 'zh-CN',
): string {
  const meta = STAGE_META[stage];
  if (!meta) return stage;
  return language === 'en' ? meta.labelEn : meta.label;
}

export function sessionStatusDot(
  stage: SessionStage,
  hasFailedTask?: boolean,
): 'active' | 'done' | 'awaiting' | 'failed' {
  if (hasFailedTask) {
    return 'failed';
  }
  if (stage === 'delivered') {
    return 'done';
  }
  if (stage === 'spec' || stage === 'review') {
    return 'awaiting';
  }
  return 'active';
}
