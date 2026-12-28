import type {
  ChangeExecutionLedger,
  ExecutionRunLogEntry,
  TaskExecutionLedgerItem,
} from '../../shared/execution-ledger.ts';
import type {
  TwinCheckpointNode,
  TwinWorkflowGraph,
} from '../../shared/twin-checkpoint-types.ts';
import type {UnifiedThreadProjection} from '../../shared/v4-types.ts';
import type {SessionPlanView} from '../../shared/session-plan-types.ts';
import {isChangePackagePath} from '../spec-workflow/scoped-file-path.ts';

export function nodeAcceptanceLabel(
  item: Pick<ParsedTaskMdItem, 'acceptance'>,
  language: string,
) {
  if (!item.acceptance) return '';
  if (item.acceptance.state === 'review' && item.acceptance.previouslyPassed)
    return language === 'en' ? 'Passed before · Recheck' : '曾通过 · 待复验';
  const labels = {
    ready: ['待执行', 'Ready'],
    waiting: ['等前置', 'Waiting'],
    held: ['暂缓', 'On hold'],
    failed: ['需返工', 'Rework'],
    review: ['待复验', 'Needs review'],
    passed: ['已验收', 'Verified'],
    group: ['逐步复核', 'Review steps'],
  } as const;
  return labels[item.acceptance.state][language === 'en' ? 1 : 0];
}
export function sessionPlanToParsedTasksMd(
  plan?: SessionPlanView | null,
): ParsedTasksMdResult | null {
  if (!plan?.phases.length) return null;
  return {
    stages: plan.phases.map(p => ({stageId: p.id, name: p.title})),
    tasks: plan.phases.flatMap(phase =>
      phase.tasks.map((task, index): ParsedTaskMdItem => ({
        id: task.id,
        code: task.code,
        title: task.title,
        description: task.acceptance?.reason || task.description,
        acceptance: task.acceptance,
        localCheck: task.localCheck,
        reportedComplete: task.reportedComplete,
        checked: task.status === 'completed',
        status:
          task.status === 'completed'
            ? 'done'
            : task.status === 'in_progress'
              ? 'running'
              : task.acceptance?.state === 'held'
                ? 'paused'
                : task.status === 'blocked' && !task.bindingId
                  ? 'awaiting_human'
                  : task.status,
        stageId: phase.id,
        stageName: phase.title,
        parentId: task.parentId ?? null,
        deps: task.deps ?? [],
        depsDeclared: task.deps !== undefined,
        linkedThreadId: task.linkedThreadId,
        owner: task.ownerLabel ?? '',
        ...(task.executionGroupId
          ? {executionGroupId: task.executionGroupId}
          : {}),
        checkpointId: task.checkpointId ?? null,
        reqIds: task.reqIds ?? [],
        scope: task.fileScope,
        specFile: task.specFile,
        verifyCommand: task.verifyCommand,
        lineNumber: index + 1,
      })),
    ),
    errors: [],
  };
}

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
  | 'in_review'
  | 'blocked'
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

export function plannedTaskSteps(
  lines: readonly string[],
  row: ParsedTaskMdItem,
) {
  const steps: string[] = [];
  for (let i = row.lineNumber; i < lines.length; i++) {
    const match = /^ {2}- (.+)$/.exec(lines[i]!);
    if (!match) break;
    steps.push(match[1]!);
  }
  return steps;
}

export function taskCardEntries(markdown: string) {
  const entries: {title: string; checked?: boolean}[] = [];
  let inSteps = false;
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (/^#{1,6}\s/.test(line)) {
      inSteps =
        /^#{1,6}\s+(?:\d+[.、)]\s*)?(?:具体任务内容|任务步骤|实施步骤|执行步骤|工作步骤|implementation steps|steps)(?:$|[\s:：（(])/i.test(
          line,
        );
      continue;
    }
    if (!inSteps) continue;
    const step = /^(?:[-*]\s+\[([ xX])\]|\d+[.)、])\s+(.+?)\s*$/.exec(line);
    if (!step) continue;
    entries.push({
      title: step[2]!,
      checked:
        step[1] === undefined ? undefined : step[1].toLowerCase() === 'x',
    });
  }
  return entries;
}

export function taskCardFile(id: string, explicit?: string | null) {
  return explicit || 'tasks/' + (/^T/i.test(id) ? id : 'Task-' + id) + '.md';
}

export interface ParsedTaskMdItem {
  readonly acceptance?: import('../../shared/session-plan-types.ts').NodeAcceptance;
  readonly localCheck?: import('../../shared/session-plan-types.ts').SessionPlanTaskItem['localCheck'];
  readonly reportedComplete?: boolean;
  readonly code?: string;
  readonly status?: FlowNodeStatus;
  readonly linkedThreadId?: string;
  readonly description?: string;
  readonly id: string;
  readonly title: string;
  readonly checked: boolean;
  readonly stageId: string;
  readonly stageName: string;
  readonly parentId: string | null;
  readonly deps: readonly string[];
  readonly depsDeclared?: boolean;
  readonly owner: string;
  readonly verifier?: string;
  readonly executionGroupId?: string | null;
  readonly checkpointId: string | null;
  readonly reqIds: readonly string[];
  readonly scope?: readonly string[];
  readonly inputs?: readonly string[];
  readonly generated?: readonly string[];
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

export type FlowNodeRunLogEntry = ExecutionRunLogEntry;

export interface FlowExecutionGroupCardStateLike {
  readonly taskId: string;
  readonly checkpointId?: string | null;
  readonly commitSha?: string | null;
  readonly status?: string;
  readonly error?: string | null;
}

export interface FlowExecutionGroupLike {
  readonly id: string;
  readonly taskIds: readonly string[];
  readonly ownerBotId?: string;
  readonly threadId?: string | null;
  readonly worktreePath?: string | null;
  readonly status?: string;
  readonly cardStates?: readonly FlowExecutionGroupCardStateLike[];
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
  readonly executionGroupId?: string | null;
  readonly isDrilldownEntry?: boolean;
  readonly inputRows: readonly FlowInspectorRow[];
  readonly outputRows: readonly FlowInspectorRow[];
  readonly diffSummary: string | null;
  readonly rollbackReasonHint?: string;
  readonly runLogs?: readonly FlowNodeRunLogEntry[];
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
  readonly entryNodeId?: string | null;
  readonly executionGroupId?: string | null;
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
  readonly executionLedger?: ChangeExecutionLedger | null;
  readonly executionGroups?: readonly FlowExecutionGroupLike[] | null;
  readonly language?: 'zh-CN' | 'en';
}

function findLedgerTask(
  ledger: ChangeExecutionLedger | null | undefined,
  nodeId: string,
  linkedTaskId: string | null | undefined,
  title?: string,
): TaskExecutionLedgerItem | null {
  if (!ledger?.tasks) return null;
  const candidates = [
    linkedTaskId ?? '',
    nodeId.replace(/^(md:|plan:|task:)/, ''),
  ].filter(Boolean);
  for (const key of candidates) {
    if (ledger.tasks[key]) return ledger.tasks[key]!;
  }
  if (linkedTaskId || !title) return null;
  const ids = new Set(title.match(/[a-zA-Z0-9_.-]+/g) ?? []);
  const matching = Object.values(ledger.tasks).filter(task =>
    ids.has(task.taskId),
  );
  return matching.length === 1 ? matching[0]! : null;
}

const META_KEY_SET = new Set([
  'id',
  'parent',
  'deps',
  'owner',
  'verifier',
  'group',
  'scope',
  'inputs',
  'generated',
  'req',
  'cp',
  'checkpoint',
  'spec',
  'verify',
]);

function parseMetaPairs(
  raw: string,
  errors: string[],
  line: number,
): Record<string, string> {
  const out: Record<string, string> = {};
  const tokenRe = /(?:^|[\s|])([a-zA-Z0-9_-]+)\s*:\s*([^\s|]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(raw)) !== null) {
    const key = match[1]!.toLowerCase();
    if (
      (key === 'inputs' || key === 'generated') &&
      /^(?:id|parent|deps|owner|verifier|group|scope|inputs|generated|req|cp|checkpoint|spec|verify):/i.test(
        match[2]!,
      ) &&
      /:\s+$/.test(match[0].slice(0, -match[2]!.length))
    ) {
      tokenRe.lastIndex -= match[2]!.length + 1;
      continue;
    }
    if ((key === 'owner' || key === 'verifier') && out[key] !== undefined)
      errors.push('Duplicate ' + key + ' at line ' + line);
    if ((key === 'id' || key === 'group') && out[key] !== undefined) {
      errors.push('Duplicate ' + key + ' at line ' + line);
      continue;
    }
    if (key !== 'verify') {
      out[key] = match[2]!;
      continue;
    }
    const start = tokenRe.lastIndex - match[2]!.length;
    const rest = raw.slice(start);
    const unquoted = rest.replace(
      /"(?:\\.|[^"\\])*(?:"|$)|'[^']*(?:'|$)/g,
      value => '_'.repeat(value.length),
    );
    let next = -1;
    const sepKeyRe = /(\|\s*|\s+)([a-zA-Z0-9_-]+)\s*:/g;
    let sepMatch: RegExpExecArray | null;
    while ((sepMatch = sepKeyRe.exec(unquoted)) !== null) {
      const candidateKey = sepMatch[2]!.toLowerCase();
      if (!META_KEY_SET.has(candidateKey) || candidateKey === 'verify') {
        continue;
      }
      const hasPipe = sepMatch[1]!.includes('|');
      // Only split verify on an already-parsed key (e.g. `group:` inside `echo group: fake`)
      // when separated by an explicit pipe delimiter AND the key is not already fixed (`id`/`group`).
      if (!hasPipe && out[candidateKey] !== undefined) {
        continue;
      }
      if (
        hasPipe &&
        (candidateKey === 'id' || candidateKey === 'group') &&
        out[candidateKey] !== undefined
      ) {
        continue;
      }
      next = sepMatch.index;
      break;
    }
    const end = next < 0 ? raw.length : start + next;
    out.verify = raw.slice(start, end).trim();
    tokenRe.lastIndex = end;
  }
  return out;
}

/**
 * Parses concise hierarchical tasks.md with HTML comment metadata:
 *   <!-- stage: S1 | name: 信息架构瘦身 | gate: ui-probe -->
 *   - [ ] **T1** 重构左侧栏 <!-- id:T1 parent:- deps:- owner:claude cp:cp-sidebar req:REQ-01 -->
 */
export function parseTasksMarkdown(
  markdown: string,
  changeId?: string,
  frozenVisualCards?: ReadonlySet<string>,
): ParsedTasksMdResult {
  const lines = markdown.split(/\r?\n/);
  const stages: ParsedTaskMdStage[] = [];
  const tasks: ParsedTaskMdItem[] = [];
  const errors: string[] = [];

  let currentStage: ParsedTaskMdStage = {
    stageId: 'S0',
    name: 'Plan',
  };
  const explicitStages = /<!--\s*(?:stage|phase)\s*:/i.test(markdown);
  const stageSeen = new Set<string>();
  const indentStack: Array<{indent: number; id: string}> = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const lineNumber = i + 1;
    const heading = !explicitStages && line.match(/^#{2,3}\s+(.+)$/);
    if (heading) {
      currentStage = {
        stageId: 'P' + (stages.length + 1),
        name: heading[1]!.trim(),
      };
      indentStack.length = 0;
      continue;
    }

    // Stage directive comment: <!-- stage: S1 | name: ... | gate: ... -->
    const stageMatch = line.match(/<!--\s*(?:stage|phase)\s*:\s*([^>]+)-->/i);
    if (stageMatch && !/^\s*[-*+]\s*\[/.test(line)) {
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
      indentStack.length = 0;
      currentStage = {stageId: firstVal, name, gate};
      if (!stageSeen.has(firstVal)) {
        stages.push(currentStage);
        stageSeen.add(firstVal);
      }
      continue;
    }

    const taskMatch = line.match(/^(\s*)[-*+]\s*\[([ xX])\]\s*(.+)$/);
    if (!taskMatch) continue;

    const indent = taskMatch[1]!.length;
    const checked = taskMatch[2]!.toLowerCase() === 'x';
    const rawBody = taskMatch[3]!;
    const commentMatch = rawBody.match(/<!--([\s\S]*?)-->/);
    const meta = commentMatch
      ? parseMetaPairs(commentMatch[1]!, errors, lineNumber)
      : {};
    const visibleBody = rawBody.replace(/<!--[\s\S]*?-->/g, '').trim();

    const boldIdMatch = visibleBody.match(
      /^\*\*(?:Task\s+)?([A-Za-z0-9._-]+)\*\*\s*(.+)$/i,
    );
    const explicitId = meta.id || boldIdMatch?.[1] || `T${tasks.length + 1}`;
    const rawTitle = (boldIdMatch?.[2] ?? visibleBody).trim();
    const tag = rawTitle.match(
      /^\[(?:ADDED|MODIFIED|REMOVED)\s*[·|:]\s*(REQ-[\w.-]+)\]\s*/i,
    );
    const cleanTitle = tag ? rawTitle.slice(tag[0].length) : rawTitle;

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

    if (!reqIds.length && tag) reqIds.push(tag[1]!);
    const scope =
      meta.scope && meta.scope !== '-' && meta.scope !== 'none'
        ? meta.scope
            .split(/[,;]/)
            .map(s => s.trim())
            .filter(Boolean)
        : undefined;
    const files = (value?: string) =>
      value && value !== '-' && value !== '[]' ? value.split(/[,;]/) : [];
    const inputs = files(meta.inputs);
    const generated = files(meta.generated);
    const specFile =
      meta.spec && meta.spec !== '-' && meta.spec !== 'none'
        ? meta.spec.trim()
        : null;
    const rawGroup = meta.group?.trim();
    const executionGroupId =
      rawGroup && rawGroup !== '-' && rawGroup.toLowerCase() !== 'none'
        ? rawGroup
        : null;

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
      ...(meta.deps ? {depsDeclared: true} : {}),
      owner: meta.owner || '',
      ...(meta.verifier ? {verifier: meta.verifier} : {}),
      ...(executionGroupId ? {executionGroupId} : {}),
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
      ...(inputs.length ? {inputs} : {}),
      ...(generated.length ? {generated} : {}),
      ...(specFile ? {specFile} : {}),
      ...(meta.verify ? {verifyCommand: meta.verify} : {}),
      lineNumber,
    });
    indentStack.push({indent, id: explicitId});
  }

  // Validate duplicate IDs, missing dependencies, and cycles
  const byId = new Map<string, ParsedTaskMdItem>();
  for (const item of tasks) {
    if (changeId) {
      const report = 'docs/changes/' + changeId + '/verification.md';
      const test = /^npx playwright test (tests\/[\w-]+\.spec\.[cm]?js)$/.exec(
        item.verifyCommand ?? '',
      )?.[1];
      const legacy =
        frozenVisualCards?.has(item.id) &&
        item.owner === 'core-builder' &&
        test &&
        item.scope?.includes(test) &&
        item.scope.some(f => f.endsWith('.png')) &&
        item.scope.every(
          f =>
            f === report ||
            f === test ||
            /^artifacts\/(?:[\w-]+\/)*[\w-]+\.png$/.test(f),
        );
      const reserved = item.scope?.find(
        file =>
          isChangePackagePath(file, changeId) && !(legacy && file === report),
      );
      if (reserved)
        errors.push(
          `Task "${item.id}" includes ${reserved} in its implementation scope (line ${item.lineNumber}). Plan the product files and their checks. The change package is read-only during implementation.`,
        );
    }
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
      return '管家';
  }
}

function mapThreadStatus(thread: UnifiedThreadProjection): FlowNodeStatus {
  // Older reviews recorded an explicit sign-off wait as a paused thread.
  if (
    thread.status === 'paused' &&
    thread.mode === 'review' &&
    /^(?:awaiting human sign-off|等待人工签字|等待人工确认)/i.test(
      thread.lastSummary?.trim() ?? '',
    )
  )
    return 'awaiting_human';
  switch (thread.status) {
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
    case 'stalled':
      return 'paused';
    case 'awaiting_human':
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
    return {label: lang === 'en' ? 'Verify' : '质量核验', tone: 'verify'};
  }
  if (s.includes('spec') || s.includes('prd') || s.includes('需求')) {
    return {label: lang === 'en' ? 'Spec' : '规格对齐', tone: 'ingest'};
  }
  if (s.includes('follow') || s.includes('待签') || s.includes('待拍板')) {
    return {label: lang === 'en' ? 'Follow-up' : '待拍板', tone: 'followup'};
  }
  return {label: lang === 'en' ? 'Implement' : '工程实现', tone: 'generate'};
}

function formatCanonicalTaskCode(rawId: string): string {
  if (/^Task\s+/i.test(rawId)) return rawId;
  if (/^T\d/i.test(rawId)) return `Task ${rawId.slice(1)}`;
  return /^\d+(?:\.\d+)*$/.test(rawId) ? `Task ${rawId}` : rawId;
}

function matchLiveThreadForTask(
  item: ParsedTaskMdItem,
  liveThreads: readonly UnifiedThreadProjection[],
): UnifiedThreadProjection | undefined {
  if (item.status) {
    return liveThreads.find(th => th.threadId === item.linkedThreadId);
  }
  const token = item.id.toLowerCase();
  return liveThreads.find(th =>
    (th.title + ' ' + (th.goal ?? ''))
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .includes(token),
  );
}

function mapExecutionGroupCardStatus(
  raw: string | null | undefined,
): FlowNodeStatus | null {
  switch ((raw ?? '').trim().toLowerCase()) {
    case 'completed':
    case 'done':
      return 'done';
    case 'running':
    case 'in_progress':
      return 'running';
    case 'failed':
      return 'failed';
    case 'suspended':
    case 'paused':
      return 'paused';
    case 'skipped':
      return 'skipped';
    case 'pending':
      return 'pending';
    default:
      return null;
  }
}

function resolveTaskItemStatus(
  item: ParsedTaskMdItem,
  matchedThread: UnifiedThreadProjection | undefined,
  cardState?: FlowExecutionGroupCardStateLike,
): FlowNodeStatus {
  if (item.status) return item.status;
  if (matchedThread) return mapThreadStatus(matchedThread);
  const groupCardStatus = mapExecutionGroupCardStatus(cardState?.status);
  if (groupCardStatus) return groupCardStatus;
  return item.checked ? 'done' : 'pending';
}

function formatTaskMetric(
  item: ParsedTaskMdItem,
  status: FlowNodeStatus,
  thread: UnifiedThreadProjection | undefined,
  duration: string,
  lang: 'zh-CN' | 'en',
): string {
  const en = lang === 'en';
  if (status === 'running') return en ? 'Running' : '进行中';
  if (item.localCheck === 'failed') return en ? 'Check failed' : '实测失败';
  if (
    item.acceptance &&
    !['group', 'ready', 'review', 'waiting'].includes(item.acceptance.state)
  )
    return nodeAcceptanceLabel(item, lang);
  if (item.localCheck === 'passed')
    return en ? 'Checked · Awaiting review' : '已实测 · 待独验';
  if (item.localCheck === 'pending')
    return en ? 'Awaiting check' : '已提交 · 待实测';
  if (item.reportedComplete && !item.checked)
    return en ? 'Built · Awaiting review' : '已开发 · 待独验';
  if (item.acceptance && item.acceptance.state !== 'ready')
    return nodeAcceptanceLabel(item, lang);
  if (status === 'in_review') return en ? 'In review' : '待复核';
  if (status === 'blocked' || status === 'awaiting_human')
    return en ? 'Blocked' : '受阻';
  if (status === 'paused') return en ? 'On hold' : '暂缓';
  if (status === 'failed') return en ? 'Failed' : '失败';
  if (thread)
    return `${Math.max(1, thread.eventCount)} ${en ? 'events' : '步'} · ${duration}`;
  if (status === 'done') return en ? 'Completed' : '已完成';
  return en ? 'Ready' : '待执行';
}

function orderExecutionGroupMembers(
  members: readonly ParsedTaskMdItem[],
  orderHint?: readonly string[],
): ParsedTaskMdItem[] {
  if (members.length <= 1) return [...members];
  const hintIndex = new Map<string, number>();
  orderHint?.forEach((id, idx) => {
    if (!hintIndex.has(id)) hintIndex.set(id, idx);
  });
  const compareOrder = (a: ParsedTaskMdItem, b: ParsedTaskMdItem): number => {
    if (a.lineNumber !== b.lineNumber) return a.lineNumber - b.lineNumber;
    const ha = hintIndex.get(a.id);
    const hb = hintIndex.get(b.id);
    if (ha !== undefined && hb !== undefined && ha !== hb) return ha - hb;
    if (ha !== undefined && hb === undefined) return -1;
    if (ha === undefined && hb !== undefined) return 1;
    return a.id.localeCompare(b.id);
  };

  const memberById = new Map<string, ParsedTaskMdItem>();
  for (const m of members) {
    if (!memberById.has(m.id)) memberById.set(m.id, m);
  }
  const uniqueMembers = Array.from(memberById.values());
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const m of uniqueMembers) {
    inDegree.set(m.id, 0);
    dependents.set(m.id, []);
  }

  for (const m of uniqueMembers) {
    const seenDeps = new Set<string>();
    for (const dep of m.deps) {
      if (dep === m.id || seenDeps.has(dep) || !memberById.has(dep)) continue;
      seenDeps.add(dep);
      inDegree.set(m.id, (inDegree.get(m.id) ?? 0) + 1);
      dependents.get(dep)!.push(m.id);
    }
  }

  const ready: ParsedTaskMdItem[] = uniqueMembers
    .filter(m => (inDegree.get(m.id) ?? 0) === 0)
    .sort(compareOrder);
  const ordered: ParsedTaskMdItem[] = [];
  const emitted = new Set<string>();

  while (ready.length > 0) {
    ready.sort(compareOrder);
    const current = ready.shift()!;
    if (emitted.has(current.id)) continue;
    emitted.add(current.id);
    ordered.push(current);
    for (const nextId of dependents.get(current.id) ?? []) {
      const nextDeg = (inDegree.get(nextId) ?? 0) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        const nextItem = memberById.get(nextId);
        if (nextItem) ready.push(nextItem);
      }
    }
  }

  // Fallback when the group contains a cycle: append remaining items in source line order.
  if (ordered.length < uniqueMembers.length) {
    const remaining = uniqueMembers
      .filter(m => !emitted.has(m.id))
      .sort(compareOrder);
    ordered.push(...remaining);
  }
  return ordered;
}

function groupTaskCardKey(groupId: string, taskId: string): string {
  return `${groupId}\0${taskId}`;
}

interface ExecutionGroupIndex {
  readonly taskToGroupId: ReadonlyMap<string, string>;
  readonly membersByGroupId: ReadonlyMap<string, readonly ParsedTaskMdItem[]>;
  readonly groupRecordById: ReadonlyMap<string, FlowExecutionGroupLike>;
  readonly cardStateByGroupTask: ReadonlyMap<
    string,
    FlowExecutionGroupCardStateLike
  >;
}

function buildExecutionGroupIndex(
  tasks: readonly ParsedTaskMdItem[],
  executionGroups?: readonly FlowExecutionGroupLike[] | null,
): ExecutionGroupIndex {
  const groupRecordById = new Map<string, FlowExecutionGroupLike>();
  const persistedTaskGroup = new Map<string, string>();
  const cardStateByGroupTask = new Map<
    string,
    FlowExecutionGroupCardStateLike
  >();

  for (const grp of executionGroups ?? []) {
    const gid = grp.id.trim();
    if (!gid) continue;
    // First-write wins to align with latest-run-first ordering from listRuns().
    if (!groupRecordById.has(gid)) {
      groupRecordById.set(gid, grp);
    }
    for (const taskId of grp.taskIds) {
      const cleanTaskId = taskId.trim();
      if (cleanTaskId && !persistedTaskGroup.has(cleanTaskId)) {
        persistedTaskGroup.set(cleanTaskId, gid);
      }
    }
    for (const card of grp.cardStates ?? []) {
      const cleanTaskId = card.taskId.trim();
      if (cleanTaskId) {
        const key = groupTaskCardKey(gid, cleanTaskId);
        if (!cardStateByGroupTask.has(key)) {
          cardStateByGroupTask.set(key, card);
        }
      }
    }
  }

  const taskToGroupId = new Map<string, string>();
  const rawByGroup = new Map<string, ParsedTaskMdItem[]>();
  for (const task of tasks) {
    const gid =
      task.executionGroupId?.trim() || persistedTaskGroup.get(task.id) || '';
    if (!gid) continue;
    taskToGroupId.set(task.id, gid);
    const bucket = rawByGroup.get(gid) ?? [];
    bucket.push(task);
    rawByGroup.set(gid, bucket);
  }

  const membersByGroupId = new Map<string, readonly ParsedTaskMdItem[]>();
  for (const [gid, rawMembers] of rawByGroup.entries()) {
    const record = groupRecordById.get(gid);
    membersByGroupId.set(
      gid,
      orderExecutionGroupMembers(rawMembers, record?.taskIds),
    );
  }

  return {
    taskToGroupId,
    membersByGroupId,
    groupRecordById,
    cardStateByGroupTask,
  };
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

  if (input.liveThreads.length > 0 && !input.parsedTasksMd?.tasks.length) {
    const orchestratorId = 'orch-root';
    nodes.push({
      id: orchestratorId,
      title: lang === 'en' ? 'Chief Dispatch' : '管家分发',
      subtitle: 'Orchestrator · DAG',
      description:
        lang === 'en'
          ? `Coordinating ${input.liveThreads.length} isolated worker threads`
          : `并行调度 ${input.liveThreads.length} 条隔离工程线程`,
      stageLabel: lang === 'en' ? 'Ingest' : '任务编排',
      stageTone: 'ingest',
      status: 'done',
      metricLabel: `${input.liveThreads.length} ${lang === 'en' ? 'threads' : '条线程'}`,
      durationLabel: '—',
      brand: 'master',
      col: 0,
      row: 0,
      checkpointId: null,
      linkedThreadId: null,
      linkedTaskId: null,
      drilldownCount: 0,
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
      title: lang === 'en' ? 'Chief Dispatch' : '管家分发',
      brand: 'master',
      durationLabel: '—',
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
      const status = mapThreadStatus(th);
      const durMs = computeThreadDurationMs(th);
      totalMs += durMs;
      const durLabel =
        durMs > 0 ? formatMs(durMs) : status === 'running' ? '...' : '—';
      const stage = inferStageFromText(`${th.title} ${th.mode}`, lang);
      const nodeId = `th:${th.threadId}`;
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
        drilldownCount: 0,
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
      const status = mapThreadStatus(th);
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
            ? 'Independent verification & sign-off'
            : '独立复核与签收'),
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
        drilldownCount: 0,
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

    const statuses = input.liveThreads.map(mapThreadStatus);
    const stopped = statuses.some(s => s === 'paused' || s === 'failed');
    const gateStatus: FlowNodeStatus = stopped ? 'paused' : 'pending';
    const gateMessage = stopped
      ? lang === 'en'
        ? 'Rework pending'
        : '等待内部处理'
      : statuses.includes('awaiting_human')
        ? lang === 'en'
          ? 'Awaiting sign-off'
          : '等待签字'
        : statuses.every(s => s === 'done')
          ? lang === 'en'
            ? 'Independent check pending'
            : '等待独立验收'
          : lang === 'en'
            ? 'Waiting for workers'
            : '等待执行完成';
    const gateId = 'delivery-gate';
    nodes.push({
      id: gateId,
      title:
        lang === 'en' ? 'Release & Evidence Archive' : '验收归档与回执确认',
      subtitle: 'Verification Archive',
      description:
        lang === 'en'
          ? 'Real-environment verification receipt & baseline merge'
          : '真实环境验收回执校验与基线归档',
      stageLabel: lang === 'en' ? 'Schedule' : '终局归档',
      stageTone: 'schedule',
      status: gateStatus,
      metricLabel: gateMessage,
      durationLabel: '—',
      brand: 'code',
      col: auditThreads.length > 0 ? 3 : 2,
      row: 0,
      checkpointId: null,
      linkedThreadId: null,
      linkedTaskId: null,
      drilldownCount: 0,
      inputRows: [
        {
          key: lang === 'en' ? 'Threads' : '汇总线程数',
          value: `${input.liveThreads.filter(t => t.status === 'done').length}/${input.liveThreads.length} done`,
          status: statuses.every(s => s === 'done') ? 'ok' : 'warn',
        },
      ],
      outputRows: [
        {
          key: lang === 'en' ? 'Archive State' : '归档结论',
          value: gateMessage,
          status: stopped ? 'warn' : 'muted',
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

    const groupIndex = buildExecutionGroupIndex(
      input.parsedTasksMd.tasks,
      input.executionGroups,
    );
    const groupDoneCountById = new Map<string, number>();
    const groupOwnChildrenCountById = new Map<string, number>();
    for (const [gid, members] of groupIndex.membersByGroupId.entries()) {
      if (members.length < 2) continue;
      const memberIdSet = new Set(members.map(m => m.id));
      let doneCount = 0;
      let ownChildrenCount = 0;
      for (const member of members) {
        const memberThread = matchLiveThreadForTask(member, input.liveThreads);
        const memberCardState = groupIndex.cardStateByGroupTask.get(
          groupTaskCardKey(gid, member.id),
        );
        if (
          resolveTaskItemStatus(member, memberThread, memberCardState) ===
          'done'
        ) {
          doneCount += 1;
        }
        ownChildrenCount += input.parsedTasksMd.tasks.filter(
          c => c.parentId === member.id && !memberIdSet.has(c.id),
        ).length;
      }
      groupDoneCountById.set(gid, doneCount);
      groupOwnChildrenCountById.set(gid, ownChildrenCount);
    }

    const taskNodesByStage = new Map<number, FlowCardNode[]>();

    for (const item of topTasks) {
      const stageIdx = stageOrder.get(item.stageId) ?? 0;
      const col = stageIdx * 2;
      const row = rowByCol.get(col) ?? 0;
      rowByCol.set(col, row + 1);
      const children = input.parsedTasksMd.tasks.filter(
        c => c.parentId === item.id,
      );
      const groupId = groupIndex.taskToGroupId.get(item.id) ?? null;
      const groupMembers = groupId
        ? (groupIndex.membersByGroupId.get(groupId) ?? [])
        : [];
      const isMultiCardGroup = Boolean(groupId && groupMembers.length >= 2);
      const groupDoneCount =
        isMultiCardGroup && groupId
          ? (groupDoneCountById.get(groupId) ?? 0)
          : 0;
      const groupOwnChildrenCount =
        isMultiCardGroup && groupId
          ? (groupOwnChildrenCountById.get(groupId) ?? 0)
          : 0;
      const cardState = groupId
        ? groupIndex.cardStateByGroupTask.get(
            groupTaskCardKey(groupId, item.id),
          )
        : undefined;
      const effectiveCheckpointId =
        cardState?.checkpointId || item.checkpointId;
      const matchedThread = matchLiveThreadForTask(item, input.liveThreads);
      const brand = normalizeBrand(
        matchedThread?.modelLabel || matchedThread?.vendorBrand || item.owner,
      );
      const status = resolveTaskItemStatus(item, matchedThread, cardState);
      const durMs = matchedThread ? computeThreadDurationMs(matchedThread) : 0;
      totalMs += durMs;
      const durLabel =
        durMs > 0 ? formatMs(durMs) : status === 'running' ? '...' : '—';
      const canonicalCode = item.code ?? formatCanonicalTaskCode(item.id);
      const cleanTitle = item.title.startsWith(canonicalCode + ' ')
        ? item.title.slice(canonicalCode.length).trim()
        : item.title;
      const node: FlowCardNode = {
        id: `md:${item.id}`,
        title: `${canonicalCode} ${cleanTitle || item.title}`.trim(),
        subtitle: matchedThread
          ? brandSubtitle(brand, matchedThread.modelLabel)
          : item.owner ||
            item.reqIds.join(', ') ||
            (lang === 'en' ? 'Unassigned' : '未分派'),
        description:
          item.acceptance?.reason ||
          matchedThread?.lastSummary ||
          item.description ||
          (item.scope?.length
            ? item.scope.join(', ')
            : item.reqIds.length > 0
              ? item.reqIds.join(', ')
              : item.stageName),
        stageLabel: item.stageName,
        stageTone: tones[stageIdx % tones.length]!,
        status,
        metricLabel: formatTaskMetric(
          item,
          status,
          matchedThread,
          durLabel,
          lang,
        ),
        durationLabel: durLabel,
        brand,
        col,
        row,
        checkpointId: effectiveCheckpointId,
        linkedThreadId: item.linkedThreadId ?? matchedThread?.threadId ?? null,
        linkedTaskId: item.id,
        drilldownCount: isMultiCardGroup
          ? groupMembers.length * 2 + groupOwnChildrenCount
          : children.length,
        ...(isMultiCardGroup && groupId ? {executionGroupId: groupId} : {}),
        inputRows: [
          {
            key: lang === 'en' ? 'Task' : '任务编号',
            value: canonicalCode,
            status: 'ok',
          },
          ...(isMultiCardGroup && groupId
            ? [
                {
                  key: lang === 'en' ? 'Execution Group' : '执行组',
                  value: `${groupId} (${groupDoneCount}/${groupMembers.length})`,
                  status:
                    groupDoneCount === groupMembers.length
                      ? ('ok' as const)
                      : groupDoneCount > 0
                        ? ('warn' as const)
                        : ('muted' as const),
                },
              ]
            : []),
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
          ...(effectiveCheckpointId
            ? [
                {
                  key: 'Checkpoint',
                  value: effectiveCheckpointId,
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

    // Co-designed Stage Checkpoints (CP-1, CP-2, CP-3...) wired between stages
    const checkpointNodeByStage = new Map<number, FlowCardNode>();
    for (let sIdx = 0; sIdx < stageList.length; sIdx += 1) {
      const stageTasks = taskNodesByStage.get(sIdx) ?? [];
      if (stageTasks.length === 0) continue;
      const stageMeta = stageList[sIdx]!;
      const cpCode = `CP-${sIdx + 1}`;
      const cpNodeId = `cp:stage-${sIdx + 1}`;
      const allDone = stageTasks.every(n => n.status === 'done');
      const anyFailed = stageTasks.some(
        n => n.status === 'failed' || n.status === 'blocked',
      );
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
          ? `${lang === 'en' ? 'Checkpoint' : '检查点'} · ${stageMeta.gate}`
          : lang === 'en'
            ? 'Stage Checkpoint'
            : '阶段检查点',
        description:
          lang === 'en'
            ? `Verify the ${stageTasks.length} tasks in this stage`
            : `核验本阶段的 ${stageTasks.length} 项任务`,
        stageLabel: lang === 'en' ? 'Checkpoint' : '检查点',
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
            key: lang === 'en' ? 'Pass Criteria' : '通过条件',
            value:
              stageMeta.gate ||
              (lang === 'en' ? 'Deterministic checks green' : '校验项全部通过'),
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
          label: src.checkpointId || '',
          active: src.status === 'done',
        });
      }

      // Keep document order only when the plan omits dependencies.
      if (sIdx > 0) {
        const prevCp = checkpointNodeByStage.get(sIdx - 1);
        if (prevCp) {
          for (const tgt of stageTasks) {
            const task = topTasks.find(item => item.id === tgt.linkedTaskId);
            if (task?.depsDeclared || task?.deps.length) continue;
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
        drilldownCount: 0,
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
        drilldownCount: 0,
        inputRows: [
          {key: 'Task ID', value: task.id},
          {key: 'Files', value: files.join(', ') || '—'},
        ],
        outputRows: [{key: 'Status', value: task.status}],
        diffSummary: null,
      });
    });
  }

  const enrichedNodes = input.executionLedger
    ? nodes.map(node => {
        const ledgerTask = findLedgerTask(
          input.executionLedger,
          node.id,
          node.linkedTaskId,
          node.title,
        );
        if (!ledgerTask) return node;
        const aggregatedLogs = ledgerTask.subNodes.flatMap(sn => sn.runLogs);
        return {
          ...node,
          subtitle: ledgerTask.executor,
          durationLabel: ledgerTask.durationLabel,
          drilldownCount: node.drilldownCount || ledgerTask.subNodes.length,
          inputRows: [
            {
              key: lang === 'en' ? 'Designed By' : '设计来源',
              value: `${ledgerTask.designedAtStage}（${ledgerTask.designedBy}）`,
              status: 'ok' as const,
            },
            {
              key: lang === 'en' ? 'Decomposition' : '细节点拆解依据',
              value: ledgerTask.designRationale,
            },
            ...node.inputRows,
          ],
          runLogs: aggregatedLogs,
        };
      })
    : nodes;

  const needsHumanCount = enrichedNodes.filter(
    n => n.status === 'awaiting_human',
  ).length;

  return {
    level: 'overview',
    parentNodeId: null,
    breadcrumbRoot: rootLabel,
    breadcrumbCurrent: null,
    nodes: enrichedNodes,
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
  const cleanParentId = parentNodeId.replace(/^(?:md:|plan:|task:)/, '').trim();
  const parent =
    overview.nodes.find(n => n.id === parentNodeId) ??
    overview.nodes.find(
      n =>
        n.id === `md:${cleanParentId}` ||
        n.linkedTaskId === parentNodeId ||
        n.linkedTaskId === cleanParentId,
    );
  const title = parent?.title ?? parentNodeId;

  const allMdTasks = input.parsedTasksMd?.tasks ?? [];
  const parentTask =
    (parent?.linkedTaskId
      ? allMdTasks.find(t => t.id === parent.linkedTaskId)
      : undefined) ??
    allMdTasks.find(t => t.id === parentNodeId || t.id === cleanParentId);

  if (parentTask && allMdTasks.length > 0) {
    const groupIndex = buildExecutionGroupIndex(
      allMdTasks,
      input.executionGroups,
    );
    const groupId = groupIndex.taskToGroupId.get(parentTask.id) ?? null;
    const orderedMembers = groupId
      ? (groupIndex.membersByGroupId.get(groupId) ?? [])
      : [];

    if (groupId && orderedMembers.length >= 2) {
      const groupRecord = groupIndex.groupRecordById.get(groupId);
      const groupMemberIds = new Set(orderedMembers.map(m => m.id));
      const nodes: FlowCardNode[] = [];
      const edges: FlowCardEdge[] = [];
      const logs: FlowLogEntry[] = [];
      let totalGroupMs = 0;

      const entryNodeId = `grp:${parentTask.id}:impl`;
      const parentCanonicalCode =
        parentTask.code ?? formatCanonicalTaskCode(parentTask.id);
      const parentCleanTitle = parentTask.title.startsWith(
        parentCanonicalCode + ' ',
      )
        ? parentTask.title.slice(parentCanonicalCode.length).trim()
        : parentTask.title;
      const entryTitle =
        parent?.title ??
        `${parentCanonicalCode} ${parentCleanTitle || parentTask.title}`.trim();

      orderedMembers.forEach((member, idx) => {
        const implId = `grp:${member.id}:impl`;
        const cpId = `grp:${member.id}:cp`;
        const overviewNode = overview.nodes.find(
          n => n.linkedTaskId === member.id || n.id === `md:${member.id}`,
        );
        const cardState = groupIndex.cardStateByGroupTask.get(
          groupTaskCardKey(groupId, member.id),
        );
        const effectiveCheckpointId =
          cardState?.checkpointId || member.checkpointId || null;
        const matchedThread = matchLiveThreadForTask(member, input.liveThreads);
        const memberBrand = normalizeBrand(
          matchedThread?.modelLabel ||
            matchedThread?.vendorBrand ||
            member.owner ||
            groupRecord?.ownerBotId,
        );
        const memberStatus = resolveTaskItemStatus(
          member,
          matchedThread,
          cardState,
        );
        const implStatus: FlowNodeStatus =
          member.reportedComplete &&
          !member.checked &&
          memberStatus !== 'failed' &&
          memberStatus !== 'running'
            ? 'done'
            : memberStatus;
        const cpStatus: FlowNodeStatus =
          memberStatus === 'done'
            ? 'done'
            : member.localCheck === 'failed' || memberStatus === 'failed'
              ? 'failed'
              : memberStatus === 'in_review' ||
                  member.localCheck === 'passed' ||
                  (member.reportedComplete && !member.checked)
                ? 'in_review'
                : memberStatus === 'blocked' ||
                    memberStatus === 'awaiting_human' ||
                    memberStatus === 'paused'
                  ? memberStatus
                  : 'pending';

        const durMs = matchedThread
          ? computeThreadDurationMs(matchedThread)
          : 0;
        totalGroupMs += durMs;
        const ledgerTask = findLedgerTask(
          input.executionLedger,
          `md:${member.id}`,
          member.id,
          member.title,
        );
        const durLabel =
          durMs > 0
            ? formatMs(durMs)
            : ledgerTask?.durationLabel ||
              (implStatus === 'running' ? '...' : '—');
        const canonicalCode = member.code ?? formatCanonicalTaskCode(member.id);
        const cleanMemberTitle = member.title.startsWith(canonicalCode + ' ')
          ? member.title.slice(canonicalCode.length).trim()
          : member.title;
        const implStageLabel = lang === 'en' ? 'Implement' : '编码实现';
        const cpStageLabel = lang === 'en' ? 'Verify & CP' : '验证封存';
        const isEntry = member.id === parentTask.id;
        const memberRunLogs =
          overviewNode?.runLogs ??
          ledgerTask?.subNodes.flatMap(sn => sn.runLogs);

        const implNode: FlowCardNode = {
          id: implId,
          title: `${canonicalCode} · ${cleanMemberTitle || member.title}`,
          subtitle: matchedThread
            ? brandSubtitle(memberBrand, matchedThread.modelLabel)
            : member.owner ||
              groupRecord?.ownerBotId ||
              (lang === 'en' ? 'Implementer' : '编码实现'),
          description:
            member.acceptance?.reason ||
            matchedThread?.lastSummary ||
            member.description ||
            (member.scope?.length ? member.scope.join(', ') : member.title),
          stageLabel: implStageLabel,
          stageTone: 'generate',
          status: implStatus,
          metricLabel: formatTaskMetric(
            member,
            implStatus,
            matchedThread,
            durLabel,
            lang,
          ),
          durationLabel: durLabel,
          brand: memberBrand,
          col: idx * 2,
          row: 0,
          checkpointId: null,
          linkedThreadId:
            member.linkedThreadId ??
            matchedThread?.threadId ??
            groupRecord?.threadId ??
            null,
          linkedTaskId: member.id,
          drilldownCount: 0,
          executionGroupId: groupId,
          ...(isEntry ? {isDrilldownEntry: true} : {}),
          inputRows: [
            {
              key: lang === 'en' ? 'Execution Group' : '执行组',
              value: `${groupId} (${idx + 1}/${orderedMembers.length})`,
              status: 'ok',
            },
            {
              key: lang === 'en' ? 'Task' : '任务编号',
              value: canonicalCode,
              status: 'ok',
            },
            ...(member.reqIds.length > 0
              ? [
                  {
                    key: 'REQ',
                    value: member.reqIds.join(', '),
                    status: 'ok' as const,
                  },
                ]
              : []),
            ...(member.scope && member.scope.length > 0
              ? [
                  {
                    key: lang === 'en' ? 'Files' : '目标文件',
                    value: member.scope.join(', '),
                  },
                ]
              : []),
            {
              key: lang === 'en' ? 'Depends On' : '前置依赖',
              value:
                member.deps.map(formatCanonicalTaskCode).join(', ') ||
                (lang === 'en' ? 'None' : '无'),
            },
          ],
          outputRows: [
            {
              key: lang === 'en' ? 'Status' : '当前状态',
              value: implStatus,
              status:
                implStatus === 'done'
                  ? 'ok'
                  : implStatus === 'failed'
                    ? 'error'
                    : 'muted',
            },
            ...(effectiveCheckpointId
              ? [
                  {
                    key: 'Checkpoint',
                    value: effectiveCheckpointId,
                    status:
                      cpStatus === 'done'
                        ? ('ok' as const)
                        : ('muted' as const),
                  },
                ]
              : []),
            ...(matchedThread
              ? [
                  {
                    key: lang === 'en' ? 'Thread' : '绑定线程',
                    value: `${matchedThread.botName || matchedThread.botId} · ${matchedThread.status}`,
                    status:
                      implStatus === 'done'
                        ? ('ok' as const)
                        : ('warn' as const),
                  },
                ]
              : []),
          ],
          diffSummary:
            overviewNode?.diffSummary ??
            (matchedThread?.worktreePath || groupRecord?.worktreePath
              ? `${lang === 'en' ? 'Worktree' : '工作树'}: ${matchedThread?.worktreePath ?? groupRecord?.worktreePath}`
              : null),
          ...(memberRunLogs?.length ? {runLogs: memberRunLogs} : {}),
        };

        const cpBrand = member.verifier
          ? normalizeBrand(member.verifier)
          : 'master';
        const cpMetric =
          cpStatus === 'done'
            ? lang === 'en'
              ? 'Sealed'
              : '已封存'
            : cpStatus === 'failed'
              ? lang === 'en'
                ? 'Verify failed'
                : '验证失败'
              : cpStatus === 'in_review'
                ? lang === 'en'
                  ? 'Awaiting verify'
                  : '待验证'
                : cpStatus === 'blocked' || cpStatus === 'awaiting_human'
                  ? lang === 'en'
                    ? 'Blocked'
                    : '受阻'
                  : lang === 'en'
                    ? 'Pending'
                    : '待封存';

        const cpNode: FlowCardNode = {
          id: cpId,
          title: effectiveCheckpointId
            ? `${effectiveCheckpointId} · ${canonicalCode}`
            : `${canonicalCode} · ${lang === 'en' ? 'Verify & Checkpoint' : '验证与封存'}`,
          subtitle: member.verifyCommand
            ? lang === 'en'
              ? 'Verify & Checkpoint'
              : '独立验证 · 检查点封存'
            : lang === 'en'
              ? 'Checkpoint Seal'
              : '检查点封存',
          description:
            cardState?.error ||
            member.verifyCommand ||
            (lang === 'en'
              ? `Verify and seal rollback checkpoint for ${canonicalCode}`
              : `独立验证并封存 ${canonicalCode} 可回退检查点`),
          stageLabel: cpStageLabel,
          stageTone: 'schedule',
          status: cpStatus,
          metricLabel: cpMetric,
          durationLabel: '—',
          brand: cpBrand,
          col: idx * 2 + 1,
          row: 0,
          checkpointId: effectiveCheckpointId,
          linkedThreadId: null,
          linkedTaskId: member.id,
          drilldownCount: 0,
          executionGroupId: groupId,
          inputRows: [
            {
              key: lang === 'en' ? 'Execution Group' : '执行组',
              value: `${groupId} (${idx + 1}/${orderedMembers.length})`,
              status: 'ok',
            },
            {
              key: lang === 'en' ? 'Verify' : '验收命令',
              value:
                member.verifyCommand ||
                (lang === 'en' ? 'Task verification suite' : '任务独立验收'),
            },
            ...(member.verifier
              ? [
                  {
                    key: lang === 'en' ? 'Verifier' : '验证者',
                    value: member.verifier,
                  },
                ]
              : []),
          ],
          outputRows: [
            {
              key: 'Checkpoint',
              value:
                effectiveCheckpointId ||
                (lang === 'en' ? 'Pending seal' : '待生成'),
              status:
                cpStatus === 'done'
                  ? 'ok'
                  : cpStatus === 'failed'
                    ? 'error'
                    : 'muted',
            },
            {
              key: lang === 'en' ? 'Rollback Anchor' : '回退锚点',
              value: effectiveCheckpointId || '—',
              status: cpStatus === 'done' ? 'ok' : 'muted',
            },
            ...(cardState?.commitSha
              ? [
                  {
                    key: 'Commit',
                    value: cardState.commitSha,
                    status: 'ok' as const,
                  },
                ]
              : []),
          ],
          diffSummary: null,
          ...(effectiveCheckpointId
            ? {
                rollbackReasonHint:
                  lang === 'en'
                    ? `Rewind worktree to ${effectiveCheckpointId} (${canonicalCode})`
                    : `将工作树回退至 ${canonicalCode} 检查点 ${effectiveCheckpointId}`,
              }
            : {}),
        };

        nodes.push(implNode, cpNode);
        logs.push(
          {
            id: `log-${implId}`,
            stageLabel: implStageLabel,
            stageTone: 'generate',
            nodeId: implId,
            title: implNode.title,
            brand: memberBrand,
            durationLabel: durLabel,
            status: implStatus,
          },
          {
            id: `log-${cpId}`,
            stageLabel: cpStageLabel,
            stageTone: 'schedule',
            nodeId: cpId,
            title: cpNode.title,
            brand: cpBrand,
            durationLabel: '—',
            status: cpStatus,
          },
        );

        edges.push({
          id: `e-${implId}-${cpId}`,
          source: implId,
          target: cpId,
          label: lang === 'en' ? 'verify' : '验收',
          active: implStatus === 'done',
        });

        if (idx < orderedMembers.length - 1) {
          const nextMember = orderedMembers[idx + 1]!;
          const nextImplId = `grp:${nextMember.id}:impl`;
          edges.push({
            id: `e-${cpId}-${nextImplId}`,
            source: cpId,
            target: nextImplId,
            label: effectiveCheckpointId || (lang === 'en' ? 'next' : '续作'),
            active: cpStatus === 'done',
          });
        }

        const ownSubtasks = allMdTasks.filter(
          c => c.parentId === member.id && !groupMemberIds.has(c.id),
        );
        ownSubtasks.forEach((child, subIdx) => {
          const subBrand = normalizeBrand(child.owner);
          const subStatus: FlowNodeStatus =
            child.status ?? (child.checked ? 'done' : 'pending');
          const subNodeId = `sub:${child.id}`;
          nodes.push({
            id: subNodeId,
            title: `${child.code ?? child.id} · ${child.title}`,
            subtitle:
              child.owner ||
              child.reqIds.join(', ') ||
              (lang === 'en' ? 'Unassigned' : '未分派'),
            description:
              child.description ||
              child.scope?.join(', ') ||
              (child.checkpointId
                ? `Checkpoint ${child.checkpointId}`
                : child.title),
            stageLabel:
              lang === 'en' ? `Step ${subIdx + 1}` : `子项 ${subIdx + 1}`,
            stageTone: 'verify',
            status: subStatus,
            metricLabel:
              nodeAcceptanceLabel(child, lang) ||
              (child.checked
                ? lang === 'en'
                  ? 'Passed'
                  : '已通过'
                : lang === 'en'
                  ? 'Not run yet'
                  : '待执行'),
            durationLabel: '—',
            brand: subBrand,
            col: idx * 2,
            row: subIdx + 1,
            checkpointId: child.checkpointId,
            linkedThreadId: child.linkedThreadId ?? null,
            linkedTaskId: child.id,
            drilldownCount: 0,
            executionGroupId: groupId,
            inputRows: [
              {
                key: lang === 'en' ? 'Subtask' : '子任务',
                value: child.code ?? child.id,
                status: 'ok',
              },
              {key: 'Deps', value: child.deps.join(', ') || 'None'},
            ],
            outputRows: [
              {
                key: 'Status',
                value: subStatus,
                status: child.checked ? 'ok' : 'muted',
              },
            ],
            diffSummary: null,
          });
          edges.push({
            id: `e-${implId}-${subNodeId}`,
            source: implId,
            target: subNodeId,
            label: child.code ?? child.id,
            active: subStatus === 'done',
          });
          logs.push({
            id: `log-${subNodeId}`,
            stageLabel:
              lang === 'en' ? `Step ${subIdx + 1}` : `子项 ${subIdx + 1}`,
            stageTone: 'verify',
            nodeId: subNodeId,
            title: `${child.code ?? child.id} · ${child.title}`,
            brand: subBrand,
            durationLabel: '—',
            status: subStatus,
          });
        });
      });

      return {
        level: 'drilldown',
        parentNodeId,
        entryNodeId,
        executionGroupId: groupId,
        breadcrumbRoot: overview.breadcrumbRoot,
        breadcrumbCurrent:
          lang === 'en'
            ? `${groupId} · Entry ${entryTitle}`
            : `${groupId} · 入口 ${entryTitle}`,
        nodes,
        edges,
        logs,
        totalDurationLabel:
          totalGroupMs > 0
            ? formatMs(totalGroupMs)
            : (parent?.durationLabel ?? '—'),
        needsHumanCount: nodes.filter(n => n.status === 'awaiting_human')
          .length,
      };
    }
  }

  const children = parent?.linkedTaskId
    ? input.parsedTasksMd?.tasks.filter(t => t.parentId === parent.linkedTaskId)
    : undefined;
  const ledgerTask = findLedgerTask(
    input.executionLedger,
    parentNodeId,
    parent?.linkedTaskId,
    title,
  );
  if (!children?.length && ledgerTask && ledgerTask.subNodes.length > 0) {
    const ledgerNodes: FlowCardNode[] = ledgerTask.subNodes.map(sn => ({
      id: `${parentNodeId}:${sn.id}`,
      title: sn.title,
      subtitle: sn.subtitle,
      description: sn.description,
      stageLabel: sn.stageLabel,
      stageTone: sn.stageTone,
      status: sn.status,
      metricLabel: sn.metricLabel,
      durationLabel: sn.durationLabel,
      brand: sn.brand,
      col: sn.col,
      row: sn.row,
      checkpointId: sn.checkpointId ?? null,
      linkedThreadId: parent?.linkedThreadId ?? null,
      linkedTaskId: parent?.linkedTaskId ?? ledgerTask.taskId,
      drilldownCount: 0,
      inputRows: [
        {
          key: lang === 'en' ? 'Designed At' : '设计来源',
          value: `${sn.designedAtStage}（${sn.designedBy}）`,
          status: 'ok',
        },
        ...sn.inputRows,
      ],
      outputRows: sn.outputRows,
      diffSummary: sn.diffSummary ?? null,
      runLogs: sn.runLogs,
    }));
    const idMap = new Map(
      ledgerTask.subNodes.map(sn => [sn.id, `${parentNodeId}:${sn.id}`]),
    );
    const ledgerEdges: FlowCardEdge[] = ledgerTask.subEdges
      .filter(e => idMap.has(e.source) && idMap.has(e.target))
      .map(e => ({
        id: e.id,
        source: idMap.get(e.source)!,
        target: idMap.get(e.target)!,
        label: e.label,
        active: e.active,
      }));
    const ledgerLogs: FlowLogEntry[] = ledgerNodes.map(n => ({
      id: `log-${n.id}`,
      stageLabel: n.stageLabel,
      stageTone: n.stageTone,
      nodeId: n.id,
      title: n.title,
      brand: n.brand,
      durationLabel: n.durationLabel,
      status: n.status,
    }));
    return {
      level: 'drilldown',
      parentNodeId,
      breadcrumbRoot: overview.breadcrumbRoot,
      breadcrumbCurrent: `${title} · ${ledgerTask.designedAtStage}`,
      nodes: ledgerNodes,
      edges: ledgerEdges,
      logs: ledgerLogs,
      totalDurationLabel: ledgerTask.durationLabel,
      needsHumanCount: ledgerNodes.filter(n => n.status === 'awaiting_human')
        .length,
    };
  }

  if (parent && children?.length) {
    const nodes: FlowCardNode[] = [];
    const edges: FlowCardEdge[] = [];
    const logs: FlowLogEntry[] = [];
    children.forEach((child, idx) => {
      const brand = normalizeBrand(child.owner);
      const status: FlowNodeStatus =
        child.status ?? (child.checked ? 'done' : 'pending');
      const nodeId = `sub:${child.id}`;
      nodes.push({
        id: nodeId,
        title: `${child.code ?? child.id} · ${child.title}`,
        subtitle:
          child.owner ||
          child.reqIds.join(', ') ||
          (lang === 'en' ? 'Unassigned' : '未分派'),
        description:
          child.description ||
          child.scope?.join(', ') ||
          (child.checkpointId
            ? `Checkpoint ${child.checkpointId}`
            : child.title),
        stageLabel: lang === 'en' ? `Step ${idx + 1}` : `第 ${idx + 1} 步`,
        stageTone: idx === children.length - 1 ? 'verify' : 'generate',
        status,
        metricLabel:
          nodeAcceptanceLabel(child, lang) ||
          (child.checked
            ? lang === 'en'
              ? 'Passed'
              : '已通过'
            : lang === 'en'
              ? 'Not run yet'
              : '待执行'),
        durationLabel: '—',
        brand,
        col: idx,
        row: 0,
        checkpointId: child.checkpointId,
        linkedThreadId: child.linkedThreadId ?? null,
        linkedTaskId: child.id,
        drilldownCount: 0,
        inputRows: [
          {
            key: lang === 'en' ? 'Subtask' : '子任务',
            value: child.code ?? child.id,
            status: 'ok',
          },
          {key: 'Deps', value: child.deps.join(', ') || 'None'},
        ],
        outputRows: [
          {
            key: 'Status',
            value: status,
            status: child.checked ? 'ok' : 'muted',
          },
        ],
        diffSummary: null,
      });
      for (const dep of child.deps) {
        const source = children.find(t => t.id === dep);
        if (source)
          edges.push({
            id: 'sub:' + dep + '->' + child.id,
            source: 'sub:' + dep,
            target: nodeId,
            label: dep,
            active: source.checked,
          });
      }
      logs.push({
        id: `log-${nodeId}`,
        stageLabel: lang === 'en' ? `Step ${idx + 1}` : `第 ${idx + 1} 步`,
        stageTone: 'generate',
        nodeId,
        title: `${child.code ?? child.id} · ${child.title}`,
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
      needsHumanCount: nodes.filter(n => n.status === 'awaiting_human').length,
    };
  }

  const members = parent?.id.startsWith('cp:stage-')
    ? overview.nodes.filter(n => n.linkedTaskId && n.col === parent.col - 1)
    : [];
  const ids = new Set(members.map(n => n.id));
  return {
    level: 'drilldown',
    parentNodeId,
    breadcrumbRoot: overview.breadcrumbRoot,
    breadcrumbCurrent: title,
    nodes: members.map((n, index) => ({...n, col: index, row: 0})),
    edges: overview.edges.filter(e => ids.has(e.source) && ids.has(e.target)),
    logs: overview.logs.filter(l => ids.has(l.nodeId)),
    totalDurationLabel: parent?.durationLabel ?? '—',
    needsHumanCount: members.filter(n => n.status === 'awaiting_human').length,
  };
}
