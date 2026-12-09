import {isProjectSessionId} from '../../../../shared/session-id-prefixes.ts';
import type {
  MasterSession,
  PrdSectionKey,
  SessionStage,
} from '../../api/v4-types.ts';

export type StudioLang = 'zh-CN' | 'en';

export function t(lang: StudioLang, zh: string, en: string): string {
  return lang === 'zh-CN' ? zh : en;
}

const AGENT_NAME_MAP: Readonly<
  Record<string, {readonly zh: string; readonly en: string}>
> = {
  'agent-pm': {zh: '需求分析', en: 'PM'},
  'agent-architect': {zh: '架构师', en: 'Architect'},
  'agent-designer': {zh: '设计师', en: 'Designer'},
  'agent-engineer': {zh: '工程师', en: 'Builder'},
  'agent-reviewer': {zh: '审校员', en: 'Reviewer'},
  'agent-coordinator': {zh: '工程 Bot', en: 'Coordinator'},
  需求分析官: {zh: '需求分析', en: 'PM'},
  系统架构师: {zh: '架构师', en: 'Architect'},
  交互原型师: {zh: '设计师', en: 'Designer'},
  开发工程师: {zh: '工程师', en: 'Builder'},
  独立审校官: {zh: '审校员', en: 'Reviewer'},
  统筹协调官: {zh: '工程 Bot', en: 'Coordinator'},
  周明: {zh: '需求分析', en: 'PM'},
  林舟: {zh: '架构师', en: 'Architect'},
  顾审: {zh: '审校员', en: 'Reviewer'},
  陆行: {zh: '工程师', en: 'Builder'},
  苏简: {zh: '设计师', en: 'Designer'},
  陈序: {zh: '工程 Bot', en: 'Coordinator'},
  技术审校短会: {zh: '审校线程', en: 'Review Thread'},
  'chief-supervisor': {zh: 'Harnessless Bot', en: 'Harnessless Bot'},
  chief: {zh: 'Harnessless Bot', en: 'Harnessless Bot'},
  master: {zh: 'Harnessless Bot', en: 'Harnessless Bot'},
  'architect-lead': {zh: '架构 Bot', en: 'Architect Bot'},
  'core-builder': {zh: '构建 Bot', en: 'Builder Bot'},
  'independent-critic': {zh: '审校 Bot', en: 'Reviewer Bot'},
  'qa-visual-verifier': {zh: 'QA Bot', en: 'QA Bot'},
  工程总管: {zh: 'Harnessless Bot', en: 'Harnessless Bot'},
  'Forge Bot': {zh: 'Harnessless Bot', en: 'Harnessless Bot'},
  'Master Chief': {zh: 'Harnessless Bot', en: 'Harnessless Bot'},
  'Engineering Chief': {zh: 'Harnessless Bot', en: 'Harnessless Bot'},
  架构主官: {zh: '架构 Bot', en: 'Architect Bot'},
  核心构建官: {zh: '构建 Bot', en: 'Builder Bot'},
  可视化与QA验证官: {zh: 'QA Bot', en: 'QA Bot'},
  '你 (研发负责人)': {zh: '你', en: 'You'},
  你: {zh: '你', en: 'You'},
};

const PROFILE_NAME_MAP: Readonly<
  Record<string, {readonly zh: string; readonly en: string}>
> = {
  平衡协同方案: {zh: '平衡协同方案', en: 'Balanced Collaboration'},
  极速省流模式: {zh: '极速省流模式', en: 'Fast Token-Saver'},
  高可靠深度审校: {zh: '高可靠深度审校', en: 'Deep Audit Profile'},
  全本地隐私离线: {zh: '全本地隐私离线', en: 'Local Privacy Mode'},
};

const SECTION_TITLE_MAP: Readonly<
  Record<PrdSectionKey, {readonly zh: string; readonly en: string}>
> = {
  overview: {zh: '1. 背景与核心问题', en: '1. Context & Problem Statement'},
  goals: {zh: '2. 业务目标与非目标', en: '2. Goals & Non-Goals'},
  user_stories: {zh: '3. 核心用户故事与场景', en: '3. Core User Journeys'},
  functional_scope: {
    zh: '4. 功能模块与交互契约',
    en: '4. Functional Design & Contracts',
  },
  architecture: {
    zh: '5. 系统架构与数据流',
    en: '5. System Architecture & Alternatives',
  },
  non_functional: {
    zh: '6. 性能、安全与可靠性指标',
    en: '6. Performance, Security & Reliability',
  },
  acceptance_criteria: {
    zh: '7. 可验证验收标准',
    en: '7. Verifiable Acceptance Criteria',
  },
  open_questions: {
    zh: '8. 待决分叉与风险清单',
    en: '8. Open Questions & Risks',
  },
};

const CHANNEL_LABEL_MAP: Readonly<
  Record<string, {readonly zh: string; readonly en: string}>
> = {
  requirements: {zh: '需求讨论', en: 'requirements'},
  architecture: {zh: '架构与原型', en: 'architecture'},
  review: {zh: '评审验收', en: 'review'},
};

export function localizeAgentName(
  agent: {
    readonly id?: string;
    readonly handle?: string;
    readonly displayName: string;
  },
  lang: StudioLang,
): string {
  const byId = agent.id ? AGENT_NAME_MAP[agent.id] : undefined;
  if (byId) return lang === 'zh-CN' ? byId.zh : byId.en;
  const byName = AGENT_NAME_MAP[agent.displayName];
  if (byName) return lang === 'zh-CN' ? byName.zh : byName.en;
  if (lang === 'en' && /[\u4e00-\u9fff]/.test(agent.displayName)) {
    return agent.handle ? `@${agent.handle}` : 'Specialist Agent';
  }
  return agent.displayName;
}

export function localizeProfileName(name: string, lang: StudioLang): string {
  const hit =
    PROFILE_NAME_MAP[name] ??
    (name === '极速省流方案'
      ? {zh: '极速省流方案', en: 'Fast Token-Saver'}
      : name === '本地离线方案'
        ? {zh: '本地离线方案', en: 'Local Offline Mode'}
        : undefined);
  if (hit) return lang === 'zh-CN' ? hit.zh : hit.en;
  if (lang === 'en' && /[\u4e00-\u9fff]/.test(name)) {
    return 'Custom Profile';
  }
  return name;
}

const PROFILE_DESC_MAP: Readonly<Record<string, string>> = {
  '需求与架构使用主流推理模型，开发与审校分离绑定':
    'Uses frontier reasoning for Docs/Specs with strict Coder/Auditor separation.',
  优先低延迟与高性价比模型完成多轮需求头脑风暴:
    'Prioritizes low-latency models for fast interactive brainstorming and iteration.',
  '仅使用本地 Ollama 模型与本机 CLI 工具':
    'Runs strictly on local Ollama models and locally installed CLI kernels.',
};

export function localizeProfileDescription(
  desc: string,
  lang: StudioLang,
): string {
  if (lang === 'zh-CN') return desc;
  const hit = PROFILE_DESC_MAP[desc];
  if (hit) return hit;
  if (/[\u4e00-\u9fff]/.test(desc)) {
    return 'Multi-agent routing preset for collaborative delivery.';
  }
  return desc;
}

const ROUTING_GROUP_MAP: Readonly<Record<string, string>> = {
  主力深度推理路由: 'Primary Deep Reasoning Route',
  快速起草与摘要路由: 'Fast Drafting & Summary Route',
  长上下文自动分级路由: 'Long-Context Tiered Route',
};

export function localizeRoutingGroupName(
  name: string,
  lang: StudioLang,
): string {
  if (lang === 'zh-CN') return name;
  return (
    ROUTING_GROUP_MAP[name] ??
    (/[\u4e00-\u9fff]/.test(name) ? 'Failover Routing Group' : name)
  );
}

const CONNECTOR_NAME_MAP: Readonly<Record<string, string>> = {
  'Slack 频道双向同步': 'Slack Two-Way Sync',
  'Notion 知识库同步': 'Notion Knowledge Sync',
  'Google Docs 协同文档': 'Google Docs Co-Editing',
};

export function localizeConnectorName(name: string, lang: StudioLang): string {
  if (lang === 'zh-CN') return name;
  return (
    CONNECTOR_NAME_MAP[name] ??
    (/[\u4e00-\u9fff]/.test(name) ? 'External Connector' : name)
  );
}

export function localizeResolvedModelLabel(
  label: string,
  lang: StudioLang,
): string {
  if (lang === 'zh-CN') return label;
  const trimmed = label.trim();
  if (trimmed === '本地规则引擎 (未配置密钥)') {
    return 'Local Rules Engine (No API key)';
  }
  if (trimmed === '本地规则引擎 (未配置角色)') {
    return 'Local Rules Engine (Unbound role)';
  }
  if (trimmed === '本地规则引擎 (未配置外部密钥)') {
    return 'Local Rules Engine (Offline fallback)';
  }
  if (trimmed === '本地规则引擎') return 'Local Rules Engine';
  if (trimmed === '本地编译引擎') return 'Local Spec Compiler';
  if (trimmed === '白板同步引擎') return 'Board Sync Engine';
  if (trimmed === '原型渲染引擎') return 'Mockup Engine';
  if (trimmed === '审校引擎') return 'Audit Engine';
  if (trimmed === '定时唤醒规则') return 'Scheduled Trigger';
  if (trimmed === '决策投票锁定') return 'Decision Vote Locked';
  if (trimmed.endsWith(' · 本地引擎回退')) {
    const prefix = trimmed.slice(0, -' · 本地引擎回退'.length);
    return `${localizeRoutingGroupName(prefix, lang)} · Local fallback`;
  }
  if (trimmed.endsWith(' (未配密钥·本地回退)')) {
    const prefix = trimmed.slice(0, -' (未配密钥·本地回退)'.length);
    return `${prefix} (No key · local fallback)`;
  }
  if (trimmed === '未绑定路由组') return 'No routing group';
  if (/[\u4e00-\u9fff]/.test(trimmed)) return 'Local Engine';
  return trimmed;
}

export function localizeSectionTitle(
  sectionKey: PrdSectionKey,
  fallback: string,
  lang: StudioLang,
): string {
  const mapped = SECTION_TITLE_MAP[sectionKey];
  if (mapped) return lang === 'zh-CN' ? mapped.zh : mapped.en;
  return fallback;
}

export function localizeChannelTitle(
  slug: string,
  fallback: string,
  lang: StudioLang,
): string {
  const mapped = CHANNEL_LABEL_MAP[slug];
  if (mapped) return lang === 'zh-CN' ? mapped.zh : mapped.en;
  if (lang === 'en' && /[\u4e00-\u9fff]/.test(fallback)) {
    return slug || 'general';
  }
  return fallback;
}

export function localizeSessionTitle(title: string, lang: StudioLang): string {
  if (lang === 'zh-CN') return title;
  if (title === '订单风控与审批网关 Demo') {
    return 'Order Risk & Approval Gateway Demo';
  }
  if (/^新会话|^未命名会话/.test(title)) {
    return 'New Session';
  }
  return title;
}

export function workspaceConversationTitle(
  session: MasterSession,
  language: StudioLang,
  title = session.title,
): string {
  const name = title.trim();
  if (session.titleCustomized && name) return name;
  const folder = session.workspacePath
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop();
  if (session.forkParentSessionId) {
    const forkMatch = name.match(/\s*(\(fork(?: \d+)?\)|（分叉）)$/i);
    const forkSuffix = forkMatch?.[1] ?? '(fork)';
    const baseName = name
      .replace(/(?: \(fork(?: \d+)?\)|（分叉）)$/i, '')
      .trim();
    if (
      !baseName ||
      baseName === session.projectName ||
      baseName === folder ||
      /^(?:新对话|新会话|未命名会话|主聊天|new (?:conversation|session)|master chat|untitled)$/i.test(
        baseName,
      )
    ) {
      return `${t(language, '主聊天', 'Master chat')} ${forkSuffix}`;
    }
    return localizeSessionTitle(name, language);
  }
  if (
    !name ||
    /^(?:新对话|新会话|未命名会话|主聊天|new (?:conversation|session)|master chat|untitled)$/i.test(
      name,
    ) ||
    (!isProjectSessionId(session.id) &&
      !session.forkParentSessionId &&
      (name === session.projectName || name === folder))
  ) {
    return !isProjectSessionId(session.id) && !session.forkParentSessionId
      ? t(language, '主聊天', 'Master chat')
      : t(language, '新对话', 'New conversation');
  }
  return localizeSessionTitle(name, language);
}

export function localizeDocTitle(title: string, lang: StudioLang): string {
  if (lang === 'zh-CN') return title;
  return title
    .replace('订单风控与审批网关 Demo', 'Order Risk & Approval Gateway Demo')
    .replace(/\s*·\s*协作 PRD$/, ' · Design Doc');
}

export function localizeStageText(
  stage: SessionStage,
  lang: StudioLang,
): string {
  const map: Record<SessionStage, {readonly zh: string; readonly en: string}> =
    {
      intent: {zh: '需求协同', en: 'Design Doc'},
      spec: {zh: 'Spec 共识', en: 'Spec Locked'},
      tasks: {zh: '任务拆解', en: 'Task Plan'},
      executing: {zh: '并行开发中', en: 'Executing'},
      review: {zh: '交叉审校中', en: 'Review Gate'},
      delivered: {zh: '已交付', en: 'Delivered'},
    };
  const item = map[stage];
  return item ? (lang === 'zh-CN' ? item.zh : item.en) : stage;
}

export function formatRelativeDayLabel(
  isoDate: string,
  lang: StudioLang,
): string {
  const dt = new Date(isoDate);
  if (Number.isNaN(dt.getTime())) {
    return lang === 'zh-CN' ? '今天' : 'Today';
  }
  const now = new Date();
  const sameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate();
  if (sameDay) {
    return lang === 'zh-CN'
      ? `今天 · ${dt.toLocaleDateString('zh-CN', {month: 'long', day: 'numeric', weekday: 'short'})}`
      : `Today · ${dt.toLocaleDateString('en-US', {weekday: 'long', month: 'long', day: 'numeric'})}`;
  }
  return dt.toLocaleDateString(lang === 'zh-CN' ? 'zh-CN' : 'en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
}

const AGENT_BIO_EN: Readonly<Record<string, string>> = {
  'agent-coordinator':
    'PM · Orchestrates parallel Swarm threads, Decision Ledger updates, and human approvals.',
  'agent-pm':
    'PM · Product lead surfacing user journeys, assumptions, and non-goals in the Design Doc.',
  'agent-architect':
    'Architect · Owns module boundaries, data flows, and versioned Spec contracts.',
  'agent-designer':
    'Designer · Interaction designer building live HTML comparisons and canvas flows.',
  'agent-engineer':
    'Builder · Staff engineer implementing isolated worktree slices and unit suites.',
  'agent-reviewer':
    'Reviewer · Independent reviewer enforcing edge-case coverage and anti-self-approval gates.',
};

export function localizeAgentSystemPrompt(
  agent: {readonly id: string; readonly systemPrompt: string},
  lang: StudioLang,
): string {
  if (lang === 'zh-CN') return agent.systemPrompt;
  const mapped = AGENT_BIO_EN[agent.id];
  if (mapped) return mapped;
  if (/[\u4e00-\u9fff]/.test(agent.systemPrompt)) {
    return 'Collaborates in channels, Design Docs, and reviews using its assigned harness or model.';
  }
  return agent.systemPrompt;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function localizeThreadTitle(
  title: string,
  lang: StudioLang,
  botLabel?: string,
): string {
  if (lang === 'zh-CN') return title;
  const known = AGENT_NAME_MAP[title];
  if (known) return known.en;
  if (/[\u4e00-\u9fff]/.test(title)) {
    const cleanBot =
      botLabel && !/[\u4e00-\u9fff]/.test(botLabel) ? botLabel : '';
    return cleanBot ? `${cleanBot} Thread` : 'Worker Thread';
  }
  return title;
}

export function localizeThreadDetail(text: string, lang: StudioLang): string {
  if (lang === 'zh-CN' || !text) return text;
  if (/[\u4e00-\u9fff]/.test(text)) {
    return '';
  }
  return text;
}
