/**
 * Pure Single-Executor Fine-Grained Twin Checkpoint Graph engine (zero I/O).
 *
 * PM Agent decomposes a workflow into fine-grained atomic checkpoints inside
 * collapsible Phase containers. A SINGLE persistent Worker Agent traverses the
 * checkpoints sequentially, compacting working memory at Checkpoint boundaries
 * for long-context stability and supporting clean rollback with Ghost revisions.
 */

import {createHash} from 'node:crypto';
import {ForgeError} from '../../shared/errors.ts';
import type {
  KernelId,
  SpecIRContract,
  TaskDecompositionPlan,
  TurnDiffSnapshot,
} from '../../shared/v4-types.ts';
import type {
  TwinCheckpointEdge,
  TwinCheckpointNode,
  TwinCheckpointStatus,
  TwinExecutorBinding,
  TwinRollbackRecord,
  TwinWorkflowGraph,
} from '../../shared/twin-checkpoint-types.ts';

export interface BuildTwinGraphInput {
  readonly sessionId: string;
  readonly title: string;
  readonly specIR?: SpecIRContract | null;
  readonly plan?: TaskDecompositionPlan | null;
  readonly executorKernel?: KernelId;
  readonly executorModelLabel?: string;
  readonly language?: 'en' | 'zh-CN';
  readonly nowIso?: string;
  readonly source?: 'project' | 'demo';
  readonly snapshots?: readonly TurnDiffSnapshot[];
  readonly verifiedRepositoryRoot?: string;
}

interface PhaseSeed {
  readonly code: string;
  readonly title: string;
  readonly description: string;
  readonly gateLabel: string;
  readonly tasks: readonly {
    readonly taskId?: string;
    readonly code: string;
    readonly title: string;
    readonly description: string;
    readonly fileScope: readonly string[];
    readonly checks: readonly string[];
    readonly status: TwinCheckpointStatus;
    readonly digest: string;
  }[];
}

function shortHash(seed: string): string {
  return createHash('sha256').update(seed).digest('hex').slice(0, 10);
}

function computeStabilityScore(
  nodes: readonly TwinCheckpointNode[],
  executorBudgetPct: number,
  rollbackCount: number,
): number {
  const liveNodes = nodes.filter(n => n.status !== 'ghost');
  const failedCount = liveNodes.filter(n => n.status === 'failed').length;
  const budgetPenalty = Math.max(0, executorBudgetPct - 55) * 0.6;
  const failurePenalty = failedCount * 14;
  const rollbackPenalty = Math.min(rollbackCount * 3, 12);
  const score = Math.round(
    Math.max(
      40,
      Math.min(99, 98 - budgetPenalty - failurePenalty - rollbackPenalty),
    ),
  );
  return score;
}

function summarizeCheckpointCounts(nodes: readonly TwinCheckpointNode[]): {
  readonly total: number;
  readonly passed: number;
} {
  const trackable = nodes.filter(
    n =>
      n.status !== 'ghost' &&
      (n.kind === 'task' || n.kind === 'gate' || n.kind === 'checkpoint'),
  );
  const passed = trackable.filter(n => n.status === 'passed').length;
  return {total: trackable.length, passed};
}

function resolveTaskWaveIndex(
  task: TaskDecompositionPlan['tasks'][number],
): number {
  if (typeof task.waveIndex === 'number' && Number.isFinite(task.waveIndex)) {
    return Math.max(0, Math.floor(task.waveIndex));
  }
  const probe = `${task.id ?? ''} ${task.title ?? ''}`;
  const m = /(?:^|[^0-9])(?:P|T)?([1-9])\.\d+/i.exec(probe);
  if (m) return Math.max(0, Number(m[1]) - 1);
  return 0;
}

function buildPhaseSeedsFromPlan(
  plan: TaskDecompositionPlan,
  isEn: boolean,
): PhaseSeed[] {
  const indexed = plan.tasks.map(t => ({
    task: t,
    wave: resolveTaskWaveIndex(t),
  }));
  const waves = Array.from(new Set(indexed.map(x => x.wave))).sort(
    (a, b) => a - b,
  );
  return waves.map((wave, idx) => {
    const waveTasks = indexed.filter(x => x.wave === wave).map(x => x.task);
    return {
      code: `P${idx + 1}`,
      title: isEn
        ? `Phase ${idx + 1} · Wave ${wave + 1}`
        : `阶段 P${idx + 1} · 第 ${wave + 1} 波次交付`,
      description: isEn
        ? 'Fine-grained atomic checkpoints executed sequentially by specialist workers.'
        : 'PM 细粒度拆解的原子检查点，由专职 Bot 按波次推进与门禁验收。',
      gateLabel: isEn
        ? `Gate P${idx + 1} (Lint / Typecheck / Unit)`
        : `P${idx + 1} 门禁 (Lint / 类型 / 单测)`,
      tasks: waveTasks.map((task, tIdx) => {
        const fileScope = Array.isArray(task.fileScope) ? task.fileScope : [];
        const checks = Array.isArray(task.acceptanceChecks)
          ? task.acceptanceChecks
          : [];
        const rawStatus = String(task.status ?? 'pending');
        return {
          taskId: task.id,
          code: `T${idx + 1}.${tIdx + 1}`,
          title: task.title,
          description: task.description ?? '',
          fileScope,
          checks,
          status:
            rawStatus === 'completed' ||
            rawStatus === 'passed' ||
            rawStatus === 'done'
              ? 'passed'
              : rawStatus === 'running' || rawStatus === 'active'
                ? 'active'
                : rawStatus === 'failed' || rawStatus === 'blocked'
                  ? 'failed'
                  : 'pending',
          digest:
            task.outputSummary ||
            (isEn
              ? `Scoped to ${fileScope.join(', ') || 'workspace'}`
              : `作用域锁定：${fileScope.join(', ') || '工作区'}`),
        };
      }),
    };
  });
}

function buildDefaultPhaseSeeds(
  title: string,
  specIR: SpecIRContract | null | undefined,
  isEn: boolean,
): PhaseSeed[] {
  const specModules = specIR?.modules ?? [];
  if (specModules.length >= 2) {
    const phase1Tasks = specModules.slice(0, 3).map((m, idx) => ({
      code: `T1.${idx + 1}`,
      title: isEn ? `Contract: ${m.title}` : `契约建模：${m.title}`,
      description: m.boundaryPseudocode || m.title,
      fileScope: m.allowedPaths,
      checks: (m.verificationChecks ?? []).slice(0, 2),
      status: 'passed' as TwinCheckpointStatus,
      digest: isEn
        ? `Verified schema & boundaries for ${m.title}.`
        : `已锚定 ${m.title} 的类型契约与文件边界。`,
    }));

    const phase2Tasks = specModules.map((m, idx) => ({
      code: `T2.${idx + 1}`,
      title: isEn ? `Implement: ${m.title}` : `核心实现：${m.title}`,
      description: m.boundaryPseudocode || m.title,
      fileScope: m.allowedPaths,
      checks: (m.verificationChecks ?? []).slice(0, 2),
      status: (idx === 0
        ? 'passed'
        : idx === 1
          ? 'active'
          : 'pending') as TwinCheckpointStatus,
      digest:
        idx === 0
          ? isEn
            ? `Implemented ${m.title} with passing deterministic checks.`
            : `${m.title} 核心逻辑已落地并通过单测。`
          : idx === 1
            ? isEn
              ? `Single worker actively implementing ${m.title} within bounded context.`
              : `单一 Worker 正在受控上下文内实现 ${m.title}。`
            : isEn
              ? 'Queued behind preceding checkpoint digest.'
              : '等待上一检查点摘要交接后启动。',
    }));

    return [
      {
        code: 'P1',
        title: isEn
          ? 'Phase 1 · Domain & Contracts'
          : 'Phase 1 · 领域模型与接口契约',
        description: isEn
          ? 'Freeze typed schemas and invariants before implementation.'
          : '先冻结强类型数据契约与边界不变量，避免返工。',
        gateLabel: isEn
          ? 'Gate P1 (Schema & Typecheck)'
          : 'P1 门禁 (契约与类型检查)',
        tasks: phase1Tasks,
      },
      {
        code: 'P2',
        title: isEn
          ? 'Phase 2 · Core Implementation'
          : 'Phase 2 · 核心模块按序实现',
        description: isEn
          ? 'Single persistent Worker traverses fine-grained checkpoints with clean compaction.'
          : '单一持久 Worker 逐节点推进，每个检查点自动压缩上下文防漂移。',
        gateLabel: isEn
          ? 'Gate P2 (Lint & Integration Test)'
          : 'P2 门禁 (Lint 与集成测试)',
        tasks: phase2Tasks,
      },
      {
        code: 'P3',
        title: isEn
          ? 'Phase 3 · Verification & Release'
          : 'Phase 3 · 独立审校与交付归档',
        description: isEn
          ? 'Adversarial boundary verification, rollback drill, and final package.'
          : '边界回归测试、检查点回退校验与发布归档。',
        gateLabel: isEn ? 'Gate P3 (TQLA Audit)' : 'P3 门禁 (独立交叉审校)',
        tasks: [
          {
            code: 'T3.1',
            title: isEn
              ? 'Boundary & Fail-Closed Tests'
              : '异常边界与 fail-closed 单测',
            description: isEn
              ? 'Assert fail-closed behavior and audit immutability.'
              : '验证超时硬拒绝与不可变审计日志。',
            fileScope: ['verify/**'],
            checks: ['npm run verify:gates'],
            status: 'pending',
            digest: isEn
              ? 'Awaiting Phase 2 checkpoint.'
              : '等待 Phase 2 检查点封板。',
          },
          {
            code: 'T3.2',
            title: isEn ? 'UI / Contract Parity Check' : '界面与契约一致性核验',
            description: isEn
              ? 'Verify end-to-end artifacts match frozen Spec IR.'
              : '核对最终交付产物与冻结 Spec IR 零偏差。',
            fileScope: ['renderer/src/**'],
            checks: ['npm run build'],
            status: 'pending',
            digest: isEn ? 'Pending verification.' : '待验证。',
          },
        ],
      },
    ];
  }

  return [
    {
      code: 'P1',
      title: isEn
        ? 'Phase 1 · Domain Schema & Policy'
        : 'Phase 1 · 领域契约与风控基线',
      description: isEn
        ? `PM decomposition for "${title}" — contracts frozen before coding.`
        : `PM 为「${title}」拆解的契约基线，编码前先锁死类型与接口。`,
      gateLabel: isEn ? 'Gate P1 (Typecheck)' : 'P1 门禁 (类型检查)',
      tasks: [
        {
          code: 'T1.1',
          title: isEn
            ? 'Define Domain Contracts & Invariants'
            : '定义领域契约与状态机不变量',
          description: isEn
            ? 'Encode legal states in strict TypeScript unions.'
            : '用严格联合类型消除非法状态。',
          fileScope: ['src/shared/**'],
          checks: ['tsc --noEmit'],
          status: 'passed',
          digest: isEn
            ? 'Frozen 4 core state contracts with zero any escapes.'
            : '已冻结 4 组核心状态契约，零隐式 any。',
        },
        {
          code: 'T1.2',
          title: isEn
            ? 'Wire SQLite Persistence & Schema'
            : '落地 SQLite 持久化与索引',
          description: isEn
            ? 'Add durable tables and migration guards.'
            : '建立可重启恢复的持久表与唯一索引。',
          fileScope: ['src/store/**'],
          checks: ['schema idempotency test'],
          status: 'passed',
          digest: isEn
            ? 'Persistence tables verified across cold restart.'
            : '持久化表结构通过冷重启恢复测试。',
        },
        {
          code: 'T1.3',
          title: isEn
            ? 'Establish Fail-Closed Rule Engine'
            : '实现 fail-closed 规则判定器',
          description: isEn
            ? 'Reject ambiguous or timed-out requests safely.'
            : '超时与歧义输入默认硬拒绝并记入审计日志。',
          fileScope: ['src/core/**'],
          checks: ['rule boundary unit tests'],
          status: 'passed',
          digest: isEn
            ? 'Boundary matrix 100% green across 12 cases.'
            : '12 组边界测试用例全部通过。',
        },
      ],
    },
    {
      code: 'P2',
      title: isEn
        ? 'Phase 2 · Engine & API Execution'
        : 'Phase 2 · 核心引擎与接口编排',
      description: isEn
        ? 'Single persistent Worker executes atomic steps with bounded context.'
        : '单一持久 Worker 按节点推进，每步受限于最小文件作用域与上下文预算。',
      gateLabel: isEn
        ? 'Gate P2 (Lint & Integration)'
        : 'P2 门禁 (Lint 与集成测试)',
      tasks: [
        {
          code: 'T2.1',
          title: isEn
            ? 'Implement Core Orchestration Pipeline'
            : '实现核心状态编排流水线',
          description: isEn
            ? 'Connect domain engine with idempotent command handlers.'
            : '串联领域引擎与幂等命令调度器。',
          fileScope: ['src/engines/**'],
          checks: ['idempotency replay test'],
          status: 'passed',
          digest: isEn
            ? 'Pipeline executes cleanly; checkpoint hash recorded.'
            : '主链路跑通并写入检查点哈希。',
        },
        {
          code: 'T2.2',
          title: isEn
            ? 'Approval Gate & Audit Stream'
            : '审批门禁与不可变审计流',
          description: isEn
            ? 'Pause high-impact steps for structured human verdict.'
            : '高影响变更自动挂起等待单题结构化确认。',
          fileScope: ['src/server/**'],
          checks: ['approval TOCTOU test'],
          status: 'active',
          digest: isEn
            ? 'Single worker implementing approval endpoint (context 34%).'
            : '单一 Worker 正在实现审批端点（上下文占用 34%）。',
        },
        {
          code: 'T2.3',
          title: isEn
            ? 'Rollback & Recovery Handler'
            : '检查点回退与异常恢复接口',
          description: isEn
            ? 'Rewind to any verified checkpoint and preserve ghost audit trail.'
            : '支持回退至任意历史检查点并保留 Ghost 修订轨迹。',
          fileScope: ['src/core/**', 'src/server/**'],
          checks: ['rollback invariance test'],
          status: 'pending',
          digest: isEn
            ? 'Waiting for T2.2 checkpoint.'
            : '等待 T2.2 检查点完成。',
        },
      ],
    },
    {
      code: 'P3',
      title: isEn
        ? 'Phase 3 · Verification & Delivery'
        : 'Phase 3 · 独立验真与发布归档',
      description: isEn
        ? 'Independent QA audit, visual check, and release artifact assembly.'
        : '独立交叉审校、端到端实测与发布产物封存。',
      gateLabel: isEn ? 'Gate P3 (Full Verify)' : 'P3 门禁 (全量验收)',
      tasks: [
        {
          code: 'T3.1',
          title: isEn ? 'End-to-End Regression Suite' : '端到端回归测试套件',
          description: isEn
            ? 'Execute full API + state-machine verification.'
            : '执行全链路接口与状态机回归测试。',
          fileScope: ['verify/**'],
          checks: ['npm run verify:gates'],
          status: 'pending',
          digest: isEn
            ? 'Queued behind Phase 2 checkpoint.'
            : '等待 Phase 2 门禁通过。',
        },
        {
          code: 'T3.2',
          title: isEn ? 'Release Summary & Handover' : '发布摘要与上下文沉淀',
          description: isEn
            ? 'Consolidate key decisions into workspace memory.'
            : '将关键决策与验收证据沉淀至工作区记忆库。',
          fileScope: ['docs/**'],
          checks: ['evidence checksum'],
          status: 'pending',
          digest: isEn ? 'Queued for final archive.' : '等待最终归档。',
        },
      ],
    },
  ];
}

function buildTwinLayout(input: BuildTwinGraphInput): TwinWorkflowGraph {
  const isEn = input.language === 'en';
  const nowIso = input.nowIso ?? new Date().toISOString();
  const executorKernel: KernelId = input.executorKernel ?? 'pi';
  const executorModelLabel =
    input.executorModelLabel ??
    (executorKernel === 'pi'
      ? 'Pi Coding Agent'
      : executorKernel === 'claude-code'
        ? 'Claude Code'
        : executorKernel === 'codex'
          ? 'Codex CLI'
          : 'Single Persistent Worker');

  const phaseSeeds =
    input.plan && input.plan.tasks.length > 0
      ? buildPhaseSeedsFromPlan(input.plan, isEn)
      : input.source === 'demo'
        ? buildDefaultPhaseSeeds(input.title, input.specIR, isEn)
        : [];

  const nodes: TwinCheckpointNode[] = [];
  const edges: TwinCheckpointEdge[] = [];

  const startId = `${input.sessionId}:start`;
  nodes.push({
    id: startId,
    code: 'START',
    parentPhaseId: null,
    kind: 'start',
    title: isEn ? 'Workflow Start' : '流程启动',
    description: isEn
      ? 'PM freezes scope and binds ONE persistent Worker Agent to traverse checkpoints.'
      : 'PM 冻结任务拆解，并将整张双生图绑定给单一持久 Worker 按检查点执行。',
    status: 'passed',
    fileScope: [],
    acceptanceChecks: [],
    inputContract: 'Frozen intent & baseline repository snapshot',
    outputContract: 'Initialized Twin Checkpoint Graph',
    checkpointHash: shortHash(`${input.sessionId}:start`),
    contextDigest: isEn
      ? 'Baseline clean; single-executor lane initialized.'
      : '基线就绪，单一执行器车道已初始化。',
    contextBudgetPct: 8,
    compactionReset: false,
    attempt: 1,
    revision: 1,
    ghostOfNodeId: null,
    restoreTargetId: null,
    updatedAt: nowIso,
  });

  const baseCpId = `${input.sessionId}:cp-0`;
  nodes.push({
    id: baseCpId,
    code: 'CP-0',
    parentPhaseId: null,
    kind: 'checkpoint',
    title: isEn ? 'Baseline Checkpoint' : '基线检查点 CP-0',
    description: isEn
      ? 'Git tree snapshot & compact spec anchor before first mutation.'
      : '首次改动前的 Git Tree 快照与精简规格锚点。',
    status: 'passed',
    fileScope: [],
    acceptanceChecks: ['git status clean'],
    inputContract: 'START',
    outputContract: 'Verified rollback anchor CP-0',
    checkpointHash: shortHash(`${input.sessionId}:cp-0`),
    contextDigest: isEn
      ? 'Clean rollback baseline locked.'
      : '已锁定安全回退基线。',
    contextBudgetPct: 12,
    compactionReset: true,
    attempt: 1,
    revision: 1,
    ghostOfNodeId: null,
    restoreTargetId: null,
    updatedAt: nowIso,
  });
  edges.push({
    id: `e:${startId}->${baseCpId}`,
    source: startId,
    target: baseCpId,
    kind: 'sequence',
    label: 'init',
  });

  let prevSpineId = baseCpId;
  let runningBudget = 14;
  let compactionCount = 1;
  let activeNodeId: string | null = null;

  for (let pIdx = 0; pIdx < phaseSeeds.length; pIdx++) {
    const p = phaseSeeds[pIdx]!;
    const phaseId = `${input.sessionId}:phase-${pIdx + 1}`;
    const allPassed = p.tasks.every(t => t.status === 'passed');
    const anyActive = p.tasks.some(
      t => t.status === 'active' || t.status === 'awaiting_human',
    );
    const anyFailed = p.tasks.some(t => t.status === 'failed');
    const phaseStatus: TwinCheckpointStatus = anyFailed
      ? 'failed'
      : anyActive
        ? 'active'
        : allPassed
          ? 'passed'
          : 'pending';

    nodes.push({
      id: phaseId,
      code: p.code,
      parentPhaseId: null,
      kind: 'phase',
      title: p.title,
      description: p.description,
      status: phaseStatus,
      fileScope: Array.from(new Set(p.tasks.flatMap(t => t.fileScope))),
      acceptanceChecks: [p.gateLabel],
      inputContract: `Checkpoint CP-${pIdx}`,
      outputContract: `Verified ${p.code} deliverables`,
      checkpointHash: allPassed ? shortHash(`${phaseId}:rev1`) : null,
      contextDigest: p.description,
      contextBudgetPct: runningBudget,
      compactionReset: false,
      attempt: 1,
      revision: 1,
      ghostOfNodeId: null,
      restoreTargetId: null,
      collapsed: false,
      updatedAt: nowIso,
    });
    edges.push({
      id: `e:${prevSpineId}->${phaseId}`,
      source: prevSpineId,
      target: phaseId,
      kind: 'sequence',
      label: 'phase',
    });

    let prevTaskId: string | null = null;
    for (const task of p.tasks) {
      const taskId = `${input.sessionId}:${task.code.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      if (task.status === 'passed') {
        runningBudget = Math.min(68, runningBudget + 9);
      } else if (task.status === 'active') {
        runningBudget = Math.min(72, runningBudget + 7);
        if (!activeNodeId) activeNodeId = taskId;
      }
      nodes.push({
        id: taskId,
        code: task.code,
        parentPhaseId: phaseId,
        kind: 'task',
        title: task.title,
        description: task.description,
        status: task.status,
        fileScope: task.fileScope,
        acceptanceChecks: task.checks,
        inputContract: prevTaskId
          ? `Digest of ${prevTaskId}`
          : `Phase ${p.code} entry`,
        outputContract: `Verified diff + checkpoint digest for ${task.code}`,
        checkpointHash:
          task.status === 'passed' ? shortHash(`${taskId}:rev1`) : null,
        contextDigest: task.digest,
        contextBudgetPct: runningBudget,
        compactionReset: false,
        attempt: task.status === 'pending' ? 0 : 1,
        revision: 1,
        ghostOfNodeId: null,
        restoreTargetId: null,
        updatedAt: nowIso,
        taskId: task.taskId,
      });
      if (prevTaskId) {
        edges.push({
          id: `e:${prevTaskId}->${taskId}`,
          source: prevTaskId,
          target: taskId,
          kind: 'sequence',
          label: '',
        });
      }
      prevTaskId = taskId;
    }

    const gateId = `${input.sessionId}:gate-${pIdx + 1}`;
    const gateStatus: TwinCheckpointStatus = allPassed ? 'passed' : 'pending';
    nodes.push({
      id: gateId,
      code: `G${pIdx + 1}`,
      parentPhaseId: null,
      kind: 'gate',
      title: p.gateLabel,
      description: isEn
        ? 'Deterministic lint/typecheck/test gate before sealing checkpoint.'
        : '封存检查点前的确定性 Lint、类型与测试门禁。',
      status: gateStatus,
      fileScope: [],
      acceptanceChecks: ['npm run lint', 'npm run typecheck'],
      inputContract: `${p.code} tasks complete`,
      outputContract: 'Zero lint/type/test regressions',
      checkpointHash: allPassed ? shortHash(`${gateId}:rev1`) : null,
      contextDigest: allPassed
        ? isEn
          ? 'All deterministic checks passed.'
          : '全部确定性门禁通过。'
        : isEn
          ? 'Pending phase completion.'
          : '等待当前阶段原子任务完成。',
      contextBudgetPct: runningBudget,
      compactionReset: false,
      attempt: allPassed ? 1 : 0,
      revision: 1,
      ghostOfNodeId: null,
      restoreTargetId: null,
      updatedAt: nowIso,
    });
    edges.push({
      id: `e:${phaseId}->${gateId}`,
      source: phaseId,
      target: gateId,
      kind: 'gate_pass',
      label: 'verify',
    });

    const cpId = `${input.sessionId}:cp-${pIdx + 1}`;
    const cpStatus: TwinCheckpointStatus = allPassed ? 'passed' : 'pending';
    if (allPassed) {
      runningBudget = 18;
      compactionCount += 1;
    }
    nodes.push({
      id: cpId,
      code: `CP-${pIdx + 1}`,
      parentPhaseId: null,
      kind: 'checkpoint',
      title: isEn
        ? `Checkpoint CP-${pIdx + 1} · Context Compact`
        : `检查点 CP-${pIdx + 1} · 上下文压缩封板`,
      description: isEn
        ? 'Seals verified tree SHA and compacts single-worker working memory to prevent drift.'
        : '固化已验真快照并压缩单一 Worker 工作记忆，约束长上下文稳定性。',
      status: cpStatus,
      fileScope: [],
      acceptanceChecks: ['checkpoint snapshot persisted'],
      inputContract: `Gate G${pIdx + 1} green`,
      outputContract: `Compact handoff digest + rollback anchor CP-${pIdx + 1}`,
      checkpointHash: allPassed ? shortHash(`${cpId}:rev1`) : null,
      contextDigest: allPassed
        ? isEn
          ? `Compacted working context down to 18%; safe rollback point CP-${pIdx + 1}.`
          : `工作上下文已压缩回 18%，安全回退点 CP-${pIdx + 1} 已落盘。`
        : isEn
          ? 'Will seal & compact after gate passes.'
          : '门禁通过后自动封存并重置上下文。',
      contextBudgetPct: allPassed ? 18 : runningBudget,
      compactionReset: true,
      attempt: allPassed ? 1 : 0,
      revision: 1,
      ghostOfNodeId: null,
      restoreTargetId: null,
      updatedAt: nowIso,
    });
    edges.push({
      id: `e:${gateId}->${cpId}`,
      source: gateId,
      target: cpId,
      kind: 'gate_pass',
      label: 'seal',
    });

    prevSpineId = cpId;
  }

  const decisionId = `${input.sessionId}:decision-qa`;
  const allPhasesDone = nodes
    .filter(n => n.kind === 'checkpoint')
    .every(n => n.status === 'passed');
  nodes.push({
    id: decisionId,
    code: 'DEC-QA',
    parentPhaseId: null,
    kind: 'decision',
    title: isEn ? 'QA & Release Decision' : '独立 QA 与发布裁决',
    description: isEn
      ? 'Independent verification gate. Approve to archive or trigger Restore rollback.'
      : '独立审校门禁：通过则归档交付，异常则触发检查点回退。',
    status: allPhasesDone ? 'awaiting_human' : 'pending',
    fileScope: [],
    acceptanceChecks: ['anti-self-review verified'],
    inputContract: 'Final phase checkpoint sealed',
    outputContract: 'Approve archive or rollback to checkpoint',
    checkpointHash: null,
    contextDigest: isEn
      ? 'Awaiting final QA decision.'
      : '等待最终独立审校裁决。',
    contextBudgetPct: runningBudget,
    compactionReset: false,
    attempt: 0,
    revision: 1,
    ghostOfNodeId: null,
    restoreTargetId: null,
    updatedAt: nowIso,
  });
  edges.push({
    id: `e:${prevSpineId}->${decisionId}`,
    source: prevSpineId,
    target: decisionId,
    kind: 'sequence',
    label: 'audit',
  });

  const archiveId = `${input.sessionId}:archive`;
  nodes.push({
    id: archiveId,
    code: 'ARCHIVE',
    parentPhaseId: null,
    kind: 'archive',
    title: isEn ? 'Archive & Memory Sync' : '归档与记忆沉淀',
    description: isEn
      ? 'Persist release bundle and promote verified decisions into workspace memory.'
      : '归档发布产物并将决策沉淀至工作区长期记忆。',
    status: 'pending',
    fileScope: [],
    acceptanceChecks: [],
    inputContract: 'DEC-QA approved',
    outputContract: 'Delivered software increment',
    checkpointHash: null,
    contextDigest: isEn ? 'Final delivery node.' : '最终交付节点。',
    contextBudgetPct: 15,
    compactionReset: true,
    attempt: 0,
    revision: 1,
    ghostOfNodeId: null,
    restoreTargetId: null,
    updatedAt: nowIso,
  });
  edges.push({
    id: `e:${decisionId}->${archiveId}`,
    source: decisionId,
    target: archiveId,
    kind: 'gate_pass',
    label: 'ship',
  });

  if (!activeNodeId) {
    const firstPending = nodes.find(
      n =>
        n.status === 'pending' &&
        (n.kind === 'task' ||
          n.kind === 'gate' ||
          n.kind === 'checkpoint' ||
          n.kind === 'decision'),
    );
    activeNodeId = firstPending?.id ?? null;
  }

  const counts = summarizeCheckpointCounts(nodes);
  const executor: TwinExecutorBinding = {
    executorId: `worker-${input.sessionId.slice(0, 8)}`,
    displayName: isEn ? 'Single Persistent Worker' : '单一持久执行 Worker',
    kernelId: executorKernel,
    modelLabel: executorModelLabel,
    contextBudgetPct: runningBudget,
    maxContextTokens: 200_000,
    compactionCount,
    status: activeNodeId ? 'working' : 'idle',
  };

  return {
    graphId: `twin-${input.sessionId}`,
    sessionId: input.sessionId,
    title: input.title,
    executionModel: 'single-executor-checkpoints',
    plannerRole: 'pm-agent',
    executor,
    activeNodeId,
    totalCheckpoints: counts.total,
    passedCheckpoints: counts.passed,
    contextStabilityScore: computeStabilityScore(nodes, runningBudget, 0),
    revision: 1,
    nodes,
    edges,
    rollbackHistory: [],
    updatedAt: nowIso,
  };
}

function nextProjectNode(nodes: readonly TwinCheckpointNode[]) {
  const steps = nodes.filter(isStepExecutable);
  return (
    steps.find(node => node.status === 'active') ??
    steps.find(node => node.status !== 'passed')
  );
}

export function buildSingleExecutorTwinGraph(
  input: BuildTwinGraphInput,
): TwinWorkflowGraph {
  if (input.source === 'demo') {
    return {...buildTwinLayout(input), source: 'demo'};
  }
  const plan = input.plan;
  const isEn = input.language === 'en';
  const nowIso = input.nowIso ?? new Date().toISOString();
  const layout = buildTwinLayout({...input, specIR: null, nowIso});
  const tasks = new Map(plan?.tasks.map(task => [task.id, task]));
  const snapshots = new Map<string, TurnDiffSnapshot>();
  for (const snapshot of input.snapshots ?? []) {
    const task = tasks.get(snapshot.taskId);
    if (
      snapshot.sessionId === input.sessionId &&
      task?.status === 'completed' &&
      task.executionKind === 'live' &&
      /^[0-9a-f]{40,64}$/.test(task.checkpointId ?? '') &&
      task.beforeTreeSha === snapshot.beforeTreeSha &&
      task.afterTreeSha === snapshot.afterTreeSha
    ) {
      snapshots.set(task.id, snapshot);
    }
  }
  const verified = plan?.verifiedCandidate;
  const finalGate =
    verified?.kind === 'live' &&
    verified.repositoryRoot === input.verifiedRepositoryRoot &&
    Boolean(verified.verifyCommand?.trim()) &&
    /^[0-9a-f]{40,64}$/.test(verified.commit) &&
    plan?.status === 'completed' &&
    snapshots.size > 0 &&
    snapshots.size === tasks.size
      ? layout.nodes.findLast(node => node.kind === 'gate')
      : undefined;
  let nodes: TwinCheckpointNode[] = [];
  if (tasks.size > 0) {
    nodes = layout.nodes
      .filter(node => node.kind !== 'start' && node.code !== 'CP-0')
      .map(node => {
        const task = node.taskId ? tasks.get(node.taskId) : undefined;
        const snapshot = node.taskId ? snapshots.get(node.taskId) : undefined;
        const gateVerified = node === finalGate;
        const passed = Boolean(snapshot || gateVerified);
        const status: TwinCheckpointStatus = passed
          ? 'passed'
          : task?.status === 'running' && plan?.status === 'running'
            ? 'active'
            : task?.status === 'failed'
              ? 'failed'
              : 'pending';
        const title =
          node.kind === 'checkpoint'
            ? (isEn ? 'Checkpoint ' : '检查点 ') + node.code
            : node.kind === 'gate'
              ? (isEn ? 'Verification ' : '验证门禁 ') + node.code
              : node.title;
        const description =
          node.kind === 'checkpoint'
            ? isEn
              ? 'Record the phase checkpoint after verification.'
              : '记录阶段验收后的检查点。'
            : node.kind === 'gate'
              ? isEn
                ? 'Confirm the checks for this phase.'
                : '确认本阶段的验证结果。'
              : node.kind === 'phase'
                ? isEn
                  ? 'Tasks grouped by their recorded execution wave.'
                  : '按计划记录的波次分组。'
                : node.description;
        return {
          ...node,
          title,
          description,
          status,
          acceptanceChecks:
            node.kind === 'gate'
              ? gateVerified && verified?.verifyCommand
                ? [verified.verifyCommand]
                : []
              : node.kind === 'checkpoint'
                ? []
                : node.acceptanceChecks,
          contextDigest: snapshot
            ? task?.outputSummary || snapshot.id
            : gateVerified
              ? (verified?.verifyCommand ?? '')
              : (task?.error ?? ''),
          checkpointHash: snapshot
            ? (task?.checkpointId ?? null)
            : gateVerified
              ? (verified?.commit ?? null)
              : null,
          confirmedBy: passed ? 'execution' : undefined,
          contextBudgetPct: 0,
          compactionReset: false,
          updatedAt: snapshot?.createdAt ?? plan?.updatedAt ?? nowIso,
          attempt: status === 'pending' ? 0 : 1,
        };
      });
    nodes = recomputePhaseStatuses(nodes, plan?.updatedAt ?? nowIso, false);
  }
  const ids = new Set(nodes.map(node => node.id));
  const counts = summarizeCheckpointCounts(nodes);
  const next = nextProjectNode(nodes);
  return {
    ...layout,
    source: 'project',
    planId: plan?.id,
    activeNodeId: next?.id ?? null,
    totalCheckpoints: counts.total,
    passedCheckpoints: counts.passed,
    contextStabilityScore: 0,
    executor: {
      ...layout.executor,
      status: next?.status === 'active' ? 'working' : 'idle',
      contextBudgetPct: 0,
      maxContextTokens: 0,
      compactionCount: 0,
    },
    nodes,
    edges: layout.edges.filter(
      edge => ids.has(edge.source) && ids.has(edge.target),
    ),
  };
}

/** Preserve actions recorded by the old graph while rebuilding inferred progress. */
export function restoreTwinActions(
  graph: TwinWorkflowGraph,
  saved: TwinWorkflowGraph,
): TwinWorkflowGraph {
  if (graph.source === 'demo') return {...saved, source: 'demo'};
  const legacy = saved.source === undefined;
  const samePlan = saved.planId === graph.planId;
  const isManual = (node: TwinCheckpointNode) => {
    if (node.confirmedBy === 'human') return true;
    const id = node.ghostOfNodeId ?? node.id;
    return (
      legacy &&
      isProgressNode(node) &&
      (node.status === 'passed' || node.status === 'ghost') &&
      Boolean(node.checkpointHash) &&
      node.checkpointHash !== shortHash(`${id}:rev1`) &&
      node.checkpointHash !== shortHash(id)
    );
  };
  const known = new Map(saved.nodes.map(node => [node.id, node]));
  const savedTasks = new Map(
    saved.nodes.flatMap(node =>
      node.taskId && node.status !== 'ghost'
        ? [[node.taskId, node] as const]
        : [],
    ),
  );
  const nodeFingerprint = (node: TwinCheckpointNode) =>
    [node.title, ...node.fileScope].join('\0');
  const samePhase = (node: TwinCheckpointNode) => {
    const index = node.code.match(/^(?:CP-|G)(\d+)$/)?.[1];
    if (!index) return true;
    const phaseId = `${graph.sessionId}:phase-${index}`;
    const phaseTasks = (nodes: readonly TwinCheckpointNode[]) =>
      nodes
        .filter(task => task.parentPhaseId === phaseId)
        .map(nodeFingerprint)
        .join('\n');
    return phaseTasks(saved.nodes) === phaseTasks(graph.nodes);
  };
  const matched = new Set<string>();
  let live = graph.nodes.map(node => {
    const before =
      (samePlan && node.taskId ? savedTasks.get(node.taskId) : undefined) ??
      known.get(node.id);
    if (!before) return node;
    if (node.kind === 'phase' && (samePlan || legacy)) {
      return {...node, collapsed: before.collapsed};
    }
    if (
      (!samePlan && !legacy) ||
      (legacy && !samePhase(node)) ||
      (node.kind === 'task' &&
        (before.taskId
          ? before.taskId !== node.taskId
          : nodeFingerprint(before) !== nodeFingerprint(node)))
    ) {
      return node;
    }
    matched.add(before.id);
    if (isManual(before)) {
      return {
        ...node,
        status: 'passed' as const,
        confirmedBy: 'human' as const,
        checkpointHash: before.checkpointHash,
        contextDigest: before.contextDigest,
        attempt: before.attempt,
        revision: before.revision,
        updatedAt: before.updatedAt,
      };
    }
    if (
      before.revision > 1 &&
      (before.status === 'active' || before.status === 'pending') &&
      node.updatedAt <= before.updatedAt
    ) {
      return {
        ...node,
        status: 'pending' as const,
        confirmedBy: undefined,
        checkpointHash: null,
        contextDigest: '',
        revision: before.revision,
        updatedAt: before.updatedAt,
      };
    }
    return node;
  });
  const history = saved.nodes
    .filter(
      node =>
        node.kind === 'restore' ||
        (node.status === 'ghost' &&
          (isManual(node) || node.confirmedBy === 'execution')) ||
        (!matched.has(node.id) && isManual(node)),
    )
    .map(node => ({
      ...node,
      ...(graph.planId && isManual(node) && node.status !== 'ghost'
        ? {
            id: `${node.id}:manual-history`,
            status: 'ghost' as const,
            ghostOfNodeId: node.id,
          }
        : {}),
      parentPhaseId: null,
      confirmedBy: isManual(node) ? ('human' as const) : node.confirmedBy,
      contextBudgetPct: 0,
      compactionReset: false,
    }));
  live = recomputePhaseStatuses(live, graph.updatedAt, false);
  const nodes = [...live, ...history];
  const ids = new Set(nodes.map(node => node.id));
  const counts = summarizeCheckpointCounts(nodes);
  const next = nextProjectNode(live);
  return {
    ...graph,
    activeNodeId: next?.id ?? null,
    totalCheckpoints: counts.total,
    passedCheckpoints: counts.passed,
    executor: {
      ...graph.executor,
      status: next?.status === 'active' ? 'working' : 'idle',
    },
    revision: saved.revision,
    nodes,
    edges: [
      ...graph.edges,
      ...saved.edges.filter(
        edge =>
          (edge.kind === 'ghost_branch' || edge.kind === 'rollback') &&
          ids.has(edge.source) &&
          ids.has(edge.target),
      ),
    ],
    rollbackHistory: saved.rollbackHistory,
    updatedAt:
      saved.updatedAt > graph.updatedAt ? saved.updatedAt : graph.updatedAt,
  };
}

function isProgressNode(node: TwinCheckpointNode): boolean {
  return (
    node.kind === 'task' ||
    node.kind === 'gate' ||
    node.kind === 'checkpoint' ||
    node.kind === 'decision' ||
    node.kind === 'archive'
  );
}

function isStepExecutable(node: TwinCheckpointNode): boolean {
  return node.status !== 'ghost' && isProgressNode(node);
}

function recomputePhaseStatuses(
  nodes: TwinCheckpointNode[],
  nowIso: string,
  withCheckpointHash = true,
): TwinCheckpointNode[] {
  return nodes.map(node => {
    if (node.kind !== 'phase' || node.status === 'ghost') {
      return node;
    }
    const children = nodes.filter(
      n => n.parentPhaseId === node.id && n.status !== 'ghost',
    );
    if (children.length === 0) return node;
    const allPassed = children.every(c => c.status === 'passed');
    const anyFailed = children.some(c => c.status === 'failed');
    const anyActive = children.some(
      c => c.status === 'active' || c.status === 'awaiting_human',
    );
    const nextStatus: TwinCheckpointStatus = anyFailed
      ? 'failed'
      : anyActive
        ? 'active'
        : allPassed
          ? 'passed'
          : 'pending';
    return {
      ...node,
      status: nextStatus,
      checkpointHash:
        allPassed && withCheckpointHash
          ? (node.checkpointHash ?? shortHash(`${node.id}:rev${node.revision}`))
          : null,
      updatedAt: nowIso,
    };
  });
}

/**
 * Advances the SINGLE persistent Worker Agent by one fine-grained checkpoint step,
 * bounding context usage and triggering clean compaction at checkpoint boundaries.
 */
export function advanceTwinCheckpoint(
  graph: TwinWorkflowGraph,
  opts?: {
    readonly note?: string;
    readonly nowIso?: string;
  },
): TwinWorkflowGraph {
  const nowIso = opts?.nowIso ?? new Date().toISOString();
  const demo = graph.source === 'demo';
  const executable = graph.nodes.filter(isStepExecutable);
  const current =
    executable.find(n => n.id === graph.activeNodeId) ??
    executable.find(
      n => n.status === 'active' || n.status === 'awaiting_human',
    ) ??
    executable.find(n => n.status === 'pending');

  if (
    !current ||
    (!demo && (current.status === 'active' || current.status === 'passed'))
  ) {
    return graph;
  }

  let nextBudget = graph.executor.contextBudgetPct;
  let nextCompactions = graph.executor.compactionCount;

  if (demo && current.compactionReset) {
    nextBudget = 16;
    nextCompactions += 1;
  } else if (demo) {
    nextBudget = Math.min(74, nextBudget + 8);
  }

  const nextHash = shortHash(
    `${current.id}:rev${graph.revision}:att${current.attempt + 1}:${nowIso}`,
  );
  const currentIndex = executable.findIndex(n => n.id === current.id);
  const nextStep = executable
    .slice(currentIndex + 1)
    .find(n => n.status === 'pending' || n.status === 'failed');

  let updatedNodes: TwinCheckpointNode[] = graph.nodes.map(node => {
    if (node.id === current.id) {
      return {
        ...node,
        status: 'passed',
        attempt: node.attempt + 1,
        confirmedBy: demo ? undefined : 'human',
        checkpointHash: nextHash,
        contextBudgetPct: nextBudget,
        contextDigest:
          opts?.note?.trim() ||
          (!demo
            ? 'Manually confirmed'
            : node.compactionReset
              ? `Sealed ${node.code} (${nextHash}); compacted single-worker context to ${nextBudget}%.`
              : `Completed ${node.code} (${nextHash}) by single worker; context ${nextBudget}%.`),
        updatedAt: nowIso,
      };
    }
    if (nextStep && node.id === nextStep.id) {
      return {
        ...node,
        status: !demo
          ? node.status
          : node.kind === 'decision'
            ? 'awaiting_human'
            : 'active',
        attempt: demo ? Math.max(1, node.attempt) : node.attempt,
        contextBudgetPct: nextBudget,
        updatedAt: nowIso,
      };
    }
    return node;
  });

  updatedNodes = recomputePhaseStatuses(updatedNodes, nowIso, demo);
  const counts = summarizeCheckpointCounts(updatedNodes);

  return {
    ...graph,
    activeNodeId: nextStep?.id ?? null,
    totalCheckpoints: counts.total,
    passedCheckpoints: counts.passed,
    contextStabilityScore: demo
      ? computeStabilityScore(
          updatedNodes,
          nextBudget,
          graph.rollbackHistory.length,
        )
      : 0,
    executor: {
      ...graph.executor,
      contextBudgetPct: nextBudget,
      compactionCount: nextCompactions,
      status:
        !demo || !nextStep
          ? 'idle'
          : nextStep.kind === 'decision'
            ? 'awaiting_human'
            : 'working',
    },
    nodes: updatedNodes,
    updatedAt: nowIso,
  };
}

/**
 * Rewinds the single persistent Worker Agent to a verified checkpoint node,
 * preserving superseded progress as Ghost revision nodes and adding an explicit
 * Restore node + rollback edge for auditability.
 */
export function rollbackTwinCheckpoint(
  graph: TwinWorkflowGraph,
  targetNodeId: string,
  reason: string,
  nowIso = new Date().toISOString(),
): TwinWorkflowGraph {
  const liveNodes = graph.nodes.filter(n => n.status !== 'ghost');
  const targetIdx = liveNodes.findIndex(n => n.id === targetNodeId);
  if (targetIdx < 0) {
    throw new ForgeError(
      'NOT_FOUND',
      `Checkpoint node "${targetNodeId}" not found in Twin Graph`,
      404,
    );
  }
  const target = liveNodes[targetIdx]!;
  if (target.kind === 'phase' || target.kind === 'archive') {
    throw new ForgeError(
      'VALIDATION_ERROR',
      `Cannot roll back directly to container/archive node "${target.code}". Choose a checkpoint, task, or gate node.`,
      400,
    );
  }
  const demo = graph.source === 'demo';
  if (
    !demo &&
    (!target.confirmedBy ||
      target.status !== 'passed' ||
      !isProgressNode(target))
  ) {
    throw new ForgeError(
      'VALIDATION_ERROR',
      'Choose a completed checkpoint with recorded evidence.',
      400,
    );
  }

  const nextRevision = graph.revision + 1;
  const fromNodeId = graph.activeNodeId ?? liveNodes[liveNodes.length - 1]!.id;
  const ghostNodes: TwinCheckpointNode[] = [];
  const ghostEdges: TwinCheckpointEdge[] = [];
  const ghostedNodeIds: string[] = [];

  const downstreamLiveIds = new Set<string>();
  for (let i = targetIdx + 1; i < liveNodes.length; i++) {
    const candidate = liveNodes[i]!;
    if (candidate.kind === 'restore') continue;
    downstreamLiveIds.add(candidate.id);
    if (
      candidate.status === 'passed' ||
      candidate.status === 'active' ||
      candidate.status === 'failed' ||
      candidate.status === 'awaiting_human'
    ) {
      if (
        candidate.kind === 'task' ||
        candidate.kind === 'gate' ||
        candidate.kind === 'checkpoint'
      ) {
        const ghostId = `${candidate.id}:ghost-r${graph.revision}`;
        ghostedNodeIds.push(candidate.id);
        ghostNodes.push({
          ...candidate,
          id: ghostId,
          code: `${candidate.code}·r${graph.revision}`,
          parentPhaseId: null,
          status: 'ghost',
          ghostOfNodeId: candidate.id,
          updatedAt: nowIso,
        });
        ghostEdges.push({
          id: `e:ghost:${target.id}->${ghostId}`,
          source: target.id,
          target: ghostId,
          kind: 'ghost_branch',
          label: `rev ${graph.revision} ghost`,
        });
      }
    }
  }

  const restoreNodeId = `${graph.sessionId}:restore-r${nextRevision}`;
  const restoreNode: TwinCheckpointNode = {
    id: restoreNodeId,
    code: `RESTORE-R${nextRevision}`,
    parentPhaseId: null,
    kind: 'restore',
    title: `Restore → ${target.code}`,
    description:
      reason.trim() || `Rolled back single worker to ${target.code}.`,
    status: 'passed',
    fileScope: [],
    acceptanceChecks: [],
    inputContract: `Rollback from ${fromNodeId}`,
    outputContract: demo
      ? `Clean single-worker state restored to ${target.code}`
      : `Checkpoint graph rewound to ${target.code}`,
    checkpointHash:
      target.checkpointHash ?? shortHash(`${restoreNodeId}:${nowIso}`),
    contextDigest: `Rewound to ${target.code} (rev ${nextRevision}): ${reason.trim() || 'checkpoint restore'}`,
    contextBudgetPct: demo
      ? Math.min(24, Math.max(12, target.contextBudgetPct))
      : 0,
    compactionReset: demo,
    attempt: 1,
    revision: nextRevision,
    ghostOfNodeId: null,
    restoreTargetId: target.id,
    updatedAt: nowIso,
  };

  const nextExecutableAfterTarget = liveNodes
    .slice(targetIdx + 1)
    .find(n => isStepExecutable(n));
  const nextActiveId = nextExecutableAfterTarget?.id ?? target.id;
  const restoredBudget = demo
    ? Math.min(24, Math.max(12, target.contextBudgetPct))
    : 0;

  let rebuiltNodes: TwinCheckpointNode[] = graph.nodes.map(node => {
    if (node.status === 'ghost') return node;
    if (node.id === target.id) {
      return {
        ...node,
        status: 'passed',
        revision: nextRevision,
        updatedAt: nowIso,
      };
    }
    if (downstreamLiveIds.has(node.id)) {
      const isNextActive = node.id === nextActiveId;
      return {
        ...node,
        status: demo && isNextActive ? 'active' : 'pending',
        confirmedBy: undefined,
        checkpointHash: null,
        revision: nextRevision,
        contextBudgetPct: restoredBudget,
        contextDigest:
          demo && isNextActive
            ? `Resumed from ${target.code} (rev ${nextRevision}) with clean compacted context.`
            : `Reset by rollback to ${target.code}.`,
        updatedAt: nowIso,
      };
    }
    return node;
  });

  rebuiltNodes = recomputePhaseStatuses(rebuiltNodes, nowIso, demo);
  rebuiltNodes = [...rebuiltNodes, restoreNode, ...ghostNodes];

  const rollbackEdge: TwinCheckpointEdge = {
    id: `e:rollback:${fromNodeId}->${restoreNodeId}`,
    source: fromNodeId,
    target: restoreNodeId,
    kind: 'rollback',
    label: `rollback r${nextRevision}`,
  };
  const restoreTargetEdge: TwinCheckpointEdge = {
    id: `e:restore:${restoreNodeId}->${target.id}`,
    source: restoreNodeId,
    target: target.id,
    kind: 'rollback',
    label: 'restore',
  };

  const rollbackRecord: TwinRollbackRecord = {
    id: `rb-${nextRevision}-${shortHash(`${target.id}:${nowIso}`)}`,
    fromNodeId,
    targetCheckpointId: target.id,
    reason: reason.trim() || `Rollback to ${target.code}`,
    ghostedNodeIds,
    restoredRevision: nextRevision,
    createdAt: nowIso,
  };

  const counts = summarizeCheckpointCounts(rebuiltNodes);
  const rollbackHistory = [...graph.rollbackHistory, rollbackRecord];

  return {
    ...graph,
    activeNodeId: nextActiveId,
    totalCheckpoints: counts.total,
    passedCheckpoints: counts.passed,
    contextStabilityScore: demo
      ? computeStabilityScore(
          rebuiltNodes,
          restoredBudget,
          rollbackHistory.length,
        )
      : 0,
    revision: nextRevision,
    executor: {
      ...graph.executor,
      contextBudgetPct: restoredBudget,
      compactionCount: graph.executor.compactionCount + (demo ? 1 : 0),
      status: demo ? 'working' : 'idle',
    },
    nodes: rebuiltNodes,
    edges: [...graph.edges, rollbackEdge, restoreTargetEdge, ...ghostEdges],
    rollbackHistory,
    updatedAt: nowIso,
  };
}

export function toggleTwinPhaseCollapsed(
  graph: TwinWorkflowGraph,
  phaseId: string,
): TwinWorkflowGraph {
  return {
    ...graph,
    nodes: graph.nodes.map(node =>
      node.id === phaseId && node.kind === 'phase'
        ? {...node, collapsed: !node.collapsed}
        : node,
    ),
  };
}
