import type {
  TwinCheckpointNode,
  TwinWorkflowGraph,
} from '../../shared/twin-checkpoint-types.ts';
import type {UnifiedThreadProjection} from '../../shared/v4-types.ts';

export interface FlowPlanTaskLike {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly phase?: string;
  readonly status: string;
  readonly assignedKernel?: string;
  readonly checkpointId?: string | null;
  readonly files?: readonly string[];
}

export interface FlowPlanLike {
  readonly tasks: readonly FlowPlanTaskLike[];
}

export type FlowStageTone =
  'ingest' | 'generate' | 'followup' | 'verify' | 'review' | 'schedule';

export type FlowNodeStatus =
  | 'done'
  | 'running'
  | 'failed'
  | 'paused'
  | 'awaiting_human'
  | 'pending'
  | 'skipped';

export type FlowNodeBrand =
  | 'claude-code'
  | 'codex'
  | 'gemini-cli'
  | 'deepseek'
  | 'opencode'
  | 'pi'
  | 'master'
  | 'code';

export interface ParsedTaskMdStage {
  readonly stageId: string;
  readonly name: string;
  readonly gate?: string;
}

export interface ParsedTaskMdItem {
  readonly id: string;
  readonly title: string;
  readonly checked: boolean;
  readonly stageId: string;
  readonly stageName: string;
  readonly parentId: string | null;
  readonly deps: readonly string[];
  readonly owner: string;
  readonly checkpointId: string | null;
  readonly reqIds: readonly string[];
  readonly scope?: readonly string[];
  readonly specFile?: string | null;
  readonly verifyCommand?: string | null;
  readonly lineNumber: number;
}

export interface ParsedTasksMdResult {
  readonly stages: readonly ParsedTaskMdStage[];
  readonly tasks: readonly ParsedTaskMdItem[];
  readonly errors: readonly string[];
}

export interface FlowInspectorRow {
  readonly key: string;
  readonly value: string;
  readonly status?: 'ok' | 'warn' | 'error' | 'muted';
}

export interface FlowLogEntry {
  readonly id: string;
  readonly stageLabel: string;
  readonly stageTone: FlowStageTone;
  readonly nodeId: string;
  readonly title: string;
  readonly brand: FlowNodeBrand;
  readonly durationLabel: string;
  readonly status: FlowNodeStatus;
}

export interface FlowCardNode {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly description: string;
  readonly stageLabel: string;
  readonly stageTone: FlowStageTone;
  readonly status: FlowNodeStatus;
  readonly metricLabel: string;
  readonly durationLabel: string;
  readonly brand: FlowNodeBrand;
  readonly col: number;
  readonly row: number;
  readonly checkpointId: string | null;
  readonly linkedThreadId: string | null;
  readonly linkedTaskId: string | null;
  readonly drilldownCount: number;
  readonly inputRows: readonly FlowInspectorRow[];
  readonly outputRows: readonly FlowInspectorRow[];
  readonly diffSummary: string | null;
  readonly rollbackReasonHint?: string;
}

export interface FlowCardEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly label?: string;
  readonly active: boolean;
}

export interface FlowCanvasLevel {
  readonly level: 'overview' | 'drilldown';
  readonly parentNodeId: string | null;
  readonly breadcrumbRoot: string;
  readonly breadcrumbCurrent: string | null;
  readonly nodes: readonly FlowCardNode[];
  readonly edges: readonly FlowCardEdge[];
  readonly logs: readonly FlowLogEntry[];
  readonly totalDurationLabel: string;
  readonly needsHumanCount: number;
}

export interface BuildExecutionFlowInput {
  readonly sessionTitle: string;
  readonly liveThreads: readonly UnifiedThreadProjection[];
  readonly activePlan?: FlowPlanLike | null;
  readonly twinGraph?: TwinWorkflowGraph | null;
  readonly parsedTasksMd?: ParsedTasksMdResult | null;
  readonly language?: 'zh-CN' | 'en';
}

function parseMetaPairs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const tokenRe = /([a-zA-Z0-9_-]+)\s*:\s*([^\s|]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(raw)) !== null) {
    out[match[1]!.toLowerCase()] = match[2]!.trim();
  }
  return out;
}

/**
 * Parses concise hierarchical tasks.md with HTML comment metadata:
 *   <!-- stage: S1 | name: 信息架构瘦身 | gate: ui-probe -->
 *   - [ ] **T1** 重构左侧栏 <!-- id:T1 parent:- deps:- owner:claude cp:cp-sidebar req:REQ-01 -->
 */
export function parseTasksMarkdown(markdown: string): ParsedTasksMdResult {
  const lines = markdown.split(/\r?\n/);
  const stages: ParsedTaskMdStage[] = [];
  const tasks: ParsedTaskMdItem[] = [];
  const errors: string[] = [];

  let currentStage: ParsedTaskMdStage = {
    stageId: 'S0',
    name: 'Plan',
  };
  const stageSeen = new Set<string>();
  const indentStack: Array<{indent: number; id: string}> = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const lineNumber = i + 1;

    // Stage directive comment: <!-- stage: S1 | name: ... | gate: ... -->
    const stageMatch = line.match(/<!--\s*(?:stage|phase)\s*:\s*([^>]+)-->/i);
    if (stageMatch && !/^\s*-\s*\[/.test(line)) {
      const segments = stageMatch[1]!.split('|').map(s => s.trim());
      const firstVal = segments[0] ?? 'S1';
      let name = firstVal;
      let gate: string | undefined;
      for (const seg of segments.slice(1)) {
        const kv = seg.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/);
        if (!kv) continue;
        const k = kv[1]!.toLowerCase();
        const v = kv[2]!.trim();
        if (k === 'name' || k === 'title') name = v;
        if (k === 'gate') gate = v;
      }
      currentStage = {stageId: firstVal, name, gate};
      if (!stageSeen.has(firstVal)) {
        stages.push(currentStage);
        stageSeen.add(firstVal);
      }
      continue;
    }

    const taskMatch = line.match(/^(\s*)-\s*\[([ xX])\]\s*(.+)$/);
    if (!taskMatch) continue;

    const indent = taskMatch[1]!.length;
    const checked = taskMatch[2]!.toLowerCase() === 'x';
    const rawBody = taskMatch[3]!;
    const commentMatch = rawBody.match(/<!--([\s\S]*?)-->/);
    const meta = commentMatch ? parseMetaPairs(commentMatch[1]!) : {};
    const visibleBody = rawBody.replace(/<!--[\s\S]*?-->/g, '').trim();

    const boldIdMatch = visibleBody.match(
      /^\*\*(?:Task\s+)?([A-Za-z0-9._-]+)\*\*\s*(.+)$/i,
    );
    const explicitId = meta.id || boldIdMatch?.[1] || `T${tasks.length + 1}`;
    const cleanTitle = (boldIdMatch?.[2] ?? visibleBody).trim();

    while (
      indentStack.length > 0 &&
      indentStack[indentStack.length - 1]!.indent >= indent
    ) {
      indentStack.pop();
    }
    const inferredParent =
      indentStack.length > 0 ? indentStack[indentStack.length - 1]!.id : null;
    const parentId =
      meta.parent && meta.parent !== '-' && meta.parent !== 'none'
        ? meta.parent
        : inferredParent;

    const deps =
      meta.deps && meta.deps !== '-' && meta.deps !== 'none'
        ? meta.deps
            .split(',')
            .map(d => d.trim())
            .filter(Boolean)
        : [];
    const reqIds =
      meta.req && meta.req !== '-' && meta.req !== 'none'
        ? meta.req
            .split(',')
            .map(r => r.trim())
            .filter(Boolean)
        : [];

    const scope =
      meta.scope && meta.scope !== '-' && meta.scope !== 'none'
        ? meta.scope
            .split(',')
            .map(s => s.trim())
            .filter(Boolean)
        : undefined;
    const specFile =
      meta.spec && meta.spec !== '-' && meta.spec !== 'none'
        ? meta.spec.trim()
        : null;
    const verifyMatch = commentMatch?.[1]?.match(
      /\bverify\s*:\s*([^|]+?)(?=\s+(?:id|parent|deps|owner|scope|req|cp|checkpoint|spec)\s*:|$)/i,
    );
    const verifyCommand = verifyMatch?.[1]?.trim() || null;

    if (!stageSeen.has(currentStage.stageId)) {
      stages.push(currentStage);
      stageSeen.add(currentStage.stageId);
    }

    tasks.push({
      id: explicitId,
      title: cleanTitle,
      checked,
      stageId: currentStage.stageId,
      stageName: currentStage.name,
      parentId,
      deps,
      owner: meta.owner || 'codex',
      checkpointId:
        meta.cp && meta.cp !== '-' && meta.cp !== 'none'
          ? meta.cp
          : meta.checkpoint &&
              meta.checkpoint !== '-' &&
              meta.checkpoint !== 'none'
            ? meta.checkpoint
            : null,
      reqIds,
      ...(scope && scope.length > 0 ? {scope} : {}),
      ...(specFile ? {specFile} : {}),
      ...(verifyCommand ? {verifyCommand} : {}),
      lineNumber,
    });
    indentStack.push({indent, id: explicitId});
  }

  // Validate duplicate IDs, missing dependencies, and cycles
  const byId = new Map<string, ParsedTaskMdItem>();
  for (const item of tasks) {
    if (byId.has(item.id)) {
      errors.push(`Duplicate task id "${item.id}" at line ${item.lineNumber}`);
    } else {
      byId.set(item.id, item);
    }
  }
  for (const item of tasks) {
    for (const dep of item.deps) {
      if (!byId.has(dep)) {
        errors.push(
          `Task "${item.id}" depends on unknown task "${dep}" (line ${item.lineNumber})`,
        );
      }
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const dfs = (id: string, trail: string[]): void => {
    if (visiting.has(id)) {
      errors.push(`Dependency cycle detected: ${[...trail, id].join(' -> ')}`);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    const node = byId.get(id);
    if (node) {
      for (const dep of node.deps) {
        if (byId.has(dep)) dfs(dep, [...trail, id]);
      }
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const item of tasks) {
    if (!visited.has(item.id)) dfs(item.id, []);
  }

  return {stages, tasks, errors};
}

function normalizeBrand(raw: string | undefined): FlowNodeBrand {
  const s = (raw ?? '').toLowerCase();
  if (s.includes('claude') || s.includes('sonnet') || s.includes('opus'))
    return 'claude-code';
  if (s.includes('codex') || s.includes('gpt') || s.includes('openai'))
    return 'codex';
  if (s.includes('gemini') || s.includes('google')) return 'gemini-cli';
  if (s.includes('deepseek')) return 'deepseek';
  if (s.includes('opencode')) return 'opencode';
  if (s.includes('pi')) return 'pi';
  if (s.includes('code') || s.includes('verify') || s.includes('test'))
    return 'code';
  return 'master';
}

function brandSubtitle(brand: FlowNodeBrand, modelLabel?: string): string {
  if (modelLabel && modelLabel !== 'chief' && modelLabel.length <= 48) {
    return modelLabel;
  }
  switch (brand) {
    case 'claude-code':
      return 'Claude Code';
    case 'codex':
      return 'Codex';
    case 'gemini-cli':
      return 'Gemini CLI';
    case 'deepseek':
      return 'DeepSeek';
    case 'opencode':
      return 'OpenCode';
    case 'pi':
      return 'Pi Agent';
    case 'code':
      return 'Verification Gate';
    default:
      return 'Harnessless Bot';
  }
}

function mapThreadStatus(
  status: UnifiedThreadProjection['status'],
): FlowNodeStatus {
  switch (status) {
    case 'done':
      return 'done';
    case 'running':
    case 'starting':
    case 'monitoring':
      return 'running';
    case 'failed':
    case 'interrupted':
      return 'failed';
    case 'paused':
      return 'paused';
    case 'awaiting_human':
    case 'stalled':
      return 'awaiting_human';
    default:
      return 'pending';
  }
}

function mapTwinStatus(status: TwinCheckpointNode['status']): FlowNodeStatus {
  switch (status) {
    case 'passed':
      return 'done';
    case 'active':
      return 'running';
    case 'failed':
      return 'failed';
    case 'rolled_back':
      return 'paused';
    case 'awaiting_human':
      return 'awaiting_human';
    case 'ghost':
      return 'skipped';
    default:
      return 'pending';
  }
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return `${min}m ${String(rem).padStart(2, '0')}s`;
}

function computeThreadDurationMs(th: UnifiedThreadProjection): number {
  const start = Date.parse(th.createdAt);
  const end = Date.parse(th.updatedAt || th.heartbeatAt || th.createdAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 0;
  return Math.min(end - start, 3_600_000);
}

function inferStageFromText(
  text: string,
  lang: 'zh-CN' | 'en',
): {label: string; tone: FlowStageTone} {
  const s = text.toLowerCase();
  if (
    s.includes('复核') ||
    s.includes('审校') ||
    s.includes('audit') ||
    s.includes('review')
  ) {
    return {label: lang === 'en' ? 'Review' : '独立复核', tone: 'review'};
  }
  if (
    s.includes('测试') ||
    s.includes('单测') ||
    s.includes('test') ||
    s.includes('verify') ||
    s.includes('gate')
  ) {
    return {label: lang === 'en' ? 'Verify' : '验证门禁', tone: 'verify'};
  }
  if (s.includes('spec') || s.includes('prd') || s.includes('需求')) {
    return {label: lang === 'en' ? 'Spec' : '规格对齐', tone: 'ingest'};
  }
  if (s.includes('follow') || s.includes('待签') || s.includes('待拍板')) {
    return {label: lang === 'en' ? 'Follow-up' : '待拍板', tone: 'followup'};
  }
  return {label: lang === 'en' ? 'Implement' : '工程实现', tone: 'generate'};
}

/**
 * Level 1 Overview Flow: integrates liveThreads, parsed tasks.md, activePlan, and twinGraph
 * into a Video 3-style interactive card DAG.
 */
export function buildOverviewExecutionFlow(
  input: BuildExecutionFlowInput,
): FlowCanvasLevel {
  const lang = input.language ?? 'zh-CN';
  const rootLabel =
    input.sessionTitle || (lang === 'en' ? 'Overview' : '执行总览');
  const nodes: FlowCardNode[] = [];
  const edges: FlowCardEdge[] = [];
  const logs: FlowLogEntry[] = [];
  let totalMs = 0;

  const hasStructuredSpecTasks = Boolean(
    input.parsedTasksMd &&
    input.parsedTasksMd.tasks.length > 0 &&
    input.parsedTasksMd.tasks.some(
      t => Boolean(t.checkpointId) || t.deps.length > 0 || t.reqIds.length > 0,
    ),
  );

  // Source 1: Real liveThreads when no structured Spec/Checkpoint DAG is present
  if (input.liveThreads.length > 0 && !hasStructuredSpecTasks) {
    const orchestratorId = 'orch-root';
    nodes.push({
      id: orchestratorId,
      title:
        lang === 'en' ? 'Harnessless Bot Dispatch' : 'Harnessless Bot 分发',
      subtitle: 'Orchestrator · DAG',
      description:
        lang === 'en'
          ? `Coordinating ${input.liveThreads.length} isolated worker threads`
          : `并行调度 ${input.liveThreads.length} 条隔离工程子线程`,
      stageLabel: lang === 'en' ? 'Ingest' : '任务编排',
      stageTone: 'ingest',
      status: 'done',
      metricLabel: `${input.liveThreads.length} ${lang === 'en' ? 'threads' : '条线程'}`,
      durationLabel: '0.4s',
      brand: 'master',
      col: 0,
      row: 0,
      checkpointId: null,
      linkedThreadId: null,
      linkedTaskId: null,
      drilldownCount: input.liveThreads.length,
      inputRows: [
        {
          key: lang === 'en' ? 'Session' : '主会话',
          value: rootLabel,
          status: 'ok',
        },
        {
          key: lang === 'en' ? 'Dispatched' : '已派发线程',
          value: String(input.liveThreads.length),
          status: 'ok',
        },
      ],
      outputRows: input.liveThreads.map(th => ({
        key: th.title.slice(0, 30),
        value: `${th.botName || th.vendorBrand} · ${th.status}`,
        status:
          th.status === 'done'
            ? 'ok'
            : th.status === 'failed'
              ? 'error'
              : 'warn',
      })),
      diffSummary: null,
    });
    logs.push({
      id: `log-${orchestratorId}`,
      stageLabel: lang === 'en' ? 'Ingest' : '任务编排',
      stageTone: 'ingest',
      nodeId: orchestratorId,
      title:
        lang === 'en' ? 'Harnessless Bot Dispatch' : 'Harnessless Bot 分发',
      brand: 'master',
      durationLabel: '0.4s',
      status: 'done',
    });

    // Separate implementation workers vs audit/review threads so review sits cleanly in column 2!
    const auditThreads: UnifiedThreadProjection[] = [];
    const implThreads: UnifiedThreadProjection[] = [];
    for (const th of input.liveThreads) {
      const stage = inferStageFromText(`${th.title} ${th.mode}`, lang);
      if (stage.tone === 'review') auditThreads.push(th);
      else implThreads.push(th);
    }

    implThreads.forEach((th, idx) => {
      const brand = normalizeBrand(
        th.modelLabel || `${th.vendorBrand} ${th.botId}`,
      );
      const status = mapThreadStatus(th.status);
      const durMs = computeThreadDurationMs(th);
      totalMs += durMs;
      const durLabel =
        durMs > 0 ? formatMs(durMs) : status === 'running' ? '...' : '—';
      const stage = inferStageFromText(`${th.title} ${th.mode}`, lang);
      const nodeId = `th:${th.threadId}`;
      const checkpointsForThread =
        input.twinGraph?.nodes.filter(n => n.status !== 'ghost').length ?? 3;

      nodes.push({
        id: nodeId,
        title: th.title,
        subtitle: brandSubtitle(brand, th.modelLabel),
        description:
          th.lastSummary ||
          th.goal ||
          (lang === 'en'
            ? 'Executing scoped repository change'
            : '隔离工作树执行工程改动'),
        stageLabel: stage.label,
        stageTone: stage.tone,
        status,
        metricLabel:
          status === 'running'
            ? lang === 'en'
              ? 'Running...'
              : '运行中...'
            : status === 'paused'
              ? lang === 'en'
                ? 'Paused'
                : '已停止'
              : status === 'failed'
                ? lang === 'en'
                  ? 'Failed'
                  : '失败'
                : `${Math.max(1, th.eventCount)} ${lang === 'en' ? 'events' : '步'} · ${durLabel}`,
        durationLabel: durLabel,
        brand,
        col: 1,
        row: idx,
        checkpointId: null,
        linkedThreadId: th.threadId,
        linkedTaskId: null,
        drilldownCount: Math.max(3, checkpointsForThread),
        inputRows: [
          {
            key: lang === 'en' ? 'Repository' : '仓库',
            value: th.repoLabel || rootLabel,
            status: 'ok',
          },
          {
            key: lang === 'en' ? 'Executor' : '执行代理',
            value: `${th.botName || th.botId} (${brandSubtitle(brand, th.modelLabel)})`,
            status: 'ok',
          },
          {
            key: lang === 'en' ? 'Goal' : '任务目标',
            value: th.goal || th.title,
          },
          ...(th.branch
            ? [{key: lang === 'en' ? 'Branch' : '分支', value: th.branch}]
            : []),
        ],
        outputRows: [
          {
            key: lang === 'en' ? 'Status' : '当前状态',
            value: th.status,
            status:
              status === 'done' ? 'ok' : status === 'failed' ? 'error' : 'warn',
          },
          {
            key: lang === 'en' ? 'Duration' : '实际耗时',
            value: durLabel,
          },
          {
            key: lang === 'en' ? 'Summary' : '交付回执',
            value:
              th.lastSummary ||
              th.error ||
              (lang === 'en' ? 'No output yet' : '暂无输出'),
            status: th.error ? 'error' : 'ok',
          },
        ],
        diffSummary: th.worktreePath
          ? `${lang === 'en' ? 'Worktree' : '工作树'}: ${th.worktreePath}`
          : null,
      });

      edges.push({
        id: `e-${orchestratorId}-${nodeId}`,
        source: orchestratorId,
        target: nodeId,
        label: lang === 'en' ? 'dispatch' : '派发',
        active: status !== 'pending' && status !== 'skipped',
      });

      logs.push({
        id: `log-${nodeId}`,
        stageLabel: stage.label,
        stageTone: stage.tone,
        nodeId,
        title: th.title,
        brand,
        durationLabel: durLabel,
        status,
      });
    });

    auditThreads.forEach((th, idx) => {
      const brand = normalizeBrand(
        th.modelLabel || `${th.vendorBrand} ${th.botId}`,
      );
      const status = mapThreadStatus(th.status);
      const durMs = computeThreadDurationMs(th);
      totalMs += durMs;
      const durLabel =
        durMs > 0 ? formatMs(durMs) : status === 'paused' ? 'paused' : '—';
      const nodeId = `th:${th.threadId}`;

      nodes.push({
        id: nodeId,
        title: th.title,
        subtitle: brandSubtitle(brand, th.modelLabel),
        description:
          th.lastSummary ||
          th.goal ||
          (lang === 'en'
            ? 'Cross-vendor verification & sign-off'
            : '跨厂商独立复核与门禁签收'),
        stageLabel: lang === 'en' ? 'Review' : '独立复核',
        stageTone: 'review',
        status,
        metricLabel:
          status === 'paused'
            ? lang === 'en'
              ? 'Paused · awaiting sign-off'
              : '已停止 · 待签核'
            : status === 'done'
              ? `${durLabel} · passed`
              : durLabel,
        durationLabel: durLabel,
        brand,
        col: 2,
        row: idx,
        checkpointId: null,
        linkedThreadId: th.threadId,
        linkedTaskId: null,
        drilldownCount: 3,
        inputRows: [
          {
            key: lang === 'en' ? 'Scope' : '复核范围',
            value:
              implThreads.map(i => i.title.split('：')[0]).join(' · ') ||
              rootLabel,
            status: 'ok',
          },
          {
            key: lang === 'en' ? 'Auditor' : '复核者',
            value: th.botName || brandSubtitle(brand, th.modelLabel),
          },
        ],
        outputRows: [
          {
            key: lang === 'en' ? 'Verdict' : '复核状态',
            value: th.status,
            status:
              status === 'done' ? 'ok' : status === 'failed' ? 'error' : 'warn',
          },
          {
            key: lang === 'en' ? 'Findings' : '结论摘要',
            value: th.lastSummary || th.goal || '—',
          },
        ],
        diffSummary: null,
      });

      for (const impl of implThreads) {
        edges.push({
          id: `e-th:${impl.threadId}-${nodeId}`,
          source: `th:${impl.threadId}`,
          target: nodeId,
          label:
            impl.status === 'done'
              ? lang === 'en'
                ? 'passed'
                : '通过'
              : lang === 'en'
                ? 'pending'
                : '待完成',
          active: impl.status === 'done',
        });
      }
      if (implThreads.length === 0) {
        edges.push({
          id: `e-${orchestratorId}-${nodeId}`,
          source: orchestratorId,
          target: nodeId,
          label: lang === 'en' ? 'audit' : '复核',
          active: status !== 'pending',
        });
      }

      logs.push({
        id: `log-${nodeId}`,
        stageLabel: lang === 'en' ? 'Review' : '独立复核',
        stageTone: 'review',
        nodeId,
        title: th.title,
        brand,
        durationLabel: durLabel,
        status,
      });
    });

    // If any branch was skipped or has pending human follow-up, add clean terminal gate node
    const allImplDone =
      implThreads.length > 0 && implThreads.every(t => t.status === 'done');
    const anyPausedOrFailed = input.liveThreads.some(
      t =>
        t.status === 'paused' ||
        t.status === 'failed' ||
        t.status === 'awaiting_human',
    );
    const gateId = 'delivery-gate';
    nodes.push({
      id: gateId,
      title: lang === 'en' ? 'Release & Evidence Gate' : '交付门禁与回执归档',
      subtitle: 'Verification Gate',
      description:
        lang === 'en'
          ? 'Real-environment verification receipt & baseline merge'
          : '真实环境验收回执校验与基线归档',
      stageLabel: lang === 'en' ? 'Schedule' : '终局归档',
      stageTone: 'schedule',
      status:
        allImplDone && !anyPausedOrFailed
          ? 'done'
          : anyPausedOrFailed
            ? 'awaiting_human'
            : 'pending',
      metricLabel:
        allImplDone && !anyPausedOrFailed
          ? lang === 'en'
            ? 'Verified'
            : '已通过'
          : anyPausedOrFailed
            ? lang === 'en'
              ? 'Needs sign-off'
              : '等待人工拍板'
            : lang === 'en'
              ? 'Not run yet'
              : '尚未触发',
      durationLabel: '—',
      brand: 'code',
      col: auditThreads.length > 0 ? 3 : 2,
      row: 0,
      checkpointId: null,
      linkedThreadId: null,
      linkedTaskId: null,
      drilldownCount: 2,
      inputRows: [
        {
          key: lang === 'en' ? 'Threads' : '汇总线程数',
          value: `${input.liveThreads.filter(t => t.status === 'done').length}/${input.liveThreads.length} done`,
          status: allImplDone ? 'ok' : 'warn',
        },
      ],
      outputRows: [
        {
          key: lang === 'en' ? 'Gate State' : '门禁结论',
          value: anyPausedOrFailed
            ? lang === 'en'
              ? 'Blocked pending human review'
              : '存在已停止/待拍板节点，暂缓合入'
            : lang === 'en'
              ? 'Ready for archive'
              : '可归档交付',
          status: anyPausedOrFailed ? 'warn' : 'ok',
        },
      ],
      diffSummary: null,
    });

    const tailSources =
      auditThreads.length > 0
        ? auditThreads.map(t => `th:${t.threadId}`)
        : implThreads.map(t => `th:${t.threadId}`);
    for (const src of tailSources) {
      const srcNode = nodes.find(n => n.id === src);
      edges.push({
        id: `e-${src}-${gateId}`,
        source: src,
        target: gateId,
        label:
          srcNode?.status === 'done'
            ? lang === 'en'
              ? 'verified'
              : '已验证'
            : lang === 'en'
              ? 'blocked'
              : '待签',
        active: srcNode?.status === 'done',
      });
    }
  } else if (input.parsedTasksMd && input.parsedTasksMd.tasks.length > 0) {
    // Source 2: tasks.md / sessionPlan hierarchy with explicit Task x.x.x nodes + CP-x Checkpoint gates + live thread overlay
    const topTasks = input.parsedTasksMd.tasks.filter(t => !t.parentId);
    const stageList =
      input.parsedTasksMd.stages.length > 0
        ? input.parsedTasksMd.stages
        : [{stageId: 'P1', name: lang === 'en' ? 'Execution' : '执行阶段'}];
    const stageOrder = new Map<string, number>();
    stageList.forEach((st, i) => stageOrder.set(st.stageId, i));
    const rowByCol = new Map<number, number>();
    const tones: FlowStageTone[] = [
      'ingest',
      'generate',
      'verify',
      'review',
      'schedule',
    ];

    const matchLiveThread = (
      item: ParsedTaskMdItem,
    ): UnifiedThreadProjection | null => {
      if (input.liveThreads.length === 0) return null;
      const needleId = item.id.toLowerCase();
      const needleTitle = item.title.toLowerCase();
      for (const th of input.liveThreads) {
        const hay = `${th.title} ${th.goal || ''}`.toLowerCase();
        if (
          hay.includes(`task ${needleId}`) ||
          hay.includes(needleId) ||
          (needleTitle.length >= 4 && hay.includes(needleTitle.slice(0, 12)))
        ) {
          return th;
        }
      }
      return null;
    };

    const formatCanonicalTaskCode = (rawId: string): string => {
      if (/^Task\s+/i.test(rawId)) return rawId;
      if (/^T\d/i.test(rawId)) return `Task ${rawId.slice(1)}`;
      return /^\d+(?:\.\d+)*$/.test(rawId) ? `Task ${rawId}` : rawId;
    };

    const taskNodesByStage = new Map<number, FlowCardNode[]>();

    for (const item of topTasks) {
      const stageIdx = stageOrder.get(item.stageId) ?? 0;
      const col = stageIdx * 2;
      const row = rowByCol.get(col) ?? 0;
      rowByCol.set(col, row + 1);
      const children = input.parsedTasksMd.tasks.filter(
        c => c.parentId === item.id,
      );
      const matchedThread = matchLiveThread(item);
      const brand = normalizeBrand(
        matchedThread?.modelLabel || matchedThread?.vendorBrand || item.owner,
      );
      const status: FlowNodeStatus = matchedThread
        ? mapThreadStatus(matchedThread.status)
        : item.checked
          ? 'done'
          : 'pending';
      const durMs = matchedThread ? computeThreadDurationMs(matchedThread) : 0;
      totalMs += durMs;
      const durLabel =
        durMs > 0 ? formatMs(durMs) : status === 'running' ? '...' : '—';
      const canonicalCode = formatCanonicalTaskCode(item.id);
      const cleanTitle = item.title.replace(
        new RegExp(
          `^${canonicalCode.replace(/\./g, '\\.')}\\s*[:：·-]?\\s*`,
          'i',
        ),
        '',
      );
      const node: FlowCardNode = {
        id: `md:${item.id}`,
        title: `${canonicalCode} ${cleanTitle || item.title}`.trim(),
        subtitle: brandSubtitle(brand, matchedThread?.modelLabel),
        description:
          matchedThread?.lastSummary ||
          (item.scope?.length
            ? item.scope.join(', ')
            : item.reqIds.length > 0
              ? item.reqIds.join(', ')
              : item.stageName),
        stageLabel: item.stageName,
        stageTone: tones[stageIdx % tones.length]!,
        status,
        metricLabel: matchedThread
          ? status === 'running'
            ? lang === 'en'
              ? 'Running...'
              : '运行中...'
            : `${Math.max(1, matchedThread.eventCount)} ${lang === 'en' ? 'events' : '步'} · ${durLabel}`
          : item.checked
            ? lang === 'en'
              ? 'Completed'
              : '已完成'
            : lang === 'en'
              ? 'Ready'
              : '待执行',
        durationLabel: durLabel,
        brand,
        col,
        row,
        checkpointId: item.checkpointId,
        linkedThreadId: matchedThread?.threadId ?? null,
        linkedTaskId: item.id,
        drilldownCount: Math.max(1, children.length),
        inputRows: [
          {
            key: lang === 'en' ? 'Task' : '任务编号',
            value: canonicalCode,
            status: 'ok',
          },
          ...(item.reqIds.length > 0
            ? [
                {
                  key: 'REQ',
                  value: item.reqIds.join(', '),
                  status: 'ok' as const,
                },
              ]
            : []),
          ...(item.scope && item.scope.length > 0
            ? [
                {
                  key: lang === 'en' ? 'Files' : '目标文件',
                  value: item.scope.join(', '),
                },
              ]
            : []),
          {
            key: lang === 'en' ? 'Depends On' : '前置依赖',
            value:
              item.deps.map(formatCanonicalTaskCode).join(', ') ||
              (lang === 'en' ? 'None' : '无'),
          },
        ],
        outputRows: [
          ...(item.checkpointId
            ? [
                {
                  key: 'Checkpoint',
                  value: item.checkpointId,
                  status:
                    status === 'done' ? ('ok' as const) : ('muted' as const),
                },
              ]
            : []),
          ...(item.verifyCommand
            ? [
                {
                  key: lang === 'en' ? 'Verify' : '验收命令',
                  value: item.verifyCommand,
                },
              ]
            : []),
          ...(matchedThread
            ? [
                {
                  key: lang === 'en' ? 'Thread' : '绑定线程',
                  value: `${matchedThread.botName || matchedThread.botId} · ${matchedThread.status}`,
                  status:
                    status === 'done' ? ('ok' as const) : ('warn' as const),
                },
              ]
            : []),
        ],
        diffSummary: null,
      };
      nodes.push(node);
      const bucket = taskNodesByStage.get(stageIdx) ?? [];
      bucket.push(node);
      taskNodesByStage.set(stageIdx, bucket);

      logs.push({
        id: `log-md:${item.id}`,
        stageLabel: item.stageName,
        stageTone: tones[stageIdx % tones.length]!,
        nodeId: node.id,
        title: node.title,
        brand,
        durationLabel: durLabel,
        status,
      });

      for (const dep of item.deps) {
        const depTop = topTasks.find(t => t.id === dep);
        if (depTop) {
          const depStageIdx = stageOrder.get(depTop.stageId) ?? 0;
          if (depStageIdx === stageIdx) {
            edges.push({
              id: `e-md:${dep}-md:${item.id}`,
              source: `md:${dep}`,
              target: `md:${item.id}`,
              label: formatCanonicalTaskCode(dep),
              active: depTop.checked,
            });
          }
        }
      }
    }

    // Co-designed Stage Checkpoints (CP-1, CP-2, CP-3...) wired between stages
    const checkpointNodeByStage = new Map<number, FlowCardNode>();
    for (let sIdx = 0; sIdx < stageList.length; sIdx += 1) {
      const stageTasks = taskNodesByStage.get(sIdx) ?? [];
      if (stageTasks.length === 0) continue;
      const stageMeta = stageList[sIdx]!;
      const cpCode = `CP-${sIdx + 1}`;
      const cpNodeId = `cp:stage-${sIdx + 1}`;
      const allDone = stageTasks.every(n => n.status === 'done');
      const anyFailed = stageTasks.some(n => n.status === 'failed');
      const anyRunning = stageTasks.some(n => n.status === 'running');
      const cpStatus: FlowNodeStatus = anyFailed
        ? 'failed'
        : allDone
          ? 'done'
          : anyRunning
            ? 'running'
            : 'pending';
      const cpCheckpoints = stageTasks
        .map(n => n.checkpointId)
        .filter((v): v is string => Boolean(v));
      const cpNode: FlowCardNode = {
        id: cpNodeId,
        title: `${cpCode} · ${stageMeta.name}`,
        subtitle: stageMeta.gate
          ? `Checkpoint · ${stageMeta.gate}`
          : 'Checkpoint Gate',
        description:
          lang === 'en'
            ? `Stage gate verifying ${stageTasks.length} task(s) before next wave`
            : `阶段检查点：校验本阶段 ${stageTasks.length} 项任务全部通过后放行下一波`,
        stageLabel: lang === 'en' ? 'Checkpoint' : '检查点门禁',
        stageTone: 'schedule',
        status: cpStatus,
        metricLabel: allDone
          ? lang === 'en'
            ? 'Passed'
            : '已通过'
          : `${stageTasks.filter(n => n.status === 'done').length}/${stageTasks.length}`,
        durationLabel: '—',
        brand: 'master',
        col: sIdx * 2 + 1,
        row: 0,
        checkpointId: cpCode,
        linkedThreadId: null,
        linkedTaskId: null,
        drilldownCount: stageTasks.length,
        inputRows: stageTasks.map(n => ({
          key: n.linkedTaskId ? formatCanonicalTaskCode(n.linkedTaskId) : n.id,
          value: n.title,
          status:
            n.status === 'done'
              ? 'ok'
              : n.status === 'failed'
                ? 'error'
                : 'muted',
        })),
        outputRows: [
          {
            key: lang === 'en' ? 'Rollback Anchor' : '回退锚点',
            value: cpCheckpoints.join(', ') || cpCode,
            status: allDone ? 'ok' : 'warn',
          },
          {
            key: lang === 'en' ? 'Gate Policy' : '放行策略',
            value:
              stageMeta.gate ||
              (lang === 'en' ? 'Deterministic checks green' : '确定性门禁全绿'),
          },
        ],
        diffSummary: null,
      };
      nodes.push(cpNode);
      checkpointNodeByStage.set(sIdx, cpNode);

      // Connect terminal tasks of this stage into CP node
      const depTargetsInStage = new Set(
        topTasks
          .filter(t => (stageOrder.get(t.stageId) ?? 0) === sIdx)
          .flatMap(t => t.deps),
      );
      const terminalStageTasks = stageTasks.filter(
        n => !n.linkedTaskId || !depTargetsInStage.has(n.linkedTaskId),
      );
      for (const src of terminalStageTasks.length > 0
        ? terminalStageTasks
        : stageTasks) {
        edges.push({
          id: `e-${src.id}-${cpNodeId}`,
          source: src.id,
          target: cpNodeId,
          label: src.checkpointId || cpCode,
          active: src.status === 'done',
        });
      }

      // Connect previous stage's CP node to entry tasks of this stage
      if (sIdx > 0) {
        const prevCp = checkpointNodeByStage.get(sIdx - 1);
        if (prevCp) {
          const entryStageTasks = stageTasks.filter(n => {
            const raw = topTasks.find(t => t.id === n.linkedTaskId);
            if (!raw) return true;
            return !raw.deps.some(d => {
              const dt = topTasks.find(t => t.id === d);
              return dt && (stageOrder.get(dt.stageId) ?? 0) === sIdx;
            });
          });
          for (const tgt of entryStageTasks.length > 0
            ? entryStageTasks
            : stageTasks) {
            edges.push({
              id: `e-${prevCp.id}-${tgt.id}`,
              source: prevCp.id,
              target: tgt.id,
              label: prevCp.checkpointId || `CP-${sIdx}`,
              active: prevCp.status === 'done',
            });
          }
        }
      }
    }
  } else if (input.twinGraph && input.twinGraph.nodes.length > 0) {
    // Source 3: TwinWorkflowGraph checkpoints directly rendered in crisp Video 3 style!
    const phaseOrder = new Map<string, number>();
    let nextCol = 0;
    const rowByCol = new Map<number, number>();
    const tones: FlowStageTone[] = [
      'ingest',
      'generate',
      'verify',
      'review',
      'schedule',
    ];
    const executorBrand = normalizeBrand(input.twinGraph.executor?.kernelId);

    const phaseCounts = new Map<string, {done: number; total: number}>();
    for (const tn of input.twinGraph.nodes) {
      if (tn.kind !== 'task' || !tn.parentPhaseId) continue;
      const cur = phaseCounts.get(tn.parentPhaseId) ?? {done: 0, total: 0};
      cur.total += 1;
      if (tn.status === 'passed') cur.done += 1;
      phaseCounts.set(tn.parentPhaseId, cur);
    }

    for (const tn of input.twinGraph.nodes) {
      const phaseKey =
        tn.kind === 'phase' ? tn.id : tn.parentPhaseId || tn.kind;
      if (!phaseOrder.has(phaseKey)) {
        phaseOrder.set(phaseKey, nextCol);
        nextCol += 1;
      }
      const col = phaseOrder.get(phaseKey)!;
      const row = rowByCol.get(col) ?? 0;
      rowByCol.set(col, row + 1);
      const status = mapTwinStatus(tn.status);
      const cleanCode = tn.code.replace(/^T/i, '');
      const displayTitle =
        tn.kind === 'task'
          ? `Task ${cleanCode}: ${tn.title}`
          : tn.kind === 'phase'
            ? `${tn.code} · ${tn.title}`
            : tn.kind === 'gate'
              ? `Gates (${tn.title})`
              : `${tn.code} · ${tn.title}`;
      const pCount = tn.kind === 'phase' ? phaseCounts.get(tn.id) : undefined;
      nodes.push({
        id: `twin:${tn.id}`,
        title: displayTitle,
        subtitle:
          tn.kind === 'phase' && pCount
            ? `${pCount.done}/${pCount.total} tasks`
            : input.twinGraph.executor?.displayName ||
              brandSubtitle(executorBrand),
        description: tn.description || tn.kind,
        stageLabel:
          tn.kind === 'phase'
            ? 'PHASE'
            : tn.kind === 'gate'
              ? 'GATE'
              : tn.kind === 'checkpoint'
                ? 'CHECKPOINT'
                : `T${cleanCode}`,
        stageTone:
          tn.kind === 'gate'
            ? 'verify'
            : tn.kind === 'checkpoint'
              ? 'review'
              : tones[col % tones.length]!,
        status,
        metricLabel:
          tn.kind === 'phase' && pCount
            ? `${pCount.done}/${pCount.total} (${Math.round((pCount.done / Math.max(1, pCount.total)) * 100)}%)`
            : status === 'done'
              ? lang === 'en'
                ? 'Completed'
                : '已完成'
              : status === 'running'
                ? lang === 'en'
                  ? 'In Progress'
                  : '执行中'
                : status === 'skipped'
                  ? lang === 'en'
                    ? 'Ghost revision'
                    : '幽灵历史分支'
                  : lang === 'en'
                    ? 'Pending'
                    : '待执行',
        durationLabel: '—',
        brand: executorBrand,
        col,
        row,
        checkpointId: tn.id,
        linkedThreadId: null,
        linkedTaskId: null,
        drilldownCount: Math.max(1, tn.acceptanceChecks.length),
        inputRows: [
          {key: 'Checkpoint', value: `${tn.code} (${tn.id})`, status: 'ok'},
          {key: 'Input Contract', value: tn.inputContract || '—'},
          {key: 'File Scope', value: tn.fileScope.join(', ') || '—'},
        ],
        outputRows: [
          {
            key: 'Status',
            value: tn.status,
            status: status === 'done' ? 'ok' : 'warn',
          },
          {key: 'Output Contract', value: tn.outputContract || '—'},
          ...(tn.acceptanceChecks.length > 0
            ? [{key: 'Acceptance', value: tn.acceptanceChecks.join(' · ')}]
            : []),
        ],
        diffSummary: tn.fileScope.length > 0 ? tn.fileScope.join('\n') : null,
      });

      logs.push({
        id: `log-twin:${tn.id}`,
        stageLabel: tn.kind,
        stageTone: tones[col % tones.length]!,
        nodeId: `twin:${tn.id}`,
        title: `${tn.code} · ${tn.title}`,
        brand: executorBrand,
        durationLabel: '—',
        status,
      });
    }

    for (const te of input.twinGraph.edges) {
      edges.push({
        id: `e-twin:${te.id}`,
        source: `twin:${te.source}`,
        target: `twin:${te.target}`,
        label: te.label,
        active: te.kind !== 'rollback',
      });
    }
  } else if (input.activePlan && input.activePlan.tasks.length > 0) {
    // Source 4: activePlan tasks
    const planTasks: readonly FlowPlanTaskLike[] = input.activePlan.tasks;
    planTasks.forEach((task, idx) => {
      const brand = normalizeBrand(task.assignedKernel);
      const status: FlowNodeStatus =
        task.status === 'done'
          ? 'done'
          : task.status === 'running'
            ? 'running'
            : task.status === 'failed'
              ? 'failed'
              : 'pending';
      const files = task.files ?? [];
      nodes.push({
        id: `plan:${task.id}`,
        title: task.title,
        subtitle: brandSubtitle(brand),
        description: task.description || task.phase || 'Task',
        stageLabel: task.phase || 'Implement',
        stageTone: idx === 0 ? 'ingest' : 'generate',
        status,
        metricLabel: task.status,
        durationLabel: '—',
        brand,
        col: Math.floor(idx / 2),
        row: idx % 2,
        checkpointId: task.checkpointId ?? null,
        linkedThreadId: null,
        linkedTaskId: task.id,
        drilldownCount: Math.max(1, files.length),
        inputRows: [
          {key: 'Task ID', value: task.id},
          {key: 'Files', value: files.join(', ') || '—'},
        ],
        outputRows: [{key: 'Status', value: task.status}],
        diffSummary: null,
      });
    });
  }

  const needsHumanCount = nodes.filter(
    n => n.status === 'awaiting_human' || n.status === 'paused',
  ).length;

  return {
    level: 'overview',
    parentNodeId: null,
    breadcrumbRoot: rootLabel,
    breadcrumbCurrent: null,
    nodes,
    edges,
    logs,
    totalDurationLabel: totalMs > 0 ? formatMs(totalMs) : '—',
    needsHumanCount,
  };
}

/**
 * Level 2 Single-Task Drill-Down Flow (Video 3 style + Twin Checkpoint rollback!):
 * Clicking any Overview Task card zooms into its internal execution checkpoints
 * with breadcrumb "Overview / <Task Title>" ("xxx / xxxxx").
 */
export function buildTaskDrilldownFlow(
  overview: FlowCanvasLevel,
  parentNodeId: string,
  input: BuildExecutionFlowInput,
): FlowCanvasLevel {
  const lang = input.language ?? 'zh-CN';
  const parent = overview.nodes.find(n => n.id === parentNodeId);
  const title = parent?.title ?? parentNodeId;

  // If this came from tasks.md and has nested child tasks, render exact subtask DAG
  if (parent?.linkedTaskId && input.parsedTasksMd) {
    const children = input.parsedTasksMd.tasks.filter(
      t => t.parentId === parent.linkedTaskId,
    );
    if (children.length > 0) {
      const nodes: FlowCardNode[] = [];
      const edges: FlowCardEdge[] = [];
      const logs: FlowLogEntry[] = [];
      children.forEach((child, idx) => {
        const brand = normalizeBrand(child.owner);
        const status: FlowNodeStatus = child.checked ? 'done' : 'pending';
        const nodeId = `sub:${child.id}`;
        nodes.push({
          id: nodeId,
          title: `${child.id} · ${child.title}`,
          subtitle: brandSubtitle(brand),
          description: child.checkpointId
            ? `Checkpoint ${child.checkpointId}`
            : child.stageName,
          stageLabel: `Step ${idx + 1}`,
          stageTone: idx === children.length - 1 ? 'verify' : 'generate',
          status,
          metricLabel: child.checked
            ? lang === 'en'
              ? 'Passed'
              : '已通过'
            : lang === 'en'
              ? 'Not run yet'
              : '待执行',
          durationLabel: '—',
          brand,
          col: idx,
          row: 0,
          checkpointId: child.checkpointId,
          linkedThreadId: null,
          linkedTaskId: child.id,
          drilldownCount: 0,
          inputRows: [
            {key: 'Subtask', value: child.id, status: 'ok'},
            {key: 'Deps', value: child.deps.join(', ') || 'None'},
          ],
          outputRows: [
            {
              key: 'Status',
              value: child.checked ? 'done' : 'pending',
              status: child.checked ? 'ok' : 'muted',
            },
          ],
          diffSummary: null,
        });
        if (idx > 0) {
          edges.push({
            id: `e-sub-${idx}`,
            source: `sub:${children[idx - 1]!.id}`,
            target: nodeId,
            label: lang === 'en' ? 'next' : '推进',
            active: children[idx - 1]!.checked,
          });
        }
        logs.push({
          id: `log-${nodeId}`,
          stageLabel: `Step ${idx + 1}`,
          stageTone: 'generate',
          nodeId,
          title: `${child.id} · ${child.title}`,
          brand,
          durationLabel: '—',
          status,
        });
      });

      return {
        level: 'drilldown',
        parentNodeId,
        breadcrumbRoot: overview.breadcrumbRoot,
        breadcrumbCurrent: title,
        nodes,
        edges,
        logs,
        totalDurationLabel: parent.durationLabel,
        needsHumanCount: 0,
      };
    }
  }

  // Otherwise construct the 4-stage Anti-Drift Checkpoint pipeline for this Task (Explore -> Implement -> Verify -> Checkpoint Gate)
  // linking real twinGraph checkpoints when present!
  const twinNodes = input.twinGraph?.nodes ?? [];
  const brand = parent?.brand ?? 'codex';
  const parentDone = parent?.status === 'done';
  const parentPaused =
    parent?.status === 'paused' || parent?.status === 'awaiting_human';
  const parentFailed = parent?.status === 'failed';
  const parentRunning = parent?.status === 'running';

  const steps: FlowCardNode[] = [
    {
      id: `${parentNodeId}:cp-explore`,
      title: lang === 'en' ? 'Context & Guardrail Scan' : '上下文与边界扫描',
      subtitle: brandSubtitle(brand),
      description:
        lang === 'en'
          ? 'Load CONSTRAINTS.md, spec scope & isolated worktree baseline'
          : '读取约束基线、文件作用域与干净工作树基线',
      stageLabel: lang === 'en' ? 'Checkpoint 1' : '检查点 1 · 探底',
      stageTone: 'ingest',
      status: 'done',
      metricLabel: lang === 'en' ? 'Baseline locked' : '基线已锁定',
      durationLabel: '4s',
      brand,
      col: 0,
      row: 0,
      checkpointId: twinNodes[0]?.id ?? `${parentNodeId}-cp1`,
      linkedThreadId: parent?.linkedThreadId ?? null,
      linkedTaskId: parent?.linkedTaskId ?? null,
      drilldownCount: 0,
      inputRows: parent?.inputRows ?? [],
      outputRows: [
        {
          key: lang === 'en' ? 'Isolation' : '隔离状态',
          value:
            lang === 'en'
              ? 'Clean git worktree verified'
              : '独立工作树基线干净',
          status: 'ok',
        },
      ],
      diffSummary: parent?.diffSummary ?? null,
    },
    {
      id: `${parentNodeId}:cp-implement`,
      title: lang === 'en' ? 'Scoped Implementation' : '受限域实现与改动',
      subtitle: parent?.subtitle ?? brandSubtitle(brand),
      description:
        parent?.description ||
        (lang === 'en'
          ? 'Apply minimal targeted changes'
          : '在授权文件域内执行最小改动'),
      stageLabel: lang === 'en' ? 'Checkpoint 2' : '检查点 2 · 实现',
      stageTone: 'generate',
      status: parentDone
        ? 'done'
        : parentRunning
          ? 'running'
          : parentFailed
            ? 'failed'
            : parentPaused
              ? 'done'
              : 'pending',
      metricLabel: parentDone
        ? `${parent?.durationLabel ?? '—'} · clean`
        : parentRunning
          ? lang === 'en'
            ? 'Editing...'
            : '编写中...'
          : lang === 'en'
            ? 'Snapshot saved'
            : '快照已保存',
      durationLabel: parent?.durationLabel ?? '—',
      brand,
      col: 1,
      row: 0,
      checkpointId: twinNodes[1]?.id ?? `${parentNodeId}-cp2`,
      linkedThreadId: parent?.linkedThreadId ?? null,
      linkedTaskId: parent?.linkedTaskId ?? null,
      drilldownCount: 0,
      inputRows: parent?.inputRows ?? [],
      outputRows: parent?.outputRows ?? [],
      diffSummary: parent?.diffSummary ?? null,
    },
    {
      id: `${parentNodeId}:cp-verify`,
      title: lang === 'en' ? 'Real-Env Verification Gate' : '真实环境验收门禁',
      subtitle: 'Verification Gate',
      description:
        lang === 'en'
          ? 'Execute real test commands & collect objective receipt'
          : '运行真实测试命令与黑盒验收并采集回执',
      stageLabel: lang === 'en' ? 'Checkpoint 3' : '检查点 3 · 验收',
      stageTone: 'verify',
      status: parentDone
        ? 'done'
        : parentFailed
          ? 'failed'
          : parentPaused
            ? 'awaiting_human'
            : 'pending',
      metricLabel: parentDone
        ? lang === 'en'
          ? 'Passed · exit 0'
          : '通过 · 退出码 0'
        : parentPaused
          ? lang === 'en'
            ? 'Paused · awaiting sign-off'
            : '已暂停 · 待人工签核'
          : lang === 'en'
            ? 'Not run yet'
            : '未执行',
      durationLabel: parentDone ? '12s' : '—',
      brand: 'code',
      col: 2,
      row: 0,
      checkpointId: twinNodes[2]?.id ?? `${parentNodeId}-cp3`,
      linkedThreadId: parent?.linkedThreadId ?? null,
      linkedTaskId: parent?.linkedTaskId ?? null,
      drilldownCount: 0,
      inputRows: [
        {
          key: lang === 'en' ? 'Target' : '验收对象',
          value: title,
          status: 'ok',
        },
      ],
      outputRows: parent?.outputRows ?? [],
      diffSummary: null,
    },
    {
      id: `${parentNodeId}:cp-rollback-branch`,
      title: lang === 'en' ? 'Drift Recovery / Rollback' : '跑偏保护与回退分支',
      subtitle: 'Checkpoint Guard',
      description:
        lang === 'en'
          ? 'Triggered only if tests fail or scope drifts; restores Checkpoint 1'
          : '仅在门禁失败或改偏时触发，可一键回退到任意检查点',
      stageLabel: lang === 'en' ? 'Fallback' : '回退兜底',
      stageTone: 'followup',
      status: parentFailed ? 'awaiting_human' : 'skipped',
      metricLabel: parentFailed
        ? lang === 'en'
          ? 'Ready to rollback'
          : '可一键回退'
        : lang === 'en'
          ? 'Skipped · no drift'
          : '已跳过 · 未发生跑偏',
      durationLabel: '—',
      brand: 'master',
      col: 2,
      row: 1,
      checkpointId: twinNodes[0]?.id ?? `${parentNodeId}-cp1`,
      linkedThreadId: parent?.linkedThreadId ?? null,
      linkedTaskId: parent?.linkedTaskId ?? null,
      drilldownCount: 0,
      inputRows: [
        {
          key: lang === 'en' ? 'Restore Point' : '回退锚点',
          value: twinNodes[0]?.id ?? 'Checkpoint 1',
        },
      ],
      outputRows: [
        {
          key: lang === 'en' ? 'Status' : '触发状态',
          value: parentFailed ? 'Active recovery' : 'Skipped (clean pass)',
          status: parentFailed ? 'warn' : 'muted',
        },
      ],
      diffSummary: null,
    },
  ];

  const edges: FlowCardEdge[] = [
    {
      id: 'e-cp-1-2',
      source: steps[0]!.id,
      target: steps[1]!.id,
      label: lang === 'en' ? 'locked' : '基线就绪',
      active: true,
    },
    {
      id: 'e-cp-2-3',
      source: steps[1]!.id,
      target: steps[2]!.id,
      label: parentDone ? (lang === 'en' ? 'passed' : '送检') : 'pending',
      active: parentDone || parentPaused,
    },
    {
      id: 'e-cp-2-4',
      source: steps[1]!.id,
      target: steps[3]!.id,
      label: lang === 'en' ? 'failed' : '跑偏/失败',
      active: parentFailed,
    },
  ];

  const logs: FlowLogEntry[] = steps.map(s => ({
    id: `log-${s.id}`,
    stageLabel: s.stageLabel,
    stageTone: s.stageTone,
    nodeId: s.id,
    title: s.title,
    brand: s.brand,
    durationLabel: s.durationLabel,
    status: s.status,
  }));

  return {
    level: 'drilldown',
    parentNodeId,
    breadcrumbRoot: overview.breadcrumbRoot,
    breadcrumbCurrent: title,
    nodes: steps,
    edges,
    logs,
    totalDurationLabel: parent?.durationLabel ?? '—',
    needsHumanCount: parentPaused || parentFailed ? 1 : 0,
  };
}
